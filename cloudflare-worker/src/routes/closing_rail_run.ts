/** D5918 — Eadwyn's Closing drafts (DX17 paper summary, DX21 owner and due date) on the proposal-only rail. */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireRole, selectJwt } from '../auth';
import legacyRailRun, { type Runner, type Quoter } from './rail_run';
import { run, quoteRun, assistOff, ASSIST_OFF_MESSAGE, type RunOptions } from '../services/aiRouter';
import { decideRail, getRail, proposeRail } from '../services/railProposals';
import { canMoveRound, NOT_YOUR_ROUND } from '../services/dealStudioLens';
import { runRefusalView } from '../util/railContext';
import { readJsonObjectOrNull } from '../util/jsonBody';
import {
  CLOSING_OPTIONS, CLOSING_PAGE, CONDITION_OPTION, OWNER_DUE_OPTION, ClosingRunRefusal, basisOf, closingContext, closingDraft, closingInput,
  closingMessages, contextKey, dealLead, keptOwnerDue, readItem,
} from '../services/closingRail';

const newUid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 24);
const today = () => new Date().toISOString().slice(0, 10);
const recordOf = (input: { option: string; deal_id: number; item_uid: string | null; condition_uid?: string | null }) =>
  input.option === OWNER_DUE_OPTION ? `closing-item:${input.item_uid}`
    : input.option === CONDITION_OPTION ? `ic-condition:${input.condition_uid}` : `deal:${input.deal_id}`;

/** The closing checklist's writers: an admin, or the partner who leads this round (as the item PATCH). */
async function closingWriter(c: any, dealId: number) {
  if ((await selectJwt(c))?.payload?.impersonated_by) throw new ClosingRunRefusal(403, 'support_session_refused', 'Leave the support session before running Eadwyn.');
  const user = await requireRole(c, 'partner');
  const deal = await dealLead(c.env, dealId);
  if (!deal.exists) throw new ClosingRunRefusal(404, 'deal_not_found', 'That deal does not exist.');
  if (!canMoveRound(user, deal.lead)) throw new ClosingRunRefusal(403, NOT_YOUR_ROUND.code, NOT_YOUR_ROUND.detail);
  return user;
}

function refusal(c: any, error: unknown) {
  if (error instanceof ClosingRunRefusal) return c.json({ code: error.code, detail: error.sentence }, error.status);
  const m = (error as Error)?.message;
  if (m === 'Unauthorized') return c.json({ code: 'unauthorized', detail: 'Sign in before running Eadwyn.' }, 401);
  if (m === 'Forbidden') return c.json({ code: 'closing_forbidden', detail: 'Only an admin or the round’s lead may use these drafts.' }, 403);
  return c.json({ code: 'closing_unreadable', detail: 'The closing records are unavailable right now. Nothing was proposed or saved.' }, 503);
}

