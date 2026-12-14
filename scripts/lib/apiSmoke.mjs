/**
 * The live smoke's two API verdicts (D10274, #10274): whether `/api/health` says the Worker is up, apart from
 * whether the request reached it at all, and whether `/api/auth/google/config` is the object /login reads. Pure
 * functions of a status, a content type and a body, so `apiSmoke.test.mjs` tests them without a network. Owned by
 * `../check-spa-live.mjs`. Neither ever echoes a body: a reason names only the status or the field that is wrong.
 */

/** A JSON object that is not null and not an array. */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * `GET /api/health` answers 200 `{ status: 'ok', ... }` (cloudflare-worker/src/index.ts). Routing is a separate
 * question: any JSON answer proves the request reached the Worker, so a JSON 503 passes routing and fails here.
 * Returns null when healthy, else the reason.
 */
export function healthProblem(status, body) {
  if (status !== 200) return `Worker reached, health not ok: HTTP ${status}`;
  let parsed;
  try { parsed = JSON.parse(String(body)); } catch { return 'Worker reached, health not ok: body is not JSON'; }
  if (!isPlainObject(parsed)) return 'Worker reached, health not ok: body is not a JSON object';
  if (parsed.status !== 'ok') return 'Worker reached, health not ok: `status` is not "ok"';
  return null;
}

/** A Google OAuth web client ID's shape. Only the shape is checked; the value is never printed. */
export const GOOGLE_CLIENT_ID_RE = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

/**
 * D722: what /login reads before it opens Google's window. A 200 JSON object with boolean `configured` and
 * `popup`, and a `client_id` shaped like a Google web client ID when `popup` is on, null when it is off. A 200 body
 * that is valid JSON but not an object (`false`, `0`, `"x"`, `null`, an array) is refused before the fields are
 * read (#10274). Fields are read only off a 200: a JSON 404 means the route is not deployed, and listing its missing
 * fields would bury that. Returns `{ ok, popup, configured, problems }`.
 */
export function googleConfigVerdict(status, ctype, body) {
  const problems = [];
  if (status !== 200) problems.push(`HTTP ${status} (expected 200)`);
  if (!/application\/json/i.test(ctype || '')) problems.push(`Content-Type "${ctype || '(none)'}" is not JSON`);
  let cfg;
  let parsed = false;
  try { cfg = JSON.parse(String(body)); parsed = true; } catch { problems.push('body is not JSON'); }
  if (status === 200 && parsed) {
    if (!isPlainObject(cfg)) {
      problems.push('body is not a JSON object');
    } else {
      if (typeof cfg.configured !== 'boolean') problems.push('`configured` is not a boolean');
      if (typeof cfg.popup !== 'boolean') problems.push('`popup` is not a boolean');
      if (cfg.popup === true && cfg.configured !== true) problems.push('`popup` is on while `configured` is not');
      if (cfg.popup === true) {
        if (typeof cfg.client_id !== 'string' || !GOOGLE_CLIENT_ID_RE.test(cfg.client_id)) {
          problems.push('`client_id` is not shaped like a Google web client ID while `popup` is on');
        }
      } else if (cfg.client_id !== null) {
        problems.push('`client_id` is handed out while `popup` is off');
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, popup: cfg.popup, configured: cfg.configured, problems };
}
