// ONE rule for an admission's date and its day count (A2a §818, owner decision 8, 16 Dec 2026):
//   * the admission's true date = the CHOSEN admission date (ipd_admissions.admission_date, picked at admission; may be back-dated by
//     the rules of create_ipd_admission); the moment it was entered (admitted_at) stays in the audit and is shown as the time only when
//     it falls on that same IST day;
//   * the day count = the number of IST midnights from the admission date to the end of the stay; it STOPS at the discharge (the
//     doctor's clinical discharge, else the charges lock = bed vacated, else the final release); an open admission counts to today (IST).
// Used by every IPD list / detail / register that shows an admission date or "n days", so no two screens can disagree again.
import { istDateOf, todayISTStr, fmtISTTime } from '../../utils/dateUtils.js';

const _DAY = 86400000;
const _utcDay = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));

// 'YYYY-MM-DD' (IST) the stay started
export function admissionDateOf(adm) {
  return (adm && (adm.admission_date || istDateOf(adm.admitted_at))) || '';
}

// 'YYYY-MM-DD' (IST) the stay ended, '' while it is still open
export function stayEndDateOf(adm) {
  if (!adm) return '';
  return istDateOf(adm.clinically_discharged_at || adm.charges_locked_at || adm.discharged_at);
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
