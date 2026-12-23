import { supabase } from '../core/db/supabaseClient.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { validatePassword } from '../utils/validators.js';
import { scorePasswordStrength, checkPasswordPwned, isObviouslyWeak } from '../utils/passwordSecurity.js';
import { safeErrorMessage } from '../utils/errors.js';
import { ENV } from '../config/env.js';

wireDelegatedEvents();

document.getElementById('navbar-logo').addEventListener('error', function() {
  this.style.display = 'none';
});

// ── Detect recovery mode from URL hash ──────────────────────────────────────
function getHashParams() {
  const hash = window.location.hash.substring(1);
  return Object.fromEntries(new URLSearchParams(hash));
}

const params = getHashParams();
if (params.type === 'recovery' && params.access_token) {
  document.getElementById('step-request').style.display = 'none';
  document.getElementById('step-reset').style.display   = 'block';
  // Set the session from the recovery token so updateUser works
  supabase.auth.setSession({ access_token: params.access_token, refresh_token: params.refresh_token || '' });
}

// ── Step 1: Send reset email ────────────────────────────────────────────────
window.sendReset = async function() {
  const email  = document.getElementById('email').value.trim();
  const btn    = document.getElementById('btn-send');
  const alertEl = document.getElementById('alert-request');

  alertEl.className = 'alert'; alertEl.textContent = '';  // class only: an inline display:none hid every message (found 8 Nov 2026, session 382)

  if (!email) { showAlert(alertEl, 'error', 'Please enter your email address.'); return; }
  // Session 409d (D1 / §916): an internal sign-in name has no mailbox -- the page never sends a reset mail to it (the address cannot receive
  // mail; a send would only bounce). The person asks the administrator for a reset code instead.
  if (/@staff\.ayurxpert\.invalid$/i.test(email)) {
    showAlert(alertEl, 'error', 'This sign-in name has no mailbox, so no reset email can be sent. Ask your administrator for a reset code, then press "I have a reset code from my administrator".');
    return;
  }

  btn.disabled = true; btn.textContent = 'Sending…';

  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + '/forgot-password.html'
  });

  btn.disabled = false; btn.textContent = 'Send Reset Link';

  if (error) {
    showAlert(alertEl, 'error', 'Could not send reset email. Please check the address and try again.');
  } else {
    showAlert(alertEl, 'success',
      '✓ Reset link sent! Check your inbox (and spam folder). The link expires in 1 hour.');
    document.getElementById('email').value = '';
  }
};

// ── Step 2: Update password ─────────────────────────────────────────────────
window.updatePassword = async function() {
  const pw      = document.getElementById('new-password').value;
  const confirm = document.getElementById('confirm-password').value;
  const btn     = document.getElementById('btn-update');
  const alertEl = document.getElementById('alert-reset');

  alertEl.className = 'alert'; alertEl.textContent = '';  // class only: an inline display:none hid every message (found 8 Nov 2026, session 382)

  const pwCheck = validatePassword(pw);
  if (!pwCheck.valid) {
    showAlert(alertEl, 'error', pwCheck.message);
    document.getElementById('new-password').focus(); return;
  }
  if (pw !== confirm) {
    showAlert(alertEl, 'error', 'Passwords do not match.');
    document.getElementById('confirm-password').focus(); return;
  }
  if (isObviouslyWeak(pw)) {
    showAlert(alertEl, 'error', 'That password is too common or predictable. Please choose another.');
    document.getElementById('new-password').focus(); return;
  }

  btn.disabled = true; btn.textContent = 'Checking…';

  const pwned = await checkPasswordPwned(pw);
  if (pwned.pwned) {
    btn.disabled = false; btn.textContent = 'Update Password';
    showAlert(alertEl, 'error',
      `This password has appeared in ${pwned.count.toLocaleString()} known data breaches. Please choose a different one.`);
    document.getElementById('new-password').focus(); return;
  }

  btn.textContent = 'Updating…';

  const { error } = await supabase.auth.updateUser({ password: pw });

  btn.disabled = false; btn.textContent = 'Update Password';

  if (error) {
    // Session 382 (§359): the server refused the password itself -> say so; anything else -> the expired-link message as before
    showAlert(alertEl, 'error', error.code === 'weak_password'
      ? safeErrorMessage(error)
      : 'Could not update password. The reset link may have expired. Please request a new one.');
  } else {
    showAlert(alertEl, 'success', '✓ Password updated successfully! Redirecting to sign in…');
    setTimeout(() => { window.location.href = 'login.html'; }, 2000);
  }
};

