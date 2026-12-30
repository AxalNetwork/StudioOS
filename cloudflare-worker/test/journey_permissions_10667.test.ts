/**
 * #10667 (D10667): the checks the ten-journey record had no test for.
 *
 * Most journeys already have a test that their result is right and that a missing input is named. What was missing
 * is the third question: does the result stop being readable when the permission behind it goes? Each row here reads
 * a marked record through the whole Worker (`src/index.ts`), withdraws the permission, and reads again. The second
 * read must refuse, carry none of the record, and change nothing. A third read by someone who still holds the
 * permission shows that the record itself is still there.
 *
 * It also holds the expected-result and missing-input cases for the technology review and the sales follow-up.
 *
 * LOCAL SIMULATION. Synthetic people and ventures only (`_role_qualification_8688.ts`); no model, no network.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/journey_permissions_10667.test.ts
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.ts';
import { HQ, hqWorld, tokenFor, type World } from './_role_qualification_8688.ts';
import { memKV } from './_mem_kv.mjs';
import { removeMigratedDatabases } from './_storage_schema.ts';

const P = HQ.project.A, FOUNDER = HQ.founder.A, TEAMMATE = 777, SUPER = HQ.superAdmin;
const LEAD = HQ.partner.A, NEXT_LEAD = HQ.partner.B, REVIEWER = HQ.advisor.A;
const MARK = 'Quokka';
const sent: string[] = [];
const realFetch = globalThis.fetch;
before(() => { globalThis.fetch = (async (u: any) => { sent.push(String(u?.url ?? u)); throw new Error('no network in this test'); }) as typeof fetch; });
after(() => { globalThis.fetch = realFetch; removeMigratedDatabases(); });

function world(): World {
  const w = hqWorld();
  // A founder in their own right, so leaving this team is all that changes.
  w.db.exec(`INSERT INTO founders (id, uid, name, email) VALUES (1777, 'f-teammate', 'Teammate (synthetic)', 'teammate@qa.invalid');
    INSERT INTO users (id, uid, name, email, role, is_active, email_verified, kyc_status, founder_id, subscription_tier, subscription_status)
      VALUES (${TEAMMATE}, 'u-teammate', 'Teammate (synthetic)', 'teammate@qa.invalid', 'founder', 1, 1, 'approved', 1777, 'studio', 'active');
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (${P}, ${TEAMMATE}, 'cofounder', 'accepted');`);
  return w;
}
async function call(w: World, who: number, method: string, path: string, body?: unknown) {
  const res = await worker.fetch(new Request(`https://unit.test${path}`, {
    method, headers: { authorization: `Bearer ${await tokenFor(w, who)}`, 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  }), { ...w.env, RATE_LIMITS: memKV() }, { waitUntil() {}, passThroughOnException() {} } as any);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* a CSV */ }
  return { status: res.status, text, json };
}
const ok = <T extends { status: number; text: string }>(r: T, want = 200): T => { assert.equal(r.status, want, r.text.slice(0, 200)); return r; };

/** What a refused read must leave alone: the records of the journeys below, as stored. */
const stored = (w: World) => JSON.stringify(['competitor_candidates', 'market_sizing_versions', 'project_metrics', 'contacts', 'contact_tasks',
  'dd_case_memos', 'dd_sections', 'ai_usage_logs'].map((t) => w.db.prepare(`SELECT * FROM ${t}`).all()));

const leaveTeam = (w: World) => w.db.exec(`UPDATE project_members SET status = 'removed' WHERE project_id = ${P} AND user_id = ${TEAMMATE}`);
const moveVenture = (w: World) => w.db.exec(`UPDATE projects SET founder_id = ${HQ.founderRow.B} WHERE id = ${P}`);

async function openCase(w: World) {
  const made = ok(await call(w, SUPER, 'POST', '/api/dd/cases',
    { subject_type: 'project', subject_id: P, subject_label: 'Venture A (synthetic)', lead_user_id: LEAD }), 201);
  const tech = Number((w.db.prepare("SELECT id FROM dd_sections WHERE section_key = 'product_tech'").get() as any).id);
  return { uid: String(made.json.uid), tech };
}

