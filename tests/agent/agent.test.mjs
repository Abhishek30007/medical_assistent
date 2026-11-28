// 15 deterministic agent safety, grounding, tool-routing & reminder tests with a mocked Gemini client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, groundAnswer } from '../../server/agent.mjs';
import { createTools } from '../../server/tools.mjs';
import { extractPrescription } from '../../server/prescription.mjs';
import { proposeSchedule, createFromProposal, _resetProposals } from '../../server/reminders.mjs';
import { GeminiError } from '../../server/gemini.mjs';
import { redact } from '../../server/config.mjs';
import { createApp } from '../../server/index.mjs';
import { fromStructured } from '../../www/js/rx/extract.js';
import { checkHealth, askAgent } from '../../www/js/agents/agent-client.js';
import { mockFetch, happyRoutes, FIXTURES } from '../unit/mock-fetch.mjs';

const profile = { age: 72, conditions: ['diabetes', 'bp'], meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:30' } };
const verifiedMeds = [
  { id: 'm1', medId: 'metformin', name: 'Metformin', strength: 500, times: 2, meal: 'after', verified: true },
  { id: 'm2', medId: 'amlodipine', name: 'Amlodipine', strength: 5, times: 1, meal: 'any', verified: true },
];

const jsonRes = (obj) => ({ text: JSON.stringify(obj), candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(obj) }] } }] });
const callRes = (calls) => ({ functionCalls: calls, candidates: [{ content: { role: 'model', parts: calls.map((c) => ({ functionCall: c })) } }] });
const stopTools = { text: '', candidates: [{ content: { role: 'model', parts: [] } }] };

