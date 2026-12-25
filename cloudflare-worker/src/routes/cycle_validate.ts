import { verdictEvidenceState } from '../services/verdict';
/**
 * D659 — `/api/cycles/validate`: the Validate cycle's shared read (#1469's
 * contract) and the manual writes for the records migration 440 added.
 *
 *   GET /overview?project=:pid
 *     → { cycle, question, figures: [Figure ×4], cards: [Card ×6, ×7 with Verdict], focus, meter, index }
 *       (D685 §5.12, D692: the phone's focus, the interviews meter and the
 *       index rows, in the shape all four cycles share (services/cycleFocus.ts);
 *       PUT /interviews-target sets the meter's monthly target)
 *       `can_write` (#5999): whether this viewer may write (`canWrite`, the gate
 *       PUT /interviews-target uses), so the page offers "Set a target" only then
 *       `objective` (D5997, #5997): "Trying to learn:", the venture's validation
 *       objective, `{ state: 'ok', text, updated_at, updated_by_name, restate }`
 *       or `{ state: 'unavailable', reason }` (`services/validateObjective.ts`);
 *       PUT /objective { value } writes, changes or clears it (null or empty)
 *   GET /modules/:slug?project=:pid&q=&filter=&sort=&page=
 *     → { module, card: Card, records: { cols, rows, total, page, page_size, filters, sorts, linkable }, parts }
 *       (D690 decisions 10 and 16: the canvas's filters and sorts, and `parts`,
 *       what the bottom sections draw, each part under its own store's gate)
 *       `parts.suggestions` (D757 §2.7, #1925): a writer's pending interview
 *       suggestions for this module, each linked to its line on the session page
 *       `parts.from_google` (D1092, #2957): on Customer research, Demand
 *       signals and Experiments, the viewer's own Google files, what landed
 *       and what waits (`services/google/validateFeeds.ts`)
 *
 *   From Google (D1092): the member's own Workspace connection, the venture
 *   in the query, gated as `routes/google_workspace.ts` gates (founders and
 *   their team, never an admin or a support session).
 *   POST   /google/sync                     land the chosen Docs and Forms
 *   POST   /google/forms/:uid/preview       { mapping? } GW5's count; stores nothing
 *   POST   /google/proposals/:id/accept     { hypothesis_id, direction?, strength? }
 *   POST   /google/proposals/:id/dismiss
 *   DELETE /google/facts/:id                a landed signal or session; stays deleted
 *
 * The reads are `services/cycleValidate.ts`; the shapes and the five states
 * are `services/cycleCards.ts`. Every write below calls the one writer in
 * `services/validateWriters.ts` that the interview accept path (#1471) calls
 * too, and every writer records its actor.
 *
 * WHO. Reading is the founder board's audience — the venture's own (an
 * admitted Lab member on their own project included), admins and partners —
 * because every card is derived from the interviews those people may already
 * read (`canReadBoard`). Writing is the venture's own or an admin's
 * (`canWrite`). An investor reaches nothing here. The Verdict card and the
 * Verdict module read check `canReadDecision` too (D693), so partners get
 * neither.
 */
