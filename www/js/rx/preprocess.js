// OpenCV preprocessing for prescription photos.
//
// Goals, in order:
// 1. Never touch the original. Every step works on copies; the caller keeps the original
//    image for the reviewer to look at.
// 2. Never trade away handwriting for a "cleaner" image. No binarisation is sent to OCR
//    (thin, faint pen strokes are the first thing a threshold deletes). After enhancement
//    the ink is compared with the un-enhanced image; if strokes were lost, the gentler
//    version is used instead and the report says so.
// 3. Record what was done, so the review screen can show it.
//
// Works with any OpenCV.js instance (`cv`) - the browser loads it lazily, the tests load
// the same build from node_modules.

const DESKEW_MAX = 20; // degrees searched either side of horizontal
const TARGET_LONG_SIDE = 1800; // OCR works best when handwriting x-height is ~20-40 px
export const MIN_INK_RETENTION = 0.9;

// --------------------------------------------------------------- small helpers
function inkMask(cv, gray) {
  const m = new cv.Mat();
  // Ink = locally darker than surroundings. Used only for measuring, never sent to OCR.
  cv.adaptiveThreshold(gray, m, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 31, 15);
  return m;
}

function percentile(cv, gray, p) {
  const hist = new Array(256).fill(0);
  const d = gray.data;
  const step = Math.max(1, Math.floor(d.length / 200000));
  let n = 0;
  for (let i = 0; i < d.length; i += step) { hist[d[i]]++; n++; }
  let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * p) return v; }
  return 255;
}

// Sharpness of the horizontal projection profile: text lines that are level give tall,
// narrow peaks, so the sum of squared row-to-row differences is highest at the right angle.
function profileScore(mask, w, h) {
  const d = mask.data;
  let prev = 0; let score = 0;
  for (let y = 0; y < h; y++) {
    let s = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) s += d[row + x];
    if (y) score += (s - prev) * (s - prev);
    prev = s;
  }
  return score;
}

function rotate(cv, src, angle, border, expand = true) {
  const w = src.cols; const h = src.rows;
  const rad = (Math.abs(angle) * Math.PI) / 180;
  const nw = expand ? Math.round(w * Math.cos(rad) + h * Math.sin(rad)) : w;
  const nh = expand ? Math.round(w * Math.sin(rad) + h * Math.cos(rad)) : h;
  const M = cv.getRotationMatrix2D(new cv.Point(w / 2, h / 2), angle, 1);
  M.doublePtr(0, 2)[0] += (nw - w) / 2;
  M.doublePtr(1, 2)[0] += (nh - h) / 2;
  const dst = new cv.Mat();
  cv.warpAffine(src, dst, M, new cv.Size(nw, nh), cv.INTER_CUBIC, cv.BORDER_CONSTANT, new cv.Scalar(border, border, border, 255));
  M.delete();
  return dst;
}

function rot90(cv, src, times) {
  const k = ((times % 4) + 4) % 4;
  if (!k) return src.clone();
  const dst = new cv.Mat();
  cv.rotate(src, dst, k === 1 ? cv.ROTATE_90_CLOCKWISE : k === 2 ? cv.ROTATE_180 : cv.ROTATE_90_COUNTERCLOCKWISE);
  return dst;
}

