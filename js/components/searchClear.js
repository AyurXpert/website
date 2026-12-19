// A2d session 408 (TODO §855): ONE "×" clear button for every search box in the app.
//
// Attaches to every <input data-search-clear> and every <input type="search"> -- the ones in the page now and the ones a page builds
// later (a MutationObserver). The × shows only while the box has text; a click on it or Esc in the box clears the box, sends the box's
// own refresh event (input + change; data-search-clear="enter" also sends Enter, for a box that searches on Enter) and keeps the focus.
// Esc in an EMPTY box is left alone (a dialog may close on it). The button is placed over the right end of the box (no wrapper, so no
// page layout changes); the browser's own × of a type="search" box is hidden, so there is one ×, the same everywhere.
// Started once per page by initNavbar() (js/components/navbar.js).

const STYLE_ID = 'ax-search-clear-style';
const CSS = 'input.ax-sc-input::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none;display:none}'
  + '.ax-search-clear{position:absolute;z-index:3;border:0;background:transparent;color:#475569;font-size:20px;line-height:1;'
  + 'width:44px;padding:0;margin:0;cursor:pointer;display:flex;align-items:center;justify-content:center;border-radius:6px}'
  + '.ax-search-clear:hover{color:#14532D}.ax-search-clear:focus-visible{outline:2px solid #14532D;outline-offset:-2px}'
  + '.ax-search-clear[hidden]{display:none}';

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = CSS;
  document.head.append(st);
}

const SELECTOR = 'input[data-search-clear]:not([data-search-clear="off"]), input[type="search"]:not([data-search-clear="off"])';   // "off": the box has its own clear button

export function attachSearchClear(input) {
  if (!input || input.dataset.searchClearOn === '1' || input.dataset.searchClear === 'off') return;
  input.dataset.searchClearOn = '1';
  ensureStyle();
  input.classList.add('ax-sc-input');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ax-search-clear';
  btn.textContent = '×';
  btn.setAttribute('aria-label', 'Clear the search');
  btn.title = 'Clear (Esc)';
  btn.tabIndex = -1;            // the keyboard way is Esc in the box; the button is for the mouse / touch
  btn.hidden = true;
  input.after(btn);
  // room for the × inside the box (only where the box's width already includes its padding)
  if (getComputedStyle(input).boxSizing === 'border-box' && parseFloat(getComputedStyle(input).paddingRight || '0') < 40) input.style.paddingRight = '40px';

  // measured on screen against the button's own containing block (right in tables, scrolling panels and dialogs alike)
  const place = () => {
    if (btn.hidden) return;
    const r = input.getBoundingClientRect();
    const cb = btn.offsetParent;
    let x = r.right - 44, y = r.top;
    if (cb && cb !== document.body && cb !== document.documentElement) {
      const c = cb.getBoundingClientRect();
      x -= c.left + cb.clientLeft - cb.scrollLeft; y -= c.top + cb.clientTop - cb.scrollTop;
    } else { x += window.scrollX; y += window.scrollY; }
    btn.style.left = x + 'px';
    btn.style.top = y + 'px';
    btn.style.height = r.height + 'px';
  };
  const sync = () => { btn.hidden = !input.value || input.disabled; place(); };
  const clear = () => {
    input.value = '';
    btn.hidden = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    if (input.dataset.searchClear === 'enter') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.focus();
  };
  btn.addEventListener('mousedown', e => e.preventDefault());   // the box keeps the focus
  btn.addEventListener('click', clear);
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape' && input.value) { e.preventDefault(); e.stopPropagation(); clear(); }
  });
  ['input', 'change', 'focus', 'keyup'].forEach(ev => input.addEventListener(ev, sync));
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(place);
    ro.observe(input);
    if (input.parentElement) ro.observe(input.parentElement);   // the box moves when what is around it grows
  }
  sync();
}

let _started = false;
export function initSearchClear(root = document) {
  root.querySelectorAll(SELECTOR).forEach(attachSearchClear);
  if (_started || typeof MutationObserver !== 'function') return;
  _started = true;
  new MutationObserver(muts => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches?.(SELECTOR)) attachSearchClear(n);
      n.querySelectorAll?.(SELECTOR).forEach(attachSearchClear);
    }
  }).observe(document.body, { childList: true, subtree: true });
}
