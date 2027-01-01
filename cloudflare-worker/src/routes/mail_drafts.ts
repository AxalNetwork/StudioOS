/**
 * D1341 (#3549, part 2 of #3547) — Eadwyn's email drafts, mounted at `/api/mail`.
 *
 *   GET    /context?person=<kind:id>[&project=]  the context pack: the person's record (selected) and the company's items
 *   POST   /blocks    { kind, ref?, project? }   one live update block, computed now; `{ block: null }` when there is none
 *   POST   /drafts    { person, intent, tone, length, refs[], blocks[], project?, estimate?, quote? }
 *   POST   /drafts/:uid/revise { instruction, base?: { subject, body }, project?, estimate?, quote? }
 *     D4666: `estimate: true` answers a signed `quote`; a run without a valid quote for the operation as it
 *     stands is 409 `estimate_required` with a fresh estimate, and starts no model call.
 *   PATCH  /drafts/:uid { to?, subject, body, expected_revision }   D4660: the member's edit of one version, no run, no charge
 *   GET    /drafts[?person=]   GET /drafts/:uid   DELETE /drafts/:uid   the member's own drafts only
 *   GET    /drafts/:uid/family   D9830 part 2: every version of the draft this one belongs to, without their text
 *
 * A draft is one `mail_draft` run (`services/aiRouter.ts`), held and settled in
 * AI tokens by the router like every rail run; `estimate: true` quotes the
 * same run first and runs nothing. A ref the member cannot read is 404 in the
 * same words as one that does not exist. A support session drafts nothing: an
 * email is the member's own words.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth, selectJwt } from '../auth';
import { quoteRun, type RunOptions } from '../services/aiRouter';
import { AI_SURFACE } from '../services/aiSurfaces';
import { computeBlock, isBlockKind } from '../services/mail/blocks';
import { contextPack, MailError, NOT_FOUND, parseRef, personRecord } from '../services/mail/contextPack';
import {
  blocksNow, deleteDraft, draftAsk, draftFamily, draftMessages, draftOf, listDrafts, MAX_TOKENS, parentAsk,
  projectParam, revisionInstruction, runDraft, saveDraftEdit, ticked, type DraftAsk, type Revision,
} from '../services/mail/drafts';
import type { Block } from '../services/mail/blocks';
import type { Pack, PackItem } from '../services/mail/contextPack';
import { railFor, refuseRun } from '../util/railContext';
import { checkQuote, operationFingerprint, signQuote } from '../services/mail/draftQuote';
import { refuse } from '../util/refusal';
import { caseOnly } from '../services/mail/profileRecords';

const mail = new Hono<{ Bindings: Env }>();
const PAGE = 'Email';
const OPTION = 'draft:email';

async function member(c: Context<{ Bindings: Env }>): Promise<User | Response> {
  let user: User;
  try { user = (await requireAuth(c)) as User; } catch { return c.json({ detail: 'Unauthorized' }, 401); }
  if ((await selectJwt(c))?.payload.impersonated_by) {
    return refuse(c, 403, { code: 'support_session_refused', message: 'A support session cannot draft a member’s email.' });
  }
  return user;
}

const body = async (c: Context<any>): Promise<Record<string, unknown>> => {
  const b = await c.req.json().catch(() => ({}));
  return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
};

function failure(c: Context<any>, e: unknown): Response {
  if (e instanceof MailError) return refuse(c, e.status, { code: e.code, message: e.sentence });
  return refuse(c, 503, { code: 'mail_unreadable', message: 'The records for this email could not be read. Try again.', raw: e });
}

function runOptions(c: Context<any>, user: User, pack: Pack, ask: DraftAsk, sources: PackItem[], blocks: Block[], revision: Revision | null): RunOptions {
  return {
    task: 'mail_draft', userId: Number(user.id), messages: draftMessages(pack, ask, sources, blocks, revision), maxTokens: MAX_TOKENS[ask.length],
    rail: railFor(c, { page: PAGE, option: OPTION }, pack.person.ref),
  };
}

/**
 * One press: the estimate, or the run, its draft stored with its sources and the router's charge.
 *
 * D4666: the estimate is of this exact operation and carries a signed quote. A run must bring that quote;
 * without a valid one for the operation as it stands now, nothing is reserved and no model is called, and the
 * answer is a fresh estimate to approve (`estimate_required`).
 */
async function press(c: Context<any>, user: User, b: Record<string, unknown>, parent: { uid: string; family: string | null; revision: Revision } | null) {
  const { ask, pack } = await draftAsk(c.env, user, b);
  const sources = ticked(pack, ask.refs);
  const blocks = await blocksNow(c.env, user, pack, ask);
  const opts = runOptions(c, user, pack, ask, sources, blocks, parent?.revision ?? null);
  const q = await quoteRun(c.env, { ...opts, surface: AI_SURFACE.mailDraft, rail: opts.rail });
  if (!q.ok) return refuseRun(c, { refusal: q.refusal, error: q.error }) ?? refuse(c, 503, { code: 'estimate_unreadable', message: 'The cost of this draft could not be worked out. Try again.' });
  const fingerprint = await operationFingerprint(opts);
  const fresh = async () => ({
    hold_microusd: q.hold_microusd, model: q.model, kind: parent ? 'revise' : 'draft',
    ...(await signQuote(c.env, { userId: Number(user.id), fingerprint, hold: q.hold_microusd, model: q.model })),
  });
  if (b.estimate === true) {
    return c.json({ estimate: await fresh(), sources: sources.map(({ ref, label, as_of, link }) => ({ ref, label, as_of, link })), blocks: blocks.map(({ kind, as_of, link }) => ({ kind, as_of, link })) });
  }
  const approved = await checkQuote(c.env, b.quote, { userId: Number(user.id), fingerprint, hold: q.hold_microusd, model: q.model });
  if (!approved.ok) {
    const message = approved.why === 'missing' ? 'Review the estimate for this draft, then press again.'
      : approved.why === 'expired' ? 'That estimate expired. Review the new one, then press again.'
      : 'This draft changed since you saw its estimate (its sources, text, settings, model or price). Review the new estimate, then press again.';
    return refuse(c, 409, { code: 'estimate_required', message, extra: { reason: approved.why, estimate: await fresh() } });
  }
  // D1343: the run and the store are `runDraft`'s, shared with the MCP tool `mail_draft`.
  const out = await runDraft(c.env, user, { ask, pack, sources, blocks, parent, rail: opts.rail, pinMicrousd: approved.quote.h });
  if (out.ok) return c.json({ draft: out.draft }, 201);
  if (out.refusal !== null) return refuseRun(c, { refusal: out.refusal, error: out.error }) ?? refuse(c, 503, { code: 'draft_unreadable', message: 'Eadwyn could not draft this email. Try again.' });
  return refuse(c, 503, { code: out.code, message: out.message });
}

