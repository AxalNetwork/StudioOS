/**
 * D7824 (#7824): one access decision and one record state across every projection of a company record. Five synthetic
 * records (listed, held, withdrawn, excluded and one never in the directory) are read by nine sample accounts through
 * the directory list, the profile and its part, a project's subject save and comparison read, an analysis (the list,
 * the detail and both export formats) and the organization derived from the record (D7826). An account the Companies rule refuses gets one refusal, or one withheld
 * answer, whatever the record's state, so no projection tells it a record exists. An admitted account reads each state
 * the same way everywhere: a listed record is served, a held one opens and says it is held but is never listed, a
 * withdrawn or excluded one serves no values, and a missing one reads not found.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_projection_consistency_7824.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import research from '../src/routes/research.ts';
import competitors from '../src/routes/competitors.ts';
import comparisons from '../src/routes/research_project_comparisons.ts';
import projects from '../src/routes/research_projects.ts';
import organizations from '../src/routes/research_organizations.ts';

const SECRET = 'unit-company-projection-consistency-7824-0123';

/** The nine accounts of the access matrix (sample accounts only). */
const ACCOUNTS: Record<string, { id: number; role: string; extra: string[]; lab: number; revoked?: boolean }> = {
  Founder: { id: 821, role: 'founder', extra: [], lab: 0 },
  Advisor: { id: 822, role: 'advisor', extra: [], lab: 0 },
  Investor: { id: 823, role: 'investor', extra: [], lab: 0 },
  'Operating Partner': { id: 824, role: 'partner', extra: [], lab: 0 },
  'no licence': { id: 825, role: 'exploring', extra: [], lab: 0 },
  'two licences': { id: 826, role: 'investor', extra: ['founder'], lab: 0 },
  'revoked grant': { id: 827, role: 'investor', extra: ['founder'], lab: 0, revoked: true },
  'active Lab': { id: 828, role: 'investor', extra: [], lab: 1 },
  admin: { id: 829, role: 'admin', extra: [], lab: 0 },
};
const COMPANIES = new Set(['Founder', 'Advisor', 'two licences', 'active Lab', 'admin']);
const WHO = Object.keys(ACCOUNTS);

/**
 * Each record state and what every projection answers an admitted account. `profile` and `add` are statuses; `review`
 * is the profile's review_status; `cmp` the comparison subject's state; `read` the export's subject read.
 */
const STATES = {
  listed: { profile: 200, review: 'not_recorded', listed: true, add: 200, cmp: 'listed', read: 'ok' },
  held: { profile: 200, review: 'held', listed: false, add: 200, cmp: 'held', read: 'held' },
  withdrawn: { profile: 404, review: null, listed: false, add: 404, cmp: 'withdrawn', read: 'withdrawn' },
  excluded: { profile: 404, review: null, listed: false, add: 404, cmp: 'withdrawn', read: 'withdrawn' },
  gone: { profile: 404, review: null, listed: false, add: 404, cmp: 'removed', read: 'not_found' },
} as const;
type State = keyof typeof STATES;
const ALL = Object.keys(STATES) as State[];
const uid = (s: State) => `co-${s}`;

/**
 * The records are saved into each account's project and analyses first, then reviewed, as a record reviewed after
 * someone saved it would be; the "gone" record is then deleted from the directory.
 */
