/**
 * #10444 — the D1 runbook's restore window, its pre-restore list, and the section on effects that outlived the
 * restored point. A document cannot fail, but the tables, files, queues and switches it names can move away from it.
 *
 *   node --test frontend/test/d1_recovery_provider_effects_10444.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const at = (p) => resolve(process.cwd(), p);
const raw = (p) => readFileSync(at(p), 'utf8');
const BOOK = raw('documentation/operations/D1_RECOVERY.md');
const WRANGLER = raw('wrangler.toml');

/** The text from one heading up to the next one of the same or a higher level. */
function section(heading) {
  const start = BOOK.indexOf(`\n${heading}`);
  assert.ok(start > 0, `the runbook has no "${heading}"`);
  const level = heading.match(/^#+/)[0].length;
  const rest = BOOK.slice(BOOK.indexOf('\n', start + 1));
  const end = rest.search(new RegExp(`^#{1,${level}} `, 'm'));
  return end < 0 ? rest : rest.slice(0, end);
}
const EFFECTS = section('## 8. Effects that outlived the restored point');
const BEFORE = section('### Before an in-place restore');
const rows = EFFECTS.split('\n').filter((line) => /^\| \d /.test(line)).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));

const SQL = [raw('cloudflare-worker/sql/schema_baseline.sql'),
  ...readdirSync(at('cloudflare-worker/sql/migrations')).filter((f) => f.endsWith('.sql')).map((f) => raw(join('cloudflare-worker/sql/migrations', f)))].join('\n');
const created = (table) => new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?["\`]?${table}["\`]?\\s*\\(`, 'i').test(SQL);

test('every table to reconcile exists in the schema, and none was dropped from the list', () => {
  const tables = rows.map(([, table]) => /^`(\w+)`$/.exec(table)?.[1]);
  assert.deepEqual(tables, ['orders', 'incorporations', 'queue_jobs', 'job_idempotency', 'connector_flow_steps', 'publish_sends']);
  for (const table of [...tables, 'stripe_webhook_events']) assert.ok(created(table), `${table} is created by no schema file`);
  assert.equal(created('publish_sendz'), false, 'the check can tell a misspelt table');
  for (const [n, table, wrong, record, read] of rows) {
    assert.ok(wrong && record, `row ${n} (${table}) names what is wrong and what settles it`);
    assert.match(read, /none yet|`GET \/api\//, `row ${n} (${table}) names a read, or says none yet`);
  }
});

test('every repository file the runbook cites by path exists', () => {
  const paths = [...`${EFFECTS}\n${BEFORE}`.matchAll(/`((?:cloudflare-worker|frontend|scripts|documentation|\.github)\/[\w./-]+\.\w+)`/g)].map((m) => m[1]);
  assert.ok(paths.length >= 6, `only ${paths.length} paths found`);
  for (const path of paths) assert.ok(existsSync(at(path)), `${path} does not exist`);
});

test('the rule is stated, and the queue hold is what main has', () => {
  assert.match(EFFECTS, /settled from the provider's record, never by sending again/);
  const consumers = [...new Set([...WRANGLER.matchAll(/\[\[env\.production\.queues\.consumers\]\]\s*\nqueue\s*=\s*"([^"]+)"/g)].map((m) => m[1]))].sort();
  const paused = [...BEFORE.matchAll(/queues pause-delivery ([\w-]+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(paused, consumers, 'the list pauses exactly the production consumers');
  assert.match(BEFORE, /cloudflare-worker-deploy\.yml/);
  assert.match(BEFORE, /undo bookmark/);
});

test('the two "no switch" steps are still true', () => {
  assert.match(BEFORE, /scheduled tasks: no switch/);
  assert.match(BEFORE, /members: no switch/);
  // The drain is the tick's first work, behind the lease and no flag. If a flag appears, the runbook must name it.
  const INDEX = raw('cloudflare-worker/src/index.ts');
  const tick = INDEX.slice(INDEX.indexOf('async scheduled('), INDEX.indexOf('processQueueBatch(env, 25)'));
  assert.ok(tick.length > 500, 'the drain is no longer where the runbook says');
  assert.deepEqual([...new Set([...tick.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]))].sort(), ['AI_GOVERNOR', 'RATE_LIMITS'],
    'something new gates the scheduled work: name it in "Before an in-place restore"');
});

test('no provider implements the publish lookup, as the runbook says', () => {
  const dir = 'cloudflare-worker/src/integrations/providers';
  const having = readdirSync(at(dir)).filter((f) => f.endsWith('.ts')).filter((f) => /^\s*(?:async )?findPublished\s*[(:]/m.test(raw(join(dir, f))));
  assert.deepEqual(having, [], 'a provider can now look a post up: say so in §8, row 6');
  assert.match(EFFECTS, /no provider on main implements the lookup/);
});

test('the restore window is dated, or says it is not confirmed', () => {
  const stated = /not yet confirmed on the production plan|read on \d{4}-\d{2}-\d{2} by the owner/;
  const row = BOOK.split('\n').find((line) => line.startsWith('| how far back |'));
  assert.match(row, stated, 'the table gives the window with neither a date nor the unconfirmed wording');
  const prose = BOOK.slice(BOOK.indexOf('**The window depends on the plan.**'), BOOK.indexOf('**Use Time Travel unless you cannot.**')).replace(/\s+/g, ' ');
  assert.match(prose, stated);
  assert.match(prose, /after any plan change/);
  const synopsis = BOOK.slice(BOOK.indexOf('```\nwrangler d1 time-travel'));
  assert.doesNotMatch(synopsis.slice(0, synopsis.indexOf('```', 3)), /30 days/, 'the command block repeats the figure undated');
  const rpo = raw('documentation/operations/INCIDENT_RESPONSE.md').split('\n').find((line) => line.includes('Recovery Point Objective'));
  assert.match(rpo, stated);
});

test('an incorporation payment is resent only after its member is checked, for as long as the handler matches by id alone', () => {
  const money = EFFECTS.slice(EFFECTS.indexOf('### Settling the money rows'), EFFECTS.indexOf("### What Stripe's duplicate protection"));
  assert.match(money, /Resend only if[^.]*`user_id` is the one in Stripe[^.]*`stripe_payment_intent` is empty or is this PaymentIntent/s);
  assert.match(money, /Otherwise never resend it/);
  const source = raw('cloudflare-worker/src/services/incorporations.ts');
  const handler = source.slice(source.indexOf('export async function recordPaidIncorporationFromPaymentIntent('));
  const update = /`(UPDATE incorporations[^`]+)`/.exec(handler)[1];
  assert.match(update, /WHERE id = \? AND status = 'pending_payment'$/,
    'the handler now checks more than the id: update "Settling the money rows" and follow-up 7 in §8');
  assert.match(raw('cloudflare-worker/src/routes/legal.ts'), /metadata: \{ incorporation_id: String\(\w+\), user_id: String\(user\.id\) \}/, 'Stripe carries the member');
});
