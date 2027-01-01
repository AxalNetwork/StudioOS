/**
 * D4486 (#4486) — venture channel readings and read-only connection cards; no provider calls or credentials.
 * D10818 (#10818) — a card for a connector on main reads the caller's own connection, and results count this UTC month.
 */
import type { Env, User } from '../types';
import { utmSource } from './growCycle';
import { PUBLISH_TARGETS } from '../integrations/publishTargets';
import { audienceFor, getDescriptor, readinessOf } from '../integrations/registry';
import { userMeetsTier } from '../middleware/requireTier';
import { canHoldValidateSource } from '../routes/_founder_validate_helpers';
import { branchOf } from '../util/branch';

type Row = Record<string, any>;
const rows = async (env: Env, sql: string, ...args: any[]): Promise<Row[]> =>
  (await env.DB.prepare(sql).bind(...args).all<Row>()).results || [];
const nameOf = (v: unknown) => typeof v === 'string' && v.trim() && !v.includes('@') ? v.trim() : null;
const person = (r: Row) => ({ user_id: r.id, name: nameOf(r.name), avatar: r.has_photo ? `/api/settings/headshot/${encodeURIComponent(r.uid)}` : null });

export async function channelMembers(env: Env, pid: number) {
  return (await rows(env, `SELECT u.id, u.uid, u.name, (u.headshot_r2_key IS NOT NULL AND u.headshot_r2_key <> '') AS has_photo FROM users u
    WHERE u.is_active = 1 AND (u.founder_id = (SELECT founder_id FROM projects WHERE id = ?)
      OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = ? AND m.user_id = u.id AND m.status = 'accepted'))
    ORDER BY u.name, u.id`, pid, pid)).map(person);
}

/** Attribution is scanned once per venture, never once per channel. Counts without an observed tag stay null. */
export async function channelReadings(env: Env, pid: number, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const channels = await rows(env, `SELECT uid, id, name, state, kind, purpose, owner_user_id, utm_source
    FROM growth_channels WHERE project_id = ? ORDER BY name, id`, pid);
  const members = await channelMembers(env, pid);
  const [contactRead, activityRead, campaignRead] = await Promise.allSettled([
    rows(env, "SELECT utm_json, created_at, strftime('%Y-%m', created_at) AS month FROM contacts WHERE project_id = ? AND audience = 'customer' AND utm_json IS NOT NULL", pid),
    rows(env, `SELECT channel_id, strftime('%Y-%m-%dT%H:%M:%fZ', MAX(julianday(at))) AS at FROM (
      SELECT channel_id, updated_at AS at FROM content_calendar_items WHERE project_id = ?
      UNION ALL SELECT s.channel_id, s.created_at AS at FROM channel_spend s
        JOIN growth_channels g ON g.id = s.channel_id WHERE g.project_id = ?
      UNION ALL SELECT g.id AS channel_id, f.updated_at AS at FROM mercury_grow_facts f
        JOIN growth_channels g ON g.uid = f.subject AND g.project_id = f.project_id
        WHERE f.project_id = ? AND f.module = 'distribution' AND f.kind IN ('marketing_spend', 'channel_spend')
    ) GROUP BY channel_id`, pid, pid, pid),
    rows(env, `SELECT cc.channel_id, c.uid, c.name FROM grow_campaign_channels cc
      JOIN grow_campaigns c ON c.id = cc.campaign_id
      JOIN growth_channels g ON g.id = cc.channel_id AND g.project_id = c.project_id
      WHERE c.project_id = ? AND c.archived_at IS NULL ORDER BY c.name, c.uid`, pid),
  ]);
  const hits = new Map<string, { count: number; at: string | null }>();
  const latest = (a: string | null, b: string | null) => !a ? b : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b;
  if (contactRead.status === 'fulfilled') for (const r of contactRead.value) {
    const source = utmSource(r.utm_json);
    if (!source) continue;
    const was = hits.get(source);
    hits.set(source, { count: (was?.count || 0) + (r.month === month ? 1 : 0), at: latest(was?.at || null, r.created_at) });
  }
  const memberById = new Map(members.map((m) => [m.user_id, m]));
  const activityByChannel = new Map((activityRead.status === 'fulfilled' ? activityRead.value : []).map((a) => [a.channel_id, a.at]));
  const campaignsByChannel = new Map<number, { uid: string; name: string }[]>();
  if (campaignRead.status === 'fulfilled') for (const c of campaignRead.value) {
    const group = campaignsByChannel.get(c.channel_id) || [];
    group.push({ uid: c.uid, name: c.name }); campaignsByChannel.set(c.channel_id, group);
  }
  return { members, channels: channels.map((r) => {
    const hit = hits.get(r.utm_source);
    const at = activityRead.status === 'fulfilled' && contactRead.status === 'fulfilled'
      ? latest(activityByChannel.get(r.id) || null, hit?.at || null) : null;
    return {
      uid: r.uid, name: r.name, status: r.state, kind: r.kind, purpose: r.purpose, utm_source: r.utm_source,
      owner: memberById.get(r.owner_user_id) || null,
      last_activity: at, last_activity_reason: at ? null : activityRead.status === 'rejected' || contactRead.status === 'rejected'
        ? 'Unreadable: channel activity could not be read.' : 'Not recorded: no content, attributed contact or spend activity.',
      results: hit?.count ?? null, results_reason: hit ? null : contactRead.status === 'rejected'
        ? 'Unreadable: attributed contacts could not be read.' : 'Not recorded: no UTM tag',
      campaigns: campaignRead.status === 'fulfilled' ? campaignsByChannel.get(r.id) || [] : null,
      campaigns_reason: campaignRead.status === 'rejected' ? 'Unreadable: campaign links could not be read.' : null,
    };
  }) };
}

