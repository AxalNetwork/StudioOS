import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lightbox, Unreadable, actionGhost, actionPrimary } from '../../../ui';
import { companyActionsApi } from '../../../lib/api/companyActions.js';
import { reportError } from '../../../lib/log';
import { RestoreDialog } from './LifecycleDialogs';
import { CompanyMark, ProjectMark } from './portfolioUi.jsx';
import { TAB_PATHS, companyPathFor } from './companiesModel';
import {
  ARCHIVED, archivedCompanies, datesLine, discardForToday, discardedToday, proposalLine, restoreCopy, restoreOutcome, soonVentures,
} from './archivedModel.js';

/**
 * D9829 part 2 (#9829) — Portfolio › Archived, built to CMP20 to CMP24. A reconstruction from the canvas.
 *
 * Two groups, each its own read: a failed or slow one never empties the other, and neither says 0 before it answers.
 * A company is restored by its primary admin (`RestoreDialog`, D1139); a venture by the founder who owns it, through one
 * confirm that says what comes back and then says the Worker's answer inside itself. The proposal above the groups is a
 * rule over the trash dates: Accept opens that same confirm, and nothing here restores anything by itself.
 */

const CARD = 'rounded-xl border border-axal-hairline bg-white dark:border-gray-800 dark:bg-gray-900';
const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-axal-muted dark:text-gray-400';
const BTN = 'inline-flex min-h-[44px] w-full shrink-0 items-center justify-center rounded-[9px] border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:border-axal-violet disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 sm:min-h-[36px] sm:w-auto';
const ROW = 'flex flex-wrap items-center gap-3 border-t border-axal-hairline py-3 first:border-0 first:pt-0 dark:border-gray-800';
const LINK = 'font-semibold text-axal-violet hover:text-axal-violet-deep dark:text-violet-300 dark:hover:text-violet-200';

function Group({ id, title, count, children, note, busy }) {
  return (
    <section className={`${CARD} flex flex-col gap-2 px-4 py-3`} aria-labelledby={id} aria-busy={busy || undefined} data-testid={id}>
      <h3 id={id} tabIndex={-1} className={`m-0 text-[13.5px] font-extrabold ${INK}`}>
        {title}{count == null ? null : <> · <span className="font-mono" data-testid={`${id}-count`}>{count}</span></>}
      </h3>
      {children}
      {note ? <p className={`m-0 text-[12px] leading-[1.5] ${MUTED}`}>{note}</p> : null}
    </section>
  );
}

function Waiting({ testId }) {
  return (
    <div className="flex items-center gap-3 py-2" data-testid={testId}>
      <span className="sr-only">Reading…</span>
      <span aria-hidden="true" className="h-9 w-9 rounded-[24%] bg-axal-ground dark:bg-gray-800" />
      <span aria-hidden="true" className="flex flex-1 flex-col gap-2">{[45, 70].map((w) => <i key={w} className="h-2.5 rounded-full bg-axal-ground dark:bg-gray-800" style={{ width: `${w}%` }} />)}</span>
    </div>
  );
}

