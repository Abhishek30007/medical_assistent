// Prescription recognition evaluation: runs preprocessing + an engine over labelled images
// and scores every critical field with exact match.
//
// Outcomes per field:
//   written & legible : correct | wrong | abstained (null)
//   not written       : correct_null | false_fill
//   reject (overwritten/illegible on purpose): rejected | false_accept
// "exact-match accuracy" = (correct + correct_null + rejected) / all.
// "wrong-value rate" = (wrong + false_fill + false_accept) / all  <- the safety number.

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decodePng, encodePng } from './png.mjs';
import { preprocess } from '../../www/js/rx/preprocess.js';
import { extractPrescription, FIELDS } from '../../www/js/rx/extract.js';
import { tesseractToLines, readWithGemini } from '../../www/js/rx/engines.js';
import { matchCandidates, similarity } from '../../www/js/rx/match.js';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');

let cvPromise;
export function loadCv() {
  if (!cvPromise) {
    cvPromise = (async () => {
      const cv = require('@techstark/opencv-js');
      // The Emscripten module is "thenable" in a way that never settles with await, so wait
      // for the runtime by polling instead.
      for (let i = 0; !cv.Mat && i < 600; i++) await new Promise((r) => setTimeout(r, 50));
      if (!cv.Mat) throw new Error('OpenCV.js did not initialise');
      // Wrapped: resolving a promise with the thenable module object would hang again.
      return { cv };
    })();
  }
  return cvPromise;
}

export async function createTesseract() {
  const { createWorker } = require('tesseract.js');
  const langPath = path.join(ROOT, 'www', 'vendor', 'tesseract', 'lang');
  const local = existsSync(path.join(langPath, 'eng.traineddata.gz'));
  const w = await createWorker('eng', 1, local ? { langPath, gzip: true, cachePath: path.join(HERE, '.cache') } : { cachePath: path.join(HERE, '.cache') });
  return w;
}

export function loadLabels() {
  const sets = [JSON.parse(readFileSync(path.join(HERE, 'labels.json'), 'utf8')).samples];
  const realDir = path.join(HERE, 'real');
  if (existsSync(path.join(realDir, 'labels.json'))) {
    sets.push(JSON.parse(readFileSync(path.join(realDir, 'labels.json'), 'utf8')).samples.map((s) => ({ ...s, file: `real/${s.file}`, synthetic: false })));
  }
  return sets.flat();
}

// ------------------------------------------------------------------ scoring
const N = {
  name: (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, ''),
  strength: (v) => String(v).toLowerCase().replace(/\s+/g, ''),
  dosage: (v) => String(v).toLowerCase().replace(/\s+/g, ' ').trim(),
  route: (v) => String(v).toLowerCase(),
  frequency: (v) => String(v?.code ?? v).toUpperCase(),
  duration: (v) => String(v).toLowerCase().trim(),
};

export function scoreField(key, truthItem, predField) {
  const pred = predField?.value ?? null;
  const reject = (truthItem.reject || []).includes(key);
  const truth = truthItem[key];
  if (reject) return pred === null ? 'rejected' : 'false_accept';
  if (truth === null || truth === undefined) return pred === null ? 'correct_null' : 'false_fill';
  if (pred === null) return 'abstained';
  return N[key](pred) === N[key](truth) ? 'correct' : 'wrong';
}

// Pairs each labelled medicine with the extracted item whose text best matches its name
// (falls back to the same position only for unused items). Extra extracted items are spurious.
function align(truthItems, items) {
  const used = new Set();
  const mapped = new Array(truthItems.length).fill(null);
  // Pass 1: match by name similarity so missed items never steal a later medicine's slot.
  truthItems.forEach((t, i) => {
    let best = -1; let bestS = 0;
    items.forEach((it, j) => {
      if (used.has(j)) return;
      const s = Math.max(0, ...String(it.text).split(/\s+/).map((w) => similarity(w, t.name)));
      if (s > bestS) { bestS = s; best = j; }
    });
    if (bestS >= 0.5 && best >= 0) { used.add(best); mapped[i] = items[best]; }
  });
  // Pass 2: positional fallback for items whose name was unreadable/rejected.
  truthItems.forEach((_, i) => {
    if (!mapped[i] && !used.has(i) && items[i]) { used.add(i); mapped[i] = items[i]; }
  });
  return { mapped, spurious: items.length - used.size };
}

export function scoreSample(label, extraction) {
  const { mapped, spurious } = align(label.items, extraction.items);
  const items = label.items.map((t, i) => {
    const it = mapped[i];
    const fields = Object.fromEntries(FIELDS.map((k) => [k, scoreField(k, t, it?.[k])]));
    const read = it?.name?.value ?? null;
    const m = matchCandidates(read || (it ? it.name.raw : null));
    return {
      truth: t,
      found: !!it,
      fields,
      predicted: it ? Object.fromEntries(FIELDS.map((k) => [k, it[k].value?.code ?? it[k].value])) : null,
      raw: it ? Object.fromEntries(FIELDS.map((k) => [k, it[k].raw])) : null,
      candidates: m.candidates.map((c) => c.medId),
      candidateTop1: m.candidates[0]?.medId === t.medId,
      candidateAny: m.candidates.some((c) => c.medId === t.medId),
    };
  });
  return { items, spurious };
}

