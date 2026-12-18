// Session 167: this page used to create its OWN separate Supabase client here
// (createClient(SUPABASE_URL, SUPABASE_ANON_KEY), a pre-existing pattern in this specific
// file) instead of the shared singleton every other page imports. Adding the roster-changed
// check first tried fixing that check's own race condition by ALSO importing the shared
// singleton alongside this file's existing client -- which was the wrong shape of fix: it left
// TWO GoTrueClient instances alive on the same page sharing the same localStorage auth key,
// confirmed live (Dr. Venkatesh's real console) as "Multiple GoTrueClient instances detected...
// may produce undefined behavior" -- and very likely also the cause of the CSP connect-src
// blocks seen alongside it, both a direct regression from that first attempt. Fixed properly
// this time: nursing.js now uses the ONE shared singleton for everything, same as roster.js and
// every other page already does -- eliminating the second client, not adding a third fix on top
// of the wrong one. Confirmed safe first: nursing.js's own client had zero .auth.* listeners or
// realtime channel usage of its own to lose -- every use throughout this file is a plain
// .from(...) query, a mechanical, behavior-preserving substitution.
import { supabase } from '../core/db/supabaseClient.js';
import { canRecordClinical, allergyVerifyNote } from '../utils/clinicalWriters.js';   // Session 406 (§841)
import { requireAuth, getCurrentProfile, getCurrentTenant } from '../core/auth.js';
import { canWardCharge, isServerPosted } from '../utils/chargeRights.js';   // Session 386b-1 (§548)
import { initNavbar } from '../components/navbar.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { logAudit } from '../core/auditLogger.js';
import { loadOpenChargeIssues, renderOpenChargeIssues, askInPage } from '../modules/billing/unpricedItems.js';   // Session 386a
import { renderLockedCharges } from '../modules/billing/lockedCharges.js';   // Session 386b-2b (§564, D3)
import { renderPromoBanner } from '../components/promoBanner.js';
import { checkRosterChanged } from '../modules/roster/scheduleChangeIndicator.js';
import { fetchMyDuty, renderMyDutyHtml, renderTodayHtml } from '../modules/roster/myDutyWidget.js';
import { shiftTimes, shiftNames } from '../config/ncism.js';
import { IPD_MEDICAL_BED_CODES, IPD_SURGICAL_BED_CODES } from '../config/ncismStaffCompliance.js';
import { computeNurseBedSlice } from '../modules/roster/realBedSlicing.js';
import { todayLocalStr, istDateOf, istHourMinute, fmtISTDate } from '../utils/dateUtils.js';
import { notify } from '../components/notify.js';
import { printDocument, docHeader } from '../utils/printDocument.js';
import { stayDays } from '../modules/ipd/stayDays.js';
import { abdmOn } from '../modules/abdm/comingSoon.js';   // Session 379a
import { mountQuickSittingsToday } from '../modules/billing/treatmentAccounts.js';   // Session 392 T1b (D19-c; replaces the 386d-1 list)
import { renderPatientSittings } from '../modules/scheduler/patientSittings.js';      // Session 391 T1a-2

// Session 255: trainee_doctor (posted PG/intern) added -- Dr. Venkatesh confirmed
// posted interns/PGs need real IPD case-sheet access, not just Snehapana sign-recording
// specifically. Scoping their view to their actual posting (matching doctor.js's
// trainee_postings/scope_department_id pattern) is a real, separate follow-up -- not
// attempted here, so a trainee_doctor currently sees this page exactly as a doctor
// would (unscoped), same honest-gap discipline as everywhere else in this arc.
requireAuth(['nurse','nurse_manager','super_admin','dept_admin','doctor','trainee_doctor']);
initNavbar();
wireDelegatedEvents();

const profile   = getCurrentProfile();
const tenant    = getCurrentTenant();
const tenantId  = tenant?.id;
// Session 386d-1 (L12): today's OPD procedures + Mark done (the server decides who)
setTimeout(() => mountQuickSittingsToday(document.getElementById('opd-proc-today'), { supabase }), 0);
const userId    = profile?.id;
const _ctx      = { tenantId, userId, userName: profile?.full_name };
// Session 386b-1 (§548): add / cancel / lock IPD charges only for the ward nurse / nurse manager (primary or second role), the MS and
// the Super Admin -- the server decides (_ipd_charge_ward_ok); doctors and everyone else see the list read-only. (Was: trainees only hidden.)
const _canWardCharge = canWardCharge(profile);
if (!_canWardCharge) {
  const lockBtn = document.getElementById('btn-lock-charges');
  if (lockBtn) lockBtn.style.display = 'none';
  const addBlock = document.getElementById('recon-add-block');
  if (addBlock) addBlock.hidden = true;
  const viewOnly = document.getElementById('recon-view-only');
  if (viewOnly) viewOnly.hidden = false;
}
function _esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

let _admissions = [];
let _activeAdm  = null;
let _activeTab  = 'vitals';
let _shift      = 'morning';
// Session 179: the logged-in nurse's own real per-nurse bed-number slice (realBedSlicing.js),
// set by _autoSelectFromDuty() when a "myslice" ward-select option is generated for her --
// null for any other role/viewer, or a nurse with no real beds configured yet for her ward.
let _mySliceDeptIds = null;
let _mySliceNumbers = null;
let _mySliceLabel   = '';

// ── Init ──────────────────────────────────────────────────────────────────────
document.getElementById('nursing-date').value = todayLocalStr();
document.getElementById('io-date-label').textContent = new Date().toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Kolkata'});
renderPromoBanner('promo-banner', { supabase, tenantId });

// Session 167: "your schedule changed" indicator -- plain `nurse` role only (nurse_manager/
// admins already know when they just published something, and Generate Roster only ever
// schedules staff_nurse/ward_sister/anm designations, never nursing_superintendent/deputy, so a
// nurse_manager has no "own shifts" for this to even apply to). Fire-and-forget, non-blocking --
// never awaited by anything else on this page, purely additive to the existing boot sequence.
if (profile?.role === 'nurse') {
  checkRosterChanged(supabase, tenantId, userId).then(({ changed, count }) => {
    if (!changed) return;
    // count crosses a module boundary -- always a real integer by construction
    // (scheduleChangeIndicator.js's `count || 0`), but coerced explicitly here anyway so it can
    // only ever render as digits, matching the house rule of never trusting a value's origin
    // when it lands in innerHTML.
    const n = Number(count) || 0;
    const el = document.getElementById('roster-change-banner');
    el.innerHTML = `🔔 <strong>Your duty roster has changed</strong> — ${n} new or updated shift${n === 1 ? '' : 's'} published. <a href="roster.html">View my roster →</a>`;
    // Real bug found live (Session 167, Dr. Venkatesh testing as nursingip1@sdm.com): this file's
    // own .alert{display:none} class rule (line ~34) still applies even after clearing the
    // inline style -- `el.style.display=''` only removes an inline override, it doesn't beat a
    // class-level CSS rule. This file already has an established .alert.show{display:block}
    // convention for exactly this (see _alert(), used by #alert-box) -- this banner just never
    // used it. The check/data/DOM-write were all correct the whole time; the banner was silently
    // rendering with content, just invisible -- explains why zero console errors ever appeared.
    el.classList.add('show');
  }).catch(err => console.error('[roster-change-banner]', err)); // was silently swallowed before -- now at least visible in devtools if this isn't the whole fix
}

// Session 168: permanent "My Duty" card -- this cycle's + next cycle's duty postings for the
// logged-in nurse, shown every time this page loads (not just when something recently changed,
// unlike the banner above). Same `role === 'nurse'` scoping as that banner and for the same
// reason -- nurse_manager/admin viewers aren't personally scheduled by the roster solver, so
// there'd be nothing real to show them. Fire-and-forget, non-blocking.
//
// Session 168 follow-up (Dr. Venkatesh, same day, after seeing it live): only today's duty (or
// "Day Off") stays permanently visible; the full This/Next period grid starts collapsed and
// expands on click -- see toggleMyDuty() below and #my-duty-full/.show in nursing.html's CSS.
window.toggleMyDuty = function(headerEl) {
  const full = document.getElementById('my-duty-full');
  const chevron = document.getElementById('my-duty-chevron');
  const open = full.classList.toggle('show');
  headerEl.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (chevron) chevron.textContent = open ? '▴' : '▾';
};

// Session 179 real bug fix: this page used to list EVERY active org-wide department in the ward
// selector (32 on SDM -- Administration/Pharmacy/etc alongside the nursing-roster's own pooled
// STAFFING zone abstractions like "Medical In-Patients"/"Surgical In-Patients", which own ZERO
// real beds themselves -- see IPD_MEDICAL_BED_CODES/IPD_SURGICAL_BED_CODES import above). None
// of those are ever a place a nurse actually charts a real patient. The true charting wards are
// exactly whichever departments own rows in `beds` -- querying that directly (rather than hand-
// listing NCISM codes here) means this list stays correct automatically if a tenant's bed
// layout ever changes, and can never drift from what admin.html/roster.html already treat as
// the real wards.
const { data: bedRows } = await supabase.from('beds').select('department_id').eq('tenant_id', tenantId);
const wardDeptIds = [...new Set((bedRows||[]).map(b => b.department_id).filter(Boolean))];
const { data: depts } = await supabase.from('departments')
  .select('id,name,ncism_code').eq('tenant_id', tenantId).eq('is_active', true)
  .in('id', wardDeptIds.length ? wardDeptIds : ['00000000-0000-0000-0000-000000000000'])
  .order('name');
const wardSel = document.getElementById('ward-select');
const deptNameById = {};
(depts||[]).forEach(d => { deptNameById[d.id] = d.name; });

// Session 205 follow-up: Shift Handover's "Incoming Nurse" was a free-text input with zero
// link to profiles -- now a real staff picker of active nurses in this tenant. Options are
// keyed by name (nursing_handovers.incoming_nurse stays a plain text column, matching
// outgoing_nurse and every other free-text field this table already has -- deliberately not a
// new FK/id column for this). Scoped to role='nurse' only (not nurse_manager/doctor/etc.),
// matching account-settings.js's covering-colleague same-role convention.
const { data: nurseRows } = await supabase.from('profiles')
  .select('full_name').eq('tenant_id', tenantId).eq('role', 'nurse').eq('is_active', true)
  .order('full_name');
(function renderIncomingNursePicker() {
  const sel = document.getElementById('ho-in-nurse');
  if (!sel) return;
  (nurseRows||[]).forEach(n => {
    if (!n.full_name) return;
    const opt = document.createElement('option');
    opt.value = n.full_name; opt.textContent = n.full_name;
    sel.appendChild(opt);
  });
})();

// Session 179 real design correction (Dr. Venkatesh, live testing): a nurse is never actually
// posted to one specific real ward here -- her duty_roster row posts her to a POOLED zone
// ("Medical In-Patients" = Kayachikitsa + Kaumarabhritya + Agada Tantra combined, per NCISM's
// 1-nurse-per-N-beds ratio spanning all of them together), and she's responsible for admitted
// patients across every real ward in that zone at once. Listing each real ward as its own
// separate dropdown option (the previous fix) was still wrong -- picking just "Kayachikitsa"
// would silently hide her patients admitted to Kaumarabhritya/Agada Tantra. Confirmed which
// real wards are ACTUALLY pooled vs individually rostered by reading duty_roster itself (not
// guessed): Panchakarma has its own dedicated 350 duty_roster rows tagged directly to its own
// department id, its nurses are never rostered through a zone -- but Kayachikitsa/
// Kaumarabhritya/Agada Tantra/Shalya Tantra/Shalakya Tantra/Prasuti & Stri Roga have ZERO
// standalone rows, every one of their nurses is rostered through "Medical/Surgical In-Patients"
// instead. Queried fresh here (not hardcoded) so this keeps working if a tenant's rostering
// pattern ever differs.
// Session 179 real bug fix (Dr. Venkatesh, live correction): this used to treat ANY duty_roster
// presence as "already separately ward-staffed" -- which wrongly excluded Panchakarma from the
// Medical In-Patients zone. Panchakarma's own duty_roster rows are ALL shift_type='general'
// (confirmed live: 100% of them) -- that's this codebase's existing category for day-only
// procedure-room/OPD-type duty (Abhyanga/Vamana/Virechana treatments, 1pm-5pm), never 24x7 ward
// nursing (see js/config/ncism.js's NURSING_24X7_NAMES vs NURSING_GENERAL_DUTY_CODES split).
// Panchakarma's real IPD-admitted ward patients (25 beds: Male/Female General, Twin Sharing,
// Private, Deluxe, Dormitory) had NO round-the-clock roster coverage at all as a result -- a
// real gap, not a display bug. Fixed by only counting a department as separately ward-rostered
// if it has actual round-the-clock (morning/afternoon/night) duty_roster rows -- 'general'-only
// presence no longer excludes it from zone-pooling. Panchakarma now correctly pools into
// Medical In-Patients (60 real beds total: KAY+KAU+AGD+PK), matching the staffing formula's own
// 60-bed count (IPD_MEDICAL_BED_CODES) exactly -- the two numbers can no longer disagree.
const { data: rosterDeptRows } = await supabase.from('duty_roster').select('department_id,shift_type').eq('tenant_id', tenantId);
const rosterDeptIdSet = new Set((rosterDeptRows||[]).filter(r => r.shift_type !== 'general').map(r => r.department_id));
const { data: zoneDepts } = await supabase.from('departments')
  .select('id,name,category').eq('tenant_id', tenantId).in('category', ['IPD_MEDICAL','IPD_SURGICAL']);
const zoneMemberIds = {}; // zoneDeptId -> [real bed-owning ward dept ids pooled under it]
(zoneDepts||[]).forEach(z => {
  const memberCodes = z.category === 'IPD_MEDICAL' ? IPD_MEDICAL_BED_CODES : IPD_SURGICAL_BED_CODES;
  const members = (depts||[]).filter(d => memberCodes.includes(d.ncism_code) && !rosterDeptIdSet.has(d.id));
  if (members.length) zoneMemberIds[z.id] = members.map(d => d.id);
});
(zoneDepts||[]).forEach(z => {
  const members = zoneMemberIds[z.id];
  if (!members || !members.length) return;
  const memberNames = members.map(id => deptNameById[id]).filter(Boolean);
  const opt = document.createElement('option');
  opt.value = 'zone:' + z.id;
  opt.textContent = `${z.name} (${memberNames.join(', ')})`;
  wardSel.appendChild(opt);
});
(depts||[]).forEach(d => {
  const pooledIntoAZone = Object.values(zoneMemberIds).some(ids => ids.includes(d.id));
  if (pooledIntoAZone) return; // already represented via its zone option above, not on its own
  const opt = document.createElement('option');
  opt.value = d.id; opt.textContent = d.name + (d.ncism_code ? ' ('+d.ncism_code+')' : '');
  wardSel.appendChild(opt);
});

// Session 179 real bug fix: the shift pills below were static HTML hard-coded to the OLD
// equal_8x3 pattern's names/times (6am-2pm etc, internal value "evening") -- a tenant's actual
// configured pattern (nursing-roster-template.html's Shift Pattern card) can be six_six_twelve
// instead (8-2 / 2-8 / 8-8, Dr. Venkatesh's real reported times), and this page never looked it
// up at all. Rendered dynamically from the exact same shiftNames()/shiftTimes() every other
// roster page already uses, so this page can never disagree with the real published schedule.
// Internal value "afternoon" (not the old "evening") matches the shift_type value duty_roster
// and every other roster page already use.
const { data: shiftSettings } = await supabase.from('nursing_roster_settings')
  .select('shift_pattern').eq('tenant_id', tenantId).maybeSingle();
const _shiftPattern = shiftSettings?.shift_pattern || 'six_six_twelve';
const _shiftLabels = shiftNames(_shiftPattern);
const _shiftTimesMap = shiftTimes(_shiftPattern);
const _shiftIcons = { morning: '🌅', afternoon: '🌆', night: '🌙' };
(function renderShiftPills() {
  const wrap = document.getElementById('shift-pills-wrap');
  if (!wrap) return;
  wrap.innerHTML = ['morning','afternoon','night'].map((s, i) => {
    const label = _esc(_shiftLabels[s] || s);
    const time = _esc(_shiftTimesMap[s] || '');
    return `<button class="shift-pill${i===0?' active':''}" title="${time}" data-onclick="setShift" data-onclick-a0="@this" data-onclick-a1="${s}">${_shiftIcons[s]||''} ${label}</button>`;
  }).join('');
})();

