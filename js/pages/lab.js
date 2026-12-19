import { orIlike } from '../utils/validators.js';   // A2d 408 (§873): typed search text never changes a PostgREST filter
import { createClient } from '../../vendor/supabase@2.110.0/supabase-js.min.js';  // Session 386f (§614): served from our own site
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config/constants.js';
import { requireAuth, getCurrentProfile, getCurrentTenant } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { localDateStr, todayLocalStr, monthEndStr, istMonthStr, istDateTimeLocalStr, istHourMinute, fmtISTTime, todayISTStr, shiftDateStr } from '../utils/dateUtils.js';
import { stageIpdLabCharges } from '../modules/billing/labBilling.js';
import { loadFeeSelect, feeIdOf } from '../modules/billing/feeSelect.js';   // Session 386b-2a
import { canWriteRegister, hideRegisterWrites, showViewOnlyNote } from '../utils/registerAccess.js';
import { initCorrections, defineCorrection, corrRowClass, corrCell } from '../modules/registers/corrections.js';
import { uhidOf } from '../utils/uhid.js';
import { notify } from '../components/notify.js';
import { printDocument, docHeader } from '../utils/printDocument.js';
import { AWAITING_SIGNOFF, PROVISIONAL_REPORT, anyAwaitingSignOff, isAwaitingSignOff, hiddenValueText } from '../modules/lab/signOff.js';
import { loadLabCatalogue, findTest, SECTION_LABELS } from '../modules/lab/catalogue.js';
import { flagFor, itemFlag, itemRangeText, FLAG_TEXT, NOTE_TEXT } from '../modules/lab/ranges.js';
import { initCatalogueTab } from '../modules/lab/catalogueTab.js';
import { valueCheck, limitsText, needsCollection, partsCheck } from '../modules/lab/labIntegrity.js';   // Session 404 (A2b)
import { abdmOn } from '../modules/abdm/comingSoon.js';   // Session 379a
import { staffName } from '../utils/prescriberName.js';
import { DESIG_MAP } from '../config/designations.js';

// Session 113 -- receptionist added so front-desk staff can check whether a patient's
// report is ready when they call in (Dr. Venkatesh's ask). Deliberately read-only and
// Pathology-only -- see _isReceptionist gating below, and _applyReceptionistOrderView()
// for what's withheld (actual result values/critical flags, all edit/release actions,
// Imaging/AERB/PCPNDT which are unrelated to front-desk work).
requireAuth(['lab_tech','super_admin','dept_admin','doctor','nurse','receptionist']);
initNavbar();
wireDelegatedEvents();

const supabase  = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const profile   = getCurrentProfile();
const tenant    = getCurrentTenant();
const tenantId  = tenant?.id;
// Session 306 — only these roles may write this register (must match sql/session306_statutory_registers_lockdown.sql)
if (!canWriteRegister(profile, ['lab_tech','dept_admin','super_admin'])) {
  hideRegisterWrites(['openAerbEntry','saveAerbEntry']);
}
const _AERB_FIELDS = [
  { k:'xray_date', label:'X-ray date', type:'date' }, { k:'patient_name', label:'Patient name' },
  { k:'age', label:'Age' }, { k:'sex', label:'Sex', type:'select', options:[['M','Male'],['F','Female'],['O','Other']] },
  { k:'uhid', label:'UHID / ABHA' }, { k:'study', label:'Study / region' }, { k:'xray_view', label:'View' },
  { k:'ordered_by', label:'Ordered by' }, { k:'operator_name', label:'Operator' },
  { k:'kvp', label:'kVp' }, { k:'mas', label:'mAs' }, { k:'clinical_indication', label:'Clinical indication', type:'textarea' },
];
initCorrections(supabase, tenantId);
defineCorrection('aerb_log', { title: 'AERB entry', fields: _AERB_FIELDS, reload: () => window.loadAerbLog(),
  canWrite: canWriteRegister(profile, ['lab_tech','dept_admin','super_admin']) });
const userId    = profile?.id;
const _isReceptionist = profile?.role === 'receptionist';
// TODO §261 (owner 22 Oct 2026): results are entered, saved and released only by the lab (role lab_tech, primary or second) or the
// super_admin -- the server's own rule (_lab_item_columns / _lab_order_columns). Everyone else (doctor, nurse, dept_admin) sees the
// results read-only: no 💾 Save Results / Save as In-Progress / ✅ Release Report, no result inputs. A nurse keeps ✓ Mark Collected.
// "↩ Back to pending" = the lab or the pathologist / lab in-charge (the server's _lab_signer_ok).
const _isLabWriter = profile?.role === 'lab_tech' || profile?.secondary_role === 'lab_tech' || profile?.role === 'super_admin';
const _isLabSigner = _isLabWriter || ['pathologist', 'lab_incharge'].includes(profile?.designation);
const LAB_ONLY_MSG = 'Only lab staff can enter or change results.';
// Session 386b-2a (Q17): only the lab / radiology staff mark a study performed / completed or enter its report -- page copy of the
// server's _imaging_performer_ok() (role lab_tech, primary or second; designation radiographer / radiologist / pathologist /
// lab_incharge; or the super_admin). A doctor's outside-report entry stays open. The server refuses everyone else anyway.
const _isImagingPerformer = profile?.role === 'lab_tech' || profile?.secondary_role === 'lab_tech' || profile?.role === 'super_admin'
  || ['radiographer', 'radiologist', 'pathologist', 'lab_incharge'].includes(profile?.designation);
// owner 13 Nov 2026: a Sonologist (role doctor, primary or second, + designation sonologist) reports ULTRASOUND studies only -- page copy
// of _imaging_sonologist_ok() in the server's imaging guard
const _isSonologist = (profile?.role === 'doctor' || profile?.secondary_role === 'doctor') && profile?.designation === 'sonologist';
const _canPerformImaging = o => _isImagingPerformer || (_isSonologist && o?.modality === 'usg');
const IMG_ONLY_MSG = 'Only the lab / radiology staff mark a study done or enter its report.';
// Session 386b-2c (N5 / D2 / D3) -- page copy of the server's _imaging_release_ok(): who RELEASES a report. Ultrasound: a Sonologist or a
// Radiologist holding the role Doctor (primary or second), never the Super Admin (PC-PNDT). Any other study: the lab / radiology staff
// above, or the Super Admin only if the account also holds the role Doctor. An outside report is released by whoever enters it.
const _hasDoctorRole = profile?.role === 'doctor' || profile?.secondary_role === 'doctor';
function _canReleaseImaging(o) {
  if (!o) return false;
  if (o.is_outside_referral) return true;
  const isSA = profile?.role === 'super_admin';
  if (o.modality === 'usg') return !isSA && _hasDoctorRole && ['sonologist', 'radiologist'].includes(profile?.designation);
  if (isSA) return profile?.secondary_role === 'doctor';
  return profile?.role === 'lab_tech' || profile?.secondary_role === 'lab_tech'
    || ['radiographer', 'radiologist', 'pathologist', 'lab_incharge'].includes(profile?.designation);
}
const IMG_RELEASE_MSG = o => o?.modality === 'usg'
  ? 'Only a Sonologist or a Radiologist (role Doctor) releases an ultrasound report (PC-PNDT).'
  : 'Only the lab / radiology staff release an imaging report; a Super Admin releases one only if the account also holds the role Doctor.';

let _orders      = [];
let _activeOrder = null;
let _activeItems = [];
let _filter      = 'all';
let _viewDate    = todayISTStr();   // A2d 408 (§852): the day shown ('YYYY-MM-DD', IST) -- was a count of days from today
let _signatories = [];

async function loadSignatories() {
  const { data } = await supabase
    .from('profiles')
    .select('id, full_name, role')
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .in('role', ['doctor','lab_tech','dept_admin'])
    .order('full_name');
  _signatories = data || [];
  const sel = document.getElementById('lab-signed-by');
  if (!sel) return;
  sel.innerHTML = '<option value="">— Select signatory —</option>' +
    _signatories.map(p => `<option value="${p.id}">${_esc(p.full_name)} (${p.role==='doctor'?'Doctor':p.role==='lab_tech'?'Lab Tech':'Admin'})</option>`).join('');
}

// ── Test catalog ──────────────────────────────────────────────────────────────
const CAT_LABELS = {
  haematology:'🩸 Haematology', biochemistry:'🧪 Biochemistry',
  lipid:'💛 Lipid Profile', thyroid:'🦋 Thyroid Function',
  urine:'💧 Urine Analysis', stool:'🟤 Stool Analysis',
  serology:'🛡 Serology & Microbiology', imaging_ecg:'📡 Imaging & ECG', other:'🔬 Other Tests'
};

// critical_low/critical_high cause ⚠ alert when exceeded
// Session 363 (§266): the reference ranges, units and flags come from the organisation's lab test catalogue (lab_tests /
// lab_test_ranges); the flag of a saved result is decided by the SERVER (lab_order_items.flag / range_used). The old hard-coded
// TEST_REF list (text ranges such as "<140" that were never compared) is gone.
let _cat = { tests: [], byName: new Map() };
// Session 404 (§819): the parts of a multi-part test (DLC), by lab_test_id; the parts / "value re-checked" ticks of the open order
let _parts = new Map(), _partVals = {}, _rechecked = new Set(), _needsCollect = false;
async function loadCatalogue() {
  const c = await loadLabCatalogue(supabase, tenantId);
  if (c.error) { _alert('error', safeErrorMessage(c.error, 'Could not load the lab test catalogue.')); return; }
  _cat = c;
  const { data: comps, error: cErr } = await supabase.from('lab_test_components').select('id, lab_test_id, code, name, sort_order')
    .eq('tenant_id', tenantId).order('sort_order');
  if (cErr) { _alert('error', safeErrorMessage(cErr, 'Could not load the parts of the lab tests (DLC).')); return; }
  _parts = new Map();
  (comps || []).forEach(x => { if (!_parts.has(x.lab_test_id)) _parts.set(x.lab_test_id, []); _parts.get(x.lab_test_id).push(x); });
}
const _testOf  = item => (item?.lab_test_id && _cat.tests.find(t => t.id === item.lab_test_id)) || findTest(_cat, item?.test_name);
const _partsOf = item => (item?.lab_test_id && _parts.get(item.lab_test_id)) || null;

// ── Date helpers ──────────────────────────────────────────────────────────────
function getViewDate() { return _viewDate; }
function updateDateLabel() {
  const d = new Date(_viewDate + 'T00:00:00');
  const label = _viewDate === todayISTStr() ? 'Today — ' : '';
  document.getElementById('date-label').textContent = label + d.toLocaleDateString('en-IN',{weekday:'short',day:'2-digit',month:'short'}); // ist-ok: local calendar date, same day everywhere
  const pick = document.getElementById('lab-day-picker');
  if (pick && pick.value !== _viewDate) pick.value = _viewDate;
}
window.setDateOffset = function(n) { _viewDate = shiftDateStr(_viewDate, Number(n)) || todayISTStr(); updateDateLabel(); loadOrders(); };
window.goToday = function() { _viewDate = todayISTStr(); updateDateLabel(); loadOrders(); };
// A2d 408 (§852): jump straight to any day (the lab, the imaging tab and the queue all follow it); an empty / partial value is ignored
document.getElementById('lab-day-picker')?.addEventListener('change', e => {
  const v = shiftDateStr(e.target.value, 0);   // rebuilt as a clean 'YYYY-MM-DD' (it goes into the queue's filter); '' if not a date
  if (!v || v === _viewDate) return;
  _viewDate = v; updateDateLabel(); loadOrders();
});

// ── Load orders ───────────────────────────────────────────────────────────────
// A2a §816 (16 Dec 2026): the order's time in IST from its timestamp (created_at). lab_orders.order_time is filled by the database
// default CURRENT_TIME, the server's UTC clock, for every order a doctor's page makes -- 5 h 30 min behind (the server default
// becomes IST in A2b). order_time is shown only for a row without a timestamp.
function _orderTimeIST(o) {
  if (o.created_at) return ' ' + fmtISTTime(o.created_at, { hour: '2-digit', minute: '2-digit', hour12: false });
  return o.order_time ? ' ' + o.order_time.slice(0, 5) : '';
}

async function loadOrders() {
  const date = getViewDate();
  const { data, error } = await supabase
    .from('lab_orders')
    .select(`*, visits(patients(id,name,age,gender,phone,abha_number,abha_address)), profiles!ordered_by(full_name), lab_order_items(id,test_name,test_category,panel_label,result_value,is_abnormal,is_critical)`)
    .eq('tenant_id', tenantId)
    .eq('order_date', date)
    // Session 127 -- a trainee doctor's draft order (review_status='pending_review')
    // stays invisible here until the supervising doctor finalizes it; existing/
    // normal orders default to 'finalized' so this is fully backward compatible.
    .eq('review_status', 'finalized')
    // Session 295 -- a "before next visit" order only joins the day's work list once
    // reception has collected payment (which also moves its order_date to that day);
    // until then it's in the "Advised for next visit" list below. Outside-lab results
    // (entered by the doctor at a follow-up) are never lab work.
    .or('due_timing.eq.today,payment_status.neq.pending')
    .eq('performed_outside', false)
    .order('priority', { ascending: false }) // stat > urgent > routine
    .order('created_at');

  if (error) { _alert('error', safeErrorMessage(error, 'Could not load lab orders.')); return; }
  // lab_orders has no direct FK to patients -- routes through visits.patient_id.
  // Flatten here so downstream rendering code can keep using o.patients uniformly.
  _orders = (data || []).map(o => ({ ...o, patients: o.visits?.patients || null })).sort((a,b) => {
    const rank = { stat:0, urgent:1, routine:2 };
    return (rank[a.priority]||2) - (rank[b.priority]||2);
  });
  renderQueue();
  updateStats();
  loadAdvisedOrders();
  loadUncollectedTyped();

  // Deliberately NOT re-rendering the open detail pane here even though _activeOrder
  // may be stale after this reload -- renderOrderDetail() rebuilds test-category HTML
  // straight from _activeItems, which would blow away any result values a tech has
  // typed but not yet saved. The queue-list badge (which this realtime widening exists
  // for) already reflects the change; the detail pane catches up next time they
  // reselect the order.
}

