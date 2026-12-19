// Local-calendar-day date helpers.
//
// `new Date().toISOString().slice(0,10)` (and the equivalent `.split('T')[0]`) is a common
// idiom for "today as YYYY-MM-DD" used all over this codebase, but it is wrong: toISOString()
// always renders in UTC, so it silently returns YESTERDAY's calendar date for any local time
// between midnight and the local UTC offset (00:00-05:30 for India Standard Time, this
// platform's primary timezone). The same problem hits any Date object built from local
// y/m/d values (e.g. `new Date(y, m, d)`) once it's serialized via toISOString() instead of
// a local formatter.
//
// Use these helpers instead, everywhere "today" or "this Date, as a local calendar day" is
// meant -- never the UTC calendar day. First identified and worked around in
// reception.js/nursing-admin.js's Reception Coverage Duty feature (Session 205); this module
// is the platform-wide fix.

// TODO §59 (1 Oct 2026): these two now return the Asia/Kolkata calendar date, not the device
// clock's — so "today" is right even on a device set to UTC or another zone, between 00:00 and
// 05:30 IST included. On an IST device the result is identical to before. Every existing caller
// (~275) gets this through these names; new code may call istDateStr()/todayISTStr() directly.
export function localDateStr(date = new Date()) {
  return istDateStr(date);
}

export function todayLocalStr() {
  return todayISTStr();
}

// Last calendar day of a 'YYYY-MM' month, as 'YYYY-MM-DD'. A fixed month + '-31' is an invalid
// date for 30-day months and February (e.g. '2026-09-31'), which Postgres rejects with HTTP 400.
export function monthEndStr(month) {
  const [y, m] = String(month).split('-').map(Number);
  return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}

// Asia/Kolkata-forced variants -- for the few screens (e.g. doctor.html's My Patients tab)
// where "today" must mean the IST calendar day regardless of the browser/OS clock's own
// timezone, not just whatever zone the machine happens to be set to.
const IST_TZ = 'Asia/Kolkata';

export function istDateStr(date = new Date()) {
  return (date instanceof Date ? date : new Date(date)).toLocaleDateString('en-CA', { timeZone: IST_TZ });
}

export function todayISTStr() {
  return istDateStr(new Date());
}

// A2d 408 (§852): 'YYYY-MM-DD' plus n calendar days -> 'YYYY-MM-DD'. Pure calendar arithmetic (no clock, no device time zone):
// the shared step of every day-by-day queue (lab / imaging, teaching OPD). '' or a malformed value -> ''.
export function shiftDateStr(dateStr, n) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return '';
  const t = Date.UTC(+dateStr.slice(0, 4), +dateStr.slice(5, 7) - 1, +dateStr.slice(8, 10)) + Number(n || 0) * 86400000;
  return new Date(t).toISOString().slice(0, 10);   // a UTC-midnight calendar date, not "now" (dateUtils is the one place this is allowed)
}

// UTC instant bounds [startUTC, endUTC) covering one IST calendar day (fixed UTC+5:30,
// no DST) -- for filtering a timestamptz column to that day without a UTC-boundary bug.
export function istDayRangeUTC(dateStr) {
  const start = new Date(`${dateStr}T00:00:00+05:30`);
  return { startUTC: start.toISOString(), endUTC: new Date(start.getTime() + 24 * 60 * 60 * 1000).toISOString() };
}

// Start instant of an IST day / end instant (exclusive) of an IST day, for .gte()/.lt() filters
// on timestamptz columns over a 'from'..'to' date range. A naive `date + 'T00:00:00'` is read
// by the database (TimeZone = UTC) as UTC, so "today" used to run 05:30 → 05:30 IST.
export function istDayStartUTC(dateStr) { return istDayRangeUTC(dateStr).startUTC; }
export function istDayEndUTC(dateStr)   { return istDayRangeUTC(dateStr).endUTC; }

