// Caregiver web portal. Reads the shared local store AND syncs via SQLite backend when signed in.
import { state, subscribe, update, hydrateFromServer, activePatientId, setActivePatientId, syncStatus } from './store.js';
import { runValidation, mealText } from './agents/validation.js';
import { todayStatus, fmt12, today } from './schedule.js';
import { getMedicine } from './data/medicines.js';
import * as authClient from './auth-client.js';
import { esc, toast } from './ui.js';

const root = document.getElementById('portal');
const top = document.getElementById('top');
let portalErr = '';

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

function renderAuthCard(auth) {
  if (auth?.user) {
    const pts = auth.linkedPatients || [];
    const cur = activePatientId();
    return `<section class="card full" id="portal-auth">
      <div class="row between wrap">
        <div><b>Caregiver Account:</b> ${esc(auth.user.name)} (+91 ${esc(auth.user.phone)}) <span class="pill info">${esc(syncStatus)}</span></div>
        <div class="row" style="gap:8px">
          ${pts.length > 1 ? `<select id="portal-patient" style="min-height:36px;padding:4px 10px;width:auto">${pts.map((pt) => `<option value="${esc(pt.id)}" ${pt.id === cur ? 'selected' : ''}>${esc(pt.name)}</option>`).join('')}</select>` : ''}
          <input id="portal-link-code" placeholder="Link code (MP-...)" style="min-height:36px;padding:4px 10px;width:160px;text-transform:uppercase" />
          <button class="btn sm" data-portal="link">Link Senior</button>
          <button class="btn sm ghost" data-portal="sync">Sync</button>
          <button class="btn sm quiet" data-portal="logout">Sign out</button>
        </div>
      </div>
    </section>`;
  }
  return `<section class="card full" id="portal-auth">
    <div class="row between wrap">
      <div><b>Remote Caregiver Sync</b><br><span class="small muted">Sign in with your caregiver phone &amp; password to sync across devices, or view the local device below.</span></div>
      <div class="row" style="gap:8px">
        <input id="portal-phone" placeholder="Phone" style="min-height:36px;padding:4px 10px;width:140px" />
        <input id="portal-pass" type="password" placeholder="Password" style="min-height:36px;padding:4px 10px;width:140px" />
        <button class="btn sm" data-portal="login">Sign in</button>
      </div>
    </div>
    ${portalErr ? `<div class="small" style="color:var(--bad);margin-top:6px">${esc(portalErr)}</div>` : ''}
  </section>`;
}

