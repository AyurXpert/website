// Sanitizes backend errors before showing them to users.
// Raw Supabase/PostgREST error.message can surface constraint names,
// column names, and other schema detail — CERT-In Application Security
// Guidelines §4.13 requires generic user-facing messages, with full
// detail logged server-side/console only, not shown in the UI.
//
// Usage: replace `_alert('error', 'Save failed: ' + error.message)`
// with   `_alert('error', safeErrorMessage(error, 'Save failed. Please try again.'))`
export function safeErrorMessage(error, fallback = 'Something went wrong. Please try again.') {
  console.error(error);

  // Every role-gated RPC in this app (dept_admin_approve_staff, hod_*, request_approval,
  // decide_approval, apply_tenant_migration, etc.) raises this exact "Not authorized"
  // message when the caller's session doesn't carry an admin-equivalent role. The most
  // common real-world cause isn't a permissions bug — it's Supabase Auth's session living
  // in localStorage, shared across every browser tab: opening a staff invite/signup link
  // in a second tab silently swaps the active session for the whole browser, so an
  // already-open admin tab starts sending requests as the newly-logged-in account instead.
  // Naming that directly here (instead of the generic fallback) saves a support round-trip
  // for every admin who hits this while onboarding staff.
  // Session 382 (TODO §359): Supabase Auth's server-side password checks (sign-up, reset, change). With "Prevent use of leaked
  // passwords" ON the refusal is code 'weak_password' with reason 'pwned' (AuthWeakPasswordError.reasons). Plain words, no Auth detail.
  if (error?.code === 'weak_password') {
    const reasons = Array.isArray(error?.reasons) ? error.reasons : [];
    if (reasons.includes('pwned') || /pwned|leaked|breach|known to be weak/i.test(error?.message || '')) {
      return 'This password appears in known data breaches. Please choose a different one.';
    }
    return 'This password is too weak. Please choose a longer password with letters, numbers and symbols.';
  }

  if (error?.code === 'P0001' && error?.message === 'Not authorized') {
    return "You're logged in as a different account in another tab (or your session changed) — log out, log back in as an admin, and try again.";
  }

  // update_tenant_abdm_facility()'s cross-tenant HFR Facility ID conflict guard
  // (Session 158) — the message itself is deliberately written to be safe to show
  // (no schema/constraint names, just the conflicting organisation's name), and
  // actionable: a super_admin needs to know WHY their save was rejected here, not
  // just that it failed.
  if (error?.code === 'P0001' && error?.message?.startsWith('This Facility ID is already registered')) {
    return error.message;
  }

  // Session 379a: the platform screens + the ABDM refusal -- plain, schema-free, written to be shown
  const PLATFORM_MSGS = ['ABDM — coming soon', 'Only an active platform', 'Enter the', 'Enter a 10-digit', 'Choose the', 'Choose on or off', 'The UHID prefix', 'This UHID prefix',
    'Another organisation already uses', 'This email already has', 'The PG seats', 'UG intake and PG', 'Give a reason (5 to', 'This organisation already has', 'This organisation was not created',
    'Organisation not found', 'UG intake'];
  if (['P0001', 'P0002', '22023', '42501'].includes(error?.code) && PLATFORM_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 380a: the approval rules on requisitions and SOP documents -- plain, schema-free, written to be shown
  const APPROVAL_MSGS = ['You cannot approve your own requisition', 'You cannot decide your own document', 'The requester of a requisition', 'The approver of a requisition',
    'The item cannot be changed', 'A requisition cannot', 'A new requisition starts', 'The drafter of a document', 'Choose approve or send back'];
  if (['P0001', '22023'].includes(error?.code) && APPROVAL_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 388s1: the treatment scheduler -- plain, schema-free, written to be shown (the clash message names the therapist / room / couch)
  const SCHED_MSGS = ['That time is already taken', 'Panchakarma consent', 'Only the planning doctor', 'Only a saved plan waiting', 'This care plan has no saved days', 'Shift times are changed through', 'A Panchakarma day cannot be planned before today', 'Therapist not available:', 'Room not available:', 'Reschedule:', 'The Medical Superintendent / Deputy MS decides this request',
    'Give the planned admission date', 'The planned admission date is', 'The course starts before the planned admission date', 'Only the PK in-charge',
    'Only a scheduled session is moved', 'Give a reason (5–300', 'Choose a date today or later', 'A chosen therapist is not', 'That room is not in your organisation',
    'The planning calendar is for', 'The calendar needs the course days', 'The capacity view is for', 'The schedule settings are changed by', 'Unknown setting',
    'A session is marked missed or cancelled only', 'That Droni is not in the chosen room', 'This room is booked by Droni', 'Dronis go only in a',
    'A Droni stays in its room', 'This room has Dronis', 'Not authorized to auto-assign', 'Admission-setting plans are activated when', 'Care plan not found',
    'Session not found', 'Patient not found', 'Not available for this account', 'Nothing to change'];
  if (['P0001', 'P0002', '22023', '42501', '23P01'].includes(error?.code) && SCHED_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 389 SA1b (§693, E4, B1; owner E8): every "not your own request" refusal of every approval flow, and the expired feedback
  // link -- plain, schema-free, shown word for word (a fee refusal names the fee)
  const SA1B_MSGS = ['You cannot decide your own request', 'You cannot decide your own leave', 'You cannot approve or reject a fee you created yourself',
    'You created or submitted this version', 'You cannot decide your own return', 'You cannot decide your own document',
    'You cannot approve your own requisition', 'The person who recorded a goods receipt cannot cancel it', 'This feedback link has expired'];
  if (['P0001', '42501'].includes(error?.code) && SA1B_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 390 T1a-1 (owner T1a-F3, 23 Nov 2026): every treatment-order / care-plan / room / team-size refusal, word for word
  // (complete_consultation's Admission-item refusal is 23514 -- it fell through to the generic text in rehearsal R2)
  const T1A_MSGS = ['The treatment plan has an Admission item', 'A Panchakarma care plan is saved only through', 'A care plan belongs to a consultation',
    'A protocol with recorded treatment cannot be removed', 'A team size is set only on a procedure fee', 'A treatment order is never deleted',
    'A ward-round plan belongs to the admission', 'At most ', 'Choose the care setting', 'Choose who may order from this group',
    'Each protocol needs its name', 'Fee not found', 'Give a reason (5 to 300 characters', 'Give the minimum, usual and maximum number of therapists',
    'Give the visit or the patient', 'Jaloukavacharana is done only in the aseptic', 'Kriya Kalpa is now planned in the doctor',
    'Only a doctor plans Panchakarma treatment', 'Only the Fee committee', 'Patient not found in your organisation', 'Procedure group not found',
    'That admission is not this patient', 'That visit is not this patient', 'The care plan is not in the expected form',
    'The care setting of an active plan never changes', "The children's (Kaumara) room is kept for children", 'The estimate ',
    'The instructions are at most 2000 characters', 'The team size of a fee is changed only through', 'This care plan is ',
    'This plan is already finalized by the consultant', 'Visit not found in your organisation', 'Who may order from a group is changed only',
    'That fee is not an active, approved fee', 'This is a pediatric', 'The latest Growth Record shows', 'Assess the Shuddhi dose tier',
    'Give the planned admission date and the department', 'The planned admission date is before today', 'That department is not in your organisation',
    'The course starts before the planned admission date', 'This admission advice belongs to the Panchakarma care plan',
    'Choose the treatment room -- a session with a time', 'A Panchakarma care plan is never deleted from the browser'];
  // Session 409d (§666 joining by code): every staff-facing refusal of the join-code functions, word for word (generated from the raise texts of
  // sql/session409d_join_codes.sql; internal ones -- the append-only log, the tenant check -- left out)
  const S409D_MSGS = ["Enter the code from your authenticator app first.", "Give a reason (5 to 300 characters, no < or >).", "Invite not found.", "Not signed in.", "Only a pending invite or a completed join can be revoked.", "Only an account blocking a PENDING invite can be removed.", "Only an active Super Admin or Dept Admin can see the joins.", "Only the Super Admin or the Medical Superintendent of this organisation can remove a blocking account.", "Only the platform administrator can issue a code for a first Super Admin.", "Organisation code not found. Please check the code with your admin.", "Please enter your full name.", "Staff member not found.", "The join could not be completed. Please ask for a new code.", "The reset could not be completed. Please ask for a new code.", "There is no account for this invite's address.", "This account belongs to a staff member (or is protected) — it cannot be removed here.", "This account is not active — a reset code cannot be issued.", "This code has already been used.", "This invite link has already been used. Please ask your admin to send a new one if this is a mistake.", "This invite link has expired. Please ask your admin for a new one.", "This invite link is invalid. Please ask your admin to send a new one.", "This invite link is no longer valid. Please ask your admin to send a new one.", "This organisation already has its administrator. Please ask them for an invite.", "This organisation has no pending first Super Admin invite. Make a new link first.", "This person has had 10 codes from an administrator today. Try again tomorrow.", "This person signs in with an email address — they reset their password with \"Forgot password\".", "Too many codes in the last hour. Please wait and try again later, or ask your administrator for a code.", "Too many codes today. Please ask your administrator for a code.", "You cannot reset your own password here.", "You have issued 150 codes today — the daily limit for one administrator. Ask another administrator.", "Your staff profile already exists."];
  if (['P0001', 'P0002', '42501', '22023'].includes(error?.code) && S409D_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 409h (§943-W2, the discharge path): every staff-facing refusal of sql/session409h_discharge_summary.sql, word for word (generated
  // from the migration's raise texts, as 409d's; a text that starts with a value is matched by its longest fixed part). The reach check's
  // first run (26 Dec 2026) found 18 of the 40 replaced by a code -- the MRD saw 'error code 22023' instead of 'not signed yet' (TODO §973).
  const S409H_MSGS = ["A LAMA, transfer or death is recorded only with \"Confirm Exit\" (record_ipd_exit); a normal discharge goes through Order Discharge and Lock Charges.", "A death summary has no take-home medicines. Remove them before signing.", "A discharge summary addendum is a signed record: it cannot be changed or deleted. Add another addendum.", "A record is released only with Release in Medical Records, after the bill is paid. Its release date is set by the server.", "Admission not found.", "An IPD bill is generated only with Generate Bill (the billing function).", "Charges can be locked only after the doctor orders discharge (status is ", "Discharge summary not found in your organisation.", "Give the reason for the addendum (5 to 500 characters, without < or >).", "Invalid status transition: ", "Only Medical Records or the Super Admin can release a record.", "Only a doctor signs a discharge summary -- not a trainee, and not an administrator in that role. A trainee saves the draft for the consultant to sign.", "Only a doctor signs an addendum -- not a trainee, and not an administrator in that role.", "Only the ward nurse, the nurse manager, the Medical Superintendent or the Super Admin can lock the charges.", "Save the discharge summary draft first.", "The addendum must be 5 to 4000 characters, without < or >.", "The discharge summary is written in doctor.html and signed by the doctor; it is not edited here. A correction to a signed summary is a signed addendum.", "The reason must be 5 to 300 characters, without < or >.", "The record is released only after the bill is paid (Lock Charges -> Generate Bill -> payment).", "The signed summary is a ", "The take-home medicines are not dispensed yet (", "The time of death must be during the admission and not in the future.", "This admission cannot be signed off in its present state (", "This combination of fields (", "This discharge summary is already signed. A correction is added as a signed addendum.", "This discharge summary is signed and can no longer be changed. A correction is added as a signed addendum.", "This entry has no organisation.", "This entry is linked to a record that is not in your organisation.", "This exit has no bill yet. Lock the charges and generate the bill before releasing the record.", "This exit's bill is not paid (Rs ", "This record is already released.", "This record is already released. A summary cannot be written after the release; a correction to a signed summary is an addendum.", "This summary is not signed yet -- edit the draft instead; an addendum corrects a SIGNED summary.", "Your role cannot change the diet order.", "Your role cannot initiate a care plan.", "Your role cannot order a discharge or exit."];
  const S409H_PARTS = [" summary cannot be signed yet. Fill in: ", " summary is not signed yet. A doctor signs it in doctor.html (IPD -> the patient -> Discharge summary) before Medical Records releases the record."];
  if (['P0001', 'P0002', '42501', '22023'].includes(error?.code)
      && (S409H_MSGS.some(m => error?.message?.startsWith(m)) || S409H_PARTS.some(m => error?.message?.includes(m)))) {
    return error.message;
  }
  const T1A_PARTS = [' is the aseptic Anushastra unit -- kept for', ': at most ', ': choose the protocol from the list.', ': give the start date.',
    ': that custom protocol is not an approved protocol', ': that protocol is not part of this plan.', ': the days are not in the expected form.',
    ': the side is both eyes / ears, right or left.', ': too many medicine rows.', ': treatment has already been recorded for this protocol', ': unknown protocol.'];
  if (['P0001', 'P0002', '42501', '22023', '23514', '23P01'].includes(error?.code)
      && (T1A_MSGS.some(m => error?.message?.startsWith(m)) || T1A_PARTS.some(m => error?.message?.includes(m)))) {
    return error.message;
  }
  // Session 396 T1b-2: every bay-flow / credit-note refusal, word for word (sql/session396t1b2_bay_flow.sql; generated from the migration's new
  // raise texts by the build -- docs/handoff/session396t1b2_build_report.md)
  const T1B2_MSGS = ["A course has at most 60 sittings -- order a new course.", "A financial credit note cannot be changed or deleted -- issue a new document.", "A pharmacy bill is credited through a pharmacy return.", "A session of this course is in progress -- record it first.", "A sitting of this course is in progress -- record it first.", "A wellness course is paid sitting by sitting (the entire course in advance waits for the accountant's answer on GST on advances).", "Already billed -- it cannot be withdrawn.", "Already sent for billing -- reception has it.", "Already withdrawn.", "An admitted patient's course is changed on the IPD side.", "Choose 1 to 30 dates, each later than the one before, from today to one year ahead.", "Choose 1 to 60 sittings to bill.", "Choose a date range of at most 3 months.", "Choose female, male or either.", "Choose on or off.", "Department procedures (bay flow) are only for Shalya Tantra, Prasuti & Stri Roga and Shalakya Tantra departments.", "Department procedures are switched off for ", "Give a reason (3 to 300 characters, without < or >).", "Give the reason for the credit note (at least 5 characters, without < or >).", "Not sent for billing yet — the bay sends it when the patient is there.", "Nothing is left to pay for this course.", "Nothing is left to pay for this sitting.", "Only reception, the cashier or the accounts team see the procedures sent for billing.", "Only reception, the cashier or the accounts team see this list.", "Only the active Super Admin or the Medical Superintendent sees this setting.", "Only the active Super Admin or the Medical Superintendent switches department procedures on or off.", "Only the nurse, intern or PG posted in this department today, or a doctor of the department, marks a no-show.", "Only the nurse, intern or PG posted in this department today, or a doctor of the department, sends a sitting for billing.", "Only the nurse, intern or PG posted in this department today, or a doctor of the department, withdraws it.", "Only the ordering doctor or a doctor of the department adds sittings.", "Only the ordering doctor, a doctor of the department or the Medical Superintendent stops a course.", "Search with 2 to 60 characters (UHID or name).", "Search with 3 to 60 characters (UHID, name or phone).", "Search with at most 80 characters.", "Sittings are added this way only to a department procedure on the bay flow.", "The new dates come after the course's last planned sitting.", "The payment model of an order is fixed when it is ordered.", "This bill is not finalised -- it cannot be credited.", "This course is already closed.", "This course is closed -- order it again.", "This course is closed.", "This course is stopped by cancelling its order.", "This log cannot be changed or deleted.", "This procedure is not on the bay flow -- it is paid as before.", "This procedure is not on the bay flow.", "This sitting is ", "This sitting is not due yet.", "Unknown filter.", "Unknown reason type.", "Urgent — owed is only for emergency / casualty visits. Collect it at reception first.", "Your role cannot see treatment deposits."];
  const T1B2_PARTS = [" is a department procedure group -- its procedures are always booked sittings in 🩹 Procedures, never offered as today, no booking.", " is done only on an OT table (aseptic) -- move the sitting to the OT.", " is now within the GST time limit -- reject this and issue a GST credit note.", " is only for female patients.", " is only for male patients.", " is performed only by a", " is performed only by a doctor (consultant) of the department.", " is still within the GST time limit -- issue a GST credit note instead.", " was done -- a done sitting is credited only for a billing error (choose the reason type \"Billing error\").", " was refunded by a credit note -- it cannot be done as paid. The doctor orders it again if it is still needed.", ": choose 1 to 60 dates, each later than the one before, from today to one year ahead.", ": chosen dates are for department procedures on the bay flow."];
  if (['P0001', 'P0002', '42501', '22023', '0A000'].includes(error?.code)
      && (T1B2_MSGS.some(m => error?.message?.startsWith(m)) || T1B2_PARTS.some(m => error?.message?.includes(m)))) {
    return error.message;
  }
  // Session 392 T1b: every treatment-money refusal (prices fixed at the order, the deposit, the Start gate, Urgent / waiver, the settlement,
  // the refund and its approval, the one 🩹 Procedures box), word for word (sql/session392t1b_treatment_money.sql)
  const T1B_MSGS = ['A refund request for this account is already waiting', 'A sitting of this course is in progress', 'A treatment refund is decided in Finance',
    'Admission-setting plans are activated when the patient is admitted', 'Approve or reject.', 'Bill a wellness item on its own bill.',
    'Bill one patient', 'Choose 1 to 20 sittings to bill.', 'Choose a procedure from the list (an active, approved procedure fee offered in OPD).',
    'Choose an amount between ₹0 and ₹10,00,000.', 'Choose how it was paid (cash, UPI, card, cheque or NEFT).',
    'Choose the thread-change fee: a Kshara sutra course with more than one sitting needs it.', 'Enter the amount received (more than ₹0',
    'Enter the deposit actually collected.', 'Enter the reference of the ', 'Give the reason for rejecting it', 'Item not found in your organisation.',
    'No price set for: ', 'No refund is due on this account.', 'Not found in your organisation.', 'Not paid: ', 'Nothing has been done on this account',
    'Nothing on this account is paid by a deposit', 'OPD procedures are ordered on today', 'Only a doctor can order an OPD procedure.',
    'Only a doctor, a nurse or a therapist can mark a procedure done.', 'Only a priced item not yet billed can be waived.',
    'Only an active accountant, finance manager or the Super Admin decides a treatment refund.',
    'Only an active receptionist, cashier or the Super Admin can let an unpaid treatment start as urgent.', 'Only an open, unpaid item can start as urgent.',
    'Only the Finance Manager, the Medical Superintendent or the Super Admin can waive a treatment charge.',
    "Only the organisation's active Super Admin can change the treatment refund approval limit.", 'Request not found in your organisation.',
    'Sitting not found in your organisation.', 'The account no longer holds this refund.', 'The first deposit must cover at least the first day: ₹',
    'The note is at most 300 characters', 'The reference is at most 100 characters', 'The thread-change fee is fixed by the doctor',
    'The thread-change fee must be an active, approved fee of the Kshara Sutra group.', 'The treatment item is no longer waiting for a price.',
    'This account has no refund waiting for an approval', 'This is now ordered under 🩹 Procedures.', 'This item is already marked Urgent or waived.',
    'This item is already waived.', 'This plan has no consultation, so it has no treatment account.', 'This plan has no priced treatment days yet',
    'This plan is not awaiting activation', 'This refund (₹', 'This request is already ', 'This sitting is due on ', 'This sitting is ',
    'This treatment account is ', 'Treatment account not found in your organisation.', 'Unknown item.',
    'You asked for this refund -- another decider approves or rejects it.', 'You let this item start as urgent -- another decider waives it.',
    'Your designation does not collect money.', 'Your designation does not settle accounts.', 'A department procedure is recorded from Today',
    "Only clinical or reception staff see the day's procedures."];
  const T1B_PARTS = [' is a department procedure -- choose it as a booked procedure', ' is a wellness item: the deposit does not cover it.',
    ' is already billed or not due.', ' -- it is billed on or after that day.', ' is waived -- nothing to bill.', ' is part of a course: it is paid by the deposit',
    ': 1 to 30 sittings, 1 to 30 days apart.', ' is already ordered for this patient -- stop that order first', ' is still due after the deposit: collect it now',
    ') cannot collect a treatment deposit.', ') cannot settle a treatment account.', ') cannot see treatment accounts.', ') cannot see treatment deposits.'];
  if (['P0001', 'P0002', '42501', '22023', '0A000'].includes(error?.code)
      && (T1B_MSGS.some(m => error?.message?.startsWith(m)) || T1B_PARTS.some(m => error?.message?.includes(m)))) {
    return error.message;
  }
  // Session 391 T1a-2: every department-procedure order / sitting / slot / record refusal, word for word (sql/session391t1a2_*)
  const T1A2_MSGS = ['A Panchakarma order is changed in its care plan.', 'A place is active, under maintenance or inactive.',
    "A procedure is recorded from its scheduled sitting (Today's sittings → Start).", 'A sitting of this order is in progress',
    'Add 1 to 20 procedures.', 'An assistant must be an active nurse, OT technician', 'The assistant must be an active nurse, OT technician', 'Your account cannot list the procedure team.', 'At most 4 assistants.', 'Choose a date.',
    'Choose a department procedure from the list', 'Choose a period of up to 3 months.', 'Choose a start date and 1 to 60 days.',
    'Choose the days of the week (Monday to Sunday)', 'Choose where the sittings are done:', 'Department not found in your organisation.',
    'Details: at most 200 characters', 'Give the place a name (up to 40 characters', 'Give the reason there is no order (10 to 300 characters',
    'Move it to today or later.', 'No free slot on ', 'No free slot: ', 'Nothing to change.', 'One slot is 10 to 240 minutes.',
    'Only an active doctor of the department orders its procedures.', 'Only an active doctor of the department starts its procedure sittings.',
    'Only the Medical Superintendent or the Super Admin reads this list.', 'Only the doctor who recorded it or the head of the department corrects',
    'Only the doctor who started this sitting records it.', 'Only the head of this department, the Medical Superintendent or the Super Admin sets',
    'Only the ordering doctor or the head of the department ', 'Order not found in your organisation.',
    'Procedure slots are set only for the Shalya, Shalakya and Prasuti / Stri Roga departments.', 'Record not found in your organisation.',
    'Record the Kshara sutra application (sitting 1) first.', "Record the patient's consent for ", 'Reschedule it to today or later.',
    'Sitting not found in your organisation.', 'Slots start today or later -- never back-dated.', "That place is not one of this department's",
    'The chaperone must be a female, active staff member', 'The consent, intimate-procedure and usual-course settings of a fee',
    'The follow-up date is today or later.', 'The patient needs a visit today or an admission to record a procedure.',
    'The record is not in the expected form.', 'The sitting of a recorded procedure cannot be changed.', 'The procedure and the patient of an ordered sitting come from the doctor',
    '"Emergency — consent to follow" is only for a procedure', 'Give the reason the consent will follow', 'Write who gave the consent (up to 120',
    'Choose who gave the consent: the patient (Self) or a relative.', "A relative's consent needs a witness",
    'Explain the risks, the alternatives and answer the questions first', 'The slots end after they start',
    'The usual course is 1 to 60 sittings', 'This order is ', 'This procedure needs a female performer or a female chaperone',
    'This record was already corrected', 'This sitting is ', 'This visit has no patient.', 'This visit is cancelled.',
    "This visit's OPD has no department", 'Unknown register.', 'Without an order only the head of the department or the Medical Superintendent',
    'Write what was done (procedure notes).', 'You are an intern / PG scholar: add the procedures to the consultation draft',
    'You are already booked for another sitting at that time', 'A place keeps its kind -- set it inactive and add a new one.', 'The patient is booked for another sitting at this time'];
  const T1A2_PARTS = [' already booked for another sitting at that time', ' is already ordered for this patient -- cancel that order first',
    " is already planned as a treatment order for this patient -- record it from the department's sitting",
    " is ordered only from its own department's OPD.", ' is an OPD charge -- add it in the 🩹 OPD procedures box',
    ' was already added under 🩹 Quick procedures today on this visit', ': 1 to 60 sittings, 1 to 60 days apart.',
    ': choose OPD, day care or admission.', ': choose the side (both, right or left).', ': the first sitting is today or later, within 6 months.',
    ': the side is both, right or left.', ' entry is never deleted -- skip, cancel or correct it with a reason.',
    ' is a department procedure group -- its procedures are always booked sittings in 🩹 Procedures'];   // Session 396 T1b-2 (§711): the old box names removed
  if (['P0001', 'P0002', '42501', '22023', '23514', '23P01'].includes(error?.code)
      && (T1A2_MSGS.some(m => error?.message?.startsWith(m)) || T1A2_PARTS.some(m => error?.message?.includes(m)))) {
    return error.message;
  }
  // S1-F22: the session table's own room-overlap rule (from before S1) reached by a direct write -- the same plain words
  if (error?.code === '23P01' && /pk_sessions_room_overlap_excl/.test(error?.message || '')) {
    return 'That time is already taken: the room is booked then.';
  }

  // Session 306 statutory-register guards (sql/session306_statutory_registers_lockdown.sql) —
  // plain, schema-free messages written to be shown to staff as-is.
  const REGISTER_MSGS = ['NDPS balance', 'An NDPS entry', 'An opening balance', 'Quantity must',
    'A correction', 'The entry being corrected', 'Register entries cannot', 'These minutes are final',
    'MLC details', 'This imaging report has been released', 'Exit time is already', 'This incident is closed',
    'A disposal entry'];
  if (error?.code === 'P0001' && REGISTER_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 310 money-tables RPCs (sql/session310_partd_money_tables2_lockdown.sql) —
  // redeem_patient_package / cancel_patient_package / void_expense_record. Same as the
  // register guards above: plain, schema-free, written to be shown to staff as-is — the
  // specific reason (over-limit vs. wrong role vs. already voided) matters to what the
  // staff member does next, so the generic fallback would actively hide useful information.
  const PACKAGE_EXPENSE_MSGS = ['Your role cannot redeem', 'Your role cannot void',
    'This package is', 'This package has no sessions remaining', 'Package not found',
    'Only an active package', 'Give a reason for cancelling', 'Give a reason for voiding',
    'This expense is already voided', 'Expense record not found', 'Only super_admin or dept_admin can cancel'];
  if ((error?.code === 'P0001' || error?.code === '22023' || error?.code === '42501' || error?.code === 'P0002')
      && PACKAGE_EXPENSE_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 311/312 IPD insurance RPCs (sql/session311_ipd_insurance_phase1.sql,
  // sql/session312_ipd_insurance_fixes.sql) -- same reasoning as the two blocks above: plain,
  // schema-free, staff-actionable messages. Found missing live (Session 312): a double-submit's
  // second call correctly hit "There is no pending pre-authorization request on this case." but
  // it wasn't allowlisted, so it silently became the generic fallback text and the real reason
  // was never seen -- masked the actual duplicate-click bug during testing.
  const INSURANCE_MSGS = ['A payer type must be chosen', 'Invalid payer type', 'A valid advance amount',
    'Advance amount cannot be negative', 'Advance payment mode is required', 'Cashless or reimbursement',
    'This patient already has an open IPD admission', 'Admission advice record not found',
    'This admission advice has already been', "Not authorized to change an admission's payer",
    'A reason (at least 5 characters)', 'Admission not found', 'This admission is already discharged',
    'Payer is already', 'Insurance case not found', 'This case is closed',
    'A pre-authorization request is already', 'A valid pre-authorization amount',
    "The insurer's reference number is required", "The insurer's approval/rejection document is required",
    'A rejection reason is required', 'A valid approved amount is required',
    'There is no pending pre-authorization', 'A valid enhancement amount',
    'An enhancement can only be requested', 'This enhancement has already been decided',
    'Enhancement request not found', 'Non-payable amount cannot be negative',
    'Final approval for a cashless case', 'Decision status must be approved or rejected',
    'An enhancement request is already pending'];
  // Session 316 fix: several of these RPCs' own role checks (e.g. "Not authorized to change
  // an admission's payer") raise with ERRCODE 42501, not the default P0001 -- this condition
  // only ever checked P0001, so every 42501 message here was silently falling through to the
  // generic fallback text since Session 311. Widened to match PACKAGE_EXPENSE_MSGS's own
  // broader pattern above, which already got this right.
  if ((error?.code === 'P0001' || error?.code === '42501')
      && INSURANCE_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 316 ipd_admissions write guard (sql/session316_ipd_admissions_write_guard.sql) +
  // the pre-existing lock_ipd_charges() (Session 305e). Same reasoning again -- plain,
  // schema-free messages naming exactly which field-group or role check failed.
  const IPD_WRITE_GUARD_MSGS = ['Only super_admin can force a status change', 'Invalid status:',
    'Invalid status transition', 'Your role cannot order a discharge or exit',
    'Your role cannot generate an IPD bill', 'Your role cannot release the final discharge record',
    'Your role cannot edit the discharge summary', 'Your role cannot initiate a care plan',
    'Your role cannot change the diet order', 'This combination of fields',
    'Your role cannot lock IPD charges', 'Charges can be locked only after', 'Admission not found'];
  // 42501 (role checks + the trigger's own messages), 22023 and P0002 (lock_ipd_charges'
  // pre-existing explicit codes) -- not just P0001.
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && IPD_WRITE_GUARD_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 378a (§58, §432): the doctor's Escalate to Emergency + an account that is not active, whatever the page
  const ACCESS_378A_MSGS = ['Your account is not active', 'In this organisation doctors do not hold a cash shift', 'You cannot escalate this visit', 'This visit is not in your organisation', 'This OPD is not in your organisation',
    'That is not the Emergency OPD', 'This visit is already closed', 'Give the reason for the escalation'];
  if (['42501', '22023'].includes(error?.code) && ACCESS_378A_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 386e (security build): the refusals of the clinical-register / staff-record / prescription-line / teleconsultation guards and the
  // platform switch -- plain, schema-free sentences written for staff (sql/session386e_security_build.sql)
  const MSGS_386E = ['Your role cannot record ', 'Your role cannot change ', 'This field cannot be changed on ', 'This record belongs to another organisation.',
    'Choose a patient of this organisation.', "That visit is not this patient's visit in this organisation.", 'That OPD is not of this organisation.',
    'That staff member is not of this organisation.', 'That department is not of this organisation.', 'That programme is not of this organisation.',
    'That admission is not of this organisation.', 'Only the Super Admin or the Medical Superintendent can ', 'Choose a staff member of this organisation.',
    'You cannot record or change your own credentials.', 'A credential row stays with its staff member.', 'A saved health check-up cannot be changed.',
    'A medicine can be added only to a prescription you saved', 'A saved prescription line cannot be changed', 'Teleconsultation is switched off for the pilot',
    'A meeting link cannot be added', 'The Teleconsultation fee cannot be billed', 'Only an active platform administrator can change a platform switch.',
    'Unknown platform switch.'];
  if (['42501', '22023', 'P0002'].includes(error?.code) && (MSGS_386E.some(m => error?.message?.startsWith(m))
      || /^A saved .{3,60} cannot be changed\. Record a new one to correct it\.$/.test(error?.message || ''))) {
    return error.message;
  }

  // Session 384 (TODO §490 / §491 / §492): the profiles guard, an unfinished sign-in (MFA code), the MFA reset rules, a patient name with markup
  const S384_MSGS = ['Finish signing in: enter the code', 'Enter the code from your authenticator app first', 'Platform administrator access is set by AyurXpert only',
    'An account cannot be moved to another organisation', 'On your own profile you can change only your personal details', 'Only monitoring access, the department scope',
    'A second role is given through HR', 'Only the Super Admin can reset another person', 'You cannot reset your own two-factor sign-in', 'Give a reason (5 to 300 characters'];
  if (['42501', '22023'].includes(error?.code) && S384_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 385a (TODO §493-§500, §512): sign-off, server-made bills, insurance amounts, stay charges, clinical records, approvals,
  // the feedback form -- plain, schema-free, written to be shown
  const S385A_MSGS = ['You can sign only under your own name', 'Only a consultant can finalise this', 'A saved prescription cannot be changed here',
    'A saved consultation note cannot be changed here', 'Bills are created only by the billing functions', 'Bill lines are added only by the billing functions',
    'An IPD bill is generated only with Generate Bill', 'The payer of a bill cannot be changed here', 'A self-pay bill has no insurance amounts',
    'The approved amount must be between 0', 'The quantity must be more than 0', 'The price cannot be negative', 'That fee is not an active fee',
    'Only a consultant or a PG scholar can mark an allergy resolved', 'A saved record cannot be edited', 'Your role cannot record ',
    'This record belongs to another organisation', 'Choose a patient of this organisation', 'That visit is not this patient', 'That admission is not this patient',
    'This request type is sent through its own screen', 'The request names ', 'The bill of this request is not', 'This admission has no bed recorded',
    'A bill discount is not available on this (non-GST) bill', 'No room rate configured for bed type', 'The bill can be generated only after charges are locked',
    'This feedback link has expired', 'Please keep the comment under 1000 characters', 'Feedback already submitted', 'Unknown payer type'];
  if (['P0001', '42501', '22023'].includes(error?.code) && (S385A_MSGS.some(m => error?.message?.startsWith(m))
      || /^The organisation's [a-z_]+ is managed by the AyurXpert platform/.test(error?.message || ''))) {
    return error.message;
  }
  // Session 386a (TODO §538): PK session charges posted by the server, unpriced items, the lock / bill waiting for them -- plain, schema-free
  const S386A_MSGS = ['Panchakarma session charges are added by the server', 'Mark these Panchakarma sessions completed or skipped', 'No price set for: ',
    'Only the accountant, the finance manager, the Medical Superintendent', 'Item not found', 'This item is already resolved',
    'The bill for this admission is already made', 'The reason must be at most 300 characters', 'Give a reason for cancelling this item',
    'That fee is not an active procedure fee', 'The session is no longer completed', 'Give a reason for cancelling this charge',
    'A PK session can be started or completed only on or after', 'Only the ordering doctor, the Medical Superintendent', 'Pick today or a later date for the',
    'That slot is not free on', 'PK session not found in your organisation', 'Only a scheduled or running session can be skipped',
    'PK sessions are updated by their therapist'];
  if (['P0002', '42501', '22023'].includes(error?.code) && S386A_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 386b-1 (TODO §547 / §548 / §545): who may change an IPD charge, after-lock requests, the PK therapy from the list -- plain, schema-free
  const S386B1_MSGS = ['Charges are locked — ask for the cancellation', 'Only the ward nurse, the nurse manager, the Medical Superintendent',
    'This charge was added by the server', 'Only billing staff (receptionist, cashier', 'A request is needed only after the charges are locked',
    'Give a reason (5 to 300 characters', 'A cancellation of this charge is already waiting', 'Enter a description (2 to 200 characters',
    'The quantity must be more than 0 (at most', 'The price must be more than 0 (at most', 'Only the accountant, the finance manager, the Medical Superintendent or the Super Admin can decide',
    'Request not found', 'This request is already decided', 'You cannot decide your own request', 'The note must be at most 300 characters',
    'Give the reason for rejecting', 'The admission is no longer at "charges locked"', 'The charge is no longer open', 'A charge request is waiting for a decision',
    'An IPD charge request is decided in IPD', 'Choose the therapy from the Panchakarma list', 'The therapy of a session is chosen when it is scheduled',
    'Charge not found', 'Admission not found', 'This charge is ', 'Choose approve or reject'];
  if (['P0002', '42501', '22023'].includes(error?.code) && S386B1_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 386b-2a (§539 / §540 / Q7 / Q17 / D5): lab, imaging and procedure charges posted by the server; the fee on the form;
  // who completes a study; sessions created as scheduled -- plain, schema-free, shown word for word
  const S386B2A_MSGS = ['Lab, imaging and procedure charges are added by the server', 'The admission or the fee is not of this organisation',
    "This record's admission is not of this organisation", 'That fee is not an active ', 'That thread-change fee is not an active',
    'The fee can no longer be changed here', 'The thread-change fee is chosen once', 'Create the session as scheduled',
    "That Major OT case is not this patient's", 'This operation is recorded in Major OT', 'Only the lab / radiology staff mark a study',
    'Only the lab staff can stage lab charges', 'Lab order not found', 'This lab order is not for an admitted patient',
    'Release the report first', "This order's admission is not of this organisation", 'The lab charge lines are not in the expected form',
    'Each charge line needs a fee and its tests', 'The same fee is sent twice for this order', 'Every test of the order must be charged once',
    'The lab order is no longer completed', 'This fee is already charged on this lab order', 'The record is no longer completed',
    'Only the accountant, the finance manager, the Medical Superintendent or the Super Admin can change this fee', 'Unknown record',
    'Record not found', 'This record has no price yet', 'The charges are locked or billed', 'An unpriced item cannot be deleted',
    'This unpriced item is already resolved', 'Only the resolution of an unpriced item can be recorded',
    'Your designation does not choose fees', 'A thread change uses the thread-change fee', 'The Major OT case of a completed procedure',
    'Choose the Major OT case of the same day', 'A study already performed or completed cannot', 'This lab order belongs to another patient',
    'The lab stages these charges when it releases', 'A Sonologist reports ultrasound studies only',
    "Give the doctor's clearance first"];   // rehearsal fix 3 (owner, 13 Nov 2026): Kriya Kalpa completed only after the clearance
  if (['P0002', '42501', '22023'].includes(error?.code) && S386B2A_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 386b-2c (N4 / N5 / §585 / D3 / D6): the release rules, numeric results, the released-report search, the equipment register --
  // plain, schema-free, shown word for word
  const S386B2C_MSGS = ['Enter the findings or the impression before releasing the report',
    'Only a Sonologist or a Radiologist (role Doctor) releases an ultrasound report', 'Only the lab / radiology staff release an imaging report',
    'Not a number: ', 'Only the staff of the lab page can search released reports', 'Choose Pathology or Imaging', 'Unknown study type',
    'The search text is too long', 'The "from" date is after the "to" date', 'Choose at most one year',
    "That equipment is not in this organisation's register",
    'The study type cannot be changed once the study is performed', 'The outside-report setting cannot be changed once the study is performed'];
  if (['23514', '42501', '22023'].includes(error?.code) && S386B2C_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 386b-2b (M1, §564 / §561 / D6): who asks after the lock, the reason type, the query, Change fee from a bill line -- plain, schema-free
  const S386B2B_MSGS = ['Only the ward in-charge, the accountant, the finance manager, the Medical Superintendent or the Super Admin can ask',
    'Choose the reason type you may give', 'Only reception or the cashier sends a charge query',
    'A query is sent only while the charges are locked', 'Write the query (5 to 300 characters', 'This organisation has no active ward in-charge',
    'Only a procedure or imaging line posted by the server', 'The record of this line was not found', 'Charge not found', 'Admission not found',
    'A request is needed only after the charges are locked', 'This charge is ', 'Give a reason (5 to 300 characters',
    'A cancellation of this charge is already waiting', 'Enter a description (2 to 200 characters', 'The quantity must be more than 0',
    'The price must be more than 0', 'Choose an active, approved fee of this organisation'];
  if (['P0002', '42501', '22023'].includes(error?.code) && S386B2B_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 386b-2b M2 (§596): procedure groups, the Fee committee, import, auto-classify, "Not in list" -- plain, schema-free
  const S386B2B2_MSGS = ['Nothing was changed: ', 'Choose the procedure from the list. "Not in list" is switched off', '"Not in list" is switched off', "Only the organisation's active Super Admin can switch", 'Choose on or off', 'Only the accountant, the finance manager, the Medical Superintendent or the Super Admin can change who a bill', 'A physiotherapy session dated after today', 'Only a Physiotherapist, the Medical Superintendent', "A fee's group is added or removed", 'A procedure group is never deleted',
    "A procedure group's organisation", 'A request to add a procedure is decided in Fee Structure', 'A request to add this procedure is already waiting',
    'A standard procedure group', 'A ticked proposal', 'At most 500 rows per import', 'Choose active or not', 'Choose approve or reject',
    "Choose at least one register where this section's procedures appear", 'Choose the department of this section', 'Give the procedure a name',
    "Give the procedure's name", 'Give the reason for deactivating this section', 'Give the reason for rejecting', 'Give the section a name',
    'Only the Fee committee', 'Only the doctor, nurse or therapist who records the procedure', "Only the organisation's active Super Admin",
    'Procedure group not found', 'Request not found', 'That department is not of this organisation', 'That procedure group is not shown on this register',
    'The AYUSH code', 'The Register is replaced by procedure groups', 'The details must be at most 200 characters',
    'The fee and the group must be a procedure fee', 'The file has ', 'The note must be at most 300 characters',
    'The procedure group of this request is no longer active', 'This procedure is already in the fee list', 'This record already has its procedure',
    'This request is already decided', 'This section is not active', 'Tick 1 to ', 'Unknown record', 'You cannot decide your own request'];
  if (['P0002', '42501', '22023'].includes(error?.code) && S386B2B2_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 386f (for 386-TIA, owner 19 Nov 2026): an ID that is not of the caller's organisation / a row with no organisation --
  // plain, schema-free, shown word for word (the server raises them with 42501; harmless before 386-TIA is applied)
  const S386TIA_MSGS = ['This entry is linked to a record that is not in your organisation.', 'This entry has no organisation.'];
  if (error?.code === '42501' && S386TIA_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 386c (owner 4a): the MRP rule -- plain, schema-free
  const S386C_MSGS = ['The MRP is changed with "Change MRP"', 'Only the Chief Pharmacist, an accountant or the finance manager can change an MRP',
    'That stock row is not in this organisation', 'Enter the new MRP in rupees', 'The MRP is already', 'Give the reason for the new MRP'];
  if (['42501', '22023'].includes(error?.code) && S386C_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 386d-1 (§602): OPD procedure orders, their bill, the "offered in OPD" switch -- plain, schema-free, shown word for word
  const S386D1_MSGS = ['Only a doctor can order an OPD procedure', 'Visit not found', 'This visit is cancelled', "OPD procedures are ordered on today's visit",
    'A teleconsultation has no procedure', 'This visit has no patient', 'Choose a procedure from the list', 'That procedure is not offered in OPD',
    'Details: at most 200 characters', 'Order not found', 'This order is already cancelled', 'This order is billed', 'This order is cancelled',
    'Give a reason (5 to 300 characters', 'Only the doctor who ordered it, the Medical Superintendent', 'This procedure is already done',
    'This procedure is already marked done', 'Only a doctor, a nurse or a therapist can mark', 'Unknown payment mode', 'Enter the UPI / card transaction reference',
    'Choose 1 to 20 procedure orders', 'Bill the orders of one visit at a time', 'Could not find the patient for this order',
    'Only the Fee committee', 'Say whether the group is offered in OPD', 'Procedure group not found', 'This section is deactivated',
    'Nothing to change: this group', 'The OPD procedure order is no longer open', 'That fee is not an active, approved procedure fee',
    'In this organisation patients are registered and billed at Reception', 'Fee not found', 'Only an active Super Admin can deactivate a fee',
    'Only an active fee can be deactivated'];
  if (['P0001', 'P0002', '42501', '22023'].includes(error?.code) && (S386D1_MSGS.some(m => error?.message?.startsWith(m))
      || /^"[^"<>]{1,200}" is (cancelled|already billed)\.$/.test(error?.message || '')
      || /^Your role \([a-z_]+\) cannot collect OPD procedure charges\.$/.test(error?.message || ''))) {
    return error.message;
  }
  if (error?.code === '23514' && error?.message?.includes('patients_name_no_markup_chk')) {
    return 'A patient name cannot contain < or >.';
  }

  // Session 324 OPD payment collection + paid-bill stop-gap (sql/session324_opd_payments.sql).
  // Plain, staff-actionable reasons (wrong mode, missing UPI reference, already paid...).
  const OPD_PAYMENT_MSGS = ['This bill is already marked paid', 'This bill is ', 'Only OPD and investigation bills',
    'Insurance / scheme bills', 'Choose a payment mode', 'Enter the UPI / card', 'This bill has no patient',
    'OPD receipt', 'Your role (', 'This record belongs to another organisation', 'Your account is not active'];
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && OPD_PAYMENT_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 323 GST OPD / investigation billing (sql/session323_gst_stage2.sql) + the shared
  // GST engine messages it surfaces (Accounts-review block, discount bound). Same reasoning:
  // the reason decides what reception does next (fix the fee master, pick another package...).
  const OPD_GST_MSGS = ['In this organisation patients are registered', 'This organisation bills', 'Unknown payment status', 'Unknown payment mode',
    'Unknown payer type', 'Give a reason for the discount', 'This visit already has an OPD bill',
    'This visit was deleted', 'This package does not belong', 'Add at least one charge', 'Line ',
    'The bill discount', 'This bill cannot be finalised', 'IPD investigations are charged',
    'This order is still awaiting', 'This test was done outside', "This order's charge has already",
    'Could not find the patient for this order', 'Your role (', 'This record belongs to another organisation',
    'Your account is not active', 'Tax settings are missing', 'No registration / consultation fee',
    // Session 325 (legacy server pricing) + controlled discount (TODO §98)
    'OPD visit and investigation bills are created only', 'Charges are added to a visit', 'GST bills are created only',
    'Lines of a GST bill', 'Charges cannot be added', 'Only OPD', 'The discount cannot', 'Your role may give',
    'Insurance / scheme bills take no discount', 'The same kind of charge', 'A visit bill takes', 'This bill is already marked paid',
    // Session 327 (receipts at the counter)
    'Choose Cash, UPI or Card', 'Enter the UPI / card transaction reference',
    // Session 328 (Visits & Bills search, print audit)
    'The date range', 'Type at least', 'The end date', 'Document not found', 'Unknown document type', 'You can print only',
    // Session 329 (shift close & cash handover)
    'Nothing to close', 'Enter the cash counted', 'The counted cash differs', 'The denomination count', 'A denomination count',
    'Unknown denomination', 'Note counts', 'The shift totals changed', 'Closing on behalf', 'Only a dept_admin', 'That user belongs',
    'You cannot acknowledge', 'Your role cannot', 'Handover not found', 'A remark', 'Decision must be', 'Unknown scope', 'Unknown status',
    'Receipt ', 'Handover HO/'];
  // Session 337 professional identity on bills (sql/session337_professional_identity_credentials.sql):
  // My Profile submission, HR -> Credentials verify / reject / correct, organisation licence.
  const CREDENTIAL_MSGS = ['Not signed in.', 'Your staff profile was not found', 'Only clinical, nursing',
    'Registration No. is too long', 'Issuing council / board is too long', 'Qualification is too long', 'Licence no. is too long',
    'Enter the Registration No.', 'These details are already verified', 'Only a Super Admin or Dept. Admin can',
    'Submission not found', 'This submission was already', 'You cannot verify or reject your own',
    'Give the reason for rejecting', 'Reason is too long', 'Staff member not found in your organisation',
    'You cannot correct your own', 'A registration is recorded only', 'Give the reason for the correction',
    'Nothing to change', 'Nothing on file to verify', "Only a Super Admin can change the organisation", 'Organisation not found',
    'Registration No., council and qualification are changed', 'The drug / pharmacy licence no. is changed'];
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && CREDENTIAL_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 338: HPR ID in the credential flow, medical certificates, prescription print / reprint.
  const DOC_IDENTITY_MSGS = ['HPR ID must be exactly 14 digits', 'Registration No., council, qualification and HPR ID are changed',
    'Only a doctor can issue a medical certificate', 'Patient not found', 'Visit not found for this patient',
    'Choose the certificate type', 'Choose the advice', 'The rest end date is before', 'Write the advice in Remarks',
    'Diagnosis or remarks are too long', 'Your role cannot print prescriptions', 'Your role cannot view or print medical certificates', 'This prescription was deleted',
    'This prescription is not finalised yet', 'Too many visits at once', 'Your account is not active', 'Document not found'];
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && DOC_IDENTITY_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 339: platform-admin medicine catalogue + the "withdrawn medicine" guard on new prescription lines / receipts.
  const CATALOGUE_MSGS = ['Only the AyurXpert platform administrator', 'Enter the medicine name', 'Choose the form', 'Enter the pack / unit',
    'Unknown form', 'HSN must be', 'The default GST rate', 'This medicine is already', 'Medicine not found', 'Say whether the medicine',
    'Give the reason for deactivating', 'Reason is too long', 'Name is too long', 'Strength is too long', 'Pack / unit is too long',
    'Manufacturer is too long', 'Category is too long', 'Unknown status filter',
    // Session 340: each organisation's own medicine list
    'Only the pharmacy team or an administrator can add a medicine', 'Only an administrator or the pharmacy in-charge',
    'This medicine is already in your list', 'That medicine is not in this organisation', 'A medicine always belongs',
    'Brand is too long', 'Sign in again', 'Your account is not active',
    // Session 340b: a form, once set, cannot be cleared
    'The form cannot be cleared'];
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && (CATALOGUE_MSGS.some(m => error?.message?.startsWith(m))
          || /^".{1,200}" has been withdrawn from the AyurXpert medicine catalogue/.test(error?.message || ''))) {
    return error.message;
  }

  // Session 344a/b pharmacy returns (preview / request / decide_pharmacy_return, the return slip) -- plain, schema-free
  // messages written to be shown to staff as-is: the reason (GST bill, role, own request, window, missing witness / UPI
  // reference ...) is what the person at the counter must act on.
  const PHARMACY_RETURN_MSGS = ['GST pharmacy returns wait for credit-note rules', 'Your role (', 'Your account is not active',
    'This organisation does not have the pharmacy module', 'Bill not found in this organisation', 'This is not a pharmacy bill',
    'The lines to return are not in the expected form', 'This return is not waiting to be completed',
    'The bill changed since this return was requested', 'Enter the UPI / card refund transaction reference',
    'Opened, damaged or expired medicines go to the disposal register', 'The batch of "', 'Choose the bill',
    'Give the reason for the return', 'Say whether this is a customer return', 'Choose at least one medicine to return',
    'A cashier can return only counter-sale bills', 'This pharmacy does not accept customer returns', 'Refund by cash, UPI or card only',
    'Refund in the original payment mode', 'Give the reason for refunding a ', 'Enter the name of the witness for the disposal',
    'Return not found in this organisation', 'This return was already ', 'You cannot decide your own return',
    'Choose approve or reject', 'This bill has an NDPS or Schedule H1 medicine', 'Returns are accepted only within',
    'A selected line is not on this bill', 'The same bill line is selected twice', 'Line '];
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && PHARMACY_RETURN_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 345b medicine tax (HSN / profile) requests and their decisions through decide_approval -- plain, staff-actionable
  const ITEM_TAX_MSGS = ['Only an administrator or the accounts team can change an item', 'At most 500 medicines in one request',
    'Choose at least one medicine', 'The HSN is changed with', 'A new medicine gets the organisation', 'An HSN code is 4, 6 or 8 digits',
    'Only this organisation\'s Super Admin can change the default HSN', 'Give the reason for rejecting', 'This tax change request is not pending',
    'You cannot decide your own request', 'Not authorized to decide this request', 'Request already decided', 'Choose approve or reject'];
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && ITEM_TAX_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 345c / 345c2a: the Tax & Invoicing card (IP-medicines choice, default profiles, declaration, pharmacy go-live) --
  // the server's own plain messages, safe to show as they are
  const TAX_SETTINGS_MSGS = ['Only an administrator or the accounts team can', 'Choose EXEMPT or CHARGEABLE', 'The effective date',
    'Choose the exempt goods profile', 'A fallback profile applies only', 'An exempt profile applies only', 'The exempt profile',
    'The fallback profile', 'The tax profile "', 'An IP-medicines tax request is already waiting', 'Nothing changes',
    'The OP medicines (goods) default', 'The treatment services default', 'The wellness services default',
    'A default tax profiles request is already waiting', 'The default tax profiles changed since', 'Only this organisation\'s Super Admin',
    'Your account is not active', 'The declaration', 'Pharmacy GST cannot go live', 'The pharmacy GST go-live date',
    'The GST go-live date', 'No IP-medicines tax choice', 'The IP-medicines exempt profile', 'No IP tax profile for',
    'Medicine charges and tax profiles are added only', 'Give the reason for rejecting', 'You cannot decide your own request',
    'Not authorized to decide this request', 'Request already decided', 'Choose approve or reject',
    // Session 345e: room tax profiles (request_room_tax_change / _room_tax_apply) and the document numbering (set_document_numbering)
    'Choose both room profiles', 'The room profile for', 'The wellness room profile', 'A room tax request is already waiting',
    'Enter a prefix for the', 'The prefix "', 'Each document type needs its own prefix', 'The number width must be',
    'The Tax Invoice ', 'The Bill of Supply ', 'The Bill ', 'The Receipt ', 'The Credit note ', 'The Debit note ',
    // Session 345g: credit notes (request_credit_note / _credit_note_apply through decide_approval)
    'A credit note can be issued only', 'A GST pharmacy bill is credited', 'Credit notes are available', 'Credit notes on insured bills',
    'This bill is not fully paid', 'The time for a credit note', 'Give the reason for the credit note', 'Choose how the money is refunded',
    'Enter the refund reference', 'A credit note for ', 'Choose at least one line', 'A chosen line is not', 'Each line can be chosen only once',
    'Line ', 'Nothing is left to credit', 'At most ₹', 'The bill changed since this credit note',
    // Session 345h: credit-note screens, the cash payout (D4), the annual-return date (D9), the credit-note prints
    'Credit note ', 'The refund of ', "The admission's account no longer owes", 'Only ₹', 'Bill not found', 'Document not found',
    'Unknown status filter', 'Too many bills at once', 'Super Admin or Finance Manager can view', 'Give the financial year as four digits',
    'The annual return for ', 'Your role (',
    // Session 345f: the registration type (request_gst_scheme_change / _gst_scheme_apply) and the composition tax base
    'Choose the registration type', 'The organisation is not marked GST-registered', 'Enter the reference of your',
    'Composition can start only', 'The registration type ', 'A registration type request is already waiting',
    'Choose the tax base', 'Enter your CA', 'A composition tax base request is already waiting',
    'A composition taxable person', 'The composition tax base'];
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && TAX_SETTINGS_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 345f (F9): a credit note / pharmacy return across a change of registration type -- the message starts with the bill's
  // own document number, so it is matched by its fixed wording
  if (['P0001','22023'].includes(error?.code) && error?.message?.includes('across a change of registration type')) {
    return error.message;
  }

  // Session 345j: the tax profile editor (session-299 functions + the 345j guards and rate rule) -- plain, staff-actionable
  const TAX_PROFILE_MSGS = ['Tax version not found', 'Only a draft can be submitted', 'Only a draft tax version can be deleted',
    'This version starts on ', 'Only an approver can', 'You created or submitted this version', 'Choose approve or reject',
    'Give a reason for rejecting', 'Give a reason for retiring', 'Only an approved version can be retired', 'This tax profile is in use',
    'A GST rate must be between', 'This version is not pending', 'Only a migration-created version', 'The platform GST rate rule',
    'Tax version status changes go through', 'Only the fields allowed for this step', 'This version was used on finalized bills'];
  if (['P0001','42501','22023'].includes(error?.code) && (TAX_PROFILE_MSGS.some(m => error?.message?.startsWith(m))
      || /^Version \d+ of this profile is already waiting for approval\./.test(error?.message || ''))) {
    return error.message;
  }
  if (error?.code === '42501' && error?.message === 'Not allowed.') {
    return 'Your role cannot change tax profiles (Super Admin, Dept Admin, Finance Manager or Accountant only).';
  }

  // Session 347 (TODO §198): the OPD workflow setter -- plain, staff-actionable
  const OPD_WF_MSGS = ["Only this organisation's Super Admin can change the OPD workflow", 'Unknown OPD workflow setting', 'Choose on or off',
    'This organisation has no active Screening OPD', 'The Screening OPD is set by the system only'];
  if (['P0001','42501','22023'].includes(error?.code) && OPD_WF_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 380b (TODO §208): a write-off larger than what is still owed, or on a cancelled / draft bill -- the server says which and the amount
  const WRITE_OFF_MSGS = ['The write-off (Rs', 'This write-off (Rs', 'A cancelled or draft bill cannot be written off'];
  if (['22023', 'P0002'].includes(error?.code) && WRITE_OFF_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 345o (TODO §191): cancelling an IPD bill (cancel_bill) and the cancelled bill's reprint -- the server's plain refusals; which
  // one it is (a payment, a credit note, the insurance stage, a filed month) decides what the person does next
  const IPD_CANCEL_MSGS = ['Give a cancellation reason', 'Only a finalised GST bill can be cancelled', 'Only IPD bills can be cancelled',
    'The admission is no longer at the bill-generated stage', 'A payment or refund is recorded against bill', 'A credit note exists or is waiting',
    'An insurance write-off is recorded', 'The insurance claim on bill', 'This bill does not belong to this admission'];
  if (['P0001','42501','22023','P0002'].includes(error?.code) && (IPD_CANCEL_MSGS.some(m => error?.message?.startsWith(m))
      || /^Bill \S+ is (in a period already reported in GSTR-1|\S+ -- it cannot be cancelled)/.test(error?.message || ''))) {
    return error.message;
  }

  // Session 349 (TODO §213): staff signup (register_staff_profile), invites (create / revoke_position_invite) and the approval
  // (dept_admin_approve_staff) -- the server's plain refusals; which one it is decides what the person does next
  const SIGNUP_INVITE_MSGS = ['This invite link', 'This invite belongs to another organisation', 'This role cannot be requested at signup',
    'Your staff profile already exists', 'Please enter your full name', 'Department not found in this organisation',
    'Organisation code not found', 'Only an active Super Admin or Dept Admin can create an invite', 'This role cannot be invited',
    'Choose the position (designation) for the invite', 'Secondary role must be different from HMS Login Role',
    'Only the Super Admin can create an invite for', 'A Dept Admin can scope an invite only to his own department',
    'Enter a phone number or email to invite', 'Invite not found', 'Only a pending invite can be cancelled',
    'You cannot approve your own account', 'This account is not waiting for approval', 'Only the Super Admin can approve a request for',
    'Staff member not found in your organisation'];
  if (error?.code === 'P0001' && SIGNUP_INVITE_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 366 (TODO §350-§353, plan §0.1): invite expiry / email match / the self-signup switch, the bulk invite, re-send, the staff
  // limit, phone + login email changes -- the server's plain refusals, shown as written (which one it is decides what the person does next)
  const STAFF_366_MSGS = ['This invite link has expired', 'This invite was made for a different email address',
    'This organisation adds new staff by invite only', 'Enter a valid 10-digit mobile number', 'Enter a valid email address',
    'This organisation has reached its staff limit', 'Only the active Super Admin', "Only this organisation's Super Admin can change self-signup",
    'The file has no rows', 'The file has ', 'A file can hold at most 300 rows', 'Choose between 1 and 300', 'Only a pending invite can be re-sent',
    'Give the reason for the change', 'The login email of a relieved or blocked account', "That is already this staff member's login email",
    'This email is already used by another AyurXpert login', 'A phone number is changed through', 'This account has been relieved', 'Choose on or off'];
  if (['P0001', '42501', '22023'].includes(error?.code) && STAFF_366_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 367 (TODO §332): the ABDM record-sharing switch and the platform admin's push-host list -- the server's plain refusals
  const ABDM_367_MSGS = ["Only this organisation's Super Admin can change ABDM record sharing", 'Please give a reason (5 to 300 characters',
    'Only an active platform admin can', 'Enter a host name only', 'This host cannot be added', "ABDM's own addresses are always allowed",
    'This host is already on the list', 'No such host on the list', 'Choose on or off'];
  if (['P0001', 'P0002', '42501', '22023', '23505'].includes(error?.code) && ABDM_367_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 350 (TODO §214 + owner addition A): designations (dept_admin_update_designation), invites and the approval -- who may give
  // a powerful position or a department scope; the server's plain refusals, which one it is decides what the person does next
  const DESIG_RIGHTS_MSGS = ['You cannot change your own designation', 'Only the Super Admin can change the designation of an admin',
    'Only the Super Admin can give or remove this position', 'Only the Super Admin can make this change',
    'A Dept Admin can change designations only in their own department', 'Only the Super Admin can give a department scope',
    'Only the Super Admin can create an invite for', 'Only the Super Admin can approve a request for',
    'You cannot reactivate your own account', 'This account has not been approved yet', 'Only the Super Admin can reactivate',
    'A Dept Admin can reactivate only staff of their own department'];
  if (error?.code === 'P0001' && DESIG_RIGHTS_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 348 (TODO §209 / §211 / §212): OPD Management (opd_doctor_*) and the HOD functions (hod_*) -- the server's plain refusals;
  // who may change an OPD's doctors / which department / which organisation decides what the person does next
  const OPD_DOCTOR_MSGS = ["Only an active super admin, or the department admin (HOD) of this OPD's department, can change its doctors",
    // Session 375 (§408): the same refusal now names the Medical Superintendent
    "Only an active super admin, the Medical Superintendent, or the department admin (HOD) of this OPD's department, can change its doctors",
    'Not authorized for this department', 'This OPD does not belong to your department', 'Doctor not found in your organisation',
    'Assignment not found', 'Choose active or not active', 'NCISM §7 mandates dedicated consultants', 'Staff member not found in your organisation',
    'Shift not found in your department', 'Trainee not found in your organisation', 'This profile is not a Trainee Doctor'];
  if (error?.code === 'P0001' && OPD_DOCTOR_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 353C (TODO §216, F-347-1): patients / visits / admissions -- the server's plain refusals (who may change what, the
  // correction rule, the queue-edit doctor rule, the admission-date bounds); each says what the person does next
  const PATIENT_VISIT_MSGS = ["Your role cannot change a patient", 'A recorded ', 'Your role cannot link an ABHA', 'The allergy flag is cleared only',
    'Only a doctor can record the Prakriti', "A patient's ", 'Only MRD staff or the Super Admin', 'Patient not found in your organisation',
    'Reception can correct', 'Give a reason for the correction', 'Nothing to change', "Enter the patient's name", 'Enter a valid phone',
    'Choose the gender', 'Enter a valid date of birth', 'Enter a valid age', 'Choose a valid blood group', 'The address is too long',
    'The allergy flag must be', 'This detail cannot be changed here', 'A new visit starts in the queue', 'The patient or OPD of this visit',
    'The chosen doctor is not an active doctor', 'This visit was deleted', 'Only a doctor can start', 'Only a doctor completes',
    'Your role cannot close a visit', 'Give a reason for closing the visit', 'A completed visit cannot be reopened', 'A visit cannot move from',
    'The incomplete reason is set only', 'The doctor can be changed only', 'Your role cannot change this visit', 'The visit type can be changed only',
    'Only a doctor can record the consultation', 'A visit is deleted only through', "A visit's ", 'Visit not found in your organisation',
    'This visit is already deleted', 'Only a visit not yet seen', 'This visit has a bill', 'Give a reason for deleting the visit',
    'Enter the admission date', 'The admission date cannot be in the future', 'The admission date is more than 3 days back',
    'Give a reason for the late admission entry', 'The admission date must be today', 'Only reception or admin can admit',
    'Bed not found in your organisation', 'Department not found in your organisation', 'The admitting doctor is not a staff member',
    'The visit is not this patient', 'The assigned screener is not a staff member'];
  if (['P0001','42501','22023','P0002'].includes(error?.code) && PATIENT_VISIT_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // TODO §261 (C, owner 22 Oct 2026): the server's refusals of result entry / release by a non-lab role, in one plain sentence
  const LAB_ONLY_MSGS = ['Lab collection, results and the report are recorded by the lab', 'Lab results are entered by the lab',
    'A result with a value is verified by the lab'];
  if (['P0001','42501'].includes(error?.code) && LAB_ONLY_MSGS.some(m => error?.message?.startsWith(m))) {
    return 'Only lab staff can enter or change results.';
  }

  // Session 353B (TODO §232): the shared-row tables (lab results / sign-off, PK sessions / clearance, Kriya Kalpa, blood bank, Palha diet) --
  // the server's plain refusals are shown as they are
  const SHARED_ROW_MSGS = ['A new lab order', 'Lab collection, results', 'Payment is still pending for this order', 'Lab results are signed off',
    'This lab order is already signed off', 'From this page a pending payment', "A trainee's draft lab order", 'An outside-lab result',
    'Payments are recorded by the billing counter', 'This part of the lab order', 'A lab result is signed off later', 'Lab results are entered',
    'A signed lab result is frozen', 'This result is verified', 'A result with a value', 'Only the lab or the pathologist', 'You entered this result',
    'A lab result goes pending', 'The sign-off is recorded', 'The test of a lab order', 'A new PK session', 'PK fitness clearance is given',
    'PK sessions are updated', 'The clearance is recorded', 'The PK schedule', 'A Kriya Kalpa session is cancelled', 'Kriya Kalpa sessions are carried out',
    'The Kriya Kalpa fitness clearance', 'The Kriya Kalpa prescription', 'A new blood request', 'Blood is issued', 'The cross-match is recorded',
    'A blood request is cancelled', 'The transfusion is recorded', 'A transfusion reaction', 'This blood request cannot go back', 'The blood request itself',
    'A bag is marked issued', 'An issued bag', 'A new diet indent', 'A served or cancelled diet indent', 'A diet indent is', 'The diet indent is prepared',
    'A diet indent only moves', 'Serving is recorded', 'The patient / admission of a diet indent', 'Only a request with a compatible',
    'Blood request not found', 'Only the pathologist or the lab in-charge', 'Give the reason for re-opening', 'Lab result not found', 'Only a signed result',
    'A PK session is rescheduled', 'PK session not found', 'Only a skipped session', 'Pick today or a later date',
    'A blood request needs the patient'];
  if (['P0001','42501','P0002','22023'].includes(error?.code) && (SHARED_ROW_MSGS.some(m => error?.message?.startsWith(m))
      || /^Bag \S+ (is not available in your blood bank stock\.|has expired \(.+\)\.|is .+, the request is for .+\.)$/.test(error?.message || ''))) {
    return error.message;
  }
  const SHARED_ROW_TABLES = ['lab_orders', 'lab_order_items', 'pk_therapy_sessions', 'pk_therapy_session_therapists', 'kriyakalpa_sessions',
    'blood_bank_requests', 'blood_bank_inventory', 'palha_diet_indents'];
  const rlsB = /violates row-level security policy for table "([a-z_]+)"/.exec(error?.message || '');
  if (error?.code === '42501' && rlsB && SHARED_ROW_TABLES.includes(rlsB[1])) {
    return 'Your role can view this record but not save it here -- lab orders by doctors, results by the lab, sign-off by the pathologist / lab in-charge, PK sessions by their therapist (planned by the PK in-charge), clearance by a doctor, blood stock and issue by the blood bank technician, diet orders by doctors / nurses and serving by the diet kitchen.';
  }
  const deniedB = /^permission denied for table ([a-z_]+)$/.exec(error?.message || '');
  if (error?.code === '42501' && deniedB && SHARED_ROW_TABLES.includes(deniedB[1])) {
    return 'This record cannot be deleted. Record a correction or change its status instead.';
  }

  // A2d 409a (§870): the antenatal register is for female patients -- the server's refusal shown as written (it names the correction path)
  const ANC_409A_MSGS = ['The antenatal register is for female patients', 'No new ANC readings: this patient is now recorded as male'];
  if (error?.code === 'P0001' && ANC_409A_MSGS.some(m => error?.message?.startsWith(m))) return error.message;
  // A2d 409a (§813): the pack size setter's refusals, as written
  const PACK_409A_MSGS = ['Give both the pack size and its unit', 'The pack size is a number above 0', 'That medicine is not in this organisation.',
    "A medicine's pack size is set by"];
  if (['22023', '42501'].includes(error?.code) && PACK_409A_MSGS.some(m => error?.message?.startsWith(m))) return error.message;

  // Session 353A (TODO §232): the role record locks on the clinical tables -- the server's plain refusals (author / organisation fixed,
  // the case team, the nurse / therapist columns, a link to another organisation, the department change rule)
  const RECORD_LOCK_MSGS = ['The recorded by of a record', 'The created by of a record', 'The created at of a record', 'The tenant id of a record',
    'The done by of a record', 'The assessed by of a record', 'The reported by of a record', 'The audited by of a record', 'The inserted by of a record',
    'The marked by of a record', 'The detected by of a record', 'The tech id of a record',
    'The linked ', 'Only the surgeon team or the Shalya HOD', 'Only the case doctor or the', 'Only the session doctor or the Shalya HOD',
    'A nurse records the ANC vitals', 'A nurse adds the vitals only', 'You cannot change your own department', 'Only the Super Admin can change the department',
    'Only the Super Admin or the HOD of both departments',
    // A4 (owner 21 Oct 2026): a NABL non-conformance is reviewed / closed only by the lab in-charge or pathologist
    'A non-conformance is raised as open', 'A closed non-conformance'];
  if (['P0001','42501','P0002'].includes(error?.code) && (RECORD_LOCK_MSGS.some(m => error?.message?.startsWith(m))
      || /^The [a-z ]+ is not a staff member of your organisation\.$/.test(error?.message || ''))) {
    return error.message;
  }
  // ... and a refused insert / update on one of those tables (row-level security): say who writes it, not a generic failure
  const LOCKED_TABLES = ['nursing_vitals', 'nursing_notes', 'nursing_io', 'nursing_handovers', 'risk_assessments', 'ward_procedures', 'icu_flowsheets',
    'patient_devices', 'hai_events', 'emergency_kit_audits', 'nursing_zone_assignments', 'lab_qc_runs', 'lab_instruments', 'reagent_batches',
    'lab_nc_reports', 'yoga_sessions', 'yoga_attendance', 'physiotherapy_sessions', 'ot_cases', 'minor_ot_procedures', 'ks_sessions',
    'ks_thread_changes', 'anushastra_sessions', 'ot_procedures', 'anc_visits', 'partograph_entries', 'deliveries', 'lab_reports', 'lab_samples'];
  const rls = /violates row-level security policy for table "([a-z_]+)"/.exec(error?.message || '');
  if (error?.code === '42501' && rls && LOCKED_TABLES.includes(rls[1])) {
    return 'Your role can view this record but not save it here -- it is written by the staff who own it (e.g. nursing charts by nurses, lab entries by the lab, OT / Kshara Sutra / Anushastra by the Shalya team, IPD OT procedures by Shalya or Prasuti & Stri Roga, ANC / Labour Room by Prasuti & Stri Roga).';
  }
  const denied = /^permission denied for table ([a-z_]+)$/.exec(error?.message || '');
  if (error?.code === '42501' && denied && LOCKED_TABLES.includes(denied[1])) {
    return 'This record cannot be deleted. Record a correction or change its status instead.';
  }

  // Session 345c2b: the supplier copy of a bill (record_document_print 'bill_supplier') -- the server's plain refusal
  if (error?.code === '22023' && error?.message?.startsWith('A supplier copy can be printed only for a finalised Tax Invoice')) {
    return error.message;
  }

  // A page opened before a billing release still calls the retired function -- say what to do.
  // (PostgREST says "Could not find the function ..." when the signature changed -- Session 327 added a reference argument)
  if (/permission denied for function (add_opd_bill_item|create_opd_bill|create_investigation_bill)|Could not find the function public\.(create_opd_bill|create_investigation_bill)/.test(error?.message || '')) {
    return 'This page is out of date. Please reload the page.';
  }
  if (['P0001','42501','22023','P0002','40001'].includes(error?.code)
      && OPD_GST_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }

  // Session 356 (TODO §265-A / §265-B): admission advice, admission without advice, refused admission, emergency admission --
  // the server's plain refusals are shown as they are
  const ADMISSION_MSGS = ['Only an active consultant doctor can', 'Patient not found in your organisation', 'An admission is advised during the consultation',
    'Select the department for the admission', 'The field ', 'The admission advice is missing', 'The planned procedures must be', 'Too many planned procedures',
    'A planned procedure line', 'Enter the clinical indication', 'A field of the admission advice', 'The expected duration must',
    'The estimate of the admission advice', 'This patient already has a pending admission advice', 'This patient is already admitted',
    'The Panchakarma care plan is not', 'Only the doctor who wrote the Panchakarma', 'Admission advice not found', 'Only the doctor who advised',
    'This admission advice is already', 'Give a reason for cancelling the advice', 'Only the admission counter can record', 'Give the reason the patient refused',
    'Admission advice record not found', 'This admission advice has already been', 'The admitting doctor is the doctor who advised',
    'The department is the one the doctor advised', 'The visit is the one the admission', 'The doctor who advised this admission no longer',
    'An admission needs a doctor', 'Give the reason for admitting without', 'The admitting doctor must be an active', "This consultation's disposition is Admission",
    'This visit is already completed and has no admission advice', 'Only the RMO / CMO on duty', 'Only an active Resident Medical Officer',
    'Select a bed of your organisation', 'The consultant must be an active', "Choose today's on-call consultant", 'Give the reason for the emergency admission',
    'This patient already has an open IPD admission', 'Admission not found in your organisation', 'Only an emergency admission is confirmed',
    'Only the consultant the patient was admitted under', 'This emergency admission is already confirmed', 'Your role cannot see the emergency admissions',
    'Your role cannot print this form', 'There is no recorded refusal of admission'];
  if (['P0001','42501','22023','P0002','23505','23514'].includes(error?.code) && ADMISSION_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 393 B-bed (TODO §703, owner D9): the server's bed refusals, word for word (they name the bed, never the other patient)
  const BBED_MSGS = [/^Select a bed\.$/, /^Bed .+ is already occupied\. Choose a vacant bed\.$/,
    /^Bed .+ is not available \([A-Za-z ]+\)\. Choose a vacant bed\.$/,
    /^Bed .+ is in a (female|male) ward\. A (male|female) patient cannot be admitted to it — choose a bed in a (male|female) ward or a ward for any patient\.$/,
    /^Bed .+ now has another patient\. This admission cannot be re-opened into it\.$/,
    /^A patient is admitted in bed .+\. Its status and bed type change only after the patient leaves \(discharge or exit\)\.$/,
    /^A bed is marked occupied only by an admission\.$/];
  if (['22023','P0002'].includes(error?.code) && BBED_MSGS.some(r => r.test(error?.message || ''))) {
    return error.message;
  }
  // Session 394 (TODO §705, owner D1-D13): the MRD release, Force Status over money, the override list, the charge after the lock
  const S394_MSGS = ['A record is released only with Release in Medical Records', 'Only Medical Records or the Super Admin can release',
    'This record is already released.', 'The record is released only after the bill is paid', 'This exit has no bill yet.',
    "This exit's bill is not paid", 'The reason must be 5 to 300 characters', 'The discharge summary has no diagnosis yet.',
    'A reason (at least 5 characters) is required to force', 'The reason must be at most 300 characters',
    'This admission has charges not yet billed', "This admission's bill is not paid", 'This admission holds Rs ',
    "A bill is made only with Generate Bill. Force Status cannot set", 'This admission has a bill. Cancel the bill first',
    'Only the Medical Superintendent or the Super Admin can see the status override list', 'Choose a date range of at most one year',
    'At most 500 admissions at a time.', 'The charges of this admission are locked or the stay has ended.'];
  if (['P0001','42501','22023','P0002'].includes(error?.code) && S394_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 401 (TODO §782, owner Q6): a print of a bill / receipt the role may not read; the two server answers of the doctor page and the POS
  const S401_MSGS = ['Your role cannot print this bill.', 'Your role cannot print this receipt.', 'Only a doctor sees the bill status of a visit here.',
    "Only the pharmacy counter sees a visit's payer type here."];
  if (['P0001','42501','22023'].includes(error?.code) && S401_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 357 (TODO §265-C / §275): the admission counter, the deposit rule and the waiver
  const COUNTER_MSGS = ['Choose a room type preference', 'Only the admission counter can set the payer', 'This admission advice is already',
    'Choose the payer', 'Cashless or reimbursement must be chosen', 'Enter the insurance company', 'Enter the policy number', 'The co-pay must be',
    'A field of the insurance details', 'A pre-authorization is waiting for the insurer', 'The pre-authorization of this case is approved',
    'Only the Finance Manager, the Medical Superintendent or the Super Admin', 'Waive the deposit of one', 'Give the reason for waiving the deposit',
    'Only a self-pay admission needs a deposit', 'The deposit of this admission advice is already waived', 'There is no deposit due',
    'A self-pay admission needs a deposit of more than', 'The payer of this admission was set at the counter',
    'Your role cannot see the admissions awaiting a deposit', 'Only the Medical Superintendent or the Super Admin can see the deposit waivers'];
  if (['P0001','42501','22023','P0002'].includes(error?.code) && COUNTER_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 357c (TODO §282): the insurance / corporate deposit, the bed type against the advice, the suggested deposit, the advance policy
  const S357C_MSGS = ['An admission needs a deposit of more than', 'The doctor advised ', 'A government scheme admission',
    'Your role cannot see the suggested deposit', 'Admission advice not found in your organisation',
    'Only the Super Admin can change the admission advance policy', 'Advance percentages must be between', 'The default advance amount cannot be',
    'The admission advance policy is changed only in Fee Admin'];
  if (['42501','22023','P0002'].includes(error?.code) && S357C_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 358 (TODO §265-D / §243 / §274 / §290): finishing a visit, awaiting reports, the casualty registration, the Emergency OPD
  const S358_MSGS = ['Only an active doctor', 'Unknown way to finish the consultation', 'Visit not found in your organisation',
    'Open the visit from Awaiting reports first', 'Only the doctor of this visit', 'Choose the disposition after the reports',
    'This visit is already closed', 'This visit is waiting for reports', 'Save the consultation note first', 'Save the final consultation note first',
    'Record the provisional diagnosis', 'Awaiting reports needs at least one investigation', 'There is no prescription for this visit',
    'This visit has a prescription', 'Write a short note', 'Record the final diagnosis', 'This visit was completed without a prescription',
    'This visit is not waiting for reports', 'Only the Super Admin re-assigns', 'Only a visit waiting for reports is re-assigned',
    'The new doctor must be an active', 'Give the reason for the re-assignment', "Your role cannot record the patient's return",
    'Your role cannot see this list', 'Only the RMO / CMO / EMO on duty', 'Choose the sex', 'Enter the approximate age', 'Enter the chief complaint',
    'The phone number is not valid', 'The brought-by phone number is not valid', "Enter the patient's name, or tick", 'A medico-legal case',
    'Enter the time the police were informed', 'A field is too long', 'Only reception, MRD or the Super Admin completes', 'Patient not found in your organisation',
    'Nothing to save', 'The address is too long', 'The date of birth is', 'The blood group is not valid', "An unidentified patient's identity",
    'The casualty register entry', 'This casualty register entry', 'Only the Super Admin marks the Emergency OPD', 'OPD not found in your organisation',
    'Activate the OPD first', 'The Screening OPD cannot be the Emergency OPD', 'The Emergency OPD is marked by the Super Admin',
    'This is the Emergency OPD', 'An emergency visit stays in the Emergency OPD'];
  if (['P0001','42501','22023','P0002','23505','23514'].includes(error?.code) && S358_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  if (['42501','22023'].includes(error?.code) && /^The (phone|address|date of birth|blood group) is already recorded|^The \w[\w ]* is not completed here/.test(error?.message || '')) {
    return error.message;
  }
  // Session 359 (TODO §293 / §295): fee approval, the role rule (rule 3), the lab Urgent / waiver, the roles of an account, the nursing head
  const S359_MSGS = ['A new fee starts as Pending', 'A fee is approved, activated or rejected only', 'Only an active Super Admin can deactivate a fee',
    'Only an active Super Admin can set or clear a promo price', 'An active fee is changed only by the Super Admin', 'Choose approve or reject',
    'Choose between 1 and 1000 fees', 'A rejection needs a reason', 'Fee not found in your organisation', 'You cannot approve or reject a fee you created yourself',
    'Fee "', 'Only the head of the fee', 'The final approval of a fee', 'Only a Pending or Dept. Approved fee', 'Choose a period of up to one year',
    'Give the role ', 'Only an active receptionist, cashier or the Super Admin', 'Lab order not found in your organisation', 'Give the reason (5 to 500',
    'Only an open, unpaid order', 'A listed price is not an active lab', 'Only the Finance Manager, the Medical Superintendent or the Super Admin can waive',
    'Only an unpaid OPD order', 'This test is already on a bill', 'The order has no priced test', 'Use "Urgent -- proceed before payment"',
    "Only an active Super Admin can change a staff member's role", 'Staff member not found in your organisation', 'You cannot change your own role',
    'The role of a Super Admin is not changed here', "Only an active account's role", 'Choose a valid role', 'Secondary role must be different',
    'Delegate must be an active Deputy Nursing Superintendent', 'Only super_admin can promote staff', 'Staff member must be an active account',
    "This is the organisation's last active Super Admin"];
  if (['P0001','42501','22023','23514'].includes(error?.code) && S359_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 365: suppliers' GST identity, the GST goods receipt (GRN) + its cancel, the stock ledger, the pharmacy dashboard --
  // the server's plain refusals are shown as they are
  const S365_MSGS = ['Only the pharmacy team or an administrator can add or change a supplier', "Enter the supplier's name",
    "Choose the supplier's GST registration", "Enter the supplier's GSTIN", 'The GSTIN ', 'An unregistered supplier has no GSTIN',
    'Choose the state of an unregistered supplier', 'The PAN is not', 'The email address is not valid', 'A supplier field is too long',
    'The GMP certificate expiry is not a date', 'A supplier with the GSTIN ', "That supplier is not in this organisation's register",
    "Choose a supplier from this organisation's register", 'The supplier ', "Record the supplier's GST registration", 'Purchase blocked:',
    'Only an active Super Admin can override the GMP block', 'Give the reason for overriding the GMP block', "Enter the supplier's invoice",
    'Reverse charge purchases are not supported', 'The remarks are too long', 'Choose the place of supply', 'Add at least one item to receive',
    'A goods receipt can have at most', 'Line ', 'The invoice total is not a number', 'Only the pharmacy team or an administrator can record a goods receipt',
    "The supplier's invoice total", 'This supplier invoice (', 'Goods receipt not found', 'Only the pharmacy in-charge or the finance manager',
    'This goods receipt is already cancelled', 'Give the reason for cancelling', 'The person who recorded a goods receipt', "This goods receipt's ITC period",
    'Part of this stock is already sold or used', 'Your role cannot see the stock ledger', 'Medicine not found in your organisation',
    'Choose a period of up to 400 days', 'Your role cannot see the goods receipts', 'Your role cannot see the pharmacy dashboard',
    'Receive Stock now records', 'Sign in again'];
  if (['P0001','42501','22023','P0002','23505'].includes(error?.code) && S365_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 371B (plan session 370 §7.3): the reception redesign's server refusals (Build A) -- shown as written. These prefixes are
  // the page side of the contract; docs/handoff/session371b_build_report.md lists them for Build A to match word for word.
  const S371_MSGS = ['Enter the full name', 'Enter the age or the date of birth', 'Choose the gender', 'Enter a 10-digit mobile',
    'The mobile must be 10 digits', 'Give the reason there is no mobile', 'The PIN code must be 6 digits', 'The address is too long',
    'The consultation fee is not the one for this visit', 'Give the reason for changing the fee', 'No consultation fee is set up',
    'Only an active Super Admin or the finance manager', 'The follow-up window must be', 'A fee of this type is already active',
    'Only an active super admin, or the department admin (HOD)', 'Only an active Super Admin changes the reception tabs',
    'Give the reason for the hospital default', 'The layout preferences', 'Your role cannot see the NCISM count', 'Choose a period of up to',
    "After today's consultation is completed", 'Only Medical Records', 'This ABHA is already linked',
    'Your account is not active', 'Only the Super Admin can set the academic year', 'Choose a month',
    'The address is changed only through Correct patient details', '"No mobile" must be yes or no', 'Referral not found in your organisation',
    'Choose a day.'];   // merge 371: Build A's own new texts (371A report §0.6 item 2 + every new 371 refusal checked at the merge)
  if (['P0001','42501','22023','P0002','23514'].includes(error?.code) && S371_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 374B (contract docs/handoff/session373_plan.md §10): the Screening OPD refusals -- shown as written. Some start with a name
  // or a field label (the counter, the doctor, "Pulse" ...), so those are matched by their fixed part.
  const S374_MSGS = ['Only nurses, doctors and interns can screen patients', 'An intern routes a patient only with a supervising doctor',
    'The supervising doctor must be an active doctor', 'Give the counter a name of 1 to 30 characters', 'The counter is set only through Start Triaging',
    'This patient is with ', 'Already routed by ', 'This visit is no longer waiting at the Screening OPD', "This visit is not in today's Screening queue",
    'Only the person who opened this patient', "Give the reason for releasing another counter's patient", 'Open the patient first',
    'Unknown screening field', 'Choose the triage level', 'Enter both BP numbers', 'Choose the OPD to send the patient to',
    'Choose a specialty OPD, not the Screening OPD', 'Give the reason for changing the requested doctor',
    'A Screening visit is completed only by routing it', 'Give a share for every clinical department', 'The shares add up to',
    'Each share must be 0 to 100', 'Only an active Super Admin sets the OPD department targets', 'Give the reason for the change',
    'Only the Super Admin, Medical Superintendent, Deputy MS, RMO or Medical Director can see the screener log',
    // owner 2 Nov 2026: the duty list, Start Triaging first, routing to yourself, the teleconsultation fee / payment
    'You are not on Screening duty today', 'Click 🟢 Start Triaging to start your Screening duty', 'Give the reason for routing the patient to yourself',
    'Only the Super Admin, Medical Superintendent, Deputy MS or RMO keeps the Screening duty list', 'A Screening duty list can be made for today',
    'Only active nurses, doctors and interns can be put on Screening duty', 'This person was already taken off Screening duty',
    "A past day's Screening duty list cannot be changed", 'Give the reason for taking this person off Screening duty',
    'Only the Super Admin, Medical Superintendent, Deputy MS, RMO or Medical Director can see the Screening duty list',
    'The Screening duty list is never deleted', 'A Screening duty entry is changed only by removing it once',
    "A teleconsultation is billed only with the hospital's Teleconsultation fee", 'A teleconsultation is paid online only'];
  const S374_LABELS = '(Pulse|BP systolic|BP diastolic|Temperature \\(°F\\)|SpO₂|Height \\(cm\\)|Weight \\(kg\\)|Chief complaint|Naadi|Observations|Suggested investigations|Instructions)';
  const S374_RE = [new RegExp(`^${S374_LABELS}(: please check the number — this value is not possible| must be between | must be a number| is too long)`), / is not on duty today in .+\. Choose a doctor on duty/,
    / not found in your organisation\.$/, / is already in use by .+ — choose another\.$/, / is already on Screening duty for \d{2}-\d{2}-\d{4}\.$/];
  if (['P0001','42501','22023','P0002','23514','23505'].includes(error?.code)
      && (S374_MSGS.some(m => error?.message?.startsWith(m)) || S374_RE.some(r => r.test(error?.message || '')))) {
    return error.message;
  }
  // Session 375 (§407 / §409): Re-route, Return to Screening, reception's doctor change, the Screening waiting time -- shown as written
  const S375_MSGS = ['Give the reason for re-routing', 'Only the screener who routed this patient', "Only today's routings can be re-routed",
    'The doctor has already opened this visit', 'This is where the patient already is', 'Give the reason for returning the patient to Screening',
    'Only a patient routed by Screening can be returned', "Only this visit's doctor, a doctor on duty in this OPD, or the Medical Superintendent",
    "Only today's patients can be returned to Screening", 'This visit is no longer open', 'Something was already ordered on this visit',
    "The Screening visit of this patient is not today's", 'This visit was routed by Screening', 'The doctor can be changed only before the consultation starts',
    'The doctor can be changed only to a doctor on duty today', 'Give the reason for changing the doctor', 'Change the doctor through Edit Queue Entry',
    "Only the organisation's active Super Admin can change the Screening waiting time", 'Choose between 3 and 60 minutes', 'Give a reason (5 to 300 characters)'];
  if (['P0001','42501','22023','P0002','23514'].includes(error?.code) && S375_MSGS.some(m => error?.message?.startsWith(m))) {
    return error.message;
  }
  // Session 387-J1 (owner OK 20 Nov 2026): the OPD consultation core's refusals -- one-step Complete, the trainee draft / review, same-day
  // reports, OPD imaging billed at reception, the prescription and imaging doors -- shown as written (plain words, no schema). Every
  // message the J1 migration raises is run through this helper by scripts/check-387j1-messages.mjs (fails on any generic text).
  const J1_MSGS = ['An imaging payment event is never changed or deleted.', 'Complete the consultation with ✓ Complete',
    "A trainee's draft is finalised with ✓ Finalize", 'An IPD prescription needs an active admission of this patient',
    'An OPD prescription is saved with ✓ Complete', 'A prescription is written through a visit (✓ Complete)',
    "This patient is waiting for today's report with ", 'This patient has a visit waiting for reports with ', "This patient's visit with ", 'An IPD study needs an active admission of this patient.',
    'Only the ordering doctor records a study as done outside', 'Payment is still pending for this study',
    "A study's visit or admission does not change", 'Imaging payments are recorded by the billing counter',
    'Only the ordering doctor, or a doctor of the same department on a later visit, records this study as done outside',
    'The consultation is not in the expected form.', 'The consultation is too long to save', 'A consultation field has a value in the wrong form',
    'The prescription is not in the expected form.', 'A prescription can have at most 60 medicines.', 'A medicine line is not in the expected form.',
    'Your account is not linked to an organisation.', 'You are an intern / PG scholar: submit the consultation',
    'Choose how this visit finishes.', 'The chief complaint must be at most 1000 characters', 'The pain score is 0 to 10.',
    'Add at least one medicine, or finish without a prescription', 'Remove the medicine rows, or choose "With a prescription".',
    "Waiting for today's report needs a lab test or study ordered today", 'The note must be at most 500 characters',
    'Fill in the referral details.', 'The referral details are too long', 'That OPD is not an active OPD of your organisation.',
    "Refer to another OPD (this is the patient's own OPD).", 'Name the hospital or the doctor the patient is referred to.',
    "The trainee's draft is no longer waiting for review", 'The education note is too long',
    'Only an active intern / PG scholar submits a consultation for review.', 'Intern / PG verification is switched off in this organisation',
    'This visit is not in your current posting.', 'This visit is not open for a draft', 'A draft for this visit is already with the consultant.',
    'A consultant has already written the note of this visit.', 'Choose how this visit should finish.',
    'The outcome note, referral or education details are too long', "Only a doctor reviews trainees' drafts.",
    'Choose 1 to 20 imaging orders to bill.', 'Bill the imaging orders of one visit at a time.',
    'Only an open, unpaid study can be sent to radiology as urgent.', 'Only an unpaid OPD study can have its charge waived.',
    'The study has no priced radiology fee', 'The imaging order is no longer open for billing', 'That fee is not an active, approved radiology fee',
    'No Emergency OPD is marked in this organisation'];
  const J1_RE = [/^A saved [a-z ]+ cannot be changed here \(blocked: [^)]*\)\.$/, /^Medicine "[\s\S]*": the [a-z ]+ is too long or holds < or >\.$/,
    /^"[\s\S]*" (has a negative price|has an invalid price or GST percent|is already paid or waived|is not billed at reception \(an IPD, outside or older study\))\.$/,
    /^That (fee|thread-change fee) is not an active .+ fee of this organisation/];
  if (['P0001','42501','22023','P0002','23505','23514'].includes(error?.code)
      && (J1_MSGS.some(m => error?.message?.startsWith(m)) || J1_RE.some(r => r.test(error?.message || '')))) {
    return error.message;
  }
  // Session 387-J1b (TODO §684, owner 21 Nov 2026): OPD prices fixed by the server -- an imaging fee set at the order, the audited
  // fee change only while unbilled, and an OPD lab bill whose lines must name every test of the order once. Shown as written;
  // every J1b refusal is run through this helper by scripts/check-387j1b-pages.mjs.
  const J1B_MSGS = ["A study's fee is set when it is ordered", 'This study is billed already', 'This record has no price yet',
    'The fee can no longer be changed here.', 'Add at least one charge to the bill.', 'Too many charge lines on one bill.',
    "This bill does not match the order's tests",
    'An OPD study is ordered by a doctor of the visit', "A study's name and modality are set when it is ordered"];
  const J1B_RE = [/^Line \d+: (no charge selected|the tests this charge covers are missing -- reload the page and collect again|a test name is missing|the quantity must be a whole number|the quantity must be 1, or the number of tests the charge covers \(\d+\))\.$/];
  if (['P0001','42501','22023','P0002'].includes(error?.code)
      && (J1B_MSGS.some(m => error?.message?.startsWith(m)) || J1B_RE.some(r => r.test(error?.message || '')))) {
    return error.message;
  }
  if (error?.code === '42501' && error?.message === 'Not authorized') {   // 359: an inactive / relieved account, or no right at all
    return 'Your account is not allowed to do this (it may not be active). Ask the Super Admin.';
  }
  if (error?.code === '42501' && /^permission denied for (table|column) doctor_alerts/.test(error?.message || '')) {
    return 'Only your own alerts can be opened or marked read.';
  }
  if (error?.code === '42501' && /^permission denied for table admission_advice(_items)?$/.test(error?.message || '')) {
    return 'An admission advice is sent and changed only by the advising doctor (doctor.html → Admission tab).';
  }

  // Session 357b: anything not shown as written above never ends as the bare fallback -- the cause in plain words
  // + the SQLSTATE code (safe to show). Database wording, table and constraint names stay hidden.
  if (error?.message === 'This page was opened as another user. Reload to continue.') return error.message;
  const cause = _errorCause(error);
  const code = error?.code ? String(error.code) : '';
  if (!cause && !code) return fallback;
  return `${String(fallback).replace(/[.\s]+$/, '')}${cause ? ' — ' + cause : ''}${code ? ` (error code ${code})` : ''}.`;
}

// Session 357b: a check rule the browser can break, named by its form field (never the constraint name)
const CHECK_RULE_FIELDS = {
  admission_advice_payer_type_check: 'the expected payer is not one of the allowed choices',
  admission_advice_service_nature_chk: 'the nature of the service is not one of the allowed choices',
  ipd_admissions_payer_type_check: 'the payer is not one of the allowed choices',
};
function _errorCause(error) {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  if (!code && /failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return 'the server could not be reached; check the internet connection and try again';
  }
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt expired|invalid jwt/i.test(msg)) return 'your sign-in has expired; sign in again';
  if (code === 'PGRST202' || code === '42883') return 'this page and the server do not match; reload the page';
  if (code === '57014') return 'the server took too long; try again';
  if (code === '40001' || code === '40P01' || code === '55P03') return 'the record was busy; try again';
  if (code === '23514') {
    const rule = (msg.match(/check constraint "([^"]+)"/) || [])[1];
    return CHECK_RULE_FIELDS[rule] || 'a value on this form is not allowed';
  }
  if (code === '23502') return 'a required value is missing';
  if (code === '23503') return 'it refers to a record that does not exist or is not allowed';
  if (code === '23505') return 'this record already exists';
  if (['22P02', '22003', '22007', '22008', '22001'].includes(code)) return 'a value has the wrong format or is too long';
  if (code === '42501') return 'your role is not allowed to do this';
  return '';
}
