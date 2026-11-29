# Firebase Authentication + Cloud Firestore — integration report

Branch `feature/firebase-auth-firestore`, based on `main` after PR #4.

**Status:** done and tested against the **local Firebase emulators**. **Not yet tested on the live project `medicalassistent-3d9b0`.** Its owner first has to enable the sign-in methods, create the Firestore database and publish the rules (see `FIREBASE_SETUP.md`). Until those console steps are done and the live checks below pass, live integration is not complete.

## Existing architecture inspected first

- **Before:** no real accounts. The login screen was a demo phone OTP (always `4829`). All data sat in `localStorage` (`www/js/store.js`), and the caregiver portal read the same browser's store.
- **Open PR #3** (`auth-harshita`) adds Firebase in a different project (`medical-assistant-cc9ae`), with one `patients/{uid}` document. It conflicts with `main` and would delete about 4,800 lines, including the AI helper. Its caregiver code is the patient's own uid: anyone who knows it can add themselves.
- **Decision:** one Firebase system, on `medicalassistent-3d9b0`, built on current `main`. PR #3's approach (offline-first store mirrored to Firestore, CDN-loaded SDK, caregiver portal sign-in) is reused, with the collection layout from the spec and stricter rules. **This branch replaces PR #3.** Merging both would create two auth and database systems.

## Firebase services configured

| Service | Use |
| --- | --- |
| Firebase Authentication | Email/password sign-up and sign-in, Google sign-in (popup), sign-out, `browserLocalPersistence` (stays signed in across restarts), one unique uid per user |
| Cloud Firestore | the collections below; offline-first (the app reads its local copy and mirrors changes, batched, with server timestamps) |
| Firebase Admin SDK (server) | `verifyIdToken(token, checkRevoked=true)` on every AI route; only the project id is needed (no service-account key) |

## Firestore collections

`users/{uid}`, plus subcollections of `users/{uid}`:
- `medicines`
- `prescriptions`
- `schedules`
- `reminders`
- `adherence`
- `evidence`
- `caregivers`

Fields and who can write each are in `FIREBASE_SETUP.md`. Everything else is closed.

## Security rules implemented (`firestore.rules`)

- **Users:** a user reads and writes only `users/{their uid}/**`. Signed-out visitors read nothing.
- **Caregivers:** a caregiver reads a patient's records only if `users/{patient}/caregivers/{caregiverUid}` exists with `permissions == {read: true}`. Only the patient can create that grant, and it can only be read access. Caregivers can never write. Removing the grant ends access at once.
- **No trusted uids from the client:** `ownerUid`, `updatedBy`, `verifiedBy`, `approvedBy` and `recordedBy` must equal `request.auth.uid`.
- **Server timestamps:** every write needs `updatedAt == request.time`. Schedules (`approvedAt`), dose history (`recordedAt`) and evidence (`retrievedAt`) need their own server time too.
- **Reminders:**
  - Only allowed when the stored medicine has `verified == true`. This is checked with `getAfter`, so it also works when the medicine is confirmed in the same batch.
  - The id must be `medicineId_slot`, so the same dose can't be stored twice.
  - Each needs a valid slot, a valid time and a positive strength.
- **Validation:**
  - Medicines: name 1–100 characters; strength a positive number or `"unknown"`; times per day 1–6 or `"unknown"`; meal from a fixed list.
  - A confirmed medicine must record who confirmed it.
  - An unverified prescription must have frequency `"unknown"` and no confirmer.
- **History:** approved schedules and evidence records are write-once (no edit, no delete). Dose history accepts only taken / missed / skipped, one record per dose.

## Backend token verification (`server/auth.mjs`, `server/index.mjs`)

- **Which routes:** `/api/agent`, `/api/prescription/extract` and `/api/reminders/*` need `Authorization: Bearer <Firebase ID token>`. Without a token the server answers 401 `sign_in_required`; with a bad, expired or revoked one, 401 `invalid_token`.
- **When it's on:** whenever `FIREBASE_PROJECT_ID` is set. `MEDPAY_AUTH=optional` lets the offline demo use the AI helper.
- **Proposals:** each AI schedule proposal is tied to the uid that received it. Another user gets 404, so they can neither approve nor see it.
- **Rate limit:** per user (uid) instead of per IP.
- **Health check:** `/api/health` reports `auth: required | optional | off`, and the app shows "Sign in to use the AI helper" when needed.
- **Secrets:** the Gemini key stays only in the server's `.env`. Nothing secret is in Firestore or the frontend; `firebase-config.js` holds only the public web config. `.gitignore` now blocks service-account key files.

## Reminder integration

- **Only confirmed schedules:** reminders are created only for medicines the user confirmed: typed by hand, confirmed in the Vault, or approved through an AI schedule.
- **Unconfirmed medicines:** scanned or AI-suggested ones get no reminder. The rules enforce this even if the app is bypassed.
- **Approved schedules** are stored in `schedules/{proposalId}`, with `approvedBy` and a server `approvedAt`.
- **Dose history:** taken / missed / skipped doses go to `adherence/{date_doseKey}`.
- **No duplicates:** reminders, dose records and schedules use deterministic ids.
- **Reliable across restarts:** the local store survives restarts, and the next change resends anything not yet saved. Firebase's own session keeps the user signed in.

