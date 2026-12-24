// joinCodes.js -- Session 409d (§666 joining by code; owner decisions 21 Dec 2026). Shared by admin.js (HR -> the invite card, All Staff,
// Login Access) and subscription.js (the platform admin's first-Super-Admin code):
//   • mountJoinCodePanel  -- "🔢 Join code" for an invite: issue_join_code (the 6 digits shown ONCE, read out face to face, never mailed);
//     for an invite with no email also the internal sign-in name (D1). "Remove blocking account" (delete_blocking_account: the Super Admin
//     or the MS, second factor, a reason) when an account blocks the join.
//   • mountResetCodePanel -- "🔑 Reset code" for a staff member who signs in with an internal name (issue_reset_code: second factor, a
//     reason; the person sets a new password on forgot-password.html with their sign-in name + this code).
//   • mountJoinsList      -- the Joins list (joins_list: the Super Admin's whole organisation, a Dept Admin's own department), with time,
//     device and IP per event (D2: the IP is cleared after 90 days) and Revoke (revoke_join: a reason).
// The SERVER decides every right; this only shows what it answers. DOM nodes + textContent only; no confirm() / alert().
import { safeErrorMessage } from '../../utils/errors.js';
import { BTN, BTN_OUT } from './staffContacts.js';

const mk = (tag, style, text) => { const e = document.createElement(tag); if (style) e.style.cssText = style; if (text != null) e.textContent = text; return e; };
const FIELD = "min-height:44px;border:1.5px solid var(--border);border-radius:8px;padding:0 10px;font:14px 'DM Sans',sans-serif";
const RED = 'var(--red,#c0392b)';
function panel(title) {
  const box = mk('div', 'padding:10px 12px;border:1.5px solid var(--green-mid,#2d7a4f);border-radius:8px;background:#f7fbf8;display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-top:8px');
  box.append(mk('div', 'flex-basis:100%;font-weight:600;font-size:13px;color:var(--green-deep)', title));
  return box;
}
function labelled(id, text, el) {
  const w = mk('label', 'display:flex;flex-direction:column;font-size:12px;font-weight:600;color:var(--text-mid);gap:3px', text);
  w.htmlFor = id; el.id = id; w.append(el); return w;
}
function status() { const m = mk('div', 'flex-basis:100%;font-size:12.5px;min-height:1em'); m.setAttribute('role', 'status'); m.setAttribute('aria-live', 'polite'); return m; }
const istTime = iso => iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—';
export const isInternalName = e => /@staff\.ayurxpert\.invalid$/i.test(String(e || ''));

// the code shown once, large, with its expiry -- and the internal sign-in name when there is one
function showCode(box, data, what) {
  const out = mk('div', 'flex-basis:100%;padding:10px 12px;border:1.5px dashed var(--green-deep);border-radius:8px;background:#fff');
  out.append(mk('div', 'font-size:12px;color:var(--text-mid)', `${what} — read it out to the person now. It is shown only this once and works for 30 minutes (until ${istTime(data.expires_at)} IST), once.`));
  out.append(mk('div', "font:700 30px 'DM Sans',sans-serif;letter-spacing:6px;color:var(--green-deep);margin:6px 0", String(data.code || '')));
  if (data.login_name) {
    out.append(mk('div', 'font-size:12.5px;color:var(--text-mid)', 'Their sign-in name (they need it to sign in — they have no email):'));
    out.append(mk('div', 'font:600 14px monospace;color:var(--text-dark,#1b1b1b);word-break:break-all', String(data.login_name)));
  }
  box.append(out);
}

