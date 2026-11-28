// Firestore data model for MedPay: validation and mapping between the local store and
//   users/{uid}                        profile + caregiver-visible settings
//   users/{uid}/medicines/{id}         one per Vault medicine
//   users/{uid}/prescriptions/{id}     scanned prescription lines and their verification status
//   users/{uid}/schedules/{id}         AI schedules the user approved (id = proposal id)
//   users/{uid}/reminders/{id}         one per confirmed medicine and time slot (id = medicineId_slot)
//   users/{uid}/adherence/{id}         taken / missed / skipped doses (id = date_doseKey)
//   users/{uid}/evidence/{id}          official-source lookups (written once, never edited)
//   users/{uid}/caregivers/{uid}       caregivers the user authorised (read-only access)
// Pure functions only (no Firebase imports), so they run in the browser and in Node tests.
// Missing or uncertain values are stored as 'unknown'. No dose, strength or frequency is ever filled in.

export const UNKNOWN = 'unknown';
export const SLOTS = ['morning', 'afternoon', 'night'];
export const MEALS = ['before', 'after', 'with', 'empty', 'any'];
export const ADDED_VIA = ['typed', 'rx-scan', 'ai', 'ai-agent', 'demo', 'scan', 'voice'];
export const DOSE_STATUS = ['taken', 'missed', 'skipped'];
export const EVIDENCE_STATUS = ['ok', 'partial', 'not_found', 'unavailable'];