import { Hono } from 'hono';
import { lovableHandler } from '../services/lovable/launch';
import { hasRecords } from '../services/records';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { canReadBoard, canReadDecision, canWrite, ownsVenture, type ProjectRef } from './_founder_validate_helpers';
import { focusOf, indexOf, meterOf } from '../services/validateFocus';
import { currentMarketFigures, type MarketFigureRow } from '../services/marketFigures';
import { part } from '../services/cycleFocus';
import {
  CYCLE, QUESTION, MODULES, CARD_FOR, readWaitlistBar, RECORDS_FOR, figures, cards, recordQuery, loadMarketReadiness,
  compareSegments, COMPARE_MIN, COMPARE_MAX,
  type Ctx, type ModuleSlug,
} from '../services/cycleValidate';
import {
  WriterError, writeSegment, assignInterviewSegment, setInterviewStage, writeDemandSignal,
  setDemandSignalStatus, setWaitlistTarget, setInterviewsTarget, setValidationObjective, writeCompetitorMention, setMarketMark, addMarketSource,
  removeMarketSource, setHypothesisPlan, setEvidenceStrength,
  writeTheme, updateTheme, deleteTheme, updateSegment, addCompetitor, updateCompetitor, updateDemandSignal,
  createHypothesis, updateHypothesis, setPrimarySegment,
} from '../services/validateWriters';
import { hypothesisVersions } from '../services/hypothesisVersions';
import { ownedRow } from '../services/records/owned';
import { moduleSuggestions } from '../services/interviewSuggestions';
import type { Store } from '../services/records/types';
import { context as workspaceContext, member as workspaceMember } from './google_workspace';
import { WorkspaceError } from '../services/google/workspace';
import { IntakeError } from '../services/interviewIntake';
import { logCycleWriteStatement } from '../services/cycleActivity';
import { overviewParts } from '../services/validateOverviewParts';
import { admitsCompanies, refuseCompanies } from '../services/researchCompanyReadAccess';
import { objectiveOf } from '../services/validateObjective';
import {
  MODULE_SLUG, acceptEvidenceProposal, deleteValidateFact, dismissProposal, previewFormMapping, syncValidateFromGoogle,
  validateFromGoogle, type ValidateGoogleModule,
} from '../services/google/validateFeeds';

const cycleValidate = new Hono<{ Bindings: Env }>();

const today = () => new Date().toISOString().slice(0, 10);

/** The project in `?project=`, and the caller, or the Response that refuses them. */
async function scope(c: any, gate: (p: ProjectRef, u: User) => boolean): Promise<{ user: User; projectId: number; project: ProjectRef } | Response> {
  let user: User;
  try {
    user = (await requireAuth(c)) as User;
  } catch {
    return c.json({ detail: 'Unauthorized' }, 401);
  }
  const raw = String(c.req.query('project') ?? '');
  if (!/^[1-9][0-9]{0,9}$/.test(raw)) return c.json({ detail: 'project is required' }, 400);
  const projectId = Number(raw);
  const project = (await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL')
    .bind(projectId).first()) as ProjectRef | null;
  if (!project) return c.json({ detail: 'Project not found' }, 404);
  if (!gate(project, user)) return c.json({ detail: 'Forbidden' }, 403);
  return { user, projectId, project };
}

const ctxOf = (c: any, projectId: number): Ctx => ({ env: c.env, projectId, today: today() });

/** A writer's refusal as its own status; anything else is a 500 that says so. */
function writeFailed(c: any, e: unknown) {
  if (e instanceof WriterError) return c.json({ detail: e.sentence }, e.status as any);
  console.error('[cycle_validate] write failed:', (e as Error)?.message);
  return c.json({ detail: 'The write failed' }, 500);
}

const idParam = (v: string | undefined): number | null => (/^[1-9][0-9]{0,9}$/.test(String(v ?? '')) ? Number(v) : null);

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

cycleValidate.get('/overview', async (c) => {
  const s = await scope(c, canReadBoard);
  if (s instanceof Response) return s;
  const ctx = { ...ctxOf(c, s.projectId), canWrite: canWrite(s.project, s.user) };
  const decisions = canReadDecision(s.project, s.user);
  // #5999: the viewer's write gate, the very check every writer below passes to `scope`
  // (PUT /interviews-target among them), so "Set a target" is drawn only where a save is allowed.
  const writer = canWrite(s.project, s.user);
  const [figs, cs] = await Promise.all([figures(ctx), cards(ctx, { decisions })]);
  // D685 §5.12, D692 — the phone's focus, meter and index rows. Each fails on
  // its own: an unreadable part is null, never a figure it did not read. The
  // focus reads the meter's count, so the two never disagree.
  const meter = await part('meter', () => meterOf(c.env, s.projectId, figs));
  const [focus, index] = await Promise.all([
    // D4589 (#4589): the shared next-action policy; Plan the build only for the venture's founder (D1069).
    part('focus', () => focusOf(c.env, s.projectId, writer, cs, figs, meter,
      { canReadDecision: decisions, ownsVenture: ownsVenture(s.project, s.user) })),
    part('index', () => indexOf(c.env, s.project, s.user, figs, cs)),
  ]);
  // D5996 (#5996): V2's evidence, needs attention, hypotheses and recent changes, additive, each failing alone.
  // D5997 (#5997): beside them "Trying to learn:" (V1), with V11's after-Pivot restate flag for a writer who reads decisions.
  const [v2, objective] = await Promise.all([
    overviewParts(c.env, s.projectId, writer),
    objectiveOf(c.env, s.projectId, { writer, decisions }),
  ]);
  // D693 decision 7: whether this viewer may see decisions, so the page can
  // drop the Verdict tab for a partner instead of drawing a read that fails.
  return c.json({
    cycle: CYCLE, question: QUESTION, figures: figs, cards: cs, focus, meter, index,
    can_read_decisions: decisions, can_write: writer, objective, ...v2,
  });
});

