import React from 'react';
import { Link } from 'react-router-dom';
import { Card, DataState, Unrecorded } from '../../ui';
import { cohortLabel, count, figure, hrefOf, utcDay } from './acceptedWorkModel.js';

/**
 * D10615 (#10615): Accepted work's two detail views (HQA-02 exclusions, maturity and revisions; HQA-03 continuation and
 * purchase decisions) and the table and note both the tab and they draw. Nothing here can be edited.
 */
export const Num = ({ children }) => <span className="font-mono tabular-nums">{children}</span>;
export const Note = ({ children }) => <p className="mt-2 rounded-lg bg-axal-ground px-3 py-2 text-[12px] leading-relaxed text-axal-ink dark:bg-gray-800/60 dark:text-gray-200">{children}</p>;

/** A table with its caption for a screen reader; the first cell of each row is its header. Wide ones scroll inside. */
export function Table({ caption, head, rows }) {
  return (
    <div className="mt-2 overflow-x-auto" tabIndex={0} role="group" aria-label={caption}>
      <table className="w-full text-left text-[12.5px]">
        <caption className="sr-only">{caption}</caption>
        <thead><tr>{head.map((h) => <th key={h} scope="col" className="py-1.5 pr-3 text-[11px] font-bold text-axal-muted dark:text-gray-400">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-axal-hairline dark:divide-gray-800">
          {rows.map(([first, ...cells], i) => (
            <tr key={i}><th scope="row" className="py-2 pr-3 align-top font-semibold">{first}</th>{cells.map((c, j) => <td key={head[j + 1]} className="py-2 pr-3 align-top">{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Rate = ({ c }) => (c.rate
  ? <Num>{c.rate.numerator} of {c.rate.denominator}</Num>
  : <span><span aria-hidden="true">◐ </span>Rate withheld</span>);

/** Yes, No and Unknown always show together. The rate is withheld, and says why, until every answer is in. */
export function ContinuationTable({ read, caption }) {
  const cs = read.compared;
  const cell = (key) => cs.map((c) => (c.continuation.recorded ? <Num key={c.id}>{c.continuation[key]}</Num> : <Unrecorded key={c.id} reason={c.continuation.reason} />));
  const reason = cs.find((c) => !c.continuation.recorded)?.continuation.reason;
  return (
    <>
      <Table caption={`Continuation by cohort, ${caption}`} head={['Answer', ...cs.map(cohortLabel)]} rows={[
        ['Yes', ...cell('yes')], ['No', ...cell('no')], ['Unknown', ...cell('unknown')],
        ['Rate', ...cs.map((c) => (c.continuation.recorded ? <Rate key={c.id} c={c.continuation} /> : <Unrecorded key={c.id} reason={c.continuation.reason} />))],
      ]} />
      {reason && <Note>{reason}</Note>}
      {cs.filter((c) => c.continuation.recorded && !c.continuation.rate).map((c) => (
        <Note key={c.id}><b>Rate withheld for {cohortLabel(c)}.</b> Follow-up is incomplete: {c.continuation.answered} of {c.continuation.asked} answered. The window closes on {utcDay(c.continuation.window_closes_utc)}.</Note>
      ))}
    </>
  );
}

const H2 = ({ id, children }) => <h2 id={id} tabIndex={-1} className="text-[14px] font-extrabold focus:outline-none">{children}</h2>;
const captionOf = (read) => `snapshot ${read.snapshot.id}, cutoff ${utcDay(read.snapshot.cutoff_utc)} 00:00 UTC`;
const Cut = ({ read }) => <p className="text-[12px] text-axal-muted dark:text-gray-400">Snapshot {read.snapshot.id} · cutoff {utcDay(read.snapshot.cutoff_utc)} 00:00 UTC</p>;

export function ExclusionsPanel({ read, place }) {
  const cs = read.compared;
  const caption = captionOf(read);
  const heads = cs.map(cohortLabel);
  const mature = (m) => <><Num>{m.denominator} of {m.denominator + m.immature}</Num> mature{m.immature && m.first_mature_on ? <span className="block text-[11.5px] text-axal-muted dark:text-gray-400">next on {utcDay(m.first_mature_on)}</span> : null}</>;
  return (
    <>
      <Cut read={read} />
      <Card data-testid="aw-maturity">
        <H2>Cohort maturity</H2>
        <Table caption={`Cohort maturity per window, ${caption}`} head={['Window', ...heads]} rows={[
          ['Days 0 to 7', ...cs.map((c) => <React.Fragment key={c.id}>{mature(c.first_acceptance)}</React.Fragment>)],
          ['Days 7 to 14', ...cs.map((c) => <React.Fragment key={c.id}>{mature(c.different_packet)}</React.Fragment>)],
          ['Request to verdict, 7 days', ...cs.map((c) => <React.Fragment key={c.id}><Num>{c.verdict.mature_requests} of {c.verdict.mature_requests + c.verdict.immature}</Num> requests</React.Fragment>)],
        ]} />
        <Note>An account or request is mature for a window once the cutoff passes the window&rsquo;s end. One that is not mature is left out of that denominator, never counted as no.</Note>
      </Card>
      <Card data-testid="aw-exclusions">
        <H2>Exclusions</H2>
        <Table caption={`Exclusions by reason and cohort, ${caption}`} head={['Reason', ...heads]} rows={[
          ...cs[0].exclusions.map((e, i) => [
            <React.Fragment key={e.reason}>{e.label}<span className="block text-[11.5px] font-normal text-axal-muted dark:text-gray-400">{e.note}</span></React.Fragment>,
            ...cs.map((c) => (c.exclusions[i].count === null ? <Unrecorded key={c.id} reason={e.note} /> : <Num key={c.id}>{c.exclusions[i].count}</Num>)),
          ]),
          ['Excluded in all', ...cs.map((c) => <Num key={c.id}>{c.excluded}</Num>)],
        ]} />
      </Card>
      <Card data-testid="aw-revisions">
        <H2 id="revisions">Revisions since earlier snapshots</H2>
        {read.revisions.length === 0
          ? <p className="mt-2 text-[12.5px]"><span aria-hidden="true">∅ </span>None yet. No acceptance, verdict, review or came-back figure of these cohorts has moved since a stored snapshot. Exclusion counts are not checked.</p>
          : (
            <Table caption={`Corrections recorded against stored snapshots up to ${read.snapshot.id}`} head={['Recorded on', 'Measure', 'Earlier snapshot', 'Was', 'Now', 'Why']} rows={read.revisions.map((r) => [
              utcDay(r.recorded_on), `${r.measure}, ${cohortLabel({ id: r.cohort })}`,
              <Link key="s" to={hrefOf({ ...place, panel: null, cutoff: r.cutoff, cohorts: [r.cohort] })} className="inline-flex min-h-[44px] items-center font-mono text-axal-violet-deep hover:underline dark:text-violet-300 lg:min-h-0">{r.snapshot}</Link>,
              <Num key="w">{figure(r.was)}</Num>, <Num key="n">{figure(r.now)}</Num>, r.why,
            ])} />
          )}
        <Note>Earlier snapshots are kept as they were. A correction is listed against the snapshot it changes; it never rewrites it. Nothing here can be edited: the stored snapshots are checked once a day against the dated verdicts, answers and accounts.</Note>
      </Card>
    </>
  );
}

export function ContinuationPanel({ read }) {
  const caption = captionOf(read);
  return (
    <>
      <Cut read={read} />
      <Card data-testid="aw-continuation">
        <H2>Continuation: did each mature account come back?</H2>
        <ContinuationTable read={read} caption={caption} />
        <Note>All three counts always show. Unknown is never folded into No. A rate appears only when follow-up is complete.</Note>
      </Card>
      <Card data-testid="aw-purchase-decisions">
        <H2 id="purchases">Purchase decisions: institutional buyers</H2>
        <p className="my-2"><DataState state="not_recorded" reason={read.purchases.reason} /></p>
        <Note>Billing and pricing figures stay on their own pages. Founders and institutional buyers are different groups with different denominators, so no funnel joins them.</Note>
      </Card>
      <p className="text-[11.5px] text-axal-muted dark:text-gray-400">{count(read.compared.length, 'founder cohort')} shown.</p>
    </>
  );
}
