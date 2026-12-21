// Session 409a (§813, owner decisions 14 Dec 2026 + D1–D3 of 20 Dec 2026): the dispense quantity worked out from the prescription.
// ONE place for the arithmetic, used by the dispensary (dispensaryPOS.js) and by the doctor's prescription row (parsing an old / suggested
// dose or duration into the structured fields). Pure functions, no database; checked by scripts/check-409a-dispense-qty.mjs.
//
// The rule:
//   total = dose × times a day × days, in the dose's unit; the quantity = whole stock units (packs), ROUNDED UP:
//   ceil(total / pack size), only when the item's pack unit is the dose's unit (a pack size of 1 = sold loose).
//   No calculation (the box starts EMPTY and the dispense waits for the pharmacist) for: External use, Variable dose (tapering /
//   Sneha pana), SOS, a line without a structured dose / duration, an item without a pack size (no backfill, decision 9), a different unit.
//   The pharmacist may always give less (partial supply) or change it.

// Session 409b (§898, owner 20 Dec 2026 19:35, option (a)): a STORED prescription quantity counts only when it is neither 1 nor empty.
// No writer lets anyone type a quantity (409b survey: complete_consultation stores none since 409a; the discharge take-home, the IPD orders
// and the therapist's order stored a fixed 1 until §905), so a stored 1 is a number nobody chose. Any other value (24 lines on LIVE, 20 Dec
// 2026, all in test organisations, origin not established) is treated as a quantity someone typed -- the safer assumption, not a proven one.
export function chosenRxQuantity(q) {
  const n = Number(q);
  return q !== null && q !== undefined && q !== '' && Number.isInteger(n) && n > 0 && n !== 1 ? n : null;
}

export const DOSE_UNITS = ['tab', 'cap', 'g', 'ml', 'drops'];
export const PACK_UNITS = ['tab', 'cap', 'g', 'ml'];
// D1 (owner 20 Dec 2026): doses a day per frequency code; SOS = none (no calculation)
export const FREQ_PER_DAY = { OD: 1, HS: 1, QAM: 1, QPM: 1, BD: 2, TDS: 3, QID: 4 };
const UNIT_WORD = { tab: 'tab', cap: 'cap', g: 'g', ml: 'ml', drops: 'drops' };

const _num = v => (v === null || v === undefined || v === '' ? null : Number(v));
const _fmt = n => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000));

// line: { dose_qty, dose_unit, frequency, duration_days, external_use, variable_dose }; med: { pack_size, pack_unit } (may be null)
// -> { qty: integer | null, hint: string (the sum, e.g. "2 tab BD × 15 days = 60 tab"), why: string ('' when calculated) }
export function calcDispenseQty(line, med) {
  const l = line || {};
  if (l.external_use) return { qty: null, hint: '', why: 'External use — enter the quantity.' };
  if (l.variable_dose) return { qty: null, hint: '', why: 'Variable dose (tapering / Sneha pana) — enter the quantity.' };
  const freq = String(l.frequency || '').toUpperCase();
  if (freq === 'SOS') return { qty: null, hint: '', why: 'SOS — enter the quantity.' };
  const dose = _num(l.dose_qty), days = _num(l.duration_days), perDay = FREQ_PER_DAY[freq];
  const unit = DOSE_UNITS.includes(l.dose_unit) ? l.dose_unit : null;
  if (!(dose > 0) || !unit || !perDay || !(days > 0)) {
    return { qty: null, hint: '', why: 'The prescription has no dose, frequency and duration to count from — enter the quantity.' };
  }
  const total = dose * perDay * days;
  const hint = `${_fmt(dose)} ${UNIT_WORD[unit]} ${freq} × ${_fmt(days)} day${days === 1 ? '' : 's'} = ${_fmt(total)} ${UNIT_WORD[unit]}`;
  const size = _num(med?.pack_size), pUnit = PACK_UNITS.includes(med?.pack_unit) ? med.pack_unit : null;
  if (!(size > 0) || !pUnit) return { qty: null, hint, why: 'This medicine has no pack size yet — enter the quantity (or set its pack size in Inventory).', total, unit };
  if (pUnit !== unit) return { qty: null, hint, why: `Prescribed in ${UNIT_WORD[unit]}, stocked in ${UNIT_WORD[pUnit]} — enter the quantity.`, total, unit };
  const qty = Math.ceil(total / size - 1e-9);
  return { qty, hint: size === 1 ? hint : `${hint} → ${qty} × ${_fmt(size)} ${UNIT_WORD[pUnit]}`, why: '', total, unit };
}

