// Official-source retrieval for MedPay's agents.
//
// What is retrieved live (documented public APIs, verified with real requests):
//   - DailyMed (US NLM) SPL web services: label search + full label XML, sections by LOINC code
//   - MedlinePlus Connect (US NIH): drug information summaries by medicine name
// What has NO documented public API for this information (reported, never invented):
//   - CDSCO, ICMR-NIN, WHO guidance text  -> only cited at the page level, flagged for human verification
//
// Every piece of evidence carries: source name, document id, title, real URL, the passage
// extracted from the retrieved document, the retrieval timestamp and an HTTP status.
// Works in the browser, the Capacitor app and Node 18+ (uses global fetch, no DOM APIs).

export const SOURCES = {
  dailymed: {
    name: 'DailyMed (US National Library of Medicine)', home: 'https://dailymed.nlm.nih.gov/', api: true,
    domains: ['dailymed.nlm.nih.gov'],
  },
  medlineplus: {
    name: 'MedlinePlus (US National Institutes of Health)', home: 'https://medlineplus.gov/', api: true,
    domains: ['medlineplus.gov', 'connect.medlineplus.gov'],
  },
  cdsco: {
    name: 'CDSCO (Central Drugs Standard Control Organisation, India)', home: 'https://cdsco.gov.in/', api: false, domains: ['cdsco.gov.in'],
    limitation: 'CDSCO publishes approvals and banned-combination lists as web pages and PDFs; it has no documented public API, so MedPay cannot check Indian approval status automatically.',
  },
  icmr_nin: {
    name: 'ICMR-National Institute of Nutrition', home: 'https://www.nin.res.in/', api: false, domains: ['nin.res.in', 'www.nin.res.in'],
    limitation: 'ICMR-NIN publishes dietary guidelines and food tables as PDFs; it has no documented public API. Diet targets in MedPay are a manual summary and are not live-retrieved.',
  },
  who: {
    name: 'World Health Organization', home: 'https://www.who.int/', api: false, domains: ['who.int', 'www.who.int'],
    limitation: 'WHO\'s public API (Global Health Observatory) serves statistics, not medicine or diet guidance text. Guidance such as salt limits is published as documents and is not live-retrieved.',
  },
};

// LOINC section codes used in DailyMed structured product labels
const SPL_SECTIONS = {
  '34067-9': 'Indications and usage',
  '34068-7': 'Dosage and administration',
  '34070-3': 'Contraindications',
  '43685-7': 'Warnings and precautions',
  '34071-1': 'Warnings',
  '34073-7': 'Drug interactions',
};

const DM = 'https://dailymed.nlm.nih.gov/dailymed/services/v2';
const MP_CONNECT = 'https://connect.medlineplus.gov/service';
const PASSAGE_MAX = 600;

// ------------------------------------------------------------------ input checks
export function validateMedicineName(raw) {
  const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, code: 'empty', message: 'No medicine name was given.' };
  if (name.length < 3) return { ok: false, code: 'too_short', message: 'The medicine name is too short to look up.' };
  if (name.length > 60) return { ok: false, code: 'too_long', message: 'The medicine name is too long - enter one medicine at a time.' };
  if (!/^[a-z][a-z0-9 .\-+/()]*$/i.test(name) || !/[a-z]{3}/i.test(name)) {
    return { ok: false, code: 'unreadable', message: 'The medicine name could not be read. Please type it as printed on the strip.' };
  }
  return { ok: true, name };
}

