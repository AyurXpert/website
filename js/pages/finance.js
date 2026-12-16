import { requireAuth, hasModule, getCurrentProfile, getCurrentTenantId, getCurrentSecondaryRole } from '../core/auth.js';
import { initNavbar }  from '../components/navbar.js';
import { supabase } from '../core/db/supabaseClient.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { logAudit } from '../core/auditLogger.js';
import { localDateStr, todayLocalStr, istDateOf } from '../utils/dateUtils.js';
import { safeHttpUrl } from '../utils/validators.js';   // Session 385b: the audit report link (only http / https)
import { billCategory, BILL_CATEGORY_LABEL, OUTSTANDING_STATUSES, dueAmount, summarisePeriod, isSale, isCancelledBill, istDate } from '../modules/billing/billCategory.js';
import { notify } from '../components/notify.js';
import { canCollectOpd, isCollectableOpdBill, opdCollectControlsHtml, collectOpdBill, openReceipt } from '../modules/billing/opdPayments.js';
import { mountVisitsBillsSearch } from '../modules/billing/visitsBillsSearch.js';
import { mountCreditNoteList } from '../modules/billing/creditNoteList.js';   // Session 345h
import { mountFcnList } from '../modules/billing/fcnList.js';   // Session 396 T1b-2
import { mountReturnsQueue } from '../modules/pharmacy/returnsQueue.js';
import { mountItemTaxApprovals, mountBulkItemTax, isTaxMaker } from '../modules/pharmacy/itemTax.js';
import { mountTaxSettings } from '../modules/tax/taxSettings.js';
import { mountTaxApprovals, TAX_APPROVAL_TYPES } from '../modules/tax/taxApprovals.js';
import { mountTaxProfiles } from '../modules/tax/taxProfiles.js';
import { mountGstReturns } from '../modules/tax/gstReturns.js';   // Session 345m (GST Stage 7a)
import { loadDepositWaivers, canSeeWaiverReport } from '../modules/ipd/admissionCounter.js';   // Session 357c (B5)
import { loadLabOutstanding, loadLabWaivers } from '../modules/billing/labPayments.js';           // Session 359 (§295)
import { canSeeLabOutstanding, canWaiveLabBill } from '../utils/staffPowers.js';                  // Session 359 (§293)
import { loadOpdUnpricedPanel } from '../modules/billing/opdProcedureBilling.js';                 // Session 386d-1 (L9)
import { loadTreatmentFinance } from '../modules/billing/treatmentAccounts.js';                   // Session 392 T1b (B7, D10 c)
import { fetchAllRows } from '../utils/fetchAllRows.js';   // D2a (§745): report reads past the API row cap
import { renderD3Menu, setD3Active, setD3Count, d3MenuToggle } from '../components/d3Menu.js';   // D3 (spec §2.1)
import { lockApprovedAmountBox } from '../modules/billing/writeOffs.js';
import { formatINR } from '../utils/money.js';

wireDelegatedEvents();

const ALLOWED = ['super_admin','dept_admin','accountant','cashier','finance_manager','receptionist'];
await requireAuth(ALLOWED);
if (!hasModule('finance')) { window.location.replace('admin.html'); }

const _profile = getCurrentProfile();
const _role    = _profile?.role;

const sess     = getCurrentProfile();
const tenantId = getCurrentTenantId();
// Session 386d-1 (L9 / L10): the OPD procedures with no price, at the top for every billing decider; the 🔔 alert opens #opd-unpriced
async function _showOpdUnpriced() {
  const box = document.getElementById('opd-unpriced');
  await loadOpdUnpricedPanel(box, { supabase, tenantId, profile: getCurrentProfile() });
  if (location.hash === '#opd-unpriced' && box && !box.hidden) box.scrollIntoView({ block: 'start' });
}
_showOpdUnpriced();
// Session 392 T1b (B7): the OPD treatment deposits held and the refunds due (+ the approvals above the limit, for the deciders)
loadTreatmentFinance(document.getElementById('treatment-money'), { supabase, profile: getCurrentProfile() });
window.addEventListener('hashchange', () => { if (location.hash === '#opd-unpriced') _showOpdUnpriced(); });
const _ctx     = { tenantId, userId: _profile?.id, userName: _profile?.full_name };

initNavbar();

// ── Group + sub-tab switching ───────────────────────
// (defined here, before the role-based visibility block below, since that block
// calls switchGrp() directly on load for the receptionist role)
window.switchGrp = function(grp, el) {
  document.querySelectorAll('.grp-panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.grp-tab').forEach(b => b.classList.remove('active'));
  document.getElementById('grp-' + grp).classList.add('active');
  el.classList.add('active');
  if (grp === 'insurance') loadInsuranceClaims();
};

window.switchSub = function(grp, sub, el) {
  const panel = document.getElementById('grp-' + grp);
  panel.querySelectorAll('.sub-panel').forEach(p => p.classList.remove('active'));
  panel.querySelectorAll('.sub-tab').forEach(b => b.classList.remove('active'));
  document.getElementById('sub-' + sub).classList.add('active');
  el.classList.add('active');
  if (sub === 'audit') loadAudits();
  if (sub === 'preauth') renderPreAuth();
  if (sub === 'vbsearch' && !_vbMounted) {
    _vbMounted = true;
    // Session 345l (TODO §185): a credit-note number typed here opens Finance -> 🧾 Credit notes with that number searched
    mountVisitsBillsSearch(document.getElementById('vb-search-root'), { supabase, onCreditNote: cnNo => {
      document.querySelector('[data-onclick-a1="creditnotes"]')?.click();
      _cnList?.search(cnNo);
    } });
  }
  if (sub === 'creditnotes') {   // Session 345h: mounted once, refreshed on every open (a cashier lands on the refunds due)
    if (!_cnList) _cnList = mountCreditNoteList(document.getElementById('cn-list-root'), { supabase, role: _role });
    else _cnList.refresh();
    if (!_fcnList) _fcnList = mountFcnList(document.getElementById('fcn-list-root'), { supabase, role: _role });   // Session 396 T1b-2
    else _fcnList.refresh();
  }
  if (sub === 'itemtax') {   // Session 345b
    mountItemTaxApprovals(document.getElementById('itemtax-approvals-root'), { supabase, onCount: n => _setBadgeEl('itemtax-badge', n) });
    if (isTaxMaker()) mountBulkItemTax(document.getElementById('itemtax-bulk-root'), { supabase });
  }
  if (sub === 'taxsettings') {   // Session 345c2a
    mountTaxApprovals(document.getElementById('taxappr-root'), { supabase, onCount: () => _refreshTaxBadge(),
      onDecided: () => { _refreshTaxBadge(); _taxCard?.reload(); } });
    _taxCard = mountTaxSettings(document.getElementById('taxsettings-root'), { supabase });
    // Session 345j (TODO §177): 🧮 Tax profiles under the card; a change reloads the card and the badge
    mountTaxProfiles(document.getElementById('taxprofiles-root'), { supabase, onChange: () => { _taxCard?.reload(); _refreshTaxBadge(); } });
  }
  if (sub === 'gstreturns') {   // Session 345m: mounted once; the report is read on "Show"
    if (!_gstReturns) _gstReturns = mountGstReturns(document.getElementById('gstreturns-root'), { supabase,
      audit: (action, data) => logAudit(action, 'bills', null, data, _ctx), role: _role, secondary: getCurrentSecondaryRole() });   // Session 345n: who sees the filing buttons
    else _gstReturns.reload();
  }
  if (sub === 'depwaivers') {   // Session 357c (B5): read-only, re-read on every open
    loadDepositWaivers({ supabase, container: document.getElementById('depwaivers-root'), countEl: document.getElementById('depwaivers-count') });
  }
  if (sub === 'labowed') {   // Session 359 (§295): re-read on every open
    loadLabOutstanding({ supabase, tenantId: getCurrentTenantId(), profile: _profile, container: document.getElementById('labowed-root'),
      countEl: document.getElementById('labowed-count') });
    if (canWaiveLabBill(_profile)) {
      document.getElementById('labwaivers-wrap').hidden = false;
      loadLabWaivers({ supabase, container: document.getElementById('labwaivers-root'), countEl: document.getElementById('labwaivers-count') });
    }
  }
  if (sub === 'pharmreturns') {
    if (!_prQueue) _prQueue = mountReturnsQueue(document.getElementById('pharmreturns-root'), { supabase, onCount: _setPrBadge, onDecided: () => window.loadAll() });
    else _prQueue.reload();
  }
};
let _taxCard = null;   // Session 345c2a: the Tax settings card (reloaded after a decision)
let _vbMounted = false;   // Visits & Bills search mounts once, on first open (Session 328)
let _cnList = null;      // Session 345h: the credit-note list
let _fcnList = null;   // Session 396 T1b-2: the financial credit notes panel
let _gstReturns = null;  // Session 345m: the GST returns screen
// Session 345h: what a returns row is (finance_activity().returns kind): a pharmacy return / cancellation, or a credit note
// Session 345r (TODO §194): a cancelled bill, reversed for its full amount on its cancel day
const _RET_KIND = { cancel: 'Cancellation', return: 'Return', credit_note: 'Credit note', bill_cancelled: 'Bill cancelled' };
const _RET_DONE = { cancel: 'cancelled', return: 'returned', credit_note: 'credited', bill_cancelled: 'cancelled' };
// how a returns row was settled (the bills list and the CSV)
const _retSettle = r => r.settlement === 'due' ? 'Due reduced' : r.settlement === 'void' ? 'Receipt voided'
  : r.settlement === 'cancelled' ? 'Bill cancelled — no refund' : 'Refund ' + String(r.refund_mode || '').toUpperCase();
