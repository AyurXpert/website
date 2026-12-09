// D3 (spec docs/handoff/d3_build_spec_2026-12-06.md §1.1 / §1.3 / §1.9): the dark left menu of a D3 page, drawn from data.
//
//   renderD3Menu(container, groups, { activeKey, label, footer, statusNodes, footerNodes })
//     statusNodes = the page's OWN existing elements shown at the top of the menu (e.g. Reception's duty line; moved, not copied:
//     their ids and handlers stay); footerNodes = existing elements appended to the footer (e.g. Reception's "Close my shift")
//     groups = [{ label, items: [{ key, label, icon?, href?, external?, newTab?, hidden?, soon?, title? }] }]
//     footer = [{ key, label, icon?, href?, newTab? }]   (e.g. Copy organisation code, User guide)
//   setD3Count(key, n)    n > 0 = the saffron badge; 0 = no badge; null / undefined = no number and the title "could not load"
//   setD3Active(key)      aria-current="page" on that item (and remembered per page in sessionStorage, spec §1.9)
//   d3MenuToggle(btn)     the "Menu" button of the drawer below 900 px (aria-expanded)
//   rememberedD3Item()    the item remembered for this page (sessionStorage d3:<page>:item), or null
//   setD3MenuContext({ uid, home, isHome })   (navbar.js) owner OD17, 8 Dec 2026: on the signed-in role's HOME page its menu is the MAIN
//     menu -- a link-only copy of it is kept for that user (localStorage ax:d3-main:<uid>: labels, icons, links; no data) and every other
//     D3 page shows it as column 1 (readD3MainCopy); an item that runs a section of the home page becomes the link <home>#d3=<key>, and
//     the home page opens that section on arrival (renderD3Menu). The page's own menu never gets another menu's items (OD17).
//
// No click listener of its own (CLAUDE.md: delegated events only): an item without href is
// <button data-onclick="d3Go" data-onclick-a0="<key>">; the page defines window.d3Go and lists "d3Go" / "d3MenuToggle" in
// js/config/pageActions.js. Every item carries data-d3-item="<key>" (the coverage check K5 reads it). Built with DOM nodes and
// textContent only (no HTML strings).

const PAGE = () => (location.pathname.split('/').pop() || 'index.html');
const STORE = () => `d3:${PAGE()}:item`;
let _root = null;
let _ctx = null, _last = null, _hashDone = false;
// keyed to the user AND the role (primary + second): a role change never shows the old role's menu (owner, 8 Dec 2026)
const MAIN_KEY = (uid, roleKey) => `ax:d3-main:${uid}:${roleKey}`;
// a link the copy may carry: a page of this site (name.html, optional ?query / #fragment), nothing else
const SAFE_HREF = /^[a-z0-9][a-z0-9._-]*\.html(?:[?#][^\s"'<>\\]*)?$/i;

function _el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function _item(it) {
  const isLink = !!it.href;
  const e = _el(isLink ? 'a' : 'button', 'd3-menu-item');
  if (isLink) {
    e.href = it.href;
    if (it.newTab) { e.target = '_blank'; e.rel = 'noopener'; }
  } else {
    e.type = 'button';
    e.dataset.onclick = 'd3Go';
    e.dataset.onclickA0 = it.key;
  }
  e.dataset.d3Item = it.key;
  if (it.title) e.title = it.title;
  if (it.hidden) e.hidden = true;
  if (it.icon) { const i = _el('span', 'd3-menu-icon', it.icon); i.setAttribute('aria-hidden', 'true'); e.append(i); }
  e.append(_el('span', 'd3-menu-label', it.label));
  if (it.external) e.append(_el('span', 'd3-ext', '↗'));   // text, not only an icon (spec §1.3)
  if (it.soon) e.append(_el('span', 'd3-soon', it.soon));
  return e;
}

// collapsible (OD18, owner 8 Dec 2026): the page's menu gets the same ‹ › handle as the main menu (d3MainMenu.js) -- a 60 px icon strip,
// PULLED IN by default, remembered per user and page (localStorage ax:d3-page-open:<user>:<page>); used by doctor.html
export function renderD3Menu(container, groups, { activeKey = null, label = 'Menu', footer = [], statusNodes = [], footerNodes = [], collapsible = false } = {}) {
  _root = container;
  container.classList.add('d3-menu');
  if (!container.getAttribute('aria-label')) container.setAttribute('aria-label', label);
  container.replaceChildren();

  const toggle = _el('button', 'd3-menu-toggle', '☰ Menu');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.dataset.onclick = 'd3MenuToggle';
  toggle.dataset.onclickA0 = '@this';
  const body = _el('div', 'd3-menu-body');
  toggle.setAttribute('aria-controls', body.id = container.id ? container.id + '-body' : 'd3-menu-body');

  const status = statusNodes.filter(Boolean);
  if (status.length) { const st = _el('div', 'd3-menu-status'); st.append(...status); body.append(st); }
  for (const g of groups) {
    const items = g.items.filter(Boolean);
    if (!items.length) continue;
    const label_ = _el('div', 'd3-menu-group', g.label);
    label_.setAttribute('role', 'presentation');
    body.append(label_, ...items.map(_item));
  }
  const fNodes = footerNodes.filter(Boolean);
  if (footer.length || fNodes.length) {
    const f = _el('div', 'd3-menu-footer');
    f.append(...fNodes, ...footer.map(_item));
    body.append(f);
  }
  container.append(toggle, body);
  if (collapsible) _pageHandle(container);
  _applyTitle();
  _last = { groups, label };
  _saveMainCopy();
  if (activeKey) setD3Active(activeKey, { remember: false });
  // OD17: arriving from another page's main menu (<home>#d3=<key>) opens that section of this page (once per load)
  const m = !_hashDone && /^#d3=([A-Za-z0-9_-]+)$/.exec(location.hash || '');
  if (m && container.querySelector(`button[data-d3-item="${CSS.escape(m[1])}"]`)) {
    _hashDone = true;
    setTimeout(() => { if (typeof window.d3Go === 'function') window.d3Go(m[1]); }, 0);
  }
  // keyboard (owner 7 Dec 2026, item 7): Esc closes the open drawer (below 900 px) and puts the focus back on "☰ Menu". A key listener
  // on the menu itself (the delegated dispatcher handles clicks only); added once per container
  if (!container.dataset.d3Esc) {
    container.dataset.d3Esc = '1';
    container.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      const t = container.querySelector('.d3-menu-toggle');
      if (!t || t.getAttribute('aria-expanded') !== 'true' || !t.offsetParent) return;
      t.setAttribute('aria-expanded', 'false');
      t.focus();
      e.stopPropagation();
    });
  }
}

