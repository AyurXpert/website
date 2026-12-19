import { orIlike } from '../utils/validators.js';   // A2d 408 (§873): typed search text never changes a PostgREST filter
import { requireAuth, getCurrentProfile, getCurrentTenantId, getCurrentRole, getCurrentSecondaryRole } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { supabase } from '../core/db/supabaseClient.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { escapeHtml as _esc } from '../utils/validators.js';   // Session 385b (audit M3)
import { todayLocalStr, fmtISTDateTime, fmtISTDate } from '../utils/dateUtils.js';
import { genderCode } from '../utils/gender.js';   // A2d 408 (§870)
import { notify } from '../components/notify.js';
import { printDocument, docHeader, shown } from '../utils/printDocument.js';

await requireAuth(['doctor','nurse','super_admin','dept_admin','receptionist']);
initNavbar();
wireDelegatedEvents();

window._closeIfSelf = function(isSelf, fnName) {
  if (isSelf) { const fn = window[fnName]; if (typeof fn === 'function') fn(); }
};
window.closeDetailModal = function() { document.getElementById('detail-overlay').style.display = 'none'; };

const profile    = getCurrentProfile();
const tenantId   = getCurrentTenantId();
const userId     = profile?.id;

// Session 353A (D3): a nurse records the ANC vitals / lab values only; these are the PSR doctor's (the server enforces it)
const ANC_DOCTOR_FIELDS = { 'v-fh': 'fundal_height', 'v-presentation': 'presentation', 'v-lie': 'lie', 'v-engagement': 'engagement',
  'v-risk': 'risk_category', 'v-risk-factors': 'risk_factors', 'v-supplements': 'supplements', 'v-tt': 'tt_status',
  'v-referral': 'referral', 'v-next-visit': 'next_visit_date' };
function _ancNurseOnly() {
  return getCurrentRole() === 'nurse' && !['doctor', 'dept_admin', 'super_admin'].includes(getCurrentSecondaryRole());
}
// TODO §252 (owner rule (a), 21 Oct 2026): the Prasuti & Stri Roga doctor opens the ANC visit; a nurse never creates one -- she adds the
// vitals / lab values to TODAY's visit (an UPDATE of these columns only; the server refuses anything else)
const ANC_VITALS_FIELDS = { 'v-weight': 'weight', 'v-bp-sys': 'bp_systolic', 'v-bp-dia': 'bp_diastolic', 'v-pulse': 'pulse',
  'v-temp': 'temperature', 'v-edema': 'edema', 'v-pallor': 'pallor', 'v-fhr': 'fhr', 'v-fetal-mov': 'fetal_movements',
  'v-hb': 'haemoglobin', 'v-bs': 'blood_sugar', 'v-urine-albumin': 'urine_albumin', 'v-urine-sugar': 'urine_sugar' };
const ANC_VISIT_FIELDS = ['v-date', 'v-poa', 'v-visit-no', 'v-remarks'];
const ANC_NUMERIC = { weight: parseFloat, bp_systolic: parseInt, bp_diastolic: parseInt, pulse: parseInt, temperature: parseFloat, fhr: parseInt, haemoglobin: parseFloat };
let _vitalsVisitId = null;
// Session 407 (§272): every ANC reading is its own anc_vitals row ("Update vitals" adds one; nothing is overwritten). Newest first.
let _readings = [];
let _readingsError = false;
// who may press Update vitals: a nurse on today's visit; a doctor / Dept Admin / Super Admin on any visit (the server decides: the PSR
// doctor or head, add_anc_vitals)
function _canUpdateVitals(v) {
  if (_ancNurseOnly()) return v.visit_date === todayLocalStr();
  const r = [getCurrentRole(), getCurrentSecondaryRole()];
  return r.includes('doctor') || r.includes('dept_admin') || r.includes('super_admin');
}
// the newest reading's value of a column, else the visit's own value (reading 1)
function _latest(v, col) {
  const r = _readings.find(x => x.anc_visit_id === v.id && x[col] !== null && x[col] !== undefined && x[col] !== '');
  return r ? r[col] : v[col];
}
function _latestBp(v) {
  const r = _readings.find(x => x.anc_visit_id === v.id && x.bp_systolic !== null && x.bp_systolic !== undefined);
  const src = r || v;
  return src.bp_systolic && src.bp_diastolic ? src.bp_systolic + '/' + src.bp_diastolic : '—';
}

