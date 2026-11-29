// Prescription Validation Agent.
// Goal: "Check whether these medicines are safe together and match the conditions."
// Tools: matchMedicine, checkIndication, checkDose, checkInteractions,
//        checkConditionCautions, checkDuplicates, checkDoctorVsPatient.
// It never tells the user to stop a medicine - it scores, explains and routes to a doctor.

import { MEDICINES, INTERACTIONS, CONDITIONS, getMedicine, sourcesFor } from '../data/medicines.js';

const condLabel = (id) => CONDITIONS.find((c) => c.id === id)?.label || id;

export function band(score) {
  if (score === null) return { key: 'unknown', label: 'Not in MedPay table - not checked', action: 'Ask your pharmacist to confirm this medicine.' };
  // Absence of a listed problem is never presented as proof of safety.
  if (score >= 85) return { key: 'good', label: 'No conflicts in MedPay table', action: 'MedPay\'s built-in table lists no problems. This is not proof of safety - check the official label and your pharmacist.' };
  if (score >= 50) return { key: 'warn', label: 'Check with pharmacist', action: 'Ask your pharmacist at your next visit.' };
  return { key: 'bad', label: 'Ask your doctor before the next dose', action: 'Do not change anything yourself - contact your doctor.' };
}

function dailyDoseMg(entry, med) {
  const strength = Number(entry.strength) || 0;
  const perDose = med.doseUnit === 'mcg' ? strength / 1000 : strength;
  return perDose * (Number(entry.times) || 1);
}