// Session 404 (§815, Q6): open orders (any date) with results typed but no "✓ Mark Collected" -- they cannot be released until the sample
// is marked collected (the time of that click is recorded, never back-dated). Shown to the lab in-charge / lab staff.
async function loadUncollectedTyped() {
  const wrap = document.getElementById('uncol-wrap');
  if (!wrap || !_isLabSigner) return;
  const { data, error } = await supabase.from('lab_orders')
    .select('id, order_date, visits(patients(name)), lab_order_items!inner(test_name, result_value)')
    .eq('tenant_id', tenantId).eq('status', 'pending').is('collected_at', null).eq('performed_outside', false)
    .not('lab_order_items.result_value', 'is', null).order('order_date').limit(200);
  const list = document.getElementById('uncol-list');
  list.replaceChildren();
  if (error) { wrap.hidden = false; document.getElementById('uncol-count').textContent = '(could not load)'; return; }
  const rows = (data || []).filter(o => (o.lab_order_items || []).some(i => String(i.result_value || '').trim() !== ''));
  wrap.hidden = rows.length === 0;
  document.getElementById('uncol-count').textContent = `(${rows.length})`;
  for (const o of rows) {
    const d = document.createElement('div');
    d.className = 'adv-row';
    d.textContent = `${o.visits?.patients?.name || '—'} · ${_fmtDate(o.order_date)} · ${(o.lab_order_items || []).map(i => i.test_name).join(', ')} — open the order on its date and press ✓ Mark Collected`;
    list.appendChild(d);
  }
}

// Session 295 -- open "before next visit" orders, any order date. Informational only:
// the patient pays at reception first (which moves the order into the day's list),
// exactly the same payment gate as a today order.
async function loadAdvisedOrders() {
  const { data, error } = await supabase.from('lab_orders')
    .select('id, order_date, due_by, priority, visits(patients(name, age, gender, phone)), profiles!ordered_by(full_name), lab_order_items(test_name, panel_label)')
    .eq('tenant_id', tenantId).eq('review_status', 'finalized')
    .eq('due_timing', 'next_visit').eq('payment_status', 'pending')
    .eq('performed_outside', false).eq('status', 'pending')
    .order('due_by', { ascending: true, nullsFirst: false });
  const wrap = document.getElementById('adv-wrap');
  if (!wrap) return;
  if (error) { console.warn('[lab] advised orders:', error.message); wrap.hidden = true; return; }
  const rows = data || [];
  wrap.hidden = !rows.length;
  document.getElementById('adv-count').textContent = rows.length ? `(${rows.length})` : '';
  const fmt = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''; // ist-ok: local calendar date, same day everywhere
  const today = todayLocalStr();
  document.getElementById('adv-list').innerHTML = rows.map(o => {
    const p = o.visits?.patients || {};
    const overdue = o.due_by && o.due_by < today;
    return `<div class="adv-item">
      <div class="adv-name">${_esc(p.name || '—')} <span style="font-weight:500;color:var(--text-muted)">${_esc(String(p.age ?? ''))}${p.gender ? '/' + _esc(String(p.gender).charAt(0).toUpperCase()) : ''}</span></div>
      <div class="adv-meta">Advised ${fmt(o.order_date)}${o.profiles?.full_name ? ' by ' + _esc(o.profiles.full_name) : ''}${o.due_by ? ` · ${overdue ? '⚠ was due' : 'due by'} ${fmt(o.due_by)}` : ''}</div>
      <div class="adv-tests">🧪 ${_esc(_summarizeTests(o.lab_order_items) || '—')}</div>
      <div class="adv-pay">⏳ If the patient is here: send to reception to pay first</div>
    </div>`;
  }).join('');
}

function updateStats() {
  const stat  = _orders.filter(o => o.priority==='stat'||o.priority==='urgent').length;
  const pend  = _orders.filter(o => o.status==='pending').length;
  const coll  = _orders.filter(o => o.status==='sample_collected').length;
  const prog  = _orders.filter(o => o.status==='in_progress').length;
  const done  = _orders.filter(o => o.status==='completed').length;
  document.getElementById('s-stat').textContent     = stat;
  document.getElementById('s-pending').textContent  = pend;
  document.getElementById('s-collected').textContent= coll;
  document.getElementById('s-progress').textContent = prog;
  document.getElementById('s-done').textContent     = done;
  document.getElementById('queue-count').textContent= _orders.length + ' orders';
}

// Session 124 Step 2 -- groups tests ordered via a panel button (doctor.js's
// LAB_PANELS) into one label (e.g. "CBC") instead of listing all 5 test
// names -- display convenience only, not a completeness check (a panel with
// one test later removed still shows grouped here; billing time re-verifies
// completeness independently, see Step 4).
function _summarizeTests(items) {
  const byPanel = {};
  const individual = [];
  (items || []).forEach(t => {
    if (t.panel_label) (byPanel[t.panel_label] = byPanel[t.panel_label] || []).push(t);
    else individual.push(t.test_name);
  });
  return [...Object.keys(byPanel), ...individual].join(', ');
}

// ── Queue rendering ───────────────────────────────────────────────────────────
// Session 385b (TODO §522): the "Search patient name…" boxes (lab.html q-search / img-q-search, data-oninput) call these by name.
// They were bare module functions, never on window, so the boxes filtered nothing since they were added.
Object.assign(window, { renderQueue, renderImgQueue });
function renderQueue() {
  const q      = document.getElementById('q-search').value.toLowerCase();
  const filtered = _orders.filter(o =>
    (_filter === 'all' || o.status === _filter) &&
    (!q || (o.patients?.name||'').toLowerCase().includes(q))
  );
  const list = document.getElementById('queue-list');
  if (!filtered.length) {
    list.innerHTML = `<div class="empty-queue">No orders</div>`; return;
  }
  // Session 386b-2c (J2, owner rehearsal 16 Nov 2026): the queue holds the work still to do; released / cancelled orders sit in a collapsed
  // "Released today" group at the bottom (the "Done" filter lists them as before; old reports: ✅ Completed / Released)
  const doneSet = new Set(['completed', 'cancelled']);
  const todo = _filter === 'completed' ? filtered : filtered.filter(o => !doneSet.has(o.status));
  const done = _filter === 'completed' ? [] : filtered.filter(o => doneSet.has(o.status));
  const item = o => {
    const tests = _summarizeTests(o.lab_order_items);
    const hasCritical = (o.lab_order_items||[]).some(t => t.is_critical);
    const isActive = _activeOrder?.id === o.id;
    const paymentDue = o.payment_status === 'pending';
    return `<div class="order-item${isActive?' selected':''}" data-onclick="selectOrder" data-onclick-a0="${o.id}">
      <div style="display:flex;align-items:center;justify-content:space-between">
        <span class="order-pt-name">${_esc(o.patients?.name||'—')}${hasCritical?'<span style="color:var(--red);margin-left:4px">⚠</span>':''}</span>
        <span class="priority-badge p-${o.priority}">${o.priority.toUpperCase()}</span>
      </div>
      <div class="order-meta">
        <span class="status-dot dot-${o.status}"></span>${{pending:'Awaiting sample',sample_collected:'Sample collected',in_progress:'In progress',completed:'Completed',cancelled:'Cancelled'}[o.status]||o.status}
        · ${_esc(String(o.patients?.age??'—'))}${o.patients?.gender?('/'+_esc(o.patients.gender.charAt(0).toUpperCase())):''}
        ${paymentDue ? '<span style="color:#7a4a00;font-weight:700;margin-left:4px">⏳ Payment due</span>' : o.payment_status === 'waived' ? '<span style="color:#7a1a1a;font-weight:700;margin-left:4px">🚨 Urgent — unpaid</span>' : o.payment_status === 'fee_waived' ? '<span style="color:var(--text-mid);font-weight:700;margin-left:4px">Fee waived</span>' : ''}
      </div>
      <div class="order-tests">${_esc(tests||'No tests listed')}</div>
    </div>`;
  };
  list.innerHTML = (todo.length ? todo.map(item).join('') : '<div class="empty-queue">Nothing left to do</div>')
    + (done.length ? `<details class="released-today"${done.some(o => o.id === _activeOrder?.id) ? ' open' : ''}><summary>✅ Released today (${done.length})</summary>${done.map(item).join('')}</details>` : '');
}

window.setFilter = function(el, f) {
  document.querySelectorAll('.qf-btn').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  _filter = f;
  renderQueue();
};

// ── Select order → load result entry ─────────────────────────────────────────
// 353B B2 (owner 21 / 22 Oct 2026): "✅ Release Report" marks each released result Tech Verified -- the step the pathologist / lab
// in-charge's sign-off (lab-nabl.html) needs; a verified result is locked, "↩ Back to pending" lets the lab fix it before the sign-off.
// _stored = the values as saved (only a CHANGED row is sent again, so the person who entered a result stays its entrant -- B1).
let _stored = {};
let _backToPending = new Set();
window.selectOrder = async function(id) {
  if (_activeOrder?.id !== id) _backToPending = new Set();
  _activeOrder = _orders.find(o => o.id === id);
  if (!_activeOrder) return;

  // Load items fresh
  const { data: items } = await supabase
    .from('lab_order_items')
    .select('*')
    .eq('order_id', id)
    .order('created_at');
  _activeItems = items || [];
  _stored = Object.fromEntries(_activeItems.map(i => [i.id, { v: i.result_value || null, r: i.remarks || null }]));
  // Session 404: the saved DLC parts + the "value re-checked" ticks of this order's results
  _partVals = {}; _rechecked = new Set();
  const ids = _activeItems.map(i => i.id);
  if (ids.length) {
    const [pv, rk] = await Promise.all([
      supabase.from('lab_result_components').select('item_id, value, lab_test_components(code)').in('item_id', ids),
      supabase.from('lab_result_rechecks').select('item_id, value').in('item_id', ids)]);
    if (pv.error || rk.error) _alert('error', safeErrorMessage(pv.error || rk.error, 'Could not load the DLC parts / re-check ticks.'));
    (pv.data || []).forEach(x => { (_partVals[x.item_id] ||= {})[x.lab_test_components?.code] = String(x.value); });
    (rk.data || []).forEach(x => _rechecked.add(x.item_id + '|' + x.value));
  }

  renderOrderDetail();
  renderQueue(); // update selected state
};