// ── Session 409d (D1): reset with the administrator's code (join-complete, purpose 'reset') ─────────────
// Signed out; our publishable key goes in the apikey header ONLY (it is not a JWT). That key is a stray-traffic filter, NOT authentication --
// the protection is the single-use code (5 attempts, 30 minutes) and the server's checks.
window.showResetCode = function() {
  document.getElementById('step-request').style.display = 'none';
  document.getElementById('step-code').style.display = 'block';
  document.getElementById('rc-login').focus();
};
window.resetWithCode = async function() {
  const login = document.getElementById('rc-login').value.trim().toLowerCase();
  const code = document.getElementById('rc-code').value.replace(/\s/g, '');
  const pw = document.getElementById('rc-password').value;
  const confirm = document.getElementById('rc-confirm').value;
  const alertEl = document.getElementById('alert-code');
  const btn = document.getElementById('btn-code');
  alertEl.className = 'alert'; alertEl.textContent = '';
  if (!/@staff\.ayurxpert\.invalid$/.test(login)) { showAlert(alertEl, 'error', 'Enter the sign-in name your administrator gave you (it ends @staff.ayurxpert.invalid). Staff with an email use "Send Reset Link" instead.'); return; }
  if (!/^[0-9]{6}$/.test(code)) { showAlert(alertEl, 'error', 'Enter the 6-digit code from your administrator.'); return; }
  const pwCheck = validatePassword(pw);
  if (!pwCheck.valid) { showAlert(alertEl, 'error', pwCheck.message); return; }
  if (pw !== confirm) { showAlert(alertEl, 'error', 'Passwords do not match.'); return; }
  if (isObviouslyWeak(pw)) { showAlert(alertEl, 'error', 'That password is too common or predictable. Please choose another.'); return; }
  btn.disabled = true; btn.textContent = 'Checking…';
  const pwned = await checkPasswordPwned(pw);
  if (pwned.pwned) {
    btn.disabled = false; btn.textContent = 'Set New Password';
    showAlert(alertEl, 'error', `This password has appeared in ${pwned.count.toLocaleString()} known data breaches. Please choose a different one.`);
    return;
  }
  let r = null;
  try {
    const res = await fetch(`${ENV.SUPABASE_URL}/functions/v1/join-complete`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ENV.SUPABASE_ANON_KEY },
      body: JSON.stringify({ purpose: 'reset', login, code, password: pw }),
    });
    try { r = await res.json(); } catch { r = null; }
  } catch { r = { ok: false, message: 'No connection. Please check your internet and try again.' }; }
  btn.disabled = false; btn.textContent = 'Set New Password';
  if (r && r.ok) {
    showAlert(alertEl, 'success', '✓ Password updated. Redirecting to sign in…');
    setTimeout(() => { window.location.href = 'login.html'; }, 2000);
  } else {
    showAlert(alertEl, 'error', (r && r.message) || 'The password could not be changed. Please try again, or ask your administrator for a new code.');
  }
};

// ── Helpers ─────────────────────────────────────────────────────────────────
function showAlert(el, type, msg) {
  el.className = `alert ${type} show`;
  el.textContent = msg;
}

window.togglePw = function(inputId, btn) {
  const inp = document.getElementById(inputId);
  inp.type = inp.type === 'password' ? 'text' : 'password';
  btn.textContent = inp.type === 'password' ? '👁' : '🙈';
};

window.checkStrength = function(pw) {
  const fill  = document.getElementById('strength-fill');
  const label = document.getElementById('strength-label');
  const lvl = scorePasswordStrength(pw);
  fill.style.width      = lvl.pct;
  fill.style.background  = lvl.color;
  label.textContent     = lvl.label;
};

// Enter key on email field
document.getElementById('email').addEventListener('keydown', e => {
  if (e.key === 'Enter') window.sendReset();
});
document.getElementById('confirm-password').addEventListener('keydown', e => {
  if (e.key === 'Enter') window.updatePassword();
});
