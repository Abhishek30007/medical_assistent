// Firebase ID-token verification for the API (Firebase Admin SDK).
// The uid always comes from a verified token, never from the request body.
//
// Config (environment):
//   FIREBASE_PROJECT_ID   turns verification on (e.g. medicalassistent-3d9b0)
//   MEDPAY_AUTH           required (default when a project id is set) | optional | off
//   FIREBASE_AUTH_EMULATOR_HOST  set by the emulator: tokens from the local Auth emulator are accepted
// verifyIdToken needs only the project id (Google's public keys are fetched by the SDK);
// no service-account key is needed or stored for this.

export function authConfig(env = process.env) {
  const projectId = env.FIREBASE_PROJECT_ID || env.GCLOUD_PROJECT || '';
  const mode = ['required', 'optional', 'off'].includes(env.MEDPAY_AUTH) ? env.MEDPAY_AUTH : projectId ? 'required' : 'off';
  return { projectId, mode: projectId ? mode : 'off' };
}

export function createAuthVerifier({ projectId, mode = 'required', verifyImpl } = {}) {
  let verify = verifyImpl || null;
  async function verifier() {
    if (verify) return verify;
    const { initializeApp, getApps } = await import('firebase-admin/app');
    const { getAuth } = await import('firebase-admin/auth');
    const app = getApps().find((a) => a.name === 'medpay-auth') || initializeApp({ projectId }, 'medpay-auth');
    const auth = getAuth(app);
    verify = (token) => auth.verifyIdToken(token, true); // true: also rejects revoked sessions
    return verify;
  }

  // Returns { uid, email } | null (no token, auth optional). Throws { status: 401 } on a bad or missing token.
  async function authenticate(req) {
    if (mode === 'off') return null;
    const h = String(req.headers.authorization || '');
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!token) {
      if (mode === 'optional') return null;
      throw Object.assign(new Error('Sign in to use this feature.'), { status: 401, code: 'sign_in_required' });
    }
    try {
      const d = await (await verifier())(token);
      return { uid: d.uid, email: d.email || null };
    } catch {
      throw Object.assign(new Error('Your sign-in has expired - please sign in again.'), { status: 401, code: 'invalid_token' });
    }
  }

  return { mode, authenticate };
}