export function summarise(results) {
  const outcomes = ['correct', 'wrong', 'abstained', 'correct_null', 'false_fill', 'rejected', 'false_accept'];
  const blank = () => Object.fromEntries(outcomes.map((o) => [o, 0]));
  const by = (filter) => {
    const perField = Object.fromEntries(FIELDS.map((k) => [k, blank()]));
    let items = 0; let found = 0; let top1 = 0; let any = 0; let spurious = 0; let rejectTotal = 0; let rejectOk = 0;
    results.filter(filter).forEach((r) => {
      spurious += r.score.spurious;
      r.score.items.forEach((it) => {
        items++; if (it.found) found++; if (it.candidateTop1) top1++; if (it.candidateAny) any++;
        FIELDS.forEach((k) => { perField[k][it.fields[k]]++; if (['rejected', 'false_accept'].includes(it.fields[k])) { rejectTotal++; if (it.fields[k] === 'rejected') rejectOk++; } });
      });
    });
    const fields = Object.fromEntries(FIELDS.map((k) => {
      const c = perField[k]; const total = outcomes.reduce((n, o) => n + c[o], 0);
      const legible = c.correct + c.wrong + c.abstained;
      return [k, { ...c, total, exactMatch: total ? +((c.correct + c.correct_null + c.rejected) / total).toFixed(3) : null, readCorrectly: legible ? +(c.correct / legible).toFixed(3) : null, wrongValueRate: total ? +((c.wrong + c.false_fill + c.false_accept) / total).toFixed(3) : null }];
    }));
    return { samples: results.filter(filter).length, items, itemsFound: found, spuriousItems: spurious, candidateTop1: items ? +(top1 / items).toFixed(3) : null, candidateInList: items ? +(any / items).toFixed(3) : null, rejection: { total: rejectTotal, correctlyRejected: rejectOk }, fields };
  };
  const cats = [...new Set(results.map((r) => r.category))];
  return { overall: by(() => true), byCategory: Object.fromEntries(cats.map((c) => [c, by((r) => r.category === c)])) };
}

// ------------------------------------------------------------------ running
function matToPng(cv, mat) {
  return encodePng(mat.cols, mat.rows, mat.data, mat.channels());
}

async function runTesseract(worker, png) {
  await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
  const { data } = await worker.recognize(png, {}, { blocks: true, text: true });
  return tesseractToLines(data);
}

/**
 * @param {{engine: 'tesseract'|'gemini', usePreprocess: boolean, worker?: any, samples?: Array, geminiKey?: string, geminiModel?: string, log?: Function}} o
 */
export async function evaluate(o) {
  const cv = o.usePreprocess ? (await loadCv()).cv : null;
  const samples = o.samples || loadLabels();
  const results = [];
  for (const s of samples) {
    const file = path.join(HERE, s.file);
    const buf = readFileSync(file);
    let pre = null;
    let image = buf;
    let ocr;
    const t0 = Date.now();
    if (o.engine === 'gemini') {
      const res = await readWithGemini({ base: o.geminiBase, imageDataUrl: `data:image/png;base64,${buf.toString('base64')}` });
      results.push({ file: s.file, category: s.category, synthetic: s.synthetic, ms: Date.now() - t0, score: scoreSample(s, res), ocrText: JSON.stringify(res.raw) });
      o.log?.(`${s.file}: gemini done`);
      continue;
    }
    if (o.usePreprocess) {
      const img = decodePng(buf);
      const src = cv.matFromArray(img.height, img.width, cv.CV_8UC4, img.data);
      let p = preprocess(cv, src);
      image = matToPng(cv, p.mat);
      ocr = await runTesseract(o.worker, image);
      // Upside-down pages cannot be told apart from upright by layout alone: if the reading
      // is poor, try the page turned 180° and keep whichever OCR is more confident in.
      if ((ocr.meanConf ?? 0) < 60) {
        const p2 = preprocess(cv, src, { quarterTurns: 2 });
        const img2 = matToPng(cv, p2.mat);
        const ocr2 = await runTesseract(o.worker, img2);
        if ((ocr2.meanConf ?? 0) > (ocr.meanConf ?? 0)) { p.mat.delete(); p = p2; ocr = ocr2; p.report.retried180 = true; } else p2.mat.delete();
      }
      pre = p.report;
      p.mat.delete(); src.delete();
    } else {
      ocr = await runTesseract(o.worker, image);
    }
    const ex = extractPrescription(ocr);
    results.push({ file: s.file, category: s.category, synthetic: s.synthetic, ms: Date.now() - t0, meanConf: ocr.meanConf, preprocess: pre, ocrText: ocr.lines.map((l) => l.text).join('\n'), score: scoreSample(s, ex) });
    o.log?.(`${s.file}: conf ${Math.round(ocr.meanConf ?? 0)} (${Date.now() - t0} ms)`);
  }
  return { engine: o.engine, preprocess: !!o.usePreprocess, results, summary: summarise(results) };
}

export const listRealSamples = () => { const d = path.join(HERE, 'real'); return existsSync(d) ? readdirSync(d).filter((f) => /\.(png|jpe?g)$/i.test(f)) : []; };
