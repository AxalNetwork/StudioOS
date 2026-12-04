/** D7722: mounted reads against the migrated synthetic database, including live consent, source gates and month rollover. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { studyRefKind } from '../src/services/studyRefs/registry.ts';
import { kinds as competitorKinds } from '../src/services/studyRefs/competitor.ts';
import refs from '../src/routes/research_study_refs.ts';
import venture, { payback } from '../src/routes/research_study_venture.ts';
import { loadInterviews, isHeld, loadDemand, weeklySignups } from '../src/services/cycleValidate.ts';

const app = new Hono().route('/api/research/projects', refs).route('/api/research/projects', venture);
const secret = 'unit-test-7722-synthetic-signing-key';
function fixture(t: any) {
  const db = openSchema();
  t.after(() => db.close());
  db.exec(`INSERT INTO founders(id,name,email) VALUES(3,'Fixture','owner@example.test');
    INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES(701,'a@example.test','One','founder',3,1),(702,'b@example.test','Two','investor',NULL,1);
    INSERT INTO projects(id,uid,name,founder_id) VALUES(81,'venture-a','A',3),(82,'venture-b','B',3);
    INSERT INTO research_projects(id,uid,owner_user_id,title,question,created_by) VALUES(9,'study-one',701,'Study','Q',701);
    INSERT INTO research_studies(project_id,owner_user_id,venture_project_id,created_by) VALUES(9,701,81,701);
    INSERT INTO customer_segments(id,project_id,name,name_norm) VALUES(4,81,'Segment A','segment a');
    INSERT INTO research_study_segments(id,uid,project_id,name,validate_segment_id,position,sample_note,created_by)
      VALUES(7,'segment-one',9,'Study A',4,1,'Small sample',701);
    INSERT INTO discovery_interviews(id,project_id,kind,interviewee_name,notes,quote_consent,pains_json,segment_id,stage,interview_date)
      VALUES(1,81,'interview','PRIVATE','SECRET',1,'["permitted phrase"]',4,'done','2026-05-01'),
            (2,81,'interview','PRIVATE','SECRET',0,'["private phrase"]',4,'done','2026-05-02'),
            (3,81,'interview','PRIVATE','SECRET',0,NULL,4,NULL,'2026-05-03'),
            (4,81,'interview','PRIVATE','SECRET',0,NULL,NULL,'booked','2026-05-04');
    INSERT INTO hypotheses(id,project_id,code,claim) VALUES(11,81,'H1','Claim');
    INSERT INTO pain_groups(id,project_id,title) VALUES(8,81,'Time');
    INSERT INTO hypothesis_experiments(id,uid,project_id,hypothesis_id,title,result,status) VALUES
      (20,'exp-one',81,11,'Test','Result','done'),(21,'exp-two',81,11,'Test',NULL,'planned'),(22,'exp-three',81,11,'Test','Partial','running');
    INSERT INTO hypothesis_evidence_links(uid,project_id,hypothesis_id,kind,ref_id,direction,strength) VALUES
      ('l1',81,11,'interview','1','supports','anecdote'),('l2',81,11,'interview','2','supports','anecdote'),
      ('l3',81,11,'interview','3','supports','anecdote'),('l4',81,11,'experiment','20','contradicts','pattern');
    INSERT INTO demand_signals(id,project_id,kind,who,status,amount_cents,currency,period,signal_date,interview_id) VALUES
      (5,81,'would_pay','PRIVATE','confirmed',1200,'usd','month','2026-05-02',1),
      (6,81,'loi','PRIVATE','to_confirm',NULL,NULL,NULL,'2026-05-03',NULL),
      (7,81,'waitlist','PRIVATE','counted',NULL,NULL,NULL,'2026-05-04',NULL);
    INSERT INTO revenue_entries(id,uid,project_id,customer,amount_cents,currency,revenue_type,received_on,verification)
      VALUES(5,'pay-a',81,'PRIVATE',1500,'usd','pilot','2026-05-03','supported');
    INSERT INTO waitlist_signups(project_id,email,audience) VALUES(81,'never@example.test','customer'),(81,'legacy@example.test',NULL),(81,'excluded@example.test','investor'),(81,'excluded2@example.test','investor');
    INSERT INTO growth_channels(id,uid,project_id,name,utm_source) VALUES(1,'channel-a',81,'Channel','example');
    INSERT INTO channel_spend(channel_id,month,spend_cents) VALUES(1,'2026-05',6000),(1,'2026-06',4800);
    INSERT INTO contacts(uid,project_id,audience,email,utm_json,created_at) VALUES('contact1',81,'customer','one@example.test','{"utm_source":"example"}','2026-05-03');
    INSERT INTO markets(uid,project_id,name,demand_score,demand_source) VALUES('market-a',81,'Market',4,'Fixture source');
    INSERT INTO market_sizing_versions(id,uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months)
      VALUES(1,'sizing-version',81,1,2,100,90,80,'capacity',24);
    INSERT INTO market_sizing_version_inputs(version_id,input_key,value,unit) VALUES
      (1,'acv',120,'USD per year'),(1,'capacity',3,'deals per month'),(1,'salesCycleMonths',2,'months'),(1,'retentionPct',80,'percent');`);
  const sql: string[] = [];
  const base = d1Over(db);
  const env = { DB: { ...base, prepare(s: string) { sql.push(s); return base.prepare(s); } }, JWT_SECRET: secret, ENVIRONMENT: 'development' };
  async function call(path: string, body?: any, who = 701) {
    const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    const response = await app.request('/api/research/projects/study-one/study/' + path, {
      method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    }, env);
    return { status: response.status, body: await response.json() as any };
  }
  async function add(kind: string, id: string | number, filed = false) {
    const source_key = kind === 'sizing_version' ? String(id) : '81:' + id;
    const result = await call('refs', { kind, source_key, topic: kind === 'sizing_version' ? 'size' : 'demand', ...(filed && { segment_uid: 'segment-one' }) });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.ref.state, 'ok', JSON.stringify(result.body));
    return result.body.ref;
  }
  return { db, env, sql, call, add };
}
// Compile the production projections on a second schema containing only the permitted columns.
// SQLite rejects an extra column even if the fixture never populates it.
function checkValidateSql(statements: string[]) {
  const allow = new DatabaseSync(':memory:');
  const columns = {
    research_study_refs: 'id project_id venture_project_id', research_studies: 'project_id venture_project_id',
    projects: 'id founder_id deleted_at', customer_segments: 'id project_id name archived_at',
    discovery_interviews: 'id project_id kind stage done_at interview_date created_at icp_fit segment_id quote_consent pains_json',
    hypotheses: 'id project_id code claim retired_at', pain_groups: 'id project_id title',
    hypothesis_experiments: 'id project_id title method result status stopped_at',
    hypothesis_evidence_links: 'id project_id hypothesis_id kind ref_id direction strength',
    demand_signals: 'id project_id kind status amount_cents currency period signal_date interview_id',
    revenue_entries: 'id project_id revenue_type amount_cents currency received_on verification',
    waitlist_signups: 'project_id audience',
  };
  try {
    for (const [name, fields] of Object.entries(columns)) allow.exec('CREATE TABLE ' + name + '(' + fields.split(' ').join(',') + ')');
    for (const sql of statements) {
      assert.doesNotMatch(sql, /\b(validation_decisions?\w*|interview_sessions?\w*|\w*transcript\w*)\b/i);
      assert.doesNotMatch(sql.replaceAll(/COUNT\(\*\)/gi, 'COUNT(1)'), /\*/);
      allow.prepare('EXPLAIN ' + sql);
    }
  } finally { allow.close(); }
}

