import { orIlike } from '../utils/validators.js';   // A2d 408 (§873): typed search text never changes a PostgREST filter
import { requireAuth, getCurrentProfile, getCurrentTenantId } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { supabase } from '../core/db/supabaseClient.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { localDateStr, istMonthStr, istDayStartUTC, istHourMinute } from '../utils/dateUtils.js';
import { notify } from '../components/notify.js';
import { mountProcedurePicker } from '../modules/billing/procedurePicker.js';   // Session 386b-2b M2 (§596): the fee list IS the procedure list
import { mountTodaysSittings } from '../modules/scheduler/todaysSittings.js';   // Session 391 T1a-2
let _picker = null;   // Session 386b-2b M2: set at boot (declared here: no use before its declaration)
let _sitting = null;  // Session 391 T1a-2: the started sitting this form records (the server sets patient, fee, date and doctor from it)
let _sittings = null; // ... and the Today's sittings list

// Session 399a (owner, 4 Dec 2026): no therapist -- a therapist is never an Anushastra assistant since 391 F5 (24 Nov 2026); the server's
// read rule for the register (staff posted in the department) follows in the pre-pilot security pass (R4-F2)
await requireAuth(['super_admin','dept_admin','doctor','nurse','receptionist']);
initNavbar();
wireDelegatedEvents();

const profile  = getCurrentProfile();
const tenantId = getCurrentTenantId();
const now      = new Date();
const todayStr = localDateStr(now);

// Init defaults
document.getElementById('f-date').value = todayStr;
document.getElementById('f-time').value = istHourMinute(now).hhmm;
document.getElementById('reg-from').value = localDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
document.getElementById('reg-to').value   = todayStr;

// Date change triggers register reload
['reg-from','reg-to'].forEach(id => document.getElementById(id).addEventListener('change', () => loadRegister()));

// ─── State ────────────────────────────────────────────────
let _curProc   = 'agnikarma';
let _patientId = null;
let _patientName = '';
let _regData   = [];

// ─── Procedure type selector ──────────────────────────────
window.selectProc = function(btn) {
  document.querySelectorAll('.proc-tab').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  _curProc = btn.dataset.proc;
  document.querySelectorAll('.proc-panel').forEach(p => p.classList.remove('show'));
  document.getElementById('panel-' + _curProc)?.classList.add('show');
  // Update form title
  // Session 386b-2b M2c (H7): the icon of the procedure tab + "New … Session"
  const labels = { agnikarma:'🔥 Agnikarma', raktamokshana:'🩸 Raktamokshana', ksharakarma:'⚗ Ksharakarma', pain_management:'💊 Pain Management' };
  const [icon, ...name] = labels[_curProc].split(' ');
  document.getElementById('form-title').textContent = `${icon} New ${name.join(' ')} Session`;
  if (_patientId) loadPastSessions();
  // R7-F2 (owner rehearsal 2 Dec 2026; reproduced in Session 399a): on the Session Register the tabs changed only the hidden form, so a click
  // "did nothing" -- the register now follows the chosen tab (its Type box can still be set back to all types)
  if (document.getElementById('view-register').style.display !== 'none') { _syncRegType(); loadRegister(); }
};
function _syncRegType() {
  const sel = document.getElementById('reg-type');
  if (sel && [...sel.options].some(o => o.value === _curProc)) sel.value = _curProc;
}

