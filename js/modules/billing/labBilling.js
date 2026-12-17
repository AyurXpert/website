// labBilling.js -- Session 295 (follow-up layout phase 4).
//
// Lab-test pricing, moved out of doctor.js unchanged so reception.js can price a
// "before next visit" order at the moment the patient actually pays (a new
// 'investigation' bill dated that day) with exactly the same rules doctor.js uses for
// a today order (panel bundling, label overrides, promo-aware effective price).

export const LAB_PANELS = [
  { label:'CBC',        tests:['Haemoglobin (Hb)','Total Leucocyte Count (TLC)','Differential Leucocyte Count (DLC)','Platelet Count','PCV / Haematocrit'] },
  { label:'LFT',        tests:['SGOT (AST)','SGPT (ALT)','Serum Bilirubin Total','Serum Bilirubin Direct','Alkaline Phosphatase (ALP)','Serum Albumin','Total Protein'] },
  { label:'KFT / RFT',  tests:['Serum Creatinine','Blood Urea','Serum Uric Acid','Serum Sodium','Serum Potassium'] },
  { label:'Lipid Profile', tests:['Total Cholesterol','Triglycerides (TG)','HDL Cholesterol','LDL Cholesterol','VLDL Cholesterol'] },
  { label:'TFT',        tests:['TSH','T3 (Triiodothyronine)','T4 (Thyroxine)'] },
  { label:'Blood Sugar', tests:['Fasting Blood Sugar (FBS)','Post-Prandial Blood Sugar (PPBS)','HbA1c'] },
  { label:'Urine R/M',  tests:['Urine — Albumin (Protein)','Urine — Sugar (Glucose)','Urine — Pus Cells (WBCs)','Urine — RBCs','Urine — pH','Urine — Specific Gravity'] },
];

// Session 124 Step 4 -- explicit panel -> fee_structures label mapping.
// Deliberately NOT automatic string-matching -- verified by hand against the
// real fee-admin.js catalog (Step 1) rather than guessed, since a silent
// mismatch here means a patient gets billed wrong. 'Blood Sugar' is
// deliberately absent: unlike the other 6 panels, no single bundle fee
// exists for it (real labs don't bundle HbA1c with same-day sugar tests) --
// it always decomposes to its 3 individual tests instead.

// Known near-miss label variants between doctor.js's exact order test names
// and fee-admin.js's catalog labels (found during Step 1's cross-check) --
// e.g. "Urine Culture & Sensitivity" (ordered) vs "Culture & Sensitivity"
// (priced) are the same real-world charge, just phrased differently.
// X-Ray/USG variants resolve to the RADIOLOGY category, not lab, since
// that's genuinely where their pricing lives.

// Session 405 (§686, owner decision 11, 16 Dec 2026): the price of a lab test / panel comes from its LINK to a fee (fee_lab_links, approved
// through the fee approval), read from the server's price book (lab_price_book = the same rule as the server's _lab_order_lines). The old
// name rule (the panel-fee and fee-label maps of 362) is gone. A complete panel -> its panel's linked fee; every other test -> its own linked
// fee; a test with no linked active fee -> unmatched (collection blocked, Standing Rule 330c).
export async function loadLabPriceBook(supabase) {
  const { data, error } = await supabase.rpc('lab_price_book');
  if (error) return { error, tests: [], panels: [] };
  return { tests: Array.isArray(data?.tests) ? data.tests : [], panels: Array.isArray(data?.panels) ? data.panels : [] };
}

const _k = v => String(v ?? '').trim().toLowerCase();

// the price-book entry of one catalogue test by name / alias (null = not in the catalogue)
export function bookTest(book, name) {
  const k = _k(name);
  return (book?.tests || []).find(t => _k(t.name) === k) || (book?.tests || []).find(t => (t.aliases || []).some(a => _k(a) === k)) || null;
}

// Turns this order's Map<testName, panelLabel> into priced billing lines from the price book.
export function computeLabBillingLines(labSelected, book) {
  const byPanel = {};
  const individual = [];
  for (const [testName, panelLabel] of labSelected.entries()) {
    if (panelLabel) (byPanel[panelLabel] = byPanel[panelLabel] || []).push(testName);
    else individual.push(testName);
  }
  const lines = [];
  const unmatched = [];
  for (const [panelLabel, taggedTests] of Object.entries(byPanel)) {
    const p = (book?.panels || []).find(x => x.label === panelLabel);
    const members = (p?.tests || []).map(_k);
    const tagged = taggedTests.map(_k);
    const isComplete = p && members.length === tagged.length && new Set(tagged).size === tagged.length && members.every(m => tagged.includes(m));
    if (isComplete && p.fee_id) {
      lines.push({ description: p.fee_label, price: Number(p.price) || 0, gst_percent: Number(p.gst_percent) || 0, fee_structure_id: p.fee_id, tests: [...taggedTests] });
    } else {
      individual.push(...taggedTests);   // not a complete / priced panel: each test on its own
    }
  }
  for (const testName of individual) {
    const t = bookTest(book, testName);
    if (t?.fee_id) lines.push({ description: t.label, price: Number(t.price) || 0, gst_percent: Number(t.gst_percent) || 0, fee_structure_id: t.fee_id, tests: [testName] });
    else unmatched.push(testName);
  }
  return { lines, unmatched };
}

