// Firebase Auth + Firestore sync. Local store stays the source for the UI (offline-first);
// this module mirrors it to  patients/{patientUid}  and applies changes made on other devices.
//   - Patient app  : signs in, owns  patients/{ownUid}
//   - Caregiver portal : signs in, joins a patient by their code (= patient uid), then reads/writes the same doc
// The Firebase SDK is loaded lazily from the CDN, so if it is unreachable the app still works offline.
import { firebaseConfig } from './firebase-config.js';
import { state, applyRemote, setSyncHook } from './store.js';

const V = '10.14.1';
const CDN = (m) => `https://www.gstatic.com/firebasejs/${V}/firebase-${m}.js`;
export const cloudEnabled = !!firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith('YOUR_');

// Synced on purpose: no PIN / biometric credential and no per-device snooze ever leaves the phone.
const SYNC_KEYS = ['profile', 'meds', 'log', 'reports', 'suggestions', 'mealsLogged', 'settings'];
const view = (k) => (k === 'settings' ? { escalation: state.settings.escalation, escalateAfter: state.settings.escalateAfter } : state[k]);
const clone = (v) => JSON.parse(JSON.stringify(v ?? null));

let fb = null, user = null, pid = null, owner = false, synced = false, unsub = null, attached = null, timer = null;
let creating = false, failed = false;
let last = {};
const subs = new Set();
export const onChange = (fn) => { subs.add(fn); return () => subs.delete(fn); };
const emit = () => subs.forEach((f) => f());
export const getUser = () => user;
export const getPid = () => pid;
export const hasError = () => failed;

export async function initCloud(role = 'patient') {
  if (!cloudEnabled) return false;
  try {
    const [a, f] = await Promise.all([import(CDN('auth')), import(CDN('firestore'))]);
    const { initializeApp } = await import(CDN('app'));
    const app = initializeApp(firebaseConfig);
    const auth = a.getAuth(app);
    const db = f.initializeFirestore(app, { localCache: f.persistentLocalCache({ tabManager: f.persistentMultipleTabManager() }) });
    fb = { a, f, auth, db, role };
    setSyncHook(schedule);
    a.onAuthStateChanged(auth, async (u) => {
      user = u;
      if (!u) { detach(); emit(); return; }
      const target = role === 'caregiver' ? localStorage.getItem('medpay.pid') : u.uid;
      if (target) await attach(target, role !== 'caregiver');
      emit();
    });
    return true;
  } catch (e) { console.warn('Cloud unavailable - running offline only', e); return false; }
}

export const signUp = (email, pw) => fb.a.createUserWithEmailAndPassword(fb.auth, email, pw);
export const signIn = (email, pw) => fb.a.signInWithEmailAndPassword(fb.auth, email, pw);
export const attachOwner = () => attach(user.uid, true);
export async function signOutUser() {
  detach(); localStorage.removeItem('medpay.pid');
  if (fb) await fb.a.signOut(fb.auth);
}
export function authError(e) {
  const m = { 'auth/invalid-credential': 'Wrong email or password', 'auth/invalid-email': 'That email looks wrong', 'auth/email-already-in-use': 'Account exists - use Sign in', 'auth/weak-password': 'Password needs 6+ characters', 'auth/network-request-failed': 'No internet connection', 'auth/too-many-requests': 'Too many tries - wait a minute' };
  return m[e.code] || (e.code ? `Sign-in failed (${e.code})` : e.message);
}

// Caregiver joins a patient: adds own uid to caregiverUids (allowed by firestore.rules), then syncs.
export async function joinPatient(code) {
  code = code.trim();
  if (!code) throw new Error('Enter the patient code');
  try { await fb.f.updateDoc(fb.f.doc(fb.db, 'patients', code), { caregiverUids: fb.f.arrayUnion(user.uid) }); }
  catch (e) { throw new Error(e.code === 'not-found' ? 'No patient with that code' : 'Could not join - check the code'); }
  localStorage.setItem('medpay.pid', code);
  await attach(code, false);
  emit();
}

function detach() { unsub?.(); unsub = null; attached = null; pid = null; synced = false; last = {}; clearTimeout(timer); }

function attach(id, isOwner) {
  if (attached && pid === id) return attached;
  detach();
  pid = id; owner = isOwner;
  const ref = fb.f.doc(fb.db, 'patients', id);
  attached = new Promise((resolve) => {
    let first = true;
    const done = () => { if (first) { first = false; resolve(); } emit(); };
    unsub = fb.f.onSnapshot(ref, (snap) => {
      failed = false;
      if (!snap.exists()) {
        if (snap.metadata.fromCache) return;           // not confirmed by the server yet - never overwrite on a cache miss
        if (owner) { creating = true; synced = true; flush(); }
      } else if (!snap.metadata.hasPendingWrites) {
        const d = snap.data(), patch = {};
        for (const k of SYNC_KEYS) {
          if (!(k in d)) continue;
          const j = JSON.stringify(d[k]);
          if (j !== last[k]) { last[k] = j; patch[k] = k === 'settings' ? { ...state.settings, ...d[k] } : d[k]; }
        }
        synced = true;
        if (Object.keys(patch).length) applyRemote(patch);
      }
      done();
    }, (err) => { console.warn('Firestore listen error', err); failed = true; done(); });
  });
  return attached;
}

function schedule() { if (!fb || !pid || !synced) return; clearTimeout(timer); timer = setTimeout(flush, 400); }

async function flush() {
  if (!fb || !pid || !synced) return;
  const data = {};
  for (const k of SYNC_KEYS) { const v = clone(view(k)), j = JSON.stringify(v); if (j !== last[k]) { data[k] = v; last[k] = j; } }
  if (!Object.keys(data).length && !creating) return;
  data.updatedAt = fb.f.serverTimestamp();
  if (creating) { data.ownerUid = user.uid; data.caregiverUids = []; }
  try { await fb.f.setDoc(fb.f.doc(fb.db, 'patients', pid), data, { merge: true }); creating = false; failed = false; }
  catch (e) { console.warn('Sync failed', e); Object.keys(data).forEach((k) => delete last[k]); failed = true; emit(); }
}
