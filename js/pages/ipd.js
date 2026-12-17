import { noAutofill } from '../utils/noAutofill.js';   // Session 358 (§285)
import { requireAuth, getCurrentTenantId, getCurrentProfile, getCurrentRole, getCurrentSecondaryRole } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { supabase } from '../core/db/supabaseClient.js';
import { escapeHtml as _esc } from '../utils/validators.js';
import { safeErrorMessage } from '../utils/errors.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { isNCISMType, ncismRequiredBeds } from '../config/ncism.js';
import { logAudit } from '../core/auditLogger.js';
import { computeRoomTariff } from '../modules/billing/roomTariff.js';
import { computeIpdChargesToDate } from '../modules/billing/ipdChargesToDate.js';
import { todayLocalStr, localDateStr, todayISTStr, istDateOf } from '../utils/dateUtils.js';
import { fetchSamsarjanaHomeChart, buildDischargeSummaryHtml, printDischargeHtml, loadDischargeSigner } from '../modules/ipd/dischargePrint.js';
import { bedTypeLabel } from '../config/bedTypes.js';
import { bedMatchesRoomPref, roomTypeLabel } from '../config/roomTypes.js';   // Session 357c (Q3)
import { notify } from '../components/notify.js';
// Session 345h (GST Stage 6c): credit notes against the final bill -- the list, the cash refund due (paid out here, D4), and the ask panel
import { canAskCreditNote, openCreditNoteAsk, canStillCredit } from '../modules/billing/creditNoteAsk.js';
import { creditNoteLinks, creditNotesForBills, payoutBox, PAYOUT_ROLES } from '../modules/billing/creditNoteList.js';
import { canOfferCancel, renderCancelBill, renderCancelledBills } from '../modules/ipd/ipdBillCancel.js';
import { stayDays, admissionTimeOf, dischargeOrderedDateOf } from '../modules/ipd/stayDays.js';
import { attachNamasteLabels, ayurvedaDiagnosisText } from '../utils/namasteLabel.js';
import { abdmOn } from '../modules/abdm/comingSoon.js';   // Session 379a
import { exitPowers, exitOpen, exitTimeBounds, exitTimeProblem } from '../modules/ipd/ipdExit.js';   // Session 381 (§471)
import { loadOpenChargeIssues, renderOpenChargeIssues } from '../modules/billing/unpricedItems.js';   // Session 386a (§538)
import { loadChargeRequests, renderChargeRequests, askChargeReason, askChargeQuery } from '../modules/billing/chargeRequests.js';   // Session 386b-1 (§547), 386b-2b (§564)
import { canRequestCharge, canDecideCharge, canSendChargeQuery, isServerPosted } from '../utils/chargeRights.js';   // Session 386b-1 (§547), 386b-2b
import { el as _el } from '../modules/billing/invoiceLayout.js';   // Session 386b-2b: the Change fee panel (DOM nodes + textContent)
import { feeIdOf, fillFeeSelect } from '../modules/billing/feeSelect.js';   // Session 386b-2a (§540)
import { mountProcedurePicker } from '../modules/billing/procedurePicker.js';   // Session 386b-2b M2 (§596): the fee list IS the procedure list

/*
  SQL to run in Supabase (one time) before using this page:

  ALTER TABLE departments ENABLE ROW LEVEL SECURITY;
  ALTER TABLE beds ENABLE ROW LEVEL SECURITY;
  ALTER TABLE ipd_admissions ENABLE ROW LEVEL SECURITY;

  CREATE POLICY "tenant_departments" ON departments FOR ALL TO authenticated
    USING (tenant_id = (SELECT tenant_id FROM profiles WHERE id = auth.uid()));
  CREATE POLICY "tenant_beds" ON beds FOR ALL TO authenticated
    USING (tenant_id = (SELECT tenant_id FROM profiles WHERE id = auth.uid()));
  CREATE POLICY "tenant_ipd" ON ipd_admissions FOR ALL TO authenticated
    USING (tenant_id = (SELECT tenant_id FROM profiles WHERE id = auth.uid()));

  -- OT Procedures table (NCISM §47(b))
  CREATE TABLE IF NOT EXISTS ot_procedures (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id),
    patient_id uuid NOT NULL REFERENCES patients(id),
    ipd_admission_id uuid REFERENCES ipd_admissions(id),
    procedure_name text NOT NULL,
    procedure_date date NOT NULL,
    procedure_time time,
    surgeon_id uuid REFERENCES profiles(id),
    anaesthesia_type text,
    aseptic_confirmed boolean DEFAULT false,
    ncism_safety_checklist boolean DEFAULT false,
    pre_op_notes text,
    post_op_notes text,
    status text DEFAULT 'planned' CHECK (status IN ('planned','in_progress','completed','cancelled')),
    created_at timestamptz DEFAULT now(),
    created_by uuid REFERENCES profiles(id)
  );
  ALTER TABLE ot_procedures ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "tenant_ot_procedures" ON ot_procedures FOR ALL TO authenticated
    USING (tenant_id = (SELECT tenant_id FROM profiles WHERE id = auth.uid()));
  GRANT SELECT, INSERT, UPDATE ON ot_procedures TO authenticated;
*/

// Session 302 fix -- cashier/accountant/finance_manager are in BILLING_ROLES (Generate
// Bill since Session 114, the Account drawer now) but were never let onto this page at
// all, redirected straight to their ROLE_HOME by this allowlist -- found live testing
// the Account drawer as cashier.
// Session 314 -- trainee_doctor added. Found during the IPD icon/role audit: the new
// clinical-write RLS (sql/session314_ipd_clinical_write_lockdown.sql) and print-gating
// below both grant trainee_doctor real rights on this page, matching _ward_round_role()
// (already live) and doctor.html's own established trainee_doctor pattern -- without
// this, every one of those grants would be unreachable dead code.
// Session 317 -- mrd_staff added, so MRD can use the new "Awaiting Billing/Release" filter
// here directly (mrd.html's own IPD tab already has an equivalent pending_release filter --
// this is a second, richer-context view of the same population, not a replacement for it).
await requireAuth(['super_admin','dept_admin','doctor','trainee_doctor','receptionist','nurse','cashier','accountant','finance_manager','mrd_staff']);
initNavbar();
wireDelegatedEvents();
const tenantId = getCurrentTenantId();
const myProfile = getCurrentProfile();
const myRole    = getCurrentRole();
const _ctx      = { tenantId, userId: myProfile.id, userName: myProfile.full_name };

// Session 353C (owner D12): the admission date -- today or up to 3 days back; never in the future; older only by the ACTIVE Super
// Admin with a reason (create_ipd_admission decides; this is the display copy). Returns 'ok' / 'future' / 'late' / 'old'.
function _admDateRule() {
  const el = document.getElementById('adm-date');
  const today = todayISTStr();
  el.max = today;
  const v = el.value;
  const row = document.getElementById('adm-late-row');
  const note = document.getElementById('adm-date-note');
  let rule = 'ok';
  if (v && v > today) rule = 'future';
  else if (v) {
    const days = Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(v + 'T00:00:00Z')) / 86400000);
    if (days > 3) rule = myRole === 'super_admin' ? 'late' : 'old';
  }
  row.hidden = rule !== 'late';
  note.textContent = rule === 'late' ? 'More than 3 days back — a late entry: give the reason below (recorded).'
    : rule === 'old' ? 'More than 3 days back — only the Super Admin can record this admission.'
    : rule === 'future' ? 'The admission date cannot be in the future.' : '';
  return rule;
}
document.getElementById('adm-date').addEventListener('change', _admDateRule);
// Session 114 -- who may actually trigger a discharge/exit. The page itself
// still allows receptionist (billing-clerk designation needs page access for
// the later billing step), but the discharge TRIGGER is doctor/nurse/admin
// only -- closes the "any receptionist can discharge with zero checks" gap.
const DISCHARGE_ROLES = ['doctor','nurse','super_admin','dept_admin'];
// Session 381 (§471): who may record a LAMA / transfer / death (display copy of record_ipd_exit; the server also checks the duty roster)
const _exitPowers = exitPowers(myProfile, getCurrentSecondaryRole());
// Session 114 -- who may generate the final IPD bill. Matches finance.js's
// own ALLOWED list (billing-clerk designation is a receptionist role) --
// not doctor/nurse, whose job ends once charges are locked.
const BILLING_ROLES = ['receptionist','cashier','accountant','finance_manager','super_admin','dept_admin'];
// Session 314 -- who may see/write the clinical icons (CP/🍲/OT) and countersign/print.
// FINANCE_ROLES loses every clinical icon (keeps only 💳/🏥); receptionist loses CP/WR/🍲/OT
// (keeps 📋) plus 🖨 (print-gated separately below). Matches the new RLS write-gate
// (_ipd_clinical_write_ok()) exactly so a visible button is never one RLS blocks.
const FINANCE_ROLES = ['cashier','accountant','finance_manager'];
const CLINICAL_WRITE_ROLES = ['doctor','trainee_doctor','nurse','super_admin','dept_admin'];
// Ward Rounds' own write rule (ward_round_notes RLS, already live, unchanged) is narrower
// than CLINICAL_WRITE_ROLES -- no nurse. Kept separate so the button is only ever shown to
// a role that can actually save into it.
const WARD_ROUND_ROLES = ['doctor','trainee_doctor','super_admin','dept_admin'];
const DISCHARGE_PRINT_ROLES = ['doctor','trainee_doctor','nurse','mrd_staff','super_admin','dept_admin'];
// Session 205 (cont.) -- who may actually CREATE an admission. Real hospital process:
// a doctor advises admission (doctor.html), reception collects the advance and admits
// -- never a doctor/nurse directly. Session 353C (TODO §238): every admission only through
// create_ipd_admission (no direct INSERT right), which also requires an ACTIVE, non-trainee caller.
const ADMIT_ROLES = ['receptionist','super_admin','dept_admin'];
// Session 356 (TODO §265-A / §265-B, owner D2 / D3 / D11): an admission starts from a doctor's advice
// (Reception -> 🛏️ Admission Requests -> ipd.html?advice_id=); the advice's doctor and department are fixed.
// Without an advice: only the Super Admin, with a reason ("+ Admit without advice"), or -- in an emergency --
// the RMO / CMO (designation) under the on-call consultant ("🚑 Emergency admission"). The server decides
// (create_ipd_admission / create_emergency_admission); these buttons are the display copy.
const _isSuperAdmin = myRole === 'super_admin';
const _isEmergencyAdmitter = ['resident_medical_officer', 'cmo', 'emergency_medical_officer'].includes(myProfile.designation)   // Session 358 B1: + EMO
  && !['trainee_doctor', 'student'].includes(myRole) && !['trainee_doctor', 'student'].includes(myProfile.secondary_role);
// Session 358 (TODO §274, owner Q9): the casualty quick registration -- the RMO / CMO / EMO (designation) or the Super Admin
// (display copy of the server's _casualty_registrar_ok). Owner B1 (25 Oct 2026): the EMO also makes the emergency admission.
const _isCasualtyRegistrar = _isSuperAdmin || (['resident_medical_officer', 'cmo', 'emergency_medical_officer'].includes(myProfile.designation)
  && !['trainee_doctor', 'student'].includes(myRole) && !['trainee_doctor', 'student'].includes(myProfile.secondary_role));
let _emergencyCaseId = null;
noAutofill(document.getElementById('adm-payer-section'), 'axi');   // Session 358 (§285): the IPD payer / insurer fields
noAutofill(document.getElementById('er-quick-form'), 'axe');       // ... and the casualty quick registration   // the casualty / MLC register entry of a quick-registered patient (its MLC is used, not the form's)
let _admitMode = 'advice';   // 'advice' | 'direct' (Super Admin, reason) | 'emergency' (RMO / CMO)
let _currentAdvice = null;   // the doctor's advice this admission comes from (declared here: read by the drawer code above its old place)
let _counterCase = null;     // Session 357 (D6): the insurance case the admission counter opened on that advice (linked by the server)
document.getElementById('btn-admit-patient').style.display = _isSuperAdmin ? '' : 'none';
document.getElementById('btn-emergency-admit').style.display = (_isEmergencyAdmitter || _isCasualtyRegistrar) ? '' : 'none';
document.getElementById('admit-from-advice-note').style.display = ADMIT_ROLES.includes(myRole) && !_isSuperAdmin ? '' : 'none';
const _canSaveInMode = () => _admitMode === 'emergency' ? _isEmergencyAdmitter
  : _admitMode === 'direct' ? _isSuperAdmin : ADMIT_ROLES.includes(myRole);

let _admissions  = [];
let _depts       = [];
let _allBeds     = [];
let _doctors     = [];
let _opdDoctors  = [];   // { doctor_id, opd_id } — for NCISM ward auth
let _selectedPatient = null;
let _selectedVisitId = null;
// Session 319 -- bed_type suffixes ('private', 'dormitory', ...) with an active
// room_<type> fee_structures rate, refreshed once whenever the admit drawer opens.
// Used only for a non-blocking heads-up at bed selection -- never blocks admission.
let _ratedBedTypes = new Set();

// NABH Care Plan (AAC.3 CORE) — declared here (not near its own section further down) because
// renderTable() reads _carePlanAdmIds, and renderTable() runs as part of loadAll()'s continuation
// before the script's top-level execution ever reaches a later `const` for it (TDZ ReferenceError
// once a real admission exists to render -- silent before that since .map() never ran the callback).
const _carePlanAdmIds = new Set();
const _preAuthNotRequested = new Set();   // Session 357c (Q1): admissions whose open insurance case has no pre-auth request yet
async function _loadCarePlanIds() {
  const { data } = await supabase.from('ipd_care_plans')
    .select('ipd_admission_id').eq('tenant_id', tenantId);
  _carePlanAdmIds.clear();
  (data||[]).forEach(r => _carePlanAdmIds.add(r.ipd_admission_id));
}

// Session 294 -- PKTT (Panchakarma Treatment Tracker): admission_id -> {planId, labels}
// for every admission with a linked pk_care_plans row, so the 🌸 icon only renders for
// a real Panchakarma admission (never a dead-end click for every other department).
const _pkCarePlanByAdmId = new Map();
async function _loadPkCarePlanIds() {
  const { data } = await supabase.from('pk_care_plans')
    .select('id, ipd_admission_id, status, pk_care_plan_protocols(protocol_label)')
    .eq('tenant_id', tenantId).not('ipd_admission_id', 'is', null);
  _pkCarePlanByAdmId.clear();
  (data||[]).forEach(r => _pkCarePlanByAdmId.set(r.ipd_admission_id, {
    planId: r.id, status: r.status,
    labels: (r.pk_care_plan_protocols||[]).map(p => p.protocol_label).join(', '),
  }));
}

// NCISM §7 ward authorisation: ward ncism_code → authorised dept ncism_codes
const WARD_AUTH = {
  KAY:  ['KAY'],
  PK:   ['PK', 'SW'],   // Swasthavritta also authorised for PK ward (ritusodhana)
  SHAL: ['SHAL'],
  SHAK: ['SHAK'],
  PST:  ['PST'],
  KAU:  ['KAU'],
  AGD:  ['AGD'],
};
let _searchTimer     = null;

// ── Load all ──────────────────────────────────────────────────────────────────
window.loadAll = async function loadAll() {
  const [admRes, deptRes, bedRes, docRes, opdDocRes] = await Promise.all([
    supabase
      .from('ipd_admissions')
      .select(`
        id, tenant_id, admission_date, admitted_at, discharged_at, clinically_discharged_at, charges_locked_at,
        status, disposition, diagnosis_primary, diet_type, notes, advance_amount_collected, payer_type,
        admission_route, emergency_confirmed_at, consultant_not_on_roster, deposit_status,
        discharge_diagnosis_ayurveda, discharge_diagnosis_icd10, discharge_medications,
        discharge_pathya_apathya, discharge_pk_procedures, discharge_followup_date, discharge_condition,
        discharge_course, discharge_treatment_given, discharge_investigations, discharge_advice,
        patients(id, name, phone, abha_number, abha_address, age, gender),
        beds(id, bed_number, ward_name, bed_type, department_id),
        departments(id, name, ncism_code),
        profiles!admitting_doctor_id(id, full_name)
      `)
      .eq('tenant_id', tenantId)
      .order('admitted_at', { ascending: false }),
    supabase.from('departments').select('id,name,ncism_code,opd_id').eq('tenant_id', tenantId).eq('is_active', true).order('name'),
    supabase.from('beds').select('id,bed_number,ward_name,bed_type,department_id,is_pg_allocated,status').eq('tenant_id', tenantId).order('bed_number'),
    supabase.from('profiles').select('id,full_name').eq('tenant_id', tenantId).eq('role','doctor').eq('is_active', true).order('full_name'),
    supabase.from('opd_doctors').select('doctor_id,opd_id').eq('tenant_id', tenantId),
  ]);

  if (admRes.error) {
    _alert('error', safeErrorMessage(admRes.error, 'Failed to load admissions.')
      + (admRes.error.code === '42501' ? ' — Run the RLS SQL in the browser console comments.' : ''));
    return;
  }

  _admissions = admRes.data || [];
  _depts      = deptRes.data || [];
  _allBeds    = bedRes.data || [];
  _doctors    = docRes.data || [];
  _opdDoctors = opdDocRes.data || [];
  await _loadForcedMarks(_admissions.map(a => a.id));   // Session 394 (§705, D10)

  // Session 294 -- refreshed on every loadAll(), not just at page init, so a
  // just-admitted PK Care Plan patient shows the 🌸 icon without a full page reload.
  await _loadPkCarePlanIds();
  // Session 357c (Q1): "⚠ Pre-auth not requested" stays on an insurance admission until the counter requests it (non-fatal: a role
  // that cannot read insurance cases simply sees no label)
  _preAuthNotRequested.clear();
  const { data: npa } = await supabase.from('ipd_insurance_cases').select('ipd_admission_id')
    .eq('tenant_id', tenantId).eq('status', 'open').is('pre_auth_status', null).not('ipd_admission_id', 'is', null);
  (npa || []).forEach(c => _preAuthNotRequested.add(c.ipd_admission_id));

  _populateDeptFilters();
  _populateDoctorSelect();
  renderStats();
  _renderBedComplianceAlert();
  applyFilters();
}

// ── Stats ─────────────────────────────────────────────────────────────────────
function renderStats() {
  // Session 114 -- "admitted" now covers clinically_discharged too (patient
  // hasn't physically left the ward yet at that stage); "today discharged"
  // uses charges_locked_at (the real bed-vacate moment), not discharged_at
  // (now stamped at MRD's final release, which can trail actual departure).
  const admitted   = _admissions.filter(a => ['admitted','clinically_discharged'].includes(a.status)).length;
  // Session 317 -- kept deliberately separate from "admitted" (physically-in-bed): this is
  // "bed already freed, but the bill/payment/MRD-release still needs closing out."
  const inBilling  = _admissions.filter(a => ['charges_locked','bill_generated','paid_cleared'].includes(a.status)).length;
  const vacant     = _allBeds.filter(b => b.status === 'vacant').length;
  const today      = todayLocalStr();
  const todayDis   = _admissions.filter(a =>
    a.charges_locked_at && istDateOf(a.charges_locked_at) === today
  ).length;

  const currentAdm = _admissions.filter(a => ['admitted','clinically_discharged'].includes(a.status));
  let avgLos = '—';
  if (currentAdm.length) {
    const now = Date.now();
    const totalDays = currentAdm.reduce((sum, a) => {
      const ms = now - new Date(a.admitted_at).getTime();
      return sum + ms / 86400000;
    }, 0);
    avgLos = (totalDays / currentAdm.length).toFixed(1);
  }

  document.getElementById('stat-admitted').textContent   = admitted;
  document.getElementById('stat-in-billing').textContent = inBilling;
  document.getElementById('stat-vacant').textContent     = vacant;
  document.getElementById('stat-avg-los').textContent    = avgLos;
  document.getElementById('stat-today-dis').textContent  = todayDis;
}

// ── NCISM bed compliance alert (doctor-facing) ────────────────────────────────
async function _renderBedComplianceAlert() {
  const wrap = document.getElementById('ipd-bed-alert');
  if (!wrap) return;

  // NCISM bed ratios (Table-8) only bind teaching institutions — a plain hospital
  // tenant has no UG intake to size the ratio against (Session 96, matches the same
  // fix already applied to admin.js/opd-admin.js).
  const { data: tenant } = await supabase
    .from('tenants').select('ug_intake,type').eq('id', tenantId).single();
  if (!tenant || !isNCISMType(tenant.type) || !tenant.ug_intake) {
    wrap.innerHTML = ''; return;
  }

  const ugIntake = tenant.ug_intake;
  const UG_BED_RATIOS = {KAY:.20,PK:.25,SHAL:.20,SHAK:.10,KAU:.10,AGD:.05,PST:.10};

  // Use already-loaded _depts and _allBeds
  const bedCountByDept = {};
  const occCountByDept = {};
  _allBeds.forEach(b => {
    bedCountByDept[b.department_id] = (bedCountByDept[b.department_id] || 0) + 1;
    if (b.status === 'occupied') occCountByDept[b.department_id] = (occCountByDept[b.department_id] || 0) + 1;
  });

  const issues = [];
  _depts.forEach(d => {
    const ratio = UG_BED_RATIOS[d.ncism_code];
    if (!ratio) return;
    const required = ncismRequiredBeds(ratio, ugIntake).ug;
    const actual   = bedCountByDept[d.id] || 0;
    const occupied = occCountByDept[d.id] || 0;
    const occPct   = actual > 0 ? Math.round(occupied / actual * 100) : null;

    if (actual < required) {
      issues.push({ severity:'critical', dept:d.name,
        msg:`${actual}/${required} beds configured — add ${required - actual} more` });
    } else if (occPct !== null && occPct < 60) {
      const sev = occPct < 45 ? 'critical' : 'warning';
      issues.push({ severity: sev, dept: d.name,
        msg:`Occupancy ${occPct}% — NCISM minimum is 60%` });
    }
  });

  if (!issues.length) {
    wrap.innerHTML = `<div class="bed-alert green">
      <div class="bed-alert-icon">✅</div>
      <div class="bed-alert-body">
        <div class="bed-alert-title">All IPD departments meeting NCISM bed requirements</div>
      </div>
    </div>`;
    return;
  }

  const hasCritical = issues.some(i => i.severity === 'critical');
  const cls  = hasCritical ? 'red' : 'amber';
  const icon = hasCritical ? '🚨' : '⚠️';
  const title = hasCritical
    ? `NCISM IPD Alert — ${issues.length} critical issue${issues.length > 1 ? 's' : ''} need attention`
    : `NCISM IPD Warning — ${issues.length} department${issues.length > 1 ? 's' : ''} below occupancy threshold`;

  wrap.innerHTML = `<div class="bed-alert ${cls}">
    <div class="bed-alert-icon">${icon}</div>
    <div class="bed-alert-body">
      <div class="bed-alert-title">${title}</div>
      <div class="bed-alert-rows">
        ${issues.map(i => `<div class="bed-alert-row">
          <span class="bed-alert-dept">${_esc(i.dept)}</span>
          <span>${_esc(i.msg)}</span>
        </div>`).join('')}
      </div>
    </div>
  </div>`;
}

// ── Populate selects ──────────────────────────────────────────────────────────
function _populateDeptFilters() {
  // Session 294 -- real gap found live (matches doctor.js's Admission-Advice tab, fixed
  // the same session): both selects used to list every active department in the org
  // (Accounts, Security, Laundry, Diagnostics, House Keeping, Finance...). "adm-dept" is
  // the Admit Patient modal's Department picker (drives loadVacantBeds()) -- none of
  // those can actually receive an admission. "filter-dept" browses EXISTING admissions
  // by department -- initially left unfiltered on the assumption it was a harmless
  // display filter, but Dr. Venkatesh correctly pointed out an admission can only ever
  // be tagged to a bedded department in the first place (enforced by the adm-dept fix
  // itself), so a non-bedded option there is dead weight, never matching a single real
  // row -- filtered the same way now. Ground-truth filter is "does this department own
  // any real row in `beds`" -- `_allBeds` is already loaded in full by loadAll(), so no
  // extra query is needed here, unlike doctor.js's equivalent fix.
  const beddedDeptIds = new Set(_allBeds.map(b => b.department_id).filter(Boolean));
  ['filter-dept','adm-dept'].forEach(id => {
    const sel = document.getElementById(id);
    const saved = sel.value;
    const isFilter = id === 'filter-dept';
    sel.innerHTML = isFilter ? '<option value="">All Departments</option>' : '<option value="">— Select department —</option>';
    _depts.filter(d => beddedDeptIds.has(d.id)).forEach(d => {
      const o = document.createElement('option');
      o.value = d.id;
      o.textContent = d.name;
      sel.appendChild(o);
    });
    if (saved) sel.value = saved;
  });
}

function _populateDoctorSelect() {
  // Initial state — no dept selected yet
  const sel = document.getElementById('adm-doctor');
  sel.innerHTML = '<option value="">— Select department first —</option>';
  const note = document.getElementById('adm-doctor-note');
  if (note) note.innerHTML = '';
}

function _getAuthorisedDoctors(deptId) {
  const dept = _depts.find(d => d.id === deptId);
  if (!dept) return { list: _doctors, filtered: false };

  const authCodes = WARD_AUTH[dept.ncism_code];
  if (!authCodes) return { list: _doctors, filtered: false }; // non-clinical — show all

  // Find opd_ids for all authorised ncism_codes
  const authOpdIds = new Set(
    _depts.filter(d => authCodes.includes(d.ncism_code) && d.opd_id).map(d => d.opd_id)
  );
  if (!authOpdIds.size) return { list: _doctors, filtered: false }; // no OPD mappings — fallback

  // Get doctor IDs assigned to those OPDs
  const authDocIds = new Set(
    _opdDoctors.filter(od => authOpdIds.has(od.opd_id)).map(od => od.doctor_id)
  );
  if (!authDocIds.size) return { list: _doctors, filtered: false }; // no assignments — fallback

  const list = _doctors.filter(d => authDocIds.has(d.id));
  return { list, filtered: true, deptName: dept.name, authCodes };
}

function _filterDoctorsByDept(deptId) {
  const sel  = document.getElementById('adm-doctor');
  const note = document.getElementById('adm-doctor-note');
  // Session 356: from an advice the doctor is the advising doctor (fixed); in an emergency the server's on-call list
  if (_admitMode === 'advice' && _currentAdvice) { _showAdviceDoctor(); return; }
  if (_admitMode === 'emergency') { _loadEmergencyConsultants(deptId); return; }
  sel.value  = '';

  if (!deptId) {
    sel.innerHTML = '<option value="">— Select department first —</option>';
    if (note) note.innerHTML = '';
    return;
  }

  const { list, filtered, deptName, authCodes } = _getAuthorisedDoctors(deptId);

  sel.innerHTML = '<option value="">— Select doctor —</option>';
  list.forEach(d => {
    const o = document.createElement('option');
    o.value = d.id;
    o.textContent = d.full_name;
    sel.appendChild(o);
  });

  if (!note) return;
  if (filtered && list.length) {
    const extra = authCodes.length > 1 ? ` (incl. ${authCodes.slice(1).join(', ')} for this ward)` : '';
    note.innerHTML = `<span style="color:#1a4a2e;font-size:11px;font-weight:600">
      ✓ ${list.length} authorised consultant${list.length > 1 ? 's' : ''} for ${_esc(deptName)}${extra} — NCISM §7
    </span>`;
  } else if (filtered && !list.length) {
    note.innerHTML = `<span style="color:#c9902a;font-size:11px;font-weight:600">
      ⚠ No OPD assignments found for this ward — showing all doctors. Assign doctors in OPD Admin first.
    </span>`;
  } else {
    note.innerHTML = `<span style="color:var(--text-muted);font-size:11px">Showing all doctors (non-clinical ward)</span>`;
  }
}

// Session 356 (D3): the advising doctor, read-only -- the counter cannot choose or change the doctor
function _showAdviceDoctor() {
  const sel  = document.getElementById('adm-doctor');
  const note = document.getElementById('adm-doctor-note');
  const name = _currentAdvice?.profiles?.full_name || _doctors.find(d => d.id === _currentAdvice?.doctor_id)?.full_name || 'the advising doctor';
  sel.innerHTML = '';
  const o = document.createElement('option');
  o.value = _currentAdvice?.doctor_id || '';
  o.textContent = name;
  sel.appendChild(o);
  sel.value = o.value;
  sel.disabled = true;
  if (note) note.innerHTML = `<span style="color:var(--text-mid);font-size:11px">The doctor who advised the admission — it cannot be changed here.</span>`;
}

// Session 356 (D11 + owner 23 Oct 2026): today's on-call consultant first; when none is rostered, a consultant of the
// department or the Medical Superintendent -- the admission is then marked "consultant not on roster" (MS + HOD alerted)
async function _loadEmergencyConsultants(deptId) {
  const sel  = document.getElementById('adm-doctor');
  const note = document.getElementById('adm-doctor-note');
  sel.disabled = false;
  sel.innerHTML = '<option value="">— Select department first —</option>';
  if (note) note.innerHTML = '';
  if (!deptId) return;
  const { data, error } = await supabase.rpc('list_emergency_consultants', { p_department_id: deptId });
  if (document.getElementById('adm-dept').value !== deptId) return;   // the department changed meanwhile
  if (error) { if (note) note.textContent = safeErrorMessage(error, 'Could not load the consultants.'); return; }
  sel.innerHTML = '<option value="">— Select the consultant —</option>';
  const rows = data || [];
  for (const d of rows) {
    const o = document.createElement('option');
    o.value = d.doctor_id;
    o.textContent = d.full_name + (d.on_call ? ' — on call today'
      : d.is_medical_superintendent && !d.in_department ? ' — Medical Superintendent (not on roster)' : ' — not on roster');
    sel.appendChild(o);
  }
  const onCall = rows.filter(d => d.on_call);
  if (onCall.length === 1) sel.value = onCall[0].doctor_id;
  if (note) {
    const span = document.createElement('span');
    span.style.cssText = `color:${onCall.length ? '#1a4a2e' : '#c9902a'};font-size:11px;font-weight:600`;
    span.textContent = onCall.length
      ? `✓ On-call consultant today: ${onCall.map(d => d.full_name).join(', ')}`
      : '⚠ No on-call consultant rostered today for this department — choosing another consultant marks the admission "consultant not on roster" and alerts the Medical Superintendent and the HOD.';
    note.replaceChildren(span);
  }
}

