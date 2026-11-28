// Prescription Verification Screen (#rx).
// Side-by-side layout: original/enhanced photo alongside editable extracted fields.
// Safety rule: nothing extracted is scheduled until the user picks the medicine and ticks
// every critical field (name, strength, dosage, frequency), or confirms unreadable fields
// with their doctor or pharmacist.

import { state, update, uid } from '../store.js';
import { getMedicine } from '../data/medicines.js';
import { mealText } from '../agents/validation.js';
import { today } from '../schedule.js';
import * as scanner from '../scanner.js';
import { esc, icon, toast } from '../ui.js';
import { preprocess } from './preprocess.js';
import { FIELDS, CRITICAL, fieldText, extractFromText } from './extract.js';
import { matchCandidates, rxnormCandidates } from './match.js';
import { toReviewItem, setField, blockers, canVerify, slotsFor, toMedEntry, escalationMessage, labelOf } from './verify.js';
import { readWithTesseract, extractFromOcr, readWithGemini, geminiAvailable } from './engines.js';
import { getApiBase } from '../agents/agent-client.js';

const LOCAL_CV = new URL('../../vendor/opencv/opencv.js', import.meta.url).href;
const CDN_CV = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js';
const IDB_NAME = 'medpay-rx-draft';
const IDB_STORE = 'drafts';

let draft = null;
let pendingPhoto = null;
let showEnhanced = false;
let busyMsg = '';
let geminiOn = false;
let useGemini = false;
let cvPromise = null;
let helpers = { go: () => {}, render: () => {}, syncReminders: () => {}, afterSave: null };

// ------------------------------------------------------------------ draft persistence (IndexedDB)
function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDraftToDevice(d) {
  try {
    const db = await openIdb();
    await new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      if (d) tx.objectStore(IDB_STORE).put(d, 'current');
      else tx.objectStore(IDB_STORE).delete('current');
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch { /* ignore in restricted environments */ }
}

async function loadDraftFromDevice() {
  try {
    const db = await openIdb();
    const out = await new Promise((res, rej) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const r = tx.objectStore(IDB_STORE).get('current');
      r.onsuccess = () => res(r.result || null);
      r.onerror = () => rej(r.error);
    });
    db.close();
    return out;
  } catch { return null; }
}

// ------------------------------------------------------------------ OpenCV loader (poll cv.Mat)
function injectScript(src) {
  return new Promise((resolve, reject) => {
    const existing = [...document.scripts].find((s) => s.src === src);
    if (existing) return resolve();
    const s = document.createElement('script');
    s.src = src; s.async = true; s.crossOrigin = 'anonymous';
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

async function loadOpenCv() {
  if (window.cv?.Mat) return { cv: window.cv };
  if (!cvPromise) {
    cvPromise = (async () => {
      try {
        let src = CDN_CV;
        try {
          const r = await fetch(LOCAL_CV, { method: 'HEAD' });
          if (r.ok) src = LOCAL_CV;
        } catch { /* fall back to CDN */ }
        await injectScript(src);
        for (let i = 0; i < 300; i++) {
          if (window.cv?.Mat) return { cv: window.cv };
          await new Promise((r) => setTimeout(r, 50));
        }
        return null;
      } catch {
        cvPromise = null;
        return null;
      }
    })();
  }
  return cvPromise;
}

function matToCanvas(cv, mat) {
  const rgba = new cv.Mat();
  if (mat.channels() === 1) cv.cvtColor(mat, rgba, cv.COLOR_GRAY2RGBA);
  else if (mat.channels() === 3) cv.cvtColor(mat, rgba, cv.COLOR_RGB2RGBA);
  else mat.copyTo(rgba);
  const c = document.createElement('canvas');
  c.width = rgba.cols; c.height = rgba.rows;
  const ctx = c.getContext('2d');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows), 0, 0);
  rgba.delete();
  return c;
}

function imageToRgbaCanvas(img) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth || img.width;
  c.height = img.naturalHeight || img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return c;
}

function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the selected image.'));
    img.src = src;
  });
}

