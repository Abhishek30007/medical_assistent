// Local medicine reference table used by the Validation Agent.
// Facts summarised from official drug labels (US FDA / NLM DailyMed, MedlinePlus)
// and Indian regulator references. Hackathon demo data: verify against the
// linked sources before any clinical use.

export const SOURCES = {
  dailymed: (q) => `https://dailymed.nlm.nih.gov/dailymed/search.cfm?query=${encodeURIComponent(q)}`,
  medlineplus: (q) => `https://vsearch.nlm.nih.gov/vivisimo/cgi-bin/query-meta?v%3Aproject=medlineplus&query=${encodeURIComponent(q)}`,
  openfda: (q) => `https://api.fda.gov/drug/label.json?search=openfda.generic_name:%22${encodeURIComponent(q)}%22&limit=1`,
  cdsco: 'https://cdsco.gov.in',
  nlem: 'https://cdsco.gov.in',
};

// meal: 'before' | 'after' | 'with' | 'empty' | 'any'
// timesPerDay default; doseRange in mg per DAY [min, max]
export const MEDICINES = [
  {
    id: 'metformin', generic: 'Metformin', brands: ['Glycomet', 'Glucophage', 'Obimet'],
    class: 'Biguanide (diabetes)', aliases: ['sugar pill', 'sugar tablet', 'sugar medicine', 'diabetes pill'],
    treats: ['diabetes'], strengths: [500, 850, 1000], doseRange: [500, 2550], defaultTimes: 2, meal: 'after',
    critical: false,
    precautions: {
      how: 'Take with or right after meals to reduce stomach upset. Swallow whole.',
      avoid: ['Alcohol (raises risk of lactic acidosis and low sugar)'],
      watch: ['Unusual tiredness, muscle pain, fast breathing (rare lactic acidosis) - see a doctor', 'Long-term use can lower vitamin B12'],
      missed: 'Take it with your next meal if you remember soon. Do not double the dose.',
    },
    conditionCautions: { kidney: 'Metformin needs dose review in kidney disease.' },
    nutrientNotes: ['b12'],
  },
  {
    id: 'glimepiride', generic: 'Glimepiride', brands: ['Amaryl', 'Glimy'],
    class: 'Sulfonylurea (diabetes)', aliases: [],
    treats: ['diabetes'], strengths: [1, 2, 4], doseRange: [1, 8], defaultTimes: 1, meal: 'before',
    critical: false,
    precautions: {
      how: 'Take with breakfast or the first main meal.',
      avoid: ['Skipping meals after taking it', 'Alcohol'],
      watch: ['Low sugar signs: shaking, sweating, confusion - eat sugar and call doctor'],
      missed: 'Take it with the next meal the same day. Never take it without food.',
    },
    conditionCautions: { kidney: 'Higher low-sugar risk in kidney disease and in older adults.' },
  },
  {
    id: 'amlodipine', generic: 'Amlodipine', brands: ['Amlong', 'Amlodac', 'Norvasc', 'Stamlo'],
    class: 'Calcium channel blocker (BP)', aliases: ['bp pill', 'bp tablet', 'pressure pill', 'bp medicine'],
    treats: ['bp', 'heart'], strengths: [2.5, 5, 10], doseRange: [2.5, 10], defaultTimes: 1, meal: 'any',
    critical: true,
    precautions: {
      how: 'Once a day at the same time, with or without food.',
      avoid: ['Large amounts of grapefruit juice'],
      watch: ['Ankle swelling', 'Dizziness when standing up - rise slowly'],
      missed: 'Take it when you remember unless the next dose is near. Do not double.',
    },
    foodAvoid: ['grapefruit'],
  },
  {
    id: 'telmisartan', generic: 'Telmisartan', brands: ['Telma', 'Telmikind', 'Micardis'],
    class: 'ARB (BP)', aliases: [],
    treats: ['bp', 'heart', 'kidney'], strengths: [20, 40, 80], doseRange: [20, 80], defaultTimes: 1, meal: 'any',
    critical: true,
    precautions: {
      how: 'Once a day, with or without food.',
      avoid: ['Potassium supplements or salt substitutes unless the doctor says so', 'Painkillers like ibuprofen/diclofenac'],
      watch: ['Dizziness', 'Muscle weakness or slow heartbeat (high potassium)'],
      missed: 'Take it when you remember unless the next dose is near.',
    },
    raisesPotassium: true,
  },
  {
    id: 'losartan', generic: 'Losartan', brands: ['Losar', 'Repace', 'Cozaar'],
    class: 'ARB (BP)', aliases: [],
    treats: ['bp', 'kidney'], strengths: [25, 50, 100], doseRange: [25, 100], defaultTimes: 1, meal: 'any',
    critical: true,
    precautions: {
      how: 'Once or twice a day, with or without food.',
      avoid: ['Potassium supplements or salt substitutes unless advised', 'NSAID painkillers'],
      watch: ['Dizziness', 'Signs of high potassium'],
      missed: 'Take it when you remember unless the next dose is near.',
    },
    raisesPotassium: true,
  },
  {
    id: 'atenolol', generic: 'Atenolol', brands: ['Aten', 'Tenormin'],
    class: 'Beta blocker (BP/heart)', aliases: [],
    treats: ['bp', 'heart'], strengths: [25, 50, 100], doseRange: [25, 100], defaultTimes: 1, meal: 'any',
    critical: true,
    precautions: {
      how: 'Once a day at the same time.',
      avoid: ['Stopping suddenly - can worsen chest pain'],
      watch: ['Slow pulse, tiredness, cold hands', 'Can hide the warning signs of low sugar'],
      missed: 'Take it when you remember unless the next dose is within 8 hours.',
    },
  },
  {
    id: 'hydrochlorothiazide', generic: 'Hydrochlorothiazide', brands: ['Aquazide', 'Hydrazide'],
    class: 'Thiazide diuretic (BP)', aliases: ['water pill'],
    treats: ['bp'], strengths: [12.5, 25], doseRange: [12.5, 50], defaultTimes: 1, meal: 'any',
    critical: false,
    precautions: {
      how: 'Take in the morning so you are not up at night to pass urine.',
      avoid: ['Too much sun without protection'],
      watch: ['Dizziness, cramps (low salt/potassium)', 'Can raise blood sugar slightly'],
      missed: 'Take it the same morning; skip if it is already evening.',
    },
  },
  {
    id: 'atorvastatin', generic: 'Atorvastatin', brands: ['Atorva', 'Lipitor', 'Storvas', 'Atocor'],
    class: 'Statin (cholesterol)', aliases: ['cholesterol pill'],
    treats: ['cholesterol', 'heart'], strengths: [10, 20, 40, 80], doseRange: [10, 80], defaultTimes: 1, meal: 'any',
    critical: false,
    precautions: {
      how: 'Once a day, any time, same time daily (night is common).',
      avoid: ['Large amounts of grapefruit juice', 'Heavy alcohol'],
      watch: ['Unexplained muscle pain or weakness - tell your doctor'],
      missed: 'Take it when you remember unless the next dose is within 12 hours.',
    },
    foodAvoid: ['grapefruit'],
  },
  {
    id: 'rosuvastatin', generic: 'Rosuvastatin', brands: ['Rosuvas', 'Crestor'],
    class: 'Statin (cholesterol)', aliases: [],
    treats: ['cholesterol', 'heart'], strengths: [5, 10, 20, 40], doseRange: [5, 40], defaultTimes: 1, meal: 'any',
    critical: false,
    precautions: {
      how: 'Once a day, any time.',
      avoid: ['Antacids within 2 hours'],
      watch: ['Unexplained muscle pain'],
      missed: 'Take it when you remember unless the next dose is within 12 hours.',
    },
  },
  {
    id: 'aspirin', generic: 'Aspirin (low dose)', brands: ['Ecosprin', 'Disprin'],
    class: 'Antiplatelet (heart)', aliases: ['blood thinner'],
    treats: ['heart'], strengths: [75, 150], doseRange: [75, 325], defaultTimes: 1, meal: 'after',
    critical: false, bleeding: true, nsaidLike: false,
    precautions: {
      how: 'Take after food with water.',
      avoid: ['Other painkillers like ibuprofen unless the doctor agrees', 'Alcohol'],
      watch: ['Black stools, blood in vomit, unusual bruising - urgent doctor visit'],
      missed: 'Take it when you remember the same day. Do not double.',
    },
  },
  {
    id: 'clopidogrel', generic: 'Clopidogrel', brands: ['Clopilet', 'Plavix', 'Deplatt'],
    class: 'Antiplatelet (heart)', aliases: [],
    treats: ['heart'], strengths: [75], doseRange: [75, 75], defaultTimes: 1, meal: 'any',
    critical: true, bleeding: true,
    precautions: {
      how: 'Once a day. Do not stop without asking your heart doctor.',
      avoid: ['Omeprazole (reduces its effect)', 'NSAID painkillers'],
      watch: ['Unusual bleeding or bruising'],
      missed: 'Take it when you remember unless the next dose is near.',
    },
  },
  {
    id: 'warfarin', generic: 'Warfarin', brands: ['Warf', 'Coumadin'],
    class: 'Anticoagulant', aliases: [],
    treats: ['heart'], strengths: [1, 2, 5], doseRange: [1, 10], defaultTimes: 1, meal: 'any',
    critical: true, bleeding: true,
    precautions: {
      how: 'Same time every day. Regular INR blood tests.',
      avoid: ['Sudden big changes in green leafy vegetables (vitamin K)', 'Painkillers like ibuprofen', 'Alcohol'],
      watch: ['Any bleeding, dark urine, black stools'],
      missed: 'Take it the same day if remembered; never double. Tell your doctor.',
    },
    vitaminK: true,
  },
  {
    id: 'levothyroxine', generic: 'Levothyroxine', brands: ['Thyronorm', 'Eltroxin', 'Thyrox'],
    class: 'Thyroid hormone', aliases: ['thyroid pill'],
    treats: ['thyroid'], strengths: [25, 50, 75, 100], doseRange: [0.025, 0.2], doseUnit: 'mcg', defaultTimes: 1, meal: 'empty',
    critical: false,
    precautions: {
      how: 'Empty stomach with water, 30-60 minutes before breakfast.',
      avoid: ['Calcium, iron or antacids within 4 hours', 'Tea/coffee right after'],
      watch: ['Fast heartbeat, shaking (dose may be high)'],
      missed: 'Take it as soon as you remember on an empty stomach.',
    },
  },
  {
    id: 'ibuprofen', generic: 'Ibuprofen', brands: ['Brufen', 'Ibugesic', 'Combiflam'],
    class: 'NSAID painkiller', aliases: ['pain killer', 'painkiller'],
    treats: ['pain', 'arthritis'], strengths: [200, 400, 600], doseRange: [200, 1200], defaultTimes: 2, meal: 'after',
    critical: false, nsaid: true, bleeding: true,
    precautions: {
      how: 'After food, shortest time possible.',
      avoid: ['Use with BP medicines, blood thinners or kidney disease without doctor advice'],
      watch: ['Stomach pain, black stools', 'Swelling, less urine'],
      missed: 'Only take when needed. Do not double.',
    },
    conditionCautions: { bp: 'NSAID painkillers can raise blood pressure.', kidney: 'NSAIDs can harm the kidneys.', heart: 'NSAIDs raise heart risk in some patients.' },
  },
  {
    id: 'diclofenac', generic: 'Diclofenac', brands: ['Voveran', 'Voltaren'],
    class: 'NSAID painkiller', aliases: [],
    treats: ['pain', 'arthritis'], strengths: [50, 75, 100], doseRange: [50, 150], defaultTimes: 2, meal: 'after',
    critical: false, nsaid: true, bleeding: true,
    precautions: {
      how: 'After food, shortest time possible.',
      avoid: ['Use with BP medicines, blood thinners or kidney disease without doctor advice'],
      watch: ['Stomach pain, black stools', 'Swelling'],
      missed: 'Only take when needed. Do not double.',
    },
    conditionCautions: { bp: 'NSAID painkillers can raise blood pressure.', kidney: 'NSAIDs can harm the kidneys.', heart: 'NSAIDs raise heart risk.' },
  },
  {
    id: 'paracetamol', generic: 'Paracetamol', brands: ['Crocin', 'Dolo', 'Calpol', 'Metacin'],
    class: 'Analgesic / fever', aliases: ['fever pill'],
    treats: ['pain', 'arthritis', 'fever'], strengths: [500, 650], doseRange: [500, 3000], defaultTimes: 2, meal: 'any',
    critical: false,
    precautions: {
      how: 'Keep at least 4-6 hours between doses.',
      avoid: ['Taking two paracetamol brands together', 'Alcohol'],
      watch: ['Do not exceed the daily limit - liver damage risk'],
      missed: 'Only take when needed.',
    },
  },
  {
    id: 'omeprazole', generic: 'Omeprazole', brands: ['Omez', 'Prilosec'],
    class: 'Proton pump inhibitor (acidity)', aliases: ['gas pill', 'acidity pill'],
    treats: ['acidity'], strengths: [20, 40], doseRange: [20, 40], defaultTimes: 1, meal: 'before',
    critical: false,
    precautions: {
      how: '30 minutes before breakfast.',
      avoid: ['Long-term use without review'],
      watch: ['Long-term use can lower B12 and magnesium'],
      missed: 'Take it before the next meal.',
    },
    nutrientNotes: ['b12', 'magnesium'],
  },
  {
    id: 'pantoprazole', generic: 'Pantoprazole', brands: ['Pan', 'Pantocid', 'Protonix'],
    class: 'Proton pump inhibitor (acidity)', aliases: [],
    treats: ['acidity'], strengths: [20, 40], doseRange: [20, 40], defaultTimes: 1, meal: 'before',
    critical: false,
    precautions: {
      how: '30 minutes before breakfast.',
      avoid: ['Long-term use without review'],
      watch: ['Long-term use can lower B12 and magnesium'],
      missed: 'Take it before the next meal.',
    },
    nutrientNotes: ['b12', 'magnesium'],
  },
  {
    id: 'calcium', generic: 'Calcium + Vitamin D3', brands: ['Shelcal', 'Calcimax', 'CCM'],
    class: 'Supplement', aliases: ['calcium tablet'],
    treats: ['arthritis', 'bones'], strengths: [500], doseRange: [500, 1000], defaultTimes: 1, meal: 'after',
    critical: false,
    precautions: {
      how: 'After a meal.',
      avoid: ['Taking within 4 hours of thyroid tablet'],
      watch: ['Constipation'],
      missed: 'Take with the next meal.',
    },
  },
  {
    id: 'potassium', generic: 'Potassium chloride', brands: ['K-Cl syrup', 'Klor-Con'],
    class: 'Supplement', aliases: [],
    treats: ['low potassium'], strengths: [600], doseRange: [600, 2400], defaultTimes: 1, meal: 'after',
    critical: false, potassium: true,
    precautions: {
      how: 'After food with a full glass of water.',
      avoid: ['Use with ARB/ACE BP medicines unless the doctor monitors potassium'],
      watch: ['Muscle weakness, irregular heartbeat'],
      missed: 'Take with the next meal.',
    },
  },
  {
    id: 'spironolactone', generic: 'Spironolactone', brands: ['Aldactone'],
    class: 'Potassium-sparing diuretic', aliases: [],
    treats: ['bp', 'heart'], strengths: [25, 50], doseRange: [25, 100], defaultTimes: 1, meal: 'with',
    critical: false, raisesPotassium: true,
    precautions: {
      how: 'With food, in the morning.',
      avoid: ['Potassium supplements and salt substitutes'],
      watch: ['Signs of high potassium'],
      missed: 'Take it the same morning.',
    },
  },
];