// ── Filter + render table ─────────────────────────────────────────────────────
// Session 386b-2b M2c (H10, owner 15 Nov 2026): the status filter opens on "All Statuses" and remembers the last choice on this device
// (a per-viewer convenience only; storage may be unavailable -- then the default stands). In "All Statuses" the current admissions come
// first, then those awaiting billing / release, then the rest (each newest first, as loaded).
const IPD_STATUS_KEY = 'ax_ipd_status_filter';
const _IPD_STATUS_RANK = s => (['admitted', 'clinically_discharged'].includes(s) ? 0 : ['charges_locked', 'bill_generated', 'paid_cleared'].includes(s) ? 1 : 2);
(function _restoreIpdStatus() {
  const sel = document.getElementById('filter-status');
  let v = null;
  try { v = window.localStorage.getItem(IPD_STATUS_KEY); } catch (e) { v = null; }
  if (sel && v != null && [...sel.options].some(o => o.value === v)) sel.value = v;
})();
window.applyFilters = function() {
  const search     = document.getElementById('filter-search').value.toLowerCase();
  const deptFilter = document.getElementById('filter-dept').value;
  const statFilter = document.getElementById('filter-status').value;
  try { window.localStorage.setItem(IPD_STATUS_KEY, statFilter); } catch (e) { /* storage unavailable: nothing remembered */ }

  // Session 114 -- status (lifecycle) and disposition (reason) are split.
  // 'admitted' spans both admitted and clinically_discharged; 'discharged'
  // means the terminal status with a normal-discharge disposition; LAMA/
  // Transferred/Deceased now live in disposition, never status.
  let rows = _admissions;
  if (statFilter === 'admitted')        rows = rows.filter(a => ['admitted','clinically_discharged'].includes(a.status));
  // Session 317 -- "bed vacated, financial process still running" (charges_locked/
  // bill_generated/paid_cleared) had no filter of its own -- the only way to see this
  // population was "All Statuses", mixed in with every historical discharged record.
  else if (statFilter === 'in_billing') rows = rows.filter(a => ['charges_locked','bill_generated','paid_cleared'].includes(a.status));
  else if (statFilter === 'discharged') rows = rows.filter(a => a.status === 'discharged' && (a.disposition||'discharged') === 'discharged');
  else if (statFilter)                  rows = rows.filter(a => a.disposition === statFilter);
  if (deptFilter) rows = rows.filter(a => a.departments?.id === deptFilter);
  if (search) rows = rows.filter(a => (a.patients?.name || '').toLowerCase().includes(search));
  if (!statFilter) rows = rows.map((a, i) => [a, i]).sort((x, y) => _IPD_STATUS_RANK(x[0].status) - _IPD_STATUS_RANK(y[0].status) || x[1] - y[1]).map(x => x[0]);

  renderTable(rows);
};

function renderTable(rows) {
  const tbody = document.getElementById('adm-tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty">No admissions found.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map(a => {
    const pt      = a.patients || {};
    const bed     = a.beds || {};
    const dept    = a.departments || {};
    const doctor  = a.profiles || {};
    const days    = stayDays(a);   // A2a §818: the one rule (chosen admission date; stops when the bed is vacated, owner 16 Dec 17:35)
    const disOrdered = dischargeOrderedDateOf(a);
    // Session 314 -- icon visibility now matches who can actually write the underlying table
    // (see sql/session314_ipd_clinical_write_lockdown.sql), so a shown button is never one
    // RLS silently blocks.
    const isFinance      = FINANCE_ROLES.includes(myRole);
    const canClinicalWrite = CLINICAL_WRITE_ROLES.includes(myRole);
    const canWardRound     = WARD_ROUND_ROLES.includes(myRole);
    const canPrintDischarge = DISCHARGE_PRINT_ROLES.includes(myRole);
    const canDischarge = a.status === 'admitted';
    const canOrderDischarge = canDischarge && DISCHARGE_ROLES.includes(myRole);
    // Session 381 (§471): an exit can also be recorded after discharge was advised and until MRD's release
    const canRecordExit = exitOpen(a) && (_exitPowers.lamaTransfer || _exitPowers.deceased);
    const canGenerateBill = a.status === 'charges_locked' && BILLING_ROLES.includes(myRole);
    // Session 386b-2b (§583 / O1 / D6): the billing deciders (accountant, finance manager, MS, Super Admin -- primary or second role) also
    // open the 💰 window before the lock (and the MS after it) in "decide only" mode: unpriced items, Change fee, requests -- never the bill
    const canDecideOnly = !canGenerateBill && canDecideCharge(myProfile) && ['admitted', 'clinically_discharged', 'charges_locked'].includes(a.status);
    const admittedHrsAgo = a.admitted_at ? (Date.now() - new Date(a.admitted_at)) / 3600000 : 999;
    const needsCarePlan  = canDischarge && !_carePlanAdmIds.has(a.id) && admittedHrsAgo < 48;
    const pkPlan          = _pkCarePlanByAdmId.get(a.id);

    const genderAge = [pt.gender, pt.age ? pt.age+'y' : ''].filter(Boolean).join(' · ');

    return `<tr>
      <td>
        <div class="pt-name">${_esc(pt.name || '—')}</div>
        <div class="pt-meta">${_esc(pt.phone || '')}${genderAge ? ' · ' + genderAge : ''}</div>
        ${a.admission_route === 'emergency' ? `<div style="font-size:10px;font-weight:700;margin-top:3px;color:#a01a1a">🚑 Emergency${a.emergency_confirmed_at ? ' · confirmed' : ' · awaiting confirmation by the consultant'}${a.consultant_not_on_roster ? ' · consultant not on roster' : ''}</div>` : ''}
        ${a.deposit_status === 'due' ? `<div style="font-size:10px;font-weight:700;margin-top:3px;color:#a01a1a">💰 Deposit due (orders do not wait for it)</div>` : ''}
        ${_preAuthNotRequested.has(a.id) && a.status === 'admitted' ? `<div style="font-size:10px;font-weight:700;margin-top:3px;color:var(--orange)">⚠ Pre-auth not requested</div>` : ''}
      </td>
      <td>
        <span class="bed-chip">${_esc(bed.bed_number || '—')}</span>${['admitted', 'clinically_discharged'].includes(a.status) ? '' : ' <span class="pt-meta">(vacated)</span>'}
        ${bed.ward_name ? `<div class="pt-meta" style="margin-top:4px">${_esc(bed.ward_name)}</div>` : ''}
      </td>
      <td>${_esc(dept.name || '—')}</td>
      <td>${_esc(doctor.full_name || '—')}</td>
      <td>
        <div>${_fmt(a.admission_date)}${admissionTimeOf(a) ? ' ' + admissionTimeOf(a) : ''}</div>
        <span class="days-chip">${days}d</span>
        ${disOrdered ? `<div class="pt-meta" style="margin-top:3px">Discharge ordered ${_fmt(disOrdered)}</div>` : ''}
        ${needsCarePlan ? `<div style="font-size:9px;color:#c0392b;font-weight:700;margin-top:3px">⚠ No Care Plan</div>` : ''}
      </td>
      <td>${_statusBadgeHtml(a)}${_forcedTagHtml(a.id)}</td>
      <td>
        <div class="row-actions">
          ${!isFinance ? `<button class="icon-btn" data-onclick="openNotesDrawer" data-onclick-a0="${a.id}" title="View details">&#128203;</button>` : ''}
          ${canClinicalWrite ? `<button class="icon-btn" data-onclick="openCarePlanDrawer" data-onclick-a0="${a.id}" data-onclick-a1="${a.patients?.id||''}" title="Care Plan (NABH CORE)" style="font-size:10px;font-weight:700;color:#7a4a00;border-color:#e8d08a;background:#fffdf0">CP</button>` : ''}
          ${canWardRound ? `<button class="icon-btn" data-onclick="openWardRoundsDrawer" data-onclick-a0="${a.id}" title="Ward Round Notes" style="font-size:10px;font-weight:700;color:#1a4a2e;border-color:#b8ddc6;background:#e8f5ee">WR</button>` : ''}
          ${canClinicalWrite ? `<button class="icon-btn" data-onclick="openDietDrawer" data-onclick-a0="${a.id}" title="Palha-Diet Indent" style="font-size:11px">🍲</button>` : ''}
          ${canPrintDischarge ? `<button class="icon-btn" data-onclick="printDischargeSummary" data-onclick-a0="${a.id}" title="Print Discharge Summary" style="font-size:11px">🖨</button>` : ''}
          ${canDischarge && canClinicalWrite ? `<button class="icon-btn" data-onclick="openOtDrawer" data-onclick-a0="${a.id}" title="OT Procedures" style="font-size:10px;font-weight:700;color:#1a4080;border-color:#a8c8f0;background:#e3f0ff">OT</button>` : ''}
          ${pkPlan ? `<button class="icon-btn" data-onclick="openPkTrackerDrawer" data-onclick-a0="${a.id}" title="Panchakarma Treatment Tracker — ${_esc(pkPlan.labels)}" style="font-size:11px;font-weight:700;color:#1a6b3a;border-color:#a8d8b8;background:#e8f5ee">🌸</button>` : ''}
          ${canOrderDischarge || (canDischarge && canRecordExit) ? `<button class="icon-btn danger" data-onclick="openDischargeDrawer" data-onclick-a0="${a.id}" title="Order Discharge / Exit" aria-label="Order discharge or record an exit">&#10006;</button>` : ''}
          ${!canDischarge && canRecordExit ? `<button class="icon-btn danger" data-onclick="openDischargeDrawer" data-onclick-a0="${a.id}" title="Record LAMA / transfer / death" aria-label="Record LAMA, transfer or death" style="font-size:10px;font-weight:700">Exit</button>` : ''}
          ${canGenerateBill ? `<button class="icon-btn" data-onclick="openGenerateBillDrawer" data-onclick-a0="${a.id}" title="Generate IPD Bill" style="font-size:10px;font-weight:700;color:#1a4a2e;border-color:#b8ddc6;background:#e8f5ee">💰</button>` : ''}
          ${canDecideOnly ? `<button class="icon-btn" data-onclick="openGenerateBillDrawer" data-onclick-a0="${a.id}" title="Charges — decide only (unpriced items, Change fee, requests; the bill is made after the lock)" aria-label="Charges — decide only" style="font-size:10px;font-weight:700;color:#7a4a00;border-color:#e8d08a;background:#fffdf0">💰</button>` : ''}
          ${BILLING_ROLES.includes(myRole) ? `<button class="icon-btn" data-onclick="openAccountDrawer" data-onclick-a0="${a.id}" title="Account — deposits, payments, receipts" style="font-size:11px">💳</button>` : ''}
          ${BILLING_ROLES.includes(myRole) && a.payer_type && a.payer_type !== 'self_pay' ? `<button class="icon-btn" data-onclick="openInsuranceDrawer" data-onclick-a0="${a.id}" title="Insurance — pre-auth, enhancements, final approval (${_esc(a.payer_type)})" style="font-size:11px">🏥</button>` : ''}
        </div>
      </td>
    </tr>`;
  }).join('');
}

// ── Admit drawer ──────────────────────────────────────────────────────────────
let _tenantDefaultInsuranceAdvance = null;
window.openDirectAdmit = () => openAdmitDrawer('direct');
window.openEmergencyAdmit = () => openAdmitDrawer('emergency');
window.openAdmitDrawer = async function(mode = 'advice') {
  _admitMode = ['advice', 'direct', 'emergency'].includes(mode) ? mode : 'advice';
  // Session 356: the route reason (direct / emergency), the payer block (not at an emergency admission -- reception
  // completes the payer / deposit later on the open admission, D11), the department / doctor pickers unlocked again
  document.getElementById('adm-route-row').hidden = _admitMode === 'advice';
  document.getElementById('adm-route-reason').value = '';
  const req = document.createElement('span');
  req.className = 'req';
  req.textContent = '*';
  document.getElementById('adm-route-label').replaceChildren(
    (_admitMode === 'emergency' ? 'Reason for the emergency admission' : 'Reason for admitting without a doctor\'s advice') + ' ', req);
  document.getElementById('adm-route-reason').placeholder = _admitMode === 'emergency'
    ? 'e.g. road traffic accident, unconscious — needs admission now' : 'e.g. on behalf of Dr X (on leave)';
  document.getElementById('adm-route-note').textContent = _admitMode === 'emergency'
    ? 'Recorded and audited. The consultant is alerted and must confirm the admission within 24 hours. Reception adds the payer / deposit later.'
    : _admitMode === 'direct' ? 'Recorded and audited (Super Admin only).' : '';
  document.getElementById('adm-payer-section').hidden = _admitMode === 'emergency';
  document.getElementById('adm-dept').disabled = false;
  document.getElementById('adm-doctor').disabled = false;
  document.getElementById('btn-admit-save').textContent = _admitMode === 'emergency' ? 'Admit (emergency)' : 'Admit Patient';
  document.getElementById('btn-admit-save').disabled = false;   // Session 381 (owner, rehearsal step 3): a drawer opens with its save button usable, even after an earlier save or a dropped connection
  _selectedPatient = null;
  _selectedVisitId = null;
  _resetErQuick(_admitMode === 'emergency' && _isCasualtyRegistrar);   // Session 358 (§274)
  _placeMlcBox(_admitMode === 'emergency');
  document.getElementById('pt-search').value = '';
  document.getElementById('patient-results').innerHTML = '';
  document.getElementById('patient-results').classList.remove('show');
  document.getElementById('spt').classList.remove('show');
  document.getElementById('spt-open-adm-warn').style.display = 'none';
  document.getElementById('search-area').style.display = '';
  document.getElementById('btn-step1-next').disabled = true;
  document.getElementById('adm-dept').value    = '';
  document.getElementById('adm-doctor').value  = '';
  document.getElementById('adm-diagnosis').value = '';
  document.getElementById('adm-notes').value   = '';
  document.getElementById('adm-diet').value    = '';
  document.getElementById('adm-bed-id').value  = '';
  document.getElementById('adm-is-mlc').checked = false;
  document.getElementById('mlc-fields').style.display = 'none';
  document.getElementById('adm-date').value    = todayLocalStr();
  document.getElementById('adm-late-reason').value = '';
  _admDateRule();
  document.getElementById('bed-picker').innerHTML = '<span class="bed-picker-empty">Select a department first</span>';
  const rateWarnEl = document.getElementById('bed-rate-warning');
  if (rateWarnEl) rateWarnEl.style.display = 'none';
  // Session 319 -- refreshed once per drawer-open, not per click (a handful of rows, cheap).
  const { data: ratedRows } = await supabase.from('fee_structures')
    .select('fee_type').eq('tenant_id', tenantId).eq('category', 'ipd')
    .eq('is_active', true).like('fee_type', 'room_%');
  _ratedBedTypes = new Set((ratedRows || []).map(r => r.fee_type.slice('room_'.length)));
  // Session 205 (cont.) -- advance payment + advice-reference reset. _currentAdvice
  // is only ever set again by the ?advice_id= boot block, AFTER this function returns.
  _currentAdvice = null;
  _counterCase = null;                                                    // Session 357
  document.getElementById('adm-bed-mismatch-field').style.display = 'none';   // Session 357c (b)
  document.getElementById('adm-bed-mismatch-reason').value = '';
  document.getElementById('adm-payer-type').disabled = false;
  document.getElementById('adm-counter-note')?.remove();
  document.getElementById('adm-advance-amount').value = '';
  document.getElementById('adm-advance-mode').value   = '';
  document.getElementById('adm-advance-reference').value = '';
  document.getElementById('adm-advance-ref-field').style.display = 'none';
  document.getElementById('adm-advice-banner').style.display = 'none';
  // Session 311 -- payer is never pre-selected, not even from an advice's suggestion.
  document.getElementById('adm-payer-type').value = '';
  document.getElementById('adm-payer-suggestion').style.display = 'none';
  document.getElementById('adm-payer-insurer-fields').style.display = 'none';
  document.getElementById('adm-pmjay-field').style.display = 'none';
  document.getElementById('adm-insurer-name').value = '';
  document.getElementById('adm-tpa-name').value = '';
  document.getElementById('adm-policy-number').value = '';
  document.getElementById('adm-member-id').value = '';
  document.getElementById('adm-pmjay-code').value = '';
  document.querySelectorAll('input[name="adm-cashless"]').forEach(r => r.checked = false);
  // Session 312 -- advance block reset to its default (self_pay-shaped) state; onPayerTypeChange
  // re-adjusts it the moment a payer is actually picked.
  document.getElementById('adm-advance-fields').style.display = '';
  document.getElementById('adm-advance-scheme-note').style.display = 'none';
  document.getElementById('adm-advance-required-note').textContent = '(required to admit)';
  document.getElementById('adm-advance-amount-label').innerHTML = 'Advance Collected <span class="req">*</span>';
  document.getElementById('adm-advance-mode-label').innerHTML = 'Payment Mode <span class="req">*</span>';
  _populateDoctorSelect(); // reset to "select department first" state
  goStep(1);
  document.getElementById('admit-overlay').classList.add('open');

  const { data: t } = await supabase.from('tenants').select('ipd_default_advance_insurance').eq('id', tenantId).maybeSingle();
  _tenantDefaultInsuranceAdvance = t?.ipd_default_advance_insurance ?? null;
};

window.closeAdmitDrawer = function() {
  document.getElementById('admit-overlay').classList.remove('open');
};

// Session 303 -- the reference field only means anything for a non-cash mode
// (it's what the advance's ledger receipt is matched against later).
window.onAdvanceModeChange = function(mode) {
  const field = document.getElementById('adm-advance-ref-field');
  field.style.display = mode && mode !== 'cash' ? '' : 'none';
  if (!mode || mode === 'cash') document.getElementById('adm-advance-reference').value = '';
};

const ADVANCE_SCHEME_PAYERS = ['pmjay','cghs','echs','esi']; // never asked, always ₹0
// Session 357c (a, owner decision 24 Oct 2026): insurance / corporate need a deposit > ₹0 too (or a waiver); the tenant's flat amount
// (if set) is pre-filled, as before
const ADVANCE_INSURANCE_PAYERS = ['insurance','corporate'];

// Session 311/312 -- shows the insurer/scheme fields for any non-self-pay payer, the
// PM-JAY package field only for that one scheme, and (312) adjusts the Advance block's
// requiredness by payer type: self_pay required, insurance/corporate optional (prefilled
// from the tenant default if one is configured), pmjay/cghs/echs/esi hidden and forced ₹0.
// create_ipd_admission() enforces the same rules server-side (see sql/session312_*.sql).
window.onPayerTypeChange = function(val) {
  const showInsurer = !!val && val !== 'self_pay';
  document.getElementById('adm-payer-insurer-fields').style.display = showInsurer ? '' : 'none';
  document.getElementById('adm-pmjay-field').style.display = val === 'pmjay' ? '' : 'none';
  if (!showInsurer) {
    document.getElementById('adm-insurer-name').value = '';
    document.getElementById('adm-tpa-name').value = '';
    document.getElementById('adm-policy-number').value = '';
    document.getElementById('adm-member-id').value = '';
    document.getElementById('adm-pmjay-code').value = '';
  }

  const isScheme = ADVANCE_SCHEME_PAYERS.includes(val);
  // Session 313 -- a scheme payer is cashless by definition (server forces it); the choice
  // is only meaningful for insurance/corporate, so it's hidden (not just unrequired) here.
  document.getElementById('adm-cashless-field').style.display = (showInsurer && !isScheme) ? '' : 'none';
  if (!showInsurer || isScheme) document.querySelectorAll('input[name="adm-cashless"]').forEach(r => r.checked = false);


  const isInsurance = ADVANCE_INSURANCE_PAYERS.includes(val);
  document.getElementById('adm-advance-fields').style.display = isScheme ? 'none' : '';
  document.getElementById('adm-advance-scheme-note').style.display = isScheme ? '' : 'none';
  document.getElementById('adm-advance-required-note').textContent = isScheme
    ? '(not applicable)' : isInsurance ? '(required to admit — the insurance deposit, or a waiver)' : '(required to admit)';
  document.getElementById('adm-advance-amount-label').innerHTML = 'Advance Collected <span class="req">*</span>';
  document.getElementById('adm-advance-mode-label').innerHTML = 'Payment Mode <span class="req">*</span>';
  if (isScheme) {
    document.getElementById('adm-advance-amount').value = '';
    document.getElementById('adm-advance-mode').value = '';
    onAdvanceModeChange('');
  } else if (isInsurance && !document.getElementById('adm-advance-amount').value && _tenantDefaultInsuranceAdvance) {
    document.getElementById('adm-advance-amount').value = _tenantDefaultInsuranceAdvance;
  }
};

window.goStep = function(n) {
  n = Number(n);
  if (n === 2 && !_selectedPatient) return;

  [1,2].forEach(i => {
    document.getElementById(`step-${i}`).classList.toggle('active', i === n);
    document.getElementById(`step-lbl-${i}`).className = 'step' + (i === n ? ' active' : i < n ? ' done' : '');
  });

  document.getElementById('btn-admit-back').style.display  = n === 2 ? '' : 'none';
  // Session 205 (cont.): the drawer itself stays open to doctor/nurse for viewing
  // context (bed availability, etc.), but the actual save action is now reception/
  // admin only -- matches the RLS INSERT gate (_ipd_admissions_insert_ok()) and the
  // create_ipd_admission() RPC's own server-side check. A clear note, not a silent
  // disable.
  const canAdmit = n === 2 && _canSaveInMode();   // Session 356: per admission route
  document.getElementById('btn-admit-save').style.display  = canAdmit ? '' : 'none';
  document.getElementById('admit-role-note').style.display = (n === 2 && !canAdmit) ? '' : 'none';
  document.getElementById('admit-role-note').textContent = _admitMode === 'emergency'   // Session 358: the EMO registers, the RMO / CMO admits
    ? 'The emergency admission is made by the RMO / CMO / EMO on duty — they find the registered patient by UHID or name.'
    : 'Only reception or admin can complete an admission.';

  if (n === 2 && _selectedPatient) {
    document.getElementById('spt2-name').textContent = _selectedPatient.name;
    const meta = [_selectedPatient.phone, _selectedPatient.gender, _selectedPatient.age ? _selectedPatient.age+'y' : ''].filter(Boolean).join(' · ');
    document.getElementById('spt2-meta').textContent = meta;
    _showMovedDeposit(_selectedPatient.id);   // Session 396 T1b-2 (F28)
  }
};

// Session 396 T1b-2 (F28, owner D20): the free OPD treatment deposit that this admission moves across counts as its deposit (the server
// decides at admission; this only tells the counter). Hidden when nothing moves or the role may not see it.
async function _showMovedDeposit(patientId) {
  const note = document.getElementById('adm-moved-deposit-note');
  if (!note) return;
  note.style.display = 'none'; note.textContent = '';
  const { data, error } = await supabase.rpc('treatment_deposit_to_move', { p_patient: patientId });
  if (error || !(Number(data) > 0)) return;
  note.textContent = `₹${Number(data).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} will move from the OPD treatment deposit — it counts as the deposit (no new advance is needed for it).`;
  note.style.display = '';
}

// ── Patient search ─────────────────────────────────────────────────────────────
window.onPatientSearch = function(val) {
  clearTimeout(_searchTimer);
  if (val.length < 2) {
    document.getElementById('patient-results').classList.remove('show');
    return;
  }
  document.getElementById('search-spinner').classList.add('show');
  _searchTimer = setTimeout(() => _doSearch(val), 350);
};

let _ptSearchResults = [];

async function _doSearch(val) {
  const isPhone = /^\d+$/.test(val.trim());
  let query = supabase.from('patients').select('id,name,uhid,phone,abha_number,age,gender,is_unidentified,registration_incomplete').eq('tenant_id', tenantId).limit(8);
  if (isPhone) query = query.ilike('phone', val + '%');
  else         query = query.ilike('name', '%' + val + '%');

  const { data } = await query;
  document.getElementById('search-spinner').classList.remove('show');
  const res = document.getElementById('patient-results');

  if (!data || !data.length) {
    res.innerHTML = `<div style="font-size:12px;color:var(--text-muted);padding:6px 0">No patients found. Register at Reception first.</div>`;
    res.classList.add('show');
    return;
  }

  _ptSearchResults = data;
  res.innerHTML = data.map(p => {
    const meta = [p.uhid, p.phone, p.gender, p.age ? p.age+'y' : '', p.abha_number ? 'ABHA' : '',
      p.is_unidentified ? 'Unidentified patient' : '', p.registration_incomplete ? 'Registration incomplete' : ''].filter(Boolean).join(' · ');   // Session 358
    return `<div class="patient-result-item" data-onclick="selectPatientById" data-onclick-a0="${p.id}">
      <div class="pr-name">${_esc(p.name)}</div>
      <div class="pr-meta">${_esc(meta)}</div>
    </div>`;
  }).join('');
  res.classList.add('show');
}

window.selectPatientById = function(id) {
  const p = _ptSearchResults.find(r => r.id === id);
  if (p) selectPatient(p);
};

window.selectPatient = function(p, visitId, emergencyCaseId) {
  _selectedPatient = p;
  _setEmergencyCase(emergencyCaseId || null);   // Session 358: a searched patient has no casualty register entry yet
  _selectedVisitId = visitId || null; // only the explicit doctor.html handoff visit -- never a guessed one
  document.getElementById('spt-name').textContent = p.name;
  const meta = [p.phone, p.gender, p.age ? p.age+'y' : ''].filter(Boolean).join(' · ');
  document.getElementById('spt-meta').textContent = meta;
  document.getElementById('spt').classList.add('show');
  document.getElementById('search-area').style.display = 'none';
  document.getElementById('patient-results').classList.remove('show');
  document.getElementById('btn-step1-next').disabled = false;
  _prefillAdmissionDiagnosis(p.id, visitId);
  _checkOpenAdmissionWarning(p.id);
  if (_admitMode === 'emergency' && !emergencyCaseId) _findOpenCasualtyEntry(p.id);   // Session 358 (§274)
};

// Session 358 (§274, Q11): a patient registered in casualty (e.g. by the EMO) and found by search -- the admission uses that open
// register entry (and its MLC) instead of making a second one. The server checks it again (create_emergency_admission).
async function _findOpenCasualtyEntry(patientId) {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data } = await supabase.from('emergency_cases').select('id').eq('tenant_id', tenantId).eq('patient_id', patientId)
    .eq('status', 'active').is('superseded_by', null).gte('arrival_time', since).order('arrival_time', { ascending: false }).limit(1);
  if (_selectedPatient?.id === patientId && data?.length) _setEmergencyCase(data[0].id);
}

// Surfaces the same open-admission check saveAdmission() enforces, but at patient-selection
// time -- so front-desk staff learn a patient is already admitted before filling in the whole
// form, not only after clicking Admit. saveAdmission()'s own fresh DB check is the real gate;
// this is just earlier, friendlier feedback.
async function _checkOpenAdmissionWarning(patientId) {
  const warn = document.getElementById('spt-open-adm-warn');
  warn.style.display = 'none';
  const { data: openAdms } = await supabase.from('ipd_admissions')
    .select('id, beds(bed_number)')
    .eq('tenant_id', tenantId).eq('patient_id', patientId)
    .neq('status', 'discharged');
  if (_selectedPatient?.id !== patientId) return; // selection changed while this was in flight
  if (openAdms && openAdms.length) {
    const bedLabel = openAdms[0].beds?.bed_number || 'a bed';
    warn.textContent = `⚠ This patient already has an open IPD admission (${bedLabel}). Discharge that admission first — a new one can't be created until then.`;
    warn.style.display = 'block';
    document.getElementById('btn-step1-next').disabled = true;
  }
}

// Pre-fills the Admission Order's diagnosis field from the patient's consultation record --
// editable afterward, never forced -- so a diagnosis the doctor already documented doesn't
// have to be retyped from scratch by whoever runs the Admit Patient flow. Prefers the exact
// visit that triggered admission (doctor.html's "Open IPD Admission" link passes ?visit_id=);
// falls back to the patient's most recent visit for a plain manual search-and-admit.
async function _prefillAdmissionDiagnosis(patientId, visitId) {
  document.getElementById('adm-diagnosis').value = '';
  let targetVisitId = visitId || null;
  if (!targetVisitId) {
    const { data: recentVisit } = await supabase.from('visits')
      .select('id').eq('tenant_id', tenantId).eq('patient_id', patientId)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    targetVisitId = recentVisit?.id || null;
  }
  if (!targetVisitId) return;
  const { data: notes } = await supabase.from('consultation_notes')
    .select('ayurveda_diagnosis, modern_diagnosis, diagnosis_namc_label, diagnosis_namc_code, diagnosis_icd10_label')
    .eq('visit_id', targetVisitId).maybeSingle();
  if (notes) await attachNamasteLabels(supabase, [notes]);   // A2a §840: the readable NAMASTE name, never the raw term
  const dx = ayurvedaDiagnosisText(notes) || notes?._namc?.text || notes?.diagnosis_namc_label || notes?.modern_diagnosis || notes?.diagnosis_icd10_label || '';
  // Only fill if the field is still empty -- a user who already started typing (or a second,
  // slower-resolving call) should never have their own entry silently clobbered.
  if (dx && !document.getElementById('adm-diagnosis').value.trim()) {
    document.getElementById('adm-diagnosis').value = dx;
  }
}

window.clearPatientSelection = function() {
  _selectedPatient = null;
  _selectedVisitId = null;
  _setEmergencyCase(null);
  document.getElementById('spt').classList.remove('show');
  document.getElementById('spt-open-adm-warn').style.display = 'none';
  document.getElementById('search-area').style.display = '';
  document.getElementById('pt-search').value = '';
  document.getElementById('patient-results').classList.remove('show');
  document.getElementById('btn-step1-next').disabled = true;
};

