/**
 * D8507 (#8507) — hosted Stage A's receipt and its sweep, the pure half. No
 * filesystem, no spawn, no network, so `stageASweep.test.mjs` holds every
 * rule to account. `scripts/agent-stage-a.mjs` writes the receipt;
 * `scripts/agent-stage-a-sweep.mjs` lists, selects and deletes.
 *
 * WHY. Stage A's own `finally` deletes what it created, but a cancelled or
 * timed-out job is killed from outside and that block may never run. The
 * workflow's second job, `if: always()`, sweeps what the run left behind.
 *
 * THE RECEIPT is one JSON line per resource, appended the moment `wrangler`
 * has created it (the Worker's line is written before its first deploy, since
 * a failed deploy can still leave a script). A job killed mid-write leaves at
 * most one torn last line, which `parseReceipt` drops and counts.
 *
 * THE SELECTION RULE. A resource is swept only when its name is one of the
 * run's own Stage A names (`stageANames`): the Worker `studioos-s4594-<run>`,
 * the KV titles `studioos-s4594-<run>-<binding>`, the queues, buckets and
 * Workflows `studioos-<kind>-s4594-<run>` (and `-dlq`), and the D1 rehearsal
 * side `studioos-rehearsal-<run>-src`. The receipt never widens that: a
 * receipt line whose name is not the run's is refused and reported, so a
 * corrupt or edited receipt cannot point the sweep at anything else. The
 * receipt's job is to carry ids (a KV namespace is deleted by id) and to show
 * what the run itself recorded; the listing is what decides.
 *
 * THE COMPLETENESS RULE (D10415). A kind counts as read only when its
 * inventory is provably whole; anything else is `unread`, which counts as
 * left. `readInventory` reads each kind one of two ways:
 *   - to the end: `wrangler` itself follows every page (D1, KV), or this file
 *     asks for page after page until one comes back empty (Workflows). A full
 *     last page, a repeated page or a page that cannot be parsed is not an end.
 *   - by name (the Worker, queues, buckets), for the names the run would have
 *     created and the ones its receipt holds. Only the tool's own "does not
 *     exist" answer is absent; any other error is unread. The one page the tool
 *     prints for queues and buckets can add a name to delete, and is never
 *     proof that a name is gone.
 * What an incomplete read did find is still deleted.
 */

import { RUN_RE, stageANames, stageASections, toCreate } from './stageARun.mjs';

export const RECEIPT_KINDS = Object.freeze(['worker', 'd1', 'kv', 'queue', 'bucket', 'workflow']);

/** One receipt line. Throws on a kind it does not know or a name that is not the run's. */
export function receiptLine(run, { kind, name, id = null }, at = new Date()) {
  if (!RECEIPT_KINDS.includes(kind)) throw new Error(`not a Stage A resource kind: ${kind}`);
  if (!isRunName(run, kind, name)) throw new Error(`refusing a receipt line for ${kind} ${JSON.stringify(name)}: not run ${run}'s`);
  return `${JSON.stringify({ run, kind, name, id: id ?? null, at: at.toISOString() })}\n`;
}

/** Parses a receipt. A line that is not JSON (a torn last write) or not this run's is dropped and counted. */
export function parseReceipt(text, run) {
  const entries = [];
  let torn = 0;
  const refused = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { torn += 1; continue; }
    if (!e || e.run !== run || !RECEIPT_KINDS.includes(e.kind) || !isRunName(run, e.kind, e.name)) { refused.push(e?.name ?? null); continue; }
    entries.push({ kind: e.kind, name: e.name, id: e.id ?? null });
  }
  return { entries, torn, refused };
}

