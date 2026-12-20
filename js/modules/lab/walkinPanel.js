// Session 363 (TODO §259, owner Q1-Q3, Q8): reception -> 💰 Lab Bills -> "🧪 Lab only (walk-in)". A walk-in patient who comes only for
// tests: the patient (found by phone, picked explicitly -- never guessed; or registered new), the tests from the organisation's
// catalogue, "Referred by" = Self or an outside doctor. "Self" is offered only for tests that allow it (every test except the consent
// tests); a consent test (HIV, HBsAg, Anti-HCV, VDRL by default) needs an outside doctor AND the tick "written consent taken".
// The server decides everything again (create_walkin_lab_order) and refuses an unpriced test. Then the order is collected in the
// Lab Bills list below exactly like any other (the payment gate before the sample is unchanged). A walk-in is NOT an OPD visit.
// DOM nodes + textContent only; no confirm() (an in-page panel).
import { loadLabCatalogue, SECTION_LABELS, SECTION_ORDER } from './catalogue.js';
import { createPatient } from '../patient/patientService.js';
import { safeErrorMessage } from '../../utils/errors.js';
import { uhidOf } from '../../utils/uhid.js';
import { genderLabel } from '../../utils/gender.js';   // Session 371B
import { loadLabPriceBook, bookTest, computeLabBillingLines } from '../billing/labBilling.js';
import { formatINR } from '../../utils/money.js';   // A2d 408 (§853)

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => {
    if (v === null || v === undefined || v === false) return;
    if (k === 'on') Object.entries(v).forEach(([ev, fn]) => e.addEventListener(ev, fn));
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  });
  kids.flat().forEach(c => { if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : String(c)); });
  return e;
}

export function canBookWalkin(profile) {
  const r = [profile?.role, profile?.secondary_role];
  return r.includes('receptionist') || r.includes('cashier') || profile?.role === 'super_admin';
}