// ── Session 358 (TODO §274): casualty quick registration in the emergency panel ──────────────────────────────
// The SERVER registers (quick_register_emergency_patient: UHID, the "Unknown Male ~40 y (DD-MM HH:MM arrival)" name, the casualty /
// MLC register entry); the page only collects the minimum (owner Q10) and names the missing field first.
const _erqVal = id => document.getElementById(id).value.trim();
function _resetErQuick(show) {
  document.getElementById('er-quick-wrap').hidden = !show;
  document.getElementById('er-quick-form').hidden = true;
  document.getElementById('btn-er-quick-toggle').setAttribute('aria-expanded', 'false');
  document.getElementById('pt-search-note').textContent = show
    ? 'Not registered yet? Use "+ New casualty patient" below.' : 'New patients should be registered at Reception first.';
  ['erq-f1', 'erq-f3', 'erq-f4', 'erq-f5', 'erq-f6', 'erq-f7', 'erq-f8', 'erq-m1', 'erq-m2', 'erq-m5'].forEach(id => { document.getElementById(id).value = ''; });
  ['erq-f2', 'erq-m3', 'erq-m4'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('erq-u0').checked = false;
  document.getElementById('erq-m0').checked = false;
  window.toggleErqUnid(false); window.toggleErqMlc(false); window.toggleErqPoliceTime('');
  document.getElementById('erq-status').textContent = '';
  const erqBtn = document.getElementById('btn-erq-save'); erqBtn.disabled = false; erqBtn.textContent = 'Register → UHID';   // Session 381 (owner, rehearsal step 3): a drawer opens with its save button usable, even after an earlier save or a dropped connection
  _setEmergencyCase(null);
}
window.toggleErQuick = function() {
  const form = document.getElementById('er-quick-form');
  form.hidden = !form.hidden;
  document.getElementById('btn-er-quick-toggle').setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) document.getElementById('erq-m0').focus();
};
window.toggleErqUnid = function(on) {
  document.getElementById('erq-f1-row').hidden = !!on;
  if (on) document.getElementById('erq-f1').value = '';
};
window.toggleErqMlc = function(on) {
  document.getElementById('erq-mlc-fields').style.display = on ? 'grid' : 'none';
  document.getElementById('erq-f6-req').hidden = !on;
};
window.toggleErqPoliceTime = function(v) { document.getElementById('erq-m5-row').hidden = v !== 'yes'; };
// the MLC block at the top of step 2 in an emergency admission (owner §274), in its old place otherwise
function _placeMlcBox(top) {
  const box = document.getElementById('mlc-box'), note = document.getElementById('mlc-from-case-note');
  if (top) { const anchor = document.getElementById('adm-advice-banner'); anchor.before(note, box); }
  else { document.getElementById('mlc-home').after(note, box); }
}
function _setEmergencyCase(caseId) {
  _emergencyCaseId = caseId;
  document.getElementById('mlc-box').hidden = !!caseId;
  const note = document.getElementById('mlc-from-case-note');
  note.hidden = !caseId;
  note.textContent = caseId ? '⚖ The MLC details were recorded at the casualty registration — they come from that register entry.' : '';
}
window.saveErQuick = async function() {
  const status = document.getElementById('erq-status');
  const unid = document.getElementById('erq-u0').checked, mlc = document.getElementById('erq-m0').checked;
  const age = _erqVal('erq-f3'), police = document.getElementById('erq-m4').value;
  const miss = (id, msg) => { status.textContent = msg; const el = document.getElementById(id); el.setAttribute('aria-invalid', 'true'); el.focus(); return false; };
  ['erq-f1', 'erq-f2', 'erq-f3', 'erq-f4', 'erq-f6', 'erq-m4', 'erq-m5'].forEach(id => document.getElementById(id).removeAttribute('aria-invalid'));
  if (!unid && _erqVal('erq-f1').length < 2) return miss('erq-f1', 'Enter the patient\'s name, or tick "Unidentified patient".');
  if (!document.getElementById('erq-f2').value) return miss('erq-f2', 'Choose the sex.');
  if (age === '' || Number(age) < 0 || Number(age) > 120) return miss('erq-f3', 'Enter the approximate age (0 to 120 years).');
  if (_erqVal('erq-f4').length < 2) return miss('erq-f4', 'Enter the chief complaint.');
  if (mlc && _erqVal('erq-f6').length < 2) return miss('erq-f6', 'A medico-legal case needs the name of the person who brought the patient.');
  if (mlc && !police) return miss('erq-m4', 'A medico-legal case: record whether the police were informed (yes / no).');
  if (mlc && police === 'yes' && !document.getElementById('erq-m5').value) return miss('erq-m5', 'Enter the time the police were informed.');
  status.textContent = '';
  const btn = document.getElementById('btn-erq-save');
  btn.disabled = true; btn.textContent = 'Registering…';
  const { data, error } = await supabase.rpc('quick_register_emergency_patient', {
    p_unidentified: unid, p_name: unid ? null : _erqVal('erq-f1'), p_gender: document.getElementById('erq-f2').value,
    p_age_years: Number(age), p_chief_complaint: _erqVal('erq-f4'), p_phone: _erqVal('erq-f5') || null,
    p_brought_by: _erqVal('erq-f6') || null, p_brought_by_phone: _erqVal('erq-f8') || null, p_brought_by_relation: _erqVal('erq-f7') || null,
    p_is_mlc: mlc, p_mlc_number: mlc ? (_erqVal('erq-m1') || null) : null, p_mlc_police_station: mlc ? (_erqVal('erq-m2') || null) : null,
    p_mlc_nature: mlc ? (document.getElementById('erq-m3').value || null) : null,
    p_mlc_police_intimated: mlc ? police === 'yes' : null,
    p_mlc_intimation_at: mlc && police === 'yes' ? new Date(document.getElementById('erq-m5').value).toISOString() : null,
  });
  btn.disabled = false; btn.textContent = 'Register → UHID';
  if (error || !data?.patient_id) { status.textContent = safeErrorMessage(error, 'The patient could not be registered.'); return; }
  document.getElementById('er-quick-form').hidden = true;
  document.getElementById('btn-er-quick-toggle').setAttribute('aria-expanded', 'false');
  window.selectPatient({ id: data.patient_id, name: data.name, uhid: data.uhid, gender: document.getElementById('erq-f2').value, age: Number(age),
                         phone: _erqVal('erq-f5') || null }, null, data.emergency_case_id);
  document.getElementById('spt-meta').textContent = `UHID ${data.uhid} · registration incomplete (reception completes it later)`;
  if (!document.getElementById('adm-route-reason').value) document.getElementById('adm-route-reason').value = _erqVal('erq-f4');
  _alert('success', `Registered: ${data.name} — UHID ${data.uhid}. Casualty register entry No. ${data.entry_no}.`);
};

// ── Bed picker ────────────────────────────────────────────────────────────────
// Session 357c (b, Q3): does the bed fit the doctor's room type preference (js/config/roomTypes.js = the server's mapping)?
function _bedMismatch(bedId) {
  const pref = _admitMode === 'advice' ? (_currentAdvice?.room_type_preference || '') : '';
  const bed = _allBeds.find(b => b.id === bedId);
  if (!pref || !bed || bedMatchesRoomPref(bed.bed_type, pref)) return null;
  return { advised: roomTypeLabel(pref), bed: bedTypeLabel(bed.bed_type) };
}
function _showBedMismatch(bedId) {
  const field = document.getElementById('adm-bed-mismatch-field');
  const m = bedId ? _bedMismatch(bedId) : null;
  field.style.display = m ? '' : 'none';
  if (!m) { document.getElementById('adm-bed-mismatch-reason').value = ''; return; }
  document.getElementById('adm-bed-mismatch-note').textContent =
    `⚠ The doctor advised ${m.advised} — this is a ${m.bed} bed. Give the reason for the different bed (required; it is recorded and sent to the doctor).`;
}

// Session 393 B-bed (D12): the server refused the chosen bed because it was taken or became unavailable meanwhile (another counter,
// a stale list) -- re-read the beds and rebuild the picker so that bed disappears; every other field of the form stays as typed.
async function _refreshBedsAfterRefusal(err) {
  if (!/^Bed .+ is (already occupied|not available)/.test(err?.message || '')) return;
  const { data } = await supabase.from('beds').select('id,bed_number,ward_name,bed_type,department_id,is_pg_allocated,status')
    .eq('tenant_id', getCurrentTenantId()).order('bed_number');
  if (data) { _allBeds = data; loadVacantBeds(); }
}

window.loadVacantBeds = function() {
  const deptId  = document.getElementById('adm-dept').value;
  const picker  = document.getElementById('bed-picker');
  document.getElementById('adm-bed-id').value = '';
  _showBedMismatch(null);   // Session 357c (b)

  // Filter doctors by department (NCISM §7 authorised consultants)
  _filterDoctorsByDept(deptId);

  if (!deptId) {
    picker.innerHTML = '<span class="bed-picker-empty">Select a department first</span>';
    return;
  }

  // Session 179 Piece 2 real design fix: hospital wards are physically SHARED across
  // departments (see bed-admin.js's Session 179 Piece 1 -- a department's "bed share" is a
  // planning/NCISM ratio, not a physical partition). This picker used to only ever show a
  // department its OWN tagged beds (`b.department_id === deptId`), silently hiding real vacant
  // beds in the very same physical room just because Quick Setup happened to allocate them to
  // a different department. Now shows every vacant bed in any (bed_type, ward_name) cell this
  // department actually participates in -- confirmed via Piece 1's SAME cell-identity
  // definition, so the two features agree on what "the same physical ward" means. Own beds
  // sort first/primary; another department's beds in the same shared ward are still pickable
  // (real overflow admission) but visually flagged and confirmed via pickBed()'s warning --
  // never silently blocked, per Dr. Venkatesh's explicit "allow with a clear warning" call.
  const ownCells = new Set(
    _allBeds.filter(b => b.department_id === deptId).map(b => `${b.bed_type}|${b.ward_name || ''}`)
  );
  let vacant = _allBeds.filter(b => b.status === 'vacant' &&
    (b.department_id === deptId || ownCells.has(`${b.bed_type}|${b.ward_name || ''}`)));

  // TODO_LATER §54 real fix, done alongside Piece 2 since both touch this exact function:
  // hard-block a clear gender mismatch -- male_general/female_general wards are physically
  // gender-segregated; every other bed_type (twin_sharing/private/deluxe/dormitory/etc.) has
  // no gender implication and is unaffected. A patient with gender 'other' or no gender on
  // file is never blocked here -- there's no defensible hard rule for either case, left to
  // staff judgement instead, matching the confirmed design (never rely on hiding alone without
  // a visible reason -- the empty/note states below always say why a bed is missing).
  // Real finding checking this live: patients.gender isn't stored consistently across the
  // platform -- reception.html's own form writes 'male'/'female', but ABDM-verified patients
  // (Scan & Share / ABHA enrollment) can arrive as single-letter 'M'/'F' instead. Normalizing
  // both to 'male'/'female' here so neither source silently skips the check.
  const genderRaw = (_selectedPatient?.gender || '').trim().toLowerCase();
  const patGender = genderRaw === 'm' ? 'male' : genderRaw === 'f' ? 'female' : genderRaw;
  let hiddenForGender = 0;
  if (patGender === 'male' || patGender === 'female') {
    const before = vacant.length;
    vacant = vacant.filter(b => {
      if (b.bed_type === 'male_general')   return patGender === 'male';
      if (b.bed_type === 'female_general') return patGender === 'female';
      return true;
    });
    hiddenForGender = before - vacant.length;
  }
  const genderNote = hiddenForGender
    ? `${hiddenForGender} bed${hiddenForGender === 1 ? '' : 's'} hidden — gender-segregated ward`
    : '';

  // Zone-exhaustion fallback (real SDM finding, live with Dr. Venkatesh): the same-zone `vacant`
  // list above already excludes anything not literally status='vacant' -- occupied, maintenance,
  // reserved all fall out the same way, so "own zone exhausted" naturally covers maintenance too,
  // no separate check needed. Only engages when the own-zone list above is TRULY empty (never as
  // a general free-for-all) -- offers every OTHER vacant bed tenant-wide as a last-resort, more
  // strongly flagged (🔷 purple, not 🔶 orange) than the existing same-zone overflow above, since
  // this crosses a real physical zone boundary, not just a department line within one ward.
  let crossZone = false;
  if (!vacant.length) {
    const ownWardNames = new Set(
      _allBeds.filter(b => b.department_id === deptId).map(b => b.ward_name || '')
    );
    vacant = _allBeds.filter(b => b.status === 'vacant' && !ownWardNames.has(b.ward_name || ''));
    if (patGender === 'male' || patGender === 'female') {
      vacant = vacant.filter(b => {
        if (b.bed_type === 'male_general')   return patGender === 'male';
        if (b.bed_type === 'female_general') return patGender === 'female';
        return true;
      });
    }
    crossZone = true;
  }

  if (!vacant.length) {
    picker.innerHTML = `<span class="bed-picker-empty">No vacant beds anywhere in this hospital${genderNote ? ` (${genderNote})` : ''}</span>`;
    return;
  }

  vacant = [...vacant].sort((a, b) =>
    (a.department_id === deptId ? 0 : 1) - (b.department_id === deptId ? 0 : 1) ||
    a.bed_number.localeCompare(b.bed_number, undefined, { numeric: true, sensitivity: 'base' }));

  const deptNameById = Object.fromEntries(_depts.map(d => [d.id, d.name]));

  const crossZoneNote = crossZone
    ? `<div class="bed-picker-note">No vacant beds remain in this department's usual ward(s) — showing vacant beds from elsewhere in the hospital as last-resort overflow.</div>`
    : '';

  picker.innerHTML = crossZoneNote + (genderNote ? `<div class="bed-picker-note">${_esc(genderNote)}</div>` : '') +
    vacant.map(b => {
    const isPk       = b.bed_type === 'pk_treatment';
    const isOverflow = b.department_id !== deptId;
    const typeLabel  = bedTypeLabel(b.bed_type);
    const ownerName  = isOverflow ? (deptNameById[b.department_id] || 'another department') : '';
    const flagClass  = crossZone ? ' crosszone' : (isOverflow ? ' overflow' : '');
    const advisedPref = _admitMode === 'advice' ? (_currentAdvice?.room_type_preference || '') : '';   // Session 357c (b)
    const mismatch   = !!advisedPref && !bedMatchesRoomPref(b.bed_type, advisedPref);
    return `<div class="bed-option${isPk ? ' pk' : ''}${flagClass}" data-id="${b.id}"
      data-onclick="pickBed" data-onclick-a0="@this" data-onclick-a1="${b.id}" data-onclick-a2="${isOverflow ? '1' : '0'}" data-onclick-a3="${_esc(ownerName)}" data-onclick-a4="${crossZone ? '1' : '0'}"
      title="${_esc(b.bed_number)}${b.ward_name ? ' — ' + _esc(b.ward_name) : ''} — ${_esc(typeLabel)}${isOverflow ? ' — allocated to ' + _esc(ownerName) : ''}${crossZone ? ' — cross-zone overflow' : ''}">
      ${b.ward_name ? '<span style="font-size:9px;font-weight:400;display:block">'+_esc(b.ward_name)+'</span>' : ''}
      ${_esc(b.bed_number)}
      <span style="font-size:8.5px;font-weight:500;display:block;opacity:.8">${_esc(typeLabel)}</span>
      ${mismatch ? `<span class="bed-mismatch" style="font-size:8.5px;font-weight:700;display:block;color:var(--orange)">⚠ Doctor advised: ${_esc(roomTypeLabel(advisedPref))}</span>` : ''}
      ${crossZone ? `<span style="font-size:8.5px;font-weight:700;display:block;color:var(--purple)">🔷 ${_esc(ownerName)}'s bed — other zone</span>`
        : isOverflow ? `<span style="font-size:8.5px;font-weight:700;display:block;color:var(--orange)">🔶 ${_esc(ownerName)}'s bed</span>` : ''}
    </div>`;
  }).join('');
};

window.pickBed = function(el, bedId, isOverflow, ownerName, crossZone) {
  // Session 179 Piece 2: overflow (a bed allocated to a different department, in the same
  // physically shared ward) is allowed, never silently blocked -- but confirmed once, clearly,
  // so it's a deliberate choice and not an accidental click. Bed Matrix separately shows the
  // resulting cross-department occupancy as a standing visual flag (bed-admin.js's renderBeds()).
  //
  // Zone-exhaustion fallback: a cross-zone pick (own zone had zero vacant beds) gets its own,
  // stronger warning -- this isn't two departments quietly sharing one physical ward anymore,
  // it's genuinely crossing the Medical/Surgical zone boundary because the home zone ran out.
  if (crossZone === '1') {
    const deptSelName = document.getElementById('adm-dept').selectedOptions?.[0]?.textContent || 'this department';
    const ok = confirm(`No vacant beds remain in ${deptSelName}'s usual ward(s).\n\nThis bed belongs to ${ownerName} elsewhere in the hospital -- admitting here is allowed as a last-resort overflow, and will show as a cross-zone occupancy on the Bed Matrix. Continue?`);
    if (!ok) return;
  } else if (isOverflow === '1') {
    const deptSelName = document.getElementById('adm-dept').selectedOptions?.[0]?.textContent || 'this department';
    const ok = confirm(`This bed is allocated to ${ownerName}, not ${deptSelName}.\n\nWards are physically shared -- admitting here is allowed, and will show as a cross-department occupancy on the Bed Matrix. Continue?`);
    if (!ok) return;
  }
  document.querySelectorAll('.bed-option').forEach(o => o.classList.remove('selected'));
  el.classList.add('selected');
  document.getElementById('adm-bed-id').value = bedId;
  _showBedMismatch(bedId);   // Session 357c (b)

  // Session 319 -- non-blocking heads-up only; admission proceeds either way. The real
  // gate is at Generate Bill time (computeRoomTariff()'s own hard error), same as today.
  const rateWarnEl = document.getElementById('bed-rate-warning');
  if (rateWarnEl) {
    const bed = _allBeds.find(b => b.id === bedId);
    const missing = bed && !_ratedBedTypes.has(bed.bed_type);
    rateWarnEl.style.display = missing ? '' : 'none';
    if (missing) {
      rateWarnEl.textContent = `⚠ No room tariff configured for "${bedTypeLabel(bed.bed_type)}" yet — billing will be blocked until fee-admin.html (Administration → IPD Room Tariff) adds a rate.`;
    }
  }
};

// ── Save admission ─────────────────────────────────────────────────────────────
window.toggleMlcFields = function(show) {
  const el = document.getElementById('mlc-fields');
  if (el) el.style.display = show ? 'grid' : 'none';
};

// Session 205 (cont.): rewritten to call the create_ipd_admission() RPC instead of
// raw multi-step inserts -- the open-admission guard, bed-occupied update, visit
// completion, consent-record insert, and (new) advice-conversion all now happen
// atomically server-side, with a real role check (receptionist/super_admin/
// dept_admin only) as defense-in-depth alongside the RLS INSERT policy. See
// sql/session205_admission_advice.sql.
window.saveAdmission = async function() {
  if (!_selectedPatient) { _alert('error','Select a patient first.'); return; }
  if (!_canSaveInMode()) {
    _alert('error', _admitMode === 'emergency' ? 'Only the RMO / CMO makes an emergency admission.'
      : _admitMode === 'direct' ? 'Only the Super Admin can admit without a doctor\'s advice.' : 'Only reception or admin can complete an admission.');
    return;
  }
  if (_admitMode === 'emergency') { await _saveEmergencyAdmission(); return; }
  if (_admitMode === 'advice' && !_currentAdvice) { _alert('error', 'Open the admission from Reception → 🛏️ Admission Requests (a doctor\'s advice).'); return; }
  const routeReason = document.getElementById('adm-route-reason').value.trim();
  if (_admitMode === 'direct' && routeReason.length < 5) { _alert('error', 'Give the reason for admitting without a doctor\'s advice (at least 5 characters).'); return; }
  const deptId    = document.getElementById('adm-dept').value;
  const bedId     = document.getElementById('adm-bed-id').value;
  const doctorId  = document.getElementById('adm-doctor').value;
  const diagnosis = document.getElementById('adm-diagnosis').value.trim();
  const admDate   = document.getElementById('adm-date').value;
  const lateReason = _admDateRule() === 'late' ? document.getElementById('adm-late-reason').value.trim() : '';
  const diet      = document.getElementById('adm-diet').value;
  const notes     = document.getElementById('adm-notes').value.trim();
  const isMlc     = document.getElementById('adm-is-mlc').checked;
  const advanceAmount = document.getElementById('adm-advance-amount').value;
  const advanceMode   = document.getElementById('adm-advance-mode').value;
  const advanceRef    = document.getElementById('adm-advance-reference').value.trim();
  // Session 311 -- payer is required, no default; the RPC refuses without it too,
  // this is just the same check surfaced earlier as a clear client-side message.
  const payerType      = document.getElementById('adm-payer-type').value;
  const insurerName    = document.getElementById('adm-insurer-name').value.trim();
  const tpaName        = document.getElementById('adm-tpa-name').value.trim();
  const policyNumber   = document.getElementById('adm-policy-number').value.trim();
  const memberId       = document.getElementById('adm-member-id').value.trim();
  const pmjayCode      = document.getElementById('adm-pmjay-code').value.trim();
  // Session 312 fix -- was a checkbox defaulting to false with no explicit choice; now a
  // required radio pair (mirrors create_ipd_admission's own new required-choice rule).
  const cashlessValue  = _radioValue('adm-cashless');

  const isSchemePayer = ADVANCE_SCHEME_PAYERS.includes(payerType);

  if (!deptId)   { _alert('error','Select a department.'); return; }
  if (!bedId)    { _alert('error','Select a bed.'); return; }
  if (!doctorId) { _alert('error','Select an admitting doctor.'); return; }
  if (!admDate)  { _alert('error','Enter admission date.'); return; }
  const dateRule = _admDateRule();
  if (dateRule === 'future') { _alert('error','The admission date cannot be in the future.'); return; }
  if (dateRule === 'old') { _alert('error','The admission date is more than 3 days back. Only the Super Admin can record a late admission, with a reason.'); return; }
  if (dateRule === 'late' && lateReason.length < 5) { _alert('error','Give a reason for the late admission entry (at least 5 characters).'); return; }
  if (!payerType) { _alert('error','Select a payer type.'); return; }
  // Session 313 -- a scheme payer never asks this (server forces cashless=true); only
  // insurance/corporate genuinely need the explicit choice.
  if (payerType !== 'self_pay' && !isSchemePayer && !cashlessValue && !_counterCase) { _alert('error','Choose Cashless or Reimbursement.'); return; }

  // Session 312 -- not asked at all (forced ₹0) for pmjay/cghs/echs/esi. Session 357c (a): self-pay, insurance and corporate need a
  // deposit > ₹0 from an advice (or a waiver) -- checked below; the server decides the same.
  const effectiveAdvance = isSchemePayer ? 0 : (advanceAmount === '' ? 0 : Number(advanceAmount));
  if (payerType === 'self_pay' && (advanceAmount === '' || Number(advanceAmount) < 0)) {
    _alert('error','Enter the advance amount collected.'); return;
  }
  // Session 357 (D5): from an advice, a self-pay deposit must be more than ₹0 unless it was waived (the server decides the same);
  // the Super Admin's own admission without an advice with ₹0 counts as the Super Admin's waiver, with the reason above
  if (payerType === 'self_pay' && _admitMode === 'advice' && effectiveAdvance <= 0 && !_currentAdvice?.deposit_waived_at) {
    _alert('error', 'A self-pay admission needs a deposit of more than ₹0. Only the Finance Manager, the Medical Superintendent or the Super Admin can waive it, with a reason (Reception → 🛏️ Admission Requests → Waive deposit).');
    return;
  }
  // Session 357c (a): insurance / corporate the same (owner decision 24 Oct 2026)
  if (ADVANCE_INSURANCE_PAYERS.includes(payerType) && _admitMode === 'advice' && effectiveAdvance <= 0 && !_currentAdvice?.deposit_waived_at) {
    _alert('error', 'An admission needs a deposit of more than ₹0, or a waiver by the Finance Manager / Medical Superintendent / Super Admin (Reception → 🛏️ Admission Requests → Waive deposit).');
    return;
  }
  // Session 357c (b, Q3): a bed of another type than the doctor's room type preference needs a reason (the server checks the same)
  const bedMismatch = _bedMismatch(bedId);
  const mismatchReason = document.getElementById('adm-bed-mismatch-reason').value.trim();
  if (bedMismatch && mismatchReason.length < 5) {
    _alert('error', `The doctor advised ${bedMismatch.advised} but this is a ${bedMismatch.bed} bed. Give the reason for the different bed (at least 5 characters).`);
    document.getElementById('adm-bed-mismatch-reason').focus();
    return;
  }
  if (!isSchemePayer && effectiveAdvance < 0) { _alert('error','Advance amount cannot be negative.'); return; }
  if (effectiveAdvance > 0) {
    if (!advanceMode) { _alert('error','Select the advance payment mode.'); return; }
    if (advanceMode !== 'cash' && !advanceRef) {
      _alert('error','Enter the payment reference (UPI ref / card auth / cheque no. / NEFT UTR).'); return;
    }
  }

  const btn = document.getElementById('btn-admit-save');
  btn.disabled = true; btn.textContent = 'Admitting…';

  const { data: newAdmissionId, error: admErr } = await supabase.rpc('create_ipd_admission', {
    p_patient_id:            _selectedPatient.id,
    p_department_id:         deptId,
    p_bed_id:                bedId,
    p_admitting_doctor_id:   doctorId,
    p_admission_date:        admDate,
    p_payer_type:            payerType,
    // Session 357 (D6): with the counter's case the server links that case -- the details are not sent again
    p_insurer_name:          payerType !== 'self_pay' && !_counterCase ? (insurerName || null) : null,
    p_tpa_name:              payerType !== 'self_pay' && !_counterCase ? (tpaName || null) : null,
    p_policy_number:         payerType !== 'self_pay' && !_counterCase ? (policyNumber || null) : null,
    p_member_id:             payerType !== 'self_pay' && !_counterCase ? (memberId || null) : null,
    p_pmjay_package_code:    payerType === 'pmjay' && !_counterCase ? (pmjayCode || null) : null,
    // Session 313 -- for a scheme payer this is sent null; the server ignores it and forces
    // true regardless (cashless by definition), so this is never trusted for that decision.
    p_is_cashless:           (payerType !== 'self_pay' && !isSchemePayer && !_counterCase) ? (cashlessValue === 'cashless') : null,
    p_advance_amount:        effectiveAdvance,
    p_advance_payment_mode:  effectiveAdvance > 0 ? advanceMode : null,
    p_advance_reference:     effectiveAdvance > 0 ? (advanceRef || null) : null,
    p_diagnosis_primary:     diagnosis || null,
    p_diet_type:             diet || null,
    p_notes:                 notes || null,
    // 24 Sep 2026 (TODO_LATER #59): the sole real caller today is the Admission
    // Advice -> Reception flow (?advice_id=), so _currentAdvice.visit_id (set by
    // doctor.js's saveAdmissionAdvice() from the live consultation) is now the
    // primary source -- the ?visit_id= URL param (Session 182, for a since-removed
    // "Open IPD Admission" link) is dead in practice but kept as a harmless fallback.
    // Without this, ipd_admissions.visit_id was null on every real admission, which
    // silently breaks dispensaryPOS.js's IPD medicine-dispense lookup (it resolves
    // the admission via ipd_admissions.visit_id = prescriptions.visit_id).
    p_visit_id:              _currentAdvice?.visit_id || _qp.get('visit_id') || null,
    p_advice_id:             _currentAdvice?.id || null,
    p_is_mlc:                isMlc,
    p_mlc_number:            isMlc ? (document.getElementById('adm-mlc-no').value.trim() || null) : null,
    p_mlc_police_station:    isMlc ? (document.getElementById('adm-mlc-ps').value.trim() || null) : null,
    p_mlc_nature:            isMlc ? (document.getElementById('adm-mlc-nature').value.trim() || null) : null,
    p_mlc_police_intimation: isMlc ? document.getElementById('adm-mlc-police').value : null,
    p_mlc_intimation_at:     isMlc && document.getElementById('adm-mlc-time').value ? new Date(document.getElementById('adm-mlc-time').value).toISOString() : null,
    p_consent_by:            document.getElementById('adm-consent-by').value.trim() || null,
    p_consent_relationship:  document.getElementById('adm-consent-rel').value,
    p_consent_risks:         document.getElementById('adm-consent-risks').checked,
    p_consent_alternatives:  document.getElementById('adm-consent-alts').checked,
    p_consent_questions:     document.getElementById('adm-consent-questions').checked,
    // Session 353C (D12): an admission dated more than 3 days back -- the active Super Admin only, with a reason (audited)
    ...(lateReason ? { p_late_entry_reason: lateReason } : {}),
    // Session 356 (D2 (b)): the Super Admin's reason for an admission without a doctor's advice
    ...(_admitMode === 'direct' ? { p_direct_reason: routeReason } : {}),
    // Session 357c (b): sent only when the bed does not match the advice
    ...(bedMismatch ? { p_bed_mismatch_reason: mismatchReason } : {}),
  });

  if (admErr) {
    btn.disabled = false; btn.textContent = 'Admit Patient';
    _alert('error', safeErrorMessage(admErr, 'Admission failed.'));
    await _refreshBedsAfterRefusal(admErr);   // Session 393 B-bed (D12)
    return;
  }

  btn.disabled = false; btn.textContent = 'Admit Patient';
  closeAdmitDrawer();
  // Session 388s1 (G1): an Admission Panchakarma plan on this advice starts with the admission (never blocking it) -- say what happened
  let pkLine = '';
  if (_currentAdvice?.id) {
    const { data: plan } = await supabase.from('pk_care_plans').select('id, status').eq('admission_advice_id', _currentAdvice.id)
      .eq('setting', 'admission').order('created_at', { ascending: false }).limit(1).maybeSingle();
    const { data: plan2 } = plan ? { data: plan } : await supabase.from('pk_care_plans').select('id, status').eq('ipd_admission_id', newAdmissionId).limit(1).maybeSingle();
    const pl = plan || plan2;
    if (pl?.status === 'active') {
      const { data: st } = await supabase.rpc('pk_plan_schedule_status', { p_plan_id: pl.id });
      const ss = st?.sessions || []; const notYet = ss.filter(x => x.state === 'unassigned').length;
      pkLine = ` Panchakarma plan activated: ${ss.length - notYet} session(s) scheduled${notYet ? `, ${notYet} not scheduled yet (the PK in-charge has been told)` : ''}.`;
    } else if (pl?.status === 'finalized') {
      const { data: st } = await supabase.rpc('pk_plan_schedule_status', { p_plan_id: pl.id });
      pkLine = ` Panchakarma plan waiting${st?.waiting ? ': ' + st.waiting : ''} — the ward doctor has been told.`;
    }
  }
  _alert('success', `${_selectedPatient.name} admitted successfully.${pkLine}`);
  await loadAll();
};

