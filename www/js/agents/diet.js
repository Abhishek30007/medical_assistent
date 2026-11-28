// Diet Chart Agent.
// Goal: "Build today's food plan that fits these conditions and medicines."
// Tools: setTargets, addMedicineNeeds, filterFoodDrugClashes, draftMealPlan.

import { NUTRIENTS, FOODS, AVOID_FOODS } from '../data/foods.js';
import { getMedicine } from '../data/medicines.js';

export function runDiet(profile, entries) {
  const steps = [];
  const meds = entries.map((e) => getMedicine(e.medId)).filter(Boolean);
  const conditions = profile?.conditions || [];
  const veg = profile?.diet !== 'nonveg';

  const targets = NUTRIENTS.map((n) => ({ ...n, value: n.target(profile || {}) }));
  steps.push({ tool: 'setTargets', detail: `Set ${targets.length} daily targets from ICMR-NIN guidance for age ${profile?.age || '-'} and weight ${profile?.weight || 65} kg.` });

  const highlight = new Set();
  const notes = [];
  meds.forEach((m) => (m.nutrientNotes || []).forEach((n) => {
    highlight.add(n);
    notes.push({ nutrient: n, text: `${m.generic} can lower ${n === 'b12' ? 'vitamin B12' : n} over time - extra ${n === 'b12' ? 'B12' : n} foods added.` });
  }));
  if (conditions.includes('diabetes')) { highlight.add('fibre'); highlight.add('carbs'); }
  if (conditions.includes('bp')) { highlight.add('sodium'); }
  steps.push({ tool: 'addMedicineNeeds', detail: notes.length ? notes.map((n) => n.text).join(' ') : 'No medicine-linked nutrient needs found.' });

  const potassiumRisk = meds.some((m) => m.raisesPotassium || m.potassium) || conditions.includes('kidney');
  const vitKCare = meds.some((m) => m.vitaminK);
  const avoid = [];
  meds.forEach((m) => (m.foodAvoid || []).forEach((f) => {
    if (!avoid.find((a) => a.key === f)) avoid.push({ key: f, ...AVOID_FOODS[f], meds: [] });
    avoid.find((a) => a.key === f).meds.push(m.generic);
  }));

  const flag = (food) => {
    const warn = [];
    if (food.tags.includes('highK') && potassiumRisk) warn.push('High potassium - limit; your BP medicine or kidneys keep potassium high. Ask your doctor.');
    if (food.tags.includes('vitK') && vitKCare) warn.push('Rich in vitamin K - keep the amount steady day to day with warfarin.');
    if (food.tags.includes('highGI') && conditions.includes('diabetes')) warn.push('Raises sugar quickly - small portion only.');
    return warn;
  };

  const foods = {};
  Object.entries(FOODS).forEach(([nid, list]) => {
    foods[nid] = list
      .filter((f) => veg ? !f.tags.includes('nonveg') : true)
      .map((f) => ({ ...f, warnings: flag(f) }))
      .sort((a, b) => a.warnings.length - b.warnings.length)
      .slice(0, 4);
  });
  steps.push({ tool: 'filterFoodDrugClashes', detail: `${avoid.length ? 'Avoid: ' + avoid.map((a) => `${a.name} (with ${a.meds.join(', ')})`).join('; ') + '. ' : ''}${potassiumRisk ? 'High-potassium foods flagged. ' : ''}${vitKCare ? 'Vitamin K foods kept steady. ' : ''}${veg ? 'Vegetarian options only.' : ''}`.trim() || 'No food-drug clashes found.' });

  const plan = [
    { meal: 'Breakfast', items: [pick(foods.carbs, 1), pick(foods.protein, 2), pick(foods.fibre, 1)] },
    { meal: 'Lunch', items: [pick(foods.carbs, 3), pick(foods.protein, 0), pick(foods.calcium, 1), pick(foods.fibre, 2)] },
    { meal: 'Evening snack', items: [pick(foods.magnesium, 1), pick(foods.omega3, 0)] },
    { meal: 'Dinner', items: [pick(foods.carbs, 0), pick(foods.fibre, 0), pick(foods.b12, 0)] },
  ].map((m) => ({ ...m, items: m.items.filter(Boolean) }));
  steps.push({ tool: 'draftMealPlan', detail: 'Drafted a 4-meal plan for you to approve or swap.' });

  return { steps, targets, highlight: [...highlight], notes, avoid, foods, plan };
}

function pick(list, i) {
  if (!list || !list.length) return null;
  const ok = list.filter((f) => !f.warnings.length);
  const src = ok.length ? ok : list;
  return src[i % src.length].name;
}
