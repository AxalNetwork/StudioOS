/**
 * D7735 part 3 (#7735, canvas D7703-p4 RST-26 to RST-26F) — the owner names a teammate on ONE numbered report version,
 * removes one, and reads every verdict with its note and history. Read and written only through
 * `researchStudyReviews.js` (D7728), whose Worker decides who a teammate is, checks it again at every read, and holds
 * the limit.
 *
 * - A person is chosen by name from the Worker's list. There is no field for an email address or an id, and nobody is
 *   chosen in advance: naming lets a person read the version, so it is always the owner's own pick.
 * - No linked venture, a venture the owner can no longer read, no one to name and a failed read are four different
 *   answers, each with its own words. A failed read is Unavailable, never "nobody".
 * - After any refusal both reads are taken again, so the rows show what the Worker holds even when an answer was lost.
 *   The sentence shown is the Worker's, under the picker or under the row it is about.
 * - An archived project and a support session read only, and say which it is.
 * - Focus follows RST-26F: after Name to the picker, after Remove to the next row, after Keep to that row's Remove.
 *   One polite live region says what happened.
 * - A verdict is a teammate's word on a frozen version. It is kept apart from "Reviewed by you" and "Needs review".
 *
 * The caller gives it a `key` of project and version, so another version starts from its own reads and no answer
 * crosses over.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { researchStudyReviewsApi } from '../../../lib/api/researchStudyReviews.js';
import { activeSupportSession } from '../../../lib/supportSession.js';
import { DataState, StateChip } from '../../../ui/Honesty';
import { PhoneSheet } from '../../../ui/phone/PhoneSheet.jsx';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { CARD, DT, H2, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from './StudyParts.jsx';
import { studyHref } from './studyModel.js';
import { candidatesView, reviewersView, rowAfterRemove } from './studyReportRead.js';

const NOTICE = 'flex flex-col items-start gap-2 rounded-lg border border-axal-hairline bg-axal-ground px-3 py-2.5 text-[12.5px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-200';
const TAG = 'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-bold';
const TAGS = {
  plain: 'border-axal-hairline bg-axal-ground text-axal-ink dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100',
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  change: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
};
const DANGER = 'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-red-700 px-4 text-[12.5px] font-bold text-white hover:bg-red-800 aria-disabled:opacity-50 sm:min-h-[32px]';
const FOCUS = 'rounded-md focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600';

/** One read that keeps what it last showed while it is taken again. `put` is the answer of a write, newer than any read running. */
function useRead(fn) {
  const [read, setRead] = useState({ status: 'loading' });
  const seq = useRef(0);
  const run = useCallback(async () => {
    const id = ++seq.current;
    setRead((r) => (r.status === 'ok' ? r : { status: 'loading' }));
    let next;
    try { next = { status: 'ok', value: await fn() }; } catch (error) { next = { status: 'failed', error }; }
    if (seq.current === id) setRead(next);
  }, [fn]);
  const put = useCallback((change) => { seq.current += 1; setRead((r) => ({ status: 'ok', value: change(r.value) })); }, []);
  useEffect(() => () => { seq.current += 1; }, []);
  return [read, run, put];
}

const ErrorLine = ({ id, children, testid }) => (
  <p id={id} role="alert" className="text-[12.5px] font-semibold text-red-700 dark:text-red-300" data-testid={testid}>{children}</p>
);

