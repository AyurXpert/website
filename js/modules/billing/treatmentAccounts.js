// treatmentAccounts.js -- Session 392 T1b (plan docs/handoff/session392t1b_plan.md, owner D1-D20).
// reception.html -> Billing -> 🩹 Procedures: ONE list "🩹 Procedures to pay" (D19 item 5) = every open OPD / day-care treatment account:
//   * the course's rows at the prices FIXED on the order (the server's numbers only; nothing here is a price the browser computes);
//   * "Collect deposit" (D2 / D3 -- receptionist, cashier, nurse covering reception, Dept Admin, Super Admin: collect_treatment_deposit);
//   * pay first, per sitting (D11 / D19-a: bill_treatment_sitting -- a numbered bill + a receipt, on or after the sitting's date);
//   * "Urgent — owed" with a reason (D5: mark_treatment_urgent -- reception / cashier);
//   * Settle / Interim settlement and the refund (D6, D10 c -- cashier, accountant, finance manager, Super Admin; shown to those roles only,
//     the server decides; everyone else sees "Ready to settle -- send the patient to the cashier").
// Every refusal is the server's, word for word (safeErrorMessage). DOM nodes + textContent only; no confirm() / prompt() in a money flow;
// print pages are opened straight from the click (a window.open after an await is blocked as a pop-up).
import { istDateOf } from '../../utils/dateUtils.js';
import { safeErrorMessage } from '../../utils/errors.js'
import { el } from './invoiceLayout.js'
import { mountPaidNotDone } from './paidNotDone.js'   // Session 396 T1b-2: prepaid sittings not done -> credit note

const rupee = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
// A2a (item 45): a timestamp (issued_at / opened_at) is shown as its IST day, a calendar date as itself
const fmtD = d => d ? new Date(istDateOf(d) + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—' // ist-ok: local calendar date, same day everywhere
const todayIst = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)
const CARD = 'margin:8px 12px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:#fff'
const NOTE = 'font-size:12px;color:var(--text-muted);margin-top:4px'
const BTN = 'min-height:44px;padding:0 14px;border-radius:6px;font-family:inherit;font-size:12.5px;cursor:pointer'
const MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['cheque', 'Cheque'], ['neft', 'NEFT']]
const STATUS = { planned: 'Planned', unpriced: 'No price yet', charged: 'Done — owed', billed: 'Billed', waived: 'Waived', missed: 'Not done', cancelled: 'Cancelled',
  credited: 'Refunded (credit note)' }   // Session 396 T1b-2: a credited line
// page copy of the server's role lists (D12) -- display only; the server re-checks every action
export const COLLECT_ROLES = ['receptionist', 'cashier', 'nurse', 'dept_admin', 'super_admin']
export const SETTLE_ROLES = ['cashier', 'accountant', 'finance_manager', 'super_admin']
export const hasRole = (profile, roles) => roles.includes(profile?.role) || roles.includes(profile?.secondary_role)

/** the money of one account, in words the counter reads (all the server's numbers) */
export function accountLine(st) {
  const parts = [`Deposits ${rupee(st.deposits)}`]
  if (Number(st.refunds)) parts.push(`refunded ${rupee(st.refunds)}`)
  if (Number(st.applied)) parts.push(`used on bills ${rupee(st.applied)}`)
  parts.push(`done, not yet billed ${rupee(st.charged)}`)
  const bal = Number(st.balance || 0)
  parts.push(bal < 0 ? `OWED ${rupee(-bal)}` : `balance ${rupee(bal)}`)
  return parts.join(' · ')
}

/** the rows that can be billed pay-first today (D11 / D19-a): pay first, planned or done-unbilled, due on or before today */
export function payFirstDue(st, today = todayIst()) {
  // Session 396 T1b-2 (D4): a bay-flow row only once the bay has sent it (the server's `sendable`; an emergency visit needs no send)
  return (st.rows || []).filter(r => r.pay_first === true && r.sendable !== false && ['planned', 'charged'].includes(r.status) && !r.bill_id && String(r.date || '') <= today)
}

/** how many need the counter: pay-first rows due + accounts whose course still asks for a deposit */
export function deskCount(accounts) {
  let n = 0
  for (const a of accounts || []) n += payFirstDue(a).length + (a._pk === true && Number(a.suggested || 0) > 0 ? 1 : 0)   // option (a): a deposit only for PK
  return n
}

function modePicker(prefix) {
  const mode = el('select', { 'aria-label': prefix + ' — payment mode', style: 'min-height:44px' },
    ...MODES.map(([v, t]) => el('option', { value: v }, t)))
  const ref = el('input', { type: 'text', maxlength: '100', 'aria-label': prefix + ' — reference (UPI / card / cheque / NEFT)',
    placeholder: 'Reference (not for cash)', style: 'min-height:44px;width:180px' })
  const sync = () => { ref.hidden = mode.value === 'cash'; if (mode.value === 'cash') ref.value = '' }
  mode.addEventListener('change', sync); sync()
  return { mode, ref }
}

