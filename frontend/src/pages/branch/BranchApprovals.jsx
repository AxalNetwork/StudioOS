/**
 * Branch · Approvals — canvas S3, the whole of it (D112 the lane, D130 the board).
 *
 * TWO HALVES THAT ARE DIFFERENT KINDS OF THING, which is why they are two
 * cards and two loads rather than one list. The **board** is every queue
 * this territory decides (four in D130, eleven since S16 / D215), unioned and sorted oldest first. The **To-HQ lane**
 * is what it asked HQ — outbound, decided elsewhere, and its answer comes back
 * as one decision. Folding them together would make either failure blank the
 * other, and would suggest the branch decides its own escalations.
 *
 * THIS PAGE SHIPPED AS HALF OF ITSELF FIRST, and the notice it carried said
 * so. That notice promised the read model as PR 13's work; D130 IS PR 13, so
 * the promise is gone and what remains in the rail's `unavailable` list is the
 * AI decision note, which still has no per-branch cost. Assignment is a side
 * record (D470), not a decision on the queue. A reply thread needs the owner's
 * sign-off and is not drawn. Narrowing rather than deleting is the
 * D111 pattern, and `frontend/test/branch_approvals_board_d130.test.mjs`
 * refuses the retired sentence.
 *
 * THE BOARD READS; THE CONSOLES DECIDE. It shows stores it does not own,
 * so each row offers that queue's own console instead of an Approve button.
 * Spinout moderation's console is `/admin/spinout-moderation` (D442).
 *
 * THE ANSWER IS ONE DECISION, NOT A THREAD, and this page must not suggest
 * otherwise. The canvas says "the answer coming back as a thread with HQ's
 * decision and who made it"; what exists is a single answer with an author and
 * a time. So the drawer renders the decision and no reply box — a reply box
 * that wrote nowhere would be the most expensive kind of lie on this screen,
 * because the person using it would believe they had replied.
 *
 * A SUSPENDED BRANCH CAN STILL RAISE. The frozen banner (D107) names an appeal
 * and the appeal is an escalation, so this form stays live while every other
 * branch write answers 423. Reading the board is likewise never gated: a frozen
 * branch can still see what is waiting, which is what the banner tells it to do.
 *
 * D206 — WHICH KINDS THIS BRANCH MAY RAISE IS THE SERVER'S ANSWER, NOT THIS
 * FILE'S. A white-label has no HQ brand desk, so `content` is a kind its admins
 * could raise and nobody could answer (canvas H30). The lane read carries
 * `kinds_available` and `kinds_hidden`, from the licence copy HQ pushed, and
 * `KindPicker` draws exactly that: the offered kinds as choices, a hidden kind
 * as a stated row with the reason and no control. While the read is loading or
 * has failed, every kind is offered — the route and HQ both refuse a hidden
 * kind anyway, so offering it costs one refusal in words, where hiding a kind
 * this page merely failed to read would take a door away for nothing.
 *
 * D208 — A CONTENT ESCALATION CAN NAME WHAT IT CONCERNS. The lane read carries
 * `concerns`: HQ's templates as pushed here and this branch's own articles,
 * each with a label the worker built from the branch's own row. `ConcernsPicker`
 * offers them for a content raise only, and its option text IS that label —
 * this page never builds one, so there is no second format for a pick and its
 * record to drift between. Naming is optional; a list that is loading, could
 * not be read, or holds nothing draws a sentence and no control. What HQ gets
 * is the name, not a link, and each row here shows the name it was raised with.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Send } from 'lucide-react';
import { api } from '../../lib/api';
import { hurtingLanes } from '../../lib/approvalBoard';
import { prefillFromSearch } from '../../lib/escalationPrefill';
import { reportError } from '../../lib/log';
import {
  RELATION_CHOICES, relationLead, RELATION_NOT_RECORDED, RELATION_NOT_RECORDED_REASON,
} from '../../lib/escalationRelation';
import { Card, Unrecorded, Unreadable } from '../../ui';
import BranchZone from './BranchZone';

const UNAVAILABLE = Symbol('unavailable');

/**
 * The four things a branch cannot decide for itself, with the words the
 * subsidiary canvas uses. A fifth is a product decision, not a new option.
 *
 * THE VOCABULARY, NOT THE OFFER (D206). Which of the four a branch may use
 * depends on the kind of licence it runs under, and `kindsOffered` reads that
 * from the server. This list only names and describes them.
 */
const KINDS = [
  ['moderation', 'Moderation', 'A case you want HQ to take rather than decide here.'],
  ['content', 'Content for brand approval', 'A localised or original piece that needs HQ sign-off.'],
  ['seat_increase', 'Seat increase', 'Seats are set by HQ, so this is a request to make.'],
  ['other', 'Other', 'Anything the three above do not cover.'],
];
const KIND_VALUES = KINDS.map(([value]) => value);
const KIND_LABEL = Object.fromEntries(KINDS.map(([value, label]) => [value, label]));

const PILL = 'shrink-0 rounded-full px-2 py-0.5 text-[9.5px] font-extrabold uppercase tracking-[.08em]';

/**
 * Which kinds the raise form offers, read off the lane payload (D206).
 *
 * THE SERVER DECIDES WHEN IT HAS ANSWERED; OTHERWISE EVERYTHING IS OFFERED.
 * `lane` is null while loading and a Symbol when the read failed, and in both
 * cases — and against a payload that predates the kind fields — all four kinds
 * come back, because the route refuses a hidden kind before calling HQ and HQ
 * refuses it again. A kind this page could not read is not a kind it may take
 * away.
 *
 * Only kinds this file can name are drawn: a kind a newer server sends that
 * `KINDS` does not know would otherwise render as an unlabelled choice.
 */
export function kindsOffered(lane) {
  const payload = lane && typeof lane === 'object' ? lane : null;
  if (!payload || !Array.isArray(payload.kinds_available)) {
    return { available: [...KIND_VALUES], hidden: [], known: false, basis: null };
  }
  const hidden = (Array.isArray(payload.kinds_hidden) ? payload.kinds_hidden : [])
    .filter((h) => h && KIND_VALUES.includes(h.kind))
    .map((h) => ({
      kind: h.kind,
      reason: String(h.reason || '').trim()
        || 'HQ does not take this kind of escalation from this branch.',
    }));
  const hiddenKinds = new Set(hidden.map((h) => h.kind));
  const offered = new Set(payload.kinds_available);
  return {
    available: KIND_VALUES.filter((k) => offered.has(k) && !hiddenKinds.has(k)),
    hidden,
    known: payload.licence_kind_known === true,
    basis: typeof payload.kind_basis === 'string' && payload.kind_basis.trim()
      ? payload.kind_basis
      : null,
  };
}

/**
 * The kind the form sends: the one picked, while it is still offered.
 *
 * DERIVED, NOT RESET IN AN EFFECT. A kind picked while the lane was loading —
 * when every kind is offered — can turn out to be hidden once the read
 * arrives, and the form must then send an offered one rather than a choice it
 * no longer draws. `other` first, because it is the form's own default and
 * the one kind that covers anything; `null` only if nothing is offered, which
 * disables the submit rather than sending a kind the route would refuse.
 */