/** True only for a name the run itself would have created for that kind. */
export function isRunName(run, kind, name) {
  const runId = String(run ?? '');
  if (!RUN_RE.test(runId) || typeof name !== 'string') return false;
  const n = stageANames(runId);
  if (kind === 'worker') return name === n.worker;
  if (kind === 'd1') return name === n.d1.name;
  if (kind === 'kv') return n.kv.some((kv) => name === kv.title);
  if (!['queue', 'bucket', 'workflow'].includes(kind)) return false;
  const match = /^studioos-[a-z-]+?-s4594-([a-z0-9]{6,20})(-dlq)?$/.exec(name);
  return Boolean(match) && match[1] === runId &&
    (kind === 'queue' || !match[2]);
}

const PLACEHOLDER_IDS = { d1: '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12), kv: { TOKENS: '0', RATE_LIMITS: '0', OAUTH_KV: '0' } };

/** The queue, bucket and Workflow names this run would create from `wrangler.toml`, with the ones its receipt holds. */
export function expectedNames(tomlSrc, run, receipt = []) {
  const plan = toCreate(stageASections(tomlSrc, run, PLACEHOLDER_IDS));
  const with_ = (kind, names) => [...new Set([...names, ...receipt.filter((e) => e.kind === kind).map((e) => e.name)])].filter((x) => isRunName(run, kind, x));
  return { worker: [stageANames(run).worker], queue: with_('queue', plan.queues), bucket: with_('bucket', plan.buckets), workflow: with_('workflow', plan.workflows) };
}

/**
 * Pages in the order they were asked for, each an array of names or `null`
 * when it could not be read. Whole only when every page was read, none repeats
 * an earlier one, and the last is empty: a full page with nothing after it may
 * have been cut there.
 */
export function pagedInventory(pages) {
  const items = [...new Set(pages.flatMap((p) => p ?? []))];
  let why = null;
  if (!pages.length || pages.some((p) => !Array.isArray(p))) why = 'a page could not be read';
  else if (pages.flat().length !== items.length) why = 'a page repeated';
  else if (pages.at(-1).length) why = 'the last page read was not empty';
  return { items, complete: !why, how: 'paged to the end', why };
}

/** One by-name answer: `present`, `absent` (the tool's own "does not exist" for that name), or `unread` for anything else. */
export function lookupState(kind, name, r) {
  const out = `${r?.stdout ?? ''}\n${r?.stderr ?? ''}`;
  if (r?.status === 0) {
    if (kind === 'worker') return 'present';
    if (kind === 'queue') return out.split('\n').some((l) => l.trim() === `Queue Name: ${name}`) ? 'present' : 'unread';
    try { return JSON.parse(r.stdout)?.name === name ? 'present' : 'unread'; } catch { return 'unread'; }
  }
  const absent = { worker: '[code: 10007]', bucket: '[code: 10006]', queue: `Queue "${name}" does not exist.` }[kind];
  return absent && Number.isInteger(r?.status) && out.includes(absent) ? 'absent' : 'unread';
}

/** By-name answers plus the names a printed page showed (`null` when that page could not be read). */
export function namedInventory(states, shown = []) {
  const items = [...new Set([...states.filter((s) => s.state === 'present').map((s) => s.name), ...(shown ?? [])])];
  const unknown = states.filter((s) => s.state === 'unread' && !items.includes(s.name)).length;
  const why = shown === null ? 'the listing could not be read' : unknown ? `${unknown} name(s) could not be looked up` : null;
  return { items, complete: !why, how: 'by name', why };
}

/** The most pages of Workflows read before the listing is called unread. */
export const MAX_PAGES = 50;
const PER_PAGE = 100;

/**
 * Every kind's inventory. `call(argv)` runs `wrangler` and answers
 * `{ status, stdout, stderr }`; `expected` is `expectedNames`.
 */
export function readInventory({ expected, call }) {
  const parsed = (argv) => { const r = call(argv); if (r.status !== 0) return null; try { const v = JSON.parse(r.stdout); return Array.isArray(v) ? v : null; } catch { return null; } };
  const whole = (rows, field, item) => {
    const ok = rows !== null && rows.every((x) => typeof x?.[field] === 'string');
    return { items: ok ? rows.map(item) : [], complete: ok, how: 'paged to the end', why: ok ? null : 'the listing could not be read' };
  };
  const printed = (argv) => { const r = call(argv); return r.status === 0 ? [...new Set(String(r.stdout).match(/studioos-[a-z0-9_-]+/g) || [])] : null; };
  const named = (kind, argv, shown) => namedInventory(expected[kind].map((name) => ({ name, state: lookupState(kind, name, call(argv(name))) })), shown);
  const pages = [];
  while (pages.length < MAX_PAGES) {
    const rows = parsed(['workflows', 'list', '--json', '--per-page', String(PER_PAGE), '--page', String(pages.length + 1)]);
    pages.push(rows?.every((x) => typeof x?.name === 'string') ? rows.map((x) => x.name) : null);
    if (!pages.at(-1)?.length || pagedInventory(pages).why === 'a page repeated') break;
  }
  return {
    worker: named('worker', (name) => ['deployments', 'list', '--name', name]),
    d1: whole(parsed(['d1', 'list', '--json']), 'name', (x) => x.name),
    kv: whole(parsed(['kv', 'namespace', 'list']), 'title', (x) => ({ title: x.title, id: x.id })),
    queue: named('queue', (name) => ['queues', 'info', name], printed(['queues', 'list'])),
    bucket: named('bucket', (name) => ['r2', 'bucket', 'info', name, '--json'], printed(['r2', 'bucket', 'list'])),
    workflow: pagedInventory(pages),
  };
}

/** The summary's line per kind: how it was read, or why it was not. */
export const howRead = (listed) => Object.fromEntries(Object.entries(listed).map(([kind, v]) => [kind, v.complete ? v.how : `unread: ${v.why}`]));

/**
 * What to delete, from what the account lists now. `listed` holds one array
 * per kind (`undefined` when that list could not be read), or one of
 * `readInventory`'s `{ items, complete }`, which is unread unless complete and
 * whose items are deleted either way. `worker` and the
 * queue, bucket and workflow kinds are names; `d1` is names; `kv` is
 * `{ title, id }`. Returns the deletions in a safe order (the Worker first,
 * the database last), which kinds could not be read, and what the receipt
 * named that the account no longer lists (already gone).
 */
export function selectForSweep({ run, listed, receipt = [] }) {
  if (!RUN_RE.test(String(run ?? ''))) throw new Error(`a Stage A run id is 6 to 20 of [a-z0-9]; got ${JSON.stringify(run)}`);
  const unread = [];
  const del = [];
  const order = ['worker', 'workflow', 'queue', 'kv', 'bucket', 'd1'];
  for (const kind of order) {
    const read = listed?.[kind];
    const items = Array.isArray(read) ? read : read?.items;
    if (!Array.isArray(items)) { unread.push(kind); continue; }
    if (!Array.isArray(read) && read.complete !== true) unread.push(kind);
    for (const it of items) {
      const name = kind === 'kv' ? it?.title : it;
      if (!isRunName(run, kind, name)) continue;
      del.push(kind === 'kv' ? { kind, name, id: it.id ?? receipt.find((e) => e.kind === 'kv' && e.name === name)?.id ?? null } : { kind, name });
    }
  }
  const seen = new Set(del.map((d) => `${d.kind}:${d.name}`));
  const gone = receipt.filter((e) => !seen.has(`${e.kind}:${e.name}`) && !unread.includes(e.kind)).map((e) => `${e.kind}:${e.name}`);
  return { delete: del, unread, gone };
}

/**
 * The count the workflow fails on: what is still listed after the sweep, plus
 * one for every kind that could not be read (an unread list is never zero).
 */
export function leftCount({ run, listed }) {
  const { delete: still, unread } = selectForSweep({ run, listed });
  return { left: still.length + unread.length, still: still.map((d) => `${d.kind}:${d.name}`), unread };
}
