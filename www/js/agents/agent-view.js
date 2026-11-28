// Rendering and state helpers for the Gemini agent's answers (AI Helper, Vault, caregiver portal).
// Pure functions: they return HTML strings or new data and never touch the DOM or the store,
// so they can be unit-tested in Node.
import { esc } from '../ui.js';

const SLOT_ORDER = ['morning', 'afternoon', 'night'];
const MEALS = ['after', 'before', 'with', 'empty', 'any'];

export const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '#');

function to12(hhmm) {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return esc(hhmm);
  return `${String(((h + 11) % 12) + 1).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

const LEVEL = { urgent: ['bad', 'Urgent'], caution: ['warn', 'Caution'], info: ['info', 'Info'] };

function citeChips(ids, i) {
  return (ids || []).map((id) => `<a class="pill info" href="#helper" data-action="agent-cite" data-i="${i}" data-id="${esc(id)}" title="Show source ${esc(id)}">${esc(id)}</a>`).join(' ');
}

function list(title, items, cls = '') {
  const xs = (items || []).filter(Boolean);
  if (!xs.length) return '';
  return `<div class="agent-list ${cls}" style="margin-top:10px"><b class="small">${title}</b><ul class="small" style="margin:4px 0 0;padding-left:18px">${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
}

export function evidenceCardHTML(e) {
  return `<div class="card" id="ev-${esc(e.id)}" style="margin-top:8px;padding:12px">
    <span class="pill info">${esc(e.id)}</span> <span class="pill grey">${esc(e.sourceName || e.source || 'Source')}</span>${e.section ? ` <span class="pill grey">${esc(e.section)}</span>` : ''}
    <div style="margin-top:6px"><b>${esc(e.title || '')}</b></div>
    ${e.passage ? `<div class="why" style="margin-top:6px">"${esc(e.passage)}"</div>` : ''}
    <div class="small muted" style="margin-top:6px">${safeUrl(e.url) !== '#' ? `<a href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener">${esc(e.url)}</a>` : 'Link unavailable'}${e.retrievedAt ? `<br>Retrieved ${esc(new Date(e.retrievedAt).toLocaleString('en-IN'))}` : ''}${e.match?.matchedFrom ? `<br>Name match: ${esc(e.match.matchedFrom)}` : ''}</div>
  </div>`;
}

function proposalHTML(entry, i) {
  const p = entry.res?.proposal;
  if (!p) return '';
  const rows = (p.schedule || []).map((d) => `<tr><td>${to12(d.time)}</td><td><b>${esc(d.name)}</b>${d.strength ? ` ${esc(d.strength)}` : ''}</td><td class="small">${esc(d.food || 'not stated')}</td></tr>`).join('');
  const excluded = (p.excluded || []).map((x) => `${x.name}: ${x.reason}`);
  const state = entry.proposalState || 'pending';
  const buttons = state === 'pending' && (p.schedule || []).length
    ? `<div class="btn-row" style="margin-top:10px"><button class="btn sm" data-action="agent-approve" data-i="${i}">Approve &amp; set reminders</button><button class="btn sm ghost" data-action="agent-reject" data-i="${i}">Reject</button></div>
       <div class="small muted" style="margin-top:6px">Nothing is changed until you press Approve. Check every dose against your prescription first.</div>`
    : '';
  return `<div class="card soft" style="margin-top:10px;padding:12px">
    <b>Proposed reminder schedule</b> ${state === 'approved' ? '<span class="pill good">Approved</span>' : state === 'rejected' ? '<span class="pill grey">Rejected</span>' : state === 'expired' ? '<span class="pill grey">Expired</span>' : '<span class="pill warn">Waiting for your approval</span>'}
    ${rows ? `<table class="small" style="width:100%;margin-top:8px;border-collapse:collapse"><thead><tr><th style="text-align:left">Time</th><th style="text-align:left">Medicine</th><th style="text-align:left">Food</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="small muted" style="margin:6px 0 0">No medicine had complete, confirmed details, so nothing can be scheduled yet.</p>'}
    ${list('Not scheduled', excluded)}
    ${buttons}
  </div>`;
}

// One AI Helper chat entry produced by the backend agent.
// entry: { agent: true, pending?, question, res, proposalState?, done?, open? }
export function agentAnswerHTML(entry, i) {
  if (entry.pending) return '<div class="bubble ai" style="white-space:normal"><span class="small muted">Checking official sources... this can take up to a minute.</span></div>';
  const res = entry.res || {};
  const a = res.answer || {};
  const cited = new Set(res.cited_evidence_ids || []);
  const evidence = (res.evidence || []).filter((e) => cited.has(e.id));
  const tools = [...new Set((res.tool_calls || []).map((t) => t.name))];

  const facts = (a.supported_facts || []).map((f) => `<li>${esc(f.text)} ${citeChips(f.evidence_ids, i)}</li>`).join('');
  const warnings = (a.warnings || []).map((w) => {
    const [cls, label] = LEVEL[w.level] || LEVEL.caution;
    return `<div class="issue"><span class="b ${cls === 'bad' ? 'high' : cls === 'warn' ? 'moderate' : 'unknown'}"></span><span>
      <span class="pill ${cls}">${label}</span> ${w.status === 'verified' ? '<span class="pill good">Verified in an official source</span>' : '<span class="pill grey">Not verified</span>'}<br>
      ${esc(w.text)} ${citeChips(w.evidence_ids, i)}</span></div>`;
  }).join('');

  return `<div class="bubble ai agent-answer" style="white-space:normal">
    ${res.refused ? '<span class="pill bad">Not answered - safety rule</span><br>' : ''}
    <div>${esc(a.summary || '')}</div>
    ${facts ? `<div style="margin-top:10px"><b class="small">What the official sources say</b><ul class="small" style="margin:4px 0 0;padding-left:18px">${facts}</ul></div>` : ''}
    ${a.ai_explanation ? `<div class="why" style="margin-top:8px"><b>AI explanation</b> <span class="small muted">(not an official source)</span><br>${esc(a.ai_explanation)}</div>` : ''}
    ${warnings ? `<div style="margin-top:10px"><b class="small">Warnings</b>${warnings}</div>` : ''}
    ${list('Could not verify', a.unverified)}
    ${list('Ask your doctor or pharmacist', a.needs_confirmation)}
    ${list('Missing details', a.missing_details)}
    ${proposalHTML(entry, i)}
    ${evidence.length ? `<details style="margin-top:10px" ${entry.open ? 'open' : ''}><summary class="small"><b>Sources (${evidence.length})</b></summary>${evidence.map(evidenceCardHTML).join('')}</details>` : ''}
    ${(a.grounding_notes || []).length ? `<details style="margin-top:6px"><summary class="small muted">How this answer was checked</summary>${list('', a.grounding_notes)}</details>` : ''}
    <div class="small muted" style="margin-top:8px">${tools.length ? `Tools used: ${esc(tools.join(', '))}` : 'No tools were used'}${res.model ? ` · ${esc(res.model)}` : ''}</div>
    <div class="small" style="margin-top:6px"><span class="pill warn">Needs verification by your doctor or pharmacist</span></div>
    ${entry.done ? `<div class="small" style="margin-top:8px">${esc(entry.done)}</div>` : ''}
  </div>`;
}

const parseStrength = (s) => { const m = String(s ?? '').match(/(\d+(?:\.\d+)?)/); return m ? Number(m[1]) : null; };
const mealOf = (food) => {
  const f = String(food || '').toLowerCase();
  if (MEALS.includes(f)) return f;
  if (/after|post/.test(f)) return 'after';
  if (/before|pre/.test(f)) return 'before';
  if (/empty/.test(f)) return 'empty';
  if (/with/.test(f)) return 'with';
  return null;
};

// Applies an APPROVED schedule (the server's approve response) to the Vault.
// Matching medicines become verified:true with the approved slots; medicines that are not in the
// Vault yet are added. Doses are copied exactly as approved - never changed.
export function applyApprovedSchedule(meds, reminders, { proposalId, at = new Date().toISOString(), uid, findMedicine = () => null } = {}) {
  const groups = new Map();
  for (const r of reminders || []) {
    if (!r?.name || !SLOT_ORDER.includes(r.slot)) continue;
    const k = String(r.name).toLowerCase();
    const g = groups.get(k) || { name: r.name, strength: r.strength, food: r.food, slots: new Set() };
    g.slots.add(r.slot);
    groups.set(k, g);
  }
  const out = (meds || []).map((m) => ({ ...m }));
  const changed = [];
  for (const g of groups.values()) {
    const slots = SLOT_ORDER.filter((s) => g.slots.has(s));
    const meal = mealOf(g.food);
    const strength = parseStrength(g.strength);
    const e = out.find((m) => String(m.name).toLowerCase() === g.name.toLowerCase());
    if (e) {
      e.verified = true;
      e.slots = slots;
      e.times = slots.length;
      if (meal) e.meal = meal;
      if (!e.strength && strength) e.strength = strength;
      e.agentApproved = { proposalId, at };
    } else {
      const med = findMedicine(g.name);
      out.push({
        id: uid ? uid() : Math.random().toString(36).slice(2, 10),
        medId: med?.id || `custom-${String(g.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: med ? med.generic.split(' (')[0] : g.name,
        strength: strength ?? '', times: slots.length, slots, meal: meal || 'any',
        stock: null, addedVia: 'ai-agent', verified: true, agentApproved: { proposalId, at },
      });
    }
    changed.push(g.name);
  }
  return { meds: out, changed };
}

// What the caregiver portal keeps from an agent answer: its warnings, with their sources.
export function agentWarningsRecord(res, question, at = new Date().toISOString()) {
  const ev = new Map((res?.evidence || []).map((e) => [e.id, e]));
  return (res?.answer?.warnings || []).map((w) => ({
    at, question: String(question || '').slice(0, 160), text: w.text, level: w.level, status: w.status,
    sources: (w.evidence_ids || []).map((id) => ev.get(id)).filter(Boolean).map((e) => ({ title: e.title, url: e.url, source: e.sourceName })),
  }));
}

// Vault status labels for one medicine.
// evidence: { status: 'loading'|'ok'|'partial'|'not_found'|'unavailable'|..., via } or undefined
export function vaultLabels(entry, evidence) {
  const out = [];
  out.push(entry.verified === false
    ? { cls: 'warn', text: 'Dose & timing not confirmed' }
    : entry.agentApproved ? { cls: 'good', text: 'Schedule approved by you' } : { cls: 'good', text: 'Confirmed by you' });
  const ev = evidence?.status;
  out.push(!ev ? { cls: 'grey', text: 'Official sources: not checked yet' }
    : ev === 'loading' ? { cls: 'grey', text: 'Official sources: checking...' }
      : ev === 'ok' ? { cls: 'good', text: 'Official label found' }
        : ev === 'partial' ? { cls: 'info', text: 'Official info: partial' }
          : ev === 'not_found' ? { cls: 'warn', text: 'Not found in official sources' }
            : { cls: 'grey', text: 'Official sources unavailable' });
  if (entry.addedVia === 'rx-scan') out.push(entry.verified === false ? { cls: 'warn', text: 'From prescription scan - check it' } : { cls: 'good', text: 'Prescription checked by you' });
  else if (entry.addedVia === 'ai-agent') out.push({ cls: 'info', text: 'Added from an approved AI schedule' });
  return out;
}