// Session 344b: Pharmacy returns waiting for approval. The tab is shown to the roles decide_pharmacy_return() accepts
// (dept_admin / super_admin / finance_manager / accountant, primary or secondary) when the organisation has the pharmacy
// module; WHICH request this person may decide -- and the badge -- is the server's answer (approval_decide_check()).
let _prQueue = null;
function _setPrBadge(n) {
  const b = document.getElementById('pharmreturns-badge');
  if (!b) return;
  b.textContent = String(n || 0);
  b.hidden = !n;
  b.setAttribute('aria-label', `${n || 0} waiting for your decision`);
}
// Session 345b: Medicine tax (item HSN / profile requests) -- shown to the tax makers and approvers when the organisation has
// the pharmacy module; the badge is how many THIS person may decide (approval_decide_check)
function _setBadgeEl(id, n) {
  const b = document.getElementById(id);
  if (!b) return;
  b.textContent = String(n || 0); b.hidden = !n; b.setAttribute('aria-label', `${n || 0} waiting for your decision`);
}
if (hasModule('pharmacy') && (isTaxMaker() || _role === 'finance_manager' || getCurrentSecondaryRole() === 'finance_manager')) {
  document.getElementById('tab-itemtax').hidden = false;
  supabase.rpc('approval_decide_check', { p_ids: null }).then(({ data, error }) => {
    if (!error) _setBadgeEl('itemtax-badge', (data || []).filter(c => c.action_type === 'item_tax_change' && c.can_decide).length);
  });
}
// Session 345c2a: Tax settings -- the accountant / finance manager (primary or secondary) and the other tax makers; the badge
// counts every tax decision THIS person may take (item tax + IP-medicines choice + default profiles; approval_decide_check)
// Session 345j: + the tax-profile versions THIS person may approve / reject / confirm (tax_version_decide_check)
function _refreshTaxBadge() {
  Promise.all([supabase.rpc('approval_decide_check', { p_ids: null }), supabase.rpc('tax_version_decide_check', { p_ids: null })]).then(([a, t]) => {
    if (a.error) return;
    const n = (a.data || []).filter(c => (c.action_type === 'item_tax_change' || TAX_APPROVAL_TYPES.includes(c.action_type)) && c.can_decide).length
      + (t.error ? 0 : (t.data || []).filter(c => c.can_approve || c.can_reject || c.can_confirm_review).length);
    _setBadgeEl('taxsettings-badge', n);
  });
}
if (isTaxMaker() || _role === 'finance_manager' || getCurrentSecondaryRole() === 'finance_manager') {
  document.getElementById('tab-taxsettings').hidden = false;
  _refreshTaxBadge();
}
// Session 345m (GST Stage 7a, G14): GST returns -- super_admin / finance_manager / accountant, primary or secondary role (the server
// checks the same roles and that the account is active)
const _GST_REPORT_ROLES = ['super_admin', 'finance_manager', 'accountant'];
if (_GST_REPORT_ROLES.includes(_role) || _GST_REPORT_ROLES.includes(getCurrentSecondaryRole())) {
  document.getElementById('tab-gstreturns').hidden = false;
  document.getElementById('gst-moved-open').hidden = false;
} else {
  document.getElementById('gst-moved-noaccess').hidden = false;
}
// Session 357c (B5, owner 25 Oct 2026): the deposit-waiver report -- the finance manager (primary / second role), the MS, the Super Admin
if (canSeeWaiverReport(_profile)) document.getElementById('tab-depwaivers').hidden = false;
// Session 359 (§295, owner Q6): urgent lab orders still owed -- reception, cashier, accountant, finance manager, Super Admin, the MS (view);
// the Waive button + the waiver report: the finance manager (role) / MS / Super Admin (Q5)
if (canSeeLabOutstanding(_profile) || canWaiveLabBill(_profile)) document.getElementById('tab-labowed').hidden = false;
// Expenses & Audits -> GST (owner, 15 Oct 2026: the old fixed-rate estimate removed) -> opens Revenue Tracking -> 📑 GST returns
window.openGstReturns = function() {
  const grp = document.querySelector('.grp-tab[data-grp="revenue"]');
  if (grp) window.switchGrp('revenue', grp);
  document.getElementById('tab-gstreturns')?.click();
};
// Session 345m (TODO §174, G17): cash credit-note refunds due for 7 days or more -> a reminder at the top of Finance for the people who
// pay them out (the receptionist lands on Insurance Cycles and sees them in reception)
if (['cashier', 'accountant', 'finance_manager', 'dept_admin', 'super_admin'].includes(_role)) {
  supabase.rpc('credit_note_refunds_due').then(({ data, error }) => {
    if (error || !data || !Number(data.overdue)) return;
    const banner = document.createElement('div');
    banner.className = 'cn-note fin-cn-overdue';
    banner.setAttribute('role', 'status');
    banner.style.margin = '12px 16px 0';
    banner.textContent = `⏳ ${data.overdue} cash refund(s) due for ${data.alert_days} days or more (₹${Number(data.overdue_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}) — pay them out from 🧾 Credit notes → "Cash refunds due".`;
    const top = document.getElementById('d3-fin-top');   // D3 (OD10 F16): the red alert card at the top of Finance
    if (top) top.append(banner); else document.querySelector('.grp-nav')?.after(banner);
  });
}
const _PR_DECIDERS = ['dept_admin', 'super_admin', 'finance_manager', 'accountant'];
if (hasModule('pharmacy') && (_PR_DECIDERS.includes(_role) || _PR_DECIDERS.includes(getCurrentSecondaryRole()))) {
  document.getElementById('tab-pharmreturns').hidden = false;
  supabase.rpc('approval_decide_check', { p_ids: null }).then(({ data, error }) => {
    if (!error) _setPrBadge((data || []).filter(c => c.action_type === 'pharmacy_return' && c.can_decide).length);
  });
}

// Insurance Cycles state — declared here (not further down near the rest of the
// Insurance Cycles code) since the receptionist-role branch below can call
// switchGrp('insurance', ...) synchronously on load, which calls loadInsuranceClaims()
// immediately; a `let` declared later in the module is in the temporal dead zone
// until its own line runs, so reading it this early would throw.
let _insClaims = [], _insFilter = 'all', _insBillId = null;
let _insLoaded = false;

// Role-based tab visibility
// receptionist   → Insurance Cycles only
// cashier        → Revenue Tracking + Insurance Cycles (no Expenses)
// accountant     → all 3
// finance_manager→ all 3
if (_role === 'receptionist') {
  document.querySelectorAll('.grp-tab').forEach(btn => {
    if (btn.dataset.grp !== 'insurance') btn.style.display = 'none';
  });
  const insBtn = document.querySelector('.grp-tab[data-grp="insurance"]');
  if (insBtn) switchGrp('insurance', insBtn);
  const banner = document.createElement('div');
  banner.style.cssText = 'background:#f0f7ff;border-left:4px solid #4080c0;padding:10px 16px;margin:12px 16px 0;border-radius:6px;font-size:13px;color:#1a4080';
  banner.className = 'fin-mode-line';   // D3 (OD10 F14): the slim info line under the title
  banner.textContent   = '🏥 Insurance Operations Mode — Revenue and expense data is not accessible from this role.';
  document.querySelector('.grp-nav')?.after(banner);
}

if (_role === 'cashier') {
  const expBtn = document.querySelector('.grp-tab[data-grp="expenses"]');
  if (expBtn) expBtn.style.display = 'none';
  const banner = document.createElement('div');
  banner.style.cssText = 'background:#f0f7ff;border-left:4px solid #4080c0;padding:10px 16px;margin:12px 16px 0;border-radius:6px;font-size:13px;color:#1a4080';
  banner.className = 'fin-mode-line';   // D3 (OD10 F15)
  banner.textContent   = '🧾 Billing Mode — Expense and audit reports are not accessible from this role.';
  document.querySelector('.grp-nav')?.after(banner);
}

// ── State ──────────────────────────────────────────
let _bills = [], _expenses = [], _outstanding = [];
// Session 344a: the period's returns (by RETURN date), receipts / refunds (by receipt date) and paid-before-receipts bills
let _activity = { returns: [], receipts: [], legacy_collected: {} };
let _revPeriod = null;   // (C, 17 Oct 2026) the period the revenue figures on screen belong to -- names the revenue CSV

// ── §21ae CA Audit functions ──────────────────────────────
let _audits = [];

window.openAuditModal = function() {
  const sel = document.getElementById('aud-year');
  sel.innerHTML = '';
  const cy = new Date().getFullYear();
  for (let y = cy; y >= cy - 5; y--) {
    const o = document.createElement('option');
    o.value = `${y-1}-${y}`; o.textContent = `${y-1}-${y}`;
    sel.appendChild(o);
  }
  document.getElementById('aud-date').value = '';
  document.getElementById('aud-firm').value = '';
  document.getElementById('aud-url').value = '';
  document.getElementById('audit-modal').style.display = 'flex';
};
window.closeAuditModal = function() {
  document.getElementById('audit-modal').style.display = 'none';
};

window.loadAudits = async function() {
  const tbody = document.getElementById('audit-tbody');
  const { data, error } = await supabase
    .from('annual_audits')
    .select('*')
    .eq('tenant_id', tenantId)
    .order('audit_year', { ascending: false });

  if (error) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#c0392b;padding:16px">${error.code === '42P01' ? 'Run session32_ncism_gaps.sql to activate' : _esc(safeErrorMessage(error, 'Could not load data.'))}</td></tr>`;
    return;
  }
  _audits = data || [];

  // Dec 31 alert check
  const cy = new Date().getFullYear();
  const cyYear = `${cy-1}-${cy}`;
  const currentYearDone = _audits.some(a => a.audit_year === cyYear && a.status === 'completed');
  const alertEl = document.getElementById('audit-alert');
  const today = new Date();
  if (!currentYearDone && today.getMonth() >= 9) {
    alertEl.textContent = `⚠ Annual CA audit for ${cyYear} not yet recorded as completed. NCISM Regulation 7(7) requires audit to be done and report available to MARBISM.`;
    alertEl.style.display = '';
  } else { alertEl.style.display = 'none'; }

  if (!_audits.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:20px">No audit records yet. Click + Add Audit to record the first one.</td></tr>';
    return;
  }
  tbody.innerHTML = _audits.map(a => `
    <tr>
      <td style="font-weight:600">${_esc(a.audit_year || '—')}</td>
      <td>${_esc(a.ca_firm_name || '—')}</td>
      <td>${a.audit_date ? new Date(a.audit_date).toLocaleDateString('en-IN', { timeZone: 'UTC' }) : '—'}</td>
      <td><span style="padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;background:${a.status==='completed'?'#e8f5ee':'#fff8e1'};color:${a.status==='completed'?'#1a4a2e':'#6b4c00'}">${_esc(a.status?.toUpperCase())}</span></td>
      <td>${safeHttpUrl(a.report_url) ? `<a href="${_esc(safeHttpUrl(a.report_url))}" target="_blank" rel="noopener noreferrer" style="color:var(--green-mid);font-size:12px">View Report</a>` : (a.report_url ? _esc(a.report_url) : '—')}</td>
    </tr>`).join('');
};

