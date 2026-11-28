// AI Helper: takes a goal in plain words and completes 1-2 tasks with app tools,
// then asks the user to approve. Example goals:
//   "I have BP + diabetes meds - make a simple schedule + precautions"
//   "I took my sugar pill"  |  "What should I eat for B12?"  |  "Is ibuprofen safe for me?"

import { findMedicine, getMedicine } from '../data/medicines.js';
import { runValidation, mealText } from './validation.js';
import { buildSchedule, slotLabel, fmt12 } from '../schedule.js';

export function interpret(text, state) {
  const t = text.toLowerCase();
  const meds = state.meds;

  // Intent: log a dose taken ("took", "liya", "kha li")
  if (/(took|taken|have taken|finished|liya|li hai|kha li|kha liya)/.test(t)) {
    const med = findMedicine(t) || guessByCategory(t, meds);
    const entry = med && meds.find((m) => m.medId === med.id);
    if (entry) {
      return { intent: 'log', reply: `I'll mark ${entry.name} as taken now.`, why: `You said "${text}". "${matchWord(t, med)}" matches ${med.generic} in your list.`, action: { type: 'log', entryId: entry.id }, tasks: ['matchMedicine', 'logDose'] };
    }
    return { intent: 'log', reply: 'I could not tell which medicine you took. Please tap it on the Home screen.', tasks: ['matchMedicine'] };
  }

  // Intent: check a new medicine ("is X safe", "can I take X")
  if (/(safe|can i take|should i take|conflict|check)/.test(t)) {
    const med = findMedicine(t);
    if (med) {
      const trial = [...meds, { id: '__trial', medId: med.id, name: med.generic, strength: med.strengths[0], times: med.defaultTimes, meal: med.meal }];
      const v = runValidation(state.profile, trial);
      const r = v.results.find((x) => x.entryId === '__trial');
      const issues = r.issues.filter((i) => i.type !== 'ok');
      return {
        intent: 'check', tasks: ['matchMedicine', 'checkInteractions'],
        reply: `${med.generic}: evidence score ${r.score}% - ${r.band.label}.`,
        why: issues.length ? issues.map((i) => i.text).join(' ') : 'No conflicts with your current medicines or conditions in official data.',
        sources: r.sources, score: r.score, bandKey: r.band.key,
        action: issues.length ? { type: 'report', medId: med.id } : { type: 'add', medId: med.id },
      };
    }
  }

  // Intent: food question
  if (/(eat|food|diet|khana|nutrient|protein|b12|calcium|fibre|fiber)/.test(t)) {
    return { intent: 'diet', reply: 'Opening your diet chart. Tap any nutrient to see 3-4 food options that are safe with your medicines.', tasks: ['setTargets', 'filterFoodDrugClashes'], action: { type: 'goto', route: 'diet' } };
  }

  // Intent: make schedule + precautions (default goal from the brief)
  if (/(schedule|plan|timetable|precaution|summar|bp|diabetes|sugar|meds|medicine)/.test(t)) {
    if (!meds.length) return { intent: 'schedule', reply: 'Add your medicines first (scan, voice or type), then I can build the schedule.', action: { type: 'goto', route: 'add' } };
    const sched = buildSchedule(meds, state.profile);
    const lines = sched.map((s) => `${fmt12(s.time)} -${s.name} (${mealText(s.meal)})`);
    const v = runValidation(state.profile, meds);
    const prec = meds.map((m) => getMedicine(m.medId)).filter(Boolean).map((m) => `${m.generic}: ${m.precautions.how} Avoid: ${m.precautions.avoid[0]}.`);
    return {
      intent: 'schedule', tasks: ['buildSchedule', 'runValidation'],
      reply: `Here is a simple daily schedule:\n${lines.join('\n')}\n\nPrecautions:\n${prec.join('\n')}${v.conflicts.length ? `\n\n${v.conflicts.length} conflict(s) need a doctor/pharmacist check - see Interactions.` : ''}`,
      why: `Times are anchored to your meals (breakfast ${state.profile.meals.breakfast}, lunch ${state.profile.meals.lunch}, dinner ${state.profile.meals.dinner}) and each label's food instruction.`,
      action: { type: 'reminders' },
    };
  }

  return { intent: 'unknown', reply: 'I can make a schedule, check if a medicine is safe, log a dose ("I took my sugar pill") or suggest foods. What would you like?' };
}

function guessByCategory(t, meds) {
  const map = [[/sugar|diabetes|shugar/, ['metformin', 'glimepiride']], [/bp|pressure|blood pressure/, ['amlodipine', 'telmisartan', 'losartan', 'atenolol']], [/cholesterol/, ['atorvastatin', 'rosuvastatin']], [/thyroid/, ['levothyroxine']]];
  for (const [re, ids] of map) {
    if (re.test(t)) { const e = meds.find((m) => ids.includes(m.medId)); if (e) return getMedicine(e.medId); }
  }
  return null;
}

function matchWord(t, med) {
  const w = [med.generic.toLowerCase().split(' ')[0], ...med.brands.map((b) => b.toLowerCase()), ...med.aliases].find((x) => t.includes(x));
  return w || (/(sugar)/.test(t) ? 'sugar' : /bp|pressure/.test(t) ? 'BP' : med.generic);
}

export { slotLabel };
