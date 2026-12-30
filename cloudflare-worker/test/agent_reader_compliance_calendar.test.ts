/**
 * #10409 (D10409): the `compliance.calendar` agent reader answers one company's recorded obligations through
 * `companyTasks.ts`' own read rule, as the agent's sponsor. Synthetic companies on the real migrated schema, read
 * through `readOne` as a run reads it.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/agent_reader_compliance_calendar.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { isWithheld, READ_MAX, readOne, type ReadContext } from '../src/services/agents/reads.ts';
import { dueDay, OBLIGATION_LIMIT, PROJECT_SCOPE_NOTE } from '../src/services/agents/readerComplianceCalendar.ts';
import { LIST_CAP } from '../src/services/compliance/companyTasks.ts';
import { preflight } from '../src/services/agents/skillInputs.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const KEY = 'compliance.calendar';

/** Company 1: member 2 founds its project 1; member 4 holds a seat and is on no project; project 3 has no company. Company 2 is 3's. */
function fixture() {
  const db = migratedDatabase();
  const u = db.prepare('INSERT INTO users(id, role, founder_id, name, email, is_active) VALUES (?, ?, ?, ?, ?, ?)');
  for (const [id, role, fid, on] of [[2, 'founder', 100, 1], [3, 'founder', 300, 1], [4, 'founder', null, 1], [6, 'founder', null, 0]] as const) {
    u.run(id, role, fid, `Synthetic member ${id}`, `synthetic-${id}@example.invalid`, on);
  }
  const co = db.prepare('INSERT INTO company_profiles(id, uid, company_name) VALUES (?, ?, ?)');
  co.run(1, 'c'.repeat(32), 'Synthetic One'); co.run(2, 'd'.repeat(32), 'Synthetic Two');
  const seat = db.prepare("INSERT INTO user_company_links(uid, user_id, company_id, role_in_company, is_primary_admin) VALUES (lower(hex(randomblob(16))), ?, ?, ?, 0)");
  seat.run(2, 1, 'Founder'); seat.run(4, 1, 'Member'); seat.run(6, 1, 'Member'); seat.run(3, 2, 'Founder');
  db.exec("INSERT INTO projects(id,name,founder_id,company_id) VALUES (1,'Synthetic venture',100,1),(3,'Standalone',100,NULL),(5,'Other venture',300,2)");
  const row = db.prepare(`INSERT INTO compliance_events(id, uid, company_id, project_id, jurisdiction, event_type, title, description, due_date, completion_status, assignee_kind, assignee_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'Synthetic private description', ?, ?, 'person', 2)`);
  const add = (id: number, o: { company?: number; project?: number | null; where?: string; type?: string; title?: string; due?: string; status?: string } = {}) => row.run(
    id, `ob${String(id).padStart(30, '0')}`, o.company ?? 1, o.project ?? null, o.where ?? 'Delaware', o.type ?? 'filing', o.title ?? `Synthetic duty ${id}`, o.due ?? '2027-03-01', o.status ?? 'pending');
  const env: any = { DB: d1Over(db) };
  const ctx = (sponsor = 2, scope: 'c1' | 'c2' | 'p1' | 'p3' = 'c1'): ReadContext => ({
    scope: ({ c1: { kind: 'company', id: 1, uid: 'c'.repeat(32), name: 'Synthetic One' }, c2: { kind: 'company', id: 2, uid: 'd'.repeat(32), name: 'Synthetic Two' },
      p1: { kind: 'project', id: 1, name: 'Synthetic venture', founder_id: 100, company_id: 1 }, p3: { kind: 'project', id: 3, name: 'Standalone', founder_id: 100, company_id: null } } as any)[scope],
    agent: { id: 70, sponsor_user_id: sponsor } as any, projectId: scope === 'p1' ? 1 : scope === 'p3' ? 3 : null,
  });
  const read = (...a: Parameters<typeof ctx>) => readOne(env, KEY, ctx(...a)) as Promise<any>;
  return { db, env, add, ctx, read, close: () => db.close() };
}
const uid = (id: number) => `obligation:ob${String(id).padStart(30, '0')}`;
const refs = (r: any) => r.data.records.map((x: any) => x.ref);

