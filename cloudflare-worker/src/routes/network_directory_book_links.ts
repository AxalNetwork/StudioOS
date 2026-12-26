/**
 * D11297 (#11297): the caller's own links from a contact in their book to a directory person, mounted at
 * `/api/network/directory/book-links`. Signed in, never a support session, and only ever the caller's own rows:
 *   GET    /?q=&cursor=&limit=     My relationships: one row per linked person, the true total, cursor pages, and the
 *                                  links whose person the directory no longer shows
 *   GET    /contacts?q=            the caller's own contacts to choose from, each with what it is linked to
 *   GET    /people/:uid            the caller's contacts linked to one person; a merged-away uid follows its redirect
 *   POST   /                       { person_uid, book_kind, book_record_id, confirmed: true }  one contact at a time
 *   DELETE /:bookKind/:recordId    removes that contact's link
 * A link creates no tie, message or notice and changes neither record (`services/networkDirectoryBookLinks.ts`).
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth, selectJwt } from '../auth';
import { ACTIVE_COMPANY_HEADER, resolveActiveCompany } from '../middleware/activeCompany';
import { refuse } from '../util/refusal';
import { DirectoryRefusal } from '../services/networkDirectory';
import { bookOfMember, bookRef, linkContact, linkInput, myRelationships, personContacts, pickContacts, unlinkContact, type Book } from '../services/networkDirectoryBookLinks';
import directory from './network_directory';
import network from './network';

const links = new Hono<{ Bindings: Env }>();
type Ctx = Context<{ Bindings: Env }>;

/** The owner is the signed-in member. A support session learns nothing here, not even whether a link exists. */
async function own(c: Ctx, run: (user: User) => Promise<Response>): Promise<Response> {
  const user = (await requireAuth(c)) as User;
  if ((await selectJwt(c))?.payload.impersonated_by) {
    return refuse(c, 403, { code: 'support_session_refused', message: 'A support session cannot read or change a member’s private relationships.' });
  }
  try { return await run(user); } catch (e) {
    if (e instanceof DirectoryRefusal) return refuse(c, e.status, { code: e.code, message: e.sentence, extra: e.extra });
    throw e;
  }
}

const book = async (c: Ctx, user: User): Promise<Book> =>
  bookOfMember(c.env, user, await resolveActiveCompany(c.env, user, c.req.header(ACTIVE_COMPANY_HEADER)));

links.get('/', (c) => own(c, async (user) =>
  c.json(await myRelationships(c.env, await book(c, user), { q: c.req.query('q'), cursor: c.req.query('cursor'), limit: c.req.query('limit') }))));

links.get('/contacts', (c) => own(c, async (user) => c.json(await pickContacts(c.env, await book(c, user), c.req.query('q')))));

links.get('/people/:uid', (c) => own(c, async (user) => {
  const uid = c.req.param('uid') ?? '';
  if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(uid)) throw new DirectoryRefusal(400, 'invalid_uid', 'That is not a directory reference.');
  return c.json(await personContacts(c.env, await book(c, user), uid));
}));

links.post('/', (c) => own(c, async (user) => {
  let body: unknown = null;
  try { body = await c.req.json(); } catch { /* refused below as a missing reference */ }
  const input = linkInput(body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {});
  const out = await linkContact(c.env, await book(c, user), input);
  return c.json(out, out.created ? 201 : 200);
}));

links.delete('/:bookKind/:recordId', (c) => own(c, async (user) =>
  c.json(await unlinkContact(c.env, user.id, bookRef(c.req.param('bookKind'), c.req.param('recordId'))))));

export default links;
export const mount: RouteMount = { path: '/api/network/directory/book-links', router: links, before: [directory, network] };
