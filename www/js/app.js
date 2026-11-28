import { state, update, save, subscribe, loadDemo, reset, uid, hydrateFromServer, syncStatus, activePatientId, setActivePatientId } from './store.js';
import { MEDICINES, CONDITIONS, getMedicine, findMedicine } from './data/medicines.js';
import { runValidation, mealText } from './agents/validation.js';
import { runDiet } from './agents/diet.js';
import { interpret } from './agents/helper.js';
import { buildSchedule, todayStatus, fmt12, today, defaultSlots, slotLabel } from './schedule.js';
import * as native from './native.js';
import * as scanner from './scanner.js';
import { retrieveForMedicine, checkInteractionInEvidence, detectConflicts, validateCitation, toCitations } from './agents/retrieval.js';
import { rxScreen, rxAfter, rxActions, setPendingRxPhoto, setRxHelpers } from './rx/view.js';
import { getApiBase, setApiBase, checkHealth, askAgent, approveReminderProposal, rejectReminderProposal, fetchMedicineEvidence } from './agents/agent-client.js';
import * as authClient from './auth-client.js';
import { fetchNearbyPharmacies, searchLocation, getCurrentPosition } from './pharmacies.js';
import { esc, icon, toast, sheet, closeSheet } from './ui.js';

const app = document.getElementById('app');
const nav = document.getElementById('nav');
const ONBOARD = ['login', 'mode', 'setup'];
let draft = { mode: 'senior', conditions: [], language: 'en', diet: 'veg' };
let authTab = 'signin';
let authBusy = false;
let authErr = '';
let chat = [];
let agentHealth = null;
let agentPendingImg = null;
let agentBusy = false;
let stopCamera = null;
let scanResult = null;
let pharmState = { loading: false, error: '', coords: null, placeLabel: '', radius: 3000, results: null, searchMatches: [], fallbackMapsUrl: '', source: '' };
let locked = !!(state.profile && state.settings.lockOnOpen && state.settings.biometric);
let hiddenAt = Date.now();

const route = () => (location.hash.replace('#', '') || 'home').split('?')[0];
const go = (r) => { if (location.hash === `#${r}`) render(); else location.hash = r; };
const lang = () => (state.profile?.language === 'hi' ? 'hi-IN' : 'en-IN');
const validation = () => runValidation(state.profile, state.meds);
const doseUnit = (medId) => (getMedicine(medId)?.doseUnit === 'mcg' ? 'mcg' : 'mg');

setRxHelpers({
  go,
  render,
  syncReminders: () => syncReminders(),
  afterSave: (addedIds) => {
    const fresh = validation().conflicts.find((c) => addedIds.includes(c.a) || addedIds.includes(c.b));
    if (fresh) conflictSheet(fresh);
    else { toast(`${addedIds.length} medicine(s) saved to Vault`); go('vault'); }
  },
});

