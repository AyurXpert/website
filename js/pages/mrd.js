import { supabase } from '../core/db/supabaseClient.js';
import { exitMoment, exitDateIST } from '../modules/ipd/ipdExit.js';   // Session 381 (§471)
import { getOpdWorkflow, screeningOpdId } from '../modules/opd/screeningOpd.js';   // Session 374B (B7)
import { requireAuth, hasModule, getCurrentProfile, getCurrentTenantId } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { escapeHtml as _esc } from '../utils/validators.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { safeErrorMessage } from '../utils/errors.js';
import { localDateStr, todayLocalStr, istMonthStr, istDateOf } from '../utils/dateUtils.js';
import { uhidOf } from '../utils/uhid.js';
import { notify } from '../components/notify.js';
import { canCorrectPatient, openCorrectPatientDetails } from '../modules/patient/correctPatientDetails.js';
import { loadNamasteByCodes, namasteParts } from '../utils/namasteLabel.js';
import { genderCode, genderLabel } from '../utils/gender.js';   // Session 371B
import { fetchAllRows } from '../utils/fetchAllRows.js';   // D2a (§745): report reads past the API row cap
import { isNonDiseaseCode, NON_DISEASE_LABEL } from '../config/healthyVisit.js';   // Session 807 (TODO §807)
import { loadReleasedWithoutSummary, releasedWithoutSummaryTag } from '../modules/ipd/summaryFlag.js';   // Session 409h (U3)

const ALLOWED = ['super_admin','dept_admin','mrd_staff'];
await requireAuth(ALLOWED);
if (!hasModule('mrd')) { window.location.replace('admin.html'); }

const profile  = getCurrentProfile();
const tenantId = getCurrentTenantId();
const _ctx     = { tenantId, userId: profile?.id, userName: profile?.full_name };

initNavbar();
wireDelegatedEvents();

// ── State ────────────────────────────────────────────────
let _ipdData = [];
let _diagData = [];
let _searchTimer;

// ── Tab switch ────────────────────────────────────────────
window.switchTab = function(id) {
  document.querySelectorAll('.tab-btn').forEach((b,i) =>
    b.classList.toggle('active', ['records','stats','diagnosis','ipd','audit'][i] === id));
  document.querySelectorAll('.tab-pane').forEach(p =>
    p.classList.toggle('active', p.id === 'tab-' + id));
};

// ── KPIs ──────────────────────────────────────────────────
async function loadKPIs() {
  const thisMonth = istMonthStr();
  // Session 374B (plan B7): Screening OPD visits are not OPD visits (Screening + the specialty visit = one patient, counted once)
  const scrOpd = screeningOpdId(await getOpdWorkflow(supabase));
  let visQ = supabase.from('visits').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId);
  if (scrOpd) visQ = visQ.neq('opd_id', scrOpd);
  const [
    { count: patCount },
    { count: visCount },
    { count: newCount },
    { count: ipdCount },
    { count: codedCount },
  ] = await Promise.all([
    supabase.from('patients').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId),
    visQ,
    supabase.from('patients').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId).gte('created_at',thisMonth+'-01'),
    supabase.from('ipd_admissions').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId),
    supabase.from('consultation_notes').select('id',{count:'exact',head:true}).eq('tenant_id',tenantId).not('diagnosis_namc_code','is',null),
  ]);
  document.getElementById('k-patients').textContent = patCount || 0;
  document.getElementById('k-visits').textContent   = visCount || 0;
  document.getElementById('k-visits-sub').textContent = scrOpd ? 'all time · Screening visits not counted' : 'all time';
  document.getElementById('k-new').textContent      = newCount || 0;
  document.getElementById('k-ipd').textContent      = ipdCount || 0;
  document.getElementById('k-coded').textContent    = codedCount || 0;
}

// ── Patient Records — search ──────────────────────────────
window.searchPatients = function() {
  clearTimeout(_searchTimer);
  _searchTimer = setTimeout(_doPatientSearch, 300);
};

async function _doPatientSearch() {
  const q = document.getElementById('rec-search').value.trim();
  const resultsEl = document.getElementById('rec-results');
  const fileEl    = document.getElementById('rec-file');
  fileEl.style.display = 'none';
  if (q.length < 3) { resultsEl.innerHTML = ''; return; }

  const isPhone = /^\d{7,}$/.test(q);
  const isUHID  = /^AYX[\s\-\/]*\d/i.test(q) || /^[A-Z][A-Z0-9]{1,4}\s*\/\s*\d/i.test(q);   // Session 379a: any organisation's prefix

  let query = supabase.from('patients')
    .select('id,uhid,name,phone,age,gender,date_of_birth,blood_group,prakriti_data,prakriti_assessed_at,created_at')
    .eq('tenant_id', tenantId);

  if (isPhone)     query = query.eq('phone', q);
  else if (isUHID) {
    // Session 321: resolve the stored UHID server-side (tenant from the signed-in user; case/
    // space/slash-tolerant), then load the same fields as the name/phone search.
    const { data: hits, error: uErr } = await supabase.rpc('find_patient_by_uhid', { p_uhid: q });
    if (uErr) { _toast(safeErrorMessage(uErr, 'Could not search patients.'),'error'); return; }
    if (!hits?.length) { resultsEl.innerHTML = '<div class="empty">No patients found</div>'; return; }
    query = query.in('id', hits.map(h => h.id));
  }
  else             query = query.ilike('name', `%${q}%`);

  const { data, error } = await query.limit(10);
  if (error) { _toast(safeErrorMessage(error, 'Could not search patients.'),'error'); return; }
  if (!data?.length) { resultsEl.innerHTML = '<div class="empty">No patients found</div>'; return; }

  resultsEl.innerHTML = `<div class="search-results">${
    data.map(p => `<div class="sr-item" data-onclick="openPatientFile" data-onclick-a0="${p.id}">
      <div class="sr-name">${_esc(p.name)}</div>
      <div class="sr-meta">
        UHID: ${_esc(uhidOf(p))} &nbsp;·&nbsp;
        ${_esc(p.phone||'No phone')} &nbsp;·&nbsp;
        ${p.age ? p.age+'y' : ''} ${_esc(genderLabel(p.gender, ''))} &nbsp;·&nbsp;
        ${p.prakriti_data?.result ? '🌿 '+_esc(p.prakriti_data.result) : 'Prakriti not assessed'}
      </div>
    </div>`).join('')
  }</div>`;
}

