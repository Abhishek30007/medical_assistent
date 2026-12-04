import { state, update, save, subscribe, loadDemo, reset, uid, replace, setSyncHook } from './store.js';
import * as cloud from './cloud/cloud.js';
import { MEDICINES, CONDITIONS, getMedicine, findMedicine, sourcesFor } from './data/medicines.js';
import { runValidation, mealText } from './agents/validation.js';
import { runDiet } from './agents/diet.js';
import { interpret } from './agents/helper.js';
import { buildSchedule, todayStatus, fmt12, today, defaultSlots, slotLabel } from './schedule.js';
import * as native from './native.js';
import * as scanner from './scanner.js';
import { retrieveForMedicine, checkInteractionInEvidence, detectConflicts, validateCitation, toCitations } from './agents/retrieval.js';
import { esc, icon, toast, sheet, closeSheet } from './ui.js';
import { agentClient, agentContext } from './agents/agent-client.js';
import { agentAnswerHTML, applyApprovedSchedule, agentWarningsRecord, vaultLabels } from './agents/agent-view.js';
import { planGoal, approvalRecord, warningRecords } from './agents/goal-agent.js';
import { goalPlanHTML } from './agents/goal-view.js';

const app = document.getElementById('app');
const nav = document.getElementById('nav');
const ONBOARD = ['login', 'mode', 'setup'];
let draft = { mode: 'senior', conditions: [], language: 'en', diet: 'veg' };
let authMode = 'signin'; // 'signin' | 'signup'
let authBusy = false;
let chat = [];
let stopCamera = null;
let scanResult = null;
let locked = !!(state.profile && state.settings.lockOnOpen && state.settings.biometric);
let hiddenAt = Date.now();
let aiHealth = null; // { available, gemini, model, reason } from GET /api/health
let aiBusy = false;
const aiSession = uid();
const evidenceStatus = new Map(); // medicine name -> { status, via } for the Vault labels
// With Firebase on, every screen except sign-in needs an account (or the offline demo).
const needsSignIn = () => cloud.cloudEnabled && !state.account && !state.demo;

const route = () => (location.hash.replace('#', '') || 'home').split('?')[0];
const go = (r) => { if (location.hash === `#${r}`) render(); else location.hash = r; };
const lang = () => (state.profile?.language === 'hi' ? 'hi-IN' : 'en-IN');
const validation = () => runValidation(state.profile, state.meds);
const doseUnit = (medId) => (getMedicine(medId)?.doseUnit === 'mcg' ? 'mcg' : 'mg');

// ------------------------------------------------------------------ render
function render() {
  if (stopCamera && route() !== 'scan') { stopCamera(); stopCamera = null; }
  document.documentElement.dataset.theme = state.settings.theme;
  document.documentElement.dataset.mode = state.profile?.mode || draft.mode;
  let r = route();
  if (locked && state.profile) {
    nav.classList.add('hidden');
    app.innerHTML = `<section class="screen center" style="padding-top:18vh">
      <img class="logo" src="icons/icon.svg" alt="" />
      <h1>MedPay is locked</h1>
      <p class="muted">${esc(state.profile.name.split(' ')[0])}'s health data is protected by the caregiver lock.</p>
      <button class="btn block" style="margin-top:24px" data-action="unlock">${icon('finger')} Unlock with ${state.settings.biometric?.kind === 'pin' ? 'PIN' : 'fingerprint / Face ID'}</button>
    </section>`;
    return;
  }
  if (needsSignIn() && r !== 'login') { r = 'login'; history.replaceState(null, '', '#login'); }
  else if (state.account && r === 'login') { r = state.profile ? 'home' : 'mode'; history.replaceState(null, '', `#${r}`); }
  else if (!state.profile && !ONBOARD.includes(r)) { r = 'login'; history.replaceState(null, '', '#login'); }
  const screens = { login, mode, setup, home, vault, add, scan, voice, interactions, diet, helper, profile: profileView, summary };
  app.innerHTML = `<section class="screen">${(screens[r] || home)()}</section>`;
  const showNav = !ONBOARD.includes(r) && state.profile;
  nav.classList.toggle('hidden', !showNav);
  if (showNav) renderNav(r);
  after[r]?.();
  window.scrollTo(0, 0);
}

function renderNav(r) {
  const items = [['home', 'home', 'Home'], ['vault', 'vault', 'Medicine Vault'], ['diet', 'diet', 'Diet'], ['helper', 'ai', 'AI Helper'], ['profile', 'user', 'Profile']];
  nav.innerHTML = items.map(([k, ic, label]) => `<a href="#${k}" class="${r === k ? 'on' : ''}" ${r === k ? 'aria-current="page"' : ''}>${icon(ic, 24)}<span>${label}</span></a>`).join('');
}

const header = (title, back = 'home') => `<div class="row" style="margin-bottom:6px"><a class="icon-btn" href="#${back}" aria-label="Back">${icon('back')}</a><h1 style="margin:0;font-size:1.35em">${title}</h1></div>`;

// ------------------------------------------------------------------ onboarding
function login() {
  const head = `<img class="logo" src="icons/icon.svg" alt="" />
  <h1 class="center brand" style="font-size:2.2em">MedPay</h1>
  <p class="center muted">Your Family's Health Passbook</p>`;
  const demo = `<button class="btn ghost block" style="margin-top:10px" data-action="demo">Try the demo (Ramesh, 72)</button>
  <p class="small muted center" style="margin-top:6px">The demo stays on this device and has no account.</p>
  <p class="disclaimer">MedPay helps you remember and understand medicines. It does not replace your doctor or pharmacist.</p>`;
  if (!cloud.cloudEnabled) return `${head}<div class="card" style="margin-top:24px"><p class="muted">Accounts are not set up in this build.</p></div>${demo}`;
  const up = authMode === 'signup';
  return `${head}
  <form class="card" id="auth-form" style="margin-top:24px" novalidate>
    <h2 style="margin-top:0">${up ? 'Create your account' : 'Sign in'}</h2>
    <label for="a-email">Email</label>
    <input id="a-email" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" required />
    <label for="a-pass">Password</label>
    <input id="a-pass" type="password" autocomplete="${up ? 'new-password' : 'current-password'}" minlength="6" placeholder="${up ? 'At least 6 characters' : ''}" required />
    <button class="btn block" style="margin-top:16px" type="submit" ${authBusy ? 'disabled' : ''}>${authBusy ? 'Please wait...' : up ? 'Create account' : 'Sign in'}</button>
    <button class="btn quiet block" style="margin-top:8px" type="button" data-action="auth-google" ${authBusy ? 'disabled' : ''}>Continue with Google</button>
    <p class="small center" style="margin:12px 0 0">${up ? 'Already have an account?' : 'New to MedPay?'} <a href="#login" data-action="auth-toggle">${up ? 'Sign in' : 'Create an account'}</a></p>
  </form>
  ${demo}`;
}

function mode() {
  const c = (k, em, t, s, d) => `<button class="card choice ${draft.mode === k ? 'on' : ''}" data-action="pick-mode" data-mode="${k}"><span class="emoji">${em}</span><span><h3>${t} <span class="muted" style="font-weight:400">(${s})</span></h3><span class="muted small">${d}</span></span></button>`;
  return `
  <div class="progress"><i class="on"></i><i></i><i></i></div>
  <h1 class="center">Who will be using this app?</h1>
  <div class="stack" style="margin-top:20px">
    ${c('senior', '👴', 'For Myself', 'Senior Mode', 'Large text, voice reminders, easy one-tap log')}
    ${c('caregiver', '👨‍👩‍👦', 'For My Parent', 'Caregiver', 'Monitor remotely, get missed dose alerts')}
  </div>
  <button class="btn block" style="margin-top:24px" data-action="to-setup">Continue</button>`;
}

