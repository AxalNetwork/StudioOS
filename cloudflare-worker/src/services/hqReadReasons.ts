/**
 * HQ · the sentences a Super Admin reads when one of HQ's own stores could not
 * be read (D8727 part 3, the ◇ on the Studio Home HQ Super Admin canvas).
 *
 * These reasons used to name a table and a migration ("The hq_escalations
 * table could not be read on this database (migration 259)"). They reach a
 * person: HQ home, Support's queue, the approval-age figure and the escalation
 * lane all print or relay them. A table name and a migration number tell that
 * person nothing they can act on, so each route now sends one of these plain
 * sentences and writes which store failed, with the error, to its log.
 *
 * Each still says the read FAILED and that the answer is unknown, never empty:
 * an unreadable store is not a quiet one.
 */

/** HQ home's escalation card and the escalation lane (`GET /admin/escalations`). */
export const ESCALATIONS_UNREADABLE_SHORT = 'HQ’s escalation board could not be read.';

/** Support's queue, which also says what the failure leaves unknown. */
export const ESCALATIONS_UNREADABLE_LONG =
  'HQ’s escalation board could not be read, so what the branches have raised is unknown — not nothing.';

/** HQ home's ticket tile (`queue`). */
export const TICKETS_UNREADABLE = 'HQ’s support tickets could not be read, so the open count is unknown — not zero.';

/** The approval-age figure (H15), when the escalation history is unreadable. */
export const ESCALATION_LOG_UNREADABLE =
  'HQ’s escalation history could not be read, so no answer time is measured for it.';

/** The escalation lane's licence-kind check (D267). */
export const LICENCE_KINDS_UNREADABLE =
  'The licence ledger could not be read, so no row here was checked against the kind of licence its branch runs under.';
