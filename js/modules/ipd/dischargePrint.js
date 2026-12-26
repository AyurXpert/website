// Discharge Summary print layout -- shared by ipd.html (ipd.js) and doctor.html's ward
// round view (dischargeSummary.js), so the two can never print different documents.
// Moved out of ipd.js unchanged in Session 298 (doctor IPD part 4), plus four new
// sections (course in hospital, treatment given, investigations, discharge advice)
// written by sign_ipd_discharge_summary().

import { printDocument } from '../../utils/printDocument.js';
import { identityLines, identityOrLive } from '../../utils/signerIdentity.js';
import { staffName } from '../../utils/prescriberName.js';
import { escapeHtml } from '../../utils/validators.js';   // A2d 408 (§878): the module escapes with the shared helper itself; an escaper handed in is not used

// Session 338: the signer of an admission's discharge summary -- the identity STAMPED when it was signed
// (ipd_discharge_summaries.signer_identity), else (signed before 338) the signer's current verified values.
// null when the summary is not signed yet (the print then shows a name only, no credentials).
export async function loadDischargeSigner(supabase, admId) {
  const { data } = await supabase.from('ipd_discharge_summaries')
    .select('signed_by, signer_identity').eq('admission_id', admId).maybeSingle();
  if (!data?.signed_by) return null;
  return identityOrLive(supabase, data.signer_identity, data.signed_by);
}

// Session 262 -- Samsarjana Krama home-care chart, for a patient advised to do their
// post-Virechana graded diet at home (location_mode='home', Session 257) rather than the
// hospital kitchen handling it via palha_diet_indents (Session 261). A dish NAME means
// nothing to a family without dietetics training -- this pulls the day-by-day schedule
// AND the recipe for whichever stages actually fall on a home day, straight from the
// same classical reference table the kitchen queue already uses.
export async function fetchSamsarjanaHomeChart(supabase, admId) {
  const { data: plans } = await supabase
    .from('pk_care_plans')
    .select(`
      id,
      pk_care_plan_protocols(
        id,
        pk_care_plan_days(id, day_number, planned_date, activity_label, location_mode),
        pk_virechana_assessment(confirmed_shuddhi_level)
      )
    `)
    .eq('ipd_admission_id', admId);

  for (const plan of (plans || [])) {
    for (const pr of (plan.pk_care_plan_protocols || [])) {
      // pk_virechana_assessment has no unique constraint on protocol_instance_id alone,
      // so PostgREST embeds it as an array here.
      const grade = pr.pk_virechana_assessment?.[0]?.confirmed_shuddhi_level;
      if (!grade || !['pravara', 'madhyama', 'avara'].includes(grade)) continue;

      const allDays = (pr.pk_care_plan_days || [])
        .filter(d => d.activity_label === 'Samsarjana Krama (graded diet)')
        .sort((a, b) => a.day_number - b.day_number)
        .map((d, i) => ({ ...d, day_offset: i + 1 }));
      const homeDays = allDays.filter(d => d.location_mode === 'home');
      if (!homeDays.length) continue;

      const { data: stages } = await supabase
        .from('samsarjana_krama_stages')
        .select('day_offset, meal_slot, stage_key, stage_label, preparation_name, preparation_method, requires_kitchen_indent')
        .eq('grade', grade);

      const stageAt = (offset, slot) => (stages || []).find(s => s.day_offset === offset && s.meal_slot === slot && s.requires_kitchen_indent);
      const chartDays = homeDays.map(d => ({
        day_offset: d.day_offset, planned_date: d.planned_date,
        morning: stageAt(d.day_offset, 'morning') || null,
        evening: stageAt(d.day_offset, 'evening') || null,
      }));

      const recipes = new Map();
      chartDays.forEach(d => { [d.morning, d.evening].forEach(s => { if (s) recipes.set(s.stage_key, s); }); });

      return { grade, days: chartDays, recipes: [...recipes.values()] };
    }
  }
  return null;
}

const _daysSince = ts => ts ? Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 86400000)) : 0;

