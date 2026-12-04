import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { cyclesApi, cyclesWrite } from '../../../lib/api/cycles';
import { Lightbox, Unreadable } from '../../../ui';
import { CycleHeader } from '../../cycles/CycleOverview';
import { CycleBar } from '../../cycles/PhoneModulePage';
import {
  HOME_PATH, LINE, NEEDS_NONE, NEW_PATH, NOT_RECORDED, NO_VERSION, SLUG, TABS, TITLE,
  chosenVersion, compareView, deleteLine, duplicateSentence, homeFooter, homePart, homeTiles, homeUnreadable,
  narrativeStanding, needsYou, nextVersion, readByLine, startFromHref, tabHref, tabSearch, versionHref, versionSub, versionsOf,
} from './narrativeModel';
import StoryTab from './StoryTab';
import { NarrativeNotes, NarrativeOtherVenture, NarrativeReads } from './NarrativeAdmin';
import PositioningTab from './PositioningTab';
import { ObjectionsCard } from './ObjectionsPanel';
import ClaimsTab from './ClaimsTab';
import CheckTab from './CheckTab';
import BuildDeckDialog from './BuildDeckDialog';
import { deckEntry, newestOf, noVersionLine } from './buildDeckModel';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';


/**
 * D906 (#2454) — the Investor narrative tool's tab bar and its tab pages.
 * CycleRoute draws Home (the module page) with `NarrativeTabBar` under its
 * header, and draws `NarrativeTabPage` for the tab words under the module.
 * Every figure here comes from a read on `main`; see `narrativeModel.js`.
 */

const CARD = 'rounded-xl border border-axal-hairline bg-white dark:border-gray-800 dark:bg-gray-900';
const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-axal-muted dark:text-gray-400';
const EYEBROW = 'text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const LINK = 'font-semibold text-axal-violet hover:text-axal-violet-deep dark:text-violet-300 dark:hover:text-violet-200';
const BTN = 'inline-flex w-fit items-center rounded-[9px] bg-axal-violet px-3.5 py-2 text-[12.5px] font-bold text-white hover:bg-axal-violet-deep';
const SELECT = 'rounded-[9px] border border-axal-hairline bg-white px-2.5 py-1.5 text-[12.5px] font-semibold text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const PILL = {
  bad: 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300',
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300',
  grey: 'border-axal-hairline bg-axal-ground text-axal-muted dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400',
};
const NOT_SET = 'rounded-full border border-dashed border-gray-300 bg-axal-ground px-2 py-0.5 text-[10.5px] font-semibold text-axal-muted dark:border-gray-600 dark:bg-gray-800 dark:text-gray-400';

/** The tabs that act on one chosen version (D912 adds Claims). */
const VERSIONED = ['story', 'claims', 'check'];