// Session 356 (TODO §265-B, D11): the RMO / CMO admits directly under a consultant -- reason required, no deposit
// (self-pay, Rs 0; reception completes the payer / deposit later with the existing payer switch + 💳 Account drawer)
async function _saveEmergencyAdmission() {
  const deptId = document.getElementById('adm-dept').value;
  const bedId  = document.getElementById('adm-bed-id').value;
  const consultantId = document.getElementById('adm-doctor').value;
  const reason = document.getElementById('adm-route-reason').value.trim();
  const isMlc  = !_emergencyCaseId && document.getElementById('adm-is-mlc').checked;   // Session 358: from a case, its own MLC
  if (!deptId)       { _alert('error','Select a department.'); return; }
  if (!bedId)        { _alert('error','Select a bed.'); return; }
  if (!consultantId) { _alert('error','Select the consultant the patient is admitted under.'); return; }
  if (reason.length < 5) { _alert('error','Give the reason for the emergency admission (at least 5 characters).'); return; }
  const btn = document.getElementById('btn-admit-save');
  btn.disabled = true; btn.textContent = 'Admitting…';
  const { data: newId, error } = await supabase.rpc('create_emergency_admission', {
    p_patient_id: _selectedPatient.id, p_department_id: deptId, p_bed_id: bedId, p_consultant_id: consultantId, p_reason: reason,
    p_diagnosis_primary: document.getElementById('adm-diagnosis').value.trim() || null,
    p_notes: document.getElementById('adm-notes').value.trim() || null,
    p_is_mlc: isMlc,
    p_mlc_number:            isMlc ? (document.getElementById('adm-mlc-no').value.trim() || null) : null,
    p_mlc_police_station:    isMlc ? (document.getElementById('adm-mlc-ps').value.trim() || null) : null,
    p_mlc_nature:            isMlc ? (document.getElementById('adm-mlc-nature').value.trim() || null) : null,
    p_mlc_police_intimation: isMlc ? document.getElementById('adm-mlc-police').value : null,
    p_mlc_intimation_at:     isMlc && document.getElementById('adm-mlc-time').value ? new Date(document.getElementById('adm-mlc-time').value).toISOString() : null,
    p_consent_by:            document.getElementById('adm-consent-by').value.trim() || null,
    p_consent_relationship:  document.getElementById('adm-consent-rel').value,
    p_consent_risks:         document.getElementById('adm-consent-risks').checked,
    p_consent_alternatives:  document.getElementById('adm-consent-alts').checked,
    p_consent_questions:     document.getElementById('adm-consent-questions').checked,
    p_emergency_case_id:     _emergencyCaseId,   // Session 358 (§274, Q11): the casualty register entry (the server makes one otherwise)
  });
  btn.disabled = false; btn.textContent = 'Admit (emergency)';
  if (error || !newId) {
    _alert('error', safeErrorMessage(error, 'Emergency admission failed.'));
    await _refreshBedsAfterRefusal(error);   // Session 393 B-bed (D12)
    return;
  }
  closeAdmitDrawer();
  _alert('success', `${_selectedPatient.name} admitted (emergency). The consultant has been alerted to confirm within 24 hours.`);
  await loadAll();
}

// ── Discharge drawer ──────────────────────────────────────────────────────────
// Session 114 -- this drawer now only ORDERS a discharge (normal path,
// status -> clinically_discharged) or records a fast-track EXIT (LAMA/
// transferred/deceased, status -> charges_locked, bed freed immediately).
// It no longer completes a discharge in one step and no longer touches any
// insurance bill -- billing (room tariff + reconciled stay charges + GST)
// happens later, in the billing clerk's Generate IPD Bill step, from
// whatever charges the nurse (or, for fast-path exits, the billing clerk
// directly) has confirmed by then.
window.openDischargeDrawer = function(admId) {
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;

  document.getElementById('dis-adm-id').value    = admId;
  document.getElementById('dis-bed-id').value    = adm.beds?.id || '';
  document.getElementById('dis-patient-id').value = adm.patients?.id || '';
  document.getElementById('dis-summary').value   = '';
  document.getElementById('dis-condition').value = '';
  document.getElementById('dis-transfer-to').value = '';
  document.getElementById('dis-referral-reason').value = '';
  document.getElementById('dis-transfer-field').style.display = 'none';
  // Session 381 (rehearsal step 3, reproduced): a successful save leaves the button disabled; a new drawer starts enabled
  document.getElementById('btn-discharge-save').disabled = false;

  // Session 381 (§471): offer only what this account may record (display copy; the server decides)
  const canOrder = adm.status === 'admitted' && DISCHARGE_ROLES.includes(myRole);
  const open = exitOpen(adm);
  const show = { discharged: canOrder, lama: open && _exitPowers.lamaTransfer, transferred: open && _exitPowers.lamaTransfer, deceased: open && _exitPowers.deceased };
  document.querySelectorAll('.discharge-opt').forEach(o => { o.hidden = !show[o.dataset.val]; });
  const first = ['discharged', 'lama', 'transferred', 'deceased'].find(v => show[v]);
  if (!first) return;
  document.getElementById('dis-type').value = first;
  document.querySelectorAll('.discharge-opt').forEach(o => o.classList.toggle('selected', o.dataset.val === first));

  // the exit time box: default now; the allowed window is the last 48 hours, never before the admission (D4)
  const timeEl = document.getElementById('dis-exit-at');
  const b = exitTimeBounds(adm.admitted_at);
  timeEl.min = b.min; timeEl.max = b.max; timeEl.value = b.max;
  timeEl.dataset.admittedAt = adm.admitted_at || '';
  timeEl.oninput = _exitLockWarning;   // the element's only input handler (no data-oninput on it)
  _updateDischargeSaveLabel(first);

  const pt   = adm.patients || {};
  const bed  = adm.beds || {};
  const dept = adm.departments || {};
  const days = stayDays(adm);   // A2a §818
  const stage = adm.status === 'admitted' ? '' : `<div class="adm-detail-row"><span>Stage</span><strong>${_esc(_statusLabel(adm.status))}</strong></div>`;
  const lockedAt = adm.charges_locked_at && !['admitted', 'clinically_discharged'].includes(adm.status)
    ? `<div class="adm-detail-row"><span>Charges locked</span><strong>${_esc(new Date(adm.charges_locked_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }))}</strong></div>` : '';
  document.getElementById('dis-detail-card').innerHTML = `
    <div class="adm-detail-row"><span>Patient</span><strong>${_esc(pt.name||'—')}</strong></div>
    <div class="adm-detail-row"><span>Bed</span><strong>${_esc(bed.bed_number||'—')}</strong></div>
    <div class="adm-detail-row"><span>Department</span><strong>${_esc(dept.name||'—')}</strong></div>
    <div class="adm-detail-row"><span>Admitted</span><strong>${_fmt(adm.admission_date)}${admissionTimeOf(adm) ? ' ' + admissionTimeOf(adm) : ''} (${days} days)</strong></div>
    ${stage}
    ${lockedAt}
    ${adm.diagnosis_primary ? `<div class="adm-detail-row"><span>Diagnosis</span><strong>${_esc(adm.diagnosis_primary)}</strong></div>` : ''}
  `;

  document.getElementById('discharge-overlay').classList.add('open');
};
window.closeDischargeDrawer = function() {
  document.getElementById('discharge-overlay').classList.remove('open');
};

const DISCHARGE_TYPE_NOTES = {
  discharged: "Orders discharge — the nurse reconciles stay charges and the bed is freed once that's locked.",
  lama: 'Records a LAMA exit at the time you enter. If the patient is still on a bed, the bed is freed and room charges stop at that time; the billing clerk can still add charges before the bill.',
  transferred: 'Records a transfer at the time you enter. If the patient is still on a bed, the bed is freed and room charges stop at that time; the billing clerk can still add charges before the bill.',
  deceased: 'Records the death at the time you enter (a doctor only). If the patient is still on a bed, the bed is freed and room charges stop at that time. The death register entry is separate.',
};
// Session 381 (R1, owner 8 Nov 2026): after the charges are locked an exit never changes the bill; when the exit time entered is EARLIER
// than the lock, say so (page only). Returns true when the warning applies.
const EXIT_LOCK_WARNING = 'Exit is earlier than the charges lock — review the bill (credit note if needed).';
function _exitEarlierThanLock() {
  const adm = _admissions.find(a => a.id === document.getElementById('dis-adm-id').value);
  const v = document.getElementById('dis-exit-at').value;
  const isExit = document.getElementById('dis-type').value !== 'discharged';
  if (!isExit || !adm || !adm.charges_locked_at || !v || ['admitted', 'clinically_discharged'].includes(adm.status)) return false;
  return new Date(v).getTime() < new Date(adm.charges_locked_at).getTime();
}
function _exitLockWarning() {
  document.getElementById('dis-exit-lock-warning').hidden = !_exitEarlierThanLock();
}
function _updateDischargeSaveLabel(disType) {
  const note = document.getElementById('dis-type-note');
  const adm = _admissions.find(a => a.id === document.getElementById('dis-adm-id').value);
  const isExit = disType !== 'discharged';
  const locked = !!adm && adm.status !== 'admitted' && adm.status !== 'clinically_discharged';
  if (note) {
    note.textContent = (DISCHARGE_TYPE_NOTES[disType] || '')
      + (isExit && locked ? ' The charges of this admission are already locked: the bill does not change.' : '')
      + (isExit && _exitPowers.nurseInCharge ? " A nurse in-charge can record this only while on today's duty roster." : '');
  }
  document.getElementById('dis-exit-time-field').hidden = !isExit;
  document.getElementById('dis-condition-row').style.display = isExit ? 'none' : '';   // a grid row: the hidden attribute alone does not hide it
  document.getElementById('dis-summary-label').textContent = isExit ? 'Exit note' : 'Discharge Summary';
  document.getElementById('dis-transfer-field').style.display = disType === 'transferred' ? '' : 'none';
  const btn = document.getElementById('btn-discharge-save');
  if (btn) btn.textContent = isExit ? 'Confirm Exit' : 'Order Discharge';
  _exitLockWarning();
}

window.selectDischargeType = function(el) {
  if (el.hidden) return;
  document.querySelectorAll('.discharge-opt').forEach(o => o.classList.remove('selected'));
  el.classList.add('selected');
  document.getElementById('dis-type').value = el.dataset.val;
  _updateDischargeSaveLabel(el.dataset.val);
};

window.saveDischarge = async function() {
  const admId   = document.getElementById('dis-adm-id').value;
  const disType = document.getElementById('dis-type').value; // 'discharged' | 'lama' | 'transferred' | 'deceased'
  const summary = document.getElementById('dis-summary').value.trim();
  const adm = _admissions.find(a => a.id === admId);
  const btn = document.getElementById('btn-discharge-save');

  if (disType === 'discharged') {
    btn.disabled = true; btn.textContent = 'Ordering…';
    // Session 381: a write that changes no row is an error, never "ordered" (the 353A no-false-saved rule)
    const { data, error } = await supabase.from('ipd_admissions').update({
      status: 'clinically_discharged', disposition: 'discharged',
      clinically_discharged_at: new Date().toISOString(),
      discharge_ordered_by: myProfile.id, discharge_order_notes: summary || null,
    }).eq('id', admId).select('id');
    if (error || !data || data.length !== 1) {
      btn.disabled = false; _updateDischargeSaveLabel(disType);
      _alert('error', error ? safeErrorMessage(error, 'Could not order discharge. Please try again.')
        : 'Not saved: this admission could not be changed (it may have changed meanwhile, or you have no access). Reload the page.');
      return;
    }
    await logAudit('ipd_order_discharge', 'ipd_admissions', admId, { by: myProfile.full_name }, _ctx);
    closeDischargeDrawer();
    _alert('success', 'Discharge ordered — nurse will reconcile stay charges next.');
    await loadAll();
    return;
  }

  // Session 381 (§471): LAMA / transferred / deceased go through the server only (record_ipd_exit), which audits them
  const timeEl = document.getElementById('dis-exit-at');
  const problem = exitTimeProblem(timeEl.value, timeEl.dataset.admittedAt || null);
  if (problem) { _alert('error', problem); return; }
  const hosp = document.getElementById('dis-transfer-to').value.trim();
  const reason = document.getElementById('dis-referral-reason').value.trim();
  if (disType === 'transferred' && (!hosp || !reason)) { _alert('error', 'For a transfer enter the receiving hospital and the reason for referral.'); return; }

  const earlierThanLock = _exitEarlierThanLock();
  btn.disabled = true; btn.textContent = 'Processing…';
  const { data, error } = await supabase.rpc('record_ipd_exit', {
    p_admission_id: admId, p_disposition: disType, p_exit_at: new Date(timeEl.value).toISOString(),
    p_receiving_hospital: disType === 'transferred' ? hosp : null,
    p_referral_reason: disType === 'transferred' ? reason : null,
    p_note: summary || null,
  });
  if (error || !data || !data.exit_record_id) {
    btn.disabled = false; _updateDischargeSaveLabel(disType);
    _alert('error', error ? safeErrorMessage(error, 'Could not record the exit. Please try again.')
      : 'Not saved: the server did not confirm the exit. Reload the page and check.');
    return;
  }

  // ABDM M2 — the DischargeSummary care context, only when this exit closed the stay (fire-and-forget; see Session 199)
  if (!data.charges_already_locked && adm?.patients?.id) {
    _abdmCareContextDischarge(adm, admId).catch(() => {});
  }

  closeDischargeDrawer();
  _alert('success', data.charges_already_locked
    ? 'Exit recorded. The charges were already locked, so the bill is unchanged.'
    : 'Patient exit recorded and bed freed.');
  if (data.charges_already_locked && earlierThanLock) _alert('warning', EXIT_LOCK_WARNING);
  await loadAll();
};

// ── Generate IPD Bill (Session 114 — billing clerk) ─────────────────────────
// Shared by both the normal path (nurse already locked confirmed charges)
// and the fast path (billing clerk gets this same add/remove UI as a
// one-shot reconciliation pass, since fast-track exits skip the nurse step
// entirely -- see confirmed plan decision #6).
let _billTariff  = null;
let _billCharges = [];

// GST Phase 2b -- gst_billing_paths.ipd is the only path turned on so far;
// nothing here fires for any tenant until tenant_tax_settings.gst_go_live_date
// is set AND the admission started on/after it (both true only for a tenant
// that has been deliberately taken live on all 4 billing paths, none today).
// Legacy admissions never call the GST RPCs at all -- the regime is decided
// client-side from a plain read of tenant_tax_settings, matching the DB's own
// _billing_regime() logic (see sql/session300_gst_phase2a_billing_calc.sql).
let _taxSettings   = undefined; // undefined = not fetched yet; null = no row (not GST-registered)
let _billRegime    = 'legacy';
let _billGstPreview = null;
let _billBillingNote = null;

async function _loadTenantTaxSettings() {
  if (_taxSettings !== undefined) return _taxSettings;
  // Session 326 (Stage 1): a demo tenant can be GST-live while some bill paths are not on GST yet,
  // so the IPD path's own flag must also be on -- mirrors _billing_regime_for_path(.., 'ipd').
  const [{ data }, { data: path }] = await Promise.all([
    supabase.from('tenant_tax_settings').select('gst_go_live_date').eq('tenant_id', tenantId).maybeSingle(),
    supabase.from('gst_billing_paths').select('on_gst_path').eq('bill_path', 'ipd').maybeSingle(),
  ]);
  _taxSettings = data ? { ...data, ipd_on_gst_path: !!path?.on_gst_path } : null;
  return _taxSettings;
}

function _admIsGstRegime(adm) {
  if (!_taxSettings?.gst_go_live_date || !_taxSettings.ipd_on_gst_path) return false;
  return localDateStr(new Date(adm.admitted_at)) >= _taxSettings.gst_go_live_date;
}

// Session 386b-2b (§583 / O1 / D6): "decide only" -- a billing decider before the lock, or a decider who does not make bills (the MS) after
// it. Shows the lines, the unpriced items (choose a fee / cancel), Change fee on server-posted procedure / imaging lines, the requests.
// Never Generate Bill, never + Add, never the payer.
let _billDecideOnly = false;
function _billModeFor(adm) {
  return !(adm.status === 'charges_locked' && BILLING_ROLES.includes(myRole));
}

window.openGenerateBillDrawer = async function(admId) {
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;
  _billDecideOnly = _billModeFor(adm);
  if (_billDecideOnly && !canDecideCharge(myProfile)) return;
  document.getElementById('bill-drawer-title').textContent = _billDecideOnly ? 'Charges — decide only (bill after the lock)' : 'Generate IPD Bill';
  const modeNote = document.getElementById('bill-mode-note');
  modeNote.style.display = _billDecideOnly ? '' : 'none';
  modeNote.textContent = _billDecideOnly
    ? (adm.status === 'charges_locked'
        ? 'Decide only: approve or reject the requests and price the unpriced items here. Billing staff make the bill.'
        : 'Decide only: the charges are not locked yet. Price or cancel the unpriced items and correct a procedure / imaging fee here. The bill is made after the ward locks the charges.')
    : '';
  document.getElementById('bill-payer-field').style.display = _billDecideOnly ? 'none' : '';
  document.getElementById('btn-generate-bill').style.display = _billDecideOnly ? 'none' : '';
  document.getElementById('bill-total-label').textContent = _billDecideOnly ? 'Lines so far (room charges are added on the bill)' : 'Bill Total (incl. GST)';
  // Session 386b-2b (§564, N2): reception / the cashier send a query to the ward in-charge (they no longer ask for a change themselves)
  document.getElementById('bill-query-block').style.display =
    (adm.status === 'charges_locked' && canSendChargeQuery(myProfile) && !canRequestCharge(myProfile)) ? '' : 'none';
  document.getElementById('bill-query').replaceChildren();
  document.getElementById('bill-ask').replaceChildren();

  document.getElementById('bill-adm-id').value = admId;
  const pt   = adm.patients || {};
  const bed  = adm.beds || {};
  const dept = adm.departments || {};
  const days = stayDays(adm);   // A2a §818
  document.getElementById('bill-detail-card').innerHTML = `
    <div class="adm-detail-row"><span>Patient</span><strong>${_esc(pt.name||'—')}</strong></div>
    <div class="adm-detail-row"><span>Bed</span><strong>${_esc(bed.bed_number||'—')} (${_esc(bedTypeLabel(bed.bed_type))})</strong></div>
    <div class="adm-detail-row"><span>Department</span><strong>${_esc(dept.name||'—')}</strong></div>
    <div class="adm-detail-row"><span>Admitted</span><strong>${_fmt(adm.admission_date)}${admissionTimeOf(adm) ? ' ' + admissionTimeOf(adm) : ''} (${days} days)</strong></div>
  `;

  // Session 319 -- locked to the admission's own real payer_type (live since Session 311).
  // Previously this guessed from the patient's most recent non-self-pay bill across ANY
  // past admission, which could silently disagree with THIS stay's actual payer. To
  // correct a genuinely wrong payer_type, use Switch Payer in the Insurance drawer (already
  // audited/reason-required) -- not this drawer.
  const payerSel = document.getElementById('bill-payer-type');
  payerSel.value = adm.payer_type || 'self_pay';
  payerSel.disabled = true;

  await _loadTenantTaxSettings();
  document.getElementById('bill-overlay').classList.add('open');
  await _refreshBillPreview(adm);
};

window.closeGenerateBillDrawer = function() {
  document.getElementById('bill-overlay').classList.remove('open');
};

async function _refreshBillPreview(adm) {
  _billRegime = _admIsGstRegime(adm) ? 'gst_v1' : 'legacy';
  const notice = document.getElementById('bill-gst-notice');

  // Session 386b-2b: decide only -- the plain lines (the bill preview needs the lock and a billing role), the unpriced items, the requests
  if (_billDecideOnly) {
    if (notice) notice.style.display = 'none';
    document.getElementById('bill-room-tariff').textContent = 'Room charges are calculated when the bill is made.';
    _billTariff = null;
    await _loadBillCharges(adm.id);
    await _renderBillUnpriced(adm);
    await _renderBillRequests(adm);
    return;
  }

  if (_billRegime === 'gst_v1') {
    if (notice) notice.style.display = '';
    await _refreshBillPreviewGst(adm);
    await _renderBillUnpriced(adm);
    await _renderBillRequests(adm);   // Session 386b-1 (§547)
    return;
  }

  if (notice) notice.style.display = 'none';
  document.getElementById('btn-generate-bill').disabled = false;
  // Tenant has a go-live date set, but this admission started before it --
  // matches _billing_regime()'s own definition of "legacy" exactly.
  _billBillingNote = (_taxSettings?.gst_go_live_date && _taxSettings.ipd_on_gst_path)
    ? 'Admitted before GST billing go-live — tax not calculated by system.' : null;

  const bed        = adm.beds || {};
  const admittedAt = new Date(adm.admitted_at);
  const throughAt  = adm.charges_locked_at ? new Date(adm.charges_locked_at) : new Date();
  const tariff = await computeRoomTariff({ supabase, tenantId, bed, admissionDate: admittedAt, throughDate: throughAt });

  const tariffEl = document.getElementById('bill-room-tariff');
  if (tariff.error) {
    tariffEl.innerHTML = `<span style="color:#c0392b">⚠ ${_esc(tariff.error)}</span>`;
    _billTariff = null;
  } else {
    tariffEl.innerHTML = `${tariff.days} day${tariff.days>1?'s':''} × ₹${tariff.dailyRate.toLocaleString('en-IN')} (${_esc(bedTypeLabel(bed.bed_type))}) = <strong>₹${tariff.total.toLocaleString('en-IN')}</strong>${tariff.gstPercent!=null ? ' + GST '+tariff.gstPercent+'%' : ''}`;
    _billTariff = tariff;
  }

  await _loadBillCharges(adm.id);
  await _renderBillUnpriced(adm);
  await _renderBillRequests(adm);   // Session 386b-1 (§547)
}

// Session 386b-1 (TODO §547, owner Q10 / Q11): after the lock a charge is cancelled / added only by a REQUEST the accountant / finance
// manager / MS / Super Admin decides (never the person who asked). The server refuses the bill while one is open; it is decided here.
async function _renderBillRequests(adm) {
  const add = document.getElementById('bc-add-block');
  if (add) add.style.display = (!_billDecideOnly && adm.status === 'charges_locked' && canRequestCharge(myProfile)) ? '' : 'none';
  const { requests, error } = await loadChargeRequests(supabase, adm.id);
  const clear = renderChargeRequests(document.getElementById('bill-requests'), {
    supabase, profile: myProfile, requests, error, onChanged: () => _refreshBillPreview(adm),
  });
  if (!clear) document.getElementById('btn-generate-bill').disabled = true;
}

// Session 386b-2b: the buttons of one line (the server re-checks every one). Before the lock (decide only): Change fee on a server-posted
// procedure / imaging line. After the lock: Ask to cancel (the ward in-charge / deciders, with a reason type) or, for reception / the
// cashier, Ask the ward in-charge about this line. chargeId = the ipd_stay_charges id.
function _billLineButtons(chargeId, source, admStatus) {
  if (!chargeId) return '';
  const b = [];
  const src = String(source || '').toLowerCase();
  if (admStatus !== 'charges_locked') {
    if (_billDecideOnly && canDecideCharge(myProfile) && isServerPosted({ source: src }) && ['procedure', 'imaging'].includes(src)) {
      b.push(`<button class="btn btn-secondary btn-sm" data-onclick="changeBillLineFee" data-onclick-a0="${_esc(chargeId)}" data-onclick-a1="${_esc(src)}" title="Change the fee of this procedure / imaging line (reason required; the line is re-posted)" style="font-size:11px;min-height:36px">Change fee</button>`);
    }
    return b.join('');
  }
  if (canRequestCharge(myProfile)) {
    b.push(`<button class="btn btn-secondary btn-sm" data-onclick="voidBillCharge" data-onclick-a0="${_esc(chargeId)}" title="Ask to cancel this charge (reason type + reason; decided by another person: the accountant, finance manager, MS or Super Admin)" style="font-size:11px;min-height:36px">Ask to cancel</button>`);
  } else if (canSendChargeQuery(myProfile)) {
    b.push(`<button class="btn btn-secondary btn-sm" data-onclick="askWardInchargeLine" data-onclick-a0="${_esc(chargeId)}" title="Ask the ward in-charge to check this line" style="font-size:11px;min-height:36px">Ask the ward in-charge</button>`);
  }
  return b.join('');
}

// Session 386a (TODO §538): items the server could not price (a Panchakarma session completed with no fee for its AYUSH code). The
// server refuses the bill while one is open; the accountant / finance manager / MS / Super Admin choose its fee or cancel it here.
async function _renderBillUnpriced(adm) {
  const issues = await loadOpenChargeIssues(supabase, adm.id);
  const clear = await renderOpenChargeIssues(document.getElementById('bill-unpriced'), {
    supabase, tenantId, profile: myProfile, issues: { ...issues, notDone: [] }, onChanged: () => _refreshBillPreview(adm),
  });
  if (!clear) document.getElementById('btn-generate-bill').disabled = true;
}

// GST Phase 2b -- admission is on/after the tenant's gst_go_live_date. The DB
// is the only calculator (per session300's own stated rule); this just renders
// what preview_ipd_bill returns.
async function _refreshBillPreviewGst(adm) {
  const payerType = document.getElementById('bill-payer-type').value;
  const { data, error } = await supabase.rpc('preview_ipd_bill', {
    p_adm: adm.id, p_payer: payerType, p_bill_discount: 0,
  });
  if (error) {
    _alert('error', safeErrorMessage(error, 'Could not preview the GST bill.'));
    return;
  }
  _billGstPreview = data;
  _renderGstPreview(data);
}

const DOC_TYPE_LABEL = { TAX_INVOICE: 'Tax Invoice', BILL_OF_SUPPLY: 'Bill of Supply', BILL: 'Bill' };
const TAX_CAT_LABEL  = { TAXABLE: 'Taxable', EXEMPT: 'Exempt', NIL_RATED: 'Nil-rated', NON_GST: 'Non-GST', OUT_OF_SCOPE: 'Out of scope' };

function _gstLineTaxNote(l) {
  return l.tax_category === 'TAXABLE'
    ? `CGST ${l.cgst_rate}% + SGST ${l.sgst_rate}%`
    : (TAX_CAT_LABEL[l.tax_category] || l.tax_category || '—');
}

