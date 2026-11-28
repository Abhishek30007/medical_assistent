// Text-reading engines for prescriptions. Both return the same shape so the extraction,
// matching and safety rules downstream never depend on which engine was used.
//
// 1. Tesseract (default): on-device OCR, the photo never leaves the phone. Built for printed
//    text; expect it to struggle with cursive handwriting.
// 2. Gemini Vision (opt-in): the photo goes to MedPay's backend (POST /api/prescription/extract),
//    which holds the API key - the key is never in the app. Gemini is asked to transcribe
//    exactly, mark unreadable fields and never fill gaps. Its answer is re-parsed by the same
//    rules as OCR text (see extract.fromStructured), so it gets no extra trust.

import { extractPrescription, fromStructured } from './extract.js';

// ------------------------------------------------------------------ Tesseract
// Converts a Tesseract.js result into { lines: [{ text, conf, words: [{ text, conf }] }] }.
export function tesseractToLines(data) {
  const lines = data?.lines?.length
    ? data.lines
    : (data?.blocks || []).flatMap((b) => (b.paragraphs || []).flatMap((p) => p.lines || []));
  if (lines.length) {
    return {
      lines: lines.map((l) => ({ text: (l.text || '').trim(), conf: l.confidence, words: (l.words || []).map((w) => ({ text: w.text, conf: w.confidence })) })).filter((l) => l.text),
      meanConf: data.confidence ?? null,
    };
  }
  // No layout info: fall back to text lines with the page confidence.
  return { lines: String(data?.text || '').split(/\r?\n/).map((t) => ({ text: t.trim(), conf: data?.confidence ?? 0 })).filter((l) => l.text), meanConf: data?.confidence ?? null };
}

// `worker` is a Tesseract.js worker. Prescriptions are a single column of lines (PSM 6),
// unlike pill strips (sparse text, PSM 11), so the mode is set per call and restored.
export async function readWithTesseract(worker, image, { restorePsm = '11' } = {}) {
  await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
  try {
    const { data } = await worker.recognize(image, {}, { blocks: true, text: true });
    return { engine: 'tesseract', ...tesseractToLines(data) };
  } finally {
    if (restorePsm) await worker.setParameters({ tessedit_pageseg_mode: restorePsm }).catch(() => {});
  }
}

export function extractFromOcr(ocr, opts) {
  return { engine: ocr.engine, meanConf: ocr.meanConf, ...extractPrescription(ocr, opts) };
}

// ------------------------------------------------------------------ Gemini Vision
export const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash';

const FIELD_SCHEMA = {
  type: 'OBJECT',
  nullable: true,
  properties: {
    text: { type: 'STRING', nullable: true, description: 'Exactly as written, character for character. null if not written.' },
    legible: { type: 'BOOLEAN', description: 'false if written but you cannot read it with certainty (overwritten, smudged, ambiguous).' },
    confidence: { type: 'NUMBER', description: '0 to 1: how sure you are the text is exactly right.' },
  },
  required: ['text', 'legible', 'confidence'],
};

export const GEMINI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    medications: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          line_text: { type: 'STRING', description: 'The whole medicine line as written.' },
          form: FIELD_SCHEMA, name: FIELD_SCHEMA, strength: FIELD_SCHEMA, dosage: FIELD_SCHEMA,
          route: FIELD_SCHEMA, frequency: FIELD_SCHEMA, duration: FIELD_SCHEMA, food: FIELD_SCHEMA,
        },
        required: ['line_text', 'name', 'strength', 'dosage', 'route', 'frequency', 'duration'],
      },
    },
  },
  required: ['medications'],
};

export const GEMINI_PROMPT = `You are transcribing a medical prescription for a verification screen. A pharmacist or caregiver will check every field. Your job is faithful transcription, not interpretation.

For each medicine line, transcribe these fields separately, exactly as written:
- name: the medicine name as written (do NOT correct spelling, do NOT replace a brand with a generic)
- strength: e.g. "500 mg" (only if written)
- dosage: amount per dose, e.g. "1 tab", "5 ml" (only if written)
- route: e.g. "PO", "oral", "IV" (only if written)
- frequency: e.g. "BD", "1-0-1", "once daily" (only if written)
- duration: e.g. "x 5 days", "5/7" (only if written)
- food: e.g. "after food", "AC" (only if written)

Rules:
- If a field is not written, set text to null.
- If a field is written but you are not certain of every character (poor handwriting, overwriting, two values written over each other, smudge, cut off), set legible to false and give your best partial reading in text. Never pick one of two overwritten values.
- Never infer a field from the medicine name, from typical doses, or from other lines.
- Do not add medicines that are not written. Ignore patient details, doctor details and signatures.`;

// Accepts either the per-field shape (GEMINI_SCHEMA above) or the flat backend shape
// { medicines: [{ name, strength, ..., raw, uncertain: [field] }] } and returns the per-field one.
export function backendToStructured(body) {
  if (Array.isArray(body?.medications)) return body;
  const keys = ['form', 'name', 'strength', 'dosage', 'route', 'frequency', 'duration', 'food'];
  return {
    medications: (body?.medicines || []).map((m) => {
      const unclear = new Set(m.uncertain || []);
      const out = { line_text: m.line_text || m.raw || '' };
      keys.forEach((k) => {
        const text = m[k] == null || m[k] === '' ? null : String(m[k]);
        // The flat shape has no per-field confidence: a field is trusted only as far as the
        // parsers accept it, and anything flagged uncertain is treated as illegible.
        out[k] = { text, legible: !unclear.has(k), confidence: unclear.has(k) ? 0 : 0.9 };
      });
      return out;
    }),
  };
}

const defaultBase = () => {
  try { return (typeof localStorage !== 'undefined' && localStorage.getItem('medpay.apiBase')) || ''; } catch { return ''; }
};

/**
 * Reads a prescription photo with Gemini through the MedPay backend.
 * @param {{imageDataUrl: string, base?: string, fetchImpl?: Function, opts?: object}} p
 */
export async function readWithGemini({ imageDataUrl, base, fetchImpl = globalThis.fetch, opts }) {
  const apiBase = base ?? defaultBase();
  const res = await fetchImpl(`${apiBase}/api/prescription/extract`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: imageDataUrl }),
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* non-JSON error body handled below */ }
  const status = body?.status;
  if (status && (/^(unavailable|invalid_image|model_error|rate_limited)$/i.test(status) || !/^(ok|success)$/i.test(status))) {
    throw new Error(body.message || body.warnings?.[0] || `Prescription reader: ${status}`);
  }
  if (!res.ok) throw new Error(body?.message || `Prescription reader is unavailable (HTTP ${res.status}).`);
  if (!body) throw new Error('Prescription reader returned an unexpected answer.');
  const structured = backendToStructured(body);
  return { engine: `gemini${body.model ? `:${body.model}` : ''}`, meanConf: null, raw: body, warnings: body.warnings || [], ...fromStructured(structured, opts) };
}

// True when the backend says Gemini is configured (GET /api/health -> { gemini: true }).
export async function geminiAvailable({ base, fetchImpl = globalThis.fetch } = {}) {
  const apiBase = base ?? defaultBase();
  try { const r = await fetchImpl(`${apiBase}/api/health`); if (!r.ok) return false; return !!JSON.parse(await r.text()).gemini; } catch { return false; }
}
