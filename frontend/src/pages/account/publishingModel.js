/**
 * D9796 (#9796) — what the connector page's Publishing section says (PUB13 to
 * PUB19 of `design/incoming/Grow v2 Publishing and Corrections Page.dc.html`,
 * D9086). Pure, so every state is tested without a browser.
 *
 * The section reads `GET /api/publish/destinations?project=` (the viewer's own
 * connections, D1319), finds this page's connection in it by uid, and writes
 * `PUT /api/publish/destinations/:uid?project=` with `{ enabled, daily_cap? }`.
 * Who turned a place on, posts sent today and when places were last refreshed
 * are read from `enabled_by`/`enabled_at`, `posts_today` and `refreshed_at`
 * when the Worker sends them (#9867); absent, each says Not recorded, never a
 * figure or a guessed date.
 */
import { audienceLine, connectorHref, providerOf } from '../cycles/publish/publishModel.js';

/** Axal VC's ceiling (`PUBLISH_DAILY_CAP`), and a new place's default (owner, Q3 A). */
export const CAP_MIN = 1;
export const CAP_MAX = 10;
export const DEFAULT_CAP = 10;

/** The services whose page may carry a Publishing section; the skeleton is drawn only for these while the read is out. */
export const MAY_PUBLISH = Object.freeze(['beehiiv', 'x', 'twitter', 'facebook', 'tiktok']);
export const mayPublish = (key) => MAY_PUBLISH.includes(String(key || '').toLowerCase());
export const isX = (key) => ['x', 'twitter'].includes(String(key || '').toLowerCase());

export const INTRO = 'Places this connection can post to. Each is switched on for one venture. Nothing is posted until you confirm it in Publish to…';

/** Main's refusal sentences (`services/publishCore.ts` REFUSALS), drawn verbatim. */
export const REFUSED = Object.freeze({
  publish_not_allowed: 'Only the venture’s founder publishes for it, through their own connection.',
  support_session: 'A support session cannot publish for a member.',
  company_not_enabled: 'This connection is not switched on for this company.',
});

/** A cap the stepper or the field may send: a whole number from 1 to 10. */
export const capOk = (v) => Number.isInteger(v) && v >= CAP_MIN && v <= CAP_MAX;
export const CAP_ERROR = 'Choose 1 to 10 a day.';
export function clampCap(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_CAP;
  return Math.min(CAP_MAX, Math.max(CAP_MIN, Math.round(n)));
}

/** The body each control sends. Turning on always sends its cap; turning off keeps the cap as it was. */
export const turnOnBody = (cap) => ({ enabled: true, daily_cap: cap });
export const turnOffBody = () => ({ enabled: false });
export const capBody = (cap) => ({ enabled: true, daily_cap: cap });

