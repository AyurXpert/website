// bayFlowSetting.js -- Admin → 🔧 Feature Modules → "🩹 Department procedures (bay flow)" (Session 396 T1b-2, owner O3 / D1 / D14).
// One switch per department: ON = its department procedures run on the bay flow (the bay sends them for billing; pay this sitting or the
// entire course; no deposit). Not set = ON for Shalya, Prasuti & Stri Roga and Shalakya (by NCISM code), OFF for the others. Only the
// organisation's ACTIVE Super Admin or the Medical Superintendent changes it, with a reason (set_department_bay_flow re-checks, audits and
// returns warnings -- no bay, nobody to record, no fee in a group); OFF stops NEW orders only. Panchakarma and Kriya Kalpa are never on it:
// the server lists and switches ONLY the procedure departments (Shalya, Prasuti & Stri Roga, Shalakya; R1-F1, owner 2 Dec 2026).
// DOM nodes + textContent only; the server's refusals word for word.
import { safeErrorMessage } from '../../utils/errors.js';

const mk = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text != null) e.textContent = text; return e; };
const BTN = "min-height:44px;padding:0 14px;border-radius:8px;font:600 12.5px 'DM Sans',sans-serif;cursor:pointer;border:1.5px solid var(--green-deep)";

/** renderBayFlowSetting(box, { supabase, toast }) -- the list comes from the server (department_bay_flow_list); none = hidden */
export async function renderBayFlowSetting(box, { supabase, toast }) {
  if (!box) return;
  const { data, error } = await supabase.rpc('department_bay_flow_list');
  if (error) { box.hidden = true; return; }   // not the Super Admin / MS: the card is theirs only (the server refused)
  box.hidden = false;
  // Session 399a (owner, R1 2 Dec 2026): a row highlights on hover (white on the card's pale green)
  if (!document.getElementById('ax-bf-row-hover')) {
    const st = document.createElement('style');
    st.id = 'ax-bf-row-hover';
    st.textContent = '.ax-bf-row:hover{background:#fff}';
    document.head.append(st);
  }
  const card = mk('div', 'border-radius:8px;padding:14px 16px;margin-bottom:18px;border:1.5px solid #a5d6b8;background:#f0fff4');
  card.append(mk('div', 'font-weight:600;font-size:14px;color:var(--green-deep);margin-bottom:4px', '🩹 Department procedures (bay flow)'),
    mk('div', 'font-size:12.5px;color:var(--text-mid);margin-bottom:8px',
      'ON: the bay sends each sitting for billing; the patient pays the sitting or the entire course (no deposit). OFF stops new orders only — open courses finish as ordered. Panchakarma and Kriya Kalpa are never on the bay flow.'));
  const msg = mk('div', 'font-size:12.5px;margin-top:6px');
  msg.setAttribute('role', 'status');
  for (const d of data || []) {
    const row = mk('div', 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:6px 4px;border-top:1px solid #d6eadc;font-size:12.5px');
    row.className = 'ax-bf-row';   // Session 399a (owner, R1 2 Dec 2026): the row highlights on hover
    row.append(mk('span', 'font-weight:600;min-width:200px', d.department),
      mk('span', 'min-width:150px', (d.is_on ? 'ON' : 'OFF') + (d.is_default ? ' (default)' : '')),
      mk('span', 'color:var(--text-muted);flex:1;min-width:160px', d.reason || ''));
    const reason = mk('input', 'min-height:44px;width:220px;padding:0 8px;border:1px solid var(--border);border-radius:6px');
    reason.type = 'text'; reason.maxLength = 300; reason.placeholder = 'Reason (5-300 characters)';
    reason.setAttribute('aria-label', `Reason to switch ${d.department} ${d.is_on ? 'off' : 'on'}`);
    const go = mk('button', BTN + (d.is_on ? ';background:#fff;color:var(--green-deep)' : ';background:var(--green-deep);color:#fff'), d.is_on ? 'Switch off' : 'Switch on');
    go.type = 'button';
    go.addEventListener('click', async () => {
      go.disabled = true;
      const { data: res, error: e } = await supabase.rpc('set_department_bay_flow', { p_dept: d.department_id, p_on: !d.is_on, p_reason: reason.value });
      go.disabled = false;
      if (e) { msg.textContent = safeErrorMessage(e, 'Not changed.'); msg.style.color = 'var(--red,#c0392b)'; return; }
      const w = (res?.warnings || []);
      toast?.(`${d.department}: department procedures ${res?.on ? 'ON' : 'OFF'}.`);
      await renderBayFlowSetting(box, { supabase, toast });
      // R1-F2 (owner, 2 Dec 2026): each warning names its department (the line sits under the last row, which is another department)
      if (w.length) box.querySelector('[role="status"]')?.replaceChildren(...w.map(x => mk('div', 'color:#8a5a00', `⚠ ${d.department}: ${x}`)));
    });
    row.append(reason, go);
    card.append(row);
  }
  card.append(msg);
  box.replaceChildren(card);
}
