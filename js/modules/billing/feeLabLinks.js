// Session 405 (§686, owner decision 11 + A2b Q4, 16 Dec 2026): which lab tests -- or which ONE panel -- a lab / radiology fee prices.
// Saved only through set_fee_lab_links (a reason; audited). Changing what an APPROVED fee prices sends the fee back to Pending, so the
// link is approved through the fee approval; until then those tests are not billable. A test / a panel is priced by one fee only.
// Built from DOM nodes (no HTML strings). The page passes its toast and its reload.
import { safeErrorMessage } from '../../utils/errors.js';

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'on') { for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn); continue; }
    if (k === 'class') n.className = v; else if (v === true) n.setAttribute(k, ''); else n.setAttribute(k, String(v));
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}

export async function openFeeLabLinks({ supabase, tenantId, fee, toast, onSaved }) {
  if (!fee) return;
  document.getElementById('fee-lab-links')?.remove();
  const [tq, pq, lq] = await Promise.all([
    supabase.from('lab_tests').select('id, name, section, is_active').eq('tenant_id', tenantId).order('section').order('name'),
    supabase.from('lab_panels').select('id, name').eq('tenant_id', tenantId).eq('is_active', true).order('name'),
    supabase.from('fee_lab_links').select('fee_id, lab_test_id, lab_panel_id, fee_structures(label)').eq('tenant_id', tenantId)]);
  const err = tq.error || pq.error || lq.error;
  if (err) { toast(safeErrorMessage(err, 'Could not load the lab tests / panels.'), 'error'); return; }
  const links = lq.data || [];
  const mine = new Set(links.filter(l => l.fee_id === fee.id && l.lab_test_id).map(l => l.lab_test_id));
  const minePanel = links.find(l => l.fee_id === fee.id && l.lab_panel_id)?.lab_panel_id || '';
  const elsewhere = new Map(links.filter(l => l.fee_id !== fee.id).map(l => [l.lab_test_id || l.lab_panel_id, l.fee_structures?.label || 'another fee']));

  const msg = el('div', { class: 'fll-msg', role: 'alert' });
  const panelSel = el('select', { 'aria-label': 'Panel this fee prices' },
    el('option', { value: '' }, '— no panel (this fee prices single tests) —'),
    (pq.data || []).map(p => el('option', { value: p.id, selected: p.id === minePanel, disabled: elsewhere.has(p.id) },
      p.name + (elsewhere.has(p.id) ? ` (priced by "${elsewhere.get(p.id)}")` : ''))));
  const boxes = [];
  const list = el('div', { class: 'fll-list' }, (tq.data || []).map(t => {
    const taken = elsewhere.has(t.id);
    const cb = el('input', { type: 'checkbox', value: t.id, checked: mine.has(t.id), disabled: taken });
    boxes.push(cb);
    return el('label', { class: 'fll-test' + (taken ? ' taken' : '') }, cb, ' ', t.name + (t.is_active ? '' : ' (inactive)'),
      taken ? el('span', { class: 'fll-note' }, ` — priced by "${elsewhere.get(t.id)}"`) : null);
  }));
  const reason = el('input', { type: 'text', maxlength: '300', placeholder: 'Reason (kept in the change log)', 'aria-label': 'Reason' });
  const approved = ['active', 'dept_approved'].includes(fee.approval_status);
  const save = async () => {
    msg.textContent = '';
    const tests = boxes.filter(b => b.checked && !b.disabled).map(b => b.value);
    const panels = panelSel.value ? [panelSel.value] : [];
    if (panels.length && tests.length) { msg.textContent = 'A panel fee prices the panel only — untick the single tests, or choose no panel.'; return; }
    const { data, error } = await supabase.rpc('set_fee_lab_links', { p_fee: fee.id, p_tests: tests, p_panels: panels, p_reason: reason.value.trim() });
    if (error || !data?.id) { msg.textContent = safeErrorMessage(error, 'Could not save the lab tests of this fee.'); return; }
    toast(!data.changed ? 'Nothing changed.' : data.approval_status === 'pending' && approved
      ? 'Saved. The fee is back to Pending — it is billed again once approved.' : 'Saved.', data.changed ? 'success' : 'info');
    box.remove();
    onSaved?.();
  };
  const box = el('div', { id: 'fee-lab-links', class: 'modal-overlay open', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'fll-title' },
    el('div', { class: 'modal', style: 'max-width:640px' },
      el('h3', { id: 'fll-title' }, `🔗 Lab tests priced by "${fee.label}"`),
      el('p', { class: 'fll-help' }, 'Tick every lab test this fee prices (several tests may share one fee, e.g. urine and blood culture), or choose the ONE panel it prices. A test or a panel is priced by one fee only. A test with no linked approved fee cannot be billed.'),
      approved ? el('p', { class: 'fll-warn', role: 'note' }, '⚠ This fee is approved: changing what it prices sends it back to Pending — these tests are not billable until it is approved again.') : null,
      el('label', { class: 'fll-field' }, 'Panel: ', panelSel),
      list, reason, msg,
      el('div', { class: 'modal-actions' },
        el('button', { type: 'button', class: 'act-btn act-approve', on: { click: save } }, 'Save'),
        el('button', { type: 'button', class: 'act-btn', on: { click: () => box.remove() } }, 'Cancel'))));
  document.body.append(box);
  panelSel.focus();
}