// Session 168: permanent "My Duty" card -- this cycle's + next cycle's duty postings for the
// logged-in nurse, shown every time this page loads (not just when something recently changed,
// unlike the banner above). Same `role === 'nurse'` scoping as that banner and for the same
// reason -- nurse_manager/admin viewers aren't personally scheduled by the roster solver, so
// there'd be nothing real to show them. Fire-and-forget, non-blocking.
//
// Session 168 follow-up (Dr. Venkatesh, same day, after seeing it live): only today's duty (or
// "Day Off") stays permanently visible; the full This/Next period grid starts collapsed and
// expands on click -- see toggleMyDuty() below and #my-duty-full/.show in nursing.html's CSS.
//
// Session 179: Dr. Venkatesh's explicit ask -- "as the nurse is posted through duty roster
// these things [ward + shift] should be auto selected by the HMS as per the respective nurse
// login." Reuses this SAME fetchMyDuty() call (no second duty_roster query) -- see
// _autoSelectFromDuty() below for how a pooled zone posting ("Medical In-Patients") auto-selects
// its own "zone:<id>" option, showing patients across all of that zone's real member wards.
if (profile?.role === 'nurse') {
  fetchMyDuty(supabase, tenantId, userId).then(async data => {
    if (!data) return; // fetchMyDuty() already logged the specific error; nothing to render
    document.getElementById('my-duty-today').innerHTML = renderTodayHtml(data);
    document.getElementById('my-duty-body').innerHTML = renderMyDutyHtml(data);
    document.getElementById('my-duty-card').style.display = '';
    await _autoSelectFromDuty(data);
  }).catch(err => console.error('[my-duty-card]', err));
}

// Session 179: auto-selects ward + shift from the nurse's OWN today's duty_roster row(s) --
// prefers her "home" posting over a relief/extra-duty one if she has both today (matches
// Nursing IP 1's real SDM data: a home slot + a same-dept/shift relief slot on the same day).
// Shift is always unambiguous and gets auto-selected outright. Ward selection just picks
// whichever real <option> the ward-select above already built for her posted department --
// a standalone real ward (e.g. Panchakarma) selects directly; a pooled zone (Medical/Surgical
// In-Patients) selects its "zone:<id>" option directly too, which loadWardPatients() expands
// into all of that zone's real member wards' patients at once (see its own comment). No
// separate ncism_code/category lookup needed here anymore -- the dropdown's own <option> set is
// the single source of truth for what she can be posted to, built from the exact same real
// duty_roster data this function reads.
async function _autoSelectFromDuty(data) {
  const todays = (data.currentRows||[]).filter(r => r.shift_date === data.periods.today);
  if (!todays.length) return; // Day Off -- nothing to auto-select, leave the manual controls as-is
  const primary = todays.find(r => !r.is_relief_assignment) || todays[0];
  const note = document.getElementById('auto-posting-note');
  const shiftLabel = _shiftLabels[primary.shift_type] || primary.shift_type;
  const deptName = data.deptNames[primary.department_id] || '—';

  // Shift: always unambiguous.
  const shiftBtn = document.querySelector(`#shift-pills-wrap [data-onclick-a1="${primary.shift_type}"]`);
  if (shiftBtn) window.setShift(shiftBtn, primary.shift_type);

  const zoneOptValue = 'zone:' + primary.department_id;
  const hasDirectOption = [...wardSel.options].some(o => o.value === primary.department_id);
  const hasZoneOption = [...wardSel.options].some(o => o.value === zoneOptValue);

  if (!hasDirectOption && !hasZoneOption) {
    // Neither a real standalone ward nor one of the pooled IPD zones -- genuinely one of this
    // HMS's other nursing-duty places (OPD/Screening/Diagnostics/Operation Theatre/Labour Room/
    // Panchakarma Treatment Room), each with its own dedicated page. Telling her to "pick a
    // ward below" here would be actively misleading -- there isn't one on THIS page for a
    // posting like that.
    if (note) {
      note.style.display = '';
      note.textContent = `📍 Your duty roster posts you to ${deptName} (${shiftLabel} shift) today. This page covers IPD ward nursing — if today's posting is OPD/Screening/Diagnostics/OT/Labour Room/Panchakarma Treatment Room duty, use that module's own page instead.`;
    }
    return;
  }

  const deptIdsForSlice = hasDirectOption ? [primary.department_id] : (zoneMemberIds[primary.department_id] || []);

  // Session 179 (Dr. Venkatesh's explicit ask): a real per-nurse bed-number slice, tied to
  // actual `beds.bed_number` values -- see realBedSlicing.js's own module comment for the full
  // design reasoning (pure numeric slicing, no ward-type-awareness, generic across any tenant's
  // configuration). Needs her real slot_index (now selected by fetchMyDuty()) and how many
  // total slots exist for this exact department+shift+date -- queried fresh since fetchMyDuty()
  // only returns HER OWN rows, not her colleagues' (a real, small, one-off query -- deliberately
  // not folded into the shared module, which stays DB-shape-agnostic about slot counting).
  let mySlice = null;
  if (primary.slot_index != null && deptIdsForSlice.length) {
    const { data: slotRows } = await supabase.from('duty_roster').select('slot_index')
      .eq('tenant_id', tenantId).eq('department_id', primary.department_id)
      .eq('shift_type', primary.shift_type).eq('shift_date', data.periods.today);
    const totalSlots = Math.max(0, ...(slotRows||[]).map(r => r.slot_index || 0));
    if (totalSlots > 0) {
      mySlice = await computeNurseBedSlice(supabase, tenantId, deptIdsForSlice, primary.slot_index, totalSlots);
    }
  }

  if (mySlice) {
    // Real per-nurse option, inserted as the first real choice (right after the placeholder) --
    // this is HER specific assignment, the most relevant option for her to land on by default.
    const label = `🩺 ${deptName}${hasZoneOption ? ' zone' : ''} · Beds ${mySlice.rangeText}`;
    let opt = wardSel.querySelector('option[value="myslice"]');
    if (!opt) {
      opt = document.createElement('option');
      opt.value = 'myslice';
      wardSel.insertBefore(opt, wardSel.options[1] || null);
    }
    opt.textContent = label;
    _mySliceDeptIds = deptIdsForSlice;
    _mySliceNumbers = new Set(mySlice.numbers);
    _mySliceLabel = `Beds ${mySlice.rangeText}`;
    wardSel.value = 'myslice';
    await window.loadWardPatients();
    if (note) {
      note.style.display = '';
      note.textContent = `📍 Auto-selected from your duty roster: ${deptName}${hasZoneOption ? ' zone' : ''} · 🛏️ Beds ${mySlice.rangeText} (of ${mySlice.zoneTotal} real beds in ${hasZoneOption ? 'this zone' : 'this ward'}) · ${shiftLabel} shift. A real, filterable share of this ward's actual admitted patients — not a staffing estimate. You can change this manually if you're covering elsewhere today.`;
    }
    return;
  }

  // Fallback -- no real beds configured yet for this ward/zone (e.g. Quick Setup never run),
  // so there's nothing to slice. Same behaviour as before this feature existed: select the
  // whole ward/zone option, and say so honestly rather than pretending a slice exists.
  if (hasDirectOption) {
    wardSel.value = primary.department_id;
    await window.loadWardPatients();
    if (note) {
      note.style.display = '';
      note.textContent = `📍 Auto-selected from your duty roster: ${deptName} · ${shiftLabel} shift. No real bed numbers are configured for this ward yet (Quick Setup), so this shows the whole ward. You can change this manually if you're covering elsewhere today.`;
    }
    return;
  }
  wardSel.value = zoneOptValue;
  await window.loadWardPatients();
  if (note) {
    note.style.display = '';
    note.textContent = `📍 Auto-selected from your duty roster: ${deptName} zone · ${shiftLabel} shift. No real bed numbers are configured for this zone yet (Quick Setup), so this shows everyone admitted across the whole zone. You can switch manually if you're covering elsewhere today.`;
  }
}

// ── Tab switching ─────────────────────────────────────────────────────────────
window.switchTab = function(tab, el) {
  document.querySelectorAll('.module-tab').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  _activeTab = tab;
  // Real pre-existing bug found live testing Session 255's own additions to this same
  // tab: 'pk' (Panchakarma Care Plan, built Session 210) was never in this list, so
  // #tab-pk's `hidden` attribute was NEVER cleared by any code path -- the tab has been
  // completely invisible in a real browser this whole time, even though loadTabData()
  // below correctly calls loadPkCarePlan() and populates its content (confirmed: the
  // data was always there, just permanently hidden behind the unhandled pane).
  ['vitals','mar','io','notes','handover','ward-proc','risk','discharge','pk'].forEach(t => {
    const el = document.getElementById('tab-'+t);
    if (el) el.hidden = t !== tab;
  });
  if (tab === 'ward-proc') {
    document.getElementById('wp-date').value = todayLocalStr();
    loadWardProcedures();
  }
  if (tab === 'risk') loadRiskHistory();
  if (_activeAdm) loadTabData(tab);
};

window.setShift = function(el, shift) {
  document.querySelectorAll('.shift-pill').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  _shift = shift;
  // Session 178 real bug fix: switching shifts used to do nothing but flip which value
  // saveIo()/saveVitals()/saveNote() would tag onto their NEXT write -- whatever the
  // currently-open tab was already showing (e.g. Morning's Intake-Output form) stayed on
  // screen unchanged, so a nurse switching to Evening mid-tab could end up looking at
  // (and potentially resaving) the wrong shift's data. Re-running the active tab's own
  // loader now matches switchTab()'s existing pattern exactly.
  if (_activeAdm) loadTabData(_activeTab);
};

// ── Load patients in ward ─────────────────────────────────────────────────────
// Session 179 follow-up: Dr. Venkatesh, testing live: "the dropdown is not showing zone wise
// bed range." The abstract duty_roster.bed_range_start/end note (added earlier this session)
// was never tied to a real bed -- it's a staffing-ratio split of a zone's pooled bed COUNT, not
// an actual bed lookup. Now that bed-admin.html's Piece 1-3 work created REAL physically
// zone-pure bed ranges, this computes them straight from the `beds` table for whichever
// department(s) the current ward/zone selection covers -- one min-max range per bed_type
// (Medical Ward's real beds are scattered across 7 different type-ranges, not one contiguous
// block, so there's no single number to show, same honest reasoning as _qs1CellSequence()'s
// own per-cell ranges in bed-admin.js). Deliberately scoped to the SAME department set already
// shown in the patient list (zone members only, e.g. excludes Panchakarma from "Medical
// In-Patients" even though it physically shares Medical Ward) -- so this note can never disagree
// with what's actually on screen below it.
const BED_TYPE_LABELS_SHORT = {male_general:'Male General',female_general:'Female General',general:'General',twin_sharing:'Twin Sharing',semi_private:'Shared Private',private:'Private',deluxe:'Deluxe',dormitory:'Dormitory',icu:'ICU',day_care:'Day Care',pk_treatment:'PK Treatment',observation:'Observation'};
const BED_TYPE_ORDER = Object.keys(BED_TYPE_LABELS_SHORT);
async function _realBedRangeText(deptIds) {
  if (!deptIds || !deptIds.length) return '';
  const { data } = await supabase.from('beds').select('bed_type,bed_number')
    .eq('tenant_id', tenantId).in('department_id', deptIds);
  if (!data || !data.length) return '';
  const byType = {};
  data.forEach(b => {
    const n = parseInt((b.bed_number || '').split('-').pop());
    if (isNaN(n)) return;
    if (!byType[b.bed_type]) byType[b.bed_type] = { min: n, max: n };
    else { byType[b.bed_type].min = Math.min(byType[b.bed_type].min, n); byType[b.bed_type].max = Math.max(byType[b.bed_type].max, n); }
  });
  return BED_TYPE_ORDER.filter(t => byType[t]).map(t => {
    const r = byType[t];
    return `${BED_TYPE_LABELS_SHORT[t]}: ${r.min === r.max ? r.min : r.min + '–' + r.max}`;
  }).join(' · ');
}

window.loadWardPatients = async function() {
  const deptId = document.getElementById('ward-select').value;
  if (!deptId) return;
  // Session 179: a "zone:<id>" selection (Medical/Surgical In-Patients) means the nurse is
  // pooled-responsible for admitted patients across ALL of that zone's real member wards at
  // once -- see the ward-select population code above for why. Expands into an `.in(...)`
  // across the real member department ids instead of a single `.eq(...)`.
  const isZone = deptId.startsWith('zone:');
  const zoneMembers = isZone ? (zoneMemberIds[deptId.slice(5)] || []) : null;
  // Session 179: her own real per-nurse bed-number slice (realBedSlicing.js), set by
  // _autoSelectFromDuty(). Reuses the SAME department-set expansion as a zone selection below
  // (her slice can span several real wards too), then narrows further to her specific numbers.
  const isMySlice = deptId === 'myslice';

  const bedRangeNoteEl = document.getElementById('pt-list-bed-range-note');
  if (bedRangeNoteEl) {
    if (isMySlice && _mySliceLabel) {
      bedRangeNoteEl.textContent = `🩺 Your real assigned range: ${_mySliceLabel}`;
      bedRangeNoteEl.style.display = '';
    } else {
      const rangeDeptIds = isZone ? zoneMembers : [deptId];
      const rangeText = await _realBedRangeText(rangeDeptIds);
      if (rangeText) {
        bedRangeNoteEl.textContent = `🛏️ Real bed ranges: ${rangeText}`;
        bedRangeNoteEl.style.display = '';
      } else {
        bedRangeNoteEl.style.display = 'none';
      }
    }
  }

  // Session 178 real bug fix: the date picker next to the ward selector was wired to
  // trigger this exact reload on change, but this function never actually read the date
  // at all -- picking any date reran the identical "currently admitted" query. Now a
  // past date shows a real historical view: who was actually on this ward that day
  // (admitted by then, and not yet discharged as of then). Today keeps the original,
  // unchanged "currently admitted" query exactly as before -- the common case is
  // untouched, both in behaviour and in which columns get selected.
  const selectedDate = document.getElementById('nursing-date').value || todayLocalStr();
  const todayStr = todayLocalStr();
  const isHistorical = selectedDate !== todayStr;

  // Session 114 -- a patient stays chartable/selectable through the
  // reconciliation window (clinically_discharged): they're still physically
  // on the ward until the nurse locks charges, per the confirmed policy
  // decision. beds(id,...) needed here (not just bed_number) so
  // lockChargesAndFreeBed() can free the actual bed row. department_id kept in the select
  // (Session 179) so a zone selection can show which specific real ward each patient is in.
  // abha_number/abha_address added (Session 199) so lockChargesAndFreeBed() can
  // create the DischargeSummary ABDM care context without a second round-trip —
  // see that function for why it needs them.
  let query = supabase.from('ipd_admissions')
    .select('id,department_id,admission_date,diagnosis_primary,status,disposition,discharged_at,clinically_discharged_at,charges_locked_at,patients(id,uhid,name,age,gender,phone,abha_number,abha_address),beds(id,bed_number,ward_name)')
    .eq('tenant_id', tenantId);
  if (isMySlice) {
    query = query.in('department_id', (_mySliceDeptIds && _mySliceDeptIds.length) ? _mySliceDeptIds : ['00000000-0000-0000-0000-000000000000']);
  } else {
    query = isZone
      ? query.in('department_id', zoneMembers.length ? zoneMembers : ['00000000-0000-0000-0000-000000000000'])
      : query.eq('department_id', deptId);
  }
  query = isHistorical
    ? query.lte('admission_date', selectedDate).or(`discharged_at.is.null,discharged_at.gte.${selectedDate}`)
    : query.in('status', ['admitted','clinically_discharged']);
  let { data } = await query.order('admission_date');

  // Session 179: narrow to her REAL assigned bed numbers specifically -- the department-level
  // fetch above (same as a zone selection) is deliberately broad first so this filter has real
  // bed_number values to check against, then this cuts it down to exactly her slice. A patient
  // whose bed_number doesn't parse (shouldn't happen for a real Quick-Setup-created bed, but
  // defensive) is excluded rather than guessed into her list.
  if (isMySlice && _mySliceNumbers) {
    data = (data || []).filter(a => {
      const n = parseInt((a.beds?.bed_number || '').split('-').pop());
      return !isNaN(n) && _mySliceNumbers.has(n);
    });
  }

  const noteEl = document.getElementById('pt-list-historical-note');
  if (noteEl) {
    if (isHistorical) {
      noteEl.textContent = `📅 Showing who was on this ward on ${_fmtDate(selectedDate)} — a historical view, not live. New entries are always recorded with today's real date/time regardless of this selection.`;
      noteEl.style.display = '';
    } else {
      noteEl.style.display = 'none';
    }
  }

  _admissions = data || [];
  document.getElementById('pt-list-count').textContent = _admissions.length;
  const list = document.getElementById('patient-list');
  if (!_admissions.length) {
    list.innerHTML = '<div style="padding:20px;text-align:center;font-size:13px;color:var(--text-muted)">No admitted patients in this ward</div>';
    return;
  }
  list.innerHTML = _admissions.map(a => {
    // Session 179: a zone (or her own real slice, which can also span several real wards) view
    // pools several real wards into one list -- each row needs to say which one this particular
    // patient is actually in, or a nurse has no way to tell.
    const wardTag = (isZone || isMySlice) ? ` · <strong>${_esc(deptNameById[a.department_id]||'—')}</strong>` : '';
    return `
    <div class="pt-list-item${_activeAdm?.id===a.id?' active':''}" data-onclick="selectPatient" data-onclick-a0="${a.id}">
      <div class="pt-li-name">${_esc(a.patients?.name)||'—'}${a.status==='clinically_discharged' ? ' <span style="font-size:9px;font-weight:700;color:#8a5000;background:#fff3e0;border-radius:6px;padding:1px 6px">DISCHARGE ORDERED</span>' : ''}</div>
      <div class="pt-li-meta">
        Bed ${_esc(a.beds?.bed_number)||'?'} · ${_esc(a.patients?.age)||'?'}/${_esc((a.patients?.gender||'').charAt(0).toUpperCase())||'?'} · Day ${stayDays(a) + 1}${wardTag}
      </div>
      <div style="font-size:10px;color:var(--text-muted);margin-top:2px;font-style:italic">${_esc(a.diagnosis_primary)||'—'}</div>
    </div>`;
  }).join('');
};

