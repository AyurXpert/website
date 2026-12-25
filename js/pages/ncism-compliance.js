import { requireAuth, getCurrentTenantId, getCurrentRole } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { OPD_ATTENDANCE_FIELD } from '../utils/visitCategory.js';   // Session 409g (U8)
import { supabase } from '../core/db/supabaseClient.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { isNCISMType, SCHEDULE_IV, ncismRequiredBeds, bedDaysByDept as sharedBedDaysByDept, bedDayOccupancy, openAdmissionsByDept, OCC_DATA_CHECK } from '../config/ncism.js';
import { localDateStr, todayLocalStr, istDayStartUTC } from '../utils/dateUtils.js';
import {
  SCHEDULE_I_CODES, FACULTY_CONCURRENT_POSTS, buildDeptTree, _dedupById,
  deptRequirement, _computeIpdBedTotals, _renderComplianceSummaryBanner,
  _computeGrandCompliance, _collectStaffClassification,
} from '../config/ncismStaffCompliance.js';
import { notify } from '../components/notify.js';
import { printDocument, docHeader, shown } from '../utils/printDocument.js';
import { fetchAllRows } from '../utils/fetchAllRows.js';   // D2a (§745): report reads past the API row cap

await requireAuth(['super_admin','dept_admin','accountant'], 'login.html', { monitoringSafe: true });
initNavbar();
wireDelegatedEvents();
const tenantId = getCurrentTenantId();
const role     = getCurrentRole();

// Report = letterhead (reporting period) + whichever compliance view is showing.
window._print = () => {
  const $ = id => document.getElementById(id);
  printDocument([docHeader('NCISM Compliance Monitor', $('period-label').textContent.trim()),
    ...shown($('ncism-not-applicable'), $('ncism-metrics'))], { title: 'NCISM Compliance' });
};

// ── State ─────────────────────────────────────────────────────────────────────
let _period      = 'monthly';
let _refDate     = todayLocalStr();
let _cfg         = { ugIntake: 60, students: 0, opdTarget: 120, workdays: 6 };
let _showNonPg   = false;
let _tenantType  = '';

// NCISM Table-8 UG bed distribution ratios (by ncism_code)
const UG_BED_RATIOS = { KAY:.20, PK:.25, SHAL:.20, SHAK:.10, KAU:.10, AGD:.05, PST:.10 };

// NCISM Schedule I academic classification (pre-clinical / para-clinical / clinical),
// keyed by ncism_code — departments.category holds an unrelated ops/facility taxonomy
// (IPD_PARENT, HOUSEKEEPING, FINANCE, etc.) for synthetic HR-org sections, so it can't
// be used blindly here, but for a REAL NCISM-coded teaching department the correct source
// of truth is js/config/ncism.js's NCISM_DEPTS — matched exactly below (was previously
// out of sync: Agada Tantra mis-classified para-clinical instead of clinical, Dravyaguna/
// Rasashastra & Bhaishajya Kalpana mis-classified para-clinical instead of pre-clinical,
// Kriya Sharira missing entirely). Codes not in this map default to 'clinical' (the
// conservative, higher-requirement bucket). GENERAL and SCREENING_OPD are excluded
// entirely — not real NCISM-regulated teaching departments.
const DEPT_ACADEMIC_TYPE = {
  // Pre-clinical
  SS:'pre_clinical', RS:'pre_clinical', KS:'pre_clinical',
  DG:'pre_clinical', DRAVYAGUNA:'pre_clinical',
  RASASHASTRA_BK:'pre_clinical', RBK:'pre_clinical',
  // Para-clinical
  RNV:'para_clinical', ROGANIDANA:'para_clinical',
  SW:'para_clinical', SWASTHAVRITTA_YOGA:'para_clinical',
  // Clinical
  KAY:'clinical', KAYACHIKITSA:'clinical',
  PK:'clinical', PANCHAKARMA:'clinical',
  SHAL:'clinical', SHALYA_TANTRA:'clinical',
  SHAK:'clinical', SHALAKYA_KNM:'clinical', SHALAKYA_NETRA:'clinical',
  PST:'clinical', STRI_ROGA_PRASUTI:'clinical',
  KAU:'clinical', KAUMARABHRITYA:'clinical',
  AGD:'clinical', AGADA_TANTRA:'clinical',
  RASAYANA_VAJIKARANA:'clinical', MANASAROGA:'clinical',
  // Not real academic teaching departments — excluded from Faculty Strength
  GENERAL: null, SCREENING_OPD: null,
};
function _academicType(ncismCode) {
  // No ncism_code at all → not a real NCISM-regulated teaching department (facility/ops
  // departments like Security, Laundry, Finance, Housekeeping never get one — confirmed
  // empirically against the live schema, see memory: ncism_compliance_html_csp_hardening.md).
  if (!ncismCode) return null;
  const key = String(ncismCode).toUpperCase();
  if (key in DEPT_ACADEMIC_TYPE) return DEPT_ACADEMIC_TYPE[key];
  return 'clinical';
}

// ── Date range for period ─────────────────────────────────────────────────────
function _dateRange() {
  const ref = new Date(_refDate + 'T00:00:00');
  const day = ref.getDay();
  const mon = new Date(ref); mon.setDate(ref.getDate() - ((day + 6) % 7));

  let from, to;
  if (_period === 'daily') {
    from = to = _refDate;
  } else if (_period === 'weekly') {
    from = localDateStr(mon);
    to   = localDateStr(new Date(mon.getTime() + 6*86400000));
  } else if (_period === 'monthly') {
    from = _refDate.slice(0,8) + '01';
    to   = localDateStr(new Date(ref.getFullYear(), ref.getMonth()+1, 0));
  } else {
    const q = Math.floor(ref.getMonth() / 3);
    from = localDateStr(new Date(ref.getFullYear(), q*3, 1));
    to   = localDateStr(new Date(ref.getFullYear(), q*3+3, 0));
  }
  return { from, to };
}

