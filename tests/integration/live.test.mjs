// LIVE integration tests: real HTTP requests to the official sources. Needs internet.
// Run with: npm run test:live   (kept out of `npm test` so unit tests stay deterministic)
// Writes what was actually retrieved to tests/integration/live-results.json for the audit report.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { retrieveForMedicine, retrieveForQuestion, checkInteractionInEvidence, validateCitation, toCitations } from '../../www/js/agents/retrieval.js';

const log = { runAt: new Date().toISOString(), node: process.version, results: [] };
const record = (name, data) => log.results.push({ name, ...data });
after(() => writeFileSync(new URL('./live-results.json', import.meta.url), `${JSON.stringify(log, null, 2)}\n`));

for (const med of ['metformin', 'amlodipine', 'levothyroxine']) {
  test(`live: ${med} is retrieved from DailyMed and MedlinePlus with valid citations`, async () => {
    const r = await retrieveForMedicine(med, { timeoutMs: 20000 });
    record(`retrieve ${med}`, {
      status: r.status, attempts: r.attempts,
      documents: [...new Map(r.evidence.map((e) => [e.documentId, { source: e.source, documentId: e.documentId, title: e.title, url: e.url }])).values()],
      sample: r.evidence.slice(0, 3).map((e) => ({ source: e.source, section: e.section, passage: e.passage.slice(0, 300), retrievedAt: e.retrievedAt })),
    });
    assert.equal(r.status, 'ok', JSON.stringify(r.attempts));
    assert.ok(r.attempts.every((a) => a.httpStatus === 200));
    for (const c of toCitations(r.evidence)) assert.equal(validateCitation(c, r.evidence).valid, true);
    assert.ok(r.evidence.some((e) => e.source === 'dailymed' && e.section === 'Drug interactions'));
    const label = r.evidence.find((e) => e.source === 'dailymed');
    assert.match(label.title, /TABLET|CAPSULE/i, `expected an oral product label, got: ${label.title}`);
    assert.doesNotMatch(label.title, /INJECTION/i);
  });
}

test('live: unknown medicine is reported as not found by both APIs', async () => {
  const r = await retrieveForMedicine('zzqxfakedrug', { timeoutMs: 20000 });
  record('retrieve zzqxfakedrug', { status: r.status, attempts: r.attempts });
  assert.equal(r.status, 'not_found');
  assert.ok(r.attempts.every((a) => a.httpStatus === 200 && a.outcome === 'not_found'));
});

test('live: metformin label mentions calcium channel blockers (missing from MedPay table)', async () => {
  const r = await retrieveForMedicine('metformin', { timeoutMs: 20000 });
  const c = checkInteractionInEvidence(r.evidence, 'amlodipine');
  record('label check metformin vs amlodipine', { result: c.result, matchedTerm: c.matchedTerm, passage: c.evidence?.passage, url: c.evidence?.url });
  assert.equal(c.result, 'mentioned');
});

test('live: nutrition question makes no request to an invented endpoint', async () => {
  const r = await retrieveForQuestion('What should I eat for vitamin B12?');
  record('nutrition routing', { status: r.status, references: r.references, limitations: r.limitations });
  assert.equal(r.status, 'no_api');
});

for (const [name, url] of [['CDSCO', 'https://cdsco.gov.in/'], ['ICMR-NIN', 'https://www.nin.res.in/'], ['WHO', 'https://www.who.int/']]) {
  test(`live: ${name} website is reachable (page level only - no public API used)`, async () => {
    let status = null;
    try { status = (await fetch(url, { signal: AbortSignal.timeout(25000) })).status; } catch (e) { status = `error: ${e.message}`; }
    record(`${name} homepage`, { url, status, note: 'No documented public API for medicine/diet guidance; not used for retrieval.' });
    assert.equal(status, 200);
  });
}
