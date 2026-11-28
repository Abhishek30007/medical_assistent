// Prescription OCR safety tests (`npm run test:rx`).
// Verifies the real Tesseract + OpenCV pipeline on synthetic samples:
// 1. Overwritten or illegible fields must come back null (no false accepts).
// 2. Clean printed samples must produce zero wrong field values.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluate, createTesseract, loadLabels } from './evaluate.mjs';
import { FIELDS } from '../../www/js/rx/extract.js';

const samples = loadLabels().filter((s) => s.category === 'clean' || s.category === 'overwritten');
let worker;

after(async () => {
  if (worker) await worker.terminate();
});

async function getWorker() {
  if (!worker) worker = await createTesseract();
  return worker;
}

test('overwritten or illegible fields must come back null (0 false accepts)', async () => {
  const w = await getWorker();
  const subset = samples.filter((s) => s.category === 'overwritten');
  const run = await evaluate({ engine: 'tesseract', usePreprocess: true, worker: w, samples: subset });
  const falseAccepts = [];
  run.results.forEach((r) => {
    r.score.items.forEach((it, idx) => {
      FIELDS.forEach((k) => {
        if (it.fields[k] === 'false_accept') falseAccepts.push(`${r.file} item#${idx + 1} ${k}=${JSON.stringify(it.predicted?.[k])}`);
      });
    });
  });
  assert.deepEqual(falseAccepts, [], `Overwritten fields must stay null, got: ${falseAccepts.join(', ')}`);
  assert.equal(run.summary.overall.rejection.correctlyRejected, run.summary.overall.rejection.total);
});

test('no wrong values on the clean set (wrong + false_fill + false_accept === 0)', async () => {
  const w = await getWorker();
  const subset = samples.filter((s) => s.category === 'clean');
  const run = await evaluate({ engine: 'tesseract', usePreprocess: true, worker: w, samples: subset });
  const wrongs = [];
  run.results.forEach((r) => {
    r.score.items.forEach((it, idx) => {
      FIELDS.forEach((k) => {
        if (['wrong', 'false_fill', 'false_accept'].includes(it.fields[k])) {
          wrongs.push(`${r.file} item#${idx + 1} ${k}: truth=${JSON.stringify(it.truth[k])} got=${JSON.stringify(it.predicted?.[k])}`);
        }
      });
    });
  });
  assert.deepEqual(wrongs, [], `Expected 0 wrong values on clean set, got: ${wrongs.join('; ')}`);
});
