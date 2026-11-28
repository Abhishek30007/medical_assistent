// Prescription field extraction: OCR output -> one record per medicine line, with
// name, strength, dosage, route, frequency and duration kept apart.
//
// Rules (they matter more than recall):
// - A field gets a value only when the text was read with enough confidence AND it parses
//   cleanly. Everything else stays null; whatever was seen is kept in `raw` for the reviewer.
// - Nothing is filled in from defaults, from the medicine table or from a similar name.
//   A missing unit, route or duration stays missing.
// - Two different values for one field (typical of overwriting) -> null + "conflicting".
// Pure functions: no DOM, no network. Shared by the app, the Gemini adapter and the tests.

export const FIELDS = ['name', 'strength', 'dosage', 'route', 'frequency', 'duration'];
// Fields that must be confirmed by a person before a medicine can be scheduled.
export const CRITICAL = ['name', 'strength', 'dosage', 'frequency'];
// Below this OCR word confidence (0-100) a token is treated as unreadable.
export const ACCEPT_CONF = 75;

const FORM = /^(tab|tabs|tablet|t|cap|caps|capsule|syp|syr|syrup|susp|inj|oint|cream|gel|drops?|inh|neb|sachet)\.?$/i;
const SKIP_LINE = /^(rx|r\/x|dr\.?|doctor|patient|name|age|sex|date|reg|regn|mob|phone|address|diagnosis|dx|c\/o|signature|sign|clinic|hospital|follow|review|advice|adv)\b|^\W*$/i;

// ---------------------------------------------------------------- vocabularies
// Each entry maps what is written to a normalised code. These are standard prescription
// abbreviations - expanding "BD" to "twice a day" is reading, not guessing.
const FREQ = [
  { re: /^(od|o\.d\.?|qd|q\.d\.?|once[- ]?daily|once[- ]a[- ]day|daily)$/i, code: 'OD', perDay: 1 },
  { re: /^(bd|b\.d\.?|bid|b\.i\.d\.?|twice[- ]?daily|twice[- ]a[- ]day)$/i, code: 'BD', perDay: 2 },
  { re: /^(tds|t\.d\.s\.?|tid|t\.i\.d\.?|thrice[- ]?daily|thrice[- ]a[- ]day|three[- ]times[- ]a[- ]day)$/i, code: 'TDS', perDay: 3 },
  { re: /^(qid|q\.i\.d\.?|qds|four[- ]times[- ]a[- ]day)$/i, code: 'QID', perDay: 4 },
  { re: /^(hs|h\.s\.?|at[- ]bedtime|bedtime)$/i, code: 'HS', perDay: 1 },
  { re: /^(sos|s\.o\.s\.?|prn|p\.r\.n\.?|as[- ]needed|when[- ]required)$/i, code: 'SOS', perDay: null },
  { re: /^(stat)$/i, code: 'STAT', perDay: null },
  { re: /^(weekly|once[- ]a[- ]week|once[- ]weekly)$/i, code: 'WEEKLY', perDay: null },
  { re: /^q\.?(\d{1,2})\.?h(rs?|ourly)?$/i, code: (m) => `Q${m[1]}H`, perDay: (m) => (24 % +m[1] === 0 ? 24 / +m[1] : null) },
];
const FREQ_PHRASES = ['once daily', 'once a day', 'twice daily', 'twice a day', 'thrice daily', 'thrice a day', 'three times a day', 'four times a day', 'at bedtime', 'as needed', 'when required', 'once a week', 'once weekly'];

const ROUTE = [
  { re: /^(po|p\.o\.?|oral|orally|by[- ]mouth)$/i, code: 'oral' },
  { re: /^(sl|s\.l\.?|sublingual)$/i, code: 'sublingual' },
  { re: /^(iv|i\.v\.?|intravenous)$/i, code: 'IV' },
  { re: /^(im|i\.m\.?|intramuscular)$/i, code: 'IM' },
  { re: /^(sc|s\.c\.?|s\/c|subcut|subcutaneous)$/i, code: 'SC' },
  { re: /^(topical|local|la|l\.a\.?|apply)$/i, code: 'topical' },
  { re: /^(inh|inhaled|inhalation)$/i, code: 'inhaled' },
  { re: /^(pr|rectal)$/i, code: 'rectal' },
];

