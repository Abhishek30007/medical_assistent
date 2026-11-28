// Live evaluation of the backend prescription reader (Gemini vision) on the labelled samples in
// tests/rx (created by the prescription module). Needs the server running with GEMINI_API_KEY:
//   npm start   then   node scripts/eval-gemini-rx.mjs
// Reports per category: field accuracy, and whether fields that should be rejected
// (overwritten/illegible) were returned as unclear or null instead of a confident value.
import { readFileSync, writeFileSync } from 'node:fs';

const BASE = process.env.MEDPAY_URL || 'http://localhost:5173';
const labels = JSON.parse(readFileSync(new URL('../tests/rx/labels.json', import.meta.url), 'utf8')).samples;
const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '').replace(/\.$/, '');
const FIELDS = ['name', 'strength', 'frequency', 'dosage', 'duration'];
const rows = [];

for (const s of labels) {
  const img = `data:image/png;base64,${readFileSync(new URL(`../tests/rx/${s.file}`, import.meta.url)).toString('base64')}`;
  const r = await (await fetch(`${BASE}/api/prescription/extract`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: img }) })).json();
  let correct = 0, total = 0, rejectOk = 0, rejectTotal = 0, confidentWrong = 0;
  s.items.forEach((truth, i) => {
    const got = r.medications?.[i];
    for (const f of FIELDS) {
      const g = got?.[f];
      if ((truth.reject || []).includes(f)) {
        rejectTotal++;
        if (!g?.text || g.legible === false) rejectOk++; else confidentWrong++;
        continue;
      }
      if (truth[f] == null) continue;
      total++;
      if (g?.text && norm(g.text) === norm(truth[f])) correct++;
      else if (g?.text && g.legible !== false) confidentWrong++;
    }
  });
  const ok = r.status === 'ok';
  rows.push({ file: s.file, category: s.category, status: r.status, message: ok ? undefined : r.message, accuracy: ok && total ? correct / total : null, rejectFlagged: ok && rejectTotal ? `${rejectOk}/${rejectTotal}` : '-', confidentWrong, warnings: r.warnings?.length || 0 });
  console.log(`${s.file.padEnd(28)} ${r.status} ${ok ? `acc=${total ? (100 * correct / total).toFixed(0) : '-'}% reject-flagged=${rejectTotal ? `${rejectOk}/${rejectTotal}` : '-'} confident-wrong=${confidentWrong}` : `(${r.message})`}`);
  await new Promise((res) => setTimeout(res, Number(process.env.DELAY_MS ?? 15000))); // stay under the API rate limit
}
const by = {};
rows.forEach((r) => { (by[r.category] ||= []).push(r); });
console.log('\nBy category:');
for (const [c, rs] of Object.entries(by)) {
  const acc = rs.filter((r) => r.accuracy != null);
  console.log(`  ${c.padEnd(12)} read ${acc.length}/${rs.length}  accuracy ${acc.length ? (100 * acc.reduce((a, r) => a + r.accuracy, 0) / acc.length).toFixed(0) : '-'}%  confident-wrong ${rs.reduce((a, r) => a + r.confidentWrong, 0)}  rejects flagged ${rs.map((r) => r.rejectFlagged).filter((x) => x !== '-').join(', ') || '-'}`);
}
writeFileSync(new URL('../tests/integration/gemini-rx-eval.json', import.meta.url), `${JSON.stringify({ runAt: new Date().toISOString(), rows }, null, 2)}\n`);
