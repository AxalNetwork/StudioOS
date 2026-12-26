/**
 * D6709 (#6709) — the recorded facts of a formation case its founder may read, for the case tracker:
 * how it closed, its filings, its registration and the pack's after-registration items.
 *
 * Every key is present only when the record exists, so an absent key reads "Not recorded" on the screen.
 * Nothing here is computed or guessed, and no key names the partner, a hold's reason, HQ's own reason for
 * closing, a withdrawal's reason or an event only HQ reads. No store records how long a case should take,
 * so there is no `expected_days` key.
 */
import type { Env } from '../types';

export interface FounderCase {
  id: number; stage: string; project_id: number | null; company_id: number | null;
  hold_reason: string | null; closed_at: string | null; close_reason: string | null;
}
interface FilingFacts {
  uid: string; kind: string; state: string; authority_name: string | null; reference: string | null; submitted_on: string | null;
  decided_on: string | null; rejection_reason: string | null; registration_number: string | null;
  certificate_uid: string | null; query_on: string | null; query_note: string | null;
}
export interface FounderFiling {
  uid: string; registry: string | null; reference: string | null; submitted_on: string | null; state?: string;
  query?: string; query_on?: string;
}
export interface FounderFacts {
  closed?: { reason: 'cancelled' | 'rejected' | 'not_taken'; at: string | null; recorded_reason?: string; case_open?: true };
  filings: FounderFiling[];
  registration?: Record<'registry' | 'number' | 'registry_date' | 'certificate_document_uid' | 'legal_name' | 'company_uid', string | null>;
  after_registration?: { key: string; title: string; line: string | null }[];
}

const REGISTERED = new Set(['registered', 'activating', 'handed_off']);

// The latest question asked of a filing; its certificate only when the case shows that document to everyone.
const FILINGS_SQL = `SELECT f.uid, f.kind, f.state, f.authority_name, f.reference, f.submitted_on, f.decided_on, f.rejection_reason, f.registration_number,
    (SELECT d.uid FROM formation_case_documents cd JOIN documents d ON d.id = cd.document_id
      WHERE cd.case_id = f.case_id AND cd.document_id = f.certificate_document_id AND cd.class = 'certificate' AND cd.visible_to = 'all') AS certificate_uid,
    q.occurred_on AS query_on, CASE WHEN json_valid(q.detail_json) THEN json_extract(q.detail_json, '$.note') END AS query_note
  FROM formation_filings f
  LEFT JOIN formation_filing_events q ON q.id = (SELECT MAX(e.id) FROM formation_filing_events e WHERE e.filing_id = f.id AND e.to_state = 'queried')
  WHERE f.case_id = ? ORDER BY f.id DESC`;
// The company the case's order registered, in formationState.ts's order: the project can move to another company later.
const COMPANY_SQL = `SELECT uid, legal_name FROM company_profiles
  WHERE id = COALESCE(
    (SELECT COALESCE(i.company_id, i.subject_company_id) FROM formation_case_orders o JOIN incorporations i ON i.id = o.incorporation_id
      WHERE o.case_id = ? ORDER BY o.id DESC LIMIT 1),
    ?, (SELECT company_id FROM projects WHERE id = ?)) AND archived_at IS NULL`;

/** One filing as the founder reads it; null for one that has not been submitted. While the case is held, no
 *  filing carries its outcome: withholding only a rejection would say it by the gap. */
function founderFiling(f: FilingFacts, registered: boolean, held: boolean): FounderFiling | null {
  if (!f.submitted_on) return null;
  const queried = f.state === 'queried';
  const sent = { uid: f.uid, registry: f.authority_name, reference: f.reference, submitted_on: f.submitted_on };
  if (held && !registered) return sent;
  // A partner records an acceptance before HQ confirms it; until then the case is not registered.
  const state = queried ? 'registry_query' : f.state === 'accepted' && f.kind === 'incorporation' && !registered ? 'accepted_unconfirmed' : f.state;
  return { ...sent, state,
    ...(queried && f.query_note ? { query: f.query_note } : {}), ...(queried && f.query_on ? { query_on: f.query_on } : {}) };
}

function closedFacts(c: FounderCase, incorporation: FilingFacts | undefined): FounderFacts['closed'] {
  if (c.close_reason === 'cancelled') return { reason: 'cancelled', at: c.closed_at };
  if (c.close_reason === 'declined') return { reason: 'not_taken', at: c.closed_at };
  // A rejection leaves the case open for another attempt, so the newest attempt says it. A held case says only that it is held.
  const rejected = incorporation?.state === 'rejected' && (c.close_reason === 'rejected' || (!c.closed_at && !c.hold_reason));
  if (!rejected) return c.close_reason === 'rejected' ? { reason: 'rejected', at: c.closed_at } : undefined;
  return { reason: 'rejected', at: incorporation.decided_on, ...(incorporation.rejection_reason ? { recorded_reason: incorporation.rejection_reason } : {}),
    ...(c.closed_at ? {} : { case_open: true }) };
}

/** The items the registration seeded, as recorded on the case's `registered` stage; undefined when none were recorded. */
function packItems(evidence: string | null | undefined): FounderFacts['after_registration'] {
  let items: unknown;
  try { items = JSON.parse(evidence || 'null')?.pack_items; } catch { return undefined; }
  if (!Array.isArray(items)) return undefined;
  return items.filter((i) => typeof i?.key === 'string' && typeof i?.title === 'string')
    .map((i) => ({ key: i.key, title: i.title, line: typeof i.due_date === 'string' ? `Due ${i.due_date}` : null }));
}

export async function founderCaseFacts(env: Env, c: FounderCase): Promise<FounderFacts> {
  const registered = REGISTERED.has(c.stage);
  const [filings, company, stage] = await Promise.all([
    env.DB.prepare(FILINGS_SQL).bind(c.id).all<FilingFacts>(),
    registered ? env.DB.prepare(COMPANY_SQL).bind(c.id, c.company_id, c.project_id).first<{ uid: string; legal_name: string | null }>() : null,
    registered ? env.DB.prepare("SELECT evidence_json FROM formation_case_stages WHERE case_id = ? AND stage = 'registered' ORDER BY id DESC LIMIT 1")
      .bind(c.id).first<{ evidence_json: string | null }>() : null,
  ]);
  const rows = filings.results || [];
  const incorporation = rows.filter((f) => f.kind === 'incorporation');
  const closed = closedFacts(c, incorporation[0]);
  const accepted = registered ? incorporation.find((f) => f.state === 'accepted') : undefined;
  const after = packItems(stage?.evidence_json);
  return {
    ...(closed ? { closed } : {}),
    filings: rows.map((f) => founderFiling(f, registered, !!c.hold_reason)).filter((f) => f !== null),
    ...(accepted ? { registration: {
      registry: accepted.authority_name, number: accepted.registration_number, registry_date: accepted.decided_on,
      certificate_document_uid: accepted.certificate_uid, legal_name: company?.legal_name ?? null, company_uid: company?.uid ?? null,
    } } : {}),
    ...(after ? { after_registration: after } : {}),
  };
}
