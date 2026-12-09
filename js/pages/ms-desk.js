// D3 step 3 (spec docs/handoff/d3_build_spec_2026-12-06.md §2.9, owner OD2 / OD7, 6-7 Dec 2026): the Medical Superintendent's desk.
// Today's numbers only (the PRE rows of §2.9); every "Needs my decision" count is labelled "waiting" -- what is waiting, not what this
// person may decide (the server inbox = post-demo, §774). POST figures (remind / take over §771, roster gaps, nursing N / M, median
// wait) are ABSENT, not zero. Menu items whose page the MS cannot open (no dept_admin primary / second role) are hidden (K5 / K7).
// The page is open to doctor + dept_admin (primary or second role); it then needs designation = medical_superintendent. Every
// number comes from a read the server already restricts. Built from DOM nodes + textContent only.
import { requireAuth, getCurrentProfile, getCurrentTenant, getCurrentTenantId, getHomePage } from '../core/auth.js';
import { initNavbar } from '../components/navbar.js';
import { supabase } from '../core/db/supabaseClient.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { fetchAllRows } from '../utils/fetchAllRows.js';
import { istMonthStr, istDayStartUTC, todayISTStr } from '../utils/dateUtils.js';
import { renderD3Menu, setD3Active, setD3Count, d3MenuToggle } from '../components/d3Menu.js';
import { h, renderNmd, opdBand, ipdBand, renderKpis, renderDeptTable, loadHospitalFigures } from '../modules/admin/d3Dashboard.js';

await requireAuth(['doctor', 'dept_admin']);
initNavbar();
wireDelegatedEvents();

const profile  = getCurrentProfile();
const tenant   = getCurrentTenant();
const tenantId = getCurrentTenantId();
const isMs     = profile?.designation === 'medical_superintendent';
const hasRole  = r => profile?.role === 'super_admin' || profile?.role === r || profile?.secondary_role === r;
const DA       = hasRole('dept_admin');   // pages gated to dept_admin: shown only when the MS holds it (spec §2.9 risks, §775)

// ── the menu (owner: Overview · Patient flow · Staff & duty · Money decisions · Quality & compliance · My clinical work) ──
// Department health / Staff performance and the OD7 items are post-demo: not listed.
const MS_MENU = [
  { label: 'Overview', items: [
    { key: 'desk', label: 'MS desk', icon: '🏥' },
    { key: 'needs', label: 'Needs my decision', icon: '⚖️', title: 'Counts of what is waiting (not only what you may decide)' },
  ] },
  { label: 'Patient flow', items: [
    { key: 'emergency', label: 'Emergency admissions', icon: '🚑' },
    { key: 'admissions', label: 'Admissions & beds', icon: '🛏️', href: 'ipd.html', external: true },
    { key: 'screening', label: 'Screening OPD', icon: '🔎', href: 'screening.html', external: true },
    DA && { key: 'opd-doctors', label: "Today's OPD doctors", icon: '⚙️', href: 'opd-admin.html', external: true },
    { key: 'emergency-opd', label: 'Emergency OPD', icon: '🚨', href: 'emergency.html', external: true },
  ] },
  { label: 'Staff & duty', items: [
    DA && { key: 'roster', label: 'Duty roster', icon: '📅', href: 'roster.html', external: true },
    { key: 'screening-duty', label: 'Screening duty', icon: '🧑‍⚕️', href: 'screening.html', external: true },
    DA && { key: 'nursing', label: 'Nursing staffing', icon: '👩‍⚕️', href: 'nursing-admin.html', external: true },
    { key: 'intern-roster', label: 'Intern roster', icon: '🎓', href: 'intern-roster.html', external: true },
    DA && { key: 'leave', label: 'Leave', icon: '🏖️', href: 'hr.html', external: true },
    DA && { key: 'credentials', label: 'Credentials', icon: '🏅', href: 'hr.html#credentials', external: true },
  ] },
  { label: 'Money decisions', items: [
    // owner, 7 Dec 2026: "Deposits due" = admissions waiting for a deposit, decided (waived) at Reception › Admissions; it carries the
    // tile's count. "Deposit waivers" = the report of waivers given: no count. (Reception refuses a doctor-only account at hospitals.)
    DA && { key: 'deposits-due', label: 'Deposits due', icon: '💰', href: 'reception.html#admreq', external: true },
    DA && { key: 'deposit-waivers', label: 'Deposit waivers', icon: '🛏️', href: 'finance.html?open=depwaivers', external: true },   // OD4: Finance opens on the item
    { key: 'fees', label: 'Fees to approve', icon: '🧾', href: 'fee-admin.html', external: true },
    { key: 'ipd-charges', label: 'IPD charge requests', icon: '📝', href: 'ipd.html', external: true },
    DA && { key: 'unpriced', label: 'Unpriced items', icon: '❓', href: 'finance.html#opd-unpriced', external: true },
    DA && { key: 'lab-waivers', label: 'Urgent lab waivers', icon: '🧪', href: 'finance.html', external: true },
  ] },
  { label: 'Quality & compliance', items: [
    DA && { key: 'ncism-compliance', label: 'NCISM compliance', icon: '📋', href: 'ncism-compliance.html', external: true },
    DA && { key: 'quality', label: 'Quality & incidents', icon: '🛡️', href: 'quality.html', external: true },
    DA && { key: 'nabh-kpi', label: 'NABH KPI', icon: '📊', href: 'nabh-kpi.html', external: true },
    DA && { key: 'monthly', label: 'Monthly report', icon: '📈', href: 'admin.html#monthly', external: true },
    { key: 'registers', label: 'OPD / IPD registers', icon: '📚', href: 'opd-register.html', external: true },
    DA && { key: 'sops', label: 'SOPs', icon: '📄', href: 'sop-library.html', external: true },
  ] },
  { label: 'My clinical work', items: [
    { key: 'my-opd', label: 'My OPD queue', icon: '🩺', href: 'doctor.html', external: true },
    { key: 'my-ipd', label: 'My admitted patients', icon: '🛌', href: 'doctor.html', external: true },
  ] },
].map(g => ({ ...g, items: g.items.filter(Boolean) }));

