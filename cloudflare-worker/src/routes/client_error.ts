/** Accept anonymous browser error beacons and record bounded section diagnostics. */
import { Hono } from 'hono';
import type { Env } from '../types';
import { clientSectionHint } from '../util/clientSection';
import type { RouteMount } from '../util/routeRegistry';
import track from './track';

const clientError = new Hono<{ Bindings: Env }>();

/**
 * D8793 (#8793, SXP-13): the structured fields of a session that ended or came back. Every field is checked against
 * its shape — a fixed outcome, a release tag, a route pattern (`/word/word/:id`, never a raw path), whole numbers —
 * and a field that fails is dropped, so nothing free-form or private reaches the log through this object.
 */
export const SESSION_END_OUTCOMES = ['ended', 'idle', 'signed_out', 'returned', 'not_available', 'unreadable', 'unknown'] as const;
const SESSION_ROUTE = /^\/(?:(?:[a-z]+(?:-[a-z]+)*|:id)(?:\/(?:[a-z]+(?:-[a-z]+)*|:id)){0,5}(?:\/…)?)?$/;
const SESSION_BUILD = /^(?:v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)(?:\.\d+)?)?|unreleased)$/;
const wholeNumber = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : undefined);

export function sessionEndOf(v: unknown): Record<string, unknown> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const s = v as Record<string, unknown>;
  const outcome = SESSION_END_OUTCOMES.includes(s.outcome as never) ? (s.outcome as string) : undefined;
  if (!outcome) return undefined;
  const route = typeof s.route === 'string' && s.route.length <= 200 && SESSION_ROUTE.test(s.route) ? s.route : undefined;
  const build = typeof s.build === 'string' && s.build.length <= 40 && SESSION_BUILD.test(s.build) ? s.build : undefined;
  return {
    outcome,
    build,
    route,
    tabs: wholeNumber(s.tabs, 100),
    open_s: wholeNumber(s.open_s, 60 * 60 * 24 * 365),
    idle_s: wholeNumber(s.idle_s, 60 * 60 * 24 * 365),
  };
}

// Task #10 — Client error sink. Captures sanitized browser-side errors (render
// throws, failed loads, 401-redirects) into the Worker logs so a production-only
// failure like the passkey → /studio blank leaves a trace that's retrievable
// via `wrangler tail` / deployment logs (grep for `[client-error]`). The
// frontend's reportError() beacons here WITHOUT credentials, so the request
// carries no auth cookie (hence no CSRF requirement), no token, and no PII.
// Best-effort: it never blocks, always returns 204, and the body is size-capped
// before parsing. Abuse is bounded by the per-IP rate-limit buckets.
clientError.post('/', async (c) => {
  try {
    const raw = await c.req.text();
    // Hard size cap — drop anything implausibly large before parsing.
    if (raw && raw.length <= 8192) {
      let body: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(raw);
        body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        body = null;
      }
      if (body) {
        const clip = (v: unknown, n: number) => (v == null ? undefined : String(v).slice(0, n));
        const entry = {
          scope: clip(body.scope, 200) || 'unknown',
          level: body.level === 'warn' ? 'warn' : 'error',
          name: clip(body.name, 100),
          message: clip(body.message, 500),
          path: clip(body.path, 200),
          client_section_hint: clientSectionHint(body.path, body.sectionContext, body.scope),
          ts: typeof body.ts === 'number' ? body.ts : Date.now(),
          stack: clip(body.stack, 2000),
          // Deliberately NO IP. The client already redacts secrets/PII from the
          // free-form fields above; we keep only the user-agent as operational
          // telemetry (it's what lets us tell "this blank only happens on Safari
          // 17" from "this is universal"). Cloudflare's edge logs still retain
          // the source IP if it's ever needed for an abuse investigation.
          ua: clip(c.req.header('user-agent'), 200),
          // D8793 (#8793): present only on a `session-end` beacon, and only its checked fields.
          session_end: sessionEndOf(body.session),
        };
        // One structured line so it's greppable in deployment logs.
        console.error('[client-error]', JSON.stringify(entry));
      }
    }
  } catch {
    /* the telemetry sink must never throw */
  }
  return c.body(null, 204);
});

// Preserve the existing order of the anonymous telemetry endpoints.
export const mount: RouteMount = { path: '/api/client-error', router: clientError, before: [track] };
