// Retrieval from official publications that have NO API but ARE published as downloadable
// documents (verified by real requests on 2026-11-29):
//   - CDSCO "Banned Drugs" list (PDF behind https://cdsco.gov.in/opencms/opencms/en/BannedDrugs)
//   - ICMR-NIN "Dietary Guidelines for Indians" booklet (PDF linked from https://www.nin.res.in/)
//   - WHO fact sheets (HTML): salt reduction, healthy diet, hypertension, diabetes
// Documents are downloaded by the server, converted to text, cached on disk with their fetch time,
// and searched for passages. A homepage loading is never treated as retrieved information.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cleanText } from '../../www/js/agents/retrieval.js';

export const DOCUMENTS = {
  cdsco_banned: {
    source: 'cdsco', sourceName: 'CDSCO (Central Drugs Standard Control Organisation, India)',
    title: 'List of drugs prohibited for manufacture and sale through gazette notifications under Section 26A (CDSCO "Banned Drugs")',
    url: 'https://cdsco.gov.in/opencms/resources/UploadCDSCOWeb/2018/UploadAlertsFiles/banneddrugs_1.pdf',
    landing: 'https://cdsco.gov.in/opencms/opencms/en/BannedDrugs', kind: 'pdf',
    caveat: 'This is the list CDSCO links as "Banned Drugs" (uploaded 2018). Later notifications may not be included. Not being on this list does NOT mean a medicine is approved or safe.',
  },
  icmr_dgi: {
    source: 'icmr_nin', sourceName: 'ICMR-National Institute of Nutrition',
    title: 'Dietary Guidelines for Indians (booklet, English)',
    url: 'https://www.nin.res.in/downloads/DGI_Booklet_English_CMYK.pdf',
    landing: 'https://www.nin.res.in/dietaryguidelines2024.html', kind: 'pdf',
  },
  who_salt: { source: 'who', sourceName: 'World Health Organization', title: 'Salt reduction (WHO fact sheet)', url: 'https://www.who.int/news-room/fact-sheets/detail/salt-reduction', kind: 'html' },
  who_diet: { source: 'who', sourceName: 'World Health Organization', title: 'Healthy diet (WHO fact sheet)', url: 'https://www.who.int/news-room/fact-sheets/detail/healthy-diet', kind: 'html' },
  who_hypertension: { source: 'who', sourceName: 'World Health Organization', title: 'Hypertension (WHO fact sheet)', url: 'https://www.who.int/news-room/fact-sheets/detail/hypertension', kind: 'html' },
  who_diabetes: { source: 'who', sourceName: 'World Health Organization', title: 'Diabetes (WHO fact sheet)', url: 'https://www.who.int/news-room/fact-sheets/detail/diabetes', kind: 'html' },
};

const CACHE_MS = 7 * 24 * 3600 * 1000;

async function pdfToPages(buf) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: true, verbosity: 0 }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const c = await (await doc.getPage(p)).getTextContent();
    pages.push(c.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim());
  }
  return pages;
}

function htmlToPages(html) {
  const main = html.match(/<article[\s\S]*?<\/article>/i)?.[0] || html.match(/<main[\s\S]*?<\/main>/i)?.[0] || html;
  const text = cleanText(main.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|li|h\d|div|tr)>/gi, '. '));
  return [text.replace(/(\.\s*){2,}/g, '. ')];
}

// Returns { id, ...meta, pages[], retrievedAt, httpStatus, fromCache }
export async function getDocumentText(id, { fetchImpl = globalThis.fetch, cacheDir, timeoutMs, useCache = true } = {}) {
  const meta = DOCUMENTS[id];
  if (!meta) throw Object.assign(new Error(`Unknown document ${id}`), { code: 'unknown_document' });
  const timeout = timeoutMs ?? (meta.kind === 'pdf' ? 120000 : 30000);
  const cacheFile = cacheDir ? new URL(`${id}.json`, cacheDir) : null;
  if (useCache && cacheFile) {
    try {
      const c = JSON.parse(await readFile(cacheFile, 'utf8'));
      if (Date.now() - Date.parse(c.retrievedAt) < CACHE_MS && c.pages?.length) return { id, ...meta, ...c, fromCache: true };
    } catch { /* not cached yet */ }
  }
  let res;
  try {
    res = await fetchImpl(meta.url, { headers: { 'User-Agent': 'Mozilla/5.0 (MedPay medicine companion; document retrieval)' }, signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    throw Object.assign(new Error(`${meta.sourceName} document could not be downloaded.`), { code: 'unavailable' });
  }
  if (!res.ok) throw Object.assign(new Error(`${meta.sourceName} returned HTTP ${res.status}.`), { code: 'unavailable', status: res.status });
  const pages = meta.kind === 'pdf' ? await pdfToPages(await res.arrayBuffer()) : htmlToPages(await res.text());
  if (!pages.join('').trim()) throw Object.assign(new Error(`${meta.sourceName} document had no readable text.`), { code: 'empty', status: res.status });
  const record = { pages, retrievedAt: new Date().toISOString(), httpStatus: res.status };
  if (cacheFile) {
    await mkdir(cacheDir, { recursive: true }).catch(() => {});
    await writeFile(cacheFile, JSON.stringify(record)).catch(() => {});
  }
  return { id, ...meta, ...record, fromCache: false };
}

// Finds passages around any of the terms. Spacing-insensitive (PDF text often splits words).
export function findPassages(doc, terms, { max = 3, radius = 220 } = {}) {
  const out = [];
  const squash = (s) => s.toLowerCase().replace(/\s+/g, '');
  doc.pages.forEach((page, i) => {
    // map squashed index -> original index
    const map = []; let sq = '';
    for (let k = 0; k < page.length; k++) if (!/\s/.test(page[k])) { map.push(k); sq += page[k].toLowerCase(); }
    for (const term of terms) {
      const t = squash(term);
      if (t.length < 3) continue;
      let from = 0, at;
      while ((at = sq.indexOf(t, from)) >= 0 && out.length < max * 4) {
        const start = map[at];
        const passage = page.slice(Math.max(0, start - radius), start + radius + term.length).trim();
        out.push({ term, page: doc.pages.length > 1 ? i + 1 : null, passage: `${start - radius > 0 ? '...' : ''}${passage}${start + radius < page.length ? '...' : ''}`, at: start });
        from = at + t.length;
      }
    }
  });
  // de-duplicate overlapping passages
  const seen = new Set();
  return out.filter((p) => { const k = `${p.page}:${Math.round(p.at / 300)}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, max);
}

export function toEvidence(doc, passage, extra = {}) {
  return {
    source: doc.source, sourceName: doc.sourceName, title: doc.title, url: doc.url, documentId: doc.url,
    section: passage.page ? `Page ${passage.page}` : 'Document text', passage: passage.passage,
    fullText: doc.pages.join(' '), retrievedAt: doc.retrievedAt, httpStatus: doc.httpStatus, fromCache: !!doc.fromCache, ...extra,
  };
}
