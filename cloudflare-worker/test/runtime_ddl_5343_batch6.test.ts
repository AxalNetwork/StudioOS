/**
 * #5343 batch 6 (#4568 R2-04 follow-up): eleven service bootstraps off blind runtime ALTERs, through
 * `runSchemaGroups` (`util/schemaBootstrap.ts`), which runs each table's statements on its own.
 *
 *   services/landingPageSchema.ts         the brand kit, audiences and pages of a landing page
 *   services/discoveryInterviewSchema.ts  five helpers over `discovery_interviews`
 *   services/fills/provenance.ts          where an accepted fill came from
 *   services/jobBoardSchema.ts            the job board (local and preview only)
 *   services/profileExpansion.ts          the member profile (local and preview only)
 *   services/userSettings.ts, services/legalTemplateStore.ts, services/publicIds.ts,
 *   services/referralAttribution.ts, services/advisor/guardrails.ts, services/decks/axalSpinoutDemoDay.ts
 *
 * As batches 1 to 5: no ALTER and no duplicate-column error on the migrated schema across fresh
 * isolates; each missing column added once; a failure is never remembered as ready and is retried;
 * one table's failure does not hold back another's; two isolates together both succeed.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/runtime_ddl_5343_batch6.test.ts
 */
import test, { after as afterAll } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { ensureLandingPageBrandKitColumns } from '../src/services/landingPageSchema.ts';
import {
  ensureDiscoveryEvidenceColumns, ensureDiscoveryIcpFitColumn, ensureDiscoveryInterviewFeaturedColumn,
  ensureDiscoveryRecordingColumns, ensureDiscoveryValidationRatingColumns,
} from '../src/services/discoveryInterviewSchema.ts';
import { ensureFillProvenanceSchema, ensureProposalRunColumn, ensureRailProposalSourceColumns } from '../src/services/fills/provenance.ts';
import { ensureJobBoardSchema } from '../src/services/jobBoardSchema.ts';
import { ensureProfileExpansionSchema } from '../src/services/profileExpansion.ts';
import { ensureUserSettings } from '../src/services/userSettings.ts';
import { ensureLegalTemplatesSchema } from '../src/services/legalTemplateStore.ts';
import { ensurePublicIdColumns } from '../src/services/publicIds.ts';
import { ensureAttributionSchema } from '../src/services/referralAttribution.ts';
import { ensureAuditSchema, ensureGuardrailColumns } from '../src/services/advisor/guardrails.ts';
import { ensureSpinoutDeckSchema } from '../src/services/decks/axalSpinoutDemoDay.ts';
import jobs from '../src/routes/jobs.ts';
import jobsPublic from '../src/routes/jobs_public.ts';
import adminJobs from '../src/routes/admin_jobs.ts';

afterAll(() => removeMigratedDatabases());

/** A fresh isolate's binding over `db`: it records statements and errors, and may fail chosen statements. */
function isolate(db: DatabaseSync, fail?: (sql: string) => boolean) {
  const base = d1Over(db);
  const log = { alters: [] as string[], errors: [] as string[], sql: [] as string[] };
  const seen = (sql: string) => {
    log.sql.push(sql);
    if (/^\s*ALTER\b/i.test(sql)) log.alters.push(sql);
    if (fail?.(sql)) { log.errors.push('disk I/O error'); throw new Error('disk I/O error'); }
  };
  const wrap = (sql: string, st: any): any => {
    const track = (f: () => Promise<any>) => async () => {
      seen(sql);
      try { return await f(); } catch (e) { log.errors.push(String((e as Error).message)); throw e; }
    };
    return {
      bind: (...a: unknown[]) => wrap(sql, st.bind(...a)),
      run: track(() => st.run()), all: track(() => st.all()), first: (c?: string) => track(() => st.first(c))(),
    };
  };
  const DB = {
    prepare: (sql: string) => wrap(sql, base.prepare(sql)),
    batch: (s: any[]) => base.batch(s),
    exec: async (s: string) => { seen(s); return base.exec(s); },
  };
  return { env: { DB, ENVIRONMENT: 'development' } as any, log };
}
const columns = (db: DatabaseSync, t: string) => (db.prepare('SELECT name FROM pragma_table_info(?)').all(t) as any[]).map((r) => String(r.name));
const quiet = async <T>(f: () => Promise<T>): Promise<T> => {
  const [e, w] = [console.error, console.warn];
  console.error = () => {}; console.warn = () => {};
  try { return await f(); } finally { console.error = e; console.warn = w; }
};
const BAD = /duplicate column|too many columns/i;