// the pages the desk's tiles open (an allow-list, no pattern)
const MS_TILE_PAGES = new Set(['reception.html#admreq', 'fee-admin.html', 'ipd.html', 'finance.html', 'finance.html#opd-unpriced', 'reception.html',
  'hr.html', 'hr.html#credentials', 'intern-roster.html', 'opd-admin.html', 'screening.html', 'quality.html', 'hai-surveillance.html']);
window.d3MenuToggle = d3MenuToggle;
window.d3Go = function (key) {
  if (typeof key === 'string' && key.startsWith('page:')) {   // a tile's page link: only this site's own pages
    const url = key.slice(5);
    if (MS_TILE_PAGES.has(url)) location.href = url;
    return;
  }
  const to = { desk: null, needs: 'ms-nmd', emergency: 'ms-emergency' }[key];
  if (to === undefined) return;
  setD3Active(key);
  if (to) document.getElementById(to)?.scrollIntoView({ block: 'start' }); else window.scrollTo({ top: 0 });
};
window.msRefresh = () => loadDesk();

if (!isMs) {
  // spec §2.9: the page itself checks the designation (the figures' server reads refuse others anyway)
  document.getElementById('ms-not-ms').hidden = false;
  document.getElementById('ms-not-ms-home').href = getHomePage(profile) === 'ms-desk.html' ? 'doctor.html' : getHomePage(profile);
  document.getElementById('d3-menu').hidden = true;
} else {
  renderD3Menu(document.getElementById('d3-menu'), MS_MENU, { activeKey: 'desk', label: 'MS desk menu' });
  document.getElementById('ms-desk').hidden = false;
  loadDesk();
}

const NO_LOAD = 'could not load';
const ok = r => r && !r.error;
const cnt = r => (ok(r) ? r.count ?? 0 : null);
const len = r => (ok(r) && Array.isArray(r.data) ? r.data.length : null);
const fmtT = iso => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