// ─── View toggle ──────────────────────────────────────────
window.switchView = function(view, btn) {
  document.querySelectorAll('.vt-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('view-new').style.display = view === 'new' ? '' : 'none';
  document.getElementById('view-register').style.display = view === 'register' ? '' : 'none';
  if (view === 'register') loadRegister();
};

window._refreshStatsAndRegister = function() { loadStats(); loadRegister(); };

// ─── Stats ────────────────────────────────────────────────
window.loadStats = async function() {
  const monthStart = istDayStartUTC(istMonthStr(now) + '-01');   // IST month start (TODO §59)
  const [totRes, monRes] = await Promise.all([
    supabase.from('anushastra_sessions').select('id,procedure_type').eq('tenant_id',tenantId),
    supabase.from('anushastra_sessions').select('id,procedure_type').eq('tenant_id',tenantId).gte('created_at',monthStart),
  ]);
  if (totRes.error) {
    if (totRes.error.code === '42P01') {
      ['s-total','s-month','s-agni','s-rakta','s-kshara'].forEach(id => document.getElementById(id).textContent = 'SQL?');
    }
    return;
  }
  const all  = totRes.data || [];
  const mon  = monRes.data || [];
  document.getElementById('s-total').textContent = all.length;
  document.getElementById('s-month').textContent = mon.length;
  document.getElementById('s-agni').textContent  = all.filter(s=>s.procedure_type==='agnikarma').length;
  document.getElementById('s-rakta').textContent = all.filter(s=>s.procedure_type==='raktamokshana').length;
  document.getElementById('s-kshara').textContent= all.filter(s=>s.procedure_type==='ksharakarma').length;
};

// ─── Patient search ───────────────────────────────────────
window.searchPatient = async function() {
  const q = document.getElementById('pt-search').value.trim();
  const res = document.getElementById('pt-results');
  const f = orIlike(['phone', 'name'], q);
  if (!f) { res.style.display='none'; return; }
  const { data } = await supabase.from('patients').select('id,name,phone').eq('tenant_id',tenantId)
    .or(f).limit(8);
  if (!data?.length) { res.style.display='none'; return; }
  res.style.display = 'block';   // §594 (386b-2a): '' fell back to the stylesheet's .search-results{display:none} -- the list never showed
  res.innerHTML = data.map(p=>`<div class="pt-item" data-onclick="selectPatient" data-onclick-a0="${p.id}" data-onclick-a1="${_esc(p.name)}" data-onclick-a2="${_esc(p.phone||'')}">
    <div><div class="pt-name">${_esc(p.name)}</div><div class="pt-meta">${_esc(p.phone||'—')}</div></div>
    <span style="font-size:11px;color:var(--green-mid)">Select →</span>
  </div>`).join('');
};

window.selectPatient = function(id, name, phone) {
  _patientId = id; _patientName = name;
  document.getElementById('pt-search').value = name + (phone ? ' · ' + phone : '');
  document.getElementById('pt-results').style.display = 'none';
  const bar = document.getElementById('patient-bar');
  document.getElementById('pb-name').textContent = name;
  document.getElementById('pb-meta').textContent = phone || 'No phone on record';
  bar.classList.add('show');
  document.getElementById('session-form-card').style.display = '';
  document.getElementById('past-sessions-card').style.display = '';
  document.getElementById('past-title').textContent = 'Past ' + _procLabel(_curProc) + ' Sessions — ' + name;
  loadPastSessions();
};

window.clearPatient = function() {
  _patientId = null; _patientName = '';
  if (typeof _endSitting === 'function') _endSitting();   // Session 391 T1a-2
  document.getElementById('pt-search').value = '';
  document.getElementById('pt-results').style.display = 'none';
  document.getElementById('patient-bar').classList.remove('show');
  document.getElementById('session-form-card').style.display = 'none';
  document.getElementById('past-sessions-card').style.display = 'none';
  resetForm();
};

// ─── Raktamokshana subtype switch ─────────────────────────
window.updateRaktaSubtype = function(v) {
  document.getElementById('rm-jalouka-fields').style.display = v==='jalaukavacharana' ? '' : 'none';
  document.getElementById('rm-sira-fields').style.display    = v==='siravyadha'       ? '' : 'none';
};

// ─── Save session ─────────────────────────────────────────
window.saveSession = async function() {
  if (!_patientId) { showAlert('Select a patient first','error'); return; }
  // Session 391 T1a-2 (D6): a session is recorded from its started sitting -- the fee comes from the doctor's order
  if (!_sitting) { showAlert("Start the patient's sitting first (Today's sittings → ▶ Start). Without an order only the department head records it, with a reason.", 'error'); return; }
  const pv = { feeId: _sitting.fee_id, name: _sitting.procedure, detail: (_picker && _picker.value().detail) || null };
  const btn = document.getElementById('save-btn');
  btn.disabled = true;

  const payload = {
    tenant_id:   tenantId,
    patient_id:  _patientId,
    doctor_id:   document.getElementById('f-doctor').value || null,
    therapist_id:document.getElementById('f-therapist').value || null,
    procedure_type: _curProc,
    session_date: document.getElementById('f-date').value,
    session_time: document.getElementById('f-time').value || null,
    // Session 386b-2a (D5, owner 12 Nov 2026): created as scheduled; the conducting doctor / HOD / the named therapist marks it
    // completed later (✓ on the row). completed_at is set then, not here.
    status:       'scheduled',
    fee_structure_id: pv.feeId,   // Session 386b-2a / 386b-2b M2: the procedure from the fee list -- charged to the IPD bill when completed
    procedure_name:   pv.name,    // (the server sets it from the fee)
    procedure_detail: pv.detail,
    affected_site:document.getElementById('f-site').value.trim() || null,
    side:         document.getElementById('f-side').value || null,
    duration_minutes: parseInt(document.getElementById('f-duration').value) || null,
    pre_findings: document.getElementById('f-pre').value.trim() || null,
    post_observations: document.getElementById('f-post').value.trim() || null,
    adverse_events: document.getElementById('f-adverse').value.trim() || null,
    medicines_used: document.getElementById('f-meds').value.trim() || null,
    consent_obtained: document.getElementById('consent-check').checked,
    consent_notes: document.getElementById('f-consent-notes').value.trim() || null,
    remarks:      document.getElementById('f-remarks').value.trim() || null,
    created_by:   profile.id,
    procedure_sitting_id: _sitting.sitting_id,   // Session 391 T1a-2
  };

  // Procedure-specific fields
  if (_curProc === 'agnikarma') {
    payload.shalaka_type    = document.getElementById('ag-shalaka-type').value || null;
    payload.shalaka_material= document.getElementById('ag-material').value || null;
    payload.applications_count = parseInt(document.getElementById('ag-count').value) || null;
    payload.procedure_subtype = document.getElementById('ag-indication').value || null;
  } else if (_curProc === 'raktamokshana') {
    const sub = document.getElementById('rm-subtype').value;
    payload.procedure_subtype = sub;
    payload.rm_indication = document.getElementById('rm-indication').value || null;
    if (sub === 'jalaukavacharana') {
      payload.leech_count   = parseInt(document.getElementById('rm-leech-count').value) || null;
      payload.leech_site    = document.getElementById('rm-leech-site').value.trim() || null;
      payload.leech_time_min= parseInt(document.getElementById('rm-leech-time').value) || null;
    } else if (sub === 'siravyadha') {
      payload.sira_site       = document.getElementById('rm-sira-site').value.trim() || null;
      payload.blood_volume_ml = parseFloat(document.getElementById('rm-sira-vol').value) || null;
    }
  } else if (_curProc === 'ksharakarma') {
    payload.kshara_type    = document.getElementById('kk-type').value || null;
    payload.kshara_drug    = document.getElementById('kk-drug').value || null;
    payload.kshara_method  = document.getElementById('kk-method').value || null;
    payload.procedure_subtype = document.getElementById('kk-indication').value || null;
  } else if (_curProc === 'pain_management') {
    payload.block_type   = document.getElementById('pm-type').value || null;
    payload.drug_used    = document.getElementById('pm-drug').value.trim() || null;
    payload.drug_dose    = document.getElementById('pm-dose').value.trim() || null;
    payload.pain_score_pre  = parseInt(document.getElementById('pm-pain-pre').value) || null;
    payload.pain_score_post = parseInt(document.getElementById('pm-pain-post').value) || null;
  }

  const { data: saved, error } = await supabase.from('anushastra_sessions').insert(payload).select('id').single();
  btn.disabled = false;
  if (error) {
    if (error.code === '42P01') {
      showAlert('Run anushastra_sessions SQL in Supabase SQL Editor first', 'error');
    } else {
      showAlert(safeErrorMessage(error, 'Something went wrong. Please try again.'), 'error');
    }
    return;
  }
  if (!saved?.id) { showAlert('Not saved: the server did not confirm the record. Reload the page and check.', 'error'); return; }   // no false "saved" (353A)
  showAlert('Session saved successfully ✓', 'success');   // Session 386b-2b M2c: always a procedure from the list
  _endSitting();
  _sittings?.reload();
  resetForm();
  loadPastSessions();
  loadStats();
};

window.resetForm = function() {
  document.getElementById('f-date').value = todayStr;
  document.getElementById('f-time').value = istHourMinute().hhmm;
  if (_picker) _picker.reset();   // Session 386b-2b M2
  { const d = document.getElementById('f-doctor'); if (d && [...d.options].some(o => o.value === profile?.id)) d.value = profile.id; }   // 386b-2b M2b (F16)
  ['f-site','f-pre','f-post','f-adverse','f-meds','f-consent-notes','f-remarks',
   'f-duration','ag-count','rm-leech-count','rm-leech-site','rm-leech-time',
   'rm-leech-paste','rm-sira-site','rm-sira-vol','kk-neutralise','kk-duration',
   'pm-drug','pm-dose','pm-pain-pre','pm-pain-post'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  document.getElementById('consent-check').checked = false;   // R4-F3 (owner, 2 Dec 2026): consent is never pre-ticked -- a person ticks it
};

// ─── Past sessions for patient ────────────────────────────
window.loadPastSessions = async function() {
  if (!_patientId) return;
  const body = document.getElementById('past-body');
  body.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div>';

  const { data, error } = await supabase.from('anushastra_sessions')
    .select('*,profiles!doctor_id(full_name)')
    .eq('tenant_id',tenantId).eq('patient_id',_patientId).eq('procedure_type',_curProc)
    .order('session_date',{ascending:false}).order('created_at',{ascending:false}).limit(20);

  if (error) {
    if (error.code === '42P01') {
      body.innerHTML = '<div class="empty"><div class="empty-ico">🔧</div><div class="empty-ttl">SQL not yet run</div><div class="empty-bod">Run anushastra_sessions SQL in Supabase</div></div>';
    } else {
      body.innerHTML = `<div class="empty"><div class="empty-ico">❌</div><div class="empty-ttl">${_esc(safeErrorMessage(error, 'Could not load sessions.'))}</div></div>`;
    }
    return;
  }

  document.getElementById('past-title').textContent =
    `Past ${_procLabel(_curProc)} Sessions — ${_esc(_patientName)} (${(data||[]).length})`;

  if (!data?.length) {
    body.innerHTML = `<div class="empty"><div class="empty-ico">🌿</div><div class="empty-ttl">No ${_procLabel(_curProc)} sessions yet for this patient</div></div>`;
    return;
  }

  body.innerHTML = `<div class="tw"><table>
    <thead><tr><th>Date</th><th>Site</th><th>Details</th><th>Doctor</th><th>Status</th><th>Adverse</th></tr></thead>
    <tbody>
    ${data.map(s=>`<tr>
      <td style="font-weight:600;white-space:nowrap">${s.session_date}<br><span style="font-size:11px;color:var(--text-muted)">${s.session_time||''}</span></td>
      <td>${_esc(s.affected_site||'—')} <span style="font-size:11px;color:var(--text-muted)">${s.side||''}</span></td>
      <td style="font-size:12px">${_procDetail(s)}</td>
      <td style="font-size:12px">${s.profiles?.full_name ? 'Dr. '+_esc(s.profiles.full_name) : '—'}</td>
      <td><span class="chip chip-${s.status}">${s.status}</span></td>
      <td style="font-size:12px;color:${s.adverse_events&&s.adverse_events.toLowerCase()!=='none'?'var(--red)':'var(--text-muted)'}">${_esc(s.adverse_events||'None')}</td>
    </tr>`).join('')}
    </tbody>
  </table></div>`;
};

// ─── Session Register ─────────────────────────────────────
window.loadRegister = async function() {
  const from   = document.getElementById('reg-from').value;
  const to     = document.getElementById('reg-to').value;
  const type   = document.getElementById('reg-type').value;
  const status = document.getElementById('reg-status').value;
  const tbody  = document.getElementById('reg-tbody');
  tbody.innerHTML = '<tr><td colspan="9"><div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div></td></tr>';

  let q = supabase.from('anushastra_sessions')
    .select('*,patients(name,phone),profiles!doctor_id(full_name)')
    .eq('tenant_id',tenantId)
    .order('session_date',{ascending:false}).order('created_at',{ascending:false});
  if (from) q = q.gte('session_date',from);
  if (to)   q = q.lte('session_date',to);
  if (type)   q = q.eq('procedure_type',type);
  if (status) q = q.eq('status',status);

  const { data, error } = await q;
  if (error) {
    if (error.code === '42P01') {
      tbody.innerHTML = '<tr><td colspan="9"><div class="empty"><div class="empty-ico">🔧</div><div class="empty-ttl">SQL not yet run</div><div class="empty-bod">Run the anushastra_sessions SQL in Supabase SQL Editor</div></div></td></tr>';
    } else {
      tbody.innerHTML = `<tr><td colspan="9"><div class="empty"><div class="empty-ico">❌</div><div class="empty-ttl">${_esc(safeErrorMessage(error, 'Could not load register.'))}</div></div></td></tr>`;
    }
    return;
  }
  _regData = data || [];
  if (!_regData.length) {
    tbody.innerHTML = '<tr><td colspan="9"><div class="empty"><div class="empty-ico">🌿</div><div class="empty-ttl">No sessions found in this period</div></div></td></tr>';
    return;
  }
  tbody.innerHTML = _regData.map(s=>`<tr>
    <td style="white-space:nowrap"><strong>${s.session_date}</strong><br><span style="font-size:11px;color:var(--text-muted)">${s.session_time||''}</span></td>
    <td>
      <div style="font-weight:500">${_esc(s.patients?.name||'Unknown')}</div>
      <div style="font-size:11px;color:var(--text-muted)">${_esc(s.patients?.phone||'')}</div>
    </td>
    <td>
      <span class="ptype ptype-${s.procedure_type}">${_procLabel(s.procedure_type)}</span>
      ${s.procedure_subtype ? `<div style="font-size:11px;color:var(--text-muted);margin-top:3px">${_esc(s.procedure_subtype)}</div>` : ''}
      ${s.procedure_name ? `<div style="font-weight:600;margin-top:3px">${_esc(s.procedure_name)}</div>` : ''}
      ${s.procedure_name && !s.fee_structure_id ? '<div style="font-size:11px;color:#8a5a00;margin-top:2px">(no fee chosen)</div>' : ''}
    </td>
    <td style="font-size:12px">${_esc(s.affected_site||'—')}<br><span style="color:var(--text-muted)">${s.side||''}</span></td>
    <td style="font-size:12px">${s.profiles?.full_name ? 'Dr. '+_esc(s.profiles.full_name) : '—'}</td>
    <td style="font-size:12px">${s.duration_minutes ? s.duration_minutes+' min' : '—'}</td>
    <td style="text-align:center">${s.consent_obtained ? '<span class="consent-ok">✓</span>' : '<span class="consent-no">✗</span>'}</td>
    <td><span class="chip chip-${s.status}">${s.status}</span></td>
    <td>
      ${s.status === 'scheduled' || s.status === 'in_progress'
        ? `<button class="btn btn-complete btn-sm" data-onclick="markComplete" data-onclick-a0="${s.id}">✓ Complete</button>`
        : '<span style="font-size:11px;color:var(--text-muted)">Done</span>'}
    </td>
  </tr>`).join('');
};

window.markComplete = async function(id) {
  const { error } = await supabase.from('anushastra_sessions')
    .update({ status:'completed', completed_at: new Date().toISOString() })
    .eq('id',id).eq('tenant_id',tenantId);
  if (error) { _toast(safeErrorMessage(error, 'Could not update status.'),true); return; }
  _toast('Marked as completed ✓');
  loadRegister();
  loadStats();
};

window.exportRegister = function() {
  if (!_regData.length) { _toast('No data to export', 'info'); return; }
  const rows = [
    ['Date','Time','Patient','Phone','Procedure Type','Subtype','Site','Side','Duration (min)','Doctor','Status','Consent','Pre-findings','Post-observations','Adverse Events','Medicines Used','Remarks'],
    ..._regData.map(s=>[
      s.session_date, s.session_time||'', s.patients?.name||'', s.patients?.phone||'',
      s.procedure_type||'', s.procedure_subtype||'', s.affected_site||'', s.side||'',
      s.duration_minutes||'', s.profiles?.full_name||'', s.status||'',
      s.consent_obtained?'Yes':'No', s.pre_findings||'', s.post_observations||'',
      s.adverse_events||'', s.medicines_used||'', s.remarks||''
    ])
  ];
  const csv = rows.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
  const a = document.createElement('a'); a.href='data:text/csv;charset=utf-8,'+encodeURIComponent(csv);
  a.download = 'Anushastra_Karma_Register.csv'; a.click();
};

// ─── Load doctors & therapists ────────────────────────────
async function loadStaff() {
  // Session 386b-2b M2b (F16, owner 14 Nov 2026): the conducting doctor = a Shalya doctor (the server's Shalya family: department code
  // SHAL / SHALYA_TANTRA); the signed-in Shalya doctor is chosen by default (the creator may complete the session, the server allows it)
  const [{ data }, { data: depts }] = await Promise.all([
    supabase.from('profiles').select('id,full_name,role,secondary_role,department_id')
      .eq('tenant_id',tenantId).eq('is_active',true)
      .in('role',['doctor','therapist','super_admin','dept_admin']).order('full_name'),
    supabase.from('departments').select('id').eq('tenant_id',tenantId).in('ncism_code',['SHAL','SHALYA_TANTRA'])]);
  const shalya = new Set((depts||[]).map(d => d.id));
  const doctors   = (data||[]).filter(p=>(p.role==='doctor' || p.secondary_role==='doctor') && shalya.has(p.department_id));
  const dSel = document.getElementById('f-doctor');
  dSel.replaceChildren(new Option('— Select Doctor —', ''), ...doctors.map(d => new Option(`Dr. ${d.full_name || ''}`, d.id)));   // DOM nodes (text, not HTML)
  if (doctors.some(d => d.id === profile?.id)) dSel.value = profile.id;
  // Session 391 T1a-2 F5 (owner, 24 Nov 2026): "Assistant (optional)" -- the server's list (nurses, OT / Anushastra technicians, OT attendants,
  // the Shalya doctors / PG scholars / interns); never a therapist or pharmacist. The server checks the same rule on every save.
  const { data: asst, error: aErr } = await supabase.rpc('procedure_assistant_choices', { p_register: 'anushastra' });
  const tSel = document.getElementById('f-therapist');
  tSel.replaceChildren(new Option(aErr ? '— The list could not be loaded —' : '— None —', ''),
    ...(asst || []).map(a => new Option(`${a.full_name || ''} (${a.kind})`, a.profile_id)));   // DOM nodes (text, not HTML)
}

// ─── Helpers ─────────────────────────────────────────────
function _procLabel(p) {
  return {agnikarma:'Agnikarma',raktamokshana:'Raktamokshana',ksharakarma:'Ksharakarma',pain_management:'Pain Mgmt'}[p]||p||'—';
}
function _procDetail(s) {
  if (s.procedure_type==='agnikarma')
    return [s.shalaka_type, s.shalaka_material, s.applications_count ? s.applications_count+' applications' : ''].filter(Boolean).join(' · ');
  if (s.procedure_type==='raktamokshana')
    return [s.procedure_subtype, s.leech_count ? s.leech_count+' leeches' : '', s.blood_volume_ml ? s.blood_volume_ml+'mL' : ''].filter(Boolean).join(' · ');
  if (s.procedure_type==='ksharakarma')
    return [s.kshara_type, s.kshara_drug].filter(Boolean).join(' · ');
  if (s.procedure_type==='pain_management')
    return [s.block_type, s.drug_used].filter(Boolean).join(' · ');
  return s.procedure_subtype||'—';
}
function showAlert(msg, type) { notify(msg, type); }   // Session 323: shared top-layer notify()
function _esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function _toast(msg,isErr=false) { notify(msg, typeof isErr === 'string' ? isErr : (isErr ? 'error' : 'success')); }   // Session 323: shared top-layer notify()

// ─── Boot ─────────────────────────────────────────────────
// Session 386b-2b M2 (§596): the procedure pick-list (the Anushastra group's fees; M2c: always from the list)
_picker = mountProcedurePicker({ supabase, tenantId, register: 'anushastra', select: document.getElementById('f-fee') });
await Promise.all([loadStaff(), loadStats(), _picker?.ready]);
// Session 391 T1a-2: the ordered sittings; ▶ Start / ✎ Record opens this form for that sitting
function _endSitting() { _sitting = null; _picker?.unlock(); const b = document.getElementById('sitting-banner'); b.hidden = true; b.textContent = ''; }
_sittings = mountTodaysSittings({ supabase, container: document.getElementById('todays-sittings'), register: 'anushastra', toast: showAlert, tenantId,
  onStart: info => {
    _sitting = info;
    _picker?.lockTo(info.fee_id, info.procedure);   // F4 (owner rehearsal, 24 Nov 2026): the order's procedure, filled in and locked
    window.selectPatient(info.patient_id, info.patient_name, '');
    const b = document.getElementById('sitting-banner');
    b.textContent = `Recording sitting ${info.sitting_no} of ${info.sittings_planned || 1}: ${info.procedure} — ${info.patient_name}`
      + (info.without_order ? ' (without an order)' : '');
    b.hidden = false;
  } });
