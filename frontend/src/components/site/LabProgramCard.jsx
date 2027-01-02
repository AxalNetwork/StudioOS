/**
 * D6992 (#6992), redrawn by D7009 part 2 (#7009) to the #6979 canvas, board WB-04: the Spin-Out Lab's programme card,
 * drawn by `/events` (its Programs row).
 *
 * Fed by the cohort record from the public `GET /spinout-lab/brief` (`useCohortRecord`, read once by the page and
 * passed in as `read`) and nothing typed. The states the canvas draws:
 *   open         the words "Applications open", the cohort's name, its start, deadline and places
 *   closed       "Applications closed" and that the next date is not set
 *   unavailable  the read failed: no open or closed chip, what that is not a statement of, and Try again
 *   blank field  "Not recorded" (never left out, guessed or drawn as 0); places the Worker could not read say
 *                "Unavailable" (D511)
 * While the read is out the slot says it is loading.
 * D7011 (#7011): the hub draws an open cohort in its own band (`ResourcesPage.jsx` `LabBand`), from the same record, and
 * a closed or failed read with this file's sentences. `/events` draws the card.
 */
import React from 'react';
import { Link } from 'react-router-dom';
import { DataState, StateChip } from '../../ui/Honesty';
import { COHORT_WEEKS, placesLabel } from '../../lib/spinoutLab';
import { studioLicenceEnquiryPath } from '../../lib/siteFirm';
import { numberWord } from '../../lib/numberWords';
import '../../pages/site/network2.css';

/** The line a closed cohort read draws: the read answered, and no cohort is open. */
export const PROGRAM_CLOSED = 'The next cohort date is not set yet.';

/** The line a failed cohort read draws, after "Unavailable". */
export const PROGRAM_UNAVAILABLE = 'We could not load the cohort dates. This is not a statement that applications are closed.';

/** True when a cohort read (`useCohortRecord`'s value) holds an open, named cohort. */
export function hasOpenCohort(read) {
  return read?.status === 'ok' && Boolean(read.cohort?.open && read.cohort?.name);
}

/** One fact in the mono face; a missing value is its state's chip, in the page's own face. */
function Fact({ k, v, state = 'not_recorded' }) {
  if (v) return <span className="ax-mono">{k} {v}</span>;
  return <><span className="ax-mono">{k}</span> <StateChip kind={state} /></>;
}

function Facts({ cohort }) {
  return (
    <p className="ax-n2-program-f" data-testid="lab-program-facts">
      <Fact k="Starts" v={cohort.startLabel} /> · <Fact k="Apply by" v={cohort.deadlineLabel} /> ·{' '}
      {cohort.places == null || cohort.placesUnreadable
        ? <Fact k="Places" state={cohort.placesUnreadable ? 'unavailable' : 'not_recorded'} />
        : <span className="ax-mono">{placesLabel(cohort.places)}</span>}
    </p>
  );
}

/** The card, for a cohort read that has answered or failed. `read` is `useCohortRecord`'s value. */
export function LabProgramCard({ read }) {
  const failed = read?.status !== 'ok';
  const open = hasOpenCohort(read);
  return (
    <article className="ax-card ax-n2-program" aria-labelledby="lab-program-h" data-testid="lab-program-card">
      <div className="ax-n2-program-b">
        {!failed && (open
          ? <span className="ax-n2-oc is-open"><i aria-hidden="true">●</i>Applications open</span>
          : <span className="ax-n2-oc is-closed"><i aria-hidden="true">○</i>Applications closed</span>)}
        <h3 id="lab-program-h" className="ax-n2-program-t">Spin-Out Lab{open ? ` · ${read.cohort.name}` : ''}</h3>
        <p className="ax-n2-program-d">
          {/* #6990: what the programme is, never what it promises. */}
          A {numberWord(COHORT_WEEKS)}-week programme for founders testing an idea or a new product. By application.
        </p>
        {failed && (
          <div className="ax-n2-program-f" data-testid="lab-program-unavailable">
            <DataState state="unavailable" claim={PROGRAM_UNAVAILABLE} onRetry={read?.retry} retryLabel="Try again" />
          </div>
        )}
        {open && <Facts cohort={read.cohort} />}
        {!failed && !open && <p className="ax-n2-program-f" data-testid="lab-program-closed">{PROGRAM_CLOSED}</p>}
      </div>
      <div className="ax-n2-program-a">
        <Link to="/spinout-lab" className="ax-btn ax-btn-md ax-btn-primary">See the programme →</Link>
        <Link to={studioLicenceEnquiryPath('spinout-lab')} className="ax-n2-textlink">
          Ask about running the Lab at your studio
        </Link>
      </div>
    </article>
  );
}

/**
 * The card's slot: a loading line, then the card. `lineClass` is the surface's own class for a one-sentence line
 * (`ax-nw-empty` on the hub, `ax-empty` on `/events`); `wrap` puts the card in the surface's padding.
 */
export function LabProgramSlot({ read, lineClass = 'ax-nw-empty', wrap = (card) => card }) {
  if ((read?.status || 'loading') === 'loading') return <p className={lineClass}>Loading…</p>;
  return wrap(<LabProgramCard read={read} />);
}