const FOOD = [
  { re: /^(ac|a\.c\.?|before[- ](food|meals?|breakfast)|empty[- ]stomach)$/i, code: 'before' },
  { re: /^(pc|p\.c\.?|after[- ](food|meals?|breakfast)|with[- ]milk)$/i, code: 'after' },
  { re: /^(with[- ](food|meals?))$/i, code: 'with' },
];
const FOOD_PHRASES = ['before food', 'before meals', 'before meal', 'before breakfast', 'empty stomach', 'after food', 'after meals', 'after meal', 'after breakfast', 'with food', 'with meals', 'with milk'];

const UNIT = { mg: 'mg', mcg: 'mcg', 'µg': 'mcg', ug: 'mcg', g: 'g', gm: 'g', iu: 'IU', units: 'units', unit: 'units', ml: 'ml', '%': '%' };
const DOSE_UNIT = { tab: 'tab', tabs: 'tab', tablet: 'tab', tablets: 'tab', cap: 'cap', caps: 'cap', capsule: 'cap', capsules: 'cap', ml: 'ml', puff: 'puff', puffs: 'puff', drop: 'drop', drops: 'drop', unit: 'units', units: 'units', sachet: 'sachet', tsp: 'tsp' };
const plural = (n, unit) => `${n} ${n === 1 ? unit.replace(/s$/, '') : unit}`;
const DUR_UNIT = { d: 'days', day: 'days', days: 'days', w: 'weeks', wk: 'weeks', wks: 'weeks', week: 'weeks', weeks: 'weeks', m: 'months', mo: 'months', mon: 'months', month: 'months', months: 'months' };

// ---------------------------------------------------------------- helpers
const field = (value = null, extra = {}) => ({ value, raw: null, confidence: null, status: value === null ? 'missing' : 'read', notes: [], ...extra });
const minConf = (toks) => (toks.length ? Math.min(...toks.map((t) => (Number.isFinite(t.conf) ? t.conf : 0))) : null);
const fracToNum = (s) => (s === '½' || s === '1/2' ? 0.5 : s === '¼' || s === '1/4' ? 0.25 : s === '1½' ? 1.5 : Number(s));
const norm = (s) => s.toLowerCase().replace(/[,;:]+$/g, '');

// Splits text into tokens; when OCR words carry confidences they are kept.
function tokensOf(line) {
  if (line.words?.length) {
    return line.words.flatMap((w) => String(w.text).split(/\s+/).filter(Boolean).map((text) => ({ text, conf: Number.isFinite(w.conf) ? w.conf : (line.conf ?? 100) })));
  }
  const conf = Number.isFinite(line.conf) ? line.conf : 100;
  return String(line.text || '').split(/\s+/).filter(Boolean).map((text) => ({ text, conf }));
}

// Splits glued tokens like "500mg", "1-0-1", "x5days" so each piece can be classified.
function explode(tokens) {
  const out = [];
  const push = (t) => out.push(...explode([t]));
  tokens.forEach((t) => {
    const s = t.text.replace(/[,;]+$/, '');
    const m = s.match(/^(\d+(?:\.\d+)?)(mg|mcg|µg|ug|gm|g|iu|ml|units?|%)(\/(\d+(?:\.\d+)?)?(ml))?$/i);
    if (m) { out.push({ ...t, text: m[1] }, { ...t, text: m[2] + (m[3] || '') }); return; }
    const d = s.match(/^[x×](\d+.*)$/i);
    if (d) { out.push({ ...t, text: 'x' }); push({ ...t, text: d[1] }); return; }
    const du = s.match(/^(\d+)(d|days?|wks?|weeks?|months?)$/i);
    if (du) { out.push({ ...t, text: du[1] }, { ...t, text: du[2] }); return; }
    if (s) out.push({ ...t, text: s });
  });
  return out;
}

function multiWord(tokens, i, phrases) {
  for (const p of phrases) {
    const n = p.split(' ').length;
    const seg = tokens.slice(i, i + n);
    if (seg.length === n && seg.map((t) => norm(t.text)).join(' ') === p) return { text: p, toks: seg };
  }
  return null;
}

