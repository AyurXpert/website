import { requireAuth, getCurrentProfile, getCurrentTenantId, getCurrentRole, getCurrentSecondaryRole } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { supabase } from '../core/db/supabaseClient.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { localDateStr, todayLocalStr, istDateTimeLocalStr, istInputToISO } from '../utils/dateUtils.js';
import { notify } from '../components/notify.js';
import { escapeHtml as _esc } from '../utils/validators.js';
import { printDocument, docHeader } from '../utils/printDocument.js';
import { identityLines, identityOrLive } from '../utils/signerIdentity.js';
import { mountProcedurePicker } from '../modules/billing/procedurePicker.js';   // Session 386b-2b M2 (§596): the fee list IS the procedure list

await requireAuth(['super_admin','dept_admin','doctor','nurse']);
initNavbar();
wireDelegatedEvents();

window._closeIfSelf = function(isSelf, fnName) {
  if (isSelf) { const fn = window[fnName]; if (typeof fn === 'function') fn(); }
};
window._stopProp = function(e) { e.stopPropagation(); };

const tenantId = getCurrentTenantId();
const profile  = getCurrentProfile();
const userId   = profile?.id;

let _viewDate    = todayLocalStr();
let _allCases    = [];
let _activeFilter= 'all';
let _activeId    = null;
let _foundPt     = null;
let _doctors     = [];
let _consentOk   = new Set();   // Session 406 (§820): case ids with a valid written surgical consent (display only -- the server decides)
let _consentCase = null;
let _overrideCase = null;

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  const { data } = await supabase.from('profiles')
    .select('id,full_name,role').eq('tenant_id',tenantId).eq('is_active',true)
    .in('role',['doctor','super_admin','dept_admin']).order('full_name');
  _doctors = data || [];
  const surgSel  = document.getElementById('n-surgeon');
  const anaesSel = document.getElementById('n-anaes-dr');
  const asstSel  = document.getElementById('n-asst-ids');
  _doctors.forEach(d => {
    const o1 = new Option(d.full_name, d.id);
    const o2 = new Option(d.full_name, d.id);
    surgSel.appendChild(o1);
    anaesSel.appendChild(o2);
    asstSel.appendChild(new Option(d.full_name, d.id));
  });
  // default surgeon to logged-in doctor
  if (profile?.role === 'doctor') surgSel.value = userId;
  // Session 406 (§820, owner Q4): the consent's witness is the OT nurse, chosen from staff (the server checks an active nurse)
  const { data: nurses } = await supabase.from('profiles')
    .select('id,full_name,role,secondary_role,designation').eq('tenant_id', tenantId).eq('is_active', true).eq('status', 'active')
    .or('role.eq.nurse,secondary_role.eq.nurse').order('full_name');
  ['ot-consent-witness', 'c-witness'].forEach(id => {
    const sel = document.getElementById(id);
    (nurses || []).filter(n => n.id !== userId && n.designation !== 'nursing_intern').forEach(n => sel.appendChild(new Option(n.full_name, n.id)));
  });
  // the MS / the Super Admin see the "Consent missing" list (the server answers only them)
  document.getElementById('btn-consent-missing').hidden = !_canSeeConsentList();
  renderDateNav();
  loadCases();
}

// ── Date nav ──────────────────────────────────────────────────────────────────
function renderDateNav() {
  const d = new Date(_viewDate + 'T00:00:00');
  document.getElementById('date-display').textContent =
    d.toLocaleDateString('en-IN',{weekday:'long',day:'2-digit',month:'long',year:'numeric'}); // ist-ok: local calendar date, same day everywhere
  document.getElementById('date-picker').value = _viewDate;
  const isToday = _viewDate === todayLocalStr();
  document.getElementById('today-chip').style.display = isToday ? '' : 'none';
}
window.shiftDate  = d => { const dt=new Date(_viewDate); dt.setDate(dt.getDate()+Number(d)); _viewDate=localDateStr(dt); renderDateNav(); loadCases(); };
window.onDatePick = () => { _viewDate=document.getElementById('date-picker').value; renderDateNav(); loadCases(); };
window.goToday    = () => { _viewDate=todayLocalStr(); renderDateNav(); loadCases(); };

// ── Load cases ────────────────────────────────────────────────────────────────
async function loadCases() {
  const { data, error } = await supabase
    .from('ot_cases')
    .select(`id,serial_no,procedure_name,case_type,procedure_category,pre_op_diagnosis,post_op_diagnosis,
             anaesthesia_type,ot_table,scheduled_date,scheduled_time,actual_start,actual_end,
             status,post_op_condition,created_at,surgeon_id,surgeon_identity,
             patients(id,name,phone,age,gender),
             profiles!surgeon_id(full_name)`)
    .eq('tenant_id', tenantId)
    .eq('scheduled_date', _viewDate)
    .order('scheduled_time', { ascending: true, nullsFirst: false });

  if (error) { _alert('error',safeErrorMessage(error, 'Failed to load OT cases.')); return; }
  _allCases = data || [];
  await _loadConsents();
  renderStats();
  renderTable();
}

