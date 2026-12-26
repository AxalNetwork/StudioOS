/**
 * #11103: the acceptance contract of `D11103.md`, ready to run against a route or a provider import.
 *
 * It does not know what carries the pilot mark. The caller builds a world for a mark and a qualification, so the same
 * cases hold whether the venture (A) or the person (B) carries it. Nothing in `src/` is refused by this file.
 *
 * Both functions return what is wrong, in words, and an empty list when the contract holds. A list rather than an
 * assertion, so the contract's own test can check that each way of getting it wrong is seen.
 */

export type Mark = 'not_set' | 'set' | 'unreadable';
/** `expires_now` ends at this instant, which counts as expired (D124). */
export type Qualification = 'valid' | 'missing' | 'expired' | 'expires_now' | 'malformed' | 'read_failed';

export const QUALIFICATIONS: readonly Qualification[] = ['valid', 'missing', 'expired', 'expires_now', 'malformed', 'read_failed'];
/** Every pair, with the answer `D11103.md` gives it. */
export const CASES: ReadonlyArray<{ mark: Mark; qualification: Qualification; refused: boolean }> =
  (['not_set', 'set', 'unreadable'] as const).flatMap((mark) => QUALIFICATIONS.map((qualification) => ({
    mark, qualification, refused: mark === 'unreadable' || (mark === 'set' && qualification !== 'valid'),
  })));

type Db = { prepare(sql: string): { all(...a: unknown[]): unknown[] } };
type Answer = { status: number; body: string };
/** Any part of the storage, queue, AI or workflow surface that changes something outside D1. */
const EFFECTS = new Set(['put', 'delete', 'createMultipartUpload', 'uploadPart', 'complete', 'send', 'sendBatch', 'run', 'create', 'fetch']);

/** The same environment, with each call that changes something outside D1 written to `log`. */
export function watched<E extends Record<string, any>>(env: E, log: string[]): E {
  const out: Record<string, any> = { ...env };
  for (const [name, binding] of Object.entries(env)) {
    if (name === 'DB' || binding === null || typeof binding !== 'object') continue;
    out[name] = new Proxy(binding, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (EFFECTS.has(String(key))) log.push(`${name}.${String(key)}`);
          return value.apply(target, args);
        };
      },
    });
  }
  return out as E;
}

/** Each table's rows as text, so an insert, an edit and a removal all show. */
function rows(db: Db): Map<string, string> {
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as Array<{ name: string }>;
  return new Map(tables.map(({ name }) => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())]));
}
const changedTables = (before: Map<string, string>, after: Map<string, string>, ignore: readonly string[]) =>
  [...after].filter(([name, text]) => before.get(name) !== text && !ignore.includes(name)).map(([name]) => name).sort();

/** A body that notes when anything asks for its bytes, then fails. */
export function untouchableBody(): { stream: ReadableStream<Uint8Array>; read: () => boolean } {
  let pulled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { pulled = true; controller.error(new Error('the body was read')); },
  }, { highWaterMark: 0 });
  return { stream, read: () => pulled };
}

export type RouteWorld = {
  env: Record<string, any>;
  db: Db;
  /** Sends the upload as someone who may make it. No `body` means a real, valid file. `env` is the watched one. */
  send(env: Record<string, any>, body?: ReadableStream<Uint8Array>): Promise<Response>;
  /** The same upload from someone who may not make it. Leave out only where the route is open to everyone. */
  outsider?(env: Record<string, any>, body: ReadableStream<Uint8Array>): Promise<Response>;
  /** Sets the mark in this world, for an upload sent in parts. `send` then sends the next part. */
  setMark?(): void;
  /** Tables a refusal may write, such as the audit. */
  mayWrite?: readonly string[];
};
export type RouteEntry = {
  /** The one code every refused upload answers with. */
  code: string;
  open(mark: Mark, qualification: Qualification): Promise<RouteWorld> | RouteWorld;
};

const answer = async (r: Response): Promise<Answer> => ({ status: r.status, body: await r.text() });
const codeOf = (a: Answer): unknown => { try { return JSON.parse(a.body).code; } catch { return undefined; } };
const failed = (e: unknown): Answer => ({ status: 0, body: `threw: ${(e as Error)?.message}` });

async function refusedRoute(w: RouteWorld, at: string, code: string, faults: string[]): Promise<Answer> {
  const log: string[] = [], body = untouchableBody(), before = rows(w.db);
  const got = await w.send(watched(w.env, log), body.stream).then(answer).catch(failed);
  if (body.read()) faults.push(`${at}: the body was read`);
  if (got.status < 400 || got.status > 499) faults.push(`${at}: answered ${got.status}, not a refusal`);
  if (codeOf(got) !== code) faults.push(`${at}: the code is ${String(codeOf(got))}, not ${code}`);
  if (log.length) faults.push(`${at}: called ${[...new Set(log)].join(', ')}`);
  const tables = changedTables(before, rows(w.db), w.mayWrite ?? []);
  if (tables.length) faults.push(`${at}: wrote ${tables.join(', ')}`);
  return got;
}

