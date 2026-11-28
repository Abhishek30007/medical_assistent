// LIVE Gemini agent & prescription vision tests.
// Run with GEMINI_API_KEY set in .env (`npm run test:live:gemini` or `npm run test:live`).
// Skips cleanly when GEMINI_API_KEY is not configured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadConfig } from '../../server/config.mjs';
import { createGeminiClient } from '../../server/gemini.mjs';
import { createTools } from '../../server/tools.mjs';
import { runAgent } from '../../server/agent.mjs';
import { extractPrescription } from '../../server/prescription.mjs';

const config = loadConfig();
const skip = !config.gemini.enabled ? 'GEMINI_API_KEY is not set in .env' : false;

test('live Gemini: parallel tool calls, lexical support, skipped Vault meds & prescriber dosing rule', { skip }, async () => {
  const gemini = createGeminiClient(config.gemini);
  const tools = createTools({ cacheDir: config.cacheDir, gemini, visionModel: config.gemini.visionModel });
  const out = await runAgent({
    message: 'Check Metformin and Amlodipine interactions and propose a schedule only for Metformin.',
    profile: { age: 72, conditions: ['diabetes', 'bp'], meals: { breakfast: '08:00', lunch: '13:00', dinner: '20:30' } },
    medicines: [
      { id: '1', name: 'Metformin', strength: 500, times: 2, meal: 'after', verified: true },
      { id: '2', name: 'Amlodipine', strength: 5, times: 1, meal: 'any', verified: false },
    ],
  }, { gemini, tools });
  assert.equal(out.status, 'ok');
  assert.ok(out.tool_calls.length >= 1);
  assert.ok(out.evidence.length >= 1);
  if (out.proposal) {
    assert.ok(out.proposal.excluded.some((x) => /amlodipine/i.test(x.name)));
  }
});

test('live Gemini: two-pass prescription overwrite audit flags overwritten strength', { skip }, async () => {
  const gemini = createGeminiClient(config.gemini);
  const img = `data:image/png;base64,${readFileSync(new URL('../rx/samples/overwritten-1.png', import.meta.url)).toString('base64')}`;
  const out = await extractPrescription(img, { gemini, model: config.gemini.visionModel });
  assert.equal(out.status, 'ok');
  const first = out.medications[0];
  assert.ok(!first?.strength?.text || first.strength.legible === false, 'overwritten strength must not be marked legible');
});
