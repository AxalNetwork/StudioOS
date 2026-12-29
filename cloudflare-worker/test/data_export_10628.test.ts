/**
 * D10628 (#10628) — a cap table or Financials export is previewed, then
 * downloaded with its manifest. Preview, file and manifest come from one
 * authorized selection; the access and the data are read again at download.
 *
 * The CSV is read back here by its own RFC 4180 reader (`readCsv`), which
 * shares no code with the exporters. Real mounted routers over the real SQLite
 * schema; synthetic people and ventures only.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import captable from '../src/routes/captable.ts';
import financials from '../src/routes/financials.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { manifestText } from '../src/services/dataExport.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const SECRET = 'synthetic-export-preview-10628-'.repeat(3);
const FOUNDER = 4; const COFOUNDER = 5; const ADVISOR = 6; const OTHER = 7; const ADVISOR_TWO = 8;
const drivers = { starting_cash: 12345.67, price_per_unit: 10, units_month_0: 5, monthly_growth_pct: 0, cac: 0, monthly_churn_pct: 0, salaries_monthly: 10, opex_monthly: 0, gross_margin_pct: 50, horizon_months: 12 };

const scratch = mkdtempSync(join(tmpdir(), 'export-10628-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const seeded = join(scratch, 'seeded.sqlite');
{
  const db = new DatabaseSync(seeded, { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, founder_id, is_active, subscription_tier) VALUES
      (4, 'founder', 'Synthetic founder', 'founder@example.invalid', 40, 1, 'studio'),
      (5, 'founder', 'Synthetic cofounder', 'cofounder@example.invalid', 50, 1, 'studio'),
      (6, 'advisor', 'Synthetic advisor', 'advisor@example.invalid', NULL, 1, 'free'),
      (7, 'founder', 'Other founder', 'other@example.invalid', 70, 1, 'studio'),
      (8, 'advisor', 'Second advisor', 'advisor2@example.invalid', NULL, 1, 'free');
    INSERT INTO projects (id, uid, name, founder_id) VALUES (10, 'ventureten', 'Venture Ten', 40), (20, 'venturetwenty', 'Venture Twenty', 70), (30, 'empty', 'Venture Empty', 40);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (10, 5, 'cofounder', 'accepted'), (10, 6, 'advisor', 'accepted'), (10, 8, 'advisor', 'accepted');
    INSERT INTO cap_table_holders (id, user_id, project_id, name, kind, source) VALUES
      (101, 4, 10, 'Zoë Müller 李', 'founder', 'manual'),
      (102, 4, 10, 'Sam Lee', 'founder', 'manual'),
      (103, 4, 10, 'Sam Lee', 'investor', 'manual'),
      (104, 4, 10, '=SUM(1,2) "Q", Ltd', 'investor', 'manual'),
      (105, 4, 10, 'Hidden Employee', 'employee', 'manual');
    INSERT INTO cap_table_share_classes (id, uid, project_id, name, kind, authorized_shares) VALUES
      (901, 'classcommon', 10, 'Common', 'common', 10000), (902, 'classempty', 10, 'Series Seed', 'preferred', NULL), (903, 'classpool', 10, 'Pool', 'option_pool', 700);
    INSERT INTO cap_table_issuances (project_id, kind, holder_id, holder_name, class_id, shares, issued_on, source, origin, status) VALUES
      (10, 'founding', 101, NULL, 901, 600, '2026-01-02', 'typed', 'owner', 'recorded'),
      (10, 'founding', 102, NULL, 901, 250, '2026-01-02', 'typed', 'owner', 'recorded'),
      (10, 'founding', 103, NULL, 901, 100, '2026-02-03', 'typed', 'owner', 'recorded'),
      (10, 'founding', 104, NULL, 901, 13, NULL, 'typed', 'owner', 'recorded'),
      (10, 'founding', 105, NULL, 901, 37, '2026-11-30', 'typed', 'owner', 'recorded'),
      (10, 'grant', 105, NULL, 903, 77, '2026-11-30', 'typed', 'owner', 'recorded');`);
  db.close();
}

let serial = 0;
type F = { db: DatabaseSync; env: any; hook: { sql: RegExp | null; run: () => void; fail: boolean } };
/** `hook` runs, or fails, the first time a statement matching `sql` is prepared: a change that lands while a file is being made. */
function fixture(): F {
  const file = join(scratch, `${++serial}.sqlite`);
  copyFileSync(seeded, file);
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  const real: any = d1Over(db);
  const hook: F['hook'] = { sql: null, run: () => {}, fail: false };
  const DB = new Proxy(real, {
    get(target, key) {
      if (key !== 'prepare') { const v = target[key]; return typeof v === 'function' ? v.bind(target) : v; }
      return (sql: string) => {
        if (hook.sql?.test(sql)) {
          if (hook.fail) throw new Error('synthetic read failure: Hidden Employee');
          hook.sql = null; hook.run();
        }
        return target.prepare(sql);
      };
    },
  });
  return { db, env: { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' }, hook };
}

const app = new Hono();
app.route('/captable', captable as any);
app.route('/financials', financials as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));

async function call(f: F, who: number | null, path: string, method = 'GET', body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who !== null) {
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  }
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, f.env);
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* CSV */ }
  return { status: res.status, body: json, text, headers: res.headers };
}
const CAP = '/captable/register/10';
const FIN = '/financials/10';
const preview = (f: F, who: number, base = CAP) => call(f, who, `${base}/export/preview`);
const download = (f: F, who: number | null, seal: string, base = CAP) => call(f, who, `${base}/export/download?preview=${encodeURIComponent(seal)}`);
const grant = (f: F, who: number, level: string) => {
  f.db.prepare("UPDATE cap_table_access_grants SET revoked_at = datetime('now') WHERE project_id = 10 AND user_id = ? AND revoked_at IS NULL").run(who);
  f.db.prepare('INSERT INTO cap_table_access_grants (project_id, user_id, level, granted_by) VALUES (10, ?, ?, 4)').run(who, level);
};
const revoke = (f: F, who: number) => f.db.prepare("UPDATE cap_table_access_grants SET revoked_at = datetime('now') WHERE project_id = 10 AND user_id = ? AND revoked_at IS NULL").run(who);
const audits = (f: F) => f.db.prepare("SELECT * FROM activity_logs WHERE action = 'cap_table_register_exported'").all() as any[];
const code = (r: { body: any }) => r.body?.code ?? r.body?.error;
/** A refusal carries a code, no file and no row of the table. */
function refused(r: Awaited<ReturnType<typeof call>>, status: number, want: string) {
  assert.equal(r.status, status, r.text);
  assert.equal(code(r), want);
  assert.equal(r.body.files, undefined);
  assert.doesNotMatch(r.text, /Sam Lee|Hidden Employee|Zoë|starting_cash/);
}

