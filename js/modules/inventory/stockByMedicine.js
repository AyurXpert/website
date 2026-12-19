import { todayISTStr } from '../../utils/dateUtils.js';   // A2d 408 (§713 / item 45): the shared IST date helper
// Real batches (Session 331): a medicine can have several inventory rows -- one per batch (opening stock,
// or a batch received through receive_stock()). Screens that list or sell MEDICINES use this to see one
// entry per medicine: total sellable stock and the price of the batch that sells first.
//
// Sellable = not a student (teaching-pharmacy) batch, not expired (expiry before today, IST -- Session 332) and WITH an expiry date
// (Session 406, §814 decision 4) -- the same rule as the server's _pharmacy_plan_stock / _pharmacy_take_stock. Sells first = earliest expiry, then earliest inward date, then id.

const _byFirstOut = (a, b) =>
  (a.expiry_date || '9999-12-31').localeCompare(b.expiry_date || '9999-12-31')
  || (a.inward_date || '9999-12-31').localeCompare(b.inward_date || '9999-12-31')
  || String(a.id).localeCompare(String(b.id));

const _todayIST = () => todayISTStr();   // YYYY-MM-DD

// rows: inventory rows (must include id, medicine_id, stock_quantity, expiry_date, is_student_batch when selected).
// Returns one object per medicine: the first-out sellable batch's columns, with stock_quantity = total sellable
// stock, expired_quantity = stock held in expired batches (never sold), batch_count, batch_ids (sell order),
// only_expired = the only stock left is expired (A2a §814).
export function aggregateByMedicine(rows, today = _todayIST()) {
  const groups = new Map();
  for (const r of rows || []) {
    if (r.is_student_batch) continue;
    const k = r.medicine_id || r.medicine?.id;
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, { sellable: [], expired: [], noexp: [] });
    const g = groups.get(k);
    (!r.expiry_date ? g.noexp : r.expiry_date < today ? g.expired : g.sellable).push(r);   // Session 406: no expiry = not sellable
  }
  const out = [];
  for (const { sellable, expired, noexp } of groups.values()) {
    const list = sellable.length ? sellable.sort(_byFirstOut) : expired.length ? expired.sort(_byFirstOut) : noexp;
    const lead = sellable.find(r => (r.stock_quantity || 0) > 0) || list[0];
    out.push({
      ...lead,
      stock_quantity: sellable.reduce((s, r) => s + (Number(r.stock_quantity) || 0), 0),
      expired_quantity: expired.reduce((s, r) => s + (Number(r.stock_quantity) || 0), 0),
      batch_count: sellable.length,
      batch_ids: sellable.map(r => r.id),
      // A2a §814 (16 Dec 2026): every batch with stock is expired -> the screens say "Expired — not sellable", never a price / OK
      only_expired: !sellable.some(r => (Number(r.stock_quantity) || 0) > 0)
        && (expired.some(r => (Number(r.stock_quantity) || 0) > 0) || noexp.some(r => (Number(r.stock_quantity) || 0) > 0)),
      // Session 406 (§814): the stock that cannot be sold has no expiry date (and none is expired) -> "No expiry — not sellable"
      no_expiry_only: !sellable.some(r => (Number(r.stock_quantity) || 0) > 0) && !expired.some(r => (Number(r.stock_quantity) || 0) > 0)
        && noexp.some(r => (Number(r.stock_quantity) || 0) > 0),
    });
  }
  return out;
}