// Session 386b-2b (O2, §558): a GST preview line made from a stay charge carries its id in tax_rule_snapshot.stay_charge_id (room lines do not)
function _gstStayChargeId(l) {
  const id = l?.tax_rule_snapshot?.stay_charge_id;
  return l?.source_type !== 'room_day' && typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

function _renderGstPreview(data) {
  const notice = document.getElementById('bill-gst-notice');
  const warnings = (data.warnings || []).map(w => `<div style="color:#8a6d00;font-size:11.5px">⚠ ${_esc(w)}</div>`).join('');
  const issues = data.issues || [];
  notice.innerHTML = `
    <div style="font-size:11.5px;font-weight:700;color:var(--green-deep)">GST BILL — ${_esc(DOC_TYPE_LABEL[data.document_type] || data.document_type || '—')}</div>
    ${warnings}
    ${issues.length ? `<div style="color:#c0392b;font-size:12px;margin-top:4px">${issues.map(i => '⛔ ' + _esc(i)).join('<br>')}</div>` : ''}
  `;

  const lines = data.lines || [];
  const roomLines  = lines.filter(l => l.source_type === 'room_day');
  const otherLines = lines.filter(l => l.source_type !== 'room_day');

  const tariffEl = document.getElementById('bill-room-tariff');
  tariffEl.innerHTML = roomLines.length
    ? roomLines.map(l => `${_esc(l.description)} — ₹${Number(l.line_total||0).toLocaleString('en-IN')} <span style="color:var(--text-muted)">(${_gstLineTaxNote(l)})</span>`).join('<br>')
    : '<span style="color:var(--text-muted)">No room charge.</span>';

  const el = document.getElementById('bill-charges-list');
  el.innerHTML = otherLines.length
    ? otherLines.map(l => `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border);border-radius:6px;margin-bottom:5px;background:#fafff7">
        <div>
          <div style="font-size:12.5px;font-weight:600">${_esc(l.description)}</div>
          <div style="font-size:10.5px;color:var(--text-muted)">${l.quantity} × ₹${Number(l.price||0).toLocaleString('en-IN')} · ${_gstLineTaxNote(l)} = ₹${Number(l.line_total||0).toLocaleString('en-IN')}</div>
        </div>
        ${_billLineButtons(_gstStayChargeId(l), 'gst_line', 'charges_locked')}
      </div>`).join('')
    : '<div style="text-align:center;color:var(--text-muted);padding:12px;font-size:12.5px">No stay charges recorded.</div>';

  const grand = data.bill?.final_amount != null ? Number(data.bill.final_amount) : 0;
  document.getElementById('bill-grand-total').textContent = '₹' + grand.toLocaleString('en-IN', { maximumFractionDigits: 2 });

  document.getElementById('btn-generate-bill').disabled = issues.length > 0;
}

async function _loadBillCharges(admId) {
  const { data } = await supabase.from('ipd_stay_charges')
    .select('*').eq('ipd_admission_id', admId).not('status','in','(voided,billed)')
    .order('added_at');
  _billCharges = data || [];
  _renderBillCharges();
}

function _renderBillCharges() {
  const el = document.getElementById('bill-charges-list');
  el.innerHTML = _billCharges.length
    ? _billCharges.map(r => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid var(--border);border-radius:6px;margin-bottom:5px;background:#fafff7">
        <div>
          <div style="font-size:12.5px;font-weight:600">${_esc(r.description)}</div>
          <div style="font-size:10.5px;color:var(--text-muted)">${r.quantity} × ₹${Number(r.unit_price).toLocaleString('en-IN')} = ₹${Number(r.amount).toLocaleString('en-IN')}</div>
        </div>
        ${_billLineButtons(r.id, r.source, _billAdmStatus())}
      </div>`).join('')
    : '<div style="text-align:center;color:var(--text-muted);padding:12px;font-size:12.5px">No stay charges recorded.</div>';
  _updateBillGrandTotal();
}

function _billAdmStatus() {
  const admId = document.getElementById('bill-adm-id').value;
  return _admissions.find(a => a.id === admId)?.status || null;
}

function _updateBillGrandTotal() {
  const tariffTotal  = _billTariff ? _billTariff.total : 0;
  const tariffGst    = _billTariff?.gstPercent ? tariffTotal * _billTariff.gstPercent / 100 : 0;
  const chargesTotal = _billCharges.reduce((s,r) => s + (Number(r.amount)||0), 0);
  const chargesGst   = _billCharges.reduce((s,r) => s + (Number(r.amount)||0) * (Number(r.gst_percent)||0) / 100, 0);
  const grand = tariffTotal + tariffGst + chargesTotal + chargesGst;
  document.getElementById('bill-grand-total').textContent = '₹' + grand.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

window.addBillCharge = async function() {
  const admId = document.getElementById('bill-adm-id').value;
  const description = document.getElementById('bc-desc').value.trim();
  const qty   = parseFloat(document.getElementById('bc-qty').value) || 1;
  const price = parseFloat(document.getElementById('bc-price').value) || 0;
  if (!description || price <= 0) { _alert('error','Enter a description and amount.'); return; }
  // Session 319 -- catches the "typed the amount into Description by mistake" pattern
  // (found live, Patient 6/KAY-95's stray "1000" charge) without being overly strict.
  if (/^\d+(\.\d+)?$/.test(description)) { _alert('error','Description looks like a number, not a description — did you mean to type that in Unit Price instead?'); return; }
  // Session 386b-1 (§547, owner Q11): the charges are locked -- a new line is a REQUEST (reason), added once another person approves it
  // Session 386b-2b (§564, D1): + the reason type (the ward in-charge: clinical; the accountant / finance manager: billing error)
  const ask = await askChargeReason(document.getElementById('bill-ask'), myProfile, { title: 'Reason for adding this line after the lock (another person decides it)' });
  if (ask == null) return;
  const { error } = await supabase.rpc('request_ipd_charge_add', {
    p_admission_id: admId, p_description: description, p_quantity: qty, p_unit_price: price, p_reason_type: ask.type, p_reason: ask.reason,
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not send the request.')); return; }
  document.getElementById('bc-desc').value  = '';
  document.getElementById('bc-qty').value   = '1';
  document.getElementById('bc-price').value = '';
  _alert('success', 'Request sent — the line is added when it is approved. The bill waits for the decision.');
  const adm = _admissions.find(a => a.id === admId);
  if (adm) await _refreshBillPreview(adm);
};

window.voidBillCharge = async function(chargeId) {
  const admId = document.getElementById('bill-adm-id').value;
  // Session 305: cancel with a reason (who/when/why recorded), never a silent void/delete.
  // Session 386b-1 (§547, owner Q10): the charges are locked -- a cancellation is a REQUEST, decided by another person; the bill waits
  const ask = await askChargeReason(document.getElementById('bill-ask'), myProfile, { title: 'Reason for cancelling this charge (another person decides it)' });
  if (ask == null) return;
  const { error } = await supabase.rpc('request_ipd_charge_cancel', { p_charge_id: chargeId, p_reason_type: ask.type, p_reason: ask.reason });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not send the request.')); return; }
  _alert('success', 'Request sent — the charge is cancelled when it is approved. The bill waits for the decision.');
  const adm = _admissions.find(a => a.id === admId);
  if (adm) await _refreshBillPreview(adm);
};

// Session 386b-2b (§564, N2): reception / the cashier ask the ward in-charge (the whole admission, or one line)
window.askWardIncharge = async function() {
  const admId = document.getElementById('bill-adm-id').value;
  await askChargeQuery(document.getElementById('bill-query'), { supabase, admissionId: admId });
};
window.askWardInchargeLine = async function(chargeId) {
  const admId = document.getElementById('bill-adm-id').value;
  const line = _billCharges.find(c => c.id === chargeId);
  await askChargeQuery(document.getElementById('bill-ask'), { supabase, admissionId: admId, chargeId, label: line?.description || 'this line' });
};

// Session 386b-2b (D6): Change fee on a server-posted procedure / imaging line, before the lock (change_ipd_line_fee -> change_procedure_fee:
// deciders only, the register's own fees, a reason, audited; the line is re-posted from the new fee). An in-page panel, no native prompt.
window.changeBillLineFee = async function(chargeId, source) {
  const admId = document.getElementById('bill-adm-id').value;
  const anchor = document.getElementById('bill-ask');
  const line = _billCharges.find(c => c.id === chargeId);
  anchor.replaceChildren();
  const sel = _el('select', { 'aria-label': 'New fee', style: 'min-height:36px;max-width:100%' });
  const reason = _el('input', { type: 'text', maxlength: '300', 'aria-label': 'Reason', placeholder: 'Reason (at least 5 characters)', style: 'min-height:36px;flex:1;min-width:180px' });
  const msg = _el('div', { style: 'font-size:11.5px', role: 'status' });
  const ok = _el('button', { type: 'button', class: 'btn btn-primary btn-sm', style: 'min-height:36px' }, 'Change fee');
  const no = _el('button', { type: 'button', class: 'btn btn-secondary btn-sm', style: 'min-height:36px' }, 'Back');
  anchor.appendChild(_el('div', { role: 'dialog', 'aria-label': 'Change fee', style: 'padding:10px 12px;border:1px solid var(--gold, #c9902a);border-left-width:4px;border-radius:6px;background:#fff8e8;font-size:12.5px;margin:6px 0' },
    _el('div', { style: 'font-weight:600;margin-bottom:6px' }, 'Change the fee of: ' + (line?.description || 'this line')),
    _el('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;align-items:center' }, sel, reason, ok, no), msg));
  // Session 386b-2b M2 (owner M1 review): only the fees the server accepts for THIS line's record (its procedure group / radiology)
  const { data: choices, error: chErr } = await supabase.rpc('change_ipd_line_fee_choices', { p_charge_id: chargeId });
  if (chErr) { msg.textContent = safeErrorMessage(chErr, 'Could not load the fees for this line.'); }
  fillFeeSelect(sel, chErr ? [] : (choices || []), { keep: false, emptyText: 'Choose the new fee…' });
  no.addEventListener('click', () => anchor.replaceChildren());
  ok.addEventListener('click', async () => {
    const r = reason.value.trim();
    if (!sel.value) { msg.textContent = 'Choose the new fee.'; return; }
    if (r.length < 5) { msg.textContent = 'Give a reason of at least 5 characters.'; return; }
    ok.disabled = no.disabled = true;
    msg.textContent = 'Saving…';
    const { error } = await supabase.rpc('change_ipd_line_fee', { p_charge_id: chargeId, p_fee: sel.value, p_reason: r });
    if (error) { msg.textContent = safeErrorMessage(error, 'Could not change the fee.'); ok.disabled = no.disabled = false; return; }
    anchor.replaceChildren();
    _alert('success', 'Fee changed — the line was re-posted from the new fee.');
    const adm = _admissions.find(a => a.id === admId);
    if (adm) await _refreshBillPreview(adm);
  });
};

window.confirmGenerateBill = async function() {
  const admId = document.getElementById('bill-adm-id').value;
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;

  const payerType = document.getElementById('bill-payer-type').value;
  const btn = document.getElementById('btn-generate-bill');

  // Session 385a (TODO §494, owner Q1): every IPD bill -- GST or legacy -- is made by the server's own atomic function
  // generate_ipd_bill (a legacy admission is priced there exactly as this page priced it before: days x the bed's room fee + its
  // GST %, + the open stay charges). The browser no longer inserts bills, bill lines or the admission's bill link.
  if (_billRegime !== 'gst_v1' && !_billTariff) { _alert('error','Fix the room tariff issue above before generating the bill.'); return; }
  btn.disabled = true; btn.textContent = 'Generating…';
  const { data, error } = await supabase.rpc('generate_ipd_bill', {
    p_adm: admId, p_payer: payerType, p_bill_discount: 0,
  });
  if (error) {
    btn.disabled = false; btn.textContent = 'Generate Bill';
    _alert('error', safeErrorMessage(error, 'Could not generate bill.')); return;
  }
  if (adm.patients?.id) {
    _abdmCareContextInvoice(data.bill_id, adm.patients.id, admId, {
      abhaNumber:  adm.patients.abha_number,
      abhaAddress: adm.patients.abha_address,
    });
  }
  btn.disabled = false; btn.textContent = 'Generate Bill';
  closeGenerateBillDrawer();
  _alert('success', `IPD bill generated — ${data.document_number || ''} ₹${Number(data.final_amount||0).toLocaleString('en-IN')}.`);
  await loadAll();
  await openAccountDrawer(admId); // Session 302 -- straight into collection
};

// ── IPD Account Drawer (Session 302/303 — patient_payments ledger) ──────────
// One drawer covers the whole payment lifecycle: deposits before a bill exists,
// split collection + refunds against a generated bill, receipt printing and
// same-day void. The database (record_ipd_payments/void_ipd_payment/
// get_ipd_account) is the only source of truth for what's allowed — this UI
// just renders its answers and shows its errors back verbatim.
const PAYMENT_MODES = ['cash', 'upi', 'card', 'cheque', 'neft'];
const MODE_LABEL = { cash: 'Cash', upi: 'UPI', card: 'Card', cheque: 'Cheque', neft: 'NEFT' };
// ══════════════════════════════════════════════════════════════════════════════
// INSURANCE DRAWER (Session 311, Phase 1) -- pre-auth / enhancement / final-approval
// case tracking + mid-stay payer switch. Every write here goes through the case
// RPCs (sql/session311_ipd_insurance_phase1.sql) -- this file never writes
// ipd_insurance_cases/ipd_insurance_enhancements directly (RLS blocks it anyway).
// Bill-generation wiring + release-gate + settlement (Phase 2) are NOT part of
// this drawer yet -- it only manages the case itself, pre-discharge.
// ══════════════════════════════════════════════════════════════════════════════
const PAYER_LABEL = { self_pay:'Self-Pay', insurance:'Insurance', pmjay:'PM-JAY', cghs:'CGHS', echs:'ECHS', esi:'ESI', corporate:'Corporate' };

let _insAdmId = null;
let _insCase  = null;
let _insEnhancements = [];
let _decidingEnhId = null;
let _showSwitchForm = false;
// Session 312 fix: the root cause of the "document link fails" bug report -- none of these
// submit* functions guarded against a double-click, so a second click before the first RPC
// resolved fired the whole thing again (re-uploading the same file as an orphan, then hitting
// the RPC's own "already decided" guard). One shared flag, checked at the top of every submit.
let _insSubmitting = false;

window.openInsuranceDrawer = async function(admId) {
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;
  _insAdmId = admId;
  _decidingEnhId = null;
  _showSwitchForm = false;
  document.getElementById('ins-adm-id').value = admId;

  const pt = adm.patients || {}, bed = adm.beds || {}, dept = adm.departments || {};
  document.getElementById('ins-detail-card').innerHTML = `
    <div class="adm-detail-row"><span>Patient</span><strong>${_esc(pt.name || '—')}</strong></div>
    <div class="adm-detail-row"><span>Bed</span><strong>${_esc(bed.bed_number || '—')} (${_esc(bedTypeLabel(bed.bed_type))})</strong></div>
    <div class="adm-detail-row"><span>Department</span><strong>${_esc(dept.name || '—')}</strong></div>
    <div class="adm-detail-row"><span>Payer</span><strong>${_esc(PAYER_LABEL[adm.payer_type] || adm.payer_type || '—')}</strong></div>
  `;

  document.getElementById('insurance-overlay').classList.add('open');
  await _refreshInsuranceDrawer();
};

window.closeInsuranceDrawer = function() {
  document.getElementById('insurance-overlay').classList.remove('open');
  _insAdmId = null;
};

async function _refreshInsuranceDrawer() {
  const admId = _insAdmId;
  if (!admId) return;
  const body = document.getElementById('ins-body');
  body.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:20px;font-size:12.5px">Loading…</div>';

  const { data: caseRow, error: caseErr } = await supabase
    .from('ipd_insurance_cases').select('*')
    .eq('ipd_admission_id', admId).eq('status', 'open').maybeSingle();
  if (caseErr) {
    body.innerHTML = `<div style="color:var(--red);padding:10px;font-size:12.5px">${_esc(safeErrorMessage(caseErr, 'Could not load the insurance case.'))}</div>`;
    return;
  }
  _insCase = caseRow;
  _insEnhancements = [];
  if (caseRow) {
    const { data: enh } = await supabase
      .from('ipd_insurance_enhancements').select('*')
      .eq('case_id', caseRow.id).order('requested_at', { ascending: false });
    _insEnhancements = enh || [];
  }
  _renderInsuranceDrawer();
}

function _docLabel(path) {
  // Session 312 fix: this used to be a dead <a href="#" onclick="return false">, which not
  // only never opened anything (this app's CSP blocks inline onclick -- see js/utils/domEvents.js)
  // but its silent no-op is what made an EARLIER hidden-behind-the-drawer alert (bug #2) look
  // like it was caused by this click. Real signed-URL open now, via the delegated-event pattern.
  // Session 313 fix: was `.icon-btn` (fixed 30x30px square built for one emoji glyph) fighting
  // inline style overrides -- reported "grey and overlapping the text, hard to read". Own
  // page-local `.doc-link` class instead (auto-width, real padding, no inline style).
  return path
    ? `<button type="button" class="doc-link" data-onclick="openInsuranceDocument" data-onclick-a0="${_esc(path)}" title="${_esc(path)}">📄 document on file</button>`
    : '<span style="color:var(--text-muted)">—</span>';
}

window.openInsuranceDocument = async function(path) {
  const { data, error } = await supabase.storage.from('insurance-documents').createSignedUrl(path, 300);
  if (error || !data?.signedUrl) { _alert('error', safeErrorMessage(error, 'Could not open the document.')); return; }
  window.open(data.signedUrl, '_blank', 'noopener');
};

function _renderInsuranceDrawer() {
  const body = document.getElementById('ins-body');
  const adm = _admissions.find(a => a.id === _insAdmId);
  const canAct = BILLING_ROLES.includes(myRole);

  if (!_insCase) {
    body.innerHTML = `<div style="padding:14px;text-align:center;color:var(--text-muted);font-size:12.5px">
      No open insurance case for this admission (payer was switched to self-pay, or the case was already closed).
    </div>${canAct ? _switchPayerHtml(adm) : ''}`;
    return;
  }
  const c = _insCase;

  const caseSummary = `
    <div style="background:var(--cream);border:1.5px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:12.5px">
      <div><strong>${_esc(PAYER_LABEL[c.payer_type] || c.payer_type)}</strong>${c.is_cashless ? ' · Cashless' : ''}</div>
      ${c.insurer_name ? `<div>${_esc(c.insurer_name)}${c.tpa_name ? ' / ' + _esc(c.tpa_name) : ''}</div>` : ''}
      ${c.policy_number ? `<div>Policy: ${_esc(c.policy_number)}${c.member_id ? ' · Member: ' + _esc(c.member_id) : ''}</div>` : ''}
      ${c.pmjay_package_code ? `<div>Package: ${_esc(c.pmjay_package_code)}${c.pmjay_mo_approved ? ' · MO Approved ✓' : ''}</div>` : ''}
    </div>`;

  // ── Pre-authorization ──
  let preAuthHtml;
  if (!c.pre_auth_status || c.pre_auth_status === 'rejected') {
    preAuthHtml = `
      <div class="ins-section">
        <div class="ins-section-title">Pre-Authorization</div>
        ${c.pre_auth_status === 'rejected' ? `<div style="font-size:12px;color:var(--red);margin-bottom:6px">Previous request rejected: ${_esc(c.pre_auth_rejection_reason||'')} (${_docLabel(c.pre_auth_document_path)})</div>` : ''}
        ${canAct ? `
        <div class="field-row">
          <div class="field"><label>Amount to request</label><input type="number" min="0" step="0.01" id="pa-req-amount" placeholder="₹"/></div>
          <div class="field" style="align-self:flex-end"><button class="btn btn-sm btn-primary" data-onclick="submitPreAuthRequest">Request Pre-Auth</button></div>
        </div>` : '<div style="font-size:12px;color:var(--text-muted)">No pre-authorization requested yet.</div>'}
      </div>`;
  } else if (c.pre_auth_status === 'pending') {
    preAuthHtml = `
      <div class="ins-section">
        <div class="ins-section-title">Pre-Authorization — ₹${Number(c.pre_auth_requested_amount).toLocaleString('en-IN')} requested, awaiting decision</div>
        ${canAct ? `
        <div class="field-row">
          <div class="field"><label>Approved amount (if approved)</label><input type="number" min="0" step="0.01" id="pa-dec-amount"/></div>
          <div class="field"><label>Insurer reference # <span class="req">*</span></label><input type="text" id="pa-dec-ref"/></div>
        </div>
        <div class="field-row">
          <div class="field"><label>Decision document <span class="req">*</span></label><input type="file" id="pa-dec-doc"/></div>
          <div class="field"><label>Rejection reason (if rejected)</label><input type="text" id="pa-dec-reason"/></div>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-sm btn-primary" data-onclick="submitPreAuthDecision" data-onclick-a0="approved">Record Approved</button>
          <button class="btn btn-sm btn-secondary" data-onclick="submitPreAuthDecision" data-onclick-a0="rejected">Record Rejected</button>
        </div>` : ''}
      </div>`;
  } else {
    preAuthHtml = `
      <div class="ins-section">
        <div class="ins-section-title">Pre-Authorization — ${c.pre_auth_status === 'approved' ? '✅ Approved' : '❌ Rejected'}</div>
        <div style="font-size:12.5px">Requested ₹${Number(c.pre_auth_requested_amount||0).toLocaleString('en-IN')} · Approved ₹${Number(c.pre_auth_approved_amount||0).toLocaleString('en-IN')} · Rejected ₹${Number(c.pre_auth_rejected_amount||0).toLocaleString('en-IN')}</div>
        <div style="font-size:12px;color:var(--text-mid)">Ref: ${_esc(c.pre_auth_reference_number||'—')} · ${_docLabel(c.pre_auth_document_path)}</div>
      </div>`;
  }

  // ── Enhancements ──
  const enhRows = _insEnhancements.map(e => {
    const isDeciding = _decidingEnhId === e.id;
    let row = `<div style="border-bottom:1px solid var(--border);padding:6px 0;font-size:12.5px">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <span>₹${Number(e.requested_amount).toLocaleString('en-IN')} requested ${new Date(e.requested_at).toLocaleString('en-IN', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit', timeZone: 'Asia/Kolkata' })}</span>
        <span style="font-weight:600;color:${e.status==='approved'?'var(--green-deep)':e.status==='rejected'?'var(--red)':'#a86a00'}">${e.status}</span>
      </div>`;
    if (e.status === 'pending' && canAct) {
      row += isDeciding
        ? `<div style="margin-top:6px">
             <div class="field-row">
               <div class="field"><label>Approved amount</label><input type="number" min="0" step="0.01" id="enh-dec-amount"/></div>
               <div class="field"><label>Insurer reference # <span class="req">*</span></label><input type="text" id="enh-dec-ref"/></div>
             </div>
             <div class="field-row">
               <div class="field"><label>Decision document <span class="req">*</span></label><input type="file" id="enh-dec-doc"/></div>
               <div class="field"><label>Rejection reason (if rejected)</label><input type="text" id="enh-dec-reason"/></div>
             </div>
             <div style="display:flex;gap:8px">
               <button class="btn btn-sm btn-primary" data-onclick="submitEnhancementDecision" data-onclick-a0="${e.id}" data-onclick-a1="approved">Record Approved</button>
               <button class="btn btn-sm btn-secondary" data-onclick="submitEnhancementDecision" data-onclick-a0="${e.id}" data-onclick-a1="rejected">Record Rejected</button>
               <button class="btn btn-sm btn-secondary" data-onclick="toggleEnhDecision" data-onclick-a0="">Cancel</button>
             </div>
           </div>`
        : `<button class="btn btn-sm btn-outline" style="margin-top:4px" data-onclick="toggleEnhDecision" data-onclick-a0="${e.id}">Decide</button>`;
    } else if (e.status !== 'pending') {
      row += `<div style="font-size:11.5px;color:var(--text-mid)">Decided ₹${Number(e.decided_amount||0).toLocaleString('en-IN')} · Ref: ${_esc(e.reference_number||'—')} · ${_docLabel(e.document_path)}${e.rejection_reason ? ' · ' + _esc(e.rejection_reason) : ''}</div>`;
    }
    return row + `</div>`;
  }).join('') || '<div style="font-size:12px;color:var(--text-muted)">No enhancement requests yet.</div>';

  // Session 312 -- server-enforced too (request_enhancement RPC), this is just the matching
  // UI: an enhancement only makes sense once the base pre-authorization has been approved.
  // Session 313 -- also server-enforced: only one pending enhancement at a time.
  const preAuthApproved = c.pre_auth_status === 'approved';
  const hasPendingEnh = _insEnhancements.some(e => e.status === 'pending');
  const enhHtml = `
    <div class="ins-section">
      <div class="ins-section-title">Enhancements</div>
      ${enhRows}
      ${canAct ? (!preAuthApproved
        ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px">Available once pre-authorization is approved.</div>`
        : hasPendingEnh
        ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px">A request is already pending — decide it before requesting another.</div>`
        : `
      <div class="field-row" style="margin-top:8px">
        <div class="field"><label>New enhancement amount</label><input type="number" min="0" step="0.01" id="enh-req-amount" placeholder="₹"/></div>
        <div class="field" style="align-self:flex-end"><button class="btn btn-sm btn-primary" data-onclick="submitEnhancementRequest">Request Enhancement</button></div>
      </div>`) : ''}
    </div>`;

  // ── Final approval ──
  // Session 312: matches record_final_approval()'s own rule -- a cashless (non-PMJAY) case
  // needs an approved pre-auth first; reimbursement and PM-JAY skip pre-auth entirely by design.
  const finalBlockedCashless = c.payer_type !== 'pmjay' && c.is_cashless === true && !preAuthApproved;
  const finalHtml = `
    <div class="ins-section">
      <div class="ins-section-title">Final Approval${c.final_approval_at ? ' — recorded' : ''}</div>
      ${c.final_approval_at ? `<div style="font-size:12.5px">₹${Number(c.final_approval_amount||0).toLocaleString('en-IN')} approved${c.non_payable_amount ? ' · ₹'+Number(c.non_payable_amount).toLocaleString('en-IN')+' non-payable' : ''} · Ref: ${_esc(c.final_approval_reference_number||'—')} · ${_docLabel(c.final_approval_document_path)}</div>` : ''}
      ${finalBlockedCashless ? `<div style="font-size:11.5px;color:var(--red);margin-top:4px">This is a cashless case — pre-authorization must be approved before final approval.</div>` : ''}
      ${canAct && !finalBlockedCashless ? `
      <div class="field-row">
        <div class="field"><label>Approved amount</label><input type="number" min="0" step="0.01" id="fa-amount"/></div>
        <div class="field"><label>Non-payable amount</label><input type="number" min="0" step="0.01" id="fa-nonpayable" value="0"/></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Insurer reference # <span class="req">*</span></label><input type="text" id="fa-ref"/></div>
        <div class="field"><label>Decision document <span class="req">*</span></label><input type="file" id="fa-doc"/></div>
      </div>
      <div class="field"><label>Rejection reason (if rejected)</label><input type="text" id="fa-reason"/></div>
      <div style="display:flex;gap:8px">
        <button class="btn btn-sm btn-primary" data-onclick="submitFinalApproval" data-onclick-a0="approved">Record Approved</button>
        <button class="btn btn-sm btn-secondary" data-onclick="submitFinalApproval" data-onclick-a0="rejected">Record Rejected</button>
      </div>` : ''}
    </div>`;

  body.innerHTML = caseSummary + preAuthHtml + enhHtml + finalHtml + (canAct ? _switchPayerHtml(adm) : '');
}

function _switchPayerHtml(adm) {
  if (!_showSwitchForm) {
    return `<div class="ins-section"><button class="btn btn-sm btn-outline" data-onclick="toggleSwitchForm">Switch Payer…</button></div>`;
  }
  return `
    <div class="ins-section">
      <div class="ins-section-title">Switch Payer</div>
      <div class="field">
        <label>New Payer Type <span class="req">*</span></label>
        <select id="sw-payer-type" data-onchange="onSwitchPayerTypeChange" data-onchange-a0="@value">
          <option value="">— Select —</option>
          ${Object.keys(PAYER_LABEL).map(p => `<option value="${p}">${PAYER_LABEL[p]}</option>`).join('')}
        </select>
      </div>
      <div id="sw-insurer-fields" style="display:none">
        <div class="field-row">
          <div class="field"><label>Insurer / Scheme</label><input type="text" id="sw-insurer"/></div>
          <div class="field"><label>TPA</label><input type="text" id="sw-tpa"/></div>
        </div>
        <div class="field-row">
          <div class="field"><label>Policy Number</label><input type="text" id="sw-policy"/></div>
          <div class="field"><label>Member ID</label><input type="text" id="sw-member"/></div>
        </div>
        <div class="field" id="sw-pmjay-field" style="display:none"><label>PM-JAY Package Code</label><input type="text" id="sw-pmjay"/></div>
        <!-- Session 313 -- hidden for pmjay/cghs/echs/esi: server forces cashless=true, never asked. -->
        <div class="field" id="sw-cashless-field">
          <label>Cashless or Reimbursement <span class="req">*</span></label>
          <div style="display:flex;gap:16px;margin-top:4px">
            <label style="display:flex;align-items:center;gap:5px;font-size:12.5px;cursor:pointer;font-weight:400;text-transform:none;letter-spacing:normal">
              <input type="radio" name="sw-cashless" value="cashless"/> Cashless</label>
            <label style="display:flex;align-items:center;gap:5px;font-size:12.5px;cursor:pointer;font-weight:400;text-transform:none;letter-spacing:normal">
              <input type="radio" name="sw-cashless" value="reimbursement"/> Reimbursement</label>
          </div>
        </div>
      </div>
      <div class="field"><label>Reason <span class="req">*</span></label><input type="text" id="sw-reason" placeholder="at least 5 characters"/></div>
      <div style="display:flex;gap:8px">
        <button class="btn btn-sm btn-primary" data-onclick="submitPayerSwitch">Confirm Switch</button>
        <button class="btn btn-sm btn-secondary" data-onclick="toggleSwitchForm">Cancel</button>
      </div>
    </div>`;
}

window.toggleSwitchForm = function() { _showSwitchForm = !_showSwitchForm; _renderInsuranceDrawer(); };
window.toggleEnhDecision = function(id) { _decidingEnhId = id || null; _renderInsuranceDrawer(); };
window.onSwitchPayerTypeChange = function(val) {
  document.getElementById('sw-insurer-fields').style.display = val && val !== 'self_pay' ? '' : 'none';
  document.getElementById('sw-pmjay-field').style.display = val === 'pmjay' ? '' : 'none';
  const isScheme = ADVANCE_SCHEME_PAYERS.includes(val);
  document.getElementById('sw-cashless-field').style.display = (val && val !== 'self_pay' && !isScheme) ? '' : 'none';
  if (!val || val === 'self_pay' || isScheme) document.querySelectorAll('input[name="sw-cashless"]').forEach(r => r.checked = false);
};

// Uploads to the private 'insurance-documents' bucket, tenant/admission/case-scoped
// path (matches the RLS folder-prefix check in sql/session311_ipd_insurance_phase1.sql).
// Returns the storage path (not a public URL -- the bucket is private).
async function _uploadInsuranceDoc(fileInputId, subDir) {
  const input = document.getElementById(fileInputId);
  const file = input?.files?.[0];
  if (!file) return null;
  const path = `${tenantId}/${_insAdmId}/${subDir}/${Date.now()}_${file.name}`;
  const { error } = await supabase.storage.from('insurance-documents').upload(path, file);
  if (error) throw new Error(safeErrorMessage(error, 'Could not upload the document.'));
  return path;
}

// Session 312 fix -- shared busy-guard: every submit* below starts with this, so a
// double-click can't fire the same action (and its file upload) twice.
// Session 312 fix (confirmed root cause of the double-submit bug): a logic flag alone stops
// the second call from doing anything real, but the button itself stayed clickable-looking,
// so this also disables every button in the open drawer's body for the duration of the
// request -- matches saveAdmission()'s own existing btn.disabled pattern for the admit form.
function _insGuardStart() {
  if (_insSubmitting) return false;
  _insSubmitting = true;
  document.querySelectorAll('#ins-body button').forEach(b => b.disabled = true);
  return true;
}
function _insGuardEnd() {
  _insSubmitting = false;
  // On success this is moot (the drawer body was just replaced by _refreshInsuranceDrawer()'s
  // re-render, so these are detached nodes) -- on failure the same buttons are still live and
  // need re-enabling so the user can correct the form and retry.
  document.querySelectorAll('#ins-body button').forEach(b => b.disabled = false);
}

function _radioValue(name) {
  const el = document.querySelector(`input[name="${name}"]:checked`);
  return el ? el.value : null;
}

window.submitPreAuthRequest = async function() {
  if (!_insGuardStart()) return;
  try {
    const amount = Number(document.getElementById('pa-req-amount').value);
    if (!amount || amount <= 0) { _alert('error','Enter a valid amount.'); return; }
    const { error } = await supabase.rpc('request_pre_auth', { p_case_id: _insCase.id, p_amount: amount });
    if (error) { _alert('error', safeErrorMessage(error, 'Could not request pre-authorization.')); return; }
    await _refreshInsuranceDrawer();
  } finally { _insGuardEnd(); }
};

window.submitPreAuthDecision = async function(status) {
  if (!_insGuardStart()) return;
  try {
    const amount = document.getElementById('pa-dec-amount').value;
    const ref    = document.getElementById('pa-dec-ref').value.trim();
    const reason = document.getElementById('pa-dec-reason').value.trim();
    if (!ref) { _alert('error','Enter the insurer reference number.'); return; }
    if (status === 'rejected' && !reason) { _alert('error','Enter a rejection reason.'); return; }
    let docPath;
    try { docPath = await _uploadInsuranceDoc('pa-dec-doc', 'preauth'); }
    catch (e) { _alert('error', e.message); return; }
    if (!docPath) { _alert('error','Select the decision document to upload.'); return; }
    const { error } = await supabase.rpc('record_pre_auth_decision', {
      p_case_id: _insCase.id, p_status: status,
      p_approved_amount: status === 'approved' ? Number(amount || 0) : null,
      p_reference_number: ref, p_document_path: docPath,
      p_rejection_reason: status === 'rejected' ? reason : null,
    });
    if (error) { _alert('error', safeErrorMessage(error, 'Could not record the decision.')); return; }
    await _refreshInsuranceDrawer();
  } finally { _insGuardEnd(); }
};

window.submitEnhancementRequest = async function() {
  if (!_insGuardStart()) return;
  try {
    const amount = Number(document.getElementById('enh-req-amount').value);
    if (!amount || amount <= 0) { _alert('error','Enter a valid amount.'); return; }
    const { error } = await supabase.rpc('request_enhancement', { p_case_id: _insCase.id, p_amount: amount });
    if (error) { _alert('error', safeErrorMessage(error, 'Could not request an enhancement.')); return; }
    document.getElementById('enh-req-amount').value = '';
    await _refreshInsuranceDrawer();
  } finally { _insGuardEnd(); }
};

window.submitEnhancementDecision = async function(enhId, status) {
  if (!_insGuardStart()) return;
  try {
    const amount = document.getElementById('enh-dec-amount').value;
    const ref    = document.getElementById('enh-dec-ref').value.trim();
    const reason = document.getElementById('enh-dec-reason').value.trim();
    if (!ref) { _alert('error','Enter the insurer reference number.'); return; }
    if (status === 'rejected' && !reason) { _alert('error','Enter a rejection reason.'); return; }
    let docPath;
    try { docPath = await _uploadInsuranceDoc('enh-dec-doc', `enh-${enhId}`); }
    catch (e) { _alert('error', e.message); return; }
    if (!docPath) { _alert('error','Select the decision document to upload.'); return; }
    const { error } = await supabase.rpc('record_enhancement_decision', {
      p_enhancement_id: enhId, p_status: status,
      p_decided_amount: status === 'approved' ? Number(amount || 0) : null,
      p_reference_number: ref, p_document_path: docPath,
      p_rejection_reason: status === 'rejected' ? reason : null,
    });
    if (error) { _alert('error', safeErrorMessage(error, 'Could not record the decision.')); return; }
    _decidingEnhId = null;
    await _refreshInsuranceDrawer();
  } finally { _insGuardEnd(); }
};

window.submitFinalApproval = async function(status) {
  if (!_insGuardStart()) return;
  try {
    const amount     = document.getElementById('fa-amount').value;
    const nonPayable = Number(document.getElementById('fa-nonpayable').value || 0);
    const ref        = document.getElementById('fa-ref').value.trim();
    const reason     = document.getElementById('fa-reason').value.trim();
    if (!ref) { _alert('error','Enter the insurer reference number.'); return; }
    if (status === 'rejected' && !reason) { _alert('error','Enter a rejection reason.'); return; }
    let docPath;
    try { docPath = await _uploadInsuranceDoc('fa-doc', 'final'); }
    catch (e) { _alert('error', e.message); return; }
    if (!docPath) { _alert('error','Select the decision document to upload.'); return; }
    const { error } = await supabase.rpc('record_final_approval', {
      p_case_id: _insCase.id, p_status: status,
      p_amount: status === 'approved' ? Number(amount || 0) : null,
      p_reference_number: ref, p_document_path: docPath,
      p_non_payable_amount: nonPayable,
      p_rejection_reason: status === 'rejected' ? reason : null,
    });
    if (error) { _alert('error', safeErrorMessage(error, 'Could not record the final approval.')); return; }
    await _refreshInsuranceDrawer();
  } finally { _insGuardEnd(); }
};

window.submitPayerSwitch = async function() {
  if (!_insGuardStart()) return;
  try {
    const newPayer = document.getElementById('sw-payer-type').value;
    const reason    = document.getElementById('sw-reason').value.trim();
    if (!newPayer) { _alert('error','Select the new payer type.'); return; }
    if (reason.length < 5) { _alert('error','Enter a reason (at least 5 characters).'); return; }
    // Session 312 fix: this used to hardcode p_is_cashless:false unconditionally -- exactly
    // the same "silent default" bug reported for the admit form, just on the switch-payer path.
    // Session 313 -- a scheme payer (pmjay/cghs/echs/esi) never asks this; server forces true.
    const isSchemeSwitch = ADVANCE_SCHEME_PAYERS.includes(newPayer);
    const cashlessChoice = (newPayer !== 'self_pay' && !isSchemeSwitch) ? _radioValue('sw-cashless') : null;
    if (newPayer !== 'self_pay' && !isSchemeSwitch && !cashlessChoice) { _alert('error','Choose Cashless or Reimbursement.'); return; }
    const { error } = await supabase.rpc('switch_ipd_payer', {
      p_admission_id: _insAdmId, p_new_payer_type: newPayer, p_reason: reason,
      p_insurer_name: document.getElementById('sw-insurer')?.value.trim() || null,
      p_tpa_name: document.getElementById('sw-tpa')?.value.trim() || null,
      p_policy_number: document.getElementById('sw-policy')?.value.trim() || null,
      p_member_id: document.getElementById('sw-member')?.value.trim() || null,
      p_pmjay_package_code: document.getElementById('sw-pmjay')?.value.trim() || null,
      p_is_cashless: cashlessChoice === null ? null : cashlessChoice === 'cashless',
    });
    if (error) { _alert('error', safeErrorMessage(error, 'Could not switch the payer.')); return; }
    _showSwitchForm = false;
    await loadAll();      // admission's payer_type changed -- refresh the list (icon visibility etc.)
    await _refreshInsuranceDrawer();
  } finally { _insGuardEnd(); }
};

const KIND_LABEL = { advance: 'Advance', deposit: 'Deposit', payment: 'Payment', refund: 'Refund' };
const VOID_ROLES = ['accountant', 'finance_manager', 'super_admin'];

let _acctAdmId      = null;
let _lastAcct        = null;
let _lastReceipts    = [];
let _lastCharges     = null;
let _lastNewReceipts = null;
let _voidingId       = null;

window.openAccountDrawer = async function(admId) {
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;
  _acctAdmId = admId;
  _lastNewReceipts = null;
  _voidingId = null;
  document.getElementById('acct-adm-id').value = admId;

  const pt = adm.patients || {}, bed = adm.beds || {}, dept = adm.departments || {};
  document.getElementById('acct-detail-card').innerHTML = `
    <div class="adm-detail-row"><span>Patient</span><strong>${_esc(pt.name || '—')}</strong></div>
    <div class="adm-detail-row"><span>Bed</span><strong>${_esc(bed.bed_number || '—')} (${_esc(bedTypeLabel(bed.bed_type))})</strong></div>
    <div class="adm-detail-row"><span>Department</span><strong>${_esc(dept.name || '—')}</strong></div>
    <div class="adm-detail-row"><span>Status</span><strong>${_esc(_statusLabel(adm.status))}</strong></div>
  `;

  document.getElementById('acct-overlay').classList.add('open');
  await _refreshAccountDrawer();
};

window.closeAccountDrawer = function() {
  document.getElementById('acct-overlay').classList.remove('open');
  _acctAdmId = null;
};

async function _refreshAccountDrawer() {
  const admId = _acctAdmId;
  if (!admId) return;
  const body = document.getElementById('acct-body');
  body.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:20px;font-size:12.5px">Loading…</div>';

  const adm = _admissions.find(a => a.id === admId);
  const [{ data: acc, error: accErr }, { data: receipts, error: rcErr }] = await Promise.all([
    supabase.rpc('get_ipd_account', { p_adm: admId }),
    supabase.from('patient_payments').select('*').eq('ipd_admission_id', admId).order('received_at', { ascending: false }),
  ]);
  if (accErr || !acc) {
    body.innerHTML = `<div style="color:var(--red);padding:10px;font-size:12.5px">${_esc(safeErrorMessage(accErr, 'Could not load the account.'))}</div>`;
    return;
  }
  if (rcErr) _alert('error', safeErrorMessage(rcErr, 'Could not load receipts.'));

  let chargesToDate = null;
  if (!acc.bill_id && adm) chargesToDate = await computeIpdChargesToDate({ supabase, tenantId, admission: adm });

  _renderAccountDrawer(acc, receipts || [], chargesToDate);
}

function _fmtMoney(v) {
  return '₹' + Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// One row per payment mode (a mode can only appear once per record_ipd_payments
// call anyway — the DB rejects a duplicate — so a fixed 5-row grid instead of a
// dynamic add-row list keeps this simple and matches that rule exactly).
function _modeRowsHtml(prefix) {
  return `<div style="margin-bottom:6px">` + PAYMENT_MODES.map(m => `
    <div style="display:grid;grid-template-columns:64px 1fr 1.3fr;gap:6px;align-items:center;margin-bottom:6px">
      <span style="font-size:12px;font-weight:600;color:var(--text-mid)">${MODE_LABEL[m]}</span>
      <input type="number" min="0" step="0.01" placeholder="₹ amount" id="${prefix}-amt-${m}"
        style="height:32px;border:1.5px solid var(--border);border-radius:6px;padding:0 8px;font-size:12.5px"/>
      <input type="text" placeholder="${m === 'cash' ? '(no reference needed)' : 'reference — required'}" id="${prefix}-ref-${m}" ${m === 'cash' ? 'disabled' : ''}
        style="height:32px;border:1.5px solid var(--border);border-radius:6px;padding:0 8px;font-size:12.5px${m === 'cash' ? ';background:var(--cream)' : ''}"/>
    </div>`).join('') + `</div>`;
}

function _readModeRows(prefix) {
  const lines = [];
  for (const m of PAYMENT_MODES) {
    const amt = Number(document.getElementById(`${prefix}-amt-${m}`)?.value);
    if (amt > 0) {
      lines.push({ mode: m, amount: amt, reference: document.getElementById(`${prefix}-ref-${m}`)?.value?.trim() || null });
    }
  }
  return lines;
}

function _receiptRowHtml(r, isClosed) {
  const voided  = !!r.voided_at;
  const sameDay = localDateStr(new Date(r.received_at)) === todayLocalStr();
  const canVoid = !voided && !isClosed && sameDay && VOID_ROLES.includes(myRole);
  const rowStyle = voided ? 'text-decoration:line-through;color:var(--text-muted)' : '';

  let actionCell;
  if (_voidingId === r.id) {
    actionCell = `<div style="display:flex;gap:4px;align-items:center;white-space:nowrap">
      <input type="text" id="void-reason-${r.id}" placeholder="reason" style="height:26px;font-size:11px;width:90px;border:1.5px solid var(--border);border-radius:5px;padding:0 6px"/>
      <button class="icon-btn" data-onclick="confirmVoidReceipt" data-onclick-a0="${r.id}" title="Confirm void" style="font-size:11px;color:var(--red)">&#10003;</button>
      <button class="icon-btn" data-onclick="toggleVoidRow" data-onclick-a0="${r.id}" title="Cancel">&#10005;</button>
    </div>`;
  } else {
    actionCell = `<button class="icon-btn" data-onclick="printAccountReceipt" data-onclick-a0="${r.id}" title="Print receipt" style="font-size:11px">&#128424;</button>` +
      (canVoid ? `<button class="icon-btn" data-onclick="toggleVoidRow" data-onclick-a0="${r.id}" title="Void (same day only)" style="font-size:11px;color:var(--red)">&#8856;</button>` : '');
  }

  return `<tr style="${rowStyle}">
      <td style="padding:5px 4px">${new Date(r.received_at).toLocaleString('en-IN', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit', timeZone: 'Asia/Kolkata' })}</td>
      <td style="padding:5px 4px">${_esc(r.receipt_no)}</td>
      <td style="padding:5px 4px">${KIND_LABEL[r.kind] || r.kind}</td>
      <td style="padding:5px 4px">${MODE_LABEL[r.mode] || r.mode}${r.reference ? ' · ' + _esc(r.reference) : ''}</td>
      <td style="padding:5px 4px;text-align:right;font-weight:600">${_fmtMoney(r.amount)}</td>
      <td style="padding:5px 4px;white-space:nowrap">${actionCell}</td>
    </tr>${voided ? `<tr style="${rowStyle}"><td colspan="6" style="padding:0 4px 8px;font-size:10.5px">VOID — ${_esc(r.void_reason || '')}</td></tr>` : ''}`;
}

function _renderAccountDrawer(acc, receipts, chargesToDate) {
  _lastAcct = acc; _lastReceipts = receipts; _lastCharges = chargesToDate;

  const isClosed = ['paid_cleared', 'discharged'].includes(acc.admission_status);
  const hasBill  = !!acc.bill_id;
  const isDraft  = hasBill && acc.document_status && acc.document_status !== 'finalized';
  const balance  = Number(acc.balance) || 0;
  // acc.held = advances + deposits - pre-bill refunds. Once a bill exists that whole
  // amount is credited to it (bills.advance_credited), so it is no longer money the
  // hospital is holding for the patient -- unapplied balance is 0 (any excess over the
  // bill total surfaces as "Refund Due", not as held money).
  const heldTotal = Number(acc.held) || 0;
  const unapplied = hasBill ? 0 : heldTotal;

  let html = '';

  if (_lastNewReceipts && _lastNewReceipts.length) {
    html += `<div style="background:var(--green-light);border:1px solid #b8ddc6;border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:12px">
      <strong>Recorded.</strong> Print:
      ${_lastNewReceipts.map(r => `<button class="btn btn-secondary btn-sm" style="height:26px;padding:0 8px;font-size:11px;margin-left:6px" data-onclick="printAccountReceipt" data-onclick-a0="${r.id}">&#128424; ${_esc(r.receipt_no)}</button>`).join('')}
    </div>`;
  }

  // ── Summary ──
  html += `<div class="sec" style="margin-top:0">Summary</div>`;
  html += `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">
    <div style="background:var(--cream);border:1px solid var(--border);border-radius:8px;padding:10px 12px">
      <div style="font-size:10.5px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.3px">Money Held</div>
      <div style="font-size:17px;font-weight:700;color:var(--green-deep)">${_fmtMoney(unapplied)}</div>
      ${hasBill && heldTotal > 0 ? `<div style="font-size:10.5px;color:var(--text-muted);margin-top:2px">Advance ${_fmtMoney(heldTotal)} applied to bill</div>` : ''}
    </div>`;
  if (!hasBill) {
    html += `<div style="background:var(--cream);border:1px solid var(--border);border-radius:8px;padding:10px 12px">
      <div style="font-size:10.5px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.3px">Charges So Far (est.)</div>
      <div style="font-size:17px;font-weight:700;color:var(--text-dark)">${_fmtMoney(chargesToDate?.total || 0)}</div>
    </div>`;
  } else {
    html += `<div style="background:var(--cream);border:1px solid var(--border);border-radius:8px;padding:10px 12px">
      <div style="font-size:10.5px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.3px">${balance < 0 ? 'Refund Due' : 'Balance Due'}</div>
      <div style="font-size:17px;font-weight:700;color:${balance > 0 ? 'var(--red)' : 'var(--green-deep)'}">${_fmtMoney(Math.abs(balance))}</div>
    </div>`;
  }
  html += `</div>`;

  if (!hasBill) {
    html += `<div style="font-size:11.5px;color:var(--text-muted);margin-bottom:10px">
      ${chargesToDate?.tariff?.error ? `⚠ ${_esc(chargesToDate.tariff.error)}` : `${chargesToDate?.tariff?.days || 0} day(s) room${chargesToDate?.charges?.length ? ' + ' + chargesToDate.charges.length + ' stay charge(s)' : ''} — estimate only, excludes tax.`}
    </div>`;
    html += `<button class="btn btn-secondary btn-sm" data-onclick="printInterimBillBtn" style="margin-bottom:16px">&#128424; Print Interim Bill</button>`;
  }

  // ── Bill block ──
  if (hasBill) {
    // Paid and refunded shown as separate lines, not netted into one figure -- a
    // refund-only bill used to show "Paid So Far: ₹-2,500.00" here, which reads as an
    // error rather than a refund even though the underlying paid_net math is correct.
    // Computed from the same receipts already loaded for the list below (matches
    // _ipd_account()'s own paid_net definition: payments minus post-bill refunds,
    // voided rows excluded) rather than a second round trip.
    const paidTotal = receipts
      .filter(r => r.kind === 'payment' && !r.voided_at)
      .reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const refundedTotal = receipts
      .filter(r => r.kind === 'refund' && r.bill_id && !r.voided_at)
      .reduce((s, r) => s + (Number(r.amount) || 0), 0);

    html += `<div class="sec">Bill</div>`;
    html += `<div class="adm-detail-card" style="margin-bottom:14px">
      <div class="adm-detail-row"><span>Document</span><strong>${_esc(acc.document_number || 'Legacy bill')}</strong></div>
      <div class="adm-detail-row"><span>Bill Total</span><strong>${_fmtMoney(acc.final_amount)}</strong></div>
      ${Number(acc.insurance_approved) > 0 ? `<div class="adm-detail-row"><span>Insurance Approved</span><strong>${_fmtMoney(acc.insurance_approved)}</strong></div>` : ''}
      <div class="adm-detail-row"><span>Advance / Deposits Credited</span><strong>${_fmtMoney(acc.held)}</strong></div>
      <div class="adm-detail-row"><span>Paid</span><strong>${_fmtMoney(paidTotal)}</strong></div>
      ${refundedTotal > 0 ? `<div class="adm-detail-row"><span>Refunded</span><strong>${_fmtMoney(refundedTotal)}</strong></div>` : ''}
      ${Number(acc.credited) > 0 ? `<div class="adm-detail-row"><span>Credit Notes</span><strong>− ${_fmtMoney(acc.credited)}</strong></div>` : ''}
      <div class="adm-detail-row"><span>Status</span><strong>${_esc((acc.bill_status || '').toUpperCase())}</strong></div>
    </div>
    <button class="btn btn-secondary btn-sm" data-onclick="printFinalBillBtn" style="margin-bottom:16px">&#129534; Final Bill</button>
    <div id="acct-cn"></div>`;
  }

  // ── Actions ──
  if (isClosed) {
    html += `<div style="background:var(--green-light);border:1px solid #b8ddc6;border-radius:8px;padding:10px 12px;margin-bottom:16px;font-size:12.5px;font-weight:600;color:var(--green-deep)">
      ✅ ${acc.payer_type === 'self_pay' ? 'Paid — admission released.' : 'Account closed.'}
    </div>`;
  } else if (isDraft) {
    html += `<div style="background:#fffbea;border:1px solid #f0d878;border-radius:8px;padding:10px 12px;margin-bottom:16px;font-size:12.5px;color:#7a5a00">
      This GST bill is still a draft — finalise it (open 💰 Generate Bill again) before collecting.
    </div>`;
  } else if (!hasBill) {
    html += `<div class="sec">Add Deposit</div>${_modeRowsHtml('dep')}
      <div style="display:flex;justify-content:flex-end;margin-bottom:16px"><button class="btn btn-primary btn-sm" data-onclick="submitAccountDeposit">+ Add Deposit</button></div>`;
    if (unapplied > 0) {
      html += `<div class="sec">Refund</div>${_modeRowsHtml('rfd')}
        <div class="field" style="margin-top:2px"><label>Reason <span class="req">*</span></label><input type="text" id="rfd-reason" placeholder="e.g. patient request"/></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:16px"><button class="btn btn-secondary btn-sm" data-onclick="submitAccountRefund">Refund</button></div>`;
    }
  } else {
    if (balance > 0) {
      html += `<div class="sec">Collect</div>${_modeRowsHtml('pay')}
        <div style="display:flex;justify-content:flex-end;margin-bottom:16px"><button class="btn btn-primary btn-sm" data-onclick="submitAccountPayment">Collect</button></div>`;
    }
    if (balance < 0) {
      html += `<div class="sec">Refund Excess</div>${_modeRowsHtml('rfd')}
        <div class="field" style="margin-top:2px"><label>Reason <span class="req">*</span></label><input type="text" id="rfd-reason" placeholder="e.g. excess advance"/></div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:16px"><button class="btn btn-secondary btn-sm" data-onclick="submitAccountRefund">Refund</button></div>`;
    }
    if (balance === 0 && acc.payer_type !== 'self_pay') {
      html += `<div style="font-size:12px;color:var(--text-muted);margin-bottom:16px">Patient share settled. Awaiting insurance final approval (next update).</div>`;
    }
  }

  // Session 345o (TODO §191): cancel an unpaid / deposit-settled GST bill (super admin / finance manager) + the cancelled bills
  html += `<div id="acct-cancel"></div><div id="acct-cancelled"></div>`;

  // ── Receipts list ──
  html += `<div class="sec">Receipts</div>`;
  html += receipts.length
    ? `<div style="overflow-x:auto"><table style="width:100%;font-size:11.5px;border-collapse:collapse">
        <thead><tr style="text-align:left;color:var(--text-muted)"><th style="padding:5px 4px">Date</th><th style="padding:5px 4px">Receipt</th><th style="padding:5px 4px">Kind</th><th style="padding:5px 4px">Mode</th><th style="padding:5px 4px;text-align:right">Amount</th><th></th></tr></thead>
        <tbody>${receipts.map(r => _receiptRowHtml(r, isClosed)).join('')}</tbody>
      </table></div>`
    : `<div style="text-align:center;color:var(--text-muted);padding:12px;font-size:12.5px">No receipts yet.</div>`;

  document.getElementById('acct-body').innerHTML = html;
  if (hasBill) _renderAccountCreditNotes(acc);
  const admId = _acctAdmId;
  if (canOfferCancel(myRole, getCurrentSecondaryRole(), acc)) {
    renderCancelBill(document.getElementById('acct-cancel'), { supabase, acc, onDone: async () => {
      _alert('success', `${acc.document_number || 'The bill'} cancelled — the admission is back at "charges locked"; generate the corrected bill.`);
      await loadAll();
      await _refreshAccountDrawer();
    } });
  }
  renderCancelledBills(document.getElementById('acct-cancelled'), { supabase, admId,
    // opened straight from the click (no await first), so the browser never blocks it as a pop-up
    onReprint: billId => window.open(`printFinalBill.html?adm=${encodeURIComponent(admId)}&bill=${encodeURIComponent(billId)}`, '_blank') });
}

// Session 345h: "Credit notes against this bill" in the account (screens only -- the final-bill print never changes, D8): each
// note (print), a cash refund still due with its payout from THIS person's shift (D4), and "Ask for a credit note" (D1)
async function _renderAccountCreditNotes(acc) {
  const slot = document.getElementById('acct-cn');
  if (!slot) return;
  const bill = { document_type: acc.document_type, bill_type: 'ipd', cancelled: acc.document_status === 'cancelled' };
  // owner, 13 Oct 2026: "Ask" only while the server says the bill can still be credited (eligible + a remainder)
  const [map, canAsk] = await Promise.all([creditNotesForBills(supabase, [acc.bill_id]),
    acc.bill_status === 'paid' && canAskCreditNote(myRole, bill) ? canStillCredit(supabase, acc.bill_id) : false]);
  if (document.getElementById('acct-cn') !== slot) return;          // the drawer was re-rendered meanwhile
  const entry = map[acc.bill_id];
  const sec = document.createElement('div');
  if (entry || canAsk) {
    const h = document.createElement('div'); h.className = 'sec'; h.textContent = 'Credit Notes'; sec.appendChild(h);
  }
  const links = creditNoteLinks(entry);
  if (links) sec.appendChild(links);
  for (const n of entry?.notes || []) {
    if (n.refund_status === 'due' && PAYOUT_ROLES.includes(myRole)) {
      const row = document.createElement('div'); row.style.margin = '6px 0';
      row.appendChild(payoutBox(supabase, { ...n, patient: null }, () => _refreshAccountDrawer()));
      sec.appendChild(row);
    }
  }
  if (canAsk) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-secondary btn-sm'; b.style.margin = '6px 0 16px';
    b.textContent = '↶ Ask for a credit note';
    b.addEventListener('click', () => openCreditNoteAsk({ supabase, billId: acc.bill_id, onDone: () => _refreshAccountDrawer() }));
    sec.appendChild(b);
  }
  slot.replaceChildren(sec);
}

window.submitAccountDeposit = async function() {
  const lines = _readModeRows('dep');
  if (!lines.length) { _alert('error', 'Enter at least one amount.'); return; }
  await _submitAccountLedger('deposit', lines, null);
};

window.submitAccountPayment = async function() {
  const lines = _readModeRows('pay');
  if (!lines.length) { _alert('error', 'Enter at least one amount.'); return; }
  await _submitAccountLedger('payment', lines, null);
};

window.submitAccountRefund = async function() {
  const lines = _readModeRows('rfd');
  const reason = document.getElementById('rfd-reason')?.value?.trim() || '';
  if (!lines.length) { _alert('error', 'Enter at least one amount.'); return; }
  if (!reason) { _alert('error', 'Give a reason for the refund.'); return; }
  await _submitAccountLedger('refund', lines, reason);
};

async function _submitAccountLedger(kind, lines, notes) {
  const admId = _acctAdmId;
  if (!admId) return;
  const { data, error } = await supabase.rpc('record_ipd_payments', {
    p_adm: admId, p_kind: kind, p_lines: lines, p_notes: notes,
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not record this.')); return; }
  await logAudit('ipd_' + kind + '_recorded_ui', 'ipd_admissions', admId, { lines, notes }, _ctx);
  _alert('success', `${KIND_LABEL[kind]} recorded.`);
  _lastNewReceipts = data?.receipts || [];
  await loadAll();
  await _refreshAccountDrawer();
}

window.toggleVoidRow = function(id) {
  _voidingId = _voidingId === id ? null : id;
  if (_lastAcct) _renderAccountDrawer(_lastAcct, _lastReceipts, _lastCharges);
};

window.confirmVoidReceipt = async function(id) {
  const reason = document.getElementById('void-reason-' + id)?.value?.trim() || '';
  if (reason.length < 5) { _alert('error', 'Give a reason of at least 5 characters.'); return; }
  const { error } = await supabase.rpc('void_ipd_payment', { p_id: id, p_reason: reason });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not void this receipt.')); return; }
  await logAudit('ipd_receipt_voided_ui', 'patient_payments', id, { reason }, _ctx);
  _voidingId = null;
  _alert('success', 'Receipt voided.');
  await loadAll();
  await _refreshAccountDrawer();
};

window.printAccountReceipt = function(id) {
  window.open(`printReceipt.html?payment=${id}`, '_blank');
};

window.printInterimBillBtn = function() {
  if (_acctAdmId) window.open(`printReceipt.html?interim=${_acctAdmId}`, '_blank');
};

// Session 320 -- consolidated IPD Final Bill / Invoice (printFinalBill.html, get_ipd_final_bill RPC)
window.printFinalBillBtn = function() {
  if (_acctAdmId) window.open(`printFinalBill.html?adm=${_acctAdmId}`, '_blank');
};

// ── ABDM M2 — Care context: DischargeSummary (fire-and-forget) ───────
async function _abdmCareContextDischarge(adm, admId) {
  if (!abdmOn()) return;   // Session 379a
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const ABDM_HIP_FN = 'https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/abdm-hip';
    const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const ccRef   = `IPD-${admId}`;
    const dateStr = new Date().toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric', timeZone: 'Asia/Kolkata' });
    // Plain hyphen, not an em-dash — Session 183 found ABDM's real careContexts[].display
    // field rejects an em-dash ("ABDM-9999: Invalid display"), discovered while wiring
    // Invoice care contexts. This means DischargeSummary linking here has likely been
    // silently failing (the failure lands inside the catch below, never surfaced) on
    // every IPD discharge until now.
    const display = `IPD Discharge - ${dateStr}`;
    const pt      = adm.patients;
    await fetch(ABDM_HIP_FN, {
      method: 'POST', headers,
      body: JSON.stringify({
        action: 'create_care_context', patient_id: pt.id,
        ipd_id: admId, care_context_ref: ccRef,
        display, hi_types: ['DischargeSummary'],
        abha_number: pt.abha_number, abha_address: pt.abha_address,
      }),
    });
    await fetch(ABDM_HIP_FN, {
      method: 'POST', headers,
      body: JSON.stringify({
        action: 'generate_link_token', patient_id: pt.id,
        abha_number: pt.abha_number, abha_address: pt.abha_address, ipd_id: admId,
        care_contexts: [{ referenceNumber: ccRef, display, hiType: 'DischargeSummary' }],
      }),
    });
  } catch (e) { console.warn('[ABDM] discharge care context failed:', e.message); }
}

// Session 183: Invoice care context (fire-and-forget). Own ref (BILL-<id>) —
// deliberately not the admission's IPD-<id> ref, since abdm-hip's push loop only
// ever builds hi_types[0] per care context row; reusing that ref would silently
// bury Invoice behind DischargeSummary. Being a genuinely NEW ref (unlike merging
// into an already-linked context), it needs its own generate_link_token call too,
// or it sits linked=false forever and abdm-hip's push loop (.eq('linked', true))
// never sees it — the common case reuses a cached 6-month token, so this is a
// cheap direct link/carecontext call, not a fresh demographic-auth round trip.
//
// 5 Sep 2026 (Session 197) — this used to hard-require abhaNumber to do
// ANYTHING at all (not even create_care_context), the same gap dispensaryPOS.js
// already had fixed on 27 Aug: a demographic-only patient's IPD invoice never
// got created at all. Now takes { abhaNumber, abhaAddress } distinctly (same as
// reception.js's _abdmLinkTokenAfterVerify — sending an address string into
// abdm-hip's number-typed field would silently break Number()/abhaNumToAddr()
// parsing there) and always creates the care context; generate_link_token only
// needs EITHER identifier now, not specifically a number — live-proven against
// real ABDM sandbox the same session (memory
// session197_hip_initiated_linking_resolved.md).
async function _abdmCareContextInvoice(billId, patientId, admId, { abhaNumber, abhaAddress } = {}) {
  if (!abdmOn()) return;   // Session 379a
  if (!billId) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const ABDM_HIP_FN = 'https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/abdm-hip';
    const h = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const dateStr = new Date().toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric', timeZone: 'Asia/Kolkata' });
    const ccRef   = `BILL-${billId}`;
    // Plain hyphen, not an em-dash — Session 183 found ABDM's real careContexts[].display
    // field rejects it ("ABDM-9999: Invalid display") — see the same bug in
    // _abdmCareContextDischarge just above, which has apparently been hitting this
    // same failure silently.
    const display = `Invoice - ${dateStr}`;
    await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({
        action: 'create_care_context', patient_id: patientId,
        ipd_id: admId ?? null, bill_id: billId,
        care_context_ref: ccRef, display, hi_types: ['Invoice'],
        abha_number: abhaNumber, abha_address: abhaAddress,
      }),
    });
    if (abhaNumber || abhaAddress) {
      await fetch(ABDM_HIP_FN, {
        method: 'POST', headers: h,
        body: JSON.stringify({
          action: 'generate_link_token', patient_id: patientId,
          abha_number: abhaNumber, abha_address: abhaAddress,
          ipd_id: admId ?? null,
          care_contexts: [{ referenceNumber: ccRef, display, hiType: 'Invoice' }],
        }),
      });
    }
  } catch (e) { console.warn('[ABDM] invoice care context failed:', e.message); }
}

