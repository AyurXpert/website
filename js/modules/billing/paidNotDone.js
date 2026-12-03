// paidNotDone.js -- Session 396 T1b-2 (plan docs/handoff/session396_t1b2_bay_flow_plan.md §3.8; owner O7, D9, D10).
// reception.html -> Billing -> 🩹 Procedures, and Finance: "Paid, not done" = prepaid bay sittings that will not be done (did not turn up,
// cancelled, the course stopped, or still not done 30 days after their date) and are not credited yet. Each row: "Ask for a credit note"
// on its bill line -- the SERVER decides which one (credit_note_route): a GST credit note (request_credit_note) while the bill is within the
// GST time limit, otherwise the non-GST financial credit note (request_financial_credit_note, FCN/…). Either waits for a second person's
// approval (Finance → Approvals); the refund follows the server's rules. Every refusal is the server's, word for word. DOM + textContent only.
import { safeErrorMessage } from '../../utils/errors.js'
import { el } from './invoiceLayout.js'

const rupee = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtD = d => d ? new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'
const CARD = 'margin:8px 12px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:#fff'
const NOTE = 'font-size:12px;color:var(--text-muted);margin-top:4px'
const BTN = 'min-height:44px;padding:0 14px;border-radius:6px;font-family:inherit;font-size:12.5px;cursor:pointer'
const MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['cheque', 'Cheque'], ['neft', 'NEFT']]
const STATE = { missed: 'did not turn up', cancelled: 'cancelled', skipped: 'skipped', scheduled: 'not done for 30 days', held: 'not done for 30 days' }
// page copy of the server's maker roles (request_credit_note / request_financial_credit_note) -- display only
export const CREDIT_ROLES = ['receptionist', 'cashier', 'accountant', 'finance_manager', 'super_admin']

/** the one request panel: reason, reason type (D9), refund mode + reference; the server picks GST or financial */
function askPanel(host, row, { supabase, done }) {
  host.replaceChildren()
  const reason = el('input', { type: 'text', maxlength: '500', 'aria-label': 'Reason for the credit note', placeholder: 'Reason (at least 5 characters)',
    style: 'min-height:44px;width:240px' })
  const kind = el('select', { 'aria-label': 'Reason type', style: 'min-height:44px' },
    el('option', { value: 'not_done' }, 'Not done'), el('option', { value: 'billing_error' }, 'Billing error'), el('option', { value: 'other' }, 'Other'))
  const mode = el('select', { 'aria-label': 'Refund mode', style: 'min-height:44px' }, ...MODES.map(([v, t]) => el('option', { value: v }, t)))
  const ref = el('input', { type: 'text', maxlength: '100', 'aria-label': 'Refund reference (UPI / card / cheque / NEFT)', placeholder: 'Reference (not for cash)',
    style: 'min-height:44px;width:170px' })
  const sync = () => { ref.hidden = mode.value === 'cash'; if (mode.value === 'cash') ref.value = '' }
  mode.addEventListener('change', sync); sync()
  const msg = el('div', { role: 'status', style: NOTE })
  const go = el('button', { type: 'button', class: 'btn btn-primary', style: BTN }, `Ask for a credit note of ${rupee(row.amount)}`)
  go.addEventListener('click', async () => {
    go.disabled = true
    const { data: route, error: e1 } = await supabase.rpc('credit_note_route', { p_bill: row.bill_id })
    if (e1) { msg.textContent = safeErrorMessage(e1, 'Could not check the bill.'); go.disabled = false; return }
    const lines = [{ line_id: row.line_id, amount: Number(row.amount) }]
    const args = { p_original: row.bill_id, p_reason: reason.value, p_refund_mode: mode.value, p_lines: lines, p_refund_reference: ref.value || null,
      p_reason_type: kind.value }
    const { data, error } = route === 'gst'
      ? await supabase.rpc('request_credit_note', args)
      : await supabase.rpc('request_financial_credit_note', args)
    if (error) { msg.textContent = safeErrorMessage(error, 'Could not ask for the credit note.'); go.disabled = false; return }
    msg.textContent = `${route === 'gst' ? 'GST credit note' : 'Financial credit note (not a GST credit note)'} of ${rupee(data.total)} asked — `
      + 'it waits for a second person\'s approval (Finance → Approvals).'
    if (done) setTimeout(done, 4000)
  })
  host.append(el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px' }, reason, kind, mode, ref, go), msg)
}

/** the "Paid, not done" card (counter roles); nothing is shown when the list is empty */
export async function mountPaidNotDone(container, { supabase, profile, reload }) {
  if (!container) return
  if (!(CREDIT_ROLES.includes(profile?.role) || CREDIT_ROLES.includes(profile?.secondary_role))) return
  const { data, error } = await supabase.rpc('paid_not_done_list')
  if (error) {
    container.appendChild(el('div', { role: 'alert', style: NOTE }, safeErrorMessage(error, 'Could not load the paid sittings that were not done.')))
    return
  }
  const rows = data || []
  if (!rows.length) return
  const card = el('div', { style: CARD })
  card.appendChild(el('div', { style: 'font-weight:700;font-size:13.5px' }, `💸 Paid, not done (${rows.length})`))
  card.appendChild(el('div', { style: NOTE }, 'Prepaid sittings that will not be done. Reschedule them in the bay, or ask for a credit note on the bill line.'))
  for (const r of rows) {
    const act = el('div', {})
    const b = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', style: BTN }, 'Ask for a credit note')
    b.addEventListener('click', () => askPanel(act, r, { supabase, done: reload }))
    act.appendChild(b)
    card.appendChild(el('div', { style: 'border-top:1px solid var(--border);padding:6px 0;font-size:12.5px' },
      el('div', {}, el('b', {}, r.patient || 'Patient'), ` · ${r.uhid || ''} · ${r.item}${r.sitting_no ? ' — sitting ' + r.sitting_no : ''} · ${rupee(r.amount)}`),
      el('div', { style: NOTE }, `${fmtD(r.date)} — ${STATE[r.status] || r.status}${r.reason ? ': ' + r.reason : ''} · bill ${r.document_number || 'of ' + fmtD(r.bill_date)}`),
      r.line_id ? act : el('div', { style: NOTE }, 'This bill line cannot be found — ask the accounts team.')))
  }
  container.appendChild(card)
}
