// D3 two-level menu (owner OD17, 8 Dec 2026, Supabase style): column 1 = the MAIN menu = the signed-in role's own home menu, the same on
// every page; column 2 = the page's own menu (#d3-menu). On the role's home page there is no column 1 (its own menu IS the main menu).
//
//   mountD3MainMenu({ shell, uid, groups, label, source, onChange })
//     groups = [{ label, items: [{ key, label, icon?, href, newTab?, external? }] }]   -- links only (an item of the home page = <home>#d3=<key>)
//     source = 'home-copy' | 'page-groups' | 'fallback' (data-d3-main-source, read by the checks)
//   The drawer handle ‹ › pulls the column IN (a slim ~60 px strip of icons; each item keeps its name as aria-label + tooltip) or OUT
//   (names shown). DEFAULT: in. The choice is remembered per user (localStorage ax:d3-main-open:<uid>). Keyboard: the handle is a button
//   (Tab, Enter / Space); every item stays a link in the tab order in both states.
// Built from DOM nodes + textContent only. Its own click listener on the handle (a component, like navbar.js's Log out).

const OPEN_KEY = uid => `ax:d3-main-open:${uid}`;
const HERE = () => (location.pathname.split('/').pop() || 'index.html');

function _el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
// an item with no icon of its own shows its initials in the slim strip (never an empty square)
const _initials = label => String(label || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '•';

export function isD3MainOpen(uid) {
  try { return localStorage.getItem(OPEN_KEY(uid)) === '1'; } catch { return false; }
}

export function mountD3MainMenu({ shell, uid, groups, label = 'Main menu', source = 'home-copy', onChange = null }) {
  if (!shell || !groups?.length) return null;
  document.getElementById('d3-main-menu')?.remove();
  const nav = _el('nav', 'd3-mainmenu');
  nav.id = 'd3-main-menu';
  nav.setAttribute('aria-label', 'Main menu');
  nav.dataset.d3MainSource = source;

  const handle = _el('button', 'd3-main-handle');
  handle.type = 'button';
  handle.id = 'd3-main-handle';
  handle.setAttribute('aria-controls', 'd3-main-menu-body');
  const hIcon = _el('span', 'd3-main-handle-icon'); hIcon.setAttribute('aria-hidden', 'true');
  const hText = _el('span', 'd3-main-handle-text');
  handle.append(hIcon, hText);

  const title = _el('div', 'd3-main-title', label);
  const body = _el('div', 'd3-main-body');
  body.id = 'd3-main-menu-body';
  const here = HERE();
  let marked = false;   // two items may open the same page (MS desk: Admissions & beds / IPD charge requests): only the first is current
  for (const g of groups) {
    const items = (g.items || []).filter(Boolean);
    if (!items.length) continue;
    const gl = _el('div', 'd3-menu-group d3-main-group', g.label);
    gl.setAttribute('role', 'presentation');
    body.append(gl);
    for (const it of items) {
      const a = _el('a', 'd3-menu-item d3-main-item');
      a.href = it.href;
      if (it.newTab) { a.target = '_blank'; a.rel = 'noopener'; }
      a.dataset.d3Main = it.key;
      a.title = it.label;
      const ic = _el('span', 'd3-menu-icon', it.icon || _initials(it.label));
      ic.setAttribute('aria-hidden', 'true');
      if (!it.icon) ic.classList.add('d3-main-initials');
      a.append(ic, _el('span', 'd3-menu-label', it.label));
      // the item that opens exactly this page (no query, no section) = the current page -- e.g. Finance, not "Deposit waivers"
      // (finance.html?open=depwaivers), which opens one part of it
      if (!marked && it.href === here) { a.setAttribute('aria-current', 'page'); marked = true; }
      body.append(a);
    }
  }
  nav.append(handle, title, body);
  const before = shell.querySelector(':scope > #d3-menu') || shell.querySelector(':scope > .d3-main');
  shell.insertBefore(nav, before);
  shell.classList.add('d3-has-main');

  const apply = open => {
    shell.classList.toggle('d3-main-in', !open);
    shell.classList.toggle('d3-main-out', open);
    handle.setAttribute('aria-expanded', String(open));
    hIcon.textContent = open ? '‹' : '›';
    hText.textContent = open ? 'Pull the main menu in' : 'Pull the main menu out';
    handle.title = hText.textContent;
    if (onChange) onChange(open);
  };
  apply(isD3MainOpen(uid));
  handle.addEventListener('click', () => {
    const open = handle.getAttribute('aria-expanded') !== 'true';
    try { localStorage.setItem(OPEN_KEY(uid), open ? '1' : '0'); } catch { /* not remembered */ }
    apply(open);
  });
  return nav;
}