window.saveAudit = async function() {
  const firm = document.getElementById('aud-firm').value.trim();
  const year = document.getElementById('aud-year').value;
  if (!firm) { alert('CA Firm name is required'); return; }
  const payload = {
    tenant_id: tenantId,
    audit_year: year,
    ca_firm_name: firm,
    audit_date: document.getElementById('aud-date').value || null,
    status: document.getElementById('aud-status').value,
    report_url: document.getElementById('aud-url').value.trim() || null,
  };
  const { error } = await supabase.from('annual_audits').insert(payload);
  if (error) { alert(safeErrorMessage(error, 'Could not save audit.')); return; }
  closeAuditModal();
  loadAudits();
};

// ── Date presets ────────────────────────────────────
window.applyPreset = function() {
  const p = document.getElementById('period-preset').value;
  const today = new Date();
  let from, to = _fmt(today);
  if (p === 'today')   { from = to; }
  else if (p === 'week') {
    const d = new Date(today); d.setDate(today.getDate() - today.getDay());
    from = _fmt(d);
  } else if (p === 'month') {
    from = _fmt(new Date(today.getFullYear(), today.getMonth(), 1));
  } else if (p === 'quarter') {
    const q = Math.floor(today.getMonth() / 3);
    from = _fmt(new Date(today.getFullYear(), q * 3, 1));
  } else if (p === 'year') {
    from = _fmt(new Date(today.getFullYear(), 0, 1));
  } else { return; }
  document.getElementById('date-from').value = from;
  document.getElementById('date-to').value   = to;
};

// ── Load all ────────────────────────────────────────
window.loadAll = async function() {
  const from = document.getElementById('date-from').value;
  const to   = document.getElementById('date-to').value;
  if (!from || !to) { _toast('Select a date range', 'error'); return; }
  await Promise.all([loadBills(from, to), loadOutstanding(), loadExpenses(from, to)]);
};

// ── Bills / Revenue ─────────────────────────────────
async function loadBills(from, to) {
  const { data, error } = await fetchAllRows(() => supabase
    .from('bills')
    .select('id, created_at, final_amount, total_amount, registration_fee, consultation_fee, on_request_surcharge, patient_due, amount_paid, returned_amount, bill_type, payment_mode, payment_method, payer_type, document_status, document_number, status, cancelled_at, patients(name), recipient_name, insurer_name')
    .eq('tenant_id', tenantId)
    .gte('created_at', from + 'T00:00:00+05:30')
    .lte('created_at', to + 'T23:59:59.999+05:30')
    .order('created_at', { ascending: false }));
  if (error) { _toast(safeErrorMessage(error, 'Could not load bills.'), 'error'); return; }
  _bills = data || [];
  _revPeriod = { from, to };
  // Session 344a (owner decision 6 Oct 2026): returns count on the RETURN date, collection on the receipt date
  const { data: act, error: aErr } = await supabase.rpc('finance_activity', { p_from: from, p_to: to });
  if (aErr) _toast(safeErrorMessage(aErr, 'Could not load the returns and receipts of this period — totals may be incomplete.'), 'error');
  _activity = act || { returns: [], receipts: [], legacy_collected: {} };
  await Promise.all([_loadLineTotals(), _loadReturnNames()]);
  renderRevenue(from, to);
  renderDaily(from, to);
  updateKPIs();
}

// DOM helpers (Session 344a: rows built from nodes + textContent)
function _el(tag, text, style, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = String(text);
  if (style) e.style.cssText = style;
  if (cls) e.className = cls;
  return e;
}
function _setText(id, text) { const e = document.getElementById(id); if (e) e.textContent = text; }

function renderRevenue(from, to) {
  const tbody = document.getElementById('rev-tbody');
  const rets = _activity.returns || [];
  _setText('rev-period-lbl', `${_fmtD(from)} to ${_fmtD(to)} · ${_bills.length} bills · ${rets.length} returns / cancellations`);
  const k = _revenueBuckets(_bills);
  const s = summarisePeriod(_bills, _activity);

  // every bill of the period at its ORIGINAL amount (a later return / cancel does not change its day), and every
  // return / cancellation completed in the period as its own row, newest first
  const rows = [];
  for (const b of _bills) {
    const tr = _el('tr');
    tr.append(_el('td', _fmtD(istDate(b.created_at)), 'font-size:12px;white-space:nowrap'), _el('td', b.patients?.name || '—'));
    const tdT = _el('td'); tdT.append(_el('span', BILL_CATEGORY_LABEL[billCategory(b.bill_type)], 'font-size:10px', 'badge b-pending')); tr.append(tdT);
    tr.append(_el('td', '₹' + _n(b.total_amount)), _el('td', '₹' + _n((parseFloat(b.total_amount) || 0) - (parseFloat(b.final_amount) || 0))));
    const tdF = _el('td', '₹' + _n(b.final_amount), 'font-weight:500');
    if (!isSale(b)) tdF.append(_el('span', ' (not a sale: GST ' + (b.document_status || '') + ')', 'font-size:11px;color:var(--text-muted)'));
    // Session 345r: a cancelled bill stays a sale of its own day; its reversal is its own row on the cancel day
    else if (isCancelledBill(b)) tdF.append(_el('span', ' (cancelled ' + (_fmtD(istDate(b.cancelled_at)) || '') + ' — reversed that day)', 'font-size:11px;color:var(--text-muted)'));
    tr.append(tdF, _el('td', (b.payment_mode || '—') + (b.insurer_name ? ' · ' + b.insurer_name : ''), 'font-size:12px'));
    const tdS = _el('td'); tdS.append(_el('span', b.status, null, 'badge b-' + String(b.status || '').replace(/[^a-z_]/g, ''))); tr.append(tdS);
    rows.push({ ts: b.created_at || '', tr });
  }
  for (const r of rets) {
    const tr = _el('tr', null, 'background:#fff8f6');
    // (C) the Patient column = the original bill's patient; the document numbers go under the Type badge
    tr.append(_el('td', _fmtD(r.date), 'font-size:12px;white-space:nowrap'), _el('td', _billNames[r.bill_id] || '—'));
    const tdT = _el('td'); tdT.append(_el('span', _RET_KIND[r.kind] || 'Return', 'font-size:10px', 'badge b-cancelled'),
      _el('div', (r.return_no === r.document_number ? `${r.return_no || '—'} · bill of ${_fmtD(r.bill_date)}`
        : `${r.return_no || '—'} · of ${r.document_number || '—'} (${_fmtD(r.bill_date)})`), 'font-size:11px;color:var(--text-muted);margin-top:2px'));
    tr.append(tdT);
    tr.append(_el('td', '—'), _el('td', '—'), _el('td', '− ₹' + _n(r.amount), 'font-weight:500;color:var(--red)'),
      _el('td', _retSettle(r), 'font-size:12px'),
      _el('td', _RET_DONE[r.kind] || 'returned'));
    rows.push({ ts: r.completed_at || '', tr });
  }
  rows.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  if (rows.length) tbody.replaceChildren(...rows.map(x => x.tr));
  else { const tr = _el('tr'); const td = _el('td', 'No bills in this period', null, 'empty'); td.colSpan = 8; tr.append(td); tbody.replaceChildren(tr); }

  _setText('rev-total-final', '₹' + _n(s.gross));
  _setText('rev-total-returns', '− ₹' + _n(s.returns));
  _setText('rev-total-net', '₹' + _n(s.net));
  _setText('r-reg', '₹' + _n(k.reg));
  _setText('r-con', '₹' + _n(k.con));
  _setText('r-phm', '₹' + _n(k.phm));
  _setText('r-lab', '₹' + _n(k.lab));
  _setText('r-prc', '₹' + _n(k.prc));   // Session 396 T1b-2 (F26a)
  _setText('r-oth', '₹' + _n(k.oth));
  _setText('r-ret', '− ₹' + _n(s.returns));
  _setText('r-net', '₹' + _n(s.net));
  _setText('r-reg-c', k.opdCnt + ' OPD bills');
  _setText('r-con-c', k.opdCnt + ' OPD bills');
  _setText('r-phm-c', k.phmCnt + ' pharmacy bills');
  _setText('r-lab-c', k.labCnt + ' bills with lab charges');
  _setText('r-prc-c', k.prcCnt + ' bills with procedures');
  _setText('r-oth-c', k.othCnt + ' IPD / package / other bills');
  _setText('r-ret-c', s.returnsCount + ' completed in this period');
  _setText('r-net-c', `gross ₹${_n(s.gross)} − returns ₹${_n(s.returns)}`);
}

// Session 295 -- lab charges attached to OPD bills (bill_items.item_type='lab') are part of
// those bills' final_amount but belong under Lab / Investigations, not "Other".
// TODO §205 (17 Oct 2026) -- a GST bill keeps registration_fee / consultation_fee / on_request_surcharge at 0
// ("GST bills carry every charge as a line", Session 323): its registration / consultation (+ on-request surcharge)
// LINES are read here too. A line's amount is what it adds to the bill: line_total (after the line + bill discount,
// plus tax) on a GST line; a legacy line has no line_total and keeps total + gst_amount.
let _lineByBill = {};
const _LINE_BUCKET = { lab: 'lab', registration: 'reg', consultation: 'con', on_request_surcharge: 'con', procedure: 'prc' };   // Session 396 T1b-2 (F26a): + procedures
async function _loadLineTotals() {
  _lineByBill = {};
  const ids = _bills.map(b => b.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from('bill_items').select('bill_id, item_type, total, gst_amount, line_total')
      .in('bill_id', ids.slice(i, i + 200)).in('item_type', Object.keys(_LINE_BUCKET));
    (data || []).forEach(r => {
      const amt = r.line_total !== null && r.line_total !== undefined ? Number(r.line_total) || 0
        : (Number(r.total) || 0) + (Number(r.gst_amount) || 0);
      const t = _lineByBill[r.bill_id] || (_lineByBill[r.bill_id] = { lab: 0, reg: 0, con: 0, prc: 0 });
      t[_LINE_BUCKET[r.item_type]] += amt;
    });
  }
}

