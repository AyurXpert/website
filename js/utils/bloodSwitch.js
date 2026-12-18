// Session 406 (§269, owner 17 Dec 2026 Q6): the blood bank is one PLATFORM switch (platform_switches 'blood_bank'), OFF until the
// cross-match safety build, changed only by the active platform admin (set_platform_switch, a reason, audited). While it is off the SERVER
// refuses every blood request / bag write and every issue; the page only says so. Any doubt (no answer, an error) = OFF.
let _answer = null;

export function bloodBankOn(supabase) {
  if (!_answer) {
    _answer = Promise.resolve()
      .then(() => supabase.from('platform_switches').select('is_on').eq('key', 'blood_bank').maybeSingle())
      .then(({ data, error }) => !error && data?.is_on === true)
      .catch(() => false);
  }
  return _answer;
}

export const BLOOD_BANK_OFF_TEXT = 'The blood bank is switched off until its cross-match safety update. Earlier records stay readable to the blood bank team; no request, bag, cross-match or issue can be recorded.';
