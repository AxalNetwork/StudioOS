/**
 * D7846 (#7846): partnership prospects — a member keeps a Research › Companies company as a prospective partner.
 *
 *   POST  /api/research/partnership-prospects              create from a directory uid (a second create returns the first)
 *   GET   /api/research/partnership-prospects              the caller's own, paged
 *   GET   /api/research/partnership-prospects/vocabulary   objectives and partnership states, with labels
 *   GET   /api/research/partnership-prospects/export       CSV through the formula-safe helper (D7811)
 *   GET   /api/research/partnership-prospects/:uid         detail: the company's current state, partner-discovery
 *                                                          completeness (#7828) and the overlap line
 *   PATCH /api/research/partnership-prospects/:uid         update under a version check
 *   POST  /api/research/partnership-prospects/:uid/close   close
 *
 * Every route checks the Companies rule (#7824) before anything is read, so a refused account learns nothing.
 * Every prospect read is scoped to its owner: another account's prospect, an admin's included, is not found
 * (Q1 option A). A support session reads what the member reads and writes nothing. No route writes a `network_*`
 * table, sends a message or fetches a link.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth, selectJwt } from '../auth';
import { admitsCompanies, refuseCompanies } from '../services/researchCompanyReadAccess';
import { readCompanyByUid } from '../services/researchCompanyRead';
import { companyCompleteness, readCompanyFactRows } from '../services/researchCompanyFacts';
import { canAccessProject } from '../services/projectAccess';
import { csvResponse, stamp, toSafeCsv } from '../services/csv';
import {
  EXPORT_HEADER,
  OBJECTIVE_LABELS,
  PARTNERSHIP_STATE_LABELS,
  PROSPECT_LIMITS,
  PROSPECT_OBJECTIVES,
  ProspectInputError,
  SETTABLE_PARTNERSHIP_STATES,
  companyStateOf,
  createProspect,
  exportCells,
  listOwn,
  parseCreate,
  parseList,
  parsePatch,
  parseVersion,
  present,
  readCompanyStates,
  readExportRows,
  readLinks,
  readOverlap,
  readOwn,
  readVenture,
  updateProspect,
} from '../services/researchPartnershipProspects';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

type C = Context<{ Bindings: Env }>;
const prospects = new Hono<{ Bindings: Env }>();

const notFound = (c: C) => c.json({ detail: 'Not found' }, 404);
const unreadable = (c: C, error: unknown) =>
  refuse(c, 503, { code: 'partnership_prospects_unreadable', message: 'Partnership prospects could not be read. Please retry.', raw: error });
const unwritable = (c: C, error: unknown) =>
  refuse(c, 503, { code: 'partnership_prospects_unwritable', message: 'The partnership prospect could not be saved. Please retry.', raw: error });
const inputRefusal = (c: C, e: ProspectInputError) => refuse(c, e.status, { code: e.code, message: e.sentence });

/** A record the directory serves in full; a withdrawn or excluded record reads as only its review (#7819). */
const served = (row: unknown): row is Record<string, any> =>
  !!row && typeof row === 'object' && typeof (row as any).name === 'string' && 'id' in (row as object);

/** The Companies rule first; then, for a write, no support session. */
async function admit(c: C, opts: { write?: boolean } = {}) {
  const user = await requireAuth(c);
  if (!admitsCompanies(user)) return { response: refuseCompanies(c) };
  if (opts.write && (await selectJwt(c))?.payload?.impersonated_by)
    return {
      response: refuse(c, 403, {
        code: 'support_session_refused',
        message: 'A support session can read partnership prospects but cannot change them.',
      }),
    };
  return { user };
}

async function body(c: C): Promise<unknown> {
  const raw = await c.req.text();
  if (raw.length > PROSPECT_LIMITS.body) throw new ProspectInputError('body_too_large', 'The request is too large.', 413);
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new ProspectInputError('invalid_body', 'The request body must be JSON.');
  }
}