// (C, 17 Oct 2026) a return / cancellation row shows the ORIGINAL bill's patient. The bill is usually in the period
// already; one that is not (a return of an earlier bill) is read once here.
let _billNames = {};
const _billName = b => b?.patients?.name || b?.recipient_name || '';
async function _loadReturnNames() {
  _billNames = {};
  _bills.forEach(b => { _billNames[b.id] = _billName(b); });
  const missing = [...new Set((_activity.returns || []).map(r => r.bill_id).filter(id => id && !(id in _billNames)))];
  for (let i = 0; i < missing.length; i += 200) {
    const { data } = await supabase.from('bills').select('id, recipient_name, patients(name)')
      .eq('tenant_id', tenantId).in('id', missing.slice(i, i + 200));
    (data || []).forEach(b => { _billNames[b.id] = _billName(b); });
  }
}

// One pass, shared by the revenue cards and the GST summary so they can't disagree.
// OPD bill = registration + consultation (incl. on-request surcharge) + lab items + the
// rest (e.g. a Panchakarma plan estimate) under Other; investigation bills -> Lab.
function _revenueBuckets(bills) {
  const k = { reg: 0, con: 0, phm: 0, lab: 0, prc: 0, oth: 0, opdCnt: 0, phmCnt: 0, labCnt: 0, prcCnt: 0, othCnt: 0 };
  bills.forEach(b => {
    if (!isSale(b)) return;                          // Session 344a / 345r: a GST draft is not a sale (a cancelled bill is -- reversed on its cancel day)
    const f = Number(b.final_amount) || 0;           // Session 344a: the ORIGINAL amount (returns are their own line, by return date)
    const cat = billCategory(b.bill_type);
    if (cat === 'opd') {
      const L = _lineByBill[b.id] || { lab: 0, reg: 0, con: 0, prc: 0 };
      // TODO §205: the bill's fee columns (old-style bills); 0 on a GST bill -> its registration / consultation lines
      const reg = Number(b.registration_fee) || L.reg;
      const con = ((Number(b.consultation_fee) || 0) + (Number(b.on_request_surcharge) || 0)) || L.con;
      const lab = L.lab;
      const prc = L.prc || 0;   // Session 396 T1b-2 (F26a): OPD procedure / treatment lines
      const rest = Math.max(0, f - reg - con - lab - prc);
      k.reg += reg; k.con += con; k.lab += lab; k.prc += prc; k.oth += rest; k.opdCnt++;
      if (lab) k.labCnt++;
      if (prc) k.prcCnt++;
      if (rest) k.othCnt++;
    } else if (cat === 'pharmacy') { k.phm += f; k.phmCnt++; }
    else if (cat === 'investigation') { k.lab += f; k.labCnt++; }
    else { k.oth += f; k.othCnt++; }
  });
  return k;
}

// ── Outstanding ─────────────────────────────────────
async function loadOutstanding() {
  const { data, error } = await fetchAllRows(() => supabase
    .from('bills')
    .select('id, created_at, final_amount, patient_due, amount_paid, returned_amount, bill_type, payer_type, payment_mode, status, document_status, ipd_admission_id, patients(name)')
    .eq('tenant_id', tenantId)
    // Session 295 -- bills are written 'unpaid' (reception) / 'partial' (PK advance);
    // 'pending' kept for legacy rows. A ₹0 bill (free follow-up) owes nothing.
    .in('status', OUTSTANDING_STATUSES)
    .gt('final_amount', 0)
    .order('created_at', { ascending: true }));
  if (error) { _toast(safeErrorMessage(error, 'Could not load outstanding dues.'), 'error'); return; }
  _outstanding = (data || []).filter(b => dueAmount(b) > 0);
  renderOutstanding();
  updateKPIs();
}

// ── Collect a pending OPD / investigation bill (Session 324, TODO_LATER.md §96) ──
const _canCollectOpd = canCollectOpd(_profile);
window.collectOpdBill = async function(billId) {
  const res = await collectOpdBill({ supabase, billId });
  if (res.error) { _toast(safeErrorMessage(res.error, 'Could not record the payment.'), 'error'); return; }
  await logAudit('collect_opd_payment', 'bills', billId, {
    receipt_no: res.receipt_no, amount: Number(res.amount) || 0, payment_mode: res.mode,
  }, _ctx);
  _toast(`₹${_n(res.amount)} collected — receipt ${res.receipt_no}.`, 'success');
  openReceipt(res.payment_id);
  loadAll();
};

