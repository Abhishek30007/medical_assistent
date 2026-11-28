// Renders evaluation results as Markdown (tests/rx/RESULTS.md).
import { FIELDS } from '../../www/js/rx/extract.js';

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);

function table(sum) {
  const head = `| Field | Exact match | Read correctly (when legible) | Wrong value given | Abstained (null) when legible |\n|---|---|---|---|---|`;
  const rows = FIELDS.map((k) => {
    const f = sum.fields[k];
    const legible = f.correct + f.wrong + f.abstained;
    return `| ${k} | ${pct(f.exactMatch)} (${f.correct + f.correct_null + f.rejected}/${f.total}) | ${pct(f.readCorrectly)} (${f.correct}/${legible}) | ${f.wrong + f.false_fill + f.false_accept} | ${f.abstained} |`;
  });
  return [head, ...rows].join('\n');
}

export function renderReport(out) {
  const L = [];
  L.push('# Prescription recognition — measured results', '');
  L.push(`Generated ${out.generatedAt} by \`npm run rx:eval\`. ${out.samples} labelled images, **${out.synthetic} of them synthetic**.`, '');
  if (out.synthetic === out.samples) {
    L.push('> **These numbers come from synthetic images only** (text rendered with handwriting-style fonts, then blurred / rotated / overwritten).',
      '> They are *not* a measurement of accuracy on real doctors\' handwriting, which is much harder. No real prescription samples were available.',
      '> Add de-identified real samples to `tests/rx/real/` (see `tests/rx/README.md`) and re-run to measure that.', '');
  }
  L.push('**How to read this:** a field only counts as correct if it matches exactly. "Wrong value given" is the safety number — a confident wrong value is worse than null. Null (abstained) is safe: the person must type it in. Fields the label marks as overwritten/illegible count as correct only when the system returns null.', '');
  for (const run of out.runs) {
    const s = run.summary.overall;
    L.push(`## ${run.engine}${run.engine === 'tesseract' ? ` — OpenCV preprocessing ${run.preprocess ? 'ON' : 'OFF'}` : ''}`, '');
    L.push(`Medicines found: ${s.itemsFound}/${s.items} · spurious items: ${s.spuriousItems} · right medicine first in candidate list: ${pct(s.candidateTop1)} · right medicine anywhere in candidates: ${pct(s.candidateInList)} · overwritten/illegible fields correctly rejected: ${s.rejection.correctlyRejected}/${s.rejection.total}`, '');
    L.push(table(s), '');
    L.push('<details><summary>By category</summary>', '');
    for (const [cat, c] of Object.entries(run.summary.byCategory)) {
      L.push(`### ${cat} (${c.samples} images, ${c.items} medicines; found ${c.itemsFound})`, '', table(c), '');
    }
    L.push('</details>', '');
  }
  return L.join('\n');
}