/** Every bootstrap in the batch: one table it adds a column to, that column, and what reports it is usable. */
const BATCH: readonly (readonly [string, string, string, (env: any) => Promise<unknown>])[] = [
  ['landing pages', 'landing_pages', 'archived_at', ensureLandingPageBrandKitColumns],
  ['icp fit', 'discovery_interviews', 'icp_fit', ensureDiscoveryIcpFitColumn],
  ['evidence', 'discovery_interviews', 'interviewee_company', ensureDiscoveryEvidenceColumns],
  ['recording', 'discovery_interviews', 'transcribed_by_model', ensureDiscoveryRecordingColumns],
  ['rating', 'discovery_interviews', 'validation_comment', ensureDiscoveryValidationRatingColumns],
  ['featured', 'discovery_interviews', 'featured', ensureDiscoveryInterviewFeaturedColumn],
  ['fill provenance', 'fill_provenance', 'undone_by', ensureFillProvenanceSchema],
  ['rail proposals', 'ai_rail_proposals', 'source_label', ensureRailProposalSourceColumns],
  ['validate proposals', 'validate_proposals', 'ai_usage_log_id', ensureProposalRunColumn],
  ['job board', 'job_postings', 'published_at', ensureJobBoardSchema],
  ['profile', 'user_profile_ext', 'linkedin_picture_url', ensureProfileExpansionSchema],
  ['user settings', 'user_settings', 'visibility_chosen_at', ensureUserSettings],
  ['legal templates', 'legal_template_versions', 'axal_party', ensureLegalTemplatesSchema],
  ['public ids', 'users', 'partner_public_id', ensurePublicIdColumns],
  ['referral attribution', 'referral_attributions', 'refused_reason', ensureAttributionSchema],
  ['turn audit', 'advisor_turn_audit', 'guardrail_category', ensureAuditSchema],
  ['guardrail columns', 'advisor_messages', 'sanitisation_actions_json', ensureGuardrailColumns],
  ['spin-out deck', 'cap_table_holders', 'kind', ensureSpinoutDeckSchema],
];
const all = async (env: any) => { for (const [, , , run] of BATCH) await run(env); };

/** Each table as it stood before the columns these bootstraps add, with what their indexes need. */
const PRE_COLUMN_TABLES = `
  CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, name TEXT);
  CREATE TABLE projects (id INTEGER PRIMARY KEY);
  CREATE TABLE landing_pages (id INTEGER PRIMARY KEY, project_id INTEGER);
  CREATE TABLE waitlist_signups (id INTEGER PRIMARY KEY, project_id INTEGER);
  CREATE TABLE discovery_interviews (id INTEGER PRIMARY KEY, project_id INTEGER);
  CREATE TABLE fill_provenance (id INTEGER PRIMARY KEY, target_table TEXT, target_row_id INTEGER, target_column TEXT, proposal_id INTEGER);
  CREATE TABLE ai_rail_proposals (id INTEGER PRIMARY KEY);
  CREATE TABLE validate_proposals (id INTEGER PRIMARY KEY);
  CREATE TABLE job_postings (id INTEGER PRIMARY KEY, slug TEXT, host_user_id INTEGER, project_id INTEGER, status TEXT, admin_published INTEGER, created_at TEXT);
  CREATE TABLE job_applications (id INTEGER PRIMARY KEY, posting_id INTEGER, user_id INTEGER, email TEXT, created_at TEXT);
  CREATE TABLE user_profile_ext (user_id INTEGER PRIMARY KEY);
  CREATE TABLE user_settings (user_id INTEGER PRIMARY KEY, profile_slug TEXT);
  CREATE TABLE legal_templates (id INTEGER PRIMARY KEY, category TEXT, is_active INTEGER);
  CREATE TABLE legal_template_versions (id INTEGER PRIMARY KEY, template_id INTEGER);
  CREATE TABLE referral_attributions (id INTEGER PRIMARY KEY, user_id INTEGER, referrer_user_id INTEGER);
  CREATE TABLE advisor_turn_audit (id INTEGER PRIMARY KEY, user_id INTEGER, shadow_flagged INTEGER, created_at TEXT);
  CREATE TABLE advisor_messages (id INTEGER PRIMARY KEY);
  CREATE TABLE cap_table_holders (id INTEGER PRIMARY KEY);`;

