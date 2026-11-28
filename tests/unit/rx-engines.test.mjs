// Unit tests for rx engines adapter (www/js/rx/engines.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWithGemini, geminiAvailable, backendToStructured } from '../../www/js/rx/engines.js';

function fakeFetch(status, body) {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

test('readWithGemini parses valid structured Gemini backend output', async () => {
  const res = await readWithGemini({
    imageDataUrl: 'data:image/png;base64,AAA=',
    base: 'http://localhost:5173',
    fetchImpl: fakeFetch(200, {
      status: 'ok',
      model: 'gemini-2.5-flash',
      medications: [{
        line_text: 'Tab Glycomet 500 mg 1 tab BD',
        form: { text: 'Tab', legible: true, confidence: 0.99 },
        name: { text: 'Glycomet', legible: true, confidence: 0.98 },
        strength: { text: '500 mg', legible: true, confidence: 0.96 },
        dosage: { text: '1 tab', legible: true, confidence: 0.95 },
        route: { text: null, legible: true, confidence: 0 },
        frequency: { text: 'BD', legible: true, confidence: 0.95 },
        duration: { text: null, legible: true, confidence: 0 },
        food: { text: 'after food', legible: true, confidence: 0.92 },
      }],
      warnings: [],
    }),
  });
  assert.equal(res.engine, 'gemini:gemini-2.5-flash');
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].name.value, 'Glycomet');
  assert.equal(res.items[0].strength.value, '500 mg');
  assert.equal(res.items[0].frequency.value.code, 'BD');
  assert.equal(res.items[0].food.value, 'after');
});

test('readWithGemini treats unavailable, invalid_image and model_error as errors with body.message', async () => {
  for (const [httpStatus, status, message] of [
    [503, 'unavailable', 'Gemini quota reached.'],
    [200, 'unavailable', 'The AI prescription reader is not configured on this server.'],
    [400, 'invalid_image', 'Send a PNG, JPEG or WebP photo as a base64 data URL.'],
    [200, 'model_error', 'The AI service returned an answer that is not valid JSON.'],
  ]) {
    await assert.rejects(
      () => readWithGemini({
        imageDataUrl: 'data:image/png;base64,AAA=',
        base: '',
        fetchImpl: fakeFetch(httpStatus, { status, message, medications: [], warnings: [] }),
      }),
      (err) => err instanceof Error && err.message === message,
      `${httpStatus} ${status} should reject with body.message`,
    );
  }
});

test('backendToStructured handles flat backend shape and uncertain fields', () => {
  const s = backendToStructured({
    medicines: [{ name: 'Amlong', strength: '5 mg', frequency: 'OD', uncertain: ['strength'] }],
  });
  assert.equal(s.medications[0].name.legible, true);
  assert.equal(s.medications[0].strength.legible, false);
});

test('geminiAvailable reflects GET /api/health', async () => {
  assert.equal(await geminiAvailable({ base: '', fetchImpl: fakeFetch(200, { ok: true, gemini: true }) }), true);
  assert.equal(await geminiAvailable({ base: '', fetchImpl: fakeFetch(200, { ok: true, gemini: false }) }), false);
  assert.equal(await geminiAvailable({ base: '', fetchImpl: async () => { throw new Error('offline'); } }), false);
});
