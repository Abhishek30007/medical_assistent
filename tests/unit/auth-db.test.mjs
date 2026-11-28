// Unit tests for SQLite persistence, user authentication, caregiver linking and sync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/index.mjs';

async function withServer(fn) {
  const app = createApp({ dbPath: ':memory:', gemini: null });
  await new Promise((r) => app.listen(0, r));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((r) => app.close(r));
  }
}

async function req(url, method = 'GET', body, token) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

test('register, login, duplicate phone rejection, and logout', async () => {
  await withServer(async (base) => {
    const r1 = await req(`${base}/api/auth/register`, 'POST', { phone: '+91 98765 43210', name: 'Ramesh', password: 'secret123', role: 'senior' });
    assert.equal(r1.status, 201);
    assert.ok(r1.body.token);
    assert.match(r1.body.user.linkCode, /^MP-[A-Z0-9]{6}$/);

    const dup = await req(`${base}/api/auth/register`, 'POST', { phone: '9876543210', name: 'Ramesh 2', password: 'secret123', role: 'senior' });
    assert.equal(dup.status, 409);

    const badLogin = await req(`${base}/api/auth/login`, 'POST', { phone: '9876543210', password: 'wrongpassword' });
    assert.equal(badLogin.status, 401);

    const goodLogin = await req(`${base}/api/auth/login`, 'POST', { phone: '9876543210', password: 'secret123' });
    assert.equal(goodLogin.status, 200);
    const token = goodLogin.body.token;

    const me = await req(`${base}/api/auth/me`, 'GET', undefined, token);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.phone, '9876543210');

    await req(`${base}/api/auth/logout`, 'POST', {}, token);
    const meAfter = await req(`${base}/api/auth/me`, 'GET', undefined, token);
    assert.equal(meAfter.status, 401);
  });
});

test('SQLite state persistence and caregiver linking/access control', async () => {
  await withServer(async (base) => {
    const senior = await req(`${base}/api/auth/register`, 'POST', { phone: '9000000001', name: 'Ramesh', password: 'password1', role: 'senior' });
    const cg = await req(`${base}/api/auth/register`, 'POST', { phone: '9000000002', name: 'Amit', password: 'password2', role: 'caregiver' });
    const stranger = await req(`${base}/api/auth/register`, 'POST', { phone: '9000000003', name: 'Stranger', password: 'password3', role: 'caregiver' });

    const sampleState = {
      profile: { name: 'Ramesh', age: 72, conditions: ['diabetes'], meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:30' } },
      meds: [{ id: 'med1', medId: 'metformin', name: 'Metformin', strength: 500, times: 2, meal: 'after', verified: true }],
      log: [{ key: 'med1@morning', entryId: 'med1', date: '2026-11-29', status: 'taken', at: '2026-11-29T08:15:00Z', via: 'tap' }],
      approvedSchedules: [{ id: 'p1', approvedAt: '2026-11-29T07:00:00Z', schedule: [{ name: 'Metformin', time: '08:15' }] }],
      agentWarnings: [{ text: 'Check kidney function', level: 'caution', status: 'verified' }],
      reports: [{ type: 'rx-escalation', date: '2026-11-29', at: '2026-11-29T07:30:00Z', text: 'Clarify dose' }],
    };

    const putRes = await req(`${base}/api/state`, 'PUT', { state: sampleState }, senior.body.token);
    assert.equal(putRes.status, 200);

    // Caregiver before linking cannot access senior state
    const unlinkedGet = await req(`${base}/api/state?patientId=${senior.body.user.id}`, 'GET', undefined, cg.body.token);
    assert.equal(unlinkedGet.status, 403);

    // Link caregiver using senior's linkCode
    const linkRes = await req(`${base}/api/auth/link`, 'POST', { linkCode: senior.body.user.linkCode, relation: 'Son' }, cg.body.token);
    assert.equal(linkRes.status, 200);
    assert.equal(linkRes.body.patient.id, senior.body.user.id);

    // Linked caregiver reads state
    const cgGet = await req(`${base}/api/state`, 'GET', undefined, cg.body.token);
    assert.equal(cgGet.status, 200);
    assert.equal(cgGet.body.hasState, true);
    assert.equal(cgGet.body.state.meds[0].name, 'Metformin');
    assert.equal(cgGet.body.state.log.length, 1);
    assert.equal(cgGet.body.state.approvedSchedules.length, 1);
    assert.equal(cgGet.body.state.agentWarnings.length, 1);
    assert.equal(cgGet.body.state.reports[0].type, 'rx-escalation');

    // Unlinked stranger is still blocked
    const strangerGet = await req(`${base}/api/state?patientId=${senior.body.user.id}`, 'GET', undefined, stranger.body.token);
    assert.equal(strangerGet.status, 403);
  });
});
