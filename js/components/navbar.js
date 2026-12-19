// js/components/navbar.js
// White-label grouped-dropdown navbar — runs on every protected page.

import { getCurrentProfile, getCurrentTenant, getCurrentRole, getCurrentSecondaryRole, getCurrentHasMonitoringAccess, logout, hasModule, isPageDeniedForDesignation, isPageClosedForDoctor, isReceptionClosedForDoctor, getHomePage } from '../core/auth.js';
import { logoutChecked } from './shiftLogout.js';
import { DESIG_MAP, ROLE_DUTY_FALLBACK } from '../config/designations.js';
import '../utils/versionCheck.js';   // Session 357c (TODO §108 (c)): "AyurXpert has been updated — Reload" on every app page
import { escapeHtml, safeHttpUrl } from '../utils/validators.js';
import { isRuleDHod } from '../utils/hodAccess.js';   // Session 350 (TODO §231): "My Department" = rule D
import { tenantTypeLabel } from '../utils/tenantTypeLabel.js';   // TODO §140: shared with admin.js
import { roleLabel } from '../config/roleLabels.js';   // 386b-2b (F9)
import { renderD3Menu, d3MenuToggle, setD3MenuContext, readD3MainCopy, setD3PageTitle } from './d3Menu.js';
import { initSearchClear } from './searchClear.js';   // A2d 408 (§855): the one × in every search box
import { mountD3MainMenu } from './d3MainMenu.js';   // owner OD17: the two-level menu   // D3 Tier B (OD12): the light pages' dark menu
// d3Menu.js names two click actions. Every page that uses this navbar therefore defines them (385b: a used name must be defined): the
// narrow-screen "☰ Menu" toggle, and d3Go -- a menu item WITHOUT a link. A D3 page's own d3Go (set later, by the page) replaces this one;
// on a light page every item is a link, so this default is never reached (it does nothing on purpose).
if (typeof window.d3MenuToggle !== 'function') window.d3MenuToggle = d3MenuToggle;
if (typeof window.d3Go !== 'function') window.d3Go = function () {};

export function initNavbar() {
  const profile = getCurrentProfile();
  const tenant  = getCurrentTenant();
  const role    = getCurrentRole();
  const secondaryRole = getCurrentSecondaryRole();
  const hasMonitoringAccess = getCurrentHasMonitoringAccess();
  const isDeptScoped = isRuleDHod(profile);   // Session 350 (TODO §231): was any department scope -- now rule D, as the server
  const designation = profile?.designation || null;
  if (!profile || !tenant) return;
  _injectStyles();
  try { initSearchClear(); } catch (e) { console.warn('[navbar] search clear:', e); }   // A2d 408 (§855): never blocks the page
  // D3 (spec §1.1 / §1.3): a page with <body class="d3"> gets the D3 header (css/d3.css) and NO white admin rail -- its own dark
  // left menu (js/components/d3Menu.js) replaces it. Every other page: unchanged.
  if (document.body.classList.contains('d3')) _injectD3Header(profile, tenant, role, secondaryRole, hasMonitoringAccess, isDeptScoped, designation);
  else _injectNavbar(profile, tenant, role, secondaryRole, hasMonitoringAccess, isDeptScoped, designation);
  _injectWatermark();
  _injectPopup();
  _injectDutiesModal(profile, role, designation);
  _mountBell(profile);
}

// Session 386b-2b (§554): the 🔔 alert list on every signed-in page with this navbar, for every role (the server shows each person only
// their OWN alerts -- doctor_alerts policies). Loaded on its own (a failure never blocks the page); skipped where the page has its own bell
// (doctor.html #btn-alerts); mountAlertBell itself refuses a second bell. One place for it (admin.js / reception.js no longer mount it).
function _mountBell(profile) {
  if (!profile?.id || document.getElementById('btn-alerts')) return;
  Promise.all([import('./alertBell.js'), import('../core/db/supabaseClient.js')])
    .then(([bell, db]) => { if (!document.getElementById('btn-alerts')) bell.mountAlertBell({ supabase: db.supabase, userId: profile.id }); })
    .catch(() => {});
}

// ── Type sets ────────────────────────────────────────────────────────────────
const HOSP  = ['hospital','teaching_hospital','college'];
const NCISM = ['teaching_hospital','college'];
const PK    = ['pk_center','hospital','teaching_hospital','college'];