/** mountJoinCodePanel(cell, { supabase, invite: { id, candidate_name }, toast, noFocus }) -- noFocus: opened by itself (the Joins highlight) */
export function mountJoinCodePanel(cell, { supabase, invite, toast, noFocus }) {
  const box = panel(`🔢 Join code for ${invite.candidate_name || 'this invite'}`);
  box.append(mk('div', 'flex-basis:100%;font-size:12.5px;color:var(--text-mid)',
    'For a person who is with you now (or on the phone with you). The code lets them finish joining from their invite link. '
    + 'Never print codes in advance.'));
  const issue = mk('button', BTN, 'Issue a join code'); issue.type = 'button';
  const msg = status();
  issue.addEventListener('click', async () => {
    issue.disabled = true; msg.textContent = '';
    const { data, error } = await supabase.rpc('issue_join_code', { p_invite: invite.id });
    issue.disabled = false;
    if (error) { msg.style.color = RED; msg.textContent = safeErrorMessage(error, 'The code could not be issued.'); return; }
    box.querySelectorAll('[data-code-out]').forEach(n => n.remove());
    const holder = mk('div', 'flex-basis:100%'); holder.dataset.codeOut = '1';
    showCode(holder, data, 'Join code'); box.insertBefore(holder, msg);
    issue.textContent = 'Issue a new code (the old one stops working)';
    toast?.('Join code issued ✓');
  });
  // "account already exists" / "used within the last hour": the Super Admin or the MS removes the blocking account (server-checked)
  const reason = mk('input', FIELD + ';width:240px'); reason.type = 'text'; reason.maxLength = 300; reason.placeholder = 'Reason (required)';
  const del = mk('button', BTN_OUT + ';color:#a01a1a;border-color:#e0b0b0', 'Remove blocking account'); del.type = 'button';
  del.addEventListener('click', async () => {
    if (reason.value.trim().length < 5) { msg.style.color = RED; msg.textContent = 'Give the reason (at least 5 characters).'; reason.focus(); return; }
    del.disabled = true;
    const { error } = await supabase.rpc('delete_blocking_account', { p_invite: invite.id, p_reason: reason.value.trim() });
    del.disabled = false;
    if (error) { msg.style.color = RED; msg.textContent = safeErrorMessage(error, 'The account could not be removed.'); return; }
    msg.style.color = 'var(--green-deep)'; msg.textContent = 'The blocking account was removed. The person can join now with a new code.';
    toast?.('Blocking account removed ✓');
  });
  const blockNote = mk('div', 'flex-basis:100%;font-size:12px;color:var(--text-muted)',
    'Only if the person is told "an account already exists" or "cannot be joined yet": the Super Admin or the Medical Superintendent removes '
    + 'that account (it has no staff profile) so they can join fresh.');
  box.append(issue, blockNote, labelled(`jc-why-${invite.id}`, 'Reason for removing', reason), del, msg);
  cell.replaceChildren(box);
  if (!noFocus) issue.focus();
}

/** mountResetCodePanel(cell, { supabase, staff: { id, full_name }, loginName, toast }) */
export function mountResetCodePanel(cell, { supabase, staff, loginName, toast }) {
  const box = panel(`🔑 Password reset code for ${staff.full_name || 'this staff member'}`);
  box.append(mk('div', 'flex-basis:100%;font-size:12.5px;color:var(--text-mid)',
    `${staff.full_name || 'They'} sign${staff.full_name ? 's' : ''} in with ${loginName || 'an internal sign-in name'} (no email), so "Forgot password" cannot reach them. `
    + 'Give them this code face to face or on the phone; they set a new password on the sign-in page ("Forgot password" → "I have a reset code"). '
    + 'You never see or type their password. Needs your authenticator code.'));
  const reason = mk('input', FIELD + ';width:260px'); reason.type = 'text'; reason.maxLength = 300; reason.placeholder = 'Reason (required)';
  const issue = mk('button', BTN, 'Issue a reset code'); issue.type = 'button';
  const msg = status();
  issue.addEventListener('click', async () => {
    if (reason.value.trim().length < 5) { msg.style.color = RED; msg.textContent = 'Give the reason (at least 5 characters).'; reason.focus(); return; }
    issue.disabled = true; msg.textContent = '';
    const { data, error } = await supabase.rpc('issue_reset_code', { p_profile: staff.id, p_reason: reason.value.trim() });
    issue.disabled = false;
    if (error) { msg.style.color = RED; msg.textContent = safeErrorMessage(error, 'The reset code could not be issued.'); return; }
    box.querySelectorAll('[data-code-out]').forEach(n => n.remove());
    const holder = mk('div', 'flex-basis:100%'); holder.dataset.codeOut = '1';
    showCode(holder, data, 'Reset code'); box.insertBefore(holder, msg);
    toast?.('Reset code issued ✓');
  });
  box.append(labelled(`rc-why-${staff.id}`, 'Reason', reason), issue, msg);
  cell.replaceChildren(box);
  reason.focus();
}

