import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import Sheet from '../ui/Sheet.jsx';
import { DataState } from '../ui/Honesty.jsx';
import { primary, ghost } from '../ui/ActionSheet.jsx';
import { usePhoneWidth } from '../ui/phone/usePhoneWidth.js';
import { saveExportFiles } from '../lib/exportFiles.js';
import { userFacingRaiseError } from '../lib/raiseErrors.js';
import { announcement, blockedReason, cellNotes, downloadFailure, outcome, previewFailure, rowsLine } from './exportPreviewModel.js';

/**
 * D10628 (#10628) — the export preview: what a file holds, what it leaves out
 * and where it can go, shown before it is downloaded. Boards DXM-01 to DXM-10
 * (`design/incoming/data-export-preview/`).
 *
 * REUSABLE. It draws whatever the Worker's `services/dataExport.ts` describes
 * and knows nothing of cap tables or forecasts. A page passes two calls:
 *
 *   load({ signal })               the preview read
 *   download(preview, { signal })  the data file and its manifest, in one answer
 *   save                           hands the files to the browser (a test passes its own)
 *
 * Every count and total here is the Worker's own; nothing is added up in the
 * browser. The download sends back the preview's seal, and the Worker refuses
 * it when the access or the data moved, so a file never differs from what was
 * read here. A refused or failed download saves nothing.
 *
 * FOCUS. Opening the sheet puts focus on its title. A state that stops the
 * export is an alert and moves focus to the action that fixes it. Closing
 * returns focus to Export… (`Sheet`).
 */

const MUTED = 'text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const HEAD = `m-0 text-[13px] font-extrabold ${INK}`;
const TAG = 'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-semibold';
const SOLID = `${TAG} border-axal-hairline ${INK} dark:border-gray-700`;
const ACT = 'min-h-[44px] sm:min-h-[38px] aria-disabled:cursor-not-allowed aria-disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600';
const PRIMARY = `${primary} ${ACT}`;
const GHOST = `${ghost} ${ACT}`;
const GLYPH = { withheld: '◌', absent: '−', changed: 'Δ', metadata: '¤', yes: '✓', map: '◐', no: '⊘' };
const FIT = { yes: 'Fits', map: 'Map the columns', no: 'Does not fit' };
const OUTCOMES = new Set(['access_lost', 'access_changed', 'stale', 'failed']);
/** On a phone these are a bottom sheet; the preview itself is a full screen. */
const SHORT = new Set([...OUTCOMES, 'done', 'empty', 'incomplete', 'denied', 'unreadable']);

function Section({ title, children, testId }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 border-t border-axal-hairline pt-3.5 first:border-t-0 first:pt-0 dark:border-gray-800" data-testid={testId}>
      <h3 id={id} className={HEAD}>{title}</h3>
      {children}
    </section>
  );
}

function Note({ glyph, title, children, bordered = false, role, testId }) {
  return (
    <div role={role} className={`flex items-start gap-2.5 text-[12.5px] leading-normal ${INK}${bordered ? ' rounded-[10px] border-[1.5px] border-axal-hairline px-3 py-2.5 dark:border-gray-700' : ''}`} data-testid={testId}>
      <span aria-hidden="true" className={`w-4 flex-none text-center font-bold ${MUTED}`}>{glyph}</span>
      <span className="min-w-0"><b>{title}</b> {children}</span>
    </div>
  );
}

