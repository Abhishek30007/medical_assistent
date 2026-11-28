// Unit tests for prescription verification & safety rules (www/js/rx/verify.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFromText } from '../../www/js/rx/extract.js';
import { matchCandidates } from '../../www/js/rx/match.js';
import { toReviewItem, setField, blockers, canVerify, slotsFor, toMedEntry, escalationMessage } from '../../www/js/rx/verify.js';
import { getMedicine } from '../../www/js/data/medicines.js';

function makeReviewed() {
  const { items } = extractFromText('Tab Glycomet 500 mg 1 tab BD PC x 5 days', 95);
  const match = matchCandidates(items[0].name.value);
  return toReviewItem(items[0], match, 'rx-1');
}

test('blockers reject unconfirmed match or critical fields; setField resets confirmation', () => {
  const item = makeReviewed();
  assert.equal(canVerify(item), false);
  assert.ok(blockers(item).some((b) => /choose the medicine/i.test(b)));

  item.medId = 'metformin';
  assert.ok(blockers(item).some((b) => /tick to confirm/i.test(b)));

  ['name', 'strength', 'dosage', 'frequency'].forEach((k) => { item.fields[k].confirmed = true; });
  assert.equal(canVerify(item), true);
  assert.deepEqual(blockers(item), []);

  // Editing any field must untick confirmed and block again.
  setField(item, 'strength', '850 mg');
  assert.equal(item.fields.strength.edited, true);
  assert.equal(item.fields.strength.confirmed, false);
  assert.equal(canVerify(item), false);
});

test('unreadable name/strength/dosage triggers required escalation until resolved', () => {
  const { items } = extractFromText('Tab Glycomet 500 1 tab BD', 95); // unitless strength -> null
  const item = toReviewItem(items[0], matchCandidates('Glycomet'), 'rx-2');
  assert.deepEqual(item.unreadable, ['strength']);
  assert.equal(item.escalation, 'required');

  item.medId = 'metformin';
  setField(item, 'strength', '500 mg');
  ['name', 'strength', 'dosage', 'frequency'].forEach((k) => { item.fields[k].confirmed = true; });
  assert.equal(canVerify(item), false, 'still blocked until escalation resolved with doctor/pharmacist');
  assert.match(blockers(item).join(' '), /doctor or pharmacist/i);

  item.escalation = 'resolved';
  item.resolvedWith = 'Dr. Verma';
  assert.equal(canVerify(item), true);
});

test('slotsFor handles patterns, HS, OD/BD/TDS and returns null for non-daily codes', () => {
  assert.deepEqual(slotsFor({ code: '1-0-1', pattern: [1, 0, 1] }), ['morning', 'night']);
  assert.deepEqual(slotsFor({ code: '0-1-1', pattern: [0, 1, 1] }), ['afternoon', 'night']);
  assert.deepEqual(slotsFor({ code: 'HS', perDay: 1 }), ['night']);
  assert.deepEqual(slotsFor({ code: 'OD', perDay: 1 }), ['morning']);
  assert.deepEqual(slotsFor({ code: 'BD', perDay: 2 }), ['morning', 'night']);
  assert.deepEqual(slotsFor({ code: 'TDS', perDay: 3 }), ['morning', 'afternoon', 'night']);
  assert.equal(slotsFor({ code: 'SOS', perDay: null }), null);
  assert.equal(slotsFor({ code: 'WEEKLY', perDay: null }), null);
  assert.equal(slotsFor(null), null);
});

test('toMedEntry sets verified:true only when fully verified and schedulable', () => {
  const unconfirmed = makeReviewed();
  const entry1 = toMedEntry(unconfirmed, { uid: 'u1', rxId: 'rx1', medicine: null });
  assert.equal(entry1.verified, false);
  assert.equal(entry1.source, 'prescription');
  assert.equal(entry1.rxStatus, 'unverified');

  unconfirmed.medId = 'metformin';
  ['name', 'strength', 'dosage', 'frequency'].forEach((k) => { unconfirmed.fields[k].confirmed = true; });
  const entry2 = toMedEntry(unconfirmed, { uid: 'u2', rxId: 'rx1', medicine: getMedicine('metformin') });
  assert.equal(entry2.verified, true);
  assert.equal(entry2.rxStatus, 'verified');
  assert.deepEqual(entry2.slots, ['morning', 'night']);
  assert.equal(entry2.strength, 500);
  assert.equal(entry2.meal, 'after');

  // SOS frequency: verified:false (no guessed daily reminders) and verified-no-reminders status
  setField(unconfirmed, 'frequency', { code: 'SOS', perDay: null });
  unconfirmed.fields.frequency.confirmed = true;
  const entrySos = toMedEntry(unconfirmed, { uid: 'u3', rxId: 'rx1', medicine: getMedicine('metformin') });
  assert.equal(entrySos.verified, false);
  assert.equal(entrySos.rxStatus, 'verified-no-reminders');
  assert.equal(entrySos.slots, null);
});

test('escalationMessage formats unreadable fields without guessing', () => {
  const { items } = extractFromText('Tab Glycomet 500 1 tab BD', 95);
  const item = toReviewItem(items[0], matchCandidates('Glycomet'), 'rx-3');
  const msg = escalationMessage([item], { patient: 'Ramesh', date: '29/11/2026' });
  assert.match(msg, /Prescription clarification request for Ramesh/);
  assert.match(msg, /Strength: unclear \(looks like "500"\)/);
  assert.match(msg, /No reminders have been set/);
});