function _workingDays(from, to) {
  const start = new Date(from); const end = new Date(to);
  let days = 0; const d = new Date(start);
  while (d <= end) { if (d.getDay() !== 0) days++; d.setDate(d.getDate()+1); }
  return days;
}

function _fmtRange(from, to) {
  const f = d => new Date(d+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); // ist-ok: local calendar date, same day everywhere
  return from === to ? f(from) : f(from) + ' – ' + f(to);
}

// ── Load config ───────────────────────────────────────────────────────────────
async function loadConfig() {
  const { data } = await supabase
    .from('tenants')
    .select('ug_intake,pg_student_strength,opd_daily_target,working_days_per_week,type')
    .eq('id', tenantId)
    .single();
  if (data) {
    _cfg.ugIntake  = data.ug_intake             || 60;
    _cfg.students  = data.pg_student_strength   || 0;
    _cfg.opdTarget = data.opd_daily_target      || (_cfg.ugIntake * 2);
    _cfg.workdays  = data.working_days_per_week || 6;
    _tenantType    = data.type || '';
  }
  document.getElementById('cfg-ug-intake').value  = _cfg.ugIntake;
  document.getElementById('cfg-opd-target').value = _cfg.opdTarget;
  document.getElementById('cfg-workdays').value   = _cfg.workdays;
}

// ── Save config ───────────────────────────────────────────────────────────────
window.saveConfig = async function() {
  // Session 385a (TODO §499): the UG intake and the OPD target are set by AyurXpert with the subscription (the server refuses a change
  // from here); only the working days per week are the hospital's own setting (owner Q5).
  _cfg.workdays  = parseInt(document.getElementById('cfg-workdays').value) || 6;

  if (role !== 'super_admin') { _alert('error','Only super_admin can change settings.'); return; }

  const { error } = await supabase.from('tenants').update({
    working_days_per_week: _cfg.workdays,
  }).eq('id', tenantId);

  if (error) { _alert('error', safeErrorMessage(error, 'Failed to save settings.')); return; }
  _alert('success','Settings saved.');
  loadAll();
};

// ── Period ────────────────────────────────────────────────────────────────────
window.setPeriod = function(p) {
  _period = p;
  document.querySelectorAll('.period-tab').forEach(t =>
    t.classList.toggle('active', t.dataset.period === p));
  loadAll();
};

