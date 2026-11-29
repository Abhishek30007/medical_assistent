# Firebase setup (MedPay)

MedPay uses the Firebase project **`medicalassistent-3d9b0`** for sign-in (Firebase Authentication) and cloud storage (Cloud Firestore). The web config lives in `www/js/firebase-config.js`. Its values identify the project and are not secrets: access is protected by sign-in and by `firestore.rules`.

## One-time console steps (project owner)

1. **Authentication → Sign-in method:** enable **Email/Password**. Enable **Google** too, if you want the Google button to work.
2. **Authentication → Settings → Authorized domains:** `localhost` is already there. Add the domain the app is hosted on, for example `abhishek30007.github.io`, or the Vercel domain.
3. **Firestore Database → Create database:** production mode, region `asia-south1`.
4. **Publish the rules:**
   - Either Firestore → Rules → paste `firestore.rules` → Publish,
   - or `npx firebase-tools deploy --only firestore:rules` (uses `.firebaserc`).
5. **Backend (`.env`)**, so the AI routes require a signed-in user:
   ```
   FIREBASE_PROJECT_ID=medicalassistent-3d9b0
   # MEDPAY_AUTH=required   (default when the project id is set; "optional" lets the offline demo use the AI helper)
   ```
   Token checks only need the project id. **Do not** add a service-account key to the repo or to `.env` for this.

## Data model

| Path | What | Who can write |
| --- | --- | --- |
| `users/{uid}` | profile and the escalation settings (never the PIN or biometric data) | the user |
| `users/{uid}/medicines/{id}` | Vault medicines. Missing values are `"unknown"`; `verified` / `verifiedBy` say who confirmed | the user |
| `users/{uid}/prescriptions/{id}` | scanned prescription lines: `unverified` (frequency unknown) or `verified` (with `verifiedBy`) | the user |
| `users/{uid}/schedules/{proposalId}` | AI schedules the user approved. Written once, never edited | the user |
| `users/{uid}/reminders/{medicineId_slot}` | only for confirmed medicines. The id makes duplicates impossible | the user |
| `users/{uid}/adherence/{date_doseKey}` | taken / missed / skipped history | the user |
| `users/{uid}/evidence/{id}` | official-source lookups (source, title, link, time). Written once | the user |
| `users/{uid}/caregivers/{caregiverUid}` | caregivers the user authorised. Read-only access | the user |

Every write carries a server timestamp (`updatedAt == request.time`). Caregivers can read a patient's records only after the patient adds the caregiver's ID in **Profile → Account**. Caregivers can never write.

## How to use it

- **Patient app:** create an account (email/password or Google) → set up your profile. **Profile → Account** shows your patient ID and lets you add caregivers. **Try the demo** stays offline with no account.
- **Caregiver portal (`/portal.html`):**
  1. Sign in. The portal shows your **caregiver ID**.
  2. The patient adds that ID in their Profile screen.
  3. Enter the patient's ID in the portal to view their records (read-only).

## Tests (local Firebase emulators; nothing touches the real project)

Needs Java 11+ and firebase-tools (`npm i -g firebase-tools`):

```bash
npm run test:firebase   # security rules, sign-up / login / logout, Firestore read/write through MedPay's sync code, backend token checks
npm test                # unit tests, including tests/unit/cloud-model.test.mjs (validation, no default doses)
```

To try the app against the emulators: run `firebase emulators:start --project medicalassistent-3d9b0`, then in the browser console run `localStorage.setItem('medpay.emulator','1')` and reload. Start the server with `FIREBASE_PROJECT_ID=medicalassistent-3d9b0 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 npm start`.
