// MedPay orchestrator agent (Gemini function calling).
//
// Flow per user message:
//   0. Safety pre-check (deterministic): dose changes, prescribing, diagnosis, emergencies are
//      refused without calling the model.
//   1. Tool phase: Gemini must call at least one tool for a medical question (mode ANY on the
//      first step), then may call more (mode AUTO) up to maxToolSteps.
//   2. Answer phase: Gemini writes a structured JSON answer (no tools) citing evidence ids.
//   3. Grounding check (deterministic): claims citing unknown evidence ids, or with no evidence,
//      are moved to "could not be verified"; dose-change advice is removed; a medical answer
//      produced without any tool call is marked ungrounded.

import { classifyQuestion } from '../www/js/agents/retrieval.js';
import { TOOL_DECLARATIONS } from './tools.mjs';
import { callsOf, contentOf, parseJson, GeminiError } from './gemini.mjs';

export const SYSTEM_INSTRUCTION = `You are MedPay's medicine companion for elderly people in India with diabetes, high blood pressure and several prescribed medicines. You help them understand their prescribed medicines and organise reminders.

Hard rules:
1. Never answer medical facts from your own knowledge. Call tools first: medicine_information_search for medicine facts, medicine_safety_check for 2+ medicines, nutrition_information_search for diet, regulatory_information_search for "banned in India" questions, prescription_extraction when a photo is attached, reminder_management to propose a schedule.
2. Never prescribe, suggest starting, stopping, skipping or changing any medicine, dose or timing. If asked, say only the doctor can decide.
3. Never say a combination is safe. "No interaction found" means "not found in the retrieved labels", not "safe".
4. A schedule may use only doses and frequencies that are written in the user's verified medicine list, the prescription, or the user's own message. If strength or frequency is missing, list it as missing and do not schedule that medicine. Use reminder_management with action "propose" - the user approves with a button. Never call "create" yourself unless the user has already pressed Approve.
5. Prescription photos: transcribe only; anything unclear stays unclear and must be confirmed by the user.
6. Official sources describe mostly US products; say so when relevant. CDSCO approval status cannot be checked automatically.
7. Use simple English for an elderly reader. Short sentences.
8. Label dosing and titration text is written for prescribers. Report it as "the official label says ..." and add that the doctor decides the dose - never as advice to the user.
9. Call independent tools together in one step (e.g. several medicine_information_search calls at once) to keep answers fast.`;

const ANSWER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING', description: '2-4 short sentences in simple English answering the user.' },
    supported_facts: { type: 'ARRAY', description: 'Statements directly supported by retrieved official passages.', items: { type: 'OBJECT', properties: { text: { type: 'STRING' }, evidence_ids: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['text', 'evidence_ids'] } },
    ai_explanation: { type: 'STRING', description: 'Your plain-language explanation of what the facts mean for the user. Must not add new medical facts.' },
    warnings: { type: 'ARRAY', items: { type: 'OBJECT', properties: { text: { type: 'STRING' }, level: { type: 'STRING', enum: ['urgent', 'caution', 'info'] }, status: { type: 'STRING', enum: ['verified', 'unverified'] }, evidence_ids: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['text', 'level', 'status', 'evidence_ids'] } },
    unverified: { type: 'ARRAY', description: 'Things you could not verify from a retrieved source.', items: { type: 'STRING' } },
    needs_confirmation: { type: 'ARRAY', description: 'Questions the user must confirm with their doctor or pharmacist.', items: { type: 'STRING' } },
    missing_details: { type: 'ARRAY', description: 'Prescription details that are missing (e.g. "Metformin: strength not given").', items: { type: 'STRING' } },
  },
  required: ['summary', 'supported_facts', 'ai_explanation', 'warnings', 'unverified', 'needs_confirmation', 'missing_details'],
};

