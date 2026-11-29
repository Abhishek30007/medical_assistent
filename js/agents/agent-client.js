// Browser client for the MedPay backend AI API (server/index.mjs).
//
// - health():   GET  /api/health                 -> is the Gemini agent available?
// - ask():      POST /api/agent                  -> grounded answer, evidence, schedule proposal
// - approve():  POST /api/reminders/:id/approve  -> only called from the user's Approve button
// - reject():   POST /api/reminders/:id/reject
// - evidence(): GET  /api/evidence/medicine      -> DailyMed/MedlinePlus via the server
//
// The Gemini key lives only on the server. Nothing here throws: every failure comes back as a
// plain object so the app can fall back to the offline rule-based helper.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Where the backend lives. Same origin by default (npm start serves app + API together).
// A hosted build (GitHub Pages / APK) can point elsewhere with window.MEDPAY_API_BASE or
// localStorage "medpay.apiBase".
export function apiBase() {
  const g = typeof window !== 'undefined' ? window : {};
  let saved = '';
  try { saved = g.localStorage?.getItem('medpay.apiBase') || ''; } catch { /* storage blocked */ }
  return String(g.MEDPAY_API_BASE || saved || '').replace(/\/+$/, '');
}

// Only what the agent needs to answer: no name, phone or caregiver details leave the device.
export function agentContext(state) {
  const p = state?.profile || {};
  return {
    profile: { age: p.age ?? null, conditions: p.conditions || [], meals: p.meals || null },
    medicines: (state?.meds || []).map((m) => ({
      name: m.name, strength: m.strength || null, unit: m.unit || null, times: m.times || null,
      meal: m.meal || null, slots: m.slots || null, verified: m.verified !== false,
    })),
  };
}

// getToken: async () => Firebase ID token or null. Sent as "Authorization: Bearer"; the server verifies it.
export function createAgentClient({ base = '', fetchImpl = globalThis.fetch?.bind(globalThis), timeoutMs = 90000, healthTtlMs = 60000, now = () => Date.now(), getToken = null } = {}) {
  let cached = null;
  let tokenFn = getToken;

  async function call(path, { method = 'GET', body, timeout = timeoutMs } = {}) {
    if (typeof fetchImpl !== 'function') return { ok: false, status: 0, data: null, error: 'offline' };
    let timer;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    try {
      const headers = body ? { 'Content-Type': 'application/json' } : {};
      const token = tokenFn ? await Promise.resolve(tokenFn()).catch(() => null) : null;
      if (token) headers.Authorization = `Bearer ${token}`;
      const pending = fetchImpl(`${base}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl?.signal,
      });
      const timed = new Promise((_, rej) => { timer = setTimeout(() => { ctrl?.abort(); rej(Object.assign(new Error('timeout'), { name: 'TimeoutError' })); }, timeout); });
      const res = await Promise.race([pending, timed]);
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      return { ok: res.ok, status: res.status, data, error: data ? null : 'bad_response' };
    } catch (e) {
      return { ok: false, status: 0, data: null, error: e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'offline' };
    } finally { clearTimeout(timer); }
  }

  const offline = (code) => ({
    status: 'ai_unavailable', code,
    message: code === 'timeout' ? 'The AI helper took too long to answer.' : 'The AI helper cannot be reached right now.',
  });

  return {
    setTokenProvider(fn) { tokenFn = fn; cached = null; },

    async health({ force = false } = {}) {
      if (!force && cached && now() - cached.at < healthTtlMs) return cached.value;
      const r = await call('/api/health', { timeout: 8000 });
      const value = r.ok && r.data?.ok === true
        ? { available: true, gemini: r.data.gemini === true, model: r.data.model || null, reason: r.data.gemini ? null : 'not_configured', auth: r.data.auth || 'off' }
        : { available: false, gemini: false, model: null, reason: r.error || `http_${r.status}`, auth: 'off' };
      cached = { at: now(), value };
      return value;
    },

    async ask({ message, history = [], profile = null, medicines = [], sessionId = null } = {}) {
      const text = String(message || '').trim();
      if (!text) return { status: 'invalid_input', message: 'Type a question first.' };
      const r = await call('/api/agent', { method: 'POST', body: { message: text, history: history.slice(-8), profile, medicines, sessionId } });
      if (r.data && typeof r.data.status === 'string') return r.data;
      if (r.status === 404 || r.status === 401) cached = null;
      return offline(r.error || 'bad_response');
    },

    // confirmedByUser must be true: it is set only by the Approve button handler.
    async approve(proposalId, { confirmedByUser = false } = {}) {
      if (!UUID.test(String(proposalId))) return { status: 'invalid_input', message: 'Unknown schedule proposal.' };
      if (confirmedByUser !== true) return { status: 'approval_required', message: 'Approval must be confirmed by the user.' };
      const r = await call(`/api/reminders/${proposalId}/approve`, { method: 'POST', body: { confirmed_by_user: true }, timeout: 15000 });
      return r.data && typeof r.data.status === 'string' ? r.data : offline(r.error || 'bad_response');
    },

    async reject(proposalId) {
      if (!UUID.test(String(proposalId))) return { status: 'invalid_input', message: 'Unknown schedule proposal.' };
      const r = await call(`/api/reminders/${proposalId}/reject`, { method: 'POST', body: { confirmed_by_user: true }, timeout: 15000 });
      return r.data && typeof r.data.status === 'string' ? r.data : offline(r.error || 'bad_response');
    },

    // Same shape as retrieveForMedicine() so the existing evidence renderer can show it.
    async evidence(name) {
      const n = String(name || '').trim();
      if (!n) return null;
      const r = await call(`/api/evidence/medicine?name=${encodeURIComponent(n)}`, { timeout: 30000 });
      return r.ok && r.data && Array.isArray(r.data.evidence) ? r.data : null;
    },
  };
}

export const agentClient = createAgentClient({ base: apiBase() });
