// Frontend helpers for the agent: rendering is escaped, approvals copy doses unchanged,
// Vault labels reflect the verification state. Pure functions, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentAnswerHTML, applyApprovedSchedule, agentWarningsRecord, vaultLabels, safeUrl } from '../../www/js/agents/agent-view.js';
import { agentContext } from '../../www/js/agents/agent-client.js';

const res = (over = {}) => ({
  status: 'ok', model: 'gemini-2.5-flash',
  tool_calls: [{ name: 'medicine_information_search', status: 'ok' }],
  cited_evidence_ids: ['E1'],
  evidence: [{ id: 'E1', sourceName: 'DailyMed (US NLM)', title: 'METFORMIN label', url: 'https://dailymed.nlm.nih.gov/x', section: 'Warnings', passage: 'Lactic acidosis...', retrievedAt: '2026-11-29T00:00:00Z' },
    { id: 'E2', sourceName: 'MedlinePlus', title: 'Not cited', url: 'https://medlineplus.gov/y', passage: 'unused' }],
  answer: { summary: 'Summary <b>bold</b>', supported_facts: [{ text: 'Fact', evidence_ids: ['E1'] }], ai_explanation: 'Plain words', warnings: [{ text: 'Watch for muscle pain', level: 'caution', status: 'unverified', evidence_ids: [] }], unverified: ['Not checked'], needs_confirmation: ['Ask about timing'], missing_details: ['Metformin: strength not given'], grounding_notes: [] },
  proposal: null,
  ...over,
});

test('answers are HTML-escaped and only cited sources are shown', () => {
  const html = agentAnswerHTML({ agent: true, res: res() }, 0);
  assert.match(html, /Summary &lt;b&gt;bold&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>bold<\/b>/);
  assert.match(html, /Sources \(1\)/);
  assert.doesNotMatch(html, /Not cited/);
  for (const part of ['Could not verify', 'Ask your doctor or pharmacist', 'Missing details', 'Not verified', 'AI explanation', 'Needs verification']) assert.ok(html.includes(part), part);
});

test('unsafe source links are neutralised', () => {
  assert.equal(safeUrl('javascript:alert(1)'), '#');
  assert.equal(safeUrl('https://medlineplus.gov/a'), 'https://medlineplus.gov/a');
  const html = agentAnswerHTML({ agent: true, res: res({ evidence: [{ id: 'E1', title: 't', url: 'javascript:alert(1)' }] }) }, 0);
  assert.doesNotMatch(html, /javascript:/);
});

test('a pending proposal shows Approve and Reject; an approved one does not', () => {
  const proposal = { id: '00000000-0000-4000-8000-000000000000', status: 'pending_user_approval', schedule: [{ name: 'Amlodipine', strength: '5 mg', slot: 'morning', time: '08:00', food: 'not stated' }], excluded: [{ name: 'Metformin', missing: ['strength'], reason: 'Not scheduled: strength not confirmed.' }] };
  const pending = agentAnswerHTML({ agent: true, res: res({ proposal }) }, 3);
  assert.match(pending, /data-action="agent-approve" data-i="3"/);
  assert.match(pending, /data-action="agent-reject"/);
  assert.match(pending, /Not scheduled/);
  const approved = agentAnswerHTML({ agent: true, res: res({ proposal }), proposalState: 'approved' }, 3);
  assert.doesNotMatch(approved, /agent-approve/);
  assert.match(approved, /Approved/);
});

test('approving a schedule marks an existing Vault medicine verified without changing its strength', () => {
  const meds = [{ id: 'a', medId: 'metformin', name: 'Metformin', strength: 500, times: 2, meal: 'after', verified: false, addedVia: 'rx-scan' }];
  const reminders = [
    { name: 'Metformin', strength: '1000 mg', slot: 'night', time: '20:45', food: 'after food' },
    { name: 'Metformin', strength: '1000 mg', slot: 'morning', time: '08:15', food: 'after food' },
  ];
  const { meds: out } = applyApprovedSchedule(meds, reminders, { proposalId: 'p1', at: 'now' });
  assert.equal(out[0].verified, true);
  assert.equal(out[0].strength, 500, 'an existing strength is never overwritten');
  assert.deepEqual(out[0].slots, ['morning', 'night']);
  assert.equal(out[0].times, 2);
  assert.deepEqual(out[0].agentApproved, { proposalId: 'p1', at: 'now' });
  assert.equal(meds[0].verified, false, 'the input list is not mutated');
});

test('Vault labels show verification, source evidence and prescription status', () => {
  const texts = (e, ev) => vaultLabels(e, ev).map((l) => l.text);
  assert.deepEqual(texts({ verified: false, addedVia: 'rx-scan' }, { status: 'ok' }), ['Dose & timing not confirmed', 'Official label found', 'From prescription scan - check it']);
  assert.deepEqual(texts({ addedVia: 'rx-scan' }, { status: 'not_found' }), ['Confirmed by you', 'Not found in official sources', 'Prescription checked by you']);
  assert.deepEqual(texts({ agentApproved: { proposalId: 'p' }, addedVia: 'ai-agent' }, undefined), ['Schedule approved by you', 'Official sources: not checked yet', 'Added from an approved AI schedule']);
  assert.equal(texts({}, { status: 'unavailable' })[1], 'Official sources unavailable');
});

test('caregiver warning records keep their verification status and sources', () => {
  const r = res({ answer: { ...res().answer, warnings: [{ text: 'Lactic acidosis', level: 'urgent', status: 'verified', evidence_ids: ['E1'] }] } });
  const [w] = agentWarningsRecord(r, 'What are the warnings?', 't');
  assert.deepEqual([w.status, w.level, w.question, w.sources[0].url], ['verified', 'urgent', 'What are the warnings?', 'https://dailymed.nlm.nih.gov/x']);
});

test('only medicine and schedule details are sent to the agent, not personal details', () => {
  const ctx = agentContext({ profile: { name: 'Ramesh Sharma', phone: '+91 98765 43210', age: 72, conditions: ['diabetes'], meals: { breakfast: '08:00' }, caregiver: { phone: '1' } }, meds: [{ name: 'Metformin', strength: 500, times: 2, meal: 'after', verified: false, stock: 4, doctor: 'Dr X' }] });
  const json = JSON.stringify(ctx);
  assert.doesNotMatch(json, /Ramesh|98765|Dr X|caregiver/);
  assert.deepEqual(ctx.medicines[0], { name: 'Metformin', strength: 500, unit: null, times: 2, meal: 'after', slots: null, verified: false });
});