function renderOutstanding() {
  const tbody = document.getElementById('out-tbody');
  const today = new Date(); today.setHours(0,0,0,0);
  let total = 0;
  const aging = { '0-7':0, '8-30':0, '31+':0 };

  tbody.innerHTML = _outstanding.map(b => {
    const f = dueAmount(b);   // what is still owed, not the whole bill
    total += f;
    const created = new Date(b.created_at); created.setHours(0,0,0,0);
    const days = Math.floor((today - created) / 86400000);
    if (days <= 7) aging['0-7'] += f; else if (days <= 30) aging['8-30'] += f; else aging['31+'] += f;
    const ageCls = days > 30 ? 'color:var(--red)' : days > 7 ? 'color:var(--gold)' : '';
    // Session 302 -- IPD bills are collected in ipd.html's own Account drawer now
    // (deposits/split payments/refunds/receipts via the patient_payments ledger),
    // not here -- this just links straight to that admission's drawer. Shown for
    // any IPD bill still outstanding, not only self-pay: the ledger also records
    // an insurance bill's patient-share payments (release still waits on Session
    // B's insurance workflow, but collecting the share today is already useful).
    const actionCell = billCategory(b.bill_type) === 'ipd' && b.ipd_admission_id
      ? `<a class="btn btn-outline btn-sm" style="height:26px;padding:0 10px;font-size:11px;display:inline-flex;align-items:center;text-decoration:none" href="ipd.html?account=${b.ipd_admission_id}">Open in IPD →</a>`
      // Session 324 -- a pending OPD / lab bill is settled here with a receipt (§96)
      : (_canCollectOpd && isCollectableOpdBill(b) ? opdCollectControlsHtml(b.id) : '—');
    return `<tr>
      <td style="font-size:12px">${_fmtD(istDateOf(b.created_at))}</td>
      <td>${_esc(b.patients?.name || '—')}</td>
      <td>${BILL_CATEGORY_LABEL[billCategory(b.bill_type)]}</td>
      <td style="font-weight:500">₹${_n(f)}${f < (Number(b.final_amount) || 0) ? ` <span style="font-size:11px;color:var(--text-muted)">of ₹${_n(b.final_amount)}</span>` : ''}</td>
      <td><span class="badge b-${b.status}">${b.status}</span></td>
      <td style="${ageCls};font-weight:500">${days} days</td>
      <td style="font-size:12px">${b.payment_mode || '—'}</td>
      <td>${actionCell}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="8" class="empty">No outstanding bills</td></tr>';

  document.getElementById('out-total').textContent = '₹' + _n(total);

  document.getElementById('aging-cards').innerHTML = [
    { label:'0–7 days', val:aging['0-7'], cls:'' },
    { label:'8–30 days', val:aging['8-30'], cls:'gold' },
    { label:'31+ days', val:aging['31+'], cls:'red' },
  ].map(a => `<div class="kpi ${a.cls}">
    <div class="kpi-label">Aging: ${a.label}</div>
    <div class="kpi-val">₹${_n(a.val)}</div>
    <div class="aging-bar"><div class="aging-fill ${a.cls}" style="width:${total?Math.round(a.val/total*100):0}%"></div></div>
  </div>`).join('');
}

// ── Expenses ─────────────────────────────────────────
async function loadExpenses(from, to) {
  const { data, error } = await supabase
    .from('expense_records')
    .select('*')
    .eq('tenant_id', tenantId)
    .gte('expense_date', from)
    .lte('expense_date', to)
    .order('expense_date', { ascending: false });

  if (error && error.code === '42P01') {
    document.getElementById('exp-tbody').innerHTML =
      '<tr><td colspan="6" class="empty">Expense table not set up yet — run the SQL from the session notes to activate.</td></tr>';
    return;
  }
  if (error) { _toast(safeErrorMessage(error, 'Could not load expenses.'), 'error'); return; }
  _expenses = data || [];
  renderExpenses(from, to);
  updateKPIs();
}

function renderExpenses(from, to) {
  const tbody = document.getElementById('exp-tbody');
  document.getElementById('exp-period-lbl').textContent = `${_fmtD(from)} to ${_fmtD(to)}`;
  let total = 0;
  tbody.innerHTML = _expenses.map(e => {
    total += parseFloat(e.amount) || 0;
    return `<tr>
      <td style="font-size:12px">${_fmtD(e.expense_date)}</td>
      <td><span class="badge b-pending" style="font-size:10px">${e.category}</span></td>
      <td>${e.description || '—'}</td>
      <td style="font-size:12px">${e.vendor || '—'}</td>
      <td style="font-weight:500">₹${_n(e.amount)}</td>
      <td style="font-size:12px">${e.approved_by_name || '—'}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" class="empty">No expenses in this period</td></tr>';
  document.getElementById('exp-total').textContent = '₹' + _n(total);
}

// ── Daily Cash ───────────────────────────────────────
// Session 344a: per IST day -- sales at their original amount, returns / cancellations completed that day, net,
// and the money actually received that day (receipts - refunds, the shift handover's rule) by mode.
let _dailyRows = [], _dailyShowOther = false, _dailyPeriod = ['', ''];   // Session 399a: what the Daily Cash export writes (declared before use)
function renderDaily(from, to) {
  _setText('daily-period-lbl', `${_fmtD(from)} to ${_fmtD(to)}`);
  const days = new Set();
  _bills.forEach(b => days.add(istDate(b.created_at)));
  (_activity.returns || []).forEach(r => days.add(r.date));
  (_activity.receipts || []).forEach(p => days.add(p.date));
  const list = [...days].filter(Boolean).sort().reverse();
  // Session 399a (owner, 4 Dec 2026): Cash · UPI · Card · Bank (NEFT / cheque), each adding up to Total Collected; a "Mode not recorded"
  // column appears only when the period holds such money (older legacy bills)
  const tot = { bills: 0, gross: 0, returns: 0, net: 0, cash: 0, upi: 0, card: 0, bank: 0, other: 0, collected: 0, pending: 0 };
  const data = list.map(d => {
    const s = summarisePeriod(_bills, _activity, d);
    const pending = _bills.filter(b => istDate(b.created_at) === d).reduce((x, b) => x + dueAmount(b), 0);
    const r = { day: d, bills: s.bills, gross: s.gross, returns: s.returns, net: s.net, cash: s.byMode.cash, upi: s.byMode.upi, card: s.byMode.card,
                bank: s.byMode.bank, other: s.byMode.other, collected: s.collected, pending };
    Object.keys(tot).forEach(k => { tot[k] += r[k]; });
    return r;
  });
  const showOther = data.some(r => Math.abs(r.other) >= 0.005);
  document.getElementById('d-h-other').hidden = !showOther;
  document.getElementById('d-t-other').hidden = !showOther;
  const rows = data.map(r => {
    const tr = _el('tr');
    tr.append(_el('td', _fmtD(r.day), 'font-size:12px;font-weight:500'), _el('td', r.bills), _el('td', '₹' + _n(r.gross)),
      _el('td', r.returns ? '− ₹' + _n(r.returns) : '₹0.00', r.returns ? 'color:var(--red)' : null), _el('td', '₹' + _n(r.net), 'font-weight:500'),
      _el('td', '₹' + _n(r.cash)), _el('td', '₹' + _n(r.upi)), _el('td', '₹' + _n(r.card)), _el('td', '₹' + _n(r.bank)));
    if (showOther) tr.append(_el('td', '₹' + _n(r.other)));
    tr.append(_el('td', '₹' + _n(r.collected), 'font-weight:600;color:var(--green-deep)'), _el('td', '₹' + _n(r.pending), 'color:var(--red)'));
    return tr;
  });
  _dailyRows = data; _dailyShowOther = showOther; _dailyPeriod = [from, to];
  const tbody = document.getElementById('daily-tbody');
  if (rows.length) tbody.replaceChildren(...rows);
  else { const tr = _el('tr'); const td = _el('td', 'No data', null, 'empty'); td.colSpan = showOther ? 13 : 12; tr.append(td); tbody.replaceChildren(tr); }
  _setText('d-t-bills', tot.bills);
  _setText('d-t-sales', '₹' + _n(tot.gross));
  _setText('d-t-returns', tot.returns ? '− ₹' + _n(tot.returns) : '₹0.00');
  _setText('d-t-net', '₹' + _n(tot.net));
  _setText('d-t-cash', '₹' + _n(tot.cash));
  _setText('d-t-upi', '₹' + _n(tot.upi));
  _setText('d-t-card', '₹' + _n(tot.card));
  _setText('d-t-bank', '₹' + _n(tot.bank));
  _setText('d-t-other', '₹' + _n(tot.other));
  _setText('d-t-collected', '₹' + _n(tot.collected));
  _setText('d-t-pending', '₹' + _n(tot.pending));
}

// ── KPI update ────────────────────────────────────────
// Session 344a: Revenue = net sales (gross - returns completed in the period); Collected = receipts - refunds of the period
function updateKPIs() {
  const s = summarisePeriod(_bills, _activity);
  const outstanding = _outstanding.reduce((x,b)=>x+dueAmount(b),0);
  const expenses = _expenses.reduce((x,e)=>x+(parseFloat(e.amount)||0),0);

  _setText('k-revenue', '₹' + _n(s.net));
  _setText('k-revenue-sub', `Gross ₹${_n(s.gross)} − Returns ₹${_n(s.returns)}`);
  _setText('k-collected', '₹' + _n(s.collected));
  _setText('k-collected-sub', `Receipts ₹${_n(s.receiptsIn + s.legacy)} − Refunds ₹${_n(s.refundsOut)}`
    + (s.net > 0 ? ` · ${Math.round(s.collected / s.net * 100)}% of net` : ''));
  _setText('k-outstanding', '₹' + _n(outstanding));
  _setText('k-outstanding-sub', _outstanding.length + ' bills pending');
  _setText('k-expenses', '₹' + _n(expenses));
  _setText('k-expenses-sub', _expenses.length + ' entries');
  _setText('k-bills', _bills.length);
  _setText('k-bills-sub', `in selected period · ${s.returnsCount} returns / cancellations`);
}

// ── Expense modal ─────────────────────────────────────
window.openExpenseModal = function() {
  document.getElementById('ex-date').value = todayLocalStr();
  document.getElementById('ex-amount').value = '';
  document.getElementById('ex-category').value = '';
  document.getElementById('ex-vendor').value = '';
  document.getElementById('ex-desc').value = '';
  document.getElementById('ex-notes').value = '';
  document.getElementById('expense-modal').classList.add('show');
};

window.closeExpenseModal = function() {
  document.getElementById('expense-modal').classList.remove('show');
};

window.saveExpense = async function() {
  const date   = document.getElementById('ex-date').value;
  const amount = parseFloat(document.getElementById('ex-amount').value);
  const cat    = document.getElementById('ex-category').value;
  const desc   = document.getElementById('ex-desc').value.trim();
  if (!date || !amount || !cat || !desc) { _toast('Date, amount, category and description are required', 'error'); return; }

  const { error } = await supabase.from('expense_records').insert({
    tenant_id: tenantId,
    expense_date: date,
    amount,
    category: cat,
    description: desc,
    vendor: document.getElementById('ex-vendor').value.trim() || null,
    notes:  document.getElementById('ex-notes').value.trim() || null,
    recorded_by: sess.id,
    approved_by_name: sess.full_name,
  });
  if (error) { _toast(safeErrorMessage(error, 'Could not save expense.'), 'error'); return; }
  closeExpenseModal();
  _toast('Expense saved', 'success');
  const from = document.getElementById('date-from').value;
  const to   = document.getElementById('date-to').value;
  if (from && to) loadExpenses(from, to);
};

// ── CSV exports ───────────────────────────────────────
// Session 344a: sales rows (each bill at its original amount, on its own date) + one row per return / cancellation
// completed in the period (negative, on the return date) + Gross / Returns / Net totals
window.exportCSV = window.exportRevCSV = function() {
  const s = summarisePeriod(_bills, _activity);
  const rows = _bills.map(b => ({
    Row: !isSale(b) ? 'Not a sale (GST ' + (b.document_status || '') + ')' : isCancelledBill(b) ? 'Sale (cancelled ' + istDate(b.cancelled_at) + ')' : 'Sale',
    Date: istDate(b.created_at), Document: b.document_number || '',
    'Of bill': '', Patient: b.patients?.name || '', Type: b.bill_type, Total: b.total_amount, Amount: b.final_amount,
    Payment: b.payment_mode, Status: b.status,
  })).concat((_activity.returns || []).map(r => ({
    Row: _RET_KIND[r.kind] || 'Return', Date: r.date, Document: r.return_no, 'Of bill': `${r.document_number || ''} (${r.bill_date})`,
    Patient: _billNames[r.bill_id] || '', Type: r.bill_type, Total: '', Amount: -Number(r.amount || 0),
    Payment: _retSettle(r).toLowerCase(), Status: r.kind,
  })));
  rows.push({ Row: 'TOTAL Gross sales', Amount: s.gross }, { Row: 'TOTAL Returns / cancellations', Amount: -s.returns },
            { Row: 'TOTAL Net', Amount: s.net }, { Row: 'TOTAL Collected (receipts - refunds)', Amount: s.collected });
  _csvDownload(rows, 'revenue', _revPeriod ? `revenue_${_revPeriod.from}_to_${_revPeriod.to}.csv` : null);   // (C) named after the period, not the export day
};

window.exportOutstandingCSV = function() { _csvDownload(_outstanding.map(b => ({
  Date: istDateOf(b.created_at), Patient: b.patients?.name,
  Type: b.bill_type, Amount: b.final_amount, Due: dueAmount(b), Status: b.status,
})), 'outstanding'); };

window.exportExpCSV = function() { _csvDownload(_expenses.map(e => ({
  Date: e.expense_date, Category: e.category, Description: e.description,
  Vendor: e.vendor, Amount: e.amount,
})), 'expenses'); };

// Session 399a (owner, 4 Dec 2026): the Daily Cash export is a real CSV with the same columns as the table (was a "use Print" notice)
window.exportDailyCSV = function() {
  if (!_dailyRows.length) { _toast('No data to export', 'info'); return; }
  const head = ['Date', 'Bills', 'Sales (gross)', 'Returns', 'Net', 'Cash', 'UPI', 'Card', 'Bank (NEFT / cheque)', ...(_dailyShowOther ? ['Mode not recorded'] : []), 'Total Collected', 'Outstanding Added'];
  const num = v => (Math.round((Number(v) || 0) * 100) / 100).toFixed(2);
  const line = r => [r.day, r.bills, num(r.gross), num(-r.returns), num(r.net), num(r.cash), num(r.upi), num(r.card), num(r.bank),
                     ...(_dailyShowOther ? [num(r.other)] : []), num(r.collected), num(r.pending)];
  const tot = k => _dailyRows.reduce((x, r) => x + (Number(r[k]) || 0), 0);
  const total = ['Total', tot('bills'), num(tot('gross')), num(-tot('returns')), num(tot('net')), num(tot('cash')), num(tot('upi')), num(tot('card')),
                 num(tot('bank')), ...(_dailyShowOther ? [num(tot('other'))] : []), num(tot('collected')), num(tot('pending'))];
  const csv = [head, ..._dailyRows.map(line), total].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a'); a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
  a.download = `daily_cash_${_dailyPeriod[0]}_to_${_dailyPeriod[1]}.csv`; a.click();
};

function _csvDownload(rows, name, fileName) {
  if (!rows.length) { _toast('No data to export', 'info'); return; }
  const keys = Object.keys(rows[0]);
  const csv = [keys.join(','), ...rows.map(r => keys.map(k => `"${String(r[k]||'').replace(/"/g,'""')}"`).join(','))].join('\n');
  const a = document.createElement('a'); a.href = 'data:text/csv;charset=utf-8,'+encodeURIComponent(csv);
  a.download = fileName || `${name}_${todayLocalStr()}.csv`; a.click();
}

// ── Helpers ───────────────────────────────────────────
function _fmt(d) { return d instanceof Date ? localDateStr(d) : d; }
function _fmtD(s) {
  if (!s) return '—';
  return new Date(s+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); // ist-ok: local calendar date, same day everywhere
}
function _n(v) { return (parseFloat(v)||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}); }
function _esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function _toast(msg, type='success') { notify(msg, type); }   // Session 323: shared top-layer notify()

// ── Insurance Cycles ──────────────────────────────────
const INSURANCE_PROVIDERS = [
  'Star Health & Allied Insurance','New India Assurance','United India Insurance',
  'National Insurance','HDFC ERGO Health','ICICI Lombard','Bajaj Allianz Health',
  'Care Health','Niva Bupa','Aditya Birla Health','Tata AIG','SBI Health Insurance',
  'Digit Insurance','Kotak Mahindra Health','Future Generali',
];
const TPA_LIST = [
  'Medi Assist India','MD India Healthcare','Vipul Medcorp','Family Health Plan (FHPL)',
  'Paramount Health Services','Heritage Health','Dedicated Healthcare Services',
  'East West Assist','Ericson TPA','Genins India','Anmol Medicare',
];

// A2a §520 (owner decision 20): exact amounts, never ₹1.2K / ₹3.4L
const _fmtAmt = n => formatINR(n);
const _daysSince = iso => {
  const d = Math.floor((Date.now() - new Date(iso)) / 86400000);
  return d === 0 ? 'Today' : d + 'd ago';
};
const _daysStyle = iso => {
  const d = Math.floor((Date.now() - new Date(iso)) / 86400000);
  return d > 30 ? 'color:var(--red);font-weight:600' : d > 7 ? 'color:var(--gold)' : '';
};
const _csBadge = s => ({
  pre_auth_pending:  `<span class="cs-badge cs-pending">Pre-Auth ⏳</span>`,
  pre_auth_approved: `<span class="cs-badge cs-approved">Auth ✅</span>`,
  submitted:         `<span class="cs-badge cs-submitted">Submitted</span>`,
  settled:           `<span class="cs-badge cs-settled">Settled ✅</span>`,
  partial_settled:   `<span class="cs-badge cs-partial">Partial</span>`,
  rejected:          `<span class="cs-badge cs-rejected">Rejected ✗</span>`,
})[s] || '—';
const _payerChip = b => {
  if (b.payer_type === 'pmjay') return `<span class="payer-chip pmjay">PMJAY</span>`;
  if (['cghs','echs','esi'].includes(b.payer_type)) return `<span class="payer-chip gov">${b.payer_type.toUpperCase()}</span>`;
  return `<span class="payer-chip ins">${b.tpa_name||b.insurance_provider||'Insurance'}</span>`;
};

async function loadInsuranceClaims() {
  if (_insLoaded) { renderInsClaims(); return; }
  const { data } = await supabase.from('bills')
    .select('id,visit_id,final_amount,patient_due,created_at,bill_type,payer_type,tpa_name,insurance_provider,policy_number,pre_auth_number,pre_auth_status,pre_auth_amount,insurance_approved_amount,insurance_settled_amount,insurance_claim_status,patients(name),visits(id,chief_complaint,created_at)')
    .eq('tenant_id', tenantId).neq('payer_type','self_pay')
    .order('created_at',{ascending:false}).limit(200);
  _insClaims = data || [];
  _insLoaded = true;
  renderInsClaims();
  renderPreAuth();
}

window.filterInsClaims = function(status, el) {
  _insFilter = status;
  document.querySelectorAll('.ins-filter').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  renderInsClaims();
};

function renderInsClaims() {
  const rows = _insFilter === 'all' ? _insClaims : _insClaims.filter(b => b.insurance_claim_status === _insFilter);
  const wrap = document.getElementById('ins-claims-wrap');
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">No insurance claims${_insFilter !== 'all' ? ' with this status' : ''}</div>`;
    return;
  }
  wrap.innerHTML = `<table>
    <thead><tr><th>Patient</th><th>Type</th><th>Payer</th><th style="text-align:right">Bill</th><th style="text-align:right">Approved</th><th style="text-align:right">Patient Due</th><th>Days</th><th>Status</th><th>Action</th></tr></thead>
    <tbody>${rows.map(b=>`<tr>
      <td><strong>${_esc(b.patients?.name||'—')}</strong>${b.visits?.chief_complaint?`<div style="font-size:11px;color:var(--text-muted)">Visit: ${_esc(b.visits.chief_complaint.slice(0,40))}</div>`:''} ${b.policy_number?`<div style="font-size:11px;color:var(--text-muted)">Policy: ${_esc(b.policy_number)}</div>`:''}</td>
      <td><span class="badge b-pending" style="font-size:10px">${_esc(b.bill_type||'OPD')}</span></td>
      <td>${_payerChip(b)}</td>
      <td style="text-align:right">${_fmtAmt(b.final_amount)}</td>
      <td style="text-align:right">${b.insurance_approved_amount?_fmtAmt(b.insurance_approved_amount):'—'}</td>
      <td style="text-align:right;font-weight:600;color:var(--red)">${_fmtAmt(b.patient_due??b.final_amount)}</td>
      <td style="${_daysStyle(b.created_at)}">${_daysSince(b.created_at)}</td>
      <td>${_csBadge(b.insurance_claim_status)}</td>
      <td><button class="btn btn-outline btn-sm" data-onclick="openInsModal" data-onclick-a0="${_esc(b.id)}">✏️ Edit</button></td>
    </tr>`).join('')}</tbody>
  </table>`;
}

