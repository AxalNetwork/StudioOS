/**
 * D7755 (#7755) — the pieces the Columns, Promote and Report boards share (FND-I10 to FND-I12): one read with its
 * states kept apart, the terms on a source, the ways a write ends, and a source's held columns and flag counts. A
 * read that fails is reported by a fixed sentence only; nothing here draws a record's value or counts anything.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DataState, Pill, Unrecorded } from '../../../ui';
import { researchSourceImportsApi } from '../../../lib/api/researchSourceImports.js';
import { researchSourceRulesApi } from '../../../lib/api/researchSourceRules.js';
import { reportError } from '../../../lib/log';
import { SENTENCES, workerCount } from './mappingModel';
import { RULE_SENTENCES, flagRows, readOutcome, termsState } from './promotionModel';
import { Table, foot, mono } from './consoleKit';

export const bodyText = 'text-[13px] text-axal-ink dark:text-gray-100';
export const dlCls = `grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 ${bodyText}`;
/** A figure as the Worker sent it, or Not recorded. */
export const figure = (v, reason) => { const c = workerCount(v); return c === null ? <Unrecorded reason={reason} /> : c.toLocaleString('en-US'); };

/**
 * One read. `where` completes the report's scope, `researchSource…`. `state`: idle (nothing asked), loading, ok, refused (the gate), answered (the Worker said why not) or
 * unavailable. `load({ quiet: true })` keeps what is drawn until the new answer; an answer to an older question is dropped.
 */
export function useSourceRead(ask, sentences, where) {
  const [read, setRead] = useState({ state: ask ? 'loading' : 'idle', data: null });
  const turn = useRef(0);
  const load = useCallback(async ({ quiet = false } = {}) => {
    const mine = ++turn.current;
    if (!ask) { setRead({ state: 'idle', data: null }); return; }
    if (!quiet) setRead({ state: 'loading', data: null });
    let next;
    try {
      next = { state: 'ok', data: await ask() };
    } catch (e) {
      next = { data: null, ...readOutcome(e, sentences) };
      if (next.state === 'unavailable' && Number(e?.status) >= 500) reportError(`researchSource${where}`, new Error(SENTENCES.unexpected()));
    }
    if (turn.current === mine) setRead(next);
  }, [ask, sentences, where]);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [load]);
  return [read, load];
}

export function Skeleton({ words }) {
  return (
    <div className="grid gap-2" aria-busy="true">
      {[0, 1, 2, 3].map((i) => <span key={i} className="block h-5 w-full animate-pulse rounded bg-axal-ground dark:bg-gray-800" />)}
      <p role="status" className={foot}>{words}</p>
    </div>
  );
}

export function Unread({ what, claim, onRetry, testId }) {
  return <DataState state="unavailable" what={what} claim={claim} onRetry={onRetry} retryLabel="Try again" announce="always" data-testid={testId} />;
}

/** The terms verdict on a source: the Worker's word, a person's hold, Not recorded with its reason, or Unavailable. */
export function Verdict({ read }) {
  const state = termsState(read);
  if (state === 'loading') return <span className={foot}>Reading…</span>;
  if (state === 'unavailable') return <Pill tone="neutral">Unavailable · terms not read</Pill>;
  if (state === 'no_list_name') return <Unrecorded reason="This source has no list name, so no terms review applies to it" reasonVisible />;
  if (state === 'no_review') return <Unrecorded reason="This list name has no terms review row" reasonVisible />;
  if (state === 'held') return <Pill tone="warn">Not allowed · held by a person</Pill>;
  return <Pill tone="ok">{read.data.publication.verdict}</Pill>;
}

const NOTE_TONE = {
  ok: 'border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20',
  warn: 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20',
  refused: 'border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-900/20',
  neutral: 'border-axal-hairline bg-axal-ground dark:border-gray-700 dark:bg-gray-800',
};
/** A titled note. Focusable, so a result can be read next. */
export const Note = React.forwardRef(function Note({ tone = 'neutral', title, children, role, testId }, ref) {
  return (
    <div ref={ref} tabIndex={-1} role={role} className={`grid gap-1.5 rounded-lg border p-3 ${bodyText} ${NOTE_TONE[tone]}`} data-testid={testId}>
      <p className="font-bold">{title}</p>
      {children}
    </div>
  );
});

