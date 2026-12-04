// Goal agent (bounded agentic AI, works offline).
//
// Takes a goal in plain words plus the user's context (profile + Medicine Vault), plans which
// app tools to use, runs them, and returns a plan with at most TWO tasks for the user to approve:
//   Task 1 - a simple daily schedule: approving it turns on reminders and records the approval.
//   Task 2 - "ask your doctor / pharmacist" warnings: approving it shares a drafted question list.
// Example goal (from the hackathon brief):
//   "I have BP + diabetes meds - make a simple schedule + precautions"
//
// Every step records the tool, why it was used and what it found, so the app can show "why".
// The agent never changes a dose, never adds or stops a medicine, and never acts by itself:
// nothing happens until the user presses Approve on a task.

import { getMedicine, sourcesFor, CONDITIONS } from '../data/medicines.js';
import { runValidation, mealText } from './validation.js';
import { buildSchedule, fmt12, slotLabel } from '../schedule.js';

export const MAX_TASKS = 2;

// Words people use for each condition (English + common Hindi/Hinglish).
const CONDITION_WORDS = [
  ['bp', /\b(bp|b\.p\.|blood pressure|hypertension|high pressure)\b/],
  ['diabetes', /\b(diabetes|diabetic|sugar|shugar|madhumeh)\b/],
  ['heart', /\b(heart|cardiac|dil)\b/],
  ['cholesterol', /\b(cholesterol|lipid)\b/],
  ['thyroid', /\b(thyroid)\b/],
  ['kidney', /\b(kidney|renal)\b/],
  ['arthritis', /\b(arthritis|joint pain|joints)\b/],
  ['acidity', /\b(acidity|gas|acid reflux|heartburn)\b/],
];
const label = (id) => CONDITIONS.find((c) => c.id === id)?.label || id;
const unit = (m) => (getMedicine(m.medId)?.doseUnit === 'mcg' ? 'mcg' : 'mg');
const firstName = (p) => String(p?.name || '').trim().split(/\s+/)[0] || '';

// Tool 0: what does the user want?
export function understandGoal(text) {
  const t = String(text || '').toLowerCase();
  const conditions = CONDITION_WORDS.filter(([, re]) => re.test(t)).map(([id]) => id);
  return {
    conditions,
    schedule: /(schedule|plan|timetable|routine|time|remind|when)/.test(t) || !/(precaution|warning|safe)/.test(t),
    precautions: /(precaution|careful|avoid|warning|safe|side effect|summar)/.test(t) || /(schedule|plan)/.test(t),
  };
}