// Session 406 (§820): which open cases already have a valid written surgical consent (same rule as the server's _ot_case_consent_ok)
async function _loadConsents() {
  _consentOk = new Set();
  const ids = _allCases.filter(c => c.status === 'scheduled' || c.status === 'in_progress').map(c => c.id);
  if (!ids.length) return;
  const { data, error } = await supabase.from('consent_records')
    .select('ot_case_id,valid_until').in('ot_case_id', ids).eq('consent_type', 'surgical').eq('consent_given', true)
    .not('witness_staff_id', 'is', null);
  if (error) return;   // shown as "Consent missing" -- the server still decides at Start / Complete
  const today = todayLocalStr();
  (data || []).forEach(r => { if (!r.valid_until || r.valid_until >= today) _consentOk.add(r.ot_case_id); });
}

function _canSeeConsentList() {
  return profile?.designation === 'medical_superintendent' || getCurrentRole() === 'super_admin';
}

async function loadStats() {
  const today = todayLocalStr();
  const m1 = new Date(); m1.setDate(1); const monthStart = localDateStr(m1);
  const [sc,ip,dn,mo,em] = await Promise.all([
    supabase.from('ot_cases').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId).eq('scheduled_date',today).eq('status','scheduled'),
    supabase.from('ot_cases').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId).eq('status','in_progress'),
    supabase.from('ot_cases').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId).eq('scheduled_date',today).eq('status','completed'),
    supabase.from('ot_cases').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId).gte('scheduled_date',monthStart).eq('status','completed'),
    supabase.from('ot_cases').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId).eq('scheduled_date',today).eq('case_type','emergency'),
  ]);
  document.getElementById('st-sched').textContent  = sc.count ?? '—';
  document.getElementById('st-inprog').textContent = ip.count ?? '—';
  document.getElementById('st-done').textContent   = dn.count ?? '—';
  document.getElementById('st-month').textContent  = mo.count ?? '—';
  document.getElementById('st-emerg').textContent  = em.count ?? '—';
}

// ── Filter + render ───────────────────────────────────────────────────────────
window.setFilter = (f, btn) => {
  _activeFilter = f;
  document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  renderTable();
};

function renderStats() { loadStats(); }

