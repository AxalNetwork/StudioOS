/**
 * D7731 (#7731, canvas `design/incoming/Research Markets Market Study Page.dc.html`,
 * D7703-p2 RST-08 A to D, RST-14 K) — Evidence and findings, the sixth study section.
 *
 * FIND. One country and one activity code from a study segment, as stored, and
 * an optional year, searched through the observation store (D7716). A search
 * that holds nothing says so and names the missing part from two wider reads
 * the Worker answers; it never shows a number. INSPECT opens the observation
 * inspector (#7718) unchanged.
 *
 * ATTACH AND REMOVE go through the study references (D7721): the Worker reads
 * the record itself and pins it. The attached references stand in five kinds
 * of figure, each with its word, placed by `studyEvidenceRead.js` from the
 * reference's type and what an observation counts.
 *
 * MARK. An attached reference or a finding is linked to a study question as
 * supporting, contradicting or context, through the question link routes
 * (D7720); contradicting is drawn beside supporting. The findings store is not
 * changed. The Evidence and Findings tabs are linked, not rebuilt. An archived
 * project is read-only.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Sheet from '../../../../ui/Sheet.jsx';
import { DataState, StateChip } from '../../../../ui/Honesty.jsx';
import { researchObservationsApi } from '../../../../lib/api/researchObservations.js';
import { researchStudyRefsApi } from '../../../../lib/api/researchStudyRefs.js';
import { researchStudyQuestionsApi } from '../../../../lib/api/researchStudyQuestions.js';
import { researchProjectFindingsApi } from '../../../../lib/api/researchProjectFindings.js';
import { researchStudyStatusApi } from '../../../../lib/api/researchStudyStatus.js';
import ObservationInspector from '../../observations/ObservationInspector.jsx';
import { reading } from '../../observations/observationRead.js';
import { eligibleFindings } from '../StudyQuestions.jsx';
import { CARD, DD, DT, H2, INPUT, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from '../StudyParts.jsx';
import { studyHref } from '../studyModel.js';
import {
  DIRECTIONS, FIGURE_KINDS, attachBody, countsWords, figureOf, figureWords, groupRefs, linkBody, linksByRef,
  missingPart, nothingHeld, wideTotal, reviewByRef, reviewWords, questionEvidence, refKindWord, refStateView, scopeGaps, searchFilters, searchableSegments,
} from '../studyEvidenceRead.js';

const TOPICS = {
  customer_definition: 'Customer definition', demand: 'Demand', size: 'Size',
  competition: 'Competition', pricing: 'Pricing', channels: 'Channels', risks: 'Risks',
};
const projectHref = (uid, tab) => `/research/projects/${encodeURIComponent(uid)}/${tab}`;

/** Every live reference, page by page; a short page before the total is a failed read, never fewer references. */
async function allRefs(projectUid) {
  const refs = [];
  for (;;) {
    const page = await researchStudyRefsApi.list(projectUid, { limit: 100, offset: refs.length });
    if (!Array.isArray(page?.refs) || !Number.isInteger(page?.total)) throw new Error('The study references could not be read.');
    refs.push(...page.refs);
    if (refs.length >= page.total) return refs;
    if (!page.refs.length) throw new Error('The study references could not be read.');
  }
}

function useRead(reader, key) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({});
  useEffect(() => {
    let live = true;
    setState((s) => ({ value: s.value }));
    if (key == null) return undefined;
    reader(key).then((value) => { if (live) setState({ value }); }, (error) => { if (live) setState({ error }); });
    return () => { live = false; };
  }, [reader, key, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}

const refusedError = (e) => e?.status >= 400 && e?.status < 500 && e?.status !== 429;
function Problem({ error, what, retry }) {
  return <DataState state={refusedError(error) ? 'refused' : 'unavailable'} what={what} size="block"
    claim={error?.message} onRetry={refusedError(error) ? undefined : retry} announce="always" />;
}

function KindTag({ kind }) {
  const k = FIGURE_KINDS.find((f) => f.key === kind);
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-axal-hairline px-2 py-px text-[11.5px] font-bold text-axal-ink dark:border-gray-600 dark:text-gray-100"
      data-testid={`figure-kind-${kind}`}>
      <i aria-hidden="true" className="not-italic">{k.glyph}</i>{k.label}
    </span>
  );
}

function Caveat({ children }) {
  return children ? <span className="text-[12px] font-semibold text-amber-800 dark:text-amber-300" data-testid="figure-caveat">{children}</span> : null;
}

