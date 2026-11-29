// Firestore security rules, tested against the local Firestore emulator.
// Run with: npm run test:firebase   (starts the emulators, needs Java 11+)
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, getDocs, collection, writeBatch, serverTimestamp, deleteDoc, Timestamp } from 'firebase/firestore';

let env;
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-medpay-rules', firestore: { host, port: Number(port), rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });

const db = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const ts = serverTimestamp;
const med = (o = {}) => ({ localId: 'm1', medId: 'metformin', name: 'Metformin', brand: 'unknown', strength: 500, unit: 'unknown', timesPerDay: 2, meal: 'after', slots: ['morning', 'night'], stock: 30, doctor: 'unknown', addedVia: 'typed', verified: true, verifiedBy: 'alice', approvedScheduleId: null, updatedBy: 'alice', updatedAt: ts(), ...o });
const user = (uid) => ({ ownerUid: uid, email: `${uid}@example.com`, profile: { name: uid }, settings: { escalation: true, escalateAfter: 45 }, updatedAt: ts() });
const reminder = (o = {}) => ({ medicineId: 'm1', name: 'Metformin', strength: 500, slot: 'morning', time: '08:15', meal: 'after', scheduleId: null, active: true, updatedBy: 'alice', updatedAt: ts(), ...o });

// Alice's records, written with rules disabled (setup only).
async function seedAlice() {
  await env.withSecurityRulesDisabled(async (c) => {
    const f = c.firestore();
    await setDoc(doc(f, 'users/alice'), { ...user('alice'), updatedAt: Timestamp.now() });
    await setDoc(doc(f, 'users/alice/medicines/m1'), { ...med(), updatedAt: Timestamp.now() });
    await setDoc(doc(f, 'users/alice/medicines/m2'), { ...med({ localId: 'm2', name: 'Amlodipine', addedVia: 'rx-scan', verified: false, verifiedBy: null }), updatedAt: Timestamp.now() });
  });
}

test('a signed-in user can store and read their own records', async () => {
  const a = db('alice');
  await assertSucceeds(setDoc(doc(a, 'users/alice'), user('alice')));
  await assertSucceeds(setDoc(doc(a, 'users/alice/medicines/m1'), med()));
  await assertSucceeds(getDoc(doc(a, 'users/alice/medicines/m1')));
  await assertSucceeds(getDocs(collection(a, 'users/alice/medicines')));
});

test('two users cannot read or change each other\'s records', async () => {
  await seedAlice();
  const b = db('bob');
  await assertFails(getDoc(doc(b, 'users/alice')));
  await assertFails(getDoc(doc(b, 'users/alice/medicines/m1')));
  await assertFails(getDocs(collection(b, 'users/alice/medicines')));
  await assertFails(setDoc(doc(b, 'users/alice/medicines/m1'), med({ updatedBy: 'bob', strength: 1000 })));
  await assertFails(deleteDoc(doc(b, 'users/alice/medicines/m1')));
  await assertFails(setDoc(doc(b, 'users/alice'), user('bob')), 'cannot claim another user\'s document');
});

test('signed-out visitors can read nothing', async () => {
  await seedAlice();
  await assertFails(getDoc(doc(anon(), 'users/alice')));
  await assertFails(getDoc(doc(anon(), 'users/alice/medicines/m1')));
});

test('a uid written in the data is not trusted: it must match the signed-in user', async () => {
  const a = db('alice');
  await assertFails(setDoc(doc(a, 'users/alice/medicines/m1'), med({ updatedBy: 'bob' })));
  await assertFails(setDoc(doc(a, 'users/alice'), { ...user('alice'), ownerUid: 'bob' }));
});

test('a caregiver without the patient\'s authorisation is blocked', async () => {
  await seedAlice();
  const c = db('carol');
  await assertFails(getDoc(doc(c, 'users/alice')));
  await assertFails(getDocs(collection(c, 'users/alice/medicines')));
  // and cannot authorise themselves
  await assertFails(setDoc(doc(c, 'users/alice/caregivers/carol'), { permissions: { read: true }, grantedBy: 'carol', label: '', updatedAt: ts() }));
  await assertFails(setDoc(doc(c, 'users/alice/caregivers/carol'), { permissions: { read: true }, grantedBy: 'alice', label: '', updatedAt: ts() }));
});

test('an authorised caregiver can read but never write', async () => {
  await seedAlice();
  await assertSucceeds(setDoc(doc(db('alice'), 'users/alice/caregivers/carol'), { permissions: { read: true }, grantedBy: 'alice', label: 'Carol', updatedAt: ts() }));
  const c = db('carol');
  await assertSucceeds(getDoc(doc(c, 'users/alice')));
  await assertSucceeds(getDocs(collection(c, 'users/alice/medicines')));
  await assertFails(setDoc(doc(c, 'users/alice/medicines/m1'), med({ updatedBy: 'carol', strength: 1000 })));
  await assertFails(setDoc(doc(c, 'users/alice/schedules/p1'), { proposalId: 'p1', status: 'approved', items: [{}], excluded: [], approvedBy: 'carol', approvedAtClient: 'x', updatedAt: ts(), approvedAt: ts() }));
  await assertFails(getDocs(collection(c, 'users/alice/caregivers')), 'cannot list the other caregivers');
  // write access cannot be granted at all
  await assertFails(setDoc(doc(db('alice'), 'users/alice/caregivers/dave'), { permissions: { read: true, write: true }, grantedBy: 'alice', label: '', updatedAt: ts() }));
  // once removed, access stops
  await assertSucceeds(deleteDoc(doc(db('alice'), 'users/alice/caregivers/carol')));
  await assertFails(getDoc(doc(c, 'users/alice')));
});

