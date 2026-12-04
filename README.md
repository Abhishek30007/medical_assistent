# MedPay — Medicine Companion for the Elderly

A hybrid mobile app (Capacitor native shell + web screens) that turns an elderly person's medicines into a safe daily schedule, checks them against official drug data, builds a matching diet chart, and keeps a caregiver in the loop.

> MedPay helps people remember and understand their medicines. It never tells anyone to start, stop or change a medicine — conflicts are routed to a doctor or pharmacist.

## Try it

- **Web app:** https://abhishek30007.github.io/medical_assistent/
- **Caregiver portal:** https://abhishek30007.github.io/medical_assistent/portal.html
- **Android APK:** https://github.com/Abhishek30007/medical_assistent/releases/latest/download/MedPay.apk

Both are rebuilt automatically on every push to `main`.

## Run it

```bash
npm start            # serves ./www at http://localhost:5173
```

- Phone app: http://localhost:5173 → tap **Try the demo (Ramesh, 72)**, or sign up (demo OTP `4829`).
- Caregiver portal: http://localhost:5173/portal.html (same device/browser — it reads the same offline store and updates live).

No build step and no dependencies are needed for the web app. The server and the test scripts need **Node 22 or newer** (`--env-file-if-exists` and glob test paths).

To turn on the Gemini AI Helper, put your own key in `.env` as `GEMINI_API_KEY=...` and restart `npm start`. Without a key the helper says so and falls back to MedPay's built-in rules.

### Native shell (Android)

```bash
npm install
npx cap add android
npx cap sync
npx cap open android   # build & run from Android Studio
```

Inside the native shell, `www/js/native.js` switches to the Capacitor plugins (Local Notifications, Native Biometric); in the browser it uses web APIs.

## Features

| Area | What it does | Where |
| --- | --- | --- |
| Accounts | Firebase Authentication (email/password, Google), stays signed in, protected screens, sign-out clears the device; data mirrored to Cloud Firestore under `users/{uid}`; caregivers get read-only access only when the patient adds them. See [FIREBASE_SETUP.md](FIREBASE_SETUP.md) | `js/cloud/`, `firestore.rules`, `server/auth.mjs` |
| Onboarding | Account sign-in (or the offline demo), Senior / Caregiver mode, quick health profile, meal times, caregiver contact | `app.js` → `login`, `mode`, `setup` |
| Reminders | Meal-anchored dose times, Due Now card, snooze, missed-dose alerts, caregiver escalation for critical doses, refill radar | `schedule.js`, `app.js` → `tick` |
| **Validation Agent** | 7 tools: match medicine, indication, dose range, drug–drug, drug–condition, duplicates, doctor-vs-patient timing. Gives each medicine a 0–100% evidence score with source links | `agents/validation.js` |
| **Diet Chart Agent** | Daily nutrient targets (ICMR-NIN based), tap a nutrient → 3–4 Indian food options, flags food–drug clashes (grapefruit, potassium, vitamin K), meal plan | `agents/diet.js`, `data/foods.js` |
| AI Helper | With the server's Gemini agent: answers grounded in DailyMed / MedlinePlus passages, with citation chips, verified vs unverified warnings, "Could not verify", "Ask your doctor or pharmacist" and missing details. The agent can only **propose** a reminder schedule; the user approves or rejects it, and only then are reminders created. Offline or with no key: the **goal agent** (`agents/goal-agent.js`): a goal in plain words (e.g. "I have BP + diabetes meds - make a simple schedule + precautions") → matches the medicines for the conditions named → builds a meal-anchored schedule → checks safety → summarises precautions → drafts questions for the doctor/pharmacist. It shows each step and why, proposes at most **two tasks** (turn on reminders; share the questions), and does nothing until the user approves each one. Conflicts are shown as "ask your doctor or pharmacist" warnings; it never changes a dose or adds a medicine | `agents/agent-client.js`, `agents/agent-view.js`, `agents/helper.js`, `server/` |
| Precautions | How to take, avoid, watch for, if missed — per medicine, with official source links | `data/medicines.js` |
| Scanner | On-device OCR of strip / prescription text (camera or photo upload) → brand, salt and strength matched to the medicine table; prescriptions add several medicines at once | `scanner.js`, `app.js` → `scan` |
| Voice | Voice logging ("I took my sugar pill") in English/Hindi | `app.js` → `voice` |
| Notifications | On the phone: daily OS reminders for every dose (fire even when the app is closed), re-scheduled whenever medicines or meal times change; tapping one opens Home. In the browser: web notifications while the app is open. Missed-dose, refill and caregiver-escalation alerts | `native.js`, `app.js` → `syncReminders`, `tick` |
| Biometric caregiver lock | Fingerprint / Face ID (native plugin on the phone, WebAuthn in the browser, 4-digit PIN fallback). Needed to remove medicines, edit the profile or change safety rules; optional "Lock app when opened" (also re-locks after 1 min in the background) | `native.js`, `app.js` → `unlock` |
| Offline | Phone: the whole app, including the OCR engine and English data, is inside the APK. Browser: service worker + local store | `sw.js`, `scripts/vendor-ocr.js` |
| Medicine Vault labels | Each medicine shows whether its dose and timing are confirmed, whether official sources were found, and whether it came from a prescription scan or an approved AI schedule | `app.js` → `vault`, `agents/agent-view.js` |
| Caregiver portal | Adherence scorecard, 7-day streak, refill approval, escalation rule, live passbook feed, conflicts, approved AI schedules, AI helper warnings, alerts | `portal.html`, `js/portal.js` |

