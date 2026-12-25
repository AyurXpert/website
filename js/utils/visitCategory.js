// Session 409g (U8, owner 24 Dec 2026): ONE rule for "an OPD attendance" -- a visit that is neither a walk-in lab visit ('lab_only') nor an
// admission's visit ('emergency_admission', 'admission_record', made only by the server when a patient is admitted). The NCISM OPD
// figures, the "registered today, still waiting" count and reception's correction window all read it. The server's copy is
// public._visit_is_opd_attendance() (pages filter a query through its computed field, OPD_ATTENDANCE_FIELD); scripts/check-409g-visit-category.mjs
// fails if the two lists differ or a page filters a visit category on its own again (nine copies of a filter list is how §308(d) happened).

export const ADMISSION_VISIT_CATEGORIES = Object.freeze(['emergency_admission', 'admission_record']);
export const NON_OPD_VISIT_CATEGORIES = Object.freeze(['lab_only', ...ADMISSION_VISIT_CATEGORIES]);

// a visit row's category -> is it an OPD attendance? (no category = an ordinary OPD visit, as on the server)
export function isOpdAttendance(category) {
  return !NON_OPD_VISIT_CATEGORIES.includes(category ?? 'opd');
}

// an admission's visit (the server made it when the patient was admitted; no consultation is written in it)
export function isAdmissionVisit(category) {
  return ADMISSION_VISIT_CATEGORIES.includes(category);
}

// a visits query keeps only OPD attendances with .eq(OPD_ATTENDANCE_FIELD, true): the server's computed field public.opd_attendance(visits)
// applies the server's own rule -- no filter string is built here (§873) and no page sends the category list
export const OPD_ATTENDANCE_FIELD = 'opd_attendance';

// Session 409g (U2, wording approved by the owner 24 Dec 2026): what a doctor reads on an admission's visit, so it is never taken for an
// empty consultation. The ONE copy of the wording. Plain text (the caller escapes it).
//   category        -- the visit's category ('emergency_admission' / 'admission_record')
//   admittedOn      -- the admission date, already formatted for display ('' / null when the admission could not be read)
//   ipNumber        -- the admission's IP number (null when not known)
//   fallbackOpdName -- the OPD's name when the visit's emergency_opd_fallback is set (null otherwise)
export const ADMISSION_VISIT_BADGE = 'Admission record';
export function admissionVisitSentences({ category, admittedOn, ipNumber, fallbackOpdName }) {
  const when = admittedOn ? ` on ${admittedOn}` : '';
  const ip = ipNumber ? ` (IP ${ipNumber})` : '';
  const out = [
    (category === 'emergency_admission'
      ? `Created when the patient was admitted as an emergency${when}${ip}.`
      : `Created when the patient was admitted${when}${ip}.`)
    + " No consultation was written in this visit; the admission's notes are in IPD.",
  ];
  if (fallbackOpdName) out.push(`Recorded in the ${fallbackOpdName} because no Emergency OPD is marked.`);
  return out;
}