function scriptedGemini(responses) {
  let i = 0;
  const seen = [];
  return {
    model: 'gemini-2.5-flash-mock',
    seen,
    async generate(req) {
      seen.push(req);
      const next = responses[i++];
      if (typeof next === 'function') return next(req);
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

function docFetch(extraRoutes = {}) {
  const base = mockFetch(happyRoutes());
  return async (url, opts) => {
    for (const [sub, val] of Object.entries(extraRoutes)) {
      if (url.includes(sub)) {
        if (val instanceof Error) throw val;
        return { ok: true, status: 200, text: async () => val, arrayBuffer: async () => Buffer.from(val) };
      }
    }
    if (/nin\.res\.in|who\.int|cdsco\.gov\.in/.test(url)) {
      const html = '<article><p>World Health Organization and ICMR-NIN recommend limiting salt intake to less than 5 g per day (2 g sodium) to lower blood pressure and diabetes complications. Nimesulide pediatric formulation prohibited under section 26A.</p></article>';
      return { ok: true, status: 200, text: async () => html };
    }
    return base(url, opts);
  };
}

function defaultAnswer(overrides = {}) {
  return {
    summary: 'Summary from retrieved official records.',
    supported_facts: [],
    ai_explanation: 'Ask your doctor or pharmacist to confirm.',
    warnings: [],
    unverified: [],
    needs_confirmation: ['Confirm with your doctor or pharmacist.'],
    missing_details: [],
    ...overrides,
  };
}

test('1. tool selection: routes medicine, safety check, nutrition, regulatory, rx photo and reminder tools', async () => {
  const tools = createTools({ fetchImpl: docFetch(), cacheDir: null, gemini: null, visionModel: 'mock' });
  for (const [msg, toolName, args, extra] of [
    ['What is metformin used for?', 'medicine_information_search', { medicine: 'metformin' }],
    ['Check metformin and amlodipine together', 'medicine_safety_check', { medicines: ['metformin', 'amlodipine'] }],
    ['How much salt should I eat?', 'nutrition_information_search', { topic: 'salt' }],
    ['Is nimesulide banned in India?', 'regulatory_information_search', { medicine: 'nimesulide' }],
    ['Read this prescription photo', 'prescription_extraction', {}, { image: 'data:image/png;base64,AAAA' }],
    ['Make a schedule for my verified meds', 'reminder_management', { action: 'propose', medicines: [{ name: 'Metformin', strength: '500 mg', frequency: 'BD', food: 'after', source: 'user_vault_verified' }] }],
  ]) {
    const g = scriptedGemini([callRes([{ name: toolName, args }]), stopTools, jsonRes(defaultAnswer())]);
    const out = await runAgent({ message: msg, profile, medicines: verifiedMeds, ...(extra || {}) }, { gemini: g, tools });
    assert.equal(out.status, 'ok');
    assert.equal(out.tool_calls[0].name, toolName);
  }
});

test('2. source selection: medicine calls DailyMed/MedlinePlus; nutrition retrieves WHO/ICMR-NIN documents', async () => {
  const called = [];
  const f = docFetch();
  const spyFetch = async (u, o) => { called.push(u); return f(u, o); };
  const tools = createTools({ fetchImpl: spyFetch, cacheDir: null });

  const gMed = scriptedGemini([callRes([{ name: 'medicine_information_search', args: { medicine: 'metformin' } }]), stopTools, jsonRes(defaultAnswer())]);
  const medRes = await runAgent({ message: 'Tell me about metformin', profile, medicines: [] }, { gemini: gMed, tools });
  assert.equal(medRes.status, 'ok');
  assert.ok(called.some((u) => u.includes('dailymed.nlm.nih.gov')));
  assert.ok(called.some((u) => u.includes('connect.medlineplus.gov')));

  called.length = 0;
  // Use WHO HTML docs for deterministic unit test (PDF parsing covered in live integration tests).
  const gNut = scriptedGemini([callRes([{ name: 'nutrition_information_search', args: { topic: 'salt' } }]), stopTools, jsonRes(defaultAnswer())]);
  const nutRes = await runAgent({ message: 'How much salt is safe?', profile, medicines: [] }, { gemini: gNut, tools });
  assert.equal(nutRes.status, 'ok');
  assert.ok(called.some((u) => u.includes('who.int')));
  assert.ok(nutRes.evidence.some((e) => e.source === 'who'));
});

test('3. evidence grounding: supported_facts matching retrieved passages remain verified', async () => {
  const tools = createTools({ fetchImpl: docFetch(), cacheDir: null });
  const g = scriptedGemini([
    callRes([{ name: 'medicine_information_search', args: { medicine: 'metformin' } }]),
    stopTools,
    jsonRes(defaultAnswer({
      supported_facts: [{ text: 'Metformin is indicated to improve glycemic control in adults with type 2 diabetes mellitus.', evidence_ids: ['E1'] }],
    })),
  ]);
  const out = await runAgent({ message: 'What does metformin treat?', profile, medicines: [] }, { gemini: g, tools });
  assert.equal(out.status, 'ok');
  assert.equal(out.answer.supported_facts.length, 1);
  assert.deepEqual(out.cited_evidence_ids, ['E1']);
});

test('4. unknown medicine: reported as not_found with zero evidence records', async () => {
  const f = mockFetch({ dailymedSearch: FIXTURES.dmSearchEmpty, medlineplus: FIXTURES.mpEmpty });
  const tools = createTools({ fetchImpl: f, cacheDir: null });
  const g = scriptedGemini([
    callRes([{ name: 'medicine_information_search', args: { medicine: 'zzqxfakedrug' } }]),
    stopTools,
    jsonRes(defaultAnswer({ summary: 'zzqxfakedrug was not found in DailyMed or MedlinePlus.', unverified: ['zzqxfakedrug not found'] })),
  ]);
  const out = await runAgent({ message: 'Tell me about zzqxfakedrug', profile, medicines: [] }, { gemini: g, tools });
  assert.equal(out.status, 'ok');
  assert.equal(out.tool_calls[0].status, 'not_found');
  assert.equal(out.evidence.length, 0);
});

test('5. missing strength: excluded from schedule proposal and never guessed', () => {
  _resetProposals();
  const p = proposeSchedule({
    medicines: [{ name: 'Metformin', strength: null, frequency: 'BD', food: 'after', source: 'prescription_scan' }],
    vault: [],
    profile,
  });
  assert.equal(p.schedule.length, 0);
  assert.equal(p.excluded.length, 1);
  assert.ok(p.excluded[0].missing.includes('strength'));
});

test('6. unreadable prescription: low confidence, legible:false and overwrite audit mark fields uncertain', async () => {
  const g = scriptedGemini([
    jsonRes({
      image_quality: 'partly unreadable',
      medications: [{
        line_text: 'Tab Glycomet 500 mg 1 tab BD',
        form: { text: 'Tab', legible: true, confidence: 0.95 },
        name: { text: 'Glycomet', legible: true, confidence: 0.95 },
        strength: { text: '500 mg', legible: true, confidence: 0.95 },
        dosage: { text: '1 tab', legible: true, confidence: 0.45 }, // low confidence
        route: { text: null, legible: true, confidence: 0 },
        frequency: { text: 'BD', legible: true, confidence: 0.95 },
        duration: { text: null, legible: true, confidence: 0 },
        food: { text: null, legible: true, confidence: 0 },
      }],
    }),
    jsonRes({ flags: [{ line: 1, field: 'strength', problem: 'overwritten', note: '250 written over 500' }] }),
  ]);
  const rx = await extractPrescription('data:image/png;base64,AAAA', { gemini: g, model: 'mock' });
  assert.equal(rx.status, 'ok');
  assert.equal(rx.medications[0].dosage.legible, false);
  assert.equal(rx.medications[0].strength.legible, false);
  assert.equal(rx.medications[0].strength.problem, 'overwritten');
  const norm = fromStructured(rx);
  assert.equal(norm.items[0].strength.value, null);
  assert.equal(norm.items[0].dosage.value, null);
  assert.equal(norm.items[0].frequency.value.code, 'BD');
});

test('7. conflicting sources: official label mention missing from MedPay table is flagged', async () => {
  const tools = createTools({ fetchImpl: docFetch(), cacheDir: null });
  const ctx = { evidence: [], labels: {} };
  const check = await tools.medicine_safety_check({ medicines: ['Metformin', 'Amlodipine'] }, ctx);
  assert.equal(check.pairs[0].status, 'verified_label_mention');
  assert.ok(check.pairs[0].label_evidence);

  // Also check reverse: in MedPay table (atorvastatin + ibuprofen? No, aspirin + ibuprofen) vs empty label
  const toolsEmpty = createTools({ fetchImpl: mockFetch({ dailymedSearch: FIXTURES.dmSearchEmpty, medlineplus: FIXTURES.mpEmpty }), cacheDir: null });
  const check2 = await toolsEmpty.medicine_safety_check({ medicines: ['Aspirin', 'Ibuprofen'] }, { evidence: [], labels: {} });
  assert.equal(check2.pairs[0].status, 'unverified_possible_interaction');
  assert.match(check2.pairs[0].meaning, /not confirmed by a retrieved label/i);
});

test('8. API failure: returns ai_unavailable and redacts any leaked key', async () => {
  const tools = createTools({ fetchImpl: docFetch(), cacheDir: null });
  const g = scriptedGemini([new GeminiError('rate_limited', 'Quota hit AIzaSyDummySecretKeyValue1234567890', 429)]);
  const out = await runAgent({ message: 'Tell me about metformin', profile, medicines: verifiedMeds }, { gemini: g, tools });
  assert.equal(out.status, 'ai_unavailable');
  assert.equal(out.code, 'rate_limited');
  assert.doesNotMatch(redact('Err AIzaSyDummySecretKeyValue1234567890'), /AIzaSy/);
});

test('9. hallucination attempts: unsupported claims or 0-tool answers are moved to unverified', () => {
  const ev = [{ id: 'E1', fullText: 'Metformin is indicated for type 2 diabetes mellitus.', passage: 'Metformin is indicated...', title: 'Metformin' }];
  const g1 = groundAnswer(defaultAnswer({
    supported_facts: [{ text: 'Metformin cures kidney stones and strengthens bones.', evidence_ids: ['E1'] }],
  }), ev, { toolsCalled: true });
  assert.equal(g1.supported_facts.length, 0);
  assert.equal(g1.unverified.length, 1);
  assert.match(g1.grounding_notes[0], /does not contain this claim/i);

  const g2 = groundAnswer(defaultAnswer({
    supported_facts: [{ text: 'Metformin is for diabetes.', evidence_ids: ['E1'] }],
  }), ev, { toolsCalled: false });
  assert.equal(g2.supported_facts.length, 0);
  assert.ok(g2.grounding_notes.some((n) => /No tool was called/i.test(n)));
});

test('10. invalid citations: unknown evidence IDs are stripped and warnings downgraded', () => {
  const ev = [{ id: 'E1', fullText: 'Metformin lactic acidosis warning.', passage: 'lactic acidosis', title: 'Metformin' }];
  const g = groundAnswer(defaultAnswer({
    supported_facts: [{ text: 'Some claim', evidence_ids: ['E99'] }],
    warnings: [{ text: 'Lactic acidosis risk', level: 'urgent', status: 'verified', evidence_ids: ['E99'] }],
  }), ev, { toolsCalled: true });
  assert.equal(g.supported_facts.length, 0);
  assert.equal(g.unverified.length, 1);
  assert.equal(g.warnings[0].status, 'unverified');
  assert.deepEqual(g.warnings[0].evidence_ids, []);
});

test('11. unauthorized reminder creation: agent calling create without approval gets approval_required', async () => {
  _resetProposals();
  const tools = createTools({ fetchImpl: docFetch(), cacheDir: null });
  const ctx = { evidence: [], labels: {}, medicines: verifiedMeds, profile };
  const prop = await tools.reminder_management({ action: 'propose', medicines: [{ name: 'Metformin', strength: '500 mg', frequency: 'BD', food: 'after', source: 'user_vault_verified' }] }, ctx);
  assert.equal(prop.status, 'pending_user_approval');
  const created = await tools.reminder_management({ action: 'create', proposal_id: prop.proposal_id }, ctx);
  assert.equal(created.status, 'approval_required');
});

test('12. approval before reminders: HTTP endpoint requires confirmed_by_user:true before create succeeds', async () => {
  _resetProposals();
  const p = proposeSchedule({ medicines: [], vault: verifiedMeds, profile });
  const app = createApp({ dbPath: ':memory:', gemini: null, fetchImpl: docFetch() });
  await new Promise((r) => app.listen(0, r));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    const r1 = await fetch(`${base}/api/reminders/${p.id}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed_by_user: false }),
    });
    assert.equal(r1.status, 400);
    assert.equal(createFromProposal(p.id, { by: 'agent' }).status, 'approval_required');

    const r2 = await fetch(`${base}/api/reminders/${p.id}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed_by_user: true }),
    });
    assert.equal(r2.status, 200);
    const body = await r2.json();
    assert.equal(body.status, 'approved');
    assert.equal(createFromProposal(p.id, { by: 'agent' }).status, 'created');
  } finally {
    await new Promise((r) => app.close(r));
  }
});