// ------------------------------------------------------------------ OCR & Gemini processing
async function processPhoto(dataUrl) {
  const rxId = uid();
  showEnhanced = false;
  draft = {
    id: rxId,
    originalDataUrl: dataUrl,
    enhancedDataUrl: null,
    report: null,
    engine: '',
    ocrText: '',
    warnings: [],
    items: [],
    updatedAt: new Date().toISOString(),
  };
  await saveDraftToDevice(draft);

  const img = await loadImg(dataUrl);
  let extracted = null;

  if (useGemini && geminiOn) {
    busyMsg = 'Reading prescription with Gemini Vision...';
    helpers.render();
    try {
      extracted = await readWithGemini({ imageDataUrl: dataUrl, base: getApiBase() });
      draft.engine = extracted.engine;
      draft.warnings = extracted.warnings || [];
      draft.ocrText = (extracted.raw?.medications || []).map((m) => m.line_text).filter(Boolean).join('\n');
    } catch (e) {
      toast(`${e.message} Falling back to on-device OCR.`);
      extracted = null;
    }
  }

  if (!extracted) {
    busyMsg = 'Preparing image (OpenCV)...';
    helpers.render();
    const cv = (await loadOpenCv())?.cv;
    let canvas;
    let ocr;
    const worker = await scanner.warmUp((m) => {
      if (m.status === 'recognizing text') {
        const el = document.getElementById('rx-busy');
        if (el) el.textContent = `Reading prescription... ${Math.round(m.progress * 100)}%`;
      }
    });

    if (cv) {
      const rawCanvas = imageToRgbaCanvas(img);
      const imgData = rawCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, rawCanvas.width, rawCanvas.height);
      const src = cv.matFromArray(imgData.height, imgData.width, cv.CV_8UC4, imgData.data);
      let p = null;
      try {
        p = preprocess(cv, src);
        canvas = matToCanvas(cv, p.mat);
        busyMsg = 'Reading prescription on your device...';
        helpers.render();
        ocr = await readWithTesseract(worker, canvas);
        if ((ocr.meanConf ?? 0) < 60) {
          const p2 = preprocess(cv, src, { quarterTurns: 2 });
          const c2 = matToCanvas(cv, p2.mat);
          const ocr2 = await readWithTesseract(worker, c2);
          if ((ocr2.meanConf ?? 0) > (ocr.meanConf ?? 0)) {
            p.mat.delete(); p = p2; canvas = c2; ocr = ocr2; p.report.retried180 = true;
          } else {
            p2.mat.delete();
          }
        }
        draft.enhancedDataUrl = canvas.toDataURL('image/png');
        draft.report = p.report;
      } finally {
        if (p?.mat) p.mat.delete();
        src.delete();
      }
    } else {
      canvas = scanner.prepare(img);
      draft.enhancedDataUrl = canvas.toDataURL('image/png');
      draft.report = { steps: [{ step: 'basic contrast prep (OpenCV unavailable)', applied: true }] };
      busyMsg = 'Reading prescription on your device...';
      helpers.render();
      ocr = await readWithTesseract(worker, canvas);
    }

    extracted = extractFromOcr(ocr);
    draft.engine = 'tesseract';
    draft.ocrText = (ocr.lines || []).map((l) => l.text).join('\n');
    if (!extracted.items.length) {
      draft.warnings = ['No structured medicine lines were detected automatically. Add a medicine manually below or retake the photo in bright light.'];
    }
  }

  draft.items = extracted.items.map((it) => toReviewItem(it, matchCandidates(it.name.value || it.name.raw), uid()));
  busyMsg = '';
  await saveDraftToDevice(draft);
  helpers.render();

  // Enrich candidates with RxNorm when online and local match is missing or not exact.
  if (navigator.onLine) {
    let changed = false;
    await Promise.all(draft.items.map(async (item) => {
      const q = item.fields.name.value || item.fields.name.ocr?.raw;
      if (!q || item.match.candidates[0]?.exact) return;
      const rx = await rxnormCandidates(q);
      if (rx.length) {
        item.match = { ...item.match, rxnorm: rx };
        changed = true;
      }
    }));
    if (changed) {
      await saveDraftToDevice(draft);
      if ((location.hash || '').startsWith('#rx')) helpers.render();
    }
  }
}

export function setPendingRxPhoto(dataUrl) {
  pendingPhoto = dataUrl;
}

export function setRxHelpers(h) {
  helpers = { ...helpers, ...h };
}

