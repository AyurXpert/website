import { requireAuth, getCurrentProfile, getCurrentTenantId, getCurrentRole, getCurrentSecondaryRole, hasModule } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { renderD3Menu, setD3Count, setD3Active, d3MenuToggle } from '../components/d3Menu.js';
import { supabase } from '../core/db/supabaseClient.js';
import { logAudit } from '../core/auditLogger.js';
import { escapeHtml as _esc } from '../utils/validators.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { todayLocalStr, todayISTStr, istDayStartUTC } from '../utils/dateUtils.js';
import { initCorrections, defineCorrection, corrRowClass, corrCell } from '../modules/registers/corrections.js';
import { uhidOf } from '../utils/uhid.js';
import { genderLetter } from '../utils/gender.js';
import { prescriberLabel } from '../utils/prescriberName.js';
import { notify } from '../components/notify.js';
import { aggregateByMedicine } from '../modules/inventory/stockByMedicine.js';
import { mountVisitsBillsSearch } from '../modules/billing/visitsBillsSearch.js';
import { mountReturnPanel } from '../modules/pharmacy/returnPanel.js';
import { mountReturnsQueue } from '../modules/pharmacy/returnsQueue.js';
import { loadNamasteByCodes, namasteParts } from '../utils/namasteLabel.js';
import { abdmOn } from '../modules/abdm/comingSoon.js';   // Session 379a
import { calcDispenseQty, chosenRxQuantity, boxUnitText, overDispenseText } from '../modules/pharmacy/dispenseQty.js';   // A2d 409a (§813); 409b (§898, §901)

// Session 341: + cashier -- counter (walk-in) sales only (owner decision 1, 5 Oct 2026); the server re-checks every role
await requireAuth(['pharmacist', 'cashier', 'super_admin', 'dept_admin']);
initNavbar();
wireDelegatedEvents();

// Session 308c — relocate the shared print target to a direct child of <body>, once, so the
// print-isolation allowlist (`body.invoice-print > *:not(#print-header)`, dispensaryPOS.html) can
// actually isolate it regardless of how deeply nested it is in the panel structure otherwise.
document.body.appendChild(document.getElementById('print-header'));

const profile  = getCurrentProfile();
const tenantId = getCurrentTenantId();
const userId   = profile.id;
// Session 306 — NDPS entries are never edited or deleted; "Correct" adds a reversing entry.
initCorrections(supabase, tenantId);
defineCorrection('ndps_register', { title: 'NDPS entry', mode: 'reverse', canWrite: true, reload: async () => { await loadNDPSRegister(); await window._ndpsUpdateBalance(); } });
// Session 307 — Schedule H1 register (sql/session307_ndps_h1_e1_flags.sql): corrected by a new entry
defineCorrection('schedule_h1_register', { title: 'H1 register entry', canWrite: true, reload: () => loadH1Register(),
  fields: [ { k:'supply_date', label:'Supply date', type:'date' }, { k:'medicine_name', label:'Drug' },
    { k:'batch_number', label:'Batch no.' }, { k:'quantity', label:'Quantity', type:'number' }, { k:'unit', label:'Unit' },
    { k:'patient_name', label:'Patient name' }, { k:'patient_address', label:'Patient address', full:true },
    { k:'prescriber_name', label:'Prescriber name' }, { k:'prescriber_reg_no', label:'Prescriber reg. no.' },
    { k:'prescriber_address', label:'Prescriber address', full:true }, { k:'notes', label:'Notes', type:'textarea' } ] });
const _ctx     = { tenantId, userId, userName: profile.full_name };
// Session 341 (TODO §135): who may dispense PRESCRIPTIONS (the server's create_pharmacy_sale roles); everyone allowed on
// this page may run a COUNTER sale. A pharmacy-only organisation (no OPD module) has no prescriptions at all, and a
// cashier never dispenses one -- both open straight on the counter sale, with no prescription queue.
const _RX_ROLES    = ['pharmacist', 'super_admin', 'dept_admin'];
const _canRx       = _RX_ROLES.includes(getCurrentRole()) || _RX_ROLES.includes(getCurrentSecondaryRole());
const _counterOnly = !_canRx || !hasModule('opd');
const _tenant  = JSON.parse(sessionStorage.getItem('ayurxpert_tenant') || '{}');

// ── State ─────────────────────────────────────────
let _inventory      = [];
let _activeRxId     = null;
let _activeRx       = null;
let _activeIpdAdmissionId = null;   // set when _activeRx.patient_type === 'ipd' (Session 296)
let _cartItems      = [];    // {medicine_id, name, price, qty, fromRx}
let _filter         = 'opd';   // Part B1: 'opd' | 'ipd' | 'done' | 'register' (older: 'pending' | 'all')
let _rxPayerMap     = {};    // rxId → payer_type (populated during loadQueue)
let _mode           = 'rx';  // Session 341: 'rx' (a prescription from the queue) or 'counter' (a walk-in sale)
let _counterPatient = null;  // Session 341: optional patient of this organisation picked for a counter sale
let _ctrl           = new Map();   // Session 341: medicine_id -> {ndps,h1,h,e1} from ANY stock row (the server's rule)

// ── Date ──────────────────────────────────────────
document.getElementById('q-date').textContent = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata',
  weekday:'long', day:'numeric', month:'long'
});

// ── Helpers ───────────────────────────────────────
// Dispensary Part A1 (owner, 8 Dec 2026): a late answer never lands on the screen. Every async load takes a ticket;
// a newer load of the same kind (or a close / a switch) makes the older ticket stale, and its answer is dropped.
const _seqs = {};
function _ticket(key) { const n = (_seqs[key] = (_seqs[key] || 0) + 1); return () => _seqs[key] === n; }
function _cancelLoads(key) { _seqs[key] = (_seqs[key] || 0) + 1; }
const _RX_BTN = '✓ Dispense & bill (F9)';
const _CS_BTN = '✓ Sell & print bill (F9)';