test('one company’s obligations, by due date, with no private field and nothing of another company', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-24T23:30:00Z') });
  const f = fixture();
  try {
    f.add(11, { due: '2027-04-15', type: 'franchise_tax', title: 'Synthetic tax' });
    f.add(12, { due: '2027-01-31', where: 'Unspecified', status: 'completed' });
    f.add(21, { company: 2, title: 'Synthetic other company duty' });
    const r = await f.read();
    assert.equal(r.untrusted, true);
    assert.deepEqual(r.data.records, [
      { ref: uid(12), title: 'Synthetic duty 12', type: 'Filing', due: '2027-01-31', status: 'done', jurisdiction: null },
      { ref: uid(11), title: 'Synthetic tax', type: 'Payment', due: '2027-04-15', status: 'due', jurisdiction: 'Delaware' },
    ]);
    assert.deepEqual(r.data.coverage, { returned: 2, total: 2, omitted: 0, complete: true });
    assert.equal(r.data.as_of, '2026-12-24');
    assert.ok(!('missing_fields' in r.data));
    const text = JSON.stringify(r);
    for (const s of ['example.invalid', 'private description', 'Synthetic member', 'other company']) assert.ok(!text.includes(s), `the read carries ${s}`);
  } finally { f.close(); }
});

test('of its own project’s, a sibling project’s and company-wide obligations, a project agent gets only the first', async () => {
  const f = fixture();
  try {
    f.db.exec("INSERT INTO projects(id,name,founder_id,company_id) VALUES (7,'Synthetic sibling',100,1)");
    f.add(12, { project: 7, title: 'Synthetic sibling duty' }); f.add(13, { title: 'Synthetic company-wide duty' });
    const none = await f.read(2, 'p1');
    assert.deepEqual([none.data.records, none.data.coverage], [[], { returned: 0, total: 0, omitted: 0, complete: true }]);
    assert.equal(none.data.scope_note, PROJECT_SCOPE_NOTE, 'an empty list says what it leaves out');
    assert.match(PROJECT_SCOPE_NOTE, /Company-wide obligations are not included/);

    f.add(11, { project: 1, title: 'Synthetic own duty' });
    const own = await f.read(2, 'p1');
    assert.deepEqual(refs(own), [uid(11)]);
    assert.deepEqual(own.data.coverage, { returned: 1, total: 1, omitted: 0, complete: true });
    assert.equal(own.data.scope_note, PROJECT_SCOPE_NOTE);
    for (const s of ['sibling', 'company-wide duty']) assert.ok(!JSON.stringify(own).includes(s), `the read carries ${s}`);

    // The company's agent reads all three, also when it works on one project.
    for (const ctx of [f.ctx(2, 'c1'), { ...f.ctx(2, 'c1'), projectId: 1 }]) {
      const all: any = await readOne(f.env, KEY, ctx);
      assert.deepEqual(refs(all).sort(), [uid(11), uid(12), uid(13)]);
      assert.ok(!('scope_note' in all.data));
    }
  } finally { f.close(); }
});

test('a due date that is not a real date is returned as missing, never guessed', async () => {
  const f = fixture();
  try {
    f.add(11, { due: '' }); f.add(12, { due: '2027-02-30' }); f.add(13, { due: '2027-02-28' });
    const r = await f.read();
    assert.deepEqual(refs(r)[0], uid(13), 'a dated row sorts first');
    for (const x of r.data.records.slice(1)) assert.deepEqual([x.due, x.missing], [null, ['due']]);
    assert.deepEqual(r.data.missing_fields, ['due']);
    assert.equal(dueDay('2027-02-28 09:00:00'), '2027-02-28');
    for (const v of ['2027-02-280', 'soon', null, 20270228]) assert.equal(dueDay(v), null, String(v));
  } finally { f.close(); }
});

test('nothing recorded is a complete empty list; a failed query throws', async () => {
  const f = fixture();
  try {
    f.add(21, { company: 2 });
    const r = await f.read();
    assert.deepEqual([r.data.records, r.data.coverage], [[], { returned: 0, total: 0, omitted: 0, complete: true }]);
    const broken: any = { DB: { prepare: (sql: string) => { if (/FROM compliance_events/.test(sql)) throw new Error('synthetic outage'); return f.env.DB.prepare(sql); } } };
    await assert.rejects(() => readOne(broken, KEY, f.ctx()), /synthetic outage/);
  } finally { f.close(); }
});