window.selectPatient = function(id) {
  _activeAdm = _admissions.find(a => a.id === id);
  if (!_activeAdm) return;
  document.getElementById('no-patient-msg').style.display = 'none';
  document.getElementById('patient-content').style.display = 'block';
  document.getElementById('rp-pt-name').textContent = _activeAdm.patients?.name || '—';
  document.getElementById('rp-pt-meta').textContent =
    `Age ${_activeAdm.patients?.age||'?'} · ${(_activeAdm.patients?.gender||'').charAt(0).toUpperCase()||'?'} · ${_activeAdm.diagnosis_primary||'—'} · Admitted ${_fmtDate(_activeAdm.admission_date)}`;
  document.getElementById('rp-bed-badge').textContent = 'Bed ' + (_activeAdm.beds?.bed_number||'—');
  // Session 205 real bug fix, live-confirmed on SDM: switching patients used to leave every
  // "new entry" input box exactly as typed -- only the ACTIVE tab's read-side history/list
  // reloaded (loadTabData below), never the write-side fields sitting above it. A nurse typing
  // an unsaved note/handover/procedure/vitals reading for Patient A, then clicking Patient B in
  // the left panel, would still see A's text sitting in the box -- and clicking Save now attaches
  // it to B's chart instead, silently. Confirmed live: typed a note for Ramachandra/KAY-07,
  // switched to Ramachandra/KAY-06 without saving, the box still showed KAY-07's text; saving
  // then created a KAY-06 note. Clearing every tab's entry fields here (not just the active one)
  // means switching tabs later can never resurrect a stale value either.
  _clearEntryForms();
  renderPatientSittings({ supabase, container: document.getElementById('rp-proc-sittings'), patientId: _activeAdm.patient_id || _activeAdm.patients?.id });   // Session 391 T1a-2
  _loadNurseAllergies();   // A2a §516
  loadWardPatients(); // refresh active state
  loadTabData(_activeTab);
};