let _patient      = null;
let _ancVisits     = [];
let _searchTimer   = null;
let _searchResults = [];

// ── Patient search ────────────────────────────────────────────────────────────
window.debounceSearch = function(val) {
  clearTimeout(_searchTimer);
  if (val.length < 2) { document.getElementById('search-results').style.display = 'none'; return; }
  _searchTimer = setTimeout(() => searchPatients(val), 300);
};

async function searchPatients(q) {
  const { data } = await supabase.from('patients')
    .select('id,name,phone,age,gender,abha_number')
    .eq('tenant_id', tenantId)
    .or(orIlike(['name', 'phone', 'abha_number'], q) || 'id.is.null')
    .limit(8);

  const el = document.getElementById('search-results');
  // A2d 408 (§870, owner 18 Dec): ANC is offered for female patients and 'O'; a male record is never offered (the server refuses it in 409a)
  const offered = (data || []).filter(p => genderCode(p.gender) !== 'M');
  if (!offered.length) {
    el.style.display = 'block';
    el.innerHTML = (data || []).length
      ? `<div style="padding:10px;font-size:13px;color:var(--text-muted)">No female patients found -- male patients are not offered for the antenatal register.</div>`
      : `<div style="padding:10px;font-size:13px;color:var(--text-muted)">No patients found</div>`;
    return;
  }
  _searchResults = offered;
  el.style.display = 'block';
  el.innerHTML = offered.map(p => `
    <div class="search-row-item" data-onclick="selectPatient" data-onclick-a0="${p.id}">
      <div>
        <div class="pt-name">${_esc(p.name)}</div>
        <div class="pt-meta">${_esc(p.phone || '—')} · Age ${_esc(p.age || '—')} · ${_esc((p.gender||'').charAt(0).toUpperCase())}</div>
      </div>
      <span style="font-size:11px;color:var(--text-muted)">${_esc(p.abha_number||'')}</span>
    </div>`).join('');
}

window.selectPatient = async function(id) {
  const p = _searchResults.find(x => x.id === id);
  if (!p) return;
  // A2d 408 (§870): a male record is refused with a reason (never an empty register); a record with no gender asks first
  const g = genderCode(p.gender);
  if (g === 'M') { _alert('error', 'The antenatal register is for female patients -- this patient is recorded as Male. If that is wrong, correct the patient\'s details first.'); return; }
  if (!g && !(await _askBlankGender(p))) return;
  _patient = p;
  document.getElementById('search-results').style.display = 'none';
  document.getElementById('pt-search').value = p.name;
  document.getElementById('bar-name').textContent = p.name;
  document.getElementById('bar-meta').textContent = `${p.phone||'—'} · Age ${p.age||'—'} · ${(p.gender||'').charAt(0).toUpperCase()}`;
  document.getElementById('patient-bar').classList.add('show');
  document.getElementById('new-visit-btn').disabled = false;
  document.getElementById('new-visit-btn').style.display = _ancNurseOnly() ? 'none' : '';   // §252: a nurse never creates an ANC visit
  await loadAncVisits();
  document.getElementById('garbha-card').style.display = '';
  loadGarbhaSessions();
};

window.clearPatient = function() {
  _patient = null;
  document.getElementById('pt-search').value = '';
  document.getElementById('patient-bar').classList.remove('show');
  document.getElementById('anc-stats').style.display = 'none';
  document.getElementById('anc-card').style.display = 'none';
  document.getElementById('risk-card').style.display = 'none';
  document.getElementById('garbha-card').style.display = 'none';
  document.getElementById('new-visit-btn').disabled = true;
};

// ── Load ANC visits ───────────────────────────────────────────────────────────
async function loadAncVisits() {
  const { data, error } = await supabase
    .from('anc_visits')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('patient_id', _patient.id)
    .order('visit_date');
  if (error) { _alert('error', safeErrorMessage(error, 'Could not load visits.')); return; }
  _ancVisits = data || [];
  // Session 407 (§272): the readings of this patient, newest first (the visit's own vitals stay reading 1)
  const rd = await supabase.from('anc_vitals')
    .select('id,anc_visit_id,recorded_at,weight,bp_systolic,bp_diastolic,pulse,temperature,edema,pallor,fhr,fetal_movements,haemoglobin,blood_sugar,urine_albumin,urine_sugar,profiles!recorded_by(full_name)')
    .eq('tenant_id', tenantId).eq('patient_id', _patient.id).order('recorded_at', { ascending: false });
  _readingsError = !!rd.error;
  _readings = rd.error ? [] : (rd.data || []);
  if (rd.error) _alert('error', 'Could not load the later vitals readings -- the table shows each visit\'s first reading only.');
  renderAncTable();
  updateStats();
}