function renderOrderDetail() {
  if (!_activeOrder) return;
  const o = _activeOrder;
  const p = o.patients || {};

  document.getElementById('no-order-msg').style.display  = 'none';
  document.getElementById('active-order').style.display  = 'block';
  document.getElementById('r-pt-name').textContent = p.name || '—';
  document.getElementById('r-pt-meta').textContent =
    `Age ${p.age||'—'} · ${(p.gender||'').charAt(0).toUpperCase()||'—'} · ${p.phone||'—'} · ${referralText(o) ? '🧪 Lab only (walk-in) · Referred by: ' + referralText(o) : 'Ordered by: Dr. ' + (o.profiles?.full_name||'—')} · ${_fmtDate(o.order_date)}${_orderTimeIST(o)}`;

  const pb = document.getElementById('r-priority-badge');
  pb.textContent = o.priority.toUpperCase();
  pb.className = `priority-badge p-${o.priority}`;

  // Sample bar
  const sBar = document.getElementById('sample-bar');
  const paymentDue = o.payment_status === 'pending';
  const paymentBar = document.getElementById('payment-due-bar');
  if (paymentBar) paymentBar.style.display = paymentDue ? 'block' : 'none';
  // Session 404 (§815, Q6): the collection time is recorded by the server when Mark Collected is pressed -- never typed, never back-dated
  _needsCollect = needsCollection(o, _activeItems, _testOf);
  const cNote = document.getElementById('collect-first-note');
  if (cNote) cNote.style.display = _needsCollect && _isLabWriter ? '' : 'none';
  const cField = document.getElementById('s-collect-field');
  if (cField) cField.style.display = o.collected_at ? '' : 'none';
  document.getElementById('s-collect-time').readOnly = true;
  if (o.status === 'pending') {
    sBar.classList.remove('collected');
    document.getElementById('s-collect-time').value= o.collected_at ? istDateTimeLocalStr(new Date(o.collected_at)) : '';
    document.getElementById('collect-btn').style.display = paymentDue ? 'none' : 'inline-flex';
  } else {
    sBar.classList.add('collected');
    document.getElementById('s-collect-time').value= o.collected_at ? istDateTimeLocalStr(new Date(o.collected_at)) : '';
    document.getElementById('collect-btn').style.display = 'none';
  }

  // Clinical notes
  if (o.clinical_notes) {
    document.getElementById('clinical-notes-bar').style.display = 'block';
    document.getElementById('r-clinical-notes').textContent = o.clinical_notes;
  } else {
    document.getElementById('clinical-notes-bar').style.display = 'none';
  }

  // Group items by category
  const byCat = {};
  _activeItems.forEach(item => {
    const cat = item.test_category || 'other';
    if (!byCat[cat]) byCat[cat] = [];
    byCat[cat].push(item);
  });

  const catOrder = ['haematology','biochemistry','lipid','thyroid','urine','stool','serology','imaging_ecg','other'];
  const html = catOrder.filter(c => byCat[c]).map(cat => `
    <div class="category-section">
      <div class="cat-title">${CAT_LABELS[cat]||cat}</div>
      ${byCat[cat].map(item => renderTestRow(item)).join('')}
    </div>`).join('');

  document.getElementById('test-categories').innerHTML = html;
  _activeItems.filter(i => _partsOf(i)).forEach(i => window.evalParts(i.id));   // Session 404: the DLC totals
  document.getElementById('lab-ayurveda').value   = o.ayurveda_interpretation || '';
  document.getElementById('lab-signed-by').value  = o.signed_by || '';

  // Critical banner
  const criticals = _activeItems.filter(i => i.is_critical);
  if (criticals.length) {
    document.getElementById('critical-list').textContent = criticals.map(i => i.test_name + ' = ' + i.result_value).join(' | ');
    document.getElementById('critical-banner').classList.add('show');
  } else {
    document.getElementById('critical-banner').classList.remove('show');
  }

  // Print header
  document.getElementById('ph-hospital').textContent = o.tenant_name || tenant?.name || '';
  document.getElementById('ph-pt').textContent  = p.name || '—';
  document.getElementById('ph-age').textContent = `${p.age||'—'} / ${(p.gender||'').charAt(0).toUpperCase()}`;
  document.getElementById('ph-doctor-lbl').textContent = referralText(o) ? 'Referred by:' : 'Ordered by:';
  document.getElementById('ph-doctor').textContent = referralText(o) || `Dr. ${staffName(o.profiles?.full_name)||'—'}`;
  document.getElementById('ph-collect').textContent= o.collected_at ? new Date(o.collected_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—';
  document.getElementById('ph-rdate').textContent  = new Date().toLocaleDateString('en-IN',{ timeZone: 'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'});

  if (_isReceptionist) _applyReceptionistOrderView();
  else _applyResultWriteAccess();
}

// §261: the result controls follow who may write them (shown again for the lab after a reselect -- the same DOM serves every order)
function _applyResultWriteAccess() {
  document.querySelectorAll('[data-onclick="saveResults"]').forEach(el => { el.style.display = _isLabWriter && !_needsCollect ? '' : 'none'; });
  const ai = document.getElementById('lab-ayurveda'), sig = document.getElementById('lab-signed-by');
  if (ai) ai.readOnly = !_isLabWriter;
  if (sig) sig.disabled = !_isLabWriter;
  const note = document.getElementById('r-readonly-note');
  if (note) note.style.display = _isLabWriter ? 'none' : '';
}

// Reception's Clinical Lab access is read-only status-checking only ("is the patient's
// report ready, they're calling to ask") -- never editing/releasing results, and never
// seeing actual result values or critical flags, which stay lab_tech/doctor/nurse/admin
// territory. Runs after renderOrderDetail()'s normal (lab_tech-oriented) render, hiding
// every mutation control and replacing the detailed results grid with a plain status line.
function _applyReceptionistOrderView() {
  document.querySelectorAll('[data-onclick="markSampleCollected"],[data-onclick="saveResults"],[data-onclick="printReport"]')
    .forEach(el => { el.style.display = 'none'; });
  document.getElementById('sample-bar').style.display = 'none';
  document.getElementById('critical-banner').classList.remove('show');
  const ayurvedaBlock = document.querySelector('.ayurveda-interp');
  if (ayurvedaBlock) ayurvedaBlock.style.display = 'none';

  const o = _activeOrder;
  const STATUS_TEXT = {
    pending:           '🕓 Awaiting sample collection',
    sample_collected:  '🧪 Sample collected — testing in progress',
    in_progress:       '🧪 Testing in progress',
    completed:         '✅ Report ready — available at the front desk',
    cancelled:         '✗ Order cancelled',
  };
  const testNames = (_activeItems||[]).map(i => i.test_name).join(', ') || 'No tests listed';
  document.getElementById('test-categories').innerHTML =
    `<div style="background:var(--green-light,#f0faf5);border:1px solid #b7dfc8;border-radius:10px;padding:14px 16px">
       <div style="font-weight:700;font-size:14px;margin-bottom:6px">${STATUS_TEXT[o?.status]||o?.status||'—'}</div>
       <div style="font-size:12.5px;color:var(--text-muted)">Tests ordered: ${_esc(testNames)}</div>
       <div style="font-size:11px;color:var(--text-muted);margin-top:8px">Result values and clinical interpretation are only visible to clinical staff.</div>
     </div>`;
}

function renderTestRow(item) {
  // Session 363: the saved (server) flag; the unit / range from the frozen band, else the catalogue, else the stored text
  const test = findTest(_cat, item.test_name);
  const pt = _activeOrder?.patients || {};
  const preview = test ? flagFor(test, '', pt.gender, pt.age) : null;
  const ref  = { unit: item.result_unit || item.range_used?.unit || test?.unit || '', ref: itemRangeText(item) || preview?.range_text || '' };
  const f = itemFlag(item);
  const rowCls = f.cls === 'critical' ? 'critical' : f.cls === 'abnormal' ? 'abnormal' : '';
  const flag  = f.cls;
  const flagLabel = f.text + (f.note ? ' · ' + f.note : '') + (!test && !item.range_used ? '' : '');
  const inputCls  = f.cls === 'critical' ? 'critical-val' : f.cls === 'abnormal' ? 'abnormal-val' : '';
  const auth = item.authorisation_status || 'pending';
  const isComplete = !_isLabWriter || _needsCollect || (_activeOrder?.status === 'completed' && !_backToPending.has(item.id)) || auth !== 'pending';   // §261: read-only for non-lab roles; 404: collect first
  const parts = _partsOf(item);
  const ltest = _testOf(item);
  const vc = valueCheck(ltest, item.result_value);
  const ticked = _rechecked.has(item.id + '|' + String(item.result_value || '').trim());
  const ro = isComplete ? 'readonly style="background:#f5f5f5"' : '';
  // Session 404 (§819): a multi-part test = one whole-number box per part + the live total; its result is written by the server
  const valueBox = parts
    ? `<div class="dlc-parts" id="dlc-${item.id}">${parts.map(pp => `<label class="dlc-part">${_esc(pp.code)}
         <input class="test-input dlc-input" id="dlc-${item.id}-${_esc(pp.code)}" inputmode="numeric" maxlength="3" aria-label="${_esc(pp.name)} %"
           value="${_esc(_partVals[item.id]?.[pp.code] ?? '')}" data-oninput="evalParts" data-oninput-a0="${item.id}" ${ro}/></label>`).join('')}
         <span class="dlc-total" id="dlct-${item.id}"></span>
         <input type="hidden" id="val-${item.id}" value="${_esc(item.result_value||'')}"/></div>`
    : `<input class="test-input ${inputCls}" id="val-${item.id}" type="text" value="${_esc(item.result_value||'')}"
      placeholder="Enter result" data-oninput="evalResult" data-oninput-a0="${item.id}" data-oninput-a1="${_esc(item.test_name)}" data-oninput-a2="@value"
      ${ro}/>`;
  // Session 404 (§671, Q3): an unusual (possible) value needs the "value re-checked" tick before the release -- recorded with name + time
  const lim = limitsText(ltest);
  const tick = parts ? '' : `<label class="recheck-tick" id="rckw-${item.id}" style="display:${vc === 'unusual' && auth === 'pending' ? '' : 'none'}">
      <input type="checkbox" id="rck-${item.id}" ${ticked ? 'checked disabled' : ''} ${isComplete ? 'disabled' : ''}/> value re-checked</label>`;
  // §263 (e): amber, not green -- the result is NOT authorised yet
  const authNote = auth === 'tech_verified'
    ? `<span class="flag-badge flag-awaiting" title="Released; the pathologist / lab in-charge signs it off on lab-nabl.html">⏳ Tech verified · awaiting pathologist sign-off</span>
       ${_isLabSigner ? `<button type="button" class="btn btn-secondary btn-sm" data-onclick="backToPending" data-onclick-a0="${item.id}" title="Unlock this result to correct it (before the sign-off)">↩ Back to pending</button>` : ''}`
    : auth === 'pathologist_signed' ? '<span class="flag-badge flag-normal">✓ Signed off</span>' : '';
  return `<div class="test-row ${rowCls}" id="tr-${item.id}">
    <div class="test-name">${_esc(item.test_name)}</div>
    ${valueBox}
    <div class="test-unit">${ref.unit}</div>
    <div class="test-ref">${ref.ref || item.reference_range || ''}${lim ? `<div class="test-limits">${_esc(lim)}</div>` : ''}${tick}</div>
    <span class="flag-badge flag-${flag}" id="flag-${item.id}">${_esc(flagLabel)}</span>
    <input class="test-remarks" id="rem-${item.id}" type="text" value="${_esc(item.remarks||'')}" placeholder="Remarks"
      ${isComplete?'readonly style="background:#f5f5f5"':''}/>
    ${authNote ? `<div class="test-auth">${authNote}</div>` : ''}
  </div>`;
}

// B2: a verified (not yet signed) result back to pending, so the lab can correct it; the server allows the lab tech / the signer
window.backToPending = async function(itemId) {
  if (!_isLabSigner) { _alert('error', LAB_ONLY_MSG); return; }
  const { data, error } = await supabase.from('lab_order_items').update({ authorisation_status: 'pending' }).eq('id', itemId).select('id');
  if (error || !data?.length) { _alert('error', safeErrorMessage(error, 'Could not set this result back to pending.')); return; }
  _backToPending.add(itemId);
  _alert('success', 'Result unlocked -- correct it, then press ✅ Release Report again.');
  if (_activeOrder) await selectOrder(_activeOrder.id);
};

// ── Auto-evaluate result ──────────────────────────────────────────────────────
window.evalResult = function(id, testName, val) {
  // Session 363: a PREVIEW while typing (the twin of the server rule); the saved flag is the server's
  const pt = _activeOrder?.patients || {};
  const pv = flagFor(findTest(_cat, testName), val, pt.gender, pt.age);
  const isCrit = !!pv.flag && pv.flag.startsWith('critical');
  const isAbn  = !!pv.flag && pv.flag !== 'normal';
  const flagEl  = document.getElementById(`flag-${id}`);
  const inputEl = document.getElementById(`val-${id}`);
  const rowEl   = document.getElementById(`tr-${id}`);
  if (!flagEl) return;
  flagEl.className   = `flag-badge flag-${isCrit?'critical':isAbn?'abnormal':pv.flag?'normal':'none'}`;
  flagEl.textContent = (pv.flag ? FLAG_TEXT[pv.flag] + (pv.band_label && pv.flag !== 'normal' ? ' · ' + pv.band_label : '') : '—')
    + (NOTE_TEXT[pv.note] ? ' · ' + NOTE_TEXT[pv.note] : '');
  inputEl.className  = `test-input ${isCrit?'critical-val':isAbn?'abnormal-val':''}`;
  rowEl.className    = `test-row ${isCrit?'critical':isAbn?'abnormal':''}`;

  // Session 404: the "value re-checked" tick shows for an unusual value
  const rck = document.getElementById(`rckw-${id}`);
  if (rck) rck.style.display = valueCheck(_testOf(_activeItems.find(i => i.id === id)), val) === 'unusual' ? '' : 'none';
  // the preview only (the saved row's flag stays the server's until the result is saved)
  const item = _activeItems.find(i => i.id === id);
  if (item) { item._preview_critical = isCrit; item.result_value = val; }

  // Update critical banner
  const criticals = _activeItems.filter(i => (i._preview_critical ?? i.is_critical) && i.result_value);
  document.getElementById('critical-list').textContent = criticals.map(i => i.test_name + ' = ' + i.result_value).join(' | ');
  criticals.length
    ? document.getElementById('critical-banner').classList.add('show')
    : document.getElementById('critical-banner').classList.remove('show');
};

// Session 404 (§819): the live total of a multi-part result (DLC)
window.evalParts = function(itemId) {
  const item = _activeItems.find(i => i.id === itemId);
  const ps = _partsOf(item);
  const el = document.getElementById(`dlct-${itemId}`);
  if (!ps || !el) return;
  const vals = {}; ps.forEach(pp => { vals[pp.code] = document.getElementById(`dlc-${itemId}-${pp.code}`)?.value?.trim() || ''; });
  const pc = partsCheck(ps, vals);
  el.textContent = `Total ${pc.total}` + (pc.ok ? ' ✓' : pc.bad.length ? ' — whole numbers 0–100' : pc.missing.length ? '' : ' — must be 100');
  el.className = 'dlc-total' + (pc.ok ? ' ok' : '');
};

// ── Sample collection ─────────────────────────────────────────────────────────
window.markSampleCollected = async function() {
  if (!_activeOrder) return;
  if (_activeOrder.payment_status === 'pending') {
    _alert('error', 'Payment is still pending for this order — it must be collected or waived at reception first.');
    return;
  }
  // Session 404 (§815, decision 6, Q6): the server records who collected the sample and when (the moment of this click)
  const { data: cData, error } = await supabase.from('lab_orders').update({ status: 'sample_collected' }).eq('id', _activeOrder.id).select('id, collected_at');
  if (error || !cData?.length) { _alert('error', safeErrorMessage(error, 'Could not mark sample collected.')); return; }
  _activeOrder.collected_at = cData[0].collected_at;
  _alert('success', 'Sample marked as collected.');
  _activeOrder.status      = 'sample_collected';
  document.getElementById('sample-bar').classList.add('collected');
  document.getElementById('collect-btn').style.display = 'none';
  await loadOrders();
};

// ── Save results ──────────────────────────────────────────────────────────────
window.saveResults = async function(status) {
  if (!_activeOrder) return;
  if (!_isLabWriter) { _alert('error', LAB_ONLY_MSG); return; }   // §261: the buttons are hidden; the entry point refuses too
  const releasing = status === 'completed';   // B2: only "✅ Release Report" passes 'completed' -- it also marks the results Tech Verified
  if (!status) status = _activeOrder.status === 'completed' ? 'completed' : 'in_progress';
  const _val = item => document.getElementById(`val-${item.id}`)?.value?.trim() || null;
  const _rem = item => document.getElementById(`rem-${item.id}`)?.value?.trim() || null;

  // Session 353B: a verified / signed result is locked on the server -- only pending rows are sent; an edit to a locked row is refused here
  const locked = _activeItems.filter(item => (item.authorisation_status || 'pending') !== 'pending'
    && (_val(item) || _stored[item.id]?.v || null) !== (_stored[item.id]?.v || null));
  if (locked.length) {
    _alert('error', 'These results are already verified / signed off and cannot be changed here: ' + locked.map(i => i.test_name).join(', ') + '. Ask the pathologist / lab in-charge to re-open them first.');
    return;
  }
  // B2: only a pending row whose value / remarks CHANGED is sent (an unchanged row keeps its entrant)
  const updates = _activeItems.filter(item => (item.authorisation_status || 'pending') === 'pending' && !_partsOf(item)
      && ((_val(item) || _stored[item.id]?.v || null) !== (_stored[item.id]?.v || null) || _rem(item) !== (_stored[item.id]?.r || null))).map(item => ({
    id:            item.id,
    result_value:  _val(item) || _stored[item.id]?.v || null,
    remarks:       _rem(item),
  }));   // Session 363: the flag / range / entrant are set by the server

  // Upsert items -- Session 353B: every row's answer is checked (a refused row -- e.g. a signed, frozen result -- is shown, never a false
  // "saved"); entered_by / entered_at are set by the server
  // §261: nothing changed at all (no result, no order field, nothing to verify) -> say so; never a "Success" for a click that changed nothing
  const _orderNow = {
    status,
    ayurveda_interpretation:  document.getElementById('lab-ayurveda').value.trim() || null,
    signed_by:                document.getElementById('lab-signed-by').value        || null,
  };
  const orderUpdate = Object.fromEntries(Object.entries(_orderNow).filter(([k, v]) => v !== (_activeOrder[k] ?? null)));
  const toVerify = releasing ? _activeItems.filter(i => (i.authorisation_status || 'pending') === 'pending' && (_val(i) || _stored[i.id]?.v)) : [];
  // Session 386b-2c (N4 / §597): a numeric test's value must be a number before the release (the server refuses it too)
  if (releasing) {
    const bad = _activeItems.filter(i => {
      const v = _val(i) || _stored[i.id]?.v;
      if (!v) return false;
      const t = findTest(_cat, i.test_name);
      return t && t.result_type !== 'text' && flagFor(t, v, _activeOrder.patients?.gender, _activeOrder.patients?.age).note === 'not a number';
    });
    if (bad.length) {
      _alert('error', 'Not a number: ' + bad.map(i => `${i.test_name} (${_val(i) || _stored[i.id]?.v})`).join(', ') + ' — correct it before releasing (or set the test to Text in the lab catalogue).');
      return;
    }
  }
  // Session 404 (§819, Q2): the DLC parts -- every part a whole number 0-100; the release needs a total of exactly 100
  const partSaves = [];
  for (const i of _activeItems.filter(x => _partsOf(x) && (x.authorisation_status || 'pending') === 'pending')) {
    const ps = _partsOf(i), vals = {};
    ps.forEach(pp => { vals[pp.code] = document.getElementById(`dlc-${i.id}-${pp.code}`)?.value?.trim() || ''; });
    const changed = ps.some(pp => String(_partVals[i.id]?.[pp.code] ?? '') !== vals[pp.code]);
    if (!changed && !(releasing && _stored[i.id]?.v)) continue;
    if (!Object.values(vals).some(v => v !== '')) continue;
    const pc = partsCheck(ps, vals);
    if (pc.missing.length || pc.bad.length) {
      _alert('error', `${i.test_name}: ${pc.missing.length ? 'enter ' + pc.missing.join(', ') : ''}${pc.missing.length && pc.bad.length ? '; ' : ''}${pc.bad.length ? pc.bad.join(', ') + ' must be a whole number from 0 to 100' : ''}.`);
      return;
    }
    if (releasing && pc.total !== 100) { _alert('error', `${i.test_name}: the parts total ${pc.total}, not 100 — correct them before releasing.`); return; }
    if (changed) partSaves.push({ item: i, vals });
    if (releasing && !toVerify.includes(i)) toVerify.push(i);
  }
  // Session 404 (§671, Q3): an impossible number is refused; an unusual one needs the "value re-checked" tick (the server checks both)
  const toTick = [];
  for (const i of _activeItems.filter(x => !_partsOf(x) && (x.authorisation_status || 'pending') === 'pending')) {
    const v = _val(i) || _stored[i.id]?.v;
    if (!v) continue;
    const vc = valueCheck(_testOf(i), v);
    if (vc === 'impossible') { _alert('error', `${i.test_name} = ${v} is impossible (${limitsText(_testOf(i))}) — check for a typing or unit error.`); return; }
    if (vc === 'unusual' && !_rechecked.has(i.id + '|' + String(v).trim())) {
      if (document.getElementById(`rck-${i.id}`)?.checked) toTick.push({ item: i, value: String(v).trim() });
      else if (releasing) { _alert('error', `${i.test_name} = ${v} is unusual — tick "value re-checked" before releasing.`); return; }
    }
  }
  if (!updates.length && !partSaves.length && !toTick.length && !Object.keys(orderUpdate).length && !toVerify.length) {
    _alert('info', 'Nothing to save -- no result changed.');
    return;
  }

  for (const u of updates) {
    const { data: iData, error: iErr } = await supabase.from('lab_order_items').update(u).eq('id', u.id)
      .select('id, flag, is_abnormal, is_critical, range_used, reference_range, result_unit');
    if (iErr || !iData?.length) { _alert('error', safeErrorMessage(iErr, 'Could not save the result for ' + (_activeItems.find(i => i.id === u.id)?.test_name || 'a test') + '.')); return; }
    const it = _activeItems.find(i => i.id === u.id);
    if (it) { Object.assign(it, iData[0]); delete it._preview_critical; }   // the server's flag
  }
  // Session 404: the DLC parts (the server writes the result from them), then the "value re-checked" ticks for the saved values
  for (const ps of partSaves) {
    const { data: pd, error: pErr } = await supabase.rpc('save_lab_components', { p_item: ps.item.id, p_parts: ps.vals });
    if (pErr || !pd) { _alert('error', safeErrorMessage(pErr, 'Could not save the parts of ' + ps.item.test_name + '.')); return; }
    ps.item.result_value = pd.result_value; _stored[ps.item.id] = { ..._stored[ps.item.id], v: pd.result_value };
    _partVals[ps.item.id] = { ...ps.vals };
    const hv = document.getElementById(`val-${ps.item.id}`); if (hv) hv.value = pd.result_value;
  }
  for (const tk of toTick) {
    const { data: td, error: tErr } = await supabase.rpc('mark_lab_value_rechecked', { p_item: tk.item.id, p_value: tk.value });
    if (tErr || !td) { _alert('error', safeErrorMessage(tErr, 'Could not record "value re-checked" for ' + tk.item.test_name + '.')); return; }
    _rechecked.add(tk.item.id + '|' + tk.value);
  }

  // Update order status
  // Note: lab_orders has no report_released_at/by columns -- status='completed' below is
  // sufficient for this page's own needs. Deliberately NOT reusing authorised_at/authorised_by
  // (those belong to lab-nabl.html's NABL sign-off workflow, which checks authorised_at IS NULL
  // before setting it -- writing it here would misattribute the NABL authorisation to whoever
  // clicked Release Report on this page, not the actual pathologist who signed off).
  // §261: only the order fields that differ are sent, and the answer must name the row (0 rows = refused, never "saved")
  if (Object.keys(orderUpdate).length) {
    const { data: oData, error } = await supabase.from('lab_orders').update(orderUpdate).eq('id', _activeOrder.id).select('id');
    if (error || !oData?.length) { _alert('error', safeErrorMessage(error, 'Could not update lab order.')); return; }
  }

  // B2: on release every pending result WITH a value becomes Tech Verified (a separate step -- the server refuses a value change and a
  // status change in one update); a result with no value stays pending and is listed; every answer is checked (no false "saved")
  let unverified = [];
  if (releasing) {
    const withValue = toVerify;
    unverified = _activeItems.filter(i => (i.authorisation_status || 'pending') === 'pending' && !(_val(i) || _stored[i.id]?.v)).map(i => i.test_name);
    for (const i of withValue) {
      const { data: vd, error: vErr } = await supabase.from('lab_order_items').update({ authorisation_status: 'tech_verified' }).eq('id', i.id).select('id');
      if (vErr || !vd?.length) { _alert('error', safeErrorMessage(vErr, 'The report was released, but ' + i.test_name + ' could not be marked Tech Verified.')); await loadOrders(); return; }
    }
    _backToPending = new Set();
  }

  // §261: the follow-ups of a release (doctor alert, ABDM care context, IPD lab charges) run only when this click really released
  // something -- the order moved to completed, or a result was saved / verified -- never for an order field edit alone
  const realRelease = status === 'completed' && (orderUpdate.status === 'completed' || updates.length > 0 || toVerify.length > 0);

  // Fire critical alerts to ordering doctor
  const criticals = _activeItems.filter(i => i.is_critical && i.result_value);
  if (criticals.length && realRelease && _activeOrder.ordered_by) {   // a walk-in has no ordering doctor (Session 363)
    await supabase.from('doctor_alerts').insert({
      tenant_id:    tenantId,
      doctor_id:    _activeOrder.ordered_by,
      visit_id:     _activeOrder.visit_id,
      patient_name: _activeOrder.patients?.name || '—',
      message:      `⚠ CRITICAL LAB VALUES — ${criticals.map(c => c.test_name+': '+c.result_value).join('; ')}`,
      is_read:      false,
    });
  }

  // ABDM M2 — create care context for DiagnosticReport FHIR type (fire-and-forget)
  // 5 Sep 2026 (Session 197) — dropped the abha_number gate entirely, matching the
  // pattern already established for Prescription/Invoice contexts (doctor.js/
  // dispensaryPOS.js): create_care_context's own abha_address fallback chain
  // (visit -> patient -> derived-from-number -> null) already handles a fully-
  // absent ABHA identifier correctly server-side, so there was never a real reason
  // to gate the call itself on having a number specifically.
  if (realRelease) {
    _abdmCareContextLabReport(_activeOrder).catch(() => {});
  }

  // Session 297 -- an IPD order (doctor.html's IPD Orders panel) is charged to the stay once its report is released.
  // Session 386b-2a (§539): the server posts the lines (stage_ipd_lab_charges) and the answer is SHOWN -- a test with no price
  // is named in a red message (billing has been alerted; the bill waits for it), never only in the console.
  let billingMsg = null;
  if (realRelease && _activeOrder.ipd_admission_id) {
    const staged = await stageIpdLabCharges({ supabase, labOrderId: _activeOrder.id, items: _activeItems });
    if (staged.error) {
      billingMsg = ['error', safeErrorMessage(staged.error, 'The report was released, but the lab charges could not be sent to the IPD bill.')];
    } else if (staged.unpriced.length) {
      billingMsg = ['warning', 'Report released. No price set for: ' + staged.unpriced.join(', ') + ' — billing has been alerted; the bill waits for it.'
        + (staged.charged ? ' Charged: ' + staged.charged + ' line' + (staged.charged === 1 ? '' : 's') + '.' : '')];
    } else if (staged.charged) {
      billingMsg = ['success', 'Lab charges sent to the IPD bill: ' + staged.charged + ' line' + (staged.charged === 1 ? '' : 's') + ' charged.'];
    } else if (staged.already) {
      billingMsg = ['info', 'Lab charges for this order are already on the IPD bill.'];
    }
  }

  _alert('success', releasing
    ? 'Report released and Tech Verified -- awaiting the pathologist / lab in-charge sign-off.' + (criticals.length ? ' Doctor notified of critical values.' : '') + (unverified.length ? ' No result yet (still pending): ' + unverified.join(', ') + '.' : '')
    : status === 'completed' ? 'Results saved.' : 'Results saved as in-progress.');
  // Session 386b-2c (§584): a release with an unpriced test = success + an AMBER note that stays until closed (a staging error stays red)
  if (billingMsg) { if (billingMsg[0] === 'warning') notify(billingMsg[1], 'warning', { timeout: 0 }); else _alert(billingMsg[0], billingMsg[1]); }
  await loadOrders();
  if (_activeOrder) selectOrder(_activeOrder.id);
};

// ── ABDM M2 — Care context: DiagnosticReport (fire-and-forget) ───────
// Merges DiagnosticReport into existing VISIT-{id} care context if order is
// linked to a visit. Standalone lab orders (no visit_id) get their own LAB-{id} CC.
// 5 Sep 2026 (Session 197) — real bug found in review: display used an em-dash
// ("—"), the exact same ABDM-9999 "Invalid display" bug Session 183 already found
// and fixed in dispensaryPOS.js/ipd.js — plain hyphen only. For the common
// visit-linked case this was likely masked (create_care_context's UPDATE branch
// never touches display on an already-existing row, so it only ever bit a
// standalone LAB-<id> context's first creation); fixed here too for consistency.
// Also now passes abha_address alongside abha_number, matching the same fix.
//
// Standalone case also gained its own generate_link_token push (previously
// missing entirely, for every patient regardless of ABHA type) — LAB-<id> is a
// genuinely NEW ref, same as dispensaryPOS.js's/ipd.js's BILL-<id> Invoice
// contexts, so it needs its own push or it sits linked=false forever, only ever
// reachable via a patient's own discover/pull.
//
// 6 Sep 2026 (Session 198) — real bug found live: the visit-linked case turned out
// to need this too, for a different reason than "already linked". ABDM's
// on_carecontext payload declares hiType per entry, and reception.js's registration
// -time push for VISIT-<id> only ever declares hiType:'OPConsultation' — ABDM's
// Gateway was never told this ref would also carry DiagnosticReport, even though our
// own local care_contexts.hi_types row merges it in fine. Confirmed live: a
// single-hiType ref (Invoice) auto-fetched into the PHR app within ~16 minutes with
// zero manual action; this exact VISIT-<id> ref (3 real hi_types locally, only
// OPConsultation ever declared to ABDM) never auto-fetched at all, even after ~2
// hours. Re-declaring here — same "reused" cached-token path reception.js's own
// repeat calls already use safely — is what actually gets DiagnosticReport announced
// to ABDM for the first time.
async function _abdmCareContextLabReport(order) {
  if (!abdmOn()) return;   // Session 379a
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const ABDM_HIP_FN = 'https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/abdm-hip';
    const h       = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const pt      = order.patients;
    const visitId = order.visit_id;
    const ccRef   = visitId ? `VISIT-${visitId}` : `LAB-${order.id}`;
    const dateStr = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day:'2-digit', month:'short', year:'numeric' });
    const display = visitId ? `OPD Visit - ${dateStr}` : `Lab Report - ${dateStr}`;
    const ccRes = await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({
        action: 'create_care_context', patient_id: pt.id,
        visit_id: visitId ?? null, care_context_ref: ccRef,
        display, hi_types: ['DiagnosticReport'],
        abha_number: pt.abha_number, abha_address: pt.abha_address,
      }),
    });
    // 6 Sep 2026 (Session 198 follow-up #2) — same read-back fix as doctor.js/
    // dispensaryPOS.js: the visit-linked branch reuses VISIT-<id>, which can also pick
    // up a server-side WellnessRecord merge (abdm-hip's vitals check) that a hardcoded
    // ['DiagnosticReport'] declaration would silently never tell ABDM about.
    const ccData = await ccRes.json().catch(() => ({}));
    const realHiTypes = ccData?.hi_types?.length ? ccData.hi_types : ['DiagnosticReport'];
    if (pt.abha_number || pt.abha_address) {
      await fetch(ABDM_HIP_FN, {
        method: 'POST', headers: h,
        body: JSON.stringify({
          action: 'generate_link_token', patient_id: pt.id,
          abha_number: pt.abha_number, abha_address: pt.abha_address,
          care_contexts: realHiTypes.map(t => ({ referenceNumber: ccRef, display, hiType: t })),
        }),
      });
    }
  } catch (e) { console.warn('[ABDM] lab care context failed:', e.message); }
}