/** What is wrong with one route that takes a file. Empty when it keeps the contract. */
export async function routeFaults(entry: RouteEntry): Promise<string[]> {
  const faults: string[] = [], refusals = new Set<string>(), accepted = new Set<string>(), outside = new Set<string>();
  for (const c of CASES) {
    const at = `mark ${c.mark}, qualification ${c.qualification}`;
    const w = await entry.open(c.mark, c.qualification);
    if (c.refused) {
      const got = await refusedRoute(w, at, entry.code, faults);
      refusals.add(`${got.status} ${got.body}`);
    } else {
      const log: string[] = [], before = rows(w.db);
      const got = await w.send(watched(w.env, log)).then(answer).catch(failed);
      if (got.status < 200 || got.status > 299) faults.push(`${at}: a valid file answered ${got.status}`);
      accepted.add(JSON.stringify([got.status, [...log].sort(), changedTables(before, rows(w.db), [])]));
    }
    if (w.outsider) {
      const body = untouchableBody(), other = await entry.open(c.mark, c.qualification);
      const got = await other.outsider!(watched(other.env, []), body.stream).then(answer).catch(failed);
      if (codeOf(got) === entry.code) faults.push(`${at}: an outsider is told about the pilot`);
      outside.add(`${got.status} ${got.body}`);
    }
  }
  if (refusals.size > 1) faults.push('the refusals differ from one case to another');
  if (accepted.size > 1) faults.push('an accepted upload differs from one case to another');
  if (outside.size > 1) faults.push('an outsider is answered differently when the mark changes');

  const parts = await entry.open('not_set', 'missing');
  if (parts.setMark) {
    const first = await parts.send(parts.env).then(answer).catch(failed);
    if (first.status < 200 || first.status > 299) faults.push(`first part: answered ${first.status}`);
    parts.setMark();
    await refusedRoute(parts, 'mark set between two parts', entry.code, faults);
  }
  return faults;
}

export type ImportWorld = {
  env: Record<string, any>;
  db: Db;
  /** Runs the import once with the given fetch. For a webhook, answer its status. */
  run(env: Record<string, any>, fetcher: typeof fetch): Promise<{ status?: number; retried?: boolean }>;
  /** The refused files on record, as the page that shows this import's failures reads them. */
  refused(): Promise<Array<{ name: string; at: string }>> | Array<{ name: string; at: string }>;
  /** The provider's answer for the file. */
  file(): Response;
  /** Tables the record of a refusal is kept in. */
  mayWrite: readonly string[];
};
export type ImportEntry = { name: string; open(mark: Mark, qualification: Qualification): Promise<ImportWorld> | ImportWorld };

/** What is wrong with one import that fetches a file from a provider. Empty when it keeps the contract. */
export async function importFaults(entry: ImportEntry): Promise<string[]> {
  const faults: string[] = [];
  for (const c of CASES) {
    const at = `mark ${c.mark}, qualification ${c.qualification}`;
    const w = await entry.open(c.mark, c.qualification);
    const log: string[] = [], before = rows(w.db);
    let calls = 0;
    const fetcher = (async () => { calls++; return w.file(); }) as unknown as typeof fetch;
    let ran: { status?: number; retried?: boolean } | null = null;
    try { ran = await w.run(watched(w.env, log), fetcher); } catch (e) { faults.push(`${at}: threw ${(e as Error).message}`); }
    const refused = await w.refused();
    if (!c.refused) {
      if (!calls) faults.push(`${at}: the file was not fetched`);
      if (refused.length) faults.push(`${at}: a fetched file is on record as refused`);
      continue;
    }
    if (calls) faults.push(`${at}: the file was fetched`);
    if (log.length) faults.push(`${at}: called ${[...new Set(log)].join(', ')}`);
    if (ran?.retried) faults.push(`${at}: the refusal is retried as a fault`);
    if (ran?.status !== undefined && ran.status !== 200) faults.push(`${at}: the webhook answered ${ran.status}`);
    if (refused.length !== 1 || refused[0].name !== entry.name || Number.isNaN(Date.parse(refused[0].at))) {
      faults.push(`${at}: the refusal is not on record with the file's name and time`);
    }
    const tables = changedTables(before, rows(w.db), w.mayWrite);
    if (tables.length) faults.push(`${at}: wrote ${tables.join(', ')}`);
  }
  return faults;
}

type Ledger = Record<'routes' | 'provider_files', Array<{ at: string; handler?: string; function?: string; reads?: string; class: string }>>;
/** The name a case is given, from its entry in `scripts/baselines/upload-intake.json`. */
export const entryName = (e: Ledger['routes'][number]) => [e.at, e.handler ?? e.function, e.reads].filter(Boolean).join(' | ');
/** The covered entries no case names, and the cases that name no covered entry. */
export function uncased(ledger: Ledger, named: readonly string[]): { missing: string[]; unknown: string[] } {
  const covered = [...ledger.routes, ...ledger.provider_files].filter((e) => e.class === 'covered').map(entryName);
  return { missing: covered.filter((n) => !named.includes(n)), unknown: named.filter((n) => !covered.includes(n)) };
}