async function loadDesk() {
  const today = todayISTStr();
  const monthFrom = istMonthStr() + '-01';
  const weekFrom = new Date(Date.parse(today + 'T00:00:00+05:30') - 6 * 86400e3 + 5.5 * 3600e3).toISOString().slice(0, 10);   // the last 7 IST days
  document.getElementById('ms-when').textContent = new Date().toLocaleString('en-IN',
    { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  const head = (q) => q.select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId);

  const [fig, emerg, deposits, feesFinal, ipdReq, unpriced, labOwed, leavePend, creds, interns, incidents, overrides, feedback, griev, hai, opdDocs, scr] = await Promise.all([
    loadHospitalFigures({ supabase, fetchAllRows, tenantId, today, monthFrom, monthFromUtc: istDayStartUTC(monthFrom) }),
    supabase.rpc('list_unconfirmed_emergency_admissions'),
    supabase.rpc('list_awaiting_deposit'),
    head(supabase.from('fee_structures')).eq('approval_status', 'dept_approved'),
    head(supabase.from('pending_approvals')).in('action_type', ['ipd_charge_add', 'ipd_charge_cancel']).eq('status', 'pending'),
    head(supabase.from('ipd_unpriced_items')).is('resolved_at', null),
    supabase.rpc('list_lab_outstanding'),
    head(supabase.from('staff_leaves')).eq('status', 'pending'),
    supabase.rpc('list_pending_professional_credentials'),
    head(supabase.from('pending_approvals')).eq('action_type', 'intern_roster').eq('status', 'pending'),
    head(supabase.from('incident_reports')).in('status', ['open', 'under_review']),
    supabase.rpc('ipd_status_override_list', { p_from: weekFrom, p_to: today }),
    supabase.from('patient_feedback').select('overall_rating,would_recommend').eq('tenant_id', tenantId).gte('submitted_at', istDayStartUTC(weekFrom)),
    supabase.from('patient_grievances').select('status,resolved_date').eq('tenant_id', tenantId).or(`status.in.(received,under_review,escalated),resolved_date.gte.${weekFrom}`),
    head(supabase.from('hai_events')).gte('detected_date', weekFrom),
    supabase.from('opd_doctors').select('doctor_id,active_on').eq('tenant_id', tenantId),
    supabase.rpc('screening_today_stats'),
  ]);

  // ── the two hospital bands (the shared loader, as on the Super Admin Dashboard) ──
  document.getElementById('ms-bands').replaceChildren(opdBand(fig.opd), ipdBand(fig.ipd));

  // ── Needs my decision ("waiting") ──
  const emRows = ok(emerg) ? emerg.data || [] : null;
  const over24 = emRows ? emRows.filter(r => r.overdue).length : 0;
  const tiles = [
    { key: 'emergency', icon: '🚑', label: 'Emergency admissions to confirm', count: emRows ? emRows.length : null, go: 'emergency',
      where: over24 ? `Urgent: ${over24} over 24 h` : 'this desk', urgent: over24 > 0 },
    { key: 'deposits', icon: '🛏️', label: 'Deposits due', count: ok(deposits) ? (deposits.data || []).filter(r => !r.waived).length : null, go: 'page:reception.html#admreq', where: 'Reception › Admissions' },
    { key: 'fees', icon: '🧾', label: 'Fees to approve (final step)', count: cnt(feesFinal), go: 'page:fee-admin.html', where: 'Fee structure' },
    { key: 'ipd-charges', icon: '📝', label: 'IPD charge requests', count: cnt(ipdReq), go: 'page:ipd.html', where: 'IPD › the admission' },
    { key: 'unpriced', icon: '❓', label: 'Unpriced items', count: cnt(unpriced), go: DA ? 'page:finance.html#opd-unpriced' : 'page:ipd.html', where: 'Finance / IPD' },
    { key: 'lab-waivers', icon: '🧪', label: 'Urgent lab waivers', count: ok(labOwed) ? (labOwed.data || []).filter(r => r.urgent_at).length : null,
      go: DA ? 'page:finance.html' : 'page:reception.html', where: 'Lab owed' },
    { key: 'leave', icon: '🏖️', label: 'Leave requests', count: cnt(leavePend), go: DA ? 'page:hr.html' : 'desk', where: 'HR › Leave' },
    { key: 'credentials', icon: '🏅', label: 'Credentials to verify', count: len(creds), go: DA ? 'page:hr.html#credentials' : 'desk', where: 'HR › Credentials' },
    { key: 'intern-roster', icon: '🎓', label: 'Intern roster to approve', count: cnt(interns), go: 'page:intern-roster.html', where: 'Intern roster' },
  ];
  const total = renderNmd(document.getElementById('ms-nmd'), tiles);
  for (const t of tiles.filter(x => x.urgent)) {   // urgent: the word "Urgent" in the tile, never colour alone
    const el = document.querySelector(`#ms-nmd [data-nmd="${t.key}"]`);
    el?.classList.add('d3-urgent');
  }
  setD3Count('needs', total);
  // owner, 7 Dec 2026: every decision tile has ONE matching menu badge (an item hidden for this MS simply shows none)
  const TILE_TO_ITEM = { emergency: 'emergency', deposits: 'deposits-due', fees: 'fees', 'ipd-charges': 'ipd-charges', unpriced: 'unpriced',
    'lab-waivers': 'lab-waivers', leave: 'leave', credentials: 'credentials', 'intern-roster': 'intern-roster' };
  for (const t of tiles) setD3Count(TILE_TO_ITEM[t.key], t.count);

  // ── Emergency admissions to confirm: Open → the admission (Remind consultant / Take over… = §771, post-demo: absent) ──
  const em = document.getElementById('ms-emergency');
  const emHead = h('div', { class: 'd3-card-h' }, h('span', { text: 'Emergency admissions to confirm' }),
    h('span', { class: 'd3-card-sub', text: emRows ? `${emRows.length} waiting` : NO_LOAD }));
  if (!emRows) em.replaceChildren(emHead, h('p', { class: 'd3-kpi-error', text: `The list ${NO_LOAD}.` }));
  else if (!emRows.length) em.replaceChildren(emHead, h('p', { class: 'd3-muted', text: 'None right now.' }));
  else em.replaceChildren(emHead, h('div', { class: 'd3-table-wrap' }, h('table', { class: 'd3-table' },
    h('thead', {}, h('tr', {}, ...['Patient', 'Department', 'Consultant', 'Admitted', 'Flags'].map(t => h('th', { scope: 'col', text: t })),
      h('th', { scope: 'col' }, h('span', { class: 'd3-sr-only', text: 'Open' })))),
    h('tbody', {}, emRows.map(r => h('tr', { 'data-adm': r.admission_id },
      h('th', { scope: 'row' }, r.patient_name || '—', h('div', { class: 'd3-card-sub', text: r.uhid || '' })),
      h('td', { text: r.department_name || '—' }), h('td', { text: r.consultant_name || '—' }), h('td', { class: 'd3-date', text: r.admitted_at ? fmtT(r.admitted_at) : '—' }),
      h('td', {}, h('div', { class: 'd3-chips' }, r.overdue && h('span', { class: 'd3-chip d3-chip-urgent', text: 'Urgent · over 24 h' }),
        r.not_on_roster && h('span', { class: 'd3-chip d3-chip-amber', text: 'Consultant not on roster' }))),
      h('td', {}, h('a', { class: 'd3-btn d3-btn-outline d3-btn-sm', href: `ipd.html?account=${encodeURIComponent(r.admission_id)}`, text: 'Open ›' }))))))));

  // ── Staffing today (nursing N / M and roster gaps = post-demo: absent) ──
  const docs = ok(opdDocs) ? opdDocs.data || [] : null;
  const stats = ok(scr) && scr.data ? scr.data : null;
  renderKpis(document.getElementById('ms-staffing'), [
    { key: 'opd-doctors', label: "OPD doctors active today", value: docs ? `${new Set(docs.filter(d => d.active_on === today).map(d => d.doctor_id)).size} / ${new Set(docs.map(d => d.doctor_id)).size}` : null,
      sub: 'ticked active today / on an OPD', go: DA ? 'page:opd-admin.html' : 'desk' },
    { key: 'screening', label: 'Screening counters active', value: stats ? Number(stats.active_counters ?? 0) : null,
      sub: stats ? `${Number(stats.waiting ?? 0)} waiting now` : '', go: 'page:screening.html' },
  ]);

  // ── Beds by department (and OPD today): the shared table ──
  renderDeptTable(document.getElementById('ms-beds'), fig.depts || [], { failed: !fig.depts });

  // ── Quality this week ──
  const fb = ok(feedback) ? feedback.data || [] : null;
  const gr = ok(griev) ? griev.data || [] : null;
  const avg = fb && fb.length ? (fb.reduce((n, r) => n + Number(r.overall_rating || 0), 0) / fb.length).toFixed(1) : null;
  const rec = fb && fb.length ? Math.round(fb.filter(r => r.would_recommend).length * 100 / fb.length) : null;
  renderKpis(document.getElementById('ms-quality'), [
    { key: 'incidents', label: 'Incidents open', value: cnt(incidents), sub: 'open or under review', go: DA ? 'page:quality.html' : 'desk' },
    { key: 'feedback', label: 'Patient feedback', value: fb ? (fb.length ? `${avg} / 5` : 'none') : null,
      sub: fb ? (fb.length ? `${rec}% would recommend · ${fb.length} replies` : 'no replies this week') : '', go: DA ? 'page:quality.html' : 'desk' },
    { key: 'grievances', label: 'Grievances open', value: gr ? gr.filter(r => ['received', 'under_review', 'escalated'].includes(r.status)).length : null,
      sub: gr ? `${gr.filter(r => ['resolved', 'closed'].includes(r.status) && r.resolved_date >= weekFrom).length} closed this week` : '', go: DA ? 'page:quality.html' : 'desk' },
    { key: 'hai', label: 'HAI this week', value: cnt(hai), sub: 'infections recorded', go: 'page:hai-surveillance.html' },
    { key: 'overrides', label: 'Status overrides', value: len(overrides), sub: 'forced IPD status changes', go: 'page:ipd.html' },
  ]);
}

void tenant;
