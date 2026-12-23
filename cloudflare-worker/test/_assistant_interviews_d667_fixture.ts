/**
 * D667 (#1497) shared world, moved out of assistant_interviews_d667.test.ts by
 * #10257 so mcp_authorization_d669 can reuse it without re-running d667's tests
 * in its own process. Nothing here registers a test.
 */
import { applyAcceptRetryKeys } from './_accept_retry_keys.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aiBudgetFixture } from './_ai_budget_fixture.mjs';
import { applyEngineSchema } from './_engine_schema.mjs';
import { createJWT } from '../src/auth.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { ToolError, type AssistantGrant } from '../src/services/assistantInterviews.ts';
import { applySessionTranslationColumns } from './_session_translation_columns.mjs';

const BASELINE = readFileSync(new URL('../sql/schema_baseline.sql', import.meta.url), 'utf8');
const mig = (name: string) => readFileSync(new URL(`../sql/migrations/${name}`, import.meta.url), 'utf8');

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ME = 2, OTHER = 3, FOUNDER = 9;
const PROJECT = 7, OTHER_PROJECT = 8, TWIN_A = 11, TWIN_B = 12;
const COMPANY = 70, OTHER_COMPANY = 80, TWINS = 90, UNLINKED = 95, NOT_MINE = 96;
const NOW = new Date(Date.now() - 60 * 60_000).toISOString(); // clock-ok: relative

const GRANT: AssistantGrant = { userId: ME, companies: [PROJECT, TWIN_A, TWIN_B, 13, 14], clientId: 'client-gpt', clientName: 'ChatGPT' };

