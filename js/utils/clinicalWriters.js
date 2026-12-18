// clinicalWriters.js -- Session 385a (TODO §497, owner Q4, 10 Nov 2026): who may RECORD the five clinical record types. The browser's
// DISPLAY copy of the server's _clinical_writer_ok() (sql/session385a_security_audit_part2.sql): it only decides which add-forms a viewer
// sees -- the server decides every save. Everyone else reads per the existing rules.
//
//   consent / MHA consent / mental-health flag:  consultant, PG scholar (an intern only signs as the witness)
//   allergy:                                     consultant, PG scholar, intern, nurse, receptionist (Session 406, §841)
//   verify an allergy reported by the patient:   consultant, PG scholar, nurse (never an intern / receptionist; Session 406, owner Q11)
//   clinical photo or video:                     consultant, PG scholar, intern, nurse
//   resolve an allergy:                          consultant, PG scholar
// Session 406: an allergy recorded by an intern or a receptionist is saved "reported by patient -- to be verified" (the server decides).
// consultant = doctor as primary or second role, not a trainee; nurse = nurse as primary or second role, not a trainee. An ACTIVE account.

const TRAINEE_DESIGS = ['pg_scholar', 'intern', 'nursing_intern'];
const TRAINEE_ROLES = ['trainee_doctor', 'student'];
const norm = v => String(v ?? '').trim().toLowerCase();

function _isTrainee(p) {
  return TRAINEE_DESIGS.includes(norm(p?.designation)) || TRAINEE_ROLES.includes(norm(p?.role)) || TRAINEE_ROLES.includes(norm(p?.secondary_role));
}
function _active(p) {
  return !!p && norm(p.status) === 'active' && p.is_active !== false && !p.terminated_at && !p.is_platform_admin;
}
function _hasRole(p, r) { return norm(p?.role) === r || norm(p?.secondary_role) === r; }

/** @param {object} profile the signed-in profile; @param {'consent'|'mh_flag'|'allergy'|'media'|'allergy_resolve'|'allergy_verify'} kind */
export function canRecordClinical(profile, kind) {
  if (!_active(profile)) return false;
  const consultant = _hasRole(profile, 'doctor') && !_isTrainee(profile);
  const pg = norm(profile.designation) === 'pg_scholar';
  if (consultant || pg) return ['consent', 'mh_flag', 'allergy', 'media', 'allergy_resolve', 'allergy_verify'].includes(kind);
  const nurse = _hasRole(profile, 'nurse') && !_isTrainee(profile);
  if (kind === 'allergy_verify') return nurse;
  if (kind === 'allergy' || kind === 'media') {
    if (norm(profile.designation) === 'intern' || nurse) return true;
    return kind === 'allergy' && _hasRole(profile, 'receptionist') && !_isTrainee(profile);
  }
  return false;
}

/** Session 406 (§841): the words shown with an allergy that the patient reported and no clinician has verified yet ('' when verified). */
export function allergyVerifyNote(a) {
  return a?.verification === 'reported' ? 'Reported by patient — to be verified' : '';
}