// ---------------------------------------------------------------- per-line parse
// Returns { name, strength, dosage, route, frequency, duration, food } with raw tokens consumed.
function parseItem(tokens) {
  const used = new Set();
  const found = { strength: [], dosage: [], route: [], frequency: [], duration: [], food: [] };
  const take = (kind, value, toks, extra = {}) => { found[kind].push({ value, toks, ...extra }); toks.forEach((t) => used.add(t)); };
  const t = tokens;

  for (let i = 0; i < t.length; i++) {
    if (used.has(t[i])) continue;
    const w = norm(t[i].text);

    // multi-word phrases: frequency / food
    const fp = multiWord(t, i, FREQ_PHRASES);
    if (fp) { const f = FREQ.find((x) => x.re.test(fp.text.replace(/ /g, '-'))) || FREQ.find((x) => x.re.test(fp.text)); if (f) { take('frequency', freqValue(f, fp.text), fp.toks); i += fp.toks.length - 1; continue; } }
    const food = multiWord(t, i, FOOD_PHRASES);
    if (food) { const f = FOOD.find((x) => x.re.test(food.text)); take('food', f.code, food.toks); i += food.toks.length - 1; continue; }
    if (w === 'by' && norm(t[i + 1]?.text || '') === 'mouth') { take('route', 'oral', [t[i], t[i + 1]]); i++; continue; }

    // 1-0-1 style dosing pattern: morning-afternoon-night (optionally 4 slots)
    const pat = w.match(/^([01½]|1\/2)-([01½]|1\/2)-([01½]|1\/2)(?:-([01½]|1\/2))?$/);
    if (pat) {
      const parts = pat.slice(1).filter((x) => x !== undefined).map(fracToNum);
      const perDay = parts.filter((x) => x > 0).length;
      take('frequency', { code: parts.map((x) => (x === 0.5 ? '½' : x)).join('-'), perDay, pattern: parts }, [t[i]]);
      continue;
    }

    // strength: number + unit (unit may be the next token)
    const num = w.match(/^\d+(?:\.\d+)?$/) || w.match(/^(\d+(?:\.\d+)?\/\d+(?:\.\d+)?)$/);
    if (num) {
      const next = norm(t[i + 1]?.text || '');
      const unit = next.match(/^(mg|mcg|µg|ug|gm|g|iu|units?|ml|%)(\/(\d+(?:\.\d+)?)?(ml))?$/);
      // "5 ml" after a dose number is a dose, not a strength, when a strength already exists or the form is liquid
      if (unit && !(unit[1] === 'ml' && (found.strength.length || /tsp|ml/.test(norm(t[i + 2]?.text || ''))))) {
        const u = UNIT[unit[1]] || unit[1];
        const per = unit[2] ? `/${unit[3] || ''}${unit[4]}` : '';
        take('strength', `${t[i].text} ${u}${per}`, [t[i], t[i + 1]]);
        i++; continue;
      }
      const dunit = DOSE_UNIT[next];
      if (dunit) { take('dosage', `${fracToNum(w)} ${dunit}`, [t[i], t[i + 1]]); i++; continue; }
      const dur = DUR_UNIT[next];
      if (dur) { take('duration', plural(+w, dur), [t[i], t[i + 1]]); i++; continue; }
      // "5/7" = 5 days, "2/52" = 2 weeks, "1/12" = 1 month (clinical shorthand)
      const frac = w.match(/^(\d{1,2})\/(7|52|12)$/);
      if (frac) { take('duration', plural(+frac[1], { 7: 'days', 52: 'weeks', 12: 'months' }[frac[2]]), [t[i]]); continue; }
      // A bare number (e.g. "Glycomet 500"): unit not written -> keep raw, do not guess mg.
      take('strength', null, [t[i]], { note: 'unit not written' });
      continue;
    }
    // fraction dose like "½ tab"
    if (/^(½|¼|1½|1\/2|1\/4)$/.test(w) && DOSE_UNIT[norm(t[i + 1]?.text || '')]) {
      take('dosage', `${fracToNum(w)} ${DOSE_UNIT[norm(t[i + 1].text)]}`, [t[i], t[i + 1]]); i++; continue;
    }
    if ((w === 'x' || w === '×' || w === 'for') && t[i + 1] && /^\d+$/.test(norm(t[i + 1].text)) && DUR_UNIT[norm(t[i + 2]?.text || '')]) {
      take('duration', plural(+t[i + 1].text, DUR_UNIT[norm(t[i + 2].text)]), [t[i], t[i + 1], t[i + 2]]); i += 2; continue;
    }
    if ((w === 'x' || w === '×') && /^\d{1,2}\/(7|52|12)$/.test(norm(t[i + 1]?.text || ''))) { used.add(t[i]); continue; }

    const f = FREQ.find((x) => x.re.test(w));
    if (f) { take('frequency', freqValue(f, w), [t[i]]); continue; }
    const r = ROUTE.find((x) => x.re.test(w));
    if (r && i > 0) { take('route', r.code, [t[i]]); continue; }
    const fd = FOOD.find((x) => x.re.test(w));
    if (fd) { take('food', fd.code, [t[i]]); continue; }
  }

  // Name = leading tokens after the dosage form, up to the first token used by another field.
  let start = 0;
  let form = null;
  if (t[0] && FORM.test(t[0].text)) { form = t[0].text.replace(/\.$/, ''); used.add(t[0]); start = 1; }
  const nameToks = [];
  for (let i = start; i < t.length && !used.has(t[i]); i++) nameToks.push(t[i]);
  return { form, nameToks, found };
}