// Session 330c -- a test with no matching fee row must never slip through collection. Before this, reception billed
// only the priced lines, marked the order paid and the lab proceeded, with the unpriced test mentioned only in an alert
// that nothing stored (GST and legacy alike). Now collection is BLOCKED while any test on the order is unpriced: no bill,
// the order stays unpaid. (Urgent -- with a reason, server-logged since session 359 -- is the explicit way to let the lab proceed.) Pure so it is tested
// on its own (docs/handoff/session330c_lab_unpriced_block_tests.mjs).
export function labCollectGate({ lines, unmatched }) {
  const un = (unmatched || []).filter(Boolean);
  if (un.length) {
    return { blocked: true, message: `No price set for: ${un.join(', ')}. Ask the admin to add it in the fee master.` };
  }
  if (!(lines || []).length) {
    return { blocked: true, message: 'No price is set up in Fee Management for these tests, so nothing can be billed. Add the fee, or use 🚨 Urgent (with a reason) to let the lab proceed -- the charge stays owed.' };
  }
  return { blocked: false, message: '' };
}

// The tests of a just-ordered set that have no fee row (used at order time under GST / "next visit", where nothing is billed
// yet, so the doctor learns now, not at the reception desk).
export async function findUnpricedTests({ supabase, labSelected }) {
  const book = await loadLabPriceBook(supabase);
  if (book.error) return { error: book.error, unmatched: [] };
  return { unmatched: computeLabBillingLines(labSelected, book).unmatched };
}

// Rebuilds the Map<testName, panelLabel> computeLabBillingLines() expects from saved
// lab_order_items rows (panel_label is stored per item since Session 124).
export function labItemsToSelection(items) {
  return new Map((items || []).map(i => [i.test_name, i.panel_label || null]));
}

// Session 297 -- an IPD-origin lab order (doctor.html's IPD Orders panel) has no OPD bill to attach to; its charges go to
// ipd_stay_charges, reconciled at discharge. Called from lab.js's saveResults() once the report is released.
// Session 386b-2a (§539): the browser no longer inserts ipd_stay_charges. The page still matches the tests to fees (panels,
// overrides) and sends stage_ipd_lab_charges() the lines -- [{fee_id, tests:[...]}] -- and the tests with no fee; EVERY test of
// the order is in exactly one place. The server checks it, posts one line per fee (a second call doubles nothing) and raises an
// unpriced item + an alert for each test with no price. Returns { charged, already, unpriced } or { error }.
export async function stageIpdLabCharges({ supabase, labOrderId, items }) {
  const book = await loadLabPriceBook(supabase);   // Session 405: the linked prices (the server checks every line against them)
  if (book.error) return { error: book.error };
  const { lines, unmatched } = computeLabBillingLines(labItemsToSelection(items), book);

  // every priced group as its own line: two tests priced by the same fee (e.g. urine and blood culture) are sent as two lines and the
  // server charges that fee ONCE WITH QUANTITY 2 (never once for both -- that would under-bill)
  const unpriced = [...unmatched];
  const p_lines = [];
  for (const l of lines) {
    if (!l.fee_structure_id) { unpriced.push(...(l.tests || [])); continue; }
    p_lines.push({ fee_id: l.fee_structure_id, tests: [...new Set(l.tests || [])] });
  }

  const { data, error } = await supabase.rpc('stage_ipd_lab_charges', {
    p_order: labOrderId, p_lines, p_unpriced: [...new Set(unpriced)],
  });
  if (error) return { error };
  return {
    charged: Number(data?.charged) || 0,
    already: Number(data?.already) || 0,
    unpriced: Array.isArray(data?.unpriced) ? data.unpriced : [],
  };
}

// Session 325 (TODO_LATER.md §95): billDeferredLabOrder() lived here -- it inserted the investigation
// bill and typed its lines from the browser. reception.js now sends the priced fee ids from
// computeLabBillingLines() to create_investigation_bill(), which builds the same bill on the server.