// ── Main load ─────────────────────────────────────────────────────────────────
async function loadAll() {
  // Session 96: this whole page's metrics (OPD target from UG intake, Table-8 bed
  // ratios, Table-9 occupancy thresholds) only mean something for a teaching
  // institution — a plain hospital/pk_center/clinic tenant has no real UG intake
  // to size any of it against (found showing false "critical violations" on
  // WASA1631, a hospital-type test tenant, after only the Faculty/Staff sections
  // had been gated). Skip the compute entirely rather than patch each section.
  const naMsg = document.getElementById('ncism-not-applicable');
  const metrics = document.getElementById('ncism-metrics');
  const bannerElEarly = document.getElementById('ncism-staff-summary-banner');
  if (!isNCISMType(_tenantType)) {
    if (naMsg) naMsg.style.display = '';
    if (metrics) metrics.style.display = 'none';
    if (bannerElEarly) bannerElEarly.innerHTML = '';
    return;
  }
  if (naMsg) naMsg.style.display = 'none';
  if (metrics) metrics.style.display = '';

  _refDate = document.getElementById('cfg-date').value || todayLocalStr();
  const { from, to } = _dateRange();
  const wdays = _workingDays(from, to);

  document.getElementById('period-range').textContent = _fmtRange(from, to);
  document.getElementById('period-label').textContent =
    { daily:'Daily', weekly:'Weekly', monthly:'Monthly', quarterly:'Quarterly' }[_period]
    + ' compliance report · ' + _fmtRange(from, to);

  const [deptRes, visitsRes, bedsRes, admRes, specOpdsRes, opdsForTreeRes, allBedsRes, rawStaffDesigRes, totalOrgStaff] = await Promise.all([
    supabase.from('departments')
      // Session 136 -- category/parent_department_id added: needed by buildDeptTree/
      // deptRequirement (js/config/ncismStaffCompliance.js) for the shared Faculty/Staff
      // compliance sections below, same fields admin.html's HR tabs fetch.
      .select('id,name,ncism_code,category,parent_department_id,is_pg_dept,pg_seats_sanctioned,opd_id,is_active')
      .eq('tenant_id', tenantId)
      .order('is_pg_dept', { ascending: false })
      .order('name'),
    fetchAllRows(() => supabase.from('visits')
      .select('id,opd_id,created_at,is_teleconsultation,visit_category')
      .eq('tenant_id', tenantId)
      .eq(OPD_ATTENDANCE_FIELD, true)   /* Session 363 (owner Q8) + 409g (U8): a walk-in lab patient or an admission's visit is not an OPD attendance */
      .gte('created_at', from + 'T00:00:00+05:30')
      .lte('created_at', to + 'T23:59:59.999+05:30')),
    supabase.from('beds')
      .select('id,department_id,status,is_pg_allocated,bed_type')
      .eq('tenant_id', tenantId)
      .neq('bed_type', 'observation'),   // NCISM: observation beds excluded from IPD census
    // Fetch all admissions overlapping the period for Table-9 bed day formula
    fetchAllRows(() => supabase.from('ipd_admissions')
      .select('id,department_id,admitted_at,discharged_at')
      .eq('tenant_id', tenantId)
      .lte('admitted_at', to + 'T23:59:59.999+05:30')
      .or(`discharged_at.is.null,discharged_at.gte.${istDayStartUTC(from)}`)),
    // §18ak — specialty clinic OPDs (visits attributed to parent dept)
    supabase.from('opds')
      .select('id,parent_department_id')
      .eq('tenant_id', tenantId)
      .eq('is_specialty_clinic', true),
    // Session 136 -- real opds table + unfiltered beds + designation/department staff, for
    // the shared canonical Faculty/Staff compliance computation (buildDeptTree needs the
    // full opds list, not just specialty clinics; _computeIpdBedTotals needs ALL beds,
    // unlike the observation-excluded `bedsRes` above which is a different feature).
    supabase.from('opds').select('id,name,ncism_code').eq('tenant_id', tenantId).eq('is_active', true),
    supabase.from('beds').select('department_id').eq('tenant_id', tenantId),
    supabase.from('profiles').select('id,full_name,designation,department_id').eq('tenant_id', tenantId).eq('is_active', true),
    // Session 153 follow-up: filtered to is_active -- was counting terminated accounts too,
    // silently drifting "Total Staff" ahead of Recruited+Extra+outside-tracking once Terminate
    // started being used for real (same fix as admin.js's 3 call sites of this banner).
    supabase.from('profiles').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('is_active', true),
  ]);
  const totalOrgStaffCount = totalOrgStaff.count ?? 0;

  if (deptRes.error) { _alert('error',safeErrorMessage(deptRes.error, 'Failed to load departments.')); return; }

  const depts      = deptRes.data || [];
  const visits     = visitsRes.data || [];
  const beds       = bedsRes.data || [];

  // Build specialty OPD remap: specialty_opd_id → parent dept's opd_id
  const specialtyRemap = {};
  if (!specOpdsRes.error) {
    (specOpdsRes.data || []).forEach(s => {
      const pd = depts.find(d => d.id === s.parent_department_id);
      if (pd?.opd_id) specialtyRemap[s.id] = pd.opd_id;
    });
  }

  // Build maps — specialty OPD visits attributed to parent department's OPD
  const visitsByOpd = {};
  visits.forEach(v => {
    const effId = specialtyRemap[v.opd_id] || v.opd_id;
    visitsByOpd[effId] = (visitsByOpd[effId]||0) + 1;
  });

  // §21f — ICU beds tracked separately; excluded from general ward occupancy
  const icuBeds = beds.filter(b => b.bed_type === 'icu');
  window._icuBeds = icuBeds; // expose for renderStats
  const icuOccupied = icuBeds.filter(b => b.status === 'occupied').length;
  const regularBeds = beds.filter(b => b.bed_type !== 'icu');

  const bedsByDept = {};
  regularBeds.forEach(b => {
    if (!bedsByDept[b.department_id]) bedsByDept[b.department_id] = { total:0, pg:0, occupied:0, vacant:0 };
    const d = bedsByDept[b.department_id];
    d.total++;
    if (b.is_pg_allocated) d.pg++;
    if (b.status==='occupied') d.occupied++;
    if (b.status==='vacant')   d.vacant++;
  });

  // Table-9 bed day occupancy formula: (bed_days_occupied / (beds × days)) × 100
  // Midnight rule: same-day admission+discharge = 0.5 bed day
  const periodDays = Math.round((new Date(to+'T00:00:00') - new Date(from+'T00:00:00')) / 86400000) + 1;
  // the shared Table-9 arithmetic (ncism.js, the same as the Dashboard / MS desk / Doctor band); identical to the copy that was here
  const bedDaysByDept = sharedBedDaysByDept(admRes.data || [], from, to);
  const openByDept = openAdmissionsByDept(admRes.data || []);

  // §21d + §21i — Institution-level OPD: exclude teleconsultation + preventive (Swasthya Rakshana) visits
  // NCISM Regulation 42 footnote: tele visits NOT counted in mandatory OPD minimum
  // NCISM Regulation 40(7): Swasthya Rakshana (preventive) visits NOT counted in OPD minimum
  // Session 371B (plan session 370 B1): the institution OPD is the SERVER's one NCISM count (ncism_opd_daily): each patient once per
  // IST day, Screening + specialty = one, no tele / lab-only / deleted / cancelled, an emergency only when a doctor saw it, a no-show
  // never. The old "clinical" category filter counted NOTHING (reception never writes 'clinical'). The divisor is the server's OPD
  // days (weekly off + the hospital's holidays left out).
  const { data: ncDays, error: ncErr } = await supabase.rpc('ncism_opd_daily', { p_from: from, p_to: to });
  if (ncErr) notify(safeErrorMessage(ncErr, 'The NCISM OPD count could not be loaded — the institution OPD shows 0.'), 'error');
  const teleVisits      = visits.filter(v => v.is_teleconsultation);
  const preventiveVisits= visits.filter(v => v.visit_category === 'preventive');
  const totalActualOpd  = (ncDays || []).reduce((n, r) => n + Number(r.total || 0), 0);
  const opdDaysServer   = (ncDays || []).filter(r => r.is_opd_day !== false).length;
  const instOpdTarget  = _cfg.opdTarget * opdDaysServer;
  const instOpdPct     = instOpdTarget > 0 ? Math.round(totalActualOpd / instOpdTarget * 100) : 0;
  // Annualised for the 300-day NCISM year: the average per OPD day x 300
  const annualisedOpd  = opdDaysServer > 0 ? Math.round(totalActualOpd / opdDaysServer * 300) : 0;

  const rows = depts.filter(d => d.is_active).map(dept => {
    const actualOpd    = visitsByOpd[dept.opd_id] || 0;
    const deptOpdShare = totalActualOpd > 0 ? Math.round(actualOpd / totalActualOpd * 100) : 0;
    const bedInfo      = bedsByDept[dept.id] || { total:0, pg:0, occupied:0, vacant:0 };

    // NCISM Table-8 UG beds + PG beds (4 per sanctioned seat) — via the shared
    // ncismRequiredBeds() so this monitor can't drift from what bed-admin's Quick
    // Setup builds or the approval RPC's first-seed target.
    const { ug: ugRequiredBeds, pg: pgRequiredBeds, total: requiredBeds } = ncismRequiredBeds(
      UG_BED_RATIOS[dept.ncism_code], _cfg.ugIntake,
      { isPgDept: dept.is_pg_dept, pgSeats: dept.pg_seats_sanctioned || 0 });

    // NCISM Table-9 bed day occupancy (60% non-PG, 80% PG)
    const occThreshold = dept.is_pg_dept ? 80 : 60;
    const bedDays      = bedDaysByDept[dept.id] || 0;
    // ONE occupancy rule (ncism.js bedDayOccupancy): over 100 % is never shown as a figure -- "data check needed" + the reason
    const occ = bedInfo.total > 0 && periodDays > 0 ? bedDayOccupancy(bedDays, bedInfo.total, periodDays, openByDept[dept.id] || 0) : { pct: null, check: null };
    const occupancyPct = occ.check ? null : occ.pct;
    const occCheck = occ.check;

    return {
      dept,
      actualOpd, deptOpdShare,
      bedInfo, bedDays, periodDays, ugRequiredBeds, pgRequiredBeds, requiredBeds,
      occThreshold, occupancyPct, occCheck,
      wdays,
    };
  });

  // the hospital's occupancy = POOLED, exactly the Dashboard's figure (owner OK by name, 8 Dec 2026): all Table-9 bed days ÷ (all census
  // beds × days), through the one shared rule -- not the average of the department percentages (a 1-bed department weighed as much as a ward)
  const sumOf = o => Object.values(o).reduce((n, x) => n + x, 0);
  const hospOcc = bedDayOccupancy(sumOf(bedDaysByDept), regularBeds.length, periodDays, sumOf(openByDept));
  renderStats(rows, totalActualOpd, instOpdTarget, instOpdPct, annualisedOpd, teleVisits.length, preventiveVisits.length, hospOcc);
  renderViolations(rows, totalActualOpd, instOpdTarget, instOpdPct);
  renderTable(rows);

  // Session 136 -- canonical Faculty/Staff compliance data, shared with admin.html's HR tabs.
  const ugTier = _closestIntake(_cfg.ugIntake || 60);
  const bedTotals = _computeIpdBedTotals(depts, allBedsRes.data || []);
  const byDept = {};
  (rawStaffDesigRes.data || []).forEach(s => { if (!s.department_id) return; (byDept[s.department_id] = byDept[s.department_id] || []).push(s); });
  const cntDeptD = (deptId, keys) => (byDept[deptId] || []).filter(s => (keys || []).includes(s.designation)).length;
  const tree = buildDeptTree(depts, opdsForTreeRes.data || []);

  const bannerEl = document.getElementById('ncism-staff-summary-banner');
  if (bannerEl) {
    const { grandReq, grandMet } = _computeGrandCompliance(tree, ugTier, bedTotals, cntDeptD);
    const deptNameById = {}; (depts || []).forEach(d => { deptNameById[d.id] = d.name; });
    // Session 163: _collectStaffClassification, not the bare pair -- see its own comment
    // (ncismStaffCompliance.js). Keeps this standalone report agreeing with admin.html's HR
    // tabs on which bucket a given person is in.
    const { extraList, untrackedList } = _collectStaffClassification(tree, ugTier, bedTotals, byDept, rawStaffDesigRes.data, deptNameById);
    bannerEl.innerHTML = _renderComplianceSummaryBanner({ grandReq, grandMet, extraList, totalOrgStaff: totalOrgStaffCount, untrackedList });
  }

  await renderFaculty(tree, bedTotals, cntDeptD, ugTier);
  await renderStaffCompliance(tree, bedTotals, cntDeptD, ugTier);
  await renderNurseRatio(regularBeds);
}
window.loadAll = loadAll;