// ── Group + item definitions ─────────────────────────────────────────────────
// types: null = all org types | array = restricted types
// A group is hidden if all its items are filtered out.
function _buildGroups(role, type, secondaryRole, hasMonitoringAccess, isDeptScoped, designation) {
  const ALL_ROLES = ['super_admin','dept_admin','doctor','receptionist','pharmacist','nurse','lab_tech','accountant','therapist'];
  const ADMIN_ROLES = ['super_admin','dept_admin'];
  const CLINICAL    = ['super_admin','dept_admin','doctor','nurse'];
  const RX_ROLES    = ['super_admin','dept_admin','pharmacist'];
  const FRONT_DESK  = ['super_admin','dept_admin','receptionist','nurse'];

  const raw = [
    {
      label: 'OPD', icon: '🩺',
      items: [
        // 378b: + doctor at a clinic, PK centre or dispensary, who works the front desk there (deskClosed = the same rule as reception.html, isReceptionClosedForDoctor)
        { href:'reception.html',     label:'Reception',     roles:FRONT_DESK.concat(['doctor']), types:null, module:'opd', deskClosed:true },
        // Session 363 (owner B3): the cashier collects lab bills on reception.html (Lab Bills only -- reception.js _labBillsOnly)
        // Session 392 T1b F24 (owner, 29 Nov 2026): ... and settles OPD treatment courses there (🩹 Procedures) -- named for both, shown
        // whatever the lab module says (the 🩹 Procedures tab is not a lab item)
        { href:'reception.html',     label:'Lab & Procedure Bills', roles:['cashier'],           types:null                      },
        // Session 205 real bug fix, live-confirmed on SDM: CLINICAL includes 'nurse', but
        // doctor.js's own requireAuth() only ever allowed
        // ['doctor','trainee_doctor','super_admin','dept_admin'] -- a nurse clicking this got
        // silently bounced back to nursing.html. doctor.html is a 9-tab clinical consultation
        // workspace (Rx/NAMASTE coding/lab+imaging orders/MHA flags) with no identified nurse
        // use case -- nurses already have their own nursing.html for bedside charting.
        // Narrowed to match the destination exactly -- also fixes the opposite gap this
        // surfaced: CLINICAL never included 'trainee_doctor' at all, so a PG Scholar/Intern
        // (allowed on the destination) had no discoverable nav link to it either.
        { href:'doctor.html',        label:'Doctor Queue',  roles:ADMIN_ROLES.concat(['doctor','trainee_doctor']),types:null, module:'opd' },
        { href:'dept-admin.html',    label:'My Department', roles:[],                            types:null, module:'opd', deptScoped:true },
        // G4 (owner 2 Nov 2026): an intern (role trainee_doctor or doctor, designation intern) screens when on the duty list -- the link by
        // designation, so a PG scholar (also trainee_doctor) does not get it; screening.js's own requireAuth already lets trainee_doctor in
        { href:'screening.html',     label:'Screening OPD', roles:CLINICAL,                      types:HOSP, module:'opd', designations:['intern'] },
        { href:'opd-admin.html',     label:'OPD Setup',     roles:ADMIN_ROLES,                   types:null, module:'opd'        },
        { href:'dept-hub.html',      label:'Departments',   roles:CLINICAL.concat(ADMIN_ROLES),  types:HOSP, module:'opd'        },
        { href:'dept-procedures.html', label:'Dept. Procedures', roles:CLINICAL.concat(['therapist']), types:HOSP, module:'opd' },   // Session 391 T1a-2 (owner, 24 Nov 2026): also under OPD (Shalakya / Prasuti OPD sittings); kept under IPD too
        // Session 205 (cont.) -- this is a PG/faculty academic register (NCISM Sec.18k/21l), not
        // a clinical duty: nurse had full write access via CLINICAL (log Bedside Clinics under her
        // own name as "faculty", enter PG faculty ratings) with zero real function there. Dr.
        // Venkatesh confirmed: drop nurse entirely, doctor/admin only.
        { href:'teaching-opd.html',  label:'Teaching OPD',  roles:ADMIN_ROLES.concat(['doctor']),types:NCISM,module:'ncism'      },
        // Session 205 real bug fix, live-confirmed on SDM: this granted 'nurse' (via CLINICAL)
        // a visible nav link, but tele-schedule.js's own requireAuth() only ever allowed
        // ['doctor','super_admin','dept_admin'] -- a nurse clicking it got silently bounced
        // straight back to nursing.html (her ROLE_HOME), no message, no explanation. Narrowed
        // to match the destination's real gate exactly.
        // Session 386e (owner Q7, 18 Nov 2026): teleconsultation is a platform switch, OFF for the pilot -- no menu link. Put this line back
        // when the platform admin switches it on:
        // { href:'tele-schedule.html', label:'Tele Schedule', roles:ADMIN_ROLES.concat(['doctor']),types:null, module:'teleconsult'},
        { href:'prophylaxis.html',   label:'Prophylaxis',  roles:CLINICAL.concat(ADMIN_ROLES),  types:null, module:'opd'        },
      ]
    },
    {
      label: 'IPD', icon: '🏥',
      items: [
        // Session 315 -- cashier/accountant/finance_manager already have full page access
        // (ipd.html's own requireAuth() has allowed them since Session 302 -- Generate Bill /
        // the 💳 Account drawer are exactly for them) but had no way to actually FIND the page:
        // this nav link never granted them, and finance.html's Outstanding tab only links in
        // AFTER a bill exists ("Open in IPD →"), leaving no discoverable path for a mid-stay
        // deposit on a not-yet-billed admission. Matches ipd.html's requireAuth list exactly
        // (also trainee_doctor, added Session 314 for its own clinical reasons -- unrelated to
        // this finance gap, listed here since CLINICAL doesn't cover it either).
        // Session 317 -- mrd_staff added, matching ipd.js's own requireAuth() (they can now
        // use the new "Awaiting Billing/Release" filter directly on this page).
        { href:'ipd.html',           label:'Admissions',      roles:CLINICAL.concat(['receptionist','trainee_doctor','cashier','accountant','finance_manager','mrd_staff']),        types:HOSP, module:'ipd'        },
        // Session 205 (cont.) real bug found continuing the IPD-group review: 'therapist' was
        // granted here but nursing.js's requireAuth() never allowed it (['nurse','nurse_manager',
        // 'super_admin','dept_admin','doctor'] -- no therapist-specific code anywhere in the
        // file either) -- a therapist clicking this got silently bounced. Dropped. Also added
        // 'nurse_manager' -- CLAUDE.md's own documented design ("Also allowed into roster.html
        // and nursing.html") already grants it on the destination; nav just never caught up.
        { href:'nursing.html',       label:'Nursing',         roles:CLINICAL.concat(['nurse_manager']),       types:HOSP, module:'nursing'    },
        { href:'icu-flowsheet.html', label:'ICU Flowsheet',   roles:CLINICAL.concat(['nurse']),               types:HOSP, module:'ipd'        },
        // Session 406 (§269, owner 17 Dec 2026 Q6): the blood bank is a platform switch, OFF until the cross-match safety build -- no menu link.
        // Put this line back in the build that switches it on:
        // { href:'blood-bank.html',    label:'Blood Bank',      roles:CLINICAL.concat(['nurse','lab_tech']),    types:HOSP, module:'ipd'        },
        { href:'bed-admin.html',     label:'Bed Setup',       roles:ADMIN_ROLES,                             types:HOSP, module:'ipd'        },
        { href:'major-ot.html',      label:'Major OT',        roles:CLINICAL.concat(ADMIN_ROLES),            types:HOSP, module:'ipd'        },
        { href:'minor-ot.html',      label:'Minor OT',        roles:CLINICAL.concat(ADMIN_ROLES),            types:HOSP, module:'ipd'        },
        { href:'ksharasutra.html',   label:'Kshara Sutra',    roles:CLINICAL.concat(ADMIN_ROLES),            types:HOSP, module:'ipd'        },
        { href:'dept-procedures.html', label:'Dept. Procedures', roles:CLINICAL.concat(['therapist']),        types:HOSP, module:'ipd'        },   // Session 391 T1a-2: Shalakya + Prasuti records
        { href:'anc.html',           label:'ANC Register',    roles:CLINICAL,                                types:HOSP, module:'ipd'        },   // Session 371B (Q8): not in the receptionist's menu (server access unchanged)
        { href:'kriyakalpa.html',    label:'Kriya Kalpa',     roles:CLINICAL.concat(['therapist']),          types:HOSP, module:'ipd'        },
        { href:'physiotherapy.html', label:'Physiotherapy',   roles:CLINICAL.concat(['therapist']),          types:HOSP, module:'ipd'        },   // 386b-2b M2b (F18): was in no menu
        { href:'therapist.html',     label:'Therapy Sessions',roles:CLINICAL.concat(['therapist']),          types:PK,   module:'panchakarma'},
        // Session 205 (cont.): palha-diet.js's requireAuth() already allows 'receptionist' and
        // 'diet_staff' (diet_staff's own ROLE_HOME is this page) -- confirmed not accidental,
        // dept-hub.js's own module entry for this page (copied verbatim from requireAuth() in
        // Session 205 part 6) already grants both. Nav item never caught up.
        { href:'palha-diet.html',    label:'Palha Diet',      roles:CLINICAL.concat(['diet_staff']),types:PK,   module:'panchakarma'},   // Session 371B (Q8): not in the receptionist's menu (server access unchanged)
        // Session 205 real bug fix, live-confirmed on SDM: CLINICAL includes 'nurse', but
        // yoga.js's own requireAuth() only ever allowed
        // ['super_admin','dept_admin','therapist','doctor','receptionist'] -- nurse was never
        // one of them, so a nurse clicking this got silently bounced back to nursing.html.
        // Narrowed to doctor+therapist (matching the destination minus receptionist at the time).
        // Session 205 (cont.): the deferred receptionist gap above is now closed too -- same
        // corroboration as palha-diet.html just above (dept-hub.js's own copy already grants it).
        { href:'yoga.html',          label:'Yoga Sessions',   roles:ADMIN_ROLES.concat(['doctor','therapist']),types:HOSP, module:'panchakarma'},   // Session 371B (Q8): not in the receptionist's menu (server access unchanged)
        // Session 167: roster.js's own requireAuth() already grants plain `nurse` read-only
        // access (Session 137), but this nav item stayed admin-only -- confirmed live by Dr.
        // Venkatesh that a real nurse login had no discoverable way to reach a page she was
        // already authorized to view (no link here, none on nursing.html either). Widened to
        // match the access that already existed, not a new grant -- same pattern every other
        // item in this group already uses (nursing.html/icu-flowsheet.html/blood-bank.html
        // just above all already include 'nurse').
        // Session 205 (cont.): same mirror-image gap as nursing.html above -- roster.js's
        // requireAuth() already allows 'nurse_manager' (Session 137), nav item never caught up.
        // Session 362 (TODO §312): office_staff views the roster (roster.js requireAuth; view only)
        { href:'roster.html',        label:'Duty Roster',     roles:ADMIN_ROLES.concat(['nurse','nurse_manager','office_staff']),types:HOSP, module:'hr' },
        { href:'facility-ops.html',  label:'Facility Ops',    roles:ADMIN_ROLES.concat(['nurse']), types:HOSP, module:'hr'    },   // Session 371B (Q8): not in the receptionist's menu (server access unchanged)
        { href:'emergency.html',     label:'Emergency OPD',   roles:CLINICAL.concat(['receptionist']),       types:HOSP, module:'emergency'  },
        // Session 205 (cont.): labour-room.js's requireAuth() already allows 'receptionist'
        // (dept-hub.js's own module entry, copied verbatim from requireAuth() in Session 205
        // part 6, already grants it too) -- nav item never caught up.
        { href:'labour-room.html',   label:'Labour Room',     roles:CLINICAL,                               types:HOSP, module:'ipd'        },   // Session 371B (Q8): not in the receptionist's menu (server access unchanged)
        // Session 205 (cont.): same gap -- anushastra.js's requireAuth() already allows
        // 'therapist' and 'receptionist' (dept-hub.js's copy confirms both), nav never caught up.
        { href:'anushastra.html',    label:'Anushastra Karma',roles:CLINICAL,                               types:HOSP, module:'ipd'        },   // Session 371B (Q8): not in the receptionist's menu (server access unchanged); Session 399a: no therapist (owner, 4 Dec 2026)
      ]
    },
    {
      label: 'Dispensary', icon: '💊',
      items: [
        // Session 341: + cashier -- counter (walk-in) sales only; dispensaryPOS.js's requireAuth() allows it too
        { href:'dispensaryPOS.html',  label:'Dispensary POS',  roles:RX_ROLES.concat(['cashier']),      types:null, module:'pharmacy'},
        // Session 365a: the pharmacy dashboard -- = pharmacy-dashboard.js requireAuth (the MS, as dept_admin, views only)
        { href:'pharmacy-dashboard.html', label:'Pharmacy Dashboard', roles:RX_ROLES.concat(['accountant','finance_manager']), types:null, module:'pharmacy'},
        { href:'inventory.html',      label:'Inventory',       roles:RX_ROLES.concat(['accountant','finance_manager']),   types:null, module:'pharmacy'},   // 386c (owner 4a): accountant / finance manager view + Change MRP
        { href:'aushadha-nirman.html',label:'Aushadha Nirman', roles:RX_ROLES.concat(ADMIN_ROLES),      types:null, module:'pharmacy'},
        // Session 305: accountant / pharmacist links removed -- those pages' requireAuth()
        // bounced them straight back (purchase*: pharmacist+admins; formulary: admins only).
        // Session 365: + accountant / finance_manager -- the GRN list (view; the finance manager cancels); recording stays the pharmacy team's
        { href:'purchase.html',       label:'Purchase / GRN',  roles:RX_ROLES.concat(['accountant','finance_manager']), types:null, module:'pharmacy'},
        { href:'purchase-order.html', label:'Purchase Orders', roles:RX_ROLES,                          types:null, module:'pharmacy'},
        { href:'formulary-admin.html',label:'Formulary',       roles:ADMIN_ROLES,                       types:HOSP, module:'pharmacy'},
        { href:'dpc.html',            label:'Procurement Cmte',roles:ADMIN_ROLES.concat(['accountant']),types:HOSP, module:'pharmacy'},
        { href:'disposal-register.html',label:'Disposal Register',roles:RX_ROLES.concat(ADMIN_ROLES),  types:null, module:'pharmacy'},
        { href:'suppliers.html',      label:'Supplier Register',roles:RX_ROLES.concat(['accountant','finance_manager']), types:null, module:'pharmacy'},
      ]
    },
    {
      label: 'Admin', icon: '⚙',
      items: [
        // Session 205 real bug fix, live-confirmed on SDM: ALL_ROLES showed this to every role
        // (doctor/receptionist/pharmacist/nurse/lab_tech/accountant/therapist included), but
        // admin.js's own requireAuth() only ever allowed ['super_admin','dept_admin'] -- every
        // other role clicking it got silently bounced straight back to their own ROLE_HOME, no
        // message, no explanation. Narrowed to ADMIN_ROLES to match the destination exactly.
        { href:'admin.html',             label:'Dashboard',        roles:ADMIN_ROLES,                                          types:null  },
        { href:'office.html',            label:'Office',           roles:['office_staff'],                                     types:null  },   // Session 362
        // Session 386c (owner 12 Nov 2026, option A): the GENERAL store keeper -- the general store is not in AyurXpert yet; no pharmacy page
        { href:'office.html',            label:'General Store',    roles:['store_keeper'],                                     types:null  },
        { href:'finance.html',           label:'Finance',          roles:['super_admin','dept_admin','accountant','cashier','finance_manager','receptionist'], types:null, module:'finance'  },
        { href:'insurance-claims.html',  label:'Insurance Claims', roles:['super_admin','dept_admin','accountant','finance_manager'], types:null, module:'finance'  },   // 386b-2b (G11): the page allows the finance manager
        { href:'hr.html',                label:'HR',               roles:['super_admin','dept_admin'],                         types:null, module:'hr'       },
        { href:'recruitment.html',       label:'Recruitment',      roles:['super_admin','dept_admin'],                         types:null, module:'hr'       },
        // Session 128 -- Deputy MS's role is plain 'doctor' (same as every other
        // doctor), so a roles:[] check can't single them out; designations:[...]
        // mirrors the existing deptScoped/monitoringSafe pattern for gating on
        // something other than role.
        { href:'intern-roster.html',     label:'Intern Roster',    roles:[],                                                   types:NCISM, module:'hr', designations:['deputy_medical_superintendent'] },
        { href:'mrd.html',               label:'Medical Records',  roles:['super_admin','dept_admin'],                         types:null, module:'mrd'      },
        { href:'opd-register.html',      label:'OPD Register',     roles:['super_admin','dept_admin','doctor','receptionist'],    types:null, module:'opd'      },
        { href:'ipd-register.html',      label:'IPD Register',     roles:['super_admin','dept_admin','doctor','nurse'],            types:HOSP, module:'ipd'      },
        { href:'reports.html',           label:'Reports',          roles:['super_admin','dept_admin','accountant','finance_manager','lab_tech'],  types:null, module:'finance', monitoringSafe:true },   // 386b-2b (G11)
        { href:'fee-admin.html',         label:'Fee Management',   roles:['super_admin','dept_admin','accountant','finance_manager'], types:null, module:'finance'  },   // 386b-2b (F8): + the finance manager (the page allows her)
        { href:'lab.html',               label:'Clinical Lab',     roles:['super_admin','dept_admin','lab_tech','doctor','nurse'], types:null, module:'lab' },   // 371B (Q8): reception collects in Lab Bills
        { href:'lab-nabl.html',          label:'NABL Quality',     roles:['super_admin','dept_admin','lab_tech','doctor'],       types:null, module:'lab'      },
        { href:'ncism-compliance.html',  label:'NCISM Compliance', roles:ADMIN_ROLES,                                          types:NCISM,module:'ncism', monitoringSafe:true },
        { href:'quality.html',           label:'Quality',          roles:ADMIN_ROLES,                                          types:null, module:'quality'  },
        { href:'pharmacovigilance.html', label:'Pharmacovigilance',roles:ADMIN_ROLES,                                          types:NCISM,module:'quality'  },
        { href:'iqac.html',              label:'IQAC',             roles:ADMIN_ROLES,                                          types:NCISM,module:'quality', designations:['iqac_coordinator','deputy_medical_superintendent'] },
        { href:'bmw.html',               label:'BMW Waste',        roles:ADMIN_ROLES.concat(['nurse']),                        types:HOSP, module:'quality'  },
        { href:'sterilisation.html',     label:'CSSD / Steril.',   roles:ADMIN_ROLES.concat(['nurse']),                        types:HOSP, module:'quality'  },
        { href:'sop-library.html',       label:'SOP Library',      roles:ADMIN_ROLES,                                          types:null, module:'quality'  },
        // Session 249 -- pk_incharge/medical_director/principal/medical_superintendent are
        // designations, not roles (same class of gating gap as intern-roster.html above),
        // so this needs both a roles check (super_admin/dept_admin, who can always author or
        // finalize any department's document per _sop_doc_author_ok()/_sop_doc_finalize_ok())
        // and a designations check (the department-specific authors and the tenant-wide
        // finalizers) -- navbar.js ORs the two, so either one alone is enough to see the link.
        { href:'sop-documents.html',     label:'SOP Documents',    roles:['super_admin','dept_admin'],                         types:null, module:'quality', designations:['pk_incharge','medical_director','principal','medical_superintendent'] },
        // Session 292 -- tenant-scoped Custom PK Protocols, same designations-gating class
        // as sop-documents.html above (PK In-charge/MD/Principal/MS all author, per Dr.
        // Venkatesh's explicit design call), plus deputy_medical_superintendent since this
        // feature deliberately lets Deputy MS author too, unlike sop-documents.html.
        { href:'pk-protocol-admin.html', label:'Custom PK Protocols', roles:['super_admin','dept_admin'],                       types:null, module:'quality', designations:['pk_incharge','medical_director','principal','medical_superintendent','deputy_medical_superintendent'] },
        { href:'hai-surveillance.html',  label:'HAI Surveillance', roles:ADMIN_ROLES.concat(['nurse','doctor']),                types:HOSP, module:'quality'  },
        { href:'fms.html',               label:'Facility Mgmt',        roles:ADMIN_ROLES,                   types:null, module:'quality'  },
        { href:'nabh-self-assessment.html',label:'NABH Self-Assessment',roles:ADMIN_ROLES,                 types:null, module:'quality'  },
        { href:'subscription.html',      label:'Subscriptions',        roles:ADMIN_ROLES,                 types:null, platformOnly:true },
      ]
    },
  ];

  const isPlatformAdmin = getCurrentProfile()?.is_platform_admin || false;

  // Filter items by role + type + platformOnly + module flag
  return raw.map(g => ({
    ...g,
    items: g.items.filter(item =>
      (item.roles.includes(role) || (secondaryRole && item.roles.includes(secondaryRole)) || (item.monitoringSafe && hasMonitoringAccess) || (item.deptScoped && isDeptScoped) || (item.designations && designation && item.designations.includes(designation))) &&
      (item.types === null || item.types.includes(type)) &&
      (!item.platformOnly || isPlatformAdmin) &&
      (!item.module || hasModule(item.module)) &&
      !isPageDeniedForDesignation(getCurrentProfile(), item.href) &&   // Session 354b: e.g. no Therapy Sessions for the yoga instructor
      !(item.deskClosed && isReceptionClosedForDoctor(getCurrentProfile(), getCurrentTenant())) &&   // §432
      !isPageClosedForDoctor(getCurrentProfile(), getCurrentTenant(), item.href)   // §435
    // §253: the yoga instructor works on Yoga Sessions -- list it first in its group
    ).sort((a, b) => designation === 'yoga_instructor' ? (b.href === 'yoga.html') - (a.href === 'yoga.html') : 0)
  })).filter(g => g.items.length > 0);
}