test('Validate evidence matches the source counts, keeps opposing links, and enforces live consent even for the writer', async t => {
  const f = fixture(t);
  for (const [kind, ids] of Object.entries({ segment:[4], interview:[1,2,3,4], experiment:[20,21,22], demand_signal:[5,6,7], payment:[5], waitlist:[81], hypothesis:[11], pain_group:[8] })) {
    for (const id of ids) await f.add(kind === 'interview' ? 'discovery_interview' : 'validate_' + kind, id, kind === 'experiment' && id === 20);
  }
  const before = await f.call('venture/demand');
  const groups = before.body.validate.segments;
  const g = groups.find((s: any) => s.segment === 'segment-one');
  assert.deepEqual([g.interviews_held, g.experiments_with_results, g.sample_note], [3,1,'Small sample']);
  assert.deepEqual(g.evidence.filter((r: any) => r.reference_kind === 'discovery_interview').map((r: any) => r.direction), [['supports'],['supports'],['supports']]);
  assert.deepEqual(g.evidence.find((r: any) => r.reference_kind === 'validate_experiment').links, [{ hypothesis_id: 11, direction: 'contradicts', strength: 'pattern' }]);
  const unsegmented = groups.find((s: any) => s.segment === null);
  assert.equal(unsegmented.name, 'No segment recorded');
  assert.deepEqual(unsegmented.evidence.filter((r: any) => ['booked','planned','running','to_confirm'].includes(r.status)).map((r: any) => r.counted), [false,false,false,false]);
  assert.equal(unsegmented.evidence.find((r: any) => r.status === 'planned').direction, 'direction not recorded');
  assert.deepEqual([g.stages.stated_willingness,g.stages.pre_sale,g.stages.trial,g.stages.repeat], [1,null,null,null]);
  const signal = g.evidence.find((r: any) => r.kind === 'would_pay');
  assert.deepEqual([signal.amount_cents,signal.currency,signal.period,signal.status,signal.date],[1200,'usd','month','confirmed','2026-05-02']);
  assert.equal(unsegmented.evidence.find((r: any) => r.kind === 'pilot').proof_level, 'supported');
  assert.match(JSON.stringify(before.body), /permitted phrase/);
  assert.doesNotMatch(JSON.stringify(before.body), /private phrase|PRIVATE|SECRET|never@example/);
  const saved = f.db.prepare('SELECT label,pinned_summary FROM research_study_refs').all();
  assert.doesNotMatch(JSON.stringify(saved), /phrase|PRIVATE|Segment A|SECRET/);
  const first = (await f.call('refs')).body.refs.find((r: any) => r.pinned?.phrases?.length);
  f.db.exec("UPDATE discovery_interviews SET quote_consent=0 WHERE id=1");
  const after = (await f.call('refs')).body.refs.find((r: any) => r.uid === first.uid);
  assert.deepEqual(after.pinned.phrases, []);
  assert.notEqual(after.current_version,first.current_version);
  f.db.exec("UPDATE discovery_interviews SET notes='another secret' WHERE id=1");
  assert.equal((await f.call('refs')).body.refs.find((r: any) => r.uid === first.uid).current_version, after.current_version);
  // Capture just the resolvers, so every new statement is checked, even one naming an entirely new table.
  const stored = f.db.prepare('SELECT id, owner_user_id, kind, source_key, venture_project_id, pinned_version, pinned_summary FROM research_study_refs').all();
  f.sql.length = 0;
  for (const row of stored) {
    const resolver = studyRefKind(row.kind)!;
    const owner = { id: 701, role: 'founder', founder_id: 3 } as any;
    await resolver.locate(f.env as any, owner, row.source_key);
    await resolver.resolve(f.env as any, owner, [row]);
  }
  checkValidateSql(f.sql);
  const ctx = { env: f.env as any, projectId:81, today:'2026-05-31' };
  assert.equal(g.interviews_held,(await loadInterviews(ctx)).filter(isHeld).length);
  const demand = await loadDemand(ctx);
  const evidence = groups.flatMap((s: any) => s.evidence);
  assert.equal(evidence.filter((r: any) => r.method === 'Recorded demand signal' && r.counted).length,demand.signals.filter(s => s.status !== 'to_confirm').length);
  assert.equal(evidence.find((r: any) => r.reference_kind === 'validate_waitlist').count,(await weeklySignups(ctx,13)).total);
});