function _timeAgo(ts) {
  const m = Math.floor((Date.now() - new Date(ts)) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m/60)}h ${m%60}m ago`;
}

// ── Load inventory ────────────────────────────────
let _formularyNames = new Set();
let _lowMeds = new Set();   // Part B2: the medicines at / under their reorder level (the row badge)
let _invRows = [];   // Part A4: the raw batch rows (medicine + batch number -> inventory row) for the register entries

async function loadInventory() {
  const live = _ticket('inventory');
  try {
    const [invRes, fRes] = await Promise.all([
      supabase.from('inventory')
        .select('id, medicine_id, stock_quantity, mrp, cost_price, gst_percent, is_student_batch, is_high_risk, is_lasa, lasa_pair, is_schedule_h, is_schedule_h1, is_schedule_e1, is_ndps, batch_number, expiry_date, inward_date, reorder_level, medicine:medicines(id,name,strength,dosage_form,is_schedule_e1,is_active,pack_size,pack_unit)')
        .eq('tenant_id', tenantId),
      supabase.from('hospital_formulary')
        .select('medicine_name')
        .eq('tenant_id', tenantId)
        .eq('is_active', true),
    ]);
    if (!live()) return;
    _invRows = invRes.data || [];
    // Session 331 real batches: one entry per medicine -- total sellable stock, priced at the batch that
    // sells first (earliest expiry), the same batch create_pharmacy_sale() would take; student batches excluded.
    _inventory = aggregateByMedicine(invRes.data).filter(i => i.medicine?.name);
    // Session 341: a medicine is controlled if ANY of its stock rows is flagged (as create_counter_sale() judges it)
    _ctrl = new Map();
    for (const r of invRes.data || []) {
      const c = _ctrl.get(r.medicine_id) || { ndps: false, h1: false, h: false, e1: !!r.medicine?.is_schedule_e1 };
      c.ndps ||= !!r.is_ndps; c.h1 ||= !!r.is_schedule_h1; c.h ||= !!r.is_schedule_h; c.e1 ||= !!r.is_schedule_e1;
      _ctrl.set(r.medicine_id, c);
    }
    _formularyNames = new Set((fRes.data || []).map(f => f.medicine_name.toLowerCase()));
    _stockSignals(invRes.error ? null : _invRows);
  } catch { if (live()) { _inventory = []; _invRows = []; _stockSignals(null); } }
}

// ── Link a prescribed medicine to this pharmacy's stock ─────────────
// Dispensary Part A2 (owner, 8 Dec 2026): EXACT only. The prescription's own medicine_id wins; else ONE stock item whose
// name equals the prescribed name (case and spaces ignored). No exact match, or more than one, -> the row shows a picker and
// stays unlinked until the pharmacist chooses; a partial ("name contains") match is only ever OFFERED in that picker.
const _norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
function _linkStock(item) {
  if (item.medicine_id) {
    const inv = _inventory.find(i => i.medicine_id === item.medicine_id) || null;
    return { inv, medicine_id: item.medicine_id, candidates: [] };
  }
  const n = _norm(item.medicine_name);
  if (!n) return { inv: null, medicine_id: null, candidates: [] };
  const exact = _inventory.filter(i => _norm(i.medicine.name) === n);
  if (exact.length === 1) return { inv: exact[0], medicine_id: exact[0].medicine_id, candidates: [] };
  // owner hands-on fix 4 (9 Dec 2026): no exact match -> the stock names CLOSEST to the prescribed one, closest first (a typo such as
  // "Yogaraja gugguly" still offers "Yogaraja Guggulu"); never picked for the pharmacist
  const candidates = exact.length ? exact
    : _inventory.map(i => ({ i, sc: _nameScore(n, _norm(i.medicine.name)) })).filter(x => x.sc >= 0.6)
      .sort((a, b) => b.sc - a.sc || a.i.medicine.name.localeCompare(b.i.medicine.name)).slice(0, 8).map(x => x.i);
  return { inv: null, medicine_id: null, candidates, ambiguous: exact.length > 1 };
}
// how close two normalised names are, 0..1: the whole name (edit distance), word by word (each prescribed word of 3+ letters against
// its closest stock word), or one name containing the other
function _lev(a, b) {
  const m = a.length, n = b.length;
  if (!m || !n) return Math.max(m, n);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
const _ratio = (a, b) => 1 - _lev(a, b) / Math.max(a.length, b.length, 1);
function _nameScore(rx, stock) {
  if (!rx || !stock) return 0;
  const whole = _ratio(rx, stock);
  const contains = stock.includes(rx) || rx.includes(stock) ? 0.9 : 0;
  const rw = rx.split(' ').filter(w => w.length >= 3), sw = stock.split(' ').filter(w => w.length >= 3);
  const words = rw.length && sw.length ? rw.reduce((t, w) => t + Math.max(...sw.map(x => _ratio(w, x))), 0) / rw.length : 0;
  return Math.max(whole, contains, words);
}
const _stockLabel = i => [i.medicine.name, i.medicine.strength, i.medicine.dosage_form].filter(Boolean).join(' · ')
  + (i.only_expired ? (i.no_expiry_only ? ' — No expiry — not sellable' : ' — Expired — not sellable') : ` — ₹${i.mrp || 0} · stock ${i.stock_quantity ?? 0}`);   // A2a §814; 406

// ── Load prescription queue ───────────────────────
const _QUEUE_SELECT = `
      id, created_at, status, patient_type, prescriber_display_name, prescriber_identity,
      visit:visits(id, token_number, chief_complaint, doctor_id, opd:opds(name)),
      patient:patients(id, uhid, name, phone, address, abha_number, abha_address),
      items:prescription_items(id, medicine_name, medicine_id, dosage, frequency, duration)
    `;
let _returnedRx = new Map();   // Session 344b: prescription id -> { return_no, returned_at, document_number }
let _qRows = [], _qStart = null, _qFirstDone = false;   // Part B1: the last queue answer (the tabs and the search filter it without a new read)
async function loadQueue() {
  const live = _ticket('queue');   // Part A1: an older queue answer never overwrites a newer one
  const start = new Date(istDayStartUTC(todayISTStr()));   // IST midnight, any device clock (TODO §59)

  const { data, error: qErr } = await supabase
    .from('prescriptions')
    .select(_QUEUE_SELECT)
    .eq('tenant_id', tenantId)
    // Session 127 -- defensive: a trainee doctor never creates a prescriptions
    // row directly in v1 (only a supervising doctor's finalize does, which
    // always defaults to 'finalized'), but gating here too matches the same
    // review_status check already applied to lab_orders for consistency.
    .eq('review_status', 'finalized')
    .gte('created_at', start.toISOString())
    .order('created_at', { ascending: true });

  if (qErr) console.error('pharmacy loadQueue error:', qErr.message, qErr.details, qErr.hint);
  // Session 344b (TODO §143, owner decision 6): a prescription whose bill was returned IN FULL goes back to 'pending' --
  // on any day. The queue lists only today's prescriptions, so the server lists the returned ones
  // (list_returned_prescriptions) and the older ones are added at the top, labelled "Returned — re-dispense".
  const { data: retList, error: retErr } = await supabase.rpc('list_returned_prescriptions');
  if (retErr) console.error('pharmacy returned prescriptions error:', retErr.message);
  _returnedRx = new Map((retErr ? [] : retList || []).map(r => [r.prescription_id, r]));
  const todayIds = new Set((data || []).map(r => r.id));
  const olderIds = [..._returnedRx.keys()].filter(id => !todayIds.has(id));
  let older = [];
  if (olderIds.length) {
    const { data: od, error: odErr } = await supabase.from('prescriptions').select(_QUEUE_SELECT)
      .eq('tenant_id', tenantId).eq('review_status', 'finalized').in('id', olderIds).order('created_at', { ascending: true });
    if (odErr) console.error('pharmacy returned prescriptions load error:', odErr.message);
    older = (od || []).filter(r => r.status !== 'dispensed');
  }
  // Session 401 (TODO §782, owner Q1): the pharmacist reads pharmacy bills only -- the visit's payer type comes from the server
  // (visit_payer_types: the visit's latest non-cancelled non-pharmacy bill, else its Screening visit's; no bill = self pay)
  const rows = [...older, ...(data || [])];
  const visitIds = [...new Set(rows.map(r => r.visit?.id).filter(Boolean))];
  const payer = {};
  if (visitIds.length) {
    const { data: pt, error: ptErr } = await supabase.rpc('visit_payer_types', { p_visits: visitIds });
    if (ptErr) console.error('pharmacy payer types error:', ptErr.message);
    for (const r of ptErr ? [] : pt || []) payer[r.visit_id] = r.payer_type;
  }
  if (!live()) return;
  _qRows = rows;
  _qStart = start;
  // the first answer of the page: nothing waiting in OPD but IPD indents are -> open on the IPD indents tab (never later: the
  // pharmacist's own tab choice is kept)
  if (!_qFirstDone) {
    _qFirstDone = true;
    const n = _queueCounts();
    if (_filter === 'opd' && !n.opd && n.ipd) {
      _filter = 'ipd';
      document.querySelectorAll('.q-filter').forEach(b => { const on = b.dataset.filter === 'ipd'; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
    }
  }
  for (const rx of _qRows) _rxPayerMap[rx.id] = payer[rx.visit?.id] || 'self_pay';
  _renderQueue();
}

// Part B1 (board pharmacy_pos.png): OPD / IPD indents / Done today tabs with their counts, the search box, the pills
const _isIpdRx = rx => rx.patient_type === 'ipd';
function _queueCounts() {
  const pending = _qRows.filter(r => r.status !== 'dispensed');
  return { opd: pending.filter(r => !_isIpdRx(r)).length, ipd: pending.filter(_isIpdRx).length,
    done: _qRows.filter(r => r.status === 'dispensed').length, pending: pending.length };
}
function _queueRows() {
  const pending = _qRows.filter(r => r.status !== 'dispensed');
  const rows = _filter === 'opd' ? pending.filter(r => !_isIpdRx(r))
    : _filter === 'ipd' ? pending.filter(_isIpdRx)
    : _filter === 'done' ? _qRows.filter(r => r.status === 'dispensed')
    : _filter === 'all' ? _qRows
    : pending;   // 'pending' (older links)
  const q = _norm(document.getElementById('q-search')?.value || '');
  if (!q) return rows;
  return rows.filter(rx => [rx.patient?.name, rx.patient?.uhid, uhidOf(rx.patient), rx.patient?.phone, 'rx #' + rx.id.slice(-6), rx.id.slice(-6)]
    .some(v => v && _norm(v).includes(q)));
}
function _rxPills(rx) {
  const pills = [];
  const isDone = rx.status === 'dispensed';
  const ret = !isDone ? _returnedRx.get(rx.id) : null;   // Session 344b: back in the queue after a full return
  if (ret) pills.push(`<span class="badge badge-returned" title="${_esc('Bill ' + (ret.document_number || '') + ' returned in full — ' + (ret.return_no || ''))}">↩ Returned — re-dispense</span>`);
  // owner final round (9 Dec 2026): pills only for the EXCEPTIONS -- IPD, Insurance, Returned, NDPS, H1 (never "Bill at counter",
  // the usual case; the doctor, department and item count are in the header once a prescription is opened)
  if (_isIpdRx(rx)) pills.push('<span class="badge d3-badge-info">IPD</span>');
  else if ((_rxPayerMap[rx.id] || 'self_pay') !== 'self_pay') pills.push('<span class="badge d3-badge-info">🏥 Insurance</span>');
  const ctrl = { ndps: false, h1: false };
  for (const it of rx.items || []) { const c = it.medicine_id ? _ctrl.get(it.medicine_id) : null; if (c?.ndps) ctrl.ndps = true; if (c?.h1) ctrl.h1 = true; }
  if (ctrl.ndps) pills.push('<span class="badge d3-badge-terra">NDPS</span>');
  if (ctrl.h1) pills.push('<span class="badge d3-badge-info">H1</span>');
  return pills.join('');
}
function _renderQueue() {
  const n = _queueCounts();
  document.getElementById('q-count').textContent = n.pending;
  for (const k of ['opd', 'ipd', 'done']) { const e = document.getElementById('qn-' + k); if (e) e.textContent = n[k]; }
  _menuCounts(n);
  if (_filter === 'register') return;
  const start = _qStart || new Date(istDayStartUTC(todayISTStr()));
  const list = document.getElementById('q-list');
  const filtered = _queueRows();
  if (!filtered.length) {
    const searching = !!(document.getElementById('q-search')?.value || '').trim();
    const what = searching ? 'No prescription matches this search' : _filter === 'ipd' ? 'No IPD indents waiting' : _filter === 'done' ? 'Nothing dispensed yet today' : 'No pending prescriptions';
    list.innerHTML = `<div class="q-empty"><div class="q-empty-icon"><img src="assets/AyurXpert_Tree_Only.png" alt=""></div>${what}</div>`;
    return;
  }
  list.innerHTML = filtered.map(rx => {
    const isDone      = rx.status === 'dispensed';
    const isActive    = rx.id === _activeRxId;
    const cardClass   = isDone ? 'rx-card rx-compact done' : isActive ? 'rx-card rx-compact active' : 'rx-card rx-compact';
    const tokClass    = isDone ? 'rx-token done' : 'rx-token';
    const ret = !isDone ? _returnedRx.get(rx.id) : null;
    const isToday = new Date(rx.created_at) >= start;
    // owner final round: ONE line -- token · patient name · (exception pills) · waiting time (the same in every tab)
    return `<div class="${cardClass}"${isDone ? '' : ` data-onclick="openRx" data-onclick-a0="${_esc(rx.id)}" role="button" tabindex="0"`}${ret ? ' data-returned="1"' : ''}>
        <span class="${tokClass}">${_esc(String(rx.visit?.token_number || (_isIpdRx(rx) ? 'IP' : '💊')))}</span>
        <span class="rx-name" title="${_esc(rx.patient?.name || '')}">${_esc(rx.patient?.name || '—')}</span>
        <span class="rx-meta">${_rxPills(rx)}</span>
        <span class="rx-time">${isToday ? _timeAgo(rx.created_at) : _esc(new Date(rx.created_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' }))}</span>
    </div>`;
  }).join('');
}
window.filterQueue = function() { _renderQueue(); };

// ── Filter ────────────────────────────────────────
window.setFilter = function(f, btn) {
  _filter = f;
  document.querySelectorAll('.q-filter').forEach(b => { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); });
  const tab = btn || document.querySelector(`.q-filter[data-filter="${CSS.escape(f)}"]`);
  if (tab) { tab.classList.add('active'); tab.setAttribute('aria-selected', 'true'); }
  if (f === 'register') { loadDispensingRegister(); return; }
  document.getElementById('register-panel').style.display = 'none';
  document.getElementById('q-list').style.display = '';
  if (_qRows.length) _renderQueue();
  else document.getElementById('q-list').innerHTML = '<div class="q-empty">Loading…</div>';
  loadQueue();
};

// ── §21u Dispensing Register (NCISM — separate OPD/IPD registers mandatory) ──
window.loadDispensingRegister = async function() {
  const qList = document.getElementById('q-list');
  const panel = document.getElementById('register-panel');
  qList.style.display = 'none';
  panel.style.display = '';
  const today = todayLocalStr();
  document.getElementById('reg-date').value = today;
  await loadRegisterTable();
};

window.loadRegisterTable = async function() {
  const date = document.getElementById('reg-date').value;
  const type = document.getElementById('reg-type').value;
  const tbody = document.getElementById('reg-tbody');
  tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:16px;color:var(--text-muted)">Loading…</td></tr>';
  let q = supabase.from('prescriptions')
    .select('id,created_at,patient_type,patients(name),profiles!doctor_id(full_name),visits(chief_complaint)')
    .eq('tenant_id', tenantId)
    .gte('created_at', date + 'T00:00:00+05:30')
    .lte('created_at', date + 'T23:59:59.999+05:30')
    .order('created_at', { ascending: false });
  if (type) q = q.eq('patient_type', type);
  const live = _ticket('register');   // Part A1
  const { data, error } = await q;
  if (!live()) return;
  if (error) { tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:16px;color:#c0392b">${_esc(safeErrorMessage(error, 'Could not load dispensing records.'))}</td></tr>`; return; }
  if (!data?.length) { tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:16px;color:var(--text-muted)">No dispensing records for this date/filter</td></tr>'; return; }
  let serial = 1;
  tbody.innerHTML = data.map(p => `<tr>
    <td style="padding:8px 10px;border-bottom:1px solid #f0f4f2;color:var(--text-muted)">${serial++}</td>
    <td style="padding:8px 10px;border-bottom:1px solid #f0f4f2">${new Date(p.created_at).toLocaleTimeString('en-IN',{ timeZone: 'Asia/Kolkata',hour:'2-digit',minute:'2-digit'})}</td>
    <td style="padding:8px 10px;border-bottom:1px solid #f0f4f2;font-weight:500">${_esc(p.patients?.name||'—')}</td>
    <td style="padding:8px 10px;border-bottom:1px solid #f0f4f2">${_esc(p.profiles?.full_name||'—')}</td>
    <td style="padding:8px 10px;border-bottom:1px solid #f0f4f2">${_esc(p.visits?.chief_complaint||'—')}</td>
    <td style="padding:8px 10px;border-bottom:1px solid #f0f4f2"><span style="padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;background:${(p.patient_type||'opd')==='ipd'?'#dbeafe':'#e8f5ee'};color:${(p.patient_type||'opd')==='ipd'?'#1a4080':'#1a4a2e'}">${(p.patient_type||'OPD').toUpperCase()}</span></td>
  </tr>`).join('');
};

// Session 344b (TODO §137): the same message, in an in-page panel (was a native alert())
window.exportRegisterCSV = function() {
  _ask({ title: 'Dispensing register', intro: 'Use browser Print (Ctrl+P) to save as PDF for the NCISM register', ok: 'OK', noCancel: true });
};

// ── Open a prescription ───────────────────────────
// Dispensary Part A1 (owner, 8 Dec 2026): opening prescription B must never show or bill A's lines. Every answer of this
// open is checked against its ticket; the prescription, the header, the allergy banner and the cart are built in LOCAL
// variables and put on the screen in ONE step, only while this open is still the latest one. While it loads, nothing is
// active (Dispense does nothing) and the screen says "Loading…". A failed load clears the screen and says so.
let _cartRxId = null;   // the prescription the current cart was built from (dispense() refuses a mismatch)
const _hasDx = n => !!(n && (n.ayurveda_diagnosis || n.diagnosis_namc_label || n.diagnosis_namc_code || n.modern_diagnosis || n.diagnosis_icd10_label));
// Part B1: "52 y · F" (gender stored M / F / O, session 371; older spellings read too); the age from the date of birth when given
function _ageSex(p) {
  if (!p) return '';
  let age = p.age != null && p.age !== '' ? Number(p.age) : null;
  if (p.date_of_birth) {
    const dob = new Date(String(p.date_of_birth).slice(0, 10) + 'T00:00:00'), now = new Date();
    if (!Number.isNaN(dob.getTime())) { age = now.getFullYear() - dob.getFullYear() - ((now.getMonth() < dob.getMonth() || (now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate())) ? 1 : 0); }
  }
  const sex = genderLetter(p.gender);
  return [age != null && Number.isFinite(age) && age >= 0 ? `${age} y` : '', sex].filter(Boolean).join(' · ');
}
window.openRx = async function(rxId) {
  _setMode('rx');
  const live = _ticket('rx');
  _activeRxId = null; _activeRx = null; _activeIpdAdmissionId = null; _cartItems = []; _cartRxId = null;
  _showRxLoading();
  _workIntoView();   // Part B2 item 1 (phone)
  try {
    const { data: rx, error: rxErr } = await supabase
      .from('prescriptions')
      .select(`
        id, created_at, status, patient_type, doctor_id,
        prescriber_display_name, prescriber_registration_number, prescriber_identity,
        visit:visits(id, token_number, chief_complaint, doctor_id, opd:opds(name),
          notes:consultation_notes(modern_diagnosis, ayurveda_diagnosis, diagnosis_namc_code, diagnosis_namc_label, diagnosis_icd10_label, review_status)),
        patient:patients(id, uhid, name, phone, address, abha_number, abha_address, gender, age, date_of_birth),
        items:prescription_items(id, medicine_name, medicine_id, dosage, frequency, duration, anupana, timing, quantity,
          dose_qty, dose_unit, duration_days, external_use, variable_dose)
      `)
      .eq('id', rxId)
      .single();
    if (!live()) return;
    if (rxErr || !rx) throw rxErr || new Error('This prescription could not be found.');

    // Session 296 -- an IPD-origin prescription is charged to the admission's stay (the server finds the admission itself;
    // this only checks there is one before the pharmacist starts).
    let admId = null;
    if (rx.patient_type === 'ipd' && rx.visit?.id) {
      const { data: adm, error: admErr } = await supabase.from('ipd_admissions')
        .select('id').eq('visit_id', rx.visit.id).order('admitted_at', { ascending: false }).limit(1).maybeSingle();
      if (!live()) return;
      if (admErr) throw admErr;
      admId = adm?.id || null;
    }

    // Part A4: the prescriber is the PRESCRIPTION's own (frozen at prescribing), never the visit's doctor
    let doctorName = rx.prescriber_display_name || rx.prescriber_identity?.name || null;
    const prescriberId = rx.doctor_id || null;
    if (!doctorName && prescriberId) {
      const { data: doc } = await supabase.from('profiles').select('full_name').eq('id', prescriberId).maybeSingle();
      if (!live()) return;
      doctorName = doc?.full_name || null;
    }

    let allergies = [];
    if (rx.patient?.id) {
      const { data: al, error: alErr } = await supabase.from('patient_allergies')
        .select('allergen,severity,verification').eq('patient_id', rx.patient.id)
        .eq('tenant_id', tenantId).eq('status', 'active');
      if (!live()) return;
      if (alErr) throw alErr;
      allergies = al || [];
    }

    // Part A2: each prescribed line is linked to stock by an EXACT match only (else a picker on the row)
    const cart = (rx.items || []).map(item => {
      const link = _linkStock(item);
      const inv = link.inv;
      return {
        id:          item.id,
        medicine_id: link.medicine_id,
        name:        item.medicine_name || '—',
        price:       inv?.mrp || 0,
        stock:       inv ? (inv.stock_quantity ?? null) : null,
        gst_pct:     inv?.gst_percent || 0,
        cost_price:  inv?.cost_price || 0,
        qty:         null,   // A2d 409a (§813): set by _applyQtyCalc below (counted, a typed stored quantity, or EMPTY)
        prescribed:  chosenRxQuantity(item.quantity),   // Part B1: what the doctor prescribed; 409b (§898): never the fixed 1 nobody chose
        rxLine:      { dose_qty: item.dose_qty, dose_unit: item.dose_unit, frequency: item.frequency, duration_days: item.duration_days,
                       external_use: item.external_use, variable_dose: item.variable_dose, quantity: item.quantity },
        dosage:      item.dosage || '',
        frequency:   item.frequency || '',
        duration:    item.duration || '',
        anupana:     item.anupana || '',
        timing:      item.timing || '',
        is_high_risk: inv?.is_high_risk || false,
        needsPick:   !link.medicine_id,
        candidates:  link.candidates.map(c => c.medicine_id),
        ambiguous:   !!link.ambiguous,
        fromRx:      true,
      };
    });
    cart.forEach(_applyQtyCalc);

    // ── still the latest open: put it all on the screen in one step ──
    _activeRxId = rxId;
    _activeRx = rx;
    _activeIpdAdmissionId = admId;
    _cartItems = cart;
    _cartRxId = rxId;

    // Part B1 + owner hands-on fix 7: the diagnosis from the FINALISED note of the visit (never a trainee's draft), every field the doctor
    // recorded -- the Ayurveda / NAMC term with its NAMC code, the modern / ICD term (board: "Dx Amavata (NAMC EC-3)")
    const allNotes = Array.isArray(rx.visit?.notes) ? rx.visit.notes : rx.visit?.notes ? [rx.visit.notes] : [];
    const notes = allNotes.find(n => n.review_status === 'finalized' && _hasDx(n)) || allNotes.find(_hasDx) || null;
    const ayu = notes?.ayurveda_diagnosis || notes?.diagnosis_namc_label || '';
    const diag = [ayu ? ayu + (notes?.diagnosis_namc_code ? ` (NAMC ${notes.diagnosis_namc_code})` : '') : (notes?.diagnosis_namc_code ? `NAMC ${notes.diagnosis_namc_code}` : ''),
      notes?.modern_diagnosis || notes?.diagnosis_icd10_label || ''].filter(Boolean).join(' / ');
    document.getElementById('pt-token').textContent  = rx.visit?.token_number || (rx.patient_type === 'ipd' ? 'IP' : '—');
    document.getElementById('pt-name').textContent   = rx.patient?.name || '—';
    // owner final round: the Rx no. and the time go behind ▾ More (the prescriber, reg. no. and Dx show in full at 1366 px)
    document.getElementById('pt-rxno').textContent = `Rx #${rx.id.slice(-6).toUpperCase()}`;
    document.getElementById('pt-sub').textContent    = [_ageSex(rx.patient), `UHID ${uhidOf(rx.patient)}`,
      rx.patient_type === 'ipd' ? 'IPD — charged to stay' : ''].filter(Boolean).join(' · ');
    document.getElementById('pt-phone').textContent  = rx.patient?.phone || '—';
    document.getElementById('pt-doctor').textContent = (prescriberLabel(doctorName, rx.visit?.opd?.name) || '—')
      + (rx.prescriber_registration_number ? ` · Reg. ${rx.prescriber_registration_number}` : '');
    document.getElementById('pt-rxtime').textContent = new Date(rx.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
    // owner round 2 item 8: always say it -- the finalised diagnosis, or "not recorded" when the visit's notes have none
    const diagWrap = document.getElementById('pt-diag-wrap');
    document.getElementById('pt-diag').textContent = diag || 'not recorded';
    diagWrap.style.display = '';
    // A2a §840: then the NAMASTE name in its readable form, by code (after the screen is drawn; only while this prescription is open)
    // Only the NAMASTE term itself changes form; a diagnosis the doctor wrote stays as written; the board's "(NAMC <code>)" stays.
    const _rawCopy = !notes?.ayurveda_diagnosis || notes.ayurveda_diagnosis === notes.diagnosis_namc_label;
    if (notes?.diagnosis_namc_code && _rawCopy) loadNamasteByCodes(supabase, [notes.diagnosis_namc_code]).then(byCode => {
      const row = byCode.get(String(notes.diagnosis_namc_code));
      if (_activeRxId !== rxId || !row) return;
      const p = namasteParts(row, notes.diagnosis_namc_code);
      const main = [p.deva, p.readable].filter(Boolean).join(' · ');
      if (!main) return;
      document.getElementById('pt-diag').textContent = [`${main} (NAMC ${notes.diagnosis_namc_code})`,
        notes.modern_diagnosis || notes.diagnosis_icd10_label || ''].filter(Boolean).join(' / ');
    }).catch(() => { /* the stored term stays */ });
    document.querySelector('#rx-hdr .pt-rxline').title = document.querySelector('#rx-hdr .pt-rxline').textContent.trim();
    const allergyBanner = document.getElementById('allergy-banner');
    document.getElementById('allergy-banner-text').textContent =
      allergies.map(a => `${a.allergen}${a.severity ? ' (' + a.severity + ')' : ''}${a.verification === 'reported' ? ' — reported by patient, to be verified' : ''}`).join(' · ');   // Session 406 (§841)
    allergyBanner.style.display = allergies.length ? 'flex' : 'none';

    _syncPayment();
    document.getElementById('discount-pct').value = '0';
    document.getElementById('btn-dispense').disabled = false;
    renderRxList();
    loadQueue();
  } catch (err) {
    if (!live()) return;
    console.error(err);
    _closeRx();
    _toast(safeErrorMessage(err, 'Could not open this prescription — please try again.'), 'error');
  }
};

// the in-between screen of an open: nothing of the previous patient stays visible, Dispense is off
function _showRxLoading() {
  for (const id of ['pt-token', 'pt-phone', 'pt-doctor', 'pt-diag']) document.getElementById(id).textContent = '—';
  document.getElementById('pt-rxtime').textContent = '';
  document.getElementById('pt-rxno').textContent = '';
  document.getElementById('pt-name').textContent = 'Loading prescription…';
  document.getElementById('pt-sub').textContent = '';
  document.getElementById('pt-diag-wrap').style.display = 'none';
  document.getElementById('allergy-banner').style.display = 'none';
  document.getElementById('allergy-banner-text').textContent = '';
  document.getElementById('rx-list').replaceChildren(_node('div', { class: 'rx-item-detail', role: 'status' }, 'Loading prescription…'));
  document.getElementById('btn-dispense').disabled = true;
  document.getElementById('welcome').style.display  = 'none';
  document.getElementById('d-active').style.display = 'flex';
  recalcTotal();
}

// Dispensary Part A3 (owner, 8 Dec 2026; the server refusal is post-demo): "Credit / Due" is not offered to a self-pay OPD
// prescription or to a counter sale with no hospital patient chosen (a walk-in, named or not). An insurance prescription stays on
// Credit / Due (cashless, the accountant settles); an IPD dispense is charged to the stay (no payment at the counter).
function _creditAllowed() {
  if (_mode === 'counter') return !!_counterPatient;
  if (!_activeRx) return false;
  if (_activeRx.patient_type === 'ipd') return true;
  return (_rxPayerMap[_activeRx.id] || 'self_pay') !== 'self_pay';
}
function _syncPayment() {
  const payMethods = document.getElementById('pay-methods');
  const creditBtn = document.querySelector('.pay-btn[data-method="Credit"]');
  const isIns = _mode === 'rx' && _activeRx && _activeRx.patient_type !== 'ipd' && (_rxPayerMap[_activeRx.id] || 'self_pay') !== 'self_pay';
  creditBtn.hidden = !_creditAllowed();
  if (isIns) {
    // insurance patients go on Credit/Due (cashless; accountant settles)
    creditBtn.click();
    payMethods.style.opacity       = '0.45';
    payMethods.style.pointerEvents = 'none';
    payMethods.title = 'Insurance patient — payment handled by accounts department';
  } else {
    payMethods.style.opacity = ''; payMethods.style.pointerEvents = ''; payMethods.title = '';
    const active = document.querySelector('.pay-btn.active');
    if (_mode === 'rx' || !active || active.hidden) document.querySelector('.pay-btn[data-method="Cash"]').click();
  }
}

// Part A2: the pharmacist chooses the stock item for a prescribed line that had no exact match (never picked for them)
window.pickStock = function(i, mid) {
  const item = _cartItems[Number(i)];
  if (!item) return;
  const inv = mid ? _inventory.find(x => x.medicine_id === mid && (item.candidates || []).includes(mid)) : null;
  if (!inv) { item.medicine_id = null; item.needsPick = true; item.price = 0; item.stock = null; renderRxList(); return; }
  Object.assign(item, { medicine_id: inv.medicine_id, price: inv.mrp || 0, stock: inv.stock_quantity ?? null, gst_pct: inv.gst_percent || 0,
    cost_price: inv.cost_price || 0, is_high_risk: inv.is_high_risk || false, needsPick: false, pickedName: inv.medicine.name });
  if (!item.qtyTouched) _applyQtyCalc(item);   // A2d 409a (§813): counted again from the chosen item's pack size
  renderRxList();
};

// A2d 409a (§813, owner 14 Dec 2026 + D1–D3 20 Dec 2026): the quantity of a prescribed line is COUNTED from the prescription when it can be
// (dose × times a day × days, rounded up to whole packs of the stock item -- js/modules/pharmacy/dispenseQty.js); else a stored quantity
// that someone typed (409b §898: chosenRxQuantity -- neither 1 nor empty; the old fixed 1 never pre-fills); else it starts EMPTY (SOS,
// external use, variable dose, no pack size, a different unit, an old line) and the dispense waits until the pharmacist enters it (0 leaves
// the line out). A counted quantity stays editable; less is allowed (partial supply).
function _applyQtyCalc(item) {
  if (!item.fromRx) return;
  const agg = item.medicine_id ? _inventory.find(x => x.medicine_id === item.medicine_id) : null;
  const c = calcDispenseQty(item.rxLine || {}, agg?.medicine || null);
  const doctors = chosenRxQuantity(item.rxLine?.quantity);   // 409b (§898): never the fixed 1
  item.qty = c.qty ?? doctors;
  item.qtyHint = c.qty != null ? c.hint : '';
  item.qtyWhy = c.qty != null ? '' : (doctors ? '' : c.why);
  item.needsQty = item.qty == null;
}

// Part A2: the picker of a prescribed line with no exact stock match -- the pharmacist's own choice, never an automatic one
// (DOM nodes + textContent only; the select's change goes through the page's delegated "pickStock" action)
function _stockPicker(item, i) {
  const cands = (item.candidates || []).map(mid => _inventory.find(x => x.medicine_id === mid)).filter(Boolean);
  if (!cands.length) {
    return _node('div', { class: 'rx-pick rx-pick-none', role: 'note' },
      'No stock item has this name. Add the right medicine with “Add Item Manually” below and remove this line — or receive it through Purchase / GRN.');
  }
  const sel = _node('select', { id: `rxpick-${i}`, 'data-onchange': 'pickStock', 'data-onchange-a0': String(i), 'data-onchange-a1': '@value' },
    _node('option', { value: '' }, '— Choose the stock item —'),
    cands.map(c => { const o = _node('option', { value: c.medicine_id }, _stockLabel(c)); if (c.medicine_id === item.medicine_id) o.selected = true; return o; }));
  return _node('div', { class: 'rx-pick' },
    _node('label', { for: `rxpick-${i}` }, item.ambiguous
      ? 'More than one stock item has this exact name — choose the one to dispense:'
      : 'No stock item has exactly this name — choose the right one (or remove this line):'),
    sel);
}

// ── Render the lines (Part B1: the boards' table -- # · medicine · batch · expiry · stock · prescribed · dispense / qty · MRP · amount) ──
// The batch shown is the one the SERVER takes first at the sale (earliest expiry, then earliest inward date -- the same order as
// create_pharmacy_sale / create_counter_sale); it is text, not a choice (choosing a batch = post-demo server work).
const _invById = () => new Map(_invRows.map(r => [r.id, r]));
const _expShort = d => { if (!d) return ''; const [y, m] = String(d).split('-'); return m ? `exp ${m}/${y.slice(2)}` : ''; };
function _batchText(item) {
  const agg = item.medicine_id ? _inventory.find(x => x.medicine_id === item.medicine_id) : null;
  if (!agg) return { main: '—', sub: '' };
  const byId = _invById();
  const order = (agg.batch_ids || []).map(id => byId.get(id)).filter(r => r && Number(r.stock_quantity) > 0);
  if (!order.length) return { main: agg.batch_number ? `${agg.batch_number} · ${_expShort(agg.expiry_date)}` : '—', sub: '' };
  const first = order[0];
  let left = Math.max(0, Number(item.qty) || 0) - (Number(first.stock_quantity) || 0), more = 0;
  for (const r of order.slice(1)) { if (left <= 0) break; left -= Number(r.stock_quantity) || 0; more++; }
  return { main: [first.batch_number || 'no batch no.', _expShort(first.expiry_date)].filter(Boolean).join(' · '),
    sub: more ? `+ ${more} more batch${more > 1 ? 'es' : ''} (earliest expiry first)` : '', exp: first.expiry_date || null };
}
// Session 409b (§901): the Prescribed column in DOSE units with its unit ("30 tab", the counted course), else a quantity someone typed
// on an older line (its unit was never recorded -- the number alone), else "—"
function _prescribedText(item) {
  const c = item.fromRx ? calcDispenseQty(item.rxLine || {}, null) : null;
  if (c?.total != null && c.unit) return `${Number.isInteger(c.total) ? c.total : Math.round(c.total * 1000) / 1000} ${c.unit}`;
  return item.prescribed != null ? String(item.prescribed) : '—';
}
function renderRxList() {
  const container = document.getElementById('rx-list');
  const counter = _mode === 'counter';
  if (!_cartItems.length) {
    container.replaceChildren(_node('div', { class: 'disp-empty' }, counter ? 'No medicines yet — search above (F2) to add one' : 'No medicines in this prescription'));
    recalcTotal();
    return;
  }
  const head = counter
    ? '<th>#</th><th>Medicine</th><th>Batch · expiry</th><th>Stock</th><th>Qty</th><th class="disp-num">MRP</th><th class="disp-num">Amount</th><th><span class="d3-sr-only">Actions</span></th>'
    : '<th>#</th><th>Medicine · dosage</th><th>Batch · expiry</th><th>Stock</th><th>Prescribed</th><th>Dispense</th><th class="disp-num">MRP</th><th class="disp-num">Amount</th><th><span class="d3-sr-only">Actions</span></th>';
  const rows = _cartItems.map((item, i) => {
    const noStock    = item.stock !== null && item.stock <= 0;
    const lowStock   = item.stock !== null && item.stock > 0 && item.stock < 10;
    const stockClass = noStock ? 'stock-out' : lowStock ? 'stock-low' : 'stock-in';
    const stockLabel = item.stock === null ? '—'
      : item.stock <= 0  ? 'Out of stock'
      : `${item.stock} in stock`;
    const lineTotal = ((Number(item.qty) || 0) * item.price).toFixed(2);
    const agg = item.medicine_id ? _inventory.find(x => x.medicine_id === item.medicine_id) : null;
    const form = agg ? [agg.medicine?.dosage_form, agg.medicine?.strength].filter(Boolean).join(' · ') : '';
    const detail = counter ? form : [item.dosage, item.frequency, item.duration, item.anupana ? `with ${item.anupana}` : ''].filter(Boolean).join(' · ');
    // Part A2: a prescribed line with no exact stock match gets a picker (built below from DOM nodes, in its slot)
    const pick = item.fromRx && (item.needsPick || item.pickedName) ? '<div class="rx-pick-slot"></div>' : '';
    const b = item.needsPick ? { main: '—', sub: '' } : _batchText(item);
    // Part B2 item 5: the first-out batch expires within 90 days -> said on the row; the medicine at / under its reorder level -> a badge
    const nearDays = _daysToExpiry(b.exp);
    const near = nearDays != null && nearDays >= 0 && nearDays <= 90
      ? `<div class="disp-near">⏳ expires in ${nearDays} day${nearDays === 1 ? '' : 's'} — earliest-expiry batch picked</div>` : '';
    const lowTag = !item.needsPick && item.medicine_id && _lowMeds.has(item.medicine_id) ? ' <span class="badge d3-badge-amber disp-lowtag">Low stock</span>' : '';
    const priceNote = item.needsPick ? '' : item.price ? '' : '<div class="rx-item-detail" style="color:var(--d3-amber-ink)">Not in inventory — no price</div>';
    const ctrl = counter && _ctrlLabel(item.medicine_id) ? `<div class="ctrl-tag ${_ctrlRefused(item.medicine_id) ? 'ctrl-no' : 'ctrl-warn'}">${_esc(_ctrlLabel(item.medicine_id))}</div>` : '';
    const qtyNeed = !counter && item.needsQty;   // A2d 409a (§813): an empty prescribed line, red until the pharmacist enters it
    // Session 409b (§901): the box is in STOCK units -- its unit beside it; the dose-unit sum stays above it; where more is handed over
    // than prescribed, both amounts on the line (text + ⚠, never colour alone)
    const over = !counter && item.fromRx ? overDispenseText(item.rxLine, agg?.medicine || null, item.qty) : null;
    const qtyNote = (counter ? '' : (item.qtyHint ? `<div class="disp-qty-hint">${_esc(item.qtyHint)}</div>` : '')
      + (qtyNeed && item.qtyWhy ? `<div class="disp-qty-why" id="qtywhy-${i}">${_esc(item.qtyWhy)}</div>` : ''))
      + (over ? `<div class="disp-qty-over" id="qtyover-${i}">⚠ ${_esc(over)}</div>` : '');
    const unitTxt = item.medicine_id ? boxUnitText(item.qty, agg?.medicine || null) : '';
    const qtyInput = `<input class="disp-qty${qtyNeed ? ' disp-qty-need' : ''}" type="number" min="0" value="${item.qty == null ? '' : _esc(String(item.qty))}"${qtyNeed ? ` aria-invalid="true" aria-describedby="qtywhy-${i}"` : ''}${!qtyNeed && (over || unitTxt) ? ` aria-describedby="${[unitTxt ? `qtyunit-${i}` : '', over ? `qtyover-${i}` : ''].filter(Boolean).join(' ')}"` : ''} data-onchange="updateQty" data-onchange-a0="${i}" data-onchange-a1="@value" aria-label="${_esc((counter ? 'Quantity of ' : 'Quantity to dispense of ') + item.name)}"/>`;
    const qtyUnit = unitTxt ? `<span class="disp-qty-unit" id="qtyunit-${i}">${_esc(unitTxt)}</span>` : '';
    const qtyCell = counter
      ? `<span class="disp-step"><button type="button" data-onclick="stepQty" data-onclick-a0="${i}" data-onclick-a1="-1" aria-label="${_esc('One less ' + item.name)}">−</button>${qtyInput}<button type="button" data-onclick="stepQty" data-onclick-a0="${i}" data-onclick-a1="1" aria-label="${_esc('One more ' + item.name)}">+</button></span>`
      : qtyInput;
    const qtyWrap = `<span class="disp-qty-wrap">${qtyCell}${qtyUnit}</span>`;
    return `<tr class="rx-item${noStock ? ' out-of-stock' : ''}${item.needsPick ? ' needs-pick' : ''}" id="rxitem-${i}">
        <td>${i + 1}</td>
        <td><div class="rx-item-name">${_esc(item.name)}</div>${detail ? `<div class="rx-item-detail">${_esc(detail)}</div>` : ''}${pick}${priceNote}${ctrl}</td>
        <td><div class="disp-batch">${_esc(b.main)}</div>${b.sub ? `<div class="disp-batch-sub">${_esc(b.sub)}</div>` : ''}${near}</td>
        <td class="rx-item-stock"><span class="stock-badge ${stockClass}">${_esc(stockLabel)}</span>${lowTag}</td>
        ${counter ? '' : `<td class="disp-num" style="text-align:left">${_esc(_prescribedText(item))}</td>`}
        <td class="rx-item-qty">${qtyWrap}${qtyNote}</td>
        <td class="disp-num">${item.price ? '₹' + _esc(Number.isInteger(Number(item.price)) ? String(item.price) : Number(item.price).toFixed(2)) : '—'}</td>
        <td class="disp-num rx-item-price"><strong>₹${lineTotal}</strong></td>
        <td><span class="disp-rowbtns">
          <button type="button" class="disp-lbl" data-onclick="printMedLabel" data-onclick-a0="${i}" title="Print label (NABH MOM.6)" aria-label="${_esc('Print the label of ' + item.name)}">🏷<span class="disp-lbl-t"> Label</span></button>
          <button type="button" class="disp-x" data-onclick="removeCartItem" data-onclick-a0="${i}" title="Remove from this bill" aria-label="${_esc('Remove ' + item.name)}">✕</button>
        </span></td>
      </tr>`;
  }).join('');
  container.innerHTML = `<table class="disp-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
  container.querySelectorAll('.rx-item').forEach((row, i) => {
    const slot = row.querySelector('.rx-pick-slot');
    if (slot) slot.replaceWith(_stockPicker(_cartItems[i], i));
  });
  _syncDispenseOff();
  recalcTotal();
}
// owner hands-on fix 4: Dispense stays OFF while a prescribed line has no stock item chosen (shown off, with the reason; a press only
// says which lines -- dispense() refuses them as before)
function _syncDispenseOff() {
  const b = document.getElementById('btn-dispense');
  const pickNeeded = _mode === 'rx' && _cartItems.some(c => c.needsPick);
  const qtyNeeded = _mode === 'rx' && _cartItems.some(c => c.needsQty);   // A2d 409a (§813)
  const pick = pickNeeded || qtyNeeded;
  const why = pickNeeded ? 'Choose the stock item for every line first, or remove the line'
    : 'Enter the quantity of every red line first (0 leaves a line out)';
  b.classList.toggle('is-off', pick);
  b.title = pick ? why : '';
  const note = document.getElementById('dispense-off-why');
  note.textContent = pick ? why : '';
  if (pick) b.setAttribute('aria-describedby', 'dispense-off-why'); else b.removeAttribute('aria-describedby');
}

// Part B1 (board counter_sale.png): − / + on a counter line
window.stepQty = function(i, d) {
  const item = _cartItems[Number(i)];
  if (!item) return;
  item.qtyTouched = true; item.needsQty = false;
  item.qty = Math.max(0, (Number(item.qty) || 0) + Number(d));
  renderRxList();
};

window.updateQty = function(i, val) {
  const item = _cartItems[Number(i)];
  item.qtyTouched = true;
  // A2d 409a (§813): an emptied box stays EMPTY (the dispense waits); 0 leaves the line out, as before
  if (String(val ?? '').trim() === '') { item.qty = null; item.needsQty = !!item.fromRx; }
  else { item.qty = Math.max(0, parseInt(val) || 0); item.needsQty = false; }
  renderRxList();
};

// Real gap found live: a medicine added to this bill (manually or from the
// prescription) had no way to be removed at all — setting quantity to 0 excludes
// it from the payable total (dispense() already filters qty>0) but leaves it
// stuck visibly in the list, which isn't an intuitive "remove". This actually
// deletes the row.
window.removeCartItem = async function(i) {
  const item = _cartItems[Number(i)];
  if (!item) return;
  // Session 341: no native confirm() in the counter sale (owner rule) -- the line is simply removed
  // Session 344b (TODO §137): a prescription line is still asked about first -- in an in-page panel, not confirm()
  if (_mode !== 'counter' && !(await _ask({ title: 'Remove from this bill?', intro: `Remove "${item.name}" from this bill?`, ok: 'Remove', cancel: 'Keep' }))) return;
  const at = _cartItems.indexOf(item);
  if (at >= 0) _cartItems.splice(at, 1);
  renderRxList();
};

// ── Totals ────────────────────────────────────────
// Discount is entered as a % (was a raw ₹ amount, per Dr. Venkatesh's explicit
// ask) -- the ₹ figure everywhere downstream (dispense(), the printed invoice) is
// now always derived from it, never typed directly. Clamped 0-100 defensively
// since it's a plain number input with no hard browser-enforced max.
function _discountPct() {
  const raw = parseFloat(document.getElementById('discount-pct').value) || 0;
  return Math.min(100, Math.max(0, raw));
}
function _discountAmount(subtotal) {
  return subtotal * _discountPct() / 100;
}

// Owner hands-on 9 Dec 2026 (fix 5): the total on the screen = the bill. The server's rule (_pharmacy_preview_totals / the sale): the
// discount is rounded to the paisa; on the LEGACY path the total is rounded to the rupee (round-off shown), on the GST path it is not.
// The path is the server's _billing_regime_pharmacy rule, read once at start (null = could not be read: no round-off shown, the
// review shows the server's figure).
let _regime = null;
function _billFigures() {
  const subC  = Math.round(_cartItems.reduce((s, c) => s + (Number(c.qty) || 0) * (Number(c.price) || 0), 0) * 100);
  const discC = Math.round(subC * _discountPct() / 100);
  const netC  = Math.max(0, subC - discC);
  const totalC = _regime === 'legacy' ? Math.round(netC / 100) * 100 : netC;
  return { sub: subC / 100, disc: discC / 100, round: (totalC - netC) / 100, total: totalC / 100 };
}
window.recalcTotal = function() {
  const f = _billFigures();
  const subtotal = f.sub, discount = f.disc, total = f.total;
  const units = _cartItems.reduce((s, c) => s + (Number(c.qty) || 0), 0);
  document.getElementById('bar-items').textContent      = `${_cartItems.length}${_mode === 'counter' ? ` · ${units} unit${units === 1 ? '' : 's'}` : ''}`;
  // Part B2 (owner, 10 Dec 2026): the counter sale now has its left column (board), so its bar is compacted to stay ONE row at 1366 --
  // the item count inside the Gross label as on the board's counter bill ("Gross (3 items)"); the prescription bar unchanged
  const n = _cartItems.length;
  document.getElementById('bar-items-fig').hidden = _mode === 'counter';
  document.getElementById('gross-label').textContent = _mode === 'counter' ? `Gross (${n} item${n === 1 ? '' : 's'})` : 'Gross';
  document.getElementById('subtotal').textContent       = `₹${subtotal.toFixed(2)}`;
  document.getElementById('discount-amount').textContent = `− ₹${discount.toFixed(2)}`;
  document.getElementById('discount-amount').hidden = _mode === 'counter' && !discount;   // B2: the counter bar keeps one row (no "− ₹0.00")
  document.getElementById('round-off').textContent      = _regime === 'legacy' ? `${f.round < 0 ? '− ' : f.round > 0 ? '+ ' : ''}₹${Math.abs(f.round).toFixed(2)}` : '—';
  document.getElementById('round-wrap').hidden          = _regime !== 'legacy';
  document.getElementById('total-payable').textContent  = `₹${total.toFixed(2)}`;
  document.getElementById('bill-note').textContent = _regime === 'legacy' ? 'Not on the GST path: the total is rounded to the rupee, as on the bill.'
    : _regime === 'gst_v1' ? 'MRP includes GST; the tax is shown on the invoice.' : 'The final amount is shown in the review before you confirm.';
  // Part B1 (board counter_sale.png): cash received -> the change to return (page arithmetic only; nothing is sent or stored)
  const cashWrap = document.getElementById('cash-wrap');
  const isCash = (document.querySelector('.pay-btn.active')?.dataset.method || 'Cash') === 'Cash';
  cashWrap.hidden = !(isCash && _mode === 'counter');
  const got = parseFloat(document.getElementById('cash-received').value);
  const out = document.getElementById('cash-change');
  if (cashWrap.hidden || !Number.isFinite(got)) out.textContent = '—';
  else if (got < total) out.textContent = `₹${(total - got).toFixed(2)} short`;
  else out.textContent = `₹${(got - total).toFixed(2)}`;
};

// ── Payment method ────────────────────────────────
window.selectPay = function(btn) {
  document.querySelectorAll('.pay-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  // Session 333: a UPI / card counter payment is receipted with its transaction reference
  const needsRef = ['UPI', 'Card'].includes(btn.dataset.method);
  document.getElementById('pay-ref-wrap').style.display = needsRef ? '' : 'none';
  if (!needsRef) document.getElementById('pay-ref').value = '';
  recalcTotal();
};

// ── Manual medicine search ────────────────────────
const medSearch = document.getElementById('med-search');
const medTa     = document.getElementById('med-ta');

medSearch.addEventListener('input', function() {
  const q = this.value.toLowerCase().trim();
  if (q.length < 2) { medTa.classList.remove('show'); return; }
  const results = _inventory.filter(i => i.medicine.name.toLowerCase().includes(q) && !i.is_student_batch).slice(0, 8);
  if (!results.length) { medTa.classList.remove('show'); return; }
  medTa.innerHTML = results.map(i => {
    const cls = i.stock_quantity <= 0 ? 'stock-out' : i.stock_quantity < 10 ? 'stock-low' : 'stock-in';
    // A2a §814: when the only stock left is expired, say so (the server never sells it) -- never "Out" or a price
    const lbl = i.only_expired ? (i.no_expiry_only ? 'No expiry — not sellable' : 'Expired — not sellable') : i.stock_quantity <= 0 ? 'Out' : `${i.stock_quantity} in stock`;   // 406
    const inFormulary = _formularyNames.has(i.medicine.name.toLowerCase());
    const ctrl = _mode === 'counter' ? _ctrlLabel(i.medicine_id) : null;   // Session 341: marked, never hidden
    return `<div class="ta-item" data-mid="${i.medicine_id}" data-name="${_esc(i.medicine.name)}" data-price="${i.mrp||0}" data-stock="${i.stock_quantity}" data-gst="${i.gst_percent||0}" data-cost="${i.cost_price||0}" data-highrisk="${i.is_high_risk?'1':''}">
      <span class="ta-name">${_esc(i.medicine.name)}${inFormulary ? ' <span style="font-size:10px;font-weight:700;background:#e8f5ee;color:#1a4a2e;border-radius:4px;padding:1px 5px;vertical-align:middle">📋 Formulary</span>' : ''}${ctrl ? ` <span class="ctrl-tag ${_ctrlRefused(i.medicine_id) ? 'ctrl-no' : 'ctrl-warn'}">${_esc(ctrl)}</span>` : ''}</span>
      <div style="display:flex;align-items:center;gap:8px">
        ${i.only_expired ? '' : `<span style="font-size:11px;color:var(--text-muted)">₹${i.mrp||0}</span>`}
        <span class="stock-badge ${cls}">${lbl}</span>
      </div>
    </div>`;
  }).join('');
  medTa.classList.add('show');
});

medTa.addEventListener('click', e => {
  const item = e.target.closest('.ta-item');
  if (!item) return;
  _cartItems.push({
    medicine_id: item.dataset.mid,
    name:        item.dataset.name,
    price:       parseFloat(item.dataset.price) || 0,
    stock:       parseInt(item.dataset.stock) ?? null,
    gst_pct:     parseFloat(item.dataset.gst) || 0,
    cost_price:  parseFloat(item.dataset.cost) || 0,
    qty:         1,
    dosage:'', frequency:'', duration:'', anupana:'',
    is_high_risk: item.dataset.highrisk === '1',
    fromRx: false
  });
  medSearch.value = '';
  medTa.classList.remove('show');
  if (_mode === 'rx') {   // owner round 2 item 2: the "+ Add item" box closes once the item is added
    document.getElementById('add-wrap').hidden = true;
    document.getElementById('btn-add-item').setAttribute('aria-expanded', 'false');
  }
  renderRxList();
});
medSearch.addEventListener('blur', () => setTimeout(() => medTa.classList.remove('show'), 200));

// ── Dispense ──────────────────────────────────────
document.getElementById('btn-dispense').addEventListener('click', () => (_mode === 'counter' ? sellCounter() : dispense()));

async function dispense({ withLabels = false } = {}) {
  // Part A1: the prescription, its cart and its payer are taken ONCE here; nothing below reads the (changeable) active state again
  const rxId = _activeRxId, rx = _activeRx;
  if (!rxId || !rx || rx.id !== rxId) return;
  if (_cartRxId !== rxId) { _toast('This prescription is still loading — wait a moment and press Dispense again.', 'error'); return; }

  // A2d 409a (§813): a prescribed line whose quantity could not be counted is never dispensed until the pharmacist enters it
  const noQty = _cartItems.filter(c => c.fromRx && c.needsQty);
  if (noQty.length) { _toast(`Enter the quantity for: ${noQty.map(c => c.name).join(', ')} (0 leaves a line out).`, 'error'); return; }
  const payable = _cartItems.filter(c => c.qty > 0);
  if (!payable.length) { _toast('Add at least one medicine to dispense', 'error'); return; }
  // Part A2: a prescribed line with no exact stock match is never billed until the pharmacist chooses its stock item
  const unpicked = payable.filter(c => c.needsPick);
  if (unpicked.length) {
    _toast(`Choose the stock item for: ${unpicked.map(c => c.name).join(', ')} — or remove the line.`, 'error');
    return;
  }

  // NABH MOM.3 CORE — High-risk double verification
  const highRiskItems = payable.filter(c => {
    const inv = _inventory.find(i => i.id === c.id || i.medicine_id === c.medicine_id);
    return inv?.is_high_risk || inv?.is_schedule_h || inv?.is_schedule_h1 || inv?.is_ndps;
  });
  // Session 344b (TODO §137): the same double check, in an in-page panel (was a native confirm())
  if (highRiskItems.length) {
    const ok = await _ask({
      title: '⚠ High-risk medication — NABH double verification required',
      intro: 'The following require a second check before dispensing:',
      // Session 409b (§901, owner decisions 19:05 + 19:50): EVERY line of this dialog (H1, NDPS, Schedule H, high-risk) handed over in a
      // larger amount than prescribed says so HERE -- over-dispensing a narcotic is more serious than an E1 item, not less
      items: highRiskItems.map(c => { const o = _overText(c); return o ? `${c.name} — ⚠ ${o}: more than prescribed stays with the patient` : c.name; }),
      checks: ['Prescription verified against original order', 'Patient identity confirmed (2 identifiers)', 'Dose and route are correct'],
      outro: 'Proceed with dispensing?', ok: 'Verified — proceed', cancel: 'Back', warn: true });
    if (!ok) return;
  }

  // Session 307 — Schedule E1 (ASU drug with a poisonous ingredient): D&C Rules require the
  // caution "to be taken under medical supervision"; the pharmacist confirms it was given.
  const e1Items = payable.filter(c => _invFor(c)?.is_schedule_e1);
  if (e1Items.length) {
    const ok = await _ask({
      title: '⚠ Schedule E1 — caution: to be taken under medical supervision',
      // Session 409b (§901): a larger amount than prescribed is said in the caution itself -- the spare stays with the patient
      items: e1Items.map(c => { const o = _overText(c); return o ? `${c.name} — ⚠ ${o}: more than prescribed stays with the patient` : c.name; }),
      outro: 'Contains a poisonous ingredient. Confirm the patient has been told to take it only under medical supervision (the label carries this caution). Proceed with dispensing?',
      ok: 'Patient told — proceed', cancel: 'Back', warn: true });
    if (!ok) return;
  }

  const payMethod = document.querySelector('.pay-btn.active')?.dataset.method || 'Cash';
  const payRef    = document.getElementById('pay-ref').value.trim();
  if (payMethod === 'Credit' && !_creditAllowed()) {   // Part A3: never Credit / Due for a self-pay OPD patient
    _toast('Credit / Due is not available for a self-pay OPD patient — choose Cash, Card or UPI.', 'error');
    _syncPayment();
    return;
  }

  // Session 296 -- an IPD prescription (from doctor.html's IPD Orders panel) has no OPD
  // visit bill to attach to; it's charged to the stay instead (ipd_stay_charges, staged
  // 'pending' same as PK sessions/room tariff -- reconciled at discharge like everything
  // else there, see nursing.js's Discharge Reconciliation).
  const isIpd = rx.patient_type === 'ipd';
  const ipdAdmissionId = _activeIpdAdmissionId;
  // Part A4: an H1 / NDPS line goes into its register with the prescription's own prescriber -- warn (never block) when the
  // prescription carries no registration number (the server rule is post-demo)
  const regCautions = _controlledLines(payable).length && !rx.prescriber_registration_number
    ? ['The prescriber’s registration number is not on this prescription. The H1 / NDPS register entry will be made without it — ask the doctor for it and add it to the register.']
    : [];

  // Session 332: a line the server cannot price or deduct (no stock row for that medicine) is refused here,
  // before anything is written -- the old browser code billed it at ₹0 and deducted nothing.
  const unstocked = payable.filter(c => !c.medicine_id);
  if (unstocked.length) {
    _toast(`Not in this pharmacy's stock: ${unstocked.map(c => c.name).join(', ')}. Remove it from the bill or receive it through Purchase / GRN first.`, 'error');
    return;
  }
  // Session 333: a UPI / card counter payment is receipted with its transaction reference
  if (!isIpd && ['UPI', 'Card'].includes(payMethod) && !payRef) {
    _toast('Enter the UPI / card transaction reference.', 'error');
    document.getElementById('pay-ref').focus();
    return;
  }

  const btn = document.getElementById('btn-dispense');
  btn.disabled = true;   // owner hands-on fix 8: the label stays until Confirm is pressed ("Processing…" only then)
  const _resetBtn = () => { btn.disabled = false; btn.textContent = _RX_BTN; };
  // Session 409b (§901): a prescribed line names its prescription line; the SERVER checks it and freezes the course / unit on the bill
  const lines = payable.map(c => (c.fromRx && c.id ? { medicine_id: c.medicine_id, qty: c.qty, rx_item_id: c.id } : { medicine_id: c.medicine_id, qty: c.qty }));

  try {
    if (isIpd && !ipdAdmissionId) throw new Error("Could not find this patient's IPD admission to charge — contact support before dispensing.");

    // Session 333: the SERVER's preview -- the exact lines (one per batch, at that batch's MRP) and total it will
    // write -- is what the pharmacist confirms, not the cart's estimate.
    const { data: pv, error: pvErr } = await supabase.rpc('preview_pharmacy_sale', {
      p_rx: rxId, p_lines: lines, p_discount_pct: _discountPct(),
    });
    if (pvErr) throw pvErr;
    // Session 335: the server's preview in an in-page "Review bill" panel (was a native confirm() that read like a
    // plain "are you sure?"). Problems (shortfall / only expired stock) are shown there with Confirm disabled.
    // Nothing is written until Confirm; Confirm is disabled on its first click (double-click safe).
    const ok = await _reviewBill(pv, { isIpd, payMethod, payRef, patient: rx.patient?.name, cautions: regCautions });
    if (!ok) { _resetBtn(); return; }
    btn.textContent = 'Processing…';

    // ONE server call does the whole dispense in one transaction -- the bill (OPD) or the IPD stay charges, one line
    // per batch taken, the stock deduction (earliest expiry first; never a student or an EXPIRED batch), marking the
    // prescription dispensed, and (Session 333) the RCPT receipt for a Cash / UPI / Card payment.
    const { data: sale, error: saleErr } = await supabase.rpc('create_pharmacy_sale', {
      p_rx: rxId,
      p_lines: lines,
      p_discount_pct: _discountPct(),
      p_payment_method: payMethod,
      p_payment_reference: ['UPI', 'Card'].includes(payMethod) ? payRef : null,
    });
    if (saleErr) throw saleErr;
    const bill = sale?.bill_id ? { id: sale.bill_id } : null;
    if (!isIpd && !bill) throw new Error('The sale did not return a bill — please check the bill list before dispensing again.');

    // 4b. Session 307 — Schedule H1 register: one entry per H1 drug supplied (prescriber, patient,
    // drug, quantity). A failure never undoes the sale; the pharmacist is told to record it by hand.
    await _recordControlledSupplies(payable, { rx, rxId, sale, isIpd });

    // 5. Audit
    await logAudit('dispense_prescription', 'prescriptions', rxId, {
      patient_name:   rx.patient?.name,
      medicines_count: payable.length,
      total_amount:   Number(sale?.final_amount ?? pv.total),
      payment_method: payMethod
    }, _ctx);

    // 6. ABDM M2 — create care context for Prescription FHIR type (fire-and-forget)
    // 27 Aug 2026 — same gate-removal reasoning as doctor.js's completeConsultation():
    // this merges into the visit's EXISTING VISIT-<id> care context (already proven to
    // exist with abha_address=null for a no-ABHA patient, via reception.html's
    // Scenario 2 registration-time creation) -- no new ABDM registration needed, so
    // there was never a real reason to gate this on abha_number. A no-ABHA patient's
    // dispensing now correctly enriches the same care context reception already made.
    _abdmCareContextPrescription(rx, rxId);
    // Session 183: separate Invoice care context for this dispensing bill (own
    // BILL-<id> ref, doesn't collide with the visit's Prescription-tagged context).
    // 5 Sep 2026 (Session 197) — now passes { abhaNumber, abhaAddress } distinctly,
    // matching reception.js's fix: generate_link_token no longer needs a real ABHA
    // number (live-proven against real ABDM sandbox the same session, see
    // memory session197_hip_initiated_linking_resolved.md), so a demographic-only
    // patient whose abha_address was backfilled by a prior link-confirm now gets
    // this Invoice proactively pushed too, not just left to wait for the next
    // discover/link cycle.
    // Session 296 -- no `bills` row exists for an IPD dispense (charged to the stay
    // instead), so there's nothing to tag a BILL-<id> Invoice care context to; the
    // Prescription care context above still covers it.
    if (!isIpd) {
      _abdmCareContextInvoice(bill.id, rx.patient.id, rx.visit?.id, {
        abhaNumber:  rx.patient.abha_number,
        abhaAddress: rx.patient.abha_address,
      });
    }

    // 7. Session 335: a "Dispensed" panel -- bill no., receipt no., amount, mode -- whose "Print Bill" button opens the
    // pharmacy bill FROM THAT CLICK (a window opened after the awaits above is blocked as a pop-up). No silent fallback.
    _closeReview();
    await _showDone(sale, { isIpd, payMethod, payRef, billId: bill?.id, patient: rx.patient?.name,
      labels: withLabels ? { items: payable.map(c => ({ ...c })), patient: rx.patient } : null });

    _toast(isIpd
      ? `${rx.patient?.name || 'Patient'} — dispensed, charged to the IPD stay`
      : `${rx.patient?.name || 'Patient'} — dispensed, bill generated`, 'info');
    _closeRx();
    loadQueue();
    loadUnregistered();
    // Session 307 — ready for the next prescription (was left disabled on "Processing…" after a
    // successful dispense, so the next patient needed a page reload)
    btn.disabled = false;
    btn.textContent = _RX_BTN;

  } catch (err) {
    console.error(err);
    _closeReview();
    _toast(safeErrorMessage(err, 'Please try again.'), 'error');
    btn.disabled = false;
    btn.textContent = _RX_BTN;
  }
}

// ── Session 335: Review bill / Dispensed panels (DOM nodes + textContent only) ──────────────
const _rupee = n => `₹${Number(n || 0).toFixed(2)}`;
const _MODE_TEXT = { Cash: 'Cash', UPI: 'UPI', Card: 'Card', Credit: 'Credit / Due — no receipt, balance outstanding' };
function _node(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) { if (v == null) continue; if (k === 'class') e.className = v; else e.setAttribute(k, v); }
  for (const k of kids.flat()) if (k != null) e.appendChild(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
  return e;
}
// keep Tab inside an open dialog (two-button dialogs: Back / Confirm, Done / Print)
function _trapTab(e, first, last) {
  if (e.key !== 'Tab') return;
  const items = [first, last].filter(b => b && !b.disabled && b.offsetParent !== null);
  if (!items.length) return;
  const i = items.indexOf(document.activeElement);
  e.preventDefault();
  items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
}

// Shows the server's preview; resolves true on Confirm, false on Back / Escape. The panel stays open (Confirm showing
// "Saving…") until the caller closes it with _closeReview().
function _reviewBill(pv, { isIpd, payMethod, payRef, patient, counter = false, cautions = [] }) {
  const wrap = document.getElementById('review-wrap');
  const go = document.getElementById('btn-review-confirm');
  const back = document.getElementById('btn-review-back');
  document.getElementById('review-title').textContent = isIpd ? 'Review issue to the IPD stay' : counter ? 'Review counter sale' : 'Review bill';
  document.getElementById('review-sub').textContent = [patient, isIpd ? 'charged to the IPD stay — no bill or receipt now' : null]
    .filter(Boolean).join(' · ');

  const issues = pv?.issues || [];
  const lines = pv?.lines || [];
  const body = [];
  if (!pv?.ok) {
    body.push(_node('div', { class: 'issues', role: 'alert' }, _node('strong', null, counter ? 'This cannot be sold as it is:' : 'This cannot be dispensed as it is:'),
      _node('ul', null, (issues.length ? issues : [counter ? 'Cannot sell.' : 'Cannot dispense.']).map(t => _node('li', null, t)))));
  }
  // Session 341: the server's Schedule E1 caution + high-risk reminders -- shown here, never a native confirm()
  const warns = [...(pv?.warnings || []), ...cautions];
  if (warns.length) {
    body.push(_node('div', { class: 'warn', role: 'note' }, _node('strong', null, 'Before you hand it over:'),
      _node('ul', null, warns.map(t => _node('li', null, t)))));
  }
  if (lines.length) {
    body.push(_node('table', null,
      _node('thead', null, _node('tr', null, ['Medicine', 'Batch', 'Expiry', 'Qty', 'Rate', 'Amount'].map((h, k) =>
        _node('th', { scope: 'col', class: k >= 3 ? 'num' : null }, h)))),
      _node('tbody', null, lines.map(l => _node('tr', null,
        _node('td', null, l.medicine || '—'),
        _node('td', null, l.batch_number || '—'),
        _node('td', null, l.expiry_date || '—'),
        _node('td', { class: 'num' }, String(l.qty)),
        _node('td', { class: 'num' }, _rupee(l.mrp)),
        _node('td', { class: 'num' }, _rupee(l.amount)))))));
    const tot = [_node('div', null, _node('span', null, 'Subtotal (MRP)'), _node('span', null, _rupee(pv.subtotal)))];
    if (Number(pv.discount) > 0) tot.push(_node('div', null, _node('span', null, 'Less: discount'), _node('span', null, '−' + _rupee(pv.discount))));
    const ro = Math.round(Number(pv.round_off || 0) * 100) / 100;
    if (Math.abs(ro) >= 0.005) tot.push(_node('div', null, _node('span', null, 'Round off'), _node('span', null, (ro > 0 ? '+' : '−') + _rupee(Math.abs(ro)))));
    tot.push(_node('div', { class: 'grand' }, _node('span', null, isIpd ? 'Charged to the stay' : 'Total'), _node('span', null, _rupee(pv.total))));
    body.push(_node('div', { class: 'totals' }, tot));
  }
  if (!isIpd) {
    body.push(_node('div', { class: 'note' }, 'Payment: ' + (_MODE_TEXT[payMethod] || payMethod) +
      (['UPI', 'Card'].includes(payMethod) && payRef ? ` · reference ${payRef}` : '')));
  }
  if (pv?.note) body.push(_node('div', { class: 'note' }, pv.note));
  document.getElementById('review-body').replaceChildren(...body);

  go.disabled = !pv?.ok; back.disabled = false; go.textContent = isIpd ? 'Confirm & Issue' : counter ? 'Confirm & Sell' : 'Confirm & Dispense';
  wrap.hidden = false;
  (pv?.ok ? go : back).focus();

  return new Promise(resolve => {
    const cleanup = () => { go.removeEventListener('click', onGo); back.removeEventListener('click', onBack); wrap.removeEventListener('keydown', onKey); };
    const onGo = () => {
      if (go.disabled) return;
      go.disabled = true; back.disabled = true; go.textContent = 'Saving…';   // double-click safe
      cleanup(); resolve(true);
    };
    const onBack = () => { cleanup(); wrap.hidden = true; resolve(false); };
    // fix 8: Enter = Confirm (the button's own action), unless the focus is on Back
    const onKey = e => {
      if (e.key === 'Escape' && !back.disabled) { e.preventDefault(); onBack(); }
      else if (e.key === 'Enter' && document.activeElement !== back) { e.preventDefault(); onGo(); }
      else _trapTab(e, back, go);
    };
    go.addEventListener('click', onGo); back.addEventListener('click', onBack); wrap.addEventListener('keydown', onKey);
  });
}
function _closeReview() {
  document.getElementById('review-wrap').hidden = true;
  document.getElementById('btn-review-back').disabled = false;
}

// Session 344b (TODO §137): an in-page question / notice in place of the native confirm() / alert() of the dispense flow.
// Resolves true on the OK button, false on Back / Escape (a notice -- noCancel -- has only OK). DOM nodes + textContent only.
function _ask({ title, intro, items = [], checks = [], outro, ok = 'OK', cancel = 'Back', noCancel = false, warn = false }) {
  const wrap = document.getElementById('ask-wrap');
  const yes = document.getElementById('btn-ask-yes');
  const no = document.getElementById('btn-ask-no');
  const opener = document.activeElement;
  document.getElementById('ask-title').textContent = title;
  const body = [];
  if (intro) body.push(_node('p', { class: 'sub' }, intro));
  if (items.length) body.push(_node('div', { class: warn ? 'warn' : 'note', role: 'note' }, _node('ul', null, items.map(t => _node('li', null, t)))));
  if (checks.length) body.push(_node('div', { class: 'note' }, _node('strong', null, 'Confirm:'), _node('ul', null, checks.map(t => _node('li', null, '✅ ' + t)))));
  if (outro) body.push(_node('p', { class: 'msg' }, outro));
  document.getElementById('ask-body').replaceChildren(...body);
  yes.textContent = ok; no.textContent = cancel; no.hidden = noCancel;
  wrap.hidden = false;
  yes.focus();
  return new Promise(resolve => {
    const done = v => {
      yes.removeEventListener('click', onYes); no.removeEventListener('click', onNo); wrap.removeEventListener('keydown', onKey);
      wrap.hidden = true;
      if (opener && opener.focus && document.contains(opener)) opener.focus();
      resolve(v);
    };
    const onYes = () => done(true);
    const onNo = () => done(false);
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); done(noCancel); } else _trapTab(e, no, yes); };
    yes.addEventListener('click', onYes); no.addEventListener('click', onNo); wrap.addEventListener('keydown', onKey);
  });
}