// ------------------------------------------------------------------ render
function render() {
  if (stopCamera && route() !== 'scan') { stopCamera(); stopCamera = null; }
  document.documentElement.dataset.theme = state.settings.theme;
  document.documentElement.dataset.mode = state.profile?.mode || draft.mode;
  let r = route();
  document.querySelector('.shell')?.classList.toggle('wide', r === 'rx');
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
  if (!state.profile && !ONBOARD.includes(r)) { r = 'login'; history.replaceState(null, '', '#login'); }
  const screens = { login, mode, setup, home, vault, add, scan, rx: rxScreen, pharmacies, voice, interactions, diet, helper, profile: profileView, summary };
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

// ------------------------------------------------------------------ onboarding & auth
function login() {
  const auth = authClient.getAuth();
  if (auth?.user && !state.profile && auth.user.role === 'caregiver' && !(auth.linkedPatients?.length)) {
    return `
    <img class="logo" src="icons/icon.svg" alt="" />
    <h1 class="center brand">Link to your parent</h1>
    <p class="center muted">Signed in as <b>${esc(auth.user.name)}</b> (Caregiver). Enter the Caregiver Link Code from your parent's Profile screen.</p>
    ${authErr ? `<div class="card" style="background:var(--bad-soft);border-color:transparent;margin-top:12px">${esc(authErr)}</div>` : ''}
    <div class="card" style="margin-top:16px">
      <label for="cg-link-code">Patient Link Code</label>
      <input id="cg-link-code" placeholder="e.g. MP-7K9Q2W" style="text-transform:uppercase" />
      <label for="cg-link-rel">Your relation (optional)</label>
      <input id="cg-link-rel" placeholder="e.g. Son / Daughter" />
      <button class="btn block" style="margin-top:16px" data-action="auth-link-initial" ${authBusy ? 'disabled' : ''}>${authBusy ? 'Linking...' : 'Link & load passbook'}</button>
    </div>
    <button class="btn ghost block" style="margin-top:10px" data-action="offline-local">Or set up a new profile on this device</button>
    <button class="btn quiet block" style="margin-top:10px" data-action="auth-logout">Sign out</button>`;
  }

  return `
  <img class="logo" src="icons/icon.svg" alt="" />
  <h1 class="center brand" style="font-size:2.2em">MedPay</h1>
  <p class="center muted">Your Family's Health Passbook</p>
  <div class="auth-tabs" style="margin-top:18px">
    <button class="chip ${authTab === 'signin' ? 'on' : ''}" data-action="auth-tab" data-tab="signin">Sign in</button>
    <button class="chip ${authTab === 'signup' ? 'on' : ''}" data-action="auth-tab" data-tab="signup">Create account</button>
  </div>
  ${authErr ? `<div class="card" style="background:var(--bad-soft);border-color:transparent;margin-top:12px;color:var(--bad)">${esc(authErr)}</div>` : ''}
  ${authTab === 'signin' ? `
  <div class="card" style="margin-top:14px">
    <label for="auth-phone">Phone number</label>
    <div class="row"><span class="pill grey" style="padding:12px">+91</span><input id="auth-phone" inputmode="numeric" maxlength="15" placeholder="98765 43210" /></div>
    <label for="auth-pass">Password</label>
    <input id="auth-pass" type="password" placeholder="Enter your password" />
  </div>
  <button class="btn block" style="margin-top:16px" data-action="auth-login" ${authBusy ? 'disabled' : ''}>${authBusy ? 'Signing in...' : 'Sign in & sync'}</button>
  ` : `
  <div class="card" style="margin-top:14px">
    <label>I am signing up as</label>
    <div class="chips">
      <button type="button" class="chip ${draft.mode === 'senior' ? 'on' : ''}" data-action="pick-mode" data-mode="senior">Senior / Patient</button>
      <button type="button" class="chip ${draft.mode === 'caregiver' ? 'on' : ''}" data-action="pick-mode" data-mode="caregiver">Caregiver / Family</button>
    </div>
    <label for="reg-name">Full name</label>
    <input id="reg-name" placeholder="${draft.mode === 'caregiver' ? 'Amit Sharma' : 'Ramesh Sharma'}" />
    <label for="reg-phone">Phone number</label>
    <div class="row"><span class="pill grey" style="padding:12px">+91</span><input id="reg-phone" inputmode="numeric" maxlength="15" placeholder="98765 43210" /></div>
    <label for="reg-pass">Password (6+ characters)</label>
    <input id="reg-pass" type="password" placeholder="Choose a password" />
    ${draft.mode === 'caregiver' ? `<label for="reg-link">Senior's Link Code (optional — can link later)</label><input id="reg-link" placeholder="e.g. MP-7K9Q2W" style="text-transform:uppercase" />` : ''}
  </div>
  <button class="btn block" style="margin-top:16px" data-action="auth-register" ${authBusy ? 'disabled' : ''}>${authBusy ? 'Creating account...' : 'Create account & continue'}</button>
  `}
  <button class="btn ghost block" style="margin-top:10px" data-action="demo">Try the demo (Ramesh, 72)</button>
  <button class="btn quiet block" style="margin-top:10px" data-action="offline-local">Continue offline without account</button>
  <p class="disclaimer">MedPay helps you remember and understand medicines. It does not replace your doctor or pharmacist.</p>`;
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
    <div class="row"><div class="avatar">${esc(initials(p.name))}</div><div><b>${esc(p.name.split(' ')[0])}, ${esc(p.age)}</b><br>${state.settings.biometric ? `<span class="pill good">${icon('shield', 12)} Biometric Active</span>` : '<span class="pill grey">Biometric off</span>'}${authClient.getAuth()?.token ? ` <span class="pill ${syncStatus === 'synced' ? 'info' : 'warn'}">${icon('cloud', 11)} ${esc(syncStatus)}</span>` : ''}</div></div>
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
    <button data-action="goto" data-route="pharmacies"><span class="q">${icon('map', 28)}</span>Pharmacies</button>
  </div>
  ${due ? `
  <div class="card accent" style="margin-top:18px">
    <span class="pill ${due.status === 'missed' ? 'bad' : 'info'}">${due.status === 'missed' ? 'MISSED' : due.status === 'upcoming' ? 'NEXT' : 'DUE NOW'} • ${fmt12(due.time)}</span>
    <h2 style="margin:10px 0 2px;font-size:1.4em">${esc(due.name)}</h2>
    <p class="muted">Take ${esc(mealText(due.meal))}${due.slot ? ` (${slotLabel(due.slot).toLowerCase()})` : ''} with water</p>
    <div class="btn-row" style="margin-top:12px"><button class="btn" data-action="take" data-key="${due.key}">Mark Taken</button><button class="btn ghost" data-action="snooze" data-key="${due.key}">Snooze 15m</button></div>
  </div>` : `<div class="card" style="margin-top:18px"><h3>No medicines yet</h3><p class="muted">Scan a strip, review a prescription, or type your first medicine.</p><div class="btn-row"><a class="btn" href="#rx">${icon('doc')} Review Rx</a><a class="btn ghost" href="#add">${icon('plus')} Add</a></div></div>`}
  ${sug ? `
  <div class="card soft" style="margin-top:16px">
    <div class="row">${icon('ai', 24)}<h3 style="margin:0">AI Suggestion</h3></div>
    <p><b>Action:</b> ${esc(sug.action)}</p>
    <div class="why"><b>Why:</b> ${esc(sug.why)}</div>
    <div class="btn-row" style="margin-top:12px"><button class="btn" data-action="approve-sug" data-id="${esc(sug.id)}">Approve</button><button class="btn ghost" data-action="dismiss-sug" data-id="${esc(sug.id)}">Keep Original</button></div>
  </div>` : ''}
  <div class="row between" style="margin-top:20px">
    <h2 style="margin:0">Health Passbook · Today</h2>
    <button class="btn sm quiet" data-action="sos" style="color:var(--bad)">${icon('sos', 16)} SOS</button>
  </div>
  <div class="list" style="margin-top:10px">${st.length ? st.map((d) => `<div class="item"><span class="grow">${fmt12(d.time)} • ${esc(d.name)}</span>${statusPill[d.status]}</div>`).join('') : '<div class="item muted">Your daily doses will appear here.</div>'}</div>`;
}

const initials = (n = '') => n.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

function alertList() {
  const out = [];
  todayStatus(state).filter((d) => d.status === 'missed').forEach((d) => out.push({ t: 'bad', text: `Missed ${d.name} at ${fmt12(d.time)}` }));
  state.meds.filter((m) => m.stock !== undefined && m.stock / (m.times || 1) <= 5).forEach((m) => out.push({ t: 'warn', text: `Refill soon: ${m.name} - ${m.stock} pills left` }));
  const v = validation();
  if (v.conflicts.length) out.push({ t: 'warn', text: `${v.conflicts.length} medicine conflict(s) to review` });
  (state.reports || []).filter((r) => (r.type === 'escalation' || r.type === 'rx-escalation') && r.date === today()).forEach((r) => out.push({ t: 'bad', text: r.text }));
  return out;
}

// ------------------------------------------------------------------ vault
function vaultStatusBadges(e) {
  const badges = [];
  if (e.verified === false) badges.push(`<span class="pill warn">${e.rxStatus === 'escalated' ? 'Escalated to doctor' : 'Unconfirmed — no reminders'}</span>`);
  else badges.push('<span class="pill good">Verified</span>');
  if (e.source === 'prescription' || e.rx) {
    const rxLabel = e.rxStatus === 'verified' ? `Rx confirmed (${e.rx?.confirmedWith || 'user'})`
      : e.rxStatus === 'verified-no-reminders' ? 'Rx confirmed (no daily schedule)'
        : e.rxStatus === 'escalated' ? 'Rx awaiting doctor/pharmacist' : 'Rx unconfirmed';
    badges.push(`<span class="pill info">${esc(rxLabel)}</span>`);
  }
  const ev = state.evidenceCache?.[e.id];
  if (ev === 'ok') badges.push('<span class="pill good">Official label checked</span>');
  else if (ev === 'partial') badges.push('<span class="pill info">MedlinePlus checked</span>');
  else badges.push('<span class="pill grey">Table check only</span>');
  return badges.join(' ');
}

function vault() {
  const v = validation();
  return `
  ${header('Medicine Vault')}
  <p class="muted">Each medicine is checked against MedPay’s built-in reference table (a manual summary of official labels). Tap a medicine to see live official sources. The score is not a diagnosis.</p>
  <div class="btn-row" style="margin:12px 0"><a class="btn" href="#add">${icon('plus')} Add</a><a class="btn ghost" href="#rx">${icon('doc')} Review Rx</a><button class="btn quiet" data-action="recheck">Safety check</button></div>
  <div id="agent-steps"></div>
  <div class="stack">${v.results.map((r) => {
    const e = state.meds.find((m) => m.id === r.entryId);
    const sched = buildSchedule([e], state.profile).map((d) => fmt12(d.time)).join(', ');
    return `<button class="card row" style="width:100%;text-align:left;cursor:pointer" data-action="med-detail" data-id="${e.id}">
      <span class="score ${r.band.key}">${r.score === null ? '?' : r.score + '%'}</span>
      <span class="grow"><b>${esc(e.name)} ${esc(e.strengthText || (e.strength ? `${e.strength}${doseUnit(e.medId)}` : ''))}</b>${e.brand ? ` <span class="muted small">(${esc(e.brand)})</span>` : ''}<br>
      <span class="small muted">${e.verified === false ? '<b style="color:var(--warn)">Dose &amp; timing not confirmed - no reminders</b>' : esc(sched || 'As prescribed (no daily reminder)')} · ${esc(mealText(e.meal))} · ${e.stock ?? '-'} left</span><br>
      <div class="chips" style="margin-top:6px"><span class="pill ${r.band.key === 'unknown' ? 'grey' : r.band.key}">${esc(r.band.label)}</span> ${vaultStatusBadges(e)}</div></span>
    </button>`;
  }).join('') || '<p class="muted">No medicines yet.</p>'}</div>`;
}

function medDetail(id) {
  const e = state.meds.find((m) => m.id === id);
  const med = getMedicine(e.medId);
  const r = validation().results.find((x) => x.entryId === id);
  sheet(`
    <div class="row"><span class="score ${r.band.key}">${r.score === null ? '?' : r.score + '%'}</span><div><h2 style="margin:0">${esc(e.name)} ${esc(e.strengthText || (e.strength ? `${e.strength}${doseUnit(e.medId)}` : ''))}</h2><span class="muted small">${esc(med?.class || '')}</span></div></div>
    <div class="chips" style="margin-top:8px">${vaultStatusBadges(e)}</div>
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
  const name = med ? med.generic.split(' (')[0] : e.name;
  (async () => {
    let res = await fetchMedicineEvidence(name, { base: getApiBase() });
    if (!res) res = await retrieveForMedicine(name, { fetchImpl: native.httpFetch() });
    if (res?.status) {
      update((s) => { (s.evidenceCache ||= {})[id] = res.status; }, { push: false });
    }
    const box = document.getElementById('live-evidence');
    if (box) box.innerHTML = evidenceHTML(res, 4);
  })();
}

// Renders retrieved evidence: source, document title, real URL, passage, timestamp, verification flag.
// Every citation is re-checked against what was actually retrieved before it is shown.
function evidenceHTML(res, max = 4) {
  if (!res) return '';
  const attempts = (res.attempts || []).map((a) => `${a.source}: ${a.outcome}${a.httpStatus ? ` (HTTP ${a.httpStatus})` : ''}`).join(' · ');
  const dmBlocked = !native.isNative() && (res.attempts || []).some((a) => a.source === 'dailymed' && a.outcome === 'unavailable') && navigator.onLine;
  const blockedNote = dmBlocked ? '<div class="small muted" style="margin-top:4px">DailyMed blocks direct browser CORS requests; connect to the MedPay server or use the Android app to view full DailyMed label sections.</div>' : '';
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
  <div class="btn-row"><a class="btn ghost" href="#scan">${icon('camera')} Scan</a><a class="btn ghost" href="#rx">${icon('doc')} Review Rx</a><a class="btn ghost" href="#voice">${icon('mic')} Speak</a></div>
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
  <button class="btn quiet block" style="margin-top:10px" data-action="goto" data-route="rx">${icon('doc')} Full Prescription Review (side-by-side verification)</button>
  <p class="small muted center">Text is read on your phone - the photo is not uploaded anywhere. Works best in good light with the name in focus.</p>`;
}

const unitOf = (med) => (med.doseUnit === 'mcg' ? 'mcg' : 'mg');

function sourceToDataUrl(source) {
  const w = source.videoWidth || source.naturalWidth || source.width;
  const h = source.videoHeight || source.naturalHeight || source.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(source, 0, 0, w, h);
  return c.toDataURL('image/png');
}

function scanSheet() {
  const { matches, text } = scanResult;
  const ocrBox = `<details style="margin-top:12px"><summary class="small muted">Text the scanner read</summary><pre class="small" style="white-space:pre-wrap;background:var(--surface-2);padding:10px;border-radius:10px;max-height:160px;overflow:auto">${esc(text.trim() || '(no text found)')}</pre></details>`;
  const picker = (sel) => `<label for="scan-fix">${sel ? 'Not right? Choose the medicine' : 'Choose the medicine yourself'}</label>
    <select id="scan-fix">${MEDICINES.map((m) => `<option value="${m.id}" ${m.id === sel ? 'selected' : ''}>${esc(m.generic)} (${esc(m.brands[0])})</option>`).join('')}</select>`;

  if (!matches.length) {
    sheet(`<span class="pill warn">No medicine name recognised</span>
      <h2>Could not read the label</h2>
      <p class="muted">Hold the strip flat, in good light, with the brand name and strength inside the frame - or open the side-by-side Prescription Review.</p>
      ${picker('')}
      <div class="stack" style="margin-top:16px">
        <button class="btn block" data-action="scan-to-rx">${icon('doc')} Review as prescription photo</button>
        <button class="btn ghost block" data-action="close-sheet">Try again</button>
        <button class="btn quiet block" data-action="scan-add">Add selected medicine</button>
      </div>${ocrBox}`);
    return;
  }

  if (matches.length > 1) {
    sheet(`<span class="pill info">Prescription detected • ${matches.length} medicines</span>
      <h2>Review prescription side-by-side</h2>
      <p class="muted">This photo appears to list several medicines. Open Prescription Review to check each name, strength, dosage and frequency against the original photo before setting reminders.</p>
      <div class="stack">${matches.map((m) => {
        const med = getMedicine(m.medId);
        return `<div class="card row" style="margin:0"><span class="grow"><b>${esc(med.generic)}${m.strength != null ? ` ${m.strength}${unitOf(med)}` : ''}</b> <span class="pill ${m.confidence >= 80 ? 'good' : 'warn'}">${m.confidence}%</span><br>
          <span class="small muted">Read as "${esc(m.found)}"${m.strengthFound ? '' : ' · strength not read'}</span></span></div>`;
      }).join('')}</div>
      <div class="stack" style="margin-top:16px">
        <button class="btn block" data-action="scan-to-rx">${icon('doc')} Open Prescription Review</button>
        <button class="btn ghost block" data-action="close-sheet">Cancel</button>
      </div>${ocrBox}`);
    return;
  }

  const guess = matches[0];
  const med = getMedicine(guess.medId);
  const inList = state.meds.find((m) => m.medId === med.id);
  const strengthLabel = guess.strength != null ? `${guess.strength}${unitOf(med)}` : 'strength not read';
  sheet(`
    <span class="pill ${guess.confidence >= 80 ? 'info' : 'warn'}">Label Match • ${guess.confidence}% Confidence</span>
    <h2 style="font-size:1.5em">${esc(med.generic)} ${esc(strengthLabel)}</h2>
    <p class="small muted" style="margin-top:-6px">Read "${esc(guess.found)}" (${guess.kind === 'brand' ? 'brand name' : 'salt name'})${guess.strengthFound ? '' : ' · strength not printed clearly - please check'}</p>
    <div class="chips"><span class="pill info">${esc(mealText(med.meal))}</span>${med.precautions.avoid[0] ? `<span class="pill warn">Avoid: ${esc(med.precautions.avoid[0].split(' (')[0])}</span>` : ''}</div>
    ${picker(med.id)}
    <div class="stack" style="margin-top:16px">
      ${inList ? `<button class="btn block" data-action="scan-log" data-id="${inList.id}">Log Dose Taken Now</button>` : ''}
      <button class="btn ${inList ? 'ghost' : ''} block" data-action="scan-add">Check & add to schedule</button>
      <button class="btn quiet block" data-action="scan-to-rx">Open Prescription Review</button>
    </div>${ocrBox}`);
}

async function runScan(source, crop) {
  const status = document.getElementById('scan-status');
  const btn = document.getElementById('cap-btn');
  const say = (t) => { if (status) status.textContent = t; };
  try {
    if (btn) btn.disabled = true;
    say('Reading the label...');
    const imageDataUrl = sourceToDataUrl(source);
    const canvas = scanner.prepare(source, crop);
    const { text } = await scanner.readText(canvas, (m) => {
      if (m.status === 'recognizing text') say(`Reading the label... ${Math.round(m.progress * 100)}%`);
      else if (/loading|initializ/.test(m.status)) say('Getting the text reader ready (first time only)...');
    });
    scanResult = { text, matches: scanner.matchText(text), imageDataUrl };
    say(scanResult.matches.length ? '' : 'No medicine name found - try again');
    scanSheet();
  } catch (e) {
    say(e.message || 'Scan failed - try again');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ------------------------------------------------------------------ nearby pharmacies
function pharmacies() {
  const r = pharmState.results;
  return `
  ${header('Nearby Pharmacies')}
  <p class="muted small">Find pharmacies around you using OpenStreetMap (no tracking, no API key required).</p>
  <div class="card stack" style="margin-top:10px">
    <button class="btn block" data-action="pharm-gps" ${pharmState.loading ? 'disabled' : ''}>${icon('map')} ${pharmState.loading ? 'Finding nearby pharmacies...' : 'Use my current location (GPS)'}</button>
    <div class="row">
      <input id="pharm-q" placeholder="Or enter area / city / PIN code" value="${esc(pharmState.placeLabel)}" />
      <select id="pharm-radius" style="max-width:115px">
        ${[1000, 3000, 5000].map((m) => `<option value="${m}" ${pharmState.radius === m ? 'selected' : ''}>${m / 1000} km</option>`).join('')}
      </select>
    </div>
    <button class="btn ghost block" data-action="pharm-search" ${pharmState.loading ? 'disabled' : ''}>Search area</button>
  </div>
  ${pharmState.searchMatches?.length ? `<div class="card" style="margin-top:12px"><div class="small muted" style="margin-bottom:6px">Select location:</div><div class="stack">${pharmState.searchMatches.map((m, i) => `<button class="btn quiet sm block" style="justify-content:flex-start;text-align:left;height:auto;padding:8px 12px" data-action="pharm-pick" data-i="${i}">${esc(m.displayName)}</button>`).join('')}</div></div>` : ''}
  ${pharmState.error ? `<div class="card" style="background:var(--warn-soft);border-color:transparent;margin-top:12px"><b>${esc(pharmState.error)}</b>${pharmState.fallbackMapsUrl ? `<div style="margin-top:8px"><a class="btn sm" href="${esc(pharmState.fallbackMapsUrl)}" target="_blank" rel="noopener">Search on Google Maps</a></div>` : ''}</div>` : ''}
  ${r ? `
    <div class="row between" style="margin-top:16px">
      <h2 style="margin:0">${r.length} pharmac${r.length === 1 ? 'y' : 'ies'} found</h2>
      <span class="small muted">${esc(pharmState.source)}</span>
    </div>
    <div class="stack" style="margin-top:10px">
      ${r.map((p) => `
      <div class="card pharm-card">
        <div class="row between">
          <b>${esc(p.name)}</b>
          <div class="row" style="gap:6px">
            ${p.open24x7 ? '<span class="pill good">24/7</span>' : ''}
            <span class="pill info">${p.distanceMeters < 1000 ? `${p.distanceMeters} m` : `${p.distanceKm} km`}</span>
          </div>
        </div>
        ${p.address ? `<div class="small muted" style="margin-top:4px">${esc(p.address)}</div>` : ''}
        ${p.openingHours ? `<div class="small muted" style="margin-top:2px">Hours: ${esc(p.openingHours)}</div>` : ''}
        <div class="btn-row" style="margin-top:10px">
          <a class="btn sm" href="${esc(p.directionsUrl)}" target="_blank" rel="noopener">${icon('map', 15)} Directions</a>
          ${p.phone ? `<a class="btn sm ghost" href="tel:${esc(p.phone.replace(/\s+/g, ''))}">${icon('phone', 15)} Call</a>` : ''}
        </div>
      </div>`).join('') || `<div class="card"><p class="muted">No pharmacies listed in OpenStreetMap within ${pharmState.radius / 1000} km here.</p>${pharmState.fallbackMapsUrl ? `<a class="btn sm" href="${esc(pharmState.fallbackMapsUrl)}" target="_blank" rel="noopener">Open in Google Maps</a>` : ''}</div>`}
    </div>` : ''}`;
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

// ------------------------------------------------------------------ AI helper (Gemini + offline fallback)
function geminiBubble(res, i) {
  const a = res.answer || {};
  const evList = res.evidence || [];
  const pr = res.proposal;
  return `<div class="bubble ai agent-card">
    <div class="row between" style="margin-bottom:6px"><span class="pill info">${icon('ai', 13)} ${esc(res.model || 'Gemini AI')}</span><span class="pill warn">Needs doctor/pharmacist check</span></div>
    <div>${esc(a.summary || '')}</div>
    ${a.ai_explanation ? `<div class="why"><b>Plain explanation:</b> ${esc(a.ai_explanation)}</div>` : ''}

    ${a.supported_facts?.length ? `<div style="margin-top:10px"><b class="small">Facts from official sources:</b>${a.supported_facts.map((f) => `<div class="issue"><span class="b ok"></span><span>${esc(f.text)} ${f.evidence_ids.map((id) => `<span class="pill info" style="font-size:.7em">${esc(id)}</span>`).join(' ')}</span></div>`).join('')}</div>` : ''}

    ${a.warnings?.length ? `<div class="stack" style="margin-top:10px">${a.warnings.map((w) => `
      <div class="warn-card ${w.status === 'verified' ? 'verified' : 'unverified'}">
        <div class="row between" style="margin-bottom:4px">
          <span class="pill ${w.level === 'urgent' ? 'bad' : 'warn'}">${esc(w.level || 'caution')}</span>
          <span class="pill ${w.status === 'verified' ? 'good' : 'grey'}">${w.status === 'verified' ? 'Verified in official label' : 'Unverified'}</span>
        </div>
        <div class="small">${esc(w.text)} ${w.evidence_ids?.map((id) => `<span class="pill info" style="font-size:.7em">${esc(id)}</span>`).join(' ') || ''}</div>
      </div>`).join('')}</div>` : ''}

    ${a.unverified?.length ? `<div class="card" style="margin-top:10px;padding:10px;background:var(--surface-2)"><b class="small">Could not verify from retrieved sources:</b><ul class="small" style="margin:4px 0 0;padding-left:18px">${a.unverified.map((u) => `<li>${esc(u)}</li>`).join('')}</ul></div>` : ''}
    ${a.needs_confirmation?.length ? `<div class="card" style="margin-top:8px;padding:10px;background:var(--warn-soft);border-color:transparent"><b class="small">Ask your doctor / pharmacist:</b><ul class="small" style="margin:4px 0 0;padding-left:18px">${a.needs_confirmation.map((u) => `<li>${esc(u)}</li>`).join('')}</ul></div>` : ''}
    ${a.missing_details?.length ? `<div class="card" style="margin-top:8px;padding:10px"><b class="small">Missing details (not scheduled):</b><ul class="small" style="margin:4px 0 0;padding-left:18px">${a.missing_details.map((u) => `<li>${esc(u)}</li>`).join('')}</ul></div>` : ''}

    ${pr ? `
      <div class="card soft" style="margin-top:12px;padding:12px">
        <b>Proposed Daily Schedule</b>
        ${pr.schedule?.length ? `<div class="stack" style="margin-top:6px">${pr.schedule.map((s) => `<div class="small"><b>${esc(fmt12(s.time))}</b> · ${esc(s.name)}${s.strength ? ` ${esc(s.strength)}` : ''} (${esc(s.food || 'any')})</div>`).join('')}</div>` : '<p class="small muted">No complete medicine details could be scheduled yet.</p>'}
        ${pr.excluded?.length ? `<div class="small" style="color:var(--warn);margin-top:8px"><b>Not scheduled:</b> ${pr.excluded.map((x) => `${esc(x.name)} (${esc(x.reason)})`).join('; ')}</div>` : ''}
        ${pr.schedule?.length && res.proposalState === 'pending' ? `<div class="btn-row" style="margin-top:10px"><button class="btn sm" data-action="ai-proposal-approve" data-i="${i}">Approve &amp; set reminders</button><button class="btn sm ghost" data-action="ai-proposal-reject" data-i="${i}">Reject</button></div>` : ''}
        ${res.proposalState === 'approved' ? '<div class="small" style="color:var(--good);margin-top:8px">✓ Approved and saved to your Medicine Vault &amp; reminders.</div>' : ''}
        ${res.proposalState === 'rejected' ? '<div class="small muted" style="margin-top:8px">Schedule rejected — nothing changed.</div>' : ''}
      </div>` : ''}

    ${evList.length ? `<details style="margin-top:10px"><summary class="small"><b>Official evidence retrieved (${evList.length})</b></summary><div class="stack" style="margin-top:8px">${evList.map((e) => `
      <div class="ev-card">
        <div><span class="pill info">${esc(e.id)}</span> <b>${esc(e.sourceName)}</b> · <span class="muted small">${esc(e.section)}</span></div>
        <div class="small" style="margin-top:4px"><b>${esc(e.title)}</b></div>
        <div class="why small">"${esc(e.passage)}"</div>
        <div class="small muted" style="margin-top:4px"><a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.url)}</a></div>
      </div>`).join('')}</div></details>` : ''}

    ${(res.tool_calls?.length || a.grounding_notes?.length) ? `<details style="margin-top:6px"><summary class="small muted">Tools &amp; safety checks (${res.tool_calls?.length || 0})</summary><div class="steps">${(res.tool_calls || []).map((t) => `<div><code>${esc(t.name)}</code> → ${esc(t.status)}</div>`).join('')}${(a.grounding_notes || []).map((g) => `<div style="color:var(--warn)">${esc(g)}</div>`).join('')}</div></details>` : ''}
  </div>`;
}

function aiBubble(res, i) {
  if (res.loading) return '<div class="bubble ai muted">Checking official medical sources...</div>';
  if (res.gemini) return geminiBubble(res, i);
  return `<div class="bubble ai">${res.fallbackNote ? `<div class="small muted" style="margin-bottom:6px">${esc(res.fallbackNote)}</div>` : ''}${esc(res.reply)}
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
  const badge = agentHealth?.gemini
    ? `<span class="pill good">${icon('ai', 13)} Gemini AI connected</span>`
    : `<span class="pill grey">Offline rule-based mode</span>`;
  return `
  <div class="row between" style="margin-bottom:6px"><div class="row"><a class="icon-btn" href="#home" aria-label="Back">${icon('back')}</a><h1 style="margin:0;font-size:1.35em">AI Helper</h1></div>${badge}</div>
  <p class="muted small">Ask about your medicines, interactions, diet or schedule. Answers are grounded in DailyMed, MedlinePlus, CDSCO &amp; ICMR-NIN/WHO.</p>
  <div class="chips" style="margin:10px 0">${prompts.map((p) => `<button class="chip" data-action="ai-prompt" data-text="${esc(p)}">${esc(p)}</button>`).join('')}</div>
  <div class="chat" id="ai-chat">${chat.map((m, i) => (m.me ? `<div class="bubble me">${esc(m.text)}${m.hasPhoto ? '<div class="small muted" style="margin-top:4px">[Prescription photo attached]</div>' : ''}</div>` : aiBubble(m, i))).join('')}</div>
  ${agentPendingImg ? `<div class="card row between" style="margin-top:10px;padding:8px 12px"><span class="small">Prescription photo ready to send</span><button class="btn sm quiet" data-action="ai-clear-photo">Remove</button></div>` : ''}
  <div class="row" style="margin-top:14px">
    <label class="icon-btn" title="Attach prescription photo" style="margin:0;cursor:pointer">${icon('camera')}<input id="ai-file" type="file" accept="image/*" class="hidden" /></label>
    <input id="ai-text" placeholder="Ask MedPay..." ${agentBusy ? 'disabled' : ''} />
    <button class="btn sm" data-action="ai-send" ${agentBusy ? 'disabled' : ''}>Send</button>
    <button class="icon-btn" data-action="ai-mic" aria-label="Speak">${icon('mic')}</button>
  </div>`;
}

