// Authentication, sessions and caregiver-patient linking for MedPay.
// Uses built-in Node crypto (scrypt password hashing, SHA-256 session tokens).

import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const LINK_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizePhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const candidate = scryptSync(String(password), salt, 64);
  const target = Buffer.from(hash, 'hex');
  return candidate.length === target.length && timingSafeEqual(candidate, target);
}

const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

export function generateLinkCode(db) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const bytes = randomBytes(6);
    let code = 'MP-';
    for (let i = 0; i < 6; i++) code += LINK_ALPHABET[bytes[i] % LINK_ALPHABET.length];
    if (!db.getUserByLinkCode(code)) return code;
  }
  return `MP-${randomBytes(4).toString('hex').toUpperCase()}`;
}

const publicUser = (u) => ({
  id: u.id, phone: u.phone, name: u.name, role: u.role, linkCode: u.link_code || null, createdAt: u.created_at,
});

function createSession(db, userId) {
  const token = randomBytes(32).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  db.createSession({ tokenHash: hashToken(token), userId, expiresAt, now: now.toISOString() });
  return { token, expiresAt };
}

export function register(db, { phone, name, password, role = 'senior', linkCode = null, relation = '' }) {
  const normPhone = normalizePhone(phone);
  if (!normPhone) return { ok: false, status: 400, code: 'invalid_phone', message: 'Enter a valid 10-digit phone number.' };
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2) return { ok: false, status: 400, code: 'invalid_name', message: 'Enter your name (at least 2 characters).' };
  if (String(password || '').length < 6) return { ok: false, status: 400, code: 'weak_password', message: 'Password must be at least 6 characters.' };
  if (!['senior', 'caregiver'].includes(role)) return { ok: false, status: 400, code: 'invalid_role', message: 'Role must be senior or caregiver.' };
  if (db.getUserByPhone(normPhone)) return { ok: false, status: 409, code: 'phone_exists', message: 'An account with this phone number already exists. Sign in instead.' };

  let targetPatient = null;
  if (role === 'caregiver' && linkCode) {
    const cleanCode = String(linkCode).trim().toUpperCase();
    targetPatient = db.getUserByLinkCode(cleanCode);
    if (!targetPatient) return { ok: false, status: 404, code: 'invalid_link_code', message: 'Patient link code not found. Check the code on the senior\'s Profile screen.' };
  }

  const user = db.createUser({
    id: randomUUID(),
    phone: normPhone,
    name: cleanName,
    role,
    passwordHash: hashPassword(password),
    linkCode: role === 'senior' ? generateLinkCode(db) : null,
  });
  if (targetPatient) db.linkCaregiver({ caregiverId: user.id, patientId: targetPatient.id, relation: String(relation || '').trim() });

  const { token, expiresAt } = createSession(db, user.id);
  return {
    ok: true,
    status: 201,
    token,
    expiresAt,
    user: publicUser(user),
    linkedPatients: db.getLinkedPatients(user.id),
    linkedCaregivers: db.getLinkedCaregivers(user.id),
  };
}

export function login(db, { phone, password }) {
  const normPhone = normalizePhone(phone);
  if (!normPhone || !password) return { ok: false, status: 400, code: 'invalid_input', message: 'Enter phone number and password.' };
  const user = db.getUserByPhone(normPhone);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return { ok: false, status: 401, code: 'invalid_credentials', message: 'Phone number or password is incorrect.' };
  }
  if (user.role === 'senior' && !user.link_code) {
    const code = generateLinkCode(db);
    db.setLinkCode(user.id, code);
    user.link_code = code;
  }
  const { token, expiresAt } = createSession(db, user.id);
  return {
    ok: true,
    status: 200,
    token,
    expiresAt,
    user: publicUser(user),
    linkedPatients: db.getLinkedPatients(user.id),
    linkedCaregivers: db.getLinkedCaregivers(user.id),
  };
}

export function extractToken(req) {
  const auth = req.headers?.authorization || '';
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const cookie = req.headers?.cookie || '';
  const m = cookie.match(/(?:^|;\s*)medpay_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

export function logout(db, req) {
  const token = extractToken(req);
  if (token) db.deleteSession(hashToken(token));
  return { ok: true };
}

export function authenticate(db, req) {
  const token = extractToken(req);
  if (!token) return null;
  const sess = db.getSession(hashToken(token));
  if (!sess) return null;
  if (Date.parse(sess.expires_at) <= Date.now()) {
    db.deleteSession(sess.token_hash);
    return null;
  }
  const user = db.getUserById(sess.user_id);
  if (!user) return null;
  return {
    token,
    user: publicUser(user),
    linkedPatients: db.getLinkedPatients(user.id),
    linkedCaregivers: db.getLinkedCaregivers(user.id),
  };
}

export function linkCaregiver(db, caregiverUser, { linkCode, relation = '' }) {
  const cleanCode = String(linkCode || '').trim().toUpperCase();
  if (!cleanCode) return { ok: false, status: 400, message: 'Enter the patient\'s Caregiver Link Code.' };
  const patient = db.getUserByLinkCode(cleanCode);
  if (!patient) return { ok: false, status: 404, message: 'No patient found with that link code.' };
  if (patient.id === caregiverUser.id) return { ok: false, status: 400, message: 'Cannot link an account to itself.' };
  db.linkCaregiver({ caregiverId: caregiverUser.id, patientId: patient.id, relation: String(relation || '').trim() });
  return { ok: true, status: 200, linkedPatients: db.getLinkedPatients(caregiverUser.id), patient: publicUser(patient) };
}

export function resolveTargetPatientId(auth, requestedPatientId) {
  if (!requestedPatientId || requestedPatientId === auth.user.id) {
    if (auth.user.role === 'senior') return { ok: true, patientId: auth.user.id };
    if (auth.linkedPatients.length) return { ok: true, patientId: auth.linkedPatients[0].id };
    return { ok: false, status: 404, message: 'No linked patient found yet. Ask the senior for their Caregiver Link Code.' };
  }
  if (auth.linkedPatients.some((p) => p.id === requestedPatientId)) return { ok: true, patientId: requestedPatientId };
  return { ok: false, status: 403, message: 'You are not linked to this patient.' };
}

export function sessionCookieHeader(token, { clear = false } = {}) {
  if (clear) return 'medpay_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
  return `medpay_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
}
