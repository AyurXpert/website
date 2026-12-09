// js/core/auth.js
// AyurXpert — complete authentication module
// Handles: login, logout, tenant registration, staff signup,
//          approval workflow, session management, route protection

import { supabase } from './db/supabaseClient.js';
import {
  ROLES,
  ROLE_HOME,
  PUBLIC_PAGES,
  SESSION_KEYS,
  MFA_MANDATORY_ROLES,
  SUPABASE_URL,
} from '../config/constants.js';
import { logAudit } from './auditLogger.js';
import { safeErrorMessage } from '../utils/errors.js';
import { RETURN_KEY, safeReturnPath } from '../utils/signInGate.js';
import { rememberOrgCode } from '../utils/rememberedOrg.js';
import { getTabUser, setTabUser, clearTabUser, blockTab, isTabBlocked, onTabBlocked, TAB_USER_KEY } from './tabUser.js';
import { isRuleDHod } from '../utils/hodAccess.js';

// TODO §253: a designation that has its own landing page (role home otherwise).
// The yoga instructor is role 'therapist' + designation 'yoga_instructor' and works on
// yoga.html, not on the Panchakarma sessions page that every other therapist lands on.
const DESIGNATION_HOME = {
  yoga_instructor: 'yoga.html',
};

export function getHomePage(profile) {
  if (profile?.role === ROLES.THERAPIST && DESIGNATION_HOME[profile?.designation]) {
    return DESIGNATION_HOME[profile.designation];
  }
  // D3 (spec §2.9, owner OD2): the Medical Superintendent's home is the MS desk (the page needs role doctor / dept_admin, primary or
  // second, and this designation). The Deputy MS keeps doctor.html (spec §2.9 risks).
  if (profile?.designation === 'medical_superintendent' && (profile?.role === ROLES.DOCTOR || profile?.role === ROLES.DEPT_ADMIN)) {
    return 'ms-desk.html';
  }
  return ROLE_HOME[profile?.role] || 'admin.html';
}

// Session 354b (owner, 21 Oct 2026): pages a designation may not open although its role may.
// The yoga instructor has no Panchakarma, Kriya Kalpa or Anushastra work (owner, 21 Oct 2026).
// One list for both the menu (navbar.js hides the link) and requireAuth (redirects to the
// designation's home). A second role grants its own access on top, so it lifts the restriction.
const DESIGNATION_DENIED_PAGES = {
  yoga_instructor: ['therapist.html', 'kriyakalpa.html', 'anushastra.html'],
};

export function isPageDeniedForDesignation(profile, page) {
  if (profile?.role !== ROLES.THERAPIST || profile?.secondary_role) return false;
  return (DESIGNATION_DENIED_PAGES[profile?.designation] || []).includes(page);
}

// §432 (owner, 5 Nov 2026): a hospital, teaching hospital or college has its own front-desk staff, so an account whose only way to Reception is the
// role doctor does not work there. A clinic, PK centre or dispensary keeps it. The same rule as the server's _doctor_desk_closed(), which also refuses
// the writes; a second role cashier opens the page for its Lab Bills only.
const STAFFED_FRONT_DESK_TYPES = ['hospital', 'teaching_hospital', 'college'];
export function isReceptionClosedForDoctor(profile, tenant) {
  const roles = [profile?.role, profile?.secondary_role];
  if (!roles.includes(ROLES.DOCTOR) || roles.some(r => ['receptionist', 'nurse', 'dept_admin', 'super_admin', 'cashier'].includes(r))) return false;
  return !tenant?.type || STAFFED_FRONT_DESK_TYPES.includes(tenant.type);
}

// §435 (owner, 6 Nov 2026): pages closed to a doctor at a hospital, teaching hospital or college; a clinic, PK centre or dispensary keeps them. One list for requireAuth, the
// menu (navbar.js) and dept-hub.js. others = the other roles that have the page, primary or second (null = any other role); hod = a department head keeps it (Rule D);
// designations = an office that works on the page. An account with another way in keeps the page, as with Reception above.
// Opening a page is not writing on it: the server decides (§445). Owner, 6 Nov 2026: HODs keep the five quality pages until the fine-tuning by department (§446, after the pilot).
const OFFICE_DOCTORS = ['medical_superintendent', 'deputy_medical_superintendent', 'resident_medical_officer'];
const DOCTOR_CLOSED_PAGES = {
  'shift-close.html': { others: ['receptionist', 'nurse', 'cashier', 'accountant', 'finance_manager', 'dept_admin', 'super_admin', 'lab_tech', 'pharmacist', 'nurse_manager', 'therapist'] },
  'lab-nabl.html': { others: ['lab_tech', 'nurse', 'dept_admin', 'super_admin'], designations: ['pathologist', 'lab_incharge', ...OFFICE_DOCTORS], hod: true },
  'aushadha-nirman.html': { others: ['pharmacist', 'dept_admin', 'super_admin'], designations: OFFICE_DOCTORS, hod: true },
  'sterilisation.html': { others: ['nurse', 'receptionist', 'dept_admin', 'super_admin'], designations: ['cssd_incharge', ...OFFICE_DOCTORS], hod: true },
  'bmw.html': { others: ['nurse', 'receptionist', 'dept_admin', 'super_admin'], designations: ['bmw_officer', ...OFFICE_DOCTORS], hod: true },
  'iqac.html': { others: ['receptionist', 'dept_admin', 'super_admin'], designations: ['iqac_coordinator', ...OFFICE_DOCTORS], hod: true },
  'pk-protocol-admin.html': { others: null, designations: ['pk_incharge', 'medical_director', 'principal', 'medical_superintendent', 'deputy_medical_superintendent'] },
  'fee-admin.html': { others: ['dept_admin', 'super_admin', 'accountant', 'finance_manager'], hod: true },   // Session 359: the HOD gives step 1 of a fee
};
export function isPageClosedForDoctor(profile, tenant, page) {
  const rule = DOCTOR_CLOSED_PAGES[page];
  const roles = [profile?.role, profile?.secondary_role].filter(Boolean);
  if (!rule || !roles.includes(ROLES.DOCTOR)) return false;
  if (tenant?.type && !STAFFED_FRONT_DESK_TYPES.includes(tenant.type)) return false;
  if (roles.some(r => r !== ROLES.DOCTOR && (rule.others === null || rule.others.includes(r)))) return false;
  if ((rule.designations || []).includes(profile?.designation)) return false;
  return !(rule.hod && isRuleDHod(profile));
}


