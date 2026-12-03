// adviseAdmissionPanel.js -- Session 396 T1b-2 (Q-F27 option b, owner 30 Nov 2026 evening). "🏥 Advise admission" during an open OPD /
// day-care course, on the course's OWN consultation visit: no new OPD visit, no fee. The SERVER decides (create_admission_advice +
// _t1b2_course_visit_ok): only the course's ordering doctor or a doctor of its department, and only while the course is open. The counter
// then takes it like any admission advice (deposit / waiver, the bed); an open course and its free deposit move to the admission.
// The estimate is left to the counter (optional on the server). DOM nodes + textContent only; refusals word for word.
import { safeErrorMessage } from '../../utils/errors.js';

const ROOMS = [['', '— Room type —'], ['general', 'General Ward'], ['semi_private', 'Semi-Private'], ['private', 'Private'], ['icu', 'ICU / HDU']];
function mk(tag, style, text) { const n = document.createElement(tag); if (style) n.style.cssText = style; if (text != null) n.textContent = text; return n; }
const CTL = 'min-height:44px;padding:4px 8px;border:1px solid var(--border);border-radius:6px;font-family:inherit';

/** openAdviseAdmission(host, { supabase, tenantId, patientId, patientName, visitId, defaultDeptId, onDone }) -- renders the panel into host */
export async function openAdviseAdmission(host, { supabase, tenantId, patientId, patientName, visitId, defaultDeptId, onDone }) {
  host.replaceChildren();
  const box = mk('div', 'border:1px solid var(--border);border-radius:8px;padding:8px 10px;background:var(--cream);display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end');
  box.append(mk('div', 'font-weight:600;font-size:13px;width:100%', `🏥 Advise admission — ${patientName || 'patient'} (on this course's visit, no new OPD visit)`));
  const dept = mk('select', CTL); dept.setAttribute('aria-label', 'Department for the admission');
  dept.append(Object.assign(mk('option', null, '— Department —'), { value: '' }));
  const { data: depts } = await supabase.from('departments').select('id, name').eq('tenant_id', tenantId).order('name');
  (depts || []).forEach(d => { const o = mk('option', null, d.name); o.value = d.id; dept.append(o); });
  if (defaultDeptId) dept.value = defaultDeptId;
  const ind = mk('input', CTL + ';min-width:240px'); ind.type = 'text'; ind.maxLength = 2000; ind.placeholder = 'Clinical indication for admission';
  ind.setAttribute('aria-label', 'Clinical indication for admission');
  const days = mk('input', CTL + ';width:110px'); days.type = 'number'; days.min = '1'; days.max = '365'; days.placeholder = 'days';
  days.setAttribute('aria-label', 'Expected duration (days)');
  const room = mk('select', CTL); room.setAttribute('aria-label', 'Room type preference');
  ROOMS.forEach(([v, t]) => { const o = mk('option', null, t); o.value = v; room.append(o); });
  const payer = mk('select', CTL); payer.setAttribute('aria-label', 'Expected payer');
  [['self_pay', 'Self-pay'], ['insurance', 'Insurance']].forEach(([v, t]) => { const o = mk('option', null, t); o.value = v; payer.append(o); });
  const msg = mk('div', 'font-size:12.5px;width:100%'); msg.setAttribute('role', 'status');
  const go = mk('button', 'min-height:44px;padding:0 14px;border-radius:6px;cursor:pointer;font-family:inherit', 'Send the admission advice');
  go.type = 'button'; go.className = 'btn';
  const close = mk('button', 'min-height:44px;padding:0 14px;border-radius:6px;cursor:pointer;font-family:inherit', 'Close');
  close.type = 'button'; close.className = 'btn secondary';
  close.addEventListener('click', () => host.replaceChildren());
  go.addEventListener('click', async () => {
    if (!dept.value) { msg.textContent = 'Select the department for the admission.'; return; }
    go.disabled = true;
    const { error } = await supabase.rpc('create_admission_advice', { p_patient_id: patientId, p_visit_id: visitId, p_department_id: dept.value,
      p_advice: { clinical_indication: ind.value.trim(), expected_duration_days: days.value ? Number(days.value) : null, room_type_preference: room.value,
                  payer_type: payer.value }, p_items: [] });
    go.disabled = false;
    if (error) { msg.textContent = safeErrorMessage(error, 'The admission advice was not sent.'); msg.style.color = '#8b1a1a'; return; }
    msg.style.color = 'var(--green-deep)';
    msg.textContent = 'Admission advice sent — reception / the counter takes it (deposit, bed). The open course moves to the admission when the patient is admitted.';
    go.hidden = true;
    onDone?.();
  });
  box.append(dept, ind, days, room, payer, go, close, msg);
  host.append(box);
}
