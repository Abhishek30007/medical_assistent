// Firebase Authentication, Firestore storage through MedPay's sync code, and the backend's
// ID-token check - all against the local Firebase emulators (no real project is touched).
// Run with: npm run test:firebase
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import * as f from 'firebase/firestore';
import { createSync, readPatient } from '../../www/js/cloud/sync.js';
import { buildSchedule } from '../../www/js/schedule.js';
import { createApp } from '../../server/index.mjs';
import { createAuthVerifier } from '../../server/auth.mjs';
import { proposeSchedule, getProposal, _resetProposals } from '../../server/reminders.mjs';

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-medpay';
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const [FS_HOST, FS_PORT] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST; // firebase-admin then accepts emulator tokens

const apps = [];
function client(name) {
  const app = initializeApp({ apiKey: 'demo-key', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, name);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
  const db = f.getFirestore(app);
  f.connectFirestoreEmulator(db, FS_HOST, Number(FS_PORT));
  return { app, auth, db };
}

const run = Date.now().toString(36);
const email = (who) => `${who}.${run}@example.com`;
const profile = { name: 'Asha Verma', age: 70, conditions: ['diabetes'], meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:00' }, language: 'en', mode: 'senior' };
const meds = () => [
  { id: 'm1', medId: 'metformin', name: 'Metformin', strength: 500, times: 2, meal: 'after', stock: 20, addedVia: 'typed' },
  { id: 'm2', medId: 'amlodipine', name: 'Amlodipine', strength: 5, times: 1, meal: 'any', stock: 30, addedVia: 'rx-scan', verified: false },
];
const stateOf = (o = {}) => ({ profile, settings: { escalation: true, escalateAfter: 45, biometric: { kind: 'pin', hash: 'x' } }, meds: meds(), log: [{ key: 'm1@morning', entryId: 'm1', date: '2026-11-29', status: 'taken', at: '2026-11-29T08:20:00.000Z', via: 'tap' }, { key: 'm1@night', entryId: 'm1', date: '2026-11-28', status: 'missed', at: '2026-11-28T21:00:00.000Z', via: 'auto' }], agent: { approved: [{ proposalId: '3f0c6c1e-8a51-4c47-9d0e-6a3b7b1d2e01', at: '2026-11-29T07:00:00.000Z', schedule: [{ name: 'Metformin', strength: '500', slot: 'morning', time: '08:15', food: 'after' }], excluded: [] }] }, caregivers: [], ...o });
const doses = (s) => buildSchedule(s.meds, s.profile);

let A, B, C, alice, bob, carol;
before(async () => {
  A = client('alice'); B = client('bob'); C = client('carol');
});
after(async () => { for (const a of apps) await deleteApp(a).catch(() => {}); });

// ---------------------------------------------------------------- authentication
test('signup gives each user a unique Firebase uid; the same email cannot sign up twice', async () => {
  alice = (await createUserWithEmailAndPassword(A.auth, email('alice'), 'secret-123')).user;
  bob = (await createUserWithEmailAndPassword(B.auth, email('bob'), 'secret-456')).user;
  carol = (await createUserWithEmailAndPassword(C.auth, email('carol'), 'secret-789')).user;
  assert.ok(alice.uid && bob.uid && carol.uid);
  assert.equal(new Set([alice.uid, bob.uid, carol.uid]).size, 3);
  await assert.rejects(createUserWithEmailAndPassword(B.auth, email('alice'), 'whatever1'), (e) => e.code === 'auth/email-already-in-use');
});

test('login works with the right password only; logout ends the session', async () => {
  const X = client('login-check');
  await assert.rejects(signInWithEmailAndPassword(X.auth, email('alice'), 'wrong-pass'), (e) => /auth\/(invalid-credential|wrong-password)/.test(e.code));
  const u = (await signInWithEmailAndPassword(X.auth, email('alice'), 'secret-123')).user;
  assert.equal(u.uid, alice.uid, 'the same account comes back');
  assert.ok(await u.getIdToken(), 'a signed-in user gets an ID token');
  await signOut(X.auth);
  assert.equal(X.auth.currentUser, null);
});

// ---------------------------------------------------------------- Firestore through MedPay's sync code
test('the app\'s data is stored in Firestore and read back the same', async () => {
  const sync = createSync({ f, db: A.db, uid: alice.uid, email: email('alice') });
  assert.equal(await sync.pull(), null, 'a new account has no cloud data');
  const s = stateOf();
  const r = await sync.push(s, doses(s));
  assert.ok(r.written >= 6);
  const again = await sync.push(s, doses(s));
  assert.deepEqual(again, { written: 0, deleted: 0 }, 'nothing is re-sent when nothing changed');

  const fresh = createSync({ f, db: A.db, uid: alice.uid });
  const back = await fresh.pull();
  assert.equal(back.profile.name, 'Asha Verma');
  assert.deepEqual(back.meds.map((m) => [m.id, m.strength, m.times, m.verified]).sort(), [['m1', 500, 2, true], ['m2', 5, undefined, false]]);
  assert.deepEqual(back.log.map((l) => l.status).sort(), ['missed', 'taken']);
  assert.equal(back.approved[0].proposalId, '3f0c6c1e-8a51-4c47-9d0e-6a3b7b1d2e01');
  const user = (await f.getDoc(f.doc(A.db, `users/${alice.uid}`))).data();
  assert.doesNotMatch(JSON.stringify(user), /biometric|hash/, 'the PIN never leaves the device');
  assert.ok(user.updatedAt instanceof f.Timestamp, 'server timestamp stored');
});

test('approved schedules are saved; reminders exist only for the confirmed medicine', async () => {
  const sched = await f.getDoc(f.doc(A.db, `users/${alice.uid}/schedules/3f0c6c1e-8a51-4c47-9d0e-6a3b7b1d2e01`));
  assert.equal(sched.data().status, 'approved');
  assert.equal(sched.data().approvedBy, alice.uid);
  assert.ok(sched.data().approvedAt instanceof f.Timestamp);
  const rem = (await f.getDocs(f.collection(A.db, `users/${alice.uid}/reminders`))).docs.map((d) => d.id).sort();
  assert.deepEqual(rem, ['m1_morning', 'm1_night'], 'the unverified scanned Amlodipine has no reminder');
  const rx = (await f.getDoc(f.doc(A.db, `users/${alice.uid}/prescriptions/m2`))).data();
  assert.deepEqual([rx.status, rx.verifiedBy, rx.timesPerDay], ['unverified', null, 'unknown']);
});

test('an unverified prescription cannot create a reminder even when the app is bypassed', async () => {
  await assert.rejects(f.setDoc(f.doc(A.db, `users/${alice.uid}/reminders/m2_morning`), { medicineId: 'm2', name: 'Amlodipine', strength: 5, slot: 'morning', time: '08:00', meal: 'any', scheduleId: null, active: true, updatedBy: alice.uid, updatedAt: f.serverTimestamp() }), (e) => e.code === 'permission-denied');
});

test('confirming the scanned medicine creates its reminder; deleting a medicine removes its reminders', async () => {
  const sync = createSync({ f, db: A.db, uid: alice.uid, email: email('alice') });
  await sync.pull();
  let s = stateOf();
  sync.prime(s, doses(s));
  s = stateOf({ meds: meds().map((m) => (m.id === 'm2' ? { ...m, verified: true } : m)) });
  await sync.push(s, doses(s));
  let rem = (await f.getDocs(f.collection(A.db, `users/${alice.uid}/reminders`))).docs.map((d) => d.id).sort();
  assert.ok(rem.some((id) => id.startsWith('m2_')), 'Amlodipine reminder created after confirmation');
  const rx = (await f.getDoc(f.doc(A.db, `users/${alice.uid}/prescriptions/m2`))).data();
  assert.deepEqual([rx.status, rx.verifiedBy], ['verified', alice.uid], 'who verified is recorded');
  s = { ...s, meds: s.meds.filter((m) => m.id !== 'm2') };
  const r = await sync.push(s, doses(s));
  assert.ok(r.deleted >= 2);
  rem = (await f.getDocs(f.collection(A.db, `users/${alice.uid}/reminders`))).docs.map((d) => d.id).sort();
  assert.deepEqual(rem, ['m1_morning', 'm1_night']);
  // pushing the same approved schedule again does not try to edit it (write-once)
  const again = await createSync({ f, db: A.db, uid: alice.uid, email: email('alice') });
  await again.pull();
  await again.push(s, doses(s));
});

test('evidence lookups are stored as history', async () => {
  const sync = createSync({ f, db: A.db, uid: alice.uid });
  await sync.recordEvidence('Metformin', { status: 'ok', via: 'server', evidence: [{ sourceName: 'DailyMed', title: 'METFORMIN label', url: 'https://dailymed.nlm.nih.gov/x', retrievedAt: '2026-11-29T00:00:00Z', passage: 'p' }] });
  const ev = (await f.getDocs(f.collection(A.db, `users/${alice.uid}/evidence`))).docs.map((d) => d.data());
  assert.equal(ev.length, 1);
  assert.equal(ev[0].sources[0].sourceName, 'DailyMed');
  assert.ok(ev[0].retrievedAt instanceof f.Timestamp);
});

test('another user cannot read Alice\'s records', async () => {
  await assert.rejects(createSync({ f, db: B.db, uid: alice.uid }).pull(), (e) => e.code === 'permission-denied');
  await assert.rejects(f.getDocs(f.collection(B.db, `users/${alice.uid}/medicines`)), (e) => e.code === 'permission-denied');
});

test('a caregiver sees nothing until authorised, then can read but not change records', async () => {
  await assert.rejects(readPatient({ f, db: C.db, patientUid: alice.uid }), (e) => e.code === 'permission-denied');
  const sync = createSync({ f, db: A.db, uid: alice.uid, email: email('alice') });
  await sync.pull();
  const s0 = stateOf({ meds: meds().filter((m) => m.id !== 'm2') });
  sync.prime(s0, doses(s0));
  const s = { ...s0, caregivers: [{ uid: carol.uid, label: 'Carol' }] };
  await sync.push(s, doses(s));
  const seen = await readPatient({ f, db: C.db, patientUid: alice.uid });
  assert.equal(seen.profile.name, 'Asha Verma');
  assert.ok(seen.meds.length >= 1);
  await assert.rejects(f.setDoc(f.doc(C.db, `users/${alice.uid}/medicines/m1`), { name: 'Changed' }, { merge: true }), (e) => e.code === 'permission-denied');
  // Bob was never authorised
  await assert.rejects(readPatient({ f, db: B.db, patientUid: alice.uid }), (e) => e.code === 'permission-denied');
  // Alice removes Carol: access ends
  const s2 = { ...s, caregivers: [] };
  await sync.push(s2, doses(s2));
  await assert.rejects(readPatient({ f, db: C.db, patientUid: alice.uid }), (e) => e.code === 'permission-denied');
});

// ---------------------------------------------------------------- backend token verification (Firebase Admin SDK)
async function withServer(fn) {
  const server = createApp({ config: { port: 0, maxBodyBytes: 1e6, cacheDir: new URL('../../server/.cache/test/', import.meta.url), gemini: { enabled: false, model: 'x', visionModel: 'x', maxToolSteps: 2 } }, auth: createAuthVerifier({ projectId: PROJECT, mode: 'required' }), log: () => {} });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await fn(base); } finally { server.close(); }
}
const post = (base, path, body, token) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

test('the backend rejects requests without a valid Firebase ID token', async () => {
  await withServer(async (base) => {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.auth, 'required');
    let r = await post(base, '/api/agent', { message: 'hi' });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).code, 'sign_in_required');
    r = await post(base, '/api/agent', { message: 'hi' }, 'not-a-real-token');
    assert.equal(r.status, 401);
    assert.equal((await r.json()).code, 'invalid_token');
    // a real token from the Auth emulator passes the check (then 503: no Gemini key in tests)
    r = await post(base, '/api/agent', { message: 'hi' }, await alice.getIdToken());
    assert.equal(r.status, 503);
  });
});

test('only the user who received a schedule proposal can approve it', async () => {
  _resetProposals();
  const p = proposeSchedule({ medicines: [], vault: [{ name: 'Metformin', strength: 500, times: 1, meal: 'after', verified: true }], profile });
  getProposal(p.id).ownerUid = alice.uid;
  await withServer(async (base) => {
    let r = await post(base, `/api/reminders/${p.id}/approve`, { confirmed_by_user: true });
    assert.equal(r.status, 401, 'no token');
    r = await post(base, `/api/reminders/${p.id}/approve`, { confirmed_by_user: true }, await bob.getIdToken());
    assert.equal(r.status, 404, 'another user cannot see or approve it');
    r = await post(base, `/api/reminders/${p.id}/approve`, { confirmed_by_user: true }, await alice.getIdToken());
    assert.equal(r.status, 200);
    assert.equal((await r.json()).status, 'approved');
  });
});
