/**
 * D8527 (#8527) — what `server.ts` seeds for `venturespace_stale_access_8527.spec.mjs`: for each scenario, its own
 * copy of three accounts, so one scenario's revocation, archive or move never reaches another's:
 *
 *   A  owns Northwind and Southwind (primary admin of both) and the venture, which sits in Northwind;
 *   B  is a Member of Northwind and holds a co-founder seat on the venture; one data-room file is shared with it;
 *   C  has no access to any of it.
 *
 * `review` is D7736's (`study_review_7736.spec.mjs`): A owns a study linked to the venture and B reviews it.
 * `packet` is D10613's (`research_packet_10613.spec.mjs`): the same, with C a co-founder too.
 * `review_case` is D10633's (`review_cases_10633.spec.mjs`): the same three people, A's study with four funds, one open
 * diligence request on the venture, and one open Office Hours follow-up of A's.
 *
 * Each account finished onboarding, so the app's wizard gate lets it in. Sessions are minted by the Worker's own
 * `createJWT`, without a `jti`, so no `user_sessions` row is needed. Every person, company and file is made up.
 *
 * From frontend/tests/visual/README.md (moved by #6472): What `server.ts` seeds for that spec: per
 * scenario and width, an owner of two companies, a member with a co-founder seat and a data-room
 * file, and a stranger; made-up names
 */
import { createJWT } from '../../../cloudflare-worker/src/auth.ts';

export const VENTURESPACE_SCENARIOS = ['revoke', 'late', 'archive', 'move', 'switch', 'back', 'review', 'packet', 'review_case'] as const;
export const VENTURESPACE_WIDTHS = [1440, 390] as const;

type Account = { token: string; user: Record<string, unknown> };
export type VentureSpaceCase = {
  scenario: string; width: number; projectId: number; projectName: string; fileUid: string; projectUid: string;
  north: { id: number; uid: string; name: string }; south: { id: number; uid: string; name: string };
  a: Account; b: Account; c: Account;
};

export async function seedVentureSpace(db: any, env: any): Promise<VentureSpaceCase[]> {
  const out: VentureSpaceCase[] = [];
  let n = 0;
  for (const scenario of VENTURESPACE_SCENARIOS) {
    for (const width of VENTURESPACE_WIDTHS) {
      n += 1;
      const base = 85270 + n * 10; // user ids base+1..3, companies base+1..2, venture base
      const ids = { a: base + 1, b: base + 2, c: base + 3 };
      const founderIds = { a: base * 10 + 1, b: base * 10 + 2, c: base * 10 + 3 };
      const names = { a: `Ada Made-up ${n}`, b: `Ben Made-up ${n}`, c: `Cy Made-up ${n}` };
      const email = (k: string) => `venturespace-${k}-${n}@example.invalid`;
      for (const k of ['a', 'b', 'c'] as const) {
        db.prepare("INSERT INTO users (id, uid, role, name, email, is_active, founder_id, subscription_tier, created_at) VALUES (?, ?, 'founder', ?, ?, 1, ?, 'studio', '2026-09-01 09:00:00')")
          .run(ids[k], `vs-${k}-${n}`, names[k], email(k), founderIds[k]);
        db.prepare("INSERT INTO onboarding_progress (user_id, flow, step, total_steps, completed_at) VALUES (?, 'founder', 3, 3, '2026-09-01 09:00:00')").run(ids[k]);
      }
      const north = { id: base + 1, uid: `vs-north-${n}`, name: `Northwind Made-up ${n}` };
      const south = { id: base + 2, uid: `vs-south-${n}`, name: `Southwind Made-up ${n}` };
      for (const co of [north, south]) {
        db.prepare("INSERT INTO company_profiles (id, uid, company_name, created_at, updated_at) VALUES (?, ?, ?, '2026-09-01 09:00:00', '2026-09-01 09:00:00')").run(co.id, co.uid, co.name);
        db.prepare("INSERT INTO user_company_links (uid, company_id, user_id, role_in_company, is_primary_admin, created_at) VALUES (?, ?, ?, 'Owner', 1, '2026-09-01 09:00:00')")
          .run(`vs-l-${co.uid}-a`, co.id, ids.a);
      }
      db.prepare("INSERT INTO user_company_links (uid, company_id, user_id, role_in_company, is_primary_admin, created_at) VALUES (?, ?, ?, 'Member', 0, '2026-09-02 09:00:00')")
        .run(`vs-l-${north.uid}-b`, north.id, ids.b);
      const projectId = base;
      const projectUid = `vs-venture-${n}`;
      const projectName = `Made-up Venture ${n}`;
      db.prepare("INSERT INTO projects (id, uid, name, founder_id, company_id, stage, created_at) VALUES (?, ?, ?, ?, ?, 'seed', '2026-09-01 09:00:00')")
        .run(projectId, projectUid, projectName, founderIds.a, north.id);
      // A company keeps at least one project (#5454), so the move scenario leaves a second one behind. A's alone.
      db.prepare("INSERT INTO projects (id, uid, name, founder_id, company_id, stage, created_at) VALUES (?, ?, ?, ?, ?, 'seed', '2026-09-01 09:00:00')")
        .run(projectId + 5, `vs-second-${n}`, `Second Made-up ${n}`, founderIds.a, north.id);
      db.prepare("INSERT INTO project_members (project_id, user_id, role, status, accepted_at) VALUES (?, ?, 'owner', 'accepted', '2026-09-01 09:00:00')").run(projectId + 5, ids.a);
      db.prepare("INSERT INTO project_members (project_id, user_id, role, status, accepted_at) VALUES (?, ?, 'owner', 'accepted', '2026-09-01 09:00:00')").run(projectId, ids.a);
      db.prepare("INSERT INTO project_members (project_id, user_id, role, status, accepted_at) VALUES (?, ?, 'cofounder', 'accepted', '2026-09-02 09:00:00')").run(projectId, ids.b);
      // D10613: a packet names a reviewer and a recipient, so C is a co-founder in that scenario alone.
      // D10633: so is C there, for the reviewer a case is reassigned to.
      if (scenario === 'packet' || scenario === 'review_case') db.prepare("INSERT INTO project_members (project_id, user_id, role, status, accepted_at) VALUES (?, ?, 'cofounder', 'accepted', '2026-09-02 09:00:00')").run(projectId, ids.c);
      const fileUid = `vs-file-${n}`;
      db.prepare("INSERT INTO data_room_files (uid, project_id, name, r2_key, visibility) VALUES (?, ?, 'Made-up plan.pdf', ?, 'open')")
        .run(fileUid, projectId, `data-room/${projectUid}/plan.pdf`);
      if (scenario === 'review_case') seedReviewCase(db, { base, projectId, name: projectName, a: ids.a, studyUid: `rc-study-${width}` });
      const account = async (k: 'a' | 'b' | 'c'): Promise<Account> => ({
        // No `jti`: a jti binds the token to a `user_sessions` row, which this seed has no need to write.
        token: await createJWT(env, ids[k], email(k), 'founder'),
        user: { id: ids[k], role: 'founder', name: names[k], email: email(k), founder_id: founderIds[k] },
      });
      out.push({ scenario, width, projectId, projectName, projectUid, fileUid, north, south, a: await account('a'), b: await account('b'), c: await account('c') });
    }
  }
  return out;
}

