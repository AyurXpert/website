import { requireAuth, getCurrentProfile, getCurrentTenant, getCurrentTenantId,
         getCurrentRole, getPendingApprovals, hasModule } from '../core/auth.js';
import { billCategory, BILL_CATEGORY_LABEL, OUTSTANDING_STATUSES, dueAmount, summarisePeriod, istDate } from '../modules/billing/billCategory.js';
import { initNavbar } from '../components/navbar.js';
import { isOpdAttendance, OPD_ATTENDANCE_FIELD } from '../utils/visitCategory.js';   // Session 409g (U8): the one OPD-attendance rule
import { tenantTypeLabel } from '../utils/tenantTypeLabel.js';   // TODO §140: was navbar.js's private _tenantTypeLabel (ReferenceError here)
import { supabase }   from '../core/db/supabaseClient.js';
import { logAudit }   from '../core/auditLogger.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { isNCISMType, NCISM_DEPTS, CLINICAL_CODES, UG_BED_RATIOS, ncismRequiredBeds, PK_THERAPY_ROOM_COUNT } from '../config/ncism.js';
import { SESSION_KEYS } from '../config/constants.js';
import { DESIGS, DESIG_MAP, DESIG_CATS, isPowerfulPosition } from '../config/designations.js';
import { RELIEVE_REASON_TYPES, canActOnStaff, relievedLabel, callStaffStatus } from '../utils/staffActions.js';   // Session 351 (TODO §233)
import { designationRoleProblem, DESIG_REQUIRED_ROLE } from '../utils/staffPowers.js';   // Session 359 (TODO §293 rule 3)
import { localDateStr, todayLocalStr, monthEndStr, todayISTStr, istMonthStr, istDayStartUTC, istDayEndUTC } from '../utils/dateUtils.js';
import {
  NCISM_XX_ROWS, ORG_TREE_DEF, OPD_CHILD_NCISM_CODES,
  _deptKey, buildDeptTree, _dedupById, _scheduleIFacultyTotal, deptRequirement,
  _computeIpdBedTotals, _computeGrandCompliance,
  _renderComplianceSummaryBanner, SCHEDULE_I_CODES, _rowStatusInfo,
  _renderComplianceLegend, _designationRollup, _collectStaffClassification, _collectOrganisationStaff,
} from '../config/ncismStaffCompliance.js';
import { notify } from '../components/notify.js';
import { isNonDiseaseNamc, NON_DISEASE_LABEL } from '../config/healthyVisit.js';   // Session 807 (TODO §807)
import { mountItemTaxApprovals } from '../modules/pharmacy/itemTax.js';
import { mountTaxSettings } from '../modules/tax/taxSettings.js';
import { mountTaxProfiles } from '../modules/tax/taxProfiles.js';
import { mountTaxApprovals, TAX_APPROVAL_TYPES } from '../modules/tax/taxApprovals.js';
import { printDocument, docHeader } from '../utils/printDocument.js';
import { renderOpdWorkflowSettings } from '../modules/opd/opdWorkflowSettings.js';
// Session 366 (TODO §350-§352, plan §0.1): bulk invite, self-signup switch, login email / phone in HR
import { mountBulkInvite } from '../modules/staff/bulkInvite.js';
import { renderSelfSignupSetting } from '../modules/staff/selfSignupSetting.js';
import { renderAskToAddSetting } from '../modules/billing/askToAddSetting.js';   // Session 386b-2b M2b (F24) / M2c: "Ask to add a procedure"
import { renderAbdmShareSetting } from '../modules/abdm/abdmShareSetting.js';
import { renderBayFlowSetting } from '../modules/scheduler/bayFlowSetting.js';   // Session 396 T1b-2 (D1)
import { abdmOn, closeAbdmPanel } from '../modules/abdm/comingSoon.js';   // Session 379a
import { renderDeptTargetsSetting } from '../modules/screening/deptTargetsSetting.js';   // Session 374B
import { renderOverflowSetting } from '../modules/screening/overflowSetting.js';   // Session 375 (§407)
import { inviteLink, inviteMessage, whatsAppButton, emailInvites, fmtDate, loadLoginEmails, mountPhoneEditor, mountEmailChanger, BTN_OUT } from '../modules/staff/staffContacts.js';
import { mountJoinCodePanel, mountResetCodePanel, mountJoinsList, isInternalName } from '../modules/staff/joinCodes.js';   // Session 409d (§666)
import { loadDepositWaivers, isAdmissionOverseer } from '../modules/ipd/admissionCounter.js';   // Session 357 (owner addition 8)
import { positionsForDept } from '../config/deptPositions.js';   // Session 383 (owner, rehearsal 9 Nov)
import { fetchAllRows } from '../utils/fetchAllRows.js';   // D2a (§745): report reads past the API row cap
// D3 (spec §2.6): the dark left menu + the Dashboard drawing
import { renderD3Menu, setD3Active, setD3Count, d3MenuToggle, rememberedD3Item } from '../components/d3Menu.js';
import { adminMenuGroups, ADMIN_MENU_FOOTER, renderNmd, opdBand, ipdBand, renderKpis, money, renderDeptTable, renderSmallCards, loadHospitalFigures, renderOnboarding } from '../modules/admin/d3Dashboard.js';
import { formatINR } from '../utils/money.js';
import { loadNamasteByCodes, namasteParts } from '../utils/namasteLabel.js';

await requireAuth(['super_admin','dept_admin']);
initNavbar();
wireDelegatedEvents();

const profile  = getCurrentProfile();
const tenant   = getCurrentTenant();
const tenantId = getCurrentTenantId();
const role     = getCurrentRole();
if (!profile) { window.location.href = 'login.html'; }
// Session 357 (TODO §276): the 🔔 bell -- since Session 386b-2b (§554) mounted by the shared navbar on every page
document.title = 'Master Control — ' + (tenant?.name || 'AyurXpert');

const todayStr   = todayLocalStr();
const todayStart = todayStr + 'T00:00:00+05:30';   // IST day bounds (TODO §59) — a naive time is read as UTC
const todayEnd   = todayStr + 'T23:59:59.999+05:30';

// D3 left menu (spec §2.6): its constants are declared BEFORE _bootMasterControl() -- the boot draws the menu, and a `const` read before its
// own line throws (TDZ). Found 7 Dec 2026: every Dept Admin (not the Super Admin, whose `role === 'super_admin' ||` never read
// LEAVE_HOLIDAY_ADMIN) got "Cannot access 'LEAVE_HOLIDAY_ADMIN' before initialization" and admin.html stopped (no menu, no sections).
const D3_SECTION = { dashboard: ['stats'], needs: ['stats'], accounts: ['accounts'], 'deposit-waivers': ['accounts'], 'staff-hr': ['hr', 'staff'],
  'org-staff': ['hr', 'orgstaff'], leave: ['hr', 'leave'], departments: ['departments'], packages: ['packages'], infrastructure: ['infrastructure'],
  monthly: ['monthly'], 'ncism-reports': ['compliance-reports'], nabh: ['nabh'], 'org-profile': ['org-profile'], modules: ['modules'],
  subscription: ['subscription'], abdm: ['abdm-bridge'], 'ncism-setup': ['stats'], 'hr:access': ['hr', 'access'], 'hr:decisions': ['hr', 'decisions'] };
const LEAVE_HOLIDAY_ADMIN = ['medical_director', 'principal', 'medical_superintendent'];
const D3_TILE_PAGES = new Set(['hr.html', 'hr.html#credentials', 'reception.html#admreq', 'fee-admin.html', 'ncism-compliance.html',
  'opd-admin.html']);   // = the HR tab's own rule below (Session 204); opd-admin.html = the onboarding card's "Open OPD setup" (409g; check-409g-reach R1b found it missing, 25 Dec)


// Non-admin roles are already redirected by requireAuth() above before this line
// ever runs — no local redirect logic needed here (removed a stale duplicate
// ROLE_HOME map that had drifted out of sync with js/config/constants.js).
_bootMasterControl();

// ════════════════════════════════════════════════
// MASTER CONTROL BOOT
// ════════════════════════════════════════════════
function _bootMasterControl() {
  document.getElementById('admin-shell').style.display = 'flex';
  document.getElementById('sb-org-name').textContent  = tenant?.name || '—';
  document.getElementById('sb-org-code').textContent  = tenant?.tenant_code || '—';
  document.getElementById('sb-org-type').textContent  = _tenantLabel(tenant?.type) + ' ·';
  document.getElementById('stats-date').textContent   =
    new Date().toLocaleDateString('en-IN',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Asia/Kolkata'});

  document.getElementById('sidebar-copy-code').addEventListener('click', () => {
    navigator.clipboard.writeText(tenant?.tenant_code||'')
      .then(()=>_toast('Organisation code copied!'))
      .catch(()=>_toast('Code: '+(tenant?.tenant_code||'')));
  });

  // Session 357c (f): the "Deposit waivers" sidebar entry -- the Super Admin / the MS only (the report's server rule decides the data)
  const _sbWaivers = document.getElementById('sb-deposit-waivers');
  if (_sbWaivers) {
    _sbWaivers.hidden = !isAdmissionOverseer(profile);
    _sbWaivers.style.display = _sbWaivers.hidden ? 'none' : '';   // .sb-item sets display:flex, which would win over [hidden]
    _sbWaivers.addEventListener('click', () => setTimeout(() => document.getElementById('deposit-waivers-card')?.scrollIntoView({ block: 'start' }), 300));
  }

  // ── D3 left menu (spec §2.6): drawn from data; its buttons run the same sections as the (hidden) icon rail ──
  _d3MenuBoot();

  // ── Sidebar navigation (section switching) ──────────────────────────────────
  document.querySelectorAll('.sb-item[data-target],.sb-sub[data-target]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.target, sub = btn.dataset.sub;
      // Update active state
      document.querySelectorAll('.sb-item[data-target],.sb-sub[data-target]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (btn.classList.contains('sb-sub')) {
        document.querySelector(`.sb-item[data-target="${t}"]`)?.classList.add('active');
      }
      _showSection(t, sub);
    });
  });

  // Session 345c2b (TODO §159): the HR header is sticky -- its height goes into --hr-sticky-h so a card scrolled into
  // view (scroll-margin-top in admin.html) lands BELOW it instead of under it
  const _hrSticky = document.querySelector('#section-hr .sec-hd-sticky');
  if (_hrSticky && 'ResizeObserver' in window) {
    new ResizeObserver(() => { if (_hrSticky.offsetHeight) document.documentElement.style.setProperty('--hr-sticky-h', `${_hrSticky.offsetHeight}px`); }).observe(_hrSticky);
  }

  // ── Hash routing — honour admin.html#stats links from other pages ────────────
  // #target:sub (e.g. #hr:dept) also drives HR's own sub-tabs (.hr-tab, data-sub), which
  // aren't otherwise reachable via a direct link — Session 104: the NCISM Setup Compliance
  // checklist's "All departments configured" needs to land specifically on HR's
  // "Dept. Staff" sub-tab (the one unfiltered department list matching its own "29 active
  // departments" count), not just the HR section's default Staff-list sub-tab.
  function _handleHash() {
    const hash = location.hash.slice(1);
    if (!hash) return;
    const [target, sub] = hash.split(':');
    const btn = document.querySelector(`.sb-item[data-target="${target}"],.sb-sub[data-target="${target}"]`);
    if (btn) btn.click();
    if (sub) setTimeout(() => document.querySelector(`.hr-tab[data-sub="${sub}"]`)?.click(), 50);
  }
  setTimeout(_handleHash, 300);
  window.addEventListener('hashchange', _handleHash);

  // Fresh Teaching Hospital/College registration — land on Subscription so the
  // admin can set up NCISM intake/PG capacity right away. Isolated to this one
  // flag/page rather than a login.js redirect param, since login.js's redirect
  // flow is shared by every role and tenant type.
  if (localStorage.getItem('ax_post_reg_open_subscription') === '1') {
    localStorage.removeItem('ax_post_reg_open_subscription');
    setTimeout(() => document.querySelector('.sb-item[data-target="subscription"]')?.click(), 300);
  }

  // HR sub-tabs
  // Session 337: the "Credentials (Reg. No.)" pointer goes to hr.html, which needs the HR module
  const credLink = document.getElementById('hr-credentials-link');
  if (credLink && !hasModule('hr')) credLink.style.display = 'none';
  document.querySelectorAll('.hr-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.hr-tab').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      const sub = btn.dataset.sub;
      _d3Sync('hr', sub);
      if (sub === 'hierarchy') {
        _hrSub('hierarchy');
        if (window._staffAll) renderHierarchy(window._staffAll);
        else window.loadHR('hierarchy');
      } else if (sub === 'staff') {
        // Session 383 (owner, rehearsal 9 Nov): All Staff was only shown, never re-drawn -- after an approval on Login Access it kept the
        // old rows ("pending_approval" for an account the server had approved). It now re-reads and re-draws every time it is opened.
        window.loadHR('staff');
      } else {
        _hrSub(sub);
      }
    });
  });

  setTimeout(() => { window.loadStats(); window.renderSubBanner(); window.renderMigrationBanner(); }, 0);
  // spec §1.9: the open menu item is remembered per page (sessionStorage) -- reopened when no #link / first-run choice says otherwise
  setTimeout(() => {
    const kept = rememberedD3Item();
    if (!location.hash && kept && kept !== 'dashboard' && !document.querySelector('.content-section.active:not(#section-stats)')) window.d3Go(kept);
  }, 350);
}

// ════════════════════════════════════════════════
// D3 LEFT MENU (spec §2.6, coverage parts 1c / 1d)
// ════════════════════════════════════════════════
// menu key -> [section, HR sub-tab]; items with an href are plain links (another page)
function _d3MenuBoot() {
  const menu = document.getElementById('d3-menu');
  if (!menu) return;
  const day = Number(todayISTStr().slice(8, 10));
  renderD3Menu(menu, adminMenuGroups({
    isOverseer: isAdmissionOverseer(profile), hasHr: hasModule('hr'), hasFinance: hasModule('finance'),
    showLeave: role === 'super_admin' || LEAVE_HOLIDAY_ADMIN.includes(profile?.designation),
    ncismDue: isNCISMType(tenant?.type) && day >= 8 && day <= 10,
  }), { activeKey: 'dashboard', label: 'Super Admin menu', footer: ADMIN_MENU_FOOTER });
  window.d3MenuToggle = d3MenuToggle;
  window.d3Go = function (key) {
    if (key === 'copy-code') { document.getElementById('sidebar-copy-code')?.click(); return; }
    // a page link in a Dashboard tile ("page:hr.html#credentials"): only the pages the tiles name (an allow-list, no pattern)
    if (typeof key === 'string' && key.startsWith('page:')) {
      const url = key.slice(5);
      if (D3_TILE_PAGES.has(url)) location.href = url;
      return;
    }
    const r = D3_SECTION[key];
    if (!r) return;
    const [target, sub] = r;
    // the (hidden) icon-rail button runs exactly today's path; a D3-only section (NABH) is shown directly
    const railBtn = document.querySelector(`.sb-item[data-target="${target}"]`);
    if (railBtn) railBtn.click(); else _showSection(target, sub);
    if (sub) setTimeout(() => document.querySelector(`.hr-tab[data-sub="${sub}"]`)?.click(), 50);
    _d3Sync(target, sub, key);
    const scrollTo = { needs: 'd3-nmd', 'deposit-waivers': 'deposit-waivers-card', 'ncism-setup': 'd3-setup-wrap' }[key];
    if (key === 'ncism-setup') { const w = document.getElementById('d3-setup-wrap'); if (w) w.hidden = false; }
    if (scrollTo) setTimeout(() => document.getElementById(scrollTo)?.scrollIntoView({ block: 'start' }), 300);
    else window.scrollTo({ top: 0 });
  };
}

// the open item follows the open section, whichever way it was opened (menu, #link, an in-page button, an HR tab)
function _d3Sync(target, sub, key) {
  const k = key && D3_SECTION[key]?.[0] === target ? key
    : target === 'stats' ? 'dashboard' : target === 'abdm-bridge' ? 'abdm' : target === 'compliance-reports' ? 'ncism-reports'
    : target === 'hr' ? (sub === 'orgstaff' ? 'org-staff' : sub === 'leave' ? 'leave' : 'staff-hr') : target;
  setD3Active(k);
}

function _showSection(target, sub) {
  document.querySelectorAll('.content-section').forEach(s=>s.classList.remove('active'));
  document.getElementById('section-'+target)?.classList.add('active');
  _d3Sync(target, sub);
  if (target==='nabh')           window.loadNabhStatus && window.loadNabhStatus();
  if (target==='hr')             window.loadHR(sub||'staff');
  if (target==='departments')    window.loadDepts();
  if (target==='infrastructure') window.loadInfraSetup();
  if (target==='monthly')        window.initMonthlyReport();
  if (target==='subscription')   window.loadSubscription();
  if (target==='packages')       window.loadPackages();
  if (target==='modules')        window.loadModules();
  if (target==='accounts')           window.loadAccounts();
  if (target==='abdm-bridge') {
    if (abdmOn()) { window.loadAbdmCallbacks(); window.loadFacilityRegistration(); }
    else closeAbdmPanel(document.getElementById('section-abdm-bridge'), { keep: '.sec-hd' });   // Session 379a
  }
  if (target==='org-profile')        window.loadOrgProfile();
  if (target==='compliance-reports') {
    const today = istMonthStr();
    document.getElementById('sdf-month').value    = today;
    document.getElementById('stat-month').value   = today;
    document.getElementById('namste-month').value = today;
    // Check if 10th-of-month alert needed
    const day = new Date().getDate();
    const alertEl = document.getElementById('sdf-alert');
    if (alertEl && day >= 8 && day <= 10) {
      alertEl.textContent = '⚠ Monthly SDF upload is due by the 10th. Generate and upload to the NCISM portal now.';
      alertEl.style.display = '';
    }
  }
}

// ────────────────────────────────────────────────
// SECTION 1 — STATISTICS
// ────────────────────────────────────────────────
window.loadStats = async function() {
  // 399d-P (T24, owner 6 Dec 2026): "Patients seen today" = the ONE NCISM OPD count (ncism_opd_daily, §394 "Seen"), not visit rows
  // (T23): a failed read is null and shows "—" + "could not load", never 0
  const [patients, revenue, beds, pending, staff, depts, tenantRow] = await Promise.all([
    _ncismOpdTotal(istDate(new Date().toISOString()), istDate(new Date().toISOString())),
    _netSalesToday(),                                   // Session 344a: gross - returns completed today
    _count('beds',[['tenant_id',tenantId],['status','occupied']]),
    _count('profiles',[['tenant_id',tenantId],['status','pending_approval']]),
    _count('profiles',[['tenant_id',tenantId],['is_active',true]]),
    _count('departments',[['tenant_id',tenantId],['is_active',true]]),
    supabase.from('tenants').select('ug_intake,opd_daily_target,type').eq('id',tenantId).single(),
  ]);

  const tenant    = tenantRow?.error ? null : tenantRow?.data;
  const ugIntake  = tenant?.ug_intake  || 0;
  const dailyTgt  = tenant?.opd_daily_target || (ugIntake * 2) || 0;
  const isCollege = isNCISMType(tenant?.type);

  // D3 (spec §2.6): the Dashboard -- Needs my decision, the two NCISM bands, the 6 tiles, Departments today, the 3 small cards
  _d3Dashboard({ patients, revenue, staff, beds, pending, dailyTgt });

  // ── NCISM OPD attendance compliance banner ──────────────────────────────────
  const banner = document.getElementById('opd-compliance-banner');
  if (isCollege && dailyTgt > 0 && patients === null) {
    banner.innerHTML = `<div class="opd-alert amber"><div class="opd-alert-icon">⚠️</div><div class="opd-alert-body">
      <div class="opd-alert-title">NCISM OPD Attendance — Today</div><div>The NCISM OPD count could not be loaded — no figure is shown.</div></div></div>`;
  } else if (isCollege && dailyTgt > 0) {
    const pct     = Math.min(Math.round((patients / dailyTgt) * 100), 100);
    const cls     = pct >= 80 ? 'green' : pct >= 50 ? 'amber' : 'red';
    const icon    = pct >= 80 ? '✅' : pct >= 50 ? '⚠️' : '🚨';
    const msg     = pct >= 100
      ? `NCISM target achieved — ${patients} patients (target: ${dailyTgt})`
      : pct >= 80
      ? `On track — ${patients} / ${dailyTgt} patients today (${pct}% of NCISM target)`
      : pct >= 50
      ? `Below target — ${patients} / ${dailyTgt} patients today. Need ${dailyTgt - patients} more to meet NCISM minimum.`
      : `Critical — only ${patients} / ${dailyTgt} patients today (${pct}%). Immediate action needed to meet NCISM OPD attendance norm.`;
    const barColour = pct >= 80 ? 'var(--green-mid)' : pct >= 50 ? '#e0a800' : 'var(--red)';
    banner.innerHTML = `<div class="opd-alert ${cls}">
      <div class="opd-alert-icon">${icon}</div>
      <div class="opd-alert-body">
        <div class="opd-alert-title">NCISM OPD Attendance — Today (UG Intake: ${ugIntake} | Required: ${dailyTgt}/day)</div>
        <div>${msg}</div>
        <div class="opd-alert-prog"><div class="opd-alert-prog-bar" style="width:${pct}%;background:${barColour}"></div></div>
      </div>
    </div>`;
  } else {
    banner.innerHTML = '';
  }

  // ── NCISM IPD bed compliance alert ──────────────────────────────────────────
  const ipdBanner = document.getElementById('ipd-compliance-banner');
  if (isCollege && ugIntake > 0) {
    const UG_BED_RATIOS = {KAY:.20,PK:.25,SHAL:.20,SHAK:.10,KAU:.10,AGD:.05,PST:.10};
    const [deptRes, bedRes] = await Promise.all([
      supabase.from('departments').select('id,name,ncism_code,is_pg_dept,pg_seats_sanctioned').eq('tenant_id',tenantId).eq('is_active',true),
      supabase.from('beds').select('department_id,status').eq('tenant_id',tenantId),
    ]);
    const allDepts = deptRes.data || [];
    const allBeds  = bedRes.data  || [];

    const bedCountByDept = {};
    const occCountByDept = {};
    allBeds.forEach(b => {
      bedCountByDept[b.department_id] = (bedCountByDept[b.department_id] || 0) + 1;
      if (b.status === 'occupied') occCountByDept[b.department_id] = (occCountByDept[b.department_id] || 0) + 1;
    });

    const violations = [];
    allDepts.forEach(d => {
      const ratio = UG_BED_RATIOS[d.ncism_code];
      if (!ratio) return;
      const required = ncismRequiredBeds(ratio, ugIntake, { isPgDept: d.is_pg_dept, pgSeats: d.pg_seats_sanctioned || 0 }).total;
      const actual   = bedCountByDept[d.id] || 0;
      const occupied = occCountByDept[d.id] || 0;
      const occPct   = actual > 0 ? Math.round(occupied / actual * 100) : null;
      const threshold= d.is_pg_dept ? 80 : 60;

      if (actual < required) {
        violations.push({severity:'critical', dept:d.name, msg:`Only ${actual} beds allocated — NCISM requires ${required}`});
      } else if (occPct !== null && occPct < threshold) {
        const sev = occPct < Math.round(threshold * 0.75) ? 'critical' : 'warning';
        violations.push({severity:sev, dept:d.name, msg:`Occupancy ${occPct}% — below NCISM minimum of ${threshold}%`});
      }
    });

    if (violations.length) {
      const hasCritical = violations.some(v => v.severity === 'critical');
      const cls  = hasCritical ? 'red' : 'amber';
      const icon = hasCritical ? '🚨' : '⚠️';
      ipdBanner.innerHTML = `<div class="opd-alert ${cls}" style="margin-top:8px">
        <div class="opd-alert-icon">${icon}</div>
        <div class="opd-alert-body">
          <div class="opd-alert-title">NCISM IPD Bed Compliance — ${violations.length} issue${violations.length>1?'s':''} detected</div>
          ${violations.map(v=>`<div style="margin-top:4px"><strong>${_esc(v.dept)}:</strong> ${_esc(v.msg)}</div>`).join('')}
          <div style="margin-top:6px;font-size:11px"><a href="ncism-compliance.html" style="color:inherit;text-decoration:underline">→ Open full compliance report</a></div>
        </div>
      </div>`;
    } else {
      ipdBanner.innerHTML = `<div class="opd-alert green" style="margin-top:8px">
        <div class="opd-alert-icon">🛏️</div>
        <div class="opd-alert-body">
          <div class="opd-alert-title">NCISM IPD Beds — All departments meeting minimum bed requirements</div>
        </div>
      </div>`;
    }
  } else {
    ipdBanner.innerHTML = '';
  }

  // ── NCISM Setup Compliance Checklist ────────────────────────────────────────
  if (isCollege) {
    await _renderNcismChecklist(ugIntake || 0, tenant?.type);
  }
  _d3SmallCards();   // D3: the NCISM setup card now has the checklist's n / N

  // §21x — NABH status (always shown for hospital/college types)
  window.loadNabhStatus && window.loadNabhStatus();

  _refreshHrSidebarBadge();
};

// ── D3 Dashboard data (spec §2.6: each number from the source the spec names; null = "could not load", never 0) ──
async function _d3Dashboard({ patients, revenue, staff, beds, pending, dailyTgt }) {
  const today = istDate(new Date().toISOString());
  const monthFrom = istMonthStr() + '-01';
  const hrOn = hasModule('hr');
  const credOk = role === 'super_admin' || profile?.designation === 'medical_superintendent';   // who verifies (hr.js, Session 386e)
  const overseer = isAdmissionOverseer(profile);
  const val = r => (r && !r.error ? r : null);
  const thirty = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  // Session 409g (§943-W1 piece 4): the onboarding checks are the active Super Admin's (onboarding_checks refuses anyone else)
  const onbOk = role === 'super_admin';
  const [fig, collected, owed, onLeave, decideMap, leavePend, creds, awaiting, feesPend, onb] = await Promise.all([
    // the hospital bands + Departments today: ONE loader shared with the MS desk (js/modules/admin/d3Dashboard.js)
    loadHospitalFigures({ supabase, fetchAllRows, tenantId, today, monthFrom, monthFromUtc: istDayStartUTC(monthFrom), seenToday: patients, fallbackTarget: dailyTgt }),
    _collectedToday(),
    fetchAllRows(() => supabase.from('bills').select('id,final_amount,patient_due,amount_paid,returned_amount,created_at')
      .eq('tenant_id', tenantId).in('status', OUTSTANDING_STATUSES).gt('final_amount', 0).lt('created_at', thirty)),
    supabase.from('staff_leaves').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('status', 'approved')
      .lte('from_date', today).gte('to_date', today),
    _approvalDecideMap(null),
    hrOn ? _count('staff_leaves', [['tenant_id', tenantId], ['status', 'pending']]) : Promise.resolve(undefined),
    hrOn && credOk ? supabase.rpc('list_pending_professional_credentials') : Promise.resolve(undefined),
    overseer ? supabase.rpc('list_awaiting_deposit') : Promise.resolve(undefined),
    supabase.from('fee_structures').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).in('approval_status', ['pending', 'dept_approved']),
    onbOk ? supabase.rpc('onboarding_checks') : Promise.resolve(undefined),
  ]);
  if (onbOk) renderOnboarding(document.getElementById('d3-onboarding'), onb?.data || [], { failed: !onb || !!onb.error || !Array.isArray(onb.data) });

  // Needs my decision (counts labelled "waiting"; "only what I may decide" = the server inbox, post-demo)
  const approvals = decideMap ? [...decideMap.values()].filter(_canDecideHere).length : null;
  const tiles = [
    { key: 'signups', icon: '🙋', label: 'Staff sign-ups to approve', count: pending, go: 'hr:access', where: 'Staff & HR › Login Access' },
    { key: 'requests', icon: '⚖️', label: 'Requests waiting', count: approvals, go: 'hr:decisions', where: 'Staff & HR › Approvals' },
    hrOn && { key: 'leave', icon: '📅', label: 'Leave requests', count: leavePend, go: 'page:hr.html', where: 'HR › Leave' },
    hrOn && credOk && { key: 'credentials', icon: '🏅', label: 'Credentials to verify', count: val(creds) ? (creds.data || []).length : null, go: 'page:hr.html#credentials', where: 'HR › Credentials' },
    overseer && { key: 'deposits', icon: '🛏️', label: 'Deposits due', count: val(awaiting) ? (awaiting.data || []).filter(r => !r.waived).length : null, go: 'page:reception.html#admreq', where: 'Reception › Admissions' },
    { key: 'fees', icon: '🧾', label: 'Fees waiting for approval', count: val(feesPend) ? feesPend.count ?? 0 : null, go: 'page:fee-admin.html', where: 'Fee structure' },
  ].filter(Boolean);
  const nmd = document.getElementById('d3-nmd');
  const total = nmd ? renderNmd(nmd, tiles) : null;
  setD3Count('needs', total);
  const tileCount = k => tiles.find(x => x.key === k)?.count;
  // owner, 7 Dec 2026: every decision tile has ONE matching menu badge, under the same name as the place it opens:
  // Deposits due -> Reception ↗ (Admissions); Fees -> Fee structure; Credentials; Leave & holidays (sign-ups + requests -> Staff & HR,
  // set by _refreshHrSidebarBadge). "Deposit waivers" is the report of waivers given: no count.
  if (overseer) setD3Count('reception', tileCount('deposits'));
  setD3Count('fees', tileCount('fees'));
  setD3Count('credentials', tileCount('credentials'));
  setD3Count('leave', tileCount('leave'));

  // the two NCISM bands + Departments today (the shared loader: census beds, this month's AVERAGE vs the NCISM minimum)
  const bands = document.getElementById('d3-bands');
  if (bands) bands.replaceChildren(opdBand(fig.opd), ipdBand(fig.ipd));
  const depEl = document.getElementById('d3-depts');
  if (depEl) renderDeptTable(depEl, fig.depts || [], { failed: !fig.depts });

  // the 6 tiles (the old classes sc / sc-lbl / sc-num / sc-sub are kept on them: check-399d reads those)
  const owedList = owed.error ? null : (owed.data || []).filter(b => dueAmount(b) > 0);
  const leaveN = onLeave.error ? null : onLeave.count ?? 0;
  const tilesEl = document.getElementById('stats6');
  if (tilesEl) {
    renderKpis(tilesEl, [
      { key: 'revenue', label: 'Revenue today', value: money(revenue), sub: 'net of returns', go: 'accounts' },
      { key: 'collected', label: 'Collected today', value: money(collected), sub: 'receipts − refunds', go: 'accounts' },
      { key: 'patients', label: 'Patients seen today (NCISM)', value: patients, sub: 'the NCISM OPD count', go: 'page:ncism-compliance.html' },
      { key: 'outstanding', label: 'Outstanding (> 30 days)', value: owedList ? money(owedList.reduce((n, b) => n + dueAmount(b), 0)) : null,
        sub: owedList ? `${owedList.length} bill${owedList.length === 1 ? '' : 's'}` : '', go: 'accounts' },
      { key: 'staff', label: 'Active staff', value: staff, sub: leaveN == null ? 'on leave today: could not load' : `${leaveN} on leave today`, go: 'staff-hr' },
      { key: 'departments', label: 'Departments', value: fig.depts ? fig.depts.filter(r => r.target != null || r.beds).length : null,
        sub: fig.below == null ? '' : `${fig.below} below target today`, go: 'departments' },
    ]);
    for (const c of tilesEl.querySelectorAll('.d3-kpi')) {   // the old class names on the same elements (no second copy)
      c.classList.add('sc');
      c.querySelector('.d3-kpi-label')?.classList.add('sc-lbl');
      const v = c.querySelector('.d3-kpi-value, .d3-kpi-error'); v?.classList.add('sc-num');
      const sb = c.querySelector('.d3-kpi-sub'); sb?.classList.add('sc-sub');
      if (v?.classList.contains('d3-kpi-error')) { v.textContent = '—'; sb.textContent = 'could not load'; sb.dataset.loadFailed = '1'; }
    }
  }
  _d3SmallCards();
  void beds;   // the old "Beds Occupied" count: now in the IPD band (census beds, read by the shared loader)
}

function _d3SmallCards() {
  const el = document.getElementById('d3-small-cards');
  if (!el) return;
  const t = getCurrentTenant() || {};
  const cl = document.getElementById('ncism-setup-checklist');
  const setup = isNCISMType(t.type) ? { done: Number(cl?.dataset.pass || 0), total: Number(cl?.dataset.total || 0) } : null;
  const NABH = { entry: 'Entry level', full: 'Full accreditation', not_accredited: 'Not accredited' };
  const fmtD = iso => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const end = t.subscription_expiry || t.trial_ends_at || null;
  const days = end ? Math.ceil((new Date(end) - new Date()) / 86400000) : null;
  const status = t.subscription_status || 'trial';
  renderSmallCards(el, {
    setup,
    nabh: { level: NABH[t.nabh_level || 'not_accredited'] || t.nabh_level, expiry: t.nabh_expiry ? fmtD(t.nabh_expiry) : null },
    sub: { plan: `${(t.plan_type || 'trial').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())} · ${status.replace(/^./, c => c.toUpperCase())}`,
      line: status === 'expired' || status === 'suspended' ? `Subscription ${status}` : days == null ? 'No end date recorded'
        : days > 0 ? `Renews in ${days} day${days === 1 ? '' : 's'} (${fmtD(end)})` : `Ended on ${fmtD(end)}` },
  });
}

// ────────────────────────────────────────────────
// SECTION 1b — ACCOUNTS (Financial)
// ────────────────────────────────────────────────
window.loadAccounts = async function() {
  // Session 357 (owner addition 8): the monthly deposit-waiver report -- the Super Admin / the MS only (the server decides)
  if (isAdmissionOverseer(profile)) {
    const card = document.getElementById('deposit-waivers-card');
    if (card) {
      card.hidden = false;
      loadDepositWaivers({ supabase, container: document.getElementById('deposit-waivers-body'), countEl: document.getElementById('deposit-waivers-count') });
    }
  }
  const monthStart   = istDayStartUTC(istMonthStr() + '-01');   // IST month start (TODO §59)
  const thirtyDaysAgo = new Date(Date.now() - 30*24*60*60*1000).toISOString();

  // Session 344a (owner decision 6 Oct 2026): sales at their ORIGINAL amount on the bill's own day; returns /
  // cancellations on the day they were completed; collected = receipts - refunds of the day (the shift handover's rule)
  const today = istDate(new Date().toISOString());
  const [billsMonth, allPending, actRes] = await Promise.all([
    fetchAllRows(() => supabase.from('bills').select('id,final_amount,status,payer_type,bill_type,document_status,payment_mode,payment_method,created_at')
      .eq('tenant_id',tenantId).gte('created_at',monthStart).lte('created_at',todayEnd)),
    // 399d-P (T17): EVERY outstanding bill (the KPIs used the newest 100 only, so the oldest overdue dropped out); the list shows 100
    fetchAllRows(() => supabase.from('bills')
      .select('id,final_amount,patient_due,amount_paid,returned_amount,created_at,bill_type,payer_type,tpa_name,insurance_provider,insurance_approved_amount,insurance_claim_status,pre_auth_status,status,patients(name)')
      .eq('tenant_id',tenantId)
      // Session 295 -- reception writes 'unpaid'; a ₹0 bill owes nothing.
      .in('status',OUTSTANDING_STATUSES).gt('final_amount',0)
      .order('created_at',{ascending:false})),
    supabase.rpc('finance_activity', { p_from: istMonthStr() + '-01', p_to: today }),
  ]);
  // 399d-P (T17 / T23): a failed read never shows ₹0 or "all collected" -- the tiles show "—" and the reason
  const LOAD_FAIL = 'Could not load the bills — the figures are not shown.';
  if (billsMonth.error || allPending.error || actRes.error) {
    const acGrid = document.getElementById('accounts-stats');
    if (acGrid) acGrid.innerHTML = ['Revenue Today','This Month','Self-Pay Pending','Insurance Claims','Outstanding >30d']
      .map(l => `<div class="sc"><div class="sc-num">—</div><div class="sc-lbl">${l}</div><div class="sc-sub" data-load-failed="1">could not load</div></div>`).join('');
    const bk = document.getElementById('accounts-breakdown');
    if (bk) bk.replaceChildren(Object.assign(document.createElement('div'), { className: 'empty', textContent: LOAD_FAIL }));
    const badge = document.getElementById('pending-bills-badge'); if (badge) badge.style.display = 'none';
    const w = document.getElementById('pending-bills-body');
    if (w) w.replaceChildren(Object.assign(document.createElement('div'), { className: 'empty', textContent: LOAD_FAIL }));
    _toast(safeErrorMessage(billsMonth.error || allPending.error || actRes.error, LOAD_FAIL), true);
    return;
  }
  const monthList = billsMonth.data || [];
  const activity  = actRes.data || { returns: [], receipts: [], legacy_collected: {} };
  const pendList  = (allPending.data || []).filter(b => dueAmount(b) > 0);
  const sumDue    = arr => arr.reduce((s,b)=>s+dueAmount(b), 0);
  const sT = summarisePeriod(monthList, activity, today);
  const sM = summarisePeriod(monthList, activity);
  const selfPay   = pendList.filter(b=>b.payer_type==='self_pay');
  const insClaims = pendList.filter(b=>b.payer_type!=='self_pay');
  const overdue30 = pendList.filter(b=>new Date(b.created_at)<new Date(thirtyDaysAgo));

  // ── KPI Cards ──
  const acGrid = document.getElementById('accounts-stats');
  if(acGrid) acGrid.innerHTML=[
    {ico:'₹',  cls:'gold', num:_fmt(sT.net),           lbl:'Revenue Today',     sub:`gross ${_fmt(sT.gross)} − returns ${_fmt(sT.returns)} · collected ${_fmt(sT.collected)}`},
    {ico:'📅', cls:'g',    num:_fmt(sM.net),            lbl:'This Month',         sub:`gross ${_fmt(sM.gross)} − returns ${_fmt(sM.returns)} · collected ${_fmt(sM.collected)}`},
    {ico:'👤', cls:'b',    num:_fmt(sumDue(selfPay)),  lbl:'Self-Pay Pending',   sub:selfPay.length+' bills awaiting'},
    {ico:'🏥', cls:'p',    num:insClaims.length,        lbl:'Insurance Claims',   sub:'pending with TPA / PMJAY'},
    {ico:'⚠️', cls:'r',    num:overdue30.length,        lbl:'Outstanding >30d',   sub:_fmt(sumDue(overdue30))+' at risk'},
  ].map(c=>`<div class="sc"><div class="sc-ico ${c.cls}">${c.ico}</div><div class="sc-num">${c.num??'—'}</div><div class="sc-lbl">${c.lbl}</div><div class="sc-sub">${c.sub}</div></div>`).join('');

  // ── Revenue Breakdown table: sales by category (original amounts), then Gross / Returns / Net and Collected ──
  const bkDiv = document.getElementById('accounts-breakdown');
  if(bkDiv){
    const mk=(tag,text,style)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(style)e.style.cssText=style;return e;};
    const table=mk('table'), thead=mk('thead'), tbody=mk('tbody'), hr=mk('tr');
    ['Category','Today','This Month'].forEach(h=>hr.append(mk('th',h)));
    thead.append(hr);
    const row=(chip,chipCls,label,t,m,style)=>{
      const tr=mk('tr',null,style); const td=mk('td');
      if(chip){const c=mk('span',chip);c.className='chip '+chipCls;td.append(c,document.createTextNode(' '));}
      td.append(document.createTextNode(label)); tr.append(td,mk('td',t),mk('td',m)); tbody.append(tr);
    };
    row('OPD','b','Outpatient',_fmt(sT.cat.opd.gross),_fmt(sM.cat.opd.gross));
    row('IPD','p','Inpatient',_fmt(sT.cat.ipd.gross),_fmt(sM.cat.ipd.gross));
    row('Pharmacy','g','Dispensary',_fmt(sT.cat.pharmacy.gross),_fmt(sM.cat.pharmacy.gross));
    row('Lab','b','Investigation bills',_fmt(sT.cat.investigation.gross),_fmt(sM.cat.investigation.gross));
    row(null,null,'Other',_fmt(sT.cat.other.gross),_fmt(sM.cat.other.gross));
    row(null,null,'Gross sales',_fmt(sT.gross),_fmt(sM.gross),'border-top:2px solid var(--border);font-weight:600');
    row(null,null,'Returns / cancellations','− '+_fmt(sT.returns),'− '+_fmt(sM.returns),'color:var(--red)');
    row(null,null,'Net sales',_fmt(sT.net),_fmt(sM.net),'font-weight:600');
    row(null,null,'Collected (receipts − refunds)',_fmt(sT.collected),_fmt(sM.collected),'border-top:2px solid var(--border);font-weight:600');
    row('Self-Pay','b','net sales',_fmt(sT.payer.self_pay.net),_fmt(sM.payer.self_pay.net));
    row('Insurance / Govt','g','net sales',_fmt(sT.payer.insured.net),_fmt(sM.payer.insured.net));
    table.append(thead,tbody);
    const tw=mk('div'); tw.className='tw'; tw.append(table);
    bkDiv.replaceChildren(tw);
  }

  // ── Pending Bills badge ──
  const badge = document.getElementById('pending-bills-badge');
  if(badge){
    if(pendList.length>0){badge.textContent=pendList.length;badge.style.display='';}
    else{badge.style.display='none';}
  }

  // ── Pending Bills table ──
  const wrap = document.getElementById('pending-bills-body');
  if(!pendList.length){
    wrap.innerHTML=`<div class="empty"><div class="empty-ico">✅</div><div class="empty-ttl">No pending bills — all collected</div></div>`;
    return;
  }

  const _payerChip = b => {
    if(b.payer_type==='self_pay')  return `<span class="chip b">Self-Pay</span>`;
    if(b.payer_type==='pmjay')     return `<span class="chip g">PMJAY</span>`;
    if(b.payer_type==='cghs')      return `<span class="chip g">CGHS</span>`;
    if(b.payer_type==='echs')      return `<span class="chip g">ECHS</span>`;
    if(b.payer_type==='esi')       return `<span class="chip g">ESIC</span>`;
    if(b.payer_type==='corporate') return `<span class="chip p">${_esc(b.tpa_name||'Corporate')}</span>`;
    return `<span class="chip p">${_esc(b.tpa_name||b.insurance_provider||'Insurance')}</span>`;
  };

  const _claimBadge = b => {
    if(b.payer_type==='self_pay') return '—';
    return ({
      pre_auth_pending:  `<span class="chip r">Pre-Auth ⏳</span>`,
      pre_auth_approved: `<span class="chip g">Auth ✅</span>`,
      submitted:         `<span class="chip b">Submitted</span>`,
      settled:           `<span class="chip g">Settled</span>`,
      partial_settled:   `<span class="chip gold">Partial</span>`,
      rejected:          `<span class="chip r">Rejected ✗</span>`,
    })[b.insurance_claim_status] || '—';
  };

  const _days = iso => {
    const d = Math.floor((Date.now()-new Date(iso))/86400000);
    return d===0?'Today':d+'d';
  };
  const _daysStyle = iso => {
    const d = Math.floor((Date.now()-new Date(iso))/86400000);
    return d>30?'color:var(--red);font-weight:600':d>7?'color:var(--gold)':'';
  };

  // 399d-P (T17): the KPIs above use every outstanding bill; the list shows the newest 100 and says so
  const LIST_MAX = 100;
  const shown = pendList.slice(0, LIST_MAX);
  const moreNote = pendList.length > LIST_MAX
    ? `<div style="font-size:12px;color:var(--text-muted);padding:8px 14px" data-list-note="1">Showing ${LIST_MAX} of ${pendList.length} outstanding bills (the newest first) — open Finance for all.</div>` : '';
  wrap.innerHTML=moreNote+`<div class="tw" style="overflow-x:auto"><table>
    <thead><tr>
      <th>Patient</th><th>Type</th><th>Payer</th>
      <th style="text-align:right">Bill ₹</th>
      <th style="text-align:right">Approved ₹</th>
      <th style="text-align:right">Patient Due</th>
      <th>Days</th><th>Claim Status</th>
    </tr></thead>
    <tbody>${shown.map(b=>`<tr>
      <td><strong>${_esc(b.patients?.name||'—')}</strong></td>
      <td><span class="chip ${billCategory(b.bill_type)==='ipd'?'p':'b'}">${BILL_CATEGORY_LABEL[billCategory(b.bill_type)]}</span></td>
      <td>${_payerChip(b)}</td>
      <td style="text-align:right">${_fmt(b.final_amount)}</td>
      <td style="text-align:right">${b.payer_type!=='self_pay'&&b.insurance_approved_amount?_fmt(b.insurance_approved_amount):'—'}</td>
      <td style="text-align:right;font-weight:600;color:var(--red)">${_fmt(b.patient_due??b.final_amount)}</td>
      <td style="${_daysStyle(b.created_at)}">${_days(b.created_at)}</td>
      <td>${_claimBadge(b)}</td>
    </tr>`).join('')}</tbody>
  </table></div>`;
};

// ────────────────────────────────────────────────
// SECTION HR — APPROVALS (Phase 4, Session 122)
// Medical Director/Principal/Medical Superintendent-initiated structural
// changes (staff delete, department/OPD create/deactivate) are blocked at
// the database level (a trigger on departments/opds, and a caller-designation
// check inside reject-staff) and land here instead. Real "who can decide"
// enforcement lives entirely in the decide_approval() RPC -- this panel's own
// role check below is only a display hint (hide buttons that would fail).
// ────────────────────────────────────────────────
const APPROVAL_ACTION_LABELS = {
  staff_delete:            'Delete staff account',
  department_create:       'Create department',
  department_deactivate:   'Deactivate department',
  opd_create:               'Create OPD',
  opd_deactivate:            'Deactivate OPD',
  // Session 128: Deputy MS's proposed intern rotation roster -- decidable by
  // the Medical Superintendent (or super_admin), per decide_approval()'s new
  // requester-designation branch.
  intern_roster:           'Intern rotation roster',
  // Session 138 (Nursing Duty Roster Phase 2): Nursing Head's proposed
  // roster-cycle length -- decidable by the Medical Superintendent/Deputy MS
  // (or super_admin).
  nursing_roster_cycle:    'Nursing duty-roster cycle length',
  // Session 216: real gap found live -- request_nursing_shift_pattern() has existed since
  // Session 166 and inserts into pending_approvals correctly, but had no label/summary
  // registration here (would render as a blank "—") and decide_approval() had no branch to
  // actually apply it on approval (fixed same session, see sql/session216_*). Zero real
  // requests of this type existed in the database before this fix -- nobody had hit it yet.
  nursing_shift_pattern:   'Nursing 24x7 shift pattern',
  // Session 215: PK In-charge's proposed roster-cycle length -- same
  // decider tier as nursing_roster_cycle above (decide_approval() groups
  // 'pk_incharge' into the same requester-designation branch).
  pk_roster_cycle:         'Panchakarma therapist duty-roster cycle length',
  // Session 216: same maker-checker parity extended to PK's Shift Times.
  pk_shift_times:          'Panchakarma therapist shift start times',
  // Session 292: a tenant's own new Panchakarma treatment protocol (pk-protocol-admin.html)
  // -- reuses this exact generic approval list, no separate inbox.
  pk_custom_protocol:      'New Panchakarma treatment protocol',
  // Session 344a/b: a pharmacy return waiting for a second person -- listed here, decided only on the pharmacy returns
  // screens (Finance → Pharmacy returns, Dispensary → 🧾 Bills); decide_approval() refuses these rows.
  pharmacy_return:         'Pharmacy return',
  // Session 345b: a medicine HSN / tax-profile change (one or many medicines) -- decided in the table above the list
  item_tax_change:         'Medicine tax change',
  // Session 345c2a: decided in the "Tax settings" table above the list
  ip_medicine_tax:         'IP-medicines tax choice',
  tax_defaults_change:     'Default tax profiles',
  // Session 345e: decided in the same "Tax settings" table
  room_tax_change:         'Room tax profiles (IPD)',
  // Session 345g: a credit note waiting for the second person -- decided in the same "Tax settings" table
  credit_note:             'Credit note',
  gst_scheme_change:       'Registration type (regular / composition)',   // Session 345f
  composition_tax_base:    'Composition tax base',
  // 399d-P (T16 / T61): requests listed here but decided on their own screens (decide_approval refuses them)
  treatment_refund:        'Treatment refund',
  ipd_charge_add:          'Add an IPD charge (after the lock)',
  ipd_charge_cancel:       'Cancel an IPD charge (after the lock)',
  procedure_add:           'Add a procedure to the fee list',
};

// 399d-P (T16, Super Admin inventory 6 Dec 2026): these requests are decided ONLY on their own screens -- decide_approval()
// refuses all four (sql/session396t1b2: the same targets as its refusal messages), so this list never offers Approve / Reject
// for them and never counts them in the ⚖️ Approvals badges. The server decides; this is the pointer only.
const DECIDED_ELSEWHERE = {
  treatment_refund:  'Decide it in Finance → Treatment refunds',
  ipd_charge_add:    'Decide it in IPD → the admission (💰 Generate Bill)',
  ipd_charge_cancel: 'Decide it in IPD → the admission (💰 Generate Bill)',
  procedure_add:     'Decide it in Fee Structure → Procedures → Requests to add (Fee committee)',
};
const _decidedElsewhere = actionType => Object.prototype.hasOwnProperty.call(DECIDED_ELSEWHERE, actionType);

const NURSING_CYCLE_LABELS = { weekly: 'Weekly (7 days)', fortnightly: 'Fortnightly (14 days)', monthly: 'Monthly (30 days)' };
const PK_CYCLE_LABELS = { weekly: 'Weekly (7 days)', fortnightly: 'Fortnightly (14 days)', monthly: 'Monthly (4-week month)' };
const SHIFT_PATTERN_LABELS = { equal_8x3: 'Equal Thirds (8+8+8)', six_six_twelve: 'Day-Weighted (6+6+12)' };

function _approvalSummary(row){
  const p = row.payload || {};
  switch(row.action_type){
    case 'staff_delete':          return _esc(p.staff_name || 'Unknown staff member');
    case 'department_create':     return _esc(p.name || '—') + (p.ncism_code ? ' ('+_esc(p.ncism_code)+')' : '');
    case 'department_deactivate': return _esc(p.department_name || p.department_id || '—');
    case 'opd_create':            return _esc(p.name || '—');
    case 'opd_deactivate':        return _esc(p.opd_name || p.opd_id || '—');
    case 'intern_roster': {
      const n = Array.isArray(p.postings) ? new Set(p.postings.map(x => x.profile_id)).size : 0;
      return `${n} intern(s), starting ${_esc(p.rotation_start || '—')}`;
    }
    case 'nursing_roster_cycle': return `Change to ${_esc(NURSING_CYCLE_LABELS[p.cycle] || p.cycle || '—')}`;
    case 'nursing_shift_pattern': return `Change to ${_esc(SHIFT_PATTERN_LABELS[p.pattern] || p.pattern || '—')}`;
    case 'pk_roster_cycle':      return `Change to ${_esc(PK_CYCLE_LABELS[p.cycle] || p.cycle || '—')}`;
    case 'pk_shift_times':       return `Shift 1: ${_esc(p.shift1_start || '—')} · Shift 2: ${_esc(p.shift2_start || '—')}`;
    case 'pk_custom_protocol':   return _esc(p.display_name || '—');
    // Session 345l (TODO §186): a GST bill is never cancelled -- its return (whole or part) issues a credit note; a legacy return that
    // is not a cancellation may still be the whole bill (the payload has no lines), so it is just "Return". _docType: read from bills below.
    case 'pharmacy_return':      return `${p.kind === 'cancel' ? 'Full cancellation' : (p._docType === 'TAX_INVOICE' || p._docType === 'BILL_OF_SUPPLY') ? 'Return with a credit note' : 'Return'} of bill ${_esc(p.document_number || '—')}`
                                   + (p.estimate != null ? ` (about ₹${_esc(Number(p.estimate).toFixed(2))})` : '');
    case 'item_tax_change': {
      const ls = Array.isArray(p.lines) ? p.lines : [];
      return `${ls.length} medicine(s)` + (ls.length ? ': ' + ls.slice(0, 3).map(l => _esc(l.name || '—')).join(', ') + (ls.length > 3 ? ' …' : '') : '');
    }
    case 'ip_medicine_tax':      return (p.treatment === 'EXEMPT' ? `EXEMPT — ${_esc(p.exempt_profile_name || '—')}`
                                   : `CHARGEABLE${p.fallback_profile_name ? ' — fallback ' + _esc(p.fallback_profile_name) : ''}`) + ` from ${_esc(p.effective_from || '—')}`;
    case 'tax_defaults_change': {
      const o = p.old_names || {}, n = p.new_names || {};
      const ch = [['OP goods', 'goods_op'], ['treatment', 'treatment'], ['wellness', 'wellness']].filter(([, k]) => (o[k] || null) !== (n[k] || null));
      return ch.length ? ch.map(([l, k]) => `${l}: ${_esc(o[k] || 'not set')} → ${_esc(n[k] || 'not set')}`).join(' · ') : '—';
    }
    case 'credit_note':          return `against ${_esc(p.original_document_number || '—')} — ₹${_esc(Number(p.total || 0).toFixed(2))} refund by ${_esc(String(p.refund_mode || '—').toUpperCase())}`;
    case 'room_tax_change':      return `taxable rooms ${_esc(p.taxable_profile_name || '—')} · exempt rooms ${_esc(p.exempt_profile_name || '—')}`
                                   + (p.wellness_profile_name ? ` · wellness ${_esc(p.wellness_profile_name)}` : '') + ` from ${_esc(p.effective_from || '—')}`;
    // Session 345f: the registration type (regular / composition) and the composition tax base
    case 'gst_scheme_change':    return `${_esc(p.old?.scheme || 'not recorded')} → ${_esc(p.scheme || '—')} from ${_esc(p.effective_from || '—')}`
                                   + (p.reference ? ` (reference ${_esc(p.reference)})` : '');
    case 'composition_tax_base': return `composition tax base: ${_esc(String(p.old || 'unconfirmed').replace(/_/g, ' '))} → ${_esc(String(p.base || '—').replace(/_/g, ' '))} from ${_esc(p.effective_from || '—')}`;
    // 399d-P (T61): the payloads of request_treatment_refund / request_ipd_charge_add / _cancel / request_procedure_name
    case 'treatment_refund':     return `₹${_esc(Number(p.amount || 0).toFixed(2))} to the patient`;
    case 'ipd_charge_add':       return `${_esc(p.description || '—')} — ${_esc(String(p.quantity ?? 1))} × ₹${_esc(Number(p.unit_price || 0).toFixed(2))}`;
    case 'ipd_charge_cancel':    return `${_esc(p.description || '—')} — ₹${_esc(Number(p.amount || 0).toFixed(2))}`;
    case 'procedure_add':        return `${_esc(p.name || '—')}${p.group ? ' (' + _esc(p.group) + ')' : ''}`;
    default: return '—';
  }
}

// Session 344b (TODO §144): who may Approve / Reject is the SERVER's answer, never a copy of the rules kept here.
// approval_decide_check() (sql/session344b) applies exactly decide_approval()'s rules (session 343: active deciders only,
// no self-approval except the organisation's ONLY active super_admin, the requester-designation tiers, NULL = refused) --
// and, for a pharmacy_return row, decide_pharmacy_return()'s (those rows are decided on the pharmacy returns screens, so
// here they never get buttons and never count in the badge). If the answer cannot be had, nobody gets buttons (fail closed).
async function _approvalDecideMap(ids){
  const { data, error } = await supabase.rpc('approval_decide_check', { p_ids: ids === undefined ? null : ids });
  if (error || !Array.isArray(data)) return null;
  return new Map(data.map(c => [c.id, c]));
}
// 399d-P (T16): approval_decide_check answers can_decide for the four types decide_approval refuses -- never here
function _canDecideHere(c){ return !!(c && c.can_decide && c.decided_on === 'approvals' && !_decidedElsewhere(c.action_type)); }

// Badge-only count: the pending requests THIS viewer may decide on this screen (the server's answer).
async function _computePendingApprovalsCount(){
  const m = await _approvalDecideMap(null);
  if (!m) return 0;
  return [...m.values()].filter(_canDecideHere).length;   // 399d-P (T16): _canDecideHere leaves out the types decided elsewhere
}

// Session 219 — real gap found live: a genuine pending_approvals request (e.g. pk_shift_times)
// had NO visible indicator anywhere outside the HR sub-nav's own "⚖️ Approvals" tab badge --
// an admin had to already be inside Human Resources, on that exact sub-tab, to ever notice one
// existed. The icon-rail sidebar's "Human Resources" item already had a real badge slot
// (badge-pending) but it was wired only to pending STAFF LOGIN approvals (profiles.status=
// 'pending_approval'), a different thing entirely. This combines both into that one sidebar
// badge, so "N things need your attention under HR" is visible from anywhere in admin.html, not
// just after already navigating in. The dashboard's own "Pending Approvals — staff awaiting"
// stat card is left with its original, narrower meaning (staff logins only) -- this only changes
// the sidebar nav badge.
async function _refreshHrSidebarBadge(){
  const [pendingLogins, approvalsCount] = await Promise.all([
    _count('profiles',[['tenant_id',tenantId],['status','pending_approval']]),
    _computePendingApprovalsCount(),
  ]);
  _setBadge('badge-pending', pendingLogins + approvalsCount);
  setD3Count('staff-hr', pendingLogins == null ? null : pendingLogins + approvalsCount);   // D3 menu: Staff & HR [n]
}

// Session 345b follow-up: the last item-tax decision's message, shown again after the list reloads
let _itDecided = null;
let _taDecided = null;   // Session 345c2a: the same for the tax settings requests
window.loadPendingDecisions = async function(){
  const wrap = document.getElementById('pending-decisions-body');
  const { data, error } = await supabase.from('pending_approvals')
    .select('id,action_type,payload,reason,status,requested_at,decided_at,decision_notes,requester:profiles!requested_by(full_name,designation,role)')
    .eq('tenant_id', tenantId).order('requested_at', { ascending: false }).limit(50);

  if (error) { wrap.innerHTML = '<div class="empty"><div class="empty-ttl">'+_esc(safeErrorMessage(error,'Could not load requests.'))+'</div></div>'; return; }

  // Session 345l (TODO §186): the document type of each pharmacy return's bill (GST or legacy) -- wording only; no answer = "Return"
  const prBillIds = [...new Set((data||[]).filter(r=>r.action_type==='pharmacy_return' && r.payload?.bill_id).map(r=>r.payload.bill_id))];
  if (prBillIds.length) {
    const { data: prBills } = await supabase.from('bills').select('id,document_type').eq('tenant_id', tenantId).in('id', prBillIds);
    const dt = new Map((prBills||[]).map(b=>[b.id, b.document_type]));
    for (const r of data) if (r.action_type==='pharmacy_return' && r.payload) r.payload._docType = dt.get(r.payload.bill_id) || null;
  }

  // Badge = requests actually actionable by THIS viewer (the server's answer, TODO §144), not the raw pending count.
  const pendingIds = (data||[]).filter(r=>r.status==='pending').map(r=>r.id);
  const decide = pendingIds.length ? await _approvalDecideMap(pendingIds) : new Map();
  const typeOf = new Map((data||[]).map(r => [r.id, r.action_type]));
  _setBadge('hr-tab-decisions-badge', decide ? [...decide.values()].filter(c => _canDecideHere(c) && !_decidedElsewhere(typeOf.get(c.id))).length : 0);

  if (!data || !data.length) { wrap.innerHTML = '<div class="empty"><div class="empty-ico">✅</div><div class="empty-ttl">No approval requests yet</div></div>'; return; }

  const iAmSuperAdmin = role === 'super_admin';   // Finish Deletion of an approved staff_delete (was read from another function's scope)
  const DECIDE_NOTE = {
    own_request: 'Your own request — another authorised person decides it',
    inactive: 'Your account is not active',
    not_authorised: 'Decided by a higher authority',
  };
  wrap.innerHTML = data.map(row => {
    const requesterDesig = row.requester?.designation;
    const chk = decide ? decide.get(row.id) : null;
    const elsewhere = _decidedElsewhere(row.action_type);   // 399d-P (T16): the row's own type too, whatever the server's answer says
    const iCanDecide = _canDecideHere(chk) && !elsewhere;
    // a pending row with no button says why (the server's reason); a pharmacy return points to where it is decided
    // Session 345b: an item-tax change is decided in its own table above (old -> new per medicine, reason required to reject)
    const itemTax = row.action_type === 'item_tax_change' || TAX_APPROVAL_TYPES.includes(row.action_type);   // Session 345c2a: + the 2 tax settings types
    const whyNot = row.status !== 'pending' ? '' : elsewhere ? DECIDED_ELSEWHERE[row.action_type]
      : (itemTax && iCanDecide)
      ? (row.action_type === 'item_tax_change' ? 'Decide it in “Medicine tax changes” above (old → new table)' : 'Decide it in “Tax settings waiting for approval” above (old → new table)')
      : iCanDecide ? ''
      : row.action_type === 'pharmacy_return'
        ? (chk?.can_decide ? 'Decide it in Finance → ↩ Pharmacy returns' : (DECIDE_NOTE[chk?.reason] || 'Decided on the pharmacy returns screen'))
        : (DECIDE_NOTE[chk?.reason] || '—');
    const statusChip = row.status === 'pending' ? '<span class="chip r">Pending</span>'
      : row.status === 'approved' ? '<span class="chip g">Approved'+(row.action_type==='staff_delete'?' — awaiting deletion':'')+'</span>'
      : row.status === 'executed' ? '<span class="chip g">Executed</span>'
      : '<span class="chip grey">Rejected</span>';
    const actionsHtml = (row.status==='pending' && iCanDecide && !itemTax)
      ? `<button class="btn-outline" style="font-size:11px;padding:4px 10px" data-onclick="decidePendingApproval" data-onclick-a0="${_esc(row.id)}" data-onclick-a1="@true" data-onclick-a2="${_esc(row.action_type)}">✅ Approve</button>
         <button class="btn-outline" style="font-size:11px;padding:4px 10px;color:#c0392b;border-color:#e0b0b0" data-onclick="decidePendingApproval" data-onclick-a0="${_esc(row.id)}" data-onclick-a1="@false" data-onclick-a2="${_esc(row.action_type)}">✕ Reject</button>`
      : (row.status==='approved' && row.action_type==='staff_delete' && iAmSuperAdmin)
      ? `<button class="btn-outline" style="font-size:11px;padding:4px 10px;color:#c0392b;border-color:#e0b0b0" data-onclick="finishStaffDeletion" data-onclick-a0="${_esc(row.id)}" data-onclick-a1="${_esc(row.payload?.staff_id||'')}">🗑 Finish Deletion</button>`
      : whyNot ? `<span style="font-size:11.5px;color:var(--text-muted)" data-decide-note="1">${_esc(whyNot)}</span>` : '—';
    return `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid #f0f4f2;flex-wrap:wrap">
      <div>
        <div style="font-size:13px;font-weight:600">${_esc(APPROVAL_ACTION_LABELS[row.action_type]||row.action_type)}: ${_approvalSummary(row)}</div>
        <div style="font-size:11.5px;color:var(--text-muted)">Requested by ${_esc(row.requester?.full_name||'—')} (${_esc(DESIG_MAP[requesterDesig]?.l||requesterDesig||(row.requester?.role ? _roleLabel(row.requester.role) : '—'))}) · ${_relDate(row.requested_at)}${row.reason?' · "'+_esc(row.reason)+'"':''}</div>
        ${row.decision_notes ? `<div style="font-size:11.5px;color:var(--text-muted)">Decision note: ${_esc(row.decision_notes)}</div>` : ''}
      </div>
      <div style="display:flex;align-items:center;gap:8px">${statusChip}${actionsHtml}</div>
    </div>`;
  }).join('');
  // Session 345b: the medicine tax change requests, with their old -> new tables (shown only when one is pending)
  const _itRoot = document.getElementById('itemtax-hr-root');
  if (_itRoot) {
    if ((data || []).some(r => r.status === 'pending' && r.action_type === 'item_tax_change')) mountItemTaxApprovals(_itRoot, { supabase, onDecided: (ok, text) => { _itDecided = { ok, text }; window.loadPendingDecisions(); } });
    else _itRoot.replaceChildren();
    // the reload after a decision re-mounts (or clears) this list -- keep the result of that decision on screen
    if (_itDecided) {
      _itRoot.prepend(Object.assign(document.createElement('div'), { className: _itDecided.ok ? 'rp-ok' : 'rp-muted', textContent: _itDecided.text }));
      _itRoot.firstChild.setAttribute('role', 'status'); _itRoot.firstChild.setAttribute('data-decided-notice', '');
      _itDecided = null;
    }
  }
  // Session 345c2a: the IP-medicines choice / default profile requests, the same way (keep the decision's message after the reload)
  const _taRoot = document.getElementById('taxappr-hr-root');
  if (_taRoot) {
    if ((data || []).some(r => r.status === 'pending' && TAX_APPROVAL_TYPES.includes(r.action_type))) mountTaxApprovals(_taRoot, { supabase, onDecided: (ok, text) => { _taDecided = { ok, text }; window.loadPendingDecisions(); } });
    else _taRoot.replaceChildren();
    if (_taDecided) {
      _taRoot.prepend(Object.assign(document.createElement('div'), { className: _taDecided.ok ? 'rp-ok' : 'rp-muted', textContent: _taDecided.text }));
      _taRoot.firstChild.setAttribute('role', 'status'); _taRoot.firstChild.setAttribute('data-decided-notice', '');
      _taDecided = null;
    }
  }
  if (!decide) {   // fail closed: no server answer -> no buttons, and say why (DOM node, not markup)
    const note = document.createElement('div');
    note.className = 'empty'; note.style.padding = '10px';
    const t = document.createElement('div');
    t.className = 'empty-ttl'; t.style.fontSize = '13px';
    t.textContent = 'Could not check which requests you may decide — reload the page to try again.';
    note.appendChild(t);
    wrap.prepend(note);
  }
};

window.decidePendingApproval = async function(requestId, approve, actionType){
  const notes = approve ? null : (prompt('Reason for rejecting (optional):') || null);
  const { error } = await supabase.rpc('decide_approval', { p_request_id: requestId, p_approve: approve, p_notes: notes });
  if (error) { _toast(safeErrorMessage(error, 'Could not decide this request.'), true); return; }

  if (approve && actionType === 'staff_delete') {
    // Two-step for staff deletion (see migration comment) -- immediately follow
    // through so it reads as one action from the approver's side.
    const { data:row } = await supabase.from('pending_approvals').select('payload').eq('id', requestId).single();
    await _finishStaffDeletionInternal(requestId, row?.payload?.staff_id);
  } else {
    _toast(approve ? 'Approved.' : 'Rejected.');
  }
  window.loadPendingDecisions();
};

window.finishStaffDeletion = async function(requestId, staffId){
  await _finishStaffDeletionInternal(requestId, staffId);
  window.loadPendingDecisions();
};

async function _finishStaffDeletionInternal(requestId, staffId){
  if (!staffId) { _toast('Approved, but the staff record is missing — nothing to delete.', true); return; }
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) { _toast('Session expired — please log in again.', true); return; }
  try {
    const res = await fetch('https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/reject-staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
      body: JSON.stringify({ targetUserId: staffId, approvalRequestId: requestId }),
    });
    const result = await res.json();
    if (!res.ok) { _toast(result.error || 'Approved, but deletion failed.', true); return; }
    _toast('Approved and deleted.');
  } catch (err) {
    _toast(safeErrorMessage(err, 'Approved, but deletion failed.'), true);
  }
}

// Shared show/hide-with-count badge updater — used for the sidebar's pending badge,
// the Login Access tab's own badge, and the HR sub-nav's "Login Access" tab badge
// (Session 134), so all three never disagree with each other.
function _setBadge(id, count){
  const el = document.getElementById(id);
  if(!el) return;
  if(count>0){ el.textContent=count; el.style.display=''; } else { el.style.display='none'; }
}

// ────────────────────────────────────────────────
// SECTION HR — LOGIN ACCESS (Staff Account Management)
// ────────────────────────────────────────────────
window.loadStaffAccess = async function() {
  // Session 154: "Total Accounts" deliberately stays unfiltered (a genuine "every account this
  // org has ever had, in any state" inventory, unlike the NCISM headcount banner's "Total Staff
  // in Organisation" which was fixed to mean "currently employed") -- terminated staff are no
  // longer folded silently into it though; they get their own explicit stat instead, matching
  // how Suspended already gets its own bucket rather than being hidden inside Active/Total.
  const [total, active, pending, suspended, terminated] = await Promise.all([
    _count('profiles',[['tenant_id',tenantId]]),
    _count('profiles',[['tenant_id',tenantId],['is_active',true]]),
    _count('profiles',[['tenant_id',tenantId],['status','pending_approval']]),
    _count('profiles',[['tenant_id',tenantId],['status','suspended']]),
    _count('profiles',[['tenant_id',tenantId],['status','inactive']]),
  ]);

  // HR sub-nav "Login Access" tab badge (staff logins only) + the combined sidebar badge
  // (Session 219 -- staff logins + pending_approvals decisions together).
  _setBadge('hr-tab-access-badge', pending);
  _refreshHrSidebarBadge();

  // Summary cards
  const acGrid=document.getElementById('access-stats');
  if(acGrid){
    acGrid.style.gridTemplateColumns='repeat(5,1fr)';
    acGrid.innerHTML=[
      {ico:'👥',cls:'b',   num:total,     lbl:'Total Accounts',   sub:'all-time, every state'},
      {ico:'✅',cls:'g',   num:active,    lbl:'Active',            sub:'can log in'},
      {ico:'⏳',cls:'r',   num:pending,   lbl:'Pending Approval',  sub:'awaiting review'},
      {ico:'🚫',cls:'p',   num:suspended, lbl:'Suspended',         sub:'access revoked'},
      {ico:'⛔',cls:'p',   num:terminated,lbl:'Relieved / inactive', sub:'see Relieved Staff tab'},
    ].map(c=>`<div class="sc"><div class="sc-ico ${c.cls}">${c.ico}</div><div class="sc-num">${c.num??'—'}</div><div class="sc-lbl">${c.lbl}</div><div class="sc-sub">${c.sub}</div></div>`).join('');
  }

  // Pending approvals table
  const approvals = await getPendingApprovals();
  const wrap  = document.getElementById('approvals-body');
  _setBadge('approval-badge', approvals.length);

  if(!approvals.length){
    wrap.innerHTML=`<div class="empty"><div class="empty-ico">✅</div><div class="empty-ttl">All clear — no pending approvals</div></div>`;
    return;
  }
  // Session 349 (TODO §213): show EVERYTHING the request carries -- position, department, a second role, monitoring access, a department
  // scope, and whether it came from an invite; a request for Super Admin / Dept Admin / a second role / monitoring is approved only by
  // the Super Admin (the server refuses anyone else)
  const ids = approvals.map(r => r.id);
  const deptIds = [...new Set(approvals.flatMap(r => [r.department_id, r.scope_department_id]).filter(Boolean))];
  const [{ data: deptRows }, { data: invRows }] = await Promise.all([
    deptIds.length ? supabase.from('departments').select('id,name').eq('tenant_id', tenantId).in('id', deptIds) : Promise.resolve({ data: [] }),
    supabase.from('position_invites').select('joined_profile_id,candidate_name,phone,email,batch_id').eq('tenant_id', tenantId).in('joined_profile_id', ids),
  ]);
  const deptName = id => (deptRows || []).find(d => d.id === id)?.name || 'a department';
  const viaInvite = new Set((invRows || []).map(i => i.joined_profile_id));
  // Session 366 (Q6): what the person typed at signup side by side with the invite -- a difference is highlighted
  const invOf = id => (invRows || []).find(i => i.joined_profile_id === id);
  const emails = (await loadLoginEmails(supabase)).map;
  // Session 383 (D1-D5, §367): the SERVER says which waiting accounts are clean invite matches (staff_join_review); only those can be
  // ticked and approved together; every other row shows why and is approved one by one (a ⚠️ difference asks first, D4)
  const { data: review, error: reviewErr } = await supabase.rpc('staff_join_review', { p_ids: ids });
  const rev = new Map((review || []).map(x => [x.id, x]));
  const cleanOf = r => !!rev.get(r.id)?.clean;
  const reasonsOf = r => rev.get(r.id)?.reasons || [];
  const norm = v => String(v || '').trim().toLowerCase();
  const normName = v => norm(v).replace(/\s+/g, ' ').replace(/^dr(\.\s*|\s+)/, '');   // the server's rule (D1): case, extra spaces, a leading "Dr."
  const normPh = v => String(v || '').replace(/\D/g, '').slice(-10);
  // Session 383 (owner, rehearsal 9 Nov): red ⚠️ ONLY for a difference that makes the row approve-one-by-one -- the SERVER decides
  // (staff_join_review's reasons; it compares the real login email, which this viewer may not be allowed to read: staff_login_emails is
  // empty for an unscoped Dept Admin). A difference the D1 rule accepts is grey information. If the server check failed, the page's own
  // comparison is shown as before.
  const FIELD_REASON = { Name: 'Name differs from the invite', Phone: 'Phone differs from the invite', 'Login email': 'Login email differs from the invite' };
  const ACCEPTED = { Name: 'accepted (capital letters, extra spaces and “Dr.” ignored)', Phone: 'accepted (the same last 10 digits)', 'Login email': 'accepted (capital letters ignored)' };
  const grey = t => `<div style="font-size:11.5px;margin-top:3px;color:var(--text-mid)">${t}</div>`;
  const red = t => `<div style="font-size:11.5px;margin-top:3px;color:#8b1a1a;font-weight:700">⚠️ ${t}</div>`;
  const cmp = (r, label, signed, invited, same) => {
    if (!invited) return '';
    const known = !reviewErr && rev.has(r.id);
    const diff = known ? reasonsOf(r).includes(FIELD_REASON[label]) : (signed ? !same(signed, invited) : false);
    if (diff) return red(`${label}: ${signed ? 'signed up ' + _esc(signed) : 'signed up with a different one'} · invite ${_esc(invited)}`);
    if (!signed) return grey(known ? `${label}: the same as the invite (${_esc(invited)})` : `${label}: invite ${_esc(invited)} (the login email is not shown to you)`);
    if (String(signed).trim() === String(invited).trim()) return grey(`${label}: the same as the invite (${_esc(invited)})`);
    return grey(`${label}: signed up ${_esc(signed)} · invite ${_esc(invited)} — ${ACCEPTED[label]}`);
  };
  const inviteCompare = r => {
    const inv = invOf(r.id);
    if (!inv) return '';
    return cmp(r, 'Name', r.full_name, inv.candidate_name, (a, b) => normName(a) === normName(b))
      + cmp(r, 'Phone', r.phone, inv.phone, (a, b) => normPh(a) === normPh(b))
      + cmp(r, 'Login email', emails.get(r.id)?.email, inv.email, (a, b) => norm(a) === norm(b));
  };
  const viewerIsSuper = profile?.role === 'super_admin';
  // Session 350 (TODO §214 + owner addition A): also a powerful position (the server's single list) or a department scope
  const isElevated = r => ['super_admin', 'dept_admin'].includes(r.role) || !!r.secondary_role || !!r.has_monitoring_access
    || isPowerfulPosition(r.role, r.designation) || !!r.scope_department_id;
  const requested = r => [
    r.designation ? `Position: ${_esc(DESIG_MAP[r.designation]?.l || r.designation)}` : '',
    r.department_id ? `Department: ${_esc(deptName(r.department_id))}` : '',
    r.secondary_role ? `<strong>Second role: ${_esc(_roleLabel(r.secondary_role))}</strong>` : '',
    r.has_monitoring_access ? '<strong>Monitoring access</strong>' : '',
    r.scope_department_id ? `<strong>Department admin of: ${_esc(deptName(r.scope_department_id))}</strong>` : '',
    viaInvite.has(r.id) ? 'From an invite link' + (invOf(r.id)?.batch_id ? ' (bulk invite)' : '') : 'Self sign-up (no invite)',
  ].filter(Boolean).map(t => `<div style="font-size:11.5px;color:var(--text-mid);margin-top:3px">${t}</div>`).join('') + inviteCompare(r);
  const diffOf = r => reasonsOf(r).filter(t => /differs|changed|no name/i.test(t));   // a real difference ("approve anyway?")
  const phoneOnlyOf = r => reasonsOf(r).some(t => /no email \(phone only\)/i.test(t));   // owner, rehearsal 9 Nov: its own wording
  const cleanIds = viewerIsSuper ? approvals.filter(cleanOf).map(r => r.id) : [];
  const reviewLine = r => {
    if (reviewErr) return '';
    if (cleanOf(r)) return '<div style="font-size:11.5px;color:var(--green-deep);margin-top:3px">✅ Clean invite match' + (viewerIsSuper ? ' — can be approved with "Approve selected"' : '') + '</div>';
    const rs = reasonsOf(r);
    return rs.length ? `<div style="font-size:11.5px;color:#8b1a1a;margin-top:3px">Approve one by one: ${rs.map(_esc).join(' · ')}</div>` : '';
  };
  const nameOf = id => approvals.find(r => r.id === id)?.full_name || '—';
  wrap.innerHTML=(reviewErr ? `<div role="alert" style="font-size:12.5px;color:#8b1a1a;margin-bottom:10px">Could not check the invite matches (${_esc(safeErrorMessage(reviewErr, 'server error'))}) — approve one by one.</div>` : '')
    + (cleanIds.length ? `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
      <button class="btn-primary" id="btn-approve-selected" type="button" style="min-height:44px">✅ Approve selected (<span id="appr-sel-n">${cleanIds.length}</span>)</button>
      <span style="font-size:12px;color:var(--text-muted)">Only clean invite matches can be ticked. The server checks each one again.</span></div>` : '')
    + `<div id="appr-confirm" role="region" aria-live="polite" hidden style="background:var(--cream);border:1.5px solid var(--gold);border-radius:10px;padding:12px 14px;margin-bottom:12px"></div>`
    + `<div class="tw"><table>
    <thead><tr>${viewerIsSuper ? '<th style="width:56px">Select</th>' : ''}<th>Name</th><th>Requested</th><th>Phone</th><th>Applied</th><th>Actions</th></tr></thead>
    <tbody>${approvals.map(r=>`<tr id="arow-${r.id}"${isElevated(r)?' style="background:#fff0f0"':''}>
      ${viewerIsSuper ? `<td>${cleanOf(r) ? `<input type="checkbox" class="appr-sel" data-id="${r.id}" checked aria-label="Select ${_esc(r.full_name||'')}" style="width:22px;height:22px">` : ''}</td>` : ''}
      <td><strong>${_esc(r.full_name||'—')}</strong></td>
      <td>${r.role==='dept_admin'
        ?'<span class="chip" style="background:#fdecea;color:#8b1a1a;border:1px solid #f5c6c6;font-weight:700">⚠️ Dept. Admin — Full Access Requested</span>'
        :r.role==='super_admin'
        ?'<span class="chip" style="background:#fdecea;color:#8b1a1a;border:1px solid #f5c6c6;font-weight:700">⚠️ Super Admin Requested</span>'
        :`<span class="chip g">${_esc(_roleLabel(r.role))}</span>`}${requested(r)}${reviewLine(r)}</td>
      <td>${_esc(r.phone||'—')}</td>
      <td>${_relDate(r.created_at)}</td>
      <td>
        ${isElevated(r) && !viewerIsSuper
          ? '<span style="font-size:11.5px;color:var(--text-muted)" title="Only the Super Admin can approve a request for Super Admin, Dept Admin, a second role, monitoring access, a powerful position or a department scope.">Super Admin approves</span>'
          : `<button class="btn-approve" data-id="${r.id}">Approve</button>`}
        <button class="btn-reject"  data-id="${r.id}">Reject</button>
      </td>
    </tr>`).join('')}</tbody>
  </table></div>`;

  // the in-page confirmation panel (no native confirm(), D4) -- built from DOM nodes + textContent
  const confirmBox = document.getElementById('appr-confirm');
  const askFirst = (title, lines, okLabel, onOk) => {
    const h = document.createElement('div'); h.style.cssText = 'font-weight:700;font-size:13.5px;margin-bottom:6px'; h.textContent = title;
    const ul = document.createElement('ul'); ul.style.cssText = 'margin:0 0 10px 18px;font-size:12.5px';
    lines.forEach(t => { const li = document.createElement('li'); li.textContent = t; ul.append(li); });
    const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'btn-primary'; ok.style.minHeight = '44px'; ok.textContent = okLabel;
    const no = document.createElement('button'); no.type = 'button'; no.className = 'btn-outline'; no.style.cssText = 'min-height:44px;margin-left:8px'; no.textContent = 'Cancel';
    no.addEventListener('click', () => { confirmBox.hidden = true; confirmBox.replaceChildren(); });
    // closed BEFORE onOk runs, so a next question (onOk -> askFirst) can open in the same panel
    ok.addEventListener('click', async () => { ok.disabled = true; no.disabled = true; confirmBox.hidden = true; confirmBox.replaceChildren(); await onOk(); });
    if (!lines.length) h.style.marginBottom = '10px';
    confirmBox.replaceChildren(...(lines.length ? [h, ul] : [h]), ok, no); confirmBox.hidden = false; ok.focus();
  };
  const selected = () => [...document.querySelectorAll('.appr-sel:checked')].map(c => c.dataset.id);
  document.querySelectorAll('.appr-sel').forEach(c => c.addEventListener('change', () => {
    const n = selected().length; const el = document.getElementById('appr-sel-n'); if (el) el.textContent = String(n);
    const b = document.getElementById('btn-approve-selected'); if (b) { b.disabled = n === 0; b.setAttribute('aria-disabled', String(n === 0)); }
  }));
  document.getElementById('btn-approve-selected')?.addEventListener('click', () => {
    const pick = selected();
    if (!pick.length) return;
    askFirst(`Approve these ${pick.length} people?`, pick.map(nameOf), `Approve ${pick.length}`, async () => {
      const { data, error } = await supabase.rpc('approve_invited_staff', { p_ids: pick });
      if (error) { _toast(safeErrorMessage(error, 'Could not approve.'), true); return; }
      const skipped = data.skipped?.length || 0, failed = data.failed?.length || 0;
      _toast(`${data.approved} approved` + (skipped ? ` · ${skipped} not approved (the server found a difference — approve one by one)` : '')
        + (failed ? ` · ${failed} could not be approved` : ''), !!(skipped || failed));
      window.loadHR('access'); loadStats();   // §368: All Staff reloads too
    });
  });
  const approveOne = async (id, btn) => {
    const{error}=await supabase.rpc('dept_admin_approve_staff', {p_staff_id:id});
    if(error){_toast(safeErrorMessage(error,'Failed to approve staff.'),true);if(btn)btn.disabled=false;return;}
    _toast('Staff approved.');window.loadHR('access');loadStats();   // §368: All Staff reloads too
  };
  document.querySelectorAll('.btn-approve[data-id]').forEach(btn=>{
    btn.addEventListener('click',async()=>{
      const id=btn.dataset.id;
      // Session 120 -- was a direct profiles.update(); routed through a matching RPC. Session 383 (D4): a row whose signup differs from its
      // invite asks first
      // Session 383 (owner, rehearsal 9 Nov): a phone-only invite and a powerful role / position ask first too, each in its own words;
      // when several apply they come one after the other (difference -> phone only -> powers), Cancel at any one stops
      const r = approvals.find(x => x.id === id);
      const who = (r && r.full_name) || 'This account';
      const steps = [];
      const diffs = r ? diffOf(r) : [];
      if (diffs.length) steps.push(next => askFirst(`${who}: the signup differs from the invite — approve anyway?`, diffs, 'Approve anyway', next));
      if (r && phoneOnlyOf(r)) steps.push(next => askFirst(`${who}: this invite had no email (phone only). Confirm this is the right person before approving.`, [], 'Approve', next));
      if (r && isElevated(r)) {
        const powers = [_roleLabel(r.role), r.designation ? (DESIG_MAP[r.designation]?.l || r.designation) : ''].filter(Boolean).join(' · ');
        const extra = [r.secondary_role ? `Second role: ${_roleLabel(r.secondary_role)}` : '', r.has_monitoring_access ? 'Monitoring access' : '',
          r.scope_department_id ? `Department admin of: ${deptName(r.scope_department_id)}` : ''].filter(Boolean);
        steps.push(next => askFirst(`You are giving ${who} ${powers} powers. Confirm?`, extra, 'Confirm', next));
      }
      if (steps.length) {
        const run = i => (i < steps.length ? steps[i](() => run(i + 1)) : approveOne(id, null));
        run(0);
        return;
      }
      btn.disabled=true;
      await approveOne(id, btn);
    });
  });
  document.querySelectorAll('.btn-reject[data-id]').forEach(btn=>{
    btn.addEventListener('click',async()=>{
      const id=btn.dataset.id; btn.disabled=true;
      if (_isGatedForApproval()) {
        const name = btn.closest('tr')?.querySelector('strong')?.textContent || 'this staff member';
        const { error } = await supabase.rpc('request_approval', {
          p_action_type: 'staff_delete', p_payload: { staff_id: id, staff_name: name }, p_reason: null,
        });
        if (error) { _toast(safeErrorMessage(error, 'Could not submit request.'), true); btn.disabled=false; return; }
        _toast('Submitted for approval.'); btn.disabled=false;
        return;
      }
      const{error}=await _rejectAndDeleteStaff(id);
      if(error){_toast(error,true);btn.disabled=false;}
      else{document.getElementById('arow-'+id)?.remove();_toast('Request rejected and removed.');window.loadHR('access');loadStats();}
    });
  });
};

// Rejecting a join request used to just flip profiles.status='rejected' and stop —
// the login account (and the original position_invites record) stayed forever,
// cluttering All Staff. This now fully deletes the account via the reject-staff
// Edge Function (needs the GoTrue Admin API / service-role key to remove the
// auth.users row, same pattern as mfa-admin-reset -- see js/pages/hr.js's
// resetStaffMfa for the twin client-side call). Only ever valid against a
// pending_approval/rejected profile -- the function itself re-checks this
// server-side, never trusting the caller.
async function _rejectAndDeleteStaff(targetUserId){
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { error: 'Session expired — please log in again.' };
  try {
    const res = await fetch('https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/reject-staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
      body: JSON.stringify({ targetUserId }),
    });
    const result = await res.json();
    if (!res.ok) return { error: result.error || 'Could not reject request.' };
    return { success: true };
  } catch (err) {
    return { error: safeErrorMessage(err, 'Could not reject request.') };
  }
}

// ────────────────────────────────────────────────
// SECTION 2 — HUMAN RESOURCES
// DESIGS/DESIG_MAP/DESIG_CATS now live in ../config/designations.js (imported
// above) — shared with navbar.js's "My Duties" tab (Session 131).
// ────────────────────────────────────────────────

// Sensible default HMS role per designation, used only to pre-select the Invite
// modal's role dropdown (admin can still override it). Roles drive page access
// (ROLE_HOME) — designation is the free-text title shown in the ladder/HR views.
// medical_record_officer/technician -> mrd_staff (dedicated role+page already exist);
// ot_technician/cssd_* -> nurse per the documented workaround (TODO_LATER.md §38,
// no dedicated OT/CSSD role built yet).
// Session 359 (Q15): designations with deliberately NO default role -- the Super Admin must choose one
// Session 362 (TODO §312): the Office Superintendent (key opd_incharge, kept for old data) too -- an office post, not a doctor
// Session 386b-1 (§556, owner Q13, 11 Nov 2026): the store keeper is never pre-set to accountant (no money rights) -- the Super Admin chooses;
// Session 386c (§556; owner 12 Nov 2026 option A): the GENERAL store keeper defaults to its own plain role store_keeper (default-deny, no pharmacy)
const DESIG_NO_DEFAULT_ROLE = ['administrative_officer', 'opd_incharge'];
// Session 362 (Q5): the staffing counts put these office posts in the "Office / Administration" group (role office_staff) --
// a COUNT bucket only, never a pre-selected login role
const STAFFING_ROLE_BUCKET = { opd_incharge: 'office_staff', administrative_officer: 'office_staff', store_keeper: 'accountant' };   // store_keeper: count bucket only (386b-1)
const DESIG_ROLE_DEFAULT = {
  professor:'doctor', hod:'doctor', associate_professor:'doctor', assistant_professor:'doctor',
  senior_resident:'doctor', junior_resident:'doctor',
  // Session 118: Medical Director/Principal are the apex administrative authority
  // (Sch I, apex -- no longer a dedicated Sch XX line since the 2026-27 circular --
  // and typically held concurrently by an existing faculty member, see the note
  // below on why they carry no separate headcount) -- their HMS
  // Login Role default is dept_admin like other admin-zone positions, just
  // displayed under their own title rather than the generic "Dept. Admin"
  // label (see APEX_DESIGS/_effectiveRoleLabel below). Was defaulting to 'doctor' before this.
  medical_director:'dept_admin', principal:'dept_admin',
  medical_superintendent:'doctor', deputy_medical_superintendent:'doctor',
  resident_medical_officer:'doctor', emergency_medical_officer:'doctor', general_duty_medical_officer:'doctor',
  resident_surgical_officer:'doctor',
  // Session 127: PG/Intern positions now get their own real login (Trainee
  // Doctor role) instead of no login access at all -- NCISM requires every
  // PG/intern's clinical activity be individually logged, which a shared
  // login under a supervising doctor's account would make impossible.
  pg_scholar:'trainee_doctor', intern:'trainee_doctor',
  // Session 362 (TODO §312): opd_incharge (the Office Superintendent) has NO default role any more (359 had set doctor) -- see
  // DESIG_NO_DEFAULT_ROLE; the Super Admin chooses (usually Office Staff)
  // Session 112: Nursing Superintendent/Deputy are managerial positions (NCISM lists them
  // under the Administration zone, Sch XX/4-5, not the clinical ward zones) -- they get
  // their own role landing on nursing-admin.html (roster + nursing leave approval +
  // compliance oversight), not nursing.html's bedside charting tool that plain nursing
  // staff use.
  nursing_superintendent:'nurse_manager', deputy_nursing_superintendent:'nurse_manager',
  staff_nurse:'nurse', ward_sister:'nurse', anm:'nurse',
  // store_keeper defaulted to 'pharmacist' before this -- looked like a copy/paste slip:
  // designations.js's own description has Store Keeper "under the Finance Manager" and
  // categorised as Admin Staff, not Pharmacy. Only became consequential once the
  // Finance & Accounts NCISM_XX_ROWS rows below were fixed to use their own distinct
  // keys instead of all sharing 'accountant' -- before that, this row's key was never
  // actually reachable via any real Schedule XX row.
  accountant:'accountant', finance_manager:'finance_manager',
  store_keeper:'store_keeper',   // Session 386c (§556): the plain store role (386b-1 had no default)
  receptionist:'receptionist', registration_clerk:'receptionist', billing_clerk:'receptionist', cashier:'cashier',   // cashier: session 383 (owner, 9 Nov)
  medical_record_officer:'mrd_staff', medical_record_technician:'mrd_staff',
  pharmacist:'pharmacist', chief_pharmacist:'pharmacist', pharmacy_assistant:'pharmacist',
  lab_technician:'lab_tech', blood_bank_technician:'lab_tech', lab_attendant:'lab_tech', radiographer:'lab_tech', microbiologist:'lab_tech',
  dark_room_assistant:'lab_tech', ecg_technician:'lab_tech', microbiology_lab_assistant:'lab_tech',
  ot_technician:'nurse', cssd_technician:'nurse', cssd_incharge:'nurse',
  ot_attendant:'nurse', anushastra_technician:'nurse', cssd_aya:'nurse',
  pk_incharge:'therapist', senior_therapist:'therapist', therapist:'therapist', yoga_instructor:'therapist',
  panchakarma_cook:'therapist',
  palha_diet_incharge:'diet_staff', dietitian:'diet_staff', diet_cook:'diet_staff',
  attender:'nurse',
};

// FACULTY_CONCURRENT_POSTS, NCISM_XX_ROWS, NCISM_XX_OPTIONAL_ROWS, ORG_TREE_DEF,
// OPD_CHILD_NCISM_CODES, SCHEDULE_I_CODES, ORG_ZONE_MAP, IPD_MEDICAL_BED_CODES,
// IPD_SURGICAL_BED_CODES, BED_DERIVED_ROWS, _deptKey, _buildOpdChildren, buildDeptTree,
// _dedupById, _scheduleIFacultyTotal, deptRequirement, _computeIpdBedTotals,
// _computeGrandCompliance, _collectExtraStaff -- Session 136: moved to
// js/config/ncismStaffCompliance.js (imported at the top of this file) so
// ncism-compliance.html can share the exact same canonical computation instead of
// maintaining its own separate, less accurate role-based one.

// Build designation select HTML once
const DESIG_SEL_HTML = '<option value="">— Not Set —</option>' +
  DESIG_CATS.map(cat=>`<optgroup label="${cat}">${DESIGS.filter(d=>d.cat===cat).map(d=>`<option value="${d.v}">${d.l}</option>`).join('')}</optgroup>`).join('');
// Department select options for each All Staff row -- rebuilt every loadHR() call
// (tenant-specific, unlike DESIG_SEL_HTML above) by loadHR, read by renderStaffTable.
let _deptSelOptsHtml = '<option value="">— No Department —</option>';

window.loadHR = async function(sub='staff') {
  _hrSub(sub);
  const [{data:staff},{data:depts}] = await Promise.all([
    // Session 154: .neq('status','inactive') -- terminated staff no longer belong anywhere in
    // this array (window._staffAll backs All Staff, Hierarchy View, and every department-scoped
    // count that reads from it). They live exclusively in the new Terminated Staff tab now.
    supabase.from('profiles').select('id,full_name,role,secondary_role,has_monitoring_access,scope_department_id,designation,phone,status,is_active,created_at,department_id').eq('tenant_id',tenantId).neq('status','inactive').order('full_name'),
    supabase.from('departments').select('id,name,ncism_code,category').eq('tenant_id',tenantId),
  ]);
  const dById={}; (depts||[]).forEach(d=>{dById[d.id]=d;});
  // Session 366 (Q14): the login emails this viewer may see (the server decides: Super Admin / MD / MS = all, a scoped Dept Admin = own
  // department, anyone else none)
  window._loginEmails = (await loadLoginEmails(supabase)).map;
  // Sort by (department's position in the standard Admin->Security hierarchy, then
  // designation seniority within that department, then name) instead of plain
  // alphabetical-by-name — makes it possible to actually find/review a department's
  // staff together instead of them being scattered across the whole tenant.
  window._staffAll=(staff||[])
    .map(s=>({...s,dept_name:dById[s.department_id]?.name||'—',_deptRank:_staffDeptRank(dById[s.department_id])}))
    .sort((a,b)=> (a._deptRank-b._deptRank) || (a.dept_name||'').localeCompare(b.dept_name||'')
      || (_hierarchyRank(a.designation)-_hierarchyRank(b.designation)) || (a.full_name||'').localeCompare(b.full_name||''));

  // Login Access tab badge — set from this same staff fetch so it's visible immediately
  // on HR load regardless of which sub-tab is active, not just after visiting Login
  // Access itself (window.loadStaffAccess() below keeps it live once that tab is open).
  _setBadge('hr-tab-access-badge', (staff||[]).filter(s=>s.status==='pending_approval').length);
  // NCISM Requirements tab badge — likewise visible immediately on HR load, not just
  // after visiting that tab (_renderNcismStaffing() keeps it live once that tab is open;
  // the realtime subscription above keeps it live even while sitting on a different tab).
  _computeNcismComplianceGap().then(gap => _setBadge('hr-tab-ncism-badge', gap||0));
  // Approvals tab badge — same "set on HR load, kept live by realtime" pattern.
  _computePendingApprovalsCount().then(n => _setBadge('hr-tab-decisions-badge', n));
  // Organisation Staff tab badge (Session 164) — same pattern.
  _fetchOrganisationStaffList().then(data => _setBadge('hr-tab-orgstaff-badge', data ? data.list.reduce((s,r)=>s+r.extra,0) : 0));
  // Terminated Staff tab badge (Session 154) — separate query since window._staffAll now
  // excludes them entirely (can't derive the count from the filtered array above).
  _count('profiles',[['tenant_id',tenantId],['status','inactive']]).then(n => _setBadge('hr-tab-terminated-badge', n));

  // Same sorted department list backs both the filter dropdown below AND each row's
  // editable Department select in renderStaffTable() -- cached module-level since it's
  // tenant-specific (unlike DESIG_SEL_HTML, which is static and built once at load).
  const deptOpts = [...(depts||[])].sort((a,b)=>_staffDeptRank(a)-_staffDeptRank(b) || (a.name||'').localeCompare(b.name||''));
  _deptSelOptsHtml = '<option value="">— No Department —</option>'
    + deptOpts.map(d=>`<option value="${_esc(d.id)}">${_esc(d.name)}</option>`).join('');

  // Department filter — same order as the table itself, so picking a department in the
  // dropdown jumps straight to what's already visible as that section in the list.
  const dFilter = document.getElementById('hr-dept-filter');
  if (dFilter) {
    const preserve = dFilter.value;
    while (dFilter.options.length > 1) dFilter.remove(1);
    deptOpts.forEach(d => {
      const o = document.createElement('option');
      o.value = d.id; o.textContent = d.name;
      dFilter.appendChild(o);
    });
    const noneOpt = document.createElement('option');
    noneOpt.value = '__none__'; noneOpt.textContent = 'No Department Assigned';
    dFilter.appendChild(noneOpt);
    dFilter.value = preserve;
  }

  if(sub==='staff') renderStaffTable(window._staffAll);
  if(sub==='hierarchy') renderHierarchy(window._staffAll);
};

function _hrSub(sub){
  document.getElementById('hr-staff-panel').style.display     = sub==='staff'     ? '' : 'none';
  document.getElementById('hr-hierarchy-panel').style.display  = sub==='hierarchy' ? '' : 'none';
  document.getElementById('hr-ncism-panel').style.display      = sub==='ncism'     ? '' : 'none';
  document.getElementById('hr-plan-panel').style.display       = sub==='plan'      ? '' : 'none';
  document.getElementById('hr-access-panel').style.display     = sub==='access'    ? '' : 'none';
  document.getElementById('hr-dept-panel').style.display       = sub==='dept'      ? '' : 'none';
  document.getElementById('hr-decisions-panel').style.display  = sub==='decisions' ? '' : 'none';
  document.getElementById('hr-orgstaff-panel').style.display   = sub==='orgstaff'  ? '' : 'none';
  document.getElementById('hr-terminated-panel').style.display = sub==='terminated'? '' : 'none';
  document.getElementById('hr-leave-panel').style.display      = sub==='leave'     ? '' : 'none';
  document.getElementById('hr-bulk-panel').style.display       = sub==='bulk'      ? '' : 'none';   // Session 366
  document.getElementById('hr-seed-bar').style.display         = (sub==='ncism'||sub==='dept') ? 'flex' : 'none';
  if (sub === 'ncism')   _renderNcismStaffing();
  if (sub === 'plan')    _renderStaffingPlan();
  // Session 409d2 (owner 23 Dec 2026 10:00): the Joins card loads with the tab (the owner nearly missed §922 with it collapsed); 60 days as before
  if (sub === 'access')  { window.loadStaffAccess(); window.loadJoinsList(); }
  if (sub === 'dept')    _renderDeptStaff();
  if (sub === 'decisions') window.loadPendingDecisions();
  if (sub === 'orgstaff') _renderOrganisationStaff();
  if (sub === 'terminated') _renderTerminatedStaff();
  if (sub === 'leave')   _renderLeaveHolidays();
  if (sub === 'bulk')    _renderBulkInvite();   // Session 366
}

// Session 366 (TODO §351): 📨 Bulk invite -- the Super Admin only (the server refuses anyone else; the tab is hidden for them)
if (role === 'super_admin') { const b = document.getElementById('hr-tab-bulk-btn'); if (b) b.hidden = false; }
async function _renderBulkInvite() {
  const box = document.getElementById('hr-bulk-panel');
  const { data: depts } = await supabase.from('departments').select('id,name,ncism_code,category').eq('tenant_id', tenantId);
  mountBulkInvite(box, {
    supabase, tenantName: tenant?.name || '', isNcism: isNCISMType(tenant?.type), depts: depts || [],
    // Session 383 (D8): the roles offered (readable names; the module leaves out powerful / trainee roles) + the position's usual role
    roles: INVITE_ROLES.map(r => ({ key: r, label: _roleLabel(r) })),
    defaultRole: desig => (DESIG_NO_DEFAULT_ROLE.includes(desig) ? '' : (DESIG_ROLE_DEFAULT[desig] || '')),
    toast: (m, err) => _toast(m, !!err),
    templateRows: async () => { if (!_ladderGapRows.length) await _renderNcismStaffing(); return _ladderGapRows; },
  });
}

// Session 137 (Nursing Roster Phase 1): who can manage the public holiday
// calendar + CL/EL quotas -- Dr. Venkatesh's exact instruction was "Medical
// director or Medical superintendent dashboard", so this deliberately does
// NOT reuse the broader APEX_DESIGS (Medical Director/Principal only) --
// Medical Superintendent needs it too, Deputy MS was not asked for.
const LEAVE_HOLIDAY_ADMIN_DESIGS = ['medical_director','principal','medical_superintendent'];
if (role==='super_admin' || LEAVE_HOLIDAY_ADMIN_DESIGS.includes(profile?.designation)) {
  const btn = document.getElementById('hr-tab-leave-btn');
  if (btn) btn.style.display = '';
}

// ── NCISM Schedule XX — Hospital Staff Requirements ──────────────────
// [zone, label, desig_keys[], {60,100,150,200}, ncism_ref]
// NCISM_XX_ROWS -- Session 136: moved to js/config/ncismStaffCompliance.js (imported at the
// top of this file), shared with ncism-compliance.html.

// Within-department seniority order for "All Staff" (below) -- primarily Schedule XX's
// own row order, NOT designations.js's per-category `lv`. A zone like Administration mixes
// several genuinely different seniority tracks (Medical Superintendent's Administration
// track, Nursing Superintendent's Nursing track, Receptionist's Admin Staff track) whose
// `lv` values are only meaningful WITHIN their own category -- e.g. Nursing Superintendent
// (Nursing lv:1) and Receptionist (Admin Staff lv:1) aren't equal seniority in a real
// hospital, but a plain lv-vs-lv compare treats them as tied, and Medical Superintendent
// (Administration lv:2) would sort BELOW Nursing Superintendent despite outranking them.
// NCISM_XX_ROWS already lists Administration's positions in their real Schedule XX order
// (Medical Director -> Medical Superintendent -> Deputy MS -> ... -> Nursing Superintendent
// -> ... -> MTS), so using each designation's row position here reuses that authoritative
// order directly instead of re-deriving a second, inconsistent one. Falls back to lv (offset
// past every Schedule XX rank) for designations Schedule XX doesn't track at all -- Schedule I
// faculty (professor/hod/...) and Academic (pg_scholar/intern), which only ever appear inside
// their own clinical department anyway, not mixed into a multi-track zone like Administration.
const DESIG_NCISM_RANK = {};
NCISM_XX_ROWS.forEach(([,,keys], i) => { keys.forEach(k => { if(!(k in DESIG_NCISM_RANK)) DESIG_NCISM_RANK[k]=i; }); });
function _hierarchyRank(desig){ return DESIG_NCISM_RANK[desig] ?? (1000 + (DESIG_MAP[desig]?.lv ?? 99)); }

// NCISM_XX_OPTIONAL_ROWS -- also moved to js/config/ncismStaffCompliance.js.

// Legacy rollup display grouping — Session 160 rewrite. This list used to be the ONLY thing
// that decided whether a designation appeared in the "Hospital-wide Total" table at all: a
// key not registered here (Dark Room Assistant, until this session) simply never rendered,
// with no visible sign anything was missing. It is no longer that -- _designationRollup()
// (ncismStaffCompliance.js) is now the single source of every real designation post, and this
// list ONLY decides how known posts are LABELLED and GROUPED for display (e.g. bundling Lab
// Technician + ECG Technician onto one line, a genuine editorial choice, not a data fact).
// `keys` here are canonical rollup-row keys (i.e. `_designationRollup()`'s own `row.key` --
// effectively each NCISM_XX_ROWS entry's keys[0] -- NOT every alternate-eligible designation;
// synonyms like staff_nurse/ward_sister are already folded into one row by _designationRollup
// itself via that row's own `keys` array, so they never need listing here). Any designation
// _designationRollup() produces that ISN'T mentioned in any group below still renders in full
// -- see the "⚠️ Not Yet Grouped" fallback section in _renderNcismStaffing() -- so a future
// Schedule XX change can, at worst, show up in a slightly less pretty spot, never nowhere.
const ROLLUP_SECTIONS = [
  {s:'Faculty (Schedule I)',groups:[
    {l:'Professor / HOD',                             keys:['professor']},
    {l:'Associate Professor',                         keys:['associate_professor']},
    {l:'Assistant Professor',                         keys:['assistant_professor']},
    {l:'Senior Resident (PG scholars only)',          keys:['senior_resident']},
  ]},
  {s:'Clinical — Doctors & Management',groups:[
    {l:'Medical Director / Principal / Dean',         keys:['medical_director']},
    {l:'Medical Superintendent',                      keys:['medical_superintendent']},
    {l:'Deputy Medical Superintendent',               keys:['deputy_medical_superintendent']},
    {l:'RMO / EMO / Resident MO / RSO (Admin + IPD × 3)',  keys:['resident_medical_officer','resident_surgical_officer']},
    {l:'House Officer / Clinical Registrar (BAMS)',   keys:['junior_resident']},
  ]},
  {s:'Nursing',groups:[
    {l:'Matron / Nursing Superintendent',             keys:['nursing_superintendent']},
    {l:'Assistant Matron',                            keys:['deputy_nursing_superintendent']},
    {l:'Staff Nurse — all zones (OPD+IPD+PK+OT+LR)', keys:['staff_nurse']},
    {l:'Ayah / Attendant — all zones (IPD+Admin+OT+CSSD)', keys:['attender','ot_attendant','cssd_aya']},
  ]},
  {s:'Pharmacy',groups:[
    {l:'Pharmacist',                                  keys:['pharmacist']},
  ]},
  {s:'Diagnostics',groups:[
    {l:'Lab Technician / ECG Technician',             keys:['lab_technician','ecg_technician']},
    {l:'Lab Attendant',                               keys:['lab_attendant']},
    {l:'X-ray Technician / Radiographer',             keys:['radiographer']},
    {l:'Dark Room Assistant',                         keys:['dark_room_assistant']},
    {l:'Microbiologist',                              keys:['microbiologist']},
  ]},
  {s:'Reception & MRD',groups:[
    {l:'Receptionist',                                keys:['receptionist']},
    {l:'Registration & Billing Clerks',               keys:['registration_clerk']},
    {l:'Medical Record Technician',                   keys:['medical_record_officer']},
    {l:'Office Superintendent',                       keys:['opd_incharge']},
  ]},
  {s:'Finance & Accounts',groups:[
    {l:'Finance Mgr + Accountants + Store Keeper',    keys:['finance_manager','accountant','store_keeper']},
  ]},
  {s:'OT / CSSD',groups:[
    {l:'OT Nurse / CSSD / Anushastra Technician',    keys:['ot_technician','cssd_incharge','anushastra_technician']},
  ]},
  {s:'Therapy & Wellness',groups:[
    {l:'PK / Kriyakalpa / Physiotherapy Therapist',  keys:['pk_incharge','therapist']},
    {l:'Yoga Demonstrator',                           keys:['yoga_instructor']},
    {l:'Diet In-charge',                              keys:['palha_diet_incharge']},
    {l:'Pathya Cook',                                 keys:['diet_cook']},
  ]},
];

// ORG_TREE_DEF -- moved to js/config/ncismStaffCompliance.js (imported at the top of this
// file). Keys that are already real NCISM department rows (matched by ncism_code) — never created by the seeder
const ORG_EXISTING_NCISM = {PK:1, SW:1};
// New child department rows the seeder creates, nested one level under a top-level key.
// Labour Room/Kriyakalpa/Diet-Pathya are deliberately top-level (ORG_TREE_DEF above), not
// nested under Panchakarma/Yoga — kept separate per Dr. Venkatesh's spec.
// IPD_MEDICAL/IPD_SURGICAL added after finding "Medical IPD"/"Surgical IPD" Schedule XX rows
// were both being checked against the one generic "IPD" department — since profiles has no
// field recording which ward a nurse/ayah/RMO actually works, the same real staff got counted
// as fulfilling BOTH sections' requirements independently (8 real nurses showing "8 recruited"
// against Medical's need for 6 AND against Surgical's need for 4 simultaneously). Dr. Venkatesh
// confirmed the sections should stay genuinely separate rather than pooled -- these two real
// child departments let staff be individually assigned to whichever ward they actually work,
// the same pattern OT already uses. Existing "IPD"-assigned staff need manual reassignment
// (the system has no way to infer which ward they're actually in).
const ORG_CHILD_DEFS = [
  {key:'OT', label:'Operation Theatre (Major + Minor + CSSD)', parent:'IPD_PARENT'},
  {key:'IPD_MEDICAL',  label:'Medical In-Patients',  parent:'IPD_PARENT'},
  {key:'IPD_SURGICAL', label:'Surgical In-Patients', parent:'IPD_PARENT'},
];
// OPD_CHILD_NCISM_CODES -- moved to js/config/ncismStaffCompliance.js (also imported at the
// top of this file, still needed here for STAFF_DEPT_ORDER below).
// Screening OPD nests under OPD like the above, but is NOT one of NCISM_DEPTS' 14 academic
// departments — it has no Schedule I faculty cadre, so it's kept out of OPD_CHILD_NCISM_CODES
// (whose other job is deriving SCHEDULE_I_CODES below) and re-parented separately.
const OPD_SCREENING_CODE = 'SCREEN';

// _deptKey -- moved to js/config/ncismStaffCompliance.js (imported at the top of this file).

// Same top-to-bottom section order as buildDeptTree()/ORG_TREE_DEF (Departments/Dept.
// Staff/NCISM Staffing tabs) — derived from it rather than hand-duplicated, so "All Staff"
// (a flat, searchable table) sorts into the exact same department order the rest of this
// HR section already uses, instead of its previous plain alphabetical-by-name order.
const STAFF_DEPT_ORDER = ORG_TREE_DEF.flatMap(def => {
  if (def.key === 'OPD_PARENT') return [OPD_SCREENING_CODE, ...OPD_CHILD_NCISM_CODES];
  const children = ORG_CHILD_DEFS.filter(c => c.parent === def.key).map(c => c.key);
  return [def.key, ...children];
});
function _staffDeptRank(dept) {
  if (!dept) return STAFF_DEPT_ORDER.length + 1; // unassigned staff sort last
  const idx = STAFF_DEPT_ORDER.indexOf(_deptKey(dept));
  return idx === -1 ? STAFF_DEPT_ORDER.length : idx; // unmapped depts sort just before "unassigned"
}

// _buildOpdChildren, buildDeptTree, _dedupById, SCHEDULE_I_CODES, _scheduleIFacultyTotal,
// ORG_ZONE_MAP, IPD_MEDICAL_BED_CODES, IPD_SURGICAL_BED_CODES, BED_DERIVED_ROWS -- all moved
// to js/config/ncismStaffCompliance.js (imported at the top of this file). See that file for
// the Session 134 Shalakya-dedup fix note and other WHY-comments that used to live here.

// Friendlier sub-section heading for a zone, shown inside a department's ladder table
// whenever it merges rows from more than one NCISM_XX_ROWS zone (e.g. IPD_PARENT holds
// both 'Medical IPD' and 'Surgical IPD') — falls back to the raw zone label otherwise.
const ZONE_SECTION_LABEL = {
  'Medical IPD':'Medical In-Patients Section', 'Surgical IPD':'Surgical In-Patients Section',
};

// Minimum headcount per HMS role (doctor/nurse/pharmacist/receptionist/lab_tech/therapist/...),
// summing Schedule I faculty (across all SCHEDULE_I_CODES teaching depts) + every Schedule XX
// operational row, bucketed via DESIG_ROLE_DEFAULT. This is the SAME source of truth as the
// NCISM Staffing Compliance panel's department-wise ladder (deptRequirement/NCISM_XX_ROWS/
// _scheduleIFacultyTotal) — used by the Statistics page's "NCISM Setup Compliance" checklist so its
// role-level minimums can never independently drift from the real ladder again (they
// previously did: hardcoded placeholder constants that didn't scale with UG intake at all).
function _ncismRoleMinimums(ug){
  const byRole = {};
  const add = (role, n) => { if (role) byRole[role] = (byRole[role]||0) + n; };

  const fac = _scheduleIFacultyTotal(null, ug);
  // Session 160: now sources every row from _designationRollup() (ncismStaffCompliance.js) --
  // the same canonical computation the NCISM Requirements/Staffing Plan tabs use -- instead of
  // a third independent hand-rolled walk over NCISM_XX_ROWS. bedTotals is deliberately omitted
  // (this call site's beds/departments fetch happens AFTER this function already runs -- a
  // separate, already-flagged data-fetch-order issue, not touched in this pass) so Sch XX/27
  // rows (Medical/Surgical IPD nursing) still contribute 0 here, exactly matching this
  // checklist's pre-existing, documented limitation rather than silently changing its
  // behaviour.
  _designationRollup(ug, [], undefined, fac).forEach(row => {
    if (row.facultyHeld) return;
    const total = row.ugTotal + row.pgAddon;
    if (total) add(STAFFING_ROLE_BUCKET[row.key] || DESIG_ROLE_DEFAULT[row.key], total);
  });

  return byRole;
}

// deptRequirement -- moved to js/config/ncismStaffCompliance.js (imported at the top of this file).

// Required/actual/gap rollup for a top-level section — sums the section's own row + all its children.
// Session 134 fix: `actual` used to be the department's raw total headcount (any staff,
// any designation), compared against `required` (sum of ladder position counts) -- an
// apples-to-oranges comparison that could show "✅ met" with a healthy-looking actual
// number even when the specific designations the ladder needs are completely unfilled
// (found live: Yoga & Wellness showed "Actual 4 · met" at the zone level while its own
// Yoga Demonstrator row underneath showed 0/1, because 4 staff happened to be assigned
// to that department under other designations). Now sums the same designation-matched,
// per-row min-capped count _computeGrandCompliance() uses, so this can't drift from the
// Grand Total pill or the Hospital-wide Total table again. `headcount` (raw, unfiltered)
// is kept separately for the "not NCISM-mandated" departments (Housekeeping/Security/etc.)
// where there's no ladder to match against and a plain headcount is the correct thing to show.
function sectionRollup(node, ug, staffByDept, bedTotals){
  const rows=_dedupById([node.dept, ...node.children].filter(Boolean));
  const cntDeptD=(deptId,keys)=>(staffByDept[deptId]||[]).filter(s=>(keys||[]).includes(s.designation)).length;
  let required=0, actual=0, mandated=false, headcount=0;
  rows.forEach(d=>{
    const r=deptRequirement(d,ug,bedTotals);
    headcount += (staffByDept[d.id]||[]).length;
    if(r.mandated){
      mandated=true;
      required+=r.required;
      r.ladder.forEach(row=>{ if(row.facultyHeld) return; actual+=Math.min(cntDeptD(d.id,row.keys),row.count); });
    }
  });
  return {required, actual, mandated, gap:Math.max(0,required-actual), headcount};
}

// _computeIpdBedTotals, _computeGrandCompliance -- moved to js/config/ncismStaffCompliance.js
// (imported at the top of this file).

// Lightweight badge-only version of the NCISM compliance gap — fetches less than the full
// _renderNcismStaffing() (skips position_invites and the redundant separate pgDepts query,
// since deptRequirement() already reads is_pg_dept/pg_seats_sanctioned straight off each
// department row) and never touches the DOM table, just returns a number. Returns null when
// NCISM Staffing Compliance doesn't apply at all (not a Teaching Hospital/College, or no UG
// intake configured yet) so the caller can hide the badge outright rather than show "0".
async function _computeNcismComplianceGap(){
  const [{ data:tRow }, { data:rawStaff }, { data:depts }, { data:opds }, { data:bedsRows }] = await Promise.all([
    supabase.from('tenants').select('ug_intake,type').eq('id',tenantId).single(),
    supabase.from('profiles').select('id,full_name,designation,department_id').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('departments').select('id,name,ncism_code,category,parent_department_id,is_pg_dept,pg_seats_sanctioned').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('opds').select('id,name,ncism_code').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('beds').select('department_id').eq('tenant_id',tenantId),
  ]);
  if (!isNCISMType(tRow?.type)) return null;
  const ugRaw = tRow?.ug_intake || 0;
  const ug = [60,100,150,200].includes(ugRaw) ? ugRaw : (ugRaw>=150?150:ugRaw>=100?100:ugRaw>0?60:0);
  if (!ug) return null;

  const bedTotals = _computeIpdBedTotals(depts, bedsRows);
  const byDept={};
  (rawStaff||[]).forEach(s=>{ if(!s.department_id) return; (byDept[s.department_id]=byDept[s.department_id]||[]).push(s); });
  const cntDeptD=(deptId,keys)=>(byDept[deptId]||[]).filter(s=>(keys||[]).includes(s.designation)).length;

  const tree=buildDeptTree(depts||[], opds||[]);
  const {grandReq, grandMet} = _computeGrandCompliance(tree, ug, bedTotals, cntDeptD);
  return Math.max(0, grandReq-grandMet);
}

// _collectExtraStaff -- moved to js/config/ncismStaffCompliance.js (imported at the top of
// this file).

// _renderComplianceSummaryBanner -- moved to js/config/ncismStaffCompliance.js (imported at
// the top of this file) so ncism-compliance.html can reuse the exact same banner.

// ── Organisation Staff -- Session 164 (Session 165: absorbed the retired "Extra Staff" tab --
// _collectOrganisationStaff() was confirmed a strict superset of it, computed by literally
// calling the same _collectExtraStaff() this tab used to call directly, so keeping both tabs
// was pure duplication with zero unique information in the narrower one) ─────────────────
// Dr. Venkatesh's explicit two-category model: every active staff member is either "NCISM
// Compliance Staff" (the NCISM Requirements tab's Grand Total) or "Organisation Staff" (here),
// no third fuzzy bucket. Originally built as a separate standalone page (organisation-staff.html)
// -- moved into HR as a tab per his direct follow-up feedback ("it's regarding staff, should
// be under HR tab"), which also removes the need for that page's own CSP/script-loading surface
// entirely (a real bug was found there: the standalone page's CSP never allowed loading the
// Supabase SDK from cdn.jsdelivr.net, so the whole page silently failed to load any data).
// _collectOrganisationStaff() (ncismStaffCompliance.js) is the exact complement of
// _computeGrandCompliance()'s "met" set -- see its own comment for the full reasoning on what
// counts as "beyond the minimum" here (genuine per-department over-quota, wrong department,
// downgraded-to-optional, additional-charge, not-NCISM-tracked-at-all, and no-designation
// accounts, all folded into one list, each with its own real reason shown, never hidden).
async function _fetchOrganisationStaffList(){
  const [{ data:tRow }, { data:rawStaff }, { data:depts }, { data:opds }, { data:bedsRows }] = await Promise.all([
    supabase.from('tenants').select('ug_intake,type').eq('id',tenantId).single(),
    supabase.from('profiles').select('id,full_name,designation,department_id').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('departments').select('id,name,ncism_code,category,parent_department_id,is_pg_dept,pg_seats_sanctioned').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('opds').select('id,name,ncism_code').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('beds').select('department_id').eq('tenant_id',tenantId),
  ]);
  if (!isNCISMType(tRow?.type)) return null;
  const ugRaw = tRow?.ug_intake || 0;
  const ug = [60,100,150,200].includes(ugRaw) ? ugRaw : (ugRaw>=150?150:ugRaw>=100?100:ugRaw>0?60:0);
  if (!ug) return null;

  const bedTotals = _computeIpdBedTotals(depts, bedsRows);
  const byDept={};
  (rawStaff||[]).forEach(s=>{ if(!s.department_id) return; (byDept[s.department_id]=byDept[s.department_id]||[]).push(s); });
  const tree=buildDeptTree(depts||[], opds||[]);
  const deptNameById={}; (depts||[]).forEach(d=>{ deptNameById[d.id]=d.name; });
  const { grandReq, grandMet } = _computeGrandCompliance(tree, ug, bedTotals, (deptId,keys)=>(byDept[deptId]||[]).filter(s=>(keys||[]).includes(s.designation)).length);
  const list = _collectOrganisationStaff(tree, ug, bedTotals, byDept, rawStaff, deptNameById);
  return { list, totalActiveStaff: (rawStaff||[]).length, ncismCompliant: Math.min(grandMet, grandReq), grandReq };
}

async function _renderOrganisationStaff(){
  const wrap = document.getElementById('org-staff-wrap');
  wrap.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div>';
  const data = await _fetchOrganisationStaffList();

  if (data===null){
    wrap.innerHTML = '<div class="empty"><div class="empty-ico">ℹ</div><div class="empty-ttl">Organisation Staff tracking only applies to Teaching Hospital / College tenants with UG intake configured.</div></div>';
    _setBadge('hr-tab-orgstaff-badge', 0);
    return;
  }
  const { list, totalActiveStaff, ncismCompliant, grandReq } = data;
  const orgStaffTotal = list.reduce((s,r)=>s+r.extra,0);
  _setBadge('hr-tab-orgstaff-badge', orgStaffTotal);

  const introHtml = '<div style="padding:12px 18px;background:#f5faf7;border-bottom:1px solid var(--border);font-size:12.5px;line-height:1.7;color:var(--text-mid)">'
    +'Every active staff member is in exactly one of two categories: <strong>NCISM Compliance Staff</strong> ('
    +ncismCompliant+' / '+grandReq+', filling a real Schedule I/XX post — see the NCISM Requirements tab) or <strong>Organisation Staff</strong> ('
    +orgStaffTotal+', listed below) — everyone else, for whatever real reason, no matter how important their actual work is. '
    +totalActiveStaff+' total active staff = '+ncismCompliant+' + '+orgStaffTotal+'.'
    +'</div>';

  if (!list.length){
    wrap.innerHTML = introHtml + '<div class="empty"><div class="empty-ico">✅</div><div class="empty-ttl">Every active staff member is currently counted toward the NCISM minimum. Nothing to list here.</div></div>';
    return;
  }

  const rows = list.map(r=>{
    const hasDesignation = !!(r.keys && r.keys.length);
    // No-designation accounts (e.g. a platform/admin login, possibly the viewer's own) aren't a
    // recruited staff post at all -- Depute/Terminate would be actively wrong here.
    const staffHtml = (r.staff||[]).map(s=>{
      const actions = hasDesignation
        ? '<button class="btn-outline" style="font-size:10.5px;padding:2px 7px" data-onclick="openDeputeModal" data-onclick-a0="'+_esc(s.id)+'" data-onclick-a1="'+_esc(s.full_name||'this staff member')+'" data-onclick-a2="'+_esc(r.deptId||'')+'">🔄 Depute</button>'
          +(canActOnStaff(profile, (window._staffAll||[]).find(x => x.id === s.id)) ? '<button class="btn-outline" style="font-size:10.5px;padding:2px 7px;color:#c0392b;border-color:#e0b0b0" data-onclick="openTerminateModal" data-onclick-a0="'+_esc(s.id)+'" data-onclick-a1="'+_esc(s.full_name||'this staff member')+'">📤 Relieve</button>' : '')   // Session 351: only those allowed (role / scope / status from the All Staff list loadHR fetched)
        : '<span style="font-size:10.5px;color:var(--text-muted)">Manage via Login Access</span>';
      return '<div style="display:flex;align-items:center;gap:6px;padding:2px 0;flex-wrap:wrap"><span style="font-size:12px">'+_esc(s.full_name||'—')+'</span>'+actions+'</div>';
    }).join('') || '<span style="font-size:11px;color:var(--text-muted)">—</span>';
    return '<tr><td style="padding:7px 12px 7px 16px;font-size:12.5px;border-bottom:1px solid #f0f4f2">'+_esc(r.deptName||'—')+'</td>'
    +'<td style="padding:7px 10px;font-size:12.5px;border-bottom:1px solid #f0f4f2">'+_esc(r.label)+'<div style="margin-top:2px;font-size:11px;color:var(--text-muted);max-width:320px">'+_esc(r.ref)+'</div></td>'
    +'<td style="padding:7px 10px;text-align:center;font-weight:700;border-bottom:1px solid #f0f4f2">'+r.extra+'</td>'
    +'<td style="padding:7px 10px 7px 12px;border-bottom:1px solid #f0f4f2;min-width:220px">'+staffHtml+'</td></tr>';
  }).join('');

  wrap.innerHTML = introHtml
    +'<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">'
      +'<thead><tr style="background:#f5faf7">'
      +'<th style="padding:6px 12px 6px 16px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Department / Where Posted</th>'
      +'<th style="padding:6px 10px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Position &amp; Why</th>'
      +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Count</th>'
      +'<th style="padding:6px 10px 6px 12px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Staff / Actions</th>'
      +'</tr></thead><tbody>'+rows+'</tbody></table></div>';
}

// ── Depute (reassign department) + Terminate/Reactivate -- Session 153 ─────────────
// Depute reuses dept_admin_update_department() (Session 133) unchanged. Terminate/
// Reactivate are new (terminate_staff()/reactivate_staff() RPCs, sql/session153_*) --
// soft-deactivate (status='inactive', is_active=false), never a hard delete, so it's
// always reversible. Session 351 (TODO §233): Terminate is now Relieve (relieve_staff, below) --
// no approval detour any more; the MD / MS relieve directly under the one server rule.
window.openDeputeModal = function(staffId, staffName, currentDeptId){
  document.getElementById('depute-staff-id').value = staffId;
  document.getElementById('depute-staff-name').textContent = staffName;
  const sel = document.getElementById('depute-dept-select');
  sel.innerHTML = _deptSelOptsHtml;
  if (currentDeptId) sel.value = currentDeptId;
  document.getElementById('depute-modal').style.display = 'flex';
};
window.closeDeputeModal = function(){
  document.getElementById('depute-modal').style.display = 'none';
};
window.submitDepute = async function(){
  const staffId = document.getElementById('depute-staff-id').value;
  const staffName = document.getElementById('depute-staff-name').textContent;
  const deptId = document.getElementById('depute-dept-select').value || null;
  const { error } = await supabase.rpc('dept_admin_update_department', { p_staff_id: staffId, p_department_id: deptId });
  if (error) { _toast(safeErrorMessage(error, 'Could not depute staff.'), true); return; }
  await logAudit('depute_extra_staff', 'profiles', staffId, { staff_name: staffName, department_id: deptId }, {tenantId, userId: profile.id, userName: profile.full_name});
  closeDeputeModal();
  _toast(staffName+' deputed to the new department.');
  // Session 161: Depute is now also reachable from the NCISM Requirements/Staffing Plan
  // banners' "Who, and why?" list (deputing an untracked/mis-posted person to a real gap), not
  // just the Organisation Staff tab -- refresh whichever HR sub-tab is actually visible so the
  // acting page's own numbers update immediately, instead of always refreshing one tab
  // regardless of where the click came from.
  const _panelVisible = id => document.getElementById(id)?.style.display !== 'none';
  if (_panelVisible('hr-orgstaff-panel')) _renderOrganisationStaff();
  if (_panelVisible('hr-ncism-panel')) _renderNcismStaffing();
  if (_panelVisible('hr-plan-panel')) _renderStaffingPlan();
};

// Session 154: Terminate went through a modal that requires a reason. Session 351 (TODO §233, owner 19 Oct 2026): it is RELIEVE now --
// a required reason type + reason; only an active Super Admin, Medical Director or Medical Superintendent (admin / senior / scoped
// accounts: the Super Admin only); no approval request any more. It goes through the set-staff-status Edge Function: the database
// decides (relieve_staff, with the viewer's own token), then the sign-in is locked. Reachable from HR → All Staff and Organisation Staff.
let _relieveTarget = null;   // { id, name } -- kept here, not read back from the page, for the message after the save
window.openTerminateModal = function(staffId, staffName){
  _relieveTarget = { id: staffId, name: staffName };
  document.getElementById('terminate-staff-id').value = staffId;
  document.getElementById('terminate-staff-name').textContent = staffName;
  document.getElementById('terminate-reason').value = '';
  const sel = document.getElementById('relieve-reason-type');
  sel.replaceChildren(new Option('— Choose the reason type —', ''), ...RELIEVE_REASON_TYPES.map(r => new Option(r.l, r.v)));
  document.getElementById('terminate-modal').style.display = 'flex';
  sel.focus();
};
window.closeTerminateModal = function(){
  document.getElementById('terminate-modal').style.display = 'none';
};
window.submitTerminate = async function(){
  const target = _relieveTarget;
  if (!target) return;
  const reasonType = document.getElementById('relieve-reason-type').value;
  const reason = document.getElementById('terminate-reason').value.trim();
  if (!reasonType) { _toast('Choose the reason type.', true); return; }
  if (!reason) { _toast('Give the reason for relieving.', true); return; }
  const btn = document.getElementById('relieve-submit-btn');
  btn.disabled = true;
  const { error } = await callStaffStatus(supabase, { targetUserId: target.id, action: 'relieve', reasonType, reason });
  btn.disabled = false;
  if (error) { _toast(error, true); return; }   // the server's own plain message (set-staff-status shows only P0001 refusals)
  closeTerminateModal();
  const typeLabel = (RELIEVE_REASON_TYPES.find(r => r.v === reasonType) || {}).l || reasonType;
  _toast(`${target.name} has been relieved (${typeLabel}).`);
  _relieveTarget = null;
  if (document.getElementById('hr-orgstaff-panel')?.style.display !== 'none') _renderOrganisationStaff();
  else window.loadHR && window.loadHR('staff');
  _count('profiles',[['tenant_id',tenantId],['status','inactive']]).then(n => _setBadge('hr-tab-terminated-badge', n));
};

// Session 351: Reactivate goes through set-staff-status too (the database decides with reactivate_staff, then the sign-in is unlocked)
window.reactivateStaff = async function(staffId, staffName){
  if(!confirm(`Reactivate ${staffName}? Restores their sign-in and counts them again in every staffing view.`)) return;
  const { error } = await callStaffStatus(supabase, { targetUserId: staffId, action: 'reactivate' });
  if (error) { _toast(error, true); return; }
  _toast(`${staffName} has been reactivated.`);
  _renderTerminatedStaff();
  _count('profiles',[['tenant_id',tenantId],['status','inactive']]).then(n => _setBadge('hr-tab-terminated-badge', n));
};

// ── Relieved Staff tab (Session 154; Session 351 = TODO §233) — the only place a relieved account is visible; excluded from All
// Staff/Login Access/every headcount elsewhere. Two lists: RELIEVED (terminated_at set; the reason type from the latest
// staff_exit_events 'relieved' row -- older records have none: "Relieved – reason not recorded", their free-text reason still shown)
// and INACTIVE (NOT RELIEVED) -- accounts set "inactive" by the old Mark Inactive (removed in 351), never relieved.
// Recruited/Joined date is profiles.created_at (no separate HR "date of joining" field exists yet).
// built from DOM nodes + textContent (no HTML strings with data in them)
function _el(tag, props = {}, ...kids){
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'style') e.style.cssText = v;
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const c of kids) if (c != null) e.append(c);
  return e;
}
function _relievedTable(rows, dById, exitById, relieved){
  const TH = 'padding:6px 10px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)';
  const heads = ['Name', 'Designation', 'Department', 'Recruited / Joined', ...(relieved ? ['Relieved', 'Reason type', 'Reason'] : []), 'Actions'];
  const tbody = _el('tbody');
  for (const s of rows) {
    const ev = exitById[s.id];
    const action = canActOnStaff(profile, s)
      ? _el('button', { class: 'btn-outline', style: 'font-size:11px;padding:4px 8px;min-height:44px', text: '✅ Reactivate',
                        dataset: { onclick: 'reactivateStaff', onclickA0: s.id, onclickA1: s.full_name || 'this staff member' } })
      : _el('span', { style: 'font-size:11px;color:var(--text-muted)', text: 'Super Admin / MD / MS' });
    const muted = 'font-size:12px;color:var(--text-muted)';
    tbody.append(_el('tr', {},
      _el('td', { style: 'font-weight:600', text: s.full_name || '—' }),
      _el('td', { text: DESIG_MAP[s.designation]?.l || s.designation || '—' }),
      _el('td', { text: dById[s.department_id] || '—' }),
      _el('td', { style: muted, text: _relDate(s.created_at) }),
      relieved ? _el('td', { style: muted, text: s.terminated_at ? _relDate(s.terminated_at) : '—' }) : null,
      relieved ? _el('td', { style: 'font-size:12.5px' },
        _el('span', { class: 'chip ' + (ev?.reason_type === 'terminated_disciplinary' ? 'r' : 'grey'), text: relievedLabel(ev?.reason_type) })) : null,
      relieved ? _el('td', { style: 'font-size:12.5px;max-width:260px', text: s.termination_reason || '—' }) : null,
      _el('td', {}, action)));
  }
  return _el('div', { style: 'overflow-x:auto' },
    _el('table', { style: 'width:100%;border-collapse:collapse' },
      _el('thead', {}, _el('tr', { style: 'background:#f5faf7' }, ...heads.map(h => _el('th', { style: TH, text: h })))),
      tbody));
}
async function _renderTerminatedStaff(){
  const wrap = document.getElementById('terminated-staff-wrap');
  const empty = (ico, ttl) => _el('div', { class: 'empty' }, ico ? _el('div', { class: 'empty-ico', text: ico }) : null, _el('div', { class: 'empty-ttl', text: ttl }));
  wrap.replaceChildren(empty('⏳', 'Loading…'));

  const [{ data:staff }, { data:depts }, { data:exits }] = await Promise.all([
    supabase.from('profiles').select('id,full_name,role,secondary_role,designation,department_id,scope_department_id,status,is_active,created_at,terminated_at,termination_reason')
      .eq('tenant_id',tenantId).eq('status','inactive').order('terminated_at',{ascending:false}),
    supabase.from('departments').select('id,name').eq('tenant_id',tenantId),
    supabase.from('staff_exit_events').select('profile_id,reason_type,done_at').eq('tenant_id',tenantId).eq('event','relieved').order('done_at',{ascending:false}),
  ]);
  _setBadge('hr-tab-terminated-badge', (staff||[]).length);

  if (!staff?.length){
    wrap.replaceChildren(empty('✅', 'No relieved or inactive staff.'));
    return;
  }
  const dById={}; (depts||[]).forEach(d=>{ dById[d.id]=d.name; });
  const exitById={}; (exits||[]).forEach(e=>{ if (!exitById[e.profile_id]) exitById[e.profile_id]=e; });   // the latest Relieve per account
  const relieved = staff.filter(s => s.terminated_at);
  const inactive = staff.filter(s => !s.terminated_at);
  const head = (title, sub, bg) => _el('div', { style: 'background:' + bg + ';color:#fff;border-radius:var(--radius) var(--radius) 0 0;padding:12px 18px' },
    _el('div', { style: 'font-weight:600;font-size:14px', text: title }), _el('div', { style: 'font-size:11px;opacity:.85;margin-top:2px', text: sub }));

  wrap.replaceChildren(
    head('📤 Relieved Staff', relieved.length + ' account(s). Not counted anywhere else in the HMS — visible here only. Reactivate: Super Admin, Medical Director or Medical Superintendent (an admin, a senior position or a department-scoped account: the Super Admin only).', '#c0392b'),
    relieved.length ? _relievedTable(relieved, dById, exitById, true) : empty(null, 'No relieved staff.'),
    ...(inactive.length ? [
      _el('div', { style: 'height:18px' }),
      head('Inactive (not relieved)', inactive.length + ' account(s) set inactive by the old "Mark Inactive" (removed) — never relieved, so no reason was recorded.', 'var(--text-mid)'),
      _relievedTable(inactive, dById, exitById, false)] : []));
}

// ── Leave & Holidays (Session 137, Nursing Roster Phase 1) ──────────────
// Medical Director/Principal/Medical Superintendent (+ super_admin) manage a
// real public-holiday calendar and CL/EL day quotas here. Quotas are
// tenant-wide only for now (Dr. Venkatesh's explicit choice over
// per-individual) -- "days used so far" is deliberately NOT stored, it's
// computed live from approved staff_leaves rows for the year, same
// computed-read-over-stored-state convention as promo pricing (Session 125).
let _currentQuotaId = null;
async function _renderLeaveHolidays(){
  const wrap = document.getElementById('leave-holidays-wrap');
  wrap.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div>';

  const year = new Date().getFullYear();
  const [{ data:holidays },{ data:quotaRow },{ data:usedRows }] = await Promise.all([
    supabase.from('public_holidays').select('id,holiday_date,name').eq('tenant_id',tenantId)
      .gte('holiday_date', year+'-01-01').lte('holiday_date', year+'-12-31').order('holiday_date'),
    supabase.from('leave_quotas').select('id,casual_leave_days,earned_leave_days')
      .eq('tenant_id',tenantId).is('profile_id',null).eq('effective_year',year).maybeSingle(),
    supabase.from('staff_leaves').select('leave_type,from_date,to_date').eq('tenant_id',tenantId)
      .eq('status','approved').gte('from_date', year+'-01-01').lte('from_date', year+'-12-31'),
  ]);

  const quota = quotaRow || { casual_leave_days:12, earned_leave_days:15 };
  // supabase-js's upsert() has no way to target a PARTIAL unique index (the
  // blanket-default row's uniqueness is only enforced WHERE profile_id IS
  // NULL, see sql/session137_leave_quotas_null_uniq_fix.sql) -- PostgREST's
  // on_conflict param is a bare column list, it can't carry a WHERE clause,
  // so ON CONFLICT (tenant_id,effective_year) 42P10-errors ("no unique or
  // exclusion constraint matching") every time. Real bug caught live testing
  // the save-twice case. Fixed with explicit check-then-write instead.
  _currentQuotaId = quotaRow?.id || null;
  const usedDays = t => (usedRows||[]).filter(r=>r.leave_type===t)
    .reduce((s,r)=> s + (Math.round((new Date(r.to_date)-new Date(r.from_date))/86400000)+1), 0);
  const clUsed = usedDays('casual'), elUsed = usedDays('earned');

  const holidayRows = (holidays||[]).length ? (holidays||[]).map(h=>{
    const past = h.holiday_date < todayStr;
    return '<tr'+(past?' style="opacity:.55"':'')+'>'
      +'<td>'+new Date(h.holiday_date+'T00:00:00').toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric',weekday:'short'})+'</td>' // ist-ok: local calendar date, same day everywhere
      +'<td>'+_esc(h.name)+'</td>'
      +'<td><button class="btn-outline" style="font-size:11px;padding:3px 10px;color:#c0392b;border-color:#e0b0b0" data-onclick="deletePublicHoliday" data-onclick-a0="'+_esc(h.id)+'" data-onclick-a1="'+_esc(h.name)+'">🗑 Remove</button></td>'
    +'</tr>';
  }).join('') : '<tr><td colspan="3" style="text-align:center;color:var(--text-muted);padding:20px">No holidays entered for '+year+' yet.</td></tr>';

  wrap.innerHTML =
    '<div class="cc" style="margin-bottom:20px">'
      +'<div class="cc-hd"><span class="cc-title">🏖️ Public Holiday Calendar — '+year+'</span>'
        +'<span style="font-size:11.5px;color:var(--text-muted)">Shown on every duty roster in the HMS</span></div>'
      +'<div style="padding:14px 20px;display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;border-bottom:1px solid var(--border)">'
        +'<div><label style="display:block;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px">Date</label>'
          +'<input type="date" id="new-holiday-date" style="height:36px;border:1.5px solid var(--border);border-radius:8px;padding:0 10px;font-size:13px"/></div>'
        +'<div style="flex:1;min-width:200px"><label style="display:block;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px">Occasion</label>'
          +'<input type="text" id="new-holiday-name" placeholder="e.g. Independence Day" style="width:100%;height:36px;border:1.5px solid var(--border);border-radius:8px;padding:0 10px;font-size:13px;box-sizing:border-box"/></div>'
        +'<button class="btn-primary" style="height:36px;padding:0 18px" data-onclick="addPublicHoliday">+ Add Holiday</button>'
      +'</div>'
      +'<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">'
        +'<thead><tr style="background:#f5faf7">'
          +'<th style="padding:8px 16px;text-align:left;font-size:10.5px;text-transform:uppercase;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Date</th>'
          +'<th style="padding:8px 16px;text-align:left;font-size:10.5px;text-transform:uppercase;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Occasion</th>'
          +'<th style="padding:8px 16px;text-align:left;font-size:10.5px;text-transform:uppercase;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)"></th>'
        +'</tr></thead><tbody>'+holidayRows+'</tbody></table></div>'
    +'</div>'
    +'<div class="cc">'
      +'<div class="cc-hd"><span class="cc-title">📋 Leave Quotas — '+year+'</span>'
        +'<span style="font-size:11.5px;color:var(--text-muted)">One organisation-wide default (per-person overrides not yet built)</span></div>'
      +'<div style="padding:16px 20px;display:flex;gap:24px;flex-wrap:wrap;align-items:flex-end">'
        +'<div><label style="display:block;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px">Casual Leave (CL) / year</label>'
          +'<input type="number" min="0" id="quota-cl" value="'+quota.casual_leave_days+'" style="height:36px;width:100px;border:1.5px solid var(--border);border-radius:8px;padding:0 10px;font-size:13px"/>'
          +'<div style="font-size:11px;color:var(--text-muted);margin-top:4px">'+clUsed+' day(s) approved so far this year</div></div>'
        +'<div><label style="display:block;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px">Earned Leave (EL) / year</label>'
          +'<input type="number" min="0" id="quota-el" value="'+quota.earned_leave_days+'" style="height:36px;width:100px;border:1.5px solid var(--border);border-radius:8px;padding:0 10px;font-size:13px"/>'
          +'<div style="font-size:11px;color:var(--text-muted);margin-top:4px">'+elUsed+' day(s) approved so far this year</div></div>'
        +'<button class="btn-primary" style="height:36px;padding:0 18px" data-onclick="saveLeaveQuota">Save Quota</button>'
      +'</div>'
      +'<div style="padding:0 20px 16px;font-size:11.5px;color:var(--text-muted)">Medical leave is always available on request regardless of this quota (staff_leaves\' existing "medical" leave type) — CL/EL are the only two counted against an annual allotment.</div>'
    +'</div>';
}

window.addPublicHoliday = async function(){
  const dateEl = document.getElementById('new-holiday-date'), nameEl = document.getElementById('new-holiday-name');
  const holiday_date = dateEl.value, name = (nameEl.value||'').trim();
  if (!holiday_date || !name) { _toast('Enter both a date and an occasion name.', true); return; }
  const { error } = await supabase.from('public_holidays').insert({ tenant_id:tenantId, holiday_date, name, created_by:profile.id });
  if (error) { _toast(safeErrorMessage(error, error.code==='23505' ? 'A holiday is already entered for that date.' : 'Could not add holiday.'), true); return; }
  await logAudit('add_public_holiday', 'public_holidays', null, { holiday_date, name }, { tenantId, userId: profile.id, userName: profile.full_name });
  _toast(name+' added to the holiday calendar.');
  _renderLeaveHolidays();
};

window.deletePublicHoliday = async function(id, name){
  if (!confirm('Remove "'+name+'" from the holiday calendar?')) return;
  const { error } = await supabase.from('public_holidays').delete().eq('id',id).eq('tenant_id',tenantId);
  if (error) { _toast(safeErrorMessage(error, 'Could not remove holiday.'), true); return; }
  await logAudit('delete_public_holiday', 'public_holidays', id, { name }, { tenantId, userId: profile.id, userName: profile.full_name });
  _toast('Holiday removed.');
  _renderLeaveHolidays();
};

window.saveLeaveQuota = async function(){
  const cl = parseInt(document.getElementById('quota-cl').value, 10);
  const el = parseInt(document.getElementById('quota-el').value, 10);
  if (!(cl>=0) || !(el>=0)) { _toast('Enter valid CL/EL day counts.', true); return; }
  const year = new Date().getFullYear();
  const { error } = _currentQuotaId
    ? await supabase.from('leave_quotas').update({ casual_leave_days:cl, earned_leave_days:el }).eq('id', _currentQuotaId).eq('tenant_id', tenantId)
    : await supabase.from('leave_quotas').insert({ tenant_id:tenantId, profile_id:null, effective_year:year, casual_leave_days:cl, earned_leave_days:el, created_by:profile.id });
  if (error) { _toast(safeErrorMessage(error, 'Could not save quota.'), true); return; }
  await logAudit('save_leave_quota', 'leave_quotas', _currentQuotaId, { year, casual_leave_days:cl, earned_leave_days:el }, { tenantId, userId: profile.id, userName: profile.full_name });
  _toast('Leave quota saved for '+year+'.');
  _renderLeaveHolidays();
};

// Debounced so a burst of realtime events (e.g. bulk staff/bed edits) triggers one recompute,
// not one per row changed.
let _ncismBadgeDebounce = null;
function _refreshNcismBadgeDebounced(){
  clearTimeout(_ncismBadgeDebounce);
  _ncismBadgeDebounce = setTimeout(async () => {
    const gap = await _computeNcismComplianceGap();
    _setBadge('hr-tab-ncism-badge', gap||0);
  }, 600);
}

// Realtime — Session 134: any change to staff assignment, bed counts, or department
// setup can move the compliance gap, so the HR sub-nav's badge stays live without the
// admin needing to reopen HR or click into NCISM Requirements. Bound once per page load
// (module-level channels, same fire-and-forget pattern as lab.js/doctor.js's live feeds
// elsewhere in this codebase — never unsubscribed, matches this page's own lifetime).
// Login Access tab badge — Session 134 follow-up: this one was only ever refreshed by
// loadHR() (page/section load) and window.loadStaffAccess()'s own approve/reject handlers,
// unlike NCISM Requirements/Approvals below, which both got a real subscription from the
// start. A signup approved/rejected from a different browser tab/session (or the pending
// account itself completing/cancelling signup) never reached this one without a manual
// reload. profiles is already a publication member (added just above for the NCISM badge),
// so this needed a handler, not another ALTER PUBLICATION.
let _accessBadgeDebounce = null;
function _refreshAccessBadgeDebounced(){
  clearTimeout(_accessBadgeDebounce);
  _accessBadgeDebounce = setTimeout(async () => {
    const { count } = await supabase.from('profiles').select('id', { count:'exact', head:true })
      .eq('tenant_id', tenantId).eq('status', 'pending_approval');
    _setBadge('hr-tab-access-badge', count||0);
  }, 600);
}

// Organisation Staff tab badge — same trigger set as the NCISM compliance badge (a
// designation/department/bed change can create or clear a surplus just as easily as a gap).
// Session 165: renamed from _refreshExtraBadgeDebounced when the "Extra Staff" tab was retired
// (this is the exact same live-badge mechanism, just pointed at the superset tab that replaced
// it -- carrying this over deliberately, since dropping it would have silently lost real-time
// badge updates as a side effect of the retirement, not just the tab itself).
let _orgStaffBadgeDebounce = null;
function _refreshOrgStaffBadgeDebounced(){
  clearTimeout(_orgStaffBadgeDebounce);
  _orgStaffBadgeDebounce = setTimeout(async () => {
    const data = await _fetchOrganisationStaffList();
    _setBadge('hr-tab-orgstaff-badge', data ? data.list.reduce((s,r)=>s+r.extra,0) : 0);
  }, 600);
}

// Session 135 -- was a single 'ncism-badge-live' channel with 7 chained .on()
// filters across 3 tables. Confirmed live (same methodology that caught the
// identical bug in doctor.js's subscribeRealtime()) that Supabase Realtime on
// this project silently drops delivery when multiple *different* tables'
// postgres_changes filters are bundled onto one channel -- the channel
// subscribes "ok" with valid ids for every filter, but events never arrive.
// Fixed by using one channel per table (matching every other working realtime
// subscription in this codebase), consolidating each table's multiple
// callbacks into one handler instead of one .on() per callback.
supabase.channel('profiles-badge-live')
  .on('postgres_changes', { event:'*', schema:'public', table:'profiles', filter:`tenant_id=eq.${tenantId}` }, () => {
    _refreshNcismBadgeDebounced();
    _refreshAccessBadgeDebounced();
    _refreshOrgStaffBadgeDebounced();
  })
  .subscribe();

supabase.channel('beds-badge-live')
  .on('postgres_changes', { event:'*', schema:'public', table:'beds', filter:`tenant_id=eq.${tenantId}` }, () => {
    _refreshNcismBadgeDebounced();
    _refreshOrgStaffBadgeDebounced();
  })
  .subscribe();

supabase.channel('departments-badge-live')
  .on('postgres_changes', { event:'*', schema:'public', table:'departments', filter:`tenant_id=eq.${tenantId}` }, () => {
    _refreshNcismBadgeDebounced();
    _refreshOrgStaffBadgeDebounced();
  })
  .subscribe();

// Same live-badge pattern for the ⚖️ Approvals tab's pending-count badge. Session 219: also
// refreshes the combined sidebar badge, so a brand-new request (e.g. a therapist duty-roster
// cycle/shift-times change) alerts the sidebar the moment it's submitted, not just the sub-tab.
let _approvalsBadgeDebounce = null;
function _refreshApprovalsBadgeDebounced(){
  clearTimeout(_approvalsBadgeDebounce);
  _approvalsBadgeDebounce = setTimeout(async () => {
    _setBadge('hr-tab-decisions-badge', await _computePendingApprovalsCount());
    _refreshHrSidebarBadge();
  }, 600);
}
supabase.channel('approvals-badge-live')
  .on('postgres_changes', { event:'*', schema:'public', table:'pending_approvals', filter:`tenant_id=eq.${tenantId}` }, _refreshApprovalsBadgeDebounced)
  .subscribe();

window.seedHrOrgStructure = async function(){
  if(!confirm('This creates the missing HR department rows (Administration, Finance, OPD, IPD, Atyayika / Emergency, Labour Room, Kriyakalpa, Diet / Pathya, Physiotherapy, Diagnostics, Pharmacy, House Keeping, Laundry, Security) and re-parents existing OPD departments under the new "OPD" umbrella + Operation Theatre + Medical In-Patients + Surgical In-Patients under "IPD". Safe to run more than once. Staff currently assigned to the generic "IPD" department will need to be individually reassigned to Medical or Surgical In-Patients afterward. Continue?')) return;

  const {data:rawDepts, error:fetchErr} = await supabase.from('departments')
    .select('id,name,ncism_code,category,parent_department_id').eq('tenant_id',tenantId);
  if(fetchErr){ _toast('Could not load departments: '+fetchErr.message,true); return; }
  const existing = rawDepts||[];
  const byKey = {}; existing.forEach(d=>{ const k=_deptKey(d); if(k) byKey[k]=d; });

  // 1) Top-level rows that don't exist yet (Panchakarma/Yoga & Wellness already exist as real NCISM depts)
  const topToCreate = ORG_TREE_DEF.filter(def=>!byKey[def.key] && !ORG_EXISTING_NCISM[def.key]);
  if(topToCreate.length){
    const rows = topToCreate.map(def=>({tenant_id:tenantId, name:def.label, category:def.key, is_active:true}));
    const {data:inserted, error} = await supabase.from('departments').insert(rows)
      .select('id,name,ncism_code,category,parent_department_id');
    if(error){ _toast(safeErrorMessage(error,'Seed failed.'),true); return; }
    (inserted||[]).forEach(d=>{ byKey[d.category]=d; existing.push(d); });
  }

  // 2) Child rows, now that their parents exist
  const childToCreate = ORG_CHILD_DEFS.filter(def=>!byKey[def.key]);
  if(childToCreate.length){
    const rows = childToCreate.map(def=>({
      tenant_id:tenantId, name:def.label, category:def.key,
      parent_department_id: byKey[def.parent]?.id || null, is_active:true,
    }));
    const {data:inserted, error} = await supabase.from('departments').insert(rows)
      .select('id,name,ncism_code,category,parent_department_id');
    if(error){ _toast(safeErrorMessage(error,'Seed failed.'),true); return; }
    (inserted||[]).forEach(d=>{ byKey[d.category]=d; existing.push(d); });
  }

  // 2b) Re-parent any child rows that already existed with the wrong parent (e.g. created
  // before their real parent could be resolved — self-heals on re-run rather than staying orphaned)
  for(const def of ORG_CHILD_DEFS){
    const child=byKey[def.key], parent=byKey[def.parent];
    if(child && parent && child.parent_department_id!==parent.id){
      await supabase.from('departments').update({parent_department_id:parent.id}).eq('id',child.id);
      child.parent_department_id=parent.id;
    }
  }

  // 3) Re-parent existing OPD-clinical departments under the new OPD umbrella
  const opdParent = byKey['OPD_PARENT'];
  if(opdParent){
    const nestCodes = [...OPD_CHILD_NCISM_CODES, OPD_SCREENING_CODE];
    const toReparent = existing.filter(d=>d.ncism_code && nestCodes.includes(d.ncism_code) && !d.parent_department_id);
    for(const d of toReparent){
      await supabase.from('departments').update({parent_department_id:opdParent.id}).eq('id',d.id);
    }
  }

  _toast('HR org structure seeded.');
  if(document.getElementById('hr-ncism-panel').style.display!=='none') _renderNcismStaffing();
  if(document.getElementById('hr-dept-panel').style.display!=='none') _renderDeptStaff();
};

// Ladder rows are re-registered on every _renderNcismStaffing() call so the
// Invite button's data-onclick index always resolves against the latest render
// (whole-row objects can't safely round-trip through a data-* attribute).
let _ladderRowRegistry = [];
// Same per-render lifetime as _ladderRowRegistry — backs the "🔗 N pending" chip so a
// previously generated invite link can be re-copied without re-entering candidate details
// (Session 113: closing the invite modal after "Generate Link" had no way back to that token).
let _pendingInviteRegistry = [];
// Session 366 (TODO §351): the open positions of the ladder (required minus filled), for the bulk-invite CSV template
let _ladderGapRows = [];
function _defaultInviteRole(desig) {
  return DESIG_REQUIRED_ROLE[desig] || (DESIG_NO_DEFAULT_ROLE.includes(desig) ? '' : (DESIG_ROLE_DEFAULT[desig] || 'doctor'));
}

async function _renderNcismStaffing() {
  const wrap = document.getElementById('ncism-staff-table-wrap');
  // Preserve whichever zones were expanded (and the scroll position) across a re-render --
  // this function re-runs after every invite/revoke/seed action while the admin is mid-way
  // through a specific department's ladder, and a full innerHTML rebuild used to silently
  // collapse everything back to closed, forcing them to re-find their place (Session 134).
  const openZoneKeys = new Set([...wrap.querySelectorAll('.ncism-zs.z-open')].map(el=>el.dataset.zoneKey).filter(Boolean));
  const scrollY = window.scrollY;
  wrap.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div>';
  _ladderRowRegistry = [];
  _pendingInviteRegistry = [];
  _ladderGapRows = [];

  const [{ data:tRow }, { data:rawStaff }, { data:depts }, { data:pgDepts }, { data:invites }, { data:opds }, { data:bedsRows }] = await Promise.all([
    supabase.from('tenants').select('ug_intake,type,pg_student_strength').eq('id',tenantId).single(),
    supabase.from('profiles').select('id,full_name,designation,department_id').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('departments').select('id,name,ncism_code,category,parent_department_id,is_pg_dept,pg_seats_sanctioned').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('departments').select('id,name,ncism_code,pg_seats_sanctioned').eq('tenant_id',tenantId).eq('is_pg_dept',true),
    supabase.from('position_invites').select('id,department_id,designation,phone,email,candidate_name,token,expires_at,last_sent_at,send_count').eq('tenant_id',tenantId).eq('status','pending'),
    supabase.from('opds').select('id,name,ncism_code').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('beds').select('department_id').eq('tenant_id',tenantId),
  ]);
  const bedTotals = _computeIpdBedTotals(depts, bedsRows);

  // Pending invites grouped by "deptId|designation" for the ladder's per-row chip
  const invitesByRow = {};
  (invites||[]).forEach(inv => {
    const k = (inv.department_id||'__none__')+'|'+inv.designation;
    (invitesByRow[k] = invitesByRow[k]||[]).push(inv);
  });

  // Schedule I faculty ladder is a teaching-institution obligation — it never applies to a
  // pk_center/hospital, regardless of whether ug_intake happens to be set on the tenant row
  // (found live on Srishti Ayurveda: a real pk_center with ug_intake=60 left over from early
  // testing, which was rendering this whole panel incorrectly before this gate was added).
  if (!isNCISMType(tRow?.type)) {
    wrap.innerHTML = '<div class="empty"><div class="empty-ico">ℹ</div><div class="empty-ttl">NCISM Staffing Compliance only applies to Teaching Hospital / College tenants — this organisation is registered as "'+_esc(tRow?.type||'unknown')+'".</div></div>';
    return;
  }
  const ugRaw = tRow?.ug_intake || 0;
  const ug = [60,100,150,200].includes(ugRaw) ? ugRaw : (ugRaw>=150?150:ugRaw>=100?100:ugRaw>0?60:0);
  if (!ug) {
    wrap.innerHTML = '<div class="empty"><div class="empty-ico">ℹ</div><div class="empty-ttl">NCISM staffing requirements apply to Teaching Hospitals and Colleges with UG intake configured.</div></div>';
    return;
  }

  const byDesig = {};
  (rawStaff||[]).forEach(s => { if(s.designation) byDesig[s.designation]=(byDesig[s.designation]||0)+1; });
  const cntD = keys => keys.reduce((s,k)=>s+(byDesig[k]||0),0);
  const pgList = pgDepts || [];

  // Per-department staff pool, for the new department-wise ladder view below
  const byDept={};
  (rawStaff||[]).forEach(s=>{ if(!s.department_id) return; (byDept[s.department_id]=byDept[s.department_id]||[]).push(s); });
  const cntDeptD=(deptId,keys)=>(byDept[deptId]||[]).filter(s=>(keys||[]).includes(s.designation)).length;

  // Faculty (Schedule I) — clinDepts = however many Schedule-I teaching depts are actually configured
  const facTotal=_scheduleIFacultyTotal(depts, ug);
  const clinDepts=facTotal.count;
  const FAC_UG={p:facTotal.p, a:facTotal.a, b:facTotal.b};
  const facReq=FAC_UG.p+FAC_UG.a+FAC_UG.b;
  // Session 383 (owner, rehearsal 9 Nov): counted the SAME way as the summary above (a position AND a department) -- only faculty posted
  // to a Schedule I teaching department count; a Professor with no department (or in Administration) used to count here but not above
  const facDeptIds=new Set((depts||[]).filter(d=>d.ncism_code && SCHEDULE_I_CODES.includes(d.ncism_code)).map(d=>d.id));
  const facAct=(rawStaff||[]).filter(s=>['professor','hod','associate_professor','assistant_professor'].includes(s.designation) && facDeptIds.has(s.department_id)).length;
  const facGap=Math.max(0,facReq-facAct);

  // Zone abbreviations for “Where Required” column
  const ZA={'Administration':'Admin','Finance & Accounts':'Finance','Reception & MRD':'Reception',
    'OPD Nursing':'OPD Nsg','Pharmacy':'Pharmacy','Diagnostics':'Diagnostics',
    'Medical IPD':'Med IPD','Surgical IPD':'Surg IPD','Panchakarma':'PK',
    'Operation Theatre':'OT','Labour Room':'LR','Kriyakalpa':'Kriyakalpa',
    'Physiotherapy':'Physio','Yoga & Wellness':'Yoga','Diet / Pathya':'Diet','CSSD':'CSSD'};
  // Session 160: keyZones/ugReqForGroup (the old per-key requirement + zone-list derivation)
  // replaced by _designationRollup() -- ONE canonical per-designation computation shared with
  // the Staffing Plan tab and the Statistics checklist, instead of three independently
  // hand-rolled copies of essentially the same NCISM_XX_ROWS walk. See that function's own
  // comment (ncismStaffCompliance.js) for the full reasoning -- it's what closes off the bug
  // class that let Dark Room Assistant (this table) and Finance Manager (Staffing Plan) each
  // silently vanish from one specific view while staying correct everywhere else.
  const rollupRows = _designationRollup(ug, pgList, bedTotals, facTotal);

  // Department tree — shared with 🏥 Dept. Staff and Departments (same order, same OPD rows,
  // sourced from the real opds table — see buildDeptTree/_buildOpdChildren).
  const tree=buildDeptTree(depts||[], opds||[]);

  // Grand compliance — shared pure function (_computeGrandCompliance) also backs the HR
  // sub-nav's "NCISM Requirements" tab badge, so the two can never disagree.
  const {grandReq, grandMet} = _computeGrandCompliance(tree, ug, bedTotals, cntDeptD);
  _setBadge('hr-tab-ncism-badge', Math.max(0,grandReq-grandMet));

  // Session 136 -- shared summary banner (Required/Recruited capped, Extra Staff called out
  // separately, true org headcount shown) inserted at the top of this tab; same data
  // _collectStaffClassification already computes for the Extra Staff tab, reused here so the
  // two can't disagree either. Session 163: switched from the bare _collectExtraStaff/
  // _collectUntrackedStaff pair to the canonical reclassifying wrapper -- see that function's
  // own comment for why (genuine hospital-wide surplus, e.g. a 22nd Staff Nurse when every real
  // department seat is already filled, now counts as Extra everywhere, not just in the quieter
  // "Who, and why?" list).
  const deptNameById={}; (depts||[]).forEach(d=>{ deptNameById[d.id]=d.name; });
  const { extraList, untrackedList } = _collectStaffClassification(tree, ug, bedTotals, byDept, rawStaff, deptNameById);
  // Session 153 follow-up: was unfiltered by is_active -- terminated accounts are still real
// profiles rows, so "Total Staff" kept counting them even though every other number on this
// banner (Recruited/Extra) correctly excludes them once Terminate started being used for real.
// Filtering here makes "Total Staff" mean "currently employed" (what Terminate is actually for),
// so Total = Recruited + Extra + outside-tracking holds again instead of silently drifting.
const totalOrgStaff = (await _count('profiles',[['tenant_id',tenantId],['is_active',true]])) ?? '—';   // 399d-P (T23): a failed read shows —
  // Session 161: enableDeputeAction:true is safe here (and on the other HR-section summary
  // banner) because both only ever render after loadHR() has already populated
  // _deptSelOptsHtml -- both are HR sub-tabs, reached via _hrSub(), which loadHR() always runs
  // before. _renderNcismChecklist (Statistics page) deliberately omits this -- it's a separate
  // top-level section a user can land on without ever visiting HR, so _deptSelOptsHtml isn't
  // guaranteed populated there.
  const summaryBannerHtml = _renderComplianceSummaryBanner({grandReq, grandMet, extraList, totalOrgStaff, untrackedList, enableDeputeAction:true});

  // ── Summary table (designation-wise totals across ALL zones) ─────────
  // Session 160: rewritten around rollupRows (_designationRollup) + ROLLUP_SECTIONS -- see
  // both those definitions' comments for the full reasoning. claimedKeys guarantees every
  // rollup key is rendered in EXACTLY ONE row: a key can never be double-counted by an
  // accidental duplicate listing across two ROLLUP_SECTIONS groups (it's silently skipped on
  // the second attempt, which would show up as a suspiciously smaller number -- an honest,
  // visible symptom -- rather than a silently inflated total), and any key nobody's listed at
  // all still renders via the fallback pass below instead of vanishing.
  const rollupByKey = new Map(rollupRows.map(r=>[r.key,r]));
  const claimedKeys = new Set();
  function rollupGroupHtml(label, keys){
    const members = keys.filter(k=>!claimedKeys.has(k)).map(k=>rollupByKey.get(k)).filter(Boolean);
    members.forEach(r=>claimedKeys.add(r.key));
    if(!members.length) return '';
    if(members.some(r=>r.facultyHeld)){
      return '<tr><td style="padding:5px 12px 5px 20px;font-size:12.5px;border-bottom:1px solid #f0f4f2">'+_esc(label)+'</td>'
        +'<td colspan="6" style="padding:5px 12px;font-size:11px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">Typically held concurrently by an existing faculty member — not counted separately in totals</td></tr>';
    }
    const soloFaculty = members.length===1 && ['professor','associate_professor','assistant_professor'].includes(members[0].key);
    const soloPgOnly = members.length===1 && members[0].pgOnly;
    const ugR = members.reduce((s,r)=>s+r.ugTotal,0);
    const pgA = members.reduce((s,r)=>s+r.pgAddon,0);
    const total = ugR+pgA;
    if(soloPgOnly && pgList.length===0){
      return '<tr><td style="padding:5px 12px 5px 20px;font-size:12.5px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">'+_esc(label)+'</td>'
        +'<td colspan="6" style="padding:5px 12px;font-size:11px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">Not applicable — no PG departments configured</td></tr>';
    }
    const altKeys=[...new Set(members.flatMap(r=>[...r.altKeys]))];
    const rec=cntD(altKeys), gap=Math.max(0,total-rec);
    const {color:rc, icon:si, title:recTitle} = _rowStatusInfo(altKeys, rec, total, extraList, untrackedList);
    let zs;
    if(soloFaculty) zs='Schedule I ('+clinDepts+' clinical depts)';
    else if(soloPgOnly) zs='PG depts only';
    else zs=[...new Set(members.flatMap(r=>[...r.zones].map(z=>ZA[z]||z)))].join(' + ')||'—';
    return '<tr>'
      +'<td style="padding:5px 12px 5px 20px;font-size:12.5px;border-bottom:1px solid #f0f4f2">'+_esc(label)+'</td>'
      +'<td style="padding:5px 10px;font-size:11px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">'+_esc(zs)+'</td>'
      +'<td style="padding:5px 10px;text-align:center;font-weight:600;border-bottom:1px solid #f0f4f2">'+(total>0?ugR:'—')+'</td>'
      +'<td style="padding:5px 10px;text-align:center;color:#c9902a;border-bottom:1px solid #f0f4f2">'+(pgA>0?'+'+pgA:'—')+'</td>'
      +'<td style="padding:5px 10px;text-align:center;font-weight:700;border-bottom:1px solid #f0f4f2">'+(total||'—')+'</td>'
      +'<td'+(recTitle?' title="'+_esc(recTitle)+'"':'')+' style="padding:5px 10px;text-align:center;color:'+rc+';font-weight:700;border-bottom:1px solid #f0f4f2'+(recTitle?';cursor:help;text-decoration:underline dotted':'')+'">'+rec+(recTitle?' <span style="font-size:10px">ℹ️</span>':'')+'</td>'
      +'<td style="padding:5px 10px;text-align:center;border-bottom:1px solid #f0f4f2">'+si+(gap>0?' <span style="font-size:11px;color:#c0392b">−'+gap+'</span>':'')+'</td>'
      +'</tr>';
  }

  let sumRows='';
  ROLLUP_SECTIONS.forEach(({s,groups})=>{
    let sectionHtml='';
    groups.forEach(({l,keys})=>{ sectionHtml+=rollupGroupHtml(l,keys); });
    if(sectionHtml){
      sumRows+='<tr style="background:#f0faf5"><td colspan="7" style="padding:6px 14px;font-size:11px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.5px">'+_esc(s)+'</td></tr>'+sectionHtml;
    }
  });
  // Session 160: any designation NCISM_XX_ROWS mandates that ROLLUP_SECTIONS hasn't been told
  // how to group/label yet still renders here, standalone, under its own DESIG_MAP label --
  // instead of silently vanishing the way Dark Room Assistant did before this rewrite. The
  // only way a real requirement can go missing from this table now is a bug in
  // _designationRollup() itself, not a forgotten second list entry.
  const leftoverHtml = rollupRows.filter(r=>!claimedKeys.has(r.key)).map(r=>rollupGroupHtml(r.label,[r.key])).join('');
  if(leftoverHtml){
    sumRows+='<tr style="background:#fff8e6"><td colspan="7" style="padding:6px 14px;font-size:11px;font-weight:700;color:#8a6512;text-transform:uppercase;letter-spacing:.5px">⚠️ Not Yet Grouped — recently added to Schedule XX, still counted below and in the Grand Total</td></tr>'+leftoverHtml;
  }
  // Grand total row — Session 136: was its own independently-summed gtUG/gtPG/gtTotal/gtRec
  // (via ugReqForGroup/cntD across NCISM_SUM_GRPS), which is a DIFFERENT computation from
  // _computeGrandCompliance's department-tree total above (that one only counts departments
  // actually configured for this tenant; this one always summed the full NCISM_XX_ROWS table
  // regardless). For a fully-seeded tenant they happen to agree, but showing two independently-
  // computed "grand totals" on the same tab is exactly the confusion Dr. Venkatesh asked to
  // eliminate -- so this row now just displays the same canonical grandReq/grandMet the summary
  // banner above and the top pill/badge already use, instead of recomputing its own. No UG/PG
  // split at this row (grandReq/grandMet don't track that split) -- the per-designation rows
  // above still show their own UG/PG breakdown.
  const gtTotal=grandReq, gtRec=Math.min(grandMet,grandReq);
  const gtGap=Math.max(0,gtTotal-gtRec);
  const gtPct=gtTotal>0?Math.round(gtRec/gtTotal*100):100;
  const gtC=gtPct>=80?'#2d7a4f':gtPct>=50?'#c9902a':'#c0392b';
  const gtRow='<tr style="background:#1a4a2e;color:#fff">'
    +'<td style="padding:8px 12px 8px 14px;font-weight:700;font-size:13px" colspan="2">GRAND TOTAL — All NCISM-Mandated Positions</td>'
    +'<td style="padding:8px 10px;text-align:center;font-weight:700">—</td>'
    +'<td style="padding:8px 10px;text-align:center;font-weight:700">—</td>'
    +'<td style="padding:8px 10px;text-align:center;font-weight:700;font-size:15px">'+gtTotal+'</td>'
    +'<td style="padding:8px 10px;text-align:center;font-weight:700;font-size:15px">'+gtRec+'</td>'
    +'<td style="padding:8px 10px;text-align:center;font-weight:700"><span style="background:'+gtC+'44;color:#fff;border:1px solid '+gtC+'88;padding:2px 10px;border-radius:10px">'+gtPct+'%</span>'+(gtGap>0?' <span style="font-size:12px;color:#fca5a5">−'+gtGap+'</span>':'')+'</td>'
    +'</tr>';
  const sumTH='<th style="padding:7px 10px;text-align:center;font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">';
  const sumTableHtml='<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">'
    +'<thead><tr style="background:#f5faf7">'
    +'<th style="padding:7px 12px 7px 20px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Staff Designation</th>'
    +'<th style="padding:7px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Where Required</th>'
    +sumTH+'UG Reqd</th>'+sumTH+'PG Add-on</th>'+sumTH+'Total Needed</th>'+sumTH+'Recruited</th>'+sumTH+'Status</th>'
    +'</tr></thead><tbody>'+sumRows+'</tbody>'
    +'<tfoot>'+gtRow+'</tfoot></table></div>';

  // ── Department-wise requirement ladder — same 12-section tree as 🏥 Dept. Staff ──
  // Optional Schedule XX rows (dark room assistant, Panchakarma prep-room cook) — real
  // per the source table but conditional/situational, so never counted as a compliance
  // gap. Rendered as a muted "add if your hospital needs this" note with its own Invite
  // button, reusing the same registry/handler as the mandatory ladder rows above it.
  function optionalRowsHtml(dept, optional){
    if(!optional.length) return '';
    const items=optional.map(row=>{
      const a=cntDeptD(dept.id,row.keys);
      const rowIdx=_ladderRowRegistry.push({deptId:dept.id, deptName:dept.name, keys:row.keys, label:row.label})-1;
      const invKey=dept.id+'|'+row.keys[0];
      const pending=invitesByRow[invKey]||[];
      const pendIdx=pending.length?_pendingInviteRegistry.push({label:row.label, pending})-1:-1;
      const inviteBtn='<button data-onclick="openPositionInvite" data-onclick-a0="'+rowIdx+'" style="height:22px;padding:0 9px;font-size:10.5px;background:transparent;color:var(--green-deep);border:1px solid var(--green-deep);border-radius:6px;cursor:pointer;white-space:nowrap">+ Add if needed</button>'
        +(pending.length?' <button data-onclick="viewPendingInvites" data-onclick-a0="'+pendIdx+'" style="height:22px;padding:0 8px;font-size:10.5px;color:#7a5a10;background:#fff8e6;border:1px solid #e8d5a0;border-radius:6px;cursor:pointer;white-space:nowrap">🔗 '+pending.length+' pending</button>':'');
      const optDutyDesc=DESIG_MAP[row.keys[0]]?.d||'';
      const optLabelHtml=optDutyDesc
        ? '<span title="'+_esc(optDutyDesc)+'" style="border-bottom:1px dotted var(--text-muted);cursor:help">'+_esc(row.label)+'</span>'
        : _esc(row.label);
      return '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:5px 16px;font-size:12px;color:var(--text-muted)">'
        +'<span>'+optLabelHtml+' <span style="font-size:10.5px;color:var(--text-muted)">('+_esc(row.ref)+', suggested '+row.count+')</span>'
        +(a?' — <strong style="color:var(--green-deep)">'+a+'</strong> currently assigned':'')+'</span>'
        +inviteBtn+'</div>';
    }).join('');
    return '<div style="background:#fafafa;border-top:1px dashed var(--border);margin-top:2px">'
      +'<div style="padding:6px 16px 2px;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted)">Optional — not NCISM-mandated, add only if your hospital needs it</div>'
      +items+'</div>';
  }

  function ladderTableHtml(dept){
    const req=deptRequirement(dept,ug,bedTotals);
    if(!req.mandated){
      const actual=(byDept[dept.id]||[]).length;
      return '<div style="padding:6px 16px 10px;font-size:12px;color:var(--text-muted)">Not NCISM-mandated — tracked for operational completeness. <strong>'+actual+'</strong> active staff currently assigned.</div>'
        +optionalRowsHtml(dept, req.optional);
    }
    // Sub-section headers — only shown when a department's ladder actually merges rows from
    // more than one NCISM_XX_ROWS zone (e.g. IPD_PARENT holds both Medical + Surgical rows,
    // which otherwise look like duplicate "Nursing Staff"/"Ayah" lines with no indication
    // of which section each belongs to).
    const distinctZones=new Set(req.ladder.map(r=>r.zone));
    let prevZone=null;
    const trs=req.ladder.map(row=>{
      const a=cntDeptD(dept.id,row.keys), gap=Math.max(0,row.count-a);
      // Session 383 (owner, rehearsal 9 Nov): the readable department name (the real department this ladder row belongs to -- an OPD
      // sub-section card carries its department's id), never the NCISM code; the upload accepts both
      if (gap > 0) _ladderGapRows.push({ department: (depts || []).find(d => d.id === dept.id)?.name || '',   /* not a real department (e.g. the Screening OPD card) -> none */ designation: row.keys[0], role: _defaultInviteRole(row.keys[0]), count: gap });
      // Session 134: surplus above the NCISM minimum isn't itself a problem, but it's easy
      // to mistake for a data-entry mistake (found live: Dr. Venkatesh spotted a Swasthavritta
      // Assistant Professor showing 2 recruited against 1 required and wasn't sure if that
      // was intentional or an error). Flag it visibly here instead of leaving it silently ✅.
      const extra=Math.max(0,a-row.count);
      const rc=a>=row.count?'#2d7a4f':a>0?'#c9902a':'#c0392b';
      const si=a>=row.count?'✅':a>0?'⚠️':'❌';
      const rowIdx=_ladderRowRegistry.push({deptId:dept.id, deptName:dept.name, keys:row.keys, label:row.label})-1;
      const invKey=dept.id+'|'+row.keys[0];
      const pending=invitesByRow[invKey]||[];
      const pendIdx=pending.length?_pendingInviteRegistry.push({label:row.label, pending})-1:-1;
      const inviteCell = gap>0
        ? '<button data-onclick="openPositionInvite" data-onclick-a0="'+rowIdx+'" style="height:24px;padding:0 10px;font-size:11px;background:var(--green-deep);color:#fff;border:none;border-radius:6px;cursor:pointer;white-space:nowrap">+ Invite</button>'
          +(pending.length?' <button data-onclick="viewPendingInvites" data-onclick-a0="'+pendIdx+'" style="height:24px;padding:0 8px;font-size:10.5px;color:#7a5a10;background:#fff8e6;border:1px solid #e8d5a0;border-radius:6px;cursor:pointer;white-space:nowrap">🔗 '+pending.length+' pending</button>':'')
        : '<button data-onclick="openPositionInvite" data-onclick-a0="'+rowIdx+'" title="Above the NCISM minimum -- counted as extra" style="height:24px;padding:0 9px;font-size:10.5px;background:transparent;color:var(--green-deep);border:1px solid var(--green-deep);border-radius:6px;cursor:pointer;white-space:nowrap">+ Invite extra</button>'
          +(pending.length?' <button data-onclick="viewPendingInvites" data-onclick-a0="'+pendIdx+'" style="height:24px;padding:0 8px;font-size:10.5px;color:#7a5a10;background:#fff8e6;border:1px solid #e8d5a0;border-radius:6px;cursor:pointer;white-space:nowrap">🔗 '+pending.length+' pending</button>':'');
      let sectionHeader='';
      if(distinctZones.size>1 && row.zone!==prevZone){
        prevZone=row.zone;
        sectionHeader='<tr><td colspan="6" style="padding:7px 12px 5px 16px;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--green-deep);background:#f0faf5;border-bottom:1px solid #f0f4f2">'+_esc(ZONE_SECTION_LABEL[row.zone]||row.zone)+'</td></tr>';
      }
      const dutyDesc=DESIG_MAP[row.keys[0]]?.d||'';
      const labelHtml=dutyDesc
        ? '<span title="'+_esc(dutyDesc)+'" style="border-bottom:1px dotted var(--text-muted);cursor:help">'+_esc(row.label)+'</span>'
        : _esc(row.label);
      const extraBg=extra>0?' style="background:#fdf6e3"':'';
      return sectionHeader+'<tr'+extraBg+'>'
        +'<td style="padding:6px 12px 6px 16px;font-size:12.5px;border-bottom:1px solid #f0f4f2">'+labelHtml
          +(row.facultyHeld?'<br><span style="font-size:10px;font-weight:400;color:var(--text-muted)">Typically held concurrently by an existing faculty member — not counted in section/hospital totals</span>':'')+'</td>'
        +'<td style="padding:6px 10px;text-align:center;font-size:11px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">'+_esc(row.ref)+'</td>'
        +'<td style="padding:6px 10px;text-align:center;font-weight:600;border-bottom:1px solid #f0f4f2">'+row.count+'</td>'
        +'<td style="padding:6px 10px;text-align:center;color:'+rc+';font-weight:600;border-bottom:1px solid #f0f4f2">'+a+'</td>'
        +'<td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f0f4f2">'+si+(gap>0?' <span style="font-size:11px;color:#c0392b">−'+gap+'</span>':'')+(extra>0?' <span style="font-size:11px;color:#a66a00;font-weight:700" title="More staff hold this designation in this department than Schedule XX requires">+'+extra+' extra</span>':'')+'</td>'
        +'<td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f0f4f2">'+inviteCell+'</td>'
        +'</tr>';
    }).join('');
    return '<table style="width:100%;border-collapse:collapse">'
      +'<thead><tr style="background:#f5faf7">'
      +'<th style="padding:5px 12px 5px 16px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Position</th>'
      +'<th style="padding:5px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Ref</th>'
      +'<th style="padding:5px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Required</th>'
      +'<th style="padding:5px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Actual</th>'
      +'<th style="padding:5px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Status</th>'
      +'<th style="padding:5px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Invite</th>'
      +'</tr></thead><tbody>'+trs+'</tbody></table>'
      +optionalRowsHtml(dept, req.optional);
  }

  const deptTreeHtml=tree.map(node=>{
    const {def,dept,children}=node;
    if(!dept){
      return '<div class="ncism-zs" style="opacity:.6" data-zone-key="'+_esc(def.key)+'">'
        +'<div class="ncism-zh" style="cursor:default">'
        +'<span style="font-weight:600;font-size:13px">'+def.icon+' '+_esc(def.label)+'</span>'
        +'<span style="font-size:11px;color:var(--text-muted)">Not yet configured</span></div></div>';
    }
    const roll=sectionRollup(node,ug,byDept,bedTotals);
    const pillColor=!roll.mandated?'#6b7280':roll.gap>0?'#c0392b':'#2d7a4f';
    const pillText=!roll.mandated?roll.headcount+' staff (not NCISM-mandated)':'Req '+roll.required+' · Actual '+roll.actual+(roll.gap>0?' · Gap −'+roll.gap:' · ✅ met');

    let body='<div style="padding:8px 0 6px"><div style="font-size:11px;font-weight:700;color:var(--text-muted);margin:0 0 4px 16px">'+_esc(dept.name)+'</div>'+ladderTableHtml(dept)+'</div>';
    children.forEach(c=>{
      const sharedNote=c._sharedWith?'<span style="font-size:10px;font-weight:400;color:var(--text-muted)"> — shared teaching faculty pool with '+_esc(c._sharedWith)+' (NCISM Note 2: ~50% each speciality)</span>':'';
      body+='<div style="margin:6px 0 0 16px;border-left:2px solid var(--border);padding-left:10px">'
        +'<div style="font-size:11px;font-weight:700;color:var(--text-muted);margin-bottom:4px">'+_esc(c.name)+sharedNote+'</div>'
        +ladderTableHtml(c)
        +'</div>';
    });

    return '<div class="ncism-zs" data-zone-key="'+_esc(def.key)+'">'
      +'<div class="ncism-zh ncism-toggle">'
      +'<span style="font-weight:600;font-size:13px">'+def.icon+' '+_esc(def.label)
        +(children.length?' <span style="font-size:11px;font-weight:400;color:var(--text-muted)">('+children.length+' sub-section'+(children.length>1?'s':'')+')</span>':'')
      +'</span>'
      +'<span style="display:flex;align-items:center;gap:8px">'
      +'<span style="background:'+pillColor+'18;color:'+pillColor+';border:1px solid '+pillColor+'55;padding:2px 10px;border-radius:10px;font-size:11px;font-weight:700">'+pillText+'</span>'
      +'<span class="ncism-arr">▼</span>'
      +'</span></div>'
      +'<div class="ncism-zb">'+body+'</div></div>';
  }).join('');

  // ── Assemble ──────────────────────────────────────────────────────────
  wrap.innerHTML =
    '<div style="background:var(--green-deep);color:#fff;border-radius:var(--radius) var(--radius) 0 0;padding:12px 18px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">'
      +'<div><div style="font-weight:600;font-size:14px">NCISM Staffing Compliance — Schedule I + XX</div>'
        +'<div style="font-size:11px;opacity:.75;margin-top:2px">UG Intake: '+ug+' · Department-wise · Active profiles with designation + department assigned</div>'
      +'</div>'
      +'<button type="button" data-onclick="openInviteOne" style="background:#ffffff22;color:#fff;min-height:32px;padding:3px 12px;border-radius:8px;font-size:12px;border:1px solid #ffffff44;cursor:pointer">＋ Invite one person</button>'
    +'</div>'
    +'<div style="padding:14px 16px 0">'+summaryBannerHtml+'</div>'
    +'<div style="padding:10px 16px;background:#f0faf5;border-bottom:1px solid var(--border)">'
      +'<div style="font-size:12px;font-weight:700;color:var(--green-deep);margin-bottom:6px">📋 Faculty Required — Schedule I ('+clinDepts+' teaching depts configured, per Regulation 34 — varies by department, see table below)</div>'
      +'<div style="display:flex;flex-wrap:wrap;gap:20px;font-size:13px;align-items:center">'
        +'<span>Hospital-wide total: <strong>'+facReq+'</strong></span>'
        +'<span>Recruited: <strong style="color:'+(facAct>=facReq?'#2d7a4f':'#c0392b')+'">'+facAct+'</strong> '+(facAct>=facReq?'✅':'⚠️ −'+facGap+' needed')+'</span>'
      +'</div>'
    +'</div>'
    +'<div style="padding:10px 14px;border-bottom:1px solid var(--border)">'
      +'<div style="font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">🏛️ Department-wise Requirement — click a section to expand (Administration → Security)</div>'
      +deptTreeHtml
    +'</div>'
    +'<div style="padding:10px 14px;border-bottom:1px solid var(--border)">'
      +'<div style="font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">📊 Hospital-wide Total — Designation-wise (UG + PG combined, legacy rollup)</div>'
      +sumTableHtml
    +'</div>'
    +_renderComplianceLegend()
    +'<div style="padding:9px 16px;font-size:11px;color:var(--text-muted);background:#fafcfb;display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px">'
      +'<span>* Required/Actual/Gap above is computed per real department (same tree as 🏥 Dept. Staff). Housekeeping/Laundry/Security carry no NCISM-prescribed headcount — actual staff shown for completeness only.</span>'
      +'<a href="ncism-compliance.html" style="color:var(--green-mid);white-space:nowrap">Full NCISM Report →</a>'
    +'</div>';

  // Delegated click handler for section accordions — guard prevents duplicate stacking
  if (!wrap._ncismClickBound) {
    wrap._ncismClickBound = true;
    wrap.addEventListener('click', e => {
      const hdr = e.target.closest('.ncism-toggle');
      if (hdr) hdr.closest('.ncism-zs').classList.toggle('z-open');
    });
  }

  // Re-open whatever was open before this re-render (e.g. after generating an invite);
  // a fresh render with nothing previously open (first load / tab switch) stays all-closed.
  wrap.querySelectorAll('.ncism-zs').forEach(el=>{
    if (openZoneKeys.has(el.dataset.zoneKey)) el.classList.add('z-open');
  });
  window.scrollTo(0, scrollY);
}

// ── Position Invite modal — turn a ladder gap into a shareable join link ──
// Session 116 correction: Designation is locked to the exact ladder row clicked
// (no dropdown, no widening to the rest of the department -- Dr. Venkatesh's
// explicit call after trying the widened version). HMS Login Role goes the
// OTHER way -- it's now a real dropdown of every assignable system role,
// deliberately reopening what Session 111 had locked down, because one
// designation can legitimately need different login access on different staff
// (e.g. a Deputy Medical Superintendent who should get dept_admin access
// instead of the plain doctor default). DESIG_ROLE_DEFAULT still supplies the
// pre-selected default so the common case needs no extra click.
// Session 362 (TODO §312): + office_staff (the server's three lists of roles that may be given: signup / invite / Change role)
const INVITE_ROLES = ['doctor','trainee_doctor','receptionist','pharmacist','nurse','nurse_manager','lab_tech',
  'therapist','accountant','cashier','finance_manager','student','diet_staff','mrd_staff','office_staff','store_keeper','dept_admin'];   // Session 386c: + store_keeper

// Apex admin-zone designations whose dept_admin option shows their own title
// (e.g. "Medical Director (Dean/Principal/Director)") instead of the generic
// "Dept. Admin" label -- same underlying access, just named for who's
// actually holding it. Requested (Session 118) after Medical Director/
// Principal/Dean invites had no way to show their own title in this dropdown.
const APEX_DESIGS = ['medical_director','principal'];
function _effectiveRoleLabel(roleVal, desig){
  return (roleVal==='dept_admin' && APEX_DESIGS.includes(desig)) ? (DESIG_MAP[desig]?.l || _roleLabel(roleVal)) : _roleLabel(roleVal);
}

function _populatePinvRoleOptions(desig){
  const roleSel = document.getElementById('pinv-role-select');
  // Session 359 (Q15): a designation with no default role (administrative_officer) -> no pre-selection; the admin must choose
  // Session 383 (owner, rehearsal 9 Nov): no position chosen yet ("Invite one person") -> no role either ("— Choose the role —")
  const defaultRole = (!desig || DESIG_NO_DEFAULT_ROLE.includes(desig)) ? '' : (DESIG_ROLE_DEFAULT[desig] || 'doctor');
  // Session 350 (TODO §214): a Dept Admin cannot invite a powerful role -- shown, greyed out (the server refuses it anyway)
  const viewerIsSuper = role === 'super_admin';
  const roleLocked = r => !viewerIsSuper && isPowerfulPosition(r, null);
  const _choose = document.createElement('option');
  _choose.value = ''; _choose.textContent = '— Choose the role —';
  roleSel.replaceChildren(_choose, ...INVITE_ROLES.map(r=>{
    const o = document.createElement('option');
    o.value = r;
    o.disabled = roleLocked(r);
    o.textContent = _effectiveRoleLabel(r,desig)+(roleLocked(r)?' (Super Admin only)':'');
    return o;
  }));
  roleSel.value = !defaultRole ? '' : INVITE_ROLES.includes(defaultRole) && !roleLocked(defaultRole) ? defaultRole : (INVITE_ROLES.find(r=>!roleLocked(r)) || INVITE_ROLES[0]);
  roleSel.disabled = false;

  // Secondary role -- optional, for designations that genuinely need two hats
  // at once (Deputy Medical Superintendent, Professor/HOD with departmental
  // admin duties, etc.). Defaults to none; admin picks it deliberately.
  const secSel = document.getElementById('pinv-secondary-role-select');
  secSel.innerHTML = '<option value="">— None —</option>'
    + INVITE_ROLES.map(r=>'<option value="'+_esc(r)+'">'+_esc(_roleLabel(r))+'</option>').join('');
  secSel.value = '';
}

window.onPinvDesigChange = function(){
  // A ladder row locks the select; in "Invite one person" (Session 383) the role list follows the chosen position
  const desig = document.getElementById('pinv-desig-select').value;
  document.getElementById('pinv-desig-label').textContent = DESIG_MAP[desig]?.l || desig || '—';
  if (!_pinvFree) return;
  _populatePinvRoleOptions(desig);
  const viewerIsSuper = role === 'super_admin';
  const scopeBox = document.getElementById('pinv-deptscope-check');
  scopeBox.disabled = !viewerIsSuper;
  scopeBox.checked = viewerIsSuper && ['professor', 'hod'].includes(desig) && !!document.getElementById('pinv-dept-select').value;
  document.getElementById('pinv-monitoring-check').checked = desig === 'deputy_medical_superintendent';
  const lockedPosition = !viewerIsSuper && !!desig && isPowerfulPosition(null, desig);
  const note = document.getElementById('pinv-super-note');
  note.textContent = lockedPosition ? 'Only the Super Admin can invite for this position.'
    : (!viewerIsSuper ? 'A department scope (My Department) is given only by the Super Admin.' : '');
  note.style.display = note.textContent ? '' : 'none';
  document.getElementById('pinv-submit-btn').style.display = lockedPosition ? 'none' : '';
};

window.openPositionInvite = function(idxStr){
  const row = _ladderRowRegistry[Number(idxStr)];
  if(!row) return;
  _pinvFree = false;   // Session 383: a ladder row -- the department and the position are fixed
  document.getElementById('pinv-desig-filter-row').hidden = true;
  document.getElementById('pinv-title').textContent = 'Invite Staff to This Position';
  document.getElementById('pinv-dept-row').hidden = true;
  const dlabel = k => DESIG_MAP[k]?.l || k || '—';
  const desig = row.keys[0];
  document.getElementById('pinv-dept-id').value   = row.deptId;
  document.getElementById('pinv-dept-name').textContent = row.deptName;
  document.getElementById('pinv-desig-label').textContent = dlabel(desig);
  const keySel = document.getElementById('pinv-desig-select');
  keySel.innerHTML = '<option value="'+_esc(desig)+'">'+_esc(dlabel(desig))+'</option>';
  keySel.value = desig;
  keySel.disabled = true;
  _populatePinvRoleOptions(desig);
  document.getElementById('pinv-name').value  = '';
  document.getElementById('pinv-phone').value = '';
  document.getElementById('pinv-email').value = '';
  // Deputy MS defaults to checked (matches Session 119's Phase 2 scope --
  // monitoring-only, no admin grant) but stays a plain checkbox admin can
  // toggle for any designation, not locked to this one.
  document.getElementById('pinv-monitoring-check').checked = (desig === 'deputy_medical_superintendent');
  // Professor/HOD default to department-scoped (Session 120, Phase 3) --
  // admin as well as doctor of that OPD only, per Dr. Venkatesh's original ask.
  document.getElementById('pinv-deptscope-check').checked = ['professor','hod'].includes(desig);
  // Session 350 (TODO §214 + owner addition A): a department scope (= HOD access) and a powerful position are given only by the
  // Super Admin -- a Dept Admin sees why, and cannot generate that link
  const viewerIsSuper = role === 'super_admin';
  const scopeBox = document.getElementById('pinv-deptscope-check');
  scopeBox.disabled = !viewerIsSuper;
  if (!viewerIsSuper) scopeBox.checked = false;
  const lockedPosition = !viewerIsSuper && isPowerfulPosition(null, desig);
  const note = document.getElementById('pinv-super-note');
  note.textContent = lockedPosition ? 'Only the Super Admin can invite for this position.'
    : (!viewerIsSuper ? 'A department scope (My Department) is given only by the Super Admin.' : '');
  note.style.display = note.textContent ? '' : 'none';
  document.getElementById('pinv-link-box').style.display = 'none';
  document.getElementById('pinv-code-holder')?.replaceChildren();
  document.getElementById('pinv-form-fields').style.display = '';
  document.getElementById('pinv-submit-btn').style.display = lockedPosition ? 'none' : '';
  document.getElementById('pinv-copy-btn').style.display = 'none';
  document.getElementById('position-invite-modal').style.display = 'flex';
};

// Session 383 (D11, §362 / §363): "Invite one person" -- from every organisation type, any department (incl. the non-NCISM ones), any
// position. The same server function and limits as a ladder row (create_position_invite): a Dept Admin cannot give a powerful position.
let _pinvFree = false;
const _pinvDeptName = () => { const sel = document.getElementById('pinv-dept-select'); return sel.value ? sel.options[sel.selectedIndex].textContent : 'No specific department'; };
// Session 383 (owner, rehearsal 9 Nov): the position list follows the chosen department (js/config/deptPositions.js); "Show all positions"
// for the exceptions. A page convenience only -- the server decides what may be invited.
let _pinvDepts = [], _pinvAllPositions = false;
function _pinvFillDesigs(){
  const keySel = document.getElementById('pinv-desig-select');
  const keep = keySel.value;
  const deptId = document.getElementById('pinv-dept-select').value;
  const allowed = _pinvAllPositions ? null : positionsForDept(_pinvDepts.find(d => d.id === deptId) || null);
  const cats = allowed;   // (null = every position)
  const choose = document.createElement('option'); choose.value = ''; choose.textContent = '— Choose the position —';
  const groups = [...new Set(DESIGS.map(d => d.cat))].map(cat => {
    const items = DESIGS.filter(d => d.cat === cat && (!allowed || allowed.has(d.v)));
    if (!items.length) return null;
    const g = document.createElement('optgroup'); g.label = cat;
    items.forEach(d => { const o = document.createElement('option'); o.value = d.v; o.textContent = d.l; g.append(o); });
    return g;
  }).filter(Boolean);
  keySel.replaceChildren(choose, ...groups);
  keySel.value = [...keySel.options].some(o => o.value === keep) ? keep : '';
  const row = document.getElementById('pinv-desig-filter-row');
  row.hidden = !cats && !_pinvAllPositions;
  document.getElementById('pinv-desig-filter-note').textContent = _pinvAllPositions ? 'Showing every position.' : 'Positions for this department.';
  document.getElementById('pinv-desig-all').textContent = _pinvAllPositions ? 'Show this department’s positions' : 'Show all positions';
}
window.togglePinvAllPositions = function(){ _pinvAllPositions = !_pinvAllPositions; _pinvFillDesigs(); window.onPinvDesigChange(); };
window.openInviteOne = async function(deptId){
  _pinvFree = true;
  _pinvAllPositions = false;
  document.getElementById('pinv-title').textContent = 'Invite one person';
  const { data: depts, error } = await supabase.from('departments').select('id,name,ncism_code,category').eq('tenant_id', tenantId).order('name');
  if (error) { _toast(safeErrorMessage(error, 'Could not load the departments.'), true); return; }
  const dsel = document.getElementById('pinv-dept-select');
  const none = document.createElement('option'); none.value = ''; none.textContent = 'No specific department';
  dsel.replaceChildren(none, ...(depts || []).map(d => { const o = document.createElement('option'); o.value = d.id; o.textContent = d.name; return o; }));
  dsel.value = (depts || []).some(d => d.id === deptId) ? deptId : '';
  _pinvDepts = depts || [];
  document.getElementById('pinv-dept-row').hidden = false;
  const keySel = document.getElementById('pinv-desig-select');
  keySel.replaceChildren();
  keySel.disabled = false;
  _pinvFillDesigs();
  ['pinv-name', 'pinv-phone', 'pinv-email'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('pinv-monitoring-check').checked = false;
  document.getElementById('pinv-deptscope-check').checked = false;
  document.getElementById('pinv-link-box').style.display = 'none';
  document.getElementById('pinv-code-holder')?.replaceChildren();
  document.getElementById('pinv-form-fields').style.display = '';
  document.getElementById('pinv-copy-btn').style.display = 'none';
  window.onPinvDeptChange();
  window.onPinvDesigChange();
  document.getElementById('position-invite-modal').style.display = 'flex';
};
window.onPinvDeptChange = function(){
  if (!_pinvFree) return;
  document.getElementById('pinv-dept-id').value = document.getElementById('pinv-dept-select').value;
  document.getElementById('pinv-dept-name').textContent = _pinvDeptName();
  const before = document.getElementById('pinv-desig-select').value;
  _pinvFillDesigs();   // the position list follows the department (a position not offered there is cleared)
  if (document.getElementById('pinv-desig-select').value !== before) window.onPinvDesigChange();
};

window.closePositionInviteModal = function(){
  document.getElementById('position-invite-modal').style.display = 'none';
};

window.submitPositionInvite = async function(){
  const deptId = document.getElementById('pinv-dept-id').value || null;
  const designation = document.getElementById('pinv-desig-select').value;
  const roleVal = document.getElementById('pinv-role-select').value;
  const secondaryRoleVal = document.getElementById('pinv-secondary-role-select').value;
  const hasMonitoringAccess = document.getElementById('pinv-monitoring-check').checked;
  const isDeptScoped = document.getElementById('pinv-deptscope-check').checked;
  const name  = document.getElementById('pinv-name').value.trim();
  const phone = document.getElementById('pinv-phone').value.trim();
  const email = document.getElementById('pinv-email').value.trim();
  if(!designation){ _toast('Choose the position.', true); return; }   // Session 383: "Invite one person"
  if(!name){ _toast('Enter the person’s full name.', true); document.getElementById('pinv-name').focus(); return; }   // Session 383 (owner, rehearsal 9 Nov)
  if(!phone && !email){ _toast('Enter a phone number or email to invite.', true); return; }
  if(!roleVal){ _toast('Choose the HMS login role for this position.', true); return; }   // Session 359 (Q15)
  { const prob = designationRoleProblem(roleVal, secondaryRoleVal || null, designation); if (prob) { _toast(prob, true); return; } }   // rule 3
  if(secondaryRoleVal && secondaryRoleVal===roleVal){ _toast('Secondary role must be different from HMS Login Role.', true); return; }
  if(isDeptScoped && !deptId){ _toast('This position has no specific department to scope to.', true); return; }

  // Session 349 (TODO §213): invites are created on the server -- it refuses an invite for Super Admin, and an invite for Dept Admin /
  // a second role / monitoring access unless the caller is the Super Admin; a Dept Admin scopes only to his own department
  const { data, error } = await supabase.rpc('create_position_invite', {
    p_department_id: deptId, p_designation: designation, p_role: roleVal,
    p_secondary_role: secondaryRoleVal || null,
    p_has_monitoring_access: hasMonitoringAccess,
    p_scope_department_id: isDeptScoped ? deptId : null,
    p_candidate_name: name || null, p_phone: phone || null, p_email: email || null,
  });

  if(error){
    // A 403/RLS-denied insert here almost always means the browser's login
    // session went stale mid-page (observed live: works for the first invite
    // of a visit, then 403s on a later one) -- a plain refresh/re-login clears
    // it. Surfaced explicitly since the generic fallback gave no way to tell
    // this apart from a real backend problem.
    const isPermissionDenied = error.code === '42501' || /row-level security|permission denied/i.test(error.message||'');
    _toast(isPermissionDenied
      ? 'Your session may have expired — please refresh the page and try again.'
      : safeErrorMessage(error,'Could not create invite.'), true);
    return;
  }

  const link = inviteLink(data.token);
  document.getElementById('pinv-link-text').textContent = link;
  // Session 366: send it by email (send-staff-invites) or WhatsApp right here -- the link works 14 days
  const share = document.getElementById('pinv-share-row');
  share.replaceChildren();
  const wa = whatsAppButton(phone, inviteMessage({ orgName: tenant?.name, name, position: DESIG_MAP[designation]?.l || designation, link, expiresAt: data.expires_at, hasEmail: !!email }));
  if (wa) share.append(wa);
  if (email) {
    const em = document.createElement('button'); em.type = 'button'; em.style.cssText = BTN_OUT; em.textContent = '📧 Send by email';
    em.addEventListener('click', async () => { em.disabled = true; const r = await emailInvites(supabase, [data.id]); em.disabled = false; _toast(r.text, !r.ok); });
    share.append(em);
  }
  if (data.expires_at) { const n = document.createElement('div'); n.style.cssText = 'flex-basis:100%;font-size:11.5px;color:var(--text-muted)'; n.textContent = `The link works until ${fmtDate(data.expires_at)} and can be used once.`; share.append(n); }
  // Session 409d2 (§924, owner GO by name 23 Dec 2026 10:00): the join code where flow 1 ends -- an invite with no email can be joined only
  // with a code the admin gives (usually the person is with them now): the panel at once; with an email, a button for that case
  const codeHolder = document.getElementById('pinv-code-holder');
  codeHolder.replaceChildren();
  const openCode = () => mountJoinCodePanel(codeHolder, { supabase, invite: { id: data.id, candidate_name: name }, toast: m => _toast(m) });
  if (!email) openCode();
  else {
    const jc = document.createElement('button'); jc.type = 'button'; jc.style.cssText = BTN_OUT; jc.dataset.joinCode = String(data.id);
    jc.textContent = '🔢 Join code (if they are with you now)';
    jc.addEventListener('click', openCode);   // the panel replaces the button
    codeHolder.append(jc);
  }
  document.getElementById('pinv-form-fields').style.display = 'none';
  document.getElementById('pinv-link-box').style.display = '';
  document.getElementById('pinv-submit-btn').style.display = 'none';
  document.getElementById('pinv-copy-btn').style.display = '';
  _toast('Invite created — copy the link below.');
  if(document.getElementById('hr-ncism-panel').style.display!=='none') _renderNcismStaffing();
};

window.copyPositionInviteLink = function(){
  const link = document.getElementById('pinv-link-text').textContent || '';
  navigator.clipboard.writeText(link)
    .then(()=>_toast('Link copied!'))
    .catch(()=>_toast('Could not copy — select the link text manually.', true));
};

// ── Pending Invites modal — re-copy a link that was already generated, without ──
// re-entering candidate details or creating a duplicate invite (Session 113).
window.viewPendingInvites = function(idxStr){
  const entry = _pendingInviteRegistry[Number(idxStr)];
  if(!entry) return;
  document.getElementById('pending-invites-subtitle').textContent = entry.label;
  document.getElementById('pending-invites-list').innerHTML = entry.pending.map((inv,subIdx)=>{
    const link = inviteLink(inv.token);
    const who = inv.candidate_name || inv.phone || inv.email || 'Unnamed candidate';
    const contact = [inv.phone, inv.email].filter(Boolean).join(' · ');
    // Session 366: an expired link says so (Re-send makes a new one); when it was last e-mailed
    const expired = !inv.expires_at || new Date(inv.expires_at).getTime() <= Date.now();
    const state = expired ? '⏰ Expired '+fmtDate(inv.expires_at)+' — Re-send makes a new link'
      : 'Works until '+fmtDate(inv.expires_at)+(inv.last_sent_at ? ' · e-mailed '+fmtDate(inv.last_sent_at) : '');
    return '<div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:10px'+(expired?';background:#fff8e6':'')+'">'
      +'<div style="font-weight:600;font-size:13px">'+_esc(who)+'</div>'
      +(contact?'<div style="font-size:11.5px;color:var(--text-muted);margin-bottom:6px">'+_esc(contact)+'</div>':'')
      +'<div style="font-size:11.5px;color:'+(expired?'#7a5a10':'var(--text-mid)')+';margin-bottom:6px">'+_esc(state)+'</div>'
      +'<div style="background:var(--green-light);border-radius:6px;padding:8px 10px;font-size:11.5px;word-break:break-all;margin-bottom:8px">'+_esc(link)+'</div>'
      +'<div style="display:flex;gap:8px;flex-wrap:wrap" id="pinv-acts-'+idxStr+'-'+subIdx+'">'
      +(expired?'':'<button data-onclick="copyPendingInviteLink" data-onclick-a0="'+idxStr+'" data-onclick-a1="'+subIdx+'" style="height:32px;padding:0 14px;background:var(--green-deep);color:#fff;border:none;border-radius:6px;font-size:12px;cursor:pointer">Copy Link</button>')
      +'<button data-onclick="resendPendingInvite" data-onclick-a0="'+idxStr+'" data-onclick-a1="'+subIdx+'" style="height:32px;padding:0 14px;background:#fff;color:var(--green-deep);border:1px solid var(--green-deep);border-radius:6px;font-size:12px;cursor:pointer">🔄 Re-send (new link)</button>'
      +(!expired&&inv.email?'<button data-onclick="emailPendingInvite" data-onclick-a0="'+idxStr+'" data-onclick-a1="'+subIdx+'" style="height:32px;padding:0 14px;background:#fff;color:var(--green-deep);border:1px solid var(--green-deep);border-radius:6px;font-size:12px;cursor:pointer">📧 Email</button>':'')
      +(expired?'':'<button data-onclick="openPendingJoinCode" data-onclick-a0="'+_esc(idxStr)+'" data-onclick-a1="'+_esc(String(subIdx))+'" style="height:32px;padding:0 14px;background:#fff;color:var(--green-deep);border:1px solid var(--green-deep);border-radius:6px;font-size:12px;font-weight:600;cursor:pointer">🔢 Join code</button>')
      +'<button data-onclick="cancelPendingInvite" data-onclick-a0="'+idxStr+'" data-onclick-a1="'+subIdx+'" style="height:32px;padding:0 14px;background:#fff;color:#c0392b;border:1px solid #e0b0b0;border-radius:6px;font-size:12px;cursor:pointer">Cancel Invite</button>'
      +'</div><div id="pinv-code-'+_esc(idxStr)+'-'+_esc(String(subIdx))+'"></div></div>';
  }).join('');
  document.getElementById('pending-invites-modal').style.display = 'flex';
  // Session 366: a WhatsApp button per live invite with a phone (an <a>, built as a DOM node)
  entry.pending.forEach((inv, subIdx) => {
    if (!inv.expires_at || new Date(inv.expires_at).getTime() <= Date.now()) return;
    const wa = whatsAppButton(inv.phone, inviteMessage({ orgName: tenant?.name, name: inv.candidate_name, position: DESIG_MAP[inv.designation]?.l || inv.designation, link: inviteLink(inv.token), expiresAt: inv.expires_at, hasEmail: !!inv.email }));
    if (wa) { wa.style.minHeight = '32px'; wa.style.fontSize = '12px'; document.getElementById('pinv-acts-'+idxStr+'-'+subIdx)?.append(wa); }
  });
};

// Session 366 (TODO §351, Q5): Re-send = a NEW link (the old one stops working), 14 more days; e-mailed at once when there is an email
window.resendPendingInvite = async function(idxStr, subIdxStr){
  const entry = _pendingInviteRegistry[Number(idxStr)];
  const inv = entry && entry.pending[Number(subIdxStr)];
  if(!inv) return;
  const { data, error } = await supabase.rpc('resend_position_invite', { p_invite_id: inv.id });
  if(error){ _toast(safeErrorMessage(error,'Could not re-send the invite.'), true); return; }
  inv.token = data.token; inv.expires_at = data.expires_at;
  if (inv.email) { const r = await emailInvites(supabase, [inv.id]); _toast('New link made — ' + r.text, !r.ok); if (r.ok) inv.last_sent_at = new Date().toISOString(); }
  else _toast('New link made — the old link no longer works. Copy it or send it by WhatsApp.');
  window.viewPendingInvites(idxStr);
};
window.emailPendingInvite = async function(idxStr, subIdxStr){
  const entry = _pendingInviteRegistry[Number(idxStr)];
  const inv = entry && entry.pending[Number(subIdxStr)];
  if(!inv) return;
  const r = await emailInvites(supabase, [inv.id]);
  _toast(r.text, !r.ok);
  if (r.ok) { inv.last_sent_at = new Date().toISOString(); window.viewPendingInvites(idxStr); }
};

// Session 409d (§666): the admin's join code for a pending invite (shown once, read out face to face) + "Remove blocking account"
window.openPendingJoinCode = function(idxStr, subIdxStr){
  const entry = _pendingInviteRegistry[Number(idxStr)];
  const inv = entry && entry.pending[Number(subIdxStr)];
  const holder = document.getElementById('pinv-code-'+idxStr+'-'+subIdxStr);
  if(!inv || !holder) return;
  if (holder.childElementCount) { holder.replaceChildren(); return; }
  mountJoinCodePanel(holder, { supabase, invite: inv, toast: m => _toast(m) });
};
// Session 409d (§666, Q4): the Joins list in Login Access -- the server scopes it (the whole organisation / a Dept Admin's own department)
window.loadJoinsList = function(){
  const wrap = document.getElementById('joins-list-wrap');
  if (wrap) mountJoinsList(wrap, { supabase, toast: m => _toast(m) });
};

window.closePendingInvitesModal = function(){
  document.getElementById('pending-invites-modal').style.display = 'none';
};

window.copyPendingInviteLink = function(idxStr, subIdxStr){
  const entry = _pendingInviteRegistry[Number(idxStr)];
  const inv = entry && entry.pending[Number(subIdxStr)];
  if(!inv) return;
  const link = window.location.origin + '/signup.html?pinv=' + inv.token;
  navigator.clipboard.writeText(link)
    .then(()=>_toast('Link copied!'))
    .catch(()=>_toast('Could not copy — select the link text manually.', true));
};

// Session 114 -- there was previously no way to remove a wrong/stale invite
// (e.g. an email that turned out to already be registered under a
// different organisation) short of a direct DB edit; it would just sit as
// "pending" forever. Soft-cancel via status='revoked' -- position_invites'
// own status CHECK constraint already anticipated this exact action
// (pending/joined/revoked, confirmed live), so this needed no schema/RLS
// migration; the existing "🔗 N pending" chip/query already filters on
// status='pending', so a revoked invite disappears from it immediately.
window.cancelPendingInvite = async function(idxStr, subIdxStr){
  const entry = _pendingInviteRegistry[Number(idxStr)];
  const inv = entry && entry.pending[Number(subIdxStr)];
  if(!inv) return;
  const who = inv.candidate_name || inv.phone || inv.email || 'this candidate';
  if(!confirm('Cancel the invite for '+who+'? They will no longer be able to join using this link.')) return;

  const { error } = await supabase.rpc('revoke_position_invite', { p_invite_id: inv.id });   // Session 349: no browser edit of an invite
  if(error){ _toast(safeErrorMessage(error,'Could not cancel invite.'), true); return; }

  entry.pending.splice(Number(subIdxStr), 1);
  if(entry.pending.length){
    window.viewPendingInvites(idxStr);
  } else {
    closePendingInvitesModal();
  }
  _toast('Invite cancelled.');
  if(document.getElementById('hr-ncism-panel').style.display!=='none') _renderNcismStaffing();
};

// ── Staffing Plan — required staff by designation, grouped by HMS role ────────
// Session 160: rows come from _designationRollup() (ncismStaffCompliance.js) -- the same
// canonical, one-row-per-designation computation the NCISM Requirements tab's legacy rollup
// and _ncismRoleMinimums() (Statistics page checklist) both use. Grouping here is by HMS
// ROLE (DESIG_ROLE_DEFAULT), not by the legacy rollup's editorial SECTIONS -- a different
// projection of the exact same underlying rows, so the two tabs can show different groupings
// without ever disagreeing on the actual numbers. _designationRollup() attributes a row like
// "OT Nursing Staff" (keys ['ot_technician','staff_nurse'] -- either designation can fill the
// post) to exactly one canonical key (ot_technician), so it can never be double-counted by
// landing in two different role buckets the way a naive per-group sum once could.
const STAFFING_PLAN_ROLE_ORDER = [
  {role:'doctor',       icon:'👨‍⚕️', label:'Doctors'},
  {role:'nurse',        icon:'👩‍⚕️', label:'Nurses'},
  {role:'nurse_manager',icon:'👩‍💼', label:'Nurse Managers'},
  {role:'pharmacist',   icon:'💊', label:'Pharmacists'},
  {role:'lab_tech',     icon:'🔬', label:'Lab Technicians'},
  {role:'receptionist', icon:'🏥', label:'Receptionists'},
  {role:'therapist',    icon:'🌸', label:'Therapists'},
  {role:'dept_admin',   icon:'🏛️', label:'Administrative Officers'},
  {role:'office_staff', icon:'🗂️', label:'Office / Administration'},   // Session 362 (Q5)
  {role:'accountant',   icon:'💰', label:'Finance & Accounts'},
  {role:'mrd_staff',    icon:'📋', label:'Medical Records'},
  {role:'diet_staff',   icon:'🍲', label:'Diet / Pathya'},
];

async function _renderStaffingPlan() {
  const wrap = document.getElementById('staffing-plan-wrap');
  wrap.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div>';

  const _todayStart = new Date(istDayStartUTC(todayISTStr()));   // IST midnight, any device clock (TODO §59)

  const [{ data:tRow }, { data:rawStaff }, { data:depts }, { data:pgDepts }, { data:dutySessionsToday }, { data:opds }, { data:bedsRows }] = await Promise.all([
    supabase.from('tenants').select('ug_intake,type,pg_student_strength').eq('id',tenantId).single(),
    supabase.from('profiles').select('id,full_name,designation,department_id').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('departments').select('id,name,ncism_code,category,parent_department_id,is_pg_dept,pg_seats_sanctioned').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('departments').select('id,ncism_code,pg_seats_sanctioned').eq('tenant_id',tenantId).eq('is_pg_dept',true),
    // Session 111/113 -- who's covering which front-office duty (not just the
    // required-vs-recruited headcount below), for the Reception & MRD live coverage card
    // and the Duty Roster Log (Session 113: cash-drawer reconciliation -- which drawer was
    // open, by whom, for how long, across today's whole shift, not just right now).
    supabase.from('staff_duty_sessions')
      .select('id,active_duty,cash_drawer_id,started_at,ended_at,profiles(full_name)')
      .eq('tenant_id',tenantId).gte('started_at',_todayStart.toISOString())
      .order('started_at',{ascending:false}),
    // Session 136 -- needed to build the same department tree _computeGrandCompliance()/
    // _collectExtraStaff() use, so this tab's summary banner can't disagree with the NCISM
    // Requirements tab's.
    supabase.from('opds').select('id,name,ncism_code').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('beds').select('department_id').eq('tenant_id',tenantId),
  ]);

  if (!isNCISMType(tRow?.type)) {
    wrap.innerHTML = '<div class="empty"><div class="empty-ico">ℹ</div><div class="empty-ttl">Staffing Plan only applies to Teaching Hospital / College tenants — this organisation is registered as "'+_esc(tRow?.type||'unknown')+'".</div></div>';
    return;
  }
  const ugRaw = tRow?.ug_intake || 0;
  const ug = [60,100,150,200].includes(ugRaw) ? ugRaw : (ugRaw>=150?150:ugRaw>=100?100:ugRaw>0?60:0);
  if (!ug) {
    wrap.innerHTML = '<div class="empty"><div class="empty-ico">ℹ</div><div class="empty-ttl">Staffing Plan applies to Teaching Hospitals and Colleges with UG intake configured.</div></div>';
    return;
  }

  const byDesig = {};
  (rawStaff||[]).forEach(s => { if(s.designation) byDesig[s.designation]=(byDesig[s.designation]||0)+1; });
  const cntD = keys => keys.reduce((s,k)=>s+(byDesig[k]||0),0);
  const pgList = pgDepts || [];

  // Session 136 -- shared summary banner, same canonical computation the NCISM Requirements
  // tab uses (department-tree-scoped _computeGrandCompliance/_collectExtraStaff), so this
  // tab's headline can never disagree with that one's.
  const bedTotals = _computeIpdBedTotals(depts, bedsRows);
  const byDept = {};
  (rawStaff||[]).forEach(s=>{ if(!s.department_id) return; (byDept[s.department_id]=byDept[s.department_id]||[]).push(s); });
  const cntDeptD = (deptId,keys)=>(byDept[deptId]||[]).filter(s=>(keys||[]).includes(s.designation)).length;
  const tree = buildDeptTree(depts||[], opds||[]);
  const {grandReq, grandMet} = _computeGrandCompliance(tree, ug, bedTotals, cntDeptD);
  const deptNameById={}; (depts||[]).forEach(d=>{ deptNameById[d.id]=d.name; });
  // Session 163: _collectStaffClassification, not the bare pair -- see its own comment.
  const { extraList, untrackedList } = _collectStaffClassification(tree, ug, bedTotals, byDept, rawStaff, deptNameById);
  // Session 153 follow-up: was unfiltered by is_active -- terminated accounts are still real
// profiles rows, so "Total Staff" kept counting them even though every other number on this
// banner (Recruited/Extra) correctly excludes them once Terminate started being used for real.
// Filtering here makes "Total Staff" mean "currently employed" (what Terminate is actually for),
// so Total = Recruited + Extra + outside-tracking holds again instead of silently drifting.
const totalOrgStaff = (await _count('profiles',[['tenant_id',tenantId],['is_active',true]])) ?? '—';   // 399d-P (T23): a failed read shows —
  // Session 161: enableDeputeAction:true is safe here (and on the other HR-section summary
  // banner) because both only ever render after loadHR() has already populated
  // _deptSelOptsHtml -- both are HR sub-tabs, reached via _hrSub(), which loadHR() always runs
  // before. _renderNcismChecklist (Statistics page) deliberately omits this -- it's a separate
  // top-level section a user can land on without ever visiting HR, so _deptSelOptsHtml isn't
  // guaranteed populated there.
  const summaryBannerHtml = _renderComplianceSummaryBanner({grandReq, grandMet, extraList, totalOrgStaff, untrackedList, enableDeputeAction:true});

  const facTotal=_scheduleIFacultyTotal(depts, ug);
  const clinDepts=facTotal.count;

  const ZA={'Administration':'Admin','Finance & Accounts':'Finance','Reception & MRD':'Reception',
    'OPD Nursing':'OPD Nsg','Pharmacy':'Pharmacy','Diagnostics':'Diagnostics',
    'Medical IPD':'Med IPD','Surgical IPD':'Surg IPD','Panchakarma':'PK',
    'Operation Theatre':'OT','Labour Room':'LR','Kriyakalpa':'Kriyakalpa',
    'Physiotherapy':'Physio','Yoga & Wellness':'Yoga','Diet / Pathya':'Diet','CSSD':'CSSD'};

  // Session 160: rowset now comes from _designationRollup() (ncismStaffCompliance.js) instead
  // of an independent bump()/byKey walk over NCISM_XX_ROWS -- one canonical computation shared
  // with the NCISM Requirements tab and the Statistics checklist, so a Schedule XX change
  // (like Dark Room Assistant's own row, or the Sch XX/27 bed-derived override) is picked up
  // here automatically instead of needing a matching hand-edit in this function too.
  const rollupRows = _designationRollup(ug, pgList, bedTotals, facTotal);

  // Display-only remap for THIS breakdown only -- DESIG_ROLE_DEFAULT's
  // finance_manager:'finance_manager' is correct and must stay untouched (it's the real HMS
  // login-role default, and finance_manager genuinely has more access than accountant --
  // write-off approve/reject, see the Finance role table above). Routes into the same
  // "💰 Finance & Accounts" section as Accountant/Store Keeper, matching the legacy rollup
  // table's combined row.
  const STAFFING_PLAN_ROLE_ALIAS = {finance_manager:'accountant'};
  const byRole = {};
  rollupRows.forEach(row=>{
    const role = STAFFING_PLAN_ROLE_ALIAS[row.key] || STAFFING_ROLE_BUCKET[row.key] || DESIG_ROLE_DEFAULT[row.key] || 'other';
    (byRole[role] = byRole[role] || []).push(row);
  });
  // Session 160: STAFFING_PLAN_ROLE_ORDER is now a PREFERRED order + icon/label lookup, not a
  // whitelist -- Finance Manager's role ('finance_manager') had no entry here at all before the
  // alias above existed, and silently vanished from the whole tab as a result (found live,
  // exhaustively confirmed the only such gap at the time). Any FUTURE role this list doesn't
  // know about still gets its own auto-appended section instead of repeating that bug.
  const roleDefs = [...STAFFING_PLAN_ROLE_ORDER];
  Object.keys(byRole).forEach(role=>{
    if(!roleDefs.some(r=>r.role===role)) roleDefs.push({role, icon:'🔧', label:role.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase())});
  });

  const sectionsHtml = roleDefs.filter(r=>byRole[r.role]?.length).map(({role,icon,label})=>{
    let roleTotal=0, roleRec=0;
    const rowsHtml = byRole[role].map(row=>{
      const ck = row.key;
      // Session 134 gave this row a "/ Staff Nurse" label suffix (Sch XX/35 OT Nursing Staff
      // accepts either an OT Technician or a Staff Nurse for the same seat) -- removed Session
      // 160, once that same cross-profession alt key was found to double-count every real
      // nurse tenant-wide into this row's flat Recruited figure (2+22+1+1=26 on real SDM data).
      // _designationRollup() now excludes it from altKeys for exactly that reason -- a Staff
      // Nurse actually covering this OT seat is still correctly credited at the department
      // level (deptRequirement/Extra Staff/Grand Total), just not folded into this org-wide,
      // designation-specific row anymore.
      const dLabel = row.label;
      if(row.facultyHeld){
        return '<tr><td style="padding:6px 12px 6px 20px;font-size:12.5px;border-bottom:1px solid #f0f4f2">'+_esc(dLabel)+'</td>'
          +'<td colspan="5" style="padding:6px 12px;font-size:11px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">Typically held concurrently by an existing faculty member — not counted separately</td></tr>';
      }
      const pgA=row.pgAddon;
      const total=row.ugTotal+pgA;
      if(row.pgOnly&&pgList.length===0){
        return '<tr><td style="padding:6px 12px 6px 20px;font-size:12.5px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">'+_esc(dLabel)+'</td>'
          +'<td colspan="5" style="padding:6px 12px;font-size:11px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">Not applicable — no PG departments configured</td></tr>';
      }
      const altKeys=[...row.altKeys];
      const rec=cntD(altKeys), gap=Math.max(0,total-rec);
      roleTotal+=total; roleRec+=Math.min(rec,total);
      const {color:rc, icon:si, title:recTitle} = _rowStatusInfo(altKeys, rec, total, extraList, untrackedList);
      const zs=row.pgOnly?'PG depts only':(['professor','associate_professor','assistant_professor'].includes(ck)?'Schedule I ('+clinDepts+' clinical depts)':[...row.zones].map(z=>ZA[z]||z).join(' + ')||'—');
      return '<tr>'
        +'<td style="padding:6px 12px 6px 20px;font-size:12.5px;border-bottom:1px solid #f0f4f2">'+_esc(dLabel)+'</td>'
        +'<td style="padding:6px 10px;font-size:11px;color:var(--text-muted);border-bottom:1px solid #f0f4f2">'+_esc(zs)+'</td>'
        +'<td style="padding:6px 10px;text-align:center;font-weight:600;border-bottom:1px solid #f0f4f2">'+(total>0?row.ugTotal:'—')+'</td>'
        +'<td style="padding:6px 10px;text-align:center;color:#c9902a;border-bottom:1px solid #f0f4f2">'+(pgA>0?'+'+pgA:'—')+'</td>'
        +'<td style="padding:6px 10px;text-align:center;font-weight:700;border-bottom:1px solid #f0f4f2">'+(total||'—')+'</td>'
        +'<td'+(recTitle?' title="'+_esc(recTitle)+'"':'')+' style="padding:6px 10px;text-align:center;color:'+rc+';font-weight:700;border-bottom:1px solid #f0f4f2'+(recTitle?';cursor:help;text-decoration:underline dotted':'')+'">'+rec+(recTitle?' <span style="font-size:10px">ℹ️</span>':'')+'</td>'
        +'<td style="padding:6px 10px;text-align:center;border-bottom:1px solid #f0f4f2">'+si+(gap>0?' <span style="font-size:11px;color:#c0392b">−'+gap+'</span>':'')+'</td>'
        +'</tr>';
    }).join('');

    const pct = roleTotal>0 ? Math.round(Math.min(roleRec,roleTotal)/roleTotal*100) : 100;
    const pc = pct>=80?'#2d7a4f':pct>=50?'#c9902a':'#c0392b';

    return '<div class="cc" style="margin-bottom:14px;padding:0">'
      +'<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding:12px 16px;border-bottom:1px solid var(--border)">'
        +'<span style="font-weight:700;font-size:15px">'+icon+' '+_esc(label)+'</span>'
        +'<span style="background:'+pc+'18;color:'+pc+';border:1px solid '+pc+'55;padding:2px 10px;border-radius:10px;font-size:12px;font-weight:600">Need '+roleTotal+' · Have '+roleRec+' · '+pct+'%</span>'
      +'</div>'
      +'<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">'
        +'<thead><tr style="background:#f5faf7">'
        +'<th style="padding:6px 12px 6px 20px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Designation</th>'
        +'<th style="padding:6px 10px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Where Required</th>'
        +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">UG Reqd</th>'
        +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">PG Add-on</th>'
        +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Total Needed</th>'
        +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Recruited</th>'
        +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Status</th>'
        +'</tr></thead><tbody>'+rowsHtml+'</tbody></table></div>'
      +'</div>';
  }).join('');

  // Session 111/113 -- live front-office duty coverage + Duty Roster Log. This is a
  // DIFFERENT question from the required-vs-recruited headcount table above (that's "how
  // many Registration & Billing Clerks are employed"; this is "who is actually covering
  // Registration/Billing/etc right now, and — for cash-reconciliation purposes — who
  // covered what today with which drawer, for how long"), fed by duty-select.html's
  // shared-pool duty picker. active_duty is an array since Session 113 (a clerk can cover
  // an arbitrary subset of counters, not just one or literally all).
  const DUTY_LABELS_ADMIN = {
    registration:'Registration', admission:'Admission', discharge:'Discharge',
    insurance:'Insurance', billing:'Billing',
  };
  const _fmtDuration = ms => {
    const mins = Math.max(0, Math.round(ms/60000));
    const h = Math.floor(mins/60), m = mins%60;
    return h>0 ? h+'h '+m+'m' : m+'m';
  };
  const _fmtTime = iso => new Date(iso).toLocaleTimeString('en-IN', {hour:'2-digit',minute:'2-digit',timeZone:'Asia/Kolkata'});

  const dutyCounts = {};
  (dutySessionsToday||[]).filter(d=>!d.ended_at).forEach(d => {
    (d.active_duty||[]).forEach(k => { dutyCounts[k] = (dutyCounts[k]||0)+1; });
  });
  const dutyKeys = Object.keys(dutyCounts);
  const liveCoverageHtml = '<div class="cc" style="margin-bottom:14px;padding:12px 16px">'
    +'<div style="font-size:11px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">🔴 Live Front-Office Duty Coverage</div>'
    + (dutyKeys.length
        ? '<div style="display:flex;gap:8px;flex-wrap:wrap">' + dutyKeys.map(k =>
            '<span style="background:#f0faf5;border:1px solid #b7dfc8;border-radius:8px;padding:4px 10px;font-size:12.5px">'
            +_esc(DUTY_LABELS_ADMIN[k]||k)+': <strong>'+dutyCounts[k]+'</strong></span>'
          ).join('') + '</div>'
        : '<div style="font-size:12px;color:var(--text-muted)">No shared-pool clerk is currently signed into an active duty (via the duty selector at login).</div>')
    +'</div>';

  // Duty Roster Log — today's full history (active + already-ended sessions), for
  // end-of-shift cash-drawer reconciliation: which staff member had which drawer open,
  // covering which counter(s), and for how long.
  const rosterRowsHtml = (dutySessionsToday||[]).map(d => {
    const dutiesLabel = (d.active_duty||[]).map(k=>DUTY_LABELS_ADMIN[k]||k).join(' + ') || '—';
    const drawer = d.cash_drawer_id ? _esc(d.cash_drawer_id) : '<span style="color:var(--text-muted)">—</span>';
    const isActive = !d.ended_at;
    const durationMs = (isActive ? Date.now() : new Date(d.ended_at).getTime()) - new Date(d.started_at).getTime();
    const statusHtml = isActive
      ? '<span style="color:#2d7a4f;font-weight:600">🟢 Active</span>'
      : '<span style="color:var(--text-muted)">Ended '+_fmtTime(d.ended_at)+'</span>';
    return '<tr>'
      +'<td style="padding:6px 12px 6px 16px;font-size:12.5px;border-bottom:1px solid #f0f4f2">'+_esc(d.profiles?.full_name||'—')+'</td>'
      +'<td style="padding:6px 10px;font-size:12px;border-bottom:1px solid #f0f4f2">'+_esc(dutiesLabel)+'</td>'
      +'<td style="padding:6px 10px;font-size:12px;text-align:center;border-bottom:1px solid #f0f4f2">'+drawer+'</td>'
      +'<td style="padding:6px 10px;font-size:11px;color:var(--text-muted);text-align:center;border-bottom:1px solid #f0f4f2">'+_fmtTime(d.started_at)+'</td>'
      +'<td style="padding:6px 10px;font-size:11px;text-align:center;border-bottom:1px solid #f0f4f2">'+statusHtml+'</td>'
      +'<td style="padding:6px 10px;font-size:11px;text-align:center;border-bottom:1px solid #f0f4f2">'+_fmtDuration(durationMs)+'</td>'
      +'</tr>';
  }).join('');
  const dutyRosterLogHtml = '<div class="cc" style="margin-bottom:14px;padding:0">'
    +'<div style="padding:12px 16px;border-bottom:1px solid var(--border);font-size:11px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.5px">📋 Duty Roster Log — Today</div>'
    + (rosterRowsHtml
        ? '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">'
          +'<thead><tr style="background:#f5faf7">'
          +'<th style="padding:6px 12px 6px 16px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Staff</th>'
          +'<th style="padding:6px 10px;text-align:left;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Duty / Duties</th>'
          +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Drawer / Till</th>'
          +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Started</th>'
          +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Status</th>'
          +'<th style="padding:6px 10px;text-align:center;font-size:10.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);font-weight:700;border-bottom:1.5px solid var(--border)">Duration</th>'
          +'</tr></thead><tbody>'+rosterRowsHtml+'</tbody></table></div>'
        : '<div style="padding:12px 16px;font-size:12px;color:var(--text-muted)">No duty sessions started today yet.</div>')
    +'</div>';

  wrap.innerHTML = '<div style="font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:var(--text-muted);font-weight:700;margin-bottom:8px">Staffing Plan — UG Intake '+ug+(pgList.length?' · '+pgList.length+' PG dept(s)':'')+'</div>'
    + summaryBannerHtml
    + liveCoverageHtml
    + dutyRosterLogHtml
    + sectionsHtml
    + _renderComplianceLegend()
    + '<div style="font-size:11px;color:var(--text-muted);margin-top:8px">The role-by-role breakdown above scales with UG intake and PG seats sanctioned. The summary at the top is the same canonical total as HR → NCISM Requirements — they can\'t disagree.</div>';
}

// ── Departmental Staff Distribution ──────────────────────────────────
// Administration designations that can stand in as Dept Admin/Acting HOD for
// a department with no dedicated senior staff of its own (Screening OPD, the
// synthetic OPD umbrella section, etc.) -- Dr. Venkatesh's explicit ask,
// Session 137: Medical Superintendent/Deputy MS/RMOs already have real
// hospital-wide operational oversight authority (Sch XX/1-3).
const OVERSIGHT_DESIGS = ['medical_superintendent','deputy_medical_superintendent','resident_medical_officer'];

// Session 137 (part 2): departments with no faculty of their own can borrow a
// SPECIFIC other department's faculty as Dept Admin candidates, per
// Dr. Venkatesh's explicit per-department mapping -- keyed by _deptKey()
// (category for these non-NCISM-coded sections), value is the source
// department's ncism_code. Only that source dept's FACULTY_DESIGS staff are
// added, not its whole roster.
const DEPT_ADMIN_BORROW_FACULTY = {
  OT: 'SHAL', IPD_SURGICAL: 'SHAL', LABOUR_ROOM: 'PST', KRIYAKALPA: 'SHAK',
  DIET_PATHYA: 'SW', PHYSIOTHERAPY: 'PK', DIAGNOSTICS: 'RNV', PHARMACY: 'DG',
};

async function _renderDeptStaff() {
  const wrap = document.getElementById('dept-staff-wrap');
  // Preserve which department cards were expanded before this re-render (e.g.
  // after assigning a Dept Admin) -- a fresh render with nothing open (first
  // load / tab switch) stays all-collapsed, matching NCISM Requirements.
  const openDeptKeys = new Set([...wrap.querySelectorAll('.ncism-zs.z-open')].map(el=>el.dataset.zoneKey).filter(Boolean));
  wrap.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div>';

  const today = todayLocalStr();
  const [{ data:tRow },{ data:depts },{ data:allStaff },{ data:rosterRows },{ data:opds },{ data:bedsRows }] = await Promise.all([
    supabase.from('tenants').select('ug_intake').eq('id',tenantId).single(),
    supabase.from('departments').select('id,name,ncism_code,category,parent_department_id,is_active,is_pg_dept,pg_seats_sanctioned,acting_hod_profile_id').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('profiles').select('id,full_name,role,designation,department_id,scope_department_id,is_active,status').eq('tenant_id',tenantId),
    supabase.from('duty_roster').select('department_id,profile_id,shift_type,is_confirmed').eq('tenant_id',tenantId).eq('shift_date',today),
    supabase.from('opds').select('id,name,ncism_code').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('beds').select('department_id').eq('tenant_id',tenantId),
  ]);
  const bedTotals = _computeIpdBedTotals(depts, bedsRows);

  const ugRaw=tRow?.ug_intake||0;
  const ug=[60,100,150,200].includes(ugRaw)?ugRaw:(ugRaw>=150?150:ugRaw>=100?100:ugRaw>0?60:0);
  const activeStaff=(allStaff||[]).filter(s=>s.is_active);
  const staffById={}; activeStaff.forEach(s=>{staffById[s.id]=s;});
  // Tenant-wide oversight candidates (Administration's MS/Deputy MS/RMOs) --
  // offered as EXTRA picker options on every department, on top of that
  // department's own staff, since these positions have hospital-wide
  // authority and a department may have no dedicated senior staff of its own.
  const oversightCandidates = activeStaff.filter(s=>OVERSIGHT_DESIGS.includes(s.designation));
  // Source-department lookup for DEPT_ADMIN_BORROW_FACULTY, by real ncism_code.
  const deptByNcismCode={}; (depts||[]).forEach(d=>{ if(d.ncism_code) deptByNcismCode[d.ncism_code]=d; });

  // Group staff by department_id
  const byDept={};
  activeStaff.forEach(s=>{
    const did=s.department_id||'__none__';
    if(!byDept[did])byDept[did]=[];
    byDept[did].push(s);
  });

  // Today's OPD rotational duty, keyed by "departmentId|profileId"
  const SHIFT_LABELS={morning:'Morning',afternoon:'Afternoon',night:'Night',on_call:'On-Call'};
  const dutyMap={};
  (rosterRows||[]).forEach(r=>{
    const k=r.department_id+'|'+r.profile_id;
    (dutyMap[k]=dutyMap[k]||[]).push(r);
  });
  const dutyChip=(deptId,profileId)=>{
    const rows=dutyMap[deptId+'|'+profileId];
    if(!rows||!rows.length) return '<span style="font-size:10px;color:#b91c1c;margin-left:4px">· not rostered today</span>';
    return rows.map(r=>'<span style="font-size:10px;background:#e8f0ff;color:#1a308b;border-radius:6px;padding:1px 6px;margin-left:4px">'+_esc(SHIFT_LABELS[r.shift_type]||r.shift_type)+(r.is_confirmed?'':' (tentative)')+'</span>').join('');
  };

  // Designation order from DESIGS.lv (lower = senior)
  const _lv=d=>DESIG_MAP[d]?.lv??99;
  const _dl=d=>DESIG_MAP[d]?.l||d||'—';
  const _dd=d=>DESIG_MAP[d]?.d||'';

  // Intern expected count = UG intake (all rotating through depts)
  const expectedInterns=ug||0;

  // Build a card per department
  const INTERN_DESIGS=['intern','pg_scholar','nursing_intern'];
  const FACULTY_DESIGS=['hod','professor','associate_professor','assistant_professor'];
  const SENIOR_RES=['senior_resident','junior_resident'];

  // Session 137: Dept Admin / Acting HOD assignment pickers -- collapsed by
  // default, toggled open via toggleAssignPicker(). Pool = this department's
  // own staff + tenant-wide oversight candidates (Administration's MS/Deputy
  // MS/RMOs, Session 137), so a department with no dedicated senior staff of
  // its own (Screening OPD, the OPD umbrella section) can still be assigned a
  // real Dept Admin / acting HOD. super_admin/Medical Director/Principal only.
  // domKey disambiguates DOM ids when the same real dept.id is rendered as TWO
  // separate cards (Panchakarma/Swasthavritta&Yoga -- one top-level
  // operational section, one faculty-only clone nested under OPD, Session
  // 137 part 2) -- deptId (used in the actual DB write) stays the real id
  // either way, only the element ids/keys need to differ so the two cards'
  // Change buttons/accordions don't collide via a shared getElementById match.
  function _deptAdminPickerHtml(deptId,domKey,pool,explicitAdmin){
    const pickId='dept-admin-picker-'+domKey;
    const selId='dept-admin-select-'+domKey;
    const options=pool.map(s=>'<option value="'+_esc(s.id)+'"'+(explicitAdmin&&explicitAdmin.id===s.id?' selected':'')+'>'+_esc(s.full_name||'?')+' ('+_esc(_dl(s.designation))+')</option>').join('');
    return '<button class="btn-outline" style="font-size:10px;padding:2px 8px;margin-left:6px" data-onclick="toggleAssignPicker" data-onclick-a0="'+_esc(pickId)+'">✏️ Change</button>'
      +'<div id="'+_esc(pickId)+'" style="display:none;margin-top:6px;gap:6px;align-items:center;flex-wrap:wrap">'
        +(pool.length
          ?'<select id="'+_esc(selId)+'" style="height:28px;border:1.5px solid var(--border);border-radius:6px;padding:0 6px;font-size:11.5px">'+options+'</select>'
            +'<button class="btn-outline" style="font-size:11px;padding:3px 10px" data-onclick="assignDeptAdminFromCard" data-onclick-a0="'+_esc(deptId)+'" data-onclick-a1="'+_esc(selId)+'">Assign</button>'
          :'<span style="font-size:11px;color:var(--text-muted)">No staff available to assign.</span>')
        +(explicitAdmin?'<button class="btn-outline" style="font-size:11px;padding:3px 10px;color:#c0392b;border-color:#e0b0b0" data-onclick="resetDeptAdminToDefault" data-onclick-a0="'+_esc(explicitAdmin.id)+'" data-onclick-a1="'+_esc(explicitAdmin.full_name||'this staff member')+'">↺ Reset to Default</button>':'')
      +'</div>';
  }

  // Same picker UI, writing to departments.acting_hod_profile_id instead --
  // deliberately a SEPARATE field from Dept Admin (a department can have a
  // different acting HOD and Dept Admin at once) and from profiles.designation
  // (an acting HOD assignment here must never be mistaken for a real Schedule
  // I faculty appointment).
  function _hodPickerHtml(deptId,domKey,pool,explicitHod){
    const pickId='hod-picker-'+domKey;
    const selId='hod-select-'+domKey;
    const options=pool.map(s=>'<option value="'+_esc(s.id)+'"'+(explicitHod&&explicitHod.id===s.id?' selected':'')+'>'+_esc(s.full_name||'?')+' ('+_esc(_dl(s.designation))+')</option>').join('');
    return '<button class="btn-outline" style="font-size:10px;padding:2px 8px;margin-left:6px" data-onclick="toggleAssignPicker" data-onclick-a0="'+_esc(pickId)+'">✏️ Change</button>'
      +'<div id="'+_esc(pickId)+'" style="display:none;margin-top:6px;gap:6px;align-items:center;flex-wrap:wrap">'
        +(pool.length
          ?'<select id="'+_esc(selId)+'" style="height:28px;border:1.5px solid var(--border);border-radius:6px;padding:0 6px;font-size:11.5px">'+options+'</select>'
            +'<button class="btn-outline" style="font-size:11px;padding:3px 10px" data-onclick="assignActingHodFromCard" data-onclick-a0="'+_esc(deptId)+'" data-onclick-a1="'+_esc(selId)+'">Assign</button>'
          :'<span style="font-size:11px;color:var(--text-muted)">No staff available to assign.</span>')
        +(explicitHod?'<button class="btn-outline" style="font-size:11px;padding:3px 10px;color:#c0392b;border-color:#e0b0b0" data-onclick="resetActingHodToDefault" data-onclick-a0="'+_esc(deptId)+'" data-onclick-a1="'+_esc(explicitHod.full_name||'this staff member')+'">↺ Reset to Default</button>':'')
      +'</div>';
  }

  function _deptCard(dept,staff,opts={}){
    const sorted=[...staff].sort((a,b)=>_lv(a.designation)-_lv(b.designation));
    // Explicit acting-HOD assignment (departments.acting_hod_profile_id, Session
    // 137) wins over the designation-based hod/professor match -- lets a
    // department with no dedicated faculty of its own (Screening OPD) name a
    // real person without touching anyone's actual designation.
    const explicitHod = dept?.acting_hod_profile_id ? staffById[dept.acting_hod_profile_id] : null;
    const hod=explicitHod || sorted.find(s=>['hod','professor'].includes(s.designation)||s.role==='dept_admin');
    const actingHod=!hod?(opts.actingHod||null):null;
    const faculty=sorted.filter(s=>FACULTY_DESIGS.includes(s.designation));
    const residents=sorted.filter(s=>SENIOR_RES.includes(s.designation));
    const interns=sorted.filter(s=>INTERN_DESIGS.includes(s.designation));
    const others=sorted.filter(s=>!FACULTY_DESIGS.includes(s.designation)&&!SENIOR_RES.includes(s.designation)&&!INTERN_DESIGS.includes(s.designation));
    // Interns/HOD row shown only for clinical/academic departments (has an
    // ncism_code) -- a non-clinical section like Finance & Accounts has no
    // HOD/Professor concept at all (Session 137, Dr. Venkatesh's explicit ask).
    const isClinical=!!(dept?.ncism_code);
    // Session 137 part 2: Panchakarma/Swasthavritta&Yoga are rendered as TWO
    // cards from the same real dept.id -- a faculty-only clone nested under
    // OPD (dept._facultyOnlyView, built by _buildOpdChildren) and their own
    // top-level operational section. domKey disambiguates DOM ids between the
    // two; the real dept.id is still used for every DB write either way.
    const isFacultyOnlyClone = !!dept?._facultyOnlyView;
    const domKey = dept.id + (isFacultyOnlyClone ? '-opdclone' : '');
    // Any card rendered as an OPD-section child that has a real Schedule I
    // faculty ladder (the 6 teaching depts + the PK/SW OPD clones) is
    // faculty-only in its PICKER too -- "no other staff except their
    // respective faculties," applied uniformly across every such OPD card per
    // Dr. Venkatesh's explicit instruction. Screening OPD is an OPD child but
    // NOT in SCHEDULE_I_CODES (no faculty ladder), so it correctly falls
    // through to the general oversight-candidate rule below instead.
    const isScheduleITeaching = !!(dept?.ncism_code && SCHEDULE_I_CODES.includes(dept.ncism_code));
    const facultyOnlyPicker = !!opts.isOpdChild && isScheduleITeaching;
    // Dept Admin resolution (Session 137): an explicit scope_department_id
    // assignment (made via the picker below, or the legacy All Staff action)
    // always wins; otherwise a clinical dept's HOD/Professor IS the Dept Admin
    // by default -- no separate designation needed. Non-clinical depts have no
    // default at all until someone is explicitly assigned.
    // Must search activeStaff (tenant-wide, closure var), NOT just this dept's
    // own `staff` array -- the picker can assign an oversight candidate (MS/
    // Deputy MS/RMO) whose OWN department_id differs from this card's dept, so
    // they'd never be found in `staff` even though the write succeeded (real
    // bug caught live: assignment silently appeared to not persist).
    const explicitAdmin=activeStaff.find(s=>s.scope_department_id===dept.id) || staff.find(s=>s.role==='dept_admin');
    const admin=explicitAdmin || (isClinical ? hod : null);
    const adminIsAutoHod = !explicitAdmin && !!admin;
    const deptCode=dept?.ncism_code?('NCISM: '+dept.ncism_code):(dept?.category?('Section: '+dept.category):'Non-NCISM');
    const isPG=dept?.is_pg_dept;
    const pgSeats=dept?.pg_seats_sanctioned||0;
    const showDuty=!!(opts.showDuty&&dept);
    const badge=s=>'<span title="'+_esc(_dd(s.designation))+'" style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;background:#f0faf5;border:1px solid #b7dfc8;color:#1a4a2e;margin:2px">'+_esc(s.full_name||'?')+'<span style="color:var(--text-muted);margin-left:4px">'+_esc(_dl(s.designation))+'</span>'+(showDuty?dutyChip(dept.id,s.id):'')+'</span>';
    const emptyChip=label=>'<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;background:#fff0f0;border:1px solid #fca5a5;color:#b91c1c;margin:2px">'+label+' — not assigned</span>';
    // Assignment picker candidate pool (Session 137 part 2):
    // - Faculty-only OPD cards (teaching depts + PK/SW OPD clones): ONLY this
    //   department's own Professor/Assoc/Asst/HOD staff -- no oversight
    //   candidates, no other staff types, per Dr. Venkatesh's explicit
    //   "applied to all OPDs" instruction.
    // - Everything else: this department's own staff + tenant-wide oversight
    //   candidates (MS/Deputy MS/RMO) + (if mapped) a SPECIFIC other
    //   department's faculty via DEPT_ADMIN_BORROW_FACULTY.
    let pickerPool;
    if(facultyOnlyPicker){
      pickerPool = staff.filter(s=>FACULTY_DESIGS.includes(s.designation));
    } else {
      const borrowCode = DEPT_ADMIN_BORROW_FACULTY[_deptKey(dept)];
      const borrowedDept = borrowCode ? deptByNcismCode[borrowCode] : null;
      const borrowedFaculty = borrowedDept ? activeStaff.filter(s=>s.department_id===borrowedDept.id && FACULTY_DESIGS.includes(s.designation)) : [];
      const seen=new Set(); pickerPool=[];
      [...staff,...oversightCandidates,...borrowedFaculty].forEach(s=>{if(!seen.has(s.id)){seen.add(s.id);pickerPool.push(s);}});
    }

    let rows='';
    // Dept Admin row -- clinical depts default to their HOD/Professor
    // automatically; only super_admin/Medical Director/Principal can override
    // via the picker (restricted to the org's designated approvers, per
    // Dr. Venkatesh's explicit instruction).
    const canAssignDeptAdmin = role==='super_admin' || APEX_DESIGS.includes(profile?.designation);
    // Session 350 (owner addition A): the Dept Admin picker sets the department SCOPE (= HOD access under rule D), which only an
    // active Super Admin may change -- for Medical Director / Principal the database matched 0 rows while the page said "assigned"
    const canAssignScope = role==='super_admin';
    const adminCell=(admin?badge(admin):emptyChip('Dept Admin'))
      +(adminIsAutoHod?'<span style="font-size:10.5px;color:var(--text-muted);margin-left:2px">(default — HOD)</span>':'')
      +(canAssignScope?_deptAdminPickerHtml(dept.id,domKey,pickerPool,explicitAdmin):'');
    rows+='<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid #f0f4f2">'
      +'<div style="min-width:120px;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;padding-top:3px">Dept Admin</div>'
      +'<div style="flex:1">'+adminCell+'</div></div>';
    // HOD row (falls back to an acting HOD borrowed from another dept, e.g. IPD → Shalya HOD)
    if(isClinical||actingHod){
      const hodCell=(hod?badge(hod)
        :actingHod?(badge(actingHod)+'<span style="font-size:11px;color:var(--text-muted);margin-left:4px">('+_esc(opts.actingHodNote||'acting')+')</span>')
        :emptyChip('HOD/Professor'))
        +(explicitHod?'<span style="font-size:10.5px;color:var(--text-muted);margin-left:2px">(assigned)</span>':'')
        +(canAssignDeptAdmin?_hodPickerHtml(dept.id,domKey,pickerPool,explicitHod):'');
      rows+='<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid #f0f4f2">'
        +'<div style="min-width:120px;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;padding-top:3px">Head of Dept</div>'
        +'<div style="flex:1">'+hodCell+'</div></div>';
    }
    // Faculty row
    if(faculty.length||isPG){
      rows+='<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid #f0f4f2">'
        +'<div style="min-width:120px;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;padding-top:3px">Faculty</div>'
        +'<div style="flex:1">'+(faculty.length?faculty.map(badge).join(''):emptyChip('Faculty'))+'</div></div>';
    }
    // Session 137 part 2: a faculty-only OPD clone (Panchakarma/Swasthavritta&
    // Yoga's OPD-nested twin) shows ONLY the Dept Admin/HOD/Faculty rows above
    // -- Residents/Interns/Others belong on its sibling top-level operational
    // section instead, which shares the same real dept.id/staff and already
    // renders them (Dr. Venkatesh's explicit example: Panchakarma's own
    // section shows Faculty+Residents+Interns+Admin+Nursing+Therapy together).
    if(!isFacultyOnlyClone){
    // Senior/Junior Residents
    if(residents.length||isPG){
      rows+='<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid #f0f4f2">'
        +'<div style="min-width:120px;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;padding-top:3px">'+(isPG?'Residents (PG)':'Residents')+'</div>'
        +'<div style="flex:1">'+(residents.length?residents.map(badge).join(''):(isPG?emptyChip('Senior Resident'):'<span style="font-size:12px;color:var(--text-muted)">None assigned</span>'))+'</div></div>';
    }
    // Interns — show for all depts (clinical determined by ncism_code)
    if(interns.length||isClinical){
      const internChip=interns.length
        ?interns.map(s=>'<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;background:#fef9ec;border:1px solid #f5c842;color:#854d0e;margin:2px">'+_esc(s.full_name||'?')+'<span style="color:var(--text-muted);margin-left:4px">'+_esc(_dl(s.designation))+'</span></span>').join('')
        :'<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;background:#fff0f0;border:1px solid #fca5a5;color:#b91c1c;margin:2px">No interns assigned ⚠️</span>';
      rows+='<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid #f0f4f2">'
        +'<div style="min-width:120px;font-size:11px;font-weight:700;color:#854d0e;text-transform:uppercase;padding-top:3px">Interns</div>'
        +'<div style="flex:1">'+internChip+'</div></div>';
    }
    // Others (clinical staff, nursing, etc.)
    if(others.length){
      const groups={};
      others.forEach(s=>{const c=DESIG_MAP[s.designation]?.cat||'Other';if(!groups[c])groups[c]=[];groups[c].push(s);});
      Object.entries(groups).sort(([a],[b])=>a.localeCompare(b)).forEach(([cat,members])=>{
        rows+='<div style="display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid #f0f4f2">'
          +'<div style="min-width:120px;font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;padding-top:3px">'+_esc(cat)+'</div>'
          +'<div style="flex:1">'+members.map(badge).join('')+'</div></div>';
      });
    }
    }
    // Session 383 (§363; owner, rehearsal 9 Nov): EVERY configured department card has a real ＋ Invite to this department button, empty
    // ones too (it was only a link inside the empty-department sentence); it opens Invite one person with the department filled in
    if(!staff.length){rows='<div style="padding:12px 0;color:var(--text-muted);font-size:13px">No active staff assigned to this department. Assign staff via <strong>All Staff</strong> tab or invite new members.</div>';}
    if(dept){rows+='<div style="padding:8px 0 2px"><button type="button" class="dept-invite-btn" data-onclick="openInviteOne" data-onclick-a0="'+_esc(dept.id)+'" style="min-height:44px;padding:0 14px;font-size:12.5px;background:#fff;color:var(--green-deep);border:1.5px solid var(--green-deep);border-radius:8px;cursor:pointer">＋ Invite to this department</button></div>';}

    const pgBadge=isPG?('<span style="background:#fef9ec;border:1px solid #f5c842;color:#854d0e;padding:1px 8px;border-radius:8px;font-size:11px;margin-left:6px">PG — '+pgSeats+' seats</span>'):'';

    // Session 137: each department card is now its own click-to-expand
    // accordion (reuses the same ncism-zs/-zh/-zb/-arr classes + z-open state
    // as the NCISM Requirements tab, per Dr. Venkatesh's explicit ask for
    // consistent behaviour) -- collapsed by default, state preserved across
    // re-renders via openDeptKeys below. domKey (not dept.id) keeps this
    // unique between Panchakarma/SW's two rendered instances (Session 137 part 2).
    return '<div class="cc ncism-zs" data-zone-key="'+_esc('dept-'+domKey)+'" style="margin-bottom:12px">'
      +'<div class="cc-hd ncism-toggle" style="border-bottom:1px solid var(--border);padding-bottom:10px;margin-bottom:4px;cursor:pointer">'
        +'<div>'
          +'<div style="font-weight:700;font-size:14px">'+_esc(dept?dept.name:'—')+pgBadge+'</div>'
          +'<div style="font-size:11px;color:var(--text-muted);margin-top:2px">'+_esc(deptCode)+' · <strong>'+staff.length+'</strong> active staff</div>'
        +'</div>'
        +'<div style="display:flex;align-items:center;gap:6px">'
          +(!isFacultyOnlyClone&&interns.length===0&&isClinical?'<span style="background:#fff0f0;border:1px solid #fca5a5;color:#b91c1c;padding:2px 8px;border-radius:8px;font-size:11px">⚠️ No interns</span>':'')
          +(hod?'<span style="background:#f0faf5;border:1px solid #b7dfc8;color:#1a4a2e;padding:2px 8px;border-radius:8px;font-size:11px">HoD ✅</span>':'<span style="background:#fff0f0;border:1px solid #fca5a5;color:#b91c1c;padding:2px 8px;border-radius:8px;font-size:11px">No HoD</span>')
          +'<span class="ncism-arr">▼</span>'
        +'</div>'
      +'</div>'
      +'<div class="ncism-zb"><div style="padding:0 4px">'+rows+'</div></div>'
      +'</div>';
  }

  // Stat chips at top
  const totalActive=activeStaff.length;
  const totalAssigned=activeStaff.filter(s=>s.department_id).length;
  const totalInterns=activeStaff.filter(s=>INTERN_DESIGS.includes(s.designation)).length;
  const totalFaculty=activeStaff.filter(s=>FACULTY_DESIGS.includes(s.designation)).length;
  const unassigned=(byDept['__none__']||[]);
  const deptsWithNoHoD=(depts||[]).filter(d=>{
    const ds=byDept[d.id]||[];
    return !ds.find(s=>['hod','professor'].includes(s.designation)||s.role==='dept_admin');
  });
  // Clinical = any dept with an NCISM code
  const clinicalDepts=(depts||[]).filter(d=>!!d.ncism_code);
  const deptsNoInterns=clinicalDepts.filter(d=>!(byDept[d.id]||[]).some(s=>INTERN_DESIGS.includes(s.designation)));

  const statChips='<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px">'
    +'<div style="background:#f0faf5;border:1px solid #b7dfc8;border-radius:10px;padding:8px 16px;min-width:110px">'
      +'<div style="font-size:20px;font-weight:700;color:var(--green-deep)">'+totalActive+'</div>'
      +'<div style="font-size:11px;color:var(--text-muted)">Active Staff</div></div>'
    +'<div style="background:#f0faf5;border:1px solid #b7dfc8;border-radius:10px;padding:8px 16px;min-width:110px">'
      +'<div style="font-size:20px;font-weight:700;color:var(--green-deep)">'+totalAssigned+'</div>'
      +'<div style="font-size:11px;color:var(--text-muted)">Dept Assigned</div></div>'
    +'<div style="background:#f0faf5;border:1px solid #b7dfc8;border-radius:10px;padding:8px 16px;min-width:110px">'
      +'<div style="font-size:20px;font-weight:700;color:var(--green-deep)">'+totalFaculty+'</div>'
      +'<div style="font-size:11px;color:var(--text-muted)">Faculty</div></div>'
    +'<div style="background:'+(totalInterns>0?'#fef9ec':'#fff0f0')+';border:1px solid '+(totalInterns>0?'#f5c842':'#fca5a5')+';border-radius:10px;padding:8px 16px;min-width:110px">'
      +'<div style="font-size:20px;font-weight:700;color:'+(totalInterns>0?'#854d0e':'#b91c1c')+'">'+totalInterns+'</div>'
      +'<div style="font-size:11px;color:var(--text-muted)">Interns in System</div>'
      +(expectedInterns>0?'<div style="font-size:10px;color:var(--text-muted)">Expected: ~'+expectedInterns+'</div>':'')
    +'</div>'
    +(deptsWithNoHoD.length?'<div style="background:#fff0f0;border:1px solid #fca5a5;border-radius:10px;padding:8px 16px;min-width:110px"><div style="font-size:20px;font-weight:700;color:#b91c1c">'+deptsWithNoHoD.length+'</div><div style="font-size:11px;color:var(--text-muted)">Depts without HoD</div></div>':'')
    +(deptsNoInterns.length?'<div style="background:#fff0f0;border:1px solid #fca5a5;border-radius:10px;padding:8px 16px;min-width:110px"><div style="font-size:20px;font-weight:700;color:#b91c1c">'+deptsNoInterns.length+'</div><div style="font-size:11px;color:var(--text-muted)">Clinical Depts — No Interns</div></div>':'')
    +'</div>';

  // Intern note banner
  const internBanner=expectedInterns>0&&totalInterns<expectedInterns
    ?'<div style="background:#fef9ec;border:1px solid #f5c842;border-radius:8px;padding:10px 16px;margin-bottom:12px;font-size:13px">'
      +'⚠️ <strong>Interns:</strong> Your college has a UG intake of '+ug+'. Approximately <strong>'+expectedInterns+' interns</strong> should be rotating through clinical departments at any time. Currently <strong>'+totalInterns+' interns</strong> are recorded in the system. '
      +'Interns are invited with the position <em>Intern</em> (they do not use staff places): <button type="button" data-onclick="openInviteOne" style="background:none;border:none;padding:0;color:var(--green-mid);text-decoration:underline;cursor:pointer;font:inherit">＋ Invite one person</button>.'
    +'</div>'
    :(totalInterns>0?'<div style="background:#f0faf5;border:1px solid #b7dfc8;border-radius:8px;padding:10px 16px;margin-bottom:12px;font-size:13px">✅ Intern rotation tracking active — '+totalInterns+' interns in system.</div>':'');

  // Org chart — Super Admin at top, then the 12 fixed sections (Administration → Security)
  const shalyaDept=(depts||[]).find(d=>d.ncism_code==='SHAL');
  const shalyaHod=shalyaDept?(byDept[shalyaDept.id]||[]).find(s=>['hod','professor'].includes(s.designation)||s.role==='dept_admin'):null;

  const tree=buildDeptTree(depts||[], opds||[]);
  const superAdmin=activeStaff.find(s=>s.role==='super_admin');
  let cardsHtml='<div class="cc" style="margin-bottom:14px;text-align:center;background:#1a4a2e;color:#fff">'
    +'<div style="padding:14px 16px">'
      +'<div style="font-size:11px;text-transform:uppercase;letter-spacing:.5px;opacity:.75">Organisation Head</div>'
      +'<div style="font-weight:700;font-size:16px;margin-top:2px">👑 '+_esc(superAdmin?.full_name||'Super Admin')+'</div>'
    +'</div></div>';

  tree.forEach(node=>{
    const {def,dept,children}=node;
    if(!dept){
      cardsHtml+='<div class="cc" style="margin-bottom:12px;opacity:.65">'
        +'<div class="cc-hd"><span class="cc-title">'+def.icon+' '+_esc(def.label)+'</span>'
        +'<span style="font-size:11px;color:var(--text-muted)">Not yet configured — click <strong>Seed HR Org Structure</strong> above</span></div></div>';
      return;
    }
    const roll=sectionRollup(node,ug,byDept,bedTotals);
    const pillColor=!roll.mandated?'#6b7280':roll.gap>0?'#c0392b':'#2d7a4f';
    const pillText=!roll.mandated
      ?roll.headcount+' staff (not NCISM-mandated)'
      :'Req '+roll.required+' · Actual '+roll.actual+(roll.gap>0?' · Gap −'+roll.gap:' · ✅ met');

    const cardOpts=(def.key==='IPD_PARENT'&&!(byDept[dept.id]||[]).find(s=>['hod','professor'].includes(s.designation)||s.role==='dept_admin'))
      ?{actingHod:shalyaHod, actingHodNote:'via Shalya HOD'}
      :{};
    let bodyHtml=_deptCard(dept,byDept[dept.id]||[],cardOpts);
    children.forEach(c=>{
      const sharedNote=c._sharedWith?'<div style="font-size:10px;color:var(--text-muted);margin:-4px 0 6px">Shared teaching faculty pool with '+_esc(c._sharedWith)+' (NCISM Note 2: ~50% each speciality)</div>':'';
      bodyHtml+='<div style="margin-left:20px;border-left:2px solid var(--border);padding-left:12px;margin-top:8px">'
        +sharedNote
        +_deptCard(c,byDept[c.id]||[],def.key==='OPD_PARENT'?{showDuty:true,isOpdChild:true}:{})
        +'</div>';
    });

    cardsHtml+='<details class="cc" style="margin-bottom:14px;padding:0" open>'
      +'<summary style="cursor:pointer;list-style:none;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding:12px 16px;border-bottom:1px solid var(--border)">'
        +'<span style="font-weight:700;font-size:15px">'+def.icon+' '+_esc(def.label)
          +(children.length?' <span style="font-size:11px;font-weight:400;color:var(--text-muted)">('+children.length+' sub-section'+(children.length>1?'s':'')+')</span>':'')
        +'</span>'
        +'<span style="background:'+pillColor+'18;color:'+pillColor+';border:1px solid '+pillColor+'55;padding:2px 10px;border-radius:10px;font-size:12px;font-weight:600">'+pillText+'</span>'
      +'</summary>'
      +'<div style="padding:12px 16px">'+bodyHtml+'</div>'
      +'</details>';
  });

  // Unassigned staff section
  let unassignedHtml='';
  if(unassigned.length){
    const ugBadges=unassigned.sort((a,b)=>_lv(a.designation)-_lv(b.designation)).map(s=>'<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;background:#f8f8f0;border:1px solid #e0dfc0;color:#555;margin:2px">'+_esc(s.full_name||'?')+' <span style="color:var(--text-muted)">'+_esc(_dl(s.designation))+' / '+_esc(s.role)+'</span></span>').join('');
    unassignedHtml='<div class="cc" style="margin-bottom:12px">'
      +'<div class="cc-hd"><span class="cc-title">⚠️ Staff Without Department Assignment ('+unassigned.length+')</span></div>'
      +'<div style="padding:10px 4px;font-size:12px;color:var(--text-muted);margin-bottom:8px">These active profiles have no department set. Assign them via <strong>All Staff</strong> tab.</div>'
      +'<div>'+ugBadges+'</div></div>';
  }

  wrap.innerHTML = '<div style="padding:16px">'
    +'<div style="font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px">Organisation Chart — Super Admin → 12 Sections → Staff Hierarchy</div>'
    +statChips+internBanner+cardsHtml+unassignedHtml
    +'<div style="font-size:11px;color:var(--text-muted);margin-top:8px">* Assign departments via <strong>All Staff</strong> tab → designation dropdown. Intern rotation: profiles with designation <em>Intern / PG Scholar</em> assigned to their current dept. Hover a staff name for its job description. OPD sub-sections show today\'s duty-roster shift (set in <a href="roster.html" style="color:var(--green-mid)">roster.html</a>). Click a department card\'s header to expand/collapse it (same behaviour as the NCISM Requirements tab).</div>'
    +'</div>';

  // Session 137: each department card is its own accordion (see _deptCard) --
  // delegate its header clicks once, and restore whichever cards were open
  // before this re-render (openDeptKeys, captured at the top of this function).
  if (!wrap._deptClickBound) {
    wrap._deptClickBound = true;
    wrap.addEventListener('click', e => {
      const hdr = e.target.closest('.ncism-toggle');
      if (hdr) hdr.closest('.ncism-zs')?.classList.toggle('z-open');
    });
  }
  wrap.querySelectorAll('.ncism-zs[data-zone-key]').forEach(el=>{
    if (openDeptKeys.has(el.dataset.zoneKey)) el.classList.add('z-open');
  });
}

window.filterStaff = function(){
  const q=(document.getElementById('hr-search').value||'').toLowerCase();
  const r=document.getElementById('hr-role-filter').value;
  const d=document.getElementById('hr-dept-filter').value;
  renderStaffTable((window._staffAll||[]).filter(s=>
    (!q||(s.full_name||'').toLowerCase().includes(q)||(s.phone||'').includes(q)) &&
    (!r||s.role===r) && (!d || (d==='__none__' ? !s.department_id : s.department_id===d))
  ));
};

// Session 350 (TODO §214): for a Dept Admin, grey out what only the Super Admin may change -- the whole row (own row, an admin, a
// powerful position, another department) or the powerful options -- with the reason as the tooltip. A mirror of
// dept_admin_update_designation(); the server decides (a scoped account's trainee <-> not change is refused there, with its reason).
function _lockDesigSelect(sel, s){
  if (role === 'super_admin') return;
  const myScope = profile?.scope_department_id || null;
  const why = s.id === profile?.id ? 'Only the Super Admin can change your own designation.'
    : (['super_admin','dept_admin'].includes(s.role) || s.secondary_role === 'dept_admin') ? 'Only the Super Admin can change the designation of an admin.'
    : isPowerfulPosition(s.role, s.designation) ? 'Only the Super Admin can give or remove this position.'
    : (myScope && s.department_id !== myScope) ? 'A Dept Admin can change designations only in their own department.'
    : '';
  if (why) { sel.disabled = true; sel.title = why; sel.setAttribute('aria-label', 'Designation (locked): ' + why); return; }
  sel.querySelectorAll('option').forEach(o=>{
    if (o.value && isPowerfulPosition(null, o.value)) { o.disabled = true; o.textContent = o.textContent + ' (Super Admin only)'; }
  });
}

function renderStaffTable(staff){
  const tbody=document.getElementById('staff-tbody');
  if(!staff.length){tbody.innerHTML=`<tr><td colspan="9"><div class="empty"><div class="empty-ico">👥</div><div class="empty-ttl">No staff found</div></div></td></tr>`;return;}
  const canPromote = role === 'super_admin';
  let _prevDeptGroup;
  tbody.innerHTML=staff.map(s=>{
    let groupHeader = '';
    if (s.dept_name !== _prevDeptGroup) {
      _prevDeptGroup = s.dept_name;
      groupHeader = `<tr><td colspan="9" style="background:var(--green-light);color:var(--green-deep);font-weight:700;font-size:11px;padding:6px 10px;text-transform:uppercase;letter-spacing:.5px">${_esc(s.dept_name==='—'?'No Department Assigned':s.dept_name)}</td></tr>`;
    }
    const isFullAdmin = ['super_admin','dept_admin'].includes(s.role);
    const hasSecondaryAdmin = s.secondary_role === 'dept_admin';
    const hasFullAccess = isFullAdmin || hasSecondaryAdmin;
    const showPromote = canPromote && s.is_active && !hasFullAccess;
    const showRevoke  = canPromote && s.is_active && !isFullAdmin && hasSecondaryAdmin;
    const showGrantMonitor  = canPromote && s.is_active && !hasFullAccess && !s.has_monitoring_access;
    const showRevokeMonitor = canPromote && s.is_active && !hasFullAccess && s.has_monitoring_access;
    const showScopeDept   = canPromote && s.is_active && !hasFullAccess && !s.scope_department_id && s.department_id;
    const showUnscopeDept = canPromote && s.is_active && !hasFullAccess && s.scope_department_id;
    const showDelete  = ['rejected','pending_approval'].includes(s.status);
    // Reactivate moved to the dedicated Terminated Staff tab (Session 154) -- terminated staff
    // (status='inactive') are now excluded from window._staffAll entirely (loadHR()'s query),
    // so this row template never even sees one; no in-place Reactivate button needed here.
    // Stacked in a fixed-width flex column (not left as bare inline-block
    // buttons) -- a row with several conditional actions at once (Dr Dms's
    // Add Admin Access + Revoke Monitoring + Remove Scope, e.g.) previously
    // let each button keep its own natural (unwrapped) text width, so once
    // the auto table layout squeezed this column down, the longest button
    // simply overflowed past the table/page's right edge instead of wrapping
    // -- real bug Dr. Venkatesh screenshotted (the whole page "exceeding the
    // screen"). Each button below is now width:100% of a capped 168px
    // column, so its own label wraps onto a 2nd line instead of bleeding out.
    let actionCell = '';
    const _actBtn='style="font-size:11px;padding:4px 8px;width:100%;box-sizing:border-box;white-space:normal;text-align:left"';
    const _actBtnDanger='style="font-size:11px;padding:4px 8px;width:100%;box-sizing:border-box;white-space:normal;text-align:left;color:#c0392b;border-color:#e0b0b0"';
    // Session 359 (Q3 / Q15): the login role + second role -- the active Super Admin only (set_staff_roles: a reason, audited, rule 3)
    if (canPromote && s.status === 'active' && s.role !== 'super_admin' && s.id !== profile.id && !s.is_platform_admin) actionCell += `<button class="btn-outline" ${_actBtn} data-onclick="openChangeRoles" data-onclick-a0="${_esc(s.id)}">🔁 Change role</button>`;
    if (showPromote) actionCell += `<button class="btn-outline" ${_actBtn} data-onclick="promoteToDeptAdmin" data-onclick-a0="${_esc(s.id)}" data-onclick-a1="${_esc(s.full_name||'this staff member')}" data-onclick-a2="${_esc(s.role)}">⬆ Add Admin Access</button>`;
    if (showRevoke) actionCell += `<button class="btn-outline" ${_actBtnDanger} data-onclick="revokeDeptAdminAccess" data-onclick-a0="${_esc(s.id)}" data-onclick-a1="${_esc(s.full_name||'this staff member')}">⬇ Revoke Admin</button>`;
    if (showGrantMonitor) actionCell += `<button class="btn-outline" ${_actBtn} data-onclick="grantMonitoringAccess" data-onclick-a0="${_esc(s.id)}" data-onclick-a1="${_esc(s.full_name||'this staff member')}">👁 Add Monitoring</button>`;
    if (showRevokeMonitor) actionCell += `<button class="btn-outline" ${_actBtnDanger} data-onclick="revokeMonitoringAccess" data-onclick-a0="${_esc(s.id)}" data-onclick-a1="${_esc(s.full_name||'this staff member')}">⬇ Revoke Monitoring</button>`;
    if (showScopeDept) actionCell += `<button class="btn-outline" ${_actBtn} data-onclick="scopeToDepartment" data-onclick-a0="${_esc(s.id)}" data-onclick-a1="${_esc(s.full_name||'this staff member')}" data-onclick-a2="${_esc(s.department_id)}">🏥 Scope to Dept</button>`;
    if (showUnscopeDept) actionCell += `<button class="btn-outline" ${_actBtnDanger} data-onclick="unscopeFromDepartment" data-onclick-a0="${_esc(s.id)}" data-onclick-a1="${_esc(s.full_name||'this staff member')}">⬇ Remove Scope</button>`;
    if (showDelete) actionCell += `<button class="btn-outline" ${_actBtnDanger} data-onclick="deleteRejectedStaff" data-onclick-a0="${_esc(s.id)}" data-onclick-a1="${_esc(s.full_name||'this staff member')}">🗑 Delete</button>`;
    // Session 351 (TODO §233, owner 19 Oct): Relieve on every row -- shown only to an active Super Admin / MD / MS, and for an admin,
    // a senior position or a department-scoped account only to the Super Admin (the server decides; this only hides the button)
    // Session 366 (plan §0.1): the Super Admin edits a phone (a reason, audited) and starts a login-email change (link to the new address)
    if (canPromote && !s.is_platform_admin) {
      actionCell += `<button class="btn-outline" ${_actBtn} data-onclick="openStaffPhone" data-onclick-a0="${_esc(s.id)}">✏️ Phone</button>`;
      if (s.status !== 'blocked') actionCell += `<button class="btn-outline" ${_actBtn} data-onclick="openStaffLoginEmail" data-onclick-a0="${_esc(s.id)}">✉️ Login email</button>`;
    }
    // Session 409d (D1): a staff member who signs in with an internal name (no email) gets a password reset code from the Super Admin, or a
    // Dept Admin for their own department (the server decides who may; this only shows the button where it can apply)
    if ((role === 'super_admin' || role === 'dept_admin' || profile.secondary_role === 'dept_admin') && s.id !== profile.id && s.status === 'active'
        && isInternalName(window._loginEmails?.get(s.id)?.email)) actionCell += `<button class="btn-outline" ${_actBtn} data-onclick="openStaffResetCode" data-onclick-a0="${_esc(s.id)}">🔑 Reset code</button>`;
    if (canActOnStaff(profile, s)) actionCell += `<button class="btn-outline" ${_actBtnDanger} data-onclick="openTerminateModal" data-onclick-a0="${_esc(s.id)}" data-onclick-a1="${_esc(s.full_name||'this staff member')}">📤 Relieve</button>`;
    actionCell = actionCell ? `<div style="display:flex;flex-direction:column;gap:4px;width:168px">${actionCell}</div>` : '—';
    return groupHeader + `<tr>
    <td><strong>${_esc(s.full_name||'—')}</strong></td>
    <td><span class="chip g">${_esc(_effectiveRoleLabel(s.role,s.designation))}</span>${s.secondary_role?` <span class="chip" style="background:#fdf3e0;color:#7a5a10;border:1px solid #e8d5a0">+ ${_esc(_effectiveRoleLabel(s.secondary_role,s.designation))}</span>`:''}${s.has_monitoring_access?` <span class="chip" style="background:#eaf3fb;color:#1a5a8a;border:1px solid #b8d8ee">👁 Monitoring</span>`:''}${s.scope_department_id?` <span class="chip" style="background:#eaf3ec;color:#1a5a3a;border:1px solid #b8dfc4">🏥 Scoped: ${_esc(s.dept_name)}</span>`:''}</td>
    <td><select class="desig-sel" data-id="${s.id}" data-onchange="saveDesig" data-onchange-a0="@this">${DESIG_SEL_HTML}</select></td>
    <td><select class="dept-sel" data-id="${s.id}" data-onchange="saveDept" data-onchange-a0="@this">${_deptSelOptsHtml}</select></td>
    <td>${_esc(s.phone||'—')}</td>
    <td style="font-size:12px;word-break:break-all">${_esc(window._loginEmails?.get(s.id)?.email||'—')}${window._loginEmails?.get(s.id)?.pending?`<div style="font-size:11px;color:#7a5a10">change waiting: ${_esc(window._loginEmails.get(s.id).pending)}</div>`:''}</td>
    <td><span class="chip ${s.is_active?'g':'grey'}">${s.is_active?'Active':_esc(s.status)}</span></td>
    <td style="font-size:12px;color:var(--text-muted)">${_relDate(s.created_at)}</td>
    <td>${actionCell}</td>
  </tr>
  <tr id="roles-row-${_esc(s.id)}" hidden><td colspan="9"></td></tr>`;
  }).join('');
  // Two selects share the same data-id per row (designation + department) -- must be
  // scoped by class too, or querySelector's first-match-wins would silently leave the
  // department dropdown stuck on its default option for every row.
  staff.forEach(s=>{
    const desigSel=tbody.querySelector(`select.desig-sel[data-id="${s.id}"]`);
    if(desigSel&&s.designation)desigSel.value=s.designation;
    if(desigSel) _lockDesigSelect(desigSel, s);
    const deptSel=tbody.querySelector(`select.dept-sel[data-id="${s.id}"]`);
    if(deptSel&&s.department_id)deptSel.value=s.department_id;
  });
}

// Session 366 (plan §0.1): ✏️ Phone / ✉️ Login email -- the in-row panel under the staff row (the same row Change role uses)
function _staffRowPanel(staffId, kind, mount) {
  const s = (window._staffAll || []).find(x => x.id === staffId);
  const row = document.getElementById('roles-row-' + staffId);
  if (!s || !row) return;
  const cell = row.firstElementChild;
  if (!row.hidden && cell.dataset.panel === kind) { row.hidden = true; cell.replaceChildren(); return; }
  cell.dataset.panel = kind; row.hidden = false;
  mount(cell, s);
}
window.openStaffPhone = staffId => _staffRowPanel(staffId, 'phone', (cell, s) =>
  mountPhoneEditor(cell, { supabase, staff: s, toast: m => _toast(m), onDone: v => { s.phone = v; renderStaffTable(window._staffAll); } }));
window.openStaffLoginEmail = staffId => _staffRowPanel(staffId, 'email', (cell, s) =>
  mountEmailChanger(cell, { supabase, staff: s, currentEmail: window._loginEmails?.get(s.id)?.email || '', toast: m => _toast(m) }));
// Session 409d (D1): the admin-only password reset of an internal-name account (issue_reset_code: second factor, a reason)
window.openStaffResetCode = staffId => _staffRowPanel(staffId, 'reset', (cell, s) =>
  mountResetCodePanel(cell, { supabase, staff: s, loginName: window._loginEmails?.get(s.id)?.email || '', toast: m => _toast(m) }));

// Session 359 (TODO §293, owner Q3 / Q15): change a staff member's login role / second role -- an in-page panel (no confirm()), a reason,
// set_staff_roles() on the server (the active Super Admin only; audited; a designation that needs a role -- Finance Manager, Nursing
// Superintendent, MS ... -- is checked there: "Give the role ... first")
window.openChangeRoles = function(staffId){
  const s = (window._staffAll || []).find(x => x.id === staffId);
  const row = document.getElementById('roles-row-' + staffId);
  if (!s || !row) return;
  const cell = row.firstElementChild;
  if (!row.hidden) { row.hidden = true; cell.replaceChildren(); return; }
  const box = document.createElement('div');
  box.style.cssText = 'padding:10px 12px;border:1.5px solid var(--green-mid);border-radius:8px;background:#f7fbf8;display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end';
  const mk = (id, label, el) => { const w = document.createElement('label'); w.htmlFor = id; w.style.cssText = 'display:flex;flex-direction:column;font-size:12px;font-weight:600;color:var(--text-mid);gap:3px'; w.textContent = label; el.id = id; w.append(el); return w; };
  const prim = document.createElement('select'); const sec = document.createElement('select');
  const noneSec = document.createElement('option'); noneSec.value = ''; noneSec.textContent = '— None —'; sec.append(noneSec);
  for (const r of INVITE_ROLES) {
    const o = document.createElement('option'); o.value = r; o.textContent = _roleLabel(r); prim.append(o);
    if (r !== 'trainee_doctor') { const o2 = document.createElement('option'); o2.value = r; o2.textContent = _roleLabel(r); sec.append(o2); }
  }
  prim.value = s.role; sec.value = s.secondary_role || '';
  const reason = document.createElement('input'); reason.type = 'text'; reason.maxLength = 500; reason.style.cssText = 'min-width:240px;height:36px';
  const need = DESIG_REQUIRED_ROLE[s.designation];
  const hint = document.createElement('div'); hint.style.cssText = 'flex-basis:100%;font-size:12px;color:var(--text-mid)';
  hint.textContent = `${s.full_name || 'This staff member'} — ${DESIG_MAP[s.designation]?.l || s.designation || 'no designation'}` + (need ? ` (this designation needs the role ${_roleLabel(need)}, primary or second)` : '');
  const msg = document.createElement('div'); msg.setAttribute('role', 'status'); msg.style.cssText = 'flex-basis:100%;font-size:12.5px;font-weight:600;color:#a01a1a';
  const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'btn-primary'; ok.textContent = 'Save role'; ok.style.minHeight = '36px';
  const no = document.createElement('button'); no.type = 'button'; no.className = 'btn-outline'; no.textContent = 'Cancel'; no.style.minHeight = '36px';
  no.addEventListener('click', () => { row.hidden = true; cell.replaceChildren(); });
  ok.addEventListener('click', async () => {
    const r = prim.value, sr = sec.value || null, why = reason.value.trim();
    if (sr && sr === r) { msg.textContent = 'Secondary role must be different from HMS Login Role.'; return; }
    const prob = designationRoleProblem(r, sr, s.designation);
    if (prob) { msg.textContent = prob; return; }
    if (why.length < 5) { msg.textContent = 'Give the reason (at least 5 characters).'; reason.focus(); return; }
    ok.disabled = true;
    const { data, error } = await supabase.rpc('set_staff_roles', { p_staff_id: s.id, p_role: r, p_secondary_role: sr, p_reason: why });
    ok.disabled = false;
    if (error) { msg.textContent = safeErrorMessage(error, 'Could not change the role.'); return; }
    _toast(data?.changed ? `${s.full_name || 'Staff member'}: role saved.` : 'Nothing changed.');
    window.loadHR && window.loadHR('staff');
  });
  box.append(hint, mk('roles-prim-' + s.id, 'HMS login role', prim), mk('roles-sec-' + s.id, 'Second role', sec), mk('roles-why-' + s.id, 'Reason (required)', reason), ok, no, msg);
  cell.replaceChildren(box);
  row.hidden = false;
  prim.focus();
};

// Session 117 -- grants dept_admin as a SECONDARY role now (see
// promote_to_dept_admin RPC), so the staff member's normal role/landing page
// (e.g. doctor -> doctor.html) stays intact -- they simply gain admin.html
// access on top of it. Reversible via revokeDeptAdminAccess below.
window.promoteToDeptAdmin = async function(staffId, staffName, previousRole){
  if(!confirm(`Give ${staffName} admin access? They'll keep their current role (${_roleLabel(previousRole)}) and everything that comes with it, and additionally gain full HR, Finance, Settings and Subscription access for your organisation.`)) return;
  const {error} = await supabase.rpc('promote_to_dept_admin', {p_staff_id: staffId});
  if(error){ _toast(safeErrorMessage(error,'Could not grant admin access.'), true); return; }
  await logAudit('promote_to_dept_admin', 'profiles', staffId, {staff_name: staffName, previous_role: previousRole}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast(staffName+' now has admin access too.');
  window.loadHR && window.loadHR('staff');
};

window.revokeDeptAdminAccess = async function(staffId, staffName){
  if(!confirm(`Remove admin access from ${staffName}? They'll keep their normal role and lose access to admin.html.`)) return;
  const {error} = await supabase.from('profiles').update({secondary_role:null}).eq('id',staffId).eq('tenant_id',tenantId);
  if(error){ _toast(safeErrorMessage(error,'Could not update.'), true); return; }
  await logAudit('revoke_dept_admin_secondary_role', 'profiles', staffId, {staff_name: staffName}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast('Admin access removed from '+staffName+'.');
  window.loadHR && window.loadHR('staff');
};

// Session 119 -- Phase 2 monitoring grant (Deputy MS etc.): read-only access
// to Reports/OPD-IPD Register/NCISM Compliance only, verified mutation-free
// or already RLS-blocked -- never write access anywhere. See requireAuth()'s
// monitoringSafe option.
window.grantMonitoringAccess = async function(staffId, staffName){
  if(!confirm(`Give ${staffName} monitoring access? Read-only view of Reports, OPD/IPD Register and NCISM Compliance -- no write access anywhere.`)) return;
  const {error} = await supabase.from('profiles').update({has_monitoring_access:true}).eq('id',staffId).eq('tenant_id',tenantId);
  if(error){ _toast(safeErrorMessage(error,'Could not update.'), true); return; }
  await logAudit('grant_monitoring_access', 'profiles', staffId, {staff_name: staffName}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast('Monitoring access granted to '+staffName+'.');
  window.loadHR && window.loadHR('staff');
};

window.revokeMonitoringAccess = async function(staffId, staffName){
  if(!confirm(`Remove monitoring access from ${staffName}?`)) return;
  const {error} = await supabase.from('profiles').update({has_monitoring_access:false}).eq('id',staffId).eq('tenant_id',tenantId);
  if(error){ _toast(safeErrorMessage(error,'Could not update.'), true); return; }
  await logAudit('revoke_monitoring_access', 'profiles', staffId, {staff_name: staffName}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast('Monitoring access removed from '+staffName+'.');
  window.loadHR && window.loadHR('staff');
};

// Session 120 -- Phase 3 first slice (HOD department scoping). Always scopes
// to the staff member's OWN department_id -- deliberately no separate picker,
// keeps this a 1-click action matching their existing department assignment.
// Grants a dept-admin.html landing (read-only snapshot + roster editing for
// that one department only, via the hod_* RPCs -- never org-wide access).
const SCOPE_SUPER_ONLY = 'Only the Super Admin can change a department scope (My Department).';
window.scopeToDepartment = async function(staffId, staffName, deptId){
  if(!confirm(`Scope ${staffName} to their department only? They'll get a department dashboard + roster editing limited to it -- no other department, no org-wide admin.`)) return;
  // Session 350 (owner addition A): only an active Super Admin may change a department scope -- 0 rows changed = refused
  const {data:scoped, error} = await supabase.from('profiles').update({scope_department_id:deptId}).eq('id',staffId).eq('tenant_id',tenantId).select('id');
  if(error){ _toast(safeErrorMessage(error,'Could not update.'), true); return; }
  if(!scoped?.length){ _toast(SCOPE_SUPER_ONLY, true); return; }
  await logAudit('scope_to_department', 'profiles', staffId, {staff_name: staffName, department_id: deptId}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast('Department scope granted to '+staffName+'.');
  window.loadHR && window.loadHR('staff');
};

window.unscopeFromDepartment = async function(staffId, staffName){
  if(!confirm(`Remove department scope from ${staffName}?`)) return;
  // Session 350 (owner addition A): only an active Super Admin may change a department scope -- 0 rows changed = refused
  const {data:unscoped, error} = await supabase.from('profiles').update({scope_department_id:null}).eq('id',staffId).eq('tenant_id',tenantId).select('id');
  if(error){ _toast(safeErrorMessage(error,'Could not update.'), true); return; }
  if(!unscoped?.length){ _toast(SCOPE_SUPER_ONLY, true); return; }
  await logAudit('unscope_from_department', 'profiles', staffId, {staff_name: staffName}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast('Department scope removed from '+staffName+'.');
  window.loadHR && window.loadHR('staff');
};

// Session 137 -- Dept. Staff tab's own Dept Admin assignment picker (distinct
// from the All Staff table's Scope-to-Dept action above: that one always
// scopes a staff member to their OWN department_id; this one lets
// super_admin/Medical Director/Principal explicitly pick ANY staff member of
// the department being viewed, even if their own department_id differs).
// Same underlying grant (scope_department_id) and the same widened
// dept-admin.html page -- just a different, department-card-first entry point.
window.toggleAssignPicker = function(pickId){
  const el = document.getElementById(pickId);
  if(!el) return;
  el.style.display = (el.style.display === 'none' || !el.style.display) ? 'flex' : 'none';
};

window.assignDeptAdminFromCard = async function(deptId, selId){
  const sel = document.getElementById(selId);
  const staffId = sel?.value;
  if(!staffId) return;
  const staffName = sel.options[sel.selectedIndex]?.textContent || 'this staff member';
  if(!confirm(`Assign ${staffName} as Dept Admin for this department? They'll get a department-scoped dashboard (My Department) — staff/roster/OPD-doctor management limited to this department only, no other department, no org-wide admin.`)) return;
  // Exactly one Dept Admin per department: clear anyone else currently scoped
  // here first (otherwise two people can end up simultaneously scoped to the
  // same department, and which one displays becomes arbitrary -- real bug
  // found live when a prior assignment had silently succeeded under the
  // since-fixed display bug).
  const {error: clearErr} = await supabase.from('profiles').update({scope_department_id:null}).eq('tenant_id',tenantId).eq('scope_department_id',deptId).neq('id',staffId);
  if(clearErr){ _toast(safeErrorMessage(clearErr,'Could not update.'), true); return; }
  // Session 350 (owner addition A): only an active Super Admin may change a department scope -- 0 rows changed = refused
  const {data:assigned, error} = await supabase.from('profiles').update({scope_department_id:deptId}).eq('id',staffId).eq('tenant_id',tenantId).select('id');
  if(error){ _toast(safeErrorMessage(error,'Could not assign Dept Admin.'), true); return; }
  if(!assigned?.length){ _toast(SCOPE_SUPER_ONLY, true); return; }
  await logAudit('assign_dept_admin_via_card', 'profiles', staffId, {department_id: deptId, staff_name: staffName}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast(staffName+' assigned as Dept Admin.');
  window.loadHR && window.loadHR('dept');
};

window.resetDeptAdminToDefault = async function(staffId, staffName){
  if(!confirm(`Remove ${staffName}'s explicit Dept Admin assignment? A clinical department falls back to its HOD/Professor automatically; a non-clinical one will show as unassigned again.`)) return;
  // Session 350 (owner addition A): only an active Super Admin may change a department scope -- 0 rows changed = refused
  const {data:reset, error} = await supabase.from('profiles').update({scope_department_id:null}).eq('id',staffId).eq('tenant_id',tenantId).select('id');
  if(error){ _toast(safeErrorMessage(error,'Could not update.'), true); return; }
  if(!reset?.length){ _toast(SCOPE_SUPER_ONLY, true); return; }
  await logAudit('reset_dept_admin_to_default', 'profiles', staffId, {staff_name: staffName}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast('Reset to default for '+staffName+'.');
  window.loadHR && window.loadHR('dept');
};

// Session 137 -- Acting HOD assignment (departments.acting_hod_profile_id),
// for departments with no dedicated Schedule I faculty of their own
// (Screening OPD, the OPD umbrella section). Deliberately writes to the
// DEPARTMENT row, not the staff member's profile/designation -- this is a
// display-level "who's institutionally responsible here" note, never a real
// faculty appointment, and a department can have a different acting HOD and
// Dept Admin assigned at the same time.
window.assignActingHodFromCard = async function(deptId, selId){
  const sel = document.getElementById(selId);
  const staffId = sel?.value;
  if(!staffId) return;
  const staffName = sel.options[sel.selectedIndex]?.textContent || 'this staff member';
  if(!confirm(`Assign ${staffName} as acting Head of Dept for this department? This only sets who's shown/responsible here -- it does NOT change their real designation or Schedule I faculty count.`)) return;
  const {error} = await supabase.from('departments').update({acting_hod_profile_id:staffId}).eq('id',deptId).eq('tenant_id',tenantId);
  if(error){ _toast(safeErrorMessage(error,'Could not assign acting HOD.'), true); return; }
  await logAudit('assign_acting_hod_via_card', 'departments', deptId, {profile_id: staffId, staff_name: staffName}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast(staffName+' assigned as acting Head of Dept.');
  window.loadHR && window.loadHR('dept');
};

window.resetActingHodToDefault = async function(deptId, staffName){
  if(!confirm(`Remove ${staffName}'s acting Head of Dept assignment? This department will fall back to matching by designation (Professor/HOD), or show as unassigned if none exists.`)) return;
  const {error} = await supabase.from('departments').update({acting_hod_profile_id:null}).eq('id',deptId).eq('tenant_id',tenantId);
  if(error){ _toast(safeErrorMessage(error,'Could not update.'), true); return; }
  await logAudit('reset_acting_hod_to_default', 'departments', deptId, {staff_name: staffName}, {tenantId, userId: profile.id, userName: profile.full_name});
  _toast('Reset to default for '+staffName+'.');
  window.loadHR && window.loadHR('dept');
};

// Cleans up an already-rejected (or still pending_approval) join request straight
// from the All Staff list -- for when "Reject" already happened elsewhere, or a
// request has sat pending too long and the admin just wants it gone. Same
// full-delete Edge Function as the Login Access reject button.
// Session 122 -- Medical Director/Principal/Medical Superintendent can't
// delete a staff account directly (blocked server-side inside reject-staff
// itself, not just here) -- they submit a request instead. Everyone else's
// delete is unchanged.
const GATED_APPROVAL_DESIGS = ['medical_director','principal','medical_superintendent'];
function _isGatedForApproval(){ return GATED_APPROVAL_DESIGS.includes(profile?.designation); }

window.deleteRejectedStaff = async function(staffId, staffName){
  if (_isGatedForApproval()) {
    if(!confirm(`Submit a request to delete ${staffName||'this staff member'}? This needs sign-off before it takes effect.`)) return;
    const { error } = await supabase.rpc('request_approval', {
      p_action_type: 'staff_delete', p_payload: { staff_id: staffId, staff_name: staffName }, p_reason: null,
    });
    if (error) { _toast(safeErrorMessage(error, 'Could not submit request.'), true); return; }
    _toast('Submitted for approval.');
    return;
  }
  if(!confirm(`Permanently delete ${staffName||'this'}'s login request? This removes their account entirely and cannot be undone.`)) return;
  const{error}=await _rejectAndDeleteStaff(staffId);
  if(error){_toast(error,true);return;}
  _toast('Deleted.');
  window.loadHR && window.loadHR('staff');
};

// Session 120 -- was a direct profiles.update(), which silently no-oped (no
// error, false "success" toast) for any dept_admin who wasn't literally
// role='super_admin' -- profiles' UPDATE RLS only ever allowed self-edit or
// super_admin. Routed through a SECURITY DEFINER RPC that properly accepts
// primary OR secondary dept_admin instead.
// Session 350 (TODO §214, owner Q6): the dropdown no longer saves on change -- an in-page "Save designation?" panel shows
// old -> new first; Save writes, Cancel (or Esc) puts the old value back with no call at all. The server decides who may make
// the change; the profiles audit trigger records it (old, new, who, when).
let _desigPending = null;
const _desigLabel = v => v ? (DESIG_MAP[v]?.l || v) : '— Not Set —';
window.saveDesig = function(sel){
  const id = sel.dataset.id;
  const s = (window._staffAll||[]).find(x=>x.id===id);
  const oldVal = s?.designation || '';
  const newVal = sel.value;
  if (newVal === oldVal) return;
  _desigPending = { sel, id, oldVal, newVal };
  document.getElementById('desig-confirm-name').textContent = s?.full_name || 'this staff member';
  document.getElementById('desig-confirm-old').textContent = _desigLabel(oldVal);
  document.getElementById('desig-confirm-new').textContent = _desigLabel(newVal);
  document.getElementById('desig-confirm-modal').style.display = 'flex';
  document.getElementById('desig-confirm-save').focus();
};
function _closeDesigConfirm(revert){
  const p = _desigPending; _desigPending = null;
  document.getElementById('desig-confirm-modal').style.display = 'none';
  if (p && revert) p.sel.value = p.oldVal;
  if (p) p.sel.focus();
}
window.cancelDesigSave = function(){ _closeDesigConfirm(true); };
window.confirmDesigSave = async function(){
  const p = _desigPending; if (!p) return;
  const btn = document.getElementById('desig-confirm-save'); btn.disabled = true;
  const { error } = await supabase.rpc('dept_admin_update_designation', { p_staff_id: p.id, p_designation: p.newVal || null });
  btn.disabled = false;
  if (error) { _toast(safeErrorMessage(error, 'Could not save designation.'), true); _closeDesigConfirm(true); return; }
  const s = (window._staffAll||[]).find(x=>x.id===p.id); if (s) s.designation = p.newVal || null;
  _closeDesigConfirm(false);
  _toast('Designation updated.');
};
document.addEventListener('keydown', e => { if (e.key === 'Escape' && _desigPending) window.cancelDesigSave(); });

// Session 133 -- the department column was previously plain read-only text; the only
// way to set it at all was via signup/invite time. Surfaced by the Medical/Surgical
// IPD split, where existing staff need individually reassigning to whichever ward
// they actually work. Mirrors saveDesig()'s exact pattern/RPC-authorization model.
window.saveDept = async function(sel){
  const id=sel.dataset.id, val=sel.value;
  const{error}=await supabase.rpc('dept_admin_update_department', {p_staff_id:id, p_department_id:val||null});
  if(error){_toast(safeErrorMessage(error,'Could not save department.'),true);return;}
  _toast('Department updated.');
  // Full reload rather than patching window._staffAll in place -- the row's department
  // rank/hierarchy position and section grouping all need recomputing against the new
  // department, not just its displayed name.
  window.loadHR && window.loadHR('staff');
};

function renderHierarchy(staff){
  const wrap=document.getElementById('hierarchy-body');
  const sections=DESIG_CATS.map(cat=>{
    const cvs=DESIGS.filter(d=>d.cat===cat).map(d=>d.v);
    const members=staff.filter(s=>cvs.includes(s.designation)).sort((a,b)=>(DESIG_MAP[a.designation]?.lv||99)-(DESIG_MAP[b.designation]?.lv||99));
    if(!members.length)return '';
    return `<div class="hcat">
      <div class="hcat-hd"><span class="hcat-title">${cat}</span><span class="hcat-count">${members.length}</span></div>
      <div>${members.map(s=>`<div class="hrow">
        <div class="havatar">${_esc((s.full_name||'?')[0].toUpperCase())}</div>
        <div style="flex:1">
          <div class="hname">${_esc(s.full_name||'—')}</div>
          <div class="hdesig">${DESIG_MAP[s.designation]?.l||s.designation} · ${_esc(s.dept_name)}</div>
        </div>
        <span class="chip g">${_esc(_effectiveRoleLabel(s.role,s.designation))}</span>
      </div>`).join('')}</div>
    </div>`;
  }).filter(Boolean).join('');

  const unassigned=staff.filter(s=>!s.designation||!DESIG_MAP[s.designation]);
  const unSection=unassigned.length?`<div class="hcat">
    <div class="hcat-hd" style="background:var(--text-muted)"><span class="hcat-title">Designation Not Set</span><span class="hcat-count">${unassigned.length}</span></div>
    <div>${unassigned.map(s=>`<div class="hrow">
      <div class="havatar">${_esc((s.full_name||'?')[0].toUpperCase())}</div>
      <div style="flex:1"><div class="hname">${_esc(s.full_name||'—')}</div><div class="hdesig">${_esc(_roleLabel(s.role))} · ${_esc(s.dept_name)}</div></div>
    </div>`).join('')}</div>
  </div>`:'';

  wrap.innerHTML=sections+unSection||`<div class="empty"><div class="empty-ico">👥</div><div class="empty-ttl">No designations assigned yet</div><div class="empty-bod">Assign designations in the All Staff view to see the hierarchy here.</div></div>`;
}

// ────────────────────────────────────────────────
// SECTION 3 — DEPARTMENTS
// ────────────────────────────────────────────────
window.loadDepts = async function(){
  const [{data:rawDepts},{data:staffRows},{data:tRow},{data:rawOpds}] = await Promise.all([
    supabase.from('departments').select('*').eq('tenant_id',tenantId).order('name'),
    supabase.from('profiles').select('department_id').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.from('tenants').select('type').eq('id',tenantId).single(),
    supabase.from('opds').select('id,name,ncism_code').eq('tenant_id',tenantId).eq('is_active',true),
  ]);
  // This is an HMS Departments directory — the 5 pure pre-clinical teaching departments
  // (Dravyaguna, Kriya Sharira, Rachana Sharira, Rasashastra & Bhaishajya Kalpana, Sanskrit
  // & Samhita) have no hospital operations of their own (no OPD, no beds, no support staff —
  // only Schedule I teaching faculty, tracked separately under NCISM Requirements) and belong
  // to the future CMS, not here. Structurally redundant now that buildDeptTree() drives this
  // page too (those 5 never match an ORG_TREE_DEF key so they'd never surface anyway), kept
  // as a defensive no-op.
  const depts = (rawDepts||[]).filter(d => d.category !== 'pre_clinical');
  const opds = rawOpds||[];
  const sc={}; (staffRows||[]).forEach(s=>{if(s.department_id)sc[s.department_id]=(sc[s.department_id]||0)+1;});
  // NCISM's clinical/pre-clinical/para-clinical classification is a BAMS teaching-curriculum
  // concept — only meaningful for teaching_hospital/college tenants (see Srishti Ayurveda,
  // a real pk_center that had every department mislabeled "Clinical" for this exact reason).
  const showAcademicBadge = isNCISMType(tRow?.type);

  const wrap=document.getElementById('dept-body');
  if(!depts?.length){
    wrap.innerHTML=`<div class="empty"><div class="empty-ico">🏥</div><div class="empty-ttl">No departments configured</div><div class="empty-bod">Go to <a href="bed-admin.html" style="color:var(--green-mid)">Dept &amp; Bed Setup</a> to add departments.</div></div>`;
    return;
  }

  // Session 96: same shared tree as NCISM Requirements / 🏥 Dept. Staff — "OPD" children now
  // come from the real opds table (OPD Setup), so a newly-added OPD shows up here too and
  // Shalakya shows its real 2-way split instead of one merged department.
  const tree = buildDeptTree(depts, opds);

  function _deptCard(d,isChild=false){
    const cat=d.category||'clinical';
    const catLabels={clinical:'Clinical',pre_clinical:'Pre-clinical',para_clinical:'Para-clinical',administrative:'Admin',diagnostic:'Diagnostic',support:'Support'};
    const sharedNote=isChild&&d._sharedWith?`<div class="dept-code" style="margin-top:2px">Shared faculty pool with ${_esc(d._sharedWith)}</div>`:'';
    return `<div class="dept-card${isChild?' dept-child':''}" style="cursor:pointer" data-onclick="openDeptDetail" data-onclick-a0="${d.id}">
      ${isChild?'<div class="dept-child-marker">↳ Sub-unit</div>':''}
      <div class="dept-top">
        ${showAcademicBadge?`<span class="cat-badge ${_esc(cat)}">${_esc(catLabels[cat]||cat)}</span>`:''}
        <div class="dept-name">${_esc(d.name)}</div>
        <div class="dept-code">${d.ncism_code?'NCISM: '+_esc(d.ncism_code):'No NCISM code'}</div>
        ${sharedNote}
      </div>
      <div class="dept-stats">
        <div class="dstat"><div class="dstat-num">${sc[d.id]||0}</div><div class="dstat-lbl">Staff</div></div>
        <div class="dstat"><div class="dstat-num" style="font-size:14px">${d.is_active===false?'✗ Off':'✓ Active'}</div><div class="dstat-lbl">Status</div></div>
        <div class="dstat"><div class="dstat-num">${d.pg_seats_sanctioned||'—'}</div><div class="dstat-lbl">PG Seats</div></div>
      </div>
    </div>`;
  }

  wrap.innerHTML=tree.map(({def,dept,children})=>{
    if(!dept){
      return `<div style="margin-bottom:18px;opacity:.6">
        <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:6px">${def.icon} ${_esc(def.label)}</div>
        <div class="empty" style="padding:14px"><div class="empty-bod">Not yet configured — click <strong>Seed HR Org Structure</strong> under Human Resources.</div></div>
      </div>`;
    }
    return `
    <div style="margin-bottom:18px">
      <div class="dept-grid">${_deptCard(dept,false)}</div>
      ${children.length?`
        <div class="dept-grid dept-children-grid" style="margin-top:6px;padding-left:24px">
          ${children.map(c=>_deptCard(c,true)).join('')}
        </div>`:''}
    </div>`;
  }).join('');
};

// ── Department Detail drill-down ─────────────────────────────────────
// Phase 1: click a Departments-tab card -> today's snapshot: staff &
// stakeholders, who's on duty (duty_roster), who's on leave today + who's
// covering for them (staff_leaves.covering_profile_id), and — for OPD-
// bearing depts — today's queue/completed counts against a prorated NCISM
// target (UG_BED_RATIOS, same source already relied on for bed seeding).
// Phase 2: a date-range picker below the snapshot showing curated activity
// for that range (OPD visits, IPD admissions/discharges, leave taken) —
// deliberately NOT a raw audit-log dump, and deliberately does not attempt
// staff join/transfer history (no clean queryable source for that yet).
const SHIFT_LABELS_DD = {morning:'Morning',afternoon:'Afternoon',night:'Night',on_call:'On-Call'};
const LEAVE_TYPE_LABELS_DD = {casual:'Casual',medical:'Medical/Sick',earned:'Earned/Annual',maternity:'Maternity',paternity:'Paternity',duty:'Duty/Official',other:'Other'};
let _ddCurrentDeptId = null;

window.openDeptDetail = async function(deptId){
  _ddCurrentDeptId = deptId;
  const modal = document.getElementById('dept-detail-modal');
  const body = document.getElementById('dd-body');
  document.getElementById('dd-title').textContent = 'Loading…';
  document.getElementById('dd-subtitle').textContent = '';
  document.getElementById('dd-live-badge').style.display = 'none';
  document.getElementById('dd-range-body').innerHTML = '';
  const todayStr = todayLocalStr();
  const weekAgoStr = localDateStr(new Date(Date.now()-6*86400000));
  document.getElementById('dd-range-from').value = weekAgoStr;
  document.getElementById('dd-range-to').value = todayStr;
  body.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div>';
  modal.style.display = 'flex';

  const snap = await _renderDeptSnapshot(deptId);
  _ddSubscribeRealtime(deptId, snap?.opdIds, snap?.isEmergencyDept);
};

// Phase 3 — live updates. Subscribes to postgres_changes on the tables that feed the
// snapshot (visits for OPD queue, duty_roster, staff_leaves, and — Session 152 — emergency_cases
// for the Atyayika/Emergency department's case activity) and re-runs the same snapshot render on
// any matching change, so the modal updates itself while open instead of needing a manual
// re-open. Same channel/removeChannel pattern already used by reception.js's Scan & Share flow —
// one modal open = one set of channels, torn down on close.
let _ddChannels = [];
function _ddSubscribeRealtime(deptId, opdIds, isEmergencyDept){
  _ddChannels.forEach(ch=>supabase.removeChannel(ch));
  _ddChannels = [];
  const refresh = () => { if(_ddCurrentDeptId===deptId) _renderDeptSnapshot(deptId); };

  // One channel per opd_id (e.g. Shalakya has 2 — Netra + KNM) — postgres_changes filters
  // are simple eq comparisons, not IN lists, so each queue gets its own subscription.
  (opdIds||[]).forEach(opdId => {
    _ddChannels.push(
      supabase.channel('dept-detail-visits-'+deptId+'-'+opdId)
        .on('postgres_changes',{event:'*',schema:'public',table:'visits',filter:'opd_id=eq.'+opdId}, refresh)
        .subscribe()
    );
  });
  if(isEmergencyDept){
    _ddChannels.push(
      supabase.channel('dept-detail-emergency-'+deptId)
        .on('postgres_changes',{event:'*',schema:'public',table:'emergency_cases',filter:'department_id=eq.'+deptId}, refresh)
        .subscribe()
    );
  }
  _ddChannels.push(
    supabase.channel('dept-detail-roster-'+deptId)
      .on('postgres_changes',{event:'*',schema:'public',table:'duty_roster',filter:'department_id=eq.'+deptId}, refresh)
      .subscribe()
  );
  // staff_leaves has no department_id column — filter by tenant, the callback just re-runs
  // the same department-scoped snapshot query so an unrelated tenant-wide leave is a harmless
  // no-op refresh rather than a missed update.
  _ddChannels.push(
    supabase.channel('dept-detail-leaves-'+deptId)
      .on('postgres_changes',{event:'*',schema:'public',table:'staff_leaves',filter:'tenant_id=eq.'+tenantId}, refresh)
      .subscribe()
  );
  document.getElementById('dd-live-badge').style.display = '';
}

// Renders the "today" snapshot into #dd-body — called once on open and again on every
// live update. Returns the department's opd_id (or null) so the caller can decide whether
// to open a visits subscription, without a second department fetch.
async function _renderDeptSnapshot(deptId){
  const body = document.getElementById('dd-body');
  const today = todayLocalStr();
  const todayStart = istDayStartUTC(today);   // IST day bounds, not UTC midnight (TODO §59)
  const tomorrowStart = istDayEndUTC(today);

  const [{ data:dept }, { data:staff }, { data:roster }, { data:tRow }] = await Promise.all([
    supabase.from('departments').select('id,name,category,ncism_code,opd_id,pg_seats_sanctioned,is_active').eq('id',deptId).single(),
    supabase.from('profiles').select('id,full_name,role,designation').eq('tenant_id',tenantId).eq('department_id',deptId).eq('is_active',true).order('full_name'),
    supabase.from('duty_roster').select('profile_id,shift_type,is_confirmed').eq('tenant_id',tenantId).eq('department_id',deptId).eq('shift_date',today),
    supabase.from('tenants').select('opd_daily_target,type').eq('id',tenantId).single(),
  ]);

  if(!dept){ body.innerHTML = '<div class="empty"><div class="empty-ttl">Department not found.</div></div>'; return null; }

  const staffList = staff||[];
  const staffIds = staffList.map(s=>s.id);
  const rosterByProfile = {}; (roster||[]).forEach(r=>{ rosterByProfile[r.profile_id] = r; });

  const { data:leaves } = staffIds.length
    ? await supabase.from('staff_leaves')
        .select('profile_id,leave_type,covering:profiles!covering_profile_id(full_name,role)')
        .eq('tenant_id',tenantId).eq('status','approved')
        .lte('from_date',today).gte('to_date',today)
        .in('profile_id',staffIds)
    : { data: [] };
  const leavesByProfile = {}; (leaves||[]).forEach(l=>{ leavesByProfile[l.profile_id]=l; });

  // A department can run more than one physical OPD queue (e.g. Shalakya Tantra: one
  // combined department/bed-ward per Table-8, but two real Schedule XVIII OPD service
  // points — Netra + Karna-Nasa-Mukha). dept.opd_id is the "primary" queue; any other
  // opds rows nested via parent_department_id (the same column used for specialty-clinic
  // nesting) are additional queues that should count toward this department's totals.
  const { data:childOpds } = await supabase.from('opds').select('id').eq('parent_department_id',deptId);
  const opdIds = [dept.opd_id, ...(childOpds||[]).map(o=>o.id)].filter(Boolean);

  let queueHtml = '';
  if(opdIds.length){
    const { data:visits } = await supabase.from('visits')
      .select('status').eq('tenant_id',tenantId).in('opd_id',opdIds).eq('is_deleted',false)
      .gte('created_at',todayStart).lt('created_at',tomorrowStart);
    const counts = {waiting:0,in_progress:0,completed:0,incomplete:0};
    (visits||[]).forEach(v=>{ if(counts[v.status]!==undefined) counts[v.status]++; });
    const totalToday = (visits||[]).length;
    const ratio = dept.ncism_code ? UG_BED_RATIOS[dept.ncism_code] : null;
    const target = ratio ? Math.round((tRow?.opd_daily_target||0)*ratio) : null;
    const gap = target!=null ? Math.max(0,target-totalToday) : null;
    queueHtml = `<div style="margin-bottom:16px">
      <div style="font-size:11px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px">🚪 OPD Queue Today</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:12.5px">
        <span style="background:#fef9ec;border:1px solid #f5c842;border-radius:8px;padding:4px 10px">⏳ Waiting: <strong>${counts.waiting}</strong></span>
        <span style="background:#e8f0ff;border:1px solid #b7cbf0;border-radius:8px;padding:4px 10px">🩺 In Progress: <strong>${counts.in_progress}</strong></span>
        <span style="background:#f0faf5;border:1px solid #b7dfc8;border-radius:8px;padding:4px 10px">✅ Completed: <strong>${counts.completed}</strong></span>
      </div>
      ${target!=null
        ? `<div style="margin-top:8px;font-size:12px;color:var(--text-muted)">Today's target (prorated from hospital-wide NCISM norm): <strong>${target}</strong> patients — ${gap>0?`<span style="color:#c0392b">${gap} more needed</span>`:`<span style="color:#2d7a4f">✅ target met</span>`}</div>`
        : `<div style="margin-top:8px;font-size:11px;color:var(--text-muted)">No per-department NCISM target ratio defined for this OPD — showing raw counts only.</div>`}
    </div>`;
  }

  // Session 152 — Atyayika/Emergency has no opd_id (it's a case register, not a queue), so it
  // never hits the OPD block above. emergency_cases.department_id (added this session) lets
  // this drill-down show its real activity the same way — today's case volume by status, plus
  // MLC count, mirroring the OPD Queue block's layout/tone.
  let emergencyHtml = '';
  const isEmergencyDept = dept.category === 'ATYAYIKA';
  if(isEmergencyDept){
    const { data:cases } = await supabase.from('emergency_cases')
      .select('status,is_mlc').eq('tenant_id',tenantId).eq('department_id',deptId)
      .gte('arrival_time',todayStart).lt('arrival_time',tomorrowStart);
    const ec = cases||[];
    const active = ec.filter(c=>c.status==='active').length;
    const obs = ec.filter(c=>c.status==='observation').length;
    const admitted = ec.filter(c=>c.status==='admitted').length;
    const mlc = ec.filter(c=>c.is_mlc).length;
    emergencyHtml = `<div style="margin-bottom:16px">
      <div style="font-size:11px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px">🚑 Emergency Cases Today</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:12.5px">
        <span style="background:#fdecea;border:1px solid #fca5a5;border-radius:8px;padding:4px 10px">🔴 Active: <strong>${active}</strong></span>
        <span style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:4px 10px">🛏 Observation: <strong>${obs}</strong></span>
        <span style="background:var(--blue-light);border:1px solid var(--blue);border-radius:8px;padding:4px 10px">⬆️ Admitted: <strong>${admitted}</strong></span>
        <span style="background:#f5f3ff;border:1px solid #c4b5fd;border-radius:8px;padding:4px 10px">⚖️ MLC: <strong>${mlc}</strong></span>
      </div>
      <div style="margin-top:8px;font-size:12px;color:var(--text-muted)">Total cases registered today: <strong>${ec.length}</strong></div>
    </div>`;
  }

  const catLabels={clinical:'Clinical',pre_clinical:'Pre-clinical',para_clinical:'Para-clinical'};
  const showAcademicBadge = isNCISMType(tRow?.type);
  document.getElementById('dd-title').textContent = dept.name;
  document.getElementById('dd-subtitle').innerHTML =
    (dept.ncism_code?`${showAcademicBadge?`<span style="background:#f0f0f0;padding:2px 8px;border-radius:6px;margin-right:6px">${_esc(catLabels[dept.category]||dept.category||'—')}</span>`:''}NCISM: ${_esc(dept.ncism_code)} · `:'')
    + (dept.is_active?'✅ Active':'⛔ Inactive');

  const staffHtml = staffList.length ? staffList.map(s=>{
    const onLeave = leavesByProfile[s.id];
    const onDuty = rosterByProfile[s.id];
    let statusTag = '';
    if(onLeave){
      statusTag = `<span style="font-size:10.5px;color:#c0392b">🏖️ On leave (${_esc(LEAVE_TYPE_LABELS_DD[onLeave.leave_type]||onLeave.leave_type)})`
        + (onLeave.covering ? ` — charge: <strong>${_esc(onLeave.covering.full_name)}</strong>` : ' — <em>no handover specified</em>') + '</span>';
    } else if(onDuty){
      statusTag = `<span style="font-size:10.5px;color:#2d7a4f">🕐 On duty — ${_esc(SHIFT_LABELS_DD[onDuty.shift_type]||onDuty.shift_type)}${onDuty.is_confirmed?'':' (tentative)'}</span>`;
    } else {
      statusTag = `<span style="font-size:10.5px;color:var(--text-muted)">Not rostered today</span>`;
    }
    return `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #f0f4f2;font-size:13px">
      <span>${_esc(s.full_name)} <span style="color:var(--text-muted);font-size:11px">(${_esc(DESIG_MAP[s.designation]?.l||s.designation||s.role)})</span></span>
      ${statusTag}
    </div>`;
  }).join('') : '<div style="font-size:12px;color:var(--text-muted);padding:6px 0">No staff currently assigned to this department.</div>';

  const onLeaveCount = staffList.filter(s=>leavesByProfile[s.id]).length;
  const onDutyCount = staffList.filter(s=>rosterByProfile[s.id]).length;

  body.innerHTML = `
    ${queueHtml}
    ${emergencyHtml}
    <div>
      <div style="font-size:11px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.5px;margin-bottom:2px">👥 Staff &amp; Stakeholders (${staffList.length})</div>
      <div style="font-size:11px;color:var(--text-muted);margin-bottom:8px">${onDutyCount} on duty today · ${onLeaveCount} on leave today</div>
      ${staffHtml}
    </div>`;
  return { opdIds, isEmergencyDept };
}

window.closeDeptDetailModal = function(){
  _ddChannels.forEach(ch=>supabase.removeChannel(ch));
  _ddChannels = [];
  _ddCurrentDeptId = null;
  document.getElementById('dept-detail-modal').style.display = 'none';
};

// Phase 2 — curated activity for an admin-picked date range. Re-fetches the department/staff
// context fresh rather than reusing openDeptDetail()'s closure, so this can be called
// repeatedly (different ranges) without re-opening the modal.
window.applyDeptDateRange = async function(){
  const deptId = _ddCurrentDeptId;
  if(!deptId) return;
  const from = document.getElementById('dd-range-from').value;
  const to   = document.getElementById('dd-range-to').value;
  const rangeBody = document.getElementById('dd-range-body');
  if(!from || !to || to < from){ rangeBody.innerHTML = '<div style="font-size:12px;color:#c0392b">Select a valid range (From must not be after To).</div>'; return; }
  rangeBody.innerHTML = '<div style="font-size:12px;color:var(--text-muted)">Loading…</div>';

  const fromStart = istDayStartUTC(from);   // IST day bounds, not UTC midnight (TODO §59)
  const toEnd = istDayEndUTC(to);
  const dayCount = Math.round((new Date(to+'T00:00:00Z')-new Date(from+'T00:00:00Z'))/86400000)+1;

  const [{ data:dept }, { data:tRow }, { data:staff }] = await Promise.all([
    supabase.from('departments').select('opd_id,ncism_code,category').eq('id',deptId).single(),
    supabase.from('tenants').select('opd_daily_target').eq('id',tenantId).single(),
    supabase.from('profiles').select('id').eq('tenant_id',tenantId).eq('department_id',deptId),
  ]);
  const staffIds = (staff||[]).map(s=>s.id);

  let opdHtml = '';
  if(dept?.opd_id){
    const { data:visits } = await fetchAllRows(() => supabase.from('visits')
      .select('status').eq('tenant_id',tenantId).eq('opd_id',dept.opd_id).eq('is_deleted',false)
      .gte('created_at',fromStart).lt('created_at',toEnd));
    const counts = {waiting:0,in_progress:0,completed:0,incomplete:0};
    (visits||[]).forEach(v=>{ if(counts[v.status]!==undefined) counts[v.status]++; });
    const total = (visits||[]).length;
    const ratio = dept.ncism_code ? UG_BED_RATIOS[dept.ncism_code] : null;
    const target = ratio ? Math.round((tRow?.opd_daily_target||0)*ratio*dayCount) : null;
    opdHtml = `<div style="margin-bottom:10px">
      <div style="font-size:11px;font-weight:700;color:var(--green-deep);margin-bottom:4px">🚪 OPD Visits</div>
      <div style="font-size:12.5px">Registered: <strong>${total}</strong> · Completed: <strong>${counts.completed}</strong> · Incomplete: <strong>${counts.incomplete}</strong> · Still waiting/in-progress: <strong>${counts.waiting+counts.in_progress}</strong></div>
      ${target!=null?`<div style="font-size:11px;color:var(--text-muted);margin-top:2px">Prorated NCISM target for ${dayCount} day${dayCount>1?'s':''}: <strong>${target}</strong> ${total>=target?'<span style="color:#2d7a4f">✅ met</span>':`<span style="color:#c0392b">${target-total} short</span>`}</div>`:''}
    </div>`;
  }

  // Session 152 — Atyayika/Emergency has no opd_id, so the OPD block above never fires for it;
  // emergency_cases.department_id gives this range view the same case-activity summary the
  // Today snapshot gets.
  let emergencyRangeHtml = '';
  if(dept?.category === 'ATYAYIKA'){
    const { data:cases } = await supabase.from('emergency_cases')
      .select('status,is_mlc').eq('tenant_id',tenantId).eq('department_id',deptId)
      .gte('arrival_time',fromStart).lt('arrival_time',toEnd);
    const ec = cases||[];
    const discharged = ec.filter(c=>c.status==='discharged').length;
    const admittedFromEr = ec.filter(c=>c.status==='admitted').length;
    const mlc = ec.filter(c=>c.is_mlc).length;
    emergencyRangeHtml = `<div style="margin-bottom:10px">
      <div style="font-size:11px;font-weight:700;color:var(--green-deep);margin-bottom:4px">🚑 Emergency Cases</div>
      <div style="font-size:12.5px">Registered: <strong>${ec.length}</strong> · Admitted: <strong>${admittedFromEr}</strong> · Discharged: <strong>${discharged}</strong> · MLC: <strong>${mlc}</strong></div>
    </div>`;
  }

  const { data:admissions } = await supabase.from('ipd_admissions')
    .select('status,admitted_at,discharged_at').eq('tenant_id',tenantId).eq('department_id',deptId)
    .or(`and(admitted_at.gte.${fromStart},admitted_at.lt.${toEnd}),and(discharged_at.gte.${fromStart},discharged_at.lt.${toEnd})`);
  const admittedInRange = (admissions||[]).filter(a=>a.admitted_at>=fromStart && a.admitted_at<toEnd).length;
  const dischargedInRange = (admissions||[]).filter(a=>a.discharged_at && a.discharged_at>=fromStart && a.discharged_at<toEnd).length;
  const ipdHtml = (admissions||[]).length ? `<div style="margin-bottom:10px">
    <div style="font-size:11px;font-weight:700;color:var(--green-deep);margin-bottom:4px">🛏️ IPD Admissions</div>
    <div style="font-size:12.5px">Admitted: <strong>${admittedInRange}</strong> · Discharged: <strong>${dischargedInRange}</strong></div>
  </div>` : '';

  let leaveHtml = '';
  if(staffIds.length){
    const { data:leaves } = await supabase.from('staff_leaves')
      .select('leave_type,from_date,to_date,profiles!profile_id(full_name),covering:profiles!covering_profile_id(full_name)')
      .eq('tenant_id',tenantId).eq('status','approved').in('profile_id',staffIds)
      .lte('from_date',to).gte('to_date',from);
    if((leaves||[]).length){
      leaveHtml = `<div>
        <div style="font-size:11px;font-weight:700;color:var(--green-deep);margin-bottom:4px">🏖️ Leave Taken</div>
        ${leaves.map(l=>`<div style="font-size:12px;padding:3px 0">${_esc(l.profiles?.full_name||'—')} — ${_esc(LEAVE_TYPE_LABELS_DD[l.leave_type]||l.leave_type)}, ${_fmtDD(l.from_date)}–${_fmtDD(l.to_date)}${l.covering?` (charge: ${_esc(l.covering.full_name)})`:''}</div>`).join('')}
      </div>`;
    }
  }

  const nothing = !opdHtml && !emergencyRangeHtml && !ipdHtml && !leaveHtml;
  rangeBody.innerHTML = nothing
    ? '<div style="font-size:12px;color:var(--text-muted)">No OPD visits, IPD admissions or leave recorded for this department in the selected range.</div>'
    : opdHtml + emergencyRangeHtml + ipdHtml + leaveHtml;
};
function _fmtDD(d){ return d ? new Date(d+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short'}) : '—'; } // ist-ok: local calendar date, same day everywhere

// ────────────────────────────────────────────────
// SECTION 4 — INFRASTRUCTURE
// ────────────────────────────────────────────────
const NCISM_INFRA = {
  reception:[
    {item_name:'Reception & Enquiry Counter at prominent entrance',         category:'space',      ncism_ref:'Sch XVI - Sec 2(a)'},
    {item_name:'Registration & Billing Counters (adequate number)',         category:'space',      ncism_ref:'Sch XVI - Sec 3'},
    {item_name:'Medical Record Room',                                       category:'space',      ncism_ref:'Sch XVI - Sec 9'},
    {item_name:'Entrance Lobby with adequate seating',                      category:'space',      ncism_ref:'Sch XVI - Sec 12(b)'},
    {item_name:'Adequate circulation area for free movement',               category:'space',      ncism_ref:'Sch XVI - Sec 12(a)'},
    {item_name:'Computer with updated hospital services database',          category:'equipment',  ncism_ref:'Sch XVI - Sec 2(d)'},
    {item_name:'Intercom / call transfer facility to all departments',      category:'equipment',  ncism_ref:'Sch XVI - Sec 2(d)'},
    {item_name:'Suggestion / Complaint / Feedback Box',                    category:'equipment',  ncism_ref:'Sch XVI - Sec 2(f)'},
    {item_name:'Wheelchairs at entrance (adequate number)',                 category:'equipment',  ncism_ref:'Sch XVI - Sec 12(c)'},
    {item_name:'Stretchers at entrance (adequate number)',                  category:'equipment',  ncism_ref:'Sch XVI - Sec 12(c)'},
    {item_name:'Computerised central registration system linked to NCISM', category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'ABHA-compatible HMIS (patient authentication via ABHA)',   category:'digital',    ncism_ref:'Sch XVI - Sec 5–6'},
    {item_name:'NAMASTE terminology alignment',                            category:'digital',    ncism_ref:'Sch XVI - Sec 8'},
    {item_name:'Multi-lingual receptionist(s)',                            category:'compliance', ncism_ref:'Sch XVI - Sec 2(b)'},
    {item_name:'Telephonic enquiry facility',                              category:'compliance', ncism_ref:'Sch XVI - Sec 2(c)'},
    // Schedule XVI — Minimum constructed area for Reception & Registration zone (Reg 39)
    {item_name:'Reception zone TOTAL — min 130 sqm (60) / 180 (100) / 230 (150) / 280 (200) [Sch XVI]', category:'space', ncism_ref:'Sch XVI - Area'},
    {item_name:'Reception and enquiry counter — min 3 sqm (60–100) / 5 (150) / 3 (200) [Sch XVI (a)]', category:'space', ncism_ref:'Sch XVI - Area (a)'},
    {item_name:'Reception and enquiry counter with PRO seating (optional) — min 6 sqm (60) / 8 (100) / 10 (150) / 12 (200) [Sch XVI (b)]', category:'space', ncism_ref:'Sch XVI - Area (b)'},
    {item_name:'Registration and billing counter — min 10 sqm (60) / 15 (100) / 15 (150) / 20 (200) [Sch XVI]', category:'space', ncism_ref:'Sch XVI - Area'},
    {item_name:'Medical record room with HMIS — min 10 sqm (all intakes) [Sch XVI]', category:'space', ncism_ref:'Sch XVI - Area'},
    {item_name:'Medical record room WITHOUT HMIS (incl. record technician accommodation) — min 25 sqm (all intakes) [Sch XVI]', category:'space', ncism_ref:'Sch XVI - Area'},
    // Section 39 + Table-7 — Minimum OPD Patient Attendance (student:patient ratio 1:2)
    {item_name:'OPD patient attendance: student-to-patient ratio maintained at 1:2 (NCISM mandatory) [Sec 39 / Table-7]', category:'compliance', ncism_ref:'Sec 39 / Table-7'},
    {item_name:'OPD minimum average patients/day — 120 (60-intake) / 200 (100) / 300 (150) / 400 (200) [Table-7]', category:'compliance', ncism_ref:'Table-7'},
    {item_name:'OPD attendance counted for 300 working days (12 months) per NCISM [Table-7 Note]', category:'compliance', ncism_ref:'Table-7'},
  ],
  screening_opd:[
    // Space & Area
    {item_name:'Triage / Screening counter at OPD zone entry',             category:'space',      ncism_ref:'Sch XVI - Sec 40(a)'},
    {item_name:'Examination cubicle(s) with curtain for privacy',          category:'space',      ncism_ref:'Sch XVI - Sec 40(b)'},
    {item_name:'Adequate waiting area with seating for screened patients', category:'space',      ncism_ref:'Sch XVI - Sec 40(c)'},
    {item_name:'Separate area for Emergency / Urgent triage cases',        category:'space',      ncism_ref:'Sch XVI - Sec 40(d)'},
    {item_name:'Hand-washing station / basin with soap & sanitiser',       category:'space',      ncism_ref:'Sch XVI - Sec 40(e)'},
    // Equipment
    {item_name:'Examination table (one per cubicle)',                      category:'equipment',  ncism_ref:'Sch XVI - Sec 40(f)'},
    {item_name:'Calibrated weighing scale',                                category:'equipment',  ncism_ref:'Sch XVI - Sec 40(g)'},
    {item_name:'Height measuring scale (stadiometer)',                     category:'equipment',  ncism_ref:'Sch XVI - Sec 40(g)'},
    {item_name:'Aneroid / digital BP apparatus',                          category:'equipment',  ncism_ref:'Sch XVI - Sec 40(h)'},
    {item_name:'Digital thermometer',                                      category:'equipment',  ncism_ref:'Sch XVI - Sec 40(h)'},
    {item_name:'Pulse oximeter (SpO₂)',                                    category:'equipment',  ncism_ref:'Sch XVI - Sec 40(h)'},
    {item_name:'Stethoscope',                                              category:'equipment',  ncism_ref:'Sch XVI - Sec 40(h)'},
    {item_name:'Pen torch / clinical torch',                               category:'equipment',  ncism_ref:'Sch XVI - Sec 40(h)'},
    {item_name:'Wheelchair and stretcher readily accessible',              category:'equipment',  ncism_ref:'Sch XVI - Sec 40(i)'},
    {item_name:'Biomedical waste bins (colour-coded)',                     category:'equipment',  ncism_ref:'Sch XVI - Sec 40(j)'},
    // Schedule XVIII #1 — NCISM minimum equipment (1 per screening cubicle/unit)
    {item_name:'Height and weight measuring tool — 1 per cubicle [Sch XVIII #1]',        category:'equipment',  ncism_ref:'Sch XVIII #1'},
    {item_name:'Non-mercurial sphygmomanometer — 1 per cubicle [Sch XVIII #1]',          category:'equipment',  ncism_ref:'Sch XVIII #1'},
    {item_name:'Clinical thermometer (non-contact) — 1 per cubicle [Sch XVIII #1]',      category:'equipment',  ncism_ref:'Sch XVIII #1'},
    {item_name:'Stethoscope — 1 per cubicle [Sch XVIII #1]',                              category:'equipment',  ncism_ref:'Sch XVIII #1'},
    {item_name:'Naadi recording equipment — 1 per cubicle [Sch XVIII #1 — Ayurveda specific]', category:'equipment', ncism_ref:'Sch XVIII #1'},
    // Digital & HMIS
    {item_name:'HMIS terminal for screening entry and routing',            category:'digital',    ncism_ref:'Sch XVI - Sec 40(k)'},
    {item_name:'Token / queue display system for patient call',            category:'digital',    ncism_ref:'Sch XVI - Sec 40(k)'},
    {item_name:'ABHA verification / Scan & Share QR facility',            category:'digital',    ncism_ref:'Sch XVI - Sec 40(l)'},
    // Compliance & Staffing
    {item_name:'Junior Resident / Medical Officer on duty at all times',   category:'compliance', ncism_ref:'Sch XVI - Sec 40(m)'},
    {item_name:'Minimum 1 Staff Nurse posted in Screening OPD',           category:'compliance', ncism_ref:'Sch XVI - Sec 40(m)'},
    {item_name:'Interns posted on rotation basis',                         category:'compliance', ncism_ref:'Sch XVI - Sec 40(n)'},
    {item_name:'Triage protocol chart displayed',                          category:'compliance', ncism_ref:'Sch XVI - Sec 40(o)'},
    {item_name:'Emergency escalation protocol displayed',                  category:'compliance', ncism_ref:'Sch XVI - Sec 40(o)'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Screening OPD area — min 15 sqm (60) / 20 (100) / 30 (150) / 40 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  emergency_opd:[
    // Space & Area
    {item_name:'Dedicated Emergency bay accessible directly from main entrance (24x7)', category:'space', ncism_ref:'NCISM Sec 6(a)'},
    {item_name:'Resuscitation / crash bay with clear access',                           category:'space', ncism_ref:'NCISM Sec 6(f)'},
    {item_name:'Observation ward with beds (not counted as IPD beds)',                  category:'space', ncism_ref:'NCISM Sec 6(f)(g)'},
    {item_name:'Doctors duty room (24x7 residential facility)',                         category:'space', ncism_ref:'NCISM Sec 6(d)'},
    {item_name:'Nurses station adjacent to observation beds',                           category:'space', ncism_ref:'NCISM Sec 6(d)'},
    {item_name:'Waiting area for patient relatives',                                    category:'space', ncism_ref:'NCISM Sec 6(e)'},
    {item_name:'Ramp / accessible route for non-ambulant, elderly, disabled patients',  category:'space', ncism_ref:'NCISM Sec 6(e)'},
    // Equipment
    {item_name:'Emergency drug trolley / crash cart with essential drugs',              category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'Ambu bag with face masks (adult + paediatric)',                        category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'Suction machine (electric)',                                            category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'Oxygen supply (piped or cylinders with regulator & flow meter)',        category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'IV stands and infusion sets',                                           category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'ECG machine',                                                           category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'Glucometer with strips',                                                category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'BP apparatus + stethoscope',                                            category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'Pulse oximeter (SpO₂)',                                                 category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'Stretcher (motorised / manual)',                                        category:'equipment', ncism_ref:'Sch XIX-XX'},
    {item_name:'Wheelchair at emergency bay',                                           category:'equipment', ncism_ref:'NCISM Sec 6(e)'},
    // Digital & HMIS
    {item_name:'HMIS terminal for emergency registration (24x7)',                       category:'digital', ncism_ref:'NCISM Sec 6(k)'},
    {item_name:'ABHA verification facility at emergency counter',                       category:'digital', ncism_ref:'NCISM Sec 6(l)'},
    {item_name:'Emergency case register (digital with paper backup)',                   category:'digital', ncism_ref:'NCISM Sec 6(k)'},
    // Compliance & Staffing
    {item_name:'RMO / EMO / GDMO posted round-the-clock without gap',                  category:'compliance', ncism_ref:'NCISM Sec 6(d)'},
    {item_name:'Specialty consultants on-call roster displayed',                        category:'compliance', ncism_ref:'NCISM Sec 6(d)'},
    {item_name:'MBBS doctor appointed for emergency cover if required (NCISM provision)',category:'compliance', ncism_ref:'NCISM Sec 6(b)'},
    {item_name:'24x7 operation — no holiday for emergency unit',                        category:'compliance', ncism_ref:'NCISM Sec 6(c)'},
    {item_name:'Observation bed register maintained separately from IPD census',        category:'compliance', ncism_ref:'NCISM Sec 6(g)'},
    {item_name:'Emergency escalation and inter-departmental referral protocol',         category:'compliance', ncism_ref:'NCISM Sec 6(a)'},
    {item_name:'Ambulance with driver on standby',                                      category:'compliance', ncism_ref:'NCISM Sec 6(e)'},
    // Schedule XIX — NCISM minimum for Atyayika OPD + Observation Beds (60-intake minimum)
    {item_name:'Motorized bed 4-section with mattress — min 2 (60-intake) / 4 (150–200) [Sch XIX]', category:'equipment', ncism_ref:'Sch XIX #1'},
    {item_name:'Wheel chair — min 1 (60–100) / 2 (150–200) [Sch XIX]',               category:'equipment',  ncism_ref:'Sch XIX #2'},
    {item_name:'Bedside locker — min 2 (60-intake) / 4 (150–200) [Sch XIX]',         category:'equipment',  ncism_ref:'Sch XIX #3'},
    {item_name:'Over bed table — min 2 (60-intake) / 4 (150–200) [Sch XIX]',         category:'equipment',  ncism_ref:'Sch XIX #4'},
    {item_name:'IV stand (SS rod + castor base) — min 2 (60-intake) / 4 (150–200) [Sch XIX]', category:'equipment', ncism_ref:'Sch XIX #5'},
    {item_name:'Multi para monitor — min 2 (60-intake) / 4 (150–200) [Sch XIX]',     category:'equipment',  ncism_ref:'Sch XIX #7'},
    {item_name:'ICU ventilator — min 2 (60-intake) / 4 (150–200) [Sch XIX]',         category:'equipment',  ncism_ref:'Sch XIX #8'},
    {item_name:'Portable monitor — min 1 (60–100) / 3 (150–200) [Sch XIX]',          category:'equipment',  ncism_ref:'Sch XIX #9'},
    {item_name:'Portable ventilator — min 1 (60–100) / 2 (150–200) [Sch XIX]',       category:'equipment',  ncism_ref:'Sch XIX #10'},
    {item_name:'Portable X-ray — min 1 [Sch XIX]',                                   category:'equipment',  ncism_ref:'Sch XIX #11'},
    {item_name:'Patient stretcher — min 1 (60–100) / 2 (150–200) [Sch XIX]',         category:'equipment',  ncism_ref:'Sch XIX #12'},
    {item_name:'Dressing trolley — min 1 (60–100) / 2 (150–200) [Sch XIX]',          category:'equipment',  ncism_ref:'Sch XIX #13'},
    {item_name:'Drug trolley / medicine cart — min 1 (60–100) / 2 (150–200) [Sch XIX]', category:'equipment', ncism_ref:'Sch XIX #14'},
    {item_name:'ECG machine trolley — min 1 (60–100) / 2 (150–200) [Sch XIX]',       category:'equipment',  ncism_ref:'Sch XIX #15'},
    {item_name:'X-Ray view box — min 1 [Sch XIX]',                                   category:'equipment',  ncism_ref:'Sch XIX #16'},
    // Schedule XIX #17–24 — Emergency OPD additional items (Ayurveda-specific)
    {item_name:'Suction machine — min 1 (60–100) / 2 (150–200) [Sch XIX #17]',       category:'equipment',  ncism_ref:'Sch XIX #17'},
    {item_name:'Suturing set — min 2 (60–100) / 3–5 (150–200) [Sch XIX #18]',        category:'equipment',  ncism_ref:'Sch XIX #18'},
    {item_name:'Agnikarma kit — min 1 [Sch XIX #19 — Ayurveda Emergency]',            category:'equipment',  ncism_ref:'Sch XIX #19'},
    {item_name:'Dhuma yantra (medicated fumigation device) — min 1 (60–100) / 2 (150–200) [Sch XIX #20 — Ayurveda Emergency]', category:'equipment', ncism_ref:'Sch XIX #20'},
    {item_name:'Naadi recording equipment — min 1 (60–100) / 2 (150–200) [Sch XIX #21 — Ayurveda Emergency]', category:'equipment', ncism_ref:'Sch XIX #21'},
    {item_name:'Sthanik swedana yantra (local fomentation device) — min 1 (60–100) / 2 (150–200) [Sch XIX #22 — Ayurveda Emergency]', category:'equipment', ncism_ref:'Sch XIX #22'},
    {item_name:'Common diagnostic tools: non-mercury BP, stethoscope, torch, thermometer (non-contact), tongue depressor, weight/height stand, measuring tape — as required [Sch XIX #23]', category:'equipment', ncism_ref:'Sch XIX #23'},
    {item_name:'Emergency medicines stocked — as required [Sch XIX #24]',             category:'equipment',  ncism_ref:'Sch XIX #24'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Atyayika Chikitsa (Emergency) OPD area incl. observation beds — min 30 sqm (60–100) / 40 (150–200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  atyayika_icu:[
    // Atyayika Ward Intensive Care Unit — Schedule XIX items 25–57
    // Quantities: col 3=60-intake, col 4=100, col 5=150, col 6=200
    {item_name:'Motorised bed 4-section with mattress — min 4 (60–100) / 6 (150–200) [Sch XIX ICU #25]', category:'equipment', ncism_ref:'Sch XIX ICU #25'},
    {item_name:'Wheel chair — min 2 (60–100) / 6 (150–200) [Sch XIX ICU #26]',       category:'equipment',  ncism_ref:'Sch XIX ICU #26'},
    {item_name:'Bedside locker — min 4 (60–100) / 6 (150–200) [Sch XIX ICU #27]',    category:'equipment',  ncism_ref:'Sch XIX ICU #27'},
    {item_name:'Over bed table — min 4 (60–100) / 6 (150–200) [Sch XIX ICU #28]',    category:'equipment',  ncism_ref:'Sch XIX ICU #28'},
    {item_name:'IV stand (SS rod + castor base) — min 4 (60–100) / 6 (150–200) [Sch XIX ICU #29]', category:'equipment', ncism_ref:'Sch XIX ICU #29'},
    {item_name:'Foot step double — min 4 (60–100) / 6 (150–200) [Sch XIX ICU #30]',  category:'equipment',  ncism_ref:'Sch XIX ICU #30'},
    {item_name:'Multi para monitor — min 4 (60–100) / 6 (150–200) [Sch XIX ICU #31]',category:'equipment',  ncism_ref:'Sch XIX ICU #31'},
    {item_name:'ICU ventilator — min 3 (60–100) / 5 (150–200) [Sch XIX ICU #32]',    category:'equipment',  ncism_ref:'Sch XIX ICU #32'},
    {item_name:'Portable monitor — min 2 (60–100) / 3 (150–200) [Sch XIX ICU #33]',  category:'equipment',  ncism_ref:'Sch XIX ICU #33'},
    {item_name:'Portable ventilator — min 1 (60–100) / 2 (150–200) [Sch XIX ICU #34]',category:'equipment', ncism_ref:'Sch XIX ICU #34'},
    {item_name:'Portable X-ray — min 1 [Sch XIX ICU #35]',                            category:'equipment',  ncism_ref:'Sch XIX ICU #35'},
    {item_name:'Patient stretcher — min 1 (60–100) / 2 (150–200) [Sch XIX ICU #36]', category:'equipment',  ncism_ref:'Sch XIX ICU #36'},
    {item_name:'Dressing trolley — min 1 [Sch XIX ICU #37]',                          category:'equipment',  ncism_ref:'Sch XIX ICU #37'},
    {item_name:'Drug trolley / medicine cart — min 1 [Sch XIX ICU #38]',              category:'equipment',  ncism_ref:'Sch XIX ICU #38'},
    {item_name:'ECG machine trolley — min 1 [Sch XIX ICU #39]',                       category:'equipment',  ncism_ref:'Sch XIX ICU #39'},
    {item_name:'X-Ray view box — min 1 [Sch XIX ICU #40]',                            category:'equipment',  ncism_ref:'Sch XIX ICU #40'},
    {item_name:'Suction machine — min 1 [Sch XIX ICU #41]',                           category:'equipment',  ncism_ref:'Sch XIX ICU #41'},
    {item_name:'ICU bed ventilator resuscitation equipment — min 1 [Sch XIX ICU #42]',category:'equipment',  ncism_ref:'Sch XIX ICU #42'},
    {item_name:'Oropharyngeal and nasopharyngeal airways — as required [Sch XIX ICU #43]', category:'equipment', ncism_ref:'Sch XIX ICU #43'},
    {item_name:'Endotracheal tube — as required [Sch XIX ICU #44]',                   category:'equipment',  ncism_ref:'Sch XIX ICU #44'},
    {item_name:'Defibrillator — min 1 (mandatory all intake levels) [Sch XIX ICU #45]',category:'equipment', ncism_ref:'Sch XIX ICU #45'},
    {item_name:'Oxygen cylinder with flow meter / tubing / face mask / nasal prongs — as required [Sch XIX ICU #46]', category:'equipment', ncism_ref:'Sch XIX ICU #46'},
    {item_name:'Suction apparatus — min 2 [Sch XIX ICU #47]',                        category:'equipment',  ncism_ref:'Sch XIX ICU #47'},
    {item_name:'Multipara monitor — min 1 [Sch XIX ICU #48]',                        category:'equipment',  ncism_ref:'Sch XIX ICU #48'},
    {item_name:'Nebulizer — min 1 [Sch XIX ICU #49]',                                category:'equipment',  ncism_ref:'Sch XIX ICU #49'},
    {item_name:'ICU consumables: gloves, IV set, infusion set, syringes, needles, urinary catheter, collection bags — as required [Sch XIX ICU #50]', category:'equipment', ncism_ref:'Sch XIX ICU #50'},
    {item_name:'Suturing set — min 1 [Sch XIX ICU #51]',                              category:'equipment',  ncism_ref:'Sch XIX ICU #51'},
    // Ayurveda-specific ICU items (unique to Ayurveda hospitals)
    {item_name:'Agnikarma kit — min 1 [Sch XIX ICU #52 — Ayurveda ICU]',             category:'equipment',  ncism_ref:'Sch XIX ICU #52'},
    {item_name:'Dhuma yantra (medicated fumigation) — min 1 [Sch XIX ICU #53 — Ayurveda ICU]', category:'equipment', ncism_ref:'Sch XIX ICU #53'},
    {item_name:'Naadi recording equipment — min 1 (60–100) / 2 (150–200) [Sch XIX ICU #54 — Ayurveda ICU]', category:'equipment', ncism_ref:'Sch XIX ICU #54'},
    {item_name:'Sthanik sweda yantra — min 1 [Sch XIX ICU #55 — Ayurveda ICU]',      category:'equipment',  ncism_ref:'Sch XIX ICU #55'},
    {item_name:'Common diagnostic tools (non-mercury BP, stethoscope, torch, thermometer, tongue depressor, weight/height) — as required [Sch XIX ICU #56]', category:'equipment', ncism_ref:'Sch XIX ICU #56'},
    {item_name:'Emergency medicines stocked — as required [Sch XIX ICU #57]',         category:'equipment',  ncism_ref:'Sch XIX ICU #57'},
    // Space & Compliance
    {item_name:'ICU area separate from general ward — restricted access',             category:'space',      ncism_ref:'Sch XIX ICU'},
    {item_name:'Nurses station within or adjacent to ICU bay',                        category:'space',      ncism_ref:'Sch XIX ICU'},
    {item_name:'24×7 ICU nurse coverage',                                             category:'compliance', ncism_ref:'Sch XIX ICU'},
    {item_name:'ICU register maintained — admission, daily status, outcome',          category:'digital',    ncism_ref:'Sch XIX ICU'},
    {item_name:'ICU bed not counted in IPD regular bed census (NCISM)',               category:'compliance', ncism_ref:'§47(g) + Sch XIX'},
    // Section 42(a) — Atyayikachikitsa ICU specific requirements
    {item_name:'ICU fully air-conditioned — mandatory [Sec 42(a)(ii)]',              category:'compliance', ncism_ref:'Sec 42(a)(ii)'},
    {item_name:'ICU: easy access for emergency patients from OPD and ambulance bay [Sec 42(a)(ii)]', category:'compliance', ncism_ref:'Sec 42(a)(ii)'},
    {item_name:'ICU: oxygen outlets and suction points at every ICU bed [Sec 42(a)(ii)]', category:'equipment', ncism_ref:'Sec 42(a)(ii)'},
    {item_name:'ICU: connectivity to Operation Theatre [Sec 42(a)(ii)]',             category:'space',      ncism_ref:'Sec 42(a)(ii)'},
    {item_name:'ICU: sufficient lighting at every bed [Sec 42(a)(ii)]',              category:'space',      ncism_ref:'Sec 42(a)(ii)'},
    {item_name:'ICU: sufficient electrical points at every bed with suitable capacity [Sec 42(a)(ii)]', category:'space', ncism_ref:'Sec 42(a)(ii)'},
    {item_name:'ICU: nursing counter with necessary facilities inside the unit [Sec 42(a)(iii)]', category:'space', ncism_ref:'Sec 42(a)(iii)'},
    {item_name:'Head of Kayachikitsa dept = administrative head of Kayachikitsa ward AND Atyayika ICU [Sec 42(a)(i)]', category:'compliance', ncism_ref:'Sec 42(a)(i)'},
  ],
  preventive_opd:[
    // Space & Area
    {item_name:'Minimum 2 counselling cubicles with privacy (curtain / partition)',     category:'space',      ncism_ref:'NCISM Sec - Sch XVI(g)'},
    {item_name:'Prakriti / Saara assessment consultation room',                        category:'space',      ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Yoga and exercise hall (adequate space for group sessions)',            category:'space',      ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Waiting area with health promotion display boards',                    category:'space',      ncism_ref:'NCISM Sec - Sch XVI(a)'},
    {item_name:'Dedicated area for seasonal prophylaxis administration',               category:'space',      ncism_ref:'NCISM Sec - Sch XVI(f)'},
    // Equipment
    {item_name:'Weighing scale and height measure (anthropometric assessment)',        category:'equipment',  ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Prakriti / Saara assessment charts and reference forms',              category:'equipment',  ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Yoga mats (adequate number for group sessions)',                       category:'equipment',  ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Diet and nutrition counselling aids / food models',                   category:'equipment',  ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Seasonal prophylaxis drugs / herbal preparations (Rasayana)',         category:'equipment',  ncism_ref:'NCISM Sec - Sch XVI(f)'},
    {item_name:'Health education material (posters, pamphlets, display charts)',      category:'equipment',  ncism_ref:'NCISM Sec - Sch XVI(a)'},
    // Digital & HMIS
    {item_name:'HMIS terminal for counselling session records',                        category:'digital',    ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Swasthya Card generation module in HMIS',                             category:'digital',    ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Prakriti assessment digital form linked to patient record',            category:'digital',    ncism_ref:'NCISM Sec - Sch XVI(b)'},
    {item_name:'Employee health check-up register / tracking module',                 category:'digital',    ncism_ref:'NCISM Sec - Sch XVI(h)'},
    // Compliance & Staffing
    {item_name:'Swasthavritta has NO separate in-patient beds — consultants administer ritucharya / rejuvenation / health promotional therapies in collaboration with Panchakarma dept [Sec 42(d)]', category:'compliance', ncism_ref:'Sec 42(d)'},
    {item_name:'No prescription / no medicine dispensing protocol strictly enforced', category:'compliance', ncism_ref:'NCISM Sec - Sch XVI(c)'},
    {item_name:'Intra-OPD referral protocol (receiving referrals from all OPDs)',     category:'compliance', ncism_ref:'NCISM Sec - Sch XVI(d)'},
    {item_name:'IPD lifestyle consultation protocol (ward rounds advisory)',           category:'compliance', ncism_ref:'NCISM Sec - Sch XVI(e)'},
    {item_name:'Seasonal prophylaxis calendar / epidemic preparedness protocol',      category:'compliance', ncism_ref:'NCISM Sec - Sch XVI(f)'},
    {item_name:'Employee health check-up conducted periodically (annual minimum)',    category:'compliance', ncism_ref:'NCISM Sec - Sch XVI(h)'},
    {item_name:'Swasthya Card issued to all registered healthy individuals',          category:'compliance', ncism_ref:'NCISM Sec - Sch XVI(b)'},
    // Schedule XVIII #10 — Equipment as per Kayachikitsa (NCISM)
    {item_name:'Equipment as per Kayachikitsa list — Sch XVIII #10 applies to Swasthavritta OPD', category:'compliance', ncism_ref:'Sch XVIII #10'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Swasthya Rakshana OPD area incl. counselling cubicles — min 20 sqm (60) / 25 (100) / 35 (150) / 25×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  kayachikitsa_opd:[
    // Space & Area
    {item_name:'Waiting area with adequate seating for OPD patients',                  category:'space',      ncism_ref:'Sch XVI - KAY(a)'},
    {item_name:'Minimum 2 consultation cubicles (one per doctor on duty)',             category:'space',      ncism_ref:'Sch XVI - KAY(b)'},
    {item_name:'Examination area within or adjacent to each cubicle',                 category:'space',      ncism_ref:'Sch XVI - KAY(b)'},
    {item_name:'Teaching / case demonstration area (colleges and hospitals)',          category:'space',      ncism_ref:'Sch XVI - KAY(c)'},
    // Equipment
    {item_name:'Examination table (one per cubicle)',                                  category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'BP apparatus (aneroid or digital)',                                    category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Stethoscope',                                                          category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Digital thermometer',                                                  category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Pulse oximeter (SpO₂)',                                                category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Weighing scale and height measure',                                    category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Percussion / reflex hammer',                                           category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Tuning fork (128 Hz and 512 Hz)',                                      category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Pen torch / ophthalmoscope (basic)',                                   category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Naadi pareeksha bolster / cushion',                                    category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Tongue depressor (sterile / disposable)',                              category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    {item_name:'Measuring tape (for abdominal girth, limb measurements)',             category:'equipment',  ncism_ref:'Sch XIX - KAY'},
    // Schedule XVIII #2 — NCISM minimum equipment with quantities
    {item_name:'X-Ray view box — min 1 [Sch XVIII #2]',                              category:'equipment',  ncism_ref:'Sch XVIII #2'},
    {item_name:'Non-mercurial sphygmomanometer — min 2 [Sch XVIII #2]',              category:'equipment',  ncism_ref:'Sch XVIII #2'},
    {item_name:'Stethoscope — min 2 [Sch XVIII #2]',                                 category:'equipment',  ncism_ref:'Sch XVIII #2'},
    {item_name:'Clinical thermometer (non-contact) — min 2 [Sch XVIII #2]',          category:'equipment',  ncism_ref:'Sch XVIII #2'},
    {item_name:'Tongue depressor — min 2 [Sch XVIII #2]',                            category:'equipment',  ncism_ref:'Sch XVIII #2'},
    {item_name:'Weight and height measuring stand — min 1 [Sch XVIII #2]',           category:'equipment',  ncism_ref:'Sch XVIII #2'},
    {item_name:'Knee hammer — min 2 [Sch XVIII #2]',                                 category:'equipment',  ncism_ref:'Sch XVIII #2'},
    {item_name:'Torch — min 1 [Sch XVIII #2]',                                       category:'equipment',  ncism_ref:'Sch XVIII #2'},
    // Digital & HMIS
    {item_name:'HMIS terminal with NAMASTE-coded consultation notes',                  category:'digital',    ncism_ref:'Sch XVI - Sec 8'},
    {item_name:'NAMC + ICD-10 dual-coded diagnosis entry in HMIS',                    category:'digital',    ncism_ref:'Sch XVI - Sec 8'},
    {item_name:'Electronic prescription generation linked to pharmacy',               category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Investigation ordering linked to laboratory module',                  category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    // Compliance & Staffing
    {item_name:'NAMASTE-coded documentation mandatory for all consultations',          category:'compliance', ncism_ref:'Sch XVI - Sec 8'},
    {item_name:'Prakriti-based treatment documentation in case notes',                category:'compliance', ncism_ref:'Sch XVI - KAY'},
    {item_name:'Doctor duty register maintained',                                      category:'compliance', ncism_ref:'Sch XVI - KAY'},
    {item_name:'PG teaching / case presentation schedule maintained (colleges)',       category:'compliance', ncism_ref:'Sch XVI - KAY(c)'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Kaya Chikitsa OPD area — min 20 sqm (60) / 25 (100) / 35 (150) / 25×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  panchakarma_opd:[
    // Space & Area
    {item_name:'Consultation room for PK OPD (separate from therapy rooms)',           category:'space',      ncism_ref:'Sch XVI - PK(a)'},
    {item_name:'Male therapy rooms — minimum 2 (NCISM mandatory)',                    category:'space',      ncism_ref:'Sch XVI - PK(b)'},
    {item_name:'Female therapy rooms — minimum 2 (NCISM mandatory)',                  category:'space',      ncism_ref:'Sch XVI - PK(b)'},
    {item_name:'Separate changing/dressing rooms (male and female)',                  category:'space',      ncism_ref:'Sch XVI - PK(c)'},
    {item_name:'Waiting area for PK patients',                                        category:'space',      ncism_ref:'Sch XVI - PK(a)'},
    {item_name:'Oil and medicine storage room (labelled, temperature-controlled)',    category:'space',      ncism_ref:'Sch XVI - PK(d)'},
    {item_name:'Utility and linen cleaning area',                                     category:'space',      ncism_ref:'Sch XVI - PK(d)'},
    {item_name:'Steam / Sweda room',                                                  category:'space',      ncism_ref:'Sch XIX - PK'},
    // Equipment
    {item_name:'Dharapathi Droni — wooden treatment trough/table (one per room)',     category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Steam chamber / Sweda yantra (Bashpa Sweda)',                         category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Shirodhara stand and vessel',                                         category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Oil heating equipment (double boiler / warmer)',                      category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Kizhi preparation materials (linen bags, herbs, sand)',               category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Basti yantra (enema equipment — Anuvasana and Niruha)',               category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Nasya administration set',                                            category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Weighing balance for measuring oils and medicines',                   category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Adequate linens and towels (regular laundry protocol)',               category:'equipment',  ncism_ref:'Sch XIX - PK'},
    {item_name:'Biomedical waste bins (colour-coded)',                                category:'equipment',  ncism_ref:'Sch XIX - PK'},
    // Digital & HMIS
    {item_name:'HMIS terminal for PK consultation and therapy scheduling',            category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Therapy session tracker linked to therapist module',                  category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Referral receipt and inter-department coordination module',           category:'digital',    ncism_ref:'Sch XVI - PK(e)'},
    {item_name:'Oil and material usage linked to inventory / pharmacy',               category:'digital',    ncism_ref:'Sch XVI - PK(d)'},
    // Compliance & Staffing
    {item_name:'Minimum 2 male + 2 female therapists posted (NCISM mandate)',         category:'compliance', ncism_ref:'Sch XVI - PK(b)'},
    {item_name:'Patient consent form obtained before each PK procedure',              category:'compliance', ncism_ref:'Sch XVI - PK(f)'},
    {item_name:'Coordination protocol with referring OPD consultant',                 category:'compliance', ncism_ref:'Sch XVI - PK(e)'},
    {item_name:'Therapy completion report communicated back to referring doctor',     category:'compliance', ncism_ref:'Sch XVI - PK(e)'},
    {item_name:'Phase-wise therapy record: Purvakarma → Pradhana → Paschatkarma',   category:'compliance', ncism_ref:'Sch XVI - PK(g)'},
    {item_name:'Paschatkarma (post-therapy) diet and lifestyle advice given',        category:'compliance', ncism_ref:'Sch XVI - PK(g)'},
    // §47 Procedural Management Zone — Panchakarma Therapy Section
    {item_name:'Bheshajagara (medicine prep room) with refrigerator + cooking/heating facility', category:'space', ncism_ref:'§47(a)(viii)'},
    {item_name:'Issue counter for medications — prevents movement into prep room',   category:'space',      ncism_ref:'§47(a)(ix)'},
    {item_name:'Separate clean (Shuchi) area and dirty (Mala) area with hot water supply', category:'space', ncism_ref:'§47(a)(x)'},
    {item_name:'Designated biomedical waste management place and mechanism',         category:'compliance', ncism_ref:'§47(a)(xi)'},
    {item_name:'Each therapy room: fully equipped for ALL PK procedures (numbered, not named by therapy)', category:'compliance', ncism_ref:'§47(a)(xiii)'},
    {item_name:'At least ONE room equipped for Kaumara Panchakarma (under Kaumarabhritya consultant)', category:'equipment', ncism_ref:'§47(a)(xiii)'},
    {item_name:'Snehapana cubicles: patient + PK specialist seating, wash basin, sphygmomanometer, stethoscope, thermometer', category:'equipment', ncism_ref:'§47(a)(xiv)'},
    {item_name:'Raktamokshana conducted ONLY in Anushastra Karma unit under aseptic conditions', category:'compliance', ncism_ref:'§47(a)(xv)'},
    {item_name:'Therapist periodic health check-ups — record of last check for each therapist', category:'compliance', ncism_ref:'§47(a)(xvi)'},
    {item_name:'Separate room for male therapists + separate room for female therapists — with personal lockers or pigeon hole almirahs, adequate seating arrangement, and attached toilets [Sec 44(xi)]', category:'space', ncism_ref:'Sec 44(xi)'},
    {item_name:'PK medicine store with adequate refrigeration storage',              category:'space',      ncism_ref:'§47(a)(xvii)'},
    {item_name:'Emergency medicine kit — available at all times + periodic replacement check to avoid expiry', category:'compliance', ncism_ref:'§47(a)(xviii)'},
    {item_name:'Pre-PK fitness consultation documented for every patient (NCISM §47(vii))', category:'compliance', ncism_ref:'§47(a)(vii)'},
    {item_name:'Post-PK fitness review consultation scheduled after all Paschatkarma sessions complete', category:'compliance', ncism_ref:'§47(a)(vii)'},
    {item_name:'Consultation room equipped: X-ray view box, ECG machine, Electrocardiogram recording facility, BP (non-mercury), stethoscope, thermometer (non-contact), weighing scale, measuring tape, knee hammer, torch [Sec 44(iii)]', category:'equipment', ncism_ref:'Sec 44(iii)'},
    {item_name:'Reception counter computerised with HMIS — weekly therapy schedule + duty consultant displayed', category:'digital', ncism_ref:'§47(a)(v)'},
    // Schedule XVIII #8 — Equipment as per Kayachikitsa (NCISM)
    {item_name:'Equipment as per Kayachikitsa list — Sch XVIII #8 applies to Panchakarma OPD', category:'compliance', ncism_ref:'Sch XVIII #8'},
    // Schedule XXV — PK Section: Reception and waiting
    {item_name:'PK Reception: Computer with internet — min 1 [Sch XXV #1]',          category:'equipment',  ncism_ref:'Sch XXV #1'},
    {item_name:'PK Reception: Printer — min 1 [Sch XXV #2]',                         category:'equipment',  ncism_ref:'Sch XXV #2'},
    {item_name:'PK Reception: Furniture for seating — as required [Sch XXV #3]',     category:'equipment',  ncism_ref:'Sch XXV #3'},
    // Schedule XXV — PK Consultation room
    {item_name:'PK Consultation room: Examination table — min 1 [Sch XXV #4]',       category:'equipment',  ncism_ref:'Sch XXV #4'},
    {item_name:'PK Consultation room: Non-mercurial BP — min 2 (60–100) / 4 (150–200) [Sch XXV #5]', category:'equipment', ncism_ref:'Sch XXV #5'},
    {item_name:'PK Consultation room: Stethoscope — min 2 (60–100) / 4 (150–200) [Sch XXV #6]', category:'equipment', ncism_ref:'Sch XXV #6'},
    {item_name:'PK Consultation room: X-ray view box — min 1 [Sch XXV #7]',          category:'equipment',  ncism_ref:'Sch XXV #7'},
    {item_name:'PK Consultation room: Clinical thermometer (non-contact) — min 2 (60–100) / 4 (150–200) [Sch XXV #8]', category:'equipment', ncism_ref:'Sch XXV #8'},
    {item_name:'PK Consultation room: Height and weight measuring scale — min 1 [Sch XXV #9]', category:'equipment', ncism_ref:'Sch XXV #9'},
    {item_name:'PK Consultation room: Measuring tape — min 1 (60–100) / 2 (150–200) [Sch XXV #10]', category:'equipment', ncism_ref:'Sch XXV #10'},
    {item_name:'PK Consultation room: Torch — min 1 (60–100) / 2 (150–200) [Sch XXV #11]', category:'equipment', ncism_ref:'Sch XXV #11'},
    {item_name:'PK Consultation room: Knee hammer — min 2 (60–100) / 4 (150–200) [Sch XXV #12]', category:'equipment', ncism_ref:'Sch XXV #12'},
    {item_name:'PK Consultation room: Tongue depressor — min 2 (60–100) / 4 (150–200) [Sch XXV #13]', category:'equipment', ncism_ref:'Sch XXV #13'},
    {item_name:'PK Consultation room: ECG (Electrocardiogram) — min 1 [Sch XXV #14 — mandatory for PK fitness assessment]', category:'equipment', ncism_ref:'Sch XXV #14'},
    // Schedule XXV — Preparation room (store + waste management)
    {item_name:'PK Prep room: Cooking facility — as required [Sch XXV #15]',         category:'equipment',  ncism_ref:'Sch XXV #15'},
    {item_name:'PK Prep room: Cooking ware — as required [Sch XXV #16]',             category:'equipment',  ncism_ref:'Sch XXV #16'},
    {item_name:'PK Prep room: Storage — as required [Sch XXV #17]',                  category:'equipment',  ncism_ref:'Sch XXV #17'},
    {item_name:'PK Prep room: Refrigerator — min 1 each intake level [Sch XXV #18]', category:'equipment',  ncism_ref:'Sch XXV #18'},
    {item_name:'PK Prep room: Mixer grinder — min 1 [Sch XXV #18]',                  category:'equipment',  ncism_ref:'Sch XXV #18'},
    {item_name:'PK Prep room: Microwave oven — min 1 [Sch XXV #18]',                 category:'equipment',  ncism_ref:'Sch XXV #18'},
    {item_name:'PK Prep room: Water filter — min 1 [Sch XXV #19]',                   category:'equipment',  ncism_ref:'Sch XXV #19'},
    {item_name:'PK Prep room: Trays and utensils for transporting prepared medicines to therapy rooms [Sch XXV #20]', category:'equipment', ncism_ref:'Sch XXV #20'},
    {item_name:'PK Prep room: Biomedical waste management — as per specifications [Sch XXV #21]', category:'compliance', ncism_ref:'Sch XXV #21'},
    // Section 44(v)(vi)(vii)(viii) — Medushajagara / Preparation room additional requirements
    {item_name:'PK Prep room: Exhaust or electric chimney for cooking/heating area [Sec 44(v)]', category:'equipment', ncism_ref:'Sec 44(v)'},
    {item_name:'PK Prep room: Counter to issue medications to therapy rooms — avoids frequent movement of people into prep room [Sec 44(vi)]', category:'space', ncism_ref:'Sec 44(vi)'},
    {item_name:'PK Prep room: Designated clean and dirty utility area — separate washing area with hot water supply for cleaning used items [Sec 44(vii)]', category:'space', ncism_ref:'Sec 44(vii)'},
    {item_name:'PK Prep room: Designated place and mechanism for biomedical waste management [Sec 44(viii)]', category:'compliance', ncism_ref:'Sec 44(viii)'},
    // Schedule XXV — Snehapana cubicle
    {item_name:'Snehapana cubicle: Furniture — as required [Sch XXV #22]',           category:'equipment',  ncism_ref:'Sch XXV #22'},
    {item_name:'Snehapana cubicle: Seating arrangement specifically for Panchakarma specialist or junior doctor [Sec 44(ix)]', category:'equipment', ncism_ref:'Sec 44(ix)'},
    {item_name:'Snehapana cubicle: Non-mercurial BP — min 4 (60) / 6 (100) / 8 (150) / 10 (200) [Sch XXV #23]', category:'equipment', ncism_ref:'Sch XXV #23'},
    {item_name:'Snehapana cubicle: Clinical thermometer — min 4/6/8/10 [Sch XXV #24]',category:'equipment',  ncism_ref:'Sch XXV #24'},
    {item_name:'Snehapana cubicle: Wash basin with water tap — min 4/6/8/10 [Sch XXV #25]', category:'equipment', ncism_ref:'Sch XXV #25'},
    {item_name:'Snehapana cubicle: Stethoscope — min 4/6/8/10 [Sch XXV #26]',        category:'equipment',  ncism_ref:'Sch XXV #26'},
    // Schedule XXV — Therapy rooms (critical PK-specific items with exact counts)
    {item_name:'Therapy room: Droni (treatment trough) — min 6 (60) / 8 (100) / 12 (150) / 16 (200) [Sch XXV #27]', category:'equipment', ncism_ref:'Sch XXV #27'},
    {item_name:'Therapy room: Dhara stand — min 6 (60) / 8 (100) / 12 (150) / 16 (200) [Sch XXV #28]', category:'equipment', ncism_ref:'Sch XXV #28'},
    {item_name:'Therapy room: Heating source — as required [Sch XXV #29]',           category:'equipment',  ncism_ref:'Sch XXV #29'},
    {item_name:'Therapy room: Non-mercurial BP with stand — min 6/8/12/16 [Sch XXV #30]', category:'equipment', ncism_ref:'Sch XXV #30'},
    {item_name:'Therapy room: Stethoscope — min 6/8/12/16 [Sch XXV #31]',            category:'equipment',  ncism_ref:'Sch XXV #31'},
    {item_name:'Therapy room: Foot step stand — min 6/8/12/16 [Sch XXV #32]',        category:'equipment',  ncism_ref:'Sch XXV #32'},
    {item_name:'Therapy room: Swedana facility (sarvanga + sthanika) — each 6/8/12/16 [Sch XXV #33]', category:'equipment', ncism_ref:'Sch XXV #33'},
    {item_name:'Therapy room: Kati/Janu/Griva/Prista/Hridbasti rings — as required [Sch XXV #34]', category:'equipment', ncism_ref:'Sch XXV #34'},
    {item_name:'Therapy room: Dhara patra (vessel) — min 6/8/12/16 [Sch XXV #35]',  category:'equipment',  ncism_ref:'Sch XXV #35'},
    {item_name:'Therapy room: Consumables (trays, vessels, catheters, udvarthana churna, gloves, cotton) — as required [Sch XXV #36]', category:'equipment', ncism_ref:'Sch XXV #36'},
    // Schedule XXIV — Minimum constructed area (Reg 47)
    {item_name:'PK Reception and waiting — min 15 sqm (60) / 20 (100) / 25 (150) / 30 (200) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV #1'},
    {item_name:'PK Consultation room — min 25 sqm (60–100) / 50 sqm×2 (150–200) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV #2'},
    {item_name:'PK Preparation/store/waste — min 50 sqm (60–100) / 75 sqm (150–200) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV #3'},
    {item_name:'PK Therapy rooms Male — min 90 sqm (30×3, 60-intake) / 120 (30×4) / 180 (30×6) / 240 (30×8) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV #4'},
    {item_name:'PK Therapy rooms Female — min 90 sqm (30×3, 60-intake) / 120 (30×4) / 180 (30×6) / 240 (30×8) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV #5'},
    {item_name:'PK Cubicles — min 20 sqm (5×4, 60-intake) / 30 (5×6) / 40 (5×8) / 50 (5×10) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV #6'},
    {item_name:'PK Therapists room (M+F separate) — min 40 sqm (20×2) for all intakes [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV #7'},
    {item_name:'Panchakarma therapy section TOTAL — min 330 sqm (60) / 405 (100) / 590 (150) / 725 (200) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV - PK Total'},
    // Schedule XVII — OPD zone area for PK OPD room only (Sch XXIV covers therapy section separately)
    {item_name:'Panchakarma OPD consultation room area — min 20 sqm (60) / 25 (100) / 35 (150) / 25×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  shalya_opd:[
    // Space & Area
    {item_name:'Consultation room for Shalya OPD',                                    category:'space',      ncism_ref:'Sch XVI - SHY(a)'},
    {item_name:'Attached minor procedural room (for examination + minor surgery)',    category:'space',      ncism_ref:'Sch XVI - SHY(b)'},
    {item_name:'Instrument sterilization / autoclave area',                           category:'space',      ncism_ref:'Sch XVI - SHY(c)'},
    {item_name:'Patient changing/dressing cubicle (attached to procedural room)',     category:'space',      ncism_ref:'Sch XVI - SHY(b)'},
    {item_name:'Instrument cleaning and wash area',                                   category:'space',      ncism_ref:'Sch XVI - SHY(c)'},
    {item_name:'Waiting area for Shalya OPD patients',                               category:'space',      ncism_ref:'Sch XVI - SHY(a)'},
    // Equipment
    {item_name:'Examination table (consultation room)',                               category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    {item_name:'Procedure table with OT light (minor procedural room)',               category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    {item_name:'Minor surgical instrument set (scalpel, scissors, forceps, retractors)', category:'equipment', ncism_ref:'Sch XIX - SHY'},
    {item_name:'Kshara Sutra materials (alkaline thread, buttoned probe, sitz bath basin)', category:'equipment', ncism_ref:'Sch XIX - SHY'},
    {item_name:'Agni Karma set (Shalaka — metal probes for heat cautery)',            category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    {item_name:'Suture materials (absorbable and non-absorbable)',                    category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    {item_name:'Dressing materials (gauze, bandages, antiseptic)',                    category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    {item_name:'Autoclave / sterilization unit',                                      category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    {item_name:'Small suction machine',                                               category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    {item_name:'BP apparatus, stethoscope, pulse oximeter (pre-procedure assessment)',category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    {item_name:'Biomedical waste bins (sharps container + colour-coded bins)',        category:'equipment',  ncism_ref:'Sch XIX - SHY'},
    // Schedule XVIII #3 — NCISM minimum equipment with quantities
    {item_name:'X-Ray viewing box — min 1 [Sch XVIII #3]',                           category:'equipment',  ncism_ref:'Sch XVIII #3'},
    {item_name:'Instruments for ano-rectal examination — as required [Sch XVIII #3]',category:'equipment',  ncism_ref:'Sch XVIII #3'},
    {item_name:'Cheatle forceps — as required [Sch XVIII #3]',                       category:'equipment',  ncism_ref:'Sch XVIII #3'},
    {item_name:'Non-mercurial sphygmomanometer — min 2 [Sch XVIII #3]',              category:'equipment',  ncism_ref:'Sch XVIII #3'},
    {item_name:'Clinical thermometer (non-contact) — min 2 [Sch XVIII #3]',          category:'equipment',  ncism_ref:'Sch XVIII #3'},
    // Schedule XVIII #3 — OPD-attached Minor OT
    {item_name:'Minor OT: Spot light — min 1 [Sch XVIII #3 Minor OT]',               category:'equipment',  ncism_ref:'Sch XVIII #3'},
    {item_name:'Minor OT: Sterilizer — min 1 [Sch XVIII #3 Minor OT]',               category:'equipment',  ncism_ref:'Sch XVIII #3'},
    {item_name:'Minor OT: Trolley — min 1 [Sch XVIII #3 Minor OT]',                  category:'equipment',  ncism_ref:'Sch XVIII #3'},
    {item_name:'Minor OT: Basic surgical instrument set (toothed forceps, artery forceps, scissors, Bald Parker handle, blade, suturing kit, proctoscope, catheter, syringes, kidney tray) — 1 set [Sch XVIII #3]', category:'equipment', ncism_ref:'Sch XVIII #3'},
    {item_name:'Minor OT: Consumables and medicines for OPD surgical procedures — as required [Sch XVIII #3]', category:'equipment', ncism_ref:'Sch XVIII #3'},
    // Digital & HMIS
    {item_name:'HMIS terminal for OPD consultation and procedure records',            category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Kshara Sutra follow-up tracker (weekly thread change schedule)',      category:'digital',    ncism_ref:'Sch XVI - SHY(d)'},
    {item_name:'Minor OT procedure register (digital)',                               category:'digital',    ncism_ref:'Sch XVI - SHY(e)'},
    // Compliance & Staffing
    {item_name:'Informed consent obtained before every procedure',                    category:'compliance', ncism_ref:'Sch XVI - SHY(f)'},
    {item_name:'Sterilization log maintained (date, method, instruments)',            category:'compliance', ncism_ref:'Sch XVI - SHY(c)'},
    {item_name:'Kshara Sutra weekly change register with thread details',             category:'compliance', ncism_ref:'Sch XVI - SHY(d)'},
    {item_name:'OPD minor surgical register (case, procedure, outcome)',              category:'compliance', ncism_ref:'Sch XVI - SHY(e)'},
    {item_name:'OT Technician posted for minor procedural room',                      category:'compliance', ncism_ref:'Sch XVI - SHY(b)'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Shalya Chikitsa OPD area — min 20 sqm (60) / 25 (100) / 35 (150) / 25×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
    {item_name:'Procedural room / Minor OT for OPD — min 20 sqm (60–100) / 30 (150–200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  shalakya_netra_opd:[
    // Space & Area
    {item_name:'Consultation room with dark room examination area',                    category:'space',      ncism_ref:'Sch XVI - NET(a)'},
    {item_name:'Vision testing lane (minimum 6 metres for visual acuity chart)',      category:'space',      ncism_ref:'Sch XVI - NET(b)'},
    {item_name:'Netra Kriya Kalpa (ophthalmic procedure) room',                       category:'space',      ncism_ref:'Sch XVI - NET(c)'},
    {item_name:'Waiting area for ophthalmic patients',                                category:'space',      ncism_ref:'Sch XVI - NET(a)'},
    // Equipment
    {item_name:'Snellen chart / illuminated visual acuity chart',                     category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Trial lens box + trial frame',                                        category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Slit lamp (biomicroscope)',                                            category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Direct + indirect ophthalmoscope',                                    category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Tonometer (Schiotz or non-contact air puff)',                         category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Colour vision chart (Ishihara plates)',                               category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Pinhole occluder',                                                    category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Fluorescein strips + cobalt blue filter',                             category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Netra Tarpana vessel (medicated eye bath trough)',                    category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Anjana application set (collyrium rod/applicator)',                   category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Eye irrigation syringe + saline (eye wash)',                          category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Lacrimal syringing set',                                              category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Foreign body removal set (needle, slit lamp)',                        category:'equipment',  ncism_ref:'Sch XIX - NET'},
    {item_name:'Pen torch + magnifying loupe',                                        category:'equipment',  ncism_ref:'Sch XIX - NET'},
    // Schedule XVIII #4 — NCISM minimum equipment with quantities
    {item_name:'Auto refractometer — min 1 [Sch XVIII #4]',                          category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Ophthalmoscope — min 2 [Sch XVIII #4]',                              category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Applanation tonometer — min 1 [Sch XVIII #4]',                       category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Fundoscope — min 2 [Sch XVIII #4]',                                  category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Humphrey visual field analyser — min 1 [Sch XVIII #4]',              category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Slit lamp — min 1 [Sch XVIII #4]',                                   category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'X-Ray viewing box — min 1 [Sch XVIII #4]',                           category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Non-mercurial sphygmomanometer — min 2 [Sch XVIII #4]',              category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Stethoscope — min 2 [Sch XVIII #4]',                                 category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Clinical thermometer (non-contact) — min 2 [Sch XVIII #4]',          category:'equipment',  ncism_ref:'Sch XVIII #4'},
    {item_name:'Torch — min 2 [Sch XVIII #4]',                                       category:'equipment',  ncism_ref:'Sch XVIII #4'},
    // Digital & HMIS
    {item_name:'HMIS terminal for ophthalmic consultation records',                   category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Visual acuity recording (OD / OS / OU) in consultation notes',       category:'digital',    ncism_ref:'Sch XVI - NET(d)'},
    {item_name:'Netra Kriya Kalpa session tracker linked to therapy module',         category:'digital',    ncism_ref:'Sch XVI - NET(c)'},
    // Compliance & Staffing
    {item_name:'Dark room protocol followed for all fundus examinations',             category:'compliance', ncism_ref:'Sch XVI - NET(a)'},
    {item_name:'Patient consent obtained before Kriya Kalpa procedures',             category:'compliance', ncism_ref:'Sch XVI - NET(c)'},
    {item_name:'Instrument sterilization protocol for ophthalmic instruments',       category:'compliance', ncism_ref:'Sch XVI - NET(e)'},
    {item_name:'Referral protocol for surgical cases (cataract, retinal, glaucoma)', category:'compliance', ncism_ref:'Sch XVI - NET(f)'},
    {item_name:'Ophthalmic Technician posted for vision testing',                    category:'compliance', ncism_ref:'Sch XVI - NET(b)'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Shalakya Chikitsa (Netra) OPD area — min 25 sqm (60) / 30 (100) / 45 (150) / 30×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  shalakya_ent_opd:[
    // Space & Area
    {item_name:'Consultation room with ENT examination setup',                        category:'space',      ncism_ref:'Sch XVI - KNM(a)'},
    {item_name:'Kriya Kalpa procedure room (Karna Pooran, Nasya, Gandusha)',         category:'space',      ncism_ref:'Sch XVI - KNM(b)'},
    {item_name:'Minor procedure area (nasal packing, ear syringing, throat)',        category:'space',      ncism_ref:'Sch XVI - KNM(c)'},
    {item_name:'Waiting area for ENT patients',                                      category:'space',      ncism_ref:'Sch XVI - KNM(a)'},
    // Equipment
    {item_name:'ENT diagnostic set (otoscope, nasal speculum, tongue depressor)',    category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Headlight / forehead mirror',                                        category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Tuning forks — 256 Hz and 512 Hz (Rinne + Weber tests)',             category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Indirect laryngoscope (laryngeal mirror set)',                       category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Ear syringing set (wax removal)',                                    category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Karna Pooran set (ear oil instillation vessel + dropper)',           category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Nasya administration set (nasal drop applicator)',                   category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Gandusha / Kavala preparation vessels',                              category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Dhumapana set (medicated inhalation pipe)',                          category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Foreign body removal forceps (ear, nose, throat)',                   category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Suction machine + Yankauer tip',                                     category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Epistaxis management set (nasal packing + cautery)',                 category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'BP apparatus + pen torch',                                           category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    {item_name:'Biomedical waste bins (colour-coded)',                               category:'equipment',  ncism_ref:'Sch XIX - KNM'},
    // Schedule XVIII #5 — NCISM minimum equipment with quantities
    {item_name:'Tuning forks — min 5 [Sch XVIII #5]',                               category:'equipment',  ncism_ref:'Sch XVIII #5'},
    {item_name:'Auroscope — min 5 [Sch XVIII #5]',                                  category:'equipment',  ncism_ref:'Sch XVIII #5'},
    {item_name:'Puretone Audiometer — min 1 [Sch XVIII #5]',                        category:'equipment',  ncism_ref:'Sch XVIII #5'},
    {item_name:'Tongue depressor, Nasal speculum, Nasal packing forceps — 5 each [Sch XVIII #5]', category:'equipment', ncism_ref:'Sch XVIII #5'},
    {item_name:'Ear, nose, throat kit — min 1 [Sch XVIII #5]',                      category:'equipment',  ncism_ref:'Sch XVIII #5'},
    {item_name:'Head set for light focus — min 1 [Sch XVIII #5]',                   category:'equipment',  ncism_ref:'Sch XVIII #5'},
    {item_name:'X-Ray viewing box — min 1 [Sch XVIII #5]',                          category:'equipment',  ncism_ref:'Sch XVIII #5'},
    {item_name:'Non-mercurial sphygmomanometer — min 2 [Sch XVIII #5]',             category:'equipment',  ncism_ref:'Sch XVIII #5'},
    {item_name:'Stethoscope — min 2 [Sch XVIII #5]',                                category:'equipment',  ncism_ref:'Sch XVIII #5'},
    {item_name:'Clinical thermometer (non-contact) — min 2 [Sch XVIII #5]',         category:'equipment',  ncism_ref:'Sch XVIII #5'},
    // Digital & HMIS
    {item_name:'HMIS terminal for ENT consultation and procedure records',           category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Hearing assessment records (OD/OS — tuning fork + whisper test)',    category:'digital',    ncism_ref:'Sch XVI - KNM(d)'},
    {item_name:'Kriya Kalpa session tracker for ENT procedures',                     category:'digital',    ncism_ref:'Sch XVI - KNM(b)'},
    // Compliance & Staffing
    {item_name:'Patient consent obtained before each Kriya Kalpa procedure',        category:'compliance', ncism_ref:'Sch XVI - KNM(e)'},
    {item_name:'Instrument sterilization protocol for ENT instruments',             category:'compliance', ncism_ref:'Sch XVI - KNM(f)'},
    {item_name:'Referral protocol for surgical cases (tonsil, septum, mastoid)',    category:'compliance', ncism_ref:'Sch XVI - KNM(g)'},
    {item_name:'ENT Technician posted for diagnostic and procedure support',        category:'compliance', ncism_ref:'Sch XVI - KNM(b)'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Shalakya Chikitsa (Karna Naasa Mukha) OPD area — min 20 sqm (60) / 30 (100) / 45 (150) / 30×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  prasuti_streeroga_opd:[
    // Space & Area
    {item_name:'Consultation room for Obs/Gyn OPD',                                   category:'space',      ncism_ref:'Sch XVI - PSR(a)'},
    {item_name:'Attached examination room with privacy curtains (NCISM mandatory)',   category:'space',      ncism_ref:'Sch XVI - PSR(b)'},
    {item_name:'Dedicated toilet facility for patients (NCISM mandatory)',            category:'space',      ncism_ref:'Sch XVI - PSR(c)'},
    {item_name:'If two OPDs: separate examination rooms for Prasuti and Streeroga',  category:'space',      ncism_ref:'Sch XVI - PSR(d)'},
    {item_name:'Waiting area with adequate seating',                                  category:'space',      ncism_ref:'Sch XVI - PSR(a)'},
    // Equipment
    {item_name:'Obstetric examination table with stirrups + privacy screen',          category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Weighing scale (maternal weight tracking)',                           category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'BP apparatus + stethoscope',                                          category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Fetoscope / Doppler (for FHS auscultation)',                          category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Measuring tape (fundal height measurement)',                          category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Pelvimeter (clinical pelvimetry)',                                    category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Gynaecological set (Cusco speculum, Sim speculum, uterine sound)',   category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Urine dipstick test kit (proteinuria, glucose — ANC screening)',     category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Glucometer with strips (GDM screening)',                              category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Sterile gloves and dressing materials (adequate supply)',             category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Pelvic anatomical model (for patient education and teaching)',        category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    {item_name:'Biomedical waste bins (colour-coded)',                                category:'equipment',  ncism_ref:'Sch XIX - PSR'},
    // Digital & HMIS
    {item_name:'HMIS terminal for Obs/Gyn consultation records',                      category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Antenatal card (ANC) linked to patient ABHA record in HMIS',        category:'digital',    ncism_ref:'Sch XVI - PSR(e)'},
    {item_name:'Obstetric history fields: LMP, EDD, Gravida/Para/Abortion/Living',  category:'digital',    ncism_ref:'Sch XVI - PSR(e)'},
    // Compliance & Staffing
    {item_name:'Female doctor or female staff present during all examinations',      category:'compliance', ncism_ref:'Sch XVI - PSR(f)'},
    {item_name:'Patient privacy and confidentiality protocol strictly followed',     category:'compliance', ncism_ref:'Sch XVI - PSR(f)'},
    {item_name:'ANC card maintained and updated at every antenatal visit',           category:'compliance', ncism_ref:'Sch XVI - PSR(e)'},
    {item_name:'High-risk pregnancy referral protocol in place',                     category:'compliance', ncism_ref:'Sch XVI - PSR(g)'},
    {item_name:'If two OPDs: dedicated consultants — no rotation between Prasuti and Streeroga OPDs (NCISM)',category:'compliance',ncism_ref:'Sch XVI - PSR(d)'},
    {item_name:'ANM posted for antenatal and post-natal care support',               category:'compliance', ncism_ref:'Sch XVI - PSR(h)'},
    // §47(e) Prasuti & Streeroga Procedural Room
    {item_name:'Procedural room common for OPD and IPD (§47(e))',                    category:'space',      ncism_ref:'§47(e)(i)'},
    {item_name:'Head of Prasuti & Streeroga dept = administrative head of this unit',category:'compliance', ncism_ref:'§47(f)'},
    // §47(g) Yoni procedures
    {item_name:'Adequate space and equipment for Yoni Pichu (oil-soaked cotton placement)', category:'space', ncism_ref:'§47(g)'},
    {item_name:'Adequate space and equipment for Yoni Dhupana (medicated fumigation)', category:'space',    ncism_ref:'§47(g)'},
    {item_name:'Adequate space and equipment for Yoni Purana (vaginal packing with herbal formulations)', category:'space', ncism_ref:'§47(g)'},
    {item_name:'Yoni Prakshalan (medicated douche) facility',                        category:'space',      ncism_ref:'§47(g)'},
    {item_name:'Sterile disposables for Yoni procedures (gloves, applicators, cotton, herbal oils)', category:'equipment', ncism_ref:'§47(g)'},
    {item_name:'Privacy screens / curtains for all procedural areas',                category:'space',      ncism_ref:'§47(g)'},
    // Schedule XXIV — Minimum area
    {item_name:'Prasuti-Streeroga procedural room area — min 30 sqm (60–100) / 30×2 sqm (150–200) [Sch XXIV #12]', category:'space', ncism_ref:'Sch XXIV #12'},
    // Schedule XVIII #6 — NCISM minimum equipment with quantities
    {item_name:'Weighing machine — min 2 [Sch XVIII #6]',                            category:'equipment',  ncism_ref:'Sch XVIII #6'},
    {item_name:'Sims\'s speculum — min 5 [Sch XVIII #6]',                            category:'equipment',  ncism_ref:'Sch XVIII #6'},
    {item_name:'Cusco\'s speculum — min 5 [Sch XVIII #6]',                           category:'equipment',  ncism_ref:'Sch XVIII #6'},
    {item_name:'Clinical thermometer (non-contact) — min 2 [Sch XVIII #6]',          category:'equipment',  ncism_ref:'Sch XVIII #6'},
    {item_name:'Measuring tape — min 2 [Sch XVIII #6]',                              category:'equipment',  ncism_ref:'Sch XVIII #6'},
    {item_name:'X-Ray view box — min 1 [Sch XVIII #6]',                              category:'equipment',  ncism_ref:'Sch XVIII #6'},
    {item_name:'Non-mercurial sphygmomanometer — min 2 [Sch XVIII #6]',              category:'equipment',  ncism_ref:'Sch XVIII #6'},
    {item_name:'Stethoscope — min 2 [Sch XVIII #6]',                                 category:'equipment',  ncism_ref:'Sch XVIII #6'},
    // Schedule XXVII #7-13 — Prasuti Tantra and Stree Roga Procedural Room (Reg 47)
    {item_name:'Procedural room: Computer with internet and printer — min 1 [Sch XXVII #7]', category:'equipment', ncism_ref:'Sch XXVII #7'},
    {item_name:'Procedural room: Examination table — min 1 [Sch XXVII #8]',          category:'equipment',  ncism_ref:'Sch XXVII #8'},
    {item_name:'Procedural room: Spot light — min 1 [Sch XXVII #9]',                 category:'equipment',  ncism_ref:'Sch XXVII #9'},
    {item_name:'Procedural room: Sterilizer — min 1 [Sch XXVII #10]',                category:'equipment',  ncism_ref:'Sch XXVII #10'},
    {item_name:'Procedural room: Trolley — min 1 [Sch XXVII #11]',                   category:'equipment',  ncism_ref:'Sch XXVII #11'},
    {item_name:'Procedural room: Basic instruments set (Sim\'s speculum, Cusco\'s speculum, suturing kit, proctoscope, catheter, syringes, kidney trays) — min 1 set [Sch XXVII #12]', category:'equipment', ncism_ref:'Sch XXVII #12'},
    {item_name:'Procedural room: Consumables and medicines for Yoni procedures (Yogi Pichu, Yoni Dhoopana, Yoni Prakshalana) — as required [Sch XXVII #13]', category:'equipment', ncism_ref:'Sch XXVII #13'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Prasuti-Streeroga OPD area — min 20 sqm (60) / 25 (100) / 35 (150) / 25×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
    {item_name:'Prasuti-Streeroga procedural rooms (02 rooms, one each for Prasuti and Streeroga) — min 20 sqm (60–100) / 30 (150) / 20×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  kaumarabhritya_opd:[
    // Space & Area
    {item_name:'Consultation room for Kaumarabhritya OPD',                            category:'space',      ncism_ref:'Sch XVI - KBR(a)'},
    {item_name:'Examination area adjacent to consultation room',                      category:'space',      ncism_ref:'Sch XVI - KBR(a)'},
    {item_name:'Child-friendly waiting area (play area or child-appropriate décor)',  category:'space',      ncism_ref:'Sch XVI - KBR(b)'},
    {item_name:'Breastfeeding / lactation room for mothers of infants',               category:'space',      ncism_ref:'Sch XVI - KBR(c)'},
    {item_name:'Child-accessible toilet facility',                                    category:'space',      ncism_ref:'Sch XVI - KBR(c)'},
    // Equipment
    {item_name:'Pediatric examination table',                                         category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Infant weighing scale (100g precision)',                              category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Infantometer (length measuring board for infants)',                   category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Standing height measure (stadiometer for toddlers+)',                 category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Head circumference tape (Lasso-o / flexible tape)',                   category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Pediatric BP cuff set (infant, child, adolescent sizes)',             category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Pediatric stethoscope',                                               category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Pulse oximeter with pediatric probe',                                 category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Digital thermometer (axillary / rectal for neonates)',                category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Growth chart (WHO / IAP — height, weight, HC, BMI for age)',         category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Pediatric reflex hammer + pen torch',                                 category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Otoscope + ophthalmoscope with pediatric speculum',                  category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    {item_name:'Tongue depressor (disposable)',                                       category:'equipment',  ncism_ref:'Sch XIX - KBR'},
    // Schedule XVIII #7 — NCISM minimum equipment with quantities (Kaumarabhritya)
    {item_name:'Non-mercurial sphygmomanometer WITH PEDIATRIC CUFF — min 2 [Sch XVIII #7]', category:'equipment', ncism_ref:'Sch XVIII #7'},
    {item_name:'Neonatal weighing scale — min 1 [Sch XVIII #7]',                     category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Pediatric weighing scale — min 1 [Sch XVIII #7]',                    category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Infantometer — as required [Sch XVIII #7]',                          category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Height measurement scale — min 1 [Sch XVIII #7]',                   category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Pediatric stethoscope — min 2 [Sch XVIII #7]',                       category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Oroscope (Otoscope) — min 5 [Sch XVIII #7]',                         category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Bilirubinometer — min 2 [Sch XVIII #7 — neonatal jaundice assessment]', category:'equipment', ncism_ref:'Sch XVIII #7'},
    {item_name:'Knee hammer — min 2 [Sch XVIII #7]',                                 category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Tongue depressors — min 5 [Sch XVIII #7]',                           category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'X-Ray view box — min 1 [Sch XVIII #7]',                              category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Clinical thermometer (non-contact) — min 2 [Sch XVIII #7]',          category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Measuring tapes — min 2 [Sch XVIII #7]',                             category:'equipment',  ncism_ref:'Sch XVIII #7'},
    {item_name:'Torch — min 1 [Sch XVIII #7]',                                       category:'equipment',  ncism_ref:'Sch XVIII #7'},
    // Digital & HMIS
    {item_name:'HMIS terminal with age-adjusted vital normal ranges displayed',       category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Immunization record linked to patient profile in HMIS',              category:'digital',    ncism_ref:'Sch XVI - KBR(d)'},
    {item_name:'Growth chart module (height/weight/HC plotted against age)',         category:'digital',    ncism_ref:'Sch XVI - KBR(e)'},
    {item_name:'Pediatric drug dosage calculator (weight-based) in HMIS',           category:'digital',    ncism_ref:'Sch XVI - KBR(f)'},
    // Compliance & Staffing
    {item_name:'Parent / Guardian consent obtained before all procedures',           category:'compliance', ncism_ref:'Sch XVI - KBR(g)'},
    {item_name:'Age verification at OPD registration (0–18 years only)',             category:'compliance', ncism_ref:'Sch XVI - KBR(a)'},
    {item_name:'Immunization record updated at every visit',                         category:'compliance', ncism_ref:'Sch XVI - KBR(d)'},
    {item_name:'Growth monitoring and developmental milestone assessment done',      category:'compliance', ncism_ref:'Sch XVI - KBR(e)'},
    {item_name:'Breastfeeding counselling provided for mothers of infants',          category:'compliance', ncism_ref:'Sch XVI - KBR(c)'},
    {item_name:'Child protection / safeguarding protocol in place',                  category:'compliance', ncism_ref:'Sch XVI - KBR(h)'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Kaumarabhritya OPD area — min 20 sqm (60) / 25 (100) / 35 (150) / 25×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  agadatantra_opd:[
    // Space & Area
    {item_name:'Consultation room for Visha Chikitsa OPD',                            category:'space',      ncism_ref:'Sch XVI - AGD(a)'},
    {item_name:'Observation area for bite/sting patients (post-treatment monitoring)',category:'space',      ncism_ref:'Sch XVI - AGD(b)'},
    {item_name:'Procedure area (antidote administration, Vamana/Virechana detox)',   category:'space',      ncism_ref:'Sch XVI - AGD(c)'},
    {item_name:'Antidote and medicine storage (temperature-controlled)',              category:'space',      ncism_ref:'Sch XVI - AGD(d)'},
    {item_name:'Waiting area',                                                        category:'space',      ncism_ref:'Sch XVI - AGD(a)'},
    // Equipment
    {item_name:'Examination table + BP apparatus, stethoscope, pulse oximeter',      category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    {item_name:'Tourniquet and pressure immobilisation bandage (bite first aid)',     category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    {item_name:'Emergency drug kit (atropine, antihistamine, adrenaline — anaphylaxis)',category:'equipment',ncism_ref:'Sch XIX - AGD'},
    {item_name:'Oxygen supply with mask + suction machine (respiratory emergency)',  category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    {item_name:'IV access kit (cannula, IV fluids, infusion set)',                   category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    {item_name:'Glucometer (systemic toxicity monitoring)',                           category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    {item_name:'Vamana set (therapeutic emesis equipment for Ayurveda detox)',       category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    {item_name:'Antidote preparation area (Shirisha, Manashila, Haritaki preparations)', category:'equipment', ncism_ref:'Sch XIX - AGD'},
    {item_name:'Snake / insect / scorpion identification chart',                     category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    {item_name:'Forensic specimen collection kit (for medico-legal poisoning cases)',category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    {item_name:'Biomedical waste bins (colour-coded)',                               category:'equipment',  ncism_ref:'Sch XIX - AGD'},
    // Schedule XVIII #9 — Equipment as per Kayachikitsa (NCISM)
    {item_name:'Equipment as per Kayachikitsa list — Sch XVIII #9 applies to Visha Chikitsa/Agada OPD', category:'compliance', ncism_ref:'Sch XVIII #9'},
    // Digital & HMIS
    {item_name:'HMIS terminal for consultation and poison case records',              category:'digital',    ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Poison case register (medico-legal statutory register — separate from OPD register)', category:'digital', ncism_ref:'Sch XVI - AGD(e)'},
    {item_name:'Visha classification fields: type (Sthavara/Jangama/Kritima), Dushivisha/Garavisha, route, severity', category:'digital', ncism_ref:'Sch XVI - AGD(f)'},
    {item_name:'Emergency escalation link to Atyayika Chikitsa for deteriorating cases', category:'digital', ncism_ref:'Sch XVI - AGD(g)'},
    // Compliance & Staffing
    {item_name:'Poison case register maintained — statutory medico-legal requirement',category:'compliance', ncism_ref:'Sch XVI - AGD(e)'},
    {item_name:'Mandatory reporting to police / authorities for suspicious poisoning', category:'compliance', ncism_ref:'Sch XVI - AGD(h)'},
    {item_name:'Emergency escalation protocol to Atyayika / higher centre',          category:'compliance', ncism_ref:'Sch XVI - AGD(g)'},
    {item_name:'Coordination protocol with Kayachikitsa for systemic complications', category:'compliance', ncism_ref:'Sch XVI - AGD(i)'},
    {item_name:'Antidote storage and expiry monitoring protocol',                    category:'compliance', ncism_ref:'Sch XVI - AGD(d)'},
    // Section 42(b) — Visha Chikitsa Ward authority
    {item_name:'Visha Chikitsa Ward under administrative control of Agadatantra dept head [Sec 42(b)(i)]', category:'compliance', ncism_ref:'Sec 42(b)(i)'},
    {item_name:'Consultants of Agadatantra + specialty clinic consultants (if any) = authorised to admit patients in this ward [Sec 42(b)(i)]', category:'compliance', ncism_ref:'Sec 42(b)(i)'},
    // Schedule XVII — Minimum constructed area (Reg 40, 41)
    {item_name:'Visha Chikitsa OPD area — min 20 sqm (60) / 25 (100) / 35 (150) / 25×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  manovaha_opd:[
    // Space & Area — same base as Kayachikitsa + privacy enhancements
    {item_name:'Consultation room with sound privacy (mental health confidentiality)', category:'space',    ncism_ref:'MHA 2017 / NCISM-MAN(a)'},
    {item_name:'Minimum 2 consultation cubicles (one per doctor on duty)',            category:'space',     ncism_ref:'Sch XVI - KAY(b)'},
    {item_name:'Dedicated counselling room (for Satvavajaya Chikitsa sessions)',     category:'space',     ncism_ref:'NCISM-MAN(b)'},
    {item_name:'Waiting area — calm environment, separated from general OPD noise',  category:'space',     ncism_ref:'NCISM-MAN(a)'},
    // Equipment — same as Kayachikitsa
    {item_name:'Examination table + BP apparatus, stethoscope, thermometer, SpO₂',  category:'equipment', ncism_ref:'Sch XIX - KAY'},
    {item_name:'Weighing scale + height measure',                                    category:'equipment', ncism_ref:'Sch XIX - KAY'},
    {item_name:'Naadi pareeksha bolster / cushion',                                  category:'equipment', ncism_ref:'Sch XIX - KAY'},
    {item_name:'Manasika Roga assessment tools / psychometric scales (adapted)',     category:'equipment', ncism_ref:'NCISM-MAN(c)'},
    {item_name:'Medhya Rasayana reference chart (Brahmi, Shankhapushpi, Mandukaparni, Yashtimadhu)', category:'equipment', ncism_ref:'NCISM-MAN(d)'},
    // Digital & HMIS
    {item_name:'HMIS terminal with NAMASTE-coded consultation notes',                 category:'digital',   ncism_ref:'Sch XVI - Sec 8'},
    {item_name:'NAMC + ICD-10 dual-coded diagnosis (F-chapter ICD codes for mental disorders)', category:'digital', ncism_ref:'Sch XVI - Sec 8'},
    {item_name:'Electronic prescription generation linked to pharmacy',              category:'digital',   ncism_ref:'Sch XVI - Sec 4'},
    {item_name:'Suicide / self-harm risk flag in patient record',                   category:'digital',   ncism_ref:'MHA 2017 / NCISM-MAN(e)'},
    // Compliance & Staffing
    {item_name:'Mental Healthcare Act 2017 compliance — informed consent per MHA rules', category:'compliance', ncism_ref:'MHA 2017 Sec 18-21'},
    {item_name:'Advance Directive documentation option for patients (MHA 2017)',     category:'compliance', ncism_ref:'MHA 2017 Sec 5'},
    {item_name:'Suicide / self-harm risk assessment protocol at every visit',        category:'compliance', ncism_ref:'NCISM-MAN(e)'},
    {item_name:'Satvavajaya Chikitsa (Ayurveda psychotherapy) sessions documented', category:'compliance', ncism_ref:'NCISM-MAN(b)'},
    {item_name:'Strict patient confidentiality — records not shared without consent',category:'compliance', ncism_ref:'MHA 2017 Sec 23'},
    {item_name:'Clinical Psychologist / Counsellor posted for counselling support',  category:'compliance', ncism_ref:'NCISM-MAN(f)'},
    {item_name:'Doctor duty register and case load tracking maintained',             category:'compliance', ncism_ref:'Sch XVI - KAY'},
    // Schedule XVII — Manovaha Srotas uses Kayachikitsa OPD area norms
    {item_name:'Manovaha Srotas OPD area (as per Kayachikitsa norms + privacy enhancements) — min 20 sqm (60) / 25 (100) / 35 (150) / 25×2 (200) [Sch XVII]', category:'space', ncism_ref:'Sch XVII'},
  ],
  specialty_clinic:[
    // Specialty clinics use parent department's space and equipment (NCISM: not counted in minimum area)
    // Infrastructure items here cover compliance and administrative requirements only
    {item_name:'Specialty OPD space carved out of parent department (NOT counted in min area requirement)', category:'space', ncism_ref:'NCISM Spec Clinic(e)'},
    {item_name:'Parent department HOD assigned as administrative head of this specialty OPD',               category:'space', ncism_ref:'NCISM Spec Clinic(d)'},
    // Equipment — inherited from parent dept; confirm these are shared/available
    {item_name:'Consultation room / cubicle (within parent department space)',        category:'equipment',  ncism_ref:'NCISM Spec Clinic(a)'},
    {item_name:'Specialty-specific diagnostic instruments (as per clinic type)',      category:'equipment',  ncism_ref:'NCISM Spec Clinic(a)'},
    // Digital & HMIS
    {item_name:'HMIS terminal — specialty OPD linked to parent department',           category:'digital',    ncism_ref:'NCISM Spec Clinic(b)'},
    {item_name:'Specialty-specific case proforma in HMIS (disease or procedure-based)',category:'digital',  ncism_ref:'NCISM Spec Clinic(b)'},
    {item_name:'Specialty OPD named after disease or therapeutic procedure in system', category:'digital',  ncism_ref:'NCISM Spec Clinic(c)'},
    // Compliance & Staffing
    {item_name:'Consultant has documented special training / expertise for this specialty', category:'compliance', ncism_ref:'NCISM Spec Clinic(a)'},
    {item_name:'Specialty OPD registered under one clinical department in HMIS',      category:'compliance', ncism_ref:'NCISM Spec Clinic(d)'},
    {item_name:'Consultant may also consult in parent departmental OPD (dual posting allowed)', category:'compliance', ncism_ref:'NCISM Spec Clinic(a)'},
    {item_name:'Faculty from basic science depts (Dravyaguna, RBK etc.) may run specialty OPD if trained', category:'compliance', ncism_ref:'NCISM Spec Clinic(a)'},
    {item_name:'Specialty clinic count not included in NCISM minimum OPD compliance',  category:'compliance', ncism_ref:'NCISM Spec Clinic(e)'},
  ],
  teleconsultation_opd:[
    // Space & Area
    {item_name:'Dedicated teleconsultation room/station per consultant (privacy, neutral background)', category:'space', ncism_ref:'NCISM Tele(a)'},
    {item_name:'Adequate lighting and soundproofing for video consultations',          category:'space',      ncism_ref:'NCISM Tele(a)'},
    // Equipment
    {item_name:'Computer / laptop with webcam (HD — minimum 720p)',                   category:'equipment',  ncism_ref:'NCISM Tele(b)'},
    {item_name:'Headset / microphone with noise cancellation',                        category:'equipment',  ncism_ref:'NCISM Tele(b)'},
    {item_name:'Stable high-speed internet connection (minimum 10 Mbps)',             category:'equipment',  ncism_ref:'NCISM Tele(b)'},
    {item_name:'Backup internet (mobile hotspot / secondary ISP)',                    category:'equipment',  ncism_ref:'NCISM Tele(b)'},
    {item_name:'UPS / power backup for uninterrupted teleconsultation sessions',      category:'equipment',  ncism_ref:'NCISM Tele(b)'},
    // Digital & HMIS
    {item_name:'Teleconsultation platform integrated with HMIS (visits, prescriptions)', category:'digital', ncism_ref:'NCISM Tele(c)'},
    {item_name:'Consultant availability and timings displayed on teleconsultation platform', category:'digital', ncism_ref:'NCISM Tele(d)'},
    {item_name:'Consultant availability and timings displayed on institutional website', category:'digital',  ncism_ref:'NCISM Tele(d)'},
    {item_name:'Digital prescription generation for teleconsultation visits',          category:'digital',   ncism_ref:'NCISM Tele(e)'},
    {item_name:'Patient consent for online consultation recorded in HMIS',             category:'digital',   ncism_ref:'NCISM Tele(f)'},
    {item_name:'Teleconsultation visits flagged separately in HMIS (not counted in physical OPD numbers)', category:'digital', ncism_ref:'NCISM Tele(g)'},
    // Compliance & Staffing
    {item_name:'OPD In-charge designated as administrative head of teleconsultation OPD', category:'compliance', ncism_ref:'NCISM Tele(h)'},
    {item_name:'Teleconsultation visits NOT counted in NCISM physical OPD attendance', category:'compliance', ncism_ref:'NCISM Tele(g)'},
    {item_name:'Telemedicine Practice Guidelines 2020 (MoHFW) compliance',            category:'compliance', ncism_ref:'GoI Tele Guidelines 2020'},
    {item_name:'Patient identity verification before each teleconsultation',           category:'compliance', ncism_ref:'GoI Tele Guidelines 2020'},
    {item_name:'Consultation records maintained for minimum 3 years',                  category:'compliance', ncism_ref:'GoI Tele Guidelines 2020'},
  ],
  pharmacy_dispensary:[
    // Space & Area
    {item_name:'Dispensing counter with adequate workspace (separate from storage)',  category:'space',      ncism_ref:'NCISM Sec - Sch XVII(1)'},
    {item_name:'Medicine storage racks — labelled by category (classical/patent/Rasa/liquids)', category:'space', ncism_ref:'NCISM Sec - Sch XVII(2)'},
    {item_name:'Cold storage / refrigerator (temperature-sensitive medicines)',       category:'space',      ncism_ref:'NCISM Sec - Sch XVII(3)'},
    {item_name:'Quarantine / expiry area (segregated from active stock)',             category:'space',      ncism_ref:'NCISM Sec - Sch XVII(4)'},
    {item_name:'Practical area with adequate seating for in-charge, interns, RBK students', category:'space', ncism_ref:'NCISM Sec 6(6)'},
    {item_name:'Drug store in-charge desk / office area',                            category:'space',      ncism_ref:'NCISM Sec 6(1)'},
    // Equipment
    {item_name:'Electronic weighing balance (for powder dispensing)',                 category:'equipment',  ncism_ref:'Sch XX - PHR'},
    {item_name:'Mortar and pestle set (for powder mixing)',                           category:'equipment',  ncism_ref:'Sch XX - PHR'},
    {item_name:'Measuring cylinders and beakers (for liquid preparations)',           category:'equipment',  ncism_ref:'Sch XX - PHR'},
    {item_name:'Airtight containers for Churna / powder storage',                    category:'equipment',  ncism_ref:'Sch XX - PHR'},
    {item_name:'Dispensing trays and spatulas',                                      category:'equipment',  ncism_ref:'Sch XX - PHR'},
    {item_name:'Label printer / stamping equipment',                                 category:'equipment',  ncism_ref:'Sch XX - PHR'},
    {item_name:'Refrigerator with temperature log',                                  category:'equipment',  ncism_ref:'Sch XX - PHR'},
    // Digital & HMIS
    {item_name:'Computerised dispensary system integrated with HMIS (NCISM mandatory)', category:'digital', ncism_ref:'NCISM Sec 6(1)'},
    {item_name:'Hospital Formulary module — approved medicine list in HMIS',         category:'digital',    ncism_ref:'NCISM Sec 6(2)'},
    {item_name:'GMP supplier certification tracking in purchase / procurement module',category:'digital',   ncism_ref:'NCISM Sec 6(3)'},
    {item_name:'Expiry medicine removal / disposal register (digital)',               category:'digital',   ncism_ref:'NCISM Sec 6(5)'},
    {item_name:'Drug Procurement Committee meeting records in HMIS',                 category:'digital',    ncism_ref:'NCISM Sec 6(2)'},
    // Compliance & Staffing
    {item_name:'BAMS / B.Pharm(Ay) / M.Pharm(Ay) qualified in-charge posted',       category:'compliance', ncism_ref:'NCISM Sec 6(1)'},
    {item_name:'Hospital Formulary approved by Drug Procurement Committee',          category:'compliance', ncism_ref:'NCISM Sec 6(2)'},
    {item_name:'Drug Procurement Committee (all clinical HODs) meets ≥ once per quarter', category:'compliance', ncism_ref:'NCISM Sec 6(2)'},
    {item_name:'Medicines procured from GMP-certified pharmacies only',              category:'compliance', ncism_ref:'NCISM Sec 6(3)'},
    {item_name:'Student-prepared / demonstration medicines NOT dispensed to patients',category:'compliance', ncism_ref:'NCISM Sec 6(3)'},
    {item_name:'Only qualified pharmacist dispenses — not students or helpers',      category:'compliance', ncism_ref:'NCISM Sec 6(4)'},
    {item_name:'Expiry medicine removal record maintained — quantity, batch, disposal method', category:'compliance', ncism_ref:'NCISM Sec 6(5)'},
  ],
  diagnostic_zone:[
    // Space & Area (NCISM Sec 43(5))
    {item_name:'Patient waiting area with adequate seating',                          category:'space',      ncism_ref:'NCISM Sec 43(5)'},
    {item_name:'Sample collection and processing area',                               category:'space',      ncism_ref:'NCISM Sec 43(5)'},
    {item_name:'Report issue and payment counter',                                    category:'space',      ncism_ref:'NCISM Sec 43(5)'},
    {item_name:'Diagnostic zone in-charge office',                                    category:'space',      ncism_ref:'NCISM Sec 43(5)'},
    {item_name:'Store room for reagents, consumables, equipment',                     category:'space',      ncism_ref:'NCISM Sec 43(5)'},
    {item_name:'Separate male and female toilets for patients',                       category:'space',      ncism_ref:'NCISM Sec 43(5)'},
    {item_name:'Dressing/changing room for radiology (imaging section)',              category:'space',      ncism_ref:'NCISM Sec 43(9)'},
    {item_name:'Radiology staff seating area (imaging section)',                      category:'space',      ncism_ref:'NCISM Sec 43(9)'},
    // Clinical Laboratory (Sec 43(7))
    {item_name:'Pathology section with dedicated bench and equipment',                category:'equipment',  ncism_ref:'NCISM Sec 43(7)'},
    {item_name:'Haematology section (CBC, ESR, peripheral smear)',                   category:'equipment',  ncism_ref:'NCISM Sec 43(7)'},
    {item_name:'Biochemistry section (LFT, KFT, lipid, glucose, thyroid)',           category:'equipment',  ncism_ref:'NCISM Sec 43(7)'},
    {item_name:'Immunology section (RA factor, CRP, Widal, Dengue NS1)',             category:'equipment',  ncism_ref:'NCISM Sec 43(7)'},
    {item_name:'Microbiology section (urine culture, gram stain)',                   category:'equipment',  ncism_ref:'NCISM Sec 43(7)'},
    {item_name:'Centrifuge, microscope, autoclave (lab basics)',                      category:'equipment',  ncism_ref:'Sch XX-XXI'},
    {item_name:'Refrigerator for reagent and sample storage',                        category:'equipment',  ncism_ref:'Sch XX-XXI'},
    // Imaging Section (Sec 43(8))
    {item_name:'X-ray machine (preferably Digital Radiography — no dark room needed)',category:'equipment', ncism_ref:'NCISM Sec 43(8)'},
    {item_name:'Ultrasonography machine with Doppler',                               category:'equipment',  ncism_ref:'NCISM Sec 43(8)'},
    // Other Diagnostics (Sec 43(11))
    {item_name:'ECG machine (12-lead)',                                               category:'equipment',  ncism_ref:'NCISM Sec 43(11)'},
    {item_name:'Pulse oximeter, glucometer, spirometer (point-of-care)',             category:'equipment',  ncism_ref:'Sch XX-XXI'},
    // Digital & HMIS
    {item_name:'HMIS terminal for investigation ordering and result entry',           category:'digital',    ncism_ref:'NCISM Sec 43(2)'},
    {item_name:'Digital report generation with PG Roganidana authorised signatory',  category:'digital',    ncism_ref:'NCISM Sec 43(4)'},
    {item_name:'Investigation results linked back to ordering doctor in HMIS',       category:'digital',    ncism_ref:'NCISM Sec 43(2)'},
    // Compliance & Staffing
    {item_name:'HOD Roganidana or authorised faculty = administrative head',          category:'compliance', ncism_ref:'NCISM Sec 43(3)'},
    {item_name:'PG Roganidana posted as authorised signatory for all test reports',  category:'compliance', ncism_ref:'NCISM Sec 43(4)'},
    {item_name:'Part-time Pathologist / Radiologist / Sonologist / Microbiologist appointed as required', category:'compliance', ncism_ref:'NCISM Sec 43(4)'},
    {item_name:'Radiology section compliant with AERB (Atomic Energy Regulatory Board) standards', category:'compliance', ncism_ref:'NCISM Sec 43(8)'},
    {item_name:'PCPNDT Act 1994 mandatory notice displayed in imaging section',      category:'compliance', ncism_ref:'NCISM Sec 43(10)'},
    {item_name:'Biomedical waste management system per Government standards',        category:'compliance', ncism_ref:'NCISM Sec 43(6)'},
    {item_name:'Lab reports with Ayurvedic interpretation added by PG Roganidana',  category:'compliance', ncism_ref:'NCISM Sec 43(4)'},
    // Schedule XXI — Minimum constructed area for Diagnostic zone (Reg 43)
    {item_name:'Diagnostic zone TOTAL (clinical lab + imaging + other diagnostics + waiting + in-charge office + report counter) — min 150 sqm (60) / 175 (100) / 200 (150) / 225 (200) [Sch XXI]', category:'space', ncism_ref:'Sch XXI'},
  ],

  // ── IPD WARD ──────────────────────────────────────────────────────────────
  ipd_ward:[
    // Space & Area
    {item_name:'General ward with min 2.75m centre-to-centre bed spacing',           category:'space',      ncism_ref:'Sch XVI - Sec 7(a)'},
    {item_name:'Minimum 7.5 sq m floor area per bed (general ward)',                 category:'space',      ncism_ref:'Sch XVI - Sec 7(a)'},
    {item_name:'Private room minimum 10 sq m floor area',                            category:'space',      ncism_ref:'Sch XVI - Sec 7(b)'},
    {item_name:'Nursing station with clear sightlines to all beds',                  category:'space',      ncism_ref:'Sch XVI - Sec 7(c)'},
    {item_name:'Side room / isolation room (minimum 1 per 10 beds)',                 category:'space',      ncism_ref:'Sch XVI - Sec 7(d)'},
    {item_name:'Separate male and female ward sections',                             category:'space',      ncism_ref:'Sch XVI - Sec 7(e)'},
    {item_name:'Clean utility room for sterile supplies storage',                    category:'space',      ncism_ref:'Sch XVI - Sec 7(f)'},
    {item_name:'Soiled utility room for dirty linen and waste',                      category:'space',      ncism_ref:'Sch XVI - Sec 7(f)'},
    {item_name:'Linen room / linen storage area',                                    category:'space',      ncism_ref:'Sch XVI - Sec 7(g)'},
    {item_name:'Toilet and bathroom (1 per 6 patients), separate male/female',       category:'space',      ncism_ref:'Sch XVI - Sec 7(h)'},
    {item_name:'Panchakarma treatment room within or adjacent to ward',              category:'space',      ncism_ref:'Sch XVI - Sec 7(i)'},
    {item_name:'Diet / fluid kitchen adjacent to ward',                              category:'space',      ncism_ref:'Sch XVI - Sec 7(j)'},
    {item_name:'Visitor waiting area outside ward',                                  category:'space',      ncism_ref:'Sch XVI - Sec 7(k)'},
    {item_name:'Duty doctor residential room (24×7)',                                category:'space',      ncism_ref:'Sch XVI - Sec 7(l)'},
    // Equipment
    {item_name:'Medical gas supply: O₂ and suction points at each bedside',          category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Nurse call / intercom system at each bed',                           category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Bedside locker and overbed table per bed',                           category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'IV stand per bed',                                                   category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Emergency drug trolley / crash cart in ward',                        category:'equipment',  ncism_ref:'Sch XIX'},
    {item_name:'BP apparatus, thermometer, stethoscope set at nursing station',      category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Biomedical waste bins (colour-coded) in ward',                       category:'equipment',  ncism_ref:'Sch XXII'},
    // Digital & HMIS
    {item_name:'HMIS terminal at nursing station for bed status management',         category:'digital',    ncism_ref:'Sch XVI - Sec 9'},
    {item_name:'Daily progress notes entered in HMIS per patient per shift',         category:'digital',    ncism_ref:'Sch XVI - Sec 9'},
    {item_name:'Nursing notes documented digitally per shift',                       category:'digital',    ncism_ref:'Sch XVI - Sec 9'},
    {item_name:'Discharge summary generated via HMIS',                              category:'digital',    ncism_ref:'Sch XVI - Sec 9'},
    // Compliance & Staffing
    {item_name:'Ward in-charge (Ward Sister / Senior Staff Nurse) posted',           category:'compliance', ncism_ref:'Sch XVI - Sec 11'},
    {item_name:'Staff nurse to bed ratio minimum 1:6 maintained',                    category:'compliance', ncism_ref:'Sch XVI - Sec 11'},
    {item_name:'Patient diet chart maintained and reviewed daily',                   category:'compliance', ncism_ref:'Sch XVI - Sec 40'},
    {item_name:'PK therapy schedule documented for each IPD patient',                category:'compliance', ncism_ref:'NCISM Sec 35'},
    {item_name:'IPD case sheet with daily Ayurvedic Ashtasthana assessment',         category:'compliance', ncism_ref:'NCISM Sec 35'},
    // New from NCISM IPD Zone Sec 7(1)–(12)
    // Space — Gender demarcation & sanitation
    {item_name:'Clear demarcation between male and female bed areas in general ward', category:'space',      ncism_ref:'NCISM Sec 7(1)'},
    {item_name:'Separate toilet block for male patients',                            category:'space',      ncism_ref:'NCISM Sec 7(1)'},
    {item_name:'Separate toilet block for female patients',                          category:'space',      ncism_ref:'NCISM Sec 7(1)'},
    {item_name:'Separate toilet block for male attendants',                          category:'space',      ncism_ref:'NCISM Sec 7(1)'},
    {item_name:'Separate toilet block for female attendants',                        category:'space',      ncism_ref:'NCISM Sec 7(1)'},
    {item_name:'Designated visitor area with suitable furniture',                    category:'space',      ncism_ref:'NCISM Sec 7(1)'},
    {item_name:'Laundry / cloth washing and drying facility for in-patients',        category:'space',      ncism_ref:'NCISM Sec 7(6)'},
    {item_name:'Procedural room attached to each ward',                              category:'space',      ncism_ref:'NCISM Sec 7(7)'},
    {item_name:'Preparation room attached to each ward',                             category:'space',      ncism_ref:'NCISM Sec 7(7)'},
    {item_name:'Night duty accommodation for nursing staff within/adjacent to ward', category:'space',      ncism_ref:'NCISM Sec 7(4)'},
    {item_name:'Night duty accommodation for interns within/adjacent to ward',       category:'space',      ncism_ref:'NCISM Sec 7(4)'},
    {item_name:'Night duty doctor room within/adjacent to ward',                     category:'space',      ncism_ref:'NCISM Sec 7(4)'},
    // Equipment — Water, nursing station, call bell
    {item_name:'Hot and cold water supply at drinking points in all wards',          category:'equipment',  ncism_ref:'NCISM Sec 7(1)'},
    {item_name:'Hot and cold water supply in all patient and attendant toilets',     category:'equipment',  ncism_ref:'NCISM Sec 7(1)'},
    {item_name:'Nursing station / counter for every 30 beds',                        category:'equipment',  ncism_ref:'NCISM Sec 7(4)'},
    {item_name:'Medicine storage cabinet at nursing station',                        category:'equipment',  ncism_ref:'NCISM Sec 7(4)'},
    {item_name:'Seating arrangement for interns at nursing station',                 category:'equipment',  ncism_ref:'NCISM Sec 7(4)'},
    {item_name:'Designated trolley parking area in ward',                            category:'equipment',  ncism_ref:'NCISM Sec 7(4)'},
    {item_name:'Emergency nurse call bell in general ward at appropriate places',    category:'equipment',  ncism_ref:'NCISM Sec 7(5)'},
    {item_name:'Emergency nurse call bell at every bed in special/deluxe wards',     category:'equipment',  ncism_ref:'NCISM Sec 7(5)'},
    // Compliance — Grouping and demarcation
    {item_name:'Medical IPD section grouped: Kayachikitsa + PK + Kaumarabhritya + Vishachikitsa', category:'compliance', ncism_ref:'NCISM Sec 7(11)'},
    {item_name:'Surgical IPD section grouped: Shalya + Shalakya + Prasuti & Streeroga',           category:'compliance', ncism_ref:'NCISM Sec 7(12)'},
    {item_name:'Clear demarcation between septic and aseptic beds in Shalya ward',   category:'compliance', ncism_ref:'NCISM Sec 7(12)'},
    {item_name:'Clear demarcation between obstetric and gynaecology beds in Prasuti ward', category:'compliance', ncism_ref:'NCISM Sec 7(12)'},
    // Table-8 — Department-wise minimum in-patient beds (Sec 41)
    // Medical in-patients section (60% of total beds)
    {item_name:'IPD beds: Kayachikitsa Ward (incl. Atyayikachikitsa) — 20% = min 12 beds (60) / 20 (100) / 30 (150) / 40 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    {item_name:'IPD beds: Panchakarma Ward — 25% = min 15 beds (60) / 25 (100) / 37 (150) / 50 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    {item_name:'IPD beds: Kaumarabhritya Ward — 10% = min 6 beds (60) / 10 (100) / 15 (150) / 20 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    {item_name:'IPD beds: Visha Chikitsa Ward — 5% = min 3 beds (60) / 5 (100) / 8 (150) / 10 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    {item_name:'Medical section sub-total — 60% = min 36 beds (60) / 60 (100) / 90 (150) / 120 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    // Surgical in-patients section (40% of total beds)
    {item_name:'IPD beds: Shalya Ward — 20% = min 12 beds (60) / 20 (100) / 30 (150) / 40 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    {item_name:'IPD beds: Shalakya Ward — 10% = min 6 beds (60) / 10 (100) / 15 (150) / 20 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    {item_name:'IPD beds: Prasuti and Streeroga Ward — 10% = min 6 beds (60) / 10 (100) / 15 (150) / 20 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    {item_name:'Surgical section sub-total — 40% = min 24 beds (60) / 40 (100) / 60 (150) / 80 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    {item_name:'Grand total IPD beds — 100% = min 60 beds (60) / 100 (100) / 150 (150) / 200 (200) [Table-8]', category:'compliance', ncism_ref:'Table-8'},
    // Table-9 — Bed occupancy requirements (Sec 41(6))
    {item_name:'Minimum beds required (1:1 student-to-bed ratio) — 60 beds (60-intake) / 100 (100) / 150 (150) / 200 (200) [Table-9]', category:'compliance', ncism_ref:'Table-9'},
    {item_name:'Minimum avg patients/day at 60% occupancy — 36 (60-intake) / 60 (100) / 90 (150) / 120 (200) [Table-9]', category:'compliance', ncism_ref:'Table-9'},
    {item_name:'Bed occupancy maintained at min 60% average per day over calendar year', category:'compliance', ncism_ref:'NCISM Table-9'},
    {item_name:'Student:bed ratio maintained at 1:1 (beds = UG intake)',             category:'compliance', ncism_ref:'NCISM Table-9'},
    {item_name:'Bed occupancy formula: (Bed days occupied ÷ (Beds × Days)) × 100 — must reach 60% [Table-9]', category:'compliance', ncism_ref:'Table-9'},
    {item_name:'Patient admitted before midnight = 1 bed day; admitted and discharged same day = 0.5 bed day [Table-9 Note]', category:'compliance', ncism_ref:'Table-9'},
    // Section 41 additional requirements
    {item_name:'Each ward: nursing counter/station per 30 beds + medicine storage + intern seating + trolley area + BMW + clean and dirty utility [Sec 41(4)]', category:'compliance', ncism_ref:'Sec 41(4)'},
    {item_name:'Each ward: night duty accommodation for nurses, interns, and night duty doctor/consultant [Sec 41(4)]', category:'compliance', ncism_ref:'Sec 41(4)'},
    {item_name:'Each ward: attached procedural room and preparation room [Sec 41(5)]', category:'compliance', ncism_ref:'Sec 41(5)'},
    {item_name:'Clinical classroom attached to each ward (NCISM Sec 46)',             category:'compliance', ncism_ref:'NCISM Sec 46(1)'},
    // Section 43 — Clinical Classroom specific requirements
    {item_name:'All clinical classrooms equipped with ICT (Information Communications Technology) [Sec 43(2)]', category:'equipment', ncism_ref:'Sec 43(2)'},
    {item_name:'At least ONE clinical classroom equipped with interactive CCTV connected to Operation Theatre for live surgical demonstration [Sec 43(3)]', category:'equipment', ncism_ref:'Sec 43(3)'},
    {item_name:'Clinical classroom capacity: accommodate clinical batch size OR minimum 30 students [Sec 43(4)]', category:'space', ncism_ref:'Sec 43(4)'},
    {item_name:'Each clinical classroom: examination table, X-ray view box, stethoscope, non-mercurial sphygmomanometer, non-contact thermometer, torch light, tongue depressor, measuring tape, skin marking pencil, knee hammer [Sec 43(5)]', category:'equipment', ncism_ref:'Sec 43(5)'},
    // Schedule XXIII — Minimum equipment per nursing station (Reg 45)
    {item_name:'Non-mercurial sphygmomanometer — min 2 per nursing station [Sch XXIII #1]', category:'equipment', ncism_ref:'Sch XXIII #1'},
    {item_name:'Clinical thermometer (non-contact) — min 2 per nursing station [Sch XXIII #2]', category:'equipment', ncism_ref:'Sch XXIII #2'},
    {item_name:'Vital monitor — min 1 per nursing station [Sch XXIII #3]',            category:'equipment',  ncism_ref:'Sch XXIII #3'},
    {item_name:'Stethoscope — min 2 per nursing station [Sch XXIII #4]',              category:'equipment',  ncism_ref:'Sch XXIII #4'},
    {item_name:'Basic examination tools (measuring tape, tongue depressor, knee hammer, torch, kidney tray) — as required [Sch XXIII #5]', category:'equipment', ncism_ref:'Sch XXIII #5'},
    {item_name:'Nadi reading equipment — min 2 per nursing station [Sch XXIII #6 — Ayurveda IPD]', category:'equipment', ncism_ref:'Sch XXIII #6'},
    {item_name:'Weighing scale — min 1 per nursing station [Sch XXIII #7]',           category:'equipment',  ncism_ref:'Sch XXIII #7'},
    {item_name:'Trolley — min 1 per nursing station [Sch XXIII #8]',                  category:'equipment',  ncism_ref:'Sch XXIII #8'},
    // Schedule XXIII — Medical procedural room (attached to medical IPD section)
    {item_name:'Medical procedural room: Droni (Ayurvedic treatment trough) — min 1 [Sch XXIII #9 — Ayurveda IPD]', category:'equipment', ncism_ref:'Sch XXIII #9'},
    {item_name:'Medical procedural room: Foot step stand — min 2 [Sch XXIII #10]',    category:'equipment',  ncism_ref:'Sch XXIII #10'},
    {item_name:'Medical procedural room: Heating source — min 2 [Sch XXIII #11]',     category:'equipment',  ncism_ref:'Sch XXIII #11'},
    {item_name:'Medical procedural room: Non-mercurial BP — min 2, thermometer — min 2 [Sch XXIII #12–13]', category:'equipment', ncism_ref:'Sch XXIII #12'},
    {item_name:'Medical procedural room: Consumables (vessels, trays) for ward procedures — as required [Sch XXIII #14]', category:'equipment', ncism_ref:'Sch XXIII #14'},
    // Schedule XXIII — Surgical procedural room (attached to surgical IPD section)
    {item_name:'Surgical procedural room: Examination table — min 1 [Sch XXIII #15]', category:'equipment',  ncism_ref:'Sch XXIII #15'},
    {item_name:'Surgical procedural room: Sterilizer — min 1 [Sch XXIII #16]',        category:'equipment',  ncism_ref:'Sch XXIII #16'},
    {item_name:'Surgical procedural room: Basic instrument set (toothed forceps, artery forceps, scissors, BP handle, blade, proctoscope, catheter, syringes) — 1 set [Sch XXIII #17]', category:'equipment', ncism_ref:'Sch XXIII #17'},
    {item_name:'Surgical procedural room: Non-mercurial BP — min 2, thermometer — min 2 [Sch XXIII #18–19]', category:'equipment', ncism_ref:'Sch XXIII #18'},
    {item_name:'Surgical procedural room: Consumables and medicines for ward surgical procedures — as required [Sch XXIII #20]', category:'equipment', ncism_ref:'Sch XXIII #20'},
  ],

  // ── CLINICAL CLASSROOM (NCISM Sec 46) ────────────────────────────────────
  clinical_classroom:[
    // Space & Area
    {item_name:'Minimum 1 clinical classroom attached to / adjacent to each IPD ward', category:'space',      ncism_ref:'NCISM Sec 46(1)'},
    {item_name:'Minimum floor area 40 sq m per classroom',                            category:'space',      ncism_ref:'NCISM Sec 46(2)'},
    {item_name:'Adequate natural light and cross-ventilation',                        category:'space',      ncism_ref:'NCISM Sec 46(2)'},
    {item_name:'Seating capacity adequate for one student batch (min 30 seats)',      category:'space',      ncism_ref:'NCISM Sec 46(2)'},
    {item_name:'Demonstration area with access to ward beds for bedside teaching',    category:'space',      ncism_ref:'NCISM Sec 46(3)'},
    {item_name:'Storage space for teaching aids and models',                          category:'space',      ncism_ref:'NCISM Sec 46(2)'},
    // Equipment & Teaching Aids
    {item_name:'Whiteboard or chalkboard of adequate size',                           category:'equipment',  ncism_ref:'NCISM Sec 46(4)'},
    {item_name:'Projector / LCD screen for case presentation',                        category:'equipment',  ncism_ref:'NCISM Sec 46(4)'},
    {item_name:'Demonstration examination bed',                                       category:'equipment',  ncism_ref:'NCISM Sec 46(4)'},
    {item_name:'Anatomical / clinical teaching models and charts relevant to dept',   category:'equipment',  ncism_ref:'NCISM Sec 46(4)'},
    {item_name:'Audio-visual teaching equipment (speaker, microphone if large batch)',category:'equipment',  ncism_ref:'NCISM Sec 46(4)'},
    {item_name:'Ayurvedic Nadi Pariksha model / Ashtasthana Pariksha demo kit',      category:'equipment',  ncism_ref:'NCISM Sec 46(4)'},
    // Digital & HMIS
    {item_name:'HMIS terminal / laptop for case record display during rounds',        category:'digital',    ncism_ref:'NCISM Sec 46(5)'},
    {item_name:'Access to digital library / e-resources during teaching sessions',   category:'digital',    ncism_ref:'NCISM Sec 46(5)'},
    {item_name:'Teaching session records documented in HMIS or register',            category:'digital',    ncism_ref:'NCISM Sec 46(5)'},
    // Compliance & Staffing
    {item_name:'Minimum 1 bedside teaching session per ward per week conducted',      category:'compliance', ncism_ref:'NCISM Sec 46(6)'},
    {item_name:'Faculty:student ratio maintained for bedside teaching (1:10 max)',    category:'compliance', ncism_ref:'NCISM Sec 46(6)'},
    {item_name:'Case presentation schedule documented and reviewed by HOD',           category:'compliance', ncism_ref:'NCISM Sec 46(7)'},
    {item_name:'Clinical case records available for student reference (anonymised)',  category:'compliance', ncism_ref:'NCISM Sec 46(7)'},
    {item_name:'Student attendance for clinical rounds maintained',                   category:'compliance', ncism_ref:'NCISM Sec 46(8)'},
    {item_name:'Department-wise teaching case log maintained',                        category:'compliance', ncism_ref:'NCISM Sec 46(8)'},
    // Schedule XXII — Minimum constructed area for IPD wards (Reg 44, 45)
    // Medical IPD section
    {item_name:'Medical IPD: Bed area (6 sqm/bed) — min 220 sqm (60) / 360 (100) / 540 (150) / 720 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Emergency ward and ICU (02–06 beds) — min 50–200 sqm [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Nursing counter and store (1 per 30 beds) — min 20 sqm (60) / 40 (100) / 60 (150) / 80 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Seating for interns — min 10 sqm (60) / 15 (100) / 20 (150) / 30 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Room for night duty nurse (1 per 30 beds) — min 20 sqm (60) / 40 (100) / 60 (150) / 80 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Night duty intern rooms (M+F separately) — min 50 sqm (60) / 50 (100) / 60 (150) / 70 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Room for night duty doctor — min 25 sqm (all intakes) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Ward procedural room — min 20 sqm (60–100) / 30 (150) / 45 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Clinical classrooms — min 45 sqm (60) / 90 (100) / 120 (150) / 150 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Circulation and corridors — min 20 sqm (60) / 30 (100) / 40 (150) / 50 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD: Toilets + water facility + trolley area + BMW + housekeeping — min 300 sqm (60) / 400 (100) / 500 (150) / 650 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    {item_name:'Medical IPD TOTAL — min 780 sqm (60) / 1170 (100) / 1605 (150) / 2100 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Medical'},
    // Surgical IPD section
    {item_name:'Surgical IPD: Bed area (6 sqm/bed) — min 145 sqm (60) / 240 (100) / 360 (150) / 480 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Nursing counter and store (1 per 20 beds) — min 20 sqm (60) / 40 (100) / 60 (150) / 80 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Seating for interns — min 10 sqm (60) / 15 (100) / 20 (150) / 30 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Room for night duty nurse (1 per 20 beds) — min 20 sqm (60) / 40 (100) / 60 (150) / 80 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Night duty intern rooms (M+F separately) — min 25 sqm (60) / 50 (100) / 60 (150) / 70 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Room for night duty doctor — min 25 sqm (all intakes) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Ward procedural room — min 20 sqm (60–100) / 30 (150, 1 or 2 rooms) / 45 (200, 2 or 3 rooms) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Clinical classrooms — min 45 sqm (60) / 90 (100) / 120 (150) / 150 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Circulation area and corridors — min 20 sqm (60) / 30 (100) / 40 (150) / 50 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD: Toilets + water facility + trolley area + BMW + housekeeping — min 300 sqm (60) / 400 (100) / 500 (150) / 650 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'Surgical IPD TOTAL — min 630 sqm (60) / 950 (100) / 1275 (150) / 1660 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - Surgical'},
    {item_name:'IPD zone TOTAL (Medical + Surgical combined) — min 1410 sqm (60) / 2120 (100) / 2880 (150) / 3760 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - IPD Total'},
  ],

  // ── NURSING ZONE ──────────────────────────────────────────────────────────
  nursing_zone:[
    // Space
    {item_name:'Central nursing station with visibility across wards',               category:'space',      ncism_ref:'Sch XVI - Sec 11'},
    {item_name:'Nursing superintendent office',                                      category:'space',      ncism_ref:'NCISM Sec 23'},
    {item_name:'Deputy nursing superintendent room',                                 category:'space',      ncism_ref:'NCISM Sec 23'},
    {item_name:'Nursing procedures / skills demonstration room',                     category:'space',      ncism_ref:'NCISM Sec 23'},
    {item_name:'Staff nurse duty room',                                              category:'space',      ncism_ref:'Sch XVI - Sec 11'},
    {item_name:'Nursing record room / documentation area',                           category:'space',      ncism_ref:'Sch XVI - Sec 11'},
    // Equipment
    {item_name:'Procedure trolleys in each ward',                                    category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Dressing sets, injection trays, catheterization kits',               category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Nebuliser and portable suction machine',                             category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Glucometer, pulse oximeter, BP apparatus set',                       category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Biomedical waste disposal system',                                   category:'equipment',  ncism_ref:'Sch XXII'},
    // Digital & HMIS
    {item_name:'Nursing records accessible on HMIS',                                 category:'digital',    ncism_ref:'Sch XVI - Sec 9'},
    {item_name:'Medication administration record (MAR) in HMIS',                     category:'digital',    ncism_ref:'Sch XVI - Sec 9'},
    {item_name:'Shift handover notes documented digitally',                          category:'digital',    ncism_ref:'NCISM Sec 35'},
    // Compliance & Staffing
    {item_name:'Nursing superintendent holding M.Sc. Nursing or equivalent',         category:'compliance', ncism_ref:'NCISM Sec 23'},
    {item_name:'Minimum staff nurse to bed ratio 1:6 (general ward)',                category:'compliance', ncism_ref:'NCISM Sec 23'},
    {item_name:'24×7 nursing coverage across all wards',                             category:'compliance', ncism_ref:'NCISM Sec 23'},
    {item_name:'Nursing duty roster maintained and displayed',                       category:'compliance', ncism_ref:'NCISM Sec 23'},
    {item_name:'Nursing training and CME records maintained annually',               category:'compliance', ncism_ref:'NCISM Sec 23'},
  ],

  // ── OPERATION THEATRE ─────────────────────────────────────────────────────
  operation_theatre:[
    // Space & Zone
    {item_name:'Clean (aseptic) OT zone with restricted entry',                      category:'space',      ncism_ref:'Sch XVI - Sec 42(a)'},
    {item_name:'Scrub station at OT entry',                                          category:'space',      ncism_ref:'Sch XVI - Sec 42(a)'},
    {item_name:'Pre-operative preparation room',                                     category:'space',      ncism_ref:'Sch XVI - Sec 42(b)'},
    {item_name:'Post-operative recovery room',                                       category:'space',      ncism_ref:'Sch XVI - Sec 42(c)'},
    {item_name:'Anaesthesia induction area',                                         category:'space',      ncism_ref:'Sch XVI - Sec 42(d)'},
    {item_name:'Instrument sterilization area / CSSD connection',                    category:'space',      ncism_ref:'Sch XVI - Sec 42(e)'},
    {item_name:'Changing rooms (separate male and female)',                           category:'space',      ncism_ref:'Sch XVI - Sec 42(f)'},
    {item_name:'OT stores / drug cupboard',                                          category:'space',      ncism_ref:'Sch XVI - Sec 42(g)'},
    {item_name:'OT in-charge surgeon room',                                          category:'space',      ncism_ref:'Sch XVI - Sec 42(h)'},
    {item_name:'Dirty utility / soiled instrument room',                             category:'space',      ncism_ref:'Sch XVI - Sec 42(i)'},
    // Equipment
    {item_name:'Shadowless OT light',                                                category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'OT table (hydraulic / motorised)',                                   category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Anaesthesia machine with ventilator',                                category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Pulse oximeter, ECG, NIBP monitor',                                 category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Suction apparatus',                                                  category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Electrosurgical unit (diathermy)',                                   category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Instrument trolleys and surgical trays',                             category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Emergency crash cart in OT',                                         category:'equipment',  ncism_ref:'Sch XIX'},
    {item_name:'Autoclave / steriliser',                                             category:'equipment',  ncism_ref:'Sch XX'},
    // Digital & HMIS
    {item_name:'OT booking and scheduling in HMIS',                                  category:'digital',    ncism_ref:'Sch XVI - Sec 9'},
    {item_name:'WHO/NCISM surgical safety checklist documented in HMIS',             category:'digital',    ncism_ref:'NCISM Sec 40'},
    {item_name:'Pre-operative and post-operative notes in HMIS',                     category:'digital',    ncism_ref:'NCISM Sec 35'},
    {item_name:'OT register: patient, surgeon, procedure, outcome',                  category:'digital',    ncism_ref:'NCISM Sec 40'},
    // Compliance & Staffing
    {item_name:'Qualified Shalya Tantra faculty as OT in-charge',                    category:'compliance', ncism_ref:'NCISM Sec 40'},
    {item_name:'Anaesthesiologist or trained Shalya PG on duty for all procedures',  category:'compliance', ncism_ref:'NCISM Sec 40'},
    {item_name:'Minimum 2 surgical nurses trained in OT technique',                  category:'compliance', ncism_ref:'NCISM Sec 23'},
    {item_name:'Laminar airflow / HEPA filter maintaining OT class standard',        category:'compliance', ncism_ref:'Sch XVI - Sec 42'},
    {item_name:'CSSD sterilisation protocol followed',                               category:'compliance', ncism_ref:'NCISM Sec 40'},
    {item_name:'Informed surgical consent documented before each procedure',         category:'compliance', ncism_ref:'NABH/NCISM'},
    {item_name:'COGI (Quality Control of India) certified instruments preferred for all OT equipment procurement (§47(m))', category:'compliance', ncism_ref:'§47(m)'},
    // Schedule XXIV — Minimum constructed area
    {item_name:'Minor OT area — min 50 sqm (60-intake) / 100 (100) / 150 (150–200) [Sch XXIV #8]', category:'space', ncism_ref:'Sch XXIV #8'},
    {item_name:'Major General OT area — min 150 sqm (60-intake) / 200 (100) / 400 sqm×2 (150–200) [Sch XXIV #9]', category:'space', ncism_ref:'Sch XXIV #9'},
    // §47(b) Operation Theatre Section — specific requirements
    {item_name:'Minor OT for ano-rectal and other minor procedures',                  category:'space',      ncism_ref:'§47(b)(i)'},
    {item_name:'Major General OT for all major surgeries',                            category:'space',      ncism_ref:'§47(b)(i)'},
    {item_name:'OT usage mechanism for all user depts (Shalya + Shalakya + Prasuti–Streeroga)', category:'compliance', ncism_ref:'§47(b)(ii)(iii)'},
    {item_name:'Waiting room for OT patients',                                        category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Pre-anaesthetic / preparation room',                                  category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Post-operative recovery room',                                        category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Soiled linen room',                                                   category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Nurses room (OT)',                                                    category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Surgeon\'s room — separate for male and female',                     category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Anaesthetist\'s room — separate for male and female',               category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Assistant\'s room',                                                   category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Store room (OT)',                                                     category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Washing room for surgeons and assistants',                            category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Students\' washing and dressing up room',                             category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Scrub room',                                                          category:'space',      ncism_ref:'§47(b)(vi)'},
    {item_name:'Uttarabasti performed ONLY in OT under aseptic conditions (NOT in regular PK therapy room)', category:'compliance', ncism_ref:'§47(b)(vii)'},
    {item_name:'Ksharasutra preparation room — SEPARATE from OT (preparation in OT is strictly prohibited)', category:'compliance', ncism_ref:'§47(b)(viii)'},
    {item_name:'If 2 major OTs: OT-1 for Shalya+Prasuti-Streeroga; OT-2 for Shalakya Tantra', category:'compliance', ncism_ref:'§47(b)(v)'},
    // Schedule XXVI — OT instruments (Shalya/Shalakya/Prasuti-Streeroga) Reg 47
    {item_name:'OT: Computer with internet and printer — min 1 [Sch XXVI #1]',       category:'equipment',  ncism_ref:'Sch XXVI #1'},
    {item_name:'OT: Spot light (shadowless ceiling fitted) — min 1 [Sch XXVI #2]',   category:'equipment',  ncism_ref:'Sch XXVI #2'},
    {item_name:'OT: X-ray view box (double) — min 1 [Sch XXVI #6]',                  category:'equipment',  ncism_ref:'Sch XXVI #6'},
    {item_name:'OT: Needle holding forceps (big/medium/small) — as required [Sch XXVI #3]', category:'equipment', ncism_ref:'Sch XXVI #3'},
    {item_name:'OT: Mosquito forceps, Dissection forceps, Tissue forceps, Babcock\'s, Kocher\'s — as required [Sch XXVI #8–20]', category:'equipment', ncism_ref:'Sch XXVI #8'},
    {item_name:'OT: Scissors (straight/curved/pointed/stitch removal) — as required [Sch XXVI #9–15]', category:'equipment', ncism_ref:'Sch XXVI #9'},
    {item_name:'OT: Sinus forceps, Probes assorted — as required [Sch XXVI #13–14]', category:'equipment',  ncism_ref:'Sch XXVI #13'},
    {item_name:'OT: Gastric and intestinal clamps (occlusive + crushing) — as required [Sch XXVI #16]', category:'equipment', ncism_ref:'Sch XXVI #16'},
    {item_name:'OT: Abdominal retractors, Self-retaining retractor — as required / min 1 [Sch XXVI #17, #46]', category:'equipment', ncism_ref:'Sch XXVI #17'},
    {item_name:'OT: Pile holding forceps, Sponge holding forceps, Allies forceps (small/big) — as required [Sch XXVI #26–33]', category:'equipment', ncism_ref:'Sch XXVI #26'},
    {item_name:'OT: Artery forceps (small/medium/big) — as required [Sch XXVI #34–36]', category:'equipment', ncism_ref:'Sch XXVI #34'},
    {item_name:'OT: Urethral dilators, Rubber and metal catheters (assorted) — as required [Sch XXVI #21–23]', category:'equipment', ncism_ref:'Sch XXVI #21'},
    {item_name:'OT: Proctoscope (with/without illuminator), Bougies, Barron Pile\'s Gun — 1 [Sch XXVI #29, #38]', category:'equipment', ncism_ref:'Sch XXVI #29'},
    {item_name:'OT: Suturing needles (straight/curved, assorted) and surgical thread — as required [Sch XXVI #24–25]', category:'equipment', ncism_ref:'Sch XXVI #24'},
    {item_name:'OT: Right angle cholecystectomy forceps, Stone holding forceps — as required [Sch XXVI #27–28]', category:'equipment', ncism_ref:'Sch XXVI #27'},
    {item_name:'OT: Sigmoidoscope (rigid or flexible) — optional [Sch XXVI #37]',    category:'equipment',  ncism_ref:'Sch XXVI #37'},
    {item_name:'OT: Laryngoscope (Pediatric or Adult) — min 1 [Sch XXVI #39]',       category:'equipment',  ncism_ref:'Sch XXVI #39'},
    {item_name:'OT: Ambu bag — as required [Sch XXVI #40]',                          category:'equipment',  ncism_ref:'Sch XXVI #40'},
    {item_name:'OT: Suction machine (electrical or manual) — min 1 [Sch XXVI #41]',  category:'equipment',  ncism_ref:'Sch XXVI #41'},
    {item_name:'OT: Emergency light — min 1 [Sch XXVI #42]',                         category:'equipment',  ncism_ref:'Sch XXVI #42'},
    {item_name:'OT: Skin grafting knife with handle — min 1 [Sch XXVI #43]',         category:'equipment',  ncism_ref:'Sch XXVI #43'},
    {item_name:'OT: Surgical blades (different sizes), BP handle (different sizes) — as required [Sch XXVI #44–45]', category:'equipment', ncism_ref:'Sch XXVI #44'},
    {item_name:'OT: Cheatle\'s forceps — as required [Sch XXVI #7]',                 category:'equipment',  ncism_ref:'Sch XXVI #7'},
    {item_name:'OT: Dressing drums (assorted), IV stand, Intravenous stand — as required [Sch XXVI #4–5]', category:'equipment', ncism_ref:'Sch XXVI #4'},
    // Schedule XXVI #47–75 (continued)
    {item_name:'OT: Bone Drill Machine — min 1 [Sch XXVI #47]',                      category:'equipment',  ncism_ref:'Sch XXVI #47'},
    {item_name:'OT: Bone cutter — min 1 [Sch XXVI #48]',                             category:'equipment',  ncism_ref:'Sch XXVI #48'},
    {item_name:'OT: Giggly Saw — min 1 [Sch XXVI #49]',                              category:'equipment',  ncism_ref:'Sch XXVI #49'},
    {item_name:'OT: Periosteum elevator, Scoop, Maggler forceps — min 1 each [Sch XXVI #51–52]', category:'equipment', ncism_ref:'Sch XXVI #51'},
    {item_name:'OT: Endotracheal tubes (different sizes) — as required [Sch XXVI #53]', category:'equipment', ncism_ref:'Sch XXVI #53'},
    {item_name:'OT: High Pressure Autoclave — min 1 [Sch XXVI #54]',                 category:'equipment',  ncism_ref:'Sch XXVI #54'},
    {item_name:'OT: Fumigator — min 1 [Sch XXVI #55]',                               category:'equipment',  ncism_ref:'Sch XXVI #55'},
    {item_name:'OT: Refrigerator — min 1 [Sch XXVI #56]',                            category:'equipment',  ncism_ref:'Sch XXVI #56'},
    {item_name:'OT: Nitrous Oxide Cylinder — min 1 [Sch XXVI #57]',                  category:'equipment',  ncism_ref:'Sch XXVI #57'},
    {item_name:'OT: Hydraulic Operation Table — min 1 [Sch XXVI #58]',               category:'equipment',  ncism_ref:'Sch XXVI #58'},
    {item_name:'OT: Shadowless lamp (ceiling) — min 1 [Sch XXVI #59]',               category:'equipment',  ncism_ref:'Sch XXVI #59'},
    {item_name:'OT: Anaesthesia Trolley or Boyle\'s Apparatus — min 1 [Sch XXVI #60]',category:'equipment', ncism_ref:'Sch XXVI #60'},
    {item_name:'OT: Gabriel Syringe — min 1 [Sch XXVI #61]',                         category:'equipment',  ncism_ref:'Sch XXVI #61'},
    {item_name:'OT: Sterilizer — min 2 [Sch XXVI #66]',                              category:'equipment',  ncism_ref:'Sch XXVI #66'},
    {item_name:'OT: Sim\'s speculum — min 3, Cusco\'s speculum — min 3, Anterior vaginal wall retractor — min 3 [Sch XXVI #67–69]', category:'equipment', ncism_ref:'Sch XXVI #67'},
    {item_name:'OT: Uterine sound — min 1 [Sch XXVI #70]',                           category:'equipment',  ncism_ref:'Sch XXVI #70'},
    {item_name:'OT: Doyen\'s retractor, Green armitage forceps, Abdominal retractors, Uterus holding forceps — as required [Sch XXVI #64–74]', category:'equipment', ncism_ref:'Sch XXVI #64'},
    {item_name:'OT: Consumables (gowns, gloves, mask, cap, chemicals, medicines) — as required [Sch XXVI #75]', category:'equipment', ncism_ref:'Sch XXVI #75'},
  ],

  // ── ANUSHASTRA KARMA SECTION (§47(c)) ─────────────────────────────────────
  anushastra_karma:[
    // Space — common for OPD + IPD, under head of Shalya dept
    {item_name:'Anushastra Karma Section under administrative control of head of Shalya Tantra dept', category:'compliance', ncism_ref:'§47(c)'},
    {item_name:'Common facility for both OPD and IPD procedures',                     category:'compliance', ncism_ref:'§47(c)'},
    {item_name:'Pain Management Unit — separate area with bed + monitoring equipment',category:'space',      ncism_ref:'§47(c)'},
    {item_name:'Raktamokshana Unit — dedicated aseptic area with leech storage',      category:'space',      ncism_ref:'§47(c)'},
    {item_name:'Ksharakarma Unit — area for alkaline thread/paste procedures',        category:'space',      ncism_ref:'§47(c)'},
    {item_name:'Agnikarma Unit — area with Shalaka (metal probe) cautery equipment', category:'space',      ncism_ref:'§47(c)'},
    // Equipment (Schedule XXVII)
    {item_name:'Ksharasutra materials: alkaline thread, buttoned probe, sitz bath, guiding wire', category:'equipment', ncism_ref:'Sch XXVII - §47(c)'},
    {item_name:'Agnikarma set: Shalaka (4 types — Jambvostha, Kanka, Ateendra, Gokarnaka)', category:'equipment', ncism_ref:'Sch XXVII - §47(c)'},
    {item_name:'Raktamokshana set: lancets, leech trays, leech storage jar, antiseptic', category:'equipment', ncism_ref:'Sch XXVII - §47(c)'},
    {item_name:'Pain Management: nerve block needles, local anaesthetic, nerve stimulator', category:'equipment', ncism_ref:'Sch XXVII - §47(c)'},
    {item_name:'Sterilisation facilities for all Anushastra instruments',             category:'equipment',  ncism_ref:'Sch XXVII - §47(c)'},
    {item_name:'Dressing materials + aseptic trolley',                                category:'equipment',  ncism_ref:'Sch XXVII - §47(c)'},
    {item_name:'Emergency drug tray (adrenaline, antihistamine, IV access)',          category:'equipment',  ncism_ref:'Sch XXVII - §47(c)'},
    // Digital & HMIS
    {item_name:'Anushastra Karma procedure register in HMIS',                         category:'digital',    ncism_ref:'§47(c)'},
    {item_name:'Ksharasutra follow-up schedule tracker (weekly thread change)',       category:'digital',    ncism_ref:'§47(c)'},
    // Compliance
    {item_name:'Informed consent for every Anushastra Karma procedure',               category:'compliance', ncism_ref:'§47(c)'},
    {item_name:'Raktamokshana conducted under strict aseptic conditions',             category:'compliance', ncism_ref:'§47(c) + §47(a)(xv)'},
    {item_name:'Ksharasutra preparation NOT done in Operation Theatre',               category:'compliance', ncism_ref:'§47(b)(viii)'},
    {item_name:'Shalya faculty or designated qualified doctor present for all procedures', category:'compliance', ncism_ref:'§47(c)'},
    {item_name:'COGI-certified instruments preferred for Anushastra Karma equipment (§47(m))', category:'compliance', ncism_ref:'§47(m)'},
    // Schedule XXVII #1-6 — Anushastra Karma Procedural Room Equipment (Reg 47)
    {item_name:'Computer with internet and printer — min 1 [Sch XXVII #1]',           category:'equipment',  ncism_ref:'Sch XXVII #1'},
    {item_name:'Agnikarma Kits with all accessories + clotting and bleeding time estimation kit — as required [Sch XXVII #2]', category:'equipment', ncism_ref:'Sch XXVII #2'},
    {item_name:'Jaloukacharna kits with all accessories + Jalouka (leeches) + clotting and bleeding time estimation kit — as required [Sch XXVII #3]', category:'equipment', ncism_ref:'Sch XXVII #3'},
    {item_name:'Siravyadha kits with all accessories + clotting and bleeding time estimation kit — as required [Sch XXVII #4]', category:'equipment', ncism_ref:'Sch XXVII #4'},
    {item_name:'Cupping therapy kits with all accessories + clotting and bleeding time estimation kit — as required [Sch XXVII #5]', category:'equipment', ncism_ref:'Sch XXVII #5'},
    {item_name:'Other therapy kits as applicable — as required [Sch XXVII #6]',       category:'equipment',  ncism_ref:'Sch XXVII #6'},
    // Schedule XXIV — Minimum area
    {item_name:'Anushastra Karma section area — min 30 sqm (60–100) / 80 (150) / 100 (200) [Sch XXIV #10]', category:'space', ncism_ref:'Sch XXIV #10'},
  ],

  // ── LABOUR ROOM ───────────────────────────────────────────────────────────
  labour_room:[
    // Space
    {item_name:'Dedicated labour room (Prasuti ward section)',                        category:'space',      ncism_ref:'Sch XVI - Sec 8'},
    {item_name:'Minimum 2 delivery beds / obstetric tables',                         category:'space',      ncism_ref:'Sch XVI - Sec 8(a)'},
    {item_name:'Ante-natal examination room',                                        category:'space',      ncism_ref:'Sch XVI - Sec 8(b)'},
    {item_name:'Neonatal resuscitation area',                                        category:'space',      ncism_ref:'Sch XVI - Sec 8(c)'},
    {item_name:'Post-delivery observation beds',                                     category:'space',      ncism_ref:'Sch XVI - Sec 8(d)'},
    {item_name:'Separate toilet for parturients',                                    category:'space',      ncism_ref:'Sch XVI - Sec 8(e)'},
    {item_name:'Changing room / locker for parturients',                             category:'space',      ncism_ref:'Sch XVI - Sec 8(f)'},
    {item_name:'Placenta disposal area',                                             category:'space',      ncism_ref:'Sch XVI - Sec 8(g)'},
    {item_name:'Instrument sterilization area in labour room',                       category:'space',      ncism_ref:'Sch XVI - Sec 8(h)'},
    // Equipment
    {item_name:'Delivery table (obstetric)',                                         category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Neonatal resuscitation table with radiant heat lamp',                category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Baby warmer / incubator',                                            category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Fetal Doppler / CTG machine',                                        category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Vacuum extractor / forceps delivery kit',                            category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Neonatal suction device',                                            category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Emergency drug tray (oxytocin, MgSO₄, IV fluids)',                  category:'equipment',  ncism_ref:'Sch XIX'},
    {item_name:'BP apparatus, pulse oximeter, IV stands',                           category:'equipment',  ncism_ref:'Sch XX'},
    // Digital & HMIS
    {item_name:'Partograph / labour progress documented in HMIS',                    category:'digital',    ncism_ref:'NCISM Sec 35'},
    {item_name:'Delivery register maintained (mother + baby outcome)',               category:'digital',    ncism_ref:'NCISM Sec 35'},
    {item_name:'Birth certificate and MLC documentation in HMIS',                   category:'digital',    ncism_ref:'NCISM Sec 35'},
    // Compliance & Staffing
    {item_name:'24×7 resident Prasuti faculty or trained MO on duty',               category:'compliance', ncism_ref:'NCISM Sec 40'},
    {item_name:'Staff nurse / ANM trained in obstetric care on duty',               category:'compliance', ncism_ref:'NCISM Sec 23'},
    {item_name:'Informed consent for all procedures (episiotomy, LSCS)',             category:'compliance', ncism_ref:'NABH/NCISM'},
    {item_name:'PCPNDT Act 1994 notice displayed',                                   category:'compliance', ncism_ref:'PCPNDT Act 1994'},
    {item_name:'Maternal and neonatal mortality review committee constituted',       category:'compliance', ncism_ref:'NCISM Sec 40'},
    // §47(d) Labour Room — specific room breakdown
    {item_name:'Waiting room for patients (labour room zone)',                        category:'space',      ncism_ref:'§47(d)(ii)'},
    {item_name:'Preparation room (pre-labour)',                                       category:'space',      ncism_ref:'§47(d)(ii)'},
    {item_name:'Labour room proper (delivery bay)',                                   category:'space',      ncism_ref:'§47(d)(ii)'},
    {item_name:'Post-partum recovery room',                                           category:'space',      ncism_ref:'§47(d)(ii)'},
    {item_name:'New-born care corner (adjacent to labour room)',                      category:'space',      ncism_ref:'§47(d)(ii)'},
    // Schedule XXVIII — Minimum equipment for Labour Room (Reg 47) — 40 items
    {item_name:'Labour room: Computer with internet and printer — min 1 [Sch XXVIII #1]', category:'equipment', ncism_ref:'Sch XXVIII #1'},
    {item_name:'Labour room: Shadowless Lamp — min 1 [Sch XXVIII #2]',               category:'equipment',  ncism_ref:'Sch XXVIII #2'},
    {item_name:'Labour room: Suction Machine (Neonatal) — min 1 [Sch XXVIII #3]',    category:'equipment',  ncism_ref:'Sch XXVIII #3'},
    {item_name:'Labour room: Oxygen Cylinder and Mask — min 1 [Sch XXVIII #4]',      category:'equipment',  ncism_ref:'Sch XXVIII #4'},
    {item_name:'Labour room: Foetal Toco Cardiograph or Foetal Doppler — min 1 [Sch XXVIII #5]', category:'equipment', ncism_ref:'Sch XXVIII #5'},
    {item_name:'Labour room: Weighing Machine (Paediatric) — min 1 [Sch XXVIII #6]', category:'equipment',  ncism_ref:'Sch XXVIII #6'},
    {item_name:'Labour room: Patient trolley — min 1 [Sch XXVIII #7]',               category:'equipment',  ncism_ref:'Sch XXVIII #7'},
    {item_name:'Labour room: Infantometer — min 1 [Sch XXVIII #8]',                  category:'equipment',  ncism_ref:'Sch XXVIII #8'},
    {item_name:'Labour room: Vacuum extractor — min 1 [Sch XXVIII #9]',              category:'equipment',  ncism_ref:'Sch XXVIII #9'},
    {item_name:'Labour room: Forceps obstetrics — as required [Sch XXVIII #10]',     category:'equipment',  ncism_ref:'Sch XXVIII #10'},
    {item_name:'Labour room: Steriliser — min 1 [Sch XXVIII #11]',                   category:'equipment',  ncism_ref:'Sch XXVIII #11'},
    {item_name:'Labour room: Instruments for labour and Episiotomy (scissors, forceps, needle holders) — as required [Sch XXVIII #12]', category:'equipment', ncism_ref:'Sch XXVIII #12'},
    {item_name:'Labour room: Baby tray — as required [Sch XXVIII #13]',              category:'equipment',  ncism_ref:'Sch XXVIII #13'},
    {item_name:'Labour room: Nebuliser — as required [Sch XXVIII #14]',              category:'equipment',  ncism_ref:'Sch XXVIII #14'},
    {item_name:'Labour room: Foetoscope — as required [Sch XXVIII #15]',             category:'equipment',  ncism_ref:'Sch XXVIII #15'},
    {item_name:'Labour room: Instrumental Trolley — min 2 [Sch XXVIII #16]',         category:'equipment',  ncism_ref:'Sch XXVIII #16'},
    {item_name:'Labour room: Labour table with Lithotomy bars — min 1 [Sch XXVIII #17]', category:'equipment', ncism_ref:'Sch XXVIII #17'},
    {item_name:'Labour room: Pulse Oximeter — as required [Sch XXVIII #18]',         category:'equipment',  ncism_ref:'Sch XXVIII #18'},
    {item_name:'Labour room: Resuscitation kit — as required [Sch XXVIII #19]',      category:'equipment',  ncism_ref:'Sch XXVIII #19'},
    {item_name:'Labour room: Electrocautery — min 1 [Sch XXVIII #20]',               category:'equipment',  ncism_ref:'Sch XXVIII #20'},
    {item_name:'Labour room: Medical Termination of Pregnancy Suction Machine with curette — min 1 [Sch XXVIII #21]', category:'equipment', ncism_ref:'Sch XXVIII #21'},
    {item_name:'Labour room: Blunt and Sharp Curettes — as required [Sch XXVIII #22]', category:'equipment', ncism_ref:'Sch XXVIII #22'},
    {item_name:'Labour room: Dilators set (Hegar\'s, Hawkins) — as required [Sch XXVIII #23]', category:'equipment', ncism_ref:'Sch XXVIII #23'},
    {item_name:'Labour room: Sims\'s Speculum — as required [Sch XXVIII #24]',       category:'equipment',  ncism_ref:'Sch XXVIII #24'},
    {item_name:'Labour room: Cusco\'s Speculum — as required [Sch XXVIII #25]',      category:'equipment',  ncism_ref:'Sch XXVIII #25'},
    {item_name:'Labour room: Uterine sound — as required [Sch XXVIII #26]',          category:'equipment',  ncism_ref:'Sch XXVIII #26'},
    {item_name:'Labour room: Valsellum — as required [Sch XXVIII #27]',              category:'equipment',  ncism_ref:'Sch XXVIII #27'},
    {item_name:'Labour room: Sponge holding forceps — as required [Sch XXVIII #28]', category:'equipment',  ncism_ref:'Sch XXVIII #28'},
    {item_name:'Labour room: Kocher\'s forceps — as required [Sch XXVIII #29]',      category:'equipment',  ncism_ref:'Sch XXVIII #29'},
    {item_name:'Labour room: Artery forceps — Long, Short, Mosquito (each as required) [Sch XXVIII #30]', category:'equipment', ncism_ref:'Sch XXVIII #30'},
    {item_name:'Labour room: Scissors (different sizes) and Episiotomy Scissors — as required [Sch XXVIII #31]', category:'equipment', ncism_ref:'Sch XXVIII #31'},
    {item_name:'Labour room: Endotracheal tubes — as required [Sch XXVIII #32]',     category:'equipment',  ncism_ref:'Sch XXVIII #32'},
    {item_name:'Labour room: Cord Cutting appliances — as required [Sch XXVIII #33]', category:'equipment', ncism_ref:'Sch XXVIII #33'},
    {item_name:'Labour room: Intrauterine Contraceptive Device removing hook — as required [Sch XXVIII #34]', category:'equipment', ncism_ref:'Sch XXVIII #34'},
    {item_name:'Labour room: Bladder Sound — as required [Sch XXVIII #35]',          category:'equipment',  ncism_ref:'Sch XXVIII #35'},
    {item_name:'Labour room: Blood Pressure Apparatus — as required [Sch XXVIII #36]', category:'equipment', ncism_ref:'Sch XXVIII #36'},
    // Schedule XXVIII — Miscellaneous (#37-40)
    {item_name:'Labour room: HIV, VDRL and Hepatitis-B rapid kits for emergency patients — as required [Sch XXVIII #37]', category:'equipment', ncism_ref:'Sch XXVIII #37'},
    {item_name:'Labour room: Plain and Hole towels — as required [Sch XXVIII #38]',  category:'equipment',  ncism_ref:'Sch XXVIII #38'},
    {item_name:'Labour room: Towel Clips — as required [Sch XXVIII #39]',            category:'equipment',  ncism_ref:'Sch XXVIII #39'},
    {item_name:'Labour room: Catguts and Thread — as required [Sch XXVIII #40]',     category:'equipment',  ncism_ref:'Sch XXVIII #40'},
    {item_name:'Labour room: Suturing Needles — as required [Sch XXVIII #41]',       category:'equipment',  ncism_ref:'Sch XXVIII #41'},
    {item_name:'Labour room: Needle holders — as required [Sch XXVIII #42]',         category:'equipment',  ncism_ref:'Sch XXVIII #42'},
    {item_name:'Labour room: Fumigator (Dhoopan Yantra) — min 1 [Sch XXVIII #43]',  category:'equipment',  ncism_ref:'Sch XXVIII #43'},
    {item_name:'Labour room: Mackintosh rubber sheet — as required [Sch XXVIII #44]',category:'equipment',  ncism_ref:'Sch XXVIII #44'},
    {item_name:'Labour room: Drums — as required [Sch XXVIII #45]',                  category:'equipment',  ncism_ref:'Sch XXVIII #45'},
    {item_name:'Labour room: Dressing materials and the like — as required [Sch XXVIII #46]', category:'equipment', ncism_ref:'Sch XXVIII #46'},
    // Schedule XXIV — Minimum area
    {item_name:'Labour room area — min 50 sqm (60–100) / 60 (150) / 75 (200) [Sch XXIV #11]', category:'space', ncism_ref:'Sch XXIV #11'},
  ],

  // ── GARBHASAMSKARA SECTION (§47(h)) ──────────────────────────────────────
  garbhasamskara:[
    {item_name:'Garbhasamskara facility under admin control of Prasuti & Streeroga dept head', category:'compliance', ncism_ref:'§47(h)(i)'},
    {item_name:'Room with cubicles — adequate for individual AV-assisted sessions',   category:'space',      ncism_ref:'§47(h)(i)'},
    {item_name:'Audio-visual equipment (projector/screen/sound system) for yoga, music, mantra sessions', category:'equipment', ncism_ref:'§47(h)(ii)'},
    {item_name:'Yoga component: mats, cushions, AV demonstrations',                   category:'equipment',  ncism_ref:'§47(h)(ii)'},
    {item_name:'Music therapy component: music system with appropriate antenatal music', category:'equipment', ncism_ref:'§47(h)(ii)'},
    {item_name:'Mantra / chanting facilitation materials (printed texts, audio)',     category:'equipment',  ncism_ref:'§47(h)(ii)'},
    {item_name:'Trained faculty for conducting Garbhasamskara sessions',              category:'compliance', ncism_ref:'§47(h)(i)'},
    {item_name:'Programme schedule for antenatal classes (nutrition, delivery prep, breastfeeding)', category:'compliance', ncism_ref:'§47(h)(ii)'},
    {item_name:'Garbhasamskara attendance recorded in HMIS',                          category:'digital',    ncism_ref:'§47(h)'},
    // Schedule XXIV — Minimum area
    {item_name:'Garbhasanskara facility area — min 30 sqm (60–100) / 50 sqm (150–200) [Sch XXIV #13]', category:'space', ncism_ref:'Sch XXIV #13'},
  ],

  // ── NICU (§47(i)) ─────────────────────────────────────────────────────────
  nicu:[
    {item_name:'Dedicated NICU area adjacent to labour room (NCISM mandatory)',       category:'space',      ncism_ref:'§47(i)'},
    // Schedule XXIX — Minimum requirements of NICU adjacent to labour room (Reg 47)
    {item_name:'NICU: Computer with internet and printer — min 1 [Sch XXIX #1]',     category:'equipment',  ncism_ref:'Sch XXIX #1'},
    {item_name:'NICU: Radiant warmer — min 1 [Sch XXIX #2]',                         category:'equipment',  ncism_ref:'Sch XXIX #2'},
    {item_name:'NICU: Phototherapy unit — min 1 [Sch XXIX #3]',                      category:'equipment',  ncism_ref:'Sch XXIX #3'},
    {item_name:'NICU: Resuscitation Kit — min 5 [Sch XXIX #4]',                      category:'equipment',  ncism_ref:'Sch XXIX #4'},
    {item_name:'NICU: Neonatal Suction Machine — min 1 [Sch XXIX #5]',               category:'equipment',  ncism_ref:'Sch XXIX #5'},
    {item_name:'NICU: Oxygen Unit — min 1 [Sch XXIX #6]',                            category:'equipment',  ncism_ref:'Sch XXIX #6'},
    {item_name:'NICU: Oxygen hood nasal prong set — min 2 [Sch XXIX #7]',            category:'equipment',  ncism_ref:'Sch XXIX #7'},
    {item_name:'NICU: Laryngoscope — min 3 [Sch XXIX #8]',                           category:'equipment',  ncism_ref:'Sch XXIX #8'},
    {item_name:'NICU: Endotracheal tube — as required [Sch XXIX #9]',                category:'equipment',  ncism_ref:'Sch XXIX #9'},
    {item_name:'NICU: Suction catheter — as required [Sch XXIX #10]',                category:'equipment',  ncism_ref:'Sch XXIX #10'},
    {item_name:'NICU: Neonatal Blood Pressure cuff — min 2 [Sch XXIX #11]',          category:'equipment',  ncism_ref:'Sch XXIX #11'},
    {item_name:'NICU: Neonatal intensive care unit clinical Thermometer — min 2 [Sch XXIX #12]', category:'equipment', ncism_ref:'Sch XXIX #12'},
    {item_name:'NICU: Multi-parameter Monitor — min 1 [Sch XXIX #13]',               category:'equipment',  ncism_ref:'Sch XXIX #13'},
    // Compliance
    {item_name:'24×7 trained neonatal nurse on duty',                                 category:'compliance', ncism_ref:'§47(i)'},
    {item_name:'Neonatologist / Kaumarabhritya consultant on call',                  category:'compliance', ncism_ref:'§47(i)'},
    {item_name:'Neonatal outcome register maintained in HMIS',                        category:'digital',    ncism_ref:'§47(i)'},
    {item_name:'COGI-certified equipment preferred for NICU instruments (§47(m))',    category:'compliance', ncism_ref:'§47(m)'},
  ],

  // ── KRIYAKALPA SECTION (§47(j)) ───────────────────────────────────────────
  kriyakalpa:[
    // Space — common for OPD and IPD, under Shalakya dept
    {item_name:'Kriyakalpa section under admin control of Shalakya dept / designated faculty', category:'compliance', ncism_ref:'§47(j)(iii)(iv)'},
    {item_name:'Common facility for both OPD and IPD procedures',                     category:'compliance', ncism_ref:'§47(j)(ii)'},
    {item_name:'Reception and waiting room',                                           category:'space',      ncism_ref:'§47(j)(i)'},
    {item_name:'Preparation room (for medicines and materials)',                       category:'space',      ncism_ref:'§47(j)(i)'},
    {item_name:'Store room (oils, medications, Shalakya instruments)',                category:'space',      ncism_ref:'§47(j)(i)'},
    {item_name:'Individual therapy rooms or cubicles (eye, ear, nose, throat)',       category:'space',      ncism_ref:'§47(j)(i)'},
    {item_name:'Therapists room (for Kriyakalpa therapists)',                         category:'space',      ncism_ref:'Sec 44(vii)(i)'},
    {item_name:'Biomedical waste management area',                                    category:'space',      ncism_ref:'§47(j)(vii)'},
    {item_name:'Pantry for medicine preparation — hygienic + cubicle compartments',  category:'space',      ncism_ref:'§47(j)(v)'},
    // Equipment (Schedule XX and XXIV)
    {item_name:'Netra Tarpana equipment (ghee trough, eye frame/mould, cotton)',     category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Karna Purana materials (warmed oils, cotton wicks, dropper)',        category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Nasya set (nasal oils, dropper, instillation kit)',                   category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Gandusha / Kavala Graha materials (medicated oils/decoctions)',      category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Akshi Seka / Aschotana equipment',                                    category:'equipment',  ncism_ref:'Sch XX'},
    {item_name:'Slit-lamp / magnifying loupe for pre-Kriyakalpa assessment',         category:'equipment',  ncism_ref:'Sch XXIV'},
    {item_name:'Visual acuity chart (Snellen) + torch for basic eye assessment',     category:'equipment',  ncism_ref:'Sch XXIV'},
    {item_name:'Minor Shalakya instruments (dilators, probes, forceps)',              category:'equipment',  ncism_ref:'Sch XXIV'},
    {item_name:'Sterilisation equipment for Shalakya instruments',                   category:'equipment',  ncism_ref:'Sch XX'},
    // Compliance
    {item_name:'Therapists trained in Kriyakalpa techniques',                         category:'compliance', ncism_ref:'§47(j)(vi)'},
    {item_name:'Therapists: periodic health check-ups + no contagious/eye/skin diseases', category:'compliance', ncism_ref:'§47(j)(vi)'},
    {item_name:'Specialised eye/ear/nose/throat procedures performed in Kriyakalpa section', category:'compliance', ncism_ref:'§47(j)(viii)'},
    {item_name:'Other common PK procedures may also be performed per §47(j)(viii)',   category:'compliance', ncism_ref:'§47(j)(viii)'},
    {item_name:'Norms per Schedule XX and XXIV satisfied',                            category:'compliance', ncism_ref:'Sch XX + XXIV'},
    {item_name:'COGI-certified instruments preferred for Shalakya/Kriyakalpa equipment procurement (§47(m))', category:'compliance', ncism_ref:'§47(m)'},
    // Schedule XXIV — Minimum area
    {item_name:'Kriyakalpa section area — min 30 sqm (60–100) / 50 sqm (150–200) [Sch XXIV #14]', category:'space', ncism_ref:'Sch XXIV #14'},
    // Digital
    {item_name:'Kriyakalpa procedure register in HMIS',                               category:'digital',    ncism_ref:'§47(j)'},
  ],

  // ── PHYSIOTHERAPY SECTION (§47(k)) ────────────────────────────────────────
  physiotherapy:[
    // Space
    {item_name:'Physiotherapy section common for OPD and IPD',                        category:'compliance', ncism_ref:'§47(k)(i)'},
    {item_name:'Qualified physiotherapist as administrative head of this unit',       category:'compliance', ncism_ref:'§47(k)(ii)'},
    {item_name:'Individual therapy cubicles or sections (NCISM recommendation)',      category:'space',      ncism_ref:'§47(k)(iii)'},
    {item_name:'Open exercise / rehabilitation area',                                 category:'space',      ncism_ref:'§47(k)(iii)'},
    {item_name:'Equipment storage room',                                              category:'space',      ncism_ref:'§47(k)(iii)'},
    // Schedule XXX — Minimum equipment for Physiotherapy section (Reg 47) — 23 items
    {item_name:'Physiotherapy: Computer with internet and printer — min 1 [Sch XXX #1]', category:'equipment', ncism_ref:'Sch XXX #1'},
    {item_name:'Physiotherapy: Interferential therapy with wires and electrodes — min 1 (60–100) / 2 (150–200) [Sch XXX #2]', category:'equipment', ncism_ref:'Sch XXX #2'},
    {item_name:'Physiotherapy: Transcutaneous electrical nerve stimulation (TENS) with wires and electrodes — min 1 (60–100) / 2 (150–200) [Sch XXX #3]', category:'equipment', ncism_ref:'Sch XXX #3'},
    {item_name:'Physiotherapy: Ultrasound therapy with probes — min 1 (60–100) / 2 (150–200) [Sch XXX #4]', category:'equipment', ncism_ref:'Sch XXX #4'},
    {item_name:'Physiotherapy: Infra-red radiation therapy — min 4 (60) / 6 (100) / 8 (150) / 10 (200) [Sch XXX #5]', category:'equipment', ncism_ref:'Sch XXX #5'},
    {item_name:'Physiotherapy: Hot moist packs unit with silica packs — min 1 (60–100) / 2 (150–200) [Sch XXX #6]', category:'equipment', ncism_ref:'Sch XXX #6'},
    {item_name:'Physiotherapy: Cryotherapy unit with cryo packs — min 1 (60–100) / 2 (150–200) [Sch XXX #7]', category:'equipment', ncism_ref:'Sch XXX #7'},
    {item_name:'Physiotherapy: LASER therapy — min 1 (60–100) / 2 (150–200) [Sch XXX #8]', category:'equipment', ncism_ref:'Sch XXX #8'},
    {item_name:'Physiotherapy: Traction unit with lumbar and cervical belts — min 2 (60) / 4 (100) / 6 (150) / 8 (200) [Sch XXX #9]', category:'equipment', ncism_ref:'Sch XXX #9'},
    {item_name:'Physiotherapy: Suspension therapy with slings — as required [Sch XXX #10]', category:'equipment', ncism_ref:'Sch XXX #10'},
    {item_name:'Physiotherapy: Parallel Bar — min 1 [Sch XXX #11]',                  category:'equipment',  ncism_ref:'Sch XXX #11'},
    {item_name:'Physiotherapy: Treadmill — min 1 (60–100) / 2 (150–200) [Sch XXX #12]', category:'equipment', ncism_ref:'Sch XXX #12'},
    {item_name:'Physiotherapy: Tilt Table — min 1 (60–100) / 2 (150–200) [Sch XXX #13]', category:'equipment', ncism_ref:'Sch XXX #13'},
    {item_name:'Physiotherapy: Electrical stimulation with wires and electrodes — min 1 (60–100) / 2 (150–200) [Sch XXX #14]', category:'equipment', ncism_ref:'Sch XXX #14'},
    {item_name:'Physiotherapy: Musculoskeletal exercise equipment (shoulder wheel, finger-grip stretcher, rebalanced finger-grip) — min 2 [Sch XXX #15]', category:'equipment', ncism_ref:'Sch XXX #15'},
    // Schedule XXX — Prasuti-related items
    {item_name:'Physiotherapy (Prasuti): Pelvic Floor 360 — assorted [Sch XXX #16]', category:'equipment',  ncism_ref:'Sch XXX #16'},
    {item_name:'Physiotherapy (Prasuti): Perineometer — assorted [Sch XXX #17]',     category:'equipment',  ncism_ref:'Sch XXX #17'},
    {item_name:'Physiotherapy (Prasuti): Kegel Cones — assorted [Sch XXX #18]',      category:'equipment',  ncism_ref:'Sch XXX #18'},
    // Schedule XXX — Paediatric-related items
    {item_name:'Physiotherapy (Paediatric): Bobath ball of different sizes — assorted [Sch XXX #19]', category:'equipment', ncism_ref:'Sch XXX #19'},
    {item_name:'Physiotherapy (Paediatric): Trampoline — assorted [Sch XXX #20]',    category:'equipment',  ncism_ref:'Sch XXX #20'},
    {item_name:'Physiotherapy (Paediatric): Bolster of different shapes — min 1 [Sch XXX #21]', category:'equipment', ncism_ref:'Sch XXX #21'},
    {item_name:'Physiotherapy (Paediatric): Sensory integration kit — assorted [Sch XXX #22]', category:'equipment', ncism_ref:'Sch XXX #22'},
    {item_name:'Physiotherapy (Paediatric): Small Walkers — assorted [Sch XXX #23]', category:'equipment',  ncism_ref:'Sch XXX #23'},
    // Digital & Compliance
    {item_name:'Physiotherapy referral and outcome register in HMIS',                 category:'digital',    ncism_ref:'§47(k)'},
    {item_name:'COGI-certified equipment preferred for physiotherapy instrument procurement (§47(m))', category:'compliance', ncism_ref:'§47(m)'},
    // Schedule XXIV — Minimum area
    {item_name:'Physiotherapy section area — min 100 sqm (60–100) / 125 sqm (150) / 150 sqm (200) [Sch XXIV #15]', category:'space', ncism_ref:'Sch XXIV #15'},
  ],

  // ── YOGA SECTION (§47(l)) — under Swasthavritta dept ─────────────────────
  yoga_section:[
    {item_name:'Yoga section under dept of Swasthavritta (Yoga demonstrator = in-charge)', category:'compliance', ncism_ref:'§47(l)(i)(ii)'},
    {item_name:'Adequate space for yoga demonstration and group practice',            category:'space',      ncism_ref:'§47(l)(iii)'},
    {item_name:'Proper ventilation + adequate natural light',                         category:'space',      ncism_ref:'§47(l)(iii)'},
    {item_name:'Audio-visual aids for yoga, pranayama, and kriya instruction',       category:'equipment',  ncism_ref:'§47(l)(iii)'},
    {item_name:'Sufficient yoga mats for all participants',                           category:'equipment',  ncism_ref:'§47(l)(iii)'},
    {item_name:'Open to healthy individuals as well as patients',                     category:'compliance', ncism_ref:'§47(l)(iii)'},
    {item_name:'Swasthavritta consultants prescribe therapeutic yogic procedures, pranayama, kriya', category:'compliance', ncism_ref:'§47(l)(iv)'},
    {item_name:'Yoga demonstrator demonstrates prescribed procedures to patients',    category:'compliance', ncism_ref:'§47(l)(iv)'},
    {item_name:'Yoga attendance and session register maintained',                     category:'digital',    ncism_ref:'§47(l)'},
    {item_name:'Norms per Schedule XX and XXIV satisfied',                            category:'compliance', ncism_ref:'Sch XX + XXIV'},
    // Schedule XXIV — Minimum area
    {item_name:'Yoga section area — min 50 sqm (60–100) / 75 sqm (150) / 100 sqm (200) [Sch XXIV #16]', category:'space', ncism_ref:'Sch XXIV #16'},
  ],

  // ── LIBRARY ───────────────────────────────────────────────────────────────
  library:[
    // Space
    {item_name:'Reading hall with seating capacity for 1/3 of total students',       category:'space',      ncism_ref:'NCISM Sec 21(a)'},
    {item_name:'Stack room with shelves for book storage',                           category:'space',      ncism_ref:'NCISM Sec 21(b)'},
    {item_name:'Reference section with standard textbooks',                          category:'space',      ncism_ref:'NCISM Sec 21(c)'},
    {item_name:'Computer room with internet (within or adjacent to library)',        category:'space',      ncism_ref:'NCISM Sec 21(d)'},
    {item_name:'Periodical / journal section',                                       category:'space',      ncism_ref:'NCISM Sec 21(e)'},
    {item_name:'Librarian room',                                                     category:'space',      ncism_ref:'NCISM Sec 21(f)'},
    {item_name:'Discussion room',                                                    category:'space',      ncism_ref:'NCISM Sec 21(g)'},
    // Holdings & Equipment
    {item_name:'Minimum 5000 books (for 60-intake college)',                         category:'equipment',  ncism_ref:'NCISM Sec 21(h)'},
    {item_name:'Minimum 10 copies of standard textbooks per subject',                category:'equipment',  ncism_ref:'NCISM Sec 21(h)'},
    {item_name:'Minimum 10 national medical / AYUSH journals subscribed',            category:'equipment',  ncism_ref:'NCISM Sec 21(i)'},
    {item_name:'Minimum 5 international medical journals subscribed',                category:'equipment',  ncism_ref:'NCISM Sec 21(i)'},
    {item_name:'Computers with internet for e-library (1 per 10 students)',          category:'equipment',  ncism_ref:'NCISM Sec 21(d)'},
    {item_name:'Photocopier / printer',                                              category:'equipment',  ncism_ref:'NCISM Sec 21(j)'},
    // Digital
    {item_name:'Library Management Software (LMS) in use',                          category:'digital',    ncism_ref:'NCISM Sec 21(k)'},
    {item_name:'NML / INDMED / Shodhganga e-library subscription active',            category:'digital',    ncism_ref:'NCISM Sec 21(l)'},
    {item_name:'AYUSH Digital Library subscription active',                          category:'digital',    ncism_ref:'NCISM Sec 21(l)'},
    {item_name:'Book catalogue fully digitised',                                     category:'digital',    ncism_ref:'NCISM Sec 21(k)'},
    // Compliance & Staffing
    {item_name:'Librarian holding MLIS / BLIS qualification',                        category:'compliance', ncism_ref:'NCISM Sec 21(m)'},
    {item_name:'Library open minimum 10 hours per working day',                      category:'compliance', ncism_ref:'NCISM Sec 21(n)'},
    {item_name:'Book accession register maintained',                                 category:'compliance', ncism_ref:'NCISM Sec 21(o)'},
    {item_name:'Student membership register maintained',                             category:'compliance', ncism_ref:'NCISM Sec 21(o)'},
    {item_name:'Annual book purchase budget allocated and spent',                    category:'compliance', ncism_ref:'NCISM Sec 21(p)'},
  ],

  // ── HOSTEL ────────────────────────────────────────────────────────────────
  hostel:[
    // Space
    {item_name:'Separate hostel buildings for male and female students',             category:'space',      ncism_ref:'NCISM Sec 24(a)'},
    {item_name:'Minimum room size 9.5 sq m per student',                             category:'space',      ncism_ref:'NCISM Sec 24(b)'},
    {item_name:'Common room / recreation area',                                      category:'space',      ncism_ref:'NCISM Sec 24(c)'},
    {item_name:'Mess / dining hall (capacity for all residents)',                    category:'space',      ncism_ref:'NCISM Sec 24(d)'},
    {item_name:'Laundry facility / washing area',                                    category:'space',      ncism_ref:'NCISM Sec 24(e)'},
    {item_name:'Toilet / bathroom ratio 1 per 6 students',                          category:'space',      ncism_ref:'NCISM Sec 24(f)'},
    {item_name:'Indoor sports / gymnasium',                                          category:'space',      ncism_ref:'NCISM Sec 24(g)'},
    {item_name:'Warden residential quarters on campus',                              category:'space',      ncism_ref:'NCISM Sec 24(h)'},
    {item_name:'Guest room for parents / visitors',                                  category:'space',      ncism_ref:'NCISM Sec 24(i)'},
    {item_name:'Health room / sick bay within hostel',                               category:'space',      ncism_ref:'NCISM Sec 24(j)'},
    // Equipment & Facilities
    {item_name:'Bed, study table, chair, wardrobe per student',                      category:'equipment',  ncism_ref:'NCISM Sec 24(b)'},
    {item_name:'Hot water supply (solar / geyser) in all bathrooms',                 category:'equipment',  ncism_ref:'NCISM Sec 24(k)'},
    {item_name:'CCTV surveillance at entry and common areas',                        category:'equipment',  ncism_ref:'NCISM Sec 24(l)'},
    {item_name:'Intercom / emergency bell system',                                   category:'equipment',  ncism_ref:'NCISM Sec 24(m)'},
    {item_name:'Fire safety equipment (extinguishers, marked escape routes)',        category:'equipment',  ncism_ref:'NCISM Sec 24(n)'},
    {item_name:'Wi-Fi internet access throughout hostel',                            category:'equipment',  ncism_ref:'NCISM Sec 24(o)'},
    // Digital
    {item_name:'Hostel occupancy register maintained',                               category:'digital',    ncism_ref:'NCISM Sec 24(p)'},
    {item_name:'Student in-out attendance register maintained',                      category:'digital',    ncism_ref:'NCISM Sec 24(p)'},
    {item_name:'Mess menu and diet register maintained',                             category:'digital',    ncism_ref:'NCISM Sec 24(q)'},
    // Compliance & Staffing
    {item_name:'Resident warden appointed (residing in hostel)',                     category:'compliance', ncism_ref:'NCISM Sec 24(r)'},
    {item_name:'Female warden for girls hostel (mandatory)',                         category:'compliance', ncism_ref:'NCISM Sec 24(r)'},
    {item_name:'Anti-ragging committee constituted (UGC / NCISM mandate)',           category:'compliance', ncism_ref:'UGC/NCISM'},
    {item_name:'External boundary wall and 24×7 security',                          category:'compliance', ncism_ref:'NCISM Sec 24(s)'},
    {item_name:'Mess committee with student representation',                         category:'compliance', ncism_ref:'NCISM Sec 24(t)'},
  ],

  // ── PHARMACOVIGILANCE CELL (§48) ──────────────────────────────────────────
  pharmacovigilance_cell:[
    {item_name:'Pharmacovigilance Cell constituted per NCISM/National PV Cell regulations', category:'compliance', ncism_ref:'§48(1)'},
    {item_name:'Co-ordinator: Faculty from Rasashastra & Bhaishajyakalpana dept',   category:'compliance', ncism_ref:'§48(2)'},
    {item_name:'Co-ordinator: Faculty from Dravyaguna dept',                        category:'compliance', ncism_ref:'§48(2)'},
    {item_name:'Cell member: Kayachikitsa faculty',                                  category:'compliance', ncism_ref:'§48(3)'},
    {item_name:'Cell member: Shalya Tantra faculty',                                 category:'compliance', ncism_ref:'§48(3)'},
    {item_name:'Cell member: Shalakya Tantra faculty',                               category:'compliance', ncism_ref:'§48(3)'},
    {item_name:'Cell member: Prasuti & Streeroga faculty',                           category:'compliance', ncism_ref:'§48(3)'},
    {item_name:'Cell member: Kaumarabhritya faculty',                                category:'compliance', ncism_ref:'§48(3)'},
    {item_name:'Cell member: Panchakarma faculty',                                   category:'compliance', ncism_ref:'§48(3)'},
    {item_name:'Cell member: Swasthavritta faculty',                                 category:'compliance', ncism_ref:'§48(3)'},
    {item_name:'Cell member: Agada Tantra faculty',                                  category:'compliance', ncism_ref:'§48(3)'},
    {item_name:'Cell meets at least ONCE IN TWO MONTHS (mandatory frequency)',       category:'compliance', ncism_ref:'§48(4)'},
    {item_name:'ADR (Adverse Drug Reaction) identification and analysis at each meeting', category:'compliance', ncism_ref:'§48(4)'},
    {item_name:'Reports submitted to Regional / National / Central Pharmacovigilance Cell', category:'compliance', ncism_ref:'§48(4)'},
    {item_name:'ADR reporting register maintained in HMIS',                          category:'digital',    ncism_ref:'§48(4)'},
    {item_name:'Meeting minutes of PV Cell documented',                              category:'digital',    ncism_ref:'§48(4)'},
    {item_name:'Dedicated space / room for Pharmacovigilance Cell activities',       category:'space',      ncism_ref:'§48'},
  ],

  // ── ADMINISTRATIVE ZONE (§49) ─────────────────────────────────────────────
  administrative_zone:[
    // Space — offices
    {item_name:'Office of Medical Director',                                          category:'space',      ncism_ref:'§49(1)'},
    {item_name:'Office of Medical Superintendent',                                    category:'space',      ncism_ref:'§49(1)'},
    {item_name:'Deputy Medical Superintendent office',                               category:'space',      ncism_ref:'§49(1)'},
    {item_name:'Administrator office',                                                category:'space',      ncism_ref:'§49(1)'},
    {item_name:'Matron / Assistant Matron office',                                   category:'space',      ncism_ref:'§49(1)'},
    {item_name:'Resident Medical Officers area',                                      category:'space',      ncism_ref:'§49(1)'},
    {item_name:'Office Superintendent + Accountant workstation',                     category:'space',      ncism_ref:'§49(1)'},
    // Facilities (§49(2))
    {item_name:'Persons lounge — adequate seating, resting furniture, attached toilets', category:'space',  ncism_ref:'§49(2)'},
    {item_name:'Lounge: TV, newspapers, magazines, refreshment facility',            category:'equipment',  ncism_ref:'§49(2)'},
    {item_name:'Privacy provision for female consultants in waiting lounge',         category:'compliance', ncism_ref:'§49(2)'},
    {item_name:'Attached toilets for heads of institute',                             category:'space',      ncism_ref:'§49(1)'},
    {item_name:'Separate male/female toilets for other administrative staff',        category:'space',      ncism_ref:'§49(1)'},
    {item_name:'Adequate pantry for administrative zone',                             category:'space',      ncism_ref:'§49(1)'},
    // Intern & staff rooms
    {item_name:'Separate intern room — individual lockers, furniture, attached toilets, recreational facility', category:'space', ncism_ref:'§49(3)'},
    {item_name:'Staff room — adequate seating + individual lockers or pigeon almirahs, attached toilets', category:'space', ncism_ref:'§49(4)'},
    // Meeting hall (§49(5))
    {item_name:'Meeting hall with audio-visual facility + online/offline conferencing [Sec 46(2)]', category:'space', ncism_ref:'Sec 46(2)'},
    {item_name:'Meeting hall capacity: accommodate at least THIRTY members for hospital-related meetings and clinical meetings [Sec 46(2)]', category:'compliance', ncism_ref:'Sec 46(2)'},
    // Store (§49(6))
    {item_name:'Hospital store with adequate and appropriate storage facility',       category:'space',      ncism_ref:'§49(6)'},
    {item_name:'Store computerised and aligned with HMIS',                            category:'digital',    ncism_ref:'§49(6)'},
    // Biometric (§49(7))
    {item_name:'Biometric attendance system established for ALL staff',               category:'digital',    ncism_ref:'§49(7)'},
    {item_name:'All staff and interns mark daily attendance in biometric system',     category:'compliance', ncism_ref:'§49(7)'},
    {item_name:'Biometric attendance interfaced with NCISM central server/control system', category:'digital', ncism_ref:'§49(7)'},
    // Schedule XXXI — Minimum constructed area for Administrative Zone units (Reg 49)
    {item_name:'Admin zone: Medical Director office — min 35 sqm (all intakes) [Sch XXXI #1]', category:'space', ncism_ref:'Sch XXXI #1'},
    {item_name:'Admin zone: Medical Superintendent office — min 35 sqm (all intakes) [Sch XXXI #2]', category:'space', ncism_ref:'Sch XXXI #2'},
    {item_name:'Admin zone: Personal Assistant to Medical Superintendent — min 10 sqm [Sch XXXI #3]', category:'space', ncism_ref:'Sch XXXI #3'},
    {item_name:'Admin zone: Deputy Medical Superintendent — min 20 sqm (60–100) / 40 sqm×2 (150) / 60 sqm×3 (200) [Sch XXXI #4]', category:'space', ncism_ref:'Sch XXXI #4'},
    {item_name:'Admin zone: Administrator office — min 20 sqm (60–100) / 40 sqm×2 (150) / 60 sqm×3 (200) [Sch XXXI #5]', category:'space', ncism_ref:'Sch XXXI #5'},
    {item_name:'Admin zone: Matron office — min 20 sqm (all intakes) [Sch XXXI #6]', category:'space', ncism_ref:'Sch XXXI #6'},
    {item_name:'Admin zone: Assistant Matron office — min 15 sqm (60–100) / 30 sqm×2 (150) / 45 sqm×3 (200) [Sch XXXI #7]', category:'space', ncism_ref:'Sch XXXI #7'},
    {item_name:'Admin zone: Office Superintendent — min 15 sqm (all intakes) [Sch XXXI #8]', category:'space', ncism_ref:'Sch XXXI #8'},
    {item_name:'Admin zone: Accountant and other office staff — min 30 sqm (all intakes) [Sch XXXI #9]', category:'space', ncism_ref:'Sch XXXI #9'},
    {item_name:'Admin zone: Waiting lounge for visitors — min 15 sqm (all intakes) [Sch XXXI #10]', category:'space', ncism_ref:'Sch XXXI #10'},
    {item_name:'Admin zone: Residential Medical Officers room — min 30 sqm (60–100) / 45 sqm (150–200) [Sch XXXI #11]', category:'space', ncism_ref:'Sch XXXI #11'},
    {item_name:'Admin zone: Toilets — min 20 sqm (all intakes) [Sch XXXI #12]',      category:'space',      ncism_ref:'Sch XXXI #12'},
    {item_name:'Admin zone: Pantry — min 05 sqm (all intakes) [Sch XXXI #13]',       category:'space',      ncism_ref:'Sch XXXI #13'},
    {item_name:'Admin zone: Doctors lounge — min 30 sqm (60–100) / 40 sqm (150–200) [Sch XXXI #14]', category:'space', ncism_ref:'Sch XXXI #14'},
    {item_name:'Admin zone: Interns room — min 50 sqm (60–100) / 75 sqm (150) / 100 sqm (200) [Sch XXXI #15]', category:'space', ncism_ref:'Sch XXXI #15'},
    {item_name:'Admin zone: Staff Room — min 50 sqm (60–100) / 75 sqm (150) / 100 sqm (200) [Sch XXXI #16]', category:'space', ncism_ref:'Sch XXXI #16'},
    {item_name:'Admin zone: Meeting hall — min 50 sqm (60–100) / 75 sqm (150–200) [Sch XXXI #17]', category:'space', ncism_ref:'Sch XXXI #17'},
    {item_name:'Admin zone: Store — min 50 sqm (60) / 75 sqm (100) / 100 sqm (150) / 150 sqm (200) [Sch XXXI #18]', category:'space', ncism_ref:'Sch XXXI #18'},
  ],

  // ── PALHA-DIET CENTRE (§50(1)) ────────────────────────────────────────────
  palha_diet_centre:[
    // Staffing
    {item_name:'In-charge: BAMS with ≥3 years experience OR M.Sc. Ayurvedic Dietetics', category:'compliance', ncism_ref:'§50(1)(a)'},
    {item_name:'Trained cooks posted',                                                category:'compliance', ncism_ref:'§50(1)(b)'},
    {item_name:'Multi-tasking workers (MTW) posted',                                  category:'compliance', ncism_ref:'§50(1)(b)'},
    {item_name:'Periodic health check-ups for all kitchen/cooking staff',             category:'compliance', ncism_ref:'§50(1)(h)'},
    // Space
    {item_name:'Adequate storage with refrigeration (for perishable items)',          category:'space',      ncism_ref:'§50(1)(c)'},
    {item_name:'Cooking area and packing area',                                       category:'space',      ncism_ref:'§50(1)(c)'},
    {item_name:'Dining area (optional)',                                               category:'space',      ncism_ref:'§50(1)(c)'},
    {item_name:'Toilets for palha-diet in-charge, interns and other staff',          category:'space',      ncism_ref:'§50(1)(c)'},
    // Indent system (§50(1)(d–f)) — HMS feature
    {item_name:'Indent system for Palha-diet: wards issue indents to palha-diet section', category:'digital', ncism_ref:'§50(1)(d)'},
    {item_name:'Indent contains: diet/medicine name, quantity, time of supply, special instructions', category:'digital', ncism_ref:'§50(1)(e)'},
    {item_name:'Electronic directory / display of SOPs for available preparations',  category:'digital',    ncism_ref:'§50(1)(f)'},
    {item_name:'Instant medicine preparations: Swarasa, Kashaya, Ksheerapaka covered in indent system', category:'digital', ncism_ref:'§50(1)(d)'},
    // Raw materials (§50(1)(g))
    {item_name:'Fresh herb supply arrangement for Swarasa, Kalka, Kashaya preparation', category:'equipment', ncism_ref:'§50(1)(g)'},
    {item_name:'COGI-certified equipment preferred for diet centre procurement (§47(m))', category:'compliance', ncism_ref:'§47(m)'},
  ],

  // ── SERVICES ZONE (§50) ───────────────────────────────────────────────────
  services_zone:[
    // Canteen (§50(2))
    {item_name:'Common canteen (if hospital and college on same campus)',              category:'space',      ncism_ref:'§50(2)(a)'},
    {item_name:'Separate hospital canteen (if hospital on separate campus)',          category:'space',      ncism_ref:'§50(2)(a)'},
    {item_name:'Separate seating sections: consultants/faculty | interns/students | nurses | other staff', category:'space', ncism_ref:'§50(2)(b)'},
    {item_name:'Adequate total seating capacity in canteen',                          category:'space',      ncism_ref:'§50(2)(b)'},
    // Mortuary (§50(3))
    {item_name:'Mortuary with cold storage OR MOU with medical establishment having mortuary facility', category:'compliance', ncism_ref:'§50(3)'},
    // Ambulance (§50(4))
    {item_name:'Own ambulance service (24 hours/day) OR MOU with ambulance service',  category:'compliance', ncism_ref:'§50(4)'},
    {item_name:'Ambulance available 24×7 including holidays',                         category:'compliance', ncism_ref:'§50(4)'},
    // BMW (§50(5)) — Biomedical Waste Management Rule 2016
    {item_name:'BMW Management system compliant with Biomedical Waste Management Rules 2016', category:'compliance', ncism_ref:'§50(5)'},
    {item_name:'Own biomedical waste disposal system OR MOU with authorised BMW management agency', category:'compliance', ncism_ref:'§50(5)'},
    {item_name:'BMW segregation: colour-coded bins at all points of waste generation', category:'equipment',  ncism_ref:'§50(5)'},
    {item_name:'BMW treatment facility (autoclave / incinerator) or authorised collection', category:'equipment', ncism_ref:'§50(5)'},
    // Laundry (§50(6))
    {item_name:'Linen satisfies two basic standards: cleanliness and disinfection',   category:'compliance', ncism_ref:'§50(6)(a)'},
    {item_name:'Facilities for washing, drying, pressing, storage of soiled and cleaned linen', category:'space', ncism_ref:'§50(6)(b)'},
    {item_name:'Laundry equipment housed within campus',                              category:'space',      ncism_ref:'§50(6)(b)'},
    {item_name:'Laundry outsourcing (if any) under overall supervision of Hospital Administrator', category:'compliance', ncism_ref:'§50(6)(c)'},
    // Housekeeping (§50(7))
    {item_name:'Adequate housekeeping staff for college, hospital and campus units',  category:'compliance', ncism_ref:'§50(7)(a)'},
    {item_name:'Housekeeping on contract basis or through registered outsourcing agencies', category:'compliance', ncism_ref:'§50(7)(b)'},
    // Security (§50(9))
    {item_name:'Trained security personnel at main entrance of Institute',            category:'compliance', ncism_ref:'§50(9)(a)(b)'},
    {item_name:'Security posts: all entrances and exits of college and hospital',     category:'compliance', ncism_ref:'§50(9)(b)'},
    {item_name:'Security post: entrance of teaching pharmacy',                        category:'compliance', ncism_ref:'§50(9)(b)'},
    {item_name:'Security post: entrances of hostels',                                 category:'compliance', ncism_ref:'§50(9)(b)'},
    {item_name:'Security post: library entrance',                                     category:'compliance', ncism_ref:'§50(9)(b)'},
    {item_name:'Security services may be outsourced through registered security agencies', category:'compliance', ncism_ref:'§50(9)(c)'},
    // Gas Supply (§50(11))
    {item_name:'Fixed cylinders for pipe gas supply appropriately placed',            category:'equipment',  ncism_ref:'§50(11)(a)'},
    {item_name:'Portable cylinders available as backup',                              category:'equipment',  ncism_ref:'§50(11)(a)'},
    {item_name:'Gas pipelines periodically maintained — maintenance record maintained', category:'digital',  ncism_ref:'§50(11)(b)'},
    {item_name:'Proper refilling or replacement system for uninterrupted gas supply', category:'compliance', ncism_ref:'§50(11)(b)'},
  ],

  // ── CSSD — CENTRAL STERILISATION UNIT (§50(8)) ───────────────────────────
  cssd:[
    {item_name:'Independent central sterilisation unit (CSSD) covering: OT, casualty, labour room, labs, OPD procedure rooms, IPD ward procedure rooms', category:'space', ncism_ref:'§50(8)(a)'},
    {item_name:'Separate loading end (dirty) and unloading end (clean/sterile)',      category:'space',      ncism_ref:'§50(8)(b)'},
    {item_name:'Sterile racks for storing sterilised packs',                          category:'equipment',  ncism_ref:'§50(8)(b)'},
    {item_name:'Packaging machine for wrapping sterile items',                        category:'equipment',  ncism_ref:'§50(8)(b)'},
    {item_name:'Instruments cleaning machine (ultrasonic cleaner / washer-disinfector)', category:'equipment', ncism_ref:'§50(8)(b)'},
    {item_name:'Steriliser / Autoclave (gravity + vacuum cycle)',                     category:'equipment',  ncism_ref:'§50(8)(b)'},
    {item_name:'Pass box between clean and dirty zones',                              category:'equipment',  ncism_ref:'§50(8)(b)'},
    {item_name:'Trays and instrument containers for dispatch to OT/wards',            category:'equipment',  ncism_ref:'§50(8)(b)'},
    {item_name:'CSSD register / tracking system in HMIS for sterile pack issue and return', category:'digital', ncism_ref:'§50(8)'},
    {item_name:'CSSD in-charge and trained sterilisation technician posted',          category:'compliance', ncism_ref:'§50(8)'},
    {item_name:'Sterilisation cycle records maintained with Bowie-Dick / biological indicator tests', category:'compliance', ncism_ref:'§50(8)'},
  ],

  // ── MAINTENANCE CELL (§50(10)) ────────────────────────────────────────────
  maintenance_cell:[
    {item_name:'Maintenance cell established for college and hospital',               category:'compliance', ncism_ref:'§50(10)(a)'},
    {item_name:'Common maintenance cell (if same campus) OR separate hospital maintenance cell', category:'compliance', ncism_ref:'§50(10)(a)'},
    {item_name:'Civil maintenance: building repairs, walls, flooring, roofing',       category:'compliance', ncism_ref:'§50(10)(b)'},
    {item_name:'Electrical maintenance: wiring, switchgear, power backup, lighting', category:'compliance', ncism_ref:'§50(10)(b)'},
    {item_name:'Plumbing and sanitation maintenance',                                 category:'compliance', ncism_ref:'§50(10)(b)'},
    {item_name:'Carpentry and furniture maintenance',                                 category:'compliance', ncism_ref:'§50(10)(b)'},
    {item_name:'Mechanical maintenance: generators, lifts, pumps',                   category:'compliance', ncism_ref:'§50(10)(b)'},
    {item_name:'Water supply and drainage maintenance',                               category:'compliance', ncism_ref:'§50(10)(b)'},
    {item_name:'Waste management systems maintenance',                                category:'compliance', ncism_ref:'§50(10)(b)'},
    {item_name:'Air-conditioning and refrigeration equipment maintenance',            category:'compliance', ncism_ref:'§50(10)(b)'},
    {item_name:'Fixed space for maintenance workshop and equipment storage',          category:'space',      ncism_ref:'§50(10)(c)'},
    {item_name:'Qualified maintenance engineer / supervisor — appointed or outsourced', category:'compliance', ncism_ref:'§50(10)(c)'},
    {item_name:'Preventive maintenance schedule documented and followed',             category:'digital',    ncism_ref:'§50(10)'},
  ],

  // ── PHOTOGRAPHY & VIDEOGRAPHY SECTION (§50(12)) ───────────────────────────
  photography_section:[
    {item_name:'Photography and videography section established',                     category:'space',      ncism_ref:'§50(12)(a)'},
    {item_name:'Facility for documenting typical and atypical clinical presentations', category:'compliance', ncism_ref:'§50(12)(a)'},
    {item_name:'Clinical success stories documentation for academic and research purpose', category:'compliance', ncism_ref:'§50(12)(a)'},
    {item_name:'Green backdrop (standard photography background)',                    category:'equipment',  ncism_ref:'§50(12)(b)'},
    {item_name:'Suitable lighting system for clinical photography',                   category:'equipment',  ncism_ref:'§50(12)(b)'},
    {item_name:'Camera (digital SLR / mirrorless)',                                   category:'equipment',  ncism_ref:'§50(12)(b)'},
    {item_name:'Video camera for clinical documentation',                             category:'equipment',  ncism_ref:'§50(12)(b)'},
    {item_name:'Audio recording system',                                              category:'equipment',  ncism_ref:'§50(12)(b)'},
    {item_name:'Audio-video editing facility (computer + editing software)',          category:'equipment',  ncism_ref:'§50(12)(b)'},
    {item_name:'Patient consent obtained before all clinical photography/videography', category:'compliance', ncism_ref:'§50(12)'},
    {item_name:'Clinical media archive maintained (with patient anonymisation for academic use)', category:'digital', ncism_ref:'§50(12)'},
  ],

  // ── HUMAN RESOURCES — §51 COMPLIANCE ─────────────────────────────────────
  human_resources_admin:[
    // §51(1) Medical Director
    {item_name:'Medical Director = Dean / Principal / Director (as designated) — order in writing', category:'compliance', ncism_ref:'§51(1)'},
    {item_name:'All attached teaching hospitals under academic, administrative and disciplinary control of Medical Director', category:'compliance', ncism_ref:'§51(1)'},
    // §51(2) Medical Superintendent
    {item_name:'MS qualification: PG in Kayachikitsa/PK/Shalya/Shalakya/Prasuti-Streeroga/Kaumarabhritya/Agada/Manasaroga-Rasayana-Vajikarana + 10 years experience (≥3 years as HOD/Deputy MS/Vice Principal)', category:'compliance', ncism_ref:'§51(2)(a)'},
    {item_name:'OR: MS qualification — BAMS + MBA (Hospital Administration) + 10 years as Deputy MS / Hospital Administrator in NABH-accredited multi-speciality hospital', category:'compliance', ncism_ref:'§51(2)(a)'},
    {item_name:'Medical Superintendent is full-time regular staff — NOT concurrently teaching staff of any department', category:'compliance', ncism_ref:'§51(2)(b)'},
    {item_name:'Medical Superintendent reports to and under supervision of Medical Director', category:'compliance', ncism_ref:'§51(2)(c)'},
    // §51(3) Deputy Medical Superintendent
    {item_name:'Deputy MS qualification: PG in Kayachikitsa/PK/Shalya/Shalakya/Prasuti-Streeroga/Kaumarabhritya/Agada/Manasaroga-Rasayana-Vajikarana; OR BAMS + MBA (Hospital Administration) as Deputy MS', category:'compliance', ncism_ref:'§51(3)(a)'},
    {item_name:'Deputy MS shall NOT be concurrently teaching staff of any department', category:'compliance', ncism_ref:'§51(3)(b)'},
    {item_name:'Deputy MS appointed/deputed from health services shall report to Medical Director', category:'compliance', ncism_ref:'§51(3)(c)'},
    // §51(4) Administrator
    {item_name:'Administrator qualification: MBA in Human Resource Management OR Operations Management OR Health Care Management', category:'compliance', ncism_ref:'§51(4)(a)'},
    {item_name:'Administrator works under supervision of Medical Superintendent', category:'compliance', ncism_ref:'§51(4)(a)'},
    {item_name:'Administrator is administrative head of: canteen, ambulance, BMW management, laundry, housekeeping, security, maintenance cell', category:'compliance', ncism_ref:'§51(4)(b)'},
    // §51(5) RMO / EMO / GDMO
    {item_name:'RMO/EMO/GDMO qualification: BAMS (Bachelor of Ayurvedic Medicine and Surgery) or MBBS', category:'compliance', ncism_ref:'§51(5)(a)'},
    {item_name:'RMO/EMO/GDMO attends Emergency OPD (Atyayika) duty ROUND THE CLOCK', category:'compliance', ncism_ref:'§51(5)(b)'},
    {item_name:'RMO/EMO/GDMO also attends emergencies in labour theatre and IPD wards', category:'compliance', ncism_ref:'§51(5)(b)'},
    {item_name:'RMO/EMO/GDMO executes emergency management in consultation with specialty consultants', category:'compliance', ncism_ref:'§51(5)(c)'},
    {item_name:'RMO/EMO/GDMO also performs night duties', category:'compliance', ncism_ref:'§51(5)(d)'},
    {item_name:'24×7 duty roster for RMO/EMO/GDMO — no gap in coverage', category:'digital', ncism_ref:'§51(5)'},
    // §51(6) Physiotherapist
    {item_name:'Physiotherapist qualification: Bachelor of Physiotherapy (BPT) or Master of Physiotherapy (MPT)', category:'compliance', ncism_ref:'§51(6)'},
    // §51(7) Matron
    {item_name:'Matron qualification: B.Sc. Nursing with 10 years experience OR GNM with 12 years experience registered with Nursing Council or Ayurveda Nursing (≥3 years) with 10 years Ayurveda hospital experience', category:'compliance', ncism_ref:'§51(7)'},
    // §51(8) Assistant Matron
    {item_name:'Assistant Matron qualification: B.Sc. Nursing with 5 years experience OR GNM with 8 years experience registered with Nursing Council or Ayurveda Nursing (≥3 years) with 5 years Ayurveda hospital experience', category:'compliance', ncism_ref:'§51(8)'},
    // General HR records
    {item_name:'All administrative and clinical appointments on record with qualification certificates', category:'digital', ncism_ref:'§51'},
    {item_name:'Staff appointment letters, joining reports, and service records maintained in HMIS', category:'digital', ncism_ref:'§51'},
    {item_name:'Staff qualifications verified and filed — NCISM inspection-ready', category:'compliance', ncism_ref:'§51'},
    // §51(9) Nursing staff
    {item_name:'Nursing staff qualification: B.Sc. Nursing OR GNM registered with Nursing Council OR Ayurveda Nursing Degree/Diploma (≥3 years, recognised University)', category:'compliance', ncism_ref:'§51(9)'},
    // §51(10) Lab Technician
    {item_name:'Laboratory Technician qualification: Diploma or Degree in Medical Laboratory Technology (DMLT/BMLT)', category:'compliance', ncism_ref:'§51(10)'},
    // §51(11) Pharmacist
    {item_name:'Pharmacist qualification: Diploma/Certificate in Ayurveda Pharmacy (recognised institution) OR 12th standard pass + training in Ayurveda Pharmacy/dispensary/drug store', category:'compliance', ncism_ref:'§51(11)'},
    // §51(12) Modern Medical Specialist Consultant
    {item_name:'Modern Medical Specialist Consultants engaged as required — PG/specialist qualification; full-time/part-time/contract basis permitted', category:'compliance', ncism_ref:'§51(12)'},
    {item_name:'Specialist consultant contracts/engagement letters on file for each consultant', category:'digital', ncism_ref:'§51(12)'},
    // §51(13) General staff
    {item_name:'All other hospital staff qualifications as per Schedule XX', category:'compliance', ncism_ref:'§51(13)'},
    {item_name:'Preference given to MSDE (Ministry of Skill Development and Entrepreneurship) trained skilled professionals in appointments', category:'compliance', ncism_ref:'§51(13)'},
  ],

  // ── HOSPITAL AREA SUMMARY (MESAR UG 2024) ────────────────────────────────
  hospital_area_summary:[
    // MESAR UG Ayurveda Regulations 2024 — Minimum Constructed Area for Hospital Section (zone-wise)
    {item_name:'Reception and registration zone (incl. entrance lobby + circulation) — min 130 sqm (60) / 180 (100) / 230 (150) / 280 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024'},
    {item_name:'OPD zone total — min 500 sqm (60) / 605 (100) / 810 (150) / 1035 (200) [MESAR 2024]',  category:'space', ncism_ref:'MESAR 2024'},
    {item_name:'Diagnostic zone total — min 150 sqm (60) / 175 (100) / 200 (150) / 225 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024'},
    {item_name:'IPD Medical in-patients section total — min 780 sqm (60) / 1170 (100) / 1605 (150) / 2100 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024'},
    {item_name:'IPD Surgical in-patients section total — min 630 sqm (60) / 950 (100) / 1275 (150) / 1660 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024'},
    {item_name:'Panchakarma therapy section total — min 330 sqm (60) / 405 (100) / 590 (150) / 725 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024'},
    {item_name:'Surgical Therapy section total — min 520 sqm (60) / 640 (100) / 1050 (150) / 1185 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024'},
    {item_name:'Administrative zone (Hospital) total — min 500 sqm (60) / 525 (100) / 705 (150) / 860 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024'},
    // Schedule XXIV zone sub-totals
    {item_name:'Panchakarma therapy section TOTAL — min 330 sqm (60) / 405 (100) / 590 (150) / 725 (200) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV - PK Total'},
    {item_name:'Surgical Therapy Section TOTAL (Minor OT + Major OT + Anushastra + Labour + Prasuti + Garbhasanskara + Kriyakalpa + Physio + Yoga) — min 520 sqm (60) / 640 (100) / 1050 (150) / 1185 (200) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV - Surgical Therapy Total'},
    {item_name:'Procedural management zone TOTAL (PK + Surgical Therapy) — min 850 sqm (60) / 1045 (100) / 1640 (150) / 1910 (200) [Sch XXIV]', category:'space', ncism_ref:'Sch XXIV - Procedural Zone Total'},
    {item_name:'IPD zone TOTAL (Medical + Surgical) — min 1410 sqm (60) / 2120 (100) / 2880 (150) / 3760 (200) [Sch XXII]', category:'space', ncism_ref:'Sch XXII - IPD Total'},
    {item_name:'TOTAL Hospital Section — min 3540 sqm (60) / 4650 (100) / 6465 (150) / 8070 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024'},
    // Wi-fi Campus totals (College + Hospital combined)
    {item_name:'Wi-fi Campus TOTAL (College + Hospital) — min 10050 sqm (60) / 14815 (100) / 18800 (150) / 22520 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024 - Wi-fi Campus'},
    // Non Wi-fi Campus totals
    {item_name:'Non Wi-fi Campus TOTAL (College + Hospital) — min 10070 sqm (60) / 14835 (100) / 18820 (150) / 22540 (200) [MESAR 2024]', category:'space', ncism_ref:'MESAR 2024 - Non Wi-fi Campus'},
  ],
};

window.loadInfraSetup = async function(){
  const{data:depts}=await supabase.from('departments').select('id,name,category').eq('tenant_id',tenantId).order('name');
  const sel=document.getElementById('infra-dept-sel');
  sel.innerHTML='<option value="">— Select a Department —</option>'+
    (depts||[]).map(d=>`<option value="${d.id}" data-name="${_esc((d.name||'').toLowerCase())}">${_esc(d.name)}</option>`).join('');
};

window.loadInfra = async function(){
  const sel=document.getElementById('infra-dept-sel');
  const deptId=sel.value;
  if(!deptId)return;
  const deptName=(sel.options[sel.selectedIndex]?.dataset.name||'');
  const wrap=document.getElementById('infra-body');
  const progWrap=document.getElementById('infra-prog-wrap');
  wrap.innerHTML=`<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading checklist…</div></div>`;

  const templateKey=_infraKey(deptName);
  let{data:items}=await supabase.from('infrastructure_items').select('*').eq('tenant_id',tenantId).eq('department_id',deptId).order('display_order');

  if((!items||!items.length)&&templateKey&&NCISM_INFRA[templateKey]){
    const ins=NCISM_INFRA[templateKey].map((x,i)=>({...x,tenant_id:tenantId,department_id:deptId,display_order:i,is_present:false}));
    await supabase.from('infrastructure_items').insert(ins);
    const{data:seeded}=await supabase.from('infrastructure_items').select('*').eq('tenant_id',tenantId).eq('department_id',deptId).order('display_order');
    items=seeded;
  }

  if(!items?.length){
    progWrap.style.display='none';
    wrap.innerHTML=`<div class="empty"><div class="empty-ico">🏗️</div><div class="empty-ttl">No checklist items yet</div><div class="empty-bod">NCISM items will appear here as you add each department's requirements.</div></div>`;
    return;
  }

  const total=items.length, present=items.filter(i=>i.is_present).length, pct=Math.round(present/total*100);
  progWrap.style.display='';
  document.getElementById('prog-lbl').textContent=`${present} / ${total} items present`;
  document.getElementById('prog-bar').style.width=pct+'%';
  document.getElementById('prog-pct').textContent=pct+'%';

  const catOrder=['space','equipment','digital','compliance'];
  const catLabels={space:'Space & Area',equipment:'Equipment & Facilities',digital:'Digital & HMIS',compliance:'Compliance & Staffing'};
  const grouped={};
  items.forEach(x=>{const c=x.category||'equipment';if(!grouped[c])grouped[c]=[];grouped[c].push(x);});

  wrap.innerHTML=catOrder.filter(c=>grouped[c]).map(cat=>`
    <div class="cc" style="margin-bottom:16px">
      <div class="infra-group-hd">${catLabels[cat]||cat}</div>
      ${grouped[cat].map(item=>`<div class="infra-item">
        <input type="checkbox" class="infra-cb" id="cb-${item.id}" ${item.is_present?'checked':''} data-onchange="toggleInfra" data-onchange-a0="${_esc(item.id)}" data-onchange-a1="@checked"/>
        <div class="infra-text">
          <div class="infra-name">${_esc(item.item_name)}</div>
          ${item.ncism_ref?`<div class="infra-ref">${_esc(item.ncism_ref)}</div>`:''}
        </div>
        <span class="infra-cat ${cat}">${(catLabels[cat]||cat).split(' ')[0]}</span>
      </div>`).join('')}
    </div>`).join('');
};

window.toggleInfra = async function(id, isPresent){
  const{error}=await supabase.from('infrastructure_items').update({is_present:isPresent,updated_by:profile.id,updated_at:new Date().toISOString()}).eq('id',id).eq('tenant_id',tenantId);
  if(error){_toast(safeErrorMessage(error,'Could not save infrastructure item.'),true);return;}
  const cbs=document.querySelectorAll('.infra-cb');
  const tot=cbs.length, pres=[...cbs].filter(c=>c.checked).length, pct=Math.round(pres/tot*100);
  document.getElementById('prog-lbl').textContent=`${pres} / ${tot} items present`;
  document.getElementById('prog-bar').style.width=pct+'%';
  document.getElementById('prog-pct').textContent=pct+'%';
  _toast(isPresent?'✓ Marked as present':'Marked absent');
};

function _infraKey(name){
  if(name.includes('reception')||name.includes('registration'))return 'reception';
  if(name.includes('screening'))return 'screening_opd';
  if(name.includes('emergency')||name.includes('atyayika'))return 'emergency_opd';
  if(name.includes('preventive')||name.includes('swasthya')||name.includes('lifestyle'))return 'preventive_opd';
  if(name.includes('kayachikitsa')||name.includes('internal medicine')||name.includes('general opd'))return 'kayachikitsa_opd';
  if(name.includes('panchakarma')||name.includes('pk opd')||name.includes('therapeutic'))return 'panchakarma_opd';
  if(name.includes('shalya')||name.includes('surgical'))return 'shalya_opd';
  if(name.includes('netra')||name.includes('ophthalmology')||name.includes('eye'))return 'shalakya_netra_opd';
  if(name.includes('karna')||name.includes('naasa')||name.includes('mukha')||name.includes('ent')||name.includes('oto'))return 'shalakya_ent_opd';
  if(name.includes('prasuti')||name.includes('streeroga')||name.includes('obstetric')||name.includes('gynaec'))return 'prasuti_streeroga_opd';
  if(name.includes('kaumar')||name.includes('paediatric')||name.includes('pediatric')||name.includes('child'))return 'kaumarabhritya_opd';
  if(name.includes('visha')||name.includes('agada')||name.includes('poison')||name.includes('toxicol'))return 'agadatantra_opd';
  if(name.includes('manovaha')||name.includes('manasa')||name.includes('psychiatry')||name.includes('mental'))return 'manovaha_opd';
  if(name.includes('clinic')||name.includes('specialty')||name.includes('special opd'))return 'specialty_clinic';
  if(name.includes('tele')||name.includes('online')||name.includes('virtual'))return 'teleconsultation_opd';
  if(name.includes('pharmacy')||name.includes('dispensary')||name.includes('drug store')||name.includes('aushadha'))return 'pharmacy_dispensary';
  if(name.includes('diagnostic')||name.includes('laboratory')||name.includes('lab')||name.includes('roganidana'))return 'diagnostic_zone';
  if(name.includes('ipd ward')||name.includes('general ward')||name.includes('male ward')||name.includes('female ward')||name.includes('inpatient ward'))return 'ipd_ward';
  if(name.includes('nursing zone')||name.includes('nursing station')||name.includes('nurses station'))return 'nursing_zone';
  if(name.includes('operation theatre')||name.includes('ot ')||name.includes('surgical suite')||name.includes('operating room'))return 'operation_theatre';
  if(name.includes('anushastra')||name.includes('ksharakarma')||name.includes('agnikarma')||name.includes('raktamokshana unit')||name.includes('pain management unit'))return 'anushastra_karma';
  if(name.includes('labour room')||name.includes('labor room')||name.includes('delivery room')||name.includes('birthing'))return 'labour_room';
  if(name.includes('atyayika icu')||name.includes('intensive care unit')||name.includes('icu ward')||name.includes('atyayika ward'))return 'atyayika_icu';
  if(name.includes('garbhasamskara')||name.includes('prenatal class')||name.includes('antenatal class')||name.includes('garbha'))return 'garbhasamskara';
  if(name.includes('nicu')||name.includes('neonatal intensive')||name.includes('newborn intensive'))return 'nicu';
  if(name.includes('kriyakalpa')||name.includes('netra kriya')||name.includes('karna kriya')||name.includes('shalakya therapy'))return 'kriyakalpa';
  if(name.includes('physio')||name.includes('rehabilitation')||name.includes('physiotherapy'))return 'physiotherapy';
  if(name.includes('yoga')||name.includes('pranayama')||name.includes('yoga section'))return 'yoga_section';
  if(name.includes('pharmacovigilance')||name.includes('pv cell')||name.includes('adr cell')||name.includes('drug safety'))return 'pharmacovigilance_cell';
  if(name.includes('administrative zone')||name.includes('admin zone')||name.includes('medical superintendent office')||name.includes('biometric'))return 'administrative_zone';
  if(name.includes('palha')||name.includes('diet centre')||name.includes('therapeutic diet')||name.includes('swarasa centre'))return 'palha_diet_centre';
  if(name.includes('services zone')||name.includes('canteen')||name.includes('mortuary')||name.includes('ambulance bay')||name.includes('housekeeping'))return 'services_zone';
  if(name.includes('cssd')||name.includes('central steril')||name.includes('sterilisation unit')||name.includes('sterilization unit'))return 'cssd';
  if(name.includes('maintenance cell')||name.includes('maintenance unit')||name.includes('engineering maintenance'))return 'maintenance_cell';
  if(name.includes('photography')||name.includes('videography')||name.includes('clinical media'))return 'photography_section';
  if(name.includes('human resources')||name.includes('hr compliance')||name.includes('medical director office'))return 'human_resources_admin';
  if(name.includes('library')||name.includes('academic resource'))return 'library';
  if(name.includes('hostel')||name.includes('dormitory')||name.includes('residential'))return 'hostel';
  if(name.includes('classroom')||name.includes('clinical class')||name.includes('seminar room')||name.includes('tutorial room'))return 'clinical_classroom';
  if(name.includes('hospital area')||name.includes('area summary')||name.includes('mesar')||name.includes('campus area'))return 'hospital_area_summary';
  return null;
}

// ════════════════════════════════════════════════
// SECTION 5 — MONTHLY REPORT
// ════════════════════════════════════════════════
window.initMonthlyReport = function() {
  const now = new Date();
  const ySel = document.getElementById('mr-year');
  if (!ySel.options.length) {
    for (let y = now.getFullYear(); y >= 2024; y--) {
      const o = document.createElement('option'); o.value = y; o.textContent = y; ySel.appendChild(o);
    }
  }
  // Default to previous month
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  document.getElementById('mr-month').value = prev.getMonth() + 1;
  ySel.value = prev.getFullYear();
};

let _mrData = null;

window.loadMonthlyReport = async function() {
  const m = parseInt(document.getElementById('mr-month').value);
  const y = parseInt(document.getElementById('mr-year').value);
  const start = istDayStartUTC(`${y}-${String(m).padStart(2, '0')}-01`);   // IST month start (TODO §59)
  const end   = new Date(monthEndStr(`${y}-${String(m).padStart(2, '0')}`) + 'T23:59:59.999+05:30').toISOString();   // IST month end
  const monthLabel = new Date(y, m - 1, 1).toLocaleDateString('en-IN', {month:'long', year:'numeric'}); // ist-ok: local calendar date, same day everywhere

  const body = document.getElementById('mr-body');
  body.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Generating report…</div></div>';
  document.getElementById('mr-csv-btn').style.display = 'none';

  const [visRes, ipdRes, bedRes, deptRes, billRes, pkRes, labRes, imgRes, tRow, actRes, opdRes, ncismTotal] = await Promise.all([
    fetchAllRows(() => supabase.from('visits').select('id,status,opd_id,created_at').eq('tenant_id',tenantId).eq(OPD_ATTENDANCE_FIELD, true).gte('created_at',start).lte('created_at',end)),   /* Session 363 (owner Q8) + 409g (U8): a walk-in lab patient or an admission's visit is not an OPD attendance */
    fetchAllRows(() => supabase.from('ipd_admissions').select('id,department_id,status,admitted_at,discharged_at').eq('tenant_id',tenantId).gte('admitted_at',start).lte('admitted_at',end)),
    supabase.from('beds').select('id,department_id,status').eq('tenant_id',tenantId),
    supabase.from('departments').select('id,name,ncism_code').eq('tenant_id',tenantId).eq('is_active',true).order('name'),
    fetchAllRows(() => supabase.from('bills').select('id,final_amount,status,bill_type,payer_type,document_status,payment_mode,payment_method,created_at').eq('tenant_id',tenantId).gte('created_at',start).lte('created_at',end)),
    fetchAllRows(() => supabase.from('pk_therapy_sessions').select('id,status,therapy_name').eq('tenant_id',tenantId).gte('created_at',start).lte('created_at',end)),   /* 399d-P (owner 6 Dec): an error stops the report (T23), never 0 */
    fetchAllRows(() => supabase.from('lab_orders').select('id,priority').eq('tenant_id',tenantId).gte('created_at',start).lte('created_at',end)),
    fetchAllRows(() => supabase.from('imaging_orders').select('id,modality').eq('tenant_id',tenantId).gte('created_at',start).lte('created_at',end)),
    supabase.from('tenants').select('name,ug_intake,opd_daily_target').eq('id',tenantId).single(),   /* 399d-P (T25): + name for the header */
    // Session 344a: returns by RETURN date and money by receipt date (a closed month never changes)
    supabase.rpc('finance_activity', { p_from: `${y}-${String(m).padStart(2, '0')}-01`, p_to: monthEndStr(`${y}-${String(m).padStart(2, '0')}`) }),
    // Session 399a (V-1): every OPD of the organisation (a past month may name one switched off since) -- a visit carries its OPD, not a department
    supabase.from('opds').select('id,ncism_code').eq('tenant_id',tenantId),
    // 399d-P (T24): the month's OPD total = the ONE NCISM count (ncism_opd_daily), as the SDF
    _ncismOpdTotal(`${y}-${String(m).padStart(2, '0')}-01`, monthEndStr(`${y}-${String(m).padStart(2, '0')}`)),
  ]);

  // 399d-P (T23): a failed read stops the report -- no partial report with 0 / ₹0 figures, no Export
  const failed = [['visits', visRes], ['admissions', ipdRes], ['beds', bedRes], ['departments', deptRes], ['bills', billRes],
    ['the organisation', tRow], ['returns and receipts', actRes], ['OPDs', opdRes],
    ['Panchakarma sessions', pkRes], ['lab orders', labRes], ['imaging orders', imgRes]].filter(([, r]) => r?.error);
  if (failed.length || ncismTotal === null) {
    _mrData = null;
    const why = failed.length ? failed.map(([n, r]) => `${n} (${safeErrorMessage(r.error, 'could not load')})`).join(', ') : 'the NCISM OPD count (could not load)';
    body.replaceChildren(Object.assign(document.createElement('div'), { className: 'empty', textContent: `The report could not be generated: ${why}. No figure is shown — try again.` }));
    body.firstChild.setAttribute('data-report-failed', '1');
    return;
  }

  const visits  = visRes.data  || [];
  const ipds    = ipdRes.data  || [];
  const beds    = bedRes.data  || [];
  const depts   = deptRes.data || [];
  const bills   = billRes.data || [];
  const pk      = pkRes.data   || [];
  const labs    = labRes.data  || [];
  const imgs    = imgRes.data  || [];
  const tenant  = tRow.data;
  const ugIntake = tenant?.ug_intake || 0;
  const dailyTgt = tenant?.opd_daily_target || (ugIntake * 2) || 0;

  // Working days in month
  const daysInMonth = new Date(y, m, 0).getDate();
  let workingDays = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const dow = new Date(y, m-1, d).getDay();
    if (dow !== 0) workingDays++; // exclude Sundays
  }

  // OPD by department
  // Session 399a (V-1, demo audit 4 Dec 2026): a visit names its OPD, so it was looked up among DEPARTMENT ids and every department showed 0.
  // An OPD belongs to the department with the same NCISM code; a visit of an OPD with no such department (no code, or a code no department
  // has) is counted in "Other OPDs" so the rows still add up to the total.
  const opdByDept = {};
  depts.forEach(d => { opdByDept[d.id] = 0; });
  const deptByCode = {};
  depts.forEach(d => { if (d.ncism_code && !deptByCode[d.ncism_code]) deptByCode[d.ncism_code] = d.id; });
  const deptOfOpd = {};
  (opdRes.data || []).forEach(o => { if (o.ncism_code && deptByCode[o.ncism_code]) deptOfOpd[o.id] = deptByCode[o.ncism_code]; });
  let opdOther = 0;
  visits.forEach(v => { const dId = deptOfOpd[v.opd_id]; if (dId) opdByDept[dId]++; else opdOther++; });

  // IPD by department
  const ipdByDept = {};
  depts.forEach(d => { ipdByDept[d.id] = {admissions:0, discharges:0, totalLos:0}; });
  ipds.forEach(a => {
    if (a.department_id && ipdByDept[a.department_id]) {
      ipdByDept[a.department_id].admissions++;
      if (a.discharged_at) {
        ipdByDept[a.department_id].discharges++;
        const los = (new Date(a.discharged_at) - new Date(a.admitted_at)) / 86400000;
        ipdByDept[a.department_id].totalLos += los;
      }
    }
  });

  // Bed occupancy
  const totalBeds = beds.length;
  const occupiedBeds = beds.filter(b => b.status === 'occupied').length;
  const occPct = totalBeds > 0 ? Math.round(occupiedBeds / totalBeds * 100) : 0;

  // Finance
  // Session 344a: Gross (bills of the month at their original amount) / Returns (completed in the month) / Net; Collected =
  // receipts - refunds of the month (+ bills paid before receipts existed)
  const finM = summarisePeriod(bills, actRes.data || { returns: [], receipts: [], legacy_collected: {} });
  const totalBilled = finM.gross, totalReturns = finM.returns, totalNet = finM.net, totalCollected = finM.collected;

  // Summary -- 399d-P (T24): the NCISM count (patients seen), not visit rows; the department lines below stay visit rows, labelled so
  const totalOPD = ncismTotal;
  const totalVisits = visits.length;
  const avgOPD = workingDays > 0 ? (totalOPD / workingDays).toFixed(1) : 0;
  const pkCompleted = pk.filter(s => s.status === 'completed').length;
  const labUrgent = labs.filter(l => l.priority === 'urgent').length;
  const imgTotal = imgs.length;

  const orgName = (tenant?.name || '').trim();   // 399d-P (T25): the name, never the organisation's ID
  _mrData = { monthLabel, y, m, orgName, totalOPD, totalVisits, avgOPD, dailyTgt, workingDays, totalBeds, occPct,
    ipds, depts, opdByDept, opdOther, ipdByDept, bills, pkCompleted, labs, imgs, labUrgent, imgTotal,
    totalBilled, totalReturns, totalNet, totalCollected };

  const oppctCls = totalOPD/(dailyTgt*workingDays||1)*100 >= 80 ? '#2d7a4f' : totalOPD/(dailyTgt*workingDays||1)*100 >= 50 ? '#c9902a' : '#c0392b';
  const occ30Cls = occPct >= 60 ? '#2d7a4f' : occPct >= 30 ? '#c9902a' : '#c0392b';

  body.innerHTML = `
  <div style="background:var(--green-deep);color:#fff;border-radius:var(--radius);padding:16px 22px;margin-bottom:20px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
    <div>
      <div style="font-family:'Cormorant Garamond',serif;font-size:20px;font-weight:600">NCISM Monthly Report — ${monthLabel}</div>
      <div style="font-size:12px;opacity:.7;margin-top:2px">${workingDays} working days · ${daysInMonth}-day month${orgName ? ' · Organisation: ' + _esc(orgName) : ''}</div>
    </div>
    <div style="font-size:11px;opacity:.6">Generated ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div>
  </div>

  <!-- Summary cards -->
  <div class="stats6" style="margin-bottom:20px">
    <div class="sc"><div class="sc-ico g">🏥</div><div class="sc-num" style="color:${oppctCls}">${totalOPD}</div><div class="sc-lbl">OPD patients seen (NCISM)</div><div class="sc-sub">Avg ${avgOPD}/day (target ${dailyTgt})</div></div>
    <div class="sc"><div class="sc-ico b">🛏️</div><div class="sc-num">${ipds.length}</div><div class="sc-lbl">IPD Admissions</div><div class="sc-sub">this month</div></div>
    <div class="sc"><div class="sc-ico p">📊</div><div class="sc-num" style="color:${occ30Cls}">${occPct}%</div><div class="sc-lbl">Bed Occupancy</div><div class="sc-sub">${occupiedBeds}/${totalBeds} beds (current)</div></div>
    <div class="sc"><div class="sc-ico gold">🌿</div><div class="sc-num">${pkCompleted}</div><div class="sc-lbl">PK Sessions Done</div><div class="sc-sub">therapy completed</div></div>
    <div class="sc"><div class="sc-ico b">🧪</div><div class="sc-num">${labs.length}</div><div class="sc-lbl">Lab Tests</div><div class="sc-sub">${labUrgent} urgent</div></div>
    <div class="sc"><div class="sc-ico g">₹</div><div class="sc-num">${_fmt(totalNet)}</div><div class="sc-lbl">Net Revenue</div><div class="sc-sub">Gross ${_fmt(totalBilled)} − Returns ${_fmt(totalReturns)} · Collected ${_fmt(totalCollected)}</div></div>
  </div>

  <!-- OPD by Dept -->
  <div class="cc" style="margin-bottom:16px">
    <div class="cc-hd"><span class="cc-title">OPD visits by department — ${monthLabel} <span style="font-size:12px;font-weight:400;color:var(--text-muted)">(visits by OPD — not the NCISM count)</span></span>
      ${dailyTgt > 0 ? `<span style="font-size:12px;color:var(--text-muted)">NCISM daily target: ${dailyTgt} | Monthly target: ${dailyTgt * workingDays}</span>` : ''}
    </div>
    <div class="tw"><table>
      <thead><tr><th>Department</th><th>NCISM Code</th><th>Total Visits</th><th>Avg/Day</th><th>% Attendance</th></tr></thead>
      <tbody>
        ${depts.map(d => {
          const cnt = opdByDept[d.id] || 0;
          const avg = workingDays > 0 ? (cnt/workingDays).toFixed(1) : '—';
          const pct = dailyTgt > 0 ? Math.round(cnt/(dailyTgt*workingDays)*100) : null;
          const cls = pct === null ? '' : pct >= 80 ? 'color:#2d7a4f;font-weight:600' : pct >= 50 ? 'color:#c9902a;font-weight:600' : 'color:#c0392b;font-weight:600';
          return `<tr>
            <td><strong>${_esc(d.name)}</strong></td>
            <td><span class="chip grey">${_esc(d.ncism_code||'—')}</span></td>
            <td>${cnt}</td>
            <td>${avg}</td>
            <td style="${cls}">${pct !== null ? pct + '%' : '—'}</td>
          </tr>`;
        }).join('')}
        ${opdOther > 0 ? `<tr>
            <td><strong>Other OPDs</strong> <span style="font-size:11px;color:var(--text-muted)">(not linked to a department)</span></td>
            <td><span class="chip grey">—</span></td>
            <td>${opdOther}</td>
            <td>${workingDays > 0 ? (opdOther/workingDays).toFixed(1) : '—'}</td>
            <td>—</td>
          </tr>` : ''}
        <tr style="background:#fafff8;font-weight:600">
          <td colspan="2">Total visits</td>
          <td>${totalVisits}</td>
          <td>${workingDays > 0 ? (totalVisits/workingDays).toFixed(1) : '—'}</td>
          <td>—</td>
        </tr>
        <tr style="background:#fafff8;font-weight:700">
          <td colspan="2">OPD patients seen (NCISM count)</td>
          <td>${totalOPD}</td>
          <td>${avgOPD}</td>
          <td style="color:${oppctCls}">${dailyTgt > 0 ? Math.round(totalOPD/(dailyTgt*workingDays)*100) + '%' : '—'}</td>
        </tr>
      </tbody>
    </table></div>
  </div>

  <!-- IPD by Dept -->
  <div class="cc" style="margin-bottom:16px">
    <div class="cc-hd"><span class="cc-title">IPD Activity by Department — ${monthLabel}</span></div>
    <div class="tw"><table>
      <thead><tr><th>Department</th><th>Admissions</th><th>Discharges</th><th>Avg LOS (days)</th><th>Current Beds</th><th>Occupancy</th></tr></thead>
      <tbody>
        ${depts.filter(d => (ipdByDept[d.id]?.admissions || 0) > 0 || beds.some(b => b.department_id === d.id)).map(d => {
          const s = ipdByDept[d.id] || {admissions:0, discharges:0, totalLos:0};
          const avgLos = s.discharges > 0 ? (s.totalLos/s.discharges).toFixed(1) : '—';
          const dBeds = beds.filter(b => b.department_id === d.id);
          const dOcc = dBeds.filter(b => b.status === 'occupied').length;
          const dOccPct = dBeds.length > 0 ? Math.round(dOcc/dBeds.length*100) : 0;
          const occCls = dOccPct >= 60 ? 'color:#2d7a4f' : dOccPct >= 30 ? 'color:#c9902a' : 'color:#c0392b';
          return `<tr>
            <td><strong>${_esc(d.name)}</strong></td>
            <td>${s.admissions}</td>
            <td>${s.discharges}</td>
            <td>${avgLos}</td>
            <td>${dBeds.length}</td>
            <td style="${occCls}">${dOccPct}% (${dOcc}/${dBeds.length})</td>
          </tr>`;
        }).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:20px">No IPD activity this month</td></tr>'}
        <tr style="background:#fafff8;font-weight:700">
          <td>TOTAL</td>
          <td>${ipds.length}</td>
          <td>${ipds.filter(a=>a.discharged_at).length}</td>
          <td>—</td>
          <td>${totalBeds}</td>
          <td style="color:${occ30Cls}">${occPct}%</td>
        </tr>
      </tbody>
    </table></div>
  </div>

  <!-- Clinical Procedures -->
  <div class="cc" style="margin-bottom:16px">
    <div class="cc-hd"><span class="cc-title">Clinical Procedures &amp; Diagnostics — ${monthLabel}</span></div>
    <div class="cc-pad">
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px">
        <div style="background:#f5faf7;border-radius:8px;padding:12px 16px">
          <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">PK Therapy Sessions</div>
          <div style="font-size:24px;font-weight:700;color:var(--green-deep);margin:4px 0">${pk.length}</div>
          <div style="font-size:11px;color:var(--text-mid)">${pkCompleted} completed · ${pk.filter(s=>s.status==='scheduled').length} scheduled</div>
        </div>
        <div style="background:#f0f4ff;border-radius:8px;padding:12px 16px">
          <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">Laboratory Tests</div>
          <div style="font-size:24px;font-weight:700;color:var(--blue);margin:4px 0">${labs.length}</div>
          <div style="font-size:11px;color:var(--text-mid)">${labUrgent} urgent · ${labs.filter(l=>l.priority==='routine').length} routine</div>
        </div>
        <div style="background:#fdf6e3;border-radius:8px;padding:12px 16px">
          <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">Imaging Orders</div>
          <div style="font-size:24px;font-weight:700;color:var(--gold);margin:4px 0">${imgs.length}</div>
          <div style="font-size:11px;color:var(--text-mid)">${imgs.filter(i=>i.modality==='X-ray').length} X-ray · ${imgs.filter(i=>i.modality==='USG').length} USG · ${imgs.filter(i=>i.modality==='ECG').length} ECG</div>
        </div>
        <div style="background:#fdf3f3;border-radius:8px;padding:12px 16px">
          <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">Revenue</div>
          <div style="font-size:24px;font-weight:700;color:var(--red);margin:4px 0">${_fmt(totalNet)}</div>
          <div style="font-size:11px;color:var(--text-mid)">Gross ${_fmt(totalBilled)} − Returns ${_fmt(totalReturns)} · Collected ${_fmt(totalCollected)} · ${bills.length} invoices</div>
        </div>
      </div>
    </div>
  </div>
  `;

  document.getElementById('mr-csv-btn').style.display = '';
};

window.exportMonthlyCSV = function() {
  if (!_mrData) return;
  const { monthLabel, orgName, totalOPD, totalVisits, avgOPD, dailyTgt, workingDays, ipds, depts, opdByDept, opdOther, ipdByDept,
    occPct, pkCompleted, labs, imgs, labUrgent, totalBilled, totalReturns, totalNet, totalCollected } = _mrData;

  const rows = [
    ['NCISM Monthly Report — ' + monthLabel],
    ...(orgName ? [['Organisation:', orgName]] : []),   // 399d-P (T25): the name, never the ID
    ['Generated:', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })],
    [''],
    ['SUMMARY'],
    ['OPD patients seen (NCISM count)', totalOPD],
    ['Average OPD/Day', avgOPD],
    ['NCISM Daily Target', dailyTgt],
    ['Working Days', workingDays],
    ['IPD Admissions', ipds.length],
    ['Bed Occupancy %', occPct + '%'],
    ['PK Therapy Sessions Completed', pkCompleted],
    ['Lab Tests', labs.length],
    ['Imaging Orders', imgs.length],
    ['Revenue Billed (gross)', totalBilled],
    ['Returns / cancellations', -totalReturns],
    ['Net Revenue', totalNet],
    ['Revenue Collected (receipts - refunds)', totalCollected],
    [''],
    ['OPD VISITS BY DEPARTMENT (visits by OPD - not the NCISM count)'],
    ['Department','NCISM Code','Total Visits','Avg/Day'],
    ...depts.map(d => [d.name, d.ncism_code||'—', opdByDept[d.id]||0,
      workingDays > 0 ? ((opdByDept[d.id]||0)/workingDays).toFixed(1) : '—']),
    ...(opdOther > 0 ? [['Other OPDs (not linked to a department)', '—', opdOther, workingDays > 0 ? (opdOther/workingDays).toFixed(1) : '—']] : []),
    ['Total visits', '', totalVisits, workingDays > 0 ? (totalVisits/workingDays).toFixed(1) : '—'],
    [''],
    ['IPD BY DEPARTMENT'],
    ['Department','Admissions','Discharges','Avg LOS'],
    ...depts.filter(d => (ipdByDept[d.id]?.admissions||0) > 0).map(d => {
      const s = ipdByDept[d.id]||{};
      return [d.name, s.admissions||0, s.discharges||0,
        s.discharges > 0 ? (s.totalLos/s.discharges).toFixed(1) : '—'];
    }),
  ];

  const csv = rows.map(r => Array.isArray(r) ? r.map(c => `"${String(c).replace(/"/g,'""')}"`).join(',') : `"${r}"`).join('\n');
  const a = document.createElement('a');
  a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
  a.download = `NCISM_Monthly_${monthLabel.replace(' ','_')}.csv`;
  a.click();
};

// (non-admin dashboard removed — non-admin roles are redirected on load)

async function _bootDashboard_REMOVED(){
  // placeholder to avoid reference errors during transition — safe to delete
  const h=new Date().getHours();
  document.getElementById('time-of-day').textContent=h<12?'morning':h<17?'afternoon':'evening';
  document.getElementById('user-name').textContent=(profile.full_name||'there').split(' ')[0];
  document.getElementById('today-date').textContent=new Date().toLocaleDateString('en-IN',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Asia/Kolkata'});
  document.getElementById('role-label').textContent=_roleLabel(role);
  if(role==='doctor') await _docDash();
  else if(['receptionist','nurse'].includes(role)) await _rxDash();
  else if(role==='pharmacist') await _pharmDash();
  else if(role==='accountant') await _accDash();
  else if(role==='lab_tech') await _labDash();
  else _defDash();
}

async function _docDash(){
  _bannerBtn('Open Queue','doctor.html');
  const[w,c,t]=await Promise.all([_count('visits',[['tenant_id',tenantId],['status','waiting']],true),_count('visits',[['tenant_id',tenantId],['status','completed']],true),_count('visits',[['tenant_id',tenantId]])]);
  _rStats([{icon:'⏳',iconClass:'red',number:w,label:'Waiting Now',sub:'in queue'},{icon:'✅',iconClass:'green',number:c,label:'Seen Today',sub:'done'},{icon:'📋',iconClass:'blue',number:t,label:'Total Visits',sub:'all time'},{icon:'📝',iconClass:'gold',number:'—',label:'Prescriptions',sub:'coming soon'}]);
  _rActions([{icon:'🩺',label:'Patient Queue',desc:'Start consultation',href:'doctor.html'},{icon:'📊',label:'Reports',desc:'Analytics',href:'reports.html'},{icon:'💊',label:'Inventory',desc:'Medicines',href:'inventory.html'},{icon:'🛏️',label:'IPD',desc:'In-patient',href:'ipd.html'}]);
  _rCard('🩺','Your patient queue is ready','Patients registered at reception will appear in your queue.','Open Queue','doctor.html');
}
async function _rxDash(){
  _bannerBtn('Register Patient','reception.html');
  const[r,w,p,c]=await Promise.all([_countToday('visits'),_count('visits',[['tenant_id',tenantId],['status','waiting']]),_count('bills',[['tenant_id',tenantId],['status','pending']]),_collectedToday()]);
  _rStats([{icon:'🏥',iconClass:'green',number:r,label:'Registered Today',sub:'checked in'},{icon:'⏳',iconClass:'red',number:w,label:'Waiting Now',sub:'in queue'},{icon:'📄',iconClass:'gold',number:p,label:'Pending Bills',sub:'awaiting payment'},{icon:'₹',iconClass:'blue',number:c===null?null:_fmt(c),label:'Collected Today',sub:'receipts − refunds'}]);
  _rActions([{icon:'➕',label:'New Patient',desc:'Register & queue',href:'reception.html'},{icon:'👁',label:'View Queue',desc:'Waiting patients',href:'doctor.html'},{icon:'📄',label:'Billing',desc:'Bills & payments',href:'reception.html'},{icon:'📊',label:'Today\'s Log',desc:'All visits',href:'reports.html'}]);
  _rCard('🏥','Reception is ready','Register new patients, manage the OPD queue, and collect payments.','Register a Patient','reception.html');
}
async function _pharmDash(){
  _bannerBtn('Open POS','dispensaryPOS.html');
  // Session 365a: the same server figures as pharmacy-dashboard.html (low stock PER MEDICINE, not per batch; the pharmacist's
  // sales -- finance_activity() refuses the pharmacist, so this tile used to show 0 -- reproduced in the 365 suite, G7)
  const today=istDate(new Date().toISOString());
  let pd=null;try{const{data,error}=await supabase.rpc('pharmacy_dashboard',{p_from:today,p_to:today});if(!error)pd=data;}catch{pd=null;}
  const low=pd?(pd.low_stock||[]).length:'—',net=pd?summarisePeriod(pd.sales?.bills||[],pd.sales?.activity||{},today).net:null;
  const exp30=pd?(pd.near_expiry?.d30?.batches||0):'—',grn=pd?(pd.purchases?.count||0):'—';
  _rStats([{icon:'⚠️',iconClass:'red',number:low,label:'Low Stock',sub:'medicines at / below reorder level'},{icon:'₹',iconClass:'gold',number:net===null?'—':_fmt(net),label:'Sales Today',sub:'net of returns'},{icon:'⏳',iconClass:'green',number:exp30,label:'Expiring ≤ 30 days',sub:'batches'},{icon:'🚚',iconClass:'blue',number:grn,label:'Purchases',sub:'GRNs today'}]);
  _rActions([{icon:'🛒',label:'POS',desc:'Dispense & bill',href:'dispensaryPOS.html'},{icon:'🚚',label:'Purchase',desc:'Receive stock (GRN)',href:'purchase.html'},{icon:'📦',label:'Inventory',desc:'Stock levels',href:'inventory.html'},{icon:'📊',label:'Pharmacy dashboard',desc:'Sales, stock, expiry',href:'pharmacy-dashboard.html'}]);
  _rCard('💊','Pharmacy is open','Dispense medicines, manage inventory, record purchases.','Open POS','dispensaryPOS.html');
}
async function _accDash(){
  _bannerBtn('View Reports','reports.html');
  const[r,p]=await Promise.all([_sumToday('bills','final_amount'),_count('bills',[['tenant_id',tenantId],['status','pending']])]);
  _rStats([{icon:'₹',iconClass:'gold',number:r===null?null:_fmt(r),label:'Revenue Today',sub:'collected'},{icon:'📄',iconClass:'red',number:p,label:'Pending Bills',sub:'awaiting'},{icon:'🚚',iconClass:'blue',number:'—',label:'Purchases',sub:'today'},{icon:'📊',iconClass:'green',number:'—',label:'Net Today',sub:'coming soon'}]);
  _rActions([{icon:'📊',label:'Reports',desc:'Full analytics',href:'reports.html'},{icon:'🚚',label:'Purchases',desc:'Ledger',href:'purchase.html'},{icon:'📄',label:'Billing',desc:'Invoices',href:'reception.html'},{icon:'💰',label:'Fee Admin',desc:'Fee structures',href:'fee-admin.html'}]);
  _rCard('📊','Accounts overview','Track daily revenue, manage purchase records, and generate financial reports.','Open Reports','reports.html');
}
async function _labDash(){
  _bannerBtn('View Reports','reports.html');
  _rStats([{icon:'🧪',iconClass:'blue',number:'—',label:'Tests Today',sub:'coming soon'},{icon:'✅',iconClass:'green',number:'—',label:'Completed',sub:''},{icon:'⏳',iconClass:'red',number:'—',label:'Pending',sub:''},{icon:'📊',iconClass:'gold',number:'—',label:'This Month',sub:''}]);
  _rActions([{icon:'📊',label:'Reports',desc:'Lab analytics',href:'reports.html'}]);
  _rCard('🧪','Lab module coming soon','Full lab management is under development.','Open Reports','reports.html');
}
function _defDash(){
  _rStats([{icon:'📚',iconClass:'blue',number:'—',label:'Modules',sub:''},{icon:'📝',iconClass:'green',number:'—',label:'Courses',sub:''},{icon:'✅',iconClass:'gold',number:'—',label:'Completed',sub:''},{icon:'🏆',iconClass:'red',number:'—',label:'Progress',sub:''}]);
  _rActions([{icon:'📚',label:'Study',desc:'Materials',href:'#'},{icon:'📝',label:'Practice',desc:'Case studies',href:'#'}]);
  _rCard('🌿','Welcome to AyurXpert','Your portal is being set up. Contact your administrator for access.',null,null);
}

function _bannerBtn(label,href){document.getElementById('banner-action').innerHTML=`<a href="${href}" class="btn-primary-action">${label} &rarr;</a>`;}
function _rStats(cards){document.getElementById('stats-grid').innerHTML=cards.map(c=>`<div class="stat-card"><div class="stat-header"><div class="stat-icon ${c.iconClass}">${c.icon}</div></div><div class="stat-number">${c.number??'—'}</div><div class="stat-label">${c.label}</div>${c.sub?`<div class="stat-sub">${c.sub}</div>`:''}</div>`).join('');}
function _rActions(a){document.getElementById('actions-grid').innerHTML=a.map(x=>`<a href="${x.href}" class="action-card"><div class="action-icon">${x.icon}</div><div class="action-label">${x.label}</div><div class="action-desc">${x.desc}</div></a>`).join('');}
function _rCard(icon,title,body,btnLabel,btnHref){document.getElementById('main-section').innerHTML=`<div class="content-card"><div class="empty" style="padding:48px 24px"><div class="empty-ico">${icon}</div><div class="empty-ttl" style="font-size:17px">${title}</div><div class="empty-bod" style="max-width:360px;margin:8px auto 0">${body}</div>${btnLabel?`<a href="${btnHref}" class="btn-approve" style="display:inline-block;margin-top:20px;text-decoration:none">${btnLabel}</a>`:''}</div></div>`;}

// ════════════════════════════════════════════════
// SHARED HELPERS
// ════════════════════════════════════════════════
async function _count(table,filters=[],dateFilter=false,extra=null){
  try{
    let q=supabase.from(table).select('*',{count:'exact',head:true});
    filters.forEach(([c,v])=>{q=q.eq(c,v);});
    if(dateFilter)q=q.gte('created_at',todayStart).lte('created_at',todayEnd);
    if(extra){const[c,op,v]=extra;if(op==='lte')q=q.lte(c,v);}
    // 399d-P (T23): a failed read is null (the tile shows "—" / "could not load"), never a 0 that looks like real data
    const{count,error}=await q; if(error) return null; return count??0;
  }catch{return null;}
}
async function _countToday(table){return _count(table,[['tenant_id',tenantId]],true);}
async function _sumToday(table,col){
  try{
    const{data,error}=await fetchAllRows(()=>supabase.from(table).select(col).eq('tenant_id',tenantId).gte('created_at',todayStart).lte('created_at',todayEnd));
    if(error) return null;   // 399d-P (T23)
    return(data||[]).reduce((s,r)=>s+(Number(r[col])||0),0);
  }catch{return null;}
}
// Session 344a (owner decision 6 Oct 2026): returns count on the RETURN date -- today's net sales = bills made today at
// their original amount - returns / cancellations completed today; collected = receipts - refunds of today.
// Session 345r (TODO §194, D3): through the ONE shared calculation (finance_activity + summarisePeriod) -- this tile used to
// subtract every pharmacy_returns row itself, so it missed credit notes (reproduced: SDM 13 Oct 2026, OPD credit notes 300.00)
// and now also takes a cancelled bill's reversal on its cancel day.
async function _netSalesToday(){
  try{
    const d=istDate(new Date().toISOString());
    const[{data:b,error:be},{data:a,error:ae}]=await Promise.all([
      fetchAllRows(() => supabase.from('bills').select('id,final_amount,status,bill_type,payer_type,document_status,payment_mode,payment_method,created_at').eq('tenant_id',tenantId).gte('created_at',todayStart).lte('created_at',todayEnd)),
      supabase.rpc('finance_activity',{p_from:d,p_to:d})]);
    if(be||ae) return null;   // 399d-P (T23)
    return summarisePeriod(b||[],a||{},d).net;
  }catch{return null;}
}
async function _collectedToday(){
  try{
    const d=istDate(new Date().toISOString());
    const{data,error}=await supabase.rpc('finance_activity',{p_from:d,p_to:d});
    if(error) return null;   // 399d-P (T23)
    return summarisePeriod([],data||{}).collected;
  }catch{return null;}
}
// 399d-P (T24, owner 6 Dec 2026): the ONE OPD total -- the server's NCISM count (ncism_opd_daily: a patient once per day, counted once
// they reached Screening or a doctor, §394 "Seen"), as the SDF already uses. null on a failed read (T23).
async function _ncismOpdTotal(from,to){
  try{
    const{data,error}=await supabase.rpc('ncism_opd_daily',{p_from:from,p_to:to});
    if(error||!Array.isArray(data)) return null;
    return data.reduce((n,r)=>n+Number(r.total||0),0);
  }catch{return null;}
}
function _fmt(n){return formatINR(n);}   // A2a §520 (owner decision 20): exact amounts, never ₹1.2K / ₹3.4L
function _roleLabel(r){return{super_admin:'Super Admin',dept_admin:'Dept. Admin',doctor:'Doctor',trainee_doctor:'Trainee Doctor (PG/Intern)',receptionist:'Receptionist',pharmacist:'Pharmacist',nurse:'Nurse',nurse_manager:'Nurse Manager',lab_tech:'Lab Technician',accountant:'Accountant',cashier:'Cashier',finance_manager:'Finance Manager',therapist:'Therapist',student:'Student',diet_staff:'Diet / Pathya Staff',mrd_staff:'Medical Records Staff',office_staff:'Office Staff',store_keeper:'Store Keeper (General Store)'}[r]||r;}
function _tenantLabel(t){return{clinic:'Clinic',hospital:'Hospital',teaching_hospital:'Teaching Hospital',pk_center:'PK Centre',dispensary:'Dispensary',college:'Ayurveda College',pharma:'Pharmaceutical Co.',supplier:'Supplier',dealer:'Dealer',journal:'Journal'}[t]||'Healthcare';}
function _relDate(iso){if(!iso)return'—';const d=Math.floor((Date.now()-new Date(iso))/60000);if(d<60)return d+'m ago';if(d<1440)return Math.floor(d/60)+'h ago';return Math.floor(d/1440)+'d ago';}
function _esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function _toast(msg,isError=false) { notify(msg, isError ? 'error' : 'success'); }   // Session 323: shared top-layer notify()

// ── NCISM Setup Compliance Checker ───────────────────────────────────────────
async function _renderNcismChecklist(ugIntake, orgType) {
  const el = document.getElementById('ncism-setup-checklist');
  if (!el) return;

  const isNcismType = ['teaching_hospital','college'].includes(orgType);

  // If ug_intake not set, show a setup prompt and use defaults
  const intakeWarning = (!ugIntake && isNcismType)
    ? `<div style="background:#fff8e1;border:1.5px solid #e0a800;border-radius:8px;padding:10px 16px;margin-bottom:12px;font-size:13px;color:#7a5c00">
        <strong>⚠ UG Intake not configured.</strong> Run this SQL in Supabase to set it:<br>
        <code style="font-size:11px;background:#fff3cd;padding:2px 6px;border-radius:3px">
          UPDATE tenants SET ug_intake = 60, opd_daily_target = 120 WHERE id = '${tenantId}';
        </code>
       </div>` : '';

  const intake      = ugIntake || 60; // fallback to 60 for display
  const minBeds     = intake;
  // Snap to the nearest defined tier — SCHEDULE_IV/NCISM_XX_ROWS are only keyed 60/100/150/200,
  // same normalization the NCISM Staffing Compliance panel uses (_renderNcismStaffing).
  const ugTier      = [60,100,150,200].includes(intake) ? intake : (intake>=150?150:intake>=100?100:60);
  const roleMin     = _ncismRoleMinimums(ugTier);
  const minDoctors  = roleMin.doctor      || 0;
  const minNurses   = roleMin.nurse       || 0;
  const minPharm    = roleMin.pharmacist  || 0;
  const minRecp     = roleMin.receptionist|| 0;
  const minLabTech  = roleMin.lab_tech    || 0;
  const minTherapist= roleMin.therapist   || 0;

  const [
    opdRes, deptRes, bedRes, staffRes,
    opdDoctorRes, feeRes, rosterRes, rawStaffDesigRes, pkRoomRes
  ] = await Promise.all([
    supabase.from('opds').select('id,name,ncism_code,is_active').eq('tenant_id',tenantId),
    supabase.from('departments').select('id,name,ncism_code,category,parent_department_id,is_pg_dept,pg_seats_sanctioned,is_active').eq('tenant_id',tenantId),
    supabase.from('beds').select('id,department_id').eq('tenant_id',tenantId),
    supabase.from('profiles').select('role').eq('tenant_id',tenantId).eq('is_active',true).neq('role','super_admin'),
    supabase.from('opd_doctors').select('opd_id,doctor_id').eq('tenant_id',tenantId),
    supabase.from('fee_structures').select('id').eq('tenant_id',tenantId).eq('approval_status','active').limit(1),
    supabase.from('duty_roster').select('id').eq('tenant_id',tenantId).limit(1).then(r => r.error ? {data:[]} : r),
    // Session 136 -- for the shared canonical compliance banner (designation+department
    // scoped), separate from the plain role-count `staffRes` above which the existing
    // role-level checklist items below still use unchanged.
    supabase.from('profiles').select('id,full_name,designation,department_id').eq('tenant_id',tenantId).eq('is_active',true),
    // Session 207 -- Panchakarma treatment rooms (NCISM Sch III/XXV mandatory, gender-split),
    // same table/gender model therapist.js's own Rooms compliance banner already uses.
    supabase.from('pk_treatment_rooms').select('id,gender_restriction,status').eq('tenant_id',tenantId).then(r => r.error ? {data:[]} : r),
  ]);

  const opds       = opdRes.data    || [];
  const depts      = deptRes.data   || [];
  const beds       = bedRes.data    || [];
  const staff      = staffRes.data  || [];
  const opdDoctors = opdDoctorRes.data || [];
  const fees       = feeRes.data    || [];
  const roster     = rosterRes.data || [];
  const pkRoomsActive = (pkRoomRes.data || []).filter(r => r.status === 'active');

  // Session 136 -- shared summary banner, same canonical computation the NCISM Requirements/
  // Staffing Plan tabs use, so this checklist's staffing figure can't disagree with theirs.
  let staffComplianceBannerHtml = '';
  if (isNcismType && ugTier) {
    const bedTotals = _computeIpdBedTotals(depts, beds);
    const byDept = {};
    (rawStaffDesigRes.data||[]).forEach(s=>{ if(!s.department_id) return; (byDept[s.department_id]=byDept[s.department_id]||[]).push(s); });
    const cntDeptD = (deptId,keys)=>(byDept[deptId]||[]).filter(s=>(keys||[]).includes(s.designation)).length;
    const tree = buildDeptTree(depts, opds);
    const {grandReq, grandMet} = _computeGrandCompliance(tree, ugTier, bedTotals, cntDeptD);
    const deptNameById={}; depts.forEach(d=>{ deptNameById[d.id]=d.name; });
    // Session 163: _collectStaffClassification, not the bare pair -- see its own comment.
    const { extraList, untrackedList } = _collectStaffClassification(tree, ugTier, bedTotals, byDept, rawStaffDesigRes.data, deptNameById);
    // Session 153 follow-up: was unfiltered by is_active -- terminated accounts are still real
// profiles rows, so "Total Staff" kept counting them even though every other number on this
// banner (Recruited/Extra) correctly excludes them once Terminate started being used for real.
// Filtering here makes "Total Staff" mean "currently employed" (what Terminate is actually for),
// so Total = Recruited + Extra + outside-tracking holds again instead of silently drifting.
const totalOrgStaff = (await _count('profiles',[['tenant_id',tenantId],['is_active',true]])) ?? '—';   // 399d-P (T23): a failed read shows —
    staffComplianceBannerHtml = _renderComplianceSummaryBanner({grandReq, grandMet, extraList, totalOrgStaff, untrackedList});
  }

  const activeOpds  = opds.filter(o => o.is_active).length;
  const totalOpds   = opds.length;
  const activeDepts = depts.filter(d => d.is_active).length;
  const totalBeds   = beds.length;

  const byRole = r => staff.filter(s => s.role === r).length;
  const doctors    = byRole('doctor');
  const nurses     = byRole('nurse');
  const pharmacists= byRole('pharmacist');
  const receptions = byRole('receptionist');
  const labTechs   = byRole('lab_tech');
  const therapists = byRole('therapist');

  // OPDs with at least 1 doctor assigned
  const opdsWithDoctors = new Set(opdDoctors.map(od => od.opd_id)).size;
  const opdsNeedingDoctors = totalOpds - opdsWithDoctors;

  // Build checklist items
  function item(icon, label, detail, pass, warn, actionLabel, actionHref) {
    const cls = pass ? 'cl-status-pass' : warn ? 'cl-status-warn' : 'cl-status-fail';
    const ico = pass ? '✅' : warn ? '⚠️' : '❌';
    return { icon:ico, label, detail, cls, pass, warn, actionLabel, actionHref };
  }

  const groups = [
    {
      title: `Infrastructure — UG Intake ${intake} | OPD Target ${intake*2}/day`,
      items: [
        item('🏥','10 Mandatory OPDs configured',
          `${totalOpds} created, ${activeOpds} active`,
          totalOpds >= 10, totalOpds >= 8,
          totalOpds < 10 ? 'Seed OPDs' : 'Manage', 'opd-admin.html'),
        item('🏛','All hospital departments configured',
          `${activeDepts} active departments — full org-tree (HR)`,
          activeDepts >= 10, activeDepts >= 7,
          'Manage', 'admin.html#hr:dept'),
        item('🛏','Minimum beds = UG intake',
          `${totalBeds} beds configured (minimum: ${minBeds}) — 7 clinical/IPD-bedded departments`,
          totalBeds >= minBeds, totalBeds >= Math.floor(minBeds * 0.8),
          totalBeds < minBeds ? 'Add Beds' : 'View',
          totalBeds < minBeds ? 'bed-admin.html?tab=quick' : 'bed-admin.html?tab=beds'),
        (() => {
          // Session 207 -- Panchakarma treatment rooms are mandatory NCISM infrastructure
          // (Sch III/XXV), and must be gender-split EVENLY (not just a total count) -- same
          // required/half math + "any"-gender rooms don't count toward either half rule as
          // therapist.js's own Rooms compliance banner (Session 206), so the two can't disagree.
          const pkRequired = PK_THERAPY_ROOM_COUNT[ugTier] || 0;
          const pkHalf     = pkRequired / 2;
          const pkMale     = pkRoomsActive.filter(r => r.gender_restriction === 'male').length;
          const pkFemale   = pkRoomsActive.filter(r => r.gender_restriction === 'female').length;
          const pkAny      = pkRoomsActive.filter(r => r.gender_restriction === 'any').length;
          const pkMet      = pkMale >= pkHalf && pkFemale >= pkHalf;
          const pkWarn     = (pkMale + pkFemale + pkAny) >= pkRequired * 0.8;
          return item('🌸', `Panchakarma treatment rooms — gender-split (min ${pkHalf}+${pkHalf})`,
            pkMet
              ? `${pkMale} male + ${pkFemale} female of ${pkRequired} required (Sch III/XXV)`
              : `${pkMale} male, ${pkFemale} female configured${pkAny ? `, ${pkAny} unassigned` : ''} — need ${pkHalf} each for ${intake} intake (${pkRequired} total, Sch III/XXV)`,
            pkMet, pkWarn,
            'Manage Rooms', 'therapist.html');
        })(),
        item('💊','Fee structures configured',
          fees.length ? 'At least one active fee structure found' : 'No active fee structures — patients cannot be billed',
          fees.length > 0, false,
          'Configure Fees', 'fee-admin.html'),
        item('🗓','Duty roster configured',
          roster.length ? 'Roster entries found' : 'No duty roster — 24×7 compliance gap',
          roster.length > 0, false,
          'Set Up Roster', 'roster.html'),
      ]
    },
    {
      title: 'Clinical Setup — OPD Doctor Assignments',
      items: [
        item('👨‍⚕️','Doctors assigned to all OPDs',
          opdsNeedingDoctors === 0
            ? `All ${totalOpds} OPDs have doctors assigned`
            : `${opdsNeedingDoctors} OPD(s) have no doctor assigned — patients cannot be routed`,
          opdsNeedingDoctors === 0, opdsNeedingDoctors <= 2,
          'Assign Doctors', 'opd-admin.html'),
      ]
    },
    {
      title: `Staffing — NCISM Minimum Requirements (${intake} intake)`,
      items: [
        item('👨‍⚕️',`Doctors — minimum ${minDoctors} (Schedule I faculty + Schedule XX combined)`,
          `${doctors} onboarded`,
          doctors >= minDoctors, doctors >= Math.ceil(minDoctors * 0.7),
          doctors < minDoctors ? `Add ${minDoctors - doctors} more` : 'View', '#invite'),
        item('👩‍⚕️',`Nurses — minimum ${minNurses} (Schedule XX combined)`,
          `${nurses} onboarded`,
          nurses >= minNurses, nurses >= Math.ceil(minNurses * 0.6),
          nurses < minNurses ? `Add ${minNurses - nurses} more` : 'View', '#invite'),
        item('💊',`Pharmacists — minimum ${minPharm}`,
          `${pharmacists} onboarded`,
          pharmacists >= minPharm, pharmacists >= 1,
          pharmacists < minPharm ? 'Add Pharmacist' : 'View', '#invite'),
        item('🏥',`Receptionists — minimum ${minRecp}`,
          `${receptions} onboarded`,
          receptions >= minRecp, false,
          receptions < minRecp ? 'Add Receptionist' : 'View', '#invite'),
        item('🔬',`Lab Technicians — minimum ${minLabTech}`,
          `${labTechs} onboarded`,
          labTechs >= minLabTech, labTechs >= 1,
          labTechs < minLabTech ? 'Add Lab Tech' : 'View', '#invite'),
        item('🌸',`Therapists — minimum ${minTherapist} (PK + Kriyakalpa + Physiotherapy + Yoga)`,
          `${therapists} onboarded`,
          therapists >= minTherapist, therapists >= Math.ceil(minTherapist * 0.6),
          therapists < minTherapist ? `Add ${minTherapist - therapists} more` : 'View', '#invite'),
      ]
    }
  ];

  const allItems  = groups.flatMap(g => g.items);
  const passCount = allItems.filter(i => i.pass).length;
  const total     = allItems.length;
  const pct       = Math.round((passCount / total) * 100);
  const scoreColour = pct >= 80 ? '#2d7a4f' : pct >= 50 ? '#c9902a' : '#c0392b';

  const groupsHTML = groups.map(g => `
    <div class="ncism-cl-group">
      <div class="ncism-cl-group-title">${g.title}</div>
      ${g.items.map(i => {
        // Session 383 (§362): the staffing items open the invite form (signup.html is invite only since 366)
        const tag = i.actionHref === '#invite' ? 'button type="button" data-onclick="openInviteOne" style="width:100%;text-align:left;font:inherit;background:none;border:none;cursor:pointer"'
          : i.actionHref ? `a href="${i.actionHref}"` : 'div';
        const end = i.actionHref === '#invite' ? 'button' : i.actionHref ? 'a' : 'div';
        const badge = i.pass ? 'Manage' : i.actionLabel;
        return `
        <${tag} class="ncism-cl-item${i.actionHref ? ' cl-linked' : ''}">
          <span class="cl-icon">${i.icon}</span>
          <span class="cl-text">
            <span class="cl-label ${i.cls}">${i.label}</span>
            <span class="cl-detail">${i.detail}</span>
          </span>
          ${i.actionHref ? `<span class="cl-action">${badge} →</span>` : ''}
        </${end}>`;
      }).join('')}
    </div>`).join('');

  el.innerHTML = `${intakeWarning}${staffComplianceBannerHtml}
    <div class="ncism-checklist">
      <div class="ncism-cl-hdr">
        <div>
          <div class="ncism-cl-title">NCISM Setup Compliance — ${passCount}/${total} complete</div>
          <div style="font-size:11px;opacity:.7;margin-top:2px">UG Intake: ${ugIntake||'not set (showing 60 defaults)'} · OPD Target: ${intake*2}/day · Min Beds: ${minBeds}</div>
        </div>
        <div class="ncism-cl-score" style="background:${scoreColour}20;color:${scoreColour};border:1px solid ${scoreColour}40;font-weight:700">${pct}% Ready</div>
      </div>
      <div class="ncism-cl-body">${groupsHTML}</div>
    </div>`;
  el.dataset.pass = String(passCount); el.dataset.total = String(total);   // D3: the Dashboard's "NCISM setup n / N" card reads these
}

// ════════════════════════════════════════════════
// SECTION 6 — SUBSCRIPTION
// ════════════════════════════════════════════════
const PLAN_META = {
  trial:      { label:'Free Trial',  color:'#8a9e90', bg:'#f5f5f5'   },
  starter:    { label:'Starter',     color:'#2d7a4f', bg:'#e8f5ee'   },
  growth:     { label:'Growth',      color:'#2563eb', bg:'#dbeafe'   },
  enterprise: { label:'Enterprise',  color:'#c9902a', bg:'#fdf3e2'   },
};

const STATUS_META = {
  trial:     { label:'Trial Active',   color:'#2d7a4f' },
  active:    { label:'Active',         color:'#2d7a4f' },
  expiring:  { label:'Expiring Soon',  color:'#c9902a' },
  expired:   { label:'Expired',        color:'#dc2626' },
  suspended: { label:'Suspended',      color:'#dc2626' },
  grace:     { label:'Grace Period',   color:'#c9902a' },
};

window.loadSubscription = async function() {
  const body = document.getElementById('sub-body');
  body.innerHTML = '<div class="empty"><div class="empty-ico">⏳</div><div class="empty-ttl">Loading…</div></div>';

  const t = getCurrentTenant();
  if (!t) return;

  const planType   = t.plan_type          || 'trial';
  const status     = t.subscription_status || 'trial';
  const maxUsers   = t.max_users          || 5;
  const expiry     = t.subscription_expiry ? new Date(t.subscription_expiry) : null;
  const trialEnds  = t.trial_ends_at      ? new Date(t.trial_ends_at)        : null;
  const billingCycle = t.billing_cycle    || null;

  // User count + billing (billing only meaningful for a paid, non-trial plan)
  const [{ count: userCount }, { data: priceRow }, { data: gstRow }] = await Promise.all([
    // Session 383 (D10): staff only -- interns / PG scholars (the server's _trainee_position) are not counted against the staff limit
    // (all active - the trainees; a NOT IN filter would also drop the staff with no designation)
    supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('is_active', true)
      .then(async all => {
        if (all.error) return all;
        const tr = await supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('is_active', true)
          .or('role.in.(trainee_doctor,student),secondary_role.in.(trainee_doctor,student),designation.in.(pg_scholar,intern,nursing_intern)');
        return tr.error ? tr : { count: all.count - tr.count };
      }),
    (planType !== 'trial' && billingCycle)
      ? supabase.from('subscription_plan_pricing').select('fee').eq('plan_type', planType).eq('billing_cycle', billingCycle).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from('platform_gst_config').select('gst_rate').eq('id', 1).single(),
  ]);
  const gstRate = Number(gstRow?.gst_rate ?? 0);
  const planFee = Number(priceRow?.fee ?? 0);
  const planFeeTotal = Math.round(planFee * (1 + gstRate / 100));

  const used     = userCount || 0;
  const pctUsed  = maxUsers > 0 ? Math.min(100, Math.round(used / maxUsers * 100)) : 0;
  const plan     = PLAN_META[planType]  || PLAN_META.trial;
  const stat     = STATUS_META[status]  || STATUS_META.trial;

  const today    = new Date();
  const endDate  = expiry || trialEnds;
  const daysLeft = endDate ? Math.ceil((endDate - today) / 86400000) : null;

  const usageColor = pctUsed >= 90 ? '#dc2626' : pctUsed >= 70 ? '#c9902a' : '#2d7a4f';

  body.innerHTML = `
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px">

    <!-- Plan card -->
    <div class="cc" style="margin-bottom:0">
      <div class="cc-hd"><span class="cc-title">Current Plan</span></div>
      <div style="padding:20px 22px">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
          <div style="background:${plan.bg};color:${plan.color};font-weight:700;font-size:20px;padding:6px 18px;border-radius:10px;letter-spacing:.3px">${plan.label}</div>
          <div style="background:${stat.color}18;color:${stat.color};font-size:12px;font-weight:600;padding:3px 12px;border-radius:20px;border:1px solid ${stat.color}40">${stat.label}</div>
        </div>
        ${endDate ? `<div style="font-size:13px;color:var(--text-mid);margin-bottom:6px">
          ${status === 'trial' ? 'Trial ends' : 'Subscription expires'}:
          <strong>${endDate.toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric',timeZone:'UTC'})}</strong>
          ${daysLeft !== null ? `<span style="color:${daysLeft <= 7 ? '#dc2626' : daysLeft <= 30 ? '#c9902a' : 'var(--text-muted)'}"> · ${daysLeft > 0 ? daysLeft + ' days left' : 'Expired'}</span>` : ''}
        </div>` : '<div style="font-size:13px;color:var(--text-muted)">No expiry date set</div>'}
        ${planType !== 'trial' && billingCycle ? `<div style="font-size:13px;color:var(--text-mid);margin-bottom:6px">
          Billing: <strong>${billingCycle === 'annual' ? 'Annual' : 'Monthly'}</strong> —
          ₹${planFee.toLocaleString('en-IN')}${gstRate > 0 ? ` + ${gstRate}% GST = ₹${planFeeTotal.toLocaleString('en-IN')}` : ''}
        </div>` : ''}
        <div style="margin-top:14px;font-size:12px;color:var(--text-muted)">
          To upgrade or renew, contact
          <a href="mailto:support@ayurxpert.com" style="color:var(--green-mid)">support@ayurxpert.com</a>
        </div>
      </div>
    </div>

    <!-- Usage card -->
    <div class="cc" style="margin-bottom:0">
      <div class="cc-hd"><span class="cc-title">Staff Usage</span></div>
      <div style="padding:20px 22px">
        <div style="font-family:'Cormorant Garamond',serif;font-size:36px;font-weight:600;color:${usageColor};line-height:1">${used} <span style="font-size:18px;color:var(--text-muted)">/ ${maxUsers === 999 ? '∞' : maxUsers}</span></div>
        <div style="font-size:12px;color:var(--text-muted);margin-top:4px;margin-bottom:14px">Active staff members</div>
        ${maxUsers < 999 ? `
        <div style="background:#e8f5ee;border-radius:6px;height:10px;overflow:hidden">
          <div style="background:${usageColor};height:100%;width:${pctUsed}%;border-radius:6px;transition:width .4s"></div>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:5px">${pctUsed}% of limit used${pctUsed >= 90 ? ' — <strong style="color:#dc2626">Near limit</strong>' : ''}</div>` : '<div style="font-size:12px;color:var(--text-muted)">Unlimited staff on Enterprise plan</div>'}
      </div>
    </div>
  </div>

  <!-- Plan features -->
  <div class="cc">
    <div class="cc-hd"><span class="cc-title">Plan Features</span></div>
    <div style="padding:16px 20px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px">
      ${_subFeatures(planType).map(f => `<div style="display:flex;align-items:center;gap:8px;font-size:13px">
        <span style="color:${f.ok?'#2d7a4f':'#ccc'};font-size:16px">${f.ok?'✓':'✗'}</span>
        <span style="color:${f.ok?'var(--text-dark)':'var(--text-muted)'}">${f.label}</span>
      </div>`).join('')}
    </div>
  </div>

  <div id="ncism-sub-card"></div>`;

  if (isNCISMType(t.type)) await _renderNcismCapacityCard(t);
};

// ── NCISM Capacity Plan (Teaching Hospital / College only) ─────────────────
let _ncismTiers = [];
let _ncismPgFee = 0;
let _ncismGstRate = 0;
let _ncismSelectedTier = null;
let _ncismPgSeats = {}; // code -> seats

async function _renderNcismCapacityCard(t) {
  const card = document.getElementById('ncism-sub-card');
  if (!card) return;

  const [{ data: pending }, { data: tiers }, { data: pgFeeRow }, { data: gstRow }, { data: currentDepts }, { data: freshTenant }] = await Promise.all([
    supabase.from('ncism_subscription_requests').select('*').eq('tenant_id', tenantId).eq('status', 'pending').order('requested_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('ncism_intake_tiers').select('*').eq('is_active', true).order('sort_order'),
    supabase.from('ncism_pg_seat_fee').select('fee').eq('id', 1).single(),
    supabase.from('platform_gst_config').select('gst_rate').eq('id', 1).single(),
    supabase.from('departments').select('ncism_code,pg_seats_sanctioned,is_pg_dept').eq('tenant_id', tenantId),
    supabase.from('tenants').select('ug_intake,pg_student_strength').eq('id', tenantId).single(),
  ]);

  _ncismTiers = tiers || [];
  _ncismPgFee = pgFeeRow?.fee || 0;
  _ncismGstRate = Number(gstRow?.gst_rate ?? 0);

  // Fresh read, not the session-cached tenant object — this card must reflect
  // an approval that just happened, not whatever was cached at login time.
  const currentUg = freshTenant?.ug_intake ?? t.ug_intake ?? 0;
  const currentPgTotal = freshTenant?.pg_student_strength ?? t.pg_student_strength ?? 0;
  const currentPg = {};
  (currentDepts || []).forEach(d => { if (d.is_pg_dept) currentPg[d.ncism_code] = d.pg_seats_sanctioned || 0; });

  const headerHtml = `
    <div style="background:linear-gradient(135deg,var(--green-deep),#256b41);border-radius:14px 14px 0 0;padding:18px 22px;display:flex;align-items:center;gap:12px">
      <div style="width:38px;height:38px;border-radius:10px;background:rgba(255,255,255,.15);display:flex;align-items:center;justify-content:center;font-size:19px;flex-shrink:0">🎓</div>
      <div>
        <div style="font-family:'Cormorant Garamond',serif;font-size:19px;font-weight:600;color:#fff;line-height:1.2">NCISM Capacity Plan</div>
        <div style="font-size:12px;color:rgba(255,255,255,.65);margin-top:1px">UG intake &amp; PG seats — Teaching Hospital / College only</div>
      </div>
    </div>`;

  if (pending) {
    const pgLines = Object.entries(pending.requested_pg?.reduce?.((m,p)=>{m[p.code]=p.seats;return m;},{}) || {})
      .map(([code, seats]) => `${(NCISM_DEPTS.find(d=>d.ncism_code===code)?.name)||code} (+${seats})`).join(', ') || 'None';
    card.innerHTML = `
    <div class="cc" style="margin-top:20px;overflow:hidden">
      ${headerHtml}
      <div style="padding:22px">
        <div style="display:flex;gap:20px;font-size:13px;color:var(--text-mid);margin-bottom:16px">
          <span>Current UG intake <strong style="color:var(--text-dark)">${currentUg}</strong></span>
          <span>·</span>
          <span>PG seats <strong style="color:var(--text-dark)">${currentPgTotal}</strong></span>
        </div>
        <div style="background:var(--gold-light,#fdf3e2);border:1.5px solid var(--gold,#c9902a);border-radius:12px;padding:16px 18px;font-size:13px;color:var(--text-dark);line-height:1.8">
          <div style="display:flex;align-items:center;gap:8px;font-weight:700;color:#8a5c10;margin-bottom:4px">⏳ Request pending approval</div>
          Submitted ${new Date(pending.requested_at).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Kolkata'})}<br>
          Requested UG intake: <strong>${pending.requested_ug_intake}</strong><br>
          PG additions: ${_esc(pgLines)}<br>
          Base fee: ₹${Number(pending.computed_fee).toLocaleString('en-IN')}${Number(pending.gst_amount) > 0 ? ` + ${pending.gst_rate}% GST (₹${Number(pending.gst_amount).toLocaleString('en-IN')})` : ''}<br>
          Total: <strong style="font-size:16px">₹${(Number(pending.computed_fee) + Number(pending.gst_amount || 0)).toLocaleString('en-IN')}</strong>
        </div>
        <button class="btn-outline" style="margin-top:14px;width:auto" data-onclick="cancelNcismRequest" data-onclick-a0="${pending.id}">✕ Cancel Request</button>
      </div>
    </div>`;
    return;
  }

  _ncismSelectedTier = _ncismTiers.length ? currentUg : null;
  _ncismPgSeats = { ...currentPg };

  const clinicalDepts    = NCISM_DEPTS.filter(d => CLINICAL_CODES.has(d.ncism_code));
  const nonClinicalDepts = NCISM_DEPTS.filter(d => !CLINICAL_CODES.has(d.ncism_code));

  const pgRow = d => {
    const seats = currentPg[d.ncism_code] || 0;
    return `<label for="ncism-pg-${d.ncism_code}" class="ncism-pg-row" style="display:flex;align-items:center;gap:10px;padding:10px 16px;border-top:1px solid var(--border);cursor:pointer">
      <input type="checkbox" id="ncism-pg-${d.ncism_code}" ${seats > 0 ? 'checked' : ''} data-onchange="toggleNcismPgDept" data-onchange-a0="@this" data-onchange-a1="${d.ncism_code}" style="width:16px;height:16px;accent-color:var(--green-mid);cursor:pointer"/>
      <span style="flex:1;font-size:13px;color:var(--text-dark)">${_esc(d.name)}</span>
      <input type="number" id="ncism-pgs-${d.ncism_code}" min="1" max="30" value="${seats || 1}" ${seats > 0 ? '' : 'disabled'}
        style="width:56px;height:30px;text-align:center;border:1.5px solid var(--border);border-radius:6px;font-family:'DM Sans',sans-serif" data-onchange="_ncismUpdateTotal"/>
      <span style="font-size:11px;color:var(--text-muted);width:60px">seats</span>
    </label>`;
  };

  card.innerHTML = `
  <div class="cc" style="margin-top:20px;overflow:hidden">
    ${headerHtml}
    <div style="padding:22px">
      <div style="display:flex;gap:20px;font-size:13px;color:var(--text-mid);margin-bottom:4px">
        <span>Current UG intake <strong style="color:var(--text-dark)">${currentUg}</strong></span>
        <span>·</span>
        <span>PG seats <strong style="color:var(--text-dark)">${currentPgTotal}</strong></span>
      </div>
      <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:18px">Select a new UG intake tier and/or PG department seats, then submit — a platform admin will review and activate it.</div>

      <div style="font-size:12px;font-weight:700;color:var(--text-mid);text-transform:uppercase;letter-spacing:.6px;margin-bottom:10px">UG Intake Tier</div>
      <div id="ncism-tier-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px;margin-bottom:22px">
        ${_ncismTiers.length ? _ncismTiers.map(tier => {
          const isCurrent = tier.ug_intake === currentUg;
          return `<div class="ncism-tier-card" data-onclick="selectNcismTier" data-onclick-a0="${tier.ug_intake}"
               style="position:relative;border:2px solid ${isCurrent ? 'var(--green-deep)' : 'var(--border)'};border-radius:12px;padding:16px 12px;text-align:center;cursor:pointer;background:${isCurrent ? 'var(--green-light)' : 'var(--white)'};box-shadow:0 1px 4px rgba(26,74,46,.06);transition:transform .15s,box-shadow .15s">
            ${isCurrent ? '<div style="position:absolute;top:-9px;left:50%;transform:translateX(-50%);background:var(--green-deep);color:#fff;font-size:9px;font-weight:700;padding:2px 10px;border-radius:20px;letter-spacing:.4px;text-transform:uppercase">Current</div>' : ''}
            <div style="font-family:'Cormorant Garamond',serif;font-size:28px;font-weight:600;color:var(--green-deep);line-height:1">${tier.ug_intake}</div>
            <div style="font-size:10px;color:var(--text-muted);margin:3px 0 8px">students / year</div>
            <div style="font-size:13px;font-weight:700;color:var(--gold)">₹${Number(tier.fee).toLocaleString('en-IN')}</div>
            ${_ncismGstRate > 0 ? `<div style="font-size:10px;color:var(--text-muted);margin-top:2px">incl. GST ₹${Math.round(Number(tier.fee) * (1 + _ncismGstRate / 100)).toLocaleString('en-IN')}</div>` : ''}
          </div>`;
        }).join('') : `<div style="grid-column:1/-1;text-align:center;padding:22px 16px;background:var(--cream);border:1.5px dashed var(--border);border-radius:12px;font-size:13px;color:var(--text-muted)">
            No intake tiers configured yet — ask a platform admin to add pricing, or contact <a href="mailto:support@ayurxpert.com" style="color:var(--green-mid)">support@ayurxpert.com</a>
          </div>`}
      </div>

      <div style="font-size:12px;font-weight:700;color:var(--text-mid);text-transform:uppercase;letter-spacing:.6px;margin-bottom:10px">PG Departments <span style="font-weight:500;text-transform:none;letter-spacing:0">— Per PG seat ₹${Number(_ncismPgFee).toLocaleString('en-IN')}${_ncismGstRate > 0 ? ` + ${_ncismGstRate}% GST` : ''}</span></div>
      <div id="ncism-pg-list" style="border:1.5px solid var(--border);border-radius:12px;overflow:hidden;margin-bottom:20px">
        <div style="display:flex;align-items:center;gap:10px;padding:8px 16px;background:var(--green-light)">
          <span style="flex:1;font-size:10.5px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.5px">Clinical — adds 4 IPD beds per seat</span>
          <span style="width:56px;text-align:center;font-size:10px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.4px;line-height:1.3">Number of PG students</span>
          <span style="width:60px"></span>
        </div>
        ${clinicalDepts.map(pgRow).join('')}
        <div style="padding:8px 16px;background:var(--green-light);font-size:10.5px;font-weight:700;color:var(--green-deep);text-transform:uppercase;letter-spacing:.5px;border-top:1px solid var(--border)">Non-Clinical — no additional beds</div>
        ${nonClinicalDepts.map(pgRow).join('')}
      </div>
      <style>.ncism-pg-row:hover{background:var(--cream)}.ncism-tier-card:hover{transform:translateY(-2px);box-shadow:0 4px 12px rgba(26,74,46,.12)}</style>

      <div style="background:var(--green-light);border-radius:12px;padding:14px 18px;margin-bottom:16px">
        <div style="display:flex;align-items:center;justify-content:space-between">
          <span style="font-size:13px;font-weight:700;color:var(--green-deep)">💳 Total request fee</span>
          <span id="ncism-total-fee" style="font-family:'Cormorant Garamond',serif;font-size:26px;font-weight:600;color:var(--green-deep)">₹0</span>
        </div>
        <div id="ncism-fee-breakdown" style="font-size:11.5px;color:var(--text-muted);text-align:right;margin-top:2px"></div>
      </div>

      <button class="btn-act" id="ncism-submit-btn" style="padding:11px 26px${_ncismTiers.length ? '' : ';opacity:.5;cursor:not-allowed'}" data-onclick="submitNcismRequest" ${_ncismTiers.length ? '' : 'disabled'}>✓ Submit Request</button>
    </div>
  </div>`;

  window._ncismUpdateTotal();
}

window.selectNcismTier = function(ugIntake) {
  _ncismSelectedTier = Number(ugIntake);
  document.querySelectorAll('.ncism-tier-card').forEach(c => {
    const isSel = Number(c.dataset.onclickA0) === _ncismSelectedTier;
    c.style.borderColor = isSel ? 'var(--green-deep)' : 'var(--border)';
    c.style.background  = isSel ? 'var(--green-light)' : 'var(--white)';
  });
  window._ncismUpdateTotal();
};

window.toggleNcismPgDept = function(cb, code) {
  const input = document.getElementById(`ncism-pgs-${code}`);
  input.disabled = !cb.checked;
  window._ncismUpdateTotal();
};

window._ncismUpdateTotal = function() {
  const tier = _ncismTiers.find(t => t.ug_intake === _ncismSelectedTier);
  let base = tier ? Number(tier.fee) : 0;
  _ncismPgSeats = {};
  NCISM_DEPTS.forEach(d => {
    const cb = document.getElementById(`ncism-pg-${d.ncism_code}`);
    if (cb?.checked) {
      const seats = parseInt(document.getElementById(`ncism-pgs-${d.ncism_code}`)?.value) || 0;
      if (seats > 0) { _ncismPgSeats[d.ncism_code] = seats; base += seats * Number(_ncismPgFee); }
    }
  });
  const gstAmount = Math.round(base * (_ncismGstRate / 100));
  const total = base + gstAmount;
  const el = document.getElementById('ncism-total-fee');
  if (el) el.textContent = `₹${total.toLocaleString('en-IN')}`;
  const bd = document.getElementById('ncism-fee-breakdown');
  if (bd) bd.textContent = _ncismGstRate > 0 ? `Base ₹${base.toLocaleString('en-IN')} + ${_ncismGstRate}% GST ₹${gstAmount.toLocaleString('en-IN')}` : '';
};

window.submitNcismRequest = async function() {
  if (!_ncismSelectedTier) { _toast('Select a UG intake tier first'); return; }
  const tier = _ncismTiers.find(t => t.ug_intake === _ncismSelectedTier);
  const requestedPg = Object.entries(_ncismPgSeats).map(([code, seats]) => ({ code, seats }));
  const pgFeeTotal = requestedPg.reduce((s, p) => s + p.seats * Number(_ncismPgFee), 0);
  const computedFee = (tier ? Number(tier.fee) : 0) + pgFeeTotal;
  const gstAmount = Math.round(computedFee * (_ncismGstRate / 100));

  const { error } = await supabase.from('ncism_subscription_requests').insert({
    tenant_id: tenantId,
    requested_by: profile.id,
    requested_ug_intake: _ncismSelectedTier,
    requested_pg: requestedPg,
    computed_fee: computedFee,
    gst_rate: _ncismGstRate,
    gst_amount: gstAmount,
  });
  if (error) { _toast(safeErrorMessage(error, 'Could not submit request.')); return; }

  await logAudit('ncism_subscription_requested', 'tenants', tenantId, {
    requested_ug_intake: _ncismSelectedTier, requested_pg: requestedPg, computed_fee: computedFee, gst_amount: gstAmount,
  }, { tenantId, userId: profile.id, userName: profile.full_name });

  _toast('✅ Request submitted — awaiting platform approval');
  window.loadSubscription();
};

window.cancelNcismRequest = async function(requestId) {
  if (!confirm('Cancel this capacity request?')) return;
  const { error } = await supabase.from('ncism_subscription_requests').delete().eq('id', requestId);
  if (error) { _toast(safeErrorMessage(error, 'Could not cancel request.')); return; }
  _toast('Request cancelled');
  window.loadSubscription();
};

function _subFeatures(plan) {
  const all = [
    { label:'OPD Registration & Queue', plans:['trial','starter','growth','enterprise'] },
    { label:'Doctor Consultation Module', plans:['trial','starter','growth','enterprise'] },
    { label:'Pharmacy & Dispensary', plans:['trial','starter','growth','enterprise'] },
    { label:'Billing & Invoicing', plans:['trial','starter','growth','enterprise'] },
    { label:'IPD Admissions & Wards', plans:['growth','enterprise'] },
    { label:'Lab & Diagnostics Module', plans:['growth','enterprise'] },
    { label:'NCISM Compliance Monitor', plans:['growth','enterprise'] },
    { label:'Teleconsultation', plans:['growth','enterprise'] },
    { label:'Emergency OPD', plans:['growth','enterprise'] },
    { label:'Labour Room & ANC', plans:['enterprise'] },
    { label:'ABDM / ABHA Integration', plans:['enterprise'] },
    { label:'Unlimited Staff Users', plans:['enterprise'] },
  ];
  return all.map(f => ({ label: f.label, ok: f.plans.includes(plan) }));
}

// Subscription warning banner (shown on stats page)
window.renderSubBanner = function() {
  const t = getCurrentTenant();
  if (!t) return;
  const status  = t.subscription_status || 'trial';
  const expiry  = t.subscription_expiry ? new Date(t.subscription_expiry) : null;
  const trial   = t.trial_ends_at       ? new Date(t.trial_ends_at)       : null;
  const endDate = expiry || trial;
  const daysLeft = endDate ? Math.ceil((endDate - new Date()) / 86400000) : null;
  const el = document.getElementById('sub-banner');
  const dot = document.getElementById('sub-alert-dot');
  if (!el) return;

  let html = '';
  if (status === 'expired' || status === 'suspended') {
    html = `<div class="opd-alert red" style="margin-bottom:14px"><div class="opd-alert-icon">⛔</div><div class="opd-alert-body"><strong>Subscription ${status === 'suspended' ? 'Suspended' : 'Expired'}</strong> — Some features may be restricted. Contact <a href="mailto:support@ayurxpert.com" style="color:inherit;font-weight:700">support@ayurxpert.com</a> to renew.</div></div>`;
    if (dot) dot.style.display = '';
  } else if (daysLeft !== null && daysLeft <= 30 && daysLeft > 0) {
    const cls = daysLeft <= 7 ? 'red' : 'amber';
    html = `<div class="opd-alert ${cls}" style="margin-bottom:14px"><div class="opd-alert-icon">⏰</div><div class="opd-alert-body"><strong>${status === 'trial' ? 'Trial' : 'Subscription'} ending in ${daysLeft} days</strong> — Expires on ${endDate.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'})}. <a href="mailto:support@ayurxpert.com" style="color:inherit;font-weight:700">Renew now →</a></div></div>`;
    if (daysLeft <= 7 && dot) dot.style.display = '';
  }
  el.innerHTML = html;
};

// Data-migration notices (Session 99) — surfaces staff-visible one-time data fixes
// (tenant_migrations registry) with a manual Apply Now button. Silent (non-visible)
// fixes apply automatically in the background via apply_silent_pending_migrations()
// before this renders, so they never show here at all.
window.renderMigrationBanner = async function() {
  const el = document.getElementById('migration-banner');
  if (!el) return;

  try { await supabase.rpc('apply_silent_pending_migrations'); } catch { /* non-fatal */ }

  const { data, error } = await supabase.rpc('get_pending_visible_migrations');
  if (error || !data?.length) { el.innerHTML = ''; return; }

  const pending = data.filter(m => !sessionStorage.getItem('ax_dismissed_migration_' + m.key));
  if (!pending.length) { el.innerHTML = ''; return; }

  el.innerHTML = pending.map(m => `
    <div class="opd-alert amber" style="margin-bottom:14px" data-migration-row="${_esc(m.key)}">
      <div class="opd-alert-icon">🆕</div>
      <div class="opd-alert-body">
        <div class="opd-alert-title">${_esc(m.title)}</div>
        <div>${_esc(m.description)}</div>
      </div>
      <div style="display:flex;gap:8px;flex-shrink:0">
        <button class="btn-primary-action" data-onclick="applyTenantMigration" data-onclick-a0="${_esc(m.key)}">Apply Now</button>
        <button class="btn-outline" data-onclick="dismissMigrationBanner" data-onclick-a0="${_esc(m.key)}">Later</button>
      </div>
    </div>`).join('');
};

window.applyTenantMigration = async function(key) {
  const row = document.querySelector(`[data-migration-row="${CSS.escape(key)}"]`);
  const btn = row?.querySelector('[data-onclick="applyTenantMigration"]');
  if (btn) { btn.disabled = true; btn.textContent = 'Applying…'; }

  const { error } = await supabase.rpc('apply_tenant_migration', { p_key: key });
  if (error) {
    _toast(safeErrorMessage(error, 'Failed to apply update.'), true);
    if (btn) { btn.disabled = false; btn.textContent = 'Apply Now'; }
    return;
  }
  _toast('Update applied.');
  row?.remove();
};

window.dismissMigrationBanner = function(key) {
  sessionStorage.setItem('ax_dismissed_migration_' + key, '1');
  document.querySelector(`[data-migration-row="${CSS.escape(key)}"]`)?.remove();
};

// ════════════════════════════════════════════════
// SECTION — PACKAGES
// ════════════════════════════════════════════════
const PKG_TYPES = {panchakarma:'Panchakarma',consultation:'Consultation',wellness:'Wellness',combined:'Combined'};
const PKG_COLORS = {panchakarma:'green',consultation:'blue',wellness:'gold',combined:'red'};
let _pkgTab = 'templates';
let _sellPatientId = null;

window.loadPackages = async function() {
  await _loadPkgTemplates();
};

window.showPkgTab = function(tab) {
  _pkgTab = tab;
  document.getElementById('ptab-templates').classList.toggle('active', tab==='templates');
  document.getElementById('ptab-sold').classList.toggle('active', tab==='sold');
  document.getElementById('pkg-templates-body').style.display = tab==='templates' ? '' : 'none';
  document.getElementById('pkg-sold-body').style.display = tab==='sold' ? '' : 'none';
  if (tab === 'sold') _loadSoldPkgs();
};

async function _loadPkgTemplates() {
  const { data } = await supabase.from('packages').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false });
  const wrap = document.getElementById('pkg-templates-body');
  if (!data?.length) {
    wrap.innerHTML = `<div class="empty"><div class="empty-ico">📦</div><div class="empty-ttl">No packages yet</div><div class="empty-bod">Create package templates to sell to patients.</div></div>`;
    return;
  }
  wrap.innerHTML = `<div style="overflow-x:auto"><table class="data-table">
    <thead><tr><th>Name</th><th>Type</th><th>Sessions</th><th>Validity</th><th>Price</th><th>Status</th><th></th></tr></thead>
    <tbody>${data.map(p => `<tr>
      <td><strong>${_esc(p.name)}</strong>${p.description ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px">${_esc(p.description)}</div>` : ''}</td>
      <td><span class="cat-badge ${PKG_COLORS[p.package_type]||'clinical'}">${_esc(PKG_TYPES[p.package_type]||p.package_type)}</span></td>
      <td>${p.sessions_total} sessions</td>
      <td>${p.validity_days} days</td>
      <td style="font-weight:600">₹${parseFloat(p.price).toLocaleString('en-IN')}</td>
      <td><span style="font-size:11px;font-weight:600;color:${p.is_active?'var(--green-mid)':'var(--text-muted)'}">${p.is_active?'✓ Active':'✗ Off'}</span></td>
      <td style="white-space:nowrap">
        <button class="btn-outline" style="padding:4px 10px;font-size:12px;margin-right:4px" data-onclick="editPkg" data-onclick-a0="${_esc(p.id)}">Edit</button>
        <button class="btn-act" style="padding:4px 10px;font-size:12px" data-onclick="openSellPkg" data-onclick-a0="${_esc(p.id)}">Sell</button>
      </td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

async function _loadSoldPkgs() {
  const { data } = await supabase.from('patient_packages')
    .select('*, packages(name,package_type), patients(name,phone)')
    .eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(100);
  const wrap = document.getElementById('pkg-sold-body');
  if (!data?.length) { wrap.innerHTML = `<div class="empty"><div class="empty-ico">🧾</div><div class="empty-ttl">No packages sold yet</div></div>`; return; }
  wrap.innerHTML = `<div style="overflow-x:auto"><table class="data-table">
    <thead><tr><th>Patient</th><th>Package</th><th>Start</th><th>Expires</th><th>Sessions</th><th>Amount</th><th>Status</th></tr></thead>
    <tbody>${data.map(pp => {
      const used = pp.sessions_used, total = pp.sessions_total;
      const pct = Math.round(used/total*100);
      const statusCls = {active:'var(--green-mid)',completed:'var(--text-muted)',expired:'var(--red)',cancelled:'var(--red)'}[pp.status]||'var(--text-muted)';
      return `<tr>
        <td><strong>${_esc(pp.patients?.name||'—')}</strong><div style="font-size:11px;color:var(--text-muted)">${_esc(pp.patients?.phone||'')}</div></td>
        <td>${_esc(pp.packages?.name||'—')}</td>
        <td>${pp.start_date}</td>
        <td>${pp.end_date}</td>
        <td>
          <div style="font-size:13px">${used} / ${total}</div>
          <div style="height:4px;background:#eee;border-radius:4px;width:80px;margin-top:3px"><div style="height:4px;background:var(--green-mid);border-radius:4px;width:${pct}%"></div></div>
        </td>
        <td>₹${parseFloat(pp.amount_paid||0).toLocaleString('en-IN')}</td>
        <td><span style="font-size:11px;font-weight:600;color:${statusCls}">${_esc(pp.status)}</span></td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`;
}

window.openPkgForm = function(data) {
  document.getElementById('pkg-id').value = data?.id || '';
  document.getElementById('pkg-name').value = data?.name || '';
  document.getElementById('pkg-type').value = data?.package_type || 'panchakarma';
  document.getElementById('pkg-sessions').value = data?.sessions_total || '';
  document.getElementById('pkg-validity').value = data?.validity_days || '';
  document.getElementById('pkg-price').value = data?.price || '';
  document.getElementById('pkg-desc').value = data?.description || '';
  document.getElementById('pkg-form-title').textContent = data ? 'Edit Package' : 'New Package';
  document.getElementById('pkg-form-wrap').style.display = '';
  document.getElementById('pkg-alert').className = 'alert';
};

window.closePkgForm = function() { document.getElementById('pkg-form-wrap').style.display = 'none'; };

window.editPkg = async function(id) {
  const { data } = await supabase.from('packages').select('*').eq('id', id).single();
  if (data) openPkgForm(data);
};

window.savePkg = async function() {
  const id = document.getElementById('pkg-id').value;
  const name = document.getElementById('pkg-name').value.trim();
  const sessions = parseInt(document.getElementById('pkg-sessions').value);
  const validity = parseInt(document.getElementById('pkg-validity').value);
  const price = parseFloat(document.getElementById('pkg-price').value);
  if (!name) return _pkgAlert('error','Package name is required.');
  if (!sessions || sessions < 1) return _pkgAlert('error','Sessions must be at least 1.');
  if (!validity || validity < 1) return _pkgAlert('error','Validity days must be at least 1.');
  if (isNaN(price) || price < 0) return _pkgAlert('error','Enter a valid price.');
  const payload = { tenant_id: tenantId, name, package_type: document.getElementById('pkg-type').value,
    sessions_total: sessions, validity_days: validity, price,
    description: document.getElementById('pkg-desc').value.trim() || null, is_active: true };
  const { error } = id
    ? await supabase.from('packages').update(payload).eq('id', id)
    : await supabase.from('packages').insert(payload);
  if (error) return _pkgAlert('error', safeErrorMessage(error, 'Save failed.'));
  closePkgForm();
  await _loadPkgTemplates();
};

function _pkgAlert(type, msg) {
  const el = document.getElementById('pkg-alert');
  el.textContent = msg;
  el.className = `alert show ${type}`;
}

// Sell Package
let _sellTimer = null;
window.openSellPkg = async function(pkgId) {
  _sellPatientId = null;
  document.getElementById('sell-pt-search').value = '';
  document.getElementById('sell-pt-tag').style.display = 'none';
  document.getElementById('sell-pt-results').style.display = 'none';
  document.getElementById('sell-start').value = todayLocalStr();
  document.getElementById('sell-notes').value = '';
  document.getElementById('sell-alert').className = 'alert';
  // Populate package dropdown
  const { data: pkgs } = await supabase.from('packages').select('id,name,sessions_total,validity_days,price').eq('tenant_id',tenantId).eq('is_active',true).order('name');
  const sel = document.getElementById('sell-pkg-sel');
  sel.innerHTML = (pkgs||[]).map(p=>`<option value="${p.id}" data-sessions="${p.sessions_total}" data-validity="${p.validity_days}" data-price="${p.price}">${_esc(p.name)} — ₹${parseFloat(p.price).toLocaleString('en-IN')}</option>`).join('');
  if (pkgId) sel.value = pkgId;
  _updateSellAmount();
  sel.onchange = _updateSellAmount;
  document.getElementById('sell-pkg-overlay').style.display = 'flex';
};

function _updateSellAmount() {
  const sel = document.getElementById('sell-pkg-sel');
  const opt = sel.options[sel.selectedIndex];
  document.getElementById('sell-amount').value = opt?.dataset?.price || '';
}

window.searchSellPatient = function() {
  clearTimeout(_sellTimer);
  const q = document.getElementById('sell-pt-search').value.trim();
  if (q.length < 3) { document.getElementById('sell-pt-results').style.display = 'none'; return; }
  _sellTimer = setTimeout(async () => {
    const isPhone = /^\d{6,}$/.test(q);
    const query = supabase.from('patients').select('id,name,phone').eq('tenant_id',tenantId);
    const { data } = isPhone ? await query.eq('phone',q).limit(5) : await query.ilike('name',`%${q}%`).limit(5);
    const res = document.getElementById('sell-pt-results');
    if (!data?.length) { res.style.display = 'none'; return; }
    res.innerHTML = data.map(p=>`<div style="padding:8px 12px;cursor:pointer;font-size:13px;border-bottom:1px solid var(--border)" data-onclick="selectSellPatient" data-onclick-a0="${_esc(p.id)}" data-onclick-a1="${_esc(p.name)}" data-onclick-a2="${_esc(p.phone||'')}"><strong>${_esc(p.name)}</strong> <span style="color:var(--text-muted);font-size:11px">${_esc(p.phone||'')}</span></div>`).join('');
    res.style.display = '';
  }, 300);
};

window.selectSellPatient = function(id, name, phone) {
  _sellPatientId = id;
  document.getElementById('sell-pt-results').style.display = 'none';
  document.getElementById('sell-pt-tag').textContent = `✓ ${name}${phone?' · '+phone:''}`;
  document.getElementById('sell-pt-tag').style.display = '';
};

window.closeSellPkg = function() { document.getElementById('sell-pkg-overlay').style.display = 'none'; };

window.confirmSellPkg = async function() {
  if (!_sellPatientId) return _sellAlert('error','Please select a patient.');
  const sel = document.getElementById('sell-pkg-sel');
  const opt = sel.options[sel.selectedIndex];
  const pkgId = sel.value;
  const sessions = parseInt(opt?.dataset?.sessions||'1');
  const validity = parseInt(opt?.dataset?.validity||'90');
  const startDate = document.getElementById('sell-start').value;
  if (!startDate) return _sellAlert('error','Select a start date.');
  const endDate = new Date(startDate);
  endDate.setDate(endDate.getDate() + validity);
  const { error } = await supabase.from('patient_packages').insert({
    tenant_id: tenantId, patient_id: _sellPatientId, package_id: pkgId,
    sessions_total: sessions, sessions_used: 0,
    start_date: startDate, end_date: localDateStr(endDate),
    status: 'active',
    amount_paid: parseFloat(document.getElementById('sell-amount').value)||0,
    payment_mode: document.getElementById('sell-mode').value,
    notes: document.getElementById('sell-notes').value.trim()||null,
    sold_by: profile.id
  });
  if (error) return _sellAlert('error',safeErrorMessage(error,'Failed to sell package.'));
  closeSellPkg();
  if (_pkgTab==='sold') _loadSoldPkgs();
  _toast('✓ Package sold successfully');
};

function _sellAlert(type, msg) {
  const el = document.getElementById('sell-alert');
  el.textContent = msg;
  el.className = `alert show ${type}`;
}

// ════════════════════════════════════════════════
// §7h — FEATURE MODULES
// ════════════════════════════════════════════════
const _MODULE_META = [
  { key:'opd',         label:'OPD & Reception',         icon:'🩺', desc:'Patient registration, doctor queue, OPD setup, triage, teleconsult'  },
  { key:'ipd',         label:'IPD & Ward',               icon:'🏥', desc:'Admissions, discharge, bed management, OT, ANC, Kshara Sutra'       },
  { key:'pharmacy',    label:'Pharmacy & Dispensary',    icon:'💊', desc:'POS, inventory, purchase, formulary, suppliers, disposal register'    },
  { key:'lab',         label:'Diagnostics & Lab',        icon:'🔬', desc:'Pathology, radiology, AERB log, PCPNDT register'                     },
  { key:'panchakarma', label:'Panchakarma',              icon:'🌿', desc:'Therapy sessions, Palha Diet, PK scheduling'                         },
  { key:'emergency',   label:'Emergency OPD',            icon:'🚨', desc:'24×7 emergency case register, RMO log, observation beds, MLC'         },
  { key:'nursing',     label:'Nursing',                  icon:'👩‍⚕️', desc:'Vitals chart, MAR, intake-output, nursing notes, handovers'           },
  { key:'teleconsult', label:'Teleconsultation',         icon:'📹', desc:'Tele schedule, online consultation, video queue'                     },
  { key:'ncism',       label:'NCISM Compliance',         icon:'📋', desc:'Monthly reports, compliance monitor, teaching OPD, IQAC, PvPI'       },
  { key:'finance',     label:'Finance & Billing',        icon:'💰', desc:'Revenue dashboard, outstanding bills, GST reports, fee management'    },
  { key:'hr',          label:'Human Resources',          icon:'👥', desc:'Staff directory, duty roster, leave management, training records'     },
  { key:'mrd',         label:'Medical Records (MRD)',    icon:'🗂️', desc:'Patient file browser, statistics, diagnosis burden reports'           },
  { key:'quality',     label:'Quality Management',       icon:'⭐', desc:'Pharmacovigilance, IQAC, BMW waste, sterilisation, incident reports'  },
];

window.loadModules = async function() {
  const el = document.getElementById('modules-body');
  // Session 345c2b (TODO §162, the 8 Oct 2026 real check): the Tax & Invoicing card does not depend on the modules read --
  // lock + reload it FIRST, so on a revisit the previous visit's card is never left editable while the tenant read below is
  // in flight (a late reload used to wipe whatever was typed into it)
  _renderTaxSettings();                                      // Session 345c2a
  const { data: t, error } = await supabase
    .from('tenants').select('modules, type').eq('id', tenantId).single();
  if (error) { el.innerHTML = `<div class="alert show error">Error loading: ${_esc(safeErrorMessage(error, 'Could not load modules.'))}</div>`; return; }

  const defaults = await _getDefaultModules(t.type);
  if (!defaults) { el.innerHTML = '<div class="alert show error">Could not load the default modules for your organisation type.</div>'; return; }
  const saved    = t.modules || {};
  const effective = { ...defaults, ...saved };
  _renderCounterSaleSetting(saved.counter_sale !== false);
  _renderTreatmentRefundLimit(saved.treatment_refund_approval_limit);   // Session 392 T1b (D10 c)
  _renderReturnSettings();                                   // Session 344a
  renderOpdWorkflowSettings(document.getElementById('opd-workflow-setting'), { supabase, role, toast: m => _toast(m) });   // Session 347
  renderSelfSignupSetting(document.getElementById('self-signup-setting'), { supabase, role, tenantId, toast: m => _toast(m) });   // Session 366
  renderAskToAddSetting(document.getElementById('not-in-list-setting'), { supabase, role, tenantId, toast: m => _toast(m) });   // Session 386b-2b M2b (F24)
  renderAbdmShareSetting(document.getElementById('abdm-share-setting'), { supabase, role, tenantId, toast: m => _toast(m) });   // Session 367
  renderBayFlowSetting(document.getElementById('bay-flow-setting'), { supabase, toast: m => _toast(m) });   // Session 396 T1b-2 (D1)
  renderDeptTargetsSetting(document.getElementById('opd-dept-targets'), { supabase, role, toast: m => _toast(m) });   // Session 374B
  renderOverflowSetting(document.getElementById('screening-overflow-setting'), { supabase, toast: m => _toast(m) });   // Session 375 (§407)

  el.innerHTML = `
    <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:8px;padding:12px 16px;margin-bottom:18px;font-size:12.5px;color:#7a5200">
      <strong>Note:</strong> Defaults are set by your organisation type (<strong>${tenantTypeLabel(t.type)}</strong>).
      Toggle individual modules below. Changes take effect on next login.
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px" id="mod-grid">
      ${_MODULE_META.map(m => {
        const on = effective[m.key] === true;   // same rule as the server's _tenant_has_module() (Session 331)
        const isDefault = defaults[m.key] === true && saved[m.key] === undefined;
        return `<div class="mod-card" style="background:${on?'#f0fff4':'#fafafa'};border:1.5px solid ${on?'#a5d6b8':'#e0e0e0'};border-radius:8px;padding:12px 14px;display:flex;align-items:flex-start;gap:12px">
          <div style="font-size:20px;flex-shrink:0">${m.icon}</div>
          <div style="flex:1;min-width:0">
            <div class="mod-title" style="font-size:13px;font-weight:600;color:${on?'var(--green-deep)':'#888'}">${m.label}</div>
            <div style="font-size:11px;color:var(--text-muted);margin:2px 0 8px;line-height:1.4">${m.desc}</div>
            <label class="mod-label" style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px;font-weight:500;color:${on?'var(--green-mid)':'#aaa'}">
              <input type="checkbox" data-mod="${m.key}" ${on?'checked':''} data-onchange="_refreshModCard" data-onchange-a0="@this"
                style="width:16px;height:16px;accent-color:var(--green-mid);cursor:pointer"/>
              <span class="mod-state">${on ? 'Enabled' : 'Disabled'}</span>
              ${isDefault?'<span style="font-size:10px;color:var(--text-muted);font-weight:400">(default for your plan)</span>':''}
            </label>
          </div>
        </div>`;
      }).join('')}
    </div>`;

  document.getElementById('btn-save-modules').onclick = _saveModules;
};

// Session 385b (TODO §522): the Feature Modules checkbox calls this by name (data-onchange) -- it was a bare module function, never on
// window, so the card never changed on ticking (the save itself reads only the checkboxes and was not affected). It also wrote the word
// into childNodes[1] (the checkbox itself), so "Enabled / Disabled" would never have changed: the word now has its own span.
// Rehearsal step 3 (11 Nov 2026): the card was found by its style TEXT (div[style*="border-radius:8px"]); the first change rewrites the
// style attribute ("border-radius: 8px", with a space), so the SECOND tick found no card (TypeError). The parts now have their own classes.
window._refreshModCard = function _refreshModCard(chk) {
  const card = chk.closest('.mod-card');
  if (!card) return;
  const on = chk.checked;
  card.style.background = on ? '#f0fff4' : '#fafafa';
  card.style.border = `1.5px solid ${on ? '#a5d6b8' : '#e0e0e0'}`;
  const title = card.querySelector('.mod-title');
  if (title) title.style.color = on ? 'var(--green-deep)' : '#888';
  const lbl = chk.closest('.mod-label');
  if (lbl) lbl.style.color = on ? 'var(--green-mid)' : '#aaa';
  const word = card.querySelector('.mod-state');
  if (word) word.textContent = on ? 'Enabled' : 'Disabled';
};

async function _saveModules() {
  const checkboxes = document.querySelectorAll('#mod-grid input[data-mod]');
  const { data: t } = await supabase.from('tenants').select('type').eq('id', tenantId).single();
  const defaults = await _getDefaultModules(t?.type);
  if (!defaults) { _toast('Could not load the default modules — nothing was saved.'); return; }
  // Only save explicit overrides — skip keys where checkbox matches the default
  const overrides = {};
  checkboxes.forEach(c => {
    const key  = c.dataset.mod;
    const val  = c.checked;
    const def  = defaults[key] === true;
    if (val !== def) overrides[key] = val;   // only store when admin overrides the default
  });
  // tenants UPDATE RLS is super_admin only -- a dept_admin's update matched 0 rows with no
  // error and used to show a false "saved" (launch plan 0a Part D).
  if (role !== 'super_admin') { _toast('Only a Super Admin can change feature modules.'); return; }
  const { data: saved, error } = await supabase.from('tenants').update({ modules: overrides }).eq('id', tenantId).select('id');
  if (error) { _toast(safeErrorMessage(error, 'Save error.')); return; }
  if (!saved?.length) { _toast('Modules were not saved — your role cannot change them.'); return; }
  _toast('✓ Modules saved — changes take effect on next login');
}

// Session 341 (owner decision 5 Oct 2026): the counter (walk-in) sale switch -- ON unless this organisation's own
// super_admin switched it off; not a module (never in the grid above). Saved at once by set_counter_sale_enabled(),
// which re-checks the role and audits old -> new; the Feature Modules save never changes it. Built from DOM nodes.
function _renderCounterSaleSetting(on) {
  const box = document.getElementById('counter-sale-setting');
  if (!box) return;
  box.hidden = !hasModule('pharmacy');
  if (box.hidden) return;
  const canChange = role === 'super_admin';
  const mk = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text != null) e.textContent = text; return e; };
  const card = mk('div', `border-radius:8px;padding:14px 16px;margin-bottom:18px;border:1.5px solid ${on ? '#a5d6b8' : '#e0e0e0'};background:${on ? '#f0fff4' : '#fafafa'}`);
  const row = mk('div', 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap');
  const txt = mk('div');
  txt.append(mk('div', 'font-weight:600;font-size:14px;color:var(--green-deep)', '🛒 Counter sale (walk-in, no prescription)'),
    mk('div', 'font-size:12.5px;color:var(--text-mid);margin-top:2px',
      `${on ? 'ON' : 'OFF'} — ${on ? 'the pharmacy can sell to walk-in customers without a prescription (NDPS, Schedule H1 and H are always refused).'
                              : 'only prescriptions can be dispensed; the pharmacy cannot sell to walk-in customers.'}`));
  row.append(txt);
  if (canChange) {
    const btn = mk('button', "min-height:44px;padding:0 16px;border-radius:8px;font:600 13px 'DM Sans',sans-serif;cursor:pointer;"
      + (on ? 'background:#fff;color:var(--red,#c0392b);border:1.5px solid var(--red,#c0392b)' : 'background:var(--green-deep);color:#fff;border:1.5px solid var(--green-deep)'),
      on ? 'Switch OFF' : 'Switch ON');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const { data, error } = await supabase.rpc('set_counter_sale_enabled', { p_enabled: !on });
      if (error) { btn.disabled = false; _toast(safeErrorMessage(error, 'Could not change the counter sale setting.'), true); return; }
      _toast(`✓ Counter sale switched ${data?.enabled ? 'ON' : 'OFF'}`);
      _renderCounterSaleSetting(!!data?.enabled);
    });
    row.append(btn);
  }
  card.append(row);
  if (!canChange) card.append(mk('div', 'font-size:12px;color:var(--text-muted);margin-top:6px', "Only this organisation's Super Admin can change this."));
  box.replaceChildren(card);
}

// Session 392 T1b (D10 c, owner 24 Nov 2026): the treatment refund approval limit -- a refund of an unused OPD treatment deposit above it
// needs a second person (an active accountant / finance manager / Super Admin). Not set = Rs 5,000. Changed only by this organisation's
// ACTIVE Super Admin with a reason (set_treatment_refund_limit, audited); the server re-checks. Built from DOM nodes + textContent only.
function _renderTreatmentRefundLimit(value) {
  const box = document.getElementById('treatment-refund-setting');
  if (!box) return;
  box.hidden = false;
  const limit = value == null || value === '' ? 5000 : Number(value);
  const mk = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text != null) e.textContent = text; return e; };
  const card = mk('div', 'border-radius:8px;padding:14px 16px;margin-bottom:18px;border:1.5px solid #e0e0e0;background:#fafafa');
  card.append(mk('div', 'font-weight:600;font-size:14px;color:var(--green-deep)', '💸 Treatment refund approval limit'),
    mk('div', 'font-size:12.5px;color:var(--text-mid);margin-top:2px',
      `₹${limit.toLocaleString('en-IN')}${value == null ? ' (the default)' : ''} — a refund of an unused OPD treatment deposit above this needs a second person's approval (an accountant, the finance manager or the Super Admin; never the one who asks).`));
  if (role === 'super_admin') {
    const row = mk('div', 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px');
    const amt = mk('input', 'min-height:44px;width:130px'); amt.type = 'number'; amt.min = '0'; amt.step = '1'; amt.value = String(limit);
    amt.setAttribute('aria-label', 'New limit in rupees');
    const why = mk('input', 'min-height:44px;width:260px'); why.type = 'text'; why.maxLength = 300; why.placeholder = 'Reason (5-300 characters)';
    why.setAttribute('aria-label', 'Reason for the change');
    const btn = mk('button', "min-height:44px;padding:0 16px;border-radius:8px;font:600 13px 'DM Sans',sans-serif;cursor:pointer;background:var(--green-deep);color:#fff;border:1.5px solid var(--green-deep)", 'Save the limit');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const { data, error } = await supabase.rpc('set_treatment_refund_limit', { p_limit: amt.value === '' ? null : Number(amt.value), p_reason: why.value });
      btn.disabled = false;
      if (error) { _toast(safeErrorMessage(error, 'Could not change the refund limit.'), true); return; }
      _toast(`✓ Treatment refund approval limit: ₹${Number(data).toLocaleString('en-IN')}`);
      _renderTreatmentRefundLimit(data);
    });
    row.append(amt, why, btn);
    card.append(row);
  } else {
    card.append(mk('div', 'font-size:12px;color:var(--text-muted);margin-top:6px', "Only this organisation's Super Admin can change this."));
  }
  box.replaceChildren(card);
}

// Session 344a (owner decisions 6 Oct 2026, TODO §143): the four pharmacy return settings -- like the counter sale switch,
// not modules (never in the grid); values come from the server (get_pharmacy_return_settings, "not set" = the default);
// each is saved at once by its own setter, which re-checks that the caller is this organisation's ACTIVE super_admin and
// audits old -> new; the Feature Modules save never changes them. Built from DOM nodes + textContent only.
// Session 345c2a: 🧾 Tax & Invoicing -- for the super_admin and dept_admin (the server re-checks every change)
// Session 345c2b (TODO §159): ONE Tax & Invoicing card per page. Every visit to Feature Modules calls loadModules() ->
// here, after its own async load; re-mounting then replaced a card the user could already be typing in. Now the first
// visit mounts it and every later visit only reloads it (its forms are disabled while it reloads; stale replies ignored).
let _taxCard = null;
let _taxProfiles = null;   // Session 345j
function _renderTaxSettings() {
  const box = document.getElementById('tax-settings');
  if (!box) return;
  box.hidden = !(role === 'super_admin' || role === 'dept_admin');
  if (box.hidden) return;
  if (_taxCard && box.querySelector('[data-tax-settings]')) { _taxCard.reload(); _taxProfiles?.reload(); return; }
  _taxCard = mountTaxSettings(box, { supabase });
  // Session 345j (TODO §177): 🧮 Tax profiles, right under the card -- mounted once, reloaded on every later visit; a change there
  // reloads the card (its profile lists and readiness use the profiles)
  const tp = document.getElementById('tax-profiles');
  if (tp) { tp.hidden = false; _taxProfiles = mountTaxProfiles(tp, { supabase, onChange: () => _taxCard?.reload() }); }
}

async function _renderReturnSettings() {
  const box = document.getElementById('returns-settings');
  if (!box) return;
  box.hidden = !hasModule('pharmacy');
  if (box.hidden) return;
  const { data: st, error } = await supabase.rpc('get_pharmacy_return_settings');
  const mk = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text != null) e.textContent = text; return e; };
  if (error || !st) {
    box.replaceChildren(mk('div', 'font-size:12.5px;color:var(--red,#c0392b);margin-bottom:18px', safeErrorMessage(error, 'Could not load the pharmacy return settings.')));
    return;
  }
  const canChange = role === 'super_admin';
  const btnCss = on => "min-height:44px;padding:0 16px;border-radius:8px;font:600 13px 'DM Sans',sans-serif;cursor:pointer;"
    + (on ? 'background:#fff;color:var(--red,#c0392b);border:1.5px solid var(--red,#c0392b)' : 'background:var(--green-deep);color:#fff;border:1.5px solid var(--green-deep)');
  const save = async (rpc, args, okText, btn) => {
    btn.disabled = true;
    const { error: e } = await supabase.rpc(rpc, args);
    if (e) { btn.disabled = false; _toast(safeErrorMessage(e, 'Could not save the setting.'), true); return; }
    _toast(okText);
    _renderReturnSettings();
  };
  const card = mk('div', 'border-radius:8px;padding:14px 16px;margin-bottom:18px;border:1.5px solid #a5d6b8;background:#f0fff4');
  card.append(mk('div', 'font-weight:600;font-size:14px;color:var(--green-deep);margin-bottom:8px', '↩️ Pharmacy returns'));
  const row = (title, desc, control) => {
    const r = mk('div', 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:8px 0;border-top:1px solid var(--border,#e0e0e0)');
    const t = mk('div', 'flex:1;min-width:220px');
    t.append(mk('div', 'font-weight:600;font-size:13px;color:var(--text-dark,#1a1a1a)', title),
      mk('div', 'font-size:12.5px;color:var(--text-mid);margin-top:2px', desc));
    r.append(t);
    if (control) r.append(control);
    card.append(r);
  };
  const toggle = (on, rpc, label) => {
    if (!canChange) return null;
    const b = mk('button', btnCss(on), on ? 'Switch OFF' : 'Switch ON');
    b.type = 'button';
    b.addEventListener('click', () => save(rpc, { p_on: !on }, `✓ ${label} switched ${on ? 'OFF' : 'ON'}`, b));
    return b;
  };
  row('Accept customer returns', `${st.returns_accept ? 'ON' : 'OFF'} — ${st.returns_accept
    ? 'customers may return medicines (sealed and good goes back to stock; opened, damaged or expired goes to the disposal register).'
    : 'customer returns are refused; only a Super Admin or Dept Admin can cancel a wrongly entered bill, with a reason.'}`,
  toggle(st.returns_accept, 'set_returns_accept', 'Accept customer returns'));
  row('Returns need a second person’s approval', `${st.returns_need_approval ? 'ON' : 'OFF'} — ${st.returns_need_approval
    ? 'a return waits until a Super Admin or Finance Manager (never the person who asked, except an organisation’s only Super Admin) approves it.'
    : 'the person recording the return completes it at once (a reason is still required and everything is audited) — for a single-person dispensary.'}`,
  toggle(st.returns_need_approval, 'set_returns_need_approval', 'Second-person approval'));
  let winCtl = null;
  if (canChange) {
    winCtl = mk('div', 'display:flex;gap:8px;align-items:center');
    const inp = mk('input', "width:80px;min-height:44px;padding:0 10px;border:1.5px solid var(--border,#ccc);border-radius:8px;font:14px 'DM Sans',sans-serif");
    inp.type = 'number'; inp.min = '0'; inp.max = '90'; inp.step = '1'; inp.value = String(st.returns_window_days);
    inp.setAttribute('aria-label', 'Return window in days');
    const b = mk('button', btnCss(false), 'Save');
    b.type = 'button';
    b.addEventListener('click', () => {
      const n = Number(inp.value);
      if (!Number.isInteger(n) || n < 0 || n > 90) { _toast('Enter a whole number of days from 0 to 90.', true); return; }
      save('set_returns_window_days', { p_days: n }, `✓ Return window set to ${n} day(s)`, b);
    });
    winCtl.append(inp, mk('span', 'font-size:12.5px;color:var(--text-mid)', 'days'), b);
  }
  row('Return window', `${st.returns_window_days} day(s) after the sale for a partial return. A full cancel is possible on the day of the sale — except for a GST bill (Tax Invoice / Bill of Supply), which is never cancelled: every GST return issues a credit note.`, winCtl);
  const pol = mk('div', 'padding:8px 0;border-top:1px solid var(--border,#e0e0e0)');
  pol.append(mk('div', 'font-weight:600;font-size:13px;color:var(--text-dark,#1a1a1a)', 'Return policy line (printed only on pharmacy bills)'),
    mk('div', 'font-size:12.5px;color:var(--text-mid);margin:2px 0 6px', st.return_policy_line ? `Now: “${st.return_policy_line}”` : 'Now: empty — nothing is printed.'));
  if (canChange) {
    const wrap = mk('div', 'display:flex;gap:8px;flex-wrap:wrap');
    const inp = mk('input', "flex:1;min-width:240px;min-height:44px;padding:0 10px;border:1.5px solid var(--border,#ccc);border-radius:8px;font:14px 'DM Sans',sans-serif");
    inp.type = 'text'; inp.maxLength = 200; inp.value = st.return_policy_line || '';
    inp.setAttribute('aria-label', 'Return policy line');
    const b = mk('button', btnCss(false), 'Save');
    b.type = 'button';
    b.addEventListener('click', () => save('set_return_policy_line', { p_text: inp.value },
      inp.value.trim() ? '✓ Return policy line saved' : '✓ Return policy line cleared — nothing will be printed', b));
    const c = mk('button', btnCss(true), 'Clear');
    c.type = 'button';
    c.addEventListener('click', () => save('set_return_policy_line', { p_text: '' }, '✓ Return policy line cleared — nothing will be printed', c));
    wrap.append(inp, b, c);
    pol.append(wrap);
  }
  card.append(pol);
  // Session 345b: the default HSN a new medicine gets (tenants.modules 'default_medicine_hsn', not set = 30049011)
  const { data: itp } = await supabase.rpc('list_item_tax_profiles');
  const hsnRow = mk('div', 'padding:8px 0;border-top:1px solid var(--border,#e0e0e0)');
  hsnRow.append(mk('div', 'font-weight:600;font-size:13px;color:var(--text-dark,#1a1a1a)', 'Default HSN for new medicines'),
    mk('div', 'font-size:12.5px;color:var(--text-mid);margin:2px 0 6px', `Now: ${itp?.default_hsn || '30049011'} — used for every new medicine; another HSN or a tax profile is requested per medicine (Inventory → Tax & HSN, it needs approval).`));
  if (canChange) {
    const w = mk('div', 'display:flex;gap:8px;flex-wrap:wrap;align-items:center');
    const inp = mk('input', "width:140px;min-height:44px;padding:0 10px;border:1.5px solid var(--border,#ccc);border-radius:8px;font:14px 'DM Sans',sans-serif");
    inp.type = 'text'; inp.inputMode = 'numeric'; inp.maxLength = 9; inp.value = itp?.default_hsn || '30049011';
    inp.setAttribute('aria-label', 'Default HSN for new medicines (4, 6 or 8 digits)');
    const b = mk('button', btnCss(false), 'Save');
    b.type = 'button';
    b.addEventListener('click', () => {
      const v = inp.value.replace(/\s/g, '');
      if (!/^[0-9]{4}([0-9]{2}){0,2}$/.test(v)) { _toast('An HSN code is 4, 6 or 8 digits.', true); return; }
      save('set_default_medicine_hsn', { p_hsn: v }, `✓ Default HSN set to ${v}`, b);
    });
    w.append(inp, b);
    hsnRow.append(w);
  }
  card.append(hsnRow);
  if (!canChange) card.append(mk('div', 'font-size:12px;color:var(--text-muted);margin-top:6px', 'Only this organisation’s Super Admin can change these.'));
  box.replaceChildren(card);
}

// The organisation type's default modules -- from the server's module_defaults table (Session 331; this
// used to be a hard-coded copy). Returns { key: true } for each default, or null if it could not be read.
async function _getDefaultModules(type) {
  const { data, error } = await supabase.from('module_defaults').select('module_key').eq('tenant_type', type);
  if (error) return null;
  return Object.fromEntries((data || []).map(r => [r.module_key, true]));
}

// ── §21x NABH Accreditation ────────────────────────────────────────────────
window.loadNabhStatus = async function() {
  const el = document.getElementById('nabh-body');
  if (!el) return;
  const t = getCurrentTenant();
  if (!t) return;
  const level  = t.nabh_level || 'not_accredited';
  const expiry = t.nabh_expiry ? new Date(t.nabh_expiry) : null;
  const cert   = t.nabh_certificate_number || null;
  const today  = new Date();
  const daysLeft = expiry ? Math.ceil((expiry - today) / 86400000) : null;
  const levelMeta = {
    entry:           { label:'Entry Level', color:'#2d7a4f', bg:'#e8f5ee' },
    full:            { label:'Full Accreditation', color:'#1a4a2e', bg:'#b2d8bf' },
    not_accredited:  { label:'Not Accredited', color:'#8a9e90', bg:'#f5f5f5' },
  };
  const lm = levelMeta[level] || levelMeta.not_accredited;
  let expiryHtml = '';
  if (expiry) {
    const col = daysLeft !== null && daysLeft <= 60 ? '#dc2626' : '#4a6352';
    expiryHtml = `<div style="font-size:13px;color:${col}">Expiry: <strong>${expiry.toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric',timeZone:'UTC'})}</strong>${daysLeft !== null ? ` · ${daysLeft <= 0 ? '⚠ Expired' : daysLeft + ' days left'}` : ''}</div>`;
  }
  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
      <div style="background:${lm.bg};color:${lm.color};font-weight:700;font-size:15px;padding:6px 18px;border-radius:8px">${lm.label}</div>
      ${cert ? `<div style="font-size:12px;color:var(--text-mid)">Cert No: <strong>${_esc(cert)}</strong></div>` : '<div style="font-size:12px;color:var(--text-muted);font-style:italic">Certificate number not entered</div>'}
    </div>
    ${expiryHtml}
    ${level === 'not_accredited' ? '<div style="font-size:12px;color:#8a5c00;margin-top:8px;padding:8px 12px;background:#fffbe6;border-radius:6px;border:1px solid #f4d03f">⚠ NABH Entry Level accreditation is required for new college applications to NCISM (Regulation §3.16)</div>' : ''}`;
};

window.openNabhModal = function() {
  const t = getCurrentTenant();
  if (!t) return;
  const m = document.getElementById('nabh-edit-modal');
  document.getElementById('nabh-cert-no').value   = t.nabh_certificate_number || '';
  document.getElementById('nabh-level-sel').value = t.nabh_level || 'not_accredited';
  document.getElementById('nabh-expiry-inp').value = t.nabh_expiry ? t.nabh_expiry.slice(0,10) : '';
  m.style.display = 'flex';
};
window.closeNabhModal = function() { document.getElementById('nabh-edit-modal').style.display = 'none'; };
window.saveNabhDetails = async function() {
  const cert   = document.getElementById('nabh-cert-no').value.trim() || null;
  const level  = document.getElementById('nabh-level-sel').value;
  const expiry = document.getElementById('nabh-expiry-inp').value || null;
  const { error } = await supabase.from('tenants').update({
    nabh_certificate_number: cert, nabh_level: level, nabh_expiry: expiry,
  }).eq('id', tenantId);
  if (error) { alert(safeErrorMessage(error, 'Could not save NABH details.')); return; }
  closeNabhModal();
  // Refresh tenant in sessionStorage
  const { data: fresh } = await supabase.from('tenants').select('*').eq('id', tenantId).single();
  if (fresh) sessionStorage.setItem('ayurxpert_tenant', JSON.stringify(fresh));
  loadNabhStatus();
};

// ── §21c Monthly SDF Export ───────────────────────────────────────────────────
window.generateSDF = async function() {
  const month = document.getElementById('sdf-month').value;
  if (!month) { alert('Select a month'); return; }
  const from = month + '-01', to = monthEndStr(month);   // real month end (not '-31')
  const el = document.getElementById('sdf-content');
  el.textContent = 'Generating…';
  // Session 371B (plan session 370 B1): the OPD total = the SERVER's one NCISM count (ncism_opd_daily); the old "clinical" filter
  // counted nothing (reception never writes 'clinical'). The by-department line stays a count of visits (not tele) -- labelled so.
  const [visitsRes, admRes, staffRes, ncRes] = await Promise.all([
    fetchAllRows(() => supabase.from('visits').select('id,is_teleconsultation,visit_category,opds(ncism_code)').eq('tenant_id',tenantId).eq(OPD_ATTENDANCE_FIELD, true).gte('created_at',from+'T00:00:00+05:30').lte('created_at',to+'T23:59:59.999+05:30')),
    fetchAllRows(() => supabase.from('ipd_admissions').select('id,departments(ncism_code)').eq('tenant_id',tenantId).gte('admission_date',from).lte('admission_date',to)),
    supabase.from('profiles').select('id,role').eq('tenant_id',tenantId).eq('is_active',true),
    supabase.rpc('ncism_opd_daily', { p_from: from, p_to: to }),
  ]);
  if (ncRes.error) { el.textContent = safeErrorMessage(ncRes.error, 'The NCISM OPD count could not be loaded.'); return; }
  const ncismOpd = (ncRes.data || []).reduce((n, r) => n + Number(r.total || 0), 0);
  const visits = visitsRes.data || [];
  const adms   = admRes.data   || [];
  const staff  = staffRes.data || [];
  const clinicalVisits = visits.filter(v => !v.is_teleconsultation && isOpdAttendance(v.visit_category));   // Session 409g (U8)
  const teleVisits     = visits.filter(v => v.is_teleconsultation);
  const deptOPD = {}; clinicalVisits.forEach(v => { const c = v.opds?.ncism_code||'UNK'; deptOPD[c]=(deptOPD[c]||0)+1; });
  const deptIPD = {}; adms.forEach(a => { const c = a.departments?.ncism_code||'UNK'; deptIPD[c]=(deptIPD[c]||0)+1; });
  const roleCounts = {}; staff.forEach(s => { roleCounts[s.role]=(roleCounts[s.role]||0)+1; });
  el.innerHTML = `<div style="font-weight:600;font-size:14px;color:var(--green-deep);margin-bottom:10px">SDF Data — ${month}</div>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:12px">
      <div style="padding:10px;background:var(--green-light);border-radius:8px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">OPD patients (NCISM count)</div><div style="font-size:24px;font-weight:700;color:var(--green-deep)">${ncismOpd}</div></div>
      <div style="padding:10px;background:#e3f0ff;border-radius:8px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Teleconsultations</div><div style="font-size:24px;font-weight:700;color:#1a4080">${teleVisits.length}</div></div>
      <div style="padding:10px;background:#fdf3e2;border-radius:8px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">IPD Admissions</div><div style="font-size:24px;font-weight:700;color:var(--gold)">${adms.length}</div></div>
    </div>
    <div style="font-size:12px;margin-bottom:8px"><strong>OPD visits by Dept (not tele):</strong> ${Object.entries(deptOPD).map(([c,n])=>`${_esc(c)}:${n}`).join(' · ')||'—'}</div>
    <div style="font-size:12px;margin-bottom:8px"><strong>IPD by Dept:</strong> ${Object.entries(deptIPD).map(([c,n])=>`${_esc(c)}:${n}`).join(' · ')||'—'}</div>
    <div style="font-size:12px;margin-bottom:10px"><strong>Staff:</strong> ${Object.entries(roleCounts).map(([r,n])=>`${_esc(r)}:${n}`).join(' · ')}</div>
    <div style="font-size:11px;color:var(--text-muted);padding:10px;background:#f5faf7;border-radius:6px">Upload this data to NCISM SDF portal by the 10th. Copy dept-wise OPD + IPD figures into the portal fields.</div>`;
};

// ── §21w Monthly Hospital Statistics ─────────────────────────────────────────
let _statsData = {};
window.generateMonthlyStats = async function() {
  const month = document.getElementById('stat-month').value;
  if (!month) { alert('Select a month'); return; }
  // Real last day of the month — a fixed '-31' is an invalid date for 30-day months and February
  // (e.g. 2026-09-31), which made every query below fail with HTTP 400 and the statistics blank.
  const from = month + '-01', to = monthEndStr(month);
  const el = document.getElementById('stat-body');
  el.innerHTML = '<div style="color:var(--text-muted)">Generating…</div>';
  _statsData = {};   // 399d-P (T23): Print only after a complete, successful report
  // 399d-P (T24): OPD = the ONE NCISM count (ncism_opd_daily), as the SDF and the Monthly Report -- no longer non-tele visit rows
  const [opdCount, adm, bills, del, lab, act] = await Promise.all([
    _ncismOpdTotal(from, to),
    fetchAllRows(() => supabase.from('ipd_admissions').select('id').eq('tenant_id',tenantId).gte('admission_date',from).lte('admission_date',to)),
    fetchAllRows(() => supabase.from('bills').select('id,final_amount,status,bill_type,payer_type,document_status,payment_mode,payment_method,created_at').eq('tenant_id',tenantId).gte('created_at',from+'T00:00:00+05:30').lte('created_at',to+'T23:59:59.999+05:30')),
    supabase.from('deliveries').select('id').eq('tenant_id',tenantId).is('superseded_by',null).gte('delivery_date',from).lte('delivery_date',to),
    fetchAllRows(() => supabase.from('lab_orders').select('id').eq('tenant_id',tenantId).gte('created_at',from+'T00:00:00+05:30').lte('created_at',to+'T23:59:59.999+05:30')),
    supabase.rpc('finance_activity', { p_from: from, p_to: to }),            // Session 344a: returns by RETURN date
  ]);
  // 399d-P (T23): any failed read stops it -- no 0 that looks like real data, no Print
  const failed = [['admissions', adm], ['bills', bills], ['deliveries', del], ['lab orders', lab], ['returns and receipts', act]].filter(([, r]) => r?.error);
  if (failed.length || opdCount === null) {
    const why = [...(opdCount === null ? ['the NCISM OPD count'] : []), ...failed.map(([n]) => n)].join(', ');
    el.replaceChildren(Object.assign(document.createElement('div'), { textContent: `The statistics could not be generated (could not load: ${why}). No figure is shown — try again.` }));
    el.firstChild.setAttribute('data-report-failed', '1');
    el.firstChild.style.color = 'var(--red)';
    return;
  }
  const ipdCount  = (adm.data||[]).length;
  // Session 344a: net revenue = bills of the month at their original amount - returns / cancellations completed in the month
  const finS      = summarisePeriod(bills.data || [], act.data || { returns: [], receipts: [], legacy_collected: {} });
  const revenue   = finS.net, revGross = finS.gross, revReturns = finS.returns;
  const deliveries= (del.data||[]).length;
  const labCount  = (lab.data||[]).length;
  _statsData = { month, opdCount, ipdCount, revenue, revGross, revReturns, deliveries, labCount };
  el.innerHTML = `<div style="font-weight:600;font-size:14px;color:var(--green-deep);margin-bottom:10px">Hospital Statistics — ${month}</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;margin-bottom:12px">
      <div style="padding:10px;background:var(--green-light);border-radius:8px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">OPD patients seen (NCISM)</div><div style="font-size:26px;font-weight:700;color:var(--green-deep)">${opdCount}</div></div>
      <div style="padding:10px;background:#e3f0ff;border-radius:8px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">IPD Admissions</div><div style="font-size:26px;font-weight:700;color:#1a4080">${ipdCount}</div></div>
      <div style="padding:10px;background:#fdf3e2;border-radius:8px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Lab Tests</div><div style="font-size:26px;font-weight:700;color:var(--gold)">${labCount}</div></div>
      <div style="padding:10px;background:#f0e8ff;border-radius:8px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Deliveries</div><div style="font-size:26px;font-weight:700;color:#5a1a8b">${deliveries}</div></div>
      <div style="padding:10px;background:#fff8e1;border-radius:8px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Net Revenue</div><div style="font-size:20px;font-weight:700;color:#6b4c00">${formatINR(revenue)}</div><div style="font-size:10px;color:var(--text-muted)">gross ${formatINR(revGross)} − returns ${formatINR(revReturns)}</div></div>
    </div>
    <div style="font-size:11px;color:var(--text-muted);padding:10px;background:#f5faf7;border-radius:6px">Print PDF to publish on institutional website. NCISM Reg 11(6)(l) requires website publication by 10th of each month.</div>`;
};
// Statistics = letterhead (month) + the generated statistics only — it used to print the whole
// admin screen (sidebar, every other card).
window.exportStatsPDF = function() {
  if (!_statsData.month) { alert('Generate statistics first'); return; }
  const m = document.getElementById('stat-month').value;
  const label = m ? new Date(m + '-01T00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : _statsData.month; // ist-ok: local calendar date, same day everywhere
  printDocument([docHeader('Monthly Hospital Statistics', `§21w — NCISM Regulation 11(6)(l) · ${label}`), document.getElementById('stat-body')],
    { title: `Hospital Statistics — ${label}` });
};

// ── §21b NAMASTE Morbidity Export ──────────────────────────────────────────────
let _namsteData = [];
window.generateNAMSTE = async function() {
  const month = document.getElementById('namste-month').value;
  if (!month) { alert('Select a month'); return; }
  const from = month + '-01', to = monthEndStr(month);   // real month end (not '-31')
  const el = document.getElementById('namste-body');
  el.innerHTML = '<div style="color:var(--text-muted)">Fetching diagnosis data…</div>';
  const { data, error } = await fetchAllRows(() => supabase.from('consultation_notes')
    .select('diagnosis_namc_code,diagnosis_namc_label')
    .eq('tenant_id',tenantId).gte('created_at',from+'T00:00:00+05:30').lte('created_at',to+'T23:59:59.999+05:30')
    .not('diagnosis_namc_code','is',null));
  if (error) { el.innerHTML = `<div style="color:#c0392b">${_esc(safeErrorMessage(error, 'Could not load data.'))}</div>`; return; }
  // Session 807 (TODO §807, owner 12 Dec 2026): a NAMASTE normal-state code (VA-VH, e.g. VH-5 svastha) is not morbidity -- kept out of
  // the condition list and the CSV, counted on its own line
  const counts = {};
  let nonDisease = 0;
  (data||[]).forEach(cn => { const k = cn.diagnosis_namc_code; if (!k) return; if (isNonDiseaseNamc(k)) { nonDisease++; return; } if (!counts[k]) counts[k]={code:k,label:cn.diagnosis_namc_label||k,count:0}; counts[k].count++; });
  _namsteData = Object.values(counts).sort((a,b)=>b.count-a.count);
  // A2a §840 (owner decision 14): the name from namaste_codes by code -- Devanagari · readable (code), the English meaning below
  try {
    const byCode = await loadNamasteByCodes(supabase, _namsteData.map(d => d.code));
    _namsteData.forEach(d => { d.storedLabel = d.label; const r = byCode.get(d.code); if (r) { const pp = namasteParts(r, d.code); d.label = pp.text; d.english = pp.english; } });
  } catch { /* the stored labels stay */ }
  const ndLine = `<div id="namste-nondisease" style="font-size:12px;color:var(--text-mid);margin-bottom:10px">${_esc(NON_DISEASE_LABEL)}: ${nonDisease} (not counted as morbidity, not in the CSV)</div>`;
  if (!_namsteData.length) { el.innerHTML = `<div style="color:var(--text-muted)">No NAMASTE-coded disease diagnoses found. Ensure doctors are using dual-coding in consultations.</div>${ndLine}`; return; }
  el.innerHTML = `${ndLine}<div style="font-weight:600;font-size:14px;color:var(--green-deep);margin-bottom:10px">NAMASTE Morbidity — ${month} (${_namsteData.length} conditions)</div>
    <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:12px">
      <thead><tr style="background:#f5faf7"><th style="padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)">NAMC Code</th><th style="padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)">Condition</th><th style="padding:6px 10px;text-align:right;border-bottom:1.5px solid var(--border)">Cases</th></tr></thead>
      <tbody>${_namsteData.slice(0,20).map(d=>`<tr><td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;font-weight:600;color:var(--green-deep)">${_esc(d.code)}</td><td style="padding:6px 10px;border-bottom:1px solid #f0f4f2">${_esc(d.label)}${d.english?`<div style="font-size:11px;color:var(--text-muted)">${_esc(d.english)}</div>`:''}</td><td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;text-align:right;font-weight:600">${d.count}</td></tr>`).join('')}</tbody>
    </table>
    ${_namsteData.length>20?`<div style="font-size:11px;color:var(--text-muted);margin-bottom:8px">Showing top 20 of ${_namsteData.length}. Use CSV export for full list.</div>`:''}
    <div style="font-size:11px;color:var(--text-muted);padding:10px;background:#f5faf7;border-radius:6px">Export CSV and upload to CCRAS NAMASTE portal. NCISM Reg 39(8).</div>`;
};
window.exportNAMSTECSV = function() {
  if (!_namsteData.length) { alert('Generate the NAMASTE data first'); return; }
  // A2a: this is the CCRAS / NCISM upload file -- kept EXACTLY as before (3 columns, the official term as stored, no byte-order mark)
  // until the owner decides whether the upload file may carry the Devanagari + readable names (A2a report, owner question)
  const rows = [['NAMC Code','Condition','Cases']].concat(_namsteData.map(d=>[d.code,d.storedLabel??d.label,d.count]));
  const csv = rows.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = 'data:text/csv;charset=utf-8,'+encodeURIComponent(csv);
  a.download = `NAMASTE-morbidity-${document.getElementById('namste-month').value}.csv`;
  a.click();
};

// ── ABDM Bridge ───────────────────────────────────────────────────

// Session 158: per-tenant HFR Facility Registration — the platform's ABDM Bridge
// certification (SBXID_033899) is shared across every tenant, but each hospital still
// needs its own Health Facility Registry ID (tenants.hfr_id), which every abdm-hip/
// abdm-auth call resolves as X-HIP-ID / the HIU facility identity. Direct table write
// (not an RPC) since tenants_update RLS already scopes a super_admin to their own
// tenant.id — see the ABDM multi-tenant architecture note in CLAUDE.md.
window.loadFacilityRegistration = function() {
  const nameEl = document.getElementById('fac-tenant-name');
  if (nameEl) nameEl.textContent = tenant?.name || 'this organisation';
  const hfrInput  = document.getElementById('fac-hfr-id');
  const hiuInput  = document.getElementById('fac-hiu-id');
  const nameInput = document.getElementById('fac-hip-name');
  if (!hfrInput || !hiuInput) return;
  hfrInput.value = tenant?.hfr_id || '';
  hiuInput.value = (tenant?.abdm_hiu_id && tenant.abdm_hiu_id !== tenant?.hfr_id) ? tenant.abdm_hiu_id : '';
  if (nameInput && !nameInput.value) nameInput.value = (tenant?.name || '').replace(/[%$*#@(~&!]/g, '').slice(0, 15).trim();

  const statusEl = document.getElementById('fac-reg-status');
  if (statusEl) {
    statusEl.innerHTML = tenant?.hfr_id
      ? `<span style="color:#16a34a;font-weight:600">✅ Registered — Facility ID ${_esc(tenant.hfr_id)}</span>`
      : `<span style="color:#dc2626;font-weight:600">⚠️ Not registered — ABDM calls for ${_esc(tenant?.name || 'this organisation')} will silently fall back to the platform's default test facility until a Facility ID is entered below.</span>`;
  }

  // 399d-P (T3 / T51, owner 6 Dec 2026): the HFR ID is owned by the platform -- read-only for everyone on this page
  for (const el of [hfrInput, hiuInput, nameInput]) if (el) { el.readOnly = true; el.setAttribute('aria-readonly', 'true'); }
  const roNote = document.getElementById('fac-reg-readonly-note');
  if (roNote) roNote.style.display = '';
};

// 399d-P (T3): a stale page / the console can still name these -- they refuse, and NEVER call register_hip_service (active:false
// on a protected ID such as WASA's was the forbidden call) or update the Bridge URL. The buttons are gone; the names are off pageActions.
const _ABDM_PLATFORM_ONLY = 'The ABDM Facility ID and the Bridge are set by AyurXpert — contact support to change them.';
function _abdmPlatformOnly(statusId) {
  const el = document.getElementById(statusId);
  if (el) el.textContent = _ABDM_PLATFORM_ONLY;
  else _toast(_ABDM_PLATFORM_ONLY, true);
}

// Session 158's withdraw / re-register flow is removed from this page (399d-P, T3): registering, changing or deactivating a
// Facility ID is platform-only (TODO, server half with T51). Kept as refusals only.
window.deactivateFacilityRegistration = async function() { _abdmPlatformOnly('fac-reg-status'); };
window.saveFacilityRegistration = async function() { _abdmPlatformOnly('fac-reg-status'); };

// §320 (Session 362): the two public links of the organisation, each with a Copy button -- the hospital's own sign-in page and the
// teleconsultation timetable (consultant-availability.html). Built from DOM nodes; the links are public, nothing secret.
const PUBLIC_SITE = 'https://ayurxpert.com';
function _renderPublicLinks() {
  const box = document.getElementById('orgp-links');
  if (!box) return;
  box.querySelectorAll('.orgp-link-row').forEach(n => n.remove());
  const code = tenant?.tenant_code;
  if (!code) return;
  const links = [
    { id: 'orgp-link-login', label: 'Sign-in page', url: `${PUBLIC_SITE}/login.html?t=${encodeURIComponent(code)}` },
    { id: 'orgp-link-tele', label: 'Teleconsultation timetable (for patients)', url: `${PUBLIC_SITE}/consultant-availability.html?tenant=${encodeURIComponent(code)}` },
  ];
  for (const l of links) {
    const row = document.createElement('div');
    row.className = 'orgp-link-row';
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px';
    const lab = document.createElement('label');
    lab.htmlFor = l.id; lab.textContent = l.label;
    lab.style.cssText = 'flex-basis:100%;font-size:11px;font-weight:600;color:var(--text-mid);text-transform:uppercase;letter-spacing:.5px';
    const inp = document.createElement('input');
    inp.id = l.id; inp.type = 'text'; inp.readOnly = true; inp.value = l.url;
    inp.style.cssText = 'flex:1;min-width:220px;height:40px;border:1.5px solid var(--border);border-radius:8px;padding:0 10px;font:inherit;font-size:13px;background:var(--cream)';
    inp.addEventListener('focus', () => inp.select());
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn-outline btn-sm'; btn.textContent = 'Copy'; btn.style.minHeight = '44px';
    btn.setAttribute('aria-label', `Copy the ${l.label.toLowerCase()} link`);
    const st = document.createElement('span');
    st.setAttribute('role', 'status'); st.style.cssText = 'font-size:12px;color:var(--green-deep);min-width:52px';
    btn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(l.url); st.textContent = 'Copied'; }
      catch { inp.focus(); inp.select(); st.textContent = 'Press Ctrl+C'; }
      setTimeout(() => { st.textContent = ''; }, 2000);
    });
    row.append(lab, inp, btn, st);
    box.append(row);
  }
}

// Session 183 — "Organisation Profile" panel. register.html has a one-time logo/
// tagline/address/GSTIN upload at signup; nothing ever let an already-registered
// tenant edit or add these afterward (real gap, confirmed live — a tenant that
// registered before the logo feature existed, or just skipped it, had no
// self-service way to ever add one). Same visible-to-both/write-gated-to-
// super_admin pattern as the ABDM Bridge panel above.
window.loadOrgProfile = function() {
  const iAmSuperAdmin = role === 'super_admin';
  document.getElementById('orgp-tagline').value = tenant?.tagline || '';
  document.getElementById('orgp-address').value = tenant?.full_address || tenant?.address || '';
  document.getElementById('orgp-phone').value   = tenant?.phone || '';
  document.getElementById('orgp-gstin').value   = tenant?.gstin || '';
  document.getElementById('orgp-license').value = tenant?.license_number || '';

  const preview = document.getElementById('orgp-logo-preview');
  const placeholder = document.getElementById('orgp-logo-placeholder');
  if (tenant?.logo_url) {
    preview.src = tenant.logo_url;
    preview.style.display = '';
    placeholder.style.display = 'none';
  } else {
    preview.style.display = 'none';
    placeholder.style.display = '';
  }

  ['orgp-tagline','orgp-address','orgp-phone','orgp-gstin','orgp-license'].forEach(id => {
    document.getElementById(id).disabled = !iAmSuperAdmin;
  });
  document.getElementById('orgp-logo-btn').style.display = iAmSuperAdmin ? '' : 'none';
  document.getElementById('orgp-save-btn').style.display = iAmSuperAdmin ? '' : 'none';
  document.getElementById('orgp-readonly-note').style.display = iAmSuperAdmin ? 'none' : '';
  document.getElementById('orgp-status').textContent = '';
  _renderPublicLinks();   // §320 (Session 362)
  window.updateOrgPreview();
};

window.previewOrgLogo = function(input) {
  if (!input.files || !input.files[0]) return;
  const file = input.files[0];
  if (file.size > 2 * 1024 * 1024) {
    _toast('Logo must be under 2 MB. Please choose a smaller image.', 'error');
    input.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = e => {
    const preview = document.getElementById('orgp-logo-preview');
    preview.src = e.target.result;
    preview.style.display = '';
    document.getElementById('orgp-logo-placeholder').style.display = 'none';
    window.updateOrgPreview();
  };
  reader.readAsDataURL(file);
};

// Mirrors the form's current state (saved or still-unsaved) into the "how this
// appears on your documents" preview strip -- same layout the ABDM PDF/print
// letterhead actually uses, so this is a real preview, not a decorative mockup.
// Called on load, on every keystroke (data-oninput), and whenever a new logo
// file is chosen.
window.updateOrgPreview = function() {
  document.getElementById('orgp-preview-name').textContent = tenant?.name || 'Your Hospital Name';

  const tagline = document.getElementById('orgp-tagline').value.trim();
  const taglineEl = document.getElementById('orgp-preview-tagline');
  taglineEl.textContent = tagline;
  taglineEl.style.display = tagline ? '' : 'none';

  const address = document.getElementById('orgp-address').value.trim();
  const addressEl = document.getElementById('orgp-preview-address');
  addressEl.textContent = address;
  addressEl.style.display = address ? '' : 'none';

  const phone = document.getElementById('orgp-phone').value.trim();
  const gstin = document.getElementById('orgp-gstin').value.trim();
  const contactParts = [phone ? `Ph: ${phone}` : null, gstin ? `GSTIN: ${gstin}` : null].filter(Boolean);
  const contactEl = document.getElementById('orgp-preview-contact');
  contactEl.textContent = contactParts.join('   ·   ');
  contactEl.style.display = contactParts.length ? '' : 'none';

  const mainLogo = document.getElementById('orgp-logo-preview');
  const previewLogoEl = document.getElementById('orgp-preview-logo');
  if (mainLogo.style.display !== 'none' && mainLogo.src) {
    previewLogoEl.src = mainLogo.src;
    previewLogoEl.style.display = '';
  } else {
    previewLogoEl.style.display = 'none';
  }
};

window.saveOrgProfile = async function() {
  if (role !== 'super_admin') { alert('Only a Super Admin can update this.'); return; }
  const btn      = document.getElementById('orgp-save-btn');
  const statusEl = document.getElementById('orgp-status');
  btn.disabled = true;
  statusEl.textContent = 'Saving…';

  // A fresh timestamped path every save, never overwriting the previous logo's own
  // path — tenant-logos' only Storage policy is INSERT-only (confirmed live,
  // Session 183), so re-using the same path via upsert:true would need an UPDATE
  // policy this bucket has never had and would silently fail under RLS. The old
  // file is deleted best-effort afterward instead (a real DELETE policy now exists,
  // added this session) — a failure there is non-fatal, just an orphaned image.
  let newLogoUrl = null;
  const logoFile = document.getElementById('orgp-logo-file').files[0];
  const previousLogoUrl = tenant?.logo_url || null;
  if (logoFile) {
    const ext  = (logoFile.name.split('.').pop() || 'png').toLowerCase();
    const path = `${tenantId}/logo-${Date.now()}.${ext}`;
    const { error: uploadErr } = await supabase.storage.from('tenant-logos').upload(path, logoFile, { upsert: false });
    if (uploadErr) {
      btn.disabled = false;
      statusEl.innerHTML = `<span style="color:#dc2626">Logo upload failed: ${_esc(safeErrorMessage(uploadErr))}</span>`;
      return;
    }
    const { data: urlData } = supabase.storage.from('tenant-logos').getPublicUrl(path);
    newLogoUrl = urlData.publicUrl;
  }

  const tagline = document.getElementById('orgp-tagline').value.trim();
  const address = document.getElementById('orgp-address').value.trim();
  const phone   = document.getElementById('orgp-phone').value.trim();
  const gstin   = document.getElementById('orgp-gstin').value.trim();

  const { error } = await supabase.rpc('update_tenant_org_profile', {
    p_tagline: tagline || null, p_full_address: address || null,
    p_phone: phone || null, p_gstin: gstin || null, p_logo_url: newLogoUrl,
  });
  if (error) {
    btn.disabled = false;
    statusEl.innerHTML = `<span style="color:#dc2626">${_esc(safeErrorMessage(error, 'Could not save.'))}</span>`;
    return;
  }

  // Session 337 (TODO §132): the drug / pharmacy licence no. has its own audited RPC (old -> new in
  // audit_logs); tenants.license_number is not browser-writable. A no-change call writes nothing.
  const license = document.getElementById('orgp-license').value.trim();
  const { data: licRes, error: licErr } = await supabase.rpc('set_tenant_license', { p_license_number: license || null });
  btn.disabled = false;
  if (licErr) {
    const errSpan = document.createElement('span');
    errSpan.style.color = '#dc2626';
    errSpan.textContent = safeErrorMessage(licErr, 'Profile saved, but the licence no. could not be saved.');
    statusEl.replaceChildren(errSpan);
    return;
  }

  if (tenant) {
    tenant.license_number = licRes?.license_number ?? (license || null);
    tenant.tagline = tagline || null;
    tenant.full_address = address || null;
    tenant.phone = phone || null;
    tenant.gstin = gstin || null;
    if (newLogoUrl) tenant.logo_url = newLogoUrl;
    try { sessionStorage.setItem(SESSION_KEYS.TENANT, JSON.stringify(tenant)); } catch {}
  }
  document.getElementById('orgp-logo-file').value = '';
  // Real bug found live (Session 183): the save itself worked, but nothing ever
  // re-rendered the visible logo preview/placeholder afterward -- loadOrgProfile()
  // re-reads every field (including the preview image) from the tenant object just
  // updated above, so it stays visually in sync with what was actually saved. Must
  // run BEFORE the success message below, since it also clears orgp-status.
  window.loadOrgProfile();
  statusEl.innerHTML = `<span style="color:#16a34a;font-weight:600">✅ Saved.</span>`;

  // Best-effort cleanup of the old logo file — never blocks the save above, which
  // already succeeded and is what actually matters.
  if (newLogoUrl && previousLogoUrl) {
    try {
      const marker = '/tenant-logos/';
      const idx = previousLogoUrl.indexOf(marker);
      if (idx !== -1) {
        const oldPath = decodeURIComponent(previousLogoUrl.slice(idx + marker.length));
        await supabase.storage.from('tenant-logos').remove([oldPath]);
      }
    } catch (e) { console.warn('[org-profile] old logo cleanup failed (non-fatal):', e?.message); }
  }
};

// 399d-P (T62, owner 6 Dec 2026): Check Current URL, Update URL and Fetch Services are platform-only -- abdm-auth answers them only for an
// active platform admin (abdm-auth/index.ts BRIDGE_ADMIN_ACTIONS) and writes an abdm_audit_logs row on every call, refused or not.
// Removed from this page; the names are kept as refusals for a stale page and are off pageActions.
window.checkBridgeUrl = async function() { _abdmPlatformOnly('fac-reg-status'); };
window.updateBridgeUrl = async function() { _abdmPlatformOnly('fac-reg-status'); };
window.checkBridgeServices = async function() { _abdmPlatformOnly('fac-reg-status'); };

window.loadAbdmCallbacks = async function() {
  const el = document.getElementById('abdm-callbacks-body');
  el.textContent = 'Loading…';
  const { data, error } = await supabase
    .from('abdm_callbacks')
    .select('id, callback_type, payload, created_at, processed')
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) { el.textContent = safeErrorMessage(error, 'Could not load callbacks.'); return; }
  if (!data?.length) {
    el.innerHTML = '<span style="color:#dc2626;font-weight:600">⚠️ No callbacks received yet. If you scanned a QR and nothing shows here, contact AyurXpert support.</span>';   // 399d-P (owner 6 Dec)
    return;
  }
  el.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px">
    <thead><tr style="background:#f5faf7">
      <th style="padding:6px 10px;text-align:left">Time</th>
      <th style="padding:6px 10px;text-align:left">Type</th>
      <th style="padding:6px 10px;text-align:left">Processed</th>
    </tr></thead>
    <tbody>${data.map(c=>`<tr style="border-top:1px solid #eee">
      <td style="padding:6px 10px;color:var(--text-muted)">${new Date(c.created_at).toLocaleTimeString(undefined, { timeZone: 'Asia/Kolkata' })}</td>
      <td style="padding:6px 10px;font-weight:600;color:var(--green-deep)">${_esc(c.callback_type)}</td>
      <td style="padding:6px 10px">${c.processed ? '✅' : '⏳'}</td>
    </tr>`).join('')}</tbody>
  </table>`;
};

// 399d-P (T53, owner 6 Dec 2026): the demographic discovery test is platform-only -- removed from the organisation page; the name
// stays as a refusal for a stale page and is off pageActions (the server half -- abdm-hip refusing it for an organisation -- is with T51 / T53).
window.testDiscoverMatch = async function() { _abdmPlatformOnly('fac-reg-status'); };