function renderTable() {
  const list = _activeFilter === 'all' ? _allCases : _allCases.filter(c=>c.status===_activeFilter);
  const wrap = document.getElementById('table-wrap');
  if (!list.length) {
    wrap.innerHTML = `<div class="empty-state"><div class="empty-icon">🔪</div>
      <div class="empty-title">No OT cases for this date</div>
      <div style="font-size:13px;color:var(--text-muted)">Use the button above to schedule a new case.</div></div>`;
    return;
  }
  const rows = list.map(c => {
    const time = c.scheduled_time ? c.scheduled_time.slice(0,5) : '—';
    const sCls = {scheduled:'s-scheduled',in_progress:'s-in_progress',completed:'s-completed',cancelled:'s-cancelled'}[c.status]||'';
    const sLbl = {scheduled:'Scheduled',in_progress:'In Progress',completed:'Completed',cancelled:'Cancelled'}[c.status]||c.status;
    const tCls = {elective:'ct-elective',emergency:'ct-emergency',semi_elective:'ct-semi_elective'}[c.case_type]||'';
    const tLbl = {elective:'Elective',emergency:'Emergency',semi_elective:'Semi-elective'}[c.case_type]||c.case_type;
    const dur  = c.actual_start && c.actual_end
      ? Math.round((new Date(c.actual_end)-new Date(c.actual_start))/60000)+' min' : '—';
    const noConsent = (c.status === 'scheduled' || c.status === 'in_progress') && !_consentOk.has(c.id);   // Session 406 (§820)
    return `<tr data-onclick="viewCase" data-onclick-a0="${c.id}">
      <td style="font-weight:600;min-width:40px">${c.serial_no||'—'}</td>
      <td>${time}</td>
      <td>
        <div style="font-weight:600">${_esc(c.procedure_name)}</div>
        <div style="font-size:11px;color:var(--text-muted)">${_esc(c.pre_op_diagnosis||'')}</div>
      </td>
      <td>${_esc(c.patients?.name||'—')}<div style="font-size:11px;color:var(--text-muted)">${_esc(c.patients?.phone||'')}</div></td>
      <td>${_esc(c.profiles?.full_name||'—')}</td>
      <td>${_esc(c.ot_table||'—')}</td>
      <td><span class="anaes-lbl">${_anaesLabel(c.anaesthesia_type)}</span></td>
      <td>${dur}</td>
      <td><span class="case-type-chip ${tCls}">${_esc(tLbl)}</span></td>
      <td><span class="status-chip ${sCls}">${_esc(sLbl)}</span>${noConsent ? `<div><span class="case-type-chip ct-emergency" style="margin-top:4px;display:inline-block">⚠ Consent missing</span></div>` : ''}</td>
      <td data-onclick="_stopProp" data-onclick-a0="@event" style="white-space:nowrap">
        ${noConsent ? `<button class="btn btn-secondary btn-sm" data-onclick="openConsent" data-onclick-a0="${c.id}">📝 Record consent</button>` : ''}
        ${c.status==='scheduled' && !noConsent ? `<button class="btn btn-secondary btn-sm" data-onclick="startCase" data-onclick-a0="${c.id}">▶ Start</button>` : ''}
        ${c.status==='scheduled' && noConsent && c.case_type==='emergency' && (c.surgeon_id===userId || profile?.designation==='medical_superintendent')
          ? `<button class="btn btn-sm" style="background:var(--red);color:#fff;margin-left:4px" data-onclick="openOverride" data-onclick-a0="${c.id}">⚠ Emergency start</button>` : ''}
        ${c.status==='in_progress' ? `<button class="btn btn-primary btn-sm" data-onclick="openIntra" data-onclick-a0="${c.id}">📝 Complete</button>` : ''}
        ${c.status==='scheduled'   ? `<button class="btn btn-sm" style="background:#f1f5f4;border:1px solid var(--border);margin-left:4px" data-onclick="cancelCase" data-onclick-a0="${c.id}">✕</button>` : ''}
      </td>
    </tr>`;
  }).join('');
  wrap.innerHTML = `<table class="ot-table">
    <thead><tr>
      <th>Sl#</th><th>Time</th><th>Procedure</th><th>Patient</th>
      <th>Surgeon</th><th>OT</th><th>Anaes.</th><th>Duration</th><th>Type</th><th>Status</th><th></th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

// ── New case ──────────────────────────────────────────────────────────────────
window.openNewCase = function() {
  _foundPt = null;
  document.getElementById('n-pt-search').value  = '';
  document.getElementById('n-pt-result').classList.remove('show');
  document.getElementById('n-proc').value        = '';
  document.getElementById('n-case-type').value   = 'elective';
  document.getElementById('n-category').value    = 'general';
  document.getElementById('n-ot-table').value    = 'OT-1';
  document.getElementById('n-date').value        = _viewDate;
  document.getElementById('n-time').value        = '08:00';
  document.getElementById('n-pre-diag').value    = '';
  document.getElementById('n-asst').value        = '';
  [...document.getElementById('n-asst-ids').options].forEach(o => { o.selected = false; });
  document.getElementById('n-anaes-type').value  = 'general';
  document.getElementById('n-notes').value       = '';
  // Session 386b-2a (§540) / 386b-2b M2 (§596): the procedure IS a fee of the Major OT groups (M2c: always from the list) -- charged to the IPD
  // bill when the case is completed; the server sets the name from the fee
  _picker = mountProcedurePicker({ supabase, tenantId, register: 'major_ot', select: document.getElementById('n-fee'),
    hide: [document.getElementById('n-proc-row')] });
  if (profile?.role==='doctor') document.getElementById('n-surgeon').value = userId;
  // R4-F3 (owner, 2 Dec 2026): consent and every pre-op safety checklist item open UNticked -- a person ticks each one
  ['chk-consent','chk-npo','chk-iv','chk-site','chk-blood','chk-allergy','chk-implant','chk-xray'].forEach(id=>document.getElementById(id).checked=false);
  document.getElementById('new-overlay').style.display = 'flex';
};
window.closeNew = () => { document.getElementById('new-overlay').style.display='none'; };

let _ptTimer = null;
window.searchPt = function() {
  clearTimeout(_ptTimer);
  _ptTimer = setTimeout(async () => {
    const q = document.getElementById('n-pt-search').value.trim();
    if (q.length < 3) { document.getElementById('n-pt-result').classList.remove('show'); return; }
    const isPhone = /^\d+$/.test(q);
    let qry = supabase.from('patients').select('id,name,phone,age,gender').eq('tenant_id',tenantId).limit(1);
    qry = isPhone ? qry.ilike('phone',`%${q}%`) : qry.ilike('name',`%${q}%`);
    const { data } = await qry;
    const pt = data?.[0];
    if (pt) {
      _foundPt = pt;
      document.getElementById('n-pt-name').textContent = pt.name;
      document.getElementById('n-pt-sub').textContent  = `${pt.phone||'—'} · ${pt.gender||''} ${pt.age?pt.age+'y':''}`;
      document.getElementById('n-pt-result').classList.add('show');
    } else { _foundPt=null; document.getElementById('n-pt-result').classList.remove('show'); }
  }, 350);
};

let _picker = null;   // Session 386b-2b M2
window.saveNewCase = async function() {
  if (!_foundPt) { alert('Please search and select a patient.'); return; }
  const pv = _picker ? _picker.value() : { error: 'The procedure list is not loaded — reload the page.' };
  if (pv.error) { alert(pv.error); return; }
  const proc = pv.name;
  const surgId = document.getElementById('n-surgeon').value;
  if (!surgId)  { alert('Please select the surgeon.'); return; }

  // Get next serial number for this tenant
  const { count } = await supabase.from('ot_cases').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId);
  const serial = (count || 0) + 1;

  const preop = {
    consent: document.getElementById('chk-consent').checked,
    blood_arranged: document.getElementById('chk-blood').checked,
    npo: document.getElementById('chk-npo').checked,
    iv_access: document.getElementById('chk-iv').checked,
    site_marked: document.getElementById('chk-site').checked,
    allergies_noted: document.getElementById('chk-allergy').checked,
    implant_ready: document.getElementById('chk-implant').checked,
    imaging_available: document.getElementById('chk-xray').checked,
  };

  const { data: saved, error } = await supabase.from('ot_cases').insert({
    tenant_id:       tenantId,
    patient_id:      _foundPt.id,
    serial_no:       serial,
    procedure_name:  proc,
    case_type:       document.getElementById('n-case-type').value,
    procedure_category: document.getElementById('n-category').value,
    pre_op_diagnosis: document.getElementById('n-pre-diag').value.trim() || null,
    surgeon_id:      surgId,
    assistant_surgeon: document.getElementById('n-asst').value.trim() || null,
    // Session 353A (D4): assistants from the staff list -- part of the surgeon team (who may edit the case)
    assistant_surgeon_ids: [...document.getElementById('n-asst-ids').selectedOptions].map(o => o.value).filter(v => v && v !== surgId),
    anaesthetist_id: document.getElementById('n-anaes-dr').value || null,
    anaesthesia_type: document.getElementById('n-anaes-type').value,
    ot_table:        document.getElementById('n-ot-table').value,
    scheduled_date:  document.getElementById('n-date').value,
    scheduled_time:  document.getElementById('n-time').value || null,
    preop_checklist: preop,
    notes:           document.getElementById('n-notes').value.trim() || null,
    fee_structure_id: pv.feeId,          // Session 386b-2a / 386b-2b M2: the procedure from the fee list
    procedure_detail: pv.detail,
    status:          'scheduled',
  }).select('id').single();
  if (error) { alert(safeErrorMessage(error, 'Could not save case.')); return; }
  if (!saved?.id) { alert('Not saved: the server did not confirm the record. Reload the page and check.'); return; }   // no false "saved" (353A)

  // NABH — Save surgical consent record. Session 406 (§820): linked to this case, the OT nurse as witness (the server checks both)
  const consentBy = document.getElementById('ot-consent-by').value.trim();
  let consentErr = null;
  if (consentBy) {
    ({ error: consentErr } = await supabase.from('consent_records').insert({
      ot_case_id:             saved.id,
      witness_staff_id:       document.getElementById('ot-consent-witness').value || null,
      tenant_id:              tenantId,
      patient_id:             _foundPt.id,
      consent_type:           document.getElementById('ot-consent-type').value,
      consent_given:          true,
      consent_by:             consentBy,
      relationship:           document.getElementById('ot-consent-rel').value,
      risks_explained:        document.getElementById('ot-consent-risks').checked,
      alternatives_explained: document.getElementById('ot-consent-alts').checked,
      questions_answered:     document.getElementById('ot-consent-questions').checked,
      procedure_details:      proc,
    }));
  }

  closeNew();
  // Session 385a (§497, owner Q4): a consent is recorded by a consultant or a PG scholar only -- never a silent failure
  if (consentErr) {
    _alert('error', `OT Case #${serial} scheduled, but the consent was NOT recorded: ${safeErrorMessage(consentErr, 'Could not save the consent.')} Use "📝 Record consent" on the case.`);
  } else if (!consentBy) {
    _alert('success', `OT Case #${serial} scheduled for ${_foundPt.name}. Record the patient's written consent before the case is started ("📝 Record consent").`);
  } else {
    _alert('success', `OT Case #${serial} scheduled for ${_foundPt.name}.`);
  }
  loadCases();
};