cycleValidate.get('/modules/:slug', async (c) => {
  const slug = c.req.param('slug') as ModuleSlug;
  const mod = MODULES.find((m) => m.slug === slug);
  if (!mod) return c.json({ detail: 'No such module', modules: MODULES.map((m) => m.slug) }, 404);
  const s = await scope(c, canReadBoard);
  if (s instanceof Response) return s;
  // D693 decision 7: decisions never reach anyone `canReadDecision` refuses,
  // so the Verdict read is refused before anything is read.
  if (slug === 'verdict' && !canReadDecision(s.project, s.user)) {
    return c.json({ detail: 'Partners do not see decisions.' }, 403);
  }
  // D690 decision 16: the viewer's write gate, which `parts.can_write`,
  // `parts.themes` and the Quotes rule read.
  const writer = canWrite(s.project, s.user);
  const ctx: Ctx = { ...ctxOf(c, s.projectId), canWrite: writer };
  const rq = recordQuery({ q: c.req.query('q'), filter: c.req.query('filter'), sort: c.req.query('sort'), page: c.req.query('page') });
  const card = await CARD_FOR[slug](ctx);
  // The records fail on their own too: a table that cannot be read says so
  // beside a card that could, and its parts go with it.
  let records: Record<string, unknown>;
  let parts: Record<string, unknown> = {};
  try {
    const { parts: p, ...rest } = await RECORDS_FOR[slug](ctx, rq);
    records = rest;
    parts = p ?? {};
  } catch (e) {
    console.warn('[cycle_validate] records unreadable:', slug, (e as Error)?.message);
    records = { state: 'unreadable', reason: `${mod.name} records could not be read`, cols: [], rows: [], total: null, page: rq.page, page_size: null };
  }
  // D757 §2.7 (#1925): the module's pending interview suggestions, for
  // writers only; a reader gets no `suggestions` key at all. Unreadable is
  // null, never an empty list.
  if (writer) {
    try {
      parts = { ...parts, suggestions: await moduleSuggestions(c.env, s.projectId, slug) };
    } catch (e) {
      console.warn('[cycle_validate] suggestions unreadable:', slug, (e as Error)?.message);
      parts = { ...parts, suggestions: null };
    }
  }
  if (slug === 'verdict') parts = { ...parts, evidence_state: await verdictEvidenceState(ctx) };
  const google = GOOGLE_MODULE[slug];
  if (google) parts = { ...parts, from_google: await googlePart(c, s.user, s.projectId, google) };
  if (slug === 'demand-signals') {
    const series = card.series as { bar?: number | null } | null;
    try {
      const bar = series ? series.bar ?? null : await readWaitlistBar(ctx);
      parts = { ...parts, waitlist_bar: bar, waitlist_bar_unreadable: false };
    } catch {
      parts = { ...parts, waitlist_bar: null, waitlist_bar_unreadable: true };
    }
  }
  if (slug === 'demand-signals' && writer) {
    const linked = await c.env.DB.prepare(
      `SELECT 1 AS connected FROM lovable_app_links
       WHERE project_id = ? AND module = 'experiments' AND last_status = 'live' LIMIT 1`
    ).bind(s.projectId).first<{ connected: number }>().catch(() => null);
    parts = { ...parts, lovable_connected: linked?.connected === 1 };
  }
  return c.json({ module: { slug: mod.slug, name: mod.name, records_title: (mod as { records_title?: string }).records_title ?? null }, card,
    records: { ...records, linkable: hasRecords('validate') }, parts: { can_write: writer, ...parts },
    // D693 decision 7: every Validate module read says so too.
    can_read_decisions: canReadDecision(s.project, s.user) });
});