mail.get('/context', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  try { return c.json(await contextPack(c.env, user, c.req.query('person'), projectParam(c.req.query('project')))); }
  catch (e) { return failure(c, e); }
});

mail.post('/blocks', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  try {
    const b = await body(c);
    if (!isBlockKind(b.kind)) return refuse(c, 400, { code: 'block_invalid', message: 'Choose an update block: KPIs, raise status, project progress, interview insights or the one-liner.' });
    // D1348 (#3555): an admin's email quotes the case they hold, never a venture's live block.
    if (caseOnly(user)) return refuse(c, 403, { code: 'case_only', message: 'An admin’s email quotes the case only.' });
    // The venture is the person's when a ref names one, else the one named.
    let projectId = projectParam(b.project);
    if (b.ref != null && b.ref !== '') {
      if (!parseRef(b.ref)) return refuse(c, 404, { code: 'not_found', message: NOT_FOUND });
      projectId = (await personRecord(c.env, user, b.ref)).person.project_id ?? projectId;
    }
    if (projectId == null) return refuse(c, 400, { code: 'project_required', message: 'Choose the company this update is about.' });
    const project = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?').bind(projectId).first<{ id: number; founder_id: number | null }>();
    return c.json({ block: project ? await computeBlock(c.env, user, b.kind, project) : null });
  } catch (e) { return failure(c, e); }
});

mail.post('/drafts', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  try { return await press(c, user, await body(c), null); } catch (e) { return failure(c, e); }
});

mail.post('/drafts/:uid/revise', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  try {
    const b = await body(c);
    const parent = await parentAsk(c.env, user, c.req.param('uid'));
    if (!parent) return refuse(c, 404, { code: 'not_found', message: 'Draft not found.' });
    // D4660: a revision starts from the member's saved edit of this version when there is one, else the generated text.
    // D4666: the text being revised is the editor's snapshot when the composer sends one, so the estimate and the
    // run name the same text; absent, it is that saved edit.
    const base = b.base && typeof b.base === 'object' && !Array.isArray(b.base) ? b.base as Record<string, unknown> : null;
    const snap = (v: unknown, max: number, fallback: string) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : fallback);
    const revision = {
      subject: base ? snap(base.subject, 200, parent.current.subject) : parent.current.subject,
      body: base ? snap(base.body, 8000, parent.current.body) : parent.current.body,
      instruction: revisionInstruction(b.instruction),
    };
    return await press(c, user, { ...parent.body, project: b.project, estimate: b.estimate, quote: b.quote }, { uid: parent.row.uid, family: parent.row.family ?? null, revision });
  } catch (e) { return failure(c, e); }
});

// D4660: the member's edit of one version, saved with no model run and no charge. Names the revision it read; 409 `stale_edit` otherwise.
mail.patch('/drafts/:uid', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  try {
    const b = await body(c);
    const out = await saveDraftEdit(c.env, user, c.req.param('uid'), { to: b.to, subject: b.subject, body: b.body, expected: b.expected_revision });
    if (out.ok) return c.json({ draft: out.draft });
    return refuse(c, out.status, { code: out.code, message: out.message, ...(out.current ? { extra: { draft: out.current } } : {}) });
  } catch (e) { return failure(c, e); }
});

mail.get('/drafts', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  const person = c.req.query('person');
  try { return c.json(await listDrafts(c.env, user, person && parseRef(person) ? person : null)); } catch (e) { return failure(c, e); }
});

mail.get('/drafts/:uid', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  try {
    const draft = await draftOf(c.env, user, c.req.param('uid'));
    return draft ? c.json({ draft }) : refuse(c, 404, { code: 'not_found', message: 'Draft not found.' });
  } catch (e) { return failure(c, e); }
});

// D9830 part 2: every version of the draft this one belongs to, read again before a delete of the whole draft.
mail.get('/drafts/:uid/family', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  try {
    const family = await draftFamily(c.env, user, c.req.param('uid'));
    return family ? c.json(family) : refuse(c, 404, { code: 'not_found', message: 'Draft not found.' });
  } catch (e) { return failure(c, e); }
});

mail.delete('/drafts/:uid', async (c) => {
  const user = await member(c);
  if (user instanceof Response) return user;
  try {
    return await deleteDraft(c.env, user, c.req.param('uid')) ? c.json({ ok: true }) : refuse(c, 404, { code: 'not_found', message: 'Draft not found.' });
  } catch (e) { return failure(c, e); }
});

export default mail;