function renderAncTable() {
  document.getElementById('anc-card').style.display = 'block';
  document.getElementById('anc-stats').style.display = 'block';
  const tbody = document.getElementById('anc-tbody');
  if (!_ancVisits.length) {
    tbody.innerHTML = `<tr><td colspan="14"><div class="empty-state"><div class="empty-icon">🤰</div><div class="empty-title">No ANC visits recorded</div><div class="empty-sub">Add the first antenatal visit</div></div></td></tr>`;
    return;
  }
  tbody.innerHTML = _ancVisits.map((v, i) => `
    <tr class="${v.risk_category === 'high' ? 'high-risk-row' : ''}">
      <td><strong>${i + 1}</strong></td>
      <td>${_fmtDate(v.visit_date)}</td>
      <td>${v.gestational_age || '—'}</td>
      <td>${_esc(_latest(v, 'weight') ?? '') || '—'}</td>
      <td>${_esc(_latestBp(v))}</td>
      <td>${_esc(_latest(v, 'pulse') ?? '') || '—'}</td>
      <td>${v.fundal_height || '—'}</td>
      <td>${_esc(_latest(v, 'fhr') ?? '') || '—'}</td>
      <td>${v.presentation || '—'}</td>
      <td style="font-weight:600;color:${_latest(v, 'haemoglobin') && _latest(v, 'haemoglobin') < 10 ? 'var(--red)' : 'inherit'}">${_esc(_latest(v, 'haemoglobin') ?? '') || '—'}</td>
      <td>${_esc(_latest(v, 'urine_albumin') || '—')} / ${_esc(_latest(v, 'urine_sugar') || '—')}</td>
      <td><span class="risk-badge risk-${v.risk_category||'normal'}">${_riskLabel(v.risk_category)}</span></td>
      <td>${v.next_visit_date ? _fmtDate(v.next_visit_date) : '—'}</td>
      <td class="no-print"><button class="btn btn-secondary btn-sm" data-onclick="viewVisit" data-onclick-a0="${v.id}">View</button>${
        _canUpdateVitals(v) ? ` <button class="btn btn-primary btn-sm" data-onclick="openVitalsModal" data-onclick-a0="${v.id}">Update vitals</button>` : ''}</td>
    </tr>`).join('');

  // Risk factors
  const riskVisits = _ancVisits.filter(v => v.risk_factors);
  if (riskVisits.length) {
    document.getElementById('risk-card').style.display = 'block';
    document.getElementById('risk-factors-body').innerHTML = riskVisits
      .map(v => `<div>📅 ${_fmtDate(v.visit_date)} — ${v.risk_factors}</div>`).join('');
  }
}

function updateStats() {
  const count = _ancVisits.length;
  const latest = count ? _ancVisits[count - 1] : null;
  const highRisk = _ancVisits.some(v => v.risk_category === 'high');
  const modRisk  = _ancVisits.some(v => v.risk_category === 'moderate');

  document.getElementById('stat-visits').textContent = count;
  document.getElementById('stat-poa').textContent = latest?.gestational_age || '—';
  document.getElementById('stat-edd').textContent = latest?.edd ? _fmtDate(latest.edd) : '—';
  const riskText = highRisk ? 'High Risk' : modRisk ? 'Moderate' : 'Normal';
  const riskClass = highRisk ? 'red' : modRisk ? 'gold' : '';
  document.getElementById('stat-risk').textContent = riskText;
  document.getElementById('stat-risk-card').className = 'stat-card ' + riskClass;

  const badge = document.getElementById('risk-badge');
  badge.textContent = riskText;
  badge.className = 'risk-badge risk-' + (highRisk ? 'high' : modRisk ? 'moderate' : 'normal');
}

