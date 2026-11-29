// Renders a goal-agent plan (agents/goal-agent.js) in the AI Helper chat.
// Shows the plan steps (tool + why + result), the schedule, precautions, "ask your doctor or
// pharmacist" warnings, and one Approve / Not now pair per task. Everything is HTML-escaped.
import { esc } from '../ui.js';
import { fmt12, slotLabel } from '../schedule.js';

const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '#');
const TOOL_NAMES = { understandGoal: 'Understand goal', matchMedicines: 'Match medicines', buildSchedule: 'Build schedule', checkSafety: 'Check safety', summarizePrecautions: 'Summarise precautions', draftMessage: 'Draft questions' };

// entry: { goalPlan: plan, taskState: { reminders: 'approved'|'declined', draft: ... }, open }
export function goalPlanHTML(entry, i) {
  const p = entry.goalPlan;
  const st = entry.taskState || {};
  const list = (items, cls = '') => `<ul class="small ${cls}" style="margin:4px 0 0;padding-left:18px">${items.join('')}</ul>`;

  const steps = `<details style="margin-top:8px" ${entry.open ? 'open' : ''}><summary class="small"><b>How I worked it out</b> <span class="muted">(${p.steps.length} steps, app tools only)</span></summary>
    <ol class="small" style="margin:6px 0 0;padding-left:20px">${p.steps.map((s) => `<li style="margin-bottom:4px"><b>${esc(TOOL_NAMES[s.tool] || s.tool)}</b> - ${esc(s.result)}<br><span class="muted">Why: ${esc(s.why)}</span></li>`).join('')}</ol></details>`;

  const schedule = p.schedule.length ? `<div style="margin-top:10px"><b class="small">Daily schedule</b>
    <table style="margin-top:4px"><thead><tr><th>Time</th><th>Medicine</th><th>Food</th></tr></thead><tbody>
    ${p.schedule.map((s) => `<tr><td>${fmt12(s.time)}<br><span class="small muted">${esc(slotLabel(s.slot))}</span></td><td>${esc(s.name)} ${esc(s.strength)}${s.critical ? ' <span class="pill warn">Important</span>' : ''}</td><td class="small">${esc(s.food)}</td></tr>`).join('')}
    </tbody></table></div>` : '';

  const excluded = p.excluded.length ? `<div style="margin-top:10px"><b class="small">Not in the schedule yet</b>${list(p.excluded.map((x) => `<li><b>${esc(x.name)}</b>: ${esc(x.reason)}</li>`))}</div>` : '';

  const warnings = p.warnings.length ? `<div style="margin-top:10px"><b class="small">Ask your doctor or pharmacist</b>
    ${p.warnings.map((w) => `<div class="issue"><span class="b ${w.level === 'urgent' ? 'high' : 'moderate'}"></span><span>
      <span class="pill ${w.level === 'urgent' ? 'bad' : 'warn'}">${w.level === 'urgent' ? 'Check soon' : 'Caution'}</span> <b>${esc(w.title)}</b><br>
      <span class="small">${esc(w.why)}</span><br><span class="small"><b>${esc(w.ask)}</b></span>
      ${w.sources.length ? `<br>${w.sources.map((s) => `<a class="small" href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener">${esc(s.label)}</a>`).join(' · ')}` : ''}
    </span></div>`).join('')}</div>` : '';

  const precautions = p.precautions.length ? `<details style="margin-top:10px"><summary class="small"><b>Precautions (${p.precautions.length})</b> <span class="muted">MedPay summary of official labels - not live-retrieved</span></summary>
    ${p.precautions.map((c) => `<div class="small" style="margin-top:8px"><b>${esc(c.name)}</b><br>${esc(c.how)}<br><b>Avoid:</b> ${esc(c.avoid.join('; '))}<br><b>Watch for:</b> ${esc(c.watch.join('; '))}<br><b>If missed:</b> ${esc(c.missed)}
      ${c.source ? `<br><a href="${esc(safeUrl(c.source.url))}" target="_blank" rel="noopener">${esc(c.source.label)}</a>` : ''}</div>`).join('')}</details>` : '';

  const notes = p.notes.length ? list(p.notes.map((n) => `<li>${esc(n)}</li>`), 'muted') : '';

  const tasks = p.tasks.length ? `<div style="margin-top:12px"><b class="small">Waiting for your approval</b> <span class="small muted">(nothing happens until you approve)</span>
    ${p.tasks.map((t, n) => `<div class="card" style="margin-top:8px;padding:10px 12px;background:var(--surface-2)">
      <b class="small">Task ${n + 1}: ${esc(t.title)}</b><br><span class="small muted">${esc(t.detail)}</span>
      ${t.id === 'draft' && p.draft ? `<details style="margin-top:6px"><summary class="small">Preview the message</summary><pre class="small" style="white-space:pre-wrap;margin:6px 0 0">${esc(p.draft.text)}</pre></details>` : ''}
      ${st[t.id] === 'approved' ? '<div class="small" style="margin-top:6px"><span class="pill good">Approved</span></div>'
        : st[t.id] === 'declined' ? '<div class="small" style="margin-top:6px"><span class="pill grey">Not now - nothing was changed</span></div>'
          : `<div class="btn-row" style="margin-top:8px"><button class="btn sm" data-action="goal-approve" data-i="${i}" data-task="${esc(t.id)}">Approve</button><button class="btn sm ghost" data-action="goal-decline" data-i="${i}" data-task="${esc(t.id)}">Not now</button></div>`}
    </div>`).join('')}</div>` : '';

  return `<div class="bubble ai goal-plan" style="white-space:normal">
    <div>${esc(p.summary)}</div>
    ${notes}${schedule}${excluded}${warnings}${precautions}${steps}${tasks}
    ${entry.done ? `<div class="small" style="margin-top:8px">${esc(entry.done)}</div>` : ''}
    <div class="small" style="margin-top:8px"><span class="pill warn">Needs verification by your doctor or pharmacist</span></div>
  </div>`;
}