// ── Inject navbar ─────────────────────────────────────────────────────────────
function _injectNavbar(profile, tenant, role, secondaryRole, hasMonitoringAccess, isDeptScoped, designation) {
  const groups      = _buildGroups(role, tenant.type, secondaryRole, hasMonitoringAccess, isDeptScoped, designation);
  const currentPage = window.location.pathname.split('/').pop() || 'admin.html';
  // Session 167: user-manual.html's role-scoped landing needs the role passed explicitly --
  // its Help links open in a new tab via rel="noopener", which per the HTML spec puts the new
  // tab in a fresh browsing-context group with its OWN sessionStorage (does not inherit the
  // opener's), so a sessionStorage read on the destination page can't reliably detect who's
  // logged in. navbar.js already has `role` in scope here, so it's the one place that CAN pass
  // it reliably.
  const manualUrl = role ? `user-manual.html?role=${encodeURIComponent(role)}` : 'user-manual.html';
  // Session 329: Shift Close & Cash Handover -- for every role that can take or receive counter cash (the page re-checks)
  const _SHIFT_ROLES = ['receptionist', 'nurse', 'cashier', 'accountant', 'finance_manager', 'dept_admin', 'super_admin', 'lab_tech', 'pharmacist'];
  const shiftOk = _SHIFT_ROLES.includes(role) || _SHIFT_ROLES.includes(secondaryRole);
  // Session 377a: the Reference shelf -- the server shows it only to teaching organisations, and not to office-only staff
  // Session 386c: not to store-keeper-only staff either (the same server default deny)
  const _dd = r => r === 'office_staff' || r === 'store_keeper';   // the server's default-deny account (_office_staff_only)
  const refShelfOk = NCISM.includes(tenant.type) && !(_dd(role) && (!secondaryRole || _dd(secondaryRole)));

  // A2d 408 (§874): the organisation's name and logo link are escaped / checked (shown on every page, to every user)
  const logoSrc = safeHttpUrl(tenant.logo_url);
  const logoHTML = logoSrc
    ? `<img src="${escapeHtml(logoSrc)}" alt="${escapeHtml(tenant.name)}" class="ax-logo"/>`
    : `<div class="ax-logo-fallback">${escapeHtml(tenant.name.charAt(0).toUpperCase())}</div>`;

  // Desktop dropdown groups
  const groupsHTML = groups.map(g => {
    const hasActive = g.items.some(i => i.href === currentPage);
    const itemsHTML = g.items.map(i =>
      `<a href="${i.href}" class="ax-dd-item${i.href === currentPage ? ' active' : ''}">
        <span class="ax-dd-item-label">${i.label}</span>
      </a>`
    ).join('');
    return `<div class="ax-group${hasActive ? ' has-active' : ''}">
      <button type="button" class="ax-group-btn" aria-haspopup="true" aria-expanded="false">${g.icon} ${g.label} <span class="ax-caret">▾</span></button>
      <div class="ax-dropdown">${itemsHTML}</div>
    </div>`;
  }).join('');

  // "Help" group — same 3 items for every role, every page (Session 131):
  // My Duties & Responsibilities (per-designation text), Copy Organisation
  // Code, User Guide. Mirrors admin.html's sidebar-footer pattern (which only
  // super_admin/dept_admin ever saw) but via the shared navbar so it reaches
  // every staff role uniformly, without touching ~30 individual page files.
  const helpGroupHTML = `<div class="ax-group">
    <button type="button" class="ax-group-btn" aria-haspopup="true" aria-expanded="false">🧾 Help <span class="ax-caret">▾</span></button>
    <div class="ax-dropdown">
      <button type="button" class="ax-dd-item" id="ax-dd-duties">📌 My Duties &amp; Responsibilities</button>
      ${shiftOk ? '<a class="ax-dd-item" href="shift-close.html">🤝 Shift Close &amp; Handover</a>' : ''}
      <button type="button" class="ax-dd-item" id="ax-dd-copycode">📋 Copy Organisation Code</button>
      <a class="ax-dd-item" href="${manualUrl}" target="_blank" rel="noopener">📖 User Guide</a>
      ${refShelfOk ? '<a class="ax-dd-item" href="reference-documents.html">📚 Reference Documents</a>' : ''}
    </div>
  </div>`;

  // Mobile flat list (all items)
  const mobileHTML = groups.map(g =>
    `<div class="ax-mob-group">
      <div class="ax-mob-group-label">${g.icon} ${g.label}</div>
      ${g.items.map(i => `<a href="${i.href}" class="ax-link${i.href===currentPage?' active':''}">${i.label}</a>`).join('')}
    </div>`
  ).join('') + `<div class="ax-mob-group">
      <div class="ax-mob-group-label">🧾 Help</div>
      <button type="button" class="ax-link" id="ax-mob-dd-duties">📌 My Duties &amp; Responsibilities</button>
      ${shiftOk ? '<a class="ax-link" href="shift-close.html">🤝 Shift Close &amp; Handover</a>' : ''}
      <button type="button" class="ax-link" id="ax-mob-dd-copycode">📋 Copy Organisation Code</button>
      <a class="ax-link" href="${manualUrl}" target="_blank" rel="noopener">📖 User Guide</a>
      ${refShelfOk ? '<a class="ax-link" href="reference-documents.html">📚 Reference Documents</a>' : ''}
    </div>`;

  const nav = document.createElement('nav');
  nav.id = 'ax-navbar';
  nav.innerHTML = `
    <div class="ax-inner">
      <div class="ax-brand">
        ${logoHTML}
        <div class="ax-brand-text">
          <span class="ax-name">${escapeHtml(tenant.name)}</span>
          <span class="ax-tagline">${tenantTypeLabel(tenant.type)}${tenant.tenant_code ? ' · ' + tenant.tenant_code : ''}${NCISM.includes(tenant.type) && tenant.ug_intake ? ' · UG ' + tenant.ug_intake : ''}</span>
        </div>
      </div>
      <div class="ax-groups" id="ax-groups">${groupsHTML}${helpGroupHTML}</div>
      <div class="ax-right">
        <div class="ax-user-info">
          <span class="ax-user-name">${escapeHtml(profile.full_name || 'User')}</span>
          <span class="ax-user-role">${_userRoleLine(profile, role)}</span>
        </div>
        <a href="account-settings.html" class="ax-account-link" id="ax-account-link">Account</a>
        <button class="ax-logout-btn" id="ax-logout-btn">Logout</button>
        <button class="ax-hamburger" id="ax-hamburger" aria-label="Open menu" aria-expanded="false" aria-controls="ax-mobile-menu">
          <span></span><span></span><span></span>
        </button>
      </div>
    </div>
    <div class="ax-mobile-menu" id="ax-mobile-menu">
      <div class="ax-mobile-footer ax-mobile-top">
        <span>${escapeHtml(profile.full_name || '')} &nbsp;·&nbsp; ${_userRoleLine(profile, role)}</span>
        <a href="account-settings.html" class="ax-mobile-account">Account</a>
        <button class="ax-mobile-logout" id="ax-mobile-logout">Logout</button>
      </div>
      <div class="ax-mobile-links">${mobileHTML}</div>
    </div>`;

  document.body.insertBefore(nav, document.body.firstChild);
  document.body.style.paddingTop = '60px';

  document.getElementById('ax-logout-btn').addEventListener('click', _handleLogout);
  document.getElementById('ax-mobile-logout').addEventListener('click', _handleLogout);
  document.getElementById('ax-hamburger').addEventListener('click', _toggleMenu);
  _wireDropdowns(nav);

  document.getElementById('ax-dd-duties').addEventListener('click', _showDutiesModal);
  document.getElementById('ax-mob-dd-duties').addEventListener('click', _showDutiesModal);
  document.getElementById('ax-dd-copycode').addEventListener('click', () => _copyOrgCode(tenant));
  document.getElementById('ax-mob-dd-copycode').addEventListener('click', () => _copyOrgCode(tenant));

  // Inject slide-over admin sidebar on all super/dept admin pages except admin.html --
  // also fires for a secondary_role='dept_admin' (e.g. a Deputy MS whose primary role
  // is doctor), so they have a way to actually reach admin.html from their normal pages.
  if ((role === 'super_admin' || role === 'dept_admin' || secondaryRole === 'dept_admin') && !_isAdminHtml()) {
    _injectAdminSidebarOverlay(tenant, profile, role);
  }
}