/** The names, one choice. A person already named is marked and cannot be chosen again. */
function Picker({ people, picked, onPick, onName, onCancel, busy, error, groupRef, labelled }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2" data-testid="reviewer-picker">
      {labelled ? null : <span id={`${id}-l`} className="text-[12.5px] font-bold text-axal-ink dark:text-gray-100">Name a reviewer</span>}
      <div role="radiogroup" ref={groupRef} tabIndex={-1} aria-labelledby={labelled ? undefined : `${id}-l`} aria-label={labelled ? 'Name a reviewer' : undefined}
        aria-describedby={error ? `${id}-e` : undefined} className={`flex flex-col ${FOCUS}`} data-testid="reviewer-names">
        {people.map((p) => (
          <label key={p.id} className="flex min-h-[44px] items-center gap-2.5 px-1 text-[13px] text-axal-ink sm:min-h-[36px] dark:text-gray-100">
            <input type="radio" name={`${id}-pick`} disabled={p.named} checked={picked === p.id} onChange={() => onPick(p.id)}
              className="h-4 w-4 accent-violet-700" data-testid={`reviewer-pick-${p.id}`} />
            <span className={`min-w-0 break-words ${p.named ? 'text-axal-muted dark:text-gray-400' : ''}`}>{p.name}</span>
            {p.named ? <span className={`${TAG} ${TAGS.plain}`}>Named</span> : null}
          </label>
        ))}
      </div>
      {error ? <ErrorLine id={`${id}-e`} testid="reviewer-name-error">{error}</ErrorLine> : null}
      <span className={MUTED}>The venture’s founder and accepted co-founders, by name. You do not appear in your own list.</span>
      <div className="flex flex-wrap gap-2">
        {onCancel ? <button type="button" className={SECONDARY} onClick={onCancel} data-testid="reviewer-cancel">Cancel</button> : null}
        <button type="button" className={`${PRIMARY} aria-disabled:opacity-50`} disabled={picked == null} aria-disabled={busy ? 'true' : undefined}
          onClick={onName} data-testid="reviewer-name">{busy ? 'Naming…' : 'Name'}</button>
      </div>
    </div>
  );
}

function Row({ r, version, readOnly, asking, busy, error, onAsk, onKeep, onRemove, register }) {
  const id = useId();
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-axal-hairline px-3 py-2.5 text-[12.5px] dark:border-gray-700" data-testid={`reviewer-row-${r.uid}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <b className="break-words text-axal-ink dark:text-white">{r.name}</b>
          <span className={MUTED}>{r.named}</span>
          {r.removed ? <span className={MUTED}>{r.removed}</span> : r.canRead
            ? <span className={`${TAG} ${TAGS.ok} self-start`}><span aria-hidden="true">✓</span>Can open it</span>
            : <span className="text-axal-ink dark:text-gray-200"><b>Can no longer open it.</b> A reviewer must be the linked venture’s founder or an accepted co-founder.</span>}
        </div>
        {r.live ? (readOnly || asking ? null : (
          <button type="button" className={SECONDARY} ref={(n) => register(r.uid, n)} aria-label={`Remove ${r.name}`} onClick={onAsk} data-testid={`reviewer-remove-${r.uid}`}>Remove</button>
        )) : <span className={`${TAG} ${TAGS.plain}`}>Removed</span>}
      </div>
      {asking ? (
        <div role="alertdialog" aria-labelledby={`${id}-q`} tabIndex={-1} ref={(n) => register(`ask:${r.uid}`, n)}
          onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); onKeep(); } }}
          className={`flex flex-col gap-2 ${FOCUS}`} data-testid={`reviewer-ask-${r.uid}`}>
          <p id={`${id}-q`} className="text-axal-ink dark:text-gray-100"><b>Remove {r.name}?</b> They can no longer open version {version}. Their verdicts stay here.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={DANGER} aria-disabled={busy ? 'true' : undefined} onClick={onRemove} data-testid={`reviewer-remove-confirm-${r.uid}`}>{busy ? 'Removing…' : 'Remove'}</button>
            <button type="button" className={`${SECONDARY} aria-disabled:opacity-50`} aria-disabled={busy ? 'true' : undefined} onClick={() => { if (!busy) onKeep(); }} data-testid={`reviewer-keep-${r.uid}`}>Keep</button>
          </div>
        </div>
      ) : null}
      {error ? <ErrorLine testid={`reviewer-error-${r.uid}`}>{error}</ErrorLine> : null}
    </li>
  );
}