// slot: where the panel opens; getPatient(): reception's currently selected patient (or null); onBooked(): reload Lab Bills
// mode: 'search' (default) or 'outside' (owner, 31 Oct 2026: the direct "Outside / non-hospital patient" entry)
export function openWalkinPanel({ supabase, tenantId, slot, getPatient, onBooked, notify, mode = 'search' }) {
  if (slot.childElementCount && slot.dataset.mode === mode) { slot.replaceChildren(); return; }   // the same button toggles the panel
  slot.dataset.mode = mode;
  let patient = getPatient?.() || null;
  let cat = { tests: [] };
  let fees = null;   // the price book; A2d 408 (§853, owner 18 Dec): a test with no price stays tickable with a "No price" badge, Book is refused on the screen
  const unpriced = t => !!fees && !bookTest(fees, t.name)?.fee_id;   // Session 405 (§686): not linked to an active fee
  const chosen = new Set();
  const msg = el('div', { class: 'wk-msg', role: 'alert' });
  const ptBox = el('div', { class: 'wk-pt' });
  const testsBox = el('div', { class: 'wk-tests' });
  const refSelf = el('input', { type: 'radio', name: 'wk-ref', value: 'self', checked: true, on: { change: () => draw() } });
  const refOut = el('input', { type: 'radio', name: 'wk-ref', value: 'outside_doctor', on: { change: () => draw() } });
  const refName = el('input', { type: 'text', maxlength: '100', placeholder: "Referring doctor's name", 'aria-label': 'Referring doctor name' });
  const refReg = el('input', { type: 'text', maxlength: '40', placeholder: 'Reg. No. (optional)', 'aria-label': 'Referring doctor registration number' });
  const outBox = el('div', { class: 'wk-out', hidden: true }, refName, refReg);
  const consent = el('input', { type: 'checkbox', 'aria-label': 'Written consent taken' });
  const consentBox = el('label', { class: 'wk-consent', hidden: true }, consent, el('span', { class: 'wk-consent-text' }));
  const notes = el('input', { type: 'text', maxlength: '500', placeholder: 'Notes for the lab (optional)', 'aria-label': 'Notes' });
  const search = el('input', { type: 'search', placeholder: '🔍 Find a test', 'aria-label': 'Find a test', on: { input: () => draw() } });
  const book = el('button', { type: 'button', class: 'q-edit-btn wk-book', id: 'wk-book', on: { click: () => submit() } }, '🧪 Book lab tests');
  const total = el('div', { class: 'wk-total', id: 'wk-total', role: 'status', 'aria-live': 'polite' });   // A2d 408 (§853): the running estimate
  const close = el('button', { type: 'button', class: 'q-edit-btn', on: { click: () => slot.replaceChildren() } }, 'Close');

  slot.replaceChildren(el('div', { class: 'wk-panel', role: 'region', 'aria-label': 'Lab only walk-in booking' },
    el('div', { class: 'wk-title' }, mode === 'outside' ? '🧾 Outside / non-hospital patient — lab tests only, not an OPD visit' : '🧪 Lab only (walk-in) — not an OPD visit'),
    ptBox,
    el('div', { class: 'wk-ref' }, el('span', { class: 'wk-lbl' }, 'Referred by:'),
      el('label', null, refSelf, ' Self'), el('label', null, refOut, ' Outside doctor'), outBox),
    search, testsBox, consentBox, notes, total, msg, el('div', { class: 'wk-actions' }, book, close)));

  const isSelf = () => refSelf.checked;
  // Owner (31 Oct 2026, rehearsal): SEARCH FIRST -- the hospital's patients by name, UHID or mobile; only when the patient is not found,
  // "+ New walk-in". mode 'outside' (the "Outside / non-hospital patient" button) opens the new-patient details directly.
  // Patient safety: with several matches the receptionist picks one explicitly (never the first).
  let showNew = mode === 'outside';
  let newPhone = '';
  function drawPatient() {
    if (patient) {
      ptBox.replaceChildren(el('div', { class: 'wk-ptline' }, el('strong', null, patient.name), ` · ${uhidOf(patient) || ''} · ${patient.phone || ''}`
        + (patient.age ? ` · ${patient.age} y` : '') + (patient.gender ? ` · ${genderLabel(patient.gender)}` : '')),
        el('button', { type: 'button', class: 'q-edit-btn', on: { click: () => { patient = null; showNew = mode === 'outside'; drawPatient(); } } }, 'Change patient'));
      return;
    }
    if (showNew) {
      ptBox.replaceChildren(newForm(), el('button', { type: 'button', class: 'q-edit-btn wk-link', on: { click: () => { showNew = false; drawPatient(); } } },
        '🔍 Find a hospital patient instead'));
      return;
    }
    const q = el('input', { type: 'search', maxlength: '50', placeholder: 'Name, UHID or mobile', 'aria-label': 'Find the patient by name, UHID or mobile', autocomplete: 'off' });
    const found = el('div', { class: 'wk-found', role: 'status' });
    const run = async () => {
      const v = q.value.trim();
      const digits = v.replace(/\D/g, '');
      let req = supabase.from('patients').select('id, name, phone, age, gender, uhid').eq('tenant_id', tenantId);
      if (/^\+?[\d\s-]+$/.test(v) && digits.length >= 10) req = req.like('phone', `%${digits.slice(-10)}`);   // 371B: last 10 digits
      else if (/[/]/.test(v) || /^ayx/i.test(v)) req = req.ilike('uhid', `%${v.replace(/[%_]/g, '')}%`);
      else if (v.replace(/[^A-Za-z]/g, '').length >= 3) req = req.ilike('name', `%${v.replace(/[%_]/g, '')}%`);
      else { found.replaceChildren(el('div', { class: 'wk-err' }, 'Type at least 3 letters of the name, the UHID, or the 10-digit mobile.')); return; }
      const { data, error } = await req.order('name').limit(20);
      if (error) { found.replaceChildren(el('div', { class: 'wk-err' }, safeErrorMessage(error, 'Could not search patients.'))); return; }
      const rows = data || [];
      const addNew = el('button', { type: 'button', class: 'q-edit-btn wk-new-btn',
        on: { click: () => { showNew = true; newPhone = digits.length >= 10 ? digits.slice(-10) : ''; drawPatient(); } } }, '+ New walk-in');
      found.replaceChildren(
        el('div', { class: 'wk-lbl' }, rows.length ? `${rows.length} patient${rows.length > 1 ? 's' : ''} found — pick one:` : 'Not found in this hospital.'),
        ...rows.map(r => el('button', { type: 'button', class: 'q-edit-btn wk-pick', on: { click: () => { patient = r; drawPatient(); } } },
          `${r.name} · ${uhidOf(r) || ''}${r.age ? ' · ' + r.age + ' y' : ''}${r.phone ? ' · ' + r.phone : ''}`)),
        el('div', { class: 'wk-row' }, rows.length ? el('span', { class: 'wk-lbl' }, 'Not one of these?') : null, addNew));
    };
    q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    const find = el('button', { type: 'button', class: 'q-edit-btn', on: { click: run } }, 'Find');
    ptBox.replaceChildren(el('div', { class: 'wk-lbl' }, 'Patient — find in this hospital first (by name, UHID or mobile):'), el('div', { class: 'wk-row' }, q, find), found);
  }
  function newForm() {
    const name = el('input', { type: 'text', maxlength: '120', placeholder: 'Full name', 'aria-label': 'New patient name' });
    const age = el('input', { type: 'number', min: '0', max: '120', placeholder: 'Age', 'aria-label': 'Age' });
    const sex = el('select', { 'aria-label': 'Sex' }, el('option', { value: '' }, 'Sex'), el('option', { value: 'M' }, 'Male'), el('option', { value: 'F' }, 'Female'), el('option', { value: 'O' }, 'Other'));   // 371B: M / F / O
    const mob = el('input', { type: 'tel', inputmode: 'numeric', maxlength: '10', placeholder: 'Mobile (10 digits)', 'aria-label': 'Mobile' });
    mob.value = newPhone;
    const err = el('div', { class: 'wk-err', role: 'alert' });
    return el('div', { class: 'wk-new' }, el('div', { class: 'wk-lbl' }, mode === 'outside'
        ? 'Outside / non-hospital patient — the details, then the tests below. The payment is collected in the Lab Bills list; then the order goes to the lab.'
        : 'New walk-in — the details:'),
      el('div', { class: 'wk-row' }, name, age, sex, mob, el('button', { type: 'button', class: 'q-edit-btn', on: { click: async () => {
        if (name.value.trim().length < 2) { err.textContent = "Enter the patient's name."; name.focus(); return; }
        // Session 371B (plan session 370 B6 / C4): the server refuses a new patient without age and sex -- asked here first
        const ageN = Number(age.value);
        if (age.value === '' || !Number.isInteger(ageN) || ageN < 0 || ageN > 120) { err.textContent = 'Enter the age (a whole number from 0 to 120).'; age.focus(); return; }
        if (!sex.value) { err.textContent = 'Choose the sex.'; sex.focus(); return; }
        const m = mob.value.replace(/\D/g, '');
        if (!/^[6-9]\d{9}$/.test(m)) { err.textContent = 'Enter the 10-digit mobile (starting 6–9).'; mob.focus(); return; }
        try { patient = await createPatient(name.value, m, tenantId, null, { age: ageN, gender: sex.value }, null, { no_mobile: false }); drawPatient(); }
        catch (e) { err.textContent = safeErrorMessage(e, 'Could not register the patient.'); }
      } } }, 'Register')), err);
  }

  function draw() {
    outBox.hidden = isSelf();
    const q = search.value.trim().toLowerCase();
    const active = cat.tests.filter(t => t.is_active && (!q || t.name.toLowerCase().includes(q) || t.code.toLowerCase().includes(q)));
    // Q1: with "Self" a test that needs a doctor's referral cannot be ticked (and is unticked); a test with no price CAN be ticked (§853)
    cat.tests.forEach(t => { if (isSelf() && (!t.self_referral_allowed || t.consent_required)) chosen.delete(t.id); });
    const bySec = {};
    active.forEach(t => { (bySec[t.section] ||= []).push(t); });
    testsBox.replaceChildren(...SECTION_ORDER.filter(s => bySec[s]).map(s => el('div', { class: 'wk-sec' },
      el('div', { class: 'wk-sec-t' }, SECTION_LABELS[s] || s),
      el('div', { class: 'wk-chips' }, bySec[s].map(t => {
        const needsDoc = !t.self_referral_allowed || t.consent_required;
        const noPrice = unpriced(t);
        const off = isSelf() && needsDoc;
        const price = fees && !noPrice ? Number(bookTest(fees, t.name)?.price) : null;
        return el('label', { class: 'wk-chip' + (off ? ' off' : ''), title: noPrice ? 'No price in the fee master -- ask the admin' : off ? "Needs a doctor's referral" : '' },
          el('input', { type: 'checkbox', value: t.id, checked: chosen.has(t.id), disabled: off, 'data-code': t.code,
            on: { change: e => { e.target.checked ? chosen.add(t.id) : chosen.delete(t.id); draw(); } } }),
          el('span', { class: 'wk-name' }, t.name),
          Number.isFinite(price) ? el('span', { class: 'wk-price' }, formatINR(price)) : null,
          noPrice ? el('span', { class: 'wk-badge np' }, 'No price') : null,
          t.consent_required ? el('span', { class: 'wk-badge' }, 'Consent') : off ? el('span', { class: 'wk-badge' }, "Doctor's referral") : null);
      })))));
    const consentNames = cat.tests.filter(t => chosen.has(t.id) && t.consent_required).map(t => t.name);
    consentBox.hidden = !consentNames.length;
    consentBox.querySelector('.wk-consent-text').textContent = ' Written consent taken from the patient for: ' + consentNames.join(', ');
    book.disabled = !chosen.size;
    drawTotal();
  }

  // A2d 408 (§853): the running estimate above Book -- the item prices from the price book (the billing rule), "+ GST where applicable";
  // the server still fixes the final price when it books. Prices not loaded -> said so, never a false ₹0.
  function chosenNames() { return cat.tests.filter(t => chosen.has(t.id)).map(t => t.name); }
  function drawTotal() {
    const names = chosenNames();
    if (!names.length) { total.replaceChildren(); return; }
    if (!fees) { total.replaceChildren(el('span', { class: 'wk-est' }, 'Estimate'), 'Prices could not be loaded -- the server prices the booking.'); return; }
    const { lines, unmatched } = computeLabBillingLines(new Map(names.map(n => [n, null])), fees);
    const sum = lines.reduce((s, l) => s + (Number(l.price) || 0), 0);
    // A2d 409a (§887, owner 19 Dec 2026): an unpriced test is counted in the tests but not in the rupees -- said, in the doctor's words
    // (doctor.js " · N with no price"), so nobody quotes the sum as the price of every test; §888: one dash, not "--"
    total.replaceChildren(el('span', { class: 'wk-est' }, 'Estimate'),
      `${names.length} test${names.length > 1 ? 's' : ''} · ${formatINR(sum)}` + (unmatched.length ? ` · ${unmatched.length} with no price` : ''),
      el('span', { class: 'wk-gst' }, '+ GST where applicable'),
      unmatched.length ? el('div', { class: 'wk-err' }, `No price set for: ${unmatched.join(', ')} — it cannot be booked until the admin links it to a fee.`) : null);
  }

  async function submit() {
    msg.textContent = '';
    if (!patient) { msg.textContent = 'Choose or register the patient first.'; return; }
    if (!chosen.size) { msg.textContent = 'Tick at least one test.'; return; }
    // A2d 408 (§853): a test with no price is refused HERE, before the server (which refuses it too) -- never billed at ₹0 (330c)
    const noPrice = fees ? cat.tests.filter(t => chosen.has(t.id) && unpriced(t)).map(t => t.name) : [];
    if (noPrice.length) { msg.textContent = `No price set for: ${noPrice.join(', ')}. Untick it, or ask the admin to link it to a fee (fee-admin → 🔗 Lab tests).`; return; }
    book.disabled = true;
    const { data, error } = await supabase.rpc('create_walkin_lab_order', {
      p_patient: patient.id, p_tests: [...chosen], p_referral_type: isSelf() ? 'self' : 'outside_doctor',
      p_referrer_name: isSelf() ? null : refName.value.trim() || null, p_referrer_reg_no: isSelf() ? null : refReg.value.trim() || null,
      p_consent_taken: !consentBox.hidden && consent.checked, p_notes: notes.value.trim() || null });
    book.disabled = false;
    if (error || !data?.lab_order_id) { msg.textContent = safeErrorMessage(error, 'Could not book the tests.'); return; }
    notify?.(`🧪 Booked for ${patient.name} — ₹${Number(data.amount || 0).toFixed(2)}. Collect the payment in the list below, then the lab takes the sample.`, 'success');
    slot.replaceChildren();
    onBooked?.();
  }

  drawPatient();
  testsBox.textContent = 'Loading the test list…';
  Promise.all([loadLabCatalogue(supabase, tenantId, { activeOnly: true }),
    loadLabPriceBook(supabase)]).then(([c, f]) => {
    if (c.error) { testsBox.textContent = safeErrorMessage(c.error, 'Could not load the test list.'); return; }
    cat = c;
    fees = f.error ? null : f;
    if (!cat.tests.length) { testsBox.textContent = 'Your organisation has no lab test catalogue yet -- ask the lab in-charge (lab.html → 📚 Test catalogue).'; return; }
    draw();
  });
}

// the walk-in badge on a lab bill row ("🧪 Lab only · Self" / "· Dr X (outside)")
export function walkinBadgeText(o) {
  if (!o?.walk_in) return '';
  return '🧪 LAB ONLY · ' + (o.referral_type === 'self' ? 'Self' : (o.referred_by_name || 'outside doctor') + ' (outside)');
}
