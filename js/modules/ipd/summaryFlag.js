// Session 409h (§943-W2, owner ruling U3, 25 Dec 2026): ONE rule for the flag "Released without a signed summary" -- an admission released
// before 409h with no signed discharge summary is FLAGGED wherever it is shown, never backfilled (a summary cannot be manufactured after
// the fact; a fabricated one is worse than an absent one). The SERVER decides (ipd_discharge_summary_states, under the caller's RLS); a
// page never guesses. A failed read is shown as "could not load" -- never as "no flag" (the no-false-numbers rule).
import { escapeHtml } from '../../utils/validators.js';

export const RELEASED_WITHOUT_SUMMARY = 'Released without a signed summary';

// -> { flagged: Set(admission ids), failed: boolean } for the RELEASED admissions among `admissions` (status 'discharged')
export async function loadReleasedWithoutSummary(supabase, admissions) {
  const ids = (admissions || []).filter(a => a.status === 'discharged').map(a => a.id);
  const flagged = new Set();
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await supabase.rpc('ipd_discharge_summary_states', { p_admission_ids: ids.slice(i, i + 500) });
    if (error) return { flagged, failed: true, ids: new Set(ids) };
    (data || []).filter(x => x.released_without_summary).forEach(x => flagged.add(x.admission_id));
  }
  return { flagged, failed: false, ids: new Set(ids) };
}

// the tag for one admission (empty when there is nothing to say); `cls` = the page's own badge class
export function releasedWithoutSummaryTag(state, id, cls) {
  if (!state || !state.ids?.has(id)) return '';
  if (state.failed) return ` <span class="${escapeHtml(cls)}">⚠ ${escapeHtml('Summary state could not load')}</span>`;
  if (!state.flagged.has(id)) return '';
  return ` <span class="${escapeHtml(cls)}">⚠ ${escapeHtml(RELEASED_WITHOUT_SUMMARY)}</span>`;
}
