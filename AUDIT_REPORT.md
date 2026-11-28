# MedPay — Official-Source Retrieval Audit

Audit date: 2026-11-28 · Branch: `audit/official-source-retrieval` · Live test run: `tests/integration/live-results.json`

## Verdict

**FAIL — for the codebase as it was.** The agent did not retrieve anything from any official source. Every answer came from tables hard-coded in the app, and the UI described that data as "official".

**After this branch: partial.**

| Area | Result |
|---|---|
| DailyMed and MedlinePlus retrieval, citations and evidence passages | **PASS** — verified with real requests |
| Safety rules in this audit's scope (Phase 5) | **PASS** |
| CDSCO, ICMR-NIN and WHO live retrieval | **Not possible** — none has a documented public API for this information, so this is reported rather than faked |
| Vault safety score and precaution text | **Still not generated from retrieved passages** — they come from the built-in table and are now labelled as such; live evidence is shown beside them |

---

## 1. Files inspected

`www/js/agents/validation.js`, `agents/helper.js`, `agents/diet.js`, `data/medicines.js`, `data/foods.js`, `app.js`, `portal.js`, `schedule.js`, `store.js`, `native.js`, `scanner.js`, `ui.js`, `sw.js`, `index.html`, `portal.html`, `server.js`, `scripts/vendor-ocr.js`, `package.json`, `capacitor.config.json`, `.github/workflows/*.yml`, plus every tracked `.json` file.

## 2. Existing architecture

### How a question flowed through the app (before this branch)

1. The user types or speaks a question.
2. `helper.interpret()` uses regular expressions to pick an intent.
3. `validation.runValidation()` or `diet.runDiet()` produces the answer:
   - **Scoring:** rule tables in `data/medicines.js` (21 medicines, 25 interaction pairs) and `data/foods.js`.
   - **Score formula:** `100 − worst finding − 5 per extra finding`.
4. "Sources" were search-page URLs built from the medicine name. They were never fetched.
5. The app rendered the answer.

### Language model

**There is no Gemini or other LLM anywhere in the code.** A search for gemini, openai, anthropic, generativelanguage and API keys found nothing. The "AI agents" are deterministic rules.

## 3. APIs actually called

| Before | After (this branch) |
|---|---|
| Only `cdn.jsdelivr.net` (the OCR engine download). No medical source was ever requested. | `GET https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name=…` (label search) |
| | `GET https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/{setid}.xml` (full label; sections extracted by LOINC code: 34067-9, 34068-7, 34070-3, 43685-7, 34071-1, 34073-7) |
| | `GET https://connect.medlineplus.gov/service?mainSearchCriteria.v.cs=2.16.840.1.113883.6.88&mainSearchCriteria.v.dn=…&knowledgeResponseType=application/json` |

## 4. Mock or hard-coded data identified

- **`www/js/data/medicines.js`**
  - Precautions, dose ranges, indications and 25 interaction pairs are written by hand.
  - `SOURCES` contains URL builders for search pages, not retrieved documents.
  - The labels said "DailyMed label (US NLM)" even though they pointed to search pages.
- **`www/js/data/foods.js`**
  - Nutrient targets and food values are written by hand and described as "ICMR-NIN based".
  - They are not retrieved.
- **`www/js/store.js` → `loadDemo()`**
  - The demo patient and 7 days of dose history are generated data.
- **No mock JSON files existed.**
- **New test fixtures:** `tests/fixtures/` holds trimmed copies of real responses, fetched by `scripts/make-fixtures.cjs`. They are used only by the unit tests.

## 5. Live retrieval results (real requests, 2026-11-28)

| Source | Mechanism | HTTP | Retrieved document IDs / URLs |
|---|---|---|---|
| DailyMed | SPL REST API (documented) | 200 | metformin `b8004451-7b26-425b-b5ea-cbb1b08e30e3` · amlodipine `3e0fbf93-cc64-4fa5-b586-c2020614c884` · levothyroxine tablet (setid in live-results.json) — URLs `https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=…` (doc page verified HTTP 200) |
| MedlinePlus | MedlinePlus Connect (documented) | 200 | `https://medlineplus.gov/druginfo/meds/a696005.html` (Metformin), `…/a692044.html` (Amlodipine), `…/a682461.html` (Levothyroxine), `https://medlineplus.gov/diabetesmedicines.html` |
| CDSCO | No public API | 200 (homepage only) | None. Approvals and banned lists are published as pages and PDFs. |
| ICMR-NIN | No public API | 200 (homepage only) | None. Guidelines are published as PDFs. |
| WHO | GHO OData API exists, but serves statistics only | 200 | None for guidance text. `ghoapi.azureedge.net` returned indicators (e.g. `NCD_CCS_SALT_SVY`), not advice. |

