// Firebase Authentication + Firestore for the browser app and the caregiver portal.
// The SDK is loaded from Google's CDN only when needed, so the app still opens offline.
// For local testing against the Firebase emulators: localStorage.setItem('medpay.emulator', '1').
import { firebaseConfig } from '../firebase-config.js';
import { createSync, readPatient } from './sync.js';

const V = '10.14.1';
const CDN = (m) => `https://www.gstatic.com/firebasejs/${V}/firebase-${m}.js`;
export const cloudEnabled = !!firebaseConfig.apiKey;
const useEmulator = () => { try { return localStorage.getItem('medpay.emulator') === '1'; } catch { return false; } };

let fb = null;          // { a, f, auth, db }
let loading = null;
let sync = null;
let pushTimer = null;
let lastError = null;
const listeners = new Set();
// The caregiver portal uses its own Firebase app name, so its sign-in is stored separately
// and never replaces the patient's session in the app on the same browser.
let appName = '[DEFAULT]';
export function useAppName(name) { if (!loading) appName = name; }

export const onAuth = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const currentUser = () => fb?.auth.currentUser || null;
export const syncError = () => lastError;

export function load() {
  if (!cloudEnabled) return Promise.resolve(null);
  if (loading) return loading;
  loading = (async () => {
    const [{ initializeApp }, a, f] = await Promise.all([import(CDN('app')), import(CDN('auth')), import(CDN('firestore'))]);
    const app = initializeApp(firebaseConfig, appName);
    const auth = a.getAuth(app);
    const db = f.getFirestore(app);
    if (useEmulator()) {
      a.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      f.connectFirestoreEmulator(db, '127.0.0.1', 8080);
    }
    await a.setPersistence(auth, a.browserLocalPersistence); // stay signed in across restarts
    fb = { a, f, auth, db };
    a.onAuthStateChanged(auth, (u) => { if (!u) sync = null; listeners.forEach((fn) => fn(u)); });
    return fb;
  })().catch((e) => { loading = null; console.warn('Firebase unavailable - offline only', e); throw e; });
  return loading;
}

export async function signUp(email, password) { const { a, auth } = await load(); return (await a.createUserWithEmailAndPassword(auth, email, password)).user; }
export async function signIn(email, password) { const { a, auth } = await load(); return (await a.signInWithEmailAndPassword(auth, email, password)).user; }
export async function signInGoogle() { const { a, auth } = await load(); return (await a.signInWithPopup(auth, new a.GoogleAuthProvider())).user; }
export async function signOut() { clearTimeout(pushTimer); sync = null; if (fb) await fb.a.signOut(fb.auth); }
// Fresh ID token for backend requests (the server verifies it with the Firebase Admin SDK).
export async function idToken() { const u = currentUser(); return u ? u.getIdToken() : null; }

export function authError(e) {
  const m = {
    'auth/invalid-credential': 'Wrong email or password', 'auth/wrong-password': 'Wrong email or password', 'auth/user-not-found': 'No account with that email - create one',
    'auth/invalid-email': 'That email looks wrong', 'auth/email-already-in-use': 'An account with this email exists - sign in instead',
    'auth/weak-password': 'Password needs at least 6 characters', 'auth/network-request-failed': 'No internet connection',
    'auth/too-many-requests': 'Too many tries - wait a minute', 'auth/popup-closed-by-user': 'Google sign-in was closed',
    'auth/operation-not-allowed': 'This sign-in method is not turned on in Firebase yet', 'auth/unauthorized-domain': 'This website is not allowed in Firebase Authentication settings yet',
  };
  return m[e?.code] || (e?.code ? `Sign-in failed (${e.code})` : 'Could not reach Firebase - check your internet');
}

// ---- data sync (patient app)
// Loads the user's data. Returns the stored data, or null for a new account.
export async function startSync(user) {
  const { f, db } = await load();
  sync = createSync({ f, db, uid: user.uid, email: user.email });
  return sync.pull();
}
export function prime(state, doses) { sync?.prime(state, doses); }
// Debounced push after local changes. Failed writes are retried on the next change.
export function schedulePush(getState, getDoses) {
  if (!sync) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    const s = sync; if (!s) return;
    try { await s.push(getState(), getDoses()); lastError = null; }
    catch (e) { lastError = e; console.warn('Cloud save failed - will retry', e); }
  }, 600);
}
export async function recordEvidence(name, result) {
  if (!sync) return;
  try { await sync.recordEvidence(name, result); } catch (e) { console.warn('Evidence record not saved', e); }
}

// ---- caregiver portal
export async function readPatientData(patientUid) {
  const { f, db } = await load();
  return readPatient({ f, db, patientUid: patientUid.trim() });
}
