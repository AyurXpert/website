// Session 807 (TODO §807, owner 12 Dec 2026): ONE rule for "not a disease" diagnosis codes and the Swasthya Rakshana choice.
//
// Reports rank DISEASES. A code that records a check-up, counselling or a normal state is never a disease, so it is kept out of every
// disease ranking (the MRD disease index, the NAMASTE morbidity export / CSV) and counted on a separate line instead -- per CODE, not
// per visit: a visit coded with a disease AND Z71.3 still counts its disease (owner, 12 Dec 2026, choice (a)).
//   ICD-10: the whole Chapter XXI "Factors influencing health status and contact with health services" (Z00-Z99).
//   NAMASTE: the "V" normal-state group VA-VH and their sub-codes (76 terms in the platform list, e.g. VH-5 svastha "healthy person").
//            V / V-1 / V-2 (natural state, defervescence, recovery from jvara) are NOT in this group and still count.
// The NCISM OPD count counts visits, not diagnoses, and is not touched by this rule.

export const NON_DISEASE_LABEL = 'Check-ups & other non-disease contacts (ICD-10 Z / NAMASTE normal state)';

const _code = c => String(c ?? '').trim();

export function isNonDiseaseIcd10(code) {
  return /^Z\d/i.test(_code(code));
}

export function isNonDiseaseNamc(code) {
  return /^V[A-H](?:[-.].*)?$/.test(_code(code));
}

// coding = 'namc' | 'icd10' (the MRD index's own two choices)
export function isNonDiseaseCode(coding, code) {
  return coding === 'namc' ? isNonDiseaseNamc(code) : isNonDiseaseIcd10(code);
}

// The one-click "Swasthya Rakshana (healthy person)" choice (owner's choice, §807): NAMASTE VH-5 svastha (primary) + ICD-10 Z00.0 for
// an adult / Z00.1 for a child. Child = under 18, the platform's one pediatric cut-off. Unknown age = no ICD-10 code is chosen for the
// doctor (owner, choice (c)): the doctor picks Z00.0 / Z00.1 themselves.
export const SWASTHYA_NAMC = 'VH-5';
export const SWASTHYA_ICD10_ADULT = 'Z00.0';
export const SWASTHYA_ICD10_CHILD = 'Z00.1';

export function swasthyaIcd10ForAge(ageYears) {
  if (ageYears == null || ageYears === '' || !Number.isFinite(Number(ageYears)) || Number(ageYears) < 0) return null;
  return Number(ageYears) < 18 ? SWASTHYA_ICD10_CHILD : SWASTHYA_ICD10_ADULT;
}