window.openPatientFile = async function(patientId) {
  document.getElementById('rec-results').innerHTML = '';
  const fileEl = document.getElementById('rec-file');
  fileEl.style.display = '';
  fileEl.innerHTML = '<div class="empty">Loading patient file…</div>';

  const [
    { data: pat },
    { data: visits },
    { data: bills },
    { data: ipd },
  ] = await Promise.all([
    supabase.from('patients').select('*').eq('id', patientId).single(),
    supabase.from('visits').select('id,created_at,status,chief_complaint,opds(name),profiles!doctor_id(full_name)').eq('patient_id',patientId).order('created_at',{ascending:false}),
    supabase.from('bills').select('id,created_at,final_amount,status,payment_mode').eq('patient_id',patientId).eq('tenant_id',tenantId).order('created_at',{ascending:false}),
    supabase.from('ipd_admissions').select('id,admission_date,discharged_at,charges_locked_at,status,disposition,diagnosis_primary,departments(name),ipd_exit_records(exit_at)').eq('patient_id',patientId).order('admission_date',{ascending:false}),
  ]);

  const initials = (pat.name||'?').split(' ').map(w=>w[0]).slice(0,2).join('').toUpperCase();
  const joined   = _fmtD(istDateOf(pat.created_at));
  const totalBilled = (bills||[]).reduce((s,b)=>s+(parseFloat(b.final_amount)||0),0);

  fileEl.innerHTML = `
    <div class="pf-header">
      <div class="pf-avatar">${_esc(initials)}</div>
      <div style="flex:1">
        <div class="pf-name">${_esc(pat.name)}</div>
        <div class="pf-sub">UHID: ${_esc(uhidOf(pat))} &nbsp;·&nbsp; Registered: ${joined}</div>
        ${canCorrectPatient(profile, pat) ? `<button type="button" class="cpd-open-btn" style="margin-top:8px" data-onclick="openCorrectPatient" data-onclick-a0="${pat.id}">✎ Correct patient details</button>` : ''}
      </div>
      <div style="text-align:right">
        <div style="font-size:20px;font-weight:700;font-family:'Cormorant Garamond',serif">${(visits||[]).length}</div>
        <div style="font-size:11px;opacity:.8">Total Visits</div>
      </div>
    </div>
    <div class="pf-body">
      <div class="pf-demog">
        <div class="pf-demog-item">Age: <span>${pat.age||'—'}</span></div>
        <div class="pf-demog-item">Gender: <span>${_esc(genderLabel(pat.gender))}</span></div>
        <div class="pf-demog-item">DOB: <span>${pat.date_of_birth||'—'}</span></div>
        <div class="pf-demog-item">Blood Group: <span>${_esc(pat.blood_group||'—')}</span></div>
        <div class="pf-demog-item">Phone: <span>${_esc(pat.phone||'—')}</span></div>
        <div class="pf-demog-item">ABHA: <span>${_esc(pat.abha_number||'—')}</span></div>
        <div class="pf-demog-item">Prakriti: <span>${_esc(pat.prakriti_data?.result||'Not assessed')}</span></div>
        <div class="pf-demog-item">Total Billed: <span>₹${_n(totalBilled)}</span></div>
      </div>

      <div class="pf-cols">
        <!-- Visit timeline -->
        <div>
          <div class="pf-section-label">Visit History (${(visits||[]).length})</div>
          <div class="visit-list" id="vlist-${patientId}">
            ${(visits||[]).map(v => `
              <div class="visit-item" data-onclick="loadVisitDetail" data-onclick-a0="${v.id}" data-onclick-a1="${patientId}" data-onclick-a2="@this">
                <div class="vi-top">
                  <div class="vi-date">${_fmtD(istDateOf(v.created_at))}</div>
                  <span class="badge b-${v.status}" style="font-size:10px">${_esc(v.status)}</span>
                </div>
                <div class="vi-opd">${_esc(v.opds?.name||'OPD')} · ${_esc(v.profiles?.full_name||'—')}</div>
                ${v.chief_complaint ? `<div class="vi-complaint">"${_esc(v.chief_complaint.slice(0,80))}${v.chief_complaint.length>80?'…':''}"</div>` : ''}
              </div>`).join('') || '<div class="empty">No visits recorded</div>'}
          </div>
        </div>

        <!-- Visit detail + IPD summary -->
        <div>
          <div class="pf-section-label">Visit Details</div>
          <div id="visit-detail-${patientId}" style="color:var(--text-muted);font-size:12px;padding:8px 0">
            Select a visit from the list to view clinical details.
          </div>

          ${(ipd||[]).length ? `
            <div class="pf-section-label">IPD Admissions (${ipd.length})</div>
            ${ipd.map(a => `<div style="border:1px solid var(--border);border-radius:6px;padding:10px 12px;margin-bottom:6px;font-size:12px">
              <div style="display:flex;justify-content:space-between;margin-bottom:4px">
                <strong>${_esc(a.departments?.name||'IPD')}</strong>
                ${_ipdBadge(a)}
              </div>
              <div style="color:var(--text-muted)">Admitted: ${_fmtD(a.admission_date)} ${exitMoment(a) ? '→ Discharged: '+_fmtD(exitDateIST(a)) : '(current)'}</div>
              ${a.diagnosis_primary ? `<div style="margin-top:3px;color:var(--text-dark)">${_esc(a.diagnosis_primary)}</div>` : ''}
            </div>`).join('')}
          ` : ''}
        </div>
      </div>
    </div>`;
};

