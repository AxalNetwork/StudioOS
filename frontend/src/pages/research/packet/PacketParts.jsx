/**
 * D10613 (#10613, canvas RST-36 to RST-46) — the pieces the reviewer's, the recipient's and the producer's packet
 * pages share: the evidence, the other items, the five records, one decision and the recipient's summary.
 */
import React from 'react';
import { DataState } from '../../../ui/Honesty';
import { CARD, DD, DT, H2, MUTED, TAG, TAGS } from '../study/StudyParts.jsx';
import { byKind, day, decisionLine, itemName, receiptCode, stageRows, stamp } from './packetRead.js';

export const EYEBROW = 'text-[11px] font-extrabold uppercase tracking-[.08em] text-axal-muted dark:text-gray-400';
export const NAME = 'text-[13px] font-bold text-axal-ink dark:text-white';
export const BODY = 'text-[13px] text-axal-ink dark:text-gray-100';
export const H1 = 'break-words text-[22px] font-extrabold text-axal-ink dark:text-white';
export const LABEL = 'text-[12.5px] font-bold text-axal-ink dark:text-gray-100';
export const ErrorLine = ({ children, ...rest }) => <p role="alert" className="text-[12.5px] font-semibold text-red-700 dark:text-red-300" {...rest}>{children}</p>;

const Gap = ({ gap }) => (gap ? <span className={`${TAG} ${TAGS.change} max-w-full !whitespace-normal`}><span aria-hidden="true">△</span>{gap}</span> : <span className={MUTED}>No gap named</span>);
const Source = ({ item }) => <>{item.source_label || <DataState state="not_recorded" />}<span className={`block ${MUTED}`}>{item.source_date ? `read ${day(item.source_date)}` : 'date not recorded'}</span></>;

/**
 * A read still running, in words. Not `DataState`'s skeleton: that names a plain div, which the accessibility check
 * refuses whenever it runs while one is on screen.
 */
export const Loading = ({ what }) => <p className={MUTED} aria-busy="true">Loading {what}…</p>;

