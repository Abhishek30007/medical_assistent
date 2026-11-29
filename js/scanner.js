// Real pill-strip / prescription scanning.
// 1. Grab a frame from the camera (or a photo the user picks) and clean it up.
// 2. Read the printed text on-device with Tesseract.js OCR (no image leaves the phone).
// 3. Match the text against the official medicine table: brand names, generic
//    (salt) names and strengths, tolerating OCR typos.

import { MEDICINES } from './data/medicines.js';

const CDN_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
// The APK build copies the engine + English data into www/vendor/tesseract (scripts/vendor-ocr.js),
// so scanning works offline on the phone. The web build falls back to the CDN.
const LOCAL = new URL('../vendor/tesseract/', import.meta.url).href;
let workerPromise = null;

async function hasLocalEngine() {
  try { const r = await fetch(`${LOCAL}tesseract.min.js`, { method: 'HEAD' }); return r.ok; } catch { return false; }
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = document.createElement('script');
    s.src = src; s.async = true; s.crossOrigin = 'anonymous';
    s.onload = resolve; s.onerror = () => reject(new Error('Could not load the text reader. Check your internet connection the first time you scan.'));
    document.head.appendChild(s);
  });
}

// Starts the OCR engine once and reuses it (first load downloads ~4 MB, then cached).
export function warmUp(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const local = await hasLocalEngine();
      await loadScript(local ? `${LOCAL}tesseract.min.js` : CDN_URL);
      const w = await window.Tesseract.createWorker('eng', 1, {
        logger: (m) => onProgress?.(m),
        ...(local ? { workerPath: `${LOCAL}worker.min.js`, corePath: `${LOCAL}core`, langPath: `${LOCAL}lang`, workerBlobURL: false } : {}),
      });
      await w.setParameters({ tessedit_pageseg_mode: '11' }); // sparse text: labels are scattered on strips
      return w;
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

// Draws the source into a canvas: crop (optional), upscale small images, grayscale + contrast stretch.
export function prepare(source, crop) {
  const sw = source.videoWidth || source.naturalWidth || source.width;
  const sh = source.videoHeight || source.naturalHeight || source.height;
  const c = crop || { x: 0, y: 0, w: 1, h: 1 };
  const sx = sw * c.x, sy = sh * c.y, cw = sw * c.w, ch = sh * c.h;
  const scale = Math.min(3, Math.max(1, 1600 / Math.max(cw, ch)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(cw * scale); canvas.height = Math.round(ch * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, sx, sy, cw, ch, 0, 0, canvas.width, canvas.height);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let min = 255, max = 0;
  const gray = new Uint8ClampedArray(d.length / 4);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    gray[j] = g; if (g < min) min = g; if (g > max) max = g;
  }
  const range = Math.max(1, max - min);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    const v = ((gray[j] - min) / range) * 255;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export async function readText(canvas, onProgress) {
  const w = await warmUp(onProgress);
  const { data } = await w.recognize(canvas);
  // Also try the inverted image: many strips print white text on foil/colour.
  let text = data.text || '';
  if (data.confidence < 60) {
    const inv = invert(canvas);
    const r2 = await w.recognize(inv);
    if ((r2.data.confidence || 0) > (data.confidence || 0)) return { text: r2.data.text, confidence: r2.data.confidence };
    text += `\n${r2.data.text}`;
  }
  return { text, confidence: data.confidence };
}

function invert(canvas) {
  const c = document.createElement('canvas');
  c.width = canvas.width; c.height = canvas.height;
  const ctx = c.getContext('2d');
  ctx.filter = 'invert(1)';
  ctx.drawImage(canvas, 0, 0);
  return c;
}

// ---------------------------------------------------------------- matching
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

// Common OCR confusions on pharma print.
const clean = (t) => t.toLowerCase()
  .replace(/[|]/g, 'l')
  .replace(/\b(\d)([0o]+)\b/g, (_, a, b) => a + b.replace(/o/g, '0')) // "5oo" -> "500"
  .replace(/[^a-z0-9.\s-]/g, ' ');

function termsFor(med) {
  const terms = [{ word: med.generic.toLowerCase().split(/[\s(]/)[0], kind: 'generic' }];
  med.brands.forEach((b) => terms.push({ word: b.toLowerCase().replace(/[^a-z0-9]/g, ''), kind: 'brand' }));
  if (med.id === 'levothyroxine') terms.push({ word: 'thyroxine', kind: 'generic' });
  if (med.id === 'paracetamol') terms.push({ word: 'acetaminophen', kind: 'generic' });
  if (med.id === 'aspirin') terms.push({ word: 'acetylsalicylic', kind: 'generic' });
  return terms.filter((t) => t.word.length >= 3);
}

function strengthsIn(text) {
  const out = [];
  const re = /(\d{1,4}(?:\.\d{1,3})?)\s*(mg|mcg|meg|µg|ug)\b/g;
  let m;
  while ((m = re.exec(text))) out.push({ value: parseFloat(m[1]), unit: m[2] === 'mg' ? 'mg' : 'mcg' });
  // bare numbers next to names, e.g. "Glycomet 500"
  const bare = text.match(/\b(\d{2,4})\b/g) || [];
  bare.forEach((n) => out.push({ value: parseFloat(n), unit: '?' }));
  return out;
}

// Returns ranked matches: [{ medId, strength, confidence, found: 'brand Glycomet', kind }]
export function matchText(rawText) {
  const text = clean(rawText);
  const words = text.split(/\s+/).map((w) => w.replace(/^[.-]+|[.-]+$/g, '')).filter((w) => w.length >= 3);
  const joined = text.replace(/\s+/g, '');
  const strengths = strengthsIn(text);
  const results = [];

  MEDICINES.forEach((med) => {
    let best = null;
    termsFor(med).forEach((t) => {
      let score = 0;
      if (words.includes(t.word) || (t.word.length >= 6 && joined.includes(t.word))) score = 1;
      else {
        const tol = t.word.length >= 8 ? 2 : t.word.length >= 5 ? 1 : 0;
        if (tol && words.some((w) => lev(w, t.word) <= tol)) score = 0.8;
      }
      if (score && (!best || score > best.score || (score === best.score && t.kind === 'brand'))) best = { score, term: t };
    });
    if (!best) return;
    const unit = med.doseUnit === 'mcg' ? 'mcg' : 'mg';
    const s = strengths.find((x) => med.strengths.includes(x.value) && (x.unit === unit || x.unit === '?'));
    const confidence = Math.round(Math.min(99, best.score * 80 + (s ? 15 : 0) + (best.term.kind === 'generic' ? 4 : 0)));
    results.push({ medId: med.id, strength: s ? s.value : med.strengths[0], strengthFound: !!s, confidence, kind: best.term.kind, found: best.term.word });
  });

  // keep the strongest match per medicine, drop weak duplicates, best first
  return results.sort((a, b) => b.confidence - a.confidence);
}