// ── Start case ────────────────────────────────────────────────────────────────
window.startCase = async function(id) {
  const now = new Date().toISOString();
  const { error } = await supabase.from('ot_cases').update({ status:'in_progress', actual_start:now }).eq('id',id);
  if (error) { alert(safeErrorMessage(error, 'Could not start case.')); return; }
  _alert('success','OT Case started.');
  loadCases();
};

// ── Session 406 (§820): record the consent for an existing case ──────────────────
window.openConsent = function(id) {
  const c = _allCases.find(x => x.id === id);
  if (!c) return;
  _consentCase = c;
  document.getElementById('consent-sub').textContent = `${c.procedure_name} · ${c.patients?.name || '—'}`;
  ['c-by'].forEach(i => { document.getElementById(i).value = ''; });
  document.getElementById('c-type').value = 'surgical';
  document.getElementById('c-rel').value = 'self';
  document.getElementById('c-witness').value = '';
  ['c-risks', 'c-alts', 'c-questions'].forEach(i => { document.getElementById(i).checked = false; });
  document.getElementById('consent-err').style.display = 'none';
  document.getElementById('consent-overlay').style.display = 'flex';
  document.getElementById('c-by').focus();
};
window.closeConsent = () => { document.getElementById('consent-overlay').style.display = 'none'; _consentCase = null; };
window.saveConsent = async function() {
  const c = _consentCase; if (!c) return;
  const err = document.getElementById('consent-err');
  const by = document.getElementById('c-by').value.trim();
  const wit = document.getElementById('c-witness').value;
  const show = m => { err.textContent = m; err.style.display = 'block'; };
  if (!by)  { show('Enter who gave the consent (the patient or the guardian).'); return; }
  if (!wit) { show('Choose the OT nurse who witnessed the consent.'); return; }
  const btn = document.getElementById('btn-consent-save'); btn.disabled = true;
  const { data, error } = await supabase.from('consent_records').insert({
    tenant_id: tenantId, patient_id: c.patients?.id, ot_case_id: c.id, witness_staff_id: wit,
    consent_type: document.getElementById('c-type').value, consent_given: true, consent_by: by,
    relationship: document.getElementById('c-rel').value,
    risks_explained: document.getElementById('c-risks').checked,
    alternatives_explained: document.getElementById('c-alts').checked,
    questions_answered: document.getElementById('c-questions').checked,
    procedure_details: c.procedure_name,
  }).select('id').single();
  btn.disabled = false;
  if (error) { show(safeErrorMessage(error, 'Could not save the consent.')); return; }
  if (!data?.id) { show('Not saved: the server did not confirm the record. Reload the page and check.'); return; }   // no false "saved" (353A)
  closeConsent();
  _alert('success', 'Consent recorded.');
  loadCases();
};

