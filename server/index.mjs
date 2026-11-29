// MedPay backend: serves the web app from ./www and the AI API under /api.
// Start with `npm start` (loads .env). The Gemini key never leaves this process.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, redact } from './config.mjs';
import { createGeminiClient } from './gemini.mjs';
import { createTools } from './tools.mjs';
import { runAgent } from './agent.mjs';
import { extractPrescription } from './prescription.mjs';
import { approveProposal, rejectProposal, getProposal } from './reminders.mjs';
import { authConfig, createAuthVerifier } from './auth.mjs';
import { retrieveForMedicine } from '../www/js/agents/retrieval.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'www');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.gz': 'application/gzip' };

export function createApp({ config = loadConfig(), gemini, fetchImpl = globalThis.fetch, log = console.log, auth = createAuthVerifier(authConfig()) } = {}) {
  let client = gemini;
  if (!client && config.gemini.enabled) client = createGeminiClient(config.gemini);
  const tools = createTools({ fetchImpl, cacheDir: config.cacheDir, gemini: client, visionModel: config.gemini.visionModel });
  const allowed = new Set(String(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean));

  // simple per-IP rate limit for the AI routes (protects the API key's quota)
  const hits = new Map();
  const limited = (ip, max = 40, windowMs = 10 * 60 * 1000) => {
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
    arr.push(now); hits.set(ip, arr);
    return arr.length > max;
  };

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  async function readJson(req) {
    let size = 0; const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > config.maxBodyBytes) throw Object.assign(new Error('Request body too large'), { status: 413 });
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
  }

  async function api(req, res, url) {
    const origin = req.headers.origin;
    const cors = origin && allowed.has(origin) ? { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' } : {};
    if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' }); return res.end(); }
    const ip = req.socket.remoteAddress || 'local';
    const p = url.pathname;

    if (p === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true, gemini: !!client, model: client ? config.gemini.model : null, vision_model: client ? config.gemini.visionModel : null, auth: auth.mode }, cors);

    if (p === '/api/evidence/medicine' && req.method === 'GET') {
      const r = await retrieveForMedicine(url.searchParams.get('name') || '', { fetchImpl });
      return send(res, 200, r, cors);
    }

    // Every route below acts for a user: the Firebase ID token is verified first (401 otherwise).
    let user = null;
    if (p === '/api/agent' || p === '/api/prescription/extract' || p.startsWith('/api/reminders/')) {
      try { user = await auth.authenticate(req); }
      catch (e) { return send(res, 401, { status: 'ai_unavailable', code: e.code || 'sign_in_required', message: e.message }, cors); }
    }
    // A proposal belongs to the user who asked for it; other users get "not found".
    const ownsProposal = (pr) => !pr || !pr.ownerUid || pr.ownerUid === user?.uid;

    if (p === '/api/agent' && req.method === 'POST') {
      if (limited(user?.uid || ip)) return send(res, 429, { status: 'rate_limited', message: 'Too many requests - please wait a few minutes.' }, cors);
      const body = await readJson(req);
      if (!client) return send(res, 503, { status: 'ai_unavailable', code: 'not_configured', message: 'GEMINI_API_KEY is not set on the server.' }, cors);
      const out = await runAgent({ message: body.message, history: body.history, profile: body.profile, medicines: body.medicines, image: body.image || null, sessionId: body.sessionId }, { gemini: client, tools, maxToolSteps: config.gemini.maxToolSteps, log });
      if (out.proposal?.id && user) { const pr = getProposal(out.proposal.id); if (pr) pr.ownerUid = user.uid; }
      return send(res, out.status === 'ok' ? 200 : out.status === 'invalid_input' ? 400 : 502, out, cors);
    }

    if (p === '/api/prescription/extract' && req.method === 'POST') {
      if (limited(user?.uid || ip)) return send(res, 429, { status: 'rate_limited', message: 'Too many requests - please wait a few minutes.' }, cors);
      const body = await readJson(req);
      const out = await extractPrescription(body.image, { gemini: client, model: config.gemini.visionModel });
      return send(res, out.status === 'ok' ? 200 : out.status === 'invalid_image' ? 400 : 503, out, cors);
    }

    const m = p.match(/^\/api\/reminders\/([0-9a-f-]{36})\/(approve|reject)$/);
    if (m && req.method === 'POST') {
      const body = await readJson(req);
      // The approval must come from the user's explicit action in the app.
      if (body.confirmed_by_user !== true) return send(res, 400, { status: 'approval_required', message: 'Approval must be confirmed by the user.' }, cors);
      if (!ownsProposal(getProposal(m[1]))) return send(res, 404, { status: 'not_found' }, cors);
      const out = m[2] === 'approve' ? approveProposal(m[1]) : rejectProposal(m[1]);
      return send(res, out.status === 'not_found' ? 404 : 200, out, cors);
    }
    if (p.startsWith('/api/reminders/') && req.method === 'GET') {
      const pr = getProposal(p.split('/')[3]);
      return pr && ownsProposal(pr) ? send(res, 200, { id: pr.id, status: pr.status, schedule: pr.schedule, excluded: pr.excluded }, cors) : send(res, 404, { status: 'not_found' }, cors);
    }
    return send(res, 404, { status: 'not_found' }, cors);
  }

  async function staticFile(req, res, url) {
    const rel = decodeURIComponent(url.pathname);
    const file = path.normalize(path.join(ROOT, rel === '/' ? 'index.html' : rel));
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch { res.writeHead(404); res.end('Not found'); }
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const started = Date.now();
    try {
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else await staticFile(req, res, url);
    } catch (e) {
      send(res, e.status || 500, { status: 'error', message: redact(e.status ? e.message : 'Server error') });
    } finally {
      if (url.pathname.startsWith('/api/')) log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const config = loadConfig();
  createApp({ config }).listen(config.port, () => {
    console.log(`MedPay running at http://localhost:${config.port}  (caregiver portal: /portal.html)`);
    console.log(config.gemini.enabled ? `Gemini agent: ON (model ${config.gemini.model})` : 'Gemini agent: OFF - set GEMINI_API_KEY in .env to enable');
    const a = authConfig();
    console.log(a.mode === 'off' ? 'Firebase token check: OFF - set FIREBASE_PROJECT_ID in .env to require sign-in for AI routes' : `Firebase token check: ${a.mode.toUpperCase()} (project ${a.projectId})`);
  });
}
