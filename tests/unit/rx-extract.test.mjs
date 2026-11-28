// Unit tests for prescription field extraction (www/js/rx/extract.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPrescription, extractFromText, fromStructured } from '../../www/js/rx/extract.js';

test('parses standard abbreviations (OD, BD, TDS, HS, 1-0-1, PO, AC, PC, 5/7, 2/52)', () => {
  const rx = [
    '1. Tab Glycomet 500 mg 1 tab BD PC x 5/7',
    '2. Tab Amlong 5 mg 1-0-1 PO AC 2/52',
    '3. Cap Omez 20 mg 1 cap OD x 14 days',
    '4. Tab Atorva 10 mg 1 tab HS',
    '5. Tab Dolo 650 mg 1 tab TDS x 3 days',
  ].join('\n');
  const { items } = extractFromText(rx, 95);
  assert.equal(items.length, 5);

  assert.equal(items[0].name.value, 'Glycomet');
  assert.equal(items[0].strength.value, '500 mg');
  assert.equal(items[0].dosage.value, '1 tab');
  assert.equal(items[0].frequency.value.code, 'BD');
  assert.equal(items[0].frequency.value.perDay, 2);
  assert.equal(items[0].food.value, 'after');
  assert.equal(items[0].duration.value, '5 days');

  assert.equal(items[1].name.value, 'Amlong');
  assert.equal(items[1].strength.value, '5 mg');
  assert.equal(items[1].route.value, 'oral');
  assert.equal(items[1].frequency.value.code, '1-0-1');
  assert.deepEqual(items[1].frequency.value.pattern, [1, 0, 1]);
  assert.equal(items[1].food.value, 'before');
  assert.equal(items[1].duration.value, '2 weeks');

  assert.equal(items[2].frequency.value.code, 'OD');
  assert.equal(items[3].frequency.value.code, 'HS');
  assert.equal(items[4].frequency.value.code, 'TDS');
  assert.equal(items[4].frequency.value.perDay, 3);
});

test('missing fields stay null and route is never guessed from dosage form "Tab"', () => {
  const { items } = extractFromText('Tab Ecosprin 75 mg OD', 92);
  assert.equal(items.length, 1);
  assert.equal(items[0].form, 'Tab');
  assert.equal(items[0].name.value, 'Ecosprin');
  assert.equal(items[0].strength.value, '75 mg');
  assert.equal(items[0].frequency.value.code, 'OD');
  assert.equal(items[0].dosage.value, null);
  assert.equal(items[0].dosage.status, 'missing');
  assert.equal(items[0].route.value, null, 'route must not be guessed from "Tab"');
  assert.equal(items[0].route.status, 'missing');
  assert.equal(items[0].duration.value, null);
  assert.equal(items[0].food.value, null);
});

test('low OCR confidence (< 75) produces null and status uncertain', () => {
  const { items } = extractPrescription({
    lines: [{
      text: 'Tab Glycomet 500 mg 1 tab BD',
      conf: 90,
      words: [
        { text: 'Tab', conf: 95 },
        { text: 'Glycomet', conf: 92 },
        { text: '500', conf: 52 },
        { text: 'mg', conf: 55 },
        { text: '1', conf: 90 },
        { text: 'tab', conf: 90 },
        { text: 'BD', conf: 60 },
      ],
    }],
  });
  assert.equal(items[0].name.value, 'Glycomet');
  assert.equal(items[0].strength.value, null);
  assert.equal(items[0].strength.status, 'uncertain');
  assert.match(items[0].strength.notes[0], /low OCR confidence/i);
  assert.equal(items[0].frequency.value, null);
  assert.equal(items[0].frequency.status, 'uncertain');
  assert.equal(items[0].dosage.value, '1 tab');
});

test('two conflicting values for one field (overwriting) produce null + conflicting note', () => {
  const { items } = extractFromText('Tab Glycomet 500 mg 250 mg 1 tab BD OD', 95);
  assert.equal(items[0].strength.value, null);
  assert.equal(items[0].strength.status, 'uncertain');
  assert.match(items[0].strength.notes.join(' '), /conflicting/i);
  assert.equal(items[0].frequency.value, null);
  assert.equal(items[0].frequency.status, 'uncertain');
  assert.match(items[0].frequency.notes.join(' '), /conflicting/i);
});

test('unitless strength like "Tab Glycomet 500" stays null and notes missing unit', () => {
  const { items } = extractFromText('Tab Glycomet 500 1 tab BD', 95);
  assert.equal(items[0].name.value, 'Glycomet');
  assert.equal(items[0].strength.value, null);
  assert.equal(items[0].strength.status, 'uncertain');
  assert.match(items[0].strength.notes.join(' '), /unit not written/i);
  assert.equal(items[0].dosage.value, '1 tab');
  assert.equal(items[0].frequency.value.code, 'BD');
});

test('fromStructured keeps illegible or low-confidence fields as null', () => {
  const out = fromStructured({
    medications: [{
      line_text: 'Tab Glycomet 500 mg 1 tab BD',
      form: { text: 'Tab', legible: true, confidence: 0.95 },
      name: { text: 'Glycomet', legible: true, confidence: 0.95 },
      strength: { text: '500 mg', legible: false, confidence: 0.9 },
      dosage: { text: '1 tab', legible: true, confidence: 0.5 },
      route: { text: null, legible: true, confidence: 0 },
      frequency: { text: 'BD', legible: true, confidence: 0.92 },
      duration: { text: null, legible: true, confidence: 0 },
      food: { text: 'after food', legible: true, confidence: 0.9 },
    }],
  });
  assert.equal(out.items[0].name.value, 'Glycomet');
  assert.equal(out.items[0].strength.value, null);
  assert.equal(out.items[0].strength.status, 'uncertain');
  assert.equal(out.items[0].dosage.value, null);
  assert.equal(out.items[0].dosage.status, 'uncertain');
  assert.equal(out.items[0].frequency.value.code, 'BD');
  assert.equal(out.items[0].food.value, 'after');
});