// ---------------------------------------------------------------------------
// From Google (D1092, #2957)
// ---------------------------------------------------------------------------

const GOOGLE_MODULE: Partial<Record<ModuleSlug, ValidateGoogleModule>> = Object.freeze({
  'customer-research': 'customer_research', 'demand-signals': 'demand_signals', experiments: 'experiments',
});
const GOOGLE_STATES: Record<string, { state: string; reason: string; href?: string }> = Object.freeze({
  project_not_available: { state: 'team_only', reason: 'Only the venture’s founders choose and sync Google files.' },
  support_session_refused: { state: 'team_only', reason: 'A support session cannot read a member’s Google files.' },
  company_not_enabled: { state: 'not_connected', reason: 'Google files are not allowed for this venture yet.', href: '/account/connectors/google_workspace' },
});

/** The viewer's own From Google section. One failed read is this part only, never the page. */
async function googlePart(c: any, user: User, projectId: number, module: ValidateGoogleModule) {
  try {
    await workspaceMember(c);
    const { integration } = await workspaceContext(c, user, projectId);
    return await validateFromGoogle(c.env, { userId: Number(user.id), projectId, integrationId: Number(integration.id) }, module);
  } catch (e) {
    if (e instanceof WorkspaceError && GOOGLE_STATES[e.code]) return GOOGLE_STATES[e.code];
    console.warn('[cycle_validate] from google unreadable:', module, e instanceof WorkspaceError ? e.code : (e as Error)?.name);
    return { state: 'unreadable', reason: 'Unreadable: the Google files could not be read. The rest of this page is current.' };
  }
}

/** A From Google write: the member, their venture and connection, and each refusal as its own code. */
function googleWrite(handler: (c: any, g: { user: User; projectId: number; integrationId: number }) => Promise<Response>) {
  return async (c: any) => {
    try {
      const user = await workspaceMember(c);
      const { project, integration } = await workspaceContext(c, user, c.req.query('project'));
      return await handler(c, { user, projectId: Number(project.id), integrationId: Number(integration.id) });
    } catch (e) {
      if (e instanceof Error && e.message === 'Unauthorized') return c.json({ detail: 'Unauthorized' }, 401);
      if (e instanceof Error && e.message === 'Forbidden') return c.json({ detail: 'Forbidden' }, 403);
      if (e instanceof WorkspaceError) return c.json({ error: e.code }, e.status);
      if (e instanceof IntakeError) return c.json({ error: e.code }, e.status);
      return writeFailed(c, e);
    }
  };
}
const GOOGLE_DECIDED: Record<string, [string, number, string]> = Object.freeze({
  not_found: ['proposal_not_found', 404, 'That proposal is not on this venture.'],
  decided: ['proposal_decided', 409, 'That proposal was already decided.'],
  not_confirmed: ['signal_not_confirmed', 409, 'Confirm the signal on Demand signals before using it as evidence.'],
});
const decidedOr = (c: any, out: string) => {
  const [error, status, detail] = GOOGLE_DECIDED[out];
  return c.json({ error, detail }, status);
};

cycleValidate.post('/google/sync', googleWrite(async (c, g) => {
  const counts = await syncValidateFromGoogle(c.env, Number(g.user.id), g.projectId, g.integrationId);
  // Counts only: never a file name, an answer or a person.
  const logs = ([
    ['customer-research', counts.imported, 'Interview notes synced from Google Docs'],
    ['demand-signals', counts.proposed_signals, `${counts.proposed_signals} signals to confirm from Google Forms`],
    ['experiments', counts.offered_evidence, `${counts.offered_evidence} confirmed signals offered as evidence`],
  ] as const).filter(([, n]) => n > 0).map(([module, , summary]) => logCycleWriteStatement(c.env, {
    projectId: g.projectId, userId: Number(g.user.id), cycle: 'validate', module, entityId: null, action: 'google_synced', summary,
  }));
  if (logs.length) await c.env.DB.batch(logs);
  return c.json({ ok: true, counts });
}));