// ── Notes drawer ──────────────────────────────────────────────────────────────
window.openNotesDrawer = function(admId) {
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;
  const pt   = adm.patients || {};
  const bed  = adm.beds || {};
  const dept = adm.departments || {};
  const doc  = adm.profiles || {};
  const days = stayDays(adm);   // A2a §818

  document.getElementById('notes-body').innerHTML = `
    <div class="adm-detail-card" style="margin-bottom:14px">
      <div class="adm-detail-row"><span>Patient</span><strong>${_esc(pt.name||'—')}</strong></div>
      <div class="adm-detail-row"><span>Phone</span><strong>${_esc(pt.phone||'—')}</strong></div>
      ${pt.age||pt.gender ? `<div class="adm-detail-row"><span>Age / Gender</span><strong>${[pt.age?pt.age+'y':'',pt.gender].filter(Boolean).join(' · ')}</strong></div>` : ''}
      ${pt.abha_number ? `<div class="adm-detail-row"><span>ABHA</span><strong>${_esc(pt.abha_number)}</strong></div>` : ''}
    </div>
    <div class="adm-detail-card" style="margin-bottom:14px">
      <div class="adm-detail-row"><span>Bed</span><strong>${_esc(bed.bed_number||'—')}</strong></div>
      ${bed.ward_name ? `<div class="adm-detail-row"><span>Ward</span><strong>${_esc(bed.ward_name)}</strong></div>` : ''}
      <div class="adm-detail-row"><span>Department</span><strong>${_esc(dept.name||'—')}</strong></div>
      <div class="adm-detail-row"><span>Doctor</span><strong>${_esc(doc.full_name||'—')}</strong></div>
      <div class="adm-detail-row"><span>Admitted</span><strong>${_fmt(adm.admission_date)}${admissionTimeOf(adm) ? ' ' + admissionTimeOf(adm) : ''} (${days} days)</strong></div>
      <div class="adm-detail-row"><span>Status</span><strong>${_esc(_statusLabel(
        adm.status==='discharged' && KNOWN_DISPOSITION_KEYS.includes(adm.disposition) ? adm.disposition : adm.status
      ))}</strong></div>
      ${adm.status==='discharged' && adm.disposition && !KNOWN_DISPOSITION_KEYS.includes(adm.disposition)
        ? `<div style="margin-top:8px;font-size:12px;color:var(--text-mid)"><strong>Discharge Reason:</strong><br>${_esc(adm.disposition)}</div>`
        : ''}
    </div>
    ${adm.diagnosis_primary || adm.diet_type || adm.notes ? `
    <div class="adm-detail-card">
      ${adm.diagnosis_primary ? `<div class="adm-detail-row"><span>Diagnosis</span><strong>${_esc(adm.diagnosis_primary)}</strong></div>` : ''}
      ${adm.diet_type ? `<div class="adm-detail-row"><span>Diet</span><strong>${_esc(adm.diet_type)}</strong></div>` : ''}
      ${adm.notes ? `<div style="margin-top:8px;font-size:12px;color:var(--text-mid)"><strong>Notes:</strong><br>${_esc(adm.notes)}</div>` : ''}
    </div>` : ''}
    ${adm.discharged_at ? `<div class="adm-detail-card" style="margin-top:14px">
      <div class="adm-detail-row"><span>Discharged</span><strong>${new Date(adm.discharged_at).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Kolkata'})}</strong></div>
    </div>` : ''}
  `;

  // Session 394 (§705, D10): the "Status forced" card -- who and why only for the roles the server gives them to
  const fm = _forcedMarks.get(admId);
  if (fm) {
    const card = document.createElement('div');
    card.className = 'adm-detail-card';
    card.style.cssText = 'margin-top:14px;border-color:#8b1a6b';
    const head = document.createElement('div');
    head.style.cssText = 'font-size:11px;font-weight:700;color:#8b1a6b;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px';
    head.textContent = `⚠ Status forced${fm.forced_count > 1 ? ' (' + fm.forced_count + ' times)' : ''}`;
    card.appendChild(head);
    const rows = [['Last', new Date(fm.last_forced_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })],
                  ['From → to', `${_statusLabel(fm.last_from)} → ${_statusLabel(fm.last_to)}`]];
    if (fm.last_forced_by) rows.push(['By', fm.last_forced_by]);
    if (fm.last_reason) rows.push(['Reason', fm.last_reason]);
    rows.forEach(([k, v]) => {
      const r = document.createElement('div'); r.className = 'adm-detail-row';
      const a1 = document.createElement('span'); a1.textContent = k;
      const b1 = document.createElement('strong'); b1.textContent = v;
      r.append(a1, b1); card.appendChild(r);
    });
    document.getElementById('notes-body').appendChild(card);
  }

  // Session 114 -- super_admin-only bypass/override, not dept_admin (per
  // confirmed plan decision). Mandatory reason, button stays disabled until
  // one is entered (matching duty-select.html's disabled-until-valid pattern).
  const bypassSection = document.getElementById('bypass-section');
  if (myRole === 'super_admin') {
    document.getElementById('bypass-adm-id').value = admId;
    document.getElementById('bypass-target-status').value = adm.status;
    document.getElementById('bypass-reason').value = '';
    document.getElementById('btn-bypass-confirm').disabled = true;
    document.getElementById('bypass-confirm-box').style.display = 'none';   // Session 394
    bypassSection.style.display = '';
  } else {
    bypassSection.style.display = 'none';
  }

  document.getElementById('notes-overlay').classList.add('open');
};
window.closeNotesDrawer = function() { document.getElementById('notes-overlay').classList.remove('open'); };

