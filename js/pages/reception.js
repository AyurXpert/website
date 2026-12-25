import { requireAuth, getCurrentProfile, getCurrentTenantId, getCurrentTenant } from '../core/auth.js';
import { shiftTimes } from '../config/ncism.js';
import { initNavbar } from '../components/navbar.js';
import { isOpdAttendance } from '../utils/visitCategory.js';   // Session 409g (U8)
import { supabase } from '../core/db/supabaseClient.js';
import { createPatient } from '../modules/patient/patientService.js';
import { logAudit } from '../core/auditLogger.js';
import { escapeHtml as _esc, safeHttpUrl } from '../utils/validators.js';
import { canRecordClinical, allergyVerifyNote } from '../utils/clinicalWriters.js';   // Session 385a (§497, owner Q4); 406 (§841)
import { safeErrorMessage } from '../utils/errors.js';
import { pendingBalanceLabel } from '../utils/billReadScope.js';   // Session 401 (§782): what the pending total covers
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { getEffectivePrice } from '../modules/billing/effectivePrice.js';
import { computeLabBillingLines, labItemsToSelection, labCollectGate, loadLabPriceBook } from '../modules/billing/labBilling.js';
import { getOpdBillingRegime, previewOpdBill, createOpdBill, createInvestigationBill, DOCUMENT_TYPE_LABEL } from '../modules/billing/opdGstBilling.js';
// Session 392 T1b (D19): the 386d-1 procedure list is replaced by the one "🩹 Procedures to pay" desk (the treatment accounts)
import { loadTreatmentDesk, watchTreatmentCount } from '../modules/billing/treatmentAccounts.js';
import { loadOpdImagingBills } from '../modules/billing/opdImagingBilling.js';   // Session 387-J1 (§4)
import { canCollectOpd, canReprintDocs, canPrintOwnDocs, isCollectableOpdBill, opdCollectControlsHtml, collectOpdBill, openReceipt, openBill, billReprintHtml } from '../modules/billing/opdPayments.js';
import { mountVisitsBillsSearch } from '../modules/billing/visitsBillsSearch.js';
import { billCategory } from '../modules/billing/billCategory.js';
import { renderPromoBanner } from '../components/promoBanner.js';
import { renderD3Menu, setD3Active, setD3Count, d3MenuToggle } from '../components/d3Menu.js';   // D3 (spec §2.2)
import { getOpdWorkflow, screeningOpdId } from '../modules/opd/screeningOpd.js';
import { localDateStr, todayLocalStr, todayISTStr, istDayStartUTC, istHourMinute } from '../utils/dateUtils.js';
import { uhidOf } from '../utils/uhid.js';
import { canCorrectPatient, openCorrectPatientDetails } from '../modules/patient/correctPatientDetails.js';
import { notify, dismissNotify } from '../components/notify.js';
import { printDocument } from '../utils/printDocument.js';
import { loadPendingFollowups } from '../modules/patient/pendingFollowups.js';   // Session 358
import { noAutofill } from '../utils/noAutofill.js';                               // Session 358 (§285)
import { canMarkLabUrgent, canSeeLabOutstanding } from '../utils/staffPowers.js';   // Session 359 (§293 / §295)
import { buildLabReasonPanel } from '../modules/billing/labPayments.js';           // Session 359 (§295)
import { openWalkinPanel, canBookWalkin, walkinBadgeText } from '../modules/lab/walkinPanel.js';   // Session 363 (§259)
import { stageChip, awaitingRows, buildCounterPanel, canWaiveDeposit, SCHEMES } from '../modules/ipd/admissionCounter.js';
// Session 371B (plan session 370): the new layout, the NCISM strip / date range, the form checks, gender M / F / O
import { genderCode, genderLabel } from '../utils/gender.js';
import { abdmOn, soonBox, closeAbdmPanel } from '../modules/abdm/comingSoon.js';   // Session 379a
import { abhaText, loadLinkProblems, renderLinkProblems } from '../modules/abdm/linkStatus.js';   // Session 375 (§410 / §411)
import { renderPatientSittings } from '../modules/scheduler/patientSittings.js';   // Session 391 T1a-2
import { wireAadhaarBox, aadhaarDigits, aadhaarLengthError, maskAadhaar } from '../utils/aadhaar.js';
import { NO_MOBILE_REASONS, NO_MOBILE_EMERGENCY, normaliseMobile, searchKind, validateRegistration, showFieldErrors, clearFieldError, addressParts } from '../modules/reception/patientForm.js';
import { mountNcismStrip } from '../modules/reception/ncismStrip.js';
import { openNcismRange } from '../modules/reception/ncismRange.js';
import { triageLabel } from '../modules/screening/findings.js';   // Session 374B (B4)
import { TAB_LABEL, effectiveTabs, splitTabs, normalisePane, loadPrefs, saveOwnPrefs, openArrangeDialog } from '../modules/reception/layoutPrefs.js';
import { teleconsultOn } from '../utils/teleSwitch.js';   // Session 386e (owner Q7)
import {
  requestABHAOtp, enrollABHA,
  checkAndGenerateMobileOTP, verifyCommMobileOtp, finalizeAbhaEnrollment,
  getAbhaSuggestions, setAbhaAddress, downloadAbhaCard, downloadPhrCard,
  requestABHALoginOtp, verifyABHALogin,
  requestAadhaarLoginOtp, verifyAadhaarLogin,
  sendMobileLoginOtp, verifyMobileLoginOtp,
  requestUpdateMobileOtp, verifyUpdateMobileOtp,
  searchAbhaAddress, initAbhaAddressLogin, verifyAbhaAddressOtp,
  sbxLoginOtp, sbxLoginVerify, sbxDeleteAbhaOtp, sbxDeleteAbhaConfirm,
  deactivateAbhaOtp, deactivateAbhaConfirm,
  reactivateAbhaOtp, reactivateAbhaVerify,
  reKycAbhaOtp, reKycAbhaVerify,
  getAbhaProfileFull, loginVerifyUser, getAbhaQrCode,
} from '../modules/abdm/abdmService.js';
window._sbxLoginOtp = sbxLoginOtp; window._sbxLoginVerify = sbxLoginVerify;
window._sbxDeleteAbhaOtp = sbxDeleteAbhaOtp; window._sbxDeleteAbhaConfirm = sbxDeleteAbhaConfirm;
window._deactivateAbhaOtp = deactivateAbhaOtp; window._deactivateAbhaConfirm = deactivateAbhaConfirm;
window._reactivateAbhaOtp = reactivateAbhaOtp; window._reactivateAbhaVerify = reactivateAbhaVerify;
window._reKycAbhaOtp = reKycAbhaOtp; window._reKycAbhaVerify = reKycAbhaVerify;
window._getAbhaProfileFull = getAbhaProfileFull;
window._loginVerifyUser = loginVerifyUser;
window._getAbhaQrCode = getAbhaQrCode;

await requireAuth(['receptionist', 'nurse', 'super_admin', 'dept_admin', 'doctor', 'cashier']);   // Session 363 (B3): cashier = Lab Bills only
initNavbar();
wireDelegatedEvents();

const profile  = getCurrentProfile();
const tenantId = getCurrentTenantId();
noAutofill(document.getElementById('reg-form-body'), 'axr');   // Session 358 (§285): registration + family-member form, no autofill
// Session 357 (owner addition 6 / §276): the counter's own alerts in a bell list -- since Session 386b-2b (§554) mounted by the shared navbar
const tenant   = getCurrentTenant();
const _ctx     = { tenantId, userId: profile.id, userName: profile.full_name };

// ── Nurse Reception-coverage gate (Session 205) ────────────────────────────────
// Dr. Venkatesh's explicit design, confirmed live in conversation: a plain hospital/
// teaching_hospital/college tenant has a dedicated receptionist for Registration/Billing
// during general duty hours — a nurse using this page is a rare exception, not the norm, so
// it's OFF by default and only turned on by a real admin grant (see below). A clinic/
// pk_center/dispensary tenant never has dedicated front-desk staff to begin with, so Reception
// stays always-on for nurse there exactly as before this session — this whole block is skipped.
//
// Two independent ways a nurse becomes eligible, checked live on every load (nothing cached):
//   1. A same-day admin grant (reception_coverage_grants, via grant_reception_coverage_duty() —
//      super_admin / Medical Director / Principal / Medical Superintendent / the resolved
//      Nursing Head picks ONE specific nurse for a rare daytime exception).
//   2. Genuine night duty, right now — no receptionist is ever on site at night, so this is a
//      structural, routine gap needing no per-instance approval: does she have a real
//      duty_roster night-shift row for tonight, AND is the clock actually within the tenant's
//      configured night-shift window (js/config/ncism.js's shiftTimes())?
//
// Real bug avoided here, found while building this: `new Date().toISOString().slice(0,10)`
// (the "today" idiom used dozens of times elsewhere in this codebase) silently gave
// YESTERDAY's calendar date for any local time between midnight and the UTC offset (e.g.
// 00:00–05:30 for India Standard Time) — exactly the night-duty window this feature is FOR.
// js/utils/dateUtils.js's localDateStr()/todayLocalStr() (YYYY-MM-DD, computed from local
// time, not UTC) are used throughout this block instead — since fixed platform-wide, see
// that module's header comment.
const HOSP_STAFFED_RECEPTION_TYPES = ['hospital', 'teaching_hospital', 'college'];

function _nightWindowInfo(rangeStr, now = new Date()) {
  const [startStr, endStr] = (rangeStr || '').split('–'); // en-dash — matches SHIFT_PATTERNS' own format
  if (!startStr || !endStr) return { withinWindow: false, shiftDate: null };
  const toMinutes = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const { h: _ih, m: _im } = istHourMinute(now);   // A2a (item 45): the IST wall clock, not the device's
  const nowMin = _ih * 60 + _im;
  const startMin = toMinutes(startStr), endMin = toMinutes(endStr);
  if (nowMin >= startMin) return { withinWindow: true, shiftDate: localDateStr(now) };
  if (nowMin < endMin) {
    const y = new Date(now); y.setDate(y.getDate() - 1);
    return { withinWindow: true, shiftDate: localDateStr(y) };
  }
  return { withinWindow: false, shiftDate: null };
}

async function _nurseReceptionEligible() {
  if (profile.role !== 'nurse') return true; // every other allowed role is unaffected
  if (!HOSP_STAFFED_RECEPTION_TYPES.includes(tenant?.type)) return true; // clinic/pk_center/dispensary — always on

  const today = todayLocalStr();
  const { data: grant } = await supabase.from('reception_coverage_grants')
    .select('id').eq('tenant_id', tenantId).eq('nurse_id', profile.id)
    .eq('grant_date', today).is('ended_at', null).maybeSingle();
  if (grant) return true;

  const { data: shiftSettings } = await supabase.from('nursing_roster_settings')
    .select('shift_pattern').eq('tenant_id', tenantId).maybeSingle();
  const nightRange = shiftTimes(shiftSettings?.shift_pattern || 'six_six_twelve').night;
  const { withinWindow, shiftDate } = _nightWindowInfo(nightRange);
  if (!withinWindow) return false;

  const { data: nightRow } = await supabase.from('duty_roster')
    .select('id').eq('tenant_id', tenantId).eq('profile_id', profile.id)
    .eq('shift_date', shiftDate).eq('shift_type', 'night').limit(1).maybeSingle();
  return !!nightRow;
}

if (!(await _nurseReceptionEligible())) {
  document.body.innerHTML = `
    <div style="max-width:520px;margin:80px auto;padding:32px;text-align:center;font-family:'DM Sans',sans-serif">
      <div style="font-size:44px;margin-bottom:14px">🔒</div>
      <div style="font-family:'Cormorant Garamond',serif;font-size:22px;font-weight:600;color:#1a4a2e;margin-bottom:10px">Reception access not active</div>
      <div style="font-size:14px;color:#6b7280;line-height:1.7;margin-bottom:24px">
        Reception/Registration/Billing is normally handled by front-desk staff during general duty hours here.
        You can use this page only if you're currently posted on night duty, or your Medical Superintendent /
        Principal / Nursing Superintendent has assigned you Reception coverage duty for today.
      </div>
      <a href="nursing.html" style="display:inline-block;height:44px;line-height:44px;padding:0 20px;background:#1a4a2e;color:#fff;border-radius:8px;text-decoration:none;font-size:14px;font-weight:500">← Back to Nursing</a>
    </div>`;
  throw new Error('Reception coverage duty not active for this nurse right now.');
}

// ── Duty selector gate (Session 111) ───────────────
// Only shared-pool clerk designations (Registration Clerk / Billing Clerk, per NCISM
// Sch XX/15 -- one combined designation covering Registration/Admission/Discharge/
// Insurance/Billing) need to pick an active duty. A plain Receptionist designation (or
// no designation at all -- the common case for any staff never assigned one via the HR
// panel/position-invite flow) skips this entirely and lands straight in reception.html
// exactly as before, so this never disrupts the default front-desk login.
const DUTY_GATED_DESIGNATIONS = ['registration_clerk', 'billing_clerk'];
const DUTY_LABELS = {
  registration: 'Registration Counter', admission: 'Admission Counter',
  discharge: 'Discharge Counter', insurance: 'Insurance Counter',
  billing: 'Billing Counter',
};
const _dutyGated = profile.role === 'receptionist' && DUTY_GATED_DESIGNATIONS.includes(profile.designation);

if (_dutyGated) {
  if (!sessionStorage.getItem('ax_duty_session_id')) {
    // Navigation interrupts the rest of this module harmlessly (everything below is
    // read-only Supabase fetches/DOM setup, safe to let run until the browser actually
    // unloads) -- no need to throw to halt execution, which would just add console noise.
    window.location.replace('duty-select.html?return=reception.html');
  } else {
    const bar = document.getElementById('active-duty-bar');
    // Session 113: ax_duty_active is now a JSON-encoded array (a clerk can cover more than
    // one counter) -- fall back to treating it as a single legacy string if JSON.parse fails,
    // so a session started just before this change doesn't show a blank label.
    let dutyKeys;
    try { dutyKeys = JSON.parse(sessionStorage.getItem('ax_duty_active')); if (!Array.isArray(dutyKeys)) throw 0; }
    catch { dutyKeys = [sessionStorage.getItem('ax_duty_active')]; }
    document.getElementById('active-duty-label').textContent =
      dutyKeys.map(k => DUTY_LABELS[k] || k).join(' + ') || '—';
    bar.style.display = 'flex';
  }
}

window.switchDuty = async function() {
  if (!confirm('Switch your active duty? This ends your current duty session.')) return;
  const sessionId = sessionStorage.getItem('ax_duty_session_id');
  if (sessionId) {
    await supabase.from('staff_duty_sessions').update({ ended_at: new Date().toISOString() }).eq('id', sessionId);
  }
  sessionStorage.removeItem('ax_duty_session_id');
  sessionStorage.removeItem('ax_duty_active');
  window.location.replace('duty-select.html?return=reception.html');
};

// ── Date label ────────────────────────────────────
document.getElementById('queue-date').textContent = new Date().toLocaleDateString('en-IN', {
  weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata'
});

// ── Prevent default submit on the ABHA enroll/verify forms (no server-side form action) ─
document.querySelectorAll('form').forEach(f => f.addEventListener('submit', e => e.preventDefault()));

// ── Fee state ─────────────────────────────────────
// GST Stage 2 (Session 323): an organisation that is GST-live on the OPD / investigation
// paths bills through create_opd_bill() / create_investigation_bill() -- the server prices
// every line from the fee master and adds tax. Every other organisation (all of them today)
// keeps the legacy code below, unchanged.
const _opdRegime = await getOpdBillingRegime(supabase);
const _opdGst = _opdRegime.consultation === 'gst_v1';
const _labGst = _opdRegime.investigation === 'gst_v1';
let _feeByType = {};      // the fee rows behind the three fee fields (their ids go to the server)
let _labPriced = {};      // lab order id -> computeLabBillingLines() result (the fee ids Collect sends to the server)
let _labOnBill = {};      // legacy: lab order id -> true when its charge already sits on the visit bill
let _surchargeDefault = 0;
let _patient = null;
// Session 399b-P (T1, SAFETY): the allergy panel's patient -- declared here (not beside its functions) because _clearTag() clears it and may
// run before the bottom of this module is reached (bug class 6)
let _receptionPatientId = null;
let _receptionAllergies = [];
let _allergyLoadSeq = 0;     // only the newest patient's allergy answer may draw (the A→B race)
let _billPending = null;      // Session 399b-P (T11 interim): { finish, visitId, token, name } -- the visit is saved, its bill is not
let _currentVisitId = null;  // last visit created in this session (for ABDM link token)
let _activePackage = null;
let _screeningOpdId = null;
let _prevOpdId      = null;  // last specialty OPD of returning patient
let _prevDoctorId   = null;  // last doctor of returning patient
let _prevOpdAddress = null;  // ABHA Address that specialty was actually last consulted under
let _prevOpdName    = null;  // display text for the Follow-up hint — _applyOpdRule()
let _prevDoctorName = null;  // regenerates this itself so it stays correct after toggling
                              // Visit Category back and forth (real bug found live, Session
                              // 170: switching OPD→Follow-up correctly re-locked the OPD
                              // field, but the hint text was left stuck on the "New
                              // complaint — re-triaged at Screening OPD" message from the
                              // moment before, since _applyOpdRule() only toggled visibility
                              // and trusted _selectPatient() to have already set the text —
                              // which it had, but only on first selection, not on later
                              // manual category toggles).
let _kaumarOpdId    = null;
const _doctorMap = {};
const _opdMap    = {}; // opd_id → name, for the combined cross-OPD queue's per-OPD token label
let _opdListFull    = []; // {id,name,ncism_code}[] — Session 181: backs the Scan & Share department dropdown
// Session 181 correction 5: which department a Reg. Queue entry's QR was scanned
// for (set in openRegQueueEntry, read by _applyOpdRule to lock OPD there instead
// of the usual Screening-OPD default, cleared everywhere _activeScanSessionId is).
let _scanDeptOpdId   = null;
let _scanDeptOpdName = null;

// ── Verhoeff checksum validation for Aadhaar ─────
function _verhoeff(num) {
  const d=[[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
  const p=[[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
  const n=String(num).split('').reverse().map(Number);
  let c=0;
  for(let i=0;i<n.length;i++) c=d[c][p[i%8][n[i]]];
  return c===0;
}

// ── Jaro similarity for name matching ────────────
function _jaro(s1, s2) {
  if(s1===s2) return 1;
  const l1=s1.length, l2=s2.length;
  if(!l1||!l2) return 0;
  const m=Math.floor(Math.max(l1,l2)/2)-1;
  const f=new Array(l1).fill(false), g=new Array(l2).fill(false);
  let matches=0;
  for(let i=0;i<l1;i++){
    const lo=Math.max(0,i-m), hi=Math.min(l2-1,i+m);
    for(let j=lo;j<=hi;j++) if(!g[j]&&s1[i]===s2[j]){f[i]=g[j]=true;matches++;break;}
  }
  if(!matches) return 0;
  let t=0,k=0;
  for(let i=0;i<l1;i++){if(!f[i])continue;while(!g[k])k++;if(s1[i]!==s2[k++])t++;}
  return(matches/l1+matches/l2+(matches-t/2)/matches)/3;
}

// ── Demographic helpers ────────────────────────────
function _normGender(g) {
  if (!g) return null;
  const map = { M:'male', F:'female', O:'other', m:'male', f:'female', o:'other',
                male:'male', female:'female', other:'other' };
  return map[String(g)] ?? map[String(g).toLowerCase()] ?? null;
}
function _parseDobStr(val) {
  if (!val) return null;
  const s = String(val).trim();
  if (/^\d{4}$/.test(s)) return new Date(parseInt(s), 0, 1);
  const p = s.split('-');
  if (p.length !== 3) return null;
  return p[0].length === 4 ? new Date(s) : new Date(`${p[2]}-${p[1]}-${p[0]}`);
}
function _ageYears(d) {
  if (!d || isNaN(d)) return null;
  const t = new Date(); let a = t.getFullYear() - d.getFullYear();
  if (t.getMonth() < d.getMonth() || (t.getMonth() === d.getMonth() && t.getDate() < d.getDate())) a--;
  return a;
}

// ── Demographic match check for returning patients (ABDM M1 mandatory) ─
function _checkDemographicMatch(abhaProf) {
  _demogMatchResult = null;
  const warn = document.getElementById('demog-warn');
  if (!_patient?.id) { warn.className = 'demog-warn'; return; }

  // Mobile (exact last-10-digit match)
  const abhaPhone = String(abhaProf?.mobile ?? abhaProf?.mobileNumber ?? '').replace(/\D/g,'').slice(-10);
  const patPhone  = String(_patient.phone ?? '').replace(/\D/g,'').slice(-10);
  const mSt = (!abhaPhone || !patPhone) ? 'unknown' : (abhaPhone === patPhone ? 'pass' : 'fail');

  // Name (Jaro ≥ 0.80 = pass, 0.65–0.79 = warn, <0.65 = fail)
  const abhaName = [abhaProf?.firstName, abhaProf?.middleName, abhaProf?.lastName]
    .filter(Boolean).join(' ').trim().toLowerCase();
  const patName = (_patient.name || '').trim().toLowerCase();
  const jr = (abhaName && patName) ? _jaro(abhaName, patName) : -1;
  const nSt = jr < 0 ? 'unknown' : jr >= 0.80 ? 'pass' : jr >= 0.65 ? 'warn' : 'fail';

  // Gender (exact after normalise)
  const abhaG = _normGender(abhaProf?.gender);
  const patG  = _normGender(_patient.gender);
  const gSt = (!abhaG || !patG) ? 'unknown' : (abhaG === patG ? 'pass' : 'fail');

  // Age (±2 years)
  const _abhadobCombined = (abhaProf?.dayOfBirth && abhaProf?.monthOfBirth && abhaProf?.yearOfBirth)
    ? `${abhaProf.dayOfBirth}-${abhaProf.monthOfBirth}-${abhaProf.yearOfBirth}` : null;
  const abhaAge = _ageYears(_parseDobStr(_abhadobCombined ?? abhaProf?.dob ?? abhaProf?.dateOfBirth ?? abhaProf?.yearOfBirth));
  const patAge  = _ageYears(_parseDobStr(_patient.date_of_birth)) ?? (_patient.age != null ? Number(_patient.age) : null);
  const aSt = (abhaAge === null || patAge === null) ? 'unknown'
    : (Math.abs(abhaAge - patAge) <= 2 ? 'pass' : 'fail');

  const hasFail = [mSt, nSt, gSt, aSt].includes('fail');
  _demogMatchResult = { pass: !hasFail, mobileMismatch: mSt === 'fail' };

  const ico = s => ({ pass:'✅', warn:'⚠️', fail:'❌', unknown:'➖' }[s] ?? '➖');
  const rows = [
    ['Mobile', mSt,  abhaPhone ? `ABHA: ${abhaPhone} · Patient: ${patPhone || '?'}` : 'ABHA mobile not returned'],
    ['Name',   nSt,  abhaName  ? `${abhaName} (${jr >= 0 ? Math.round(jr*100) + '%' : '?'} match)` : '—'],
    ['Gender', gSt,  abhaG     ? `ABHA: ${abhaG} · Patient: ${patG || '?'}` : '—'],
    ['Age',    aSt,  abhaAge !== null ? `ABHA: ${abhaAge} yrs · Patient: ${patAge ?? '?'} yrs` : '—'],
  ].map(([f, s, d]) => `<span class="dm-row">${ico(s)} <b>${f}:</b> ${d}</span>`).join('');

  warn.innerHTML = hasFail
    ? `<strong>⚠ Demographic Mismatch</strong> — Verify patient identity before linking ABHA.<div class="dm-rows">${rows}</div>`
    : `<strong>✅ Demographics Verified</strong><div class="dm-rows">${rows}</div>`;
  warn.className = `demog-warn show${hasFail ? '' : ' pass'}`;
}

// ── Link ABHA to existing patient with demographic gate ────────
async function _linkAbha(prof, fmt, visitId = null, skipGate = false) {
  // Capture the profile's own preferred ABHA address (if ABDM returned one) even
  // when there's no patient row yet to write it to — createPatient() reads this
  // pending value on final submit. Done before the early-return below so it's
  // captured regardless of whether _patient exists yet.
  const _profAddr = prof?.preferredAbhaAddress ?? prof?.phrAddress?.[0] ?? prof?.abhaAddress ?? null;
  if (_profAddr) _setPendingAbhaAddress(_profAddr);
  if (!_patient?.id) return;
  if (!skipGate && _demogMatchResult && !_demogMatchResult.pass) {
    const msg = _demogMatchResult.mobileMismatch
      ? `Mobile number mismatch: the ABHA's registered mobile does not match this patient's record.\n\nOnly link if you have verified identity with a government photo ID.\n\nLink ABHA ${fmt} to ${_patient.name}?`
      : `Demographic mismatch detected for ABHA ${fmt}.\n\nSome fields (name, gender, or age) do not fully match.\n\nVerify patient identity and confirm to proceed.\n\nLink ABHA ${fmt} to ${_patient.name}?`;
    if (!confirm(msg)) return;
  }
  const _abhaUpd = { abha_number: fmt };
  if (_profAddr && !_patient.abha_address) _abhaUpd.abha_address = _profAddr;
  // Session 371B (D1a 5): an ABHA already on another record used to fail silently -- the server's answer is checked now
  const { data: linked, error: linkErr } = await supabase.from('patients').update(_abhaUpd).eq('id', _patient.id).select('id');
  if (linkErr || !linked?.length) { _alert('error', await _abhaWriteRefusal(linkErr, fmt)); return; }
  // Backfill missing demographics from ABHA profile (gender stored as M / F / O -- session 370 B3)
  const upd = {};
  const abhaG = genderCode(prof?.gender);
  if (abhaG && !_patient.gender) upd.gender = abhaG;
  const rawDob = prof?.dob ?? prof?.dateOfBirth;
  if (rawDob && !_patient.date_of_birth) {
    const p = String(rawDob).split('-');
    upd.date_of_birth = p[0].length === 4 ? rawDob : `${p[2]}-${p[1]}-${p[0]}`;
  }
  if (Object.keys(upd).length > 0) {
    const { data: filled, error: fillErr } = await supabase.from('patients').update(upd).eq('id', _patient.id).select('id');
    if (fillErr || !filled?.length) _alert('warning', safeErrorMessage(fillErr, 'The ABHA is linked, but the gender / date of birth from ABHA were not saved on this record.'));
  }
  // Session 374B (plan E4): no VISIT record (or link token) for a visit still at the Screening OPD
  if (visitId) _visitOpdId(visitId).then(opd => { if (!_isScreeningVisitOpd(opd)) return _abdmLinkTokenAfterVerify(_patient.id, { abhaNumber: fmt }, visitId); }).catch(() => {});
}

// Session 374B (B6): is this OPD the organisation's Screening OPD (Screening ON)? An unknown OPD (a failed read) counts as NOT Screening,
// so the old behaviour (a VISIT record) is kept rather than silently dropping a patient's record.
function _isScreeningVisitOpd(opdId) { return !!(_screeningOn && _screeningOpdId && opdId && opdId === _screeningOpdId); }
async function _visitOpdId(visitId) {
  const { data } = await supabase.from('visits').select('opd_id').eq('id', visitId).eq('tenant_id', tenantId).maybeSingle();
  return data?.opd_id || null;
}

// Session 371B (D1a 5, plan E4): one ABHA per patient per organisation (unique index). When the write is refused because another record
// already holds this ABHA, say WHICH record ("open that record") instead of failing silently. Never merges anything.
async function _abhaWriteRefusal(error, fmt) {
  if (error?.code === '23505' || /abha/i.test(error?.message || '')) {
    const d = String(fmt || '').replace(/\D/g, '');
    const hy = d.length === 14 ? d.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4') : d;
    const { data } = await supabase.from('patients').select('id, uhid, name').eq('tenant_id', tenantId)
      .or(`abha_number.eq.${d},abha_number.eq.${hy}`).limit(2);
    const other = (data || []).find(p => p.id !== _patient?.id);
    if (other) return `This ABHA is already linked to UHID ${uhidOf(other)} (${other.name}) — open that record: search its UHID in ① Find patient.`;
  }
  return safeErrorMessage(error, 'The ABHA was not linked to this patient.');
}

// ── Last tToken (for ABHA card download) + txnId (for suggestions / address) ─────────
let _lastTToken      = null;
// 4 Sep 2026 — Verify-by-ABHA-Address is the one verify flow that authenticates via
// PHR login (not the account/profile login every other flow uses) and so returns a
// distinct `accessToken`, not a `tToken` — ABDM's card-download endpoint for it is
// also different (downloadPhrCard, not downloadAbhaCard). Kept as its own variable
// rather than overloading _lastTToken so the two auth types can never be confused.
let _lastAccessToken = null;
let _lastEnrollTxnId = null;
let _updMobTxnId     = null;
let _demogMatchResult = null; // { pass, mobileMismatch } — set by _checkDemographicMatch
// 27 Aug 2026 — { prof, fmt, existingTToken } | null. Set only when the Update Mobile
// panel was auto-opened from the existing-ABHA enrollment mismatch flow (see
// btn-verify-otp's isExisting branch); tells btn-upd-mob-verify's success handler to
// show the profile card THEN, with the now-verified mobile patched in, instead of the
// old behaviour of showing it immediately with stale data. Left null for the
// standalone "Update Mobile" panel usage (opened via btn-update-mobile-open on an
// already-displayed profile) — that path's behaviour is intentionally unchanged.
let _pendingExistingAbha = null;

// ABHA Address discovered/set for the patient currently being registered — held here
// because for a brand-new (not-yet-saved) patient there's no patients.id to write to
// yet. createPatient() is fed this on final submit; _linkAbha() also refreshes it for
// an existing profile's own preferredAbhaAddress. Real bug found live (Session 170):
// abha_address was never captured anywhere on the new-patient path at all — only
// abha_number ever made it into the patients table.
// Persisted to sessionStorage, not just an in-memory variable — real data-loss
// bug found live (Session 170): TWO ABHA Addresses were successfully created on
// ABDM's own side (confirmed via abdm_audit_logs) but were lost locally because
// the receptionist's internet dropped between creating the address and either
// selecting the patient or completing registration, wiping the in-memory value
// on reload/reconnect. A plain page reload should not be able to discard an
// address ABDM has already committed to.
const _AX_PENDING_ABHA_KEY = 'ax_pending_abha_address';
let _pendingAbhaAddress = sessionStorage.getItem(_AX_PENDING_ABHA_KEY) || null;
function _setPendingAbhaAddress(val) {
  _pendingAbhaAddress = val || null;
  if (_pendingAbhaAddress) sessionStorage.setItem(_AX_PENDING_ABHA_KEY, _pendingAbhaAddress);
  else sessionStorage.removeItem(_AX_PENDING_ABHA_KEY);
}

// ── Consent Modal ─────────────────────────────────
let _consentPendingOtp = false; // resolved once consent agreed

// Session 171 correction 4 originally gated consent on EVERY OTP-based ABHA
// access (enroll + Verify-by-ABHA-Number + Verify-by-ABHA-Address). Session 181
// correction (Vipul Singh, live ABDM demo) narrowed this: consent is only
// required where real Aadhaar digits are shared with UIDAI — the +Enroll flow
// and Verify-by-Aadhaar. Verify-by-ABHA-Number/Address no longer call this at
// all. The mode='verify' branch below is consequently unused for now (no live
// caller passes it) — left in place rather than deleted in case a future flow
// needs "verify without Aadhaar" consent copy again; both wordings stay
// pre-written in the HTML (two labelled item-1/cc7-label/sub-text blocks each),
// toggled by mode, no dynamic HTML injection.
function _showConsentModal(mode = 'enroll') {
  return new Promise((resolve, reject) => {
    const overlay  = document.getElementById('consent-overlay');
    const agree    = document.getElementById('btn-consent-agree');
    const cancel   = document.getElementById('btn-consent-cancel');
    const cc7Box   = document.getElementById('cc7');
    const cc7Name  = document.getElementById('cc7-provider-name');
    const cc7Label = document.getElementById('cc7-patient');

    const isVerify = mode === 'verify';
    document.getElementById('consent-sub-enroll').style.display   = isVerify ? 'none' : '';
    document.getElementById('consent-sub-verify').style.display   = isVerify ? '' : 'none';
    document.getElementById('cc1-wrap-enroll').style.display      = isVerify ? 'none' : '';
    document.getElementById('cc1-wrap-verify').style.display      = isVerify ? '' : 'none';
    document.getElementById('cc2-wrap').style.display             = isVerify ? 'none' : '';
    document.getElementById('consent-aadhaar-note').style.display = isVerify ? 'none' : '';
    document.getElementById('cc7-label-enroll').style.display     = isVerify ? 'none' : '';
    document.getElementById('cc7-label-verify').style.display     = isVerify ? '' : 'none';

    // Fill dynamic names
    const patName   = document.getElementById('name').value.trim();
    const staffName = profile.full_name || 'the healthcare worker';
    document.getElementById('cc6-staff').textContent = staffName;

    // Aadhaar Number Provider's name — pre-filled from the patient name already
    // entered on the form (the common case), but left editable: the person
    // physically providing the Aadhaar number/OTP (e.g. a parent/guardian for a
    // minor patient) is not always the patient themself. Per ABDM demo feedback
    // (Vipul Singh, Session 170), this name must be explicitly entered/confirmed
    // before the beneficiary consent checkbox can be ticked.
    cc7Name.value = patName;
    cc7Label.textContent = patName || 'the patient';

    // Reset required checkboxes
    document.getElementById('cc6').checked = false;
    cc7Box.checked  = false;
    cc7Box.disabled = !cc7Name.value.trim();
    agree.disabled  = true;
    overlay.style.display = 'flex';

    function updateAgree() {
      agree.disabled = !(document.getElementById('cc6').checked && cc7Box.checked);
    }
    function updateProviderName() {
      const v = cc7Name.value.trim();
      cc7Label.textContent = v || 'the patient';
      cc7Box.disabled = !v;
      if (!v) cc7Box.checked = false; // name cleared — revoke the box, don't leave it silently checked
      updateAgree();
    }
    document.getElementById('cc6').addEventListener('change', updateAgree);
    cc7Box.addEventListener('change', updateAgree);
    document.getElementById('cc6-wrap').addEventListener('click', updateAgree);
    document.getElementById('cc7-check-row').addEventListener('click', updateAgree);
    cc7Name.addEventListener('input', updateProviderName);

    agree.onclick = () => {
      overlay.style.display = 'none';
      resolve(true);
    };
    cancel.onclick = () => {
      overlay.style.display = 'none';
      reject(new Error('Consent declined'));
    };
  });
}


// ── Wait time formatter ───────────────────────────
function _waitTime(createdAt) {
  const mins = Math.floor((Date.now() - new Date(createdAt)) / 60000);
  if (mins < 1) return 'Just arrived';
  if (mins < 60) return `${mins} min wait`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m wait`;
}

// ── Load OPDs ─────────────────────────────────────
// Session 347 (TODO §198): whether this organisation routes new patients through a Screening OPD comes from the server
// (get_opd_workflow: not set = ON for a teaching hospital / college, OFF otherwise), and the Screening OPD is the explicitly
// marked one (opds.is_screening) -- no code / name guessing. OFF -> reception chooses the OPD / department and the doctor.
let _screeningOn = true;
// Session 358 (TODO §290): the organisation's marked Emergency OPD (opds.is_emergency, set by its Super Admin in OPD Management) --
// an Emergency visit goes there with no doctor (the RMO / CMO / EMO on duty take it), never through Screening. The SERVER routes it
// (trg_visits_e358_emergency_route); this is the display copy. Not marked = today's route.
let _emergencyOpdId = null, _emergencyOpdName = '';
async function loadOPDs() {
  const wf = await getOpdWorkflow(supabase);
  _screeningOn = !!wf.screening_opd;
  _emergencyOpdId = wf.emergency_opd_active ? (wf.emergency_opd_id || null) : null;
  _emergencyOpdName = wf.emergency_opd_name || 'the Emergency OPD';
  const { data } = await supabase
    .from('opds')
    .select('id, name, ncism_code')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .order('name');

  const sel = document.getElementById('opd');
  _screeningOpdId = null;
  _kaumarOpdId    = null;
  _opdListFull    = data || [];

  const wfScreeningId = screeningOpdId(wf);
  (data || []).forEach(o => {
    _opdMap[o.id] = o.name;
    if (o.id === wfScreeningId) _screeningOpdId = o.id;
    if (!_kaumarOpdId && (
      o.ncism_code?.toUpperCase() === 'KAU' ||
      o.name?.toLowerCase().includes('kaumar')
    )) {
      _kaumarOpdId = o.id;
    }
    const opt = document.createElement('option');
    opt.value = o.id;
    opt.textContent = o.name;
    sel.appendChild(opt);
  });

  _applyOpdRule();
  _populateScanDeptSelect();
}

// Session 181 correction 5: Scan & Share's department dropdown — every OPD that
// has an ncism_code gets a QR (that's the tag encoded into the QR's counter-id
// and matched back by abdm-webhook; an OPD without one can't be distinguished by
// a scan and is left out here, still reachable via the plain "Not department-
// specific" option). Screening OPD is deliberately included too — a department QR
// is meant to bypass it, but nothing stops a tenant from also wanting one there.
function _populateScanDeptSelect() {
  const sel = document.getElementById('scan-dept-select');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = '<option value="">— Not department-specific —</option>';
  _opdListFull.filter(o => o.ncism_code).forEach(o => {
    const opt = document.createElement('option');
    opt.value = o.id;
    opt.textContent = o.name;
    sel.appendChild(opt);
  });
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
}

// ── Load doctors (OPD-filtered) ───────────────────
let _doctorLoadSeq = 0;
let _doctorListOpd = null;   // the OPD whose duty list #doctor holds right now (null while loading / after a failure)
async function loadDoctors(opdId) {
  const sel = document.getElementById('doctor');
  // 371 merge (owner, 31 Oct 2026): where reception chooses the doctor the list starts at "— choose —"; pre-selected only when exactly
  // ONE doctor is on duty (below)
  // rehearsal (31 Oct 2026): the Screening OPD never gets a reception doctor list -- a late load (page start, a category toggle) must not
  // overwrite "— assigned at Screening —" with an empty "— choose —" (the On-request list is _loadRequestedDoctors)
  if (_screeningOn && opdId && opdId === _screeningOpdId) { ++_doctorLoadSeq; _doctorListOpd = null; if (!document.getElementById('on-request')?.checked) { sel.innerHTML = '<option value="">— assigned at Screening —</option>'; sel.disabled = true; } return; }
  sel.innerHTML = '<option value="">— choose —</option>';
  _doctorListOpd = null;

  // Session 371B (plan session 370 B7 + D1a 9): the SERVER's duty list for today -- "active today" = ticked for TODAY's date
  // (opd_doctors.active_on), and a doctor whose doctor role is the SECOND role is listed too (the old profiles.role read missed them).
  if (!opdId) return;
  const seq = ++_doctorLoadSeq;
  const { data, error } = await supabase.rpc('opd_doctors_on_duty', { p_opd_id: opdId });
  if (seq !== _doctorLoadSeq) return;
  if (error) { sel.innerHTML = '<option value="">— Doctor list not loaded —</option>'; _alert('error', safeErrorMessage(error, "Today's doctor list could not be loaded.")); return; }
  const docs = (data || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  if (!docs.length) { sel.innerHTML = '<option value="">— No doctors on duty today —</option>'; return; }
  docs.forEach(d => {
    _doctorMap[d.doctor_id] = d.name || 'Doctor';
    const o = document.createElement('option');
    o.value = d.doctor_id;
    o.textContent = d.name || 'Doctor';
    sel.appendChild(o);
  });
  if (docs.length === 1) sel.value = docs[0].doctor_id;
  _doctorListOpd = opdId;
}

// ── Fees: the SERVER chooses (Session 371B, plan session 370 B2) ──────────────
// opd_fee_for_visit(patient, opd, category, new issue, referral) answers registration (a patient with no earlier visit only),
// consultation OR the follow-up rate (last consultation in the SAME OPD within the hospital's window, or a doctor's internal referral
// to this OPD) with its reason, and the on-request surcharge. The page only shows it; create_opd_bill refuses any other consultation
// fee unless reception gives a reason (the override box), which the server writes to the audit.
let _feeSeq = 0;
let _feeAnswer = null;      // the server's last answer
let _feeOverride = null;    // { fee: {id,label,amount}, reason } chosen by reception
let _newIssue = false;      // "Different issue this time" (full fee)
let _referralId = null;     // a doctor's internal referral to this OPD (the server checks it)
// Session 386e (owner Q7): while the platform's teleconsultation switch is OFF (the pilot) a new visit cannot be a teleconsultation -- the
// option is removed from the registration form; in Edit Queue Entry it stays (disabled) so an older teleconsultation keeps its label.
// The server refuses a teleconsultation visit / meeting link / Teleconsultation fee anyway.
teleconsultOn(supabase).then(on => {
  if (on) return;
  document.querySelector('#visit-category option[value="teleconsultation"]')?.remove();
  const q = document.querySelector('#qe-category option[value="teleconsultation"]');
  if (q) { q.disabled = true; q.textContent = 'Teleconsult (switched off)'; }
});

// Session 374 (owner rehearsal 2 Nov 2026, G7 / G9): a teleconsultation is priced ONLY with the Teleconsultation fee and paid online only
const _isTeleCat = () => document.getElementById('visit-category').value === 'teleconsultation';
async function loadFees(opdId) {
  const seq = ++_feeSeq;
  document.getElementById('reg-fee').value = '';
  document.getElementById('fee').value = '';
  _surchargeDefault = 0;
  _feeByType = {};
  _feeAnswer = null;
  // G7: a fee changed by reception never crosses between a teleconsultation and an in-person visit (the server refuses both ways)
  if (_feeOverride && (_isTeleCat() !== (_feeOverride.fee.type === 'teleconsultation'))) {
    _feeOverride = null;
    document.getElementById('rx-override').hidden = true;
  }
  if (!opdId) { _renderFeeLines(); _updateTotal(); return; }
  _referralId = null;
  if (_patient?.id) {
    const { data: ref } = await supabase.from('referrals').select('id, created_at, source_opd_id')
      .eq('tenant_id', tenantId).eq('patient_id', _patient.id).eq('target_opd_id', opdId).eq('referral_type', 'internal')
      .neq('status', 'cancelled').order('created_at', { ascending: false }).limit(1);
    if (seq !== _feeSeq) return;
    _referralId = ref?.[0]?.id || null;
  }
  const { data, error } = await supabase.rpc('opd_fee_for_visit', {
    p_patient_id: _patient?.id || null, p_opd_id: opdId, p_visit_category: document.getElementById('visit-category').value,
    p_new_issue: !!_newIssue, p_referral_id: _referralId,
  });
  if (seq !== _feeSeq) return;
  if (error) {
    _renderFeeLines(safeErrorMessage(error, 'The fee for this visit could not be worked out.'));
    _updateTotal();
    return;
  }
  _feeAnswer = data || {};
  const row = f => (f && f.fee_id ? { id: f.fee_id, label: f.label, amount: Number(f.amount) || 0, kind: f.kind || null, reason: f.reason || '' } : null);
  _feeByType = { registration: row(_feeAnswer.registration), consultation: row(_feeAnswer.consultation), on_request_surcharge: row(_feeAnswer.surcharge) };
  if (_feeOverride && _feeOverride.fee.id === _feeByType.consultation?.id) _feeOverride = null;   // the server now chooses it anyway
  if (_feeByType.registration) document.getElementById('reg-fee').value = _feeByType.registration.amount;
  const cons = _feeOverride?.fee || _feeByType.consultation;
  if (cons) document.getElementById('fee').value = cons.amount;
  if (_feeByType.on_request_surcharge) {
    _surchargeDefault = _feeByType.on_request_surcharge.amount;
    document.getElementById('surcharge').value = onRequestChk.checked ? _surchargeDefault : '';
  }
  _renderFeeLines();
  _updateTotal();
}

const _inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
function _feeLine(label, why, amount, cls, extra) {
  const row = document.createElement('div');
  row.className = 'rx-fee' + (cls ? ' ' + cls : '');
  const l = document.createElement('span');
  const t = document.createElement('span'); t.style.fontWeight = '600'; t.textContent = label;
  l.append(t);
  if (why) { const w = document.createElement('span'); w.className = 'rx-fee-why'; w.textContent = why; l.append(w); }
  const r = document.createElement('span'); r.className = 'rx-fee-amt'; r.textContent = _inr(amount);
  if (extra) { r.append(document.createElement('br'), extra); }
  row.append(l, r);
  return row;
}
function _renderFeeLines(errText) {
  const box = document.getElementById('rx-fee-lines');
  if (!box) return;
  box.replaceChildren();
  if (errText) { const e = document.createElement('div'); e.className = 'rx-err'; e.textContent = errText; box.append(e); return; }
  if (!_feeAnswer) {
    const h = document.createElement('div'); h.className = 'rx-hint';
    h.textContent = _isTeleCat() ? 'Teleconsultation: choose the OPD — the Teleconsultation fee appears then.' : 'The fees appear once the OPD is known.';
    box.append(h); return;
  }
  const reg = _feeByType.registration;
  box.append(_feeLine('Registration fee', reg ? (reg.reason || reg.label || '') : (_patient ? 'Already registered here' : 'No registration fee'), reg ? reg.amount : 0));
  const cons = _feeByType.consultation;
  if (cons || _feeOverride) {
    const chg = document.createElement('button');
    chg.type = 'button'; chg.className = 'rx-linkbtn'; chg.id = 'rx-fee-change';
    chg.textContent = _feeOverride ? 'Undo the change' : 'Change (needs reason)';
    chg.addEventListener('click', () => (_feeOverride ? _clearFeeOverride() : _openFeeOverride()));
    if (_feeOverride) {
      box.append(_feeLine(`Consultation — ${_feeOverride.fee.label} (changed by reception)`, `Reason: ${_feeOverride.reason}. The server's choice was ${cons ? cons.label + ' ' + _inr(cons.amount) : 'none'}.`,
        _feeOverride.fee.amount, 'rx-fee-fu', chg));
    } else {
      const fu = cons.kind === 'followup';
      // owner (31 Oct 2026, rehearsal): the server's reason is ONE clean sentence (it already names the window) -- shown as it is
      box.append(_feeLine(fu ? 'Consultation — follow-up rate' : `Consultation — ${cons.label || 'consultation'}`, cons.reason || '', cons.amount, fu ? 'rx-fee-fu' : '', chg));
    }
  } else {
    const e = document.createElement('div'); e.className = 'rx-err';
    e.textContent = _isTeleCat()
      ? 'No Teleconsultation fee is set up in Fee Management — ask the administrator. A bill cannot be made without it (an in-person fee is never used for a teleconsultation).'
      : 'No consultation fee is set up for this OPD in Fee Management — ask the administrator. A bill cannot be made without it.';
    box.append(e);
  }
  if (onRequestChk.checked) {
    const s = _feeByType.on_request_surcharge;
    box.append(_feeLine('On-request surcharge', s ? s.label : 'No surcharge fee set up', s ? s.amount : 0));
  }
}

async function _openFeeOverride() {
  const opdId = document.getElementById('opd').value;
  const sel = document.getElementById('rx-override-fee');
  sel.innerHTML = '';
  const { data, error } = await supabase.from('fee_structures')
    .select('id, label, fee_type, amount, opd_id, promo_price, promo_valid_until')
    .eq('tenant_id', tenantId).eq('category', 'opd').eq('approval_status', 'active').eq('is_active', true)
    .in('fee_type', ['consultation', 'followup_consultation', 'teleconsultation']);
  if (error) { _alert('error', safeErrorMessage(error, 'The fee list could not be loaded.')); return; }
  // G7: a teleconsultation may be changed only to another Teleconsultation fee -- never an in-person consultation / follow-up fee
  const tele = _isTeleCat();
  const list = (data || []).filter(f => (!f.opd_id || f.opd_id === opdId) && f.id !== _feeByType.consultation?.id
    && (!tele || f.fee_type === 'teleconsultation'));
  if (!list.length) { _alert('info', 'There is no other active consultation fee to choose.'); return; }
  list.forEach(f => sel.append(new Option(`${f.label} — ${_inr(getEffectivePrice(f))}${f.opd_id ? '' : ' (hospital-wide)'}`, f.id)));
  sel._rows = list;
  document.getElementById('rx-override-reason').value = '';
  document.getElementById('rx-override').hidden = false;
  sel.focus();
}
function _clearFeeOverride() {
  _feeOverride = null;
  document.getElementById('rx-override').hidden = true;
  const c = _feeByType.consultation;
  document.getElementById('fee').value = c ? c.amount : '';
  _renderFeeLines(); _updateTotal();
}
document.getElementById('rx-override-cancel').addEventListener('click', _clearFeeOverride);
document.getElementById('rx-override-apply').addEventListener('click', () => {
  const sel = document.getElementById('rx-override-fee');
  const reasonEl = document.getElementById('rx-override-reason');
  const reason = reasonEl.value.trim();
  const f = (sel._rows || []).find(x => x.id === sel.value);
  if (!f) return;
  if (reason.length < 5) {
    reasonEl.classList.add('rx-bad'); reasonEl.setAttribute('aria-invalid', 'true');
    _alert('error', 'Give the reason for changing the fee (at least 5 characters).');
    reasonEl.focus();
    return;
  }
  clearFieldError(reasonEl);
  _feeOverride = { fee: { id: f.id, label: f.label, amount: getEffectivePrice(f), type: f.fee_type }, reason };
  document.getElementById('fee').value = _feeOverride.fee.amount;
  document.getElementById('rx-override').hidden = true;
  _renderFeeLines(); _updateTotal();
  document.getElementById('rx-fee-change')?.focus();
});

// Which fee rows this registration bills (their ids go to the server, which prices them): the server's registration line (it sends one
// only for a patient with no earlier visit), the consultation (the server's choice, or reception's change WITH its reason), and the
// surcharge only for an on-request visit. A package does NOT drop lines: the server discounts registration + consultation in full.
function _opdFeeIds() {
  return [
    _feeByType.registration?.id,
    (_feeOverride?.fee || _feeByType.consultation)?.id,
    onRequestChk.checked ? _feeByType.on_request_surcharge?.id : null,
  ].filter(Boolean);
}
let _lastPaymentId = null;
let _lastBillId = null;
const _pkgInUse = () => !!(_activePackage && document.getElementById('pkg-use-chk').checked);

// Amounts come from the fee master on the server (every organisation, Session 325 / TODO §95) --
// the fields only show them, so a typed figure can never reach a bill.
['reg-fee', 'fee', 'surcharge'].forEach(id => { document.getElementById(id).readOnly = true; });
if (_opdGst) {
  const sum = document.querySelector('.fee-summary .fs-label');
  if (sum) sum.textContent = 'Total Payable (incl. GST)';
}

// Server preview (no bill, no number). The newest request wins if several overlap.
let _gstPreviewSeq = 0;
async function _refreshGstTotal() {
  const seq = ++_gstPreviewSeq;
  const el = document.getElementById('fee-total');
  if (!_hasPatient()) { el.textContent = _noTotalText(); el.title = _noTotalHint(); return; }   // §628
  const feeIds = _opdFeeIds();
  if (!feeIds.length) { el.textContent = '₹0'; el.title = ''; return; }
  const res = await previewOpdBill({ supabase, billType: 'consultation', feeIds, packageCover: _pkgInUse() });
  if (seq !== _gstPreviewSeq) return;
  if (res?.error || res?.regime !== 'gst_v1') { el.textContent = '—'; el.title = ''; return; }
  const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const tax = Number(res.bill?.tax_total) || 0;
  const issues = res.issues || [];
  el.textContent = inr(res.bill?.final_amount) + (tax > 0 ? ` (GST ${inr(tax)})` : '') + (issues.length ? ' ⚠' : '');
  el.title = issues.join(' | ');
}

// ── OPD routing rule ──────────────────────────────
// Walk-in OPD patients must go to Screening OPD first (NCISM Section 40)
// "On request by doctor" at the Screening OPD: every doctor on duty TODAY in any clinical OPD (the server's duty list per OPD),
// starting at "— choose the requested doctor —"; never pre-selected (the patient names the doctor)
async function _loadRequestedDoctors(docSel) {
  const seq = ++_doctorLoadSeq;
  const opds = [...document.getElementById('opd').options].map(o => o.value).filter(v => v && v !== _screeningOpdId && v !== _emergencyOpdId);
  docSel.innerHTML = '<option value="">— loading the doctors on duty —</option>';
  const res = await Promise.all(opds.map(id => supabase.rpc('opd_doctors_on_duty', { p_opd_id: id })));
  if (seq !== _doctorLoadSeq) return;
  const seen = new Map();
  res.forEach(r => (r.data || []).forEach(d => { if (!seen.has(d.doctor_id)) seen.set(d.doctor_id, d.name || 'Doctor'); }));
  docSel.replaceChildren(new Option(seen.size ? '— choose the requested doctor —' : '— No doctors on duty today —', ''));
  [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1])).forEach(([id, n]) => { _doctorMap[id] = n; docSel.append(new Option(n, id)); });
  docSel.disabled = !seen.size;
  _doctorListOpd = null;
}

// The previous doctor when on today's duty list (the list loaded in #doctor), else "— choose —" -- never a blank box
// (a <select> set to a value it does not hold shows NOTHING). Returns true when the previous doctor is on duty.
function _pickPrevDoctor(docSel) {
  const onDuty = !!_prevDoctorId && [...docSel.options].some(o => o.value === _prevDoctorId);
  docSel.value = onDuty ? _prevDoctorId : '';
  if (docSel.selectedIndex < 0) docSel.selectedIndex = 0;
  return onDuty;
}

// Session 374B (B8): the organisation's Panchakarma OPD -- ncism_code PK, else the OPD named Panchakarma; null when there is none
function _pkOpdId() {
  const list = (_opdListFull || []).filter(o => o.id !== _screeningOpdId && o.id !== _emergencyOpdId);
  return (list.find(o => String(o.ncism_code || '').toUpperCase() === 'PK') || list.find(o => /panchakarma/i.test(o.name || '')))?.id || null;
}

function _applyOpdRule() {
  const sel    = document.getElementById('opd');
  const docSel = document.getElementById('doctor');
  const cat    = document.getElementById('visit-category').value;
  const hint   = document.getElementById('opd-routing-hint');

  // Session 358 (§290): Emergency -> the marked Emergency OPD, no doctor, no Screening (decided again by the server)
  if (cat === 'emergency' && _emergencyOpdId) {
    sel.value = _emergencyOpdId;
    sel.disabled = true;
    docSel.value = '';
    docSel.disabled = true;
    loadFees(_emergencyOpdId);
    if (hint) {
      hint.textContent = `🚑 Emergency → ${_emergencyOpdName} — straight to the RMO / CMO on duty, Screening skipped`;
      hint.style.cssText = 'display:block;color:#a01a1a;font-size:11px;margin-top:4px;font-weight:600';
    }
    return;
  }

  // OPD/Department is ALWAYS locked at reception.
  // Specialty OPD is assigned only at Screening OPD (screening.html).
  // Reception only shows what was determined:
  //   followup + returning patient → previous specialty OPD + doctor (locked)
  //   all other categories         → Screening OPD (locked), doctor selectable

  // Session 347 (TODO §198): no Screening OPD for this organisation -- reception chooses the OPD / department and the doctor
  // (a department-tagged Scan & Share QR or a follow-up pre-fills them; both can still be changed). Choosing loads the doctors
  // and the fees (the 'change' handler below); a visit with no OPD is refused at "Register".
  if (!_screeningOn) {
    sel.disabled = false;
    docSel.disabled = false;
    const pre = _scanDeptOpdId || (cat === 'followup' ? _prevOpdId : null);
    if (pre && sel.value !== pre) {
      sel.value = pre;
      loadDoctors(pre).then(() => { if (!_scanDeptOpdId && cat === 'followup' && sel.value === pre) _pickPrevDoctor(docSel); });
      loadFees(pre);
    }
    if (hint) {
      hint.textContent = _scanDeptOpdId ? `🔍 Routed via ABHA Scan & Share to ${_scanDeptOpdName || 'this department'}`
        : (cat === 'followup' && _prevOpdName) ? `↩ Follow-up · ${_prevOpdName}${_prevDoctorName ? ' · ' + _prevDoctorName : ''} (can be changed)`
        : 'Choose the OPD / department and the doctor for this visit.';
      hint.style.cssText = 'display:block;color:var(--text-muted);font-size:11px;margin-top:4px;font-weight:500';
    }
    return;
  }

  // Session 374B (plan B8, contract §10.3 -- no server change): a Teleconsultation and a walk-in Panchakarma visit do NOT go through
  // Screening. Tele: reception chooses the OPD and a doctor on duty today (the tele fee, the tele register, never counted for NCISM --
  // 371 rules). Panchakarma: straight to the organisation's Panchakarma OPD, a doctor on duty there or the OPD's shared queue. No
  // Panchakarma OPD set up -> Screening as before (the screener can still route the patient).
  const pkOpd = cat === 'panchakarma' ? _pkOpdId() : null;
  if (!_scanDeptOpdId && (cat === 'teleconsultation' || pkOpd)) {
    const keep = sel.value && sel.value !== _screeningOpdId && sel.value !== _emergencyOpdId ? sel.value : '';
    const target = pkOpd || keep || (_prevOpdId && _prevOpdId !== _screeningOpdId ? _prevOpdId : '');
    sel.disabled = !!pkOpd;
    docSel.disabled = false;
    if (target) {
      if (sel.value !== target || _doctorListOpd !== target) { sel.value = target; loadDoctors(target); }
      loadFees(target);
    } else {
      sel.value = '';
      ++_doctorLoadSeq; _doctorListOpd = null;
      docSel.innerHTML = '<option value="">— choose the OPD first —</option>';
      loadFees(null);   // G7: no fee of an earlier category stays on show -- "choose the OPD" until the server prices this one
    }
    if (hint) {
      hint.textContent = pkOpd ? `🌸 Panchakarma → ${_opdMap[pkOpd] || 'Panchakarma OPD'} — Screening skipped; choose a doctor on duty or leave it to the OPD queue`
        : '🎥 Teleconsultation — Screening skipped: choose the OPD and a doctor on duty today';
      hint.style.cssText = 'display:block;color:var(--green-mid);font-size:11px;margin-top:4px;font-weight:600';
    }
    return;
  }

  sel.disabled = true;

  // Session 181 correction 5: a Reg. Queue entry pulled from a department-tagged
  // Scan & Share QR overrides everything else here, including the usual "new
  // patient -> Screening OPD" default — the patient already told us which
  // department they want, at the QR itself, before ever reaching the desk.
  if (_scanDeptOpdId) {
    sel.value       = _scanDeptOpdId;
    docSel.disabled = false;
    loadDoctors(_scanDeptOpdId);
    loadFees(_scanDeptOpdId);
    if (hint) {
      hint.textContent = `🔍 Routed via ABHA Scan & Share to ${_scanDeptOpdName || 'this department'} — Screening OPD bypassed`;
      hint.style.cssText = 'display:block;color:var(--green-mid);font-size:11px;margin-top:4px;font-weight:500';
    }
  } else if (cat === 'followup' && _prevOpdId) {
    // Returning patient follow-up — lock to previous specialty OPD + doctor
    sel.value       = _prevOpdId;
    docSel.disabled = true;
    // Owner (31 Oct 2026, rehearsal): the Doctor box is never blank -- always today's duty list of the previous OPD; the previous
    // doctor pre-selected (and locked) when on duty today, otherwise "— choose —" and reception may choose (or leave it to the OPD queue)
    const opdNow = _prevOpdId;
    const apply = () => {
      if (document.getElementById('visit-category').value !== 'followup' || sel.value !== opdNow || _scanDeptOpdId) return;
      const onDuty = _pickPrevDoctor(docSel);
      docSel.disabled = onDuty;
      if (!onDuty && _prevDoctorId && hint) hint.textContent = `↩ Follow-up · ${_prevOpdName || ''} — the previous doctor is not on duty today: choose a doctor or leave it to the OPD queue`;
    };
    if (_doctorListOpd === opdNow) apply(); else loadDoctors(opdNow).then(apply);
    if (hint) {
      // Regenerate from _prevOpdName/_prevDoctorName rather than just toggling
      // display — real bug found live (Session 170): toggling Visit Category to
      // OPD then back to Follow-up correctly re-locked the OPD field, but left the
      // hint stuck on the "New complaint — re-triaged at Screening OPD" text from
      // the moment before, since this branch previously only ensured the hint was
      // visible and trusted _selectPatient() to have set the right text — true
      // only on first selection, not on a later manual category toggle (this
      // function's only other caller).
      hint.textContent = _prevOpdName ? `↩ Follow-up · ${_prevOpdName}${_prevDoctorName ? ' · ' + _prevDoctorName : ''}` : '';
      hint.style.cssText = 'display:block;color:var(--green-mid);font-size:11px;margin-top:4px;font-weight:500';
    }
  } else {
    // New visit / new complaint / emergency / any other category → Screening OPD
    // 371 merge (owner, 31 Oct 2026): reception CANNOT choose a doctor here -- the doctor is assigned at Screening (the field is locked,
    // empty, and says so; any doctor list still loading is cancelled)
    ++_doctorLoadSeq; _doctorListOpd = null;
    docSel.innerHTML = '<option value="">— assigned at Screening —</option>';
    docSel.value = '';
    docSel.disabled = true;
    // Owner (31 Oct 2026, rehearsal): the one exception -- "On request by doctor": the patient names a doctor, the surcharge applies,
    // and reception chooses that doctor from every doctor on duty today in this hospital's clinical OPDs
    if (onRequestChk.checked) _loadRequestedDoctors(docSel);
    if (_screeningOpdId) {
      sel.value = _screeningOpdId;
      loadFees(_screeningOpdId);
      if (hint) {
        // _prevOpdId set + category deliberately NOT "followup" can only happen if
        // the receptionist manually switched away from the auto-selected Follow-up
        // default (Session 170) — the precise signal that this is a genuinely
        // different complaint from last time, not a continuation. Nudge toward
        // reconsidering the ABHA Address too, since one ABHA Number can carry
        // several addresses chosen per visit/specialty (Session 170 pt. 4) — same
        // complaint+OPD+address all stay put on a real follow-up, but a fresh
        // triage is also the natural moment to reconsider the address.
        if (_prevOpdId) {
          hint.innerHTML = '🔔 New complaint — re-triaged at Screening OPD (not the previous specialty). If this is a different concern than last time, consider whether a new <strong>ABHA Address</strong> for this visit\'s records makes sense too — see the ABHA Address field above.';
          hint.style.color = 'var(--gold)';
        } else {
          hint.textContent = '🔒 OPD assigned at Screening OPD — not selectable here';
          hint.style.color = 'var(--text-muted)';
        }
        hint.style.display = '';
      }
    } else {
      if (hint) {
        hint.textContent = '⚠ Screening OPD not configured — contact admin';
        hint.style.color   = 'var(--gold)';
        hint.style.display = '';
      }
    }
  }
}

// ── Visit category change ─────────────────────────
// Session 374 (G7): the fee depends on the category (the server's opd_fee_for_visit reads it) -- every change asks the server again
// for the OPD now shown, when the routing rule itself did not; G9: the Payment chips follow (no Cash for a teleconsultation)
document.getElementById('visit-category').addEventListener('change', () => {
  const seq = _feeSeq;
  _applyOpdRule();
  if (_feeSeq === seq) loadFees(document.getElementById('opd').value || null);
  _syncPayChips();
});

// ── OPD change ────────────────────────────────────
document.getElementById('opd').addEventListener('change', async function() {
  await Promise.all([loadDoctors(this.value), loadFees(this.value)]);
});

// ── On-request toggle ─────────────────────────────
const onRequestChk  = document.getElementById('on-request');
const onRequestWrap = document.getElementById('on-request-wrap');
const surchargeRow  = document.getElementById('surcharge-row');

onRequestWrap.addEventListener('click', function(e) {
  if (e.target !== onRequestChk) onRequestChk.checked = !onRequestChk.checked;
  const on = onRequestChk.checked;
  onRequestWrap.classList.toggle('active', on);
  surchargeRow.style.display = on ? '' : 'none';
  document.getElementById('surcharge').value = on ? (_surchargeDefault || '') : '';
  _renderFeeLines();
  _updateTotal();
  _applyOpdRule();
});

// ── Total ─────────────────────────────────────────
// §628 (owner, 17 Nov 2026; Session 399a): no "Total payable" before there is a patient -- the walk-in rule pre-selects the Screening OPD,
// so the server's new-patient fees (registration + consultation) showed as e.g. "₹700" on an empty form. A total appears once a patient
// is chosen or a new patient's name is typed. R3-F1 (owner, rehearsal 4 Dec 2026, OK by name): the empty form shows "₹0.00", not "—".
// (function declarations, not const: _updateTotal can run before this line is reached -- bug class 6, temporal dead zone)
function _hasPatient() { return !!_patient || !!document.getElementById('name')?.value.trim(); }
function _noTotalText() { return '₹0.00'; }   // R3-F1
function _noTotalHint() { return 'Choose or register the patient first — the total appears then.'; }
function _updateTotal() {
  const totEl = document.getElementById('fee-total');
  if (!_hasPatient()) { ++_gstPreviewSeq; totEl.textContent = _noTotalText(); totEl.title = _noTotalHint(); return; }
  totEl.title = '';
  const reg   = parseFloat(document.getElementById('reg-fee').value)  || 0;
  const cons  = parseFloat(document.getElementById('fee').value)       || 0;
  const sur   = onRequestChk.checked ? (parseFloat(document.getElementById('surcharge').value) || 0) : 0;
  const total = reg + cons + sur;
  document.getElementById('fee-total').textContent =
    '₹' + total.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  if (_opdGst) _refreshGstTotal();
}
['reg-fee', 'fee', 'surcharge'].forEach(id =>
  document.getElementById(id).addEventListener('input', () => { _updateTotal(); })
);
// §628: typing the first letter of a new patient's name (or clearing it) shows / hides the total
document.getElementById('name').addEventListener('input', () => { _updateTotal(); });

// ── Payer type toggle ──────────────────────────────
window.onPayerTypeChange = function() {
  const pt = document.querySelector('input[name="payer_type"]:checked')?.value || 'self_pay';
  const isIns = pt !== 'self_pay';
  document.getElementById('ins-note').style.display = isIns ? '' : 'none';
  if (isIns) {
    document.getElementById('payment-mode').value = 'credit';
    document.getElementById('pay-pending').checked = true;
  }
  _syncPayChips();
};

// Session 371B: the Payment chips (Cash / UPI / Card / Pay later) drive the two fields the save code reads (#payment-mode, Paid / Pending)
// Session 374 (G9, owner 2 Nov 2026): a teleconsultation is paid online only -- no Cash chip (the server refuses a cash receipt for
// it anyway); a Cash choice already made is dropped (nothing selected: reception must pick UPI / Card / Pay later). Back to an
// in-person category: Cash returns (and is the default again when nothing was picked).
function _syncPayChips() {
  const modeEl = document.getElementById('payment-mode');
  const tele = _isTeleCat();
  const cashR = document.querySelector('input[name="rx-pay"][value="cash"]');
  if (cashR) {
    cashR.disabled = tele;
    const c = cashR.closest('.rx-chip');
    if (c) c.style.display = tele ? 'none' : '';
  }
  const teleNote = document.getElementById('rx-tele-pay-note');
  if (teleNote) teleNote.hidden = !tele;
  if (tele && modeEl.value === 'cash') modeEl.value = '';
  else if (!tele && !modeEl.value) modeEl.value = 'cash';
  const mode = modeEl.value;
  const pending = document.getElementById('pay-pending').checked;
  const key = pending || ['credit', 'package'].includes(mode) ? 'later' : mode;
  const r = document.querySelector(`input[name="rx-pay"][value="${key}"]`);
  if (r) r.checked = true;
  else document.querySelectorAll('input[name="rx-pay"]').forEach(x => { x.checked = false; });
  const ref = document.getElementById('payment-ref');
  ref.style.display = !pending && ['upi', 'card'].includes(mode) ? '' : 'none';
  if (ref.style.display === 'none') ref.value = '';
}
document.querySelectorAll('input[name="rx-pay"]').forEach(r => r.addEventListener('change', () => {
  if (!r.checked) return;
  const later = r.value === 'later';
  document.getElementById('payment-mode').value = later ? 'credit' : r.value;
  document.getElementById(later ? 'pay-pending' : 'pay-paid').checked = true;
  _syncPayChips();
}));

// ── DOB → Age auto-calculator ─────────────────────
document.getElementById('f-dob').addEventListener('change', function() {
  _calcAgeFromDob(this.value);
});

function _ageFromDob(dob) {
  if (!dob) return null;
  const today = new Date(), birth = new Date(dob);
  let age = today.getFullYear() - birth.getFullYear();
  if (today.getMonth() < birth.getMonth() ||
     (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())) age--;
  return age;
}

// ── Patient search (phone / name / UHID) ──────────
let _phoneTimer = null;
let _newFamilyMember = false;
// Session 193: set true only when the receptionist has explicitly confirmed, via the
// same-name picker below, that a new patient sharing an existing patient's name (but
// with a different phone number) is genuinely a different person. Guards the recurring
// duplicate-patient class (Sessions 170, 184, 185, 192 — the last being the NHA-demo
// Bharathi N duplicate that stranded her new ABDM care contexts off `discover`).
let _confirmNewDespiteName = false;

function _showPhoneHint(msg, kind) {
  const el = document.getElementById('phone-hint');
  el.textContent = msg;
  el.className = 'field-hint ' + (kind || 'info');
  el.style.display = 'block';
}
function _hidePhoneHint() {
  const el = document.getElementById('phone-hint');
  el.style.display = 'none';
}

// Session 371B (D1a 1): ① Find patient ONLY searches -- nothing typed here is ever saved. The new patient's mobile is its own field in
// ② (the old single box saved a not-found UHID or "name + digits" as the phone). A mobile is matched on its last 10 digits whatever
// spaces / +91 / a leading 0 were typed.
const _findEl = document.getElementById('rx-find');
const _useMobileBtn = document.getElementById('rx-use-mobile');
function _hideUseMobile() { _useMobileBtn.hidden = true; _useMobileBtn.dataset.mobile = ''; }
_findEl.addEventListener('input', function() {
  clearTimeout(_phoneTimer);
  _hideUseMobile();
  const k = searchKind(this.value);
  _hidePhoneHint();
  if (k.kind === 'empty') { _clearTag(); return; }
  if (k.kind === 'mobile' || k.kind === 'partial') _phoneTimer = setTimeout(() => _searchPhone(k.value), 350);
  else if (k.kind === 'uhid' && k.value.replace(/[^A-Za-z0-9]/g, '').length >= 9) _phoneTimer = setTimeout(() => _searchUhid(k.value), 350);
  else if (k.kind === 'name') _phoneTimer = setTimeout(() => _searchName(k.value), 350);
  else _clearTag();
});
// Owner (31 Oct 2026, rehearsal): ✕ clears the search AND resets the whole registration form (patient, visit, payment) to a fresh
// state -- the found patient's details must never stay behind for the next person
// Owner 1 Nov 2026: ✕ also clears the "✓ Visit Registered" card (receipt / feedback link) of the previous patient
// §394 (owner, 1 Nov 2026): and every ABHA flow back to its first step (the same reset as the ABHA tab's "✕ Clear / New patient")
document.getElementById('rx-find-clear').addEventListener('click', () => {
  clearTimeout(_phoneTimer);
  _resetForm();
  _clearReceiptCard();
  _resetAbhaFlows();
  _findEl.focus();
});
_useMobileBtn.addEventListener('click', () => {
  const m = _useMobileBtn.dataset.mobile;
  if (!m) return;
  const mob = document.getElementById('rx-mobile');
  mob.value = m;
  clearFieldError(mob);
  _hideUseMobile();
  document.getElementById('name').focus();
});

async function _searchPhone(digits) {
  _newFamilyMember = false;
  _confirmNewDespiteName = false;
  const full = digits.length === 10;
  const { data } = await supabase
    .from('patients')
    .select('id, uhid, name, abha_number, abha_address, age, gender, date_of_birth, blood_group, phone, prakriti_data, prakriti_assessed_at, created_at, is_unidentified')   // 359: + is_unidentified (§305)
    .eq('tenant_id', tenantId)
    .like('phone', full ? `%${digits}` : `%${digits}%`)
    .limit(8);
  if (_findEl.value.replace(/\D/g, '').slice(-digits.length) !== digits) return;   // the search text changed meanwhile

  if (!data || data.length === 0) {
    _clearTag();
    if (full) {
      _showPhoneHint(`No patient here uses ${digits}. To register a new patient, fill in ② Patient details — the mobile is typed (or copied) into its own field.`, 'info');
      _useMobileBtn.textContent = `Use ${digits} as the new patient's mobile`;
      _useMobileBtn.dataset.mobile = digits;
      _useMobileBtn.hidden = false;
    } else {
      _showPhoneHint('No patient matches these digits. Type the full 10-digit mobile, a name or a UHID.', 'warn');
    }
    const opdId = document.getElementById('opd').value;
    if (opdId) await loadFees(opdId);
    return;
  }
  _hidePhoneHint();
  if (data.length === 1 && full) await _resolvePatient(data[0]);
  else _showPicker(data, digits, { showCombos: true, showPhone: true,
    header: data.length > 1 ? `${data.length} patients match — pick one` : 'One patient matches these digits — pick to confirm' });
}

async function _searchName(query) {
  _newFamilyMember = false;
  _confirmNewDespiteName = false;
  const { data } = await supabase
    .from('patients')
    .select('id, uhid, name, abha_number, abha_address, age, gender, date_of_birth, blood_group, phone, prakriti_data, prakriti_assessed_at, created_at, is_unidentified')   // 359: + is_unidentified (§305)
    .eq('tenant_id', tenantId)
    .ilike('name', `%${query}%`)
    .limit(8);

  if (!data || data.length === 0) {
    _clearTag();
    _showPhoneHint('No existing patient matches that name. To register a new patient, fill in ② Patient details below.', 'info');
    return;
  }
  _hidePhoneHint();
  if (data.length === 1) await _resolvePatient(data[0]);
  else _showPicker(data, query, { showCombos: true });
}

async function _searchUhid(uhid) {
  _newFamilyMember = false;
  _confirmNewDespiteName = false;
  // Session 321: match on the stored UHID only (case/space/slash-tolerant); the tenant is taken
  // from the signed-in user server-side.
  const { data } = await supabase.rpc('find_patient_by_uhid', { p_uhid: uhid });

  if (!data || data.length === 0) {
    _clearTag();
    _showPhoneHint('No patient found with this UHID. Double-check the code, or search by phone number instead.', 'warn');
    return;
  }
  _hidePhoneHint();
  if (data.length === 1) await _resolvePatient(data[0]);
  else _showPicker(data, uhid, { showCombos: true });
}

// Last few OPD / investigation bills of the selected patient, each reprintable with its receipt.
async function _renderPatientBills(patientId) {
  const box = document.getElementById('pt-bills');
  if (!box || !_canReprint) return;
  const { bills, payByBill } = await _billsWithReceipts(q => q.eq('patient_id', patientId).limit(12));
  if (!_patient || _patient.id !== patientId) return;          // another patient was picked meanwhile
  const shown = bills.slice(0, 6);
  if (!shown.length) { box.innerHTML = ''; return; }
  const fmt = d => new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
  box.innerHTML = `<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted);margin:8px 0 4px">Recent bills</div>`
    + shown.map(b => `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px">
        <span style="font-size:12px;color:var(--text-mid);min-width:46px">${_esc(fmt(b.created_at))}</span>
        <span class="badge ${b.status === 'paid' ? 'badge-paid' : 'badge-pending'}">${b.status === 'paid' ? 'PAID' : 'PENDING'}</span>
        ${billReprintHtml(b, payByBill[b.id], _esc)}
      </div>`).join('');
}

// Session 358 (TODO §265-D): a patient back with the reports keeps the SAME visit -- tell reception before it registers a new one
async function _notifyAwaitingVisit(patientId) {
  const { data } = await supabase.from('visits').select('id, awaiting_reports_since, doctor:profiles!visits_doctor_id_fkey(full_name)')
    .eq('tenant_id', tenantId).eq('patient_id', patientId).eq('status', 'awaiting_reports').eq('is_deleted', false).limit(1);
  if (_patient?.id !== patientId || !data?.length) return;
  const since = new Date(data[0].awaiting_reports_since).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
  notify(`🔬 This patient has a visit waiting for reports with Dr ${data[0].doctor?.full_name || '—'} (since ${since}). If they are back with the reports, use 🔬 Reports & Registrations → "Back with reports" — no new visit, token or fee.`, 'warning');
}

async function _selectPatient(patient, chosenCombo) {
  _dropBillPending();   // Session 399b-P
  _patient = patient;
  _notifyAwaitingVisit(patient.id);   // Session 358
  _newFamilyMember = false;
  _confirmNewDespiteName = false;
  _activeScanSessionId = null;  // Session 173: search-selected a patient — decouple from any open Reg. Queue entry
  _scanDeptOpdId = _scanDeptOpdName = null;  // Session 181: no longer that scan session's department lock either
  _newIssue = chosenCombo === null;   // "Different issue this time" = full fee (session 370 Q4)
  _feeOverride = null;
  document.getElementById('name').value = patient.name;
  document.getElementById('patient-picker').classList.remove('show');
  _hideUseMobile();

  // Populate demographics fields from saved record
  document.getElementById('f-age').value    = patient.age    || '';
  _setGender(patient.gender);
  document.getElementById('f-dob').value    = patient.date_of_birth || '';
  document.getElementById('f-blood').value  = patient.blood_group   || '';
  document.getElementById('rx-mobile').value = patient.phone || '';
  _fillKnownPatient(patient);

  // NABH — Load patient allergies
  _loadReceptionAllergies(patient.id);

  const [r1, r2, r3] = await Promise.all([
    supabase.from('visits').select('id', { count: 'exact', head: true }).eq('patient_id', patient.id),
    supabase.from('visits').select('created_at').eq('patient_id', patient.id).order('created_at', { ascending: false }).limit(1),
    supabase.from('bills').select('final_amount').eq('patient_id', patient.id).eq('tenant_id', tenantId).eq('status', 'pending')
  ]);
  if (r1.error) console.error('[selectPatient] visits count error:', r1.error);
  if (r2.error) console.error('[selectPatient] last visit error:', r2.error);
  if (r3.error) console.error('[selectPatient] bills error:', r3.error);
  const count = r1.count;
  const lastVisitRows = r2.data;
  const pendingBills  = r3.data;

  const lastVisit = lastVisitRows?.[0]?.created_at
    ? new Date(lastVisitRows[0].created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
    : '—';
  const balance = (pendingBills || []).reduce((s, b) => s + (parseFloat(b.final_amount) || 0), 0);

  document.getElementById('pt-name').textContent = patient.name;
  document.getElementById('pt-uhid').textContent = uhidOf(patient);
  // Session 353C (D11): MRD / the Super Admin always. Owner (31 Oct 2026, rehearsal): the button is ALWAYS on the card for the roles that
  // correct details (reception, MRD, the Super Admin) and is clickable; where the server rule would refuse, the click says why instead
  // of opening the form (_cpAllowed = the display copy of the server rule; the server decides again). Owner 1 Nov 2026 (item 16):
  // reception corrects ANY patient while the patient has a visit TODAY that is not yet consulted and today's consultation is not completed
  _setCorrectAllowed(canCorrectPatient(profile, patient, { openVisitToday: false }), _cpReasonFor(patient, 'no_open_visit'));
  _refreshCorrectAllowed(patient);
  document.getElementById('pt-visits').textContent = count || 0;
  document.getElementById('pt-lastvisit').textContent = lastVisit;
  // Session 401 (§782, owner 10 Dec 2026): the server lets each role read only some bills -- the label says what this total covers
  document.getElementById('pt-balance-label').textContent = pendingBalanceLabel(getCurrentProfile(), getCurrentTenant());
  document.getElementById('pt-balance').textContent = balance > 0 ? `₹${balance.toLocaleString('en-IN')}` : '₹0';
  const gLabel = genderLabel(patient.gender);   // Session 371B (§309): 'male' / 'M' both read
  document.getElementById('pt-demog').textContent =
    patient.age ? `${patient.age} yrs · ${gLabel}` : (patient.gender ? gLabel : '—');
  document.getElementById('patient-tag').classList.add('show');
  _renderPatientBills(patient.id);   // Session 327: recent bills + receipts, reprintable

  // §12a — Prakriti badge
  const pkEl = document.getElementById('pt-prakriti');
  const pkResult = patient.prakriti_data?.result;
  if (pkResult) {
    pkEl.textContent = '🌿 ' + pkResult;
    pkEl.className = 'pt-prakriti';
  } else {
    pkEl.textContent = 'Prakriti not assessed';
    pkEl.className = 'pt-prakriti none';
  }
  pkEl.style.display = 'inline-flex';

  if (patient.abha_number) {
    document.getElementById('abha').value = patient.abha_number;
    _setAbhaNote('verified', `ABHA on record: ${patient.abha_number}`);
  }
  // Session 375 (§411): the ABHA number / address on the patient card again (since 371 it sat only in the hidden ABHA tab) + a failed
  // ABDM link with Retry (§410)
  document.getElementById('pt-abha').textContent = abhaText(patient);
  _showLinkProblems(patient);
  renderPatientSittings({ supabase, container: document.getElementById('pt-proc-sittings'), patientId: patient?.id });   // Session 391 T1a-2 (read-only)
  await _loadAbhaAddressPicker(patient);

  document.getElementById('reg-fee').value = '0';
  _updateTotal();

  // ── OPD Auto-routing ─────────────────────────────────────────────────────
  // New patient (count=0)      → Screening OPD locked via _applyOpdRule
  // Returning patient (count>0) → last specialty OPD + doctor auto-filled + locked
  {
    const opdSel = document.getElementById('opd');
    const catSel = document.getElementById('visit-category');
    const hint   = document.getElementById('opd-routing-hint');
    // Session 374 (owner rehearsal 2 Nov 2026, G7): a Teleconsultation chosen BEFORE the patient is kept -- the Follow-up / OPD
    // auto-choice below applies only to an in-person visit (a tele visit is priced with the Teleconsultation fee, paid online only)
    const keepTele = catSel.value === 'teleconsultation';

    _prevOpdId      = null;
    _prevDoctorId   = null;
    _prevOpdAddress = null;
    _prevOpdName    = null;
    _prevDoctorName = null;

    if (chosenCombo) {
      // Session 196 — receptionist explicitly confirmed this exact (ABHA
      // Address, Specialty OPD, Doctor) thread with the patient from the
      // phone-search combo picker (_loadPatientCombos + _resolvePatient/
      // _renderPatientCombos) instead of the silent "single most-recent
      // visit wins" guess below.
      // Reuses the same downstream lock mechanism (_applyOpdRule's Follow-up
      // branch) as an ordinary auto-routed returning patient — just fed an
      // explicit choice. substitute_id/substitute_name (already validated
      // against staff_leaves + that specific OPD's opd_doctors by
      // _loadPatientCombos) take over from the on-leave doctor when present.
      _prevOpdId      = chosenCombo.opd_id;
      // On leave + no accepted same-OPD substitute → leave no doctor
      // pre-assigned at all (Dr. Venkatesh's explicit call) rather than
      // silently locking to a doctor who won't actually be there today.
      _prevDoctorId   = chosenCombo.on_leave ? (chosenCombo.substitute_id || null) : chosenCombo.doctor_id;
      _prevOpdAddress = chosenCombo.abha_address;
      _prevOpdName    = chosenCombo.opd_name;
      _prevDoctorName = chosenCombo.substitute_name
        ? `${chosenCombo.substitute_name} (covering for ${chosenCombo.doctor_name}, on leave)`
        : (chosenCombo.on_leave ? `${chosenCombo.doctor_name} (on leave — no substitute)` : chosenCombo.doctor_name);
      if (!keepTele) catSel.value = 'followup';
      await loadDoctors(chosenCombo.opd_id);
      await loadFees(chosenCombo.opd_id);
      _applyOpdRule(); // locks OPD + doctor to the chosen combo's values
      // Real bug caught in testing: _loadAbhaAddressPicker() (called earlier,
      // line ~830) already defaulted the "ABHA Address for this visit"
      // dropdown to patient.abha_address — the patient's current/preferred
      // address, which is NOT necessarily the one this specific combo was
      // actually seen under. Re-point it at the confirmed combo's address so
      // the visit files under the thread the receptionist just verified with
      // the patient, not silently under whatever happens to be current. Stays
      // fully editable afterward — this only changes the default, same as
      // _loadAbhaAddressPicker's own default always has been.
      if (chosenCombo.abha_address) {
        const addrSel = document.getElementById('abha-addr-select');
        if (addrSel && [...addrSel.options].some(o => o.value === chosenCombo.abha_address)) {
          addrSel.value = chosenCombo.abha_address;
          _setPendingAbhaAddress(chosenCombo.abha_address);
        }
      }
      if (hint && !keepTele) {
        hint.textContent = `↩ Follow-up · ${_prevOpdName}${_prevDoctorName ? ' · ' + _prevDoctorName : ''}`;
        hint.style.cssText = 'display:block;color:var(--green-mid);font-size:11px;margin-top:4px;font-weight:500';
      }
    } else if (chosenCombo === null) {
      // "🆕 Different issue this time" was explicitly picked from the combo
      // list — a genuinely new complaint, confirmed with the patient. Force
      // Screening regardless of visit history (unlike the count-based
      // fallback below, this never silently guesses a specialty).
      if (!keepTele) catSel.value = 'opd';
      _applyOpdRule();
      if (hint && !keepTele) {
        hint.textContent = '🔵 New complaint — routed to Screening OPD';
        hint.style.cssText = 'display:block;color:#1a6080;font-size:11px;margin-top:4px;font-weight:500';
      }
    } else if (count === 0) {
      // New patient → Screening OPD (locked)
      if (!keepTele) catSel.value = 'opd';
      _applyOpdRule();
      if (hint && !keepTele) {
        hint.textContent = '🔵 New patient — routed to Screening OPD';
        hint.style.cssText = 'display:block;color:#1a6080;font-size:11px;margin-top:4px;font-weight:500';
      }
    } else {
      // Returning patient — fetch last specialty (non-screening) visit
      let qry = supabase
        .from('visits')
        .select('opd_id, doctor_id, abha_address, opds(name)')
        .eq('patient_id', patient.id)
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false });
      if (_screeningOpdId) qry = qry.neq('opd_id', _screeningOpdId);
      const { data: prevVisits } = await qry.limit(1);
      const prev = prevVisits?.[0];

      if (prev?.opd_id) {
        // Store for _applyOpdRule to use when category = followup
        _prevOpdId      = prev.opd_id;
        _prevDoctorId   = prev.doctor_id || null;
        _prevOpdAddress = prev.abha_address || null; // which ABHA Address this specialty was actually last consulted under — lets the address dropdown detect a mismatch and re-trigger triage
        if (!keepTele) catSel.value = 'followup';
        await loadDoctors(prev.opd_id);
        await loadFees(prev.opd_id);
        _applyOpdRule(); // locks OPD + doctor to previous values
        const opdName = prev.opds?.name || Array.from(opdSel.options).find(o => o.value === prev.opd_id)?.text || 'Previous OPD';
        const docEl = document.getElementById('doctor');
        const docText = docEl.value ? (docEl.options[docEl.selectedIndex]?.text || '') : '';   // never "— choose —" as a doctor name
        // Stored so _applyOpdRule() can regenerate this same text itself on any LATER
        // call (e.g. from the Visit Category dropdown's own change listener, which
        // doesn't go through _selectPatient again) — these facts don't change across
        // category toggles, only which branch of _applyOpdRule() is showing right now.
        _prevOpdName    = opdName;
        _prevDoctorName = docText;
        if (hint && !keepTele) {
          hint.textContent = `↩ Follow-up · ${opdName}${docText ? ' · ' + docText : _prevDoctorId ? ' — the previous doctor is not on duty today: choose a doctor or leave it to the OPD queue' : ''}`;
          hint.style.cssText = 'display:block;color:var(--green-mid);font-size:11px;margin-top:4px;font-weight:500';
        }
      } else {
        // All previous visits were Screening OPD → re-route to screening
        if (!keepTele) catSel.value = 'opd';
        _applyOpdRule();
        if (hint && !keepTele) {
          hint.textContent = '🔵 Returning patient — routed to Screening OPD';
          hint.style.cssText = 'display:block;color:#1a6080;font-size:11px;margin-top:4px;font-weight:500';
        }
      }
    }
  }
  // Runs after _prevOpdAddress is actually known (set just above) — catches the
  // case where the ABHA Address dropdown's own DEFAULT selection is already a
  // mismatch, not just a later manual change (see _checkAbhaAddressMismatch).
  // Skipped when chosenCombo was explicitly provided (truthy or null) —
  // the whole point of this safety net is catching a SILENT mismatch; once
  // the receptionist has explicitly confirmed a combo (or "different issue")
  // with the patient, there's no ambiguity left for it to catch.
  if (chosenCombo === undefined) await _checkAbhaAddressMismatch();

  // Check for active package
  _activePackage = null;
  document.getElementById('pkg-card').classList.remove('show');
  document.getElementById('pkg-use-chk').checked = false;
  const today = todayLocalStr();
  const { data: pkgs } = await supabase
    .from('patient_packages')
    .select('*, packages(name,package_type,sessions_total)')
    .eq('patient_id', patient.id)
    .eq('tenant_id', tenantId)
    .eq('status', 'active')
    .lte('start_date', today)
    .gte('end_date', today)
    .order('end_date', { ascending: true })
    .limit(1);

  if (pkgs?.length) {
    _activePackage = pkgs[0];
    const pp = _activePackage;
    const remaining = pp.sessions_total - pp.sessions_used;
    const pct = Math.round(pp.sessions_used / pp.sessions_total * 100);
    const typeLabel = {panchakarma:'Panchakarma',consultation:'Consultation',wellness:'Wellness',combined:'Combined'}[pp.packages?.package_type] || '';
    document.getElementById('pkg-card-name').textContent = `📦 ${pp.packages?.name || 'Package'} · ${remaining} session${remaining!==1?'s':''} remaining`;
    document.getElementById('pkg-card-meta').textContent = `${typeLabel} · Expires ${pp.end_date} · ${pp.sessions_used}/${pp.sessions_total} used`;
    document.getElementById('pkg-sessions-fill').style.width = pct + '%';
    document.getElementById('pkg-card').classList.add('show');
  }
}

// ── ABHA Address picker — which of this patient's known addresses applies to
// THIS visit (Session 170: a patient can hold several under one ABHA Number,
// chosen per visit/specialty). Defaults to their current on-file address;
// offers every distinct address ever recorded on a past visit as an
// alternative. Creating a genuinely NEW address still goes through
// "+ Enroll" → Aadhaar OTP (ABDM requires a live transaction for that,
// there's no way around it for an already-known patient) — this picker only
// covers re-choosing among addresses that already exist.
async function _loadAbhaAddressPicker(patient) {
  if (!abdmOn()) return;   // Session 379a
  const row  = document.getElementById('abha-addr-row');
  const sel  = document.getElementById('abha-addr-select');
  const hint = document.getElementById('abha-addr-hint');
  sel.innerHTML = '';

  // Preserve a just-created-but-not-yet-saved address (e.g. "Create New ABHA" done
  // BEFORE searching for/selecting this patient — the common order, since the
  // patient isn't known yet when starting a fresh Aadhaar-OTP enrollment) instead
  // of silently discarding it. Real bug found live, Session 170: this used to
  // reset _pendingAbhaAddress unconditionally, wiping out a brand-new address the
  // moment the receptionist then selected the patient it belonged to.
  const pendingBeforeReset = _pendingAbhaAddress;
  _setPendingAbhaAddress(null);
  if (!patient?.abha_number) { row.style.display = 'none'; return; }

  // Which specialty was each past address actually used for? Most-recent visit per
  // address wins as the label — a single address CAN be reused across specialties
  // by receptionist choice, this is a memory aid for picking the right one on a
  // follow-up, not a strict guarantee. Real gap found live, Session 170: without
  // this, a receptionist had no way to tell which of several addresses belonged to
  // which specialty.
  const { data: pastVisits } = await supabase
    .from('visits')
    .select('abha_address, created_at, opds(name)')
    .eq('patient_id', patient.id)
    .not('abha_address', 'is', null)
    .order('created_at', { ascending: false });

  const specialtyFor = {};
  (pastVisits || []).forEach(v => {
    if (!(v.abha_address in specialtyFor)) specialtyFor[v.abha_address] = v.opds?.name ?? null;
  });

  const addrs = [...new Set([patient.abha_address, ...(pastVisits || []).map(v => v.abha_address)].filter(Boolean))];

  // Merge in the preserved pending address if it's genuinely new (not already
  // among this patient's known addresses) — shown as "(New)", pre-selected.
  const isNewPending = pendingBeforeReset && !addrs.includes(pendingBeforeReset);
  if (isNewPending) addrs.unshift(pendingBeforeReset);

  if (addrs.length === 0) { row.style.display = 'none'; return; }

  row.style.display = '';
  sel.innerHTML = addrs.map(a => {
    const label = (a === pendingBeforeReset && isNewPending)
      ? `${a} (New)`
      : (specialtyFor[a] ? `${a} — ${specialtyFor[a]}` : a);
    const isSelected = isNewPending ? a === pendingBeforeReset : a === patient.abha_address;
    return `<option value="${_esc(a)}"${isSelected ? ' selected' : ''}>${_esc(label)}</option>`;
  }).join('');
  _setPendingAbhaAddress(sel.value);
  hint.textContent = addrs.length > 1
    ? 'This patient has used more than one ABHA Address before — choose which applies to this visit, or use "+ Enroll" to create a new one.'
    : 'This visit\'s records will be filed under this ABHA Address. Use "+ Enroll" to create a different one if needed.';
  sel.onchange = async () => {
    _setPendingAbhaAddress(sel.value);
    await _checkAbhaAddressMismatch();
  };
}

// Symmetric to the OPD-category re-triage reminder: an ABHA Address that ISN'T
// the one the currently-locked specialty was actually consulted under signals a
// different concern this time too — re-trigger triage the same way manually
// switching Visit Category to OPD does, rather than leaving Follow-up locked to
// a specialty that no longer matches the chosen address. Only fires when we
// actually know what address the locked specialty was consulted under
// (_prevOpdAddress) — never guesses. Dr. Venkatesh's explicit request, Session
// 170. Real bug found live: this only ran from the dropdown's onchange at
// first, but the DEFAULT selection (the patient's current address) can itself
// already be a mismatch — e.g. Reyna's default is now a brand-new address that
// was never used for her locked Kayachikitsa specialty — and re-selecting an
// already-selected option fires no change event at all, so the check never ran.
// Now also called right after the dropdown's initial default is set.
async function _checkAbhaAddressMismatch() {
  const catSel = document.getElementById('visit-category');
  const sel    = document.getElementById('abha-addr-select');
  if (!_prevOpdId || !_prevOpdAddress || !sel.value) return;
  if (catSel.value === 'followup' && sel.value !== _prevOpdAddress) {
    catSel.value = 'opd';
    _applyOpdRule(); // self-loads Screening OPD's doctors/fees, no pre-load needed
  } else if (catSel.value === 'opd' && sel.value === _prevOpdAddress) {
    // Switching back to the address the specialty was actually consulted under —
    // restore Follow-up. _applyOpdRule()'s Follow-up branch only SELECTS from the
    // doctor dropdown's existing options, it doesn't load them — and switching
    // away to OPD just now replaced those options with Screening OPD's doctors.
    // Reload Kayachikitsa's (mirrors _selectPatient()'s own pattern) before
    // _applyOpdRule() tries to re-select the previous doctor, or it'd silently fail.
    await loadDoctors(_prevOpdId);
    await loadFees(_prevOpdId);
    catSel.value = 'followup';
    _applyOpdRule();
  }
}

function _showPicker(patients, phone, opts = {}) {
  _clearTag();
  const picker = document.getElementById('patient-picker');
  picker.innerHTML = patients.map(p => `
    <div class="picker-item" data-id="${p.id}">
      <div class="picker-avatar">${_esc(p.name.charAt(0).toUpperCase())}</div>
      <div>
        <div class="picker-name">${_esc(p.name)}</div>
        <div class="picker-sub">UHID: ${_esc(uhidOf(p))}${p.age ? ' · ' + _esc(String(p.age)) : ''}${genderCode(p.gender) ? ' ' + genderCode(p.gender) : ''}${p.phone && opts.showPhone ? ' · ☎ ' + _esc(String(p.phone)) : ''}</div>
      </div>
    </div>
  `).join('') + `
    <div class="picker-new" id="picker-new-btn">
      <span style="font-size:16px">➕</span>
      <span class="picker-new-label">${_esc(opts.newLabel || 'New family member with same number')}</span>
    </div>
  `;
  if (opts.header) {   // Session 371B: "N patients use this mobile — pick one" (a DOM node, never HTML text)
    const h = document.createElement('div');
    h.className = 'combo-picker-header';
    h.textContent = opts.header;
    picker.prepend(h);
  }
  picker.classList.add('show');

  picker.querySelectorAll('.picker-item').forEach(item => {
    item.addEventListener('click', async () => {
      const p = patients.find(x => x.id === item.dataset.id);
      if (!p) return;
      // Session 196: only the primary phone/name/UHID search pickers show
      // specialty history — the ABHA-number-collision and same-name-dup
      // guards (both mid-submit, after OPD/doctor/complaint are already
      // filled in) reuse this same picker purely to disambiguate WHICH
      // patient record this is, not to re-route a specialty — showing a
      // combo list there would be confusing, so they don't opt in.
      if (!opts.showCombos) { _selectPatient(p); return; }
      const existing = item.nextElementSibling;
      if (existing && existing.classList.contains('picker-combos')) {
        existing.remove(); // second click on the same person collapses it
        return;
      }
      picker.querySelectorAll('.picker-combos').forEach(el => el.remove());
      const combos = await _loadPatientCombos(p);
      if (combos.length === 0) { _selectPatient(p); return; }
      _renderPatientCombos(item, p, combos);
    });
  });

  document.getElementById('picker-new-btn').addEventListener('click', opts.onNew || _startNewFamilyMember);
}

// ── Multi-specialty history combo picker (Session 196) ──────────────────
// A returning patient may have been seen under several different specialty
// OPDs, each possibly under a different ABHA Address and doctor. Rather
// than silently guessing from the single most-recent visit (still the
// fallback when this returns zero combos — see _selectPatient's own
// count-based routing), surface every distinct combo so the receptionist
// can confirm the right one with the patient before registering. Also folds
// in live doctor-leave/substitute awareness: staff_leaves is the sole
// source of truth for "on leave today" — deliberately NOT
// opd_doctors.is_active_today, which is a separate, manually-toggled flag
// that can drift out of sync with real approved leave (Dr. Venkatesh's
// explicit call) — and a substitute is only offered once their
// covering_status is 'accepted' AND they're already assigned to that
// specific OPD's opd_doctors, so a general HR-covering arrangement never
// gets suggested as a substitute for a specialty they aren't qualified for.
async function _loadPatientCombos(patient) {
  let qry = supabase
    .from('visits')
    .select('abha_address, opd_id, doctor_id, created_at, opds(name), profiles!doctor_id(full_name)')
    .eq('patient_id', patient.id)
    .eq('tenant_id', tenantId)
    .not('opd_id', 'is', null)
    .order('created_at', { ascending: false });
  if (_screeningOpdId) qry = qry.neq('opd_id', _screeningOpdId);
  const { data: visits } = await qry;

  const seen = new Set();
  const combos = [];
  (visits || []).forEach(v => {
    const key = `${v.abha_address || ''}|${v.opd_id}|${v.doctor_id || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    combos.push({
      abha_address: v.abha_address || null,
      opd_id: v.opd_id,
      opd_name: v.opds?.name || 'OPD',
      doctor_id: v.doctor_id || null,
      doctor_name: v.profiles?.full_name || null,
      on_leave: false,
      substitute_id: null,
      substitute_name: null,
    });
  });
  if (combos.length === 0) return combos;

  const doctorIds = [...new Set(combos.map(c => c.doctor_id).filter(Boolean))];
  if (doctorIds.length) {
    const today = todayLocalStr();
    const { data: leaves } = await supabase
      .from('staff_leaves')
      .select('profile_id, covering_profile_id, covering_status, covering:profiles!covering_profile_id(full_name)')
      .eq('tenant_id', tenantId)
      .eq('status', 'approved')
      .lte('from_date', today)
      .gte('to_date', today)
      .in('profile_id', doctorIds);

    const leaveByDoctor = {};
    (leaves || []).forEach(l => { leaveByDoctor[l.profile_id] = l; });

    for (const c of combos) {
      const leave = c.doctor_id && leaveByDoctor[c.doctor_id];
      if (!leave) continue;
      c.on_leave = true;
      if (leave.covering_status === 'accepted' && leave.covering_profile_id) {
        const { data: sameOpd } = await supabase
          .from('opd_doctors')
          .select('id')
          .eq('opd_id', c.opd_id)
          .eq('doctor_id', leave.covering_profile_id)
          .maybeSingle();
        if (sameOpd) {
          c.substitute_id = leave.covering_profile_id;
          c.substitute_name = leave.covering?.full_name || null;
        }
      }
      // No valid same-OPD substitute → substitute_id/substitute_name stay
      // null; _selectPatient() reads on_leave to leave no doctor
      // pre-assigned in that case, rather than silently locking to a
      // doctor who's actually on leave (decision confirmed with Dr.
      // Venkatesh: the combo itself stays selectable either way).
    }
  }
  return combos;
}

// Renders the nested combo list under one already-picked patient in the
// phone-search picker. Clicking a specific combo continues that exact
// thread — bypasses Screening OPD via _selectPatient()'s existing
// Follow-up-lock mechanism, just fed an explicit choice instead of always
// the single most-recent visit. Clicking "Different issue" forces the
// existing re-triage-to-Screening branch regardless of history, since
// that's a genuinely new complaint. Shared by both places a combo list can
// appear: nested under a specific person in the multi-family picker
// (_showPicker), or standing in for #patient-picker entirely when the
// phone/name/UHID search already resolved to exactly one person
// (_resolvePatient) — same row markup and click-wiring either way.
function _comboRowsHtml(combos) {
  return combos.map((c, i) => {
    const addrLine = c.abha_address ? `${_esc(c.abha_address)} — ` : '';
    let doctorLine;
    if (c.on_leave && c.substitute_name) {
      doctorLine = `<span class="combo-leave">Dr. ${_esc(c.doctor_name || 'Unknown')} on leave</span> — Dr. ${_esc(c.substitute_name)} covering today`;
    } else if (c.on_leave) {
      doctorLine = `<span class="combo-leave">Dr. ${_esc(c.doctor_name || 'Unknown')} on leave today</span> — no substitute available for this OPD`;
    } else {
      doctorLine = c.doctor_name ? `Dr. ${_esc(c.doctor_name)}` : 'No doctor on record';
    }
    return `
      <div class="combo-item" data-idx="${i}">
        <div class="combo-main">${addrLine}${_esc(c.opd_name)}</div>
        <div class="combo-sub">${doctorLine}</div>
      </div>
    `;
  }).join('') + `
    <div class="combo-new-issue">
      <span style="font-size:15px">🆕</span>
      <span>Different issue this time</span>
    </div>
  `;
}

function _wireComboRows(container, patient, combos) {
  container.querySelectorAll('.combo-item').forEach(row => {
    row.addEventListener('click', () => _selectPatient(patient, combos[Number(row.dataset.idx)]));
  });
  const newIssueEl = container.querySelector('.combo-new-issue');
  if (newIssueEl) newIssueEl.addEventListener('click', () => _selectPatient(patient, null));
}

function _renderPatientCombos(afterEl, patient, combos) {
  const wrap = document.createElement('div');
  wrap.className = 'picker-combos';
  wrap.innerHTML = _comboRowsHtml(combos);
  afterEl.insertAdjacentElement('afterend', wrap);
  _wireComboRows(wrap, patient, combos);
}

// Entry point for the "phone/name/UHID search already resolved to exactly
// one person" case (the far more common one than a shared-number household)
// — used by _searchPhone/_searchName/_searchUhid instead of calling
// _selectPatient() directly, so a sole match's own specialty history still
// gets the same combo check a multi-family match already gets via
// _showPicker. Falls straight through to the unchanged default routing
// when this person has no non-Screening visit history at all.
async function _resolvePatient(patient) {
  const combos = await _loadPatientCombos(patient);
  if (combos.length === 0) { await _selectPatient(patient); return; }
  _clearTag(); // matches _showPicker's own reset before showing anything in #patient-picker
  const picker = document.getElementById('patient-picker');
  picker.innerHTML = `<div class="combo-picker-header">${_esc(patient.name)} — which visit is this?</div>` + _comboRowsHtml(combos);
  picker.classList.add('show');
  _wireComboRows(picker, patient, combos);
}

function _startNewFamilyMember() {
  _newFamilyMember = true;
  _dropBillPending();   // Session 399b-P
  _patient = null;
  _clearReceptionAllergies();   // Session 399b-P (T1): a new family member is a new patient -- never the previous one's allergies
  _activeScanSessionId = null;  // Session 173: switching patient — decouple from any open Reg. Queue entry
  _scanDeptOpdId = _scanDeptOpdName = null;  // Session 181: no longer that scan session's department lock either
  document.getElementById('patient-picker').classList.remove('show');
  document.getElementById('patient-tag').classList.remove('show');
  document.getElementById('name').value = '';
  _unlockDetails();
  const shared = normaliseMobile(_findEl.value) || normaliseMobile(document.getElementById('rx-mobile').value);
  document.getElementById('rx-mobile').value = shared;
  document.getElementById('name').focus();
  const opdId = document.getElementById('opd').value;
  if (opdId) loadFees(opdId);
}

document.getElementById('btn-diff-family').addEventListener('click', _startNewFamilyMember);

// Session 353C (TODO §216, D11): "Correct patient details" -- the only way to change a recorded name / phone / demographics
let _cpAllowed = false, _cpWhyNot = '';
const _cpRoles = () => profile.role === 'super_admin' || [profile.role, profile.secondary_role].some(r => r === 'mrd_staff' || r === 'receptionist');
function _cpReasonFor(patient, why) {
  if (patient?.is_unidentified) return "An unidentified patient's details are corrected only by Medical Records (MRD) or the Super Admin, with a reason.";
  if (why === 'completed') return "Today's consultation is completed — only Medical Records (MRD) or the Super Admin can correct this patient's details now, with a reason.";
  return "Reception corrects a patient's details only while the patient has a visit today that is not yet consulted — register today's visit first. Otherwise ask Medical Records (MRD) or the Super Admin.";
}
// today's visits of the patient (Asia/Kolkata day): completed / awaiting reports (not lab-only, not the Screening OPD) = the consultation
// is done; waiting / in progress (an OPD attendance) = a visit not yet consulted -- the same test as the server's correct_patient_details
function _refreshCorrectAllowed(patient) {
  supabase.from('visits').select('status, visit_category, opd_id').eq('tenant_id', tenantId).eq('patient_id', patient.id).eq('is_deleted', false)
    .gte('created_at', new Date(istDayStartUTC(todayISTStr())).toISOString())
    .then(({ data }) => {
      if (_patient?.id !== patient.id || !Array.isArray(data)) return;
      const notLab = data.filter(v => isOpdAttendance(v.visit_category || 'opd'));   // Session 409g (U8): the server's one rule
      const completed = notLab.some(v => ['completed', 'awaiting_reports'].includes(v.status) && !(_screeningOpdId && v.opd_id === _screeningOpdId));
      const open = notLab.some(v => ['waiting', 'in_progress'].includes(v.status));
      _setCorrectAllowed(canCorrectPatient(profile, patient, { consultationCompleted: completed, openVisitToday: open }),
        _cpReasonFor(patient, completed ? 'completed' : 'no_open_visit'));
    });
}
function _setCorrectAllowed(allowed, why) {
  const cp = document.getElementById('btn-correct-patient');
  _cpAllowed = !!allowed; _cpWhyNot = why || '';
  cp.hidden = !_cpRoles();
  cp.classList.toggle('cpd-locked', !_cpAllowed);
  cp.setAttribute('aria-describedby', 'rx-known-who');
  cp.title = _cpAllowed ? 'Correct a recorded detail (a reason is required)' : _cpWhyNot;
  cp.dataset.allowed = String(_cpAllowed);
}
// The info line in ② carries the same button (shown exactly when the patient card's button is shown) -- owner 31 Oct 2026
{
  const cp = document.getElementById('btn-correct-patient'), kb = document.getElementById('rx-known-correct'), who = document.getElementById('rx-known-who');
  const mirror = () => { kb.hidden = cp.hidden; kb.classList.toggle('cpd-locked', cp.dataset.allowed !== 'true'); who.hidden = cp.dataset.allowed === 'true'; };
  new MutationObserver(mirror).observe(cp, { attributes: true, attributeFilter: ['hidden', 'data-allowed'] });
  mirror();
  kb.addEventListener('click', () => cp.click());
}
document.getElementById('btn-correct-patient').addEventListener('click', async () => {
  if (!_patient?.id) return;
  if (!_cpAllowed) { _alert('info', _cpWhyNot); return; }
  const { data: row, error } = await supabase.from('patients')
    .select('id, uhid, name, phone, gender, date_of_birth, age, blood_group, address, address_line, address_town, address_district, address_state, address_pin, no_mobile, no_mobile_reason, has_allergies, abha_number, abha_address, created_at')
    .eq('id', _patient.id).single();
  if (error || !row) { _alert('error', safeErrorMessage(error, 'Could not load the patient.')); return; }
  openCorrectPatientDetails({
    supabase, patient: row, uhidText: uhidOf(row), notify,
    onSaved: saved => {
      Object.assign(_patient, saved);
      document.getElementById('pt-name').textContent = _patient.name;
      if ('name' in saved) document.getElementById('name').value = _patient.name;
      if ('phone' in saved) document.getElementById('rx-mobile').value = _patient.phone || '';
      if ('age' in saved) document.getElementById('f-age').value = _patient.age ?? '';
      if ('gender' in saved) _setGender(_patient.gender);
      if ('date_of_birth' in saved) document.getElementById('f-dob').value = _patient.date_of_birth || '';
      if ('blood_group' in saved) document.getElementById('f-blood').value = _patient.blood_group || '';
      _fillKnownPatient(_patient);
      const gLabel = genderLabel(_patient.gender);
      document.getElementById('pt-demog').textContent = _patient.age ? `${_patient.age} yrs · ${gLabel}` : (_patient.gender ? gLabel : '—');
    },
  });
});

window.togglePkgUse = function() {
  const checked = document.getElementById('pkg-use-chk').checked;
  if (checked) {
    document.getElementById('reg-fee').value = '0';
    document.getElementById('fee').value = '0';
    _updateTotal();
  }
  if (_opdGst) _refreshGstTotal();   // GST preview depends on the package tick both ways
};

window._copyToClipboard = function(el, text) {
  navigator.clipboard.writeText(text).then(() => { el.textContent = '✓ Copied!'; });
};

function _clearTag() {
  _dropBillPending();   // Session 399b-P: the form moves on -- a saved visit still without a bill is named, then let go
  _patient = null;
  _clearReceptionAllergies();   // Session 399b-P (T1): no patient on the form = no allergy panel, nothing to save to
  _activePackage = null;
  _newFamilyMember = false;
  _confirmNewDespiteName = false;
  _activeScanSessionId = null;  // Session 173: no longer registering whichever Reg. Queue entry (if any) was open
  _scanDeptOpdId = _scanDeptOpdName = null;  // Session 181: no longer that scan session's department lock either
  document.getElementById('patient-tag').classList.remove('show');
  const _ptb = document.getElementById('pt-bills'); if (_ptb) _ptb.innerHTML = '';
  document.getElementById('pkg-card').classList.remove('show');
  document.getElementById('pkg-use-chk').checked = false;
  document.getElementById('patient-picker').classList.remove('show');
  document.getElementById('pt-prakriti').style.display = 'none';
  document.getElementById('pt-abha').textContent = 'No ABHA';   // Session 375 (§411)
  document.getElementById('pt-abdm-link').hidden = true;
  document.getElementById('abha').value = '';
  document.getElementById('abha-addr-row').style.display = 'none';
  _setPendingAbhaAddress(null);
  document.getElementById('f-age').value    = '';
  _setGender('');
  document.getElementById('f-dob').value    = '';
  document.getElementById('f-blood').value  = '';
  _unlockDetails();
  _newIssue = false;
  _feeOverride = null;
  _referralId = null;
  document.getElementById('rx-override').hidden = true;
  _prevOpdId      = null;
  _prevDoctorId   = null;
  _prevOpdAddress = null;
  _prevOpdName    = null;
  _prevDoctorName = null;
  document.getElementById('opd-routing-hint').style.display = 'none';
  document.getElementById('doctor').disabled = false;
  _applyOpdRule(); // resets OPD to Screening OPD (locked)
  _clearAbhaNote();
}

// ══ Session 371B (plan session 370 Part C / D1a): the patient-details form, the ABHA marks, the layout ══════════════════════

// Gender is stored as M / F / O (B3); the chips and the hidden #f-gender always agree
function _setGender(v) {
  const c = genderCode(v) || '';
  document.getElementById('f-gender').value = c;
  document.querySelectorAll('input[name="rx-gender"]').forEach(r => { r.checked = r.value === c; });
}
const _val = id => (document.getElementById(id)?.value || '').trim();
// What reception typed in ② (a picker's reset clears the details; reception's explicit "new person" choice restores them)
function _snapshotDetails() {
  const o = {};
  [..._DETAIL_INPUTS, 'f-blood', 'f-gender', 'rx-no-mobile-reason', 'abha'].forEach(id => { o[id] = document.getElementById(id)?.value ?? ''; });
  o.noMobile = document.getElementById('rx-no-mobile').checked;
  return o;
}
function _restoreDetails(o) {
  _unlockDetails();
  Object.entries(o).forEach(([id, v]) => { if (id !== 'noMobile' && id !== 'f-gender') { const e = document.getElementById(id); if (e) e.value = v; } });
  _setGender(o['f-gender']);
  const nm = document.getElementById('rx-no-mobile');
  nm.checked = !!o.noMobile;
  nm.dispatchEvent(new Event('change'));
  if (o.noMobile) document.getElementById('rx-no-mobile-reason').value = o['rx-no-mobile-reason'];
}
function _addressValues() {
  return { line: _val('rx-addr-line'), town: _val('rx-addr-town'), district: _val('rx-addr-district'), state: _val('rx-addr-state'), pin: _val('rx-addr-pin') };
}
const _ADDR = { address_line: 'rx-addr-line', address_town: 'rx-addr-town', address_district: 'rx-addr-district', address_state: 'rx-addr-state', address_pin: 'rx-addr-pin' };
const _DETAIL_INPUTS = ['name', 'rx-mobile', 'f-age', 'f-dob', ...Object.values(_ADDR)];

// A new patient: every detail editable, address town / district required (B5 / B6)
function _unlockDetails() {
  _DETAIL_INPUTS.forEach(id => { const e = document.getElementById(id); if (e) { e.readOnly = false; clearFieldError(e); } });
  Object.values(_ADDR).forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('f-blood').disabled = false;
  document.querySelectorAll('input[name="rx-gender"]').forEach(r => { r.disabled = false; });
  const nm = document.getElementById('rx-no-mobile');
  nm.disabled = false; nm.checked = false;
  document.getElementById('rx-no-mobile-wrap').hidden = true;
  document.getElementById('rx-no-mobile-reason').value = '';
  document.getElementById('rx-mobile').disabled = false;
  document.getElementById('rx-known-note').hidden = true;
  document.getElementById('rx-addr-note').textContent = '';
  document.querySelectorAll('[data-addr-req]').forEach(e => { e.hidden = false; });
}

// A known patient: the recorded details are shown read-only (they change only through ✎ Correct patient details -- 353C); a BLANK
// detail may be filled here (the server decides: reception on the registration day, MRD later)
async function _fillKnownPatient(patient) {
  const { data } = await supabase.from('patients')
    .select('address, address_line, address_town, address_district, address_state, address_pin, no_mobile, no_mobile_reason')
    .eq('id', patient.id).maybeSingle();
  if (_patient?.id !== patient.id) return;
  if (data) Object.assign(patient, data);
  const lock = (id, has) => { const e = document.getElementById(id); if (e) e.readOnly = !!has; };
  lock('name', true);
  lock('rx-mobile', !!patient.phone);
  lock('f-age', patient.age != null);
  lock('f-dob', !!patient.date_of_birth);
  document.getElementById('f-blood').disabled = !!patient.blood_group;
  document.querySelectorAll('input[name="rx-gender"]').forEach(r => { r.disabled = !!genderCode(patient.gender); });
  for (const [col, id] of Object.entries(_ADDR)) { document.getElementById(id).value = patient[col] || ''; lock(id, !!patient[col]); }
  const nm = document.getElementById('rx-no-mobile');
  nm.checked = !!patient.no_mobile; nm.disabled = true;
  document.getElementById('rx-no-mobile-wrap').hidden = true;
  document.getElementById('rx-known-note').hidden = false;
  document.querySelectorAll('[data-addr-req]').forEach(e => { e.hidden = true; });
  const parts = Object.keys(_ADDR).some(c => patient[c]);
  document.getElementById('rx-addr-note').textContent = !parts && patient.address ? `Recorded address: ${patient.address}` : '';
}

function _fillNoMobileReasons() {
  const sel = document.getElementById('rx-no-mobile-reason');
  const cur = sel.value;
  const emergency = document.getElementById('visit-category').value === 'emergency';
  sel.replaceChildren(new Option('— choose —', ''));
  (emergency ? [NO_MOBILE_EMERGENCY, ...NO_MOBILE_REASONS] : NO_MOBILE_REASONS).forEach(r => sel.append(new Option(r, r)));
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
}

function _initDetailsForm() {
  _fillNoMobileReasons();
  document.getElementById('visit-category').addEventListener('change', _fillNoMobileReasons);
  const nm = document.getElementById('rx-no-mobile');
  nm.addEventListener('change', () => {
    document.getElementById('rx-no-mobile-wrap').hidden = !nm.checked;
    const mob = document.getElementById('rx-mobile');
    mob.disabled = nm.checked;
    if (nm.checked) { mob.value = ''; clearFieldError(mob); }
  });
  document.querySelectorAll('input[name="rx-gender"]').forEach(r => r.addEventListener('change', () => {
    if (!r.checked) return;
    document.getElementById('f-gender').value = r.value;
    clearFieldError(document.getElementById('rx-gender-group'));
    _checkAbhaEdit();
  }));
  [..._DETAIL_INPUTS, 'complaint', 'rx-no-mobile-reason', 'appt-date', 'appt-time'].forEach(id => {
    const e = document.getElementById(id);
    e?.addEventListener('input', () => { clearFieldError(e); _checkAbhaEdit(); });
    e?.addEventListener('change', () => { clearFieldError(e); _checkAbhaEdit(); });
  });
  // the registration tabs: (A) ABHA / ABDM and (R) Walk-in
  const tabs = [['rx-ltab-abha', 'rx-tab-abha'], ['rx-ltab-form', 'rx-tab-form']];
  const pick = which => tabs.forEach(([t, p]) => {
    const on = t === which;
    document.getElementById(t).setAttribute('aria-selected', String(on));
    document.getElementById(t).tabIndex = on ? 0 : -1;
    document.getElementById(p).hidden = !on;
  });
  tabs.forEach(([t]) => {
    const el = document.getElementById(t);
    el.addEventListener('click', () => pick(t));
    el.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const other = tabs.find(([x]) => x !== t)[0];
      pick(other); document.getElementById(other).focus();
    });
  });
  window._rxPickRegTab = key => pick(key === 'abha' ? 'rx-ltab-abha' : 'rx-ltab-form');
  document.getElementById('rx-abha-continue').addEventListener('click', () => { pick('rx-ltab-form'); document.getElementById('name').focus(); });
  pick('rx-ltab-form');
}

// ── "from ABHA" marks (E5: editing is allowed, with a warning) ──
const _abhaVals = {};
function _markFromAbha(id, value) {
  _abhaVals[id] = String(value ?? '');
  const key = id.startsWith('rx-addr-') ? 'rx-addr' : id;
  document.querySelectorAll(`[data-abha-for="${key}"]`).forEach(b => { b.hidden = false; });
}
function _clearAbhaMarks() {
  Object.keys(_abhaVals).forEach(k => delete _abhaVals[k]);
  document.querySelectorAll('[data-abha-for]').forEach(b => { b.hidden = true; });
  document.getElementById('rx-abha-edit-warn').hidden = true;
  const f = document.getElementById('rx-abha-found'); f.hidden = true; f.replaceChildren();
}
function _checkAbhaEdit() {
  const changed = Object.entries(_abhaVals).some(([id, v]) => (document.getElementById(id)?.value || '').trim() !== v.trim());
  document.getElementById('rx-abha-edit-warn').hidden = !changed;
}

async function _afterAbhaProfile(prof, abhaNumber, { name, mobile, postal, district, state, pin }) {
  await new Promise(r => setTimeout(r, 0));   // the verify flows fill the name right after the profile card
  if (name && _val('name') === name.trim()) _markFromAbha('name', name.trim());
  if (_val('f-dob') && (prof?.dob || prof?.dateOfBirth || prof?.yearOfBirth)) _markFromAbha('f-dob', _val('f-dob'));
  if (genderCode(prof?.gender) && _val('f-gender') === genderCode(prof?.gender)) _markFromAbha('f-gender', _val('f-gender'));
  if (!_patient) {   // a NEW patient only -- a known patient's record is never overwritten from ABHA here
    const m = normaliseMobile(mobile);
    if (m && !_val('rx-mobile')) { document.getElementById('rx-mobile').value = m; _markFromAbha('rx-mobile', m); }
    const fill = (id, v) => { const s = String(v || '').trim(); if (s && !_val(id)) { document.getElementById(id).value = s; _markFromAbha(id, s); } };
    fill('rx-addr-line', postal); fill('rx-addr-district', district); fill('rx-addr-state', state);
    if (/^[1-9]\d{5}$/.test(String(pin || '').trim())) fill('rx-addr-pin', String(pin).trim());
  }
  await _abhaLookup(prof, abhaNumber, normaliseMobile(mobile), name);
}

// "Already registered here" (E4): ABHA number first, then mobile + the first 3 letters of the name + the birth year. Lists every
// match for reception to open -- never an automatic merge, never a silent pick.
async function _abhaLookup(prof, abhaNumber, mobile, name) {
  const box = document.getElementById('rx-abha-found');
  if (_patient) { box.hidden = true; return; }
  const cols = 'id, uhid, name, abha_number, abha_address, age, gender, date_of_birth, blood_group, phone, prakriti_data, prakriti_assessed_at, created_at, is_unidentified';
  const d = String(abhaNumber || '').replace(/\D/g, '');
  let found = [];
  if (d.length === 14) {
    const hy = d.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4');
    const { data } = await supabase.from('patients').select(cols).eq('tenant_id', tenantId).or(`abha_number.eq.${d},abha_number.eq.${hy}`).limit(5);
    found = data || [];
  }
  if (!found.length && mobile && name) {
    const { data } = await supabase.from('patients').select(cols).eq('tenant_id', tenantId).like('phone', `%${mobile}`).ilike('name', `${name.trim().slice(0, 3)}%`).limit(8);
    const y = String(prof?.yearOfBirth || (prof?.dob || prof?.dateOfBirth || '').split('-').find(x => x.length === 4) || '');
    found = (data || []).filter(p => !y || !p.date_of_birth || String(p.date_of_birth).slice(0, 4) === y);
  }
  if (_patient) { box.hidden = true; return; }
  box.replaceChildren();
  if (!found.length) { box.hidden = true; return; }
  const t = document.createElement('div');
  const b = document.createElement('strong');
  b.textContent = found.length > 1 ? `${found.length} records here may be this person` : 'Already registered here';
  t.append(b, document.createTextNode(' — open the record as a follow-up (no duplicate is created; nothing is merged).'));
  box.append(t);
  found.forEach(p => {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'rx-btn';
    btn.textContent = `Open ${uhidOf(p)} · ${p.name}${p.age ? ' · ' + p.age : ''}${p.gender ? ' ' + genderCode(p.gender) : ''}`;
    btn.addEventListener('click', async () => {
      window._rxPickRegTab('form');
      _findEl.value = uhidOf(p);
      await _resolvePatient(p);
      box.hidden = true;
    });
    box.append(btn);
  });
  box.hidden = false;
}

// Bring the registration pane into view on a chosen tab
function _showRegistration(tab) {
  if (_pane === 'work') _setPane('both');
  window._rxPickRegTab?.(tab);
  document.getElementById('rx-reg-pane')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── Layout: panes + the work-pane tabs (B9) ──
let _pane = 'both', _ownPrefs = null, _hospitalTabs = null, _tabs = null, _group = null, _prefsWarned = false;
// owner (31 Oct 2026, rehearsal): Patients = Queue · Appointments · Incomplete registrations; Billing = Visits & Bills · Lab bills ·
// Admission billing · Discharge billing (Visits & Bills is no longer a group of its own -- the 'vbsearch' key stays valid in saved
// arrangements and is simply not offered)
const _GROUP_SUBS = { patients: ['tab-queue', 'tab-appts', 'tab-incomplete'], billing: ['tab-vbsearch', 'tab-labbills', 'tab-procbills', 'tab-admbill', 'tab-disbill'],
  admissions: ['tab-admreq'], reports: ['tab-pending'], regqueue: ['tab-regqueue'], pkplans: ['tab-pkplans'] };
// a sub-tab this person can use right now (Visits & Bills only for the reprint roles; a lab-bills-only cashier: Lab Bills only)
const _subShown = id => { const b = document.getElementById(id); return !!b && b.style.display !== 'none' && (!_labBillsOnly || id === 'tab-labbills' || id === 'tab-procbills'); };
const _lastSub = {};
const _num = id => parseInt((document.getElementById(id)?.textContent || '').replace(/\D/g, ''), 10) || 0;
const _groupCount = { patients: () => _num('queue-count') + _num('incomplete-count'), billing: () => _num('labbills-count') + _num('procbills-count'), admissions: () => _num('admreq-count'),
  reports: () => _num('pending-count'), regqueue: () => _num('regqueue-count'), pkplans: () => _num('pkplans-count'), vbsearch: () => 0 };
function _availableGroups() {
  if (_labBillsOnly) return ['billing'];
  return Object.keys(_GROUP_SUBS).filter(k => k === 'regqueue' ? profile.role === 'receptionist' : true);
}
let _paneSaveTimer = null;
function _setPane(p, save = true) {
  _pane = _labBillsOnly ? 'work' : normalisePane(p);
  document.getElementById('rx-layout').dataset.pane = _pane;
  document.querySelectorAll('.rx-layout-btn').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.pane === _pane)));
  const back = document.getElementById('rx-back-both');   // D3 (spec §2.2): Today's work full -> "← Back to side by side"
  if (back) back.hidden = _pane !== 'work' || _labBillsOnly;
  if (!save || _labBillsOnly) return;
  clearTimeout(_paneSaveTimer);
  _paneSaveTimer = setTimeout(async () => {
    const prefs = { ...(_ownPrefs || {}), pane: _pane };
    const { error } = await saveOwnPrefs(supabase, prefs);
    if (!error) { _ownPrefs = prefs; return; }
    if (!_prefsWarned) { _prefsWarned = true; _alert('warning', safeErrorMessage(error, 'Your layout choice could not be remembered (it stays for now).')); }
  }, 600);
}
function _renderWorkTabs() {
  const avail = _availableGroups();
  const { bar, more } = splitTabs(_tabs, avail);
  const barEl = document.getElementById('rx-wtab-bar');
  barEl.replaceChildren();
  for (const k of bar) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'rx-wtab'; b.dataset.group = k;
    b.setAttribute('aria-pressed', String(k === _group));
    b.append(document.createTextNode(TAB_LABEL[k] + ' '));
    const c = document.createElement('span'); c.className = 'rx-cnt'; c.dataset.cnt = k;
    b.append(c);
    b.addEventListener('click', () => _openGroup(k));
    barEl.append(b);
  }
  const menu = document.getElementById('rx-more-menu');
  menu.replaceChildren();
  for (const k of more) {
    const it = document.createElement('button');
    it.type = 'button'; it.className = 'rx-more-item'; it.setAttribute('role', 'menuitem'); it.dataset.group = k;
    const l = document.createElement('span'); l.textContent = TAB_LABEL[k];
    const c = document.createElement('span'); c.className = 'rx-cnt'; c.dataset.cnt = k;
    it.append(l, c);
    it.addEventListener('click', () => { _closeMore(); _openGroup(k); });
    menu.append(it);
  }
  const shift = document.createElement('a');
  shift.className = 'rx-more-item'; shift.setAttribute('role', 'menuitem'); shift.href = 'shift-close.html'; shift.textContent = '🤝 Close my shift';
  menu.append(shift);
  document.getElementById('rx-more-btn').hidden = _labBillsOnly;
  _refreshCounts();
  _d3RenderMenu();
}
function _openGroup(k) {
  _group = k;
  const subs = (_GROUP_SUBS[k] || []).filter(_subShown);
  document.querySelectorAll('#rx-subs .rx-sub').forEach(b => b.classList.toggle('rx-sub-off', !subs.includes(b.id)));
  document.getElementById('rx-subs').hidden = subs.length < 2;
  document.querySelectorAll('#rx-wtab-bar .rx-wtab').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.group === k)));
  const inMore = !document.querySelector(`#rx-wtab-bar [data-group="${k}"]`);
  document.getElementById('rx-more-btn').setAttribute('aria-pressed', String(inMore));
  document.getElementById(_lastSub[k] || subs[0])?.click();
}
function _refreshCounts() {
  const avail = _availableGroups();
  const { more } = splitTabs(_tabs, avail);
  document.querySelectorAll('[data-cnt]').forEach(c => { const n = _groupCount[c.dataset.cnt]?.() || 0; c.textContent = n ? String(n) : '';
    c.classList.toggle('rx-cnt-red', c.dataset.cnt === 'billing' && _num('procbills-count') > 0); });   // 386d-1 L6: OPD procedures to collect
  const mc = more.reduce((s, k) => s + (_groupCount[k]?.() || 0), 0);
  const moreCnt = document.getElementById('rx-more-cnt');
  moreCnt.textContent = mc ? String(mc) : '';
  moreCnt.classList.toggle('rx-cnt-alert', more.includes('regqueue') && _groupCount.regqueue() > 0);
  document.getElementById('rx-more-btn').setAttribute('aria-label', `More${mc ? `, ${mc} waiting` : ''}`);
  const q = _num('queue-count'), b = _num('labbills-count') + _num('procbills-count'), a = _num('admreq-count');   // 386d-1 L6: + OPD procedures
  document.getElementById('rx-cnt-bills').textContent = b;
  document.getElementById('rx-cnt-adm').textContent = a;
  void q; void a;
  _d3Counts();
}
// ── D3 Reception menu (spec §2.2, owner note rx; coverage part 1a) ──
// Registration · the arranged groups (Patients · Billing · Admissions · Lab Reports by default) · More (the un-pinned ones) · footer.
// mode: 'side' = the right pane (keeps side by side) | 'full' = Today's work full + "← Back to side by side"
const RX_ITEMS = [
  { key: 'queue', group: 'patients', sub: 'tab-queue', mode: 'side', label: 'Queue', icon: '🕐' },
  { key: 'appts', group: 'patients', sub: 'tab-appts', mode: 'side', label: 'Appointments', icon: '📅' },
  { key: 'incomplete', group: 'patients', sub: 'tab-incomplete', mode: 'side', label: 'Incomplete registrations', icon: '⚠' },
  { key: 'vbsearch', group: 'billing', sub: 'tab-vbsearch', mode: 'full', label: 'Visits & Bills', icon: '🔎' },
  { key: 'labbills', group: 'billing', sub: 'tab-labbills', mode: 'side', label: 'Lab & Imaging Bills', icon: '💰' },
  { key: 'procbills', group: 'billing', sub: 'tab-procbills', mode: 'full', label: 'Procedures', icon: '🩹' },
  { key: 'admreq', group: 'admissions', sub: 'tab-admreq', mode: 'full', label: 'Admission Requests', icon: '🛏️' },
  { key: 'pending', group: 'reports', sub: 'tab-pending', mode: 'side', label: 'Waiting for reports', icon: '🔬' },
  { key: 'regqueue', group: 'regqueue', sub: 'tab-regqueue', mode: 'side', label: 'ABHA Req. Queue', icon: '📋' },
  { key: 'pkplans', group: 'pkplans', sub: 'tab-pkplans', mode: 'full', label: 'PK Care Plans', icon: '🌸' },
];
// Admission / Discharge billing = IPD in a NEW tab (spec §2.2, fixes T45)
const RX_LINKS = [
  { key: 'admbill', label: 'Admission billing', icon: '🛏️', href: 'ipd.html', newTab: true, external: true },
  { key: 'disbill', label: 'Discharge billing', icon: '🧾', href: 'ipd.html', newTab: true, external: true },
];
const RX_ITEM = Object.fromEntries(RX_ITEMS.map(i => [i.key, i]));
const RX_GROUP_ITEMS = { patients: ['queue', 'appts', 'incomplete'], billing: ['vbsearch', 'labbills', 'procbills', 'admbill', 'disbill'],
  admissions: ['admreq'], reports: ['pending'], regqueue: ['regqueue'], pkplans: ['pkplans'] };
// the count each item carries = the count its own list writes (the old rail's queue / bills / admissions counts included, R161)
const RX_COUNT = { queue: 'queue-count', appts: 'appt-count', incomplete: 'incomplete-count', labbills: 'labbills-count', procbills: 'procbills-count',
  admreq: 'admreq-count', pending: 'pending-count', regqueue: 'regqueue-count', pkplans: 'pkplans-count' };
let _d3Active = 'queue';
function _d3Item(k) {
  // Admission / Discharge billing = IPD in a NEW tab (spec §2.2, fixes T45); not for a Lab-bills-only cashier (R4)
  const link = RX_LINKS.find(l => l.key === k);
  if (link) return _labBillsOnly ? null : link;   // not for a Lab-bills-only cashier (R4)
  const d = RX_ITEM[k];
  return d && _subShown(d.sub) ? { key: k, label: d.label, icon: d.icon } : null;
}
function _d3RenderMenu() {
  const menu = document.getElementById('d3-menu');
  if (!menu) return;
  const { bar, more } = splitTabs(_tabs, _availableGroups());
  const groups = [];
  if (!_labBillsOnly) groups.push({ label: 'Registration', items: [{ key: 'new-visit', label: 'New patient visit', icon: '➕' },
    { key: 'abha', label: 'ABHA / ABDM', icon: '🪪', soon: abdmOn() ? null : 'soon' }] });
  for (const g of bar) if (RX_GROUP_ITEMS[g]) groups.push({ label: TAB_LABEL[g], items: RX_GROUP_ITEMS[g].map(_d3Item).filter(Boolean) });
  const moreItems = more.flatMap(g => (RX_GROUP_ITEMS[g] || []).map(_d3Item)).filter(Boolean);
  if (moreItems.length) groups.push({ label: 'More', items: moreItems });
  renderD3Menu(menu, groups, { activeKey: _d3Active, label: 'Reception menu',
    // R6 / R7 / R14 / R15: the duty line ("● On duty" / Active duty + Switch duty / Go On / End) at the top; R16 Close my shift in the footer
    statusNodes: [document.getElementById('active-duty-bar'), document.getElementById('reg-duty-row')],
    footerNodes: [document.getElementById('tab-shiftclose')],
    footer: _labBillsOnly ? [] : [{ key: 'arrange', label: 'Arrange this menu', icon: '⚙' }] });
  _d3Counts();
}
function _d3Counts() {
  if (!document.querySelector('#d3-menu [data-d3-item]')) return;
  for (const [k, id] of Object.entries(RX_COUNT)) if (document.getElementById(id)) setD3Count(k, _num(id));
}
window.d3MenuToggle = d3MenuToggle;
// the menu changes only Today's work: it NEVER resets the registration form (a page check types into the form, clicks every item, re-reads it)
window.d3Go = function (key) {
  if (key === 'arrange') { document.getElementById('rx-arrange-btn')?.click(); return; }
  if (key === 'new-visit') {   // bring the form back (Registration full when that is the saved choice), focus Find patient
    if (_pane === 'work') _setPane(_ownPrefs?.pane === 'form' ? 'form' : 'both', false);
    window._rxPickRegTab?.('form');
    document.getElementById('rx-find')?.focus();
    _d3Active = key; setD3Active(key); return;
  }
  if (key === 'abha') { _showRegistration('abha'); _d3Active = key; setD3Active(key); return; }
  const d = RX_ITEM[key];
  if (!d || !_subShown(d.sub)) return;
  const { group, sub, mode } = d;
  if (mode === 'full') _setPane('work', false);
  else if (_pane === 'form') _setPane('both', false);
  if (_group !== group) { _lastSub[group] = sub; _openGroup(group); } else document.getElementById(sub)?.click();
  _d3Active = key; setD3Active(key);
};
window.rxBackBoth = () => _setPane('both');

function _closeMore() {
  document.getElementById('rx-more-menu').hidden = true;
  document.getElementById('rx-more-btn').setAttribute('aria-expanded', 'false');
}
async function _initLayout() {
  const prefs = _labBillsOnly ? { own: null, hospital: null } : await loadPrefs({ supabase, tenantId });
  _ownPrefs = prefs.own; _hospitalTabs = prefs.hospital;
  _tabs = effectiveTabs(_ownPrefs?.tabs, _hospitalTabs);
  _setPane(_ownPrefs?.pane || 'both', false);
  document.querySelectorAll('.rx-layout-btn').forEach(b => b.addEventListener('click', () => _setPane(b.dataset.pane)));
  document.querySelectorAll('#rx-subs .rx-sub').forEach(b => b.addEventListener('click', () => {
    const g = Object.keys(_GROUP_SUBS).find(k => _GROUP_SUBS[k].includes(b.id));
    if (g) _lastSub[g] = b.id;
    const mk = RX_ITEMS.find(i => i.sub === b.id)?.key;
    if (mk) { _d3Active = mk; setD3Active(mk); }
    document.querySelectorAll('#rx-subs .rx-sub').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  }));
  const moreBtn = document.getElementById('rx-more-btn');
  moreBtn.addEventListener('click', e => {
    e.stopPropagation();
    const menu = document.getElementById('rx-more-menu');
    const open = menu.hidden;
    menu.hidden = !open;
    moreBtn.setAttribute('aria-expanded', String(open));
    if (open) { menu.style.left = `${moreBtn.offsetLeft}px`; menu.querySelector('.rx-more-item')?.focus(); }
  });
  document.getElementById('rx-more-menu').addEventListener('keydown', e => {
    const items = [...document.querySelectorAll('#rx-more-menu .rx-more-item')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { _closeMore(); moreBtn.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
  });
  document.addEventListener('click', e => { if (!e.target.closest('#rx-more-menu') && e.target !== moreBtn) _closeMore(); });
  const gear = document.getElementById('rx-arrange-btn');
  gear.addEventListener('click', () => openArrangeDialog({
    supabase, current: _tabs, available: _availableGroups(), hospital: _hospitalTabs, ownPrefs: _ownPrefs, notify, errorText: safeErrorMessage,
    canSetHospital: [profile.role, profile.secondary_role].includes('super_admin'), returnFocus: gear,
    onApply: (tabs, p) => { _tabs = tabs; _ownPrefs = p; _renderWorkTabs(); _openGroup(_availableGroups().includes(_group) ? _group : splitTabs(_tabs, _availableGroups()).bar[0]); },
  }));
  _renderWorkTabs();
  const obs = new MutationObserver(_refreshCounts);
  ['queue-count', 'appt-count', 'labbills-count', 'procbills-count', 'regqueue-count', 'admreq-count', 'pkplans-count', 'pending-count', 'incomplete-count']
    .forEach(id => { const e = document.getElementById(id); if (e) obs.observe(e, { childList: true, characterData: true, subtree: true }); });
  _openGroup(_labBillsOnly ? 'billing' : splitTabs(_tabs, _availableGroups()).bar[0]);
  // Session 386d-1 (L6 / L10): the 🔔 "OPD procedure ordered" link opens reception.html#procbills = Billing → 🩹 Procedures
  if (location.hash === '#procbills') { _openGroup('billing'); document.getElementById('tab-procbills')?.click(); }
  // D3 (owner, 7 Dec 2026): "Deposits due" (Super Admin / MS menus) opens reception.html#admreq = Admissions → 🛏️ Admission Requests
  if (location.hash === '#admreq' && _availableGroups().includes('admissions')) { _openGroup('admissions'); document.getElementById('tab-admreq')?.click(); }
}

// ── NCISM strip (B1 + owner answer 1) ──
function _mountStrip() {
  const today = todayISTStr();
  mountNcismStrip({ supabase, tenantId, root: document.getElementById('ncism-strip'), today,
    onOpenRange: settings => openNcismRange({ supabase, today, settings, errorText: safeErrorMessage, tenantName: tenant?.name || '' }) })
    .catch(e => console.warn('[reception] NCISM strip:', e?.message || e));
}

// ── Submit ────────────────────────────────────────
document.getElementById('btn-submit').addEventListener('click', async () => {
  if (_billPending) {   // Session 399b-P: "Make the bill" -- only the bill of the visit already saved
    const btn = document.getElementById('btn-submit');
    _hideAlert();
    _loading(btn, true);
    try { await _runBillStep(_billPending); } finally { _loading(btn, false); }
    return;
  }
  if (_mode === 'appointment') bookAppointment();
  else handleSubmit();
});

// ── Session 399b-P (T11 interim): a saved visit whose bill was refused ──
function _setBillPending(p) {
  _billPending = p;
  const t = document.getElementById('btn-submit')?.querySelector('.btn-text');
  if (!t) return;
  if (p) t.textContent = `💰 Make the bill — Token #${p.token}`;
  else t.textContent = _mode === 'appointment' ? '📅 Book Appointment' : 'Register & Create Visit';
}
async function _runBillStep(p) {
  _setBillPending(p);
  try {
    await p.finish();
  } catch (err) {
    console.error(err);
    const why = safeErrorMessage(err, 'The bill could not be made.');
    if (_billPending) {
      _alert('error', `Token #${p.token} for ${p.name} was saved, but NO bill was made: ${why} `
        + 'Correct the fee or payment if needed and press "Make the bill" — do not register this patient again.');
    } else {
      _alert('error', why);   // the bill was made; a later step failed
    }
  }
}
// ✕ / a new patient while a bill is still missing: the visit stays in the queue WITHOUT a bill -- said once, plainly
function _dropBillPending() {
  if (!_billPending) return;
  const p = _billPending;
  _setBillPending(null);
  _alert('warning', `Token #${p.token} for ${p.name} stays in the queue with NO bill.`);
}

async function handleSubmit() {
  _hideAlert();
  document.getElementById('receipt-card').classList.remove('show');
  document.getElementById('receipt-feedback-block').style.display = 'none';

  // Real, serious bug found live (Session 170): when a phone number matches several
  // patients (e.g. family members sharing one number), the picker appears — but
  // nothing blocked submitting anyway without picking one. _clearTag() (which the
  // picker triggers) also wipes the ABHA Number field, so an already-confirmed ABHA
  // identity from an earlier verify step got silently discarded too. With neither an
  // explicit patient nor an ABHA Number left, the "by phone" fallback below picked
  // WHICHEVER matching record came back first — registering a visit under a
  // completely different patient's name (confirmed live: a Venkatesh visit got
  // attributed to Reyna). Hard-block here rather than let an ambiguous match through.
  if (document.getElementById('patient-picker').classList.contains('show')) {
    return _alert('error', 'Multiple patients share this phone number — please select the correct one from the list above (or "New family member with same number") before registering.');
  }

  // Normalize to the last 10 digits — strips a stray leading 0 (common Indian
  // dialing-convention typo) or +91/91 country-code prefix, matching the same
  // last-10-digits convention already used for ABDM mobile-match comparisons
  // elsewhere in this file. Real bug found live (Session 170): a "09844210154"
  // entry didn't match the on-file "9844210154", silently creating a duplicate
  // patient record instead of finding the existing one.
  const isNewPatient = !_patient;
  const noMobile    = isNewPatient && document.getElementById('rx-no-mobile').checked;
  const phone       = noMobile ? '' : (isNewPatient ? normaliseMobile(document.getElementById('rx-mobile').value) : String(_patient.phone || '').replace(/\D/g, '').slice(-10));
  const name        = document.getElementById('name').value.trim();
  const complaint   = document.getElementById('complaint').value.trim();
  const abha        = document.getElementById('abha').value.replace(/\D/g, '').trim() || null;
  const visitCat    = document.getElementById('visit-category').value;
  const opdId       = document.getElementById('opd').value;
  const doctorId    = document.getElementById('doctor').value;
  const demographics = {
    age:           document.getElementById('f-age').value === '' ? null : parseInt(document.getElementById('f-age').value, 10),
    gender:        genderCode(document.getElementById('f-gender').value),
    date_of_birth: document.getElementById('f-dob').value             || null,
    blood_group:   document.getElementById('f-blood').value           || null
  };
  const addr = _addressValues();
  const formErrs = validateRegistration({
    isNew: isNewPatient, isEmergency: visitCat === 'emergency', name, mobile: document.getElementById('rx-mobile').value,
    noMobile, noMobileReason: document.getElementById('rx-no-mobile-reason').value, age: document.getElementById('f-age').value,
    dob: demographics.date_of_birth, gender: demographics.gender, town: addr.town, district: addr.district, pin: isNewPatient || !_patient?.address_pin ? addr.pin : '',
    complaint, opdId,
  });
  if (showFieldErrors(formErrs, { barEl: document.getElementById('rx-bar-msg') })) {
    return _alert('error', `${formErrs.length} field${formErrs.length > 1 ? 's need' : ' needs'} fixing — nothing was saved.`);
  }
  const newPatientExtra = isNewPatient ? {
    ...addressParts(addr),
    no_mobile: noMobile,
    no_mobile_reason: noMobile ? document.getElementById('rx-no-mobile-reason').value : null,
  } : {};
  const isOnReq     = onRequestChk.checked;
  // Display values only -- the server prices the bill from the fee ids; the receipt below
  // shows the server's figures for a legacy organisation.
  let regFee        = parseFloat(document.getElementById('reg-fee').value)  || 0;
  let consFee       = parseFloat(document.getElementById('fee').value)      || 0;
  let surcharge     = isOnReq ? (parseFloat(document.getElementById('surcharge').value) || 0) : 0;
  const total       = regFee + consFee + surcharge;
  const payMode     = document.getElementById('payment-mode').value;
  const payStatus   = document.querySelector('input[name="payment"]:checked').value;

  const payerType      = document.querySelector('input[name="payer_type"]:checked')?.value || 'self_pay';
  const isInsurance    = payerType !== 'self_pay';

  if (!name)      return _alert('error', 'Please enter the patient\'s name.');
  if (!complaint) return _alert('error', 'Please enter the chief complaint.');
  // Session 347 (TODO §198): never a visit without an OPD (it would reach no queue and no fee could be billed)
  // 371 merge: asked BEFORE the fee check -- with no OPD there is no fee yet, and the message must name the OPD, not the fee
  if (!opdId)     return _alert('error', _screeningOn ? 'This organisation has no active Screening OPD — ask the Super Admin to set it up (or switch screening off).'
                                                      : 'Choose the OPD / department for this visit.');
  if (!_opdFeeIds().length) return _alert('error', 'No registration / consultation fee is set up for this OPD in Fee Management, so no bill can be made — ask the administrator. Nothing was saved.');
  // Session 327: every rupee received at registration gets a receipt -- say how it was paid
  const payRef = document.getElementById('payment-ref').value.trim();
  // Session 374 (G9): a teleconsultation is paid online only -- the server's own words for cash; nothing picked = pick one
  if (visitCat === 'teleconsultation' && payStatus === 'paid') {
    if (payMode === 'cash') return _alert('error', 'A teleconsultation is paid online only — UPI, Card or Pay later, not cash.');
    if (!payMode) return _alert('error', 'Teleconsultation: online payment only — choose UPI, Card or Pay later. Nothing was saved.');
  }
  if (payStatus === 'paid' && total > 0) {
    if (!['cash', 'upi', 'card'].includes(payMode)) return _alert('error', 'Choose Cash, UPI or Card for the amount received (Credit / Package mean nothing is collected now) — or mark the payment Pending.');
    if (payMode !== 'cash' && !payRef) return _alert('error', 'Enter the UPI / card transaction reference.');
  }

  // §18aa — NCISM: Kaumarabhritya OPD is for patients up to 18 years
  if (_kaumarOpdId && opdId === _kaumarOpdId) {
    const age = demographics.age || _patient?.age || _ageFromDob(demographics.date_of_birth || _patient?.date_of_birth);
    if (age && age >= 18) {
      const ok = confirm(`Kaumarabhritya OPD is for patients up to 18 years.\nPatient age: ${age} years.\n\nConfirm routing to Kaumarabhritya OPD?`);
      if (!ok) return;
    }
  }

  const btn = document.getElementById('btn-submit');
  _loading(btn, true);

  try {
    // 1. Find or create patient
    let patient = _patient;
    if (!patient) {
      if (_newFamilyMember) {
        // Receptionist explicitly chose "new family member" — always create fresh
        patient = await createPatient(name, phone, tenantId, abha, demographics, _pendingAbhaAddress, newPatientExtra);
      } else {
        // ABHA-first: scan/verify flows provide an ABHA number — use it as primary key
        let found = null;
        if (abha) {
          const abhaHyph = abha.length === 14
            ? abha.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4')
            : abha;
          const { data: byAbha } = await supabase
            .from('patients')
            .select('id, uhid, name, age, gender, date_of_birth, blood_group, abha_number, abha_address')
            .eq('tenant_id', tenantId)
            .or(`abha_number.eq.${abha},abha_number.eq.${abhaHyph}`)
            .limit(5);
          // Real, serious bug found live (Session 183): this used .limit(1) and
          // silently took whatever row Postgres happened to return first when MORE
          // THAN ONE local patient record shares the same abha_number (abha_number
          // has no uniqueness constraint at all -- confirmed live, 3 real WASA1631
          // records turned out to share/cross-contaminate one real ABHA number).
          // Confirmed live: a Venkatesha scan-and-register visit got silently
          // attributed to an unrelated "vamsi" record sharing his ABHA number --
          // same failure class as Session 170's phone-picker bug, just on a
          // different lookup path that never got the same protection. Now hard-
          // blocks and reuses the exact same picker UI instead of guessing.
          if ((byAbha?.length ?? 0) > 1) {
            _loading(btn, false);
            _showPicker(byAbha, phone);
            return _alert('error', `${byAbha.length} existing patient records share this ABHA number — please select the correct one from the list above (or "New family member with same number") before registering.`);
          }
          found = byAbha?.[0] ?? null;
        }
        // Session 371B (D1a 2): a mobile already used here is NEVER matched silently (the old code took the first patient with the number
        // -- a visit + bill under the wrong family member). Reception must pick the person, or "+ New family member with same number".
        if (!found && phone) {
          const { data: byPhone } = await supabase
            .from('patients')
            .select('id, uhid, name, age, gender, date_of_birth, blood_group, abha_number, abha_address, phone, prakriti_data, prakriti_assessed_at, created_at, is_unidentified')
            .like('phone', `%${phone}`).eq('tenant_id', tenantId).limit(8);
          if (byPhone?.length) {
            _loading(btn, false);
            const typed = _snapshotDetails();
            _showPicker(byPhone, phone, { showPhone: true, header: `${byPhone.length} patient${byPhone.length > 1 ? 's' : ''} already use${byPhone.length > 1 ? '' : 's'} ${phone} — pick one`,
              newLabel: `New family member with the same number — register "${name}"`,
              onNew: () => {   // reception chose "a different person": keep everything typed; Register is pressed again on purpose
                document.getElementById('patient-picker').classList.remove('show');
                _restoreDetails(typed);
                _newFamilyMember = true;
                _alert('info', `"${name}" will be registered as a new family member with ${phone}. Press Register again to save.`);
              } });
            return _alert('error', `${byPhone.length > 1 ? byPhone.length + ' patients already use' : 'A patient already uses'} this mobile — pick the right person above, or "+ New family member with same number". Nothing was saved.`);
          }
        }

        // Session 193 — same-name / different-phone duplicate guard.
        // Recurring class: a returning patient is registered with a mistyped or second
        // phone number, no phone/ABHA match is found, and a brand-new patient record is
        // silently created — splitting their history and (for ABDM patients) stranding
        // new care contexts on a record `discover` can never reach (the NHA-demo
        // Bharathi N failure, Session 192). Session 170 only hard-blocked the
        // same-phone multi-match bypass; this covers the different-phone/same-name case.
        // Skipped once the receptionist has explicitly confirmed it's a different person.
        if (!found && !_confirmNewDespiteName) {
          const _norm = s => s.trim().toLowerCase().replace(/\s+/g, ' ');
          const prefix = name.slice(0, 3);   // index-friendly prefilter; exact match applied below
          const { data: sameName } = await supabase
            .from('patients')
            .select('id, uhid, name, age, gender, date_of_birth, blood_group, abha_number, abha_address, phone')
            .eq('tenant_id', tenantId)
            .ilike('name', `${prefix}%`)
            .neq('phone', phone)
            .limit(8);
          const nameMatches = (sameName ?? []).filter(p => _norm(p.name) === _norm(name));
          if (nameMatches.length) {
            _loading(btn, false);
            _showPicker(nameMatches, phone, {
              showPhone: true,
              newLabel: `Not the same person — register a new patient named "${name}"`,
              onNew: () => {
                _confirmNewDespiteName = true;
                document.getElementById('patient-picker').classList.remove('show');
                // _showPicker() ran _clearTag(), which wipes the demographic fields —
                // restore what the receptionist already typed before re-submitting.
                if (demographics.age)           document.getElementById('f-age').value    = demographics.age;
                if (demographics.gender)        _setGender(demographics.gender);
                if (demographics.date_of_birth) document.getElementById('f-dob').value     = demographics.date_of_birth;
                if (demographics.blood_group)   document.getElementById('f-blood').value   = demographics.blood_group;
                if (abha)                       document.getElementById('abha').value      = abha;
                handleSubmit();
              },
            });
            return _alert('error', `A patient named "${name}" already exists at this organisation with a different phone number. If this is the same person, pick their record above (then correct the number if needed). Otherwise choose "register a new patient" to confirm they're someone different.`);
          }
        }

        patient = found ?? await createPatient(name, phone, tenantId, abha, demographics, _pendingAbhaAddress, newPatientExtra);
      }

      // Backfill demographics on existing patient if fields were blank
      if (patient && (demographics.age || demographics.gender || demographics.date_of_birth || demographics.blood_group)) {
        const upd = {};
        if (demographics.age           && !patient.age)           upd.age           = demographics.age;
        if (demographics.gender        && !patient.gender)        upd.gender        = demographics.gender;
        if (demographics.date_of_birth && !patient.date_of_birth) upd.date_of_birth = demographics.date_of_birth;
        if (demographics.blood_group   && !patient.blood_group)   upd.blood_group   = demographics.blood_group;
        if (Object.keys(upd).length > 0) {
          const { data: filled, error: fillErr } = await supabase.from('patients').update(upd).eq('id', patient.id).select('id');
          if (fillErr || !filled?.length) _alert('warning', safeErrorMessage(fillErr, 'The blank details were not filled on the existing record — use ✎ Correct patient details.'));
        }
      }
    } else {
      // a known patient: only BLANK details may be filled at the desk (the server decides -- 353C, receptionist on the registration day)
      const upd = {};
      if (demographics.age !== null && _patient.age == null) upd.age = demographics.age;
      if (demographics.gender && !_patient.gender) upd.gender = demographics.gender;
      if (demographics.date_of_birth && !_patient.date_of_birth) upd.date_of_birth = demographics.date_of_birth;
      if (demographics.blood_group && !_patient.blood_group) upd.blood_group = demographics.blood_group;
      const parts = addressParts(addr);
      for (const k of Object.keys(parts)) if (!_patient[k]) upd[k] = parts[k];
      if (Object.keys(upd).length) {
        const { data: filled, error: fillErr } = await supabase.from('patients').update(upd).eq('id', _patient.id).select('id');
        if (fillErr || !filled?.length) _alert('warning', safeErrorMessage(fillErr, 'The new details were not added to the record (only blank details, on the registration day) — use ✎ Correct patient details. The visit continues.'));
        else Object.assign(_patient, upd);
      }
    }

    // 2. Duplicate check — today only (yesterday's incomplete visits must not block)
    const todayStart = new Date(istDayStartUTC(todayISTStr()));   // IST midnight, any device clock (TODO §59)
    const { data: existing } = await supabase
      .from('visits').select('id, token_number')
      .eq('patient_id', patient.id)
      .in('status', ['waiting', 'in_progress'])
      .gte('created_at', todayStart.toISOString())
      .limit(1);

    if (existing && existing.length > 0) {
      _alert('error', `${patient.name} is already in today's queue (Token #${existing[0].token_number}). Use the ✎ button on their queue card to edit doctor / complaint.`);
      _loading(btn, false);
      return;
    }

    // 3. Save ABHA if provided and not already stored
    const _abhaPatch = {};
    if (abha && !_patient?.abha_number) _abhaPatch.abha_number = abha;
    if (_pendingAbhaAddress && !patient.abha_address) _abhaPatch.abha_address = _pendingAbhaAddress;
    if (Object.keys(_abhaPatch).length > 0) {
      const { data: abhaSaved, error: abhaErr } = await supabase.from('patients').update(_abhaPatch).eq('id', patient.id).select('id');
      if (abhaErr || !abhaSaved?.length) _alert('error', (await _abhaWriteRefusal(abhaErr, abha)) + ' The visit continues without it.');
    }

    // 4. Next token — per-OPD, resets daily (reuse todayStart from duplicate check above).
    // Each OPD counts its own patients from 1 each morning (matches screening.js's
    // routePatient() and doctor.js's emergency-escalation, which already did this
    // correctly — this was the one remaining creation path still numbering
    // tenant-wide instead of per-OPD, so the same token could otherwise appear
    // in two different OPDs' queues on the same day).
    let tokenQuery = supabase
      .from('visits').select('token_number')
      .eq('tenant_id', tenantId)
      .gte('created_at', todayStart.toISOString())
      .not('token_number', 'is', null);
    // opdId is normally always set (OPD dropdown is always locked to a value before
    // submit), but match insert's own opdId||null fallback defensively rather than
    // let an empty string silently match zero rows (which would collide every such
    // visit's token back down to 1).
    tokenQuery = opdId ? tokenQuery.eq('opd_id', opdId) : tokenQuery.is('opd_id', null);
    const { data: lastToken } = await tokenQuery
      .order('token_number', { ascending: false }).limit(1);

    const nextToken = (lastToken && lastToken.length > 0) ? lastToken[0].token_number + 1 : 1;

    // 4b. Screening fair share -- Session 375 (§407): decided by the SERVER (screening_queue_today + the visits insert trigger: the
    // least-loaded ACTIVE counter, re-shared when a counter stops); the browser no longer chooses a screener (a value sent is ignored).
    const assignedScreenerId = null;

    // 5. Create visit
    const isTele = visitCat === 'teleconsultation';
    const { data: visit, error: vErr } = await supabase
      .from('visits').insert({
        patient_id:           patient.id,
        tenant_id:            tenantId,
        doctor_id:            doctorId || null,
        opd_id:               opdId    || null,
        status:               'waiting',
        chief_complaint:      complaint,
        token_number:         nextToken,
        is_on_request:        isOnReq,
        visit_category:       visitCat,
        is_teleconsultation:  isTele,
        assigned_screener_id: assignedScreenerId,
        // Which ABHA Address this visit's own care context should be filed under — a
        // patient can hold several addresses under one ABHA Number (e.g. one per
        // specialty), and reception may have just reused the last one or created a
        // fresh one for this visit specifically (see _pendingAbhaAddress). NULL for a
        // visit with no ABHA involved at all.
        abha_address:         _pendingAbhaAddress || null,
        // Session 181 correction 5: this visit's OPD was determined by a department-
        // tagged Scan & Share QR, not the usual Screening-OPD default — true only if
        // the OPD field still matches the locked department (a receptionist could in
        // principle have manually changed it before submitting; that's a deliberate
        // override, not a scan-routed visit any more).
        routed_via_scan_qr:   !!(_scanDeptOpdId && opdId === _scanDeptOpdId),
      }).select().single();

    if (vErr) throw vErr;

    // Session 173: if this registration came from a tapped Reg. Queue entry, mark that
    // scan session as done now that a real visit actually exists -- this is the ONLY
    // point a Reg. Queue row is removed from the shared queue (see loadRegQueue()'s
    // .is('registered_visit_id', null) filter). Best-effort: a failure here shouldn't
    // block the visit that was just successfully created, just leaves that one scan
    // session row visible a little longer than ideal (a receptionist tapping it again
    // would just re-populate the same already-registered patient, harmless).
    if (_activeScanSessionId) {
      const { error: linkErr } = await supabase
        .from('abdm_scan_sessions')
        .update({ registered_visit_id: visit.id })
        .eq('id', _activeScanSessionId);
      if (linkErr) console.warn('[reception] could not link scan session to visit:', linkErr.message);
      _activeScanSessionId = null;
      _scanDeptOpdId = _scanDeptOpdName = null;  // Session 181: registration complete, drop the lock
    }

    // Generate meeting URL for tele visits
    let meetingUrl = null;
    if (isTele) {
      meetingUrl = `https://meet.jit.si/AyurXpert-${tenant?.tenant_code||tenantId.slice(0,6)}-${visit.id.slice(0,8)}`;
      await supabase.from('visits').update({ meeting_url: meetingUrl }).eq('id', visit.id);
    }

    await logAudit('create_visit', 'visits', visit.id, {
      patient_name: patient.name, token_number: nextToken,
      complaint, visit_category: visitCat, opd_id: opdId || null, is_on_request: isOnReq
    }, _ctx);

    // Session 399b-P (T11 interim, owner OK 5 Dec 2026; the real fix = one server transaction, TODO §749 T11): the visit exists from here on.
    // If its bill is refused, the page keeps THIS visit and the Register button becomes "Make the bill — Token #N": pressing it runs only
    // the steps below again (fees and fee override re-read; same visit, same patient, same payment choice) -- never a second visit.
    const finish = async () => {
      // 6. Create bill -- priced on the server for EVERY organisation (Session 325, TODO §95): the
      // browser sends fee ids, never an amount. A GST-live organisation also gets tax, a number and
      // a finalised invoice (Session 323); a legacy one gets today's plain bill. The package, when
      // used, is redeemed in the same transaction -- no under-billed bill if redemption is refused.
      const feeIds = _opdFeeIds();
      if (!feeIds.length) {
        throw Object.assign(new Error('No registration / consultation fee is set up for this OPD in Fee Management, so no bill could be made. The visit is in the queue.'), { code: 'P0001' });
      }
      const opdBill = await createOpdBill({
        supabase, visitId: visit.id, feeIds, payerType, paymentMode: payMode, paymentStatus: payStatus, paymentReference: payRef,
        patientPackageId: _pkgInUse() ? _activePackage.id : null, regime: _opdGst ? 'gst_v1' : 'legacy',
        overrideReason: _feeOverride ? _feeOverride.reason : null,   // Session 371B (B2): a changed consultation fee carries its reason
      });
      if (opdBill.error) throw opdBill.error;
      _setBillPending(null);   // Session 399b-P: the visit has its bill now -- a later step's error is not "no bill"
      const gstBill = opdBill.regime === 'gst_v1' ? opdBill : null;
      const bill = { id: opdBill.bill_id };
      _lastPaymentId = opdBill.payment_id || null;      // set when money was received -- offers the Bill cum Receipt on the receipt card
      _lastBillId = opdBill.bill_id || null;
      const billTotal = Number(opdBill.final_amount) || 0;
      if (!gstBill) {
        regFee    = Number(opdBill.registration_fee)    || 0;
        consFee   = Number(opdBill.consultation_fee)    || 0;
        surcharge = Number(opdBill.on_request_surcharge) || 0;
      }
      await logAudit('create_bill', 'bills', bill.id, gstBill ? {
        patient_name: patient.name, total_amount: billTotal, tax_total: Number(gstBill.tax_total) || 0,
        document_number: gstBill.document_number, document_type: gstBill.document_type,
        payment_mode: payMode, status: payStatus,
        ...(isInsurance && { payer_type: payerType })
      } : {
        patient_name: patient.name, total_amount: billTotal,
        reg_fee: regFee, cons_fee: consFee, surcharge,
        payment_mode: payMode, status: payStatus,
        ...(isInsurance && { payer_type: payerType })
      }, _ctx);

      // 7a. Doctor alert for on-request
      if (isOnReq && doctorId) {
        await supabase.from('doctor_alerts').insert({
          tenant_id: tenantId, doctor_id: doctorId, visit_id: visit.id,
          patient_name: patient.name,
          message: `On-request visit — Token #${nextToken}. ${complaint}`,
          is_read: false
        });
      }

      // 7b. Doctor alert for tele visit with meeting link
      if (isTele && doctorId && meetingUrl) {
        await supabase.from('doctor_alerts').insert({
          tenant_id: tenantId, doctor_id: doctorId, visit_id: visit.id,
          patient_name: patient.name,
          message: `🎥 Tele visit — Token #${nextToken}. Join: ${meetingUrl}`,
          is_read: false
        });
      }

      // 8. Receipt
      const doctorName = document.getElementById('doctor').selectedOptions[0]?.text || '—';
      const opdName    = document.getElementById('opd').selectedOptions[0]?.text    || 'General';
      const catLabel   = document.getElementById('visit-category').selectedOptions[0]?.text || visitCat;
      _showReceipt({
        token: nextToken, name: patient.name, phone: patient.phone || phone || '—',
        uhid: uhidOf(patient), abha: abha || patient.abha_number || null,
        abhaAddress: _pendingAbhaAddress || null,
        opd: opdName, doctor: doctorName,
        category: catLabel, complaint, regFee, consFee, surcharge,
        total: billTotal, payMode, payStatus, meetingUrl, visitId: visit.id, paymentId: _lastPaymentId, receiptNo: opdBill.receipt_no || null,
        isInsurance, payerType,
        docNo: gstBill?.document_number || null, docType: gstBill?.document_type || null,
        taxTotal: gstBill ? Number(gstBill.tax_total) || 0 : 0,
        date: new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
      });

      const payMsg = payStatus === 'paid'
        ? ` · ₹${billTotal.toLocaleString('en-IN')} received via ${payMode}${opdBill.receipt_no ? ' · receipt ' + opdBill.receipt_no : ''}`
        : ` · Payment pending`;
      _currentVisitId = visit.id;  // track for ABDM link token if ABHA verified later

      // ABDM M2: care context — Scenario 1 (has ABHA) or Scenario 2 (no ABHA → SMS)
      const _abhaForCC = abha || patient.abha_number || null;
      // 5 Sep 2026 (Session 196/197) — HIP-Initiated Linking gap: a demographic-only
      // patient never has _abhaForCC (an ABHA NUMBER), but may already have
      // patient.abha_address on file from abdm-webhook's link-confirm backfill (once
      // they've completed User-Initiated Linking once). Previously this fell straight
      // to the SMS-notify-only branch forever, even after that address was known —
      // the whole point of Vipul's (NHA) demo test #2 is that a SECOND care context
      // for the same patient should push proactively, no re-pull needed.
      const _abhaAddrForCC = patient.abha_address || null;
      // Session 374B (plan B6 / E1 / E2): a visit at the Screening OPD gets NO VISIT-<id> care context -- the consultation's record is
      // made on the specialty visit when the doctor completes it. The SMS notice (no ABHA) and the BILL-<id> Invoice record stay.
      const _atScreening = _isScreeningVisitOpd(visit.opd_id || opdId);
      if ((_abhaForCC || _abhaAddrForCC) && !_atScreening) {
        _abdmLinkTokenAfterVerify(patient.id, { abhaNumber: _abhaForCC, abhaAddress: _abhaAddrForCC }, visit.id).catch(() => {});
      } else if (!_abhaForCC && !_abhaAddrForCC && patient.phone) {
        _abdmSmsNotifyNoAbha(patient.id, patient.phone, patient.name, visit.id, { skipVisitRecord: _atScreening }).catch(() => {});
      }
      // Session 183: separate Invoice care context, own ref (BILL-<id>), so it doesn't
      // collide with this visit's OPConsultation/Prescription-tagged VISIT-<id> context.
      _abdmCareContextInvoice(bill.id, patient.id, visit.id, { abhaNumber: _abhaForCC, abhaAddress: _abhaAddrForCC }).catch(() => {});

      _alert('success', `Token #${nextToken} — ${patient.name} added to queue${payMsg}.`);
      _resetForm();
      loadQueue();
    };
    await _runBillStep({ finish, visitId: visit.id, token: nextToken, name: patient.name });

  } catch (err) {
    console.error(err);
    _alert('error', safeErrorMessage(err, 'Something went wrong. Please try again.'));
  }

  _loading(btn, false);
}

// ── Collect a pending OPD bill (Session 324, TODO_LATER.md §96) ──
// Full settlement + a receipt number (RCPT series), printed on printReceipt.html.
const _canCollect = canCollectOpd(profile);
const _canReprint = canReprintDocs(profile);   // Session 328: may print / reprint bills and receipts (search, queue, patient card, lists)
const _canPrintOwn = canPrintOwnDocs(profile);  // + a nurse covering reception: only the document she just created (server-enforced)
window.collectOpdBill = async function(billId) {
  const res = await collectOpdBill({ supabase, billId });
  if (res.error) { _alert('error', safeErrorMessage(res.error, 'Could not record the payment.')); return; }
  await logAudit('collect_opd_payment', 'bills', billId, {
    receipt_no: res.receipt_no, amount: Number(res.amount) || 0, payment_mode: res.mode,
  }, _ctx);
  _alert('success', `₹${Number(res.amount || 0).toLocaleString('en-IN')} collected — receipt ${res.receipt_no}.`);
  openReceipt(res.payment_id);
  loadQueue();
};

// Reprint from the queue / lab tab / patient card (Session 327).
window.printBillDoc = function(billId) { openBill(billId); };
window.printReceiptDoc = function(paymentId) { openReceipt(paymentId); };

// The OPD / investigation bills of the given patients or visits, each with its receipt (if any).
async function _billsWithReceipts(filter) {
  let q = supabase.from('bills')
    .select('id, visit_id, patient_id, bill_type, status, final_amount, payment_mode, created_at')
    .eq('tenant_id', tenantId);
  q = filter(q);
  const { data: bills } = await q.order('created_at', { ascending: false });
  const own = (bills || []).filter(b => ['opd', 'investigation'].includes(billCategory(b.bill_type)));
  const payByBill = {};
  if (own.length) {
    const { data: pays } = await supabase.from('patient_payments')
      .select('id, bill_id, receipt_no, amount, received_at, kind, voided_at').eq('tenant_id', tenantId).in('bill_id', own.map(b => b.id)).is('voided_at', null);
    (pays || []).forEach(p => { payByBill[p.bill_id] = p; });
  }
  return { bills: own, payByBill };
}

// ── Receipt ───────────────────────────────────────
// Printed receipt — a real document built from the same data, not the on-screen card (which
// carries buttons, the feedback/tele link boxes and the form around it). printDocument()
// prints only this. _printReceipt is set by whichever slip is on screen (visit or appointment).
let _printReceipt = null;

function _receiptDoc(title, rows, note = '') {
  const t = tenant || {};
  const place = [t.address, [t.city, t.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
  const contact = [t.phone ? `Ph: ${t.phone}` : null, t.gstin ? `GSTIN: ${t.gstin}` : null].filter(Boolean).join(' · ');
  const now = new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  const el = document.createElement('div');
  el.innerHTML = `
<div style="font-family:'DM Sans',Arial,sans-serif;color:#1c2b1f;max-width:150mm;margin:0 auto;border:1px solid #c8ddd0;border-radius:6px;overflow:hidden">
  <div style="text-align:center;padding:14px 18px 10px;border-bottom:2px solid #1a4a2e">
    ${safeHttpUrl(t.logo_url) ? `<img src="${_esc(safeHttpUrl(t.logo_url))}" alt="" style="height:44px;object-fit:contain;margin-bottom:4px">` : ''}
    <div style="font-family:'Cormorant Garamond',serif;font-size:22px;font-weight:600;color:#1a4a2e">${_esc(t.name || 'Hospital')}</div>
    ${place ? `<div style="font-size:11px;color:#4a6352;margin-top:2px">${_esc(place)}</div>` : ''}
    ${contact ? `<div style="font-size:11px;color:#4a6352">${_esc(contact)}</div>` : ''}
  </div>
  <div style="text-align:center;padding:7px;background:#f5fbf8;border-bottom:1px solid #c8ddd0;font-size:13px;font-weight:700;letter-spacing:1.5px;color:#1a4a2e;text-transform:uppercase">${_esc(title)}</div>
  <table style="width:100%;border-collapse:collapse;font-size:12.5px">
    ${rows.map(r => r.section
      ? `<tr><td colspan="2" style="padding:8px 18px 3px;font-size:10px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:#4a6352">${_esc(r.section)}</td></tr>`
      : `<tr${r.strong ? ' style="font-weight:700;border-top:1px solid #1a4a2e"' : ''}><td style="padding:4px 18px;color:#4a6352;width:42%">${_esc(r.l)}</td><td style="padding:4px 18px;text-align:right">${_esc(r.v)}</td></tr>`
    ).join('')}
  </table>
  ${note ? `<div style="margin:8px 18px 0;font-size:11px;color:#4a6352">${_esc(note)}</div>` : ''}
  <div style="display:flex;justify-content:space-between;padding:12px 18px 10px;margin-top:8px;border-top:1px dashed #c8ddd0;font-size:10px;color:#6a8070">
    <span>Printed: ${_esc(now)}</span><span>Computer-generated receipt</span>
  </div>
</div>`;
  return el;
}

function _visitReceiptDoc(d) {
  const inr = n => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const payMode = d.isInsurance
    ? ({ insurance: 'Insurance / TPA', pmjay: 'PMJAY (Ayushman)', cghs: 'CGHS / ECHS', echs: 'ECHS', esi: 'ESIC', corporate: 'Corporate' }[d.payerType] || 'Insurance')
    : (d.payMode ? d.payMode.charAt(0).toUpperCase() + d.payMode.slice(1) : '—');
  const rows = [
    { l: 'Token', v: `#${d.token}` },
    { l: 'Date & Time', v: d.date },
    { section: 'Patient' },
    { l: 'Name', v: d.name },
    { l: 'UHID', v: d.uhid },
    d.abha ? { l: 'ABHA No.', v: d.abha } : null,
    d.abhaAddress ? { l: 'ABHA Address', v: d.abhaAddress } : null,
    d.phone ? { l: 'Phone', v: d.phone } : null,
    { section: 'Visit' },
    { l: 'Visit Category', v: d.category },
    { l: 'OPD', v: d.opd },
    { l: 'Doctor', v: _doctorShown(d.doctor) },
    d.complaint ? { l: 'Complaint', v: d.complaint } : null,
    { section: 'Fees' },
    d.regFee > 0 ? { l: 'Registration Fee', v: inr(d.regFee) } : null,
    { l: 'Consultation Fee', v: inr(d.consFee) },
    d.surcharge > 0 ? { l: 'On-Request Surcharge', v: inr(d.surcharge) } : null,
    d.taxTotal > 0 ? { l: 'GST', v: inr(d.taxTotal) } : null,
    { l: 'Total', v: inr(d.total), strong: true },
    d.docNo ? { l: DOCUMENT_TYPE_LABEL[d.docType] || 'Bill No.', v: d.docNo } : null,
    { section: 'Payment' },
    { l: 'Payment Mode', v: payMode },
    { l: 'Payment Status', v: d.payStatus === 'paid' ? 'Paid' : 'Pending' },
  ].filter(Boolean);
  return _receiptDoc('OPD Visit Receipt', rows,
    d.isInsurance ? 'Insurance / TPA details will be completed by the accounts department.' : '');
}

function _clearReceiptCard() {
  document.getElementById('receipt-card').classList.remove('show');
  document.getElementById('receipt-rows').replaceChildren();
  for (const id of ['receipt-tele-block', 'receipt-feedback-block']) {
    const b = document.getElementById(id);
    b.replaceChildren(); b.style.display = 'none';
  }
  document.getElementById('btn-print-pay').style.display = 'none';
  _printReceipt = null; _lastBillId = null;
}
// The doctor dropdown's placeholder ("— No doctors on duty today —" ...) is not a doctor: owner 1 Nov 2026 -- the visit is in the OPD queue
const _NO_DOCTOR = 'OPD queue (no doctor assigned)';
const _doctorShown = name => (/assigned at Screening/i.test(name || '') ? 'Assigned at Screening' : !name || /^\s*—/.test(name) ? _NO_DOCTOR : name);

async function _showReceipt(d) {
  const _payBtn = document.getElementById('btn-print-pay');
  if (_payBtn) _payBtn.style.display = (d.paymentId && _canPrintOwn) ? '' : 'none';
  _printReceipt = () => _visitReceiptDoc(d);
  const fmt  = n => n > 0 ? `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '—';
  // Free text (patient name, complaint, ABHA address…) is escaped — it went into innerHTML raw.
  const rows = [
    { l: 'Token',          v: `<strong>#${_esc(d.token)}</strong>` },
    { l: 'UHID',           v: _esc(d.uhid) },
    d.abha ? { l: 'ABHA No.',  v: _esc(d.abha) } : null,
    d.abhaAddress ? { l: 'ABHA Address', v: _esc(d.abhaAddress) } : null,
    { l: 'Patient',        v: _esc(d.name) },
    { l: 'Phone',          v: _esc(d.phone) },
    { l: 'Visit Category', v: _esc(d.category) },
    { l: 'OPD',            v: _esc(d.opd) },
    { l: 'Doctor',         v: _esc(_doctorShown(d.doctor)) },
    { l: 'Complaint',      v: _esc(d.complaint) },
    d.regFee   > 0 ? { l: 'Registration Fee',      v: fmt(d.regFee) }   : null,
    { l: 'Consultation Fee', v: fmt(d.consFee) },
    d.surcharge > 0 ? { l: 'On-Request Surcharge', v: fmt(d.surcharge) } : null,
    d.taxTotal > 0 ? { l: 'GST', v: fmt(d.taxTotal) } : null,
    { l: 'Total',          v: `<strong>₹${d.total.toLocaleString('en-IN')}</strong>` },
    d.docNo ? { l: _esc(DOCUMENT_TYPE_LABEL[d.docType] || 'Bill No.'), v: _esc(d.docNo) } : null,
    { l: 'Payment Mode', v: d.isInsurance
        ? ({insurance:'Insurance / TPA', pmjay:'PMJAY (Ayushman)', cghs:'CGHS / ECHS', echs:'ECHS', esi:'ESIC', corporate:'Corporate'}[d.payerType] || 'Insurance')
        : (d.payMode.charAt(0).toUpperCase() + d.payMode.slice(1)) },
    d.isInsurance ? { l: 'Billing', v: 'Accounts dept will fill TPA / policy details' } : null,
    { l: 'Payment Status', v: d.payStatus === 'paid' ? '✓ Paid' : '⏳ Pending' },
    { l: 'Date & Time',    v: _esc(d.date) },
  ].filter(Boolean);

  document.getElementById('receipt-rows').innerHTML = rows.map(r =>
    `<div class="receipt-row"><span class="receipt-lbl">${r.l}</span><span class="receipt-val">${r.v}</span></div>`
  ).join('');

  // Tele meeting link block
  const meetBlock = document.getElementById('receipt-tele-block');
  if (d.meetingUrl) {
    meetBlock.style.display = '';
    meetBlock.innerHTML = `
      <div style="background:#dbeafe;border:1.5px solid #93c5fd;border-radius:10px;padding:12px 14px;margin-top:12px">
        <div style="font-size:11px;font-weight:700;color:#1d4ed8;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px">🎥 Teleconsultation Video Link</div>
        <div style="font-size:12px;color:#1e40af;word-break:break-all;margin-bottom:8px">${_esc(d.meetingUrl)}</div>
        <button data-onclick="_copyToClipboard" data-onclick-a0="@this" data-onclick-a1="${_esc(d.meetingUrl)}" style="background:#2563eb;color:#fff;border:none;border-radius:7px;padding:5px 14px;font-size:12px;font-weight:600;cursor:pointer;font-family:'DM Sans',sans-serif">📋 Copy Link for Patient</button>
        <div style="font-size:11px;color:#3b82f6;margin-top:6px">Share this link with the patient via WhatsApp / SMS before the appointment.</div>
      </div>`;
  } else {
    meetBlock.style.display = 'none';
  }

  // Feedback link block
  if (d.visitId) {
    const feedbackUrl = `${window.location.origin}/feedback.html?visit=${d.visitId}`;
    const feedBlock = document.getElementById('receipt-feedback-block');
    if (feedBlock) {
      feedBlock.style.display = '';
      feedBlock.innerHTML = `
        <div style="background:#fdf8f0;border:1.5px solid var(--gold);border-radius:10px;padding:12px 14px;margin-top:12px">
          <div style="font-size:11px;font-weight:700;color:var(--gold);text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px">⭐ Patient Feedback</div>
          <div style="font-size:12px;color:var(--text-mid);margin-bottom:8px">Share this link with the patient to collect feedback after their visit.</div>
          <button data-onclick="_copyToClipboard" data-onclick-a0="@this" data-onclick-a1="${_esc(feedbackUrl)}" style="background:var(--gold);color:#fff;border:none;border-radius:7px;padding:5px 14px;font-size:12px;font-weight:600;cursor:pointer;font-family:'DM Sans',sans-serif">📋 Copy Feedback Link</button>
        </div>`;
    }
  }

  const payBadge = d.payStatus === 'paid'
    ? `<span class="pay-confirm">₹${d.total.toLocaleString('en-IN')} Paid · ${d.payMode.charAt(0).toUpperCase() + d.payMode.slice(1)}</span>`
    : `<span class="pay-pending">₹${d.total.toLocaleString('en-IN')} Pending</span>`;
  document.getElementById('receipt-title').innerHTML = `✓ Visit Registered ${payBadge}`;
  document.getElementById('receipt-card').classList.add('show');

  // A package session is redeemed by create_opd_bill() in the same transaction as the bill
  // (Session 323 / 325) -- nothing to deduct here, only the card to clear.
  if (_activePackage && document.getElementById('pkg-use-chk').checked) {
    _activePackage = null;
    document.getElementById('pkg-card').classList.remove('show');
    document.getElementById('pkg-use-chk').checked = false;
  }
}

document.getElementById('btn-print-pay').addEventListener('click', () => { if (_lastBillId) openBill(_lastBillId); });
// the transaction-reference box only matters for UPI / card
document.getElementById('payment-mode').addEventListener('change', function () {
  const ref = document.getElementById('payment-ref');
  ref.style.display = ['upi', 'card'].includes(this.value) ? '' : 'none';
  if (ref.style.display === 'none') ref.value = '';
});
document.getElementById('btn-print').addEventListener('click', () => {
  if (!_printReceipt) return;
  printDocument(_printReceipt(), { title: 'Receipt' });
});

// ── Queue ─────────────────────────────────────────
async function loadQueue() {
  const start = new Date(istDayStartUTC(todayISTStr()));   // IST midnight, any device clock (TODO §59)

  // Token numbers are per-OPD (each OPD counts its own patients from 1 daily), so
  // this combined cross-OPD view can no longer sort by token_number — two different
  // OPDs' patients can share the same number. Sort by arrival order instead; the
  // per-visit OPD name is shown alongside the token in the row itself (below) so
  // "#3" from Kayachikitsa isn't confused with "#3" from Shalya Tantra.
  const { data: visits } = await supabase
    .from('visits')
    .select('id, token_number, status, chief_complaint, created_at, is_on_request, visit_category, is_teleconsultation, doctor_id, opd_id, screening_visit_id, patients(name)')
    .eq('tenant_id', tenantId)
    .in('status', ['waiting', 'in_progress'])
    .gte('created_at', start.toISOString())
    .order('created_at', { ascending: true });

  // Fetch payment status for these visits
  const visitIds = (visits || []).map(v => v.id);
  let billMap = {}, billsByVisit = {}, payByBill = {}, triageMap = {};
  if (visitIds.length > 0) {
    // Session 374B (plan B5): a patient routed from Screening was billed on the Screening visit -- read that bill as theirs (bills untouched)
    const scrIds = (visits || []).map(v => v.screening_visit_id).filter(Boolean);
    const [{ data: bills }, { data: tri }] = await Promise.all([
      supabase.from('bills').select('id, visit_id, status, payment_mode, bill_type, payer_type, final_amount, document_status, created_at')
        .in('visit_id', [...visitIds, ...scrIds]),
      supabase.from('screening_findings').select('specialty_visit_id, triage, emergency').in('specialty_visit_id', visitIds),   // B4 badge
    ]);
    (tri || []).forEach(f => { triageMap[f.specialty_visit_id] = f; });
    (bills || []).forEach(b => {
      // the visit's own (consultation) bill drives the badge; a later lab bill must not replace it
      // Session 386d-1: an OPD procedure bill is also an OPD bill -- the EARLIEST one (the registration bill) keeps the badge
      const cur = billMap[b.visit_id];
      if (!cur || (billCategory(b.bill_type) === 'opd' && (billCategory(cur.bill_type) !== 'opd' || String(b.created_at) < String(cur.created_at)))) billMap[b.visit_id] = b;
      (billsByVisit[b.visit_id] = billsByVisit[b.visit_id] || []).push(b);
    });
    const printable = (bills || []).filter(b => ['opd', 'investigation'].includes(billCategory(b.bill_type)));
    if (printable.length) {
      const { data: pays } = await supabase.from('patient_payments')
        .select('id, bill_id, receipt_no, amount, received_at, kind').eq('tenant_id', tenantId).in('bill_id', printable.map(b => b.id)).is('voided_at', null);
      (pays || []).forEach(p => { payByBill[p.bill_id] = p; });
    }
  }

  const count = visits ? visits.length : 0;
  document.getElementById('queue-count').textContent = count;
  _showNoCounterWarning();   // Session 375 (§407, Q6)

  const list = document.getElementById('queue-list');
  if (!count) {
    list.innerHTML = `<div class="q-empty"><div class="q-empty-icon"><img src="assets/AyurXpert_Tree_Only.png" alt=""></div><div class="q-empty-text">No patients in queue yet</div></div>`;
    return;
  }

  list.innerHTML = visits.map(v => {
    const isActive    = v.status === 'in_progress';
    const tri         = triageMap[v.id];
    const isEmergency = v.visit_category === 'emergency' || !!tri?.emergency;
    const bill        = billMap[v.id] || (v.screening_visit_id ? billMap[v.screening_visit_id] : undefined);

    const tokenClass  = isEmergency ? 'emergency' : isActive ? 'active' : 'waiting';
    const itemClass   = isEmergency ? 'q-item emergency' : 'q-item';

    const t     = new Date(v.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
    const wait  = _waitTime(v.created_at);
    const doc   = _doctorMap[v.doctor_id] || '—';
    const opdNm = _opdMap[v.opd_id] || '';

    const catLabel = {
      opd: 'OPD', followup: 'Follow-up', panchakarma: 'Panchakarma',
      emergency: 'Emergency', teleconsultation: 'Teleconsult', camp: 'Camp'
    }[v.visit_category] || v.visit_category || 'OPD';

    const payBadge = bill?.status === 'paid'
      ? `<span class="badge badge-paid">PAID</span>`
      : `<span class="badge badge-pending">PENDING</span>`;

    const onReqBadge = v.is_on_request ? `<span class="badge badge-onreq">ON REQ</span>` : '';
    const emergBadge = isEmergency ? `<span class="badge badge-emerg">EMERGENCY</span>`
      : tri && tri.triage !== 'routine' ? `<span class="badge badge-tri-${_esc(tri.triage)}">${_esc(triageLabel(tri.triage).toUpperCase())}</span>` : '';

    const statusDot = isActive ? 'var(--green-mid)' : isEmergency ? 'var(--red)' : 'var(--gold)';
    const statusLabel = isActive ? 'With doctor' : 'Waiting';

    return `<div class="${itemClass}">
      <div class="q-token ${tokenClass}" title="${_esc(opdNm)} — Token #${v.token_number}">${v.token_number}</div>
      <div class="q-info">
        <div class="q-name">${_esc(v.patients?.name || '—')} ${emergBadge}${onReqBadge}</div>
        <div class="q-row2">
          ${opdNm ? `<span style="color:var(--text-dark);font-weight:600">${_esc(opdNm)}</span>` : ''}
          <span style="color:var(--text-mid)">${_esc(doc)}</span>
          <span class="badge badge-cat">${_esc(catLabel)}</span>
          ${payBadge}
        </div>
        ${_canCollect && isCollectableOpdBill(bill) ? `<div class="q-row3" style="margin-top:4px">${opdCollectControlsHtml(bill.id)}</div>` : ''}
        ${_canReprint && (billsByVisit[v.id] || []).filter(b => ['opd', 'investigation'].includes(billCategory(b.bill_type))).length
          ? `<div class="q-row3" style="margin-top:4px;gap:6px;flex-wrap:wrap">${(billsByVisit[v.id] || [])
              .filter(b => ['opd', 'investigation'].includes(billCategory(b.bill_type)))
              .map(b => billReprintHtml(b, payByBill[b.id], _esc)).join('')}</div>` : ''}
        <div class="q-row3">
          <span class="dot" style="background:${statusDot}"></span>
          ${statusLabel} · ${_esc(v.chief_complaint || '—')}
        </div>
      </div>
      <div class="q-right">
        <span class="q-time">${t}</span>
        <span class="q-wait">${wait}</span>
        <button class="q-edit-btn" data-visit-id="${v.id}" data-doctor-id="${v.doctor_id || ''}" data-complaint="${_esc(v.chief_complaint || '')}" data-category="${v.visit_category || 'opd'}" data-opd-id="${v.opd_id || ''}" data-status="${_esc(v.status || '')}" data-routed="${v.screening_visit_id ? '1' : ''}" title="Edit this queue entry" type="button">✎</button>
      </div>
    </div>`;
  }).join('');

  // Session 374 (G9): a teleconsultation's pending bill is collected online only -- its mode list offers UPI / Card, never Cash
  // (the server refuses a cash receipt for it; opdPayments.js builds the same controls for every bill, so the option is taken out here)
  visits.forEach(v => {
    if (v.visit_category !== 'teleconsultation' && !v.is_teleconsultation) return;
    const bill = billMap[v.id] || (v.screening_visit_id ? billMap[v.screening_visit_id] : undefined);
    const pm = bill ? document.getElementById('opdpm-' + bill.id) : null;
    if (!pm) return;
    pm.querySelector('option[value="cash"]')?.remove();
    pm.title = 'Teleconsultation: online payment only (UPI / Card)';
  });

  // Attach edit button listeners
  list.querySelectorAll('.q-edit-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      _openQueueEdit(btn.dataset.visitId, btn.dataset.doctorId, btn.dataset.complaint, btn.dataset.category, btn.dataset.opdId, btn.dataset.status, btn.dataset.routed === '1');
    });
  });
}

// Session 375 (§407, Q6): "N patients waiting at Screening — no counter active" (server: screening_today_stats)
async function _showNoCounterWarning() {
  const el = document.getElementById('rq-nocounter');
  if (!el) return;
  if (!_screeningOn || !_screeningOpdId) { el.hidden = true; return; }
  const { data } = await supabase.rpc('screening_today_stats');
  const n = Number(data?.waiting_no_counter || 0);
  el.hidden = !n;
  el.textContent = n ? `⚠ ${n} patient${n === 1 ? '' : 's'} waiting at Screening — no counter active. Tell the Medical Superintendent.` : '';
}

// ── Queue Edit ────────────────────────────────────
// Session 353C (F-347-1, owner D13): before the consultation starts, the doctor can be changed only to a doctor ON DUTY TODAY in
// this visit's OPD (the server refuses anything else) -- so a Screening-OPD visit is never given a specialty doctor here. Once the
// consultation has started, only the complaint can be changed.
// Session 375 (§409 / Q10): a Screening-ROUTED visit's doctor is not changed here while Screening is ON (the Screening counter
// re-routes it); any other doctor change needs a reason and goes through change_visit_doctor (the server refuses a plain update).
let _qeEditable = true, _qeDoctorLocked = false, _qeDoctorWas = null;
async function _openQueueEdit(visitId, doctorId, complaint, category, opdId, status, routed = false) {
  document.getElementById('qe-visit-id').value   = visitId;
  _qeDoctorLocked = !!(routed && _screeningOn);
  _qeDoctorWas = doctorId || null;
  document.getElementById('qe-reason').value = '';
  document.getElementById('qe-reason-wrap').hidden = true;
  document.getElementById('qe-complaint').value  = complaint || '';
  document.getElementById('qe-category').value   = category  || 'opd';
  _qeEditable = status === 'waiting';

  const sel  = document.getElementById('qe-doctor');
  const note = document.getElementById('qe-note');
  sel.innerHTML = '<option value="">— No preference —</option>';
  let docs = [];
  if (_qeEditable && opdId) {   // Session 371B (B7): the server's duty list for today (the same rule the server applies on save)
    const { data: onDuty, error: dErr } = await supabase.rpc('opd_doctors_on_duty', { p_opd_id: opdId });
    if (dErr) _alert('error', safeErrorMessage(dErr, "Today's doctor list could not be loaded."));
    docs = (onDuty || []).map(d => ({ id: d.doctor_id, full_name: d.name })).sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || '')));
  }
  (docs || []).forEach(d => {
    const o = document.createElement('option');
    o.value = d.id;
    o.textContent = d.full_name || 'Doctor';
    sel.appendChild(o);
  });
  // the visit's current doctor stays selectable as it is (an unchanged doctor is never refused)
  if (doctorId && !(docs || []).some(d => d.id === doctorId)) {
    const o = document.createElement('option');
    o.value = doctorId;
    o.textContent = (_doctorMap[doctorId] || 'Doctor') + ' (current)';
    sel.appendChild(o);
  }
  sel.value = doctorId || '';
  sel.disabled = !_qeEditable || _qeDoctorLocked;
  sel.onchange = () => { document.getElementById('qe-reason-wrap').hidden = (sel.value || null) === _qeDoctorWas; };
  document.getElementById('qe-category').disabled = !_qeEditable || _qeDoctorLocked;   // rehearsal W1: the visit type too

  let msg = '';
  if (!_qeEditable) msg = 'The consultation has started — only the complaint can be changed.';
  else if (_qeDoctorLocked) msg = 'This visit was routed by Screening — ask the Screening counter to Re-route it. Only the complaint can be changed here.';
  else if (opdId && opdId === _screeningOpdId) msg = 'This visit is in the Screening OPD — the specialty doctor is chosen at the Screening desk. Only doctors on duty today in the Screening OPD are listed.';
  else msg = "Only doctors on duty today in this visit's OPD are listed.";
  note.textContent = msg;

  document.getElementById('queue-edit-modal').classList.add('open');
}

function _closeQueueEdit() {
  document.getElementById('queue-edit-modal').classList.remove('open');
}

async function _saveQueueEdit() {
  const visitId   = document.getElementById('qe-visit-id').value;
  const doctorId  = document.getElementById('qe-doctor').value   || null;
  const complaint = document.getElementById('qe-complaint').value.trim();
  const category  = document.getElementById('qe-category').value;
  const btn       = document.getElementById('qe-save-btn');

  btn.disabled = true;
  btn.textContent = 'Saving…';

  const doctorChanged = _qeEditable && !_qeDoctorLocked && doctorId !== _qeDoctorWas;
  const reason = document.getElementById('qe-reason').value.trim();
  if (doctorChanged && (reason.length < 5 || reason.length > 300)) {
    btn.disabled = false; btn.textContent = 'Save Changes';
    _alert('error', 'Give the reason for changing the doctor (5 to 300 characters).');
    document.getElementById('qe-reason').focus();
    return;
  }
  const upd = { chief_complaint: complaint || null };
  if (_qeEditable && !_qeDoctorLocked) upd.visit_category = category;
  const { data: saved, error } = await supabase.from('visits').update(upd).eq('id', visitId).select('id');
  let err = error || (!saved?.length ? { message: 'The queue entry was not changed (no right, or it was closed meanwhile).' } : null);
  if (!err && doctorChanged) {
    const { error: dErr } = await supabase.rpc('change_visit_doctor', { p_visit: visitId, p_doctor: doctorId, p_reason: reason });
    err = dErr;
  }

  btn.disabled = false;
  btn.textContent = 'Save Changes';

  if (err) { _alert('error', safeErrorMessage(err, 'Save failed. Please try again.')); return; }

  // Update _doctorMap in case new doctor not yet loaded
  if (doctorId && !_doctorMap[doctorId]) {
    const sel = document.getElementById('qe-doctor');
    _doctorMap[doctorId] = sel.options[sel.selectedIndex]?.textContent || 'Doctor';
  }

  _closeQueueEdit();
  _alert('success', 'Queue entry updated.');
  loadQueue();
}

document.getElementById('qe-close-btn').addEventListener('click', _closeQueueEdit);
document.getElementById('qe-cancel-btn').addEventListener('click', _closeQueueEdit);
document.getElementById('qe-save-btn').addEventListener('click', _saveQueueEdit);
document.getElementById('queue-edit-modal').addEventListener('click', e => {
  if (e.target === document.getElementById('queue-edit-modal')) _closeQueueEdit();
});

// ── Helpers ───────────────────────────────────────
function _resetForm() {
  ['rx-find', 'rx-mobile', 'name', 'complaint', 'abha', 'reg-fee', 'fee', 'surcharge'].forEach(id =>
    document.getElementById(id).value = '');
  _hideUseMobile(); _hidePhoneHint();
  showFieldErrors([], { barEl: document.getElementById('rx-bar-msg') });
  _clearAbhaMarks();
  _clearAbhaNote();
  _lastTToken = null;
  _lastAccessToken = null;
  _setPendingAbhaAddress(null); // don't leak a set-but-unsaved ABHA address into the next patient
  document.getElementById('abha-addr-row').style.display = 'none';
  document.getElementById('demog-warn').classList.remove('show');
  document.getElementById('enroll-step-1').style.display = '';
  document.getElementById('enroll-step-2').style.display = 'none';
  document.getElementById('enroll-step-3').style.display = 'none';
  enrollPanel.style.display = 'none';
  btnEnroll.textContent = '+ Enroll';
  btnEnroll.classList.remove('open');
  verifyPanel.style.display = 'none';
  btnVerifyAbha.textContent = 'Verify';
  btnVerifyAbha.classList.remove('open');
  _closeScanPanel();
  document.getElementById('visit-category').value = 'opd';
  document.getElementById('payment-mode').value = 'cash';
  document.getElementById('payment-ref').value = ''; document.getElementById('payment-ref').style.display = 'none';
  document.getElementById('pay-paid').checked = true;
  _syncPayChips();
  onRequestChk.checked = false;
  onRequestWrap.classList.remove('active');
  surchargeRow.style.display = 'none';
  document.getElementById('ins-note').style.display = 'none';
  const selfPayRadio = document.querySelector('input[name="payer_type"][value="self_pay"]');
  if (selfPayRadio) selfPayRadio.checked = true;
  document.getElementById('opd').value = '';
  document.getElementById('opd').disabled = false;
  _clearTag();
  _updateTotal();
  _applyOpdRule();
}

// Session 322: messages go through the shared top-layer notify() (never hidden behind a modal)
function _alert(type, msg) { notify(msg, type); }

function _hideAlert() { dismissNotify(); }
function _loading(btn, on) { btn.classList.toggle('loading', on); btn.disabled = on; }

function _setAbhaNote(type, msg) {
  const el = document.getElementById('abha-note');
  document.getElementById('abha-note-text').textContent = msg;
  el.className = `abha-note show ${type}`;
}
function _clearAbhaNote() {
  document.getElementById('abha-note').className = 'abha-note';
  document.getElementById('abha-profile-card').classList.remove('show');
}

function _showAbhaProfile(prof, abhaNumber, tToken, accessToken = null) {
  const name   = [prof?.firstName, prof?.middleName, prof?.lastName].filter(Boolean).join(' ') || prof?.name || '';
  const _dobCombined = (prof?.dayOfBirth && prof?.monthOfBirth && prof?.yearOfBirth)
    ? `${prof.dayOfBirth}-${prof.monthOfBirth}-${prof.yearOfBirth}` : null;
  const dob    = _formatDob(_dobCombined ?? prof?.dob ?? prof?.dateOfBirth ?? prof?.yearOfBirth);
  const gender = { M: 'Male', F: 'Female', O: 'Other' }[prof?.gender] ?? (prof?.gender || '—');
  const addr   = prof?.preferredAbhaAddress ?? prof?.phrAddress?.[0] ?? prof?.abhaAddress ?? prof?.healthId ?? '—';
  const mobile = prof?.mobile ?? prof?.mobileNumber ?? prof?.phoneNumber ?? prof?.ABHAProfile?.mobile ?? '';

  // Session 181 correction (Vipul Singh): postal address/PIN code — never
  // extracted anywhere before, though ABDM's /profile/account response (the
  // raw object every verify flow already receives, unstripped) carries them.
  // Field names per ABDM's documented v3 profile schema; console-logged when
  // absent so a live mismatch is easy to spot and correct rather than silently
  // showing nothing with no clue why.
  const postal = prof?.address ?? prof?.Address ?? '';
  const pin    = prof?.pinCode ?? prof?.pincode ?? prof?.pin_code ?? '';
  const district = prof?.districtName ?? prof?.district ?? '';
  const state    = prof?.stateName ?? prof?.state ?? '';
  const postalFull = [postal, district, state].filter(Boolean).join(', ');

  document.getElementById('abha-prof-name').textContent    = name    || '—';
  document.getElementById('abha-prof-number').textContent  = abhaNumber;
  document.getElementById('abha-prof-dob').textContent     = dob;
  document.getElementById('abha-prof-gender').textContent  = gender;
  document.getElementById('abha-prof-mobile').textContent  = mobile ? `+91 ${mobile}` : '—';
  document.getElementById('abha-prof-address').textContent = addr;

  const postalWrap  = document.getElementById('abha-prof-postal-wrap');
  const pincodeWrap = document.getElementById('abha-prof-pincode-wrap');
  if (postalFull) {
    document.getElementById('abha-prof-postal').textContent = postalFull;
    postalWrap.style.display = '';
  } else {
    postalWrap.style.display = 'none';
  }
  if (pin) {
    document.getElementById('abha-prof-pincode').textContent = pin;
    pincodeWrap.style.display = '';
  } else {
    pincodeWrap.style.display = 'none';
  }
  if (!postalFull && !pin) {
    console.log('[ABDM] No address/pinCode in profile response — raw keys:', Object.keys(prof || {}));
  }

  // Photo
  const rawPhoto = prof?.profilePhoto ?? prof?.photo ?? '';
  const photoEl  = document.getElementById('abha-prof-photo');
  const iconEl   = document.getElementById('abha-prof-icon');
  if (rawPhoto) {
    photoEl.src = rawPhoto.startsWith('data:') ? rawPhoto : `data:image/jpeg;base64,${rawPhoto}`;
    photoEl.style.display = '';
    if (iconEl) iconEl.style.display = 'none';
  } else {
    photoEl.style.display = 'none';
    if (iconEl) iconEl.style.display = '';
  }

  document.getElementById('abha-profile-card').classList.add('show');

  // Show / hide action buttons based on tToken availability
  if (tToken) _lastTToken = tToken;
  if (accessToken) _lastAccessToken = accessToken;
  document.getElementById('btn-update-mobile-open').style.display = _lastTToken ? '' : 'none';

  // Session 181 correction 5 (Vipul Singh): ABHA card now loads automatically
  // right alongside the profile — no separate "View ABHA Card" click first.
  // 4 Sep 2026: Verify-by-ABHA-Address never had a tToken (only accessToken, see
  // above), so this branch always fell to "hide the card" for that flow alone —
  // now tries the PHR-login card endpoint too before giving up.
  if (_lastTToken) _autoLoadAbhaCardInline(_lastTToken, 'tToken');
  else if (_lastAccessToken) _autoLoadAbhaCardInline(_lastAccessToken, 'accessToken');
  else document.getElementById('abha-card-inline-wrap').style.display = 'none';

  // Auto-fill demographics from ABHA profile
  if (prof?.gender && !(_patient?.gender)) _setGender(genderCode(prof.gender) || 'O');
  const rawDob = prof?.dob ?? prof?.dateOfBirth;
  if (rawDob) {
    const parts = String(rawDob).split('-');
    const pad2 = (s) => String(s).padStart(2, '0');
    // Convert DD-MM-YYYY → YYYY-MM-DD for date input (Session 195 sandbox find:
    // the PHR-login/ABHA-Address profile response sends unpadded D-M-YYYY, e.g.
    // "3-6-1975" — <input type="date"> silently rejects that as invalid and
    // leaves the field empty, so every part must be zero-padded to 2 digits).
    const iso = parts[0].length === 4
      ? `${parts[0]}-${pad2(parts[1])}-${pad2(parts[2])}`
      : `${parts[2]}-${pad2(parts[1])}-${pad2(parts[0])}`;
    document.getElementById('f-dob').value = iso;
    _calcAgeFromDob(iso);
  }

  // Run demographic match check for returning patients
  _checkDemographicMatch(prof);
  // Session 371B (plan Part C (a), E1 / E4 / E5 / E7): mark the fields that came from ABHA, fill a NEW patient's empty mobile / address
  // from the profile, and look for this person here (ABHA number, then mobile + name + birth year) -- never an automatic merge.
  _afterAbhaProfile(prof, abhaNumber, { name, mobile, postal, district, state, pin });
}

function _calcAgeFromDob(isoDate) {
  if (!isoDate) return;
  const dob   = new Date(isoDate);
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  if (today.getMonth() < dob.getMonth() ||
     (today.getMonth() === dob.getMonth() && today.getDate() < dob.getDate())) age--;
  if (age >= 0) document.getElementById('f-age').value = age;
}

// ── ABHA Card — auto-loads inline in the profile panel (Session 181 correction 5) ──
// Was a separate "View ABHA Card" button opening a modal, requiring an extra
// click before Download ever became available. Now fetches automatically the
// moment a tToken is available (see _showAbhaProfile above) and renders right
// there in the same panel, with Download/Cancel directly beneath the image.
let _abhaCardData = null; // { mimeType, base64 } for the card currently shown inline

async function _autoLoadAbhaCardInline(token, kind = 'tToken') {
  const wrap        = document.getElementById('abha-card-inline-wrap');
  const body        = document.getElementById('abha-card-inline-body');
  const msg         = document.getElementById('abha-card-inline-msg');
  const downloadBtn = document.getElementById('btn-abha-card-inline-download');
  if (!token) { wrap.style.display = 'none'; return; }

  _abhaCardData = null;
  downloadBtn.disabled = true;
  body.innerHTML = '<span style="font-size:12px;color:var(--text-mid)">Loading ABHA card…</span>';
  msg.textContent = '';
  msg.className = 'enroll-msg';
  wrap.style.display = '';

  try {
    // 4 Sep 2026: Verify-by-ABHA-Address authenticates via PHR login, which
    // ABDM fronts with a different endpoint/token (accessToken) than every
    // other verify flow's account-login tToken — see kind='accessToken' caller.
    const res = kind === 'accessToken' ? await downloadPhrCard(token) : await downloadAbhaCard(token);
    _abhaCardData = res;
    body.innerHTML = '';
    const dataUri = `data:${res.mimeType};base64,${res.base64}`;
    const img = document.createElement('img');
    img.className = 'abha-card-inline-img';
    img.src = dataUri;
    img.alt = 'ABHA Card';
    img.title = 'Click to enlarge';
    img.addEventListener('click', () => _openAbhaCardLightbox(dataUri));
    body.appendChild(img);
    // 4 Sep 2026: real cards pack dense small text/QR — 380px inline still
    // isn't enough to read comfortably, so this hint points at the lightbox.
    const hint = document.createElement('div');
    hint.className = 'abha-card-inline-hint';
    hint.textContent = '🔍 Click card to enlarge';
    body.appendChild(hint);
    downloadBtn.disabled = false;
  } catch (err) {
    body.innerHTML = '';
    msg.textContent = safeErrorMessage(err, 'Failed to load ABHA card. Please try again.');
    msg.className = 'enroll-msg error show';
  }
}

// ── ABHA Card lightbox — click-to-enlarge (4 Sep 2026) ──────────────────
function _openAbhaCardLightbox(dataUri) {
  document.getElementById('abha-card-lightbox-img').src = dataUri;
  document.getElementById('abha-card-lightbox-overlay').style.display = '';
}
function _closeAbhaCardLightbox() {
  document.getElementById('abha-card-lightbox-overlay').style.display = 'none';
}
document.getElementById('btn-abha-card-lightbox-close').addEventListener('click', _closeAbhaCardLightbox);
document.getElementById('abha-card-lightbox-overlay').addEventListener('click', (e) => {
  if (e.target.id === 'abha-card-lightbox-overlay') _closeAbhaCardLightbox(); // click outside the image
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.getElementById('abha-card-lightbox-overlay').style.display !== 'none') {
    _closeAbhaCardLightbox();
  }
});

document.getElementById('btn-abha-card-inline-download').addEventListener('click', () => {
  if (!_abhaCardData) return;
  const a = document.createElement('a');
  a.href = `data:${_abhaCardData.mimeType};base64,${_abhaCardData.base64}`;
  a.download = `ABHA_Card_${document.getElementById('abha').value.replace(/-/g, '')}.png`;
  a.click();
});

document.getElementById('btn-abha-card-inline-cancel').addEventListener('click', () => {
  document.getElementById('abha-card-inline-wrap').style.display = 'none';
  _abhaCardData = null;
});

// ── Update Mobile (ABDM §8.1) ─────────────────────
document.getElementById('btn-update-mobile-open').addEventListener('click', () => {
  const panel = document.getElementById('update-mobile-panel');
  const open  = panel.style.display !== 'none';
  panel.style.display = open ? 'none' : '';
  if (!open) {
    document.getElementById('upd-mob-step-1').style.display = '';
    document.getElementById('upd-mob-step-2').style.display = 'none';
    document.getElementById('upd-mob-input').value = '';
    _clearOtpBoxes('upd-mob-otp-boxes');
    document.getElementById('upd-mob-msg').textContent = '';
    _updMobTxnId = null;
  }
});

document.getElementById('btn-upd-mob-send').addEventListener('click', async () => {
  if (!_lastTToken) return;
  const mobile = (document.getElementById('upd-mob-input').value || '').trim();
  if (!/^\d{10}$/.test(mobile)) {
    document.getElementById('upd-mob-msg').textContent = 'Enter a valid 10-digit mobile number.';
    return;
  }
  const btn = document.getElementById('btn-upd-mob-send');
  btn.disabled = true; btn.textContent = 'Sending…';
  document.getElementById('upd-mob-msg').textContent = '';
  try {
    const res = await requestUpdateMobileOtp(_lastTToken, mobile);
    _updMobTxnId = res.txnId;
    document.getElementById('upd-mob-otp-label').textContent =
      res.message ?? `OTP sent to ${mobile}`;
    document.getElementById('upd-mob-step-1').style.display = 'none';
    document.getElementById('upd-mob-step-2').style.display = '';
    _clearOtpBoxes('upd-mob-otp-boxes');
    document.querySelector('#upd-mob-otp-boxes .otp-box')?.focus();
  } catch (err) {
    document.getElementById('upd-mob-msg').textContent = safeErrorMessage(err, 'Could not update mobile number.');
  }
  btn.disabled = false; btn.textContent = 'Send OTP';
});

document.getElementById('btn-upd-mob-verify').addEventListener('click', async () => {
  if (!_lastTToken || !_updMobTxnId) return;
  const otp = _getOtpValue('upd-mob-otp-boxes');
  if (otp.length < 6) { document.getElementById('upd-mob-msg').textContent = 'Please enter the complete 6-digit OTP.'; return; }
  const btn = document.getElementById('btn-upd-mob-verify');
  btn.disabled = true; btn.textContent = 'Verifying…';
  document.getElementById('upd-mob-msg').textContent = '';
  try {
    await verifyUpdateMobileOtp(_lastTToken, _updMobTxnId, otp);
    document.getElementById('upd-mob-msg').textContent = '✓ Mobile updated successfully.';
    document.getElementById('upd-mob-msg').style.color = 'var(--green-deep)';
    // 27 Aug 2026 — only set when this panel was auto-opened from the existing-ABHA
    // enrollment mismatch flow (see its own comment). ABDM's verify-update-mobile
    // response doesn't carry a fresh profile object (same gap as the CRT_ABHA_109 fix
    // earlier this session), so patch the one field already known correct — it's the
    // exact number that just verified — before finally showing the card.
    if (_pendingExistingAbha) {
      const { prof, fmt, existingTToken } = _pendingExistingAbha;
      const updatedMobile = document.getElementById('upd-mob-input').value?.trim()
        || _enrollMobile; // input is blank on the auto-sent path; falls back to the mobile that was actually OTP'd
      prof.mobile = updatedMobile; prof.mobileNumber = updatedMobile; prof.phoneNumber = updatedMobile;
      _showAbhaProfile(prof, fmt, existingTToken);
      _pendingExistingAbha = null;
    }
    setTimeout(() => {
      document.getElementById('update-mobile-panel').style.display = 'none';
      document.getElementById('upd-mob-msg').style.color = '';
    }, 2000);
  } catch (err) {
    document.getElementById('upd-mob-msg').textContent = safeErrorMessage(err, 'Could not update mobile number.');
  }
  btn.disabled = false; btn.textContent = 'Verify & Update';
});

document.getElementById('btn-upd-mob-back').addEventListener('click', () => {
  document.getElementById('upd-mob-step-1').style.display = '';
  document.getElementById('upd-mob-step-2').style.display = 'none';
  _clearOtpBoxes('upd-mob-otp-boxes');
  document.getElementById('upd-mob-msg').textContent = '';
  _updMobTxnId = null;
});

function _formatDob(dob) {
  if (!dob) return '—';
  const parts = String(dob).split('-');
  if (parts.length === 3 && parts[0].length === 4) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`; // YYYY-MM-DD → DD/MM/YYYY
  }
  if (parts.length === 3 && parts[2].length === 4) {
    return `${parts[0]}/${parts[1]}/${parts[2]}`; // DD-MM-YYYY → DD/MM/YYYY
  }
  return dob;
}

// ── ABHA Enrollment ───────────────────────────────
let _enrollTxnId       = null;
let _enrollMobile      = null;
let _pendingAbhaResponse = null; // stores byAadhaar response when needsMobileOtp=true
let _existingAbhaAadhaar  = null; // saved when ABDM-1008 (already enrolled)
let _existingAadhaarTxnId = null;
// { prof, fmt, tToken } | null — set when an already-existing ABHA is resolved
// (isExisting branch, or the Aadhaar-login "view existing profile" round trip) so
// that if the receptionist then picks "Create New ABHA Address", btn-set-abha-addr
// can render the ABHA Profile card + ABHA Card showing the NEW address. Real
// correction from Dr. Venkatesh: this path used to end with only a toast.
let _newAddrExistingProfile = null;

const btnEnroll  = document.getElementById('btn-enroll-abha');
const enrollPanel = document.getElementById('abha-enroll-panel');

btnEnroll.addEventListener('click', () => {
  const isOpen = enrollPanel.style.display !== 'none';
  _closeAllAbhaPanels();
  if (!isOpen) {
    enrollPanel.style.display = '';
    btnEnroll.textContent = '✕ Cancel';
    btnEnroll.classList.add('open');
    _clearAadhaarBox('enroll-aadhaar');
    document.getElementById('enroll-aadhaar').type = 'password';
    document.getElementById('btn-toggle-aadhaar').textContent = '👁';
    _clearOtpBoxes('enroll-otp-boxes');
    document.getElementById('enroll-comm-mobile').value = '';
    document.getElementById('enroll-step-1').style.display = '';
    document.getElementById('enroll-step-2').style.display = 'none';
    _setEnrollMsg('', '');
    _pendingExistingAbha = null; // defensive — never let a stale mismatch-flow carry into a fresh enrollment
    _newAddrExistingProfile = null;
  }
});

function _switchToEnroll() {
  _closeAllAbhaPanels();
  enrollPanel.style.display = '';
  btnEnroll.textContent = '✕ Cancel';
  btnEnroll.classList.add('open');
  _clearAadhaarBox('enroll-aadhaar');
  document.getElementById('enroll-aadhaar').type = 'password';
  document.getElementById('btn-toggle-aadhaar').textContent = '👁';
  _clearOtpBoxes('enroll-otp-boxes');
  document.getElementById('enroll-comm-mobile').value = '';
  document.getElementById('enroll-step-1').style.display = '';
  document.getElementById('enroll-step-2').style.display = 'none';
  _setEnrollMsg('info', 'Enter your Aadhaar number to create ABHA.');
  _pendingExistingAbha = null; // defensive — never let a stale mismatch-flow carry into a fresh enrollment
  _newAddrExistingProfile = null;
}
window._switchToEnroll = _switchToEnroll;

// ── OTP Resend rate-limiter (60s cooldown, max 2 resends) ─────
function _makeResendLimiter(btnId) {
  const btn = document.getElementById(btnId);
  let count = 0, timerId = null;
  function _startCountdown() {
    clearInterval(timerId);
    btn.disabled = true;
    let secs = 60;
    // 4 Sep 2026: ⏱ prefix + the .btn-otp-resend restyle (amber fill, no more
    // opacity fade while disabled) make the live countdown much easier to
    // spot next to the OTP boxes — was plain gray text easy to miss.
    btn.textContent = `⏱ Resend in ${secs}s`;
    timerId = setInterval(() => {
      secs--;
      if (secs > 0) { btn.textContent = `⏱ Resend in ${secs}s`; return; }
      clearInterval(timerId); timerId = null;
      btn.disabled = count >= 2;
      btn.textContent = count >= 2 ? '⏱ Max attempts — wait 30 min' : '↻ Resend OTP';
    }, 1000);
  }
  return {
    arm()      { _startCountdown(); },
    onResend() { count++; },
    reset()    { clearInterval(timerId); timerId = null; count = 0; btn.disabled = false; btn.textContent = '↻ Resend OTP'; },
  };
}
const _verifyResendLim = _makeResendLimiter('btn-verify-resend');
const _aadResendLim    = _makeResendLimiter('btn-aad-resend');
const _mobResendLim    = _makeResendLimiter('btn-mob-resend');
const _addrResendLim   = _makeResendLimiter('btn-addr-resend');
const _enrollResendLim = _makeResendLimiter('btn-resend-otp');
// 4 Sep 2026: Find ABHA's Resend button had no real cooldown behind it (unlike
// its 4 siblings above) — was a plain "go back and re-enter mobile" click with
// no rate limiting at all. Wired to the same 60s/max-2 limiter for consistency.
const _findResendLim   = _makeResendLimiter('btn-find-resend');

// ── 6-box OTP helpers ──────────────────────────────
function _setupOtpBoxes(containerId) {
  const boxes = [...document.querySelectorAll(`#${containerId} .otp-box`)];
  boxes.forEach((box, i) => {
    box.addEventListener('input', e => {
      const v = e.target.value.replace(/\D/g, '');
      e.target.value = v ? v[v.length - 1] : '';
      if (v && i < 5) boxes[i + 1].focus();
    });
    box.addEventListener('keydown', e => {
      if (e.key === 'Backspace' && !box.value && i > 0) boxes[i - 1].focus();
    });
    box.addEventListener('paste', e => {
      e.preventDefault();
      const txt = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '');
      boxes.forEach((b, idx) => { b.value = txt[idx] || ''; });
      boxes[Math.min(txt.length, 5)].focus();
    });
  });
}
function _getOtpValue(containerId) {
  return [...document.querySelectorAll(`#${containerId} .otp-box`)].map(b => b.value).join('');
}
function _clearOtpBoxes(containerId) {
  document.querySelectorAll(`#${containerId} .otp-box`).forEach(b => { b.value = ''; });
}
// Initialise all OTP box groups
_setupOtpBoxes('enroll-otp-boxes');
_setupOtpBoxes('enroll-mob-otp-boxes');
_setupOtpBoxes('enroll-existing-otp-boxes');
_setupOtpBoxes('upd-mob-otp-boxes');
// 4 Sep 2026 — Verify Existing ABHA's 4 methods + the standalone Find ABHA
// panel converted from a single 6-digit text input to the same 6-box style.
_setupOtpBoxes('verify-otp-boxes');
_setupOtpBoxes('aad-otp-boxes');
_setupOtpBoxes('mob-otp-boxes');
_setupOtpBoxes('addr-otp-boxes');
_setupOtpBoxes('find-otp-boxes');

// ── Aadhaar show/hide toggle ──────────────────────
document.getElementById('btn-toggle-aadhaar').addEventListener('click', () => {
  const inp = document.getElementById('enroll-aadhaar');
  const btn = document.getElementById('btn-toggle-aadhaar');
  if (inp.type === 'password') { inp.type = 'text';     btn.textContent = '🙈'; }
  else                         { inp.type = 'password'; btn.textContent = '👁'; }
});
// §394 (owner, 1 Nov 2026): both Aadhaar boxes group "1234 5678 9012", digits only, "N of 12 digits"; the verify box gets the same eye
const _AADHAAR_COUNTER = { 'enroll-aadhaar': 'enroll-aadhaar-count', 'verify-aadhaar-input': 'verify-aadhaar-count' };
Object.entries(_AADHAAR_COUNTER).forEach(([id, cnt]) => wireAadhaarBox(document.getElementById(id), document.getElementById(cnt)));
document.getElementById('btn-toggle-verify-aadhaar').addEventListener('click', () => {
  const inp = document.getElementById('verify-aadhaar-input');
  const btn = document.getElementById('btn-toggle-verify-aadhaar');
  if (inp.type === 'password') { inp.type = 'text';     btn.textContent = '🙈'; }
  else                         { inp.type = 'password'; btn.textContent = '👁'; }
});
// empties an Aadhaar box (the number never stays in the page) and resets its counter + eye
function _clearAadhaarBox(id) {
  const inp = document.getElementById(id);
  inp.value = '';
  inp.type = 'password';
  const cnt = document.getElementById(_AADHAAR_COUNTER[id]);
  if (cnt) cnt.textContent = '0 of 12 digits';
  const eye = document.getElementById(id === 'enroll-aadhaar' ? 'btn-toggle-aadhaar' : 'btn-toggle-verify-aadhaar');
  if (eye) eye.textContent = '👁';
}
// "XXXX XXXX 9012" on the OTP step (only the last 4 digits ever reach the page after the number is accepted)
function _showMaskedAadhaar(id, digits) {
  const el = document.getElementById(id);
  if (!el) return;
  const m = digits ? maskAadhaar(digits) : '';
  el.textContent = m ? `Aadhaar: ${m}` : '';
  el.hidden = !m;
}

// ── ABHA Account Exists modal ─────────────────────
// Per ABDM demo feedback (Vipul Singh, Session 170): when Aadhaar-based
// enrollment finds an ABHA already linked, the receptionist gets 2 real
// choices — carry on with that existing account, or (per the ABDM V3 "Step 6"
// suggestion/custom-address APIs) mint a new ABHA Address for the SAME
// existing ABHA number. Note: today's Aadhaar-lookup APIs (enrollABHA /
// verifyAadhaarLogin) only ever resolve to a single profile, not a list —
// unlike the Mobile-login flow's accounts[] picker — so "Continue with
// Existing" goes straight to that one profile rather than a selection step.
// If ABDM's sandbox is ever seen returning more than one for the same
// Aadhaar, add a picker here then.
let _abhaExistsPendingAction = null;
let _abhaExistsNewAddrTxnId  = null;
function _maskAbha(fmt) {
  const p = fmt.split('-');
  return p.length === 4 ? `xx-xxxx-xxxx-${p[3]}` : fmt.replace(/\d(?=\d{4})/g, 'x');
}
function _showAbhaExistsModal(maskedAbha, onContinueExisting, subMsg, newAddrTxnId) {
  const base = maskedAbha
    ? `We have found ABHA <strong>${maskedAbha}</strong> linked to the Aadhaar provided.`
    : 'We have found an existing ABHA account linked to the Aadhaar provided.';
  document.getElementById('abha-exists-msg').innerHTML = subMsg
    ? `${base}<br><span style="display:block;margin-top:6px;font-size:12px;color:#c17f24">${subMsg}</span>`
    : base;
  document.getElementById('abha-exists-overlay').style.display = '';
  _abhaExistsPendingAction = onContinueExisting;
  _abhaExistsNewAddrTxnId  = newAddrTxnId ?? null;
}
document.getElementById('btn-abha-exists-continue').addEventListener('click', async () => {
  document.getElementById('abha-exists-overlay').style.display = 'none';
  if (typeof _abhaExistsPendingAction === 'function') {
    await _abhaExistsPendingAction();
    _abhaExistsPendingAction = null;
  }
});
document.getElementById('btn-abha-exists-newaddr').addEventListener('click', async () => {
  document.getElementById('abha-exists-overlay').style.display = 'none';
  await _startNewAbhaAddressFlow(_abhaExistsNewAddrTxnId);
  _abhaExistsNewAddrTxnId = null;
});

// Reuses the existing Step 3 "choose/create ABHA Address" panel (built for
// brand-new ABHA creation) to mint a NEW ABHA Address for an ALREADY-EXISTING
// account — same underlying getAbhaSuggestions()/setAbhaAddress() calls
// (ABDM V3 enrol/suggestion + enrol/abha-address), just entered from a
// different starting point.
async function _startNewAbhaAddressFlow(txnId) {
  if (!txnId) {
    _setEnrollMsg('error', 'Session expired — please verify the Aadhaar OTP again to request a new ABHA Address.');
    return;
  }
  // Real bug found live (Session 170): when ABDM's "already exists" response doesn't
  // directly carry the ABHA Number (only "Continue with Existing" resolves it, via a
  // separate Aadhaar-login OTP round trip), clicking straight into "Create New ABHA"
  // left the #abha field empty. Registration then couldn't match this patient by ABHA
  // Number, the phone match also missed on a data-entry variant, and a full duplicate
  // patient record got created with the new address but no ABHA Number attached at
  // all. Require the number to be confirmed first — safer than silently creating an
  // address-only record with no reliable way back to the right patient.
  if (!document.getElementById('abha').value.trim()) {
    enrollPanel.style.display = '';
    btnEnroll.textContent = '✕ Cancel';
    btnEnroll.classList.add('open');
    document.getElementById('enroll-step-1').style.display = 'none';
    document.getElementById('enroll-step-2').style.display = 'none';
    document.getElementById('enroll-step-2b').style.display = 'none';
    document.getElementById('enroll-step-3').style.display = 'none';
    document.getElementById('enroll-step-existing').style.display = 'none';
    _setEnrollMsg('error', 'This account\'s ABHA Number isn\'t confirmed yet. Click "Continue with Existing" first to verify it — this prevents creating a duplicate patient record — then you can add a new ABHA Address.');
    return;
  }
  _lastEnrollTxnId = txnId; // btn-set-abha-addr reads this global on save
  enrollPanel.style.display = '';
  btnEnroll.textContent = '✕ Cancel';
  btnEnroll.classList.add('open');
  document.getElementById('enroll-step-1').style.display = 'none';
  document.getElementById('enroll-step-2').style.display = 'none';
  document.getElementById('enroll-step-2b').style.display = 'none';
  document.getElementById('enroll-step-existing').style.display = 'none';
  document.getElementById('enroll-step-3').style.display = '';
  _setEnrollMsg('info', 'This ABHA account already exists — choose a new ABHA Address for it below.');
  await _loadAbhaSuggestions(txnId);
}

// ── Existing ABHA: fetch profile via Aadhaar login when ABDM-1008 ─────────────
async function _fetchExistingAbhaProfile() {
  const aadhaar = _existingAbhaAadhaar;
  if (!aadhaar) return _setEnrollMsg('error', 'Aadhaar not available. Please re-enter.');
  const btn = document.getElementById('btn-view-existing-profile');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending OTP…'; }
  _setEnrollMsg('info', 'Sending OTP to Aadhaar-linked mobile…');
  try {
    const res = await requestAadhaarLoginOtp(aadhaar);
    _existingAadhaarTxnId = res.txnId;
    _clearAadhaarBox('enroll-aadhaar');
    document.getElementById('enroll-step-1').style.display    = 'none';
    document.getElementById('enroll-step-existing').style.display = '';
    _setEnrollMsg('info', 'OTP sent. Enter it below to view the ABHA profile.');
  } catch (err) {
    _setEnrollMsg('error', safeErrorMessage(err, 'Failed to send OTP. Please try again.'));
    if (btn) { btn.disabled = false; btn.textContent = 'View Profile →'; }
  }
}

document.getElementById('btn-existing-verify-otp').addEventListener('click', async () => {
  const otp = _getOtpValue('enroll-existing-otp-boxes');
  if (otp.length < 6)         return _setEnrollMsg('error', 'Please enter the complete 6-digit OTP.');
  if (!_existingAadhaarTxnId) return _setEnrollMsg('error', 'Session expired — please try again.');
  const btn = document.getElementById('btn-existing-verify-otp');
  btn.disabled = true; btn.textContent = 'Verifying…';
  _setEnrollMsg('info', 'Fetching ABHA profile…');
  try {
    const prof = await verifyAadhaarLogin(_existingAadhaarTxnId, otp);
    const abha = prof?.ABHANumber ?? prof?.abhaNumber;
    if (!abha) {
      _setEnrollMsg('error', 'No ABHA found for this Aadhaar.');
      btn.disabled = false; btn.textContent = 'View ABHA Profile';
      return;
    }
    const fmt = _fmtAbha(abha);
    document.getElementById('abha').value = fmt;
    _setAbhaNote('verified', `✓ ABHA found: ${fmt}`);
    if (!document.getElementById('name').value.trim()) {
      const n = [prof.firstName, prof.middleName, prof.lastName].filter(Boolean).join(' ');
      if (n) document.getElementById('name').value = n;
    }
    _showAbhaProfile(prof, fmt, prof.tToken ?? null);
    _newAddrExistingProfile = { prof, fmt, tToken: prof.tToken ?? null };
    _setEnrollMsg('success', `ABHA ${fmt} loaded successfully.`);
    await _linkAbha(prof, fmt, null, true);
    setTimeout(() => {
      enrollPanel.style.display = 'none';
      btnEnroll.textContent = '+ Enroll';
      btnEnroll.classList.remove('open');
      document.getElementById('enroll-step-existing').style.display = 'none';
      document.getElementById('enroll-step-1').style.display = '';
      _clearOtpBoxes('enroll-existing-otp-boxes');
      _existingAbhaAadhaar = null; _existingAadhaarTxnId = null;
    }, 2000);
  } catch (err) {
    _setEnrollMsg('error', safeErrorMessage(err, 'Verification failed. Please try again.'));
    btn.disabled = false; btn.textContent = 'View ABHA Profile';
  }
});

document.getElementById('btn-send-otp').addEventListener('click', async () => {
  const aadhaar = aadhaarDigits(document.getElementById('enroll-aadhaar').value);   // the box keeps digits only (grouped)
  const lenErr = aadhaarLengthError(aadhaar);
  if (lenErr) return _setEnrollMsg('error', lenErr);
  if (!_verhoeff(aadhaar))       return _setEnrollMsg('error', 'Invalid Aadhaar number (checksum failed). Please re-enter.');

  try { await _showConsentModal(); } catch { return; }

  const btn = document.getElementById('btn-send-otp');
  btn.disabled = true; btn.textContent = 'Sending…';
  _setEnrollMsg('info', 'Sending OTP to Aadhaar-linked mobile…');

  try {
    const res = await requestABHAOtp(aadhaar);
    _enrollTxnId         = res.txnId;
    _existingAbhaAadhaar = aadhaar;
    _clearAadhaarBox('enroll-aadhaar'); // clear Aadhaar from DOM
    _showMaskedAadhaar('enroll-aadhaar-masked', aadhaar);
    document.getElementById('enroll-aadhaar').type  = 'password';
    document.getElementById('btn-toggle-aadhaar').textContent = '👁';

    // Pre-fill comm mobile from patient phone if available
    const phone = normaliseMobile(document.getElementById('rx-mobile').value);   // 371B: the Mobile field (the search box is never a phone)
    if (phone.length === 10) document.getElementById('enroll-comm-mobile').value = phone;

    const maskedHint = res.message || 'Check your Aadhaar-linked mobile.';
    document.getElementById('enroll-otp-label').textContent = `OTP — ${maskedHint}`;
    document.getElementById('enroll-step-1').style.display  = 'none';
    document.getElementById('enroll-step-2').style.display  = '';
    document.getElementById('enroll-step-2b').style.display = 'none';
    document.getElementById('enroll-step-3').style.display  = 'none';
    _clearOtpBoxes('enroll-otp-boxes');
    document.querySelector('#enroll-otp-boxes .otp-box')?.focus();
    _setEnrollMsg('info', `✓ ${maskedHint}`);
    _enrollResendLim.arm();
  } catch (err) {
    const alreadyExists = err.message?.includes('ABHA already exists');
    if (alreadyExists) {
      _existingAbhaAadhaar = aadhaar;
      _showAbhaExistsModal(null, _fetchExistingAbhaProfile);
    } else {
      _setEnrollMsg('error', safeErrorMessage(err, 'Failed to send OTP. Please try again.'));
    }
  }
  btn.disabled = false; btn.textContent = 'Send OTP';
});

document.getElementById('btn-resend-otp').addEventListener('click', () => {
  _enrollResendLim.onResend();
  document.getElementById('enroll-step-2').style.display  = 'none';
  document.getElementById('enroll-step-2b').style.display = 'none';
  document.getElementById('enroll-step-3').style.display  = 'none';
  document.getElementById('enroll-step-1').style.display  = '';
  _clearOtpBoxes('enroll-otp-boxes');
  _clearOtpBoxes('enroll-mob-otp-boxes');
  document.getElementById('enroll-comm-mobile').value = '';
  _setEnrollMsg('', '');
  _enrollTxnId = null;
  _showMaskedAadhaar('enroll-aadhaar-masked', null);
});

// Shared helper: handle ABHAProfile from finalize step (used in both CRT_ABHA_108 and 109)
async function _handleAbhaProfileCreated(res) {
  const prof = res.ABHAProfile || res.abhaProfile;
  const abha = prof?.ABHANumber || prof?.abhaNumber;
  const name = prof ? `${prof.firstName || ''} ${prof.lastName || ''}`.trim() : '';
  if (!abha) throw new Error('ABHA number not returned. Please try again.');
  const digits = abha.replace(/\D/g, '');
  const fmt = digits.length === 14
    ? digits.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4')
    : abha;
  document.getElementById('abha').value = fmt;
  _setAbhaNote('verified', `✓ ABHA created: ${fmt}${name ? ' · ' + name : ''}`);
  _lastTToken      = res.tToken ?? null;
  _lastEnrollTxnId = res.txnId ?? null;
  _showAbhaProfile(prof, fmt, _lastTToken);
  await _linkAbha(prof, fmt, null, true); // enrollment — Aadhaar-verified, skip demographic gate
  if (_lastEnrollTxnId) {
    document.getElementById('enroll-step-2').style.display  = 'none';
    document.getElementById('enroll-step-2b').style.display = 'none';
    document.getElementById('enroll-step-3').style.display  = '';
    _setEnrollMsg('info', 'ABHA created! Now choose your ABHA Address.');
    await _loadAbhaSuggestions(_lastEnrollTxnId);
  } else {
    _setEnrollMsg('success', `ABHA ${fmt} created successfully.`);
    setTimeout(() => {
      enrollPanel.style.display = 'none';
      btnEnroll.textContent = '+ Enroll';
      btnEnroll.classList.remove('open');
    }, 2000);
  }
}

// Step 2 verify: calls enrollABHA (byAadhaar first call).
// If ABDM returns ABHAProfile → done (CRT_ABHA_108: mobiles matched).
// If ABDM returns needsMobileOtp → show Step 2.5 (CRT_ABHA_109: mobiles differ, OTP sent to comm mobile).
document.getElementById('btn-verify-otp').addEventListener('click', async () => {
  const otp    = _getOtpValue('enroll-otp-boxes');
  const mobile = document.getElementById('enroll-comm-mobile').value.trim();
  if (otp.length < 6)             return _setEnrollMsg('error', 'Please enter the complete 6-digit OTP.');
  if (!/^\d{10}$/.test(mobile))   return _setEnrollMsg('error', 'Please enter a valid 10-digit communication mobile number.');
  if (!_enrollTxnId)              return _setEnrollMsg('error', 'Session expired — please send OTP again.');
  _enrollMobile = mobile; // save for subsequent steps

  const btn = document.getElementById('btn-verify-otp');
  btn.disabled = true; btn.textContent = 'Verifying…';
  _setEnrollMsg('info', 'Verifying OTP with ABDM…');

  try {
    const res = await enrollABHA(_enrollTxnId, otp, _enrollMobile);
    console.log('[ABDM] enrollABHA response:', JSON.stringify(res));

    // M1 spec: isNew:false — existing ABHA returned directly in response, no second OTP
    if (res.isExisting) {
      const prof = res.ABHAProfile || res.abhaProfile;
      const abha = prof?.ABHANumber ?? prof?.abhaNumber;
      document.getElementById('enroll-step-2').style.display = 'none';
      _clearOtpBoxes('enroll-otp-boxes');
      if (!abha) {
        _showAbhaExistsModal(null, _fetchExistingAbhaProfile, null, res.txnId ?? _enrollTxnId);
        btn.disabled = false; btn.textContent = 'Verify OTP';
        return;
      }
      const fmt = _fmtAbha(abha);
      document.getElementById('abha').value = fmt;
      _setAbhaNote('verified', `✓ Existing ABHA: ${fmt}`);
      if (!document.getElementById('name').value.trim()) {
        const n = [prof.firstName, prof.middleName, prof.lastName].filter(Boolean).join(' ');
        if (n) document.getElementById('name').value = n;
      }
      await _linkAbha(prof, fmt, null, true);

      // Detect mobile mismatch between entered comm mobile and profile's registered mobile
      const profMobileClean    = (prof?.mobile ?? prof?.mobileNumber ?? '').replace(/\D/g, '').slice(-10);
      const enteredMobileClean = (_enrollMobile ?? '').replace(/\D/g, '').slice(-10);
      const mobileMismatch     = enteredMobileClean && profMobileClean && enteredMobileClean !== profMobileClean;
      const existingTToken     = res.tToken ?? res.tokens?.token ?? null;
      // Remember this resolved profile so the "Create New ABHA Address" branch of
      // the modal below can show the full ABHA Profile + ABHA Card with the new
      // address once it's set (see btn-set-abha-addr).
      _newAddrExistingProfile  = { prof, fmt, tToken: existingTToken };

      _showAbhaExistsModal(
        _maskAbha(fmt),
        mobileMismatch && existingTToken
          ? async () => {
              // 27 Aug 2026 — real correction from Dr. Venkatesh, same principle as the
              // CRT_ABHA_109 stale-mobile fix earlier this session: the profile card used
              // to be shown HERE, immediately, still carrying the OLD/mismatched mobile —
              // the comm-mobile update OTP hadn't even been sent yet at this point, let
              // alone verified. Now holds off showing the card at all; _pendingExistingAbha
              // (below) tells btn-upd-mob-verify's own success handler to show it AFTER
              // the mobile is actually confirmed updated, with the correct number patched
              // in — mirrors exactly how the new-enrollment CRT_ABHA_109 path already works
              // (profile only ever appears once created/updated, never mid-verification).
              _pendingExistingAbha = { prof, fmt, existingTToken };
              // Close enroll panel
              enrollPanel.style.display = 'none';
              btnEnroll.textContent = '+ Enroll';
              btnEnroll.classList.remove('open');
              // Auto-open Update Mobile panel at OTP step — no need to re-enter mobile
              const upPanel = document.getElementById('update-mobile-panel');
              upPanel.style.display = '';
              document.getElementById('upd-mob-step-1').style.display = 'none';
              document.getElementById('upd-mob-step-2').style.display = '';
              _clearOtpBoxes('upd-mob-otp-boxes');
              _updMobTxnId = null;
              document.getElementById('upd-mob-otp-label').textContent = `Sending OTP to ${_enrollMobile}…`;
              document.getElementById('upd-mob-msg').textContent = '';
              try {
                const mRes = await requestUpdateMobileOtp(existingTToken, _enrollMobile);
                _updMobTxnId = mRes.txnId;
                document.getElementById('upd-mob-otp-label').textContent =
                  mRes.message ?? `OTP sent to ${_enrollMobile} — enter below to update`;
                document.querySelector('#upd-mob-otp-boxes .otp-box')?.focus();
              } catch (mErr) {
                // OTP send failed — fall back to manual step with mobile pre-filled
                document.getElementById('upd-mob-step-1').style.display = '';
                document.getElementById('upd-mob-step-2').style.display = 'none';
                document.getElementById('upd-mob-input').value = _enrollMobile;
                document.getElementById('upd-mob-msg').textContent =
                  'Could not auto-send OTP: ' + (mErr.message || 'Enter mobile and click Send OTP.');
              }
            }
          : () => {
              _showAbhaProfile(prof, fmt, existingTToken);
              setTimeout(() => {
                enrollPanel.style.display = 'none';
                btnEnroll.textContent = '+ Enroll';
                btnEnroll.classList.remove('open');
              }, 1500);
            },
        mobileMismatch && existingTToken
          ? 'Your entered mobile differs from the registered one — click Continue with Existing to update it.'
          : null,
        res.txnId ?? _enrollTxnId
      );
      btn.disabled = false; btn.textContent = 'Verify OTP';
      return;
    }

    if (res.needsMobileOtp) {
      // CRT_ABHA_109: entered mobile ≠ Aadhaar-linked mobile — send OTP to comm mobile
      _pendingAbhaResponse = res;
      _lastTToken          = res.tToken;
      _setEnrollMsg('info', `Sending OTP to ${_enrollMobile}…`);
      try {
        const mobRes = await checkAndGenerateMobileOTP(res.txnId, _enrollMobile);
        _enrollTxnId = mobRes.txnId ?? res.txnId;
      } catch (mobErr) {
        _setEnrollMsg('error', 'Could not send OTP to communication mobile: ' + (mobErr.message || 'Please try again.'));
        btn.disabled = false; btn.textContent = 'Verify OTP';
        return;
      }
      document.getElementById('enroll-step-2').style.display  = 'none';
      document.getElementById('enroll-step-2b').style.display = '';
      document.getElementById('enroll-mob-otp-label').textContent = `Mobile OTP — sent to ${_enrollMobile}`;
      _setEnrollMsg('info', `OTP sent to ${_enrollMobile}. Enter it to complete ABHA setup.`);
    } else {
      // CRT_ABHA_108: mobiles matched — ABHAProfile returned directly
      await _handleAbhaProfileCreated(res);
    }

  } catch (err) {
    const alreadyExists = err.message?.includes('ABHA already exists');
    if (alreadyExists) {
      document.getElementById('enroll-step-2').style.display = 'none';
      _clearOtpBoxes('enroll-otp-boxes');
      _showAbhaExistsModal(null, _fetchExistingAbhaProfile, null, _enrollTxnId);
    } else {
      _setEnrollMsg('error', safeErrorMessage(err, 'Enrollment failed. Please try again.'));
    }
  }

  btn.disabled = false; btn.textContent = 'Verify OTP';
});

// Step 2.5: verify comm mobile OTP (CRT_ABHA_109 — mobile ≠ Aadhaar-linked)
document.getElementById('btn-verify-mobile-otp').addEventListener('click', async () => {
  const mobileOtp = _getOtpValue('enroll-mob-otp-boxes');
  if (mobileOtp.length < 6) return _setEnrollMsg('error', 'Please enter the complete 6-digit OTP.');
  if (!_enrollTxnId)         return _setEnrollMsg('error', 'Session expired — please restart enrollment.');

  const btn = document.getElementById('btn-verify-mobile-otp');
  btn.disabled = true; btn.textContent = 'Verifying…';
  _setEnrollMsg('info', 'Verifying communication mobile OTP…');

  try {
    await verifyCommMobileOtp(_enrollTxnId, mobileOtp);
    // 27 Aug 2026 — real bug found live-reviewing this exact CRT_ABHA_109 flow with Dr.
    // Venkatesh: ABDM's own verify_comm_mobile_otp response confirms the mobile is "now
    // successfully linked" server-side, but that response doesn't carry a full updated
    // ABHAProfile (just txnId/authResult/message/accounts) — and _pendingAbhaResponse
    // still holds the profile snapshot from BEFORE this call, carrying whatever mobile
    // (often the Aadhaar-linked one, or null) ABDM's first byAadhaar response returned.
    // Without this, the profile card / ABHA card shown right after would silently show
    // the wrong (or missing) mobile despite the real account already being correctly
    // updated — patch the one field we already know is now correct (it's the exact
    // number that just verified) before handing off to the shared profile-created path.
    const prof = _pendingAbhaResponse?.ABHAProfile ?? _pendingAbhaResponse?.abhaProfile;
    if (prof) { prof.mobile = _enrollMobile; prof.mobileNumber = _enrollMobile; prof.phoneNumber = _enrollMobile; }
    await _handleAbhaProfileCreated(_pendingAbhaResponse);
    _pendingAbhaResponse = null;
  } catch (err) {
    _setEnrollMsg('error', safeErrorMessage(err, 'Verification failed. Please try again.'));
  }

  btn.disabled = false; btn.textContent = 'Verify & Complete ABHA';
});

// ── Enrollment Step 3: ABHA Address ───────────────
async function _loadAbhaSuggestions(txnId) {
  const list = document.getElementById('abha-suggestions-list');
  list.innerHTML = '<div style="font-size:12px;color:var(--text-muted)">Loading suggestions…</div>';
  try {
    const res   = await getAbhaSuggestions(txnId);
    const addrs = res.abhaAddressList ?? res.ABHAAddressList ?? [];
    if (!addrs.length) { list.innerHTML = ''; return; }
    list.innerHTML = addrs.map((a, i) =>
      `<div class="abha-sug-item${i===0?' selected':''}" data-addr="${a}" data-onclick="_selectSuggestedAddr" data-onclick-a0="@this">
        <input type="radio" name="abha-sug" value="${a}"${i===0?' checked':''}/>
        <span class="abha-sug-text">${a}</span>
      </div>`
    ).join('');
  } catch (err) {
    // Real gap found live (Session 170): a failed suggestion fetch (e.g. ABDM's
    // sandbox itself returning a 500 on its Address endpoint — seen live, not
    // something in our code) silently left the box empty with zero explanation.
    // The custom-address text field below still works independently of this —
    // say so, since it's the immediate workaround.
    list.innerHTML = `<div style="font-size:12px;color:var(--gold)">⚠ Could not load address suggestions: ${_esc(safeErrorMessage(err, 'ABDM service error.'))}<br>You can still type a custom address below.</div>`;
  }
}

window._selectSuggestedAddr = (el) => {
  document.querySelectorAll('.abha-sug-item').forEach(x => x.classList.remove('selected'));
  el.classList.add('selected');
  el.querySelector('input').checked = true;
  document.getElementById('enroll-custom-addr').value = '';
};

document.getElementById('btn-set-abha-addr').addEventListener('click', async () => {
  const selected = document.querySelector('.abha-sug-item.selected input');
  const custom   = document.getElementById('enroll-custom-addr').value.trim();
  const chosen   = custom || selected?.value;
  if (!chosen)       return _setEnrollMsg('error', 'Please select or enter an ABHA address.');
  if (!_lastEnrollTxnId) return _setEnrollMsg('error', 'Session expired. Please restart enrollment.');

  const btn = document.getElementById('btn-set-abha-addr');
  btn.disabled = true; btn.textContent = 'Setting…';

  try {
    const addrResult = await setAbhaAddress(_lastEnrollTxnId, chosen);
    const savedAddr = addrResult?.preferredAbhaAddress ?? (chosen + '@sbx');
    document.getElementById('abha-prof-address').textContent = savedAddr;
    _setEnrollMsg('success', `✓ ABHA Address set: ${savedAddr}`);
    // Also surface it on the persistent note under the main ABHA Number field —
    // the enroll panel (and this message) auto-closes in 2s. When the ABHA Profile
    // card IS rendered (see _newAddrExistingProfile below) this is belt-and-braces;
    // when it isn't (no profile was resolved for this account) it's the only place
    // the new address is visible on the registration form. Real bug found live,
    // Session 170.
    const abhaNum = document.getElementById('abha').value.trim();
    _setAbhaNote('verified', `✓ ABHA ${abhaNum ? abhaNum + ' — ' : ''}Address: ${savedAddr}`);
    // Also a proper toast — the small note line above was easy to miss while
    // attention was on the suggestion list that's about to auto-collapse.
    _alert('success', `✓ New ABHA Address created: ${savedAddr}`);
    // Always remember it, even with no patient row yet (brand-new registration) —
    // createPatient() picks this up on final submit. Write straight to the DB too
    // when a patient row already exists, same as before. Persisted to
    // sessionStorage (_setPendingAbhaAddress) so a dropped connection or page
    // reload right after this point can't lose an address ABDM already created —
    // real data loss confirmed live, Session 170 (see abdm_audit_logs).
    _setPendingAbhaAddress(savedAddr);
    if (_patient?.id) {
      await supabase.from('patients').update({ abha_address: savedAddr }).eq('id', _patient.id);
    }
    // When this address was minted for an ALREADY-EXISTING ABHA (the modal's
    // "Create New ABHA Address" branch), we already hold that account's full
    // profile + tToken — render the ABHA Profile card and ABHA Card showing the
    // NEW address, same as every other resolved-ABHA path. Real correction from
    // Dr. Venkatesh: previously this branch ended with only a toast/note.
    if (_newAddrExistingProfile) {
      const { prof: exProf, fmt: exFmt, tToken: exTok } = _newAddrExistingProfile;
      const merged = {
        ...exProf,
        preferredAbhaAddress: savedAddr,
        abhaAddress: savedAddr,
        phrAddress: [savedAddr],
        healthId: savedAddr,
      };
      _showAbhaProfile(merged, exFmt || document.getElementById('abha').value.trim(), exTok);
      _newAddrExistingProfile = null;
    }
    setTimeout(() => {
      enrollPanel.style.display = 'none';
      btnEnroll.textContent = '+ Enroll';
      btnEnroll.classList.remove('open');
    }, 2000);
  } catch (err) {
    _setEnrollMsg('error', safeErrorMessage(err, 'Failed to set address. Please try again.'));
  }

  btn.disabled = false; btn.textContent = 'Set ABHA Address';
});

function _setEnrollMsg(type, msg) {
  const el = document.getElementById('enroll-msg');
  el.textContent = msg;
  el.className = `enroll-msg${type ? ' show ' + type : ''}`;
}

// ── ABHA Verify (existing ABHA holder) ────────────
let _verifyTxnId = null;
// Session 181 correction: which OTP delivery target ('aadhaar'|'mobile') the
// staff chose for the in-progress Verify-by-ABHA-Number attempt — set on Send
// OTP, read again on Verify OTP so both calls agree on the ABDM scope used.
let _verifyAbhaAuthMethod = 'aadhaar';

const btnVerifyAbha = document.getElementById('btn-verify-abha');
const verifyPanel   = document.getElementById('abha-verify-panel');

function _closeAllAbhaPanels() {
  enrollPanel.style.display = 'none';
  btnEnroll.textContent = '+ Enroll';
  btnEnroll.classList.remove('open');
  verifyPanel.style.display = 'none';
  btnVerifyAbha.textContent = 'Verify';
  btnVerifyAbha.classList.remove('open');
  document.getElementById('abha-find-panel').style.display = 'none';
  document.getElementById('btn-find-abha').textContent = '🔍 Patient has ABHA but no card? Fetch by mobile →';
  document.getElementById('btn-find-abha').classList.remove('open');
  _verifyResendLim.reset(); _aadResendLim.reset(); _mobResendLim.reset(); _addrResendLim.reset(); _enrollResendLim.reset(); _findResendLim.reset();
  _closeScanPanel();
}

btnVerifyAbha.addEventListener('click', () => {
  const isOpen = verifyPanel.style.display !== 'none';
  _closeAllAbhaPanels();
  if (!isOpen) {
    verifyPanel.style.display = '';
    btnVerifyAbha.textContent = '✕ Cancel';
    btnVerifyAbha.classList.add('open');
    document.getElementById('verify-abha-input').value = '';
    _clearOtpBoxes('verify-otp-boxes');
    document.getElementById('verify-step-1').style.display = '';
    document.getElementById('verify-step-2').style.display = 'none';
    _setVerifyMsg('', '');
    _verifyTxnId = null;
  }
});

// ── Find ABHA panel (standalone — separate from Verify) ──────────────────────
const btnFindAbha = document.getElementById('btn-find-abha');
const findPanel   = document.getElementById('abha-find-panel');

btnFindAbha.addEventListener('click', () => {
  const isOpen = findPanel.style.display !== 'none';
  _closeAllAbhaPanels();
  if (!isOpen) {
    findPanel.style.display = '';
    btnFindAbha.textContent = '✕ Cancel fetch';
    btnFindAbha.classList.add('open');
    document.getElementById('find-mobile-input').value = '';
    document.getElementById('find-step-1').style.display = '';
    document.getElementById('find-step-2').style.display = 'none';
    document.getElementById('find-step-3').style.display = 'none';
    document.getElementById('find-no-abha-hint').style.display = 'none';
    _setFindMsg('', '');
    _findMobileTxnId = null; _findTToken = null; _findVerifyTxnId = null;
    _findSelectedAbha = null; _findAccounts = [];
  }
});

function _setFindMsg(type, msg) {
  const el = document.getElementById('find-msg');
  el.textContent = msg;
  el.className = `enroll-msg${type ? ' show ' + type : ''}`;
}

// Find ABHA panel — official private-integrator VRFY_ABHA_301 flow:
// Step 1: Mobile → sendMobileLoginOtp → OTP sent to ABHA-linked mobile
// Step 2: OTP → verifyMobileLoginOtp → accounts[] + T-token from /login/verify
//   If 1 account: auto-call loginVerifyUser → full profile → auto-fill
//   If multiple:  show account picker → user confirms → loginVerifyUser → auto-fill
let _findMobileTxnId  = null;   // txnId from sendMobileLoginOtp
let _findTToken        = null;   // T-token from verifyMobileLoginOtp (valid 5 min)
let _findVerifyTxnId  = null;   // txnId from verifyMobileLoginOtp (for loginVerifyUser)
let _findSelectedAbha = null;   // ABHA account object selected by user
let _findAccounts     = [];     // accounts[] from verifyMobileLoginOtp

// Step 1: Enter mobile → send OTP via /profile/login/request/otp (VRFY_ABHA_301)
document.getElementById('btn-find-search').addEventListener('click', async () => {
  const mobile = document.getElementById('find-mobile-input').value.trim();
  if (!/^\d{10}$/.test(mobile)) return _setFindMsg('error', 'Mobile must be 10 digits.');
  const btn = document.getElementById('btn-find-search');
  btn.disabled = true; btn.textContent = 'Sending OTP…';
  document.getElementById('find-no-abha-hint').style.display = 'none';
  _setFindMsg('info', 'Sending OTP to registered mobile…');
  try {
    const res = await sendMobileLoginOtp(mobile);
    _findMobileTxnId = res.txnId;
    _clearOtpBoxes('find-otp-boxes');
    document.getElementById('find-otp-label').textContent = res.message || 'OTP sent to ABHA-linked mobile';
    document.getElementById('find-step-1').style.display = 'none';
    document.getElementById('find-step-3').style.display = '';
    document.querySelector('#find-otp-boxes .otp-box')?.focus();
    _setFindMsg('info', '✓ OTP sent. Enter the OTP the patient received.');
    _findResendLim.arm();
  } catch (err) {
    _setFindMsg('error', safeErrorMessage(err, 'Could not send OTP.'));
    document.getElementById('find-no-abha-hint').style.display = '';
  }
  btn.disabled = false; btn.textContent = 'Send OTP';
});

window._selectFindAbha = (el, idx) => {
  document.querySelectorAll('#find-accounts-list .abha-acc-item').forEach(x => x.classList.remove('selected'));
  el.classList.add('selected');
  _findSelectedAbha = _findAccounts[idx];
};

// "Change Mobile" in account picker → back to step 1
document.getElementById('btn-find-change-mobile').addEventListener('click', () => {
  document.getElementById('find-step-2').style.display = 'none';
  document.getElementById('find-step-1').style.display = '';
  document.getElementById('find-mobile-input').value = '';
  _findMobileTxnId = null; _findTToken = null; _findVerifyTxnId = null;
  _findSelectedAbha = null; _findAccounts = [];
  _setFindMsg('', '');
});

// "Resend OTP" in OTP step → back to step 1 to re-enter mobile
document.getElementById('btn-find-resend').addEventListener('click', () => {
  _findResendLim.onResend();
  document.getElementById('find-step-3').style.display = 'none';
  document.getElementById('find-step-1').style.display = '';
  document.getElementById('find-mobile-input').value = '';
  _findMobileTxnId = null; _findTToken = null; _findVerifyTxnId = null;
  _findSelectedAbha = null; _findAccounts = [];
  _setFindMsg('info', 'Enter the patient\'s mobile number.');
});

// Step 2: Verify OTP → /login/verify returns accounts[] + T-token
document.getElementById('btn-find-verify-otp').addEventListener('click', async () => {
  const otp = _getOtpValue('find-otp-boxes');
  if (!otp || !_findMobileTxnId)
    return _setFindMsg('error', !otp ? 'Enter OTP.' : 'Session expired. Enter mobile again.');
  const btn = document.getElementById('btn-find-verify-otp');
  btn.disabled = true; btn.textContent = 'Verifying…';
  _setFindMsg('info', 'Verifying OTP with ABDM…');
  try {
    const res = await verifyMobileLoginOtp(_findMobileTxnId, otp);
    const accounts = res.accounts ?? [];
    if (!accounts.length) throw new Error('No ABHA linked to this mobile number.');
    _findTToken      = res.token ?? null;
    _findVerifyTxnId = res.txnId ?? _findMobileTxnId;
    _findAccounts    = accounts;
    if (accounts.length === 1) {
      _setFindMsg('info', 'ABHA found — auto-filling details…');
      await _applyFindAccount(accounts[0]);
    } else {
      _findSelectedAbha = accounts[0];
      document.getElementById('find-accounts-list').innerHTML = accounts.map((a, i) =>
        `<div class="abha-acc-item${i===0?' selected':''}" data-abha="${a.ABHANumber}"
              data-onclick="_selectFindAbha" data-onclick-a0="@this" data-onclick-a1="${i}">
          <div class="abha-acc-num">${a.ABHANumber ?? '—'}</div>
          <div class="abha-acc-info">${a.name ?? ''} · ${{ M:'Male', F:'Female', O:'Other' }[a.gender] ?? (a.gender ?? '')}</div>
        </div>`
      ).join('');
      document.getElementById('find-step-3').style.display = 'none';
      document.getElementById('find-step-2').style.display = '';
      _setFindMsg('info', `${accounts.length} ABHAs found — select the patient's account.`);
    }
  } catch (err) { _setFindMsg('error', safeErrorMessage(err, 'Verification failed. Please try again.')); }
  btn.disabled = false; btn.textContent = 'Fetch ABHA Details';
});

// Step 3 (multi-ABHA only): Confirm account selection → auto-fill from accounts[] data
document.getElementById('btn-find-confirm').addEventListener('click', async () => {
  if (!_findSelectedAbha)
    return _setFindMsg('error', 'Session expired. Enter mobile again.');
  const btn = document.getElementById('btn-find-confirm');
  btn.disabled = true; btn.textContent = 'Confirming…';
  try {
    await _applyFindAccount(_findSelectedAbha);
  } catch (err) { _setFindMsg('error', safeErrorMessage(err, 'Could not apply profile.')); }
  btn.disabled = false; btn.textContent = 'Confirm Selection';
});

async function _applyFindAccount(account) {
  const abha = account.ABHANumber ?? account.abhaNumber;
  if (!abha) { _setFindMsg('error', 'ABHA number not returned.'); return; }
  const fmt = _fmtAbha(abha);
  document.getElementById('abha').value = fmt;
  _setFindMsg('info', 'Confirming account with ABDM…');
  try {
    // Same fix as _handleMobileAccount above: verifyMobileLoginOtp()'s accounts[]
    // entry is only a selection listing (no mobile, no working card/profile token)
    // — loginVerifyUser() confirms the chosen account and returns the real ABDM
    // profile + a profile-scoped T-token that View ABHA Card/Update Mobile need.
    const prof = await loginVerifyUser(_findTToken, _findVerifyTxnId, abha);
    const tTok = prof?.tToken ?? _findTToken;
    _setAbhaNote('verified', `✓ ABHA fetched via mobile: ${fmt}`);
    if (!document.getElementById('name').value.trim()) {
      const nm = [prof?.firstName, prof?.middleName, prof?.lastName].filter(Boolean).join(' ') || prof?.name;
      if (nm) document.getElementById('name').value = nm;
    }
    _showAbhaProfile(prof, fmt, tTok);
    _setFindMsg('success', `✓ ABHA ${fmt} — demographics auto-filled.`);
    await _linkAbha(prof, fmt);
    setTimeout(() => {
      findPanel.style.display = 'none';
      btnFindAbha.textContent = '🔍 Patient has ABHA but no card? Fetch by mobile →';
      btnFindAbha.classList.remove('open');
    }, 2500);
  } catch (err) {
    _setFindMsg('error', safeErrorMessage(err, 'Could not confirm the ABHA account. Please try again.'));
  }
}

document.getElementById('btn-verify-send-otp').addEventListener('click', async () => {
  const raw    = document.getElementById('verify-abha-input').value.trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length !== 14) return _setVerifyMsg('error', 'Please enter a valid 14-digit ABHA number.');

  // Session 181 correction (Vipul Singh, live ABDM demo): consent is NOT required
  // to verify by ABHA Number — no Aadhaar digits are shared with UIDAI here, only
  // an OTP round-trip against an already-existing ABHA. Session 171's blanket gate
  // was wrong; moved to Verify-by-Aadhaar only (see that handler below).

  // Session 181 correction: staff picks Aadhaar OTP vs Mobile OTP — this choice
  // is remembered in _verifyAbhaAuthMethod and must be reused unchanged for the
  // matching verify-OTP call below (ABDM's verify scope has to agree with the
  // scope the OTP was originally requested under).
  _verifyAbhaAuthMethod = document.querySelector('input[name="verify-abha-otp-method"]:checked')?.value || 'aadhaar';

  const btn = document.getElementById('btn-verify-send-otp');
  btn.disabled = true; btn.textContent = 'Sending…';
  _setVerifyMsg('info', _verifyAbhaAuthMethod === 'mobile' ? 'Sending OTP to communication mobile…' : 'Sending OTP to Aadhaar-linked mobile…');

  try {
    const res    = await requestABHALoginOtp(digits, _verifyAbhaAuthMethod);
    _verifyTxnId = res.txnId;
    document.getElementById('verify-otp-label').textContent =
      _verifyAbhaAuthMethod === 'mobile' ? 'OTP received on communication mobile' : 'OTP received on Aadhaar-linked mobile';
    document.getElementById('verify-step-2').style.display = '';
    _clearOtpBoxes('verify-otp-boxes');
    document.querySelector('#verify-otp-boxes .otp-box')?.focus();
    _setVerifyMsg('info', `✓ OTP sent. ${res.message || (_verifyAbhaAuthMethod === 'mobile' ? 'Check communication mobile.' : 'Check Aadhaar-linked mobile.')}`);
    _verifyResendLim.arm();
  } catch (err) {
    _setVerifyMsg('error', safeErrorMessage(err, 'Failed to send OTP. Please try again.'));
  }

  btn.disabled = false; btn.textContent = 'Send OTP';
});

document.getElementById('btn-verify-resend').addEventListener('click', () => {
  _verifyResendLim.onResend();
  document.getElementById('verify-step-2').style.display = 'none';
  document.getElementById('verify-step-1').style.display = '';
  _setVerifyMsg('', '');
  _verifyTxnId = null;
});

document.getElementById('btn-verify-confirm-otp').addEventListener('click', async () => {
  const otp = _getOtpValue('verify-otp-boxes');
  if (!otp)          return _setVerifyMsg('error', 'Please enter the OTP.');
  if (!_verifyTxnId) return _setVerifyMsg('error', 'Session expired — please send OTP again.');

  const btn = document.getElementById('btn-verify-confirm-otp');
  btn.disabled = true; btn.textContent = 'Verifying…';
  _setVerifyMsg('info', 'Verifying OTP with ABDM…');

  try {
    const prof = await verifyABHALogin(_verifyTxnId, otp, _verifyAbhaAuthMethod);
    const abha = prof?.ABHANumber ?? prof?.abhaNumber ?? prof?.healthIdNumber;
    const name = [prof?.firstName, prof?.middleName, prof?.lastName].filter(Boolean).join(' ') || prof?.name;

    if (!abha) throw new Error('ABHA number not returned. Please try again.');

    const digits2 = String(abha).replace(/\D/g, '');
    const fmt = digits2.length === 14
      ? digits2.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4')
      : abha;

    document.getElementById('abha').value = fmt;
    _setAbhaNote('verified', `✓ ABHA verified: ${fmt}${name ? ' · ' + name : ''}`);

    if (name && !document.getElementById('name').value.trim()) {
      document.getElementById('name').value = name;
    }
    _showAbhaProfile(prof, fmt, prof.tToken);
    _setVerifyMsg('success', `ABHA ${fmt} verified.`);
    await _linkAbha(prof, fmt);
    setTimeout(() => { verifyPanel.style.display='none'; btnVerifyAbha.textContent='Verify'; btnVerifyAbha.classList.remove('open'); }, 2000);

  } catch (err) {
    _setVerifyMsg('error', safeErrorMessage(err, 'Verification failed. Please try again.'));
  }

  btn.disabled = false; btn.textContent = 'Verify ABHA';
});

function _setVerifyMsg(type, msg) {
  const el = document.getElementById('verify-msg');
  el.textContent = msg;
  el.className = `enroll-msg${type ? ' show ' + type : ''}`;
}

// ── Verify tabs: method switching ─────────────────
document.querySelectorAll('.verify-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.verify-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.verify-method').forEach(m => m.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(tab.dataset.vm).classList.add('active');
    _setVerifyMsg('', '');
  });
});

// ── Verify: Aadhaar Number flow ───────────────────
let _aadTxnId = null;
document.getElementById('btn-aad-send-otp').addEventListener('click', async () => {
  const aadhaar = aadhaarDigits(document.getElementById('verify-aadhaar-input').value);   // the box keeps digits only (grouped)
  const lenErr = aadhaarLengthError(aadhaar);
  if (lenErr) return _setVerifyMsg('error', lenErr);
  if (!_verhoeff(aadhaar))        return _setVerifyMsg('error', 'Invalid Aadhaar number (checksum failed).');

  // Session 181 correction (Vipul Singh, live ABDM demo): consent belongs HERE,
  // not on Verify-by-ABHA-Number/Address (moved off those, see above) — this is
  // the one verify flow that actually transmits real Aadhaar digits to UIDAI for
  // OTP authentication, same legal basis as the +Enroll flow. Reuses default
  // 'enroll' mode's consent text as-is (Aadhaar-sharing/UIDAI-authorization
  // wording + "Name of Aadhaar Number Provider" field) rather than the unused
  // 'verify' mode variant — the real enrollABHA() Aadhaar-OTP call this mirrors
  // already silently covers both "create new" and "found existing" outcomes
  // under this exact same consent, so no new wording variant is needed.
  try { await _showConsentModal(); } catch { return; }

  const btn = document.getElementById('btn-aad-send-otp');
  btn.disabled = true; btn.textContent = 'Sending…';
  _setVerifyMsg('info', 'Sending OTP to Aadhaar-linked mobile…');
  try {
    const res = await requestAadhaarLoginOtp(aadhaar);
    _aadTxnId = res.txnId;
    _clearAadhaarBox('verify-aadhaar-input'); // clear Aadhaar
    _showMaskedAadhaar('aad-aadhaar-masked', aadhaar);
    document.getElementById('aad-step-1').style.display = 'none';
    document.getElementById('aad-step-2').style.display = '';
    document.getElementById('aad-no-abha-hint').style.display = 'none';
    _clearOtpBoxes('aad-otp-boxes');
    document.querySelector('#aad-otp-boxes .otp-box')?.focus();
    _setVerifyMsg('info', `✓ OTP sent. ${res.message || 'Check Aadhaar-linked mobile.'}`);
    _aadResendLim.arm();
  } catch (err) { _setVerifyMsg('error', safeErrorMessage(err)); }
  btn.disabled = false; btn.textContent = 'Send OTP';
});
document.getElementById('btn-aad-resend').addEventListener('click', () => {
  _aadResendLim.onResend();
  document.getElementById('aad-step-2').style.display = 'none';
  document.getElementById('aad-step-1').style.display = '';
  _setVerifyMsg('', ''); _aadTxnId = null;
  _showMaskedAadhaar('aad-aadhaar-masked', null);
});
document.getElementById('btn-aad-verify-otp').addEventListener('click', async () => {
  const otp = _getOtpValue('aad-otp-boxes');
  if (!otp || !_aadTxnId) return _setVerifyMsg('error', !otp ? 'Enter OTP.' : 'Session expired.');
  const btn = document.getElementById('btn-aad-verify-otp');
  btn.disabled = true; btn.textContent = 'Verifying…';
  _setVerifyMsg('info', 'Verifying with ABDM…');
  try {
    const prof = await verifyAadhaarLogin(_aadTxnId, otp);
    const abha = prof?.ABHANumber ?? prof?.abhaNumber;
    if (!abha) {
      _setVerifyMsg('error', 'No ABHA registered for this Aadhaar.');
      document.getElementById('aad-no-abha-hint').style.display = '';
      btn.disabled = false; btn.textContent = 'Verify Aadhaar';
      return;
    }
    const fmt  = _fmtAbha(abha);
    document.getElementById('abha').value = fmt;
    _setAbhaNote('verified', `✓ ABHA verified via Aadhaar: ${fmt}`);
    if (document.getElementById('name').value.trim() === '') {
      const n = [prof.firstName, prof.middleName, prof.lastName].filter(Boolean).join(' ');
      if (n) document.getElementById('name').value = n;
    }
    _showAbhaProfile(prof, fmt, prof.tToken);
    _setVerifyMsg('success', `ABHA ${fmt} verified.`);
    await _linkAbha(prof, fmt, null, true); // Aadhaar-verified — skip demographic gate
    setTimeout(() => { verifyPanel.style.display='none'; btnVerifyAbha.textContent='Verify'; btnVerifyAbha.classList.remove('open'); }, 2000);
  } catch (err) { _setVerifyMsg('error', safeErrorMessage(err, 'Verification failed. Please try again.')); }
  btn.disabled = false; btn.textContent = 'Verify Aadhaar';
});

// ── Verify: Mobile Number flow (Send OTP → verify → link) ────────────────────
// Step 1: Enter mobile → Send OTP → mob-step-3 (OTP input)
// Step 2: Verify OTP → accounts list; if multiple → mob-step-2 picker
let _mobOtpTxn       = null;
let _mobAccounts     = [];
let _mobVerifyTToken = null;   // T-token from verifyMobileLoginOtp (used by loginVerifyUser)
let _mobVerifyTxnId  = null;   // txnId for loginVerifyUser step

document.getElementById('btn-mob-search').addEventListener('click', async () => {
  const mobile = document.getElementById('verify-mobile-input').value.trim();
  if (!/^\d{10}$/.test(mobile)) return _setVerifyMsg('error', 'Mobile must be 10 digits.');
  const btn = document.getElementById('btn-mob-search');
  btn.disabled = true; btn.textContent = 'Sending OTP…';
  document.getElementById('mob-no-abha-hint').style.display = 'none';
  _setVerifyMsg('info', 'Sending OTP to mobile…');
  try {
    const res = await sendMobileLoginOtp(mobile);
    _mobOtpTxn = res.txnId;
    document.getElementById('mob-step-1').style.display = 'none';
    document.getElementById('mob-step-3').style.display = '';
    _clearOtpBoxes('mob-otp-boxes');
    document.querySelector('#mob-otp-boxes .otp-box')?.focus();
    _setVerifyMsg('info', res.message || '✓ OTP sent to your registered mobile.');
    _mobResendLim.arm();
  } catch (err) {
    _setVerifyMsg('error', safeErrorMessage(err, 'Failed to send OTP.'));
    document.getElementById('mob-no-abha-hint').style.display = '';
  }
  btn.disabled = false; btn.textContent = 'Send OTP';
});

// Account picker (mob-step-2): shown after verify when multiple accounts returned
window._selectMobAccount = (el, idx) => {
  document.querySelectorAll('.abha-acc-item').forEach(x => x.style.borderColor='');
  el.style.borderColor = 'var(--green-mid)';
  document.getElementById('mob-step-2').style.display = 'none';
  _handleMobileAccount(_mobAccounts[idx]);
};

async function _handleMobileAccount(account) {
  const abha = account.ABHANumber ?? account.abhaNumber;
  if (!abha) { _setVerifyMsg('error', 'ABHA number not returned.'); return; }
  const fmt = _fmtAbha(abha);
  document.getElementById('abha').value = fmt;
  _setVerifyMsg('info', 'Confirming account with ABDM…');
  try {
    // Real bug found live (Dr. Venkatesh, Session 170): this used to build a
    // partial profile straight from verifyMobileLoginOtp()'s accounts[] entry
    // and pass its login/verify T-token to _showAbhaProfile. That token is only
    // scoped for account SELECTION (mobile-verify) — ABDM correctly 406's any
    // profile-scoped call made with it (View ABHA Card, Update Mobile), and
    // accounts[] never carries a mobile number either. The documented design
    // (see comment at the top of this section) was to call loginVerifyUser()
    // here to confirm the chosen account — it was imported/wired but never
    // actually invoked. That's the missing step: it returns the real ABDM
    // profile (mobile included) plus a freshly profile-scoped T-token.
    const prof = await loginVerifyUser(_mobVerifyTToken, _mobVerifyTxnId, abha);
    const tTok = prof?.tToken ?? _mobVerifyTToken;
    _setAbhaNote('verified', `✓ ABHA verified via Mobile: ${fmt}`);
    if (document.getElementById('name').value.trim() === '') {
      const nm = [prof?.firstName, prof?.middleName, prof?.lastName].filter(Boolean).join(' ') || prof?.name;
      if (nm) document.getElementById('name').value = nm;
    }
    _showAbhaProfile(prof, fmt, tTok);
    _setVerifyMsg('success', `ABHA ${fmt} verified.`);
    await _linkAbha(prof, fmt);
    setTimeout(() => { verifyPanel.style.display='none'; btnVerifyAbha.textContent='Verify'; btnVerifyAbha.classList.remove('open'); }, 2000);
  } catch (err) {
    _setVerifyMsg('error', safeErrorMessage(err, 'Could not confirm the ABHA account. Please try again.'));
  }
}

document.getElementById('btn-mob-resend').addEventListener('click', () => {
  _mobResendLim.onResend();
  document.getElementById('mob-step-3').style.display = 'none';
  document.getElementById('mob-step-2').style.display = 'none';
  document.getElementById('mob-step-1').style.display = '';
  _setVerifyMsg('', ''); _mobOtpTxn = null; _mobAccounts = []; _mobVerifyTToken = null; _mobVerifyTxnId = null;
});

document.getElementById('btn-mob-verify-otp').addEventListener('click', async () => {
  const otp = _getOtpValue('mob-otp-boxes');
  if (!otp || !_mobOtpTxn) return _setVerifyMsg('error', !otp ? 'Enter OTP.' : 'Session expired.');
  const btn = document.getElementById('btn-mob-verify-otp');
  btn.disabled = true; btn.textContent = 'Verifying…';
  _setVerifyMsg('info', 'Verifying with ABDM…');
  try {
    const res = await verifyMobileLoginOtp(_mobOtpTxn, otp);
    const accounts = res.accounts ?? [];
    if (!accounts.length) throw new Error('No ABHA accounts found for this mobile.');
    _mobVerifyTToken = res.token ?? res.tokens?.token ?? null;
    _mobVerifyTxnId  = res.txnId ?? _mobOtpTxn;
    if (accounts.length === 1) {
      await _handleMobileAccount(accounts[0]);
    } else {
      _mobAccounts = accounts;
      document.getElementById('mob-step-3').style.display = 'none';
      document.getElementById('mob-step-2').style.display = '';
      document.getElementById('mob-accounts-list').innerHTML = accounts.map((a, i) =>
        `<div class="abha-acc-item" data-index="${i}" data-onclick="_selectMobAccount" data-onclick-a0="@this" data-onclick-a1="${i}">
          <div class="abha-acc-num">${a.ABHANumber ?? a.abhaNumber ?? '—'}</div>
          <div class="abha-acc-info">${a.name ?? ''} · ${a.gender ?? ''}</div>
        </div>`
      ).join('');
      _setVerifyMsg('info', `${accounts.length} ABHAs linked to this mobile. Select yours.`);
    }
  } catch (err) { _setVerifyMsg('error', safeErrorMessage(err, 'Verification failed. Please try again.')); }
  btn.disabled = false; btn.textContent = 'Verify & Get Profile';
});

// ── Verify: ABHA Address flow (PHR login) ─────────
let _addrTxnId    = null;
let _addrAccToken = null;
// Session 181 correction: same per-attempt OTP-target tracking as
// _verifyAbhaAuthMethod above, for the ABHA Address flow.
let _addrAuthMethod = 'aadhaar';
document.getElementById('btn-addr-search').addEventListener('click', async () => {
  const addr = document.getElementById('verify-addr-input').value.trim();
  if (!addr.includes('@')) return _setVerifyMsg('error', 'Enter a valid ABHA address (e.g. name@abdm).');

  // Session 181 correction (Vipul Singh, live ABDM demo): consent is NOT required
  // to verify by ABHA Address — same reasoning as Verify-by-ABHA-Number above, no
  // Aadhaar digits involved. Session 171's blanket gate was wrong here too.

  _addrAuthMethod = document.querySelector('input[name="verify-addr-otp-method"]:checked')?.value || 'aadhaar';

  const btn = document.getElementById('btn-addr-search');
  btn.disabled = true; btn.textContent = 'Searching…';
  _setVerifyMsg('info', 'Searching ABHA address…');
  try {
    const searchRes = await searchAbhaAddress(addr);
    if (!searchRes.abhaAddress && !searchRes.status) throw new Error('ABHA address not found in ABDM records.');
    // Search only confirms address exists — send OTP using the ABHA address itself as loginId
    const initRes = await initAbhaAddressLogin(addr, _addrAuthMethod);
    _addrTxnId = initRes.txnId ?? initRes.transactionId;
    if (!_addrTxnId) throw new Error('Could not send OTP. Please try again.');
    document.getElementById('addr-otp-label').textContent =
      _addrAuthMethod === 'mobile' ? 'OTP sent to communication mobile' : 'OTP sent to Aadhaar-linked mobile';
    document.getElementById('addr-step-1').style.display = 'none';
    document.getElementById('addr-step-2').style.display = '';
    _clearOtpBoxes('addr-otp-boxes');
    document.querySelector('#addr-otp-boxes .otp-box')?.focus();
    _setVerifyMsg('info', `✓ OTP sent for ${addr}.`);
    _addrResendLim.arm();
  } catch (err) { _setVerifyMsg('error', safeErrorMessage(err)); }
  btn.disabled = false; btn.textContent = 'Search & Send OTP';
});
document.getElementById('btn-addr-resend').addEventListener('click', () => {
  _addrResendLim.onResend();
  document.getElementById('addr-step-2').style.display = 'none';
  document.getElementById('addr-step-1').style.display = '';
  _setVerifyMsg('', ''); _addrTxnId = null;
});

// §394 (owner, 1 Nov 2026): every ABHA flow back to its first step -- boxes emptied, OTP transactions forgotten, the masked Aadhaar
// hidden. The same state the Resend buttons reset, WITHOUT counting a resend (the rate limiters are reset by _closeAllAbhaPanels).
function _resetAbhaFlows() {
  _closeAllAbhaPanels();
  _clearAadhaarBox('enroll-aadhaar'); _clearAadhaarBox('verify-aadhaar-input');
  _showMaskedAadhaar('enroll-aadhaar-masked', null); _showMaskedAadhaar('aad-aadhaar-masked', null);
  ['verify-abha-input', 'verify-mobile-input', 'verify-addr-input', 'find-mobile-input', 'enroll-comm-mobile'].forEach(id => {
    const e = document.getElementById(id); if (e) e.value = '';
  });
  ['enroll-otp-boxes', 'enroll-mob-otp-boxes', 'enroll-existing-otp-boxes', 'verify-otp-boxes', 'aad-otp-boxes', 'mob-otp-boxes',
   'addr-otp-boxes', 'find-otp-boxes'].forEach(_clearOtpBoxes);
  const steps = { 'enroll-step-1': '', 'enroll-step-2': 'none', 'enroll-step-2b': 'none', 'enroll-step-existing': 'none', 'enroll-step-3': 'none',
    'verify-step-1': '', 'verify-step-2': 'none', 'aad-step-1': '', 'aad-step-2': 'none', 'mob-step-1': '', 'mob-step-2': 'none', 'mob-step-3': 'none',
    'addr-step-1': '', 'addr-step-2': 'none', 'find-step-1': '', 'find-step-2': 'none', 'find-step-3': 'none',
    'aad-no-abha-hint': 'none', 'mob-no-abha-hint': 'none', 'find-no-abha-hint': 'none' };
  Object.entries(steps).forEach(([id, d]) => { const e = document.getElementById(id); if (e) e.style.display = d; });
  _enrollTxnId = null; _existingAbhaAadhaar = null; _existingAadhaarTxnId = null; _abhaExistsNewAddrTxnId = null;
  _verifyTxnId = null; _aadTxnId = null; _addrTxnId = null; _addrAccToken = null;
  _mobOtpTxn = null; _mobAccounts = []; _mobVerifyTToken = null; _mobVerifyTxnId = null;
  _findMobileTxnId = null; _findTToken = null; _findVerifyTxnId = null; _findSelectedAbha = null; _findAccounts = [];
  _setVerifyMsg('', ''); _setEnrollMsg('', ''); _setFindMsg('', '');
}
// "✕ Clear / New patient" on the ABHA tab = the ✕ of Find patient (registration form + the last receipt card) + every ABHA flow
document.getElementById('rx-abha-clear').addEventListener('click', () => {
  clearTimeout(_phoneTimer);
  _resetForm();
  _clearReceiptCard();
  _resetAbhaFlows();
  btnVerifyAbha.focus();
});
document.getElementById('btn-addr-verify-otp').addEventListener('click', async () => {
  const otp = _getOtpValue('addr-otp-boxes');
  if (!otp || !_addrTxnId) return _setVerifyMsg('error', !otp ? 'Enter OTP.' : 'Session expired.');
  const btn = document.getElementById('btn-addr-verify-otp');
  btn.disabled = true; btn.textContent = 'Verifying…';
  _setVerifyMsg('info', 'Verifying with ABDM…');
  try {
    const res  = await verifyAbhaAddressOtp(_addrTxnId, otp, _addrAuthMethod);
    const prof = res.patient ?? res.profile ?? res;
    _addrAccToken = res.accessToken ?? null;
    const abha = prof?.healthIdNumber ?? prof?.ABHANumber ?? prof?.abhaNumber;
    const fmt  = abha ? _fmtAbha(abha) : document.getElementById('abha').value;
    if (fmt) { document.getElementById('abha').value = fmt; _setAbhaNote('verified', `✓ ABHA Address verified: ${fmt}`); }
    if (document.getElementById('name').value.trim() === '') {
      const n = [prof?.firstName, prof?.middleName, prof?.lastName].filter(Boolean).join(' ') || prof?.name;
      if (n) document.getElementById('name').value = n;
    }
    // 4 Sep 2026: pass the accessToken through as the 4th arg so the ABHA Card
    // auto-loads for this flow too (was permanently skipped — see _showAbhaProfile).
    _showAbhaProfile(prof, fmt || '—', null, _addrAccToken);
    _setVerifyMsg('success', 'ABHA Address verified successfully.');
    if (fmt) await _linkAbha(prof, fmt, _currentVisitId);
    setTimeout(() => { verifyPanel.style.display='none'; btnVerifyAbha.textContent='Verify'; btnVerifyAbha.classList.remove('open'); }, 2000);
  } catch (err) { _setVerifyMsg('error', safeErrorMessage(err, 'Verification failed. Please try again.')); }
  btn.disabled = false; btn.textContent = 'Verify & Get Profile';
});

// ── M2: ABDM care context helpers ────────────────────────────
const ABDM_HIP_FN = 'https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/abdm-hip';
const _abdmLinkedVisits = new Set(); // dedup — one notification per visit

// Scenario 1: patient has ABHA — HIP initiated linking.
// 5 Sep 2026 (Session 196/197): takes { abhaNumber, abhaAddress } instead of one
// ambiguous string -- a demographic-only patient (linked earlier via User-
// Initiated Linking, abdm-webhook's link-confirm now backfills their address
// onto patients.abha_address) has an address but never a number. Sending an
// address string into a field abdm-hip treats as a number would silently break
// abhaNumToAddr()/Number() parsing there, so the two are kept distinct all the
// way through instead of being conflated into one "abha" value like before.
async function _abdmLinkTokenAfterVerify(patientId, { abhaNumber, abhaAddress } = {}, visitId) {
  if (!abdmOn()) return;   // Session 379a
  if (!visitId || _abdmLinkedVisits.has(visitId)) return;
  if (!abhaNumber && !abhaAddress) return;
  _abdmLinkedVisits.add(visitId);
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const h = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const dateStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
    const careContextRef = `VISIT-${visitId}`;
    await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({
        action: 'create_care_context', patient_id: patientId, visit_id: visitId,
        care_context_ref: careContextRef, display: `OPD Visit - ${dateStr}`,
        hi_types: ['OPConsultation', 'Prescription', 'DiagnosticReport'],
        abha_number: abhaNumber, abha_address: abhaAddress,
      }),
    });
    const ltRes = await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({
        action: 'generate_link_token', patient_id: patientId,
        abha_number: abhaNumber, abha_address: abhaAddress,
        visit_id: visitId,
        care_contexts: [{ referenceNumber: careContextRef, display: `OPD Visit - ${dateStr}`, hiType: 'OPConsultation' }],
      }),
    });
    if (ltRes.ok) _alert('info', 'Health record link notification sent to patient\'s ABHA app.');
    else _alert('error', 'ABDM linking failed — use ↻ Retry on the patient card.');   // Session 375 (§410): never silent
  } catch (e) { console.warn('ABDM link token (reception):', e?.message); }
}

// Session 375 (§410): "ABDM linking failed — Retry" on the patient card (care_contexts.link_status, written by abdm-hip)
async function _showLinkProblems(patient) {
  const el = document.getElementById('pt-abdm-link');
  if (!el) return;
  el.hidden = true;
  if (!patient?.id || !(patient.abha_number || patient.abha_address)) return;
  const problems = await loadLinkProblems(supabase, tenantId, patient.id);
  if (_patient?.id !== patient.id) return;   // another patient was chosen meanwhile
  renderLinkProblems(el, { supabase, patient, problems, onDone: () => setTimeout(() => _showLinkProblems(patient), 3000) });
}

// Scenario 2: no ABHA — send SMS deep-link for patient-initiated discovery.
// V3 spec: sms/notify2 only needs { notification: { hip, phoneNo } }.
// ABDM sends SMS; PHR app guides patient to create ABHA + discover records.
async function _abdmSmsNotifyNoAbha(patientId, phone, patientName, visitId, { skipVisitRecord = false } = {}) {
  if (!abdmOn()) return;   // Session 379a
  if (!visitId || !phone) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const h = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const dateStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
    const ccRef   = `VISIT-${visitId}`;

    // Step 1: store care context in DB so it's ready when patient discovers via PHR app
    // (Session 374B: not for a Screening OPD visit -- its record is the specialty visit's, made at the doctor's Complete)
    if (!skipVisitRecord) await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({
        action: 'create_care_context', patient_id: patientId, visit_id: visitId,
        care_context_ref: ccRef, display: `OPD Visit - ${dateStr}`,
        hi_types: ['OPConsultation', 'Prescription', 'DiagnosticReport'],
      }),
    });

    // Step 2: send SMS via ABDM — only phone + hip needed per V3 spec
    await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({ action: 'sms_notify', phone }),
    });
  } catch (e) { console.warn('ABDM SMS notify (reception):', e?.message); }
}

// Session 183: Invoice care context (fire-and-forget). Its own care_context_ref
// (BILL-<id>) — deliberately NOT the visit's VISIT-<id> ref, since abdm-hip's push
// loop only ever builds hi_types[0] per care context row; reusing the visit's ref
// would silently bury Invoice behind whatever clinical type was tagged first.
//
// 27 Aug 2026 — was unconditionally gated on abhaNumber, reasoning "it needs its own
// generate_link_token call, or it sits linked=false forever." That reasoning predates
// this session's own live proof that User-Initiated Linking (the real PHR-app "Pull
// Record"/discover flow) links ANY of a patient's care contexts, whenever created —
// no generate_link_token needed at all for that path. Real gap found live: Bharathi N
// (a demographic-only patient registered here with no ABHA) pulled all her records
// and Invoice was the one thing missing, because this whole function used to no-op
// silently for her at registration time. Now: create_care_context always runs (same
// abha_address fallback chain already proven safe for a null abha_number); generate_
// link_token stays abha_number-gated below since THAT specific call still needs a real
// number to send an OTP push to — a demographic-only patient's Invoice just waits for
// the next discover/link cycle instead, exactly like every other context type already
// fixed this same way (doctor.js/dispensaryPOS.js).
// 6 Sep 2026 (Session 198) — real bug found live testing the auto-sync mechanism on a
// SECOND (demographic-only, no abha_number) patient: this is reception.js's OWN separate
// copy of the Invoice care-context function, and it never received the Session 197 fix
// already applied to dispensaryPOS.js's/ipd.js's sibling copies (which accept EITHER
// abha_number or abha_address). Still gated on a bare abhaNumber param, so for an
// address-only patient the generate_link_token call for BILL-<id> silently never fired
// at all — create_care_context ran fine (the local DB row exists), but the ref sat
// linked=false forever, exactly the "only reachable via a later discover/pull" gap
// Session 197 fixed everywhere else. Its own call site already computes
// _abhaAddrForCC but was never passing it through.
async function _abdmCareContextInvoice(billId, patientId, visitId, { abhaNumber, abhaAddress } = {}) {
  if (!abdmOn()) return;   // Session 379a
  if (!billId) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const h = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const dateStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
    const ccRef   = `BILL-${billId}`;
    // Plain hyphen, not an em-dash — Session 183 found ABDM's real careContexts[].display
    // field rejects it ("ABDM-9999: Invalid display"); matches the em-dash-free pattern
    // already confirmed working in _abdmLinkTokenAfterVerify above.
    const display = `Invoice - ${dateStr}`;
    await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({
        action: 'create_care_context', patient_id: patientId,
        visit_id: visitId ?? null, bill_id: billId,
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
          visit_id: visitId ?? null,
          care_contexts: [{ referenceNumber: ccRef, display, hiType: 'Invoice' }],
        }),
      });
    }
  } catch (e) { console.warn('[ABDM] invoice care context failed:', e?.message); }
}

// ── Helper: format ABHA number ────────────────────
function _fmtAbha(raw) {
  const d = String(raw).replace(/\D/g, '');
  return d.length === 14 ? d.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4') : raw;
}

// ── Scan & Share ──────────────────────────────────
let _scanSubscription = null;
let _scanRequestId    = null;

const btnScanAbha = document.getElementById('btn-scan-abha');
const scanPanel   = document.getElementById('abha-scan-panel');

btnScanAbha.addEventListener('click', async () => {
  const isOpen = scanPanel.style.display !== 'none';
  _closeAllAbhaPanels();
  if (!isOpen) {
    scanPanel.style.display = '';
    btnScanAbha.textContent = '✕ Close';
    btnScanAbha.classList.add('open');
    _populateScanDeptSelect();
    const counterId = (document.getElementById('scan-counter-id').value || 'OPD1').trim().toUpperCase();
    await _startScanSession(counterId, document.getElementById('scan-dept-select').value);
  }
});

document.getElementById('btn-scan-refresh').addEventListener('click', async () => {
  if (_scanSubscription) { supabase.removeChannel(_scanSubscription); _scanSubscription = null; }
  const counterId = (document.getElementById('scan-counter-id').value || 'OPD1').trim().toUpperCase();
  document.getElementById('scan-counter-id').value = counterId;
  await _startScanSession(counterId, document.getElementById('scan-dept-select').value);
});

// Session 181 correction 5: changing the department regenerates the QR immediately
// (no separate "apply" step) — staff pick a department, the matching QR is right
// there ready to download/print.
document.getElementById('scan-dept-select').addEventListener('change', async () => {
  if (_scanSubscription) { supabase.removeChannel(_scanSubscription); _scanSubscription = null; }
  const counterId = (document.getElementById('scan-counter-id').value || 'OPD1').trim().toUpperCase();
  await _startScanSession(counterId, document.getElementById('scan-dept-select').value);
});

// Session 181 correction 5, REVISED 23 Aug 2026 after a real live-test failure:
// the first attempt appended the department as "<counterId>~<ncism_code>" — the
// PHR app rejected it client-side ("The provide data is not proper") before it
// ever reached our webhook. The real ABDM M2 spec doc (§7.1/7.3.1) confirms the
// counter/context value is plain facility-defined free text with no NHPR
// pre-registration requirement — so a department's QR now uses ITS ncism_code as
// the WHOLE context value (e.g. "AGD"), replacing the base Counter ID entirely
// rather than appending to it. The plain reception-desk QR (no department chosen)
// is unaffected. Still needs a live re-test to confirm the PHR app accepts a bare
// alphanumeric context this time.
let _scanDeptTagName = ''; // for the Download/Print filename + printed label
async function _startScanSession(counterId, opdId) {
  const { data: tenant } = await supabase
    .from('tenants').select('hfr_id')
    .eq('id', tenantId).single();
  // This hospital's own HFR ID only. There used to be a hardcoded fallback to another
  // tenant's real ABDM facility ID, so a hospital without one printed a QR pointing at that
  // facility. No HFR ID now means no QR at all — "ABDM not configured" instead.
  const hipId = String(tenant?.hfr_id || '').trim();
  const qrBox   = document.getElementById('scan-qr-canvas').closest('.scan-qr-box');
  const qrBtns  = document.getElementById('btn-scan-qr-download').parentElement;
  const qrHint  = qrBox?.parentElement.querySelector('.scan-hint');
  [qrBox, qrBtns, qrHint].forEach(el => { if (el) el.style.display = hipId ? '' : 'none'; });
  if (!hipId) {
    document.getElementById('scan-qr-canvas').innerHTML = '';
    _scanRequestId = null;
    document.getElementById('scan-status').className = 'scan-status';
    document.getElementById('scan-status-text').textContent =
      'ABDM not configured — this hospital has no HFR ID yet. An admin can add it in Admin → Settings before Scan & Share can be used.';
    return;
  }
  // Use NHPR counter ID (e.g. OPD1, IPD1) — must match counterid in NHPR-generated QR
  const baseCounterId = counterId || 'OPD1';
  const opdRow = opdId ? _opdListFull.find(o => o.id === opdId) : null;
  const deptTag = opdRow?.ncism_code ? opdRow.ncism_code.toUpperCase() : '';
  _scanDeptTagName = opdRow?.name || '';
  const requestId = deptTag || baseCounterId;
  _scanRequestId = requestId;

  // QR URL per ABDM PHR v3 — /phr/v3/share-profile with hyphenated params
  const phrBase  = 'https://phrsbx.abdm.gov.in'; // → phr.abdm.gov.in in production
  const qrPayload = `${phrBase}/phr/v3/share-profile?hip-id=${encodeURIComponent(hipId)}&counter-id=${encodeURIComponent(requestId)}`;
  const qrContainer  = document.getElementById('scan-qr-canvas');
  qrContainer.innerHTML = '';
  try {
    new window.QRCode(qrContainer, {
      text:       qrPayload,
      width:      180,
      height:     180,
      colorDark:  '#1a4a2e',
      colorLight: '#ffffff',
    });
  } catch (e) {
    console.error('QR generation failed:', e);
    qrContainer.innerHTML = '<div style="color:#c00;font-size:11px;padding:8px">QR failed — refresh and try again.</div>';
  }

  // Session 173 (waiting-room redesign, per Dr. Venkatesh's real workflow, 18 Aug 2026):
  // this panel used to live-track ONE scan and auto-fill the registration form the
  // instant it arrived -- built for a patient standing right at the desk. The real
  // intended use is different: this same QR gets displayed in the waiting area for up
  // to ~100 patients to scan from their own seat, well before it's their turn -- so it
  // must NEVER auto-populate anyone's form (no way to know whose turn it is from a scan
  // alone). Every scan now lands in "📋 Reg. Queue" instead (fair-assigned across
  // whoever's on Registration duty, or shared-unclaimed if nobody is) and only
  // populates the form when a receptionist explicitly taps that specific patient's
  // queue entry once they've actually arrived at the counter. This panel is now a pure
  // QR display, nothing more -- no live tracking, no expiry, no auto-fill.
  document.getElementById('scan-status').className = 'scan-status waiting';
  document.getElementById('scan-status-text').textContent =
    'Display this QR in the waiting area — patients scan it on their own and get a token. Check the 📋 ABHA Req. Queue tab to see and register them as they arrive.';
}

// Session 181 correction 5: Download/Print the currently-shown QR, one department
// at a time — meant to be posted physically near that department's waiting area.
// qrcodejs (window.QRCode) renders a <canvas> in modern browsers, falling back to
// an <img> in older ones — handle both rather than assume canvas.
function _getScanQrDataUrl() {
  const container = document.getElementById('scan-qr-canvas');
  const canvas = container?.querySelector('canvas');
  if (canvas) return canvas.toDataURL('image/png');
  const img = container?.querySelector('img');
  return img?.src || null;
}

document.getElementById('btn-scan-qr-download').addEventListener('click', () => {
  const dataUrl = _getScanQrDataUrl();
  if (!dataUrl) return _alert('error', 'QR not ready yet — try again in a moment.');
  const label = _scanDeptTagName ? _scanDeptTagName.replace(/[^a-z0-9]+/gi, '_') : 'Reception';
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `ABHA_ScanShare_QR_${label}.png`;
  a.click();
});

document.getElementById('btn-scan-qr-print').addEventListener('click', () => {
  const dataUrl = _getScanQrDataUrl();
  if (!dataUrl) return _alert('error', 'QR not ready yet — try again in a moment.');
  const deptLabel = _scanDeptTagName || 'Reception Counter';
  const w = window.open('', '_blank', 'width=420,height=560');
  if (!w) return _alert('error', 'Pop-up blocked — allow pop-ups to print the QR.');
  w.document.write(`<!doctype html><html><head><title>ABHA Scan &amp; Share QR — ${_esc(deptLabel)}</title>
    <style>
      body{font-family:'DM Sans',Arial,sans-serif;text-align:center;padding:32px 16px;color:#1a4a2e}
      h1{font-family:Georgia,serif;font-size:22px;margin:0 0 6px}
      h2{font-size:16px;color:#4a3580;margin:0 0 20px;font-weight:600}
      img{width:260px;height:260px;border:1px solid #ccc;border-radius:8px}
      p{font-size:13px;color:#555;margin-top:18px;max-width:320px;margin-left:auto;margin-right:auto}
    </style></head><body>
    <h1>Scan &amp; Share your ABHA</h1>
    <h2>${_esc(deptLabel)}</h2>
    <img src="${dataUrl}" alt="QR"/>
    <p>Open the ABHA / PHR app on your phone, tap Scan &amp; Share, and scan this code to get your token for ${_esc(deptLabel)}.</p>
    </body></html>`);
  w.document.close();
  w.onload = () => w.print();
});

function _onScanReceived(profile) {
  if (!profile) return;

  // §7.3.1: abhaNumber may be a number; fallback to older field names
  const rawAbha = profile?.healthIdNumber ?? profile?.ABHANumber ?? profile?.abhaNumber;
  const name    = [profile?.firstName, profile?.middleName, profile?.lastName]
    .filter(Boolean).join(' ') || profile?.name;

  // §7.3.1 sends dayOfBirth/monthOfBirth/yearOfBirth separately; construct ISO string
  const dobStr = (profile?.dayOfBirth && profile?.monthOfBirth && profile?.yearOfBirth)
    ? `${String(profile.yearOfBirth).padStart(4, '0')}-${String(profile.monthOfBirth).padStart(2, '0')}-${String(profile.dayOfBirth).padStart(2, '0')}`
    : (profile?.dateOfBirth ?? profile?.dob ?? profile?.yearOfBirth ?? null);

  // §7.3.1 uses abhaAddress; older flows used healthId/phrAddress
  const abhaAddr = profile?.abhaAddress ?? profile?.healthId ?? profile?.phrAddress?.[0] ?? null;

  if (rawAbha) {
    const digits = String(rawAbha).replace(/\D/g, '');
    const fmt = digits.length === 14
      ? digits.replace(/^(\d{2})(\d{4})(\d{4})(\d{4})$/, '$1-$2-$3-$4')
      : rawAbha;
    document.getElementById('abha').value = fmt;
    _setAbhaNote('verified', `✓ Scanned: ${fmt}${name ? ' · ' + name : ''}`);
    _showAbhaProfile({
      firstName:  profile?.firstName, middleName: profile?.middleName, lastName: profile?.lastName,
      name:       name,
      dob:        dobStr,
      gender:     profile?.gender,
      mobile:     profile?.mobile ?? profile?.mobileNumber ?? profile?.phoneNumber ?? '',
      abhaAddress: abhaAddr,
      phrAddress: abhaAddr ? [abhaAddr] : (profile?.phrAddress ?? null),
    }, fmt, null);
  }

  if (name && !document.getElementById('name').value.trim()) {
    document.getElementById('name').value = name;
  }
  // §7.3.1 phoneNumber — pre-fill phone field if empty
  if (profile?.phoneNumber && !_patient && !document.getElementById('rx-mobile').value.trim()) {
    document.getElementById('rx-mobile').value = normaliseMobile(profile.phoneNumber) || String(profile.phoneNumber).replace(/\D/g, '');
    _markFromAbha('rx-mobile', document.getElementById('rx-mobile').value);
  }

  document.getElementById('scan-status').className = 'scan-status received';
  document.getElementById('scan-status-text').textContent = '✓ Patient profile received!';

  setTimeout(_closeScanPanel, 2500);
}

function _closeScanPanel() {
  if (scanPanel) {
    scanPanel.style.display = 'none';
    btnScanAbha.textContent = 'Scan QR';
    btnScanAbha.classList.remove('open');
  }
  if (_scanSubscription) {
    supabase.removeChannel(_scanSubscription);
    _scanSubscription = null;
  }
  _scanRequestId = null;
}

// ── End-of-Day: stale visit check + close-out ──────
let _staleVisits = [];

document.getElementById('btn-eod').addEventListener('click', _openEodModal);

// Session 399b-P (T7, reproduced 5 Dec 2026): Close Day never reports a close that did not happen. Deleted visits are not listed (one of them
// made the whole close fail); the write closes only visits still open and reads back how many it closed (a 0-row answer is not "done");
// the result is shown in the dialog (no native alert); a cashier-only account (lab bills only; the server lets it close nothing) does
// not get the banner at all.
async function _checkStaleVisits() {
  const banner = document.getElementById('stale-banner');
  if (_eodHidden()) { _staleVisits = []; banner.classList.remove('show'); return; }
  const todayStart = new Date(istDayStartUTC(todayISTStr()));   // IST midnight, any device clock (TODO §59)
  const { data, error } = await supabase
    .from('visits')
    .select('id, token_number, created_at, chief_complaint, doctor_id, patients(name)')
    .eq('tenant_id', tenantId)
    .in('status', ['waiting', 'in_progress'])
    .eq('is_deleted', false)
    .lt('created_at', todayStart.toISOString())
    .order('created_at', { ascending: true });
  if (error) { console.warn('[reception] stale-visit check failed:', error.message); return; }   // keep what is shown; the next check retries

  _staleVisits = data || [];
  _showStaleBanner();
}

// a cashier with no front-desk role uses this page for lab bills only (the same rule as _labBillsOnly below; a function, so the first
// stale check, which runs before that line, can use it)
function _eodHidden() {
  const r = [profile?.role, profile?.secondary_role];
  return r.includes('cashier') && !['receptionist', 'nurse', 'super_admin', 'dept_admin'].some(x => r.includes(x))
    && (!r.includes('doctor') || HOSP_STAFFED_RECEPTION_TYPES.includes(tenant?.type));
}

function _eodMsg(kind, text) {
  const m = document.getElementById('eod-msg');
  m.className = `eod-msg ${kind}`;
  m.textContent = text;
  m.hidden = !text;
}

function _renderEodList() {
  const list = document.getElementById('eod-visit-list');
  list.innerHTML = _staleVisits.map(v => {
    const patName = v.patients?.name || '—';
    const doc     = _doctorMap?.[v.doctor_id] || '—';
    const dt      = new Date(v.created_at);
    const dateStr = dt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
    const timeStr = dt.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
    return `<div class="eod-visit-row">
      <input type="checkbox" class="eod-chk" value="${_esc(v.id)}" checked aria-label="Close token ${_esc(v.token_number || '—')} — ${_esc(patName)}">
      <div style="flex:1">
        <div class="eod-visit-name">Token #${_esc(v.token_number || '—')} — ${_esc(patName)}</div>
        <div class="eod-visit-meta">${_esc(doc)} · ${_esc(v.chief_complaint || '—')}</div>
      </div>
      <div class="eod-visit-date">${dateStr} ${timeStr}</div>
    </div>`;
  }).join('');
}

function _openEodModal() {
  if (!_staleVisits.length || _eodHidden()) return;
  _renderEodList();
  _eodMsg('', '');
  document.getElementById('eod-modal').classList.add('open');
  document.getElementById('eod-reason').focus();
}

function _closeEodModal() {
  document.getElementById('eod-modal').classList.remove('open');
  _eodMsg('', '');
}
document.getElementById('btn-eod-cancel').addEventListener('click', _closeEodModal);
document.getElementById('btn-eod-submit').addEventListener('click', _submitEod);
// one listener each (was: added again at every opening)
document.getElementById('eod-reason').addEventListener('change', function() {
  document.getElementById('eod-other-row').style.display = this.value === 'Other' ? '' : 'none';
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('eod-modal').classList.contains('open')) _closeEodModal();
});

function _showStaleBanner() {
  const banner = document.getElementById('stale-banner');
  if (!_staleVisits.length) { banner.classList.remove('show'); return; }
  const n = _staleVisits.length;
  document.getElementById('stale-banner-text').textContent =
    `⚠ ${n} visit${n > 1 ? 's' : ''} from previous day${n > 1 ? 's' : ''} still active in queue — please close out.`;
  banner.classList.add('show');
}

async function _submitEod() {
  const reasonSel = document.getElementById('eod-reason').value;
  const reasonText = reasonSel === 'Other' ? document.getElementById('eod-other-text').value.trim() : reasonSel;
  if (!reasonText) { _eodMsg('err', 'Write the reason in the box below "Other".'); document.getElementById('eod-other-text').focus(); return; }

  const selected = [...document.querySelectorAll('.eod-chk:checked')].map(c => c.value);
  if (!selected.length) { _eodMsg('err', 'Tick at least one visit to close.'); return; }

  const btn = document.getElementById('btn-eod-submit');
  btn.disabled = true; btn.textContent = 'Closing…';
  _eodMsg('', '');

  // only visits that are still open and not deleted: one closed / deleted elsewhere is simply not matched (it no longer fails the batch)
  const { data: closed, error } = await supabase.from('visits')
    .update({ status: 'incomplete', incomplete_reason: reasonText, incomplete_at: new Date().toISOString() })
    .in('id', selected)
    .in('status', ['waiting', 'in_progress'])
    .eq('is_deleted', false)
    .select('id');

  btn.disabled = false; btn.textContent = 'Mark Selected as Incomplete';

  if (error) { _eodMsg('err', safeErrorMessage(error, 'The visits could not be closed. Nothing was changed.')); return; }

  const n = (closed || []).length;
  await _checkStaleVisits();   // what the server now says is still open (redraws the banner)
  if (n === selected.length) {
    _closeEodModal();
    _alert('success', `${n} visit${n === 1 ? '' : 's'} closed as incomplete.`);
  } else {
    // some (or all) were not closed: say so -- never "done"
    const left = selected.length - n;
    const msg = n
      ? `${n} of ${selected.length} visits closed. ${left} could not be closed — already closed or deleted at another desk, or your role cannot close visits.`
      : `No visit was closed (${left} selected) — they were already closed or deleted at another desk, or your role cannot close visits.`;
    if (_staleVisits.length) { _renderEodList(); _eodMsg(n ? 'warn' : 'err', msg + ' The list shows what is still open.'); }
    else { _closeEodModal(); _alert(n ? 'warning' : 'error', msg); }   // nothing left to show in the dialog: the page notice carries it
  }
  await loadQueue();
}

// ── Walk-in / Appointment mode ─────────────────────
let _mode = 'walkin';

document.getElementById('btn-walkin').addEventListener('click', () => _setMode('walkin'));
document.getElementById('btn-appt').addEventListener('click',   () => _setMode('appointment'));

function _setMode(mode) {
  _mode = mode;
  const isAppt = mode === 'appointment';
  document.getElementById('btn-walkin').classList.toggle('active', !isAppt);
  document.getElementById('btn-appt').classList.toggle('active',    isAppt);
  document.getElementById('appt-when-row').style.display = isAppt ? '' : 'none';
  document.getElementById('panel-title').textContent = isAppt ? 'Book Appointment' : 'New Patient Visit';
  document.getElementById('panel-sub').textContent   = isAppt
    ? 'Schedule a future appointment for a patient'
    : 'Register a patient and add them to today\'s queue';
  const btn = document.getElementById('btn-submit');
  btn.querySelector('.btn-text').textContent = isAppt ? '📅 Book Appointment' : 'Register & Create Visit';
  if (isAppt && !document.getElementById('appt-date').value) {
    document.getElementById('appt-date').value = todayLocalStr();
  }
}

// ── Queue / Appointments / Lab Bills / Reg. Queue / Admission Requests tabs ──
const _allTabs   = ['tab-queue', 'tab-appts', 'tab-incomplete', 'tab-labbills', 'tab-procbills', 'tab-admbill', 'tab-disbill', 'tab-regqueue', 'tab-admreq', 'tab-pkplans', 'tab-vbsearch', 'tab-pending'];
const _allPanels = ['queue-list', 'appt-list', 'incomplete-list', 'lab-bills-list', 'proc-bills-list', 'adm-bill-panel', 'dis-bill-panel', 'reg-queue-list', 'admission-requests-list', 'pk-plans-list', 'vb-search-panel', 'pending-list'];
function _activateTab(tabId, panelId) {
  _allTabs.forEach(id => document.getElementById(id).classList.toggle('active', id === tabId));
  _allPanels.forEach(id => document.getElementById(id).style.display = (id === panelId) ? '' : 'none');
}
document.getElementById('tab-queue').addEventListener('click', () => {
  _activateTab('tab-queue', 'queue-list');
});
document.getElementById('tab-appts').addEventListener('click', () => {
  _activateTab('tab-appts', 'appt-list');
  loadTodaysAppointments();
});
document.getElementById('tab-labbills').addEventListener('click', () => {
  _activateTab('tab-labbills', 'lab-bills-list');
  loadPendingLabBills();
  loadImagingBills();
});
// Session 387-J1 (§4, D9): the doctor's OPD imaging orders are billed here like lab (server-priced, a receipt)
function loadImagingBills() {
  return loadOpdImagingBills(document.getElementById('img-bills-items'), {
    supabase, tenantId, profile,
    onBilled: res => {
      const doc = res.document_number ? `${DOCUMENT_TYPE_LABEL[res.document_type] || 'Bill'} ${res.document_number}` : 'bill';
      _alert('success', `Payment collected (${doc} — ₹${Number(res.amount || 0).toFixed(2)}).${res.receipt_no ? ' Receipt ' + res.receipt_no + '.' : ''}`);
      if (_canPrintOwn && res.bill_id && res.payment_id) openBill(res.bill_id);
    },
  });
}
// Session 392 T1b (D19 item 5): ONE list -- the sittings to pay first, the course deposits, Urgent, and (cashier / accounts) the settlement
function loadProcedureBills() {
  return loadTreatmentDesk(document.getElementById('proc-bills-items'), {
    supabase, tenantId, profile,
    onCount: n => { document.getElementById('procbills-count').textContent = n ? `(${n})` : ''; },
  });
}
document.getElementById('tab-procbills').addEventListener('click', () => {
  _activateTab('tab-procbills', 'proc-bills-list');
  loadProcedureBills();
});
// Session 386d-1 (L6): the number waiting to be billed, on open and every 30 s (the module); red when > 0
watchTreatmentCount(document.getElementById('procbills-count'), { supabase });   // Session 392 T1b
document.getElementById('tab-regqueue').addEventListener('click', () => {
  _activateTab('tab-regqueue', 'reg-queue-list');
  loadRegQueue();
});
document.getElementById('tab-admreq').addEventListener('click', () => {
  _activateTab('tab-admreq', 'admission-requests-list');
  loadAdmissionRequests();
});
// Visits & Bills (Session 328): any past visit's bills and receipts, reprinted as Original / Duplicate by the server.
// Only the roles the database allows (receptionist, cashier, accountant, finance_manager, dept_admin, super_admin).
if (_canReprint) {
  document.getElementById('tab-vbsearch').style.display = '';
  let _vbMounted = false;
  document.getElementById('tab-vbsearch').addEventListener('click', () => {
    _activateTab('tab-vbsearch', 'vb-search-panel');
    if (!_vbMounted) { _vbMounted = true; mountVisitsBillsSearch(document.getElementById('vb-search-panel'), { supabase }); }
  });
}
document.getElementById('tab-pkplans').addEventListener('click', () => {
  _activateTab('tab-pkplans', 'pk-plans-list');
  loadPkCarePlanRequests();
});
// Session 358 (TODO §265-D / §274): visits waiting for reports + casualty registrations to complete
const _loadPending = () => loadPendingFollowups({ supabase, tenantId, container: document.getElementById('pending-list'),
  countEl: document.getElementById('pending-count'), section: 'reports' });
const _loadIncomplete = () => loadPendingFollowups({ supabase, tenantId, container: document.getElementById('incomplete-list'),
  countEl: document.getElementById('incomplete-count'), section: 'incomplete' });
document.getElementById('tab-pending').addEventListener('click', () => {
  _activateTab('tab-pending', 'pending-list');
  _loadPending();
});
document.getElementById('tab-incomplete').addEventListener('click', () => {
  _activateTab('tab-incomplete', 'incomplete-list');
  _loadIncomplete();
});
document.getElementById('tab-admbill').addEventListener('click', () => _activateTab('tab-admbill', 'adm-bill-panel'));
document.getElementById('tab-disbill').addEventListener('click', () => _activateTab('tab-disbill', 'dis-bill-panel'));
_loadPending();
_loadIncomplete();

// ── Pending Lab/Investigation Bills (Session 126) ──
// Shows lab_orders whose charge hasn't actually been collected yet (payment_status
// 'pending' = blocking the lab; 'waived' = "Urgent -- unpaid": the lab may proceed but
// the money is still owed) -- reuses bill_items via lab_order_id instead of a parallel
// ledger, matching the existing Session 124 OPD lab billing rebuild.
// Session 359 (§295): "Urgent" needs a reason and is server-logged (mark_lab_order_urgent); the real fee waiver is the finance
// manager's / MS's (finance.html -> 🧪 Lab owed & waived). The urgent rows show who, why and for how many days it is owed.
let _labOwed = {};   // Session 359: lab order id -> list_lab_outstanding() row
async function loadPendingLabBills() {
  const { data: orders, error } = await supabase
    .from('lab_orders')
    .select('id, priority, payment_status, created_at, due_timing, due_by, order_date, performed_outside, status, walk_in, referral_type, referred_by_name, visits(token_number, patient_id, patients(name, phone, uhid)), lab_order_items(test_name, panel_label)')
    .eq('tenant_id', tenantId)
    // Session 127 -- a trainee doctor's still-unreviewed draft order shouldn't
    // reach the payment counter at all until a supervising doctor finalizes it.
    .eq('review_status', 'finalized')
    .in('payment_status', ['pending', 'waived']);
  if (error) { console.warn('[reception] loadPendingLabBills:', error.message); return; }

  // Session 295 -- "before next visit" orders aren't billed yet: listed in their own
  // group with an estimate, billed on a new bill the day the patient actually pays.
  // One that was done outside (entered by the doctor) or already closed never shows.
  const openOrders = (orders || []).filter(o => !o.performed_outside && o.status !== 'completed');
  const deferred = openOrders.filter(o => o.due_timing === 'next_visit' && o.payment_status === 'pending');
  const nowOrders = openOrders.filter(o => !deferred.includes(o));
  let estimateByOrder = {};
  _deferredLabOrders = Object.fromEntries(deferred.map(o => [o.id, o]));

  // Every open order is priced from the fee master now (same panel/label rules as always) and the
  // fee ids are kept for Collect: the server bills them (Session 325, TODO §95 -- no amount is
  // ever typed or sent from here).
  _labPriced = {};
  _labOnBill = {};
  if (openOrders.length) {
    const book = await loadLabPriceBook(supabase);   // Session 405 (§686): the linked prices (the server checks every line)
    if (book.error) _alert('error', safeErrorMessage(book.error, 'Could not load the lab prices.'));
    openOrders.forEach(o => {
      _labPriced[o.id] = computeLabBillingLines(labItemsToSelection(o.lab_order_items), book);
    });
  }

  const orderIds = nowOrders.map(o => o.id);
  let amountByOrder = {};
  if (_labGst) {
    // GST (Session 323): nothing is on a bill until it is collected -- the priced lines ARE the amount.
    openOrders.forEach(o => {
      amountByOrder[o.id] = _labPriced[o.id].lines.reduce((s, l) => s + (Number(l.price) || 0), 0);
    });
    deferred.forEach(o => { estimateByOrder[o.id] = amountByOrder[o.id] || 0; });
  } else {
    deferred.forEach(o => {
      estimateByOrder[o.id] = _labPriced[o.id].lines.reduce((s, l) => s + (Number(l.price) || 0) * (1 + (Number(l.gst_percent) || 0) / 100), 0);
    });
    if (orderIds.length) {
      const { data: items } = await supabase.from('bill_items').select('lab_order_id,total,gst_amount').in('lab_order_id', orderIds);
      (items || []).forEach(i => {
        amountByOrder[i.lab_order_id] = (amountByOrder[i.lab_order_id] || 0) + (Number(i.total) || 0) + (Number(i.gst_amount) || 0);
        _labOnBill[i.lab_order_id] = true;
      });
    }
    // An order with no line on any bill yet (the doctor's order-time billing is refused once the visit
    // bill is paid) is billed when collected: show what Collect will charge, not Rs 0.
    nowOrders.forEach(o => {
      if (!_labOnBill[o.id]) {
        amountByOrder[o.id] = (_labPriced[o.id]?.lines || []).reduce((s, l) => s + (Number(l.price) || 0) * (1 + (Number(l.gst_percent) || 0) / 100), 0);
      }
    });
  }

  _labOwed = {};
  if (canSeeLabOutstanding(profile) && nowOrders.some(o => o.payment_status === 'waived')) {
    const { data: owed } = await supabase.rpc('list_lab_outstanding');
    (owed || []).forEach(r => { _labOwed[r.lab_order_id] = r; });
  }

  const rank = { stat: 0, urgent: 1, routine: 2 };
  const sortedAll = nowOrders.slice().sort((a, b) =>
    (rank[a.priority] ?? 2) - (rank[b.priority] ?? 2) || new Date(a.created_at) - new Date(b.created_at));

  const totalCount = sortedAll.length + deferred.length;
  document.getElementById('labbills-count').textContent = totalCount ? `(${totalCount})` : '';
  // Session 362 (TODO §313): the search (name / UHID / phone) narrows all three groups; the tab count stays the full count
  const q = _labSearchTerm();
  const sorted = sortedAll.filter(o => _labMatches(o.visits?.patients, q));
  const deferredShown = deferred.filter(o => _labMatches(o.visits?.patients, q));
  document.getElementById('lab-bills-search-count').textContent = q ? `Showing ${sorted.length + deferredShown.length} of ${totalCount} pending` : '';
  const list = document.getElementById('lab-bills-items');
  if (!sorted.length && !deferredShown.length) {
    const none = q ? 'No pending lab bill matches the search' : 'No pending lab/investigation bills';
    list.innerHTML = `<div class="q-empty"><div class="q-empty-icon">✅</div><div class="q-empty-text">${_esc(none)}</div></div>` + await _collectedLabBillsHtml(q);
    return;
  }

  list.innerHTML = sorted.map(o => {
    const tests    = _esc((o.lab_order_items || []).map(i => i.test_name).join(', ') || '—');
    const amount   = amountByOrder[o.id] || 0;
    const tokenNo  = o.visits?.token_number || '—';
    const name     = o.visits?.patients?.name || '—';
    const isWaived = o.payment_status === 'waived';
    const priorityBadge = o.priority !== 'routine'
      ? `<span class="badge" style="background:#ffe0e0;color:#a01a1a">${_esc(o.priority.toUpperCase())}</span>` : '';
    const waivedBadge = isWaived
      ? `<span class="badge" style="background:#ffe0cc;color:#7a1a1a">🚨 URGENT — UNPAID, lab proceeding</span>` : '';
    const owed = isWaived ? _labOwed[o.id] : null;
    const owedLine = owed
      ? `<div class="q-row3" style="color:#7a1a1a">Owed ${_esc(String(owed.days_owed))} day${owed.days_owed === 1 ? '' : 's'} · ${_esc(owed.urgent_by_name || (owed.reason ? 'ordered STAT by the doctor' : 'marked urgent before the log existed'))}${owed.reason ? ' — ' + _esc(owed.reason) : ''}</div>` : '';

    return `<div class="q-item">
      <div class="q-token waiting">${_esc(tokenNo)}</div>
      <div class="q-info">
        <div class="q-name">${_esc(name)} ${priorityBadge}${waivedBadge}${o.walk_in ? `<span class="badge" style="background:#e8f5ee;color:#1a4a2e">${_esc(walkinBadgeText(o))}</span>` : ''}</div>
        <div class="q-row2"><span style="color:var(--text-mid)">${tests}</span></div>
        <div class="q-row3">${_labGst ? 'Est. before GST' : 'Amount due'}: <strong>₹${amount.toFixed(2)}</strong></div>
        ${owedLine}
        ${_unpricedNoteHtml(o.id)}
        <div id="lab-urgent-slot-${o.id}"></div>
      </div>
      <div class="q-right" style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">
        <select id="pm-${o.id}" style="height:26px;font-size:11px;border-radius:5px;border:1px solid var(--border)">
          <option value="cash">Cash</option>
          <option value="upi">UPI</option>
          <option value="card">Card</option>
        </select>
        <input id="pr-${o.id}" aria-label="UPI / card reference" placeholder="Ref (UPI/card)" maxlength="60"
          style="height:26px;width:120px;font-size:11px;border-radius:5px;border:1px solid var(--border);padding:0 6px">
        <div style="display:flex;gap:4px">
          <button class="q-edit-btn" data-onclick="collectLabPayment" data-onclick-a0="${o.id}" style="width:auto;padding:0 8px;font-size:11px;background:var(--green-mid);color:#fff">💰 Collect</button>
          ${!isWaived && canMarkLabUrgent(profile) ? `<button class="q-edit-btn" data-onclick="waiveLabPayment" data-onclick-a0="${o.id}" style="width:auto;padding:0 8px;font-size:11px;background:#a01a1a;color:#fff" title="Send to the lab before payment -- the charge stays owed">🚨 Urgent</button>` : ''}
        </div>
      </div>
    </div>`;
  }).join('') + _deferredLabBillsHtml(deferredShown, estimateByOrder) + await _collectedLabBillsHtml(q);
}

// Session 362 (TODO §313): the Lab Bills search -- at least 2 characters; a name part, the UHID or the phone digits
function _labSearchTerm() {
  const v = (document.getElementById('lab-bills-search')?.value || '').trim().toLowerCase();
  return v.length >= 2 ? v : '';
}
function _labMatches(p, q) {
  if (!q) return true;
  const digits = q.replace(/\D/g, '');
  return String(p?.name || '').toLowerCase().includes(q) || String(p?.uhid || '').toLowerCase().includes(q)
    || (digits.length >= 4 && String(p?.phone || '').replace(/\D/g, '').includes(digits));
}
let _labSearchTimer = null;
window.filterLabBills = function() {
  clearTimeout(_labSearchTimer);
  _labSearchTimer = setTimeout(loadPendingLabBills, 250);
};

// Today's collected lab / investigation bills, each reprintable with its receipt (Session 327).
async function _collectedLabBillsHtml(q = '') {
  if (!_canReprint) return '';
  const start = new Date(istDayStartUTC(todayISTStr()));
  const { bills, payByBill } = await _billsWithReceipts(q => q.eq('bill_type', 'investigation').gte('created_at', start.toISOString()).limit(40));
  if (!bills.length) return '';
  const ids = [...new Set(bills.map(b => b.patient_id).filter(Boolean))];
  const names = {}, pts = {};
  if (ids.length) {
    const { data: rows } = await supabase.from('patients').select('id, name, uhid, phone').eq('tenant_id', tenantId).in('id', ids);
    (rows || []).forEach(p => { names[p.id] = p.name; pts[p.id] = p; });
  }
  const shown = bills.filter(b => _labMatches(pts[b.patient_id], q));   // Session 362 (TODO §313): the search applies here too
  if (!shown.length) return '';
  const t = d => new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  return `<div style="padding:12px 12px 4px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted)">✅ Collected today — print again</div>`
    + shown.map(b => `<div class="q-item" style="align-items:center">
        <div class="q-info">
          <div class="q-name">${_esc(names[b.patient_id] || '—')}</div>
          <div class="q-row3">${_esc(t(b.created_at))} · ${_esc(String(b.payment_mode || '').toUpperCase())} · <strong>₹${Number(b.final_amount || 0).toLocaleString('en-IN')}</strong></div>
        </div>
        <div class="q-right">${billReprintHtml(b, payByBill[b.id], _esc)}</div>
      </div>`).join('');
}

// Session 330c -- a visible warning on an order with an unpriced test: Collect is blocked until the admin adds the price.
function _unpricedNoteHtml(orderId) {
  const un = _labPriced[orderId]?.unmatched || [];
  if (!un.length) return '';
  return `<div class="q-row3" style="color:#a01a1a;font-weight:600">⚠ No price set for: ${_esc(un.join(', '))} — cannot be collected until the admin adds it in the fee master.</div>`;
}

// Session 295 -- "Advised for next visit" group (see loadPendingLabBills).
let _deferredLabOrders = {};
function _deferredLabBillsHtml(deferred, estimateByOrder) {
  if (!deferred.length) return '';
  const fmt = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''; // ist-ok: local calendar date, same day everywhere
  const today = todayLocalStr();
  const rows = deferred.slice().sort((a, b) => String(a.due_by || '9999').localeCompare(String(b.due_by || '9999'))).map(o => {
    const tests = _esc((o.lab_order_items || []).map(i => i.test_name).join(', ') || '—');
    const name  = o.visits?.patients?.name || '—';
    const overdue = o.due_by && o.due_by < today;
    return `<div class="q-item">
      <div class="q-token" style="background:var(--blue-light,#e3f0ff);color:var(--blue,#1a4080)" aria-hidden="true">📅</div>
      <div class="q-info">
        <div class="q-name">${_esc(name)} <span class="badge" style="background:#e3f0ff;color:#1a4080">📅 ADVISED FOR NEXT VISIT</span></div>
        <div class="q-row2"><span style="color:var(--text-mid)">${tests}</span></div>
        <div class="q-row3">Advised ${fmt(o.order_date)}${o.due_by ? ` · ${overdue ? '⚠ was due' : 'due by'} ${fmt(o.due_by)}` : ''} · Est. <strong>₹${(estimateByOrder[o.id] || 0).toFixed(2)}</strong> — billed only when collected</div>
        ${_unpricedNoteHtml(o.id)}
      </div>
      <div class="q-right" style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">
        <select id="pm-${o.id}" aria-label="Payment mode" style="height:26px;font-size:11px;border-radius:5px;border:1px solid var(--border)">
          <option value="cash">Cash</option>
          <option value="upi">UPI</option>
          <option value="card">Card</option>
        </select>
        <input id="pr-${o.id}" aria-label="UPI / card reference" placeholder="Ref (UPI/card)" maxlength="60"
          style="height:26px;width:120px;font-size:11px;border-radius:5px;border:1px solid var(--border);padding:0 6px">
        <button class="q-edit-btn" data-onclick="collectLabPayment" data-onclick-a0="${o.id}" style="width:auto;padding:0 8px;font-size:11px;background:var(--green-mid);color:#fff">💰 Collect & send to lab</button>
      </div>
    </div>`;
  }).join('');
  return `<div style="padding:8px 12px 4px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--text-muted)">📅 Advised for next visit — collect only when the patient is here for the test</div>` + rows;
}

// Collect: one server call for every organisation (Session 323 GST, Session 325 legacy). The server
// bills the order only if its charge is not already on a bill (a "before next visit" order, or a
// GST order -- a legacy today-order was added to the visit bill when the doctor ordered it, so it is
// just marked collected), and marks the order paid in the same transaction.
// Session 363 (§259): "🧪 Lab only (walk-in)" -- the booking panel (the server decides who may book, Self / consent, the price)
window.openWalkinLab = function() {
  const slot = document.getElementById('wk-slot');
  if (!slot) return;
  openWalkinPanel({ supabase, tenantId, slot, getPatient: () => _patient, onBooked: () => loadPendingLabBills(), notify });
};
// owner (31 Oct 2026, rehearsal): a direct entry for a patient who is not the hospital's -- details, tests, payment, sent to the lab
window.openOutsideLab = function() {
  const slot = document.getElementById('wk-slot');
  if (!slot) return;
  openWalkinPanel({ supabase, tenantId, slot, getPatient: () => null, onBooked: () => loadPendingLabBills(), notify, mode: 'outside' });
};
{ const b = document.getElementById('wk-open'); if (b) b.hidden = !canBookWalkin(profile); }
{ const b = document.getElementById('wk-outside'); if (b) b.hidden = !canBookWalkin(profile); }
// Session 363 (owner B3, 27 Oct 2026): a cashier (with no front-desk role) uses this page for 💰 Lab Bills ONLY -- collect, Urgent, the
// walk-in booking; the registration form and the other tabs are hidden (the server decides every action: create_investigation_bill,
// mark_lab_order_urgent, create_walkin_lab_order all allow the cashier)
// §432: a doctor + cashier at a hospital, teaching hospital or college is here only as the cashier (the server closes the rest to the doctor)
const _labBillsOnly = [profile?.role, profile?.secondary_role].includes('cashier')
  && !['receptionist', 'nurse', 'super_admin', 'dept_admin'].some(r => [profile?.role, profile?.secondary_role].includes(r))
  && (![profile?.role, profile?.secondary_role].includes('doctor') || HOSP_STAFFED_RECEPTION_TYPES.includes(tenant?.type));
if (_labBillsOnly) {
  document.body.classList.add('lab-bills-only');
  document.getElementById('tab-labbills')?.click();
}
window.collectLabPayment = async function(orderId) {
  const mode = document.getElementById('pm-' + orderId)?.value || 'cash';
  const reference = document.getElementById('pr-' + orderId)?.value?.trim() || null;
  if (mode !== 'cash' && !reference) { _alert('error', 'Enter the UPI / card transaction reference.'); return; }
  const priced = _labPriced[orderId] || { lines: [], unmatched: [] };
  // Session 330c: an unpriced test BLOCKS collection (GST and legacy) -- no bill, the order is not marked paid.
  // (A legacy order already on the visit bill with every test priced still just gets marked collected: no lines needed.)
  const gate = labCollectGate({ lines: priced.lines, unmatched: priced.unmatched });
  if (gate.blocked && (priced.unmatched.length || _labGst || !_labOnBill[orderId])) {
    _alert('error', gate.message);
    return;
  }
  const res = await createInvestigationBill({
    supabase, labOrderId: orderId, lines: priced.lines, paymentMode: mode, reference,   // 387-J1b: each line with its tests
  });
  if (res.error) { _alert('error', safeErrorMessage(res.error, 'Could not create the investigation bill.')); return; }
  if (res.bill_id) {
    await logAudit('create_bill', 'bills', res.bill_id, {
      bill_type: 'investigation', lab_order_id: orderId, total_amount: Number(res.final_amount) || 0,
      ...(res.document_number && { document_number: res.document_number, document_type: res.document_type }),
      payment_mode: mode,
    }, _ctx);
  }
  const amount = `₹${Number(res.final_amount || 0).toFixed(2)}`;
  const what = res.bill_id
    ? (res.document_number ? `${DOCUMENT_TYPE_LABEL[res.document_type] || 'Bill'} ${res.document_number} — ${amount}` : `new investigation bill — ${amount}`)
    : 'already on this visit’s earlier bill';
  const rcpt = res.receipt_no ? ` Receipt ${res.receipt_no}.` : '';
  _alert('success', `Payment collected (${what}) — lab notified.${rcpt}`);
  if (_canPrintOwn && res.bill_id && res.payment_id) openBill(res.bill_id);   // Bill cum Receipt: the bill and its payment on one page
  loadPendingLabBills();
};

// Session 359 (§295, owner Q4): "Urgent -- proceed before payment" -- an in-page panel with the reason (no confirm()); the server checks
// who (receptionist / cashier / Super Admin), logs who / when / why / the amount, and the order stays owed until collected.
window.waiveLabPayment = function(orderId) {
  const slot = document.getElementById('lab-urgent-slot-' + orderId);
  if (!slot) return;
  if (slot.childElementCount) { slot.replaceChildren(); return; }
  const priced = _labPriced[orderId] || { lines: [] };
  const row = slot.closest('.q-item');
  slot.append(buildLabReasonPanel({ supabase, mode: 'urgent',
    feeIds: priced.lines.map(l => l.fee_structure_id).filter(Boolean),
    order: { id: orderId, patient_name: row?.querySelector('.q-name')?.childNodes[0]?.textContent?.trim(),
             tests: row?.querySelector('.q-row2')?.textContent?.trim(), amount: priced.lines.reduce((s, l) => s + (Number(l.price) || 0), 0) },
    onDone: m => { _alert('success', m); loadPendingLabBills(); },
    onClose: () => slot.replaceChildren() }));
};

// ── Admission Requests (Session 205 cont.) ──────────────────────────
// Real hospital process: a doctor advises admission (doctor.html's Admission Advice
// tab) with a cost estimate; reception sees it here, collects the advance, and
// admits (ipd.html?advice_id=..., create_ipd_admission RPC -- see
// sql/session205_admission_advice.sql). Never a second admit form on this page --
// this tab is purely a queue + handoff, same "open in new tab, prefilled" pattern
// doctor.js's old openIPDAdmission() already used.
let _admReqSubscription = null;

async function loadAdmissionRequests() {
  const { data, error } = await supabase
    .from('admission_advice')
    // Session 293 -- real bug found live: admission_advice<->pk_care_plans has TWO FKs
    // (admission_advice.pk_care_plan_id, and the reverse pk_care_plans.admission_advice_id
    // set right after this row's own insert -- see doctor.js's savePkCarePlan()), so the
    // implicit `pk_care_plans(...)` embed was ambiguous and PostgREST rejected the WHOLE
    // query outright -- this entire tab has been unable to load ANY row with a linked PK
    // Care Plan (global or custom protocol alike) since Session 279 added this embed, the
    // error being silently swallowed by the early-return below. Disambiguated via the real
    // FK constraint name (confirmed against pg_constraint) -- the direction this query
    // actually wants, admission_advice.pk_care_plan_id -> pk_care_plans.id.
    .select('id, clinical_indication, expected_duration_days, duration_note, room_type_preference, payer_type, estimated_total, advance_amount_suggested, created_at, patients(name, phone), profiles!doctor_id(full_name), departments(name), pk_care_plan_id, pk_care_plans!admission_advice_pk_care_plan_id_fkey(pk_care_plan_protocols(protocol_label, niruha_formula_name, custom_formulation_name))')
    .eq('tenant_id', tenantId)
    .eq('status', 'pending')
    .order('created_at', { ascending: true });
  if (error) { console.warn('[reception] loadAdmissionRequests:', error.message); return; }

  const rows = data || [];
  document.getElementById('admreq-count').textContent = rows.length ? `(${rows.length})` : '';
  const list = document.getElementById('admission-requests-list');
  if (!rows.length) {
    list.innerHTML = `<div class="q-empty"><div class="q-empty-icon">🛏️</div><div class="q-empty-text">No pending admission advice right now.</div></div>`;
    _admReqAfterRender(list);
    return;
  }

  const ROOM_LABELS = { general:'General Ward', semi_private:'Semi-Private', private:'Private', icu:'ICU / HDU' };
  list.innerHTML = rows.map(r => {
    const waitedFor = _waitTime(r.created_at);
    const roomLabel = ROOM_LABELS[r.room_type_preference] || r.room_type_preference || '—';
    const payerBadge = r.payer_type === 'insurance'
      ? `<span class="badge" style="background:#e3f0ff;color:#1a4080">INSURANCE</span>` : '';
    // Session 279 -- an admission-setting Panchakarma Care Plan's protocols (and any
    // doctor-named Niruha Basti formula) shown here too, same as the Day Care/OPD
    // PK Care Plans queue already does. Session 281 -- same for the new generic
    // Formulation Name (custom_formulation_name), Niruha's own name still wins if both
    // are somehow present since it's the more specific of the two.
    const pkProtocolNames = (r.pk_care_plans?.pk_care_plan_protocols || [])
      .map(p => {
        const named = p.niruha_formula_name || p.custom_formulation_name;
        return named ? `${p.protocol_label} (${named})` : p.protocol_label;
      })
      .join(', ');
    return `<div class="q-item">
      <div class="q-token waiting">🛏️</div>
      <div class="q-info">
        <div class="q-name">${_esc(r.patients?.name || '—')} ${payerBadge}</div>
        <div class="q-row2"><span style="color:var(--text-mid)">${_esc(r.departments?.name || '—')} · ${_esc(roomLabel)} · ${r.expected_duration_days || '?'} day${r.expected_duration_days>1?'s':''}${r.duration_note ? ' ('+_esc(r.duration_note)+')' : ''}</span></div>
        <!-- Real bug found live-testing on SDM (14 Sep): full_name already includes "Dr"
             for most doctor profiles here -- an added "Dr." prefix doubled up. Matches the
             no-prefix convention ipd.js's own doctor display already uses. -->
        <div class="q-row2"><span style="color:var(--text-mid)">Advised by ${_esc(r.profiles?.full_name || '—')} · waiting ${waitedFor}</span></div>
        ${pkProtocolNames ? `<div class="q-row2"><span style="color:var(--green-mid)">🌸 ${_esc(pkProtocolNames)}</span></div>` : ''}
        <div class="q-row3">${_esc(r.clinical_indication || '')}</div>
        <div class="q-row3">Estimated total: <strong>₹${Number(r.estimated_total||0).toLocaleString('en-IN')}</strong> · Suggested advance: <strong>₹${Number(r.advance_amount_suggested||0).toLocaleString('en-IN')}</strong></div>
      </div>
      <div class="q-right" style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">
        <button class="q-edit-btn" data-onclick="openAdmissionFromAdvice" data-onclick-a0="${r.id}" style="width:auto;padding:0 10px;font-size:11px;background:var(--green-mid);color:#fff">🛏️ Collect deposit &amp; admit →</button>
        <button class="q-edit-btn" data-onclick="openRefuseAdmission" data-onclick-a0="${r.id}" style="width:auto;padding:0 8px;font-size:11px;background:#a01a1a;color:#fff">✕ Patient refuses admission</button>
      </div>
    </div>`;
  }).join('');
  _admReqAfterRender(list);
}

window.openAdmissionFromAdvice = function(adviceId) {
  window.open(`ipd.html?advice_id=${encodeURIComponent(adviceId)}`, '_blank');
};

// Session 356 (TODO §265-A, D13): "Refused admission against medical advice" -- an in-page panel (no native
// confirm), a required reason; the server records it (refuse_admission_advice) and alerts the advising doctor;
// then the printable signature form (printAdmissionRefusal.html -- record_document_print decides Original /
// DUPLICATE COPY). The panel node and the "last 30 days" list survive the 30-second queue refresh.
let _refuseAdviceId = null;
let _refusePanel = null;
function _admReqAfterRender(list) {
  if (_refusePanel && _refuseAdviceId) list.prepend(_refusePanel);
  _renderRecentRefusals(list);
  _decorateAdmissionRows(list);
}

// Session 357 (TODO §265-C): the counter step on each advice -- its stage (server: list_awaiting_deposit), the payer & insurance
// panel, the pre-auth request / the insurer's decision on the advice's case, the deposit waiver (finance_manager / MS / super_admin;
// the server decides), and admitted patients whose deposit is due. One open panel at a time; it survives the 30-second refresh.
let _ctr = null;   // { id, panel }
async function _openCounterPanel(r, mode) {
  let caseRow = null;
  if (mode === 'preauth_request' || mode === 'preauth_decision') {
    // Session 357c (Q1): an admitted patient's case is found by its admission, an advice's by the advice
    const { data } = await supabase.from('ipd_insurance_cases').select('id, insurer_name, policy_number, pre_auth_status')
      .eq('tenant_id', tenantId).eq(r.kind === 'admission' ? 'ipd_admission_id' : 'admission_advice_id', r.id).eq('status', 'open').maybeSingle();
    caseRow = data;
  }
  _ctr?.panel.remove();
  const panel = buildCounterPanel({ supabase, tenantId, advice: r, mode, caseRow,
    onDone: () => loadAdmissionRequests(), onClose: () => { _ctr?.panel.remove(); _ctr = null; loadAdmissionRequests(); } });
  _ctr = { id: r.id, panel };
  document.getElementById('admission-requests-list').prepend(panel);
  panel.querySelector('select, input, textarea')?.focus();
}
function _ctrBtn(label, bg, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'q-edit-btn';
  b.style.cssText = `width:auto;padding:0 10px;font-size:11px;min-height:44px;${bg ? `background:${bg};color:#fff` : ''}`;
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}
async function _decorateAdmissionRows(list) {
  const { data, error } = await supabase.rpc('list_awaiting_deposit');
  if (error) return;
  const rows = data || [];
  const byId = new Map(rows.filter(r => r.kind === 'advice').map(r => [r.id, r]));
  const canWaive = canWaiveDeposit(profile);
  for (const item of list.querySelectorAll('.q-item')) {
    const id = item.querySelector('[data-onclick="openAdmissionFromAdvice"]')?.dataset.onclickA0;
    const r = byId.get(id);
    if (!r || item.querySelector('[data-part="stage"]')) continue;
    const line = document.createElement('div');
    line.className = 'q-row3';
    line.dataset.part = 'stage';
    line.append(stageChip(r.stage));
    item.querySelector('.q-info')?.append(line);
    const right = item.querySelector('.q-right');
    if (!right) continue;
    right.append(_ctrBtn('💳 Payer & insurance', null, () => _openCounterPanel(r, 'payer')));
    if (r.stage === 'pre_auth_not_requested') right.append(_ctrBtn('📨 Request pre-auth', null, () => _openCounterPanel(r, 'preauth_request')));
    if (r.stage === 'pre_auth_pending') right.append(_ctrBtn("📄 Insurer's decision", null, () => _openCounterPanel(r, 'preauth_decision')));
    // Session 357c (a): insurance / corporate need a deposit too -- the waiver is offered for every payer but a government scheme
    if (canWaive && !r.waived && !SCHEMES.includes(r.payer_type || 'self_pay') && r.stage !== 'deposit_waived') {
      right.append(_ctrBtn('Waive deposit', 'var(--gold)', () => _openCounterPanel(r, 'waive')));
    }
  }
  if (_ctr && !list.contains(_ctr.panel)) list.prepend(_ctr.panel);
  // admitted patients whose deposit is due (an emergency admission, or a pre-auth rejected after admission) -> the Account drawer
  list.querySelector('[data-part="due"]')?.remove();
  list.querySelector('[data-part="npa"]')?.remove();
  const due = rows.filter(r => r.kind === 'admission' && r.stage === 'deposit_due');
  // Session 357c (c): the tab's count = the pending advices + the admitted patients whose deposit is due
  const pendingCount = rows.filter(r => r.kind === 'advice').length;
  document.getElementById('admreq-count').textContent = pendingCount + due.length ? `(${pendingCount + due.length})` : '';
  // Session 357c (Q1): admitted insurance patients whose pre-auth is not requested yet -- shown until it is requested
  const npa = rows.filter(r => r.kind === 'admission' && r.stage === 'admitted_pre_auth_not_requested');
  if (npa.length) {
    const nbox = document.createElement('div');
    nbox.dataset.part = 'npa';
    nbox.style.cssText = 'margin:8px;padding:8px 10px;border:1.5px solid var(--orange);border-radius:8px;background:#fff8f0';
    const nh = document.createElement('div');
    nh.style.cssText = 'font-size:12px;font-weight:700;color:#8a3a00';
    nh.textContent = `⚠ Admitted — pre-auth not requested (${npa.length})`;
    nbox.append(nh, ...awaitingRows(npa));
    for (const [i, r] of npa.entries()) {
      nbox.children[i + 1].append(_ctrBtn('📨 Request pre-auth', null, () => _openCounterPanel(r, 'preauth_request')));
    }
    list.prepend(nbox);
  }
  if (!due.length) return;
  const box = document.createElement('div');
  box.dataset.part = 'due';
  box.style.cssText = 'margin:8px;padding:8px 10px;border:1.5px solid #a01a1a;border-radius:8px;background:#fff7f7';
  const h = document.createElement('div');
  h.style.cssText = 'font-size:12px;font-weight:700;color:#7a1f1f';
  h.textContent = `💰 Admitted — deposit due (${due.length})`;
  box.append(h, ...awaitingRows(due, { onAccount: id => window.open(`ipd.html?account=${encodeURIComponent(id)}`, '_blank') }));
  if (canWaive) {
    for (const [i, r] of due.entries()) {
      box.children[i + 1].append(_ctrBtn('Waive deposit', 'var(--gold)', () => _openCounterPanel(r, 'waive')));
    }
  }
  list.prepend(box);
}
function _refuseBtn(label, onclick, primary) {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.onclick = onclick;
  b.style.cssText = primary
    ? `min-height:44px;padding:0 14px;background:${primary};color:#fff;border:none;border-radius:8px;font-weight:600;cursor:pointer`
    : 'min-height:44px;padding:0 14px;background:#fff;border:1px solid var(--border);border-radius:8px;cursor:pointer';
  b.textContent = label;
  return b;
}
function _buildRefusePanel() {
  const panel = document.createElement('div');
  panel.style.cssText = 'margin:8px;padding:12px 14px;border:1.5px solid #a01a1a;border-radius:8px;background:#fff7f7';
  const title = document.createElement('div');
  title.dataset.part = 'title';
  title.style.cssText = 'font-size:13px;font-weight:700;color:#7a1f1f;margin-bottom:6px';
  const form = document.createElement('div');
  form.dataset.part = 'form';
  const lab = document.createElement('label');
  lab.htmlFor = 'refuse-reason';
  lab.style.cssText = 'display:block;font-size:12px;font-weight:600;color:var(--text-mid);margin-bottom:4px';
  lab.textContent = 'Reason the patient / relative gives (required — printed on the form)';
  const ta = document.createElement('textarea');
  ta.id = 'refuse-reason';
  ta.maxLength = 500;
  ta.style.cssText = "width:100%;min-height:60px;box-sizing:border-box;font-family:'DM Sans',sans-serif";
  ta.placeholder = 'e.g. family wants to consult another hospital; cannot stay due to work';
  const fBtns = document.createElement('div');
  fBtns.style.cssText = 'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap';
  const go = _refuseBtn('Record refusal', 'confirmRefuseAdmission', '#a01a1a');
  go.dataset.part = 'go';
  fBtns.append(go, _refuseBtn('Back', 'closeRefuseAdmission'));
  form.append(lab, ta, fBtns);
  const done = document.createElement('div');
  done.dataset.part = 'done';
  done.hidden = true;
  const msg = document.createElement('div');
  msg.setAttribute('role', 'status');
  msg.style.cssText = 'font-size:12.5px;color:var(--green-deep);font-weight:600;margin-bottom:8px';
  msg.textContent = '✓ Recorded as "Refused admission against medical advice". The advising doctor has been alerted.';
  const dBtns = document.createElement('div');
  dBtns.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
  const pr = _refuseBtn('🖨 Print the form for signature', 'printAdmissionRefusal', 'var(--green-deep)');
  pr.dataset.part = 'print';
  dBtns.append(pr, _refuseBtn('Done', 'closeRefuseAdmission'));
  done.append(msg, dBtns);
  panel.append(title, form, done);
  return panel;
}
const _rp = part => _refusePanel.querySelector(`[data-part="${part}"]`);
window.openRefuseAdmission = function(adviceId) {
  if (!_refusePanel) _refusePanel = _buildRefusePanel();
  _refuseAdviceId = adviceId;
  const row = [...document.querySelectorAll('[data-onclick="openRefuseAdmission"]')].find(b => b.dataset.onclickA0 === adviceId)?.closest('.q-item');
  const who = row?.querySelector('.q-name')?.textContent?.trim() || 'this patient';
  _rp('title').textContent = `Patient refuses admission against medical advice — ${who}`;
  _rp('form').hidden = false;
  _rp('done').hidden = true;
  _refusePanel.querySelector('textarea').value = '';
  _rp('print').dataset.onclickA0 = adviceId;
  document.getElementById('admission-requests-list').prepend(_refusePanel);
  _refusePanel.querySelector('textarea').focus();
};
window.closeRefuseAdmission = function() {
  _refuseAdviceId = null;
  _refusePanel?.remove();
  loadAdmissionRequests();
};
window.confirmRefuseAdmission = async function() {
  const reason = _refusePanel.querySelector('textarea').value.trim();
  if (reason.length < 5) { _alert('error', 'Give the reason the patient refused admission (at least 5 characters).'); return; }
  const btn = _rp('go');
  btn.disabled = true;
  const { data, error } = await supabase.rpc('refuse_admission_advice', { p_advice_id: _refuseAdviceId, p_reason: reason });
  btn.disabled = false;
  if (error || !data) { _alert('error', safeErrorMessage(error, 'Could not record the refusal.')); return; }
  _rp('form').hidden = true;
  _rp('done').hidden = false;
  loadAdmissionRequests();
};
// opened straight from the click (a window.open after an await is blocked as a pop-up)
window.printAdmissionRefusal = function(adviceId) {
  window.open(`printAdmissionRefusal.html?adviceId=${encodeURIComponent(adviceId)}`, '_blank');
};
async function _renderRecentRefusals(list) {
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const { data, error } = await supabase.from('admission_advice')
    .select('id, refused_at, patients(name, uhid), profiles!doctor_id(full_name)')
    .eq('tenant_id', tenantId).eq('status', 'declined').not('refused_at', 'is', null).gte('refused_at', since)
    .order('refused_at', { ascending: false }).limit(20);
  list.querySelector('[data-part="refusals"]')?.remove();
  if (error || !data?.length) return;
  const wrap = document.createElement('div');
  wrap.dataset.part = 'refusals';
  wrap.style.cssText = 'margin:10px 8px;padding-top:8px;border-top:1px solid var(--border)';
  const h = document.createElement('div');
  h.style.cssText = 'font-size:11.5px;font-weight:700;color:var(--text-mid);margin-bottom:4px';
  h.textContent = 'Refused admission against medical advice — last 30 days';
  wrap.append(h);
  for (const r of data) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;font-size:11.5px';
    const t = document.createElement('span');
    t.textContent = `${r.patients?.name || '—'} (${r.patients?.uhid || '—'}) · advised by ${r.profiles?.full_name || '—'} · ${new Date(r.refused_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })}`;
    const b = _refuseBtn('🖨 Form', 'printAdmissionRefusal');
    b.dataset.onclickA0 = r.id;
    row.append(t, b);
    wrap.append(row);
  }
  list.append(wrap);
}

function _initAdmissionRequests() {
  document.getElementById('tab-admreq').style.display = '';
  loadAdmissionRequests();
  _admReqSubscription = supabase
    .channel(`admreq-${profile.id}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'admission_advice' }, () => loadAdmissionRequests())
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'admission_advice' }, () => loadAdmissionRequests())
    .subscribe();
}
setInterval(() => { if (_admReqSubscription) loadAdmissionRequests(); }, 30_000);

// ── Panchakarma Care Plan requests -- Day Care/OPD only (Session 209) ──────
// Admission-setting PK plans reuse admission_advice/create_ipd_admission() as-is (see
// loadAdmissionRequests() above -- doctor.js's PK wizard just becomes another producer
// of admission_advice rows, no changes needed there). Day Care/OPD plans never touch a
// real bed, so they get this lighter queue instead: reception confirms the advance
// actually collected, which creates a `bills` row (reusing bills.advance_credited, the
// exact same column Session 205 built for IPD admissions' advance) and flips the plan
// to 'active'.
let _pkPlansSubscription = null;

// F21 (owner re-rehearsal, 29 Nov 2026): the 30 s reload and the realtime refresh rebuilt the list and put the pre-filled amount back
// over what reception had typed (₹1,500 typed -> ₹1,800 collected). The list is not rebuilt while reception is working on a card
// (a field focused, or a "Yes, collect and activate?" strip open); otherwise what was typed is kept per plan.
function _pkPlansBusy(list) {
  return !!list && (!!list.querySelector('.pk-confirm') || list.contains(document.activeElement));
}
async function loadPkCarePlanRequests() {
  if (_pkPlansBusy(document.getElementById('pk-plans-list'))) return;
  const { data, error } = await supabase
    .from('pk_care_plans')
    .select('id, setting, estimated_total, advance_amount_suggested, created_at, patients(name, phone), profiles!doctor_id(full_name), pk_care_plan_protocols(protocol_label, niruha_formula_name, custom_formulation_name), sched_holds(status, expires_at, created_at)')
    .eq('tenant_id', tenantId)
    .eq('status', 'finalized')
    .in('setting', ['day_care', 'opd'])
    .order('created_at', { ascending: true });
  if (error) { console.warn('[reception] loadPkCarePlanRequests:', error.message); return; }

  const rows = data || [];
  document.getElementById('pkplans-count').textContent = rows.length ? `(${rows.length})` : '';
  const list = document.getElementById('pk-plans-list');
  if (!rows.length) {
    list.innerHTML = `<div class="q-empty"><div class="q-empty-icon">🌸</div><div class="q-empty-text">No pending Panchakarma Care Plans right now.</div></div>`;
    return;
  }

  const SETTING_LABELS = { day_care: 'Day Care', opd: 'OPD-based' };
  // Session 392 T1b (D1 / D3): the course at the prices FIXED on the order (the server's quote) -- the doctor's page estimate is no longer used
  const quotes = Object.fromEntries(await Promise.all(rows.map(async r => {
    const { data: q } = await supabase.rpc('treatment_plan_quote', { p_plan: r.id });
    return [r.id, q || null];
  })));
  // F21: what the consultation's account already holds counts at activation (the server adds it) -- show it, pre-fill only the rest
  const held = {};
  const { data: accs, error: accErr } = await supabase.rpc('treatment_accounts_list', { p_patient: null });
  for (const a of accErr ? [] : (accs || [])) held[a.account_id] = Math.max(0, Number(a.balance || 0));
  // keep what reception typed on each card (amount, mode, reference) across the rebuild
  const typed = {};
  for (const it of list.querySelectorAll('.q-item[data-plan]')) {
    const amt = it.querySelector('.pk-advance-amount');
    typed[it.dataset.plan] = { amount: amt?.dataset.edited === '1' ? amt.value : null,
      mode: it.querySelector('.pk-advance-mode')?.value, ref: it.querySelector('.pk-advance-ref')?.value || '' };
  }
  if (_busyAgain(list)) return;
  list.innerHTML = rows.map(r => {
    const q = quotes[r.id] || {};
    const waitedFor = _waitTime(r.created_at);
    // Session 279 -- carry the doctor's named Niruha Basti formula through to
    // reception, so it's identifiable here, not just a generic "Basti" line. Session 281
    // -- same for the generic Formulation Name (custom_formulation_name).
    const protocolNames = (r.pk_care_plan_protocols || [])
      .map(p => {
        const named = p.niruha_formula_name || p.custom_formulation_name;
        return named ? `${p.protocol_label} (${named})` : p.protocol_label;
      })
      .join(', ') || '—';
    const have = accErr ? null : Number(held[q.account_id] || 0);
    const suggested = Math.max(0, Number(q.deposit_funded_total ?? 0) - (have || 0));
    const firstDay = Math.max(0, Number(q.first_day_amount ?? 0) - (have || 0));
    const heldLine = have === null ? '<div class="q-row3" style="color:var(--text-mid)">Could not read what the account already holds — the server counts it when you activate.</div>'
      : have > 0 ? `<div class="q-row3">Already held on the account: <strong>₹${have.toLocaleString('en-IN')}</strong> (counts toward the deposit)</div>` : '';
    const unpriced = (q.unpriced || []).length ? `<div class="q-row3" style="color:var(--red, #b03a2e)">No price set for: ${_esc(q.unpriced.join(', '))} — not covered by the deposit (Finance prices it).</div>` : '';
    // Session 388s1 (S1): the doctor's held slots -- until when, or released (the sessions are then searched again at activation)
    const hold = (r.sched_holds || []).sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)))[0];
    const holdLine = !hold ? 'No slots held — the sessions are searched when you activate.'
      : hold.status === 'held' ? `📌 Slots held until ${new Date(hold.expires_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}`
      : 'Held slots released (not activated in time) — the sessions are searched again when you activate.';
    return `<div class="q-item" data-plan="${_esc(r.id)}">
      <div class="q-token waiting">🌸</div>
      <div class="q-info">
        <div class="q-name">${_esc(r.patients?.name || '—')}</div>
        <div class="q-row2"><span style="color:var(--text-mid)">${_esc(SETTING_LABELS[r.setting] || r.setting)} · ${_esc(protocolNames)}</span></div>
        <div class="q-row2"><span style="color:var(--text-mid)">Advised by ${_esc(r.profiles?.full_name || '—')} · waiting ${waitedFor}</span></div>
        <div class="q-row3">Course (fixed prices): <strong>₹${Number(q.total || 0).toLocaleString('en-IN')}</strong> · ${have ? 'Still to collect' : 'Suggested deposit'}: <strong>₹${suggested.toLocaleString('en-IN')}</strong> · First day (minimum${have ? ', still needed' : ''}): <strong>₹${firstDay.toLocaleString('en-IN')}</strong></div>
        ${heldLine}
        ${unpriced}
        <div class="q-row3" style="color:var(--text-mid)">${_esc(holdLine)}</div>
        <div class="q-row3" style="display:flex;gap:6px;align-items:center;margin-top:4px">
          <input type="number" class="pk-advance-amount" value="${suggested}" min="0" style="width:100px;height:30px;border:1px solid var(--border);border-radius:6px;padding:0 8px;font-size:12px"/>
          <select class="pk-advance-mode" style="height:30px;border:1px solid var(--border);border-radius:6px;font-size:12px">
            <option value="cash">Cash</option>
            <option value="card">Card</option>
            <option value="upi">UPI</option>
            <option value="cheque">Cheque</option>
            <option value="neft">NEFT</option>
          </select>
          <input type="text" class="pk-advance-ref" maxlength="100" aria-label="Payment reference (not for cash)" placeholder="Reference (not for cash)" style="width:150px;height:30px;border:1px solid var(--border);border-radius:6px;padding:0 8px;font-size:12px"/>
        </div>
      </div>
      <div class="q-right" style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">
        <button class="q-edit-btn" data-onclick="activatePkCarePlan" data-onclick-a0="${r.id}" data-onclick-a1="@this" style="width:auto;padding:0 10px;font-size:11px;background:var(--green-mid);color:#fff">💰 Collect Advance &amp; Activate</button>
      </div>
    </div>`;
  }).join('');
  for (const it of list.querySelectorAll('.q-item[data-plan]')) {
    const t = typed[it.dataset.plan]
    const amt = it.querySelector('.pk-advance-amount')
    amt?.addEventListener('input', () => { amt.dataset.edited = '1' })
    if (!t) continue
    if (t.amount !== null && amt) { amt.value = t.amount; amt.dataset.edited = '1' }
    if (t.mode) it.querySelector('.pk-advance-mode').value = t.mode
    if (t.ref) it.querySelector('.pk-advance-ref').value = t.ref
  }
}
// the quote reads take a moment: reception may have started typing meanwhile
function _busyAgain(list) { return _pkPlansBusy(list); }

window.activatePkCarePlan = async function(planId, btnEl) {
  const row = btnEl.closest('.q-item');
  const amount = parseFloat(row.querySelector('.pk-advance-amount').value) || 0;
  const mode = row.querySelector('.pk-advance-mode').value;
  if (amount < 0) { _alert('error', 'Enter the deposit actually collected.'); return; }   // Session 392 T1b: the server checks the first-day minimum
  // Session 388s1: an in-page confirmation (no native confirm() in a money flow)
  row.querySelector('.pk-confirm')?.remove();
  const strip = document.createElement('div');
  strip.className = 'pk-confirm';
  strip.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px;font-size:12px';
  const q = document.createElement('span'); q.textContent = `Collect a refundable deposit of ₹${amount.toLocaleString('en-IN')} (${mode}) and activate?`;
  const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'q-edit-btn'; yes.style.cssText = 'width:auto;min-height:32px;padding:0 10px;background:var(--green-deep);color:#fff';
  yes.textContent = 'Yes, collect and activate'; yes.addEventListener('click', () => _activatePkCarePlanConfirm(planId, yes));
  const no = document.createElement('button'); no.type = 'button'; no.className = 'q-edit-btn'; no.style.cssText = 'width:auto;min-height:32px;padding:0 10px';
  no.textContent = 'Cancel'; no.addEventListener('click', () => strip.remove());
  strip.append(q, yes, no);
  row.querySelector('.q-info').append(strip);
};
async function _activatePkCarePlanConfirm(planId, btnEl) {
  const row = btnEl.closest('.q-item');
  const amount = parseFloat(row.querySelector('.pk-advance-amount').value) || 0;
  const mode = row.querySelector('.pk-advance-mode').value;
  btnEl.disabled = true;

  // Session 210: one atomic RPC (bill + plan update + real session generation) --
  // replaces the previous 2-step client sequence, which could leave an orphaned bill
  // if the plan update failed after the bill insert succeeded. Same "one RPC for a
  // money-touching, cross-table action" pattern create_ipd_admission() already uses.
  const reference = row.querySelector('.pk-advance-ref')?.value || null;
  const { data: act, error } = await supabase.rpc('activate_pk_care_plan', {
    p_plan_id: planId, p_advance_amount: amount, p_payment_mode: mode, p_reference: reference,
  });
  if (error) { btnEl.disabled = false; _alert('error', safeErrorMessage(error, 'Could not activate this care plan.')); return; }
  row.querySelector('.pk-confirm')?.remove();   // F21: the card is done -- the list may be rebuilt again
  if (document.activeElement && row.contains(document.activeElement)) document.activeElement.blur();

  // Session 392 T1b: the server writes the audit row (pk_care_plan_activated, with the account and the receipt) -- no browser copy
  // Session 388s1: what the scheduler did (scheduled / not scheduled yet -- the PK in-charge is alerted for those)
  const { data: st } = await supabase.rpc('pk_plan_schedule_status', { p_plan_id: planId });
  const ss = st?.sessions || [];
  const notYet = ss.filter(x => x.state === 'unassigned').length;
  _alert('success', `Deposit collected${act?.receipt?.receipt_no ? ' (receipt ' + act.receipt.receipt_no + ')' : ''} — Panchakarma Care Plan is active: ${ss.length - notYet} session(s) scheduled`
    + (notYet ? `, ${notYet} not scheduled yet (the PK in-charge has been told).` : '.'));
  // Session 392 T1b: the deposit receipt is printed from a click (a window.open after an await is blocked as a pop-up)
  if (act?.receipt?.id) {
    const pb = document.createElement('button'); pb.type = 'button'; pb.className = 'q-edit-btn'; pb.style.cssText = 'width:auto;min-height:44px;padding:0 12px';
    pb.textContent = '🖨 Print the deposit receipt';
    pb.addEventListener('click', () => window.open(`printReceipt.html?payment=${encodeURIComponent(act.receipt.id)}`, '_blank'));
    // F21: outside the list (the list is rebuilt after the activation); a reprint later = 🩹 Procedures → the account → 🧾 Receipts
    const list = document.getElementById('pk-plans-list');
    document.getElementById('pk-receipt-slot')?.remove();
    const slot = document.createElement('div'); slot.id = 'pk-receipt-slot'; slot.style.cssText = 'margin:6px 0';
    slot.append(pb, Object.assign(document.createElement('span'), { textContent: ` Receipt ${act.receipt.receipt_no || ''} — a reprint later: 🩹 Procedures → the account → 🧾 Receipts.`, style: 'font-size:12px;color:var(--text-mid)' }));
    list?.parentElement?.insertBefore(slot, list);
  }
  setTimeout(loadPkCarePlanRequests, 8000);
};

function _initPkPlanRequests() {
  loadPkCarePlanRequests();
  _pkPlansSubscription = supabase
    .channel(`pkplans-${profile.id}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'pk_care_plans' }, () => loadPkCarePlanRequests())
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'pk_care_plans' }, () => loadPkCarePlanRequests())
    .subscribe();
}
setInterval(() => { if (_pkPlansSubscription) loadPkCarePlanRequests(); }, 30_000);

// ── Registration Queue (queue redesign piece 2, 17 Aug 2026) ──────
// Only meaningful for a registration_clerk/billing_clerk currently on
// 'registration' duty (staff_duty_sessions, Session 111/113) -- the
// abdm-webhook fair-assigns each Scan & Share patient to whichever such
// clerk currently has the fewest people still waiting to be pulled up.
// This is a SEPARATE ticket number from the OPD/Screening consultation
// token created later at Register & Create Visit -- intentionally two
// different queues (registration wait vs. consultation wait), matching
// the real hospital model Dr. Venkatesh described.
let _regQueueSubscription = null;
// Session 173: lightweight Registration-duty toggle for a plain receptionist (no
// registration_clerk/billing_clerk designation) -- mirrors screening.js's
// _screeningDutySessionId/toggleScreeningDuty() exactly. Only relevant/shown for a
// viewer who ISN'T _dutyGated (see toggleRegistrationDuty() below for why).
let _regDutySessionId = sessionStorage.getItem('ax_reg_duty_session_id');

// Session 173 follow-up: real design gap Dr. Venkatesh caught live testing.
// claimed_at/claimed_by used to be written the moment a row was tapped, AND was the
// same flag used to hide it from the queue -- conflating "someone's looking at this"
// with "this is actually done". An interrupted registration (browser closed, got
// pulled away mid-form) permanently lost the patient from the queue with no way back
// except a fresh scan + a brand new token. Fixed: tapping a row is now a pure read
// (openRegQueueEntry, below) -- nothing written, nothing to lose. A row leaves the
// queue only once a real visit is created from it (registered_visit_id, set in
// _createVisit() on success) or a receptionist explicitly cancels it with a reason
// (cancelRegQueueEntry) for the "called but never showed up" case. claimed_at/
// claimed_by columns are kept (harmless, no longer written) rather than dropped --
// removing a column outright is a bigger, less reversible schema change than this
// session's actual ask needed.
let _regQueueRowsById = new Map();  // sessionId -> row, refreshed each loadRegQueue()
let _activeScanSessionId = null;    // which scan session (if any) the open form came from

async function loadRegQueue() {
  if (!abdmOn()) { document.getElementById('reg-queue-list').replaceChildren(soonBox()); return; }   // Session 379a
  const [{ data, error }, duty] = await Promise.all([
    supabase.from('abdm_scan_sessions')
      .select('id, token_number, patient_profile, created_at, assigned_profile_id, opd_id')
      .eq('tenant_id', tenantId)
      .eq('status', 'received')
      .is('registered_visit_id', null)
      .is('cancelled_at', null)
      .order('token_number', { ascending: true }),
    supabase.from('staff_duty_sessions').select('profile_id').eq('tenant_id', tenantId).is('ended_at', null).contains('active_duty', ['registration']),
  ]);
  if (error) { console.warn('[reception] loadRegQueue:', error.message); return; }
  // Session 371B (D1a 6): mine + unassigned + assigned to someone who is NO LONGER on registration duty (those used to be hidden from
  // everyone else). If the duty list cannot be read, nothing extra is shown (the old rule).
  const onDuty = duty.error ? null : new Set((duty.data || []).map(d => d.profile_id));
  const rows = (data || []).filter(r => !r.assigned_profile_id || r.assigned_profile_id === profile.id || (onDuty && !onDuty.has(r.assigned_profile_id)));
  rows.forEach(r => { r._offDuty = !!(r.assigned_profile_id && r.assigned_profile_id !== profile.id); });
  _regQueueRowsById = new Map(rows.map(r => [r.id, r]));
  document.getElementById('regqueue-count').textContent = rows.length ? `(${rows.length})` : '';
  const list = document.getElementById('reg-queue-rows');
  if (!rows.length) {
    list.innerHTML = `<div class="q-empty"><div class="q-empty-icon">📋</div><div class="q-empty-text">No patients waiting to be registered right now.</div></div>`;
    return;
  }

  // Session 181: converted from stacked cards to a column-header styled list
  // (Dr. Venkatesh's explicit request) — Token / Waiting Since / Name / ABHA
  // Address & Number / Phone / Department / Action. Department-only, deliberately
  // no "Doctor" column here despite the header row's original ask including it —
  // a doctor genuinely isn't assigned yet at this pre-registration stage (chosen
  // during the registration form itself, after this row is opened).
  list.innerHTML = rows.map(r => {
    const prof = r.patient_profile || {};
    const name = [prof.firstName, prof.middleName, prof.lastName].filter(Boolean).join(' ') || prof.name || '—';
    const mobile = prof.mobile ?? prof.mobileNumber ?? prof.phoneNumber ?? '';
    const abhaAddr = prof.abhaAddress ?? prof.healthId ?? prof.phrAddress?.[0] ?? '';
    const abhaNum  = prof.healthIdNumber ?? prof.ABHANumber ?? prof.abhaNumber ?? '';
    const waitedFor = _waitTime(r.created_at);
    const unclaimedNote = r.assigned_profile_id == null ? ' (unassigned)' : r._offDuty ? ' (was assigned to someone now off duty)' : '';
    // Session 181 correction 5: which department's QR was scanned — blank for the
    // plain reception-desk QR.
    const deptName = r.opd_id ? (_opdMap[r.opd_id] || '—') : '—';
    const abhaCell = [abhaAddr, abhaNum ? _fmtAbha(abhaNum) : ''].filter(Boolean).join(' · ') || '—';
    // Whole row is clickable (not just a small button) — matches the actual described
    // gesture ("taps on the token with name in the queue") and 44px touch-target
    // guidance. Cancel is its own button, deliberately NOT inside the row's own click
    // target area in spirit — but since domEvents.js resolves a click to the NEAREST
    // [data-onclick] ancestor-or-self, tapping Cancel fires only cancelRegQueueEntry,
    // never both.
    return `<div class="regq-row" data-onclick="openRegQueueEntry" data-onclick-a0="${r.id}">
      <div class="regq-token">${r.token_number ?? '—'}</div>
      <div class="regq-cell">${waitedFor}${unclaimedNote}</div>
      <div>
        <div class="regq-cell-name">${_esc(name)}</div>
        <div class="regq-cell-sub">Scan &amp; Share</div>
      </div>
      <div class="regq-cell">${_esc(abhaCell)}</div>
      <div class="regq-cell">${_esc(mobile || '—')}</div>
      <div class="regq-cell-dept">${_esc(deptName)}</div>
      <div class="regq-actions">
        <button class="q-edit-btn" data-onclick="openRegQueueEntry" data-onclick-a0="${r.id}"
                style="width:auto;padding:0 10px;font-size:11px;background:var(--green-mid);color:#fff">Register →</button>
        <button class="q-edit-btn" data-onclick="cancelRegQueueEntry" data-onclick-a0="${r.id}"
                title="Patient didn't turn up when called"
                style="width:auto;padding:0 8px;font-size:11px;background:#a01a1a;color:#fff">✕ Cancel</button>
      </div>
    </div>`;
  }).join('');
}

// Pure read — populates the form from an already-loaded row, writes nothing. Safe to
// tap repeatedly, safe to interrupt; the row stays in everyone's queue until this
// specific registration is actually completed (or explicitly cancelled).
window.openRegQueueEntry = function(sessionId) {
  const row = _regQueueRowsById.get(sessionId);
  if (!row) {
    _alert('error', 'This entry is no longer in the queue — it may have just been registered or cancelled elsewhere. Refreshing.');
    loadRegQueue();
    return;
  }
  _activeScanSessionId = sessionId;
  // Session 181 correction 5: this scan was for a specific department's QR — lock
  // the OPD field to it (see _applyOpdRule()'s new top-priority branch) instead of
  // the usual "new patient -> Screening OPD" default.
  _scanDeptOpdId   = row.opd_id || null;
  _scanDeptOpdName = row.opd_id ? (_opdMap[row.opd_id] || null) : null;
  _onScanReceived(row.patient_profile);
  _applyOpdRule();
  _alert('info', `Registration Token #${row.token_number ?? '—'} pulled up${_scanDeptOpdName ? ' for ' + _scanDeptOpdName : ''} — complete the form below.`);
  _showRegistration('form');
};

// The "patient never turned up when called" case — explicit, reasoned removal from the
// queue, distinct from just abandoning a half-filled form (which now does nothing to
// the queue at all, by design).
window.cancelRegQueueEntry = async function(sessionId) {
  const reason = prompt('Reason for cancelling this registration token? (e.g. "Called 3x, patient no-show")');
  if (reason == null) return;                 // Cancel button on the prompt itself
  if (!reason.trim()) { _alert('error', 'A reason is required to cancel a registration token.'); return; }

  const { error } = await supabase
    .from('abdm_scan_sessions')
    .update({ cancelled_at: new Date().toISOString(), cancelled_by: profile.id, cancel_reason: reason.trim() })
    .eq('id', sessionId);
  if (error) { _alert('error', safeErrorMessage(error, 'Could not cancel this token.')); return; }

  if (_activeScanSessionId === sessionId) { _activeScanSessionId = null; _scanDeptOpdId = _scanDeptOpdName = null; }
  _alert('info', 'Registration token cancelled.');
  loadRegQueue();
};

// Session 173 (waiting-room redesign, per Dr. Venkatesh's real workflow, 18 Aug 2026):
// previously only wired up for a clerk actually on Registration duty right now (per the
// old "everyone else never sees this tab" duty-gate philosophy). Real intended usage
// needs this visible to ANY receptionist at ALL times -- ~100 patients scan a shared
// waiting-room QR well before anyone's necessarily toggled on duty, and an unassigned
// scan (nobody was on duty when it arrived) must still be visible to someone rather than
// silently lost. Being on Registration duty now only affects which NEW scans get
// fair-assigned specifically to you (see abdm-webhook's patient/share handler) -- it no
// longer gates whether the shared queue itself is visible.
function _initRegistrationQueue() {
  if (profile.role !== 'receptionist') return;

  document.getElementById('tab-regqueue').style.display = '';
  loadRegQueue();
  if (!abdmOn()) return;   // Session 379a: the tab says coming soon, nothing is listened to
  // No filter — the tenant-scoped SELECT RLS on abdm_scan_sessions already restricts
  // which rows this connection's postgres_changes events can ever contain (verified),
  // and loadRegQueue()'s own query decides what's actually rendered. Listens for both a
  // fresh scan (INSERT) and someone else claiming/releasing an entry elsewhere (UPDATE),
  // so every receptionist's queue view stays in sync live with everyone else's.
  _regQueueSubscription = supabase
    .channel(`regqueue-${profile.id}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'abdm_scan_sessions' }, () => loadRegQueue())
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'abdm_scan_sessions' }, () => loadRegQueue())
    .subscribe();

  // Real gap found live 18 Aug 2026 (Session 173): the ONLY existing way to join
  // 'registration' duty was duty-select.html's mandatory redirect, gated to
  // designation IN (registration_clerk, billing_clerk) -- Sch XX/15's NCISM Reception
  // & MRD combined designation. A plain hospital tenant's receptionists (like WASA's,
  // confirmed live — every one had designation=null) never get that designation, so
  // they had NO path at all to ever appear in staff_duty_sessions, meaning every scan
  // stayed permanently unassigned/tokenless and fair-assignment could never be tested
  // or used. This lightweight toggle (mirrors screening.js's toggleScreeningDuty())
  // gives any plain receptionist a direct way in — hidden for a _dutyGated clerk, who
  // manages duty via duty-select.html instead, so the two mechanisms never fight over
  // the same person's staff_duty_sessions rows.
  if (!_dutyGated) {
    document.getElementById('reg-duty-row').style.display = 'flex';
    _updateRegDutyUI();
  }
}

function _updateRegDutyUI() {
  const btn    = document.getElementById('btn-reg-duty-toggle');
  const status = document.getElementById('reg-duty-status');
  if (!btn || !status) return;
  if (_regDutySessionId) {
    btn.textContent = '🔴 End Registration Duty';
    status.textContent = 'On registration duty — new scans fair-assigned to you';
  } else {
    btn.textContent = '🟢 Go On Registration Duty';
    status.textContent = 'Off registration duty — showing every unclaimed scan';
  }
  document.getElementById('rx-duty-dot')?.classList.toggle('on', !!_regDutySessionId);
}

window.toggleRegistrationDuty = async function() {
  if (_regDutySessionId) {
    await supabase.from('staff_duty_sessions')
      .update({ ended_at: new Date().toISOString() })
      .eq('id', _regDutySessionId);
    _regDutySessionId = null;
    sessionStorage.removeItem('ax_reg_duty_session_id');
  } else {
    const { data, error } = await supabase.from('staff_duty_sessions')
      .insert({ tenant_id: tenantId, profile_id: profile.id, active_duty: ['registration'] })
      .select('id').single();
    if (error) { _alert('error', safeErrorMessage(error, 'Could not start your Registration duty session.')); return; }
    _regDutySessionId = data.id;
    sessionStorage.setItem('ax_reg_duty_session_id', data.id);
  }
  _updateRegDutyUI();
  loadRegQueue();
};

// ── Book Appointment ───────────────────────────────
async function bookAppointment() {
  _hideAlert();
  const apptDate = document.getElementById('appt-date').value;
  const apptTime = document.getElementById('appt-time').value;
  const name     = document.getElementById('name').value.trim();
  const isNewPatient = !_patient;
  const noMobile = isNewPatient && document.getElementById('rx-no-mobile').checked;
  const phone    = noMobile ? '' : (isNewPatient ? normaliseMobile(document.getElementById('rx-mobile').value) : (_patient.phone || ''));
  const complaint= document.getElementById('complaint').value.trim();
  const opdId    = document.getElementById('opd').value    || null;
  const doctorId = document.getElementById('doctor').value || null;
  const addr     = _addressValues();
  const gender   = genderCode(document.getElementById('f-gender').value);
  const dob      = document.getElementById('f-dob').value || null;

  const formErrs = validateRegistration({ isNew: isNewPatient, name, mobile: document.getElementById('rx-mobile').value, noMobile,
    noMobileReason: document.getElementById('rx-no-mobile-reason').value, age: document.getElementById('f-age').value, dob, gender,
    town: addr.town, district: addr.district, pin: isNewPatient ? addr.pin : '', apptMode: true, apptDate, apptTime });
  if (showFieldErrors(formErrs, { barEl: document.getElementById('rx-bar-msg') })) {
    return _alert('error', `${formErrs.length} field${formErrs.length > 1 ? 's need' : ' needs'} fixing — nothing was saved.`);
  }
  if (!opdId)    return _alert('error', 'Please select an OPD / Department for the appointment.');

  const btn = document.getElementById('btn-submit');
  _loading(btn, true);
  try {
    // Find or create patient
    let patient = _patient;
    if (!patient) {
      if (phone && !_newFamilyMember) {
        const { data: found } = await supabase.from('patients')
          .select('id, uhid, name, abha_number, abha_address, age, gender, date_of_birth, blood_group, phone, prakriti_data, prakriti_assessed_at, created_at, is_unidentified')
          .like('phone', `%${phone}`).eq('tenant_id', tenantId).limit(8);
        if (found?.length) {
          _showPicker(found, phone, { showPhone: true, header: `${found.length} patient${found.length > 1 ? 's' : ''} already use${found.length > 1 ? '' : 's'} ${phone} — pick one` });
          return _alert('error', 'This mobile is already used here — pick the right person above, or "+ New family member with same number". Nothing was saved.');
        }
      }
      const ageVal = document.getElementById('f-age').value;
      patient = await createPatient(name, phone, tenantId, null,
        { age: ageVal === '' ? null : parseInt(ageVal, 10), gender, date_of_birth: dob, blood_group: document.getElementById('f-blood').value || null },
        null, { ...addressParts(addr), no_mobile: noMobile, no_mobile_reason: noMobile ? document.getElementById('rx-no-mobile-reason').value : null });
    }

    const { data: appt, error } = await supabase
      .from('appointments')
      .insert({
        tenant_id: tenantId,
        patient_id: patient.id,
        doctor_id: doctorId,
        opd_id: opdId,
        appointment_date: apptDate,
        appointment_time: apptTime,
        status: 'scheduled',
        chief_complaint: complaint || null,
        created_by: profile.id
      })
      .select('id')
      .single();

    if (error) throw error;

    const opdSel  = document.getElementById('opd');
    const opdName = opdSel.options[opdSel.selectedIndex]?.text || '';

    const apptDoctor = doctorId ? (_doctorMap[doctorId] || '—') : 'No doctor preference';
    _printReceipt = () => _receiptDoc('Appointment Slip', [
      { section: 'Patient' },
      { l: 'Name', v: patient.name },
      { l: 'UHID', v: uhidOf(patient) },
      { section: 'Appointment' },
      { l: 'OPD', v: opdName },
      { l: 'Doctor', v: apptDoctor },
      { l: 'Date', v: new Date(apptDate + 'T00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) }, // ist-ok: local calendar date, same day everywhere
      { l: 'Time', v: _fmt12(apptTime) },
    ], 'Please arrive 15 minutes before your appointment time.');
    document.getElementById('receipt-card').classList.add('show');
    document.getElementById('receipt-title').textContent = '✓ Appointment Booked';
    document.getElementById('receipt-rows').innerHTML = `
      <div style="font-size:13px;color:var(--text-mid);line-height:1.8">
        <strong>${_esc(patient.name)}</strong><br>
        🏥 ${_esc(opdName)}<br>
        📅 ${new Date(apptDate).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'})}
        &nbsp;·&nbsp; 🕐 ${_fmt12(apptTime)}<br>
        ${doctorId ? `👨‍⚕️ ${_esc(_doctorMap[doctorId] || '')}` : '⚕ No doctor preference'}
      </div>`;
    document.getElementById('receipt-tele-block').style.display = 'none';
    _resetForm();
  } catch(err) {
    _alert('error', safeErrorMessage(err, 'Could not book appointment. Please try again.'));
  } finally {
    _loading(btn, false);
  }
}

function _fmt12(t) {
  if (!t) return '';
  const [h,m] = t.split(':').map(Number);
  return `${h%12||12}:${String(m).padStart(2,'0')} ${h<12?'AM':'PM'}`;
}

// ── Today's Appointments ───────────────────────────
// Owner (31 Oct 2026, rehearsal): a date bar (‹ previous · the date + calendar · next ›, "Today") and an "Upcoming 7 days" view;
// "Check In" only on today's list. The badge counts TODAY's still-expected appointments whatever is being looked at.
let _apptDay = null, _apptWeek = false;
const _addDay = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const _apptDayLabel = iso => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short' });
function _apptBar(today) {
  const bar = document.createElement('div');
  bar.className = 'appt-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Which appointments');
  const mk = (txt, label, fn, pressed) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'appt-bar-btn'; b.textContent = txt;
    if (label) b.setAttribute('aria-label', label); if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed)); b.addEventListener('click', fn); return b; };
  const date = document.createElement('input');
  date.type = 'date'; date.id = 'appt-day'; date.value = _apptDay; date.setAttribute('aria-label', 'Appointments on this date');
  date.addEventListener('change', () => { if (date.value) { _apptDay = date.value; _apptWeek = false; loadTodaysAppointments(); } });
  bar.append(
    mk('‹', 'Previous day', () => { _apptDay = _addDay(_apptDay, -1); _apptWeek = false; loadTodaysAppointments(); }),
    date,
    mk('›', 'Next day', () => { _apptDay = _addDay(_apptDay, 1); _apptWeek = false; loadTodaysAppointments(); }),
    mk('Today', null, () => { _apptDay = today; _apptWeek = false; loadTodaysAppointments(); }, !_apptWeek && _apptDay === today),
    mk('Upcoming 7 days', null, () => { _apptDay = today; _apptWeek = true; loadTodaysAppointments(); }, _apptWeek));
  return bar;
}

async function loadTodaysAppointments() {
  const today = todayLocalStr();
  if (!_apptDay) _apptDay = today;
  const from = _apptWeek ? today : _apptDay;
  const to = _apptWeek ? _addDay(today, 6) : _apptDay;
  const [{ data, error }, todayQ] = await Promise.all([
    supabase.from('appointments')
      .select('id, appointment_date, appointment_time, status, chief_complaint, patients(name), profiles!doctor_id(full_name), opds(name)')
      .eq('tenant_id', tenantId).gte('appointment_date', from).lte('appointment_date', to)
      .order('appointment_date', { ascending: true }).order('appointment_time', { ascending: true }),
    supabase.from('appointments').select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId).eq('appointment_date', today).in('status', ['scheduled', 'confirmed']),
  ]);

  const list = document.getElementById('appt-list');
  const badge = document.getElementById('appt-count');
  badge.textContent = todayQ.count ? `(${todayQ.count})` : '';
  const body = document.createElement('div');
  body.id = 'appt-items';
  list.replaceChildren(_apptBar(today), body);

  const what = _apptWeek ? 'in the next 7 days' : _apptDay === today ? 'for today' : `on ${_apptDayLabel(_apptDay)}`;
  // built from DOM nodes + textContent (no HTML strings)
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const empty = text => { const w = mk('div', 'q-empty'); w.append(mk('div', 'q-empty-icon', '📅'), mk('div', 'q-empty-text', text)); return w; };
  if (error) { body.replaceChildren(empty(safeErrorMessage(error, 'The appointments could not be loaded.'))); return; }
  if (!data || !data.length) { body.replaceChildren(empty(`No appointments ${what}`)); return; }

  const STATUS = { scheduled: 'Scheduled', confirmed: 'Confirmed', arrived: 'Arrived', completed: 'Done', cancelled: 'Cancelled', no_show: 'No Show' };
  let lastDay = null;
  const out = [];
  for (const a of data) {
    if (_apptWeek && a.appointment_date !== lastDay) out.push(mk('div', 'appt-day-h', _apptDayLabel(a.appointment_date) + (a.appointment_date === today ? ' · today' : '')));
    lastDay = a.appointment_date;
    const item = mk('div', 'appt-item');
    const mid = mk('div'); mid.style.cssText = 'flex:1;min-width:0';
    const meta = [a.profiles?.full_name ? `👨‍⚕️ ${a.profiles.full_name}` : '', a.opds?.name || '', a.chief_complaint || ''].filter(Boolean).join(' · ');
    mid.append(mk('div', 'appt-pt-name', a.patients?.name || '—'), mk('div', 'appt-pt-meta', meta));
    const st = String(a.status || '');
    item.append(mk('div', 'appt-time-badge', _fmt12(a.appointment_time)), mid, mk('span', `appt-s-badge appt-s-${st.replace(/[^a-z_]/g, '')}`, STATUS[st] || st));
    if (['scheduled', 'confirmed'].includes(st) && a.appointment_date === today) {   // Check In only on the day itself
      const b = mk('button', 'btn-checkin', 'Check In');
      b.type = 'button'; b.dataset.onclick = 'checkIn'; b.dataset.onclickA0 = a.id;
      item.append(b);
    }
    out.push(item);
  }
  body.replaceChildren(...out);
}

async function checkIn(apptId) {
  const { data: appt } = await supabase
    .from('appointments')
    .select('patient_id, doctor_id, opd_id, chief_complaint')
    .eq('id', apptId).single();
  if (!appt) return;

  // Mark appointment arrived -- a refused / zero-row write is said, never a silent success (353A rule)
  const { data: upd, error: updErr } = await supabase.from('appointments').update({ status: 'arrived' }).eq('id', apptId).select('id');
  if (updErr || !upd?.length) { _alert('error', safeErrorMessage(updErr, 'The appointment could not be marked as arrived.')); return; }

  // Pre-fill the walk-in form and switch to walk-in mode
  _setMode('walkin');

  const { data: patient } = await supabase
    .from('patients')
    .select('id, uhid, name, abha_number, abha_address, age, gender, date_of_birth, blood_group, phone, prakriti_data, prakriti_assessed_at, created_at, is_unidentified')   // 359: + is_unidentified (§305)
    .eq('id', appt.patient_id).single();

  if (patient) {
    _findEl.value = patient.phone || uhidOf(patient);
    await _selectPatient(patient);
  }
  if (appt.chief_complaint) document.getElementById('complaint').value = appt.chief_complaint;
  // Owner (31 Oct 2026, rehearsal): the routing rule decides, not the booking -- a new patient / new complaint stays at the Screening
  // OPD with no doctor, a follow-up keeps its previous OPD + doctor (both set by _selectPatient). Only where reception CHOOSES (the
  // OPD field is open: Screening OFF) the booked OPD and doctor are filled in -- the doctor only when on today's duty list.
  const opdEl = document.getElementById('opd'), docEl = document.getElementById('doctor');
  if (appt.opd_id && !opdEl.disabled && [...opdEl.options].some(o => o.value === appt.opd_id)) {
    opdEl.value = appt.opd_id;
    await Promise.all([loadDoctors(appt.opd_id), loadFees(appt.opd_id)]);
    if (appt.doctor_id && !docEl.disabled && [...docEl.options].some(o => o.value === appt.doctor_id)) docEl.value = appt.doctor_id;
  }

  // Switch view back to queue tab and bring the registration form into view
  document.getElementById('tab-queue').click();
  _showRegistration('form');
  _alert('info', `✓ Patient pre-filled from appointment. Complete registration to add to queue.`);
  loadTodaysAppointments();
}
window.checkIn = checkIn;

// ── Boot ──────────────────────────────────────────
_initDetailsForm();
await _initLayout();
if (!abdmOn()) closeAbdmPanel(document.getElementById('rx-tab-abha'));   // Session 379a: the ABHA section, Scan & Share and the Aadhaar box are all inside this tab
_mountStrip();
setInterval(_mountStrip, 5 * 60_000);
await loadOPDs();
// rehearsal (31 Oct 2026): the empty doctor list only where reception chooses -- with Screening the routing rule (re)draws the field,
// so a new patient's Doctor box reads "— assigned at Screening —" from the start
if (_screeningOn) _applyOpdRule(); else await loadDoctors('');
await loadQueue();
await loadTodaysAppointments();
await loadPendingLabBills();
await _checkStaleVisits();
_initRegistrationQueue();
_initAdmissionRequests();
_initPkPlanRequests();
renderPromoBanner('promo-banner', { supabase, tenantId });
_d3RenderMenu();   // D3: once more after start-up -- tabs shown late (ABHA Req. Queue for a receptionist, Visits & Bills) join the menu
setInterval(loadQueue, 30_000);
setInterval(loadTodaysAppointments, 30_000);
setInterval(loadPendingLabBills, 30_000);
setInterval(_checkStaleVisits, 5 * 60_000);
setInterval(() => { if (_regQueueSubscription) loadRegQueue(); }, 30_000);

// Live update the moment a doctor submits/waives a lab order, instead of waiting
// for the 30s poll -- matches the "instantly reflect at reception" requirement.
supabase.channel('lab-orders-reception')
  .on('postgres_changes', { event: '*', schema: 'public', table: 'lab_orders', filter: `tenant_id=eq.${tenantId}` }, () => loadPendingLabBills())
  .subscribe();

// ── NABH Allergy System (Reception) ──────────────────────────
// Session 399b-P (T1, SAFETY, reproduced 5 Dec 2026): the panel belongs to the patient on the form. It is hidden and its patient forgotten
// whenever the form has no patient (_clearTag: ✕, a new search, after Register; a new family member), only the newest patient's answer
// draws (the A→B race), and Add / Save act only while the panel's patient IS the patient on the form. (State declared at the top.)
function _clearReceptionAllergies() {
  _allergyLoadSeq++;
  _receptionPatientId = null;
  _receptionAllergies = [];
  const panel = document.getElementById('allergy-panel');
  if (panel) panel.style.display = 'none';
  document.getElementById('reception-allergy-display')?.replaceChildren();
  const modal = document.getElementById('rx-allergy-modal');
  if (modal) modal.style.display = 'none';
  const nw = document.getElementById('rx-new-allergen');
  if (nw) nw.value = '';
}
// true only while the allergy panel's patient is the patient chosen on the form
function _allergyPatientIsCurrent() {
  return !!_receptionPatientId && _patient?.id === _receptionPatientId;
}

async function _loadReceptionAllergies(patientId) {
  const seq = ++_allergyLoadSeq;
  _receptionPatientId = patientId;
  _receptionAllergies = [];
  const panel   = document.getElementById('allergy-panel');
  const display = document.getElementById('reception-allergy-display');
  panel.style.display = '';
  display.textContent = 'Loading allergies…';
  const { data, error } = await supabase.from('patient_allergies')
    .select('id,allergen,allergen_type,severity,status,verification')
    .eq('patient_id', patientId).eq('tenant_id', tenantId).eq('status','active')
    .order('created_at', { ascending: false });
  if (seq !== _allergyLoadSeq || _receptionPatientId !== patientId) return;   // another patient was chosen meanwhile
  if (error) {   // never "No allergies on record" when the list could not be read
    display.replaceChildren();
    const s = document.createElement('span');
    s.style.color = 'var(--red, #c0392b)';
    s.textContent = 'Could not load this patient\'s allergies — ask the patient and check the record before any treatment.';
    display.appendChild(s);
    return;
  }
  _receptionAllergies = data || [];
  if (!_receptionAllergies.length) {
    display.innerHTML = '<span style="color:var(--text-muted)">No allergies on record — add if known</span>';
    return;
  }
  const sevColor = { mild:'#f39c12', moderate:'#e67e22', severe:'#e74c3c', anaphylaxis:'#c0392b' };
  display.innerHTML = _receptionAllergies.map(a =>
    `<span style="display:inline-flex;align-items:center;gap:3px;background:${sevColor[a.severity]||'#e74c3c'}18;border:1px solid ${sevColor[a.severity]||'#e74c3c'};border-radius:12px;padding:2px 8px;margin:2px;font-size:11px">
      <strong>${_esc(a.allergen)}</strong>${a.severity ? ` <span style="color:${sevColor[a.severity]||'#e74c3c'}"> [${_esc(a.severity)}]</span>` : ''}${allergyVerifyNote(a) ? ` <em style="color:var(--text-mid)">· ${_esc(allergyVerifyNote(a))}</em>` : ''}
    </span>`
  ).join('');
}

window.openReceptionAllergyModal = function() {
  if (!_allergyPatientIsCurrent()) return;   // Session 399b-P (T1)
  document.getElementById('rx-allergy-modal').style.display = 'flex';
  // Session 385a (§497, owner Q4) / 406 (§841): a doctor, PG scholar, intern, nurse or receptionist records an allergy (the server decides; this
  // hides the form); a receptionist's is saved "reported by patient -- to be verified" by a nurse / doctor
  const canAdd = canRecordClinical(getCurrentProfile(), 'allergy');
  document.getElementById('rx-allergy-add').style.display = canAdd ? '' : 'none';
  document.getElementById('rx-allergy-readonly').style.display = canAdd ? 'none' : '';
  renderReceptionAllergyList();
};
window.closeReceptionAllergyModal = function() {
  document.getElementById('rx-allergy-modal').style.display = 'none';
};
function renderReceptionAllergyList() {
  const el = document.getElementById('rx-allergy-list');
  if (!_receptionAllergies.length) { el.innerHTML = '<div style="color:var(--text-muted);font-size:13px;padding:8px 0">None recorded</div>'; return; }
  const sevColor = { mild:'#f39c12', moderate:'#e67e22', severe:'#e74c3c', anaphylaxis:'#c0392b' };
  el.innerHTML = _receptionAllergies.map(a =>
    `<div style="display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid #f0f4f2">
      <span style="flex:1;font-size:13px"><strong>${_esc(a.allergen)}</strong> <span style="color:var(--text-muted)">(${_esc(a.allergen_type)})</span>${allergyVerifyNote(a) ? `<div style="font-size:11px;color:var(--text-mid)">${_esc(allergyVerifyNote(a))}</div>` : ''}</span>
      ${a.severity ? `<span style="font-size:11px;font-weight:600;color:${sevColor[a.severity]||'#e74c3c'}">${_esc(a.severity)}</span>` : ''}
    </div>`
  ).join('');
}
window.saveReceptionAllergy = async function() {
  const allergen = document.getElementById('rx-new-allergen').value.trim();
  if (!allergen) return;
  // Session 399b-P (T1): only to the patient on the form -- the id is taken once, before any await
  if (!_allergyPatientIsCurrent()) {
    _alert('error', 'Choose the patient first — the allergy was not saved.');
    window.closeReceptionAllergyModal();
    return;
  }
  const pid = _receptionPatientId;
  const { error: alErr } = await supabase.from('patient_allergies').insert({
    tenant_id: tenantId, patient_id: pid,
    allergen, allergen_type: document.getElementById('rx-new-type').value,
    severity: document.getElementById('rx-new-severity').value || null,
  });
  // Session 385a: never a silent failure (no false "saved"). Session 406 (§841, owner Q13): the server sets patients.has_allergies itself
  if (alErr) { _alert('error', safeErrorMessage(alErr, 'Could not save the allergy.')); return; }
  if (!canRecordClinical(getCurrentProfile(), 'allergy_verify')) _alert('success', 'Allergy saved as "reported by patient — to be verified" by a nurse or doctor.');
  document.getElementById('rx-new-allergen').value = '';
  if (_receptionPatientId !== pid) return;   // the form moved on meanwhile: do not redraw another patient's panel
  await _loadReceptionAllergies(pid);
  renderReceptionAllergyList();
};
