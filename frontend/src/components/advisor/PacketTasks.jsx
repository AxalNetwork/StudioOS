/**
 * D10613 part 3 (#10613, canvas RST-39, RST-46 and RST-41 step 6) — the decision packets a member reviews, as tasks in
 * Eadwyn's Tasks tab, and one task's detail with its decision receipt.
 *
 * - It only reads: `GET /api/research/packets` and `/:packet`, the reviewer's own reads. The decision is made on the
 *   packet's page, so there is no control here that accepts, returns or declines.
 * - A packet that names the member as its recipient is not a task: nothing is asked of them. It stays under Asked to review.
 * - Every opening reads the packet again, so a newer version, another reviewer or ended access is what is drawn.
 */
import React, { useCallback, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { researchPacketsApi } from '../../lib/api/researchPackets.js';
import { DataState } from '../../ui/Honesty.jsx';
import { DD, FOCUS, MUTED, SECONDARY, TAG, TAGS, TEXT_BTN } from '../../pages/research/study/StudyParts.jsx';
import { Loading, Receipt } from '../../pages/research/packet/PacketParts.jsx';
import { day, decisionLine, lockOf, namingView, packetView, reviewHref, stamp } from '../../pages/research/packet/packetRead.js';
import { useRead } from '../../pages/research/packet/useRead.js';

const LABEL = 'text-[11px] font-semibold uppercase tracking-[.08em] text-axal-muted dark:text-gray-400';
const BOX = 'flex flex-col gap-2 rounded-[10px] border border-axal-hairline px-3 py-2.5 dark:border-gray-800';
const H3 = 'text-[13.5px] font-bold text-axal-ink dark:text-gray-100';
const VERDICTS = { accept: ['ok', '✓', 'Accepted'], return: ['change', '↩', 'Returned'], decline: ['change', '✕', 'Declined'] };

function Verdict({ kind }) {
  const [tone, glyph, words] = VERDICTS[kind] ?? ['plain', '○', 'No decision yet'];
  return <span className={`${TAG} ${TAGS[tone]}`}><span aria-hidden="true">{glyph}</span>{words}</span>;
}

/** Rows of a name and a value, the canvas's `dl`. A row with no value is left out by the caller, never blank. */
function Rows({ rows }) {
  return (
    <dl className="grid grid-cols-[104px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
      {rows.filter(Boolean).map(([name, value]) => (
        <React.Fragment key={name}><dt className={MUTED}>{name}</dt><dd className={`min-w-0 break-words ${DD}`}>{value}</dd></React.Fragment>
      ))}
    </dl>
  );
}

/** One earlier decision in a line: what it was, on which version, and that it was reopened. */
const earlierWords = (d) => `${decisionLine(d)}${d.item ? `: ${d.item.title ?? 'an item'}` : ''} · ${day(d.recorded_at)}${d.reopened ? ` · reopened ${day(d.reopened.at)}` : ''}`;

/** The task as it renders from the reviewer's read of the packet: pure, so each state is testable. */
export function PacketTaskView({ packet: p }) {
  const v = p.version, d = p.decision;
  const lock = d ? null : lockOf(p);
  return (
    <>
      <Rows rows={[
        ['Packet', v.title],
        ['Version', `${v.version} · frozen ${day(v.frozen_at)}`],
        ['From', p.producer_name],
        ['For', v.recipient_name || <DataState state="not_recorded" />],
        ['Named reviewer', p.reviewer_name],
        ['Rubric', `${v.rubric.length} ${v.rubric.length === 1 ? 'criterion' : 'criteria'}`],
      ]} />
      <section className={BOX} aria-labelledby="packet-task-receipt-h" data-testid="packet-task-receipt">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 id="packet-task-receipt-h" className={H3}>Decision receipt</h3><Verdict kind={d?.kind} /></div>
        {d ? (
          <>
            <Rows rows={[
              ['Receipt', <Receipt uid={d.receipt_uid} />],
              ['Decision', decisionLine(d)],
              d.item && ['Item', d.item.title ?? 'An item'],
              d.reason && ['Reason', <span className="whitespace-pre-wrap">{d.reason}</span>],
              d.kind !== 'accept' && ['Next owner', d.next_owner_name || 'No longer recorded'],
              ['By', d.reviewer_name],
              ['Recorded on', stamp(d.recorded_at)],
            ]} />
            <p className={MUTED}>Sending the same decision again shows this receipt. It never makes a second one.</p>
          </>
        ) : <p className={MUTED}>{lock ? lock.words : `Version ${v.version} is waiting for your decision. You make it on the packet’s page.`}</p>}
      </section>
      {p.history.length ? (
        <section className={BOX} aria-labelledby="packet-task-earlier-h" data-testid="packet-task-earlier">
          <h3 id="packet-task-earlier-h" className={H3}>Earlier decisions</h3>
          <ul className={`flex flex-col gap-1.5 ${DD}`}>{p.history.map((h) => <li key={h.receipt_uid} className="break-words">{earlierWords(h)}</li>)}</ul>
        </section>
      ) : null}
      <section className={BOX} aria-labelledby="packet-task-means-h">
        <h3 id="packet-task-means-h" className={H3}>What this does not mean</h3>
        <p className={MUTED}>A decision here is the reviewer’s verdict only. A buyer’s acceptance, a payment and an investment decision are separate, and StudioOS keeps no record of them for a packet.</p>
      </section>
      <p className={MUTED}>Eadwyn cannot accept, return or decline on anyone’s behalf.</p>
      <Link to={reviewHref(p.uid)} className={`${SECONDARY} w-full`} data-testid="packet-task-open">Open the packet</Link>
    </>
  );
}

function PacketTask({ uid, title, onBack }) {
  const [read, load] = useRead(useCallback(() => researchPacketsApi.packet(uid), [uid]));
  const head = useRef(null);
  useEffect(() => { head.current?.focus?.(); }, []);
  const v = packetView(read);
  // The reviewer's part is the only one drawn here: a recipient's answer has no decision, items or history.
  const state = v.state === 'value' && (v.packet.as !== 'reviewer' || !Array.isArray(v.packet.history) || !Array.isArray(v.packet.version.rubric)) ? 'gone' : v.state;
  return (
    <div className="flex flex-col gap-3" data-testid="packet-task">
      <button type="button" onClick={onBack} className={`${TEXT_BTN} self-start !px-0`} data-testid="packet-task-back"><span aria-hidden="true">‹&nbsp;</span>All tasks</button>
      <div className="flex flex-col gap-0.5">
        <span className={LABEL}>Task</span>
        <h2 ref={head} tabIndex={-1} className={`break-words text-[17px] font-extrabold text-axal-ink dark:text-white ${FOCUS}`}>Review {state === 'value' ? v.packet.version.title : title}</h2>
      </div>
      {state === 'loading' ? <Loading what="this task" /> : null}
      {state === 'gone' ? <p className={DD} data-testid="packet-task-gone">You are not this packet’s reviewer now, so its details are not shown here.</p> : null}
      {state === 'reassigned' ? <p className={DD} data-testid="packet-task-reassigned">{v.to ? `${v.to} is the reviewer now` : 'Someone else is the reviewer now'}{v.at ? `, since ${stamp(v.at)}` : ''}. Nothing is waiting on you here.</p> : null}
      {state === 'unavailable' ? (
        <DataState state="unavailable" size="block" what="This task" claim="The packet could not be read. That is not a sign it is empty." retryLabel="Try again" onRetry={() => { head.current?.focus?.(); load(); }} data-testid="packet-task-unavailable" />
      ) : null}
      {state === 'value' ? <PacketTaskView packet={v.packet} /> : null}
    </div>
  );
}

const readNaming = () => researchPacketsApi.naming();

function PacketTaskList({ onOpen, returnTo }) {
  const [read, retry] = useRead(readNaming);
  const v = namingView(read);
  const rows = v.state === 'value' ? v.rows.filter((p) => p.as === 'reviewer') : [];
  const head = useRef(null), back = useRef(null);
  // Back from a task: its row, or this heading when the packet is no longer in the list.
  useEffect(() => {
    if (!returnTo.current || v.state === 'loading') return;
    returnTo.current = null;
    (back.current ?? head.current)?.focus?.();
  });
  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="packet-tasks-h" data-testid="packet-tasks">
      <h2 id="packet-tasks-h" ref={head} tabIndex={-1} className={`${LABEL} ${FOCUS}`}>Packets to review</h2>
      {v.state === 'loading' ? <Loading what="your packets" /> : null}
      {v.state === 'unavailable' ? <DataState state="unavailable" size="block" what="The packets that name you" claim="This is not the same as none naming you." retryLabel="Try again" onRetry={retry} data-testid="packet-tasks-unavailable" /> : null}
      {v.state === 'none' || (v.state === 'value' && !rows.length) ? <p className={MUTED} data-testid="packet-tasks-none">No packet names you as its reviewer.</p> : null}
      {rows.length ? (
        <ul className="flex flex-col gap-2">
          {rows.map((p) => (
            <li key={p.uid}>
              <button type="button" ref={returnTo.current === p.uid ? back : undefined} onClick={() => onOpen(p)} className={`${BOX} w-full !gap-1 text-left hover:bg-axal-ground dark:hover:bg-gray-800 ${FOCUS}`} data-testid={`packet-task-${p.uid}`}>
                <span className={`max-w-full break-words ${H3}`}>Review {p.title}</span>
                <span className={MUTED}>Version {p.version} · from {p.producer_name}</span>
                <span className={MUTED}>{p.status}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** `open` is the `{ uid, title }` of the task on screen, or null for the list; the tab draws nothing else while one is open. */
export default function PacketTasks({ open, onOpen, phone = false }) {
  const returnTo = useRef(null);
  const back = () => { returnTo.current = open.uid; onOpen(null); };
  return (
    <div className={phone ? 'pt-[18px]' : 'px-4 pt-3.5'}>
      {open ? <PacketTask key={open.uid} uid={open.uid} title={open.title} onBack={back} /> : <PacketTaskList onOpen={(p) => onOpen({ uid: p.uid, title: p.title })} returnTo={returnTo} />}
    </div>
  );
}