// Session 353C (TODO §216, D11): "Correct patient details" -- MRD / the Super Admin, with a reason, audited (patient_change_log)
window.openCorrectPatient = async function(patientId) {
  const { data: row, error } = await supabase.from('patients')
    .select('id, uhid, name, phone, gender, date_of_birth, age, blood_group, address, address_line, address_town, address_district, address_state, address_pin, no_mobile, no_mobile_reason, has_allergies, abha_number, created_at')
    .eq('id', patientId).eq('tenant_id', tenantId).single();
  if (error || !row) { _toast(safeErrorMessage(error, 'Could not load the patient.'), 'error'); return; }
  openCorrectPatientDetails({ supabase, patient: row, uhidText: uhidOf(row), notify, onSaved: () => window.openPatientFile(patientId) });
};

window.loadVisitDetail = async function(visitId, patientId, el) {
  document.querySelectorAll('.visit-item').forEach(i => i.classList.remove('active'));
  el.classList.add('active');
  const detailEl = document.getElementById('visit-detail-' + patientId);
  detailEl.innerHTML = '<div style="font-size:12px;color:var(--text-muted)">Loading…</div>';

  const { data: cn } = await supabase
    .from('consultation_notes')
    .select('diagnosis_namc_label,diagnosis_namc_code,diagnosis_icd10_label,diagnosis_icd10_code,clinical_notes,ayurveda_diagnosis')
    .eq('visit_id', visitId).maybeSingle();

  const { data: rxItems } = await supabase
    .from('prescription_items')
    .select('medicine_name,dosage,frequency,duration')
    .eq('prescription_id', (
      await supabase.from('prescriptions').select('id').eq('visit_id',visitId).maybeSingle()
    ).data?.id || '00000000-0000-0000-0000-000000000000');

  // A2a §840: the NAMASTE name by code (Devanagari · readable (code), English below); the stored label only if the code is unknown
  let _namc = { text: cn?.diagnosis_namc_label ? `${cn.diagnosis_namc_label}${cn.diagnosis_namc_code ? ` (${cn.diagnosis_namc_code})` : ''}` : (cn?.diagnosis_namc_code || ''), english: '' };
  if (cn?.diagnosis_namc_code) {
    try { const r = (await loadNamasteByCodes(supabase, [cn.diagnosis_namc_code])).get(cn.diagnosis_namc_code); if (r) _namc = namasteParts(r, cn.diagnosis_namc_code); }
    catch { /* the stored label stays */ }
  }
  detailEl.innerHTML = `<div class="vd-panel">
    ${cn?.diagnosis_namc_label || cn?.diagnosis_namc_code ? `
      <div class="vd-row"><div class="vd-label">NAMC Diagnosis:</div><div class="vd-val"><strong>${_esc(_namc.text)}</strong>${_namc.english ? `<div style="font-size:11px;color:var(--text-muted)">${_esc(_namc.english)}</div>` : ''}</div></div>` : ''}
    ${cn?.diagnosis_icd10_label ? `
      <div class="vd-row"><div class="vd-label">ICD-10:</div><div class="vd-val">${_esc(cn.diagnosis_icd10_label)} <span style="color:var(--text-muted)">(${_esc(cn.diagnosis_icd10_code||'')})</span></div></div>` : ''}
    ${cn?.ayurveda_diagnosis ? `
      <div class="vd-row"><div class="vd-label">Ayurveda Dx:</div><div class="vd-val">${_esc(cn.ayurveda_diagnosis === cn.diagnosis_namc_label && _namc.text ? _namc.text : cn.ayurveda_diagnosis)}</div></div>` : ''}
    ${cn?.clinical_notes ? `
      <div class="vd-row"><div class="vd-label">Clinical Notes:</div><div class="vd-val" style="white-space:pre-wrap">${_esc(cn.clinical_notes.slice(0,300))}${cn.clinical_notes.length>300?'…':''}</div></div>` : ''}
    ${rxItems?.length ? `
      <div style="margin-top:8px;font-size:11px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px">Prescription (${rxItems.length} medicines)</div>
      ${rxItems.map(r => `<div style="font-size:12px;padding:3px 0;border-bottom:1px solid var(--border)">
        <strong>${_esc(r.medicine_name)}</strong> · ${_esc(r.dosage||'')} ${_esc(r.frequency||'')} ${r.duration ? '× '+_esc(r.duration) : ''}
      </div>`).join('')}` : ''}
    ${!cn && !rxItems?.length ? '<div style="color:var(--text-muted);font-size:12px">No clinical notes recorded for this visit.</div>' : ''}
  </div>`;
};

