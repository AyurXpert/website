// dept-admin.js — Phase 3 first slice (Session 120): a HOD/Professor's own
// department dashboard. Deliberately a small, DEDICATED page rather than a
// restricted view of admin.html/bed-admin.html -- those are mixed read+write
// single-page files (Statistics tab, department CRUD, etc. all reachable in
// the same session), and Phase 2 already found that granting partial access
// to a page like that risks exposing everything else in it. This page never
// had any write UI beyond the roster editor below, and that editor is backed
// by RPCs that re-derive and check the caller's department scope from the
// database on every write -- never trusts the client.
import { requireAuth, getCurrentProfile, getCurrentTenantId } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { supabase } from '../core/db/supabaseClient.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { isNCISMType, UG_BED_RATIOS } from '../config/ncism.js';
import { ROLE_HOME } from '../config/constants.js';
import { localDateStr, todayLocalStr, istDayStartUTC, istDayEndUTC, todayISTStr } from '../utils/dateUtils.js';
import { notify } from '../components/notify.js';
import { isRuleDHod } from '../utils/hodAccess.js';
import { mountDeptProcedureSlots } from '../modules/scheduler/deptProcedureSlots.js';   // Session 391 T1a-2

// Session 137 widened this from doctor-only to any active staff member with a
// department scope. Session 350 (TODO §231): the page now follows rule D exactly,
// the same test as the server's HOD functions -- an active super_admin / dept_admin
// with a scope, or a scoped doctor who is not a trainee (isRuleDHod below, then the
// server's my_hod_department_ok()). requireAuth([]) still admits any active role.
await requireAuth([]);
initNavbar();
wireDelegatedEvents();

const profile  = getCurrentProfile();
const tenantId = getCurrentTenantId();
// Session 350 (TODO §231): rule D -- the quick check first (no scope / a trainee / a
// scoped accountant leave at once), then the server's answer for the caller's own scope
let _hodOk = isRuleDHod(profile);
if (_hodOk) {
  const { data: hodOk, error: hodErr } = await supabase.rpc('my_hod_department_ok');
  _hodOk = !hodErr && hodOk === true;
}
const deptId   = _hodOk ? (profile?.scope_department_id || null) : null;

if (!deptId) {
  // Not an HOD under rule D -- back to this account's own home page.
  window.location.replace(ROLE_HOME[profile?.role] || 'index.html');
}

const SHIFT_LABELS = { morning:'Morning', afternoon:'Afternoon', night:'Night', on_call:'On-Call' };
const SHIFT_TYPES = ['morning','afternoon','night','on_call'];

