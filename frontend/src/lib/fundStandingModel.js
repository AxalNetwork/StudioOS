/**
 * D8683 part 3 (#8683, canvas "Investor LP and Own Fund Navigation", LPV-2,
 * LPV-3 and LPV-8): whose fund each of the investor's two fund rows is, and
 * where the member stands in it.
 *
 *   Row A, "Axal VC Fund": Axal VC runs it; the member may be an LP in it.
 *   Row B, "My fund": the member runs it, for LPs of their own.
 *
 * Pure: the reads come in through `client`, so a Node test holds every rule.
 * Three rules it keeps:
 *   - A read that failed is `unread`, never a lower standing.
 *   - While reading, no standing is said.
 *   - An administrator's preview is `withheld`: their own records are not a
 *     member's standing (owner's answer Q3 A, D8683-p2).
 *
 * The reads, all of them on main: `GET /api/funds` (the scoped list, which
 * names each fund's `relationship` and `can_manage`), the member's own LP
 * application, and, only when the list holds a fund,
 * `GET /api/funds/lp-portal?view=studio`, the read-only LP view. The last one
 * is needed because the list says `gp` for a fund the member both runs and
 * holds a seat in.
 */

export const IDLE = Object.freeze({ lp: 'idle', gp: 'idle' });
export const LOADING = Object.freeze({ lp: 'loading', gp: 'loading' });
export const WITHHELD = Object.freeze({ lp: 'withheld', gp: 'withheld' });

const named = (rows) => ({ count: rows.length, name: rows.length === 1 ? (rows[0].name || null) : null });

/** One entry per fund, from rows that may name a fund more than once. */
const distinct = (rows) => [...new Map(rows.map((r) => [String(r.id), r])).values()];

/** The member's side as GP of record, from the fund list. `can_manage` is the test the fund pages' own gate runs. */
export function gpStanding(items) {
  if (!Array.isArray(items)) return { gp: 'unread' };
  const mine = items.filter((f) => f?.can_manage === true);
  if (mine.length) return { gp: 'gp', gpFund: named(mine) };
  return { gp: items.some((f) => f?.relationship === 'gp') ? 'elsewhere' : 'none' };
}

/** The member's side as an LP. `state` is `lpAccessState()`'s rung over the same portal and application. */
export function lpStanding({ state, holdings, funds }) {
  if (holdings > 0) return { lp: state === 'pending' ? 'unsigned' : 'lp', lpFund: named(funds) };
  return { lp: state === 'pending' ? 'applied' : 'none' };
}

const fundModel = () => import('./spinoutFundModel.js');
/** Whether one of the member's seats is in the fund Axal VC runs (Fund I, by its slug). A fund with no slug is not said to be Axal's. */
const axalSeat = (slugs, model) => slugs.some((slug) => slug === model.SPINOUT_FUND_SLUG);

/** Read the member's standing. Never throws: a failed read is `unread` on the row it answers. */
export async function readFundStanding(client) {
  const [list, app] = await Promise.allSettled([client.funds(), client.application()]);
  const items = list.status === 'fulfilled' ? (Array.isArray(list.value) ? list.value : list.value?.items) : null;
  const gp = gpStanding(items);
  if (!Array.isArray(items)) return { ...gp, lp: 'unread' };
  const listedLp = items.filter((f) => f?.relationship === 'lp');

  let portal = null;
  if (items.length) {
    portal = await client.portal().catch(() => null);
    if (!Array.isArray(portal?.lp_holdings)) return { ...gp, lp: 'unread' };
    // A seat recorded under the member's email and not claimed yet: the list names it, the read-only view only flags it.
    if (!portal.lp_holdings.length && (listedLp.length || portal.unlinked_commitment === true)) {
      return { ...gp, lp: 'lp', lpFund: named(listedLp), lpAxal: axalSeat(listedLp.map((f) => f.slug), await fundModel()) };
    }
  }
  const holdings = portal?.lp_holdings?.length || 0;
  const application = app.status === 'fulfilled' ? (app.value?.application ?? null) : null;
  if (!holdings && app.status !== 'fulfilled') return { ...gp, lp: 'unread' };
  const model = await fundModel();
  const { state } = model.lpAccessState(portal, application);
  const funds = distinct((portal?.lp_holdings || []).map((h) => ({ id: h.fund_id, name: h.fund_name })));
  const lp = lpStanding({ state, holdings, funds });
  return { ...gp, ...lp, ...(holdings ? { lpAxal: axalSeat(portal.lp_holdings.map((h) => h.fund_slug), model) } : {}) };
}