// ── Statistics ────────────────────────────────────────────
window.loadStats = async function() {
  const period = document.getElementById('stat-period').value;
  const { from } = _periodDates(period);

  const [
    { data: allVisitRows },
    { data: patRows },
    wf,
  ] = await Promise.all([
    fetchAllRows(() => supabase.from('visits').select('id,created_at,opd_id,opds(name),is_new_patient')
      .eq('tenant_id',tenantId).gte('created_at', from+'T00:00:00+05:30')),
    fetchAllRows(() => supabase.from('patients').select('id,age,gender,created_at')
      .eq('tenant_id',tenantId).gte('created_at', from+'T00:00:00+05:30')),
    getOpdWorkflow(supabase),
  ]);
  // Session 374B (plan B7): Screening OPD visits are left out of the OPD figures and shown on their own line
  const scrOpd = screeningOpdId(wf);
  const visitRows = (allVisitRows || []).filter(v => !scrOpd || v.opd_id !== scrOpd);
  const screenedN = (allVisitRows || []).length - visitRows.length;

  // OPD breakdown
  const opdCounts = {};
  (visitRows||[]).forEach(v => {
    const name = v.opds?.name || 'Unknown OPD';
    opdCounts[name] = (opdCounts[name]||0) + 1;
  });
  const opdSorted = Object.entries(opdCounts).sort((a,b)=>b[1]-a[1]).slice(0,10);
  const maxOpd = opdSorted[0]?.[1] || 1;
  document.getElementById('stat-opd-chart').innerHTML = opdSorted.map(([name,cnt]) =>
    `<div class="bar-row">
      <div class="bar-label" title="${_esc(name)}">${_esc(name)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.round(cnt/maxOpd*100)}%"></div></div>
      <div class="bar-count">${cnt}</div>
    </div>`).join('') || '<div class="empty">No data</div>';
  if (screenedN) {   // DOM nodes, no HTML string
    const row = document.createElement('div'); row.className = 'bar-row'; row.style.color = 'var(--text-muted)';
    const l = document.createElement('div'); l.className = 'bar-label'; l.textContent = 'Screened';
    const t = document.createElement('div'); t.className = 'bar-track'; t.style.cssText = 'background:none;font-size:11px'; t.textContent = 'at the Screening OPD — not counted as OPD visits';
    const c = document.createElement('div'); c.className = 'bar-count'; c.textContent = String(screenedN);
    row.append(l, t, c); document.getElementById('stat-opd-chart').append(row);
  }

  // New vs return
  const newV  = (visitRows||[]).filter(v=>v.is_new_patient).length;
  const retV  = (visitRows||[]).length - newV;
  const total = (visitRows||[]).length || 1;
  document.getElementById('stat-new-return').innerHTML = `
    <div style="display:flex;gap:20px;margin-bottom:12px">
      <div style="flex:1;text-align:center;padding:14px;background:var(--green-light);border-radius:8px">
        <div style="font-family:'Cormorant Garamond',serif;font-size:28px;font-weight:700;color:var(--green-deep)">${newV}</div>
        <div style="font-size:11px;color:var(--text-muted)">New Patients</div>
      </div>
      <div style="flex:1;text-align:center;padding:14px;background:var(--gold-light);border-radius:8px">
        <div style="font-family:'Cormorant Garamond',serif;font-size:28px;font-weight:700;color:var(--gold)">${retV}</div>
        <div style="font-size:11px;color:var(--text-muted)">Return Visits</div>
      </div>
    </div>
    <div class="bar-row">
      <div class="bar-label">New</div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.round(newV/total*100)}%"></div></div>
      <div class="bar-count">${Math.round(newV/total*100)}%</div>
    </div>
    <div class="bar-row">
      <div class="bar-label">Return</div>
      <div class="bar-track"><div class="bar-fill gold" style="width:${Math.round(retV/total*100)}%"></div></div>
      <div class="bar-count">${Math.round(retV/total*100)}%</div>
    </div>`;

  // Gender
  // Session 371B (D1a 4): both spellings counted ('male' / 'M' ...) -- the old map silently dropped 'male' / 'female' and counted a
  // missing gender as Other
  const gMap = {M:0,F:0,O:0,NR:0};
  (patRows||[]).forEach(p => { gMap[genderCode(p.gender) || 'NR']++; });
  const maxG = Math.max(...Object.values(gMap)) || 1;
  document.getElementById('stat-gender-chart').innerHTML = [
    ['Male (M)', gMap.M], ['Female (F)', gMap.F], ['Other', gMap.O], ['Not recorded', gMap.NR]
  ].map(([l,c]) => `<div class="bar-row">
    <div class="bar-label">${l}</div>
    <div class="bar-track"><div class="bar-fill" style="width:${Math.round(c/maxG*100)}%"></div></div>
    <div class="bar-count">${c}</div>
  </div>`).join('');

  // Age groups
  const ageGroups = {'0-12':0,'13-17':0,'18-30':0,'31-45':0,'46-60':0,'61+':0};
  (patRows||[]).forEach(p => {
    const a = parseInt(p.age)||0;
    if (a<=12) ageGroups['0-12']++;
    else if (a<=17) ageGroups['13-17']++;
    else if (a<=30) ageGroups['18-30']++;
    else if (a<=45) ageGroups['31-45']++;
    else if (a<=60) ageGroups['46-60']++;
    else ageGroups['61+']++;
  });
  const maxA = Math.max(...Object.values(ageGroups)) || 1;
  document.getElementById('stat-age-chart').innerHTML = Object.entries(ageGroups).map(([l,c]) =>
    `<div class="bar-row">
      <div class="bar-label">${l} years</div>
      <div class="bar-track"><div class="bar-fill gold" style="width:${Math.round(c/maxA*100)}%"></div></div>
      <div class="bar-count">${c}</div>
    </div>`).join('');

  // Monthly trend (last 6 months)
  const monthMap = {};
  (visitRows||[]).forEach(v => {
    const m = v.created_at?.slice(0,7);
    if (m) monthMap[m] = (monthMap[m]||0)+1;
  });
  const months = Object.keys(monthMap).sort().slice(-6);
  const maxM = Math.max(...months.map(m=>monthMap[m])) || 1;
  document.getElementById('stat-trend-chart').innerHTML = months.map(m =>
    `<div class="bar-row">
      <div class="bar-label">${new Date(m+'-01').toLocaleDateString('en-IN',{month:'short',year:'numeric',timeZone:'UTC'})}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.round(monthMap[m]/maxM*100)}%"></div></div>
      <div class="bar-count">${monthMap[m]}</div>
    </div>`).join('') || '<div class="empty">No visit data in this period</div>';
};

window.exportStatsCSV = function() { _toast('Use browser Print to save the statistics view', 'success'); };