// 'YYYY-MM' of the IST month (default: now). toISOString().slice(0,7) gave last month on the
// 1st between 00:00 and 05:30 IST.
export function istMonthStr(date = new Date()) {
  return istDateStr(date).slice(0, 7);
}

// <input type="datetime-local"> value ('YYYY-MM-DDTHH:mm') showing a moment in IST wall-clock
// time (default: now). toISOString().slice(0,16) showed UTC wall-clock time — 5h30m behind —
// and since the input is saved back as local time, a default or edited value was stored 5h30m
// earlier than it really was.
export function istDateTimeLocalStr(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

// The reverse: a datetime-local value typed/shown in IST → ISO instant for a timestamptz column,
// independent of the device's own timezone (new Date(value) would use the device's zone).
export function istInputToISO(value) {
  if (!value) return null;
  return new Date(`${value.length === 16 ? value + ':00' : value}+05:30`).toISOString();
}

// ── IST display (A2a, owner decision 22, 16 Dec 2026; Pilot Launch Checklist item 45) ──
// Every date / time a page SHOWS is in IST, whatever the device's own zone. Timestamps (timestamptz values, Date objects, "now")
// are formatted with timeZone Asia/Kolkata. A pure calendar date 'YYYY-MM-DD' (a `date` column) is shown as exactly that day on
// every device (formatted as a UTC calendar day, never shifted). Options and locale are the caller's, as toLocale*String takes them.
const _CAL_DAY = /^\d{4}-\d{2}-\d{2}$/;
function _istFormat(value, kind, opts = {}, locale = 'en-IN') {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string' && _CAL_DAY.test(value)) {
    const d = new Date(`${value}T00:00:00Z`);
    if (isNaN(d)) return '';
    return kind === 'time' ? '' : d[kind === 'date' ? 'toLocaleDateString' : 'toLocaleString'](locale, { ...opts, timeZone: 'UTC' });
  }
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d)) return '';
  const fn = kind === 'date' ? 'toLocaleDateString' : kind === 'time' ? 'toLocaleTimeString' : 'toLocaleString';
  return d[fn](locale, { ...opts, timeZone: IST_TZ });
}
// Date part in IST, e.g. fmtISTDate(row.created_at, { day: '2-digit', month: 'short', year: 'numeric' }) -> "16 Dec 2026".
export function fmtISTDate(value, opts = {}, locale = 'en-IN') { return _istFormat(value, 'date', opts, locale); }
// Time part in IST, e.g. fmtISTTime(row.created_at, { hour: '2-digit', minute: '2-digit' }) -> "09:41 am". '' for a bare date.
export function fmtISTTime(value, opts = {}, locale = 'en-IN') { return _istFormat(value, 'time', opts, locale); }
// Date and time in IST (toLocaleString), e.g. fmtISTDateTime(row.released_at) -> "16/12/2026, 9:41:07 am".
export function fmtISTDateTime(value, opts = {}, locale = 'en-IN') { return _istFormat(value, 'datetime', opts, locale); }

// The IST calendar day ('YYYY-MM-DD') of a timestamp, or the value itself when it is already a calendar date; '' when empty.
// Replaces ts.slice(0, 10), which is the UTC day (yesterday between 00:00 and 05:30 IST). Unlike istDateStr(), an empty value
// is NOT "today".
export function istDateOf(value) {
  if (value === null || value === undefined || value === '') return '';
  const s = String(value);
  if (_CAL_DAY.test(s)) return s;
  const d = value instanceof Date ? value : new Date(value);
  return isNaN(d) ? '' : istDateStr(d);
}

// The IST wall-clock hour and minute of a moment (default: now), whatever the device's zone -- for shift / greeting / "now" boxes
// that used date.getHours() (the device's own clock).
export function istHourMinute(date = new Date()) {
  const t = istDateTimeLocalStr(date);
  return { h: Number(t.slice(11, 13)), m: Number(t.slice(14, 16)), hhmm: t.slice(11, 16) };
}