// D3 header (spec §1.3): org badge + name + type · the same top menu groups as today (+ Help) · 🔔 (mounted by alertBell.js into
// .ax-right) · avatar initials, name + role / designation, Account, Log out. Same ids as the old navbar where other code finds them
// (#ax-navbar .ax-right for the bell, #ax-logout-btn, #ax-dd-duties, #ax-dd-copycode). Built from DOM nodes + textContent.
function _injectD3Header(profile, tenant, role, secondaryRole, hasMonitoringAccess, isDeptScoped, designation) {
  const groups      = _buildGroups(role, tenant.type, secondaryRole, hasMonitoringAccess, isDeptScoped, designation);
  const currentPage = window.location.pathname.split('/').pop() || 'admin.html';
  const manualUrl = role ? `user-manual.html?role=${encodeURIComponent(role)}` : 'user-manual.html';
  const _SHIFT_ROLES = ['receptionist', 'nurse', 'cashier', 'accountant', 'finance_manager', 'dept_admin', 'super_admin', 'lab_tech', 'pharmacist'];
  const shiftOk = _SHIFT_ROLES.includes(role) || _SHIFT_ROLES.includes(secondaryRole);
  const _dd = r => r === 'office_staff' || r === 'store_keeper';
  const refShelfOk = NCISM.includes(tenant.type) && !(_dd(role) && (!secondaryRole || _dd(secondaryRole)));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const link = (cls, href, text, newTab) => { const a = el('a', cls, text); a.href = href; if (newTab) { a.target = '_blank'; a.rel = 'noopener'; } return a; };

  const header = el('header', 'd3-header');
  header.id = 'ax-navbar';

  // organisation
  const org = el('div', 'd3-org');
  const badge = el('div', 'd3-org-badge');
  if (tenant.logo_url) { const img = el('img'); img.src = tenant.logo_url; img.alt = ''; badge.append(img); }
  else badge.textContent = (tenant.name || '?').charAt(0).toUpperCase();
  badge.setAttribute('aria-hidden', 'true');
  const orgText = el('div');
  orgText.style.minWidth = '0';
  orgText.append(el('div', 'd3-org-name', tenant.name || ''),
    el('div', 'd3-org-type', tenantTypeLabel(tenant.type) + (tenant.tenant_code ? ' · ' + tenant.tenant_code : '')));
  org.append(badge, orgText);

  // top menu: the same groups as today; the group holding this page = the white pill
  const nav = el('nav', 'd3-topnav ax-groups');
  nav.id = 'ax-groups';
  nav.setAttribute('aria-label', 'Pages');
  const group = (label, items, active) => {
    const g = el('div', 'ax-group' + (active ? ' has-active' : ''));
    const b = el('button', 'ax-group-btn', label + ' ▾');
    b.type = 'button'; b.setAttribute('aria-haspopup', 'true'); b.setAttribute('aria-expanded', 'false');
    const dd = el('div', 'ax-dropdown');
    dd.append(...items);
    g.append(b, dd);
    return g;
  };
  for (const g of groups) {
    const items = g.items.map(i => { const a = link('ax-dd-item' + (i.href === currentPage ? ' active' : ''), i.href, i.label); if (i.href === currentPage) a.setAttribute('aria-current', 'page'); return a; });
    nav.append(group(`${g.icon} ${g.label}`, items, g.items.some(i => i.href === currentPage)));
  }
  const duties = el('button', 'ax-dd-item', '📌 My Duties & Responsibilities'); duties.type = 'button'; duties.id = 'ax-dd-duties';
  const copy = el('button', 'ax-dd-item', '📋 Copy Organisation Code'); copy.type = 'button'; copy.id = 'ax-dd-copycode';
  const helpGroup = group('🧾 Help', [duties, ...(shiftOk ? [link('ax-dd-item', 'shift-close.html', '🤝 Shift Close & Handover')] : []), copy,
    link('ax-dd-item', manualUrl, '📖 User Guide', true), ...(refShelfOk ? [link('ax-dd-item', 'reference-documents.html', '📚 Reference Documents')] : [])], false);
  helpGroup.dataset.axHelp = '1';   // Dispensary B2 item 1b: in the ☰ drawer its items get their own "Help" section (_wireD3Compact)
  nav.append(helpGroup);

  // user
  const user = el('div', 'd3-user ax-right');
  const initials = (profile.full_name || 'U').replace(/^dr\.?\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
  const av = el('div', 'd3-avatar', initials); av.setAttribute('aria-hidden', 'true');
  const who = el('div', 'd3-who');
  who.append(el('div', 'd3-user-name', profile.full_name || 'User'), el('div', 'd3-user-role', _userRoleLine(profile, role)));
  const acct = link('d3-logout d3-account', 'account-settings.html', 'Account'); acct.id = 'ax-account-link';
  const out = el('button', 'd3-logout', 'Log out'); out.type = 'button'; out.id = 'ax-logout-btn';
  // narrow / compact header (owner browser check, 8 Dec 2026): logo + ☰ (the page groups) + bell + ONE account button holding Account and
  // Log out. The same Account / Log out elements in both layouts (wide: shown in the bar; compact: inside the account panel).
  const acctBtn = el('button', 'd3-iconbtn d3-acct-btn', initials); acctBtn.type = 'button'; acctBtn.id = 'd3-acct-btn';
  acctBtn.setAttribute('aria-haspopup', 'true'); acctBtn.setAttribute('aria-expanded', 'false'); acctBtn.setAttribute('aria-controls', 'd3-acct-panel');
  acctBtn.setAttribute('aria-label', 'Account menu: ' + (profile.full_name || 'User'));
  const acctPanel = el('div', 'd3-acct-panel'); acctPanel.id = 'd3-acct-panel';
  const panelWho = el('div', 'd3-acct-who');
  panelWho.append(el('div', 'd3-acct-name', profile.full_name || 'User'), el('div', 'd3-acct-role', _userRoleLine(profile, role)));
  acctPanel.append(panelWho, acct, out);
  user.append(av, who, acctBtn, acctPanel);
  const navToggle = el('button', 'd3-iconbtn d3-navtoggle', '☰'); navToggle.type = 'button'; navToggle.id = 'd3-nav-toggle';
  navToggle.setAttribute('aria-label', 'Pages menu'); navToggle.setAttribute('aria-expanded', 'false'); navToggle.setAttribute('aria-controls', 'ax-groups');

  header.append(navToggle, org, nav, user);
  const shell = document.querySelector('.d3-shell');
  if (shell) shell.insertBefore(header, shell.firstChild); else document.body.insertBefore(header, document.body.firstChild);

  out.addEventListener('click', _handleLogout);
  _wireDropdowns(nav, { single: true });
  _d3TwoLevelMenus(profile, role, groups, currentPage, { shiftOk, manualUrl, refShelfOk });
  _wireD3Compact(header, nav, user, navToggle, acctBtn);
  duties.addEventListener('click', _showDutiesModal);
  copy.addEventListener('click', () => _copyOrgCode(tenant));

}

// D3 two-level menu (owner OD17, 8 Dec 2026, Supabase style), on every D3 and Tier B page:
//   column 1 = the MAIN menu = the signed-in role's own home menu (getHomePage): on a Tier A home page (admin / ms-desk / doctor / reception /
//     finance) the menu that page draws (kept for this user by d3Menu.js on the home page, links only); on another home page (nursing, POS,
//     lab, therapist ...) the role's page groups (the header's OPD / IPD / ... + Help's page links). The same on every page; pulled in by
//     default (d3MainMenu.js). Not drawn on the home page itself: there the page's own menu IS the main menu, expanded.
//   column 2 = the page's own menu as today (#d3-menu of a Tier A page). A Tier B (light) page has no menu of its own: no column 2 (its
//     pages stay in the header's dropdowns). The page's own menu never gets the main menu's items (OD17: the "Admin tools" stacking is gone).
// No copy of the home menu yet (the home page not opened in this browser by this user): column 1 = a link to the home page + the page
// groups (data-d3-main-source="fallback"); the next visit to the home page saves the real one.
// + dispensaryPOS.html (Dispensary Part B1, owner 9 Dec 2026): the pharmacist's home draws its own menu (owner D1) -- column 1 elsewhere
const D3_TIER_A_HOMES = ['admin.html', 'ms-desk.html', 'doctor.html', 'reception.html', 'finance.html', 'dispensaryPOS.html'];
function _d3TwoLevelMenus(profile, role, groups, currentPage, { shiftOk, manualUrl, refShelfOk }) {
  const shell = document.querySelector('.d3-shell');
  const pageMenu = document.getElementById('d3-menu');
  if (!shell) return;
  const home = getHomePage(profile);
  const isHome = currentPage === home;
  const roleKey = `${role || ''}+${profile.secondary_role || '-'}`;   // the copy is keyed to the user AND the role (owner, 8 Dec 2026)
  setD3MenuContext({ uid: profile.id, home, isHome, roleKey });
  const light = document.body.classList.contains('d3-light');
  // the role's page groups as menu items (links), the current page marked
  const seen = new Set();
  const toItem = (href, label, icon, newTab) => { if (!href || seen.has(href)) return null; seen.add(href); return { key: 'pg:' + href, label, icon, href, newTab }; };
  const pageGroups = groups.map(g => ({ label: g.label, items: g.items.map(i => toItem(i.href, i.label, g.icon)) }));
  pageGroups.push({ label: 'Help', items: [shiftOk && toItem('shift-close.html', 'Shift Close & Handover', '🤝'),
    toItem(manualUrl, 'User Guide', '📖', true), refShelfOk && toItem('reference-documents.html', 'Reference Documents', '📚')] });
  if (isHome) {
    // the home page: its own menu is the main menu (a Tier B home: the page groups, as before)
    if (light && pageMenu && !pageMenu.querySelector('[data-d3-item]')) {
      const here = groups.flatMap(g => g.items).find(i => i.href === currentPage);
      renderD3Menu(pageMenu, pageGroups, { activeKey: here ? 'pg:' + here.href : null, label: 'Main menu' });
    }
    return;
  }
  // column 2: a light page has none; a Tier A page's menu gets the page's title at its top (OD17, owner 8 Dec 2026)
  if (light && pageMenu) { pageMenu.hidden = true; shell.classList.add('d3-no-menu'); }
  else if (pageMenu) setD3PageTitle((groups.flatMap(g => g.items).find(i => i.href === currentPage) || {}).label || document.title.split(/[|·–—-]/)[0].trim());
  // column 1
  const homeName = (groups.flatMap(g => g.items).find(i => i.href === home) || {}).label || 'Home';
  let main, source;
  if (D3_TIER_A_HOMES.includes(home)) {
    const copy = readD3MainCopy(profile.id, home, roleKey);
    if (copy) { main = copy.groups; source = 'home-copy'; }
    else {
      main = [{ label: 'Home', items: [{ key: 'home', label: homeName, icon: '🏠', href: home }] }, ...pageGroups];
      source = 'fallback';
    }
  } else {
    main = pageGroups; source = 'page-groups';
  }
  const plain = main.map(g => ({ label: g.label, items: (g.items || []).filter(Boolean) })).filter(g => g.items.length);
  mountD3MainMenu({ shell, uid: profile.id, groups: plain, label: source === 'page-groups' ? 'Pages' : 'Main menu', source,
    onChange: () => window.dispatchEvent(new Event('d3:side-change')) });
}

function _isAdminHtml() {
  return (window.location.pathname.split('/').pop() || '') === 'admin.html';
}

// The admin icon rail's items (one list): the rail on the older pages AND the "Admin" section of the light D3 menu (owner OD12, 7 Dec
// 2026: a light-D3 page has no rail -- its entries move into the dark menu, nothing lost)
const ADMIN_RAIL_ITEMS = [
  { group:'Operations' },
  { ico:'📊', label:'Statistics',       href:'admin.html#stats' },
  { ico:'💰', label:'Accounts',         href:'admin.html#accounts' },
  // Session 357c (f): the admission deposit-waiver report (the top card of Accounts) -- the Super Admin / the Medical Superintendent
  { ico:'🛏️', label:'Deposit waivers',  href:'admin.html#accounts', overseer:true },
  { group:'Organisation' },
  { ico:'👥', label:'Human Resources',  href:'admin.html#hr' },
  // Session 337 (TODO §132): hr.html (Credentials = Reg. No. verification) had no rail link -- the two
  // "HR" places were being confused. Same module gate as the top navbar's HR item.
  // Session 352 (owner 19 Oct): opens the staff list (Staff Directory → View Profile); 🏅 Credentials is a tab on the same page.
  { ico:'🏅', label:'HR & Credentials', href:'hr.html', module:'hr' },
  { ico:'🏥', label:'Departments',      href:'admin.html#departments' },
  { ico:'🏗️', label:'Infrastructure',   href:'admin.html#infrastructure' },
  { group:'Account' },
  { ico:'💳', label:'Subscription',     href:'admin.html#subscription' },
  { ico:'🔧', label:'Feature Modules',  href:'admin.html#modules' },
  { ico:'🏛️', label:'ABDM Bridge',      href:'admin.html#abdm-bridge' },
  { group:'Quick Links' },
  { ico:'⚙️', label:'OPD Setup',        href:'opd-admin.html' },
  { ico:'🛏️', label:'Dept & Beds',      href:'bed-admin.html' },
  { ico:'📋', label:'NCISM Compliance', href:'ncism-compliance.html' },
  { ico:'💵', label:'Finance',          href:'finance.html' },
  { ico:'🏥', label:'Reception',        href:'reception.html' },
  { ico:'📐', label:'Fee Admin',        href:'fee-admin.html' },
  { ico:'🏠', label:'Dashboard',        href:'admin.html' },
];
function _adminRailItems(profile, role) {
  const isOverseer = profile?.status === 'active' && (role === 'super_admin' || profile?.designation === 'medical_superintendent');
  return ADMIN_RAIL_ITEMS.filter(it => (!it.module || hasModule(it.module)) && (!it.overseer || isOverseer));
}

function _injectAdminSidebarOverlay(tenant, profile, role) {
  const currentPage = window.location.pathname.split('/').pop() || '';

  // Icon rail CSS — always visible at 52px, expands to 248px on hover
  const s = document.createElement('style');
  s.textContent = `
  #axsb-rail{
    position:fixed;top:60px;left:0;bottom:0;width:52px;
    background:#fff;border-right:1px solid #e5e7eb;
    z-index:200;overflow:hidden;
    display:flex;flex-direction:column;
    box-shadow:2px 0 8px rgba(0,0,0,.06);
    transition:width .22s cubic-bezier(.4,0,.2,1),box-shadow .22s;
    font-family:'DM Sans',sans-serif;
  }
  #axsb-rail:hover{width:248px;box-shadow:4px 0 24px rgba(0,0,0,.14)}
  .axsb-head{padding:14px 0;border-bottom:1px solid #e5e7eb;flex-shrink:0;overflow:hidden}
  .axsb-org{
    padding:0 14px;font-size:13px;font-weight:700;color:#1a2e22;
    white-space:nowrap;opacity:0;transition:opacity .12s;line-height:1.3;
  }
  .axsb-meta{
    padding:0 14px;font-size:11px;color:#9ca3af;margin-top:2px;
    white-space:nowrap;opacity:0;transition:opacity .12s;
  }
  #axsb-rail:hover .axsb-org,#axsb-rail:hover .axsb-meta{opacity:1}
  .axsb-nav-inner{flex:1;overflow-y:auto;padding:4px 0}
  /* TODO §620: the rail's section titles larger, bold, green-deep on white (WCAG AA), a separator above each section but the first */
  .axsb-group{
    font-size:12px;font-weight:700;color:#1a4a2e;text-transform:uppercase;
    letter-spacing:.6px;padding:10px 14px 4px;white-space:nowrap;
    opacity:0;transition:opacity .12s;overflow:hidden;height:32px;
    border-top:1px solid #e5e7eb;margin-top:4px;
  }
  .axsb-nav-inner > .axsb-group:first-child{border-top:0;margin-top:0}
  #axsb-rail:hover .axsb-group{opacity:1}
  .axsb-lnk{
    display:flex;align-items:center;width:100%;
    padding:9px 0;color:#374151;font-size:13.5px;font-weight:500;
    text-decoration:none;transition:background .12s,color .12s;
    position:relative;white-space:nowrap;
  }
  .axsb-lnk:hover{background:#f0faf5;color:#1a4a2e}
  .axsb-lnk.active{background:#e8f5ee;color:#1a4a2e;font-weight:600}
  .axsb-lnk.active::before{content:'';position:absolute;left:0;top:0;bottom:0;
    width:3px;background:#2d7a4f;border-radius:0 2px 2px 0}
  .axsb-ico{flex-shrink:0;width:52px;text-align:center;font-size:18px;line-height:1}
  .axsb-lbl{flex:1;opacity:0;transition:opacity .12s .05s}
  #axsb-rail:hover .axsb-lbl{opacity:1}
  @media(max-width:480px){#axsb-rail{top:56px}}
  `;
  document.head.appendChild(s);


  const navHTML = _adminRailItems(profile, role).map(it => {
    if (it.group) return `<div class="axsb-group">${it.group}</div>`;
    const isActive = it.href === currentPage || (it.href.startsWith(currentPage) && currentPage !== '');
    return `<a class="axsb-lnk${isActive ? ' active' : ''}" href="${it.href}">
      <span class="axsb-ico">${it.ico}</span><span class="axsb-lbl">${it.label}</span>
    </a>`;
  }).join('');

  const roleLabel = role === 'super_admin' ? 'Super Admin' : 'Dept. Admin';

  const rail = document.createElement('aside');
  rail.id = 'axsb-rail';
  rail.innerHTML = `
    <div class="axsb-head">
      <div class="axsb-org">${escapeHtml(tenant.name)}</div>
      <div class="axsb-meta">${roleLabel}</div>
    </div>
    <nav class="axsb-nav-inner">${navHTML}</nav>`;
  document.body.appendChild(rail);
  // Push page content right so the fixed 52px rail never covers it; V9 (owner 2 Nov 2026): pages with a FIXED left-pinned layout
  // (doctor.html) read --ax-rail-w instead (body padding does not move position:fixed elements)
  document.body.style.paddingLeft = '52px';
  document.documentElement.style.setProperty('--ax-rail-w', '52px');
}

// ── Watermark ─────────────────────────────────────────────────────────────────
function _injectWatermark() {
  const wm = document.createElement('div');
  wm.id = 'ax-watermark';
  wm.innerHTML = `Powered by <strong>AyurXpert</strong>`;
  wm.addEventListener('click', _showPopup);
  // D3 (owner, 7 Dec 2026): at the bottom of the page, in the flow -- not a floating badge over the content
  const d3Main = document.body.classList.contains('d3') && document.querySelector('.d3-main');
  if (d3Main) { wm.classList.add('d3-powered'); d3Main.appendChild(wm); return; }
  document.body.appendChild(wm);
  // Session 295 -- the watermark is pinned bottom-right on every page, so it could sit on
  // top of a page's own fixed bottom bar and swallow clicks (found on doctor.html: it
  // covered the centre of the ✕ Close-consultation button at ~1300px). Lift it just
  // clear of any fixed/sticky button or link underneath; re-checked on resize and
  // periodically because bars like doctor.html's action bar appear/disappear.
  _keepWatermarkClear();
  window.addEventListener('resize', _keepWatermarkClear);
  setInterval(_keepWatermarkClear, 2000);
}

const _WM_INTERACTIVE = 'button, a[href], input, select, textarea, [role="button"], [data-onclick]';
// Only a bottom BAR counts (nearest fixed/sticky ancestor touching the bottom edge and
// < 40% of the viewport tall, e.g. doctor.html's .action-bar) -- not a full-page fixed
// container like doctor.html's .page, whose ordinary form fields would otherwise make
// the watermark climb into the form and hop around as the user scrolls.
function _inFixedLayer(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const pos = getComputedStyle(n).position;
    if (pos === 'fixed' || pos === 'sticky') {
      const r = n.getBoundingClientRect();
      return r.bottom >= window.innerHeight - 2 && r.height < window.innerHeight * 0.4;
    }
  }
  return false;
}
function _watermarkCollides(wm) {
  const r = wm.getBoundingClientRect();
  if (!r.width) return false;
  const pts = [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3],
               [r.right - 3, r.bottom - 3], [r.left + r.width / 2, r.top + r.height / 2]];
  return pts.some(([x, y]) => document.elementsFromPoint(x, y).some(el => {
    if (el === wm || wm.contains(el)) return false;
    const hit = el.closest(_WM_INTERACTIVE);
    return !!hit && !wm.contains(hit) && _inFixedLayer(hit);
  }));
}
function _keepWatermarkClear() {
  const wm = document.getElementById('ax-watermark');
  if (!wm) return;
  wm.style.bottom = '';                       // back to the stylesheet position, then climb
  const base = parseFloat(getComputedStyle(wm).bottom) || 14;
  let lift = 0;
  while (_watermarkCollides(wm) && lift < 200) { lift += 8; wm.style.bottom = `${base + lift}px`; }
  if (_watermarkCollides(wm)) { wm.style.bottom = ''; return; }   // never float mid-page; give up cleanly
  // Lifted: add a little clearance so it sits fully above the bar's top edge, not astride it.
  if (lift) wm.style.bottom = `${base + lift + 10}px`;
}