/** How many columns the batch adds to each table that predates them. */
const ADDED: Record<string, number> = {
  users: 22, landing_pages: 38, waitlist_signups: 1, discovery_interviews: 14, fill_provenance: 10, ai_rail_proposals: 3,
  validate_proposals: 1, job_postings: 9, job_applications: 3, user_profile_ext: 5, user_settings: 5, legal_templates: 2,
  legal_template_versions: 2, referral_attributions: 5, advisor_turn_audit: 1, advisor_messages: 2, cap_table_holders: 1,
};

test('#5343 batch 6: on an up-to-date database no bootstrap issues an ALTER or meets a duplicate column, across fresh isolates', async () => {
  const db = migratedDatabase();
  try {
    for (let k = 0; k < 3; k++) {
      const { env, log } = isolate(db);
      await all(env);
      const first = log.sql.length;
      await all(env);
      assert.deepEqual(log.alters, [], `isolate ${k}: no ALTER`);
      assert.deepEqual(log.errors, [], `isolate ${k}: no error at all`);
      assert.equal(log.sql.length, first, `isolate ${k}: every bootstrap was remembered as ready`);
    }
  } finally { db.close(); }
});

test('#5343 batch 6: a database missing each column gets it once; the next isolate issues none', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(PRE_COLUMN_TABLES);
    const first = isolate(db);
    await all(first.env);
    assert.deepEqual(first.log.errors, []);
    const added = (t: string) => first.log.alters.filter((a) => a.includes(`ALTER TABLE ${t} `)).length;
    assert.deepEqual(Object.fromEntries(Object.keys(ADDED).map((t) => [t, added(t)])), ADDED);
    assert.equal(first.log.alters.length, Object.values(ADDED).reduce((a, b) => a + b, 0), 'and nothing else is altered');
    for (const [name, table, column] of BATCH) assert.ok(columns(db, table).includes(column), `${name}: ${table}.${column}`);
    const next = isolate(db);
    await all(next.env);
    assert.deepEqual(next.log.alters, [], 'the next fresh isolate finds them and issues none');
  } finally { db.close(); }
});

test('#5343 batch 6: a failing ALTER leaves each bootstrap unready without throwing; the next call adds the column', async () => {
  for (const [name, table, column, run] of BATCH) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(PRE_COLUMN_TABLES);
      let broken = true;
      const { env } = isolate(db, (sql) => broken && sql.trimStart().startsWith(`ALTER TABLE ${table} ADD COLUMN ${column} `));
      const answer = await quiet(() => run(env));
      assert.notEqual(answer, true, `${name}: a failure is never reported as usable`);
      assert.equal(columns(db, table).includes(column), false, `${name}: not added`);
      broken = false;
      await run(env);
      assert.equal(columns(db, table).includes(column), true, `${name}: tried again and added`);
    } finally { db.close(); }
  }
});

test('#5343 batch 6: a missing table is not remembered as ready; the bootstrap recovers once the table exists', async () => {
  for (const [name, table, column, run] of BATCH) {
    const db = new DatabaseSync(':memory:');
    try {
      const create = new RegExp(`CREATE TABLE ${table} \\([^;]*;`).exec(PRE_COLUMN_TABLES)![0];
      db.exec(PRE_COLUMN_TABLES.replace(create, ''));
      const { env } = isolate(db);
      const answer = await quiet(() => run(env));
      // A bootstrap that creates its own table has nothing to recover from.
      if (columns(db, table).length) continue;
      assert.notEqual(answer, true, `${name}: a missing table is never reported as usable`);
      db.exec(create);
      await run(env);
      assert.equal(columns(db, table).includes(column), true, `${name}: ${table}.${column} once the table exists`);
    } finally { db.close(); }
  }
});

