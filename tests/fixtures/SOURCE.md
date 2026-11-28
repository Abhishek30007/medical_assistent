# Test fixtures

Trimmed copies of real responses fetched on 2026-11-28T18:16:09.951Z:

- https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name=metformin&pagesize=10
- https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/b8004451-7b26-425b-b5ea-cbb1b08e30e3.xml (title + 5 sections, verbatim)
- https://connect.medlineplus.gov/service?mainSearchCriteria.v.cs=2.16.840.1.113883.6.88&mainSearchCriteria.v.dn=metformin&knowledgeResponseType=application/json
- Same endpoints with the name `zzqxfakedrug` (not-found responses)

Used only by deterministic unit tests. Live tests in tests/integration call the real APIs.