cycleValidate.post('/google/forms/:uid/preview', googleWrite(async (c, g) => {
  const file = await c.env.DB.prepare("SELECT * FROM google_workspace_files WHERE uid = ? AND integration_id = ? AND user_id = ? AND project_id = ? AND status <> 'stopped'")
    .bind(String(c.req.param('uid')), g.integrationId, Number(g.user.id), g.projectId).first();
  if (!file) throw new WorkspaceError('file_not_found', 404);
  const b = await body(c);
  return c.json(await previewFormMapping(c.env, Number(g.user.id), file, b.mapping ?? null));
}));

cycleValidate.post('/google/proposals/:id/accept', googleWrite(async (c, g) => {
  const id = idParam(c.req.param('id'));
  if (id == null) return decidedOr(c, 'not_found');
  const b = await body(c);
  const out = await acceptEvidenceProposal(c.env, { userId: Number(g.user.id), projectId: g.projectId, integrationId: g.integrationId }, id,
    { hypothesis_id: b.hypothesis_id, direction: b.direction, strength: b.strength });
  if (out !== 'ok') return decidedOr(c, out);
  return c.json({ ok: true, id, state: 'accepted' });
}));

cycleValidate.post('/google/proposals/:id/dismiss', googleWrite(async (c, g) => {
  const id = idParam(c.req.param('id'));
  if (id == null) return decidedOr(c, 'not_found');
  const out = await dismissProposal(c.env, { userId: Number(g.user.id), projectId: g.projectId, integrationId: g.integrationId }, id);
  if (out !== 'ok') return decidedOr(c, out);
  await logCycleWriteStatement(c.env, { projectId: g.projectId, userId: Number(g.user.id), cycle: 'validate', module: 'experiments', entityId: id, action: 'google_proposal_dismissed', summary: 'Google evidence offer dismissed' }).run();
  return c.json({ ok: true, id, state: 'dismissed' });
}));

cycleValidate.delete('/google/facts/:id', googleWrite(async (c, g) => {
  const id = idParam(c.req.param('id'));
  const module = id == null ? null : await deleteValidateFact(c.env, { userId: Number(g.user.id), projectId: g.projectId, integrationId: g.integrationId }, id);
  if (!module) return c.json({ error: 'fact_not_found', detail: 'That Google fact is not on this venture.' }, 404);
  return c.json({ ok: true, id, module: MODULE_SLUG[module] });
}));

/**
 * D6007 (#6007, V24): Compare segments, two to four of the venture's active segments side by side
 * (`?ids=1,2,3`, in the order asked). Read by anyone who reads the module; nothing is written.
 */
cycleValidate.get('/segments/compare', async (c) => {
  const s = await scope(c, canReadBoard);
  if (s instanceof Response) return s;
  const raw = String(c.req.query('ids') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const ids = raw.map((x) => idParam(x));
  if (ids.some((x) => x == null)) return c.json({ detail: 'ids must be segment ids, separated by commas' }, 400);
  const unique = [...new Set(ids as number[])];
  if (unique.length < COMPARE_MIN || unique.length > COMPARE_MAX) {
    return c.json({ detail: `Compare takes ${COMPARE_MIN} to ${COMPARE_MAX} segments` }, 400);
  }
  try {
    const out = await compareSegments(ctxOf(c, s.projectId), unique);
    return c.json({ ...out, can_write: canWrite(s.project, s.user) });
  } catch (e) {
    console.warn('[cycle_validate] segment compare unreadable:', (e as Error)?.message);
    return c.json({ detail: 'The segments could not be read' }, 503);
  }
});

/** D6007 (#6007, V23, V24): set or clear the venture's primary ICP (`{ primary: true | false }`); one per venture. */
cycleValidate.put('/segments/:id/primary', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = await ownedParam(c, 'customer_segments', c.req.param('id'), s.projectId, 'Segment');
  if (id instanceof Response) return id;
  const b = await body(c);
  try {
    return c.json(await setPrimarySegment(c.env, { projectId: s.projectId, userId: Number(s.user.id), segmentId: Number(id), primary: b.primary }));
  } catch (e) { return writeFailed(c, e); }
});