// Pairwise interactions. severity: 'high' | 'moderate'
export const INTERACTIONS = [
  { a: 'aspirin', b: 'ibuprofen', severity: 'high', why: 'Two drugs that affect bleeding; ibuprofen can also block aspirin\'s heart protection and raise stomach-bleeding risk.' },
  { a: 'aspirin', b: 'diclofenac', severity: 'high', why: 'Higher risk of stomach bleeding when aspirin is combined with another NSAID.' },
  { a: 'aspirin', b: 'warfarin', severity: 'high', why: 'Combined blood-thinning effect raises serious bleeding risk.' },
  { a: 'aspirin', b: 'clopidogrel', severity: 'moderate', why: 'Often prescribed together by heart doctors, but bleeding risk is higher - only with doctor supervision.' },
  { a: 'warfarin', b: 'ibuprofen', severity: 'high', why: 'NSAIDs with warfarin greatly raise bleeding risk.' },
  { a: 'warfarin', b: 'diclofenac', severity: 'high', why: 'NSAIDs with warfarin greatly raise bleeding risk.' },
  { a: 'clopidogrel', b: 'omeprazole', severity: 'moderate', why: 'Omeprazole can reduce how well clopidogrel works; pantoprazole is usually preferred.' },
  { a: 'clopidogrel', b: 'ibuprofen', severity: 'high', why: 'Antiplatelet plus NSAID raises bleeding risk.' },
  { a: 'telmisartan', b: 'ibuprofen', severity: 'moderate', why: 'NSAIDs reduce the BP-lowering effect and can strain the kidneys.' },
  { a: 'losartan', b: 'ibuprofen', severity: 'moderate', why: 'NSAIDs reduce the BP-lowering effect and can strain the kidneys.' },
  { a: 'telmisartan', b: 'diclofenac', severity: 'moderate', why: 'NSAIDs reduce the BP-lowering effect and can strain the kidneys.' },
  { a: 'losartan', b: 'diclofenac', severity: 'moderate', why: 'NSAIDs reduce the BP-lowering effect and can strain the kidneys.' },
  { a: 'amlodipine', b: 'ibuprofen', severity: 'moderate', why: 'NSAID painkillers can raise BP and reduce the effect of BP medicines.' },
  { a: 'amlodipine', b: 'diclofenac', severity: 'moderate', why: 'NSAID painkillers can raise BP and reduce the effect of BP medicines.' },
  { a: 'telmisartan', b: 'potassium', severity: 'high', why: 'Both raise blood potassium; dangerous heart rhythm risk.' },
  { a: 'losartan', b: 'potassium', severity: 'high', why: 'Both raise blood potassium; dangerous heart rhythm risk.' },
  { a: 'spironolactone', b: 'potassium', severity: 'high', why: 'Both raise blood potassium; dangerous heart rhythm risk.' },
  { a: 'telmisartan', b: 'spironolactone', severity: 'moderate', why: 'Both raise potassium - needs regular blood tests.' },
  { a: 'losartan', b: 'spironolactone', severity: 'moderate', why: 'Both raise potassium - needs regular blood tests.' },
  { a: 'atenolol', b: 'glimepiride', severity: 'moderate', why: 'Beta blockers can hide the warning signs (shaking, fast heartbeat) of low sugar.' },
  { a: 'hydrochlorothiazide', b: 'metformin', severity: 'moderate', why: 'Thiazide water pills can raise blood sugar slightly - sugar checks advised.' },
  { a: 'levothyroxine', b: 'calcium', severity: 'moderate', why: 'Calcium blocks thyroid tablet absorption - keep 4 hours apart.' },
  { a: 'levothyroxine', b: 'omeprazole', severity: 'moderate', why: 'Acid reducers can lower thyroid tablet absorption.' },
  { a: 'levothyroxine', b: 'pantoprazole', severity: 'moderate', why: 'Acid reducers can lower thyroid tablet absorption.' },
  { a: 'ibuprofen', b: 'diclofenac', severity: 'high', why: 'Two NSAID painkillers together - no added benefit, more stomach and kidney harm.' },
];

