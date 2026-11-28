// Caregiver web portal. Reads the same offline store as the phone app (same
// origin) and updates live when the app logs a dose - a stand-in for cloud sync.
import { state, subscribe, update } from './store.js';
import { runValidation, mealText } from './agents/validation.js';
import { todayStatus, fmt12, today } from './schedule.js';
import { getMedicine } from './data/medicines.js';
import { esc, toast } from './ui.js';

const root = document.getElementById('portal');
const top = document.getElementById('top');

function weekStats() {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const date = d.toISOString().slice(0, 10);
    const recs = state.log.filter((l) => l.date === date);
    const taken = recs.filter((l) => l.status === 'taken').length;
    days.push({ label: d.toLocaleDateString('en-IN', { weekday: 'short' }), pct: recs.length ? Math.round((taken / recs.length) * 100) : 0, total: recs.length });
  }
  const all = days.filter((d) => d.total);
  const pct = all.length ? Math.round(all.reduce((a, d) => a + d.pct, 0) / all.length) : 0;
  return { days, pct };
}

const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '#');

// Schedules the patient approved in the AI Helper (newest first).
function approvedHTML() {
  const list = state.agent?.approved || [];
  if (!list.length) return '<p class="muted small">No AI-proposed schedule has been approved yet. The AI helper can only propose; the patient approves each schedule in the app.</p>';
  return list.slice(0, 3).map((a, i) => `<div style="${i ? 'border-top:1px solid var(--line);padding-top:10px;margin-top:10px' : ''}">
    <span class="pill good">Approved by patient</span> <span class="small muted">${when(a.at)}</span>
    <table style="margin-top:6px"><thead><tr><th>Time</th><th>Medicine</th><th>Food</th></tr></thead><tbody>
    ${(a.schedule || []).map((d) => `<tr><td>${fmt12(d.time)}</td><td>${esc(d.name)} ${esc(d.strength || '')}</td><td class="small">${esc(d.food || 'not stated')}</td></tr>`).join('')}
    </tbody></table>
    ${(a.excluded || []).length ? `<p class="small muted" style="margin:6px 0 0">Not scheduled: ${a.excluded.map((x) => `${esc(x.name)} (${esc((x.missing || []).join(', ') || 'not included')})`).join('; ')}</p>` : ''}
  </div>`).join('');
}