// The sale went through: bill no., receipt no., amount, mode -- and a Print Bill button that opens the bill from its
// own click. If the bill page still cannot open, the panel says so (and where to reprint it); never a short slip.
async function _showDone(sale, { isIpd, payMethod, payRef, billId, patient, counter = false, labels = null }) {
  const wrap = document.getElementById('done-wrap');
  const printBtn = document.getElementById('btn-done-print');
  const labelsBtn = document.getElementById('btn-done-labels');   // Part B2 item 3: "Bill + labels" -- every label, from this click
  const closeBtn = document.getElementById('btn-done-close');
  const msg = document.getElementById('done-msg');
  let billNo = null;
  if (billId) {
    const { data } = await supabase.from('bills').select('document_number').eq('id', billId).maybeSingle();
    billNo = data?.document_number || null;
  }
  document.getElementById('done-title').textContent = isIpd ? '✓ Issued to the IPD stay' : counter ? '✓ Sold — bill created' : '✓ Dispensed — bill created';
  closeBtn.textContent = counter ? 'Done — next sale' : 'Done — next patient';
  document.getElementById('done-sub').textContent = patient || '';
  const kv = [];
  const pair = (k, v) => { kv.push(_node('dt', null, k), _node('dd', null, v)); };
  if (isIpd) {
    pair('Charged to', `the IPD stay (${sale?.stay_charges ?? 0} line${(sale?.stay_charges ?? 0) === 1 ? '' : 's'})`);
  } else {
    pair('Bill no.', billNo || 'number pending');
    pair('Amount', _rupee(sale?.final_amount));
    pair('Payment', (_MODE_TEXT[payMethod] || payMethod) + (['UPI', 'Card'].includes(payMethod) && payRef ? ` · ${payRef}` : ''));
    pair('Receipt no.', sale?.receipt_no || (Number(sale?.balance) > 0 ? `none — balance due ${_rupee(sale.balance)}` : '—'));
  }
  document.getElementById('done-kv').replaceChildren(...kv);
  msg.textContent = ''; msg.className = 'msg';
  // Session 345c2c: an IPD dispense can come back with a tax warning (e.g. the IP-medicines exempt profile is not exempt today) --
  // the medicines ARE issued; the administrator must fix the setting before the IPD bill can be made. Shown in-page, never alert().
  if (isIpd && Array.isArray(sale?.warnings) && sale.warnings.length) {
    msg.className = 'msg err';
    msg.textContent = '⚠ ' + sale.warnings.join(' ');
  }
  printBtn.hidden = isIpd || !billId;
  labelsBtn.hidden = !labels?.items?.length;
  wrap.hidden = false;
  (!printBtn.hidden ? printBtn : !labelsBtn.hidden ? labelsBtn : closeBtn).focus();
  const onLabels = () => { if (_openLabels(labels.items, labels.patient)) { msg.className = 'msg'; msg.textContent = 'The labels opened in a new window — print them from there.'; }
    else { msg.className = 'msg err'; msg.textContent = 'The labels could not open — the browser blocked it. Allow pop-ups for this site and press "Print labels" again.'; } };

  const onPrint = () => {
    const w = window.open(`printPharmacyBill.html?billId=${encodeURIComponent(billId)}`, '_blank');
    if (w) { msg.className = 'msg'; msg.textContent = 'The bill opened in a new tab — print it from there.'; }
    else {
      msg.className = 'msg err';
      msg.textContent = 'The bill page could not open — the browser blocked it. Allow pop-ups for this site and press "Print Bill" again. '
        + 'You can also reprint it any time from 🧾 Bills' + (billNo ? ` (${billNo}).` : '.');
    }
  };
  const onClose = () => { printBtn.removeEventListener('click', onPrint); closeBtn.removeEventListener('click', onClose);
    labelsBtn.removeEventListener('click', onLabels); wrap.removeEventListener('keydown', onKey); wrap.hidden = true; };
  const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else _trapTab(e, closeBtn, !labelsBtn.hidden ? labelsBtn : printBtn); };
  printBtn.addEventListener('click', onPrint); closeBtn.addEventListener('click', onClose); labelsBtn.addEventListener('click', onLabels);
  wrap.addEventListener('keydown', onKey);
}

