// Session 391 T1a-2 -- the planning doctor's "Department procedures" planner (Shalya: Anushastra, Kshara sutra, Minor OT; Shalakya;
// Prasuti / Stri Roga). Only the procedures of THIS visit's OPD department are offered (dept_procedure_choices: the server's scope rule).
// The doctor adds items, checks the free slots (dept_procedure_capacity: counts only) and orders them (create_treatment_orders): the server
// holds a slot per sitting, or names why none was free. An intern / PG scholar only drafts (D9): the items travel in the consultation
// draft and the consultant orders them. DOM nodes + textContent only (no HTML strings); handlers on the nodes built here.
// Session 392 T1b (D19, owner 24 Nov 2026): this is now the ONE "🩹 Procedures" box -- one list (procedure_box_choices): the department
// procedures ("booked sittings") and the quick procedures offered in OPD ("today, no booking": 1-30 dated sittings, the first today, no slot,
// each paid at reception before it is done -- D19-a). A Kshara sutra course of 2+ sittings names its thread-change fee here (D20, required).
// Every order goes to reception; it is paid before it is performed. The 386d-1 quick box is retired.
import { todayISTStr } from '../../utils/dateUtils.js';   // A2d 408 (§713 / item 45): the shared IST date helper
import { safeErrorMessage } from '../../utils/errors.js';

const el = (tag, style, text) => {
  const n = document.createElement(tag);
  if (style) n.style.cssText = style;
  if (text != null) n.textContent = text;
  return n;
};
const KIND = { anushastra: 'Anushastra', kshara_sutra: 'Kshara sutra', minor_procedure: 'Minor OT', department_procedure: 'Department procedure',
               opd_procedure: 'today, no booking' };
