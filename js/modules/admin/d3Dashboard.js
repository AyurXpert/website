// D3 Super Admin Dashboard (spec docs/handoff/d3_build_spec_2026-12-06.md §2.6) -- the drawing only. admin.js reads the data
// (the sources the spec names) and hands it here; a figure that could not be read arrives as null and is shown as
// "could not load", never 0 / ₹0 (rule 7). Every clickable is a <button data-onclick="d3Go" data-onclick-a0="<route>"> (admin.js
// defines d3Go) or an <a href>. Built from DOM nodes + textContent only.

import { HOSPITAL_OCCUPANCY_TARGET, NCISM_IPD_OCCUPANCY_MIN, ncismOccupancyMin, isCensusBed, bedDaysByDept, periodDaysInclusive,
  bedDayOccupancy, openAdmissionsByDept, OCC_DATA_CHECK } from '../../config/ncism.js';

// the hospital's own target line (owner, 7 Dec 2026) for the bands and the department colours (spec §1.6) -- not an NCISM rule
export const HOSPITAL_LINE_PCT = HOSPITAL_OCCUPANCY_TARGET;

const NO_LOAD = 'could not load';

export function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'go') { e.dataset.onclick = 'd3Go'; e.dataset.onclickA0 = v; if (tag === 'button') e.type = 'button'; }
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}

const inr = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const pctOf = (a, b) => (b > 0 ? Math.round(a * 100 / b) : null);
export const pctClass = p => (p == null ? '' : p >= HOSPITAL_LINE_PCT ? 'd3-pct-ok' : p >= 50 ? 'd3-pct-amber' : 'd3-pct-low');

// ── the left menu (owner's list, spec §2.6). Department health / Staff performance are post-demo (OD3): not listed (K5) ──
export function adminMenuGroups({ isOverseer, hasHr, hasFinance, showLeave, ncismDue }) {
  return [
    { label: 'Overview', items: [
      { key: 'dashboard', label: 'Dashboard', icon: '📊' },
      { key: 'needs', label: 'Needs my decision', icon: '⚖️', title: 'Counts of what is waiting (not only what you may decide)' },
      { key: 'accounts', label: 'Accounts', icon: '💰' },
      hasFinance && { key: 'finance', label: 'Finance', icon: '💵', href: 'finance.html', external: true },
      // OD4 (owner, 7 Dec 2026): Finance › Deposit waivers when this account can open Finance (the same rule as the Finance item:
      // the module; every admin.html account is a Super Admin / Dept Admin, both in finance.html's access list) -- else the card on this page
      isOverseer && (hasFinance ? { key: 'deposit-waivers', label: 'Deposit waivers', icon: '🛏️', href: 'finance.html?open=depwaivers', external: true }
        : { key: 'deposit-waivers', label: 'Deposit waivers', icon: '🛏️' }),
    ] },
    { label: 'People', items: [
      { key: 'staff-hr', label: 'Staff & HR', icon: '👥' },
      { key: 'org-staff', label: 'Organisation staff', icon: '🏢' },
      hasHr && { key: 'credentials', label: 'Credentials', icon: '🏅', href: 'hr.html#credentials', external: true },
      showLeave && { key: 'leave', label: 'Leave & holidays', icon: '📅' },
    ] },
    { label: 'Hospital', items: [
      { key: 'reception', label: 'Reception', icon: '🏥', href: 'reception.html', external: true },
      { key: 'departments', label: 'Departments', icon: '🏛️' },
      { key: 'dept-beds', label: 'Dept & beds', icon: '🛏️', href: 'bed-admin.html', external: true },
      { key: 'opd-setup', label: 'OPD setup', icon: '⚙️', href: 'opd-admin.html', external: true },
      { key: 'fees', label: 'Fee structure', icon: '🧾', href: 'fee-admin.html', external: true },
      { key: 'packages', label: 'Packages', icon: '📦' },
      { key: 'infrastructure', label: 'Infrastructure', icon: '🏗️' },
    ] },
    { label: 'Compliance & reports', items: [
      { key: 'ncism-compliance', label: 'NCISM compliance', icon: '📋', href: 'ncism-compliance.html', external: true },
      { key: 'monthly', label: 'Monthly report', icon: '📈' },
      { key: 'ncism-reports', label: 'NCISM reports', icon: '📤', soon: ncismDue ? 'due 10th' : null },
      { key: 'nabh', label: 'NABH', icon: '🏅' },
    ] },
    { label: 'Settings', items: [
      { key: 'org-profile', label: 'Organisation profile', icon: '🏢' },
      { key: 'modules', label: 'Feature modules', icon: '🔧' },
      { key: 'subscription', label: 'Subscription', icon: '💳' },
      { key: 'abdm', label: 'ABDM (view only)', icon: '🏛️' },
    ] },
  ];
}
export const ADMIN_MENU_FOOTER = [
  { key: 'copy-code', label: 'Copy organisation code', icon: '📋' },
  { key: 'user-guide', label: 'User guide', icon: '📖', href: 'user-guide/tenant-admin.html', newTab: true },
];

