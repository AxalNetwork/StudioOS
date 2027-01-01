/**
 * D11263 (#11263): a filing reminder whose day was missed, or whose delivery failed, is sent by a later run, once.
 *
 * Over the full schema, for the three sources: a venture's formation step, its entity's obligation, and a company's
 * own compliance event.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/filing_reminders_catch_up_11263.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { filingReminderWindow, sendFilingReminders } from '../src/services/filingReminders.ts';

const DUE = '2026-12-15';
const LEAD = '2026-12-01';
const SOURCES = ['Event', 'Obligation', 'Step'];

/** One founder of one venture, who is also the company's admin, with one filing of each source due on `due`. */
function world(due = DUE) {
  const db = openSchema();
  db.exec(`INSERT INTO users(id,name,email,role,is_active) VALUES (11263,'Synthetic founder','catch-up@example.test','founder',1);
    INSERT INTO entities(id,name,entity_type) VALUES (11263,'Synthetic entity','project');
    INSERT INTO projects(id,name,entity_id) VALUES (11263,'Synthetic venture',11263);
    INSERT INTO project_members(project_id,user_id,role,status) VALUES (11263,11263,'owner','accepted');
    INSERT INTO company_profiles(id,uid,company_name) VALUES (11263,'company-11263','Synthetic company');
    INSERT INTO user_company_links(uid,company_id,user_id,role_in_company,is_primary_admin) VALUES ('l-11263',11263,11263,'Founder',1);
    INSERT INTO formation_steps(project_id,title,state,due_date,created_by) VALUES (11263,'Step','todo','${due}',11263);
    INSERT INTO entity_obligations(uid,entity_id,kind,cadence,title,due_date,status) VALUES ('ob-11263',11263,'annual_report','annual','Obligation','${due}','open');
    INSERT INTO compliance_events(project_id,company_id,jurisdiction,event_type,title,due_date) VALUES (NULL,11263,'us','other','Event','${due}');`);
  const env = { DB: d1Over(db), ENVIRONMENT: 'development' } as any;
  const sent: Array<{ title: string; body: string }> = [];
  const state = { fail: false };
  const deliver: Parameters<typeof sendFilingReminders>[3] = async (_env, args) => {
    if (state.fail) return null;
    sent.push({ title: args.title, body: String(args.body) });
    return sent.length;
  };
  const run = async (today: string) => {
    sent.length = 0;
    const n = await sendFilingReminders(env, today, 14, deliver);
    assert.equal(n, sent.length);
    return { titles: sent.map((x) => x.title).sort(), bodies: [...new Set(sent.map((x) => x.body))] };
  };
  const ledger = () => (db.prepare(`SELECT source, reminder_date, attempted_on, sent_at IS NOT NULL AS sent FROM filing_reminder_deliveries
    UNION ALL SELECT 'event', reminder_date, attempted_on, sent_at IS NOT NULL FROM filing_reminder_event_deliveries ORDER BY 2, 1`).all() as any[]).map((r) => ({ ...r }));
  /** Two runs at once: what each says it sent, and what went out. */
  const both = async (today: string) => {
    sent.length = 0;
    const n = await Promise.all([0, 1].map(() => sendFilingReminders(env, today, 14, deliver)));
    return { counted: n[0] + n[1], titles: sent.map((x) => x.title).sort() };
  };
  return { db, run, both, state, ledger };
}
const all = (words: string) => SOURCES.map((s) => `${s} ${words}`);
const NONE = { titles: [], bodies: [] };

test('#11263: the window a filing is in, by the day it opened', () => {
  const at = (today: string) => filingReminderWindow(DUE, today, 14);
  assert.deepEqual(['2026-11-30', LEAD, '2026-12-02', '2026-12-14', DUE, '2026-12-16', '2026-12-18', '2026-12-19'].map(at),
    [null, LEAD, LEAD, LEAD, DUE, DUE, DUE, null]);
  assert.equal(filingReminderWindow('2026-02-30', '2026-02-28', 14), null, 'not a real day');
});

test('#11263: a missed lead day is made up by the next run, once, and says how long is left', async () => {
  const w = world();
  try {
    assert.deepEqual(await w.run('2026-11-30'), NONE);
    assert.deepEqual(await w.run('2026-12-02'), { titles: all(`is due ${DUE}`), bodies: ['This filing is due in 13 days.'] });
    assert.deepEqual(w.ledger().map((r) => r.reminder_date), [LEAD, LEAD, LEAD], 'recorded under the day the window opened');
    for (const day of ['2026-12-02', '2026-12-03', '2026-12-14']) assert.deepEqual(await w.run(day), NONE, day);
    assert.deepEqual((await w.run(DUE)).bodies, ['This filing is due today.'], 'the due day is still its own reminder');
    assert.deepEqual(await w.run('2026-12-16'), NONE);
  } finally { w.db.close(); }
});

test('#11263: a missed due day is made up for three days, with only the due reminder, and not after', async () => {
  for (const [day, body] of [['2026-12-16', 'This filing was due yesterday and is still open.'], ['2026-12-18', 'This filing was due 3 days ago and is still open.']]) {
    const w = world();
    try {
      assert.deepEqual(await w.run(day), { titles: all(`was due ${DUE}`), bodies: [body] });
      assert.deepEqual(w.ledger().map((r) => r.reminder_date), [DUE, DUE, DUE]);
      assert.deepEqual(await w.run('2026-12-18'), NONE);
    } finally { w.db.close(); }
  }
  const late = world();
  try { assert.deepEqual(await late.run('2026-12-19'), NONE); } finally { late.db.close(); }
  const eve = world();
  try { assert.deepEqual((await eve.run('2026-12-14')).bodies, ['This filing is due in 1 day.']); } finally { eve.db.close(); }
});

test('#11263: a failed delivery is tried again by the next day\'s run, once a day, until it is sent', async () => {
  const w = world();
  try {
    w.state.fail = true;
    assert.deepEqual(await w.run(LEAD), NONE);
    assert.deepEqual(w.ledger().map((r) => [r.attempted_on, r.sent]), [[LEAD, 0], [LEAD, 0], [LEAD, 0]]);
    w.state.fail = false;
    assert.deepEqual(await w.run(LEAD), NONE, 'a second run the same day does not race the first');
    assert.equal((await w.run('2026-12-02')).titles.length, 3);
    assert.deepEqual(w.ledger().map((r) => [r.reminder_date, r.attempted_on, r.sent]), Array(3).fill([LEAD, '2026-12-02', 1]));
    assert.deepEqual(await w.run('2026-12-03'), NONE);
    // A row the earlier code left unsent has no attempt day.
    w.db.exec('UPDATE filing_reminder_deliveries SET sent_at = NULL, attempted_on = NULL; UPDATE filing_reminder_event_deliveries SET sent_at = NULL, attempted_on = NULL;');
    assert.equal((await w.run('2026-12-03')).titles.length, 3);
  } finally { w.db.close(); }
});

test('#11263: two runs at once on a catch-up day send one notification per filing, on a first try and on a retry', async () => {
  const once = { counted: 3, titles: all(`is due ${DUE}`) };
  const first = world();
  try { assert.deepEqual(await first.both('2026-12-02'), once); } finally { first.db.close(); }
  const again = world();
  try {
    again.state.fail = true;
    await again.run(LEAD);
    again.state.fail = false;
    assert.deepEqual(await again.both('2026-12-02'), once);
  } finally { again.db.close(); }
});