## Data validation (`www/js/cloud/model.js`)

- **Validated before upload:** every medicine is checked first. Invalid entries stay on the device and are not uploaded.
- **Unknown, not defaults:** missing values are stored as `"unknown"`. Frequencies (and the helper's strengths) pre-filled from the medicine table for scanned or AI-suggested medicines are also stored as `"unknown"` until the user confirms. No dose is ever filled in.
- **Who changed what:** `verifiedBy` records who confirmed a medicine or prescription line, and `updatedBy` records who last changed a document.
- **What stays off Firestore:** the PIN and biometric data never leave the device. Evidence records keep the source, title, link and time, not the label text.

## Files

- **New:**
  - `www/js/cloud/model.js`, `www/js/cloud/sync.js`, `www/js/cloud/cloud.js`
  - `server/auth.mjs`
  - `firebase.json`, `.firebaserc`
  - `tests/unit/cloud-model.test.mjs`, `tests/firebase/rules.test.mjs`, `tests/firebase/auth-sync.test.mjs`
  - `FIREBASE_SETUP.md`, this report
- **Modified:**
  - `www/js/firebase-config.js` (new project config)
  - `www/js/app.js`:
    - the email/Google sign-in screen replaces the demo OTP;
    - routes are protected;
    - sign-out clears the device;
    - Profile → Account adds the patient ID and caregiver management;
    - cloud sync, evidence history, and the token sent to the AI helper.
  - `www/js/portal.js`: caregiver sign-in in its own Firebase session, patient picker, read-only cloud view.
  - `www/js/store.js`: account, demo flag, caregivers, sync hook.
  - `www/js/agents/agent-client.js`: Bearer token.
  - `server/index.mjs`: token check, proposal ownership.
  - `firestore.rules`, `www/sw.js`, `package.json`, `.gitignore`, `README.md`.
- **Not touched:** the scanner files (`www/js/rx/**`, `scanner.js` and the scan functions in `app.js`).

## Test results

**`npm run test:firebase`: 24 / 24 pass.** These run against the Firebase Auth and Firestore emulators (firebase-tools 14.27, Java 21).

| # | Spec requirement | Covered by |
| --- | --- | --- |
| 1 | Signup and login | unique uid per user; duplicate email refused; wrong password refused; right password returns the same uid and an ID token |
| 2 | Logout and session persistence | sign-out clears `currentUser`; persistence checked in the browser (below) |
| 3 | Protected routes | browser check (below) |
| 4 | Firestore storage and retrieval | full state pushed through MedPay's sync code and read back identical; nothing re-sent when unchanged; PIN not uploaded; server timestamps stored; evidence history stored |
| 5 | Two users can't access each other's records | read, list, write, delete and ownership claims all denied, through both the rules and the sync code |
| 6 | Unauthorized caregiver blocked | no grant means no read; a caregiver can't grant themselves; write access can't be granted; an authorised caregiver reads but can't write; access ends when the grant is removed |
| 7 | Approved schedules saved correctly | approved, `approvedBy` = user, server `approvedAt`, write-once |
| 8 | Unverified prescriptions can't create reminders | denied by the rules, even when the app is bypassed; allowed once the user confirms; reminders removed with their medicine |
| 9 | Backend token verification | no token → 401; bad token → 401; real emulator token passes; another user's proposal → 404; the owner can approve |

**`npm test`: 50 / 50 pass.** This includes 10 data-model tests (validation, `"unknown"` instead of defaults, reminder rules, no PIN in the user document).

**Browser check** (built-in browser, app and server against the emulators, with the token check required):
- Signed out, `#vault` redirects to sign-in.
- Created an account, set up the profile and added Metformin. The user document, the medicine (`verified`, `verifiedBy` = uid) and the `_morning` / `_night` reminders appeared in Firestore.
- Deleted the app's local data and reloaded: still signed in, and the records came back from Firestore.
- Caregiver portal (separate session, so the patient stayed signed in):
  - Created a caregiver account. Viewing the patient was blocked with "You do not have access".
  - After the patient added the caregiver ID, the portal showed the patient's records read-only, with no refill or escalation controls.
- Sign-out cleared the device and protected pages went back to sign-in. A wrong password showed "Wrong email or password". Signing in again loaded the profile, medicines and caregiver list.

## Remaining limitations

1. **Live project not verified.** Email/Password and Google must be enabled, Firestore created and the rules published on `medicalassistent-3d9b0`. The same sign-up, login, read/write and rules checks should then be repeated there.
2. **Google sign-in not exercised.** The button uses `signInWithPopup`, but no test covered it, because the emulator popup can't be automated here.
3. **Caregivers are read-only in the cloud.** Refill approval and the escalation switch in the portal work only in same-device mode. Letting caregivers write would need narrowly scoped rules or a server function.
4. **Changes from other devices load at sign-in, not live.** A user signed in on two devices sees the other device's changes after signing in again (there's no live listener yet). When both devices edit at once, the last write wins.
5. **Caregiver IDs are copied by hand.** Real invites (link or code that expires) would need a Cloud Function.
6. **AI proposals are kept in server memory for 30 minutes.** A server restart drops pending (not yet approved) proposals.
7. **Running the Firebase tests needs Java 11+ and firebase-tools.** The npm scripts need Node 22+.