function freqValue(f, text) {
  const m = text.match(f.re);
  return { code: typeof f.code === 'function' ? f.code(m) : f.code, perDay: typeof f.perDay === 'function' ? f.perDay(m) : f.perDay };
}

const valueKey = (v) => (v && typeof v === 'object' ? v.code : v);

// Collapses all candidate readings of one field into a single field record.
function resolve(kind, hits, accept) {
  if (!hits.length) return field();
  const raw = hits.map((h) => h.toks.map((x) => x.text).join(' ')).join(' | ');
  const confidence = Math.min(...hits.map((h) => minConf(h.toks)));
  const distinct = [...new Set(hits.map((h) => JSON.stringify(valueKey(h.value))))];
  const notes = hits.map((h) => h.note).filter(Boolean);
  if (hits.length > 1 && distinct.length > 1) return field(null, { raw, confidence, status: 'uncertain', notes: ['conflicting values (possible overwriting)'] });
  if (hits.some((h) => h.value === null)) return field(null, { raw, confidence, status: 'uncertain', notes: notes.length ? notes : ['could not parse'] });
  if (distinct.length > 1) return field(null, { raw, confidence, status: 'uncertain', notes: ['conflicting values (possible overwriting)'] });
  if (confidence < accept) return field(null, { raw, confidence, status: 'uncertain', notes: [`low OCR confidence (${Math.round(confidence)})`] });
  return field(hits[0].value, { raw, confidence, status: 'read' });
}

function resolveName(toks, accept) {
  if (!toks.length) return field();
  const raw = toks.map((x) => x.text).join(' ');
  const confidence = minConf(toks);
  const cleaned = raw.replace(/[^A-Za-z0-9+\- ]/g, '').trim();
  if (!/[a-z]{3,}/i.test(cleaned)) return field(null, { raw, confidence, status: 'uncertain', notes: ['no readable word'] });
  if (confidence < accept) return field(null, { raw, confidence, status: 'uncertain', notes: [`low OCR confidence (${Math.round(confidence)})`] });
  return field(cleaned, { raw, confidence, status: 'read' });
}

// A line starts a medicine item if it begins with a dosage form (even alone after a list number
// like "1. Tab" when OCR splits an illegible name onto the next line).
function isItemStart(tokens, numbered = false) {
  if (!tokens.length) return false;
  if (FORM.test(tokens[0].text) && (tokens.length > 1 || numbered)) return true;
  if (/^\d+[.)]$/.test(tokens[0].text) && tokens[1] && FORM.test(tokens[1].text)) return true;
  return false;
}

/**
 * @param {{lines: Array<{text: string, conf?: number, words?: Array<{text: string, conf: number}>}>}} ocr
 * @param {{accept?: number}} opts
 * @returns {{items: Array, ignored: string[]}}
 */