function renderPreAuth() {
  const rows = _insClaims.filter(b => ['pre_auth_pending','pre_auth_approved'].includes(b.insurance_claim_status));
  const wrap = document.getElementById('ins-preauth-wrap');
  if (!wrap) return;
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">No bills awaiting pre-auth approval</div>`;
    return;
  }
  wrap.innerHTML = `<table>
    <thead><tr><th>Patient</th><th>Payer</th><th style="text-align:right">Bill</th><th style="text-align:right">Pre-Auth Amount</th><th>Pre-Auth Ref</th><th>Status</th><th>Action</th></tr></thead>
    <tbody>${rows.map(b=>`<tr>
      <td><strong>${_esc(b.patients?.name||'—')}</strong></td>
      <td>${_payerChip(b)}</td>
      <td style="text-align:right">${_fmtAmt(b.final_amount)}</td>
      <td style="text-align:right">${b.pre_auth_amount?_fmtAmt(b.pre_auth_amount):'—'}</td>
      <td style="font-size:12px">${_esc(b.pre_auth_number||'—')}</td>
      <td>${_csBadge(b.insurance_claim_status)}</td>
      <td><button class="btn btn-outline btn-sm" data-onclick="openInsModal" data-onclick-a0="${_esc(b.id)}">✏️ Update</button></td>
    </tr>`).join('')}</tbody>
  </table>`;
}

let _insApprovedLocked = false;   // Session 403 (§797, owner D5)
window.openInsModal = async function(billId) {
  _insBillId = billId;
  const pSel = document.getElementById('ins-provider');
  const tSel = document.getElementById('ins-tpa');
  pSel.innerHTML = '<option value="">— Select Provider —</option>' + INSURANCE_PROVIDERS.map(p=>`<option value="${p}">${p}</option>`).join('');
  tSel.innerHTML = '<option value="">— Select TPA —</option>' + TPA_LIST.map(t=>`<option value="${t}">${t}</option>`).join('');
  const {data:b} = await supabase.from('bills')
    .select('id,final_amount,patient_due,payer_type,insurance_provider,tpa_name,policy_number,pre_auth_number,pre_auth_status,pre_auth_amount,insurance_approved_amount,insurance_settled_amount,insurance_settlement_date,insurance_claim_status,pmjay_package_code,pmjay_mo_approved,is_cashless,bill_type,patients(name)')
    .eq('id',billId).single();
  if (!b) return;
  document.getElementById('ins-bill-info').innerHTML =
    `Patient: <strong>${_esc(b.patients?.name||'—')}</strong> &nbsp;|&nbsp; ${_esc(b.bill_type||'OPD')} &nbsp;|&nbsp; Bill: <strong>${_fmtAmt(b.final_amount)}</strong> &nbsp;|&nbsp; Patient Due: <strong style="color:var(--red)">${_fmtAmt(b.patient_due??b.final_amount)}</strong>`;
  document.getElementById('ins-payer-type').value    = b.payer_type||'insurance';
  pSel.value = b.insurance_provider||'';
  tSel.value = b.tpa_name||'';
  document.getElementById('ins-policy').value         = b.policy_number||'';
  document.getElementById('ins-preauth-num').value    = b.pre_auth_number||'';
  document.getElementById('ins-preauth-amt').value    = b.pre_auth_amount||'';
  document.getElementById('ins-preauth-status').value = b.pre_auth_status||'not_required';
  document.getElementById('ins-approved-amt').value   = b.insurance_approved_amount||'';
  // Session 403 (§797, owner D5): a bill with an approved write-off keeps its approved amount (it holds the write-off) -- locked here
  _insApprovedLocked = await lockApprovedAmountBox(supabase, b, document.getElementById('ins-approved-amt'));
  document.getElementById('ins-claim-status').value   = b.insurance_claim_status||'pre_auth_pending';
  document.getElementById('ins-settled-amt').value    = b.insurance_settled_amount||'';
  document.getElementById('ins-settled-date').value   = b.insurance_settlement_date||'';
  document.getElementById('ins-pmjay-code').value     = b.pmjay_package_code||'';
  document.getElementById('ins-pmjay-mo').checked     = b.pmjay_mo_approved||false;
  document.getElementById('ins-cashless').checked     = b.is_cashless!==false;
  onInsPayerChange();
  document.getElementById('ins-modal-bg').classList.add('show');
};

