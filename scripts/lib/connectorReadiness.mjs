/**
 * Which catalogue OAuth connectors have no client, read off `/api/health-detail`'s (D9191; before it, `/api/health`'s)
 * `connectors_oauth` block (D751 T9): a false or null key is one WARN line and
 * a run-summary row, a missing or malformed block fails, and strict mode
 * (`SMOKE_CONNECTORS_STRICT=1`) fails on any WARN. Keys only: a value, or a key
 * that is not a provider key, is never printed. Owned by
 * `../check-spa-live.mjs`; tested in `frontend/test/spa_live_routes.test.mjs`
 * beside the script's wiring.
 *
 * D751 T9 (#1921) — which catalogue OAuth connectors have no client.
 *
 * `GET /api/health` carries `connectors_oauth: { <key>: true | false | null }`
 * (`cloudflare-worker/src/index.ts`): true when Axal holds the connector's
 * client, false when it does not, null when the read failed. The live smoke
 * lists each false or null key in one WARN line and in the run summary. It
 * fails only when the block is missing or malformed, or in strict mode
 * (`SMOKE_CONNECTORS_STRICT=1`) when anything is unset or unreadable.
 *
 * Nothing here prints a value: a malformed entry is named by its key, and a
 * key that is not a plain provider key is not echoed either.
 *
 * Pure: the verdict takes the parsed body, so a test hands it fixtures.
 */

// D9191 (#9191): the flags left the public `/api/health`. The release check reads them from
// `GET /api/health-detail` with `Authorization: Bearer $SMOKE_HEALTH_DETAIL_TOKEN` (the Worker's HEALTH_DETAIL_TOKEN).
export const CONNECTOR_READINESS_PATH = '/api/health-detail';
export const CONNECTOR_TOKEN_ENV = 'SMOKE_HEALTH_DETAIL_TOKEN';

// Only local labels may reach the run summary. The Worker test compares this
// list with both the live registry's offer and the health-detail response.
export const OAUTH_CONNECTOR_KEYS = Object.freeze([
  'calendly', 'carta', 'docusign', 'facebook', 'github', 'google_search_console', 'hubspot', 'quickbooks',
  'slack', 'stripe', 'tiktok', 'typeform', 'vercel', 'x', 'zoom',
]);

/**
 * The verdict for one host's `/api/health` body.
 *   { ok, unset: string[], unreadable: string[], reason }
 * `reason` is set only when `ok` is false.
 */
export function connectorReadinessVerdict(body, { strict = false } = {}) {
  const block = body && typeof body === 'object' ? body.connectors_oauth : undefined;
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    return { ok: false, unset: [], unreadable: [], reason: 'the `connectors_oauth` block is missing from /api/health-detail' };
  }
  const problems = [];
  const unset = [];
  const unreadable = [];
  for (const [name, value] of Object.entries(block)) {
    const key = OAUTH_CONNECTOR_KEYS.find((provider) => provider === name);
    if (!key) { problems.push('a key is not a provider key'); continue; }
    if (value === false) unset.push(key);
    else if (value === null) unreadable.push(key);
    else if (value !== true) problems.push(`\`connectors_oauth.${key}\` is not true, false or null`);
  }
  if (problems.length > 0) {
    return { ok: false, unset, unreadable, reason: [...new Set(problems)].join('; ') };
  }
  if (strict && unset.length + unreadable.length > 0) {
    return { ok: false, unset, unreadable, reason: `strict mode: ${listing({ unset, unreadable })}` };
  }
  return { ok: true, unset, unreadable, reason: null };
}

/**
 * D9191: the verdict when the readiness read cannot be judged from its body.
 *   - no token in the run: not checked. A WARN, and a failure only in strict mode, so a deploy stays green until the
 *     owner sets the Actions secret;
 *   - 401 or 403: the token was refused, so the Worker's HEALTH_DETAIL_TOKEN is unset or different. A failure.
 * Null when the body should be judged by `connectorReadinessVerdict`.
 */
export function connectorReadinessGate({ token, status, strict = false }) {
  if (!token) {
    const reason = `not checked: ${CONNECTOR_TOKEN_ENV} is not set`;
    return strict ? { ok: false, unset: [], unreadable: [], reason: `strict mode: ${reason}` } : { ok: true, skipped: true, unset: [], unreadable: [], reason };
  }
  if (status === 401 || status === 403) {
    const refusal = status === 401 ? 'HTTP 401' : 'HTTP 403';
    return { ok: false, unset: [], unreadable: [], reason: `the release token was refused (${refusal}): the Worker's HEALTH_DETAIL_TOKEN is unset or differs from ${CONNECTOR_TOKEN_ENV}` };
  }
  return null;
}

/** "no client: github, slack; unreadable: zoom", or '' when every client is set. */
export function listing({ unset, unreadable }) {
  const parts = [];
  if (unset.length > 0) parts.push(`no client: ${unset.join(', ')}`);
  if (unreadable.length > 0) parts.push(`unreadable: ${unreadable.join(', ')}`);
  return parts.join('; ');
}

/** The one WARN line for a host, or null when nothing is unset or unreadable. */
export function warnLine(url, verdict) {
  if (verdict.skipped) return `[spa-live] WARN  ${url} — OAuth connectors ${verdict.reason}`;
  const what = listing(verdict);
  return what ? `[spa-live] WARN  ${url} — OAuth connectors ${what}` : null;
}

/** The `$GITHUB_STEP_SUMMARY` lines for a host: the same list, as Markdown. */
export function summaryMarkdown(url, verdict) {
  if (verdict.skipped) return `### OAuth connectors — ${url}\n\nNot checked: \`${CONNECTOR_TOKEN_ENV}\` is not set in this run.\n`;
  if (!verdict.ok && verdict.unset.length + verdict.unreadable.length === 0) {
    return `### OAuth connectors — ${url}\n\nFAIL: ${verdict.reason}\n`;
  }
  const what = listing(verdict);
  if (!what) return `### OAuth connectors — ${url}\n\nEvery catalogue OAuth connector has a client.\n`;
  const rows = [
    ...verdict.unset.map((k) => `- \`${k}\`: no client. The fix is the owner's keys.`),
    ...verdict.unreadable.map((k) => `- \`${k}\`: the readiness read failed.`),
  ];
  return `### OAuth connectors — ${url}\n\n${rows.join('\n')}\n`;
}
