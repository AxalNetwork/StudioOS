/**
 * D10481 part 2 (#10481): which funds Match's Rank by fit ranks, and the text
 * each is ranked on.
 *
 * The scope is the Match page the member is on, or a shortlist: a list of fund
 * uids the member ticked. A shortlist is read again through `matchRead`, the
 * read Match itself draws, with no page filter, so a tick made under other
 * filters still counts and a fund the directory does not serve cannot be ranked.
 *
 * The text names the fund, its focus, Fit, base, cheque range with its currency
 * and how many warm paths the member has. A warm path is a count here: no
 * contact's name reaches a model.
 */
import type { Env } from '../types';
import { MatchQueryError, matchRead } from './capRelReads';
import { CENT_DIGITS } from './researchFundObservations';
import type { MatchCandidate } from './ai/matchRows';

/** One Match page's worth (owner question 3, option A as drawn). */
export const SHORTLIST_MAX = 25;
/** The rows a run keeps, and what the count calls "the top". */
export const RANK_TOP = 10;
const UID_MAX = 200;

/** A shortlist holding funds the directory does not serve: a 400 naming `uids` and which ones. */
export class ShortlistRefused extends MatchQueryError {
  readonly missing: string[];
  constructor(missing: string[]) {
    super('uids', `${missing.length === 1 ? 'One fund' : `${missing.length} funds`} in your shortlist can no longer be counted: not in the fund directory you can see now. Nothing was ranked and nothing was charged.`);
    this.missing = missing;
  }
}

/** The body's `uids`, de-duplicated and bounded; null when the page is ranked. */
export function shortlistOf(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.some((u) => typeof u !== 'string' || !u.trim() || u.length > UID_MAX)) {
    throw new MatchQueryError('uids', 'uids must be a list of fund ids');
  }
  const uids = [...new Set((raw as string[]).map((u) => u.trim()))];
  if (uids.length > SHORTLIST_MAX) throw new MatchQueryError('uids', `Your shortlist holds up to ${SHORTLIST_MAX} funds.`);
  return uids;
}

const amount = (cents: number, currency: string) => `${currency} ${Math.round(cents / 10 ** CENT_DIGITS).toLocaleString('en-US')}`;

/** The fund's served cheque range in its own currency; a missing, worded and unreadable one each say so. */
export function chequeRangeText(mandate: any): string {
  if (!mandate || mandate.status !== 'ok') return 'Cheque range unavailable: the fund statements could not be read';
  const list = Array.isArray(mandate.cheque?.statements) ? mandate.cheque.statements : [];
  const s = list.find((x: any) => x?.comparable && x.currency && (x.min_cents != null || x.max_cents != null));
  if (!s) return list.length ? 'Cheque range not recorded; its source states the cheque in words only' : 'Cheque range not recorded';
  if (s.min_cents != null && s.max_cents != null) return `Cheque range ${amount(s.min_cents, s.currency)} to ${amount(s.max_cents, s.currency)}`;
  return s.min_cents != null ? `Cheque range from ${amount(s.min_cents, s.currency)}` : `Cheque range up to ${amount(s.max_cents, s.currency)}`;
}

export function candidateText(f: any): string {
  const warm = Array.isArray(f.warm_paths) ? f.warm_paths.length : 0;
  return [f.name, f.sector_focus ? `Focus: ${f.sector_focus}` : 'Focus not recorded', f.fit?.label, f.hq ? `Based in ${f.hq}` : null,
    chequeRangeText(f.mandate), `Warm paths: ${warm}`].filter(Boolean).join('. ');
}

export type RankScope = { scope: 'page' | 'shortlist'; candidates: number; top: number };

/** The funds one press would rank, read now: the count shown before the press and the candidates of the run come from here. */
export async function rankCandidates(env: Env, a: { projectId: number; callerUserId: number; get: (k: string) => string | undefined; uids: string[] | null }):
Promise<{ counted: RankScope; sector: string | null; candidates: MatchCandidate[] }> {
  const who = { projectId: a.projectId, callerUserId: a.callerUserId };
  // The member's page filters are about the page; a shortlist is read with none of them.
  const read = a.uids
    ? await matchRead(env, { ...who, get: (k) => (k === 'limit' ? String(SHORTLIST_MAX) : undefined), uids: a.uids })
    : await matchRead(env, { ...who, get: a.get });
  if (a.uids) {
    const served = new Set(read.items.map((f: any) => String(f.uid)));
    const missing = a.uids.filter((u) => !served.has(u));
    if (missing.length) throw new ShortlistRefused(missing);
  }
  const candidates = read.items.map((f: any) => ({ key: String(f.uid), text: candidateText(f) }));
  return {
    counted: { scope: a.uids ? 'shortlist' : 'page', candidates: candidates.length, top: Math.min(RANK_TOP, candidates.length) },
    sector: read.sector, candidates,
  };
}