function Facts({ rows }) {
  return (
    <dl className="m-0 grid grid-cols-[minmax(92px,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[12.5px]">
      {rows.filter(([, v]) => v).map(([label, value]) => (
        <React.Fragment key={label}>
          <dt className={MUTED}>{label}</dt>
          <dd className={`m-0 break-words ${INK}`}>{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

const sectionsOf = (columns) => [...new Set(columns.map((c) => c.section))];

function ColumnTable({ columns }) {
  const th = `px-2 py-1.5 text-left text-[10.5px] font-extrabold uppercase tracking-[.07em] ${MUTED}`;
  return sectionsOf(columns).map((s) => (
    <table key={s} className="w-full border-collapse text-[12.5px]" data-testid="export-preview-columns">
      <caption className={`px-2 pb-1 text-left text-[12px] font-bold ${INK}`}>{s}</caption>
      <thead><tr className="border-b border-axal-hairline dark:border-gray-800"><th scope="col" className={`w-[30%] ${th}`}>Column</th><th scope="col" className={th}>Meaning</th><th scope="col" className={`w-[24%] ${th}`}>Unit</th></tr></thead>
      <tbody>
        {columns.filter((c) => c.section === s).map((c) => (
          <tr key={c.name} className="border-b border-axal-hairline last:border-b-0 dark:border-gray-800">
            <th scope="row" className={`px-2 py-1.5 text-left align-top font-mono text-[12px] font-semibold ${INK}`}>{c.name}</th>
            <td className={`break-words px-2 py-1.5 align-top ${INK}`}>{c.meaning}</td>
            <td className={`px-2 py-1.5 align-top ${MUTED}`}>{c.unit}</td>
          </tr>
        ))}
      </tbody>
    </table>
  ));
}

function ColumnCards({ columns }) {
  return sectionsOf(columns).map((s) => (
    <div key={s} className="flex flex-col gap-2.5">
      <h3 className={HEAD}>{s}</h3>
      {columns.filter((c) => c.section === s).map((c) => (
        <div key={c.name} className="flex flex-col gap-0.5 rounded-[10px] border border-axal-hairline px-3 py-2.5 text-[12.5px] dark:border-gray-700" data-testid="export-preview-column-card">
          <span className={`font-mono font-bold ${INK}`}>{c.name}</span>
          <span className={INK}>{c.meaning} <span className={MUTED}>· {c.unit}</span></span>
        </div>
      ))}
    </div>
  ));
}

function CellNotes({ notes }) {
  return (
    <div className="flex flex-col gap-1.5" data-testid="export-preview-cells">
      <p className={`m-0 text-[12.5px] ${MUTED}`}>Not recorded is an empty cell. Zero is written as 0. StudioOS fills in neither.</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {notes.map((n) => (
          <li key={n.key} className={`flex flex-wrap items-center gap-1.5 text-[12.5px] ${INK}`}>
            <span className="font-mono font-semibold">{n.name}</span>
            {n.empty ? <span className={`${SOLID} border-dotted`}><span aria-hidden="true">?</span>{n.empty}</span> : null}
            {n.zero ? <span className={SOLID}><span aria-hidden="true" className="font-mono">0</span>{n.zero}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Preview({ preview, phone, onColumns, columnsRef }) {
  const why = useId();
  const notes = cellNotes(preview);
  const refused = preview.formats.filter((f) => !f.offered);
  return (
    <div className="flex flex-col gap-4 px-5 py-4" data-testid="export-preview-ready">
      <Section title="Scope" testId="export-preview-scope">
        <Facts rows={[
          ['Selection', preview.selection],
          ['As of', preview.as_of],
          ['Rows', rowsLine(preview)],
          ...preview.totals.map((t) => [t.label, t.value]),
          ['Currency', preview.currency],
          ['Format', `${preview.file.format} · ${preview.file.encoding} · ${preview.file.media_type.split(';')[0]}`],
          ['File name', <span key="f" className="font-mono text-[12px]">{preview.file.name}</span>],
        ]} />
        {refused.length ? (
          <div className="flex flex-wrap items-center gap-2">
            {preview.formats.filter((f) => f.offered).map((f) => <span key={f.name} className={SOLID}><span aria-hidden="true">✓</span>{f.name}</span>)}
            {refused.map((f, i) => (
              <React.Fragment key={f.name}>
                <button type="button" aria-disabled="true" aria-describedby={`${why}-${i}`} onClick={(e) => e.preventDefault()} data-testid={`export-preview-format-${f.name.toLowerCase()}`}
                  className={`${TAG} cursor-not-allowed border-dashed border-gray-400 bg-transparent max-sm:min-h-[44px] dark:border-gray-500 ${MUTED}`}><span aria-hidden="true">⊘</span>{f.name}</button>
                <span id={`${why}-${i}`} className={`text-[12px] ${MUTED}`}>{f.reason}</span>
              </React.Fragment>
            ))}
          </div>
        ) : null}
      </Section>
      <Section title={phone ? 'Columns in the file' : 'What each column means'} testId="export-preview-meanings">
        {phone ? (
          <>
            <div className="flex flex-wrap gap-1.5">{preview.columns.map((c) => <span key={`${c.section}/${c.name}`} className={`${SOLID} font-mono`}>{c.name}</span>)}</div>
            <button ref={columnsRef} type="button" className={`${GHOST} w-full`} onClick={onColumns} data-testid="export-preview-open-columns">What each column means <span aria-hidden="true" className="ml-1">›</span></button>
          </>
        ) : (
          <>
            <ColumnTable columns={preview.columns} />
            <p className={`m-0 text-[12.5px] ${MUTED}`}>{preview.layout}</p>
          </>
        )}
        {notes.length ? <CellNotes notes={notes} /> : null}
      </Section>
      <Section title="Left out" testId="export-preview-left-out">
        {preview.omissions.map((o) => <Note key={o.title} glyph={GLYPH[o.kind]} title={`${o.title}:`}>{o.text}</Note>)}
      </Section>
      <Section title="Where it can go" testId="export-preview-destinations">
        {preview.destinations.map((d) => <Note key={d.text} glyph={GLYPH[d.fit]} title={`${FIT[d.fit]}:`}>{d.text}</Note>)}
        <Note glyph="i" title="Re-import:" bordered role="note" testId="export-preview-reimport">{preview.reimport}</Note>
      </Section>
    </div>
  );
}

function Done({ preview, names }) {
  return (
    <div className="flex flex-col gap-3 px-5 py-4" data-testid="export-preview-done">
      <Note glyph="✓" title="Downloaded">{names.join(' and ')}</Note>
      <Facts rows={[
        ['Manifest version', `v${preview.manifest_version}`],
        ['Selection', preview.selection],
        ['As of', preview.as_of],
        ['Counts', rowsLine(preview)],
        ...preview.totals.map((t) => [t.label, t.value]),
        ['Known losses', [...preview.omissions.map((o) => o.title), 'No re-import'].join(' · ')],
      ]} />
      <p className={`m-0 text-[12.5px] ${MUTED}`}>The manifest lists the units, the dates and the losses, so someone else can check the totals.</p>
    </div>
  );
}

const Loading = () => (
  <div className="flex flex-col gap-3 px-5 py-4" aria-hidden="true" data-testid="export-preview-loading">
    {[0, 1, 2, 3].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-axal-ground motion-reduce:animate-none dark:bg-gray-800" />)}
  </div>
);

export function ExportPreviewSheet({ name, load, download, save = saveExportFiles, onClose, onRefreshPage }) {
  const phone = usePhoneWidth();
  const [state, setState] = useState('loading');
  const [preview, setPreview] = useState(null);
  const [reason, setReason] = useState('');
  const [names, setNames] = useState([]);
  const [columns, setColumns] = useState(false);
  const title = useRef(null); const action = useRef(null); const closer = useRef(null); const go = useRef(null); const columnsButton = useRef(null); const content = useRef(null);
  const calls = useRef(null);
  const why = useId();
  const live = useRef({});
  live.current = { load, download, save };

  /** One call at a time; starting one, cancelling or closing drops the answer of the one before. */
  const begin = () => { calls.current?.abort(); calls.current = new AbortController(); return calls.current; };
  const read = useCallback(async () => {
    const call = begin();
    setState('loading'); setPreview(null); setReason(''); setColumns(false);
    try {
      const answer = await live.current.load({ signal: call.signal });
      if (call.signal.aborted) return;
      setPreview(answer); setState(answer?.empty ? 'empty' : 'ready');
    } catch (e) {
      if (call.signal.aborted) return;
      setReason(userFacingRaiseError(e, { fallback: '' })); setState(previewFailure(e));
    }
  }, []);
  useEffect(() => { read(); return () => calls.current?.abort(); }, [read]);

  const blocked = blockedReason(state, preview);
  const fetchFiles = async () => {
    if (blocked || state === 'preparing') return;
    const call = begin();
    setState('preparing'); setColumns(false);
    try {
      const answer = await live.current.download(preview.preview, { signal: call.signal });
      if (call.signal.aborted) return;
      setNames(live.current.save(answer)); setState('done');
    } catch (e) {
      if (call.signal.aborted) return;
      setState(downloadFailure(e));
    }
  };
  const cancel = () => { if (state === 'preparing') { calls.current?.abort(); setState('ready'); } else onClose(); };

  const stopped = OUTCOMES.has(state) ? outcome(state, preview) : null;
  const shown = useRef(state);
  useEffect(() => {
    const was = shown.current;
    shown.current = state;
    if (was === state) return;
    if (stopped) (action.current || closer.current)?.focus();
    else if (state === 'unreadable') action.current?.focus();
    else if (state === 'done') closer.current?.focus();
    else if (state === 'preparing') go.current?.focus();
    else if (state === 'loading' || document.activeElement?.isConnected === false || document.activeElement === document.body) title.current?.focus();
  }, [state, stopped]);
  const wasColumns = useRef(false);
  useEffect(() => {
    if (columns) { if (content.current?.parentNode) content.current.parentNode.scrollTop = 0; title.current?.focus(); }
    else if (wasColumns.current) columnsButton.current?.focus();
    wasColumns.current = columns;
  }, [columns]);

  const said = announcement(state, preview);
  const heading = columns ? 'What each column means' : stopped ? stopped.title
    : state === 'done' ? 'Downloaded' : state === 'empty' ? 'Nothing to export' : state === 'denied' ? 'View only' : 'What leaves the workspace';
  const close = <button ref={closer} type="button" className={GHOST} onClick={onClose} data-testid="export-preview-close-foot">Close</button>;

  let footer;
  if (columns) footer = <button type="button" className={`${GHOST} w-full`} onClick={() => setColumns(false)} data-testid="export-preview-columns-back">Back to the preview</button>;
  else if (stopped) {
    footer = (
      <div className="flex flex-wrap justify-end gap-2 max-sm:[&>*]:flex-1">
        {close}
        {stopped.action ? <button ref={action} type="button" className={PRIMARY} onClick={stopped.action === 'retry' ? fetchFiles : read} data-testid={`export-preview-${stopped.action}`}>{stopped.action === 'retry' ? '↻ Try again' : 'Refresh the preview'}</button> : null}
      </div>
    );
  } else if (state === 'done') footer = <div className="flex justify-end max-sm:[&>*]:flex-1">{close}</div>;
  else {
    footer = (
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <span id={why} className={`text-[12px] ${MUTED}`} data-testid="export-preview-foot">{state === 'preparing' ? 'Your access is checked again before the file is handed to you.' : blocked || 'Your access is checked again when you download.'}</span>
        <div className="flex flex-none gap-2 max-sm:[&>*]:flex-1">
          <button type="button" className={GHOST} onClick={cancel} data-testid="export-preview-cancel">Cancel</button>
          <button ref={go} type="button" className={PRIMARY} aria-disabled={blocked || state === 'preparing' ? 'true' : undefined} aria-describedby={why} onClick={fetchFiles} data-testid="export-preview-download">
            {state === 'preparing' ? 'Preparing the file…' : 'Download CSV and manifest'}
          </button>
        </div>
      </div>
    );
  }

  let body;
  if (columns) body = <div className="flex flex-col gap-4 px-5 py-4" data-testid="export-preview-columns-view"><ColumnCards columns={preview.columns} /><p className={`m-0 text-[12.5px] ${MUTED}`}>{preview.layout}</p></div>;
  else if (stopped) {
    body = (
      <div className={`flex flex-col gap-2 px-5 py-4 text-[13px] ${INK}`} data-testid={`export-preview-${state.replace('_', '-')}`}>
        <p className="m-0 flex items-start gap-2 font-bold"><span aria-hidden="true">{stopped.glyph}</span>{stopped.lead}</p>
        <p className={`m-0 ${MUTED}`}>{stopped.text}</p>
        {preview ? <Facts rows={[['Selection', preview.selection], ['Rows', rowsLine(preview)], ['As of', preview.as_of]]} /> : null}
      </div>
    );
  } else if (state === 'done') body = <Done preview={preview} names={names} />;
  else if (state === 'loading') body = <Loading />;
  else if (state === 'unreadable') {
    body = (
      <div className="flex flex-col items-start gap-3 px-5 py-4" data-testid="export-preview-unreadable">
        <DataState state="unavailable" size="block" what="The selection" claim="That is not a sign there is nothing to export." reason={reason} announce="always" className="w-full" />
        <button ref={action} type="button" className={GHOST} onClick={read} data-testid="export-preview-reread">↻ Try again</button>
      </div>
    );
  } else if (state === 'denied') {
    body = (
      <div className={`flex flex-col gap-2 px-5 py-4 text-[13px] ${INK}`} data-testid="export-preview-denied">
        <p className="m-0 font-bold"><span aria-hidden="true">⊘ </span>{reason || `You can view this ${name.toLowerCase()} but not export it.`}</p>
        <p className={`m-0 ${MUTED}`}>Export is unavailable with your access.</p>
      </div>
    );
  } else if (state === 'empty' || state === 'incomplete') {
    body = (
      <div className={`flex flex-col gap-2 px-5 py-4 text-[13px] ${INK}`} data-testid={`export-preview-${state}`}>
        <p className="m-0 font-bold"><span aria-hidden="true">{state === 'empty' ? '∅ ' : '! '}</span>{reason || `Nothing is recorded in this ${name.toLowerCase()} yet.`}</p>
        <p className={`m-0 ${MUTED}`}>An empty file is not offered.</p>
      </div>
    );
  } else body = <Preview preview={preview} phone={phone} onColumns={() => setColumns(true)} columnsRef={columnsButton} />;

  return (
    <Sheet title={<span ref={title} tabIndex={-1} className="outline-none" data-testid="export-preview-title">{heading}</span>} eyebrow={`Export preview · ${name} · CSV`}
      onClose={() => { onClose(); if (state === 'access_lost' || state === 'access_changed') onRefreshPage?.(); }}
      onEscape={columns ? () => setColumns(false) : undefined} initialFocus={title} width={720} phone={SHORT.has(state) ? 'sheet' : 'full'} testId="export-preview" footer={footer}>
      <div ref={content} aria-busy={state === 'loading' || state === 'preparing' ? 'true' : undefined}>{body}</div>
      <div role="status" className="sr-only" data-testid="export-preview-polite">{said.polite || ''}</div>
      <div role="alert" className="sr-only" data-testid="export-preview-alert">{said.alert || ''}</div>
    </Sheet>
  );
}

/** The Export… button and the sheet it opens. With `refused` it stays focusable and says why it does nothing. */
export default function ExportPreviewButton({ name, load, download, save, onRefreshPage, refused = null, className = GHOST, label = 'Export…', testId = 'export-open' }) {
  const [open, setOpen] = useState(false);
  const why = useId();
  return (
    <>
      <button type="button" className={`${className} aria-disabled:cursor-not-allowed aria-disabled:opacity-60`} aria-haspopup="dialog" aria-disabled={refused ? 'true' : undefined} aria-describedby={refused ? why : undefined}
        onClick={() => { if (!refused) setOpen(true); }} data-testid={testId}>{refused ? <span aria-hidden="true">⊘&nbsp;</span> : null}{label}</button>
      {refused ? <span id={why} className={`text-[12px] ${MUTED}`} data-testid={`${testId}-refused`}>{refused}</span> : null}
      {open ? <ExportPreviewSheet name={name} load={load} download={download} save={save} onRefreshPage={onRefreshPage} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
