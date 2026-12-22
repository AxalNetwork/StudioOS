/**
 * D10408 (#10408) — the `network.relationships` reader: the relationships a venture's team has chosen to share with
 * that team, for an agent's run about that venture. It adds one rule, narrower: the member was told that agents are included. The rows come from
 * `relationships.ts` `sharedWithTeam`, which reads only the `shared_relationships` projection through D1356's joined
 * statement, as the agent's sponsor: the sponsor is on the project's team, the owning member is on it too, and that
 * member's share with it is effective now.
 *
 * It answers a contact's name, company, title, connected-on date and vouching source, and the display name of the
 * member who shared it. Never an email, phone, URL, note, follow-up or user id: the projection has no such column.
 * A run about no project has no team to read as, so it is `withheld`; a failed query throws.
 */
import type { Env } from '../../types';
import { sharedWithTeam } from '../relationships';
import { coverageOf, withheld, type ReadContext } from './reads';

export const RELATIONSHIP_LIMIT = 40;
const cut = (v: string | null, n: number) => (v == null ? null : String(v).slice(0, n));
/** An account whose name was never set can carry its email as the name. That is not a display name. */
const displayName = (v: string | null) => (v && !v.includes('@') ? cut(v, 120) : null);

// A function declaration, not a const: `reads.ts` registers it while the two modules are still loading each other.
export async function networkRelationships(env: Env, c: ReadContext) {
  if (!c.projectId) return withheld('Relationships are shared with a venture\'s team, and this run is about no venture.');
  const sponsor = Number(c.agent?.sponsor_user_id);
  const reader = c.runUid ? `run:${c.runUid}` : `agent:${Number(c.agent?.id)}`;
  const read = Number.isSafeInteger(sponsor) && sponsor > 0 ? await sharedWithTeam(env, sponsor, `project:${c.projectId}`, reader, RELATIONSHIP_LIMIT) : null;
  if (!read) return withheld('Only the venture\'s team reads the relationships shared with it.');
  const records = read.rows.map((r) => ({
    ref: `relationship:${r.contact_id}`, name: cut(r.name, 160), company: cut(r.company, 160), title: cut(r.title, 160),
    connected_on: r.connected_on, source: r.source, shared_by: displayName(r.teammate_name),
  }));
  return { records, coverage: coverageOf(records.length, read.total), source: 'shared_relationships' };
}