test('Grow keeps the attachment month, uses current CAC and gates visits and modules independently', async t => {
  t.mock.timers.enable({ apis:['Date'], now: Date.UTC(2026,4,15) });
  const f = fixture(t);
  f.db.exec(`INSERT INTO integrations(id,uid,user_id,provider_key,status,auth_type) VALUES(44,'int-ph',701,'posthog','active','oauth_mcp');
    INSERT INTO posthog_project_links(uid,integration_id,project_id,posthog_project_id,linked_by) VALUES('link-a',44,81,'5',701);
    INSERT INTO posthog_tracked_metrics(uid,integration_id,project_id,insight_short_id,insight_name,role,module,unit,created_by)
      VALUES('visit-fixture',44,81,'a','Fixture visits','visits','revenue_and_traction','count',701);
    INSERT INTO posthog_metric_facts(integration_id,project_id,module,kind,fact_key,period,value,as_of)
      VALUES(44,81,'revenue_and_traction','metric','metric:visit-fixture','2026-05-01',1253,'2026-05-15');`);
  const channel = await f.add('grow_channel_month','channel-a');
  await f.add('grow_market_readiness','market-a');
  await f.add('sizing_version','sizing-version');
  await f.add('discovery_interview',1);
  let result = (await f.call('venture/entry-plan')).body;
  assert.equal(result.grow.visits.value,1253);
  f.db.exec("UPDATE posthog_metric_facts SET value=3217 WHERE project_id=81");
  assert.equal((await f.call('venture/demand')).body.grow.visits.value,3217);
  const plan = result.entry_plan;
  assert.deepEqual([plan.sizing[0].capacity_deals_per_month,plan.sizing[0].sales_cycle_months,plan.sizing[0].horizon_months,plan.sizing[0].retention_pct],[3,2,24,80]);
  const p = plan.channels[0].payback[0];
  assert.deepEqual([p.label,p.months,p.inputs.channel_cac_cents,p.inputs.annual_revenue_per_account],['Payback on revenue',6,6000,120]);
  // D7724 (#7724) registers the price_observation resolver: with no price referenced, prices read ok and empty.
  assert.deepEqual(plan.prices, {state:'ok',readings:[],withheld:[]});
  const market = result.grow.readings.find((r: any) => r.kind === 'grow_market_readiness');
  assert.deepEqual([market.parts[0].score,market.parts[0].source,market.parts[1].state,market.score],[4,'Fixture source','not_recorded',null]);
  t.mock.timers.setTime(Date.UTC(2026,5,15));
  result = (await f.call('venture/entry-plan')).body;
  const c = result.entry_plan.channels[0];
  assert.deepEqual([c.attached.month,c.attached.spend_cents,c.attached.cac_cents,c.current.month,c.current.spend_cents,c.current.currency,c.current.cac_cents],['2026-05',6000,6000,'2026-06',4800,'USD',null]);
  assert.equal(c.payback[0].reason,c.current.cac_reason);
  assert.match(c.current.cac_reason,/no customer attributed/);
  const stored = JSON.parse(f.db.prepare('SELECT pinned_summary FROM research_study_refs WHERE uid=?').get(channel.uid).pinned_summary);
  assert.deepEqual(Object.keys(stored).sort(),['cac_cents','cac_reason','currency','customers','month','read_at','spend_cents']);
  assert.equal((await f.call('venture/demand',undefined,702)).status,404);
  f.db.exec("UPDATE users SET role='partner',founder_id=NULL WHERE id=701");
  result = (await f.call('venture/demand')).body;
  assert.deepEqual([result.validate.state,result.grow.state],['ok','refused']);
  f.db.exec("UPDATE users SET role='exploring' WHERE id=701; INSERT INTO project_members(project_id,user_id,role,status) VALUES(81,701,'advisor','accepted')");
  result = (await f.call('venture/demand')).body;
  assert.deepEqual([result.validate.state,result.grow.state],['refused','ok']);
  assert.match(result.grow.visits.reason,/team only/);
  assert.equal(result.grow.visits.value,null);
  f.db.exec('UPDATE research_studies SET venture_project_id=82 WHERE project_id=9');
  assert.deepEqual((await f.call('refs')).body.refs.find((r: any) => r.uid === channel.uid),{uid:channel.uid,kind:'grow_channel_month',state:'refused'});
  f.db.exec('UPDATE research_studies SET venture_project_id=81 WHERE project_id=9');
  f.db.exec("UPDATE users SET role='investor' WHERE id=701");
  const list = (await f.call('refs')).body.refs;
  const iv = list.find((r: any) => r.kind === 'discovery_interview');
  assert.deepEqual(iv, { uid: iv.uid, kind: 'discovery_interview', state: 'refused' });
  const denied = list.find((r: any) => r.uid === channel.uid);
  assert.deepEqual(denied,{uid:channel.uid,kind:'grow_channel_month',state:'refused'});
  const body = {kind:'discovery_interview',topic:'demand',source_key:'81:1'};
  const existing = await f.call('refs',body);
  assert.equal(existing.status,404);
  assert.deepEqual(existing,await f.call('refs',{...body,source_key:'81:999'}));
  f.db.exec("UPDATE users SET role='founder',founder_id=3 WHERE id=701; DELETE FROM discovery_interviews WHERE id=1");
  assert.deepEqual((await f.call('refs')).body.refs.find((r: any) => r.uid === iv.uid), iv);
  f.db.exec("UPDATE users SET role='founder',founder_id=3 WHERE id=701; UPDATE projects SET deleted_at='2026-06-01' WHERE id=81");
  assert.equal((await f.call('venture/demand')).body.state,'gone');
  assert.equal((await f.call('refs')).body.refs.find((r: any) => r.uid === channel.uid).state,'gone');
});

