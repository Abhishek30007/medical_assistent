// Turns medicine entries into today's dose times, anchored to the user's meals.
import { getMedicine } from './data/medicines.js';

const SLOT_MEAL = { morning: 'breakfast', afternoon: 'lunch', night: 'dinner' };
const OFFSET = { before: -30, empty: -45, after: 15, with: 0, any: 0 };

export function defaultSlots(medId, times) {
  const med = getMedicine(medId);
  if (Number(times) === 1) {
    if (med && /statin/i.test(med.class)) return ['night'];
    return ['morning'];
  }
  if (Number(times) === 2) return ['morning', 'night'];
  return ['morning', 'afternoon', 'night'];
}

export const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
export const toHHMM = (min) => { const m = ((min % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export const today = (d = new Date()) => d.toISOString().slice(0, 10);
export const slotLabel = (s) => ({ morning: 'Morning', afternoon: 'Afternoon', night: 'Night' }[s] || s);

export function fmt12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  return `${String(((h + 11) % 12) + 1).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ap}`;
}

export function buildSchedule(meds, profile) {
  const meals = profile?.meals || { breakfast: '08:00', lunch: '13:00', dinner: '20:30' };
  const out = [];
  // Never schedule reminders for a medicine whose dose and timing the user has not confirmed.
  // Prescription items require explicit verified === true.
  meds.filter((e) => e && e.verified !== false && (e.source !== 'prescription' || e.verified === true)).forEach((e) => {
    const slots = e.slots?.length ? e.slots : defaultSlots(e.medId, e.times);
    slots.forEach((slot) => {
      const base = toMin(meals[SLOT_MEAL[slot]] || '08:00');
      const time = e.customTimes?.[slot] || toHHMM(base + (OFFSET[e.meal] ?? 0));
      out.push({ key: `${e.id}@${slot}`, entryId: e.id, name: `${e.name} ${e.strength ? e.strength + (getMedicine(e.medId)?.doseUnit === 'mcg' ? 'mcg' : 'mg') : ''}`.trim(), meal: e.meal, slot, time, critical: !!getMedicine(e.medId)?.critical });
    });
  });
  return out.sort((a, b) => toMin(a.time) - toMin(b.time));
}

// Status of each dose today: taken | skipped | missed | due | upcoming | snoozed
export function todayStatus(state, now = new Date()) {
  const date = today(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return buildSchedule(state.meds, state.profile).map((d) => {
    const rec = state.log.find((l) => l.key === d.key && l.date === date);
    const snoozeUntil = state.snoozed?.[`${date}|${d.key}`];
    let status;
    if (rec) status = rec.status;
    else if (snoozeUntil && Date.now() < snoozeUntil) status = 'snoozed';
    else if (nowMin >= toMin(d.time) + 30) status = 'missed';
    else if (nowMin >= toMin(d.time) - 15) status = 'due';
    else status = 'upcoming';
    return { ...d, status, rec, lateBy: nowMin - toMin(d.time) };
  });
}
