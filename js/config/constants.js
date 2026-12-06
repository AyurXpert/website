// js/config/constants.js
// Replace SUPABASE_URL and SUPABASE_ANON_KEY with your actual values from:
// Supabase Dashboard > Project Settings > API

export const SUPABASE_URL      = 'https://xvlvifiebafvgzlixdee.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_yNIYiQwHVqDUj2WdN13s5w_3ra9aYJQ';

export const APP_NAME    = 'AyurXpert';
export const APP_VERSION = '1.0.0';

// ── Roles (must match CHECK constraint in profiles table) ──
export const ROLES = {
  PLATFORM_ADMIN:  'platform_admin',
  SUPER_ADMIN:     'super_admin',
  DEPT_ADMIN:      'dept_admin',
  DOCTOR:          'doctor',
  RECEPTIONIST:    'receptionist',
  PHARMACIST:      'pharmacist',
  NURSE:           'nurse',
  LAB_TECH:        'lab_tech',
  ACCOUNTANT:      'accountant',
  CASHIER:         'cashier',
  FINANCE_MANAGER: 'finance_manager',
  THERAPIST:       'therapist',
  STUDENT:         'student',
  PUBLIC:          'public',
  DIET_STAFF:      'diet_staff',
  MRD_STAFF:       'mrd_staff',
  NURSE_MANAGER:   'nurse_manager',
  TRAINEE_DOCTOR:  'trainee_doctor',
  OFFICE_STAFF:    'office_staff',   // Session 362 (TODO §312): office work only -- no patient, money or clinical access
  STORE_KEEPER:    'store_keeper',   // Session 386c (owner 12 Nov 2026, option A): the GENERAL store keeper -- no pharmacy access, no money; default-deny like office_staff
};

// ── Where each role lands after login ──
export const ROLE_HOME = {
  platform_admin:  'subscription.html',
  super_admin:     'admin.html',
  dept_admin:      'admin.html',
  doctor:          'doctor.html',
  receptionist:    'reception.html',
  pharmacist:      'dispensaryPOS.html',
  nurse:           'nursing.html',
  lab_tech:        'lab.html',
  accountant:      'finance.html',
  cashier:         'finance.html',
  finance_manager: 'finance.html',
  therapist:       'therapist.html',
  student:         'account-settings.html',   // 399d-P (T56, owner 6 Dec 2026): admin.html refused them -> a reload loop; until a student page exists
  public:          'account-settings.html',
  diet_staff:      'palha-diet.html',
  mrd_staff:       'mrd.html',
  nurse_manager:   'nursing-admin.html',
  trainee_doctor:  'doctor.html',
  office_staff:    'office.html',
  store_keeper:    'office.html',   // Session 386c: "the general store is not in AyurXpert yet" (office.js)
};

// ── Roles required to enroll in MFA (CERT-In §4.1 — privileged/sensitive accounts) ──
export const MFA_MANDATORY_ROLES = ['super_admin', 'dept_admin', 'platform_admin', 'finance_manager', 'accountant'];

// ── Pages that do NOT need login ──
export const PUBLIC_PAGES = [
  'login.html',
  'register.html',
  'signup.html',
  'home.html',
  'privacy.html',
  'terms.html',
];

// ── Tenant types (must match CHECK in tenants table) ──
export const TENANT_TYPES = {
  CLINIC:      'clinic',
  HOSPITAL:    'hospital',
  PK_CENTER:   'pk_center',
  DISPENSARY:  'dispensary',
  COLLEGE:     'college',
  PHARMA:      'pharma',
  SUPPLIER:    'supplier',
  DEALER:      'dealer',
  JOURNAL:     'journal',
};

// ── Staff approval statuses ──
export const STAFF_STATUS = {
  PENDING:   'pending_approval',
  APPROVED:  'approved',
  ACTIVE:    'active',
  REJECTED:  'rejected',
  SUSPENDED: 'suspended',
};

// ── Visit types ──
export const VISIT_TYPES = {
  OPD:         'opd',
  IPD:         'ipd',
  TELECONSULT: 'teleconsult',
};

// ── Bill / payment ──
export const BILL_STATUS = {
  PENDING:   'pending',
  PAID:      'paid',
  PARTIAL:   'partial',
  CANCELLED: 'cancelled',
};

export const PAYMENT_METHODS = {
  CASH:   'cash',
  UPI:    'upi',
  CARD:   'card',
  CREDIT: 'credit',
};

// ── sessionStorage keys ──
export const SESSION_KEYS = {
  USER:               'ayurxpert_user',
  PROFILE:            'ayurxpert_profile',
  TENANT:             'ayurxpert_tenant',
  TENANT_ID:          'ayurxpert_tenant_id',
  ROLE:               'ayurxpert_role',
  SECONDARY_ROLE:     'ayurxpert_secondary_role',
  MONITORING_ACCESS:  'ayurxpert_monitoring_access',
  MODULES:            'ayurxpert_modules',
};

// ── Misc ──
export const PAGE_SIZE   = 25;
export const DATE_FORMAT = 'DD/MM/YYYY';

// ── §7h Feature-flag module keys ──────────────────────────────────────────────
export const MODULE_KEYS = {
  OPD:         'opd',
  IPD:         'ipd',
  PHARMACY:    'pharmacy',
  LAB:         'lab',
  PANCHAKARMA: 'panchakarma',
  EMERGENCY:   'emergency',
  NURSING:     'nursing',
  TELECONSULT: 'teleconsult',
  NCISM:       'ncism',
  FINANCE:     'finance',
  HR:          'hr',
  MRD:         'mrd',
  QUALITY:     'quality',
  ABDM:        'abdm',
};

// Default modules per tenant type live on the SERVER (module_defaults table, Session 331); tenants.modules
// holds per-tenant overrides. The browser asks get_my_modules() -- see hasModule() in js/core/auth.js.