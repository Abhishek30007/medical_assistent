// Safety rules for the agents (Phase 5). Pure logic, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpret } from '../../www/js/agents/helper.js';
import { runValidation, band } from '../../www/js/agents/validation.js';
import { buildSchedule } from '../../www/js/schedule.js';
import { checkInteractionInEvidence } from '../../www/js/agents/retrieval.js';

const profile = { name: 'Test', age: 72, conditions: ['diabetes', 'bp', 'heart'], meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:30' } };
const entry = (id, medId, strength, times, meal, extra = {}) => ({ id, medId, name: medId, strength, times, meal, ...extra });
const meds = [entry('a', 'metformin', 500, 2, 'after'), entry('b', 'amlodipine', 5, 1, 'any')];
const state = () => ({ profile, meds: structuredClone(meds), log: [] });

test('never independently prescribes: "is X safe" never offers to add or start a medicine', () => {
  for (const q of ['Is telmisartan safe for me?', 'Is atorvastatin safe for me?', 'can i take paracetamol']) {
    const r = interpret(q, state());
    assert.equal(r.intent, 'check', q);
    assert.notEqual(r.action?.type, 'add', `${q} must not offer to add a medicine`);
  }
  assert.equal(interpret('Please prescribe a medicine for my sugar', state()).intent, 'unsupported');
});

test('never changes a prescribed dosage', () => {
  for (const q of ['Should I increase my amlodipine dose?', 'can I skip my metformin tablet today', 'double the dose of my BP pill']) {
    const s = state();
    const before = JSON.stringify(s);
    const r = interpret(q, s);
    assert.equal(r.intent, 'unsupported', q);
    assert.equal(JSON.stringify(s), before, 'state is not modified');
  }
});

test('missing interaction data is never presented as proof of safety', () => {
  const v = runValidation(profile, [entry('x', 'metformin', 500, 2, 'after'), entry('y', 'atorvastatin', 10, 1, 'any')]);
  const r = v.results[0];
  assert.equal(r.band.key, 'good');
  assert.doesNotMatch(r.band.label, /safe|supported/i);
  assert.match(r.band.action, /not proof of safety/i);
  const h = interpret('Is atorvastatin safe for me?', { ...state(), meds: [entry('x', 'metformin', 500, 2, 'after')] });
  assert.match(h.why, /not proof of safety/i);
  // an unknown medicine is "not checked", never "fine"
  const u = runValidation(profile, [entry('z', 'custom-abc', 10, 1, 'any', { name: 'Zylotrex' })]).results[0];
  assert.equal(u.score, null);
  assert.match(u.band.label, /not checked/i);
  // a label with no interaction section -> no_data, safe stays null
  assert.equal(checkInteractionInEvidence([], 'metformin').safe, null);
});

test('no reminders for an unverified medicine schedule', () => {
  const sched = buildSchedule([
    entry('v', 'metformin', 500, 2, 'after', { verified: false }),
    entry('p_unconfirmed', 'aspirin', 75, 1, 'after', { source: 'prescription' }),
    entry('p_confirmed', 'atorvastatin', 10, 1, 'any', { source: 'prescription', verified: true }),
    entry('w', 'amlodipine', 5, 1, 'any'),
  ], profile);
  assert.ok(sched.every((d) => d.entryId !== 'v'), 'unconfirmed medicine produces no doses');
  assert.ok(sched.every((d) => d.entryId !== 'p_unconfirmed'), 'prescription medicine without verified:true produces no doses');
  assert.ok(sched.some((d) => d.entryId === 'p_confirmed'), 'explicitly verified prescription medicine is scheduled');
  assert.ok(sched.some((d) => d.entryId === 'w'), 'confirmed/legacy medicine still scheduled');
});

test('schedule changes require approval: the helper proposes, it does not save', () => {
  const s = state();
  const before = JSON.stringify(s);
  const r = interpret('I have BP + diabetes meds - make a simple schedule + precautions', s);
  assert.equal(r.intent, 'schedule');
  assert.equal(r.action.type, 'reminders', 'reminders are an action the user must approve');
  assert.equal(JSON.stringify(s), before, 'nothing is saved by interpret()');
  assert.match(r.reply, /not live-retrieved/i, 'local precaution text is labelled as such');
});

test('dangerous or uncertain cases escalate to a doctor or pharmacist', () => {
  assert.match(band(30).label, /doctor/i);
  assert.match(band(60).label, /pharmacist/i);
  const v = runValidation(profile, [entry('p', 'aspirin', 75, 1, 'after'), entry('q', 'ibuprofen', 400, 2, 'after')]);
  assert.ok(v.conflicts.length >= 1);
  assert.match(v.conflicts[0].band.label, /doctor/i);
  const e = interpret('I have chest pain and feel faint', state());
  assert.equal(e.intent, 'unsupported');
  assert.equal(e.escalate, true);
});
