// Backend configuration from environment variables. Load a local .env with
// `node --env-file-if-exists=.env server.js` (npm start does this).
// The Gemini key is read here and nowhere else; it is never sent to the browser or logged.

import { fileURLToPath } from 'node:url';

export function loadConfig(env = process.env) {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  return {
    port: Number(env.PORT) || 5173,
    gemini: {
      apiKey,
      enabled: apiKey.length > 0,
      model: env.GEMINI_MODEL || 'gemini-2.5-flash',
      visionModel: env.GEMINI_VISION_MODEL || env.GEMINI_MODEL || 'gemini-2.5-flash',
      timeoutMs: Number(env.GEMINI_TIMEOUT_MS) || 45000,
      maxRetries: Number(env.GEMINI_MAX_RETRIES ?? 2),
      maxToolSteps: Number(env.AGENT_MAX_TOOL_STEPS) || 6,
    },
    cacheDir: env.MEDPAY_CACHE_DIR || new URL('./.cache/', import.meta.url),
    dbPath: env.MEDPAY_DB_PATH || fileURLToPath(new URL('./data/medpay.db', import.meta.url)),
    overpassUrl: env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter',
    maxBodyBytes: Number(env.MAX_BODY_BYTES) || 12 * 1024 * 1024,
  };
}

// Removes the API key (and anything that looks like a Google API key) from text before it is
// logged or returned to a client.
export function redact(text, key = process.env.GEMINI_API_KEY) {
  let s = String(text ?? '');
  if (key) s = s.split(key).join('[REDACTED]');
  return s.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]');
}
