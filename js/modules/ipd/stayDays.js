// ONE rule for an admission's date and its day count (A2a §818, owner decision 8, 16 Dec 2026):
//   * the admission's true date = the CHOSEN admission date (ipd_admissions.admission_date, picked at admission; may be back-dated by
//     the rules of create_ipd_admission); the moment it was entered (admitted_at) stays in the audit and is shown as the time only when
//     it falls on that same IST day;
//   * the day count = the number of IST midnights from the admission date to the end of the stay; it STOPS when the BED IS VACATED
//     (the patient physically leaves = charges_locked_at, set by the discharge lock and by every LAMA / transfer / death exit) --
//     owner decision 16 Dec 2026 17:35, replacing decision 8's "the doctor's clinical discharge": while the discharge is ordered and
//     the patient is still in the bed the count goes on (the row shows "Discharge ordered <date>"); never the final release, except
//     for an old row with no vacate time recorded whose status says the bed is free (its release is the only end date it has).
//     An open admission counts to today (IST).
// Used by every IPD list / detail / register that shows an admission date or "n days", so no two screens can disagree again.
import { istDateOf, todayISTStr, fmtISTTime } from '../../utils/dateUtils.js';

const _DAY = 86400000;
const _utcDay = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));

// 'YYYY-MM-DD' (IST) the stay started
export function admissionDateOf(adm) {
  return (adm && (adm.admission_date || istDateOf(adm.admitted_at))) || '';
}

// the statuses in which the patient is still in the bed (admitted; discharge ordered, not yet vacated)
const _IN_BED = ['admitted', 'clinically_discharged'];

// 'YYYY-MM-DD' (IST) the stay ended (the bed was vacated), '' while the patient is still in the bed
export function stayEndDateOf(adm) {
  if (!adm) return '';
  if (adm.charges_locked_at) return istDateOf(adm.charges_locked_at);
  if (!adm.status || _IN_BED.includes(adm.status)) return '';
  return istDateOf(adm.discharged_at);   // an old row with no vacate time, bed already free: its release is the only end date
}

// 'YYYY-MM-DD' (IST) the discharge was ordered while the patient is still in the bed, else ''
export function dischargeOrderedDateOf(adm) {
  if (!adm || adm.status !== 'clinically_discharged' || adm.charges_locked_at) return '';
  return istDateOf(adm.clinically_discharged_at);
}

// IST midnights from the admission date to the end of the stay (or today); 0 on the day of admission; never negative
export function stayDays(adm, today = todayISTStr()) {
  const start = admissionDateOf(adm);
  if (!start) return 0;
  const end = stayEndDateOf(adm) || today;
  return Math.max(0, Math.round((_utcDay(end) - _utcDay(start)) / _DAY));
}

// "17:49" when the admission was entered on its own (chosen) date, else '' (a back-dated admission shows its date only)
export function admissionTimeOf(adm) {
  if (!adm?.admitted_at || !adm.admission_date) return '';
  if (istDateOf(adm.admitted_at) !== adm.admission_date) return '';
  return fmtISTTime(adm.admitted_at, { hour: '2-digit', minute: '2-digit', hour12: false });
}
