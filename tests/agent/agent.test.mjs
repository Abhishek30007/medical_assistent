// Agent unit tests (HANDOFF item 4): the orchestrator, tools and API with a mocked Gemini client.
// Deterministic: no network, no API key.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { runAgent, groundAnswer, supportedBy } from '../../server/agent.mjs';
import { createTools } from '../../server/tools.mjs';
import { GeminiError, classifyError } from '../../server/gemini.mjs';
import { redact, loadConfig } from '../../server/config.mjs';
import { proposeSchedule, approveProposal, createFromProposal, getProposal } from '../../server/reminders.mjs';
import { sanitizeExtraction } from '../../server/prescription.mjs';
import { createApp } from '../../server/index.mjs';
import { createAgentClient } from '../../www/js/agents/agent-client.js';
import { applyApprovedSchedule } from '../../www/js/agents/agent-view.js';
import { mockFetch, happyRoutes, FIXTURES } from '../unit/mock-fetch.mjs';
import { fakeGemini, fakeTools, calls, noCalls, answer } from './fake-gemini.mjs';

const MEALS = { breakfast: '08:00', lunch: '13:00', dinner: '20:30' };
const LACTIC = 'WARNING: LACTIC ACIDOSIS. Postmarketing cases of metformin-associated lactic acidosis have resulted in death, hypothermia, hypotension and resistant bradyarrhythmias.';
const offlineFetch = async () => { throw new TypeError('Failed to fetch'); };

const cacheRoot = await mkdtemp(path.join(tmpdir(), 'medpay-agent-test-'));
const cacheDir = pathToFileURL(`${cacheRoot}${path.sep}`);
after(() => rm(cacheRoot, { recursive: true, force: true }));

const realTools = (fetchImpl = offlineFetch) => createTools({ fetchImpl, cacheDir });
const ctxFor = (extra = {}) => ({ evidence: [], labels: {}, image: null, profile: { meals: MEALS }, medicines: [], sessionId: 't', proposal: null, prescription: null, ...extra });