/** How a write that did not end well reads. An unknown outcome is neither done nor failed. */
export function WriteFailure({ failure, testId, again }) {
  if (!failure) return null;
  const unknown = failure.state === 'unknown';
  return (
    <Note tone={unknown ? 'warn' : 'refused'} role="alert" title={unknown ? 'Outcome not known' : failure.state === 'unsent' ? 'Not sent' : 'Refused by the Worker'} testId={testId}>
      <p>{failure.sentence}</p>
      {unknown && again ? <p>{again}</p> : null}
      {failure.counts.length ? <ul className={mono}>{failure.counts.map(([label, n]) => <li key={label}>{n.toLocaleString('en-US')} {label}</li>)}</ul> : null}
    </Note>
  );
}

/** Flag counts per rule, as the Worker counted them over each record's current version. */
export function FlagCounts({ flags, vocabulary, testId }) {
  const rows = flagRows(flags, vocabulary);
  if (!rows) return <Unrecorded reason="The Worker's answer carried no flag counts" reasonVisible />;
  return (
    <>
      {rows.length ? (
        <Table
          caption="Flags by rule"
          testId={testId}
          columns={[{ key: 'rule', label: 'Rule' }, { key: 'from', label: 'From' }, { key: 'n', label: '# Flags', num: true }]}
          rows={rows.map((r) => ({ key: `${r.from}-${r.code}`, rule: r.word, from: r.from, n: r.none ? 'None' : figure(r.n, 'Not every record has been checked by this rule') }))}
        />
      ) : <p className={bodyText}>The Worker lists no flag on this source.</p>}
      <p className={`mt-1 ${foot}`}>
        Checked by rule version {flags.rule_version ?? 'not recorded'}: {figure(flags.checked_records)} records. Not checked: {figure(flags.stale_records)}. A flag never changes a value.
      </p>
    </>
  );
}

export function HeldColumns({ held }) {
  if (!Array.isArray(held)) return <Unrecorded reason="The Worker's answer listed no held columns" reasonVisible />;
  return held.length ? <span className="break-words">{held.join(' · ')}</span> : <>None</>;
}

/* ------------------------------------------------------------------ the report's two reads per source (FND-I12) */

/** The columns a source holds privately, and its flags by rule. */
export function SourceHeldAndFlags({ sourceKey }) {
  const ask = useCallback(() => researchSourceRulesApi.source(sourceKey), [sourceKey]);
  const [read, load] = useSourceRead(ask, RULE_SENTENCES, 'Rules:report');
  if (read.state === 'loading') return <Skeleton words="Reading held columns and flags…" />;
  if (read.state !== 'ok') return <Unread what="Held columns and flags" claim="This is not a claim that there are none." onRetry={() => load()} testId={`source-import-report-rules-unavailable-${sourceKey}`} />;
  return (
    <div className="grid gap-2" data-testid={`source-import-report-rules-${sourceKey}`}>
      <p className={bodyText}><b>Columns held privately:</b> <HeldColumns held={read.data?.held_privately} /></p>
      <FlagCounts flags={read.data?.flags} />
    </div>
  );
}

/**
 * Records left out on the device, as the run that the manifest came from declared them (`excluded_person_records`). The
 * report itself carries no such count, so without one a difference is left unexplained, never put down to an exclusion.
 */
export function LeftOutOnDevice({ runUid, sourceKey }) {
  const ask = useCallback(() => researchSourceImportsApi.run(runUid), [runUid]);
  const [read, load] = useSourceRead(ask, RULE_SENTENCES, 'Imports:report');
  if (read.state === 'loading') return <p role="status" className={foot}>Reading what the run declared…</p>;
  if (read.state !== 'ok') return <Unread what="Records left out on the device" claim="A difference above is not explained by this." onRetry={() => load()} />;
  const source = (Array.isArray(read.data?.run?.sources) ? read.data.run.sources : []).find((s) => s?.source_key === sourceKey);
  const n = workerCount(source?.excluded_person_records);
  return (
    <p className={bodyText} data-testid={`source-import-report-left-out-${sourceKey}`}>
      <b>Records about people, left out on the device:</b>{' '}
      {n === null
        ? <>{figure(null)} <span className={foot}>The run declared no count, so a difference above cannot be put down to records left out.</span></>
        : <><span className={mono}>{n.toLocaleString('en-US')}</span> <span className={foot}>As the browser declared when the run opened. They were never sent, so they are not in the manifest and not missing rows.</span></>}
    </p>
  );
}

