/**
 * D7735 (#7735, canvas D7703-p3 RST-25) — Report and monitoring, first slice: the report as the Worker assembles it,
 * "Take version", the numbered versions (number, date, author), opening any version, and each version's two files.
 * Read and written only through `researchStudyReports.js` (D7727); the page computes nothing and rebuilds no file.
 *
 * - Only a numbered version downloads. Each file is the Worker's response saved unchanged under the Worker's filename
 *   (`Content-Disposition`), through the shared `_downloadCsv` helper. The card says what each file holds and which
 *   version it is: the live assembly downloads the latest version's files and says so; an older version says it is
 *   not the latest. A failed download keeps its sentence and offers Retry for the same file; an answer that lands
 *   after the version changed is dropped.
 * - Every read that fails is Unavailable with Retry: never an empty report, never an empty version list.
 * - Switching versions, or taking one while another read is in flight, never lets an older answer land over a newer
 *   choice: each read carries its own sequence number and only the latest one is drawn.
 * - An archived project reads only; a refused take (support session, archived, a part over the limit, a version taken
 *   at the same moment) shows the Worker's sentence.
 *
 * Needs review (RST-28) is the section's second view, `StudyNeedsReview.jsx`.
 *
 * Not built yet (the rest of #7735): the part bodies in full, the My Research card count and the reviewers (RST-26,
 * held for the owner's answers on #7703).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { researchStudyReportsApi } from '../../../../lib/api/researchStudyReports.js';
import { DataState } from '../../../../ui/Honesty';
import StudyReportView from '../StudyReportView.jsx';
import StudyNeedsReview from '../StudyNeedsReview.jsx';
import { CARD, H2, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from '../StudyParts.jsx';
import { EXPORT_FILES, exportScope, takeLabel, versionsView } from '../studyReportRead.js';

/** One read with its own sequence: `run(fn)` starts it; an answer that arrives after a later `run` is dropped. */
function useRead() {
  const [read, setRead] = useState({ status: 'loading' });
  const seq = useRef(0);
  const run = useCallback(async (fn) => {
    const id = ++seq.current;
    setRead({ status: 'loading' });
    try {
      const value = await fn();
      if (seq.current === id) setRead({ status: 'ok', value });
    } catch (error) {
      if (seq.current === id) setRead({ status: 'failed', error });
    }
  }, []);
  useEffect(() => () => { seq.current += 1; }, []);
  return [read, run];
}

function Versions({ view, selected, onOpen, onLive, onRetry }) {
  // "Open" and "Show the report as assembled now" are both replaced by what they asked for, so the focused button
  // leaves the page. Keyboard focus moves to the row now on screen, or to this card's heading, never to the page top.
  const headRef = useRef(null);
  const rowRef = useRef(null);
  const moved = useRef(null);
  useEffect(() => {
    const to = moved.current === 'open' ? rowRef.current : moved.current === 'live' ? headRef.current : null;
    moved.current = null;
    to?.focus?.();
  }, [selected]);
  return (
    <section className={CARD} aria-labelledby="report-versions-h" data-testid="report-versions">
      <h3 id="report-versions-h" ref={headRef} tabIndex={-1} className={H2}>Report versions</h3>
      {view.state === 'loading' ? <DataState state="loading" size="block" /> : null}
      {view.state === 'unavailable' ? <DataState state="unavailable" size="block" what="Report versions" onRetry={onRetry} /> : null}
      {view.state === 'none' ? <DataState state="none" size="block">No version taken yet. Take one to freeze the report.</DataState> : null}
      {view.state === 'value' ? (
        <ol className="flex flex-col gap-1.5" data-testid="report-version-list">
          {view.rows.map((r) => {
            const on = selected === r.version;
            return (
              <li key={r.uid ?? r.version} data-testid={`report-version-${r.version}`} aria-current={on ? 'true' : undefined}
                ref={on ? rowRef : undefined} tabIndex={on ? -1 : undefined}
                className={`flex items-center gap-3 rounded-lg px-2 py-1.5 ${on ? 'bg-violet-50 dark:bg-violet-950/40' : ''}`}>
                <b className="w-8 text-[13px] text-axal-ink dark:text-white">{r.version}</b>
                <span className="flex min-w-0 flex-1 flex-col">
                  <b className="text-[13px] text-axal-ink dark:text-gray-100">{r.date ?? 'Date not recorded'}</b>
                  <small className={MUTED}>{r.author ?? 'Author not recorded'}</small>
                </span>
                {on ? <span className={MUTED}>On screen</span>
                  : <button type="button" className={SECONDARY} onClick={() => { moved.current = 'open'; onOpen(r.version); }} data-testid={`report-open-${r.version}`}>Open</button>}
              </li>
            );
          })}
        </ol>
      ) : null}
      {selected != null ? <button type="button" className={`${TEXT_BTN} self-start`} onClick={() => { moved.current = 'live'; onLive(); }} data-testid="report-show-live">Show the report as assembled now</button> : null}
      <span className={MUTED}>A version is frozen: never changed, never deleted.</span>
    </section>
  );
}