// --------------------------------------------------------------- steps
// Finds the page in the photo (bright quadrilateral on a darker background) and crops to it.
// Skipped unless a clear page is found, so writing near the edge is never cut off.
export function findPage(cv, gray) {
  const blur = new cv.Mat(); const bin = new cv.Mat();
  cv.GaussianBlur(gray, blur, new cv.Size(7, 7), 0);
  cv.threshold(blur, bin, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
  const contours = new cv.MatVector(); const hier = new cv.Mat();
  cv.findContours(bin, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best = null; let bestArea = 0;
  for (let i = 0; i < contours.size(); i++) {
    const c = contours.get(i);
    const a = cv.contourArea(c);
    if (a > bestArea) { bestArea = a; best = cv.boundingRect(c); }
    c.delete();
  }
  blur.delete(); bin.delete(); contours.delete(); hier.delete();
  const total = gray.rows * gray.cols;
  if (!best || bestArea < total * 0.2 || bestArea > total * 0.92) return null;
  const mx = Math.round(best.width * 0.02); const my = Math.round(best.height * 0.02);
  const x = Math.max(0, best.x - mx); const y = Math.max(0, best.y - my);
  return { x, y, width: Math.min(gray.cols - x, best.width + 2 * mx), height: Math.min(gray.rows - y, best.height + 2 * my) };
}

// Estimates text-line skew (degrees) and whether the page is turned 90°.
export function estimateSkew(cv, gray) {
  const scale = Math.min(1, 700 / Math.max(gray.cols, gray.rows));
  const small = new cv.Mat();
  cv.resize(gray, small, new cv.Size(Math.round(gray.cols * scale), Math.round(gray.rows * scale)), 0, 0, cv.INTER_AREA);
  // Ignore outer 10% border when measuring text projection so dark-table edges never skew the score.
  let core = small;
  if (small.cols > 120 && small.rows > 120) {
    const mx = Math.round(small.cols * 0.1);
    const my = Math.round(small.rows * 0.1);
    core = small.roi(new cv.Rect(mx, my, small.cols - 2 * mx, small.rows - 2 * my));
  }
  const mask = inkMask(cv, core);
  if (core !== small) core.delete();
  const search = (m) => {
    let best = { angle: 0, score: -1 };
    const tryAngle = (a) => {
      const r = rotate(cv, m, a, 0, false);
      const s = profileScore(r, r.cols, r.rows);
      r.delete();
      if (s > best.score) best = { angle: a, score: s };
    };
    for (let a = -DESKEW_MAX; a <= DESKEW_MAX; a += 1) tryAngle(a);
    const c = best.angle;
    for (let a = c - 0.75; a <= c + 0.75; a += 0.25) tryAngle(a);
    return best;
  };
  const upright = search(mask);
  const turned = rot90(cv, mask, 1);
  const sideways = search(turned);
  turned.delete(); mask.delete(); small.delete();
  // Only call it sideways when the evidence is clearly stronger.
  if (sideways.score > upright.score * 1.5) return { angle: sideways.angle, quarterTurns: 1, confidence: sideways.score / Math.max(1, upright.score) };
  return { angle: upright.angle, quarterTurns: 0, confidence: upright.score / Math.max(1, sideways.score) };
}

function inkRetention(cv, reference, candidate) {
  const a = inkMask(cv, reference); const b = inkMask(cv, candidate);
  const both = new cv.Mat();
  cv.bitwise_and(a, b, both);
  const ref = cv.countNonZero(a);
  const kept = cv.countNonZero(both);
  a.delete(); b.delete(); both.delete();
  return ref ? kept / ref : 1;
}

/**
 * @param cv     OpenCV.js
 * @param src    cv.Mat (RGBA or gray). Not modified.
 * @param opts   { quarterTurns?: number } extra 90° turns to apply (e.g. 2 to retry upside-down)
 * @returns { mat: cv.Mat (8-bit gray, caller deletes), report }
 */
export function preprocess(cv, src, opts = {}) {
  const steps = [];
  const gray = new cv.Mat();
  if (src.channels() === 4) cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
  else if (src.channels() === 3) cv.cvtColor(src, gray, cv.COLOR_RGB2GRAY);
  else src.copyTo(gray);
  steps.push({ step: 'grayscale', applied: true });

  // 1. crop to the page (only when a page is clearly separated from the background)
  let work = gray;
  const page = findPage(cv, gray);
  if (page) {
    work = gray.roi(new cv.Rect(page.x, page.y, page.width, page.height)).clone();
    gray.delete();
    steps.push({ step: 'crop to page', applied: true, rect: page });
  } else steps.push({ step: 'crop to page', applied: false, note: 'no separate page edge found - kept the whole image' });

  // 2. orientation + deskew
  const skew = estimateSkew(cv, work);
  const turns = (skew.quarterTurns + (opts.quarterTurns || 0)) % 4;
  if (turns) { const r = rot90(cv, work, turns); work.delete(); work = r; }
  steps.push({ step: 'rotate 90°', applied: !!turns, quarterTurns: turns });
  const bg = percentile(cv, work, 0.9);
  if (Math.abs(skew.angle) >= 0.5) {
    const r = rotate(cv, work, skew.angle, bg, true);
    work.delete(); work = r;
    steps.push({ step: 'deskew', applied: true, angle: skew.angle });
  } else steps.push({ step: 'deskew', applied: false, angle: skew.angle, note: 'already level' });

  // 3. enhancement candidates (gentlest last), checked against the un-enhanced image
  const denoised = new cv.Mat();
  cv.bilateralFilter(work, denoised, 5, 35, 35); // edge-preserving: smooths paper grain, keeps strokes
  const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
  const full = new cv.Mat(); clahe.apply(denoised, full);
  const contrastOnly = new cv.Mat(); clahe.apply(work, contrastOnly);
  clahe.delete(); denoised.delete();

  let out; let retention;
  const rFull = inkRetention(cv, work, full);
  if (rFull >= MIN_INK_RETENTION) {
    out = full; contrastOnly.delete(); retention = rFull;
    steps.push({ step: 'noise reduction (bilateral 5px)', applied: true }, { step: 'contrast (CLAHE 2.0)', applied: true });
  } else {
    full.delete();
    const rC = inkRetention(cv, work, contrastOnly);
    if (rC >= MIN_INK_RETENTION) {
      out = contrastOnly; retention = rC;
      steps.push({ step: 'noise reduction', applied: false, note: `skipped: it removed ${Math.round((1 - rFull) * 100)}% of pen strokes` }, { step: 'contrast (CLAHE 2.0)', applied: true });
    } else {
      contrastOnly.delete(); out = work.clone(); retention = 1;
      steps.push({ step: 'noise reduction + contrast', applied: false, note: 'skipped: enhancement removed pen strokes; using the straightened image as is' });
    }
  }
  work.delete();

  // 4. upscale small images (never downscale - that loses fine strokes)
  const long = Math.max(out.cols, out.rows);
  if (long < TARGET_LONG_SIDE) {
    const s = Math.min(3, TARGET_LONG_SIDE / long);
    const up = new cv.Mat();
    cv.resize(out, up, new cv.Size(Math.round(out.cols * s), Math.round(out.rows * s)), 0, 0, cv.INTER_CUBIC);
    out.delete(); out = up;
    steps.push({ step: 'upscale', applied: true, factor: +s.toFixed(2) });
  }

  return { mat: out, report: { steps, angle: skew.angle, quarterTurns: turns, crop: page, inkRetention: +retention.toFixed(3), width: out.cols, height: out.rows } };
}