// ---- RST-08 A: find an observation -------------------------------------------------------

function FindObservation({ projectUid, data, attachedIds, archived, onInspect, onAttach }) {
  const segments = useMemo(() => searchableSegments(data), [data]);
  const [segUid, setSegUid] = useState(segments[0]?.uid ?? '');
  const segment = segments.find((s) => s.uid === segUid) ?? segments[0] ?? null;
  const [country, setCountry] = useState('');
  const [code, setCode] = useState('');
  const [year, setYear] = useState('');
  const [search, setSearch] = useState({ status: 'idle' });
  // Every search and every change of scope takes a new number; a reply for an older number is dropped, so results
  // and the "nothing held" sentence only ever describe the segment, country, code and year now selected.
  const seq = useRef(0);
  const reset = () => { seq.current += 1; setSearch({ status: 'idle' }); };
  useEffect(() => { reset(); setCountry(segment?.countries[0] ?? ''); setCode(segment?.codes[0] ?? ''); }, [segment?.uid]); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (set) => (e) => { reset(); set(e.target.value); };

  const gaps = scopeGaps(segment);
  const run = async () => {
    const filters = searchFilters({ country, code, year });
    if (!filters) return;
    const mine = ++seq.current;
    const live = () => seq.current === mine;
    if (filters.error) { setSearch({ status: 'invalid', message: filters.error }); return; }
    setSearch({ status: 'loading' });
    try {
      const page = await researchObservationsApi.list(filters);
      if (!live()) return;
      if (!Array.isArray(page?.items) || !Number.isInteger(page?.total)) throw new Error('The observation search could not be read.');
      if (page.items.length) { setSearch({ status: 'ok', items: page.items, total: page.total }); return; }
      // What is missing is named only from wider reads the Worker answered; an unreadable one is Unavailable, never 0.
      const wide = (f) => researchObservationsApi.list({ ...f, limit: 1 }).then(wideTotal);
      const { period_from: _f, period_to: _t, ...noPeriod } = filters;
      const { industry_code: _c, ...noCode } = noPeriod;
      const withoutPeriod = year ? await wide(noPeriod) : 0;
      if (!live()) return;
      const withoutCode = withoutPeriod > 0 ? 0 : await wide(noCode);
      if (!live()) return;
      setSearch({ status: 'empty', words: nothingHeld({ country, code, year, missing: missingPart({ year, withoutPeriod, withoutCode }) }) });
    } catch (error) {
      if (live()) setSearch({ status: 'failed', error });
    }
  };

  return (
    <section className={CARD} aria-labelledby="evidence-find-h" data-testid="evidence-find">
      <div>
        <h3 id="evidence-find-h" className={H2}>Find an observation</h3>
        <p className={MUTED}>Published figures for the study’s customer countries, industry codes and a period. Each says what it counts and when it was measured.</p>
      </div>
      {!segment ? (
        <div className="flex flex-col items-start gap-2" data-testid="evidence-find-no-segment">
          <DataState state="none">No segment recorded.</DataState>
          <p className={DD}>Missing: the geography and the activity code. Add a segment with its customer countries and industry codes on Scope.</p>
          <Link className={SECONDARY} to={studyHref(projectUid, 'scope')}>Open Scope</Link>
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
            <label className="grid gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-200">Segment
              <select className={INPUT} value={segment.uid} onChange={change(setSegUid)} data-testid="select-evidence-segment">
                {segments.map((s) => <option key={s.uid} value={s.uid}>{s.name}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-200">Customer country
              <select className={INPUT} value={country} disabled={!segment.countries.length} onChange={change(setCountry)} data-testid="select-evidence-country">
                {segment.countries.length ? segment.countries.map((c) => <option key={c} value={c}>{c}</option>) : <option value="">None recorded</option>}
              </select>
            </label>
            <label className="grid gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-200">Industry code{segment.scheme ? ` · ${segment.scheme}` : ''}
              <select className={INPUT} value={code} disabled={!segment.codes.length} onChange={change(setCode)} data-testid="select-evidence-code">
                {segment.codes.length ? segment.codes.map((c) => <option key={c} value={c}>{c}</option>) : <option value="">None recorded</option>}
              </select>
            </label>
            <label className="grid gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-200">Period
              <input className={INPUT} value={year} inputMode="numeric" maxLength={4} placeholder="Any year" onChange={change(setYear)} data-testid="input-evidence-year" />
            </label>
            <button type="button" className={PRIMARY} disabled={gaps.length > 0 || search.status === 'loading'} onClick={run} data-testid="button-evidence-find">Find</button>
          </div>
          {gaps.length ? (
            <p className={DD} data-testid="evidence-scope-gaps">
              Missing: the {gaps.join(' and the ')}. {segment.name} records {gaps.length === 2 ? 'neither' : 'no'} {gaps.join(' nor ')}; add {gaps.length === 2 ? 'them' : 'it'} on <Link className="underline" to={studyHref(projectUid, 'scope')}>Scope</Link>. No search is run and no number is shown.
            </p>
          ) : null}
        </>
      )}
      {search.status === 'loading' ? <DataState state="loading" size="block" /> : null}
      {search.status === 'invalid' ? <p role="alert" className="text-[12.5px] text-rose-800 dark:text-rose-300">{search.message}</p> : null}
      {search.status === 'failed' ? (
        <Problem error={search.error} what="The observation search" retry={run} />
      ) : null}
      {search.status === 'empty' ? (
        <div role="status" className="flex flex-col gap-1 rounded-lg bg-axal-ground p-3 text-[13px] text-axal-ink dark:bg-gray-800 dark:text-gray-100" data-testid="evidence-nothing-held">
          <b>{search.words.head}</b>
          <span>{search.words.missing} No placeholder number is shown.</span>
        </div>
      ) : null}
      {search.status === 'ok' ? (
        <ObservationResults items={search.items} total={search.total} attachedIds={attachedIds} archived={archived} onInspect={onInspect} onAttach={onAttach} />
      ) : null}
    </section>
  );
}

function ObservationResults({ items, total, attachedIds, archived, onInspect, onAttach }) {
  return (
    <div className="flex flex-col gap-2" data-testid="evidence-results">
      <span className={MUTED}>{items.length} of {total} {total === 1 ? 'observation' : 'observations'}</span>
      <ul className="flex flex-col divide-y divide-axal-hairline rounded-lg border border-axal-hairline dark:divide-gray-700 dark:border-gray-700">
        {items.map((o) => {
          const fig = figureOf({ state: 'ok', kind: 'market_observation', pinned: o });
          const attached = attachedIds.has(String(o.id));
          return (
            <li key={o.id} className="grid gap-2 p-3 text-[13px] text-axal-ink lg:grid-cols-5 dark:text-gray-100" data-testid={`evidence-result-${o.id}`}>
              <div className="flex min-w-0 flex-col items-start gap-1">
                <button type="button" className={`${TEXT_BTN} min-h-0 px-0 text-left`} onClick={() => onInspect(o.id)} data-testid={`button-inspect-${o.id}`}>
                  {o.metric_label || o.metric_key}{o.industry_code ? ` · ${o.industry_code}` : ''}
                </button>
                {fig ? <KindTag kind={fig.kind} /> : null}
              </div>
              <div className="flex flex-col gap-0.5">
                <b className="font-mono">{figureWords(o)}</b>
                <Caveat>{fig?.caveat}</Caveat>
              </div>
              <div className="flex flex-col"><span className={DT}>What it counts</span>{countsWords(o) || <DataState state="not_recorded" />}</div>
              <div className="flex flex-col">{o.geography_code}<small className={MUTED}>period {o.period}</small></div>
              <div className="flex flex-col items-start gap-1">
                <StateChip kind="not_applicable" label={reading('observation_status', o.observation_status) || 'Status not recorded'} />
                <span className="text-[12px]">{o.source_name}</span>
                {attached ? <StateChip kind="not_applicable" label="Attached" data-testid={`evidence-attached-${o.id}`} />
                  : archived ? null
                    : <button type="button" className={SECONDARY} onClick={() => onAttach(o)} data-testid={`button-attach-${o.id}`}>Attach to this study</button>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AttachSheet({ observation, segments, onClose, onSave }) {
  const fig = figureOf({ state: 'ok', kind: 'market_observation', pinned: observation });
  const [draft, setDraft] = useState({ topic: 'size', segment_uid: segments[0]?.uid ?? '', note: '', quality_rationale: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await onSave(attachBody(observation.id, draft)); } catch (err) { setError(err); setBusy(false); }
  };
  return (
    <Sheet title="Attach to this study" onClose={busy ? undefined : onClose}>
      <form className="grid gap-3 p-1" onSubmit={save} data-testid="evidence-attach-sheet">
        <p className={MUTED}>{[observation.metric_label, observation.industry_code, observation.geography_code, observation.period].filter(Boolean).join(' · ')} · {figureWords(observation)} · {observation.source_name}</p>
        {fig ? <div className="flex flex-wrap items-center gap-2"><KindTag kind={fig.kind} /><span className={MUTED}>kind of figure, from what the observation counts</span></div> : null}
        <Caveat>{fig?.caveat}</Caveat>
        <label className="grid gap-1 text-[12px] font-semibold">Topic
          <select className={INPUT} value={draft.topic} onChange={set('topic')}>{Object.entries(TOPICS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label className="grid gap-1 text-[12px] font-semibold">Segment
          <select className={INPUT} value={draft.segment_uid} onChange={set('segment_uid')}>
            <option value="">No segment</option>
            {segments.map((s) => <option key={s.uid} value={s.uid}>{s.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-[12px] font-semibold">Note<textarea className={INPUT} rows={2} maxLength={2000} value={draft.note} onChange={set('note')} /></label>
        <label className="grid gap-1 text-[12px] font-semibold">Quality rationale<textarea className={INPUT} rows={2} maxLength={2000} value={draft.quality_rationale} onChange={set('quality_rationale')} /></label>
        <p className={MUTED}>Pins this edition. If a later value arrives the study says “A newer version exists” and changes nothing by itself.</p>
        {error ? <p role="alert" className="text-[12.5px] text-rose-800 dark:text-rose-300">{error.message || 'The reference could not be attached.'}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={SECONDARY} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy} data-testid="button-attach-save">{busy ? 'Attaching…' : 'Attach'}</button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * The inspector for one observation, read as the Geography profile reads it (D7718): the observation and its
 * revisions, and the catalogue's definition of its metric. A failed read is Unavailable with Retry, never a sheet of
 * Not recorded.
 */
async function readInspected(id) {
  const [detail, catalogue] = await Promise.all([researchObservationsApi.one(id), researchObservationsApi.metrics()]);
  if (!detail?.observation) throw new Error('The observation could not be read.');
  const o = detail.observation;
  const metric = (catalogue?.items ?? []).find((m) => m.metric_key === o.metric_key && m.source_id === o.source_id);
  const next = (detail.revisions ?? []).find((r) => r.position === 'newer');
  return { ...o, definition: metric?.definition, replacedBy: next?.id ?? 'None' };
}

function InspectObservation({ id, onClose }) {
  const read = useRead(readInspected, id);
  if (read.value) return <ObservationInspector observation={read.value} onClose={onClose} />;
  return (
    <Sheet title="Observation" onClose={onClose}>
      <div className="p-4" data-testid="evidence-inspect-state">
        {read.error ? <Problem error={read.error} what="The observation" retry={read.retry} /> : <DataState state="loading" size="block" what="The observation" />}
      </div>
    </Sheet>
  );
}

// ---- RST-08 B and D: the attached references ---------------------------------------------

/** What the Worker's needs-review read says of one reference, and Acknowledge when it allows it. */
function ReviewNote({ flag, archived, busy, onAcknowledge }) {
  if (!flag) return null;
  return (
    <div className="flex flex-col items-start gap-1 rounded-md border border-dashed border-amber-400 p-2 dark:border-amber-500/60" data-testid={`evidence-review-${flag.ref_uid}`}>
      <StateChip kind="stale" label="Needs review" />
      {reviewWords(flag).map((w) => <span key={w} className="text-[12px] text-axal-ink dark:text-gray-200">{w}</span>)}
      {flag.can_acknowledge && !archived
        ? <button type="button" className={TEXT_BTN} disabled={busy} onClick={() => onAcknowledge(flag)} data-testid={`button-acknowledge-${flag.ref_uid}`}>Acknowledge</button>
        : null}
    </div>
  );
}

function RefCard({ ref, caveat, links, review, archived, busy, onRemove, onInspect, onMark, onAcknowledge }) {
  const p = ref.pinned || {};
  const isObs = ref.kind === 'market_observation';
  const sub = isObs
    ? [`Period measured ${p.period ?? 'not recorded'}`, p.retrieved_at ? `retrieved ${String(p.retrieved_at).slice(0, 10)}` : null, p.source_name, `topic ${TOPICS[ref.topic] ?? ref.topic}`]
    : [refKindWord(ref.kind), `topic ${TOPICS[ref.topic] ?? ref.topic}`];
  return (
    <article className="flex flex-col gap-1.5 rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid={`evidence-ref-${ref.uid}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <b className="break-words text-[13px] text-axal-ink dark:text-white">{ref.source_label || ref.label}{isObs ? ` · ${figureWords(p)}` : ''}</b>
          <div className={MUTED}>{sub.filter(Boolean).join(' · ')}</div>
        </div>
        {archived ? null : <button type="button" className={SECONDARY} disabled={busy} onClick={() => onRemove(ref)} data-testid={`button-remove-ref-${ref.uid}`}>Remove</button>}
      </div>
      {ref.is_current === false && !review ? <StateChip kind="stale" label={`A newer version exists: ${ref.current_version ?? 'not recorded'}`} className="self-start" /> : null}
      <ReviewNote flag={review} archived={archived} busy={busy} onAcknowledge={onAcknowledge} />
      <Caveat>{caveat}</Caveat>
      {ref.note ? <span className="text-[12px] text-axal-ink dark:text-gray-200"><b>Note:</b> {ref.note}</span> : null}
      {links?.length ? (
        <span className={MUTED} data-testid={`evidence-ref-links-${ref.uid}`}>
          {links.map(({ question, link }) => `${DIRECTIONS.find((d) => d.value === link.direction)?.label ?? link.direction} · ${question.text}`).join(' · ')}
        </span>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {isObs ? <button type="button" className={TEXT_BTN} onClick={() => onInspect(ref.pinned_version)} data-testid={`button-inspect-ref-${ref.uid}`}>Inspect</button> : null}
        {archived ? null : <button type="button" className={TEXT_BTN} onClick={() => onMark({ type: 'reference', uid: ref.uid })} data-testid={`button-mark-ref-${ref.uid}`}>Mark for a question</button>}
      </div>
    </article>
  );
}

function RefStateCard({ ref, archived, busy, onRemove, retry }) {
  const v = refStateView(ref);
  return (
    <article className="flex flex-col items-start gap-1.5 rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid={`evidence-ref-state-${ref.uid}`} data-ref-state={v.state}>
      {v.state === 'refused' ? <StateChip kind="refused" />
        : v.state === 'gone' ? <StateChip kind="not_recorded" label="No longer available" />
          : v.state === 'not_available' ? <StateChip kind="not_applicable" label="Not available yet" />
            : <DataState state="unavailable" what="This reference" onRetry={retry} />}
      <b className="text-[13px] text-axal-ink dark:text-white">{v.kindWord}</b>
      <small className={MUTED}>{v.sentence}{v.added ? ` Attached ${String(v.added).slice(0, 10)}.` : ''}</small>
      {archived || v.state === 'unavailable' ? null : <button type="button" className={SECONDARY} disabled={busy} onClick={() => onRemove(ref)}>Remove</button>}
    </article>
  );
}

function AttachedRefs({ refs, links, reviews, reviewRead, archived, busy, onRemove, onInspect, onMark, onAcknowledge, retry }) {
  const { groups, other, states } = groupRefs(refs);
  return (
    <section className={CARD} aria-labelledby="evidence-attached-h" data-testid="evidence-attached">
      <div>
        <h3 id="evidence-attached-h" className={H2}>Attached references</h3>
        <p className={MUTED}>Five kinds of figure, each with its word. A modelled figure is never shown as an observation.</p>
      </div>
      {reviewRead.error ? <Problem error={reviewRead.error} what="What needs review" retry={reviewRead.retry} /> : null}
      {!refs.length ? <DataState state="none" size="block">No reference attached.</DataState> : null}
      <div className="grid gap-3 lg:grid-cols-2">
        {FIGURE_KINDS.map((k) => (
          <div key={k.key} className="flex min-w-0 flex-col gap-2" data-testid={`evidence-group-${k.key}`}>
            <h4 className="flex items-center gap-2"><KindTag kind={k.key} /><span className={MUTED}>{groups[k.key].length}</span></h4>
            {groups[k.key].length ? groups[k.key].map(({ ref, caveat }) => (
              <RefCard key={ref.uid} ref={ref} caveat={caveat} links={links.get(ref.uid)} review={reviews.get(ref.uid)} archived={archived} busy={busy} onRemove={onRemove} onInspect={onInspect} onMark={onMark} onAcknowledge={onAcknowledge} />
            )) : <DataState state="none">None attached</DataState>}
          </div>
        ))}
        {other.length ? (
          <div className="flex min-w-0 flex-col gap-2" data-testid="evidence-group-other">
            <h4 className={DT}>Other references · {other.length}</h4>
            {other.map((ref) => <RefCard key={ref.uid} ref={ref} links={links.get(ref.uid)} review={reviews.get(ref.uid)} archived={archived} busy={busy} onRemove={onRemove} onInspect={onInspect} onMark={onMark} onAcknowledge={onAcknowledge} />)}
          </div>
        ) : null}
      </div>
      {states.length ? (
        <div className="flex flex-col gap-2" data-testid="evidence-ref-states">
          <h4 className={DT}>References that cannot be read · none shows a field of the record</h4>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {states.map((ref) => <RefStateCard key={ref.uid} ref={ref} archived={archived} busy={busy} onRemove={onRemove} retry={retry} />)}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function AcknowledgeSheet({ flag, onClose, onSave }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async (e) => {
    e.preventDefault();
    if (!note.trim()) return;
    setBusy(true); setError(null);
    try { await onSave(flag, note.trim()); } catch (err) { setError(err); setBusy(false); }
  };
  return (
    <Sheet title="Acknowledge the change" onClose={busy ? undefined : onClose}>
      <form className="grid gap-3 p-1" onSubmit={save} data-testid="evidence-acknowledge-sheet">
        {reviewWords(flag).map((w) => <p key={w} className={DD}>{w}</p>)}
        <p className={MUTED}>{flag.reasons?.includes('newer_version') ? 'The reference is re-pinned to the current version. ' : 'The pin stays; your note records what you saw. '}The questions and decisions it supports keep their links.</p>
        <label className="grid gap-1 text-[12px] font-semibold">Your note (required)
          <textarea className={INPUT} rows={3} maxLength={2000} required value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error ? <p role="alert" className="text-[12.5px] text-rose-800 dark:text-rose-300">{error.message || 'The acknowledgement could not be saved.'}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={SECONDARY} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !note.trim()} data-testid="button-acknowledge-save">{busy ? 'Saving…' : 'Acknowledge'}</button>
        </div>
      </form>
    </Sheet>
  );
}

// ---- RST-08 C: mark for a question ------------------------------------------------------

function MarkSheet({ target, refs, findings, questions, onClose, onSave }) {
  const options = [
    ...refs.filter((r) => r.state === 'ok').map((r) => ({ type: 'reference', uid: r.uid, label: `${refKindWord(r.kind)} · ${r.source_label || r.label}` })),
    ...findings.map((f) => ({ type: 'finding', uid: f.uid, label: `${f.kindWord?.label ?? 'Finding'} · ${f.text}` })),
  ];
  const [pick, setPick] = useState(target ? `${target.type}:${target.uid}` : '');
  const [questionUid, setQuestionUid] = useState(questions[0]?.uid ?? '');
  const [direction, setDirection] = useState('supports');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const chosen = options.find((o) => `${o.type}:${o.uid}` === pick);
  const question = questions.find((q) => q.uid === questionUid);
  const save = async (e) => {
    e.preventDefault();
    if (!chosen || !question) return;
    setBusy(true); setError(null);
    try { await onSave(question, linkBody(chosen, direction, note, question.version)); } catch (err) { setError(err); setBusy(false); }
  };
  return (
    <Sheet title="Mark for a question" onClose={busy ? undefined : onClose}>
      <form className="grid gap-3 p-1" onSubmit={save} data-testid="evidence-mark-sheet">
        <label className="grid gap-1 text-[12px] font-semibold">Evidence
          <select className={INPUT} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose a reference or a finding</option>
            {options.map((o) => <option key={`${o.type}:${o.uid}`} value={`${o.type}:${o.uid}`}>{o.label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-[12px] font-semibold">Question
          <select className={INPUT} value={questionUid} onChange={(e) => setQuestionUid(e.target.value)}>
            {questions.map((q) => <option key={q.uid} value={q.uid}>{TOPICS[q.topic] ?? q.topic} · {q.text}</option>)}
          </select>
        </label>
        <fieldset className="grid gap-1">
          <legend className="text-[12px] font-semibold">Direction</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Direction">
            {DIRECTIONS.map((d) => (
              <label key={d.value} className={`${SECONDARY} cursor-pointer ${direction === d.value ? 'border-violet-600 dark:border-violet-400' : ''}`}>
                <input type="radio" className="sr-only" name="evidence-direction" value={d.value} checked={direction === d.value} onChange={() => setDirection(d.value)} />{d.label}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="grid gap-1 text-[12px] font-semibold">Your note<textarea className={INPUT} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <p className={MUTED}>Contradicting evidence sits beside supporting evidence on the question. A finding gains no field of its own.</p>
        {error ? <p role="alert" className="text-[12.5px] text-rose-800 dark:text-rose-300">{error.message || 'The link could not be saved.'}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={SECONDARY} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !chosen || !question} data-testid="button-mark-save">{busy ? 'Saving…' : 'Mark'}</button>
        </div>
      </form>
    </Sheet>
  );
}

function QuestionBoard({ questions, refs, findings, archived, busy, onUnlink, onMark }) {
  const refsByUid = new Map(refs.map((r) => [r.uid, r]));
  const findingsByUid = new Map(findings.map((f) => [f.uid, f]));
  return (
    <section className={CARD} aria-labelledby="evidence-questions-h" data-testid="evidence-questions">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="evidence-questions-h" className={H2}>Evidence for each question</h3>
        {archived || !questions.length ? null : <button type="button" className={SECONDARY} onClick={() => onMark(null)} data-testid="button-mark-open">Mark for a question</button>}
      </div>
      {!questions.length ? <DataState state="none" size="block">No question yet. Add questions on Scope and questions.</DataState> : null}
      {questions.map((q) => {
        const by = questionEvidence(q, refsByUid, findingsByUid);
        return (
          <article key={q.uid} className="flex flex-col gap-2 border-t border-axal-hairline pt-3 dark:border-gray-700" data-testid={`evidence-question-${q.uid}`}>
            <b className="text-[13px] text-axal-ink dark:text-white">{TOPICS[q.topic] ?? q.topic} · {q.text}</b>
            <div className="grid gap-2 sm:grid-cols-2">
              {DIRECTIONS.map((d) => (
                <div key={d.value} className={`flex min-w-0 flex-col gap-1.5 ${d.value === 'context' ? 'sm:col-span-2' : ''}`} data-testid={`evidence-question-${q.uid}-${d.value}`}>
                  <h4 className={DT}>{d.heading} · {by[d.value].filter((r) => r.live).length}</h4>
                  {by[d.value].length ? by[d.value].map(({ link, label, live }) => (
                    <div key={link.uid} className={`flex flex-wrap items-center justify-between gap-1 rounded-md border px-2 py-1.5 text-[12.5px] ${d.value === 'contradicts' ? 'border-rose-300 dark:border-rose-800' : d.value === 'supports' ? 'border-emerald-300 dark:border-emerald-800' : 'border-axal-hairline dark:border-gray-700'}`}
                      data-testid={`evidence-link-${link.uid}`} data-live={live ? 'true' : 'false'}>
                      <span className={live ? 'text-axal-ink dark:text-gray-100' : 'text-axal-muted line-through dark:text-gray-400'}>{label}</span>
                      {archived ? null : <button type="button" className={TEXT_BTN} disabled={busy} onClick={() => onUnlink(q, link)}>Remove link</button>}
                    </div>
                  )) : <DataState state="none">None</DataState>}
                </div>
              ))}
            </div>
          </article>
        );
      })}
    </section>
  );
}

// ---- The section -----------------------------------------------------------------------

export default function EvidenceAndFindings({ projectUid, data, archived }) {
  const hasStudy = Boolean(data?.study);
  const refsRead = useRead(allRefs, hasStudy ? projectUid : null);
  const questionsRead = useRead(researchStudyQuestionsApi.list, hasStudy ? projectUid : null);
  const findingsRead = useRead(researchProjectFindingsApi.list, hasStudy ? projectUid : null);
  const reviewRead = useRead(researchStudyStatusApi.needsReview, hasStudy ? projectUid : null);
  const [ack, setAck] = useState(null);
  const [inspect, setInspect] = useState(null);
  const [attach, setAttach] = useState(null);
  const [mark, setMark] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);

  const refs = refsRead.value ?? [];
  const questions = Array.isArray(questionsRead.value?.questions) ? questionsRead.value.questions : [];
  const findings = findingsRead.value ? eligibleFindings({ status: 'ok', value: findingsRead.value }) : [];
  const links = useMemo(() => linksByRef(questions), [questions]);
  const attachedIds = useMemo(() => new Set(refs.filter((r) => r.kind === 'market_observation').map((r) => String(r.pinned_version))), [refs]);
  const segments = useMemo(() => searchableSegments(data), [data]);
  const reviews = useMemo(() => reviewByRef(reviewRead.value), [reviewRead.value]);

  if (!hasStudy) {
    return (
      <section className={`${CARD} items-start`} data-testid="evidence-no-study">
        <h3 className={H2}>Evidence and findings</h3>
        <DataState state="none">This project has no study.</DataState>
        {archived ? null : <Link className={PRIMARY} to={studyHref(projectUid, 'scope')}>Start a study</Link>}
      </section>
    );
  }

  const write = async (fn) => {
    setBusy(true); setFailure(null);
    try { await fn(); } catch (error) { setFailure(error); }
    finally { setBusy(false); refsRead.retry(); questionsRead.retry(); reviewRead.retry(); }
  };
  const remove = (ref) => write(() => researchStudyRefsApi.remove(projectUid, ref.uid));
  const unlink = (q, link) => write(() => researchStudyQuestionsApi.removeLink(projectUid, q.uid, link.uid, q.version));

  return (
    <div className="flex flex-col gap-4" data-testid="study-evidence">
      <div className="flex flex-col gap-1">
        <h3 className={`${H2} text-[18px]`}>Evidence and findings</h3>
        <p className={MUTED}>Find published figures for this study, attach them, and mark what supports or contradicts each question.</p>
      </div>
      {failure ? <p role="alert" className="text-[12.5px] text-rose-800 dark:text-rose-300" data-testid="evidence-write-failed">{failure.message || 'The change could not be saved.'}</p> : null}
      <FindObservation projectUid={projectUid} data={data} attachedIds={attachedIds} archived={archived} onInspect={setInspect} onAttach={setAttach} />
      {refsRead.error ? (
        <section className={CARD}><Problem error={refsRead.error} what="The attached references" retry={refsRead.retry} /></section>
      ) : refsRead.value === undefined ? (
        <section className={CARD}><DataState state="loading" size="block" /></section>
      ) : (
        <AttachedRefs refs={refs} links={links} reviews={reviews} reviewRead={reviewRead} archived={archived} busy={busy} onRemove={remove} onInspect={setInspect} onMark={setMark} onAcknowledge={setAck} retry={refsRead.retry} />
      )}
      {questionsRead.error ? (
        <section className={CARD}><Problem error={questionsRead.error} what="The study questions" retry={questionsRead.retry} /></section>
      ) : questionsRead.value === undefined ? (
        <section className={CARD}><DataState state="loading" size="block" /></section>
      ) : (
        <QuestionBoard questions={questions} refs={refs} findings={findings} archived={archived} busy={busy} onUnlink={unlink} onMark={setMark} />
      )}
      <section className={`${CARD} sm:flex-row sm:flex-wrap sm:items-center sm:justify-between`} data-testid="evidence-tabs">
        <div>
          <b className="text-[13px] text-axal-ink dark:text-white">The Evidence and Findings tabs stay as built.</b>
          <p className={MUTED}>Documents and their index live in Evidence; findings and their citations live in Findings.</p>
          {findingsRead.error ? <Problem error={findingsRead.error} what="Findings" retry={findingsRead.retry} /> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link className={SECONDARY} to={projectHref(projectUid, 'evidence')} data-testid="link-open-evidence">Open Evidence</Link>
          <Link className={SECONDARY} to={projectHref(projectUid, 'findings')} data-testid="link-open-findings">Open Findings</Link>
        </div>
      </section>
      {inspect ? <InspectObservation id={inspect} onClose={() => setInspect(null)} /> : null}
      {attach ? (
        <AttachSheet observation={attach} segments={segments} onClose={() => setAttach(null)}
          onSave={async (body) => { await researchStudyRefsApi.add(projectUid, body); setAttach(null); refsRead.retry(); questionsRead.retry(); reviewRead.retry(); }} />
      ) : null}
      {ack ? (
        <AcknowledgeSheet flag={ack} onClose={() => setAck(null)}
          onSave={async (flag, note) => { await researchStudyStatusApi.acknowledge(projectUid, flag.ref_uid, note); setAck(null); refsRead.retry(); questionsRead.retry(); reviewRead.retry(); }} />
      ) : null}
      {mark !== undefined ? (
        <MarkSheet target={mark} refs={refs} findings={findings} questions={questions} onClose={() => setMark(undefined)}
          onSave={async (q, body) => { await researchStudyQuestionsApi.addLink(projectUid, q.uid, body); setMark(undefined); questionsRead.retry(); }} />
      ) : null}
    </div>
  );
}