function setup() {
  const p = state.profile || {};
  const d = { meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:30' }, caregiver: {}, ...p, ...draft };
  draft = d;
  const chips = (list, key, multi) => `<div class="chips">${list.map(([v, l]) => `<button class="chip ${(multi ? draft[key].includes(v) : draft[key] === v) ? 'on' : ''}" data-action="chip" data-key="${key}" data-val="${v}" data-multi="${multi ? 1 : ''}" aria-pressed="${multi ? draft[key].includes(v) : draft[key] === v}">${l}</button>`).join('')}</div>`;
  return `
  <div class="progress"><i class="on"></i><i class="on"></i><i class="on"></i></div>
  <h1>Quick Health Profile</h1>
  <div class="card">
    <label for="f-name">${draft.mode === 'caregiver' ? "Parent's name" : 'Your name'}</label><input id="f-name" value="${esc(d.name || '')}" placeholder="Ramesh Sharma" />
    <div class="row"><div class="grow"><label for="f-age">Age</label><input id="f-age" type="number" value="${esc(d.age || '')}" placeholder="72" /></div>
    <div class="grow"><label for="f-weight">Weight (kg)</label><input id="f-weight" type="number" value="${esc(d.weight || '')}" placeholder="65" /></div></div>
    <label>Health conditions</label>${chips(CONDITIONS.map((c) => [c.id, c.label]), 'conditions', true)}
    <label for="f-allergy">Allergies (optional)</label><input id="f-allergy" value="${esc(d.allergies || '')}" placeholder="e.g. sulfa drugs" />
    <label>Food preference</label>${chips([['veg', 'Vegetarian'], ['nonveg', 'Non-veg']], 'diet')}
    <label>Language</label>${chips([['en', 'English'], ['hi', 'हिन्दी Hindi']], 'language')}
    <label>Meal times (reminders follow these)</label>
    <div class="row"><div class="grow"><span class="small muted">Breakfast</span><input id="m-b" type="time" value="${d.meals.breakfast}" /></div><div class="grow"><span class="small muted">Lunch</span><input id="m-l" type="time" value="${d.meals.lunch}" /></div><div class="grow"><span class="small muted">Dinner</span><input id="m-d" type="time" value="${d.meals.dinner}" /></div></div>
    <label>Caregiver contact</label>
    <div class="row"><input id="c-name" value="${esc(d.caregiver.name || '')}" placeholder="Amit" /><input id="c-rel" value="${esc(d.caregiver.relation || '')}" placeholder="Son" style="max-width:110px" /></div>
    <input id="c-phone" style="margin-top:8px" inputmode="tel" value="${esc(d.caregiver.phone || '')}" placeholder="+91 98765 43210" />
  </div>
  <button class="btn block" style="margin-top:18px" data-action="save-profile" data-bio="1">${icon('finger')} Enable Fingerprint / Face ID</button>
  <button class="btn ghost block" style="margin-top:10px" data-action="save-profile">Save without biometrics</button>`;
}

// ------------------------------------------------------------------ home
function suggestions() {
  const out = [];
  const st = todayStatus(state);
  const missed = st.find((d) => d.status === 'missed' && d.critical) || st.find((d) => d.status === 'missed');
  if (missed) {
    const med = getMedicine(state.meds.find((m) => m.id === missed.entryId)?.medId);
    out.push({ id: `miss-${missed.key}`, action: `Log ${missed.name} as taken late (missed at ${fmt12(missed.time)})`, why: med?.precautions.missed || 'Take it when you remember unless the next dose is near.', approve: { type: 'log', key: missed.key } });
  }
  // separate levothyroxine from calcium / acid tablets
  const thy = state.meds.find((m) => m.medId === 'levothyroxine');
  if (thy) {
    const clash = state.meds.find((m) => ['calcium', 'omeprazole', 'pantoprazole'].includes(m.medId) && (m.slots?.length ? m.slots : defaultSlots(m.medId, m.times)).includes('morning'));
    if (clash && clash.medId === 'calcium') out.push({ id: `sep-${clash.id}`, action: `Move ${clash.name} to after lunch`, why: 'Calcium blocks the thyroid tablet if taken within 4 hours (official label).', approve: { type: 'slots', entryId: clash.id, slots: ['afternoon'] } });
  }
  const low = state.meds.find((m) => m.stock !== undefined && m.stock / (m.times || 1) <= 5);
  if (low) out.push({ id: `refill-${low.id}-${low.stock}`, action: `Request a refill of ${low.name}`, why: `${low.stock} pills left - about ${Math.floor(low.stock / (low.times || 1))} day(s) at ${low.times} a day.`, approve: { type: 'refill', entryId: low.id } });
  const v = validation();
  if (v.conflicts.length) out.push({ id: `conf-${v.conflicts.length}-${v.conflicts[0].title}`, action: `Send ${v.conflicts.length} medicine conflict(s) to the doctor`, why: v.conflicts[0].why, approve: { type: 'goto', route: 'interactions' } });
  return out.filter((s) => !(state.suggestions || []).includes(s.id));
}

function home() {
  const p = state.profile;
  const st = todayStatus(state);
  const due = st.find((d) => d.status === 'due' || d.status === 'snoozed') || st.find((d) => d.status === 'missed') || st.find((d) => d.status === 'upcoming');
  const sug = suggestions()[0];
  const alerts = alertList();
  const statusPill = { taken: '<span class="pill good">Taken</span>', due: '<span class="pill info">Due Now</span>', missed: '<span class="pill bad">Missed</span>', skipped: '<span class="pill grey">Skipped</span>', upcoming: '<span class="pill grey">Scheduled</span>', snoozed: '<span class="pill warn">Snoozed</span>' };
  return `
  <div class="row between" style="margin:-4px 0 12px">
    <div class="row"><div class="avatar">${esc(initials(p.name))}</div><div><b>${esc(p.name.split(' ')[0])}, ${esc(p.age)}</b><br>${state.settings.biometric ? `<span class="pill good">${icon('shield', 12)} Biometric Active</span>` : '<span class="pill grey">Biometric off</span>'}</div></div>
    <div class="row"><button class="icon-btn" data-action="theme" aria-label="Toggle dark mode">${icon(state.settings.theme === 'dark' ? 'sun' : 'moon')}</button>
    <button class="icon-btn" data-action="alerts" aria-label="Alerts">${icon('bell')}${alerts.length ? '<span class="dot"></span>' : ''}</button></div>
  </div>
  <div class="capsule">
    <button class="scan" data-action="goto" data-route="scan">${icon('scan', 40)}<span>Scan Any Pill, Strip, or Rx</span></button>
    <button class="voice" data-action="goto" data-route="voice"><span class="mic">${icon('mic', 26)}</span>Voice</button>
  </div>
  <div class="quick">
    <button data-action="log-sheet"><span class="q">${icon('log', 28)}</span>Log Dose</button>
    <button data-action="goto" data-route="interactions"><span class="q">${icon('shield', 28)}</span>Interactions</button>
    <button data-action="refill-sheet"><span class="q">${icon('refill', 28)}</span>Refill Radar</button>
    <button data-action="sos"><span class="q">${icon('sos', 28)}</span>Caregiver SOS</button>
  </div>
  ${due ? `
  <div class="card accent" style="margin-top:18px">
    <span class="pill ${due.status === 'missed' ? 'bad' : 'info'}">${due.status === 'missed' ? 'MISSED' : due.status === 'upcoming' ? 'NEXT' : 'DUE NOW'} • ${fmt12(due.time)}</span>
    <h2 style="margin:10px 0 2px;font-size:1.4em">${esc(due.name)}</h2>
    <p class="muted">Take ${esc(mealText(due.meal))}${due.slot ? ` (${slotLabel(due.slot).toLowerCase()})` : ''} with water</p>
    <div class="btn-row" style="margin-top:12px"><button class="btn" data-action="take" data-key="${due.key}">Mark Taken</button><button class="btn ghost" data-action="snooze" data-key="${due.key}">Snooze 15m</button></div>
  </div>` : `<div class="card" style="margin-top:18px"><h3>No medicines yet</h3><p class="muted">Scan a strip, speak, or type your first medicine.</p><a class="btn block" href="#add">${icon('plus')} Add medicine</a></div>`}
  ${sug ? `
  <div class="card soft" style="margin-top:16px">
    <div class="row">${icon('ai', 24)}<h3 style="margin:0">AI Suggestion</h3></div>
    <p><b>Action:</b> ${esc(sug.action)}</p>
    <div class="why"><b>Why:</b> ${esc(sug.why)}</div>
    <div class="btn-row" style="margin-top:12px"><button class="btn" data-action="approve-sug" data-id="${esc(sug.id)}">Approve</button><button class="btn ghost" data-action="dismiss-sug" data-id="${esc(sug.id)}">Keep Original</button></div>
  </div>` : ''}
  <h2>Health Passbook · Today</h2>
  <div class="list">${st.length ? st.map((d) => `<div class="item"><span class="grow">${fmt12(d.time)} • ${esc(d.name)}</span>${statusPill[d.status]}</div>`).join('') : '<div class="item muted">Your daily doses will appear here.</div>'}</div>`;
}

const initials = (n = '') => n.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

function alertList() {
  const out = [];
  todayStatus(state).filter((d) => d.status === 'missed').forEach((d) => out.push({ t: 'bad', text: `Missed ${d.name} at ${fmt12(d.time)}` }));
  state.meds.filter((m) => m.stock !== undefined && m.stock / (m.times || 1) <= 5).forEach((m) => out.push({ t: 'warn', text: `Refill soon: ${m.name} - ${m.stock} pills left` }));
  const v = validation();
  if (v.conflicts.length) out.push({ t: 'warn', text: `${v.conflicts.length} medicine conflict(s) to review` });
  (state.reports || []).filter((r) => r.type === 'escalation' && r.date === today()).forEach((r) => out.push({ t: 'bad', text: r.text }));
  return out;
}

// ------------------------------------------------------------------ vault
function vault() {
  const v = validation();
  return `
  ${header('Medicine Vault')}
  <p class="muted">Each medicine is checked against MedPay’s built-in reference table (a manual summary of official labels). Tap a medicine to see live official sources. The score is not a diagnosis.</p>
  <div class="btn-row" style="margin:12px 0"><a class="btn" href="#add">${icon('plus')} Add</a><button class="btn ghost" data-action="recheck">Run safety check</button></div>
  <div id="agent-steps"></div>
  <div class="stack">${v.results.map((r) => {
    const e = state.meds.find((m) => m.id === r.entryId);
    const sched = buildSchedule([e], state.profile).map((d) => fmt12(d.time)).join(', ');
    return `<button class="card row" style="width:100%;text-align:left;cursor:pointer" data-action="med-detail" data-id="${e.id}">
      <span class="score ${r.band.key}">${r.score === null ? '?' : r.score + '%'}</span>
      <span class="grow"><b>${esc(e.name)} ${esc(e.strength)}${doseUnit(e.medId)}</b>${e.brand ? ` <span class="muted small">(${esc(e.brand)})</span>` : ''}<br>
      <span class="small muted">${e.verified === false ? '<b style="color:var(--warn)">Dose &amp; timing not confirmed - no reminders</b>' : esc(sched)} · ${esc(mealText(e.meal))} · ${e.stock ?? '-'} left</span><br>
      <span class="pill ${r.band.key === 'unknown' ? 'grey' : r.band.key}">${esc(r.band.label)}</span>
      <span class="vault-labels" style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">${vaultLabels(e, evidenceStatus.get(lookupName(e))).map((l) => `<span class="pill ${l.cls}">${esc(l.text)}</span>`).join('')}</span></span>
    </button>`;
  }).join('') || '<p class="muted">No medicines yet.</p>'}</div>`;
}

const lookupName = (e) => getMedicine(e.medId)?.generic.split(' (')[0] || e.name;

// Official evidence for one medicine. In the web app DailyMed blocks browser requests (no CORS),
// so the backend fetches it when available; the Android app fetches directly.
async function lookupEvidence(name) {
  if (!native.isNative()) {
    if (!aiHealth) aiHealth = await agentClient.health();
    if (aiHealth.available) {
      const r = await agentClient.evidence(name);
      if (r) { const out = { ...r, via: 'server' }; if (state.account) cloud.recordEvidence(name, out); return out; }
    }
  }
  const out = { ...(await retrieveForMedicine(name, { fetchImpl: native.httpFetch() })), via: 'device' };
  if (state.account) cloud.recordEvidence(name, out);
  return out;
}

// Fills the Vault's "official sources" label for each medicine, one lookup at a time.
async function refreshEvidenceStatus() {
  const names = [...new Set(state.meds.map(lookupName))].filter((n) => !evidenceStatus.has(n));
  if (!names.length) return;
  names.forEach((n) => evidenceStatus.set(n, { status: 'loading' }));
  if (route() === 'vault' && !document.querySelector('.sheet')) render();
  for (const n of names) {
    let r;
    try { r = await lookupEvidence(n); } catch { r = { status: 'unavailable' }; }
    evidenceStatus.set(n, { status: r.status, via: r.via });
    if (route() === 'vault' && !document.querySelector('.sheet')) render();
  }
}

function medDetail(id) {
  const e = state.meds.find((m) => m.id === id);
  const med = getMedicine(e.medId);
  const r = validation().results.find((x) => x.entryId === id);
  sheet(`
    <div class="row"><span class="score ${r.band.key}">${r.score === null ? '?' : r.score + '%'}</span><div><h2 style="margin:0">${esc(e.name)} ${esc(e.strength)}${doseUnit(e.medId)}</h2><span class="muted small">${esc(med?.class || '')}</span></div></div>
    <p><span class="pill ${r.band.key === 'unknown' ? 'grey' : r.band.key}">${esc(r.band.label)}</span> <span class="small muted">${esc(r.band.action)}</span></p>
    <h3 style="margin-top:14px">What the agent checked</h3>
    ${r.issues.map((i) => `<div class="issue"><span class="b ${i.severity}"></span><span>${esc(i.text)}</span></div>`).join('')}
    ${e.verified === false ? `<div class="card" style="background:var(--warn-soft);border-color:transparent;margin-top:10px"><b>Dose and timing not confirmed</b><br><span class="small">No reminders are set for this medicine until you confirm what your prescription says.</span><br><button class="btn sm" style="margin-top:8px" data-action="confirm-med" data-id="${id}">Confirm dose &amp; timing</button></div>` : ''}
    <h3 style="margin-top:14px">Official sources (live)</h3>
    <div id="live-evidence" class="small muted">${med || e.name ? 'Retrieving from DailyMed and MedlinePlus...' : ''}</div>
    ${med ? `<h3 style="margin-top:14px">Precautions <span class="pill grey">MedPay summary - not live-retrieved</span></h3>
    <div class="issue"><b>How:</b>&nbsp;${esc(med.precautions.how)}</div>
    <div class="issue"><b>Avoid:</b>&nbsp;${esc(med.precautions.avoid.join('; '))}</div>
    <div class="issue"><b>Watch for:</b>&nbsp;${esc(med.precautions.watch.join('; '))}</div>
    <div class="issue"><b>If missed:</b>&nbsp;${esc(med.precautions.missed)}</div>` : ''}
    <h3 style="margin-top:14px">Look it up yourself</h3>
    ${r.sources.map((s) => `<div class="small"><a href="${s.url}" target="_blank" rel="noopener">${esc(s.label)}</a></div>`).join('') || '<p class="small muted">No reference available.</p>'}
    <div class="btn-row" style="margin-top:18px"><button class="btn quiet" data-action="stock" data-id="${id}">Update stock</button><button class="btn danger" data-action="delete-med" data-id="${id}">Remove</button></div>
    <p class="disclaimer">Never stop or change a medicine without asking your doctor.</p>`);
  const name = lookupName(e);
  lookupEvidence(name).then((res) => {
    evidenceStatus.set(name, { status: res.status, via: res.via });
    const box = document.getElementById('live-evidence');
    if (box) box.innerHTML = evidenceHTML(res, 4) + (res.via === 'server' ? '<div class="small muted" style="margin-top:4px">Retrieved through the MedPay server.</div>' : '');
  }).catch(() => { const box = document.getElementById('live-evidence'); if (box) box.textContent = 'Official sources could not be reached.'; });
}

// Renders retrieved evidence: source, document title, real URL, passage, timestamp, verification flag.
// Every citation is re-checked against what was actually retrieved before it is shown.
function evidenceHTML(res, max = 4) {
  if (!res) return '';
  const attempts = (res.attempts || []).map((a) => `${a.source}: ${a.outcome}${a.httpStatus ? ` (HTTP ${a.httpStatus})` : ''}`).join(' · ');
  const dmBlocked = !native.isNative() && res.via !== 'server' && (res.attempts || []).some((a) => a.source === 'dailymed' && a.outcome === 'unavailable') && navigator.onLine;
  const blockedNote = dmBlocked ? '<div class="small muted" style="margin-top:4px">DailyMed does not allow requests from web browsers (no CORS permission), so the web version cannot show official label sections. The Android app retrieves them.</div>' : '';
  const shown = toCitations(res.evidence).filter((c) => validateCitation(c, res.evidence).valid);
  const pick = [...shown.filter((c) => c.source === 'medlineplus').slice(0, 1), ...shown.filter((c) => c.source === 'dailymed' && /interaction|warning|contraindication|dosage/i.test(c.section))].slice(0, max);
  const cards = pick.map((c) => `<div class="card" style="margin-top:8px;padding:12px">
      <span class="pill info">${esc(c.sourceName)}</span> <span class="pill grey">${esc(c.section)}</span>
      <div style="margin-top:6px"><b>${esc(c.title)}</b></div>
      <div class="why" style="margin-top:6px">"${esc(c.passage)}"</div>
      <div class="small muted" style="margin-top:6px"><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.url)}</a><br>Retrieved ${new Date(c.retrievedAt).toLocaleString('en-IN')} · Document ${esc(c.documentId.slice(0, 40))}</div>
    </div>`).join('');
  return `<div class="small" style="color:var(--ink)"><b>${esc(res.message || '')}</b></div>
    ${cards}
    <div class="small muted" style="margin-top:6px">${esc(attempts)}</div>${blockedNote}
    ${(res.limitations || []).map((l) => `<div class="small muted" style="margin-top:4px">Limitation: ${esc(l)}</div>`).join('')}
    <div class="small" style="margin-top:6px"><span class="pill warn">Needs verification by your doctor or pharmacist</span></div>`;
}

// ------------------------------------------------------------------ add
function add() {
  const opts = MEDICINES.map((m) => `<option value="${esc(m.generic)}">${esc(m.brands.join(', '))}</option>`).join('');
  return `
  ${header('Add medicine')}
  <div class="btn-row"><a class="btn ghost" href="#scan">${icon('camera')} Scan</a><a class="btn ghost" href="#voice">${icon('mic')} Speak</a></div>
  <div class="card" style="margin-top:14px">
    <label for="a-name">Medicine name or brand</label>
    <input id="a-name" list="medlist" placeholder="e.g. Glycomet or Metformin" autocomplete="off" />
    <datalist id="medlist">${opts}</datalist>
    <div id="a-match" class="small muted" style="margin-top:6px"></div>
    <div class="row"><div class="grow"><label for="a-str">Strength</label><select id="a-str"><option value="">-</option></select></div>
    <div class="grow"><label for="a-times">Times a day</label><select id="a-times"><option>1</option><option>2</option><option>3</option></select></div></div>
    <label for="a-meal">How you take it</label>
    <select id="a-meal">${['after', 'before', 'with', 'empty', 'any'].map((m) => `<option value="${m}">${mealText(m)}</option>`).join('')}</select>
    <label for="a-doc">What the doctor said (optional)</label>
    <select id="a-doc"><option value="">Not sure</option>${['after', 'before', 'with', 'empty', 'any'].map((m) => `<option value="${m}">${mealText(m)}</option>`).join('')}</select>
    <div class="row"><div class="grow"><label for="a-stock">Pills in stock</label><input id="a-stock" type="number" value="30" /></div>
    <div class="grow"><label for="a-doctor">Prescribed by</label><input id="a-doctor" placeholder="Dr. name" /></div></div>
  </div>
  <button class="btn block" style="margin-top:16px" data-action="save-med">Check & add to schedule</button>`;
}

function fillMedForm(med, strength) {
  const s = document.getElementById('a-str');
  if (!s) return;
  document.getElementById('a-match').innerHTML = med ? `Matched: <b>${esc(med.generic)}</b> · ${esc(med.class)}` : 'Not in MedPay’s reference table - it can be added, but MedPay cannot check it. Ask your pharmacist.';
  s.innerHTML = med ? med.strengths.map((x) => `<option ${x === strength ? 'selected' : ''}>${x}</option>`).join('') : '<option value="">-</option>';
  if (med) { document.getElementById('a-times').value = String(med.defaultTimes); document.getElementById('a-meal').value = med.meal; }
}

function addMedicine(entry) {
  const before = validation().conflicts.length;
  update((s) => s.meds.push(entry));
  const v = validation();
  const r = v.results.find((x) => x.entryId === entry.id);
  const fresh = v.conflicts.filter((c) => c.a === entry.id || c.b === entry.id);
  if (fresh.length || v.conflicts.length > before) {
    conflictSheet(fresh[0] || v.conflicts[0], r);
  } else {
    toast(`${entry.name} added · evidence score ${r.score ?? '?'}%`);
    go('vault');
  }
  syncReminders();
}

function conflictSheet(c, r) {
  sheet(`
    <span class="pill ${c.band.key}">Conflict found - Ask your doctor/pharmacist</span>
    <h2>${esc(c.title)}</h2>
    <div class="row"><span class="score ${c.band.key}">${c.score ?? '?'}%</span><p class="grow"><b>Evidence score: ${c.score ?? '?'}%</b><br><span class="muted small">${esc(c.band.label)}</span></p></div>
    <div class="why"><b>Why:</b> ${esc(c.why)}</div>
    <p class="small"><b>Source:</b> ${c.sources.map((s) => `<a href="${s.url}" target="_blank" rel="noopener">${esc(s.label)}</a>`).join(' · ')}</p>
    <div class="stack" style="margin-top:14px">
      <button class="btn block" data-action="send-doctor">${icon('doc')} Send to doctor</button>
      <a class="btn ghost block" href="tel:">${icon('phone')} Call pharmacist</a>
      <button class="btn quiet block" data-action="close-sheet">I understand</button>
    </div>
    <p class="disclaimer">MedPay does not change your medicines. Your doctor decides.</p>`);
}

// ------------------------------------------------------------------ scanner
function scan() {
  return `
  ${header('Scan pill, strip or Rx')}
  <div class="viewfinder"><video id="cam" playsinline muted></video><div class="corners"></div><span class="hint">Align the name &amp; strength on the strip or Rx inside the frame</span><span id="cam-msg" class="small" style="position:absolute;top:16px;left:16px;right:16px;text-align:center"></span></div>
  <p id="scan-status" class="small muted center" role="status" aria-live="polite" style="min-height:1.4em"></p>
  <div class="btn-row"><button class="btn" data-action="capture" id="cap-btn">${icon('camera')} Capture</button>
  <label class="btn ghost" style="margin:0">${icon('doc')} Upload photo<input id="scan-file" type="file" accept="image/*" capture="environment" class="hidden" /></label></div>
  <p class="small muted center">Text is read on your phone - the photo is not uploaded anywhere. Works best in good light with the name in focus.</p>`;
}

const unitOf = (med) => (med.doseUnit === 'mcg' ? 'mcg' : 'mg');

function scanSheet() {
  const { matches, text } = scanResult;
  const ocrBox = `<details style="margin-top:12px"><summary class="small muted">Text the scanner read</summary><pre class="small" style="white-space:pre-wrap;background:var(--surface-2);padding:10px;border-radius:10px;max-height:160px;overflow:auto">${esc(text.trim() || '(no text found)')}</pre></details>`;
  const picker = (sel) => `<label for="scan-fix">${sel ? 'Not right? Choose the medicine' : 'Choose the medicine yourself'}</label>
    <select id="scan-fix">${MEDICINES.map((m) => `<option value="${m.id}" ${m.id === sel ? 'selected' : ''}>${esc(m.generic)} (${esc(m.brands[0])})</option>`).join('')}</select>`;

  if (!matches.length) {
    sheet(`<span class="pill warn">No medicine name recognised</span>
      <h2>Could not read the label</h2>
      <p class="muted">Hold the strip flat, in good light, with the brand name and strength inside the frame - then try again.</p>
      ${picker('')}
      <div class="stack" style="margin-top:16px"><button class="btn block" data-action="close-sheet">Try again</button><button class="btn ghost block" data-action="scan-add">Add selected medicine</button></div>${ocrBox}`);
    return;
  }

  if (matches.length > 1) {
    sheet(`<span class="pill info">Prescription scan • ${matches.length} medicines found</span>
      <h2>Which ones should be added?</h2>
      <div class="stack">${matches.map((m, i) => {
        const med = getMedicine(m.medId);
        const have = state.meds.some((e) => e.medId === m.medId);
        return `<label class="card row" style="margin:0;font-weight:400;cursor:pointer"><input type="checkbox" class="rx-pick" data-i="${i}" ${have ? '' : 'checked'} style="width:24px;min-height:24px" />
          <span class="grow"><b>${esc(med.generic)} ${m.strength}${unitOf(med)}</b> <span class="pill ${m.confidence >= 80 ? 'good' : 'warn'}">${m.confidence}%</span><br>
          <span class="small muted">Read as "${esc(m.found)}"${m.strengthFound ? '' : ' · strength not found, check it'}${have ? ' · already in your list' : ''}</span></span></label>`;
      }).join('')}</div>
      <button class="btn block" style="margin-top:16px" data-action="scan-add-all">Check & add selected</button>${ocrBox}`);
    return;
  }

  const guess = matches[0];
  const med = getMedicine(guess.medId);
  const inList = state.meds.find((m) => m.medId === med.id);
  sheet(`
    <span class="pill ${guess.confidence >= 80 ? 'info' : 'warn'}">Label Match • ${guess.confidence}% Confidence</span>
    <h2 style="font-size:1.5em">${esc(med.generic)} ${guess.strength}${unitOf(med)}</h2>
    <p class="small muted" style="margin-top:-6px">Read "${esc(guess.found)}" (${guess.kind === 'brand' ? 'brand name' : 'salt name'})${guess.strengthFound ? '' : ' · strength not printed clearly - please check'}</p>
    <div class="chips"><span class="pill info">${esc(mealText(med.meal))}</span>${med.precautions.avoid[0] ? `<span class="pill warn">Avoid: ${esc(med.precautions.avoid[0].split(' (')[0])}</span>` : ''}</div>
    ${picker(med.id)}
    <div class="stack" style="margin-top:16px">
      ${inList ? `<button class="btn block" data-action="scan-log" data-id="${inList.id}">Log Dose Taken Now</button>` : ''}
      <button class="btn ${inList ? 'ghost' : ''} block" data-action="scan-add">Add to Daily Schedule</button>
    </div>${ocrBox}`);
}

async function runScan(source, crop) {
  const status = document.getElementById('scan-status');
  const btn = document.getElementById('cap-btn');
  const say = (t) => { if (status) status.textContent = t; };
  try {
    if (btn) btn.disabled = true;
    say('Reading the label...');
    const canvas = scanner.prepare(source, crop);
    const { text } = await scanner.readText(canvas, (m) => {
      if (m.status === 'recognizing text') say(`Reading the label... ${Math.round(m.progress * 100)}%`);
      else if (/loading|initializ/.test(m.status)) say('Getting the text reader ready (first time only)...');
    });
    scanResult = { text, matches: scanner.matchText(text) };
    say(scanResult.matches.length ? '' : 'No medicine name found - try again');
    scanSheet();
  } catch (e) {
    say(e.message || 'Scan failed - try again');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ------------------------------------------------------------------ voice
function voice() {
  return `
  ${header('MedPay Voice Assistant')}
  <div class="center"><span class="pill info">${state.profile.language === 'hi' ? 'हिन्दी / English' : 'Hindi / English'}</span></div>
  <div class="wave" id="wave">${'<i></i>'.repeat(14)}</div>
  <button class="bigmic" data-action="listen" aria-label="Start speaking">${icon('mic', 40)}</button>
  <p class="center muted small" id="v-status">${native.speechSupported() ? 'Tap the mic and speak' : 'Voice input is not supported in this browser - type below'}</p>
  <div class="row" style="margin-top:8px"><input id="v-text" placeholder='e.g. "I finished lunch and took my sugar pill"' /><button class="btn sm" data-action="v-send">Send</button></div>
  <div class="chat" id="v-chat" style="margin-top:16px"></div>`;
}

async function handleUtterance(text, target) {
  const box = document.getElementById(target);
  if (!text) return;
  box.insertAdjacentHTML('beforeend', `<div class="bubble me">${esc(text)}</div>`);
  const res = interpret(text, state);
  if (res.action?.type === 'log') {
    const entry = state.meds.find((m) => m.id === res.action.entryId);
    const dose = todayStatus(state).find((d) => d.entryId === entry.id && !['taken', 'skipped'].includes(d.status)) || todayStatus(state).find((d) => d.entryId === entry.id);
    logDose(dose.key, 'voice');
    const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    box.insertAdjacentHTML('beforeend', `<div class="bubble ai">Great! I have marked ${esc(dose.name)} as taken at ${t}.<div class="why"><b>Why:</b> ${esc(res.why)}</div></div>
      <div class="card" style="background:var(--good-soft);border-color:transparent"><b>${icon('check', 18)} Health Passbook Updated</b><br><span class="small">• Synced to caregiver</span> <button class="btn sm quiet" data-action="undo" data-key="${dose.key}">Undo</button></div>`);
    native.speak(state.profile.language === 'hi' ? `${dose.name} ली गई दर्ज कर दी गई है` : `Marked ${dose.name} as taken.`, lang());
  } else {
    box.insertAdjacentHTML('beforeend', aiBubble(res));
    native.speak(res.reply.split('\n')[0], lang());
  }
}

// ------------------------------------------------------------------ interactions
function interactions() {
  const v = validation();
  return `
  ${header('Interactions & conflicts')}
  <p class="muted">The Validation Agent compared every medicine with your conditions and with each other, using MedPay’s built-in table (summarised from official labels - not live-retrieved). Open a medicine in the Vault for live official sources.</p>
  <details class="card" style="margin:12px 0"><summary><b>What the agent did</b> (${v.steps.length} tool calls)</summary><div class="steps">${v.steps.map((s) => `<div><code>${s.tool}</code> - ${esc(s.detail)}</div>`).join('')}</div></details>
  ${v.conflicts.length ? v.conflicts.map((c, i) => `
    <div class="card" style="margin-top:12px">
      <span class="pill ${c.band.key}">${c.severity === 'high' ? 'High risk' : 'Caution'} - Ask doctor/pharmacist</span>
      <div class="row" style="margin-top:10px"><span class="score ${c.band.key}">${c.score ?? '?'}%</span><h3 class="grow">${esc(c.title)}</h3></div>
      <div class="why"><b>Why:</b> ${esc(c.why)}</div>
      <p class="small"><b>Source:</b> ${c.sources.map((s) => `<a href="${s.url}" target="_blank" rel="noopener">${esc(s.label)}</a>`).join(' · ')}</p>
      <div class="btn-row"><button class="btn sm" data-action="send-doctor" data-i="${i}">Send to doctor</button><a class="btn sm ghost" href="tel:">Call pharmacist</a></div>
    </div>`).join('') : `<div class="card" style="margin-top:12px"><span class="pill good">No conflicts found</span><p>MedPay’s built-in table lists no conflicts for these medicines. This is not proof that they are safe together - open each medicine in the Vault to check its official label, and confirm with your pharmacist.</p></div>`}
  <p class="disclaimer">MedPay never tells you to stop a medicine. Conflicts are sent to your doctor for a decision.</p>`;
}

// ------------------------------------------------------------------ diet
function diet() {
  const d = runDiet(state.profile, state.meds);
  const logged = state.mealsLogged[today()] || {};
  return `
  ${header('Diet Chart')}
  <p class="muted">Daily targets for ${esc(state.profile.name.split(' ')[0])} (${esc(state.profile.age)} yrs, ${esc(state.profile.conditions.map((c) => CONDITIONS.find((x) => x.id === c)?.label).join(', '))}). Tap a nutrient to see foods.</p>
  ${d.avoid.map((a) => `<div class="card" style="background:var(--bad-soft);border-color:transparent;margin-top:10px"><b>Avoid: ${esc(a.name)}</b><br><span class="small">${esc(a.why)} (with ${esc(a.meds.join(', '))})</span></div>`).join('')}
  ${d.notes.map((n) => `<div class="card soft" style="margin-top:10px"><span class="small">${icon('ai', 16)} ${esc(n.text)}</span></div>`).join('')}
  <div class="nutrients" style="margin-top:14px">${d.targets.map((t) => {
    const val = logged[t.id] || 0;
    const pct = Math.min(100, Math.round((val / t.value) * 100));
    const over = t.limit && val > t.value;
    return `<button class="nut ${d.highlight.includes(t.id) ? 'hl' : ''}" data-action="nutrient" data-id="${t.id}">${d.highlight.includes(t.id) ? '<span class="star" title="Focus for you">★</span>' : ''}
      <span class="ring" style="--p:${pct};${t.limit ? `--ring:${over ? 'var(--bad)' : 'var(--good)'}` : ''}"><span>${pct}%</span></span>
      <b>${esc(t.label)}</b><span class="muted">${fmtNum(val)} / ${fmtNum(t.value)} ${t.unit}</span></button>`;
  }).join('')}</div>
  <h2>Suggested meal plan</h2>
  <div class="stack">${d.plan.map((m) => `<div class="card"><b>${m.meal}</b><p class="muted small">${m.items.map(esc).join(' · ')}</p></div>`).join('')}</div>
  <details class="card" style="margin-top:12px"><summary><b>How the Diet Agent built this</b></summary><div class="steps">${d.steps.map((s) => `<div><code>${s.tool}</code> - ${esc(s.detail)}</div>`).join('')}</div></details>
  <p class="disclaimer">Targets are general guidance from ICMR-NIN and WHO for older adults. Ask a dietitian for a personal plan.</p>`;
}
const fmtNum = (n) => (n >= 100 ? Math.round(n).toLocaleString('en-IN') : +n.toFixed(1));

function nutrientSheet(id) {
  const d = runDiet(state.profile, state.meds);
  const t = d.targets.find((x) => x.id === id);
  sheet(`
    <h2 style="margin-top:0">${esc(t.label)}</h2>
    <p class="muted">${esc(t.why)}</p>
    <p class="small"><b>Daily ${t.limit ? 'limit' : 'target'}:</b> ${fmtNum(t.value)} ${t.unit}</p>
    <div class="stack">${d.foods[id].map((f, i) => `
      <div class="card row">
        <span class="grow"><b>${esc(f.name)}</b><br><span class="small muted">${esc(f.portion)}${f.amount ? ` · ~${fmtNum(f.amount)} ${t.unit}` : ''} · ${f.tags.includes('nonveg') ? 'Non-veg' : 'Veg'}</span>
        ${f.warnings.length ? f.warnings.map((w) => `<br><span class="pill warn" style="white-space:normal">${esc(w)}</span>`).join('') : '<br><span class="pill good">Safe with your medicines</span>'}</span>
        <button class="btn sm" data-action="eat" data-n="${id}" data-i="${i}">Add</button>
      </div>`).join('')}</div>
    <p class="disclaimer">Values are approximate (Indian Food Composition Tables, ICMR-NIN).</p>`);
}

// ------------------------------------------------------------------ AI helper
function aiBubble(res, i) {
  return `<div class="bubble ai">${esc(res.reply)}
    ${res.why ? `<div class="why"><b>Why:</b> ${esc(res.why)}</div>` : ''}
    ${res.sources ? `<div class="small" style="margin-top:6px">${res.sources.map((s) => `<a href="${s.url}" target="_blank" rel="noopener">${esc(s.label)}</a>`).join(' · ')}</div>` : ''}
    ${res.live ? `<div style="margin-top:8px">${res.liveResult ? liveCheckHTML(res) : '<span class="small muted">Retrieving official sources...</span>'}</div>` : ''}
    ${res.needsHumanVerification && !res.live ? '<div class="small" style="margin-top:6px"><span class="pill warn">Needs verification by your doctor, pharmacist or dietitian</span></div>' : ''}
    ${res.tasks ? `<div class="small muted" style="margin-top:6px">Tools used: ${res.tasks.join(', ')}</div>` : ''}
    ${res.action && res.action.type !== 'log' && i !== undefined && !res.done ? `<div class="btn-row" style="margin-top:10px"><button class="btn sm" data-action="ai-approve" data-i="${i}">${actionLabel(res.action)}</button><button class="btn sm ghost" data-action="ai-decline" data-i="${i}">Not now</button></div>` : ''}
    ${res.done ? `<div class="small" style="margin-top:6px">${esc(res.done)}</div>` : ''}
  </div>`;
}
const actionLabel = (a) => ({ reminders: 'Approve & set reminders', add: 'Add to my medicines', report: 'Send report to doctor', goto: 'Open', log: 'Log it' }[a.type] || 'Approve');

function helper() {
  const prompts = ['I have BP + diabetes meds - make a simple schedule + precautions', 'Is ibuprofen safe for me?', 'I took my sugar pill', 'What should I eat for B12?'];
  return `
  ${header('AI Helper')}
  <p class="muted small">Give a goal in your own words. The helper uses app tools (match, check, schedule, diet) and always asks before acting.</p>
  <div class="small" style="margin-top:6px">${aiStatusHTML()}</div>
  <div class="chips" style="margin:10px 0">${prompts.map((p) => `<button class="chip" data-action="ai-prompt" data-text="${esc(p)}">${esc(p)}</button>`).join('')}</div>
  <div class="chat" id="ai-chat">${chat.map((m, i) => (m.me ? `<div class="bubble me">${esc(m.text)}</div>` : m.agent ? agentAnswerHTML(m, i) : m.goalPlan ? goalPlanHTML(m, i) : aiBubble(m, i))).join('')}</div>
  <div class="row" style="margin-top:14px"><input id="ai-text" placeholder="Ask MedPay..." ${aiBusy ? 'disabled' : ''} /><button class="btn sm" data-action="ai-send" ${aiBusy ? 'disabled' : ''}>Send</button><button class="icon-btn" data-action="ai-mic" aria-label="Speak">${icon('mic')}</button></div>`;
}

function aiStatusHTML() {
  if (!aiHealth) return '<span class="pill grey">Checking for the AI helper...</span>';
  if (aiHealth.gemini && aiHealth.auth === 'required' && !state.account) return '<span class="pill grey">Offline helper</span> <span class="muted">Sign in with an account to use the AI helper. Using MedPay&#39;s built-in rules.</span>';
  if (aiHealth.gemini) return `<span class="pill good">AI helper on</span> <span class="muted">Answers are checked against official sources (DailyMed, MedlinePlus, CDSCO, ICMR-NIN, WHO).</span>`;
  return `<span class="pill grey">Offline helper</span> <span class="muted">${aiHealth.available ? 'The AI helper is not set up on the server.' : 'The AI helper is not reachable.'} Using MedPay's built-in rules.</span>`;
}

const scrollChat = () => setTimeout(() => document.getElementById('ai-chat')?.lastElementChild?.scrollIntoView({ behavior: 'smooth' }), 50);

// Recent turns for the agent's context: the user's words and the helper's short replies.
const chatHistory = () => chat.filter((m) => !m.pending).slice(-8).map((m) => (m.me ? { role: 'user', text: m.text } : { role: 'model', text: m.agent ? m.res?.answer?.summary || '' : m.goalPlan ? m.goalPlan.summary : m.reply || '' }));

async function askHelper(text) {
  if (!text || aiBusy) return;
  // Logging a dose is an app action, not a question: always handled on the device.
  const local = interpret(text, state);
  if (local.action?.type !== 'log') {
    if (!aiHealth) aiHealth = await agentClient.health();
    if (aiHealth.gemini && !(aiHealth.auth === 'required' && !state.account)) {
      const history = chatHistory();
      chat.push({ me: true, text });
      const entry = { agent: true, pending: true, question: text };
      chat.push(entry);
      aiBusy = true;
      render(); scrollChat();
      const res = await agentClient.ask({ message: text, history, ...agentContext(state), sessionId: aiSession });
      aiBusy = false;
      if (res.status === 'ok') {
        Object.assign(entry, { pending: false, res });
        const warnings = agentWarningsRecord(res, text);
        if (warnings.length) update((s) => { s.agent.warnings = [...warnings, ...s.agent.warnings].slice(0, 30); });
        if (route() === 'helper') { render(); scrollChat(); }
        return;
      }
      // AI unavailable: answer with the offline helper instead, and say so.
      chat.splice(chat.indexOf(entry), 1);
      chat.pop();
      if (res.code === 'not_configured' || res.code === 'offline') aiHealth = await agentClient.health({ force: true });
      return askOffline(text, `The AI helper could not answer (${res.message || 'unavailable'}). This answer is from MedPay's built-in rules.`);
    }
  }
  askOffline(text);
}

function askOffline(text, note) {
  chat.push({ me: true, text });
  const res = interpret(text, state);
  // Schedule / precautions goals go to the goal agent: a visible plan with at most two tasks to approve.
  if (res.intent === 'schedule' && state.meds.length) {
    const plan = planGoal(text, state);
    chat.push({ goalPlan: plan, taskState: {}, done: note || '' });
    render(); scrollChat();
    return;
  }
  if (note) res.why = res.why ? `${note} ${res.why}` : note;
  if (res.action?.type === 'log') {
    const entry = state.meds.find((m) => m.id === res.action.entryId);
    const dose = todayStatus(state).find((d) => d.entryId === entry.id && !['taken', 'skipped'].includes(d.status)) || todayStatus(state).find((d) => d.entryId === entry.id);
    logDose(dose.key, 'voice');
    res.reply = `Done - ${dose.name} marked as taken. Synced to caregiver.`;
  }
  chat.push(res);
  render();
  setTimeout(() => document.getElementById('ai-chat')?.lastElementChild?.scrollIntoView({ behavior: 'smooth' }), 50);
  if (res.live) {
    retrieveForMedicine(res.live.medicine, { fetchImpl: native.httpFetch() }).then((r) => {
      res.liveResult = r;
      // Check each current medicine against the retrieved label; absence is never reported as safe.
      res.labelChecks = r.evidence.length ? res.live.compareWith.filter((n) => n.toLowerCase() !== res.live.medicine.toLowerCase()).map((n) => {
        const check = checkInteractionInEvidence(r.evidence, n);
        const local = res.live.localInteractions.some((t) => t.toLowerCase().includes(n.toLowerCase()));
        return { name: n, check, conflict: detectConflicts(local, check) };
      }) : [];
      if (route() === 'helper') render();
    });
  }
}

function liveCheckHTML(res) {
  const r = res.liveResult;
  const all = res.labelChecks || [];
  if (all.length && all.every((c) => c.check.result === 'no_data')) {
    return `<div class="issue"><span class="b unknown"></span><span>The official label (DailyMed) could not be retrieved, so ${esc(res.live.medicine)} was not checked against ${esc(all.map((c) => c.name).join(', '))}. This does not mean it is safe.</span></div>${evidenceHTML(r, 2)}`;
  }
  const checks = all.map((c) => `<div class="issue"><span class="b ${c.check.result === 'mentioned' ? 'high' : 'unknown'}"></span><span>${esc(c.check.message)}${c.conflict.conflict ? `<br><b>${esc(c.conflict.message)}</b>` : ''}${c.check.evidence ? `<div class="why">"${esc(c.check.evidence.passage)}"<br><a href="${esc(c.check.evidence.url)}" target="_blank" rel="noopener">${esc(c.check.evidence.title.slice(0, 80))}</a></div>` : ''}</span></div>`).join('');
  return `${checks ? `<div class="small"><b>Official label check against your medicines:</b></div>${checks}` : ''}${evidenceHTML(r, 2)}`;
}

// ------------------------------------------------------------------ profile & summary
function profileView() {
  const p = state.profile;
  const sw = (on, act) => `<button class="switch ${on ? 'on' : ''}" data-action="${act}" role="switch" aria-checked="${on}"></button>`;
  return `
  <div class="row"><div class="avatar" style="width:64px;height:64px;font-size:1.4em">${esc(initials(p.name))}</div><div><h1 style="margin:0">${esc(p.name)}</h1><span class="muted">${esc(p.age)} yrs · ${esc(p.conditions.map((c) => CONDITIONS.find((x) => x.id === c)?.label).join(', '))}</span></div></div>
  <div class="card" style="margin-top:16px">
    <div class="row between"><span>Dark theme</span>${sw(state.settings.theme === 'dark', 'theme')}</div>
    <div class="row between" style="margin-top:14px"><span>Senior Mode (large text, voice)</span>${sw(p.mode === 'senior', 'toggle-senior')}</div>
    <div class="row between" style="margin-top:14px"><span>Reminder notifications</span><button class="btn sm ghost" data-action="notif">${'Notification' in window && Notification.permission === 'granted' ? 'Test' : 'Enable'}</button></div>
    <div class="row between" style="margin-top:14px"><span>Biometric caregiver lock<br><span class="small muted">Needed to remove medicines, edit the profile or change safety rules</span></span><button class="btn sm ghost" data-action="bio">${state.settings.biometric ? 'Active ✓' : 'Enable'}</button></div>
    <div class="row between" style="margin-top:14px"><span>Lock app when opened<br><span class="small muted">Ask for fingerprint / PIN every time MedPay opens</span></span>${sw(!!state.settings.lockOnOpen, 'toggle-lock')}</div>
    <div class="row between" style="margin-top:14px"><span>Offline mode<br><span class="small muted">${native.isNative() ? 'Built in - the app runs fully from the phone' : 'Schedule, precautions and diet work without internet'}</span></span><span class="pill ${navigator.onLine ? 'good' : 'warn'}">${navigator.onLine ? 'Online' : 'Offline now'}</span></div>
  </div>
  ${accountHTML()}
  <h2>Caregiver safety rules ${state.settings.biometric ? icon('shield', 18) : ''}</h2>
  <div class="card">
    <div class="row between"><span><b>Missed-dose escalation</b><br><span class="small muted">Alert ${esc(p.caregiver?.name || 'caregiver')} if a critical BP/heart dose is missed for more than ${state.settings.escalateAfter} min</span></span>${sw(state.settings.escalation, 'toggle-escalation')}</div>
  </div>
  <div class="stack" style="margin-top:16px">
    <a class="btn block" href="#summary">${icon('doc')} Health summary for doctor</a>
    <a class="btn ghost block" href="portal.html" target="_blank">Open caregiver web portal</a>
    <button class="btn quiet block" data-action="edit-profile">Edit health profile</button>
    ${state.account ? '<button class="btn quiet block" data-action="logout">Sign out</button>' : '<button class="btn quiet block" data-action="reset">Reset app</button>'}
  </div>
  <p class="disclaimer">${state.account ? 'Saved on this device and in your MedPay account (Firebase). Only you and caregivers you add can see it.' : 'Data stays on this device (offline-first). Demo build v0.1.'}</p>`;
}

// Account and caregiver access (Firebase). Caregivers get read-only access only after the patient adds them here.
function accountHTML() {
  if (!state.account) return state.demo && cloud.cloudEnabled ? '<div class="card" style="margin-top:16px"><b>Demo mode</b><br><span class="small muted">Nothing is saved to an account. Reset the app and create an account to keep your data.</span></div>' : '';
  const err = cloud.syncError();
  return `<h2>Account</h2>
  <div class="card">
    <div class="row between"><span><b>${esc(state.account.email || 'Signed in')}</b><br><span class="small muted">${err ? 'Not saved to the cloud yet - will retry' : 'Saved to your account'}</span></span><span class="pill ${err ? 'warn' : 'good'}">${err ? 'Retrying' : 'Synced'}</span></div>
    <div style="margin-top:14px"><span class="small muted">Your patient ID (a caregiver enters it in the portal)</span>
      <div class="row" style="margin-top:4px"><code class="small" id="my-uid" style="word-break:break-all">${esc(state.account.uid)}</code><button class="btn sm ghost" data-action="copy-uid">Copy</button></div></div>
    <h3 style="margin:16px 0 6px">Caregivers who can view your records</h3>
    ${state.caregivers.length ? state.caregivers.map((c) => `<div class="row between" style="margin-top:6px"><span class="small">${esc(c.label || 'Caregiver')}<br><code class="small muted">${esc(c.uid)}</code></span><button class="btn sm quiet" data-action="remove-caregiver" data-uid="${esc(c.uid)}">Remove</button></div>`).join('') : '<p class="small muted" style="margin:0">Nobody yet. Caregivers can only read, never change, your records.</p>'}
    <label for="cg-id" style="margin-top:12px">Caregiver ID (shown in their portal after they sign in)</label>
    <input id="cg-id" placeholder="Paste caregiver ID" autocomplete="off" />
    <label for="cg-label">Name (optional)</label>
    <input id="cg-label" placeholder="e.g. Amit (son)" maxlength="60" />
    <button class="btn sm block" style="margin-top:10px" data-action="add-caregiver">Allow this caregiver to view</button>
  </div>`;
}

function summaryText() {
  const p = state.profile;
  const v = validation();
  const sched = buildSchedule(state.meds, p);
  const adh = adherence(7);
  const d = runDiet(p, state.meds);
  return [
    `${p.name}, ${p.age} yrs`,
    `Conditions: ${p.conditions.map((c) => CONDITIONS.find((x) => x.id === c)?.label).join(', ')}`,
    `\nMedicines and timings:`,
    ...sched.map((s) => `  ${fmt12(s.time)} - ${s.name} (${mealText(s.meal)})`),
    `\nLast 7 days adherence: ${adh.pct}% (${adh.taken} of ${adh.total} doses)`,
    v.conflicts.length ? `\nOpen conflicts for doctor review:\n${v.conflicts.map((c) => `  - ${c.title} (evidence score ${c.score}%): ${c.why}`).join('\n')}` : '\nNo conflicts listed in the MedPay built-in table (not proof of safety - please review).',
    `\nDiet focus: ${d.highlight.map((h) => d.targets.find((t) => t.id === h)?.label).join(', ') || 'balanced diet'}${d.avoid.length ? `; avoid ${d.avoid.map((a) => a.name).join(', ')}` : ''}`,
    `\nGenerated by MedPay on ${new Date().toLocaleDateString('en-IN')}. For discussion with a doctor - not a prescription.`,
  ].join('\n');
}

function summary() {
  return `
  ${header('Health summary', 'profile')}
  <p class="muted">Review this before sharing it with your doctor.</p>
  <div class="card"><pre style="white-space:pre-wrap;font-family:inherit;margin:0;line-height:1.5">${esc(summaryText())}</pre></div>
  <div class="btn-row" style="margin-top:14px"><button class="btn" data-action="share-summary">Share</button><button class="btn ghost" data-action="read-summary">Read aloud</button></div>`;
}

export function adherence(days) {
  const since = new Date(); since.setDate(since.getDate() - days);
  const recs = state.log.filter((l) => new Date(l.date) >= since && l.date < today());
  const taken = recs.filter((l) => l.status === 'taken').length;
  return { taken, total: recs.length, pct: recs.length ? Math.round((taken / recs.length) * 100) : 100 };
}

// ------------------------------------------------------------------ actions
function logDose(key, via = 'tap') {
  const date = today();
  const entryId = key.split('@')[0];
  update((s) => {
    s.log = s.log.filter((l) => !(l.key === key && l.date === date));
    s.log.push({ key, entryId, date, status: 'taken', at: new Date().toISOString(), via });
    const e = s.meds.find((m) => m.id === entryId);
    if (e && e.stock > 0) e.stock -= 1;
  });
}

const actions = {
  'auth-toggle': () => { authMode = authMode === 'signup' ? 'signin' : 'signup'; render(); },
  'auth-google': async () => {
    authBusy = true; render();
    try { await cloud.signInGoogle(); } catch (e) { toast(cloud.authError(e)); } finally { authBusy = false; render(); }
  },
  logout: async () => {
    if (!confirm('Sign out? Your data stays saved in your account; it is removed from this device.')) return;
    await cloud.signOut().catch(() => {});
    reset(); chat = []; evidenceStatus.clear(); go('login');
  },
  'add-caregiver': () => {
    const id = document.getElementById('cg-id')?.value.trim();
    const label = document.getElementById('cg-label')?.value.trim() || '';
    if (!id) return toast('Paste the caregiver ID from their portal');
    if (id === state.account?.uid) return toast('That is your own ID - ask the caregiver for theirs');
    if (state.caregivers.some((c) => c.uid === id)) return toast('Already added');
    update((s) => { s.caregivers.push({ uid: id, label }); });
    toast('Caregiver can now view your records (read-only)');
  },
  'remove-caregiver': (el) => { update((s) => { s.caregivers = s.caregivers.filter((c) => c.uid !== el.dataset.uid); }); toast('Caregiver access removed'); },
  'copy-uid': async () => { await navigator.clipboard?.writeText(state.account?.uid || '').catch(() => {}); toast('Patient ID copied'); },
  demo: () => { if (state.account) return; loadDemo(); toast('Demo loaded: Ramesh Sharma, 72 (offline, no account)'); go('home'); },
  'pick-mode': (el) => { draft.mode = el.dataset.mode; render(); },
  'to-setup': () => go('setup'),
  chip: (el) => {
    const { key, val, multi } = el.dataset;
    if (multi) draft[key] = draft[key].includes(val) ? draft[key].filter((x) => x !== val) : [...draft[key], val];
    else draft[key] = val;
    captureSetup(); render();
  },
  'save-profile': async (el) => {
    captureSetup();
    if (!draft.name || !draft.age) return toast('Please add a name and age');
    const profile = { name: draft.name, age: +draft.age, weight: +draft.weight || 65, conditions: draft.conditions, allergies: draft.allergies, language: draft.language, diet: draft.diet, meals: draft.meals, caregiver: draft.caregiver, mode: draft.mode, phone: draft.phone || state.profile?.phone };
    update((s) => { s.profile = profile; });
    if (el.dataset.bio) await enableBiometric();
    toast('Profile saved'); go('home');
  },
  goto: (el) => go(el.dataset.route),
  theme: () => update((s) => { s.settings.theme = s.settings.theme === 'dark' ? 'light' : 'dark'; }),
  'toggle-senior': () => update((s) => { s.profile.mode = s.profile.mode === 'senior' ? 'caregiver' : 'senior'; }),
  take: (el) => { logDose(el.dataset.key); toast('Marked as taken ✓'); native.speak(state.profile.language === 'hi' ? 'दवा ली गई दर्ज कर दी गई' : 'Dose marked as taken', lang()); },
  undo: (el) => { update((s) => { s.log = s.log.filter((l) => !(l.key === el.dataset.key && l.date === today())); const e = s.meds.find((m) => m.id === el.dataset.key.split('@')[0]); if (e) e.stock += 1; }); toast('Undone'); el.closest('.card')?.remove(); },
  snooze: (el) => { update((s) => { s.snoozed[`${today()}|${el.dataset.key}`] = Date.now() + 15 * 60000; }); toast('Snoozed for 15 minutes'); },
  'approve-sug': (el) => {
    const s = suggestions().find((x) => x.id === el.dataset.id);
    if (!s) return;
    const a = s.approve;
    if (a.type === 'log') logDose(a.key, 'tap');
    if (a.type === 'slots') update((st) => { st.meds.find((m) => m.id === a.entryId).slots = a.slots; });
    if (a.type === 'refill') update((st) => { st.reports.push({ type: 'refill', entryId: a.entryId, date: today(), at: new Date().toISOString(), text: `Refill requested: ${st.meds.find((m) => m.id === a.entryId).name}` }); });
    update((st) => { st.suggestions.push(s.id); });
    if (a.type === 'goto') return go(a.route);
    toast('Approved ✓');
  },
  'dismiss-sug': (el) => { update((st) => { st.suggestions.push(el.dataset.id); }); toast('Kept original'); },
  alerts: () => {
    const a = alertList();
    sheet(`<h2 style="margin-top:0">Alerts</h2>${a.length ? a.map((x) => `<div class="card" style="margin-top:8px"><span class="pill ${x.t}">${x.t === 'bad' ? 'Urgent' : 'Notice'}</span> ${esc(x.text)}</div>`).join('') : '<p class="muted">No alerts. All good!</p>'}`);
  },
  'log-sheet': () => {
    const st = todayStatus(state);
    sheet(`<h2 style="margin-top:0">Log a dose</h2><div class="stack">${st.map((d) => `<div class="card row"><span class="grow"><b>${esc(d.name)}</b><br><span class="small muted">${fmt12(d.time)} · ${d.status}</span></span>${d.status === 'taken' ? '<span class="pill good">Taken</span>' : `<button class="btn sm" data-action="take-close" data-key="${d.key}">Taken</button>`}</div>`).join('') || '<p class="muted">No doses today.</p>'}</div>`);
  },
  'take-close': (el) => { logDose(el.dataset.key); closeSheet(); toast('Marked as taken ✓'); },
  'refill-sheet': () => {
    sheet(`<h2 style="margin-top:0">Refill Radar</h2><div class="stack">${state.meds.map((m) => {
      const days = Math.floor((m.stock ?? 0) / (m.times || 1));
      const pct = Math.min(100, (days / 30) * 100);
      return `<div class="card"><div class="row between"><b>${esc(m.name)} ${esc(m.strength)}${doseUnit(m.medId)}</b><span class="pill ${days <= 5 ? 'bad' : days <= 10 ? 'warn' : 'good'}">${days} days</span></div>
        <div style="height:8px;background:var(--surface-2);border-radius:8px;margin:10px 0"><div style="height:8px;width:${pct}%;background:${days <= 5 ? 'var(--bad)' : 'var(--primary)'};border-radius:8px"></div></div>
        <span class="small muted">${m.stock ?? 0} pills left</span> ${days <= 5 ? `<button class="btn sm" data-action="refill" data-id="${m.id}">Request refill</button>` : ''}</div>`;
    }).join('')}</div><p class="disclaimer">A refill request notifies your caregiver - nothing is ordered or paid automatically.</p>`);
  },
  refill: (el) => { update((st) => { st.reports.push({ type: 'refill', entryId: el.dataset.id, date: today(), at: new Date().toISOString(), text: `Refill requested: ${st.meds.find((m) => m.id === el.dataset.id).name}` }); }); closeSheet(); toast('Refill request sent to caregiver'); },
  sos: () => {
    const c = state.profile.caregiver || {};
    sheet(`<h2 style="margin-top:0">Caregiver SOS</h2><p>Alert ${esc(c.name || 'your caregiver')} ${c.relation ? `(${esc(c.relation)})` : ''} now?</p>
      <div class="stack"><a class="btn danger block" href="tel:${esc((c.phone || '').replace(/\s/g, ''))}">${icon('phone')} Call ${esc(c.name || 'caregiver')}</a>
      <button class="btn block" data-action="sos-send">Send alert to caregiver app</button><button class="btn quiet block" data-action="close-sheet">Cancel</button></div>`);
  },
  'sos-send': () => { update((st) => { st.reports.push({ type: 'escalation', date: today(), at: new Date().toISOString(), text: `SOS from ${st.profile.name.split(' ')[0]}` }); }); closeSheet(); toast('Caregiver alerted'); native.notify('SOS sent', `${state.profile.caregiver?.name || 'Caregiver'} has been alerted.`); },
  recheck: () => {
    const v = validation();
    document.getElementById('agent-steps').innerHTML = `<div class="card soft"><b>${icon('ai', 18)} Validation Agent ran ${v.steps.length} tools</b><div class="steps">${v.steps.map((s) => `<div><code>${s.tool}</code> - ${esc(s.detail)}</div>`).join('')}</div></div>`;
  },
  'med-detail': (el) => medDetail(el.dataset.id),
  'confirm-med': (el) => {
    const e = state.meds.find((m) => m.id === el.dataset.id);
    const med = getMedicine(e.medId);
    const opt = (v, sel, label = v) => `<option value="${v}" ${String(v) === String(sel) ? 'selected' : ''}>${label}</option>`;
    sheet(`<h2 style="margin-top:0">Confirm ${esc(e.name)}</h2>
      <p class="muted small">Copy these from your prescription or the doctor's instructions. MedPay will not guess a dose or schedule.</p>
      <label for="c-str">Strength</label><select id="c-str">${(med?.strengths || [e.strength]).map((s) => opt(s, e.strength, `${s} ${doseUnit(e.medId)}`)).join('')}</select>
      <label for="c-times">Times a day (as prescribed)</label><select id="c-times">${[1, 2, 3].map((n) => opt(n, e.times)).join('')}</select>
      <label for="c-meal">How the doctor said to take it</label><select id="c-meal">${['after', 'before', 'with', 'empty', 'any'].map((m) => opt(m, e.meal, mealText(m))).join('')}</select>
      <button class="btn block" style="margin-top:16px" data-action="confirm-med-save" data-id="${e.id}">Save and start reminders</button>`);
  },
  'confirm-med-save': (el) => {
    update((s) => {
      const e = s.meds.find((m) => m.id === el.dataset.id);
      e.strength = +document.getElementById('c-str').value; e.times = +document.getElementById('c-times').value;
      e.meal = document.getElementById('c-meal').value; e.doctorMeal = e.meal; e.verified = true; e.slots = null;
    });
    closeSheet(); toast('Confirmed - reminders are on for this medicine'); syncReminders();
  },
  'delete-med': async (el) => {
    if (!(await native.verifyBiometric(state.settings.biometric))) return toast('Biometric check failed');
    update((s) => { s.meds = s.meds.filter((m) => m.id !== el.dataset.id); });
    closeSheet(); toast('Medicine removed');
  },
  stock: (el) => {
    const n = prompt('How many pills are left?');
    if (n === null || isNaN(+n)) return;
    update((s) => { s.meds.find((m) => m.id === el.dataset.id).stock = +n; });
    closeSheet(); toast('Stock updated');
  },
  'save-med': () => {
    const name = document.getElementById('a-name').value.trim();
    if (!name) return toast('Enter a medicine name');
    const med = findMedicine(name);
    const times = +document.getElementById('a-times').value;
    addMedicine({
      id: uid(), medId: med?.id || `custom-${uid()}`, name: med ? med.generic.split(' (')[0] : name,
      brand: med?.brands.find((b) => name.toLowerCase().includes(b.toLowerCase())) || '',
      strength: +document.getElementById('a-str').value || '', times, meal: document.getElementById('a-meal').value,
      doctorMeal: document.getElementById('a-doc').value, stock: +document.getElementById('a-stock').value || 0,
      doctor: document.getElementById('a-doctor').value, addedVia: 'typed',
    });
  },
  capture: () => {
    const video = document.getElementById('cam');
    if (!video?.videoWidth) return toast('Camera is not on - use "Upload photo" instead');
    runScan(video, { x: 0.1, y: 0.12, w: 0.8, h: 0.76 }); // the framed area, with a little margin
  },
  'scan-log': (el) => {
    const dose = todayStatus(state).find((d) => d.entryId === el.dataset.id && !['taken'].includes(d.status));
    if (dose) logDose(dose.key, 'scanner');
    closeSheet(); toast('Dose logged via scanner ✓'); go('home');
  },
  'scan-add': () => {
    const id = document.getElementById('scan-fix').value;
    const med = getMedicine(id);
    closeSheet();
    // The scan only identifies the medicine; the user confirms dose and timing in the form before anything is saved.
    go(`add?name=${encodeURIComponent(med.generic.split(' (')[0])}`);
    toast('Check the strength and timing against your prescription, then save');
  },
  'scan-add-all': () => {
    const picks = [...document.querySelectorAll('.rx-pick:checked')].map((c) => scanResult.matches[+c.dataset.i]);
    if (!picks.length) return toast('Select at least one medicine');
    closeSheet();
    const ids = picks.map(() => uid());
    update((s) => picks.forEach((m, i) => {
      const med = getMedicine(m.medId);
      // verified:false = no reminders until the user confirms dose and timing (scan gives only name + strength).
      s.meds.push({ id: ids[i], medId: m.medId, name: med.generic.split(' (')[0], strength: m.strength, times: med.defaultTimes, meal: med.meal, stock: 30, addedVia: 'rx-scan', verified: false });
    }));
    const fresh = validation().conflicts.find((c) => ids.includes(c.a) || ids.includes(c.b));
    if (fresh) conflictSheet(fresh);
    else { toast(`${picks.length} medicine(s) added - confirm each dose & timing in the Vault to start reminders`); go('vault'); }
    syncReminders();
  },
  listen: async () => {
    const status = document.getElementById('v-status');
    const wave = document.getElementById('wave');
    try {
      wave.classList.add('on'); status.textContent = 'Listening...';
      const text = await native.listen(lang());
      wave.classList.remove('on'); status.textContent = text ? 'Got it' : 'Did not catch that - try again';
      await handleUtterance(text, 'v-chat');
    } catch (e) {
      wave.classList.remove('on'); status.textContent = `Voice unavailable (${e.message}) - type below`;
    }
  },
  'v-send': () => { const i = document.getElementById('v-text'); handleUtterance(i.value.trim(), 'v-chat'); i.value = ''; },
  'send-doctor': async () => {
    const text = summaryText();
    update((s) => { s.reports.push({ type: 'doctor-report', date: today(), at: new Date().toISOString(), text: 'Conflict report shared with doctor' }); });
    if (navigator.share) { try { await navigator.share({ title: 'MedPay - medicine review request', text }); } catch { /* cancelled */ } }
    else { await navigator.clipboard?.writeText(text).catch(() => {}); toast('Report copied - paste it to your doctor (WhatsApp/SMS)'); }
    closeSheet();
  },
  nutrient: (el) => nutrientSheet(el.dataset.id),
  eat: (el) => {
    const d = runDiet(state.profile, state.meds);
    const f = d.foods[el.dataset.n][+el.dataset.i];
    update((s) => { const day = (s.mealsLogged[today()] ||= {}); day[el.dataset.n] = (day[el.dataset.n] || 0) + (f.amount || 0); });
    closeSheet(); toast(`${f.name} added to today`);
  },
  'ai-prompt': (el) => askHelper(el.dataset.text),
  'ai-send': () => askHelper(document.getElementById('ai-text').value.trim()),
  'ai-mic': async () => { try { toast('Listening...'); askHelper(await native.listen(lang())); } catch (e) { toast(`Voice unavailable: ${e.message}`); } },
  'ai-approve': async (el) => {
    const res = chat[+el.dataset.i];
    const a = res.action;
    if (a.type === 'goto') return go(a.route);
    if (a.type === 'reminders') {
      const ok = await native.askNotificationPermission();
      await syncReminders();
      res.done = ok ? '✓ Reminders set for every dose.' : '✓ Schedule saved. Allow notifications in Profile to get alerts.';
    }
    if (a.type === 'add') {
      const med = getMedicine(a.medId);
      update((s) => s.meds.push({ id: uid(), medId: med.id, name: med.generic.split(' (')[0], strength: med.strengths[0], times: med.defaultTimes, meal: med.meal, stock: 30, addedVia: 'ai' }));
      res.done = `✓ ${med.generic} added.`;
    }
    if (a.type === 'report') { await actions['send-doctor'](); res.done = '✓ Report prepared for your doctor.'; }
    render();
  },
  // Goal agent: each task runs only when the user approves it.
  'goal-approve': async (el) => {
    const entry = chat[+el.dataset.i];
    const plan = entry?.goalPlan;
    const task = el.dataset.task;
    if (!plan || entry.taskState[task]) return;
    if (task === 'reminders') {
      const at = new Date().toISOString();
      update((s) => {
        s.agent.approved = [approvalRecord(plan, at), ...s.agent.approved.filter((a) => a.proposalId !== plan.id)].slice(0, 10);
        if (plan.warnings.length) s.agent.warnings = [...warningRecords(plan, at), ...s.agent.warnings].slice(0, 30);
      });
      const ok = await native.askNotificationPermission();
      await syncReminders();
      entry.taskState.reminders = 'approved';
      toast(ok ? 'Reminders on for every dose in the schedule' : 'Schedule approved. Allow notifications in Profile to get alerts.');
    }
    if (task === 'draft' && plan.draft) {
      update((s) => { s.reports.push({ type: 'doctor-questions', date: today(), at: new Date().toISOString(), text: `Questions for doctor/pharmacist prepared (${plan.warnings.length} warning(s))` }); });
      entry.taskState.draft = 'approved';
      if (navigator.share) { try { await navigator.share({ title: 'MedPay - questions for my doctor', text: plan.draft.text }); } catch { /* cancelled */ } }
      else { await navigator.clipboard?.writeText(plan.draft.text).catch(() => {}); toast('Questions copied - paste them to your doctor or pharmacist'); }
    }
    render();
  },
  'goal-decline': (el) => {
    const entry = chat[+el.dataset.i];
    if (entry?.goalPlan && !entry.taskState[el.dataset.task]) { entry.taskState[el.dataset.task] = 'declined'; render(); }
  },
  'ai-decline': (el) => { chat[+el.dataset.i].done = 'Okay - nothing was changed.'; render(); },
  // The only place an agent schedule is approved: the user's own button press.
  'agent-approve': async (el) => {
    const entry = chat[+el.dataset.i];
    const p = entry?.res?.proposal;
    if (!p || entry.proposalState && entry.proposalState !== 'pending') return;
    el.disabled = true;
    const r = await agentClient.approve(p.id, { confirmedByUser: true });
    if (r.status === 'approved') {
      const { meds, changed } = applyApprovedSchedule(state.meds, r.reminders, { proposalId: p.id, at: r.approved_at, uid, findMedicine });
      update((s) => {
        s.meds = meds;
        s.agent.approved = [{ proposalId: p.id, at: r.approved_at || new Date().toISOString(), schedule: r.reminders, excluded: p.excluded || [] }, ...s.agent.approved].slice(0, 10);
      });
      syncReminders();
      const ok = await native.askNotificationPermission();
      entry.proposalState = 'approved';
      entry.done = `✓ Reminders set for ${changed.join(', ')}.${ok ? '' : ' Allow notifications in Profile to get alerts.'}`;
    } else if (r.status === 'not_found') {
      entry.proposalState = 'expired'; entry.done = 'This proposal has expired. Ask the helper for a new schedule.';
    } else if (r.status === 'nothing_to_schedule') {
      entry.proposalState = 'expired'; entry.done = r.message;
    } else {
      toast(r.message || 'Could not approve right now - try again');
    }
    render();
  },
  'agent-reject': async (el) => {
    const entry = chat[+el.dataset.i];
    const p = entry?.res?.proposal;
    if (!p) return;
    await agentClient.reject(p.id); // best effort: nothing changes on the device either way
    entry.proposalState = 'rejected'; entry.done = 'Okay - no reminders were changed.';
    render();
  },
  'agent-cite': (el) => {
    const entry = chat[+el.dataset.i];
    if (entry) entry.open = true;
    render();
    setTimeout(() => document.getElementById(`ev-${el.dataset.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  },
  notif: async () => {
    const ok = await native.askNotificationPermission();
    if (ok) { await native.notify('MedPay reminders are on', 'You will be reminded at each dose time.'); toast('Notifications enabled'); }
    else toast('Notifications blocked - allow them in browser/phone settings');
    render();
  },
  bio: () => enableBiometric().then(render),
  unlock: async () => {
    if (await native.verifyBiometric(state.settings.biometric)) { locked = false; render(); }
    else toast('Could not verify - try again');
  },
  'toggle-lock': async () => {
    if (!state.settings.biometric) { await enableBiometric(); if (!state.settings.biometric) return; }
    if (state.settings.lockOnOpen && !(await native.verifyBiometric(state.settings.biometric))) return toast('Biometric check failed');
    update((s) => { s.settings.lockOnOpen = !s.settings.lockOnOpen; });
    toast(state.settings.lockOnOpen ? 'MedPay will ask to unlock when opened' : 'App lock turned off');
  },
  'toggle-escalation': async () => {
    if (!(await native.verifyBiometric(state.settings.biometric))) return toast('Biometric check failed');
    update((s) => { s.settings.escalation = !s.settings.escalation; });
  },
  'edit-profile': async () => {
    if (!(await native.verifyBiometric(state.settings.biometric))) return toast('Biometric check failed');
    draft = { ...draft, ...state.profile }; go('setup');
  },
  reset: async () => {
    if (!confirm('Reset MedPay and delete all data on this device?')) return;
    if (state.account) await cloud.signOut().catch(() => {});
    reset(); chat = []; go('login');
  },
  'share-summary': async () => {
    const text = summaryText();
    if (navigator.share) { try { await navigator.share({ title: 'MedPay health summary', text }); } catch { /* cancelled */ } }
    else { await navigator.clipboard?.writeText(text).catch(() => {}); toast('Summary copied to clipboard'); }
  },
  'read-summary': () => native.speak(summaryText(), lang()),
  'close-sheet': () => closeSheet(),
};

async function enableBiometric() {
  try {
    if (await native.biometricAvailable()) {
      const cred = await native.enrollBiometric(state.profile?.name);
      update((s) => { s.settings.biometric = cred; });
      toast('Biometric lock enabled');
    } else {
      const pin = prompt('Fingerprint/Face ID is not available on this device. Set a 4-digit caregiver PIN instead:');
      if (pin && /^\d{4}$/.test(pin)) { update((s) => { s.settings.biometric = { kind: 'pin', pin }; }); toast('Caregiver PIN set'); }
    }
  } catch (e) { toast(`Biometric setup cancelled (${e.name || e.message})`); }
}

function captureSetup() {
  const v = (id) => document.getElementById(id)?.value;
  if (!document.getElementById('f-name')) return;
  Object.assign(draft, {
    name: v('f-name'), age: v('f-age'), weight: v('f-weight'), allergies: v('f-allergy'),
    meals: { breakfast: v('m-b'), lunch: v('m-l'), dinner: v('m-d') },
    caregiver: { name: v('c-name'), relation: v('c-rel'), phone: v('c-phone') },
  });
}

// per-screen wiring after render
const after = {
  login: () => {
    document.getElementById('auth-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const email = document.getElementById('a-email').value.trim();
      const pass = document.getElementById('a-pass').value;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast('Enter a valid email');
      if (pass.length < 6) return toast('Password needs at least 6 characters');
      authBusy = true; render();
      try { await (authMode === 'signup' ? cloud.signUp(email, pass) : cloud.signIn(email, pass)); }
      catch (e) { toast(cloud.authError(e)); }
      finally { authBusy = false; if (route() === 'login') render(); }
    });
  },
  add: () => {
    const inp = document.getElementById('a-name');
    const q = new URLSearchParams(location.hash.split('?')[1] || '');
    if (q.get('name')) { inp.value = q.get('name'); fillMedForm(findMedicine(inp.value)); }
    inp.addEventListener('input', () => fillMedForm(findMedicine(inp.value)));
  },
  scan: async () => {
    document.getElementById('scan-file').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(img.src); runScan(img); };
      img.onerror = () => toast('Could not open that image');
      img.src = URL.createObjectURL(file);
      e.target.value = '';
    });
    scanner.warmUp().catch(() => {}); // start loading the text reader while the camera opens
    try { stopCamera = await native.openCamera(document.getElementById('cam')); }
    catch { const m = document.getElementById('cam-msg'); if (m) m.textContent = 'Camera not available - use "Upload photo"'; }
  },
  helper: () => {
    document.getElementById('ai-text')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions['ai-send'](); });
    if (!aiHealth) agentClient.health().then((h) => { aiHealth = h; if (route() === 'helper') render(); });
  },
  vault: () => refreshEvidenceStatus(),
  voice: () => {
    document.getElementById('v-text')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions['v-send'](); });
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  if (el.dataset.action === 'close-sheet' && e.target !== el && el.classList.contains('sheet-bg')) return;
  const fn = actions[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el); }
});

// ------------------------------------------------------------------ reminder engine
const fired = new Set(JSON.parse(sessionStorage.getItem('medpay.fired') || '[]'));
function fireOnce(id, fn) { if (fired.has(id)) return; fired.add(id); sessionStorage.setItem('medpay.fired', JSON.stringify([...fired])); fn(); }

function tick() {
  if (!state.profile) return;
  const date = today();
  const hi = state.profile.language === 'hi';
  todayStatus(state).forEach((d) => {
    if (d.status === 'due') fireOnce(`${date}|${d.key}|due`, () => {
      // On the phone the OS already shows the scheduled reminder; avoid a duplicate.
      if (!native.isNative()) native.notify(`Time for ${d.name}`, `Take ${mealText(d.meal)}. Tap to mark as taken.`, d.key);
      if (state.profile.mode === 'senior') native.speak(hi ? `${d.name} लेने का समय हो गया है` : `Time to take ${d.name}, ${mealText(d.meal)}.`, lang());
    });
    if (d.status === 'missed') fireOnce(`${date}|${d.key}|missed`, () => native.notify(`Missed dose: ${d.name}`, `It was due at ${fmt12(d.time)}.`, `${d.key}-m`));
    if (d.status === 'missed' && d.critical && state.settings.escalation && d.lateBy >= state.settings.escalateAfter) {
      fireOnce(`${date}|${d.key}|esc`, () => {
        update((s) => { s.reports.push({ type: 'escalation', date, at: new Date().toISOString(), text: `Escalated to ${s.profile.caregiver?.name || 'caregiver'}: ${d.name} missed for over ${s.settings.escalateAfter} min` }); });
        native.notify('Caregiver alerted', `${state.profile.caregiver?.name || 'Caregiver'} was told that ${d.name} was missed.`);
      });
    }
  });
  state.meds.filter((m) => m.stock !== undefined && m.stock / (m.times || 1) <= 5).forEach((m) => fireOnce(`${date}|refill|${m.id}`, () => native.notify(`Refill soon: ${m.name}`, `${m.stock} pills left.`)));
}

// ------------------------------------------------------------------ boot
function setOffline() { document.getElementById('offline').classList.toggle('hidden', navigator.onLine); }
window.addEventListener('online', setOffline);
window.addEventListener('offline', setOffline);
window.addEventListener('hashchange', render);

// Phone reminders: re-schedule whenever medicines, meal times or the profile change.
let reminderSig = '';
let reminderTimer;
function syncReminders() {
  if (!native.isNative() || !state.profile) return;
  const doses = buildSchedule(state.meds, state.profile).map((d) => ({ ...d, mealText: `Take ${mealText(d.meal)}.` }));
  const sig = JSON.stringify(doses.map((d) => [d.key, d.time, d.name]));
  if (sig === reminderSig) return;
  reminderSig = sig;
  clearTimeout(reminderTimer);
  reminderTimer = setTimeout(() => native.scheduleNativeReminders(doses).catch(() => { reminderSig = ''; }), 300);
}

// ------------------------------------------------------------------ Firebase account + cloud sync
const doses = () => (state.profile ? buildSchedule(state.meds, state.profile) : []);
function startCloud() {
  if (!cloud.cloudEnabled) return;
  agentClient.setTokenProvider(() => (state.account ? cloud.idToken() : null));
  setSyncHook((s) => { if (s.account && s.profile) cloud.schedulePush(() => state, doses); });
  cloud.onAuth(async (u) => {
    if (!u) {
      // Signed out (here or elsewhere, or the session expired): medical data leaves the device.
      if (state.account) { reset(); chat = []; evidenceStatus.clear(); toast('Signed out'); go('login'); }
      return;
    }
    if (state.demo) { await cloud.signOut(); return; } // the demo never mixes with an account
    try {
      const remote = await cloud.startSync(u);
      const account = { uid: u.uid, email: u.email || null };
      if (state.account?.uid === u.uid) {
        // Same user re-opening the app: this device's copy is newest; send anything not yet saved.
        update((s) => { s.account = account; });
      } else if (remote) {
        replace({ profile: remote.profile, meds: remote.meds, log: remote.log, caregivers: remote.caregivers, agent: { approved: remote.approved, warnings: [] }, settings: { ...state.settings, ...remote.settings }, account });
        cloud.prime(state, doses());
        toast('Signed in - your records are loaded');
      } else {
        // New account: start fresh (a previous user's or the demo's data is never carried over).
        replace({ account, settings: { ...state.settings } });
        toast(cloud.isLocalUser(u) ? 'Signed in with a demo account saved on this device (cloud sign-in is not set up yet)' : 'Signed in');
      }
      if (route() === 'login') go(state.profile ? 'home' : 'mode'); else render();
    } catch (e) {
      console.warn('Could not load account data', e);
      toast('Could not load your records - check your internet and try again');
      await cloud.signOut().catch(() => {});
    }
  });
  cloud.load().catch(() => { if (route() === 'login') render(); });
}

subscribe(() => {
  syncReminders();
  if (locked) return;
  if (!document.querySelector('.sheet') && !['setup', 'add', 'voice', 'scan'].includes(route())) render();
});
if ('serviceWorker' in navigator && !native.isNative()) navigator.serviceWorker.register('sw.js').catch(() => {});
setOffline();
if (native.isNative()) {
  native.initNativeNotifications(() => go('home'));
  if (state.profile) native.askNotificationPermission().then(syncReminders);
}
// Lock again when the app comes back from the background (caregiver lock).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') hiddenAt = Date.now();
  else if (state.settings.lockOnOpen && state.settings.biometric && Date.now() - hiddenAt > 60000) { locked = true; render(); }
});
startCloud();
render();
tick();
setInterval(tick, 30000);