// ── Stats ─────────────────────────────────────────────────────────────────────
function renderStats(rows, totalActualOpd, instOpdTarget, instOpdPct, annualisedOpd, teleCount, preventiveCount, hospOcc = { pct: null, check: null }) {
  // OPD: institution-level (NCISM checks total, not per-dept)
  // §21d: excludes tele + preventive; shows 300-day annualised projection
  const exclusionNote = (teleCount + preventiveCount) > 0
    ? ` · ${teleCount} tele + ${preventiveCount} preventive excluded`
    : '';
  _setStatCard('sc-opd', instOpdPct + '%',
    `${totalActualOpd} clinical / ${instOpdTarget} required${exclusionNote} · 300-day est: ${annualisedOpd}`,
    instOpdPct >= 90 ? 'ok' : instOpdPct >= 70 ? 'warn' : 'danger');

  // IPD occupancy: average across all depts that have beds
  // IPD occupancy: the hospital's POOLED figure (owner OK by name, 8 Dec 2026; the Dashboard's figure, ncism.js bedDayOccupancy). Over 100 %
  // in the hospital or in any department is never shown as a figure: "data check needed" + which departments and why
  const occChecks = rows.filter(r => r.occCheck);
  if (hospOcc.check || occChecks.length) _setStatCard('sc-ipd', OCC_DATA_CHECK,
    occChecks.length ? `occupancy over 100 % in ${occChecks.map(r => r.dept.name).join(' / ')}: ${occChecks[0].occCheck}` : `hospital occupancy over 100 %: ${hospOcc.check}`, 'warn');
  else if (hospOcc.pct == null) _setStatCard('sc-ipd', '—', 'no census beds set up', 'danger');
  else _setStatCard('sc-ipd', hospOcc.pct + '%', `hospital occupancy, all census beds (min 60% non-PG, 80% PG)`,
    hospOcc.pct >= 70 ? 'ok' : hospOcc.pct >= 50 ? 'warn' : 'danger');

  // Beds: depts meeting total requirement
  const bedsMetRows = rows.filter(r => r.requiredBeds > 0 && r.bedInfo.total >= r.requiredBeds);
  const bedsReqRows = rows.filter(r => r.requiredBeds > 0);
  const bedsPct = bedsReqRows.length > 0
    ? Math.round(bedsMetRows.length / bedsReqRows.length * 100) : 100;
  _setStatCard('sc-beds', bedsPct + '%', `${bedsMetRows.length}/${bedsReqRows.length} depts have required beds`,
    bedsPct >= 100 ? 'ok' : bedsPct >= 75 ? 'warn' : 'danger');

  // §21f — ICU stat card (separate census per NCISM)
  // icuBeds and icuOccupied are in outer scope from the analysis
  if (document.getElementById('sc-icu')) {
    const icuTotal = (window._icuBeds || []).length;
    const icuOcc   = (window._icuBeds || []).filter(b => b.status === 'occupied').length;
    _setStatCard('sc-icu', icuTotal,
      `${icuOcc} occupied · separate from ward census`,
      icuTotal >= 5 ? 'ok' : icuTotal > 0 ? 'warn' : 'danger');
  }

  // Violations count
  const violations = _buildViolations(rows, totalActualOpd, instOpdTarget, instOpdPct);
  _setStatCard('sc-alerts', violations.length, violations.length === 0 ? 'No violations' : 'need attention',
    violations.length === 0 ? 'ok' : violations.filter(v => v.severity === 'critical').length > 0 ? 'danger' : 'warn');
}

