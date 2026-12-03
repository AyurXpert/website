// Financial (non-GST) credit note print -- printFinancialCreditNote.html?fcn=<id> (Session 396 T1b-2; §172 item 7; owner D10, 30 Nov 2026).
// Every figure is a STORED value from get_financial_credit_note() (frozen at approval); this file only formats. The SERVER decides the copy
// marking (record_document_print 'financial_credit_note', fail closed): Original, then DUPLICATE COPY · No. N -- the same number in the
// header and the footer. The heading says "Not a GST credit note – no tax adjustment"; there are no tax lines (it is never in a GST
// report). No internal reference (ids, table names, session numbers) is printed. Paper size: paperSize.js (a size change never records a
// print).
import { supabase } from '../core/db/supabaseClient.js'
import { wireDelegatedEvents } from '../utils/domEvents.js'
import { amountInWords } from '../utils/amountInWords.js'
import { safeErrorMessage } from '../utils/errors.js'
import { uhidOf } from '../utils/uhid.js'
import { el } from '../modules/billing/invoiceLayout.js'
import { ensureSignedIn } from '../utils/signInGate.js'
import { copyMarking } from '../modules/billing/copyMarking.js'
import { getPaperSize, applyPaperSize, mountPaperSizeSelect, renderDocument, watchPrintPageSize } from '../modules/billing/paperSize.js'
import { DEMO_TEXT } from '../modules/billing/demoBanner.js'

wireDelegatedEvents()
applyPaperSize(getPaperSize())

const fcnId    = new URLSearchParams(window.location.search).get('fcn')
const sheet    = document.getElementById('invoice')
const statusEl = document.getElementById('status')
const printBtn = document.getElementById('print-btn')
const MODE_LABEL = { cash: 'Cash', upi: 'UPI', card: 'Card', cheque: 'Cheque', neft: 'NEFT' }
const BASIS = { legacy: 'Bill issued before GST billing', gst_unregistered: 'Bill of an organisation not registered under GST',
  after_deadline: 'GST bill past the time limit for a GST credit note' }
const num   = v => Number(v) || 0
const money = v => num(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const rupee = v => `₹ ${money(v)}`
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
function istParts(iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: 'numeric',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: true }).formatToParts(new Date(iso)).map(x => [x.type, x.value]))
  return { d: p.day, m: MON[Number(p.month) - 1], y: p.year, time: `${p.hour}:${p.minute} ${(p.dayPeriod || '').toUpperCase()}` }
}
const fmtDT = iso => { if (!iso) return null; const p = istParts(iso); return `${p.d} ${p.m} ${p.y}, ${p.time}` }
const fmtD  = d => { if (!d) return null; const s = String(d); const p = istParts(s.length === 10 ? `${s}T12:00:00+05:30` : s); return `${p.d} ${p.m} ${p.y}` }
const monogram = name => (name || '').split(/\s+/).filter(Boolean).slice(0, 3).map(w => w[0].toUpperCase()).join('')
function setStatus(msg, isErr = false) { statusEl.textContent = msg || ''; statusEl.className = 'status-msg' + (isErr ? ' err' : '') }
function showError(msg) { sheet.replaceChildren(el('p', { class: 'error-box' }, msg)); printBtn.disabled = true }

export function buildFcnModel(d, copy) {
  const org = d.organisation || {}, pt = d.patient || {}
  const name = org.name || 'Organisation'
  const mk = copyMarking(copy, { fmtDT })
  const lines = Array.isArray(d.lines) ? d.lines : []
  return {
    org: { name, lines: [org.address || [org.city, org.state].filter(Boolean).join(', '), org.phone ? `Ph: ${org.phone}` : null].filter(Boolean),
           logoUrl: org.logo_url || null, monogram: monogram(name) },
    title: 'Financial Credit Note', subtitle: `${d.tax_note || 'Not a GST credit note – no tax adjustment'} · ${mk.mark}`, watermark: mk.watermark,
    demo: !!org.is_demo, demoText: DEMO_TEXT,
    meta: [
      { label: 'Credit Note No.', value: d.document_number || '—' },
      { label: 'Date', value: fmtD(d.document_date) },
      { label: 'Against', value: d.original_document_number || '—', sub: fmtD(d.original_document_date) },
      { label: 'Basis', value: BASIS[d.basis] || '—' },
    ],
    party: { title: 'Patient Details', fields: [
      { label: 'Patient Name', value: d.recipient_name || pt.name || '—', wide: true },
      { label: 'UHID', value: uhidOf(pt) },
      { label: 'Reason', value: d.reason || '—', full: true },
    ] },
    gst: false, descLabel: 'Description', noCode: true,
    sections: [{ title: 'Credited', rows: lines.map(l => ({ no: l.line_no, description: l.description || '—', qty: '1', rate: money(l.line_total), amount: money(l.line_total) })),
                 subtotal: money(d.total_amount) }],
    emptyNote: null, taxNote: null, taxSummary: null, payments: null,
    summary: { rows: [{ label: 'Total credited', value: rupee(d.total_amount), grand: true }],
               balance: { label: `Refund (${MODE_LABEL[d.refund_mode] || d.refund_mode || '—'})`, value: rupee(d.total_amount) } },
    words: { label: 'Amount in words', lines: [`${amountInWords(d.total_amount)}.`] },
    signatures: { left: ['Received by (patient / attendant): ____________________ signature'],
                  right: ['Authorised Signatory', `for ${name}`] },
    footer: [mk.footer, 'Not a GST credit note – no tax adjustment. · Computer-generated. · Powered by AyurXpert'].filter(Boolean),
  }
}

async function load() {
  if (!fcnId) { showError('No credit note specified.'); return }
  if (!(await ensureSignedIn(supabase))) return
  const { data, error } = await supabase.rpc('get_financial_credit_note', { p_id: fcnId })
  if (error || !data?.document_number) { showError(safeErrorMessage(error, 'Could not load the credit note.')); return }
  // print audit first: an unmarked copy is never printable (fail closed)
  const rec = await supabase.rpc('record_document_print', { p_doc_type: 'financial_credit_note', p_doc_id: fcnId })
  if (rec.error || !rec.data) { showError(safeErrorMessage(rec.error, 'Could not record this print. Please try again.')); return }
  const model = buildFcnModel(data, rec.data)
  const draw = size => { renderDocument(sheet, model, size); sheet.querySelector('.logo-img')?.addEventListener('error', e => e.target.remove()) }
  draw(getPaperSize())
  mountPaperSizeSelect(document.getElementById('paper-slot'), draw)
  watchPrintPageSize(() => sheet)
  document.title = `Financial Credit Note ${data.document_number} — ${data.recipient_name || ''}`.trim()
  printBtn.disabled = false
  setStatus('')
}

load()