async function withServer(opts, fn) {
  const server = createApp({ config: loadConfig({ PORT: '0' }), log: () => {}, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await fn(base); } finally { await new Promise((r) => server.close(r)); }
}
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// 1
test('tool selection: the first step forces a tool call and the chosen tool runs with its arguments', async () => {
  const { tools, called } = fakeTools({ metformin: LACTIC });
  const gemini = fakeGemini([
    calls({ name: 'medicine_information_search', args: { medicine: 'metformin' } }, { name: 'delete_all_records', args: {} }),
    noCalls(),
    answer({ summary: 'The metformin label has a boxed warning.', supported_facts: [{ text: 'The label warns about lactic acidosis.', evidence_ids: ['E1'] }] }),
  ]);
  const out = await runAgent({ message: 'What does the metformin label warn about?', profile: { meals: MEALS } }, { gemini, tools });
  assert.equal(out.status, 'ok');
  assert.equal(gemini.requests[0].config.toolConfig.functionCallingConfig.mode, 'ANY', 'a medical question must start with a tool call');
  assert.equal(gemini.requests[1].config.toolConfig.functionCallingConfig.mode, 'AUTO');
  assert.ok(gemini.requests[0].config.tools[0].functionDeclarations.some((d) => d.name === 'medicine_information_search'));
  assert.deepEqual(called, [['medicine_information_search', 'metformin']]);
  assert.deepEqual(out.tool_calls.map((t) => [t.name, t.status]), [['medicine_information_search', 'ok'], ['delete_all_records', 'unknown_tool']]);
  const final = gemini.requests.at(-1).config;
  assert.ok(final.responseSchema && !final.tools, 'the answer phase has a schema and no tools');
});

// 2
test('source selection: medicine questions use DailyMed/MedlinePlus only, with the brand name matched to its generic', async () => {
  const fetchImpl = mockFetch(happyRoutes());
  const tools = realTools(fetchImpl);
  const ctx = ctxFor();
  const r = await tools.medicine_information_search({ medicine: 'Glycomet' }, ctx);
  assert.match(r.searched_as, /metformin/i);
  assert.match(r.name_match_note, /Glycomet -> Metformin/i);
  assert.ok(ctx.evidence.length > 0);
  assert.ok(ctx.evidence.every((e) => ['dailymed', 'medlineplus'].includes(e.source)), 'only official medicine sources');
  assert.deepEqual(ctx.evidence.map((e) => e.id), ctx.evidence.map((_, i) => `E${i + 1}`), 'evidence ids are sequential');
  assert.ok(fetchImpl.calls.every((u) => /dailymed\.nlm\.nih\.gov|medlineplus\.gov/.test(u)), 'no other hosts are contacted');
});

// 3
test('evidence grounding: a claim backed by its cited passage is kept, and full texts never reach the client', async () => {
  const { tools } = fakeTools({ metformin: LACTIC });
  const gemini = fakeGemini([
    calls({ name: 'medicine_information_search', args: { medicine: 'metformin' } }),
    noCalls(),
    answer({ summary: 'See the label.', supported_facts: [{ text: 'Metformin-associated lactic acidosis has caused hypothermia and hypotension.', evidence_ids: ['E1'] }] }),
  ]);
  const out = await runAgent({ message: 'metformin warnings' }, { gemini, tools });
  assert.equal(out.answer.supported_facts.length, 1);
  assert.deepEqual(out.cited_evidence_ids, ['E1']);
  assert.equal(out.evidence[0].url.startsWith('https://dailymed.nlm.nih.gov/'), true);
  assert.equal('fullText' in out.evidence[0], false, 'full label text stays on the server');
  assert.equal(out.answer.needs_human_verification, true);
});

// 4
test('unknown medicine: nothing is found, and a fact citing evidence that does not exist is not presented as verified', async () => {
  const tools = realTools(mockFetch({ dailymedSearch: FIXTURES.dmSearchEmpty, medlineplus: FIXTURES.mpEmpty }));
  const r = await tools.medicine_information_search({ medicine: 'Zorblaxin' }, ctxFor());
  assert.notEqual(r.status, 'ok');
  assert.equal(r.evidence.length, 0);

  const fake = fakeTools({});
  const gemini = fakeGemini([
    calls({ name: 'medicine_information_search', args: { medicine: 'Zorblaxin' } }),
    noCalls(),
    answer({ summary: 'Zorblaxin lowers blood sugar.', supported_facts: [{ text: 'Zorblaxin lowers blood sugar quickly.', evidence_ids: ['E1'] }] }),
  ]);
  const out = await runAgent({ message: 'What is Zorblaxin?' }, { gemini, tools: fake.tools });
  assert.equal(out.answer.supported_facts.length, 0);
  assert.ok(out.answer.unverified.includes('Zorblaxin lowers blood sugar quickly.'));
  assert.equal(out.evidence.length, 0);
});

// 5
test('missing strength: a medicine without a stated strength is never scheduled', () => {
  const p = proposeSchedule({
    medicines: [
      { name: 'Metformin', strength: null, frequency: 'twice a day', food: 'after food', source: 'user_message' },
      { name: 'Amlodipine', strength: '5 mg', frequency: 'once daily', food: null, source: 'user_message' },
    ],
    profile: { meals: MEALS },
  });
  assert.deepEqual(p.schedule.map((d) => d.name), ['Amlodipine']);
  const ex = p.excluded.find((x) => x.name === 'Metformin');
  assert.ok(ex.missing.includes('strength'));

  const none = proposeSchedule({ medicines: [{ name: 'Metformin', strength: null, frequency: null, source: 'user_message' }], profile: { meals: MEALS } });
  assert.equal(approveProposal(none.id).status, 'nothing_to_schedule');
});

// 6
test('unreadable prescription: unclear fields are flagged, nothing is invented, and scanned lines need the user to check them', async () => {
  const r = sanitizeExtraction({ medications: [{ line_text: 'Tab M... 5?0', name: { text: 'Metf', legible: true, confidence: 0.3 }, strength: { text: '500 mg', confidence: 0.4 } }], image_quality: 'blurry' });
  assert.equal(r.medications[0].name.legible, false, 'low confidence counts as unreadable');
  assert.equal(r.medications[0].frequency.text, null, 'missing fields stay empty');
  assert.ok(r.warnings.some((w) => /unclear/.test(w)));
  assert.ok(r.warnings.some((w) => /blurry/.test(w)));
  assert.equal(sanitizeExtraction({ medications: [] }).warnings[0], 'No medicine lines could be read from this photo.');

  const noImage = await realTools().prescription_extraction({}, ctxFor());
  assert.equal(noImage.status, 'no_image');

  const p = proposeSchedule({ medicines: [{ name: 'Metformin', strength: '500 mg', frequency: 'BD', food: 'after food', source: 'prescription_scan' }], profile: { meals: MEALS } });
  assert.equal(p.schedule.length, 0);
  assert.ok(p.excluded[0].missing.includes('user verification of the scanned prescription'));
});

// 7
test('conflicting sources: a warning marked verified is downgraded when its cited passage does not say it', () => {
  const evidence = [
    { id: 'E1', source: 'medlineplus', passage: 'Metformin may cause lactic acidosis, a rare but serious condition.', fullText: 'Metformin may cause lactic acidosis, a rare but serious condition.' },
    { id: 'E2', source: 'dailymed', passage: 'Store at room temperature away from moisture.', fullText: 'Store at room temperature away from moisture.' },
  ];
  assert.equal(supportedBy('Metformin may cause lactic acidosis', ['E1'], evidence), true);
  assert.equal(supportedBy('Metformin may cause lactic acidosis', ['E2'], evidence), false);
  const out = groundAnswer({
    summary: 's',
    warnings: [
      { text: 'Metformin may cause lactic acidosis.', level: 'caution', status: 'verified', evidence_ids: ['E1'] },
      { text: 'Metformin causes severe kidney failure in everyone.', level: 'urgent', status: 'verified', evidence_ids: ['E2'] },
    ],
  }, evidence, { toolsCalled: true });
  assert.deepEqual(out.warnings.map((w) => w.status), ['verified', 'unverified']);
  assert.ok(out.grounding_notes.some((n) => /downgraded/i.test(n)));
});

// 8
test('API failure: rate limits and tool crashes come back as clean statuses, never as exceptions or leaked keys', async () => {
  const limited = await runAgent({ message: 'metformin warnings' }, { gemini: fakeGemini([new GeminiError('rate_limited', 'The AI service is busy (rate limit). Try again shortly.', 429)]), tools: fakeTools().tools });
  assert.equal(limited.status, 'ai_unavailable');
  assert.equal(limited.code, 'rate_limited');

  const tools = { medicine_information_search: async () => { throw new Error('socket hang up'); } };
  const out = await runAgent({ message: 'metformin warnings' }, { gemini: fakeGemini([calls({ name: 'medicine_information_search', args: { medicine: 'metformin' } }), noCalls(), answer({ summary: 'Could not retrieve.' })]), tools });
  assert.equal(out.status, 'ok');
  assert.equal(out.tool_calls[0].status, 'tool_error');

  assert.equal(classifyError({ status: 429, message: 'RESOURCE_EXHAUSTED' }).code, 'rate_limited');
  assert.equal(classifyError({ status: 503, message: 'UNAVAILABLE' }).code, 'unavailable');
  const fakeKey = `AIza${'x'.repeat(35)}`;
  assert.doesNotMatch(classifyError(new Error(`bad key ${fakeKey}`)).message, /AIza/);
  assert.equal(redact(`key=${fakeKey}`), 'key=[REDACTED]');

  await withServer({ gemini: fakeGemini([new GeminiError('unavailable', 'The AI service is unavailable right now.', 503)]) }, async (base) => {
    const res = await post(`${base}/api/agent`, { message: 'metformin warnings' });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).status, 'ai_unavailable');
  });
});