function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('DELETE FROM research_company_directory');
  const user = db.prepare('INSERT INTO users (id, email, name, role, spinout_lab_active) VALUES (?, ?, ?, ?, ?)');
  const grant = db.prepare(`INSERT INTO account_licences (user_id, licence, source, revoked_at) VALUES (?, ?, 'test', ?)`);
  for (const [who, a] of Object.entries(ACCOUNTS)) {
    user.run(a.id, `a${a.id}@example.test`, `Sample ${who}`, a.role, a.lab);
    for (const l of a.extra) grant.run(a.id, l, a.revoked ? '2026-11-01 00:00:00' : null);
  }
  const add = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, sector, source_name, source_url, as_of)
                          VALUES (?, ?, ?, 'Germany', 'robotics', 'Synthetic Registry A', 'https://example.test/source', '2026-09-30')`);
  for (const s of ALL) add.run(uid(s), `${s} Robotics`, `https://${s}.example`);
  const project = db.prepare(`INSERT INTO research_projects (uid, owner_user_id, created_by, title, question) VALUES (?, ?, ?, 'Robotics', 'Which robotics companies compete here?')`);
  const subject = db.prepare(`INSERT INTO research_project_subjects (project_id, owner_user_id, kind, directory_uid, name, created_by)
                              VALUES (?, ?, 'company', ?, ?, ?)`);
  const analysis = db.prepare(`INSERT INTO competitor_analyses (id, user_id, mode, title, inputs_json, status, created_at, updated_at, subject_uid)
                               VALUES (?, ?, 'custom', 'Robotics', ?, 'complete', '2026-11-01', ?, ?)`);
  for (const a of Object.values(ACCOUNTS)) {
    project.run(`p-${a.id}`, a.id, a.id);
    const pid = (db.prepare('SELECT id FROM research_projects WHERE uid = ?').get(`p-${a.id}`) as any).id;
    ALL.forEach((s, i) => {
      subject.run(pid, a.id, uid(s), `${s} Robotics (saved)`, a.id);
      analysis.run(`an-${a.id}-${s}`, a.id, JSON.stringify({ market: 'robotics', subject: { uid: uid(s), name: `${s} Robotics (saved)` } }),
        `2026-11-0${i + 1}`, uid(s));
    });
  }
  const put = db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, ?, ?, 829, '2026-11-20')`);
  put.run(uid('held'), 'held', 'quality_hold');
  put.run(uid('withdrawn'), 'withdrawn', 'source_withdrawn');
  put.run(uid('excluded'), 'excluded', 'out_of_scope');
  // One organization per record, linked to it by a confirmed link (D7826): its name and roles derive from that record.
  for (const s of ALL) {
    db.prepare('INSERT INTO research_organizations (uid, name) VALUES (?, ?)').run(`org-${s}`, `${s} Robotics Group`);
    db.prepare(`INSERT INTO research_organization_record_links (organization_id, record_type, record_uid, origin, state, confirmed_at)
                SELECT id, 'company', ?, 'reviewed', 'confirmed', datetime('now') FROM research_organizations WHERE uid = ?`).run(uid(s), `org-${s}`);
  }
  db.prepare('DELETE FROM research_company_directory WHERE uid = ?').run(uid('gone'));
  return { db, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}

const app = new Hono<any>().route('/api/research', research)
  .route('/api/research/projects', comparisons).route('/api/research/projects', projects)
  .route('/api/competitors', competitors).route('/api/research/organizations', organizations);
app.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));

async function call(env: any, method: string, path: string, who: string, body?: unknown) {
  const a = ACCOUNTS[who];
  const token = await new SignJWT({ user_id: a.id, role: a.role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const res = await app.fetch(new Request(`http://t${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* Markdown */ }
  return { status: res.status, body: parsed };
}

/** What every projection answers one account about one record, reduced to what the matrix compares. */
async function projections(env: any, who: string, s: State) {
  const a = ACCOUNTS[who];
  const an = `an-${a.id}-${s}`;
  const [profile, part, add, detail, json, md, org, orgRecord] = await Promise.all([
    call(env, 'GET', `/api/research/company-directory/${uid(s)}`, who),
    call(env, 'GET', `/api/research/company-directory/${uid(s)}?part=sources`, who),
    call(env, 'POST', `/api/research/projects/p-${a.id}/subjects`, who, { kind: 'company', uids: [uid(s)] }),
    call(env, 'GET', `/api/competitors/${an}`, who),
    call(env, 'GET', `/api/competitors/${an}/export`, who),
    call(env, 'GET', `/api/competitors/${an}/export?format=md`, who),
    call(env, 'GET', `/api/research/organizations/org-${s}`, who),
    call(env, 'GET', `/api/research/organizations/record/company/${uid(s)}`, who),
  ]);
  return { profile, part, add, detail, json, md, org, orgRecord, subjectLine: String(md.body).split('\n').find((l) => l.startsWith('Subject')) };
}

test('a refused account gets one answer from every projection, whatever the record state', async () => {
  const { env } = fixture();
  for (const who of WHO.filter((w) => !COMPANIES.has(w))) {
    const list = await call(env, 'GET', '/api/research/company-directory', who);
    assert.equal(list.status, 403, who);
    assert.equal(list.body.error, 'companies_licence_required', who);
    const answers = await Promise.all(ALL.map((s) => projections(env, who, s)));
    for (const [i, p] of answers.entries()) {
      const label = `${who}: ${ALL[i]}`;
      for (const r of [p.profile, p.part, p.add]) assert.deepEqual([r.status, r.body], [list.status, list.body], label);
      assert.equal(p.detail.status, 200, `${label}: the analysis still opens`);
      assert.equal('subject_uid' in p.detail.body, false, label);
      assert.ok(p.detail.body.withheld.includes('subject_uid'), label);
      assert.equal('subject' in p.json.body, false, `${label}: no subject read`);
      assert.ok(p.json.body.withheld.includes('subject'), label);
      assert.equal(p.subjectLine, answers[0].subjectLine, `${label}: the export's subject line does not vary with the record`);
      assert.match(p.subjectLine!, /^Subject: withheld/, label);
      assert.doesNotMatch(String(p.md.body), new RegExp(`${ALL[i]} Robotics(?! \\(saved\\))|co-${ALL[i]}`), `${label}: no fresh name or uid`);
    }
    const analyses = (await call(env, 'GET', '/api/competitors', who)).body.analyses;
    assert.equal(analyses.length, ALL.length, who);
    for (const row of analyses) {
      assert.equal('subject_state' in row, false, `${who}: the list says no state`);
      assert.equal('subject_name' in row, false, who);
    }
    const read = await call(env, 'GET', `/api/research/projects/p-${ACCOUNTS[who].id}/comparisons`, who);
    assert.equal(read.status, 200, who);
    assert.equal(read.body.directory.company, 'withheld', who);
    assert.deepEqual(read.body.subjects.map((x: any) => x.state), ALL.map(() => 'withheld'), `${who}: one state for every saved subject`);
    assert.deepEqual(read.body.subjects.map((x: any) => x.name).sort(), ALL.map((s) => `${s} Robotics (saved)`).sort(), `${who}: saved names`);
  }
});

