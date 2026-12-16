// NAMASTE diagnosis names (A2a §840, owner decision 14, 16 Dec 2026): every NAMASTE diagnosis is shown in Devanagari + readable
// English letters with its code, the English meaning small below -- "सन्धिगतवातः · Sandhigata Vata (SP12)" / "Osteoarthritis disorder"
// -- on MRD, the doctor screens, prints and exports. Never the raw transliteration stored in namc_term ("sandhigatavAtaH").
//
// The name is always looked up BY CODE from namaste_codes (a platform table: every signed-in staff member reads it), never taken from
// the label a consultation stored when the code was picked (older rows hold the raw term). Lists group by code, not by label.
//
// Readable letters: from namc_term_diacritical (IAST) when present, else from namc_term (Harvard-Kyoto); diacritics removed
// (ś / ṣ -> sh, ṛ -> ri), a word-final visarga dropped, "(a)" variant markers removed, each "/" alternative capitalised. A compound is
// split only before a closing vata / pitta / kapha when at least four letters come before it ("sandhigatavata" -> "Sandhigata Vata";
// "amavata" stays "Amavata").

const _IAST = [
  [/[śṣ]/g, 'sh'], [/[ṛṝ]/g, 'ri'], [/[ḷḹ]/g, 'li'], [/[āĀ]/g, 'a'], [/[īĪ]/g, 'i'], [/[ūŪ]/g, 'u'], [/[ṅñṇ]/g, 'n'],
  [/[ēĒ]/g, 'e'], [/[ōŌ]/g, 'o'], [/ṭ/g, 't'], [/ḍ/g, 'd'], [/[ṃṁ]/g, 'm'], [/ḥ/g, 'h'], [/[ŚṢ]/g, 'Sh'],
];
// Harvard-Kyoto capitals (namc_term, e.g. "sandhigatavAtaH")
const _HK = [
  [/Sh/g, 'sh'], [/A/g, 'a'], [/I/g, 'i'], [/U/g, 'u'], [/E/g, 'e'], [/O/g, 'o'], [/lRR|lR/g, 'li'], [/RR/g, 'ri'], [/R/g, 'ri'],
  [/B/g, 'bh'], [/K/g, 'kh'], [/P/g, 'ph'], [/C/g, 'ch'], [/[Sz]/g, 'sh'], [/[GJN]/g, 'n'],
  [/T/g, 't'], [/D/g, 'd'], [/M/g, 'm'], [/H/g, 'h'],
];
const _CLOSERS = ['vata', 'pitta', 'kapha'];

function _word(w) {
  let x = w.replace(/h$/, '');                      // a word-final visarga
  for (const c of _CLOSERS) {
    if (x.length >= c.length + 4 && x.endsWith(c)) { x = x.slice(0, -c.length) + ' ' + c; break; }
  }
  return x.split(' ').map(p => p.replace(/[a-z]/, c => c.toUpperCase())).join(' ');
}

// "sandhigatavātaḥ" / "(a) sandhigatavātaḥ" / "nidrānāśaḥ/asvapnaḥ" -> "Sandhigata Vata" / "Nidranasha / Asvapna"
export function namasteReadable(row) {
  if (!row) return '';
  let t = String(row.namc_term_diacritical || '').replace(/\(\s*[a-z]\s*\)/gi, ' ').replace(/\s+/g, ' ').trim();
  if (t) {
    // several variants listed as "(a) x (a) y" -> alternatives
    t = t.split(/\s+(?=\S)/).join('/');
    for (const [re, to] of _IAST) t = t.replace(re, to);
  } else {
    t = String(row.namc_term || '');
    for (const [re, to] of _HK) t = t.replace(re, to);
  }
  t = t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const alts = [...new Set(t.split('/').map(s => s.trim()).filter(Boolean))];
  return alts.map(a => a.split(/[\s-]+/).map(_word).join(' ')).join(' / ');
}

// "SP12(AAE-16)" -> "SP12"; "ED-2.8" -> "ED-2.8"
export function namasteShortCode(code) {
  return String(code || '').split('(')[0].trim();
}

// the English meaning, without the WHO "(TM2)" tag
export function namasteEnglish(row) {
  return String(row?.name_english || '').replace(/\s*\(TM2\)\s*$/i, '').trim();
}