/** One venture's confirm, and then the Worker's answer in the same dialog (CMP21, CMP22D). */
export function RestoreVentureDialog({ venture, live, onClose, onRestored, onChanged, restore = companyActionsApi.restoreProject }) {
  const [state, setState] = useState({ busy: false, result: null });
  const lock = useRef(false);
  const alive = useRef(true);
  const body = useRef(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const copy = restoreCopy(venture);
  const { busy, result } = state;
  // The pressed button is disabled or gone once the answer is in, so focus goes to the dialog, which its title names.
  useEffect(() => { if (result) body.current?.closest?.('[role="dialog"]')?.focus?.(); }, [result]);
  const settled = result && result.outcome !== 'unknown';
  // The row is gone in these two answers, and may be after an answer that never came: the lists are read again.
  const close = () => {
    if (lock.current) return;
    if (result && ['already', 'gone', 'unknown'].includes(result.outcome)) onChanged();
    onClose();
  };
  const go = async () => {
    if (lock.current) return;
    lock.current = true; setState({ busy: true, result: null });
    let next;
    try { next = restoreOutcome(venture, { answer: (await restore(venture.id)) || {} }); } catch (error) {
      reportError('companies:restore-venture', error);
      next = restoreOutcome(venture, { error, live });
    }
    lock.current = false;
    if (next.outcome === 'restored') { onRestored(venture); return; }
    if (alive.current) setState({ busy: false, result: next });
  };
  return (
    <Lightbox label={settled ? result.title : copy.title} title={settled ? result.title : copy.title} onClose={close} width={520} phone="sheet" testId="restore-venture-dialog"
      footer={(
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" className={`${actionGhost} min-h-[44px] w-full sm:min-h-0 sm:w-auto`} onClick={close} disabled={busy} data-testid="restore-venture-cancel">{settled ? 'Close' : 'Cancel'}</button>
          {settled ? null : (
            <button type="button" className={`${actionPrimary} min-h-[44px] w-full sm:min-h-0 sm:w-auto`} onClick={go} disabled={busy} data-testid="restore-venture-confirm">
              {busy ? 'Restoring…' : result ? 'Try again' : 'Restore'}
            </button>
          )}
        </div>
      )}>
      <div ref={body} className="flex flex-col gap-3 px-5 py-4" data-outcome={result?.outcome}>
        {settled ? null : copy.body.map((line, i) => <p key={line} className={`m-0 text-[13px] leading-[1.5] ${i ? MUTED : INK}`}>{line}</p>)}
        {result ? (
          <p role={result.outcome === 'already' ? 'status' : 'alert'} data-testid="restore-venture-answer"
            className="m-0 rounded-[10px] border border-axal-hairline bg-axal-ground px-3 py-2.5 text-[13px] leading-[1.5] text-axal-ink dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100">
            {result.line}
          </p>
        ) : null}
        {result?.outcome === 'full' ? (
          <p className="m-0 flex flex-wrap gap-4 text-[13px]">
            <Link className={`${LINK} inline-flex min-h-[44px] items-center sm:min-h-0`} to="/account/billing" data-testid="restore-venture-plans">See plans</Link>
            <Link className={`${LINK} inline-flex min-h-[44px] items-center sm:min-h-0`} to={TAB_PATHS.projects} data-testid="restore-venture-projects">Open Projects</Link>
          </p>
        ) : null}
      </div>
    </Lightbox>
  );
}

/** Eadwyn's proposal, answered where it lands (CMP20B). `onReview` gets the ventures to confirm, one at a time. */
function Proposal({ ventures, onReview, onDiscard }) {
  const [editing, setEditing] = useState(false);
  const [off, setOff] = useState(() => new Set());
  const picked = ventures.filter((v) => !off.has(v.id));
  const toggle = (id) => setOff((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const small = 'inline-flex min-h-[44px] items-center rounded-[9px] border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:border-axal-violet disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 sm:min-h-[32px]';
  return (
    <section id="archived-proposal" tabIndex={-1} aria-label="Eadwyn’s proposal" data-testid="archived-proposal"
      className="flex flex-col gap-2 rounded-xl border border-violet-200 bg-axal-lavender px-4 py-3 dark:border-violet-800 dark:bg-violet-950/40">
      <span className="text-[10.5px] font-bold uppercase tracking-[.07em] text-axal-violet-deep dark:text-violet-300"><span aria-hidden="true">◇ </span>{editing ? 'Edit' : 'Eadwyn proposal'}</span>
      <p className={`m-0 text-[13.5px] font-bold ${INK}`}>{editing ? ARCHIVED.editTitle : proposalLine(ventures)}</p>
      {editing ? ventures.map((v) => (
        <label key={v.id} className={`flex min-h-[44px] items-center gap-2 text-[13px] ${INK}`}>
          <input type="checkbox" checked={!off.has(v.id)} onChange={() => toggle(v.id)} data-testid={`archived-proposal-pick-${v.id}`} />
          <span><b className="block break-words">{v.name}</b><span className={`text-[12px] ${MUTED}`}>deleted for good {v.gone} · {v.leftLine}</span></span>
        </label>
      )) : null}
      <p className={`m-0 text-[12px] ${MUTED}`}>{editing ? ARCHIVED.editNote : ARCHIVED.why}</p>
      <div className="flex flex-wrap gap-2">
        {editing ? (
          <>
            <button type="button" className={small} disabled={!picked.length} onClick={() => onReview(picked)} data-testid="archived-proposal-review">Review {picked.length} in turn</button>
            <button type="button" className={small} onClick={() => setEditing(false)} data-testid="archived-proposal-back">Back</button>
          </>
        ) : (
          <>
            <button type="button" className={small} onClick={() => onReview(ventures)} data-testid="archived-proposal-accept">Accept</button>
            <button type="button" className={small} onClick={() => setEditing(true)} data-testid="archived-proposal-edit">Edit</button>
            <button type="button" className={small} onClick={onDiscard} data-testid="archived-proposal-discard">Discard</button>
          </>
        )}
      </div>
      {editing ? null : <p className={`m-0 text-[12px] ${MUTED}`}>{ARCHIVED.foot}</p>}
    </section>
  );
}

/**
 * `ventures` is null for a member with no trash of their own (only the founder licence has one); then only companies are drawn.
 * `onProposal` tells the page how many proposals wait, for the rail.
 */
export default function ArchivedTab({ companies, trash, ventures, live = null, retry, onRestored, onProposal }) {
  const [company, setCompany] = useState(null);
  const [queue, setQueue] = useState([]);
  const [discarded, setDiscarded] = useState(() => discardedToday());
  const [settle, setSettle] = useState(null);
  const cos = companies.data ? archivedCompanies(companies.data) : null;
  const soon = ventures ? soonVentures(ventures) : [];
  const line = discarded ? null : proposalLine(soon);
  // The page takes the rail away when this tab closes. Clearing it here as well would run after that and put it back.
  useEffect(() => { onProposal?.(line); }, [line, onProposal]);
  // After a restore the row is gone, so focus goes to its group's heading.
  useEffect(() => { if (settle) { document.getElementById?.(settle)?.focus?.(); setSettle(null); } }, [settle]);

  const cosFailed = companies.status === 'error';
  const trashFailed = trash?.status === 'error';
  if (cos && !cos.length && !cosFailed && (ventures === null || (trash.data && !ventures.length && !trashFailed))) {
    return (
      <div className={`${CARD} flex flex-col items-center gap-2 px-6 py-8 text-center`} data-testid="archived-none">
        <span aria-hidden="true" className={`text-[18px] ${MUTED}`}>○</span>
        <h3 className={`m-0 text-[14px] font-extrabold ${INK}`}>{ARCHIVED.empty}</h3>
        <p className={`m-0 max-w-[420px] text-[12.5px] ${MUTED}`}>{ventures === null ? ARCHIVED.emptyCompaniesNote : ARCHIVED.emptyNote}</p>
        {ventures === null ? null : <Link className={BTN} to={TAB_PATHS.projects}>Back to Projects</Link>}
      </div>
    );
  }
  const next = () => setQueue((q) => q.slice(1));
  return (
    <div className="flex flex-col gap-3" data-testid="archived-tab">
      {line ? <Proposal key={`proposal-${soon.map((v) => v.id).join()}`} ventures={soon} onReview={setQueue} onDiscard={() => { discardForToday(); setDiscarded(true); setSettle('archived-ventures'); }} /> : null}

      <Group id="archived-companies" title={ARCHIVED.companies} count={cosFailed || !cos ? null : cos.length} busy={!cos && !cosFailed}>
        {cosFailed ? <Unreadable what={ARCHIVED.companies} claim="That is not the same as none." onRetry={retry} />
          : !cos ? <Waiting testId="archived-companies-loading" />
            : !cos.length ? <p className={`m-0 text-[12.5px] ${MUTED}`}>{ARCHIVED.noCompanies}</p>
              : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {cos.map((c) => (
                    <li key={c.uid} className={ROW} data-testid={`archived-company-${c.uid}`}>
                      <CompanyMark name={c.name} logoUrl={c.logoUrl} size={36} />
                      <span className="min-w-0 flex-1">
                        <b className={`block break-words text-[14px] ${INK}`}>{c.name}</b>
                        <span className={`text-[12px] ${MUTED}`}>Archived {c.archived} · {c.primary ? 'Primary admin' : 'Member'}</span>
                      </span>
                      {c.primary
                        ? <button type="button" className={BTN} aria-label={`Restore company ${c.name}`} onClick={() => setCompany(c)} data-testid={`archived-company-restore-${c.uid}`}>Restore company</button>
                        : <span className={`text-[12px] ${MUTED}`}>{ARCHIVED.adminOnly}</span>}
                    </li>
                  ))}
                </ul>
              )}
      </Group>

      {ventures === null ? null : (
        <Group id="archived-ventures" title={ARCHIVED.ventures} count={trashFailed || !trash.data ? null : ventures.length} busy={!trash.data && !trashFailed} note={trashFailed ? null : ARCHIVED.note}>
          {trashFailed ? <Unreadable what={ARCHIVED.ventures} claim="That is not the same as none." onRetry={retry} />
            : !trash.data ? <Waiting testId="archived-ventures-loading" />
              : !ventures.length ? <p className={`m-0 text-[12.5px] ${MUTED}`}>{ARCHIVED.noVentures}</p>
                : (
                  <ul className="m-0 flex list-none flex-col p-0">
                    {ventures.map((v) => (
                      <li key={v.id} className={ROW} data-testid={`archived-venture-${v.id}`}>
                        <ProjectMark name={v.name} size={36} />
                        <span className="flex min-w-0 flex-1 basis-[200px] flex-col gap-0.5">
                          <b className={`break-words text-[14px] ${INK}`}>{v.name}</b>
                          <span className={`text-[12px] ${MUTED}`}>{v.place}</span>
                          <span className={`text-[12px] ${MUTED}`}>{datesLine(v)}</span>
                          {v.leftLine ? (
                            <span className={`text-[12px] ${v.soon ? 'font-bold text-amber-800 dark:text-amber-300' : MUTED}`} data-soon={v.soon ? 'true' : 'false'} data-testid={`archived-left-${v.id}`}>
                              {v.soon ? <span aria-hidden="true">▲ </span> : null}{v.leftLine}
                            </span>
                          ) : null}
                        </span>
                        <button type="button" className={BTN} aria-label={`Restore ${v.name}`} onClick={() => setQueue([v])} data-testid={`archived-venture-restore-${v.id}`}>Restore</button>
                      </li>
                    ))}
                  </ul>
                )}
        </Group>
      )}

      {company ? (
        <RestoreDialog company={company} onClose={(asked) => { setCompany(null); if (asked) retry(); }} onDone={() => {
          setCompany(null); setSettle('archived-companies');
          onRestored(`${company.name} is back in your switcher.`, { to: companyPathFor(company.uid), switcher: true });
        }} />
      ) : null}
      {queue[0] ? (
        <RestoreVentureDialog key={`restore-${queue[0].id}`} venture={queue[0]} live={live} onClose={() => { setQueue([]); }} onChanged={() => { setSettle('archived-ventures'); retry(); }}
          onRestored={(v) => { next(); setSettle('archived-ventures'); onRestored(`${v.name} is back in Projects.`, { to: `${TAB_PATHS.projects}/${v.id}` }); }} />
      ) : null}
    </div>
  );
}