const TAGS = Object.freeze({
  lp: { tone: 'ok', label: 'LP' },
  gp: { tone: 'ok', label: 'GP' },
  applied: { tone: 'pending', label: 'Applied' },
  lock: { tone: 'lock', label: 'Institutional' },
  unread: { tone: 'unread', label: 'Unavailable' },
});

function axalRow({ lp, lpFund, lpAxal }) {
  switch (lp) {
    case 'lp':
      return { tag: TAGS.lp, sub: lpFund?.count > 1 ? `Your LP seats in ${lpFund.count} funds.` : lpFund?.name ? `Your LP seat in ${lpFund.name}.` : 'Your LP seat.' };
    // A position is recorded with nothing committed and no signed LPA. The canvas draws no board for it.
    case 'unsigned': return { tag: TAGS.applied, sub: `${lpAxal ? 'Axal’s own fund. ' : ''}Your LP position is not signed yet.` };
    case 'applied': return { tag: TAGS.applied, sub: 'Axal’s own fund. Your application is in review.' };
    case 'none': return { tag: null, sub: 'Axal’s own fund. You are not an LP in it.' };
    case 'unread': return { tag: TAGS.unread, sub: 'Your standing could not be read.' };
    case 'withheld': return { tag: null, sub: 'Axal’s own fund. Standing withheld in preview.' };
    default: return { tag: null, sub: 'Axal’s own fund.', loading: lp === 'loading' };
  }
}

function ownRow({ gp, gpFund }, locked) {
  if (locked) return { tag: TAGS.lock, sub: 'Run your own fund. Institutional add-on.' };
  switch (gp) {
    case 'gp':
      return { tag: TAGS.gp, sub: gpFund?.count > 1 ? `${gpFund.count} funds. You run them for your LPs.` : gpFund?.name ? `${gpFund.name}. You run it for your LPs.` : 'You run a fund for your LPs.' };
    // The member runs a fund under another of their companies; My fund shows the active company's.
    case 'elsewhere': return { tag: null, sub: 'Run your own fund. None under this company.' };
    case 'none': return { tag: null, sub: 'Run your own fund. No fund recorded yet.' };
    case 'unread': return { tag: TAGS.unread, sub: 'Your fund records could not be read.' };
    case 'withheld': return { tag: null, sub: 'Run your own fund. Records withheld in preview.' };
    default: return { tag: null, sub: 'Run your own fund.', loading: gp === 'loading' };
  }
}

/** What a row says: `{ tag: { tone, label } | null, sub, loading? }`. `which` is the sidebar row's `standing`. */
export function standingRow(which, standing, { locked = false } = {}) {
  return which === 'own-fund' ? ownRow(standing || IDLE, locked) : axalRow(standing || IDLE);
}

/**
 * The line under the Axal VC Fund heading (LPV-3 A). It never claims a standing that was not read, nor that Axal VC
 * runs a fund another GP runs: this page also shows a seat in one (D8683-p3, Q4).
 */
export function axalOwnershipLine({ lp, lpAxal } = IDLE) {
  if (lp === 'lp' && !lpAxal) return 'This page is your relationship as an LP with the funds you hold a seat in: your standing, commitment, documents and reports.';
  if (lp === 'unsigned' && !lpAxal) return 'This page is your relationship as an LP. Your position is recorded and not signed yet.';
  if (lp === 'lp') return 'Axal VC runs this fund. This page is your relationship with it as an LP: your standing, commitment, documents and reports.';
  if (lp === 'none') return 'Axal VC runs this fund. You are not an LP in it. Fund and terms are open to you, and you can apply.';
  if (lp === 'applied') return 'Axal VC runs this fund. Your application to become an LP is in review.';
  if (lp === 'unsigned') return 'Axal VC runs this fund. Your LP position is recorded and not signed yet.';
  return 'Axal VC runs this fund. This page is your relationship with it as an LP.';
}

/** The line under the My fund heading (LPV-3 B). */
export const OWN_FUND_LINE = 'The fund you run as GP of record, for your own LPs: the LP registry, calls, accounting and reports.';

/** A fund's own page is open to its LPs too: "My fund" (undefined, the bucket's label) only for a reader who manages it. */
export const fundBucketLabel = (page) => (page?.can_manage === true ? undefined : 'Fund');
