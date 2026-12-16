// fcnList.js -- Finance → Credit notes → "Financial credit notes (not GST)" (Session 396 T1b-2; §172 item 7; owner D10, 30 Nov 2026).
// The non-GST notes (legacy bills, an unregistered organisation's bills, GST bills past their credit-note time limit) and the requests
// waiting for approval: search_financial_credit_notes. Print = printFinancialCreditNote.html (the server numbers the copies). A cash refund
// still due is paid out here from the payer's own shift (pay_financial_credit_note_refund, D4 of 6c) and its refund receipt is printed.
// Every refusal is the server's, word for word. DOM nodes + textContent only; print pages open straight from the click.
import { istDateOf } from '../../utils/dateUtils.js';
import { safeErrorMessage } from '../../utils/errors.js'
import { el } from './invoiceLayout.js'
import { canPayOut } from './creditNoteList.js'

const rupee = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
// A2a (item 45): a timestamp (issued_at / opened_at) is shown as its IST day, a calendar date as itself
const fmtD = d => d ? new Date(istDateOf(d) + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—' // ist-ok: local calendar date, same day everywhere
const MODE = { cash: 'Cash', upi: 'UPI', card: 'Card', cheque: 'Cheque', neft: 'NEFT' }
const BTN = 'min-height:44px;padding:0 12px;border-radius:6px;font-family:inherit;font-size:12.5px;cursor:pointer'
const btn = (label, onClick, primary = false) => {
  const b = el('button', { type: 'button', class: primary ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm', style: BTN }, label)
  b.addEventListener('click', onClick)
  return b
}

function payout(supabase, n, done) {
  const box = el('span', {})
  const status = el('span', { role: 'status', style: 'font-size:12px;margin-left:6px' })
  const start = btn(`Pay out ${rupee(n.total_amount)} cash`, () => {
    const ok = btn('Confirm: I am handing over the cash', async () => {
      ok.disabled = true
      const { data, error } = await supabase.rpc('pay_financial_credit_note_refund', { p_credit_note: n.id })
      if (error) { status.textContent = safeErrorMessage(error, 'Could not record the payout.'); ok.disabled = false; return }
      box.replaceChildren(el('span', { style: 'font-size:12px;color:var(--green-deep)' }, `Paid out ${rupee(data.amount)} — receipt ${data.receipt_no}. It counts in your shift. `),
        btn('🖨 Refund receipt', () => window.open(`printReceipt.html?payment=${encodeURIComponent(data.payment_id)}`, '_blank'), true),
        btn('Done', () => done()))
    }, true)
    const no = btn('Cancel', () => box.replaceChildren(start, status))
    box.replaceChildren(el('span', { style: 'font-size:12px' }, `Hand ${rupee(n.total_amount)} in cash to ${n.patient || 'the patient'}. `), ok, no, status)
  }, true)
  box.append(start, status)
  return box
}

/** mountFcnList(root, { supabase, role }) -- returns { refresh } */
export function mountFcnList(root, { supabase, role } = {}) {
  if (!root) return { refresh: () => {} }
  const q = el('input', { type: 'text', maxlength: '80', 'aria-label': 'Search financial credit notes', placeholder: 'FCN number, bill number, patient name or UHID',
    style: 'min-height:44px;flex:1;min-width:220px;padding:0 8px' })
  const show = el('select', { 'aria-label': 'Show', style: 'min-height:44px' },
    el('option', { value: '' }, 'Issued (last 30 days)'), el('option', { value: 'refund_due' }, 'Cash refunds due (all dates)'), el('option', { value: 'waiting' }, 'Waiting for approval'))
  const status = el('div', { role: 'status', style: 'font-size:12.5px;margin:6px 0' })
  const table = el('div', { style: 'overflow-x:auto' })
  root.replaceChildren(el('div', { style: 'margin-top:16px;padding:12px;border:1px solid var(--border);border-radius:8px;background:#fff' },
    el('h3', { style: 'margin:0 0 4px;font-size:15px' }, 'Financial credit notes (not GST)'),
    el('p', { style: 'margin:0 0 8px;font-size:12.5px;color:var(--text-mid)' },
      'Refunds on bills a GST credit note cannot reach: bills from before GST billing, an unregistered organisation\'s bills, and GST bills past their credit-note time limit. "Not a GST credit note – no tax adjustment"; never in a GST return.'),
    el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, q, show, btn('🔎 Search', run, true)),
    status, table))
  let seq = 0
  async function run() {
    const mine = ++seq
    status.textContent = 'Searching…'
    const { data, error } = await supabase.rpc('search_financial_credit_notes', { p_query: q.value.trim() || null, p_from: null, p_to: null,
      p_status: show.value || null })
    if (mine !== seq) return
    if (error) { status.textContent = safeErrorMessage(error, 'Could not load the financial credit notes.'); table.replaceChildren(); return }
    const rows = data?.notes || []
    status.textContent = rows.length ? `${rows.length} shown.` : 'Nothing found.'
    if (!rows.length) { table.replaceChildren(); return }
    const t = el('table', { style: 'width:100%;border-collapse:collapse;font-size:12.5px' })
    t.append(el('tr', {}, ...['Credit note', 'Date', 'Patient', 'Against', 'Amount', 'Refund', ''].map(h =>
      el('th', { style: 'text-align:left;padding:4px;border-bottom:1px solid var(--border)' }, h))))
    for (const n of rows) {
      const waiting = n.status === 'waiting'
      const act = el('span', {})
      if (!waiting) {
        act.append(btn('🖨 Print', () => window.open(`printFinancialCreditNote.html?fcn=${encodeURIComponent(n.id)}`, '_blank')))
        if (n.refund_status === 'due' && canPayOut(role, n)) act.append(payout(supabase, n, run))
      }
      t.append(el('tr', {},
        el('td', { style: 'padding:4px' }, waiting ? 'Waiting for approval' : el('strong', {}, n.document_number)),
        el('td', { style: 'padding:4px' }, fmtD(waiting ? n.issued_at : n.document_date)),
        el('td', { style: 'padding:4px' }, `${n.patient || '—'}${n.uhid ? ' (' + n.uhid + ')' : ''}`),
        el('td', { style: 'padding:4px' }, `${n.original_document_number || '—'} (${fmtD(n.original_document_date)})`),
        el('td', { style: 'padding:4px' }, rupee(n.total_amount)),
        el('td', { style: 'padding:4px' }, `${MODE[n.refund_mode] || n.refund_mode || '—'}${waiting ? '' : n.refund_status === 'due' ? ' · due' : n.refund_status === 'paid' ? ' · paid' : ''}`),
        el('td', { style: 'padding:4px' }, act)))
    }
    table.replaceChildren(t)
  }
  q.addEventListener('keydown', e => { if (e.key === 'Enter') run() })
  show.addEventListener('change', run)
  run()
  return { refresh: run }
}