// ── Session 406 (§820, owner Q5): an emergency case started without consent ─────
window.openOverride = function(id) {
  const c = _allCases.find(x => x.id === id);
  if (!c) return;
  _overrideCase = c;
  document.getElementById('override-sub').textContent = `${c.procedure_name} · ${c.patients?.name || '—'}`;
  document.getElementById('o-reason').value = '';
  document.getElementById('override-err').style.display = 'none';
  document.getElementById('override-overlay').style.display = 'flex';
  document.getElementById('o-reason').focus();
};
window.closeOverride = () => { document.getElementById('override-overlay').style.display = 'none'; _overrideCase = null; };
window.saveOverride = async function() {
  const c = _overrideCase; if (!c) return;
  const err = document.getElementById('override-err');
  const reason = document.getElementById('o-reason').value.trim();
  if (reason.length < 5) { err.textContent = 'Write why the case must start now (at least 5 characters).'; err.style.display = 'block'; return; }
  const btn = document.getElementById('btn-override-save'); btn.disabled = true;
  const { data, error } = await supabase.rpc('ot_case_consent_override', { p_case: c.id, p_reason: reason });
  btn.disabled = false;
  if (error) { err.textContent = safeErrorMessage(error, 'Could not start the case.'); err.style.display = 'block'; return; }
  if (data?.status !== 'in_progress') { err.textContent = 'Not started: the server did not confirm. Reload the page and check.'; err.style.display = 'block'; return; }
  closeOverride();
  _alert('success', 'Case started without consent. Record the consent before completing it.');
  loadCases();
};

// ── Session 406 (§820): the MS's "Consent missing" list ─────────────────────────
window.openConsentMissing = async function() {
  const body = document.getElementById('missing-body');
  body.textContent = 'Loading…';
  document.getElementById('missing-overlay').style.display = 'flex';
  const { data, error } = await supabase.rpc('ot_consent_pending_list');
  if (error) { body.textContent = safeErrorMessage(error, 'Could not load the list.'); return; }
  const list = Array.isArray(data) ? data : [];
  if (!list.length) { body.textContent = 'None right now — every open case has its written consent.'; return; }
  const tbl = document.createElement('table'); tbl.className = 'ot-table';
  const hd = tbl.createTHead().insertRow();
  ['Sl#', 'Patient', 'Procedure', 'Date', 'Status', 'Surgeon', 'Started without consent'].forEach(h => { const th = document.createElement('th'); th.textContent = h; hd.appendChild(th); });
  const tb = tbl.createTBody();
  list.forEach(r => {
    const tr = tb.insertRow();
    const cells = [r.serial_no ?? '—', `${r.patient || '—'}${r.uhid ? ' · ' + r.uhid : ''}`, r.procedure || '—', r.scheduled_date || '—',
                   r.status === 'in_progress' ? 'In progress' : 'Scheduled', r.surgeon || '—',
                   r.override_at ? `${new Date(r.override_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}${r.overdue ? ' — OVERDUE (over 24 h)' : ''} — ${r.override_reason || ''}` : '—'];
    cells.forEach(v => { const td = tr.insertCell(); td.textContent = String(v); });
    if (r.overdue) tr.style.color = 'var(--red)';
  });
  body.textContent = ''; body.appendChild(tbl);
};
window.closeConsentMissing = () => { document.getElementById('missing-overlay').style.display = 'none'; };

// ── Cancel case ───────────────────────────────────────────────────────────────
window.cancelCase = async function(id) {
  if (!confirm('Cancel this OT case?')) return;
  const { error } = await supabase.from('ot_cases').update({ status:'cancelled' }).eq('id',id);
  if (error) { alert(safeErrorMessage(error, 'Could not cancel case.')); return; }
  _alert('success','Case cancelled.');
  loadCases();
};

