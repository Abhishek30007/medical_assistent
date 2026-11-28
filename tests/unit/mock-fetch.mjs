// Deterministic fetch stand-in for unit tests. Serves the trimmed real responses in
// tests/fixtures and records every URL requested. Never touches the network.
import { readFileSync } from 'node:fs';

const fx = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

export const FIXTURES = {
  dmSearch: fx('dailymed-search-metformin.json'),
  dmSearchEmpty: fx('dailymed-search-not-found.json'),
  dmSpl: fx('dailymed-spl-metformin.xml'),
  mp: fx('medlineplus-metformin.json'),
  mpEmpty: fx('medlineplus-not-found.json'),
  rxnormHit: fx('rxnorm-approx-metfornin.json'),
  rxnormEmpty: fx('rxnorm-approx-not-found.json'),
};

const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => body });

// routes: { dailymedSearch, dailymedSpl, medlineplus, rxnorm } -> body string | { status, body } | Error
export function mockFetch(routes = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const pick = url.includes('/spls.json') ? routes.dailymedSearch
      : url.includes('/spls/') ? routes.dailymedSpl
        : url.includes('connect.medlineplus.gov') ? routes.medlineplus
          : url.includes('rxnav.nlm.nih.gov') ? routes.rxnorm : undefined;
    if (pick instanceof Error) throw pick;
    if (pick === undefined) throw new TypeError('Failed to fetch');
    if (typeof pick === 'object') return response(pick.body, pick.status);
    return response(pick);
  };
  fn.calls = calls;
  return fn;
}

export const happyRoutes = () => ({ dailymedSearch: FIXTURES.dmSearch, dailymedSpl: FIXTURES.dmSpl, medlineplus: FIXTURES.mp });
