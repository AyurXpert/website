// Session 404 (A2b, owner decisions 5 / 6 / 9 / 10 + Q2 / Q3 / Q6, 16 Dec 2026): the page twins of the server's lab rules -- the SERVER
// decides (_lab_order_columns, _lab_item_columns, _lab_404_release_check); these only show the rule before a click:
//   * a result / the release needs a collected sample, unless the order is an outside-lab order or every test is point-of-care (§815)
//   * a number outside the test's impossible range (or 0-100 for a % test) is refused; outside the plausible range it needs the
//     "value re-checked" tick (§671, Q3)
//   * a multi-part test (DLC) = whole-number parts 0-100 that total exactly 100 (§819, decision 9, Q2)

// a result as a plain number, else null -- the same rule as the server's _lab_value_num
export function plainNumber(v) {
  const s = String(v ?? '').trim();
  return /^-?[0-9]+(\.[0-9]+)?$/.test(s) ? Number(s) : null;
}

const isPct = test => String(test?.unit || '').trim() === '%';

// 'impossible' | 'unusual' | '' for a value of a numeric test
export function valueCheck(test, value) {
  if (!test || test.result_type !== 'numeric') return '';
  const v = plainNumber(value);
  if (v === null) return '';
  const lo = test.impossible_low, hi = test.impossible_high;
  if (isPct(test) && (v < 0 || v > 100)) return 'impossible';
  if ((lo !== null && lo !== undefined && v < Number(lo)) || (hi !== null && hi !== undefined && v > Number(hi))) return 'impossible';
  const pl = test.plausible_low, ph = test.plausible_high;
  if ((pl !== null && pl !== undefined && v < Number(pl)) || (ph !== null && ph !== undefined && v > Number(ph))) return 'unusual';
  return '';
}

// "allowed 0 to 25 · re-check outside 3 to 22" (empty when the test has no limits)
export function limitsText(test) {
  if (!test || test.result_type !== 'numeric') return '';
  const r = (a, b) => (a === null || a === undefined) && (b === null || b === undefined) ? '' : `${a ?? '…'} to ${b ?? '…'}`;
  const imp = isPct(test) ? r(Math.max(Number(test.impossible_low ?? 0), 0), Math.min(Number(test.impossible_high ?? 100), 100))
                          : r(test.impossible_low, test.impossible_high);
  const pla = r(test.plausible_low, test.plausible_high);
  return [imp && 'allowed ' + imp, pla && 're-check outside ' + pla].filter(Boolean).join(' · ');
}

// true when this order still needs "✓ Mark Collected" before results / the release
export function needsCollection(order, items, findTestFn) {
  if (!order || order.collected_at || order.performed_outside) return false;
  const list = items || [];
  if (list.length && list.every(i => findTestFn(i)?.point_of_care === true)) return false;
  return true;
}

// the parts of a multi-part result: { ok, total, missing: [names], bad: [names] }; parts = [{code, name}], vals = {code: text}
export function partsCheck(parts, vals) {
  let total = 0; const missing = [], bad = [];
  for (const p of parts || []) {
    const s = String(vals?.[p.code] ?? '').trim();
    if (s === '') { missing.push(p.name); continue; }
    if (!/^[0-9]{1,3}$/.test(s) || Number(s) > 100) { bad.push(p.name); continue; }
    total += Number(s);
  }
  return { ok: !missing.length && !bad.length && total === 100, total, missing, bad };
}
