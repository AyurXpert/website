// Doctor IPD part 4 (Session 298) -- discharge summary inside doctor.html's ward round
// view, pre-filled from the whole stay.
//
// Draft: ipd_discharge_summaries (one row per admission; doctors and PG/interns can edit,
// trainees only while unsigned -- RLS). Sign: sign_ipd_discharge_summary() RPC, doctor
// only -- copies the draft onto ipd_admissions' discharge_* columns (the same ones
// ipd.html's print and the ABDM DischargeSummary record read), orders the discharge if
// not already ordered, stops every active MAR order, and sends the take-home medicines
// to the pharmacy once (charged to the stay, like any IPD dispense).
// Print: js/modules/ipd/dischargePrint.js (shared with ipd.html).
import { fetchSamsarjanaHomeChart, buildDischargeSummaryHtml, printDischargeHtml, loadDischargeSigner, loadDischargeForPrint } from './dischargePrint.js';
import { istDateStr, istDateTimeLocalStr, istInputToISO } from '../../utils/dateUtils.js';
import { escapeHtml } from '../../utils/validators.js';   // A2d 408 (§878): the module escapes with the shared helper itself; an escaper handed in is not used
import { AWAITING_SIGNOFF, isAwaitingSignOff, hiddenValueText } from '../lab/signOff.js';   // §267: a re-opened value is hidden

let _c = null;      // { supabase, esc, tenantId, userId, isTrainee, toast }
let _adm = null;
let _row = null;    // ipd_discharge_summaries row, if one exists
let _seq = 0;
let _token = 0;
// Session 409h (§943-W2): the summary TYPE the admission's exit requires (set by the server -- the page only shows the matching fields),
// whether the caller may sign (U5: the SERVER's answer, _discharge_summary_signer_ok -- never the page's role guess), the addenda.
let _type = 'discharge';
let _canSign = false;
let _addenda = [];
const TYPE_LABEL = { discharge: 'Discharge', death: 'Death', lama: 'LAMA (left against medical advice)', transfer: 'Transfer' };

const MAR_TO_FREQ = { once_daily: 'OD', twice_daily: 'BD', thrice_daily: 'TDS', four_times: 'QID', sos: 'SOS', hs: 'HS', qam: 'QAM', qpm: 'QPM' };
const FREQS = ['OD', 'BD', 'TDS', 'QID', 'SOS', 'HS', 'QAM', 'QPM'];
const _fmtD = d => d ? new Date(String(d).length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: String(d).length === 10 ? undefined : 'Asia/Kolkata' }) : '';
const _localDate = d => (String(d).length === 10 ? String(d) : istDateStr(d));
const _dayOf = d => {
  const start = new Date(_localDate(_adm.admission_date || _adm.admitted_at) + 'T00:00:00');
  return Math.max(1, Math.round((new Date(_localDate(d) + 'T00:00:00') - start) / 86400000) + 1);
};
const $ = id => document.getElementById(id);
// Session 409h: a timestamp <-> the datetime-local box, always in IST -- through the shared dateUtils helpers (never by hand)
const _toLocalInput = ts => istDateTimeLocalStr(new Date(ts));
const _fromLocalInput = v => (v ? istInputToISO(v) : null);

export async function openDischarge(adm, ctx) {
  _c = ctx; _adm = adm; _row = null;
  const token = ++_token;
  $('ds-form').hidden = true;
  $('ds-prepare').hidden = false;
  $('ds-err').textContent = '';
  $('ds-sign').hidden = true;   // shown only on the server's answer below (U5)
  $('ds-status').textContent = 'Loading…';
  const [{ data }, st, so] = await Promise.all([
    _c.supabase.from('ipd_discharge_summaries').select('*').eq('admission_id', adm.id).maybeSingle(),
    _c.supabase.rpc('ipd_discharge_summary_states', { p_admission_ids: [adm.id] }),
    _c.supabase.rpc('_discharge_summary_signer_ok', { p_tenant: _c.tenantId }),
  ]);
  if (token !== _token) return;
  _row = data || null;
  _type = st?.data?.[0]?.required_type || 'discharge';
  _canSign = so?.data === true;
  _addenda = [];
  if (_row?.signed_at) {
    const { data: ad } = await _c.supabase.from('ipd_discharge_summary_addenda')
      .select('id, addendum_text, reason, signed_at, signer_identity').eq('summary_id', _row.id).order('signed_at', { ascending: true });
    if (token !== _token) return;
    _addenda = ad || [];
  }
  _applyType();
  _renderStatus();
}