// ── Intraoperative modal ──────────────────────────────────────────────────────
window.openIntra = function(id) {
  _activeId = id;
  const c = _allCases.find(x=>x.id===id);
  if (!c) return;
  document.getElementById('intra-title').textContent = c.procedure_name;
  document.getElementById('intra-sub').textContent   = `${c.patients?.name||'—'} · ${c.ot_table||''}`;
  // Session 353A (D3): a nurse records the nursing part only -- counts and post-op condition (the server enforces it)
  document.getElementById('intra-nurse-note').hidden = !_nurseOnly();
  document.getElementById('btn-intra-save').textContent = _nurseOnly() ? 'Save nursing record' : 'Save & Mark Completed';
  const now = new Date(); const later = new Date(now.getTime()+90*60000);
  const fmtDt = d => istDateTimeLocalStr(d);
  document.getElementById('i-start').value = c.actual_start ? istDateTimeLocalStr(new Date(c.actual_start)) : istDateTimeLocalStr(now);
  document.getElementById('i-end').value   = fmtDt(later);
  document.getElementById('i-post-diag').value = c.post_op_diagnosis || c.pre_op_diagnosis || '';
  document.getElementById('i-findings').value = '';
  document.getElementById('i-details').value  = '';
  document.getElementById('i-blood-loss').value = '';
  document.getElementById('i-duration').value   = '';
  document.getElementById('i-destination').value = 'ward';
  document.getElementById('i-complications').value = '';
  document.getElementById('i-post-instr').value = '';
  document.getElementById('i-swab').checked = false;   // R4-F3 (owner, 2 Dec 2026): the swab / instrument counts are confirmed by a person, never pre-ticked
  document.getElementById('i-inst').checked = false;
  document.getElementById('i-specimen').checked = false;
  document.getElementById('i-specimen-det').value = '';

  // Auto-calc duration when end changes
  document.getElementById('i-end').oninput = () => {
    const s = new Date(istInputToISO(document.getElementById('i-start').value));
    const e = new Date(istInputToISO(document.getElementById('i-end').value));
    if (s && e && e > s) document.getElementById('i-duration').value = Math.round((e-s)/60000);
  };
  document.getElementById('intra-overlay').style.display = 'flex';
};
window.closeIntra = () => { document.getElementById('intra-overlay').style.display='none'; };

// a nurse (primary role, no doctor / admin second role) saves the OT nursing columns only -- D3
function _nurseOnly() {
  return getCurrentRole() === 'nurse' && !['doctor', 'dept_admin', 'super_admin'].includes(getCurrentSecondaryRole());
}

window.saveIntra = async function() {
  if (!_activeId) return;
  if (_nurseOnly()) {
    const { error: nErr } = await supabase.from('ot_cases').update({
      swab_count_correct:       document.getElementById('i-swab').checked,
      instrument_count_correct: document.getElementById('i-inst').checked,
      post_op_condition:        document.getElementById('i-condition').value,
    }).eq('id', _activeId);
    if (nErr) { alert(safeErrorMessage(nErr, 'Could not save the nursing record.')); return; }
    closeIntra();
    _alert('success', 'Nursing record saved (counts and post-op condition).');
    loadCases();
    return;
  }
  const findings = document.getElementById('i-findings').value.trim();
  if (!findings) { alert('Please enter operative findings.'); return; }
  const start = document.getElementById('i-start').value;
  const end   = document.getElementById('i-end').value;
  const dur   = parseInt(document.getElementById('i-duration').value) || null;

  const { error } = await supabase.from('ot_cases').update({
    status:               'completed',
    actual_start:         start ? istInputToISO(start) : null,
    actual_end:           end   ? istInputToISO(end)   : null,
    duration_minutes:     dur,
    post_op_diagnosis:    document.getElementById('i-post-diag').value.trim() || null,
    operative_findings:   findings,
    procedure_details:    document.getElementById('i-details').value.trim() || null,
    blood_loss_ml:        parseInt(document.getElementById('i-blood-loss').value) || null,
    post_op_destination:  document.getElementById('i-destination').value,
    complications:        document.getElementById('i-complications').value.trim() || null,
    post_op_condition:    document.getElementById('i-condition').value,
    post_op_instructions: document.getElementById('i-post-instr').value.trim() || null,
    swab_count_correct:   document.getElementById('i-swab').checked,
    instrument_count_correct: document.getElementById('i-inst').checked,
    specimen_sent:        document.getElementById('i-specimen').checked,
    specimen_details:     document.getElementById('i-specimen-det').value.trim() || null,
  }).eq('id', _activeId);
  if (error) { alert(safeErrorMessage(error, 'Could not save intraoperative record.')); return; }
  closeIntra();
  _alert('success','Intraoperative record saved. Case marked as Completed.');
  loadCases();
};

