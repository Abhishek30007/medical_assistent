// Offline-first local store (localStorage) + automatic SQLite backend sync when signed in.
import { MEDICINES } from './data/medicines.js';
import { getAuth, pullState, pushState } from './auth-client.js';

const KEY = 'medpay.v1';
const PATIENT_KEY = 'medpay.activePatient';
const listeners = new Set();

export const blank = () => ({
  profile: null,
  meds: [],
  log: [],
  snoozed: {},
  mealsLogged: {},
  suggestions: [],
  approvedSchedules: [],
  agentWarnings: [],
  evidenceCache: {},
  reports: [],
  settings: { escalation: true, escalateAfter: 45, biometric: null, theme: 'light', mode: 'senior' },
  lastValidation: null,
});

export let state = load();
export let syncStatus = getAuth()?.token ? 'synced' : 'local';
export let syncError = '';
let pushTimer = null;
let pendingPush = false;

export function activePatientId() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const auth = getAuth();
    if (!auth) return null;
    if (auth.user?.role === 'caregiver') return localStorage.getItem(PATIENT_KEY) || auth.linkedPatients?.[0]?.id || null;
    return auth.user?.id || null;
  } catch { return null; }
}

export function setActivePatientId(id) {
  if (typeof localStorage === 'undefined') return;
  if (id) localStorage.setItem(PATIENT_KEY, id);
  else localStorage.removeItem(PATIENT_KEY);
}

function load() {
  try { return { ...blank(), ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return blank(); }
}

function notify() {
  listeners.forEach((fn) => fn(state));
}

function schedulePush() {
  const auth = getAuth();
  if (!auth?.token) { syncStatus = 'local'; return; }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    pendingPush = true;
    syncStatus = 'offline';
    return;
  }
  clearTimeout(pushTimer);
  syncStatus = 'syncing';
  pushTimer = setTimeout(async () => {
    try {
      await pushState(state, activePatientId());
      pendingPush = false;
      syncStatus = 'synced';
      syncError = '';
      notify();
    } catch (e) {
      pendingPush = true;
      syncStatus = 'error';
      syncError = e.message;
      notify();
    }
  }, 500);
}

export function save({ push = true } = {}) {
  if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(state));
  if (push) schedulePush();
  notify();
}

export function update(fn, opts) { fn(state); save(opts); }
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function reset() { state = blank(); save({ push: false }); }

export async function hydrateFromServer(patientId = activePatientId()) {
  const auth = getAuth();
  if (!auth?.token) { syncStatus = 'local'; return { synced: false }; }
  if (auth.user?.role === 'caregiver' && !patientId) { syncStatus = 'synced'; return { synced: true, noPatient: true }; }
  syncStatus = 'syncing';
  notify();
  try {
    const remote = await pullState(patientId);
    if (remote.hasState && remote.state) {
      state = { ...blank(), ...remote.state };
      save({ push: false });
      syncStatus = 'synced';
      syncError = '';
      notify();
      return { synced: true, pulled: true };
    }
    if (state.profile) {
      await pushState(state, patientId);
    }
    syncStatus = 'synced';
    syncError = '';
    notify();
    return { synced: true, pushed: !!state.profile };
  } catch (e) {
    syncStatus = navigator.onLine ? 'error' : 'offline';
    syncError = e.message;
    notify();
    return { synced: false, error: e.message };
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => { if (e.key === KEY) { state = load(); notify(); } });
  window.addEventListener('online', () => { if (pendingPush && getAuth()?.token) schedulePush(); });
}

export const uid = () => Math.random().toString(36).slice(2, 10);

export function loadDemo() {
  const m = (medId, strength, times, meal, extra = {}) => ({ id: uid(), medId, name: MEDICINES.find((x) => x.id === medId).generic.split(' (')[0], strength, times, meal, stock: 30, addedVia: 'demo', ...extra });
  const meds = [
    m('aspirin', 75, 1, 'after', { brand: 'Ecosprin', doctorMeal: 'after' }),
    m('metformin', 500, 2, 'after', { brand: 'Glycomet', stock: 4, doctorMeal: 'after', slots: ['afternoon', 'night'] }),
    m('amlodipine', 5, 1, 'any', { brand: 'Amlong', slots: ['night'] }),
    m('atorvastatin', 10, 1, 'any', { brand: 'Atorva' }),
  ];
  state = {
    ...blank(),
    profile: {
      name: 'Ramesh Sharma', age: 72, gender: 'male', weight: 68, phone: '+91 98765 43210',
      conditions: ['diabetes', 'bp', 'heart'], allergies: '', language: 'en', diet: 'veg',
      caregiver: { name: 'Amit', relation: 'Son', phone: '+91 98765 43210' },
      meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:30' }, mode: 'senior',
    },
    meds,
  };
  // 7 days of history for the adherence chart
  const now = new Date();
  for (let d = 7; d >= 1; d--) {
    const day = new Date(now); day.setDate(now.getDate() - d);
    const date = day.toISOString().slice(0, 10);
    meds.forEach((e) => {
      const slots = e.slots || (e.times === 2 ? ['morning', 'night'] : e.medId === 'atorvastatin' ? ['night'] : ['morning']);
      slots.forEach((slot, i) => {
        const missed = (d === 5 && i === 0 && e.medId === 'metformin') || (d === 2 && e.medId === 'amlodipine');
        state.log.push({ key: `${e.id}@${slot}`, entryId: e.id, date, status: missed ? 'missed' : 'taken', at: day.toISOString(), via: ['tap', 'voice', 'scanner'][(d + i) % 3] });
      });
    });
  }
  save({ push: false });
}
