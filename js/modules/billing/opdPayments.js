// opdPayments.js -- Session 324 (TODO_LATER.md §96).
//
// Settles a pending OPD / investigation bill in full through record_opd_bill_payment()
// (sql/session324_opd_payments.sql): the bill becomes "paid" and the payment gets a
// receipt number from the organisation's RCPT series -- the same ledger and receipt print
// page (printReceipt.html) IPD payments already use. Used by reception's queue and
// finance's Outstanding list.
import { billCategory } from './billCategory.js';
import { escapeHtml } from '../../utils/validators.js';   // A2d 408 (§878): the module escapes with the shared helper itself; an escaper handed in is not used

// Who may print / reprint bills and receipts and use "Visits & Bills" (Session 328) = the database's own list in
// record_document_print() / search_visits_bills(); doctors and nurses are deliberately NOT on it (financial records).
export const DOC_PRINT_ROLES = ['receptionist', 'cashier', 'accountant', 'finance_manager', 'dept_admin', 'super_admin'];
export function canReprintDocs(profile) {
  return DOC_PRINT_ROLES.includes(profile?.role) || DOC_PRINT_ROLES.includes(profile?.secondary_role);
}
// A nurse covering reception may print the document she herself just created / received (the server checks created_by /
// received_by) but has no search and no reprint lists: only the immediate "Bill cum Receipt" after her own collection.
export function canPrintOwnDocs(profile) {
  return canReprintDocs(profile) || profile?.role === 'nurse' || profile?.secondary_role === 'nurse';
}

// = the database's own role list (record_opd_bill_payment); the page only hides the button.
const COLLECT_ROLES = ['receptionist', 'cashier', 'accountant', 'finance_manager', 'super_admin', 'dept_admin'];

export function canCollectOpd(profile) {
  return COLLECT_ROLES.includes(profile?.role) || COLLECT_ROLES.includes(profile?.secondary_role);
}

// Same conditions the server checks -- a button never offers something it will refuse.
export function isCollectableOpdBill(b) {
  return !!b && ['opd', 'investigation'].includes(billCategory(b.bill_type))
    && ['pending', 'unpaid'].includes(b.status)
    && (b.payer_type || 'self_pay') === 'self_pay'
    && Number(b.final_amount) > 0
    && b.document_status !== 'draft' && b.document_status !== 'cancelled';
}

// Mode picker + reference box + button. The page provides window.collectOpdBill(billId).
// billId is a uuid from our own query; the ids are safe in attributes. Its own class, not
// reception's .q-edit-btn (the queue binds every .q-edit-btn to its Edit dialog).
export function opdCollectControlsHtml(billId) {
  // WCAG 2.1 AA touch targets: every control is at least 44 × 44 px.
  return `<span class="opd-collect" style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap">
    <select id="opdpm-${billId}" aria-label="Payment mode" style="min-height:44px;min-width:76px;font-size:13px;border-radius:6px;border:1px solid var(--border);padding:0 6px">
      <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option>
    </select>
    <input id="opdref-${billId}" aria-label="UPI / card reference" placeholder="Ref (UPI/card)" maxlength="60"
      style="min-height:44px;width:130px;font-size:13px;border-radius:6px;border:1px solid var(--border);padding:0 8px">
    <button type="button" class="opd-collect-btn" data-onclick="collectOpdBill" data-onclick-a0="${billId}"
      style="min-height:44px;min-width:44px;padding:0 14px;font-size:13px;font-weight:600;border:none;border-radius:6px;cursor:pointer;background:var(--green-mid);color:#fff">💰 Collect</button>
  </span>`;
}

// Reads the row's own controls, calls the RPC. Returns the RPC result or { error }.
export async function collectOpdBill({ supabase, billId }) {
  const mode = document.getElementById('opdpm-' + billId)?.value || 'cash';
  const reference = document.getElementById('opdref-' + billId)?.value?.trim() || null;
  const { data, error } = await supabase.rpc('record_opd_bill_payment', {
    p_bill: billId, p_mode: mode, p_reference: mode === 'cash' ? null : reference,
  });
  return error ? { error } : data;
}

// Print an OPD visit bill / lab bill (printOpdBill.html). Pharmacy bills keep printInvoice.html.
export function openBill(billId) {
  window.open(`printOpdBill.html?billId=${encodeURIComponent(billId)}`, '_blank');
}

// A bill paid IN FULL at the moment it was created (registration, lab collect) prints as ONE document, "Bill cum
// Receipt". A later collection (pending bill settled by Collect), a part-payment or a bill with several payments
// keeps its separate receipt. `payments` = the bill's non-voided ledger rows; 10 minutes tolerates the counter flow.
export function isCombinedPayment(bill, payments) {
  const live = (payments || []).filter(p => !p.voided_at && p.kind !== 'refund');
  if (live.length !== 1 || !bill) return false;
  const p = live[0];
  return Math.abs(Number(p.amount) - Number(bill.final_amount)) < 0.005
    && Math.abs(new Date(p.received_at) - new Date(bill.created_at)) <= 10 * 60 * 1000;
}

// Reprint buttons for one bill: its bill, and its receipt when a payment was recorded against it.
// ids are uuids from our own queries; the receipt number is escaped by the caller-supplied esc().
const _BILL_LABEL = { opd: 'Visit bill', investigation: 'Lab bill' };
export function billReprintHtml(bill, payment, _pageEsc) {   // _pageEsc: kept for the callers, not used (§878)
  const esc = escapeHtml;
  const label = _BILL_LABEL[billCategory(bill.bill_type)] || 'Bill';
  const combined = !!payment && isCombinedPayment(bill, [payment]);
  const btn = 'min-height:44px;min-width:44px;padding:0 10px;font-size:12px;font-weight:600;border:1px solid var(--border);border-radius:6px;cursor:pointer;background:#fff;color:var(--green-deep)';
  const amt = Number(bill.final_amount || 0).toLocaleString('en-IN');
  return `<span style="display:inline-flex;gap:4px;align-items:center;flex-wrap:wrap">
    <button type="button" style="${btn}" data-onclick="printBillDoc" data-onclick-a0="${bill.id}" title="${combined ? 'Print the bill and its payment receipt together' : 'Print this bill again'}">🖨 ${combined ? 'Bill cum Receipt' : label} ₹${amt}</button>
    ${payment && !combined ? `<button type="button" style="${btn}" data-onclick="printReceiptDoc" data-onclick-a0="${payment.id}" title="Print receipt ${esc(payment.receipt_no)}">🧾 ${esc(payment.receipt_no)}</button>` : ''}
  </span>`;
}

export function openReceipt(paymentId) {
  window.open(`printReceipt.html?payment=${encodeURIComponent(paymentId)}`, '_blank');
}