function Verdicts({ version, verdicts, phone }) {
  const [all, setAll] = useState(false);
  const earlier = verdicts.filter((v) => v.earlier).length;
  const shown = phone && !all ? verdicts.filter((v) => !v.earlier) : verdicts;
  return (
    <section className={CARD} aria-labelledby="report-verdicts-h" data-testid="report-verdicts">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="report-verdicts-h" className={H2}>Verdicts</h3><span className={MUTED}>newest first</span>
      </div>
      <ul tabIndex={0} aria-label={`Verdicts on version ${version}, newest first`} className={`flex flex-col gap-2 ${FOCUS}`} data-testid="report-verdict-list">
        {shown.map((v) => (
          <li key={v.uid} className="flex flex-col gap-1 rounded-lg border border-axal-hairline px-3 py-2.5 text-[12.5px] text-axal-ink dark:border-gray-700 dark:text-gray-100" data-testid={`report-verdict-${v.uid}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <b className="min-w-0 break-words">{v.name}</b>
              <span className={`${TAG} ${v.verdict === 'approved' ? TAGS.ok : v.verdict === 'changes_requested' ? TAGS.change : TAGS.plain}`}>
                {v.verdict === 'approved' ? <span aria-hidden="true">✓</span> : v.verdict === 'changes_requested' ? <span aria-hidden="true">✎</span> : null}{v.words}
              </span>
            </div>
            {v.note ? <p className="whitespace-pre-wrap break-words">“{v.note}”</p> : <p className={MUTED}>No note</p>}
            <span className={MUTED}>{v.date ?? 'Date not recorded'}{v.earlier ? ' · earlier, kept as history' : ''}</span>
          </li>
        ))}
      </ul>
      {phone && earlier ? (
        <button type="button" className={`${TEXT_BTN} self-start`} aria-expanded={all} onClick={() => setAll((x) => !x)} data-testid="report-verdicts-earlier">
          {all ? 'Hide earlier verdicts' : `${earlier} earlier ${earlier === 1 ? 'verdict' : 'verdicts'}`}
        </button>
      ) : null}
      <span className={MUTED}>A verdict is a teammate’s word on this frozen version. It is not Reviewed by you, and not Needs review.</span>
    </section>
  );
}

/** A refusal that means nothing here can be written any more, as the read-only mode it puts the section in. */
const LOCKS = { support_read_only: 'support', project_archived: 'archived' };

export default function StudyReviewers({ projectUid, version, venture, archived: archivedNow }) {
  const phone = usePhoneWidth();
  // What the Worker said since the page was read: archived in another tab, or a support session this browser did not know of.
  const [lock, setLock] = useState(() => (activeSupportSession() != null ? 'support' : null));
  const archived = archivedNow || lock === 'archived';
  const support = lock === 'support';
  const readOnly = archived || support;
  const readBoard = useCallback(() => researchStudyReviewsApi.reviewers(projectUid, version), [projectUid, version]);
  const readPeople = useCallback(() => researchStudyReviewsApi.candidates(projectUid, version), [projectUid, version]);
  const [boardRead, runBoard, putBoard] = useRead(readBoard);
  const [peopleRead, runPeople] = useRead(readPeople);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(null);
  const [busy, setBusy] = useState(null);
  const [nameError, setNameError] = useState(null);
  const [asking, setAsking] = useState(null);
  const [rowError, setRowError] = useState(null);
  const [said, setSaid] = useState('');
  const alive = useRef(true);
  const writing = useRef(false);
  const head = useRef(null);
  const names = useRef(null);
  const opener = useRef(null);
  const nodes = useRef({});
  const goTo = useRef(null);
  const register = (key, node) => { if (node) nodes.current[key] = node; else delete nodes.current[key]; };

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { runBoard(); }, [runBoard]);
  useEffect(() => { if (!readOnly) runPeople(); }, [readOnly, runPeople]);

  const board = reviewersView(boardRead);
  const people = candidatesView(peopleRead, board);
  const nobody = board.count === 0;
  const sheet = phone && open;
  const inline = !phone && (open || !nobody);
  // A person who was named or has left the list is no longer a choice.
  const choice = people.people?.some((p) => p.id === picked && !p.named) ? picked : null;
  // Forgotten, not only hidden: once named and later removed, that person must not come back already chosen.
  useEffect(() => { if (picked != null && people.people && choice == null) setPicked(null); });

  // Focus moves once what it moves to is drawn. The heading is always there, so focus never falls to the page top.
  useEffect(() => {
    const want = goTo.current;
    if (!want) return;
    goTo.current = null;
    (want.map((k) => (k === 'names' ? names.current ?? opener.current : nodes.current[k])).find(Boolean) ?? head.current)?.focus?.();
  });

  // The answer of a write is the whole list; only the limit stays as it was read.
  const take = (answer) => putBoard((old) => ({ ...answer, limit: answer?.limit ?? old?.limit }));
  const readAgain = () => Promise.all([runBoard(), runPeople()]);

  const name = async () => {
    if (writing.current || choice == null) return;
    const who = people.people.find((p) => p.id === choice);
    writing.current = true; setBusy('name'); setNameError(null); setRowError(null);
    try {
      const answer = await researchStudyReviewsApi.nameReviewer(projectUid, version, choice);
      if (!alive.current) return;
      take(answer); setPicked(null); setOpen(false); setSaid(`${who.name} named on version ${version}`);
      if (!phone) goTo.current = ['names'];
    } catch (error) {
      if (LOCKS[error?.code]) { if (alive.current) { setLock(LOCKS[error.code]); setOpen(false); } }
      else await readAgain();
      if (!alive.current) return;
      setNameError(error?.message || 'The reviewer was not named.');
      // Name may now be disabled, or gone with the picker.
      goTo.current = ['names'];
    } finally {
      writing.current = false;
      if (alive.current) setBusy(null);
    }
  };

  const remove = async (row) => {
    if (writing.current) return;
    writing.current = true; setBusy(row.uid); setNameError(null); setRowError(null);
    try {
      const answer = await researchStudyReviewsApi.removeReviewer(projectUid, version, row.uid);
      if (!alive.current) return;
      const next = rowAfterRemove(reviewersView({ status: 'ok', value: answer }).rows ?? [], row.uid);
      take(answer); setSaid(`${row.name} removed`);
      goTo.current = [next, 'names'];
    } catch (error) {
      if (LOCKS[error?.code]) { if (alive.current) setLock(LOCKS[error.code]); }
      else await readAgain();
      if (!alive.current) return;
      setRowError({ uid: row.uid, text: error?.message || 'The reviewer was not removed.' });
      goTo.current = [row.uid, 'names'];
    } finally {
      writing.current = false;
      if (alive.current) { setAsking(null); setBusy(null); }
    }
  };

  const closeSheet = useCallback(() => { setOpen(false); setPicked(null); setNameError(null); }, []);
  const picker = (extra) => (
    <Picker people={people.people} picked={choice} onPick={(id) => { setPicked(id); setNameError(null); }} onName={name} busy={busy === 'name'} error={nameError} groupRef={names} {...extra} />
  );
  const openButton = (
    <button type="button" ref={opener} className={`${PRIMARY} self-start`} aria-haspopup={phone ? 'dialog' : undefined}
      onClick={() => { setOpen(true); if (!phone) goTo.current = ['names']; }} data-testid="reviewer-open-picker">Name a reviewer</button>
  );
  const refused = !readOnly && people.state === 'refused';
  // A refused write's sentence belongs under the picker or its row. When the read after it took those away, it is said here.
  const pickerShown = board.state === 'value' && !readOnly && people.state === 'value' && (inline || sheet);
  const stray = readOnly ? null : (nameError && !pickerShown ? nameError : null) ?? (rowError && !board.rows?.some((r) => r.uid === rowError.uid) ? rowError.text : null);
  const nobodyLine = <b>Nobody is reviewing version {version}.</b>;

  let choose = null;
  if (readOnly) choose = nobody ? <p className={NOTICE} data-testid="reviewer-nobody">{nobodyLine}</p> : null;
  else if (people.state === 'loading') choose = <DataState state="loading" size="block" />;
  else if (people.state === 'unavailable') {
    choose = <DataState state="unavailable" size="block" what="Who can be named" claim="Nobody can be named until it is read." retryLabel="Try again"
      onRetry={() => { head.current?.focus?.(); runPeople(); }} />;
  } else if (people.state === 'no_venture') {
    choose = (
      <div className={NOTICE} data-testid="reviewer-no-venture">
        <b>Link a venture on Scope before you ask for a review.</b>
        <Link className={SECONDARY} to={studyHref(projectUid, 'scope')}>Go to Scope</Link>
      </div>
    );
  } else if (people.state === 'refused') {
    choose = (
      <div className={NOTICE} data-testid="reviewer-refused">
        <b>{people.message}</b>{board.count ? <span>The reviewers already named on version {version} stay listed below.</span> : null}
      </div>
    );
  } else if (people.state === 'none') {
    choose = (
      <div className={NOTICE} data-testid="reviewer-no-one">
        <span><b>{venture?.name ?? 'The linked venture'} has no co-founder to name.</b>
          {venture?.id != null ? <> Add one on <Link className="font-bold text-violet-700 underline dark:text-violet-300" to={`/projects/${encodeURIComponent(venture.id)}/settings/team`}>the venture’s team page</Link>.</> : null}</span>
      </div>
    );
  } else if (inline) choose = picker();
  else choose = nobody ? <div className={NOTICE} data-testid="reviewer-nobody">{nobodyLine}{openButton}</div> : openButton;

  return (
    <>
      <section className={CARD} aria-labelledby="report-reviewers-h" data-testid="report-reviewers">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="report-reviewers-h" ref={head} tabIndex={-1} className={`${H2} ${FOCUS}`}>Reviewers</h3>
          {readOnly ? <StateChip kind="not_applicable" label="Read only" /> : refused ? <StateChip kind="refused" /> : <span className={MUTED}>Only you see this</span>}
        </div>
        {archived ? <p className={MUTED} data-testid="reviewer-read-only">This study is archived. Its reviewers and verdicts stay readable; nobody can be named or removed.</p>
          : support ? <p className={NOTICE} data-testid="reviewer-read-only"><b>Support session · read-only</b><span>You are in a support session on this study, so nobody can be named or removed here.</span></p>
            : people.state === 'no_venture' ? null
              : <p className={MUTED}>Ask a co-founder to read version {version} and record a verdict. They see this version only, read-only, with no download.</p>}
        <p role="status" aria-live="polite" className="sr-only" data-testid="reviewer-said">{said}</p>
        {stray ? <ErrorLine testid="reviewer-write-error">{stray}</ErrorLine> : null}
        {board.state === 'loading' ? <DataState state="loading" size="block" /> : null}
        {board.state === 'unavailable' ? (
          <DataState state="unavailable" size="block" what="The reviewers" claim="That is not the same as nobody being named." retryLabel="Try again"
            onRetry={() => { head.current?.focus?.(); runBoard(); if (!readOnly) runPeople(); }} />
        ) : null}
        {board.state === 'value' ? (
          <>
            {choose}
            {board.rows.length ? (
              <div className="flex flex-col gap-2">
                <h4 className={DT}>On this version{board.count ? ` · ${board.count}${board.limit ? ` of ${board.limit}` : ''}` : ''}</h4>
                <ul className="flex flex-col gap-2" data-testid="reviewer-rows">
                  {board.rows.map((r) => (
                    <Row key={r.uid} r={r} version={version} readOnly={readOnly} asking={asking === r.uid && r.live && !readOnly} busy={busy === r.uid} register={register}
                      error={rowError?.uid === r.uid && !readOnly ? rowError.text : null}
                      onAsk={() => { if (writing.current) return; setAsking(r.uid); setRowError(null); goTo.current = [`ask:${r.uid}`]; }}
                      onKeep={() => { setAsking(null); goTo.current = [r.uid]; }} onRemove={() => remove(r)} />
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}
        {sheet && pickerShown ? (
          <PhoneSheet title="Name a reviewer" onClose={closeSheet} opener={opener}>
            <p className={`${MUTED} mb-2`}>Version {version}{venture?.name ? ` · the founder and co-founders of ${venture.name}, by name` : ''}</p>
            {picker({ labelled: true, onCancel: closeSheet })}
          </PhoneSheet>
        ) : null}
      </section>
      {board.state === 'value' && board.verdicts.length ? <Verdicts version={version} verdicts={board.verdicts} phone={phone} /> : null}
    </>
  );
}
