/**
 * D6711 part 4 (#6711): the two writes that ask a partner firm to delete what it read, besides D6710's reassignment.
 * A founder's consent withdrawal asks the firm the consent named; HQ's close asks every firm that held the case.
 *
 * Each statement records a `formation_partner_notices` row with `delivery = 'awaiting_counsel'`, as D6710's
 * reassignment does: nothing reaches the firm until HQ sends it with counsel-approved wording
 * (`PARTNER_NOTICE_WORDING`, null today; the owner's answer A of 2026-12-03). The partner routes list only sent
 * notices (D6711-p2 § Notices), so a recorded request is invisible to the firm until then.
 *
 * Only a firm that could read the case's people or documents is asked: an `accepted` assignment (reads 'full'), or a
 * `completed` one (it read them before it finished). An unanswered offer read a redacted case and holds nothing. The
 * kind is D6710's default, `deletion_request`. One unsent request per assignment is enough: a second producer adds
 * nothing while the first is still awaiting counsel.
 *
 * Each builder returns one statement for the caller's own batch, after the write it follows, so the request is
 * recorded only when that write commits.
 */
/** The firm named by the consent the founder just withdrew (`formation_case_consents.partner_id` is `formation_partners.partner_id`). */
export function consentWithdrawnNotice(db: D1Database, caseId: number, consentId: number, requestedBy: number): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO formation_partner_notices (case_id, assignment_id, formation_partner_id, kind, delivery, requested_by, requested_at)
     SELECT a.case_id, a.id, a.formation_partner_id, 'deletion_request', 'awaiting_counsel', ?, datetime('now')
       FROM formation_case_assignments a
       JOIN formation_partners fp ON fp.id = a.formation_partner_id
       JOIN formation_case_consents t ON t.case_id = a.case_id AND t.id = ? AND t.partner_id = fp.partner_id AND t.withdrawn_at IS NOT NULL
      WHERE a.case_id = ? AND a.state IN ('accepted', 'completed')
        AND NOT EXISTS (SELECT 1 FROM formation_partner_notices n
                         WHERE n.assignment_id = a.id AND n.kind = 'deletion_request' AND n.delivery = 'awaiting_counsel')`,
  ).bind(requestedBy, consentId, caseId);
}

/** Every firm that held the case HQ just closed, whichever service it held it for. */
export function caseClosedNotices(db: D1Database, caseId: number, requestedBy: number): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO formation_partner_notices (case_id, assignment_id, formation_partner_id, kind, delivery, requested_by, requested_at)
     SELECT a.case_id, a.id, a.formation_partner_id, 'deletion_request', 'awaiting_counsel', ?, datetime('now')
       FROM formation_case_assignments a
      WHERE a.case_id = ? AND a.state IN ('accepted', 'completed')
        AND NOT EXISTS (SELECT 1 FROM formation_partner_notices n
                         WHERE n.assignment_id = a.id AND n.kind = 'deletion_request' AND n.delivery = 'awaiting_counsel')`,
  ).bind(requestedBy, caseId);
}