test('#5343 batch 6: one table that cannot be altered does not hold back another table in the same bootstrap', async () => {
  for (const [name, broken, table, column, run] of [
    ['landing pages', 'landing_pages', 'waitlist_signups', 'audience', ensureLandingPageBrandKitColumns],
    ['profile', 'users', 'user_profile_ext', 'website', ensureProfileExpansionSchema],
    ['legal templates', 'legal_templates', 'legal_template_versions', 'doc_kind', ensureLegalTemplatesSchema],
    ['guardrail columns', 'users', 'advisor_messages', 'safety_score', ensureGuardrailColumns],
  ] as const) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(PRE_COLUMN_TABLES);
      const { env } = isolate(db, (sql) => sql.trimStart().startsWith(`ALTER TABLE ${broken} `));
      await quiet(() => (run as any)(env));
      assert.ok(columns(db, table).includes(column), `${name}: ${table}.${column} was added although ${broken} failed`);
    } finally { db.close(); }
  }
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(PRE_COLUMN_TABLES);
    const { env } = isolate(db, (sql) => /^\s*ALTER TABLE users /.test(sql));
    await quiet(() => ensurePublicIdColumns(env));
    assert.ok(columns(db, 'id_sequences').length, 'public ids: the sequence table exists although users failed');
  } finally { db.close(); }
});

test('#5343 batch 6: two isolates starting together both succeed and each column is added once', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(PRE_COLUMN_TABLES);
    const [a, b] = [isolate(db), isolate(db)];
    await Promise.all([all(a.env), all(b.env)]);
    for (const [name, table, column] of BATCH) {
      assert.equal(columns(db, table).filter((c) => c === column).length, 1, `${name}: ${table}.${column}`);
    }
    for (const one of [a, b]) {
      assert.deepEqual(one.log.errors.filter((e) => !BAD.test(e)), [], 'only the lost race itself');
      const before = one.log.sql.length;
      await all(one.env);
      assert.equal(one.log.sql.length, before, 'both isolates are ready');
    }
  } finally { db.close(); }
});

test('#5343 batch 6: the job-board routes answer 503 while the schema is not ready, and recover on the next request', async () => {
  const secret = 'x'.repeat(64);
  const token = await new SignJWT({ user_id: 1 }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  const signedIn = { headers: { Authorization: `Bearer ${token}` } };
  for (const [name, app, path] of [['jobs', jobs, '/'], ['jobs_public', jobsPublic, '/jobs'], ['admin_jobs', adminJobs, '/']] as const) {
    const db = migratedDatabase();
    try {
      db.exec("INSERT INTO users (id, email, name, role, is_active) VALUES (1, 'admin@example.test', 'Admin', 'admin', 1)");
      let broken = true;
      const { env, log } = isolate(db, (sql) => broken && /^\s*CREATE TABLE IF NOT EXISTS job_postings /.test(sql));
      env.JWT_SECRET = secret;
      const ask = (init: any) => quiet(async () => (app as any).request(path, init, env));

      // An anonymous caller is refused before the schema is asked about (D9192).
      if (name !== 'jobs_public') {
        assert.equal((await ask({})).status, 401, `${name}: anonymous`);
        assert.deepEqual(log.sql, [], `${name}: an anonymous request reaches no database`);
      }

      const answer = await ask(signedIn);
      assert.equal(answer.status, 503, name);
      const body = await answer.json() as any;
      assert.equal(body.error, 'job_board_schema_not_ready', name);
      assert.doesNotMatch(JSON.stringify(body), /disk I\/O|CREATE TABLE/i, `${name}: no database text reaches the caller`);
      assert.ok(!log.sql.some((s) => /FROM job_(postings|applications)/i.test(s)), `${name}: nothing was read`);
      broken = false;
      assert.equal((await ask(signedIn)).status, 200, `${name}: the next request is served`);
    } finally { db.close(); }
  }
});

test('#5343 batch 6: production leaves the job board and profile schema to the migrations', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(PRE_COLUMN_TABLES);
    const { env, log } = isolate(db);
    env.ENVIRONMENT = 'production';
    assert.equal(await ensureJobBoardSchema(env), true);
    await ensureProfileExpansionSchema(env);
    assert.deepEqual(log.sql, []);
  } finally { db.close(); }
});