prospects.get('/vocabulary', async (c) => {
  const got = await admit(c);
  if ('response' in got) return got.response;
  return c.json({
    objectives: PROSPECT_OBJECTIVES.map((key) => ({ key, label: OBJECTIVE_LABELS[key] })),
    partnership_states: SETTABLE_PARTNERSHIP_STATES.map((key) => ({ key, label: PARTNERSHIP_STATE_LABELS[key] })),
    not_available: [{ key: 'authorized_overlap', label: PARTNERSHIP_STATE_LABELS.authorized_overlap, reason: 'Needs private account mapping, which is not available.' }],
    limits: { links: PROSPECT_LIMITS.links, page_max: PROSPECT_LIMITS.pageMax, export_cap: PROSPECT_LIMITS.exportCap },
  });
});

prospects.post('/', async (c) => {
  const got = await admit(c, { write: true });
  if ('response' in got) return got.response;
  const user = got.user;
  let input;
  try {
    input = parseCreate(await body(c));
  } catch (e) {
    if (e instanceof ProspectInputError) return inputRefusal(c, e);
    throw e;
  }
  let company;
  try {
    company = await readCompanyByUid(c.env, input.company_uid);
  } catch (error) {
    return unreadable(c, error);
  }
  // Absent, withdrawn and excluded give the one answer: a record not served to the caller does not exist for them.
  if (!served(company)) return notFound(c);
  if (input.venture_id !== null) {
    let venture;
    try {
      venture = await readVenture(c.env, input.venture_id);
    } catch (error) {
      return unreadable(c, error);
    }
    if (!venture || !(await canAccessProject(c.env, user, venture, { write: true })))
      return refuse(c, 404, { code: 'venture_not_found', message: 'That venture is not one you can write to.' });
  }
  try {
    const { created, row } = await createProspect(c.env, user.id, input, String((company as Record<string, any>).name));
    const [links, states] = await Promise.all([readLinks(c.env, row), readCompanyStates(c.env, [row.company_uid])]);
    return c.json({ created, prospect: present(row, links, user.id, states.get(row.company_uid)) }, created ? 201 : 200);
  } catch (error) {
    return unwritable(c, error);
  }
});

prospects.get('/', async (c) => {
  const got = await admit(c);
  if ('response' in got) return got.response;
  let q;
  try {
    q = parseList(c.req.query());
  } catch (e) {
    if (e instanceof ProspectInputError) return inputRefusal(c, e);
    throw e;
  }
  try {
    const { rows, total } = await listOwn(c.env, got.user.id, q);
    const states = await readCompanyStates(c.env, rows.map((r) => r.company_uid));
    const items = await Promise.all(rows.map(async (r) => present(r, await readLinks(c.env, r), got.user.id, states.get(r.company_uid))));
    return c.json({ items, total, limit: q.limit, offset: q.offset, next_offset: q.offset + rows.length < total ? q.offset + rows.length : null });
  } catch (error) {
    return unreadable(c, error);
  }
});

prospects.get('/export', async (c) => {
  const got = await admit(c);
  if ('response' in got) return got.response;
  let read;
  try {
    read = await readExportRows(c.env, got.user.id);
  } catch (error) {
    return unreadable(c, error);
  }
  // D7811: past its cap the export is refused and no file is produced, never a short file.
  if (read.over)
    return refuse(c, 413, {
      code: 'export_too_large',
      message: `You keep more than ${PROSPECT_LIMITS.exportCap} partnership prospects; the export holds at most ${PROSPECT_LIMITS.exportCap}.`,
    });
  const states = await readCompanyStates(c.env, read.rows.map((r) => r.company_uid));
  const csv = toSafeCsv(EXPORT_HEADER, read.rows.map((r) => exportCells(r, got.user.id, states.get(r.company_uid))));
  return csvResponse(csv, `partnership-prospects-${stamp()}.csv`);
});