function _esc(s){ return String(s??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function _formatDesignation(d){ return d ? d.replace(/_/g,' ').replace(/\b\w/g, c=>c.toUpperCase()) : ''; }
function _toast(msg, isErr) { notify(msg, isErr ? 'error' : 'success'); }   // Session 323: shared top-layer notify()
function _dateStr(d){ return localDateStr(d); }
function _weekDates(){
  const out = []; const today = new Date();
  for (let i=0;i<7;i++){ const d = new Date(today); d.setDate(today.getDate()+i); out.push(d); }
  return out;
}

let _staffList = [];
let _deptDoctors = [];
let _deptOpds = [];
let _rosterByKey = {}; // `${date}|${shiftType}` -> row

async function loadAll(){
  const today = todayLocalStr();
  const todayStart = istDayStartUTC(today);   // IST day bounds, not UTC midnight (TODO §59)
  const tomorrowStart = istDayEndUTC(today);
  const weekDates = _weekDates();
  const weekStart = _dateStr(weekDates[0]), weekEnd = _dateStr(weekDates[6]);

  const [{ data:dept }, { data:staff }, { data:roster }, { data:tRow }, { data:trainees }] = await Promise.all([
    supabase.from('departments').select('id,name,category,ncism_code,opd_id,is_active').eq('id',deptId).single(),
    supabase.from('profiles').select('id,full_name,designation,role').eq('tenant_id',tenantId).eq('department_id',deptId).eq('is_active',true).order('full_name'),
    supabase.from('duty_roster').select('id,profile_id,shift_date,shift_type,is_confirmed').eq('tenant_id',tenantId).eq('department_id',deptId).gte('shift_date',weekStart).lte('shift_date',weekEnd),
    supabase.from('tenants').select('opd_daily_target,type').eq('id',tenantId).single(),
    // PG/Intern postings are scope_department_id-based (position_invites'
    // plumbing), not the plain department_id membership used for regular staff.
    supabase.from('profiles').select('id,full_name,designation').eq('tenant_id',tenantId).eq('scope_department_id',deptId).eq('role','trainee_doctor').eq('is_active',true).order('full_name'),
  ]);

  if (!dept) { document.getElementById('dd-body').innerHTML = '<div class="empty">Department not found.</div>'; return; }

  _staffList = staff || [];
  _deptDoctors = _staffList.filter(s=>s.role==='doctor');
  _rosterByKey = {};
  (roster||[]).forEach(r => { _rosterByKey[r.shift_date+'|'+r.shift_type] = r; });

  document.getElementById('dept-title').textContent = dept.name;
  document.getElementById('dept-subtitle').textContent =
    (dept.ncism_code ? 'NCISM: '+dept.ncism_code+' · ' : '') + (dept.is_active ? 'Active' : 'Inactive');

  // Today's queue vs prorated NCISM target -- same calc as admin.js's Department Detail
  let queueHtml = '';
  if (dept.opd_id) {
    const { data:visits } = await supabase.from('visits')
      .select('status').eq('tenant_id',tenantId).eq('opd_id',dept.opd_id).eq('is_deleted',false)
      .gte('created_at',todayStart).lt('created_at',tomorrowStart);
    const counts = {waiting:0,in_progress:0,completed:0};
    (visits||[]).forEach(v=>{ if(counts[v.status]!==undefined) counts[v.status]++; });
    const total = (visits||[]).length;
    const ratio = dept.ncism_code ? UG_BED_RATIOS[dept.ncism_code] : null;
    const target = (ratio && isNCISMType(tRow?.type)) ? Math.round((tRow?.opd_daily_target||0)*ratio) : null;
    queueHtml = `<div class="snap-card">
      <div class="snap-title">🚪 OPD Queue Today</div>
      <div class="snap-row">⏳ Waiting: <strong>${counts.waiting}</strong> · 🩺 In Progress: <strong>${counts.in_progress}</strong> · ✅ Completed: <strong>${counts.completed}</strong></div>
      ${target!=null ? `<div class="snap-muted">Today's target: <strong>${target}</strong> — ${total>=target?'<span class="ok">met</span>':`<span class="warn">${target-total} more needed</span>`}</div>` : ''}
    </div>`;
  }

  // OPD(s) belonging to this department -- primary (dept.opd_id) + any
  // specialty/split children (parent_department_id=deptId), same relationship
  // dept-admin.js's queue count above already relies on.
  const orParts = [`parent_department_id.eq.${deptId}`];
  if (dept.opd_id) orParts.push(`id.eq.${dept.opd_id}`);
  const { data:opds } = await supabase.from('opds').select('id,name,ncism_code').eq('tenant_id',tenantId).or(orParts.join(','));
  _deptOpds = opds || [];
  await renderOpdDoctors();

  // Staff + today's duty/leave status
  const staffIds = _staffList.map(s=>s.id);
  const { data:leaves } = staffIds.length
    ? await supabase.from('staff_leaves').select('profile_id,leave_type,covering:profiles!covering_profile_id(full_name)')
        .eq('tenant_id',tenantId).eq('status','approved').lte('from_date',today).gte('to_date',today).in('profile_id',staffIds)
    : { data: [] };
  const leavesByProfile = {}; (leaves||[]).forEach(l=>{ leavesByProfile[l.profile_id]=l; });
  const todayRosterByProfile = {};
  (roster||[]).filter(r=>r.shift_date===today).forEach(r=>{ todayRosterByProfile[r.profile_id]=r; });

  const staffHtml = _staffList.length ? _staffList.map(s=>{
    const onLeave = leavesByProfile[s.id];
    const onDuty = todayRosterByProfile[s.id];
    let tag = '<span class="tag muted">Not rostered today</span>';
    if (onLeave) tag = `<span class="tag danger">🏖️ On leave${onLeave.covering ? ' — charge: '+_esc(onLeave.covering.full_name) : ''}</span>`;
    else if (onDuty) tag = `<span class="tag ok">🕐 On duty — ${_esc(SHIFT_LABELS[onDuty.shift_type]||onDuty.shift_type)}</span>`;
    return `<div class="staff-row"><span>${_esc(s.full_name)} <span class="muted">(${_esc(_formatDesignation(s.designation))})</span></span>${tag}</div>`;
  }).join('') : '<div class="empty-sm">No staff assigned to this department.</div>';

  document.getElementById('dd-body').innerHTML = `
    ${queueHtml}
    <div class="snap-card">
      <div class="snap-title">👥 Staff (${_staffList.length})</div>
      ${staffHtml}
    </div>`;

  _trainees = trainees || [];
  await renderTraineePostings();

  renderRoster(weekDates);
}

// ── Trainee Postings (Session 128) ──────────────────────────────────────────
let _trainees = [];

async function renderTraineePostings(){
  const wrap = document.getElementById('trainee-postings-wrap');
  if (!_trainees.length) { wrap.innerHTML = '<div class="empty-sm">No PGs/interns are currently scoped to your department.</div>'; return; }

  const today = todayLocalStr();
  const { data: current } = await supabase.from('trainee_postings')
    .select('id,profile_id,area,posting_start_date,posting_end_date')
    .eq('tenant_id',tenantId).eq('department_id',deptId)
    .lte('posting_start_date',today).gte('posting_end_date',today)
    .is('cancelled_at', null)   // 387-J1 rehearsal (owner, 20 Nov 2026): a cancelled posting is not the current one (377b rule)
    .in('profile_id', _trainees.map(t=>t.id));
  const currentByProfile = {}; (current||[]).forEach(c => { currentByProfile[c.profile_id] = c; });

  wrap.innerHTML = _trainees.map(t => {
    const cur = currentByProfile[t.id];
    const status = cur
      ? `<span class="tag ok">${cur.area==='ipd'?'🏥 IPD':'🚪 OPD'} until ${cur.posting_end_date}</span>`
      : '<span class="tag muted">No active posting</span>';
    return `<div class="staff-row">
      <span>${_esc(t.full_name)} <span class="muted">(${_esc(_formatDesignation(t.designation))})</span></span>
      <span style="display:flex;align-items:center;gap:8px">
        ${status}
        <button class="btn btn-secondary" style="height:28px;padding:0 10px;font-size:11px" data-onclick="openAssignPosting" data-onclick-a0="${_esc(t.id)}">Assign</button>
      </span>
    </div>`;
  }).join('');
}

window.openAssignPosting = function(profileId){
  const t = _trainees.find(x=>x.id===profileId);
  if (!t) return;
  const area = t.designation === 'pg_scholar'
    ? (prompt(`Assign ${t.full_name} to OPD or IPD? Type "opd" or "ipd".`, 'opd') || '').toLowerCase().trim()
    : 'ipd'; // interns only get direct HOD assignment for IPD -- their OPD/Lab/Screening/Pharmacy rotation comes from the Deputy MS roster
  if (!['opd','ipd'].includes(area)) return;
  const start = prompt('Posting start date (YYYY-MM-DD):', todayLocalStr());
  if (!start) return;
  const end = prompt('Posting end date (YYYY-MM-DD):', '');
  if (!end) return;
  _assignPosting(profileId, area, start, end);
};

async function _assignPosting(profileId, area, start, end){
  const { error } = await supabase.rpc('hod_assign_trainee_posting', {
    p_profile_id: profileId, p_department_id: deptId, p_area: area, p_start: start, p_end: end,
  });
  if (error) { _toast(safeErrorMessage(error, 'Could not assign posting.'), true); return; }
  _toast('Posting assigned.');
  renderTraineePostings();
}

// NCISM §7 dedicated-consultant pairs -- for a client-side hint only; the
// real, unbypassable enforcement lives in hod_add_opd_doctor server-side.
const DEDICATED_PAIRS = { SHNT:'SHAK', SHAK:'SHNT', PST2:'STR', STR:'PST2' };

async function renderOpdDoctors(){
  const wrap = document.getElementById('opd-doctors-wrap');
  if (!_deptOpds.length) { wrap.innerHTML = ''; return; }

  const { data:assignments } = await supabase.from('opd_doctors')
    .select('id,opd_id,doctor_id,active_on').eq('tenant_id',tenantId).in('opd_id',_deptOpds.map(o=>o.id));   // 371B (B7): ticked for TODAY's date
  const byOpd = {};
  (assignments||[]).forEach(a => { (byOpd[a.opd_id] = byOpd[a.opd_id]||[]).push(a); });

  wrap.innerHTML = _deptOpds.map(opd => {
    const rows = (byOpd[opd.id]||[]);
    const assignedIds = rows.map(r=>r.doctor_id);
    const unassigned = _deptDoctors.filter(d=>!assignedIds.includes(d.id));
    const rowsHtml = rows.length ? rows.map(r => {
      const doc = _deptDoctors.find(d=>d.id===r.doctor_id);
      return `<div class="staff-row">
        <span>${_esc(doc?.full_name || 'Unknown doctor')}</span>
        <span style="display:flex;align-items:center;gap:8px">
          <label style="font-size:11px;color:var(--text-muted);display:flex;align-items:center;gap:4px">
            <input type="checkbox" data-onchange="toggleOpdDoctorToday" data-onchange-a0="${_esc(r.id)}" data-onchange-a1="@this" ${r.active_on===todayISTStr()?'checked':''}/> Active today
          </label>
          <button class="cell-x" style="position:static" data-onclick="removeOpdDoctor" data-onclick-a0="${_esc(r.id)}">&times;</button>
        </span>
      </div>`;
    }).join('') : '<div class="empty-sm">No doctors assigned to this OPD yet.</div>';
    // Session 371B (plan session 370 B7): "Copy yesterday's doctors" (logged by the server)
    const copyHtml = rows.length ? `<button class="btn btn-secondary" style="min-height:44px;padding:0 12px;font-size:12px;margin-top:8px" data-onclick="copyOpdDoctorsYesterday" data-onclick-a0="${_esc(opd.id)}">↻ Copy yesterday's doctors</button>` : '';
    const addHtml = copyHtml + (unassigned.length
      ? `<div style="display:flex;gap:8px;margin-top:8px">
          <select id="add-doc-${_esc(opd.id)}" style="flex:1;height:34px;border:1.5px solid var(--border);border-radius:6px;padding:0 8px;font-size:12.5px">
            ${unassigned.map(d=>`<option value="${_esc(d.id)}">${_esc(d.full_name)}</option>`).join('')}
          </select>
          <button class="btn btn-secondary" style="height:34px;padding:0 12px;font-size:12px" data-onclick="addOpdDoctor" data-onclick-a0="${_esc(opd.id)}">+ Add</button>
        </div>`
      : '<div class="empty-sm">All department doctors are already assigned here.</div>');
    return `<div class="snap-card">
      <div class="snap-title">🩺 ${_esc(opd.name)}${DEDICATED_PAIRS[opd.ncism_code]?' <span style="font-weight:400;text-transform:none;color:var(--text-muted)">(NCISM §7 dedicated consultant)</span>':''}</div>
      ${rowsHtml}
      ${addHtml}
    </div>`;
  }).join('');
}

window.addOpdDoctor = async function(opdId){
  const sel = document.getElementById('add-doc-'+opdId);
  const doctorId = sel?.value;
  if (!doctorId) return;
  const { error } = await supabase.rpc('hod_add_opd_doctor', { p_department_id: deptId, p_opd_id: opdId, p_doctor_id: doctorId });
  if (error) { _toast(safeErrorMessage(error, 'Could not add doctor.'), true); return; }
  _toast('Doctor added and marked active today.');
  await renderOpdDoctors();
};

window.removeOpdDoctor = async function(opdDoctorId){
  if (!confirm('Remove this doctor from the OPD?')) return;
  const { error } = await supabase.rpc('hod_remove_opd_doctor', { p_department_id: deptId, p_opd_doctor_id: opdDoctorId });
  if (error) { _toast(safeErrorMessage(error, 'Could not remove doctor.'), true); return; }
  _toast('Doctor removed.');
  await renderOpdDoctors();
};

window.copyOpdDoctorsYesterday = async function(opdId){
  const { data, error } = await supabase.rpc('copy_opd_doctors_from_yesterday', { p_opd_id: opdId });
  if (error) { _toast(safeErrorMessage(error, "Yesterday's doctors could not be copied."), true); return; }
  const n = Number(data) || 0;
  _toast(n ? `${n} doctor${n === 1 ? '' : 's'} from yesterday marked on duty today.` : "Nobody was on duty there yesterday — tick today's doctors one by one.");
  renderOpdDoctors();
};

window.toggleOpdDoctorToday = async function(opdDoctorId, chk){
  const { error } = await supabase.rpc('hod_toggle_opd_doctor_today', { p_department_id: deptId, p_opd_doctor_id: opdDoctorId, p_active: chk.checked });
  if (error) { _toast(safeErrorMessage(error, 'Could not update.'), true); chk.checked = !chk.checked; return; }
  _toast('Updated.');
};

function renderRoster(weekDates){
  const head = '<tr><th>Shift</th>' + weekDates.map(d=>`<th>${d.toLocaleDateString('en-IN',{weekday:'short',day:'numeric',month:'short',timeZone:'Asia/Kolkata'})}</th>`).join('') + '</tr>';
  const rows = SHIFT_TYPES.map(shift => {
    const cells = weekDates.map(d => {
      const date = _dateStr(d);
      const key = date+'|'+shift;
      const row = _rosterByKey[key];
      const staffName = row ? (_staffList.find(s=>s.id===row.profile_id)?.full_name || '—') : null;
      return `<td>
        ${row
          ? `<div class="roster-cell filled">${_esc(staffName)}<button class="cell-x" data-onclick="removeShift" data-onclick-a0="${_esc(row.id)}">&times;</button></div>`
          : `<button class="cell-add" data-onclick="assignShift" data-onclick-a0="${date}" data-onclick-a1="${shift}">+ Assign</button>`}
      </td>`;
    }).join('');
    return `<tr><td class="shift-label">${SHIFT_LABELS[shift]}</td>${cells}</tr>`;
  }).join('');
  document.getElementById('roster-table').innerHTML = `<thead>${head}</thead><tbody>${rows}</tbody>`;
}

window.assignShift = function(date, shift){
  if (!_staffList.length) { _toast('No staff assigned to this department to roster.', true); return; }
  document.getElementById('assign-date').value = date;
  document.getElementById('assign-shift').value = shift;
  document.getElementById('assign-label').textContent = SHIFT_LABELS[shift] + ' — ' + date;
  const sel = document.getElementById('assign-staff');
  sel.innerHTML = _staffList.map(s=>`<option value="${_esc(s.id)}">${_esc(s.full_name)}</option>`).join('');
  document.getElementById('assign-modal').style.display = 'flex';
};

window.closeAssignModal = function(){ document.getElementById('assign-modal').style.display = 'none'; };

window.confirmAssignShift = async function(){
  const date = document.getElementById('assign-date').value;
  const shift = document.getElementById('assign-shift').value;
  const staffId = document.getElementById('assign-staff').value;
  const { error } = await supabase.rpc('hod_save_roster_shift', {
    p_department_id: deptId, p_shift_date: date, p_shift_type: shift, p_profile_id: staffId,
  });
  if (error) { _toast(safeErrorMessage(error, 'Could not save shift.'), true); return; }
  window.closeAssignModal();
  _toast('Shift assigned.');
  await loadAll();
};

window.removeShift = async function(rowId){
  if (!confirm('Remove this shift assignment?')) return;
  const { error } = await supabase.rpc('hod_delete_roster_shift', { p_department_id: deptId, p_row_id: rowId });
  if (error) { _toast(safeErrorMessage(error, 'Could not remove shift.'), true); return; }
  _toast('Shift removed.');
  await loadAll();
};

if (deptId) await loadAll();
if (deptId) mountDeptProcedureSlots({ supabase, container: document.getElementById('proc-slots-wrap'), deptId, toast: _toast });   // Session 391 T1a-2
