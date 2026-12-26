/**
 * D11056 (#11056), from D11055 — several of a page's reads answered in one request, each as it settles.
 *
 * `sourceReader` asks a route that already exists, on an inner app, with the caller's own headers, so that route's
 * access checks and refusals are the ones that apply. `streamSources` writes one JSON line per source,
 * `{ source, status, body }`, when that source settles: a slow one holds nobody, and a failed one is its own line.
 */
import type { Context, Hono } from 'hono';
import type { Env } from '../types';
import { withThrownResponses } from './thrownResponse';

type App = { Bindings: Env };
export type SourceAnswer = { status: number; body: unknown };
export type ReadPath = (path: string) => Promise<SourceAnswer>;

export function sourceReader(c: Context<App>, inner: Hono<App>): ReadPath {
  let ctx: ExecutionContext | undefined;
  try { ctx = c.executionCtx as ExecutionContext; } catch { ctx = undefined; }
  return async (path) => {
    const request = new Request(new URL(path, c.req.url), { headers: c.req.raw.headers });
    const res = await withThrownResponses(() => inner.fetch(request, c.env, ctx));
    return { status: res.status, body: await res.json() };
  };
}

/** `label` names the page in the log; a caller is told only that the source is unavailable. */
export function streamSources(label: string, sources: readonly string[], read: (source: string) => Promise<SourceAnswer>): Response {
  const text = new TextEncoder();
  let gone = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      await Promise.all(sources.map(async (source) => {
        let answer: SourceAnswer;
        try { answer = await read(source); } catch (e) {
          console.error(`[${label}] source failed`, source, e);
          answer = { status: 500, body: { error: 'source_unavailable', message: 'Source unavailable' } };
        }
        if (!gone) controller.enqueue(text.encode(`${JSON.stringify({ source, ...answer })}\n`));
      }));
      if (!gone) controller.close();
    },
    cancel() { gone = true; },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'private, no-store' } });
}