/** RFC 4180, on its own: quotes, doubled quotes, commas and line breaks inside a cell. Shares nothing with services/csv.ts. */
function readCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false; let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') { cell += ch; i++; } else if (text[i + 1] === '"') { cell += '"'; i += 2; } else { quoted = false; i++; }
    } else if (ch === '"' && cell === '') { quoted = true; i++; }
    else if (ch === ',') { row.push(cell); cell = ''; i++; }
    else if (ch === '\n' || (ch === '\r' && text[i + 1] === '\n')) { row.push(cell); rows.push(row); row = []; cell = ''; i += ch === '\r' ? 2 : 1; }
    else { cell += ch; i++; }
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
/** The rows under a heading row, as records, until the row `stop` accepts. */
function tableAfter(rows: string[][], title: string, stop: (r: string[]) => boolean) {
  const at = rows.findIndex((r) => r[0] === title);
  assert.ok(at >= 0, `the file has a ${title} section`);
  const head = rows[at + 1]; const out: Array<Record<string, string>> = [];
  for (let i = at + 2; i < rows.length && !stop(rows[i]); i++) out.push(Object.fromEntries(head.map((h, n) => [h, rows[i][n] ?? ''])));
  return { head, out };
}
const factOf = (rows: Array<{ label: string; value: string }>, label: string) => rows.find((r) => r.label === label)?.value;
const files = (r: { body: any }) => ({ data: r.body.files.find((x: any) => x.role === 'data'), manifest: r.body.files.find((x: any) => x.role === 'manifest') });

