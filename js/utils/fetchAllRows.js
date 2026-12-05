// D2a (§745, owner 5 Dec 2026): read EVERY row of a report query, not only the first page.
// The API returns at most "Max rows" rows per request (Supabase default 1,000) and says nothing when it cuts a list:
// reproduced 4 Dec 2026 on the rehearsal stack -- the Monthly Report's visits query returned 1,000 of 3,744 rows, no error.
//
// Usage: pass a function that BUILDS the query (a fresh builder each call; the helper adds the range and a stable order):
//   const { data, error } = await fetchAllRows(() => supabase.from('bills').select('id,final_amount').eq('tenant_id', t).gte(...));
// Returns { data, error } like supabase-js. On any error the rows read so far are NOT returned (a partial total is never shown).
//
// It asks for pages of PAGE rows and stops only when a page comes back EMPTY, so it stays correct even when the server's own
// limit is smaller than PAGE (a short page is not taken as the end). Order: the caller's own order first, then `id` as the
// tie-breaker, so a page boundary never skips or repeats a row.

const PAGE = 1000;
const MAX_ROWS = 100000;   // one report never needs more; beyond this the caller gets an error asking for a shorter period

export async function fetchAllRows(build, { idColumn = 'id' } = {}) {
  if (typeof build !== 'function') return { data: null, error: { message: 'fetchAllRows: a query-building function is required.' } };
  const rows = [];
  for (let from = 0; ; ) {
    const { data, error } = await build().order(idColumn, { ascending: true }).range(from, from + PAGE - 1);
    if (error) return { data: null, error };
    const got = (data || []).length;
    if (got === 0) return { data: rows, error: null };
    for (const r of data) rows.push(r);
    if (rows.length > MAX_ROWS) {
      return { data: null, error: { message: 'This report has too many rows to show at once. Choose a shorter period.' } };
    }
    from += got;
  }
}