// ── Print ─────────────────────────────────────────────────────────────────────
// Session 363 (§263 b, owner Q9): the lab report is numbered by the SERVER (record_document_print('lab_report') -> ORIGINAL /
// DUPLICATE COPY · No. N, the same marking in the header and the footer); it fails closed when that cannot be recorded. Each result's
// signer is printed with the qualification / registration number from VERIFIED credentials only (get_lab_report_signers) and the
// sign-off date / time; a walk-in prints "Referred by: Self" (or the outside doctor). §267: a result back at pending is never printed
// with its value. Built from DOM nodes + textContent only.
const _dt = iso => iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
function _el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => { if (v !== null && v !== undefined) e.setAttribute(k, v); });
  kids.flat().forEach(k => { if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : String(k)); });
  return e;
}
function referralText(o, sig) {
  const r = sig || o || {};
  if (!(r.walk_in ?? o?.walk_in)) return null;
  const type = r.referral_type ?? o?.referral_type;
  if (type === 'self') return 'Self';
  const name = r.referred_by_name ?? o?.referred_by_name;
  const reg = r.referred_by_reg_no ?? o?.referred_by_reg_no;
  return name ? `${name}${reg ? ', Reg. No. ' + reg : ''} (outside)` : '—';
}
window.printReport = async function() {
  if (!_activeOrder) return;
  const o = _activeOrder;
  const rec = await supabase.rpc('record_document_print', { p_doc_type: 'lab_report', p_doc_id: o.id });
  if (rec.error || !rec.data) { _alert('error', safeErrorMessage(rec.error, 'Could not record this print -- the report was not printed. Please try again.')); return; }
  const sigRes = await supabase.rpc('get_lab_report_signers', { p_order: o.id });
  if (sigRes.error || !sigRes.data) { _alert('error', safeErrorMessage(sigRes.error, 'Could not load the report signatories -- the report was not printed.')); return; }
  const sig = sigRes.data;
  const copyNo = Number(rec.data.print_no) || 1;
  const copyText = rec.data.copy === 'ORIGINAL' ? 'Original' : `DUPLICATE COPY · No. ${copyNo}`;

  const aiText  = document.getElementById('lab-ayurveda').value.trim();
  const sigId   = document.getElementById('lab-signed-by').value;
  const sigName = sigId ? (staffName(_signatories.find(p => p.id === sigId)?.full_name) || '—') : '—';
  document.getElementById('ph-ayurveda').textContent         = aiText || '(Not entered)';
  document.getElementById('ph-ayurveda-wrap').style.display  = aiText ? 'block' : 'none';
  document.getElementById('ph-signatory').textContent        = sigName;
  const ref = referralText(o, sig);
  document.getElementById('ph-doctor-lbl').textContent = ref ? 'Referred by:' : 'Ordered by:';
  document.getElementById('ph-doctor').textContent = ref || `Dr. ${staffName(o.profiles?.full_name) || '—'}`;
  const top = document.getElementById('print-header').cloneNode(true);
  top.removeAttribute('id');
  top.style.display = 'block';
  const tail = [...top.children].slice(2);          // the Ayurvedic interpretation + its signatory (NCISM §43(4))
  tail.forEach(c => c.remove());
  const interp = _el('div', null, ...tail);
  const strip = () => _el('div', { class: 'lab-copy-strip', style: 'text-align:right;font-size:11px;font-weight:700;letter-spacing:.4px;margin:4px 0 8px;color:' + (copyNo > 1 ? '#7a1a1a' : '#1a4a2e') }, copyText);
  const parts = [top, strip()];
  const crit = document.getElementById('critical-banner');
  if (crit.classList.contains('show')) parts.push(crit);
  if (anyAwaitingSignOff(_activeItems, o)) {
    parts.push(_el('div', { class: 'lab-provisional', style: 'background:#fdf3e2;color:#7a4a00;border:2px solid #c9902a;border-radius:8px;padding:8px 14px;margin-bottom:12px;font-size:12px;font-weight:600' },
      _el('div', { style: 'font-size:14px;font-weight:800;letter-spacing:.5px' }, PROVISIONAL_REPORT),
      _el('div', null, '⏳ ' + AWAITING_SIGNOFF + ' — not yet authorised by the pathologist / lab in-charge.')));
  }
  // the results, by section
  const bySec = {};
  _activeItems.forEach(i => { (bySec[i.test_category || 'other'] ||= []).push(i); });
  const th = t => _el('th', { style: 'text-align:left;border-bottom:1.5px solid #1a4a2e;padding:4px 6px;font-size:11px' }, t);
  const td = (t, st = '') => _el('td', { style: 'border-bottom:1px solid #ddd;padding:4px 6px;font-size:11.5px;vertical-align:top;' + st }, t);
  const results = _el('div', { class: 'lab-print-results' });
  Object.entries(bySec).forEach(([sec, items]) => {
    results.append(_el('div', { style: 'font-weight:700;color:#1a4a2e;font-size:12px;margin:10px 0 4px;text-transform:uppercase;letter-spacing:.4px' }, SECTION_LABELS[sec] || CAT_LABELS[sec] || sec));
    results.append(_el('table', { style: 'width:100%;border-collapse:collapse' },
      _el('thead', null, _el('tr', null, th('Test'), th('Result'), th('Unit'), th('Flag'), th('Reference range'))),
      _el('tbody', null, items.map(i => {
        const hidden = hiddenValueText(i, o);
        const f = hidden ? { text: '', note: '', cls: 'none' } : itemFlag(i);
        const isCrit = f.cls === 'critical', isAbn = f.cls === 'abnormal';
        return _el('tr', { 'data-test': i.test_name }, td(i.test_name),
          td(hidden || i.result_value || '—', hidden ? 'font-style:italic;color:#6b7280' : 'font-weight:700;' + (isCrit ? 'color:#a01a1a' : isAbn ? 'color:#7a5c00' : '')),
          td(hidden ? '' : (i.result_unit || i.range_used?.unit || '')),
          td(f.text === '—' ? '' : f.text, isCrit ? 'color:#a01a1a;font-weight:700' : isAbn ? 'color:#7a5c00;font-weight:600' : ''),
          td(itemRangeText(i) + (f.note ? ` (${f.note})` : '')));
      }))));
  });
  parts.push(results);
  if (aiText) parts.push(interp);
  // the signatory block: every signer once, with VERIFIED credentials only, and when they signed
  const signers = new Map();
  (sig.items || []).forEach(it => {
    if (!it.signer || !it.authorised_at) return;
    const cur = signers.get(it.signer.name);
    if (!cur || new Date(it.authorised_at) > new Date(cur.at)) signers.set(it.signer.name, { ...it.signer, at: it.authorised_at });
  });
  const techs = [...new Set((sig.items || []).map(it => it.entered_by).filter(Boolean))];
  const block = _el('div', { class: 'lab-signatories', style: 'display:flex;flex-wrap:wrap;gap:18px;justify-content:flex-end;margin-top:14px;border-top:1px dashed #ccc;padding-top:10px;font-size:11px' });
  if (techs.length) block.append(_el('div', { style: 'min-width:180px' }, _el('div', { style: 'height:30px' }), _el('div', { style: 'font-weight:600' }, techs.map(staffName).join(', ')),
    _el('div', { style: 'color:#666' }, 'Laboratory technician (results entered)')));
  if (!signers.size) block.append(_el('div', { class: 'lab-signer-none', style: 'min-width:220px;color:#7a4a00;font-weight:600' }, 'Not yet signed off by the pathologist / lab in-charge'));
  signers.forEach(sg => block.append(_el('div', { class: 'lab-signer', style: 'min-width:220px;text-align:right' },
    _el('div', { style: 'height:30px;border-bottom:1px solid #333' }),
    _el('div', { style: 'font-weight:700;color:#1a4a2e;margin-top:3px' }, staffName(sg.name)),
    sg.credentials_verified
      ? [sg.qualification ? _el('div', null, sg.qualification) : null,
         sg.registration_number ? _el('div', null, 'Reg. No. ' + sg.registration_number + (sg.registration_council ? ' — ' + sg.registration_council : '')) : null]
      : _el('div', { style: 'color:#6b7280' }, '(credentials not verified)'),
    _el('div', { style: 'color:#666' }, 'Authorised signatory — signed off ' + _dt(sg.at)))));
  parts.push(block);
  parts.push(strip());   // the footer carries the SAME copy marking as the header
  const ptName = document.getElementById('ph-pt').textContent;
  printDocument(parts, { title: `Lab Report — ${ptName}` });
  document.getElementById('ph-ayurveda-wrap').style.display  = 'none';
};

