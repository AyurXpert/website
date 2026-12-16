// Exact rupee amounts (A2a §520, owner decision 20, 16 Dec 2026: "exact ₹ amounts everywhere" -- tables AND tiles).
// Replaces the copied short forms (₹1.2K / ₹3.4L) of finance.js, index-dashboard.js and admin.js. Indian digit grouping
// (₹1,25,000), the sign kept (−₹500 for a net-of-refunds figure), paise only when the amount has them (₹1,250.50), unless
// { paise: 'always' } (₹1,250.00) or { paise: 'never' } (rounded to the rupee).
// Empty / zero = "₹0", exactly as the old helpers; a value that is not a number at all = "—" (never a false ₹0).
export function formatINR(value, { paise = 'auto' } = {}) {
  if (value === null || value === undefined || value === '') return '₹0';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const hasPaise = Math.round(abs * 100) % 100 !== 0;
  const digits = paise === 'always' ? 2 : paise === 'never' ? 0 : (hasPaise ? 2 : 0);
  const txt = abs.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (n < 0 && Number(txt.replace(/,/g, '')) !== 0 ? '−₹' : '₹') + txt;
}