const _block = (label, text) => text ? `
  <div style="border:1px solid #c8ddd0;border-top:none;padding:8px 14px">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#4a6352;margin-bottom:3px">${label}</div>
    <div style="font-size:12px;white-space:pre-wrap">${escapeHtml(text)}</div>
  </div>` : '';

// adm: ipd_admissions row with patients/beds/departments/profiles embeds (profiles = the
// admitting doctor). tenant: sessionStorage ayurxpert_tenant. esc: HTML escaper.
// Session 409h (§943-W2): ONE source -- the summary row (ipd_discharge_summaries) and its signed addenda; the print reads them, never a
// second copy typed elsewhere. A draft prints too, marked "DRAFT -- NOT SIGNED" on every page (owner U4: a draft nobody can see is the one
// that gets retyped into Word and travels uncontrolled).
export async function loadDischargeForPrint(supabase, admId) {
  const { data: summary } = await supabase.from('ipd_discharge_summaries').select('*').eq('admission_id', admId).maybeSingle();
  if (!summary) return { summary: null, addenda: [] };
  const { data: addenda } = summary.signed_at
    ? await supabase.from('ipd_discharge_summary_addenda').select('addendum_text, reason, signed_at, signer_identity')
        .eq('summary_id', summary.id).order('signed_at', { ascending: true })
    : { data: [] };
  return { summary, addenda: addenda || [] };
}
const _medsText = meds => (Array.isArray(meds) ? meds : []).filter(m => m && m.name).map(m => [m.name, m.dose, m.freq,
  m.dur ? 'x ' + m.dur : '', m.anupana ? 'with ' + m.anupana : '', m.timing ? '(' + m.timing + ')' : ''].filter(Boolean).join(' ')).join('\n');
const SUMMARY_TITLE = { discharge: 'DISCHARGE SUMMARY', death: 'DEATH SUMMARY', lama: 'SUMMARY -- LEFT AGAINST MEDICAL ADVICE (LAMA)', transfer: 'TRANSFER SUMMARY' };

