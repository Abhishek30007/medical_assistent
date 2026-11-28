// Nearby pharmacy lookup & geocoding via OpenStreetMap (Overpass API + Nominatim).
// No API key required; gracefully returns direct search URLs if upstream is unreachable.

const DEFAULT_OVERPASS = 'https://overpass-api.de/api/interpreter';
const FALLBACK_OVERPASS = 'https://overpass.kumi.systems/api/interpreter';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map();

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatAddress(tags = {}) {
  const parts = [
    [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' '),
    tags['addr:suburb'] || tags['addr:neighbourhood'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:village'],
    tags['addr:postcode'],
  ].filter(Boolean);
  return parts.join(', ') || tags['addr:full'] || '';
}

export function parseOverpassPharmacies(json, originLat, originLon) {
  const elements = Array.isArray(json?.elements) ? json.elements : [];
  const seen = new Set();
  return elements.map((el) => {
    const lat = Number(el.lat ?? el.center?.lat);
    const lon = Number(el.lon ?? el.center?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const key = `${el.type}:${el.id}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const tags = el.tags || {};
    const distanceMeters = haversineMeters(originLat, originLon, lat, lon);
    const openingHours = tags.opening_hours || '';
    return {
      id: key,
      name: tags.name || tags.brand || 'Pharmacy',
      address: formatAddress(tags),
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

export async function findNearbyPharmacies({ lat, lon, radius = 3000 }, { fetchImpl = globalThis.fetch, overpassUrl = DEFAULT_OVERPASS, timeoutMs = 12000, useCache = fetchImpl === globalThis.fetch } = {}) {
  const nLat = Number(lat);
  const nLon = Number(lon);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLon) || nLat < -90 || nLat > 90 || nLon < -180 || nLon > 180) {
    return { status: 'invalid_input', statusCode: 400, message: 'Provide valid latitude and longitude coordinates.', pharmacies: [] };
  }
  const r = Math.min(10000, Math.max(500, Math.round(Number(radius) || 3000)));
  const cacheKey = `${nLat.toFixed(3)},${nLon.toFixed(3)},${r}`;
  if (useCache) {
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return { ...hit.data, fromCache: true };
  }

  const query = `[out:json][timeout:12];(node["amenity"="pharmacy"](around:${r},${nLat},${nLon});way["amenity"="pharmacy"](around:${r},${nLat},${nLon});relation["amenity"="pharmacy"](around:${r},${nLat},${nLon}););out center tags;`;
  const endpoints = [...new Set([overpassUrl || DEFAULT_OVERPASS, FALLBACK_OVERPASS])];
  let lastError = null;

  for (const endpoint of endpoints) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'User-Agent': 'MedPay/0.1 (medicine companion)' },
        body: `data=${encodeURIComponent(query)}`,
        signal: ctrl?.signal,
      });
      if (!res.ok) { lastError = `HTTP ${res.status}`; continue; }
      const json = JSON.parse(await res.text());
      const pharmacies = parseOverpassPharmacies(json, nLat, nLon);
      const out = {
        status: 'ok',
        source: 'OpenStreetMap (Overpass API)',
        lat: nLat,
        lon: nLon,
        radius: r,
        pharmacies,
        fallbackMapsUrl: `https://www.google.com/maps/search/pharmacy/@${nLat},${nLon},15z`,
      };
      if (useCache) cache.set(cacheKey, { at: Date.now(), data: out });
      return out;
    } catch (e) {
      lastError = e?.name === 'AbortError' ? 'Timed out' : (e?.message || 'Request failed');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    status: 'unavailable',
    message: `Could not fetch pharmacy locations right now (${lastError || 'service unavailable'}). You can still open Maps directly.`,
    lat: nLat,
    lon: nLon,
    radius: r,
    pharmacies: [],
    fallbackMapsUrl: `https://www.google.com/maps/search/pharmacy/@${nLat},${nLon},15z`,
    fallbackOsmUrl: `https://www.openstreetmap.org/#map=15/${nLat}/${nLon}`,
  };
}

export async function geocodePlace(query, { fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return { status: 'invalid_input', statusCode: 400, message: 'Enter a city, area, or PIN code.', results: [] };
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const url = `${NOMINATIM}?format=json&limit=5&q=${encodeURIComponent(q)}`;
    const res = await fetchImpl(url, { headers: { 'User-Agent': 'MedPay/0.1 (medicine companion)', Accept: 'application/json' }, signal: ctrl?.signal });
    if (!res.ok) return { status: 'unavailable', message: `Location lookup failed (HTTP ${res.status}).`, results: [] };
    const rows = JSON.parse(await res.text());
    return {
      status: 'ok',
      results: (Array.isArray(rows) ? rows : []).map((r) => ({ displayName: r.display_name, lat: Number(r.lat), lon: Number(r.lon) })).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon)),
    };
  } catch (e) {
    return { status: 'unavailable', message: e?.name === 'AbortError' ? 'Location search timed out.' : 'Location search unavailable.', results: [] };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function _clearPharmacyCache() { cache.clear(); }