// ── ABDM M2 — Care context: Prescription (fire-and-forget) ───────
// Merges Prescription into existing VISIT-{id} care context.
//
// 6 Sep 2026 (Session 198) — real bug found live: the old comment's assumption
// ("no new link token — reception already sent one notification") was wrong.
// ABDM's on_carecontext payload declares hiType per entry, and reception.js's
// registration-time push for VISIT-<id> only ever declares hiType:'OPConsultation'
// — ABDM's Gateway was never told this ref would also carry Prescription, even
// though our own local care_contexts.hi_types row merges it in fine. Confirmed
// live: a single-hiType ref (Invoice) auto-fetched into the PHR app within ~16
// minutes with zero manual action; a VISIT-<id> ref with 3 real hi_types locally
// but only OPConsultation ever declared to ABDM never auto-fetched at all, even
// after ~2 hours. Now re-declares here too (same fix applied in doctor.js's
// completeConsultation() and lab.js's DiagnosticReport handler). Also fixed the
// same masked em-dash-in-display bug (Session 183/197's "ABDM-9999: Invalid
// display") — harmless before since display was never sent to ABDM directly by
// create_care_context, but generate_link_token forwards it verbatim.
async function _abdmCareContextPrescription(rx, rxId) {
  if (!abdmOn()) return;   // Session 379a
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const ABDM_HIP_FN = 'https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/abdm-hip';
    const h = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const visitId = rx.visit?.id;
    const ccRef   = visitId ? `VISIT-${visitId}` : `DISP-${rxId ?? crypto.randomUUID()}`;
    const dateStr = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day:'2-digit', month:'short', year:'numeric' });
    const display = visitId ? `OPD Visit - ${dateStr}` : `Prescription - ${dateStr}`;
    const abhaNum  = rx.patient.abha_number, abhaAddr = rx.patient.abha_address;
    const ccRes = await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({
        action: 'create_care_context', patient_id: rx.patient.id,
        visit_id: visitId ?? null, care_context_ref: ccRef,
        display, hi_types: ['Prescription'], abha_number: abhaNum, abha_address: abhaAddr,
      }),
    });
    // 6 Sep 2026 (Session 198 follow-up #2) — same read-back fix as doctor.js: reusing
    // the visit's VISIT-<id> ref here means this call can ALSO trigger abdm-hip's own
    // vitals-based WellnessRecord merge server-side, which a hardcoded ['Prescription']
    // declaration below would silently never tell ABDM about. Read the authoritative
    // merged list back instead of assuming.
    const ccData = await ccRes.json().catch(() => ({}));
    const realHiTypes = ccData?.hi_types?.length ? ccData.hi_types : ['Prescription'];
    if (abhaNum || abhaAddr) {
      await fetch(ABDM_HIP_FN, {
        method: 'POST', headers: h,
        body: JSON.stringify({
          action: 'generate_link_token', patient_id: rx.patient.id,
          abha_number: abhaNum, abha_address: abhaAddr,
          care_contexts: realHiTypes.map(t => ({ referenceNumber: ccRef, display, hiType: t })),
        }),
      });
    }
  } catch (e) { console.warn('[ABDM] prescription care context failed:', e.message); }
}