export function chosenKind(offered, picked) {
  if (offered.available.includes(picked)) return picked;
  if (offered.available.includes('other')) return 'other';
  return offered.available[0] || null;
}

/**
 * D208 — the two sources a content escalation can name an item from, in the
 * order the worker lists them, with the words the drawer uses for each.
 */
const CONCERN_SOURCES = [
  ['template', 'HQ templates', 'no HQ templates'],
  ['article', 'Articles on this branch', 'no articles'],
];
const CONCERN_HEADING = Object.fromEntries(CONCERN_SOURCES.map(([type, heading]) => [type, heading]));
const CONCERNS_UNSENT =
  'This branch did not send the items a content escalation can name, so none can be picked here. '
  + 'The escalation can still be raised without one.';

/** A pick is held under its type and id together: a slug and a number can collide. */
const concernKey = (it) => `${it.type}:${it.id}`;

/**
 * What the drawer can offer to name, read off the lane payload (D208).
 *
 * FIVE STATES, AND ONLY `ready` HAS A CONTROL. `loading`, `unreadable`,
 * `unavailable` and `empty` each come with a sentence instead, because a list
 * this page could not read, or one with nothing in it, is not something to
 * choose from. Naming is optional, so no state stops the raise.
 *
 * THE LABEL IS THE WORKER'S. Each item carries the text built from the branch's
 * own row by the same function that builds the value the route stores, and
 * this file renders it as it came. An item with no label is dropped rather than
 * drawn as a blank choice.
 */
export function concernsOffered(lane) {
  const base = {
    items: [], groups: [], gaps: [], none: [], truncated: false, cap: null, note: null, reason: null,
  };
  if (lane === null || lane === undefined) return { ...base, state: 'loading' };
  if (typeof lane !== 'object') return { ...base, state: 'unreadable' };
  const block = lane.concerns;
  if (!block || typeof block !== 'object' || !Array.isArray(block.items) || !Array.isArray(block.sources)) {
    return { ...base, state: 'unavailable', reason: CONCERNS_UNSENT };
  }
  if (block.available !== true) {
    return { ...base, state: 'unavailable', reason: String(block.reason || '').trim() || CONCERNS_UNSENT };
  }
  const items = block.items.filter((it) => it
    && CONCERN_HEADING[it.type]
    && (typeof it.id === 'string' || typeof it.id === 'number') && String(it.id) !== ''
    && typeof it.label === 'string' && it.label.trim() !== '');
  const readable = (type) => block.sources.some((s) => s && s.type === type && s.available === true);
  return {
    ...base,
    state: items.length > 0 ? 'ready' : 'empty',
    items,
    groups: CONCERN_SOURCES
      .map(([type, heading]) => ({ type, heading, items: items.filter((it) => it.type === type) }))
      .filter((g) => g.items.length > 0),
    gaps: block.sources
      .filter((s) => s && CONCERN_HEADING[s.type] && s.available === false)
      .map((s) => ({
        type: s.type,
        heading: CONCERN_HEADING[s.type],
        reason: String(s.reason || '').trim() || 'This source could not be read.',
      })),
    none: CONCERN_SOURCES
      .filter(([type]) => readable(type) && !items.some((it) => it.type === type))
      .map(([, , noun]) => noun),
    truncated: block.truncated === true,
    cap: Number.isInteger(block.cap) ? block.cap : null,
    note: typeof block.note === 'string' && block.note.trim() ? block.note : null,
  };
}

/**
 * The `concerns` a raise sends (D208): the picked item, for a content
 * escalation only, and only while the list still offers it.
 *
 * DERIVED AT SEND TIME, LIKE `chosenKind`. A pick outlives a change of kind in
 * state — an admin can pick an item, then switch to Other, and the picker is
 * gone while the pick is still held — and the route refuses `concerns` on any
 * kind but content. So what is sent is worked out from what is on screen, not
 * from what was once chosen.
 */
export function concernToSend(chosen, offered, key) {
  if (chosen !== 'content' || !key || offered.state !== 'ready') return undefined;
  const hit = offered.items.find((it) => concernKey(it) === key);
  return hit ? { type: hit.type, id: hit.id } : undefined;
}

/**
 * D275 — the relation a raise sends: what the submission is to the item it
 * names. Sent only beside a pick that is itself sent — derived from what is on
 * screen at send time, like `concernToSend`, so a relation held from an
 * earlier pick never travels without one — and only when it is one of the two.
 * It rides BESIDE `concerns`, never inside it: the concern says which item,
 * the relation says what the submission is to it.
 */
export function relationToSend(chosen, offered, key, relation) {
  if (!concernToSend(chosen, offered, key)) return undefined;
  return RELATION_CHOICES.some(([v]) => v === relation) ? relation : undefined;
}

/**
 * D275 — true when an item is picked and no relation is chosen: the form's
 * refusal, the one the route makes (`relation_required`), made first.
 */
export function relationMissing(chosen, offered, key, relation) {
  return Boolean(concernToSend(chosen, offered, key)) && !relationToSend(chosen, offered, key, relation);
}

/**
 * D275 — "What is this to that item?", REQUIRED whenever an item is picked
 * (the coordinator's decision, quoted in D275). Two radios, no default: a
 * pre-selected answer would record a relation nobody chose.
 */
