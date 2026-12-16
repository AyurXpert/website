// Session 403 (TODO §797, owner D3 / D4 / D5, 12 Dec 2026): approved write-offs, as the pages show them.
// An approved write-off is kept inside bills.insurance_approved_amount (process_approved_write_off, 380b; separate storage = §469), so:
//  - a bill whose approved amount is 0 has no write-off (no server call is needed);
//  - otherwise the SERVER says how much of it is written off (bill_written_off: own organisation, the bill-read roles only).
// Pages never infer a write-off from the numbers. A failed read throws: a print refuses to print, an edit form locks the box.

// the approved write-offs of a bill (₹), 0 when the bill has none; throws when the server cannot answer
export async function billWrittenOff(supabase, bill) {
  if (!bill?.id) throw new Error('No bill to check.')
  if (!(Number(bill.insurance_approved_amount) > 0)) return 0
  const { data, error } = await supabase.rpc('bill_written_off', { p_bill: bill.id })
  const n = Number(data)
  if (error || data === null || data === undefined || !Number.isFinite(n) || n < 0) {
    throw error || new Error('Could not read the write-offs of this bill.')
  }
  return n
}

// what the insurer itself approved = the approved amount less the write-offs kept in it (never below 0)
export function insurerApproved(bill, writtenOff) {
  return Math.max(Number(bill?.insurance_approved_amount || 0) - Number(writtenOff || 0), 0)
}

// the closing words of a bill cleared by a write-off (owner D3 wording) -- `money` formats an amount as the page does ("1,000.00")
export function settledWords(writtenOff, money) {
  return `Settled (₹${money(writtenOff)} written off).`
}

// D5: an edit form's approved-amount box is locked when the bill has an approved write-off (or the write-offs could not be read).
// The note is made here (no HTML change); returns true when the box is locked -- the page then leaves the amount out of its update.
export async function lockApprovedAmountBox(supabase, bill, input) {
  if (!input) return false
  let note = input.parentElement?.querySelector('[data-wo-note]')
  if (!note) {
    note = document.createElement('div')
    note.setAttribute('data-wo-note', '1')
    note.setAttribute('role', 'note')
    note.style.cssText = 'font-size:12px;color:#5a3d00;margin-top:4px;'
    input.insertAdjacentElement('afterend', note)
  }
  let msg = ''
  try {
    const wo = await billWrittenOff(supabase, bill)
    if (wo > 0) msg = `Locked: includes ₹${wo.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} written off (approved). It cannot be changed here.`
  } catch {
    msg = 'Locked: the write-offs of this bill could not be checked. Reopen the form to try again.'
  }
  input.disabled = !!msg
  note.id = 'wo-note-' + bill.id
  if (msg) input.setAttribute('aria-describedby', note.id); else input.removeAttribute('aria-describedby')
  note.textContent = msg
  note.hidden = !msg
  return !!msg
}
