// Nutrient targets and Indian food options for the Diet Chart Agent.
// Targets are illustrative for older adults, based on ICMR-NIN dietary guidance
// (https://www.nin.res.in) and WHO salt advice. Per-portion values are approximate
// (Indian Food Composition Tables). Verify before clinical use.

export const NUTRIENTS = [
  { id: 'protein', label: 'Protein', unit: 'g', why: 'Keeps muscles strong and helps healing in older age.', target: (p) => Math.round((p.weight || 65) * 1.0) },
  { id: 'carbs', label: 'Complex carbs', unit: 'servings', why: 'Whole grains release sugar slowly - steadier blood sugar.', target: (p) => (p.conditions?.includes('diabetes') ? 5 : 6) },
  { id: 'fibre', label: 'Fibre', unit: 'g', why: 'Slows the rise in blood sugar and helps lower cholesterol.', target: () => 30 },
  { id: 'calcium', label: 'Calcium', unit: 'mg', why: 'Protects bones and lowers fracture risk.', target: () => 1000 },
  { id: 'potassium', label: 'Potassium', unit: 'mg', why: 'Helps lower BP - but must be limited with some BP medicines or kidney disease.', target: () => 3500 },
  { id: 'magnesium', label: 'Magnesium', unit: 'mg', why: 'Supports sugar and BP control.', target: () => 350 },
  { id: 'b12', label: 'Vitamin B12', unit: 'mcg', why: 'Nerves and blood. Often low with long-term Metformin or acidity tablets.', target: () => 2.5 },
  { id: 'vitd', label: 'Vitamin D', unit: 'IU', why: 'Bones and immunity; many older adults are low.', target: () => 600 },
  { id: 'omega3', label: 'Healthy fats', unit: 'servings', why: 'Unsaturated fats protect the heart.', target: () => 2 },
  { id: 'sodium', label: 'Salt (limit)', unit: 'mg', why: 'Less salt keeps BP down. WHO advises under 2,000 mg sodium (5 g salt) a day.', target: () => 2000, limit: true },
];

// tags: veg | nonveg | highK (high potassium) | vitK (rich in vitamin K) | grapefruit | highGI
export const FOODS = {
  protein: [
    { name: 'Moong dal (1 katori)', amount: 7, portion: '1 cooked katori', tags: ['veg'] },
    { name: 'Paneer', amount: 9, portion: '50 g', tags: ['veg'] },
    { name: 'Curd / dahi', amount: 6, portion: '1 cup', tags: ['veg'] },
    { name: 'Boiled egg', amount: 6, portion: '1 egg', tags: ['nonveg'] },
    { name: 'Chana (roasted)', amount: 10, portion: '50 g', tags: ['veg'] },
  ],
  carbs: [
    { name: 'Ragi roti', amount: 1, portion: '1 roti', tags: ['veg'] },
    { name: 'Oats porridge', amount: 1, portion: '1 bowl', tags: ['veg'] },
    { name: 'Brown rice', amount: 1, portion: '1/2 cup cooked', tags: ['veg'] },
    { name: 'Multigrain roti', amount: 1, portion: '1 roti', tags: ['veg'] },
    { name: 'White rice', amount: 1, portion: '1/2 cup cooked', tags: ['veg', 'highGI'] },
  ],
  fibre: [
    { name: 'Methi (fenugreek) sabzi', amount: 4, portion: '1 katori', tags: ['veg', 'vitK'] },
    { name: 'Guava', amount: 5, portion: '1 medium', tags: ['veg'] },
    { name: 'Rajma / chana curry', amount: 7, portion: '1 katori', tags: ['veg'] },
    { name: 'Flaxseed (alsi)', amount: 3, portion: '1 tbsp', tags: ['veg'] },
  ],
  calcium: [
    { name: 'Ragi (nachni)', amount: 340, portion: '100 g flour', tags: ['veg'] },
    { name: 'Curd / dahi', amount: 150, portion: '1 cup', tags: ['veg'] },
    { name: 'Til (sesame) seeds', amount: 140, portion: '1 tbsp', tags: ['veg'] },
    { name: 'Milk', amount: 250, portion: '1 glass', tags: ['veg'] },
  ],
  potassium: [
    { name: 'Coconut water', amount: 500, portion: '1 glass', tags: ['veg', 'highK'] },
    { name: 'Spinach (palak)', amount: 450, portion: '1 katori cooked', tags: ['veg', 'highK', 'vitK'] },
    { name: 'Tomato', amount: 290, portion: '1 large', tags: ['veg', 'highK'] },
    { name: 'Masoor dal', amount: 350, portion: '1 katori', tags: ['veg', 'highK'] },
    { name: 'Banana', amount: 400, portion: '1 medium', tags: ['veg', 'highK', 'highGI'] },
  ],
  magnesium: [
    { name: 'Pumpkin seeds', amount: 150, portion: '1 tbsp', tags: ['veg'] },
    { name: 'Almonds', amount: 80, portion: '10 almonds', tags: ['veg'] },
    { name: 'Bajra roti', amount: 50, portion: '1 roti', tags: ['veg'] },
    { name: 'Spinach (palak)', amount: 80, portion: '1 katori cooked', tags: ['veg', 'highK', 'vitK'] },
  ],
  b12: [
    { name: 'Curd / dahi', amount: 0.6, portion: '1 cup', tags: ['veg'] },
    { name: 'Milk', amount: 1.0, portion: '1 glass', tags: ['veg'] },
    { name: 'Paneer', amount: 0.4, portion: '50 g', tags: ['veg'] },
    { name: 'Boiled egg', amount: 0.5, portion: '1 egg', tags: ['nonveg'] },
    { name: 'Fish (rohu)', amount: 2.0, portion: '100 g', tags: ['nonveg'] },
  ],
  vitd: [
    { name: 'Morning sunlight', amount: 400, portion: '15-20 min, arms exposed', tags: ['veg'] },
    { name: 'Boiled egg', amount: 40, portion: '1 egg', tags: ['nonveg'] },
    { name: 'Fortified milk', amount: 100, portion: '1 glass', tags: ['veg'] },
    { name: 'Mushrooms (sun-dried)', amount: 100, portion: '1 katori', tags: ['veg'] },
  ],
  omega3: [
    { name: 'Walnuts', amount: 1, portion: '4 halves', tags: ['veg'] },
    { name: 'Flaxseed (alsi)', amount: 1, portion: '1 tbsp', tags: ['veg'] },
    { name: 'Mustard oil cooking', amount: 1, portion: '1 tsp', tags: ['veg'] },
    { name: 'Fish (rohu)', amount: 1, portion: '100 g', tags: ['nonveg'] },
  ],
  sodium: [
    { name: 'Lemon juice instead of salt', amount: 0, portion: 'to taste', tags: ['veg'] },
    { name: 'Jeera / herbs seasoning', amount: 0, portion: 'to taste', tags: ['veg'] },
    { name: 'Home-made low-salt chutney', amount: 100, portion: '1 tbsp', tags: ['veg'] },
    { name: 'Avoid: papad, pickle, namkeen', amount: 0, portion: 'swap out', tags: ['veg'] },
  ],
};

export const AVOID_FOODS = {
  grapefruit: { name: 'Grapefruit / grapefruit juice', why: 'Raises blood levels of some statins and BP medicines.' },
};