const EVENT_TEXT = {
  requested: 'Code requested (email)', sent: 'Code emailed', send_failed: 'Code email FAILED', issued_admin: 'Code issued by an admin',
  reissued: 'New code (the old one stopped)', wrong: 'Wrong code typed', locked: 'Code LOCKED (5 wrong)', completed: 'JOINED',
  account_exists: 'Account already exists', revoked: 'Revoked', reset_issued: 'Reset code issued', reset_completed: 'Password reset',
  adopted: 'Joined on an existing account (adopted)', adopt_blocked: 'Blocked: address used in the last hour', account_deleted: 'Blocking account removed',
};

/** mountJoinsList(container, { supabase, toast }) -- the Joins list (the server scopes it) */
export async function mountJoinsList(container, { supabase, toast }) {
  container.replaceChildren(mk('div', 'font-size:13px;color:var(--text-muted)', 'Loading the joins…'));
  const { data, error } = await supabase.rpc('joins_list', { p_days: 60 });
  if (error) { container.replaceChildren(mk('div', `font-size:13px;color:${RED}`, safeErrorMessage(error, 'The joins could not be loaded.'))); return; }
  const rows = Array.isArray(data) ? data : [];
  const wrap = mk('div', 'display:flex;flex-direction:column;gap:10px');
  wrap.append(mk('div', 'font-size:12.5px;color:var(--text-mid)',
    'Invites of the last 60 days and what happened to each: when, on which device and from which IP address (kept 90 days). '
    + 'Revoke a pending invite, or block an account that joined by mistake (a reason is required).'));
  if (!rows.length) wrap.append(mk('div', 'font-size:13px;color:var(--text-muted)', 'No invites in the last 60 days.'));
  for (const r of rows) {
    const card = mk('div', 'border:1px solid var(--border);border-radius:8px;padding:10px 12px;background:#fff');
    const head = mk('div', 'display:flex;flex-wrap:wrap;gap:8px;align-items:baseline');
    head.append(mk('strong', 'font-size:13px', r.candidate_name || 'Unnamed'), mk('span', 'font-size:12px;color:var(--text-mid)',
      [r.designation, r.department].filter(Boolean).join(' · ')));
    const state = r.invite_status === 'joined' ? `Joined ${istTime(r.joined_at)}` : r.invite_status === 'pending' ? 'Waiting' : r.invite_status === 'revoked' ? 'Revoked' : String(r.invite_status || '');
    head.append(mk('span', `font-size:11.5px;font-weight:600;padding:2px 8px;border-radius:10px;background:${r.invite_status === 'joined' ? '#e6f4ea' : r.invite_status === 'pending' ? '#fff8e6' : '#eee'}`, state));
    if (r.login_name) head.append(mk('span', 'font:12px monospace;color:var(--text-mid);word-break:break-all', `sign-in: ${r.login_name}`));
    card.append(head);
    // owner 21 Dec 2026 19:20: a joined account waiting for approval says, in words, whether it is a clean match and why not (the server's
    // rule, the same as Pending Staff Approvals) -- never colour alone
    if (r.review && typeof r.review === 'object') {
      const reasons = Array.isArray(r.review.reasons) ? r.review.reasons.map(String) : [];
      card.append(r.review.clean
        ? mk('div', 'margin-top:6px;font-size:12.5px;color:var(--green-deep)', '✅ Clean invite match — waiting in Pending Staff Approvals above; it can be approved together with others ("Approve selected").')
        : mk('div', 'margin-top:6px;font-size:12.5px;color:#8b1a1a;font-weight:600',
          `⚠️ Not a clean match: ${reasons.join('; ') || 'the server gave no reason'}. Check it and approve it one by one in Pending Staff Approvals above.`));
    }
    const evs = Array.isArray(r.events) ? r.events : [];
    if (evs.length) {
      const list = mk('ul', 'margin:6px 0 0;padding-left:18px;font-size:12px;color:var(--text-mid)');
      for (const e of evs.slice(0, 12)) {
        const li = mk('li', e.event === 'account_exists' || e.event === 'adopt_blocked' || e.event === 'locked' ? 'color:#7a5a10' : '',
          `${istTime(e.at)} — ${EVENT_TEXT[e.event] || e.event}${e.channel ? ` (${e.channel === 'admin' ? 'admin code' : 'email code'})` : ''}`
          + `${e.device ? ` · ${String(e.device).slice(0, 80)}` : ''}${e.ip ? ` · IP ${e.ip}` : ''}`);
        list.append(li);
      }
      card.append(list);
    }
    // Session 409d2 (§924, owner GO by name 23 Dec 2026 10:00): the join code where the invite flows lead -- every Waiting invite gets
    // 🔢 Join code (the one way in for a person with no email); when its events show "account already exists" / "adoption refused" the
    // panel opens by itself, with "Remove blocking account" in it, and the card says so in words (never colour alone)
    const blocked = r.invite_status === 'pending' && evs.some(e => e.event === 'account_exists' || e.event === 'adopt_blocked');
    if (r.invite_status === 'pending') {
      const holder = mk('div', 'margin-top:8px');
      const jc = mk('button', BTN_OUT, r.has_email ? '🔢 Join code' : '🔢 Join code — needed (no email)'); jc.type = 'button';
      jc.dataset.joinCode = String(r.invite_id);
      const open = (noFocus) => mountJoinCodePanel(holder, { supabase, invite: { id: r.invite_id, candidate_name: r.candidate_name }, toast, noFocus });
      jc.addEventListener('click', () => { if (holder.childElementCount) holder.replaceChildren(); else open(false); });
      if (blocked) {
        card.style.border = '2px solid #7a5a10'; card.style.background = '#fff8e6';
        card.append(mk('div', 'margin-top:6px;font-size:12.5px;font-weight:600;color:#7a5a10',
          '⚠️ An account is blocking this invite. Remove the blocking account below (Super Admin or Medical Superintendent, with a reason), then issue a new code.'));
      }
      const bar = mk('div', 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px'); bar.append(jc);
      card.append(bar, holder);
      if (blocked) open(true);
    }
    // 🔑 Reset code on a JOINED row whose person signs in with an internal name and is no longer waiting for approval (owner 10:00: a password
    // reset is a sign-in problem; Login Access is where an admin looks). The server decides who may issue it.
    if (r.invite_status === 'joined' && r.login_name && r.joined_profile_id && !r.review) {
      const holder = mk('div', 'margin-top:8px');
      const rb = mk('button', BTN_OUT, '🔑 Reset code'); rb.type = 'button'; rb.dataset.resetCode = String(r.joined_profile_id);
      rb.addEventListener('click', () => {
        if (holder.childElementCount) { holder.replaceChildren(); return; }
        mountResetCodePanel(holder, { supabase, staff: { id: r.joined_profile_id, full_name: r.candidate_name }, loginName: r.login_name, toast });
      });
      const bar = mk('div', 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px'); bar.append(rb);
      card.append(bar, holder);
    }
    if (r.invite_status === 'pending' || r.invite_status === 'joined') {
      const reason = mk('input', FIELD + ';width:220px'); reason.type = 'text'; reason.maxLength = 300; reason.placeholder = 'Reason (required)';
      const rv = mk('button', BTN_OUT + ';color:#a01a1a;border-color:#e0b0b0', r.invite_status === 'joined' ? 'Block this account' : 'Revoke invite'); rv.type = 'button';
      const msg = status();
      rv.addEventListener('click', async () => {
        if (reason.value.trim().length < 5) { msg.style.color = RED; msg.textContent = 'Give the reason (at least 5 characters).'; reason.focus(); return; }
        rv.disabled = true;
        const { error: e2 } = await supabase.rpc('revoke_join', { p_invite: r.invite_id, p_reason: reason.value.trim() });
        rv.disabled = false;
        if (e2) { msg.style.color = RED; msg.textContent = safeErrorMessage(e2, 'Could not revoke.'); return; }
        toast?.(r.invite_status === 'joined' ? 'Account blocked ✓' : 'Invite revoked ✓');
        mountJoinsList(container, { supabase, toast });
      });
      const row = mk('div', 'display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-top:8px');
      row.append(labelled(`jl-why-${r.invite_id}`, 'Reason', reason), rv, msg);
      card.append(row);
    }
    wrap.append(card);
  }
  container.replaceChildren(wrap);
}