test('cap table: an independent reader gets the rows and totals the preview and the manifest state', async () => {
  const f = fixture();
  const p = await preview(f, FOUNDER);
  assert.equal(p.status, 200, p.text);
  assert.equal(p.headers.get('Cache-Control'), 'no-store');
  assert.equal(p.body.manifest_version, 1);
  assert.equal(audits(f).length, 0, 'a preview is not a download');
  const d = await download(f, FOUNDER, p.body.preview);
  assert.equal(d.status, 200, d.text);
  const { data, manifest } = files(d);

  const rows = readCsv(data.text);
  const holders = tableAfter(rows, 'Holders', (r) => r[0].startsWith('Total shares'));
  assert.deepEqual(holders.out.map((h) => [h.Holder, h.Shares, h.Options, h['Holder ID']]), [
    ['Zoë Müller 李', '600', '0', '101'],
    ['Sam Lee', '250', '0', '102'],
    ['Sam Lee', '100', '0', '103'],
    ['\'=SUM(1,2) "Q", Ltd', '13', '0', '104'],
    ['Hidden Employee', '37', '77', '105'],
  ], 'Unicode, quotes, a formula made inert, and two holders with one name kept apart by id');
  const total = rows.find((r) => r[0] === 'Total shares')!;
  assert.equal(holders.out.reduce((s, h) => s + Number(h.Shares), 0), 1000);
  assert.equal(total[holders.head.indexOf('Shares')], '1000', 'the total sits under Shares');
  assert.equal(factOf(p.body.totals, 'Total shares'), '1,000');
  assert.equal(factOf(p.body.counts, 'Holders'), String(holders.out.length));

  const securities = tableAfter(rows, 'Securities', () => false);
  assert.deepEqual(securities.out.map((s) => [s.Security, s.Authorized, s.Issued]), [['Common', '10000', '1000'], ['Series Seed', '', '0'], ['Pool', '700', '']],
    'an unknown authorized count is empty; a class that issued nothing is 0; the two never look alike');
  const col = (section: string, name: string) => p.body.columns.find((c: any) => c.section === section && c.name === name);
  assert.deepEqual([col('Securities', 'Authorized').not_recorded, col('Securities', 'Authorized').zero], [1, 0]);
  assert.deepEqual([col('Securities', 'Issued').not_recorded, col('Securities', 'Issued').zero], [0, 1], 'a pool has no Issued, which is not a missing one');
  assert.deepEqual(p.body.columns.filter((c: any) => c.section === 'Holders').map((c: any) => c.name), holders.head, 'every column in the file is explained, in order');
  assert.deepEqual(p.body.columns.filter((c: any) => c.section === 'Securities').map((c: any) => c.name), securities.head);

  assert.match(manifest.text, /^Manifest version: 1\r$/m);
  assert.match(manifest.text, /^Holders: 5\r$/m);
  assert.match(manifest.text, /^Total shares: 1,000\r$/m);
  assert.match(manifest.text, /^Fully diluted shares: 1,700\r$/m);
  assert.match(manifest.text, /^Currency: None\./m);
  assert.match(manifest.text, /^Latest issuance date: 2026-11-30\r$/m);
  assert.match(manifest.text, /^Issuances with no date: 1\r$/m);
  assert.match(manifest.text, /Securities \/ Authorized: .*Not recorded: 1\. Zero: 0\./);
  assert.match(manifest.text, /can't import this file back/);
  assert.equal(audits(f).length, 1);
});

test('name, media type, encoding, length and digest describe the bytes that leave', async () => {
  const f = fixture();
  f.db.prepare('INSERT INTO financial_models (project_id, assumptions_json, updated_by) VALUES (10, ?, 4)').run(JSON.stringify(drivers));
  for (const [base, name] of [[CAP, /^cap-table-10-\d{4}-\d\d-\d\d\.csv$/], [FIN, /^Venture_Ten_financials\.csv$/]] as const) {
    const p = await preview(f, FOUNDER, base);
    const { data, manifest } = files(await download(f, FOUNDER, p.body.preview, base));
    assert.match(data.name, name);
    assert.equal(data.name, p.body.file.name);
    assert.equal(data.media_type, 'text/csv; charset=utf-8');
    assert.equal(p.body.file.media_type, data.media_type);
    assert.equal(p.body.file.encoding, 'UTF-8');
    assert.equal(manifest.name, data.name.replace(/\.csv$/, '.manifest.txt'));
    assert.equal(manifest.name, p.body.manifest_file);
    assert.equal(manifest.media_type, 'text/plain; charset=utf-8');
    const bytes = Buffer.from(data.text, 'utf8');
    assert.equal(data.bytes, bytes.length);
    assert.notEqual(bytes.subarray(0, 2).toString('latin1'), 'PK', 'CSV text, not a zip');
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(data.sha256, digest);
    assert.ok(manifest.text.includes(`SHA-256: ${digest}\r\n`));
    assert.ok(manifest.text.includes(`Bytes: ${bytes.length}\r\n`));
    const old = await call(f, FOUNDER, `${base}/export.csv`);
    assert.equal(old.text, data.text, 'the older route answers the same bytes');
    assert.match(old.headers.get('Content-Type') || '', /^text\/csv/);
    assert.ok((old.headers.get('Content-Disposition') || '').includes(data.name));
  }
});

test('an Investor-level advisor: withheld holders are counted and nothing in any answer names or prices them', async () => {
  const f = fixture();
  grant(f, ADVISOR, 'investor');
  const p = await preview(f, ADVISOR);
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.withheld.count, 1);
  assert.match(JSON.stringify(p.body), /One row per holder\. Which class each issuance was/, 'and what adding up loses is said before the download');
  assert.equal(factOf(p.body.counts, 'Holders'), '4');
  const d = await download(f, ADVISOR, p.body.preview);
  const old = await call(f, ADVISOR, `${CAP}/export.csv`);
  const { data, manifest } = files(d);
  assert.equal(old.text, data.text, 'the older route holds the same line');
  const rows = readCsv(data.text);
  const holders = tableAfter(rows, 'Holders', (r) => r[0].startsWith('Total shares'));
  assert.deepEqual(holders.head, ['Holder', 'Security type', 'Shares', 'Source', 'Holder ID']);
  assert.deepEqual(holders.out.map((h) => h['Holder ID']), ['101', '102', '103', '104']);
  assert.deepEqual(rows.find((r) => r[0].startsWith('Total shares')), ['Total shares (holders listed)', '', '963']);
  assert.match(manifest.text, /^Withheld holders: 1, counted and never named\r$/m);
  // 37 shares, 77 options, 1,000 issued, 1,700 diluted and the day they were issued each give the hidden holding away.
  for (const text of [p.text.replace(/"(preview|made_at)":"[^"]*"/g, ''), data.text, manifest.text.replace(/^(SHA-256|Bytes|Prepared at): .*$/gm, '')]) {
    assert.doesNotMatch(text, /Hidden|Employee|\b105\b|\b37\b|\b77\b|\b1,?000\b|\b1,?700\b|2026-11-30/);
  }
  // A withheld holder's shares can change without a word to this reader: the preview still matches.
  f.db.exec("UPDATE cap_table_issuances SET shares = 40 WHERE holder_id = 105 AND kind = 'founding'");
  f.db.exec("UPDATE cap_table_holders SET name = 'Renamed Hidden' WHERE id = 105");
  assert.equal((await download(f, ADVISOR, p.body.preview)).status, 200, 'the seal says nothing about a withheld holding');
});

test('the levels: full exports all, Summary, Own position, None and a revoked grant export nothing, nor does an advisor nobody set a level for', async () => {
  const f = fixture();
  for (const path of [`${CAP}/export/preview`, `${CAP}/export.csv`, '/captable/record/10/export.csv']) refused(await call(f, ADVISOR, path), 403, 'export_not_shared');
  assert.equal((await call(f, ADVISOR, '/captable/record/10')).body.capabilities.export, false, 'no level set: the page still reads, and draws no live Export');
  grant(f, ADVISOR, 'full');
  assert.equal((await preview(f, ADVISOR)).body.withheld.count, 0);
  for (const level of ['summary', 'own_position', 'none']) {
    grant(f, ADVISOR, level);
    refused(await preview(f, ADVISOR), 403, 'export_not_shared');
    refused(await call(f, ADVISOR, `${CAP}/export.csv`), 403, 'export_not_shared');
    refused(await call(f, ADVISOR, '/captable/record/10/export.csv'), 403, 'export_not_shared');
  }
  // A revoked Full is no level at all.
  grant(f, ADVISOR, 'full');
  revoke(f, ADVISOR);
  refused(await preview(f, ADVISOR), 403, 'export_not_shared');
  const record = await call(f, ADVISOR, '/captable/record/10');
  assert.equal(record.body.capabilities.export, false, 'the page is told, so it draws no live Export');
  assert.equal((await call(f, FOUNDER, '/captable/record/10')).body.capabilities.export, true);
  grant(f, ADVISOR_TWO, 'full');
  refused(await preview(f, ADVISOR), 403, 'export_not_shared');
  assert.equal((await preview(f, ADVISOR_TWO)).status, 200, "one advisor's level never touches another's");
  grant(f, ADVISOR, 'investor');
  refused(await call(f, ADVISOR, '/captable/record/10/export.csv'), 403, 'export_not_shared');
});

test('access removed after the preview: refused at download, with no file and no audit row', async () => {
  const f = fixture();
  grant(f, ADVISOR, 'full');
  const a = (await preview(f, ADVISOR)).body.preview;
  revoke(f, ADVISOR);
  refused(await download(f, ADVISOR, a), 403, 'export_access_lost');
  grant(f, ADVISOR_TWO, 'full');
  const b = (await preview(f, ADVISOR_TWO)).body.preview;
  f.db.exec('DELETE FROM project_members WHERE user_id = 8');
  refused(await download(f, ADVISOR_TWO, b), 403, 'export_access_lost');
  assert.equal(audits(f).length, 0);
});

test('access narrowed after the preview: refused, then a fresh preview shows less', async () => {
  const f = fixture();
  grant(f, ADVISOR, 'full');
  const full = (await preview(f, ADVISOR)).body.preview;
  grant(f, ADVISOR, 'investor');
  refused(await download(f, ADVISOR, full), 409, 'export_access_changed');
  // Edit to view: a co-founder made an advisor.
  const edit = await preview(f, COFOUNDER);
  assert.ok(edit.body.columns.some((c: any) => c.name === 'Email'));
  f.db.exec("UPDATE project_members SET role = 'advisor' WHERE user_id = 5");
  refused(await download(f, COFOUNDER, edit.body.preview), 403, 'export_access_lost'); // an advisor with no level yet
  grant(f, COFOUNDER, 'full');
  refused(await download(f, COFOUNDER, edit.body.preview), 409, 'export_access_changed');
  const view = await preview(f, COFOUNDER);
  assert.ok(!view.body.columns.some((c: any) => c.name === 'Email'));
  assert.equal((await download(f, COFOUNDER, view.body.preview)).status, 200);
  assert.equal(audits(f).length, 1);
});

test('access removed or narrowed while the file is being made: nothing built for the wider reader is answered', async () => {
  for (const [change, status, want] of [['revoke', 403, 'export_access_lost'], ['investor', 409, 'export_access_changed']] as const) {
    const f = fixture();
    grant(f, ADVISOR, 'full');
    const seal = (await preview(f, ADVISOR)).body.preview;
    for (const path of [`${CAP}/export/download?preview=${seal}`, `${CAP}/export.csv`]) {
      grant(f, ADVISOR, 'full');
      f.hook.sql = /FROM cap_table_issuances/; f.hook.run = () => (change === 'revoke' ? revoke(f, ADVISOR) : grant(f, ADVISOR, 'investor'));
      refused(await call(f, ADVISOR, path), status, want);
    }
    assert.equal(audits(f).length, 0);
  }
});

test('the data changed after the preview: refused as out of date, and a fresh preview downloads', async () => {
  const f = fixture();
  const seal = (await preview(f, FOUNDER)).body.preview;
  f.db.exec("UPDATE cap_table_issuances SET shares = 601 WHERE holder_id = 101");
  refused(await download(f, FOUNDER, seal), 409, 'export_preview_stale');
  const again = await preview(f, FOUNDER);
  assert.equal((await download(f, FOUNDER, again.body.preview)).status, 200);
});

test("a seal is one person's, one venture's and one export's, and cannot be made up", async () => {
  const f = fixture();
  f.db.prepare('INSERT INTO financial_models (project_id, assumptions_json, updated_by) VALUES (10, ?, 4)').run(JSON.stringify(drivers));
  const mine: string = (await preview(f, FOUNDER)).body.preview;
  refused(await download(f, COFOUNDER, mine), 400, 'export_preview_invalid');
  refused(await download(f, FOUNDER, (await preview(f, FOUNDER, FIN)).body.preview), 400, 'export_preview_invalid');
  refused(await download(f, FOUNDER, mine, '/captable/register/30'), 400, 'export_preview_invalid');
  for (const bad of ['', 'v1.x.y.z', mine.slice(0, -1), mine.replace('v1', 'v2')]) refused(await download(f, FOUNDER, bad), 400, 'export_preview_invalid');
  // A person with no standing learns nothing from someone else's seal: the plain refusal, as with none.
  const stranger = await download(f, OTHER, mine);
  const plain = await call(f, OTHER, `${CAP}/export.csv`);
  assert.deepEqual([stranger.status, stranger.text], [plain.status, plain.text]);
  assert.equal((await download(f, null, mine)).status, 401);
  assert.equal((await preview(f, FOUNDER, '/captable/register/20')).status, 403, "another founder's venture");
  assert.equal(audits(f).length, 0);
});

test('nothing recorded: the preview says so and the download makes no file', async () => {
  const f = fixture();
  const p = await preview(f, FOUNDER, '/captable/register/30');
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.empty, true);
  assert.equal(factOf(p.body.totals, 'Total shares')!.startsWith('Not recorded'), true, 'no record is not a total of 0');
  refused(await download(f, FOUNDER, p.body.preview, '/captable/register/30'), 409, 'export_empty');
});

