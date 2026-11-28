// Prescription verification rules. Pure logic, no DOM.
// The review screen and the tests both use these, so the safety rules live in one place:
// - nothing extracted is trusted until a person confirms every critical field;
// - an unreadable name or dose must go to the prescribing doctor or pharmacist;
// - reminders come only from confirmed values, never from defaults or the medicine table.

import { CRITICAL, FIELDS } from './extract.js';

export { CRITICAL, FIELDS };

// Fields that, when the scanner could not read them, require the doctor/pharmacist.
export const ESCALATE_IF_UNREADABLE = ['name', 'strength', 'dosage'];

const LABEL = { name: 'Medicine name', strength: 'Strength', dosage: 'Dose (how much each time)', route: 'Route', frequency: 'How often', duration: 'For how long', food: 'Food timing' };
export const labelOf = (k) => LABEL[k] || k;

// Builds the editable review record for one extracted item.
export function toReviewItem(item, match, id) {
  const fields = {};
  [...FIELDS, 'food'].forEach((k) => {
    const f = item[k] || { value: null, status: 'missing', raw: null, notes: [] };
    fields[k] = { ocr: f, value: f.value, edited: false, confirmed: false };
  });
  const unreadable = ESCALATE_IF_UNREADABLE.filter((k) => fields[k].ocr.value === null);
  return {
    id,
    text: item.text || '',
    fields,
    match: match || { candidates: [], ambiguous: false, reason: '' },
    medId: null, // chosen by the person from the candidates, or 'custom'
    unreadable, // fields the scanner could not read -> escalation required
    escalation: unreadable.length ? 'required' : 'none', // none | required | sent | resolved
    resolvedWith: '', // who confirmed it (doctor / pharmacist) when escalation was required
    removed: false,
  };
}

export function setField(item, key, value) {
  const f = item.fields[key];
  f.value = value === '' || value === undefined ? null : value;
  f.edited = JSON.stringify(f.value) !== JSON.stringify(f.ocr.value);
  f.confirmed = false; // any change needs a fresh confirmation
}

// Why an item cannot be saved as verified (empty list = can be saved and scheduled).
export function blockers(item) {
  if (item.removed) return [];
  const out = [];
  if (!item.medId) out.push('Choose the medicine from the list, or "Not in the list".');
  CRITICAL.forEach((k) => {
    const f = item.fields[k];
    if (f.value === null || f.value === '') out.push(`${labelOf(k)} is empty - copy it from the prescription.`);
    else if (!f.confirmed) out.push(`Tick to confirm ${labelOf(k).toLowerCase()} matches the prescription.`);
  });
  if (item.escalation === 'required' || item.escalation === 'sent') {
    out.push(`MedPay could not read the ${item.unreadable.map((k) => labelOf(k).toLowerCase()).join(', ')} - confirm with the prescribing doctor or pharmacist first.`);
  }
  return out;
}

export const canVerify = (item) => !item.removed && blockers(item).length === 0;

// Daily times MedPay can turn into reminders. Anything else (SOS, weekly, every 6 h...) is
// saved without reminders rather than squeezed into a guessed schedule.
export function slotsFor(freq) {
  if (!freq || typeof freq !== 'object') return null;
  if (Array.isArray(freq.pattern) && freq.pattern.length === 3) {
    const slots = ['morning', 'afternoon', 'night'].filter((_, i) => freq.pattern[i] > 0);
    return slots.length ? slots : null;
  }
  if (freq.code === 'HS') return ['night'];
  if (freq.perDay === 1) return ['morning'];
  if (freq.perDay === 2) return ['morning', 'night'];
  if (freq.perDay === 3) return ['morning', 'afternoon', 'night'];
  return null;
}

const parseStrength = (s) => { const m = String(s ?? '').match(/^(\d+(?:\.\d+)?)/); return m ? +m[1] : null; };

/**
 * Turns a reviewed item into a medicine entry for the store.
 * verified:true (and so reminders) only when every rule passes.
 */
export function toMedEntry(item, { uid, rxId, medicine, now = new Date().toISOString() }) {
  const v = (k) => item.fields[k].value;
  const verified = canVerify(item);
  const slots = verified ? slotsFor(v('frequency')) : null;
  const schedulable = verified && !!slots;
  return {
    id: uid,
    medId: item.medId === 'custom' || !item.medId ? `custom-${uid}` : item.medId,
    name: medicine ? medicine.generic.split(' (')[0] : (v('name') || 'Unreadable medicine'),
    strength: parseStrength(v('strength')) ?? '',
    strengthText: v('strength'),
    dose: v('dosage'),
    route: v('route'),
    frequency: v('frequency')?.code ?? null,
    duration: v('duration'),
    times: slots ? slots.length : null,
    slots,
    meal: v('food') || 'any',
    doctorMeal: v('food') || '',
    source: 'prescription',
    addedVia: 'rx-verify',
    verified: schedulable,
    rxStatus: schedulable ? 'verified' : verified ? 'verified-no-reminders' : item.escalation === 'required' || item.escalation === 'sent' ? 'escalated' : 'unverified',
    rx: {
      id: rxId,
      confirmedAt: verified ? now : null,
      confirmedWith: item.escalation === 'resolved' ? item.resolvedWith || 'doctor/pharmacist' : verified ? 'patient/caregiver' : null,
      ocr: Object.fromEntries(Object.entries(item.fields).map(([k, f]) => [k, { value: f.ocr.value, raw: f.ocr.raw, status: f.ocr.status, confidence: f.ocr.confidence }])),
      edited: Object.entries(item.fields).filter(([, f]) => f.edited).map(([k]) => k),
    },
  };
}

// Text for the doctor / pharmacist. Lists only what was written or unreadable - no guesses.
export function escalationMessage(items, { patient = '', date = new Date().toLocaleDateString('en-IN') } = {}) {
  const lines = [`Prescription clarification request${patient ? ` for ${patient}` : ''} (${date})`, '', 'MedPay could not read these parts of the prescription clearly. Please confirm what was prescribed:', ''];
  items.filter((i) => !i.removed && (i.unreadable.length || i.escalation !== 'none')).forEach((i, n) => {
    const show = (k) => { const f = i.fields[k]; const val = f.value?.code ?? f.value; return val ? String(val) : f.ocr.raw ? `unclear (looks like "${f.ocr.raw}")` : 'not readable'; };
    lines.push(`${n + 1}. Line as scanned: "${(i.text || '').replace(/\s+/g, ' ').trim() || 'not readable'}"`);
    ['name', 'strength', 'dosage', 'frequency', 'route', 'duration'].forEach((k) => lines.push(`   - ${labelOf(k)}: ${show(k)}`));
    lines.push('');
  });
  lines.push('No reminders have been set for these medicines. MedPay does not change or recommend medicines.');
  return lines.join('\n');
}
