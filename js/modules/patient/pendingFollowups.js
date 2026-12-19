// pendingFollowups.js -- Session 358 (TODO §265-D / §274): reception's "🔬 Reports & Registrations" tab.
//  (1) Visits waiting for reports: when the patient comes back, "Back with reports" (mark_returned_with_reports) tells the visit's
//      doctor -- no new visit, token or fee (owner Q6). The SERVER checks every step; this page only lists and asks.
//  (2) Casualty registrations to complete (patients.registration_incomplete, set by quick_register_emergency_patient): reception fills
//      the BLANK fields (complete_patient_registration). An unidentified patient's identity is entered only by MRD / the Super Admin
//      through Correct patient details (never here). Autofill off on every field (§285).
import { todayISTStr } from '../../utils/dateUtils.js';   // A2d 408 (§713 / item 45): the shared IST date helper
import { safeErrorMessage } from '../../utils/errors.js';
import { notify } from '../../components/notify.js';

const _fmtDay = iso => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
const _el = (tag, css, text) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
const _btnCss = 'min-height:44px;padding:0 14px;background:var(--green-deep);color:#fff;border:none;border-radius:6px;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer';

// section (owner, 31 Oct 2026 rehearsal): 'reports' = Reports → 🔬 Waiting for reports only; 'incomplete' = Patients →
// ⚠ Incomplete registrations only; undefined = both (the old tab)
export async function loadPendingFollowups({ supabase, tenantId, container, countEl, section }) {
  container.replaceChildren(_el('div', 'padding:14px;font-size:12px;color:var(--text-muted)', 'Loading…'));
  const [aw, inc] = await Promise.all([
    // 387-J1 rehearsal F10 (owner, 20 Nov 2026): the SERVER's list = exactly the visits that block a new registration (one rule):
    // 'waiting' (Back with reports) and 'reopened' (the doctor re-opened it today -- the patient goes to the doctor)
    supabase.rpc('list_registration_waits'),
    supabase.from('patients').select('id, name, uhid, phone, address, date_of_birth, blood_group, is_unidentified, created_at')
      .eq('tenant_id', tenantId).eq('registration_incomplete', true).order('created_at', { ascending: false }).limit(100),
  ]);
  const awRows = aw.error ? [] : (aw.data || []);
  const incRows = inc.error ? [] : (inc.data || []);
  const ctx = { supabase, tenantId, container, countEl, section };
  const n = section === 'reports' ? awRows.length : section === 'incomplete' ? incRows.length : awRows.length + incRows.length;
  if (countEl) countEl.textContent = n ? `(${n})` : '';
  const out = [];
  if (section !== 'incomplete') {

  out.push(_el('div', 'padding:10px 12px 4px;font-size:12.5px;font-weight:700;color:var(--blue,#1a4080)', `🔬 Waiting for reports (${awRows.length})`));
  if (aw.error) out.push(_el('div', 'padding:4px 12px;font-size:12px;color:var(--red,#a01a1a)', safeErrorMessage(aw.error, 'Could not load the visits waiting for reports.')));
  else if (!awRows.length) out.push(_el('div', 'padding:4px 12px 10px;font-size:12px;color:var(--text-muted)', 'No visit is waiting for reports.'));
  const today = todayISTStr();
  awRows.forEach(v => {
    const row = _el('div', 'padding:8px 12px;border-top:1px solid var(--border);font-size:12px;line-height:1.45');
    row.append(_el('div', 'font-weight:600', `${v.patient_name || '—'} · ${v.uhid || '—'}`));
    if (v.kind === 'reopened') {
      // the doctor has the visit open now: no button -- the patient goes to the doctor (the server refuses Back with reports here)
      const at = v.reopened_at ? new Date(v.reopened_at) : null;
      const when = at ? `${_fmtDay(v.reopened_at)}, ${at.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })}` : '—';
      row.append(_el('div', 'color:var(--green-deep);font-weight:600', `🩺 Open with Dr ${v.doctor_name || '—'} now (re-opened ${when})`));
      out.push(row);
      return;
    }
    row.append(_el('div', 'color:var(--text-mid)', `Dr ${v.doctor_name || '—'} · waiting since ${_fmtDay(v.awaiting_since)} · closed after 7 days if not back`));
    const backToday = v.returned_at && new Date(v.returned_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === today;
    if (backToday) row.append(_el('div', 'color:var(--green-deep);font-weight:600', '✓ Marked back today — the doctor has been told'));
    const b = _el('button', _btnCss + ';margin-top:6px', backToday ? 'Back again (tell the doctor)' : 'Back with reports');
    b.type = 'button';
    b.addEventListener('click', async () => {
      b.disabled = true;
      const { error } = await supabase.rpc('mark_returned_with_reports', { p_visit_id: v.visit_id });
      if (error) { notify(safeErrorMessage(error, 'The return could not be recorded.'), 'error'); b.disabled = false; return; }
      notify(`${v.patient_name || 'Patient'}: the doctor has been told the patient is back with the reports. No new visit or fee.`, 'success');
      loadPendingFollowups(ctx);
    });
    row.append(b);
    out.push(row);
  });
  }
  if (section === 'reports') { container.replaceChildren(...out); return; }

  out.push(_el('div', 'padding:14px 12px 4px;font-size:12.5px;font-weight:700;color:#7a3a00', `⚠ Registration incomplete (${incRows.length})`));
  // owner (31 Oct 2026): say plainly what reception may complete and what it may not
  out.push(_el('div', 'padding:0 12px 8px;font-size:12px;line-height:1.5;color:var(--text-mid)',
    'Patients registered in casualty. Reception completes the BLANK details: mobile, address, date of birth and blood group. ' +
    'A detail already recorded — and the real name and age of an unidentified patient — are changed only by Medical Records (MRD) or the Super Admin, through ✎ Correct patient details, with a reason.'));
  if (inc.error) out.push(_el('div', 'padding:4px 12px;font-size:12px;color:var(--red,#a01a1a)', safeErrorMessage(inc.error, 'Could not load the incomplete registrations.')));
  else if (!incRows.length) out.push(_el('div', 'padding:4px 12px 10px;font-size:12px;color:var(--text-muted)', 'Every casualty registration is complete.'));
  incRows.forEach(p => out.push(_incompleteRow(p, ctx)));
  container.replaceChildren(...out);
}

function _incompleteRow(p, ctx) {
  const row = _el('div', 'padding:8px 12px;border-top:1px solid var(--border);font-size:12px;line-height:1.45');
  row.append(_el('div', 'font-weight:600', `${p.name} · ${p.uhid || '—'}`));
  const tags = _el('div', 'color:var(--text-mid)', `Registered in casualty ${_fmtDay(p.created_at)}`);
  row.append(tags);
  if (p.is_unidentified) {
    row.append(_el('div', 'color:#a01a1a;font-weight:600',
      'Unidentified patient — the real name / age is entered by MRD or the Super Admin (Correct patient details), with a reason.'));
  }
  const form = _el('div', 'display:none;margin-top:6px;gap:6px');
  const field = (key, label, type, current) => {
    const wrap = _el('div', 'margin-bottom:6px');
    const id = `pr358-${key.slice(0, 2)}-${p.id.slice(0, 8)}`;
    const lab = _el('label', 'display:block;font-size:11.5px;font-weight:600', label);
    lab.htmlFor = id;
    const inp = document.createElement(type === 'select' ? 'select' : 'input');
    inp.id = id;
    inp.dataset.key = key;
    inp.setAttribute('autocomplete', `ax-pr358-${key.slice(0, 2)}`);   // §285: no browser autofill of another patient's details
    inp.style.cssText = 'width:100%;box-sizing:border-box;min-height:40px';
    if (type === 'select') {
      ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].forEach(v => { const o = document.createElement('option'); o.value = v; o.textContent = v || '— Select —'; inp.append(o); });
    } else { inp.type = type; }
    if (current) { inp.value = current; inp.disabled = true; lab.textContent = `${label} (recorded)`; }
    wrap.append(lab, inp);
    return wrap;
  };
  form.append(field('phone', 'Mobile', 'text', p.phone), field('address', 'Address', 'text', p.address),
              field('date_of_birth', 'Date of birth', 'date', p.date_of_birth), field('blood_group', 'Blood group', 'select', p.blood_group));
  const save = _el('button', _btnCss, 'Save — registration complete');
  save.type = 'button';
  save.addEventListener('click', async () => {
    const fields = {};
    form.querySelectorAll('[data-key]').forEach(i => { if (!i.disabled && i.value.trim()) fields[i.dataset.key] = i.value.trim(); });
    save.disabled = true;
    const { error } = await ctx.supabase.rpc('complete_patient_registration', { p_patient_id: p.id, p_fields: fields });
    if (error) { notify(safeErrorMessage(error, 'The registration could not be completed.'), 'error'); save.disabled = false; return; }
    notify(`${p.name}: registration completed.`, 'success');
    loadPendingFollowups(ctx);
  });
  form.append(save);
  const open = _el('button', _btnCss + ';margin-top:6px;background:#fff;color:var(--green-deep);border:1.5px solid var(--green-deep)', 'Complete registration (mobile, address, date of birth, blood group)');
  open.type = 'button';
  open.setAttribute('aria-expanded', 'false');
  open.addEventListener('click', () => {
    const show = form.style.display === 'none';
    form.style.display = show ? 'block' : 'none';
    open.setAttribute('aria-expanded', String(show));
  });
  row.append(open, form);
  return row;
}