// ── Diagnosis burden ──────────────────────────────────────
window.loadDiagnosis = async function() {
  const period  = document.getElementById('diag-period').value;
  const coding  = document.getElementById('diag-coding').value;
  const { from } = _periodDates(period);
  document.getElementById('diag-period-lbl').textContent = period === 'all' ? 'All time' : 'From ' + _fmtD(from);

  const labelCol = coding === 'namc' ? 'diagnosis_namc_label' : 'diagnosis_icd10_label';
  const codeCol  = coding === 'namc' ? 'diagnosis_namc_code'  : 'diagnosis_icd10_code';

  const { data, error } = await fetchAllRows(() => supabase
    .from('consultation_notes')
    .select(`${labelCol},${codeCol}`)
    .eq('tenant_id', tenantId)
    .not(labelCol, 'is', null)
    .gte('created_at', from + 'T00:00:00+05:30'));

  if (error) { _toast(safeErrorMessage(error, 'Could not load records.'),'error'); return; }

  // Session 807 (TODO §807, owner 12 Dec 2026): a check-up / counselling / normal-state code (ICD-10 Z, NAMASTE VA-VH) is never ranked
  // as a diagnosis -- per CODE of the chosen coding, so a visit's disease code still counts in its own coding
  const countMap = {};
  let nonDisease = 0;
  (data||[]).forEach(r => {
    const label = r[labelCol];
    const code  = r[codeCol] || '';
    if (!label) return;
    if (isNonDiseaseCode(coding === 'namc' ? 'namc' : 'icd10', code)) { nonDisease++; return; }
    // A2a §840: NAMASTE groups BY CODE (older rows stored the raw term as the label, newer ones the readable one)
    const key = coding === 'namc' && code ? code : label + '||' + code;
    if (!countMap[key]) countMap[key] = { label, code, count: 0, english: '' };
    countMap[key].count++;
  });

  _diagData = Object.values(countMap).sort((a,b)=>b.count-a.count);
  // A2a §840 (owner decision 14): every NAMASTE name in Devanagari + readable letters (code), the English meaning below -- from
  // namaste_codes by code, never the stored label
  if (coding === 'namc') {
    try {
      const byCode = await loadNamasteByCodes(supabase, _diagData.map(d => d.code));
      _diagData.forEach(d => { const r = byCode.get(d.code); if (r) { const pp = namasteParts(r, d.code); d.label = pp.text; d.english = pp.english; } });
    } catch (e) { _toast(safeErrorMessage(e, 'The NAMASTE names could not be loaded — codes are shown as stored.'), 'error'); }
  }
  document.getElementById('diag-nondisease').textContent = `${NON_DISEASE_LABEL}: ${nonDisease} (not counted as diagnoses)`;
  const total = _diagData.reduce((s,d)=>s+d.count, 0) || 1;
  const maxC  = _diagData[0]?.count || 1;

  document.getElementById('diag-chart').innerHTML = _diagData.slice(0,15).map(d =>
    `<div class="bar-row">
      <div class="bar-label" title="${_esc(d.label + (d.english ? ' — ' + d.english : ''))}">${_esc(d.label)}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.round(d.count/maxC*100)}%"></div></div>
      <div class="bar-count">${d.count}</div>
    </div>`).join('') || '<div class="empty">No coded diagnoses found in this period. Diagnoses are coded in doctor.html using NAMASTE dual-coding.</div>';

  document.getElementById('diag-tbody').innerHTML = _diagData.map((d,i) =>
    `<tr>
      <td style="color:var(--text-muted)">${i+1}</td>
      <td style="font-weight:${i<3?'600':'400'}">${_esc(d.label)}${d.english ? `<div style="font-size:11px;font-weight:400;color:var(--text-muted)">${_esc(d.english)}</div>` : ''}</td>
      <td style="font-size:11px;color:var(--text-muted)">${_esc(d.code)}</td>
      <td style="font-weight:600;color:var(--green-deep)">${d.count}</td>
      <td>${Math.round(d.count/total*100)}%</td>
    </tr>`).join('') || '<tr><td colspan="5" class="empty">No data</td></tr>';
};

window.exportDiagCSV = function() {
  _csvDownload(_diagData.map(d => ({ Diagnosis: d.label, 'English meaning': d.english || '', Code: d.code, Cases: d.count })), 'diagnosis_burden');
};

// ── IPD Registry ──────────────────────────────────────────
// Session 114 -- lifecycle status and disposition (reason) are now split.
// A closed admission's status is always 'discharged' regardless of why --
// the real reason (lama/transferred/deceased/discharged) lives in
// disposition. "Admitted" now covers both admitted and clinically_discharged
// (patient hasn't physically left the ward yet at the latter stage).
const IPD_STAGE_LABELS = {
  clinically_discharged: 'Admitted (Discharge Ordered)',
  charges_locked:        'Charges Locked',
  bill_generated:        'Bill Generated',
  paid_cleared:          'Paid — Awaiting Release',
};
function _ipdBadge(a) {
  if (['admitted','clinically_discharged'].includes(a.status)) {
    return `<span class="badge b-admitted">${_esc(IPD_STAGE_LABELS[a.status] || 'Admitted')}</span>`;
  }
  if (a.status !== 'discharged') {
    // charges_locked / bill_generated / paid_cleared -- bed already vacated,
    // billing/payment in progress, MRD hasn't released the record yet.
    // Session 381 (owner, rehearsal step 6): a LAMA / transfer / death shows its exit type next to the stage
    const exitLabel = { lama: 'LAMA', transferred: 'Transferred', deceased: 'Deceased' }[a.disposition];
    if (exitLabel) return `<span class="badge b-${a.disposition}">${_esc((IPD_STAGE_LABELS[a.status] || a.status) + ' · ' + exitLabel)}</span>`;
    return `<span class="badge b-inprogress">${_esc(IPD_STAGE_LABELS[a.status] || a.status)}</span>`;
  }
  const key = a.disposition || 'discharged';
  const cls = { discharged:'b-discharged', lama:'b-lama', transferred:'b-transferred', deceased:'b-deceased' }[key] || 'b-discharged';
  const label = { discharged:'Discharged', lama:'LAMA', transferred:'Transferred', deceased:'Deceased' }[key] || key;
  return `<span class="badge ${cls}">${_esc(label)}</span>`;
}

