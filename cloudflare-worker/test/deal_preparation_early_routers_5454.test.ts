/**
 * D5454 part 6 (#5454): the `/api/deals` routers mounted ahead of `deals.ts` apply the preparation guard themselves.
 * Real SQLite, the whole schema, the real route handlers. Every person, venture and deal is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_preparation_early_routers_5454.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import insights from '../src/routes/deal_insights.ts';
import dealContext from '../src/routes/deal_context.ts';
import dealCase from '../src/routes/deal_case.ts';
import dealSummary from '../src/routes/deal_summary.ts';
import deckGrants from '../src/routes/deck_grants.ts';
import workroom from '../src/routes/deal_workroom.ts';

const SECRET = randomBytes(32).toString('hex');
const LEGACY = 100, PUBLISHED = 101, WITHDRAWN = 102, PRIVATE = 103, UNKNOWN = 104;
const ADMIN = 1, FOUNDER = 2, INVESTOR = 3;

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true } as any);
  loadSchema(db);
  const ids = [LEGACY, PUBLISHED, WITHDRAWN, PRIVATE, UNKNOWN];
  db.exec(`INSERT INTO users (id, uid, email, name, role, founder_id) VALUES (1, 'u1', 'admin@example.test', 'Staff', 'admin', NULL),
      (2, 'u2', 'founder@example.test', 'Founder', 'founder', 20), (3, 'u3', 'investor@example.test', 'Invited', 'investor', NULL);
    INSERT INTO projects (id, name, founder_id) VALUES (10, 'Venture', 20);
    ${ids.map((id) => `INSERT INTO deals (id, project_id, status) VALUES (${id}, 10, 'active'); INSERT INTO deal_invitations (deal_id, investor_user_id) VALUES (${id}, 3);`).join('\n')}
    INSERT INTO deal_preparations (id, uid, scope_code, company_id, project_id, deal_id, origin, publication_state, released_revision_id, created_by_user_id) VALUES
      (1, 'p1', 'hq', 70, 10, ${PUBLISHED}, 'preparation', 'published', 11, 1), (2, 'p2', 'hq', 70, 10, ${WITHDRAWN}, 'preparation', 'withdrawn', 12, 1);`);
  // Rows no current writer can make, past the CHECKs: a never-released draft that owns a deal, and an unknown state.
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.exec(`INSERT INTO deal_preparations (id, uid, scope_code, company_id, project_id, deal_id, origin, publication_state, created_by_user_id) VALUES
      (3, 'p3', 'hq', 70, 10, ${PRIVATE}, 'preparation', 'unreleased', 1), (4, 'p4', 'hq', 70, 10, ${UNKNOWN}, 'legacy_attach', 'mystery', 1)`);
  db.exec('PRAGMA ignore_check_constraints = OFF');
  return { db, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}

async function status(f: ReturnType<typeof fixture>, router: any, path: string, who: number) {
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const { error, warn } = console; console.error = () => {}; console.warn = () => {};
  try { return (await router.request(path, { headers: { Authorization: `Bearer ${token}` } }, f.env)).status; }
  finally { console.error = error; console.warn = warn; }
}

/** One read per access step, for someone who may open the deal. */
const READS: Array<[string, any, (id: number) => string, number, number?]> = [
  ['insights, staff', insights, (id) => `/${id}/team`, ADMIN], ['insights, the founder', insights, (id) => `/${id}/market`, FOUNDER],
  ['insights, an investor', insights, (id) => `/${id}/traction`, INVESTOR],
  ['context', dealContext, (id) => `/${id}/stage`, INVESTOR], ['notes', dealContext, (id) => `/${id}/notes`, INVESTOR],
  ['case', dealCase, (id) => `/${id}/case`, INVESTOR], 
  // Past the deal's own gate, this investor's plan is refused (402): the deal was found.
  ['summary', dealSummary, (id) => `/${id}/summary/pdf`, INVESTOR, 402],
  ['granted deck', deckGrants, (id) => `/${id}/deck`, INVESTOR], ['deck grants', deckGrants, (id) => `/${id}/deck-grants`, FOUNDER],
  ['room access', workroom, (id) => `/${id}/room-access`, INVESTOR], ['round', workroom, (id) => `/${id}/round`, INVESTOR],
];

for (const [name, router, path, who, open = 200] of READS) {
  test(`${name}: a private or unknown preparation is a deal that does not exist; the others open`, async () => {
    const f = fixture();
    try {
      const missing = await status(f, router, path(999), who);
      assert.equal(missing, 404);
      for (const id of [PRIVATE, UNKNOWN]) assert.equal(await status(f, router, path(id), who), missing, `deal ${id}`);
      for (const id of [LEGACY, PUBLISHED, WITHDRAWN]) assert.equal(await status(f, router, path(id), who), open, `deal ${id}`);
    } finally { f.db.close(); }
  });

  test(`${name}: a guard that cannot be read shows nothing`, async () => {
    const f = fixture();
    try {
      f.db.exec('DROP TABLE deal_preparations; CREATE TABLE deal_preparations (broken TEXT)');
      const got = await status(f, router, path(LEGACY), who);
      assert.ok(got >= 500, `${name} answered ${got}`);
    } finally { f.db.close(); }
  });
}
