/**
 * #11226: what connecting again keeps. The providers' own flows (sign in, choose, sign in again) are in
 * `github_connector_flow_d751`, `vercel_connection` and `mcp_client_oauth`; this file holds the rule for each
 * provider, and the connect route for one that takes a key.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/reconnect_config_11226.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { reconnectConfig } from '../src/integrations/reconnectConfig.ts';
import { getProviderImpl } from '../src/integrations/registry.ts';
import '../src/integrations/providers/hubspot.ts';
import '../src/integrations/providers/salesforce.ts';
import '../src/integrations/providers/stripe.ts';
import '../src/integrations/providers/calendly.ts';
import '../src/integrations/providers/carta.ts';

const COMMON = { sync_frequency: 'daily', send_modes: { deals: 'ask' } };
const again = (key: string, stored: unknown, fresh: Record<string, unknown>, before: string | null = 'acct_1', now: string | null = 'acct_1') =>
  reconnectConfig(key, { config_json: typeof stored === 'string' || stored === null ? stored : JSON.stringify(stored), external_account_id: before },
    { credentials: {}, config: fresh, external_account_id: now });

/** One row per provider: what the member chose, what was stored of the old sign-in, and what the new sign-in says. */
const CASES: Record<string, { own: Record<string, unknown>; old: Record<string, unknown>; fresh: Record<string, unknown> }> = {
  hubspot: { own: { pipeline_id: 'p9', pipeline_label: 'Seed', dealstage_map: { applied: '7' } }, old: { auth_mode: 'api_key', hub_domain: 'old.example' }, fresh: { pipeline_id: 'default', auth_mode: 'oauth2', hub_domain: 'new.example' } },
  salesforce: { own: { stage_map: { applied: 'New' }, field_map: null }, old: { is_sandbox: true, instance_url: 'https://old.my.salesforce.com' }, fresh: { is_sandbox: false, instance_url: 'https://new.my.salesforce.com', stage_map: { applied: 'Prospecting' }, field_map: { account: {} } } },
  stripe: { own: { project_id: 100 }, old: { livemode: false, latest_metrics: { mrr: 1 } }, fresh: { livemode: true } },
  calendly: { own: { booking_url: 'https://calendly.com/fay/intro', default_event_type_uri: 'https://api.calendly.com/event_types/E1', default_event_type_name: 'Intro' }, old: { scheduling_url: 'https://calendly.com/fay', auth_method: 'pat' }, fresh: { scheduling_url: 'https://calendly.com/fay-new', booking_url: 'https://calendly.com/fay-new', auth_method: 'oauth' } },
  carta: { own: { issuer_id: 'iss_2', issuer_name: 'Second Co', project_id: 100 }, old: { audience: 'issuer', is_demo: true }, fresh: { audience: 'issuer', is_demo: false, issuer_id: 'iss_1', issuer_name: 'First Co' } },
  facebook: { own: { pages_by_company: { 10: ['111'] } }, old: {}, fresh: { pages_by_company: {} } },
};

test('#11226 each provider: the member\'s settings stay, and every fact is the new sign-in\'s', async () => {
  for (const [key, c] of Object.entries(CASES)) {
    const r = await again(key, { ...c.old, ...c.own, ...COMMON }, c.fresh);
    assert.deepEqual(r, { config: { ...c.fresh, ...c.own, ...COMMON }, note: null }, key);
  }
});

test('#11226 another account: only the two common settings stay, and the log is told', async () => {
  for (const [key, c] of Object.entries(CASES)) {
    const r = await again(key, { ...c.old, ...c.own, ...COMMON }, c.fresh, 'acct_1', 'acct_2');
    assert.deepEqual(r.config, { ...c.fresh, ...COMMON }, key);
    assert.match(r.note!, /different account/, key);
  }
  assert.equal((await again('slack', COMMON, { channel: '#new' }, 'T1', 'T2')).note, null, 'nothing of its own was lost');
  // An account the provider did not name on one of the two sign-ins is not proof of a change.
  for (const [before, now] of [[null, 'acct_2'], ['acct_1', null]] as const) {
    assert.equal((await again('hubspot', CASES.hubspot.own, CASES.hubspot.fresh, before, now)).config.pipeline_id, 'p9');
  }
  // Carta as an investor is another connection, whatever id it carries.
  const investor = await again('carta', { audience: 'issuer', ...CASES.carta.own }, { audience: 'investor', is_demo: false }, 'iss_1', null);
  assert.deepEqual(investor.config, { audience: 'investor', is_demo: false });
});

test('#11226 Calendly: a booking link nobody changed follows the account\'s new address', async () => {
  const r = await again('calendly', { scheduling_url: 'https://calendly.com/fay', booking_url: 'https://calendly.com/fay' }, CASES.calendly.fresh);
  assert.equal(r.config.booking_url, 'https://calendly.com/fay-new');
});

test('#11226 a stored config that does not parse, or is empty, gives the new one', async () => {
  for (const raw of [null, '', '{', '[1]', 'null', '"x"']) assert.deepEqual(await again('hubspot', raw, { pipeline_id: 'default' }), { config: { pipeline_id: 'default' }, note: null }, String(raw));
});

test('#11226 every key a provider lets the member set is one a reconnect keeps', () => {
  const sample: Record<string, unknown> = {
    pipeline_id: 'p', pipeline_label: 'L', dealstage_map: {}, stage_map: {}, field_map: {}, project_id: 100, booking_url: 'https://a.example',
    default_event_type_uri: 'https://a.example', default_event_type_name: 'N', issuer_id: 'i', issuer_name: 'I', is_sandbox: true, instance_url: 'https://a.my.salesforce.com',
  };
  // Salesforce's host and sandbox flag are facts of the sign-in: a new one brings its own.
  const facts = new Set(['salesforce.is_sandbox', 'salesforce.instance_url']);
  for (const key of ['hubspot', 'salesforce', 'stripe', 'calendly', 'carta']) {
    const settable = Object.keys(sample).filter((k) => getProviderImpl(key)!.validateConfig!({ [k]: sample[k] }, {}).ok && !facts.has(`${key}.${k}`));
    assert.ok(settable.length, key);
    for (const k of settable) assert.ok(Object.hasOwn(CASES[key].own, k), `${key}.${k} has no case above`);
  }
});
