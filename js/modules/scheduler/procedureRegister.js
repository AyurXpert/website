// procedureRegister.js -- Session 396 T1b-2 (plan §3.2 item 1; owner D16). The department's Procedure Register: every sitting of the
// department procedures and quick procedures over a date range (at most 3 months), with its state -- recorded, paid / not paid / urgent,
// sent for billing, overdue. The SERVER decides who sees what (procedure_register: the department's own staff, the MS / Super Admin every
// department; an intern / PG only the department of the posting and never an amount). DOM nodes + textContent only.
import { todayISTStr } from '../../utils/dateUtils.js';   // A2d 408 (§713 / item 45): the shared IST date helper
import { safeErrorMessage } from '../../utils/errors.js';

const todayIst = () => todayISTStr();
const plusDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
const fmtD = d => d ? new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'; // ist-ok: local calendar date, same day everywhere
function el(tag, style, text) { const n = document.createElement(tag); if (style) n.style.cssText = style; if (text != null) n.textContent = text; return n; }
const STATUS = { held: 'Held', scheduled: 'Booked', in_progress: 'Started', completed: 'Done', missed: 'Not done', skipped: 'Skipped', cancelled: 'Cancelled' };
const MONEY = { paid: 'Paid', unpaid: 'Not paid', urgent: 'Urgent — owed', waived: 'Waived', unpriced: 'No price yet', credited: 'Refunded', none: '—' };

/** mount the Register (from / to / search, then the table) into `container` */
export function mountProcedureRegister({ supabase, container }) {
  if (!container) return;
  container.replaceChildren();
  const bar = el('div', 'display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end');
  const mk = (label, type) => { const l = el('label', 'display:flex;flex-direction:column;font-size:12px;gap:2px', label);
    const i = el('input', 'min-height:44px;padding:4px 8px;border:1px solid var(--border);border-radius:6px'); i.type = type; l.append(i); bar.append(l); return i; };
  const from = mk('From', 'date'), to = mk('To', 'date'), q = mk('Patient (UHID or name)', 'search');
  from.value = todayIst(); to.value = plusDays(todayIst(), 30); q.maxLength = 60;
  const show = el('button', 'min-height:44px;padding:0 14px;border-radius:6px;font-family:inherit;cursor:pointer', 'Show the register');
  show.type = 'button'; show.className = 'btn secondary';
  bar.append(show);
  const out = el('div', 'margin-top:10px;overflow-x:auto');
  container.append(bar, out);
  async function load() {
    out.replaceChildren(el('div', 'font-size:12.5px;color:var(--text-muted)', 'Loading the register…'));
    const { data, error } = await supabase.rpc('procedure_register', { p_from: from.value || null, p_to: to.value || null, p_dept: null,
      p_search: q.value.trim() || null });
    out.replaceChildren();
    if (error) { out.append(el('div', 'font-size:12.5px;color:#8b1a1a', safeErrorMessage(error, 'The register could not be loaded.'))); return; }
    const rows = data?.rows || [];
    out.append(el('div', 'font-size:12px;color:var(--text-mid);margin-bottom:4px',
      `${data?.count ?? rows.length} sitting(s) in this range${(data?.count || 0) > rows.length ? ` — the first ${rows.length} shown; narrow the dates or search a patient` : ''}.`));
    if (!rows.length) return;
    const t = el('table', 'width:100%;border-collapse:collapse;font-size:12.5px');
    const head = el('tr');
    ['Date', 'Time', 'Patient', 'Department', 'Procedure', 'Sitting', 'Place', 'State', 'Money', '', ''].forEach(h =>
      head.append(el('th', 'text-align:left;padding:4px;border-bottom:1px solid var(--border);color:var(--text-mid);font-weight:600', h)));
    t.append(head);
    for (const r of rows) {
      const tr = el('tr');
      const notes = [];
      if (r.recorded) notes.push('recorded');
      if (r.sent && r.money === 'unpaid') notes.push('sent for billing');
      if (r.overdue_since) notes.push('overdue since ' + fmtD(r.overdue_since));
      if (r.reason && ['missed', 'skipped', 'cancelled'].includes(r.status)) notes.push(r.reason);
      [fmtD(r.date), r.time ? String(r.time).slice(0, 5) : '—', `${r.patient} (${r.uhid || ''})`, r.department || '—', r.procedure,
       `${r.sitting_no} of ${r.sittings}`, r.place || '—', STATUS[r.status] || r.status, MONEY[r.money] || r.money || '—', notes.join(' · ')]
        .forEach(v => tr.append(el('td', 'padding:4px;border-bottom:1px solid #f0ece2;vertical-align:top', v)));
      const pc = el('td', 'padding:4px;border-bottom:1px solid #f0ece2');
      const pb = el('button', 'min-height:44px;padding:0 10px;border-radius:6px;cursor:pointer;font-family:inherit', '🖨 Schedule');
      pb.type = 'button'; pb.className = 'btn secondary';
      pb.setAttribute('aria-label', `Print the schedule of ${r.procedure} for ${r.patient}`);
      pb.addEventListener('click', () => window.open(`printProcedureSchedule.html?order=${encodeURIComponent(r.order_id)}`, '_blank'));   // F6b
      pc.append(pb); tr.append(pc);
      t.append(tr);
    }
    out.append(t);
  }
  show.addEventListener('click', load);
  q.addEventListener('keydown', e => { if (e.key === 'Enter') load(); });
}
