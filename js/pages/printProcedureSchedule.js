// Procedure schedule slip -- printProcedureSchedule.html?order=<id> (Session 396 T1b-2, F6b; plan §3.2). The patient's copy of the course:
// every sitting with its date, time and place as it stands NOW (a reprint after a move shows the new schedule). The SERVER numbers the copies
// (record_document_print 'procedure_schedule', fail closed): Original, then DUPLICATE COPY · No. N, the same in the header and the footer.
// No amount, no internal reference. Paper size: paperSize.js (a size change never records a print).
import { todayISTStr } from '../utils/dateUtils.js';   // A2d 408 (§713 / item 45): the shared IST date helper
import { supabase } from '../core/db/supabaseClient.js'
import { wireDelegatedEvents } from '../utils/domEvents.js'
import { safeErrorMessage } from '../utils/errors.js'
import { uhidOf } from '../utils/uhid.js'
import { el } from '../modules/billing/invoiceLayout.js'
import { ensureSignedIn } from '../utils/signInGate.js'
import { copyMarking } from '../modules/billing/copyMarking.js'
import { getPaperSize, applyPaperSize, mountPaperSizeSelect, renderDocument, watchPrintPageSize } from '../modules/billing/paperSize.js'
import { DEMO_TEXT } from '../modules/billing/demoBanner.js'
import { staffName } from '../utils/prescriberName.js'

wireDelegatedEvents()
applyPaperSize(getPaperSize())

const orderId  = new URLSearchParams(window.location.search).get('order')
const sheet    = document.getElementById('invoice')
const statusEl = document.getElementById('status')
const printBtn = document.getElementById('print-btn')
const STATUS = { held: 'Held', scheduled: 'Booked', in_progress: 'Started', completed: 'Done', missed: 'Not done', skipped: 'Skipped' }
const SIDE = { bilateral: 'both sides', right: 'right', left: 'left' }
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const fmtD = d => { if (!d) return '—'; const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd} ${MON[Number(m) - 1]} ${y}` }
const fmtDT = iso => iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null
const monogram = name => (name || '').split(/\s+/).filter(Boolean).slice(0, 3).map(w => w[0].toUpperCase()).join('')
function setStatus(msg) { statusEl.textContent = msg || '' }
function showError(msg) { sheet.replaceChildren(el('p', { class: 'error-box' }, msg)); printBtn.disabled = true }

export function buildScheduleModel(d, copy) {
  const org = d.organisation || {}, pt = d.patient || {}
  const name = org.name || 'Organisation'
  const mk = copyMarking(copy, { fmtDT })
  const today = todayISTStr()
  const next = (d.sittings || []).find(s => ['held', 'scheduled'].includes(s.status) && String(s.date || '') >= today)
  const rows = (d.sittings || []).map(s => ({ no: s.sitting_no, description: `${fmtD(s.date)}${s.time ? ' · ' + String(s.time).slice(0, 5) : ''}${s.place ? ' · ' + s.place : ''}`,
    qty: '', rate: '', amount: STATUS[s.status] || s.status || '—' }))
  return {
    org: { name, lines: [org.address || [org.city, org.state].filter(Boolean).join(', '), org.phone ? `Ph: ${org.phone}` : null].filter(Boolean),
           logoUrl: org.logo_url || null, monogram: monogram(name) },
    title: 'Procedure Schedule', subtitle: mk.mark, watermark: mk.watermark, demo: !!org.is_demo, demoText: DEMO_TEXT,
    meta: [
      { label: 'Procedure', value: `${d.procedure || '—'}${d.side ? ' (' + (SIDE[d.side] || d.side) + ')' : ''}` },
      { label: 'Department', value: d.department || '—' },
      { label: 'Ordered by', value: staffName(d.doctor) || '—', sub: fmtDT(d.ordered_at) },
    ],
    party: { title: 'Patient Details', fields: [
      { label: 'Patient Name', value: pt.name || '—', wide: true }, { label: 'UHID', value: uhidOf(pt) },
      { label: 'Age / Sex', value: [pt.age ? pt.age + ' y' : null, pt.gender].filter(Boolean).join(' / ') || '—' },
    ] },
    gst: false, descLabel: 'Sitting — date · time · place', noCode: true,
    sections: [{ title: 'Sittings', rows, subtotal: `${rows.length} sitting(s)` }],
    emptyNote: rows.length ? null : 'No sitting is planned.', taxNote: null, taxSummary: null, payments: null,
    summary: { rows: [{ label: 'Sittings planned', value: String(rows.length), grand: true }],
               balance: { label: 'Next sitting', value: next ? fmtD(next.date) + (next.time ? ' · ' + String(next.time).slice(0, 5) : '') : '—' } },
    words: { label: 'Note', lines: ['Please come 15 minutes before the time and bring this slip.'] },
    signatures: { left: ['Patient / attendant'], right: [`for ${name}`] },
    footer: [mk.footer, 'The schedule may change — the department tells you. · Powered by AyurXpert'].filter(Boolean),
  }
}

async function load() {
  if (!orderId) { showError('No course specified.'); return }
  if (!(await ensureSignedIn(supabase))) return
  const { data, error } = await supabase.rpc('get_procedure_schedule', { p_order: orderId })
  if (error || !data?.procedure) { showError(safeErrorMessage(error, 'Could not load the schedule.')); return }
  const rec = await supabase.rpc('record_document_print', { p_doc_type: 'procedure_schedule', p_doc_id: orderId })
  if (rec.error || !rec.data) { showError(safeErrorMessage(rec.error, 'Could not record this print. Please try again.')); return }
  const model = buildScheduleModel(data, rec.data)
  const draw = size => { renderDocument(sheet, model, size); sheet.querySelector('.logo-img')?.addEventListener('error', e => e.target.remove()) }
  draw(getPaperSize())
  mountPaperSizeSelect(document.getElementById('paper-slot'), draw)
  watchPrintPageSize(() => sheet)
  document.title = `Procedure Schedule — ${data.patient?.name || ''}`.trim()
  printBtn.disabled = false
  setStatus('')
}

load()