// ── New visit modal ───────────────────────────────────────────────────────────
window.openVisitModal = function() {
  if (!_patient) return;
  if (_ancNurseOnly()) { _alert('error', 'A Prasuti & Stri Roga doctor opens the ANC visit; add the vitals to today\'s visit with "Update vitals".'); return; }
  _vitalsVisitId = null;
  document.getElementById('visit-modal-title').textContent = 'New ANC Visit';
  _showLastReading(null);   // A2d 408 (§872): only "Update vitals" shows the last reading
  document.getElementById('visit-save-btn').textContent = 'Save ANC Visit';
  ANC_VISIT_FIELDS.forEach(id => { document.getElementById(id).disabled = false; });
  document.getElementById('modal-pt-label').textContent = _patient.name + ' — Visit ' + (_ancVisits.length + 1);
  document.getElementById('v-date').value  = todayLocalStr();
  document.getElementById('v-visit-no').value = _ancVisits.length + 1;
  document.getElementById('risk-alert').classList.remove('show');
  const nurseOnly = _ancNurseOnly();
  document.getElementById('anc-nurse-note').hidden = !nurseOnly;
  Object.keys(ANC_DOCTOR_FIELDS).forEach(id => { const el = document.getElementById(id); if (el) el.disabled = nurseOnly; });
  document.getElementById('visit-overlay').style.display = 'flex';
};

window.closeVisitModal = function() {
  document.getElementById('visit-overlay').style.display = 'none';
  _vitalsVisitId = null;
};

// §252 / Session 407 (§272): "Update vitals" -- the same form, only the vitals / lab values editable, saved as a NEW reading
// (add_anc_vitals); the earlier readings are kept. A nurse: today's visit only.
window.openVitalsModal = function(id) {
  const v = _ancVisits.find(x => x.id === id);
  if (!v || !_patient) return;
  if (!_canUpdateVitals(v)) { _alert('error', 'A nurse adds vitals only to today\'s ANC visit.'); return; }
  _vitalsVisitId = v.id;
  document.getElementById('visit-modal-title').textContent = 'Update vitals';
  document.getElementById('visit-save-btn').textContent = 'Save reading';
  document.getElementById('modal-pt-label').textContent = _patient.name + ' — Visit ' + (v.visit_number || '') + ' · ' + _fmtDate(v.visit_date);
  document.getElementById('v-date').value = v.visit_date || '';
  document.getElementById('v-visit-no').value = v.visit_number || '';
  document.getElementById('v-poa').value = v.gestational_age || '';
  document.getElementById('v-remarks').value = v.remarks || '';
  Object.keys(ANC_VITALS_FIELDS).forEach(el => { const f = document.getElementById(el); if (f) f.value = ''; });   // a new reading starts empty
  _showLastReading(_lastReading());   // A2d 408 (§872): the last recorded values, as text above the empty boxes
  document.getElementById('risk-alert').classList.remove('show');
  document.getElementById('anc-nurse-note').hidden = false;
  Object.keys(ANC_DOCTOR_FIELDS).concat(ANC_VISIT_FIELDS).forEach(i => { const el = document.getElementById(i); if (el) el.disabled = true; });
  window.assessRisk();
  document.getElementById('visit-overlay').style.display = 'flex';
};

// A2d 408 (§870, owner 18 Dec: "asks before a blank record"): an in-page question (no confirm()), in the search results' place.
// Resolves true (Continue) / false (Cancel). The buttons are built here with their own listeners (no page-action names).
function _askBlankGender(p) {
  const el = document.getElementById('search-results');
  return new Promise(resolve => {
    const box = document.createElement('div');
    box.setAttribute('role', 'alertdialog');
    box.style.cssText = 'padding:12px;font-size:13px;color:var(--text-dark)';
    const msg = document.createElement('div');
    msg.style.marginBottom = '10px';
    msg.textContent = `${p.name || 'This patient'} has no gender recorded. The antenatal register is for female patients. Open it anyway?`;
    const yes = document.createElement('button');
    yes.type = 'button'; yes.className = 'btn btn-primary btn-sm'; yes.textContent = 'Continue';
    const no = document.createElement('button');
    no.type = 'button'; no.className = 'btn btn-secondary btn-sm'; no.textContent = 'Cancel'; no.style.marginLeft = '8px';
    const done = ok => { el.replaceChildren(); el.style.display = 'none'; resolve(ok); };
    yes.addEventListener('click', () => done(true));
    no.addEventListener('click', () => done(false));
    box.append(msg, yes, no);
    el.replaceChildren(box);
    el.style.display = 'block';
    no.focus();
  });
}

