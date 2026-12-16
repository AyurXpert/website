// paidNotDone.js -- Session 396 T1b-2 (plan docs/handoff/session396_t1b2_bay_flow_plan.md §3.8; owner O7, D9, D10).
// reception.html -> Billing -> 🩹 Procedures, and Finance: "Paid, not done" = prepaid bay sittings that will not be done (did not turn up,
// cancelled, the course stopped, or still not done 30 days after their date) and are not credited yet. Each row: "Ask for a credit note"
// on its bill line -- the SERVER decides which one (credit_note_route): a GST credit note (request_credit_note) while the bill is within the
// GST time limit, otherwise the non-GST financial credit note (request_financial_credit_note, FCN/…). Either waits for a second person's
// approval (the Super Admin or the Finance Manager: Finance → 🧾 Tax settings, or Admin → HR → ⚖️ Approvals; Session 399b-P R1); the refund follows the server's rules. Every refusal is the server's, word for word. DOM + textContent only.
import { safeErrorMessage } from '../../utils/errors.js'
import { el } from './invoiceLayout.js'

const rupee = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtD = d => d ? new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—' // ist-ok: local calendar date, same day everywhere
const CARD = 'margin:8px 12px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:#fff'
const NOTE = 'font-size:12px;color:var(--text-muted);margin-top:4px'
const BTN = 'min-height:44px;padding:0 14px;border-radius:6px;font-family:inherit;font-size:12.5px;cursor:pointer'
const MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['cheque', 'Cheque'], ['neft', 'NEFT']]
const STATE = { missed: 'did not turn up', cancelled: 'cancelled', skipped: 'skipped', scheduled: 'not done for 30 days', held: 'not done for 30 days' }
// page copy of the server's maker roles (request_credit_note / request_financial_credit_note) -- display only
export const CREDIT_ROLES = ['receptionist', 'cashier', 'accountant', 'finance_manager', 'super_admin']

const ERR = 'font-size:12.5px;margin-top:6px;padding:6px 10px;border-radius:6px;background:#fdecea;border:1px solid var(--red, #c0392b);color:#8e1f14'
const OKMSG = 'font-size:12.5px;margin-top:6px;padding:6px 10px;border-radius:6px;background:var(--green-light, #e8f5ee);border:1px solid var(--green-deep);color:var(--green-deep)'
const WAIT = 'font-size:12.5px;margin-top:6px;padding:6px 10px;border-radius:6px;background:#fff6e5;border:1px solid var(--gold);color:#6b4a0f'

/** the one request panel for ONE bill: every not-done line of that bill in one request (Session 399b-P, R8-F3); reason, reason type
 *  (D9), refund mode + reference; the server picks GST or financial. A refusal is shown as an alert, word for word. */
