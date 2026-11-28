// Measures prescription recognition on the labelled sample images.
//   node scripts/rx-eval.mjs                               Tesseract, with and without OpenCV preprocessing
//   node scripts/rx-eval.mjs --gemini=http://localhost:5173  also Gemini Vision via the MedPay backend
//                                                          (the backend holds GEMINI_API_KEY; images go to Google)
//   node scripts/rx-eval.mjs --only=preprocessed           skip the no-preprocessing baseline
// Writes tests/rx/results.json and tests/rx/RESULTS.md.
import { writeFileSync } from 'node:fs';
import { evaluate, createTesseract, loadLabels } from '../tests/rx/evaluate.mjs';
import { renderReport } from '../tests/rx/report.mjs';
import { geminiAvailable } from '../www/js/rx/engines.js';

const samples = loadLabels();
const runs = [];
const worker = await createTesseract();
const modes = process.argv.includes('--only=preprocessed') ? [true] : [false, true];
for (const usePreprocess of modes) {
  console.log(`\n== tesseract, preprocessing ${usePreprocess ? 'on' : 'off'} ==`);
  runs.push(await evaluate({ engine: 'tesseract', usePreprocess, worker, samples, log: (m) => console.log('  ' + m) }));
}
await worker.terminate();
const g = process.argv.find((a) => a.startsWith('--gemini'));
if (g) {
  const base = g.split('=')[1] || 'http://localhost:5173';
  if (!(await geminiAvailable({ base }))) console.log(`\n--gemini given but ${base}/api/health does not report Gemini: skipped`);
  else {
    console.log('\n== gemini (via backend) ==');
    runs.push(await evaluate({ engine: 'gemini', samples, geminiBase: base, log: (m) => console.log('  ' + m) }));
  }
}
const out = { generatedAt: new Date().toISOString(), samples: samples.length, synthetic: samples.filter((s) => s.synthetic).length, runs };
writeFileSync(new URL('../tests/rx/results.json', import.meta.url), JSON.stringify(out, null, 1));
writeFileSync(new URL('../tests/rx/RESULTS.md', import.meta.url), renderReport(out));
console.log('\nwrote tests/rx/results.json and tests/rx/RESULTS.md');
