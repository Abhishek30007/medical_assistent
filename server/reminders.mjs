// Reminder proposals and approvals.
// - The agent can only PROPOSE a schedule. Creating reminders requires the proposal to be
//   approved through POST /api/reminders/:id/approve, which only the user's Approve button calls.
// - A schedule is built only from prescription details that are stated (strength, frequency);
//   anything missing is excluded and listed, never filled in. Timing words map to the user's
//   own meal times; nothing about the dose is changed.

import { randomUUID } from 'node:crypto';
import { buildSchedule } from '../www/js/schedule.js';

const proposals = new Map();
const TTL_MS = 24 * 3600 * 1000;

const FREQ = [
  [/\b(once|1\s*x|od|qd|daily|one time)\b.*\b(night|bedtime|hs)\b|\b(hs|at night|bedtime|night)\b/i, ['night']],
  [/\b(twice|2\s*x|bd|bid|two times)\b/i, ['morning', 'night']],
  [/\b(thrice|3\s*x|tds|tid|three times)\b/i, ['morning', 'afternoon', 'night']],
  [/\b(once|1\s*x|od|qd|daily|one time|every morning|morning)\b/i, ['morning']],
];
const FOOD = [[/\b(after|post)\b/i, 'after'], [/\b(before|pre|empty)\b/i, 'before'], [/\bwith\b/i, 'with']];

export function parseFrequency(f) {
  if (!f) return null;
  for (const [re, slots] of FREQ) if (re.test(f)) return slots;
  return null; // unknown wording (e.g. "SOS", "alternate days") is not scheduled automatically
}

function slotTime(slot, food, meals) {
  const base = { morning: meals.breakfast, afternoon: meals.lunch, night: meals.dinner }[slot] || '08:00';
  const [h, m] = base.split(':').map(Number);
  const off = food === 'before' ? -30 : food === 'after' ? 15 : 0;
  const t = h * 60 + m + off;
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

export function proposeSchedule({ medicines = [], vault = [], profile = {}, sessionId = null }) {
  const meals = profile?.meals || { breakfast: '08:00', lunch: '13:00', dinner: '20:30' };
  // Medicines the user already confirmed in the Vault are trusted as prescribed; the agent's
  // list is matched against them by name so their verified fields win.
  const verifiedVault = vault.filter((v) => v.verified !== false && (v.source !== 'prescription' || v.verified === true));
  const schedule = []; const excluded = [];
  const list = medicines.length ? medicines : verifiedVault.map((v) => ({ name: v.name, strength: v.strength ? `${v.strength}` : null, frequency: v.times ? `${v.times}x` : null, food: v.meal, source: 'user_vault_verified' }));
  for (const m of list) {
    const v = verifiedVault.find((x) => x.name?.toLowerCase() === String(m.name).toLowerCase());
    const strength = v?.strength ? String(v.strength) : m.strength || null;
    const freq = v?.times ? `${v.times}x` : m.frequency || null;
    const slots = v?.slots?.length ? v.slots : parseFrequency(freq);
    const foodRaw = v?.meal || m.food || null;
    const food = FOOD.find(([re]) => re.test(foodRaw || ''))?.[1] || (['after', 'before', 'with', 'empty', 'any'].includes(foodRaw) ? foodRaw : null);
    const missing = [!m.name && 'name', !strength && 'strength', !slots && 'frequency'].filter(Boolean);
    if (m.source === 'prescription_scan' && !v) missing.push('user verification of the scanned prescription');
    if (missing.length) { excluded.push({ name: m.name || '(unreadable)', missing, reason: `Not scheduled: ${missing.join(', ')} not confirmed.` }); continue; }
    if (v) {
      // Same times the app's own reminder engine uses for this Vault medicine.
      for (const d of buildSchedule([v], { meals })) schedule.push({ name: v.name, strength, slot: d.slot, time: d.time, food: v.meal || 'not stated', source: 'user_vault_verified' });
      continue;
    }
    for (const slot of slots) schedule.push({ name: m.name, strength, slot, time: slotTime(slot, food, meals), food: food || 'not stated', source: v ? 'user_vault_verified' : m.source });
  }
  // Vault medicines the agent left out are listed too, so nothing silently disappears.
  for (const v of vault) {
    if (list.some((m) => String(m.name).toLowerCase() === String(v.name).toLowerCase())) continue;
    const missing = [v.verified === false && 'confirmation in the Vault', !v.strength && 'strength', !v.times && 'frequency'].filter(Boolean);
    excluded.push({ name: v.name, missing, reason: missing.length ? `Not scheduled: ${missing.join(', ')} missing.` : 'Not included in this proposal.' });
  }
  schedule.sort((a, b) => a.time.localeCompare(b.time));
  const p = { id: randomUUID(), status: 'pending_user_approval', schedule, excluded, createdAt: Date.now(), sessionId };
  proposals.set(p.id, p);
  return p;
}

export function getProposal(id) {
  const p = proposals.get(id);
  if (p && Date.now() - p.createdAt > TTL_MS) { proposals.delete(id); return null; }
  return p || null;
}

// Called ONLY by the HTTP route behind the user's Approve button.
export function approveProposal(id) {
  const p = getProposal(id);
  if (!p) return { status: 'not_found', message: 'This schedule proposal has expired - ask for a new one.' };
  if (!p.schedule.length) return { status: 'nothing_to_schedule', message: 'No medicine had complete, confirmed details.' };
  p.status = 'approved'; p.approvedAt = new Date().toISOString();
  return { status: 'approved', proposal_id: id, reminders: p.schedule, approved_at: p.approvedAt };
}

export function rejectProposal(id) {
  const p = getProposal(id);
  if (!p) return { status: 'not_found' };
  p.status = 'rejected';
  return { status: 'rejected', proposal_id: id };
}

export function createFromProposal(id, { by } = {}) {
  const p = id && getProposal(id);
  if (!p) return { status: 'not_found', message: 'No such proposal. Propose a schedule first.' };
  if (p.status !== 'approved') return { status: 'approval_required', message: `The user has not approved proposal ${id}. Reminders cannot be created until they press Approve.`, requested_by: by };
  return { status: 'created', reminders: p.schedule, proposal_id: id };
}

export function cancelReminders(id, { by } = {}) {
  return { status: 'approval_required', message: 'Cancelling reminders must be done by the user in the Medicine Vault.', requested_by: by };
}

export function _resetProposals() { proposals.clear(); }
