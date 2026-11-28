// Unit tests for nearby pharmacy search & geocoding (server/pharmacies.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findNearbyPharmacies, geocodePlace, haversineMeters } from '../../server/pharmacies.mjs';

test('haversineMeters computes realistic distance', () => {
  const d = haversineMeters(12.9716, 77.5946, 12.9784, 77.6408);
  assert.ok(d > 4500 && d < 5500, `expected ~5 km, got ${d}`);
});

test('findNearbyPharmacies parses nodes/ways, sorts nearest-first and formats fields', async () => {
  const fakeOverpass = {
    elements: [
      { type: 'way', id: 2, center: { lat: 12.9816, lon: 77.5946 }, tags: { name: 'Far Care Pharmacy', opening_hours: '08:00-22:00' } },
      { type: 'node', id: 1, lat: 12.9720, lon: 77.5950, tags: { name: 'Apollo Pharmacy', 'addr:street': 'MG Road', 'addr:city': 'Bengaluru', phone: '+91 80 1234 5678', opening_hours: '24/7' } },
    ],
  };
  const out = await findNearbyPharmacies(
    { lat: 12.9716, lon: 77.5946, radius: 3000 },
    { fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(fakeOverpass) }), useCache: false },
  );
  assert.equal(out.status, 'ok');
  assert.equal(out.pharmacies.length, 2);
  assert.equal(out.pharmacies[0].name, 'Apollo Pharmacy');
  assert.equal(out.pharmacies[0].open24x7, true);
  assert.match(out.pharmacies[0].address, /MG Road/);
  assert.equal(out.pharmacies[0].phone, '+91 80 1234 5678');
  assert.match(out.pharmacies[0].directionsUrl, /google\.com\/maps\/dir/);
  assert.ok(out.pharmacies[0].distanceMeters < out.pharmacies[1].distanceMeters);
});

test('findNearbyPharmacies rejects invalid coordinates and falls back across mirrors', async () => {
  const bad = await findNearbyPharmacies({ lat: 999, lon: 77 });
  assert.equal(bad.status, 'invalid_input');
  assert.equal(bad.statusCode, 400);

  let calls = 0;
  const fallback = await findNearbyPharmacies(
    { lat: 12.9716, lon: 77.5946 },
    {
      useCache: false,
      fetchImpl: async () => {
        calls++;
        if (calls === 1) throw new TypeError('primary down');
        return { ok: true, status: 200, text: async () => JSON.stringify({ elements: [] }) };
      },
    },
  );
  assert.equal(calls, 2);
  assert.equal(fallback.status, 'ok');

  const allDown = await findNearbyPharmacies(
    { lat: 12.9716, lon: 77.5946 },
    { useCache: false, fetchImpl: async () => { throw new TypeError('offline'); } },
  );
  assert.equal(allDown.status, 'unavailable');
  assert.match(allDown.fallbackMapsUrl, /google\.com\/maps\/search\/pharmacy/);
});

test('geocodePlace parses Nominatim results', async () => {
  const out = await geocodePlace('Indiranagar Bengaluru', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{ display_name: 'Indiranagar, Bengaluru, India', lat: '12.9784', lon: '77.6408' }]),
    }),
  });
  assert.equal(out.status, 'ok');
  assert.equal(out.results[0].lat, 12.9784);
});