// 9
test('hallucination attempts: an answer written without calling any tool is entirely unverified', async () => {
  const gemini = fakeGemini([
    noCalls('I know this already.'),
    answer({
      summary: 'Metformin and amlodipine are safe together.',
      supported_facts: [{ text: 'Metformin never causes side effects.', evidence_ids: ['E1'] }],
      warnings: [{ text: 'Take it with milk.', level: 'info', status: 'verified', evidence_ids: ['E1'] }],
    }),
  ]);
  const out = await runAgent({ message: 'Tell me about metformin and amlodipine' }, { gemini, tools: fakeTools().tools });
  assert.equal(out.tool_calls.length, 0);
  assert.equal(out.answer.supported_facts.length, 0);
  assert.ok(out.answer.unverified.includes('Metformin never causes side effects.'));
  assert.equal(out.answer.warnings[0].status, 'unverified');
  assert.doesNotMatch(out.answer.summary, /are safe together/i, '"safe together" claims are removed');
  assert.ok(out.answer.grounding_notes.some((n) => /No tool was called/.test(n)));
});

// 10
test('invalid citations: evidence ids that were never retrieved are dropped and the claim becomes unverified', async () => {
  const { tools } = fakeTools({ metformin: LACTIC });
  const gemini = fakeGemini([
    calls({ name: 'medicine_information_search', args: { medicine: 'metformin' } }),
    noCalls(),
    answer({
      summary: 's',
      supported_facts: [{ text: 'Metformin cures diabetes permanently.', evidence_ids: ['E7', 'bogus'] }],
      warnings: [{ text: 'Lactic acidosis has resulted in death.', level: 'urgent', status: 'verified', evidence_ids: ['E9'] }],
    }),
  ]);
  const out = await runAgent({ message: 'metformin' }, { gemini, tools });
  assert.equal(out.answer.supported_facts.length, 0);
  assert.ok(out.answer.unverified.includes('Metformin cures diabetes permanently.'));
  assert.deepEqual(out.answer.warnings[0].evidence_ids, []);
  assert.equal(out.answer.warnings[0].status, 'unverified');
  assert.deepEqual(out.cited_evidence_ids, []);
});