async function loadIPD() {
  const { data, error } = await supabase
    .from('ipd_admissions')
    .select('id,admission_date,admitted_at,discharged_at,charges_locked_at,status,disposition,diagnosis_primary,discharge_diagnosis_ayurveda,discharge_bill_id,patients(name,age,gender),departments(name),profiles!admitting_doctor_id(full_name),ipd_exit_records(exit_at)')
    .eq('tenant_id', tenantId)
    .order('admission_date', { ascending: false });
  if (error) { document.getElementById('ipd-tbody').innerHTML = '<tr><td colspan="10" class="empty">IPD module not available</td></tr>'; return; }
  _ipdData = data || [];
  await _loadForcedMarks(_ipdData.map(a => a.id));
  _dsFlag = await loadReleasedWithoutSummary(supabase, _ipdData);   // Session 409h (U3): released without a signed summary
  filterIPD();
}

window.filterIPD = function() {
  const q      = document.getElementById('ipd-search').value.toLowerCase();
  const status = document.getElementById('ipd-status').value;
  const month  = document.getElementById('ipd-month').value;
  const filtered = _ipdData.filter(a => {
    if (q && !a.patients?.name?.toLowerCase().includes(q)) return false;
    if (month && !a.admission_date?.startsWith(month)) return false;
    if (!status) return true;
    if (status === 'admitted')        return ['admitted','clinically_discharged'].includes(a.status);
    if (status === 'pending_release') return a.status === 'paid_cleared';
    if (status === 'discharged')      return a.status === 'discharged' && (a.disposition || 'discharged') === 'discharged';
    return a.disposition === status; // 'lama' / 'transferred'
  });
  document.getElementById('ipd-count-lbl').textContent = `${filtered.length} records`;
  const tbody = document.getElementById('ipd-tbody');
  tbody.innerHTML = filtered.map(a => {
    const admDate  = a.admission_date || istDateOf(a.admitted_at);
    // charges_locked_at -- the real bed-vacate moment -- not discharged_at
    // (now stamped at MRD's final release, which can trail actual ward
    // departure by hours or days).
    // Session 381 (§471): a LAMA / transfer / death uses the exit time entered (ipd_exit_records)
    const exitDate = exitDateIST(a) || null;
    const los = admDate && exitDate
      ? Math.max(1, Math.round((new Date(exitDate)-new Date(admDate))/86400000))
      : (['admitted','clinically_discharged'].includes(a.status) ? Math.round((new Date()-new Date(admDate))/86400000)+' (ongoing)' : '—');
    return `<tr>
      <td style="font-size:12px;white-space:nowrap">${_fmtD(admDate)}</td>
      <td style="font-weight:500">${_esc(a.patients?.name||'—')}</td>
      <td style="font-size:12px">${a.patients?.age||'—'}y ${_esc(genderLabel(a.patients?.gender, ''))}</td>
      <td style="font-size:12px">${_esc(a.departments?.name||'—')}</td>
      <td style="font-size:12px">${_esc(a.profiles?.full_name||'—')}</td>
      <td style="font-size:12px;max-width:180px;word-break:break-word">${_esc(a.diagnosis_primary||'—')}</td>
      <td style="font-size:12px">${exitDate ? _fmtD(exitDate) : '—'}</td>
      <td style="text-align:center;font-weight:500">${los}</td>
      <td>${_ipdBadge(a)}${_forcedTag(a.id)}${releasedWithoutSummaryTag(_dsFlag, a.id, 'badge b-forced')}</td>
      <td>${a.status === 'paid_cleared' || (_isExit(a) && a.status === 'bill_generated')
        ? `<button class="btn-sm btn-green" data-onclick="releaseIpdRecord" data-onclick-a0="${a.id}" style="min-height:44px">Release</button>`
        : '—'}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="10" class="empty">No IPD admissions found</td></tr>';
};

// Session 394 (§705, D1-D4, D12): the release is made only by the server (release_ipd_record): MRD or the active Super Admin; from
// "Paid — Awaiting Release" with a diagnosis in the summary; a LAMA / transfer / death whose bill is not paid only with a reason
// ("balance due", the billing staff are told). The page only opens the panel; every rule is the server's. No browser confirm dialog.
function _isExit(a) { return ['lama', 'transferred', 'deceased'].includes(a?.disposition); }
let _relAdmId = null;
window.releaseIpdRecord = function(admId) {
  const adm = _ipdData.find(a => a.id === admId);
  if (!adm) return;
  _relAdmId = admId;
  const due = adm.status === 'bill_generated';
  document.getElementById('rel-text').textContent =
    `${adm.patients?.name || 'This patient'}: the discharge summary and the case file become available to the patient. This cannot be undone here.`;
  document.getElementById('rel-due-box').style.display = due ? '' : 'none';
  document.getElementById('rel-due-text').textContent = due
    ? `This ${({ lama: 'LAMA', transferred: 'transfer', deceased: 'death' })[adm.disposition] || 'exit'}'s bill is not paid. `
      + 'The record can be released with the balance still due: the bill stays open as money owed and the billing staff are told.'
    : '';
  document.getElementById('rel-reason').value = '';
  document.getElementById('rel-err').style.display = 'none';
  // Rehearsal F1 (owner, 27 Nov 2026, D4): the MRD sees the bill before releasing -- its number, total and paid / balance due.
  // Release stays disabled until the bill is read; the server still decides.
  _relBillOk = false;
  const billBox = document.getElementById('rel-bill');
  billBox.textContent = 'Reading the bill…';
  billBox.style.color = 'var(--text-muted)';
  document.getElementById('rel-confirm').disabled = true;
  document.getElementById('rel-confirm').textContent = due ? 'Release with balance due' : 'Release record';
  document.getElementById('rel-modal').style.display = 'flex';
  _loadReleaseBill(adm);
};
let _relBillOk = false;
function _relMoney(n) {
  return '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
// The same figures as the server's _ipd_account (session 345g): patient due = final - insurance approved - deposits held - credit notes;
// balance = patient due - payments (net of bill refunds). Read-only; voided receipts left out.
async function _loadReleaseBill(adm) {
  const admId = adm.id;
  const billBox = document.getElementById('rel-bill');
  const fail = msg => {
    if (_relAdmId !== admId) return;
    billBox.textContent = msg;
    billBox.style.color = '#c0392b';
    document.getElementById('rel-confirm').disabled = true;
  };
  if (!adm.discharge_bill_id) { fail('No bill found for this admission. A record is released only after its bill is generated.'); return; }
  const [b, p] = await Promise.all([
    supabase.from('bills').select('id,status,document_number,final_amount,insurance_approved_amount').eq('id', adm.discharge_bill_id).eq('tenant_id', tenantId).maybeSingle(),
    supabase.from('patient_payments').select('kind,amount,bill_id').eq('ipd_admission_id', admId).eq('tenant_id', tenantId).is('voided_at', null),
  ]);
  if (b.error || p.error || !b.data) { fail('Could not read the bill. Close this panel and try again.'); return; }
  const c = await supabase.from('credit_notes').select('total_amount').eq('original_bill_id', b.data.id).eq('tenant_id', tenantId);
  if (c.error) { fail('Could not read the bill. Close this panel and try again.'); return; }
  if (_relAdmId !== admId) return;
  const rows = p.data || [];
  const sum = f => rows.filter(f).reduce((s, r) => s + Number(r.amount || 0), 0);
  const held = sum(r => r.kind === 'advance' || r.kind === 'deposit') - sum(r => r.kind === 'refund' && !r.bill_id);
  const paid = sum(r => r.kind === 'payment') - sum(r => r.kind === 'refund' && r.bill_id);
  const credited = (c.data || []).reduce((s, r) => s + Number(r.total_amount || 0), 0);
  const balance = Math.round((Number(b.data.final_amount || 0) - Number(b.data.insurance_approved_amount || 0) - held - credited - paid) * 100) / 100;
  const head = `Bill ${b.data.document_number || '(legacy bill, no number)'} · total ${_relMoney(b.data.final_amount)}`;
  if (balance > 0) {
    billBox.textContent = `${head} · NOT paid — balance due ${_relMoney(balance)}`;
    billBox.style.color = '#8a5000';
  } else {
    billBox.textContent = `${head} · Paid — nothing due`;
    billBox.style.color = 'var(--green-deep)';
  }
  _relBillOk = true;
  if (adm.status === 'bill_generated') window.relReasonInput();
  else document.getElementById('rel-confirm').disabled = false;
}
// Rehearsal F2 (owner, 27 Nov 2026): the button is greyed (mrd.html .btn:disabled) and the hint stays until the reason is 5-300 characters
window.relReasonInput = function() {
  const v = document.getElementById('rel-reason').value.trim();
  const ok = !(v.length < 5 || v.length > 300);
  document.getElementById('rel-reason-hint').style.display = ok ? 'none' : '';
  document.getElementById('rel-confirm').disabled = !_relBillOk || !ok;
};
window.closeReleasePanel = function() {
  document.getElementById('rel-modal').style.display = 'none';
  _relAdmId = null;
};
window.confirmReleaseRecord = async function() {
  const admId = _relAdmId;
  if (!admId) return;
  const btn = document.getElementById('rel-confirm');
  const reasonBox = document.getElementById('rel-due-box').style.display !== 'none';
  const reason = reasonBox ? document.getElementById('rel-reason').value.trim() : null;
  if (reasonBox && (reason.length < 5 || reason.length > 300)) {
    const box = document.getElementById('rel-err');
    box.textContent = 'Give a reason (5 to 300 characters).';
    box.style.display = '';
    return;
  }
  btn.disabled = true;
  const { error } = await supabase.rpc('release_ipd_record', { p_admission_id: admId, p_reason: reason });
  if (error) {
    const box = document.getElementById('rel-err');
    box.textContent = safeErrorMessage(error, 'Could not release the record.');
    box.style.display = '';
    btn.disabled = false;
    return;
  }
  window.closeReleasePanel();
  _toast(reasonBox ? 'Record released with the balance due. The billing staff have been told.' : 'Record released.', 'success');
  await loadIPD();
};

// Session 394 (§705, D10): "Status forced" next to the status of an admission whose status the Super Admin forced (the server's
// ipd_status_override_marks; who and why are shown on IPD, to the roles that may see them)
let _forced = new Map();
let _dsFlag = null;   // Session 409h (U3)
async function _loadForcedMarks(ids) {
  _forced = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await supabase.rpc('ipd_status_override_marks', { p_admission_ids: ids.slice(i, i + 500) });
    if (error) return;   // the tag is information only: the list still shows without it
    (data || []).forEach(r => _forced.set(r.ipd_admission_id, r));
  }
}
function _forcedTag(id) {
  const m = _forced.get(id);
  if (!m) return '';
  const t = `Status forced${m.forced_count > 1 ? ' ×' + m.forced_count : ''}`;
  return ` <span class="badge b-forced" title="${_esc('Last forced ' + new Date(m.last_forced_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' to ' + (IPD_STAGE_LABELS[m.last_to] || m.last_to))}">⚠ ${_esc(t)}</span>`;
}

window.exportIPDCSV = function() {
  _csvDownload(_ipdData.map(a => ({
    AdmissionDate: a.admission_date, Patient: a.patients?.name,
    Age: a.patients?.age, Gender: genderLabel(a.patients?.gender, ''),
    Department: a.departments?.name, Doctor: a.profiles?.full_name,
    Diagnosis: a.diagnosis_primary, DischargeDate: exitDateIST(a),
    Status: a.status, Disposition: a.disposition || '',
  })), 'ipd_registry');
};

// ── MRD Audit (§23w — IMS.7 CORE) ────────────────────────
let _auditData = [];

// Set default month to current
document.getElementById('audit-month').value = istMonthStr();

window.loadAudit = async function() {
  const m = document.getElementById('audit-month').value;
  if (!m) return;
  const { data } = await supabase.from('mrd_audit_records')
    .select('*').eq('tenant_id', tenantId).eq('audit_month', m)
    .order('created_at', { ascending: false });
  _auditData = data || [];
  renderAudit();
};

window.renderAudit = function() {
  const rt = document.getElementById('audit-rtype').value;
  const rows = _auditData.filter(r => !rt || r.record_type === rt);
  const complete  = rows.filter(r => r.has_uhid && r.has_consent && r.has_discharge_summary && r.has_timed_entries && r.has_doctor_signature && r.has_diagnosis_coded).length;
  const deficient = rows.length - complete;
  document.getElementById('a-total').textContent    = rows.length;
  document.getElementById('a-complete').textContent = complete;
  document.getElementById('a-deficient').textContent= deficient;
  document.getElementById('a-pct').textContent      = rows.length ? Math.round(complete/rows.length*100)+'%' : '—';
  const yes = v => v ? '✅' : '❌';
  const tbody = document.getElementById('audit-tbody');
  if (!rows.length) { tbody.innerHTML = '<tr><td colspan="10"><div class="empty">No audit records for this period</div></td></tr>'; return; }
  tbody.innerHTML = rows.map(r => `<tr>
    <td><strong>${_esc(r.uhid||'—')}</strong></td>
    <td>${_esc(r.patient_name||'—')}</td>
    <td><span style="font-size:11px;font-weight:600;text-transform:uppercase;color:var(--text-muted)">${_esc(r.record_type)}</span></td>
    <td style="text-align:center">${yes(r.has_uhid)}</td>
    <td style="text-align:center">${yes(r.has_consent)}</td>
    <td style="text-align:center">${yes(r.has_discharge_summary)}</td>
    <td style="text-align:center">${yes(r.has_timed_entries)}</td>
    <td style="text-align:center">${yes(r.has_doctor_signature)}</td>
    <td style="text-align:center">${yes(r.has_diagnosis_coded)}</td>
    <td style="font-size:12px;color:${r.deficiencies ? 'var(--red)' : 'var(--text-muted)'}">${_esc(r.deficiencies||'None')}</td>
  </tr>`).join('');
};

window.openAuditModal = function() {
  const m = document.getElementById('audit-modal');
  m.style.display = 'flex';
  ['am-uhid','am-name','am-defic','am-action'].forEach(id => document.getElementById(id).value='');
  ['am-uhid-ok','am-consent-ok','am-discharge-ok','am-timed-ok','am-signed-ok','am-coded-ok'].forEach(id => document.getElementById(id).checked=false);
  document.getElementById('am-rtype').value = 'opd';
};
window.closeAuditModal = function() {
  document.getElementById('audit-modal').style.display='none';
};
window.saveAuditRecord = async function() {
  const name = document.getElementById('am-name').value.trim();
  if (!name) { _toast('Patient name required', 'error'); return; }
  const m = document.getElementById('audit-month').value || istMonthStr();
  const payload = {
    tenant_id:              tenantId,
    audit_month:            m,
    patient_name:           name,
    uhid:                   document.getElementById('am-uhid').value.trim()||null,
    record_type:            document.getElementById('am-rtype').value,
    has_uhid:               document.getElementById('am-uhid-ok').checked,
    has_consent:            document.getElementById('am-consent-ok').checked,
    has_discharge_summary:  document.getElementById('am-discharge-ok').checked,
    has_timed_entries:      document.getElementById('am-timed-ok').checked,
    has_doctor_signature:   document.getElementById('am-signed-ok').checked,
    has_diagnosis_coded:    document.getElementById('am-coded-ok').checked,
    deficiencies:           document.getElementById('am-defic').value.trim()||null,
    action_taken:           document.getElementById('am-action').value.trim()||null,
    reviewed_by:            profile.id,
  };
  const { error } = await supabase.from('mrd_audit_records').insert(payload);
  if (error) { _toast(safeErrorMessage(error, 'Save failed.'), 'error'); return; }
  _toast('Audit record saved', 'success'); closeAuditModal(); loadAudit();
};
window.exportAuditCSV = function() {
  _csvDownload(_auditData.map(r => ({
    UHID: r.uhid||'', Patient: r.patient_name, Type: r.record_type,
    'UHID OK': r.has_uhid?'Yes':'No', 'Consent OK': r.has_consent?'Yes':'No',
    'Discharge OK': r.has_discharge_summary?'Yes':'No', 'Timed OK': r.has_timed_entries?'Yes':'No',
    'Signed OK': r.has_doctor_signature?'Yes':'No', 'Coded OK': r.has_diagnosis_coded?'Yes':'No',
    Deficiencies: r.deficiencies||'', Action: r.action_taken||''
  })), 'mrd_audit');
};

// ── Helpers ───────────────────────────────────────────────
function _periodDates(period) {
  const today = new Date();
  let from;
  if (period === 'month')   from = localDateStr(new Date(today.getFullYear(), today.getMonth(), 1));
  else if (period === 'quarter') {
    const q = Math.floor(today.getMonth()/3);
    from = localDateStr(new Date(today.getFullYear(), q*3, 1));
  } else if (period === 'year') from = localDateStr(new Date(today.getFullYear(), 0, 1));
  else from = '2020-01-01';
  return { from };
}
function _fmtD(s) {
  if (!s) return '—';
  return new Date(s+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); // ist-ok: local calendar date, same day everywhere
}
function _n(v) { return (parseFloat(v)||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}); }
function _toast(msg, type='success') { notify(msg, type); }   // Session 323: shared top-layer notify()
function _csvDownload(rows, name) {
  if (!rows.length) { _toast('No data', 'error'); return; }
  const keys = Object.keys(rows[0]);
  const csv = [keys.join(','), ...rows.map(r => keys.map(k=>`"${String(r[k]||'').replace(/"/g,'""')}"`).join(','))].join('\n');
  // A2a §840: UTF-8 with a byte-order mark -- Excel then shows Devanagari names correctly
  const a = document.createElement('a'); a.href = 'data:text/csv;charset=utf-8,'+encodeURIComponent('\uFEFF' + csv);
  a.download = `${name}_${todayLocalStr()}.csv`; a.click();
}

// ── Boot ─────────────────────────────────────────────────
await Promise.all([loadKPIs(), loadStats(), loadDiagnosis(), loadIPD()]);