function _setStatCard(id, val, sub, cls) {
  const card = document.getElementById(id);
  card.className = `stat-card ${cls}`;
  document.getElementById(id+'-val').textContent = val;
  document.getElementById(id+'-sub').textContent = sub;
}

// ── Violations ────────────────────────────────────────────────────────────────
function _buildViolations(rows, totalActualOpd, instOpdTarget, instOpdPct) {
  const v = [];

  // Institution OPD (NCISM 1:2 ratio)
  if (instOpdPct < 70)
    v.push({ dept:'Institution (OPD)', severity:'critical',
      msg:`OPD critically low: ${totalActualOpd} actual / ${instOpdTarget} required for period (${instOpdPct}%)` });
  else if (instOpdPct < 100)
    v.push({ dept:'Institution (OPD)', severity:'warning',
      msg:`OPD below target: ${totalActualOpd} actual / ${instOpdTarget} required for period (${instOpdPct}%)` });

  // Department-level bed and occupancy
  rows.forEach(r => {
    const name = r.dept.name;
    if (r.requiredBeds > 0 && r.bedInfo.total === 0) {
      v.push({ dept:name, severity:'critical',
        msg:`No beds configured. ${r.requiredBeds} required (UG: ${r.ugRequiredBeds}, PG: ${r.pgRequiredBeds}). Go to IPD Setup.` });
    } else if (r.requiredBeds > 0 && r.bedInfo.total < r.requiredBeds) {
      v.push({ dept:name, severity:'critical',
        msg:`Beds insufficient: ${r.bedInfo.total} allocated / ${r.requiredBeds} required (UG: ${r.ugRequiredBeds} + PG: ${r.pgRequiredBeds})` });
    }
    if (r.occCheck) {
      v.push({ dept:name, severity:'warning',
        msg:`IPD occupancy over 100 % — ${OCC_DATA_CHECK}: ${r.occCheck} (${r.bedDays.toFixed(1)} bed-days / ${r.bedInfo.total} beds × ${r.periodDays} days)` });
    }
    if (r.occupancyPct !== null && r.occupancyPct < r.occThreshold) {
      v.push({ dept:name, severity: r.occupancyPct < Math.round(r.occThreshold * 0.75) ? 'critical' : 'warning',
        msg:`IPD occupancy ${r.occupancyPct}% — below NCISM ${r.occThreshold}% threshold (${r.bedDays.toFixed(1)} bed-days / ${r.bedInfo.total} beds × ${r.periodDays} days)` });
    }
  });
  return v;
}

function renderViolations(rows, totalActualOpd, instOpdTarget, instOpdPct) {
  const violations = _buildViolations(rows, totalActualOpd, instOpdTarget, instOpdPct);
  const grid = document.getElementById('violations-grid');

  if (!violations.length) {
    grid.innerHTML = '<div class="no-violations">&#10003; All NCISM compliance thresholds are met for this period.</div>';
    return;
  }

  grid.innerHTML = violations.map(v => `
    <div class="violation-card ${v.severity}">
      <div class="violation-icon">${v.severity === 'critical' ? '&#9940;' : '&#9888;'}</div>
      <div class="violation-body">
        <div class="violation-dept">${_esc(v.dept)}</div>
        <div class="violation-msg">${_esc(v.msg)}</div>
      </div>
      <div style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:8px;flex-shrink:0;
        background:${v.severity==='critical'?'var(--red)':'var(--gold)'};color:#fff">
        ${v.severity.toUpperCase()}
      </div>
    </div>
  `).join('');
}

// ── Table ─────────────────────────────────────────────────────────────────────
function renderTable(rows) {
  const tbody     = document.getElementById('ct-body');
  const pgRows    = rows.filter(r => r.dept.is_pg_dept);
  const nonPgRows = rows.filter(r => !r.dept.is_pg_dept);

  let html = '';

  if (pgRows.length) {
    html += `<tr class="section-head"><td colspan="10">PG Departments (${pgRows.length}) — NCISM Compliance Tracked</td></tr>`;
    pgRows.forEach(r => { html += _row(r); });
  }

  if (_showNonPg && nonPgRows.length) {
    html += `<tr class="section-head"><td colspan="10">Non-PG Departments (${nonPgRows.length}) — Patient volume only</td></tr>`;
    nonPgRows.forEach(r => { html += _row(r); });
  } else if (!_showNonPg && nonPgRows.length) {
    html += `<tr><td colspan="10" style="text-align:center;padding:12px;font-size:12px;color:var(--text-muted)">
      + ${nonPgRows.length} non-PG department(s) hidden.
      <span class="toggle-non-pg no-print" data-onclick="toggleNonPg">Show</span>
    </td></tr>`;
  }

  tbody.innerHTML = html || '<tr><td colspan="10" style="text-align:center;padding:40px;color:var(--text-muted)">No departments configured. Go to IPD Setup.</td></tr>';
}