// Warnings the AI helper showed the patient, marked verified (found in a retrieved official
// passage) or unverified.
function warningsHTML() {
  const list = state.agent?.warnings || [];
  if (!list.length) return '<p class="muted small">No warnings from the AI helper yet.</p>';
  const cls = { urgent: 'bad', caution: 'warn', info: 'info' };
  return list.slice(0, 8).map((w) => `<div style="padding:8px 0;border-top:1px solid var(--line)">
    <span class="pill ${cls[w.level] || 'warn'}">${esc(w.level || 'caution')}</span> ${w.status === 'verified' ? '<span class="pill good">Verified in official source</span>' : '<span class="pill grey">Not verified</span>'}
    <span class="small muted">${when(w.at)}</span><br>${esc(w.text)}
    ${w.question ? `<div class="small muted">Asked: "${esc(w.question)}"</div>` : ''}
    ${(w.sources || []).map((s) => `<div class="small"><a href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener">${esc(s.source || '')}: ${esc(String(s.title || '').slice(0, 80))}</a></div>`).join('')}
  </div>`).join('');
}

function render() {
  document.documentElement.dataset.theme = state.settings.theme;
  const p = state.profile;
  if (!p) { root.innerHTML = '<div class="card full"><h2>No patient linked yet</h2><p class="muted">Open the MedPay app on this device and complete the health profile (or load the demo).</p><a class="btn" href="index.html">Open app</a></div>'; top.innerHTML = ''; return; }
  const online = navigator.onLine;
  top.innerHTML = `
    <span class="pill grey" style="padding:10px 14px;font-size:.9em">${esc(p.name)}, ${esc(p.age)} yrs</span>
    <span class="pill ${online ? 'good' : 'warn'}" style="padding:8px 12px">● ${online ? 'Online & Synced' : 'Offline'}</span>
    <span class="grow"></span>
    <b>${esc(p.caregiver?.name || 'Caregiver')}</b>`;

  const { days, pct } = weekStats();
  const v = runValidation(p, state.meds);
  const st = todayStatus(state);
  const feed = [...state.log].filter((l) => l.date === today()).sort((a, b) => b.at.localeCompare(a.at));
  const upcoming = st.filter((d) => d.status === 'upcoming' || d.status === 'due');
  const viaText = { voice: 'Logged via Voice', scanner: 'Verified via Pill Scanner', tap: 'Marked in app' };
  const nameOf = (entryId) => { const e = state.meds.find((m) => m.id === entryId); return e ? `${e.name} ${e.strength}${getMedicine(e.medId)?.doseUnit === 'mcg' ? 'mcg' : 'mg'}` : 'Medicine'; };
  const lows = state.meds.map((m) => ({ m, days: Math.floor((m.stock ?? 0) / (m.times || 1)) })).sort((a, b) => a.days - b.days);
  const reports = [...(state.reports || [])].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);

  root.innerHTML = `
  <section class="card">
    <h2 style="margin-top:0">Adherence Scorecard</h2>
    <div class="row" style="gap:24px">
      <div class="donut" style="background:conic-gradient(var(--primary) ${pct}%, var(--surface-2) 0)"><span><b style="font-size:1.8em">${pct}%</b><span class="small muted">Weekly<br>Adherence</span></span></div>
      <div class="grow"><p class="small muted" style="margin:0 0 6px">Daily Dose Streak</p>
        <div class="bars">${days.map((d) => `<div><i style="height:${Math.max(4, d.pct)}px;${d.pct < 80 ? 'background:var(--warn)' : ''}" title="${d.pct}%"></i>${d.label}</div>`).join('')}</div></div>
    </div>
  </section>

  <section class="card" id="refill">
    <h2 style="margin-top:0">Smart Refill Radar & Escalation</h2>
    ${lows.slice(0, 2).map(({ m, days }) => `<div class="row between" style="margin-bottom:10px"><div class="grow"><b>${esc(m.name)} ${esc(m.strength)}mg</b> <span class="small muted">• ${m.stock ?? 0} pills left (${days} days)</span>
      <div style="height:8px;background:var(--surface-2);border-radius:8px;margin-top:6px"><div style="height:8px;width:${Math.min(100, days / 30 * 100)}%;background:${days <= 5 ? 'var(--bad)' : 'var(--primary)'};border-radius:8px"></div></div></div>
      ${days <= 5 ? `<button class="btn sm" data-refill="${m.id}">Approve Pharmacy Refill</button>` : ''}</div>`).join('')}
    <div class="card" id="rules" style="background:var(--surface-2);margin-top:10px">
      <div class="row between"><b>Missed-Dose Escalation Rule</b><button class="switch ${state.settings.escalation ? 'on' : ''}" data-toggle="esc" role="switch" aria-checked="${state.settings.escalation}"></button></div>
      <span class="small muted">Escalate to caregiver if a critical BP/heart dose is missed &gt; ${state.settings.escalateAfter} min</span> ${state.settings.escalation ? '<span class="pill bad">Active Protection</span>' : ''}
    </div>
  </section>

  <section class="card full" id="feed">
    <h2 style="margin-top:0">Live Passbook Feed</h2>
    <table><thead><tr><th>Time</th><th>Medicine</th><th>How</th><th>Status</th></tr></thead><tbody>
    ${feed.map((l) => `<tr><td>${new Date(l.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</td><td>${esc(nameOf(l.entryId))}</td><td>${viaText[l.via] || 'Logged'}</td><td><span class="pill ${l.status === 'taken' ? 'good' : 'bad'}">${l.status === 'taken' ? 'Taken' : 'Missed'}</span></td></tr>`).join('')}
    ${st.filter((d) => d.status === 'missed').map((d) => `<tr><td>${fmt12(d.time)}</td><td>${esc(d.name)}</td><td>No log yet</td><td><span class="pill bad">Missed</span></td></tr>`).join('')}
    ${upcoming.map((d) => `<tr><td>${fmt12(d.time)}</td><td>${esc(d.name)}</td><td>Scheduled Reminder · ${esc(mealText(d.meal))}</td><td><span class="pill info">Upcoming</span></td></tr>`).join('')}
    ${!feed.length && !st.length ? '<tr><td colspan="4" class="muted">No doses scheduled today.</td></tr>' : ''}
    </tbody></table>
  </section>

  <section class="card">
    <h2 style="margin-top:0">Safety check (Validation Agent)</h2>
    ${v.conflicts.length ? v.conflicts.map((c) => `<div style="margin-bottom:10px"><span class="pill ${c.band.key}">${c.score}% · ${esc(c.band.label)}</span><br><b>${esc(c.title)}</b><br><span class="small muted">${esc(c.why)}</span></div>`).join('') : '<span class="pill good">No conflicts found</span><p class="small muted">No conflicts listed in MedPay’s built-in table. This is not proof of safety.</p>'}
  </section>

  <section class="card" id="ai-schedules">
    <h2 style="margin-top:0">Approved schedules (AI helper)</h2>
    ${approvedHTML()}
  </section>

  <section class="card" id="ai-warnings">
    <h2 style="margin-top:0">AI helper warnings</h2>
    ${warningsHTML()}
  </section>

  <section class="card" id="reports">
    <h2 style="margin-top:0">Alerts & reports</h2>
    ${reports.length ? reports.map((r) => `<div class="row between" style="padding:6px 0;border-top:1px solid var(--line)"><span>${esc(r.text)}</span><span class="small muted">${new Date(r.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></div>`).join('') : '<p class="muted small">No alerts yet.</p>'}
  </section>`;
}

document.addEventListener('click', (e) => {
  const refill = e.target.closest('[data-refill]');
  if (refill) {
    update((s) => { s.reports.push({ type: 'refill-approved', date: today(), at: new Date().toISOString(), text: `Caregiver approved refill: ${s.meds.find((m) => m.id === refill.dataset.refill).name}` }); });
    toast('Refill approved - share the prescription with your pharmacy');
  }
  if (e.target.closest('[data-toggle="esc"]')) update((s) => { s.settings.escalation = !s.settings.escalation; });
});

subscribe(render);
window.addEventListener('online', render);
window.addEventListener('offline', render);
render();
setInterval(render, 30000);