// ── Popup ─────────────────────────────────────────────────────────────────────
function _injectPopup() {
  const overlay = document.createElement('div');
  overlay.id = 'ax-popup-overlay';
  overlay.innerHTML = `
    <div id="ax-popup" role="dialog" aria-modal="true">
      <div class="ax-popup-icon">&#127807;</div>
      <div class="ax-popup-title">AyurXpert powers this portal</div>
      <div class="ax-popup-body">A complete digital ecosystem for Ayurveda — clinics, hospitals, pharmacies, colleges, pharma companies, and more.</div>
      <div class="ax-popup-btns">
        <button class="ax-popup-learn" id="ax-popup-learn">Learn More</button>
        <button class="ax-popup-close" id="ax-popup-close">Close</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', e => { if (e.target === overlay) _hidePopup(); });
  document.getElementById('ax-popup-learn').addEventListener('click', () => window.open('https://ayurxpert.in','_blank','noopener'));
  document.getElementById('ax-popup-close').addEventListener('click', _hidePopup);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') _hidePopup(); });
}
function _showPopup() { document.getElementById('ax-popup-overlay').classList.add('show'); }
function _hidePopup() { document.getElementById('ax-popup-overlay').classList.remove('show'); }

// ── Duties & Responsibilities modal (Session 131) ─────────────────────────────
// Shows the logged-in staffer's own designation duty text (NCISM Schedule XX
// wording, DESIG_MAP — single source of truth shared with admin.js's HR
// ladder) or a plain role-level fallback when no designation is set.
function _injectDutiesModal(profile, role, designation) {
  const desigEntry = designation ? DESIG_MAP[designation] : null;
  const title = escapeHtml(desigEntry?.l || _roleLabel(role));
  const body  = escapeHtml(desigEntry?.d || ROLE_DUTY_FALLBACK[role] || 'No duty description available for this role yet.');

  const overlay = document.createElement('div');
  overlay.id = 'ax-duties-overlay';
  overlay.innerHTML = `
    <div id="ax-duties-modal" role="dialog" aria-modal="true">
      <div class="ax-popup-icon">📌</div>
      <div class="ax-popup-title">${title}</div>
      <div class="ax-popup-body">${body}</div>
      <div class="ax-popup-btns">
        <button class="ax-popup-learn" id="ax-duties-guide">📖 Open Complete HMS User Guide</button>
        <button class="ax-popup-close" id="ax-duties-close">Close</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', e => { if (e.target === overlay) _hideDutiesModal(); });
  // Session 167: same role-passing fix as _injectNavbar()'s Help dropdown links -- noopener
  // means the new tab can't inherit sessionStorage, so the role has to be passed explicitly.
  const manualUrl = role ? `user-manual.html?role=${encodeURIComponent(role)}` : 'user-manual.html';
  document.getElementById('ax-duties-guide').addEventListener('click', () => window.open(manualUrl, '_blank', 'noopener'));
  document.getElementById('ax-duties-close').addEventListener('click', _hideDutiesModal);
}
function _showDutiesModal() { document.getElementById('ax-duties-overlay').classList.add('show'); }
function _hideDutiesModal() { document.getElementById('ax-duties-overlay').classList.remove('show'); }

