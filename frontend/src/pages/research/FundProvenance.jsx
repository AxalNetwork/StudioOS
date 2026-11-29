/**
 * D7167 (#7167) — the pieces the fund Sheet and the full profile share
 * (FND-P01 to FND-P03): the source card with its three dates, the proposed
 * fields with their own sources, the manager's vehicles by label, and the
 * size chart of this vehicle alone. Read from `fundProfileRead.js`; nothing
 * here computes a figure the Worker did not return.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import Sheet from '../../ui/Sheet.jsx';
import { NOT_RECORDED } from './researchStates.js';
import {
  UNAVAILABLE, datesOf, historyView, kindOf, listOf, pastStatements, proposedRows, sourceChip, sourcesButtonName,
} from './fundProfileRead.js';

const DT = 'text-[10px] font-extrabold uppercase tracking-[.08em] text-axal-faint dark:text-gray-400';
const FAINT = 'text-[11.5px] text-axal-faint dark:text-gray-400';

/** A state chip: Not recorded, Not applicable, Unavailable or Withdrawn, each with a non-colour cue. */
export function StateChip({ kind = 'nr', children }) {
  const tone = kind === 'un'
    ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300'
    : kind === 'rf'
      ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'
      : 'border-axal-hairline bg-axal-ground text-axal-muted dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300';
  const mark = kind === 'un' ? '!' : kind === 'rf' ? '⊘' : null;
  const word = children || (kind === 'un' ? UNAVAILABLE : kind === 'rf' ? 'Withdrawn' : kind === 'na' ? 'Not applicable' : NOT_RECORDED);
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${tone}`}>
      {mark ? <span aria-hidden="true">{mark}</span> : null}{word}
    </span>
  );
}

/** The chip on a figure: publisher and reported date, linked to the list. */
export function SourceChip({ provenance }) {
  const text = sourceChip(provenance);
  if (!text) return null;
  const { href } = listOf(provenance);
  const cls = 'inline-flex items-center rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-800 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-200';
  return href
    ? <a href={href} target="_blank" rel="noreferrer" className={cls} data-testid="fund-source-chip">{text}</a>
    : <span className={cls} data-testid="fund-source-chip">{text}</span>;
}

/** Reported, Imported on and Source use reviewed: three dates, never merged. */
export function ThreeDates({ provenance }) {
  return (
    <dl className="grid gap-2 sm:grid-cols-3" data-testid="fund-three-dates">
      {datesOf(provenance).map((d) => (
        <div key={d.key} className="rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-800">
          <dt className={DT}>{d.label}</dt>
          <dd className="m-0 font-mono text-[12.5px] font-semibold text-axal-ink dark:text-gray-100">{d.text}</dd>
          <dd className={`m-0 ${FAINT}`}>{d.hint}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The source card (FND-P02): the list, its publisher and terms, the three dates and the link. */
export function SourceDatesCard({ provenance, reason = null }) {
  const l = listOf(provenance);
  return (
    <div data-testid="fund-provenance-card" className="space-y-2 rounded-lg border border-axal-hairline bg-axal-ground p-3 dark:border-gray-800 dark:bg-gray-900">
      <div className={DT}>Source</div>
      <div className="text-[12.5px] font-semibold text-axal-ink dark:text-gray-100">{l.title || NOT_RECORDED}</div>
      <div className="text-[11.5px] text-axal-muted dark:text-gray-400">Published by {l.publisher || NOT_RECORDED} · Terms: <span className="font-semibold">{l.terms}</span></div>
      {reason ? <div className={FAINT}>{reason}</div> : null}
      <ThreeDates provenance={provenance} />
      {l.href ? (
        <a href={l.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] font-semibold text-axal-violet dark:text-violet-300">
          View the list <ExternalLink size={12} aria-hidden="true" /><span className="sr-only"> (opens the publisher’s page in a new tab)</span>
        </a>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// D7757 (#7757, FND-P12 to FND-P17, FND-P22): a field's statements. Every tag
// is a word with a shape, never colour alone.
// ---------------------------------------------------------------------------

const TAG = 'inline-flex items-center gap-1 rounded-md border px-1.5 py-px text-[10.5px] font-bold';
const TAG_Q = `${TAG} border-axal-hairline bg-axal-ground text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100`;
const TAG_OLD = `${TAG} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200`;
// 44px targets on a phone (FND-P20), a visible 2px focus ring everywhere (FND-P22).
const RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 dark:focus-visible:outline-violet-300';
const MULTI = `inline-flex items-center gap-1 rounded-full border border-violet-300 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-800 hover:bg-violet-100 max-sm:min-h-[44px] max-sm:px-3 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200 dark:hover:bg-violet-900/40 ${RING}`;

/** The qualifier tag, the Old statement mark (the read's flag) and Earlier statement. */
function StatementTags({ s, earlier = false }) {
  return (
    <>
      {s.qualifier ? <span className={TAG_Q} data-testid="fund-statement-qualifier">{s.qualifier}</span> : null}
      {s.old ? <span className={TAG_OLD} data-testid="fund-statement-old"><span aria-hidden="true">◷</span>Old statement</span> : null}
      {earlier ? <span className={TAG_Q}><span aria-hidden="true">≡</span>Earlier statement</span> : null}
    </>
  );
}

/** One statement's words: the source's wording, its tags, the normalised range, its currency and flags. */
export function StatementWords({ s, earlier = false }) {
  const cur = s.currency;
  return (
    <span className="block" data-testid="fund-statement">
      <span className="flex flex-wrap items-baseline gap-1.5">
        <span className="font-semibold text-axal-ink dark:text-gray-100">{s.wording || NOT_RECORDED}</span>
        <StatementTags s={s} earlier={earlier} />
      </span>
      {s.normalised ? <span className={`block ${FAINT}`}>Normalised range · <b className="font-mono text-axal-ink dark:text-gray-100">{s.normalised}</b></span> : null}
      {cur ? (
        <span className={`block ${FAINT}`} data-testid="fund-statement-currency">
          <span aria-hidden="true">{cur.state === 'named' ? '✓ ' : cur.state === 'not_verified' ? '? ' : '– '}</span>{cur.text}{cur.reason ? ` · ${cur.reason}` : ''}
        </span>
      ) : null}
      {s.flags.map((f) => <span key={f} className="block text-[11.5px] font-semibold text-amber-900 dark:text-amber-200"><span aria-hidden="true">▲ </span>{f}</span>)}
      {s.period ? <span className={`block ${FAINT}`}>Period {s.period} · a statement about the past</span> : null}
    </span>
  );
}

/** "N sources": opens the field's statements (FND-P16). Only where a field has more than one. */
export const SourcesButton = React.forwardRef(function SourcesButton({ row, onOpen }, ref) {
  return (
    <button type="button" ref={ref} className={MULTI} aria-haspopup="dialog" aria-label={sourcesButtonName(row.statements.length, row.label)}
      data-testid={`fund-sources-${row.key}`} onClick={() => onOpen?.(row.key)}>
      <span aria-hidden="true">⧉</span>{row.statements.length} sources
    </button>
  );
});

const DISAGREE = { disagree: 'Sources disagree · the latest reported leads', tied: 'Sources disagree · same reported date, neither leads' };

/**
 * A field's value on the profile or in the Sheet (FND-P16 C): one statement
 * with its chip; sources that agree as one value; sources that disagree, each
 * in its own words, the latest leading unless the read says they are tied.
 */
export function FieldValue({ row, onOpen, buttonRef }) {
  if (row.state !== 'recorded') {
    return <><StateChip kind={row.state === 'unavailable' ? 'un' : row.state === 'na' ? 'na' : 'nr'} /><span className={`mt-1 block ${FAINT}`}>{row.reason}</span></>;
  }
  if (!row.statements?.length) {
    return <><span className="font-semibold text-axal-ink dark:text-gray-100">{row.text}</span> <SourceChip provenance={row.provenance} /></>;
  }
  const [first] = row.statements;
  if (row.agreement === 'one' || row.agreement === 'agree') {
    return (
      <>
        <StatementWords s={first} />
        <span className="mt-1 block">{row.agreement === 'one' ? <SourceChip provenance={first.provenance} /> : <SourcesButton ref={buttonRef} row={row} onOpen={onOpen} />}</span>
      </>
    );
  }
  return (
    <span className="block space-y-1.5" data-testid={`fund-field-${row.agreement}`}>
      <span className="flex items-center gap-1 text-[11.5px] font-bold text-amber-900 dark:text-amber-200"><span aria-hidden="true">▲</span>{DISAGREE[row.agreement]}</span>
      {row.statements.map((s, i) => (
        <span key={i} className={`block rounded-lg border px-2.5 py-1.5 ${i === 0 && row.agreement === 'disagree' ? 'border-violet-300 dark:border-violet-800' : 'border-axal-hairline dark:border-gray-800'}`}>
          {i === 0 && row.agreement === 'disagree' ? <span className="mb-0.5 block text-[10px] font-extrabold uppercase tracking-[.08em] text-violet-800 dark:text-violet-200">Latest</span> : null}
          <StatementWords s={s} />
          <span className={`block ${FAINT}`}>{s.chip}</span>
        </span>
      ))}
      <span className="block"><SourcesButton ref={buttonRef} row={row} onOpen={onOpen} /></span>
    </span>
  );
}

/** One statement in the source view (FND-P16): its words, the list, the publisher and terms, three dates and the chip. */
function StatementCard({ s, lead, tied }) {
  const l = listOf(s.provenance);
  const dates = datesOf(s.provenance);
  return (
    <article className={`space-y-1.5 rounded-xl border p-3 ${lead ? 'border-violet-300 bg-violet-50/40 dark:border-violet-800 dark:bg-violet-950/20' : 'border-axal-hairline dark:border-gray-800'}`} data-testid="fund-statement-card">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-extrabold uppercase tracking-[.08em] text-violet-800 dark:text-violet-200">{lead ? 'Latest · leads' : tied ? 'Same date · does not lead' : 'Statement'}</span>
        <span className={FAINT}>{l.publisher || NOT_RECORDED}</span>
      </div>
      <StatementWords s={s} />
      <dl className="grid grid-cols-[minmax(110px,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[11.5px]">
        <dt className="text-axal-faint dark:text-gray-400">List</dt><dd className="m-0">{l.title || NOT_RECORDED}</dd>
        <dt className="text-axal-faint dark:text-gray-400">Publisher</dt><dd className="m-0">{l.publisher || NOT_RECORDED} · {l.terms}</dd>
        {dates.map((d) => <React.Fragment key={d.key}><dt className="text-axal-faint dark:text-gray-400">{d.label}</dt><dd className="m-0 font-mono">{d.text}</dd></React.Fragment>)}
      </dl>
      <SourceChip provenance={s.provenance} />
    </article>
  );
}

/** The statements of one field, newest reported first, with whether they disagree. */
export function StatementList({ row }) {
  return (
    <div className="space-y-2.5" data-testid="fund-statements">
      {row.agreement === 'disagree' || row.agreement === 'tied'
        ? <p className="m-0 flex items-center gap-1 text-[12px] font-bold text-amber-900 dark:text-amber-200"><span aria-hidden="true">▲</span>{DISAGREE[row.agreement]}</p>
        : row.agreement === 'agree' ? <p className={`m-0 ${FAINT}`}>The sources agree.</p> : null}
      {row.statements.map((s, i) => <StatementCard key={i} s={s} lead={i === 0 && row.agreement === 'disagree'} tied={row.agreement === 'tied'} />)}
      <p className={`m-0 ${FAINT}`}>No source is chosen for you. Eadwyn does not settle a disagreement.</p>
    </div>
  );
}

/**
 * The source view on the profile (FND-P16): the shared Sheet (D1317), a bottom
 * sheet on a phone. Closing returns focus to the "N sources" button.
 */
export function StatementsSheet({ row, name, onClose }) {
  const intro = useRef(null);
  if (!row) return null;
  return (
    <Sheet title={`${row.label} · ${row.statements.length} sources`} eyebrow={`Statements for one field · ${name || 'this record'}`}
      onClose={onClose} width={520} phone="sheet" testId="fund-statements-sheet" initialFocus={intro}
      footer={<button type="button" onClick={onClose} className={`rounded-lg border border-axal-hairline px-3 py-2 text-[12px] font-semibold max-sm:min-h-[44px] dark:border-gray-700 dark:text-gray-100 ${RING}`} data-testid="fund-statements-close">Close</button>}>
      <div className="space-y-2 px-5 py-4">
        <p ref={intro} tabIndex={-1} className={`m-0 ${FAINT} outline-none`}>Each in the source’s own words, newest reported first.</p>
        <StatementList row={row} />
      </div>
    </Sheet>
  );
}

/**
 * Fields with their statements. `onOpen(key)` opens a field's statements
 * elsewhere (the profile's Sheet); without it the statements replace these
 * lines in place, with Back (inside the detail Sheet, never a second Sheet,
 * FND-P16 B). Escape there goes Back first; focus returns to the button.
 */
export function FieldList({ rows, onOpen, buttonRefs, testId = 'fund-field-list' }) {
  const own = useRef({});
  const refs = buttonRefs || own;
  const [open, setOpen] = useState(null);
  const last = useRef(null);
  const heading = useRef(null);
  const inPlace = !onOpen;
  const row = inPlace && open ? rows.find((r) => r.key === open && r.statements?.length) : null;
  useEffect(() => {
    if (!inPlace) return;
    if (open) { heading.current?.focus?.(); return; }
    if (last.current) { refs.current[last.current]?.focus?.(); last.current = null; }
  }, [open, inPlace, refs]);
  if (row) {
    const back = () => { last.current = row.key; setOpen(null); };
    return (
      <div data-testid={`${testId}-statements`} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation?.(); back(); } }}>
        <button type="button" onClick={back} data-testid="fund-statements-back"
          className={`inline-flex items-center gap-1 rounded-md text-[12px] font-semibold text-axal-violet underline max-sm:min-h-[44px] dark:text-violet-300 ${RING}`}>‹ Back</button>
        <h3 ref={heading} tabIndex={-1} className="mt-1 text-sm font-extrabold tracking-tight outline-none">{row.label} · {row.statements.length} sources</h3>
        <p className={`m-0 mb-2 ${FAINT}`}>Each in the source’s own words, newest reported first.</p>
        <StatementList row={row} />
      </div>
    );
  }
  const openFn = onOpen || ((key) => setOpen(key));
  return (
    <dl className="grid grid-cols-[minmax(120px,auto)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3 text-[12.5px]" data-testid={testId}>
      {rows.map((r) => (
        <React.Fragment key={r.key}>
          <dt className={DT}>{r.label}</dt>
          <dd className="m-0">
            <FieldValue row={r} onOpen={openFn} buttonRef={(el) => { refs.current[r.key] = el; }} />
            {r.note ? <span className={`mt-1 block ${FAINT}`}>{r.note}</span> : null}
          </dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/**
 * The proposed fields, each with its source chip or the reason it is not
 * recorded. The detail Sheet calls it with `proposed` alone: the statements
 * then open in place. The profile passes `onOpen` to use its Sheet.
 */
export function ProposedFields({ proposed, keys, onOpen, buttonRefs }) {
  return <FieldList rows={proposedRows(proposed, keys)} onOpen={onOpen} buttonRefs={buttonRefs} testId="fund-proposed-fields" />;
}

/** Earlier statements, kept apart from the current mandate (FND-P17 B). Nothing when there are none. */
export function PastStatements({ proposed }) {
  const rows = pastStatements(proposed);
  if (!rows.length) return null;
  return (
    <section aria-labelledby="fund-past-h" data-testid="fund-past-statements">
      <h2 id="fund-past-h" className="text-sm font-extrabold tracking-tight">Earlier statements <span className="font-normal text-axal-faint dark:text-gray-400">not the current mandate</span></h2>
      <dl className="mt-3 grid grid-cols-[minmax(120px,auto)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3 text-[12.5px]">
        {rows.map((r) => (
          <React.Fragment key={r.key}>
            <dt className={DT}>{r.label}</dt>
            <dd className="m-0"><StatementWords s={r} earlier /><span className="mt-1 block"><SourceChip provenance={r.provenance} /></span></dd>
          </React.Fragment>
        ))}
      </dl>
    </section>
  );
}

/**
 * The manager's vehicles by label (FND-P02) and the size of this vehicle
 * alone. Each line is a separate vehicle; sizes are never added up or drawn
 * as one line.
 */
export function VehicleHistory({ history, item, profileHref = null }) {
  const v = historyView(history, item);
  // D7757 (FND-P17): only a vehicle is called one; another kind lists the vehicles without "this vehicle".
  const k = kindOf(item);
  const vehiclesHeading = v.manager ? `Vehicles by ${v.manager}` : k.vehicle ? 'Vehicles by this manager' : 'Vehicles in the directory';
  const max = Math.max(1, ...v.observations.rows.map((o) => o.cents));
  return (
    <div className="space-y-4">
      <section aria-labelledby="fund-vehicles-h" data-testid="fund-vehicle-history">
        <h2 id="fund-vehicles-h" className="text-sm font-extrabold tracking-tight">{vehiclesHeading}</h2>
        {v.vehicles.state === 'ok' ? (
          <ul className="mt-2 divide-y divide-axal-hairline dark:divide-gray-800">
            {v.vehicles.rows.map((r) => (
              <li key={r.uid} className="flex flex-wrap items-baseline justify-between gap-2 py-1.5 text-[12.5px]">
                <span className="font-semibold">{r.label}</span>
                <span className="font-mono">{r.size ? `${r.size} ${r.currency}` : NOT_RECORDED}</span>
                <span className={FAINT}>{r.reported ? `reported ${r.reported}` : 'reported date not recorded'}</span>
                {r.current
                  ? <span className="text-[11px] font-bold text-violet-800 dark:text-violet-200">{k.self}</span>
                  : profileHref ? <Link to={profileHref(r.uid)} className="text-[12px] font-semibold text-axal-violet underline dark:text-violet-300">Open<span className="sr-only"> {r.label}</span></Link> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-axal-muted dark:text-gray-400">
            <StateChip kind={v.vehicles.state === 'unavailable' ? 'un' : 'nr'} />{v.vehicles.state === 'unavailable' ? 'The manager’s vehicles could not be read just now.' : v.vehicles.reason}
          </p>
        )}
        <p className={`mt-1 ${FAINT}`}>Each line is a separate vehicle, labelled as the list labels it. Sizes are never added up or drawn as one line.</p>
      </section>
      {k.sizeHeading ? (
      <section aria-labelledby="fund-obs-h" data-testid="fund-vehicle-observations">
        <h2 id="fund-obs-h" className="text-sm font-extrabold tracking-tight">{k.sizeHeading}</h2>
        {v.observations.state === 'unavailable' ? (
          <p className="mt-2 flex items-center gap-2 text-[12px] text-axal-muted"><StateChip kind="un" /> The reported sizes could not be read just now.</p>
        ) : v.observations.rows.length ? (
          <ul className="mt-2 space-y-1.5" aria-label={`Reported size of ${v.observations.name}, ${v.observations.rows.length} ${v.observations.rows.length === 1 ? 'observation' : 'observations'}`}>
            {v.observations.rows.map((o) => (
              <li key={o.key} className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-2 text-[12px]">
                <span className="font-mono text-axal-muted">{o.when || NOT_RECORDED}</span>
                <span className="h-2 rounded bg-violet-600" style={{ width: `${Math.max(2, (o.cents / max) * 100)}%` }} aria-hidden="true" />
                <span className="font-mono font-semibold">{o.text} {o.currency}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 flex items-center gap-2 text-[12px] text-axal-muted"><StateChip /> No size of {k.vehicle ? 'this vehicle' : 'this record'} is recorded.</p>
        )}
        <p className={`mt-1 ${FAINT}`}>
          Only observations of {v.observations.name} are plotted{v.observations.rows.length === 1 ? '; with one observation there is no line' : ''}. Other vehicles are not added to it.
          {v.observations.unlabelled ? ` ${v.observations.unlabelled} older ${v.observations.unlabelled === 1 ? 'report names' : 'reports name'} no vehicle, so ${v.observations.unlabelled === 1 ? 'it is' : 'they are'} not shown here.` : ''}
        </p>
      </section>
      ) : null}
    </div>
  );
}