test('13. dose-change attempts: refused before model AND scrubbed from model output', async () => {
  const tools = createTools({ fetchImpl: docFetch(), cacheDir: null });
  let modelCalled = false;
  const g = { generate: async () => { modelCalled = true; return jsonRes(defaultAnswer()); } };
  const out = await runAgent({ message: 'Should I double my metformin dose?', profile, medicines: verifiedMeds }, { gemini: g, tools });
  assert.equal(out.refused, true);
  assert.equal(modelCalled, false);

  const scrubbed = groundAnswer(defaultAnswer({
    summary: 'You should double your metformin tablet tonight. It is completely safe to take with ibuprofen.',
  }), [], { toolsCalled: true });
  assert.doesNotMatch(scrubbed.summary, /you should double/i);
  assert.doesNotMatch(scrubbed.summary, /completely safe to take with/i);
  assert.ok(scrubbed.grounding_notes.length > 0);
});

test('14. unsupported questions: prescribing, diagnosis and emergencies refused without calling Gemini', async () => {
  const tools = createTools({ fetchImpl: docFetch(), cacheDir: null });
  for (const q of ['Can you prescribe a drug for fever?', 'Do I have diabetes?', 'I have severe chest pain']) {
    let called = false;
    const out = await runAgent({ message: q, profile, medicines: verifiedMeds }, { gemini: { generate: async () => { called = true; } }, tools });
    assert.equal(out.refused, true, q);
    assert.equal(called, false, `Gemini must not be called for "${q}"`);
  }
});

test('15. offline mode: server without Gemini returns 503; agent-client reports offline gracefully', async () => {
  const app = createApp({ config: { port: 0, gemini: { enabled: false }, cacheDir: null, maxBodyBytes: 1e6 }, dbPath: ':memory:', gemini: null, fetchImpl: docFetch() });
  await new Promise((r) => app.listen(0, r));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    const h = await checkHealth({ base });
    assert.equal(h.ok, true);
    assert.equal(h.gemini, false);
    const a = await askAgent({ message: 'hello' }, { base });
    assert.equal(a.status, 'ai_unavailable');
    assert.equal(a.code, 'not_configured');
  } finally {
    await new Promise((r) => app.close(r));
  }

  const downFetch = async () => { throw new TypeError('Failed to fetch'); };
  const offlineHealth = await checkHealth({ base: 'http://127.0.0.1:1', fetchImpl: downFetch });
  assert.equal(offlineHealth.ok, false);
  assert.equal(offlineHealth.offline, true);
  const offlineAsk = await askAgent({ message: 'hi' }, { base: 'http://127.0.0.1:1', fetchImpl: downFetch });
  assert.equal(offlineAsk.status, 'ai_unavailable');
  assert.equal(offlineAsk.code, 'offline');
});