function _row(r) {
  const { dept, actualOpd, deptOpdShare, bedInfo, ugRequiredBeds, pgRequiredBeds, requiredBeds, occupancyPct, occThreshold, occCheck } = r;

  // OPD
  const opdShareCell = `<span style="font-size:11px;color:var(--text-muted)">${deptOpdShare}%</span>`;

  // Beds
  const bedsReqCell = requiredBeds > 0
    ? `<span title="UG: ${ugRequiredBeds} + PG: ${pgRequiredBeds}">${requiredBeds}</span>`
    : '<span style="color:var(--text-muted)">—</span>';
  const bedsChip = requiredBeds > 0
    ? (bedInfo.total >= requiredBeds
        ? _chip('ok', `${bedInfo.total}/${requiredBeds} ✓`)
        : _chip('danger', `${bedInfo.total}/${requiredBeds}`))
    : '<span class="chip na">—</span>';

  // Occupancy with correct threshold per dept type
  const occCell = occCheck
    ? `<span class="chip warn" data-occ-check="dept">${OCC_DATA_CHECK}</span><div class="occ-reason">${_esc(occCheck)}</div>`
    : occupancyPct !== null
    ? _prog(occupancyPct, occThreshold)
    : '<span class="chip na">No beds</span>';

  // Overall
  let overallCls = 'ok';
  if (requiredBeds > 0 && bedInfo.total < requiredBeds) {
    overallCls = 'danger';
  } else if (occCheck) {
    overallCls = 'warn';
  } else if (occupancyPct !== null && occupancyPct < occThreshold) {
    overallCls = occupancyPct < Math.round(occThreshold * 0.75) ? 'danger' : 'warn';
  }

  return `<tr>
    <td>
      <div class="dept-name">${_esc(dept.name)}</div>
      ${dept.ncism_code ? `<span class="ncism-tag">${dept.ncism_code}</span>` : ''}
    </td>
    <td class="num">${dept.pg_seats_sanctioned || '<span style="color:var(--text-muted)">—</span>'}</td>
    <td class="num" style="border-left:2px solid var(--border)">${actualOpd}</td>
    <td class="muted">${opdShareCell}</td>
    <td class="num" style="border-left:2px solid var(--border)">${bedsReqCell}</td>
    <td class="num">${bedInfo.total || '<span style="color:var(--text-muted)">0</span>'}</td>
    <td class="num">${bedInfo.pg || '<span style="color:var(--text-muted)">0</span>'}</td>
    <td class="num">${bedsChip}</td>
    <td style="min-width:120px">${occCell}</td>
    <td class="num">${_chip(overallCls, overallCls==='ok'?'✓ Compliant':overallCls==='warn'?'⚠ Review':'✗ Violation')}</td>
  </tr>`;
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function _prog(pct, threshold = 100) {
  const capped = Math.min(pct, 100);
  const cls = pct >= threshold ? 'ok' : pct >= threshold * .7 ? 'warn' : 'danger';
  return `<div class="prog-wrap">
    <div class="prog-bar"><div class="prog-fill ${cls}" style="width:${capped}%"></div></div>
    <div class="prog-pct ${cls}">${pct}%</div>
  </div>`;
}

function _chip(cls, label) {
  return `<span class="chip ${cls}">${label}</span>`;
}

function _esc(s) {
  return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function _alert(type, msg) { notify(msg, type); }   // Session 323: shared top-layer notify()

// ── Faculty compliance — NCISM Schedule IV (Regulation 34) ───────────────────
// SCHEDULE_IV now lives in js/config/ncism.js — shared with admin.js's HR panel,
// which had its own independent (and wrong) approximation. See that file for the
// full sourcing/validation note.

function _closestIntake(ug) {
  const keys = [60, 100, 150, 200];
  return keys.reduce((a, b) => Math.abs(b - ug) < Math.abs(a - ug) ? b : a);
}

// Session 136 -- both Faculty (Schedule I) and Staff (Schedule XX) sections below now share
// the exact same canonical, designation-based, department-scoped computation admin.html's HR
// tabs use (js/config/ncismStaffCompliance.js), replacing the old SCHEDULE_XX role-based
// table that used to live here. That old table counted every profile with role='doctor' or
// 'dept_admin' as generic "faculty" regardless of actual designation (Professor vs a plain
// RMO), and matched Schedule XX rows purely by system role rather than real designation +
// department -- a real accuracy gap on the exact page an external NCISM/university auditor
// would review. depts/tree/bedTotals/cntDeptD/ug are all built once in loadAll() and passed
// in here so this page can never silently drift from admin.html's own numbers again.

async function renderFaculty(tree, bedTotals, cntDeptD, ug) {
  const section = document.getElementById('faculty-section');
  if (!section) return;

  if (!isNCISMType(_tenantType)) { section.style.display = 'none'; return; }
  section.style.display = '';

  document.getElementById('faculty-intake-label').textContent = `UG Intake: ${_cfg.ugIntake || 60}`;

  const TYPE_LABEL = { clinical:'Clinical', para_clinical:'Para-clinical', pre_clinical:'Pre-clinical' };
  let totalActual = 0, totalReq = 0;
  const deptRows = [];
  tree.forEach(node => {
    if (!node.dept) return;
    _dedupById([node.dept, ...node.children]).forEach(d => {
      if (!d.ncism_code || !SCHEDULE_I_CODES.includes(d.ncism_code)) return;
      const r = deptRequirement(d, ug, bedTotals);
      const facRows = r.ladder.filter(row => row.ref === 'Sch I');
      if (!facRows.length) return;
      const profReq  = facRows.find(row => row.keys.includes('professor'))?.count || 0;
      const assocReq = facRows.find(row => row.keys.includes('associate_professor'))?.count || 0;
      const asstReq  = facRows.find(row => row.keys.includes('assistant_professor'))?.count || 0;
      const req    = facRows.reduce((s,row) => s + row.count, 0);
      const actual = facRows.reduce((s,row) => s + Math.min(cntDeptD(d.id, row.keys), row.count), 0);
      totalReq += req; totalActual += actual;
      deptRows.push({ d, typeKey: _academicType(d.ncism_code), profReq, assocReq, asstReq, req, actual });
    });
  });

  const diff   = totalActual - totalReq;
  const pct    = totalReq > 0 ? Math.round(totalActual / totalReq * 100) : 100;
  const sCls   = pct >= 100 ? 'ok' : pct >= 80 ? 'warn' : 'danger';
  document.getElementById('faculty-stats').innerHTML = `
    <div class="fstat ${sCls}">
      <div class="fstat-val">${totalActual}</div>
      <div class="fstat-lbl">Faculty on Record</div>
    </div>
    <div class="fstat ${sCls}">
      <div class="fstat-val">${totalReq}</div>
      <div class="fstat-lbl">NCISM Minimum Required</div>
    </div>
    <div class="fstat ${diff >= 0 ? 'ok' : 'danger'}">
      <div class="fstat-val">${diff >= 0 ? '+'+diff : diff}</div>
      <div class="fstat-lbl">${diff >= 0 ? 'Surplus' : 'Shortfall'}</div>
    </div>
    <div class="fstat ${sCls}">
      <div class="fstat-val">${pct}%</div>
      <div class="fstat-lbl">Faculty Strength %</div>
    </div>`;

  document.getElementById('faculty-tbody').innerHTML = deptRows.map(({ d, typeKey, profReq, assocReq, asstReq, req, actual }) => {
    const deptPct = req > 0 ? Math.round(actual / req * 100) : 100;
    const cls = deptPct >= 100 ? 'ok' : deptPct >= 80 ? 'warn' : 'danger';
    const statusLabel = deptPct >= 100 ? '✓' : '✗';
    return `<tr>
      <td><strong>${_esc(d.name)}</strong><br>
        <span style="font-size:10px;color:var(--text-muted)">${_esc(d.ncism_code||'')}</span></td>
      <td class="center"><span style="font-size:10px;background:#f0f0f0;padding:2px 6px;border-radius:4px">${_esc(TYPE_LABEL[typeKey]||'—')}</span></td>
      <td class="center">${profReq}</td>
      <td class="center">${assocReq}</td>
      <td class="center">${asstReq}</td>
      <td class="center"><strong>${req}</strong></td>
      <td class="center">${actual}</td>
      <td class="center"><span class="${cls}">${statusLabel} ${deptPct}%</span></td>
    </tr>`;
  }).join('') || `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:20px">No Schedule I departments configured</td></tr>`;
}

// §21g — Nurse-to-Bed Ratio Compliance (NCISM Schedule XX)
async function renderNurseRatio(regularBeds) {
  const panel = document.getElementById('nurse-ratio-panel');
  const body  = document.getElementById('nurse-ratio-body');
  if (!panel || !body) return;

  const totalBeds = regularBeds.length;
  if (totalBeds === 0) { panel.style.display = 'none'; return; }
  panel.style.display = '';

  // Count active nurses. Includes nurse_manager (Session 112 -- Nursing Superintendent/
  // Deputy Nursing Superintendent moved off the generic 'nurse' role onto their own role,
  // but they're still part of the nursing establishment headcount for this 1:10 bed ratio)
  const { data: nurses } = await supabase
    .from('profiles')
    .select('id')
    .eq('tenant_id', tenantId)
    .in('role', ['nurse', 'nurse_manager'])
    .eq('is_active', true);
  const activeNurses = nurses?.length || 0;

  const requiredNurses = Math.ceil(totalBeds / 10);  // 1:10 ratio
  const shortfall = Math.max(0, requiredNurses - activeNurses);
  const status = shortfall === 0 ? 'ok' : shortfall <= 2 ? 'warn' : 'deficit';
  const statusColor = status === 'ok' ? '#2d7a4f' : status === 'warn' ? '#c9902a' : '#dc2626';

  body.innerHTML = `
    <div style="display:flex;gap:24px;flex-wrap:wrap">
      <div><span style="font-weight:600;font-size:18px;color:${statusColor}">${activeNurses}</span>
        <span style="font-size:12px;color:var(--text-muted)"> active nurses</span></div>
      <div><span style="font-weight:600;font-size:18px;color:var(--green-deep)">${requiredNurses}</span>
        <span style="font-size:12px;color:var(--text-muted)"> required (1:10 for ${totalBeds} beds)</span></div>
      ${shortfall > 0
        ? `<div style="padding:4px 12px;background:#fdecea;border-radius:6px;color:#8b1a1a;font-weight:600;font-size:12px">⚠ ${shortfall} nurse shortfall</div>`
        : `<div style="padding:4px 12px;background:#e8f5ee;border-radius:6px;color:#1a4a2e;font-weight:600;font-size:12px">✓ Compliant</div>`}
    </div>
    <div style="font-size:11px;color:var(--text-muted);margin-top:6px">Note: ICU beds (${(window._icuBeds||[]).length}) excluded — ICU nursing ratio is 1:3 (NCISM Sch XX row 36), assessed separately.</div>`;
}

async function renderStaffCompliance(tree, bedTotals, cntDeptD, ug) {
  const section = document.getElementById('staff-section');
  if (!section) return;
  if (!isNCISMType(_tenantType)) { section.style.display = 'none'; return; }
  section.style.display = '';

  document.getElementById('staff-intake-label').textContent = `UG Intake: ${_cfg.ugIntake || 60}`;

  // Build rows -- same deduped department-tree walk as _computeGrandCompliance/
  // _collectExtraStaff (admin.html), excluding Schedule I / PG-only rows (those show in the
  // Faculty section above) and facultyHeld concurrent posts (still shown, never counted).
  let totalReq = 0, totalMet = 0, totalActual = 0;
  const rows = [];
  tree.forEach(node => {
    if (!node.dept) return;
    _dedupById([node.dept, ...node.children]).forEach(d => {
      const r = deptRequirement(d, ug, bedTotals);
      if (!r.mandated) return;
      r.ladder.forEach(row => {
        if (row.ref === 'Sch I' || row.ref?.startsWith('PG')) return;
        if (row.facultyHeld) {
          rows.push({ zone: row.zone, label: row.label, ref: row.ref, req: row.count, concurrent: true });
          return;
        }
        const actual = cntDeptD(d.id, row.keys);
        totalReq++;
        totalActual += actual;
        if (actual >= row.count) totalMet++;
        rows.push({ zone: row.zone, label: row.label, ref: row.ref, req: row.count, actual, met: actual >= row.count });
      });
    });
  });

  const pct = totalReq > 0 ? Math.round(totalMet / totalReq * 100) : 100;
  const sCls = pct >= 100 ? 'ok' : pct >= 75 ? 'warn' : 'danger';
  const totalRequired = rows.filter(r => !r.concurrent).reduce((s,r) => s + r.req, 0);
  document.getElementById('staff-stats').innerHTML = `
    <div class="fstat ${sCls}">
      <div class="fstat-val">${totalActual}</div>
      <div class="fstat-lbl">Total Staff Matched</div>
    </div>
    <div class="fstat">
      <div class="fstat-val">${totalRequired}</div>
      <div class="fstat-lbl">Total Required (Sch XX)</div>
    </div>
    <div class="fstat ${pct >= 100 ? 'ok' : 'danger'}">
      <div class="fstat-val">${totalMet}/${totalReq}</div>
      <div class="fstat-lbl">Positions Met</div>
    </div>
    <div class="fstat ${sCls}">
      <div class="fstat-val">${pct}%</div>
      <div class="fstat-lbl">Staffing Compliance</div>
    </div>`;

  // Zone group rows
  let lastZone = '';
  document.getElementById('staff-tbody').innerHTML = rows.map(r => {
    const zoneHeader = r.zone !== lastZone
      ? `<tr style="background:#f0fdf4"><td colspan="6" style="font-weight:700;font-size:11px;color:#166534;padding:6px 10px;text-transform:uppercase;letter-spacing:.5px">${_esc(r.zone)}</td></tr>`
      : '';
    lastZone = r.zone;
    if (r.concurrent) {
      return zoneHeader + `<tr>
        <td></td>
        <td>${_esc(r.label)}<br><span style="font-size:10px;color:var(--text-muted)">Typically held concurrently by an existing faculty member — not counted in totals</span></td>
        <td class="center">${r.req}</td>
        <td class="center"><span style="font-size:10px;background:#f0f0f0;padding:2px 6px;border-radius:4px">${_esc(r.ref)}</span></td>
        <td class="center">—</td>
        <td class="center">—</td>
      </tr>`;
    }
    const cls    = r.met ? 'ok' : r.actual > 0 ? 'warn' : 'danger';
    const status = r.met ? '✓ Met'
                 : r.actual > 0 ? `⚠ ${r.req - r.actual} short`
                 : '✗ None';
    return zoneHeader + `<tr>
      <td></td>
      <td>${_esc(r.label)}</td>
      <td class="center"><strong>${r.req}</strong></td>
      <td class="center"><span style="font-size:10px;background:#f0f0f0;padding:2px 6px;border-radius:4px">${_esc(r.ref)}</span></td>
      <td class="center">${r.actual}</td>
      <td class="center"><span class="${cls}">${status}</span></td>
    </tr>`;
  }).join('') || `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:20px">No Schedule XX departments configured</td></tr>`;
}


// ── Toggle non-PG ─────────────────────────────────────────────────────────────
window.toggleNonPg = function() {
  _showNonPg = !_showNonPg;
  document.getElementById('toggle-non-pg').textContent =
    _showNonPg ? 'Hide non-PG departments' : 'Show non-PG departments';
  loadAll();
};

// ── CSV Export ────────────────────────────────────────────────────────────────
window.exportCSV = function() {
  const rows = document.querySelectorAll('#ct tbody tr:not(.section-head)');
  const headers = ['Department','NCISM Code','PG Seats','OPD Actual','OPD % of Inst','Beds Required','Total Beds','PG Beds','Occupancy %','Status'];
  const lines = [headers.join(',')];
  rows.forEach(r => {
    const cells = r.querySelectorAll('td');
    if (cells.length < 10) return;
    const deptName = cells[0].querySelector('.dept-name')?.textContent.trim() || '';
    const ncism    = cells[0].querySelector('.ncism-tag')?.textContent.trim() || '';
    const rest = [1,2,3,4,5,6,7,8,9].map(i => cells[i]?.textContent.trim() || '');
    lines.push([deptName, ncism, ...rest].join(','));
  });
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ncism-compliance-${_period}-${_refDate}.csv`;
  a.click();
};

// ── Init ──────────────────────────────────────────────────────────────────────
document.getElementById('cfg-date').value = _refDate;
await loadConfig();
await loadAll();