type Journey = {
  id: string; reader: number; still: number; why: string;
  seed(w: World): Promise<string>; mark: RegExp; withdraw(w: World, path: string): unknown;
};
const JOURNEYS: Journey[] = [
  {
    id: 'competitor comparison', reader: FOUNDER, still: HQ.founder.B, why: 'the venture moved to another founder',
    async seed(w) {
      w.db.exec(`INSERT INTO competitor_analyses (id, user_id, project_id, mode, title, status, inputs_json, edited, created_at, updated_at)
          VALUES ('ca-1', ${FOUNDER}, ${P}, 'manual', 'Rivals', 'complete', '{}', 0, '2026-12-01 09:00:00', '2026-12-01 09:00:00');
        INSERT INTO competitor_candidates (id, analysis_id, name, category, created_at) VALUES ('cc-1', 'ca-1', '${MARK} Ledgers', 'direct', '2026-12-01 09:00:00');`);
      return `/api/founder/validate/competitors/${P}/export.csv`;
    },
    mark: /Quokka Ledgers/, withdraw: moveVenture,
  },
  {
    id: 'readiness checklist', reader: FOUNDER, still: HQ.founder.B, why: 'the venture moved to another founder',
    seed: async () => `/api/cycles/raise/modules/fundraising-readiness?project=${P}`,
    mark: /"slug":"fundraising-readiness"/, withdraw: moveVenture,
  },
  {
    id: 'market sizing', reader: TEAMMATE, still: FOUNDER, why: 'the co-founder left the team',
    async seed(w) {
      ok(await call(w, FOUNDER, 'POST', `/api/market-sizing/projects/${P}/versions`, { assumptions: {
        population: '41,200 firms', acv: '$18,000 / year', samPct: '14', winRate: '8', capacity: '4', horizonMonths: '24',
        salesCycleMonths: '3', retentionPct: '90', targetYear: '2027', runway: '18', geography: 'Europe' } }), 201);
      return `/api/market-sizing/projects/${P}/versions`;
    },
    mark: /"computed_tam":741600000/, withdraw: leaveTeam,
  },
  {
    id: 'runway', reader: TEAMMATE, still: FOUNDER, why: 'the co-founder left the team',
    async seed(w) {
      w.db.exec(`INSERT INTO project_metrics (project_id, snapshot_date, source, cash_balance, net_burn) VALUES (${P}, '2026-11-30', 'manual', 300000, 25000)`);
      return `/api/cycles/grow/modules/revenue-and-traction?project=${P}`;
    },
    mark: /Runway uses cash and burn as of 2026-11-30/, withdraw: leaveTeam,
  },
  {
    id: 'sales next actions', reader: TEAMMATE, still: FOUNDER, why: 'the co-founder left the team',
    async seed(w) { await prospect(w); return `/api/grow/prospects?project=${P}`; },
    mark: /Quokka Buyer/, withdraw: leaveTeam,
  },
  {
    id: 'technology review', reader: REVIEWER, still: LEAD, why: 'the reviewer was taken off the section',
    async seed(w) {
      const c = await openCase(w);
      ok(await call(w, SUPER, 'POST', `/api/dd/cases/${c.uid}/sections/${c.tech}/assign`, { user_id: REVIEWER }));
      return `/api/dd/cases/${c.uid}`;
    },
    mark: /Product & Technology Risk/,
    async withdraw(w, path) {
      const row = w.db.prepare('SELECT section_id FROM dd_reviewers WHERE user_id = ?').get(REVIEWER) as any;
      ok(await call(w, SUPER, 'DELETE', `${path}/sections/${row.section_id}/reviewers/${REVIEWER}`));
    },
  },
  {
    id: 'diligence memo', reader: LEAD, still: NEXT_LEAD, why: 'another partner took over the case',
    async seed(w) {
      const c = await openCase(w);
      ok(await call(w, LEAD, 'PUT', `/api/dd/cases/${c.uid}/memo`, { summary: `${MARK} memo summary` }));
      return `/api/dd/cases/${c.uid}/memo`;
    },
    mark: /Quokka memo summary/,
    withdraw: async (w, path) => ok(await call(w, SUPER, 'PATCH', path.replace(/\/memo$/, ''), { lead_user_id: NEXT_LEAD })),
  },
];

