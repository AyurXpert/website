import { registerStaff } from '../core/auth.js';
import { supabase } from '../core/db/supabaseClient.js';
import { ENV } from '../config/env.js';
import { isValidEmail, isValidPhone, validatePassword } from '../utils/validators.js';
import { wireDelegatedEvents } from '../utils/domEvents.js';
import { scorePasswordStrength, checkPasswordPwned, isObviouslyWeak } from '../utils/passwordSecurity.js';

wireDelegatedEvents();

function _esc(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

// DOB → age auto-calculator (optional field, live hint under the input) -- same formula
// reception.js already uses for patient DOB, reused here for staff.
function _ageFromDob(dob) {
  if (!dob) return null;
  const today = new Date(), birth = new Date(dob);
  let age = today.getFullYear() - birth.getFullYear();
  if (today.getMonth() < birth.getMonth() ||
     (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())) age--;
  return age;
}
window.onSignupDobChange = function(dob) {
  const age = _ageFromDob(dob);
  document.getElementById('staff-age-hint').textContent = (age !== null && age >= 0) ? `Age: ${age} years` : '';
};

// Pre-fill from URL params
// Supports: ?t=CODE (legacy), ?org=CODE&role=ROLE&token=UUID (recruitment join link),
// ?pinv=UUID (NCISM position invite — pre-scoped department + designation, see below)
const _urlParams   = new URLSearchParams(window.location.search);
const _joinToken   = _urlParams.get('token') || null;
const _pinvToken   = _urlParams.get('pinv') || null;
let _prefillCode   = (_urlParams.get('org') || _urlParams.get('t') || sessionStorage.getItem('pending_tenant_code') || '').toUpperCase();
let _prefillRole   = _urlParams.get('role') || '';

// Position-invite state, populated by _loadPositionInvite() below when ?pinv= is present
let _pinvDeptId = null;
let _pinvDesignation = null;

window.upperizeInput = function(el) {
  el.value = el.value.toUpperCase();
};

function _prefill() {
  const codeEl = document.getElementById('tenant-code');
  const roleEl = document.getElementById('staff-role');
  if (_prefillCode && codeEl) {
    codeEl.value = _prefillCode;
    if (_joinToken || _pinvToken) {
      // Lock org code so candidate can't change it
      codeEl.readOnly = true;
      codeEl.style.cssText += ';background:#f8fdf9;cursor:not-allowed;color:var(--text-mid)';
    }
  }
  if (_prefillRole && roleEl && !_pinvToken) {
    roleEl.value = _prefillRole;
    if (_joinToken) {
      roleEl.disabled = true;
      roleEl.style.cssText += ';background:#f8fdf9;cursor:not-allowed';
    }
    // Trigger role-dependent field visibility (position invites hide this
    // dropdown entirely in _loadPositionInvite() — must not re-trigger
    // onRoleChange()'s own _loadDepts() call, which would re-show dept-field)
    window.onRoleChange && window.onRoleChange(_prefillRole);
  }
  if (_prefillCode && _prefillRole && !_pinvToken) {
    // Auto-load departments for dept-requiring roles (position invites set their
    // own department directly — see _loadPositionInvite() — no dropdown needed)
    window._loadDepts && window._loadDepts();
  }
}

// Show welcome banner and look up org name for recruitment join-link arrivals
if (_joinToken && _prefillCode) {
  (async function _showInviteBanner() {
    const banner   = document.getElementById('invite-banner');
    const bannerTx = document.getElementById('invite-banner-text');
    banner.style.display = '';
    // Get org name from tenant code
    const { data } = await supabase.rpc('get_tenant_by_code', { p_code: _prefillCode });
    const orgName  = data?.[0]?.name || _prefillCode;
    const roleLabel = {
      doctor:'Doctor / Vaidya', receptionist:'Receptionist', pharmacist:'Pharmacist',
      nurse:'Nurse', lab_tech:'Lab Technician', therapist:'Therapist',
      accountant:'Accountant', student:'PG Student / Intern',
    }[_prefillRole] || _prefillRole;
    bannerTx.innerHTML = `Your appointment letter from <strong>${_esc(orgName)}</strong> has pre-filled your organisation code and role (<strong>${_esc(roleLabel)}</strong>).<br/>
      Complete the form below to set up your account — your admin will be notified for final approval.`;
  })();
}

// NCISM position-invite arrivals (?pinv=TOKEN) — the department, designation and
// HMS role are all pre-scoped by whoever generated the invite (admin.html's NCISM
// Staffing Compliance panel), so the role/department dropdowns are hidden entirely
// rather than just locked, and a small position summary is shown instead.
const DESIG_LABELS = {
  professor:'Professor', hod:'Head of Department', associate_professor:'Associate Professor',
  assistant_professor:'Assistant Professor', senior_resident:'Senior Resident', junior_resident:'Junior Resident',
  medical_director:'Medical Director', medical_superintendent:'Medical Superintendent',
  deputy_medical_superintendent:'Deputy Medical Superintendent', administrative_officer:'Administrative Officer',
  opd_incharge:'Office Superintendent', resident_medical_officer:'Resident Medical Officer',
  emergency_medical_officer:'Emergency Medical Officer', general_duty_medical_officer:'General Duty Medical Officer',
  resident_surgical_officer:'Resident Surgical Officer',
  nursing_superintendent:'Nursing Superintendent (Matron)', deputy_nursing_superintendent:'Assistant Matron',
  staff_nurse:'Staff Nurse', ward_sister:'Ward Sister', anm:'Auxiliary Nurse Midwife',
  accountant:'Accountant', receptionist:'Receptionist', registration_clerk:'Registration Clerk',
  billing_clerk:'Billing Clerk', medical_record_officer:'Medical Record Officer',
  medical_record_technician:'Medical Record Technician', pharmacist:'Pharmacist', chief_pharmacist:'Dispensary In-charge',
  pharmacy_assistant:'Pharmacy Assistant', lab_technician:'Lab Technician', lab_attendant:'Lab Attendant',
  radiographer:'Radiographer', microbiologist:'Microbiologist', ot_technician:'OT Technician',
  cssd_technician:'CSSD Technician', cssd_incharge:'CSSD In-charge', pk_incharge:'Panchakarma In-charge',
  senior_therapist:'Senior Therapist', therapist:'Therapist', yoga_instructor:'Yoga Instructor',
  palha_diet_incharge:'Palha-diet In-charge', dietitian:'Dietitian', diet_cook:'Ayurvedic Diet Cook', attender:'Attender',
  ot_attendant:'OT Attendant', anushastra_technician:'Anushastra Karma Technician', cssd_aya:'CSSD / Sterilisation Aya',
  ecg_technician:'ECG Technician', microbiology_lab_assistant:'Lab Assistant — Microbiology',
};

let _positionInviteValid = false;
let _firstAdminInvite = false;   // Session 379a: a new organisation's first Super Admin
let _inviteHasEmail = false;     // Session 409d (§666): the email code, else the admin's code

async function _loadPositionInvite() {
  const errBox = document.getElementById('position-invite-error');
  const { data, error } = await supabase.rpc('get_position_invite', { p_token: _pinvToken });
  const row = data?.[0];

  if (error || !row) {
    errBox.textContent = 'This invite link is invalid. Please ask your admin to send a new one.';
    errBox.style.display = 'flex';
    document.getElementById('btn-submit').disabled = true;
    return;
  }
  if (row.status !== 'pending') {
    // Session 366: an invite link works 14 days (the server reports 'expired'); a re-sent invite has a new link
    errBox.textContent = row.status === 'joined'
      ? 'This invite link has already been used. Please ask your admin to send a new one if this is a mistake.'
      : row.status === 'expired'
      ? 'This invite link has expired. Please ask your admin for a new one.'
      : 'This invite link is no longer valid. Please ask your admin to send a new one.';
    errBox.style.display = 'flex';
    document.getElementById('btn-submit').disabled = true;
    return;
  }

  _prefillCode      = row.tenant_code || _prefillCode;
  _prefillRole      = row.role || '';
  _pinvDeptId       = row.department_id || null;
  _pinvDesignation  = row.designation || null;
  _positionInviteValid = true;
  _firstAdminInvite = row.role === 'super_admin';

  // Hide the generic role/department pickers entirely — this join is pre-scoped
  document.getElementById('staff-role').closest('.field').style.display = 'none';
  document.getElementById('dept-field').style.display = 'none';

  // Pre-fill (never lock) name/phone/email from whatever the admin typed when creating
  // the invite — previously these always came through blank, so the staff member had no
  // way to know or confirm what the admin had on file, and any typo on either side went
  // uncaught. Left fully editable so the staff member can correct a mistake either side
  // made before submitting.
  // Session 409d2 (§925): the banner below names exactly what was filled -- the name, the phone, or both
  const prefilled = [];
  if (row.candidate_name) { document.getElementById('staff-name').value = row.candidate_name; prefilled.push('name'); }
  if (row.phone)          { document.getElementById('staff-phone').value = row.phone; prefilled.push('phone'); }
  const prefilledContact = prefilled.length > 0;
  // Session 409d (§666, owner 21 Dec 2026): an invite joins with a 6-digit code. The joiner never sees, types or changes the address the
  // code goes to -- the email box is hidden on an invite and the address is not shown anywhere.
  _inviteHasEmail = ('has_email' in row) ? row.has_email === true : !!row.email;
  document.getElementById('email-field').style.display = 'none';
  document.getElementById('join-code-field').style.display = '';
  document.getElementById('join-code-intro').textContent = _inviteHasEmail
    ? 'We will send a 6-digit code to the email address your administrator recorded for you. It is valid for 30 minutes.'
    : 'Ask your administrator for your 6-digit join code. It is valid for 30 minutes.';
  document.getElementById('btn-send-code').style.display = _inviteHasEmail ? '' : 'none';

  const banner = document.getElementById('position-invite-banner');
  const bannerTx = document.getElementById('position-invite-banner-text');
  const desigLabel = _firstAdminInvite ? 'its first Super Admin' : (DESIG_LABELS[_pinvDesignation] || _pinvDesignation);
  banner.style.display = '';
  // nosemgrep: javascript.browser.security.raw-html-concat.raw-html-concat -- every interpolated value (tenant_name/tenant_code, desigLabel, department_name) is passed through _esc() before concatenation
  bannerTx.innerHTML = `You're joining <strong>${_esc(row.tenant_name || row.tenant_code)}</strong> as <strong>${_esc(desigLabel)}</strong>`
    + (row.department_name ? ` in the <strong>${_esc(row.department_name)}</strong> department` : '')
    + (_firstAdminInvite ? '.<br/>Fill in your details below. Your account is ready as soon as you finish.'
                         : `.<br/>Fill in your details below to set up your account — your admin will be notified for final approval.`)
    + (prefilledContact ? `<br/><span style="opacity:.85">We've pre-filled your ${prefilled.join(' and ')} below from what your admin entered — please check ${prefilled.length > 1 ? 'them' : 'it'} and correct anything that's wrong.</span>` : '');
}

// Session 409d (§666): the two Edge Functions, called signed out with our publishable key in the apikey header ONLY (the key is not a JWT;
// never on Authorization). That key is a stray-traffic filter, not authentication -- the server's invite token, single-use code and limits
// are the protection. An answer is always { ok, message? }; a network failure becomes a plain sentence (never an error code).
async function _joinFn(name, body) {
  try {
    const res = await fetch(`${ENV.SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ENV.SUPABASE_ANON_KEY },
      body: JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (data && typeof data.ok === 'boolean') return data;
    return { ok: false, message: 'Something went wrong. Please try again.' };
  } catch {
    return { ok: false, message: 'No connection. Please check your internet and try again.' };
  }
}

let _codeSentAt = 0;
window.sendJoinCode = async function() {
  clearError();
  const btn = document.getElementById('btn-send-code');
  const status = document.getElementById('join-code-status');
  if (Date.now() - _codeSentAt < 30000) { status.textContent = 'A code was just sent. Please wait a moment before asking again.'; return; }
  btn.disabled = true; status.textContent = 'Sending…';
  const r = await _joinFn('join-code-send', { token: _pinvToken });
  btn.disabled = false;
  if (r.ok) {
    _codeSentAt = Date.now();
    status.textContent = 'A code has been sent to the email address your administrator recorded. It is valid for 30 minutes. Check your spam folder if it does not arrive.';
    btn.textContent = 'Send a new code';
    document.getElementById('join-code').focus();
  } else {
    status.textContent = '';
    showError(r.message || 'The code could not be sent. Please ask your administrator for a join code.');
  }
};

(async function _boot() {
  if (_pinvToken) await _loadPositionInvite();
  _prefill();
})();

window.togglePw = function(inputId, btn) {
  const input = document.getElementById(inputId);
  const isText = input.type === 'text';
  input.type = isText ? 'password' : 'text';
  btn.innerHTML = isText ? '&#128065;' : '&#128584;';
};

window.checkStrength = function(pw) {
  const fill  = document.getElementById('strength-fill');
  const label = document.getElementById('strength-label');
  if (!fill || !label) return;
  const lvl = scorePasswordStrength(pw);
  fill.style.width     = lvl.pct;
  fill.style.background = lvl.color;
  label.textContent    = lvl.label;
};

const HPR_ROLES  = ['doctor','nurse','pharmacist','lab_tech','therapist'];
const DEPT_ROLES = ['doctor','nurse','therapist','lab_tech','student','diet_staff','mrd_staff'];
let _depts = [];

window._loadDepts = async function _loadDepts() {
  const code = document.getElementById('tenant-code').value.trim();
  const role = document.getElementById('staff-role').value;
  const field = document.getElementById('dept-field');
  if (!code || !DEPT_ROLES.includes(role)) return;
  const sel = document.getElementById('staff-dept');
  sel.innerHTML = '<option value="">— Loading… —</option>';
  field.style.display = '';
  const { data } = await supabase.rpc('get_departments_for_signup', { p_tenant_code: code });
  _depts = data || [];
  if (!_depts.length) {
    field.style.display = 'none';
    return;
  }
  sel.innerHTML = '<option value="">— Select your department —</option>' +
    _depts.map(d => `<option value="${_esc(d.id)}">${_esc(d.name)}${d.ncism_code ? ' ('+_esc(d.ncism_code)+')' : ''}</option>`).join('');
};

// Session 366 (B1, owner 28 Oct 2026): signed out, the code lookup also says whether this organisation takes signups with only the
// code -- "invite only" shows as soon as the code is entered (the server still refuses such a signup at submit either way)
let _codeInviteOnly = false;
async function _checkSelfSignup() {
  const box  = document.getElementById('code-invite-only');
  const btn  = document.getElementById('btn-submit');
  const code = document.getElementById('tenant-code').value.trim();
  if (_pinvToken || !box) return;
  _codeInviteOnly = false;
  box.style.display = 'none';
  if (btn) btn.disabled = false;
  if (!code) return;
  const { data, error } = await supabase.rpc('get_tenant_by_code', { p_code: code });
  if (document.getElementById('tenant-code').value.trim() !== code) return;   // the code changed while waiting
  const row = !error && data?.[0];
  if (row && row.self_signup === false) {
    _codeInviteOnly = true;
    box.textContent = `${row.name || 'This organisation'} adds new staff by invite only. Please ask your administrator for an invite link (sent by email or WhatsApp).`;
    box.style.display = '';
    if (btn) btn.disabled = true;
  }
}

window.onCodeBlur = function() {
  _checkSelfSignup();
  if (DEPT_ROLES.includes(document.getElementById('staff-role').value)) window._loadDepts();
};
if (_prefillCode && !_pinvToken) _checkSelfSignup();

window.onRoleChange = function(role) {
  const showHpr = HPR_ROLES.includes(role) ? '' : 'none';
  document.getElementById('hpr-field').style.display       = showHpr;
  document.getElementById('state-reg-field').style.display = showHpr;
  if (DEPT_ROLES.includes(role)) {
    _loadDepts();
  } else {
    document.getElementById('dept-field').style.display = 'none';
  }
};

window.handleSignup = async function() {
  clearError();

  const code     = document.getElementById('tenant-code').value.trim();
  const role     = _positionInviteValid ? _prefillRole : document.getElementById('staff-role').value;
  const name     = document.getElementById('staff-name').value.trim();
  const gender   = document.getElementById('staff-gender').value;
  const dob      = document.getElementById('staff-dob').value || null;
  const email    = document.getElementById('staff-email').value.trim();
  const phone    = document.getElementById('staff-phone').value.trim();
  const pw       = document.getElementById('staff-password').value;
  const confirm  = document.getElementById('staff-confirm').value;
  const hprId    = document.getElementById('staff-hpr').value.trim();
  const stateReg = document.getElementById('staff-state-reg').value.trim();
  const deptId   = _positionInviteValid ? _pinvDeptId
                    : (DEPT_ROLES.includes(role) ? document.getElementById('staff-dept').value : null);

  // Session 409d (§666): an invite joins with a code through join-complete -- no signUp, no email typed here, never an error code shown
  if (_positionInviteValid) return _joinWithCode({ name, gender, dob, phone, pw, confirm, hprId, stateReg });

  if (!code)          return showError('Please enter your organisation code.');
  if (_codeInviteOnly && !_positionInviteValid)
                      return showError('This organisation adds new staff by invite only. Please ask your administrator for an invite link.');
  if (!role)          return showError('Please select your role.');
  if (!_positionInviteValid && DEPT_ROLES.includes(role) && _depts.length && !deptId)
                      return showError('Please select your department.');
  if (!name)          return showError('Please enter your full name.');
  if (!gender)        return showError('Please select your gender.');
  if (!email)         return showError('Please enter your email address.');
  if (!isValidEmail(email)) return showError('Please enter a valid email address.');
  if (!phone)         return showError('Please enter your phone number.');
  if (!isValidPhone(phone)) return showError('Please enter a valid 10-digit mobile number.');
  const pwCheck = validatePassword(pw);
  if (!pwCheck.valid) return showError(pwCheck.message);
  if (pw !== confirm) return showError('Passwords do not match. Please re-enter.');
  if (isObviouslyWeak(pw)) return showError('That password is too common or predictable. Please choose another.');

  const btn = document.getElementById('btn-submit');
  setLoading(btn, true);

  const pwned = await checkPasswordPwned(pw);
  if (pwned.pwned) {
    setLoading(btn, false);
    return showError(`This password has appeared in ${pwned.count.toLocaleString()} known data breaches. Please choose a different one.`);
  }

  const result = await registerStaff({
    fullName:     name,
    gender,
    dateOfBirth:  dob,
    email,
    password:     pw,
    phone,
    role,
    tenantCode:   code,
    hprId:        hprId    || null,
    stateRegId:   stateReg || null,
    departmentId: deptId   || null,
    // Session 349: with an invite the server takes the role / designation / department / rights from the invite row itself
    inviteToken:  _positionInviteValid ? _pinvToken : null,
  });

  if (!result.success) {
    showError(result.error || 'Signup failed. Please check your details and try again.');
    setLoading(btn, false);
    return;
  }

  // If arrived via recruitment join link, mark application as joined -- Session 366 (§353): on the server, by the account that has just
  // signed up into that organisation (the browser can no longer change job_applications)
  if (_joinToken) {
    try { await supabase.rpc('mark_job_application_joined', { p_join_token: _joinToken }); }
    catch (_) { /* non-critical — silent fail */ }
  }

  // NCISM position invite: the server marked it joined (used once) when it created the profile -- Session 349

  if (_firstAdminInvite) {   // Session 379a: no one approves the first Super Admin
    document.querySelector('#success-screen .success-title').textContent = 'Your account is ready';
    document.querySelector('#success-screen .success-body').textContent = 'You are the first Super Admin of this organisation. Sign in to set it up.';
  }
  document.getElementById('form-view').style.display = 'none';
  document.getElementById('success-screen').style.display = 'block';
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

async function _joinWithCode(f) {
  const joinCode = document.getElementById('join-code').value.replace(/\s/g, '');
  if (!f.name)        return showError('Please enter your full name.');
  if (!f.gender)      return showError('Please select your gender.');
  if (!f.phone)       return showError('Please enter your phone number.');
  if (!isValidPhone(f.phone)) return showError('Please enter a valid 10-digit mobile number.');
  if (!/^[0-9]{6}$/.test(joinCode)) return showError(_inviteHasEmail
    ? 'Enter the 6-digit code from the email (press "Send me the code" first).'
    : 'Enter the 6-digit join code your administrator gave you.');
  const pwCheck = validatePassword(f.pw);
  if (!pwCheck.valid) return showError(pwCheck.message);
  if (f.pw !== f.confirm) return showError('Passwords do not match. Please re-enter.');
  if (isObviouslyWeak(f.pw)) return showError('That password is too common or predictable. Please choose another.');

  const btn = document.getElementById('btn-submit');
  setLoading(btn, true);
  const pwned = await checkPasswordPwned(f.pw);
  if (pwned.pwned) {
    setLoading(btn, false);
    return showError(`This password has appeared in ${pwned.count.toLocaleString()} known data breaches. Please choose a different one.`);
  }
  const r = await _joinFn('join-complete', {
    purpose: 'join', token: _pinvToken, code: joinCode, password: f.pw,
    details: { full_name: f.name, phone: f.phone, gender: f.gender, date_of_birth: f.dob || '', hpr_id: f.hprId || '', registration_number: f.stateReg || '' },
  });
  if (!r.ok) {
    setLoading(btn, false);
    return showError(r.message || 'The join could not be completed. Please try again.');
  }
  if (_firstAdminInvite) {   // Session 379a: no one approves the first Super Admin
    document.querySelector('#success-screen .success-title').textContent = 'Your account is ready';
    document.querySelector('#success-screen .success-body').textContent = 'You are the first Super Admin of this organisation. Sign in to set it up.';
  }
  const signin = document.getElementById('success-signin');
  signin.textContent = r.login_name
    ? `Your sign-in name is ${r.login_name} — write it down. Sign in with it and the password you just set. If you forget the password, ask your administrator for a reset code.`
    : 'Sign in with your email address and the password you just set.';
  signin.style.display = '';
  document.getElementById('form-view').style.display = 'none';
  document.getElementById('success-screen').style.display = 'block';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showError(msg) {
  document.getElementById('alert-error-text').textContent = msg;
  document.getElementById('alert-error').classList.add('show');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function clearError() {
  document.getElementById('alert-error').classList.remove('show');
}
function setLoading(btn, on) {
  btn.classList.toggle('loading', on);
  btn.disabled = on;
}
