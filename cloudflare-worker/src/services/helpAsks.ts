/**
 * D7514 (#7514): a member's Help Center search, stored so a "with Eadwyn" control can be priced and run against it
 * (`help_asks`, migration 202612241045_7514).
 *
 * WHAT MAY BE STORED. The search as typed, without control characters; the page the member came from, only as a page
 * key the rail's matrix already has; and at most three guides the member's role may read. A search that looks like an
 * email address or carries six or more digits in a row is refused, the rule `help_search_misses` withholds by, so an
 * account number typed into the box is neither stored nor sent to a model.
 *
 * THE PAGE KEY GRANTS NOTHING. It is told to the model as where the question came from. No read is widened by it.
 */
import type { Env } from '../types';
import { resolveRail } from './ai/railMatrix';
import { SECTIONS, filterSectionsForRole } from '../../../frontend/src/pages/docs/sections/index.js';

export const ASK_QUERY_MAX = 200;
export const ASK_GUIDES_MAX = 3;
export const ASKS_PER_DAY = 30;
export const ASK_KEEP_DAYS = 2;

export interface HelpGuide { id: string; title: string; overview?: string; beforeYouStart?: string[]; howto?: string[]; tips?: string[]; pitfalls?: string[] }
export interface HelpAskRow { id: number; user_id: number; query: string; came_from: string | null; guides: string }

/** Text that looks like an email address, or like an account number: six or more digits, spaces and hyphens aside. */
export const looksPrivate = (text: string): boolean => /[^\s@]+@[^\s@]+/.test(text) || /\d{6,}/.test(text.replace(/[\s-]/g, ''));

/** The search as it is stored, or why it is not. */
export function askQuery(raw: unknown): { query: string } | { code: 'invalid_query' | 'query_too_long' | 'query_private' } {
  if (typeof raw !== 'string') return { code: 'invalid_query' };
  const query = raw.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (query.length < 2) return { code: 'invalid_query' };
  if (query.length > ASK_QUERY_MAX) return { code: 'query_too_long' };
  return looksPrivate(query) ? { code: 'query_private' } : { query };
}

/** The page the member came from, as the matrix spells it, or null: an address, or a page it does not know, is not kept. */
export const cameFromKey = (raw: unknown): string | null => (typeof raw === 'string' ? resolveRail(raw)?.pageKey ?? null : null);

/** A page key without its profile, as a member reads it: "Raise · Pitch deck". */
export const pageWords = (key: string | null): string | null => (key ? key.split(' · ').slice(1).join(' · ') || null : null);

/** The guides this role may read, by anchor. */
export function guidesFor(role: string | null | undefined): Map<string, HelpGuide> {
  const out = new Map<string, HelpGuide>();
  for (const s of filterSectionsForRole(SECTIONS, role) as Array<{ id: string; subsections: HelpGuide[] }>) {
    for (const g of s.subsections) out.set(`${s.id}/${g.id}`, g);
  }
  return out;
}

/** The first three of these anchors that name a guide this role may read. The rest are dropped, not reported. */
export function askGuides(raw: unknown, role: string | null | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const readable = guidesFor(role);
  return [...new Set(raw.filter((a): a is string => typeof a === 'string' && readable.has(a)))].slice(0, ASK_GUIDES_MAX);
}

/** Store the ask and drop what is past keeping. Null when the member is at the day's limit. */
export async function storeAsk(env: Env, userId: number, ask: { query: string; cameFrom: string | null; guides: string[] }): Promise<number | null> {
  const out = await env.DB.batch([
    env.DB.prepare(`DELETE FROM help_asks WHERE datetime(created_at) < datetime('now', ?)`).bind(`-${ASK_KEEP_DAYS} days`),
    env.DB.prepare(
      `INSERT INTO help_asks (user_id, query, came_from, guides)
       SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM help_asks WHERE user_id = ? AND datetime(created_at) > datetime('now', '-1 day')) < ?
       RETURNING id`,
    ).bind(userId, ask.query, ask.cameFrom, JSON.stringify(ask.guides), userId, ASKS_PER_DAY),
  ]);
  const id = Number((out[1]?.results?.[0] as { id?: number } | undefined)?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The member's own ask, or null: another member's reads as missing. */
export async function readAsk(env: Env, userId: number, id: number | null): Promise<HelpAskRow | null> {
  if (id == null) return null;
  return env.DB.prepare('SELECT id, user_id, query, came_from, guides FROM help_asks WHERE id = ? AND user_id = ?').bind(id, userId).first<HelpAskRow>();
}
