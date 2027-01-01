import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { BTN_GHOST, LINK, MONO, MUTED } from '../useoffunds/UseOfFundsParts';
import { BOX, BlockNote, Chip, ErrorLine, H2, INK, TD, TH, WhyButton } from './RoundParts.jsx';
import { AddGapSheet, AssignSheet, GapSheet } from './RoundGapSheets.jsx';
import { GAP_CHIP, GAP_ORDER, count, dayText, doneBlock, gapCounts, gapState, openOf, personName } from './roundReviewModel.js';

/**
 * D10647 part 3 (#10647): the readiness checklist of the latest revision (RRV-02, RRV-P2). One owner per gap, what it
 * holds up, its evidence and its due date. A gap that waits for a term, or has no evidence, says why it is not done.
 */
export function ReadinessList({ review, query, phone, onBack }) {
  const { view, latest: r } = review;
  const [open, setOpen] = useState(null);
  const [said, setSaid] = useState(null);
  const [error, setError] = useState('');
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus?.(); }, []);
  const g = r.gaps, items = g.items || [];
  const off = view.viewer.owner ? null : view.viewer.reason;
  const counts = gapCounts(items);
  const gap = open?.uid ? items.find((x) => x.uid === open.uid) : null;
  const close = () => setOpen(null);
  // The new counts come from the list as it will read, so the announcement and the chips agree.
  const wrote = (text, { uid, patch, undo } = {}) => {
    const next = patch ? items.map((x) => (x.uid === uid ? { ...x, ...patch } : x)) : null;
    const left = next ? gapCounts(next).unassigned : null;
    setSaid({ text: next ? `${text} Readiness: ${openOf(next)}, ${left ? `${count(left)} unassigned` : 'none unassigned'}.` : text, undo: undo || null });
    setError(''); close(); review.reload();
  };
  const undo = async () => {
    const { uid, body, version } = said.undo;
    try { await review.client.updateGap(review.projectId, uid, { ...body, expected_version: version }); setSaid({ text: 'Undone. The owner and due date are as they were.' }); setError(''); review.reload(); }
    catch (e) { setError(userFacingRaiseError(e, { fallback: 'It was not undone: that could not reach StudioOS. Try again.' })); }
  };
  const blocked = items.filter((x) => x.state !== 'done' && x.term && doneBlock(x, r.instruments, 'any'));
  const owner = (x) => (x.assignee?.can_reach ? personName(x.assignee) : <span className="whitespace-nowrap font-bold">+ Assign owner</span>);
  const ownerCell = (x) => (off ? <span className={INK}>{x.assignee?.can_reach ? personName(x.assignee) : 'No owner'}</span>
    : <button type="button" className={`min-h-[34px] rounded-lg border px-2.5 text-left text-[12.5px] max-md:min-h-[44px] ${INK} ${x.assignee?.can_reach ? 'border-transparent bg-transparent hover:border-axal-hairline dark:hover:border-gray-700' : 'border-gray-400 bg-white dark:border-gray-500 dark:bg-gray-900'}`} onClick={() => setOpen({ kind: 'assign', uid: x.uid })} aria-label={`${x.assignee?.can_reach ? `${personName(x.assignee)}. Change the owner` : 'Assign an owner'} of ${x.label}`} data-testid={`rrv-owner-${x.uid}`}>{owner(x)}</button>);
  const name = (x) => (off ? <b className={INK}>{x.label}</b> : <button type="button" className={`border-0 bg-transparent p-0 text-left text-[12.5px] font-bold underline-offset-2 hover:underline max-md:min-h-[44px] max-md:text-[14px] ${INK}`} onClick={() => setOpen({ kind: 'gap', uid: x.uid })} data-testid={`rrv-gap-${x.uid}`}>{x.label}</button>);
  const evidence = (x) => (x.evidence?.state === 'attached' ? '✓ Document attached' : x.evidence ? 'The document has left the data room' : 'None attached');
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="rrv-readiness">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h2 ref={heading} tabIndex={-1} className={`m-0 text-[20px] font-extrabold tracking-tight outline-none ${INK}`}>Readiness for r{r.revision}</h2>
          <p className={`m-0 text-[12.5px] ${MUTED}`}>Each gap has one owner and says what it holds up. Only a person owns a gap.</p></div>
        <div className="flex flex-wrap gap-2"><WhyButton why={off || (g.state !== 'ok' ? 'The checklist could not be read, so nothing is added to it.' : null)} showWhy={false} onClick={() => setOpen({ kind: 'add' })} testId="rrv-add-gap">Add a gap</WhyButton>
          <button type="button" className={BTN_GHOST} onClick={onBack} data-testid="rrv-back">Back to the war-room</button></div>
      </div>
      <div className="flex flex-wrap items-center gap-2" data-testid="rrv-counts">
        {g.state === 'ok' && items.length ? GAP_ORDER.map((k) => <Chip key={k} chip={[GAP_CHIP[k][0], `${GAP_CHIP[k][1]} ${count(counts[k])}`, GAP_CHIP[k][2]]} />) : null}
        <span className={`text-[12px] ${MUTED}`}>Counts cover r{r.revision} only.{off ? ` ${off}` : ''}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-emerald-700 empty:hidden dark:text-emerald-300"><span role="status" data-testid="rrv-readiness-said">{said?.text || ''}</span>
        {said?.undo ? <button type="button" className={BTN_GHOST} onClick={undo} data-testid="rrv-undo">Undo</button> : null}</div>
      <ErrorLine testId="rrv-readiness-error">{error}</ErrorLine>
      <section className={BOX} aria-label="Readiness gaps">
        {g.state !== 'ok' ? <BlockNote block={g} testId="rrv-gaps-unreadable" /> : !items.length ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="rrv-gaps-empty">No gap is listed for this revision yet. Add what is missing and what it holds up.</p>
          : phone ? (
            <ul className="m-0 flex list-none flex-col p-0">{items.map((x) => (
              <li key={x.uid} className="flex flex-col gap-1 border-t border-axal-hairline py-2.5 first:border-0 dark:border-gray-800" data-testid={`rrv-row-${x.uid}`}>
                {name(x)}
                <span className={`text-[12px] ${MUTED}`}>Holds up: {x.holds_up} · {evidence(x)}{x.due_on ? ` · due ${dayText(x.due_on)}` : ''}</span>
                <span className="flex flex-wrap items-center justify-between gap-2">{ownerCell(x)}<Chip chip={GAP_CHIP[gapState(x)]} /></span>
                {x.reason ? <span className={`text-[12px] ${MUTED}`}>{x.reason}</span> : null}
              </li>
            ))}</ul>
          ) : (
            <div className="overflow-x-auto"><table className="w-full min-w-[760px] border-collapse"><caption className="sr-only">Readiness gaps for revision {r.revision}</caption>
              <thead><tr>{['Gap', 'Holds up', 'Evidence', 'Owner', 'State', 'Due'].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
              <tbody>{items.map((x) => (
                <tr key={x.uid} data-testid={`rrv-row-${x.uid}`}>
                  <td className={TD}>{name(x)}</td><td className={`${TD} ${x.term && x.state !== 'done' ? 'font-bold' : ''}`}>{x.term && x.state !== 'done' ? <span aria-hidden="true">▲ </span> : null}{x.holds_up}</td>
                  <td className={TD}>{evidence(x)}</td><td className={TD}>{ownerCell(x)}</td><td className={TD}><Chip chip={GAP_CHIP[gapState(x)]} />{x.reason ? <span className={`block text-[12px] ${MUTED}`}>{x.reason}</span> : null}</td>
                  <td className={`${TD} ${MONO} whitespace-nowrap`}>{x.due_on ? dayText(x.due_on) : '–'}</td>
                </tr>
              ))}</tbody></table></div>
          )}
      </section>
      {blocked.length ? (
        <section className={BOX} aria-labelledby="rrv-blocked-h" data-testid="rrv-blocked"><h2 id="rrv-blocked-h" className={H2}>Blocked here, and why</h2>
          {blocked.map((x) => <div key={x.uid} className="flex flex-wrap items-center gap-2.5"><WhyButton why={doneBlock(x, r.instruments, 'any')}>{`Mark “${x.label}” done`}</WhyButton>
            {x.instrument_uid ? <Link className={`${LINK} text-[12.5px]`} to={`/raise/cap-table/instrument/${encodeURIComponent(x.instrument_uid)}${query}`}>Open the instrument</Link> : null}</div>)}
        </section>
      ) : null}
      {gap && open.kind === 'assign' ? <AssignSheet review={review} gap={gap} onClose={close} onSaved={wrote} /> : null}
      {gap && open.kind === 'gap' ? <GapSheet review={review} gap={gap} onClose={close} onSaved={wrote} /> : null}
      {open?.kind === 'add' ? <AddGapSheet review={review} onClose={close} onSaved={wrote} /> : null}
    </div>
  );
}
