// The prescriber as staff read it (owner hands-on, 9 Dec 2026, Dispensary B1 fix 6): never a raw role code. The name frozen on a
// prescription (prescriptions.prescriber_display_name, set by the server) can end in the account's role code, e.g.
// "Dr A (medical_superintendent)" or "Dr B (doctor)"; that code is dropped and the department (the visit's OPD) shown instead when known.
// A parenthesis that is not a role code (anything with a capital, a space or a digit-led word, e.g. "(Kayachikitsa)") is kept.
const ROLE_CODE = /\s*\(([a-z][a-z0-9]*(?:_[a-z0-9]+)*)\)\s*$/;

export function prescriberName(raw) {
  const s = String(raw ?? '').trim();
  return s.replace(ROLE_CODE, '').trim();
}

export function prescriberLabel(raw, department) {
  const name = prescriberName(raw);
  if (!name) return '';
  const dept = String(department ?? '').trim();
  return dept ? `${name} (${dept})` : name;
}

// Any staff member's name on a printed page (owner, 11 Dec 2026): the same rule for every print -- "Prepared by", "Treating doctor",
// "Received by", "first printed by", signatories ... -- a trailing role code such as "(super_admin)" is dropped, the name is kept.
export function staffName(raw) {
  return prescriberName(raw);
}
