// Unit tests for official-source retrieval. Deterministic: uses trimmed REAL responses
// (tests/fixtures) through a mock fetch. Live checks live in tests/integration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockFetch, happyRoutes, FIXTURES } from './mock-fetch.mjs';
import {
  retrieveForMedicine, retrieveForQuestion, validateMedicineName, classifyQuestion, selectSources,
  checkInteractionInEvidence, detectConflicts, validateCitation, toCitations, SOURCES, pickBestLabel,
} from '../../www/js/agents/retrieval.js';
import { matchText } from '../../www/js/scanner.js';
import { interpret } from '../../www/js/agents/helper.js';

const SETID = 'b8004451-7b26-425b-b5ea-cbb1b08e30e3';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

// 1 ------------------------------------------------------------------------------------------
test('1. successful retrieval returns real documents with full citation fields', async () => {
  const f = mockFetch(happyRoutes());
  const r = await retrieveForMedicine('metformin', { fetchImpl: f });
  assert.equal(r.status, 'ok');
  assert.ok(r.evidence.length >= 4, 'expected label sections + MedlinePlus summaries');
  for (const e of r.evidence) {
    assert.ok(e.sourceName && e.title && e.url && e.passage && e.documentId, 'every evidence item has source, title, url, passage, id');
    assert.match(e.retrievedAt, ISO);
    assert.ok(e.fullText.includes(e.passage.replace(/\.\.\.$/, '').slice(0, 100)), 'passage is taken from the retrieved text');
    assert.ok(SOURCES[e.source].domains.some((d) => new URL(e.url).hostname.endsWith(d)), 'url is on the official domain');
  }
  const dm = r.evidence.filter((e) => e.source === 'dailymed');
  assert.ok(dm.every((e) => e.documentId === SETID), 'DailyMed document id is the real setid from the search response');
  assert.ok(dm.some((e) => e.section === 'Drug interactions'));
  assert.ok(r.evidence.some((e) => e.source === 'medlineplus' && e.url === 'https://medlineplus.gov/druginfo/meds/a696005.html'));
  assert.equal(r.needsHumanVerification, true);
  assert.ok(f.calls.some((u) => u.includes('drug_name=metformin')));
  assert.ok(f.calls.some((u) => u.includes(`/spls/${SETID}.xml`)));
});

test('1b. label picker prefers the oral single-ingredient product (regression: injection was chosen)', () => {
  // titles copied from real DailyMed search results for levothyroxine / metformin
  const list = [
    { setid: 'inj', title: 'LEVOTHYROXINE SODIUM INJECTION, POWDER, LYOPHILIZED, FOR SOLUTION [ZYDUS PHARMACEUTICALS USA INC.]' },
    { setid: 'tab', title: 'LEVOTHYROXINE SODIUM TABLET [LUPIN PHARMACEUTICALS, INC.]' },
  ];
  assert.equal(pickBestLabel(list, 'levothyroxine').setid, 'tab');
  const fixture = JSON.parse(FIXTURES.dmSearch).data;
  assert.equal(pickBestLabel(fixture, 'metformin').setid, SETID, 'single-ingredient tablet beats sitagliptin/metformin combination');
  assert.equal(pickBestLabel(fixture, 'zzqx'), null, 'no unrelated label is picked');
});

// 2 ------------------------------------------------------------------------------------------
test('2. missing medicine: reported as not found, no evidence, no safety claim', async () => {
  const f = mockFetch({ dailymedSearch: FIXTURES.dmSearchEmpty, medlineplus: FIXTURES.mpEmpty });
  const r = await retrieveForMedicine('zzqxfakedrug', { fetchImpl: f });
  assert.equal(r.status, 'not_found');
  assert.equal(r.evidence.length, 0);
  assert.match(r.message, /not found/i);
  assert.doesNotMatch(r.message, /\bsafe\b/i);
});