window._toggleBypassBtn = function() {
  document.getElementById('btn-bypass-confirm').disabled = !document.getElementById('bypass-reason').value.trim();
};

// Session 316 -- force_ipd_admission_status() is the one RPC allowed to move ipd_admissions.status backward or arbitrarily: Super Admin
// only, reason required and stored server-side. Session 394 (§705, D6 / D6b / D7 / D12): it never skips money -- the server refuses
// over unbilled charges, an unpaid bill or a deposit with no bill, never sets Bill Generated, never goes backward over a bill. The page
// shows the money still open first (in-page step, no browser confirm()); every rule is the server's.
window.confirmForceStatus = async function() {
  const admId  = document.getElementById('bypass-adm-id').value;
  const target = document.getElementById('bypass-target-status').value;
  const reason = document.getElementById('bypass-reason').value.trim();
  if (!reason || !target) return;
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;
  document.getElementById('bypass-confirm-text').textContent =
    `Force ${adm.patients?.name || 'this admission'} from "${_statusLabel(adm.status)}" to "${_statusLabel(target)}"? `
    + 'This is logged (who, when, from → to, reason), shown as "Status forced" on the admission and listed for the Medical Superintendent.';
  const money = document.getElementById('bypass-money');
  money.textContent = 'Checking the money on this admission…';
  document.getElementById('bypass-confirm-box').style.display = '';
  const { data: acc, error } = await supabase.rpc('get_ipd_account', { p_adm: admId });
  if (error || !acc) { money.textContent = 'The account could not be read. The server still refuses a change that would skip money.'; return; }
  const parts = [];
  if (acc.bill_id) {
    parts.push(acc.bill_status === 'paid'
      ? `Bill ${acc.document_number || ''} paid`.replace(/\s+/g, ' ')
      : `Bill ${acc.document_number || ''} NOT paid — ${_fmtMoney(Math.max(0, Number(acc.balance || 0)))} due`.replace(/\s+/g, ' '));
  } else {
    parts.push('No bill yet');
    if (Number(acc.held || 0) > 0) parts.push(`Deposit held ${_fmtMoney(acc.held)}`);
  }
  money.textContent = parts.join(' · ') + '. Charges not yet billed, an unpaid bill or a deposit with no bill stop a change to Paid / Discharged; the billing staff are told of any forced change on an admission with money.';
};
window.cancelForceStatus = function() { document.getElementById('bypass-confirm-box').style.display = 'none'; };
window.finalForceStatus = async function() {
  const admId  = document.getElementById('bypass-adm-id').value;
  const target = document.getElementById('bypass-target-status').value;
  const reason = document.getElementById('bypass-reason').value.trim();
  if (!reason) return;
  const btn = document.getElementById('btn-bypass-final');
  btn.disabled = true;
  const { error } = await supabase.rpc('force_ipd_admission_status', {
    p_admission_id: admId, p_new_status: target, p_reason: reason,
  });
  btn.disabled = false;
  if (error) { _alert('error', safeErrorMessage(error, 'Could not force status change.')); return; }

  closeNotesDrawer();
  _alert('success', `Status forced to "${_statusLabel(target)}".`);
  await loadAll();
};

// Session 394 (§705, D10): the "Status forced" tag (ipd_status_override_marks; the tag is information only -- the list shows without it)
const _forcedMarks = new Map();
async function _loadForcedMarks(ids) {
  _forcedMarks.clear();
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await supabase.rpc('ipd_status_override_marks', { p_admission_ids: ids.slice(i, i + 500) });
    if (error) return;
    (data || []).forEach(r => _forcedMarks.set(r.ipd_admission_id, r));
  }
}
function _forcedTagHtml(id) {
  const m = _forcedMarks.get(id);
  if (!m) return '';
  return ` <span class="status-badge status-forced">⚠ ${_esc('Status forced' + (m.forced_count > 1 ? ' ×' + m.forced_count : ''))}</span>`;
}