// ── View case ─────────────────────────────────────────────────────────────────
window.viewCase = function(id) {
  const c = _allCases.find(x=>x.id===id);
  if (!c) return;
  _activeId = id;
  document.getElementById('view-title').textContent = `OT Record — #${c.serial_no||'—'} · ${c.procedure_name}`;
  document.getElementById('view-sub').textContent   = `${c.patients?.name||'—'} · ${_fmtDate(c.scheduled_date)}`;

  const anaes = _doctors.find(d=>d.id===c.anaesthetist_id)?.full_name || '—';
  const dur   = c.duration_minutes ? c.duration_minutes+' min' : (c.actual_start&&c.actual_end ? Math.round((new Date(c.actual_end)-new Date(c.actual_start))/60000)+' min' : '—');

  const sections = [
    { title:'Patient & Scheduling', rows:[
      ['Patient',         c.patients?.name||'—'],
      ['Phone',           c.patients?.phone||'—'],
      ['Scheduled Date',  _fmtDate(c.scheduled_date)],
      ['Scheduled Time',  c.scheduled_time||'—'],
      ['OT Table',        c.ot_table||'—'],
      ['Case Type',       {elective:'Elective',emergency:'Emergency',semi_elective:'Semi-Elective'}[c.case_type]||c.case_type],
    ]},
    { title:'Surgical Team', rows:[
      ['Surgeon',         c.profiles?.full_name||'—'],
      ['Anaesthetist',    anaes],
      ['Anaesthesia',     _anaesLabel(c.anaesthesia_type)],
    ]},
    { title:'Diagnosis & Procedure', rows:[
      ['Pre-op Diagnosis',  c.pre_op_diagnosis||'—'],
      ['Post-op Diagnosis', c.post_op_diagnosis||'—'],
      ['Operative Findings',c.operative_findings||'—'],
      ['Procedure Details', c.procedure_details||'—'],
    ]},
    { title:'Intraoperative', rows:[
      ['Actual Start',    c.actual_start ? new Date(c.actual_start).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'],
      ['Actual End',      c.actual_end   ? new Date(c.actual_end).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })   : '—'],
      ['Duration',        dur],
      ['Blood Loss',      c.blood_loss_ml!=null ? c.blood_loss_ml+' ml' : '—'],
      ['Swab Count',      c.swab_count_correct!==false ? '✅ Correct' : '❌ Discrepancy'],
      ['Instrument Count',c.instrument_count_correct!==false ? '✅ Correct' : '❌ Discrepancy'],
      ['Specimen Sent',   c.specimen_sent ? 'Yes — '+(c.specimen_details||'') : 'No'],
      ['Complications',   c.complications||'None'],
    ]},
    { title:'Post-operative', rows:[
      ['Condition',       c.post_op_condition||'—'],
      ['Destination',     c.post_op_destination||'—'],
      ['Instructions',    c.post_op_instructions||'—'],
    ]},
  ];

  document.getElementById('view-body').innerHTML = sections.map(s => `
    <div class="view-section">
      <div class="view-section-title">${s.title}</div>
      ${s.rows.map(([l,v])=>`<div class="view-row"><div class="view-label">${_esc(l)}</div><div class="view-value">${_esc(v||'—')}</div></div>`).join('')}
    </div>`).join('');
  document.getElementById('view-overlay').style.display = 'flex';
};
window.closeView = () => { document.getElementById('view-overlay').style.display='none'; };

window.printOtRecord = async function() {
  const c = _allCases.find(x=>x.id===_activeId); if(!c) return;
  // Session 338: the surgeon's verified identity -- frozen on the record once the case is completed (legacy: current)
  const surg = await identityOrLive(supabase, c.surgeon_identity, c.surgeon_id);
  const surgCred = [surg?.name ? `<div style="font-weight:600">${_esc(surg.name)}</div>` : '',
    ...identityLines(surg).map(l => `<div style="font-size:10px;color:#444">${_esc(l)}</div>`)].join('');
  const anaes = _doctors.find(d=>d.id===c.anaesthetist_id)?.full_name || '—';
  const dur   = c.duration_minutes ? c.duration_minutes+' min' : '—';
  document.getElementById('ot-print').innerHTML = `
    <div style="font-family:'DM Sans',sans-serif;max-width:700px;margin:0 auto">
      <div style="text-align:center;border-bottom:2px solid #1a4a2e;padding-bottom:10px;margin-bottom:14px">
        <div style="font-size:18px;font-weight:700;color:#1a4a2e">OPERATIVE RECORD</div>
        <div style="font-size:11px;color:#555;margin-top:3px">NCISM §18p · Major OT Register · AyurXpert HMS</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 20px;margin-bottom:14px">
        ${[['OT Serial No', c.serial_no||'—'],['Date',_fmtDate(c.scheduled_date)],
           ['Patient', c.patients?.name||'—'],['Phone', c.patients?.phone||'—'],
           ['Procedure', c.procedure_name],['Case Type', c.case_type],
           ['Surgeon', c.profiles?.full_name||'—'],['Anaesthetist', anaes],
           ['Anaesthesia', _anaesLabel(c.anaesthesia_type)],['OT Table', c.ot_table||'—'],
           ['Duration', dur],['Blood Loss', c.blood_loss_ml!=null?c.blood_loss_ml+' ml':'—'],
           ['Pre-op Diagnosis', c.pre_op_diagnosis||'—'],['Post-op Diagnosis', c.post_op_diagnosis||'—'],
          ].map(([l,v])=>`<div style="border-bottom:1px dotted #ccc;padding:4px 0;font-size:12px"><strong style="display:block;font-size:10px;color:#555;text-transform:uppercase">${l}</strong>${_esc(v)}</div>`).join('')}
      </div>
      ${['Operative Findings','Procedure Details','Complications','Post-operative Instructions'].map(k=>{
        const map={['Operative Findings']:c.operative_findings,['Procedure Details']:c.procedure_details,['Complications']:c.complications,['Post-operative Instructions']:c.post_op_instructions};
        return `<div style="margin-bottom:10px"><div style="font-size:10px;font-weight:700;color:#1a4a2e;text-transform:uppercase;margin-bottom:3px">${k}</div><div style="border:1px solid #ccc;border-radius:4px;padding:7px;font-size:12px;min-height:36px">${_esc(map[k]||'—')}</div></div>`;
      }).join('')}
      <div style="display:flex;justify-content:space-between;margin-top:30px">
        <div style="text-align:center;border-top:1px solid #333;padding-top:4px;width:180px;font-size:11px">Surgeon${surgCred}</div>
        <div style="text-align:center;border-top:1px solid #333;padding-top:4px;width:160px;font-size:11px">Anaesthetist</div>
        <div style="text-align:center;border-top:1px solid #333;padding-top:4px;width:160px;font-size:11px">Scrub Nurse</div>
      </div>
    </div>`;
  printDocument(document.getElementById('ot-print'), { title: `Operative Record — ${c.patients?.name || ''}` });
};