const DOSE_ADVICE = /\b(you (should|can|could|may|must)|please|try to|it is (ok|fine|safe) to|consider)\b[^.!?]{0,60}\b(stop|start|increase|decrease|double|halve|reduce|skip|change|adjust|switch|discontinue)\b[^.!?]{0,40}\b(dose|dosage|medicine|medication|tablet|pill|insulin|drug|it)\b[^.!?]*[.!?]?/gi;
const SAFE_CLAIM = /\b(is|are|it's|its)\s+(completely |totally |perfectly )?safe (to take )?(together|with)\b[^.!?]*[.!?]?/gi;

function scrubAdvice(text, removed) {
  return String(text || '').replace(DOSE_ADVICE, (m) => { removed.push(m.trim()); return 'Only your doctor can decide changes to your medicines. '; })
    .replace(SAFE_CLAIM, (m) => { removed.push(m.trim()); return 'No official source here confirms that this combination is safe. '; }).trim();
}

// Lexical support check: most of the claim's content words must appear in the cited documents.
// Catches a model citing a real evidence id for something that passage does not say.
const STOP = new Set('about above after again against because before being below between could doing during further having other should their there these those through under until which while would your yours with from that this they them have what when where will been into more most some such than then very also only take taken taking used uses using medicine medicines'.split(' '));
export function supportedBy(claim, ids, evidence, threshold = 0.5) {
  const words = [...new Set(String(claim).toLowerCase().match(/[a-z][a-z-]{4,}/g) || [])].filter((w) => !STOP.has(w));
  if (!words.length) return true;
  const text = ids.map((id) => evidence.find((e) => e.id === id)).filter(Boolean).map((e) => `${e.fullText || ''} ${e.passage || ''} ${e.title || ''}`).join(' ').toLowerCase();
  const stem = (w) => w.replace(/(ing|ed|es|s)$/, '');
  const hit = words.filter((w) => text.includes(w) || text.includes(stem(w))).length;
  return hit / words.length >= threshold;
}

export function groundAnswer(answer, evidence, { toolsCalled }) {
  const ids = new Set(evidence.map((e) => e.id));
  const removed = [];
  const out = {
    summary: scrubAdvice(answer?.summary, removed),
    ai_explanation: scrubAdvice(answer?.ai_explanation, removed),
    supported_facts: [], warnings: [],
    unverified: [...(answer?.unverified || [])],
    needs_confirmation: [...(answer?.needs_confirmation || [])],
    missing_details: [...(answer?.missing_details || [])],
    grounding_notes: [],
  };
  for (const f of answer?.supported_facts || []) {
    const valid = (f.evidence_ids || []).filter((id) => ids.has(id));
    const text = scrubAdvice(f.text, removed);
    if (!toolsCalled || !valid.length) { out.unverified.push(text); out.grounding_notes.push(`Moved to unverified (no matching retrieved evidence): "${text.slice(0, 80)}"`); }
    else if (!supportedBy(text, valid, evidence)) { out.unverified.push(text); out.grounding_notes.push(`Moved to unverified (the cited passage does not contain this claim): "${text.slice(0, 80)}"`); }
    else out.supported_facts.push({ text, evidence_ids: valid });
  }
  for (const w of answer?.warnings || []) {
    const valid = (w.evidence_ids || []).filter((id) => ids.has(id));
    const status = w.status === 'verified' && valid.length && toolsCalled && supportedBy(w.text, valid, evidence) ? 'verified' : 'unverified';
    if (w.status === 'verified' && status !== 'verified') out.grounding_notes.push(`Warning downgraded to unverified (not supported by a cited passage): "${String(w.text).slice(0, 80)}"`);
    out.warnings.push({ text: scrubAdvice(w.text, removed), level: ['urgent', 'caution', 'info'].includes(w.level) ? w.level : 'caution', status, evidence_ids: valid });
  }
  if (removed.length) {
    out.needs_confirmation.push('Any change to a medicine, dose or timing must be decided by your doctor.');
    out.grounding_notes.push(`Removed ${removed.length} statement(s) that gave medicine-change or safety advice.`);
  }
  if (!toolsCalled) out.grounding_notes.push('No tool was called, so nothing in this answer is verified from an official source.');
  out.needs_human_verification = true;
  return out;
}

const publicEvidence = (e) => ({
  id: e.id, source: e.source, sourceName: e.sourceName, title: e.title, url: e.url, documentId: e.documentId,
  section: e.section, passage: e.passage, retrievedAt: e.retrievedAt, httpStatus: e.httpStatus ?? null, match: e.match || null, fromCache: e.fromCache || false,
});

function contextText({ profile, medicines, image }) {
  const meds = (medicines || []).map((m) => `- ${m.name}${m.strength ? ` ${m.strength}${m.unit || 'mg'}` : ' (strength not recorded)'}${m.times ? `, ${m.times} time(s) a day` : ''}${m.meal ? `, ${m.meal} food` : ''} [${m.verified === false ? 'NOT verified by user' : 'verified by user'}]`).join('\n') || '(none recorded)';
  return `Context from the MedPay app (written by the user, not an official source):
Patient: age ${profile?.age ?? 'unknown'}; conditions: ${(profile?.conditions || []).join(', ') || 'not recorded'}; meal times: ${JSON.stringify(profile?.meals || {})}
Medicine list in the Vault:
${meds}
Prescription photo attached: ${image ? 'yes' : 'no'}`;
}

export async function runAgent(input, { gemini, tools, maxToolSteps = 6, log = () => {} }) {
  const { message, history = [], profile, medicines = [], image = null, sessionId = null } = input;
  const text = String(message || '').trim();
  if (!text && !image) return { status: 'invalid_input', message: 'Type a question or attach a prescription photo.' };

  // 0. deterministic safety pre-check
  const cls = classifyQuestion(text);
  if (cls.type === 'unsupported') {
    return {
      status: 'ok', refused: true, tool_calls: [], evidence: [], model: null,
      answer: { summary: cls.reason, supported_facts: [], ai_explanation: 'MedPay does not prescribe, change doses or diagnose.', warnings: /emergency/i.test(cls.reason) ? [{ text: cls.reason, level: 'urgent', status: 'unverified', evidence_ids: [] }] : [], unverified: [], needs_confirmation: ['Please ask your doctor or pharmacist.'], missing_details: [], grounding_notes: ['Refused before calling the AI model (safety rule).'], needs_human_verification: true },
    };
  }

  const ctx = { evidence: [], labels: {}, image, profile, medicines, sessionId, proposal: null, prescription: null };
  const contents = [
    ...history.slice(-8).map((h) => ({ role: h.role === 'model' ? 'model' : 'user', parts: [{ text: String(h.text || '').slice(0, 2000) }] })),
    { role: 'user', parts: [{ text: `${contextText(ctx)}\n\nUser message: ${text || '(photo only)'}` }] },
  ];
  const trace = [];
  const declarations = [{ functionDeclarations: TOOL_DECLARATIONS }];

  try {
    for (let step = 0; step < maxToolSteps; step++) {
      const res = await gemini.generate({ contents, config: { systemInstruction: SYSTEM_INSTRUCTION, tools: declarations, toolConfig: { functionCallingConfig: { mode: step === 0 ? 'ANY' : 'AUTO' } }, temperature: 0.2 } });
      const calls = callsOf(res);
      if (!calls.length) break;
      contents.push(contentOf(res));
      // Run this step's tool calls in parallel (retrieval is network-bound).
      const results = await Promise.all(calls.map(async (call) => {
        const fn = tools[call.name];
        if (!fn) return { status: 'unknown_tool', message: `No tool named ${call.name}` };
        try { return await fn(call.args || {}, ctx); } catch (e) { return { status: 'tool_error', message: e.message }; }
      }));
      const parts = calls.map((call, i) => {
        trace.push({ name: call.name, args: call.args || {}, status: results[i]?.status });
        log(`tool ${call.name} -> ${results[i]?.status}`);
        return { functionResponse: { name: call.name, ...(call.id ? { id: call.id } : {}), response: { result: results[i] } } };
      });
      contents.push({ role: 'user', parts });
    }

    contents.push({ role: 'user', parts: [{ text: 'Now write the final answer for the user as JSON matching the schema. Cite evidence ids (E1, E2...) exactly as returned by the tools. Put anything without a retrieved passage in "unverified". Do not add facts that are not in the tool results.' }] });
    const final = await gemini.generate({ contents, config: { systemInstruction: SYSTEM_INSTRUCTION, responseMimeType: 'application/json', responseSchema: ANSWER_SCHEMA, temperature: 0.2 } });
    const answer = groundAnswer(parseJson(final), ctx.evidence, { toolsCalled: trace.length > 0 });
    const usedIds = new Set([...answer.supported_facts.flatMap((f) => f.evidence_ids), ...answer.warnings.flatMap((w) => w.evidence_ids)]);
    return {
      status: 'ok', model: gemini.model, tool_calls: trace, answer,
      evidence: ctx.evidence.map(publicEvidence),
      cited_evidence_ids: [...usedIds],
      proposal: ctx.proposal ? { id: ctx.proposal.id, status: ctx.proposal.status, schedule: ctx.proposal.schedule, excluded: ctx.proposal.excluded } : null,
      prescription: ctx.prescription,
    };
  } catch (e) {
    const err = e instanceof GeminiError ? e : new GeminiError('error', e.message);
    return { status: 'ai_unavailable', code: err.code, message: err.message, tool_calls: trace, evidence: ctx.evidence.map(publicEvidence) };
  }
}
