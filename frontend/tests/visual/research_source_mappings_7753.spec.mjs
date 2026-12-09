/**
 * D7753 part 2 (#7753, canvas D7738 boards FND-I07 to FND-I09 and FND-I12): staged records, one record with its
 * decision, bulk mapping and the reconciliation report, at a desk and a phone, light and dark. Signed in as the
 * security scenario's Super Admin; every /api/research-source-imports call is answered here by an in-memory stand-in
 * for the Worker over invented records (two invented organisations share a website). No baseline is committed: the
 * pictures are test output.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs research_source_mappings_7753.spec.mjs
 */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { prepare } from './_editor.mjs';
test.setTimeout(150_000);

const SOURCES = ['sample_funds', 'sample_rounds'];
const RUN = '6a0e0d0c-0000-4000-8000-00000000000a';

// D7754: the lists the page offers are the Worker's `vocabulary` on GET /mappings and POST /mappings/record, read
// here from the service file so the stand-in answers what the Worker would.
const SVC = readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'cloudflare-worker/src/services/researchSourceMapping.ts'), 'utf8');
const svcList = (name) => {
  const declarations = SVC.matchAll(/export const ([A-Z_]+) = Object\.freeze\(\[([\s\S]*?)\]/g);
  const declaration = Array.from(declarations).find(([, exportedName]) => exportedName === name);
  if (!declaration) throw new Error(name + ' is not exported by the Worker');
  return [...declaration[2].matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
};
const DECISIONS = svcList('DECISIONS');
const VOCAB = {
  kinds: svcList('KINDS'), decisions: DECISIONS, target_types: svcList('TARGET_TYPES'), grounds: svcList('GROUNDS'),
  reason_codes: svcList('REASON_CODES'), outcomes: svcList('OUTCOMES'), unresolved: svcList('UNRESOLVED_KINDS'),
  kind_decisions: {
    manager: DECISIONS, vehicle: DECISIONS, accelerator: DECISIONS, resource: DECISIONS,
    company: ['retain_private', 'reject'], funding_round: ['retain_private', 'reject'], individual: ['retain_private', 'reject'],
  },
};

function inventedRecords() {
  const out = [];
  let id = 500;
  for (let i = 0; i < 24; i++) out.push({ record_id: ++id, source_key: 'sample_funds', provider_record_id: `fun-${String(i).padStart(4, '0')}`, label: `Invented Fund ${i}`, flags: [] });
  out.push({ record_id: ++id, source_key: 'sample_funds', provider_record_id: 'fun-shared', label: 'Invented Harbour Org', flags: ['shared_website'] });
  out.push({ record_id: ++id, source_key: 'sample_rounds', provider_record_id: 'rnd-0001', label: 'Invented Labs · seed round', flags: [] });
  out.push({ record_id: ++id, source_key: 'sample_rounds', provider_record_id: 'rnd-shared', label: 'Invented Quay Org', flags: ['shared_website'] });
  out.push({ record_id: ++id, source_key: 'sample_rounds', provider_record_id: 'rnd-blank', label: null, flags: [] });
  return out;
}

async function answerMappings(page) {
  const records = inventedRecords();
  const links = new Map();
  const history = [];
  const outcome = (r) => {
    const l = links.get(r.record_id);
    if (!l) return { outcome: 'unresolved', unresolved: 'no_decision', resolved_uid: null };
    if (l.decision === 'link') return { outcome: 'linked', unresolved: null, resolved_uid: 'cat-invented-1' };
    if (l.decision === 'create') return { outcome: 'unresolved', unresolved: 'awaiting_promotion', resolved_uid: null };
    return { outcome: l.decision === 'reject' ? 'rejected' : 'retained_private', unresolved: null, resolved_uid: null };
  };
  const row = (r) => ({ ...r, kind: links.get(r.record_id)?.kind ?? null, decision: links.get(r.record_id)?.decision ?? null, ...outcome(r), candidates: r.flags.length ? 1 : 1, revision: 0 });
  const tally = (rs) => {
    const t = { staged: 0, created: 0, linked: 0, retained_private: 0, rejected: 0, unresolved: 0, no_decision: 0, awaiting_promotion: 0 };
    for (const r of rs) { const o = outcome(r); t.staged++; t[o.outcome]++; if (o.unresolved) t[o.unresolved]++; }
    return t;
  };
  await page.route(/\/api\/research-source-imports\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace('/api/research-source-imports', '');
    const body = req.method() === 'POST' ? JSON.parse(req.postData() || '{}') : null;
    if (path === '/runs') return route.fulfill({ json: { runs: [], limit: 50 } });
    if (path === '/mappings') {
      const q = Object.fromEntries(url.searchParams);
      const rows = records.map(row).filter((r) => (!q.source || r.source_key === q.source) && (!q.outcome || r.outcome === q.outcome || r.unresolved === q.outcome) && (!q.flag || r.flags.includes(q.flag)));
      const start = Number(q.offset || 0);
      return route.fulfill({ json: { records: rows.slice(start, start + 100), total: rows.length, offset: start, next_offset: null, vocabulary: VOCAB } });
    }
    if (path === '/mappings/report') {
      return route.fulfill({ json: {
        summary: { unit: 'records', links_without_staged_record: 0, sources: SOURCES.map((s) => {
          const mine = records.filter((r) => r.source_key === s);
          const kinds = {};
          for (const r of mine) (kinds[links.get(r.record_id)?.kind ?? 'unclassified'] ??= []).push(r);
          return { source_key: s, records: tally(mine), kinds: Object.fromEntries(Object.entries(kinds).map(([k, rs]) => [k, tally(rs)])),
            manifest: { run_uid: RUN, run_status: 'complete', records: { expected: mine.length, staged: mine.length, stored_versions: mine.length, matches: true }, columns: { expected: 5, stored: 5, matches: true }, cells: { expected: mine.length * 5, counted: mine.length * 5, matches: true } } };
        }) },
        lines: [], lines_total: records.length, offset: 0, next_offset: null,
      } });
    }
    if (path === '/mappings/record') {
      const r = records.find((x) => x.source_key === body.source_key && x.provider_record_id === body.provider_record_id);
      if (!r) return route.fulfill({ status: 404, json: { code: 'unknown_record' } });
      const shared = r.flags.includes('shared_website');
      return route.fulfill({ json: {
        record: { ...row(r), shared_website: shared },
        columns: [{ column: 'Fund name', class: 'fact', role: 'name' }, { column: 'Stage', class: 'fact', role: null }, { column: 'Website', class: 'fact', role: 'website' }, { column: 'Lead?', class: 'fact', role: null }, { column: 'Description', class: 'prose', role: null }, { column: 'Contact email', class: 'contact', role: null }],
        cells: [['Fund name', r.label ?? ''], ['Stage', ['Pre-seed', 'Seed']], ['Website', shared ? 'shared.example.invalid' : 'invented.example.invalid'], ['Lead?', ''], ['Description', 'An invented early-stage fund for invented software teams.']],
        versions: [{ id: r.record_id, stated_row_hash: 'a'.repeat(64), body_sha256: 'b'.repeat(64), hash_checked: 0, captured_at: '2026-11-19T10:05:00.000Z', first_run_uid: RUN }],
        supplied_flags: [], decision: links.get(r.record_id) ? { ...links.get(r.record_id), decided_by_user_id: 9001, decided_at: '2026-11-29T10:00:00.000Z', note: null } : null,
        candidates: [
          { target_type: 'catalogue_fund', target_id: 'cat-invented-1', target_source_key: null, ground: 'name_key', shared_website: false, retired: false, moved_to: null },
          { target_type: 'catalogue_fund', target_id: 'cat-invented-2', target_source_key: null, ground: 'website_host', shared_website: true, retired: false, moved_to: null },
        ],
        history: history.filter((h) => h.record_id === r.record_id),
        vocabulary: VOCAB,
      } });
    }
    if (path === '/mappings/decide') {
      const r = records.find((x) => x.source_key === body.source_key && x.provider_record_id === body.provider_record_id);
      links.set(r.record_id, { kind: body.kind, decision: body.decision, reason_code: body.reason, ground_code: body.ground ?? null, target_type: body.target?.type ?? null, target_id: body.target?.id ?? null });
      history.push({ id: history.length + 1, record_id: r.record_id, event: 'decided', kind: body.kind, decision: body.decision, ground_code: body.ground ?? null, target_type: body.target?.type ?? null, target_id: body.target?.id ?? null, reason_code: body.reason, actor_user_id: 9001, at: '2026-11-29T10:00:00.000Z' });
      return route.fulfill({ json: { written: 1, batch_uid: 'b1', unchanged: false, record: row(r) } });
    }
    if (path === '/mappings/bulk/preview') {
      const shared = body.entries.find((e) => records.find((r) => r.provider_record_id === e.provider_record_id)?.flags.includes('shared_website'));
      if (shared) return route.fulfill({ status: 422, json: { code: 'shared_website_in_list', message: 'refused', names: { source: shared.source_key, provider_record_id: shared.provider_record_id } } });
      return route.fulfill({ json: { writes: 'none', entries: body.entries.length, would_change: body.entries.length, unchanged: 0, preview_digest: 'd'.repeat(64) } });
    }
    if (path === '/mappings/bulk/apply') return route.fulfill({ json: { written: body.entries.length, unchanged: 0, batch_uid: 'b2' } });
    return route.fulfill({ status: 404, json: { code: 'run_not_found' } });
  });
  return records;
}

async function open(page, request, width, theme, path) {
  await prepare(page, request, { as: 'security' });
  await page.setViewportSize({ width, height: 900 });
  if (theme === 'dark') await page.route('**/api/settings/appearance', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { theme: 'dark' } }) : route.continue()));
  const records = await answerMappings(page);
  await page.goto(path);
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/, { timeout: 60_000 });
  return records;
}