// Session 409b (§901, owner 20 Dec 2026): the quantity box is in STOCK units (what one stock row holds -- §894: how the pharmacy hands the
// medicine over), the calculation in DOSE units; every place that shows a stock quantity says which unit it is.
// med: { pack_size, pack_unit } (may be null)
const _pack = med => {
  const size = _num(med?.pack_size), unit = PACK_UNITS.includes(med?.pack_unit) ? med.pack_unit : null;
  return size > 0 && unit ? { size, unit } : null;
};
// The words beside the box, read with the number in it: "1" + "pack (100 tab)", "3" + "packs (100 tab each)", "30" + "tab";
// no pack size -> "stock units" (one line beside the box; the reason "no pack size yet" is the line's own hint when it is empty).
export function boxUnitText(qty, med) {
  const p = _pack(med);
  if (!p) return 'stock units';
  if (p.size === 1) return UNIT_WORD[p.unit];
  const n = _num(qty);
  return n != null && n !== 1 ? `packs (${_fmt(p.size)} ${UNIT_WORD[p.unit]} each)` : `pack (${_fmt(p.size)} ${UNIT_WORD[p.unit]})`;
}
// A stock quantity in words with its amount: "1 pack (100 tab)", "3 packs (300 tab)", "30 tab"; null when the pack size is not set.
export function stockAmountText(qty, med) {
  const p = _pack(med), n = _num(qty);
  if (!p || !(n >= 0) || !Number.isInteger(n)) return null;
  if (p.size === 1) return `${_fmt(n)} ${UNIT_WORD[p.unit]}`;
  return `${_fmt(n)} pack${n === 1 ? '' : 's'} (${_fmt(n * p.size)} ${UNIT_WORD[p.unit]})`;
}
// Where the dispensed amount exceeds the prescribed one: "Prescribed 30 tab · Dispensed 1 pack (100 tab)" (owner wording, 19:05);
// else null. Only when both are known in the same unit (a counted prescription line and a pack size in the dose's unit).
export function overDispenseText(line, med, qty) {
  const c = calcDispenseQty(line, med), p = _pack(med), n = _num(qty);
  if (c.total == null || !c.unit || !p || p.unit !== c.unit || !(n > 0) || !Number.isInteger(n)) return null;
  if (n * p.size <= c.total + 1e-9) return null;
  return `Prescribed ${_fmt(c.total)} ${UNIT_WORD[c.unit]} · Dispensed ${stockAmountText(n, med)}`;
}

// An old / suggested dose text -> { dose_qty, dose_unit } or null ("2", "2 tab", "1 tablet", "3g", "3 gm", "10 ml", "5 drops")
const UNIT_ALIASES = { tab: 'tab', tabs: 'tab', tablet: 'tab', tablets: 'tab', cap: 'cap', caps: 'cap', capsule: 'cap', capsules: 'cap',
  g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g', ml: 'ml', drop: 'drops', drops: 'drops' };
// Bounded wherever it is called from (owner, 20 Dec 2026): the raw text is capped BEFORE any work, then trimmed, and the pattern has one
// whitespace run between the number and the unit (no leading / trailing runs, a unit of at most 10 letters) -- no backtracking blow-up.
const DOSE_RAW_MAX = 200;    // the server keeps a dose text to 200 characters too; anything longer is not a dose
const DOSE_TEXT_MAX = 32;    // after trimming: "1000.125 capsules." is 18; a longer dose text is never a structured dose
export function parseDose(text) {
  const raw = String(text ?? '');
  if (raw.length > DOSE_RAW_MAX) return null;
  const s = raw.trim();
  if (!s || s.length > DOSE_TEXT_MAX) return null;
  // flat: no quantified group (security/detect-unsafe-regex); same answers as the old pattern ("1." = 1; 5+ digits / > 1000 refused below)
  const m = /^(\d{1,4}\.?\d{0,3})\s*([a-z]{0,10})\.?$/i.exec(s);
  if (!m) return null;
  if (m[1].endsWith('.') && s !== m[1]) return null;   // "1." alone = 1 (as before); "1..", "1. tab", "1.tab" refused (as before)
  if (!m[1].includes('.') && m[1].length > 4) return null;   // at most 4 digits before the point (as before): "00012" refused
  const n = Number(m[1]);
  if (!(n > 0 && n <= 1000)) return null;
  const u = m[2] ? UNIT_ALIASES[m[2].toLowerCase()] : null;
  if (m[2] && !u) return null;
  return { dose_qty: n, dose_unit: u };   // a bare number keeps its unit empty (the doctor chooses it)
}

// An old / suggested duration text -> days or null ("15", "15 days", "10days", "30d", "2 weeks", "1 month" = 30 days)
export function parseDurationDays(text) {
  const m = /^\s*(\d{1,3})\s*(d|day|days|w|wk|wks|week|weeks|m|mo|month|months)?\.?\s*$/i.exec(String(text || ''));
  if (!m) return null;
  const n = Number(m[1]), u = (m[2] || 'd').toLowerCase();
  const days = u.startsWith('w') ? n * 7 : (u === 'm' || u.startsWith('mo')) ? n * 30 : n;
  return days >= 1 && days <= 365 ? days : null;
}
export const DURATION_UNITS = [['days', 1], ['weeks', 7], ['months', 30]];