/** The tool's own tabs, a second level under the Raise modules: text with an underline. */
export function NarrativeTabBar({ active, search = '', versions = [], version = null }) {
  const navigate = useNavigate();
  const picks = VERSIONED.includes(active);
  const here = TABS.find((t) => t.id === active) || TABS[0];
  return (
    <div className="flex flex-wrap items-end justify-between gap-2 border-b border-axal-hairline dark:border-gray-700" data-testid="narrative-tabs">
      <nav aria-label={TITLE} className="-mb-px flex gap-1 overflow-x-auto">
        {TABS.map((t) => (
          <Link key={t.id} to={tabHref(t, search, VERSIONED.includes(t.id) ? version : null)} aria-current={t.id === active ? 'page' : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-[12.5px] ${t.id === active
              ? 'border-axal-violet font-extrabold text-axal-ink dark:border-violet-400 dark:text-gray-100'
              : 'border-transparent font-semibold text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'}`}
            data-testid={`narrative-tab-${t.id}`}>
            {t.label}
          </Link>
        ))}
      </nav>
      {picks && versions.length > 0 && (
        <label className="mb-1.5 flex items-center gap-2">
          <span className={EYEBROW}>Version</span>
          <select aria-label="Version" className={SELECT} value={version ?? ''} data-testid="narrative-version"
            onChange={(e) => navigate(tabHref(here, search, e.target.value))}>
            {versions.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

/**
 * The saved versions (form-options), and one version's record, each read on its own. D5074: the versions read also
 * carries the viewer's narrative capabilities, the map every narrative write refuses from.
 */
function useVersions(projectId, reload) {
  const [state, setState] = useState({ status: 'loading', versions: [] });
  useEffect(() => {
    if (!projectId) return undefined;
    let alive = true;
    setState({ status: 'loading', versions: [] });
    cyclesWrite.formOptions('raise', projectId, SLUG)
      .then((data) => { if (alive) setState({ status: 'ready', versions: versionsOf(data), capabilities: data?.capabilities ?? null }); })
      .catch((error) => { if (alive) setState({ status: [403, 404].includes(error?.status) ? 'refused' : 'error', versions: [], message: userFacingRaiseError(error, { fallback: '' }) }); });
    return () => { alive = false; };
  }, [projectId, reload]);
  return state;
}

function Skeleton({ testId }) {
  return <div className="h-24 w-full animate-pulse rounded-xl bg-axal-ground dark:bg-gray-800" aria-hidden="true" data-testid={testId} />;
}

function NoVersion({ search, readOnly }) {
  // D9104 (RAN24a, RAN26a): Build a deck takes a saved version; the editor is told so beside New version.
  const build = noVersionLine(readOnly);
  return (
    <div className={`${CARD} flex flex-col items-start gap-3 p-5`} data-testid="narrative-no-version">
      <span className={`text-[13.5px] font-bold ${INK}`}>{NO_VERSION}</span>
      {build ? <span className={`text-[12.5px] ${MUTED}`} data-testid="narrative-no-version-build">{build}</span> : null}
      {readOnly ? null : <Link className={BTN} to={`${NEW_PATH}${tabSearch(search, null, false)}`}>New version</Link>}
    </div>
  );
}

/** The module read, for its `parts.narrative` (D909): Home draws it from CycleRoute's read; the Versions tab reads it here. */
function useHomeRead(projectId, reload) {
  const [state, setState] = useState({ status: 'loading', data: null });
  useEffect(() => {
    if (!projectId) return undefined;
    let alive = true;
    setState({ status: 'loading', data: null });
    cyclesApi.module('raise', projectId, SLUG)
      .then((data) => { if (alive) setState({ status: 'ready', data }); })
      .catch((error) => { if (alive) setState({ status: 'error', data: null, message: userFacingRaiseError(error, { fallback: '' }) }); });
    return () => { alive = false; };
  }, [projectId, reload]);
  return state;
}

/** D908's section-by-section compare of two versions. */
function useCompare(projectId, a, b, reload) {
  const [state, setState] = useState({ status: 'idle', rows: [] });
  useEffect(() => {
    if (!projectId || a == null || b == null) { setState({ status: 'idle', rows: [] }); return undefined; }
    let alive = true;
    setState({ status: 'loading', rows: [] });
    cyclesApi.narrativeCompare(projectId, a, b)
      .then((data) => { if (alive) setState({ status: 'ready', rows: compareView(data) }); })
      .catch(() => { if (alive) setState({ status: 'error', rows: [] }); });
    return () => { alive = false; };
  }, [projectId, a, b, reload]);
  return state;
}

const BTN_SECONDARY = 'inline-flex min-h-[36px] w-full items-center justify-center rounded-[9px] border border-axal-hairline bg-white px-3.5 py-2 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';

/** Duplicate opens a dialog that says what it creates; nothing in the version changes. */
function DuplicateDialog({ projectId, version, next, onClose, onDone }) {
  const [state, setState] = useState({ busy: false, error: '' });
  const run = () => {
    setState({ busy: true, error: '' });
    cyclesApi.recordAction('raise', projectId, SLUG, version.version, 'duplicate')
      .then(() => { onDone(); onClose(); })
      .catch((e) => setState({ busy: false, error: userFacingRaiseError(e, { fallback: 'The copy was not made.' }) }));
  };
  return (
    <Lightbox label={`Duplicate v${version.version}`} title={`Duplicate v${version.version}?`} onClose={onClose} width={480} testId="narrative-duplicate-dialog"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN_SECONDARY} onClick={onClose}>Cancel</button>
          <button type="button" className={BTN} disabled={state.busy} onClick={run} data-testid="narrative-duplicate-confirm">Duplicate</button>
        </div>
      )}>
      <p className={`m-0 text-[13px] leading-relaxed ${INK}`}>{duplicateSentence(version, next)}</p>
      {state.error && <p role="alert" className="m-0 mt-2 text-[12.5px] text-red-700 dark:text-red-300">{state.error}</p>}
    </Lightbox>
  );
}

/**
 * D9263: a version's revision as text. 0 is a real revision (a version saved and never edited, D5069), so it
 * prints "0"; only a row that does not carry the field (an older Worker) reads Not recorded.
 */
export const revisionText = (row) => (row && Number.isInteger(row.revision) ? String(row.revision) : null);

/** A cell's value, or the dotted Not recorded chip; a bar while the module read is in flight. */
function Cell({ value, loading, mono = false }) {
  if (loading) return <span className="block h-3 w-16 animate-pulse rounded bg-axal-ground dark:bg-gray-800" aria-hidden="true" />;
  return value ? <span className={`${mono ? 'font-mono' : ''} ${INK}`}>{value}</span> : <span className={`${NOT_SET} inline-block`}>{NOT_RECORDED}</span>;
}

/** NAR12's Read by in a row: the deck and its cards, or the dotted sentence that no deck reads it. */
function ReadByCell({ row, loading }) {
  if (loading) return <Cell loading />;
  if (!row) return <Cell />;
  return row.read_by?.cards?.length ? <span className={INK}>{readByLine(row)}</span> : <span className={`${NOT_SET} inline-block italic`}>{readByLine(row)}</span>;
}

/** D9104 (RAN24a): a row's Deck cell. The newest builds; an older row says it builds from the newest (◇) and opens it. */
function DeckCell({ entry, onBuild, testId = 'narrative-version-deck' }) {
  if (!entry) return null;
  if (entry.kind === 'build') {
    return <button type="button" className={`${BTN_SECONDARY} !w-fit min-h-[44px] lg:min-h-[32px] lg:py-1.5`} onClick={(e) => onBuild(e.currentTarget)} data-testid={`${testId}-build`}>{entry.label}</button>;
  }
  return (
    <span className="flex flex-col items-start gap-1" data-testid={`${testId}-older`}>
      <span className="max-w-[240px] rounded-[6px] border-[1.5px] border-dashed border-axal-violet px-2 py-0.5 font-mono text-[10.5px] font-bold leading-snug text-axal-violet dark:border-violet-400 dark:text-violet-300" title="Needs backend work">◇ {entry.tag}</span>
      <Link className={`${LINK} inline-flex min-h-[44px] items-center text-[12.5px] lg:min-h-0`} to={entry.href}>{entry.open}</Link>
    </span>
  );
}

const TH = 'px-3 py-2 text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const TD = 'px-3 py-2.5 align-middle text-[12.5px]';

/**
 * Versions (NAR12; D9104 rebuilds its list as RAN24a's table): every saved
 * version with its audience, saved date, author, revision, where it started,
 * who reads it and, for an editor, its Deck cell; two of them side by side
 * through D908's compare; and Duplicate or "Make vN the start of a new
 * version". No Delete is drawn. On a phone the table is one card per version.
 */
function VersionsTab({ projectId, versions, search, reload, onChanged, readOnly = false, phone = false }) {
  const [a, setA] = useState(() => versions[1]?.value ?? null);
  const [b, setB] = useState(() => versions[0]?.value ?? null);
  const [dup, setDup] = useState(null);
  const [building, setBuilding] = useState(null);
  const read = useHomeRead(projectId, reload);
  const part = homePart(read.data);
  const listed = part?.versions ?? [];
  const cmp = useCompare(projectId, a, b, reload);
  const label = (v) => versions.find((x) => x.value === String(v))?.label || `v${v}`;
  const row = (v) => listed.find((x) => String(x.version) === String(v)) || null;
  const picked = [b, a].filter((v) => v != null).map(row).filter(Boolean);
  const newest = newestOf(versions);
  const loading = read.status === 'loading';
  const deckCol = !readOnly;
  const openBuild = (node) => setBuilding({ ref: { current: node } });
  return (
    <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-[minmax(0,1fr)_280px]" data-testid="narrative-versions">
      <section className={`${CARD} min-w-0 lg:col-span-2`} data-testid="narrative-versions-table">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-800">
          <h2 className={`m-0 text-[15px] font-extrabold tracking-[-.015em] ${INK}`}>Versions</h2>
          <span className={`font-mono text-[12px] ${MUTED}`}>{versions.length} saved{newest != null ? ` · newest v${newest}` : ''}</span>
        </div>
        {read.status === 'error' || homeUnreadable(read.data)
          ? <div className="px-4 py-3"><Unreadable what="Where each version started" claim="This is not a claim that none are saved." /></div>
          : phone ? (
            <ul className="m-0 list-none p-0">
              {versions.map((v, i) => {
                const r = row(v.value);
                const entry = deckCol ? deckEntry(v.value, newest, { search }) : null;
                return (
                  <li key={v.value} className="flex flex-col gap-1 border-b border-axal-ground px-4 py-3 last:border-b-0 dark:border-gray-800" data-testid="narrative-version-row">
                    <Link to={versionHref(v.value, search)} className={`inline-flex min-h-[44px] items-center gap-2 text-[13.5px] font-bold ${INK}`}>
                      v{v.value}{i === 0 ? <span className={`text-[11px] font-semibold ${MUTED}`}>newest</span> : null}<span className={`text-[12px] font-semibold ${MUTED}`}>· {r?.audience || NOT_RECORDED}</span>
                    </Link>
                    {r ? <span className={`text-[12px] ${MUTED}`} data-testid="narrative-version-sub">{versionSub(r)} · revision {revisionText(r) ?? NOT_RECORDED}</span> : loading ? <Cell loading /> : null}
                    <span className={`text-[12px] ${MUTED}`}>Read by: <ReadByCell row={r} loading={loading} /></span>
                    {entry ? <div className="pt-1"><span className={`${EYEBROW} mb-1 block`}>Deck</span><DeckCell entry={entry} onBuild={openBuild} /></div> : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-axal-hairline dark:border-gray-800">
                    {['Version', 'Audience', 'Saved', 'By', 'Revision', 'Based on', 'Read by', ...(deckCol ? ['Deck'] : [])].map((c) => <th key={c} scope="col" className={`${TH} ${c === 'Revision' ? 'text-right' : ''}`}>{c}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {versions.map((v, i) => {
                    const r = row(v.value);
                    return (
                      <tr key={v.value} className="border-b border-axal-ground last:border-b-0 dark:border-gray-800" data-testid="narrative-version-row">
                        <td className={TD}>
                          <Link to={versionHref(v.value, search)} className={`flex flex-col font-bold ${INK} hover:text-axal-violet dark:hover:text-violet-300`}>
                            <span>v{v.value}</span>
                            {i === 0 ? <small className={`text-[11px] font-semibold ${MUTED}`} data-testid="narrative-version-newest">newest</small> : null}
                          </Link>
                        </td>
                        <td className={TD}><Cell value={r?.audience} loading={loading} /></td>
                        <td className={TD}><Cell value={r?.saved} loading={loading} mono /></td>
                        <td className={TD}><Cell value={r?.by} loading={loading} /></td>
                        <td className={`${TD} text-right`} data-testid="narrative-version-revision"><Cell value={revisionText(r)} loading={loading} mono /></td>
                        <td className={TD}><Cell value={r?.based_on} loading={loading} /></td>
                        <td className={TD}><ReadByCell row={r} loading={loading} /></td>
                        {deckCol ? <td className={TD}><DeckCell entry={deckEntry(v.value, newest, { search })} onBuild={openBuild} /></td> : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        <p className={`m-0 border-t border-axal-hairline px-4 py-2.5 text-[11.5px] dark:border-gray-800 ${MUTED}`}>Read by counts only the current deck’s cards.</p>
      </section>
      <section className={CARD} data-testid="narrative-compare">
        <div className="flex flex-wrap items-center gap-2.5 border-b border-axal-hairline px-4 py-3 dark:border-gray-800">
          <h2 className={`m-0 mr-auto text-[15px] font-extrabold tracking-[-.015em] ${INK}`}>Compare</h2>
          {versions.length > 1 && (
            <>
              <select aria-label="First version" className={SELECT} value={a ?? ''} onChange={(e) => setA(e.target.value)}>
                {versions.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
              </select>
              <span className={`text-[12px] ${MUTED}`}>with</span>
              <select aria-label="Second version" className={SELECT} value={b ?? ''} onChange={(e) => setB(e.target.value)}>
                {versions.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
              </select>
            </>
          )}
        </div>
        {versions.length < 2
          ? <p className={`m-0 px-4 py-4 text-[13px] ${MUTED}`} data-testid="narrative-compare-one">Save a second version to compare two side by side.</p>
          : cmp.status === 'error'
            ? <div className="px-4 py-3"><Unreadable what="The compare" claim="This is not a claim that the two versions are the same." /></div>
            : cmp.status !== 'ready'
              ? <div className="p-4"><Skeleton testId="narrative-compare-loading" /></div>
              : (
                <div className="grid grid-cols-1 gap-0 lg:grid-cols-2">
                  <span className={`hidden px-4 pt-3 lg:block ${EYEBROW}`}>{label(a)}</span>
                  <span className={`hidden px-4 pt-3 lg:block ${EYEBROW}`}>{label(b)}</span>
                  {cmp.rows.map((r) => (
                    <React.Fragment key={r.key}>
                      {[r.a, r.b].map((text, i) => (
                        <div key={i} className={`flex flex-col gap-1 px-4 py-2.5 ${r.changed ? 'lg:border-l-2 lg:border-axal-amber' : ''}`} data-testid={r.changed ? 'narrative-compare-changed' : undefined}>
                          <span className={EYEBROW}>{r.label}<span className="lg:hidden"> · {label(i ? b : a)}</span>{r.changed && i === 0 ? ' · changed' : ''}</span>
                          {text ? <span className={`whitespace-pre-line text-[13px] leading-relaxed ${INK}`}>{text}</span> : <span className={`${NOT_SET} w-fit`}>{NOT_RECORDED}</span>}
                        </div>
                      ))}
                    </React.Fragment>
                  ))}
                </div>
              )}
      </section>
      <div className="flex flex-col gap-3.5">
        <section className={CARD} data-testid="narrative-read-by">
          <h2 className={`m-0 border-b border-axal-hairline px-4 py-3 text-[15px] font-extrabold tracking-[-.015em] dark:border-gray-800 ${INK}`}>Read by</h2>
          {picked.map((r) => (
            <div key={r.version} className="flex flex-col gap-0.5 border-b border-axal-ground px-4 py-2.5 last:border-b-0 dark:border-gray-800">
              <span className={`text-[13px] font-semibold ${INK}`}>{label(r.version)}</span>
              <span className={`text-[12px] ${MUTED}`}>{readByLine(r)}</span>
              {r.read_by && <Link className={`${LINK} text-[12px]`} to={`/raise/pitch${tabSearch(search, null, false)}`}>Open in Pitch deck studio ›</Link>}
            </div>
          ))}
          {!picked.length && <p className={`m-0 px-4 py-3 text-[12.5px] ${MUTED}`}>{read.status === 'loading' ? 'Reading…' : NOT_RECORDED}</p>}
        </section>
        {!readOnly && b != null && (
          <section className={`${CARD} flex flex-col gap-2 p-4`} data-testid="narrative-actions">
            <h2 className={`m-0 text-[15px] font-extrabold tracking-[-.015em] ${INK}`}>Actions</h2>
            {row(b) && <button type="button" className={BTN_SECONDARY} onClick={() => setDup(row(b))} data-testid="narrative-duplicate">Duplicate v{b}</button>}
            {a != null && a !== b && <Link className={BTN_SECONDARY} to={startFromHref(a, search)} data-testid="narrative-start-from">Make v{a} the start of a new version</Link>}
            {picked.map(deleteLine).filter(Boolean).map((line) => <p key={line} className={`m-0 text-[12px] ${MUTED}`}>{line}</p>)}
          </section>
        )}
      </div>
      {!readOnly && dup && <DuplicateDialog projectId={projectId} version={dup} next={nextVersion(versions)} onClose={() => setDup(null)} onDone={onChanged} />}
      {!readOnly && building && newest != null ? <BuildDeckDialog projectId={projectId} version={newest} row={row(newest)} returnFocusTo={building.ref} onClose={() => setBuilding(null)} /> : null}
    </div>
  );
}

/**
 * Home's own parts (NAR1), under the module page's card and table: the four
 * tiles, "Needs you", "Objections heard" (D913) and the footer, from the module
 * read's `parts.narrative`. An admin (`admin`) gets no Answer it.
 * CycleRoute draws it as the module's part (D909); it reads nothing itself.
 */
export function NarrativeHome({ data, search, admin = false, projectId = null }) {
  // The module page's address: the venture is kept on Needs you's links.
  const here = useLocation().search;
  // D1463 (RR07): the founder's "Who read this narrative" is on Home as well as
  // Story, so a founder with no saved version still sees who read it. Never an admin's.
  const reads = !admin && projectId ? <NarrativeReads projectId={projectId} /> : null;
  if (homeUnreadable(data)) {
    return (
      <div className="flex flex-col gap-3.5">
        <div className={`${CARD} p-4`} data-testid="narrative-home-unreadable"><Unreadable what="Your narrative versions" claim="This is not a claim that none are saved." /></div>
        {reads}
      </div>
    );
  }
  const part = homePart(data);
  if (!part) return reads;
  const needs = needsYou(part, search ?? here);
  return (
    <div className="flex flex-col gap-3.5" data-testid="narrative-home">
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {homeTiles(part).map((t) => (
          <div key={t.key} className={`${CARD} flex flex-col gap-1 px-3.5 py-3`} data-testid={`narrative-tile-${t.key}`}>
            <span className={EYEBROW}>{t.label}</span>
            <span className={`font-mono text-[22px] font-extrabold ${t.waits ? MUTED : INK}`}>{t.value}</span>
            <span className={`text-[11.5px] leading-snug ${MUTED}`}>{t.sub}</span>
          </div>
        ))}
      </div>
      <section className={CARD} data-testid="narrative-needs-you">
        <div className="flex items-baseline justify-between border-b border-axal-hairline px-4 py-3 dark:border-gray-800">
          <h2 className={`m-0 text-[15px] font-extrabold tracking-[-.015em] ${INK}`}>Needs you</h2>
          <span className={`font-mono text-[12px] ${MUTED}`}>{needs.length}</span>
        </div>
        {needs.length === 0
          ? <p className={`m-0 px-4 py-3 text-[12.5px] ${MUTED}`}>{NEEDS_NONE}</p>
          : needs.map((n) => (
            <div key={n.key} className="flex flex-wrap items-start justify-between gap-2 border-b border-axal-ground px-4 py-2.5 last:border-b-0 dark:border-gray-800" data-testid="narrative-needs-row">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${PILL.bad}`}>{n.pill}</span>
                  <span className={`text-[13px] font-semibold ${INK}`}>{n.title}</span>
                </span>
                <span className={`text-[12px] ${MUTED}`}>{n.sub}</span>
              </div>
              <Link className={`${LINK} text-[12px]`} to={n.href}>Open the check ›</Link>
            </div>
          ))}
      </section>
      {/* D913 (#2697): the objections investors raised, from the part. */}
      <ObjectionsCard part={part} search={search ?? here} admin={admin} />
      <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="narrative-home-footer">{homeFooter(part)}</p>
      {reads}
    </div>
  );
}

