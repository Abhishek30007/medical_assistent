// Medicine-name matching for prescription review.
// Returns *candidates* for a person to choose from - never a confirmed medicine.
// Candidates carry identity only (which medicine, which written term matched, how closely).
// They deliberately carry no strength, dose or schedule: a similar name must never be used
// to fill in what the prescription says.

import { MEDICINES } from '../data/medicines.js';

const RXNORM_APPROX = (term) => `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encodeURIComponent(term)}&maxEntries=8&option=1`;

// Common OCR / handwriting confusions, applied to both sides before comparing.
const fold = (s) => String(s || '').toLowerCase()
  .replace(/[^a-z0-9]/g, '')
  .replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd')
  .replace(/0/g, 'o').replace(/1/g, 'l').replace(/5/g, 's').replace(/8/g, 'b').replace(/6/g, 'b');

export function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

export const similarity = (a, b) => {
  const x = fold(a); const y = fold(b);
  if (!x || !y) return 0;
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length);
};

function termsFor(med) {
  const t = [{ term: med.generic.split(/[\s(]/)[0], kind: 'generic' }];
  med.brands.forEach((b) => t.push({ term: b, kind: 'brand' }));
  (med.aliases || []).forEach((a) => t.push({ term: a, kind: 'alias' }));
  return t.filter((x) => fold(x.term).length >= 3);
}

export const MIN_SCORE = 0.6;
// Two candidates closer than this are flagged as a look-alike risk.
export const AMBIGUITY_GAP = 0.1;

/**
 * @param {string|null} name   the name as read (may be null when unreadable)
 * @param {{limit?: number, medicines?: Array}} opts
 * @returns {{query: string|null, candidates: Array, ambiguous: boolean, reason: string}}
 */
export function matchCandidates(name, opts = {}) {
  const limit = opts.limit ?? 4;
  const meds = opts.medicines || MEDICINES;
  if (!name || fold(name).length < 3) return { query: name ?? null, candidates: [], ambiguous: false, reason: 'No readable name to compare.' };

  // Compare the whole reading and each word of it (handles "Glycomet SR" or stray marks).
  const pieces = [name, ...String(name).split(/\s+/)].filter((p) => fold(p).length >= 3);
  const best = new Map();
  meds.forEach((med) => {
    termsFor(med).forEach(({ term, kind }) => {
      pieces.forEach((p) => {
        const score = similarity(p, term);
        const cur = best.get(med.id);
        if (score >= MIN_SCORE && (!cur || score > cur.score)) {
          best.set(med.id, { medId: med.id, generic: med.generic, matchedTerm: term, kind, score: +score.toFixed(2), exact: score === 1, source: 'MedPay reference table' });
        }
      });
    });
  });
  const candidates = [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  const ambiguous = candidates.length > 1 && candidates[0].score - candidates[1].score < AMBIGUITY_GAP;
  let reason;
  if (!candidates.length) reason = 'Not similar to any medicine in MedPay’s reference table.';
  else if (ambiguous) reason = 'Several medicines look alike - pick the one on the prescription, or ask the pharmacist.';
  else if (candidates[0].exact) reason = 'Spelling matches a known name. Still confirm it against the prescription.';
  else reason = 'Close, but not an exact spelling. Confirm against the prescription.';
  return { query: name, candidates, ambiguous, reason };
}

// Optional online lookup: RxNorm approximate-term search (US National Library of Medicine).
// Adds candidates for medicines outside the local table. Same rule: names only.
export async function rxnormCandidates(name, { fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  if (!name || fold(name).length < 3) return [];
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(RXNORM_APPROX(name), ctrl ? { signal: ctrl.signal } : undefined);
    if (!res.ok) return [];
    const json = JSON.parse(await res.text());
    const seen = new Set();
    // RxNorm scores are not on a 0-1 scale, so only its rank is passed on.
    return (json?.approximateGroup?.candidate || [])
      .filter((c) => c.name && c.rxcui && !seen.has(c.rxcui) && seen.add(c.rxcui))
      .map((c) => ({ medId: null, generic: c.name, matchedTerm: c.name, kind: 'rxnorm', rxcui: c.rxcui, rank: Number(c.rank) || null, score: null, exact: false, source: 'RxNorm (NLM)', url: `https://mor.nlm.nih.gov/RxNav/search?searchBy=RXCUI&searchTerm=${encodeURIComponent(c.rxcui)}` }))
      .slice(0, 4);
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}