function Export({ projectUid, scope }) {
  const { target, note } = scope;
  const [state, setState] = useState(null);
  const seq = useRef(0);
  const buttons = useRef({});
  const download = async (kind) => {
    if (state?.busy) return;
    const id = ++seq.current;
    setState({ busy: kind });
    try {
      const fn = kind === 'md' ? researchStudyReportsApi.downloadMarkdown : researchStudyReportsApi.downloadEvidenceCsv;
      const r = await fn(projectUid, target);
      if (seq.current === id) setState({ saved: r?.filename ?? null });
    } catch (error) {
      if (seq.current === id) setState({ failed: error?.message || 'The file could not be downloaded.', kind });
    }
  };
  // A download that answers after the version changed says nothing about the version now on screen.
  useEffect(() => { seq.current += 1; setState(null); }, [target]);
  useEffect(() => () => { seq.current += 1; }, []);
  return (
    <section className={CARD} aria-labelledby="report-export-h" data-testid="report-export">
      <h3 id="report-export-h" className={H2}>{target != null ? `Export version ${target}` : 'Export'}</h3>
      {target == null ? <p className={MUTED} data-testid="report-export-none">Only a numbered version downloads. Take a version first.</p> : (
        <>
          {note ? <p className={MUTED} data-testid="report-export-scope">{note}</p> : null}
          {['md', 'csv'].map((kind) => (
            <div key={kind} className="flex flex-col gap-0.5">
              {/* aria-disabled, not disabled: a disabled button drops keyboard focus to the page while the file is fetched. */}
              <button type="button" ref={(n) => { buttons.current[kind] = n; }} className={`${SECONDARY} aria-disabled:opacity-50`} aria-disabled={state?.busy ? 'true' : undefined}
                onClick={() => download(kind)} data-testid={`report-download-${kind}`}>
                {state?.busy === kind ? 'Downloading…' : EXPORT_FILES[kind].label}
              </button>
              <small className={MUTED}>{EXPORT_FILES[kind].purpose}</small>
            </div>
          ))}
        </>
      )}
      {state?.saved ? <p role="status" className={MUTED} data-testid="report-download-saved">Saved {state.saved}</p> : null}
      {state?.failed ? (
        <div role="alert" className="flex flex-col items-start gap-1" data-testid="report-download-failed">
          <p className="text-[12.5px] text-red-700 dark:text-red-300">Download unavailable: {state.failed}</p>
          <button type="button" className={TEXT_BTN} onClick={() => { buttons.current[state.kind]?.focus?.(); download(state.kind); }} data-testid="report-download-retry">Retry</button>
        </div>
      ) : null}
      <span className={MUTED}>Withheld values stay withheld in both files, named with their reason.</span>
    </section>
  );
}

export default function ReportAndMonitoring({ projectUid, archived }) {
  const [versionsRead, runVersions] = useRead();
  const [reportRead, runReport] = useRead();
  const [selected, setSelected] = useState(null);
  const [take, setTake] = useState(null);
  const [view, setView] = useState('report');
  const [reviewCount, setReviewCount] = useState(null);

  const readVersions = useCallback(() => runVersions(() => researchStudyReportsApi.versions(projectUid)), [projectUid, runVersions]);
  const readReport = useCallback(() => runReport(() => (selected == null
    ? researchStudyReportsApi.live(projectUid)
    : researchStudyReportsApi.version(projectUid, selected))), [projectUid, selected, runReport]);

  useEffect(() => { readVersions(); }, [readVersions]);
  useEffect(() => { readReport(); }, [readReport]);

  const versions = versionsView(versionsRead);
  const scope = exportScope(selected, versions);

  const takeVersion = async () => {
    if (take?.busy) return;
    setTake({ busy: true });
    try {
      const r = await researchStudyReportsApi.takeVersion(projectUid);
      setTake({ taken: r?.version ?? null });
      if (Number.isFinite(r?.version)) setSelected(r.version);
      readVersions();
    } catch (error) {
      setTake({ failed: error?.message || 'The version could not be taken.' });
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="study-report-section">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-[640px] flex-col gap-1">
          <h2 className="text-[17px] font-extrabold text-axal-ink dark:text-white">Report and monitoring · The report</h2>
          <p className={MUTED}>Assembled by the Worker from what the study records, in a fixed order. Take a version to freeze it; only a version can be exported. The Brief tab stays as built.</p>
        </div>
        {archived ? null : (
          <button type="button" className={`${PRIMARY} aria-disabled:opacity-50`} aria-disabled={take?.busy ? 'true' : undefined} onClick={takeVersion} data-testid="report-take">
            {take?.busy ? 'Taking…' : takeLabel(versions)}
          </button>
        )}
      </div>
      {take?.taken != null ? <p role="status" className={MUTED} data-testid="report-taken">Version {take.taken} taken and frozen.</p> : null}
      {take?.failed ? <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-300" data-testid="report-take-failed">{take.failed}</p> : null}
      <div role="tablist" aria-label="Report and monitoring" className="flex gap-1 border-b border-axal-hairline dark:border-gray-700">
        {[['report', 'The report'], ['review', reviewCount == null ? 'Needs review' : `Needs review · ${reviewCount}`]].map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)} data-testid={`report-view-${k}`}
            className={`-mb-px min-h-[44px] border-b-2 px-3 text-[13px] font-bold sm:min-h-[36px] ${view === k ? 'border-violet-700 text-violet-700 dark:border-violet-300 dark:text-violet-300' : 'border-transparent text-axal-muted dark:text-gray-400'}`}>
            {label}
          </button>
        ))}
      </div>
      <div hidden={view !== 'review'}><StudyNeedsReview projectUid={projectUid} archived={archived} onCount={setReviewCount} /></div>
      <div hidden={view !== 'report'} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <StudyReportView read={reportRead} onRetry={readReport} what={selected == null ? 'The report' : `Version ${selected}`} />
        <aside className="flex flex-col gap-3">
          <Versions view={versions} selected={selected} onOpen={setSelected} onLive={() => setSelected(null)} onRetry={readVersions} />
          <Export projectUid={projectUid} scope={scope} />
        </aside>
      </div>
    </div>
  );
}