test('an unverified prescription medicine cannot create a reminder', async () => {
  await seedAlice();
  const a = db('alice');
  await assertFails(setDoc(doc(a, 'users/alice/reminders/m2_morning'), reminder({ medicineId: 'm2', name: 'Amlodipine', strength: 5 })));
  await assertFails(setDoc(doc(a, 'users/alice/reminders/missing_morning'), reminder({ medicineId: 'missing' })), 'no medicine, no reminder');
  await assertSucceeds(setDoc(doc(a, 'users/alice/reminders/m1_morning'), reminder()));
});

test('a medicine confirmed in the same save can get its reminder; ids prevent duplicates', async () => {
  await seedAlice();
  const a = db('alice');
  const b = writeBatch(a);
  b.set(doc(a, 'users/alice/medicines/m2'), med({ localId: 'm2', name: 'Amlodipine', strength: 5, addedVia: 'rx-scan' }));
  b.set(doc(a, 'users/alice/reminders/m2_night'), reminder({ medicineId: 'm2', name: 'Amlodipine', strength: 5, slot: 'night', time: '20:30' }));
  await assertSucceeds(b.commit());
  await assertFails(setDoc(doc(a, 'users/alice/reminders/another-id'), reminder()), 'a reminder id must be medicineId_slot');
});

test('medicine and prescription fields are validated; no default dose is accepted as "verified"', async () => {
  const a = db('alice');
  await assertFails(setDoc(doc(a, 'users/alice/medicines/m1'), med({ strength: -1 })));
  await assertFails(setDoc(doc(a, 'users/alice/medicines/m1'), med({ timesPerDay: 12 })));
  await assertFails(setDoc(doc(a, 'users/alice/medicines/m1'), med({ name: '' })));
  await assertFails(setDoc(doc(a, 'users/alice/medicines/m1'), med({ verified: true, verifiedBy: null })), 'a confirmation records who confirmed');
  await assertSucceeds(setDoc(doc(a, 'users/alice/medicines/m1'), med({ strength: 'unknown', timesPerDay: 'unknown', meal: 'unknown', verified: false, verifiedBy: null })));
  await assertFails(setDoc(doc(a, 'users/alice/prescriptions/m1'), { medicineId: 'm1', name: 'Metformin', strength: 500, timesPerDay: 2, source: 'rx-scan', status: 'unverified', verifiedBy: null, updatedBy: 'alice', updatedAt: ts() }), 'an unverified scan has no frequency');
  await assertSucceeds(setDoc(doc(a, 'users/alice/prescriptions/m1'), { medicineId: 'm1', name: 'Metformin', strength: 500, timesPerDay: 'unknown', source: 'rx-scan', status: 'unverified', verifiedBy: null, updatedBy: 'alice', updatedAt: ts() }));
});

test('writes must use the server timestamp', async () => {
  const a = db('alice');
  await assertFails(setDoc(doc(a, 'users/alice/medicines/m1'), med({ updatedAt: Timestamp.fromDate(new Date('2020-01-01')) })));
  await assertFails(setDoc(doc(a, 'users/alice/medicines/m1'), med({ updatedAt: null })));
});

test('approved schedules are saved once by the user and can never be edited', async () => {
  const a = db('alice');
  const s = { proposalId: 'p1', status: 'approved', items: [{ name: 'Metformin', strength: '500 mg', slot: 'morning', time: '08:15', food: 'after food' }], excluded: [], approvedBy: 'alice', approvedAtClient: 'x', updatedAt: ts(), approvedAt: ts() };
  await assertFails(setDoc(doc(a, 'users/alice/schedules/p1'), { ...s, approvedBy: 'bob' }));
  await assertFails(setDoc(doc(a, 'users/alice/schedules/p1'), { ...s, status: 'pending_user_approval' }));
  await assertFails(setDoc(doc(a, 'users/alice/schedules/p1'), { ...s, items: [] }));
  await assertSucceeds(setDoc(doc(a, 'users/alice/schedules/p1'), s));
  await assertFails(setDoc(doc(a, 'users/alice/schedules/p1'), { ...s, items: [{ ...s.items[0], time: '03:00' }] }), 'an approval cannot be changed');
  await assertFails(deleteDoc(doc(a, 'users/alice/schedules/p1')));
});

test('dose history accepts taken / missed / skipped only; evidence is write-once', async () => {
  const a = db('alice');
  const rec = { key: 'm1@morning', medicineId: 'm1', date: '2026-11-29', status: 'taken', at: 'x', via: 'tap', recordedBy: 'alice', updatedAt: ts(), recordedAt: ts() };
  await assertSucceeds(setDoc(doc(a, 'users/alice/adherence/2026-11-29_m1@morning'), rec));
  await assertSucceeds(setDoc(doc(a, 'users/alice/adherence/2026-11-29_m1@morning'), { ...rec, status: 'skipped' }));
  await assertFails(setDoc(doc(a, 'users/alice/adherence/2026-11-29_m1@morning'), { ...rec, status: 'doubled' }));
  await assertFails(setDoc(doc(a, 'users/alice/adherence/other'), rec), 'id must be date_key (one record per dose)');
  const ev = { medicine: 'Metformin', status: 'ok', via: 'server', sources: [], recordedBy: 'alice', retrievedAt: ts(), updatedAt: ts() };
  await assertSucceeds(setDoc(doc(a, 'users/alice/evidence/e1'), ev));
  await assertFails(setDoc(doc(a, 'users/alice/evidence/e1'), { ...ev, status: 'not_found' }));
});

test('collections outside users/{uid} are closed', async () => {
  await assertFails(setDoc(doc(db('alice'), 'patients/alice'), { a: 1 }));
  await assertFails(getDoc(doc(db('alice'), 'patients/alice')));
});