### Evidence score

`100 − worst finding − 5 × each extra finding` (floor 10).

- **85–100%** Supported
- **50–84%** Check with pharmacist
- **< 50%** Ask your doctor before the next dose
- **?** Not in the official reference table — cannot be checked

## Tests

```bash
npm test            # unit tests + mocked agent tests (no network, no API key)
npm run test:firebase  # Firebase emulators (needs Java 11+ and firebase-tools): rules, auth, Firestore sync, backend token checks
npm run test:agent  # only the agent tests: tool and source selection, grounding, citations,
                    # approval flow, dose-change refusals, unsupported questions, offline mode
npm run test:live   # live requests to DailyMed, MedlinePlus, CDSCO / ICMR-NIN / WHO homepages
```

See [AUDIT_REPORT.md](AUDIT_REPORT.md) for what is and is not retrieved from official sources.

## Data sources

The local reference table (`www/js/data/medicines.js`, ~21 common elderly medicines, 25 interactions) is summarised from official labels. Every result links to:

- [DailyMed](https://dailymed.nlm.nih.gov) (US National Library of Medicine) — official drug labels
- [MedlinePlus](https://medlineplus.gov) (US NIH) — patient drug information
- [CDSCO](https://cdsco.gov.in) — Indian drug regulator
- [ICMR-NIN](https://www.nin.res.in) — dietary guidelines and Indian food composition tables
- WHO — salt/sodium guidance

## Known limits (hackathon build)

- **Pill scanner reads printed text, not pill shapes.** `www/js/scanner.js` runs Tesseract.js OCR on the phone (no image is uploaded), then matches brand names, salt names and strengths against the medicine table, allowing for OCR typos. A prescription with several medicines lists them all to add. Loose pills with no printing can't be identified this way. The OCR engine (~4 MB) downloads from jsDelivr on the first scan and is cached for offline use after that.
- **OTP is not sent by SMS** (fixed demo code).
- **Sync is local**: the portal shares the browser's storage. Replace `save()` in `store.js` with an API call for real sync.
- Agents are deterministic rule engines over the local table (they work offline). An LLM can be added behind `interpret()` in `helper.js` for free-form language.
- Medical data must be reviewed by a pharmacist before real use.
