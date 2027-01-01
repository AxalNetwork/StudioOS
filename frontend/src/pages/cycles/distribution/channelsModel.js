// D4486 (#4486) — Channels columns, honest readings, independent channel/connection states and existing doors.
export const CHANNEL_COLUMNS = ['Channel', 'State', 'Owner', 'What it’s for', 'Last activity', 'Results this month'];
export const CHANNEL_KINDS = [
  ['organic', 'Organic'], ['ads', 'Ads'], ['newsletter', 'Newsletter'], ['outreach', 'Outreach'], ['signups', 'Sign-ups'], ['partner', 'Partner'],
];
export const CHANNEL_PILLS = {
  active: { label: 'Active', tone: 'lavender' }, testing: { label: 'Testing', tone: 'amber' }, paused: { label: 'Paused', tone: 'muted' },
};
export const CONNECTION_PILLS = {
  connected: { label: 'Connected', tone: 'positive' }, expired: { label: 'Reconnect', tone: 'amber' },
  error: { label: 'Error', tone: 'negative' }, not_connected: { label: 'Not connected', tone: 'muted' },
  not_offered: { label: 'Not offered yet', tone: 'muted' }, needs_approval: { label: 'Needs approval', tone: 'amber' },
  unreadable: { label: 'Unreadable', tone: 'negative' }, paused: { label: 'Paused', tone: 'muted' }, unavailable: { label: 'Unavailable', tone: 'muted' },
};
export const CHANNEL_DOORS = [
  { label: 'Launch calendar', href: '/grow/launch' }, { label: 'Landing-page builder', href: '/build/brand' }, { label: 'Co-marketing', href: '/comarketing' },
];
export function recorded(value, reason) {
  return value == null ? (String(reason || '').startsWith('Unreadable') ? 'Unreadable' : 'Not recorded') : String(value);
}
export function activityLabel(value, now = Date.now()) {
  const at = Date.parse(String(value).replace(' ', 'T') + (/Z$|[+-]\d\d:\d\d$/.test(String(value)) ? '' : 'Z'));
  if (!Number.isFinite(at)) return 'Unreadable';
  const today = new Date(now).toISOString().slice(0, 10); const day = new Date(at).toISOString().slice(0, 10);
  const hours = Math.floor((now - at) / 3_600_000);
  if (day === today && hours >= 0) return hours > 0 ? `${hours}h ago` : 'Today';
  if (day === new Date(now - 86_400_000).toISOString().slice(0, 10)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(at);
}
/** What a card's button does, or null for a card with none (MK10): `retry` reads the cards again, the rest confirm and open settings. */
export function connectionAction(connection) {
  const { status, href } = connection || {};
  if (status === 'not_offered' || status === 'unavailable') return null;
  if (status === 'unreadable') return { label: 'Try again', retry: true, disabled: false, href: null };
  const allowed = typeof href === 'string' && /^(\/email|\/account\/connectors(\/(whatsapp|telegram|mercury|facebook|x|tiktok))?)$/.test(href);
  return { retry: false, disabled: !allowed || status === 'needs_approval', href: allowed ? href : null,
    label: status === 'connected' ? 'Disconnect' : ['error', 'expired', 'paused'].includes(status) ? 'Reconnect' : 'Connect' };
}
export function channelOptions(members) {
  return { owner_user_id: { opts: [{ value: '', label: 'Not assigned' }, ...(members || []).map((m) => ({ value: String(m.user_id), label: m.name || 'Unnamed member' }))] } };
}