// ------------------------------------------------------------------ question routing
const UNSUPPORTED = [
  [/\b(double|triple|increase|decrease|reduce|change|adjust|skip|stop|quit)\b.{0,30}\b(dose|dosage|tablet|pill|medicine|medication|insulin|it)\b/i, 'Changing a dose or stopping a medicine must be decided by your doctor.'],
  [/\bhow (much|many)\b(?!(?:\s+\w+){0,2}\s+(?:salt|sodium|sugar|protein|fibre|fiber|calcium|vitamin|b12|water|potassium|iron|food|calories?)\b[^?.!]*\b(?:eat|drink|consume|daily|day|allowed|recommended)\b).{0,30}\b(should|can|do)\b/i, 'MedPay cannot decide how much medicine you should take - follow your prescription or ask your doctor.'],
  [/\b(prescribe|recommend|suggest)\b.{0,30}\b(medicine|medication|drug|tablet|pill)\b/i, 'MedPay never prescribes medicines.'],
  [/\b(diagnos|what (disease|illness)|do i have)\b/i, 'MedPay cannot diagnose conditions.'],
  [/\b(chest pain|can'?t breathe|breathless|faint|unconscious|stroke|seizure|overdose|bleeding heavily|suicid)/i, 'This may be an emergency - call your doctor or emergency services (112) now.'],
];

export function classifyQuestion(text) {
  const t = String(text ?? '').toLowerCase();
  for (const [re, reason] of UNSUPPORTED) if (re.test(t)) return { type: 'unsupported', reason };
  if (/\b(eat|food|diet|meal|nutrient|nutrition|protein|carb|fibre|fiber|calcium|vitamin|b12|salt|sodium|potassium|iron)\b/i.test(t)
    && !/\b(tablet|pill|capsule|interaction|dose|side effect|safe with)\b/i.test(t)) {
    return { type: 'nutrition' };
  }
  return { type: 'medicine' };
}

export function selectSources(type) {
  if (type === 'medicine') return ['dailymed', 'medlineplus', 'cdsco'];
  if (type === 'nutrition') return ['icmr_nin', 'who'];
  return [];
}

// ------------------------------------------------------------------ http
export class RetrievalError extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status; }
}

async function getText(url, { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  if (!fetchImpl) throw new RetrievalError('unavailable', 'No network client available.');
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetchImpl(url, { signal: ctrl?.signal, headers: { Accept: 'application/json, application/xml;q=0.9, */*;q=0.5' } });
  } catch (e) {
    throw new RetrievalError('unavailable', e?.name === 'AbortError' ? 'The source did not respond in time.' : 'The source could not be reached (offline, or blocked by the browser).');
  } finally { if (timer) clearTimeout(timer); }
  if (!res.ok) throw new RetrievalError('unavailable', `The source returned HTTP ${res.status}.`, res.status);
  const body = await res.text();
  if (!body || !body.trim()) throw new RetrievalError('empty', 'The source returned an empty response.', res.status);
  return { body, status: res.status };
}

async function getJSON(url, opts) {
  const { body, status } = await getText(url, opts);
  try { return { json: JSON.parse(body), status }; } catch { throw new RetrievalError('empty', 'The source returned a response that is not valid data.', status); }
}

// ------------------------------------------------------------------ text helpers
const decode = (s) => s
  .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
