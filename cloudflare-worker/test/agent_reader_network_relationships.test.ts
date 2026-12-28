/**
 * #10408 (D10408): the `network.relationships` agent reader answers through D1356's sharing model and adds no rule of
 * its own. Synthetic people on the real migrated schema, read through `readOne` as a run reads it.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/agent_reader_network_relationships.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { isWithheld, READ_MAX, readOne, type ReadContext } from '../src/services/agents/reads.ts';
import { RELATIONSHIP_LIMIT } from '../src/services/agents/readerNetworkRelationships.ts';
import { setShare, whoKnows } from '../src/services/relationships.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const RUN = 'a'.repeat(32);
const PRIVATE = ['ada@example.invalid', 'synthetic-2@example.invalid', '+1 555 0100', 'linkedin.com', 'Synthetic private note', 'Synthetic side note', 'url:', 'email:'];

// 2 founds venture 1 and is also on venture 3; 4 is venture 1's co-founder and the sponsor; 5 is its advisor (not its
// team); 3 founds venture 3.
function fixture() {
  const db = migratedDatabase();
  const u = db.prepare('INSERT INTO users(id, role, founder_id, name, email, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  for (const [id, role, fid] of [[2, 'founder', 100], [3, 'founder', 300], [4, 'founder', null], [5, 'advisor', null]] as const) {
    u.run(id, role, fid, `Synthetic member ${id}`, `synthetic-${id}@example.invalid`);
  }
  db.exec("INSERT INTO projects(id,name,founder_id) VALUES (1,'Synthetic venture',100),(3,'Other venture',300)");
  db.exec("INSERT INTO project_members(project_id,user_id,role,status) VALUES (1,4,'cofounder','accepted'),(1,5,'advisor','accepted'),(3,2,'cofounder','accepted')");
  const nc = db.prepare('INSERT INTO network_connections(id,user_id,name,email,company,title,phone,notes,source,linkedin_url,connected_on) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  nc.run(21, 2, 'Synthetic Ada', 'ada@example.invalid', 'Acme', 'CTO', '+1 555 0100', 'Synthetic private note', 'linkedin_csv', 'https://www.linkedin.com/in/synthetic-ada', '2024-03-12');
  nc.run(22, 2, 'Synthetic Bob', null, null, null, null, null, 'manual', null, null);
  nc.run(23, 2, 'Synthetic Carl', null, 'Acme', 'COO', null, null, 'linkedin_api', null, null); // no eligible source
  nc.run(41, 4, 'Synthetic Own', null, 'Own Co', null, null, null, 'csv', null, null);
  nc.run(31, 3, 'Synthetic Elsewhere', null, 'Other Co', null, null, null, 'manual', null, null);
  nc.run(51, 5, 'Synthetic Advisor Contact', null, 'Advice Co', null, null, null, 'manual', null, null);
  const src = db.prepare("INSERT INTO contact_sources(owner_user_id,contact_table,contact_id,source,created_row) VALUES (?,'network_connections',?,?,1)");
  src.run(2, 21, 'linkedin_csv'); src.run(2, 23, 'linkedin_api'); src.run(4, 41, 'csv');
  db.prepare("INSERT INTO network_contact_notes(uid, owner_user_id, contact_id, body) VALUES ('synthetic-note', 2, 21, 'Synthetic side note')").run();
  const env: any = { DB: d1Over(db) };
  const share = (user: number, team: string, on = true, told = true) => db.prepare(
    `INSERT INTO relationship_shares(user_id, team_key, granted_at, withdrawn_at, agents_from) VALUES (?, ?, '2026-12-01', ?, ?)
     ON CONFLICT (user_id, team_key) DO UPDATE SET withdrawn_at = excluded.withdrawn_at, agents_from = excluded.agents_from`,
  ).run(user, team, on ? null : '2026-12-02', on && told ? '2026-12-01' : null);
  const ctx = (sponsor = 4, projectId: number | null = 1, runUid: string | null = RUN): ReadContext => ({
    scope: (projectId ? { kind: 'project', id: projectId } : { kind: 'company', id: 9 }) as any, agent: { id: 70, sponsor_user_id: sponsor } as any, projectId, runUid,
  });
  const read = (...a: Parameters<typeof ctx>) => readOne(env, 'network.relationships', ctx(...a)) as Promise<any>;
  const audits = () => db.prepare("SELECT actor_user_id, owner_user_id, event, subject FROM integration_audit_log WHERE provider = 'relationships' ORDER BY id").all().map((r: any) => ({ ...r }));
  return { db, env, read, share, audits, close: () => db.close() };
}
const refs = (r: any) => r.data.records.map((x: any) => x.ref);

test('a sponsor on the team gets exactly what teammates share with it, and no private field anywhere', async () => {
  const f = fixture();
  try {
    f.share(2, 'project:1');
    const r = await f.read();
    assert.deepEqual(r, {
      untrusted: true,
      data: {
        records: [
          { ref: 'relationship:21', name: 'Synthetic Ada', company: 'Acme', title: 'CTO', connected_on: '2024-03-12', source: 'linkedin_csv', shared_by: 'Synthetic member 2' },
          { ref: 'relationship:22', name: 'Synthetic Bob', company: null, title: null, connected_on: null, source: 'typed', shared_by: 'Synthetic member 2' },
        ],
        coverage: { returned: 2, total: 2, omitted: 0, complete: true },
        source: 'shared_relationships',
      },
    }, 'the ineligible row 23 and the sponsor\'s own unshared row 41 are absent');
    const text = JSON.stringify(r);
    for (const s of PRIVATE) assert.ok(!text.includes(s), `the read carries ${s}`);
    // One row, by ids and counts.
    assert.deepEqual(f.audits(), [{ actor_user_id: 4, owner_user_id: 4, event: 'access', subject: `agent_read:run:${RUN}:project:1:2` }]);
  } finally { f.close(); }
});

test('nothing shared is an empty list with coverage; a withdrawal, for the team or for every team, holds on the next read', async () => {
  const f = fixture();
  try {
    const none = await f.read();
    assert.deepEqual(none.data, { records: [], coverage: { returned: 0, total: 0, omitted: 0, complete: true }, source: 'shared_relationships' });
    f.share(2, '*');
    assert.deepEqual(refs(await f.read()), ['relationship:21', 'relationship:22']);
    f.share(2, 'project:1', false);
    assert.deepEqual(refs(await f.read()), [], 'withdrawn for this team alone');
    f.share(2, 'project:1');
    f.share(2, '*', false);
    assert.deepEqual(refs(await f.read()), ['relationship:21', 'relationship:22'], 'its own row for the team stands');
    f.share(2, 'project:1', false);
    assert.deepEqual(refs(await f.read()), []);
  } finally { f.close(); }
});

test('a share with another team never appears, and an advisor who shares with everyone is not the team', async () => {
  const f = fixture();
  try {
    f.share(2, 'project:3'); f.share(3, 'project:3'); f.share(5, '*');
    assert.deepEqual(refs(await f.read()), [], 'member 2 shared with venture 3 only');
    assert.deepEqual(refs(await f.read(3, 3)), ['relationship:21', 'relationship:22', 'relationship:31'], 'read as venture 3');
  } finally { f.close(); }
});

test('the team bind: a sponsor on two teams reads only the run\'s venture', async () => {
  const f = fixture();
  try {
    f.share(3, 'project:3'); f.share(4, 'project:1');
    assert.deepEqual(refs(await f.read(2, 1)), ['relationship:41']);
    assert.deepEqual(refs(await f.read(2, 3)), ['relationship:31']);
  } finally { f.close(); }
});

test('the sponsor\'s own contacts are read only once the sponsor has shared them', async () => {
  const f = fixture();
  try {
    assert.deepEqual(refs(await f.read()), []);
    f.share(4, 'project:1');
    assert.deepEqual(refs(await f.read()), ['relationship:41']);
  } finally { f.close(); }
});

test('a sponsor outside the team, no sponsor, and a run about no venture are withheld with none of the data', async () => {
  const f = fixture();
  try {
    f.share(2, '*');
    for (const a of [[5, 1], [3, 1], [0, 1], [4, null]] as const) {
      const r = await f.read(a[0], a[1]);
      assert.ok(isWithheld(r.data), `sponsor ${a[0]}, project ${a[1]}`);
      assert.deepEqual(Object.keys(r.data).sort(), ['reason', 'withheld']);
      assert.ok(!JSON.stringify(r).includes('Synthetic'));
      assert.match(r.data.reason, a[1] ? /^Only the venture's team/ : /about no venture/, 'each says why');
    }
    f.db.exec('UPDATE users SET is_active = 0 WHERE id = 4');
    assert.ok(isWithheld((await f.read()).data), 'an inactive sponsor is on no team');
    assert.deepEqual(f.audits(), [], 'nothing was read, so nothing is recorded as read');
  } finally { f.close(); }
});

test('a failing query throws; it never answers an empty list', async () => {
  const f = fixture();
  try {
    f.share(2, '*');
    f.db.exec('DROP VIEW shared_relationships');
    await assert.rejects(f.read(), /shared_relationships/);
  } finally { f.close(); }
});

test('a large network fits READ_MAX and says what it left out', async () => {
  const f = fixture();
  try {
    f.share(2, '*');
    const nc = f.db.prepare("INSERT INTO network_connections(id,user_id,name,company,title,source) VALUES (?,2,?,?,?,'manual')");
    for (let i = 0; i < 60; i++) nc.run(1000 + i, `Synthetic person ${i} ${'n'.repeat(300)}`, 'c'.repeat(300), 't'.repeat(300));
    const r = await f.read();
    assert.ok(new TextEncoder().encode(JSON.stringify(r.data)).length <= READ_MAX);
    assert.equal(r.truncated, true);
    assert.deepEqual(r.data.coverage, { returned: RELATIONSHIP_LIMIT, total: 62, omitted: 62 - RELATIONSHIP_LIMIT, complete: false });
    assert.equal(r.data.records.length + r.data.omitted_for_size.records, RELATIONSHIP_LIMIT);
  } finally { f.close(); }
});

test('an account name that is an email is not shown, and a read outside a run names the agent', async () => {
  const f = fixture();
  try {
    f.share(2, '*');
    f.db.exec("UPDATE users SET name = 'synthetic-2@example.invalid' WHERE id = 2");
    const r = await f.read(4, 1, null);
    assert.deepEqual(r.data.records.map((x: any) => x.shared_by), [null, null]);
    assert.equal(f.audits()[0].subject, 'agent_read:agent:70:project:1:2');
  } finally { f.close(); }
});

test('a share made before the member was told about agents is read by teammates and never by an agent', async () => {
  const f = fixture();
  try {
    const user = (id: number) => ({ id }) as any;
    const team = async () => (await setShare(f.env, user(2), 'project:3', false)).teams.find((t) => t.key === 'project:1');
    for (const key of ['project:1', '*']) {
      f.share(2, key, true, false); // how every row stands when the column is added
      assert.deepEqual(refs(await f.read()), [], `${key}: an agent reads an earlier share`);
      assert.equal((await whoKnows(f.env, user(4), { kind: 'company', value: 'Acme' })).people.length, 1, `${key}: teammates still read it`);
      assert.deepEqual([(await team())?.shared, (await team())?.agents], [true, false]);
      // Off and on again from the card that says it.
      await setShare(f.env, user(2), key, false);
      assert.equal((await team())?.agents, false);
      await setShare(f.env, user(2), key, true, true);
      assert.deepEqual(refs(await f.read()), ['relationship:21', 'relationship:22'], key);
      assert.deepEqual([(await team())?.shared, (await team())?.agents], [true, true]);
      // On again from a page that does not say it: people only.
      await setShare(f.env, user(2), key, true);
      assert.deepEqual(refs(await f.read()), [], `${key}: turned on without being told`);
      f.db.prepare('DELETE FROM relationship_shares').run();
    }
    // Told for every team, then withdrawn from this one.
    await setShare(f.env, user(2), '*', true, true);
    await setShare(f.env, user(2), 'project:1', false);
    assert.deepEqual([(await team())?.shared, (await team())?.agents], [false, false]);
    assert.deepEqual(refs(await f.read()), []);
  } finally { f.close(); }
});