function render() {
  document.documentElement.dataset.theme = state.settings.theme;
  const auth = authClient.getAuth();
  const p = state.profile;
  if (!p) {
    top.innerHTML = '<span class="pill grey">Caregiver Portal</span>';
    root.innerHTML = `${renderAuthCard(auth)}<div class="card full"><h2>No patient linked yet</h2><p class="muted">Sign in with a Caregiver account and enter the senior's Caregiver Link Code above, or open the MedPay app on this device and complete the health profile (or load the demo).</p><a class="btn" href="index.html">Open app</a></div>`;
    return;
  }
  const online = navigator.onLine;
  top.innerHTML = `
    <span class="pill grey" style="padding:10px 14px;font-size:.9em">${esc(p.name)}, ${esc(p.age)} yrs</span>
    <span class="pill ${online ? 'good' : 'warn'}" style="padding:8px 12px">● ${online ? (auth?.token ? `Synced (${esc(syncStatus)})` : 'Online (Local)') : 'Offline'}</span>
    <span class="grow"></span>
    <b>${esc(auth?.user?.name || p.caregiver?.name || 'Caregiver')}</b>`;

  const { days, pct } = weekStats();
  const v = runValidation(p, state.meds);
  const st = todayStatus(state);
  const feed = [...state.log].filter((l) => l.date === today()).sort((a, b) => b.at.localeCompare(a.at));
  const upcoming = st.filter((d) => d.status === 'upcoming' || d.status === 'due');
  const viaText = { voice: 'Logged via Voice', scanner: 'Verified via Pill Scanner', tap: 'Marked in app' };
  const nameOf = (entryId) => { const e = state.meds.find((m) => m.id === entryId); return e ? `${e.name} ${e.strength}${getMedicine(e.medId)?.doseUnit === 'mcg' ? 'mcg' : 'mg'}` : 'Medicine'; };
  const lows = state.meds.map((m) => ({ m, days: Math.floor((m.stock ?? 0) / (m.times || 1)) })).sort((a, b) => a.days - b.days);
  const reports = [...(state.reports || [])].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  const approvedSchedules = state.approvedSchedules || [];
  const agentWarnings = state.agentWarnings || [];
  const rxConfirmed = state.meds.filter((m) => m.source === 'prescription' || m.source === 'ai-proposal');

  root.innerHTML = `
  ${renderAuthCard(auth)}

  <section class="card">
    <h2 style="margin-top:0">Adherence Scorecard</h2>
    <div class="row" style="gap:24px">
      <div class="donut" style="background:conic-gradient(var(--primary) ${pct}%, var(--surface-2) 0)"><span><b style="font-size:1.8em">${pct}%</b><span class="small muted">Weekly<br>Adherence</span></span></div>
      <div class="grow"><p class="small muted" style="margin:0 0 6px">Daily Dose Streak</p>
        <div class="bars">${days.map((d) => `<div><i style="height:${Math.max(4, d.pct)}px;${d.pct < 80 ? 'background:var(--warn)' : ''}" title="${d.pct}%"></i>${d.label}</div>`).join('')}</div></div>
    </div>
  </section>

  <section class="card" id="refill">
    <h2 style="margin-top:0">Smart Refill Radar &amp; Escalation</h2>
    ${lows.slice(0, 2).map(({ m, days }) => `<div class="row between" style="margin-bottom:10px"><div class="grow"><b>${esc(m.name)} ${esc(m.strength)}mg</b> <span class="small muted">• ${m.stock ?? 0} pills left (${days} days)</span>
      <div style="height:8px;background:var(--surface-2);border-radius:8px;margin-top:6px"><div style="height:8px;width:${Math.min(100, days / 30 * 100)}%;background:${days <= 5 ? 'var(--bad)' : 'var(--primary)'};border-radius:8px"></div></div></div>
      ${days <= 5 ? `<button class="btn sm" data-refill="${m.id}">Approve Pharmacy Refill</button>` : ''}</div>`).join('')}
    <div style="margin-top:10px"><a class="btn sm ghost" href="index.html#pharmacies">Find nearby pharmacies</a></div>
    <div class="card" id="rules" style="background:var(--surface-2);margin-top:10px">
      <div class="row between"><b>Missed-Dose Escalation Rule</b><button class="switch ${state.settings.escalation ? 'on' : ''}" data-toggle="esc" role="switch" aria-checked="${state.settings.escalation}"></button></div>
      <span class="small muted">Escalate to caregiver if a critical BP/heart dose is missed &gt; ${state.settings.escalateAfter} min</span> ${state.settings.escalation ? '<span class="pill bad">Active Protection</span>' : ''}
    </div>
  </section>

  <section class="card" id="ai-schedules">
    <h2 style="margin-top:0">Approved AI &amp; Rx Schedules</h2>
    ${approvedSchedules.length ? approvedSchedules.slice(0, 3).map((s) => `
      <div class="card" style="background:var(--surface-2);margin-bottom:10px">
        <div class="row between"><span class="pill good">User Approved</span><span class="small muted">${new Date(s.approvedAt).toLocaleString('en-IN')}</span></div>
        <div style="margin-top:6px">${(s.schedule || []).map((item) => `<div class="small"><b>${esc(fmt12(item.time))}</b> · ${esc(item.name)} ${esc(item.strength || '')} (${esc(item.food || 'any')})</div>`).join('')}</div>
      </div>`).join('') : ''}
    ${rxConfirmed.length ? `<div class="stack">${rxConfirmed.map((m) => `
      <div class="row between" style="padding:6px 0;border-top:1px solid var(--line)">
        <span class="small"><b>${esc(m.name)}</b> ${esc(m.strengthText || m.strength || '')}</span>
        <span class="pill ${m.verified === true ? 'good' : 'warn'}">${m.verified === true ? 'Verified' : esc(m.rxStatus || 'Unconfirmed')}</span>
      </div>`).join('')}</div>` : (!approvedSchedules.length ? '<p class="small muted">No AI-proposed or prescription-verified schedules yet.</p>' : '')}
  </section>

  <section class="card">
    <h2 style="margin-top:0">AI Agent Warnings &amp; Safety Check</h2>
    ${agentWarnings.length ? `<div class="stack" style="margin-bottom:12px">${agentWarnings.slice(-4).reverse().map((w) => `
      <div class="card" style="padding:10px;background:${w.status === 'verified' ? 'var(--warn-soft)' : 'var(--surface-2)'}">
        <div class="row between"><span class="pill ${w.level === 'urgent' ? 'bad' : 'warn'}">${esc(w.level || 'caution')}</span><span class="pill ${w.status === 'verified' ? 'good' : 'grey'}">${w.status === 'verified' ? 'Official label' : 'Unverified'}</span></div>
        <div class="small" style="margin-top:4px">${esc(w.text)}</div>
      </div>`).join('')}</div>` : ''}
    ${v.conflicts.length ? v.conflicts.map((c) => `<div style="margin-bottom:10px"><span class="pill ${c.band.key}">${c.score}% · ${esc(c.band.label)}</span><br><b>${esc(c.title)}</b><br><span class="small muted">${esc(c.why)}</span></div>`).join('') : '<span class="pill good">No conflicts in MedPay table</span><p class="small muted">This is not proof of safety.</p>'}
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

  <section class="card full" id="reports">
    <h2 style="margin-top:0">Alerts &amp; Escalation Reports</h2>
    ${reports.length ? reports.map((r) => `<div class="row between" style="padding:6px 0;border-top:1px solid var(--line)"><span><span class="pill ${r.type?.includes('escalation') ? 'bad' : 'info'}">${esc(r.type || 'notice')}</span> ${esc(r.text)}</span><span class="small muted">${new Date(r.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></div>`).join('') : '<p class="muted small">No alerts yet.</p>'}
  </section>`;
}

document.addEventListener('click', async (e) => {
  const pBtn = e.target.closest('[data-portal]');
  if (pBtn) {
    const act = pBtn.dataset.portal;
    if (act === 'login') {
      const phone = document.getElementById('portal-phone')?.value || '';
      const password = document.getElementById('portal-pass')?.value || '';
      try {
        portalErr = '';
        const a = await authClient.login({ phone, password });
        setActivePatientId(a.user.role === 'caregiver' ? (a.linkedPatients?.[0]?.id || null) : a.user.id);
        await hydrateFromServer();
        toast(`Signed in as ${a.user.name}`);
      } catch (err) { portalErr = err.message; }
      render();
      return;
    }
    if (act === 'link') {
      const linkCode = document.getElementById('portal-link-code')?.value.trim();
      if (!linkCode) return toast('Enter the senior link code');
      try {
        const r = await authClient.linkPatient({ linkCode });
        setActivePatientId(r.patient.id);
        await hydrateFromServer(r.patient.id);
        toast(`Linked to ${r.patient.name}`);
      } catch (err) { toast(err.message); }
      render();
      return;
    }
    if (act === 'sync') { await hydrateFromServer(); toast('Synced'); return; }
    if (act === 'logout') { await authClient.logout(); render(); return; }
  }

  const refill = e.target.closest('[data-refill]');
  if (refill) {
    update((s) => { s.reports.push({ type: 'refill-approved', date: today(), at: new Date().toISOString(), text: `Caregiver approved refill: ${s.meds.find((m) => m.id === refill.dataset.refill).name}` }); });
    toast('Refill approved - share the prescription with your pharmacy');
  }
  if (e.target.closest('[data-toggle="esc"]')) update((s) => { s.settings.escalation = !s.settings.escalation; });
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'portal-patient') {
    setActivePatientId(e.target.value);
    await hydrateFromServer(e.target.value);
    render();
  }
});

subscribe(render);
window.addEventListener('online', render);
window.addEventListener('offline', render);
if (authClient.getAuth()?.token && navigator.onLine) {
  authClient.fetchMe().then((a) => a && hydrateFromServer()).catch(() => {});
}
render();
setInterval(() => {
  if (authClient.getAuth()?.token && navigator.onLine) hydrateFromServer();
  else render();
}, 15000);