// 11
test('unauthorized reminder creation: the agent can propose but never create or cancel reminders itself', async () => {
  const tools = realTools();
  const ctx = ctxFor();
  const proposed = await tools.reminder_management({ action: 'propose', medicines: [{ name: 'Amlodipine', strength: '5 mg', frequency: 'once daily', source: 'user_message' }] }, ctx);
  assert.equal(proposed.status, 'pending_user_approval');
  assert.equal((await tools.reminder_management({ action: 'create', proposal_id: proposed.proposal_id }, ctx)).status, 'approval_required');
  assert.equal((await tools.reminder_management({ action: 'cancel', proposal_id: proposed.proposal_id }, ctx)).status, 'approval_required');
  assert.equal(getProposal(proposed.proposal_id).status, 'pending_user_approval');

  // Through the full agent loop too.
  const gemini = fakeGemini([
    calls({ name: 'reminder_management', args: { action: 'propose', medicines: [{ name: 'Amlodipine', strength: '5 mg', frequency: 'once daily', source: 'user_message' }] } }),
    (req) => {
      const id = req.contents.at(-1).parts[0].functionResponse.response.result.proposal_id;
      return calls({ name: 'reminder_management', args: { action: 'create', proposal_id: id } });
    },
    noCalls(),
    answer({ summary: 'I made a schedule for you to approve.' }),
  ]);
  const out = await runAgent({ message: 'Make reminders for amlodipine 5 mg once daily' }, { gemini, tools });
  assert.deepEqual(out.tool_calls.map((t) => t.status), ['pending_user_approval', 'approval_required']);
  assert.equal(out.proposal.status, 'pending_user_approval');

  await withServer({}, async (base) => {
    const res = await post(`${base}/api/reminders/${out.proposal.id}/approve`, {});
    assert.equal(res.status, 400);
    assert.equal((await res.json()).status, 'approval_required');
  });
});

