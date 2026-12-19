/**
 * #10083 (D10083, part of #8732) — a founder's preparation for one booked advisor session: the questions they
 * want answered and links to material they share with that advisor, at `/bookings/:id/preparation` under
 * /api/advisors and /api/mentors.
 *
 * WHO. Only the booking's founder writes it. The booking's founder and the booking's advisor (`actsForAdvisor`, the
 * advisor policy's own answer) read it. Anyone else, an admin included, gets 404 as for a booking that does not
 * exist, so the route never confirms that someone else's booking is there.
 *
 * TRUTHFUL STATES. A booking with no preparation, or one whose questions and materials are both empty, reads
 * `state: 'not_recorded'` with no questions and no materials, never an empty list presented as an answer. A read
 * that fails answers 503 `preparation_unavailable`, which the page shows as "Unavailable".
 *
 * A save names the revision it read (0 when there was none) and changes nothing when the row moved, or when the
 * booking is no longer open, or no longer the caller's: each check is in the write's own WHERE. Store: migration
 * 202612090212_10083_advisor_booking_preparations.sql.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { actsForAdvisor } from '../services/advisorAccess';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { mapError } from './_t13t14t15_helpers';
import advisors from './advisors';

const preparation = new Hono<{ Bindings: Env }>();

export const MAX_QUESTIONS_CHARS = 4000;
export const MAX_MATERIALS = 10;
const MAX_LABEL_CHARS = 120;
const MAX_URL_CHARS = 2048;
/** The booking statuses in which the founder may still change what they prepared. */
const OPEN_STATUSES = ['pending', 'confirmed'] as const;

const NOT_FOUND = { code: 'booking_not_found', message: 'That booking is not available to you.' } as const;
const UNAVAILABLE = { code: 'preparation_unavailable', message: 'The preparation for this session could not be read. Try again in a moment.' } as const;

type Material = { label: string; url: string };
type BookingRow = { id: number; founder_user_id: number; advisor_id: number; status: string };
type PrepRow = { questions: string | null; materials_json: string; revision: number; updated_at: string };

/** The booking, and whether the caller is its founder or its advisor. Null when the caller is neither. */
async function bookingParty(env: Env, user: User, id: number) {
  const b = await env.DB.prepare('SELECT id, founder_user_id, advisor_id, status FROM advisor_bookings WHERE id = ?')
    .bind(id).first<BookingRow>();
  if (!b) return null;
  const founder = Number(b.founder_user_id) === Number(user.id);
  const advisor = !founder && await actsForAdvisor(env, user, b.advisor_id);
  return founder || advisor ? { b, founder, advisor } : null;
}

