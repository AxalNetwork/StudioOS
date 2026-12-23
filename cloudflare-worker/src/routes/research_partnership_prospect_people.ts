/**
 * D7847 (#7847): the people of a partnership prospect — suggestions from the member's own book, confirmed one by one.
 *
 *   GET    /api/research/partnership-prospects/:uid/people                             confirmed people and suggestions
 *   POST   /api/research/partnership-prospects/:uid/people                             confirm { book_kind, book_record_id }
 *   POST   /api/research/partnership-prospects/:uid/people/dismissals                  dismiss { book_kind, book_record_id }
 *   DELETE /api/research/partnership-prospects/:uid/people/:book_kind/:book_record_id  remove a confirmed person
 *
 * The Companies rule (#7824) is checked first, then the prospect is read by its owner (#7846): another account's
 * prospect or book row, an admin's included, is not found. A support session reads and writes nothing. A confirm
 * writes one row of this issue's table and no `network_*` row, and nobody is contacted.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth, selectJwt } from '../auth';
import { admitsCompanies, refuseCompanies } from '../services/researchCompanyReadAccess';
import { ProspectInputError, readOwn, type ProspectRow } from '../services/researchPartnershipProspects';
import {
  PEOPLE_LIMITS, confirmPerson, dismissPerson, parseReference, readProspectPeople, removePerson, type BookReference,
} from '../services/researchPartnershipProspectPeople';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

type C = Context<{ Bindings: Env }>;
const people = new Hono<{ Bindings: Env }>();

const notFound = (c: C) => c.json({ detail: 'Not found' }, 404);
const unreadable = (c: C, error: unknown) =>
  refuse(c, 503, { code: 'prospect_people_unreadable', message: 'The people for this prospect could not be read. Please retry.', raw: error });
const unwritable = (c: C, error: unknown) =>
  refuse(c, 503, { code: 'prospect_people_unwritable', message: 'The change could not be saved. Please retry.', raw: error });

async function bodyReference(c: C): Promise<BookReference> {
  const raw = await c.req.text();
  if (raw.length > PEOPLE_LIMITS.body) throw new ProspectInputError('body_too_large', 'The request is too large.', 413);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProspectInputError('invalid_body', 'The request body must be JSON.');
  }
  return parseReference(parsed);
}

people.get('/:uid/people', async (c) => {
  const user = await requireAuth(c);
  if (!admitsCompanies(user)) return refuseCompanies(c);
  try {
    const prospect = await readOwn(c.env, user.id, c.req.param('uid'));
    if (!prospect) return notFound(c);
    return c.json(await readProspectPeople(c.env, user.id, prospect));
  } catch (error) {
    return unreadable(c, error);
  }
});

/** One write on the caller's own prospect: the Companies rule, no support session, a reference, then the owner's record. */
async function write(
  c: C,
  readReference: () => BookReference | Promise<BookReference>,
  act: (userId: number, prospect: ProspectRow, ref: BookReference) => Promise<Response>,
) {
  const user = await requireAuth(c);
  if (!admitsCompanies(user)) return refuseCompanies(c);
  if ((await selectJwt(c))?.payload?.impersonated_by)
    return refuse(c, 403, {
      code: 'support_session_refused',
      message: 'A support session can read the people for a prospect but cannot change them.',
    });
  try {
    const ref = await readReference();
    const prospect = await readOwn(c.env, user.id, c.req.param('uid') || '');
    return prospect ? await act(user.id, prospect, ref) : notFound(c);
  } catch (e) {
    if (e instanceof ProspectInputError) return refuse(c, e.status, { code: e.code, message: e.sentence });
    return unwritable(c, e);
  }
}

people.post('/:uid/people', (c) =>
  write(c, () => bodyReference(c), async (userId, prospect, ref) => {
    const out = await confirmPerson(c.env, userId, prospect, ref);
    return out ? c.json(out, out.created ? 201 : 200) : notFound(c);
  }));

people.post('/:uid/people/dismissals', (c) =>
  write(c, () => bodyReference(c), async (userId, prospect, ref) => {
    const out = await dismissPerson(c.env, userId, prospect, ref);
    return out ? c.json(out) : notFound(c);
  }));

people.delete('/:uid/people/:book_kind/:book_record_id', (c) =>
  write(
    c,
    () => parseReference({ book_kind: c.req.param('book_kind'), book_record_id: c.req.param('book_record_id') }),
    async (userId, prospect, ref) => ((await removePerson(c.env, userId, prospect, ref)) ? c.json({ removed: true, ...ref }) : notFound(c)),
  ));

export default people;
export const mount: RouteMount = { path: '/api/research/partnership-prospects', router: people };