// ── Copy Organisation Code + lightweight toast (Session 131) ──────────────────
function _copyOrgCode(tenant) {
  const code = tenant?.tenant_code || '';
  if (!code) { _navToast('No organisation code set for this tenant.', true); return; }
  navigator.clipboard.writeText(code)
    .then(() => _navToast('Organisation code copied: ' + code))
    .catch(() => _navToast('Code: ' + code));
}
function _navToast(msg, isError = false) {
  let el = document.getElementById('ax-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'ax-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.background = isError ? '#7f1d1d' : '#1a4a2e';
  el.classList.add('show');
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

// ── Helpers ───────────────────────────────────────────────────────────────────
async function _handleLogout() { await logoutChecked(); }   // owner 31 Oct 2026: an open shift is named first (never blocks)
function _toggleMenu() {
  const open = document.getElementById('ax-mobile-menu').classList.toggle('open');
  const btn = document.getElementById('ax-hamburger');
  btn.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', String(open));
  btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  // TODO §513: the admin icon rail (fixed, z-index 200) lay over the drawer and cut the item names -- hidden while the drawer is open
  document.body.classList.toggle('ax-menu-open', open);
}

// TODO §543 (Session 386b-2c): a dropdown also opens on a click / Enter (touch screens, keyboard) and stays open while the user scrolls
// inside it (it is never taller than the screen -- CSS max-height + its own scroll); a click outside or Esc closes it.
// D3 header (owner browser check, 8 Dec 2026): { single: true } = only ONE dropdown is ever open -- pointing at another group closes the
// open one (css/d3.css shows a hovered group only while none is open), and a group closes when the keyboard focus leaves it.
function _wireDropdowns(nav) {
  const single = arguments[1]?.single === true;   // the D3 header passes { single: true }
  const groups = [...nav.querySelectorAll('.ax-group')];
  const closeAll = except => groups.forEach(g => {
    if (g === except) return;
    g.classList.remove('ax-open');
    g.querySelector('.ax-group-btn')?.setAttribute('aria-expanded', 'false');
  });
  groups.forEach(g => {
    const btn = g.querySelector('.ax-group-btn');
    if (!btn) return;
    btn.addEventListener('click', e => {
      e.preventDefault();
      const open = !g.classList.contains('ax-open');
      closeAll(g);
      g.classList.toggle('ax-open', open);
      btn.setAttribute('aria-expanded', String(open));
    });
    if (single) {
      g.addEventListener('mouseenter', () => { if (!nav.closest('.d3-hdr-compact') && groups.some(x => x !== g && x.classList.contains('ax-open'))) closeAll(g); });
      // full header only: in the compact panel the groups are an accordion -- closing one on focus-out would move the next button away
      // from under the pointer before the click (the click itself already keeps one open)
      g.addEventListener('focusout', e => { if (!nav.closest('.d3-hdr-compact') && e.relatedTarget && !g.contains(e.relatedTarget)) { g.classList.remove('ax-open'); btn.setAttribute('aria-expanded', 'false'); } });
    }
  });
  document.addEventListener('click', e => { if (!nav.contains(e.target)) closeAll(null); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const openG = groups.find(g => g.classList.contains('ax-open') || g.contains(document.activeElement));
    closeAll(null);
    if (openG && openG.contains(document.activeElement)) document.activeElement.blur();
  });
}

// D3 compact header (owner browser check, 8 Dec 2026): when the full header does not fit (always at 1024 px and narrower; wider only when a
// role's groups + name do not fit), it becomes logo + ☰ + bell + one account button. ☰ opens the page groups as a panel under the bar
// (each group opens like an accordion, one at a time); the account button opens Account + Log out. One panel open at a time; Esc or a
// click outside closes it and Esc returns the focus to its button.
function _wireD3Compact(header, nav, user, navToggle, acctBtn) {
  // OD17 (owner, 8 Dec 2026): the ☰ drawer = labelled sections -- below 1024 px the two menu columns (Main menu, This page) move into it
  // (the same elements: ids, counts and handlers stay); whenever the header is compact the page groups ("All pages") are in it too
  const drawer = document.createElement('div');
  drawer.className = 'd3-drawer'; drawer.id = 'd3-drawer';
  drawer.setAttribute('role', 'region'); drawer.setAttribute('aria-label', 'Menus');
  const section = (key, title) => {
    const sec = document.createElement('section'); sec.className = 'd3-drawer-sec'; sec.dataset.d3Drawer = key;
    const h = document.createElement('div'); h.className = 'd3-drawer-h'; h.textContent = title; h.id = 'd3-drawer-h-' + key;
    const slot = document.createElement('div'); slot.className = 'd3-drawer-slot';
    sec.setAttribute('aria-labelledby', h.id);
    sec.append(h, slot); drawer.append(sec);
    return { sec, h, slot };
  };
  const secMain = section('main', 'Main menu'), secPage = section('page', 'This page'), secAll = section('all', 'All pages');
  // Dispensary Part B2 item 1b (owner, LIVE phone, 10 Dec 2026): the drawer's "All pages" ended at Admin -- Help (User Guide -> the role's
  // quick start, My Duties, ...) could not be reached on a phone. With the compact header the Help group's OWN items (the same elements:
  // ids and handlers stay) move into a "Help" section of the drawer, listed open; wide, they go back into the Help dropdown.
  const secHelp = section('help', 'Help');
  const helpGroup = nav.querySelector('.ax-group[data-ax-help]'), helpDd = helpGroup?.querySelector('.ax-dropdown');
  const helpList = document.createElement('div'); helpList.className = 'd3-help-list'; secHelp.slot.append(helpList);
  const placeHelp = compact => {
    if (!helpGroup || !helpDd) { secHelp.sec.hidden = true; return; }
    if (compact) {
      if (helpGroup.parentElement) { helpGroup.classList.remove('ax-open'); helpGroup.remove(); }
      if (helpDd.children.length) helpList.append(...helpDd.children);
    } else {
      if (helpList.children.length) helpDd.append(...helpList.children);
      if (helpGroup.parentElement !== nav) nav.append(helpGroup);
    }
    secHelp.sec.hidden = !helpList.children.length;
  };
  navToggle.after(drawer);   // right after ☰: Enter opens it, Tab goes straight into the menus (keyboard order)
  navToggle.setAttribute('aria-controls', 'd3-drawer');
  const shell = header.closest('.d3-shell');
  const setNav = open => { header.classList.toggle('d3-nav-open', open); navToggle.setAttribute('aria-expanded', String(open)); };
  const setAcct = open => { user.classList.toggle('d3-acct-open', open); acctBtn.setAttribute('aria-expanded', String(open)); };
  const placeMenus = narrow => {
    const mainMenu = document.getElementById('d3-main-menu'), pageMenu = document.getElementById('d3-menu');
    const mainCol = shell?.querySelector(':scope > .d3-main');
    if (narrow) {
      if (mainMenu && mainMenu.parentElement !== secMain.slot) secMain.slot.append(mainMenu);
      if (pageMenu && pageMenu.parentElement !== secPage.slot) secPage.slot.append(pageMenu);
    } else if (shell && mainCol) {
      if (mainMenu && mainMenu.parentElement !== shell) shell.insertBefore(mainMenu, pageMenu && pageMenu.parentElement === shell ? pageMenu : mainCol);
      if (pageMenu && pageMenu.parentElement !== shell) shell.insertBefore(pageMenu, mainCol);
    }
    // the home page has no column 1: its own menu IS the main menu
    secPage.h.textContent = mainMenu ? 'This page' : 'Main menu';
    secMain.sec.hidden = !secMain.slot.querySelector('#d3-main-menu');
    secPage.sec.hidden = !secPage.slot.querySelector('#d3-menu:not([hidden])');
    secAll.sec.hidden = !secAll.slot.contains(nav);
    header.classList.toggle('d3-drawer-menus', narrow);
  };
  // the side columns' widths for fixed layouts that start after them: --d3-main-col-w = the main menu column (doctor.html adds it to its own
  // 252 px), --d3-side-w = everything left of the page (the POS bar)
  const sideVars = () => {
    const mainMenu = document.getElementById('d3-main-menu');
    const mainCol = shell?.querySelector(':scope > .d3-main');
    const inShell = mainMenu && mainMenu.parentElement === shell;
    const root = document.documentElement.style;
    root.setProperty('--d3-main-col-w', (inShell ? Math.round(mainMenu.getBoundingClientRect().width) : 0) + 'px');
    const pm = document.getElementById('d3-menu');   // OD18: the page menu's real width (252, or 60 when pulled in; doctor.html's layout)
    root.setProperty('--d3-page-col-w', (pm && pm.parentElement === shell && !pm.hidden ? Math.round(pm.getBoundingClientRect().width) : 0) + 'px');
    root.setProperty('--d3-side-w', (mainCol && window.innerWidth >= 1024 ? Math.max(0, Math.round(mainCol.getBoundingClientRect().left)) : 0) + 'px');
  };
  const fit = () => {
    const was = header.classList.contains('d3-hdr-compact');
    // measure the full header with the groups in the bar
    if (nav.parentElement !== header) header.insertBefore(nav, user);
    placeHelp(false);   // measured with the Help group in the bar
    header.classList.remove('d3-hdr-compact');
    // measured on the controls themselves (a hidden dropdown panel hangs outside the bar and must not count): the group buttons inside the
    // bar, the bar's three parts side by side, the user part inside the header
    const hr = header.getBoundingClientRect(), nr = nav.getBoundingClientRect(), ur = user.getBoundingClientRect();
    const org = header.querySelector('.d3-org')?.getBoundingClientRect();
    const btns = [...nav.querySelectorAll('.ax-group-btn')].map(b => b.getBoundingClientRect());
    const over = window.innerWidth <= 1024 || btns.some(b => b.left < nr.left - 1 || b.right > nr.right + 1) || ur.right > hr.right + 1
      || nr.right > ur.left + 1 || (org && org.right > nr.left + 1) || header.scrollWidth > header.clientWidth + 1 && ur.right > hr.right - 1;
    header.classList.toggle('d3-hdr-compact', over);
    if (over) secAll.slot.append(nav);
    placeHelp(over);
    placeMenus(window.innerWidth < 1024);
    if (was !== over) { setNav(false); setAcct(false); }
    sideVars();
  };
  navToggle.addEventListener('click', () => {
    const open = !header.classList.contains('d3-nav-open');
    setAcct(false); setNav(open);
    if (open) drawer.scrollTop = 0;
    if (open && !secAll.sec.hidden) setTimeout(() => {   // the group of the open page starts open (after this click's "click outside" round)
      const g = nav.querySelector('.ax-group.has-active') || nav.querySelector('.ax-group');
      if (g && !g.classList.contains('ax-open')) g.querySelector('.ax-group-btn')?.click();
    }, 0);
  });
  acctBtn.addEventListener('click', () => {
    const open = !user.classList.contains('d3-acct-open');
    setNav(false);
    nav.querySelectorAll('.ax-group.ax-open').forEach(g => { g.classList.remove('ax-open'); g.querySelector('.ax-group-btn')?.setAttribute('aria-expanded', 'false'); });
    setAcct(open);
  });
  nav.addEventListener('click', e => { if (e.target.closest('.ax-group-btn')) setAcct(false); });
  // a section of THIS page chosen in the drawer: the drawer closes so the page shows (a link leaves the page anyway)
  drawer.addEventListener('click', e => { if (e.target.closest('button[data-d3-item]')) setNav(false); });
  document.addEventListener('click', e => {
    if (!header.contains(e.target)) { setNav(false); setAcct(false); }
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (user.classList.contains('d3-acct-open')) { setAcct(false); acctBtn.focus(); }
    else if (header.classList.contains('d3-nav-open')) { setNav(false); navToggle.focus(); }
  });
  let raf = 0;
  const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fit); };
  window.addEventListener('resize', schedule);
  window.addEventListener('d3:side-change', () => requestAnimationFrame(() => requestAnimationFrame(sideVars)));
  new MutationObserver(schedule).observe(user, { childList: true });   // the bell arrives later
  document.fonts?.ready?.then(schedule);
  fit();
}