// ── Needs my decision: 6 tiles, each "N waiting" (spec: what is waiting, not what this person may decide -- §774 / NMD inbox post-demo) ──
export function renderNmd(container, tiles) {
  const known = tiles.filter(t => t.count != null);
  const total = known.reduce((n, t) => n + Number(t.count), 0);
  const failed = tiles.length - known.length;
  const head = h('div', { class: 'd3-card-h' },
    h('span', { text: 'Needs my decision' }),
    h('span', { class: 'd3-card-sub', text: `${total} waiting${failed ? ` · ${failed} could not load` : ''}` }));
  // owner review 7 Dec (as on the approved boards): compact TERRACOTTA cards -- the icon, the title with the "waiting · where" line under it,
  // the count badge on the right; the urgent variant (d3-urgent, set by the page) stays red with the word "Urgent" in its line
  const grid = h('div', { class: 'd3-nmd-grid' }, tiles.map(t =>
    h('button', { class: 'd3-alert d3-lift d3-nmd-tile', go: t.go, 'data-nmd': t.key, 'aria-label': `${t.label}: ${t.count == null ? NO_LOAD : t.count + ' waiting'}. Open` },
      h('span', { class: 'd3-alert-icon', 'aria-hidden': 'true', text: t.icon }),
      h('span', { class: 'd3-alert-body' },
        h('span', { class: 'd3-nmd-title', text: t.label }),
        h('span', { class: 'd3-kpi-sub', text: t.count == null ? t.where : `waiting · ${t.where}` })),
      t.count == null ? h('span', { class: 'd3-kpi-error', text: NO_LOAD }) : h('span', { class: 'd3-kpi-value d3-nmd-count', text: String(t.count) }))));
  container.replaceChildren(head, grid);
  return failed === tiles.length ? null : total;
}

function bar(pct, label) {
  const fill = h('div', { class: 'd3-bar-fill' });
  fill.style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;   // CSSOM, not a style="" string
  const marker = h('div', { class: 'd3-bar-marker' });
  marker.style.left = `${HOSPITAL_LINE_PCT}%`;
  return h('div', { class: 'd3-bar', role: 'img', 'aria-label': label }, fill, marker);
}
const fig = (label, value) => h('div', {}, h('div', { class: 'd3-band-fig-label', text: label }),
  h('div', { class: 'd3-band-fig-value', text: value == null ? '—' : String(value) }));

// NCISM OPD · HOSPITAL: seen today vs the day's target (ncism_opd_daily), the month's average per OPD day
export function opdBand({ seen, target, monthAvg, scope = 'HOSPITAL' }) {
  const p = seen != null && target ? pctOf(seen, target) : null;
  const need = p != null && p < HOSPITAL_LINE_PCT ? Math.max(Math.ceil(target * HOSPITAL_LINE_PCT / 100) - seen, 0) : 0;
  const band = h('div', { class: 'd3-band', 'data-band': 'opd' },
    h('span', { class: 'd3-band-pill', text: `NCISM OPD · ${String(scope).toUpperCase()} · TODAY` }),
    h('div', { class: 'd3-band-sub', text: seen == null ? `The NCISM OPD count ${NO_LOAD} — no figure is shown.`
      : target ? 'Patients seen today (the NCISM count) against the day\'s target' : 'No OPD target is set for today' }),
    h('div', { class: 'd3-band-figs' }, fig('Seen today', seen), fig('Target', target || '—'), fig('% of target', p == null ? '—' : p + '%'),
      fig('This month, avg / day', monthAvg)));
  if (p != null) band.append(
    h('div', { class: 'd3-bar-legend' }, h('span', { text: `${p}% of target` }),
      need > 0 ? h('span', { class: 'd3-below', text: `${need} more to ${HOSPITAL_LINE_PCT}%` }) : h('span', { text: `${HOSPITAL_LINE_PCT}% line reached` })),
    bar(p, `${p}% of target; the line is ${HOSPITAL_LINE_PCT}%`));
  return band;
}

