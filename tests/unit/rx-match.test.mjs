// Unit tests for medicine candidate matching (www/js/rx/match.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCandidates, rxnormCandidates } from '../../www/js/rx/match.js';
import { mockFetch, FIXTURES } from './mock-fetch.mjs';

test('candidates carry medicine identity only (no strength, dose, times or schedule)', () => {
  const m = matchCandidates('Glycomet');
  assert.ok(m.candidates.length >= 1);
  assert.equal(m.candidates[0].medId, 'metformin');
  assert.equal(m.candidates[0].exact, true);
  for (const c of m.candidates) {
    assert.equal('strength' in c, false);
    assert.equal('strengths' in c, false);
    assert.equal('dose' in c, false);
    assert.equal('times' in c, false);
    assert.equal('slots' in c, false);
  }
});

test('look-alike names flag ambiguous: true when top scores are close', () => {
  const customMeds = [
    { id: 'med-a', generic: 'Losartan', brands: ['Losar'], aliases: [] },
    { id: 'med-b', generic: 'Losamide', brands: ['Losan'], aliases: [] },
  ];
  const m = matchCandidates('Losax', { medicines: customMeds });
  assert.equal(m.candidates.length, 2);
  assert.equal(m.ambiguous, true);
  assert.match(m.reason, /look alike/i);
});

test('unreadable or too-short names produce no candidates', () => {
  assert.deepEqual(matchCandidates(null).candidates, []);
  assert.deepEqual(matchCandidates('ab').candidates, []);
});

test('rxnormCandidates uses saved RxNorm responses via mockFetch', async () => {
  const f1 = mockFetch({ rxnorm: FIXTURES.rxnormHit });
  const hits = await rxnormCandidates('metfornin', { fetchImpl: f1 });
  assert.ok(f1.calls[0].includes('rxnav.nlm.nih.gov'));
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].rxcui, '6809');
  assert.equal(hits[0].medId, null);
  assert.equal('strength' in hits[0], false);

  const f2 = mockFetch({ rxnorm: FIXTURES.rxnormEmpty });
  const none = await rxnormCandidates('zzqxv', { fetchImpl: f2 });
  assert.deepEqual(none, []);
});