function _roleLabel(role) { return roleLabel(role); }   // 386b-2b (F9): the shared names (js/config/roleLabels.js), never a raw code

// Session 113 -- role alone ("Receptionist") was showing for a Registration Clerk / Billing
// Clerk with no indication of their actual designation. Role stays the primary/authoritative
// label (it's what actually drives permissions -- designation is just a finer job title used
// for duty-gating and NCISM staffing counts), but shown together whenever a designation is
// set, e.g. "Registration Clerk · Receptionist". No hardcoded designation map here (that
// already exists once in admin.js's DESIG_MAP and shouldn't drift into a second copy) --
// snake_case -> Title Case covers every designation value in use without needing one.
function _formatDesignation(designation) {
  if (!designation) return '';
  // Session 383 (§371): the designation's NAME from the one list ("Office Superintendent", not "Opd Incharge"); Title Case only as a fallback
  const label = DESIG_MAP[designation]?.l;
  if (label) return label;
  return designation.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}
function _userRoleLine(profile, role) {
  const desig = _formatDesignation(profile?.designation);
  const roleLabel = profile?.secondary_role
    ? `${_roleLabel(role)} + ${_roleLabel(profile.secondary_role)}`
    : _roleLabel(role);
  // Session 371B (plan session 370 Part C): shown once when the designation and the role read the same ("Receptionist · Receptionist")
  if (desig && desig.toLowerCase() === roleLabel.toLowerCase()) return roleLabel;
  return desig ? `${desig} · ${roleLabel}` : roleLabel;
}