// ── A2a §516 (16 Dec 2026): the patient's allergies on the nursing view -- list (active first, then resolved) + Add. A nurse is an
// allergy writer (385a, _clinical_writer_ok('allergy')); the server sets who recorded it; marking one resolved stays with the
// consultant / PG scholar (doctor.html). DOM nodes + textContent only; a refused save shows the server's words (no false "saved").
let _nurseAllergySeq = 0;
const _ALLERGY_SEV = { mild: 'Mild', moderate: 'Moderate', severe: 'Severe', anaphylaxis: 'Anaphylaxis' };
async function _loadNurseAllergies() {
  const my = ++_nurseAllergySeq;
  const list = document.getElementById('rp-allergy-list');
  const sum = document.getElementById('rp-allergy-summary');
  if (!list || !sum) return;
  list.replaceChildren(); sum.textContent = 'Loading…';
  document.getElementById('rp-allergy-form').hidden = true;
  const pid = _activeAdm?.patient_id || _activeAdm?.patients?.id;
  if (!pid) { sum.textContent = '—'; return; }
  const { data, error } = await supabase.from('patient_allergies')
    .select('id, allergen, allergen_type, severity, reaction, status, created_at, verification')
    .eq('tenant_id', tenantId).eq('patient_id', pid).order('created_at', { ascending: false });
  if (my !== _nurseAllergySeq) return;
  if (error) { sum.textContent = "Could not load this patient's allergies — ask the patient and check the record before any medicine."; return; }
  const rows = (data || []).sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1));
  const active = rows.filter(r => r.status === 'active');
  sum.textContent = active.length ? active.map(a => a.allergen + (a.severity ? ` (${_ALLERGY_SEV[a.severity] || a.severity})` : '')
    + (allergyVerifyNote(a) ? ' — ' + allergyVerifyNote(a).toLowerCase() : '')).join(' · ') : 'No known allergies recorded';
  for (const a of rows) {
    const line = document.createElement('div');
    line.style.cssText = 'padding:3px 0;border-top:1px solid #f0f4f2' + (a.status === 'active' ? '' : ';color:var(--text-muted)');
    const name = document.createElement('strong'); name.textContent = a.allergen;
    const meta = document.createElement('span');   // text only (never markup): every part through textContent
    meta.textContent = ` (${a.allergen_type || 'other'})` + (a.severity ? ` · ${_ALLERGY_SEV[a.severity] || a.severity}` : '') + (a.reaction ? ` — ${a.reaction}` : '') + ` · recorded ${fmtISTDate(a.created_at, { day: '2-digit', month: 'short', year: 'numeric' })}` + (a.status === 'active' ? '' : ' · Resolved') + (allergyVerifyNote(a) ? ` · ${allergyVerifyNote(a)}` : '');
    line.append(name, meta);
    // Session 406 (§841): a nurse (or consultant / PG scholar) confirms an allergy the patient reported -- the server stamps who and when
    if (a.status === 'active' && a.verification === 'reported' && canRecordClinical(getCurrentProfile(), 'allergy_verify')) {
      const vb = document.createElement('button');
      vb.type = 'button'; vb.className = 'btn btn-secondary btn-sm'; vb.style.marginLeft = '8px'; vb.textContent = '✓ Verify';
      vb.dataset.onclick = 'nurseAllergyVerify'; vb.dataset.onclickA0 = a.id;
      line.append(vb);
    }
    list.append(line);
  }
}
window.nurseAllergyOpen = function() {
  if (!_activeAdm) return;
  const f = document.getElementById('rp-allergy-form');
  f.hidden = false;
  ['rp-allergen', 'rp-allergy-reaction'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('rp-allergen-type').value = 'drug';
  document.getElementById('rp-allergy-severity').value = '';
  document.getElementById('rp-allergen').focus();
};
window.nurseAllergyVerify = async function(id) {
  const { data, error } = await supabase.from('patient_allergies').update({ verification: 'verified' }).eq('id', id).eq('tenant_id', tenantId).select('id');
  if (error) { _alert('error', safeErrorMessage(error, 'Could not verify the allergy.')); return; }
  if (!(data || []).length) { _alert('error', 'Not verified: the server did not confirm the change. Reload and check.'); return; }   // no false "saved" (353A)
  _alert('success', 'Allergy verified.');
  await _loadNurseAllergies();
};
window.nurseAllergyCancel = function() { document.getElementById('rp-allergy-form').hidden = true; };
let _nurseAllergySaving = false;
window.nurseAllergySave = async function() {
  if (_nurseAllergySaving) return;   // A2a security review: a double click never records the allergy twice (rows cannot be deleted)
  const adm = _activeAdm;
  const pid = adm?.patient_id || adm?.patients?.id;
  if (!pid) { _alert('error', 'Choose the patient first — the allergy was not saved.'); return; }
  const allergen = document.getElementById('rp-allergen').value.trim();
  if (!allergen) { _alert('error', 'Write the allergen (e.g. the medicine or food).'); document.getElementById('rp-allergen').focus(); return; }
  _nurseAllergySaving = true;
  const saveBtn = document.querySelector('[data-onclick="nurseAllergySave"]');
  if (saveBtn) saveBtn.disabled = true;
  try {
  const { error } = await supabase.from('patient_allergies').insert({
    tenant_id: tenantId, patient_id: pid, allergen,   // the same columns as reception / doctor (the table has no admission link)
    allergen_type: document.getElementById('rp-allergen-type').value,
    severity: document.getElementById('rp-allergy-severity').value || null,
    reaction: document.getElementById('rp-allergy-reaction').value.trim() || null,
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not save the allergy.')); return; }
  // Session 406 (§841, owner Q13): the server sets the patient's allergy flag itself
  _alert('success', 'Allergy saved.');
  if (_activeAdm?.id === adm.id) await _loadNurseAllergies();
  } finally {
    _nurseAllergySaving = false;
    if (saveBtn) saveBtn.disabled = false;
  }
};

// Session 205: resets every tab's "new entry" input fields (never their read-side history/list --
// that's loadTabData()'s job) to a blank starting state. Called on every patient switch (see
// selectPatient() above) so no tab can carry a previous patient's half-typed text into whatever
// gets saved next. Vitals' own post-save reset list (saveVitals()) is intentionally mirrored here
// rather than factored out, since the two call sites clear for different reasons (post-save vs.
// pre-switch) and keeping them as plain literal lists is easier to verify at a glance than a
// shared helper would be.
function _clearEntryForms() {
  ['v-temp','v-pulse','v-rr','v-spo2','v-bps','v-bpd','v-sugar','v-weight','v-obs'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  const painEl = document.getElementById('v-pain-score');
  if (painEl) painEl.value = '0';
  const painDisplay = document.getElementById('v-pain-display');
  if (painDisplay) painDisplay.textContent = '';
  ['w-pulse','w-rr','w-spo2','w-bp','w-sugar','w-temp'].forEach(id => {
    const el = document.getElementById(id); if (el) el.textContent = '';
  });

  const noteType = document.getElementById('note-type'); if (noteType) noteType.value = 'general';
  const noteTime = document.getElementById('note-time'); if (noteTime) noteTime.value = '';
  const noteText = document.getElementById('note-text'); if (noteText) noteText.value = '';

  // Session 205 follow-up: prefill Outgoing Nurse from the logged-in profile rather than
  // leaving it blank -- still a plain text field (Dr. Venkatesh's explicit call: prefill only,
  // Incoming Nurse stays free text), but at least the common case no longer requires a nurse
  // to type her own name from scratch every time, and a blank/edited value is now a visible
  // signal that someone other than the logged-in user is charting this handover.
  const hoOut = document.getElementById('ho-out-nurse'); if (hoOut) hoOut.value = profile?.full_name || '';
  const hoIn  = document.getElementById('ho-in-nurse');  if (hoIn) hoIn.value = '';
  const hoCond = document.getElementById('ho-condition'); if (hoCond) hoCond.value = 'stable';
  ['ho-vitals','ho-situation','ho-background','ho-events','ho-pending-meds','ho-instructions'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = '';
  });

  const wpProc = document.getElementById('wp-procedure'); if (wpProc) wpProc.value = '';
  const wpNotes = document.getElementById('wp-notes'); if (wpNotes) wpNotes.value = '';
  const wpDesig = document.getElementById('wp-designation'); if (wpDesig) wpDesig.value = 'nurse';
  const wpOutcome = document.getElementById('wp-outcome'); if (wpOutcome) wpOutcome.value = 'successful';

  const riskInterventions = document.getElementById('risk-interventions'); if (riskInterventions) riskInterventions.value = '';
}

function loadTabData(tab) {
  if (tab === 'vitals')    loadVitals();
  if (tab === 'mar')       loadMar();
  if (tab === 'io')        loadIo();
  if (tab === 'notes')     loadNotes();
  if (tab === 'handover')  loadHandovers();
  if (tab === 'discharge') { loadDischargeReconciliation(); renderLockedCharges(document.getElementById('recon-locked'), { supabase, tenantId, profile }); }
  if (tab === 'pk')        loadPkCarePlan();
}

// ── Vitals Chart ──────────────────────────────────────────────────────────────
const VITAL_LIMITS = {
  pulse:  { low:40, high:130, msg:'Pulse abnormal' },
  rr:     { low:8,  high:30,  msg:'Respiratory rate abnormal' },
  spo2:   { low:90, high:null,msg:'SpO₂ low — check oxygen' },
  sugar:  { low:60, high:400, msg:'Blood sugar critical' },
};
const BP_SYSTOLIC_LIMIT  = { low:80, high:180 };
// Session 178 real bug fix: diastolic never had any live check at all -- only the
// systolic field (v-bps) was wired to checkVital('bp', ...); the diastolic field
// (v-bpd) had no data-oninput handler whatsoever, so an abnormal diastolic reading
// (e.g. a hypertensive-crisis or dangerously-low value) went completely unflagged,
// live and in the vitals-history table. checkBP() now evaluates both fields together
// on either one changing, sharing the single w-bp warning div that already sits under
// the BP row (was only ever fed by systolic before).
const BP_DIASTOLIC_LIMIT = { low:50, high:120 };

window.checkVital = function(name, val) {
  const v = parseFloat(val);
  const lim = VITAL_LIMITS[name];
  const el = document.getElementById('w-'+name);
  if (!el || !lim || isNaN(v)) { if(el) el.textContent=''; return; }
  if ((lim.low !== null && v < lim.low) || (lim.high !== null && v > lim.high))
    el.textContent = '⚠ ' + lim.msg;
  else el.textContent = '';
};

window.checkBP = function() {
  const el = document.getElementById('w-bp');
  if (!el) return;
  const sys = parseFloat(document.getElementById('v-bps').value);
  const dia = parseFloat(document.getElementById('v-bpd').value);
  const sysAbnormal = !isNaN(sys) && (sys < BP_SYSTOLIC_LIMIT.low || sys > BP_SYSTOLIC_LIMIT.high);
  const diaAbnormal = !isNaN(dia) && (dia < BP_DIASTOLIC_LIMIT.low || dia > BP_DIASTOLIC_LIMIT.high);
  if (sysAbnormal && diaAbnormal)      el.textContent = '⚠ BP abnormal (systolic & diastolic)';
  else if (sysAbnormal)                el.textContent = '⚠ Systolic BP abnormal';
  else if (diaAbnormal)                el.textContent = '⚠ Diastolic BP abnormal';
  else                                  el.textContent = '';
};

window._updatePainDisplay = function(val) {
  document.getElementById('v-pain-display').textContent = val;
};

window.saveVitals = async function() {
  if (!_activeAdm) return;
  const payload = {
    tenant_id:      tenantId,
    admission_id:   _activeAdm.id,
    patient_id:     _activeAdm.patients?.id,
    recorded_by:    userId,
    recorded_at:    new Date().toISOString(),
    shift:          _shift,
    temperature:    parseFloat(document.getElementById('v-temp').value) || null,
    pulse:          parseInt(document.getElementById('v-pulse').value) || null,
    respiratory_rate:parseInt(document.getElementById('v-rr').value) || null,
    spo2:           parseInt(document.getElementById('v-spo2').value) || null,
    bp_systolic:    parseInt(document.getElementById('v-bps').value) || null,
    bp_diastolic:   parseInt(document.getElementById('v-bpd').value) || null,
    blood_sugar:    parseFloat(document.getElementById('v-sugar').value) || null,
    weight:         parseFloat(document.getElementById('v-weight').value) || null,
    observation:    document.getElementById('v-obs').value.trim() || null,
    pain_score:     document.getElementById('v-pain-score').value !== '' ? parseInt(document.getElementById('v-pain-score').value) : null,
  };
  const { error } = await supabase.from('nursing_vitals').insert(payload);
  if (error) { _alert('error', safeErrorMessage(error, 'Could not record vitals.')); return; }
  _alert('success', 'Vitals recorded.');
  ['v-temp','v-pulse','v-rr','v-spo2','v-bps','v-bpd','v-sugar','v-weight','v-obs'].forEach(id => {
    const el = document.getElementById(id); if(el) el.value='';
  });
  // Session 178 real bug fix: every other field above was reset after a save except this
  // one -- the pain-score slider silently kept showing whatever value was last set,
  // which could easily look like a fresh reading to the next entry. type="range" needs
  // its min (0), not '', or the browser just leaves it wherever it was.
  const painEl = document.getElementById('v-pain-score');
  if (painEl) painEl.value = '0';
  const painDisplay = document.getElementById('v-pain-display');
  if (painDisplay) painDisplay.textContent = '';
  ['w-pulse','w-rr','w-spo2','w-bp','w-sugar'].forEach(id => {
    const el = document.getElementById(id); if(el) el.textContent='';
  });
  loadVitals();
};

async function loadVitals() {
  const since = new Date(Date.now() - 7*24*3600*1000).toISOString();
  const { data } = await supabase.from('nursing_vitals')
    .select('*').eq('admission_id', _activeAdm.id)
    .gte('recorded_at', since).order('recorded_at', { ascending:false });
  const tbody = document.getElementById('vitals-tbody');
  if (!data?.length) { tbody.innerHTML='<tr><td colspan="8" style="text-align:center;padding:16px;color:var(--text-muted)">No vitals recorded yet</td></tr>'; return; }
  tbody.innerHTML = data.map(v => `<tr>
    <td>${new Date(v.recorded_at).toLocaleDateString('en-IN',{day:'2-digit',month:'short',timeZone:'Asia/Kolkata'})} ${new Date(v.recorded_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Kolkata'})}</td>
    <td>${v.temperature||'—'}</td>
    <td class="${v.pulse&&(v.pulse<40||v.pulse>130)?'alert-val':''}">${v.pulse||'—'}</td>
    <td class="${v.respiratory_rate&&(v.respiratory_rate<8||v.respiratory_rate>30)?'alert-val':''}">${v.respiratory_rate||'—'}</td>
    <td class="${v.spo2&&v.spo2<90?'alert-val':''}">${v.spo2||'—'}</td>
    <td class="${(v.bp_systolic&&(v.bp_systolic<80||v.bp_systolic>180))||(v.bp_diastolic&&(v.bp_diastolic<50||v.bp_diastolic>120))?'alert-val':''}">${v.bp_systolic&&v.bp_diastolic?v.bp_systolic+'/'+v.bp_diastolic:'—'}</td>
    <td class="${v.blood_sugar&&(v.blood_sugar<60||v.blood_sugar>400)?'alert-val':''}">${v.blood_sugar||'—'}</td>
    <td style="font-size:11px">${v.observation||'—'}</td>
  </tr>`).join('');
}

// ── MAR ───────────────────────────────────────────────────────────────────────
async function loadMar() {
  const today = todayLocalStr();
  const { data: meds } = await supabase.from('nursing_mar')
    .select('*').eq('admission_id', _activeAdm.id).eq('is_active', true).order('created_at');
  const { data: given } = await supabase.from('nursing_mar_given')
    .select('*').eq('admission_id', _activeAdm.id).gte('given_at', today+'T00:00:00+05:30').order('given_at', {ascending:false});

  // Session 296 -- hs/qam/qpm added (IPD Orders panel on doctor.html writes these three
  // in addition to the original 7; kept in the same snake_case vocabulary as the rest of
  // this map rather than introducing OD/BD-style short codes into the DB).
  const FREQ_TIMES = {
    once_daily:['08:00'], twice_daily:['08:00','20:00'], thrice_daily:['08:00','14:00','20:00'],
    four_times:['08:00','12:00','16:00','20:00'], sos:['SOS'], stat:['STAT'], other:['As ordered'],
    hs:['21:00'], qam:['08:00'], qpm:['18:00'],
  };

  if (!meds?.length) {
    document.getElementById('mar-content').innerHTML = `<div style="text-align:center;padding:30px;color:var(--text-muted)">No medicines in MAR yet. Click "+ Add Medicine" to add.</div>`;
    return;
  }

  const rows = meds.map(m => {
    const times = FREQ_TIMES[m.frequency] || ['—'];
    const timeCols = times.map(t => {
      const rec = (given||[]).find(g => g.mar_id === m.id && g.scheduled_time === t);
      const status = rec?.status || 'due';
      // Session 205 real bug fix, live-confirmed on SDM: this excluded t==='SOS'/'STAT' from
      // ever getting a Give button -- but that IS the only "scheduled_time" value an SOS/STAT
      // medicine's single column ever has (FREQ_TIMES above), so the exclusion didn't skip a
      // real time slot, it just permanently blocked ever charting these medicines as given at
      // all. Confirmed live: added a real SOS medicine, its column showed "Due" forever with no
      // way to mark it. markGiven() already handles 'SOS'/'STAT' as a normal scheduled_time
      // value correctly (matches how the column header itself renders); no other change needed.
      return `<td><span class="mar-status ms-${status}">${{given:'Given',held:'Held',refused:'Refused',due:'Due'}[status]||status}</span>
        ${status==='due' ? `<br><button data-onclick="markGiven" data-onclick-a0="${m.id}" data-onclick-a1="${t}" style="font-size:10px;padding:2px 6px;border-radius:4px;background:#1a4a2e;color:#fff;border:none;cursor:pointer;margin-top:3px">✓ Give</button>` : ''}</td>`;
    }).join('');
    // Session 205 real bug fix, live-confirmed on SDM: medicine_name/dose/instructions are
    // free-text fields typed in the "Add Medicine" modal, rendered here via raw innerHTML with
    // no escaping -- unlike this file's own established _esc() convention (used for patient
    // names/diagnosis elsewhere). Confirmed live: an <img onerror=...> in a medicine name field
    // would render as a real element, only blocked from executing by this page's own CSP.
    // Session 296 -- provenance badge: a doctor's own order needs no flag; a trainee's
    // order or a nurse's verbal order is flagged until a doctor countersigns it on
    // doctor.html's IPD Orders panel (this page has no write access to countersign it --
    // see sql/session296_*.sql's nursing_mar_update policy, doctor/trainee only).
    const needsSign = m.author_role && m.author_role !== 'doctor' && !m.countersigned_at;
    const badge = m.is_verbal_order
      ? (needsSign ? '<span class="mar-badge mar-badge-warn">🗣 Verbal order — awaiting countersign</span>' : '<span class="mar-badge mar-badge-ok">🗣 Verbal order · ✓ countersigned</span>')
      : m.author_role === 'trainee'
        ? (needsSign ? '<span class="mar-badge mar-badge-warn">🧑‍🎓 Trainee order — awaiting countersign</span>' : '<span class="mar-badge mar-badge-ok">🧑‍🎓 Trainee order · ✓ countersigned</span>')
        : '';
    return `<tr>
      <td><div style="font-weight:600">${_esc(m.medicine_name)}</div><div style="font-size:10px;color:var(--text-muted)">${_esc(m.dose)} · ${_esc(m.route)} · ${_esc(m.frequency?.replace(/_/g,' '))}</div>${m.instructions?`<div style="font-size:10px;color:var(--text-mid)">${_esc(m.instructions)}</div>`:''}${badge?`<div style="margin-top:3px">${badge}</div>`:''}</td>
      ${timeCols}
    </tr>`;
  }).join('');

  const allTimes = [...new Set(meds.flatMap(m => (FREQ_TIMES[m.frequency]||['—'])))];
  document.getElementById('mar-content').innerHTML = `<div style="overflow-x:auto"><table class="mar-table">
    <thead><tr><th>Medicine</th>${allTimes.map(t=>`<th>${t}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

window.markGiven = async function(marId, time) {
  if (!_activeAdm) return;
  const { error } = await supabase.from('nursing_mar_given').insert({
    tenant_id:      tenantId,
    admission_id:   _activeAdm.id,
    mar_id:         marId,
    given_by:       userId,
    given_at:       new Date().toISOString(),
    scheduled_time: time,
    status:         'given',
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not update MAR.')); return; }
  loadMar();
};

window.openAddMar = function() {
  document.getElementById('mar-start').value = todayLocalStr();
  document.getElementById('mar-modal-overlay').style.display = 'flex';
};
window.closeAddMar = function() { document.getElementById('mar-modal-overlay').style.display = 'none'; };
window._closeAddMarIfBackdrop = function(isTarget) { if (isTarget) closeAddMar(); };

window.saveMarMed = async function() {
  if (!_activeAdm) return;
  const { error } = await supabase.from('nursing_mar').insert({
    tenant_id:     tenantId,
    admission_id:  _activeAdm.id,
    medicine_name: document.getElementById('mar-med-name').value.trim(),
    dose:          document.getElementById('mar-dose').value.trim(),
    route:         document.getElementById('mar-route').value,
    frequency:     document.getElementById('mar-freq').value,
    start_date:    document.getElementById('mar-start').value || null,
    end_date:      document.getElementById('mar-end').value || null,
    instructions:  document.getElementById('mar-instructions').value.trim() || null,
    added_by:      userId,
    is_active:     true,
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not add medicine to MAR.')); return; }
  _alert('success', 'Medicine added to MAR.');
  closeAddMar();
  loadMar();
};

// ── Intake-Output ─────────────────────────────────────────────────────────────
let _ioRows = { intake:[], output:[] };

function addIoRowHtml(type, label='', vol='') {
  const id = Date.now() + Math.random();
  const row = document.createElement('div');
  row.className = 'io-row';
  row.id = 'io-row-'+id;
  const sources = type==='intake'
    ? ['Oral Fluids','IV Fluids','NG Feeds','Blood Transfusion','Other']
    : ['Urine','Vomitus','Stool','Drain','Blood Loss','Other'];
  row.innerHTML = `
    <select style="height:32px;border:1.5px solid var(--border);border-radius:6px;padding:0 8px;font-size:11px;font-family:'DM Sans',sans-serif;width:100%">
      ${sources.map(s=>`<option${s===label?' selected':''}>${s}</option>`).join('')}
    </select>
    <input type="number" placeholder="Volume (mL)" value="${vol}" data-oninput="calcIoTotals" style="height:32px;border:1.5px solid var(--border);border-radius:6px;padding:0 8px;font-size:12px;font-family:'DM Sans',sans-serif;width:100%"/>
    <span style="font-size:11px;color:var(--text-muted)">mL</span>
    <button data-onclick="_removeIoRow" data-onclick-a0="io-row-${id}" style="height:30px;width:28px;background:var(--red-light);border:1px solid #f5c6c6;border-radius:6px;cursor:pointer;font-size:12px;color:var(--red)">✕</button>`;
  document.getElementById(type+'-rows').appendChild(row);
  calcIoTotals();
}

window.addIoRow = addIoRowHtml;

window._removeIoRow = function(rowId) {
  document.getElementById(rowId)?.remove();
  calcIoTotals();
};

window.calcIoTotals = function() {
  const sum = id => [...document.querySelectorAll(`#${id}-rows input[type=number]`)].reduce((s,i)=>s+(parseFloat(i.value)||0),0);
  const tin = sum('intake'), tout = sum('output'), net = tin - tout;
  document.getElementById('total-intake').textContent = tin + ' mL';
  document.getElementById('total-output').textContent = tout + ' mL';
  const nb = document.getElementById('net-balance');
  nb.textContent = (net>=0?'+':'')+net + ' mL';
  nb.style.color = net < -500 ? 'var(--red)' : net > 500 ? 'var(--blue)' : 'var(--text-dark)';
};

async function loadIo() {
  const today = todayLocalStr();
  // Session 178 real bug fix: this never filtered by shift at all -- it just grabbed
  // whichever of today's records (Morning/Evening/Night, one row each per saveIo()'s own
  // onConflict key) happened to have the latest created_at, regardless of which shift
  // pill was currently selected. Combined with setShift() previously never triggering a
  // reload, a nurse could switch shifts and still be looking at (and about to resave) a
  // completely different shift's fluid totals. Now scoped to the actual selected shift,
  // matching the real per-shift record this page already saves.
  const { data } = await supabase.from('nursing_io')
    .select('*').eq('admission_id', _activeAdm.id).eq('record_date', today).eq('shift', _shift)
    .maybeSingle();

  document.getElementById('intake-rows').innerHTML = '';
  document.getElementById('output-rows').innerHTML = '';
  if (data?.intake_items) data.intake_items.forEach(r => addIoRowHtml('intake', r.source, r.volume));
  else addIoRowHtml('intake');
  if (data?.output_items) data.output_items.forEach(r => addIoRowHtml('output', r.source, r.volume));
  else addIoRowHtml('output');
  calcIoTotals();
}

window.saveIo = async function() {
  if (!_activeAdm) return;
  const gatherRows = type => [...document.querySelectorAll(`#${type}-rows .io-row`)].map(row => ({
    source: row.querySelector('select').value,
    volume: parseFloat(row.querySelector('input').value) || 0,
  })).filter(r => r.volume > 0);

  const intake = gatherRows('intake'), output = gatherRows('output');
  const tin = intake.reduce((s,r)=>s+r.volume,0), tout = output.reduce((s,r)=>s+r.volume,0);
  const today = todayLocalStr();

  // Session 353A: the result is checked (a shift row is saved again only by its own nurse or the nurse manager)
  const { error } = await supabase.from('nursing_io').upsert({
    tenant_id:      tenantId,
    admission_id:   _activeAdm.id,
    patient_id:     _activeAdm.patients?.id,
    record_date:    today,
    shift:          _shift,
    recorded_by:    userId,
    intake_items:   intake,
    output_items:   output,
    total_intake_ml:tin,
    total_output_ml:tout,
    net_balance_ml: tin - tout,
  }, { onConflict: 'admission_id,record_date,shift' });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not save the I/O chart.')); return; }
  _alert('success', 'I/O chart saved.');
};

// ── Nursing Notes ─────────────────────────────────────────────────────────────
window.saveNote = async function() {
  if (!_activeAdm) return;
  const note = document.getElementById('note-text').value.trim();
  if (!note) { alert('Enter a note.'); return; }
  const time = document.getElementById('note-time').value || istHourMinute().hhmm;
  const { error } = await supabase.from('nursing_notes').insert({
    tenant_id:    tenantId,
    admission_id: _activeAdm.id,
    patient_id:   _activeAdm.patients?.id,
    recorded_by:  userId,
    note_type:    document.getElementById('note-type').value,
    note_text:    note,
    note_time:    time,
    shift:        _shift,
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not save note.')); return; }
  document.getElementById('note-text').value = '';
  _alert('success', 'Note saved.');
  loadNotes();
};

async function loadNotes() {
  const { data } = await supabase.from('nursing_notes')
    .select('*, profiles!recorded_by(full_name)')
    .eq('admission_id', _activeAdm.id).order('created_at', {ascending:false}).limit(30);
  const NOTE_TYPES = { general:'General', procedure:'Procedure', medication:'Medication', patient_education:'Pt Education', family_communication:'Family', incident:'⚠ Incident', doctor_call:'Doctor Call' };
  // Session 205 real bug fix, live-confirmed on SDM: note_text is completely free-form nursing
  // documentation, rendered here via raw innerHTML with no escaping at all -- confirmed live
  // with a real <img onerror=...> payload that rendered as a genuine element (only blocked from
  // executing by this page's own CSP, not by any escaping). profiles.full_name/note_time
  // escaped too as defense-in-depth even though they're less directly attacker-controlled.
  document.getElementById('notes-list').innerHTML = (data||[]).length ? (data||[]).map(n => `
    <div style="padding:10px 14px;background:var(--white);border:1.5px solid var(--border);border-radius:8px;margin-bottom:8px">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:5px">
        <span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:8px;background:var(--cream);border:1px solid var(--border);color:var(--text-mid)">${_esc(NOTE_TYPES[n.note_type]||n.note_type)}</span>
        <span style="font-size:11px;color:var(--text-muted)">${_esc(n.note_time||'')} · ${_esc(n.shift)} shift · ${_esc(n.profiles?.full_name||'Nurse')}</span>
      </div>
      <div style="font-size:13px;color:var(--text-dark)">${_esc(n.note_text)}</div>
    </div>`) .join('') : '<div style="text-align:center;padding:20px;color:var(--text-muted);font-size:13px">No notes yet</div>';
}

// ── Shift Handover ────────────────────────────────────────────────────────────
window.saveHandover = async function() {
  if (!_activeAdm) return;
  const outNurse = document.getElementById('ho-out-nurse').value.trim();
  const inNurse  = document.getElementById('ho-in-nurse').value.trim();
  if (!outNurse || !inNurse) { _alert('error','Enter outgoing and incoming nurse names'); return; }
  const { error } = await supabase.from('nursing_handovers').insert({
    tenant_id:        tenantId,
    admission_id:     _activeAdm.id,
    patient_id:       _activeAdm.patients?.id,
    outgoing_nurse:   outNurse,
    incoming_nurse:   inNurse,
    shift:            _shift,
    condition:        document.getElementById('ho-condition').value,
    vitals_summary:   document.getElementById('ho-vitals').value.trim() || null,
    // SBAR fields
    situation:        document.getElementById('ho-situation')?.value.trim() || null,
    background:       document.getElementById('ho-background')?.value.trim() || null,
    key_events:       document.getElementById('ho-events').value.trim() || null,
    pending_meds:     document.getElementById('ho-pending-meds').value.trim() || null,
    instructions:     document.getElementById('ho-instructions').value.trim() || null,
    handover_at:      new Date().toISOString(),
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not save handover.')); return; }
  _alert('success', 'Handover saved.');
  // Session 205 real bug fix: this used to clear nothing at all after a successful save --
  // every SBAR field and both nurse names stayed exactly as typed, so a nurse re-clicking Save
  // (or switching to a different patient without noticing) could silently duplicate or
  // misattribute the whole handover. Matches the reset pattern saveVitals()/saveNote()/
  // saveWardProcedure() already use for their own fields. Outgoing Nurse resets back to the
  // logged-in profile's name (not blank) -- same prefill _clearEntryForms() applies on a
  // patient switch, so the next handover doesn't need it retyped either.
  document.getElementById('ho-out-nurse').value = profile?.full_name || '';
  document.getElementById('ho-in-nurse').value = '';
  document.getElementById('ho-condition').value = 'stable';
  ['ho-vitals','ho-situation','ho-background','ho-events','ho-pending-meds','ho-instructions'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  loadHandovers();
};

async function loadHandovers() {
  const { data } = await supabase.from('nursing_handovers')
    .select('*').eq('admission_id', _activeAdm.id).order('handover_at', {ascending:false}).limit(10);
  const COND = { stable:'Stable', improving:'Improving', deteriorating:'⚠ Deteriorating', critical:'🔴 Critical' };
  // Session 205 real bug fix, live-confirmed alongside Notes/MAR: outgoing_nurse/incoming_nurse
  // are genuine free-text inputs (not dropdowns), and vitals_summary/key_events/instructions are
  // free-text textareas -- none of it was escaped before landing in innerHTML.
  document.getElementById('handover-list').innerHTML = (data||[]).length ? (data||[]).map(h=>`
    <div style="padding:12px 14px;background:var(--white);border:1.5px solid ${h.condition==='critical'?'#f5c6c6':h.condition==='deteriorating'?'#e8c060':'var(--border)'};border-radius:8px;margin-bottom:8px;font-size:12px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
        <div style="font-weight:600">${_esc(h.outgoing_nurse)||'—'} → ${_esc(h.incoming_nurse)||'—'} <span style="font-weight:400;color:var(--text-muted)">(${_esc(h.shift)} shift)</span></div>
        <span style="font-size:11px;font-weight:700;color:${h.condition==='critical'?'var(--red)':h.condition==='deteriorating'?'var(--gold)':'var(--green-mid)'}">${_esc(COND[h.condition]||h.condition)}</span>
      </div>
      ${h.vitals_summary?`<div style="color:var(--text-mid)">Vitals: ${_esc(h.vitals_summary)}</div>`:''}
      ${h.key_events?`<div style="margin-top:4px">Events: ${_esc(h.key_events)}</div>`:''}
      ${h.instructions?`<div style="margin-top:4px;color:#1a4080">Next shift: ${_esc(h.instructions)}</div>`:''}
    </div>`).join('') : '<div style="text-align:center;padding:20px;color:var(--text-muted);font-size:13px">No handovers recorded</div>';
}

// Prints = letterhead + patient header + the tab being printed only (typed form values frozen
// to text by printDocument()), never the ward list, tabs or duty cards.
function _printNursingTab(tabEl, title) {
  if (!_activeAdm || !tabEl) { _alert('error', 'Select a patient first'); return; }
  const pt = document.getElementById('rp-pt-name').textContent;
  printDocument([docHeader(title, pt), document.querySelector('#patient-content .rp-hdr'), tabEl],
    { title: `${title} — ${pt}` });
}
window.printHandover = function() { _printNursingTab(document.getElementById('tab-handover'), 'SBAR Shift Handover'); };
window.printNursingChart = function() {
  const tab = document.querySelector('#patient-content .rp-body:not([hidden])');
  const label = (document.querySelector('.module-tab.active')?.textContent || 'Nursing Chart').replace(/^\W+/u, '').trim();
  _printNursingTab(tab, label);
};

// ── §21k Ward Procedures ─────────────────────────────────────────────────────
window.saveWardProcedure = async function() {
  if (!_activeAdm) { _alert('error','Select a patient first'); return; }
  const proc = document.getElementById('wp-procedure').value.trim();
  if (!proc) { _alert('error','Procedure name is required'); return; }
  const payload = {
    tenant_id:         tenantId,
    ipd_admission_id:  _activeAdm.id,
    patient_id:        _activeAdm.patients?.id || null,
    procedure_date:    document.getElementById('wp-date').value || todayLocalStr(),
    procedure_time:    document.getElementById('wp-time').value || null,
    procedure_name:    proc,
    done_by_designation: document.getElementById('wp-designation').value,
    outcome:           document.getElementById('wp-outcome').value,
    notes:             document.getElementById('wp-notes').value.trim() || null,
    done_by:           userId,
  };
  const { error } = await supabase.from('ward_procedures').insert(payload);
  if (error) {
    if (error.code === '42P01') _alert('error','Run session32_ncism_gaps.sql in Supabase first');
    else _alert('error', safeErrorMessage(error, 'Something went wrong. Please try again.'));
    return;
  }
  document.getElementById('wp-procedure').value = '';
  document.getElementById('wp-notes').value = '';
  document.getElementById('wp-outcome').value = 'successful';
  _alert('success', 'Procedure logged');
  loadWardProcedures();
};

window.loadWardProcedures = async function() {
  const el = document.getElementById('ward-proc-list');
  if (!_activeAdm) { el.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;font-size:13px">Select a patient to view procedures.</div>'; return; }
  const { data, error } = await supabase
    .from('ward_procedures')
    .select('*')
    .eq('ipd_admission_id', _activeAdm.id)
    .order('procedure_date', { ascending: false });
  if (error || !data?.length) { el.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;font-size:13px">No procedures logged yet.</div>'; return; }
  // Session 205 real bug fix: procedure_name/notes are free text typed into the Log Ward
  // Procedure form, unescaped here before this same session's fix.
  el.innerHTML = data.map(p => `
    <div style="padding:10px 12px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;background:#fafff7">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="font-size:13px">${_esc(p.procedure_name)}</strong>
        <span style="font-size:11px;color:var(--text-muted)">${_esc(p.procedure_date)} ${_esc(p.procedure_time ? p.procedure_time.slice(0,5) : '')}</span>
      </div>
      <div style="font-size:11px;color:var(--text-mid);margin-top:3px">${_esc(p.done_by_designation?.replace('_',' '))} · ${_esc(p.outcome?.replace('_',' '))} ${p.notes ? '· '+_esc(p.notes) : ''}</div>
    </div>`).join('');
};

// ── Discharge Reconciliation (Session 114) ──────────────────────────────────────
// Shared staging table (ipd_stay_charges) for both this normal-path nurse
// screen and the billing clerk's fast-path manual-add pass (ipd.js) -- see
// sql/session114_ipd_discharge_workflow.sql for why a staging table exists
// instead of writing straight into bill_items.
const DISCHARGE_STATUS_LABELS = {
  pending:'Pending confirmation', confirmed:'Confirmed', billed:'Billed', voided:'Cancelled',
};

async function _renderReconIssues(admId) {
  const issues = await loadOpenChargeIssues(supabase, admId);
  return renderOpenChargeIssues(document.getElementById('recon-unpriced'), {
    supabase, tenantId, profile, issues, onChanged: () => loadDischargeReconciliation(),
  });
}

window.loadDischargeReconciliation = async function() {
  const readyWrap = document.getElementById('disc-recon-body');
  const notReady  = document.getElementById('disc-not-ready');
  if (!_activeAdm || _activeAdm.status !== 'clinically_discharged') {
    readyWrap.style.display = 'none';
    notReady.style.display  = '';
    notReady.textContent = _activeAdm
      ? "This patient's discharge hasn't been ordered by a doctor yet."
      : 'Select a patient whose discharge has been ordered by a doctor to begin reconciliation.';
    return;
  }
  notReady.style.display  = 'none';
  readyWrap.style.display = '';

  const admId = _activeAdm.id;
  const { data: staged } = await supabase.from('ipd_stay_charges')
    .select('*').eq('ipd_admission_id', admId).order('added_at');
  const rows = staged || [];

  // Session 386a (TODO §538): Panchakarma sessions are no longer staged here. The SERVER charges a session when it is COMPLETED,
  // priced from the fee with the same AYUSH code; what it cannot price becomes an "unpriced item" that the lock and the bill wait
  // for (the accountant / finance manager / MS / Super Admin choose its fee or cancel it with a reason). Before 386a this page
  // staged every session of the admission -- skipped, scheduled and in-progress ones too -- by a name match, unpriced ones at Rs 0.
  await _renderReconIssues(admId);

  renderReconciliationList(rows);
};

function renderReconciliationList(rows) {
  const el = document.getElementById('recon-list');
  if (!rows.length) {
    el.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;font-size:13px">No charges yet.</div>';
    return;
  }
  const total = rows.filter(r => r.status !== 'voided').reduce((s,r) => s + (Number(r.amount)||0), 0);
  el.innerHTML = rows.map(r => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;background:${r.status==='voided'?'#f5f5f5':'#fafff7'}">
      <div>
        <div style="font-size:13px;font-weight:600;${r.status==='voided'?'text-decoration:line-through;color:var(--text-muted)':''}">${_esc(r.description)}</div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:2px">${r.quantity} × ₹${Number(r.unit_price).toLocaleString('en-IN')} = ₹${Number(r.amount).toLocaleString('en-IN')} · ${DISCHARGE_STATUS_LABELS[r.status]||r.status}</div>
        ${r.status==='voided' && r.cancel_reason ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px">Reason: ${_esc(r.cancel_reason)}</div>` : ''}
      </div>
      ${(r.status==='pending' || r.status==='confirmed') && _canWardCharge && !isServerPosted(r) ? `<button class="btn btn-secondary btn-sm" data-onclick="voidStayCharge" data-onclick-a0="${r.id}">Cancel charge</button>` : ''}
      ${(r.status==='pending' || r.status==='confirmed') && isServerPosted(r) ? `<span style="font-size:11px;color:var(--text-muted);max-width:170px;text-align:right">Added by the server — corrected at its source</span>` : ''}
    </div>`).join('') +
    `<div style="text-align:right;font-weight:700;font-size:13px;margin-top:8px;color:var(--green-deep)">Total so far: ₹${total.toLocaleString('en-IN')}</div>`;
}

window.addManualCharge = async function() {
  if (!_activeAdm) return;
  const description = document.getElementById('rc-desc').value.trim();
  const qty   = parseFloat(document.getElementById('rc-qty').value) || 1;
  const price = parseFloat(document.getElementById('rc-price').value) || 0;
  if (!description || price <= 0) { _alert('error','Enter a description and amount.'); return; }
  // Session 319 -- catches the "typed the amount into Description by mistake" pattern
  // (found live, Patient 6/KAY-95's stray "1000" charge) without being overly strict.
  if (/^\d+(\.\d+)?$/.test(description)) { _alert('error','Description looks like a number, not a description — did you mean to type that in Unit Price instead?'); return; }
  const { error } = await supabase.from('ipd_stay_charges').insert({
    tenant_id: tenantId, ipd_admission_id: _activeAdm.id, source: 'manual',
    description, quantity: qty, unit_price: price, amount: qty * price,
    status: 'confirmed', added_by: userId,
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not add charge.')); return; }
  document.getElementById('rc-desc').value  = '';
  document.getElementById('rc-qty').value   = '1';
  document.getElementById('rc-price').value = '';
  loadDischargeReconciliation();
};

window.voidStayCharge = async function(chargeId) {
  // Session 305: charges are never deleted or silently voided -- cancel with a reason
  // (cancel_ipd_stay_charge records who/when/why).
  // Session 386a: an in-page reason panel instead of the native prompt() (no native dialogs in money flows)
  const reason = await askInPage(document.getElementById('recon-ask'), { title: 'Reason for cancelling this charge', needReason: true, okLabel: 'Cancel the charge' });
  if (reason == null) return;
  const { error } = await supabase.rpc('cancel_ipd_stay_charge', { p_charge_id: chargeId, p_reason: reason });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not cancel the charge.')); return; }
  loadDischargeReconciliation();
};

window.lockChargesAndFreeBed = async function() {
  if (!_activeAdm) return;
  // Session 386a: an in-page confirmation instead of the native confirm(); the server refuses while a PK session or an unpriced item is open
  const ok = await askInPage(document.getElementById('recon-ask'), { title: 'Lock charges and free the bed? Once locked, only billing staff can adjust charges.', okLabel: '🔒 Lock charges' });
  if (ok == null) return;
  const admId = _activeAdm.id;

  // Session 305: one server-side transaction (confirm pending charges + lock admission + free
  // bed) -- the old three separate writes could stop half-way (trainee: charges confirmed,
  // admission never locked). sql/session305e_ipd_lock_charges_rpc.sql.
  const { error } = await supabase.rpc('lock_ipd_charges', { p_admission_id: admId });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not lock charges.')); await _renderReconIssues(admId); return; }

  // ABDM M2 — create care context for DischargeSummary FHIR type (fire-and-forget).
  // 7 Sep 2026 (Session 199) — this is the real completion point for a NORMAL
  // "Discharged" admission (ipd.js's saveDischarge() only orders the discharge —
  // status -> clinically_discharged — and never declared DischargeSummary at all;
  // the ABDM call only ever existed on the rare LAMA/Transferred/Deceased fast
  // path in ipd.js, which skips this reconciliation screen entirely). Found live
  // testing a fresh IPD discharge (Uma K R) that never produced a DischargeSummary
  // record. Mirrors ipd.js's _abdmCareContextDischarge exactly — this codebase's
  // convention is a page-local copy per push site, not a shared module (same as
  // Invoice/Prescription/WellnessRecord elsewhere) — guarded only on a patient id,
  // not ABHA presence (create_care_context itself needs no ABHA, only
  // generate_link_token does, and it's given whatever identifier exists).
  if (_activeAdm?.patients?.id) {
    _abdmCareContextDischarge(_activeAdm, admId).catch(() => {});
  }

  await logAudit('ipd_charges_locked', 'ipd_admissions', admId, { by: profile?.full_name }, _ctx);
  _alert('success', 'Charges locked and bed freed. Billing clerk can now generate the final bill.');
  loadWardPatients();
  document.getElementById('patient-content').style.display = 'none';
  document.getElementById('no-patient-msg').style.display  = '';
  _activeAdm = null;
};

// ── ABDM M2 — Care context: DischargeSummary (fire-and-forget) ───────
// Deliberate page-local copy of ipd.js's _abdmCareContextDischarge (Session 199) —
// matches this codebase's existing convention of one copy per push call site
// rather than a shared module (see Invoice/Prescription/WellnessRecord elsewhere).
async function _abdmCareContextDischarge(adm, admId) {
  if (!abdmOn()) return;   // Session 379a
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const ABDM_HIP_FN = 'https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/abdm-hip';
    const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const ccRef   = `IPD-${admId}`;
    const dateStr = new Date().toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric', timeZone: 'Asia/Kolkata' });
    // Plain hyphen, not an em-dash — ABDM rejects an em-dash in careContexts[].display
    // ("ABDM-9999: Invalid display") — see ipd.js's own copy of this function.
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

// ── Helpers ───────────────────────────────────────────────────────────────────
function _fmtDate(d) { if(!d)return'—'; return new Date(d+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); } // ist-ok: local calendar date, same day everywhere
// A timestamptz comes back from Supabase as a UTC ISO string -- .slice(11,16) on it
// shows raw UTC, not the IST wall-clock time a nurse actually entered (real bug found
// live, Session 259: a Virechana Vega logged at 08:20 IST displayed as its UTC value
// instead, throwing latency negative). toLocaleTimeString with no explicit timeZone
// uses the browser's own zone, which is safe here since every AyurXpert user is
// physically in India -- same pattern already relied on elsewhere in this file (the
// Ward Procedures log, line ~699).
function _toIST(iso) { return iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }) : '—'; }
function _alert(type,msg) { notify(msg, type); }   // Session 322: shared top-layer notify()

// ── NABH Risk Assessments ──────────────────────────────────────────────────────
window.calcMorse = function() {
  const score = ['morse-fall-hist','morse-sec-dx','morse-aid','morse-iv','morse-gait','morse-mental']
    .reduce((s,id) => s + parseInt(document.getElementById(id).value||0), 0);
  document.getElementById('morse-score').textContent = score;
  const lbl = document.getElementById('morse-risk-label');
  if (score < 25)       { lbl.textContent='Low Risk';    lbl.style.background='#e8f5ee'; lbl.style.color='#1a4a2e'; }
  else if (score <= 44) { lbl.textContent='Medium Risk'; lbl.style.background='#fff3cd'; lbl.style.color='#7a4a00'; }
  else                  { lbl.textContent='High Risk';   lbl.style.background='#fdecea'; lbl.style.color='#8b1a1a'; }
};

window.calcBraden = function() {
  const score = ['braden-sensory','braden-moisture','braden-activity','braden-mobility','braden-nutrition','braden-friction']
    .reduce((s,id) => s + parseInt(document.getElementById(id).value||0), 0);
  document.getElementById('braden-score').textContent = score;
  const lbl = document.getElementById('braden-risk-label');
  if (score <= 9)       { lbl.textContent='High Risk';   lbl.style.background='#fdecea'; lbl.style.color='#8b1a1a'; }
  else if (score <= 12) { lbl.textContent='Medium Risk'; lbl.style.background='#fff3cd'; lbl.style.color='#7a4a00'; }
  else if (score <= 14) { lbl.textContent='Low Risk';    lbl.style.background='#fff3cd'; lbl.style.color='#7a4a00'; }
  else                  { lbl.textContent='No Risk';     lbl.style.background='#e8f5ee'; lbl.style.color='#1a4a2e'; }
};

window.saveRiskAssessment = async function(type) {
  if (!_activeAdm) { _alert('error','Select a patient first'); return; }
  const interventions = document.getElementById('risk-interventions').value.trim();
  let payload = {
    tenant_id: tenantId,
    patient_id: _activeAdm.patients?.id,
    ipd_admission_id: _activeAdm.id,
    assessment_type: type,
    assessed_by: userId,
    interventions: interventions || null,
  };
  if (type === 'morse_fall') {
    const total = parseInt(document.getElementById('morse-score').textContent);
    const risk  = total < 25 ? 'low' : total <= 44 ? 'medium' : 'high';
    payload = { ...payload,
      morse_fall_history: parseInt(document.getElementById('morse-fall-hist').value),
      morse_secondary_dx: parseInt(document.getElementById('morse-sec-dx').value),
      morse_ambulatory_aid: parseInt(document.getElementById('morse-aid').value),
      morse_iv_heplock: parseInt(document.getElementById('morse-iv').value),
      morse_gait: parseInt(document.getElementById('morse-gait').value),
      morse_mental_status: parseInt(document.getElementById('morse-mental').value),
      morse_total: total, risk_level: risk,
    };
  } else {
    const total = parseInt(document.getElementById('braden-score').textContent);
    // Session 178 real bug fix: this used to fall through to 'low' for BOTH the 13-14
    // range AND the >14 range, silently losing the "No Risk" distinction calcBraden()'s
    // own UI clearly shows (High <=9 / Medium 10-12 / Low 13-14 / No Risk >=15). Needed
    // a real 5th value on risk_assessments.risk_level's CHECK constraint first
    // (sql/session178_nursing_html_fixes.sql) since 'none' wasn't previously allowed.
    const risk  = total <= 9 ? 'high' : total <= 12 ? 'medium' : total <= 14 ? 'low' : 'none';
    payload = { ...payload,
      braden_sensory_perception: parseInt(document.getElementById('braden-sensory').value),
      braden_moisture: parseInt(document.getElementById('braden-moisture').value),
      braden_activity: parseInt(document.getElementById('braden-activity').value),
      braden_mobility: parseInt(document.getElementById('braden-mobility').value),
      braden_nutrition: parseInt(document.getElementById('braden-nutrition').value),
      braden_friction_shear: parseInt(document.getElementById('braden-friction').value),
      braden_total: total, risk_level: risk,
    };
  }
  const { error } = await supabase.from('risk_assessments').insert(payload);
  if (error) { _alert('error', safeErrorMessage(error, 'Could not save risk assessment.')); return; }
  document.getElementById('risk-saved-msg').style.display = '';
  setTimeout(() => { document.getElementById('risk-saved-msg').style.display = 'none'; }, 3000);
  loadRiskHistory();
};

async function loadRiskHistory() {
  if (!_activeAdm) return;
  const el = document.getElementById('risk-history');
  const { data } = await supabase.from('risk_assessments')
    .select('assessment_type,risk_level,morse_total,braden_total,assessment_datetime,profiles!assessed_by(full_name)')
    .eq('ipd_admission_id', _activeAdm.id)
    .order('assessment_datetime', { ascending: false }).limit(10);
  if (!data?.length) { el.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;font-size:13px">No assessments recorded yet.</div>'; return; }
  const typeLabel = { morse_fall:'Morse Fall', braden:'Braden (Pressure Ulcer)', dvt:'DVT', nutritional:'Nutritional' };
  // Session 178: 'none' added alongside the fix to saveRiskAssessment() so a Braden score
  // >=15 ("No Risk" on the live calculator) shows the same way here instead of the old
  // silent fallback to 'low'. riskLabel replaces the old bare text-transform:capitalize on
  // the raw enum value, which also rendered 'very_high' as the awkward "Very_high".
  const riskColor = { none:'#1a4a2e', low:'#2d7a4f', medium:'#7a4a00', high:'#8b1a1a', very_high:'#8b1a1a' };
  const riskLabel = { none:'No Risk', low:'Low', medium:'Medium', high:'High', very_high:'Very High' };
  el.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px">
    <thead><tr style="background:#f5faf7"><th style="padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)">Assessment</th><th style="padding:6px 10px;text-align:center;border-bottom:1.5px solid var(--border)">Score</th><th style="padding:6px 10px;text-align:center;border-bottom:1.5px solid var(--border)">Risk</th><th style="padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)">Assessed By</th><th style="padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)">Date/Time</th></tr></thead>
    <tbody>${data.map(r => `<tr><td style="padding:6px 10px;border-bottom:1px solid #f0f4f2">${typeLabel[r.assessment_type]||r.assessment_type}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;text-align:center;font-weight:600">${r.morse_total ?? r.braden_total ?? '—'}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;text-align:center"><span style="font-size:11px;font-weight:600;color:${riskColor[r.risk_level]||'#333'};background:${riskColor[r.risk_level]||'#333'}15;padding:2px 8px;border-radius:10px">${riskLabel[r.risk_level] || r.risk_level || '—'}</span></td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2">${_esc(r.profiles?.full_name)||'—'}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;color:var(--text-muted)">${new Date(r.assessment_datetime).toLocaleString('en-IN',{dateStyle:'short',timeStyle:'short',timeZone:'Asia/Kolkata'})}</td></tr>`).join('')}
    </tbody></table>`;
}

// ── Panchakarma Care Plan (Session 210) — oversight + Snehapana dosing (Session 255) ─
// Deliberately NOT the generic Ward Procedures tab, and NOT a copy of MAR's grid
// either (MAR turned out to be single-day-only, regenerated fresh from `frequency`
// every render, not a stored per-day schedule -- confirmed by reading loadMar()).
// The general "nursing sees, doesn't administer" boundary from Session 210 still holds
// for ordinary sessions (start/complete/skip stays the therapist's action on
// therapist.html) -- but Session 255 deliberately reverses it specifically for
// Snehapana's Jeeryamana/Jeerna/Samyak-Snigdha/Ayoga/Atiyoga signs, confirmed live with
// Dr. Venkatesh: those are ward-observed (nurse/PG/intern/doctor, whoever is present
// when the signs appear through the day), not something a therapist administering one
// morning dose would ever see. Dose ADMINISTRATION itself stays on therapist.html
// (matches Session 251's worklist model); this page is sign-recording + the doctor's
// next-day dose confirmation only. Only ever populated for an Admission-setting plan --
// Day Care/OPD plans have no bed, so that patient never reaches this ward-based page.
const PK_PHASE_LABEL = { purvakarma: 'Purvakarma', pradhanakarma: 'Pradhanakarma', paschatkarma: 'Paschatkarma' };
const PK_PHASE_COLOR = { purvakarma: '#7a5a00', pradhanakarma: '#1a4080', paschatkarma: '#1a4a2e' };
const PK_SESSION_STATUS_LABEL = { scheduled: 'Scheduled', in_progress: 'In Progress', completed: '✓ Done', skipped: 'Skipped' };
const PK_SESSION_STATUS_COLOR = { scheduled: '#555', in_progress: '#1a4080', completed: '#1a6b3a', skipped: '#8b1a1a' };

// Fixed vocabularies confirmed live by Dr. Venkatesh (Charaka Samhita / Ashtanga
// Hrudaya) -- kept as {value,label} pairs so the stored text[] values stay stable
// snake_case even if display wording is later refined.
const PK_JEERYAMANA_SIGNS = [
  ['bhrama', 'Bhrama (dizziness/giddiness)'], ['praseka', 'Praseka (salivation)'],
  ['hrillasa', 'Hrillasa (mild nausea)'], ['daha', 'Daha (burning sensation)'],
  ['gaurava', 'Gaurava (heaviness)'], ['pipasa', 'Pipasa (intense thirst)'],
];
const PK_JEERNA_SIGNS = [
  ['suddha_udgara', 'Suddha Udgara (clean belching)'], ['utsaha', 'Utsaha (energy return)'],
  ['laghuta', 'Laghuta (lightness)'], ['kshudha_trishna_anuvritti', 'Kshudha & Trishna Anuvritti (hunger/thirst return)'],
  ['vatanulomana', 'Vatanulomana (normal flatus passage)'],
];
const PK_SAMYAK_SNIGDHA_SIGNS = [
  ['vatanulomana', 'Vatanulomana (proper downward flatus/bowel)'], ['deepthi_agni', 'Deepthi Agni (increased appetite/digestive fire)'],
  ['pureesha_snigdhatva', 'Pureesha Snigdhatva & Ashatathva (oily, soft, well-formed stools)'],
  ['gatralaghavata', 'Gatralaghavata (lightness throughout body)'], ['twak_snigdhatva', 'Twak Snigdhatva & Prasada (soft, glowing skin)'],
  ['sneha_udvega', 'Sneha Udvega (aversion to more ghee/oil)'], ['angashitila', 'Angashitila (relaxation of joints/muscles)'],
];
const PK_ATIYOGA_SIGNS = [
  ['nausea_vomiting', 'Nausea / vomiting'], ['excessive_salivation', 'Excessive salivation'],
  ['severe_lethargy', 'Severe lethargy'], ['diarrhoea_mucous', 'Diarrhoea / mucous stools'],
];
const PK_AYOGA_SIGNS = [
  ['hard_dry_stools', 'Hard, dry stools'], ['bloating_flatulence', 'Bloating and flatulence'],
  ['skin_dryness', 'Skin dryness'], ['weak_agni', 'Weak digestive fire'],
];

// ── Session 258 -- Virechana Vega Assessment (Chaturvidha Shuddhi) ─────────────────
// Fixed vocabularies confirmed by Dr. Venkatesh from Charaka Samhita/Sushruta Samhita/
// Ashtanga Hridaya. Separate arrays from Snehapana's above (different classical
// criteria set, deliberately not reused even where a sign name is superficially close).
const PK_SAMYAK_YOGA_SIGNS = [
  ['deha_laghuta', 'Deha Laghuta (lightness of body)'], ['hridaya_shuddhi', 'Hridaya Shuddhi (clarity of chest/heart)'],
  ['indriya_shuddhi', 'Indriya Shuddhi (clarity of senses)'], ['agni_deepti', 'Agni Deepti (digestive fire awakened)'],
  ['srotovishodhana', 'Srotovishodhana (channels feel clear)'], ['kshudha_pipasa', 'Increased appetite & thirst'],
  ['udara_laghuta', 'Lightness of abdomen'], ['vata_anulomana', 'Timely elimination of flatus'],
];
const PK_VIRE_AYOGA_SIGNS = [
  ['kandu', 'Kandu (skin itching)'], ['deha_gaurava', 'Heaviness of body'],
  ['stabdhata', 'Stiffness'], ['vibandha', 'Retention of stool/flatus/urine'],
  ['sanga_bhava', 'Feeling impurities still congested'],
];
const PK_VIRE_ATIYOGA_SIGNS = [
  ['rakta_kapha_without_mala', 'Mucus/blood discharge without fecal matter'], ['anga_marda', 'Body ache'],
  ['kampa', 'Tremors'], ['tamo_darshana', 'Tamo Darshana (blindness/fainting)'],
  ['hikka', 'Hiccups'], ['atisara_shosha', 'Profound dehydration'],
];
const PK_ANTYAKI_LABEL = { vit: 'Vit (Feces)', pitta: 'Pitta (Bile)', kapha: 'Kapha (Mucus)', vata_clear: 'Vata / Clear fluid' };
const PK_SHUDDHI_LABEL = {
  pravara: 'Pravara (Superior)', madhyama: 'Madhyama (Moderate)', avara: 'Avara (Mild)',
  ayoga: 'Ayoga (Inadequate)', atiyoga: 'Atiyoga (Excessive — ALERT)',
};
const PK_SHUDDHI_COLOR = { pravara: 'var(--green-deep)', madhyama: 'var(--blue)', avara: 'var(--orange)', ayoga: 'var(--gold)', atiyoga: 'var(--red)' };

let _pkSnehaDoses = []; // flat list of pk_snehapana_doses rows for the currently-loaded plan(s)
let _pkVireAssessments = []; // flat list of pk_virechana_assessment rows for the currently-loaded plan(s)

async function loadPkCarePlan() {
  const el = document.getElementById('pk-careplan-content');
  if (!el || !_activeAdm) return;

  const { data: plans, error } = await supabase
    .from('pk_care_plans')
    .select(`
      id, status, created_at,
      pk_care_plan_protocols(
        id, protocol_label, koshtha, snehapana_start_dose_ml, snehapana_increment_ml, niruha_formula_name,
        pk_care_plan_days(id, phase, activity_label, planned_date, sequence_order, ayush_code, location_mode, pk_therapy_sessions(status), pk_snehapana_doses(*), pk_virechana_assessment(*, pk_virechana_vegas(*), clinical_media(file_url, caption)))
      )
    `)
    .eq('tenant_id', tenantId)
    .eq('ipd_admission_id', _activeAdm.id)
    .order('created_at', { ascending: false });

  if (error) { el.innerHTML = `<div style="color:#c0392b;font-size:12px">Could not load care plan: ${_esc(error.message)}</div>`; return; }
  if (!plans?.length) {
    el.innerHTML = `<div style="text-align:center;color:var(--text-muted);padding:24px;font-size:13px">No Panchakarma Care Plan for this admission.</div>`;
    return;
  }

  // Session 279 -- the doctor's real prescribed Niruha Basti formula (name +
  // ingredients), read-only reference so ward staff can see exactly what's being
  // administered without needing to ask the therapist. pk_care_plan_medicines has
  // no FK to pk_care_plan_days (it's scoped by protocol_instance_id + activity_label,
  // same as therapist.js/doctor.js already read it) -- one flat query, matched
  // client-side.
  const allProtocolIds = plans.flatMap(p => (p.pk_care_plan_protocols || []).map(pr => pr.id));
  let niruhaMedsByProtocol = {};
  if (allProtocolIds.length) {
    const { data: meds } = await supabase.from('pk_care_plan_medicines')
      .select('protocol_instance_id, activity_label, medicine_name, basti_component, custom_component_label, quantity_value, quantity_unit')
      .in('protocol_instance_id', allProtocolIds);
    // Filtered client-side (not every row here is a Niruha component -- other
    // activities in the same protocol share this table too).
    (meds || []).filter(m => m.basti_component || m.custom_component_label).forEach(m => {
      const key = `${m.protocol_instance_id}|${m.activity_label}`;
      (niruhaMedsByProtocol[key] = niruhaMedsByProtocol[key] || []).push(m);
    });
  }

  const today = todayLocalStr();
  // Matches confirm_snehapana_dose()'s real server-side _pk_snehapana_dose_confirm_ok()
  // exactly -- deliberately excludes trainee_doctor (PG/intern can record signs, same
  // as everyone else with page access, but next-day dose confirmation stays the
  // doctor's own call, per Dr. Venkatesh's explicit "confirmed by doctor").
  const canConfirmDose = profile?.role === 'doctor' || ['super_admin', 'dept_admin'].includes(profile?.role) || profile?.secondary_role === 'dept_admin';
  _pkSnehaDoses = [];
  _pkVireAssessments = [];

  el.innerHTML = plans.map(p => {
    const rows = (p.pk_care_plan_protocols || [])
      .flatMap(pr => (pr.pk_care_plan_days || []).map(d => ({ ...d, protocol_label: pr.protocol_label, protocol_id: pr.id, niruha_formula_name: pr.niruha_formula_name })))
      .sort((a, b) => (a.planned_date || '').localeCompare(b.planned_date || '') || a.sequence_order - b.sequence_order);

    return `<div style="border:1.5px solid var(--border);border-radius:8px;padding:12px 14px;margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <div style="font-weight:700;font-size:13px;color:var(--green-deep)">Plan — ${_esc(p.status)}</div>
        <div style="font-size:11px;color:var(--text-muted)">Created ${_fmtDate(istDateOf(p.created_at))}</div>
      </div>
      <div style="overflow-x:auto">
      <table style="width:100%;font-size:12px;border-collapse:collapse">
        <thead><tr style="background:#f5faf7">
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Date</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Protocol</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Phase</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Activity</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Status</th>
          <th style="padding:5px 8px;text-align:left;border-bottom:1.5px solid var(--border)">Dosing / Assessment</th>
        </tr></thead>
        <tbody>
          ${rows.map(d => {
            const sessStatus = d.pk_therapy_sessions?.status || 'scheduled';
            const isToday = d.planned_date === today;
            // pk_snehapana_doses/pk_virechana_assessment both have a UNIQUE constraint
            // on care_plan_day_id, so PostgREST embeds each as a single object, not an
            // array -- confirmed live testing therapist.js's identical embed (a plain
            // .[0] index silently returned undefined every time).
            const sneha = d.ayush_code === 'PCK54' ? (d.pk_snehapana_doses || null) : null;
            if (sneha) _pkSnehaDoses.push(sneha);
            const vire = d.ayush_code === 'PCK64' ? (d.pk_virechana_assessment || null) : null;
            if (vire) _pkVireAssessments.push(vire);
            // Session 279 -- real prescribed Niruha Basti formula (name + every
            // ingredient), matched by the same protocol_instance_id+activity_label
            // key doctor.js saved it under.
            const niruhaMeds = niruhaMedsByProtocol[`${d.protocol_id}|${d.activity_label}`];
            return `<tr style="border-bottom:1px solid #f0f4f2;${isToday ? 'background:#fff8e1' : ''}">
              <td style="padding:5px 8px">${_esc(d.planned_date || '—')}${isToday ? ' <strong>(Today)</strong>' : ''}</td>
              <td style="padding:5px 8px">${_esc(d.protocol_label)}</td>
              <td style="padding:5px 8px"><span style="font-size:10px;font-weight:600;color:${PK_PHASE_COLOR[d.phase] || '#333'};background:${PK_PHASE_COLOR[d.phase] || '#333'}15;padding:2px 7px;border-radius:8px">${PK_PHASE_LABEL[d.phase] || d.phase}</span></td>
              <td style="padding:5px 8px">${_esc(d.activity_label)}</td>
              <td style="padding:5px 8px">${d.location_mode === 'home'
                ? `<span style="font-size:11px;font-weight:600;color:var(--gold)">🏠 Advised at home</span>`
                : `<span style="font-size:11px;font-weight:600;color:${PK_SESSION_STATUS_COLOR[sessStatus] || '#333'}">${PK_SESSION_STATUS_LABEL[sessStatus] || sessStatus}</span>`}</td>
              <td style="padding:5px 8px">${sneha ? _renderSnehaDoseCell(sneha, canConfirmDose) : (vire ? _renderVireAssessmentCell(vire, canConfirmDose) : (niruhaMeds ? _renderNiruhaFormulaCell(d.niruha_formula_name, niruhaMeds) : '—'))}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
      </div>
    </div>`;
  }).join('');
}

// Session 279 -- read-only reference: the doctor's real prescribed Niruha Basti
// formula, grouped by component so ward staff can see exactly what's being
// administered. Not editable here -- doctor.js's wizard is the only place this
// is authored/changed.
const _PK_COMPONENT_ORDER = ['madhu', 'lavana', 'sneha', 'kalka', 'kwatha', 'avapa'];
const _PK_COMPONENT_SHORT = { madhu: 'Madhu', lavana: 'Lavana', sneha: 'Sneha', kalka: 'Kalka', kwatha: 'Kwatha', avapa: 'Avapa' };
function _renderNiruhaFormulaCell(formulaName, meds) {
  const byComponent = {};
  const extra = {};
  meds.forEach(m => {
    if (m.basti_component) (byComponent[m.basti_component] = byComponent[m.basti_component] || []).push(m);
    else if (m.custom_component_label) (extra[m.custom_component_label] = extra[m.custom_component_label] || []).push(m);
  });
  const itemStr = m => `${_esc(m.medicine_name || '—')}${m.quantity_value ? ` (${m.quantity_value}${_esc(m.quantity_unit || '')})` : ''}`;
  const lines = [
    ..._PK_COMPONENT_ORDER.filter(c => byComponent[c]?.length).map(c =>
      `<div><strong>${_PK_COMPONENT_SHORT[c]}:</strong> ${byComponent[c].map(itemStr).join(', ')}</div>`),
    ...Object.entries(extra).map(([label, items]) =>
      `<div><strong>${_esc(label)}:</strong> ${items.map(itemStr).join(', ')}</div>`),
  ];
  return `<div style="font-size:11px;line-height:1.5">
    ${formulaName ? `<div style="font-weight:700;color:var(--green-deep);margin-bottom:2px">🌿 ${_esc(formulaName)}</div>` : ''}
    ${lines.join('')}
  </div>`;
}

function _renderSnehaDoseCell(sneha, isDoctorLike) {
  const given = sneha.administered_dose_ml
    ? `Given: <strong>${_esc(sneha.administered_dose_ml)}ml</strong>${sneha.administered_at ? ' @ ' + _esc(_toIST(sneha.administered_at)) : ''}`
    : (sneha.planned_dose_ml ? `Planned: <strong>${_esc(sneha.planned_dose_ml)}ml</strong>` : '<span style="color:var(--text-muted)">awaiting prior day</span>');
  const signsCount = ['jeeryamana_signs', 'jeerna_signs', 'samyak_snigdha_signs', 'atiyoga_signs', 'ayoga_signs']
    .reduce((n, k) => n + (sneha[k]?.length || 0), 0);
  const doctorEdit = isDoctorLike && !sneha.administered_dose_ml && sneha.planned_dose_ml
    ? `<input type="number" min="1" value="${_esc(sneha.planned_dose_ml)}" style="width:60px;height:24px;font-size:11px;margin-left:4px"
        data-onchange="_pkConfirmSnehaDose" data-onchange-a0="${sneha.id}" data-onchange-a1="@this" title="Doctor: confirm/edit this day's dose"/>`
    : '';
  const atiyoga = sneha.atiyoga_signs?.length ? `<span style="color:#c0392b;font-weight:700;margin-left:4px" title="Atiyoga (over-oleation) signs recorded">⚠ Atiyoga</span>` : '';
  // Session 256 -- surfaced only once Samyak Snigdha signs are actually on record (a
  // real clinical basis for the decision, not a button available on every random day)
  // and only for the doctor -- stopping the course cancels real future sessions and
  // reschedules everything after, a genuinely consequential action.
  const stopBtn = isDoctorLike && sneha.administered_dose_ml && sneha.samyak_snigdha_signs?.length
    ? `<button type="button" class="icon-btn" data-onclick="stopSnehapanaHere" data-onclick-a0="${sneha.care_plan_day_id}"
        style="font-size:10px;padding:2px 6px;margin-top:2px;margin-left:4px;color:#c0392b" title="Samyak Snigdha reached -- stop Snehapana after this day">
        🛑 Stop Here
      </button>`
    : '';
  return `<div style="font-size:11px">${given}${doctorEdit}${atiyoga}<br>
    <button type="button" class="icon-btn" data-onclick="openSnehaSignsModal" data-onclick-a0="${sneha.id}"
      style="font-size:10px;padding:2px 6px;margin-top:2px" title="Record Jeeryamana/Jeerna/Samyak Snigdha signs">
      📋 Signs${signsCount ? ` (${signsCount})` : ''}
    </button>${stopBtn}</div>`;
}

window.stopSnehapanaHere = async function(carePlanDayId) {
  if (!confirm(
    'Stop Snehapana after this day?\n\n' +
    'Any remaining planned Snehapana days will be cancelled, and every later activity ' +
    '(Abhyanga+Sweda, the main procedure, Samsarjana Krama) will move earlier to start ' +
    'right after this day. Any room/therapist already assigned to those later sessions ' +
    'will be cleared and need reassigning for the new dates.'
  )) return;

  const { data, error } = await supabase.rpc('stop_snehapana_early', { p_last_care_plan_day_id: carePlanDayId });
  if (error) { alert(safeErrorMessage(error, 'Could not stop Snehapana early.')); return; }
  await logAudit('pk_snehapana_stopped_early', 'pk_care_plan_days', carePlanDayId, { cancelled_days: data }, _ctx);
  alert(data > 0 ? `Snehapana stopped -- ${data} remaining day(s) cancelled, later activities rescheduled.` : 'Already the last planned day -- nothing to change.');
  await loadPkCarePlan();
};

// ── Snehapana Signs modal ──────────────────────────────────────────────────────────
window.openSnehaSignsModal = function(doseId) {
  const d = _pkSnehaDoses.find(x => x.id === doseId);
  if (!d) return;
  document.getElementById('sneha-dose-id').value = doseId;
  // Real bug found live (Dr. Venkatesh's screenshot): these checkboxes sit inside a
  // .field-classed container for the label styling above them, but nursing.html's own
  // ".field input,.field select,.field textarea{width:100%;height:44px;...}" rule
  // catches them too -- every checkbox rendered as a full-width 44px box. Inline style
  // on the input itself (higher specificity than the class selector) overrides it
  // back to a normal-sized checkbox rather than restructuring the modal's markup.
  const fill = (containerId, vocab, selected) => {
    document.getElementById(containerId).innerHTML = vocab.map(([val, label]) => `
      <label style="display:flex;align-items:center;gap:7px;font-size:12px;margin-bottom:5px;cursor:pointer">
        <input type="checkbox" value="${val}" ${selected?.includes(val) ? 'checked' : ''}
          style="width:16px;height:16px;min-width:16px;flex-shrink:0;accent-color:var(--green-mid);border-radius:3px;padding:0;background:none"/>
        <span>${_esc(label)}</span>
      </label>`).join('');
  };
  fill('sneha-jeeryamana-list', PK_JEERYAMANA_SIGNS, d.jeeryamana_signs);
  fill('sneha-jeerna-list', PK_JEERNA_SIGNS, d.jeerna_signs);
  fill('sneha-samyak-list', PK_SAMYAK_SNIGDHA_SIGNS, d.samyak_snigdha_signs);
  fill('sneha-atiyoga-list', PK_ATIYOGA_SIGNS, d.atiyoga_signs);
  fill('sneha-ayoga-list', PK_AYOGA_SIGNS, d.ayoga_signs);
  document.getElementById('sneha-notes').value = d.notes || '';
  document.getElementById('sneha-jeerna-observed').textContent = d.jeerna_observed_at
    ? `Jeerna first recorded ${_fmtDate(istDateOf(d.jeerna_observed_at))} ${_toIST(d.jeerna_observed_at)}` : '';
  document.getElementById('sneha-signs-modal-overlay').style.display = 'flex';
};
window.closeSnehaSignsModal = function() { document.getElementById('sneha-signs-modal-overlay').style.display = 'none'; };
window._closeSnehaSignsIfBackdrop = function(isTarget) { if (isTarget) closeSnehaSignsModal(); };

function _checkedValues(containerId) {
  return Array.from(document.querySelectorAll(`#${containerId} input[type=checkbox]:checked`)).map(el => el.value);
}

window.saveSnehaSigns = async function() {
  const doseId = document.getElementById('sneha-dose-id').value;
  if (!doseId) return;
  const jeerna = _checkedValues('sneha-jeerna-list');
  const { error } = await supabase.rpc('record_snehapana_signs', {
    p_dose_id: doseId,
    p_jeeryamana: _checkedValues('sneha-jeeryamana-list'),
    p_jeerna: jeerna,
    // Recording any Jeerna sign IS the observation -- stamp the time now, same instant
    // as the whoever's-present nurse/PG/intern/doctor is actually looking at the patient.
    p_jeerna_time: jeerna.length > 0,
    p_samyak_snigdha: _checkedValues('sneha-samyak-list'),
    p_atiyoga: _checkedValues('sneha-atiyoga-list'),
    p_ayoga: _checkedValues('sneha-ayoga-list'),
    p_notes: document.getElementById('sneha-notes').value.trim() || null,
  });
  if (error) { alert(safeErrorMessage(error, 'Could not save Snehapana signs.')); return; }
  closeSnehaSignsModal();
  await loadPkCarePlan();
};

// Doctor-only inline dose confirm/edit (input rendered only for isDoctorLike, but the
// real gate is server-side via confirm_snehapana_dose()'s _pk_snehapana_dose_confirm_ok()).
window._pkConfirmSnehaDose = async function(doseId, inputEl) {
  const v = Number(inputEl.value);
  if (!(v > 0)) return;
  const { error } = await supabase.rpc('confirm_snehapana_dose', { p_dose_id: doseId, p_dose_ml: v });
  if (error) { alert(safeErrorMessage(error, 'Could not confirm dose.')); return; }
  await loadPkCarePlan();
};

// ── Session 258 -- Virechana Vega Assessment cell + modals ─────────────────────────
// Builds the query string virechana-vega-form.html reads for pre-fill -- patient/bed
// info always available (comes from the already-loaded _activeAdm), drug/time only
// once Start has actually been clicked. "doctor" is deliberately left blank: this
// page doesn't currently load admitting_doctor_id, and guessing the logged-in staff
// member (who's often the nurse, not the doctor) would print a wrong name -- staff
// can hand-write it from the case sheet. The UHID is the stored patients.uhid (Session 321);
// URLSearchParams percent-encodes it, so the '/' in 'AYX/2627/000001' is safe in the query string.
function _vireFormUrl(vire) {
  const p = _activeAdm?.patients;
  const params = new URLSearchParams({
    name: p?.name || '',
    age: p ? `${p.age || '?'} / ${(p.gender || '').charAt(0).toUpperCase() || '?'}` : '',
    bed: _activeAdm?.beds?.bed_number || '',
  });
  if (p?.uhid) params.set('uhid', p.uhid);
  if (vire.drug_administered) params.set('drug', vire.drug_administered);
  if (vire.time_administered) params.set('time', _toIST(vire.time_administered));
  return `virechana-vega-form.html?${params.toString()}`;
}

function _renderVireAssessmentCell(vire, isDoctorLike) {
  if (!vire.time_administered) {
    // Not started yet -- inline mini-form, same "input sits directly in the cell"
    // pattern as Snehapana's doctorEdit, rather than a whole extra modal for one field.
    // Print is available here too (blank drug/time) since the real workflow is print
    // FIRST, hand it to the patient, THEN click Start -- not necessarily the other
    // way round.
    return `<div style="font-size:11px">
      <input type="text" id="vire-drug-${vire.id}" placeholder="Drug administered" style="width:110px;height:24px;font-size:11px"/>
      <button type="button" class="icon-btn" data-onclick="startVireAssessment" data-onclick-a0="${vire.id}"
        style="font-size:10px;padding:2px 6px;margin-top:3px" title="Record Virechana drug administered now">▶ Start</button><br>
      <a href="${_vireFormUrl(vire)}" target="_blank" rel="noopener" class="icon-btn"
        style="font-size:10px;padding:2px 6px;margin-top:3px;display:inline-block;text-decoration:none" title="Print the blank Vega sheet to hand to the patient">🖨 Print Vega Sheet</a>
    </div>`;
  }

  const latency = vire.latency_minutes != null ? `${vire.latency_minutes} min latency` : 'awaiting first Vega';
  const level = vire.calculated_shuddhi_level;
  const levelBadge = level
    ? `<span style="font-size:10px;font-weight:700;color:${PK_SHUDDHI_COLOR[level]}">${_esc(PK_SHUDDHI_LABEL[level])}</span>`
    : `<span style="color:var(--text-muted)">grading pending</span>`;
  const antyaki = vire.antyaki_status ? ` · Antyaki: ${_esc(PK_ANTYAKI_LABEL[vire.antyaki_status] || vire.antyaki_status)}` : '';
  const signsCount = ['samyak_yoga_signs', 'ayoga_signs', 'atiyoga_signs'].reduce((n, k) => n + (vire[k]?.length || 0), 0);
  const atiyogaFlag = vire.atiyoga_signs?.length ? `<span style="color:var(--red);font-weight:700;margin-left:4px" title="Atiyoga (excessive purgation) signs recorded">⚠ Atiyoga</span>` : '';

  const confirmCtrl = (isDoctorLike && level && !vire.confirmed_shuddhi_level)
    ? `<div style="margin-top:4px">
        <select id="vire-confirm-select-${vire.id}" style="font-size:10.5px;height:22px">
          ${['pravara', 'madhyama', 'avara', 'ayoga', 'atiyoga'].map(l => `<option value="${l}" ${l === level ? 'selected' : ''}>${_esc(PK_SHUDDHI_LABEL[l])}</option>`).join('')}
        </select>
        <button type="button" class="icon-btn" data-onclick="confirmVireShuddhi" data-onclick-a0="${vire.id}"
          style="font-size:10px;padding:2px 6px" title="Confirm grade -- sets the Samsarjana Krama diet length">✅ Confirm</button>
      </div>`
    : (vire.confirmed_shuddhi_level
      ? `<div style="margin-top:3px;font-size:10.5px;color:${PK_SHUDDHI_COLOR[vire.confirmed_shuddhi_level]}">✅ Confirmed: ${_esc(PK_SHUDDHI_LABEL[vire.confirmed_shuddhi_level])}</div>`
      : '');

  const vegas = vire.pk_virechana_vegas || [];
  const vegaLog = vegas.length
    ? `<details style="margin-top:3px"><summary style="font-size:10px;cursor:pointer;color:var(--text-muted)">View Vega log (${vegas.length})</summary>
        <table style="width:100%;font-size:10px;margin-top:3px;border-collapse:collapse">
          <thead><tr><th style="text-align:left;padding:2px 4px">#</th><th style="text-align:left;padding:2px 4px">Time</th><th style="text-align:left;padding:2px 4px">Qty</th><th style="text-align:left;padding:2px 4px">Bristol</th><th style="text-align:left;padding:2px 4px">Antyaki</th><th style="text-align:left;padding:2px 4px"></th></tr></thead>
          <tbody>${vegas.slice().sort((a, b) => a.vega_number - b.vega_number).map(v => `<tr>
            <td style="padding:2px 4px">${v.vega_number}</td>
            <td style="padding:2px 4px">${_esc(_toIST(v.occurred_at))}</td>
            <td style="padding:2px 4px">${v.quantity_ml != null ? _esc(v.quantity_ml) + 'ml' : '—'}</td>
            <td style="padding:2px 4px">${v.bristol_type != null ? 'Type ' + v.bristol_type : '—'}</td>
            <td style="padding:2px 4px">${_esc(PK_ANTYAKI_LABEL[v.antyaki_substance] || v.antyaki_substance)}</td>
            <td style="padding:2px 4px;color:var(--text-muted)">${v.counts_toward_grading === false ? 'excl.' : ''}</td>
          </tr>`).join('')}</tbody>
        </table>
      </details>`
    : '';

  return `<div style="font-size:11px">
    ${_esc(vire.drug_administered || 'Virechana')} @ ${_esc(_toIST(vire.time_administered))}<br>
    Vegas: <strong>${vire.total_vegas}</strong> (${_esc(vire.total_volume_ml)}ml) · ${_esc(latency)}<br>
    ${levelBadge}${antyaki}${atiyogaFlag}
    ${confirmCtrl}
    <button type="button" class="icon-btn" data-onclick="openVireVegaModal" data-onclick-a0="${vire.id}"
      style="font-size:10px;padding:2px 6px;margin-top:3px" title="Log a single Vega right now (rare -- staff present bedside)">+ Vega</button>
    <button type="button" class="icon-btn" data-onclick="openVireBulkModal" data-onclick-a0="${vire.id}"
      style="font-size:10px;padding:2px 6px;margin-top:3px" title="Transcribe the patient's printed Vega sheet, handed over at end of day">📋 Bulk Entry</button>
    <a href="${_vireFormUrl(vire)}" target="_blank" rel="noopener" class="icon-btn"
      style="font-size:10px;padding:2px 6px;margin-top:3px;display:inline-block;text-decoration:none" title="Print/reprint the Vega sheet (drug + time pre-filled)">🖨 Print</a>
    <button type="button" class="icon-btn" data-onclick="openVireSignsModal" data-onclick-a0="${vire.id}"
      style="font-size:10px;padding:2px 6px;margin-top:3px" title="Record Samyak Yoga/Ayoga/Atiyoga signs">
      📋 Signs${signsCount ? ` (${signsCount})` : ''}
    </button>
    <button type="button" class="icon-btn" data-onclick="triggerVireScanUpload" data-onclick-a0="${vire.id}"
      style="font-size:10px;padding:2px 6px;margin-top:3px" title="Upload a scanned/photographed copy of the patient's filled sheet">📷 ${vire.clinical_media ? 'Replace Scan' : 'Upload Scan'}</button>
    ${vire.clinical_media ? `<button type="button" class="icon-btn" data-onclick="viewVireScannedForm" data-onclick-a0="${vire.id}"
      style="font-size:10px;padding:2px 6px;margin-top:3px" title="View the uploaded scan">📎 View Scan</button>` : ''}
    ${vegaLog}
  </div>`;
}

window.startVireAssessment = async function(assessmentId) {
  const input = document.getElementById(`vire-drug-${assessmentId}`);
  const drug = input?.value.trim() || null;
  const { error } = await supabase.rpc('start_virechana_assessment', { p_assessment_id: assessmentId, p_drug: drug });
  if (error) { alert(safeErrorMessage(error, 'Could not start Virechana assessment.')); return; }
  await loadPkCarePlan();
};

// AyurXpert is India-only (every tenant operates in IST) -- an explicit +05:30
// offset avoids the same class of platform-wide UTC-vs-local bug fixed globally
// in Session 205/dateUtils.js, since a naive "no offset" timestamp string would be
// interpreted as UTC server-side, not the nurse's actual wall-clock entry.
function _istISO(dateStr, timeStr) {
  return timeStr ? `${dateStr}T${timeStr}:00+05:30` : null;
}
// A2a (item 45): "now" as IST HH:MM -- saved back with +05:30 (_istISO), so the device's own clock must not leak in
function _nowHHMM() {
  return istHourMinute().hhmm;
}

// ── Add Vega modal (single, rare bedside case) ──────────────────────────────────────
window.openVireVegaModal = function(assessmentId) {
  document.getElementById('vire-vega-assessment-id').value = assessmentId;
  document.getElementById('vire-vega-time').value = _nowHHMM();
  document.getElementById('vire-vega-qty').value = '';
  document.getElementById('vire-vega-bristol').value = '';
  document.getElementById('vire-vega-antyaki').value = 'vit';
  document.getElementById('vire-vega-notes').value = '';
  document.getElementById('vire-vega-counts').checked = true;
  document.getElementById('vire-vega-modal-overlay').style.display = 'flex';
};
window.closeVireVegaModal = function() { document.getElementById('vire-vega-modal-overlay').style.display = 'none'; };
window._closeVireVegaIfBackdrop = function(isTarget) { if (isTarget) closeVireVegaModal(); };

window.saveVireVega = async function() {
  const assessmentId = document.getElementById('vire-vega-assessment-id').value;
  if (!assessmentId) return;
  const time = document.getElementById('vire-vega-time').value;
  if (!time) { alert('Enter the time.'); return; }
  const qty = document.getElementById('vire-vega-qty').value;
  const bristol = document.getElementById('vire-vega-bristol').value;
  const { error } = await supabase.rpc('record_virechana_vega', {
    p_assessment_id: assessmentId,
    p_occurred_at: _istISO(todayLocalStr(), time),
    p_quantity_ml: qty ? Number(qty) : null,
    p_bristol_type: bristol ? Number(bristol) : null,
    p_antyaki_substance: document.getElementById('vire-vega-antyaki').value,
    p_notes: document.getElementById('vire-vega-notes').value.trim() || null,
    p_counts_toward_grading: document.getElementById('vire-vega-counts').checked,
  });
  if (error) { alert(safeErrorMessage(error, 'Could not save the Vega.')); return; }
  closeVireVegaModal();
  await loadPkCarePlan();
};

// ── Bulk Entry modal (Session 259) — transcribing the patient's printed sheet ───────
// Amount S/M/L -> ml is a placeholder default pending Dr. Venkatesh's real-world
// calibration (flagged, not silently permanent) -- editable per row regardless, since
// the patient may have noted something more precise than a household-cup estimate.
const PK_AMOUNT_ML = { S: 100, M: 200, L: 300 };
const PK_BULK_ROW_BATCH = 10;

function _vireBulkRowHTML(n) {
  return `<tr>
    <td style="padding:3px 4px;color:var(--text-muted)">${n}</td>
    <td style="padding:3px 4px"><input type="time" class="v-time" style="width:88px;height:24px;font-size:11px"/></td>
    <td style="padding:3px 4px">
      <select class="v-amount" style="height:24px;font-size:11px" data-onchange="_vireBulkAmountChanged" data-onchange-a0="@this">
        <option value="">—</option>
        <option value="S">Small</option>
        <option value="M">Medium</option>
        <option value="L">Large</option>
      </select>
    </td>
    <td style="padding:3px 4px"><input type="number" min="0" class="v-qty" style="width:60px;height:24px;font-size:11px"/></td>
    <td style="padding:3px 4px">
      <select class="v-consistency" style="height:24px;font-size:11px">
        <option value="">—</option>
        <option value="1">1 Very Hard</option>
        <option value="2">2 Hard</option>
        <option value="3">3 Firm</option>
        <option value="4">4 Semi-solid</option>
        <option value="5">5 Soft</option>
        <option value="6">6 Loose</option>
        <option value="7">7 Watery</option>
      </select>
    </td>
    <td style="padding:3px 4px">
      <select class="v-type" style="height:24px;font-size:11px">
        <option value="vit">Stool</option>
        <option value="pitta">Bile</option>
        <option value="kapha">Mucus</option>
        <option value="vata_clear">Clear</option>
      </select>
    </td>
    <td style="padding:3px 4px"><input type="text" class="v-notes" placeholder="if patient marked Unusual" style="width:150px;height:24px;font-size:11px"/></td>
    <td style="padding:3px 4px;text-align:center"><input type="checkbox" class="v-counts" checked style="width:15px;height:15px;accent-color:var(--green-mid)" title="Counts toward Shuddhi grading -- uncheck for a bout that's clearly just the ingested drug"/></td>
  </tr>`;
}

window._vireBulkAmountChanged = function(selectEl) {
  const ml = PK_AMOUNT_ML[selectEl.value];
  if (ml) selectEl.closest('tr').querySelector('.v-qty').value = ml;
};

window.openVireBulkModal = function(assessmentId) {
  document.getElementById('vire-bulk-assessment-id').value = assessmentId;
  const tbody = document.getElementById('vire-bulk-tbody');
  tbody.innerHTML = Array.from({ length: 12 }, (_, i) => _vireBulkRowHTML(i + 1)).join('');
  document.getElementById('vire-bulk-modal-overlay').style.display = 'flex';
};
window.closeVireBulkModal = function() { document.getElementById('vire-bulk-modal-overlay').style.display = 'none'; };
window._closeVireBulkIfBackdrop = function(isTarget) { if (isTarget) closeVireBulkModal(); };

window.addVireBulkRows = function() {
  const tbody = document.getElementById('vire-bulk-tbody');
  const start = tbody.querySelectorAll('tr').length;
  tbody.insertAdjacentHTML('beforeend', Array.from({ length: PK_BULK_ROW_BATCH }, (_, i) => _vireBulkRowHTML(start + i + 1)).join(''));
};

window.saveVireBulk = async function() {
  const assessmentId = document.getElementById('vire-bulk-assessment-id').value;
  if (!assessmentId) return;
  const today = todayLocalStr();
  const vegas = [];
  document.querySelectorAll('#vire-bulk-tbody tr').forEach(tr => {
    const time = tr.querySelector('.v-time').value;
    if (!time) return; // blank row -- patient didn't fill this one, ignore
    const qty = tr.querySelector('.v-qty').value;
    const bristol = tr.querySelector('.v-consistency').value;
    vegas.push({
      occurred_at: _istISO(today, time),
      quantity_ml: qty ? Number(qty) : null,
      bristol_type: bristol ? Number(bristol) : null,
      antyaki_substance: tr.querySelector('.v-type').value,
      notes: tr.querySelector('.v-notes').value.trim() || null,
      counts_toward_grading: tr.querySelector('.v-counts').checked,
    });
  });
  if (!vegas.length) { alert('No rows filled -- enter at least a time on one row.'); return; }

  const { data, error } = await supabase.rpc('record_virechana_vegas_bulk', { p_assessment_id: assessmentId, p_vegas: vegas });
  if (error) { alert(safeErrorMessage(error, 'Could not save the Vega sheet.')); return; }
  await logAudit('pk_virechana_vegas_bulk_entered', 'pk_virechana_assessment', assessmentId, { count: data }, _ctx);
  closeVireBulkModal();
  await loadPkCarePlan();
};

// ── Scanned form upload (Session 260) ───────────────────────────────────────────────
// Reuses clinical_media/clinical-media exactly like doctor.js's consultation-media
// upload (same table, same private bucket, same tenant-scoped RLS) -- tagged
// media_type='image' so it's also automatically picked up by abdm-fhir's
// HealthDocumentRecord push, not a separate mechanism. Deliberately not asking for a
// consent checkbox here the way doctor.js's photo upload does -- this is the
// patient's own already-consented clinical record of their Virechana course, not a
// new photo of the patient being taken.
const VIRE_SCAN_MAX_BYTES = 5 * 1024 * 1024; // "very low-size" per Dr. Venkatesh -- a soft ceiling, not compression
let _vireScanTargetId = null;

window.triggerVireScanUpload = function(assessmentId) {
  _vireScanTargetId = assessmentId;
  document.getElementById('vire-scan-file-input').click();
};

window.handleVireScanFileSelected = async function(inputEl) {
  const file = inputEl.files?.[0];
  const assessmentId = _vireScanTargetId;
  inputEl.value = ''; // always clear, so selecting the same file twice still fires change
  if (!file || !assessmentId) return;

  if (file.size > VIRE_SCAN_MAX_BYTES) {
    alert(`That file is ${(file.size / 1024 / 1024).toFixed(1)}MB -- please keep the scan under 5MB (a single phone photo of the sheet, not a multi-page PDF scan).`);
    return;
  }

  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
  const path = `${tenantId}/virechana-vega/${assessmentId}/${Date.now()}.${ext}`;

  const { error: upErr } = await supabase.storage.from('clinical-media').upload(path, file, { cacheControl: '3600', upsert: false });
  if (upErr) { alert(safeErrorMessage(upErr, 'Upload failed. Please try again.')); return; }

  const { data: media, error: insErr } = await supabase.from('clinical_media').insert({
    tenant_id: tenantId,
    patient_id: _activeAdm?.patients?.id,
    visit_id: null,
    file_url: path,
    media_type: 'image',
    caption: 'Virechana Vega Assessment -- scanned patient sheet',
    consent_obtained: true,
    captured_by: userId,
  }).select('id').single();
  if (insErr) { alert(safeErrorMessage(insErr, 'Could not save the scan record.')); return; }

  const { error: linkErr } = await supabase.rpc('link_virechana_scanned_form', { p_assessment_id: assessmentId, p_media_id: media.id });
  if (linkErr) { alert(safeErrorMessage(linkErr, 'Uploaded, but could not attach it to this Vega record.')); return; }

  await logAudit('pk_virechana_scanned_form_uploaded', 'pk_virechana_assessment', assessmentId, { media_id: media.id }, _ctx);
  await loadPkCarePlan();
};

window.viewVireScannedForm = async function(assessmentId) {
  const v = _pkVireAssessments.find(x => x.id === assessmentId);
  const path = v?.clinical_media?.file_url;
  if (!path) return;
  const { data, error } = await supabase.storage.from('clinical-media').createSignedUrl(path, 3600);
  if (error || !data?.signedUrl) { alert(safeErrorMessage(error, 'Could not open the scan.')); return; }
  window.open(data.signedUrl, '_blank', 'noopener');
};

// ── Signs modal (Samyak Yoga / Ayoga / Atiyoga) ─────────────────────────────────────
window.openVireSignsModal = function(assessmentId) {
  const v = _pkVireAssessments.find(x => x.id === assessmentId);
  if (!v) return;
  document.getElementById('vire-signs-assessment-id').value = assessmentId;
  const fill = (containerId, vocab, selected) => {
    document.getElementById(containerId).innerHTML = vocab.map(([val, label]) => `
      <label style="display:flex;align-items:center;gap:7px;font-size:12px;margin-bottom:5px;cursor:pointer">
        <input type="checkbox" value="${val}" ${selected?.includes(val) ? 'checked' : ''}
          style="width:16px;height:16px;min-width:16px;flex-shrink:0;accent-color:var(--green-mid);border-radius:3px;padding:0;background:none"/>
        <span>${_esc(label)}</span>
      </label>`).join('');
  };
  fill('vire-samyak-list', PK_SAMYAK_YOGA_SIGNS, v.samyak_yoga_signs);
  fill('vire-ayoga-list', PK_VIRE_AYOGA_SIGNS, v.ayoga_signs);
  fill('vire-atiyoga-list', PK_VIRE_ATIYOGA_SIGNS, v.atiyoga_signs);
  document.getElementById('vire-signs-notes').value = v.notes || '';
  document.getElementById('vire-signs-modal-overlay').style.display = 'flex';
};
window.closeVireSignsModal = function() { document.getElementById('vire-signs-modal-overlay').style.display = 'none'; };
window._closeVireSignsIfBackdrop = function(isTarget) { if (isTarget) closeVireSignsModal(); };

window.saveVireSigns = async function() {
  const assessmentId = document.getElementById('vire-signs-assessment-id').value;
  if (!assessmentId) return;
  const { error } = await supabase.rpc('record_virechana_signs', {
    p_assessment_id: assessmentId,
    p_samyak_yoga: _checkedValues('vire-samyak-list'),
    p_ayoga: _checkedValues('vire-ayoga-list'),
    p_atiyoga: _checkedValues('vire-atiyoga-list'),
    p_notes: document.getElementById('vire-signs-notes').value.trim() || null,
  });
  if (error) { alert(safeErrorMessage(error, 'Could not save Virechana signs.')); return; }
  closeVireSignsModal();
  await loadPkCarePlan();
};

// Doctor-only Shuddhi grade confirmation -- a real, consequential decision (recalendars
// the Samsarjana Krama diet block to 7/5/3 days), same discipline as Snehapana's
// stop-early confirm() gate. The control is only rendered for isDoctorLike, but the
// real gate is server-side via confirm_virechana_shuddhi()'s
// _pk_virechana_shuddhi_confirm_ok().
window.confirmVireShuddhi = async function(assessmentId) {
  const sel = document.getElementById(`vire-confirm-select-${assessmentId}`);
  if (!sel) return;
  const level = sel.value;
  if (!confirm(
    `Confirm Shuddhi level as "${PK_SHUDDHI_LABEL[level]}"?\n\n` +
    (['pravara', 'madhyama', 'avara'].includes(level)
      ? 'The Samsarjana Krama diet block will be resized to match this grade.'
      : 'This is a safety/inadequate-purgation state -- the diet plan length will NOT be auto-changed; please manage the diet clinically.')
  )) return;

  const { error } = await supabase.rpc('confirm_virechana_shuddhi', { p_assessment_id: assessmentId, p_level: level });
  if (error) { alert(safeErrorMessage(error, 'Could not confirm the Shuddhi level.')); return; }
  await logAudit('pk_virechana_shuddhi_confirmed', 'pk_virechana_assessment', assessmentId, { level }, _ctx);
  await loadPkCarePlan();
};

// nursing.js's first-ever realtime channel (confirmed by full-file review, Session 209
// research) — a plan-generated session's status changes on therapist.html, and this
// oversight tab should reflect that without a manual refresh. Deliberately page-level
// (not re-subscribed per patient switch) — the callback just re-renders if the nurse
// happens to be looking at the PK tab right now, same "any event -> reload if relevant"
// convention reception.js's queues already use. Session 255: also watches
// pk_snehapana_doses, since a therapist's dose-administration on therapist.html should
// update this page's "Given" figure live too. Session 258: also watches
// pk_virechana_assessment for the same reason (Vega logging/signs/confirm all update it).
supabase.channel('nursing-pk-sessions')
  .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'pk_therapy_sessions' }, () => {
    if (_activeTab === 'pk' && _activeAdm) loadPkCarePlan();
  })
  .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'pk_snehapana_doses' }, () => {
    if (_activeTab === 'pk' && _activeAdm) loadPkCarePlan();
  })
  .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'pk_virechana_assessment' }, () => {
    if (_activeTab === 'pk' && _activeAdm) loadPkCarePlan();
  })
  .subscribe();