window.onInsPayerChange = function() {
  const pt = document.getElementById('ins-payer-type').value;
  document.getElementById('ins-fields-wrap').style.display = 'block';
  document.getElementById('ins-pmjay-wrap').style.display = pt==='pmjay'?'block':'none';
};

window.closeInsModal = function() {
  document.getElementById('ins-modal-bg').classList.remove('show');
};

window.saveInsuranceDetails = async function() {
  if (!_insBillId) return;
  const pt = document.getElementById('ins-payer-type').value;
  const payload = {
    payer_type: pt,
    insurance_claim_status: document.getElementById('ins-claim-status').value,
    insurance_provider:     document.getElementById('ins-provider').value||null,
    tpa_name:               document.getElementById('ins-tpa').value||null,
    policy_number:          document.getElementById('ins-policy').value.trim()||null,
    pre_auth_number:        document.getElementById('ins-preauth-num').value.trim()||null,
    pre_auth_status:        document.getElementById('ins-preauth-status').value,
    pre_auth_amount:        parseFloat(document.getElementById('ins-preauth-amt').value)||0,
    insurance_approved_amount: parseFloat(document.getElementById('ins-approved-amt').value)||0,   // left out below when locked (Session 403)
    insurance_settled_amount:  parseFloat(document.getElementById('ins-settled-amt').value)||0,
    insurance_settlement_date: document.getElementById('ins-settled-date').value||null,
    pmjay_package_code:     document.getElementById('ins-pmjay-code').value.trim()||null,
    pmjay_mo_approved:      document.getElementById('ins-pmjay-mo').checked,
    is_cashless:            document.getElementById('ins-cashless').checked,
  };
  if (_insApprovedLocked) delete payload.insurance_approved_amount;
  const btn = document.getElementById('ins-save-btn');
  btn.disabled = true; btn.textContent = 'Saving…';
  const {error} = await supabase.from('bills').update(payload).eq('id',_insBillId).eq('tenant_id',tenantId);
  btn.disabled = false; btn.textContent = 'Save Details';
  if (error) { _toast(safeErrorMessage(error, 'Could not save insurance details.'),'error'); return; }
  _toast('Insurance details saved','success');
  closeInsModal();
  _insLoaded = false;
  loadInsuranceClaims();
};

// ── Init ──────────────────────────────────────────────
applyPreset();
// ── D3 (spec §2.1, owner OD4 / OD10, coverage part 1f): the Finance frame ─────────────────────────────────────────────────────
// The left menu = the Revenue sub-tabs (Collections · Tax & GST · Controls); each item clicks the page's OWN sub-tab button (same switchSub
// call, same ids, same badges); a sub-tab hidden for this role = its menu item hidden. Insurance and Expenses stay as tabs in their group.
// For a role with no Revenue group (receptionist) the menu holds the Insurance tabs. Nothing is read twice: counts are the page's own.
const FIN_MENU = [
  { label: 'Collections', items: [
    { key: 'receipts', sub: 'receipts', label: 'All receipts', icon: '🧾' },
    { key: 'outstanding', sub: 'outstanding', label: 'Outstanding', icon: '⏳' },
    { key: 'daily', sub: 'daily', label: 'Daily cash', icon: '📅' },
    { key: 'vbsearch', sub: 'vbsearch', label: 'Visits & bills', icon: '🔎' },
    { key: 'creditnotes', sub: 'creditnotes', label: 'Credit notes', icon: '📄' },
    { key: 'pharmreturns', sub: 'pharmreturns', label: 'Pharmacy returns', icon: '↩' },
    { key: 'labowed', sub: 'labowed', label: 'Lab owed & waived', icon: '🧪' },
    { key: 'depwaivers', sub: 'depwaivers', label: 'Deposit waivers', icon: '🛏️' },
  ] },
  { label: 'Tax & GST', items: [
    { key: 'itemtax', sub: 'itemtax', label: 'Medicine tax', icon: '🏷' },
    { key: 'gstreturns', sub: 'gstreturns', label: 'GST returns', icon: '📑' },
    { key: 'taxsettings', sub: 'taxsettings', label: 'Tax settings', icon: '⚙' },
  ] },
  { label: 'Controls', items: [{ key: 'shift', label: 'Shift handovers', icon: '🤝', href: 'shift-close.html?tab=review' }] },
];
const FIN_INS_MENU = [{ label: 'Insurance cycles', items: [
  { key: 'claims', grp: 'insurance', sub: 'claims', label: 'Claims register', icon: '🏥' },
  { key: 'preauth', grp: 'insurance', sub: 'preauth', label: 'Pre-auth tracking', icon: '📋' }] }];
