/**
 * WHAT A SUSPENDED BRANCH CAN STILL DO — one list, read by the shell and
 * asserted against the worker's own gate (D142).
 *
 * WHY THIS IS A MODULE AND NOT COPY ON A PAGE. S7 draws two columns, Still
 * readable and Locked, and the Locked column is a claim about what the SERVER
 * refuses. A hand-typed copy of that claim is a fifth copy of a rule that lives
 * in `requireBranchNotSuspended`'s call sites, and the day somebody adds a sixth
 * gate the screen quietly stops describing the product. So `gatedIn` names the
 * route files, and `branch_shell_s7_s13.test.mjs` asserts that the set of worker
 * files calling the gate is EXACTLY the union of these — a new gate with no row
 * fails, and a row naming a file with no gate fails too.
 *
 * That is the sixth consolidation in this programme, and the same argument each
 * time: D127 one `GROUP BY role`, D128 one LIKE escaper, D130 one definition of
 * open, D131 one count, D138 one definition of what freezes an ADMIN, D140 one
 * zone formatter, and now one definition of what freezes a BRANCH.
 *
 * READS ARE NEVER GATED, AND THAT IS STRUCTURAL RATHER THAN A PROMISE.
 * `requireBranchNotSuspended` is called from write handlers only, and
 * `auth.ts`'s own header states the rule — *"IT NEVER GATES A READ"*. So the
 * Still-readable column below is not a list of exceptions somebody maintains;
 * it is a description of the four places a branch admin most needs to look
 * while they sort the suspension out.
 */

/**
 * Locked: the write families the worker actually refuses with 423.
 *
 * `gatedIn` is the evidence. Each name is a file under
 * `cloudflare-worker/src/routes/` that calls `requireBranchNotSuspended`.
 */
export const FROZEN = [
  {
    // D925: all partner administration writes freeze, including termination.
    row: 'Partner invitations',
    note: 'Creating, resending and revoking invitations, activating or terminating deals, changing firm links, choosing a firm’s main account and directory decisions are frozen. Invitations, agreements and deals remain readable.',
    gatedIn: ['admin_partners.ts', 'partner_firm_access.ts'],
  },
  {
    // D260 — "Every queue frozen" was never true: Approvals has eleven lanes
    // since D215, and four of them have no gate. The row now names both sides.
    // D1041 (#2889) adds eight lanes: four gated, three not, and KYB undecided.
    row: 'Approvals',
    note: 'LP applications, referrals, strategic referral access, Spin-Out moderation, KYC, KYB, perk listings, Spin-Out Lab hosts and wellbeing expert verdicts are frozen, approve and reject alike. Naming a reviewer on the board is frozen too. Items keep their SLA age, so nothing looks fresh when it unfreezes. Partner profiles, Exploring, Best-Fit consultations, due diligence, co-marketing pitches, articles and score flags are not frozen.',
    gatedIn: ['admin_lp_applications.ts', 'refer_earn.ts', 'spinout_moderation.ts', 'kyc.ts', 'kyb_admin.ts', 'perks.ts', 'lab_hosts.ts', 'wellbeing.ts', 'branch_approval_assignments.ts', 'admin_approvals.ts'],
    // D1040: HQ inbox assignments use the same frozen branch write.
  },
  {
    // D260 — the older application decide in admin.ts writes the same cohort
    // queue, so "admissions closed" was true of one door only until it gated.
    //
    // D511 — graduation certificates too. Revoking one is not a takedown of the
    // branch's own content: it changes a graduate's credential on the public
    // verification page, so it freezes with issuing.
    //
    // D960 — mentor cohort access too, both ways: giving a mentor a cohort's
    // founders and ending it are each an act on who can read founder data.
    //
    // D945 — moving an applicant to another cohort, bulk decisions and admit
    // without an application are admissions too (admin_lab_writes.ts).
    //
    // D985 — a second gate stands behind the freeze on the writes that start
    // something under a program: the branch's licence must hold the program,
    // not paused, not ended and inside its dates. `grantGatedIn` names the
    // route files that call `programRefusal`, and
    // `program_grant_gate_d985.test.mjs` asserts it against the worker the way
    // `gatedIn` is asserted. Rejections, takedowns and the running cohort's
    // grace and overrides need no grant.
    //
    // D959 — giving an investor access to a cohort, ending it and sending its
    // cohort NDA (admin_investor_cohorts.ts). No program grant gates it: no
    // branch holds Investor cohorts.
    //
    // D10646 — a perk's dated terms (perk_value.ts) and the reports of what a
    // claim was worth (perk_use.ts), the founder's own report included.
    row: 'Programs',
    note: 'Cohort and Spin-Out Lab admissions closed, by the cohort queue and by the older application decide alike, with moves to another cohort, bulk decisions and admitting without an application. Lab grace, overrides, settings, force-proceed and host decisions, including revocation, are frozen. Graduation certificates cannot be issued or revoked. No mentor can be given, or lose, access to a cohort, and no investor can be given access to one, lose it or be sent its NDA. Perk reviews and feature changes are frozen too; listings and claims remain readable. Recording or verifying a provider’s perk terms, and sending, correcting or deciding a report of perk use, are frozen as well. The running cohort continues to its end date — its week decisions are not frozen, because the founders in it did nothing. Outside a suspension, admissions, host approvals, certificate issues, mentor assignments, perk approvals and Refer & Earn acceptances also need the program in this studio’s licence: granted by HQ, not paused, and inside its dates.',
    gatedIn: ['admin_cohort.ts', 'admin_lab_writes.ts', 'admin.ts', 'lab_hosts.ts', 'spinout_certificates.ts', 'advisors_cohorts.ts', 'perks.ts', 'perk_value.ts', 'perk_use.ts', 'admin_investor_cohorts.ts'],
    grantGatedIn: ['admin.ts', 'admin_cohort.ts', 'admin_lab_writes.ts', 'advisors_cohorts.ts', 'lab_hosts.ts', 'perks.ts', 'refer_earn.ts', 'spinout_certificates.ts'],
  },
  {
    // D260 — the admin acts that decide an account's access: both KYC
    // verdicts, the grant of limited access, and the two Lab admissions.
    // Revoking limited access is a takedown and stays open, as FREEZE_RULE says.
    row: 'Access',
    note: 'No KYC verdict, no grant of limited access, and no admission to the Spin-Out Lab. Revoking limited access still works.',
    gatedIn: ['admin.ts', 'kyc.ts'],
  },
  {
    // D1230 (#3238): recording the review of a sanctions match is a compliance
    // verdict, so it freezes as KYC's do. Sending a KYC case to HQ is in kyc.ts,
    // already on the Access row; HQ's own decision is HQ's, not the branch's.
    row: 'Compliance',
    // D6139 (#6139): deciding an investor's accreditation letter is a
    // compliance verdict too, so a suspended branch cannot record one.
    note: 'No review of a sanctions match is recorded, no KYC case is sent to HQ, and no accreditation letter is accepted or sent back. Screenings and letters already recorded stay readable.',
    gatedIn: ['trust.ts', 'kyc.ts', 'trust_accreditation.ts'],
  },
  {
    // D303 — Wellbeing joined the other three Community consoles behind
    // this gate: a new resource, an un-hidden expert or a freshly verified
    // one are all "something new under the brand"; a takedown (delete a
    // resource, hide an expert, remove a verification) still works.
    row: 'Community',
    note: 'Events, jobs, circles and Wellbeing cannot be published, verified or restored. Existing pages stay up, and a takedown still works.',
    gatedIn: ['admin_events.ts', 'admin_jobs.ts', 'admin_circles.ts', 'wellbeing.ts'],
  },
];