test('withheld, with none of the rows: no seat, an inactive or missing sponsor, a project with no company or one the sponsor cannot open', async () => {
  const f = fixture();
  try {
    f.add(11); f.add(21, { company: 2 });
    for (const [sponsor, scope] of [[3, 'c1'], [3, 'p1'], [2, 'c2'], [6, 'c1'], [999, 'c1'], [2, 'p3'], [4, 'p1']] as const) {
      const r = await f.read(sponsor, scope);
      assert.ok(isWithheld(r.data), `${sponsor} on ${scope}`);
      assert.deepEqual(Object.keys(r.data).sort(), ['reason', 'withheld']);
    }
    f.db.exec("UPDATE company_profiles SET archived_at = '2026-12-01' WHERE id = 1");
    assert.ok(isWithheld((await f.read()).data), 'an archived company');
  } finally { f.close(); }
});

test('an obligation about a project the sponsor cannot open is neither listed nor counted', async () => {
  const f = fixture();
  try {
    f.add(11); f.add(12, { project: 1, title: 'Synthetic project duty' });
    assert.deepEqual(refs(await f.read(2)).sort(), [uid(11), uid(12)]);
    const r = await f.read(4);
    assert.deepEqual(refs(r), [uid(11)]);
    assert.equal(r.data.coverage.total, 1);
  } finally { f.close(); }
});

test('over the limit, open obligations are kept before done ones, and the coverage says what is left out', async () => {
  const f = fixture();
  try {
    for (let i = 0; i < OBLIGATION_LIMIT; i++) f.add(100 + i, { due: `2020-01-${String(i + 1).padStart(2, '0')}`, status: 'completed', title: 'S'.repeat(400) });
    f.add(900, { due: '2027-06-01' }); f.add(901, { due: '2027-05-01' });
    const r = await f.read();
    assert.equal(r.data.records.length, OBLIGATION_LIMIT);
    assert.deepEqual(refs(r).slice(-2), [uid(901), uid(900)]);
    assert.equal(refs(r)[0], uid(102), 'the two oldest done are the ones left out');
    assert.deepEqual(r.data.coverage, { returned: OBLIGATION_LIMIT, total: OBLIGATION_LIMIT + 2, omitted: 2, complete: false });
    assert.ok(!r.truncated && JSON.stringify(r.data).length <= READ_MAX, 'the limit fits one read');
  } finally { f.close(); }
});

test('past the service’s own cap the total is unknown, never the number read', async () => {
  const f = fixture();
  try {
    f.db.exec('BEGIN'); for (let i = 0; i <= LIST_CAP; i++) f.add(1000 + i); f.db.exec('COMMIT');
    assert.deepEqual((await f.read()).data.coverage, { returned: OBLIGATION_LIMIT, total: null, omitted: null, complete: false });
    // The cap is applied before a project agent's filter, so its own obligations may lie past it: unknown, not none.
    const own = (await f.read(2, 'p1')).data;
    assert.deepEqual([own.records, own.coverage], [[], { returned: 0, total: null, omitted: null, complete: false }]);
  } finally { f.close(); }
});

test('the board brief’s compliance dates are available through the real reader, and empty when none are recorded', async () => {
  const f = fixture();
  try {
    const p: any = await preflight(f.env, 'board-meeting-brief', f.ctx(2, 'p1'));
    assert.equal(p.inputs.find((i: any) => i.read === KEY).note, `Nothing is recorded. ${PROJECT_SCOPE_NOTE}`, 'the brief’s limit does not read as nothing due');
    const status = async () => {
      const p: any = await preflight(f.env, 'board-meeting-brief', f.ctx());
      return p.inputs.find((i: any) => i.read === KEY).status;
    };
    assert.equal(await status(), 'empty');
    f.add(11);
    assert.equal(await status(), 'available');
    f.add(12, { due: '' });
    assert.equal(await status(), 'partial');
  } finally { f.close(); }
});