// ── Helpers ───────────────────────────────────────────────────────────────────
function _fmtDate(d) { if (!d) return '—'; return new Date(d+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); } // ist-ok: local calendar date, same day everywhere
function _esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function _alert(type, msg) { notify(msg, type); }   // Session 323: shared top-layer notify()

// ── Module tabs ───────────────────────────────────────────────────────────────
window.switchModule = function(mod, el) {
  document.querySelectorAll('.module-tab').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  _showModule(mod);
  if (mod === 'imaging')  { loadImagingOrders(); }
  if (mod === 'aerb')     { document.getElementById('aerb-month').value = istMonthStr(); loadAerbLog(); }
  if (mod === 'pcpndt')   { document.getElementById('pcpndt-month').value = istMonthStr(); loadPcpndtLog(); }
  if (mod === 'released') { _initReleased(); }
};
function _showModule(mod) {
  ['pathology','imaging','aerb','pcpndt','catalogue','released'].forEach(m => {
    const t = document.getElementById('tab-'+m);
    if (t) t.hidden = m !== mod;
  });
  document.querySelectorAll('.module-tab').forEach(b => b.classList.toggle('active', b.dataset.onclickA0 === mod));
}

// ── Session 386b-2c: Completed / Released ───────────────────────────────────────
// diagnostic_reports_search (SECURITY INVOKER: only what this account may already read); a UHID searches every date. "Open" shows the
// report in its own tab (read-only once released) -- print / reprint from there (numbered by the server).
let _relInit = false;
function _initReleased() {
  if (_relInit) return;
  _relInit = true;
  const today = todayLocalStr();
  const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() - 30);
  document.getElementById('rel-to').value = today;
  document.getElementById('rel-from').value = localDateStr(d);
  document.getElementById('rel-q').addEventListener('keydown', e => { if (e.key === 'Enter') window.searchReleased(); });
}
window.releasedKindChanged = function() {
  document.getElementById('rel-mod-wrap').hidden = document.getElementById('rel-kind').value !== 'imaging';
  document.getElementById('rel-tbody').replaceChildren();
  document.getElementById('rel-count').textContent = '';
};
window.searchReleased = async function() {
  const kind = document.getElementById('rel-kind').value;
  const { data, error } = await supabase.rpc('diagnostic_reports_search', {
    p_kind: kind, p_query: document.getElementById('rel-q').value.trim(),
    p_from: document.getElementById('rel-from').value || null, p_to: document.getElementById('rel-to').value || null,
    p_modality: kind === 'imaging' ? (document.getElementById('rel-modality').value || null) : null,
  });
  const tb = document.getElementById('rel-tbody');
  tb.replaceChildren();
  if (error) { _alert('error', safeErrorMessage(error, 'Could not search the released reports.')); return; }
  const rows = Array.isArray(data) ? data : [];
  document.getElementById('rel-count').textContent = rows.length + (rows.length === 200 ? '+ (narrow the search)' : '') + ' found';
  if (!rows.length) {
    tb.append(_el('tr', null, _el('td', { colspan: '6', style: 'color:var(--text-muted);text-align:center;padding:16px' }, 'No released report found.')));
    return;
  }
  rows.forEach(r => {
    const report = kind === 'lab' ? (r.tests || '—') + (r.signed ? '' : ' · ' + AWAITING_SIGNOFF)
                                  : (MOD_LABEL[r.modality] || r.modality) + ' — ' + (r.study_name || '') + (r.outside ? ' (outside)' : '');
    const by = kind === 'lab' ? _dt(r.released_at) : [r.reported_by, _dt(r.released_at)].filter(Boolean).join(' · ');
    const btn = _el('button', { class: 'btn btn-secondary btn-sm rel-open', type: 'button', 'data-onclick': 'openReleased', 'data-onclick-a0': kind, 'data-onclick-a1': r.id }, 'Open');
    tb.append(_el('tr', null, _el('td', null, _fmtDate(r.order_date)), _el('td', null, r.patient_name || '—'), _el('td', null, r.uhid || '—'),
      _el('td', null, report), _el('td', null, by || '—'), _el('td', null, btn)));
  });
};
window.openReleased = async function(kind, id) {
  if (kind === 'lab') {
    const { data, error } = await supabase.from('lab_orders')
      .select(`*, visits(patients(id,name,age,gender,phone,abha_number,abha_address)), profiles!ordered_by(full_name), lab_order_items(id,test_name,test_category,panel_label,result_value,is_abnormal,is_critical)`)
      .eq('id', id).maybeSingle();
    if (error || !data) { _alert('error', safeErrorMessage(error, 'Could not open this report.')); return; }
    const o = { ...data, patients: data.visits?.patients || null };
    _orders = [o, ..._orders.filter(x => x.id !== id)];
    _showModule('pathology');
    await window.selectOrder(id);
  } else {
    const { data, error } = await supabase.from('imaging_orders')
      .select('*, patients(name,age,gender,phone,abha_number), profiles!ordered_by(full_name)').eq('id', id).maybeSingle();
    if (error || !data) { _alert('error', safeErrorMessage(error, 'Could not open this report.')); return; }
    _imgOrders = [data, ..._imgOrders.filter(x => x.id !== id)];
    _showModule('imaging');
    window.selectImgOrder(id);
  }
};

