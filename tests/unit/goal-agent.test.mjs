// Goal agent (bounded agentic AI): understands the goal, uses app tools with a visible "why",
// does at most two tasks, flags conflicts as "ask your doctor/pharmacist", never acts by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planGoal, understandGoal, approvalRecord, warningRecords, MAX_TASKS } from '../../www/js/agents/goal-agent.js';
import { goalPlanHTML } from '../../www/js/agents/goal-view.js';

const GOAL = 'I have BP + diabetes meds - make a simple schedule + precautions';
const profile = { name: 'Ramesh Sharma', phone: '+91 98765 43210', age: 72, conditions: ['diabetes', 'bp', 'heart'], meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:30' } };
const med = (id, medId, name, strength, times, meal, extra = {}) => ({ id, medId, name, strength, times, meal, stock: 30, addedVia: 'typed', ...extra });
const vault = () => [
  med('a', 'metformin', 'Metformin', 500, 2, 'after'),
  med('b', 'amlodipine', 'Amlodipine', 5, 1, 'any', { slots: ['night'] }),
  med('c', 'aspirin', 'Aspirin', 75, 1, 'after'),
  med('d', 'atorvastatin', 'Atorvastatin', 10, 1, 'any'),
];
const fixed = { now: new Date('2026-11-29T09:00:00Z'), id: 'goal-test' };

test('the goal is understood: conditions in plain words, Hinglish included', () => {
  assert.deepEqual(understandGoal(GOAL).conditions.sort(), ['bp', 'diabetes']);
  assert.deepEqual(understandGoal('meri sugar aur blood pressure ki dawai ka plan').conditions.sort(), ['bp', 'diabetes']);
  assert.equal(understandGoal(GOAL).schedule, true);
  assert.equal(understandGoal(GOAL).precautions, true);
});

test('only medicines for the named conditions are scheduled, anchored to meals', () => {
  const p = planGoal(GOAL, { profile, meds: vault() }, fixed);
  const names = [...new Set(p.schedule.map((s) => s.name))].sort();
  assert.deepEqual(names, ['Amlodipine', 'Metformin'], 'aspirin and atorvastatin are not BP/diabetes medicines');
  assert.deepEqual(p.schedule.map((s) => s.time), ['08:15', '20:30', '20:45']);
  assert.ok(p.schedule.every((s) => s.strength && s.food));
  assert.deepEqual(p.precautions.map((c) => c.name).sort(), ['Amlodipine', 'Metformin']);
});

test('every step names the app tool, why it ran and what it found', () => {
  const p = planGoal(GOAL, { profile, meds: vault() }, fixed);
  assert.deepEqual(p.steps.map((s) => s.tool), ['understandGoal', 'matchMedicines', 'buildSchedule', 'checkSafety', 'summarizePrecautions']);
  assert.ok(p.steps.every((s) => s.why && s.result));
});

test('conflicts become "ask your doctor or pharmacist" warnings with a drafted question list', () => {
  const meds = [...vault(), med('e', 'ibuprofen', 'Ibuprofen', 400, 2, 'after')];
  const p = planGoal(GOAL, { profile, meds }, fixed);
  assert.ok(p.warnings.length >= 1);
  assert.ok(p.warnings.some((w) => /Amlodipine/.test(w.title) && /Ibuprofen/.test(w.title)), 'interaction with a medicine outside the goal is still caught');
  assert.ok(p.warnings.every((w) => /doctor or pharmacist/.test(w.ask) && /Do not stop or change/.test(w.ask)));
  assert.ok(p.draft && /Is it safe to continue as prescribed\?/.test(p.draft.text));
  assert.doesNotMatch(p.draft.text, /98765|Sharma/, 'only the first name and age go into the draft');
  assert.deepEqual(p.tasks.map((t) => t.id), ['reminders', 'draft']);
});

test('the agent is bounded: never more than two tasks, and no task changes a dose or adds a medicine', () => {
  const meds = [...vault(), med('e', 'ibuprofen', 'Ibuprofen', 400, 2, 'after'), med('f', 'metformin', 'Metformin', 500, 2, 'after')];
  const p = planGoal(GOAL, { profile, meds }, fixed);
  assert.ok(p.tasks.length <= MAX_TASKS);
  assert.ok(p.tasks.every((t) => ['reminders', 'draft'].includes(t.id)));
  const before = JSON.stringify(meds);
  planGoal(GOAL, { profile, meds }, fixed);
  assert.equal(JSON.stringify(meds), before, 'planning never changes the Vault');
});

test('unconfirmed or incomplete medicines are left out with a reason, never guessed', () => {
  const meds = [med('a', 'metformin', 'Metformin', 500, 2, 'after'), med('s', 'telmisartan', 'Telmisartan', 40, 1, 'any', { addedVia: 'rx-scan', verified: false }), med('n', 'glimepiride', 'Glimepiride', null, 1, 'before')];
  const p = planGoal(GOAL, { profile, meds }, fixed);
  assert.deepEqual(p.excluded.map((x) => x.name).sort(), ['Glimepiride', 'Telmisartan']);
  assert.ok(p.excluded.find((x) => x.name === 'Telmisartan').reason.includes('not confirmed'));
  assert.ok(p.excluded.find((x) => x.name === 'Glimepiride').reason.includes('Strength is missing'));
  assert.ok(p.schedule.every((s) => s.name === 'Metformin'));
  assert.ok(p.draft.text.includes('What dose and timing should I follow?'), 'missing details become questions for the doctor');
});

test('conditions without a medicine in the Vault are pointed out', () => {
  const p = planGoal('make a schedule for my thyroid and sugar meds', { profile, meds: vault() }, fixed);
  assert.ok(p.notes.some((n) => /Thyroid/.test(n) && /Add it first/.test(n)));
});

test('an empty Vault gives a clear next step and no tasks', () => {
  const p = planGoal(GOAL, { profile, meds: [] }, fixed);
  assert.match(p.summary, /Vault is empty/);
  assert.deepEqual(p.tasks, []);
});

test('approval records match the approved-schedule shape the caregiver portal shows', () => {
  const p = planGoal(GOAL, { profile, meds: [...vault(), med('e', 'ibuprofen', 'Ibuprofen', 400, 2, 'after')] }, fixed);
  const r = approvalRecord(p, 't');
  assert.deepEqual([r.proposalId, r.at, r.source], ['goal-test', 't', 'goal-agent']);
  assert.ok(r.schedule.every((d) => d.name && d.time && d.slot));
  const w = warningRecords(p, 't');
  assert.ok(w.length && w.every((x) => x.status === 'unverified' && x.level));
});

test('the plan view is escaped and shows one Approve / Not now per task until decided', () => {
  const meds = [...vault(), med('e', 'ibuprofen', 'Ibuprofen', 400, 2, 'after')];
  const p = planGoal('<img src=x onerror=alert(1)> BP + diabetes schedule', { profile, meds }, fixed);
  const html = goalPlanHTML({ goalPlan: p, taskState: {} }, 4);
  assert.doesNotMatch(html, /<img src=x/);
  assert.equal((html.match(/data-action="goal-approve"/g) || []).length, p.tasks.length);
  assert.match(html, /data-i="4" data-task="reminders"/);
  assert.match(html, /How I worked it out/);
  assert.match(html, /Ask your doctor or pharmacist/);
  const decided = goalPlanHTML({ goalPlan: p, taskState: { reminders: 'approved', draft: 'declined' } }, 4);
  assert.doesNotMatch(decided, /data-action="goal-approve"/);
  assert.match(decided, /Approved/);
  assert.match(decided, /nothing was changed/);
});