// NCISM IPD · HOSPITAL (owner, 7 Dec 2026): beds in use now = a snapshot, compared only with the hospital's own 75 % line; this
// month's AVERAGE (Table-9 bed days, the NCISM Compliance arithmetic) is the only figure compared with the NCISM minimum (yearly average)
// monthCheck (owner, 8 Dec 2026): the month's average would be over 100 % -> "data check needed" + the reason, never the figure
export function ipdBand({ occupied, total, monthAvg, monthCheck = null, scope = 'HOSPITAL', ncismMin = NCISM_IPD_OCCUPANCY_MIN.ug, extra = null }) {
  const p = occupied != null && total ? pctOf(occupied, total) : null;
  const min = ncismMin;
  const band = h('div', { class: 'd3-band', 'data-band': 'ipd' },
    h('span', { class: 'd3-band-pill', text: `NCISM IPD · ${String(scope).toUpperCase()}` }),
    h('div', { class: 'd3-band-sub', text: occupied == null || total == null ? `The bed count ${NO_LOAD} — no figure is shown.`
      : total ? `NCISM minimum ${min} % as a yearly average${scope === 'HOSPITAL' ? ` (PG departments ${NCISM_IPD_OCCUPANCY_MIN.pg} %)` : ''}; the bar is today, against the hospital's own ${HOSPITAL_LINE_PCT} % target`
      : 'No IPD beds are set up yet' }),
    h('div', { class: 'd3-band-figs' }, fig('Beds occupied now', occupied), fig('Beds', total), fig('Occupancy today', p == null ? '—' : p + '%'),
      fig('This month, average', monthCheck ? OCC_DATA_CHECK : monthAvg == null ? '—' : monthAvg + '%'), ...(extra ? [fig(extra.label, extra.value)] : [])));
  if (monthCheck) band.append(h('div', { class: 'd3-band-warn', 'data-occ-check': 'ipd',
    text: `This month's average cannot be right (over 100 %) — ${OCC_DATA_CHECK}: ${monthCheck}.` }));
  else if (monthAvg != null && monthAvg < min) band.append(h('div', { class: 'd3-band-warn', 'data-ncism-warn': 'ipd',
    text: `This month's average ${monthAvg} % is below the NCISM minimum of ${min} % (yearly average).` }));
  if (p != null) band.append(
    h('div', { class: 'd3-bar-legend' }, h('span', { text: `${p}% occupied today` }),
      p < HOSPITAL_LINE_PCT ? h('span', { class: 'd3-below', text: `${Math.max(Math.ceil(total * HOSPITAL_LINE_PCT / 100) - occupied, 0)} more beds to the ${HOSPITAL_LINE_PCT}% hospital target` })
        : h('span', { text: `hospital target ${HOSPITAL_LINE_PCT}% reached` })),
    bar(p, `${p}% of beds occupied today; the hospital target line is ${HOSPITAL_LINE_PCT}%`));
  return band;
}
// the 6 KPI tiles: { key, label, value (formatted or null), sub, go }
export function renderKpis(container, tiles) {
  container.className = 'd3-grid d3-grid-6';
  container.replaceChildren(...tiles.map(t =>
    h('button', { class: 'd3-kpi d3-lift', go: t.go, 'data-kpi': t.key },
      h('span', { class: 'd3-kpi-label', text: t.label }),
      t.value == null ? h('span', { class: 'd3-kpi-error', text: NO_LOAD }) : h('span', { class: 'd3-kpi-value', text: String(t.value) }),
      h('span', { class: 'd3-kpi-sub', text: t.value == null ? (t.failSub || 'not shown') : t.sub }),
      h('span', { class: 'd3-open-link', text: 'Open ›' }))));
}
export const money = v => (v == null ? null : inr(v));