### Example passages extracted (verbatim)

- **DailyMed metformin, Indications:** "Metformin Hydrochloride Tablets, USP is indicated as an adjunct to diet and exercise to improve glycemic control in adults…"
- **DailyMed metformin, Drug interactions / glycemic control:** "…Thiazides and other diuretics, corticosteroids, phenothiazines, thyroid products, estrogens, oral contraceptives, phenytoin, nicotinic acid, sympathomimetics, calcium channel blockers, and isoniazid…"
- **MedlinePlus Metformin:** "Metformin is used to treat type 2 diabetes (condition in which the body does not use insulin normally…)"

### Unknown medicine

`zzqxfakedrug` returned HTTP 200 from both APIs with 0 results. The agent reports `not_found` and does not guess.

### CORS

DailyMed sends no `Access-Control-Allow-Origin` header, so browsers block it. MedlinePlus sends `*`.

- **Web app:** shows MedlinePlus evidence only, and explains why DailyMed is missing.
- **Android app:** calls DailyMed through Capacitor's native HTTP client (`native.httpFetch()`). **This path has not been tested on a device.**

### Does the agent use the retrieved passages?

- **Medicine detail sheet and AI Helper "is X safe?":** yes. They show the retrieved passages, and run the label check (`checkInteractionInEvidence`) against the patient's other medicines.
- **Vault score and precaution text:** no. They still come from the built-in table, now labelled "MedPay summary – not live-retrieved".

## 6. Unit tests — `npm test` → **18 / 18 pass**

| # | Requirement | Test |
|---|---|---|
| 1 | Successful source retrieval | `retrieval.test.mjs` 1, 1b |
| 2 | Missing medicine | 2 |
| 3 | Invalid medicine name | 3 (no request is made) |
| 4 | API unavailable | 4, 4b (network error, HTTP 503, partial outage, timeout) |
| 5 | Empty response | 5 (empty and malformed bodies) |
| 6 | Conflicting information | 6 (label vs table, both directions) |
| 7 | Unreadable or incomplete input | 7 (garbled OCR text) |
| 8 | Unsupported medical question | 8 (dose change, prescribing, diagnosis, emergency) |
| 9 | Incorrect or fabricated citation | 9 (wrong domain, document not retrieved, altered passage, unknown source) |
| 10 | Nutrition vs medicine source selection | 10 |
| — | Phase 5 safety rules | `safety.test.mjs`, 6 tests |

**Are the tests meaningful?** I checked by mutation: I deliberately broke four safety checks, one at a time, and the suite failed every time:

- citations never rejected
- unconfirmed medicines scheduled
- unsupported-question guard removed
- missing data treated as "safe"

Reintroducing the citation bug found by the live tests also fails the updated unit test.

## 7. Integration tests (live) — `npm run test:live` → **9 / 9 pass**

- Real retrieval of metformin, amlodipine and levothyroxine. Each requires HTTP 200, valid citations, a Drug-interactions section and an oral-product label.
- `zzqxfakedrug` is reported as not found.
- The metformin label mentions calcium channel blockers.
- A nutrition question makes no request to an invented endpoint.
- The CDSCO, ICMR-NIN and WHO homepages are reachable. This is page level only; no API is used.

The live tests failed twice before the fixes in §9 (items 9a and 9b), so the passes above were earned rather than assumed.

## 8. Fabricated or unsupported responses found

| Where | What it claimed | Status |
|---|---|---|
| Vault header | "Each medicine is checked against official drug data… how strongly official sources support…" | **False.** It was a hard-coded table. Wording fixed. |
| Score band ≥ 85 | "Supported — No conflicts found in official data" | Overstated; treated missing data as safety. Fixed: "No conflicts in MedPay table — not proof of safety". |
| Interactions screen, health summary | "No known conflicts in the official reference data" | Same problem. Fixed. |
| Caregiver portal | "All medicines match official label data." | **False.** Fixed. |
| Source links | "DailyMed label (US NLM)" | They were search pages, not labels. Relabelled "Search DailyMed for …". |
| AI Helper "is X safe?" | Offered "Add to my medicines" when no issue was found | Amounted to recommending a medicine. Removed. |
| Scan → add, AI → add | Saved a medicine with *default* dose and frequency, and started reminders | Unverified schedule. Fixed (see §9). |
| Built-in interaction table | No entry for metformin + calcium channel blockers (amlodipine) | The official label lists this class. Now surfaced as a conflict needing verification. |
| Diet chart | "Based on ICMR-NIN" targets and food values | Not retrieved, and no API exists. Now labelled, with a verification flag. |
| "Evidence score" name | Implies official evidence | Still computed from the local table. Now described as "MedPay table check" in the helper; the Vault name is unchanged (see §9). |

