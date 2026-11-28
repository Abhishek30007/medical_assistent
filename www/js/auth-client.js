// Auth & SQLite sync client for MedPay.
// Keeps localStorage usable offline while syncing user state when signed in.

import { getApiBase } from './agents/agent-client.js';

const AUTH_KEY = 'medpay.auth';

export function getAuth() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(AUTH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setAuth(auth) {
  if (typeof localStorage === 'undefined') return;
  if (!auth) localStorage.removeItem(AUTH_KEY);
  else localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
}

export function clearAuth() {
  setAuth(null);
}

function authHeaders(extra = {}) {
  const auth = getAuth();
  return {
    'Content-Type': 'application/json',
    ...(auth?.token ? { Authorization: `Bearer ${auth.token}` } : {}),
    ...extra,
  };
}

async function callAuth(path, { method = 'GET', body, base, fetchImpl = globalThis.fetch } = {}) {
  const apiBase = base ?? getApiBase();
  const res = await fetchImpl(`${apiBase}${path}`, {
    method,
    headers: authHeaders(),
    credentials: 'include',
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON */ }
  return { ok: res.ok, status: res.status, data };
}

export async function register({ phone, name, password, role = 'senior', linkCode = '', relation = '' }, opts = {}) {
  const r = await callAuth('/api/auth/register', { method: 'POST', body: { phone, name, password, role, linkCode, relation }, ...opts });
  if (!r.ok || !r.data?.token) throw new Error(r.data?.message || `Registration failed (HTTP ${r.status}).`);
  setAuth({ token: r.data.token, user: r.data.user, linkedPatients: r.data.linkedPatients || [], linkedCaregivers: r.data.linkedCaregivers || [] });
  return getAuth();
}

export async function login({ phone, password }, opts = {}) {
  const r = await callAuth('/api/auth/login', { method: 'POST', body: { phone, password }, ...opts });
  if (!r.ok || !r.data?.token) throw new Error(r.data?.message || `Sign in failed (HTTP ${r.status}).`);
  setAuth({ token: r.data.token, user: r.data.user, linkedPatients: r.data.linkedPatients || [], linkedCaregivers: r.data.linkedCaregivers || [] });
  return getAuth();
}

export async function logout(opts = {}) {
  try { await callAuth('/api/auth/logout', { method: 'POST', ...opts }); } catch { /* offline */ }
  clearAuth();
}

export async function fetchMe(opts = {}) {
  const r = await callAuth('/api/auth/me', opts);
  if (r.status === 401) { clearAuth(); return null; }
  if (!r.ok || !r.data?.user) return getAuth();
  const cur = getAuth() || {};
  setAuth({ ...cur, user: r.data.user, linkedPatients: r.data.linkedPatients || [], linkedCaregivers: r.data.linkedCaregivers || [] });
  return getAuth();
}

export async function linkPatient({ linkCode, relation = '' }, opts = {}) {
  const r = await callAuth('/api/auth/link', { method: 'POST', body: { linkCode, relation }, ...opts });
  if (!r.ok || r.data?.status !== 'ok') throw new Error(r.data?.message || 'Could not link patient.');
  const cur = getAuth() || {};
  setAuth({ ...cur, linkedPatients: r.data.linkedPatients || [] });
  return r.data;
}

export async function pullState(patientId = null, opts = {}) {
  const q = patientId ? `?patientId=${encodeURIComponent(patientId)}` : '';
  const r = await callAuth(`/api/state${q}`, opts);
  if (r.status === 401) throw Object.assign(new Error('Session expired'), { status: 401 });
  if (!r.ok || !r.data) throw new Error(r.data?.message || `Could not load synced data (HTTP ${r.status}).`);
  return r.data;
}

export async function pushState(stateObj, patientId = null, opts = {}) {
  const q = patientId ? `?patientId=${encodeURIComponent(patientId)}` : '';
  const r = await callAuth(`/api/state${q}`, { method: 'PUT', body: { state: stateObj }, ...opts });
  if (r.status === 401) throw Object.assign(new Error('Session expired'), { status: 401 });
  if (!r.ok || !r.data) throw new Error(r.data?.message || `Sync failed (HTTP ${r.status}).`);
  return r.data;
}