/** D10633: what A sends for review. Funds A, B and D are shortlisted; the spec changes them by the page's own routes. */
function seedReviewCase(db: any, v: { base: number; projectId: number; name: string; a: number; studyUid: string }) {
  const { base, a } = v;
  db.prepare("INSERT INTO research_projects (id, uid, owner_user_id, title, question, objective, created_by) VALUES (?, ?, ?, 'Made-up seed investors', 'Which investors first?', 'Pick who to approach', ?)").run(base, v.studyUid, a, a);
  db.prepare("INSERT INTO research_studies (project_id, owner_user_id, product, venture_project_id, created_by) VALUES (?, ?, 'Made-up sensors', ?, ?)").run(base, a, v.projectId, a);
  const funds: Array<[string, string, string]> = [['a', 'Leads seed rounds in the made-up sector', 'shortlisted'], ['b', 'Stated thesis fits', 'shortlisted'], ['c', 'First cheque fits the round', 'considering'], ['d', 'Backed two made-up peers', 'shortlisted']];
  funds.forEach(([letter, reason, status], i) => {
    const id = base * 10 + i;
    db.prepare("INSERT INTO research_project_subjects (id, project_id, owner_user_id, kind, directory_uid, name, created_by) VALUES (?, ?, ?, 'fund', ?, ?, ?)").run(id, base, a, `rc-fund-${letter}`, `Made-up Fund ${letter.toUpperCase()}`, a);
    db.prepare("INSERT INTO research_project_subject_notes (subject_id, rationale, private_note, status) VALUES (?, ?, 'Made-up note for the owner alone', ?)").run(id, reason, status);
  });
  db.prepare("INSERT INTO dd_cases (id, uid, subject_type, subject_id, subject_label, owner_user_id) VALUES (?, ?, 'project', ?, ?, ?)").run(base, `rc-dd-${base}`, v.projectId, v.name, a);
  db.prepare("INSERT INTO dd_requests (id, case_id, title, details, created_by_user_id) VALUES (?, ?, 'Made-up customer contracts', 'Made-up request details', ?)").run(base, base, a);
  db.prepare("INSERT INTO partners (id, name, email) VALUES (?, 'Made-up partner firm', ?)").run(base, `rc-partner-${base}@example.invalid`);
  db.prepare("INSERT INTO partner_office_hour_slots (id, uid, partner_id, starts_at, ends_at) VALUES (?, ?, ?, '2026-10-16T10:00:00Z', '2026-10-16T10:30:00Z')").run(base, `rc-slot-${base}`, base);
  db.prepare("INSERT INTO partner_bookings (id, uid, slot_id, partner_id, founder_user_id, status) VALUES (?, ?, ?, ?, ?, 'completed')").run(base, `rc-booking-${base}`, base, base, a);
  db.prepare("INSERT INTO partner_booking_action_items (id, booking_id, title, created_by_user_id, created_by_role) VALUES (?, ?, 'Have a co-founder check the shortlist', ?, 'founder')").run(base, base, a);
}