const str = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const orUnknown = (v) => (v === null || v === undefined ? UNKNOWN : v);
const fromUnknown = (v) => (v === UNKNOWN ? null : v);
const posNum = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null; };
const intIn = (v, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const isTime = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
// Firestore document ids cannot contain '/' and must not be '.' or '..'.
export const docId = (s) => String(s).replace(/[/\\#?\s]+/g, '-').slice(0, 300);

// A medicine counts as confirmed only when the user confirmed it: typed by hand, the demo set,
// or explicitly marked verified (Vault confirmation or an approved AI schedule).
// Scanned and AI-suggested medicines stay unconfirmed until the user confirms them.
export function isConfirmed(m) {
  if (m.verified === true) return true;
  if (m.verified === false) return false;
  return m.addedVia === 'typed' || m.addedVia === 'demo' || !!m.agentApproved;
}

export function validateMedicine(m) {
  const errors = [];
  if (!m || typeof m !== 'object') return ['not an object'];
  if (!str(m.id, 100)) errors.push('id is required');
  if (!str(m.name, 100)) errors.push('name is required');
  if (m.strength !== undefined && m.strength !== null && m.strength !== '' && posNum(m.strength) === null) errors.push('strength must be a positive number');
  if (m.times !== undefined && m.times !== null && intIn(m.times, 1, 6) === null) errors.push('times per day must be 1-6');
  if (m.meal !== undefined && m.meal !== null && !MEALS.includes(m.meal)) errors.push(`meal must be one of ${MEALS.join(', ')}`);
  if (m.slots !== undefined && m.slots !== null && (!Array.isArray(m.slots) || !m.slots.every((s) => SLOTS.includes(s)))) errors.push('slots must be morning / afternoon / night');
  return errors;
}

// Local Vault entry -> Firestore medicine document (without server timestamps).
export function medicineDoc(m, uid) {
  const errors = validateMedicine(m);
  if (errors.length) throw Object.assign(new Error(`Invalid medicine: ${errors.join('; ')}`), { errors });
  const verified = isConfirmed(m);
  // The scanner and the rule-based helper pre-fill a frequency (and the helper a strength) from the
  // medicine table. Until the user confirms, those are guesses, so they are stored as unknown.
  const guessedTimes = !verified && (m.addedVia === 'rx-scan' || m.addedVia === 'ai');
  const guessedStrength = !verified && m.addedVia === 'ai';
  return {
    localId: m.id,
    medId: orUnknown(str(m.medId, 60)),
    name: str(m.name, 100),
    brand: orUnknown(str(m.brand, 100)),
    strength: guessedStrength ? UNKNOWN : orUnknown(posNum(m.strength)),
    unit: orUnknown(str(m.unit, 20)),
    timesPerDay: guessedTimes ? UNKNOWN : orUnknown(intIn(m.times, 1, 6)),
    meal: orUnknown(MEALS.includes(m.meal) ? m.meal : null),
    slots: !guessedTimes && Array.isArray(m.slots) && m.slots.length ? m.slots.filter((s) => SLOTS.includes(s)) : UNKNOWN,
    stock: orUnknown(intIn(m.stock, 0, 100000)),
    doctor: orUnknown(str(m.doctor, 100)),
    addedVia: ADDED_VIA.includes(m.addedVia) ? m.addedVia : UNKNOWN,
    verified,
    verifiedBy: verified ? (str(m.verifiedBy, 128) || uid) : null,
    approvedScheduleId: str(m.agentApproved?.proposalId, 100),
    updatedBy: uid,
  };
}

// Firestore medicine document -> local Vault entry. 'unknown' becomes "not set", never a default.
export function medicineFromDoc(d) {
  const m = { id: d.localId, name: d.name, addedVia: fromUnknown(d.addedVia) || undefined, verified: d.verified === true };
  const opt = { medId: fromUnknown(d.medId), brand: fromUnknown(d.brand), strength: fromUnknown(d.strength), unit: fromUnknown(d.unit), times: fromUnknown(d.timesPerDay), meal: fromUnknown(d.meal), stock: fromUnknown(d.stock), doctor: fromUnknown(d.doctor) };
  for (const [k, v] of Object.entries(opt)) if (v !== null && v !== undefined) m[k] = v;
  if (Array.isArray(d.slots)) m.slots = d.slots;
  if (d.verifiedBy) m.verifiedBy = d.verifiedBy;
  if (d.approvedScheduleId) m.agentApproved = { proposalId: d.approvedScheduleId };
  return m;
}

// Prescription records: one per scanned medicine line, with its verification status.
export function prescriptionDoc(m, uid) {
  const verified = isConfirmed(m);
  return {
    medicineId: m.id,
    name: str(m.name, 100),
    strength: orUnknown(posNum(m.strength)),
    timesPerDay: verified ? orUnknown(intIn(m.times, 1, 6)) : UNKNOWN, // a scan never states frequency: unknown until confirmed
    source: 'rx-scan',
    status: verified ? 'verified' : 'unverified',
    verifiedBy: verified ? (str(m.verifiedBy, 128) || uid) : null,
    updatedBy: uid,
  };
}

// Reminders come only from confirmed medicines with a known strength and time.
// The id is medicineId_slot, so the same dose can never be stored twice.
export function reminderDocs(doses, meds, uid) {
  const byId = new Map(meds.map((m) => [m.id, m]));
  const out = {};
  for (const d of doses) {
    const m = byId.get(d.entryId);
    if (!m || !isConfirmed(m) || posNum(m.strength) === null || !SLOTS.includes(d.slot) || !isTime(d.time)) continue;
    const id = docId(`${m.id}_${d.slot}`);
    out[id] = { medicineId: m.id, name: str(m.name, 100), strength: posNum(m.strength), slot: d.slot, time: d.time, meal: MEALS.includes(d.meal) ? d.meal : UNKNOWN, scheduleId: str(m.agentApproved?.proposalId, 100), active: true, updatedBy: uid };
  }
  return out;
}

export function adherenceDoc(l, uid) {
  if (!DOSE_STATUS.includes(l.status) || !isDate(l.date) || !str(l.key, 200)) return null;
  return { id: docId(`${l.date}_${l.key}`), data: { key: l.key, medicineId: str(l.entryId, 100) || UNKNOWN, date: l.date, status: l.status, at: str(l.at, 40) || UNKNOWN, via: str(l.via, 20) || UNKNOWN, recordedBy: uid } };
}
export const adherenceFromDoc = (d) => ({ key: d.key, entryId: fromUnknown(d.medicineId), date: d.date, status: d.status, at: fromUnknown(d.at) || `${d.date}T00:00:00.000Z`, via: fromUnknown(d.via) || undefined });

// Approved AI schedule (state.agent.approved entry). Stored once; approvals are never edited.
export function scheduleDoc(a, uid) {
  if (!str(a.proposalId, 100) || !Array.isArray(a.schedule) || !a.schedule.length) return null;
  const items = a.schedule.map((d) => ({ name: str(d.name, 100) || UNKNOWN, strength: str(String(d.strength ?? ''), 40) || UNKNOWN, slot: SLOTS.includes(d.slot) ? d.slot : UNKNOWN, time: isTime(d.time) ? d.time : UNKNOWN, food: str(d.food, 40) || UNKNOWN }));
  const excluded = (a.excluded || []).map((x) => ({ name: str(x.name, 100) || UNKNOWN, missing: (x.missing || []).map((s) => String(s).slice(0, 60)), reason: str(x.reason, 200) || '' }));
  return { id: docId(a.proposalId), data: { proposalId: a.proposalId, status: 'approved', items, excluded, approvedBy: uid, approvedAtClient: str(a.at, 40) || UNKNOWN } };
}
export const scheduleFromDoc = (d) => ({ proposalId: d.proposalId, at: fromUnknown(d.approvedAtClient) || new Date().toISOString(), schedule: (d.items || []).map((i) => ({ ...i, strength: fromUnknown(i.strength) || '' })), excluded: d.excluded || [] });

// One official-source lookup: what was found, where, and when. Passages are not stored.
export function evidenceDoc(name, r, uid) {
  const status = EVIDENCE_STATUS.includes(r?.status) ? r.status : 'unavailable';
  const sources = (r?.evidence || []).slice(0, 10).map((e) => ({ sourceName: str(e.sourceName, 100) || UNKNOWN, title: str(e.title, 300) || UNKNOWN, url: /^https:\/\//.test(e.url || '') ? e.url.slice(0, 500) : UNKNOWN, retrievedAt: str(e.retrievedAt, 40) || UNKNOWN }));
  return { medicine: str(name, 100) || UNKNOWN, status, via: r?.via === 'server' ? 'server' : 'device', sources, recordedBy: uid };
}

// The user document: profile and the settings a caregiver may see. PIN and biometric data never leave the device.
export function userDoc(state, uid, email) {
  const p = state.profile || {};
  const profile = {
    name: str(p.name, 100) || UNKNOWN, age: orUnknown(intIn(p.age, 0, 130)), gender: str(p.gender, 20) || UNKNOWN, weight: orUnknown(posNum(p.weight)),
    phone: str(p.phone, 30) || UNKNOWN, conditions: Array.isArray(p.conditions) ? p.conditions.map(String).slice(0, 30) : [], allergies: str(p.allergies, 300) || '',
    language: str(p.language, 10) || 'en', diet: str(p.diet, 20) || UNKNOWN, mode: str(p.mode, 20) || 'senior',
    meals: { breakfast: isTime(p.meals?.breakfast) ? p.meals.breakfast : UNKNOWN, lunch: isTime(p.meals?.lunch) ? p.meals.lunch : UNKNOWN, dinner: isTime(p.meals?.dinner) ? p.meals.dinner : UNKNOWN },
    caregiver: { name: str(p.caregiver?.name, 100) || '', relation: str(p.caregiver?.relation, 40) || '', phone: str(p.caregiver?.phone, 30) || '' },
  };
  return { ownerUid: uid, email: str(email, 200) || UNKNOWN, profile, settings: { escalation: state.settings?.escalation !== false, escalateAfter: intIn(state.settings?.escalateAfter, 5, 600) || 45 } };
}
export function profileFromDoc(d) {
  const p = structuredClone(d.profile || {});
  for (const k of ['age', 'weight', 'gender', 'diet', 'phone']) if (p[k] === UNKNOWN) delete p[k];
  if (p.name === UNKNOWN) p.name = '';
  for (const k of ['breakfast', 'lunch', 'dinner']) if (p.meals?.[k] === UNKNOWN) delete p.meals[k];
  return p;
}

export function caregiverDoc(caregiverUid, uid, label = '') {
  if (!str(caregiverUid, 128) || caregiverUid === uid) throw new Error('Enter the caregiver ID shown in their portal (not your own).');
  return { id: caregiverUid, data: { permissions: { read: true }, grantedBy: uid, label: str(label, 60) || '' } };
}

// Everything the device should have in Firestore for this user: { 'users/uid/...': data }.
// `doses` comes from schedule.js buildSchedule(state.meds, state.profile).
export function desiredDocs(state, uid, email, doses) {
  const base = `users/${uid}`;
  const out = { [base]: userDoc(state, uid, email) };
  for (const m of state.meds || []) {
    if (validateMedicine(m).length) continue; // invalid entries stay on the device and are reported
    out[`${base}/medicines/${docId(m.id)}`] = medicineDoc(m, uid);
    if (m.addedVia === 'rx-scan') out[`${base}/prescriptions/${docId(m.id)}`] = prescriptionDoc(m, uid);
  }
  for (const [id, r] of Object.entries(reminderDocs(doses, state.meds || [], uid))) out[`${base}/reminders/${id}`] = r;
  for (const l of state.log || []) { const a = adherenceDoc(l, uid); if (a) out[`${base}/adherence/${a.id}`] = a.data; }
  for (const a of state.agent?.approved || []) { const s = scheduleDoc(a, uid); if (s) out[`${base}/schedules/${s.id}`] = s.data; }
  for (const c of state.caregivers || []) out[`${base}/caregivers/${docId(c.uid)}`] = caregiverDoc(c.uid, uid, c.label).data;
  return out;
}

// Collections whose documents are removed when they disappear locally. Approved schedules,
// prescriptions, dose history and evidence are history: they are kept.
export const MIRRORED = ['medicines', 'reminders', 'caregivers'];
export const collectionOf = (path) => path.split('/')[2] || null;
// Write-once collections: the rules allow create but not update.
export const WRITE_ONCE = ['schedules', 'evidence'];
