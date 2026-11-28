// Prescription photo transcription with Gemini vision (backend only - the key never reaches
// the phone). Returns transcription ONLY: no medicine-name matching, no filled-in doses.
// Prompt/schema adapted from www/js/rx/engines.js (prescription module), kept in sync by shape:
//   { status:'ok', model, medications:[{ line_text, form, name, strength, dosage, route,
//     frequency, duration, food }], warnings:[] }  where each field is {text, legible, confidence}.

import { parseJson, GeminiError } from './gemini.mjs';

const FIELD = {
  type: 'OBJECT', nullable: true,
  properties: {
    text: { type: 'STRING', nullable: true, description: 'Exactly as written, character for character. null if not written.' },
    legible: { type: 'BOOLEAN', description: 'false if written but you cannot read it with certainty (overwritten, smudged, ambiguous).' },
    confidence: { type: 'NUMBER', description: '0 to 1: how sure you are the text is exactly right.' },
  },
  required: ['text', 'legible', 'confidence'],
};
export const RX_FIELDS = ['form', 'name', 'strength', 'dosage', 'route', 'frequency', 'duration', 'food'];
export const RX_SCHEMA = {
  type: 'OBJECT',
  properties: {
    medications: { type: 'ARRAY', items: { type: 'OBJECT', properties: { line_text: { type: 'STRING' }, ...Object.fromEntries(RX_FIELDS.map((f) => [f, FIELD])) }, required: ['line_text', 'name', 'strength', 'dosage', 'route', 'frequency', 'duration'] } },
    image_quality: { type: 'STRING', description: 'good | blurry | rotated | partly unreadable | not a prescription' },
  },
  required: ['medications'],
};
export const RX_PROMPT = `You are transcribing a medical prescription for a verification screen. A pharmacist or caregiver will check every field. Your job is faithful transcription, not interpretation.

For each medicine line, transcribe these fields separately, exactly as written:
- name: the medicine name as written (do NOT correct spelling, do NOT replace a brand with a generic)
- strength: e.g. "500 mg" (only if written)
- dosage: amount per dose, e.g. "1 tab", "5 ml" (only if written)
- route: e.g. "PO", "oral" (only if written)
- frequency: e.g. "BD", "1-0-1", "once daily" (only if written)
- duration: e.g. "x 5 days", "5/7" (only if written)
- food: e.g. "after food", "AC" (only if written)
- form: e.g. "Tab", "Cap", "Syp" (only if written)

Rules:
- If a field is not written, set text to null.
- If a field is written but you are not certain of every character (poor handwriting, overwriting, two values written over each other, smudge, cut off), set legible to false and give your best partial reading in text. Never pick one of two overwritten values.
- Never infer a field from the medicine name, from typical doses, or from other lines.
- Do not add medicines that are not written. Ignore patient details, doctor details and signatures.
- If the image is not a prescription or nothing is readable, return an empty medications list.`;

const MIME = /^data:(image\/(png|jpe?g|webp|heic|heif));base64,([A-Za-z0-9+/=\s]+)$/;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function parseImageDataUrl(dataUrl) {
  const m = MIME.exec(String(dataUrl || '').trim());
  if (!m) return null;
  const data = m[3].replace(/\s+/g, '');
  if (data.length * 0.75 > MAX_IMAGE_BYTES) return { tooLarge: true };
  return { mimeType: m[1] === 'image/jpg' ? 'image/jpeg' : m[1], data };
}

