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
export const currentUser = () => localUser || fb?.auth.currentUser || null;
const emit = (u) => listeners.forEach((fn) => fn(u));

// ---- local demo accounts (fallback)
// Used when Firebase Authentication is not set up for the project (auth/configuration-not-found),
// a sign-in method is switched off, or Firebase cannot be reached. Accounts live only in this
// browser: email + salted SHA-256 password hash in localStorage. Data is not synced to the cloud.
const FALLBACK_CODES = new Set(['auth/configuration-not-found', 'auth/operation-not-allowed', 'auth/admin-restricted-operation', 'auth/unauthorized-domain', 'auth/internal-error', 'auth/network-request-failed']);
const LOCAL_ACCOUNTS = 'medpay.localAccounts';
const sessionKey = () => `medpay.localSession.${appName}`;
let localUser = null;
const store = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
};
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const makeLocalUser = (uid, email) => ({ uid, email, isLocal: true, displayName: email, getIdToken: async () => null });
export const isLocalUser = (u) => !!u?.isLocal;
function setLocalUser(u) {
  localUser = u;
  store.set(sessionKey(), u ? { uid: u.uid, email: u.email } : null);
  emit(u);
  return u;
}
const authErr = (code) => Object.assign(new Error(code), { code });
async function localSignUp(email, password) {
  const key = email.trim().toLowerCase();
  const accounts = store.get(LOCAL_ACCOUNTS) || {};
  if (accounts[key]) throw authErr('auth/email-already-in-use');
  if (String(password).length < 6) throw authErr('auth/weak-password');
  const uid = `local-${(await sha256(`uid:${key}`)).slice(0, 20)}`;
  accounts[key] = { uid, hash: await sha256(`medpay:${key}:${password}`), createdAt: new Date().toISOString() };
  store.set(LOCAL_ACCOUNTS, accounts);
  return setLocalUser(makeLocalUser(uid, key));
}
async function localSignIn(email, password) {
  const key = email.trim().toLowerCase();
  const acc = (store.get(LOCAL_ACCOUNTS) || {})[key];
  if (!acc) throw authErr('auth/user-not-found');
  if (!acc.hash || acc.hash !== (await sha256(`medpay:${key}:${password}`))) throw authErr('auth/invalid-credential');
  return setLocalUser(makeLocalUser(acc.uid, key));
}
// Mock Google account for the demo when Google sign-in is not available.
async function localGoogle() {
  const key = 'demo.google@medpay.local';
  const accounts = store.get(LOCAL_ACCOUNTS) || {};
  if (!accounts[key]) { accounts[key] = { uid: 'local-google-demo', hash: null, createdAt: new Date().toISOString() }; store.set(LOCAL_ACCOUNTS, accounts); }
  return setLocalUser(makeLocalUser(accounts[key].uid, key));
}
// Runs the Firebase call; falls back to a local account when Firebase auth is unavailable.
async function withFallback(firebaseCall, localCall) {
  let f;
  try { f = await load(); } catch { return localCall(); }
  if (!f) return localCall();
  try { return await firebaseCall(f); } catch (e) {
    if (FALLBACK_CODES.has(e?.code)) { console.warn(`Firebase sign-in unavailable (${e.code}) - using a local demo account on this device`); return localCall(); }
    throw e;
  }
}
function restoreLocalSession() {
  const s = store.get(sessionKey());
  if (s?.uid && !localUser) { localUser = makeLocalUser(s.uid, s.email); emit(localUser); }
}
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
    // A local demo session is not a Firebase session: Firebase reporting "nobody signed in"
    // must not sign the local user out.
    a.onAuthStateChanged(auth, (u) => { if (!u) sync = null; if (!u && localUser) return; if (u) localUser = null; emit(u); });
    restoreLocalSession();
    return fb;
  })().catch((e) => { loading = null; console.warn('Firebase unavailable - offline only', e); restoreLocalSession(); throw e; });
  return loading;
}

export async function signUp(email, password) { return withFallback(async ({ a, auth }) => (await a.createUserWithEmailAndPassword(auth, email, password)).user, () => localSignUp(email, password)); }
export async function signIn(email, password) {
  // A local demo account keeps signing in locally even after Firebase starts working.
  if ((store.get(LOCAL_ACCOUNTS) || {})[email.trim().toLowerCase()]) return localSignIn(email, password);
  return withFallback(async ({ a, auth }) => (await a.signInWithEmailAndPassword(auth, email, password)).user, () => localSignIn(email, password));
}
export async function signInGoogle() { return withFallback(async ({ a, auth }) => (await a.signInWithPopup(auth, new a.GoogleAuthProvider())).user, () => localGoogle()); }
export async function signOut() {
  clearTimeout(pushTimer); sync = null;
  if (localUser) { setLocalUser(null); return; }
  if (fb) await fb.a.signOut(fb.auth);
}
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
  if (isLocalUser(user)) return null; // local demo account: data stays on this device only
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
  if (localUser) {
    // Local demo: no cloud, so show the patient saved in this browser.
    const d = store.get('medpay.v1');
    return d?.profile ? { profile: d.profile, meds: d.meds || [], log: d.log || [], approved: d.agent?.approved || [], settings: d.settings || {} } : null;
  }
  const { f, db } = await load();
  return readPatient({ f, db, patientUid: patientUid.trim() });
}