// the count each item carries = the badge / figure the page already writes
const FIN_BADGE = { pharmreturns: 'pharmreturns-badge', itemtax: 'itemtax-badge', taxsettings: 'taxsettings-badge' };
const _d3SubBtn = (grp, sub) => document.querySelector(`#grp-${grp} .sub-tab[data-onclick-a1="${sub}"]`);
const _d3Shown = e => !!e && !e.hidden && e.style.display !== 'none';
const _d3RevenueOn = () => _d3Shown(document.querySelector('.grp-tab[data-grp="revenue"]'));
const _d3Items = () => (_d3RevenueOn() ? FIN_MENU : FIN_INS_MENU).flatMap(g => g.items);
let _d3FinActive = null;
function _d3FinMenu() {
  const menu = document.getElementById('d3-menu');
  if (!menu) return;
  const groups = (_d3RevenueOn() ? FIN_MENU : FIN_INS_MENU).map(g => ({ label: g.label,
    items: g.items.filter(it => it.href || _d3Shown(_d3SubBtn(it.grp || 'revenue', it.sub))).map(({ key, label, icon, href }) => ({ key, label, icon, href })) }))
    .filter(g => g.items.length);
  renderD3Menu(menu, groups, { activeKey: _d3FinActive, label: 'Finance menu' });
  _d3FinCounts();
}
function _d3FinCounts() {
  const n = parseInt(document.getElementById('k-outstanding-sub')?.textContent || '', 10);
  setD3Count('outstanding', Number.isFinite(n) ? n : 0);
  for (const [k, id] of Object.entries(FIN_BADGE)) {
    const b = document.getElementById(id);
    setD3Count(k, b && !b.hidden ? parseInt(b.textContent, 10) || 0 : 0);
  }
}
function _d3FinCrumb() {
  const it = _d3Items().find(x => x.key === _d3FinActive);
  const grp = document.querySelector('.grp-tab.active')?.textContent.replace(/^[^A-Za-z]+/, '').trim();
  const c = document.getElementById('d3-fin-crumb-item');
  if (c) c.textContent = it ? it.label : (grp || '');
}
window.d3MenuToggle = d3MenuToggle;
window.d3Go = function (key) {
  const it = _d3Items().find(x => x.key === key);
  if (!it || it.href) return;
  const grp = it.grp || 'revenue';
  const gb = document.querySelector(`.grp-tab[data-grp="${grp}"]`);
  if (gb && !gb.classList.contains('active')) window.switchGrp(grp, gb);
  _d3SubBtn(grp, it.sub)?.click();   // the page's own sub-tab (switchSub + its lazy mount)
};
// the open item follows every sub-tab / group switch, whoever made it (a menu click, a link inside the page, a CN number search ...)
{
  const _sub = window.switchSub, _grp = window.switchGrp;
  window.switchSub = function (grp, sub, el) {
    _sub(grp, sub, el);
    const k = _d3Items().find(x => (x.grp || 'revenue') === grp && x.sub === sub)?.key;
    _d3FinActive = k || null; setD3Active(k || 'none'); _d3FinCrumb();
  };
  window.switchGrp = function (grp, el) {
    _grp(grp, el);
    const act = document.querySelector(`#grp-${grp} .sub-tab.active`)?.dataset.onclickA1;
    const k = _d3Items().find(x => (x.grp || 'revenue') === grp && x.sub === act)?.key;
    _d3FinActive = k || null; setD3Active(k || 'none'); _d3FinCrumb();
  };
}
// a period chip sets the page's own Period select (Quarter / Year stay in that dropdown, OD10 F9); Apply still loads
window.d3Period = function (val) {
  const sel = document.getElementById('period-preset');
  if (!sel) return;
  sel.value = val;
  window.applyPreset();
  _d3SyncChips();
  if (val === 'custom') document.getElementById('date-from')?.focus();
};
function _d3SyncChips() {
  const v = document.getElementById('period-preset')?.value;
  document.querySelectorAll('#d3-fin-chips .d3-chip-btn').forEach(c => c.setAttribute('aria-pressed', String(c.dataset.onclickA0 === v)));
  const more = document.getElementById('d3-fin-more');
  if (more) more.value = v === 'quarter' || v === 'year' ? v : '';
}
// "More ▾": This quarter / This year (OD10 F9) -> the page's own select
window.d3PeriodMore = function (val) { if (val === 'quarter' || val === 'year') window.d3Period(val); else _d3SyncChips(); };
(function _d3FinFrame() {
  if (!document.body.classList.contains('d3')) return;
  const page = document.querySelector('.page'), h1 = page?.querySelector('h1'), sub = page?.querySelector('.subtitle');
  if (!page || !h1) return;
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  // title row: crumb "Admin / Finance & Accounts / <item>", the h1, Export CSV (moved from the filter bar: the same button, OD10 F12)
  const head = mk('div', 'd3-fin-title');
  const crumb = mk('p', 'd3-crumb'); crumb.append('Admin / Finance & Accounts / ', mk('span', null, ''));
  crumb.lastChild.id = 'd3-fin-crumb-item';
  const left = mk('div', 'd3-fin-title-left'); left.append(crumb, h1);
  const right = mk('div', 'd3-fin-title-right');
  const exp = document.querySelector('.filter-bar [data-onclick="exportCSV"]');
  if (exp) { exp.classList.add('d3-btn', 'd3-btn-outline'); right.append(exp); }
  head.append(left, right);
  page.prepend(head);
  if (sub) sub.hidden = true;
  // the receptionist / cashier info line under the title; the top alert area (OD10: OPD procedures with no price, refunds overdue)
  const top = mk('div', 'd3-fin-top'); top.id = 'd3-fin-top';
  head.after(top);
  const unpriced = document.getElementById('opd-unpriced');
  if (unpriced) {
    const line = mk('div', 'd3-alert d3-up-card'); line.id = 'd3-up-card'; line.hidden = true;
    const icon = mk('span', 'd3-alert-icon', '❓'); icon.setAttribute('aria-hidden', 'true');
    const body = mk('div', 'd3-alert-body'); body.append(mk('div', 'd3-tm-title', 'OPD procedures with no price'),
      mk('div', 'd3-tm-line', 'Reception cannot bill these until each one gets its fee or is cancelled'));
    const n = mk('span', 'd3-tm-count', '0'); n.id = 'd3-up-count';
    const open = mk('button', 'd3-pill-open', 'Open ›'); open.type = 'button'; open.id = 'd3-up-open'; open.dataset.onclick = 'd3ToggleUnpriced';
    open.setAttribute('aria-expanded', 'false'); open.setAttribute('aria-controls', 'opd-unpriced');
    line.append(icon, body, n, open);
    top.append(line, unpriced);
    unpriced.classList.add('d3-up-closed');
    const sync = () => {
      const h = document.getElementById('opd-unpriced-h');
      const m = h && (h.textContent.match(/\((\d+)\)\s*$/) || [])[1];
      // a load error (no heading) stays open so the message is seen; nothing to price = nothing shown
      line.hidden = unpriced.hidden || !m;
      if (!m && !unpriced.hidden) unpriced.classList.remove('d3-up-closed');
      n.textContent = m || '0';
    };
    new MutationObserver(sync).observe(unpriced, { childList: true, attributes: true, attributeFilter: ['hidden'] });
    sync();
    if (location.hash === '#opd-unpriced') window.d3ToggleUnpriced?.(true);
    window.addEventListener('hashchange', () => { if (location.hash === '#opd-unpriced') window.d3ToggleUnpriced(true); });
  }
  document.querySelectorAll('.fin-mode-line, .fin-cn-overdue').forEach(b => (b.classList.contains('fin-mode-line') ? head.after(b) : top.append(b)));
  // the group buttons above the filter card (board)
  const nav = document.querySelector('.grp-nav'), bar = document.querySelector('.filter-bar');
  if (nav && bar) bar.before(nav);
  // period chips (Today / This week / This month / Custom) -> the page's own select; Apply = saffron
  if (bar) {
    const chips = mk('div', 'd3-chips'); chips.id = 'd3-fin-chips'; chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Period');
    for (const [v, t] of [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['custom', 'Custom']]) {
      const c = mk('button', 'd3-chip-btn', t); c.type = 'button'; c.dataset.onclick = 'd3Period'; c.dataset.onclickA0 = v; chips.append(c);
    }
    const sel = document.getElementById('period-preset');
    sel?.before(chips);
    if (sel) {
      // owner review of d3_finance.png (7 Dec): no duplicate "Today" -- the visible dropdown is only "More ▾" (This quarter / This year);
      // the page's own select stays (hidden) and is what applyPreset() reads
      const more = mk('select', 'd3-fin-more'); more.id = 'd3-fin-more'; more.setAttribute('aria-label', 'More periods');
      more.dataset.onchange = 'd3PeriodMore'; more.dataset.onchangeA0 = '@value';
      for (const [v, t] of [['', 'More ▾'], ['quarter', 'This quarter'], ['year', 'This year']]) { const o = mk('option', null, t); o.value = v; more.append(o); }
      chips.after(more);
      sel.hidden = true;
    }
    bar.querySelector('[data-onclick="loadAll"]')?.classList.add('d3-btn', 'd3-btn-apply');
    _d3SyncChips();
  }
  // 4 KPI tiles (board): Net revenue, Collected, Outstanding ("n bills — follow up →"), Bills · expenses (the expenses figure moves into the
  // Bills tile: the same elements, ids kept)
  const kb = document.getElementById('k-bills'), ke = document.getElementById('k-expenses');
  if (kb && ke) {
    const billsTile = kb.closest('.kpi'), expTile = ke.closest('.kpi');
    billsTile.querySelector('.kpi-label').textContent = 'Bills · expenses';
    const pair = mk('div', 'd3-kpi-pair'); kb.before(pair); pair.append(kb, mk('span', 'd3-kpi-dot', '·'), ke);   // "1 · ₹0" on one line
    billsTile.append(document.getElementById('k-expenses-sub'));
    expTile.remove();
    billsTile.classList.add('d3-kpi-bills');
  }
  const ko = document.getElementById('k-outstanding-sub');
  if (ko) {
    const follow = mk('button', 'd3-link', 'follow up →'); follow.type = 'button'; follow.dataset.onclick = 'd3Go'; follow.dataset.onclickA0 = 'outstanding';
    ko.after(follow);
    new MutationObserver(_d3FinCounts).observe(ko, { childList: true, characterData: true, subtree: true });
  }
  // OPD treatment deposits held / Treatment refunds due: two compact terracotta cards (count + Open); Open shows the detail (OD10, board)
  const tm = document.getElementById('treatment-money');
  if (tm) {
    const cards = mk('div', 'd3-tm-cards'); cards.id = 'd3-tm-cards'; cards.hidden = true;
    const card = (key, title, emptyLine) => {
      const c = mk('div', 'd3-alert d3-tm-card'); c.dataset.tm = key;
      const icon = mk('span', 'd3-alert-icon', key === 'held' ? '🏠' : '↩'); icon.setAttribute('aria-hidden', 'true');
      const body = mk('div', 'd3-alert-body'); body.append(mk('div', 'd3-tm-title', title), mk('div', 'd3-tm-line', emptyLine));
      const n = mk('span', 'd3-tm-count', '0');
      const open = mk('button', 'd3-pill-open', 'Open ›'); open.type = 'button'; open.dataset.onclick = 'd3OpenTreatmentMoney';
      c.append(icon, body, n, open); return c;
    };
    cards.append(card('held', 'OPD treatment deposits held', "deposits are the patient's money, not revenue"), card('due', 'Treatment refunds due', 'waiting for a decision or the payout'));
    tm.before(cards);
    tm.classList.add('d3-tm-detail', 'd3-tm-closed');
    const sync = () => {
      const hs = [...tm.querySelectorAll('h2')].map(h => (h.textContent.match(/\((\d+)\)\s*$/) || [])[1]);
      cards.hidden = tm.hidden;
      [['held', hs[0]], ['due', hs[1]]].forEach(([k, v]) => {
        const c = cards.querySelector(`[data-tm="${k}"]`);
        c.querySelector('.d3-tm-count').textContent = v ?? '—';
        if (v === '0') c.querySelector('.d3-tm-line').textContent = k === 'held' ? "None right now · deposits are the patient's money, not revenue" : 'None waiting';
      });
    };
    new MutationObserver(sync).observe(tm, { childList: true, attributes: true, attributeFilter: ['hidden'] });
    sync();
    // on the revenue roles the cards sit under the KPI tiles (board); a role without the Revenue group keeps them at the top
    const kpi = document.getElementById('kpi-row');
    if (kpi && _d3RevenueOn()) kpi.after(cards, tm);
  }
  // the menu follows the sub-tabs' own hidden state (set by the role rules above / later) and their badges
  for (const b of document.querySelectorAll('#grp-revenue .sub-tab, .grp-tab'))
    new MutationObserver(_d3FinMenu).observe(b, { attributes: true, attributeFilter: ['hidden', 'style'] });
  for (const id of Object.values(FIN_BADGE)) {
    const b = document.getElementById(id);
    if (b) new MutationObserver(_d3FinCounts).observe(b, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  }
  _d3FinActive = _d3RevenueOn() ? (_d3Items().find(x => x.sub === document.querySelector('#grp-revenue .sub-tab.active')?.dataset.onclickA1)?.key || 'receipts')
    : (_d3Items().find(x => x.sub === document.querySelector('#grp-insurance .sub-tab.active')?.dataset.onclickA1)?.key || 'claims');
  _d3FinMenu();
  _d3FinCrumb();
  // ?open=<item> (e.g. the Super Admin / MS "Deposit waivers" link) opens that item when this role has it
  const want = new URLSearchParams(location.search).get('open');
  if (want && _d3Items().some(x => x.key === want)) window.d3Go(want);
})();
window.d3ToggleUnpriced = function (forceOpen) {
  const sec = document.getElementById('opd-unpriced'), b = document.getElementById('d3-up-open');
  if (!sec || !b) return;
  const open = forceOpen === true ? true : sec.classList.contains('d3-up-closed');
  sec.classList.toggle('d3-up-closed', !open);
  b.setAttribute('aria-expanded', String(open));
  b.textContent = open ? 'Close ‹' : 'Open ›';
};
if (location.hash === '#opd-unpriced') window.d3ToggleUnpriced(true);   // the 🔔 alert's link opens it (defined only now)
window.d3OpenTreatmentMoney = function () {
  const tm = document.getElementById('treatment-money');
  if (!tm) return;
  tm.classList.remove('d3-tm-closed');
  tm.scrollIntoView({ block: 'start', behavior: 'smooth' });
};

await loadAll();