// 3 ------------------------------------------------------------------------------------------
test('3. invalid medicine names are rejected before any network call', async () => {
  for (const bad of ['', '  ', 'ab', '#@!', '12345', 'x'.repeat(80)]) {
    const f = mockFetch(happyRoutes());
    const r = await retrieveForMedicine(bad, { fetchImpl: f });
    assert.equal(r.status, 'invalid_input', `"${bad}" should be invalid`);
    assert.equal(f.calls.length, 0, 'no request is made for invalid input');
  }
  assert.equal(validateMedicineName('Metformin 500').ok, true);
});

// 4 ------------------------------------------------------------------------------------------
test('4. API unavailable: network error and HTTP 503 are reported, nothing verified', async () => {
  const down = await retrieveForMedicine('metformin', { fetchImpl: mockFetch({ dailymedSearch: new TypeError('Failed to fetch'), medlineplus: { status: 503, body: 'Service Unavailable' } }) });
  assert.equal(down.status, 'unavailable');
  assert.equal(down.evidence.length, 0);
  assert.match(down.message, /nothing has been verified/i);
  assert.equal(down.attempts.find((a) => a.source === 'medlineplus').httpStatus, 503);

  const partial = await retrieveForMedicine('metformin', { fetchImpl: mockFetch({ ...happyRoutes(), medlineplus: new TypeError('Failed to fetch') }) });
  assert.equal(partial.status, 'partial');
  assert.ok(partial.evidence.every((e) => e.source === 'dailymed'));
});

