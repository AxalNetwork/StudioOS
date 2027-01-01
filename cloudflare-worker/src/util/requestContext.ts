/**
 * D8522 part 2 (#8522) — the id of the request the current code is serving, without passing it through every call.
 *
 * `middleware/observability.ts` opens the context once for each /api/* request; `recordUsage` reads it, so every
 * route's AI usage row names its request with no change to the route. Work a request leaves in `waitUntil` keeps the
 * context. A stream's reader and a socket's listener run outside it, so `run()` and `relayLive` read the id when
 * they start. A cron tick, a queue message and a Durable Object's own work have none, and their rows say so.
 *
 * THE ID IS CLOUDFLARE'S `cf-ray`, the one its own logs carry. The edge sets it, and a value that is not shaped like
 * one is dropped, so a header sent some other way cannot write free text into the ledger.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<string | null>();
const RAY = /^[0-9a-f]{16}(-[A-Z]{3})?$/;

export const requestIdOf = (header: string | null | undefined): string | null => (header && RAY.test(header) ? header : null);

/** Runs `work` as part of the request `id` names; null opens a context with no id, never the outer one's. */
export const withRequestId = <T>(id: string | null, work: () => T): T => store.run(id, work);

/** The current request's id, or null outside one. */
export const currentRequestId = (): string | null => store.getStore() ?? null;