const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const csv = (rows) => Buffer.from(['source_key,provider_record_id,kind,decision,reason', ...rows].join('\n'));

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`source import records at ${width}px in ${theme}: list, one record, decide, bulk mapping, report`, async ({ page, request }, testInfo) => {
      await open(page, request, width, theme, '/research/source-imports/records');
      await expect(page.getByTestId('source-import-records')).toBeVisible({ timeout: 60_000 });
      const list = page.getByTestId('source-import-records-list');
      await expect(list).toContainText('Staged records · 28');
      await expect(list).toContainText('Showing 1–28 of 28');
      expect(await noSideScroll(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`records-${width}-${theme}.png`), fullPage: true });

      await page.getByTestId('source-import-filter-flag').selectOption('shared_website');
      await expect(list).toContainText('Staged records · 2 match');
      await page.getByTestId('source-import-filter-source').selectOption('sample_rounds');
      await expect(list).toContainText('Staged records · 1 match');
      await page.getByTestId('source-import-filter-outcome').selectOption('created');
      await expect(page.getByTestId('source-import-records-zero')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`records-zero-${width}-${theme}.png`), fullPage: true });
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect(list).toContainText('Staged records · 28');

      // Bulk mapping: a list naming a shared-website record is refused whole; without it, previewed and applied.
      await page.getByRole('button', { name: 'Map from a file' }).click();
      const bulk = page.getByTestId('source-import-bulk-sheet');
      await page.getByTestId('source-import-bulk-file').setInputFiles({ name: 'mapping.csv', mimeType: 'text/csv', buffer: csv(['sample_funds,fun-0001,vehicle,reject,out_of_scope', 'sample_funds,fun-shared,vehicle,create,']) });
      await bulk.getByRole('button', { name: 'Preview' }).click();
      await expect(page.getByTestId('source-import-bulk-refused')).toContainText('fun-shared');
      await page.screenshot({ path: testInfo.outputPath(`bulk-refused-${width}-${theme}.png`), fullPage: true });
      await bulk.getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('button', { name: 'Map from a file' }).click();
      await page.getByTestId('source-import-bulk-file').setInputFiles({ name: 'mapping.csv', mimeType: 'text/csv', buffer: csv(['sample_funds,fun-0001,vehicle,reject,out_of_scope', 'sample_funds,fun-0002,vehicle,create,']) });
      await bulk.getByRole('button', { name: 'Preview' }).click();
      await expect(page.getByTestId('source-import-bulk-preview')).toContainText('Nothing has been written.');
      await bulk.getByRole('button', { name: 'Apply 2 decisions' }).click();
      await expect(page.getByTestId('source-import-bulk-result')).toContainText('2 decisions written');
      await page.screenshot({ path: testInfo.outputPath(`bulk-applied-${width}-${theme}.png`), fullPage: true });
      await bulk.locator('button', { hasText: /^Close$/ }).click();

      // One record, opened from the list: its fields, private part, and the decision Sheet.
      await page.getByRole('link', { name: 'Invented Fund 5', exact: true }).filter({ visible: true }).first().click();
      await expect(page.getByTestId('source-import-record-fields')).toContainText('Blank in the source', { timeout: 30_000 });
      await expect(page.getByTestId('source-import-record-private')).toContainText('Withheld · not sent');
      expect(await noSideScroll(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`record-${width}-${theme}.png`), fullPage: true });
      await page.getByRole('button', { name: 'Decide what this record is' }).click();
      const sheet = page.getByTestId('source-import-decide-sheet');
      await expect(sheet).toContainText('Shared website');
      await page.getByTestId('source-import-decide-kind').selectOption('vehicle');
      await sheet.getByRole('radio').first().check();
      await page.screenshot({ path: testInfo.outputPath(`decide-${width}-${theme}.png`), fullPage: true });
      await page.getByTestId('source-import-decide-save').click();
      await expect(page.getByTestId('source-import-record-saved')).toContainText('Linked');
      await expect(page.getByTestId('source-import-record-history')).toContainText('cat-invented-1');

      // The report: the Worker's five outcomes per source and kind, adding up.
      await page.goto('/research/source-imports/report');
      await expect(page.getByTestId('source-import-report-outcomes')).toContainText('Adds up', { timeout: 60_000 });
      await expect(page.getByTestId('source-import-report-sample_funds')).toContainText('Matches');
      expect(await noSideScroll(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`report-${width}-${theme}.png`), fullPage: true });
    });
  }
}