export function RelationPicker({ value, onChoose }) {
  return (
    <fieldset data-testid="branch-escalate-relation">
      <legend className="text-[11.5px] font-bold">What is this to that item? (required)</legend>
      <div className="mt-1 flex flex-wrap gap-3">
        {RELATION_CHOICES.map(([v, words]) => (
          <label key={v} className="flex items-center gap-1.5 text-[12px]">
            <input
              type="radio"
              name="branch-escalate-relation"
              value={v}
              checked={value === v}
              required
              onChange={() => onChoose(v)}
              data-testid={`branch-escalate-relation-${v}`}
            />
            This {words}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The content raise's optional "which item" choice (D208).
 *
 * A SELECT WHOSE OPTION TEXT IS THE WORKER'S LABEL, grouped by source, with a
 * first option for "nothing in particular" — a content question about no one
 * item is still a legitimate question. Every other state is a sentence with no
 * control, and a source that could not be read says so beside the list rather
 * than vanishing from it.
 */
export function ConcernsPicker({ offered, value, onChoose }) {
  const ready = offered.state === 'ready';
  const heading = 'Which item is this about? (optional)';
  const sentence = {
    loading: 'Loading the items this branch can name…',
    unreadable: 'The items this branch can name could not be read, so none can be picked. '
      + 'The escalation can still be raised without one.',
    unavailable: offered.reason,
    empty: `Nothing on this branch can be named: ${offered.none.join(' and ') || 'no readable source'}. `
      + 'The escalation is raised without one.',
  }[offered.state];
  return (
    <div data-testid="branch-escalate-concerns">
      {ready
        ? <label htmlFor="branch-escalate-concern" className="block text-[11.5px] font-bold">{heading}</label>
        : <p className="text-[11.5px] font-bold">{heading}</p>}
      {ready ? (
        <select
          id="branch-escalate-concern"
          value={offered.items.some((it) => concernKey(it) === value) ? value : ''}
          onChange={(e) => onChoose(e.target.value)}
          className="mt-1 w-full rounded-xl border border-axal-hairline bg-axal-ground p-2.5 text-[12.5px]"
          data-testid="branch-escalate-concern"
        >
          <option value="">No item — this is about something else</option>
          {offered.groups.map((g) => (
            <optgroup key={g.type} label={g.heading}>
              {g.items.map((it) => (
                <option key={concernKey(it)} value={concernKey(it)}>{it.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
      ) : (
        <p className="mt-1 text-[11px] leading-relaxed text-axal-muted" data-testid="branch-escalate-concern-state">
          {sentence}
        </p>
      )}
      {ready && offered.truncated && (
        <p className="mt-1 text-[11px] leading-relaxed text-axal-muted" data-testid="branch-escalate-concern-truncated">
          Only the {offered.cap} most recent articles are listed. To name an older one, say which in the subject.
        </p>
      )}
      {offered.gaps.map((g) => (
        <p
          key={g.type}
          className="mt-1 text-[11px] leading-relaxed text-axal-muted"
          data-testid={`branch-escalate-concern-gap-${g.type}`}
        >
          {g.heading}: {g.reason}
        </p>
      ))}
      {ready && offered.note && (
        <p className="mt-1 text-[11px] leading-relaxed text-axal-muted" data-testid="branch-escalate-concern-note">
          {offered.note}
        </p>
      )}
    </div>
  );
}

/**
 * D275 — one raised escalation's "what it concerns" line, in the words HQ
 * received, led by the relation it records. The same wording HQ's Localisation
 * zone uses (`lib/escalationRelation.js`), so one relation reads one way on
 * both tiers.
 */
export function EscalationAbout({ subjectRef, relation }) {
  const { lead, unrecorded } = relationLead(relation);
  return (
    <div className="mt-0.5 text-[10.5px] text-axal-muted" data-testid="branch-escalation-about">
      {lead} <span className="font-mono">{subjectRef}</span>
      {unrecorded && (
        <> · <Unrecorded reason={RELATION_NOT_RECORDED_REASON}>{RELATION_NOT_RECORDED}</Unrecorded></>
      )}
    </div>
  );
}

/**
 * A HIDDEN KIND STEPS DOWN WITH ITS BACKGROUND AND A DASHED EDGE, NEVER WITH
 * OPACITY. Canvas H30's own note: opacity multiplies against the ground and
 * would take the reason below 3:1, and the reason is the one sentence on the
 * row that must be read — it is what tells an admin the kind is not missing by
 * accident. So the row keeps full-strength muted ink on a stepped-down ground.
 */
const HIDDEN_ROW = 'flex items-start justify-between gap-2 rounded-xl border border-dashed border-zinc-300 bg-zinc-50 p-2.5 dark:border-zinc-600 dark:bg-zinc-800/40';
const HIDDEN_PILL = `${PILL} bg-zinc-200 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200`;

/**
 * The raise form's kind choices (D206).
 *
 * An offered kind is a radio. A hidden kind is a stated row with the server's
 * reason and a "Hidden" pill — and NO input, so there is nothing to select and
 * nothing to submit. Drawing it disabled would be the other available shape,
 * and it is refused on purpose: a greyed radio reads as a kind that is merely
 * unavailable right now, where this one does not exist for this licence.
 *
 * The provenance sentence (`basis`) is drawn only when it explains something
 * on screen: a hidden row, or a copy that does not say which kind of licence
 * this is — in which case every kind is offered and HQ decides.
 */
export function KindPicker({ offered, chosen, onChoose }) {
  const showBasis = Boolean(offered.basis) && (offered.hidden.length > 0 || !offered.known);
  return (
    <div data-testid="branch-escalate-kinds">
      <div className="grid gap-2 sm:grid-cols-2">
        {KINDS.filter(([value]) => offered.available.includes(value)).map(([value, label, blurb]) => (
          <label
            key={value}
            className={`flex cursor-pointer gap-2 rounded-xl border p-2.5 text-left ${
              chosen === value
                ? 'border-slate-700 bg-axal-ground dark:border-slate-300'
                : 'border-axal-hairline'
            }`}
          >
            <input
              type="radio"
              name="escalation-kind"
              value={value}
              checked={chosen === value}
              onChange={() => onChoose(value)}
              className="mt-0.5"
            />
            <span className="min-w-0">
              <span className="block text-[12px] font-bold">{label}</span>
              <span className="mt-0.5 block text-[10.5px] text-axal-muted">{blurb}</span>
            </span>
          </label>
        ))}
        {offered.hidden.map((h) => (
          <div
            key={h.kind}
            className={HIDDEN_ROW}
            data-testid={`branch-escalate-hidden-${h.kind}`}
          >
            <span className="min-w-0">
              <span className="block text-[12px] font-bold text-axal-muted">{KIND_LABEL[h.kind]}</span>
              <span className="mt-0.5 block text-[10.5px] text-axal-muted">{h.reason}</span>
            </span>
            <span className={HIDDEN_PILL}>Hidden</span>
          </div>
        ))}
      </div>
      {showBasis && (
        <p className="mt-2 text-[11px] leading-relaxed text-axal-muted" data-testid="branch-escalate-kind-basis">
          {offered.basis}
        </p>
      )}
    </div>
  );
}
/**
 * `undelivered` IS NOT AN ERROR STYLE BY ACCIDENT. It is the one state a person
 * can act on — retry — and the only one where the branch holds a row HQ does
 * not, so it reads differently from both open and answered.
 */
const STATUS_PILL = {
  open: `${PILL} bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300`,
  answered: `${PILL} bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300`,
  undelivered: `${PILL} bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300`,
};
/** The SLA band the server derived. Never recomputed here — one definition. */
const SLA_LABEL = { ok: null, due_soon: 'due within 24h', past: 'past SLA' };

export const DUE_UNRECORDED =
  'This raise has no due time on the list, so the band is not a clock.';
export const HQ_UID_UNRECORDED =
  'HQ has not given this raise a reference. The branch\'s own id is not HQ\'s.';

/** Counts for the kind chips. A zero is how many of that kind this list holds. */
export function escalationKindChips(items) {
  const counts = new Map();
  for (const it of items) {
    const kind = typeof it?.kind === 'string' && it.kind ? it.kind : '';
    const prev = counts.get(kind);
    counts.set(kind, prev === undefined ? 1 : prev + 1);
  }
  const extras = [...counts.keys()].filter((k) => k && !KIND_VALUES.includes(k));
  return [
    { kind: 'all', label: 'All', count: items.length },
    ...[...KIND_VALUES, ...extras].map((kind) => ({
      kind,
      label: KIND_LABEL[kind] || kind,
      count: counts.has(kind) ? counts.get(kind) : items.filter((it) => it.kind === kind).length,
    })),
  ];
}

export function escalationsForKind(items, kind) {
  if (!kind || kind === 'all') return items;
  return items.filter((it) => it.kind === kind);
}

/**
 * The To-HQ list (canvas S9). Kind chips filter it. `due_at` sits beside the
 * band the server derived. `hq_uid` is HQ's reference. The answer stays the
 * one decision already on the row.
 */
export function ToHqRaisedList({ items, kind = 'all', onKind, retryingId, onRetry }) {
  const chips = escalationKindChips(items);
  const shown = escalationsForKind(items, kind);
  return (
    <div>
      <div role="group" aria-label="Escalation kind" data-testid="branch-escalation-kind-chips" className="mb-2 flex flex-wrap gap-1.5">
        {chips.map((chip) => {
          const pressed = chip.kind === (kind || 'all');
          return (
            <button
              key={chip.kind || 'blank'}
              type="button"
              aria-pressed={pressed ? 'true' : 'false'}
              data-testid="branch-escalation-kind-chip"
              data-kind={chip.kind}
              onClick={() => onKind?.(chip.kind)}
              className={pressed
                ? 'rounded-full border border-slate-700 bg-slate-700 px-2 py-0.5 text-[10.5px] font-bold text-white dark:border-slate-300 dark:bg-slate-300 dark:text-slate-900'
                : 'rounded-full border border-axal-hairline bg-white px-2 py-0.5 text-[10.5px] font-bold text-axal-ink dark:border-gray-700 dark:bg-slate-900 dark:text-gray-100'}
            >
              {chip.label}{' '}
              <span className="font-mono">{chip.count}</span>
            </button>
          );
        })}
      </div>
      {shown.length === 0 ? (
        <p className="text-[12.5px] leading-relaxed text-axal-muted" data-testid="branch-escalation-kind-empty">
          None of this kind on this list. The lane was read; this kind is not among the rows.
        </p>
      ) : (
        <ul className="space-y-2" data-testid="branch-escalation-list">
          {shown.map((it) => (
            <li key={it.id} className="rounded-xl border border-axal-hairline bg-axal-ground p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-bold">{it.subject}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-axal-faint">
                    <span className={`${PILL} border border-axal-hairline`} data-testid="branch-escalation-kind">
                      {KIND_LABEL[it.kind] || it.kind}
                    </span>
                    {it.hq_uid
                      ? <span className="font-mono" data-testid="branch-escalation-hq-uid">{it.hq_uid}</span>
                      : (
                        <span data-testid="branch-escalation-hq-uid">
                          <Unrecorded reason={HQ_UID_UNRECORDED}>Not recorded</Unrecorded>
                        </span>
                      )}
                    <span>
                      raised {it.created_at}
                      {it.raised_by_name ? ` · ${it.raised_by_name}` : ''}
                      {it.sla && SLA_LABEL[it.sla] ? ` · ${SLA_LABEL[it.sla]}` : ''}
                    </span>
                    {it.due_at
                      ? <span data-testid="branch-escalation-due">due {it.due_at}</span>
                      : (
                        <span data-testid="branch-escalation-due">
                          <Unrecorded reason={DUE_UNRECORDED}>Not recorded</Unrecorded>
                        </span>
                      )}
                  </div>
                  {it.detail
                    ? <p className="mt-1 text-[12px] leading-relaxed text-axal-muted" data-testid="branch-escalation-detail">{it.detail}</p>
                    : (
                      <p className="mt-1 text-[12px]" data-testid="branch-escalation-detail">
                        <Unrecorded reason="This raise was sent with a subject and no detail.">No detail</Unrecorded>
                      </p>
                    )}
                  {it.subject_ref && (
                    <EscalationAbout subjectRef={it.subject_ref} relation={it.relation} />
                  )}
                </div>
                <span className={STATUS_PILL[it.status] || STATUS_PILL.open}>{it.status}</span>
              </div>
              {it.status === 'undelivered' && (
                <div className="mt-2">
                  <p className="text-[11.5px] leading-relaxed text-red-700 dark:text-red-300">
                    This has not reached HQ, so it is not on their queue. {it.delivery_error}
                  </p>
                  <button
                    type="button"
                    className="mt-2 rounded-lg border border-red-300 px-2.5 py-1 text-[11px] font-bold text-red-800 hover:bg-red-50 disabled:opacity-50 dark:border-red-500/40 dark:text-red-200"
                    disabled={retryingId === it.id}
                    onClick={() => onRetry?.(it.id)}
                  >
                    {retryingId === it.id ? 'Sending…' : 'Retry'}
                  </button>
                </div>
              )}
              {it.answer && (
                <div className="mt-2 rounded-lg border border-axal-hairline bg-white p-2.5 dark:bg-slate-900">
                  <div className="text-[10px] font-extrabold uppercase tracking-[.08em] text-axal-faint">
                    HQ&rsquo;s decision
                  </div>
                  <p className="mt-1 text-[12.5px] leading-relaxed">{it.answer}</p>
                  <p className="mt-1 text-[10.5px] text-axal-faint">
                    {it.answered_by_name || 'Axal VC HQ'} · {it.answered_at}
                    {it.pushed_at ? ` · received ${it.pushed_at}` : ''}
                  </p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Where each lane is actually decided (D130).
 *
 * THE BOARD READS; THE CONSOLES DECIDE, so each row offers the console rather
 * than an Approve button that would write to a store this page never touches.
 *
 * SPINOUT MODERATION IS DECIDED AT /admin/spinout-moderation (D442). The
 * row links there. HQ-held Approvals (HeldApprovals, S22) still says the
 * lane has no console; that row and its D286 pin are Session 5's.
 */
const LANE_CONSOLE = {
  lp: { to: '/admin/lp-applications', label: 'LP applications console' },
  // D953 (#2371): the referral review is Programs › Refer & Earn › Queue.
  referrals: { to: '/admin/programs/refer-and-earn/queue', label: 'Refer & Earn queue' },
  // The cohort panel is rendered INSIDE the Spin-Out Lab admin page rather
  // than routed on its own — checked, not assumed, because a link to
  // `/admin/cohort` would 404.
  cohort: { to: '/admin/spinout-lab', label: 'Spin-Out Lab admin' },
  moderation: { to: '/admin/spinout-moderation', label: 'Spinout moderation console' },
  // S16 (D215). Each is the page that already decides that store — checked
  // against App.jsx's routes; KYC and partner profiles are tabs of `/admin`,
  // which honours `?tab=`.
  kyc: { to: '/admin/kyc', label: 'KYC queue' },
  partner_profiles: { to: '/admin/partner-profiles', label: 'Partner profiles' },
  exploring: { to: '/admin/exploring', label: 'Exploring queue' },
  jobs: { to: '/admin/jobs', label: 'Jobs console' },
  events: { to: '/admin/events', label: 'Events console' },
  best_fit: { to: '/admin/approvals', label: 'Approvals' },
  due_diligence: { to: '/admin/due-diligence', label: 'Due diligence' },
  // D1041 (#2889). KYB has no console: no admin route decides a business
  // verification yet, so the row says so rather than linking to KYC's.
  kyb: null,
  comarketing: { to: '/comarketing', label: 'Co-marketing review' },
  wellbeing_experts: { to: '/admin/wellbeing', label: 'Wellbeing' },
  perk_listings: { to: '/admin/programs/perks/queue', label: 'Perks queue' },
  strategic_access: { to: '/admin/programs/refer-and-earn', label: 'Refer & Earn' },
  lab_hosts: { to: '/admin/programs/spinout-lab/hosts', label: 'Spin-Out Lab hosts' },
  score_flags: { to: '/monitoring', label: 'Monitoring' },
  articles: { to: '/admin/articles', label: 'Content queue' },
  // D1132 (#3012): part 4's store is laned; its board is Approvals' own.
  product_testers: { to: '/admin/approvals/product-testers', label: 'Product testers' },
  // D5458-p3 (#5458): reviewed in the deal workspace.
  deal_reviews: { to: '/admin/deals', label: 'Deal preparations' },
};

/** Predicates over what the server already sent. "Assigned to me" needs the side record. */
const VIEWS = [
  ['all', 'All queues'],
  ['past', 'Past SLA'],
  ['mine', 'Assigned to me'],
];

const LAYOUTS = [
  ['list', 'List'],
  ['lanes', 'Lane board'],
];

function slaCardClass(sla) {
  if (sla === 'past') return 'border-red-300 bg-red-50/60 dark:border-red-500/40 dark:bg-red-500/5';
  if (sla === 'due_soon') return 'border-amber-300 bg-amber-50/60 dark:border-amber-500/40 dark:bg-amber-500/5';
  return 'border-axal-hairline';
}

function HistoryPanel({ history, onRetry }) {
  if (history === null) {
    return <p className="mt-2 text-[11.5px] text-axal-faint">Reading the assignment history…</p>;
  }
  if (history === UNAVAILABLE || history?.available === false) {
    return (
      <div className="mt-2">
        <Unreadable
          what="Assignment history"
          claim={history && history !== UNAVAILABLE && history.reason
            ? history.reason
            : 'This is not a claim that nothing was recorded.'}
          onRetry={onRetry}
        />
      </div>
    );
  }
  const items = Array.isArray(history.items) ? history.items : [];
  return (
    <div className="mt-2 rounded-lg border border-axal-hairline bg-white p-2.5 dark:bg-slate-900" data-testid="branch-board-history">
      <p className="text-[11px] leading-relaxed text-axal-muted">
        The console&rsquo;s own actions are not copied here.
      </p>
      {items.length === 0 ? (
        <p className="mt-1 text-[11.5px] text-axal-muted">Nothing has been recorded against this item.</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {items.map((ev, i) => (
            <li key={`${ev.created_at}:${i}`} className="text-[11.5px] leading-relaxed text-axal-ink dark:text-white">
              Assigned to {ev.assignee_name} by {ev.actor_name}
              {ev.created_at ? ` · ${ev.created_at}` : ''}
            </li>
          ))}
        </ul>
      )}
      {history.capped && (
        <p className="mt-1 text-[11px] text-axal-faint">Older events are not in this list.</p>
      )}
    </div>
  );
}

/** The five lanes that have waited longest. `columns` already chose which. */
export function LaneColumns({ columns }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-5" data-testid="branch-lane-board">
      {columns.map((col) => (
        <section key={col.key} data-testid={`branch-lane-column-${col.key}`} className="min-w-0">
          <div className="mb-1.5 flex items-baseline justify-between gap-1">
            <span className="text-[11px] font-extrabold">{col.label}</span>
            <span className="text-[10.5px] tabular-nums text-axal-muted">{col.items.length}</span>
          </div>
          {col.items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-axal-hairline px-2 py-3 text-center text-[10.5px] text-axal-faint">
              Clear
            </p>
          ) : (
            <div className="space-y-1.5">
              {col.items.map((it) => (
                <article
                  key={`${it.lane}:${it.id}`}
                  className={`rounded-lg border p-2 ${slaCardClass(it.sla)}`}
                  data-sla={it.sla}
                >
                  <div className="text-[12px] font-bold">{it.who}</div>
                  <div className="mt-0.5 text-[10.5px] text-axal-muted">{it.what}</div>
                  <div className="mt-1 text-[10px] tabular-nums text-axal-faint">
                    {it.age_hours === null
                      ? 'age unknown'
                      : `${Math.round(it.age_hours)}h`}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

export default function BranchApprovals({ user }) {
  const [params] = useSearchParams();
  // D445 — a door may arrive with the kind and the subject already chosen.
  // An unknown kind is ignored; chosenKind still drops a kind the licence hides.
  const prefill = prefillFromSearch(params);
  const [lane, setLane] = useState(null);           // null = loading, UNAVAILABLE = failed
  const [board, setBoard] = useState(null);         // the local lanes (eleven since D215)
  const [view, setView] = useState('all');
  // S16's chip row: null = every lane, else one lane's key.
  const [laneFilter, setLaneFilter] = useState(null);
  const [kind, setKind] = useState(prefill.kind || 'other');
  const [concern, setConcern] = useState('');       // D208 — the picked item's key, or none
  const [relation, setRelation] = useState('');     // D275 — what the raise is to that item, or none yet
  const [subject, setSubject] = useState(prefill.subject);
  const [detail, setDetail] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [retryingId, setRetryingId] = useState(null);
  const [hqKind, setHqKind] = useState('all');
  const [layout, setLayout] = useState('list');
  const [picked, setPicked] = useState(() => new Set());
  const [reviewerId, setReviewerId] = useState('');
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState('');
  const [historyFor, setHistoryFor] = useState(null);
  const [history, setHistory] = useState(null);
  const historySeq = useRef(0);

  const load = useCallback(() => {
    setLane(null);
    api.branchEscalations().then(setLane, (e) => {
      reportError('branch-escalations', e);
      setLane(UNAVAILABLE);
    });
  }, []);
  useEffect(() => { load(); }, [load]);

  // SEPARATE FROM THE LANE, AND ITS OWN FAILURE. The outbound lane and the
  // local lanes are different reads against different tables; folding them
  // into one loader would make either failure blank the other half of a page
  // whose whole argument is that the two halves are different things.
  const loadBoard = useCallback(() => {
    setBoard(null);
    setPicked(new Set());
    setHistoryFor(null);
    setHistory(null);
    api.branchApprovals().then(setBoard, (e) => {
      reportError('BranchApprovals:board', e);
      setBoard(UNAVAILABLE);
    });
  }, []);
  useEffect(() => { loadBoard(); }, [loadBoard]);

  // D206 — the kinds the licence offers, and the one the form will send.
  const offered = kindsOffered(lane);
  const chosen = chosenKind(offered, kind);
  // D208 — the items a content raise can name, from the same lane read.
  const concerns = concernsOffered(lane);

  // D275 — the form refuses a pick with no relation, as the route does.
  const needsRelation = relationMissing(chosen, concerns, concern, relation);

  const submit = async (e) => {
    e.preventDefault();
    if (!subject.trim() || sending || !chosen || needsRelation) return;
    setSending(true);
    setSendError('');
    try {
      await api.branchEscalate({ kind: chosen, subject: subject.trim(), detail: detail.trim() || undefined,
        concerns: concernToSend(chosen, concerns, concern),
        relation: relationToSend(chosen, concerns, concern, relation) });
      setSubject('');
      setDetail('');
      setConcern('');
      setRelation('');
      load();
    } catch (err) {
      reportError('branch-escalate', err);
      // THE SENTENCE BEFORE THE CODE. `err.data.message` is the reason the
      // route wrote for a person, so it is read first whatever builds the
      // thrown error. Before D258 `request()` put a string `error` —
      // here `kind_not_available` — into `err.message`; since D258
      // `err.message` carries the same sentence and `err.code` the code.
      setSendError(err?.data?.message || err?.message || 'The escalation could not be raised.');
    } finally {
      setSending(false);
    }
  };

  const ready = lane && lane !== UNAVAILABLE && lane.available;
  const items = ready ? (lane.items || []) : [];

  const boardReady = board && board !== UNAVAILABLE;
  const boardItems = boardReady ? (board.items || []) : [];
  const assignmentsReady = boardReady && board.assignments?.available === true;
  const assignmentClaim = boardReady
    ? (board.assignments?.reason
      || 'The assignment record was not on this read. That is not a claim that nobody is assigned.')
    : '';
  const inLane = laneFilter ? boardItems.filter((it) => it.lane === laneFilter) : boardItems;
  const viewerId = Number(user?.id);
  const viewerKnown = Number.isInteger(viewerId) && viewerId > 0;
  const mineBlocked = view === 'mine' && (!assignmentsReady || !viewerKnown);
  const shown = mineBlocked
    ? []
    : view === 'past'
      ? inLane.filter((it) => it.sla === 'past')
      : view === 'mine'
        ? inLane.filter((it) => it.assignee && it.assignee.user_id === viewerId)
        : inLane;
  const laneColumns = boardReady ? hurtingLanes(shown, board.lanes) : [];
  const pastCount = boardItems.filter((it) => it.sla === 'past').length;
  const mineCount = assignmentsReady
    ? boardItems.filter((it) => it.assignee && it.assignee.user_id === viewerId).length
    : null;
  const reviewers = assignmentsReady ? board.reviewers : null;

  const togglePicked = (it) => {
    const key = `${it.lane}:${it.id}`;
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectPast = () => {
    const pool = view === 'all' ? inLane : shown;
    const next = new Set();
    for (const it of pool) {
      if (it.sla === 'past') next.add(`${it.lane}:${it.id}`);
    }
    setPicked(next);
  };

  const assignRows = async (rows) => {
    const id = Number(reviewerId);
    if (!Number.isInteger(id) || id <= 0 || rows.length === 0 || assigning) return;
    setAssigning(true);
    setAssignError('');
    try {
      await api.branchApprovalAssign({
        assignee_user_id: id,
        items: rows.map((it) => ({ lane: it.lane, item_id: it.id })),
      });
      setPicked(new Set());
      loadBoard();
    } catch (err) {
      reportError('branch-approval-assign', err);
      setAssignError(err?.message || 'The assignment could not be recorded.');
    } finally {
      setAssigning(false);
    }
  };

  const openHistory = async (it, force) => {
    const key = `${it.lane}:${it.id}`;
    if (!force && historyFor === key) {
      setHistoryFor(null);
      setHistory(null);
      return;
    }
    const seq = historySeq.current + 1;
    historySeq.current = seq;
    setHistoryFor(key);
    setHistory(null);
    try {
      const body = await api.branchApprovalHistory(it.lane, it.id);
      if (historySeq.current !== seq) return;
      setHistory(body);
    } catch (err) {
      if (historySeq.current !== seq) return;
      reportError('branch-approval-history', err);
      setHistory(UNAVAILABLE);
    }
  };

  const pickedRows = boardItems.filter((it) => picked.has(`${it.lane}:${it.id}`));

  // WHAT THE RAIL CAN HONESTLY REPORT (D126): what this page loaded. The count
  // of raised escalations and how many still await an answer are both real
  // reads; the local lanes now contribute their own lines rather than
  // nothing, and a failed read still contributes none — `coverageNote` says
  // which. The rail must never read as "nothing raised" or "nothing waiting".
  const coverage = [
    ...(ready
      ? [
        `${items.length} ${items.length === 1 ? 'escalation' : 'escalations'} raised from this branch`,
        `${items.filter((it) => !it.answer).length} awaiting an answer from HQ`,
      ]
      : []),
    ...(boardReady
      ? [
        `${boardItems.length} open across the eleven lanes`,
        `${pastCount} past the 72-hour SLA`,
      ]
      : []),
  ];

  return (
    <BranchZone
      workspace="Approvals"
      user={user}
      stance="The board reads. Naming a reviewer does not decide a queue."
      coverage={coverage}
      coverageNote={coverage.length ? undefined
        : (lane === UNAVAILABLE && board === UNAVAILABLE
          ? 'Neither the board nor the outbound lane could be read, so there is nothing to read back — this is not a claim that nothing is waiting.'
          : 'Loading this territory\'s approvals…')}
      unavailable={[
        // NARROWED, NOT DELETED (the D111 pattern). The board exists now, so
        // the old line, which promised the read model as future work,
        // became false the moment this shipped. What is still genuinely
        // missing is smaller, and saying the smaller true thing is the point.
        ['An AI-drafted decision note', 'The canvas draws one with its cost. There is no per-branch AI cost figure: only Eadwyn’s two gatewayed task classes name the branch to the gateway (D261), and nothing reads the gateway’s logs back as a cost, so a cost line here would be invented.'],
        ['A reply to HQ', 'The owner has not signed off a thread. There is no thread to reply on: an escalation stays one decision, with an author and a time, and a reply box would write nowhere.'],
      ]}
    >
    <div className="space-y-4" data-testid="branch-approvals-page">
      <header>
        <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[.09em] text-axal-faint">
          <Send size={13} /> S3 · Approvals
        </div>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-axal-ink dark:text-white">
          To HQ
        </h1>
        <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-axal-muted">
          What this territory cannot decide for itself goes to HQ, and HQ&rsquo;s decision comes back
          here. Below it, the eleven lanes this territory does decide, as one board.
        </p>
      </header>

      <Card className="p-4">
        <h2 className="text-[14.5px] font-extrabold tracking-tight">Raise one</h2>
        <form className="mt-3 space-y-3" onSubmit={submit} data-testid="branch-escalate-form">
          <KindPicker offered={offered} chosen={chosen} onChoose={setKind} />
          {/* D208 — for content only: the one kind whose subject is an item
              this branch holds. Every other kind describes itself in words. */}
          {chosen === 'content' && (
            <ConcernsPicker offered={concerns} value={concern} onChoose={(v) => { setConcern(v); setRelation(''); }} />
          )}
          {/* D275 — only beside a pick that will be sent; a new pick clears it. */}
          {concernToSend(chosen, concerns, concern) && (
            <RelationPicker value={relation} onChoose={setRelation} />
          )}
          <input
            className="w-full rounded-xl border border-axal-hairline bg-axal-ground p-2.5 text-[12.5px]"
            placeholder="What is this about?"
            value={subject}
            maxLength={300}
            onChange={(e) => setSubject(e.target.value)}
            data-testid="branch-escalate-subject"
          />
          <textarea
            className="w-full rounded-xl border border-axal-hairline bg-axal-ground p-2.5 text-[12.5px]"
            rows={3}
            placeholder="Anything HQ needs in order to decide (optional)"
            value={detail}
            maxLength={4000}
            onChange={(e) => setDetail(e.target.value)}
          />
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={!subject.trim() || sending || !chosen || needsRelation}
              className="rounded-xl bg-slate-700 px-3 py-2 text-[12px] font-bold text-white disabled:opacity-50 dark:bg-slate-300 dark:text-slate-900"
            >
              {sending ? 'Raising…' : 'Raise to HQ'}
            </button>
            {/* SAID ON THE FORM, because it is the one thing about this screen
                that is different from every other branch write. */}
            <span className="text-[11px] text-axal-faint">
              This stays available while a licence is suspended — it is the appeal path.
            </span>
          </div>
          {sendError && (
            <p className="text-[12px] text-red-700 dark:text-red-300" data-testid="branch-escalate-error">
              {sendError}
            </p>
          )}
        </form>
      </Card>

      <Card className="p-4">
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <h2 className="text-[14.5px] font-extrabold tracking-tight">Raised from here</h2>
          {ready && <span className="text-[11.5px] text-axal-faint">as of {lane.as_of}</span>}
        </div>

        {lane === UNAVAILABLE && (
          <Unreadable
            what="The To-HQ lane"
            claim="This is not a claim that nothing was raised."
            onRetry={load}
          />
        )}
        {lane && lane !== UNAVAILABLE && !lane.available && (
          <p className="text-[12.5px] leading-relaxed text-axal-muted">
            <Unrecorded /> — {lane.reason}
          </p>
        )}
        {ready && items.length === 0 && (
          <p className="text-[12.5px] leading-relaxed text-axal-muted" data-testid="branch-lane-empty">
            Nothing has been raised from this territory. The store exists and is empty, which is not
            the same as a lane that cannot be read.
          </p>
        )}

        {items.length > 0 && (
          <ToHqRaisedList
            items={items}
            kind={hqKind}
            onKind={setHqKind}
            retryingId={retryingId}
            onRetry={(id) => {
              setRetryingId(id);
              api.branchEscalationRetry(id).then(() => {
                setRetryingId(null);
                load();
              }, (e) => {
                reportError('branch-escalation-retry', e);
                setRetryingId(null);
                load();
              });
            }}
          />
        )}
        {/* THE SHAPE, STATED. A reader who expects a conversation should learn
            here that there is not one, rather than by looking for a reply box
            that does not exist. */}
        {ready && (
          <p className="mt-3 text-[11px] leading-relaxed text-axal-faint" data-testid="branch-answer-shape">
            {lane.answer_note}
          </p>
        )}
      </Card>

      {/* ── The eleven lanes, as one board (S3, D130; widened in D215) ── */}
      <Card className="p-4">
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[14.5px] font-extrabold tracking-tight">The work board</h2>
          {boardReady && (
            <span className="text-[11.5px] text-axal-faint" data-testid="branch-board-summary">
              {boardItems.length} open · {pastCount} past SLA
            </span>
          )}
        </div>
        <p className="mb-3 text-[11.5px] leading-relaxed text-axal-muted">
          Every queue this branch decides, in one list ordered by what has waited longest. The list
          is the primary view. The lane board is the second: five lanes, the ones that have waited
          longest. The board reads; each decision is still made in that queue&rsquo;s own console.
          Pick a lane to narrow it.
          {' '}
          <Link to="/admin/spinout-moderation" className="font-semibold text-axal-ink underline">
            Spinout moderation console
          </Link>
          {' '}
          is where an open moderation case is decided.
        </p>

        {board === UNAVAILABLE && (
          <Unreadable
            what="The work board"
            claim="This is not a claim that the queues are empty."
            onRetry={loadBoard}
          />
        )}
        {!board && <p className="text-[12px] text-axal-faint">Loading the queues…</p>}

        {boardReady && (
          <>
            {/* PER-LANE COUNTS, because a lane that answered 0 and a lane that
                could not be read are different facts and must not both render
                as a dash. */}
            <div className="mb-3 flex flex-wrap gap-1.5" data-testid="branch-board-lanes">
              {(board.lanes || []).map((ln) => (
                <button
                  type="button"
                  key={ln.key}
                  onClick={() => setLaneFilter(laneFilter === ln.key ? null : ln.key)}
                  aria-pressed={laneFilter === ln.key}
                  className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                    laneFilter === ln.key ? 'border-slate-700 dark:border-slate-300' : 'border-axal-hairline'
                  }`}
                  data-testid={`branch-lane-${ln.key}`}
                >
                  {ln.label}{' '}
                  {ln.count === null
                    ? <Unrecorded reason="This queue could not be read, so its count is unknown rather than zero.">unreadable</Unrecorded>
                    : <span className="tabular-nums text-axal-muted">{ln.count}</span>}
                </button>
              ))}
            </div>

            {/* WHAT THE BOARD LEAVES OUT, said rather than implied (D215). */}
            {(board.not_laned || []).length > 0 && (
              <details className="mb-3 text-[11px] text-axal-muted" data-testid="branch-board-not-laned">
                <summary className="cursor-pointer">
                  {board.not_laned.length} console pages are not lanes here, because nothing in them waits on an admin
                </summary>
                <ul className="mt-1 space-y-0.5 pl-4">
                  {board.not_laned.map((n) => (
                    <li key={n.label}><span className="font-semibold">{n.label}</span> — {n.reason}</li>
                  ))}
                </ul>
              </details>
            )}

            {board.reason && (
              <p className="mb-3 text-[11.5px] leading-relaxed text-red-700 dark:text-red-300" data-testid="branch-board-gap">
                {board.reason}
              </p>
            )}

            <div className="mb-2 flex gap-1.5" data-testid="branch-board-views">
              {VIEWS.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setView(key)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                    view === key
                      ? 'bg-slate-700 text-white dark:bg-slate-300 dark:text-slate-900'
                      : 'border border-axal-hairline text-axal-muted'
                  }`}
                >
                  {label}
                  {key === 'past' ? ` (${pastCount})` : ''}
                  {key === 'mine' && mineCount !== null ? ` (${mineCount})` : ''}
                </button>
              ))}
            </div>

            <div className="mb-2 flex gap-1.5" data-testid="branch-board-layouts">
              {LAYOUTS.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setLayout(key)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                    layout === key
                      ? 'bg-slate-700 text-white dark:bg-slate-300 dark:text-slate-900'
                      : 'border border-axal-hairline text-axal-muted'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <p className="mb-2 text-[11.5px] leading-relaxed text-axal-muted" data-testid="branch-board-outbound-note">
              Outbound to HQ is the card above. It is not a filter of this board, because those rows are a different store.
            </p>

            <h3 className="text-[13px] font-extrabold tracking-tight" data-testid="branch-assignment-heading">
              Assignment and history
            </h3>
            <p className="mb-2 text-[11.5px] leading-relaxed text-axal-muted">
              Naming a reviewer records who is looking at an item. It does not decide the item.
              History is only those changes.
            </p>

            {assignmentsReady && reviewers === null && (
              <div className="mb-2">
                <Unreadable
                  what="Reviewers"
                  claim={board.reviewers_reason || 'The admin accounts on this territory could not be read.'}
                  onRetry={loadBoard}
                />
              </div>
            )}
            {assignmentsReady && Array.isArray(reviewers) && reviewers.length === 0 && (
              <p className="mb-2 text-[12px] leading-relaxed text-axal-muted" data-testid="branch-board-no-reviewers">
                No active admin is recorded on this territory, so there is nobody to assign.
              </p>
            )}
            {assignmentsReady && Array.isArray(reviewers) && reviewers.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <select
                  className="rounded-lg border border-axal-hairline bg-axal-ground px-2 py-1 text-[12px]"
                  value={reviewerId}
                  onChange={(e) => setReviewerId(e.target.value)}
                  data-testid="branch-board-reviewer"
                >
                  <option value="">Choose a reviewer</option>
                  {reviewers.map((rev) => (
                    <option key={rev.id} value={rev.id}>{rev.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="rounded-lg border border-axal-hairline px-2.5 py-1 text-[11px] font-bold"
                  onClick={selectPast}
                  data-testid="branch-board-select-past"
                >
                  Select past SLA
                </button>
                <button
                  type="button"
                  className="rounded-lg bg-slate-700 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-50 dark:bg-slate-300 dark:text-slate-900"
                  disabled={assigning || !reviewerId || pickedRows.length === 0}
                  onClick={() => assignRows(pickedRows)}
                  data-testid="branch-approval-assign"
                >
                  {assigning ? 'Assigning…' : 'Assign selected'}
                </button>
              </div>
            )}
            {assignError && (
              <p className="mb-2 text-[12px] text-red-700 dark:text-red-300" data-testid="branch-approval-assign-error">
                {assignError}
              </p>
            )}

            {boardReady && !assignmentsReady && view !== 'mine' && (
              <div className="mb-2">
                <Unreadable what="Assignment" claim={assignmentClaim} onRetry={loadBoard} />
              </div>
            )}

            {mineBlocked && (
              !assignmentsReady ? (
                <Unreadable what="Assignment" claim={assignmentClaim} onRetry={loadBoard} />
              ) : (
                <p className="text-[12.5px] leading-relaxed text-axal-muted">
                  This account has no id on the signed-in session, so assigned-to-me cannot be read.
                </p>
              )
            )}

            {!mineBlocked && layout === 'lanes' && (
              laneColumns.length === 0 ? (
                <p className="text-[12.5px] leading-relaxed text-axal-muted" data-testid="branch-lane-board-empty">
                  No readable lane can be a column. An unreadable queue is not drawn as an empty one.
                </p>
              ) : (
                <LaneColumns columns={laneColumns} />
              )
            )}

            {!mineBlocked && layout === 'list' && (shown.length === 0 ? (
              <p className="text-[12.5px] leading-relaxed text-axal-muted" data-testid="branch-board-empty">
                {view === 'past'
                  ? 'Nothing is past the 72-hour SLA.'
                  : view === 'mine'
                    ? 'Nothing on this board is assigned to this account. The record was read.'
                    : laneFilter
                      ? 'This lane is empty. It was read and holds nothing, which is not the same as a lane that could not be read.'
                      : 'Every queue is empty. They were read and hold nothing, which is not the same as a queue that could not be read.'}
              </p>
            ) : (
              <ul className="space-y-1.5" data-testid="branch-board-rows">
                {shown.map((it) => {
                  const console_ = LANE_CONSOLE[it.lane];
                  const rowKey = `${it.lane}:${it.id}`;
                  return (
                    <li
                      key={rowKey}
                      className={`rounded-xl border p-2.5 ${
                        it.sla === 'past'
                          ? 'border-red-300 bg-red-50/60 dark:border-red-500/40 dark:bg-red-500/5'
                          : it.sla === 'due_soon'
                            ? 'border-amber-300 bg-amber-50/60 dark:border-amber-500/40 dark:bg-amber-500/5'
                            : 'border-axal-hairline'
                      }`}
                      data-sla={it.sla}
                    >
                      <div className="flex gap-2">
                        {assignmentsReady && (
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={picked.has(rowKey)}
                            onChange={() => togglePicked(it)}
                            aria-label={`Select ${it.who}`}
                            data-testid={`branch-board-pick-${it.lane}-${it.id}`}
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <span className="text-[12px] font-bold">{it.who}</span>
                            <span className="text-[10.5px] tabular-nums text-axal-faint">
                              {it.age_hours === null
                                ? <Unrecorded reason="This row's timestamp would not parse, so its age is unknown. It sorts last rather than first — an unknown age must not read as the most urgent thing here.">age unknown</Unrecorded>
                                : `${Math.round(it.age_hours)}h old`}
                              {SLA_LABEL[it.sla] ? ` · ${SLA_LABEL[it.sla]}` : ''}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-baseline gap-2 text-[11px] text-axal-muted">
                            <span>{it.what}</span>
                            {console_ ? (
                              <Link className="underline" to={console_.to}>{console_.label} →</Link>
                            ) : (
                              <span className="text-axal-faint">This lane has no registered console.</span>
                            )}
                          </div>
                          {assignmentsReady && (
                            <p className="mt-1 text-[11px] text-axal-muted">
                              {it.assignee
                                ? `Assigned to ${it.assignee.name}`
                                : 'No reviewer is assigned. The record was read.'}
                            </p>
                          )}
                          {assignmentsReady && Array.isArray(reviewers) && reviewers.length > 0 && (
                            <div className="mt-1 flex gap-2">
                              <button
                                type="button"
                                className="rounded-lg border border-axal-hairline px-2 py-0.5 text-[11px] font-bold disabled:opacity-50"
                                disabled={assigning || !reviewerId}
                                onClick={() => assignRows([it])}
                                data-testid={`branch-board-assign-${it.lane}-${it.id}`}
                              >
                                Assign
                              </button>
                              <button
                                type="button"
                                className="rounded-lg border border-axal-hairline px-2 py-0.5 text-[11px] font-bold"
                                onClick={() => openHistory(it)}
                                data-testid={`branch-board-history-${it.lane}-${it.id}`}
                              >
                                {historyFor === rowKey ? 'Hide history' : 'History'}
                              </button>
                            </div>
                          )}
                          {historyFor === rowKey && (
                            <HistoryPanel history={history} onRetry={() => openHistory(it, true)} />
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ))}
          </>
        )}
      </Card>
    </div>
    </BranchZone>
  );
}