/** Injection replaces the model transport only; authentication, SQL and proposal storage always run. */
export function closingRailRoutes(deps: { run?: Runner; quote?: Quoter; today?: () => string } = {}) {
  const r = new Hono<{ Bindings: Env }>();

  r.post('/run', async (c, next) => {
    // A body that is not ours (or not JSON) is the next rail router's to answer.
    const body = await readJsonObjectOrNull<Record<string, any>>(c);
    if (!body || !(CLOSING_OPTIONS as readonly string[]).includes(body.option)) return next();
    try {
      const input = closingInput(body);
      const user = await closingWriter(c, input.deal_id);
      const record = recordOf(input);
      if (await assistOff(c.env, Number(user.id), CLOSING_PAGE)) {
        return c.json({ proposals: [], refusal: { code: 'assist_off', status: 403, message: ASSIST_OFF_MESSAGE } });
      }
      const ctx = await closingContext(c.env, input);
      if (ctx.kind === 'paper' && ctx.envelopes.length === 0) return c.json({ proposals: [], reason: 'no_envelopes', message: 'No envelope is recorded on this deal yet.' });
      const msg = closingMessages(ctx);
      const runInput: RunOptions = {
        task: 'rail_write', userId: Number(user.id), ...msg, maxTokens: 800, temperature: 0.2,
        model: typeof body.model === 'string' ? body.model : undefined, rail: { page: CLOSING_PAGE, option: input.option, record },
      } as RunOptions;
      const refused = (result: { refusal?: string | null; error?: string }) =>
        c.json({ proposals: [], refusal: runRefusalView(result as any) ?? { status: 503, code: 'model_unavailable', message: 'Eadwyn could not be reached. Nothing was proposed.' } });
      const quote = await (deps.quote ?? quoteRun)(c.env, runInput);
      if (!quote.ok) return refused(quote as any);
      const result = await (deps.run ?? run)(c.env, runInput);
      if (!result.ok) return refused(result as any);
      // The records may have moved while the model ran; a draft of an old state is not proposed.
      const now = await closingContext(c.env, input).catch(() => null);
      if (!now || contextKey(now) !== contextKey(ctx)) return c.json({ proposals: [], dropped: [{ why: 'record_changed' }] });
      const payload = closingDraft(result.output, ctx, (deps.today ?? today)());
      if (!payload) return c.json({ proposals: [], dropped: [{ why: 'invalid_draft' }] });
      // One open proposal per item: an earlier open one for the same item is withdrawn by being superseded.
      const p = await proposeRail(c.env, {
        userId: Number(user.id), page: CLOSING_PAGE, option: input.option, record,
        kind: input.option === OWNER_DUE_OPTION ? 'proposal' : 'draft', payload,
        model: (result as any).usage?.model ?? null, usageLogId: (result as any).usageLogId ?? null,
      });
      await c.env.DB.prepare(
        `UPDATE ai_rail_proposals SET status = 'withdrawn', updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ? AND rail_option = ? AND record_ref = ? AND status = 'proposed' AND uid <> ?`,
      ).bind(Number(user.id), input.option, record, p.uid).run();
      return c.json({ proposals: [{ uid: p.uid, ...payload }] });
    } catch (error) { return refusal(c, error); }
  });

  /**
   * Keep or discard an owner/due proposal. Only its own member, still a writer of the round, decides it. Accept and
   * edit write the item, its audit event and the decision in one batch, each guarded on the item still holding the
   * owner and due date the proposal was made from: a stale proposal writes nothing and stays open to discard.
   */
  r.post('/closing/proposals/:uid', async (c) => {
    try {
      const uid = c.req.param('uid');
      const body = (await readJsonObjectOrNull<Record<string, any>>(c)) ?? {};
      const decision = body.decision;
      if (!['accept', 'edit', 'discard'].includes(decision)) throw new ClosingRunRefusal(400, 'decision_invalid', 'Choose accept, edit or discard.');
      const auth = await requireRole(c, 'partner');
      const proposal = await getRail(c.env, Number(auth.id), uid);
      if (!proposal || proposal.rail_option !== OWNER_DUE_OPTION) throw new ClosingRunRefusal(404, 'proposal_not_found', 'That proposal is not yours or does not exist.');
      if (proposal.status !== 'proposed') throw new ClosingRunRefusal(409, 'proposal_decided', 'That proposal was already decided.');
      const dealId = Number(proposal.payload.deal_id);
      const user = await closingWriter(c, dealId);
      if (decision === 'discard') {
        const done = await decideRail(c.env, Number(user.id), uid, 'discard');
        if (!done) throw new ClosingRunRefusal(409, 'proposal_decided', 'That proposal was already decided.');
        return c.json({ proposal: { uid, status: 'discarded' } });
      }
      const item = await readItem(c.env, dealId, String(proposal.payload.item_uid));
      if (!item) throw new ClosingRunRefusal(404, 'closing_item_not_found', 'That checklist item is no longer on this deal.');
      const basis = proposal.payload.basis as any;
      // Stale only while the proposal is still open: a keep that lost a race to another keep, a discard or a rerun is
      // told it was decided, never to discard what can no longer be discarded.
      const staleOrDecided = async () => {
        const again = await getRail(c.env, Number(user.id), uid);
        if (again && again.status !== 'proposed') return new ClosingRunRefusal(409, 'proposal_decided', 'That proposal was already decided.');
        return new ClosingRunRefusal(409, 'closing_proposal_stale', 'The item’s owner or due date changed after Eadwyn proposed this. Nothing was saved; discard it and run again.');
      };
      const stale = JSON.stringify(basisOf(item)) !== JSON.stringify(basisOf(basis));
      if (stale) throw await staleOrDecided();
      const kept = await keptOwnerDue(c.env, proposal.payload, decision === 'edit' ? (body?.edited ?? {}) : null);
      if ('refuse' in kept) throw new ClosingRunRefusal(400, kept.refuse, 'That owner or due date cannot be saved. Nothing was saved.');
      const nonce = newUid();
      const status = decision === 'edit' ? 'edited' : 'accepted';
      const b = basisOf(basis);
      const results = await c.env.DB.batch([
        c.env.DB.prepare(
          `UPDATE ai_rail_proposals SET status = ?, decided_payload_json = ?, decided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE uid = ? AND user_id = ? AND status = 'proposed'
              AND EXISTS (SELECT 1 FROM deal_closing_checklist_items WHERE id = ? AND owner_user_id IS ? AND owner_label IS ? AND due_date IS ?)`,
        ).bind(status, JSON.stringify({ ...kept, keep: nonce }), uid, Number(user.id), item.id, b.owner_user_id, b.owner_label, b.due_date),
        c.env.DB.prepare(
          `INSERT INTO deal_closing_checklist_events (uid, item_id, actor_user_id, from_state, to_state, note, at, owner_user_id, owner_label, due_date)
           SELECT ?, id, ?, state, state, ?, ?, ?, ?, ?
             FROM deal_closing_checklist_items
            WHERE id = ? AND owner_user_id IS ? AND owner_label IS ? AND due_date IS ?
              AND EXISTS (SELECT 1 FROM ai_rail_proposals WHERE uid = ? AND json_extract(decided_payload_json, '$.keep') = ?)`,
        ).bind(newUid(), Number(user.id), 'Owner and due date proposed by Eadwyn, kept by the member.', new Date().toISOString(),
          kept.owner_user_id, kept.owner_label, kept.due_date, item.id, b.owner_user_id, b.owner_label, b.due_date, uid, nonce),
        c.env.DB.prepare(
          `UPDATE deal_closing_checklist_items SET owner_user_id = ?, owner_label = ?, due_date = ?
            WHERE id = ? AND owner_user_id IS ? AND owner_label IS ? AND due_date IS ?
              AND EXISTS (SELECT 1 FROM ai_rail_proposals WHERE uid = ? AND json_extract(decided_payload_json, '$.keep') = ?)`,
        ).bind(kept.owner_user_id, kept.owner_label, kept.due_date, item.id, b.owner_user_id, b.owner_label, b.due_date, uid, nonce),
      ]);
      if (!(results as any[])[2]?.meta?.changes) throw await staleOrDecided();
      return c.json({ proposal: { uid, status }, item: { uid: item.uid, ...kept } });
    } catch (error) { return refusal(c, error); }
  });

  return r;
}

const router = closingRailRoutes();
export const mount = { path: '/api/ai/rail', router: router, before: [legacyRailRun] };
export default router;