test('a failed read or a failed audit row downloads nothing and never repeats the raw error', async () => {
  const f = fixture();
  const seal = (await preview(f, FOUNDER)).body.preview;
  for (const sql of [/FROM cap_table_issuances/, /INSERT INTO activity_logs/]) {
    f.hook.sql = sql; f.hook.fail = true;
    refused(await download(f, FOUNDER, seal), 500, 'cap_register_export_failed');
    f.hook.fail = false; f.hook.sql = null;
  }
  assert.equal((await download(f, FOUNDER, seal)).status, 200);
});

test('Financials: months, totals, units and an undefined ratio read back as the preview states', async () => {
  const f = fixture();
  assert.equal((await call(f, FOUNDER, FIN, 'PUT', { assumptions: drivers })).status, 200);
  const p = await preview(f, FOUNDER, FIN);
  assert.equal(p.status, 200, p.text);
  const { data, manifest } = files(await download(f, FOUNDER, p.body.preview, FIN));
  const rows = readCsv(data.text);
  const months = tableAfter(rows, '## Projection', (r) => r[0] === '');
  assert.equal(months.out.length, 12);
  assert.equal(factOf(p.body.counts, 'Projection months'), '12');
  assert.equal(rows.find((r) => r[0] === 'starting_cash')![1], '12345.67', 'major units, as typed: never cents');
  // Worked out here, not by the exporter: 5 units at 10, half margin, 10 of cost.
  assert.deepEqual([months.out[0].Revenue, months.out[0].Net, months.out[0].Cash], ['50', '15', '12360.67']);
  const revenue = months.out.reduce((s, m) => s + Number(m.Revenue), 0);
  assert.equal(revenue, 600);
  assert.equal(rows.find((r) => r[0] === 'Total revenue (horizon)')![1], '600');
  assert.equal(factOf(p.body.totals, 'Total revenue (horizon)'), '600 major units');
  assert.equal(Number(rows.find((r) => r[0] === 'Ending cash')![1]), Number(months.out[11].Cash));
  assert.deepEqual(rows.find((r) => r[0] === 'LTV / CAC'), ['LTV / CAC', ''], 'a ratio over a CAC of 0 is empty, not 0');
  assert.deepEqual(months.out.map((m) => m.Marketing), Array(12).fill('0'), 'a real zero is written as 0');
  assert.deepEqual(p.body.columns.filter((c: any) => c.section === 'Projection').map((c: any) => c.name), months.head);
  assert.equal(p.body.columns.find((c: any) => c.name === 'Marketing').zero, 12);
  assert.match(manifest.text, /^Currency: USD, /m);
  assert.match(manifest.text, /^Projection dates: Month numbers only/m);
  assert.match(manifest.text, /Projection \/ Revenue: .*Unit: major units, up to 2 decimals/);
  assert.deepEqual(p.body.formats.map((x: any) => [x.name, x.offered]), [['CSV', true], ['XLSX', false]]);
  assert.match(p.body.formats[1].reason, /Not offered/);
});