/**
 * One tab of the tool, under the Raise header and the tool's tab bar.
 * `cards` are the Raise modules for the header's rail; `action` is Call for
 * Capital, as on every Raise module page.
 */
export function NarrativeTabPage({ tab, projectId, projectStatus = 'ready', onRetryProject, fixOn = true, search = '', cards, action, phone = false, admin: adminAccount = false }) {
  const [reload, setReload] = useState(0);
  const retry = useCallback(() => setReload((n) => n + 1), []);
  const list = useVersions(projectId, reload);
  // D5074 slice 3: every control below is the versions read's capability map (`narrativeStanding`). `adminAccount`
  // (the account, from CycleRoute) only words a refused read, which carries no map; it never draws a write.
  const standing = narrativeStanding(list.capabilities);
  const admin = standing.admin;
  const readOnly = standing.readOnly;
  const wanted = new URLSearchParams(String(search || '').replace(/^\?/, '')).get('version');
  const version = chosenVersion(list.versions, wanted);
  // Story reads the narrative's own stores (D910); Claims and Check read D912's claim routes.
  const here = TABS.find((t) => t.id === tab) || TABS[0];

  let body;
  // No venture means no versions read is made: say the venture list failed, never a skeleton.
  if (projectStatus === 'unreadable') body = <Unreadable what="Your ventures" claim="This is not a claim that you have none." onRetry={onRetryProject} />;
  else if (list.status === 'loading') body = <Skeleton testId="narrative-loading" />;
  // D914, NAR14b: the Worker refuses another venture's narrative; an admin's refusal is the reason gate's, above this page.
  else if (list.status === 'refused') body = adminAccount
    ? <p role="status" className={`m-0 text-[13px] ${INK}`} data-testid="narrative-refused">{list.message || 'You do not have access to this venture’s narrative.'}</p>
    : <NarrativeOtherVenture />;
  else if (list.status === 'error') body = <Unreadable what="Your narrative versions" claim="This is not a claim that none are saved." onRetry={retry} />;
  // Positioning may be read without a saved narrative version; admin controls remain read only.
  else if (tab === 'positioning') body = <PositioningTab projectId={projectId} version={version} readOnly={readOnly} />;
  else if (!list.versions.length) body = <NoVersion search={search} readOnly={readOnly} />;

  else if (tab === 'versions') body = <VersionsTab key={list.versions.map((v) => v.value).join(',')} projectId={projectId} versions={list.versions} search={search} reload={reload} onChanged={retry} readOnly={readOnly} phone={phone} />;
  else if (tab === 'story') body = (
    <>
      <StoryTab key={version} projectId={projectId} version={version} newest={list.versions[0]?.value ?? null} search={search} phone={phone} readOnly={readOnly} aiOn={fixOn}
        exportAs={admin ? 'admin' : readOnly ? null : 'founder'} />
      <NarrativeNotes projectId={projectId} version={version} admin={admin} />
      {admin ? null : <NarrativeReads projectId={projectId} />}
    </>
  );
  else if (tab === 'claims') body = <ClaimsTab key={version} projectId={projectId} version={version} search={search} admin={admin} phone={phone} />;
  else body = <CheckTab key={version} projectId={projectId} version={version} search={search} admin={admin} fixOn={fixOn && !readOnly} />;

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid={`narrative-${tab}-page`}>
      {phone
        ? <CycleBar back={{ label: TITLE, to: `${HOME_PATH}${tabSearch(search, null, false)}` }} title={here.label} eadwynLabel={`Raise · ${TITLE}`} />
        : <CycleHeader cycle="raise" cards={cards} active={SLUG} action={action} title={TITLE} sub={LINE} search={tabSearch(search, null, false)} />}
      <NarrativeTabBar active={tab} search={search} versions={list.versions} version={version} />
      {body}
    </div>
  );
}