// 27 Aug 2026 — shared safety net for every signup flow below. Both
// registerTenant() and registerStaff() call auth.signUp() BEFORE writing the
// row(s) that make the account usable (tenants+profiles, or just profiles).
// If any of those writes then fails — for any reason, not just the specific
// state_reg_id bug this was built for (see memory
// `auth_js_state_reg_id_signup_bug.md`) — the auth.users row is otherwise
// permanently orphaned: no profile means no way to log in or be approved,
// but the email is already taken, so retrying signup fails with "already
// registered." Call this right before throwing on any post-signUp() write
// failure, so the same email is immediately safe to retry with.
//
// signup-rollback (Edge Function) deletes ONLY the calling user's own
// account, and only after re-verifying server-side that it truly has zero
// profile rows — see that function's own comments for the full safety
// reasoning. This helper is deliberately best-effort and swallows its own
// errors: a rollback failure (network blip, function down) must never mask
// or replace the real error the caller is already about to throw.
// orphanedTenantId: pass the just-created tenants.id when a WRITE AFTER the
// tenant row (i.e. the profile insert) is what failed — registerTenant()'s
// tenant-insert failure itself has no tenant row to clean up yet, so it's
// omitted there.
async function _rollbackFailedSignup(orphanedTenantId = null) {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return;
    const res = await fetch(`${SUPABASE_URL}/functions/v1/signup-rollback`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${session.access_token}`,
        ...(orphanedTenantId ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(orphanedTenantId ? { body: JSON.stringify({ orphanedTenantId }) } : {}),
    });
    // Local session now points at a deleted (or otherwise no-longer-usable)
    // account either way — clear it so a retry starts clean instead of
    // carrying a stale token.
    if (res.ok) await supabase.auth.signOut();
  } catch (err) {
    console.warn('_rollbackFailedSignup failed (non-fatal):', err);
  } finally {
    // Session 389 SA1a-F1: whatever the clean-up call answered (on the rehearsal stack it was 503), this browser never stays signed in
    // as a half-made account -- 'local' needs no server answer
    try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* ignore */ }
    clearTabUser();
  }
}


// ═══════════════════════════════════════════════════════════
// 1. TENANT REGISTRATION
//    Called from register.html when a NEW hospital/clinic
//    subscribes to AyurXpert for the first time.
//    Creates: auth user + tenant row + super_admin profile
// ═══════════════════════════════════════════════════════════

export async function registerTenant({
  tenantName, tenantType, fullName,
  email, password, phone, city, state
}) {
  try {
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName } }
    });
    if (authError) {
      // safeErrorMessage() is deliberately generic everywhere else (never
      // echoes raw Postgres/Auth internals to end users), but "this email
      // already has an account" is not sensitive here -- it's the single
      // most actionable thing a signing-up user can hear, and every
      // mainstream signup form says exactly this. Emails are unique across
      // the whole Supabase project, not per-tenant, so this commonly fires
      // when someone reuses an email already registered under a different
      // organisation, not just a real duplicate signup attempt.
      const already = authError.code === 'user_already_exists'
        || /already registered|already exists/i.test(authError.message || '');
      // Session 389 SA1a-F2 (owner option (a), 22 Nov 2026): never say an email is already registered -- one neutral answer. The
      // sign-in service still answers "already registered" to a direct call until "Confirm email" is ON (TODO §655, before 7 Dec).
      throw new Error(already
        ? 'We could not create an account with this email. If you already have an AyurXpert account, sign in or use "Forgot password". Otherwise check the email, or ask your administrator for an invite link.'
        : safeErrorMessage(authError, 'Could not create account. Please try again.'));
    }

    const userId = authData.user.id;

    // Session 305: organisation + super_admin profile are created together, server-side, with
    // platform defaults for plan/subscription fields (sql/session305d_tenant_registration_lockdown.sql)
    // -- browsers can no longer insert tenants directly. One transaction, so no orphaned tenant.
    const { data: tenant, error: tenantError } = await supabase.rpc('register_tenant', {
      p_tenant_name: tenantName,
      p_tenant_type: tenantType,
      p_full_name:   fullName,
      p_phone:       phone || null,
      p_city:        city  || null,
      p_state:       state || null,
    });
    if (tenantError || !tenant?.id) {
      await _rollbackFailedSignup();
      throw new Error(safeErrorMessage(tenantError, 'Could not create organisation. Please try again with the same email address.'));
    }

    // Gives hospital/pk_center/clinic tenants a working department/OPD/bed structure
    // from their very first login instead of a completely empty bed-admin.html/
    // opd-admin.html — teaching_hospital/college go through the separate NCISM
    // subscription-request flow instead (platform_approve_ncism_request), unaffected
    // here. Non-fatal: a seeding hiccup shouldn't roll back a successful registration —
    // the admin can always add departments/OPDs manually if this silently fails.
    if (['hospital', 'pk_center', 'clinic'].includes(tenantType)) {
      const { error: seedError } = await supabase.rpc('seed_default_org_structure', { p_tenant_id: tenant.id });
      if (seedError) console.error('seed_default_org_structure error:', seedError);
    }

    return { success: true, tenant, userId };

  } catch (error) {
    console.error('registerTenant error:', error);
    return { success: false, error: error.message };
  }
}


// ═══════════════════════════════════════════════════════════
// 2. STAFF SIGNUP
//    Called from signup.html when a doctor / receptionist /
//    pharmacist etc. joins an existing hospital.
//    Creates: auth user + profile with status = pending_approval
// ═══════════════════════════════════════════════════════════

export async function registerStaff({
  fullName, email, password, phone, gender = null, dateOfBirth = null,
  role, tenantCode, hprId = null, stateRegId = null, departmentId = null, inviteToken = null
}) {
  try {
    // Session 389 SA1a-F1 (rehearsal, 22 Nov 2026): a sign-up made while this browser is signed in (e.g. in a tab of a staff member)
    // replaced that person's sign-in with the new account, the tab guard (§250) then refused the profile call, and a half-made sign-in
    // account was left behind. Refused BEFORE any account is made; a signed-out tab forgets whom it belonged to.
    const { data: { session: existing } } = await supabase.auth.getSession();
    if (existing) throw new Error('This browser is signed in to AyurXpert. Sign out first (or use another Chrome profile), then create the new account.');
    if (isTabBlocked()) throw new Error('This page was opened as another user. Reload to continue.');
    clearTabUser();

    const { data: subRows, error: tenantError } = await supabase
      .rpc('get_tenant_subscription_info', { p_code: tenantCode });

    const info = subRows?.[0] || null;

    if (tenantError || !info) throw new Error(
      'Organisation code not found. Please check the code with your admin.'
    );

    // Subscription checks
    if (info.subscription_status === 'suspended')
      throw new Error('This organisation\'s account is suspended. Please contact your administrator.');
    if (info.subscription_status === 'expired')
      throw new Error('This organisation\'s subscription has expired. Please ask your admin to renew.');
    // Session 383 (D10): with an invite link the staff limit was already checked when the invite was made (an intern / PG scholar invite
    // uses no staff place) -- this signed-out pre-check is only for a self sign-up.
    // Session 389 SA1a (owner D3, 22 Nov 2026): the server no longer tells a signed-out visitor the limit or the headcount -- only
    // can_self_join (self-signup ON, not suspended / expired, a staff place free). The server re-checks the limit at register_staff_profile.
    // (D7: the page goes to the website BEFORE the migration -- with the old server, which has no can_self_join yet, the old check runs)
    const canSelfJoin = ('can_self_join' in info) ? info.can_self_join === true
                                                  : !(info.max_users && info.current_user_count >= info.max_users);
    if (!inviteToken && !canSelfJoin)
      throw new Error('This organisation has reached its staff limit. Please ask your administrator.');

    // the organisation's name for the confirmation message (get_tenant_by_code: the public name, the same call signup.html makes)
    const { data: nameRows } = await supabase.rpc('get_tenant_by_code', { p_code: tenantCode });
    const tenant = { name: nameRows?.[0]?.name || 'your organisation' };

    const { data: authData, error: authError } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName } }
    });
    if (authError) {
      // safeErrorMessage() is deliberately generic everywhere else (never
      // echoes raw Postgres/Auth internals to end users), but "this email
      // already has an account" is not sensitive here -- it's the single
      // most actionable thing a signing-up user can hear, and every
      // mainstream signup form says exactly this. Emails are unique across
      // the whole Supabase project, not per-tenant, so this commonly fires
      // when someone reuses an email already registered under a different
      // organisation, not just a real duplicate signup attempt.
      const already = authError.code === 'user_already_exists'
        || /already registered|already exists/i.test(authError.message || '');
      // Session 389 SA1a-F2 (owner option (a), 22 Nov 2026): never say an email is already registered -- one neutral answer. The
      // sign-in service still answers "already registered" to a direct call until "Confirm email" is ON (TODO §655, before 7 Dec).
      throw new Error(already
        ? 'We could not create an account with this email. If you already have an AyurXpert account, sign in or use "Forgot password". Otherwise check the email, or ask your administrator for an invite link.'
        : safeErrorMessage(authError, 'Could not create account. Please try again.'));
    }

    // Session 349 (TODO §213): the profile is created on the server -- the browser can no longer insert one (or choose its own rights).
    // Without an invite: the role from the signup list, no designation / second role / monitoring / department scope. With an invite
    // (signup.html?pinv=): everything comes from the invite row, which the server marks used in the same step.
    const { error: profileError } = await supabase.rpc('register_staff_profile', {
      p_tenant_code: tenantCode, p_role: role, p_full_name: fullName, p_phone: phone || null, p_gender: gender || null,
      p_date_of_birth: dateOfBirth || null, p_hpr_id: hprId || null, p_registration_number: stateRegId || null,
      p_department_id: departmentId || null, p_invite_token: inviteToken || null,
    });
    if (profileError) {
      // registerStaff() has no tenant row of its own to clean up (it joins an
      // existing tenant) — only the just-created auth account, via the shared
      // _rollbackFailedSignup() helper (see its own comment above).
      await _rollbackFailedSignup();
      throw new Error(safeErrorMessage(profileError, 'Could not create profile. Please try again with the same email address.'));
    }

    return {
      success: true,
      userId: authData.user.id,
      message: `Your request has been sent to ${tenant.name}. You will receive an email once your account is approved.`
    };

  } catch (error) {
    console.error('registerStaff error:', error);
    return { success: false, error: error.message };
  }
}


// ═══════════════════════════════════════════════════════════
// 3. LOGIN
//    Works for ALL roles. Blocks login if not active.
// ═══════════════════════════════════════════════════════════

// Writes the app's own "logged in" sessionStorage state and redirects to the
// role's landing page. Must only ever be called once aal2 is satisfied for a
// user who has a verified MFA factor (see the aal check in login() below) —
// this is deliberately the ONE place that establishes app-level login state,
// so an MFA challenge that hasn't been completed yet can never look "logged in".
async function _finalizeLogin(user, profile) {
  sessionStorage.setItem(SESSION_KEYS.USER,      JSON.stringify(user));
  sessionStorage.setItem(SESSION_KEYS.PROFILE,   JSON.stringify(profile));
  sessionStorage.setItem(SESSION_KEYS.TENANT,    JSON.stringify(profile.tenants));
  sessionStorage.setItem(SESSION_KEYS.TENANT_ID, profile.tenant_id);
  sessionStorage.setItem(SESSION_KEYS.ROLE,      profile.role);
  sessionStorage.setItem(SESSION_KEYS.SECONDARY_ROLE, profile.secondary_role || '');
  sessionStorage.setItem(SESSION_KEYS.MONITORING_ACCESS, profile.has_monitoring_access ? '1' : '');
  setTabUser(profile.id); // §250: this tab now belongs to this user
  _noteSignIn(); // §434: a new sign-in starts the idle time again
  _markTab();    // Session 386e (owner Q6): this browser tab is a live one
  // §319 (Session 362): this browser now remembers the account's OWN organisation for the login page's branding (only here: after a
  // SUCCESSFUL sign-in, MFA done -- never from an email lookup)
  rememberOrgCode(profile.tenants?.tenant_code);

  // §7h — the organisation's modules, decided by the server (type defaults + overrides, Session 331)
  await _loadModules();

  await logAudit('login', 'profiles', profile.id,
    { role: profile.role, tenant: profile.tenants?.name },
    { tenantId: profile.tenant_id, userId: profile.id, userName: profile.full_name }
  );

  // §118 -- signed in from a print page's "Sign in" button: go back to that document (our own print pages only)
  let back = null;
  try { back = safeReturnPath(sessionStorage.getItem(RETURN_KEY)); sessionStorage.removeItem(RETURN_KEY); } catch { back = null; }
  const destination = back || getHomePage(profile);
  window.location.href = destination;
}

export async function login({ email, password }) {
  // §250: signing in on this tab makes it the new user's tab -- forget the old one first,
  // or the request guard would refuse the new user's own sign-in requests
  clearTabUser();
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email, password
    });
    if (error) throw error;

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('*, tenants(*)')
      .eq('id', data.user.id)
      .single();

    if (profileError) throw new Error(
      'Profile not found. Please contact your administrator.'
    );

    // Session 204 — allowlist, not a blocklist: only 'active' may proceed. The
    // previous version explicitly listed 4 statuses to block (pending_approval/
    // approved/rejected/suspended), but profiles.status has 8 real values —
    // on_leave/inactive/blocked (exactly what hr.js's "Mark On Leave"/"Mark
    // Inactive"/"Block" actions set) were silently missing, so login() let them
    // straight through. requireAuth() on the very next page load did still catch
    // them (it already used a correct allowlist), but as a confusing flash-then-
    // bounce instead of a clear message here. Fail-closed for any future status
    // value too, not just the ones anticipated today.
    if (profile.status !== 'active') {
      await supabase.auth.signOut({ scope: 'global' });
      const statusMessages = {
        pending_approval: 'Your account is pending approval. Please wait for your administrator to activate it.',
        approved:         'Your account is approved but department access has not been assigned yet. Please wait.',
        rejected:         'Your account request was not approved. Please contact your administrator.',
        suspended:        'Your account has been suspended. Please contact your administrator.',
        on_leave:         'Your account is currently marked on leave. Please contact your administrator.',
        inactive:         'Your account has been marked inactive. Please contact your administrator.',
        blocked:          'Your account has been blocked. Please contact your administrator.',
      };
      throw new Error(statusMessages[profile.status] || 'Your account is not active. Please contact your administrator.');
    }

    // MFA gate: if this user has a verified TOTP factor, the session is only at
    // aal1 right after signInWithPassword — do NOT establish app-level "logged
    // in" state yet. Hand back to the caller so it can show a code-entry step;
    // verifyMfaAndFinishLogin() below completes the login once the code checks out.
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal && aal.nextLevel === 'aal2' && aal.nextLevel !== aal.currentLevel) {
      const { data: factors } = await supabase.auth.mfa.listFactors();
      const totpFactor = factors?.totp?.find(f => f.status === 'verified');
      return { success: true, mfaRequired: true, factorId: totpFactor?.id };
    }

    await _finalizeLogin(data.user, profile);
    return { success: true };

  } catch (error) {
    console.error('login error:', error);
    return { success: false, error: error.message };
  }
}

// Completes the MFA challenge login() deferred (see the aal check above) and
// finishes the login the same way login() would have for a non-MFA account.
export async function verifyMfaAndFinishLogin({ factorId, code }) {
  try {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) throw new Error(safeErrorMessage(error, 'Invalid code. Please try again.'));

    const { data: { user } } = await supabase.auth.getUser();
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('*, tenants(*)')
      .eq('id', user.id)
      .single();
    if (profileError) throw new Error('Profile not found. Please contact your administrator.');

    await _finalizeLogin(user, profile);
    return { success: true };
  } catch (error) {
    console.error('verifyMfaAndFinishLogin error:', error);
    return { success: false, error: error.message };
  }
}

// Session 129 -- self-service recovery when the authenticator app/device is
// unavailable. The caller already has a valid aal1 session at this point
// (login() already completed signInWithPassword() before the MFA screen
// renders), so mfa-backup-verify only needs that session's JWT, not the
// password again. On success the account's TOTP factor(s) are already gone
// server-side, so requireAuth()'s existing mandatory-MFA check will force a
// fresh enrollment on the very next protected-page load -- no new logic
// needed here beyond finishing this login exactly like a normal MFA pass.
export async function verifyBackupCodeAndFinishLogin({ code }) {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Session expired. Please log in again.');

    const res = await fetch('https://xvlvifiebafvgzlixdee.supabase.co/functions/v1/mfa-backup-verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
      body: JSON.stringify({ code }),
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Invalid or already-used backup code.');

    // 384 rehearsal R3 (10 Nov 2026): the server removed the authenticator; refresh the stored session so it no longer lists it (else
    // requireAuth() sees "an authenticator + a password-only token" and sends the person back to the code step). Best effort: requireAuth()
    // also asks the server before it does that.
    try { await supabase.auth.refreshSession(); } catch { /* requireAuth() re-checks with the server */ }

    const { data: { user } } = await supabase.auth.getUser();
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('*, tenants(*)')
      .eq('id', user.id)
      .single();
    if (profileError) throw new Error('Profile not found. Please contact your administrator.');

    await _finalizeLogin(user, profile);
    return { success: true };
  } catch (error) {
    console.error('verifyBackupCodeAndFinishLogin error:', error);
    return { success: false, error: error.message };
  }
}


// ═══════════════════════════════════════════════════════════
// 4. LOGOUT
// ═══════════════════════════════════════════════════════════

export async function logout() {
  clearTimeout(_inactivityTimer);
  // Session 371B (plan session 370 B8 / D1a 7): signing out ends my open duty sessions (registration, screening ...) on the server.
  // Best effort, at most 2 s -- a slow network must never stop a sign-out; the nightly job ends anything left open.
  try {
    await Promise.race([supabase.rpc('end_my_duty'), new Promise(r => setTimeout(r, 2000))]);
  } catch { /* the sign-out goes on */ }
  // OD17 (owner, 8 Dec 2026): the saved main-menu copies (localStorage ax:d3-main:<user>:<role>, d3Menu.js) go with the sign-out -- the
  // next person on this browser never sees them (the pulled-in / out preference ax:d3-main-open:<user> is a setting, not a menu: kept)
  try { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && k.startsWith('ax:d3-main:')) localStorage.removeItem(k); } }
  catch { /* storage blocked: nothing kept either */ }
  const { error } = await supabase.auth.signOut({ scope: 'global' }); // invalidate ALL sessions on all devices
  // Owner, 6 Nov 2026: the server could not be told (no connection), and the library then keeps the session: this browser's copy goes here, signed out means signed out
  if (error) { try { localStorage.removeItem(supabase.auth.storageKey); } catch { /* storage blocked */ } }
  sessionStorage.clear();
  _tellOtherTabs('logout');   // Session 386e (owner Q6): the other tabs of this browser clear their copies too (incl. a pending ABHA address)
  try { localStorage.removeItem(_LIVE_TABS); } catch { /* storage blocked */ }
  window.location.replace('login.html'); // replace prevents back-button returning to protected page
}


// ═══════════════════════════════════════════════════════════
// 5. APPROVAL WORKFLOW
// ═══════════════════════════════════════════════════════════

export async function getPendingApprovals() {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, role, phone, created_at, designation, department_id, secondary_role, has_monitoring_access, scope_department_id')   // Session 349: everything requested
    .eq('tenant_id', getCurrentTenantId())
    .eq('status', 'pending_approval')
    .order('created_at', { ascending: true });

  if (error) { console.error('getPendingApprovals error:', error); return []; }
  return data;
}

export async function approveStaff(profileId, departmentId) {
  const { error } = await supabase
    .from('profiles')
    .update({
      status:        'approved',
      department_id: departmentId,
      approved_by:   getCurrentProfile().id,
      approved_at:   new Date().toISOString(),
    })
    .eq('id', profileId)
    .eq('tenant_id', getCurrentTenantId());

  if (error) return { success: false, error: safeErrorMessage(error, 'Could not approve staff.') };
  return { success: true };
}

export async function rejectStaff(profileId, reason = '') {
  const { error } = await supabase
    .from('profiles')
    .update({
      status:           'rejected',
      rejection_reason: reason,
      approved_by:      getCurrentProfile().id,
      approved_at:      new Date().toISOString(),
    })
    .eq('id', profileId)
    .eq('tenant_id', getCurrentTenantId());

  if (error) return { success: false, error: safeErrorMessage(error, 'Could not reject staff request.') };
  return { success: true };
}

export async function activateStaff(profileId, permissions) {
  try {
    const { error: permError } = await supabase
      .from('profile_departments')
      .insert({
        profile_id:            profileId,
        department_id:         permissions.departmentId,
        tenant_id:             getCurrentTenantId(),
        can_access_opd:        permissions.opd        || false,
        can_access_ipd:        permissions.ipd        || false,
        can_access_pharmacy:   permissions.pharmacy   || false,
        can_access_lab:        permissions.lab        || false,
        can_access_accounts:   permissions.accounts   || false,
        can_access_hr:         permissions.hr         || false,
        can_access_panchkarma: permissions.panchkarma || false,
        can_access_store:      permissions.store      || false,
        can_access_reports:    permissions.reports    || false,
        can_read:              permissions.canRead    ?? true,
        can_write:             permissions.canWrite   || false,
        can_delete:            permissions.canDelete  || false,
        assigned_by:           getCurrentProfile().id,
      });
    if (permError) throw new Error(safeErrorMessage(permError, 'Could not save staff permissions.'));

    const { error: profileError } = await supabase
      .from('profiles')
      .update({ status: 'active', is_active: true })
      .eq('id', profileId)
      .eq('tenant_id', getCurrentTenantId());
    if (profileError) throw new Error(safeErrorMessage(profileError, 'Could not activate staff.'));

    return { success: true };
  } catch (error) {
    console.error('activateStaff error:', error);
    return { success: false, error: error.message };
  }
}

export async function suspendStaff(profileId) {
  const { error } = await supabase
    .from('profiles')
    .update({ status: 'suspended', is_active: false })
    .eq('id', profileId)
    .eq('tenant_id', getCurrentTenantId());

  if (error) return { success: false, error: safeErrorMessage(error, 'Could not suspend staff.') };
  return { success: true };
}


// ═══════════════════════════════════════════════════════════
// 6. SESSION HELPERS
// ═══════════════════════════════════════════════════════════

export function getCurrentProfile() {
  const raw = sessionStorage.getItem(SESSION_KEYS.PROFILE);
  return raw ? JSON.parse(raw) : null;
}

export function getCurrentTenantId() {
  return sessionStorage.getItem(SESSION_KEYS.TENANT_ID) || null;
}

export function getCurrentRole() {
  return sessionStorage.getItem(SESSION_KEYS.ROLE) || null;
}

// A second, additive system-access role (e.g. a doctor who also holds
// dept_admin for a Deputy MS / HOD-type position) -- null for the vast
// majority of staff who only ever have one role.
export function getCurrentSecondaryRole() {
  return sessionStorage.getItem(SESSION_KEYS.SECONDARY_ROLE) || null;
}

// A narrow, read-only cross-cutting grant (e.g. Deputy MS) -- deliberately
// separate from role/secondaryRole, since it never unlocks a write action,
// only page-load access to pages independently verified to be mutation-free.
export function getCurrentHasMonitoringAccess() {
  return sessionStorage.getItem(SESSION_KEYS.MONITORING_ACCESS) === '1';
}

export function getCurrentTenant() {
  const raw = sessionStorage.getItem(SESSION_KEYS.TENANT);
  return raw ? JSON.parse(raw) : null;
}

// §7h — the server's answer for this organisation (get_my_modules(): every module key -> true / false,
// from module_defaults + tenants.modules overrides). Session 331: no longer defaulted in the browser.
async function _loadModules() {
  const { data, error } = await supabase.rpc('get_my_modules');
  if (error || !data || typeof data !== 'object') {
    sessionStorage.removeItem(SESSION_KEYS.MODULES);   // fail closed: hasModule() is false until they load
    return;
  }
  sessionStorage.setItem(SESSION_KEYS.MODULES, JSON.stringify(data));
}

// §7h — true only if the server said this module is on for this organisation. Fails CLOSED (Session 331):
// before, a missing map (e.g. a new tab) meant every module was on.
export function hasModule(key) {
  const raw = sessionStorage.getItem(SESSION_KEYS.MODULES);
  if (!raw) return false;
  try { return JSON.parse(raw)[key] === true; } catch { return false; }
}

export function getCurrentModules() {
  const raw = sessionStorage.getItem(SESSION_KEYS.MODULES);
  return raw ? JSON.parse(raw) : {};
}


// ═══════════════════════════════════════════════════════════
// 7. ROUTE GUARD
//    Add to top of every protected page:
//    import { requireAuth } from './js/core/auth.js';
//    await requireAuth(['doctor', 'receptionist']);
// ═══════════════════════════════════════════════════════════

// --- Security hardening (WASA remediation) ---

// Inject security meta tags once per page load
function _injectSecurityMeta() {
  if (document.querySelector('meta[name="ax-sec"]')) return;
  const head = document.head;
  const add = (attrs) => {
    const m = document.createElement('meta');
    Object.entries(attrs).forEach(([k, v]) => m.setAttribute(k, v));
    head.appendChild(m);
  };
  // CSP — dedicated directives per WASA retest requirement (unsafe-eval removed)
  add({ 'http-equiv': 'Content-Security-Policy',
        content: [
          "default-src 'none'",
          // Session 386f (TODO §614 / §510, owner D1 / D9, 19 Nov 2026): no 'unsafe-inline' for scripts, no CDN, no Google Fonts, no
          // Cloudflare analytics -- every library and font is served from our own site (vendor/, css/fonts.css).
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https://*.supabase.co",
          "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://abhasbx.abdm.gov.in https://phrsbx.abdm.gov.in https://healthid.abdm.gov.in",
          "font-src 'self'",
          "manifest-src 'self'",
          "worker-src 'self'",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'"
        ].join('; ')
      });
  // Prevent MIME sniffing
  add({ 'http-equiv': 'X-Content-Type-Options', content: 'nosniff' });
  // Referrer policy
  add({ name: 'referrer', content: 'strict-origin-when-cross-origin' });
  // Prevent caching of authenticated pages (back-button after logout)
  add({ 'http-equiv': 'Cache-Control', content: 'no-store, no-cache, must-revalidate, private' });
  add({ 'http-equiv': 'Pragma', content: 'no-cache' });
  add({ name: 'ax-sec', content: '1' }); // sentinel
}

// Clickjacking frame-buster
function _frameGuard() {
  if (window !== window.top) {
    window.top.location.href = window.location.href;
  }
}

// ── Session 386e (owner Q6, 18 Nov 2026): a shared computer -- the browser was closed, so the next person is not signed in as the last one ──
// The sign-in is kept by the browser (localStorage) after it is closed. Each open tab of this site carries a mark in its own sessionStorage
// (gone when the browser is closed; Chrome must start with "Open the New Tab page", pilot site check item 37). A page that finds no mark
// asks the other tabs of this browser ("anyone alive?", BroadcastChannel). No mark and no answer = the browser was closed since the
// sign-in: this browser's copy of the session is removed (scope local: other devices stay signed in) BEFORE the page is shown.
// Any doubt (storage blocked, no BroadcastChannel) = keep the session, never sign out on doubt. The 15-minute idle rule also runs before
// the page is shown now, and on the sign-in page.
const _TAB_MARK = 'ax_tab_alive';
const _ALIVE_CHANNEL = 'ax-alive';
let _aliveListener = null;
// Owner OK 18 Nov 2026 (frozen / discarded tabs): every live tab also keeps its id in a list in localStorage -- added when a page may show,
// removed only when the tab is really closed or navigates away (pagehide, not kept in the back-forward cache). A tab Chrome FREEZES or
// DISCARDS (Memory Saver / Energy Saver / a background tab) runs no script and so never removes its id: it still counts as "browser open"
// and a new tab is not signed out. Ids older than 12 hours are dropped (after a crash / power cut the list is never cleaned: the 15-minute
// idle rule then protects, as on LIVE before 386e). The tab's own id lives in its sessionStorage, so a discarded tab keeps it on reload.
const _LIVE_TABS = 'ax_live_tabs';
const _TAB_ID = 'ax_tab_id';
const _LIVE_TAB_MAX_MS = 12 * 60 * 60 * 1000;
function _liveTabs() {
  let m = {};
  try { m = JSON.parse(localStorage.getItem(_LIVE_TABS) || '{}') || {}; } catch { m = {}; }
  const now = Date.now(), out = {};
  for (const [id, ts] of Object.entries(m)) if (typeof ts === 'number' && now - ts >= 0 && now - ts < _LIVE_TAB_MAX_MS) out[id] = ts;
  return out;
}
function _saveLiveTabs(m) { try { localStorage.setItem(_LIVE_TABS, JSON.stringify(m)); } catch { /* storage blocked: the ping still decides */ } }
function _myTabId() {
  try {
    let id = sessionStorage.getItem(_TAB_ID);
    if (!id) { id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)); sessionStorage.setItem(_TAB_ID, id); }
    return id;
  } catch { return null; }
}
let _liveTabWatching = false;
function _registerLiveTab() {
  const id = _myTabId(); if (!id) return;
  const m = _liveTabs(); m[id] = Date.now(); _saveLiveTabs(m);
  if (_liveTabWatching) return;
  _liveTabWatching = true;
  // a real close or navigate-away removes this tab; a page kept in the back-forward cache stays listed
  // beforeunload too: Chrome runs it when the whole browser is QUIT (a pagehide-only page is skipped on a fast shutdown -- found in the
  // 386e frozen-tab test, 18 Nov 2026); nothing is prompted. A page then kept in the back-forward cache is re-listed by pageshow.
  window.addEventListener('beforeunload', () => { const t = _liveTabs(); delete t[id]; _saveLiveTabs(t); });
  window.addEventListener('pagehide', e => { if (e.persisted) return; const t = _liveTabs(); delete t[id]; _saveLiveTabs(t); });
  window.addEventListener('pageshow', () => { const t = _liveTabs(); t[id] = Date.now(); _saveLiveTabs(t); });
  document.addEventListener('resume', () => { const t = _liveTabs(); t[id] = Date.now(); _saveLiveTabs(t); });
}
function _otherLiveTabListed() {
  let own = null; try { own = sessionStorage.getItem(_TAB_ID); } catch { /* none */ }
  return Object.keys(_liveTabs()).some(id => id !== own);
}

function _sessionStorageOk() {
  try { sessionStorage.setItem('ax_probe', '1'); sessionStorage.removeItem('ax_probe'); return true; } catch { return false; }
}
function _tabMarked() { try { return sessionStorage.getItem(_TAB_MARK) === '1'; } catch { return false; } }
function _markTab() {
  try { sessionStorage.setItem(_TAB_MARK, '1'); } catch { /* storage blocked: the check is skipped then */ }
  _registerLiveTab();
  _listenAlive();
}
function _listenAlive() {
  if (_aliveListener || typeof BroadcastChannel === 'undefined') return;
  try {
    _aliveListener = new BroadcastChannel(_ALIVE_CHANNEL);
    _aliveListener.onmessage = e => {
      if (e.data === 'anyone?' && _tabMarked()) _aliveListener.postMessage('here');
      if (e.data === 'logout') {
        // Session 386e: another tab signed out -- this tab forgets its data (e.g. a pending ABHA address) but keeps WHO it was opened as
        // (and its live-tab mark), so the §250 check covers the page with "signed out" at once
        try {
          const keep = [TAB_USER_KEY, _TAB_MARK, _TAB_ID].map(k => [k, sessionStorage.getItem(k)]);
          sessionStorage.clear();
          for (const [k, v] of keep) if (v !== null) sessionStorage.setItem(k, v);
        } catch { /* nothing to clear */ }
        setTimeout(_checkTabUser, 0);
      }
    };
  } catch { _aliveListener = null; }
}
function _tellOtherTabs(msg) {
  if (typeof BroadcastChannel === 'undefined') return;
  try { const c = new BroadcastChannel(_ALIVE_CHANNEL); c.postMessage(msg); c.close(); } catch { /* best effort */ }
}
// true = another live tab of this site answered (or we cannot ask: never sign out on doubt)
function _otherTabAlive(waitMs = 400) {
  if (typeof BroadcastChannel === 'undefined') return Promise.resolve(true);
  return new Promise(resolve => {
    let c;
    try { c = new BroadcastChannel(_ALIVE_CHANNEL); } catch { resolve(true); return; }
    const done = v => { clearTimeout(t); try { c.close(); } catch { /* closed */ } resolve(v); };
    const t = setTimeout(() => done(false), waitMs);
    c.onmessage = e => { if (e.data === 'here') done(true); };
    c.postMessage('anyone?');
  });
}
// true = this browser was closed since the sign-in: no tab mark here, no live tab id listed (frozen / discarded tabs stay listed), and no
// open tab answers the ping
async function _browserWasClosed() {
  if (!_sessionStorageOk() || _tabMarked()) return false;
  if (_otherLiveTabListed()) return false;
  return !(await _otherTabAlive());
}
function _idleExpired() {
  const last = Math.max(_lastActivity, _storedActivity());
  return last > 0 && Date.now() - last >= _INACTIVITY_MS;
}
async function _dropThisBrowsersSession() {
  try { localStorage.removeItem(_LIVE_TABS); } catch { /* storage blocked */ }
  try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* removed below */ }
  try { localStorage.removeItem(supabase.auth.storageKey); } catch { /* storage blocked */ }
  try { sessionStorage.clear(); } catch { /* nothing to clear */ }
}

// The sign-in page (login.js): an old session left in this browser by someone else is ended before anyone signs in. Not during the
// MFA code step (login.html?mfa=1 = this person's own half-finished sign-in).
export async function endStaleSession() {
  let session = null;
  try { ({ data: { session } } = await supabase.auth.getSession()); } catch { return; }
  if (!session) return;
  if (_idleExpired() || await _browserWasClosed()) await _dropThisBrowsersSession();
}

// 15-minute inactivity auto-logout (NDHM §2.1.4.7)
// §434 (owner, 5 Nov 2026): ONE idle time for all tabs of a browser, kept in localStorage. Activity in any tab counts for every tab, and because the time
// is stored, a computer that slept or a browser that was closed past the limit is signed out on its next page load.
const _ACTIVITY_KEY = 'ax_last_activity';
const _ACTIVITY_WRITE_MS = 5000;   // mouse moves are many: store at most this often
let _inactivityTimer = null;
let _lastActivity = 0;             // this tab's copy, in case the browser refuses localStorage
let _lastMouse = null;
let _idleWatching = false;
const _INACTIVITY_MS = 15 * 60 * 1000;
const _INACTIVITY_WARN_MS = 2 * 60 * 1000; // warn 2 min before the forced logout

// Session was silently dying mid-consultation with zero warning — a doctor mid-typing
// a long clinical note would lose it all with no chance to react. Surface a warning
// banner before the forced logout; any tracked activity (which already reaches this
// listener) dismisses it and pushes the deadline back out, same as before.
function _showInactivityWarning() {
  if (document.getElementById('ax-inactivity-warning')) return;
  const banner = document.createElement('div');
  banner.id = 'ax-inactivity-warning';
  banner.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:99999;background:#c0392b;color:#fff;padding:14px 20px;border-radius:8px;font:600 14px "DM Sans",sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:320px';
  banner.textContent = '⚠️ You will be logged out in 2 minutes due to inactivity. Move the mouse or press a key to stay logged in.';
  document.body.appendChild(banner);
}

function _hideInactivityWarning() {
  document.getElementById('ax-inactivity-warning')?.remove();
}

function _storedActivity() {
  try { return Number(localStorage.getItem(_ACTIVITY_KEY)) || 0; } catch { return 0; }
}

function _storeActivity(now) {
  _lastActivity = now;
  try { localStorage.setItem(_ACTIVITY_KEY, String(now)); } catch { /* this tab's copy still counts */ }
}

function _noteSignIn() { _storeActivity(Date.now()); }

// Runs at each deadline and whenever another tab reports activity: the stored time decides, so a tab asleep behind another never signs out a working user.
function _checkIdle() {
  clearTimeout(_inactivityTimer);
  // §250: a blocked tab must not sign the OTHER person out 15 minutes later
  if (isTabBlocked()) { _hideInactivityWarning(); return; }
  const idle = Date.now() - Math.max(_lastActivity, _storedActivity());
  if (idle >= _INACTIVITY_MS) { logout(); return; }
  const warnAt = _INACTIVITY_MS - _INACTIVITY_WARN_MS;
  if (idle >= warnAt) _showInactivityWarning(); else _hideInactivityWarning();
  _inactivityTimer = setTimeout(_checkIdle, (idle >= warnAt ? _INACTIVITY_MS : warnAt) - idle);
}

function _noteActivity(e) {
  if (isTabBlocked()) return;
  if (e.type === 'mousemove') {
    // Chrome sends a mousemove with the same position when the page changes under a still mouse (a live queue): that is not a person
    if (_lastMouse && _lastMouse.x === e.screenX && _lastMouse.y === e.screenY) return;
    _lastMouse = { x: e.screenX, y: e.screenY };
  }
  const now = Date.now();
  const warned = !!document.getElementById('ax-inactivity-warning');
  if (!warned && now - _lastActivity < _ACTIVITY_WRITE_MS) return;
  _storeActivity(now);
  if (warned) _checkIdle();
}

function _startInactivityWatch() {
  if (!_storedActivity()) _storeActivity(Date.now());   // the first page after this release, or storage cleared: start the time, do not sign out
  if (!_idleWatching) {
    _idleWatching = true;
    // capture: a scroll inside a panel does not reach document otherwise, and a page's own stopPropagation does not hide activity
    ['click', 'keydown', 'touchstart', 'mousemove', 'scroll'].forEach(ev =>
      document.addEventListener(ev, _noteActivity, { passive: true, capture: true })
    );
    window.addEventListener('storage', e => { if (e.key === _ACTIVITY_KEY) _checkIdle(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) _checkIdle(); });   // back from sleep
    window.addEventListener('focus', _checkIdle);
  }
  _checkIdle();
}

// ── §250: one sign-in per browser, one user per tab ──────────────────────────────
// Checks the browser's signed-in user against the user this tab was opened as.
// Run on every auth change (also fired for other tabs), on the cross-tab `storage`
// event and whenever the tab comes back to the front.
async function _checkTabUser() {
  const pinned = getTabUser();
  if (!pinned || isTabBlocked()) return;
  const { data: { session }, error } = await supabase.auth.getSession();
  // §433: a refresh that met a network error is no answer, the same rule as requireAuth(): keep the tab, the next check decides
  if (_noAnswer(error)) return;
  if (!session) blockTab('');
  else if (session.user.id !== pinned) blockTab(session.user.email || 'another account');
}

let _tabUserWatching = false;
function _watchTabUser() {
  if (_tabUserWatching) return;
  _tabUserWatching = true;
  onTabBlocked(() => {
    clearTimeout(_inactivityTimer);
    _hideInactivityWarning();
    try { supabase.removeAllChannels(); } catch { /* realtime may not be in use */ }
  });
  supabase.auth.onAuthStateChange(() => { setTimeout(_checkTabUser, 0); }); // never await inside the callback
  window.addEventListener('storage', e => {
    if (e.key === null || (e.key.startsWith('sb-') && e.key.endsWith('-auth-token'))) _checkTabUser();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) _checkTabUser(); });
  window.addEventListener('focus', _checkTabUser);
}

// §424 (owner, 5 Nov 2026): only a definite answer may send someone away. A refusal from the server is one (4xx: refresh token refused, no such
// row, not allowed); a network error, a server error or a timeout is NO answer: never sign the user out or redirect on it.
const _noAnswer = (error, status = error?.status) => !!error && !(status >= 400 && status < 500 && status !== 408 && status !== 429);
// Stop here with the page still hidden: authGate.js shows "taking longer than usual" + Retry / Go to sign-in 8 s after the files load. The promise never
// resolves, so the page's own code does not run. A page without the gate (or if its file failed) is shown rather than left blank.
function _waitForAnswer() {
  if (!window.axAuthGate) document.documentElement.style.visibility = '';
  return new Promise(() => {});
}

// §441 (reproduced, 378b): a 401 from the database means it refused this token, not that this person is signed out. A device clock behind the server's is enough: the browser
// keeps a token the server calls expired, and this used to sign the person out on every device. So a 401 asks the auth server, the one place that can say "signed out": a
// session it refuses to refresh is a definite answer; a new token gets one more try; anything else is no answer (_waitForAnswer), never a sign-out.
async function _readOwnProfile(read) {
  const first = await read();
  if (first.status !== 401) return first;
  const { error } = await supabase.auth.refreshSession();
  if (error) return _noAnswer(error) ? { noAnswer: true } : { signedOut: true };
  const second = await read();
  return second.status === 401 ? { noAnswer: true } : second;
}
function _goToSignIn() {
  sessionStorage.clear();
  window.location.replace('login.html');
  return new Promise(() => {});   // §424: as below
}

export async function requireAuth(allowedRoles = [], redirectTo = 'login.html', { monitoringSafe = false } = {}) {
  // Hide page content immediately — prevents cached page flashing after logout (WASA 5.7)
  document.documentElement.style.visibility = 'hidden';

  _frameGuard();
  _injectSecurityMeta();

  const currentPage = window.location.pathname.split('/').pop();
  if (PUBLIC_PAGES.includes(currentPage) || PUBLIC_PAGES.includes(currentPage + '.html')) {
    document.documentElement.style.visibility = '';
    return;
  }

  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (_noAnswer(sessionError)) return _waitForAnswer();   // e.g. an expired token whose refresh hit a network error: not known to be signed out

  if (!session) {
    sessionStorage.clear();
    window.location.replace(redirectTo);
    // §424: stop here. The promise never resolves, so the page's own code cannot run and overwrite this redirect (dept-admin and fee-admin
    // used to send a signed-out visitor on to the public home, finance / hr / mrd / quality / recruitment to admin.html).
    return new Promise(() => {});
  }

  // Session 386e (owner Q6): idle past the limit, or the browser was closed since the sign-in (a shared computer) -- signed out BEFORE
  // the page is shown. The idle case is the deliberate idle sign-out (logout(): as before); a closed browser removes only this browser's copy.
  if (_idleExpired()) { await logout(); return new Promise(() => {}); }
  if (await _browserWasClosed()) { await _dropThisBrowsersSession(); return _goToSignIn(); }

  // §250: this tab was opened as someone else, who has since been replaced in another tab --
  // never switch the page over to the new user silently: block, and stop the page's own code
  // (this promise never resolves, so nothing after `await requireAuth(...)` runs).
  const pinnedUser = getTabUser();
  if (pinnedUser && pinnedUser !== session.user.id) {
    blockTab(session.user.email || 'another account');
    return new Promise(() => {});
  }

  // Session 384 (§491, owner D4): an account with a verified MFA factor whose session is password-only (aal1) has NOT finished signing in
  // (e.g. a page address typed at the code screen). Back to the code step; the server refuses such a session too. Read from the session
  // itself (no network); an error that is no answer waits, as every other check here.
  const { data: aal, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (_noAnswer(aalError)) return _waitForAnswer();
  // 384 rehearsal R3 (10 Nov 2026): the stored session's list of factors can be stale -- after a backup code removed the authenticator
  // (mfa-backup-verify) or a Super Admin's MFA reset, the browser still lists it. Ask the server once (only in this half-signed-in case)
  // whether a verified authenticator really exists; none = the sign-in is complete (the server's _mfa_unmet() agrees). No answer = wait.
  let mfaStillOpen = !!(aal && aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2');
  if (mfaStillOpen) {
    const { data: liveFactors, error: lfError } = await supabase.auth.mfa.listFactors();
    if (_noAnswer(lfError)) return _waitForAnswer();
    mfaStillOpen = !!lfError || (liveFactors?.all || []).some(f => f.status === 'verified');
  }
  if (mfaStillOpen) {
    sessionStorage.clear();
    window.location.replace('login.html?mfa=1');
    return new Promise(() => {});   // §424: a redirecting exit never resolves
  }

  // Check if cached profile belongs to the current session user.
  // On shared computers, a different user's cached data must be evicted.
  const cachedRaw = sessionStorage.getItem(SESSION_KEYS.PROFILE);
  const cachedProfile = cachedRaw ? JSON.parse(cachedRaw) : null;
  const needsFetch = !cachedProfile || cachedProfile.id !== session.user.id;

  if (needsFetch) {
    sessionStorage.clear(); // evict any stale cross-user data
    const read = await _readOwnProfile(() => supabase
      .from('profiles')
      .select('*, tenants(*)')
      .eq('id', session.user.id)
      .single());
    if (read.noAnswer) return _waitForAnswer();
    if (read.signedOut) return _goToSignIn();
    const { data: profile, error: profileError, status: profileStatus } = read;
    if (_noAnswer(profileError, profileStatus)) return _waitForAnswer();

    if (!profile || profile.status !== 'active') {
      await supabase.auth.signOut({ scope: 'global' });
      window.location.replace('login.html');
      return new Promise(() => {});   // §424: as above
    }

    sessionStorage.setItem(SESSION_KEYS.PROFILE,   JSON.stringify(profile));
    sessionStorage.setItem(SESSION_KEYS.TENANT,    JSON.stringify(profile.tenants));
    sessionStorage.setItem(SESSION_KEYS.TENANT_ID, profile.tenant_id);
    sessionStorage.setItem(SESSION_KEYS.ROLE,      profile.role);
    sessionStorage.setItem(SESSION_KEYS.SECONDARY_ROLE, profile.secondary_role || '');
    sessionStorage.setItem(SESSION_KEYS.MONITORING_ACCESS, profile.has_monitoring_access ? '1' : '');
  } else {
    // Session 204 — real, currently-live gap found this session: the cached profile
    // (role/tenant/etc.) only refreshing on a fresh login is an accepted, lower-
    // urgency characteristic elsewhere in this codebase, but whether this account is
    // still ALLOWED to be here at all was never re-verified once a cache existed —
    // an admin blocking/deactivating someone already logged in had zero effect until
    // that session naturally ended (tab close / cache clear), since this entire block
    // was skipped whenever cachedProfile was already present. One lightweight
    // status-only query per page load closes that, without touching the existing
    // once-per-login caching behaviour for everything else.
    const read = await _readOwnProfile(() => supabase
      .from('profiles')
      .select('status')
      .eq('id', session.user.id)
      .single());
    if (read.noAnswer) return _waitForAnswer();
    if (read.signedOut) return _goToSignIn();
    const { data: statusRow, error: statusError, status: statusStatus } = read;
    if (_noAnswer(statusError, statusStatus)) return _waitForAnswer();

    if (!statusRow || statusRow.status !== 'active') {
      sessionStorage.clear();
      await supabase.auth.signOut({ scope: 'global' });
      window.location.replace('login.html');
      return new Promise(() => {});   // §424: as above
    }
  }

  // Session 331: modules come from the server on EVERY protected page load, in every tab -- this block
  // used to skip them when it re-fetched the profile, and hasModule() then treated every module as on.
  await _loadModules();

  // Session 354b: e.g. the yoga instructor opening therapist.html directly -> yoga.html.
  // The promise never resolves, so the page's own code (its data loads) never runs meanwhile.
  if (isPageDeniedForDesignation(getCurrentProfile(), currentPage)) {
    document.documentElement.style.visibility = '';
    window.location.replace(getHomePage(getCurrentProfile()));
    return new Promise(() => {});
  }

  // §432, §435: this replaces the page before it shows, so the doctor sees no frame of it
  if ((currentPage === 'reception.html' && isReceptionClosedForDoctor(getCurrentProfile(), getCurrentTenant()))
      || isPageClosedForDoctor(getCurrentProfile(), getCurrentTenant(), currentPage)) {
    window.location.replace(getHomePage(getCurrentProfile()));
    return new Promise(() => {});
  }

  if (allowedRoles.length > 0) {
    const role = getCurrentRole();
    const secondaryRole = getCurrentSecondaryRole();
    // super_admin can access any protected page. A secondary_role (e.g. a
    // doctor also holding dept_admin for Deputy MS / HOD-type positions) grants
    // the SAME access as if it were the primary role, on top of -- never
    // instead of -- whatever the primary role already allows. monitoringSafe
    // is narrower still: it's set only on pages independently verified to
    // contain zero mutating actions (or whose one write is already RLS-gated
    // to a different role), so a monitoring-access grant can never reach a
    // page that lets it actually change anything (Session 119).
    const hasAccess = role === ROLES.SUPER_ADMIN
      || allowedRoles.includes(role)
      || (secondaryRole && allowedRoles.includes(secondaryRole))
      || (monitoringSafe && getCurrentHasMonitoringAccess());
    if (!hasAccess) {
      // 399d-P (T56): a role whose home IS this page (student / public used to land on admin.html, which refuses them) would reload it
      // for ever -- go to Account settings instead (open to every signed-in role)
      const home = getHomePage(getCurrentProfile());
      window.location.replace(home === currentPage ? 'account-settings.html' : home);
      // 399d-P (T47, §424): never resolve -- the page's own code (data reads, silent migrations) must not run for a refused account
      return new Promise(() => {});
    }
  }

  // MFA enforcement (CERT-In §4.1) for privileged/sensitive roles — checked live
  // against Supabase every load (never cached in sessionStorage, unlike the
  // profile above): a stale cache could either falsely lock someone out right
  // after they enroll, or worse, leave a real gap open after an admin reset.
  // Only queried for the mandatory-role population to avoid the extra Auth-API
  // round trip for every other role's page loads.
  // A secondary_role grant (e.g. Medical Superintendent given dept_admin's
  // HR/Approvals access) extends page access the same as the primary role
  // (see hasAccess above) -- MFA enforcement must extend the same way, or
  // someone with real admin-equivalent access never gets forced to enroll.
  const mfaCheckSecondaryRole = getCurrentSecondaryRole();
  const mfaMandatory = MFA_MANDATORY_ROLES.includes(getCurrentRole())
    || (mfaCheckSecondaryRole && MFA_MANDATORY_ROLES.includes(mfaCheckSecondaryRole));
  if (mfaMandatory && currentPage !== 'account-settings.html') {
    const { data: factors, error: factorsError } = await supabase.auth.mfa.listFactors();
    if (_noAnswer(factorsError)) return _waitForAnswer();
    const hasVerifiedFactor = factors?.totp?.some(f => f.status === 'verified');
    if (!hasVerifiedFactor) {
      window.location.replace('account-settings.html?mfa_required=1');
      return;
    }
  }

  setTabUser(session.user.id); // §250: remember who this tab was opened as
  _markTab();                  // Session 386e (owner Q6): a live tab of this browser
  _watchTabUser();
  document.documentElement.style.visibility = ''; // show page — auth confirmed
  _startInactivityWatch(); // auto-logout after 15 min inactivity (warning at 13)
}


// ═══════════════════════════════════════════════════════════
// 8. ROLE HELPERS
// ═══════════════════════════════════════════════════════════

export function hasRole(...roles)    { return roles.includes(getCurrentRole()); }
export function isSuperAdmin()      { return hasRole(ROLES.SUPER_ADMIN); }
export function isDeptAdmin()       { return hasRole(ROLES.DEPT_ADMIN); }
export function isDoctor()          { return hasRole(ROLES.DOCTOR); }
export function isReceptionist()    { return hasRole(ROLES.RECEPTIONIST); }
export function isPharmacist()      { return hasRole(ROLES.PHARMACIST); }
export function isNurse()           { return hasRole(ROLES.NURSE); }
export function isLabTech()         { return hasRole(ROLES.LAB_TECH); }
export function isAccountant()      { return hasRole(ROLES.ACCOUNTANT); }
export function isAdmin()           { return hasRole(ROLES.SUPER_ADMIN, ROLES.DEPT_ADMIN); }