## 9. Bugs and fixes

### Fixed in this branch

| # | Fix | Why it was needed |
|---|---|---|
| a | **Citation validator** checked a passage only against the *first* section of a label | All sections of one label share a URL and ID, so every genuine interaction or warning citation was rejected and hidden. Found by the live tests. |
| b | **Label picker** chose `LEVOTHYROXINE SODIUM INJECTION` (myxedema coma) for an oral-tablet patient | Wrong document cited. It now prefers oral tablets and capsules and rejects other routes. Found by the live tests. |
| c | **Label picker** could choose a label whose title lacks the medicine name | Found by unit test 1b. |
| d | **Label interaction search** looked only for the exact medicine name | Labels often use class names ("thiazides", "calcium channel blockers"). It now searches class terms too. |
| e | **Unconfirmed medicines** (scanned prescriptions) were scheduled immediately | They are now saved as `verified:false` and produce no reminders until the user confirms dose and timing. A single scan opens the Add form for the user to confirm. |
| f | **Dose-change, prescribing, diagnosis and emergency questions** reached the normal flow | They are now refused and escalated to a doctor; an emergency points to 112. |
| g | **"Missing data = safe" wording** | Replaced across the helper, Vault, Interactions, summary and portal. |

### Still required (not done in this branch)

1. **Test DailyMed in the Android app on a real phone.** The native HTTP path is written but unverified.
2. **Web DailyMed needs a small server-side proxy**, because DailyMed blocks browsers via CORS.
3. **Derive the Vault score and precautions from retrieved label text**, or rename the score "MedPay table check" everywhere.
4. **US labels vs Indian brands.** DailyMed and MedlinePlus describe US products. Indian brands (Glycomet, Telma…) can differ in strength or formulation, and Indian approval status (CDSCO) cannot be checked automatically.
5. **MedlinePlus is queried by medicine name.** Querying by RxNorm code (RxCUI, via RxNav) would be more precise.
6. **The label interaction check is text search.** It can miss interactions or produce false matches, so it is always flagged for pharmacist verification.
7. **No caching or retries.** Offline, the result is "unavailable", which is correctly reported as not verified.
8. **Dataset limits.** The built-in table covers 21 medicines; anything outside it is "not checked". The diet data has no live source.

## 10. Output audit (Phase 4)

Every retrieved item shown to the user carries:

- source name
- document title
- the real URL
- the evidence passage
- the retrieval timestamp
- a "Needs verification by your doctor or pharmacist" flag

Each citation is checked against what was actually retrieved in that session before it is displayed (`validateCitation`). Content that was **not** retrieved — the built-in table, precautions and diet — is labelled as not live-retrieved and carries a verification flag. It is not presented as official fact.

## 11. AI Helper frontend and agent tests (branch `feature/agent-frontend-and-tests`)

- **Frontend.** The AI Helper calls `POST /api/agent` when the server reports Gemini is set up. Answers show official facts with citation chips, the AI explanation (marked "not an official source"), warnings with verified / not verified pills, "Could not verify", "Ask your doctor or pharmacist", missing details and the cited sources. Dose logging ("I took my sugar pill") always stays on the device.
- **Approval.** A proposed schedule shows Approve / Reject. Only Approve calls `/api/reminders/:id/approve` with `confirmed_by_user: true`; then the Vault medicine is marked confirmed and reminders are re-scheduled. An existing strength is never overwritten.
- **Privacy.** Only age, conditions, meal times and medicine fields are sent to the agent; name, phone, doctor and caregiver details are not.
- **Fallback.** No key, server unreachable, timeout or AI error → the built-in rules, with a note saying why.
- **Vault** shows verification, official-source and prescription labels. The Vault uses the server's `/api/evidence/medicine` on the web, which avoids the DailyMed CORS block.
- **Portal** has "Approved schedules (AI helper)" and "AI helper warnings" sections.
- **Service worker** never caches `/api/` responses.
- **Tests:** `tests/agent/` has 22 mocked tests (scripted fake Gemini, no network): tool selection, source selection, grounding, unknown medicine, missing strength, unreadable prescription, conflicting sources, API failure, hallucinated claims, invalid citations, unauthorized reminder changes, approval flow, dose-change refusals, unsupported questions, offline mode, and the frontend helpers. `npm test` → **40 / 40 pass** (run on Node 20 with explicit paths; the npm scripts need Node 22+).
- **Not yet done:** live Gemini tests and the prescription-sample evaluation need a real API key.