// A2d 408 (§872): the patient's newest reading -- a later "Update vitals" row (anc_vitals) or a visit's own first reading
// (anc_visits) -- with its time. Shown as text beside the form; the boxes stay empty so an old value is never saved as a new one.
const _LAST_PARTS = [['weight', 'Weight', ' kg'], ['bp', 'BP', ''], ['pulse', 'Pulse', ' bpm'], ['temperature', 'Temp', ' °F'],
  ['fhr', 'FHR', ' bpm'], ['haemoglobin', 'Hb', ' g/dL'], ['blood_sugar', 'Sugar', '']];
function _lastReading() {
  const rows = [
    ..._readings.map(r => ({ r, at: r.recorded_at, dateOnly: false })),
    ..._ancVisits.map(v => ({ r: v, at: v.visit_date, dateOnly: true })),
  ].filter(x => x.at && ['weight', 'bp_systolic', 'pulse', 'temperature', 'fhr', 'haemoglobin', 'blood_sugar'].some(k => x.r[k] != null && x.r[k] !== ''));
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return rows[0] || null;
}
function _showLastReading(last) {
  const box = document.getElementById('anc-last-reading');
  if (!box) return;
  if (!last) { box.hidden = true; box.textContent = ''; return; }
  const r = last.r;
  const val = k => k === 'bp' ? (r.bp_systolic != null && r.bp_diastolic != null ? `${r.bp_systolic}/${r.bp_diastolic} mmHg` : null)
    : (r[k] != null && r[k] !== '' ? String(r[k]) : null);
  const parts = _LAST_PARTS.map(([k, label, unit]) => { const v = val(k); return v == null ? null : `${label} ${v}${k === 'bp' ? '' : unit}`; }).filter(Boolean);
  const when = last.dateOnly ? fmtISTDate(last.at) : fmtISTDateTime(last.at, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  box.textContent = `Last recorded (${when}): ${parts.join(' · ')}. Enter today's measurements below -- the boxes start empty.`;
  box.hidden = false;
}

window.assessRisk = function() {
  const sys    = parseInt(document.getElementById('v-bp-sys').value) || 0;
  const dia    = parseInt(document.getElementById('v-bp-dia').value) || 0;
  const hb     = parseFloat(document.getElementById('v-hb').value) || 0;
  const fhr    = parseInt(document.getElementById('v-fhr').value) || 0;
  const albumin= document.getElementById('v-urine-albumin').value;
  const pallor = document.getElementById('v-pallor').value;

  const flags = [];
  if (sys >= 140 || dia >= 90) flags.push('BP ≥ 140/90 — PIH / Pre-eclampsia suspected');
  if (hb && hb < 7)    flags.push('Hb < 7 g/dL — Severe anaemia');
  else if (hb && hb < 10) flags.push('Hb < 10 g/dL — Anaemia present');
  if (fhr && (fhr < 110 || fhr > 160)) flags.push('FHR abnormal (' + fhr + ' bpm) — foetal distress?');
  if (['2+','3+'].includes(albumin)) flags.push('Proteinuria ' + albumin + ' — renal / PIH concern');
  if (['moderate','severe'].includes(pallor)) flags.push('Pallor ' + pallor + ' — anaemia workup needed');

  const alert = document.getElementById('risk-alert');
  if (flags.length) {
    alert.innerHTML = '<strong>⚠ Auto-detected risk factors:</strong><br>' + flags.join('<br>');
    alert.className = 'risk-alert high show';
    document.getElementById('v-risk').value = sys >= 140 || dia >= 90 || (hb && hb < 7) ? 'high' : 'moderate';
  } else {
    alert.classList.remove('show');
  }
};

window.saveVisit = async function() {
  if (!_patient) return;
  if (_vitalsVisitId) {
    // Session 407 (§272): ONE new reading (add_anc_vitals) with only the values entered; nothing earlier is overwritten
    const vitals = {};
    for (const [el, col] of Object.entries(ANC_VITALS_FIELDS)) {
      const raw = (document.getElementById(el)?.value ?? '').trim();
      if (raw === '') continue;
      if (ANC_NUMERIC[col]) {
        const n = Number(raw);
        if (!Number.isFinite(n)) { _alert('error', 'Enter a number for ' + col.replace(/_/g, ' ') + '.'); return; }
        vitals[col] = n;
      } else vitals[col] = raw;
    }
    if (!Object.keys(vitals).length) { _alert('error', 'Enter at least one value.'); return; }
    const { data, error } = await supabase.rpc('add_anc_vitals', { p_visit: _vitalsVisitId, p_vitals: vitals });
    if (error || !data?.id) { _alert('error', safeErrorMessage(error, 'The reading was not saved.')); return; }   // no false "saved" (353A)
    _alert('success', data.alerts > 0 ? 'Reading saved. BP ≥ 140/90 — the Prasuti & Stri Roga doctor has been alerted.' : 'Reading saved.');
    closeVisitModal();
    await loadAncVisits();
    return;
  }
  if (_ancNurseOnly()) { _alert('error', 'A Prasuti & Stri Roga doctor opens the ANC visit; add the vitals to today\'s visit with "Update vitals".'); return; }
  const payload = {
    tenant_id:       tenantId,
    patient_id:      _patient.id,
    doctor_id:       userId,
    visit_number:    parseInt(document.getElementById('v-visit-no').value) || (_ancVisits.length + 1),
    visit_date:      document.getElementById('v-date').value,
    gestational_age: document.getElementById('v-poa').value.trim() || null,
    weight:          parseFloat(document.getElementById('v-weight').value) || null,
    bp_systolic:     parseInt(document.getElementById('v-bp-sys').value) || null,
    bp_diastolic:    parseInt(document.getElementById('v-bp-dia').value) || null,
    pulse:           parseInt(document.getElementById('v-pulse').value) || null,
    temperature:     parseFloat(document.getElementById('v-temp').value) || null,
    edema:           document.getElementById('v-edema').value,
    pallor:          document.getElementById('v-pallor').value,
    fundal_height:   document.getElementById('v-fh').value.trim() || null,
    fhr:             parseInt(document.getElementById('v-fhr').value) || null,
    fetal_movements: document.getElementById('v-fetal-mov').value,
    presentation:    document.getElementById('v-presentation').value,
    lie:             document.getElementById('v-lie').value,
    engagement:      document.getElementById('v-engagement').value,
    haemoglobin:     parseFloat(document.getElementById('v-hb').value) || null,
    blood_sugar:     document.getElementById('v-bs').value.trim() || null,
    urine_albumin:   document.getElementById('v-urine-albumin').value,
    urine_sugar:     document.getElementById('v-urine-sugar').value,
    risk_category:   document.getElementById('v-risk').value,
    risk_factors:    document.getElementById('v-risk-factors').value.trim() || null,
    supplements:     document.getElementById('v-supplements').value,
    tt_status:       document.getElementById('v-tt').value,
    referral:        document.getElementById('v-referral').value.trim() || null,
    next_visit_date: document.getElementById('v-next-visit').value || null,
    remarks:         document.getElementById('v-remarks').value.trim() || null,
  };

  if (_ancNurseOnly()) {
    Object.values(ANC_DOCTOR_FIELDS).forEach(k => { delete payload[k]; });
    delete payload.doctor_id;
  }
  const { error } = await supabase.from('anc_visits').insert(payload);
  if (error) { _alert('error', safeErrorMessage(error, 'Could not save ANC visit.')); return; }
  _alert('success', 'ANC visit saved.');
  closeVisitModal();
  await loadAncVisits();
};

// ── View detail ───────────────────────────────────────────────────────────────
window.viewVisit = function(id) {
  const v = _ancVisits.find(x => x.id === id);
  if (!v) return;
  document.getElementById('detail-sub').textContent = 'Visit ' + v.visit_number + ' — ' + _fmtDate(v.visit_date);
  document.getElementById('detail-body').innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;font-size:13px">
      ${_row('Date', _fmtDate(v.visit_date))}
      ${_row('Gestational Age', v.gestational_age)}
      ${_row('Weight (kg)', v.weight)}
      ${_row('BP', v.bp_systolic ? v.bp_systolic+'/'+v.bp_diastolic+' mmHg' : '—')}
      ${_row('Pulse', v.pulse ? v.pulse+' bpm' : '—')}
      ${_row('Temperature', v.temperature ? v.temperature+'°F' : '—')}
      ${_row('Oedema', v.edema || '—')}
      ${_row('Pallor', v.pallor || '—')}
      ${_row('Fundal Height', v.fundal_height)}
      ${_row('FHR', v.fhr ? v.fhr+' bpm' : '—')}
      ${_row('Foetal Movements', v.fetal_movements)}
      ${_row('Presentation', v.presentation)}
      ${_row('Lie', v.lie)}
      ${_row('Engagement', v.engagement)}
      ${_row('Haemoglobin', v.haemoglobin ? v.haemoglobin+' g/dL' : '—')}
      ${_row('Blood Sugar', v.blood_sugar)}
      ${_row('Urine Albumin', v.urine_albumin)}
      ${_row('Urine Sugar', v.urine_sugar)}
      ${_row('Risk Category', _riskLabel(v.risk_category))}
      ${_row('Risk Factors', v.risk_factors)}
      ${_row('Supplements', v.supplements)}
      ${_row('TT Status', v.tt_status)}
      ${_row('Referral', v.referral)}
      ${_row('Next Visit', v.next_visit_date ? _fmtDate(v.next_visit_date) : '—')}
    </div>
    ${v.remarks ? `<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border)"><strong>Advice / Remarks:</strong><br><span style="white-space:pre-line">${_esc(v.remarks)}</span></div>` : ''}`;
  document.getElementById('detail-body').appendChild(_readingsBlock(v));
  document.getElementById('detail-overlay').style.display = 'flex';
};

// Session 407 (§272): the vitals readings of a visit, newest first; the visit's own vitals = reading 1. DOM nodes + textContent only.
function _readingLine(r) {
  const parts = [];
  if (r.bp_systolic) parts.push('BP ' + r.bp_systolic + '/' + r.bp_diastolic + ' mmHg' + (r.bp_systolic >= 140 || r.bp_diastolic >= 90 ? ' ⚠' : ''));
  if (r.weight) parts.push('Wt ' + r.weight + ' kg');
  if (r.pulse) parts.push('Pulse ' + r.pulse);
  if (r.temperature) parts.push('Temp ' + r.temperature + '°F');
  if (r.fhr) parts.push('FHR ' + r.fhr);
  if (r.haemoglobin) parts.push('Hb ' + r.haemoglobin + ' g/dL');
  if (r.blood_sugar) parts.push('Sugar ' + r.blood_sugar);
  if (r.edema) parts.push('Oedema ' + r.edema);
  if (r.pallor) parts.push('Pallor ' + r.pallor);
  if (r.fetal_movements) parts.push('Foetal mvts ' + r.fetal_movements);
  if (r.urine_albumin) parts.push('Urine alb ' + r.urine_albumin);
  if (r.urine_sugar) parts.push('Urine sugar ' + r.urine_sugar);
  return parts.join(' · ');
}
function _readingsBlock(v) {
  const box = document.createElement('div');
  box.style.cssText = 'margin-top:14px;padding-top:12px;border-top:1px solid var(--border);font-size:13px';
  const h = document.createElement('strong'); h.textContent = 'Vitals readings (newest first)'; box.appendChild(h);
  const add = (txt, style) => { const d = document.createElement('div'); d.textContent = txt; d.style.cssText = 'padding:4px 0' + (style || ''); box.appendChild(d); };
  if (_readingsError) add('Could not load the later readings.', ';color:var(--red)');
  const rows = _readings.filter(r => r.anc_visit_id === v.id);
  rows.forEach((r, i) => {
    const when = new Date(r.recorded_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    add('Reading ' + (rows.length - i + 1) + ' — ' + when + ' — ' + (_readingLine(r) || '—') + ' — by ' + (r.profiles?.full_name || '—'),
      r.bp_systolic >= 140 || r.bp_diastolic >= 90 ? ';color:var(--red);font-weight:600' : '');
  });
  const first = _readingLine(v);
  add('Reading 1 — recorded with the visit — ' + (first || 'no vitals'));
  return box;
}

// Register = letterhead + patient bar + stats + visits table only (css/print.css allowlist).
window.printRegister = function() {
  const $ = id => document.getElementById(id);
  if (!shown($('anc-card')).length) { _alert('info', 'Select a patient first — the register prints that patient’s ANC visits.'); return; }
  printDocument([docHeader('ANC Register', 'NCISM §18x — Antenatal Care'), ...shown($('patient-bar'), $('anc-stats'), $('anc-card'))],
    { title: `ANC Register — ${$('bar-name').textContent}`, size: 'A4-landscape' });
};
window.printAncVisit = function() {
  const $ = id => document.getElementById(id);
  printDocument([docHeader('ANC Visit Details', `${$('bar-name').textContent} · ${$('detail-sub').textContent}`), $('detail-body')],
    { title: `ANC Visit — ${$('bar-name').textContent}` });
};

// ── Helpers ───────────────────────────────────────────────────────────────────
// ── §21q Garbhasanskara Sessions ─────────────────────────────────────────────
let _garbhaSessions = [];
window.loadGarbhaSessions = async function() {
  const el = document.getElementById('garbha-list');
  if (!_patient) return;
  const { data, error } = await supabase
    .from('garbhasanskara_sessions')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('patient_id', _patient.id)
    .order('session_date', { ascending: false });
  if (error) {
    el.innerHTML = error.code === '42P01' ? '<em style="color:var(--text-muted)">Run session32_ncism_gaps.sql to activate this module.</em>' : safeErrorMessage(error, 'Could not load sessions.');
    return;
  }
  _garbhaSessions = data || [];
  if (!_garbhaSessions.length) { el.innerHTML = '<em style="color:var(--text-muted)">No Garbhasanskara sessions logged yet.</em>'; return; }
  const typeLabel = { yoga:'Yoga', music_therapy:'Music Therapy', mantra_therapy:'Mantra Therapy', meditation:'Meditation', counselling:'Counselling', other:'Other' };
  el.innerHTML = _garbhaSessions.map(s => `
    <div style="display:flex;align-items:center;gap:12px;padding:8px 0;border-bottom:1px solid #f0f4f2">
      <div style="font-weight:600;font-size:13px;min-width:90px">${s.session_date}</div>
      <span style="padding:2px 8px;border-radius:4px;background:#e8f5ee;color:var(--green-deep);font-size:11px;font-weight:600">${typeLabel[s.session_type]||_esc(s.session_type)}</span>
      <div style="font-size:12px;color:var(--text-muted)">${s.gestational_week ? 'Week '+s.gestational_week+' ·' : ''} ${s.duration_minutes||60} min ${s.notes ? '· '+_esc(s.notes) : ''}</div>
    </div>`).join('');
};

window.openGarbhaModal = function() { document.getElementById('garbha-modal').style.display = 'flex'; document.getElementById('gs-date').value = todayLocalStr(); };
window.closeGarbhaModal = function() { document.getElementById('garbha-modal').style.display = 'none'; };
window.saveGarbhaSession = async function() {
  const type = document.getElementById('gs-type').value;
  if (!type) { alert('Session type required'); return; }
  const { error } = await supabase.from('garbhasanskara_sessions').insert({
    tenant_id:        tenantId,
    patient_id:       _patient.id,
    session_date:     document.getElementById('gs-date').value,
    gestational_week: parseInt(document.getElementById('gs-week').value)||null,
    session_type:     type,
    duration_minutes: parseInt(document.getElementById('gs-duration').value)||60,
    notes:            document.getElementById('gs-notes').value.trim()||null,
    facilitator_id:   profile.id,
    attendance:       true,
  });
  if (error) { alert(safeErrorMessage(error, 'Could not save session.')); return; }
  closeGarbhaModal();
  loadGarbhaSessions();
};

function _row(label, value) {
  return `<div><span style="font-size:11px;color:var(--text-muted);display:block">${label}</span><span style="font-weight:500">${_esc(value || '—')}</span></div>`;
}
function _riskLabel(r) { return {normal:'Normal', moderate:'Moderate', high:'High Risk'}[r] || r || 'Normal'; }
function _fmtDate(d) { if (!d) return '—'; return new Date(d+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); } // ist-ok: local calendar date, same day everywhere
function _alert(type, msg) { notify(msg, type); }   // Session 323: shared top-layer notify()