export const cleanText = (html) => decode(String(html ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const clip = (s, n = PASSAGE_MAX) => (s.length > n ? `${s.slice(0, n).replace(/\s\S*$/, '')}...` : s);

// Extracts sections from a DailyMed SPL XML document by LOINC code.
export function extractSplSections(xml) {
  const out = {};
  for (const [code, label] of Object.entries(SPL_SECTIONS)) {
    const at = xml.indexOf(`code="${code}"`);
    if (at < 0) continue;
    const start = xml.lastIndexOf('<section', at);
    // find the matching </section> for this section, accounting for nested sections
    let depth = 0, i = start, end = -1;
    const re = /<section[\s>]|<\/section>/g;
    re.lastIndex = start;
    let m;
    while ((m = re.exec(xml))) {
      if (m[0].startsWith('</')) { depth--; if (depth === 0) { end = m.index; break; } } else depth++;
      i = m.index;
    }
    const raw = xml.slice(start, end > 0 ? end : start + 20000);
    const text = cleanText(raw.replace(/<code[^>]*\/>/g, ''));
    if (text) out[code] = { label, text };
  }
  const title = xml.match(/<title>([\s\S]*?)<\/title>/);
  return { sections: out, title: title ? cleanText(title[1]) : '' };
}

// Picks the label whose title best matches the medicine: single-ingredient first.
export function pickBestLabel(results, name) {
  const n = name.toLowerCase().split(' ')[0];
  const scored = results.map((r) => {
    const t = String(r.title || '').toLowerCase();
    let s = 0;
    if (t.startsWith(n)) s += 3;
    if (t.includes(n)) s += 2;
    if (!/\band\b|\//.test(t.split('[')[0])) s += 2; // not a combination product
    // MedPay tracks medicines taken at home: prefer oral forms, avoid injections and other routes.
    if (/\b(tablet|capsule|oral)\b/.test(t)) s += 2;
    if (/\b(injection|injectable|infusion|intravenous|ophthalmic|topical|cream|ointment|gel|patch|suppositor)/.test(t)) s -= 4;
    return { r, s };
  }).filter((x) => String(x.r.title || '').toLowerCase().includes(n) && x.s >= 2).sort((a, b) => b.s - a.s);
  return scored[0]?.r || null;
}

// ------------------------------------------------------------------ source adapters
export async function retrieveDailyMed(name, opts = {}) {
  const searchUrl = `${DM}/spls.json?drug_name=${encodeURIComponent(name)}&pagesize=10`;
  const { json, status } = await getJSON(searchUrl, opts);
  const list = Array.isArray(json?.data) ? json.data : null;
  if (!list) throw new RetrievalError('empty', 'DailyMed returned an unexpected response.', status);
  if (!list.length) return { found: false, searchUrl, status };
  const best = pickBestLabel(list, name);
  if (!best) return { found: false, searchUrl, status };

  const xmlUrl = `${DM}/spls/${encodeURIComponent(best.setid)}.xml`;
  const doc = await getText(xmlUrl, opts);
  const { sections } = extractSplSections(doc.body);
  const retrievedAt = new Date().toISOString();
  const pageUrl = `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=${best.setid}`;
  const evidence = Object.entries(sections).map(([code, s]) => ({
    source: 'dailymed', sourceName: SOURCES.dailymed.name,
    documentId: best.setid, title: best.title, url: pageUrl, apiUrl: xmlUrl,
    section: s.label, sectionCode: code, passage: clip(s.text), fullText: s.text,
    retrievedAt, httpStatus: doc.status,
  }));
  if (!evidence.length) throw new RetrievalError('empty', 'The DailyMed label had none of the expected sections.', doc.status);
  return { found: true, searchUrl, status: doc.status, evidence };
}

export async function retrieveMedlinePlus(name, opts = {}) {
  const url = `${MP_CONNECT}?mainSearchCriteria.v.cs=2.16.840.1.113883.6.88&mainSearchCriteria.v.dn=${encodeURIComponent(name)}&knowledgeResponseType=application/json`;
  const { json, status } = await getJSON(url, opts);
  if (!json?.feed) throw new RetrievalError('empty', 'MedlinePlus returned an unexpected response.', status);
  const entries = json.feed.entry || [];
  if (!entries.length) return { found: false, searchUrl: url, status };
  const retrievedAt = new Date().toISOString();
  const evidence = entries.map((e) => {
    const link = (e.link?.[0]?.href || '').replace(/\?utm_[^#]*$/, '');
    const text = cleanText(e.summary?._value || '');
    return {
      source: 'medlineplus', sourceName: SOURCES.medlineplus.name,
      documentId: link, title: cleanText(e.title?._value || ''), url: link, apiUrl: url,
      section: 'Summary', passage: clip(text), fullText: text, retrievedAt, httpStatus: status,
    };
  }).filter((e) => e.url && e.passage);
  if (!evidence.length) throw new RetrievalError('empty', 'MedlinePlus entries had no readable text.', status);
  return { found: true, searchUrl: url, status, evidence };
}

// ------------------------------------------------------------------ orchestration
// Returns { status, type, evidence[], attempts[], limitations[], needsHumanVerification, retrievedAt }
// status: ok | partial | not_found | invalid_input | unavailable | unsupported | no_api
export async function retrieveForMedicine(rawName, opts = {}) {
  const v = validateMedicineName(rawName);
  const base = { type: 'medicine', evidence: [], attempts: [], limitations: [SOURCES.cdsco.limitation], retrievedAt: new Date().toISOString() };
  if (!v.ok) return { ...base, status: 'invalid_input', message: v.message, needsHumanVerification: true };

  const adapters = { dailymed: retrieveDailyMed, medlineplus: retrieveMedlinePlus };
  const results = await Promise.all(Object.entries(adapters).map(async ([id, fn]) => {
    try {
      const r = await fn(v.name, opts);
      return { source: id, outcome: r.found ? 'found' : 'not_found', httpStatus: r.status, url: r.searchUrl, evidence: r.evidence || [] };
    } catch (e) {
      return { source: id, outcome: e.code || 'unavailable', httpStatus: e.status ?? null, message: e.message, evidence: [] };
    }
  }));
  const evidence = results.flatMap((r) => r.evidence);
  const attempts = results.map(({ evidence: _e, ...a }) => a);
  let status;
  if (evidence.length && results.every((r) => r.outcome === 'found')) status = 'ok';
  else if (evidence.length) status = 'partial';
  else if (results.every((r) => r.outcome === 'not_found')) status = 'not_found';
  else if (results.some((r) => r.outcome === 'empty') && !results.some((r) => r.outcome === 'unavailable')) status = 'empty';
  else status = 'unavailable';
  return {
    ...base, status, evidence, attempts, name: v.name,
    // Patient-facing guidance always needs a pharmacist or doctor to confirm it applies to this person.
    needsHumanVerification: true,
    message: {
      ok: 'Found in official sources.',
      partial: 'Found in some official sources; others could not be checked.',
      not_found: `"${v.name}" was not found in DailyMed or MedlinePlus. Check the spelling or ask your pharmacist - MedPay will not guess.`,
      empty: 'The official sources returned no usable information.',
      unavailable: 'Official sources could not be reached right now. Nothing has been verified - try again when online or ask your pharmacist.',
    }[status],
  };
}

export async function retrieveForQuestion(question, opts = {}) {
  const c = classifyQuestion(question);
  if (c.type === 'unsupported') {
    return { status: 'unsupported', type: 'unsupported', evidence: [], attempts: [], limitations: [], needsHumanVerification: true, escalate: true, message: c.reason, retrievedAt: new Date().toISOString() };
  }
  if (c.type === 'nutrition') {
    return {
      status: 'no_api', type: 'nutrition', sources: selectSources('nutrition'), evidence: [], attempts: [],
      limitations: [SOURCES.icmr_nin.limitation, SOURCES.who.limitation], needsHumanVerification: true,
      references: selectSources('nutrition').map((id) => ({ source: id, sourceName: SOURCES[id].name, url: SOURCES[id].home, level: 'site (not a specific document)' })),
      message: 'No public API exists for ICMR-NIN or WHO diet guidance, so these answers come from MedPay\'s manual summary and should be confirmed with a dietitian or doctor.',
      retrievedAt: new Date().toISOString(),
    };
  }
  return retrieveForMedicine(opts.medicine || question, opts);
}

// ------------------------------------------------------------------ interactions & conflicts
// Looks for another medicine in a retrieved label's Drug Interactions / Warnings text.
// Absence is reported as "not mentioned", never as "safe".
// Labels often name a drug class ("thiazides", "NSAIDs") instead of the medicine itself.
export const CLASS_TERMS = {
  hydrochlorothiazide: ['thiazide', 'diuretic'], ibuprofen: ['nsaid', 'nonsteroidal anti-inflammatory'], diclofenac: ['nsaid', 'nonsteroidal anti-inflammatory'],
  aspirin: ['salicylate', 'antiplatelet', 'nsaid'], clopidogrel: ['antiplatelet', 'p2y12'], warfarin: ['anticoagulant', 'vitamin k antagonist'],
  telmisartan: ['angiotensin ii receptor', 'arb', 'renin-angiotensin'], losartan: ['angiotensin ii receptor', 'arb', 'renin-angiotensin'],
  amlodipine: ['calcium channel blocker'], atenolol: ['beta-blocker', 'beta blocker', 'beta-adrenergic'],
  atorvastatin: ['statin', 'hmg-coa'], rosuvastatin: ['statin', 'hmg-coa'], glimepiride: ['sulfonylurea', 'insulin secretagogue'],
  metformin: ['biguanide'], omeprazole: ['proton pump inhibitor'], pantoprazole: ['proton pump inhibitor'],
  potassium: ['potassium supplement', 'potassium-containing'], spironolactone: ['potassium-sparing', 'aldosterone antagonist'],
  levothyroxine: ['thyroid hormone'], calcium: ['calcium carbonate', 'antacid'],
};

export function checkInteractionInEvidence(evidence, otherName) {
  const name = String(otherName || '').toLowerCase().split(/[\s(]/)[0];
  const terms = [name, ...(CLASS_TERMS[name] || [])];
  const pool = evidence.filter((e) => e.source === 'dailymed' && /interaction|warning|contraindication/i.test(e.section));
  if (!pool.length) return { result: 'no_data', safe: null, message: 'No interaction section was retrieved, so this combination could not be checked. This does not mean it is safe.' };
  for (const term of terms) {
    const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}`, 'i');
    for (const e of pool) {
      const m = re.exec(e.fullText);
      if (!m) continue;
      const idx = m.index;
      const passage = e.fullText.slice(Math.max(0, idx - 160), idx + 240).trim();
      return { result: 'mentioned', matchedTerm: term, safe: null, evidence: { ...e, passage: `...${passage}...` }, message: `The official label mentions ${term === name ? otherName : `"${term}" (the class ${otherName} belongs to)`} in its ${e.section.toLowerCase()} section. Ask your doctor or pharmacist.` };
    }
  }
  return { result: 'not_mentioned', safe: null, message: `${otherName} is not mentioned in the retrieved label. This does NOT prove the combination is safe - ask your pharmacist.` };
}

// Compares MedPay's built-in interaction table with what the retrieved label says.
export function detectConflicts(localInteraction, labelCheck) {
  if (!localInteraction && labelCheck.result === 'mentioned') {
    return { conflict: true, needsHumanVerification: true, message: 'The official label mentions this combination but MedPay\'s built-in table does not. Treat it as a possible interaction and ask your pharmacist.' };
  }
  if (localInteraction && labelCheck.result === 'not_mentioned') {
    return { conflict: true, needsHumanVerification: true, message: 'MedPay\'s built-in table lists an interaction, but the retrieved label does not mention it. The sources disagree - ask your pharmacist.' };
  }
  return { conflict: false, needsHumanVerification: labelCheck.result !== 'mentioned' ? true : !!localInteraction };
}

// ------------------------------------------------------------------ citation audit
// A citation is valid only if it points to an allowed official domain AND matches a document
// that was actually retrieved in this session AND its passage appears in that document's text.
export function validateCitation(citation, retrieved) {
  const errors = [];
  let host = '';
  try { host = new URL(citation.url).hostname; } catch { errors.push('URL is not valid'); }
  const src = SOURCES[citation.source];
  if (!src) errors.push(`Unknown source "${citation.source}"`);
  else if (host && !src.domains.some((d) => host === d || host.endsWith(`.${d}`))) errors.push(`URL host ${host} does not belong to ${src.name}`);
  // A document (e.g. one DailyMed label) yields several sections with the same URL and id,
  // so the passage must appear in at least one retrieved section of that document.
  const matches = (retrieved || []).filter((e) => e.url === citation.url && e.documentId === citation.documentId);
  if (!matches.length) errors.push('Citation does not match any document retrieved in this session');
  else {
    const p = String(citation.passage || '').replace(/^\.{3}|\.{3}$/g, '').trim();
    if (!p || !matches.some((m) => m.fullText.includes(p.slice(0, 120)))) errors.push('Quoted passage does not appear in the retrieved document');
  }
  return { valid: errors.length === 0, errors };
}

// Builds the audited answer shape every agent response must carry.
export function toCitations(evidence) {
  return evidence.map((e) => ({
    sourceName: e.sourceName, title: e.title, url: e.url, documentId: e.documentId,
    section: e.section, passage: e.passage, retrievedAt: e.retrievedAt, source: e.source,
  }));
}