async function askHelper(text) {
  const img = agentPendingImg;
  const q = String(text || '').trim();
  if (!q && !img) return;
  let fallbackReason = '';
  agentPendingImg = null;
  chat.push({ me: true, text: q || 'Please read this prescription photo.', hasPhoto: !!img });

  if (!agentHealth) agentHealth = await checkHealth({ base: getApiBase() });

  if (agentHealth?.gemini) {
    agentBusy = true;
    const history = chat.slice(0, -1).filter((m) => m.me || m.gemini).slice(-6).map((m) => ({ role: m.me ? 'user' : 'model', text: m.me ? m.text : (m.answer?.summary || '') }));
    const placeholder = { loading: true };
    chat.push(placeholder);
    render();
    const res = await askAgent({
      message: q || 'Transcribe this prescription photo carefully.',
      history,
      profile: state.profile,
      medicines: state.meds,
      image: img,
      sessionId: activePatientId() || 'local',
    }, { base: getApiBase() });
    agentBusy = false;
    const idx = chat.indexOf(placeholder);
    if (res.status === 'ok') {
      chat[idx] = { gemini: true, ...res, proposalState: 'pending' };
      if (res.answer?.warnings?.length) {
        update((s) => {
          s.agentWarnings = [...(s.agentWarnings || []), ...res.answer.warnings.map((w) => ({ ...w, at: new Date().toISOString(), question: q }))].slice(-20);
        });
      }
      render();
      setTimeout(() => document.getElementById('ai-chat')?.lastElementChild?.scrollIntoView({ behavior: 'smooth' }), 50);
      return;
    }
    chat.splice(idx, 1);
    if (img) {
      chat.push({ reply: `${res.message || 'AI server is unavailable.'} Use Prescription Review (#rx) to scan photos offline on your device.`, action: { type: 'goto', route: 'rx' } });
      render();
      return;
    }
    fallbackReason = `AI server unavailable (${res.message || res.code}) — using offline rule engine:`;
  } else if (img) {
    chat.push({ reply: 'Gemini server is offline. Opening Prescription Review to read the photo on your device.', action: { type: 'goto', route: 'rx' } });
    setPendingRxPhoto(img);
    render();
    return;
  }

  const res = interpret(q, state);
  if (fallbackReason) res.fallbackNote = fallbackReason;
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
  const auth = authClient.getAuth();
  const sw = (on, act) => `<button class="switch ${on ? 'on' : ''}" data-action="${act}" role="switch" aria-checked="${on}"></button>`;
  return `
  <div class="row"><div class="avatar" style="width:64px;height:64px;font-size:1.4em">${esc(initials(p.name))}</div><div><h1 style="margin:0">${esc(p.name)}</h1><span class="muted">${esc(p.age)} yrs · ${esc(p.conditions.map((c) => CONDITIONS.find((x) => x.id === c)?.label).join(', '))}</span></div></div>

  <div class="card" style="margin-top:16px">
    <div class="row between">
      <b>Account &amp; Database Sync</b>
      <span class="pill ${auth?.token ? (syncStatus === 'synced' ? 'good' : 'warn') : 'grey'}">${auth?.token ? esc(syncStatus) : 'Local only'}</span>
    </div>
    ${auth?.user ? `
      <p class="small muted" style="margin:6px 0">${esc(auth.user.name)} (${esc(auth.user.role)}) · +91 ${esc(auth.user.phone)}</p>
      ${auth.user.linkCode ? `<div class="why row between"><span>Caregiver Link Code: <b style="letter-spacing:1px">${esc(auth.user.linkCode)}</b></span><button class="btn sm quiet" data-action="copy-link-code" data-code="${esc(auth.user.linkCode)}">Copy</button></div>` : ''}
      ${auth.user.role === 'caregiver' ? `
        <div class="row" style="margin-top:10px"><input id="link-code-inp" placeholder="Enter senior's MP-... code" style="text-transform:uppercase" /><button class="btn sm" data-action="link-patient-code">Link</button></div>
      ` : ''}
      <div class="btn-row" style="margin-top:10px"><button class="btn sm ghost" data-action="sync-now">Sync now</button><button class="btn sm quiet" data-action="auth-logout">Sign out</button></div>
    ` : `
      <p class="small muted" style="margin:6px 0">Data is saved on this device. Sign in to sync with SQLite database and link your caregiver.</p>
      <button class="btn sm" data-action="go-login">Sign in / Create account</button>
    `}
  </div>

  <div class="card" style="margin-top:14px">
    <div class="row between"><span>Dark theme</span>${sw(state.settings.theme === 'dark', 'theme')}</div>
    <div class="row between" style="margin-top:14px"><span>Senior Mode (large text, voice)</span>${sw(p.mode === 'senior', 'toggle-senior')}</div>
    <div class="row between" style="margin-top:14px"><span>Reminder notifications</span><button class="btn sm ghost" data-action="notif">${'Notification' in window && Notification.permission === 'granted' ? 'Test' : 'Enable'}</button></div>
    <div class="row between" style="margin-top:14px"><span>Biometric caregiver lock<br><span class="small muted">Needed to remove medicines, edit the profile or change safety rules</span></span><button class="btn sm ghost" data-action="bio">${state.settings.biometric ? 'Active ✓' : 'Enable'}</button></div>
    <div class="row between" style="margin-top:14px"><span>Lock app when opened<br><span class="small muted">Ask for fingerprint / PIN every time MedPay opens</span></span>${sw(!!state.settings.lockOnOpen, 'toggle-lock')}</div>
    <div class="row between" style="margin-top:14px"><span>Offline mode<br><span class="small muted">${native.isNative() ? 'Built in - the app runs fully from the phone' : 'Schedule, precautions and diet work without internet'}</span></span><span class="pill ${navigator.onLine ? 'good' : 'warn'}">${navigator.onLine ? 'Online' : 'Offline now'}</span></div>
  </div>

  <h2>Caregiver safety rules ${state.settings.biometric ? icon('shield', 18) : ''}</h2>
  <div class="card">
    <div class="row between"><span><b>Missed-dose escalation</b><br><span class="small muted">Alert ${esc(p.caregiver?.name || 'caregiver')} if a critical BP/heart dose is missed for more than ${state.settings.escalateAfter} min</span></span>${sw(state.settings.escalation, 'toggle-escalation')}</div>
  </div>

  <details class="card" style="margin-top:14px">
    <summary class="small"><b>Backend Server URL</b> (${esc(getApiBase() || 'same origin')})</summary>
    <p class="small muted" style="margin:6px 0">For the Android APK or GitHub Pages, set your hosted MedPay backend URL so Gemini AI and sync work remotely.</p>
    <div class="row"><input id="cfg-api-base" value="${esc(getApiBase())}" placeholder="https://your-medpay-server.example.com" /><button class="btn sm" data-action="save-api-base">Save</button></div>
  </details>

  <div class="stack" style="margin-top:16px">
    <a class="btn block" href="#pharmacies">${icon('map')} Find nearby pharmacies</a>
    <a class="btn ghost block" href="#summary">${icon('doc')} Health summary for doctor</a>
    <a class="btn ghost block" href="portal.html" target="_blank">Open caregiver web portal</a>
    <button class="btn quiet block" data-action="edit-profile">Edit health profile</button>
    <button class="btn quiet block" data-action="reset">Reset app</button>
  </div>
  <p class="disclaimer">Offline-first local store with optional SQLite sync. Demo build v0.2.</p>`;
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

async function loadPharmaciesAt(lat, lon, label = '') {
  const rEl = document.getElementById('pharm-radius');
  const radius = rEl ? Number(rEl.value) || 3000 : pharmState.radius;
  pharmState = { ...pharmState, loading: true, error: '', coords: { lat, lon }, placeLabel: label, radius, searchMatches: [] };
  render();
  const res = await fetchNearbyPharmacies({ lat, lon, radius }, { base: getApiBase() });
  pharmState = {
    ...pharmState,
    loading: false,
    results: res.pharmacies || [],
    error: res.status === 'ok' ? '' : (res.message || 'Could not load nearby pharmacies.'),
    fallbackMapsUrl: res.fallbackMapsUrl || `https://www.google.com/maps/search/pharmacy/@${lat},${lon},15z`,
    source: res.source || 'OpenStreetMap',
  };
  render();
}

const actions = {
  ...rxActions,
  'auth-tab': (el) => { authTab = el.dataset.tab; authErr = ''; render(); },
  'auth-login': async () => {
    const phone = document.getElementById('auth-phone')?.value || '';
    const password = document.getElementById('auth-pass')?.value || '';
    authBusy = true; authErr = ''; render();
    try {
      const a = await authClient.login({ phone, password });
      setActivePatientId(a.user.role === 'caregiver' ? (a.linkedPatients?.[0]?.id || null) : a.user.id);
      await hydrateFromServer();
      authBusy = false;
      toast(`Signed in as ${a.user.name}`);
      if (state.profile) go('home');
      else if (a.user.role === 'caregiver' && !a.linkedPatients?.length) render();
      else { draft.mode = a.user.role; draft.name = a.user.name; draft.phone = `+91 ${a.user.phone}`; go('setup'); }
    } catch (e) {
      authBusy = false; authErr = e.message; render();
    }
  },
  'auth-register': async () => {
    const name = document.getElementById('reg-name')?.value || '';
    const phone = document.getElementById('reg-phone')?.value || '';
    const password = document.getElementById('reg-pass')?.value || '';
    const linkCode = document.getElementById('reg-link')?.value || '';
    authBusy = true; authErr = ''; render();
    try {
      const a = await authClient.register({ name, phone, password, role: draft.mode, linkCode });
      setActivePatientId(a.user.role === 'caregiver' ? (a.linkedPatients?.[0]?.id || null) : a.user.id);
      await hydrateFromServer();
      authBusy = false;
      toast('Account created');
      if (state.profile) go('home');
      else if (a.user.role === 'caregiver' && !a.linkedPatients?.length) render();
      else { draft.name = a.user.name; draft.phone = `+91 ${a.user.phone}`; go('setup'); }
    } catch (e) {
      authBusy = false; authErr = e.message; render();
    }
  },
  'auth-link-initial': async () => {
    const linkCode = document.getElementById('cg-link-code')?.value || '';
    const relation = document.getElementById('cg-link-rel')?.value || '';
    authBusy = true; authErr = ''; render();
    try {
      const r = await authClient.linkPatient({ linkCode, relation });
      setActivePatientId(r.patient.id);
      await hydrateFromServer(r.patient.id);
      authBusy = false;
      toast(`Linked to ${r.patient.name}`);
      if (state.profile) go('home');
      else { draft.mode = 'caregiver'; draft.name = r.patient.name; go('setup'); }
    } catch (e) {
      authBusy = false; authErr = e.message; render();
    }
  },
  'auth-logout': async () => { await authClient.logout(); toast('Signed out'); render(); },
  'go-login': () => go('login'),
  'offline-local': () => { authErr = ''; go('mode'); },
  'copy-link-code': async (el) => { await navigator.clipboard?.writeText(el.dataset.code).catch(() => {}); toast(`Link code ${el.dataset.code} copied`); },
  'link-patient-code': async () => {
    const code = document.getElementById('link-code-inp')?.value.trim();
    if (!code) return toast('Enter a link code');
    try {
      const r = await authClient.linkPatient({ linkCode: code });
      setActivePatientId(r.patient.id);
      await hydrateFromServer(r.patient.id);
      toast(`Linked to ${r.patient.name}`);
      render();
    } catch (e) { toast(e.message); }
  },
  'sync-now': async () => {
    const r = await hydrateFromServer();
    toast(r.synced ? 'Synced with server' : `Sync failed: ${r.error || 'offline'}`);
  },
  'save-api-base': () => {
    try {
      const val = document.getElementById('cfg-api-base')?.value || '';
      setApiBase(val);
      agentHealth = null;
      toast(val ? 'Backend server URL saved' : 'Using default same-origin server');
      render();
    } catch (e) { toast(e.message); }
  },
  demo: () => { authClient.clearAuth(); loadDemo(); toast('Demo loaded: Ramesh Sharma, 72'); go('home'); },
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
    }).join('')}</div>
    <button class="btn ghost block" style="margin-top:12px" data-action="goto-pharmacies">${icon('map')} Find nearby pharmacies</button>
    <p class="disclaimer">A refill request notifies your caregiver - nothing is ordered or paid automatically.</p>`);
  },
  'goto-pharmacies': () => { closeSheet(); go('pharmacies'); },
  refill: (el) => { update((st) => { st.reports.push({ type: 'refill', entryId: el.dataset.id, date: today(), at: new Date().toISOString(), text: `Refill requested: ${st.meds.find((m) => m.id === el.dataset.id).name}` }); }); closeSheet(); toast('Refill request sent to caregiver'); },
  'pharm-gps': async () => {
    pharmState = { ...pharmState, loading: true, error: '' }; render();
    try {
      const { lat, lon } = await getCurrentPosition();
      await loadPharmaciesAt(lat, lon, 'Current GPS location');
    } catch (e) {
      pharmState = { ...pharmState, loading: false, error: e.message }; render();
    }
  },
  'pharm-search': async () => {
    const q = document.getElementById('pharm-q')?.value.trim();
    const radius = Number(document.getElementById('pharm-radius')?.value) || 3000;
    if (!q || q.length < 2) return toast('Enter an area, city or PIN code');
    pharmState = { ...pharmState, loading: true, error: '', placeLabel: q, radius, searchMatches: [] }; render();
    const geo = await searchLocation(q, { base: getApiBase() });
    if (geo.status !== 'ok' || !geo.results?.length) {
      pharmState = { ...pharmState, loading: false, error: geo.message || `No location matched "${q}".` }; render(); return;
    }
    if (geo.results.length === 1) await loadPharmaciesAt(geo.results[0].lat, geo.results[0].lon, geo.results[0].displayName);
    else { pharmState = { ...pharmState, loading: false, searchMatches: geo.results }; render(); }
  },
  'pharm-pick': async (el) => {
    const m = pharmState.searchMatches[+el.dataset.i];
    if (m) await loadPharmaciesAt(m.lat, m.lon, m.displayName);
  },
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
      <label for="c-str">Strength</label><select id="c-str">${(med?.strengths || [e.strength]).filter((x) => x !== '' && x != null).map((s) => opt(s, e.strength, `${s} ${doseUnit(e.medId)}`)).join('') || '<option value="">Not listed</option>'}</select>
      <label for="c-times">Times a day (as prescribed)</label><select id="c-times">${[1, 2, 3].map((n) => opt(n, e.times)).join('')}</select>
      <label for="c-meal">How the doctor said to take it</label><select id="c-meal">${['after', 'before', 'with', 'empty', 'any'].map((m) => opt(m, e.meal, mealText(m))).join('')}</select>
      <button class="btn block" style="margin-top:16px" data-action="confirm-med-save" data-id="${e.id}">Save and start reminders</button>`);
  },
  'confirm-med-save': (el) => {
    update((s) => {
      const e = s.meds.find((m) => m.id === el.dataset.id);
      e.strength = +document.getElementById('c-str').value || e.strength;
      e.times = +document.getElementById('c-times').value;
      e.meal = document.getElementById('c-meal').value; e.doctorMeal = e.meal; e.verified = true; e.slots = null;
      if (e.source === 'prescription') e.rxStatus = 'verified';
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
    runScan(video, { x: 0.1, y: 0.12, w: 0.8, h: 0.76 });
  },
  'scan-to-rx': () => {
    if (scanResult?.imageDataUrl) setPendingRxPhoto(scanResult.imageDataUrl);
    closeSheet();
    go('rx');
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
      s.meds.push({ id: ids[i], medId: m.medId, name: med.generic.split(' (')[0], strength: m.strength ?? '', times: null, meal: 'any', stock: 30, source: 'prescription', addedVia: 'rx-scan', verified: false });
    }));
    toast(`${picks.length} medicine(s) added - confirm each dose & timing in the Vault to start reminders`);
    go('vault');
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
  'ai-send': () => { const inp = document.getElementById('ai-text'); const v = inp?.value.trim() || ''; if (inp) inp.value = ''; askHelper(v); },
  'ai-clear-photo': () => { agentPendingImg = null; render(); },
  'ai-mic': async () => { try { toast('Listening...'); askHelper(await native.listen(lang())); } catch (e) { toast(`Voice unavailable: ${e.message}`); } },
  'ai-proposal-approve': async (el) => {
    const res = chat[+el.dataset.i];
    const pr = res?.proposal;
    if (!pr) return;
    const out = await approveReminderProposal(pr.id, { base: getApiBase() });
    if (out.status !== 'approved') return toast(out.message || 'Could not approve schedule');
    // Group approved schedule entries by medicine and save as verified:true.
    const grouped = new Map();
    for (const item of out.reminders || pr.schedule || []) {
      const key = String(item.name || '').toLowerCase();
      if (!grouped.has(key)) grouped.set(key, { name: item.name, strength: item.strength, slots: [], meal: item.food && item.food !== 'not stated' ? item.food : 'any' });
      const g = grouped.get(key);
      if (item.slot && !g.slots.includes(item.slot)) g.slots.push(item.slot);
    }
    update((s) => {
      grouped.forEach((g) => {
        const existing = s.meds.find((m) => m.name?.toLowerCase() === g.name.toLowerCase());
        const numStr = String(g.strength || '').match(/\d+(?:\.\d+)?/);
        if (existing) {
          existing.verified = true;
          existing.slots = g.slots;
          existing.times = g.slots.length;
          if (g.meal && g.meal !== 'any') existing.meal = g.meal;
          if (!existing.strength && numStr) existing.strength = +numStr[0];
        } else {
          const med = findMedicine(g.name);
          s.meds.push({
            id: uid(),
            medId: med?.id || `custom-${uid()}`,
            name: med ? med.generic.split(' (')[0] : g.name,
            strength: numStr ? +numStr[0] : '',
            strengthText: g.strength || '',
            times: g.slots.length,
            slots: g.slots,
            meal: g.meal,
            stock: 30,
            source: 'ai-proposal',
            verified: true,
          });
        }
      });
      (s.approvedSchedules ||= []).unshift({ id: pr.id, approvedAt: out.approved_at || new Date().toISOString(), schedule: out.reminders || pr.schedule });
      s.approvedSchedules = s.approvedSchedules.slice(0, 10);
    });
    res.proposalState = 'approved';
    await native.askNotificationPermission();
    syncReminders();
    toast('Schedule approved and reminders started');
    render();
  },
  'ai-proposal-reject': async (el) => {
    const res = chat[+el.dataset.i];
    if (res?.proposal?.id) await rejectReminderProposal(res.proposal.id, { base: getApiBase() });
    if (res) res.proposalState = 'rejected';
    toast('Schedule rejected');
    render();
  },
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
  'ai-decline': (el) => { chat[+el.dataset.i].done = 'Okay - nothing was changed.'; render(); },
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
    if (!confirm('Reset MedPay and delete local data on this device?')) return;
    await authClient.logout();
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
    scanner.warmUp().catch(() => {});
    try { stopCamera = await native.openCamera(document.getElementById('cam')); }
    catch { const m = document.getElementById('cam-msg'); if (m) m.textContent = 'Camera not available - use "Upload photo"'; }
  },
  rx: rxAfter,
  pharmacies: () => {
    document.getElementById('pharm-q')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions['pharm-search'](); });
  },
  helper: () => {
    document.getElementById('ai-text')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions['ai-send'](); });
    document.getElementById('ai-file')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const r = new FileReader();
      r.onload = () => { agentPendingImg = r.result; render(); };
      r.readAsDataURL(file);
      e.target.value = '';
    });
    if (!agentHealth) {
      checkHealth({ base: getApiBase() }).then((h) => { agentHealth = h; if (route() === 'helper') render(); });
    }
  },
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

subscribe(() => {
  syncReminders();
  if (locked) return;
  if (!document.querySelector('.sheet') && !['setup', 'add', 'voice', 'scan', 'rx', 'pharmacies'].includes(route())) render();
});
if ('serviceWorker' in navigator && !native.isNative()) navigator.serviceWorker.register('sw.js').catch(() => {});
setOffline();
if (native.isNative()) {
  native.initNativeNotifications(() => go('home'));
  if (state.profile) native.askNotificationPermission().then(syncReminders);
}
if (authClient.getAuth()?.token && navigator.onLine) {
  authClient.fetchMe().then((a) => a && hydrateFromServer()).catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') hiddenAt = Date.now();
  else if (state.settings.lockOnOpen && state.settings.biometric && Date.now() - hiddenAt > 60000) { locked = true; render(); }
});
render();
tick();
setInterval(tick, 30000);