test('Validate and Grow attachments require the linked venture when the write commits', async t => {
  const f = fixture(t);
  const missing = await f.call('refs', {kind:'discovery_interview', topic:'demand', source_key:'81:999'});
  assert.equal(missing.status, 404);
  const batch = f.env.DB.batch.bind(f.env.DB);
  f.env.DB.batch = statements => {
    f.db.exec('UPDATE research_studies SET venture_project_id=82 WHERE project_id=9');
    return batch(statements);
  };
  for (const [kind, source_key] of [['discovery_interview','81:1'], ['grow_channel_month','81:channel-a']]) {
    f.db.exec('UPDATE research_studies SET venture_project_id=81 WHERE project_id=9');
    const attempt = await f.call('refs', {kind, topic:'demand', source_key});
    assert.deepEqual(attempt, missing);
  }
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_study_refs').get().n, 0);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM activity_logs WHERE action='research_study_ref_added'").get().n, 0);
});

test('venture reads retain reference versions, context, real segment IDs and registry availability', async t => {
  const f = fixture(t);
  const iv = await f.add('discovery_interview', 1);
  const pain = await f.add('validate_pain_group', 8);
  const studyRef = await f.add('sizing_version', 'sizing-version');
  f.db.exec("UPDATE discovery_interviews SET quote_consent=0 WHERE id=1; UPDATE research_study_segments SET archived_at='2026-06-01' WHERE id=7");
  const groups = (await f.call('venture/demand')).body.validate.segments;
  const group = groups.find((g: any) => g.evidence.some((e: any) => e.uid === iv.uid));
  const changed = group.evidence.find((e: any) => e.uid === iv.uid);
  assert.deepEqual([group.segment,group.validate_segment_id,changed.pinned_version,changed.is_current],[null,4,iv.pinned_version,false]);
  assert.notEqual(changed.current_version, changed.pinned_version);
  const context = groups.flatMap((g: any) => g.evidence).find((e: any) => e.uid === pain.uid);
  assert.deepEqual([context.title,context.is_current], ['Time',true]);
  // D7724 (#7724) registers the real price_observation resolver; switch it off to read the unavailable branch, and back.
  const price = competitorKinds.find(k => k.kind === 'price_observation')!;
  assert.ok(price, 'the price_observation resolver is registered');
  const wasAvailable = price.available;
  price.available = false;
  t.after(() => { price.available = wasAvailable; });
  const read = async () => (await f.call('venture/entry-plan')).body.entry_plan;
  let plan = await read();
  assert.deepEqual([plan.state,plan.channels_state,plan.sizing[0].current_version,plan.prices.state],
    ['ok','ok',studyRef.current_version,'not_recorded']);
  price.available = true;
  plan = await read();
  assert.deepEqual(plan.prices, {state:'ok',readings:[],withheld:[]});
  f.db.exec("UPDATE users SET role='partner',founder_id=NULL WHERE id=701");
  assert.equal((await read()).channels_state, 'refused');
});

test('payback uses recorded per-channel inputs in one currency and permits a recorded zero CAC', () => {
  assert.equal(payback({cac_cents:0,currency:'USD'},120,'USD').months,0);
  assert.match(payback({cac_cents:300,currency:'USD'},120,'EUR').reason!,/same recorded currency/);
  assert.match(payback({cac_cents:300,currency:'USD'},null,'USD').reason!,/annual revenue/);
  assert.equal(payback({cac_cents:null,cac_reason:'source reason'},120,'USD').reason,'source reason');
});