// OD17 (owner, 8 Dec 2026): the MAIN menu copy. navbar.js says who is signed in and which page is their home; on the home page the menu
// drawn here is saved (visible items only, links only), so the other pages can show it as column 1 without loading this page's code.
function _pageOpenKey() {
  let uid = '';
  try { uid = JSON.parse(sessionStorage.getItem('ayurxpert_profile') || 'null')?.id || ''; } catch { /* no profile: not remembered per user */ }
  return `ax:d3-page-open:${uid}:${PAGE()}`;
}
function _pageHandle(container) {
  const h = _el('button', 'd3-main-handle d3-page-handle');
  h.type = 'button'; h.id = 'd3-page-handle';
  h.setAttribute('aria-controls', container.querySelector('.d3-menu-body')?.id || 'd3-menu-body');
  const ic = _el('span', 'd3-main-handle-icon'); ic.setAttribute('aria-hidden', 'true');
  const tx = _el('span', 'd3-main-handle-text');
  h.append(ic, tx);
  container.prepend(h);
  const apply = open => {
    container.classList.toggle('d3-menu-in', !open);
    container.closest('.d3-shell')?.classList.toggle('d3-page-in', !open);
    h.setAttribute('aria-expanded', String(open));
    ic.textContent = open ? '‹' : '›';
    tx.textContent = open ? 'Pull the menu in' : 'Pull the menu out';
    h.title = tx.textContent;
    window.dispatchEvent(new Event('d3:side-change'));
  };
  let open = false;
  try { open = localStorage.getItem(_pageOpenKey()) === '1'; } catch { /* default: in */ }
  apply(open);
  h.addEventListener('click', () => {
    const now = h.getAttribute('aria-expanded') !== 'true';
    try { localStorage.setItem(_pageOpenKey(), now ? '1' : '0'); } catch { /* not remembered */ }
    apply(now);
  });
}

