// LIVE integration tests for downloadable official documents (CDSCO, ICMR-NIN, WHO).
// Run via `npm run test:live`. Needs internet; no Gemini API key needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDocumentText, findPassages, toEvidence } from '../../server/sources/official-docs.mjs';
import { loadConfig } from '../../server/config.mjs';
import { validateCitation } from '../../www/js/agents/retrieval.js';

const cacheDir = loadConfig().cacheDir;

test('live: WHO salt & diet fact sheets download and yield verified passages', async () => {
  const doc = await getDocumentText('who_salt', { useCache: false, timeoutMs: 30000 });
  assert.equal(doc.httpStatus, 200);
  const hits = findPassages(doc, ['sodium', 'salt'], { max: 2 });
  assert.ok(hits.length >= 1, 'expected salt/sodium passages from WHO');
  const ev = toEvidence(doc, hits[0]);
  assert.equal(validateCitation(ev, [ev]).valid, true);
});

test('live: ICMR-NIN Dietary Guidelines PDF downloads and parses passages', async () => {
  const doc = await getDocumentText('icmr_dgi', { cacheDir, timeoutMs: 120000 });
  assert.equal(doc.httpStatus, 200);
  assert.ok(doc.pages.length > 5);
  const hits = findPassages(doc, ['salt', 'fibre'], { max: 2 });
  assert.ok(hits.length >= 1, 'expected nutrition passages from ICMR-NIN PDF');
  const ev = toEvidence(doc, hits[0]);
  assert.equal(validateCitation(ev, [ev]).valid, true);
});

test('live: CDSCO banned-drugs PDF downloads and parses passages', async () => {
  const doc = await getDocumentText('cdsco_banned', { cacheDir, timeoutMs: 120000 });
  assert.equal(doc.httpStatus, 200);
  assert.ok(doc.pages.length >= 1);
  const hits = findPassages(doc, ['nimesulide', 'phenformin'], { max: 2 });
  assert.ok(hits.length >= 1, 'expected drug entries from CDSCO banned PDF');
  const ev = toEvidence(doc, hits[0]);
  assert.equal(validateCitation(ev, [ev]).valid, true);
});