// ── Imaging catalog ───────────────────────────────────────────────────────────
const IMG_STUDIES = {
  xray:   ['X-Ray Chest (PA view)','X-Ray Chest (AP view)','X-Ray Abdomen (Erect)','X-Ray Abdomen (Supine)','X-Ray Spine (Cervical)','X-Ray Spine (Lumbar)','X-Ray Pelvis','X-Ray Knee (AP/Lateral)','X-Ray Shoulder','X-Ray Wrist / Hand','X-Ray Ankle / Foot','X-Ray Skull','X-Ray (Other — specify)'],
  usg:    ['USG Abdomen & Pelvis','USG Abdomen Only','USG Pelvis Only','USG Obstetric (Dating)','USG Obstetric (Anomaly Scan)','USG Obstetric (Growth Scan)','USG Neck (Thyroid)','USG Breast','USG Scrotum','USG Soft Tissue (specify)','USG Doppler — Carotid','USG Doppler — Venous Limbs','USG Doppler — Arterial Limbs'],
  ecg:    ['ECG 12-Lead (Resting)','ECG 12-Lead (Post-exercise)'],
  echo:   ['2D Echocardiography','Colour Doppler Echo','Stress Echo'],
  doppler:['Doppler — Carotid Arteries','Doppler — Peripheral Arteries','Doppler — Peripheral Veins','Doppler — Renal Arteries'],
  mri:    ['MRI Brain','MRI Spine (Cervical)','MRI Spine (Lumbar)','MRI Knee','MRI Shoulder','MRI Abdomen','MRI Pelvis','MRI Other (specify)'],
  ct:     ['CT Brain (Plain)','CT Brain (Contrast)','CT Chest','CT Abdomen (Plain)','CT Abdomen (Contrast)','CT Pelvis','CT KUB','CT Other (specify)'],
  outside:['Outside — Lab Tests (specify)','Outside — MRI','Outside — CT Scan','Outside — PET Scan','Outside — Nuclear Medicine','Outside — Other (specify)'],
};
const MOD_LABEL = { xray:'X-Ray', usg:'USG', ecg:'ECG', echo:'ECHO', doppler:'Doppler', mri:'MRI', ct:'CT', outside:'Outside' };

// ── Imaging order queue ───────────────────────────────────────────────────────
let _imgOrders     = [];
let _activeImgOrder= null;
let _imgFilter     = 'all';

async function loadImagingOrders() {
  const date = getViewDate();
  const { data, error } = await supabase
    .from('imaging_orders')
    .select('*, patients(name,age,gender,phone,abha_number), profiles!ordered_by(full_name)')
    .eq('tenant_id', tenantId)
    // Session 295 -- a "before next visit" order joins a day's list on the day it is
    // actually performed; until then it sits in "Advised for next visit" below. Reports
    // recorded from an outside centre at a follow-up (outside_entered_at) aren't
    // radiology work at all.
    .or(`and(due_timing.eq.today,order_date.eq.${date}),and(due_timing.eq.next_visit,performed_date.eq.${date})`)
    .is('outside_entered_at', null)
    .order('priority', { ascending: false })
    .order('created_at');
  if (error) { _alert('error', safeErrorMessage(error, 'Could not load imaging orders.')); return; }
  _imgOrders = (data || []).sort((a,b)=>({stat:0,urgent:1,routine:2}[a.priority]||2)-({stat:0,urgent:1,routine:2}[b.priority]||2));
  renderImgQueue();
  updateImgStats();
  loadAdvisedImaging();
}

// Session 295 -- open "before next visit" imaging, any order date. Clicking one opens it
// in the normal report panel so the radiographer can perform it today.
let _imgAdvised = [];
async function loadAdvisedImaging() {
  const { data, error } = await supabase.from('imaging_orders')
    .select('*, patients(name,age,gender,phone,abha_number), profiles!ordered_by(full_name)')
    .eq('tenant_id', tenantId).eq('due_timing', 'next_visit').eq('status', 'ordered')
    .is('outside_entered_at', null)
    .is('performed_date', null)
    .order('due_by', { ascending: true, nullsFirst: false });
  const wrap = document.getElementById('img-adv-wrap');
  if (!wrap) return;
  if (error) { console.warn('[lab] advised imaging:', error.message); wrap.hidden = true; return; }
  _imgAdvised = data || [];
  wrap.hidden = !_imgAdvised.length;
  document.getElementById('img-adv-count').textContent = _imgAdvised.length ? `(${_imgAdvised.length})` : '';
  const fmt = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''; // ist-ok: local calendar date, same day everywhere
  const today = todayLocalStr();
  document.getElementById('img-adv-list').innerHTML = _imgAdvised.map(o => {
    const p = o.patients || {};
    const overdue = o.due_by && o.due_by < today;
    return `<button type="button" class="adv-item" data-onclick="openAdvisedImaging" data-onclick-a0="${o.id}">
      <div class="adv-name">${_esc(p.name || '—')} <span style="font-weight:500;color:var(--text-muted)">${_esc(String(p.age ?? ''))}${p.gender ? '/' + _esc(String(p.gender).charAt(0).toUpperCase()) : ''}</span></div>
      <div class="adv-meta">Advised ${fmt(o.order_date)}${o.profiles?.full_name ? ' by ' + _esc(o.profiles.full_name) : ''}${o.due_by ? ` · ${overdue ? '⚠ was due' : 'due by'} ${fmt(o.due_by)}` : ''}</div>
      <div class="adv-tests">📡 ${_esc(MOD_LABEL[o.modality] || o.modality)} — ${_esc(o.study_name || '')}</div>
      <div class="adv-go">▶ Patient is here — open to perform</div>
    </button>`;
  }).join('');
}
window.openAdvisedImaging = function(id) {
  const o = _imgAdvised.find(x => x.id === id);
  if (!o) return;
  if (!_imgOrders.some(x => x.id === id)) _imgOrders.unshift(o);
  window.selectImgOrder(id);
};

function updateImgStats() {
  const stat    = _imgOrders.filter(o=>o.priority==='stat'||o.priority==='urgent').length;
  const ordered = _imgOrders.filter(o=>o.status==='ordered').length;
  const outside = _imgOrders.filter(o=>o.is_outside_referral).length;
  const done    = _imgOrders.filter(o=>o.status==='completed').length;
  const xray    = _imgOrders.filter(o=>o.modality==='xray').length;
  document.getElementById('i-stat').textContent    = stat;
  document.getElementById('i-ordered').textContent = ordered;
  document.getElementById('i-outside').textContent = outside;
  document.getElementById('i-done').textContent    = done;
  document.getElementById('i-xray').textContent    = xray;
  document.getElementById('img-queue-count').textContent = _imgOrders.length + ' orders';
}

function renderImgQueue() {
  const q = document.getElementById('img-q-search').value.toLowerCase();
  const filtered = _imgOrders.filter(o =>
    (_imgFilter==='all'
      || (_imgFilter==='outside' && o.is_outside_referral)
      || o.modality===_imgFilter) &&
    (!q || (o.patients?.name||'').toLowerCase().includes(q))
  );
  const list = document.getElementById('img-queue-list');
  if (!filtered.length) { list.innerHTML='<div class="empty-queue">No imaging orders</div>'; return; }
  // Session 386b-2c (J2): released studies leave the work queue -- a collapsed "Released today" group at the bottom
  const todo = filtered.filter(o => o.status !== 'completed');
  const done = filtered.filter(o => o.status === 'completed');
  const item = o => {
    const isActive = _activeImgOrder?.id === o.id;
    return `<div class="order-item${isActive?' selected':''}" data-onclick="selectImgOrder" data-onclick-a0="${o.id}">
      <div style="display:flex;align-items:center;justify-content:space-between">
        <span class="order-pt-name">${_esc(o.patients?.name||'—')}</span>
        <span class="priority-badge p-${o.priority}">${o.priority.toUpperCase()}</span>
      </div>
      <div class="order-meta">
        <span class="modality-pill mod-${o.modality}" style="margin-right:4px">${MOD_LABEL[o.modality]||o.modality}</span>
        ${o.is_outside_referral?'<span style="font-size:10px;color:#1a4080">🔗 Outside</span>':''}
        ${o.payment_status === 'pending' ? '<span style="font-size:10px;color:#7a4a00;font-weight:700">⏳ Payment due</span>' : o.payment_status === 'waived' ? '<span style="font-size:10px;color:#7a1a1a;font-weight:700">🚨 Urgent — unpaid</span>' : ''}
        · ${{ordered:'Ordered',performed:'Performed',completed:'Report Ready',referred_outside:'Referred Out'}[o.status]||o.status}
      </div>
      <div class="order-tests">${_esc(o.study_name||'')}</div>
    </div>`;
  };
  list.innerHTML = (todo.length ? todo.map(item).join('') : '<div class="empty-queue">Nothing left to do</div>')
    + (done.length ? `<details class="released-today"${done.some(o => o.id === _activeImgOrder?.id) ? ' open' : ''}><summary>✅ Released today (${done.length})</summary>${done.map(item).join('')}</details>` : '');
}

window.setImgFilter = function(el, f) {
  document.querySelectorAll('#tab-imaging .qf-btn').forEach(b=>b.classList.remove('active'));
  el.classList.add('active'); _imgFilter = f; renderImgQueue();
};

window.selectImgOrder = function(id) {
  _activeImgOrder = _imgOrders.find(o=>o.id===id);
  if (!_activeImgOrder) return;
  renderImgDetail();
  renderImgQueue();
};

// ── Imaging result entry ──────────────────────────────────────────────────────
const FINDINGS_TEMPLATES = {
  xray: `<div class="field-row c3">
    <div class="field"><label>X-Ray View</label><select id="xv-view"><option>PA</option><option>AP</option><option>Lateral</option><option>Oblique</option><option>Erect</option><option>Supine</option></select></div>
    <div class="field"><label>kVp (if recorded)</label><input id="xv-kvp" type="text" placeholder="60 kVp"/></div>
    <div class="field"><label>mAs (if recorded)</label><input id="xv-mas" type="text" placeholder="10 mAs"/></div>
  </div>
  <div class="field"><label>Findings</label><textarea id="img-findings" placeholder="Heart size: normal / enlarged&#10;Lung fields: clear / infiltrates / consolidation (which zone?)&#10;Costophrenic angles: sharp / obliterated&#10;Mediastinum: normal / widened&#10;Bones: intact / fracture&#10;Soft tissue / Diaphragm: normal"></textarea></div>`,

  usg: `<div class="field-row c2">
    <div class="field"><label>Indication</label><input id="usg-indication" type="text" placeholder="Abdominal pain, obstetric dating, follow-up…"/></div>
    <div class="field"><label>Is this Obstetric USG?</label><select id="usg-is-obs" data-onchange="togglePcpndtFields" data-onchange-a0="@value"><option value="no">No — Routine abdominal / other</option><option value="yes">Yes — Obstetric / Pelvic</option></select></div>
  </div>
  <div id="usg-pcpndt-block" style="display:none;background:var(--red-light);border:1.5px solid #f5c6c6;border-radius:8px;padding:12px 14px;margin-bottom:12px">
    <div style="font-size:11px;font-weight:700;color:#8b1a1a;margin-bottom:8px">⚠ PCPNDT ACT 1994 — Mandatory Fields for Obstetric USG</div>
    <div class="field-row c2">
      <div class="field"><label>Patient's Husband / Guardian Name</label><input id="usg-husband" type="text"/></div>
      <div class="field"><label>Patient's Address</label><input id="usg-address" type="text"/></div>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-top:8px;padding:8px 12px;background:#fff;border-radius:6px;border:1px solid #f5c6c6">
      <input type="checkbox" id="usg-sex-not-det" checked style="accent-color:#8b1a1a;width:16px;height:16px"/>
      <label for="usg-sex-not-det" style="font-size:12px;font-weight:600;color:#8b1a1a;cursor:pointer">I declare that the sex of the foetus was NOT determined and NOT disclosed during this examination (PCPNDT §6)</label>
    </div>
  </div>
  <div class="field"><label>Findings</label><textarea id="img-findings" placeholder="Liver: normal size and echogenicity&#10;GB: no calculi&#10;CBD: 4mm&#10;Pancreas: normal&#10;Spleen: normal&#10;Kidneys: normal bilateral&#10;Urinary bladder: normal&#10;Uterus / Ovaries (if applicable)…"></textarea></div>`,

  ecg: `<div class="field-row c3">
    <div class="field"><label>Heart Rate (bpm)</label><input id="ecg-hr" type="text" placeholder="72"/></div>
    <div class="field"><label>Rhythm</label><select id="ecg-rhythm"><option>Sinus Rhythm</option><option>Sinus Tachycardia</option><option>Sinus Bradycardia</option><option>AF — Atrial Fibrillation</option><option>Atrial Flutter</option><option>Ventricular Tachycardia</option><option>Other</option></select></div>
    <div class="field"><label>Axis</label><select id="ecg-axis"><option>Normal Axis</option><option>LAD (Left Axis Deviation)</option><option>RAD (Right Axis Deviation)</option></select></div>
  </div>
  <div class="field-row c3">
    <div class="field"><label>PR Interval (ms)</label><input id="ecg-pr" type="text" placeholder="160 ms"/></div>
    <div class="field"><label>QRS Duration (ms)</label><input id="ecg-qrs" type="text" placeholder="80 ms"/></div>
    <div class="field"><label>QTc (ms)</label><input id="ecg-qtc" type="text" placeholder="420 ms"/></div>
  </div>
  <div class="field"><label>ST / T Wave Changes</label><input id="ecg-st" type="text" placeholder="No ST changes / ST elevation in V1-V4 / T-wave inversion…"/></div>
  <div class="field"><label>Findings / Impression</label><textarea id="img-findings" placeholder="Normal sinus rhythm / Sinus tachycardia / LVH / LBBB / RBBB / Ischaemic changes…"></textarea></div>`,

  default: `<div class="field"><label>Findings</label><textarea id="img-findings" placeholder="Describe findings…" style="height:100px"></textarea></div>`,
};