// Session 394 (§705, D9): the list of forced status changes -- the MS and the Super Admin (ipd_status_override_list decides)
if (_isSuperAdmin || myProfile.designation === 'medical_superintendent') document.getElementById('btn-status-overrides').style.display = '';
let _overrides = [];
window.openOverridesDrawer = function() {
  const today = todayISTStr();
  const from = new Date(Date.parse(today + 'T00:00:00Z') - 7 * 86400000).toISOString().slice(0, 10);
  if (!document.getElementById('ovr-from').value) document.getElementById('ovr-from').value = from;
  if (!document.getElementById('ovr-to').value) document.getElementById('ovr-to').value = today;
  document.getElementById('overrides-overlay').classList.add('open');
  window.loadOverrides();
};
window.closeOverridesDrawer = function() { document.getElementById('overrides-overlay').classList.remove('open'); };
window.loadOverrides = async function() {
  const body = document.getElementById('ovr-body');
  body.textContent = 'Loading…';
  const { data, error } = await supabase.rpc('ipd_status_override_list', {
    p_from: document.getElementById('ovr-from').value, p_to: document.getElementById('ovr-to').value });
  if (error) { body.textContent = safeErrorMessage(error, 'Could not load the status overrides.'); _overrides = []; return; }
  _overrides = data || [];
  body.textContent = '';
  if (!_overrides.length) { body.textContent = 'No status was forced in these dates.'; return; }
  const t = document.createElement('table'); t.className = 'admissions-table';
  const hr = document.createElement('tr');
  ['When (IST)', 'IP no.', 'Patient', 'From → to', 'Reason', 'By', 'Money open'].forEach(h => { const th = document.createElement('th'); th.textContent = h; hr.appendChild(th); });
  const thead = document.createElement('thead'); thead.appendChild(hr); t.appendChild(thead);
  const tb = document.createElement('tbody');
  _overrides.forEach(o => {
    const tr = document.createElement('tr');
    const money = [Number(o.unbilled_amount) > 0 ? 'unbilled ' + _fmtMoney(o.unbilled_amount) : '', Number(o.bill_due) > 0 ? 'due ' + _fmtMoney(o.bill_due) : '',
                   Number(o.receipts_held) > 0 ? 'held ' + _fmtMoney(o.receipts_held) : ''].filter(Boolean).join(', ') || '—';
    [new Date(o.forced_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }), o.ip_number || '—', o.patient_name || '—',
     `${_statusLabel(o.from_status)} → ${_statusLabel(o.to_status)}`, o.reason, o.forced_by_name || '—',
     money + (o.finance_alerted ? ' · billing told' : '')].forEach(v => { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });
    tb.appendChild(tr);
  });
  t.appendChild(tb); body.appendChild(t);
};
window.exportOverridesCSV = function() {
  if (!_overrides.length) { _alert('error', 'Nothing to export.'); return; }
  const cols = ['forced_at', 'ip_number', 'patient_name', 'from_status', 'to_status', 'reason', 'forced_by_name', 'unbilled_amount', 'bill_due', 'receipts_held', 'finance_alerted'];
  // a cell starting with = + - @ is prefixed with ' (spreadsheet formula injection)
  const esc = v => { let s = v == null ? '' : String(v); if (/^[=+\-@]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = [cols.join(','), ..._overrides.map(o => cols.map(c => esc(o[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `status_overrides_${document.getElementById('ovr-from').value}_to_${document.getElementById('ovr-to').value}.csv`;
  a.click(); URL.revokeObjectURL(a.href);
};

// ── Helpers ───────────────────────────────────────────────────────────────────
function _fmt(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' }); // ist-ok: local calendar date, same day everywhere
}
function _statusLabel(s) {
  return {admitted:'Admitted', clinically_discharged:'Discharge Ordered', charges_locked:'Charges Locked',
    bill_generated:'Bill Generated', paid_cleared:'Paid — Awaiting Release',
    discharged:'Discharged', lama:'LAMA', transferred:'Transferred', deceased:'Deceased'}[s] || s;
}
// Session 114 -- status (lifecycle) and disposition (reason) are split. A
// closed admission's status is always 'discharged' regardless of why -- the
// real reason lives in disposition. In-progress billing stages (charges_
// locked/bill_generated/paid_cleared) share one visual style since they're
// all "bed vacated, financial process still running."
// Session 318 fix: for a 'discharged' admission, `disposition` was used BOTH as the CSS
// class suffix and the displayed label with no validation -- fine for the 4 short known
// keywords (discharged/lama/transferred/deceased), but a real clinical narrative disposition
// (found live on an unrelated admission) or a data-correction reason (the Ramachandra fix)
// rendered its ENTIRE text as the badge, and as an invalid `status-<giant text>` CSS class.
// Only a recognized short keyword -- or the specific data-correction prefix this project's
// own convention uses -- gets special-cased; everything else safely falls back to the plain
// "Discharged" label. The full text is still shown, properly labeled, in the 📋 details view.
const KNOWN_DISPOSITION_KEYS = ['discharged', 'lama', 'transferred', 'deceased'];
function _statusBadgeHtml(a) {
  if (['admitted','clinically_discharged'].includes(a.status)) {
    return `<span class="status-badge status-${a.status==='admitted'?'admitted':'inprogress'}">${_esc(_statusLabel(a.status))}</span>`;
  }
  if (a.status !== 'discharged') {
    // Session 381 (owner, rehearsal step 6): a LAMA / transfer / death shows its exit type next to the stage, in that exit's colour
    if (['lama', 'transferred', 'deceased'].includes(a.disposition)) {
      return `<span class="status-badge status-${a.disposition}">${_esc(_statusLabel(a.status) + ' · ' + _statusLabel(a.disposition))}</span>`;
    }
    return `<span class="status-badge status-inprogress">${_esc(_statusLabel(a.status))}</span>`;
  }
  const raw = a.disposition || 'discharged';
  let key, label;
  if (KNOWN_DISPOSITION_KEYS.includes(raw)) {
    key = raw; label = _statusLabel(raw);
  } else if (raw.startsWith('Closed as duplicate admission')) {
    key = 'discharged'; label = 'Closed — Duplicate';
  } else {
    key = 'discharged'; label = _statusLabel('discharged');
  }
  // No title/tooltip here either -- the reason belongs only in the 📋 details view, per
  // Dr. Venkatesh's explicit instruction, not surfaced anywhere in the list at all.
  return `<span class="status-badge status-${key}">${_esc(label)}</span>`;
}
// Session 322: messages go through the shared top-layer notify(). This replaces the Session 312
// in-drawer special case, which only covered .drawer-overlay drawers (not #cp-drawer or
// #ds-fields-modal) -- the top layer sits above every drawer and modal, whatever its class.
function _alert(type, msg) { notify(msg, type); }

// ── OT Procedures drawer ──────────────────────────────────────────────────────
let _otAdmId     = null;
let _otPatientId = null;

window.openOtDrawer = async function(admId) {
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;
  const otBtn = document.getElementById('btn-ot-save'); otBtn.disabled = false; otBtn.textContent = 'Save Procedure';   // Session 381 (owner, rehearsal step 3): a drawer opens with its save button usable, even after an earlier save or a dropped connection
  _otAdmId     = admId;
  _otPatientId = adm.patients?.id;
  const pt   = adm.patients || {};
  const bed  = adm.beds || {};
  const dept = adm.departments || {};

  document.getElementById('ot-patient-card').innerHTML = `
    <div class="adm-detail-row"><span>Patient</span><strong>${_esc(pt.name||'—')}</strong></div>
    <div class="adm-detail-row"><span>Bed</span><strong>${_esc(bed.bed_number||'—')}${bed.ward_name?' · '+_esc(bed.ward_name):''}</strong></div>
    <div class="adm-detail-row"><span>Department</span><strong>${_esc(dept.name||'—')}</strong></div>
  `;

  // Reset form
  ['ot-proc-name','ot-time','ot-preop-notes','ot-postop-notes'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('ot-date').value = todayLocalStr();
  document.getElementById('ot-anaesthesia').value = '';
  document.getElementById('ot-status').value = 'planned';
  document.getElementById('ot-safety-checklist').checked = false;
  document.getElementById('ot-aseptic-confirmed').checked = false;
  document.getElementById('ot-uttarabasti-note').style.display = 'none';

  // Load doctors
  const { data: docs } = await supabase
    .from('profiles')
    .select('id, full_name')
    .eq('tenant_id', tenantId)
    .in('role', ['doctor', 'super_admin', 'dept_admin'])
    .eq('is_active', true)
    .order('full_name');
  const sel = document.getElementById('ot-surgeon');
  sel.innerHTML = '<option value="">— Select doctor —</option>';
  (docs || []).forEach(d => {
    const o = document.createElement('option');
    o.value = d.id; o.textContent = d.full_name;
    sel.appendChild(o);
  });

  // Session 386b-2a (§540, Q7): the optional fee (own active procedure fees) and the patient's Major OT case. An operation on
  // the day of a Major OT case names that case (then Major OT bills it); the server refuses an unlinked one on that day.
  // Session 386b-2b M2 (§596): the procedure IS a fee of the Major OT / Minor OT groups (M2c: always from the list); the server sets its name
  _otPicker = mountProcedurePicker({ supabase, tenantId, register: 'ipd_ot_procedure', select: document.getElementById('ot-fee'),
    hide: [document.getElementById('ot-proc-name-row')] });
  if (_otPicker && !_otPickerWired) {
    // the NCISM §47(b)(vii) Uttarabasti note follows the chosen procedure (its name), as it followed the typed name
    document.getElementById('ot-fee').addEventListener('change', () => {
      const v = _otPicker.value();
      document.getElementById('ot-proc-name').value = v.name || '';
      window.onOtProcChange();
    });
    _otPickerWired = true;
  }
  await Promise.all([_otPicker?.ready, _loadOtCaseChoices()]);
  await _loadOtProcedures();
  document.getElementById('ot-overlay').classList.add('open');
};

// Session 386b-2a (Q7): this patient's Major OT cases (own organisation, not cancelled) for the "Major OT case" select.
// Labels are built with textContent ("12 Nov — Laparotomy"), never HTML.
async function _loadOtCaseChoices() {
  const sel = document.getElementById('ot-case');
  if (!sel) return;
  sel.replaceChildren();
  const none = document.createElement('option');
  none.value = ''; none.textContent = 'None — not a Major OT operation';
  sel.appendChild(none);
  if (!_otPatientId) return;
  const { data, error } = await supabase.from('ot_cases')
    .select('id, procedure_name, scheduled_date, status')
    .eq('tenant_id', tenantId).eq('patient_id', _otPatientId).neq('status', 'cancelled')
    .order('scheduled_date', { ascending: false }).limit(50);
  if (error) return;
  for (const c of data || []) {
    const o = document.createElement('option');
    o.value = c.id;
    const d = c.scheduled_date ? new Date(c.scheduled_date + 'T00:00:00') : null;
    const dd = d && !isNaN(d) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'; // ist-ok: local calendar date, same day everywhere
    o.textContent = dd + ' — ' + (c.procedure_name || 'Major OT case');
    sel.appendChild(o);
  }
}

window.closeOtDrawer = function() {
  document.getElementById('ot-overlay').classList.remove('open');
  _otAdmId = null; _otPatientId = null;
};

async function _loadOtProcedures() {
  if (!_otAdmId) return;
  const { data } = await supabase
    .from('ot_procedures')
    .select('id, procedure_name, procedure_date, procedure_time, status, anaesthesia_type, profiles!surgeon_id(full_name)')
    .eq('ipd_admission_id', _otAdmId)
    .order('procedure_date', { ascending: false });

  const list = document.getElementById('ot-proc-list');
  if (!data || !data.length) {
    list.innerHTML = '<div style="font-size:12px;color:var(--text-muted)">No OT procedures recorded yet.</div>';
    return;
  }
  list.innerHTML = data.map(p => `
    <div class="ot-proc-item">
      <div class="ot-proc-name">
        ${_esc(p.procedure_name)}
        <span class="ot-proc-status ${p.status}">${p.status.replace('_',' ')}</span>
      </div>
      <div class="ot-proc-meta">
        <span>${_fmt(p.procedure_date)}${p.procedure_time ? ' · ' + p.procedure_time.slice(0,5) : ''}</span>
        ${p.profiles?.full_name ? `<span>Dr. ${_esc(p.profiles.full_name)}</span>` : ''}
        ${p.anaesthesia_type ? `<span>${p.anaesthesia_type}</span>` : ''}
      </div>
    </div>
  `).join('');
}

window.onOtProcChange = function() {
  const isUttarabasti = document.getElementById('ot-proc-name').value.toLowerCase().includes('uttarabasti');
  document.getElementById('ot-uttarabasti-note').style.display = isUttarabasti ? 'block' : 'none';
};

let _otPicker = null, _otPickerWired = false;   // Session 386b-2b M2
window.saveOtProcedure = async function() {
  const pv = _otPicker ? _otPicker.value() : { error: 'The procedure list is not loaded — reopen the drawer.' };
  if (pv.error) { _alert('error', pv.error); return; }
  const name    = pv.name;
  const date    = document.getElementById('ot-date').value;
  const time    = document.getElementById('ot-time').value;
  const surgeon = document.getElementById('ot-surgeon').value;
  const anaes   = document.getElementById('ot-anaesthesia').value;
  const status  = document.getElementById('ot-status').value;
  const aseptic = document.getElementById('ot-aseptic-confirmed').checked;
  const safety  = document.getElementById('ot-safety-checklist').checked;
  const preop   = document.getElementById('ot-preop-notes').value.trim();
  const postop  = document.getElementById('ot-postop-notes').value.trim();

  if (!name)    { _alert('error', 'Enter procedure name.'); return; }
  if (!date)    { _alert('error', 'Enter procedure date.'); return; }
  if (!surgeon) { _alert('error', 'Select the performing doctor.'); return; }

  // NCISM §47(b)(vii) — Uttarabasti requires explicit aseptic OT confirmation
  if (name.toLowerCase().includes('uttarabasti') && !aseptic) {
    _alert('error', 'NCISM §47(b)(vii): Confirm that Uttarabasti is scheduled in an OT / aseptic theatre before saving.');
    return;
  }

  const btn = document.getElementById('btn-ot-save');
  btn.disabled = true; btn.textContent = 'Saving…';

  const { data: saved, error } = await supabase.from('ot_procedures').insert({
    tenant_id:              tenantId,
    patient_id:             _otPatientId,
    ipd_admission_id:       _otAdmId,
    procedure_name:         name,
    procedure_date:         date,
    procedure_time:         time || null,
    surgeon_id:             surgeon,
    anaesthesia_type:       anaes || null,
    status,
    ncism_safety_checklist: safety,
    aseptic_confirmed:      aseptic,
    pre_op_notes:           preop || null,
    post_op_notes:          postop || null,
    ot_case_id:             feeIdOf('ot-case'),   // Session 386b-2a (Q7): linked to its Major OT case -> never charged here
    fee_structure_id:       pv.feeId,             // Session 386b-2a (§540) / 386b-2b M2: the procedure from the fee list
    procedure_detail:       pv.detail,
  }).select('id').single();

  btn.disabled = false; btn.textContent = 'Save Procedure';
  if (error) { _alert('error', safeErrorMessage(error, 'Save failed. Please try again.')); return; }

  // Clear form fields but keep drawer open for multiple procedures
  ['ot-proc-name','ot-time','ot-preop-notes','ot-postop-notes'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('ot-surgeon').value = '';
  document.getElementById('ot-anaesthesia').value = '';
  document.getElementById('ot-status').value = 'planned';
  document.getElementById('ot-safety-checklist').checked = false;
  document.getElementById('ot-aseptic-confirmed').checked = false;
  document.getElementById('ot-uttarabasti-note').style.display = 'none';
  if (_otPicker) _otPicker.reset();
  document.getElementById('ot-case').value = '';

  if (!saved?.id) { _alert('error', 'Not saved: the server did not confirm the record. Reload the page and check.'); return; }   // no false "saved" (353A)
  _alert('success', 'OT procedure saved.');
  await _loadOtProcedures();
};

// Close on overlay click
['admit-overlay','discharge-overlay','notes-overlay','ot-overlay','pktt-overlay','overrides-overlay'].forEach(id => {
  document.getElementById(id).addEventListener('click', e => {
    if (e.target.id === id) document.getElementById(id).classList.remove('open');
  });
});

_loadCarePlanIds();
await loadAll();

// Session 357 (TODO §265-C, D5 / D6): the admission counter (reception → 🛏️ Admission Requests) may already have set the payer,
// opened the insurance case on the advice (pre-auth before the bed) or recorded a deposit waiver. The payer chosen there is the
// admission's (read-only here); the counter's case is linked by the server (its details are not typed again); a waiver lets a
// self-pay patient be admitted with ₹0. A note built from DOM nodes says which.
async function _applyCounterStep(advice) {
  const lines = [];
  if (advice.counter_payer_type) {
    const sel = document.getElementById('adm-payer-type');
    sel.value = advice.counter_payer_type;
    onPayerTypeChange(advice.counter_payer_type);
    sel.disabled = true;
    lines.push(`Payer set at the admission counter: ${sel.options[sel.selectedIndex]?.textContent || advice.counter_payer_type} (change it there).`);
    if (advice.counter_payer_type !== 'self_pay') {
      const { data: c } = await supabase.from('ipd_insurance_cases')
        .select('id, insurer_name, tpa_name, policy_number, is_cashless, pre_auth_status, pre_auth_approved_amount')
        .eq('tenant_id', tenantId).eq('admission_advice_id', advice.id).eq('status', 'open').maybeSingle();
      if (c) {
        _counterCase = c;
        document.getElementById('adm-payer-insurer-fields').style.display = 'none';
        document.getElementById('adm-cashless-field').style.display = 'none';
        lines.push(`Insurance case from the counter: ${c.insurer_name || '—'}${c.tpa_name ? ' · TPA ' + c.tpa_name : ''} · policy ${c.policy_number || '—'} · `
          + `${c.is_cashless ? 'cashless' : 'reimbursement'} · pre-auth ${c.pre_auth_status || 'not requested yet'}`
          + (c.pre_auth_status === 'approved' ? ` (₹${Number(c.pre_auth_approved_amount || 0).toLocaleString('en-IN')})` : '')
          + ' — the patient may be admitted while the insurer decides.');
        // Session 357c (Q1): not blocking, but visible until it is requested
        if (!c.pre_auth_status) lines.push('⚠ Pre-auth not requested yet — request it at the counter (Reception → 🛏️ Admission Requests → 📨 Request pre-auth). The admission shows "Pre-auth not requested" until then.');
      }
    }
  }
  if (advice.deposit_waived_at && (advice.counter_payer_type || advice.payer_type || 'self_pay') === 'self_pay') {
    lines.push(`Deposit waived by ${advice.waiver?.full_name || '—'}: ${advice.deposit_waiver_reason || ''} — the patient can be admitted with ₹0.`);
    document.getElementById('adm-advance-required-note').textContent = '(waived)';
  }
  if (!lines.length) return;
  const note = document.createElement('div');
  note.id = 'adm-counter-note';
  note.style.cssText = 'font-size:12px;color:var(--green-deep);background:#f0f7f2;border:1px solid var(--green-mid);border-radius:6px;padding:6px 8px;margin-bottom:8px';
  for (const l of lines) { const d = document.createElement('div'); d.textContent = l; note.append(d); }
  document.getElementById('adm-payer-suggestion').after(note);
}

// Auto-open admit drawer when arriving from doctor.html via "Open IPD Admission"
const _qp        = new URLSearchParams(window.location.search);
const _qPatientId = _qp.get('patient_id');
if (_qPatientId) {
  const { data: _qPt } = await supabase
    .from('patients')
    .select('id,name,phone,gender,age,abha_number')
    .eq('id', _qPatientId)
    .single();
  // Session 356: without an advice only the Super Admin admits (with a reason) -- this old link opens that route only for them
  if (_qPt && _isSuperAdmin) {
    openAdmitDrawer('direct');
    selectPatient(_qPt, _qp.get('visit_id') || null);
  }
}

// Session 205 (cont.) -- arriving from reception's Admission Requests tab
// (ipd.html?advice_id=...). Pre-fills patient/department/diagnosis/diet/notes from
// the doctor's advice and shows its cost estimate as reference; the actual bed and
// admitting doctor are still picked fresh here (a real bed may not match the
// preference by the time reception acts). See sql/session205_admission_advice.sql.
const _qAdviceId = _qp.get('advice_id');
if (_qAdviceId) {
  const { data: advice } = await supabase
    .from('admission_advice')
    .select('id, patient_id, visit_id, doctor_id, department_id, clinical_indication, diet_type, nursing_care_notes, room_type_preference, payer_type, estimated_total, advance_amount_suggested, status, counter_payer_type, deposit_waived_at, deposit_waiver_reason, patients(id,name,phone,gender,age,abha_number), profiles!doctor_id(full_name), waiver:profiles!admission_advice_deposit_waived_by_fkey(full_name)')
    .eq('id', _qAdviceId).eq('tenant_id', tenantId).maybeSingle();
  if (advice && advice.status === 'pending' && advice.patients) {
    await openAdmitDrawer('advice');  // resets _currentAdvice to null first -- set it AFTER, not before (Session 356: awaited -- its
                                      // doctor-list reset used to land after the advice's doctor was shown)
    _currentAdvice = advice;
    selectPatient(advice.patients, advice.visit_id || null);
    // Session 356 (D3): the advised department and the advising doctor are fixed (read-only); the bed may still be an
    // overflow ward (the existing overflow confirmation) -- the admission keeps the advice's department
    document.getElementById('adm-dept').value = advice.department_id || '';
    document.getElementById('adm-dept').disabled = true;
    loadVacantBeds();
    document.getElementById('adm-diagnosis').value = advice.clinical_indication || '';
    if (advice.diet_type) document.getElementById('adm-diet').value = advice.diet_type;
    document.getElementById('adm-notes').value = advice.nursing_care_notes || '';
    document.getElementById('adm-advance-amount').value = advice.advance_amount_suggested || '';
    const banner = document.getElementById('adm-advice-banner');
    banner.style.display = '';
    // Built from DOM nodes + textContent (Semgrep raw-html-concat, 26 Oct 2026) -- same text as before
    const bTitle = document.createElement('strong');
    bTitle.textContent = "From doctor's admission advice";
    const bSugg = document.createElement('span');
    bSugg.id = 'adm-advice-suggested';
    bSugg.textContent = `₹${Number(advice.advance_amount_suggested||0).toLocaleString('en-IN')}`;
    banner.replaceChildren(bTitle,
      ` — ${advice.payer_type === 'self_pay' ? 'Self-pay' : (advice.payer_type || '')} · ` +
      `Estimated total: ₹${Number(advice.estimated_total||0).toLocaleString('en-IN')} · Suggested deposit: `,
      bSugg,
      advice.room_type_preference ? ` · Advised room: ${roomTypeLabel(advice.room_type_preference)}` : '');   // Session 357c
    // Session 311 -- a SUGGESTION only, shown next to the Payer field; the actual
    // dropdown is never auto-set from it (Dr. Venkatesh's decision -- the payer must
    // be reception/admin's own explicit choice at admission time, not inherited).
    if (advice.payer_type) {
      const sugg = document.getElementById('adm-payer-suggestion');
      sugg.style.display = '';
      sugg.innerHTML = `💡 Doctor's advice suggested: <strong>${_esc(advice.payer_type === 'self_pay' ? 'Self-Pay' : advice.payer_type.toUpperCase())}</strong> — confirm the payer below, it is not applied automatically.`;
    }
    await _applyCounterStep(advice);   // Session 357: the payer / insurance case / deposit waiver from the admission counter
    // Session 357c (a): the suggested deposit for the CURRENT payer (the server's rule -- insurance % / flat amount, self-pay %)
    const { data: sugg, error: suggErr } = await supabase.rpc('suggested_admission_deposit', { p_advice_id: advice.id });
    const suggested = !suggErr && sugg != null ? Number(sugg) : Number(advice.advance_amount_suggested || 0);
    if (!advice.deposit_waived_at && !ADVANCE_SCHEME_PAYERS.includes(advice.counter_payer_type || '')) {
      document.getElementById('adm-advance-amount').value = suggested > 0 ? suggested : '';
    }
    const sEl = document.getElementById('adm-advice-suggested');
    if (sEl) sEl.textContent = `₹${suggested.toLocaleString('en-IN')}`;
  } else if (advice) {
    // Session 356: no native alert; the stored 'declined' = "refused admission against medical advice"
    const word = advice.status === 'declined' ? 'refused by the patient (against medical advice)' : advice.status;
    _alert('error', `This admission advice has already been ${word} — it cannot be used again.`);
  }
}

// Session 302 -- arriving from finance.html's "Open in IPD" link (ipd.html?account=<admission id>).
const _qAccountAdmId = _qp.get('account');
if (_qAccountAdmId && _admissions.some(a => a.id === _qAccountAdmId)) {
  await openAccountDrawer(_qAccountAdmId);
}


// ── §15d — Print Discharge Summary ───────────────────────────────────────────
window.printDischargeSummary = async function(admId) {
  const adm  = _admissions.find(a => a.id === admId);
  if (!adm) return;
  // Show Ayurvedic discharge fields modal before printing
  document.getElementById('ds-modal-adm-id').value = admId;
  document.getElementById('ds-modal-dx-ay').value     = adm.discharge_diagnosis_ayurveda || adm.diagnosis_primary || '';
  document.getElementById('ds-modal-dx-icd').value    = adm.discharge_diagnosis_icd10 || '';
  document.getElementById('ds-modal-meds').value      = adm.discharge_medications || '';
  document.getElementById('ds-modal-pathya').value    = adm.discharge_pathya_apathya || '';
  document.getElementById('ds-modal-pk').value        = adm.discharge_pk_procedures || '';
  document.getElementById('ds-modal-fu-date').value   = adm.discharge_followup_date || '';
  document.getElementById('ds-modal-condition').value = adm.discharge_condition || 'improved';
  document.getElementById('ds-fields-modal').style.display = 'flex';
};

window.saveAndPrintDischarge = async function() {
  const admId = document.getElementById('ds-modal-adm-id').value;
  const adm   = _admissions.find(a => a.id === admId);
  if (!adm) return;
  // Save Ayurvedic fields back to ipd_admissions
  const dsFields = {
    discharge_diagnosis_ayurveda: document.getElementById('ds-modal-dx-ay').value.trim()||null,
    discharge_diagnosis_icd10:    document.getElementById('ds-modal-dx-icd').value.trim()||null,
    discharge_medications:        document.getElementById('ds-modal-meds').value.trim()||null,
    discharge_pathya_apathya:     document.getElementById('ds-modal-pathya').value.trim()||null,
    discharge_pk_procedures:      document.getElementById('ds-modal-pk').value.trim()||null,
    discharge_followup_date:      document.getElementById('ds-modal-fu-date').value||null,
    discharge_condition:          document.getElementById('ds-modal-condition').value||null,
  };
  const { error: dsErr } = await supabase.from('ipd_admissions').update(dsFields).eq('id', admId);
  if (dsErr) { _alert('error', safeErrorMessage(dsErr, 'Could not save discharge details.')); return; }
  // Session 298 -- the print reads the in-memory row; it used to print the stale copy
  // (and loadAll() never even selected these columns), so none of the fields just typed
  // above ever appeared on the printed summary.
  Object.assign(adm, dsFields);
  document.getElementById('ds-fields-modal').style.display = 'none';
  const homeChart = await fetchSamsarjanaHomeChart(supabase, admId);
  await _printDischargeSummaryNow(admId, homeChart);
};

window.closeDsModal = function() { document.getElementById('ds-fields-modal').style.display = 'none'; };

async function _printDischargeSummaryNow(admId, homeChart) {
  const adm  = _admissions.find(a => a.id === admId);
  if (!adm) return;
  // Session 338: a signed summary prints its signer's identity as stamped at signing; unsigned -> name only (as before)
  const signer = await loadDischargeSigner(supabase, admId);
  const tenant = JSON.parse(sessionStorage.getItem('ayurxpert_tenant') || '{}');
  // Session 298 -- layout moved to js/modules/ipd/dischargePrint.js, shared with
  // doctor.html's discharge summary so both print the same document.
  printDischargeHtml(buildDischargeSummaryHtml({ adm, admId, tenant, homeChart, esc: _esc, signer, signerName: adm.profiles?.full_name || myProfile?.full_name }));
}

// ── §18bb — Palha-Diet Indent ─────────────────────────────────────────────────
const DIET_HINTS = {
  kashaya:     'Decoction of dried herbs in water (16→4 reduction). Serve warm.',
  swarasa:     'Fresh herb juice — prepare immediately before serving.',
  ksheerapaka: 'Herb paste simmered in milk until water evaporates. Serve warm.',
  kalka:       'Fine herb paste with prescribed vehicle (honey / ghee / milk).',
  pathya_diet: 'Peya (thin gruel) / Vilepi (thick) / Yusha (soup) — specify type.',
  special:     'Enter full preparation name and instructions.',
};

window.onDietTypeChange = function() {
  const t = document.getElementById('diet-type').value;
  document.getElementById('diet-name-hint').textContent = DIET_HINTS[t] || '';
};

window.openDietDrawer = function(admId) {
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;
  const pt  = adm.patients || {};
  const bed = adm.beds || {};
  const dept = adm.departments || {};
  document.getElementById('diet-adm-id').value = admId;
  document.getElementById('diet-pt-id').value  = pt.id || '';
  document.getElementById('diet-pt-info').innerHTML =
    `<strong>${_esc(pt.name||'—')}</strong> · Bed ${_esc(bed.bed_number||'—')} · ${_esc(bed.ward_name||dept.name||'—')}`;
  document.getElementById('diet-name').value        = '';
  document.getElementById('diet-qty').value         = '';
  document.getElementById('diet-instructions').value= '';
  document.getElementById('diet-time').value        = '';
  document.getElementById('diet-date').value        = todayLocalStr();
  document.getElementById('diet-type').value        = 'kashaya';
  document.getElementById('diet-name-hint').textContent = DIET_HINTS.kashaya;
  document.getElementById('diet-overlay').classList.add('open');
};

window.closeDietDrawer = function() {
  document.getElementById('diet-overlay').classList.remove('open');
};

window.saveDietIndent = async function() {
  const admId = document.getElementById('diet-adm-id').value;
  const ptId  = document.getElementById('diet-pt-id').value;
  const name  = document.getElementById('diet-name').value.trim();
  if (!name) { _alert('error', 'Enter preparation name.'); return; }
  const { error } = await supabase.from('palha_diet_indents').insert({
    tenant_id:          tenantId,
    ipd_admission_id:   admId || null,
    patient_id:         ptId,
    preparation_name:   name,
    preparation_type:   document.getElementById('diet-type').value,
    quantity:           document.getElementById('diet-qty').value.trim() || null,
    supply_date:        document.getElementById('diet-date').value,
    supply_time:        document.getElementById('diet-time').value || null,
    special_instructions: document.getElementById('diet-instructions').value.trim() || null,
    prescribed_by:      myProfile?.id,
    status:             'pending',
  });
  if (error) { _alert('error', safeErrorMessage(error)); return; }
  closeDietDrawer();
  _alert('success', `Diet indent sent to kitchen: ${name}`);
};

// ── Ward Round Notes ──────────────────────────────────────────────────────────
let _wrdAdmId = null;

window.openWardRoundsDrawer = async function(admId) {
  const adm = _admissions.find(a => a.id === admId);
  if (!adm) return;
  _wrdAdmId = admId;
  const pt  = adm.patients || {};
  const dept = adm.departments || {};
  document.getElementById('wrd-pt-info').innerHTML =
    `<strong>${_esc(pt.name||'—')}</strong> · ${_esc(dept.name||'—')} · Bed ${_esc(adm.beds?.bed_number||'—')} · ${stayDays(adm)} day(s)`;
  ['wrd-subjective','wrd-objective','wrd-assessment','wrd-plan'].forEach(id => {
    document.getElementById(id).value = '';
  });
  await _loadWrdNotes(admId);
  document.getElementById('wrd-overlay').classList.add('open');
};

window.closeWrdDrawer = function() {
  document.getElementById('wrd-overlay').classList.remove('open');
  _wrdAdmId = null;
};

async function _loadWrdNotes(admId) {
  const list = document.getElementById('wrd-notes-list');
  list.innerHTML = '<div style="text-align:center;padding:16px;color:var(--text-muted);font-size:12px">Loading…</div>';
  const { data } = await supabase.from('ward_round_notes')
    .select('id, note_date, subjective, objective, assessment, plan, profiles(full_name)')
    .eq('admission_id', admId)
    .order('note_date', { ascending: false })
    .order('created_at', { ascending: false });
  if (!data?.length) {
    list.innerHTML = '<div style="text-align:center;padding:16px;color:var(--text-muted);font-size:12px;font-style:italic">No ward round notes yet.</div>';
    return;
  }
  list.innerHTML = data.map(n => `
    <div class="wrd-entry">
      <div class="wrd-entry-hdr">
        <span>${new Date(n.note_date+'T00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}) /* ist-ok: local calendar date, same day everywhere */}</span>
        <span>${_esc(n.profiles?.full_name||'—')}</span>
      </div>
      <div class="wrd-soap">
        ${n.subjective ? `<span class="wrd-soap-lbl" style="color:var(--green-deep)">S</span><span>${_esc(n.subjective)}</span>` : ''}
        ${n.objective  ? `<span class="wrd-soap-lbl" style="color:#1a4080">O</span><span>${_esc(n.objective)}</span>` : ''}
        ${n.assessment ? `<span class="wrd-soap-lbl" style="color:#7a4f00">A</span><span>${_esc(n.assessment)}</span>` : ''}
        ${n.plan       ? `<span class="wrd-soap-lbl" style="color:#7a0000">P</span><span>${_esc(n.plan)}</span>` : ''}
      </div>
    </div>`).join('');
}

window.saveWrdNote = async function() {
  if (!_wrdAdmId) return;
  const subj = document.getElementById('wrd-subjective').value.trim();
  const obj  = document.getElementById('wrd-objective').value.trim();
  const asmt = document.getElementById('wrd-assessment').value.trim();
  const plan = document.getElementById('wrd-plan').value.trim();
  if (!subj && !obj && !asmt && !plan) { _alert('error','Enter at least one SOAP field.'); return; }
  const { error } = await supabase.from('ward_round_notes').insert({
    tenant_id:    tenantId,
    admission_id: _wrdAdmId,
    doctor_id:    myProfile?.id,
    note_date:    todayLocalStr(),
    subjective:   subj||null, objective: obj||null,
    assessment:   asmt||null, plan:      plan||null,
  });
  // Session 314 -- the WR button is now hidden for any role RLS wouldn't let write anyway
  // (see WARD_ROUND_ROLES above), so this is defense-in-depth: a clear message instead of
  // the generic fallback if it's ever reached some other way (stale tab, role change mid-session).
  if (error) { _alert('error', safeErrorMessage(error, 'You are not authorized to add ward round notes.')); return; }
  ['wrd-subjective','wrd-objective','wrd-assessment','wrd-plan'].forEach(id => {
    document.getElementById(id).value = '';
  });
  await _loadWrdNotes(_wrdAdmId);
  _alert('success','Ward round note saved.');
};

// ── PKTT — Panchakarma Treatment Tracker (Session 294) ─────────────────────────
// Read-only, real-time oversight of an admission's PK Care Plan sessions, reachable
// directly from IPD's admission row (mirrors nursing.html's existing PK Care Plan tab
// content, which is bedside/ward-scoped; this is the admin/reception-facing view,
// same underlying data, plus room/therapist assignment which nursing's tab omits since
// it's a therapist.html concern there).
let _pkttAdmId = null;

window.openPkTrackerDrawer = async function(admId) {
  _pkttAdmId = admId;
  const adm = _admissions.find(a => a.id === admId);
  const pt  = adm?.patients || {};
  document.getElementById('pktt-pt-info').innerHTML =
    `<strong>${_esc(pt.name||'—')}</strong> · Bed ${_esc(adm?.beds?.bed_number||'—')} · ${_esc(adm?.departments?.name||'—')}`;
  document.getElementById('pktt-overlay').classList.add('open');
  await _loadPkTrackerContent(admId);
};

window.closePkTrackerDrawer = function() {
  document.getElementById('pktt-overlay').classList.remove('open');
  _pkttAdmId = null;
};

const PK_PHASE_LABEL = { purvakarma: 'Purvakarma', pradhanakarma: 'Pradhanakarma', paschatkarma: 'Paschatkarma' };
const PK_PHASE_COLOR = { purvakarma: '#7a5a00', pradhanakarma: '#1a4080', paschatkarma: '#1a4a2e' };
const PK_SESSION_STATUS_LABEL = { scheduled: 'Scheduled', in_progress: 'In Progress', completed: '✓ Done', skipped: 'Skipped' };
const PK_SESSION_STATUS_COLOR = { scheduled: '#555', in_progress: '#1a4080', completed: '#1a6b3a', skipped: '#8b1a1a' };

async function _loadPkTrackerContent(admId) {
  const el = document.getElementById('pktt-sessions-list');
  el.innerHTML = '<div style="text-align:center;padding:20px;color:var(--text-muted);font-size:12px">Loading…</div>';

  const { data: plans, error } = await supabase.from('pk_care_plans')
    .select(`
      id, status, created_at,
      pk_care_plan_protocols(
        id, protocol_label,
        pk_care_plan_days(id, phase, activity_label, planned_date, sequence_order, location_mode,
          pk_therapy_sessions(status, scheduled_time, room_id, therapist_id,
            pk_treatment_rooms(room_name),
            profiles!therapist_id(full_name)
          )
        )
      )
    `)
    .eq('tenant_id', tenantId).eq('ipd_admission_id', admId)
    .order('created_at', { ascending: false });

  if (error) { el.innerHTML = `<div style="color:#c0392b;font-size:12px">Could not load: ${_esc(error.message)}</div>`; return; }
  if (!plans?.length) { el.innerHTML = `<div style="text-align:center;color:var(--text-muted);padding:20px;font-size:12px">No Panchakarma Care Plan for this admission.</div>`; return; }

  const today = todayLocalStr();
  el.innerHTML = plans.map(p => {
    const rows = (p.pk_care_plan_protocols || [])
      .flatMap(pr => (pr.pk_care_plan_days || []).map(d => ({ ...d, protocol_label: pr.protocol_label })))
      .sort((a, b) => (a.planned_date||'').localeCompare(b.planned_date||'') || a.sequence_order - b.sequence_order);
    const total = rows.length;
    const done  = rows.filter(d => d.pk_therapy_sessions?.status === 'completed').length;

    return `<div style="border:1.5px solid var(--border);border-radius:8px;padding:12px 14px;margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <div style="font-weight:700;font-size:13px;color:var(--green-deep)">Plan — ${_esc(p.status)} <span style="font-weight:500;color:var(--text-muted)">(${done}/${total} sessions done)</span></div>
        <div style="font-size:11px;color:var(--text-muted)">Created ${_fmt(istDateOf(p.created_at))}</div>
      </div>
      <div style="overflow-x:auto">
      <table style="width:100%;font-size:12px;border-collapse:collapse">
        <thead><tr style="background:#f5faf7">
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Date</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Protocol / Activity</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Phase</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Time</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Room / Therapist</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Status</th>
        </tr></thead>
        <tbody>
          ${rows.map(d => {
            const s = d.pk_therapy_sessions;
            const sessStatus = s?.status || 'scheduled';
            const isToday = d.planned_date === today;
            return `<tr style="border-bottom:1px solid #f0f4f2;${isToday ? 'background:#fff8e1' : ''}">
              <td style="padding:5px 8px">${_esc(d.planned_date || '—')}${isToday ? ' <strong>(Today)</strong>' : ''}</td>
              <td style="padding:5px 8px"><div>${_esc(d.protocol_label)}</div><div style="font-size:10.5px;color:var(--text-muted)">${_esc(d.activity_label)}</div></td>
              <td style="padding:5px 8px"><span style="font-size:10px;font-weight:600;color:${PK_PHASE_COLOR[d.phase]||'#333'};background:${PK_PHASE_COLOR[d.phase]||'#333'}15;padding:2px 7px;border-radius:8px">${PK_PHASE_LABEL[d.phase]||d.phase}</span></td>
              <td style="padding:5px 8px">${s?.scheduled_time ? s.scheduled_time.slice(0,5) : '—'}</td>
              <td style="padding:5px 8px">${d.location_mode === 'home' ? '🏠 Home' : `${_esc(s?.pk_treatment_rooms?.room_name || '—')} / ${_esc(s?.profiles?.full_name || '—')}`}</td>
              <td style="padding:5px 8px">${d.location_mode === 'home'
                ? `<span style="font-size:11px;font-weight:600;color:var(--gold)">🏠 Advised at home</span>`
                : `<span style="font-size:11px;font-weight:600;color:${PK_SESSION_STATUS_COLOR[sessStatus]||'#333'}">${PK_SESSION_STATUS_LABEL[sessStatus]||sessStatus}</span>`}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
      </div>
    </div>`;
  }).join('');
}

// One page-wide channel (not re-subscribed per drawer open), same "any event -> reload
// if relevant" convention nursing.js's own pk_therapy_sessions channel already uses.
supabase.channel('ipd-pk-tracker')
  .on('postgres_changes', { event: '*', schema: 'public', table: 'pk_therapy_sessions' }, () => {
    if (_pkttAdmId) _loadPkTrackerContent(_pkttAdmId);
  })
  .subscribe();

// ── NABH Care Plan (AAC.3 CORE) ───────────────────────────────────────────────
let _cpAdmId = null, _cpPatientId = null;

window.openCarePlanDrawer = async function(admId, patientId) {
  _cpAdmId = admId; _cpPatientId = patientId;
  const drawer = document.getElementById('cp-drawer');
  drawer.style.display = 'flex';
  document.getElementById('cp-form-area').innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:20px">Loading…</div>';

  const { data: existing } = await supabase.from('ipd_care_plans')
    .select('*,creator:profiles!created_by(full_name),countersigner:profiles!countersigned_by(full_name)')
    .eq('ipd_admission_id', admId).maybeSingle();

  const { data: adm } = await supabase.from('ipd_admissions')
    .select('admitted_at,diagnosis_primary,patients(name)')
    .eq('id', admId).single();

  const hoursAgo = adm?.admitted_at ? ((Date.now()-new Date(adm.admitted_at))/3600000).toFixed(0) : null;
  const deadlineWarn = hoursAgo !== null && hoursAgo < 24 && !existing
    ? `<div style="background:#fff3cd;border:1.5px solid #e8d08a;border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:12px;color:#7a4a00">⏰ <strong>NABH CORE:</strong> Care plan must be documented within 24 hours of admission. ${24-hoursAgo} hours remaining.</div>`
    : hoursAgo >= 24 && !existing
    ? `<div style="background:#fdecea;border:1.5px solid #f5b8b8;border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:12px;color:#8b1a1a">🔴 <strong>OVERDUE:</strong> Care plan not documented — ${hoursAgo} hours since admission. NABH CORE requirement missed.</div>`
    : '';

  if (existing) {
    // Show existing care plan with edit and review options
    const cs = existing.countersigned_by ? `<span style="color:var(--green-mid);font-weight:600">✅ Countersigned by ${_esc(existing.countersigner?.full_name||'—')} at ${new Date(existing.countersigned_at).toLocaleString('en-IN',{dateStyle:'short',timeStyle:'short',timeZone:'Asia/Kolkata'})}</span>` : `<span style="color:#e67e22;font-weight:600">⏳ Awaiting countersignature</span>`;
    document.getElementById('cp-form-area').innerHTML = `
      ${deadlineWarn}
      <div style="background:var(--green-light);border:1.5px solid #b8ddc6;border-radius:8px;padding:12px 14px;margin-bottom:14px">
        <div style="font-size:12px;font-weight:600;color:var(--green-deep);margin-bottom:6px">Current Care Plan — ${_esc(adm?.patients?.name||'—')}</div>
        <div style="display:grid;gap:6px;font-size:12px">
          <div><strong>Diagnosis:</strong> ${_esc(existing.diagnosis_ayurveda||'—')} ${existing.diagnosis_icd10?'/ '+_esc(existing.diagnosis_icd10):''}</div>
          <div><strong>Goals:</strong> ${_esc(existing.treatment_goals||'—')}</div>
          <div><strong>Interventions:</strong> ${_esc(existing.planned_interventions||'—')}</div>
          ${existing.diet_plan?`<div><strong>Diet:</strong> ${_esc(existing.diet_plan)}</div>`:''}
          ${existing.expected_outcomes?`<div><strong>Expected Outcomes:</strong> ${_esc(existing.expected_outcomes)}</div>`:''}
          ${existing.estimated_los_days?`<div><strong>Estimated LOS:</strong> ${existing.estimated_los_days} days</div>`:''}
          <div style="margin-top:4px">${cs}</div>
          <div style="color:var(--text-muted);font-size:11px">Created by ${_esc(existing.creator?.full_name||'—')} on ${new Date(existing.created_at).toLocaleString('en-IN',{dateStyle:'short',timeStyle:'short',timeZone:'Asia/Kolkata'})}</div>
        </div>
      </div>
      ${!existing.countersigned_by ? `
      <div style="background:#fff8e1;border:1.5px solid #f4d03f;border-radius:8px;padding:12px;margin-bottom:14px">
        <div style="font-size:12px;font-weight:600;color:#7a4a00;margin-bottom:6px">Countersign Care Plan (NABH — required within 24h)</div>
        <button data-onclick="countersignCarePlan" data-onclick-a0="${existing.id}" style="height:36px;padding:0 20px;background:#7a4a00;color:#fff;border:none;border-radius:7px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit">✅ Countersign as Clinician-in-Charge</button>
      </div>` : ''}
      <div style="font-size:12px;font-weight:600;color:var(--green-deep);margin-bottom:8px">Add Review Entry</div>
      <div style="display:grid;gap:8px">
        <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Patient Progress</label><textarea id="cp-review-progress" style="width:100%;height:52px;border:1.5px solid var(--border);border-radius:7px;padding:6px 10px;font-size:12px;font-family:inherit;resize:none" placeholder="How is the patient responding to treatment…"></textarea></div>
        <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Plan Changes</label><textarea id="cp-review-changes" style="width:100%;height:40px;border:1.5px solid var(--border);border-radius:7px;padding:6px 10px;font-size:12px;font-family:inherit;resize:none" placeholder="Modifications to treatment plan…"></textarea></div>
        <button data-onclick="saveCarePlanReview" data-onclick-a0="${existing.id}" style="height:36px;background:var(--green-deep);color:#fff;border:none;border-radius:7px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit">Save Review Entry</button>
      </div>`;
  } else {
    // New care plan form
    document.getElementById('cp-form-area').innerHTML = `
      ${deadlineWarn}
      <div style="display:grid;gap:10px">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Ayurvedic Diagnosis</label><input id="cp-dx-ay" type="text" value="${_esc(adm?.diagnosis_primary||'')}" placeholder="e.g. Vata-Kaphaja Amavata" style="width:100%;height:34px;border:1.5px solid var(--border);border-radius:7px;padding:0 10px;font-size:12px;font-family:inherit"/></div>
          <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">ICD-10 Code</label><input id="cp-dx-icd" type="text" placeholder="e.g. M05 — Rheumatoid Arthritis" style="width:100%;height:34px;border:1.5px solid var(--border);border-radius:7px;padding:0 10px;font-size:12px;font-family:inherit"/></div>
        </div>
        <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Dosha Involvement</label><input id="cp-dosha" type="text" placeholder="e.g. Vata-Pitta predominant, Rasa-Rakta dhatu affected" style="width:100%;height:34px;border:1.5px solid var(--border);border-radius:7px;padding:0 10px;font-size:12px;font-family:inherit"/></div>
        <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Treatment Goals *</label><textarea id="cp-goals" placeholder="Short-term: pain relief within 3 days. Long-term: improve mobility and reduce inflammation…" style="width:100%;height:60px;border:1.5px solid var(--border);border-radius:7px;padding:6px 10px;font-size:12px;font-family:inherit;resize:none"></textarea></div>
        <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Planned Interventions *</label><textarea id="cp-interventions" placeholder="Medications: Dashamula Kashaya 60ml BD, Rasna Saptak Kwatha OD. PK: Abhyanga + Swedana daily × 7 days. Nursing: vitals 4-hourly…" style="width:100%;height:64px;border:1.5px solid var(--border);border-radius:7px;padding:6px 10px;font-size:12px;font-family:inherit;resize:none"></textarea></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Diet Plan (Pathya-Apathya)</label><textarea id="cp-diet" placeholder="Pathya: warm, light, easily digestible food. Apathya: cold, heavy, spicy foods…" style="width:100%;height:52px;border:1.5px solid var(--border);border-radius:7px;padding:6px 10px;font-size:12px;font-family:inherit;resize:none"></textarea></div>
          <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Expected Outcomes</label><textarea id="cp-outcomes" placeholder="Reduction of joint pain by 50% in 7 days. Improved ROM…" style="width:100%;height:52px;border:1.5px solid var(--border);border-radius:7px;padding:6px 10px;font-size:12px;font-family:inherit;resize:none"></textarea></div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Estimated LOS (days)</label><input id="cp-los" type="number" min="1" placeholder="e.g. 14" style="width:100%;height:34px;border:1.5px solid var(--border);border-radius:7px;padding:0 10px;font-size:12px;font-family:inherit"/></div>
          <div><label style="font-size:11px;font-weight:600;color:var(--text-mid);display:block;margin-bottom:3px;text-transform:uppercase">Discharge Criteria</label><input id="cp-discharge-criteria" type="text" placeholder="e.g. Pain score <3, able to walk independently" style="width:100%;height:34px;border:1.5px solid var(--border);border-radius:7px;padding:0 10px;font-size:12px;font-family:inherit"/></div>
        </div>
        <button data-onclick="saveCarePlan" style="height:40px;background:var(--green-deep);color:#fff;border:none;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">📋 Save Care Plan</button>
      </div>`;
  }
};

window.closeCarePlanDrawer = function(isBackdropClick) {
  if (isBackdropClick === false) return; // click landed inside the drawer panel, not the backdrop itself
  document.getElementById('cp-drawer').style.display = 'none';
};

window.saveCarePlan = async function() {
  const goals         = document.getElementById('cp-goals').value.trim();
  const interventions = document.getElementById('cp-interventions').value.trim();
  if (!goals || !interventions) { _alert('error','Treatment goals and interventions are required'); return; }

  const { error } = await supabase.from('ipd_care_plans').insert({
    tenant_id:             tenantId,
    patient_id:            _cpPatientId,
    ipd_admission_id:      _cpAdmId,
    diagnosis_ayurveda:    document.getElementById('cp-dx-ay').value.trim()||null,
    diagnosis_icd10:       document.getElementById('cp-dx-icd').value.trim()||null,
    dosha_involvement:     document.getElementById('cp-dosha').value.trim()||null,
    treatment_goals:       goals,
    planned_interventions: interventions,
    diet_plan:             document.getElementById('cp-diet').value.trim()||null,
    expected_outcomes:     document.getElementById('cp-outcomes').value.trim()||null,
    estimated_los_days:    parseInt(document.getElementById('cp-los').value)||null,
    discharge_criteria:    document.getElementById('cp-discharge-criteria').value.trim()||null,
    created_by:            myProfile?.id,
  });
  if (error) { _alert('error', safeErrorMessage(error)); return; }
  await supabase.from('ipd_admissions').update({ care_plan_initiated_at: new Date().toISOString() }).eq('id', _cpAdmId);
  _carePlanAdmIds.add(_cpAdmId);
  _alert('success','Care plan saved. Please arrange countersignature within 24 hours.');
  openCarePlanDrawer(_cpAdmId, _cpPatientId);
  loadAll();
};

window.countersignCarePlan = async function(cpId) {
  const { error } = await supabase.from('ipd_care_plans').update({
    countersigned_by: myProfile?.id,
    countersigned_at: new Date().toISOString(),
  }).eq('id', cpId);
  if (error) { _alert('error', safeErrorMessage(error)); return; }
  _alert('success','Care plan countersigned.');
  openCarePlanDrawer(_cpAdmId, _cpPatientId);
};

window.saveCarePlanReview = async function(cpId) {
  const progress = document.getElementById('cp-review-progress')?.value.trim();
  const changes  = document.getElementById('cp-review-changes')?.value.trim();
  if (!progress && !changes) { _alert('error','Enter progress or plan changes'); return; }
  const { error } = await supabase.from('care_plan_reviews').insert({
    tenant_id:       tenantId,
    care_plan_id:    cpId,
    reviewed_by:     myProfile?.id,
    review_date:     todayLocalStr(),
    patient_progress: progress||null,
    plan_changes:    changes||null,
  });
  if (error) { _alert('error', safeErrorMessage(error)); return; }
  _alert('success','Review entry saved.');
  if (document.getElementById('cp-review-progress')) document.getElementById('cp-review-progress').value = '';
  if (document.getElementById('cp-review-changes'))  document.getElementById('cp-review-changes').value  = '';
};
