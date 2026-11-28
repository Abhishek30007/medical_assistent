// Thin wrapper around the official Google Gen AI SDK (@google/genai).
// Adds: timeouts, retries with backoff on rate limits / server errors, error classification,
// and key redaction. Tests inject a fake client with the same `generate()` shape.

import { GoogleGenAI } from '@google/genai';
import { redact } from './config.mjs';

export class GeminiError extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status; }
}

export function classifyError(e) {
  if (e instanceof GeminiError) return e;
  const status = e?.status ?? e?.code ?? e?.response?.status;
  const msg = redact(e?.message || String(e));
  if (e?.name === 'AbortError' || /aborted|timed? ?out/i.test(msg)) return new GeminiError('timeout', 'The AI service did not respond in time.', status);
  if (status === 429 || /RESOURCE_EXHAUSTED|rate/i.test(msg)) return new GeminiError('rate_limited', 'The AI service is busy (rate limit). Try again shortly.', 429);
  if (status === 401 || status === 403 || /API key|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg)) return new GeminiError('auth', 'The AI service rejected the server\'s credentials.', status);
  if (status === 400 || /INVALID_ARGUMENT/i.test(msg)) return new GeminiError('bad_request', `The AI service rejected the request: ${msg.slice(0, 200)}`, status);
  if (status >= 500 || /UNAVAILABLE|INTERNAL|fetch failed|ECONN|ENOTFOUND/i.test(msg)) return new GeminiError('unavailable', 'The AI service is unavailable right now.', status);
  return new GeminiError('error', `AI service error: ${msg.slice(0, 200)}`, status);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createGeminiClient({ apiKey, model, timeoutMs = 45000, maxRetries = 2 }) {
  if (!apiKey) throw new GeminiError('not_configured', 'GEMINI_API_KEY is not set on the server.');
  // Function calling and JSON schemas need the v1beta API (v1 rejects them).
  const apiVersion = process.env.GEMINI_API_VERSION || 'v1beta';
  const ai = new GoogleGenAI({ apiKey, apiVersion, httpOptions: { apiVersion } });
  return {
    model,
    // contents: SDK Content[]; config: SDK GenerateContentConfig (tools, responseSchema, ...)
    async generate({ contents, config = {}, model: m = model }) {
      let attempt = 0;
      for (;;) {
        const signal = AbortSignal.timeout(timeoutMs);
        try {
          const res = await ai.models.generateContent({ model: m, contents, config: { ...config, abortSignal: signal, httpOptions: { timeout: timeoutMs, apiVersion } } });
          return res;
        } catch (e) {
          const err = classifyError(e);
          const retryable = ['rate_limited', 'unavailable', 'timeout'].includes(err.code);
          if (!retryable || attempt >= maxRetries) throw err;
          attempt += 1;
          await sleep(800 * 2 ** (attempt - 1) + Math.random() * 300);
        }
      }
    },
  };
}

// Helpers that read a response the same way for the real SDK and for test fakes.
export const callsOf = (res) => res?.functionCalls || res?.candidates?.[0]?.content?.parts?.filter((p) => p.functionCall).map((p) => p.functionCall) || [];
export const contentOf = (res) => res?.candidates?.[0]?.content || { role: 'model', parts: [{ text: textOf(res) }] };
export function textOf(res) {
  if (typeof res?.text === 'string') return res.text;
  try { return res?.text ?? res?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') ?? ''; } catch { return ''; }
}

// Parses a JSON answer; throws invalid_response if the model returned something else.
export function parseJson(res) {
  const t = textOf(res).trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(t); } catch { throw new GeminiError('invalid_response', 'The AI service returned an answer that is not valid JSON.'); }
}