// ------------------------------------------------------------------ rendering
function fieldInput(item, key) {
  const f = item.fields[key];
  const val = fieldText(key, f.value);
  const ocr = f.ocr || {};
  const isCrit = CRITICAL.includes(key);
  const unclear = ocr.status === 'uncertain';
  const missing = isCrit && !val;
  const cls = `rx-field ${unclear ? 'unclear' : missing ? 'missing' : ''}`;
  const note = ocr.notes?.length ? ocr.notes.join('; ') : (unclear ? 'Low confidence - check against the photo' : '');

  let control;
  if (key === 'food') {
    const opts = [['', 'Not written / Any time'], ['before', 'Before food'], ['after', 'After food'], ['with', 'With food'], ['empty', 'Empty stomach']];
    control = `<select class="rx-inp" data-rx-field="${item.id}:${key}">${opts.map(([v, l]) => `<option value="${v}" ${(f.value || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  } else {
    const ph = { name: 'e.g. Glycomet', strength: 'e.g. 500 mg', dosage: 'e.g. 1 tab', route: 'e.g. oral', frequency: 'e.g. BD or 1-0-1', duration: 'e.g. 5 days' }[key] || '';
    control = `<input class="rx-inp" data-rx-field="${item.id}:${key}" value="${esc(val)}" placeholder="${ph}" />`;
  }

  return `
  <div class="${cls}">
    <div class="row between">
      <label style="margin:0">${esc(labelOf(key))}${isCrit ? ' *' : ''}</label>
      ${isCrit ? `<label class="rx-tick"><input type="checkbox" data-rx-confirm="${item.id}:${key}" ${f.confirmed ? 'checked' : ''} ${!val ? 'disabled' : ''} /> Confirm</label>` : ''}
    </div>
    ${control}
    ${key === 'frequency' ? `<div class="chips" style="margin-top:6px">${['OD', 'BD', 'TDS', 'HS', '1-0-1', 'SOS'].map((c) => `<button type="button" class="chip ${val === c ? 'on' : ''}" style="padding:4px 10px;font-size:.8em" data-action="rx-freq-chip" data-id="${item.id}" data-val="${c}">${c}</button>`).join('')}</div>` : ''}
    ${ocr.raw && ocr.raw !== val ? `<div class="small muted">Scanned raw: "${esc(ocr.raw)}"</div>` : ''}
    ${note ? `<div class="small" style="color:var(--warn)">${esc(note)}</div>` : ''}
  </div>`;
}

function itemCard(item, idx) {
  if (item.removed) return '';
  const cands = item.match?.candidates || [];
  const rxCands = item.match?.rxnorm || [];
  const blockList = blockers(item);
  const needsEsc = item.unreadable.length > 0 || item.escalation !== 'none';

  return `
  <div class="card rx-item">
    <div class="row between">
      <b>Medicine #${idx + 1}</b>
      <button type="button" class="btn sm quiet" data-action="rx-remove" data-id="${item.id}">Remove</button>
    </div>
    ${item.text ? `<div class="why small" style="margin-top:8px"><b>Scanned line:</b> ${esc(item.text)}</div>` : ''}

    <div style="margin-top:12px">
      <div class="small muted" style="font-weight:600;margin-bottom:6px">Match in MedPay reference list *</div>
      ${item.match?.ambiguous ? '<div class="small" style="color:var(--warn);margin-bottom:6px">Several medicines look alike — verify carefully against the paper.</div>' : ''}
      <div class="chips">
        ${cands.map((c) => `<button type="button" class="chip rx-cand ${item.medId === c.medId ? 'on' : ''}" data-action="rx-pick-med" data-id="${item.id}" data-med="${c.medId}">${esc(c.generic)} (${esc(c.matchedTerm)} · ${Math.round(c.score * 100)}%)</button>`).join('')}
        <button type="button" class="chip rx-cand ${item.medId === 'custom' ? 'on' : ''}" data-action="rx-pick-med" data-id="${item.id}" data-med="custom">Not in the list</button>
      </div>
      ${rxCands.length ? `<div class="small muted" style="margin-top:6px">RxNorm matches: ${rxCands.map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.generic)}</a>`).join(' · ')}</div>` : ''}
    </div>

    <div class="rx-fields-grid" style="margin-top:10px">
      ${[...FIELDS, 'food'].map((k) => fieldInput(item, k)).join('')}
    </div>

    ${needsEsc ? `
    <div class="card" style="margin-top:12px;background:var(--warn-soft);border-color:transparent">
      <b>Doctor / pharmacist check needed</b>
      <p class="small" style="margin:4px 0 8px">MedPay could not read ${item.unreadable.length ? esc(item.unreadable.map((k) => labelOf(k).toLowerCase()).join(', ')) : 'part of this line'} reliably. Do not guess — confirm against the prescription or ask your doctor/pharmacist.</p>
      <div class="btn-row">
        <button type="button" class="btn sm" data-action="rx-escalate" data-id="${item.id}">${icon('doc', 16)} ${item.escalation === 'sent' ? 'Sent — resend' : 'Ask doctor/pharmacist'}</button>
      </div>
      <label class="rx-tick" style="margin-top:10px">
        <input type="checkbox" data-rx-resolved="${item.id}" ${item.escalation === 'resolved' ? 'checked' : ''} />
        Confirmed with doctor/pharmacist
      </label>
      ${item.escalation === 'resolved' ? `<input class="rx-inp" style="margin-top:6px" data-rx-resolver="${item.id}" value="${esc(item.resolvedWith)}" placeholder="Who confirmed (e.g. Dr. Verma / Apollo Pharmacy)" />` : ''}
    </div>` : ''}

    ${blockList.length ? `<div class="small" style="color:var(--warn);margin-top:10px"><b>Before saving:</b><ul style="margin:4px 0;padding-left:18px">${blockList.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></div>` : `<div class="small" style="color:var(--good);margin-top:10px">✓ Confirmed${item.fields.frequency.value && !slotsFor(item.fields.frequency.value) ? ' (non-daily code — saved without automatic reminders)' : ' — ready for daily reminders'}</div>`}
  </div>`;
}

export function rxScreen() {
  const header = `<div class="row between" style="margin-bottom:8px"><div class="row"><a class="icon-btn" href="#scan" aria-label="Back">${icon('back')}</a><h1 style="margin:0;font-size:1.35em">Prescription Review</h1></div>${draft ? '<button type="button" class="btn sm quiet" data-action="rx-clear">New photo</button>' : ''}</div>`;

  if (busyMsg) {
    return `${header}<div class="card center" style="padding:36px 18px"><p id="rx-busy"><b>${esc(busyMsg)}</b></p><p class="small muted">Processing on your device — original photo is never altered.</p></div>`;
  }

  if (!draft) {
    return `
    ${header}
    <p class="muted">Upload or capture a clear photo of your prescription. MedPay keeps the original alongside every extracted field so you can confirm each dose before any reminder is set.</p>
    <div class="card stack" style="margin-top:14px">
      ${geminiOn ? `<label class="rx-tick"><input type="checkbox" id="rx-use-gemini" ${useGemini ? 'checked' : ''} /> Use Gemini Vision reader (sends photo to MedPay backend; off by default)</label>` : ''}
      <div class="btn-row">
        <label class="btn" style="margin:0;cursor:pointer">${icon('camera')} Take photo<input id="rx-cam" type="file" accept="image/*" capture="environment" class="hidden" /></label>
        <label class="btn ghost" style="margin:0;cursor:pointer">${icon('doc')} Upload photo<input id="rx-file" type="file" accept="image/*" class="hidden" /></label>
      </div>
      <p class="small muted">On-device OCR (Tesseract + OpenCV) is free and offline. Unreadable values stay blank so nothing is guessed.</p>
    </div>`;
  }

  const active = draft.items.filter((i) => !i.removed);
  const allSavable = active.length > 0 && active.every((i) => canVerify(i) || i.escalation === 'sent');
  const readyCount = active.filter((i) => canVerify(i)).length;
  const escCount = active.filter((i) => !canVerify(i) && i.escalation === 'sent').length;

  return `
  ${header}
  ${draft.warnings?.length ? `<div class="card" style="background:var(--warn-soft);border-color:transparent;margin-bottom:12px">${draft.warnings.map((w) => `<div class="small">• ${esc(w)}</div>`).join('')}</div>` : ''}
  <div class="rx-layout">
    <div class="rx-photo-pane">
      <div class="card">
        <div class="row between" style="margin-bottom:8px">
          <b>Prescription photo</b>
          ${draft.enhancedDataUrl ? `<div class="chips"><button type="button" class="chip ${!showEnhanced ? 'on' : ''}" data-action="rx-img-mode" data-mode="orig" style="padding:4px 10px;font-size:.8em">Original</button><button type="button" class="chip ${showEnhanced ? 'on' : ''}" data-action="rx-img-mode" data-mode="enh" style="padding:4px 10px;font-size:.8em">Enhanced</button></div>` : ''}
        </div>
        <div class="rx-img-box"><img src="${showEnhanced && draft.enhancedDataUrl ? draft.enhancedDataUrl : draft.originalDataUrl}" alt="Prescription" /></div>
        ${draft.report ? `<details style="margin-top:8px"><summary class="small muted">Reader details (${esc(draft.engine)}${draft.report.inkRetention != null ? ` · ink kept ${Math.round(draft.report.inkRetention * 100)}%` : ''})</summary><div class="steps">${(draft.report.steps || []).map((s) => `<div><code>${esc(s.step)}</code>${s.applied ? '' : ' (skipped)'}${s.note ? ` — ${esc(s.note)}` : ''}</div>`).join('')}</div></details>` : ''}
        ${draft.ocrText ? `<details style="margin-top:6px"><summary class="small muted">Raw text read</summary><pre class="small" style="white-space:pre-wrap;background:var(--surface-2);padding:8px;border-radius:8px;max-height:140px;overflow:auto">${esc(draft.ocrText)}</pre></details>` : ''}
      </div>
    </div>

    <div class="rx-items-pane stack">
      ${active.map((it, i) => itemCard(it, i)).join('') || '<div class="card"><p class="muted">No medicines listed yet.</p></div>'}
      <button type="button" class="btn ghost block" data-action="rx-add-line">${icon('plus')} Add a medicine from the photo</button>
      <div class="card soft">
        <div class="small" style="margin-bottom:8px">${readyCount} verified · ${escCount} sent to doctor/pharmacist · ${active.length - readyCount - escCount} still need checking</div>
        <button type="button" class="btn block" data-action="rx-save" ${allSavable ? '' : 'disabled'}>Save ${active.length || ''} medicine(s) to Vault</button>
      </div>
    </div>
  </div>`;
}

// ------------------------------------------------------------------ wiring & actions
function handleFileInput(el) {
  el?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => processPhoto(reader.result).catch((err) => { busyMsg = ''; toast(err.message); helpers.render(); });
    reader.readAsDataURL(file);
    e.target.value = '';
  });
}

function updateItemField(id, key, rawVal) {
  const item = draft?.items.find((i) => i.id === id);
  if (!item) return;
  if (key === 'frequency') {
    const v = String(rawVal || '').trim();
    if (!v) setField(item, 'frequency', null);
    else {
      const parsed = extractFromText(`Tab X ${v}`, 100).items[0]?.frequency?.value;
      setField(item, 'frequency', parsed || { code: v, perDay: null });
    }
  } else {
    setField(item, key, rawVal.trim() || null);
  }
  saveDraftToDevice(draft);
}

let eventsBound = false;
function bindDelegatedInputs() {
  if (eventsBound) return;
  eventsBound = true;
  document.addEventListener('change', (e) => {
    if (!draft) return;
    const f = e.target.closest('[data-rx-field]');
    if (f) {
      const [id, key] = f.dataset.rxField.split(':');
      updateItemField(id, key, f.value);
      helpers.render();
      return;
    }
    const c = e.target.closest('[data-rx-confirm]');
    if (c) {
      const [id, key] = c.dataset.rxConfirm.split(':');
      const item = draft.items.find((i) => i.id === id);
      if (item && item.fields[key]?.value) {
        item.fields[key].confirmed = c.checked;
        saveDraftToDevice(draft);
        helpers.render();
      }
      return;
    }
    const res = e.target.closest('[data-rx-resolved]');
    if (res) {
      const item = draft.items.find((i) => i.id === res.dataset.rxResolved);
      if (item) {
        item.escalation = res.checked ? 'resolved' : (item.unreadable.length ? 'required' : 'none');
        saveDraftToDevice(draft);
        helpers.render();
      }
      return;
    }
    const rname = e.target.closest('[data-rx-resolver]');
    if (rname) {
      const item = draft.items.find((i) => i.id === rname.dataset.rxResolver);
      if (item) { item.resolvedWith = rname.value.trim(); saveDraftToDevice(draft); }
    }
  });
}

export async function rxAfter() {
  bindDelegatedInputs();
  if (pendingPhoto) {
    const p = pendingPhoto;
    pendingPhoto = null;
    await processPhoto(p);
    return;
  }
  if (!draft && !busyMsg) {
    const saved = await loadDraftFromDevice();
    if (saved) { draft = saved; helpers.render(); return; }
  }
  const gemChk = document.getElementById('rx-use-gemini');
  if (gemChk) gemChk.addEventListener('change', () => { useGemini = gemChk.checked; });
  handleFileInput(document.getElementById('rx-cam'));
  handleFileInput(document.getElementById('rx-file'));
  if (!draft) {
    const ok = await geminiAvailable({ base: getApiBase() });
    if (ok !== geminiOn) { geminiOn = ok; if ((location.hash || '').startsWith('#rx')) helpers.render(); }
  }
}

export const rxActions = {
  'rx-clear': async () => { draft = null; busyMsg = ''; await saveDraftToDevice(null); helpers.render(); },
  'rx-img-mode': (el) => { showEnhanced = el.dataset.mode === 'enh'; helpers.render(); },
  'rx-pick-med': (el) => {
    const item = draft?.items.find((i) => i.id === el.dataset.id);
    if (!item) return;
    item.medId = el.dataset.med;
    if (el.dataset.med !== 'custom' && !item.fields.name.value) {
      const med = getMedicine(el.dataset.med);
      if (med) setField(item, 'name', med.generic.split(' (')[0]);
    }
    saveDraftToDevice(draft);
    helpers.render();
  },
  'rx-freq-chip': (el) => {
    updateItemField(el.dataset.id, 'frequency', el.dataset.val);
    helpers.render();
  },
  'rx-remove': (el) => {
    const item = draft?.items.find((i) => i.id === el.dataset.id);
    if (item) { item.removed = true; saveDraftToDevice(draft); helpers.render(); }
  },
  'rx-add-line': () => {
    if (!draft) return;
    const blankItem = toReviewItem({ text: '', name: {}, strength: {}, dosage: {}, route: {}, frequency: {}, duration: {}, food: {} }, { candidates: [], ambiguous: false, reason: '' }, uid());
    blankItem.unreadable = [];
    blankItem.escalation = 'none';
    draft.items.push(blankItem);
    saveDraftToDevice(draft);
    helpers.render();
  },
  'rx-escalate': async (el) => {
    const item = draft?.items.find((i) => i.id === el.dataset.id);
    if (!item) return;
    item.escalation = 'sent';
    const text = escalationMessage([item], { patient: state.profile?.name || '' });
    update((s) => {
      s.reports.push({ type: 'rx-escalation', date: today(), at: new Date().toISOString(), text: `Rx clarification requested for ${item.fields.name.value || item.fields.name.ocr?.raw || 'unreadable medicine'}` });
    });
    await saveDraftToDevice(draft);
    if (navigator.share) { try { await navigator.share({ title: 'MedPay - Prescription Check', text }); } catch { /* cancelled */ } }
    else { await navigator.clipboard?.writeText(text).catch(() => {}); toast('Message copied — send it to your doctor or pharmacist'); }
    helpers.render();
  },
  'rx-save': async () => {
    if (!draft) return;
    const active = draft.items.filter((i) => !i.removed);
    if (!active.length || !active.every((i) => canVerify(i) || i.escalation === 'sent')) {
      return toast('Confirm every medicine or mark unreadable ones as sent to your doctor');
    }
    const addedIds = [];
    update((s) => {
      active.forEach((item) => {
        const id = uid();
        addedIds.push(id);
        s.meds.push(toMedEntry(item, { uid: id, rxId: draft.id, medicine: getMedicine(item.medId) }));
      });
    });
    draft = null;
    await saveDraftToDevice(null);
    helpers.syncReminders();
    if (helpers.afterSave) helpers.afterSave(addedIds);
    else { toast(`${addedIds.length} medicine(s) saved`); helpers.go('vault'); }
  },
};

// Re-export mealText unused guard removed if needed
export { mealText };