export const CONDITIONS = [
  { id: 'diabetes', label: 'Diabetes' },
  { id: 'bp', label: 'Blood Pressure' },
  { id: 'heart', label: 'Heart' },
  { id: 'cholesterol', label: 'Cholesterol' },
  { id: 'thyroid', label: 'Thyroid' },
  { id: 'arthritis', label: 'Arthritis' },
  { id: 'kidney', label: 'Kidney' },
  { id: 'acidity', label: 'Acidity' },
];

export function findMedicine(text) {
  if (!text) return null;
  const t = text.toLowerCase().trim();
  return MEDICINES.find((m) =>
    m.id === t ||
    t.includes(m.generic.toLowerCase().split(' ')[0]) ||
    m.brands.some((b) => t.includes(b.toLowerCase())) ||
    m.aliases.some((a) => t.includes(a))
  ) || null;
}

export function getMedicine(id) {
  return MEDICINES.find((m) => m.id === id) || null;
}

export function sourcesFor(med) {
  const q = med.generic.split(' ')[0];
  // These are search/home pages for the user to open, not documents MedPay retrieved.
  // Retrieved documents (with passages) come from agents/retrieval.js.
  return [
    { label: `Search DailyMed for ${q}`, url: SOURCES.dailymed(q) },
    { label: `Search MedlinePlus for ${q}`, url: SOURCES.medlineplus(q) },
    { label: 'CDSCO website (no public API)', url: SOURCES.cdsco },
  ];
}