type Card = { key: string; name: string; status: string; reason: string | null; permission: string | null; identity: string | null; href: string | null };
const NO_CONNECTION = 'No connection exists yet. Spend is typed by hand or read from Mercury.';
/** The two accounts Axal VC has no connector for. */
const WITHOUT_CONNECTOR: Card[] = [
  { key: 'linkedin', name: 'LinkedIn', status: 'needs_approval', reason: 'Needs LinkedIn’s approval before Axal VC can post or message.', permission: null, identity: null, href: null },
  { key: 'google_ads_youtube', name: 'Google Ads · YouTube', status: 'not_offered', reason: NO_CONNECTION, permission: null, identity: null, href: null },
];
/** One card per connector: its `integrations` keys (WhatsApp has two ways to connect), and what it may do. */
const CONNECTOR_CARDS: { key: string; name: string; providers: string[]; permission: string }[] = [
  { key: 'whatsapp', name: 'WhatsApp', providers: ['whatsapp', 'whatsapp_link'], permission: 'Interview capture only today' },
  { key: 'telegram', name: 'Telegram', providers: ['telegram'], permission: 'Interview capture only today' },
  { key: 'mercury', name: 'Mercury', providers: ['mercury'], permission: 'Read spend and results' },
  { key: 'meta', name: 'Meta', providers: ['facebook'], permission: 'Read figures for the Facebook Page you choose' },
  { key: 'x', name: 'X', providers: ['x'], permission: 'Read your follower count and your own posts’ figures' },
  { key: 'tiktok', name: 'TikTok', providers: ['tiktok'], permission: 'Read your profile and public video figures' },
];
const PUBLISH_PERMISSION = 'A draft in your own Beehiiv publication, or a post on your own X account. You press every post.';
const ATTENTION = 'The connection needs attention in Connectors.';
const UNREADABLE = 'Unreadable: this card could not be read. That is not a sign it is disconnected.';

async function connectorCard(env: Env, user: User, card: (typeof CONNECTOR_CARDS)[number], own: Row[]): Promise<Card> {
  const base = { key: card.key, name: card.name, permission: card.permission, identity: null, href: `/account/connectors/${card.providers[0]}` };
  // The WhatsApp link stays active while its last check failed, so its failure counts as one.
  const held = own.filter((i) => card.providers.includes(i.provider_key)).map((i) => (i.status === 'active' && i.failed && i.provider_key === 'whatsapp_link' ? 'error' : i.status));
  if (held.includes('active')) return { ...base, status: 'connected', reason: null };
  if (held.includes('error')) return { ...base, status: 'error', reason: ATTENTION };
  if (held.includes('paused')) return { ...base, status: 'paused', reason: 'Paused in Connectors.' };
  // WhatsApp and Telegram are not registry rows: every signed-in member may connect them.
  const desc = getDescriptor(card.providers[0]);
  if (!desc) return { ...base, status: 'not_connected', reason: null };
  const closed = (reason: string) => ({ ...base, status: 'not_offered', permission: null, href: null, reason });
  const viewer = { role: String(user.role || ''), hq: branchOf(env) === null, venture: canHoldValidateSource(user) };
  if (audienceFor(desc, viewer) === 'none') return closed('Your profile does not hold this connection.');
  const ready = desc.status === 'coming_soon' ? false : await readinessOf(env, desc);
  if (ready === null) return { ...base, status: 'unreadable', reason: UNREADABLE };
  if (ready === false) return closed('Axal VC has not turned this connection on yet.');
  return { ...base, status: 'not_connected', reason: userMeetsTier(user, desc.tier) ? null : 'Your plan does not include this connection.' };
}

