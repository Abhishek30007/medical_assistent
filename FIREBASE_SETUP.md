# Firebase setup (about 15 minutes)

1. console.firebase.google.com → Add project (disable Analytics).
2. Build → Authentication → Get started → enable **Email/Password**.
3. Build → Firestore Database → Create database → production mode → pick a region (e.g. asia-south1).
4. Firestore → Rules tab → paste the contents of `firestore.rules` → Publish.
5. Project settings → Your apps → Web (</>) → register → copy the config into `www/js/firebase-config.js`.
6. Authentication → Settings → Authorized domains → add `abhishek30007.github.io` (or your Pages domain). `localhost` is already allowed.
7. `npm start` → http://localhost:5173 → Create account → fill profile. Profile screen shows the **caregiver code**.
8. Open http://localhost:5173/portal.html in an **incognito window** (separate login) → create a second account → paste the code → Link.
   Mark a dose taken in the app: it appears in the portal live.

Notes
- Data model: one doc `patients/{patientUid}` holding profile, meds, log, reports, suggestions, mealsLogged, escalation settings.
- PIN / biometric credential and per-device snoozes are never synced.
- Caregiver code = patient uid (demo trade-off; production would use a Cloud Function invite).
- If both sides edit the same list (e.g. `reports`) at the same moment, last write wins.