/** The Lab market page's three stored checks. */
cycleValidate.get('/market-readiness', async (c) => {
  const s = await scope(c, canReadBoard);
  if (s instanceof Response) return s;
  try {
    // D6011 (#6011): `figures` is each current figure's method and named source, so the sizing page keeps them.
    const [readiness, { current }] = await Promise.all([loadMarketReadiness(ctxOf(c, s.projectId)), currentMarketFigures(c.env, s.projectId)]);
    const figure = (r: MarketFigureRow | null) => (r ? { method: r.method, market_source_id: r.market_source_id, set_at: r.set_at } : null);
    return c.json({ ...readiness, figures: { tam: figure(current.tam), sam: figure(current.sam), som: figure(current.som) } });
  } catch (e) {
    console.warn('[cycle_validate] market readiness unreadable:', (e as Error)?.message);
    return c.json({ detail: 'Market readiness could not be read' }, 503);
  }
});

// ---------------------------------------------------------------------------
// Writes — each through its one writer
// ---------------------------------------------------------------------------

const body = async (c: any): Promise<Record<string, unknown>> => {
  const b = await c.req.json().catch(() => ({}));
  return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
};

cycleValidate.post('/segments', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    // D690 (#1692) — New segment's five steps, its value source and Score against.
    const out = await writeSegment(c.env, {
      projectId: s.projectId, userId: Number(s.user.id), name: b.name, description: b.description, source: 'manual',
      who_they_are: b.who_they_are, context: b.context, job_to_be_done: b.job_to_be_done, urgency: b.urgency,
      value_promised: b.value_promised, value_source: b.value_source, score_since: b.score_since,
    });
    return c.json(out, out.created ? 201 : 200);
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.put('/interviews/:id/segment', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = idParam(c.req.param('id'));
  if (id == null) return c.json({ detail: 'Invalid interview id' }, 400);
  const b = await body(c);
  const seg = b.segment_id == null || b.segment_id === '' ? null : idParam(String(b.segment_id));
  if (b.segment_id != null && b.segment_id !== '' && seg == null) return c.json({ detail: 'Invalid segment id' }, 400);
  try {
    await assignInterviewSegment(c.env, { projectId: s.projectId, userId: Number(s.user.id), interviewId: id, segmentId: seg });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.put('/interviews/:id/stage', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = idParam(c.req.param('id'));
  if (id == null) return c.json({ detail: 'Invalid interview id' }, 400);
  const b = await body(c);
  try {
    await setInterviewStage(c.env, { projectId: s.projectId, userId: Number(s.user.id), interviewId: id, stage: b.stage, at: b.at });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.post('/demand-signals', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    // A signal typed into the form is the founder's own: `manual`, confirmed
    // unless they say "To confirm". D690 (#1692): the writer refuses an amount
    // on a need-to-have mention or a waitlist sign-up.
    const out = await writeDemandSignal(c.env, { ...b, kind: b.kind, projectId: s.projectId, userId: Number(s.user.id), source_kind: 'manual' });
    return c.json(out, 201);
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.put('/demand-signals/:id/status', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = idParam(c.req.param('id'));
  if (id == null) return c.json({ detail: 'Invalid signal id' }, 400);
  const b = await body(c);
  try {
    await setDemandSignalStatus(c.env, { projectId: s.projectId, userId: Number(s.user.id), signalId: id, status: b.status });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.put('/waitlist-target', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    await setWaitlistTarget(c.env, { projectId: s.projectId, userId: Number(s.user.id), value: b.value });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

// D685 §5.12 — the monthly interviews target the meter reads; null clears it.
cycleValidate.put('/interviews-target', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    await setInterviewsTarget(c.env, { projectId: s.projectId, userId: Number(s.user.id), value: b.value });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

// D5997 (#5997) — the validation objective ("Trying to learn:"); null or empty clears it.
cycleValidate.put('/objective', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    const out = await setValidationObjective(c.env, { projectId: s.projectId, userId: Number(s.user.id), value: b.value });
    return c.json({ ok: true, ...out });
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.post('/competitor-mentions', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    const out = await writeCompetitorMention(c.env, { ...b, name: b.name, projectId: s.projectId, userId: Number(s.user.id), source_kind: b.source_kind === 'web' ? 'web' : 'manual' });
    return c.json(out, 201);
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.put('/market-marks/:item', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  if (typeof b.done !== 'boolean') return c.json({ detail: 'done must be true or false' }, 400);
  try {
    await setMarketMark(c.env, { projectId: s.projectId, userId: Number(s.user.id), item: c.req.param('item'), done: b.done });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.post('/market-sources', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    return c.json(await addMarketSource(c.env, { projectId: s.projectId, userId: Number(s.user.id), title: b.title, url: b.url, kind: b.kind }), 201);
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.delete('/market-sources/:id', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = idParam(c.req.param('id'));
  if (id == null) return c.json({ detail: 'Invalid source id' }, 400);
  try {
    await removeMarketSource(c.env, { projectId: s.projectId, userId: Number(s.user.id), sourceId: id });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.put('/hypotheses/:id/plan', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = idParam(c.req.param('id'));
  if (id == null) return c.json({ detail: 'Invalid hypothesis id' }, 400);
  const b = await body(c);
  try {
    await setHypothesisPlan(c.env, {
      projectId: s.projectId, userId: Number(s.user.id), hypothesisId: id,
      sprint: b.sprint, owner_user_id: b.owner_user_id, inconclusive: b.inconclusive,
    });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.put('/evidence-links/:id/strength', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = idParam(c.req.param('id'));
  if (id == null) return c.json({ detail: 'Invalid link id' }, 400);
  const b = await body(c);
  try {
    await setEvidenceStrength(c.env, { projectId: s.projectId, userId: Number(s.user.id), linkId: id, strength: b.strength === undefined ? '' : b.strength });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

// ---------------------------------------------------------------------------
// D690 (#1692) — the Add, Edit and Delete writes behind Validate's records
//
// Each takes `?project=`, answers the write gate, and runs `ownedRow` on its
// path id before the writer runs (decision 3): a record of another venture is
// a 404, never a 403 that confirms it exists. The writer checks every id the
// body names against this venture too.
// ---------------------------------------------------------------------------

/** The path id, proved to be this venture's record, or the 404 that refuses it. */
async function ownedParam(c: any, store: Store, raw: string | undefined, projectId: number, what: string): Promise<string | Response> {
  const id = String(raw ?? '');
  if (!await ownedRow(c.env, store, id, projectId)) return c.json({ detail: `${what} not found on this project` }, 404);
  return id;
}

cycleValidate.post('/themes', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    return c.json(await writeTheme(c.env, { projectId: s.projectId, userId: Number(s.user.id), title: b.title, severity: b.severity, quotes: b.quotes, hypothesis_id: b.hypothesis_id }), 201);
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.patch('/themes/:id', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = await ownedParam(c, 'pain_groups', c.req.param('id'), s.projectId, 'Theme');
  if (id instanceof Response) return id;
  const b = await body(c);
  try {
    return c.json(await updateTheme(c.env, { projectId: s.projectId, userId: Number(s.user.id), themeId: Number(id), title: b.title, severity: b.severity }));
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.delete('/themes/:id', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = await ownedParam(c, 'pain_groups', c.req.param('id'), s.projectId, 'Theme');
  if (id instanceof Response) return id;
  try {
    await deleteTheme(c.env, { projectId: s.projectId, userId: Number(s.user.id), themeId: Number(id) });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.patch('/segments/:id', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = await ownedParam(c, 'customer_segments', c.req.param('id'), s.projectId, 'Segment');
  if (id instanceof Response) return id;
  const b = await body(c);
  try {
    return c.json(await updateSegment(c.env, {
      projectId: s.projectId, userId: Number(s.user.id), segmentId: Number(id), name: b.name, description: b.description,
      who_they_are: b.who_they_are, context: b.context, job_to_be_done: b.job_to_be_done, urgency: b.urgency,
      value_promised: b.value_promised, value_source: b.value_source, score_since: b.score_since,
      // D6007 (#6007): the segment's firmographics and disqualifiers, kept unless named.
      firmographics: b.firmographics, disqualifiers: b.disqualifiers,
    }));
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.post('/competitors', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  // D7824 (validate_competitor_writer, Q2 A): a company picked from Research is for an account the Companies rule
  // admits, decided before the record is read; anyone else names the competitor, or picks one of their candidates.
  if (b.directory_uid != null && b.directory_uid !== '' && !admitsCompanies(s.user as any)) return refuseCompanies(c);
  try {
    const out = await addCompetitor(c.env, {
      projectId: s.projectId, userId: Number(s.user.id), name: b.name, company_ref: b.company_ref, directory_uid: b.directory_uid,
      kind: b.kind, watch: b.watch, why: b.why,
    });
    return c.json(out, out.added ? 201 : 200);
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.patch('/competitors/:id', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = await ownedParam(c, 'competitor_candidates', c.req.param('id'), s.projectId, 'Competitor');
  if (id instanceof Response) return id;
  const b = await body(c);
  try {
    await updateCompetitor(c.env, {
      projectId: s.projectId, userId: Number(s.user.id), candidateId: id, kind: b.kind, watch: b.watch, why: b.why,
      price_position: b.price_position, depth_position: b.depth_position,
    });
    return c.json({ ok: true });
  } catch (e) { return writeFailed(c, e); }
});

// A `signal-` record only: a `revenue-` record is the ledger's, a `waitlist-` record the person's own.
cycleValidate.patch('/demand-signals/:id', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = await ownedParam(c, 'demand_signals', c.req.param('id'), s.projectId, 'Signal');
  if (id instanceof Response) return id;
  const b = await body(c);
  try {
    return c.json(await updateDemandSignal(c.env, {
      projectId: s.projectId, userId: Number(s.user.id), signalId: Number(String(id).replace(/^signal-/, '')),
      kind: b.kind, who: b.who, amount_cents: b.amount_cents, currency: b.currency, period: b.period,
      signal_date: b.signal_date, status: b.status, note: b.note,
    }));
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.post('/hypotheses', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const b = await body(c);
  try {
    return c.json(await createHypothesis(c.env, {
      projectId: s.projectId, userId: Number(s.user.id), claim: b.claim, success_bar: b.success_bar, disproof: b.disproof,
      pain_group_ids: b.pain_group_ids, direction: b.direction, owner_user_id: b.owner_user_id, deadline: b.deadline,
      target_segment_id: b.target_segment_id, window_start: b.window_start,
    }), 201);
  } catch (e) { return writeFailed(c, e); }
});

cycleValidate.patch('/hypotheses/:id', async (c) => {
  const s = await scope(c, canWrite);
  if (s instanceof Response) return s;
  const id = await ownedParam(c, 'hypotheses', c.req.param('id'), s.projectId, 'Hypothesis');
  if (id instanceof Response) return id;
  const b = await body(c);
  try {
    return c.json(await updateHypothesis(c.env, {
      projectId: s.projectId, userId: Number(s.user.id), hypothesisId: Number(id), claim: b.claim, success_bar: b.success_bar,
      disproof: b.disproof, deadline: b.deadline, sprint: b.sprint, owner_user_id: b.owner_user_id,
      inconclusive: b.inconclusive, retired: b.retired, target_segment_id: b.target_segment_id, window_start: b.window_start,
    }));
  } catch (e) { return writeFailed(c, e); }
});

// D10635 part 2 (#10635): what this hypothesis said at each save, and which saves came after a result.
cycleValidate.get('/hypotheses/:id/versions', async (c) => {
  const s = await scope(c, canReadBoard);
  if (s instanceof Response) return s;
  const id = await ownedParam(c, 'hypotheses', c.req.param('id'), s.projectId, 'Hypothesis');
  if (id instanceof Response) return id;
  return c.json(await hypothesisVersions(c.env, { projectId: s.projectId, hypothesisId: Number(id) }));
});

// D1082 (#2947): Build in Lovable — the draft, the check, the launch and LV4's
// "Opened in Lovable on" read (services/lovable/launch.ts). The Worker never calls Lovable.
cycleValidate.post('/lovable/draft', lovableHandler('validate', 'draft'));
cycleValidate.post('/lovable/check', lovableHandler('validate', 'check'));
cycleValidate.post('/lovable/launch', lovableHandler('validate', 'launch'));
cycleValidate.get('/lovable/launches', lovableHandler('validate', 'launches'));

export default cycleValidate;