// { deva, readable, code, english, text }; text = the one-line form for CSV / prints / a stored label
export function namasteParts(row, fallbackCode = '') {
  const deva = String(row?.namc_term_devanagari || '').trim();
  const readable = namasteReadable(row);
  const code = namasteShortCode(row?.namc_code || fallbackCode);
  const english = namasteEnglish(row);
  const main = [deva, readable].filter(Boolean).join(' · ');
  return { deva, readable, code, english, text: main ? `${main}${code ? ` (${code})` : ''}` : code };
}

export function namasteLabelText(row, fallbackCode = '') {
  return namasteParts(row, fallbackCode).text;
}

// A DOM node (textContent only): the label on one line, the English meaning small below. `fallback` = what to show when the code is
// not in the table (e.g. a stored label of an older row).
export function namasteLabelNode(row, { fallback = '', code = '', inline = false } = {}) {
  const wrap = document.createElement('span');
  wrap.className = 'namc-label';
  const p = row ? namasteParts(row, code) : null;
  const main = document.createElement('span');
  main.textContent = p ? p.text : (fallback || code || '—');
  wrap.appendChild(main);
  if (p?.english) {
    const sub = document.createElement(inline ? 'span' : 'div');
    sub.className = 'namc-label-en';
    sub.style.cssText = 'font-size:0.85em;color:var(--text-muted,#5B6475)' + (inline ? ';margin-left:6px' : '');
    sub.textContent = p.english;
    wrap.appendChild(sub);
  }
  return wrap;
}

// Look up namaste_codes rows by code, in batches, cached for the page's lifetime. Returns Map(code -> row).
const _cache = new Map();
export async function loadNamasteByCodes(supabase, codes) {
  const want = [...new Set((codes || []).filter(Boolean).map(String))].filter(c => !_cache.has(c));
  for (let i = 0; i < want.length; i += 200) {
    const part = want.slice(i, i + 200);
    const { data, error } = await supabase.from('namaste_codes')
      .select('namc_code, namc_term, namc_term_diacritical, namc_term_devanagari, name_english')
      .in('namc_code', part);
    if (error) throw error;
    for (const r of data || []) _cache.set(r.namc_code, r);
    for (const c of part) if (!_cache.has(c)) _cache.set(c, null);
  }
  const out = new Map();
  for (const c of codes || []) if (c) out.set(String(c), _cache.get(String(c)) || null);
  return out;
}

// For rows that carry a NAMASTE code + the label stored when it was picked (consultation_notes): sets row._namc = { text, english }
// for each, from namaste_codes by code; a code not in the table keeps the stored label (+ code). One batched read. Never throws:
// when the names cannot be read the stored labels are kept (and it returns false).
export async function attachNamasteLabels(supabase, rows, { codeKey = 'diagnosis_namc_code', labelKey = 'diagnosis_namc_label' } = {}) {
  const list = (rows || []).filter(Boolean);
  for (const r of list) {
    const stored = r[labelKey] || '';
    const code = r[codeKey] || '';
    r._namc = stored || code ? { text: stored ? `${stored}${code ? ` (${namasteShortCode(code)})` : ''}` : namasteShortCode(code), english: '' } : null;
  }
  let byCode;
  try { byCode = await loadNamasteByCodes(supabase, list.map(r => r[codeKey])); } catch { return false; }
  for (const r of list) {
    const row = r[codeKey] ? byCode.get(String(r[codeKey])) : null;
    if (row) { const p = namasteParts(row, r[codeKey]); r._namc = { text: p.text, english: p.english }; }
  }
  return true;
}

// The Ayurveda diagnosis to SHOW for a consultation note after attachNamasteLabels(): older notes copied the raw NAMASTE term into
// ayurveda_diagnosis when none was written ("sandhigatavAtaH") -- that copy is shown in its readable form; a diagnosis the doctor
// wrote is shown as written.
export function ayurvedaDiagnosisText(n) {
  if (!n) return '';
  const a = String(n.ayurveda_diagnosis || '').trim();
  const stored = String(n.diagnosis_namc_label || '').trim();
  if (a && stored && a === stored && n._namc?.text) return n._namc.text;
  return a;
}