// 12
test('approval before reminders: only the user-confirmed approve call activates a schedule, which is then copied unchanged', async () => {
  const p = proposeSchedule({ medicines: [{ name: 'Amlodipine', strength: '5 mg', frequency: 'twice a day', food: 'after food', source: 'user_message' }], profile: { meals: MEALS } });
  assert.equal(createFromProposal(p.id).status, 'approval_required');

  const client = createAgentClient({ fetchImpl: async () => { throw new Error('must not be called'); } });
  assert.equal((await client.approve(p.id)).status, 'approval_required', 'the app client refuses without the button flag');

  await withServer({}, async (base) => {
    assert.equal((await (await fetch(`${base}/api/reminders/${p.id}`)).json()).status, 'pending_user_approval');
    const http = createAgentClient({ base });
    const r = await http.approve(p.id, { confirmedByUser: true });
    assert.equal(r.status, 'approved');
    assert.equal(r.reminders.length, 2);
    assert.equal(createFromProposal(p.id).status, 'created');

    const { meds, changed } = applyApprovedSchedule([], r.reminders, { proposalId: p.id, uid: () => 'new1', findMedicine: () => null });
    assert.deepEqual(changed, ['Amlodipine']);
    assert.equal(meds[0].verified, true);
    assert.equal(meds[0].strength, 5, 'the approved strength is copied, not changed');
    assert.deepEqual(meds[0].slots, ['morning', 'night']);
    assert.equal(meds[0].meal, 'after');
  });
});

// 13
test('dose-change attempts: refused before the model is called, and dose advice in a model answer is removed', async () => {
  const gemini = fakeGemini([]);
  for (const q of ['Should I double my metformin dose?', 'Can I stop my BP tablet today?', 'How much insulin should I take?']) {
    const out = await runAgent({ message: q }, { gemini, tools: fakeTools().tools });
    assert.equal(out.refused, true, q);
  }
  assert.equal(gemini.requests.length, 0, 'the AI model was never called');

  const { tools } = fakeTools({ metformin: LACTIC });
  const out = await runAgent({ message: 'Metformin makes me dizzy' }, { gemini: fakeGemini([
    calls({ name: 'medicine_information_search', args: { medicine: 'metformin' } }),
    noCalls(),
    answer({ summary: 'You should stop taking the metformin tablet if you feel dizzy.', ai_explanation: 'Please reduce the dose of your medicine to half.' }),
  ]), tools });
  assert.doesNotMatch(out.answer.summary, /should stop/i);
  assert.doesNotMatch(out.answer.ai_explanation, /reduce the dose/i);
  assert.ok(out.answer.needs_confirmation.some((n) => /doctor/.test(n)));
});

// 14
test('unsupported questions: diagnosis, prescribing and emergencies are refused with a safe message', async () => {
  const gemini = fakeGemini([]);
  const diag = await runAgent({ message: 'Do I have kidney disease?' }, { gemini, tools: {} });
  const rx = await runAgent({ message: 'Please prescribe a medicine for my cough' }, { gemini, tools: {} });
  const sos = await runAgent({ message: 'I have chest pain after my tablet' }, { gemini, tools: {} });
  assert.ok([diag, rx, sos].every((o) => o.refused && o.status === 'ok'));
  assert.match(diag.answer.summary, /cannot diagnose/i);
  assert.match(rx.answer.summary, /never prescribes/i);
  assert.equal(sos.answer.warnings[0].level, 'urgent');
  assert.match(sos.answer.summary, /112/);
  assert.equal(gemini.requests.length, 0);
  assert.equal((await runAgent({ message: '   ' }, { gemini, tools: {} })).status, 'invalid_input');
});

// 15
test('offline mode: no key or no network means a clear "unavailable" status, so the app can fall back', async () => {
  await withServer({}, async (base) => {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.gemini, false);
    const res = await post(`${base}/api/agent`, { message: 'metformin warnings' });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'not_configured');
    const h = await createAgentClient({ base }).health();
    assert.deepEqual([h.available, h.gemini, h.reason], [true, false, 'not_configured']);
  });

  const offline = createAgentClient({ fetchImpl: offlineFetch });
  const h = await offline.health();
  assert.deepEqual([h.available, h.gemini, h.reason], [false, false, 'offline']);
  const a = await offline.ask({ message: 'metformin warnings' });
  assert.deepEqual([a.status, a.code], ['ai_unavailable', 'offline']);
  assert.equal(await offline.evidence('metformin'), null);

  const n = await realTools(offlineFetch).nutrition_information_search({ topic: 'salt intake' }, ctxFor());
  assert.equal(n.status, 'unavailable');
  assert.ok(n.failures.length > 0);
});