// ── Styles ────────────────────────────────────────────────────────────────────
function _injectStyles() {
  const s = document.createElement('style');
  s.textContent = `
  /* Session 238 -- real bug found live on therapist.html, same root cause the Session 206
     watermark fix (below) already worked around for its own corner of the screen: this navbar
     is position:fixed with an explicit z-index, so it establishes its OWN stacking context --
     every drawer/modal/overlay platform-wide (confirmed by that same Session 206 audit: they
     range from z-index:100 up into the thousands depending on the page, but NONE go below 100)
     needs to render above it, yet this navbar sat at z-index:1000, right in the middle of that
     range -- covering any modal's own header/title whenever they overlapped near the top of
     the viewport. One shared file, so the fix applies everywhere navbar.js is used, not just
     the pages that happened to get caught and patched individually (therapist.html,
     bed-admin.html, formulary-admin.html). 90 sits below every modal (>=100) while staying
     above ordinary unstacked page content and the watermark's own 50 -- the navbar's internal
     dropdown/mobile-menu stacking (all z-index:200 or unspecified, scoped to this element's own
     stacking context) is unaffected by lowering the context's own base value. */
  #ax-navbar {
    position:fixed;top:0;left:0;right:0;z-index:90;
    background:#1a4a2e;
    box-shadow:0 2px 12px rgba(0,0,0,.2);
    font-family:'DM Sans',sans-serif;
  }
  .ax-inner {
    max-width:1400px;margin:0 auto;
    display:flex;align-items:center;justify-content:space-between;
    height:60px;padding:0 20px;gap:8px;
  }

  /* Brand */
  .ax-brand{display:flex;align-items:center;gap:10px;flex-shrink:0;min-width:0}
  .ax-logo{width:34px;height:34px;object-fit:contain;border-radius:8px;flex-shrink:0}
  .ax-logo-fallback{width:34px;height:34px;border-radius:8px;flex-shrink:0;background:#c9902a;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px}
  .ax-brand-text{display:flex;flex-direction:column;min-width:0}
  .ax-name{color:#fff;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:160px;line-height:1.2}
  .ax-tagline{color:rgba(255,255,255,.4);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:160px}

  /* Groups row */
  .ax-groups{display:flex;align-items:center;gap:2px;flex:1;justify-content:center}

  /* Group dropdown */
  .ax-group{position:relative}
  .ax-group-btn{
    height:38px;padding:0 14px;background:none;border:none;cursor:pointer;
    color:rgba(255,255,255,.75);font-family:'DM Sans',sans-serif;font-size:13.5px;font-weight:500;
    border-radius:8px;display:flex;align-items:center;gap:5px;white-space:nowrap;
    transition:background .15s,color .15s;
  }
  .ax-group-btn:hover,.ax-group.has-active .ax-group-btn{background:rgba(255,255,255,.1);color:#fff}
  .ax-group.has-active .ax-group-btn{background:rgba(201,144,42,.2);color:#c9902a}
  .ax-caret{font-size:10px;opacity:.6;transition:transform .2s}
  .ax-group:hover .ax-caret{transform:rotate(180deg)}

  /* Dropdown panel */
  .ax-dropdown{
    position:absolute;top:calc(100% + 6px);left:50%;transform:translateX(-50%);
    background:#fff;border-radius:10px;
    box-shadow:0 8px 32px rgba(0,0,0,.15);
    min-width:190px;padding:6px;
    opacity:0;pointer-events:none;
    transform:translateX(-50%) translateY(-6px);
    transition:opacity .18s,transform .18s;
    z-index:200;
    /* TODO §543: never taller than the screen -- the list scrolls inside (60px bar + 6px gap + a margin) */
    max-height:calc(100vh - 76px);overflow-y:auto;overscroll-behavior:contain;
  }
  .ax-group:hover .ax-dropdown,.ax-group:focus-within .ax-dropdown,.ax-group.ax-open .ax-dropdown{
    opacity:1;pointer-events:all;
    transform:translateX(-50%) translateY(0);
  }
  .ax-group.ax-open .ax-caret{transform:rotate(180deg)}
  .ax-dd-item{
    display:block;padding:9px 14px;border-radius:7px;
    text-decoration:none;color:#1a2e22;font-size:13px;font-weight:500;
    transition:background .12s;white-space:nowrap;
  }
  .ax-dd-item:hover{background:#e8f5ee;color:#1a4a2e}
  .ax-dd-item.active{background:rgba(201,144,42,.12);color:#7a5c00;font-weight:600}
  button.ax-dd-item{width:100%;background:none;border:none;font-family:inherit;text-align:left;cursor:pointer}
  button.ax-link{width:100%;background:none;border:none;font-family:inherit;text-align:left;cursor:pointer}

  /* Right section */
  .ax-right{display:flex;align-items:center;gap:10px;flex-shrink:0}
  .ax-user-info{display:flex;flex-direction:column;align-items:flex-end}
  .ax-user-name{color:rgba(255,255,255,.85);font-size:12px;font-weight:500;white-space:nowrap;max-width:120px;overflow:hidden;text-overflow:ellipsis}
  .ax-user-role{color:rgba(255,255,255,.4);font-size:10px;white-space:nowrap}
  .ax-logout-btn{background:rgba(255,255,255,.08);color:rgba(255,255,255,.75);border:1px solid rgba(255,255,255,.15);border-radius:8px;padding:6px 12px;font-family:'DM Sans',sans-serif;font-size:12px;cursor:pointer;white-space:nowrap;transition:background .15s}
  .ax-logout-btn:hover{background:rgba(255,255,255,.18);color:#fff}
  /* Session 371B (Q9): Logout beside the bell = gold, 44px */
  .ax-logout-btn.ax-logout-gold{background:var(--gold,#c9902a);color:#1c2b1f;border:0;font-weight:700;min-height:44px;padding:0 16px;font-size:13px}
  .ax-logout-btn.ax-logout-gold:hover{background:#b07c1f;color:#1c2b1f}
  .ax-account-link{background:transparent;color:rgba(255,255,255,.6);border:none;border-radius:8px;padding:6px 10px;font-family:'DM Sans',sans-serif;font-size:12px;cursor:pointer;white-space:nowrap;text-decoration:none;transition:color .15s}
  .ax-account-link:hover{color:#fff}

  /* Hamburger */
  .ax-hamburger{display:none;flex-direction:column;gap:5px;background:none;border:none;cursor:pointer;padding:8px;border-radius:8px}
  .ax-hamburger span{display:block;width:22px;height:2px;background:rgba(255,255,255,.8);border-radius:2px;transition:all .3s}
  .ax-hamburger.open span:nth-child(1){transform:translateY(7px) rotate(45deg)}
  .ax-hamburger.open span:nth-child(2){opacity:0}
  .ax-hamburger.open span:nth-child(3){transform:translateY(-7px) rotate(-45deg)}

  /* Mobile menu */
  .ax-mobile-menu{display:none;flex-direction:column;background:#143d24;border-top:1px solid rgba(255,255,255,.08);max-height:calc(100vh - 60px);overflow-y:auto;overscroll-behavior:contain}
  /* TODO §513: page sidebars (the icon rail, admin.html's own sidebar: fixed, z-index 200) lay over the open drawer and cut the item names --
     while the drawer is open the navbar sits above them (still below every modal, >= 300 on the pages that use one) */
  body.ax-menu-open #axsb-rail{display:none}
  body.ax-menu-open #ax-navbar{z-index:260}
  .ax-mobile-top{border-top:0!important;border-bottom:1px solid rgba(255,255,255,.1);flex-wrap:wrap;position:sticky;top:0;background:#143d24;z-index:1}
  .ax-mobile-top .ax-mobile-logout,.ax-mobile-top .ax-mobile-account{min-height:44px;display:inline-flex;align-items:center}
  .ax-mobile-menu.open{display:flex}
  .ax-mobile-links{padding:10px 12px 8px;display:flex;flex-direction:column;gap:2px}
  .ax-mob-group{margin-bottom:8px}
  /* TODO §620 (owner, 17 Nov 2026): group headers larger, bold, readable on the dark green (white = 12:1, WCAG AA), a gold separator
     between groups (not above the first) */
  .ax-mob-group-label{font-size:12.5px;font-weight:700;text-transform:uppercase;letter-spacing:.6px;color:#fff;padding:10px 8px 6px}
  .ax-mob-group + .ax-mob-group{border-top:1px solid rgba(201,144,42,.45);padding-top:6px}
  .ax-link{display:block;padding:10px 14px;border-radius:7px;color:rgba(255,255,255,.75);font-size:14px;font-weight:500;text-decoration:none;transition:background .15s}
  .ax-link:hover{background:rgba(255,255,255,.08);color:#fff}
  .ax-link.active{background:rgba(201,144,42,.15);color:#c9902a}
  .ax-mobile-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 16px 14px;border-top:1px solid rgba(255,255,255,.06)}
  .ax-mobile-footer span{color:rgba(255,255,255,.4);font-size:12px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ax-mobile-logout{background:rgba(255,255,255,.08);color:rgba(255,255,255,.7);border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:6px 14px;font-family:'DM Sans',sans-serif;font-size:13px;cursor:pointer;white-space:nowrap}
  .ax-mobile-account{background:transparent;color:rgba(255,255,255,.6);border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:6px 14px;font-family:'DM Sans',sans-serif;font-size:13px;text-decoration:none;white-space:nowrap}

  /* Responsive */
  @media(max-width:1024px){
    .ax-groups{display:none}
    .ax-user-info{display:none}
    .ax-logout-btn{display:none}
    .ax-account-link{display:none}
    .ax-hamburger{display:flex}
  }
  @media(max-width:480px){
    .ax-mobile-menu{max-height:calc(100vh - 56px)}
    .ax-inner{padding:0 14px;height:56px}
    .ax-name{max-width:120px;font-size:13px}
    body{padding-top:56px!important}
    #ax-watermark{bottom:10px;right:10px;font-size:10px;padding:4px 9px}
  }

  /* Watermark */
  /* Session 206: z-index dropped 990 -> 50 -- found live on therapist.html, a real bug:
     the watermark sat ABOVE every page's drawer/modal footer (this codebase's drawer
     pattern pins Cancel/Save buttons bottom-right of a full-height right-side panel --
     the exact corner the watermark also occupies), silently blocking clicks on the
     Schedule button. Spot-checked z-index values across 8 pages (reception/doctor/
     nursing/ipd/admin/bed-admin/hr/therapist.html): drawers/modals range from 100 up
     into the thousands depending on the page, but NONE go below 100, and nothing
     legitimately needs to render *above* a modal/drawer's own action buttons -- 50
     stays safely below all of them while still sitting above ordinary unstacked page
     content (typically z-index:auto/0, or small internal-stacking values like 1/40
     seen on sticky headers, which don't occupy this corner anyway).
  */
  #ax-watermark{position:fixed;bottom:14px;right:14px;z-index:50;font-family:'DM Sans',sans-serif;font-size:11px;color:rgba(0,0,0,.28);cursor:pointer;background:rgba(255,255,255,.82);padding:5px 11px;border-radius:20px;backdrop-filter:blur(6px);border:1px solid rgba(0,0,0,.06);transition:color .2s,background .2s;user-select:none;line-height:1.4}
  #ax-watermark:hover{color:#1a4a2e;background:#fff;box-shadow:0 4px 16px rgba(0,0,0,.1)}
  #ax-watermark strong{font-weight:600;color:#2d7a4f}

  /* Popup */
  #ax-popup-overlay,#ax-duties-overlay{display:none;position:fixed;inset:0;z-index:2000;background:rgba(0,0,0,.45);backdrop-filter:blur(4px);align-items:center;justify-content:center;padding:16px}
  #ax-popup-overlay.show,#ax-duties-overlay.show{display:flex}
  #ax-popup,#ax-duties-modal{background:#fff;border-radius:20px;padding:32px 28px;max-width:380px;width:100%;text-align:center;box-shadow:0 24px 64px rgba(0,0,0,.18);animation:axPopIn .25s cubic-bezier(.34,1.56,.64,1) both}
  .ax-popup-icon{font-size:44px;margin-bottom:14px}
  .ax-popup-title{font-family:'Cormorant Garamond',serif;font-size:22px;font-weight:600;color:#1a4a2e;margin-bottom:10px}
  .ax-popup-body{font-size:14px;color:#6b7280;line-height:1.75;margin-bottom:24px}
  .ax-popup-btns{display:flex;gap:10px}
  .ax-popup-learn{flex:1;height:46px;background:#1a4a2e;color:#fff;border:none;border-radius:10px;font-family:'DM Sans',sans-serif;font-size:14px;font-weight:500;cursor:pointer}
  .ax-popup-learn:hover{background:#1f5c37}
  .ax-popup-close{height:46px;padding:0 20px;background:#f3f4f6;color:#374151;border:none;border-radius:10px;font-family:'DM Sans',sans-serif;font-size:14px;cursor:pointer}
  @keyframes axPopIn{from{opacity:0;transform:scale(.92) translateY(10px)}to{opacity:1;transform:scale(1) translateY(0)}}

  /* Toast (Session 131 — Copy Organisation Code confirmation) */
  #ax-toast{position:fixed;bottom:14px;left:50%;transform:translateX(-50%) translateY(20px);z-index:2100;
    background:#1a4a2e;color:#fff;font-family:'DM Sans',sans-serif;font-size:13px;padding:10px 20px;border-radius:10px;
    box-shadow:0 8px 24px rgba(0,0,0,.2);opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;white-space:nowrap}
  #ax-toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
  `;
  document.head.appendChild(s);
}