function bookingId(c: Context<{ Bindings: Env }>): number | null {
  const n = Number(c.req.param('id'));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The read's answer. `revision` is what a save must name: 0 when nothing was ever saved. */
function view(bookingIdValue: number, row: PrepRow | null) {
  const materials: Material[] = row ? JSON.parse(row.materials_json) : [];
  const recorded = !!row && (row.questions != null || materials.length > 0);
  return {
    booking_id: bookingIdValue,
    preparation: recorded
      ? { state: 'recorded' as const, questions: row!.questions, materials, revision: row!.revision, updated_at: row!.updated_at }
      : { state: 'not_recorded' as const, questions: null, materials: null, revision: row?.revision ?? 0, updated_at: row?.updated_at ?? null },
  };
}

function readRow(env: Env, id: number) {
  return env.DB.prepare('SELECT questions, materials_json, revision, updated_at FROM advisor_booking_preparations WHERE booking_id = ?')
    .bind(id).first<PrepRow>();
}

/** The body's questions and materials, or a sentence saying what is wrong. */
export function parsePreparation(body: any): { questions: string | null; materials: Material[] } | { invalid: string } {
  if (!body || typeof body !== 'object') return { invalid: 'Send the questions and materials as JSON.' };
  let questions: string | null = null;
  if (body.questions != null) {
    if (typeof body.questions !== 'string') return { invalid: 'Questions are text.' };
    const t = body.questions.trim();
    if (t.length > MAX_QUESTIONS_CHARS) return { invalid: `Questions are at most ${MAX_QUESTIONS_CHARS} characters.` };
    questions = t || null;
  }
  const raw = body.materials ?? [];
  if (!Array.isArray(raw)) return { invalid: 'Materials are a list of links.' };
  if (raw.length > MAX_MATERIALS) return { invalid: `Share at most ${MAX_MATERIALS} links.` };
  const materials: Material[] = [];
  for (const m of raw) {
    const label = typeof m?.label === 'string' ? m.label.trim() : '';
    const url = typeof m?.url === 'string' ? m.url.trim() : '';
    if (!label || label.length > MAX_LABEL_CHARS) return { invalid: `Each link needs a name of at most ${MAX_LABEL_CHARS} characters.` };
    let parsed: URL | null = null;
    try { parsed = new URL(url); } catch { parsed = null; }
    if (!parsed || parsed.protocol !== 'https:' || url.length > MAX_URL_CHARS) return { invalid: 'Each link must be a full https:// address.' };
    materials.push({ label, url });
  }
  return { questions, materials };
}

preparation.get('/bookings/:id/preparation', async (c) => {
  try {
    const user = await requireAuth(c);
    const id = bookingId(c);
    if (id == null) return refuse(c, 404, NOT_FOUND);
    let party, row;
    try {
      party = await bookingParty(c.env, user, id);
      if (!party) return refuse(c, 404, NOT_FOUND);
      row = await readRow(c.env, id);
    } catch (e) {
      return refuse(c, 503, { ...UNAVAILABLE, raw: e });
    }
    return c.json(view(id, row ?? null));
  } catch (e) { return mapError(c, e); }
});

preparation.put('/bookings/:id/preparation', async (c) => {
  try {
    const user = await requireAuth(c);
    const id = bookingId(c);
    if (id == null) return refuse(c, 404, NOT_FOUND);
    const party = await bookingParty(c.env, user, id);
    if (!party) return refuse(c, 404, NOT_FOUND);
    if (!party.founder) return refuse(c, 403, { code: 'preparation_founder_only', message: 'Only the founder who booked this session can change its preparation.' });
    if (!(OPEN_STATUSES as readonly string[]).includes(party.b.status)) {
      return refuse(c, 409, { code: 'booking_closed', message: 'This session is no longer open, so its preparation cannot change.' });
    }
    const body = await readJsonObject(c);
    if (body instanceof Response) return body;
    const revision = body?.revision;
    if (!Number.isSafeInteger(revision) || revision < 0) {
      return refuse(c, 400, { code: 'preparation_revision_required', message: 'Reload the preparation before saving it.' });
    }
    const parsed = parsePreparation(body);
    if ('invalid' in parsed) return refuse(c, 400, { code: 'preparation_invalid', message: parsed.invalid });
    const materials = JSON.stringify(parsed.materials);
    // The booking is re-read inside each write: still this founder's, still open (OPEN_STATUSES).
    const wrote = revision === 0
      ? await c.env.DB.prepare(
        `INSERT INTO advisor_booking_preparations (booking_id, questions, materials_json)
         SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM advisor_bookings b WHERE b.id = ? AND b.founder_user_id = ? AND b.status IN ('pending', 'confirmed'))
           AND NOT EXISTS (SELECT 1 FROM advisor_booking_preparations WHERE booking_id = ?)`,
      ).bind(id, parsed.questions, materials, id, user.id, id).run()
      : await c.env.DB.prepare(
        `UPDATE advisor_booking_preparations
            SET questions = ?, materials_json = ?, revision = revision + 1, updated_at = datetime('now')
          WHERE booking_id = ? AND revision = ?
            AND EXISTS (SELECT 1 FROM advisor_bookings b WHERE b.id = ? AND b.founder_user_id = ? AND b.status IN ('pending', 'confirmed'))`,
      ).bind(parsed.questions, materials, id, revision, id, user.id).run();
    if (!Number(wrote.meta?.changes ?? 0)) {
      return refuse(c, 409, { code: 'preparation_conflict', message: 'The preparation or the session changed. Reload it before saving.' });
    }
    return c.json(view(id, await readRow(c.env, id)));
  } catch (e) { return mapError(c, e); }
});

export default preparation;

export const mount: RouteMount[] = [
  { path: '/api/advisors', router: preparation, before: [advisors] },
  { path: '/api/mentors', router: preparation, before: [advisors] },
];
