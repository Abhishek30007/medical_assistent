// Offline-first local store (localStorage). The caregiver portal reads the same
// store on this origin to simulate sync; a real backend would replace `save`.
import { MEDICINES } from './data/medicines.js';

const KEY = 'medpay.v1';
const listeners = new Set();

const blank = () => ({
  profile: null,
  meds: [],
  log: [],
  snoozed: {},
  mealsLogged: {},
  suggestions: [],
  reports: [],
  settings: { escalation: true, escalateAfter: 45, biometric: null, theme: 'light', mode: 'senior' },
  lastValidation: null,
});

export let state = load();

function load() {
  try { return { ...blank(), ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return blank(); }
}

let syncHook = null;
export function setSyncHook(fn) { syncHook = fn; }
function persist() {
  localStorage.setItem(KEY, JSON.stringify(state));
  listeners.forEach((fn) => fn(state));
}
// Local change: save, notify the UI, and mirror to the cloud (cloud.js).
export function save() { persist(); syncHook?.(state); }
// Change that came FROM the cloud: save and notify, but do not push it back.
export function applyRemote(patch) { Object.assign(state, patch); persist(); }

export function update(fn) { fn(state); save(); }
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function reset() { state = blank(); save(); }

window.addEventListener('storage', (e) => { if (e.key === KEY) { state = load(); listeners.forEach((fn) => fn(state)); } });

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
  save();
}
