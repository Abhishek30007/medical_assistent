# MedPay – Gemini agent: handoff (2026-11-29)

## State of the code

- **Nothing below is committed.** It exists only in `C:\Users\BIT\medpay`. Commit and push it first, by path only, because another session's prescription files are also uncommitted in the same folder:
  - `server/`
  - `server.js`
  - `scripts/eval-gemini-rx.mjs`
  - `package.json`
  - `package-lock.json`
  - `.gitignore`
- **The Gemini key is in `.env`.** It is gitignored. It was pasted in a chat, so **rotate it** in Google AI Studio.
- **The key is rate-limited right now.** Every Gemini call returns 429. Wait for the quota to reset, or enable billing.
- **Run the backend:** `npm start` (loads `.env`), then open http://localhost:5173. `GET /api/health` shows whether Gemini is on.

## Left to do

1. **Re-test the backend live.** Several fixes were made after the only successful run (57 s, 5 tools, 22 evidence records) and were never verified:
   - parallel tool calls
   - the "cited passage must contain the claim" check
   - skipped Vault medicines listed in the proposal
   - the prescriber-dosing rule
2. **Evaluate the prescription reader on all 20 samples.** Run `node scripts/eval-gemini-rx.mjs` while the server is running. It hit the rate limit, so the overwrite-audit pass is untested. The first run (single pass) read an overwritten strength confidently ("250 mg" instead of 500 mg).
3. **Frontend, in `www/js/app.js` (AI Helper, Vault and portal parts only):**
   - Create `www/js/agents/agent-client.js`: health check, `POST /api/agent`, `POST /api/reminders/:id/approve` with `{confirmed_by_user:true}`.
   - **AI Helper:** a chat that uses the backend when `/api/health` says `gemini:true`, otherwise falls back to the existing rule-based `interpret()`. It needs:
     - evidence cards
     - warning cards marked verified or unverified
     - "could not verify" and "ask your doctor" lists
     - a proposed schedule with Approve and Reject buttons
     - on approve: save the medicines as `verified:true` and call `syncReminders()`
   - **Vault:** labels for verification status, source evidence status, and prescription confirmation status. Use `/api/evidence/medicine` so the web version gets DailyMed.
   - **Caregiver portal:** show approved schedules and the agent's warnings, next to the existing adherence and missed-dose views.
   - **Off limits:** do NOT edit the scanner (`www/js/rx/**`, `scanner.js`, the scan functions in `app.js`). That belongs to the prescription session, which calls `/api/prescription/extract`.
4. **Tests.**
   - Unit tests in `tests/agent/` with a mocked Gemini client covering:
     1. tool selection
     2. source selection
     3. evidence grounding
     4. unknown medicine
     5. missing strength
     6. unreadable prescription
     7. conflicting sources
     8. API failure
     9. hallucination attempts
     10. invalid citations
     11. unauthorized reminder creation
     12. approval before reminders
     13. dose-change attempts
     14. unsupported questions
     15. offline mode
   - Live tests in `tests/integration/gemini.live.test.mjs`, plus live tests for the CDSCO, ICMR-NIN and WHO document retrieval.
   - Run `npm test` and `npm run test:live`. The current baseline is 18 unit + 9 live passing. When `tests/agent/` exists, add it to the `npm test` script (it currently runs only `tests/unit`).
5. **Browser test** of the full workflow, and **Android test**.
   - The APK and the GitHub Pages site have no backend, so the AI features need the backend hosted somewhere (e.g. Cloud Run, Render). Set `ALLOWED_ORIGINS` and point the app at that URL. Never put the key in the app.
6. **Docs:** a final report (architecture, files, Gemini details, tools, sources, mock data, test results, limitations, run instructions), and updates to `README.md` and `AUDIT_REPORT.md`.