// Session 183: Invoice care context (fire-and-forget). Own ref (BILL-<id>) —
// deliberately not the visit's VISIT-<id> ref, since abdm-hip's push loop only ever
// builds hi_types[0] per care context row; reusing the visit's ref would silently
// bury Invoice behind whichever clinical type was tagged first.
//
// 27 Aug 2026 — was unconditionally gated on abhaNumber (both here and at the call
// site), reasoning "it needs its own generate_link_token call, or it sits
// linked=false forever." That reasoning predates this session's own live proof that
// User-Initiated Linking (the real PHR-app "Pull Record"/discover flow) links ANY of
// a patient's care contexts, whenever created — no generate_link_token needed at all
// for that path. Real gap found live: Bharathi N (a demographic-only patient, no
// abha_number ever recorded) pulled all her records and Invoice was the one thing
// missing, because this whole function used to no-op silently for her.
//
// 5 Sep 2026 (Session 197) — the note above about generate_link_token needing a real
// abha_number was ALSO wrong, since fixed and live-proven the same session (a real
// ABDM sandbox link token, zero abhaNumber, actually pushed a care context to a real
// PHR app + SMS — see memory session197_hip_initiated_linking_resolved.md). Takes
// { abhaNumber, abhaAddress } distinctly now, same as reception.js's
// _abdmLinkTokenAfterVerify — sending an address string into abdm-hip's
// number-typed field would silently break Number()/abhaNumToAddr() parsing there.
async function _abdmCareContextInvoice(billId, patientId, visitId, { abhaNumber, abhaAddress } = {}) {
  if (!abdmOn()) return;   // Session 379a
  if (!billId) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return;
    const ABDM_HIP_FN = 'https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/abdm-hip';
    const h = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` };
    const dateStr = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day:'2-digit', month:'short', year:'numeric' });
    const ccRef   = `BILL-${billId}`;
    // Plain hyphen, not an em-dash — Session 183 found ABDM's real careContexts[].display
    // field rejects it ("ABDM-9999: Invalid display").
    const display = `Invoice - ${dateStr}`;
    const ccRes = await fetch(ABDM_HIP_FN, {
      method: 'POST', headers: h,
      body: JSON.stringify({
        action: 'create_care_context', patient_id: patientId,
        visit_id: visitId ?? null, bill_id: billId,
        care_context_ref: ccRef, display, hi_types: ['Invoice'],
        abha_number: abhaNumber, abha_address: abhaAddress,
      }),
    });
    // 6 Sep 2026 (Session 198 follow-up #2) — same read-back fix as _abdmCareContextPrescription
    // above: visit_id is passed through even for this BILL-<id> ref, so abdm-hip's own
    // vitals check can merge WellnessRecord into it too — read the real list back.
    const ccData = await ccRes.json().catch(() => ({}));
    const realHiTypes = ccData?.hi_types?.length ? ccData.hi_types : ['Invoice'];
    if (abhaNumber || abhaAddress) {
      await fetch(ABDM_HIP_FN, {
        method: 'POST', headers: h,
        body: JSON.stringify({
          action: 'generate_link_token', patient_id: patientId,
          abha_number: abhaNumber, abha_address: abhaAddress,
          visit_id: visitId ?? null,
          care_contexts: realHiTypes.map(t => ({ referenceNumber: ccRef, display, hiType: t })),
        }),
      });
    }
  } catch (e) { console.warn('[ABDM] invoice care context failed:', e.message); }
}

// ── Session 341 (TODO §135): counter (walk-in) sale -- no prescription ─────────────────────────
// preview_counter_sale() / create_counter_sale(): the organisation comes from the signed-in user on the server; the
// server refuses NDPS / Schedule H1 / Schedule H (owner decision 3) and returns the Schedule E1 caution. Customer
// name and phone are optional (decision 4: the phone is printed on the bill and used only to find the bill later).
// Same cart, discount, payment, Review bill and Dispensed panels as a prescription; no native confirm() / alert().
function _ctrlLabel(mid) {
  const c = _ctrl.get(mid);
  if (!c) return null;
  if (c.ndps) return "NDPS — needs a doctor's prescription — use Prescriptions";
  if (c.h1)   return "Schedule H1 — needs a doctor's prescription — use Prescriptions";
  if (c.h)    return "Schedule H — needs a doctor's prescription — use Prescriptions";
  if (c.e1)   return 'Schedule E1 — to be taken under medical supervision';
  return null;
}
function _ctrlRefused(mid) { const c = _ctrl.get(mid); return !!(c && (c.ndps || c.h1 || c.h)); }

function _setMode(mode) {
  _mode = mode;
  const counter = mode === 'counter';
  document.getElementById('counter-hdr').hidden = !counter;
  document.getElementById('rx-hdr').hidden = counter;
  if (counter) document.getElementById('allergy-banner').style.display = 'none';
  document.getElementById('items-title').textContent = counter ? 'Medicines' : 'Dispense';
  document.getElementById('add-title').textContent = counter ? 'Add Medicine' : 'Add Item Manually';
  document.getElementById('btn-dispense').textContent = counter ? _CS_BTN : _RX_BTN;
  // Part B1: the boards -- a counter sale has its own customer card, the search box first (F2) and Notes; a prescription has the
  // queue on the left, "+ Add item" and the label card
  document.getElementById('disp-left').hidden = counter;
  document.getElementById('cs-left').hidden = !counter;   // Part B2 item 4: held sales, Quick add, today's counter sales
  document.getElementById('btn-hold').hidden = !counter;
  document.getElementById('btn-bill-labels').hidden = counter;
  document.body.classList.toggle('disp-counter', counter);
  document.getElementById('disp-lines-h').hidden = counter;
  document.getElementById('add-wrap').hidden = !counter;
  document.getElementById('btn-add-item').setAttribute('aria-expanded', 'false');
  document.getElementById('label-card').hidden = counter;
  document.getElementById('notes-card').hidden = !counter;
  document.getElementById('btn-next-rx').hidden = counter;
  document.getElementById('btn-reprint-last').hidden = !counter || !_lastBillId();
  document.getElementById('med-search').placeholder = counter ? 'Type medicine name… (F2)' : 'Search medicine to add…';
  document.getElementById('btn-close').title = counter ? 'Clear this sale' : 'Close';
  document.getElementById('btn-close').textContent = counter ? '✕ Clear' : '✕ Close';
  document.getElementById('btn-close').setAttribute('aria-label', counter ? 'Clear this sale' : 'Close');
}

function _resetCounter() {
  _cartItems = [];
  _counterPatient = null;
  for (const id of ['cs-name', 'cs-phone', 'cs-find']) { const e = document.getElementById(id); e.value = ''; e.disabled = false; }
  document.getElementById('cash-received').value = '';
  document.getElementById('cs-find-results').replaceChildren();
  document.getElementById('cs-patient').hidden = true;
  document.getElementById('cs-state').textContent = 'Walk-in customer — no details (both fields are optional).';
  document.getElementById('discount-pct').value = '0';
  _cancelLoads('find');
  _syncPayment();   // Part A3: a walk-in (no hospital patient) is never offered Credit / Due
  renderRxList();
}

window.openCounterSale = function() {
  _cancelLoads('rx');   // Part A1: a prescription still loading never lands on the counter sale
  _showView('work');
  setD3Active('counter');
  _activeRxId = null; _activeRx = null; _activeIpdAdmissionId = null; _cartRxId = null;
  _setMode('counter');
  document.getElementById('btn-dispense').disabled = false;
  _resetCounter();
  document.getElementById('welcome').style.display  = 'none';
  document.getElementById('d-active').style.display = 'flex';
  document.getElementById('med-search').focus();
  _renderHeld(); loadQuickAdd(); loadTodayCounter();
  _workIntoView();
};
// Part B2 item 1: on a phone the queue (or the counter's left column) comes first -- opening a prescription / the counter sale brings the
// dispensing area into view (its footer, total bar + actions, then sits at the bottom of the screen)
function _workIntoView() {
  if (window.innerWidth > 1100) return;
  const d = document.getElementById('main-panel');
  if (d) d.scrollIntoView({ block: 'start' });
}

// pharmacy-only organisation / cashier: the left panel keeps only what applies (no queue, no register filters)
function _applyCounterOnlyLayout() {
  document.getElementById('q-title').textContent = 'Pharmacy Counter';
  for (const id of ['q-count', 'q-filters', 'q-list', 'register-panel', 'q-foot', 'btn-counter']) document.getElementById(id).hidden = true;
  if (!_canRx) for (const id of ['btn-ndps', 'btn-h1']) document.getElementById(id).hidden = true;
  document.getElementById('counter-only-note').hidden = false;
}

window.counterWalkIn = function() {
  window.counterClearPatient();
  document.getElementById('cs-name').value = '';
  document.getElementById('cs-phone').value = '';
  document.getElementById('cs-state').textContent = 'Walk-in customer — no details. The bill will say "Walk-in customer".';
};

function _counterCustomerLabel() {
  if (_counterPatient) return `${_counterPatient.name} · UHID ${uhidOf(_counterPatient)}`;
  const name = document.getElementById('cs-name').value.trim();
  const phone = document.getElementById('cs-phone').value.trim();
  return [name || 'Walk-in customer', phone || null].filter(Boolean).join(' · ');
}

// optional: a patient of THIS organisation (RLS + an explicit tenant filter; the server re-checks the organisation)
let _findTimer = null;
document.getElementById('cs-find').addEventListener('input', function() {
  clearTimeout(_findTimer);
  const q = this.value.trim().replace(/[^\p{L}\p{N} /-]/gu, '');
  const box = document.getElementById('cs-find-results');
  if (q.length < 2) { box.replaceChildren(); return; }
  _findTimer = setTimeout(async () => {
    const live = _ticket('find');   // Part A1: an older search answer never replaces a newer one (or a chosen patient)
    const digits = q.replace(/\D/g, '');
    let qry = supabase.from('patients').select('id, name, uhid, phone').eq('tenant_id', tenantId).limit(8);
    qry = digits.length >= 4 && digits.length === q.replace(/[\s-]/g, '').length
      ? qry.ilike('phone', `%${digits}%`)
      : /\//.test(q) ? qry.ilike('uhid', `${q}%`) : qry.ilike('name', `%${q}%`);
    const { data, error } = await qry;
    if (!live()) return;
    if (error) { box.replaceChildren(_node('div', { class: 'cs-empty' }, safeErrorMessage(error, 'Could not search patients.'))); return; }
    if (!data?.length) { box.replaceChildren(_node('div', { class: 'cs-empty' }, 'No patient found in this organisation.')); return; }
    box.replaceChildren(...data.map(p => {
      const b = _node('button', { type: 'button', class: 'cs-hit' }, _node('strong', null, p.name || '—'),
        _node('span', null, ` · UHID ${uhidOf(p)}${p.phone ? ' · ' + p.phone : ''}`));
      b.addEventListener('click', () => { _setCounterPatient(p); box.replaceChildren(); });
      return b;
    }));
  }, 250);
});
function _setCounterPatient(p) {
  _counterPatient = p;
  document.getElementById('cs-patient-text').textContent = `${p.name || '—'} · UHID ${uhidOf(p)}`;
  document.getElementById('cs-patient').hidden = false;
  for (const id of ['cs-name', 'cs-phone']) { const e = document.getElementById(id); e.value = ''; e.disabled = true; }
  document.getElementById('cs-find').value = '';
  document.getElementById('cs-state').textContent = 'The bill is made out to this patient (their record is used — no name / phone needed).';
  _syncPayment();
}
window.counterClearPatient = function() {
  _counterPatient = null;
  _cancelLoads('find');
  document.getElementById('cs-patient').hidden = true;
  for (const id of ['cs-name', 'cs-phone']) document.getElementById(id).disabled = false;
  document.getElementById('cs-state').textContent = 'Walk-in customer — no details (both fields are optional).';
  _syncPayment();
};

async function sellCounter() {
  const payable = _cartItems.filter(c => c.qty > 0);
  if (!payable.length) { _toast('Add at least one medicine to sell', 'error'); return; }
  const unstocked = payable.filter(c => !c.medicine_id);
  if (unstocked.length) {
    _toast(`Not in this pharmacy's stock: ${unstocked.map(c => c.name).join(', ')}. Remove it or receive it through Purchase / GRN first.`, 'error');
    return;
  }
  const payMethod = document.querySelector('.pay-btn.active')?.dataset.method || 'Cash';
  const payRef    = document.getElementById('pay-ref').value.trim();
  if (payMethod === 'Credit' && !_creditAllowed()) {   // Part A3: never Credit / Due for a walk-in
    _toast('Credit / Due is only for a hospital patient chosen with "Find a hospital patient" — choose Cash, Card or UPI.', 'error');
    _syncPayment();
    return;
  }
  if (['UPI', 'Card'].includes(payMethod) && !payRef) {
    _toast('Enter the UPI / card transaction reference.', 'error');
    document.getElementById('pay-ref').focus();
    return;
  }
  const name  = document.getElementById('cs-name').value.trim();
  const phone = document.getElementById('cs-phone').value.trim();
  const args = {
    p_lines: payable.map(c => ({ medicine_id: c.medicine_id, qty: c.qty })),
    p_discount_pct: _discountPct(),
    p_customer: _counterPatient || (!name && !phone) ? null : { name: name || null, phone: phone || null },
    p_patient: _counterPatient?.id || null,
  };
  const who = _counterCustomerLabel();
  // NABH MOM.3 -- the high-risk second check, shown in the Review panel instead of a native confirm()
  const cautions = payable.filter(c => _invFor(c)?.is_high_risk)
    .map(c => `High-risk medicine — double-check the medicine, strength and quantity: ${c.name}`);

  const btn = document.getElementById('btn-dispense');
  btn.disabled = true;   // fix 8: "Processing…" only after Confirm
  const reset = () => { btn.disabled = false; btn.textContent = _CS_BTN; };
  try {
    const { data: pv, error: pvErr } = await supabase.rpc('preview_counter_sale', args);
    if (pvErr) throw pvErr;
    const ok = await _reviewBill(pv, { isIpd: false, payMethod, payRef, patient: who, counter: true, cautions });
    if (!ok) { reset(); return; }
    btn.textContent = 'Processing…';
    const { data: sale, error: saleErr } = await supabase.rpc('create_counter_sale', {
      ...args, p_payment_method: payMethod, p_payment_reference: ['UPI', 'Card'].includes(payMethod) ? payRef : null,
    });
    if (saleErr) throw saleErr;
    if (!sale?.bill_id) throw new Error('The sale did not return a bill — please check 🧾 Bills before selling again.');
    _setLastBill(sale.bill_id);   // Part B1: "Reprint last" 
    // the server wrote the bill, the stock deduction, the receipt and its audit row in ONE transaction
    _closeReview();
    await _showDone(sale, { isIpd: false, payMethod, payRef, billId: sale.bill_id, patient: who, counter: true });
    _toast(`Counter sale — bill ${sale.document_number || ''} created`, 'info');
    await loadInventory();
    _resetCounter();
    reset();
    loadTodayCounter();
  } catch (err) {
    console.error(err);
    _closeReview();
    _toast(safeErrorMessage(err, 'Please try again.'), 'error');
    reset();
  }
}

// ── Print invoice ─────────────────────────────────

// ── Close ─────────────────────────────────────────
document.getElementById('btn-close').addEventListener('click', _closeRx);

function _closeRx() {
  _cancelLoads('rx');   // Part A1: a prescription still loading never reappears after ✕
  // Session 341: ✕ on a counter sale clears it; a counter-only screen stays on the (empty) counter sale
  if (_mode === 'counter') {
    _resetCounter();
    if (_counterOnly) return;
    _setMode('rx');
  }
  _activeRxId = null;
  _activeRx   = null;
  _activeIpdAdmissionId = null;
  _cartItems  = [];
  _cartRxId   = null;
  document.getElementById('btn-dispense').disabled = false;
  document.getElementById('d-active').style.display = 'none';
  document.getElementById('welcome').style.display  = '';
  document.getElementById('discount-pct').value = '0';
  loadQueue();
}

// ── Realtime ──────────────────────────────────────
function subscribeRealtime() {
  supabase.channel('pharmacy-live')
    .on('postgres_changes', {
      event: 'INSERT', schema: 'public', table: 'prescriptions',
      filter: `tenant_id=eq.${tenantId}`
    }, payload => {
      loadQueue();
      _toast('New prescription received', 'info');
    })
    .subscribe();
}

// ── Toast ─────────────────────────────────────────
function _toast(msg, type = 'info') { notify(msg, type); }   // Session 323: shared top-layer notify()

// ── Part B1 (owner, 9 Dec 2026): the dispensary menu, the views and the keys ─────────────────────────────────────────────────────
// The pharmacist's menu (owner D1; OD17: on this home page it IS the main menu, kept for the other pages as column 1): Dashboard;
// DISPENSE; REGISTERS; STOCK; MANUFACTURE; SHIFT. A cashier (home: Finance) gets the trimmed counter menu here as column 2. An item
// that runs a part of this page is a button (d3Go); the other pages are links -- each only for the accounts whose own page lets
// them in (the destination's requireAuth: Formulary = admins only, so the pharmacist does not get it -- owner question, B1 report).
const _ROLE = getCurrentRole(), _ROLE2 = getCurrentSecondaryRole();
const _hasRole = (...rs) => _ROLE === 'super_admin' || rs.includes(_ROLE) || rs.includes(_ROLE2);
function _dispMenuGroups() {
  if (_counterOnly) {
    return [
      { label: 'Dispense', items: [
        _counterOn && { key: 'counter', label: 'Counter sale', icon: '🛒' },
        { key: 'bills', label: 'Bills & receipts', icon: '🧾' },
      ] },
      { label: 'Shift', items: [{ key: 'shift', label: 'Close my shift', icon: '🤝', href: 'shift-close.html' }] },
    ];
  }
  return [
    { label: 'Dispensary', items: [
      _hasRole('pharmacist', 'dept_admin', 'accountant', 'finance_manager') && { key: 'dash', label: 'Dashboard', icon: '📊', href: 'pharmacy-dashboard.html' },
    ] },
    { label: 'Dispense', items: [
      { key: 'rx', label: 'Prescriptions', icon: '💊' },
      _counterOn && { key: 'counter', label: 'Counter sale', icon: '🛒' },
      { key: 'ipd', label: 'IPD indents', icon: '🛏️' },
      { key: 'returns', label: 'Returns', icon: '↩️' },
    ] },
    { label: 'Registers', items: [
      { key: 'ndps', label: 'NDPS register', icon: '📕' },
      { key: 'h1', label: 'Schedule H1', icon: '📘' },
      { key: 'dreg', label: 'Dispensing register', icon: '📋' },
      { key: 'bills', label: 'Bills & receipts', icon: '🧾' },
      _hasRole('dept_admin') && { key: 'formulary', label: 'Formulary', icon: '📚', href: 'formulary-admin.html' },
    ] },
    { label: 'Stock', items: [
      { key: 'inv', label: 'Inventory', icon: '📦', href: 'inventory.html' },
      { key: 'low', label: 'Low stock', icon: '📉', href: 'inventory.html?stock=low' },
      { key: 'exp', label: 'Expiring ≤ 90 d', icon: '⏳', href: 'inventory.html?stock=expiring' },
      { key: 'grn', label: 'Purchase / GRN', icon: '📥', href: 'purchase.html' },
      { key: 'po', label: 'Purchase orders', icon: '📝', href: 'purchase-order.html' },
      { key: 'sup', label: 'Suppliers', icon: '🏭', href: 'suppliers.html' },
      { key: 'disposal', label: 'Disposal', icon: '🗑️', href: 'disposal-register.html' },
    ] },
    { label: 'Manufacture', items: [{ key: 'nirman', label: 'Aushadha Nirman', icon: '⚗️', href: 'aushadha-nirman.html' }] },
    { label: 'Shift', items: [{ key: 'shift', label: 'Close my shift', icon: '🤝', href: 'shift-close.html' }] },
  ];
}
function _mountMenu() {
  const nav = document.getElementById('d3-menu');
  if (!nav) return;
  renderD3Menu(nav, _dispMenuGroups(), { activeKey: _counterOnly ? 'counter' : 'rx', label: 'Dispensary', collapsible: true });   // owner fix 3: the ‹ › handle (OD17)
}
function _menuCounts(n) {
  if (_counterOnly) return;
  setD3Count('rx', n.opd);
  setD3Count('ipd', n.ipd);
}

// the views: the work screen (prescriptions / counter sale) or one of the full-width panels (bills, NDPS, H1)
const _PANELS = { bills: 'bills-panel', ndps: 'ndps-panel', h1: 'h1-panel' };
function _showView(v) {
  document.getElementById('disp-page').hidden = !!_PANELS[v];
  for (const [k, id] of Object.entries(_PANELS)) document.getElementById(id).style.display = k === v ? '' : 'none';
  document.getElementById('main-panel').style.display = '';
  if (_PANELS[v]) window.scrollTo(0, 0);
}
window.d3Go = function(key) {
  setD3Active(key);
  if (key === 'bills' || key === 'returns') { window.openBillsTab(key === 'returns' ? 'returns' : null); return; }
  if (key === 'ndps') { window.openNDPSTab(); return; }
  if (key === 'h1') { window.openH1Tab(); return; }
  _showView('work');
  if (key === 'counter') { window.openCounterSale(); return; }
  if (_counterOnly) return;
  if (_mode === 'counter') _closeRx();   // leaving a counter sale for the queue clears it (as ✕ Clear)
  window.setFilter(key === 'ipd' ? 'ipd' : key === 'dreg' ? 'register' : 'opd');
};
window.d3MenuToggle = d3MenuToggle;
// owner 18:52 fix 1: the total bar's ⓘ opens its note above the bar (a second click or Esc closes it)
window.toggleBillNote = function() {
  const tip = document.getElementById('bill-note'), btn = document.getElementById('bill-note-i');
  const open = tip.hidden;
  tip.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
};
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const tip = document.getElementById('bill-note');
  if (tip && !tip.hidden) { tip.hidden = true; document.getElementById('bill-note-i').setAttribute('aria-expanded', 'false'); document.getElementById('bill-note-i').focus(); }
});

// "+ Add item" (prescription) opens the search box; on a counter sale it is always open (F2)
window.toggleAddItem = function() {
  const wrap = document.getElementById('add-wrap'), btn = document.getElementById('btn-add-item');
  const open = wrap.hidden;
  wrap.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) document.getElementById('med-search').focus();
};
window.searchMedicine = function() {
  const s = document.getElementById('med-search');
  s.focus();
  s.dispatchEvent(new Event('input'));
};

// Next prescription › = the next one waiting in the list shown (never automatic)
window.nextPrescription = function() {
  const waiting = _queueRows().filter(r => r.status !== 'dispensed');
  const at = waiting.findIndex(r => r.id === _activeRxId);
  const next = waiting[at + 1] || (at === -1 ? waiting[0] : null);
  if (!next) { _toast('No more prescriptions waiting in this list.', 'info'); return; }
  window.openRx(next.id);
};

// Reprint last (counter sale): the last bill sold from THIS browser tab; the print page records it as a copy (server-numbered)
const _LAST_KEY = `disp:last-bill:${userId}`;
function _lastBillId() { try { return sessionStorage.getItem(_LAST_KEY); } catch { return null; } }
function _setLastBill(id) {
  try { sessionStorage.setItem(_LAST_KEY, id); } catch { /* not remembered */ }
  document.getElementById('btn-reprint-last').hidden = _mode !== 'counter';
}
window.reprintLast = function() {
  const id = _lastBillId();
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) { _toast('No sale from this screen yet to reprint — find older bills under Bills & receipts.', 'info'); return; }
  const w = window.open(`printPharmacyBill.html?billId=${encodeURIComponent(id)}`, '_blank');
  if (!w) _toast('The bill page could not open — allow pop-ups for this site and press Reprint last again.', 'error');
};

