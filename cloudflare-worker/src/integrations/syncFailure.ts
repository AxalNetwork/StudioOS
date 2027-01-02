/**
 * #11227 (D11227): what a failed sync writes on its connection, for Sync and for the HubSpot, Calendly, Salesforce
 * and Carta crons.
 *
 * `status` is the connection, not the last sync. The crons, the webhook route, autopush and the MCP tools take only
 * an `active` row, so a status of `error` stops all of them until the member acts. A failed sync therefore always
 * records `last_error` and `last_error_at`, and sets `error` only when the provider refused the sign-in: nothing but
 * signing in again can mend that. A rate limit, an outage, a timeout or a choice not made yet leaves `status` alone.
 */
import type { Env } from '../types';
import { ConnectorError } from './contract';
import type { IntegrationRow } from './registry';

/** The codes the adapters throw when there is no usable sign-in, before any call is made. */
const NO_SIGN_IN = /^[a-z]+_(?:credentials_missing|credentials_incomplete|refresh_token_missing|access_token_missing|reconnect_required|sign_in_expired|unauthorized)\b/;
/** The provider refused the renewal: a 400, 401 or 403, or GitHub's own error word. A 429 or a 5xx refused nothing. */
const RENEWAL_REFUSED = /^[a-z]+_refresh_failed: (?:40[013]\b|[a-z])/;
/** A call answered 401. A 403 is not read as a sign-in: GitHub and Salesforce send it for a rate limit. */
const CALL_UNAUTHORIZED = /^[a-z_]+_failed[^:]*: 401\b/;
/** Stripe answers 403 once the account has removed Axal's access. */
const STRIPE_ACCESS_REMOVED = /^stripe_api_failed[^:]*: 403\b/;

/** Whether only a new sign-in mends this failure. */
export function needsNewSignIn(e: unknown): boolean {
  if (e instanceof ConnectorError) return e.category === 'auth';
  const message = e instanceof Error ? e.message : '';
  return [NO_SIGN_IN, RENEWAL_REFUSED, CALL_UNAUTHORIZED, STRIPE_ACCESS_REMOVED].some((re) => re.test(message));
}

/** Record a failed sync. A status an adapter already set (a refused grant) is never put back. */
export async function recordSyncFailure(env: Env, row: Pick<IntegrationRow, 'id'>, e: unknown): Promise<void> {
  const message = ((e as Error)?.message || 'sync failed').slice(0, 500);
  await env.DB.prepare(
    "UPDATE integrations SET last_error = ?, last_error_at = CURRENT_TIMESTAMP, status = CASE WHEN ? = 1 THEN 'error' ELSE status END WHERE id = ?",
  ).bind(message, needsNewSignIn(e) ? 1 : 0, row.id).run();
}