export function buildDischargeSummaryHtml({ adm: admIn, admId, tenant, homeChart, signerName, signer, summary = null, addenda = [] }) {   // an `esc` passed in is ignored (§878)
  const esc = escapeHtml;
  // Session 409h: the summary row is THE source when there is one (a draft has nothing on the admission yet -- only the sign copies it)
  const s = summary;
  const adm = s ? { ...admIn,
    discharge_diagnosis_ayurveda: s.diagnosis_ayurveda, discharge_diagnosis_icd10: s.diagnosis_icd10, discharge_course: s.course_in_hospital,
    discharge_treatment_given: s.treatment_given, discharge_investigations: s.investigations, discharge_condition: s.condition_at_discharge,
    discharge_medications: _medsText(s.take_home_meds), discharge_pathya_apathya: s.pathya_apathya, discharge_advice: s.advice,
    discharge_followup_date: s.followup_date } : admIn;
  const draft = !!s && !s.signed_at;
  const type = s?.summary_type || 'discharge';
  const _dt = ts => ts ? new Date(ts).toLocaleString('en-IN', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
  const typed = !s ? '' : type === 'death' ? [
      _block('Date and Time of Death', _dt(s.death_at)),
      _block('Cause of Death (MCCD Form 4)', [s.cause_immediate && `(a) Immediate cause: ${s.cause_immediate}${s.cause_immediate_interval ? ' -- interval ' + s.cause_immediate_interval : ''}`,
        s.cause_antecedent && `(b) Antecedent cause: ${s.cause_antecedent}${s.cause_antecedent_interval ? ' -- interval ' + s.cause_antecedent_interval : ''}`,
        s.cause_underlying && `(c) Underlying cause: ${s.cause_underlying}${s.cause_underlying_interval ? ' -- interval ' + s.cause_underlying_interval : ''}`,
        s.other_significant_conditions && `Other significant conditions: ${s.other_significant_conditions}`].filter(Boolean).join('\n')) ].join('')
    : type === 'lama' ? [
      _block('Advised', s.lama_advised), _block('Refused by the patient', s.lama_refused),
      _block('Risks explained', s.lama_risks_explained ? 'Yes -- the risks of leaving were explained' : 'Not recorded'),
      _block('Told to', [s.lama_informed_name, s.lama_informed_relation].filter(Boolean).join(', ')), _block('Witness', s.lama_witness_name) ].join('')
    : type === 'transfer' ? [
      _block('Transferred to', s.transfer_hospital), _block('Reason for the transfer', s.transfer_reason), _block('Condition at transfer', s.transfer_condition) ].join('')
    : '';
  const draftMark = draft ? `
  <div style="position:fixed;top:38%;left:0;right:0;text-align:center;font-size:56px;font-weight:800;letter-spacing:6px;color:rgba(160,26,26,.16);transform:rotate(-28deg);pointer-events:none;z-index:0">DRAFT — NOT SIGNED</div>
  <div style="border:2px solid #a01a1a;color:#a01a1a;text-align:center;font-weight:800;letter-spacing:2px;padding:6px;margin-bottom:6px">DRAFT — NOT SIGNED · not a signed clinical record</div>` : '';
  const addendaBlock = (addenda || []).length ? `
  <div style="border:1px solid #c8ddd0;border-top:none;padding:10px 16px">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:#4a6352;margin-bottom:6px">Addenda (signed corrections -- the summary above is unchanged)</div>
    ${addenda.map(a => `<div style="font-size:12px;margin-bottom:6px"><strong>${esc(_dt(a.signed_at))} -- ${esc(staffName(a.signer_identity?.name) || 'a doctor')}</strong> (reason: ${esc(a.reason)})<div style="white-space:pre-wrap">${esc(a.addendum_text)}</div></div>`).join('')}
  </div>` : '';
  const pt   = adm.patients || {};
  const bed  = adm.beds || {};
  const dept = adm.departments || {};
  const doc  = adm.profiles || {};

  const admDate = adm.admission_date
    ? new Date(adm.admission_date + 'T00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' }) // ist-ok: local calendar date, same day everywhere
    : '—';
  const disDate = adm.discharged_at
    ? new Date(adm.discharged_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })
    : new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const los = _daysSince(adm.admitted_at) || '—';
  const statusLabel = { discharged: 'Discharged', lama: 'LAMA (Left Against Medical Advice)', transferred: 'Transferred', deceased: 'Deceased' }[adm.status]
    || { discharged: 'Discharged', lama: 'LAMA (Left Against Medical Advice)', transferred: 'Transferred', deceased: 'Deceased' }[adm.disposition]
    || adm.status;

  return `
<div style="font-family:'DM Sans',sans-serif;max-width:680px;margin:0 auto;color:#1c2b1f">${draftMark}
  <div style="text-align:center;padding:14px 0 10px;border-bottom:3px double #1a4a2e">
    <div style="font-family:'Cormorant Garamond',serif;font-size:24px;font-weight:600;color:#1a4a2e">${esc(tenant.name || 'Ayurveda Hospital')}</div>
    <div style="font-size:11px;color:#6a8070;margin-top:2px">${esc(tenant.city || '')} ${esc(tenant.state || '')}</div>
  </div>
  <div style="text-align:center;padding:10px;background:#f5fbf8;border-bottom:1px solid #c8ddd0">
    <div style="font-size:16px;font-weight:700;letter-spacing:2px;color:#1a4a2e;text-transform:uppercase">${esc(SUMMARY_TITLE[type] || 'DISCHARGE SUMMARY')}</div>
  </div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:0;border:1px solid #c8ddd0;border-top:none">
    <div style="padding:12px 16px;border-right:1px solid #c8ddd0">
      <div style="font-size:18px;font-weight:600;color:#1a4a2e">${esc(pt.name || '—')}</div>
      <div style="font-size:12px;color:#4a6352;margin-top:3px;display:flex;flex-wrap:wrap;gap:10px">
        ${pt.age || pt.gender ? `<span>${esc([pt.age ? pt.age + 'y' : '', pt.gender].filter(Boolean).join(' · '))}</span>` : ''}
        ${pt.phone ? `<span>Ph: ${esc(pt.phone)}</span>` : ''}
        ${pt.abha_number ? `<span>ABHA: ${esc(pt.abha_number)}</span>` : ''}
      </div>
    </div>
    <div style="padding:12px 16px;font-size:12px;color:#4a6352">
      <div style="display:grid;grid-template-columns:auto 1fr;gap:2px 10px">
        <span style="font-weight:600">IPD No:</span><span>${esc(String(admId).slice(0, 8).toUpperCase())}</span>
        <span style="font-weight:600">Ward / Bed:</span><span>${esc(bed.ward_name || dept.name || '—')} / Bed ${esc(bed.bed_number || '—')}</span>
        <span style="font-weight:600">Doctor:</span><span>${esc(staffName(doc.full_name) || '—')}</span>
        <span style="font-weight:600">Department:</span><span>${esc(dept.name || '—')}</span>
      </div>
    </div>
  </div>
  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;border:1px solid #c8ddd0;border-top:none;font-size:12px">
    <div style="padding:8px 14px;border-right:1px solid #c8ddd0"><span style="font-weight:600">Admitted:</span> ${admDate}</div>
    <div style="padding:8px 14px;border-right:1px solid #c8ddd0"><span style="font-weight:600">Discharged:</span> ${disDate}</div>
    <div style="padding:8px 14px"><span style="font-weight:600">LOS:</span> ${los} day(s) · <strong>${esc(statusLabel || '')}</strong></div>
  </div>
  ${adm.diagnosis_primary ? `
  <div style="border:1px solid #c8ddd0;border-top:none;padding:10px 16px">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:#4a6352;margin-bottom:4px">Diagnosis at Admission</div>
    <div style="font-size:13px;font-weight:600">${esc(adm.diagnosis_primary)}</div>
  </div>` : ''}
  ${adm.discharge_diagnosis_ayurveda || adm.discharge_diagnosis_icd10 ? `
  <div style="display:grid;grid-template-columns:1fr 1fr;border:1px solid #c8ddd0;border-top:none;font-size:12px">
    ${adm.discharge_diagnosis_ayurveda ? `<div style="padding:8px 14px;border-right:1px solid #c8ddd0"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#4a6352;margin-bottom:2px">Final Ayurvedic Diagnosis</div><div style="font-weight:600">${esc(adm.discharge_diagnosis_ayurveda)}</div></div>` : '<div></div>'}
    ${adm.discharge_diagnosis_icd10 ? `<div style="padding:8px 14px"><div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#4a6352;margin-bottom:2px">ICD-10 Code</div><div>${esc(adm.discharge_diagnosis_icd10)}</div></div>` : '<div></div>'}
  </div>` : ''}
  ${_block('Course in Hospital', adm.discharge_course)}
  ${_block('Treatment Given', adm.discharge_treatment_given)}
  ${_block('Panchakarma / Procedures Performed', adm.discharge_pk_procedures)}
  ${_block('Investigations', adm.discharge_investigations)}
  ${typed}
  ${_block('Condition at Discharge', adm.discharge_condition ? adm.discharge_condition.charAt(0).toUpperCase() + adm.discharge_condition.slice(1) : '')}
  ${_block('Medications on Discharge (with Anupana)', adm.discharge_medications)}
  ${_block("Pathya (Do's) &amp; Apathya (Don'ts)", adm.discharge_pathya_apathya)}
  ${homeChart ? `
  <div style="border:1px solid #c8ddd0;border-top:none;padding:8px 14px">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#4a6352;margin-bottom:3px">🏠 Samsarjana Krama — Home Diet Chart (${esc(homeChart.grade.charAt(0).toUpperCase() + homeChart.grade.slice(1))} Shuddhi)</div>
    <div style="font-size:11px;color:#4a6352;margin-bottom:6px">Your Panchakarma course includes a graded return-to-normal diet. The days below are to be prepared and served at home — please follow the schedule and recipes exactly, in order.</div>
    <table style="width:100%;font-size:11px;border-collapse:collapse;margin-bottom:8px">
      <thead><tr style="background:#f5fbf8">
        <th style="text-align:left;padding:3px 6px;border-bottom:1px solid #c8ddd0">Day</th>
        <th style="text-align:left;padding:3px 6px;border-bottom:1px solid #c8ddd0">Date</th>
        <th style="text-align:left;padding:3px 6px;border-bottom:1px solid #c8ddd0">Morning</th>
        <th style="text-align:left;padding:3px 6px;border-bottom:1px solid #c8ddd0">Evening</th>
      </tr></thead>
      <tbody>${homeChart.days.map(d => `<tr>
        <td style="padding:3px 6px;border-bottom:1px solid #eef3ee">${d.day_offset}</td>
        <td style="padding:3px 6px;border-bottom:1px solid #eef3ee">${d.planned_date ? new Date(d.planned_date + 'T00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) /* ist-ok: local calendar date, same day everywhere */ : '—'}</td>
        <td style="padding:3px 6px;border-bottom:1px solid #eef3ee">${d.morning ? esc(d.morning.preparation_name) : '—'}</td>
        <td style="padding:3px 6px;border-bottom:1px solid #eef3ee">${d.evening ? esc(d.evening.preparation_name) : '—'}</td>
      </tr>`).join('')}</tbody>
    </table>
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;color:#4a6352;margin-bottom:3px">How to Prepare</div>
    ${homeChart.recipes.map(r => `<div style="font-size:11px;margin-bottom:5px"><strong>${esc(r.preparation_name)}</strong> (${esc(r.stage_label)})<br>${esc(r.preparation_method || '')}</div>`).join('')}
  </div>` : ''}
  <div style="border:1px solid #c8ddd0;border-top:none;padding:10px 16px;min-height:60px">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:#4a6352;margin-bottom:6px">Discharge Advice</div>
    <div style="font-size:12px;line-height:1.8;white-space:pre-wrap">${esc(adm.discharge_advice || adm.notes || '—')}</div>
  </div>
  ${addendaBlock}
  ${adm.discharge_followup_date ? `
  <div style="border:1px solid #c8ddd0;border-top:none;padding:8px 14px;background:#f5fbf8">
    <span style="font-size:12px;font-weight:600;color:#1a4a2e">📅 Follow-up OPD: </span>
    <span style="font-size:12px">${new Date(adm.discharge_followup_date + 'T00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' }) /* ist-ok: local calendar date, same day everywhere */}</span>
  </div>` : ''}
  <div style="display:flex;justify-content:space-between;align-items:flex-end;border:1px solid #c8ddd0;border-top:none;padding:12px 16px;background:#fafbf9">
    <div style="font-size:11px;color:#6a8070">Printed: ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })}</div>
    <div style="text-align:center">
      <div style="width:160px;border-top:1px solid #aaa;padding-top:5px;font-size:11px;color:#6a8070">
        ${draft ? '<strong style="color:#a01a1a">NOT SIGNED</strong>' : esc(staffName(signer?.name || signerName || doc.full_name) || '—')}<br>
        ${identityLines(signer).map(l => `<span style="font-size:10px;display:block">${esc(l)}</span>`).join('')}
        <span style="font-size:10px">${esc(dept.name || '')}</span>
      </div>
    </div>
  </div>
  ${draft ? '<div style="border:2px solid #a01a1a;color:#a01a1a;text-align:center;font-weight:800;letter-spacing:2px;padding:6px;margin-top:6px">DRAFT — NOT SIGNED</div>' : ''}
  <div style="text-align:center;margin-top:8px;font-size:10px;color:#aaa">Powered by AyurXpert Technologies™</div>
</div>`;
}

// Prints only the summary via the shared printDocument() allowlist — the calling page must
// load css/print.css (ipd.html, doctor.html).
export function printDischargeHtml(html) {
  const el = document.createElement('div');
  el.innerHTML = html;
  printDocument(el, { title: 'Discharge Summary' });
}
