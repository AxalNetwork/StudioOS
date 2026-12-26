/**
 * D7735 (#7735, canvas D7703-p3 RST-25) — Report and monitoring, first slice: the report as the Worker assembles it,
 * "Take version", the numbered versions (number, date, author), opening any version, and each version's two files.
 * Read and written only through `researchStudyReports.js` (D7727); the page computes nothing and rebuilds no file.
 *
 * - Only a numbered version downloads. Each file is the Worker's response saved unchanged under the Worker's filename
 *   (`Content-Disposition`), through the shared `_downloadCsv` helper. The card says what each file holds and which
 *   version it is: the live assembly downloads the latest version's files and says so; an older version says it is
 *   not the latest. A failed download keeps its sentence and offers Retry for the same file; an answer that lands
 *   after the version changed is dropped, and its file is not saved: the fetch is aborted, and the shared helper saves
 *   nothing for an aborted fetch. Each file keeps its own outcome and Retry, so one failing leaves the other usable.
 * - Every read that fails is Unavailable with Retry: never an empty report, never an empty version list.
 * - Switching versions, or taking one while another read is in flight, never lets an older answer land over a newer
 *   choice: each read carries its own sequence number and only the latest one is drawn. A read is drawn only under the
 *   selection it was made for, so the row marked "On screen" and the report never name two different versions.
 * - Keyboard focus never falls to the page top: Open, Show live and both read Retries move it to what stays on screen.
 * - An archived project reads only; a refused take (support session, archived, a part over the limit, a version taken
 *   at the same moment) shows the Worker's sentence.
 *
 * Needs review (RST-28) is the section's second view, `StudyNeedsReview.jsx`. The reviewers of the version on screen and
 * their verdicts (RST-26) are `StudyReviewers.jsx`, under the version list; the live assembly is not a version, so it
 * has none.
 *
 * The study's decision packets (D10613) are listed under the report, on both tabs (`../../packet/`).
 *
 * Not built yet (the rest of #7735): the part bodies in full.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { researchStudyReportsApi } from '../../../../lib/api/researchStudyReports.js';
import { DataState } from '../../../../ui/Honesty';
import StudyReportView from '../StudyReportView.jsx';
import StudyNeedsReview from '../StudyNeedsReview.jsx';
import StudyReviewers from '../StudyReviewers.jsx';
import PacketDesk from '../../packet/PacketDesk.jsx';
import StudyPackets from '../../packet/StudyPackets.jsx';
import { PACKET_PARAM } from '../../packet/packetRead.js';
import { CARD, H2, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from '../StudyParts.jsx';
import { EXPORT_FILES, exportScope, readFor, takeLabel, versionsView } from '../studyReportRead.js';

/** One read with its own sequence: `run(fn)` starts it; an answer that arrives after a later `run` is dropped. */
function useRead() {
  const [read, setRead] = useState({ status: 'loading', key: null });
  const seq = useRef(0);
  // `key` names what the read is for, so the caller can refuse to draw an answer for a choice it no longer holds.
  const run = useCallback(async (fn, key = null) => {
    const id = ++seq.current;
    setRead({ status: 'loading', key });
    try {
      const value = await fn();
      if (seq.current === id) setRead({ status: 'ok', value, key });
    } catch (error) {
      if (seq.current === id) setRead({ status: 'failed', error, key });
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
      {/* Retry is replaced by the loading state it starts, so focus moves to this card's heading first. */}
      {view.state === 'unavailable' ? <DataState state="unavailable" size="block" what="Report versions" onRetry={() => { headRef.current?.focus?.(); onRetry(); }} /> : null}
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
                  : <button type="button" className={SECONDARY} aria-label={`Open version ${r.version}`} onClick={() => { moved.current = 'open'; onOpen(r.version); }} data-testid={`report-open-${r.version}`}>Open</button>}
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
  // Each file has its own outcome: `{ busy } | { saved } | { failed }`, so one file failing or still running leaves the
  // other usable and keeps its own Retry.
  const [files, setFiles] = useState({});
  const runs = useRef({});
  const buttons = useRef({});
  const put = (kind, value) => setFiles((f) => ({ ...f, [kind]: value }));
  const download = async (kind) => {
    if (runs.current[kind]) return;
    const run = new AbortController();
    runs.current[kind] = run;
    put(kind, { busy: true });
    try {
      const fn = kind === 'md' ? researchStudyReportsApi.downloadMarkdown : researchStudyReportsApi.downloadEvidenceCsv;
      const r = await fn(projectUid, target, { signal: run.signal });
      if (!run.signal.aborted) put(kind, { saved: r?.filename ?? null });
    } catch (error) {
      if (!run.signal.aborted) put(kind, { failed: error?.message || 'The file could not be downloaded.' });
    } finally {
      if (runs.current[kind] === run) delete runs.current[kind];
    }
  };
  // A download still running when the version changes (or the page goes) is aborted: no file is saved for a version
  // no longer on screen, and nothing is said about it.
  const stop = () => { Object.values(runs.current).forEach((run) => run.abort()); runs.current = {}; };
  useEffect(() => { stop(); setFiles({}); }, [projectUid, target]);
  useEffect(() => stop, []);
  return (
    <section className={CARD} aria-labelledby="report-export-h" data-testid="report-export">
      <h3 id="report-export-h" className={H2}>{target != null ? `Export version ${target}` : 'Export'}</h3>
      {target == null ? <p className={MUTED} data-testid="report-export-none">Only a numbered version downloads. Take a version first.</p> : (
        <>
          {note ? <p className={MUTED} data-testid="report-export-scope">{note}</p> : null}
          {['md', 'csv'].map((kind) => {
            const f = files[kind];
            return (
              <div key={kind} className="flex flex-col gap-0.5">
                {/* aria-disabled, not disabled: a disabled button drops keyboard focus to the page while the file is fetched. */}
                <button type="button" ref={(n) => { buttons.current[kind] = n; }} className={`${SECONDARY} aria-disabled:opacity-50`} aria-disabled={f?.busy ? 'true' : undefined}
                  onClick={() => download(kind)} data-testid={`report-download-${kind}`}>
                  {f?.busy ? 'Downloading…' : EXPORT_FILES[kind].label}
                </button>
                <small className={MUTED}>{EXPORT_FILES[kind].purpose}</small>
                {f?.saved ? <p role="status" className={MUTED} data-testid={`report-download-saved-${kind}`}>Saved {f.saved}</p> : null}
                {f?.failed ? (
                  <div role="alert" className="flex flex-col items-start gap-1" data-testid={`report-download-failed-${kind}`}>
                    <p className="text-[12.5px] text-red-700 dark:text-red-300">Download unavailable: {f.failed}</p>
                    {/* Retry is replaced by the download it starts, so focus moves to this file's own button first. */}
                    <button type="button" className={TEXT_BTN} aria-label={`Retry ${EXPORT_FILES[kind].label}`}
                      onClick={() => { buttons.current[kind]?.focus?.(); download(kind); }} data-testid={`report-download-retry-${kind}`}>Retry</button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </>
      )}
      <span className={MUTED}>Withheld values stay withheld in both files, named with their reason.</span>
    </section>
  );
}

const TABS = ['report', 'review'];

function Report({ projectUid, data, archived }) {
  const [versionsRead, runVersions] = useRead();
  const [reportRead, runReport] = useRead();
  const [selected, setSelected] = useState(null);
  const [take, setTake] = useState(null);
  const [view, setView] = useState('report');
  const [reviewCount, setReviewCount] = useState(null);

  const readVersions = useCallback(() => runVersions(() => researchStudyReportsApi.versions(projectUid)), [projectUid, runVersions]);
  const reportKey = `${projectUid}:${selected ?? 'live'}`;
  const readReport = useCallback(() => runReport(() => (selected == null
    ? researchStudyReportsApi.live(projectUid)
    : researchStudyReportsApi.version(projectUid, selected)), `${projectUid}:${selected ?? 'live'}`), [projectUid, selected, runReport]);

  useEffect(() => { readVersions(); }, [readVersions]);
  useEffect(() => { readReport(); }, [readReport]);

  const versions = versionsView(versionsRead);
  const scope = exportScope(selected, versions);
  // Until the read for the selection now held has started, the answer on hand belongs to another choice: draw loading.
  const shown = readFor(reportRead, reportKey);
  const what = selected == null ? 'The report' : `Version ${selected}`;
  const announce = shown.status === 'ok' ? `${selected == null ? 'The report as assembled now' : what} is on screen.`
    : shown.status === 'failed' ? `${what} could not be read.` : `${what} is loading.`;
  const reportRef = useRef(null);
  const tabRefs = useRef({});
  const onTabKey = (e) => {
    const at = TABS.indexOf(view);
    const next = { ArrowRight: TABS[(at + 1) % TABS.length], ArrowLeft: TABS[(at + TABS.length - 1) % TABS.length], Home: TABS[0], End: TABS[TABS.length - 1] }[e.key];
    if (!next) return;
    e.preventDefault();
    setView(next);
    tabRefs.current[next]?.focus?.();
  };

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
      <div role="tablist" aria-label="Report and monitoring" onKeyDown={onTabKey} className="flex gap-1 border-b border-axal-hairline dark:border-gray-700">
        {[['report', 'The report'], ['review', reviewCount == null ? 'Needs review' : `Needs review · ${reviewCount}`]].map(([k, label]) => (
          <button key={k} type="button" role="tab" id={`report-tab-${k}`} aria-controls={`report-panel-${k}`} aria-selected={view === k}
            tabIndex={view === k ? 0 : -1} ref={(n) => { tabRefs.current[k] = n; }} onClick={() => setView(k)} data-testid={`report-view-${k}`}
            className={`-mb-px min-h-[44px] border-b-2 px-3 text-[13px] font-bold sm:min-h-[36px] ${view === k ? 'border-violet-700 text-violet-700 dark:border-violet-300 dark:text-violet-300' : 'border-transparent text-axal-muted dark:text-gray-400'}`}>
            {label}
          </button>
        ))}
      </div>
      <div id="report-panel-review" role="tabpanel" aria-labelledby="report-tab-review" hidden={view !== 'review'}><StudyNeedsReview projectUid={projectUid} archived={archived} onCount={setReviewCount} /></div>
      <div id="report-panel-report" role="tabpanel" aria-labelledby="report-tab-report" hidden={view !== 'report'} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        {/* One persistent live region says what the report area holds; the area itself takes focus when its Retry is pressed. */}
        <p role="status" aria-live="polite" className="sr-only" data-testid="report-announce">{announce}</p>
        <div ref={reportRef} tabIndex={-1} aria-label="The report" role="region" className="min-w-0" data-testid="report-area">
          <StudyReportView read={shown} onRetry={() => { reportRef.current?.focus?.(); readReport(); }} what={what} />
        </div>
        <aside className="flex flex-col gap-3">
          <Versions view={versions} selected={selected} onOpen={setSelected} onLive={() => setSelected(null)} onRetry={readVersions} />
          <Export projectUid={projectUid} scope={scope} />
          {selected == null ? (
            <p className={MUTED} data-testid="report-reviewers-live">Only a numbered version can be shared with a reviewer. Open one to name a reviewer or read its verdicts.</p>
          ) : (
            <StudyReviewers key={`${projectUid}:${selected}`} projectUid={projectUid} version={selected} archived={archived}
              venture={data?.venture?.state === 'readable' ? data.venture : null} />
          )}
        </aside>
      </div>
      <StudyPackets projectUid={projectUid} archived={archived} />
    </div>
  );
}

/** `?packet=` opens one decision packet's desk in the section's place (D10613); without it, the report. */
export default function ReportAndMonitoring(props) {
  const packet = useSearchParams()[0].get(PACKET_PARAM);
  return packet ? <PacketDesk key={packet} projectUid={props.projectUid} uid={packet} archived={props.archived} /> : <Report {...props} />;
}