// Enforces the "never invent" rules on whatever the model returned.
export function sanitizeExtraction(raw) {
  const warnings = [];
  const meds = Array.isArray(raw?.medications) ? raw.medications : [];
  const medications = meds.map((m) => {
    const out = { line_text: typeof m?.line_text === 'string' ? m.line_text : '' };
    for (const f of RX_FIELDS) {
      const v = m?.[f];
      if (!v || v.text == null || String(v.text).trim() === '') { out[f] = { text: null, legible: true, confidence: 0 }; continue; }
      const conf = Math.max(0, Math.min(1, Number(v.confidence) || 0));
      // Low confidence is treated as unreadable even if the model said legible.
      const legible = v.legible !== false && conf >= 0.6;
      out[f] = { text: String(v.text).trim(), legible, confidence: conf };
    }
    return out;
  }).filter((m) => m.line_text || RX_FIELDS.some((f) => m[f].text));
  if (!medications.length) warnings.push('No medicine lines could be read from this photo.');
  medications.forEach((m, i) => {
    const unclear = RX_FIELDS.filter((f) => m[f].text && !m[f].legible);
    if (unclear.length) warnings.push(`Line ${i + 1}: ${unclear.join(', ')} unclear - please check against the paper.`);
    if (!m.name.text) warnings.push(`Line ${i + 1}: medicine name not readable.`);
  });
  if (raw?.image_quality && !/good/i.test(raw.image_quality)) warnings.push(`Image quality: ${raw.image_quality}.`);
  return { medications, warnings };
}

// Second pass: a separate question that only looks for overwriting, corrections and ambiguity.
// A single transcription pass tends to pick one of two overwritten values confidently.
const AUDIT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    flags: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      line: { type: 'INTEGER', description: '1-based medicine line number' },
      field: { type: 'STRING', enum: RX_FIELDS },
      problem: { type: 'STRING', enum: ['overwritten', 'struck_through', 'two_values', 'smudged', 'cut_off', 'ambiguous_handwriting'] },
      note: { type: 'STRING' },
    }, required: ['line', 'field', 'problem'] } },
  },
  required: ['flags'],
};
export function auditPrompt(medications) {
  const lines = medications.map((m, i) => `${i + 1}. ${RX_FIELDS.filter((f) => m[f].text).map((f) => `${f}="${m[f].text}"`).join(', ')}`).join('\n');
  return `Another reader transcribed this prescription as:\n${lines}\n\nLook at the image again. Do NOT re-transcribe. For each field above, report it ONLY if the written value is overwritten, corrected, struck through, has two different values on top of each other, is smudged, cut off, or the handwriting could reasonably be read as something else. Return an empty list if every field is clearly written once.`;
}

export function applyAudit(medications, flags = []) {
  const notes = [];
  for (const f of flags) {
    const m = medications[(f.line || 0) - 1];
    if (!m || !m[f.field] || !m[f.field].text) continue;
    m[f.field] = { ...m[f.field], legible: false, problem: f.problem };
    notes.push(`Line ${f.line}: ${f.field} looks ${String(f.problem).replace(/_/g, ' ')}${f.note ? ` (${f.note})` : ''} - check the paper.`);
  }
  return notes;
}

export async function extractPrescription(dataUrl, { gemini, model }) {
  const img = parseImageDataUrl(dataUrl);
  if (!img) return { status: 'invalid_image', message: 'Send a PNG, JPEG or WebP photo as a base64 data URL.', medications: [], warnings: [] };
  if (img.tooLarge) return { status: 'invalid_image', message: 'The photo is larger than 10 MB.', medications: [], warnings: [] };
  if (!gemini) return { status: 'unavailable', message: 'The AI prescription reader is not configured on this server.', medications: [], warnings: [] };
  try {
    const res = await gemini.generate({
      model,
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: img.mimeType, data: img.data } }, { text: RX_PROMPT }] }],
      config: { responseMimeType: 'application/json', responseSchema: RX_SCHEMA, temperature: 0 },
    });
    const { medications, warnings } = sanitizeExtraction(parseJson(res));
    if (medications.length) {
      try {
        const audit = await gemini.generate({
          model,
          contents: [{ role: 'user', parts: [{ inlineData: { mimeType: img.mimeType, data: img.data } }, { text: auditPrompt(medications) }] }],
          config: { responseMimeType: 'application/json', responseSchema: AUDIT_SCHEMA, temperature: 0 },
        });
        warnings.push(...applyAudit(medications, parseJson(audit).flags));
      } catch {
        warnings.push('The overwriting check could not run - check every field against the paper.');
      }
    }
    return { status: 'ok', model: model || gemini.model, medications, warnings, verification_required: true };
  } catch (e) {
    const code = e instanceof GeminiError && e.code === 'invalid_response' ? 'model_error' : 'unavailable';
    return { status: code, message: e.message, medications: [], warnings: [] };
  }
}