// Departments today: rows [{ name, seen, target, beds, occupied, monthAvg, ncismMin }] -- seen / target = ncism_opd_dept_daily, beds = census
// beds per department, monthAvg = this month's bed-day average (only it is compared with the department's NCISM minimum)
export function renderDeptTable(container, rows, { failed } = {}) {
  const head = h('div', { class: 'd3-card-h' }, h('span', { text: 'Departments today' }),
    h('span', { class: 'd3-card-sub', text: `colours: hospital target green ≥ ${HOSPITAL_LINE_PCT}% · amber 50–${HOSPITAL_LINE_PCT - 1}% · red < 50%; NCISM minimum = yearly average` }));
  if (failed) { container.replaceChildren(head, h('p', { class: 'd3-kpi-error', text: `The department figures ${NO_LOAD}.` })); return; }
  if (!rows.length) { container.replaceChildren(head, h('p', { class: 'd3-muted', text: 'No clinical department with an OPD count today.' })); return; }
  const th = t => h('th', { scope: 'col', text: t });
  const pctCell = p => h('td', { class: 'd3-num ' + pctClass(p), text: p == null ? '—' : p + '%' });
  const body = rows.map(r => {
    const op = r.target ? pctOf(r.seen, r.target) : null;
    const bp = r.beds ? pctOf(r.occupied, r.beds) : null;
    const below = !r.monthCheck && r.monthAvg != null && r.ncismMin != null && r.monthAvg < r.ncismMin;
    return h('tr', {},
      h('th', { scope: 'row', text: r.name }),
      h('td', { class: 'd3-num', text: `${r.seen} / ${r.target ?? '—'}` }), pctCell(op),
      h('td', { class: 'd3-num', text: r.beds ? `${r.occupied} / ${r.beds}` : '—' }), pctCell(bp),
      r.monthCheck
        ? h('td', { class: 'd3-num', 'data-occ-check': 'dept' }, h('span', { text: OCC_DATA_CHECK }), h('span', { class: 'd3-occ-reason', text: r.monthCheck }))
        : h('td', { class: 'd3-num ' + pctClass(r.monthAvg), 'data-ncism-warn': below ? 'dept' : null,
          text: r.monthAvg == null ? '—' : `${r.monthAvg}%` + (below ? ` · below NCISM ${r.ncismMin}% (yearly avg)` : '') }),
      h('td', {}, h('button', { class: 'd3-btn d3-btn-outline d3-btn-sm', go: 'departments', 'aria-label': `Open ${r.name}`, text: 'Open ›' })));
  });
  container.replaceChildren(head, h('div', { class: 'd3-table-wrap' }, h('table', { class: 'd3-table' },
    h('thead', {}, h('tr', {}, th('Department'), th('OPD seen / target'), th('OPD %'), th('Beds occupied'), th('Occupancy today'), th('This month avg'), h('th', { scope: 'col' }, h('span', { class: 'd3-sr-only', text: 'Open' })))),
    h('tbody', {}, body))));
}

// the 3 small cards: NCISM setup (from the checklist the page already draws), NABH, Subscription
export function renderSmallCards(container, { setup, nabh, sub }) {
  const card = (title, lines, go, label) => h('div', { class: 'd3-card' },
    h('div', { class: 'd3-card-h' }, h('span', { text: title })),
    ...lines.map(l => h('p', { class: l.cls || '', text: l.text })),
    h('button', { class: 'd3-btn d3-btn-outline d3-btn-sm', go, text: label || 'Open ›' }));
  const cards = [];
  if (setup) cards.push(card('NCISM setup', setup.total
    ? [{ text: `${setup.done} / ${setup.total} complete` }, { text: setup.total - setup.done ? `${setup.total - setup.done} gap${setup.total - setup.done > 1 ? 's' : ''}` : 'No gaps', cls: 'd3-muted' }]
    : [{ text: 'The checklist is still loading or could not load.', cls: 'd3-muted' }], 'ncism-setup', 'Open ›'));
  cards.push(card('NABH', [{ text: nabh.level }, { text: nabh.expiry ? `Valid until ${nabh.expiry}` : 'No expiry recorded', cls: 'd3-muted' }], 'nabh', 'Open ›'));
  cards.push(card('Subscription', [{ text: sub.plan }, { text: sub.line, cls: 'd3-muted' }], 'subscription', 'Open ›'));
  container.className = 'd3-grid d3-grid-3';
  container.replaceChildren(...cards);
}