const DATE = (v) => {
  if (!v) return null;
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : `${String(v).replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return null;
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

/**
 * "Turned on by you · 12 Nov 2026". Only the connection's owner can switch a
 * place (`canPublish`), so whoever is recorded is the viewer. Null when the
 * Worker sends no record: the row says Not recorded.
 */
export function turnedOnLine(d) {
  const when = DATE(d?.enabled_at);
  if (!d?.enabled || !d?.enabled_by || !when) return null;
  return `Turned on by you · ${when}`;
}

/** "1 of 3 today", or null when the count is not sent. */
export function todayLine(d) {
  const n = d?.posts_today;
  if (!d?.enabled || !Number.isInteger(n) || n < 0) return null;
  return `${n} of ${d.daily_cap ?? DEFAULT_CAP} today`;
}

/** "Places last refreshed 12 Nov 2026", or null. */
export const refreshedLine = (conn) => {
  const when = DATE(conn?.refreshed_at);
  return when ? `Places last refreshed ${when}` : null;
};

/** The words under a place's name: its audience and whether a post can be deleted later. */
export const placeWords = (d) => audienceLine(d?.audience, d?.retract) || null;

/** "Up to 3 posts a day · at most 10". */
export const capLine = (cap) => `Up to ${cap ?? DEFAULT_CAP} posts a day · at most ${CAP_MAX}`;

export const onLine = (place, venture, cap) => `Publishing to ${place} is on for ${venture} · up to ${cap} a day.`;
export const offLine = (place, venture) => `Publishing to ${place} is off for ${venture}. Drafts are kept.`;
export const foundLine = (n) => `${n} ${n === 1 ? 'place' : 'places'} found`;
export const notSavedLine = (sentence, place, was) => `Not saved: “${sentence}” ${place} is still ${was ? 'On' : 'Off'}.`;

/**
 * Which state the section draws, in order:
 *   loading       the ventures are being read
 *   unavailable   the ventures could not be read
 *   no_venture    the viewer has no venture (the places are never read)
 *   loading       the places are being read
 *   unavailable   the places could not be read
 *   hidden        this connector cannot publish (the read lists no connection with this uid)
 *   refused       not the venture's founder (or a support session): read only
 *   not_enabled   this connection is not switched on for the venture's company
 *   none          the connection has no places for this venture yet
 *   ready         places to switch
 */
export function sectionState({ projects, read, conn, project, support = false }) {
  if (projects?.status === 'loading') return 'loading';
  if (projects?.status === 'error') return 'unavailable';
  if (!projects?.list?.length) return 'no_venture';
  if (read?.status === 'loading' || read?.status === 'idle') return 'loading';
  if (read?.status === 'error') return 'unavailable';
  const mine = (read?.data?.connections || []).find((c) => c.uid === conn?.uid);
  if (!mine) return 'hidden';
  if (support || read.data.can_publish !== true) return 'refused';
  if (!companyEnabled(conn, project)) return 'not_enabled';
  return mine.destinations?.length ? 'ready' : 'none';
}

/** The connection feeds the venture's company (Companies above), so its places can be switched. */
export function companyEnabled(conn, project) {
  const id = Number(project?.company_id);
  if (!Number.isFinite(id) || id <= 0) return false;
  return (conn?.companies || []).some((c) => Number(c.company_id) === id && c.enabled);
}

/** The places of this page's connection, in the read's order. */
export const placesOf = (read, conn) => (read?.data?.connections || []).find((c) => c.uid === conn?.uid)?.destinations || [];
export const connectionOf = (read, conn) => (read?.data?.connections || []).find((c) => c.uid === conn?.uid) || null;

/** The venture to show: the address's `?project=`, else the first venture. */
export function pickProject(list, requested) {
  const all = Array.isArray(list) ? list : [];
  return all.find((p) => String(p.id) === String(requested ?? '')) || all[0] || null;
}

/**
 * PUB19: the sheet's "Turn on" opens this section with the venture chosen and
 * the place highlighted. `#publishing` scrolls to it.
 */
export function turnOnHref({ providerKey, projectId, placeUid }) {
  const q = new URLSearchParams();
  if (projectId != null && projectId !== '') q.set('project', String(projectId));
  if (placeUid) q.set('place', String(placeUid));
  const s = q.toString();
  return `${connectorHref(providerKey)}${s ? `?${s}` : ''}#publishing`;
}

/** The router state that carries the way back to the sheet, and the draft kept there. */
export const returnState = ({ to, draft = null, module = null }) => ({ publishReturn: { to, draft, module } });
export const reopenState = (ret) => ({ reopenPublish: { draft: ret?.draft ?? null, module: ret?.module ?? null } });

/** "Post to [place] for [venture]?" */
export const turnOnTitle = (place, venture) => `Post to ${place} for ${venture}?`;
export const turnOffTitle = (place, venture) => `Stop posting to ${place} for ${venture}?`;
export const capTitle = (place) => `Daily cap for ${place}`;
export const placeName = (d) => d?.account || 'This place';
export const serviceName = (key) => providerOf(key).name;