/** The evidence: a table on a wide screen, one card per item on a phone. */
export function Evidence({ items, phone }) {
  const rows = byKind(items, 'evidence');
  return (
    <section className={CARD} aria-labelledby="packet-evidence-h" data-testid="packet-evidence">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 id="packet-evidence-h" className={H2}>Evidence</h2><span className={MUTED}>{rows.length} source{rows.length === 1 ? '' : 's'} · each dated</span></div>
      {phone ? (
        <ul className="flex flex-col gap-3">
          {rows.map((i) => (
            <li key={i.key} className="flex flex-col items-start gap-1.5 border-t border-axal-hairline pt-3 first:border-t-0 first:pt-0 dark:border-gray-700">
              <b className={`max-w-full break-words ${NAME}`}>{itemName(i)}</b>
              {i.body ? <span className={`max-w-full break-words ${BODY}`}>{i.body}</span> : null}
              <span className={BODY}><Source item={i} /></span>
              <Gap gap={i.gap} />
            </li>
          ))}
        </ul>
      ) : (
        <table className="w-full table-fixed border-collapse text-left text-[13px] text-axal-ink dark:text-gray-100">
          <thead><tr className="border-b border-axal-hairline dark:border-gray-700">{['Item', 'Why', 'Source and date', 'Gap'].map((h) => <th key={h} scope="col" className={`${DT} py-2 pr-3`}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.key} className="border-b border-axal-hairline align-top last:border-b-0 dark:border-gray-700">
                <td className="break-words py-2.5 pr-3 font-bold">{itemName(i)}</td>
                <td className="break-words py-2.5 pr-3">{i.body || <span className={MUTED}>Not given</span>}</td>
                <td className="break-words py-2.5 pr-3"><Source item={i} /></td>
                <td className="py-2.5"><Gap gap={i.gap} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** The assumptions and the outstanding questions, side by side on a wide screen. */
export function OtherItems({ items }) {
  const assumptions = byKind(items, 'assumption'), questions = byKind(items, 'question');
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section className={CARD} aria-labelledby="packet-assumptions-h">
        <h2 id="packet-assumptions-h" className={H2}>Assumptions</h2>
        {assumptions.length ? <ul className={`flex list-disc flex-col gap-1.5 pl-4 ${BODY}`}>{assumptions.map((i) => <li key={i.key} className="break-words">{i.body}</li>)}</ul> : <p className={MUTED}>None written in this version.</p>}
      </section>
      <section className={CARD} aria-labelledby="packet-questions-h">
        <h2 id="packet-questions-h" className={H2}>Outstanding questions</h2>
        {questions.length ? (
          <ul className={`flex flex-col gap-2.5 ${BODY}`}>
            {questions.map((i) => <li key={i.key} className="break-words">{i.body}<span className={`block ${MUTED}`}>Owner {i.owner_name || 'no longer recorded'} · {i.due_on ? `due ${day(i.due_on)}` : 'no due date'}</span></li>)}
          </ul>
        ) : <p className={MUTED}>None written in this version.</p>}
      </section>
    </div>
  );
}

const GLYPH = { done: '✓', stopped: '↩', not_yet: '○' };
/** RST-36 "Where this stands". */
export function Stages({ stages }) {
  return (
    <section className={CARD} aria-labelledby="packet-stages-h" data-testid="packet-stages">
      <h2 id="packet-stages-h" className={H2}>Where this stands</h2>
      <p className={MUTED}>Five separate records. One never stands in for another.</p>
      <dl className="flex flex-col">
        {stageRows(stages).map((s) => (
          <div key={s.key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-700" data-testid={`packet-stage-${s.key}`}>
            <dt className={LABEL}>{s.name}</dt>
            <dd className={DD}>{s.state === 'not_recorded' ? <DataState state="not_recorded" />
              : <span className={`${TAG} ${TAGS[s.state === 'done' ? 'ok' : s.state === 'stopped' ? 'change' : 'plain']} max-w-full !whitespace-normal`}><span aria-hidden="true">{GLYPH[s.state]}</span>{s.words}</span>}</dd>
          </div>
        ))}
      </dl>
      <p className={MUTED}>StudioOS keeps no record of a buyer’s acceptance, a payment or an investment decision on a packet.</p>
    </section>
  );
}

export const Receipt = ({ uid }) => <span title={uid} className="font-mono text-[12px]">{receiptCode(uid)}</span>;

/** One recorded decision with its receipt, and what a return or a decline asked for. */
export function DecisionLines({ d, rubricSize }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1 break-words ${BODY}`}>
      <b>{decisionLine(d)}{d.item ? `: ${d.item.title ?? 'an item'}` : ''}</b>
      <span>By {d.reviewer_name} on {stamp(d.recorded_at)} · Receipt <Receipt uid={d.receipt_uid} /></span>
      {d.reason ? <span className="whitespace-pre-wrap">“{d.reason}”</span> : null}
      {d.kind === 'accept' ? null : <span>Next owner: {d.next_owner_name || 'no longer recorded'}</span>}
      {Number.isFinite(rubricSize) ? <span className={MUTED}>{d.rubric_met.length} of {rubricSize} criteria marked met</span> : null}
      {d.reopened ? <span className={MUTED}>Reopened{d.reopened.by ? ` by ${d.reopened.by}` : ''} on {stamp(d.reopened.at)}: {d.reopened.reason}</span> : null}
    </div>
  );
}

/** What the recipient receives (RST-38, right). Drawn from the frozen summary, or from a draft's preview. */
export function RecipientSummary({ summary: s, heading: Heading = 'h2' }) {
  const Sub = Heading === 'h1' ? 'h2' : 'h3';
  return (
    <section className={CARD} aria-label="The recipient’s summary" data-testid="packet-summary">
      <div className="flex flex-col gap-1"><span className={EYEBROW}>Report · summary</span><Heading className="break-words text-[17px] font-extrabold text-axal-ink dark:text-white">{s.title}</Heading><p className={MUTED}>Purpose: {s.purpose}</p></div>
      {s.question ? <p className={`break-words ${BODY}`}><b>The question: </b>{s.question}</p> : null}
      <p className={`whitespace-pre-wrap break-words ${BODY}`}>{s.summary || <DataState state="not_recorded" />}</p>
      <div className="flex flex-col gap-1.5">
        <Sub className={LABEL}>Sources, each dated</Sub>
        {s.entries.length ? <ol className={`flex list-decimal flex-col gap-1.5 pl-5 ${BODY}`}>{s.entries.map((e, n) => <li key={n} className="break-words"><b>{e.title || 'Unnamed'}</b><span className={`block ${MUTED}`}>{e.source_label || 'Source not recorded'} · {day(e.source_date)}</span></li>)}</ol> : <p className={MUTED}>No evidence yet.</p>}
      </div>
      <div className="flex flex-col gap-1.5">
        <Sub className={LABEL}>Gaps</Sub>
        {s.gaps.length ? <ul className={`flex list-disc flex-col gap-1 pl-5 ${BODY}`}>{s.gaps.map((g, n) => <li key={n} className="break-words">{g.title || 'Unnamed'}: {g.gap}</li>)}</ul> : <p className={MUTED}>The producer named no gap.</p>}
      </div>
      <div className="flex flex-col gap-1.5"><Sub className={LABEL}>Next action</Sub><p className={`whitespace-pre-wrap break-words ${BODY}`}>{s.next_action || <DataState state="not_recorded" />}</p></div>
    </section>
  );
}