// ── the hospital figures shared by the Super Admin Dashboard and the MS desk (one read, one rule) ─────────────────────────────
// OPD: ncism_opd_daily (month to date) + ncism_opd_dept_daily (today); IPD: census beds (isCensusBed) + this month's Table-9 bed-day
// AVERAGE (bedDaysByDept, the NCISM Compliance arithmetic) -- the only figure compared with the NCISM minimum (owner, 7 Dec 2026).
// A read that failed comes back as null (shown "could not load", never 0).
// the hospital OPD band's figures from ncism_opd_daily(month start .. today): seen today, the day's target, this month's average per OPD
// day (OPD days only) -- ONE rule for the Super Admin Dashboard, the MS desk and Screening (owner OD14, 7 Dec 2026)
export function opdFromDaily(rows, today, { seenToday, fallbackTarget } = {}) {
  const opd = { seen: seenToday === undefined ? null : seenToday, target: fallbackTarget || null, monthAvg: null };
  const d = rows.find(r => r.day === today);
  if (seenToday === undefined) opd.seen = d ? Number(d.total || 0) : 0;
  if (d && d.target != null) opd.target = Number(d.target);
  const days = rows.filter(r => r.is_opd_day !== false && r.day <= today);
  opd.monthAvg = days.length ? Math.round(days.reduce((n, r) => n + Number(r.total || 0), 0) / days.length) : null;
  return opd;
}
export async function loadHospitalFigures({ supabase, fetchAllRows, tenantId, today, monthFrom, monthFromUtc, seenToday, fallbackTarget }) {
  const [opdMonth, deptDay, bedRows, deptRows, admMonth] = await Promise.all([
    supabase.rpc('ncism_opd_daily', { p_from: monthFrom, p_to: today }),
    supabase.rpc('ncism_opd_dept_daily', { p_from: today, p_to: today }),
    fetchAllRows(() => supabase.from('beds').select('department_id,status,bed_type').eq('tenant_id', tenantId)),
    supabase.from('departments').select('id,name,is_pg_dept').eq('tenant_id', tenantId).eq('is_active', true),
    fetchAllRows(() => supabase.from('ipd_admissions').select('id,department_id,admitted_at,discharged_at').eq('tenant_id', tenantId)
      .lte('admitted_at', today + 'T23:59:59.999+05:30').or(`discharged_at.is.null,discharged_at.gte.${monthFromUtc}`)),
  ]);
  const okRpc = r => r && !r.error && Array.isArray(r.data);
  // OPD band
  const opd = okRpc(opdMonth) ? opdFromDaily(opdMonth.data, today, { seenToday, fallbackTarget })
    : { seen: seenToday === undefined ? null : seenToday, target: fallbackTarget || null, monthAvg: null };
  // IPD: census beds now + this month's average
  const bedsOk = !bedRows.error;
  const bedList = (bedRows.data || []).filter(isCensusBed);
  const bedsBy = new Map();
  for (const b of bedList) { const x = bedsBy.get(b.department_id) || { beds: 0, occupied: 0 }; x.beds++; if (b.status === 'occupied') x.occupied++; bedsBy.set(b.department_id, x); }
  const nDays = periodDaysInclusive(monthFrom, today);
  const bedDays = admMonth.error || !bedsOk ? null : bedDaysByDept(admMonth.data || [], monthFrom, today);
  // ONE occupancy rule (ncism.js bedDayOccupancy): over 100 % = "data check needed" + the reason (owner, 8 Dec 2026)
  const openBy = bedDays == null ? {} : openAdmissionsByDept(admMonth.data || []);
  const occ = (days, beds, open) => (days == null ? { pct: null, check: null } : bedDayOccupancy(days, beds, nDays, open));
  const hosp = occ(bedDays == null ? null : Object.values(bedDays).reduce((n, d) => n + d, 0), bedList.length, Object.values(openBy).reduce((n, x) => n + x, 0));
  const ipd = { occupied: bedsOk ? bedList.filter(b => b.status === 'occupied').length : null, total: bedsOk ? bedList.length : null,
    monthAvg: hosp.pct, monthCheck: hosp.check };
  // Departments today
  const deptOk = okRpc(deptDay) && !deptRows.error;
  const deptById = new Map((deptRows.data || []).map(d => [d.id, d]));
  const rows = new Map();
  for (const r of (deptOk ? deptDay.data : [])) rows.set(r.department_id, { name: r.department_name || deptById.get(r.department_id)?.name || '—',
    seen: Number(r.seen || 0), target: r.target == null ? null : Number(r.target), beds: 0, occupied: 0 });
  if (deptOk && bedsOk) for (const [id, x] of bedsBy) {
    if (!id || !deptById.has(id)) continue;
    rows.set(id, { ...(rows.get(id) || { name: deptById.get(id).name, seen: 0, target: null, beds: 0, occupied: 0 }), ...x });
  }
  for (const [id, r] of rows) { const o = occ(bedDays == null ? null : bedDays[id] || 0, r.beds, openBy[id] || 0);
    rows.set(id, { ...r, ncismMin: ncismOccupancyMin(deptById.get(id)), monthAvg: o.pct, monthCheck: o.check }); }
  const depts = deptOk ? [...rows.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))) : null;
  return { opd, ipd, depts, below: depts ? depts.filter(r => r.target && r.seen < r.target).length : null };
}