export function setD3MenuContext(ctx) {
  _ctx = ctx && ctx.uid ? { uid: String(ctx.uid), home: String(ctx.home || ''), isHome: !!ctx.isHome, roleKey: String(ctx.roleKey || '') } : null;
  _saveMainCopy();
}
function _saveMainCopy() {
  if (!_ctx || !_ctx.isHome || !_last || !SAFE_HREF.test(_ctx.home)) return;
  const groups = _last.groups.map(g => ({ label: String(g.label || ''), items: (g.items || []).filter(it => it && !it.hidden).map(it => ({
    key: String(it.key), label: String(it.label || ''), icon: it.icon ? String(it.icon) : '',
    href: it.href ? String(it.href) : `${_ctx.home}#d3=${encodeURIComponent(String(it.key))}`, newTab: !!it.newTab, external: !!it.external })) }))
    .filter(g => g.items.length);
  try {
    // this user's copies for OTHER roles go (a role change refreshes the copy on the new home page)
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(`ax:d3-main:${_ctx.uid}:`) && k !== MAIN_KEY(_ctx.uid, _ctx.roleKey)) localStorage.removeItem(k);
    }
    localStorage.setItem(MAIN_KEY(_ctx.uid, _ctx.roleKey), JSON.stringify({ v: 1, uid: _ctx.uid, role: _ctx.roleKey, home: _ctx.home, label: String(_last.label || ''), groups }));
  } catch { /* storage off: the fallback menu */ }
}
// the saved copy for this user and home page, every link re-checked (a page of this site only); null when there is none
export function readD3MainCopy(uid, home, roleKey) {
  let c = null;
  try { c = JSON.parse(localStorage.getItem(MAIN_KEY(uid, roleKey)) || 'null'); } catch { return null; }
  if (!c || c.v !== 1 || c.uid !== String(uid) || c.role !== String(roleKey) || c.home !== home || !Array.isArray(c.groups)) return null;
  const keyOk = k => /^[A-Za-z0-9:_-]{1,60}$/.test(k);
  const groups = c.groups.map(g => ({ label: String(g?.label || '').slice(0, 60), items: (Array.isArray(g?.items) ? g.items : [])
    .filter(it => it && typeof it.href === 'string' && SAFE_HREF.test(it.href) && keyOk(String(it.key)))
    .map(it => ({ key: String(it.key), label: String(it.label || '').slice(0, 80), icon: String(it.icon || '').slice(0, 8), href: it.href,
      newTab: !!it.newTab, external: !!it.external })) })).filter(g => g.items.length);
  return groups.length ? { label: String(c.label || '').slice(0, 60), groups } : null;
}

// OD17 (owner, 8 Dec 2026): column 2's title (e.g. "RECEPTION") -- set by navbar.js when the page menu sits next to column 1; kept across
// the page's own redraws of its menu
let _title = '';
export function setD3PageTitle(text) { _title = String(text || ''); _applyTitle(); }
function _applyTitle() {
  const body = document.querySelector('#d3-menu .d3-menu-body');
  if (!body) return;
  body.querySelector(':scope > .d3-page-title')?.remove();
  if (!_title) return;
  const t = _el('div', 'd3-page-title', _title);
  t.setAttribute('role', 'presentation');
  body.prepend(t);
}

export function setD3Active(key, { remember = true } = {}) {
  if (!_root) return;
  for (const e of _root.querySelectorAll('[data-d3-item]')) {
    if (e.dataset.d3Item === key) e.setAttribute('aria-current', 'page');
    else e.removeAttribute('aria-current');
  }
  if (remember) { try { sessionStorage.setItem(STORE(), key); } catch { /* private mode: not remembered */ } }
}

export function rememberedD3Item() {
  try { return sessionStorage.getItem(STORE()); } catch { return null; }
}

export function setD3Count(key, n) {
  if (!_root) return;
  const e = _root.querySelector(`[data-d3-item="${CSS.escape(key)}"]`);
  if (!e) return;
  e.querySelector('.d3-count')?.remove();
  const base = e.dataset.d3Title ?? (e.dataset.d3Title = e.title || '');
  if (n == null || Number.isNaN(Number(n))) {   // rule 7: no number when the count could not be read
    e.title = 'could not load';
    return;
  }
  e.title = base;
  if (Number(n) > 0) {
    const c = _el('span', 'd3-count', String(n));
    c.id = `d3-count-${key}`;   // e.g. Reception's queue / bills / admissions counts (coverage R161, renamed from the old rail's ids)
    c.setAttribute('aria-label', `${n} waiting`);
    const ext = e.querySelector('.d3-ext');
    if (ext) ext.before(c); else e.append(c);
  }
}

export function d3MenuToggle(btn) {
  const open = btn.getAttribute('aria-expanded') !== 'true';
  btn.setAttribute('aria-expanded', String(open));
}