function renderImgDetail() {
  const o = _activeImgOrder;
  if (!o) return;
  document.getElementById('img-no-order-msg').style.display  = 'none';
  document.getElementById('img-active-order').style.display  = 'block';
  document.getElementById('i-pt-name').textContent = o.patients?.name || '—';
  document.getElementById('i-pt-meta').textContent =
    `Age ${o.patients?.age||'—'} · ${(o.patients?.gender||'').charAt(0).toUpperCase()||'—'} · Ordered by: Dr. ${o.profiles?.full_name||'—'} · ${_fmtDate(o.order_date)}`;
  const mb = document.getElementById('i-mod-badge');
  mb.textContent = MOD_LABEL[o.modality]||o.modality;
  mb.className   = `modality-pill mod-${o.modality}`;
  const pb = document.getElementById('i-priority-badge');
  pb.textContent = o.priority.toUpperCase();
  pb.className   = `priority-badge p-${o.priority}`;

  const isOutside  = o.is_outside_referral;
  const isDone     = o.status === 'completed';
  const template   = FINDINGS_TEMPLATES[o.modality] || FINDINGS_TEMPLATES.default;

  let html = '';
  // Performed by section
  html += `<div class="sec-title">Study Performance</div>
  <div class="field-row c3">
    <div class="field"><label>Performed Date</label><input id="ip-date" type="date" value="${o.performed_date||todayLocalStr()}" ${isDone?'readonly style="background:#f5f5f5"':''}></div>
    <div class="field"><label>Operator / Radiographer</label><input id="ip-operator" type="text" value="${_esc(o.operator_name||'')}" placeholder="${(o.modality === 'xray' && !isOutside) ? 'Recorded when the study is saved' : 'Radiographer / Technician'}" ${(isDone || (o.modality === 'xray' && !isOutside)) ? 'readonly class="img-locked"' : ''}></div>
    <div class="field"><label>${isOutside ? 'Reporting doctor (outside centre)' : 'Reported by'}</label><input id="ip-radiologist" type="text" value="${_esc(o.radiologist_name||'')}" placeholder="${isOutside ? 'Outside centre doctor' : 'Recorded when the report is released'}" ${(isDone || !isOutside)?'readonly style="background:#f5f5f5"':''}></div>
  </div>`;

  if (isOutside) {
    html += `<div class="outside-panel show">
      <div style="font-size:11px;font-weight:700;color:#1a4080;margin-bottom:8px">🔗 Outside Referral</div>
      <div class="field-row c2">
        <div class="field"><label>Centre Name</label><input id="ip-centre" type="text" value="${_esc(o.outside_centre_name||'')}" ${isDone?'readonly style="background:#f5f5f5"':''}></div>
        <div class="field"><label>Expected Date</label><input id="ip-exp-date" type="date" value="${o.expected_date||''}" ${isDone?'readonly style="background:#f5f5f5"':''}></div>
      </div>
    </div>`;
  }

  html += `<div class="sec-title">Findings &amp; Report</div>`;
  html += isOutside
    ? `<div class="field"><label>Report / Findings (from outside centre)</label><textarea id="img-findings" style="height:80px" ${isDone?'readonly style="background:#f5f5f5"':''}>${_esc(o.findings||'')}</textarea></div>`
    : template.replace('id="img-findings">', `id="img-findings">${_esc(o.findings||'')}`);

  html += `<div class="field" style="margin-top:10px"><label>Impression / Conclusion</label>
    <textarea id="img-impression" placeholder="Overall impression, clinical correlation…" style="height:60px" ${isDone?'readonly style="background:#f5f5f5"':''}>${_esc(o.impression||'')}</textarea>
  </div>
  <div class="field"><label>Critical / Urgent Finding?</label>
    <select id="img-critical" ${isDone?'disabled':''}>
      <option value="no">No — Routine findings</option>
      <option value="yes" ${o.is_critical?'selected':''}>Yes — Notify treating doctor immediately</option>
    </select>
  </div>`;

  // Session 386b-2a (Q17): the performed button only for the lab / radiology staff (an outside report: anyone who may write);
  // Session 386b-2c (N5): the release button only for those who may RELEASE this study (_canReleaseImaging)
  const canReport = isOutside || _canPerformImaging(o);
  const canRelease = _canReleaseImaging(o);
  if (!isDone && canReport) {
    html += `<div class="no-print" style="margin-top:16px;display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;align-items:center">
      <button class="btn btn-secondary btn-sm" data-onclick="saveImaging" data-onclick-a0="performed">Save as Performed</button>
      ${canRelease ? `<button class="btn btn-sm" style="background:#1a4080;color:#fff" data-onclick="saveImaging" data-onclick-a0="completed">✅ Release Report</button>`
                   : `<span id="img-release-note" style="font-size:12px;color:var(--text-muted,#666)"></span>`}
    </div>`;
  } else if (!isDone) {
    html += `<div class="no-print" id="img-only-note" style="margin-top:16px;font-size:12px;color:var(--text-muted,#666)"></div>`;
  }
  if (isDone) {
    html += `<div class="no-print" id="img-released-by" style="margin-top:14px;font-size:12px;color:var(--text-mid,#3d5a47)"></div>`;
  }

  document.getElementById('img-form-body').innerHTML = html;
  const onlyNote = document.getElementById('img-only-note');
  if (onlyNote) onlyNote.textContent = IMG_ONLY_MSG;
  const relNote = document.getElementById('img-release-note');
  if (relNote) relNote.textContent = IMG_RELEASE_MSG(o);
  const relBy = document.getElementById('img-released-by');
  if (relBy) relBy.textContent = _reportedByText(o);
  // §584: the page's .btn{display:inline-flex} beats the hidden attribute -- hide the header button with display
  const hdrRelease = document.getElementById('i-release-btn');
  if (hdrRelease) hdrRelease.style.display = (isDone || !canRelease) ? 'none' : '';
  // Session 386b-2c (J5b, owner 16 Nov 2026): an in-house X-ray's operator (AERB log) is recorded by the SERVER -- the signed-in person who
  // saves it as performed / releases it; the box is read-only (shown above)
  // Session 386b-2c (J1): a released report, or a reader who cannot write it, sees every box read-only (the server refuses anyway)
  if (isDone || !canReport) _lockImgForm();

  // Pre-fill USG indication if exists
  if (o.modality === 'usg') {
    const usgInd = document.getElementById('usg-indication');
    if (usgInd && o.usg_indication) usgInd.value = o.usg_indication;
  }
}

function _lockImgForm() {
  document.querySelectorAll('#img-form-body input, #img-form-body textarea, #img-form-body select').forEach(el => {
    if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio') el.disabled = true; else el.readOnly = true;
    el.classList.add('img-locked');
  });
}

window.togglePcpndtFields = function(val) {
  const show = val === 'yes';
  const el = document.getElementById('usg-pcpndt-block');
  if (el) el.style.display = show ? 'block' : 'none';
};

window.saveImaging = async function(status) {
  if (!_activeImgOrder) return;
  if (!_activeImgOrder.is_outside_referral && !_canPerformImaging(_activeImgOrder)) { _alert('error', IMG_ONLY_MSG); return; }
  if (status === 'completed' && !_canReleaseImaging(_activeImgOrder)) { _alert('error', IMG_RELEASE_MSG(_activeImgOrder)); return; }
  const findings   = document.getElementById('img-findings')?.value?.trim() || null;
  const impression = document.getElementById('img-impression')?.value?.trim() || null;
  const isCritical = document.getElementById('img-critical')?.value === 'yes';
  const operator   = document.getElementById('ip-operator')?.value?.trim() || null;
  const radiologist= document.getElementById('ip-radiologist')?.value?.trim() || null;
  const perfDate   = document.getElementById('ip-date')?.value || null;

  // Session 386b-2c (§585): never an empty report (the server refuses it too)
  if (status === 'completed' && !findings && !impression) { _alert('error', 'Enter the findings or the impression before releasing the report.'); return; }
  const payload = {
    status, findings, impression,
    performed_date:perfDate,
    is_critical:isCritical,
  };
  // Session 386b-2c (§586): the reporting doctor of an in-house study is recorded by the server at release; only an outside report
  // carries the outside centre's doctor typed here
  if (_activeImgOrder.is_outside_referral) payload.radiologist_name = radiologist;
  // J5b: an in-house X-ray's operator is the server's record (never sent); any other study keeps the typed operator
  if (_activeImgOrder.is_outside_referral || _activeImgOrder.modality !== 'xray') payload.operator_name = operator;

  // X-ray AERB fields
  if (_activeImgOrder.modality === 'xray') {
    payload.xray_view = document.getElementById('xv-view')?.value || null;
    payload.xray_kv   = [document.getElementById('xv-kvp')?.value, document.getElementById('xv-mas')?.value].filter(Boolean).join(' / ') || null;
  }
  // USG PCPNDT fields
  if (_activeImgOrder.modality === 'usg') {
    payload.usg_indication          = document.getElementById('usg-indication')?.value?.trim() || null;
    payload.pcpndt_sex_not_determined= document.getElementById('usg-sex-not-det')?.checked ?? true;
    payload.pcpndt_husband_name     = document.getElementById('usg-husband')?.value?.trim() || null;
    payload.pcpndt_address          = document.getElementById('usg-address')?.value?.trim() || null;
  }
  // (Session 386b-2c: report_released_at / _by are set by the server at release -- never sent)
  if (document.getElementById('ip-exp-date')?.value) {
    payload.expected_date = document.getElementById('ip-exp-date').value;
  }

  const { data: savedRows, error } = await supabase.from('imaging_orders').update(payload).eq('id', _activeImgOrder.id).select('id');
  if (error || !savedRows?.length) { _alert('error', safeErrorMessage(error, 'Could not update imaging order.')); return; }

  // Critical alert → doctor
  if (isCritical && status === 'completed') {
    await supabase.from('doctor_alerts').insert({
      tenant_id:    tenantId,
      doctor_id:    _activeImgOrder.ordered_by,
      visit_id:     _activeImgOrder.visit_id,
      patient_name: _activeImgOrder.patients?.name || '—',
      message:      `⚠ CRITICAL IMAGING — ${_activeImgOrder.study_name}: ${impression||findings||'See report'}`,
      is_read:      false,
    });
  }

  _alert('success', status === 'completed' ? 'Imaging report released.' : 'Saved.');
  await loadImagingOrders();
  if (_activeImgOrder) selectImgOrder(_activeImgOrder.id);
};

// Imaging report = letterhead + patient header + the report form (typed findings frozen to text).
// Session 386b-2c (N6): only a RELEASED report is printed, numbered by the server (record_document_print('imaging_report') ->
// Original / DUPLICATE COPY · No. N, the same marking in the header and the footer); it fails closed when the print cannot be recorded.
function _reportedByText(o) {
  const r = o?.reporter_identity || {};
  const name = staffName(r.name || o?.radiologist_name);
  if (!name) return '';
  const bits = [name];
  if (r.designation) bits.push(DESIG_MAP[r.designation]?.l || String(r.designation).replace(/_/g, ' '));   // plain words (owner, 11 Dec 2026)
  if (r.registration_number) bits.push('Reg. No. ' + r.registration_number + (r.registration_council ? ' — ' + r.registration_council : ''));
  return 'Reported by: ' + bits.join(', ') + (o?.report_released_at ? ' · released ' + _dt(o.report_released_at) : '');
}
window.printImagingReport = async function() {
  const $ = id => document.getElementById(id);
  const o = _activeImgOrder;
  if (!o) return;
  if (o.status !== 'completed') { _alert('error', 'Release the report before printing it.'); return; }
  const rec = await supabase.rpc('record_document_print', { p_doc_type: 'imaging_report', p_doc_id: o.id });
  if (rec.error || !rec.data) { _alert('error', safeErrorMessage(rec.error, 'Could not record this print -- the report was not printed. Please try again.')); return; }
  const copyNo = Number(rec.data.print_no) || 1;
  const copyText = rec.data.copy === 'ORIGINAL' ? 'Original' : `DUPLICATE COPY · No. ${copyNo}`;
  const strip = () => _el('div', { class: 'img-copy-strip', style: 'text-align:right;font-size:11px;font-weight:700;letter-spacing:.4px;margin:4px 0 8px;color:' + (copyNo > 1 ? '#7a1a1a' : '#1a4a2e') }, copyText);
  const reported = _el('div', { class: 'img-reported-by', style: 'margin-top:14px;border-top:1px dashed #ccc;padding-top:8px;font-size:11.5px;font-weight:600' }, _reportedByText(o) || 'Reported by: —');
  printDocument([docHeader('Imaging Report', $('i-mod-badge').textContent.trim()), strip(),
    document.querySelector('#img-active-order .result-panel-hdr'), $('img-form-body'), reported, strip()],
    { title: `Imaging Report — ${$('i-pt-name').textContent}` });
};