// ── Session 409g (§943-W1 piece 4): the onboarding checks (onboarding_checks(), the active Super Admin) -- shown ONLY while a check
// fails or warns, or "could not load" when it could not be read (never hidden on an error). Each item carries its level in WORDS
// ("Not set up" / "Check"), never colour alone, and opens the page where it is fixed.
const ONB_FIX = { emergency_opd: { go: 'page:opd-admin.html', label: 'Open OPD setup' }, department_opd: { go: 'page:opd-admin.html', label: 'Open OPD setup' } };
export function renderOnboarding(container, rows, { failed = false } = {}) {
  if (!container) return 0;
  if (failed) {
    container.replaceChildren(h('div', { class: 'd3-alert d3-urgent', role: 'status' },
      h('span', { class: 'd3-alert-icon', 'aria-hidden': 'true', text: '!' }),
      h('div', { class: 'd3-alert-body' },
        h('div', { class: 'd3-alert-text', text: 'Onboarding checks: ' + NO_LOAD + '. Refresh the page; if it stays, tell the platform support.' }))));
    container.hidden = false;
    return null;
  }
  const open = (rows || []).filter(r => r.level === 'fail' || r.level === 'warn');
  if (!open.length) { container.replaceChildren(); container.hidden = true; return 0; }
  container.replaceChildren(h('div', { class: 'd3-card-h' }, h('span', { text: 'Onboarding checks' }),
      h('span', { class: 'd3-card-sub', text: `${open.length} to set up before go-live` })),
    ...open.map(r => {
      const fix = ONB_FIX[r.code];
      return h('div', { class: 'd3-alert' + (r.level === 'fail' ? ' d3-urgent' : ''), 'data-onboarding-code': r.code, 'data-onboarding-level': r.level },
        h('span', { class: 'd3-alert-icon', 'aria-hidden': 'true', text: r.level === 'fail' ? '!' : 'i' }),
        h('div', { class: 'd3-alert-body' },
          h('div', { class: 'd3-alert-count', text: (r.level === 'fail' ? 'Not set up: ' : 'Check: ') + (r.title || r.code) }),
          h('div', { class: 'd3-alert-text', text: r.detail || '' })),
        fix ? h('button', { class: 'd3-pill-open', go: fix.go, text: fix.label }) : null);
    }));
  container.hidden = false;
  return open.length;
}