export function runValidation(profile, entries) {
  const steps = [];
  const log = (tool, detail) => steps.push({ tool, detail });
  const conditions = profile?.conditions || [];

  // Tool 1: match each entry to the official reference table
  const matched = entries.map((e) => ({ entry: e, med: getMedicine(e.medId) }));
  log('matchMedicine', `Matched ${matched.filter((m) => m.med).length} of ${entries.length} medicines to MedPay’s reference table (summarised from official labels).`);

  const results = matched.map(({ entry, med }) => ({
    entryId: entry.id, medId: entry.medId, name: entry.name || med?.generic || 'Unknown',
    score: med ? 100 : null, issues: [], sources: med ? sourcesFor(med) : [],
  }));
  const byEntry = Object.fromEntries(results.map((r) => [r.entryId, r]));
  // Score = 100 minus the worst finding, minus 5 for each extra finding (floor 10).
  const hit = (r, points, issue) => { (r.pens ||= []).push(points); r.issues.push(issue); };

  // Tool 2: indication check
  matched.forEach(({ entry, med }) => {
    if (!med) return;
    const r = byEntry[entry.id];
    const fits = med.treats.some((t) => conditions.includes(t)) || med.treats.some((t) => ['pain', 'fever', 'bones', 'low potassium'].includes(t));
    if (!fits && conditions.length) {
      hit(r, 25, { type: 'indication', severity: 'moderate', text: `${med.generic} is usually used for ${med.treats.join(', ')}, which is not in the health profile.` });
    } else if (fits) {
      const c = med.treats.find((t) => conditions.includes(t));
      r.issues.push({ type: 'ok', severity: 'ok', text: `Used for ${c ? condLabel(c) : med.treats[0]} - matches the profile.` });
    }
  });
  log('checkIndication', 'Compared each medicine\'s uses with the conditions in the profile.');

  // Tool 3: dose range
  matched.forEach(({ entry, med }) => {
    if (!med || !entry.strength) return;
    const r = byEntry[entry.id];
    const daily = dailyDoseMg(entry, med);
    const [lo, hi] = med.doseRange;
    const unit = med.doseUnit === 'mcg' ? 'mg' : 'mg';
    if (daily > hi) hit(r, 35, { type: 'dose', severity: 'high', text: `Daily dose ${+daily.toFixed(3)} ${unit} is above the label maximum of ${hi} ${unit}.` });
    else if (daily < lo) hit(r, 10, { type: 'dose', severity: 'moderate', text: `Daily dose ${+daily.toFixed(3)} ${unit} is below the usual starting dose (${lo} ${unit}).` });
    else r.issues.push({ type: 'ok', severity: 'ok', text: `Daily dose is within the label range (${lo}-${hi} ${unit}/day).` });
  });
  log('checkDose', 'Checked daily doses against label ranges.');

  // Tool 4: drug-drug interactions
  const conflicts = [];
  for (let i = 0; i < matched.length; i++) {
    for (let j = i + 1; j < matched.length; j++) {
      const A = matched[i], B = matched[j];
      if (!A.med || !B.med) continue;
      const ix = INTERACTIONS.find((x) => (x.a === A.med.id && x.b === B.med.id) || (x.a === B.med.id && x.b === A.med.id));
      if (!ix) continue;
      const pts = ix.severity === 'high' ? 60 : 30;
      const text = `${A.med.generic} + ${B.med.generic}: ${ix.why}`;
      hit(byEntry[A.entry.id], pts, { type: 'interaction', severity: ix.severity, text });
      hit(byEntry[B.entry.id], pts, { type: 'interaction', severity: ix.severity, text });
      conflicts.push({ kind: 'interaction', severity: ix.severity, a: A.entry.id, b: B.entry.id, title: `${A.med.generic} + ${B.med.generic}`, why: ix.why, sources: [A.med, B.med].map((m) => ({ ...sourcesFor(m)[0], label: `Search DailyMed: ${m.generic.split(' (')[0]}` })) });
    }
  }
  log('checkInteractions', `Checked ${(matched.length * (matched.length - 1)) / 2} medicine pairs; ${conflicts.length} interaction(s) found.`);

  // Tool 5: drug-condition cautions
  matched.forEach(({ entry, med }) => {
    if (!med?.conditionCautions) return;
    Object.entries(med.conditionCautions).forEach(([cond, why]) => {
      if (!conditions.includes(cond)) return;
      hit(byEntry[entry.id], 20, { type: 'condition', severity: 'moderate', text: `With ${condLabel(cond)}: ${why}` });
      conflicts.push({ kind: 'condition', severity: 'moderate', a: entry.id, title: `${med.generic} with ${condLabel(cond)}`, why, sources: sourcesFor(med).slice(0, 1) });
    });
  });
  log('checkConditionCautions', 'Checked each medicine against other conditions in the profile.');

  // Tool 6: duplicates (same generic twice)
  const seen = {};
  matched.forEach(({ entry, med }) => {
    if (!med) return;
    if (seen[med.id]) {
      const why = `${med.generic} appears twice (${seen[med.id].name || med.generic} and ${entry.name || med.generic}) - possible double dose under two brand names.`;
      hit(byEntry[entry.id], 40, { type: 'duplicate', severity: 'high', text: why });
      hit(byEntry[seen[med.id].id], 40, { type: 'duplicate', severity: 'high', text: why });
      conflicts.push({ kind: 'duplicate', severity: 'high', a: seen[med.id].id, b: entry.id, title: `Duplicate: ${med.generic}`, why, sources: sourcesFor(med).slice(0, 1) });
    } else seen[med.id] = entry;
  });
  log('checkDuplicates', 'Looked for the same salt under different brand names.');

  // Tool 7: doctor said vs patient does
  matched.forEach(({ entry, med }) => {
    if (!med || !entry.doctorMeal || !entry.meal || entry.doctorMeal === entry.meal) return;
    const why = `Doctor said "${mealText(entry.doctorMeal)}", but it is being taken "${mealText(entry.meal)}".`;
    hit(byEntry[entry.id], 15, { type: 'mismatch', severity: 'moderate', text: why });
    conflicts.push({ kind: 'mismatch', severity: 'moderate', a: entry.id, title: `${med.generic}: timing mismatch`, why, sources: sourcesFor(med).slice(0, 1) });
  });
  log('checkDoctorVsPatient', 'Compared what the doctor said with how each medicine is taken.');

  results.forEach((r) => {
    if (r.score !== null && r.pens?.length) r.score = Math.max(10, 100 - Math.max(...r.pens) - 5 * (r.pens.length - 1));
    delete r.pens;
    r.band = band(r.score);
    if (r.score === null) r.issues.push({ type: 'unknown', severity: 'moderate', text: 'This medicine is not in MedPay’s reference table, so it could not be checked. Missing data is not proof of safety.' });
  });
  conflicts.forEach((c) => {
    const scores = [byEntry[c.a]?.score, byEntry[c.b]?.score].filter((s) => s !== undefined && s !== null);
    c.score = scores.length ? Math.min(...scores) : null;
    c.band = band(c.score);
  });
  conflicts.sort((x, y) => (x.score ?? 100) - (y.score ?? 100));

  return { steps, results, conflicts, checkedAt: new Date().toISOString() };
}

export function mealText(m) {
  return { before: 'before food', after: 'after food', with: 'with food', empty: 'empty stomach', any: 'any time' }[m] || m;
}

export function allMedicines() { return MEDICINES; }
