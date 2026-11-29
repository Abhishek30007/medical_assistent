// Firestore data model: validation, "unknown" for missing values, no default doses,
// reminders only from confirmed medicines, deterministic ids (no duplicates).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { medicineDoc, medicineFromDoc, validateMedicine, prescriptionDoc, reminderDocs, adherenceDoc, scheduleDoc, evidenceDoc, userDoc, caregiverDoc, desiredDocs, isConfirmed, UNKNOWN } from '../../www/js/cloud/model.js';
import { buildSchedule } from '../../www/js/schedule.js';

const profile = { name: 'Asha', age: 70, conditions: ['diabetes'], meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:00' } };

test('invalid medicines are rejected with clear reasons', () => {
  assert.deepEqual(validateMedicine({ id: 'a', name: 'Metformin' }), []);
  assert.ok(validateMedicine({ id: 'a' }).includes('name is required'));
  assert.ok(validateMedicine({ id: 'a', name: 'X', strength: -5 }).some((e) => /strength/.test(e)));
  assert.ok(validateMedicine({ id: 'a', name: 'X', times: 9 }).some((e) => /times/.test(e)));
  assert.ok(validateMedicine({ id: 'a', name: 'X', meal: 'midnight' }).some((e) => /meal/.test(e)));
  assert.throws(() => medicineDoc({ id: 'a', name: '' }, 'u1'), /Invalid medicine/);
});

test('missing details are stored as unknown and never given a default dose', () => {
  const d = medicineDoc({ id: 'a', name: 'Telmisartan', addedVia: 'rx-scan', verified: false }, 'u1');
  assert.equal(d.strength, UNKNOWN);
  assert.equal(d.timesPerDay, UNKNOWN);
  assert.equal(d.meal, UNKNOWN);
  assert.equal(d.slots, UNKNOWN);
  assert.equal(d.verified, false);
  assert.equal(d.verifiedBy, null);
  // and coming back, unknown stays "not set" rather than turning into a number
  const back = medicineFromDoc(d);
  assert.equal(back.strength, undefined);
  assert.equal(back.times, undefined);
});

test('frequencies and strengths pre-filled by the scanner or helper are stored as unknown until confirmed', () => {
  const scan = medicineDoc({ id: 's', name: 'Metformin', strength: 500, times: 2, addedVia: 'rx-scan', verified: false }, 'u1');
  assert.deepEqual([scan.strength, scan.timesPerDay], [500, UNKNOWN], 'the scanned strength is kept; the table frequency is not');
  const ai = medicineDoc({ id: 'a', name: 'Metformin', strength: 500, times: 2, addedVia: 'ai' }, 'u1');
  assert.deepEqual([ai.strength, ai.timesPerDay, ai.verified], [UNKNOWN, UNKNOWN, false]);
  const confirmed = medicineDoc({ id: 's', name: 'Metformin', strength: 500, times: 2, addedVia: 'rx-scan', verified: true }, 'u1');
  assert.deepEqual([confirmed.strength, confirmed.timesPerDay], [500, 2]);
});

test('a confirmed medicine records who confirmed it and who changed it', () => {
  const d = medicineDoc({ id: 'a', name: 'Metformin', strength: 500, times: 2, meal: 'after', verified: true }, 'u1');
  assert.deepEqual([d.verified, d.verifiedBy, d.updatedBy, d.strength, d.timesPerDay], [true, 'u1', 'u1', 500, 2]);
  assert.equal(isConfirmed({ addedVia: 'rx-scan' }), false, 'scanned medicines start unconfirmed');
  assert.equal(isConfirmed({ addedVia: 'ai' }), false, 'AI-suggested medicines start unconfirmed');
  assert.equal(isConfirmed({ addedVia: 'typed' }), true, 'typed by the user = confirmed by the user');
});

test('an unverified prescription line keeps an unknown frequency', () => {
  const p = prescriptionDoc({ id: 'a', name: 'Metformin', strength: 500, times: 2, addedVia: 'rx-scan', verified: false }, 'u1');
  assert.deepEqual([p.status, p.verifiedBy, p.timesPerDay], ['unverified', null, UNKNOWN]);
  const v = prescriptionDoc({ id: 'a', name: 'Metformin', strength: 500, times: 2, addedVia: 'rx-scan', verified: true }, 'u1');
  assert.deepEqual([v.status, v.verifiedBy, v.timesPerDay], ['verified', 'u1', 2]);
});

test('reminders are created only for confirmed medicines with a known strength, one per slot', () => {
  const meds = [
    { id: 'ok', medId: 'metformin', name: 'Metformin', strength: 500, times: 2, meal: 'after', verified: true },
    { id: 'scan', medId: 'amlodipine', name: 'Amlodipine', strength: 5, times: 1, meal: 'any', addedVia: 'rx-scan', verified: false },
    { id: 'nostrength', medId: 'atorvastatin', name: 'Atorvastatin', times: 1, meal: 'any', verified: true },
  ];
  const r = reminderDocs(buildSchedule(meds, profile), meds, 'u1');
  assert.deepEqual(Object.keys(r).sort(), ['ok_morning', 'ok_night']);
  assert.equal(r.ok_morning.medicineId, 'ok');
  // the same doses twice still give the same two ids: duplicates are impossible
  const twice = reminderDocs([...buildSchedule(meds, profile), ...buildSchedule(meds, profile)], meds, 'u1');
  assert.equal(Object.keys(twice).length, 2);
});

test('dose history, approved schedules and evidence are validated', () => {
  assert.equal(adherenceDoc({ key: 'a@morning', date: '2026-11-29', status: 'eaten' }, 'u1'), null);
  const a = adherenceDoc({ key: 'a@morning', entryId: 'a', date: '2026-11-29', status: 'skipped', at: '2026-11-29T08:00:00Z', via: 'tap' }, 'u1');
  assert.equal(a.id, '2026-11-29_a@morning');
  assert.equal(a.data.recordedBy, 'u1');
  assert.equal(scheduleDoc({ proposalId: 'p', schedule: [] }, 'u1'), null, 'an empty schedule is never stored');
  const s = scheduleDoc({ proposalId: 'p1', at: 'x', schedule: [{ name: 'Metformin', strength: '500 mg', slot: 'morning', time: '08:15', food: 'after food' }] }, 'u1');
  assert.deepEqual([s.data.status, s.data.approvedBy, s.data.items[0].time], ['approved', 'u1', '08:15']);
  const e = evidenceDoc('Metformin', { status: 'ok', via: 'server', evidence: [{ sourceName: 'DailyMed', title: 'Label', url: 'javascript:alert(1)', passage: 'long text' }] }, 'u1');
  assert.equal(e.sources[0].url, UNKNOWN, 'unsafe links are not stored');
  assert.equal(e.sources[0].passage, undefined, 'passages are not copied into the database');
});

test('the user document never contains the PIN, biometric data or snoozes', () => {
  const d = userDoc({ profile: { ...profile, phone: '+91 1' }, settings: { escalation: true, escalateAfter: 45, biometric: { kind: 'pin', hash: 'secret' }, lockOnOpen: true } }, 'u1', 'a@b.c');
  const json = JSON.stringify(d);
  assert.doesNotMatch(json, /secret|biometric|lockOnOpen|snooze/);
  assert.equal(d.ownerUid, 'u1');
});

test('a caregiver cannot be the patient themselves and gets read-only access', () => {
  assert.throws(() => caregiverDoc('u1', 'u1'), /not your own/);
  assert.deepEqual(caregiverDoc('c9', 'u1').data.permissions, { read: true });
});

test('desiredDocs maps the whole store under users/{uid}', () => {
  const meds = [{ id: 'm1', medId: 'metformin', name: 'Metformin', strength: 500, times: 1, meal: 'after', verified: true }, { id: 'bad', name: '' }];
  const state = { profile, settings: {}, meds, log: [{ key: 'm1@morning', entryId: 'm1', date: '2026-11-29', status: 'taken', at: 'x' }], agent: { approved: [] }, caregivers: [{ uid: 'c9' }] };
  const docs = desiredDocs(state, 'u1', 'a@b.c', buildSchedule(meds, profile));
  assert.deepEqual(Object.keys(docs).sort(), ['users/u1', 'users/u1/adherence/2026-11-29_m1@morning', 'users/u1/caregivers/c9', 'users/u1/medicines/m1', 'users/u1/reminders/m1_morning']);
});