prospects.get('/:uid', async (c) => {
  const got = await admit(c);
  if ('response' in got) return got.response;
  const user = got.user;
  let row;
  try {
    row = await readOwn(c.env, user.id, c.req.param('uid'));
  } catch (error) {
    return unreadable(c, error);
  }
  if (!row) return notFound(c);
  let links;
  let company;
  try {
    [links, company] = await Promise.all([readLinks(c.env, row), readCompanyByUid(c.env, row.company_uid)]);
  } catch (error) {
    return unreadable(c, error);
  }
  const isServed = served(company);
  const full = company as Record<string, any> | null;
  const state = companyStateOf(
    company
      ? {
          served_uid: isServed ? full?.uid : null,
          current_name: isServed ? full?.name : null,
          review_status: isServed ? full?.review_status : null,
          saved_status: isServed ? null : full?.review_status,
        }
      : undefined,
  );
  let partnerDiscovery: Record<string, unknown>;
  let overlap;
  if (isServed) {
    try {
      const facts = await readCompanyFactRows(c.env, row.company_uid);
      const job = companyCompleteness(company as Record<string, any>, facts).jobs.partner_discovery;
      partnerDiscovery = {
        state: 'read',
        label: job.label,
        status: job.status,
        status_label: job.status_label,
        supported: job.fields.filter((f: any) => f.status === 'supported').map((f: any) => ({ field: f.field, label: f.label })),
        unknown: job.fields.filter((f: any) => f.status !== 'supported').map((f: any) => ({ field: f.field, label: f.label, status_label: f.status_label })),
      };
    } catch {
      partnerDiscovery = { state: 'unreadable', label: 'Partner discovery', status_label: 'Could not be read' };
    }
    overlap = await readOverlap(c.env, user.id, { uid: row.company_uid, website: (company as any).website });
  } else {
    partnerDiscovery = { state: 'not_available', label: 'Partner discovery', status_label: `Not available: the company is ${state.label.toLowerCase()}` };
    overlap = { state: 'unknown', label: 'Overlap with your analyses is unknown', reason: `The company is ${state.label.toLowerCase()}.`, matches: [] };
  }
  return c.json({ prospect: present(row, links, user.id, state), partner_discovery: partnerDiscovery, overlap });
});

async function ownForWrite(c: C, userId: number) {
  try {
    return { row: await readOwn(c.env, userId, c.req.param('uid') || '') };
  } catch (error) {
    return { response: unreadable(c, error) };
  }
}

async function applyUpdate(c: C, user: { id: number }, patchBody: unknown) {
  const own = await ownForWrite(c, user.id);
  if ('response' in own) return own.response;
  if (!own.row) return notFound(c);
  let outcome;
  try {
    outcome = await updateProspect(c.env, user.id, own.row, parsePatch(patchBody));
  } catch (e) {
    if (e instanceof ProspectInputError) return inputRefusal(c, e);
    return unwritable(c, e);
  }
  const current = outcome.ok ? outcome.row : outcome.current;
  if (!current) return notFound(c);
  const [links, states] = await Promise.all([readLinks(c.env, current), readCompanyStates(c.env, [current.company_uid])]);
  const prospect = present(current, links, user.id, states.get(current.company_uid));
  if (!outcome.ok)
    return c.json(
      {
        error: 'version_stale',
        detail: 'This partnership prospect changed since you read it. The current record is returned; apply your change to it.',
        prospect,
      },
      409,
    );
  return c.json({ prospect });
}

prospects.patch('/:uid', async (c) => {
  const got = await admit(c, { write: true });
  if ('response' in got) return got.response;
  let patchBody;
  try {
    patchBody = await body(c);
  } catch (e) {
    if (e instanceof ProspectInputError) return inputRefusal(c, e);
    throw e;
  }
  return applyUpdate(c, got.user, patchBody);
});

prospects.post('/:uid/close', async (c) => {
  const got = await admit(c, { write: true });
  if ('response' in got) return got.response;
  let raw;
  try {
    raw = (await body(c)) as Record<string, unknown>;
    parseVersion(raw && typeof raw === 'object' ? raw : {});
  } catch (e) {
    if (e instanceof ProspectInputError) return inputRefusal(c, e);
    throw e;
  }
  return applyUpdate(c, got.user, { version: raw.version, status: 'closed' });
});

export default prospects;
export const mount: RouteMount = { path: '/api/research/partnership-prospects', router: prospects };