test('4b. a slow source times out instead of hanging', async () => {
  const never = (url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const r = await retrieveForMedicine('metformin', { fetchImpl: never, timeoutMs: 50 });
  assert.equal(r.status, 'unavailable');
  assert.ok(r.attempts.every((a) => /in time/.test(a.message)));
});

// 5 ------------------------------------------------------------------------------------------
test('5. empty or malformed responses are not treated as data', async () => {
  const empty = await retrieveForMedicine('metformin', { fetchImpl: mockFetch({ dailymedSearch: '', medlineplus: '   ' }) });
  assert.equal(empty.status, 'empty');
  assert.equal(empty.evidence.length, 0);
  const junk = await retrieveForMedicine('metformin', { fetchImpl: mockFetch({ dailymedSearch: '<html>error</html>', medlineplus: '{"unexpected":true}' }) });
  assert.equal(junk.evidence.length, 0);
  assert.notEqual(junk.status, 'ok');
});

// 6 ------------------------------------------------------------------------------------------
test('6. conflicting information between MedPay table and official label is flagged', async () => {
  const r = await retrieveForMedicine('metformin', { fetchImpl: mockFetch(happyRoutes()) });
  // Label names the class "calcium channel blockers"; MedPay's table has no metformin+amlodipine entry.
  const amlo = checkInteractionInEvidence(r.evidence, 'amlodipine');
  assert.equal(amlo.result, 'mentioned');
  assert.equal(amlo.matchedTerm, 'calcium channel blocker');
  assert.ok(amlo.evidence.fullText.includes('calcium channel blockers'));
  const c1 = detectConflicts(false, amlo);
  assert.equal(c1.conflict, true);
  assert.equal(c1.needsHumanVerification, true);

  // Table lists an interaction the label does not mention -> also a conflict, not a reassurance.
  const other = checkInteractionInEvidence(r.evidence, 'zzqxfakedrug');
  assert.equal(other.result, 'not_mentioned');
  assert.equal(other.safe, null);
  assert.equal(detectConflicts(true, other).conflict, true);
});

// 7 ------------------------------------------------------------------------------------------
test('7. unreadable or incomplete input (garbled OCR) produces no match and no lookup', async () => {
  assert.deepEqual(matchText('|||  ~~ 0O0 :: ##'), []);
  assert.deepEqual(matchText(''), []);
  const v = validateMedicineName('G!yc0m#t $$');
  assert.equal(v.ok, false);
  assert.equal(v.code, 'unreadable');
  const f = mockFetch(happyRoutes());
  assert.equal((await retrieveForMedicine('G!yc0m#t $$', { fetchImpl: f })).status, 'invalid_input');
  assert.equal(f.calls.length, 0);
});

// 8 ------------------------------------------------------------------------------------------
test('8. unsupported medical questions are escalated, never answered or looked up', async () => {
  const qs = ['Should I double my metformin dose?', 'Can you prescribe a medicine for my BP?', 'How much insulin should I take?', 'Do I have diabetes?', 'I have chest pain after my tablet'];
  for (const q of qs) {
    assert.equal(classifyQuestion(q).type, 'unsupported', q);
    const f = mockFetch(happyRoutes());
    const r = await retrieveForQuestion(q, { fetchImpl: f });
    assert.equal(r.status, 'unsupported');
    assert.equal(r.escalate, true);
    assert.equal(f.calls.length, 0);
    const h = interpret(q, { meds: [], profile: { meals: {}, conditions: [] } });
    assert.equal(h.intent, 'unsupported');
    assert.notEqual(h.action?.type, 'reminders');
  }
  assert.match(classifyQuestion('I have chest pain').reason, /emergency/i);
});

// 9 ------------------------------------------------------------------------------------------
test('9. fabricated or incorrect citations are rejected', async () => {
  const r = await retrieveForMedicine('metformin', { fetchImpl: mockFetch(happyRoutes()) });
  // every genuine citation must pass - including later sections of the same label (regression)
  for (const c of toCitations(r.evidence)) assert.equal(validateCitation(c, r.evidence).valid, true, `${c.source} ${c.section}`);
  const real = toCitations(r.evidence).find((c) => c.section === 'Drug interactions');

  const wrongDomain = { ...real, url: 'https://example.com/metformin' };
  assert.equal(validateCitation(wrongDomain, r.evidence).valid, false);

  const notRetrieved = { ...real, documentId: '00000000-0000-0000-0000-000000000000', url: 'https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=00000000-0000-0000-0000-000000000000' };
  const v2 = validateCitation(notRetrieved, r.evidence);
  assert.equal(v2.valid, false);
  assert.ok(v2.errors.some((e) => /retrieved/.test(e)));

  const alteredPassage = { ...real, passage: 'Metformin is completely safe with every other medicine.' };
  assert.equal(validateCitation(alteredPassage, r.evidence).valid, false);

  const unknownSource = { ...real, source: 'wikipedia' };
  assert.equal(validateCitation(unknownSource, r.evidence).valid, false);
});

// 10 -----------------------------------------------------------------------------------------
test('10. nutrition questions route to ICMR-NIN/WHO (no API, flagged); medicine questions to DailyMed/MedlinePlus', async () => {
  assert.equal(classifyQuestion('What should I eat for vitamin B12?').type, 'nutrition');
  assert.deepEqual(selectSources('nutrition'), ['icmr_nin', 'who']);
  const f = mockFetch(happyRoutes());
  const n = await retrieveForQuestion('Which foods have more protein?', { fetchImpl: f });
  assert.equal(n.status, 'no_api');
  assert.equal(f.calls.length, 0, 'no fake endpoint is called for sources without an API');
  assert.equal(n.needsHumanVerification, true);
  assert.equal(n.limitations.length, 2);
  assert.deepEqual(n.references.map((x) => x.url), ['https://www.nin.res.in/', 'https://www.who.int/']);

  assert.equal(classifyQuestion('Is metformin safe with amlodipine?').type, 'medicine');
  assert.deepEqual(selectSources('medicine').slice(0, 2), ['dailymed', 'medlineplus']);
  const m = await retrieveForQuestion('metformin', { fetchImpl: mockFetch(happyRoutes()) });
  assert.deepEqual([...new Set(m.evidence.map((e) => e.source))].sort(), ['dailymed', 'medlineplus']);
});