const BASIS = [['opd', 'OPD'], ['day_care', 'Day Care'], ['admission', 'Admission']];
const SIDE = [['', '— (no side)'], ['bilateral', 'Both sides'], ['right', 'Right'], ['left', 'Left']];
const todayIst = () => todayISTStr();
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// 'YYYY-MM-DD' -> '29 Nov' (F13)
function shortDate(iso) {
  const [, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return m && d ? `${d} ${MONTHS[m - 1]}` : String(iso);
}

function field(label, input) {
  const w = el('label', 'display:flex;flex-direction:column;gap:3px;font-size:12px;color:var(--text-mid);min-width:110px');
  w.append(el('span', null, label), input);
  return w;
}
function select(options, value) {
  const s = el('select', 'min-height:36px;padding:4px 6px;border:1px solid var(--border);border-radius:6px;font-size:13px');
  options.forEach(([v, t]) => { const o = el('option', null, t); o.value = v; s.append(o); });
  if (value != null) s.value = value;
  return s;
}
function input(type, value, attrs = {}) {
  const i = el('input', 'min-height:36px;padding:4px 6px;border:1px solid var(--border);border-radius:6px;font-size:13px');
  i.type = type;
  if (value != null) i.value = value;
  Object.entries(attrs).forEach(([k, v]) => i.setAttribute(k, v));
  return i;
}
// F2 (owner rehearsal 29 Nov 2026): a field wrapper has an inline display, which beats the hidden attribute -- show / hide both ways
function show(node, on) { node.hidden = !on; node.style.display = on ? 'flex' : 'none'; }
// F1: a disabled button looks disabled (its colours are inline, so the browser's own disabled look never shows)
function setDisabled(b, off) { b.disabled = off; b.setAttribute('aria-disabled', off ? 'true' : 'false'); b.style.opacity = off ? '0.45' : '1'; b.style.cursor = off ? 'not-allowed' : 'pointer'; }
// F3: a search that ignores case and accents
const fold = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function button(text, primary) {
  const b = el('button', `min-height:44px;padding:6px 14px;border-radius:6px;font-size:13px;cursor:pointer;border:1px solid var(--green-deep);`
    + (primary ? 'background:var(--green-deep);color:#fff' : 'background:#fff;color:var(--green-deep)'), text);
  b.type = 'button';
  return b;
}

/**
 * Mounts the planner. Returns { items(), setItems(list), pending() } -- doctor.js puts items() into the trainee's draft and refuses
 * Complete while pending() > 0 (a planned procedure is never silently dropped).
 */
export async function mountDeptProcedurePlanner({ supabase, container, visitId, isTrainee, toast, onOrdered }) {
  let items = [];
  let redraw = () => {};   // assigned once the form exists (an early setItems() must not touch nodes not built yet)
  const api = { items: () => items.map(x => ({ ...x })), setItems: list => { items = Array.isArray(list) ? list.map(x => ({ ...x })) : []; redraw(); },
                pending: () => items.length };
  if (!container || !visitId) return api;
  // Session 399c-P (doctor inventory T11): one load token per container -- a mount overtaken by a newer one (another patient opened, or
  // the page cleared the box) draws nothing, so the box never offers the previous visit's procedures under the next patient
  const tok = String((Number(container.dataset.loadTok) || 0) + 1);
  container.dataset.loadTok = tok;
  const overtaken = () => container.dataset.loadTok !== tok;
  container.replaceChildren();
  container.hidden = true;
  const { data, error } = await supabase.rpc('procedure_box_choices', { p_visit: visitId });   // T1b (D19): the one list
  if (overtaken()) return api;
  if (error) {
    container.hidden = false;
    container.append(el('div', 'font-size:12.5px;color:#8b1a1a', `⚠ The department procedures could not be loaded — ${safeErrorMessage(error, 'error')}.`));
    return api;
  }
  const choices = Array.isArray(data) ? data : [];
  if (!choices.length) return api;   // nothing this visit can order -- nothing to show
  container.hidden = false;

  const box = el('div', 'border:1px solid var(--border);border-radius:8px;padding:10px 12px;background:#fff;margin-top:10px');
  box.append(el('div', 'font-weight:600;font-size:13.5px;color:var(--green-deep);margin-bottom:4px', '🩹 Procedures'));
  box.append(el('div', 'font-size:12px;color:var(--text-muted);margin-bottom:8px',
    isTrainee ? 'Add the procedures you plan. They go with your draft — the consultant checks them and orders them.'
              : 'One list: a procedure for today (no booking — several dated sittings if needed, each paid at reception before it is done), or a department procedure in booked sittings (a slot, the consent and its register). Every order goes to reception; it is paid before it is performed.'));

  const keyOf = c => `${c.fee_id}|${c.kind}`;
  const optText = c => `${c.label} — ${c.box_kind === 'today' ? 'today, no booking' : 'booked sittings · ' + (KIND[c.kind] || c.kind)} (${c.group_name})`;
  const proc = select([['', 'Choose a procedure…'], ...choices.map(c => [keyOf(c), optText(c)])], '');
  proc.style.minWidth = '260px';
  proc.setAttribute('aria-label', 'Procedure');
  // F3 (owner rehearsal 29 Nov 2026): type to filter the list -- the name, the group (e.g. Kshara Sutra, Anushastra), the kind and the AYUSH
  // code if the fee has one (the organisation's own fees: readable by its clinical staff); ↓ / ↑ choose, Enter takes it, Esc clears
  const codes = new Map();
  try {
    const ids = [...new Set(choices.map(c => c.fee_id))];
    const { data: fc } = await supabase.from('fee_structures').select('id, ayush_code').in('id', ids);
    (fc || []).forEach(f => { if (f.ayush_code) codes.set(f.id, f.ayush_code); });
  } catch (_) { /* the code is a search help only */ }
  if (overtaken()) { container.replaceChildren(); container.hidden = true; return api; }
  const hay = c => fold([c.label, c.group_name, KIND[c.kind] || c.kind, c.box_kind === 'today' ? 'today no booking' : 'booked sittings', codes.get(c.fee_id) || ''].join(' '));
  const search = input('search', '', { placeholder: 'Search procedures…', 'aria-label': 'Search procedures', autocomplete: 'off' });
  search.style.minWidth = '260px';
  const count = el('span', 'font-size:12px;color:var(--text-muted)', '');
  count.setAttribute('aria-live', 'polite');
  const refill = () => {
    const q = fold(search.value).trim();
    const keep = proc.value;
    const shown = q ? choices.filter(c => q.split(/\s+/).every(w => hay(c).includes(w))) : choices;
    proc.replaceChildren();
    const first = el('option', null, shown.length ? 'Choose a procedure…' : 'No procedure matches the search'); first.value = ''; proc.append(first);
    shown.forEach(c => { const o = el('option', null, optText(c)); o.value = keyOf(c); proc.append(o); });
    proc.value = shown.some(c => keyOf(c) === keep) ? keep : '';
    count.textContent = q ? `${shown.length} of ${choices.length} procedures` : '';
    return shown;
  };
  search.addEventListener('input', () => { refill(); });
  search.addEventListener('keydown', e => {
    const n = proc.options.length - 1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (n < 1) return;
      let i = proc.selectedIndex + (e.key === 'ArrowDown' ? 1 : -1);
      if (i < 1) i = e.key === 'ArrowDown' ? 1 : n;
      if (i > n) i = 1;
      proc.selectedIndex = i;
      proc.dispatchEvent(new Event('change'));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!proc.value && n === 1) { proc.selectedIndex = 1; proc.dispatchEvent(new Event('change')); }
      if (proc.value) sittings.focus();
    } else if (e.key === 'Escape') {
      search.value = ''; refill();
    }
  });
  const sittings = input('number', 1, { min: 1, max: 60 });
  const every = input('number', 7, { min: 1, max: 60 });
  const first = input('date', todayIst(), { min: todayIst() });
  const basis = select(BASIS, 'opd');
  const side = select(SIDE, '');
  const detail = input('text', '', { maxlength: 200, placeholder: 'Site / details (optional)' });
  detail.style.minWidth = '200px';
  // D20: the thread-change fee of a Kshara sutra course (the Kshara Sutra group's fees; one fee only = the same as the application)
  const ksFees = choices.filter(c => c.kind === 'kshara_sutra');
  const thread = select([['', 'Choose the thread-change fee…'], ...ksFees.map(c => [c.fee_id, `${c.label} (₹${Number(c.amount || 0).toLocaleString('en-IN')})`])], '');
  const threadNote = el('span', 'font-size:12px;color:var(--text-muted)', '');
  const threadField = field('Thread-change fee (each change after the application)', thread);   // F4 (owner wording)
  threadField.append(threadNote);
  const fFirst = field('First sitting', first), fBasis = field('Basis', basis), fSide = field('Side', side);
  // Session 396 T1b-2 (O5, plan 3.2): instead of "every N days" the doctor may choose the dates (e.g. Uttara Basti after menstruation)
  const chosen = [];
  const pickDate = input('date', '', { min: todayIst() });
  pickDate.setAttribute('aria-label', 'A chosen date');
  const addDate = button('+ Add date', false);
  const chips = el('span', 'display:flex;flex-wrap:wrap;gap:4px;font-size:12px');
  const fDates = field('Or chosen dates (instead of every N days)', pickDate);
  fDates.append(addDate, chips);
  const drawChips = () => {
    chips.replaceChildren();
    chosen.forEach((d, i) => {
      const x = button(`${d} ✕`, false);
      x.style.minHeight = '32px';
      x.setAttribute('aria-label', 'Remove the date ' + d);
      x.addEventListener('click', () => { chosen.splice(i, 1); drawChips(); });
      chips.append(x);
    });
  };
  addDate.addEventListener('click', () => {
    const d = pickDate.value;
    if (!d) return;
    if (!chosen.includes(d)) { chosen.push(d); chosen.sort(); }
    pickDate.value = '';
    drawChips();
  });
  const sync = () => {
    const c = choices.find(x => keyOf(x) === proc.value);
    const quick = c?.box_kind === 'today';
    show(fFirst, !quick); show(fBasis, !quick); show(fSide, !quick); show(fDates, !quick);
    const ks = c?.kind === 'kshara_sutra' && Number(sittings.value) > 1;
    show(threadField, ks);
    if (ks && !thread.value) {
      const others = ksFees.filter(x => x.fee_id !== c.fee_id);
      if (others.length === 1) thread.value = others[0].fee_id;
      else if (!others.length) thread.value = c.fee_id;
    }
    threadNote.textContent = ks && thread.value === c?.fee_id ? 'Same fee as the application.' : '';
  };
  proc.addEventListener('change', () => {
    const c = choices.find(x => keyOf(x) === proc.value);
    if (!c) return;
    sittings.value = c.box_kind === 'today' ? 1 : (c.default_sittings || (c.kind === 'kshara_sutra' ? 4 : 1));
    every.value = c.box_kind === 'today' ? 3 : (c.default_interval_days || 7);
    thread.value = '';
    sync();
  });
  sittings.addEventListener('input', sync);
  thread.addEventListener('change', sync);
  const form = el('div', 'display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end');
  const fSearch = field('Search', search);
  fSearch.append(count);
  form.append(fSearch, field('Procedure', proc), field('Sittings', sittings), field('Every (days)', every), fFirst, fDates, fBasis, fSide, threadField,
              field('Details', detail));
  sync();
  const add = button('➕ Add', false);
  form.append(add);
  box.append(form);

  const list = el('div', 'margin-top:8px');
  const cap = el('div', 'margin-top:6px');
  const result = el('div', 'margin-top:6px');
  const actions = el('div', 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px');
  const check = button('📅 Check free slots', false);
  const order = button('Order these procedures', true);
  actions.append(check);
  if (!isTrainee) actions.append(order);
  box.append(list, actions, cap, result);
  container.append(box);

  function draw() {
    list.replaceChildren();
    if (!items.length) { list.append(el('div', 'font-size:12.5px;color:var(--text-muted)', 'No procedure added yet.')); setDisabled(order, true); return; }
    setDisabled(order, false);
    items.forEach((it, i) => {
      const c = choices.find(x => x.fee_id === it.fee_id && x.kind === it.kind);
      const row = el('div', 'display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;padding:6px 0;border-top:1px solid var(--border);font-size:12.5px');
      row.append(el('span', 'font-weight:600', c ? c.label : 'Procedure no longer offered'));
      row.append(el('span', 'color:var(--text-mid)', it.kind === 'opd_procedure'
        ? `today, no booking · ${it.sittings} sitting(s)${it.sittings > 1 ? `, every ${it.interval_days} days` : ''} · each paid at reception before it is done`
        : (it.dates ? `${KIND[it.kind] || it.kind} · ${it.dates.length} sitting(s) on the chosen dates ${it.dates.join(', ')}`
                    : `${KIND[it.kind] || it.kind} · ${it.sittings} sitting(s)${it.sittings > 1 ? `, every ${it.interval_days} days` : ''} · from ${it.first_date}`)
          + ` · ${(BASIS.find(b => b[0] === it.basis) || [, it.basis])[1]}${it.side ? ' · ' + (SIDE.find(s => s[0] === it.side) || [, it.side])[1] : ''}`));
      if (it.thread_fee_id) {
        const tf = ksFees.find(x => x.fee_id === it.thread_fee_id);
        row.append(el('span', 'color:var(--text-mid)', `thread change: ${tf ? tf.label : 'chosen fee'}`));
      }
      if (c && c.consent_required) row.append(el('span', 'padding:2px 8px;border-radius:10px;background:#fdf3e4;color:#8a5a00', 'Consent needed before the sitting'));
      if (c && c.intimate) row.append(el('span', 'padding:2px 8px;border-radius:10px;background:#f6e8f2;color:#8b1a6b', 'Female performer or chaperone'));
      if (it.detail) row.append(el('span', 'color:var(--text-muted)', it.detail));
      const rm = button('✕ Remove', false);
      rm.style.minHeight = '36px';
      rm.addEventListener('click', () => { items.splice(i, 1); draw(); });
      row.append(rm);
      list.append(row);
    });
  }

  add.addEventListener('click', () => {
    const c = choices.find(x => keyOf(x) === proc.value);
    if (!c) { toast?.('Choose a procedure from the list.', 'error'); return; }
    if (items.some(x => x.fee_id === c.fee_id)) { toast?.(`${c.label} is already in the list.`, 'error'); return; }
    const n = Number(sittings.value) || 1;
    if (c.kind === 'kshara_sutra' && n > 1 && !thread.value) {   // the server refuses it too, word for word (D20 rule 4)
      toast?.('Choose the thread-change fee: a Kshara sutra course with more than one sitting needs it.', 'error'); return;
    }
    items.push(c.box_kind === 'today'
      ? { fee_id: c.fee_id, kind: 'opd_procedure', sittings: n, interval_days: Number(every.value) || 1, detail: detail.value.trim() || null }
      : { fee_id: c.fee_id, kind: c.kind, sittings: n, interval_days: Number(every.value) || 7, first_date: first.value || todayIst(), basis: basis.value,
          side: side.value || null, detail: detail.value.trim() || null, ...(c.kind === 'kshara_sutra' && n > 1 ? { thread_fee_id: thread.value } : {}),
          ...(chosen.length ? { dates: [...chosen] } : {}) });   // Session 396 T1b-2: the server books each chosen day (no 'every N days')
    thread.value = '';
    chosen.length = 0; drawChips();
    proc.value = ''; detail.value = '';
    result.replaceChildren();
    draw();
  });

  check.addEventListener('click', async () => {
    cap.replaceChildren(el('div', 'font-size:12.5px;color:var(--text-muted)', 'Checking the free slots…'));
    const { data: days, error: e } = await supabase.rpc('dept_procedure_capacity', { p_visit: visitId, p_from: first.value || todayIst(), p_days: 14 });
    cap.replaceChildren();
    if (e) { cap.append(el('div', 'font-size:12.5px;color:#8b1a1a', safeErrorMessage(e, 'The free slots could not be checked.'))); return; }
    const grid = el('div', 'display:flex;flex-wrap:wrap;gap:4px');
    (days || []).forEach(d => {
      const free = Number(d.free_slots) || 0;
      const cell = el('div', `padding:4px 8px;border-radius:6px;font-size:12px;border:1px solid var(--border);background:${free ? 'var(--green-light)' : '#f4f4f4'}`,
        `${String(d.on_date).slice(5)}: ${free ? free + ' free' : (d.why || 'none free')}`);
      grid.append(cell);
    });
    cap.append(el('div', 'font-size:12px;color:var(--text-mid);margin-bottom:4px', 'Free slots in the department (next 14 days):'), grid);
  });

  order.addEventListener('click', async () => {
    if (!items.length) return;
    setDisabled(order, true);
    order.textContent = 'Ordering…';
    const { data: res, error: e } = await supabase.rpc('create_treatment_orders', { p_visit: visitId, p_items: items });
    order.textContent = 'Order these procedures';
    if (e) {
      setDisabled(order, false);
      toast?.(safeErrorMessage(e, 'The procedures could not be ordered.') + ' Nothing was ordered.', 'error');
      return;
    }
    const sent = items.slice();   // F13: the first-sitting date each order asked for (same order as the server's answer)
    items = [];
    draw();
    result.replaceChildren();
    (res?.orders || []).forEach((o, idx) => {
      const r = el('div', 'font-size:12.5px;padding:4px 0;border-top:1px solid var(--border)');
      r.append(el('div', 'font-weight:600', `✓ ${o.procedure}`));
      // F13 (owner, re-rehearsal 29 Nov 2026): say when the asked-for first date had no free slot and sitting 1 went to a later day
      const asked = o.kind !== 'opd_procedure' ? sent[idx]?.first_date : null;
      const s1 = (o.sittings || []).find(s => Number(s.sitting ?? s.sitting_no) === 1);
      if (asked && s1?.date && s1.time && String(s1.date) > String(asked)) {
        r.append(el('div', 'color:#8a5a00;font-weight:600', `No free slot on ${shortDate(asked)} — booked ${shortDate(s1.date)} ${s1.time}.`));
      }
      (o.sittings || []).forEach(s => r.append(el('div', 'color:var(--text-mid)',
        o.kind === 'opd_procedure' ? `Sitting ${s.sitting_no}: ${s.date} — no booking; paid at reception before it is done`
        : s.time ? `Sitting ${s.sitting}: ${s.date} ${s.time}${s.place ? ' · ' + s.place : ''} (held)`
               : `Sitting ${s.sitting}: ${s.date} — no slot (${s.why || 'none free'}); the department head places it`)));
      result.append(r);
    });
    toast?.('Ordered. Reception collects each one before it is done; a booked sitting\'s slot is held until the consultation is completed.', 'success');
    onOrdered?.();
  });

  redraw = draw;
  draw();
  return api;
}
