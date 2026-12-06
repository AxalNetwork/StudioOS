/**
 * D6000 (#6000) — what `server.ts` seeds for `research_index_6000.spec.mjs`: one founder with two ventures.
 *
 *   Harbourline  seven interviews: two with a transcript ready to review, one reviewed, one whose transcription
 *                failed (its audio part stored), one logged by hand, a booking and a lead; a segment, a pain theme
 *                and two hypotheses, so a row shows what it informed.
 *   Stillwater   no interview at all (the empty index).
 *
 * The founder finished onboarding, so the app's wizard gate lets them in. The session is minted by the Worker's own
 * `createJWT`, without a `jti`. Every person, company and figure is made up; the server's clock is pinned
 * (2026-10-20), so the dates below are fixed.
 *
 * From frontend/tests/visual/README.md: D6000 (#6000): a founder's Customer research index on the real
 * Worker, one venture with every review state and one with none
 */
import { createJWT } from '../../../cloudflare-worker/src/auth.ts';

export const RESEARCH_INDEX = { founderUserId: 60001, founderId: 600010, project: 60001, empty: 60002 } as const;

export async function seedResearchIndex(db: any, env: any) {
  const { founderUserId: uid, founderId, project: P, empty: E } = RESEARCH_INDEX;
  const email = 'research-index-founder@example.invalid';
  db.prepare("INSERT INTO users (id, uid, role, name, email, is_active, founder_id, subscription_tier, created_at) VALUES (?, 'ri-founder', 'founder', 'Rafa Made-up', ?, 1, ?, 'studio', '2026-09-01 09:00:00')")
    .run(uid, email, founderId);
  db.prepare("INSERT INTO onboarding_progress (user_id, flow, step, total_steps, completed_at) VALUES (?, 'founder', 3, 3, '2026-09-01 09:00:00')").run(uid);
  for (const [id, name] of [[P, 'Harbourline Made-up'], [E, 'Stillwater Made-up']] as const) {
    db.prepare("INSERT INTO projects (id, uid, name, founder_id, stage, created_at) VALUES (?, ?, ?, ?, 'seed', '2026-09-01 09:00:00')").run(id, `ri-${id}`, name, founderId);
    db.prepare("INSERT INTO project_members (project_id, user_id, role, status, accepted_at) VALUES (?, ?, 'owner', 'accepted', '2026-09-01 09:00:00')").run(id, uid);
  }
  db.prepare("INSERT INTO customer_segments (id, project_id, name, name_norm) VALUES (60011, ?, 'Regional carriers', 'regional carriers')").run(P);
  db.prepare("INSERT INTO pain_groups (id, project_id, title) VALUES (60021, ?, 'Invoice matching')").run(P);
  db.prepare("INSERT INTO pain_group_aliases (project_id, group_id, phrase_norm, display_phrase) VALUES (?, 60021, 'matching invoices by hand', 'Matching invoices by hand')").run(P);
  db.prepare("INSERT INTO hypotheses (id, project_id, code, claim, sort_order) VALUES (60031, ?, 'H1', 'Made-up claim: invoices cost a day a week', 1), (60032, ?, 'H2', 'Made-up claim: finance leads buy', 2)").run(P, P);
  db.prepare("INSERT INTO hypothesis_pain_links (hypothesis_id, pain_group_id, direction) VALUES (60031, 60021, 'supports')").run();

  const interview = db.prepare(`INSERT INTO discovery_interviews (project_id, interviewee_name, interviewee_company, interview_date, pains_json, stage, segment_id, channel)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'video') RETURNING id`);
  const add = (name: string, company: string, date: string, o: { pains?: string[]; stage?: string; segment?: number } = {}) =>
    Number((interview.get(P, name, company, date, JSON.stringify(o.pains ?? []), o.stage ?? null, o.segment ?? null) as any).id);
  const ids = {
    ready1: add('Priya Made-up', 'Cargoline Made-up', '2026-10-18', { pains: ['Matching invoices by hand'], segment: 60011 }),
    ready2: add('Jonas Made-up', 'Nordfreight Made-up', '2026-10-06'),
    reviewed: add('Maya Made-up', 'Fleetwise Made-up', '2026-09-02', { segment: 60011 }),
    failed: add('Sam Made-up', 'Haulbase Made-up', '2026-09-28'),
    logged: add('Lena Made-up', 'Quayside Made-up', '2026-10-12'),
    booked: add('Tom Made-up', 'Portside Made-up', '2026-10-24', { stage: 'booked' }),
    lead: add('Ines Made-up', 'Riverbend Made-up', '2026-10-15', { stage: 'lead' }),
  };
  let n = 0;
  const session = (interviewId: number, status: string, processing: string | null = null) => {
    n += 1;
    const id = Number((db.prepare(`INSERT INTO interview_sessions (uid, interview_id, project_id, created_by_user_id, channel, status, processing_stage, consent_status, consent_method, expected_last_seq, setup_complete_at)
      VALUES (?, ?, ?, ?, 'video', ?, ?, 'given', 'verbal', 0, '2026-10-01 09:00:00') RETURNING id`).get(`ri-session-${n}`, interviewId, P, uid, status, processing) as any).id);
    db.prepare("INSERT INTO interview_session_chunks (session_id, seq, r2_key, mime, size_bytes) VALUES (?, 0, ?, 'audio/wav', 3)").run(id, `validate-audio/${uid}/ri-session-${n}/0.wav`);
    return id;
  };
  session(ids.ready1, 'transcribed');
  session(ids.ready2, 'structured');
  session(ids.reviewed, 'reviewed');
  const failedSession = session(ids.failed, 'stopped', 'failed');
  db.prepare("INSERT INTO hypothesis_evidence_links (uid, project_id, hypothesis_id, kind, ref_id, direction) VALUES ('ri-link-1', ?, 60032, 'interview', ?, 'supports')").run(P, String(ids.ready2));
  db.prepare("INSERT INTO interview_findings (uid, project_id, interview_id, module, kind, key_norm, payload_json) VALUES ('ri-f-1', ?, ?, 'customer-research', 'pain', 'one', '{}')").run(P, ids.reviewed);

  return {
    token: await createJWT(env, uid, email, 'founder'),
    user: { id: uid, role: 'founder', name: 'Rafa Made-up', email, founder_id: founderId },
    project: P, empty: E, failedSession,
  };
}
