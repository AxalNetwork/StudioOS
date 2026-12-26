/**
 * D10660 part 2 (#10660) — handbooks, their editions, and what one correction touches in each, for admins only, at
 * `/api/admin/handbooks`. The rules and the store are `services/handbookEditions.ts`; every write is audited there.
 *
 *   GET    /                                        every handbook
 *   GET    /:book                                   its editions with their items, its claims and corrections
 *   GET    /:book/corrections/:correction/impact    board PCE-01: per kind and edition, what rests on the claim
 *   POST   /                                        { title }
 *   POST   /:book/editions                          { audience: kids|beginner|expert }
 *   POST   /:book/editions/:edition/items           { items: [{ kind, ref, title? }] }    in reading order, all or none
 *   POST   /:book/claims                            { ref, statement }
 *   POST   /:book/claims/:claim/links               { items: [item uid] }                 all or none
 *   DELETE /:book/claims/:claim/links/:item         takes back a link made by mistake
 *   POST   /:book/claims/:claim/corrections         { ref, change_note }
 *   POST   /:book/corrections/:correction/withdraw  { reason }                            once; the correction is kept
 *
 * There is no learner or public read, and nothing here publishes. A read that failed is 503 `handbook_unavailable`,
 * never a zero.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObjectOrNull } from '../util/jsonBody';
import {
  BATCH_MAX, addClaim, addCorrection, addEdition, addItems, createHandbook, impactOf, linkItems, listHandbooks, readHandbook, unlinkItem, withdrawCorrection, type Refused,
} from '../services/handbookEditions';

const r = new Hono<{ Bindings: Env }>();
type Ctx = Context<{ Bindings: Env }>;
type Answer = Refused | ({ ok: true } & Record<string, unknown>);

/** One sentence per code this router sends. */
export const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  handbook_unavailable: 'The handbook could not be read. Nothing is shown as zero; try again.',
  handbook_not_saved: 'This did not go through and nothing was saved. Try again.',
  invalid_body: 'The request body is not a JSON object. Nothing was saved.',
  invalid_title: 'Give the handbook a title of up to 200 characters. Nothing was saved.',
  invalid_audience: 'The edition is kids, beginner or expert. Nothing was saved.',
  invalid_items: `Send 1 to ${BATCH_MAX} items, each with a kind, a reference and an optional title. Nothing was saved.`,
  invalid_claim: 'A claim needs a reference and its statement. Nothing was saved.',
  invalid_links: `Send 1 to ${BATCH_MAX} item ids. Nothing was saved.`,
  invalid_correction: 'A correction needs a reference and what changed. Nothing was saved.',
  handbook_not_found: 'No handbook has that id.',
  edition_not_found: 'This handbook has no edition with that id.',
  claim_not_found: 'This handbook has no claim with that id.',
  item_not_found: 'Some of those items are not in this handbook. Nothing was linked.',
  link_not_found: 'That item is not linked to this claim.',
  correction_not_found: 'This handbook has no correction with that id.',
  already_exists: 'That already exists. Nothing was saved.',
  edition_exists: 'This handbook already has that edition. Nothing was saved.',
  item_exists: 'The edition already has an item of that kind with that reference. Nothing was saved.',
  claim_exists: 'This handbook already has a claim with that reference. Nothing was saved.',
  invalid_reason: 'Say why the correction is withdrawn. Nothing was saved.',
  already_withdrawn: 'This correction was already withdrawn. Nothing was saved.',
  correction_exists: 'This claim already has a correction with that reference. Nothing was saved.',
});

async function answer(c: Ctx, failed: 'handbook_unavailable' | 'handbook_not_saved', run: () => Promise<Answer>, created: 200 | 201 = 200) {
  let out: Answer;
  try { out = await run(); } catch (e) { return refuse(c, 503, { code: failed, message: MESSAGES[failed], raw: e }); }
  if (!out.ok) return refuse(c, out.status, { code: out.code, message: MESSAGES[out.code], extra: out.extra });
  c.header('Cache-Control', 'no-store');
  return c.json(out, created);
}

const p = (c: Ctx, name: string) => c.req.param(name) ?? '';
/** A write: the admin gate, then the body, then the store. */
const write = (run: (c: Ctx, user: User, body: Record<string, unknown>) => Promise<Answer>) => async (c: Ctx) => {
  const user = await requireAdmin(c);
  const body = await readJsonObjectOrNull(c) as Record<string, unknown> | null;
  if (!body) return refuse(c, 400, { code: 'invalid_body', message: MESSAGES.invalid_body });
  return answer(c, 'handbook_not_saved', () => run(c, user, body), 201);
};

r.get('/', async (c) => { await requireAdmin(c); return answer(c, 'handbook_unavailable', () => listHandbooks(c.env)); });
r.get('/:book', async (c) => { await requireAdmin(c); return answer(c, 'handbook_unavailable', () => readHandbook(c.env, p(c, 'book'))); });
r.get('/:book/corrections/:correction/impact', async (c) => { await requireAdmin(c); return answer(c, 'handbook_unavailable', () => impactOf(c.env, p(c, 'book'), p(c, 'correction'))); });
r.post('/', write((c, user, body) => createHandbook(c.env, user, body)));
r.post('/:book/editions', write((c, user, body) => addEdition(c.env, user, p(c, 'book'), body)));
r.post('/:book/editions/:edition/items', write((c, user, body) => addItems(c.env, user, p(c, 'book'), p(c, 'edition'), body)));
r.post('/:book/claims', write((c, user, body) => addClaim(c.env, user, p(c, 'book'), body)));
r.post('/:book/claims/:claim/links', write((c, user, body) => linkItems(c.env, user, p(c, 'book'), p(c, 'claim'), body)));
r.post('/:book/claims/:claim/corrections', write((c, user, body) => addCorrection(c.env, user, p(c, 'book'), p(c, 'claim'), body)));
r.post('/:book/corrections/:correction/withdraw', write((c, user, body) => withdrawCorrection(c.env, user, p(c, 'book'), p(c, 'correction'), body)));
r.delete('/:book/claims/:claim/links/:item', async (c) => {
  const user = await requireAdmin(c);
  return answer(c, 'handbook_not_saved', () => unlinkItem(c.env, user, p(c, 'book'), p(c, 'claim'), p(c, 'item')));
});

export const mount: RouteMount = { path: '/api/admin/handbooks', router: r };
