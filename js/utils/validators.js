// Centralized input validation + output escaping helpers.
// Consolidates checks that were previously duplicated inline across
// signup.html, register.html, and login.js.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// eslint-disable-next-line security/detect-unsafe-regex -- reviewed: linear-time (bounded optional prefix + fixed-length digit match), no nested/overlapping repetition, not vulnerable to ReDoS
const PHONE_RE = /^(\+91[\-\s]?)?[6-9]\d{9}$/;

export function isValidEmail(email) {
  return EMAIL_RE.test(String(email ?? '').trim());
}

export function isValidPhone(phone) {
  return PHONE_RE.test(String(phone ?? '').trim().replace(/\s+/g, ''));
}

// Length + complexity (upper, lower, digit, special char) — CERT-In
// Application Security Guidelines §4.1 calls for length AND complexity,
// not length alone.
export function validatePassword(pw) {
  const s = String(pw ?? '');
  if (s.length < 8)            return { valid: false, message: 'Password must be at least 8 characters.' };
  if (!/[a-z]/.test(s))        return { valid: false, message: 'Password must include a lowercase letter.' };
  if (!/[A-Z]/.test(s))        return { valid: false, message: 'Password must include an uppercase letter.' };
  if (!/[0-9]/.test(s))        return { valid: false, message: 'Password must include a number.' };
  if (!/[^a-zA-Z0-9]/.test(s)) return { valid: false, message: 'Password must include a special character.' };
  return { valid: true, message: '' };
}

// A2d 408 (TODO §873): THE way to search several columns with words a person typed, for supabase .or(...).
// A comma, a bracket, a dot or a colon in the typed text would otherwise change the FILTER's structure (PostgREST's "logic tree"),
// not only its value. Each value is put in double quotes (PostgREST's rule for reserved characters); " and \ and the wildcards
// % * are dropped from the typed text; at most 60 characters; fewer than `min` characters -> null (the caller shows nothing).
// orIlike(['name', 'phone'], q) -> 'name.ilike."%q%",phone.ilike."%q%"'. terms: one string or several (e.g. a spelling variant).
export function orIlike(columns, terms, { min = 2, max = 60 } = {}) {
  for (const c of columns) if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw new Error('orIlike: not a column name: ' + c);
  const words = [...new Set((Array.isArray(terms) ? terms : [terms])
    .map(t => String(t ?? '').replace(/["\\%*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max))
    .filter(w => w.length >= min))];
  if (!words.length) return null;
  return words.flatMap(w => columns.map(c => `${c}.ilike."%${w}%"`)).join(',');
}

// Session 385b (audit M3): a stored link is used as an href only when it is an absolute http(s) address; otherwise ''.
export function safeHttpUrl(u) {
  const s = String(u ?? '').trim();
  if (!s) return '';
  try { const x = new URL(s); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch { return ''; }
}

// THE shared escaping helper (A2d 408, TODO §874): any value from the server or from a person (a name, a title, a note, a test
// name ...) placed into an HTML string -- innerHTML / outerHTML / insertAdjacentHTML, or a template that builds markup -- goes
// through escapeHtml(), in element text and inside a quoted attribute value (it escapes & < > " '). Better still: DOM nodes +
// textContent. scripts/check-874-html-escape.mjs fails on a NEW unescaped interpolation (its baseline lists the old ones).
export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