// Session 409h (U1 / D9): show the fields of the type the server requires; the condition is chosen only for an ordinary discharge
function _applyType() {
  $('ds-death-fields').hidden = _type !== 'death';
  $('ds-lama-fields').hidden = _type !== 'lama';
  $('ds-transfer-fields').hidden = _type !== 'transfer';
  $('ds-condition').closest('.field').hidden = _type !== 'discharge';
  $('ds-ddate').closest('.field').hidden = _type === 'death';
  $('ds-ddate-label').firstChild.textContent = _type === 'lama' ? 'Date the patient left ' : _type === 'transfer' ? 'Transfer date ' : 'Discharge date ';
  $('ds-type-note').textContent = _type === 'discharge' ? '' : `This admission ended as: ${TYPE_LABEL[_type]}. The ${TYPE_LABEL[_type]} summary is required before Medical Records can release the record.`;
}

function _lockForm(locked) {
  $('ds-form').querySelectorAll('input, select, textarea').forEach(el => { el.disabled = locked; });
  $('ds-form').querySelectorAll('[data-onclick="addDsMedRow"], [data-onclick="removeDsMedRow"], [data-onclick="refreshDischargeFromStay"]').forEach(el => { el.hidden = locked; });
  $('ds-save').hidden = locked;
}

function _renderAddenda() {
  const box = $('ds-addenda');
  box.hidden = !_row?.signed_at;
  if (box.hidden) return;
  const list = $('ds-addenda-list');
  list.replaceChildren();
  if (!_addenda.length) { list.textContent = 'No addenda.'; }
  _addenda.forEach(a => {
    const d = document.createElement('div');
    d.style.margin = '6px 0';
    const who = a.signer_identity?.name || 'a doctor';
    const when = new Date(a.signed_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
    const head = document.createElement('div'); head.style.fontWeight = '600'; head.textContent = `Addendum signed by ${who}, ${when} -- reason: ${a.reason}`;
    const body = document.createElement('div'); body.style.whiteSpace = 'pre-wrap'; body.textContent = a.addendum_text;
    d.append(head, body); list.appendChild(d);
  });
  $('ds-addendum-form').hidden = !_canSign;
}

export function closeDischarge() { _token++; _adm = null; _row = null; }

function _renderStatus() {
  const st = $('ds-status');
  const ordered = _adm.status === 'clinically_discharged';
  if (_row?.signed_at) {
    st.innerHTML = `<span class="ipdws-sign ok" style="display:inline-flex;margin:0">✓ Signed ${escapeHtml(new Date(_row.signed_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }))}${ordered ? ' · discharge ordered' : ''}</span>`;
  } else if (_row) {
    st.innerHTML = `<span class="ipdws-sign wait" style="display:inline-flex;margin:0">📝 Draft saved${_row.author_is_trainee ? ' by PG/Intern' : ''} — awaiting a doctor’s signature</span>`;
  } else {
    st.textContent = ordered ? 'Discharge already ordered — no summary written yet.' : 'Not started.';
  }
  $('ds-prepare').textContent = _row ? 'Open discharge summary' : 'Prepare discharge summary';
  // Session 409h (U4): a draft prints too -- watermarked "DRAFT -- NOT SIGNED" (dischargePrint.js); never blocked
  $('ds-print-btn').hidden = !_row;
  // Session 409h (§968): a signed summary is never edited -- the form is read-only, corrections are addenda; U5: Sign on the server's answer
  _lockForm(!!_row?.signed_at);
  $('ds-sign').hidden = !_canSign || !!_row?.signed_at;
  _renderAddenda();
}

// ── Form ─────────────────────────────────────────────────────────────────────
window.prepareDischargeSummary = async function() {
  if (!_adm) return;
  $('ds-prepare').hidden = true;
  $('ds-form').hidden = false;
  if (_row) _fillForm(_row);
  else await _prefillFromStay();
  _lockForm(!!_row?.signed_at);   // Session 409h (F2, reach check 26 Dec 2026): the form is filled AFTER the first lock -- lock again
};

window.refreshDischargeFromStay = async function() {
  if (!confirm('Replace what is in the form with a fresh draft built from the stay? Unsaved edits will be lost.')) return;
  await _prefillFromStay();
};

function _fillForm(r) {
  $('ds-dx-ay').value = r.diagnosis_ayurveda || '';
  $('ds-dx-icd').value = r.diagnosis_icd10 || '';
  $('ds-course').value = r.course_in_hospital || '';
  $('ds-treatment').value = r.treatment_given || '';
  $('ds-inv').value = r.investigations || '';
  $('ds-condition').value = r.condition_at_discharge || '';   // Session 409h (ruling A): no fallback to "improved"
  $('ds-pathya').value = r.pathya_apathya || '';
  $('ds-advice').value = r.advice || '';
  $('ds-fu').value = r.followup_date || '';
  // Session 409h: the condition carries no default (ruling A) -- an empty draft shows "— choose —"
  if (!r.condition_at_discharge) $('ds-condition').value = '';
  $('ds-ddate').value = r.discharge_date || '';
  $('ds-death-at').value = r.death_at ? _toLocalInput(r.death_at) : '';
  $('ds-cause-imm').value = r.cause_immediate || ''; $('ds-cause-imm-int').value = r.cause_immediate_interval || '';
  $('ds-cause-ant').value = r.cause_antecedent || ''; $('ds-cause-ant-int').value = r.cause_antecedent_interval || '';
  $('ds-cause-und').value = r.cause_underlying || ''; $('ds-cause-und-int').value = r.cause_underlying_interval || '';
  $('ds-other-cond').value = r.other_significant_conditions || '';
  $('ds-lama-advised').value = r.lama_advised || ''; $('ds-lama-refused').value = r.lama_refused || '';
  $('ds-lama-risks').checked = !!r.lama_risks_explained;
  $('ds-lama-name').value = r.lama_informed_name || ''; $('ds-lama-rel').value = r.lama_informed_relation || '';
  $('ds-lama-witness').value = r.lama_witness_name || '';
  $('ds-tr-hospital').value = r.transfer_hospital || ''; $('ds-tr-reason').value = r.transfer_reason || '';
  $('ds-tr-condition').value = r.transfer_condition || '';
  $('ds-med-rows').innerHTML = '';
  _seq = 0;
  (r.take_home_meds || []).forEach(m => _addMedRow(m));
  if (!(r.take_home_meds || []).length) _addMedRow();
}

async function _prefillFromStay() {
  const token = _token;
  const sb = _c.supabase;
  const admId = _adm.id;
  $('ds-err').textContent = 'Building the draft from the stay…';
  const visitFilter = _adm.visit_id ? `ipd_admission_id.eq.${admId},visit_id.eq.${_adm.visit_id}` : `ipd_admission_id.eq.${admId}`;
  // Session 409h (the fifth piece, owner rulings B / C, 25 Dec 2026): also what was GIVEN (MAR administrations), every PROCEDURE of the
  // stay from its own register (by patient, within the stay's dates -- the registers link the patient), the coded diagnoses already
  // recorded, the exit record (death time, receiving hospital), and the order lines' durations for the take-home medicines
  const pid = _adm.patient_id;
  const from = _localDate(_adm.admission_date || _adm.admitted_at);
  const NOT_DONE = '(cancelled,scheduled,missed,skipped,draft)';
  const [wr, mar, pk, lab, img, diet, given, otc, otp, minor, ks, kk, anu, dpr, wp, cn, ex] = await Promise.all([
    sb.from('ward_round_notes').select('note_date, subjective, assessment, plan, improvement_pct, created_at')
      .eq('admission_id', admId).order('created_at', { ascending: true }),
    sb.from('nursing_mar').select('id, medicine_name, medicine_id, dose, route, frequency, timing, anupana, status, is_active, start_date, created_at, stopped_at, prescription_id')
      .eq('admission_id', admId).order('created_at', { ascending: true }),
    sb.from('pk_therapy_sessions').select('therapy_name, scheduled_date, status')
      .eq('ipd_admission_id', admId).eq('status', 'completed').order('scheduled_date', { ascending: true }),
    sb.from('lab_orders').select('order_date, status, performed_outside, lab_order_items(test_name, result_value, is_abnormal, is_critical, authorisation_status)')
      .or(visitFilter).order('order_date', { ascending: true }),
    sb.from('imaging_orders').select('order_date, study_name, status, impression, findings')
      .or(visitFilter).order('order_date', { ascending: true }),
    sb.from('ipd_diet_orders').select('diet_type, instructions, created_at')
      .eq('admission_id', admId).order('created_at', { ascending: false }).limit(1),
    sb.from('nursing_mar_given').select('mar_id, status, given_at').eq('admission_id', admId),
    sb.from('ot_cases').select('procedure_name, scheduled_date, status').eq('patient_id', pid).gte('scheduled_date', from).not('status', 'in', NOT_DONE),
    sb.from('ot_procedures').select('procedure_name, procedure_date, status').eq('ipd_admission_id', admId).not('status', 'in', NOT_DONE),
    sb.from('minor_ot_procedures').select('procedure_name, procedure_type, procedure_date, status').eq('patient_id', pid).gte('procedure_date', from).not('status', 'in', NOT_DONE),
    sb.from('ks_sessions').select('thread_type, start_date, status').eq('patient_id', pid).gte('start_date', from).not('status', 'in', NOT_DONE),
    sb.from('kriyakalpa_sessions').select('procedure_name, session_date, status').eq('patient_id', pid).gte('session_date', from).not('status', 'in', NOT_DONE),
    sb.from('anushastra_sessions').select('procedure_name, procedure_type, session_date, status').eq('patient_id', pid).gte('session_date', from).not('status', 'in', NOT_DONE),
    sb.from('dept_procedure_records').select('procedure_name, procedure_date, status').eq('patient_id', pid).gte('procedure_date', from).not('status', 'in', NOT_DONE),
    sb.from('ward_procedures').select('procedure_name, procedure_date').eq('ipd_admission_id', admId),
    _adm.visit_id ? sb.from('consultation_notes').select('diagnosis_icd10_code, diagnosis_icd10_label, diagnosis_namc_code, diagnosis_namc_label, created_at')
      .eq('visit_id', _adm.visit_id).order('created_at', { ascending: false }).limit(1) : Promise.resolve({ data: [] }),
    sb.from('ipd_exit_records').select('disposition, exit_at, receiving_hospital, referral_reason').eq('ipd_admission_id', admId).limit(1),
  ]);
  if (token !== _token) return;

  const rounds = wr.data || [];
  const today = new Date();
  const stayDays = _dayOf(today);

  // Diagnosis -- latest round's assessment, else admission diagnosis.
  const latest = rounds[rounds.length - 1];
  const note = (cn.data || [])[0];
  $('ds-dx-ay').value = latest?.assessment || _adm.diagnosis_primary
    || [note?.diagnosis_namc_code, note?.diagnosis_namc_label].filter(Boolean).join(' ') || '';
  // Session 409h (the fifth piece): the ICD-10 code already recorded at the consultation, never retyped
  $('ds-dx-icd').value = [note?.diagnosis_icd10_code, note?.diagnosis_icd10_label].filter(Boolean).join(' ');

  // Course in hospital
  const course = [];
  course.push(`Admitted on ${_fmtD(_adm.admission_date || _adm.admitted_at)}${_adm.diagnosis_primary ? ' with ' + _adm.diagnosis_primary : ''}. ${rounds.length} ward round${rounds.length === 1 ? '' : 's'} recorded up to Day ${stayDays} of stay.`);
  if (rounds.length) {
    const first = rounds[0];
    course.push(`Day ${_dayOf(first.note_date)} (first round): ${first.assessment || first.subjective || '—'}`);
    if (rounds.length > 1) course.push(`Day ${_dayOf(latest.note_date)} (latest round): ${latest.assessment || latest.subjective || '—'}`);
    const pcts = rounds.filter(r => r.improvement_pct !== null && r.improvement_pct !== undefined).map(r => `Day ${_dayOf(r.note_date)} ${r.improvement_pct > 0 ? '+' : ''}${r.improvement_pct}%`);
    if (pcts.length) course.push(`Improvement recorded on rounds: ${pcts.join(', ')}.`);
  }
  $('ds-course').value = course.join('\n');

  // Treatment given -- every medicine order + completed PK sessions.
  // Legacy (pre-Session 296) MAR rows have status defaulting to 'active' but is_active=false.
  const meds = (mar.data || []).map(m => ({ ...m, _active: m.status === 'active' && m.is_active !== false }));
  const tx = [];
  // Session 409h (owner ruling B): what was GIVEN, not only what was ordered -- the MAR administrations; an order never administered is
  // listed separately AS SUCH, never as treatment given
  const givenBy = new Map();
  (given.data || []).filter(g => g.status === 'given').forEach(g => {
    const e = givenBy.get(g.mar_id) || { n: 0, first: g.given_at, last: g.given_at };
    e.n++; if (g.given_at < e.first) e.first = g.given_at; if (g.given_at > e.last) e.last = g.given_at; givenBy.set(g.mar_id, e);
  });
  const desc = m => [m.medicine_name, m.dose, m.route, (m.frequency || '').replace(/_/g, ' '), m.anupana ? 'with ' + m.anupana : ''].filter(Boolean).join(' ');
  const gave = meds.filter(m => givenBy.has(m.id));
  const notGiven = meds.filter(m => !givenBy.has(m.id));
  if (gave.length) {
    tx.push('Medicines given:');
    gave.forEach(m => {
      const g = givenBy.get(m.id);
      tx.push(`• ${desc(m)} -- ${g.n} dose${g.n === 1 ? '' : 's'} given (${_fmtD(g.first)}${_localDate(g.first) !== _localDate(g.last) ? ' – ' + _fmtD(g.last) : ''})`);
    });
  }
  if (notGiven.length) {
    tx.push('Ordered but NOT given (no administration recorded):');
    notGiven.forEach(m => tx.push(`• ${desc(m)} (ordered ${_fmtD(m.start_date || m.created_at)})`));
  }
  // Session 409h (owner ruling C): every PROCEDURE of the stay reaches "Treatment given" -- in an Ayurveda hospital Kshara Sutra and
  // Agnikarma ARE the treatment; each from its own register
  const procs = [];
  const add = (rows, name, date) => (rows.data || []).forEach(r => procs.push({ name: name(r), date: date(r) }));
  add(otc, r => r.procedure_name, r => r.scheduled_date);
  add(otp, r => r.procedure_name, r => r.procedure_date);
  add(minor, r => r.procedure_name || r.procedure_type, r => r.procedure_date);
  add(ks, r => `Kshara Sutra${r.thread_type ? ' (' + r.thread_type + ')' : ''}`, r => r.start_date);
  add(kk, r => `Kriya Kalpa: ${r.procedure_name || ''}`.trim(), r => r.session_date);
  add(anu, r => r.procedure_name || r.procedure_type, r => r.session_date);
  add(dpr, r => r.procedure_name, r => r.procedure_date);
  add(wp, r => r.procedure_name, r => r.procedure_date);
  const procBy = new Map();
  procs.filter(p => p.name).forEach(p => {
    const g = procBy.get(p.name) || { n: 0, from: p.date, to: p.date };
    g.n++; if (p.date < g.from) g.from = p.date; if (p.date > g.to) g.to = p.date; procBy.set(p.name, g);
  });
  if (procBy.size) {
    tx.push('Procedures:');
    procBy.forEach((g, name) => tx.push(`• ${name} — ${g.n} time${g.n === 1 ? '' : 's'} (${_fmtD(g.from)}${g.from !== g.to ? ' – ' + _fmtD(g.to) : ''})`));
  }
  const pkByName = new Map();
  (pk.data || []).forEach(s => {
    const g = pkByName.get(s.therapy_name) || { n: 0, from: s.scheduled_date, to: s.scheduled_date };
    g.n++; g.to = s.scheduled_date; pkByName.set(s.therapy_name, g);
  });
  if (pkByName.size) {
    tx.push('Panchakarma:');
    pkByName.forEach((g, name) => tx.push(`• ${name} — ${g.n} session${g.n === 1 ? '' : 's'} (${_fmtD(g.from)}${g.from !== g.to ? ' – ' + _fmtD(g.to) : ''})`));
  }
  $('ds-treatment').value = tx.join('\n');

  // Investigations
  const inv = [];
  (lab.data || []).forEach(o => {
    const items = (o.lab_order_items || []).filter(i => i.result_value);
    if (!items.length) return;
    inv.push(`${_fmtD(o.order_date)}: ` + items.map(i => hiddenValueText(i, o) ? `${i.test_name}: ${hiddenValueText(i, o).toLowerCase()}` : `${i.test_name} ${i.result_value}${i.is_critical ? ' (CRITICAL)' : i.is_abnormal ? ' (abnormal)' : ''}${isAwaitingSignOff(i, o) ? ' (' + AWAITING_SIGNOFF.toLowerCase() + ')' : ''}`).join('; '));
  });
  (img.data || []).forEach(o => {
    if (!o.impression && !o.findings) return;
    inv.push(`${_fmtD(o.order_date)}: ${o.study_name} — ${o.impression || o.findings}`);
  });
  $('ds-inv').value = inv.join('\n');

  // Take-home = currently active MAR orders.
  $('ds-med-rows').innerHTML = '';
  _seq = 0;
  const active = meds.filter(m => m._active);
  // Session 409h (the fifth piece): the take-home DURATION from the order line where one exists -- the dispense quantity is calculated
  // from it (409a), so a blank here is not cosmetic
  const rxIds = [...new Set(active.map(m => m.prescription_id).filter(Boolean))];
  const durBy = new Map();
  if (rxIds.length) {
    const { data: items } = await sb.from('prescription_items').select('prescription_id, medicine_name, duration').in('prescription_id', rxIds);
    if (token !== _token) return;
    (items || []).forEach(i => { if (i.duration) durBy.set(`${i.prescription_id}|${i.medicine_name}`, i.duration); });
  }
  active.forEach(m => _addMedRow({
    name: m.medicine_name, medicine_id: m.medicine_id, dose: m.dose, route: m.route,
    freq: MAR_TO_FREQ[m.frequency] || 'OD', dur: durBy.get(`${m.prescription_id}|${m.medicine_name}`) || '', anupana: m.anupana, timing: m.timing,
  }));
  if (!active.length && _type !== 'death') _addMedRow();

  const d = (diet.data || [])[0];
  $('ds-pathya').value = d ? `Diet during stay: ${d.diet_type}${d.instructions ? ' (' + d.instructions + ')' : ''}` : '';
  // Session 409h (owner ruling A): NO default -- the doctor chooses, or the summary does not sign (was pre-set to "improved")
  $('ds-condition').value = '';
  $('ds-advice').value = '';
  $('ds-fu').value = '';
  // the discharge date pre-filled with today (visible; the doctor changes it if needed); the exit's own facts from its record
  const x = (ex.data || [])[0];
  $('ds-ddate').value = x?.exit_at ? istDateStr(x.exit_at) : istDateStr(new Date());
  if (_type === 'death' && x?.exit_at) $('ds-death-at').value = _toLocalInput(x.exit_at);
  if (_type === 'transfer') { $('ds-tr-hospital').value = x?.receiving_hospital || ''; $('ds-tr-reason').value = x?.referral_reason || ''; }
  $('ds-err').textContent = '';
}

function _addMedRow(m = {}) {
  const id = ++_seq;
  const e = escapeHtml;
  const div = document.createElement('div');
  div.className = 'ordm-row';
  div.id = `dsm-${id}`;
  div.dataset.medicineId = m.medicine_id || '';
  div.dataset.route = m.route || '';
  const freq = FREQS.includes(m.freq) ? m.freq : 'OD';
  div.innerHTML = `
    <div class="rx-col"><label>Medicine</label><input type="text" class="dsm-name" value="${e(m.name || '')}" placeholder="Medicine name"/></div>
    <div class="rx-col"><label>Dose</label><input type="text" class="dsm-dose" value="${e(m.dose || '')}" placeholder="e.g. 1 tab"/></div>
    <div class="rx-col"><label>Frequency</label><select class="dsm-freq">${FREQS.map(f => `<option value="${f}"${f === freq ? ' selected' : ''}>${f}</option>`).join('')}</select></div>
    <div class="rx-col"><label>Duration</label><input type="text" class="dsm-dur" value="${e(m.dur || '')}" placeholder="e.g. 15d"/></div>
    <div class="rx-col"><label>Anupana</label><input type="text" class="dsm-anupana" value="${e(m.anupana || '')}" placeholder="Warm water…"/></div>
    <div class="rx-col"><label>Timing</label><input type="text" class="dsm-timing" value="${e(m.timing || '')}" placeholder="After food…"/></div>
    <button type="button" class="btn-rm-rx" aria-label="Remove this medicine" data-onclick="removeDsMedRow" data-onclick-a0="${id}">×</button>`;
  $('ds-med-rows').appendChild(div);
}
window.addDsMedRow = () => _addMedRow();
window.removeDsMedRow = id => $(`dsm-${id}`)?.remove();

function _collect() {
  const v = id => $(id).value.trim() || null;
  const meds = [...document.querySelectorAll('#ds-med-rows .ordm-row')].map(row => ({
    name: row.querySelector('.dsm-name').value.trim(),
    medicine_id: row.dataset.medicineId || null,
    route: row.dataset.route || null,
    dose: row.querySelector('.dsm-dose').value.trim(),
    freq: row.querySelector('.dsm-freq').value,
    dur: row.querySelector('.dsm-dur').value.trim(),
    anupana: row.querySelector('.dsm-anupana').value.trim(),
    timing: row.querySelector('.dsm-timing').value.trim(),
  })).filter(m => m.name);
  return {
    tenant_id: _c.tenantId, admission_id: _adm.id,
    diagnosis_ayurveda: v('ds-dx-ay'), diagnosis_icd10: v('ds-dx-icd'),
    course_in_hospital: v('ds-course'), treatment_given: v('ds-treatment'), investigations: v('ds-inv'),
    condition_at_discharge: $('ds-condition').value || null,
    pathya_apathya: v('ds-pathya'), advice: v('ds-advice'), followup_date: $('ds-fu').value || null,
    take_home_meds: meds,
    // Session 409h (U1 / D9): the typed facts (the server sets summary_type from the exit and checks what each type needs)
    discharge_date: $('ds-ddate').value || null,
    death_at: _fromLocalInput($('ds-death-at').value),
    cause_immediate: v('ds-cause-imm'), cause_immediate_interval: v('ds-cause-imm-int'),
    cause_antecedent: v('ds-cause-ant'), cause_antecedent_interval: v('ds-cause-ant-int'),
    cause_underlying: v('ds-cause-und'), cause_underlying_interval: v('ds-cause-und-int'),
    other_significant_conditions: v('ds-other-cond'),
    lama_advised: v('ds-lama-advised'), lama_refused: v('ds-lama-refused'), lama_risks_explained: $('ds-lama-risks').checked,
    lama_informed_name: v('ds-lama-name'), lama_informed_relation: v('ds-lama-rel'), lama_witness_name: v('ds-lama-witness'),
    transfer_hospital: v('ds-tr-hospital'), transfer_reason: v('ds-tr-reason'), transfer_condition: v('ds-tr-condition'),
  };
}

async function _saveDraft() {
  const payload = _collect();
  const q = _row
    ? _c.supabase.from('ipd_discharge_summaries').update(payload).eq('id', _row.id)
    : _c.supabase.from('ipd_discharge_summaries').insert(payload);
  const { data, error } = await q.select('*').single();
  if (error) throw error;
  _row = data;
  return data;
}

window.saveDischargeDraft = async function() {
  if (!_adm) return;
  const btn = $('ds-save');
  btn.disabled = true; $('ds-err').textContent = '';
  try {
    await _saveDraft();
    _renderStatus();
    _c.toast?.(_c.isTrainee ? 'Discharge summary draft saved — a doctor needs to sign it.' : 'Discharge summary draft saved.', 'info');
  } catch (e) {
    $('ds-err').textContent = 'Could not save: ' + (e?.message || 'please try again.');
  } finally { btn.disabled = false; }
};

window.signDischargeSummary = async function() {
  if (!_adm || !_canSign) return;   // Session 409h (U5): the server's answer, not the page's role guess -- the server refuses anyway
  const already = _adm.status !== 'admitted';   // Session 409h (D2): after the order or the lock the sign does not order anything
  const nMeds = _collect().take_home_meds.length;
  const msg = already
    ? 'Sign this discharge summary? (Discharge is already ordered.)'
    : `Sign the discharge summary and ORDER DISCHARGE for ${_adm.patients?.name || 'this patient'}?\n\n• All active medicine orders on the MAR will be stopped.\n` +
      (nMeds ? `• ${nMeds} take-home medicine${nMeds === 1 ? '' : 's'} will be sent to the pharmacy (charged to the stay).\n` : '') +
      '• The nurse then reconciles stay charges, as with any discharge.';
  if (!confirm(msg)) return;
  const btn = $('ds-sign');
  btn.disabled = true; btn.textContent = 'Signing…'; $('ds-err').textContent = '';
  try {
    await _saveDraft();
    const { error } = await _c.supabase.rpc('sign_ipd_discharge_summary', { p_admission_id: _adm.id });
    if (error) throw error;
    // Session 409h (353A): the page reports "signed" only after READING the signature back from the server
    const { data } = await _c.supabase.from('ipd_discharge_summaries').select('*').eq('id', _row.id).single();
    if (!data?.signed_at) throw new Error('the server did not confirm the signature. Reload the page before trying again.');
    _row = data;
    if (_adm.status === 'admitted') _adm.status = 'clinically_discharged';
    _renderStatus();
    _c.toast?.(already ? `${TYPE_LABEL[_type]} summary signed.` : 'Discharge summary signed and discharge ordered.', 'info');
    window.reloadIpdOrdersAfterDischarge?.();
  } catch (e) {
    $('ds-err').textContent = 'Could not sign: ' + (e?.message || 'please try again.');
  } finally { btn.disabled = false; btn.textContent = '✓ Sign & order discharge'; }
};

// Session 409h (§968): a correction to a SIGNED summary is a signed addendum -- the summary itself is never changed
window.signDischargeAddendum = async function() {
  if (!_row?.signed_at || !_canSign) return;
  const text = $('ds-add-text').value.trim(), reason = $('ds-add-reason').value.trim();
  if (text.length < 5) { $('ds-add-err').textContent = 'Write the addendum (at least 5 characters).'; return; }
  if (reason.length < 5) { $('ds-add-err').textContent = 'Give the reason for the addendum (at least 5 characters).'; return; }
  const btn = $('ds-add-sign');
  btn.disabled = true; $('ds-add-err').textContent = '';
  try {
    const { data: id, error } = await _c.supabase.rpc('sign_ipd_discharge_summary_addendum', { p_summary_id: _row.id, p_text: text, p_reason: reason });
    if (error || !id) throw error || new Error('the server did not confirm the addendum.');
    const { data: ad } = await _c.supabase.from('ipd_discharge_summary_addenda')
      .select('id, addendum_text, reason, signed_at, signer_identity').eq('summary_id', _row.id).order('signed_at', { ascending: true });
    _addenda = ad || [];
    if (!_addenda.some(a => a.id === id)) throw new Error('the addendum was not found after signing. Reload the page.');
    $('ds-add-text').value = ''; $('ds-add-reason').value = '';
    _renderAddenda();
    _c.toast?.('Addendum signed.', 'info');
  } catch (e) {
    $('ds-add-err').textContent = 'Could not sign the addendum: ' + (e?.message || 'please try again.');
  } finally { btn.disabled = false; }
};

window.printDischargeFromRound = async function() {
  if (!_adm) return;
  const { data: adm, error } = await _c.supabase.from('ipd_admissions')
    .select('*, patients(id, name, phone, abha_number, age, gender), beds(bed_number, ward_name), departments(name), profiles!admitting_doctor_id(full_name)')
    .eq('id', _adm.id).single();
  if (error) { _c.toast?.('Could not load the admission for printing: ' + error.message, 'error'); return; }
  const tenant = JSON.parse(sessionStorage.getItem('ayurxpert_tenant') || '{}');
  const homeChart = await fetchSamsarjanaHomeChart(_c.supabase, _adm.id);
  // Session 338: the signer's identity as stamped at signing (legacy: current verified values)
  const signer = await loadDischargeSigner(_c.supabase, _adm.id);
  // Session 409h: ONE source -- the summary row (a draft prints watermarked) + its signed addenda
  const { summary, addenda } = await loadDischargeForPrint(_c.supabase, _adm.id);
  printDischargeHtml(buildDischargeSummaryHtml({ adm, admId: _adm.id, tenant, homeChart, signer, summary, addenda }));
};