function askPanel(host, bill, { supabase, done }) {
  host.replaceChildren()
  const lines = bill.rows.filter(r => r.line_id).map(r => ({ line_id: r.line_id, amount: Number(r.amount) }))
  const total = lines.reduce((t, l) => t + l.amount, 0)
  const reason = el('input', { type: 'text', maxlength: '500', 'aria-label': 'Reason for the credit note', placeholder: 'Reason (at least 5 characters)',
    style: 'min-height:44px;width:240px' })
  const kind = el('select', { 'aria-label': 'Reason type', style: 'min-height:44px' },
    el('option', { value: 'not_done' }, 'Not done'), el('option', { value: 'billing_error' }, 'Billing error'), el('option', { value: 'other' }, 'Other'))
  const mode = el('select', { 'aria-label': 'Refund mode', style: 'min-height:44px' }, ...MODES.map(([v, t]) => el('option', { value: v }, t)))
  const ref = el('input', { type: 'text', maxlength: '100', 'aria-label': 'Refund reference (UPI / card / cheque / NEFT)', placeholder: 'Reference (not for cash)',
    style: 'min-height:44px;width:170px' })
  const sync = () => { ref.hidden = mode.value === 'cash'; if (mode.value === 'cash') ref.value = '' }
  mode.addEventListener('change', sync); sync()
  const msg = el('div', { role: 'alert', hidden: '' })
  const say = (style, text) => { msg.setAttribute('style', style); msg.textContent = text; msg.hidden = !text }
  const n = lines.length
  const go = el('button', { type: 'button', class: 'btn btn-primary', style: BTN },
    `Ask for a credit note of ${rupee(total)}${n > 1 ? ` (${n} sittings)` : ''}`)
  go.addEventListener('click', async () => {
    go.disabled = true
    say('', '')
    const { data: route, error: e1 } = await supabase.rpc('credit_note_route', { p_bill: bill.bill_id })
    if (e1) { say(ERR, safeErrorMessage(e1, 'Could not check the bill.')); go.disabled = false; return }
    const args = { p_original: bill.bill_id, p_reason: reason.value, p_refund_mode: mode.value, p_lines: lines, p_refund_reference: ref.value || null,
      p_reason_type: kind.value }
    const { data, error } = route === 'gst'
      ? await supabase.rpc('request_credit_note', args)
      : await supabase.rpc('request_financial_credit_note', args)
    if (error) { say(ERR, safeErrorMessage(error, 'Could not ask for the credit note.')); go.disabled = false; return }
    say(OKMSG, `${route === 'gst' ? 'GST credit note' : 'Financial credit note (not a GST credit note)'} of ${rupee(data.total)} asked — `
      + 'it waits for a second person\'s approval (the Super Admin or the Finance Manager: Finance → 🧾 Tax settings, or Admin → HR → ⚖️ Approvals).')
    if (done) setTimeout(done, 4000)
  })
  host.append(el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px' }, reason, kind, mode, ref, go), msg)
}

/** the "Paid, not done" card (counter roles); nothing is shown when the list is empty. Session 399b-P (R8-F3): one group per bill; a bill
 *  whose credit note is already asked shows "Credit note asked — waiting for approval" and no button (the server allows one waiting
 *  request per bill); otherwise ONE "Ask for a credit note" covers all of that bill's not-done sittings. */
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
  // the credit notes already waiting for approval on these bills (readable by the organisation's staff; the server still decides)
  const billIds = [...new Set(rows.map(r => r.bill_id).filter(Boolean))]
  const waiting = new Map()
  let waitErr = null
  if (billIds.length) {
    const { data: pend, error: pErr } = await supabase.from('pending_approvals')
      .select('id, action_type, payload')
      .eq('tenant_id', profile.tenant_id).eq('status', 'pending')
      .in('action_type', ['credit_note', 'financial_credit_note'])
      .in('payload->>original_bill_id', billIds)
    if (pErr) waitErr = pErr
    for (const p of pend || []) { const b = p.payload?.original_bill_id; if (b && !waiting.has(b)) waiting.set(b, p) }
  }
  const bills = []
  for (const r of rows) {
    let b = bills.find(x => x.bill_id === r.bill_id)
    if (!b) { b = { bill_id: r.bill_id, document_number: r.document_number, bill_date: r.bill_date, rows: [] }; bills.push(b) }
    b.rows.push(r)
  }
  const card = el('div', { style: CARD })
  card.appendChild(el('div', { style: 'font-weight:700;font-size:13.5px' }, `💸 Paid, not done (${rows.length})`))
  card.appendChild(el('div', { style: NOTE }, 'Prepaid sittings that will not be done. Reschedule them in the bay, or ask for ONE credit note per bill for its sittings.'))
  if (waitErr) card.appendChild(el('div', { role: 'alert', style: ERR }, 'Could not check which bills already have a credit note waiting — if you ask again, the server will say so.'))
  for (const b of bills) {
    const group = el('div', { style: 'border-top:1px solid var(--border);padding:6px 0;font-size:12.5px' })
    group.appendChild(el('div', { style: 'font-weight:600' }, `Bill ${b.document_number || 'of ' + fmtD(b.bill_date)}`
      + ` · ${b.rows.length} sitting${b.rows.length === 1 ? '' : 's'} not done · ${rupee(b.rows.reduce((t, r) => t + Number(r.amount || 0), 0))}`))
    for (const r of b.rows) {
      group.appendChild(el('div', {}, el('b', {}, r.patient || 'Patient'), ` · ${r.uhid || ''} · ${r.item}${r.sitting_no ? ' — sitting ' + r.sitting_no : ''} · ${rupee(r.amount)}`))
      group.appendChild(el('div', { style: NOTE }, `${fmtD(r.date)} — ${STATE[r.status] || r.status}${r.reason ? ': ' + r.reason : ''}`
        + (r.line_id ? '' : ' · this bill line cannot be found — ask the accounts team')))
    }
    const pend = waiting.get(b.bill_id)
    if (pend) {
      const amt = Number(pend.payload?.total)
      group.appendChild(el('div', { role: 'status', style: WAIT }, `Credit note asked — waiting for approval${Number.isFinite(amt) && amt > 0 ? ` (${rupee(amt)})` : ''}. `
        + 'It is decided by the Super Admin or the Finance Manager in Finance → 🧾 Tax settings, or Admin → HR → ⚖️ Approvals; nothing more to do here.'))
    } else if (b.rows.some(r => r.line_id)) {
      const act = el('div', {})
      const btn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', style: BTN }, 'Ask for a credit note')
      btn.addEventListener('click', () => askPanel(act, b, { supabase, done: reload }))
      act.appendChild(btn)
      group.appendChild(act)
    }
    card.appendChild(group)
  }
  container.appendChild(card)
}