export function extractPrescription(ocr, opts = {}) {
  const accept = opts.accept ?? ACCEPT_CONF;
  const groups = [];
  const ignored = [];
  (ocr.lines || []).forEach((line) => {
    let toks = tokensOf(line);
    const numbered = !!(toks[0] && /^\d+[.)]$/.test(toks[0].text));
    if (numbered) toks = toks.slice(1); // "1." list numbering
    if (toks[0] && /^(rx|r\/x|℞)[:.]?$/i.test(toks[0].text)) toks = toks.slice(1);
    if (!toks.length) return;
    if (isItemStart(toks, numbered)) groups.push({ lines: [line.text], toks: [...toks] });
    else if (groups.length && !SKIP_LINE.test(line.text.trim()) && continuation(toks)) { groups[groups.length - 1].toks.push(...toks); groups[groups.length - 1].lines.push(line.text); }
    else ignored.push(line.text);
  });

  const items = groups.map((g) => {
    const { form, nameToks, found } = parseItem(explode(g.toks));
    const item = {
      form,
      text: g.lines.join('\n'),
      name: resolveName(nameToks, accept),
      strength: resolve('strength', found.strength, accept),
      dosage: resolve('dosage', found.dosage, accept),
      route: resolve('route', found.route, accept),
      frequency: resolve('frequency', found.frequency, accept),
      duration: resolve('duration', found.duration, accept),
      food: resolve('food', found.food, accept),
    };
    return item;
  });
  return { items, ignored };
}

// A follow-on line must be mostly dosing words; anything else is not attached.
function continuation(toks) {
  const ex = explode(toks);
  const { found, nameToks } = parseItem(ex);
  const hits = Object.values(found).reduce((n, a) => n + a.length, 0);
  return hits > 0 && nameToks.length <= 1;
}

// Convenience for plain text (tests, pasted text): every line gets the same confidence.
export function extractFromText(text, conf = 100, opts) {
  return extractPrescription({ lines: String(text).split(/\r?\n/).map((l) => ({ text: l.trim(), conf })).filter((l) => l.text) }, opts);
}

// Normalises a structured reading (e.g. from Gemini) through the same parsers, so a model's
// tidy answer gets no more trust than OCR text: each field is re-parsed from its raw string
// and dropped to null if the model marked it unclear or low confidence.
export function fromStructured(result, opts = {}) {
  const accept = opts.accept ?? ACCEPT_CONF;
  const items = (result?.medications || []).map((m) => {
    const conf = (k) => { const c = m?.[k]?.confidence; return Number.isFinite(c) ? (c <= 1 ? c * 100 : c) : 0; };
    const rawOf = (k) => (m?.[k]?.text == null ? null : String(m[k].text).trim() || null);
    const parts = FIELDS.filter((k) => k !== 'name').map((k) => {
      const raw = rawOf(k);
      if (!raw || m?.[k]?.legible === false) return [k, field(null, { raw, confidence: raw ? conf(k) : null, status: raw ? 'uncertain' : 'missing', notes: raw ? ['marked illegible'] : [] })];
      const parsed = extractFromText(`Tab X ${raw}`, conf(k), { accept }).items[0];
      const f = parsed?.[k] && parsed[k].status !== 'missing' ? parsed[k] : field(null, { raw, confidence: conf(k), status: 'uncertain', notes: ['could not parse'] });
      return [k, { ...f, raw }];
    });
    const nraw = rawOf('name');
    const name = !nraw ? field() : m.name.legible === false ? field(null, { raw: nraw, confidence: conf('name'), status: 'uncertain', notes: ['marked illegible'] }) : resolveName([{ text: nraw, conf: conf('name') }], accept);
    const foodRaw = rawOf('food');
    const food = foodRaw ? (extractFromText(`Tab X ${foodRaw}`, conf('food'), { accept }).items[0]?.food || field()) : field();
    return { form: m.form?.text || null, text: m.line_text || '', name, ...Object.fromEntries(parts), food };
  });
  return { items, ignored: [] };
}

// Display helpers -------------------------------------------------------------
export const fieldText = (k, v) => {
  if (v == null) return '';
  if (k === 'frequency') return v.code;
  return String(v);
};