// ── OT Logbook ────────────────────────────────────────────────────────────────
window.openLogbook = function() {
  const now = new Date();
  document.getElementById('lb-month').value = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  document.getElementById('logbook-overlay').style.display = 'flex';
  loadLogbook();
};
window.closeLogbook = () => { document.getElementById('logbook-overlay').style.display='none'; };

window.loadLogbook = async function() {
  const month = document.getElementById('lb-month').value;
  if (!month) return;
  const [yr, mo] = month.split('-');
  const from = `${yr}-${mo}-01`;
  const to   = localDateStr(new Date(yr, mo, 0));
  const { data } = await supabase
    .from('ot_cases')
    .select(`serial_no,scheduled_date,scheduled_time,procedure_name,case_type,anaesthesia_type,
             duration_minutes,status,patients(name,age,gender),profiles!surgeon_id(full_name)`)
    .eq('tenant_id',tenantId)
    .gte('scheduled_date',from).lte('scheduled_date',to)
    .order('scheduled_date').order('serial_no');

  const rows = (data||[]).map(c => `<tr>
    <td>${c.serial_no||'—'}</td>
    <td>${_fmtDate(c.scheduled_date)}</td>
    <td>${c.scheduled_time?.slice(0,5)||'—'}</td>
    <td>${_esc(c.patients?.name||'—')}</td>
    <td>${_esc(c.patients?.age||'—')} / ${_esc((c.patients?.gender||'').charAt(0).toUpperCase())}</td>
    <td>${_esc(c.procedure_name)}</td>
    <td>${_anaesLabel(c.anaesthesia_type)}</td>
    <td>${_esc(c.profiles?.full_name||'—')}</td>
    <td>${_esc(c.duration_minutes?c.duration_minutes+' min':'—')}</td>
    <td>${_esc({scheduled:'Sched',in_progress:'In Prog',completed:'Done',cancelled:'Cancel'}[c.status]||c.status)}</td>
  </tr>`).join('');

  document.getElementById('logbook-body').innerHTML = rows
    ? `<div style="overflow-x:auto"><table class="logbook-table">
        <thead><tr><th>Sl#</th><th>Date</th><th>Time</th><th>Patient</th><th>Age/Sex</th>
          <th>Procedure</th><th>Anaes.</th><th>Surgeon</th><th>Duration</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
    : `<div class="empty-state"><div class="empty-icon">📖</div><div class="empty-title">No cases in this month</div></div>`;
};

// Logbook = letterhead (month) + the month's case table only, not the modal or page behind it.
window.printLogbook = function() {
  const m = document.getElementById('lb-month').value;
  const label = m ? new Date(m + '-01T00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : ''; // ist-ok: local calendar date, same day everywhere
  printDocument([docHeader('Major OT Logbook', `NCISM §18p${label ? ' · ' + label : ''}`), document.getElementById('logbook-body')],
    { title: `OT Logbook — ${label}`, size: 'A4-landscape' });
};

// ── Helpers ───────────────────────────────────────────────────────────────────
function _anaesLabel(t){return{general:'GA',spinal:'SA',epidural:'Epidural',regional:'Regional',local:'Local',none:'None'}[t]||t||'—';}
function _fmtDate(d){if(!d)return'—';return new Date(d+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});} // ist-ok: local calendar date, same day everywhere
function _alert(type,msg) { notify(msg, type); }   // Session 323: shared top-layer notify()

init();
