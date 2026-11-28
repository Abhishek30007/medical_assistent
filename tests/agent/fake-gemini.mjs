// Scripted stand-in for the Gemini client (same generate() shape as server/gemini.mjs).
// Each generate() call returns the next scripted step. Never touches the network.
import { GeminiError } from '../../server/gemini.mjs';

export function fakeGemini(script = []) {
  const requests = [];
  let i = 0;
  return {
    model: 'fake-gemini',
    requests,
    async generate(req) {
      requests.push(structuredClone(req));
      const step = script[i++];
      if (step instanceof Error) throw step;
      if (typeof step === 'function') return step(req);
      if (step === undefined) throw new GeminiError('error', `fake Gemini: no scripted step ${i}`);
      return step;
    },
  };
}

// A model turn that calls one or more tools.
export const calls = (...fc) => ({ functionCalls: fc, candidates: [{ content: { role: 'model', parts: fc.map((f) => ({ functionCall: f })) } }] });
// A model turn with no tool call (ends the tool phase).
export const noCalls = (text = 'ok') => ({ text, candidates: [{ content: { role: 'model', parts: [{ text }] } }] });
// The final structured answer.
export const answer = (a) => ({ text: JSON.stringify({ summary: '', supported_facts: [], ai_explanation: '', warnings: [], unverified: [], needs_confirmation: [], missing_details: [], ...a }) });

// Fake tools that add evidence records the way server/tools.mjs does.
export function fakeTools(passages = {}) {
  const called = [];
  const add = (ctx, ev) => { const rec = { id: `E${ctx.evidence.length + 1}`, ...ev }; ctx.evidence.push(rec); return rec; };
  const tools = {
    async medicine_information_search({ medicine }, ctx) {
      called.push(['medicine_information_search', medicine]);
      const text = passages[String(medicine).toLowerCase()];
      if (!text) return { status: 'not_found', medicine, evidence: [], message: 'Not found in DailyMed or MedlinePlus.' };
      const rec = add(ctx, { source: 'dailymed', sourceName: 'DailyMed (US NLM)', title: `${medicine.toUpperCase()} TABLET label`, url: `https://dailymed.nlm.nih.gov/dailymed/search.cfm?query=${medicine}`, documentId: `set-${medicine}`, section: 'Warnings', passage: text, fullText: text, retrievedAt: '2026-11-29T00:00:00Z' });
      return { status: 'ok', medicine, evidence: [{ evidence_id: rec.id, passage: text }] };
    },
    async nutrition_information_search({ topic }, ctx) {
      called.push(['nutrition_information_search', topic]);
      const rec = add(ctx, { source: 'who', sourceName: 'WHO', title: 'Salt reduction fact sheet', url: 'https://www.who.int/news-room/fact-sheets/detail/salt-reduction', documentId: 'who_salt', section: 'Key facts', passage: 'Adults should consume less than 5 g of salt per day.', fullText: 'Adults should consume less than 5 g of salt per day.' });
      return { status: 'ok', topic, evidence: [{ evidence_id: rec.id }] };
    },
  };
  return { tools, called };
}
