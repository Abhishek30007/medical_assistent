// Nearby pharmacy search client.
// Uses MedPay's backend (/api/pharmacies/nearby, /api/pharmacies/geocode) when available,
// and falls back directly to OpenStreetMap Overpass + Nominatim in static/APK mode.

import { getApiBase } from './agents/agent-client.js';

const OVERPASS_MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function parseOverpass(json, originLat, originLon) {
  const seen = new Set();
  return (json?.elements || []).map((el) => {
    const lat = Number(el.lat ?? el.center?.lat);
    const lon = Number(el.lon ?? el.center?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const id = `${el.type}:${el.id}`;
    if (seen.has(id)) return null;
    seen.add(id);
    const tags = el.tags || {};
    const address = [
      [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' '),
      tags['addr:suburb'] || tags['addr:neighbourhood'],
      tags['addr:city'] || tags['addr:town'] || tags['addr:village'],
      tags['addr:postcode'],
    ].filter(Boolean).join(', ') || tags['addr:full'] || '';
    const distanceMeters = haversineMeters(originLat, originLon, lat, lon);
    const openingHours = tags.opening_hours || '';
    return {
      id,
      name: tags.name || tags.brand || 'Pharmacy',
      address,
      phone: tags.phone || tags['contact:phone'] || tags['contact:mobile'] || '',
      openingHours,
      open24x7: /24\/7/i.test(openingHours),
      lat,
      lon,
      distanceMeters,
      distanceKm: +(distanceMeters / 1000).toFixed(2),
      directionsUrl: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`,
      osmUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    };
  }).filter(Boolean).sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 25);
}

export async function fetchNearbyPharmacies({ lat, lon, radius = 3000 }, { base, fetchImpl = globalThis.fetch } = {}) {
  const apiBase = base ?? getApiBase();
  try {
    const res = await fetchImpl(`${apiBase}/api/pharmacies/nearby?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&radius=${encodeURIComponent(radius)}`);
    if (res.ok) {
      const data = JSON.parse(await res.text());
      if (data && Array.isArray(data.pharmacies) && data.status !== 'not_found') return data;
    }
  } catch { /* fallback directly to Overpass below */ }

  const r = Math.min(10000, Math.max(500, Math.round(Number(radius) || 3000)));
  const query = `[out:json][timeout:12];(node["amenity"="pharmacy"](around:${r},${lat},${lon});way["amenity"="pharmacy"](around:${r},${lat},${lon});relation["amenity"="pharmacy"](around:${r},${lat},${lon}););out center tags;`;
  for (const endpoint of OVERPASS_MIRRORS) {
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
      });
      if (!res.ok) continue;
      const json = JSON.parse(await res.text());
      return {
        status: 'ok',
        source: 'OpenStreetMap (Overpass API)',
        lat: Number(lat),
        lon: Number(lon),
        radius: r,
        pharmacies: parseOverpass(json, Number(lat), Number(lon)),
        fallbackMapsUrl: `https://www.google.com/maps/search/pharmacy/@${lat},${lon},15z`,
      };
    } catch { /* try next mirror */ }
  }
  return {
    status: 'unavailable',
    message: 'Could not reach pharmacy directory right now. Open Google Maps below to search nearby pharmacies.',
    lat: Number(lat),
    lon: Number(lon),
    radius: r,
    pharmacies: [],
    fallbackMapsUrl: `https://www.google.com/maps/search/pharmacy/@${lat},${lon},15z`,
  };
}

export async function searchLocation(query, { base, fetchImpl = globalThis.fetch } = {}) {
  const apiBase = base ?? getApiBase();
  try {
    const res = await fetchImpl(`${apiBase}/api/pharmacies/geocode?q=${encodeURIComponent(query)}`);
    if (res.ok) {
      const data = JSON.parse(await res.text());
      if (data && Array.isArray(data.results)) return data;
    }
  } catch { /* fallback to Nominatim */ }

  try {
    const res = await fetchImpl(`${NOMINATIM}?format=json&limit=5&q=${encodeURIComponent(query)}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { status: 'unavailable', message: 'Location search unavailable.', results: [] };
    const rows = JSON.parse(await res.text());
    return {
      status: 'ok',
      results: (Array.isArray(rows) ? rows : []).map((r) => ({ displayName: r.display_name, lat: Number(r.lat), lon: Number(r.lon) })).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon)),
    };
  } catch {
    return { status: 'unavailable', message: 'Location search unavailable.', results: [] };
  }
}

export function getCurrentPosition(opts = { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }) {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return reject(new Error('Location access is not supported on this device/browser.'));
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      (err) => reject(new Error(err.code === 1 ? 'Location permission denied. Search by area or PIN code below.' : 'Could not get your GPS location. Search by area or PIN code below.')),
      opts,
    );
  });
}