// View Rx: the prescription in an in-page panel (read only; viewing is not a print, so no copy number is used)
async function _showRxPanel(rxId) {
  const { data: rx, error } = await supabase.from('prescriptions')
    .select('id, created_at, prescriber_display_name, prescriber_registration_number, prescriber_identity, visit:visits(opd:opds(name)), patient:patients(name, uhid), items:prescription_items(medicine_name, dosage, frequency, duration, anupana, quantity)')
    .eq('id', rxId).maybeSingle();
  if (error || !rx) { _toast(safeErrorMessage(error, 'Could not open the prescription.'), 'error'); return; }
  const who = prescriberLabel(rx.prescriber_display_name || rx.prescriber_identity?.name, rx.visit?.opd?.name) || '—';
  const when = new Date(rx.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  await _ask({ title: `Prescription · ${rx.patient?.name || '—'}`,
    intro: `Rx #${rx.id.slice(-6).toUpperCase()} · ${uhidOf(rx.patient)} · by ${who}${rx.prescriber_registration_number ? ' · Reg. ' + rx.prescriber_registration_number : ''} · ${when}`,
    items: (rx.items || []).map(it => [it.medicine_name, it.dosage, it.frequency, it.duration, it.anupana ? `with ${it.anupana}` : '', chosenRxQuantity(it.quantity) ? `qty ${chosenRxQuantity(it.quantity)}` : '']   // 409b (§907): never the fixed 1
      .filter(Boolean).join(' · ')),
    ok: 'Close', noCancel: true });
}
window.viewRx = function() { if (_activeRxId) _showRxPanel(_activeRxId); };

// keys: F9 = the action bar's main button (Dispense & bill / Sell & print bill); F2 = the medicine search
document.addEventListener('keydown', e => {
  if (e.key !== 'F9' && e.key !== 'F2') return;
  const dialogOpen = ['review-wrap', 'done-wrap', 'ask-wrap'].some(id => !document.getElementById(id).hidden);
  const active = document.getElementById('d-active');
  if (dialogOpen || document.getElementById('disp-page').hidden || getComputedStyle(active).display === 'none') return;
  e.preventDefault();
  if (e.key === 'F9') { const b = document.getElementById('btn-dispense'); if (!b.disabled) b.click(); return; }
  const wrap = document.getElementById('add-wrap');
  if (wrap.hidden) window.toggleAddItem(); else document.getElementById('med-search').focus();
});

const _hm = iso => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
// Part B2 item 3 (owner, 10 Dec 2026): ONE label window for one line (its 🏷) or for every line (🏷 Print all labels / Bill + labels).
// Owner look, 10 Dec 2026: the label speaks plain English -- the frequency code in words (unknown codes as written), before / after food
// (the line's timing), what to take it with (anupana) and for how long, when the line has them; every value escaped.
// The window offers the Paper (SDM prints on a thermal label printer): Label 75 × 50 mm (default), 50 × 25 mm, 100 × 50 mm -- each
// label exactly one printed page (@page size, 2-3 mm margins, the text made smaller until nothing is cut off) -- or A4 · 8 per sheet
// (2 × 4, dashed cut lines). The choice is remembered in this browser. The window opens from the user's click (a window opened after
// an await is blocked as a pop-up); its controls are wired from this script (the page's CSP has no inline script).
const _FREQ_WORDS = { OD: 'Once a day', BD: 'Twice a day', TDS: 'Three times a day', QID: 'Four times a day', HS: 'At bedtime', SOS: 'When needed' };
const _freqWords = f => { const s = String(f || '').trim(); return _FREQ_WORDS[s.toUpperCase()] || s; };
const _withWords = a => String(a || '').trim().replace(/^with\s+/i, '');
function _durWords(d) {
  const s = String(d || '').trim().replace(/^for\s+/i, '');
  const m = s.match(/^(\d+)\s*(d|day|days|w|wk|wks|week|weeks|mo|month|months)\.?$/i);
  if (!m) return s;
  const n = Number(m[1]), u = m[2].toLowerCase();
  const unit = u.startsWith('d') ? 'day' : u.startsWith('w') ? 'week' : 'month';
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}
function _labelHtml(item, pt, uhid, today) {
  const row = (k, v) => v ? `<div class="lbl-row"><span class="lbl-key">${k}</span><span>${_esc(v)}</span></div>` : '';
  return `<div class="lbl">
    <div class="lbl-org">${_esc(_tenant?.name||'Ayurveda Hospital')}</div>
    <div class="lbl-patient">${_esc(pt?.name||'—')}</div>
    <div class="lbl-uhid">UHID: ${_esc(uhid)} | Date: ${_esc(today)}</div>
    <div class="lbl-med">${_esc(item.name)}</div>
    <div class="lbl-rows">
    ${row('Dose:', item.dosage)}
    ${row('How often:', _freqWords(item.frequency))}
    ${row('When:', String(item.timing || '').trim())}
    ${row('Take with:', _withWords(item.anupana))}
    ${row('For:', _durWords(item.duration))}
    ${row('Qty:', String(Number(item.qty) || 0))}
    </div>
    ${item.is_high_risk?'<div class="lbl-warn">⚠ HIGH-RISK MEDICATION — DOUBLE CHECK</div>':''}
    ${_invFor(item)?.is_schedule_e1?'<div class="lbl-warn">CAUTION: TO BE TAKEN UNDER MEDICAL SUPERVISION</div>':''}
  </div>`;
}
// w / h = the label (mm), m = the page margin (mm), pt = the starting font size, min = the smallest it may shrink to
const _LBL_PAPERS = [
  { key: 'l75',  name: 'Label 75 × 50 mm',  w: 75,  h: 50, m: 2.5, pt: 9,   min: 4 },
  { key: 'l50',  name: 'Label 50 × 25 mm',  w: 50,  h: 25, m: 2,   pt: 6.5, min: 3.5 },
  { key: 'l100', name: 'Label 100 × 50 mm', w: 100, h: 50, m: 3,   pt: 10,  min: 4 },
  { key: 'a4',   name: 'A4 · 8 per sheet',  a4: true,               pt: 10,  min: 4 },
];
const _LBL_KEY = 'ax_label_paper';
function _lblPaper(key) {
  let k = key;
  if (!k) { try { k = localStorage.getItem(_LBL_KEY); } catch { k = null; } }
  return _LBL_PAPERS.find(p => p.key === k) || _LBL_PAPERS[0];
}
// lay the labels out for one paper: the page size, the A4 sheets of 8 (or none), then each label's text made to fit its box
function _lblLayout(doc, paper) {
  doc.body.className = 'paper-' + paper.key;
  const box = paper.a4 ? { w: 89, h: 63 } : { w: paper.w - 2 * paper.m, h: paper.h - 2 * paper.m };
  doc.getElementById('lbl-page').textContent =
    `@media print{@page{size:${paper.a4 ? 'A4' : `${paper.w}mm ${paper.h}mm`};margin:${paper.a4 ? 10 : paper.m}mm}}` +
    `.lbl{width:${box.w}mm;height:${box.h}mm}`;
  const wrap = doc.getElementById('lbls');
  const labels = [...wrap.querySelectorAll('.lbl')];
  wrap.replaceChildren();
  if (paper.a4) {
    for (let i = 0; i < labels.length; i += 8) {
      const sheet = doc.createElement('div'); sheet.className = 'sheet';
      labels.slice(i, i + 8).forEach(l => { const cell = doc.createElement('div'); cell.className = 'cell'; cell.appendChild(l); sheet.appendChild(cell); });
      wrap.appendChild(sheet);
    }
  } else labels.forEach(l => wrap.appendChild(l));
  let cut = 0;
  labels.forEach(l => {
    let s = paper.pt; l.style.fontSize = s + 'pt';
    const over = () => l.scrollHeight > l.clientHeight + 1 || l.scrollWidth > l.clientWidth + 1;
    while (over() && s > paper.min) { s = Math.round((s - 0.25) * 100) / 100; l.style.fontSize = s + 'pt'; }
    if (over()) { l.dataset.overflow = '1'; cut++; } else delete l.dataset.overflow;
  });
  doc.getElementById('lbl-note').textContent = cut ? `${cut} label(s) do not fit this size — choose a larger label.` : '';
}
function _openLabels(items, pt) {
  const list = (items || []).filter(c => c && Number(c.qty) > 0 && !c.needsPick);
  if (!list.length) { notify('No medicine to label — every line has quantity 0 or no stock item chosen.', 'error'); return true; }
  const uhid  = uhidOf(pt);
  const today = new Date().toLocaleDateString('en-IN',{ timeZone: 'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'});
  const w = window.open('','_blank','width=520,height=640');
  if (!w) return false;
  const paper = _lblPaper();
  w.document.write(`<!DOCTYPE html><html><head>
    <title>${list.length === 1 ? 'Medicine Label' : 'Medicine Labels'}</title>
    <style>
      body{font-family:'DM Sans',Arial,sans-serif;margin:0;padding:10px;color:#000;background:#eef0ec}
      .lbl-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px;font-size:14px}
      .lbl-bar select,.lbl-bar button{font:inherit;min-height:40px;padding:4px 10px}
      .lbl-bar button{background:#1a4a2e;color:#fff;border:0;border-radius:6px;cursor:pointer}
      #lbl-note{color:#8b1a1a;font-weight:600}
      .lbl{box-sizing:border-box;overflow:hidden;background:#fff;line-height:1.2;overflow-wrap:anywhere;word-break:break-word}
      .paper-l75 .lbl,.paper-l50 .lbl,.paper-l100 .lbl{outline:1px solid #bbb;margin:0 0 10px}
      .paper-l75 .lbl,.paper-l50 .lbl,.paper-l100 .lbl{break-after:page;page-break-after:always}
      .lbl:last-child{break-after:auto;page-break-after:auto}
      .lbl-org{font-size:.85em;font-weight:600;text-align:center;border-bottom:1px solid #000;padding-bottom:.25em;margin-bottom:.3em}
      .lbl-patient{font-size:1.15em;font-weight:700}
      .lbl-uhid{font-size:.85em;color:#222;margin-bottom:.3em}
      .lbl-med{font-size:1.1em;font-weight:700;color:#1a4a2e;border-top:1px dashed #888;padding-top:.25em;margin-bottom:.15em}
      .lbl-row{display:flex;gap:.4em}
      .lbl-key{font-weight:600;flex:0 0 auto}
      .lbl-warn{font-size:.85em;font-weight:700;color:#8b1a1a;text-align:center;border:1px solid #c66;padding:.1em;margin-top:.25em}
      .paper-l50 .lbl-org{border-bottom:0;padding-bottom:0;margin-bottom:0}
      .paper-l50 .lbl-row{display:inline}
      .paper-l50 .lbl-row + .lbl-row::before{content:' · '}
      .paper-l50 .lbl-key{display:inline;margin-right:.25em}
      .sheet{display:grid;grid-template-columns:95mm 95mm;grid-template-rows:repeat(4,69mm);background:#fff;margin-bottom:10px;break-after:page;page-break-after:always}
      .sheet:last-child{break-after:auto;page-break-after:auto}
      .cell{box-sizing:border-box;border:1px dashed #777;padding:3mm;overflow:hidden}
      .cell .lbl{background:transparent}
      @media print{body{margin:0;padding:0;background:#fff}.lbl-bar{display:none}.paper-l75 .lbl,.paper-l50 .lbl,.paper-l100 .lbl{outline:0;margin:0}.sheet{margin:0}}
    <\/style><style id="lbl-page"><\/style><\/head><body>
    <div class="lbl-bar"><label for="lbl-paper">Paper</label>
      <select id="lbl-paper">${_LBL_PAPERS.map(p => `<option value="${_esc(p.key)}">${_esc(p.name)}</option>`).join('')}</select>
      <button type="button" id="lbl-print">🖨 Print</button><span id="lbl-note"></span></div>
    <div id="lbls">${list.map(item => _labelHtml(item, pt, uhid, today)).join('')}</div>
  <\/body><\/html>`);
  w.document.close();
  const doc = w.document;
  const sel = doc.getElementById('lbl-paper');
  sel.value = paper.key;
  _lblLayout(doc, paper);
  sel.addEventListener('change', () => {
    const p = _lblPaper(sel.value);
    try { localStorage.setItem(_LBL_KEY, p.key); } catch { /* storage off: the choice lasts for this window only */ }
    _lblLayout(doc, p);
  });
  // the window closes after a print started from its own Print button (not after any other print / preview of it)
  let fromButton = false;
  doc.getElementById('lbl-print').addEventListener('click', () => { fromButton = true; w.focus(); w.print(); });
  w.addEventListener('afterprint', () => { if (fromButton) w.close(); });
  w.focus(); doc.getElementById('lbl-print').focus();
  return true;
}
// ── NABH MOM.6 CORE — Medication Label Printing ──────────────────────────────
window.printMedLabel = function(i) {
  const item = _cartItems[Number(i)];
  if (!item) return;
  if (!_openLabels([item], _activeRx?.patient)) notify('Pop-up blocked — allow pop-ups for this site to print the label.', 'error');
};
window.printAllLabels = function() {
  if (!_activeRx) return;
  if (!_openLabels(_cartItems, _activeRx.patient)) notify('Pop-up blocked — allow pop-ups for this site to print the labels.', 'error');
};
// "Bill + labels" (board): the same dispense; its Dispensed panel then offers "Print labels" next to "Print Bill" (both from a click)
window.billAndLabels = function() {
  if (_mode !== 'rx' || document.getElementById('btn-dispense').disabled) return;
  dispense({ withLabels: true });
};

// ── Part B2 item 5 + 6: stock signals and the menu's counts ─────────────────
// Low = the Inventory page's own "Low" rule (a stock row with stock > 0 and at / under its reorder level, active medicines), so the count
// equals what Inventory › Low shows; Expiring <= 90 d = its "Expiring <= 90 days" rule. The row badge: the medicine's whole sellable
// stock is at / under its reorder level. Read once with the stock; null = could not be read (no number shown, never 0).
const _addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function _daysToExpiry(exp) {
  if (!exp) return null;
  const t = Date.parse(todayISTStr() + 'T00:00:00Z'), e = Date.parse(String(exp).slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(e) ? Math.round((e - t) / 86400000) : null;
}
function _stockSignals(rows) {
  const card = document.getElementById('low-card');
  if (!rows) { _lowMeds = new Set(); card.hidden = true; if (!_counterOnly) { setD3Count('low', null); setD3Count('exp', null); } return; }
  const active = rows.filter(r => r.medicine && r.medicine.is_active !== false);
  const today = todayISTStr(), in90 = _addDays(today, 90);
  const lowRows = active.filter(r => { const t = Number(r.reorder_level) || 0; return Number(r.stock_quantity) > 0 && Number(r.stock_quantity) <= t && t > 0; });
  const expRows = active.filter(r => r.expiry_date && r.expiry_date <= in90 && r.expiry_date >= today);
  const per = new Map();
  for (const r of active) {
    if (r.is_student_batch) continue;
    const m = per.get(r.medicine_id) || { stock: 0, reorder: 0 };
    m.stock += Math.max(0, Number(r.stock_quantity) || 0); m.reorder = Math.max(m.reorder, Number(r.reorder_level) || 0);
    per.set(r.medicine_id, m);
  }
  _lowMeds = new Set([...per].filter(([, m]) => m.reorder > 0 && m.stock > 0 && m.stock <= m.reorder).map(([mid]) => mid));
  if (!_counterOnly) { setD3Count('low', lowRows.length); setD3Count('exp', expRows.length); }
  const canInv = _hasRole('pharmacist', 'dept_admin', 'accountant', 'finance_manager');
  card.hidden = !lowRows.length || !canInv || _counterOnly;
  if (!card.hidden) {
    const names = [...new Set(lowRows.map(r => r.medicine.name))];
    document.getElementById('low-card-t').textContent = `Stock low — ${names[0]}${names.length > 1 ? ` + ${names.length - 1} more` : ''}`;
    document.getElementById('low-card-n').textContent = String(lowRows.length);
    card.setAttribute('aria-label', `Stock low: ${lowRows.length} stock row${lowRows.length === 1 ? '' : 's'} at or under the reorder level — open Inventory`);
  }
}
async function loadReturnsWaiting() {
  if (_counterOnly) return;
  const { count, error } = await supabase.from('pharmacy_returns').select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId).eq('status', 'pending');
  setD3Count('returns', error ? null : (count || 0));
}

// ── Part B2 item 4: Hold sale (this browser tab only, in memory), Quick add, Today's counter sales ─────
const _HOLD_MAX = 5;
const _held = [];
const _cartTotal = items => items.reduce((a, c) => a + (Number(c.qty) || 0) * (Number(c.price) || 0), 0);
function _renderHeld() {
  const card = document.getElementById('cs-held-card');
  card.hidden = !_held.length;
  document.getElementById('cs-held-n').textContent = String(_held.length);
  document.getElementById('cs-held-list').replaceChildren(..._held.map((h, i) => {
    const who = h.patient ? `${h.patient.name || '—'} · UHID ${uhidOf(h.patient)}` : h.name || 'Walk-in customer';
    const n = h.items.length;
    return _node('li', { class: 'disp-held-row' },
      _node('span', { class: 'badge d3-badge-amber' }, 'HELD'),
      _node('span', { class: 'disp-held-t' }, _node('strong', null, who),
        _node('span', null, ` · ${n} item${n === 1 ? '' : 's'} · ${_rupee(_cartTotal(h.items))} · held ${_hm(h.at)}`)),
      _node('button', { type: 'button', class: 'd3-btn d3-btn-outline d3-btn-sm', 'data-onclick': 'recallHeld', 'data-onclick-a0': String(i) }, 'Recall'),
      _node('button', { type: 'button', class: 'd3-btn d3-btn-ghost d3-btn-sm', 'data-onclick': 'discardHeld', 'data-onclick-a0': String(i) }, 'Discard'));
  }));
}
window.holdSale = function() {
  if (_mode !== 'counter' || document.getElementById('btn-dispense').disabled) return;
  if (!_cartItems.length) { _toast('Nothing to hold — add a medicine first.', 'error'); return; }
  if (_held.length >= _HOLD_MAX) { _toast(`At most ${_HOLD_MAX} sales can be held — recall or discard one first.`, 'error'); return; }
  _held.push({ at: new Date().toISOString(), items: _cartItems.map(c => ({ ...c })), patient: _counterPatient,
    name: document.getElementById('cs-name').value.trim(), phone: document.getElementById('cs-phone').value.trim(),
    disc: document.getElementById('discount-pct').value });
  _resetCounter();
  _renderHeld();
  _toast('Sale held — recall it from Held sales (this screen only).', 'info');
  document.getElementById('med-search').focus();
};
window.recallHeld = function(i) {
  const h = _held[Number(i)];
  if (!h) return;
  if (_cartItems.length) { _toast('Hold or clear the current sale first, then recall the held one.', 'error'); return; }
  _held.splice(Number(i), 1);
  _resetCounter();
  _cartItems = h.items.map(c => ({ ...c }));
  if (h.patient) _setCounterPatient(h.patient);
  else { document.getElementById('cs-name').value = h.name; document.getElementById('cs-phone').value = h.phone; }
  document.getElementById('discount-pct').value = h.disc || '0';
  _renderHeld();
  renderRxList();
  _toast('Held sale recalled — check the quantities and sell.', 'info');
};
window.discardHeld = async function(i) {
  const h = _held[Number(i)];
  if (!h) return;
  const ok = await _ask({ title: 'Discard this held sale?', items: h.items.map(c => `${c.name} × ${c.qty}`),
    outro: 'Nothing was billed or taken from stock. The held sale is removed from this tab.', ok: 'Discard', cancel: 'Keep', warn: true });
  if (!ok) return;
  const at = _held.indexOf(h);
  if (at >= 0) _held.splice(at, 1);
  _renderHeld();
};

function _addInvToCart(i) {
  const have = _cartItems.find(c => c.medicine_id === i.medicine_id && !c.fromRx);
  if (have) have.qty = (Number(have.qty) || 0) + 1;
  else _cartItems.push({ medicine_id: i.medicine_id, name: i.medicine.name, price: Number(i.mrp) || 0, stock: Number(i.stock_quantity) ?? null,
    gst_pct: Number(i.gst_percent) || 0, cost_price: Number(i.cost_price) || 0, qty: 1, dosage: '', frequency: '', duration: '', anupana: '',
    is_high_risk: !!i.is_high_risk, fromRx: false });
  renderRxList();
}
window.quickAdd = function(mid) {
  const i = _inventory.find(x => x.medicine_id === String(mid));
  if (!i || _mode !== 'counter') return;
  _addInvToCart(i);
};
// the most-sold medicines of this organisation's counter sales of the last 30 days (counted by the bills they were on); only the ones
// in stock now and sellable without a prescription
async function loadQuickAdd() {
  const box = document.getElementById('cs-quick');
  const live = _ticket('quick');
  const since = istDayStartUTC(_addDays(todayISTStr(), -30));
  const { data: bl, error: e1 } = await supabase.from('bills').select('id').eq('tenant_id', tenantId).eq('bill_type', 'pharmacy')
    .eq('sale_channel', 'counter').gte('created_at', since).order('created_at', { ascending: false }).limit(200);
  let lines = [], e2 = null;
  if (!e1 && bl?.length) {
    const r = await supabase.from('bill_items').select('bill_id, medicine_id').eq('tenant_id', tenantId).in('bill_id', bl.map(b => b.id)).not('medicine_id', 'is', null);
    lines = r.data || []; e2 = r.error;
  }
  if (!live()) return;
  if (e1 || e2) { box.replaceChildren(_node('span', { class: 'disp-hint' }, 'Could not load the most-sold list.')); return; }
  const bills = new Map();
  for (const l of lines) { const s = bills.get(l.medicine_id) || new Set(); s.add(l.bill_id); bills.set(l.medicine_id, s); }
  const top = [...bills].sort((a, b) => b[1].size - a[1].size)
    .map(([mid]) => _inventory.find(x => x.medicine_id === mid))
    .filter(i => i && Number(i.stock_quantity) > 0 && !_ctrlRefused(i.medicine_id)).slice(0, 8);
  if (!top.length) { box.replaceChildren(_node('span', { class: 'disp-hint' }, 'No counter sales in the last 30 days yet — search above (F2).')); return; }
  box.replaceChildren(...top.map(i => _node('button', { type: 'button', class: 'disp-chip', 'data-onclick': 'quickAdd', 'data-onclick-a0': i.medicine_id,
    'aria-label': `Add ${i.medicine.name}` }, i.medicine.name)));
}
// today's counter sales (IST day): count, Gross / Returns / Net -- returns counted on the day they were COMPLETED (owner, 6 Oct 2026),
// the three latest bills, and "All today's bills ›" = Bills & receipts, Today, Counter sale
async function loadTodayCounter() {
  const live = _ticket('today');
  const from = istDayStartUTC(todayISTStr());
  const [b, r] = await Promise.all([
    supabase.from('bills').select('id, document_number, final_amount, created_at, recipient_name, payment_method').eq('tenant_id', tenantId)
      .eq('bill_type', 'pharmacy').eq('sale_channel', 'counter').gte('created_at', from).order('created_at', { ascending: false }).limit(1000),
    supabase.from('pharmacy_returns').select('bill_id, amount').eq('tenant_id', tenantId).eq('status', 'completed').gte('completed_at', from).limit(1000),
  ]);
  let retC = 0, e3 = null;
  if (!b.error && !r.error && r.data?.length) {
    const ids = [...new Set(r.data.map(x => x.bill_id))];
    const c = await supabase.from('bills').select('id').eq('tenant_id', tenantId).eq('sale_channel', 'counter').in('id', ids);
    e3 = c.error;
    const cs = new Set((c.data || []).map(x => x.id));
    retC = r.data.filter(x => cs.has(x.bill_id)).reduce((a, x) => a + Math.round((Number(x.amount) || 0) * 100), 0);
  }
  if (!live()) return;
  const sum = document.getElementById('cs-today-sum'), list = document.getElementById('cs-today-list');
  if (b.error || r.error || e3) {
    document.getElementById('cs-today-n').textContent = '';
    sum.replaceChildren(_node('span', { class: 'disp-hint' }, 'Could not load today’s counter sales.'));
    list.replaceChildren(); return;
  }
  const rows = b.data || [];
  const grossC = rows.reduce((a, x) => a + Math.round((Number(x.final_amount) || 0) * 100), 0);
  document.getElementById('cs-today-n').textContent = `${rows.length} bill${rows.length === 1 ? '' : 's'}`;
  sum.replaceChildren(
    _node('span', null, _node('span', { class: 'disp-tb-l' }, 'Gross '), _node('strong', null, _rupee(grossC / 100))),
    _node('span', null, _node('span', { class: 'disp-tb-l' }, 'Returns '), _node('strong', null, '− ' + _rupee(retC / 100))),
    _node('span', null, _node('span', { class: 'disp-tb-l' }, 'Net '), _node('strong', null, _rupee((grossC - retC) / 100))));
  list.replaceChildren(...(rows.length ? rows.slice(0, 3).map(x => _node('li', { class: 'disp-today-row' },
    _node('span', { class: 'disp-today-no' }, `${x.document_number || 'number pending'} · ${_rupee(x.final_amount)}`),
    _node('span', { class: 'disp-today-at' }, _hm(x.created_at)),
    _node('span', { class: 'disp-today-sub' }, `${x.recipient_name || 'Walk-in'} · ${x.payment_method || '—'}`)))
    : [_node('li', { class: 'disp-hint' }, 'No counter sale yet today.')]));
}
window.openTodayCounterBills = function() {
  window.openBillsTab();
  const k = document.getElementById('bl-kind');
  if (k && !k.closest('div').hidden) k.value = 'counter';
  window.blRange('today');
};

// ── Boot ──────────────────────────────────────────
// Session 341: the organisation's counter-sale switch (tenants.modules.counter_sale; not set = ON -- owner decision
// 5 Oct 2026). The server refuses a counter sale when it is OFF; here it only decides what is shown.
const { data: _tenantRow } = await supabase.from('tenants').select('modules').eq('id', tenantId).maybeSingle();
const _counterOn = _tenantRow?.modules?.counter_sale !== false;
_mountMenu();   // Part B1
// owner hands-on fix 5: which path today's pharmacy bill takes -- the server's _billing_regime_pharmacy rule (the platform switch for the
// pharmacy path AND the organisation's GST + pharmacy go-live dates, both on or before today, IST). Read only; null = unknown.
try {
  const [gp, ts] = await Promise.all([
    supabase.from('gst_billing_paths').select('on_gst_path').eq('bill_path', 'pharmacy').maybeSingle(),
    supabase.from('tenant_tax_settings').select('gst_go_live_date, pharmacy_gst_go_live_date').eq('tenant_id', tenantId).maybeSingle(),
  ]);
  if (!gp.error && !ts.error) {
    const d = todayISTStr(), a = ts.data?.gst_go_live_date, b = ts.data?.pharmacy_gst_go_live_date;
    _regime = gp.data?.on_gst_path && a && b && d >= a && d >= b ? 'gst_v1' : 'legacy';
  }
} catch { _regime = null; }
// Part B1 (inventory T40): the pharmacy dashboard only for the roles its page lets in (a cashier was offered it, then refused)
document.getElementById('lnk-dashboard').hidden = !_hasRole('pharmacist', 'dept_admin', 'accountant', 'finance_manager');
// a counter-only screen (pharmacy-only organisation, or a cashier) has no prescription queue at all
if (_counterOnly) {
  await loadInventory();
  _applyCounterOnlyLayout();
  if (_counterOn) window.openCounterSale();
  else {
    document.getElementById('welcome-title').textContent = 'Counter sale is switched off';
    document.getElementById('welcome-sub').textContent = 'Counter sale is switched off for this organisation — ask your administrator.';
  }
} else {
  if (!_counterOn) document.getElementById('btn-counter').hidden = true;
  await Promise.all([loadInventory(), loadQueue(), loadReturnsWaiting()]);
  subscribeRealtime();
}

// ── NABH MOM.3 CORE — NDPS / Schedule H Register ─────────────────────────────
let _ndpsMeds = [];

window.openNDPSTab = async function() {
  _showView('ndps');
  await loadNDPSMeds();
  await loadNDPSRegister();
};

window.closeNDPSTab = function() {
  _showView('work');
  setD3Active(_mode === 'counter' ? 'counter' : 'rx');
};

async function loadNDPSMeds() {
  const { data } = await supabase.from('inventory')
    .select('id,medicine_id,stock_quantity,medicine:medicines(name)')
    .eq('tenant_id',tenantId).eq('is_ndps',true);   // Session 307 — NDPS drugs, not Schedule H
  _ndpsMeds = data || [];
  const sel = document.getElementById('ndps-med-sel');
  sel.innerHTML = '<option value="">— Select NDPS drug —</option>' +
    _ndpsMeds.map(m => `<option value="${m.id}">${_esc(m.medicine?.name||'—')} (Stock: ${m.stock_quantity||0})</option>`).join('');
}

async function loadNDPSRegister() {
  const { data } = await supabase.from('ndps_register')
    .select('*,profiles!created_by(full_name)')
    .eq('tenant_id',tenantId)
    .order('entry_no',{ascending:false})
    .limit(50);
  const el = document.getElementById('ndps-list');
  if (!data?.length) { el.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;font-size:13px">No entries yet.</div>'; return; }
  const typeColor = {opening:'#1a4080',received:'#27ae60',dispensed:'#e74c3c',returned:'#f39c12',written_off:'#888',correction:'#8b1a6b'};
  el.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px">
    <thead><tr style="background:#f5faf7"><th style="padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)">Date</th><th style="padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)">Drug</th><th style="padding:6px 10px;text-align:center;border-bottom:1.5px solid var(--border)">Type</th><th style="padding:6px 10px;text-align:right;border-bottom:1.5px solid var(--border)">Qty</th><th style="padding:6px 10px;text-align:right;border-bottom:1.5px solid var(--border)">Balance</th><th style="padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)">By</th></tr></thead>
    <tbody>${data.map(r=>`<tr class="${corrRowClass(r)}"><td style="padding:6px 10px;border-bottom:1px solid #f0f4f2">${r.transaction_date}${corrCell('ndps_register', r)}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;font-weight:600">${_esc(r.medicine_name)}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;text-align:center"><span style="font-size:10px;font-weight:700;color:${typeColor[r.transaction_type]||'#888'};background:${typeColor[r.transaction_type]||'#888'}18;padding:2px 7px;border-radius:10px;text-transform:uppercase">${r.transaction_type}</span></td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;text-align:right">${r.quantity} ${_esc(r.unit||'')}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;text-align:right;font-weight:700">${r.balance}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #f0f4f2;color:var(--text-muted)">${_esc(r.profiles?.full_name||'—')}</td></tr>`).join('')}
    </tbody></table>`;
}

window._ndpsUpdateBalance = async function() {
  const invId = document.getElementById('ndps-med-sel').value;
  if (!invId) return;
  const { data } = await supabase.from('ndps_register')
    .select('balance').eq('tenant_id',tenantId)
    .eq('medicine_id', _ndpsMeds.find(m=>m.id===invId)?.medicine_id)
    .order('entry_no',{ascending:false}).limit(1).maybeSingle();
  // Session 306 — the balance is the register's own running figure (computed by the server);
  // pharmacy stock is NOT a stand-in. An empty register starts with an Opening balance entry.
  document.getElementById('ndps-current-balance').textContent = data ? data.balance : '0 (start with Opening balance)';
};

window.saveNDPSEntry = async function() {
  const invId  = document.getElementById('ndps-med-sel').value;
  const type   = document.getElementById('ndps-type').value;
  const qty    = parseFloat(document.getElementById('ndps-qty').value);
  const notes  = document.getElementById('ndps-notes').value.trim();
  if (!invId || !qty) { _toast('Select drug and enter quantity','error'); return; }
  const inv = _ndpsMeds.find(m => m.id === invId);
  if (!inv) return;
  // Session 306 — the server computes the running balance (and refuses a negative one) under a
  // per-medicine lock; this pre-check only saves a round trip.
  const currentBalance = parseFloat(document.getElementById('ndps-current-balance').textContent) || 0;
  const newBalance = ['received','opening'].includes(type) ? currentBalance + qty : currentBalance - qty;
  if (newBalance < 0) { _toast('Insufficient balance in register','error'); return; }
  const { error } = await supabase.from('ndps_register').insert({
    tenant_id: tenantId, medicine_id: inv.medicine_id, medicine_name: inv.medicine?.name,
    transaction_type: type, quantity: qty, unit: 'units', balance: newBalance,
    notes: notes || null, created_by: userId,
    transaction_date: _ndpsPending?.sale_date || todayLocalStr(),
    patient_id: _ndpsPending?.patient_id || null, prescription_ref: _ndpsPending?.prescription_id || null,
  });
  if (error) { _toast(safeErrorMessage(error, 'Could not save NDPS entry.'),'error'); return; }
  _toast('NDPS entry saved','success');
  if (_ndpsPending) { _ndpsPending = null; _setRecordNote('ndps', ''); loadUnregistered(); }
  document.getElementById('ndps-qty').value = '';
  document.getElementById('ndps-notes').value = '';
  await loadNDPSRegister();
  await window._ndpsUpdateBalance();   // Session 306 — refresh the running balance shown for the next entry
};


// ── Session 307 — Schedule H1 register ───────────────────────────────────────
// Every H1 drug supplied is recorded: prescriber (name, reg. no.), patient, drug, quantity. Kept 3 years.
// Session 409b (§901): "Prescribed 30 tab · Dispensed 1 pack (100 tab)" for a prescribed line handed over in a larger amount, else null
function _overText(c) {
  if (!c?.fromRx) return null;
  const agg = c.medicine_id ? _inventory.find(x => x.medicine_id === c.medicine_id) : null;
  return overDispenseText(c.rxLine, agg?.medicine || null, c.qty);
}
function _invFor(c) {
  return _inventory.find(i => i.id === c.id || (c.medicine_id && i.medicine_id === c.medicine_id));
}

// Part A4: a line is H1 / NDPS when ANY stock row of its medicine is flagged (the counter-sale rule) or its lead batch is
function _ctrlOf(c) {
  const k = _ctrl.get(c.medicine_id) || {};
  const inv = _invFor(c);
  return { h1: !!(k.h1 || inv?.is_schedule_h1), ndps: !!(k.ndps || inv?.is_ndps) };
}
function _controlledLines(payable) { return payable.filter(c => { const k = _ctrlOf(c); return k.h1 || k.ndps; }); }

// Part A4 (owner, 8 Dec 2026): the batches the SALE actually took, per cart line -- [{ inventory_id, batch_number, qty }], or null
// when they cannot be known for certain (then the entry is made without a batch and the pharmacist is told; never a guessed batch).
//   OPD: create_pharmacy_sale returns its bill lines (one per batch, in the order of the lines sent; description = the medicine's name).
//   IPD: no bill -- the stay charges of this prescription carry the batch (inventory_id).
async function _saleBatches(payable, { rxId, sale, isIpd }) {
  const out = new Map(payable.map(c => [c, null]));
  const nameOf = mid => _invRows.find(r => r.medicine_id === mid)?.medicine?.name ?? null;
  const invIdOf = (mid, batch) => {
    const rows = _invRows.filter(r => r.medicine_id === mid && batch && r.batch_number === batch);
    return rows.length === 1 ? rows[0].id : null;
  };
  if (!isIpd) {
    const lines = Array.isArray(sale?.lines) ? [...sale.lines].sort((a, b) => Number(a.line_no) - Number(b.line_no)) : null;
    if (!lines) return out;
    const got = new Map();
    let k = 0;
    for (const c of payable) {
      const name = nameOf(c.medicine_id);
      const pieces = [];
      let sum = 0;
      while (sum < c.qty && k < lines.length) {
        const l = lines[k++];
        if (name && l.medicine !== name) return out;   // the server's order is not what was sent: know nothing rather than guess
        pieces.push({ inventory_id: invIdOf(c.medicine_id, l.batch_number), batch_number: l.batch_number || null, qty: Number(l.qty) });
        sum += Number(l.qty);
      }
      if (sum !== Number(c.qty)) return out;
      got.set(c, pieces);
    }
    if (k !== lines.length) return out;
    return got;
  }
  const admId = sale?.ipd_admission_id;
  if (!admId) return out;
  const { data: ch, error } = await supabase.from('ipd_stay_charges')
    .select('inventory_id, quantity, status').eq('tenant_id', tenantId).eq('ipd_admission_id', admId)
    .eq('source', 'pharmacy').eq('source_ref_id', rxId);
  if (error || !ch?.length) return out;
  const ids = [...new Set(ch.map(r => r.inventory_id).filter(Boolean))];
  const { data: inv, error: invErr } = await supabase.from('inventory').select('id, medicine_id, batch_number').eq('tenant_id', tenantId).in('id', ids);
  if (invErr) return out;
  const byId = new Map((inv || []).map(r => [r.id, r]));
  for (const c of payable) {
    if (payable.filter(x => x.medicine_id === c.medicine_id).length !== 1) continue;   // the same medicine twice: not certain
    const mine = ch.filter(r => r.status !== 'voided' && byId.get(r.inventory_id)?.medicine_id === c.medicine_id);
    const sum = mine.reduce((s, r) => s + Number(r.quantity || 0), 0);
    if (sum !== Number(c.qty)) continue;
    out.set(c, mine.map(r => ({ inventory_id: r.inventory_id, batch_number: byId.get(r.inventory_id)?.batch_number || null, qty: Number(r.quantity) })));
  }
  return out;
}

async function _recordControlledSupplies(payable, { rx, rxId, sale, isIpd }) {
  const items = payable.map(c => ({ c, k: _ctrlOf(c) }));
  const h1   = items.filter(x => x.k.h1);
  const ndps = items.filter(x => x.k.ndps);
  if (!h1.length && !ndps.length) return;
  const pt = rx?.patient || {};
  const problems = [], notices = [];
  let notSaved = false;   // a register entry was NOT written (vs written without a batch number)
  // ALL lines sold, in the order sent (the sale's bill lines follow that order), then only the H1 / NDPS ones are used
  const batches = await _saleBatches(payable, { rxId, sale, isIpd });
  const piecesOf = c => {
    const p = batches.get(c);
    if (p) return p;
    problems.push(`${c.name}: the batch taken could not be confirmed — the register entry was made without a batch number. Correct it with the batch printed on the bill.`);
    return [{ inventory_id: null, batch_number: null, qty: Number(c.qty) }];
  };

  // the prescriber of THIS prescription (frozen when it was written), never the visit's doctor
  const prescriberId = rx?.doctor_id || null;
  let prescriberName = rx?.prescriber_display_name || rx?.prescriber_identity?.name || null;
  const regNo = rx?.prescriber_registration_number || null;
  let prescriberAddr = null;
  if (prescriberId) {
    const { data } = await supabase.from('profiles').select('full_name, address').eq('id', prescriberId).maybeSingle();
    prescriberName = prescriberName || data?.full_name || null;
    prescriberAddr = data?.address || null;
  }
  if (!regNo && prescriberName) {
    notices.push(`The prescriber’s registration number is not on this prescription (${prescriberName}). The register entry was made without it — ask the doctor for it and add it with “Correct entry”.`);
  }

  // NDPS — one "dispensed" line per batch taken; the server works out the running balance (and refuses a negative one, e.g.
  // when the register has no opening balance yet).
  for (const { c } of ndps) {
    const rows = piecesOf(c).map(p => ({
      tenant_id: tenantId, medicine_id: c.medicine_id, medicine_name: c.name, transaction_type: 'dispensed',
      quantity: p.qty, unit: 'units', balance: 0, batch_number: p.batch_number,
      patient_id: pt.id || null, prescription_ref: rxId, transaction_date: todayLocalStr(),
      notes: `Dispensed at the counter — ${pt.name || 'patient'} · prescriber ${prescriberName || 'not known'}${regNo ? ` (Reg. ${regNo})` : ' (registration number not on the prescription)'}`,
    }));
    for (const row of rows) {
      const { error } = await supabase.from('ndps_register').insert(row);
      if (error) { notSaved = true; problems.push(`NDPS register — ${c.name}: ${safeErrorMessage(error, 'not saved')}`); }
    }
  }

  // H1 — one entry per batch taken, with the prescription's prescriber
  if (h1.length) {
    if (!prescriberName) {
      notSaved = true;
      problems.push(`H1 register — ${h1.map(x => x.c.name).join(', ')}: the prescriber could not be found on the prescription. Record it by hand with the prescriber's name and registration number from the prescription.`);
    } else {
      const rows = h1.flatMap(({ c }) => piecesOf(c).map(p => ({
        tenant_id: tenantId, medicine_id: c.medicine_id, inventory_id: p.inventory_id,
        medicine_name: c.name, batch_number: p.batch_number, quantity: p.qty,
        patient_id: pt.id || null, patient_name: pt.name || '', patient_address: pt.address || null,
        prescriber_id: prescriberId, prescriber_name: prescriberName, prescriber_reg_no: regNo,
        prescriber_address: prescriberAddr, prescription_id: rxId,
      })));
      const { error } = await supabase.from('schedule_h1_register').insert(rows);
      if (error) { notSaved = true; problems.push(`H1 register — ${h1.map(x => x.c.name).join(', ')}: ${safeErrorMessage(error, 'not saved')}`); }
    }
  }

  // The sale itself stands; what didn't reach a register shows in "Dispensed — not in register".
  // Session 344b (TODO §137): an in-page panel (was a native alert()); the dispense waits for OK, as it did before
  if (problems.length) {
    await _ask({ title: notSaved ? 'Dispensed, but not recorded in the register' : 'Dispensed — the register entry needs correcting', items: [...new Set([...problems, ...notices])],
      outro: 'A missing entry is listed under "Dispensed — not in register" on this page. Record or correct it today.', ok: 'OK', noCancel: true, warn: true });
  } else if (notices.length) {
    await _ask({ title: 'Dispensed and recorded — registration number missing', items: notices, ok: 'OK', noCancel: true, warn: true });
  }
}