test('Financials: a changed model, a lost venture and another founder are refused', async () => {
  const f = fixture();
  await call(f, FOUNDER, FIN, 'PUT', { assumptions: drivers });
  const seal = (await preview(f, FOUNDER, FIN)).body.preview;
  assert.ok([403, 404].includes((await preview(f, OTHER, FIN)).status));
  assert.ok([403, 404].includes((await download(f, OTHER, seal, FIN)).status));
  await call(f, FOUNDER, FIN, 'PUT', { assumptions: { ...drivers, price_per_unit: 11 } });
  refused(await download(f, FOUNDER, seal, FIN), 409, 'export_preview_stale');
  const next = (await preview(f, FOUNDER, FIN)).body.preview;
  f.hook.sql = /SELECT assumptions_json/; f.hook.run = () => f.db.exec('UPDATE projects SET founder_id = 70 WHERE id = 10');
  refused(await download(f, FOUNDER, next, FIN), 403, 'export_access_lost');
  refused(await download(f, FOUNDER, next, FIN), 403, 'export_access_lost');
});

test('Financials: a model with a driver missing is refused, never filled in; a failed read is not "nothing saved"', async () => {
  const f = fixture();
  const { cac: _cac, ...partial } = drivers;
  f.db.prepare('INSERT INTO financial_models (project_id, assumptions_json, updated_by) VALUES (10, ?, 4)').run(JSON.stringify(partial));
  refused(await preview(f, FOUNDER, FIN), 409, 'forecast_incomplete');
  refused(await call(f, FOUNDER, `${FIN}/export.csv`), 409, 'forecast_incomplete');
  f.hook.sql = /SELECT assumptions_json/; f.hook.fail = true;
  refused(await preview(f, FOUNDER, FIN), 500, 'financials_export_failed');
});

test('a name with a line break cannot write a manifest line of its own', async () => {
  const f = fixture();
  f.db.prepare('UPDATE projects SET name = ? WHERE id = 10').run('Venture\r\nTotal shares: 9\u2028Holders: 9');
  const p = await preview(f, FOUNDER);
  const text = files(await download(f, FOUNDER, p.body.preview)).manifest.text;
  assert.equal(text.split(/[\r\n\u2028]+/).filter((l: string) => l.startsWith('Total shares:')).length, 1);
  const { files: _files, preview: _seal, ...description } = p.body;
  assert.doesNotMatch(manifestText(description, { sha256: 'x', bytes: 1, preparedAt: 'now' }), /\nHolders: 9/);
});