// ── New imaging order from lab page ──────────────────────────────────────────
let _imgPtSearch = null, _imgPtTimer = null;

window.openNewImgOrder = function() {
  updateStudyOptions();
  document.getElementById('ni-pt-name').value = '';
  document.getElementById('ni-indication').value = '';
  document.getElementById('ni-priority').value = 'routine';
  document.getElementById('ni-modality').value = 'xray';
  document.getElementById('ni-outside-fields').style.display = 'none';
  updateStudyOptions();
  document.getElementById('new-img-overlay').style.display = 'flex';
  // Session 386b-2a (§540): the optional fee of the study (the organisation's active radiology fees); charged when completed
  const feeSel = document.getElementById('ni-fee');
  if (feeSel) { feeSel.value = ''; loadFeeSelect(supabase, tenantId, feeSel, ['radiology'], { keep: false }); }
};

window.closeNewImgOrder = function() { document.getElementById('new-img-overlay').style.display = 'none'; };
window._closeNewImgOrderIfBackdrop = function(isTarget) { if (isTarget) closeNewImgOrder(); };

window.updateStudyOptions = function() {
  const mod = document.getElementById('ni-modality')?.value || 'xray';
  const sel = document.getElementById('ni-study');
  if (!sel) return;
  sel.innerHTML = (IMG_STUDIES[mod]||[]).map(s=>`<option value="${s}">${s}</option>`).join('');
  document.getElementById('ni-outside-fields').style.display = mod === 'outside' ? 'block' : 'none';
};

let _imgPtResults = [];

window.searchImgPatient = function(val) {
  clearTimeout(_imgPtTimer);
  if (val.length < 2) { document.getElementById('ni-pt-results').innerHTML=''; return; }
  _imgPtTimer = setTimeout(async () => {
    const { data } = await supabase.from('patients')
      .select('id,name,age,gender,phone')
      .eq('tenant_id',tenantId).or(orIlike(['name', 'phone'], val) || 'id.is.null').limit(5);
    _imgPtResults = data || [];
    document.getElementById('ni-pt-results').innerHTML = _imgPtResults.map(p=>
      `<div data-onclick="selectImgPt" data-onclick-a0="${p.id}" style="padding:5px 8px;cursor:pointer;border-radius:5px;font-size:12px;border:1px solid var(--border);margin-bottom:3px;background:var(--cream)">
        ${_esc(p.name)} · ${p.age||'?'}/${(p.gender||'').charAt(0).toUpperCase()}
      </div>`).join('');
  }, 280);
};

window.selectImgPt = function(id) {
  const p = _imgPtResults.find(r => r.id === id);
  if (!p) return;
  _imgPtSearch = p;
  document.getElementById('ni-pt-name').value = p.name;
  document.getElementById('ni-pt-results').innerHTML = '';
};

window.submitNewImgOrder = async function() {
  const mod  = document.getElementById('ni-modality').value;
  const study= document.getElementById('ni-study').value;
  if (!_imgPtSearch) { alert('Select a patient first.'); return; }
  const { error } = await supabase.from('imaging_orders').insert({
    tenant_id:           tenantId,
    patient_id:          _imgPtSearch.id,
    ordered_by:          userId,
    order_date:          getViewDate(),
    order_time:          istHourMinute().hhmm + ':00',
    modality:            mod,
    study_name:          study,
    priority:            document.getElementById('ni-priority').value,
    clinical_indication: document.getElementById('ni-indication').value.trim() || null,
    is_outside_referral: mod === 'outside',
    outside_centre_name: document.getElementById('ni-centre')?.value?.trim() || null,
    outside_centre_contact:document.getElementById('ni-centre-contact')?.value?.trim() || null,
    referred_date:       mod==='outside' ? document.getElementById('ni-ref-date')?.value || null : null,
    expected_date:       mod==='outside' ? document.getElementById('ni-exp-date')?.value || null : null,
    fee_structure_id:    mod === 'outside' ? null : feeIdOf('ni-fee'),   // Session 386b-2a: an outside study is never charged here
    status:              'ordered',
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not create imaging order.')); return; }
  _alert('success', 'Imaging order created.');
  closeNewImgOrder();
  _imgPtSearch = null;
  loadImagingOrders();
};

// ── AERB Log ──────────────────────────────────────────────────────────────────
let _aerbEntries = [];

window.loadAerbLog = async function loadAerbLog() {
  const month = document.getElementById('aerb-month').value;
  if (!month) return;
  const from = month + '-01', to = monthEndStr(month);

  // From imaging_orders (X-ray only)
  const { data: imgXray } = await supabase.from('imaging_orders')
    .select('*, patients(uhid,name,age,gender,abha_number), profiles!ordered_by(full_name)')
    .eq('tenant_id', tenantId).eq('modality', 'xray')
    .gte('order_date', from).lte('order_date', to).order('order_date');

  // From manual AERB entries
  const { data: manual } = await supabase.from('aerb_log')
    .select('*').eq('tenant_id', tenantId)
    .gte('xray_date', from).lte('xray_date', to).order('xray_date');

  _aerbEntries = [
    ...(imgXray||[]).map(o => ({
      date: o.order_date, pt_name: o.patients?.name||'—',
      age_sex: `${o.patients?.age||'?'}/${(o.patients?.gender||'').charAt(0).toUpperCase()||'?'}`,
      uhid: uhidOf(o.patients), abha: o.patients?.abha_number || null,
      study: o.study_name, view: o.xray_view||'—',
      ordered_by: o.profiles?.full_name||'—',
      operator: o.operator_name||'—',
      kvp: o.xray_kv||'—',
      indication: o.clinical_indication||'—',
      source: 'order',
    })),
    ...(manual||[]).map(m => ({
      date: m.xray_date, pt_name: m.patient_name||'—',
      age_sex: `${m.age||'?'}/${m.sex||'?'}`,
      uhid: m.uhid||'—', study: m.study||'—', view: m.xray_view||'—',
      ordered_by: m.ordered_by||'—', operator: m.operator_name||'—',
      kvp: [m.kvp,m.mas].filter(Boolean).join('/')||'—',
      indication: m.clinical_indication||'—', source: 'manual', raw: m,
    })),
  ].sort((a,b)=>a.date?.localeCompare(b.date));

  document.getElementById('aerb-count').textContent = _aerbEntries.filter(e => !e.raw?.superseded_by).length + ' entries';
  const tbody = document.getElementById('aerb-tbody');
  tbody.innerHTML = _aerbEntries.length ? _aerbEntries.map((e,i)=>`<tr class="${corrRowClass(e.raw)}">
    <td>${i+1}${e.raw ? corrCell('aerb_log', e.raw) : ''}</td><td>${_fmtDate(e.date)}</td><td>${_esc(e.pt_name)}</td><td>${_esc(e.age_sex)}</td>
    <td style="font-size:11px">${_esc(e.uhid)}${e.abha ? `<br><span style="color:var(--text-muted)">ABHA ${_esc(e.abha)}</span>` : ''}</td><td>${_esc(e.study)}${e.view&&e.view!=='—'?' ('+_esc(e.view)+')':''}</td>
    <td>${_esc(e.ordered_by)}</td><td>${_esc(e.operator)}</td><td>${_esc(e.kvp)}</td>
    <td style="font-size:11px">${_esc(e.indication)}</td>
  </tr>`).join('') : `<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--text-muted)">No X-ray entries for this month</td></tr>`;
}

// Register = letterhead (month) + the exposure register table only, A4 landscape.
window.printAerbLog = function() {
  printDocument([docHeader('AERB X-Ray Exposure Register', _monthLabel('aerb-month')), document.querySelector('#tab-aerb .register-wrap')],
    { title: 'AERB X-Ray Register', size: 'A4-landscape' });
};

window.openAerbEntry = function() {
  document.getElementById('ae-date').value = todayLocalStr();
  ['ae-pt-name','ae-age','ae-uhid','ae-study','ae-view','ae-ordered','ae-operator','ae-kvp','ae-mas','ae-indication'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value='';
  });
  document.getElementById('aerb-overlay').style.display = 'flex';
};
window.closeAerbEntry = function() { document.getElementById('aerb-overlay').style.display = 'none'; };
window._closeAerbEntryIfBackdrop = function(isTarget) { if (isTarget) closeAerbEntry(); };

window.saveAerbEntry = async function() {
  const { error } = await supabase.from('aerb_log').insert({
    tenant_id:         tenantId,
    created_by:        userId,
    xray_date:         document.getElementById('ae-date').value,
    patient_name:      document.getElementById('ae-pt-name').value.trim(),
    age:               document.getElementById('ae-age').value.trim() || null,
    sex:               document.getElementById('ae-sex').value,
    uhid:              document.getElementById('ae-uhid').value.trim() || null,
    study:             document.getElementById('ae-study').value.trim(),
    xray_view:         document.getElementById('ae-view').value.trim() || null,
    ordered_by:        document.getElementById('ae-ordered').value.trim() || null,
    operator_name:     document.getElementById('ae-operator').value.trim() || null,
    kvp:               document.getElementById('ae-kvp').value.trim() || null,
    mas:               document.getElementById('ae-mas').value.trim() || null,
    clinical_indication:document.getElementById('ae-indication').value.trim() || null,
  });
  if (error) { _alert('error', safeErrorMessage(error, 'Could not save AERB entry.')); return; }
  _alert('success', 'AERB entry saved.');
  closeAerbEntry();
  loadAerbLog();
};

// ── PCPNDT Register ───────────────────────────────────────────────────────────
window.loadPcpndtLog = async function loadPcpndtLog() {
  const month = document.getElementById('pcpndt-month').value;
  if (!month) return;
  const from = month + '-01', to = monthEndStr(month);
  const { data, error } = await supabase.from('imaging_orders')
    .select('*, patients(name,age,gender), profiles!ordered_by(full_name)')
    .eq('tenant_id', tenantId).eq('modality', 'usg')
    .gte('order_date', from).lte('order_date', to).order('order_date');

  const entries = (data||[]);
  document.getElementById('pcpndt-count').textContent = entries.length + ' entries';
  const tbody = document.getElementById('pcpndt-tbody');
  tbody.innerHTML = entries.length ? entries.map((o,i)=>`<tr>
    <td>${i+1}</td>
    <td>${_fmtDate(o.order_date)}</td>
    <td>${_esc(o.patients?.name||'—')}</td>
    <td>${_esc(String(o.patients?.age??'—'))}</td>
    <td>${_esc(o.pcpndt_husband_name||'—')}</td>
    <td style="font-size:11px">${_esc(o.pcpndt_address||'—')}</td>
    <td style="font-size:11px">${_esc(o.usg_indication||o.clinical_indication||'—')}</td>
    <td>${_esc(o.profiles?.full_name||'—')}</td>
    <td>${_esc(o.radiologist_name||'—')}</td>
    <td style="font-weight:700;color:${o.pcpndt_sex_not_determined===false?'var(--red)':'var(--green-deep)'}">
      ${o.pcpndt_sex_not_determined===false?'⚠ YES — VIOLATION':'Not Determined ✓'}
    </td>
    <td style="font-size:11px">${_esc(o.impression||'—')}</td>
  </tr>`).join('')
  : `<tr><td colspan="11" style="text-align:center;padding:24px;color:var(--text-muted)">No USG entries for this month</td></tr>`;
}

// Register = letterhead (month) + the PCPNDT register table only, A4 landscape.
window.printPcpndtLog = function() {
  printDocument([docHeader('PCPNDT Register — USG / Imaging', _monthLabel('pcpndt-month')), document.querySelector('#tab-pcpndt .register-wrap')],
    { title: 'PCPNDT Register', size: 'A4-landscape' });
};
function _monthLabel(id) {
  const m = document.getElementById(id)?.value;
  return m ? new Date(m + '-01T00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : ''; // ist-ok: local calendar date, same day everywhere
}

// ── Init ──────────────────────────────────────────────────────────────────────
updateDateLabel();
await loadCatalogue();
await loadOrders();
initCatalogueTab({ supabase, tenantId, profile, onChange: loadCatalogue });

if (_isReceptionist) {
  // Reception's Clinical Lab access is Pathology-status-checking only -- Imaging/AERB/
  // PCPNDT are unrelated to front-desk work (AERB/PCPNDT are radiation-safety/PCPNDT-Act
  // registers with their own access expectations independent of this app).
  document.querySelectorAll('.module-tab[data-onclick-a0="imaging"],.module-tab[data-onclick-a0="aerb"],.module-tab[data-onclick-a0="pcpndt"],.module-tab[data-onclick-a0="catalogue"]')
    .forEach(btn => { btn.style.display = 'none'; });
} else {
  await loadSignatories();

  // Add imaging order button to tab-imaging header
  document.getElementById('tab-imaging').querySelector('.panel-hdr').insertAdjacentHTML(
    'beforeend',
    `<button class="btn btn-sm no-print" style="background:rgba(255,255,255,.15);border:1px solid rgba(255,255,255,.4);color:#fff;height:28px;font-size:11px" data-onclick="openNewImgOrder">+ New Order</button>`
  );
}

// Realtime: new orders + status/payment changes from doctor.js or reception.js's
// new Lab Bills panel (Session 126) -- was INSERT-only, so a payment collected at
// reception never cleared the "Payment due" badge here until some unrelated
// action happened to reload the queue.
supabase.channel('lab-orders')
  .on('postgres_changes', { event:'*', schema:'public', table:'lab_orders', filter:`tenant_id=eq.${tenantId}` }, () => loadOrders())
  .subscribe();
supabase.channel('img-orders')
  .on('postgres_changes', { event:'INSERT', schema:'public', table:'imaging_orders', filter:`tenant_id=eq.${tenantId}` }, () => { if(!document.getElementById('tab-imaging').hidden) loadImagingOrders(); })
  .subscribe();