// Session 334 -- pharmacy bills & receipts of any date (the server shows a pharmacist pharmacy bills only)
// Session 344b: + the Return / Cancel panel and the returns waiting for approval (js/modules/pharmacy/). Who may decide a return is
// the server's answer, never this page's.
// Part B1 (owner, 9 Dec 2026, board pharmacy_bills.png): a view of this page -- the list of pharmacy bills (search; Today / This week /
// Custom; Rx / Counter -- no IPD filter, owner D2: an IPD dispense bills to the admission), the chosen bill's details (Reprint COPY =
// the print page, which records the copy on the server; View Rx in-page), the embedded per-line return (refund in the mode the bill was
// paid, owner D3; the server decides), the returns waiting for approval, and the any-date Visits & Bills search.
let _billsMounted = false, _retPanel = null, _retQueue = null;
const _BL_PAGE = 30;
const _bl = { range: 'today', offset: 0, rows: [], seq: 0, current: null, timer: null };
const _blRupee = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const _blWhen = iso => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const _blTime = iso => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
function _blStatus(b) {
  const ret = Number(b.returned_amount) || 0, fin = Number(b.final_amount) || 0;
  if (b.status === 'cancelled') return { t: 'Cancelled', c: 'd3-badge-urgent' };
  if (ret > 0 && ret >= fin) return { t: 'Refunded', c: 'd3-badge-urgent' };
  if (ret > 0) return { t: 'Part returned', c: 'd3-badge-amber' };
  if (b.status === 'paid') return { t: 'Paid', c: 'd3-badge-ok' };
  if (b.status === 'partial') return { t: 'Part paid', c: 'd3-badge-amber' };
  return { t: String(b.status || '—'), c: 'd3-badge-info' };
}
function _blPeriod() {
  const today = todayISTStr();
  if (_bl.range === 'week') {
    const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() - 6);
    return { from: d.toLocaleDateString('en-CA'), to: today }; // ist-ok: local calendar date, same day everywhere
  }
  if (_bl.range === 'custom') {
    const f = document.getElementById('bl-from').value || today, t = document.getElementById('bl-to').value || today;
    return f <= t ? { from: f, to: t } : { from: t, to: f };
  }
  return { from: today, to: today };
}
const _BL_COLS = 'id, document_number, document_type, created_at, final_amount, status, sale_channel, recipient_name, recipient_phone, patient_id, returned_amount, payment_method, payment_mode, prescription_id, created_by';
// a bill number / UHID (has a "/") searches ALL dates; a name or phone the chosen period (the Visits & Bills rule)
async function _blQuery() {
  const q = document.getElementById('bl-q').value.trim();
  const kind = _counterOnly ? 'counter' : document.getElementById('bl-kind').value;
  const base = () => {
    let x = supabase.from('bills').select(_BL_COLS).eq('tenant_id', tenantId).eq('bill_type', 'pharmacy');
    if (kind) x = x.eq('sale_channel', kind);
    return x;
  };
  const { from, to } = _blPeriod();
  const inPeriod = x => x.gte('created_at', istDayStartUTC(from)).lt('created_at', istDayStartUTC(_nextDay(to)));
  if (!q) {
    const r = await inPeriod(base()).order('created_at', { ascending: false }).range(_bl.offset, _bl.offset + _BL_PAGE - 1);
    return { rows: r.data || [], error: r.error, more: (r.data || []).length === _BL_PAGE };
  }
  const like = `%${q.replace(/[%_\\]/g, m => '\\' + m)}%`;
  const allDates = q.includes('/');
  const scope = x => (allDates ? x : inPeriod(x)).order('created_at', { ascending: false }).limit(100);
  const pq = allDates ? supabase.from('patients').select('id').eq('tenant_id', tenantId).ilike('uhid', like).limit(50)
    : Promise.all([supabase.from('patients').select('id').eq('tenant_id', tenantId).ilike('name', like).limit(50),
      supabase.from('patients').select('id').eq('tenant_id', tenantId).ilike('phone', like).limit(50)]);
  const reads = allDates
    ? [scope(base().ilike('document_number', like))]
    : [scope(base().ilike('recipient_name', like)), scope(base().ilike('recipient_phone', like))];
  // owner hands-on fix 9: a number (bill / receipt RCPT/ / return RTN/ / credit note) or a UHID also goes through the server's own
  // any-date Visits & Bills search (search_visits_bills: every series of this organisation, the receipt and return numbers, the
  // credit-note hint) -- the abilities of the old bottom search, in this one box
  let hint = null, found = [];
  if (allDates) {
    const sv = await supabase.rpc('search_visits_bills', { p_q: q, p_from: null, p_to: null, p_all_dates: true });
    if (!sv.error && sv.data?.hint === 'credit_note') hint = 'credit_note';
    if (!sv.error) for (const r of sv.data?.rows || []) for (const b of r.bills || []) {
      if (b.bill_type && b.bill_type !== 'pharmacy') continue;
      found.push({ ...b, patient_id: b.patient_id ?? r.patient?.id ?? null, _searchPatient: r.patient || null });
    }
    const ids = [...new Set(found.map(b => b.id).filter(Boolean))];
    if (ids.length) reads.push(base().in('id', ids));
  }
  const pres = await pq;
  const pids = (Array.isArray(pres) ? pres.flatMap(r => r.data || []) : pres.data || []).map(p => p.id);
  if (pids.length) reads.push(scope(base().in('patient_id', [...new Set(pids)])));
  const res = await Promise.all(reads);
  const error = res.find(r => r.error)?.error || null;
  const seen = new Map();
  for (const r of res) for (const b of r.data || []) seen.set(b.id, b);
  // a bill the server search found that this list's own read did not return (still shown, from the search's own answer)
  for (const b of found) if (b.id && !seen.has(b.id) && (!kind || !b.sale_channel || b.sale_channel === kind)) seen.set(b.id, {
    id: b.id, document_number: b.document_number || b.number || null, document_type: b.document_type || null, created_at: b.created_at || null,
    final_amount: b.final_amount ?? b.amount ?? 0, status: b.status || null, sale_channel: b.sale_channel || null, recipient_name: b.recipient_name || null,
    recipient_phone: null, patient_id: b.patient_id, returned_amount: b.returned_amount ?? 0, payment_method: b.payment_method || null,
    payment_mode: b.payment_mode || null, prescription_id: b.prescription_id || null, created_by: null });
  return { rows: [...seen.values()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 100), error, more: false, hint };
}
const _nextDay = d => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + 1); return x.toLocaleDateString('en-CA'); }; // ist-ok: local calendar date, same day everywhere
async function _blNames(rows) {
  const pids = [...new Set(rows.map(b => b.patient_id).filter(Boolean))];
  const rxIds = [...new Set(rows.map(b => b.prescription_id).filter(Boolean))];
  const [pts, rxs] = await Promise.all([
    pids.length ? supabase.from('patients').select('id, name, uhid').in('id', pids) : { data: [] },
    rxIds.length ? supabase.from('prescriptions').select('id, prescriber_display_name, prescriber_identity, visit:visits(opd:opds(name))').in('id', rxIds) : { data: [] },
  ]);
  return { pts: new Map((pts.data || []).map(p => [p.id, p])), rxs: new Map((rxs.data || []).map(r => [r.id, r])) };
}
async function _blLoad(append = false) {
  const mine = ++_bl.seq;
  if (!append) { _bl.offset = 0; _bl.rows = []; }
  const list = document.getElementById('bl-list');
  if (!append) list.replaceChildren(_node('div', { class: 'd3-muted', role: 'status' }, 'Loading bills…'));
  const { rows, error, more, hint } = await _blQuery();
  if (mine !== _bl.seq) return;   // a newer search / period won
  if (error) { list.replaceChildren(_node('div', { class: 'd3-field-error', role: 'alert' }, safeErrorMessage(error, 'Could not load the bills.'))); return; }
  const names = await _blNames(rows);
  if (mine !== _bl.seq) return;
  _bl.rows = append ? _bl.rows.concat(rows) : rows;
  _bl.hint = hint || null;
  for (const b of rows) { b._pt = names.pts.get(b.patient_id) || null; b._rx = names.rxs.get(b.prescription_id) || null; }
  document.getElementById('bl-more').hidden = !more;
  _blRender();
  const q = document.getElementById('bl-q').value.trim();
  const sum = document.getElementById('bl-sum');
  if (!q && _bl.range === 'today' && !append) {
    const live = rows.filter(b => b.status !== 'cancelled');
    sum.textContent = `today ${live.length}${more ? '+' : ''} · ${_blRupee(live.reduce((s, b) => s + Number(b.final_amount || 0), 0))} billed`;
  } else sum.textContent = `${_bl.rows.length}${more ? '+' : ''} shown`;
}
function _blWho(b) {
  if (b._pt) return `${b._pt.name} · ${uhidOf(b._pt)}`;
  if (b.sale_channel === 'counter') return [b.recipient_name || 'Walk-in', 'Counter sale'].join(' · ');
  return '—';
}
function _blRender() {
  const list = document.getElementById('bl-list');
  if (!_bl.rows.length) {
    // fix 9: never "nothing found" before a search -- an empty day / period says so; a search says what it looked for
    const q = document.getElementById('bl-q').value.trim();
    const msg = _bl.hint === 'credit_note' ? `${q} is a credit note — credit notes are under Finance → 🧾 Credit notes.`
      : q ? `No pharmacy bill matches “${q}”.` : _bl.range === 'today' ? 'No pharmacy bills today yet.' : 'No pharmacy bills in this period.';
    list.replaceChildren(_node('div', { class: 'd3-muted', role: 'status' }, msg));
    return;
  }
  list.replaceChildren(..._bl.rows.map(b => {
    const st = _blStatus(b);
    const doc = b._rx ? prescriberLabel(b._rx.prescriber_display_name || b._rx.prescriber_identity?.name, b._rx.visit?.opd?.name) : '';
    const sub = [_blWho(b), b.sale_channel === 'counter' ? '' : 'Rx', doc].filter(Boolean).join(' · ');
    return _node('button', { type: 'button', class: 'bl-card', 'data-onclick': 'blOpen', 'data-onclick-a0': b.id, 'aria-current': _bl.current === b.id ? 'true' : 'false' },
      _node('span', { class: 'bl-top' }, _node('span', { class: 'bl-no' }, b.document_number || 'Not numbered'),
        _node('span', { class: `d3-badge ${st.c}` }, st.t), _node('span', { class: 'bl-time' }, _blTime(b.created_at))),
      _node('span', { class: 'bl-who', style: 'display:block' }, sub),
      _node('span', { class: 'bl-amt' }, _node('strong', null, _blRupee(b.final_amount)), _node('span', { class: 'bl-meta' }, b.payment_method || b.payment_mode || '')));
  }));
}
window.blSearch = function() { clearTimeout(_bl.timer); _bl.timer = setTimeout(() => _blLoad(), 300); };
window.blReload = function() { _blLoad(); };
window.blMore = function() { _bl.offset += _BL_PAGE; _blLoad(true); };
window.blRange = function(r) {
  _bl.range = ['today', 'week', 'custom'].includes(r) ? r : 'today';
  document.querySelectorAll('[data-bl-range]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.blRange === _bl.range)));
  const custom = document.getElementById('bl-custom');
  custom.hidden = _bl.range !== 'custom';
  if (_bl.range === 'custom') { const t = todayISTStr(); for (const id of ['bl-from', 'bl-to']) { const e = document.getElementById(id); if (!e.value) e.value = t; } }
  _blLoad();
};
window.blOpen = async function(id) {
  const b = _bl.rows.find(x => x.id === id);
  if (!b) return;
  _bl.current = id;
  _blRender();
  const det = document.getElementById('bl-detail');
  const st = _blStatus(b);
  // the return panel switches to THIS bill at once (never a moment with the previous bill's return lines on the screen)
  const rp = document.getElementById('return-panel-root');
  rp.hidden = false;
  _retPanel.openBill(id);
  det.replaceChildren(_node('p', { class: 'd3-muted', role: 'status', style: 'margin:0' }, `Opening ${b.document_number || 'the bill'}…`));
  const pay = await supabase.from('patient_payments').select('receipt_no, amount, mode, kind, voided_at').eq('bill_id', id).order('received_at', { ascending: true });
  let by = null;
  if (b.created_by) { const p = await supabase.from('profiles').select('full_name').eq('id', b.created_by).maybeSingle(); by = p.data?.full_name || null; }
  if (_bl.current !== id) return;
  const rcpt = (pay.data || []).filter(p => p.receipt_no && !p.voided_at && p.kind !== 'refund');
  const doc = b._rx ? prescriberLabel(b._rx.prescriber_display_name || b._rx.prescriber_identity?.name, b._rx.visit?.opd?.name) : '';
  const meta = [_blWhen(b.created_at), _blWho(b), doc ? `Rx by ${doc}` : '', b.payment_method || b.payment_mode || '', by ? `billed by ${by}` : ''].filter(Boolean).join(' · ');
  const fin = Number(b.final_amount) || 0, ret = Number(b.returned_amount) || 0;
  const reprint = _node('button', { type: 'button', class: 'd3-btn d3-btn-outline', 'data-onclick': 'blReprint', 'data-onclick-a0': b.id }, '🖨 Reprint (COPY)');
  const viewRx = b.prescription_id ? _node('button', { type: 'button', class: 'd3-btn d3-btn-outline', 'data-onclick': 'blViewRx', 'data-onclick-a0': b.prescription_id }, '📄 View Rx') : null;
  det.replaceChildren(
    _node('div', { class: 'bl-top' }, _node('h2', null, b.document_number || 'Not numbered'), _node('span', { class: `d3-badge ${st.c}` }, st.t),
      _node('span', { class: 'bl-meta' }, meta)),
    _node('div', { class: 'd3-btn-row', style: 'margin-top:10px' }, reprint, viewRx),
    _node('div', { class: 'bl-figs' },
      _node('div', null, 'Gross ', _node('strong', null, _blRupee(fin))),
      _node('div', null, 'Returns ', _node('strong', null, _blRupee(ret))),
      _node('div', null, 'Net ', _node('strong', null, _blRupee(fin - ret))),
      _node('div', null, 'Receipt ', _node('strong', null, pay.error ? '—' : rcpt.length ? rcpt.map(r => `${r.receipt_no} · ${r.mode || ''} ${_blRupee(r.amount)}`).join('; ') : 'none'))),
    _node('div', { class: 'bl-tools-h' }, 'Reprints, receipts, return slips and credit notes of this bill'),
    _node('div', { id: 'bl-tools' }));
  // owner hands-on fix 9: every ability of the old any-date search row for this bill (the bill / each receipt reprint with its print
  // count, each return slip RTN/…, its credit notes, the visit's prescription) -- the same module and server search, run for this number
  if (b.document_number) mountVisitsBillsSearch(document.getElementById('bl-tools'), { supabase, preset: b.document_number, onReturn: id2 => _retPanel.openBill(id2) });
  else document.getElementById('bl-tools').replaceChildren(_node('div', { class: 'd3-muted' }, 'This bill has no number yet.'));
};
window.blReprint = function(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return;
  const w = window.open(`printPharmacyBill.html?billId=${encodeURIComponent(id)}`, '_blank');
  if (!w) _toast('The bill page could not open — allow pop-ups for this site and press Reprint again.', 'error');
};
window.blViewRx = function(rxId) { _showRxPanel(rxId); };
window.openBillsTab = function(focus = null) {
  _showView('bills');
  setD3Active(focus === 'returns' ? 'returns' : 'bills');
  if (!_billsMounted) {
    _billsMounted = true;
    _retQueue = mountReturnsQueue(document.getElementById('returns-queue-root'), { supabase });
    _retPanel = mountReturnPanel(document.getElementById('return-panel-root'), {
      supabase, counterOnly: !_canRx, embedded: true, onChanged: () => { _retQueue.reload(); _blLoad(); loadReturnsWaiting(); } });
    if (_counterOnly) { document.getElementById('bl-kind').closest('div').hidden = true; }
    _blLoad();
  } else {
    _retQueue.reload();
    _blLoad();
  }
  if (focus === 'returns') document.getElementById('bl-returns').scrollIntoView({ block: 'start' });
};
window.closeBillsTab = function() {
  _showView('work');
  setD3Active(_mode === 'counter' ? 'counter' : 'rx');
  if (!_counterOnly) { loadQueue(); loadInventory(); loadReturnsWaiting(); }   // a return may have restocked a batch / re-queued a prescription
};

let _h1Meds = [];
window.openH1Tab = async function() {
  _showView('h1');
  document.getElementById('h1-date').value = todayLocalStr();
  const { data } = await supabase.from('inventory')
    .select('id,medicine_id,batch_number,medicine:medicines(name)')
    .eq('tenant_id', tenantId).eq('is_schedule_h1', true);
  _h1Meds = data || [];
  document.getElementById('h1-med-sel').innerHTML = '<option value="">— Select Schedule H1 drug —</option>' +
    _h1Meds.map(m => `<option value="${m.id}">${_esc(m.medicine?.name || '—')}${m.batch_number ? ' · batch ' + _esc(m.batch_number) : ''}</option>`).join('');
  await loadH1Register();
};
window.closeH1Tab = function() {
  _showView('work');
  setD3Active(_mode === 'counter' ? 'counter' : 'rx');
};

async function loadH1Register() {
  const { data, error } = await supabase.from('schedule_h1_register')
    .select('*').eq('tenant_id', tenantId).order('entry_no', { ascending: false }).limit(50);
  const el = document.getElementById('h1-list');
  if (error) { el.textContent = safeErrorMessage(error, 'Could not load the H1 register.'); return; }
  if (!data?.length) { el.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:16px;font-size:13px">No entries yet.</div>'; return; }
  const th = 'padding:6px 10px;text-align:left;border-bottom:1.5px solid var(--border)';
  const td = 'padding:6px 10px;border-bottom:1px solid #f0f4f2';
  el.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px">
    <thead><tr style="background:#f5faf7"><th style="${th}">Date</th><th style="${th}">Drug</th><th style="${th};text-align:right">Qty</th><th style="${th}">Patient</th><th style="${th}">Prescriber</th></tr></thead>
    <tbody>${data.map(r => `<tr class="${corrRowClass(r)}">
      <td style="${td}">${_esc(r.supply_date)}${corrCell('schedule_h1_register', r)}</td>
      <td style="${td};font-weight:600">${_esc(r.medicine_name)}${r.batch_number ? `<br><span style="font-size:11px;color:var(--text-muted)">Batch ${_esc(r.batch_number)}</span>` : ''}</td>
      <td style="${td};text-align:right">${_esc(r.quantity)} ${_esc(r.unit || '')}</td>
      <td style="${td}">${_esc(r.patient_name)}${r.patient_address ? `<br><span style="font-size:11px;color:var(--text-muted)">${_esc(r.patient_address)}</span>` : ''}</td>
      <td style="${td}">${_esc(r.prescriber_name)}${r.prescriber_reg_no ? `<br><span style="font-size:11px;color:var(--text-muted)">Reg. ${_esc(r.prescriber_reg_no)}</span>` : ''}</td>
    </tr>`).join('')}</tbody></table>`;
}

window.saveH1Entry = async function() {
  const inv = _h1Meds.find(m => m.id === document.getElementById('h1-med-sel').value);
  const qty = parseFloat(document.getElementById('h1-qty').value);
  const v = id => document.getElementById(id).value.trim();
  if (!inv || !qty) { _toast('Select the drug and enter the quantity', 'error'); return; }
  if (!v('h1-patient') || !v('h1-prescriber')) { _toast("Enter the patient's and the prescriber's name", 'error'); return; }
  const { error } = await supabase.from('schedule_h1_register').insert({
    tenant_id: tenantId, medicine_id: inv.medicine_id, inventory_id: inv.id, medicine_name: inv.medicine?.name || '—',
    batch_number: inv.batch_number || null, quantity: qty, supply_date: v('h1-date') || todayLocalStr(),
    patient_name: v('h1-patient'), patient_address: v('h1-patient-addr') || null,
    prescriber_name: v('h1-prescriber'), prescriber_reg_no: v('h1-reg') || null, notes: v('h1-notes') || null,
    patient_id: _h1Pending?.patient_id || null, prescriber_id: _h1Pending?.prescriber_id || null,
    prescription_id: _h1Pending?.prescription_id || null,
  });
  if (error) { _toast(safeErrorMessage(error, 'Could not save the H1 entry.'), 'error'); return; }
  _toast('H1 register entry saved', 'success');
  if (_h1Pending) { _h1Pending = null; _setRecordNote('h1', ''); loadUnregistered(); }
  ['h1-qty','h1-patient','h1-patient-addr','h1-prescriber','h1-reg','h1-notes'].forEach(id => { document.getElementById(id).value = ''; });
  await loadH1Register();
};

// ── Session 307 — "Dispensed — not in register" ───────────────────────────────
// H1 / NDPS supplies of the last 7 days with no matching register entry (failed or missed), so they
// are caught the same day. Server check: get_unregistered_controlled_supplies() (caller's own RLS).
let _unregRows = [], _h1Pending = null, _ndpsPending = null;

async function loadUnregistered() {
  const box = document.getElementById('unreg-box');
  if (!box) return;
  const live = _ticket('unreg');   // Part A1
  const { data, error } = await supabase.rpc('get_unregistered_controlled_supplies', { p_days: 7 });
  if (!live()) return;
  if (error) { console.error(error); box.style.display = 'none'; return; }
  _unregRows = data || [];
  document.getElementById('unreg-count').textContent = _unregRows.length;
  box.style.display = _unregRows.length ? '' : 'none';
  const list = document.getElementById('unreg-list');
  list.innerHTML = _unregRows.map((r, i) => `<div style="display:flex;gap:10px;align-items:center;justify-content:space-between;padding:8px 0;border-top:1px solid #f0d8d8;font-size:12px">
      <div><strong>${_esc(r.register)}</strong> · ${_esc(r.medicine_name || '—')} × ${_esc(r.quantity)} · ${_esc(r.patient_name || '—')} · ${_esc(r.sale_date)} (${_esc(r.source)})
        ${r.register === 'H1' && !r.prescriber_name ? '<br><span style="color:#8b1a1a;font-weight:600">Prescriber not found from the visit — take the name and registration number from the prescription.</span>' : ''}</div>
      <button type="button" data-onclick="recordUnregistered" data-onclick-a0="${i}" style="min-height:44px;padding:0 12px;border:1.5px solid #c0392b;background:#fff;color:#8b1a1a;border-radius:7px;font:600 12px 'DM Sans',sans-serif;cursor:pointer;white-space:nowrap">Record now</button>
    </div>`).join('');
}
window.toggleUnregistered = function() {
  const l = document.getElementById('unreg-list');
  l.style.display = l.style.display === 'none' ? '' : 'none';
};

function _setRecordNote(kind, text) {
  const el = document.getElementById(kind + '-record-note');
  if (!el) return;
  el.textContent = text;
  el.style.display = text ? '' : 'none';
}

window.recordUnregistered = async function(i) {
  const r = _unregRows[Number(i)];
  if (!r) return;
  const who = `${r.medicine_name} × ${r.quantity} · ${r.patient_name || 'patient'} · sold ${r.sale_date}`;
  if (r.register === 'H1') {
    await window.openH1Tab();
    const inv = _h1Meds.find(m => m.medicine_id === r.medicine_id);
    if (inv) document.getElementById('h1-med-sel').value = inv.id;
    document.getElementById('h1-qty').value = r.quantity;
    document.getElementById('h1-date').value = r.sale_date;
    document.getElementById('h1-patient').value = r.patient_name || '';
    document.getElementById('h1-patient-addr').value = r.patient_address || '';
    document.getElementById('h1-prescriber').value = r.prescriber_name || '';
    document.getElementById('h1-reg').value = r.prescriber_reg_no || '';
    _h1Pending = { patient_id: r.patient_id, prescriber_id: r.prescriber_id, prescription_id: r.prescription_id };
    _setRecordNote('h1', `Recording a missed supply: ${who}.` + (r.prescriber_name ? '' :
      ' Prescriber not found from the visit — enter the prescriber’s name and registration number from the prescription.'));
  } else {
    await window.openNDPSTab();
    const inv = _ndpsMeds.find(m => m.medicine_id === r.medicine_id);
    const sel = document.getElementById('ndps-med-sel');
    if (inv) { sel.value = inv.id; await window._ndpsUpdateBalance(); }
    document.getElementById('ndps-type').value = 'dispensed';
    document.getElementById('ndps-qty').value = r.quantity;
    document.getElementById('ndps-notes').value = `Dispensed ${r.sale_date} — ${r.patient_name || 'patient'} (recorded late)`;
    _ndpsPending = { patient_id: r.patient_id, prescription_id: r.prescription_id, sale_date: r.sale_date };
    _setRecordNote('ndps', `Recording a missed supply: ${who}.`);
  }
};
// the H1 / NDPS "not in register" check is a prescription-dispensing duty (a counter sale never sells either)
if (_canRx) {
  window.addEventListener('focus', () => loadUnregistered());
  loadUnregistered();
}
