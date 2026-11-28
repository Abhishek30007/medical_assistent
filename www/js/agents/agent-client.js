// Browser/app client for the MedPay backend (/api/health, /api/agent, /api/reminders, /api/evidence).
// Works in both browser and Node unit tests (guards localStorage/window access).

const API_BASE_KEY = 'medpay.apiBase';

export function getApiBase() {
  try {
    if (typeof localStorage === 'undefined') return '';
    return String(localStorage.getItem(API_BASE_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setApiBase(url) {
  const clean = String(url || '').trim().replace(/\/+$/, '');
  if (clean && !/^https?:\/\//i.test(clean)) throw new Error('Server URL must start with http:// or https://');
  if (typeof localStorage !== 'undefined') {
    if (clean) localStorage.setItem(API_BASE_KEY, clean);
    else localStorage.removeItem(API_BASE_KEY);
  }
  return clean;
}

async function fetchJson(url, opts = {}, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  if (!fetchImpl) return { ok: false, status: 0, networkError: true, data: null };
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, { ...opts, signal: ctrl?.signal });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* non-JSON body */ }
    return { ok: res.ok, status: res.status, networkError: false, data };
  } catch (e) {
    return { ok: false, status: 0, networkError: true, timeout: e?.name === 'AbortError', data: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkHealth({ base, fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {}) {
  const apiBase = base ?? getApiBase();
  const r = await fetchJson(`${apiBase}/api/health`, { method: 'GET' }, { fetchImpl, timeoutMs });
  if (!r.ok || !r.data || typeof r.data.ok !== 'boolean') {
    return { ok: false, gemini: false, auth: false, db: false, offline: r.networkError };
  }
  return r.data;
}

export async function askAgent({ message, history = [], profile, medicines = [], image = null, sessionId = null }, { base, fetchImpl = globalThis.fetch, timeoutMs = 60000 } = {}) {
  const apiBase = base ?? getApiBase();
  const r = await fetchJson(`${apiBase}/api/agent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, history, profile, medicines, image, sessionId }),
  }, { fetchImpl, timeoutMs });
  if (r.networkError) {
    return {
      status: 'ai_unavailable',
      code: r.timeout ? 'timeout' : 'offline',
      message: r.timeout ? 'The AI server took too long to respond.' : 'Cannot reach the MedPay AI server right now.',
    };
  }
  if (!r.data) {
    return { status: 'ai_unavailable', code: 'bad_response', message: `AI server returned HTTP ${r.status}.` };
  }
  return r.data;
}

export async function approveReminderProposal(id, { base, fetchImpl = globalThis.fetch } = {}) {
  const apiBase = base ?? getApiBase();
  const r = await fetchJson(`${apiBase}/api/reminders/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmed_by_user: true }),
  }, { fetchImpl });
  if (r.networkError || !r.data) return { status: 'unavailable', message: 'Could not reach the server to approve this schedule.' };
  return r.data;
}

export async function rejectReminderProposal(id, { base, fetchImpl = globalThis.fetch } = {}) {
  const apiBase = base ?? getApiBase();
  const r = await fetchJson(`${apiBase}/api/reminders/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmed_by_user: true }),
  }, { fetchImpl });
  if (r.networkError || !r.data) return { status: 'unavailable', message: 'Could not reach the server.' };
  return r.data;
}

export async function fetchMedicineEvidence(name, { base, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const apiBase = base ?? getApiBase();
  const r = await fetchJson(`${apiBase}/api/evidence/medicine?name=${encodeURIComponent(name)}`, { method: 'GET' }, { fetchImpl, timeoutMs });
  if (!r.ok || !r.data || !Array.isArray(r.data.evidence)) return null;
  return r.data;
}