/** A buyer on the venture's sales pipeline, through the route; returns the contact's uid. */
async function prospect(w: World): Promise<string> {
  return ok(await call(w, FOUNDER, 'POST', '/api/grow/prospects', { project: P, name: `${MARK} Buyer`, email: 'buyer@qa.invalid' }), 201).json.uid;
}

for (const j of JOURNEYS) {
  test(`withdrawn permission: ${j.id}: once ${j.why}, the record is refused and unchanged`, async () => {
    const w = world();
    const path = await j.seed(w);
    assert.match(ok(await call(w, j.reader, 'GET', path)).text, j.mark, 'readable while the permission holds');
    await j.withdraw(w, path);
    const before = stored(w), outside = sent.length;
    const refused = await call(w, j.reader, 'GET', path);
    assert.ok([403, 404].includes(refused.status), `answered ${refused.status}`);
    assert.doesNotMatch(refused.text, j.mark, 'the refusal carries none of the record');
    assert.equal(stored(w), before, 'the refused read changed nothing');
    assert.equal(sent.length, outside, 'and sent nothing out');
    assert.match(ok(await call(w, j.still, 'GET', path)).text, j.mark, 'whoever still holds the permission reads it');
  });
}

test('technology review: the reviewer signs the section off, and the case shows it', async () => {
  const w = world(), c = await openCase(w);
  ok(await call(w, SUPER, 'POST', `/api/dd/cases/${c.uid}/sections/${c.tech}/assign`, { user_id: REVIEWER }));
  w.db.exec(`INSERT INTO dd_attachments (case_id, section_id, uploaded_by_user_id, file_key, filename) VALUES (1, ${c.tech}, ${REVIEWER}, 'synthetic', 'nda.pdf')`);
  ok(await call(w, REVIEWER, 'POST', `/api/dd/cases/${c.uid}/sections/${c.tech}/verdict`, { verdict: 'warn', reviewer_notes: 'Licences unclear.' }));
  const section = ok(await call(w, LEAD, 'GET', `/api/dd/cases/${c.uid}`)).json.sections.find((s: any) => s.id === c.tech);
  assert.deepEqual([section.section_key, section.verdict, section.status], ['product_tech', 'warn', 'completed']);
});

test('technology review: with no signed NDA the verdict is refused by name, and nothing is recorded', async () => {
  const w = world(), c = await openCase(w);
  ok(await call(w, SUPER, 'POST', `/api/dd/cases/${c.uid}/sections/${c.tech}/assign`, { user_id: REVIEWER }));
  const before = stored(w);
  const r = await call(w, REVIEWER, 'POST', `/api/dd/cases/${c.uid}/sections/${c.tech}/verdict`, { verdict: 'pass' });
  assert.equal(r.status, 412);
  assert.match(r.json.error, /Signed NDA/);
  assert.equal(stored(w), before);
});

test('sales next actions: a dated follow-up on a buyer is that buyer\'s next date on the pipeline', async () => {
  const w = world(), uid = await prospect(w);
  const card = async () => ok(await call(w, FOUNDER, 'GET', `/api/grow/prospects?project=${P}`)).json.columns.flatMap((x: any) => x.cards)[0];
  assert.equal((await card()).due_date, null, 'none recorded is none, never a date of its own');
  ok(await call(w, FOUNDER, 'POST', `/api/contacts/${uid}/tasks`, { title: 'Send the pilot terms', due_date: '2026-12-29' }), 201);
  assert.deepEqual([(await card()).name, (await card()).due_date], [`${MARK} Buyer`, '2026-12-29']);
});

test('sales next actions: a follow-up with no title is refused by name, and nothing is recorded', async () => {
  const w = world(), uid = await prospect(w), before = stored(w);
  const r = await call(w, FOUNDER, 'POST', `/api/contacts/${uid}/tasks`, { due_date: '2026-12-29' });
  assert.equal(r.status, 400);
  assert.equal(r.json.detail, 'title required');
  assert.equal(stored(w), before);
});