function printButton(label, href) {
  const b = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', style: BTN }, label)
  b.addEventListener('click', () => window.open(href, '_blank'))
  return b
}

/** an in-page "Are you sure?" strip (no native confirm() in a money flow) */
function confirmStrip(host, question, yesText, onYes) {
  host.querySelector('.t1b-confirm')?.remove()
  const strip = el('div', { class: 't1b-confirm', style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px;font-size:12.5px' })
  const yes = el('button', { type: 'button', class: 'btn btn-primary', style: BTN }, yesText)
  const no = el('button', { type: 'button', class: 'btn btn-secondary', style: BTN }, 'Cancel')
  yes.addEventListener('click', async () => { yes.disabled = true; no.disabled = true; await onYes(); strip.remove() })
  no.addEventListener('click', () => strip.remove())
  strip.append(el('span', {}, question), yes, no)
  host.appendChild(strip)
}

function rowsTable(st, { canUrgent, onUrgent, pick }) {
  const tbl = el('table', { style: 'width:100%;border-collapse:collapse;font-size:12.5px;margin-top:6px' })
  tbl.appendChild(el('tr', {}, ...['', 'Item', 'Date', 'Price (fixed)', 'Status', ''].map(h =>
    el('th', { style: 'text-align:left;padding:4px;border-bottom:1px solid var(--border);color:var(--text-mid);font-weight:600' }, h))))
  const due = new Set(payFirstDue(st).map(r => r.id))
  for (const r of st.rows || []) {
    const name = r.sitting_no && r.sittings_planned > 1 ? `${r.item} — sitting ${r.sitting_no} of ${r.sittings_planned}` : r.item
    const tags = []
    if (r.pay_first) tags.push('pay first')
    if (r.pay_first && !r.bill_id && ['planned', 'charged'].includes(r.status) && String(r.date || '') < todayIst()) tags.push('overdue since ' + fmtD(r.date))   // F12
    if (r.bill_id && r.status === 'billed' && !r.done && String(r.date || '') < todayIst()) tags.push('paid — not done yet, overdue since ' + fmtD(r.date))   // F17
    if (r.pay_first && r.sendable === false && !r.bill_id && ['planned', 'charged', 'unpriced'].includes(r.status)) tags.push('waiting for the bay to send it')   // Session 396 T1b-2 (D4)
    if (r.urgent) tags.push('🚨 Urgent — owed')
    if (r.nature === 'wellness') tags.push('wellness')
    const cb = due.has(r.id) ? el('input', { type: 'checkbox', checked: true, 'aria-label': 'Bill ' + name, style: 'width:20px;height:20px' }) : ''
    if (cb) pick.set(r.id, cb)
    const act = el('td', { style: 'padding:4px' })
    if (canUrgent && !r.urgent && ['planned', 'unpriced'].includes(r.status) && !r.bill_id) {
      const b = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', style: BTN }, '🚨 Urgent — owed')
      b.addEventListener('click', () => onUrgent(r, act))
      act.appendChild(b)
    }
    tbl.appendChild(el('tr', {},
      el('td', { style: 'padding:4px' }, cb),
      el('td', { style: 'padding:4px' }, name, tags.length ? el('div', { style: NOTE }, tags.join(' · ')) : ''),
      el('td', { style: 'padding:4px' }, fmtD(r.date)),
      el('td', { style: 'padding:4px' }, r.price == null ? '—' : rupee(r.price)),
      el('td', { style: 'padding:4px' }, STATUS[r.status] || r.status),
      act))
  }
  return tbl
}

/**
 * Owner option (a), 29 Nov 2026 (page-only; the server rules are unchanged): the 💰 deposit is offered only on an OPD Panchakarma course
 * (its current model: the activation deposit, top-ups, settlement, refunds); hidden for Kshara, day-care and department procedure courses
 * (T1b-2: pay the course or per sitting). 🚨 Urgent — owed only on an emergency / casualty visit (visit_category 'emergency' or a visit in an
 * Emergency OPD, opds.is_emergency). Read from the account's visit and orders (the organisation's own rows, readable by its staff).
 * Sets a._pk / a._emergency (null = could not be read: nothing extra is offered), and a._pkAwaiting (F19: a Panchakarma plan of
 * this consultation is not activated yet -- its first deposit is taken at 🌸 PK Care Plans' activation, not here).
 */
export async function accountFlags(supabase, accounts) {
  const ids = [...new Set((accounts || []).map(a => a.visit_id).filter(Boolean))]
  if (!ids.length) return
  try {
    const [{ data: orders, error: e1 }, { data: visits, error: e2 }] = await Promise.all([
      supabase.from('treatment_orders').select('visit_id, kind, pk_care_plan_id').in('visit_id', ids),
      supabase.from('visits').select('id, visit_category, opds(is_emergency)').in('id', ids)])
    if (e1 || e2) throw e1 || e2
    const pk = new Set((orders || []).filter(o => o.kind === 'panchakarma').map(o => o.visit_id))
    const em = new Set((visits || []).filter(v => v.visit_category === 'emergency' || v.opds?.is_emergency === true).map(v => v.id))
    const planIds = [...new Set((orders || []).map(o => o.pk_care_plan_id).filter(Boolean))]
    const awaiting = new Set()
    if (planIds.length) {
      const { data: plans, error: e3 } = await supabase.from('pk_care_plans').select('id, status').in('id', planIds)
      if (e3) throw e3
      const notActive = new Set((plans || []).filter(p => ['draft', 'finalized'].includes(p.status)).map(p => p.id))
      for (const o of orders || []) if (notActive.has(o.pk_care_plan_id)) awaiting.add(o.visit_id)
    }
    for (const a of accounts) { a._pk = pk.has(a.visit_id); a._emergency = em.has(a.visit_id); a._pkAwaiting = awaiting.has(a.visit_id) }
  } catch (_) {
    for (const a of accounts) { a._pk = null; a._emergency = null; a._pkAwaiting = null }
  }
}

/**
 * The desk: open accounts (treatment_accounts_list), then -- for the settle roles -- the refunds due (treatment_refunds_due).
 * opts: { supabase, tenantId, profile, onCount(n), openBill(billId), openReceipt(paymentId) }
 */
export async function loadTreatmentDesk(container, opts) {
  if (!container) return
  const { supabase, profile, onCount } = opts
  const reload = () => loadTreatmentDesk(container, opts)
  const { data, error } = await supabase.rpc('treatment_accounts_list', { p_patient: null })
  container.replaceChildren()
  if (error) {
    container.appendChild(el('div', { class: 'q-empty', role: 'alert' }, safeErrorMessage(error, 'Could not load the treatment accounts. Please reload.')))
    if (onCount) onCount(0)
    return
  }
  const accounts = data || []
  await accountFlags(supabase, accounts)
  await accountPhones(supabase, accounts)
  await accountReceipts(supabase, accounts)
  if (onCount) onCount(deskCount(accounts))
  const canCollect = hasRole(profile, COLLECT_ROLES), canSettle = hasRole(profile, SETTLE_ROLES)
  const canUrgent = hasRole(profile, ['receptionist', 'cashier', 'super_admin'])
  if (!accounts.length) {
    container.appendChild(el('div', { class: 'q-empty' }, el('div', { class: 'q-empty-icon' }, '🩹'),
      el('div', { class: 'q-empty-text' }, 'No OPD treatment is waiting to be paid or settled.')))
  }
  // F20 (owner, 29 Nov 2026): one search box over the loaded list (name, UHID, phone) -- the list itself is the server's
  const cards = accounts.map(st => {
    const c = accountCard(st, { ...opts, canCollect, canSettle, canUrgent, reload })
    c.dataset.search = [st.patient_name, st.uhid, st._phone].filter(Boolean).join(' ').toLowerCase()
    c.dataset.phone = String(st._phone || '').replace(/\D/g, '')
    return c
  })
  if (accounts.length) {
    const box = el('input', { type: 'search', 'aria-label': 'Search the treatment accounts by patient name, UHID or phone',
      placeholder: 'Search: patient name, UHID or phone', style: 'min-height:44px;width:100%;max-width:420px;margin:4px 0 8px;padding:0 10px' })
    const none = el('div', { class: 'q-empty', role: 'status', style: 'display:none' })
    const apply = () => {
      const q = box.value.trim().toLowerCase(), digits = q.replace(/[\s-]/g, '')
      let shown = 0
      for (const c of cards) {
        const hit = !q || c.dataset.search.includes(q) || (/^\d{3,}$/.test(digits) && c.dataset.phone.includes(digits))
        c.style.display = hit ? '' : 'none'
        if (hit) shown++
      }
      none.textContent = shown ? '' : `No treatment account matches "${box.value.trim()}".`
      none.style.display = shown ? 'none' : ''
    }
    box.value = deskQuery
    box.addEventListener('input', () => { deskQuery = box.value; apply() })
    container.append(box, none)
    apply()
  }
  for (const c of cards) container.appendChild(c)
  await mountPaidNotDone(container, { supabase, profile, reload })   // Session 396 T1b-2
  if (canSettle) await refundsSection(container, { ...opts, reload })
}

let deskQuery = ''

/** F11 (owner re-rehearsal, 29 Nov 2026): each account's receipts (deposits, refunds, payments) for a reprint from the card.
 *  a._receipts = [] / null (null = could not be read: the card says so) */
async function accountReceipts(supabase, accounts) {
  const ids = [...new Set((accounts || []).map(a => a.account_id).filter(Boolean))]
  if (!ids.length) return
  const { data, error } = await supabase.from('patient_payments')
    .select('id, treatment_account_id, receipt_no, kind, amount, notes, received_at, voided_at')
    .in('treatment_account_id', ids).not('receipt_no', 'is', null).order('received_at')
  for (const a of accounts) a._receipts = error ? null : (data || []).filter(p => p.treatment_account_id === a.account_id)
}

/** the patients' phone numbers for the search box (a refused read only leaves the phone out of the search) */
async function accountPhones(supabase, accounts) {
  const uhids = [...new Set((accounts || []).map(a => a.uhid).filter(Boolean))]
  if (!uhids.length) return
  const { data, error } = await supabase.from('patients').select('uhid, phone').in('uhid', uhids)
  if (error) return
  const m = new Map((data || []).map(p => [p.uhid, p.phone]))
  for (const a of accounts) a._phone = m.get(a.uhid) || ''
}

function accountCard(st, o) {
  const { supabase, canCollect, canSettle, reload } = o
  const canUrgent = o.canUrgent && st._emergency === true   // option (a): Urgent only on an emergency / casualty visit
  const card = el('div', { style: CARD, 'data-account': st.account_id })
  card.appendChild(el('div', { style: 'font-weight:700;font-size:13.5px' }, st.patient_name || 'Patient',
    el('span', { style: 'font-weight:400;color:var(--text-muted);margin-left:8px;font-size:12px' }, `${st.uhid || ''} · ${st.basis === 'day_care' ? 'Day care' : 'OPD'} course`)))
  card.appendChild(el('div', { style: 'font-size:12.5px;margin-top:4px' }, accountLine(st)))
  if (st._receipts === null) {
    card.appendChild(el('div', { role: 'note', style: NOTE }, 'Could not load the receipts of this account — reload the page to reprint one.'))
  } else if ((st._receipts || []).length) {
    const KIND = { deposit: 'deposit', refund: 'refund', payment: 'payment' }
    // F29: the unused deposit moved to an admission is no refund to the patient (the server's note names the admission)
    const receiptKind = p => {
      const m = p.kind === 'refund' && /^(?:Moved|Transfer) to the admission\s*(.*)$/.exec(p.notes || '')   // + Session 396 T1b-2 (F29) wording
      return m ? `transferred to admission${m[1] ? ' ' + m[1] : ''}` : (KIND[p.kind] || p.kind)
    }
    card.appendChild(el('div', { style: 'font-size:12px;margin-top:4px;display:flex;flex-wrap:wrap;gap:6px;align-items:center' },
      el('span', { style: 'color:var(--text-mid)' }, '🧾 Receipts:'),
      ...st._receipts.map(p => printButton(`🖨 ${p.receipt_no} · ${receiptKind(p)} ${rupee(p.amount)}${p.voided_at ? ' (void)' : ''}`,
        `printReceipt.html?payment=${encodeURIComponent(p.id)}`))))
  }
  if ((st.unpriced || []).length) {
    card.appendChild(el('div', { role: 'note', style: 'font-size:12px;color:var(--red, #b03a2e);margin-top:4px' },
      `No price set for: ${st.unpriced.join(', ')} — not covered by a deposit and cannot start until the accountant / finance manager / MS / Super Admin prices or cancels it (Finance → No price set).`))
  }
  const msg = el('div', { role: 'status', style: NOTE })
  const pick = new Map()
  const onUrgent = (r, host) => {
    host.replaceChildren()
    const reason = el('input', { type: 'text', maxlength: '300', 'aria-label': 'Reason it starts unpaid', placeholder: 'Reason (5-300 characters)', style: 'min-height:44px;width:220px' })
    const go = el('button', { type: 'button', class: 'btn btn-primary btn-sm', style: BTN }, 'Let it start — owed')
    go.addEventListener('click', async () => {
      go.disabled = true
      const { error } = await supabase.rpc('mark_treatment_urgent', { p_kind: 'charge', p_id: r.id, p_reason: reason.value })
      if (error) { msg.textContent = safeErrorMessage(error, 'Could not mark it urgent.'); go.disabled = false; return }
      reload()
    })
    host.append(reason, go)
  }
  card.appendChild(rowsTable(st, { canUrgent, onUrgent, pick }))
  const tools = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px' })
  // pay first (D11 / D19-a)
  if (canCollect && pick.size) {
    const { mode, ref } = modePicker('Pay first')
    const b = el('button', { type: 'button', class: 'btn btn-primary', style: BTN }, 'Bill & collect the ticked sittings')
    b.addEventListener('click', () => {
      const ids = [...pick].filter(([, c]) => c.checked).map(([id]) => id)
      if (!ids.length) { msg.textContent = 'Tick at least one sitting.'; return }
      confirmStrip(card, 'Bill the ticked sittings now? The server prices them at the order\'s fixed prices.', 'Yes, bill and collect', async () => {
        const { data, error } = await supabase.rpc('bill_treatment_sitting', { p_charges: ids, p_payment_mode: mode.value, p_reference: ref.value || null })
        if (error) { msg.textContent = safeErrorMessage(error, 'Could not bill the sittings.'); return }
        msg.replaceChildren(`Collected ${rupee(data.amount)}${data.receipt_no ? ' — receipt ' + data.receipt_no : ''}. `,
          data.bill_id ? printButton('🖨 Bill', `printOpdBill.html?billId=${encodeURIComponent(data.bill_id)}`) : '',
          data.payment_id ? printButton('🖨 Receipt', `printReceipt.html?payment=${encodeURIComponent(data.payment_id)}`) : '')
        setTimeout(reload, 4000)
      })
    })
    tools.append(mode, ref, b)
  }
  // Session 396 T1b-2 (D5): "pay the entire course" -- every remaining sitting of a course the bay has sent (future dates too, one bill)
  if (canCollect) {
    const byOrder = new Map()
    for (const r of st.rows || []) {
      if (!r.order_id || r.bill_id || !['planned', 'charged'].includes(r.status) || !r.pay_first) continue
      const g = byOrder.get(r.order_id) || { item: r.item, n: 0, sent: false }
      g.n++; if (r.sendable === true) g.sent = true
      byOrder.set(r.order_id, g)
    }
    for (const [orderId, g] of byOrder) {
      if (!g.sent || g.n < 2) continue
      const { mode, ref } = modePicker('Entire course')
      const b = el('button', { type: 'button', class: 'btn btn-secondary', style: BTN }, `Pay the entire course — ${g.item} (${g.n} sittings)`)
      b.addEventListener('click', () => {
        confirmStrip(card, `Bill all ${g.n} remaining sittings of ${g.item} now, on one bill, at the order's fixed prices?`, 'Yes, bill the course', async () => {
          const { data, error } = await supabase.rpc('bill_treatment_course', { p_order: orderId, p_payment_mode: mode.value, p_reference: ref.value || null })
          if (error) { msg.textContent = safeErrorMessage(error, 'Could not bill the course.'); return }
          msg.replaceChildren(`Collected ${rupee(data.amount)} for ${data.sittings} sittings${data.receipt_no ? ' — receipt ' + data.receipt_no : ''}. `,
            data.bill_id ? printButton('🖨 Bill', `printOpdBill.html?billId=${encodeURIComponent(data.bill_id)}`) : '',
            data.payment_id ? printButton('🖨 Receipt', `printReceipt.html?payment=${encodeURIComponent(data.payment_id)}`) : '')
          setTimeout(reload, 4000)
        })
      })
      tools.append(el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;width:100%' }, mode, ref, b))
    }
  }
  // the course deposit (D2 / D3)
  if (st._pk === null) {
    card.appendChild(el('div', { role: 'note', style: NOTE }, 'Could not read the course type — reload the page before collecting a deposit.'))
  }
  // F19 (owner, 29 Nov 2026): ONE place for the first deposit -- while the plan waits for activation, 🌸 PK Care Plans takes it
  if (st._pk === true && st._pkAwaiting === true) {
    card.appendChild(el('div', { role: 'note', style: NOTE }, 'Activate the plan in 🌸 PK Care Plans — the first deposit is taken there.'))
  }
  // Session 396 T1b-2 (§712 item 17): only while something is still planned, or money is owed (balance below 0) -- never when the deposit covers what was done
  if (canCollect && st._pk === true && st._pkAwaiting === false && (Number(st.planned || 0) > 0 || Number(st.balance || 0) < 0)) {   // option (a): a Panchakarma course only
    const amt = el('input', { type: 'number', min: '0', step: '0.01', value: String(Number(st.suggested || 0) || ''), 'aria-label': 'Deposit amount', style: 'min-height:44px;width:120px' })
    const { mode, ref } = modePicker('Deposit')
    const b = el('button', { type: 'button', class: 'btn btn-secondary', style: BTN }, '💰 Collect deposit')
    b.addEventListener('click', () => {
      const v = Number(amt.value)
      confirmStrip(card, `Collect a refundable deposit of ${rupee(v)}?`, 'Yes, collect', async () => {
        const { data, error } = await supabase.rpc('collect_treatment_deposit', { p_account: st.account_id, p_amount: v, p_mode: mode.value, p_reference: ref.value || null })
        if (error) { msg.textContent = safeErrorMessage(error, 'Could not collect the deposit.'); return }
        msg.replaceChildren(`Deposit received — receipt ${data.receipt?.receipt_no || ''}. `,
          printButton('🖨 Receipt', `printReceipt.html?payment=${encodeURIComponent(data.receipt?.id || '')}`))
        setTimeout(reload, 4000)
      })
    })
    tools.append(el('span', { style: NOTE }, `Suggested (the whole course): ${rupee(st.suggested)} · first day: ${rupee(st.first_day_amount)}`), amt, mode, ref, b)
  }
  // settlement (D6) -- the settle roles only (the server decides)
  const nothingLeft = !(st.rows || []).some(r => ['planned', 'unpriced'].includes(r.status) && !r.pay_first)
  if (canSettle) {
    const { mode, ref } = modePicker('Settlement balance')
    const bFinal = el('button', { type: 'button', class: 'btn btn-primary', style: BTN }, '🧾 Settle (course ended)')
    const bInterim = el('button', { type: 'button', class: 'btn btn-secondary', style: BTN }, 'Interim settlement')
    const run = final => confirmStrip(card, final ? 'Settle the course now? What was done is billed at the fixed prices, the rest is released, any unused deposit becomes a refund.'
                                               : 'Bill what was done so far (the account stays open)?', 'Yes, settle', async () => {
      const { data, error } = await supabase.rpc('settle_treatment_account', { p_account: st.account_id, p_final: final, p_payment_mode: mode.value, p_reference: ref.value || null })
      if (error) { msg.textContent = safeErrorMessage(error, 'Could not settle the account.'); return }
      const nodes = [`Settled: ${(data.bills || []).length} bill(s).`]
      for (const b of data.bills || []) {
        nodes.push(' ', printButton(`🖨 ${b.document_number || 'Bill'} (${rupee(b.amount)})`, `printOpdBill.html?billId=${encodeURIComponent(b.bill_id)}`))
      }
      if (Number(data.refund_due) > 0) nodes.push(` Refund due: ${rupee(data.refund_due)}${data.refund_needs_approval ? ' — above the limit: ask for approval below.' : ' — pay it out below.'}`)
      msg.replaceChildren(...nodes)
      setTimeout(reload, 5000)
    })
    bFinal.addEventListener('click', () => run(true))
    bInterim.addEventListener('click', () => run(false))
    tools.append(mode, ref, bFinal, bInterim)
  } else if (nothingLeft && Number(st.charged || 0) > 0) {
    tools.append(el('span', { style: 'font-size:12.5px;font-weight:600;color:var(--green-deep)' }, 'Ready to settle — send the patient to the cashier.'))
  }
  card.append(tools, msg)
  return card
}

async function refundsSection(container, o) {
  const { supabase, reload } = o
  const { data, error } = await supabase.rpc('treatment_refunds_due')
  if (error || !(data || []).length) return
  container.appendChild(el('h3', { style: "font-family:'Cormorant Garamond',serif;font-size:18px;color:var(--green-deep);margin:14px 12px 4px" },
    `Treatment refunds due (${data.length})`))
  for (const r of data) {
    const card = el('div', { style: CARD })
    const msg = el('div', { role: 'status', style: NOTE })
    const stateTxt = { due: 'Due', pending_approval: 'Waiting for a second person\'s approval', approved: 'Approved — pay it out',
                       rejected: 'Rejected — ask again with a reason' }[r.state] || r.state
    card.appendChild(el('div', { style: 'font-weight:700;font-size:13px' }, r.patient || 'Patient',
      el('span', { style: 'font-weight:400;color:var(--text-muted);margin-left:8px;font-size:12px' }, `${r.uhid || ''} · ${rupee(r.amount)} · ${stateTxt}`)))
    const tools = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px' })
    if (r.state === 'approved' || (r.state === 'due' && !r.needs_approval)) {
      const { mode, ref } = modePicker('Refund')
      const b = el('button', { type: 'button', class: 'btn btn-primary', style: BTN }, 'Pay out the refund')
      b.addEventListener('click', () => confirmStrip(card, `Pay ${rupee(r.amount)} back to the patient now (from your shift)?`, 'Yes, pay out', async () => {
        const { data: d, error: e } = await supabase.rpc('pay_treatment_refund', { p_account: r.account_id, p_mode: mode.value, p_reference: ref.value || null })
        if (e) { msg.textContent = safeErrorMessage(e, 'Could not pay out the refund.'); return }
        msg.replaceChildren(`Refund paid — voucher ${d.refund?.receipt_no || ''}. `, printButton('🖨 Refund voucher', `printReceipt.html?payment=${encodeURIComponent(d.refund?.id || '')}`))
        setTimeout(reload, 4000)
      }))
      tools.append(mode, ref, b)
    } else if (r.state === 'due' || r.state === 'rejected') {
      const reason = el('input', { type: 'text', maxlength: '300', 'aria-label': 'Reason for the refund', placeholder: 'Reason (5-300 characters)', style: 'min-height:44px;width:240px' })
      const b = el('button', { type: 'button', class: 'btn btn-secondary', style: BTN }, 'Ask for approval')
      b.addEventListener('click', async () => {
        b.disabled = true
        const { error: e } = await supabase.rpc('request_treatment_refund', { p_account: r.account_id, p_reason: reason.value })
        if (e) { msg.textContent = safeErrorMessage(e, 'Could not send the request.'); b.disabled = false; return }
        reload()
      })
      tools.append(reason, b)
    }
    card.append(tools, msg)
    container.appendChild(card)
  }
}

/** reception's 🩹 Procedures count -- on open and every 30 s (red when > 0); quiet on an error */
export function watchTreatmentCount(node, { supabase, everyMs = 30000 }) {
  if (!node) return
  const tick = async () => {
    const { data, error } = await supabase.rpc('treatment_accounts_list', { p_patient: null })
    if (error) return
    const list = data || []
    await accountFlags(supabase, list)
    const n = deskCount(list)
    node.textContent = n ? '(' + n + ')' : ''
    node.classList.toggle('rx-cnt-red-text', n > 0)
  }
  tick()
  setInterval(tick, everyMs)
}

/** finance.html: the refunds waiting for approval (the deciders) + the deposits held -- read-only lists with one decision each */
export async function loadTreatmentFinance(container, { supabase, profile }) {
  if (!container) return
  const reload = () => loadTreatmentFinance(container, { supabase, profile })
  container.replaceChildren()
  const [{ data: held, error: e1 }, { data: due, error: e2 }] = await Promise.all([
    supabase.rpc('treatment_deposits_held'), supabase.rpc('treatment_refunds_due')])
  if (e1 && e2) { container.hidden = true; return }
  container.hidden = false
  const h = (t) => el('h2', { style: "font-family:'Cormorant Garamond',serif;font-size:20px;color:var(--green-deep);margin:12px 0 4px" }, t)
  container.appendChild(h(`OPD treatment deposits held (${(held || []).length})`))
  container.appendChild(el('div', { style: NOTE }, 'Deposits are money held for the patient, not revenue: revenue is the settlement bill on its date.'))
  const t1 = el('table', { style: 'width:100%;border-collapse:collapse;font-size:12.5px;margin-top:6px' })
  t1.appendChild(el('tr', {}, ...['Patient', 'UHID', 'Opened', 'Held', 'Done, not billed', 'Days idle', ''].map(x => el('th', { style: 'text-align:left;padding:4px;border-bottom:1px solid var(--border)' }, x))))
  for (const r of held || []) t1.appendChild(el('tr', {}, el('td', { style: 'padding:4px' }, r.patient || '—'), el('td', { style: 'padding:4px' }, r.uhid || ''),
    el('td', { style: 'padding:4px' }, fmtD(r.opened_at)), el('td', { style: 'padding:4px' }, rupee(r.held)), el('td', { style: 'padding:4px' }, rupee(r.charged)),
    el('td', { style: 'padding:4px' }, String(r.days_idle ?? '—')),
    el('td', { style: 'padding:4px' }, (() => { const b = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', style: BTN }, 'Kshara fee…');
      b.addEventListener('click', () => { const host = el('div'); b.replaceWith(host); mountKsharaFeeChange(host, { supabase, accountId: r.account_id }) }); return b })())))
  container.appendChild(t1)
  container.appendChild(h(`Treatment refunds due (${(due || []).length})`))
  for (const r of due || []) {
    const row = el('div', { style: CARD })
    const msg = el('div', { role: 'status', style: NOTE })
    row.appendChild(el('div', { style: 'font-size:13px' }, `${r.patient || 'Patient'} (${r.uhid || ''}) · ${rupee(r.amount)} · ${r.state.replace('_', ' ')}`))
    if (r.state === 'pending_approval' && r.request_id && hasRole(profile, ['accountant', 'finance_manager', 'super_admin'])) {
      const notes = el('input', { type: 'text', maxlength: '300', 'aria-label': 'Note (required to reject)', placeholder: 'Note (required to reject)', style: 'min-height:44px;width:240px' })
      const ok = el('button', { type: 'button', class: 'btn btn-primary', style: BTN }, 'Approve the refund')
      const no = el('button', { type: 'button', class: 'btn btn-secondary', style: BTN }, 'Reject')
      const decide = async approve => {
        ok.disabled = no.disabled = true
        const { error } = await supabase.rpc('decide_treatment_refund', { p_request_id: r.request_id, p_approve: approve, p_notes: notes.value || null })
        if (error) { msg.textContent = safeErrorMessage(error, 'Could not record the decision.'); ok.disabled = no.disabled = false; return }
        reload()
      }
      ok.addEventListener('click', () => decide(true)); no.addEventListener('click', () => decide(false))
      row.appendChild(el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px' }, notes, ok, no))
    }
    row.appendChild(msg)
    container.appendChild(row)
  }
}

/**
 * Session 392 T1b (D19-c): nursing.html / therapist.html -- today's quick-procedure sittings (due today or overdue, not done). ✓ Done only
 * when it is paid (its bill), Urgent — owed or waived; else "Not paid -- reception collects it first". The server decides (mark_procedure_sitting_done).
 */
export async function mountQuickSittingsToday(container, { supabase, canDone = true }) {
  if (!container) return
  const reload = () => mountQuickSittingsToday(container, { supabase, canDone })
  const { data, error } = await supabase.rpc('quick_sittings_today')
  container.replaceChildren()
  // F8 (owner rehearsal 29 Nov 2026): after ✓ Done a short confirmation stays for a while (also when the list is now empty), so nobody
  // clicks twice or wonders whether it saved
  const done = container._t1bDone && Date.now() - container._t1bDone.at < 60000 ? container._t1bDone.text : null
  const doneNote = done ? el('div', { role: 'status', style: 'font-size:12.5px;font-weight:600;color:var(--green-deep);margin:6px 0' }, done) : null
  if (error) { container.hidden = !doneNote; if (doneNote) container.appendChild(doneNote); return }
  const rows = data || []
  if (!rows.length) { container.hidden = !doneNote; if (doneNote) container.appendChild(doneNote); return }
  container.hidden = false
  container.appendChild(el('h3', { style: "font-family:'Cormorant Garamond',serif;font-size:18px;color:var(--green-deep);margin:10px 0 4px" },
    `🩹 Procedures due today (${rows.length})`))
  if (doneNote) container.appendChild(doneNote)
  for (const r of rows) {
    const msg = el('span', { role: 'status', style: NOTE })
    const name = r.sittings_planned > 1 ? `${r.procedure} — sitting ${r.sitting_no} of ${r.sittings_planned}` : r.procedure
    const line = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:6px 0;border-top:1px solid var(--border);font-size:12.5px' },
      el('span', { style: 'font-weight:600' }, `${r.patient || 'Patient'} (${r.uhid || ''})`), el('span', {}, name), el('span', { style: NOTE }, fmtD(r.date)))
    // F12: a sitting the patient did not come for stays on the list (a paid one until it is done), flagged
    if (r.overdue_since) line.appendChild(el('span', { style: 'padding:2px 8px;border-radius:10px;background:#fdf3e4;color:#8a5a00;font-weight:600' }, 'Overdue since ' + fmtD(r.overdue_since)))
    if (r.paid || r.urgent) {
      line.appendChild(el('span', { style: NOTE }, r.paid ? 'Paid' : '🚨 Urgent — owed'))
      if (canDone) {
        const b = el('button', { type: 'button', class: 'btn btn-primary btn-sm', style: BTN }, '✓ Done')
        b.addEventListener('click', async () => {
          b.disabled = true
          const { error: e } = await supabase.rpc('mark_procedure_sitting_done', { p_sitting: r.sitting_id })
          if (e) { msg.textContent = safeErrorMessage(e, 'Could not mark it done.'); b.disabled = false; return }
          container._t1bDone = { at: Date.now(), text: `✓ Done — ${r.patient || 'Patient'}, ${name}` }
          reload()
        })
        line.appendChild(b)
      }
    } else {
      line.appendChild(el('span', { style: 'font-size:12px;color:var(--red, #b03a2e)' }, 'Not paid — reception collects it first.'))   // option (a): Urgent is offered only on an emergency visit
    }
    line.appendChild(msg)
    container.appendChild(line)
  }
}

/**
 * Session 392 T1b (D20 rule 2): finance.html -- the Fee change of an OPD Kshara sutra course's thread-change fee (the accountant, the finance
 * manager, the MS or the Super Admin, with a reason; change_procedure_fee re-prices only the thread changes not yet billed). One account at a
 * time: the account's state (treatment_account_state) names the course's register row; the fees offered are the Kshara Sutra group's.
 */
export async function mountKsharaFeeChange(host, { supabase, accountId }) {
  if (!host || !accountId) return
  host.replaceChildren()
  const { data: st, error } = await supabase.rpc('treatment_account_state', { p_account: accountId })
  if (error) { host.appendChild(el('div', { role: 'alert', style: NOTE }, safeErrorMessage(error, 'Could not load the account.'))); return }
  const threads = (st.rows || []).filter(r => r.kind === 'thread_change' && r.ks_session_id && ['planned', 'charged', 'unpriced'].includes(r.status))
  if (!threads.length) { host.appendChild(el('div', { style: NOTE }, 'No Kshara sutra thread change waiting on this account.')); return }
  const { data: choices } = await supabase.rpc('procedure_box_choices', { p_visit: st.visit_id })
  const fees = (choices || []).filter(c => c.kind === 'kshara_sutra')
  const pick = el('select', { 'aria-label': 'The new thread-change fee', style: 'min-height:44px' },
    el('option', { value: '' }, 'Choose the thread-change fee…'), ...fees.map(c => el('option', { value: c.fee_id }, `${c.label} (${rupee(c.amount)})`)))
  const why = el('input', { type: 'text', maxlength: '300', 'aria-label': 'Reason for the fee change', placeholder: 'Reason (5-300 characters)', style: 'min-height:44px;width:240px' })
  const go = el('button', { type: 'button', class: 'btn btn-primary', style: BTN }, 'Change the thread-change fee')
  const msg = el('div', { role: 'status', style: NOTE })
  go.addEventListener('click', async () => {
    go.disabled = true
    const { data, error: e } = await supabase.rpc('change_procedure_fee', { p_table: 'ks_sessions', p_id: threads[0].ks_session_id, p_fee: pick.value || null,
                                                                            p_reason: why.value, p_which: 'thread_fee' })
    go.disabled = false
    if (e) { msg.textContent = safeErrorMessage(e, 'Could not change the fee.'); return }
    msg.textContent = `Changed — ${data?.lines_cancelled ?? 0} not-yet-billed thread change(s) re-priced.`
  })
  host.append(el('div', { style: 'font-size:12.5px;margin-top:6px' }, `${threads.length} thread change(s) not yet billed, now ${rupee(threads[0].price)} each.`),
    el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px' }, pick, why, go), msg)
}