// The goal agent. `now` and `id` are injectable for tests.
export function planGoal(text, state, { now = new Date(), id = `goal-${now.getTime().toString(36)}` } = {}) {
  const steps = [];
  const step = (tool, why, result) => steps.push({ tool, why, result });
  const profile = state.profile || {};
  const meds = state.meds || [];

  // Tool 0: understand the goal
  const goal = understandGoal(text);
  step('understandGoal', 'Work out what you asked for and which conditions you mentioned.',
    goal.conditions.length ? `Conditions mentioned: ${goal.conditions.map(label).join(', ')}. Wants: ${[goal.schedule && 'a schedule', goal.precautions && 'precautions'].filter(Boolean).join(' and ')}.` : 'No condition named, so all your medicines are used.');

  // Tool 1: match the goal to medicines in the Vault
  const forGoal = goal.conditions.length
    ? meds.filter((m) => (getMedicine(m.medId)?.treats || []).some((c) => goal.conditions.includes(c)))
    : meds.slice();
  const missingConditions = goal.conditions.filter((c) => !forGoal.some((m) => (getMedicine(m.medId)?.treats || []).includes(c)));
  const notInProfile = goal.conditions.filter((c) => !(profile.conditions || []).includes(c));
  const included = []; const excluded = [];
  for (const m of forGoal) {
    if (m.verified === false) excluded.push({ name: m.name, reason: 'Dose and timing not confirmed yet - confirm it in the Medicine Vault first.' });
    else if (!m.strength) excluded.push({ name: m.name, reason: 'Strength is missing - add it from the prescription or strip.' });
    else if (!getMedicine(m.medId)) excluded.push({ name: m.name, reason: 'Not in MedPay\'s medicine table, so its timing cannot be checked.' });
    else included.push(m);
  }
  step('matchMedicines', 'Find the medicines in your Vault that match the goal.',
    `${forGoal.length} matched${goal.conditions.length ? ` (${goal.conditions.map(label).join(' + ')})` : ''}: ${forGoal.map((m) => m.name).join(', ') || 'none'}. ${excluded.length ? `${excluded.length} left out until you confirm details.` : 'All have confirmed details.'}`);

  // Tool 2: build the schedule from meal times and each label's food instruction
  const doses = buildSchedule(included, profile);
  const schedule = doses.map((d) => {
    const m = included.find((x) => x.id === d.entryId);
    return { entryId: d.entryId, name: m.name, strength: `${m.strength} ${unit(m)}`, slot: d.slot, time: d.time, food: mealText(d.meal), critical: d.critical };
  });
  const meals = profile.meals || {};
  step('buildSchedule', 'Anchor each dose to your meals and the label\'s food instruction.',
    schedule.length ? `${schedule.length} doses a day, from ${fmt12(schedule[0].time)} to ${fmt12(schedule[schedule.length - 1].time)} (breakfast ${meals.breakfast || '?'}, lunch ${meals.lunch || '?'}, dinner ${meals.dinner || '?'}).` : 'No dose could be scheduled.');

  // Tool 3: safety check across ALL Vault medicines (interactions can involve medicines outside the goal)
  const v = runValidation(profile, meds);
  const ids = new Set(forGoal.map((m) => m.id));
  const relevant = v.conflicts.filter((c) => ids.has(c.a) || ids.has(c.b));
  const warnings = relevant.map((c) => ({
    level: c.severity === 'high' ? 'urgent' : 'caution',
    title: c.title,
    why: c.why,
    ask: 'Ask your doctor or pharmacist before the next dose. Do not stop or change any medicine on your own.',
    sources: (c.sources || []).slice(0, 2).map((s) => ({ label: s.label, url: s.url })),
  }));
  step('checkSafety', 'Check interactions, conditions, duplicates and timing against MedPay\'s medicine table.',
    warnings.length ? `${warnings.length} item(s) need a doctor or pharmacist: ${warnings.map((w) => w.title).join('; ')}.` : 'No conflict listed in MedPay\'s table (this is not proof of safety).');

  // Tool 4: summarise precautions from the medicine table (summaries of official labels)
  const precautions = goal.precautions ? included.map((m) => {
    const med = getMedicine(m.medId);
    return { name: m.name, how: med.precautions.how, avoid: med.precautions.avoid.slice(0, 2), watch: med.precautions.watch.slice(0, 2), missed: med.precautions.missed, source: sourcesFor(med)[0] };
  }) : [];
  if (goal.precautions) step('summarizePrecautions', 'Summarise how to take each medicine, what to avoid and what to watch for.', `${precautions.length} medicine(s) summarised from MedPay's label summaries.`);

  // Tool 5: draft questions for the doctor/pharmacist (only when there is something to ask)
  const questions = [
    ...warnings.map((w) => `${w.title}: ${w.why} Is it safe to continue as prescribed?`),
    ...excluded.map((x) => `${x.name}: ${x.reason.replace(/ -.*$/, '')}. What dose and timing should I follow?`),
  ];
  const draft = questions.length ? {
    to: 'doctor or pharmacist',
    text: [
      `Medicine review request${firstName(profile) ? ` - ${firstName(profile)}` : ''}${profile.age ? `, ${profile.age} yrs` : ''} (prepared with MedPay, ${now.toISOString().slice(0, 10)})`,
      '',
      'My medicines:',
      ...meds.map((m) => `- ${m.name}${m.strength ? ` ${m.strength} ${unit(m)}` : ''}${m.times ? `, ${m.times}x a day` : ''}${m.verified === false ? ' (not confirmed)' : ''}`),
      '',
      'My questions:',
      ...questions.map((q, i) => `${i + 1}. ${q}`),
      '',
      'I have not changed any medicine. Please advise.',
    ].join('\n'),
  } : null;
  if (draft) step('draftMessage', 'Prepare the questions so you can send them to your doctor or pharmacist.', `${questions.length} question(s) drafted. Nothing is sent until you approve and choose who to share it with.`);

  // At most two tasks, each waiting for the user's approval.
  const tasks = [];
  if (goal.schedule && schedule.length) tasks.push({ id: 'reminders', title: 'Approve schedule and turn on reminders', detail: `${schedule.length} daily reminder(s) for ${new Set(schedule.map((s) => s.entryId)).size} medicine(s).` });
  if (draft) tasks.push({ id: 'draft', title: 'Share questions with your doctor or pharmacist', detail: `${questions.length} question(s) - you choose the app and the person.` });

  const notes = [
    ...missingConditions.map((c) => `You mentioned ${label(c)}, but no ${label(c)} medicine is in your Vault. Add it first (scan, voice or type).`),
    ...notInProfile.filter((c) => !missingConditions.includes(c)).map((c) => `${label(c)} is not in your health profile - add it so safety checks include it.`),
  ];
  const summary = !meds.length ? 'Your Medicine Vault is empty. Add your medicines first (scan, voice or type), then ask again.'
    : !forGoal.length ? `None of your medicines matched ${goal.conditions.map(label).join(' + ')}.`
      : `${schedule.length ? `Here is a simple daily schedule for ${included.map((m) => m.name).join(', ')}.` : 'No dose could be scheduled yet.'}${warnings.length ? ` ${warnings.length} item(s) need a doctor or pharmacist check.` : ''}${excluded.length ? ` ${excluded.length} medicine(s) left out until you confirm the details.` : ''}`;

  return { id, goal: String(text || '').slice(0, 300), conditions: goal.conditions, steps, summary, schedule, excluded, precautions, warnings, notes, draft, tasks: tasks.slice(0, MAX_TASKS), createdAt: now.toISOString() };
}

// What approving task 1 records (same shape as approved Gemini schedules, so the caregiver portal
// and cloud sync show it), plus the warnings the user was shown.
export function approvalRecord(plan, at = new Date().toISOString()) {
  return {
    proposalId: plan.id, at, source: 'goal-agent', goal: plan.goal,
    schedule: plan.schedule.map((s) => ({ name: s.name, strength: s.strength, slot: s.slot, time: s.time, food: s.food })),
    excluded: plan.excluded.map((x) => ({ name: x.name, missing: [x.reason.replace(/ -.*$/, '')], reason: x.reason })),
  };
}
export function warningRecords(plan, at = new Date().toISOString()) {
  return plan.warnings.map((w) => ({ at, question: plan.goal.slice(0, 160), text: `${w.title}: ${w.why}`, level: w.level, status: 'unverified', sources: w.sources.map((s) => ({ title: s.label, url: s.url, source: 'MedPay table' })) }));
}

export { slotLabel };