/**
 * THE RULE THAT DECIDED WHICH COMMUNITY WRITES FREEZE, because "Community" is
 * three files and fifteen handlers and only seven of them are gated.
 *
 * A suspended branch may not put anything NEW under the brand, and may still
 * take things DOWN. So `approve`, `publish`, `feature` and the two circle
 * writes that can set `published` are refused; `reject`, `unpublish`, `cancel`,
 * `delete` and an event's capacity edit are not. Freezing a takedown would trap
 * a frozen branch with content under its own brand that it cannot remove, which
 * is a worse outcome than the freeze it implements — and the canvas asks for
 * exactly this split: *"Events, jobs and circles cannot be published. Existing
 * pages stay up."*
 */
export const FREEZE_RULE =
  'A suspended branch cannot publish, approve or feature anything new. Taking something down in Community still works. Partner administration changes, including deal termination, remain frozen.';

/** Still readable: where a branch admin looks while the suspension stands. */
export const STILL_READABLE = [
  { row: 'Accounts', note: 'Every account and its seat basis, read-only.' },
  { row: 'Contracts', note: 'Signed agreements and their envelopes.' },
  { row: 'Insights', note: 'Your figures to the day of suspension. The HQ benchmark stops updating; its "as of" shows why.' },
  { row: 'Settings', note: 'Staff and roles remain editable — the people who will lift this need to be able to sign in.' },
];

/**
 * DRAWN BY THE CANVAS AND DELIBERATELY NOT DRAWN HERE, with the measurement
 * that decided it.
 *
 * S7's fourth Locked row reads *"Seat assignment — Assign and release removed,
 * not greyed."* There is nothing to remove: `seat_assignments` has **no
 * migration** (zero hits in `cloudflare-worker/sql/`, and it is not in the
 * baseline), **no route**, and **no `api.js` method**. Its only trace in the
 * worker is a comment at `routes/licence.ts` recording that the store was
 * promised and never built — D127 and D129 chose a different design, where
 * seats-used is counted from `users.role` and `seats_used_basis` says so on
 * screen.
 *
 * Drawing a freeze on a control that does not exist is the same false claim
 * this programme has now deleted three times (D129's seat store, D131's six S1
 * blocks, D140's adjustable dates). So it is recorded here instead, and the
 * test asserts this list stays empty of anything that DOES have a gate.
 */
export const NOT_BUILT = [
  {
    row: 'Seat assignment',
    why: 'There is no seat ledger to freeze: `seat_assignments` has no migration, no route and no api method. Seats used is counted from roles (D127/D129).',
  },
];
