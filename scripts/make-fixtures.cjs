// Builds deterministic test fixtures by trimming REAL responses fetched from DailyMed and
// MedlinePlus Connect (nothing is invented). Re-run to refresh: node scripts/make-fixtures.cjs
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'tests', 'fixtures');
fs.mkdirSync(OUT, { recursive: true });
const UA = { headers: { 'User-Agent': 'MedPay-tests/0.1' } };

async function main() {
  const fetchedAt = new Date().toISOString();
  const searchUrl = 'https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name=metformin&pagesize=10';
  const search = await (await fetch(searchUrl, UA)).json();
  fs.writeFileSync(path.join(OUT, 'dailymed-search-metformin.json'), JSON.stringify({ data: search.data, metadata: { total_elements: search.metadata.total_elements } }, null, 2));

  // the label MedPay's picker chooses (single-ingredient metformin)
  const best = search.data.find((d) => /^metformin/i.test(d.title) && !/\band\b/i.test(d.title.split('[')[0]));
  const xmlUrl = `https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/${best.setid}.xml`;
  const xml = await (await fetch(xmlUrl, UA)).text();
  // keep the document title + the sections the agent uses, verbatim
  const keep = ['34067-9', '34068-7', '34070-3', '43685-7', '34073-7'];
  const parts = [];
  for (const code of keep) {
    const at = xml.indexOf(`code="${code}"`);
    if (at < 0) continue;
    const start = xml.lastIndexOf('<section', at);
    const re = /<section[\s>]|<\/section>/g; re.lastIndex = start;
    let depth = 0, m, end = -1;
    while ((m = re.exec(xml))) { if (m[0].startsWith('</')) { if (--depth === 0) { end = m.index + 10; break; } } else depth++; }
    parts.push(xml.slice(start, end));
  }
  const title = (xml.match(/<title>[\s\S]*?<\/title>/) || [''])[0];
  fs.writeFileSync(path.join(OUT, 'dailymed-spl-metformin.xml'), `<?xml version="1.0"?>\n<!-- Trimmed from ${xmlUrl} fetched ${fetchedAt} -->\n<document>${title}<component><structuredBody>${parts.map((p) => `<component>${p}</component>`).join('')}</structuredBody></component></document>\n`);

  const mpUrl = 'https://connect.medlineplus.gov/service?mainSearchCriteria.v.cs=2.16.840.1.113883.6.88&mainSearchCriteria.v.dn=metformin&knowledgeResponseType=application/json';
  const mp = await (await fetch(mpUrl, UA)).json();
  fs.writeFileSync(path.join(OUT, 'medlineplus-metformin.json'), JSON.stringify({ feed: { title: mp.feed.title, entry: mp.feed.entry } }, null, 2));

  const emptyMp = await (await fetch(mpUrl.replace('metformin', 'zzqxfakedrug'), UA)).json();
  fs.writeFileSync(path.join(OUT, 'medlineplus-not-found.json'), JSON.stringify(emptyMp, null, 2));
  const emptyDm = await (await fetch(searchUrl.replace('metformin', 'zzqxfakedrug'), UA)).json();
  fs.writeFileSync(path.join(OUT, 'dailymed-search-not-found.json'), JSON.stringify(emptyDm, null, 2));

  fs.writeFileSync(path.join(OUT, 'SOURCE.md'), `# Test fixtures\n\nTrimmed copies of real responses fetched on ${fetchedAt}:\n\n- ${searchUrl}\n- ${xmlUrl} (title + 5 sections, verbatim)\n- ${mpUrl}\n- Same endpoints with the name \`zzqxfakedrug\` (not-found responses)\n\nUsed only by deterministic unit tests. Live tests in tests/integration call the real APIs.\n`);
  console.log('fixtures written; label setid', best.setid);
}
main().catch((e) => { console.error(e); process.exit(1); });