/** Only the caller's mailbox/integrations. No private grant is inherited from the venture owner. */
export async function channelConnections(env: Env, user: User, pid: number, support: boolean): Promise<Row[]> {
  if (support) return [['email', 'Email'], ...CONNECTOR_CARDS.map(({ key, name }) => [key, name]), ['lovable', 'Lovable sign-ups'], ['publish', 'Publish']]
    .map(([key, name]): Card => ({ key, name, status: 'unavailable', reason: 'Private connections are unavailable in a support session.', permission: null, identity: null, href: null }))
    .concat(WITHOUT_CONNECTOR);
  const safe = async (key: string, name: string, href: string, permission: string, read: () => Promise<Row[]>) => {
    try { return await read(); } catch { return [{ key, name, status: 'unreadable', reason: UNREADABLE, permission, identity: null, href }]; }
  };
  const [mail, integrations, lovable, publish] = await Promise.all([
    safe('email', 'Email', '/email', 'Send mail you approve from your own mailbox', async () => {
      const accounts = await rows(env, "SELECT uid, address, status, last_error IS NOT NULL AS failed FROM mail_accounts WHERE user_id = ? AND status <> 'revoked' ORDER BY id", user.id);
      return accounts.length ? accounts.map((a) => ({ key: `email:${a.uid}`, name: 'Email', status: a.status === 'expired' ? 'expired' : a.failed ? 'error' : 'connected',
        reason: a.status === 'expired' ? 'Reconnect this mailbox in Email settings.' : a.failed ? 'The last mailbox check failed. Open Email settings.' : null,
        permission: 'Send mail you approve from your own mailbox', identity: a.address, href: '/email' }))
        : [{ key: 'email', name: 'Email', status: 'not_connected', reason: 'No mailbox connected.', permission: 'Send mail you approve from your own mailbox', identity: null, href: '/email' }];
    }),
    (async (): Promise<Card[]> => {
      let own: Row[];
      try { own = await rows(env, "SELECT provider_key, status, last_error IS NOT NULL AS failed FROM integrations WHERE user_id = ? AND provider_key IN ('whatsapp', 'whatsapp_link', 'telegram', 'mercury', 'facebook', 'x', 'tiktok')", user.id); }
      catch { return CONNECTOR_CARDS.map((card) => ({ key: card.key, name: card.name, status: 'unreadable', reason: UNREADABLE, permission: card.permission, identity: null, href: `/account/connectors/${card.providers[0]}` })); }
      return Promise.all(CONNECTOR_CARDS.map((card) => connectorCard(env, user, card, own)));
    })(),
    safe('lovable', 'Lovable sign-ups', '/build/prototype-mvp', 'Read the linked prototype', async () => {
      const links = await rows(env, 'SELECT uid, last_status FROM lovable_app_links WHERE project_id = ? ORDER BY id', pid);
      return [{ key: 'lovable', name: 'Lovable sign-ups', status: links.some((l) => l.last_status === 'live') ? 'connected' : links.some((l) => l.last_status === 'not_reachable') ? 'error' : 'not_connected',
        reason: links.length ? 'A prototype link does not grant publishing or messaging access.' : 'No prototype link recorded.', permission: 'Read the linked prototype', identity: null, href: '/build/prototype-mvp' }];
    }),
    safe('publish', 'Publish', '/account/connectors', PUBLISH_PERMISSION, async () => {
      const destinations = (await rows(env, `SELECT d.provider_key, i.status FROM publish_destinations d
        JOIN integrations i ON i.id = d.integration_id JOIN projects p ON p.company_id = d.company_id
        WHERE p.id = ? AND i.user_id = ? AND d.enabled = 1`, pid, user.id))
        .filter((d) => PUBLISH_TARGETS.some((t) => t.key === d.provider_key)).map((d) => d.status);
      const status = destinations.includes('active') ? 'connected' : destinations.includes('error') ? 'error' : destinations.includes('paused') ? 'paused' : 'not_connected';
      return [{ key: 'publish', name: 'Publish', status, reason: status === 'error' ? ATTENTION : status === 'paused' ? 'Paused in Connectors.' : null, permission: PUBLISH_PERMISSION, identity: null, href: '/account/connectors' }];
    }),
  ]);
  return [...mail, ...integrations, ...lovable, ...publish, ...WITHOUT_CONNECTOR];
}

// `'error'` is quoted because it is a status here. `api_refusal_d258` reads an unquoted one as a refusal code.
const SUMMARY_WORDS: Record<string, string> = {
  connected: 'Connected', expired: 'Reconnect', 'error': 'Reconnect', paused: 'Paused', not_connected: 'Not connected',
  not_offered: 'Not offered yet', needs_approval: 'Needs approval', unreadable: 'Unreadable', unavailable: 'Unavailable',
};
/** The Overview's one line per account, from the same cards as the Channels tab. Several mailboxes are one line: the best of them. */
export async function connectionSummary(env: Env, user: User, pid: number, support: boolean): Promise<{ name: string; status: string }[]> {
  const best = new Map<string, string>();
  for (const { name, status } of await channelConnections(env, user, pid, support)) {
    if (!best.has(name) || status === 'connected') best.set(name, status);
  }
  return [...best].map(([name, status]) => ({ name, status: SUMMARY_WORDS[status] }));
}