function world(reply: (model: string, input: any) => any = () => ({ response: '{"placements":[]}' })) {
  const { DB, db } = aiBudgetFixture();
  db.exec(`
    ALTER TABLE users ADD COLUMN founder_id INTEGER;
    ALTER TABLE users ADD COLUMN spinout_lab_active INTEGER DEFAULT 0;
    UPDATE users SET founder_id = ${FOUNDER} WHERE id = ${ME};
    CREATE TABLE user_sessions (jti TEXT, user_id INTEGER, revoked_at TEXT, step_up_due_at TEXT, last_seen_at TEXT);
    INSERT INTO user_sessions (jti, user_id) VALUES ('jti-${ME}', ${ME}), ('jti-${OTHER}', ${OTHER});
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, founder_id INTEGER, company_id INTEGER, deleted_at TEXT);
    INSERT INTO projects (id, name, founder_id, company_id) VALUES
      (${PROJECT}, 'Ledger tool', ${FOUNDER}, ${COMPANY}),
      (${OTHER_PROJECT}, 'Someone else', 99, ${OTHER_COMPANY}),
      (${TWIN_A}, 'Twin A', ${FOUNDER}, ${TWINS}),
      (${TWIN_B}, 'Twin B', ${FOUNDER}, ${TWINS}),
      (13, 'Not linked', ${FOUNDER}, ${UNLINKED}),
      (14, 'Linked, not founded', 99, ${NOT_MINE});
    CREATE TABLE companies (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO companies VALUES (${PROJECT}, 'Unrelated company with colliding id');
    INSERT INTO projects VALUES (15, 'Collision venture', ${FOUNDER}, ${PROJECT}, NULL);
    CREATE TABLE user_company_links (user_id INTEGER, company_id INTEGER);
    INSERT INTO user_company_links VALUES (${ME}, ${COMPANY}), (${ME}, ${TWINS}), (${ME}, ${NOT_MINE}), (${OTHER}, ${OTHER_COMPANY});
    CREATE TABLE discovery_interviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER, interviewee_name TEXT NOT NULL, interviewee_role TEXT,
      interview_date TEXT, notes TEXT, hypotheses_json TEXT, pains_json TEXT, icp_fit TEXT,
      transcript TEXT, transcribed_at TEXT, transcribed_by_model TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      kind TEXT NOT NULL DEFAULT 'interview'
    );
    INSERT INTO discovery_interviews (id, project_id, interviewee_name) VALUES (501, ${OTHER_PROJECT}, 'Theirs'), (102, ${PROJECT}, 'Typed by hand');
    ALTER TABLE activity_logs ADD COLUMN project_id INTEGER;
    ALTER TABLE activity_logs ADD COLUMN entity_type TEXT;
    ALTER TABLE activity_logs ADD COLUMN entity_id TEXT;
  `);
  for (const t of ['waitlist_signups', 'metric_targets', 'competitor_analyses', 'competitor_candidates',
    'competitor_sources', 'competitor_signals']) db.exec(tableFromBaseline(BASELINE, t));
  db.exec(mig('202612230755_7836_competitor_candidate_identity_leads.sql')); // D7836: a candidate's stored identity, and leads
  for (const m of ['106_pain_groups.sql', '211_founder_validate_evidence.sql', '214_validate_proposals.sql',
    '246_fills_the_blanks_everywhere.sql', '438_interview_sessions.sql', '439_validate_proposals_structuring.sql',
    '440_validate_cycle_stores.sql', '446_interview_structure_receipts.sql', '447_assistant_interviews.sql',
    // D685: the session's talking points, which deleteSession now deletes.
    '452_record_session_setup.sql', '202611071550_session_setup_complete.sql', '453_interview_processing.sql']) {
    db.exec(mig(m));
  }
  applyAcceptRetryKeys(db); // D5352
  applySessionTranslationColumns(db); // D857: migration 527's segment columns
  // D754 (#1893): deleteSession also deletes the session's chat consents and frees
  // the chat that pointed at it: 449's thread table, then 488.
  db.exec(mig('449_interview_channels.sql').split(';')
    .filter((sql) => /CREATE TABLE IF NOT EXISTS channel_threads \(/.test(sql)).map((sql) => `${sql};`).join('\n'));
  db.exec(mig('488_channel_consents.sql'));
  // D757: the Validate engine's schema (487, 465, 453 and the re-scope's columns).
  applyEngineSchema(db);
  const env: any = {
    JWT_SECRET,
    ENVIRONMENT: 'development',
    DB,
    AI: {
      run: async (model: string, input: any) => {
        if (/guard/.test(model)) return { response: 'safe' };
        return reply(model, input);
      },
    },
  };
  return { env, db };
}

const count = (db: any, table: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);

async function refused(p: Promise<unknown>, status: number, code?: string) {
  const err = await p.then(() => null, (e) => e);
  assert.ok(err instanceof ToolError, `expected a ToolError ${status}, got ${err}`);
  assert.equal(err.status, status, `${err.code}: ${err.sentence}`);
  if (code) assert.equal(err.code, code);
  return err as ToolError;
}

async function call(env: any, app: any, method: string, path: string, body?: unknown, id = ME) {
  const token = await createJWT(env, id, `u${id}@example.test`, 'founder', undefined, `jti-${id}`);
  const res = await app.request(path, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);
  return { status: res.status, json: await res.json().catch(() => null) as any };
}

const TRANSCRIPT = [
  { speaker: 'Founder', text: 'How do you reconcile invoices today?', start_ms: 0 },
  { speaker: 'Interviewee', text: 'By hand, every Friday.   It takes my whole afternoon and I hate it.', start_ms: 4000 },
  { speaker: 'Interviewee', text: 'We looked at Ledgerly but it was too expensive.', start_ms: 12000 },
  { speaker: 'Interviewee', text: 'If it worked I would pay for it tomorrow.', start_ms: 20000 },
];

const ARGS = () => ({
  company: PROJECT,
  channel: 'video',
  occurred_at: NOW,
  interviewee: { label: 'Finance lead', role: 'Head of finance', company: 'Logistics firm' },
  consent: { status: 'given', method: 'verbal', recorded_at: NOW },
  transcript: TRANSCRIPT,
  summary: 'They reconcile by hand weekly and would pay to stop.',
});

export {
  BASELINE, mig, JWT_SECRET, ME, OTHER, FOUNDER, PROJECT, OTHER_PROJECT, TWIN_A, TWIN_B, COMPANY, OTHER_COMPANY, TWINS, UNLINKED, NOT_MINE, NOW, GRANT, world, count, refused, call, TRANSCRIPT, ARGS,
};
