// MedPay entry point: `npm start` (loads .env, then serves the app and the /api backend).
// Serves ./www on http://localhost:5173 (localhost counts as a secure context, so camera,
// mic, notifications, service worker and WebAuthn all work). See server/index.mjs.
const { pathToFileURL } = require('url');
const path = require('path');

const load = (f) => import(pathToFileURL(path.join(__dirname, 'server', f)).href);

Promise.all([load('index.mjs'), load('config.mjs')]).then(([{ createApp }, { loadConfig }]) => {
  const config = loadConfig();
  createApp({ config }).listen(config.port, () => {
    console.log(`MedPay running at http://localhost:${config.port}  (caregiver portal: /portal.html)`);
    console.log(config.gemini.enabled ? `Gemini agent: ON (model ${config.gemini.model})` : 'Gemini agent: OFF - set GEMINI_API_KEY in .env to enable');
  });
}).catch((e) => { console.error('Failed to start MedPay server:', e.message); process.exit(1); });