test('an admitted account reads each record state the same way in every projection', async () => {
  const { env } = fixture();
  for (const who of WHO.filter((w) => COMPANIES.has(w))) {
    const list = await call(env, 'GET', '/api/research/company-directory', who);
    assert.equal(list.status, 200, who);
    assert.deepEqual(list.body.items.map((i: any) => i.uid), ALL.filter((s) => STATES[s].listed).map(uid), `${who}: only listed records`);
    assert.equal(list.body.total, 1, who);
    const read = await call(env, 'GET', `/api/research/projects/p-${ACCOUNTS[who].id}/comparisons`, who);
    assert.equal(read.body.directory.company, 'ok', who);
    const cmp = Object.fromEntries(read.body.subjects.map((x: any) => [x.uid ?? x.directory_uid, x]));
    const analyses = Object.fromEntries((await call(env, 'GET', '/api/competitors', who)).body.analyses.map((r: any) => [r.subject_uid, r]));
    let notFound: unknown;
    for (const s of ALL) {
      const want = STATES[s];
      const label = `${who}: ${s}`;
      const p = await projections(env, who, s);
      assert.equal(p.profile.status, want.profile, `${label}: profile`);
      assert.equal(p.part.status, want.profile, `${label}: profile part`);
      if (want.profile === 200) assert.equal(p.profile.body.item.review_status, want.review, label);
      else {
        notFound ??= p.profile.body;
        assert.deepEqual(p.profile.body, notFound, `${label}: withdrawn, excluded and missing read as one not found`);
      }
      assert.equal(p.add.status, want.add, `${label}: subject save`);
      if (want.add === 404) assert.deepEqual(p.add.body.missing, [uid(s)], label);
      assert.equal(cmp[uid(s)]?.state, want.cmp, `${label}: comparison state`);
      assert.equal(p.detail.body.subject_uid, uid(s), label);
      assert.equal(p.json.body.subject.read, want.read, `${label}: export read`);
      assert.equal(p.json.body.subject.name, want.profile === 200 ? `${s} Robotics` : null, `${label}: fresh values only while served`);
      assert.match(p.subjectLine!, new RegExp(`co-${s}`), label);
      assert.equal(analyses[uid(s)]?.subject_state, want.cmp, `${label}: the analysis list and the comparison say one state`);
      if (s === 'listed' || s === 'held') assert.equal(analyses[uid(s)].subject_name, `${s} Robotics`, label);
      else assert.notEqual(analyses[uid(s)].subject_name, `${s} Robotics`, `${label}: no fresh name in the list`);
    }
  }
});

test('organizations: the record route and an organization derived from a company record follow the same decision', async () => {
  const { env } = fixture();
  for (const who of WHO) {
    const none = await call(env, 'GET', '/api/research/organizations/org-never', who);
    assert.equal(none.status, 404, who);
    const refusal = (await call(env, 'GET', '/api/research/company-directory', who)).body;
    for (const s of ALL) {
      const label = `${who}: ${s}`;
      const p = await projections(env, who, s);
      if (!COMPANIES.has(who)) {
        assert.deepEqual([p.org.status, p.org.body], [none.status, none.body], `${label}: the organization reads as one that does not exist`);
        assert.equal(p.orgRecord.status, 403, label);
        assert.deepEqual(p.orgRecord.body, refusal, `${label}: the record route refuses as the directory does`);
        continue;
      }
      assert.equal(p.org.status, STATES[s].profile, `${label}: the organization opens exactly when the profile does`);
      if (STATES[s].profile === 200) {
        assert.equal(p.org.body.name, `${s} Robotics Group`, label);
        assert.equal(p.orgRecord.body.organization.uid, `org-${s}`, label);
      } else {
        assert.deepEqual(p.org.body, none.body, label);
        assert.equal(p.orgRecord.body.organization, null, `${label}: no organization through a record not served`);
      }
    }
  }
});
