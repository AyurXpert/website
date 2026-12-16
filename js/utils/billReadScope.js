// Session 401 (TODO §782, owner 10 Dec 2026): the PAGE COPY of the server's bill-read map (_bill_read_classes in
// sql/session401_bill_read_roles.sql) -- for wording only; the server decides what is read. Primary OR second role.
//   Super Admin, Dept Admin, accountant, finance manager, cashier -> every bill
//   receptionist, MRD                                               -> OPD + IPD bills (no pharmacy bill)
//   nurse; a doctor where the doctor works the front desk           -> OPD bills
//   pharmacist -> pharmacy bills; lab technician -> investigation bills; everyone else -> none
const ALL = ['super_admin', 'dept_admin', 'accountant', 'finance_manager', 'cashier'];
const STAFFED_FRONT_DESK_TYPES = ['hospital', 'teaching_hospital', 'college'];   // the same list as auth.js isReceptionClosedForDoctor

export function billReadScope(profile, tenant) {
  const roles = [profile?.role, profile?.secondary_role].filter(Boolean);
  const has = list => roles.some(r => list.includes(r));
  if (has(ALL)) return 'all';
  if (has(['receptionist', 'mrd_staff'])) return 'opd_ipd';
  if (has(['nurse'])) return 'opd';
  if (has(['doctor']) && tenant?.type && !STAFFED_FRONT_DESK_TYPES.includes(tenant.type)) return 'opd';
  if (has(['pharmacist'])) return 'pharmacy';
  if (has(['lab_tech'])) return 'investigation';
  return 'none';
}

// reception's patient card: what the pending total covers (owner decision 10 Dec 2026, item 2)
export function pendingBalanceLabel(profile, tenant) {
  const s = billReadScope(profile, tenant);
  if (s === 'all') return 'Pending balance (all bills)';
  if (s === 'opd_ipd') return 'Pending OPD / IPD bills';
  if (s === 'opd') return 'Pending OPD bills';
  return 'Pending bills';
}
