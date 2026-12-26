/**
 * D4865 (#4865, canvas "Eadwyn Rail Shell" ERL-19 to ERL-21): Grow Overview's Channels and Feedback themes cards,
 * each with its own "with Eadwyn" control.
 *
 * The price shows only after the press. Short evidence is answered in the card and nothing runs (ERL-20). With
 * Eadwyn off for the page, or for a viewer who may only read, the controls are not drawn and the cards stay
 * (ERL-21); a proposal already waiting stays readable and decidable. Keep stores the text as the member's own
 * note on this page: nothing here changes a channel, a price or a feedback record.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import useAssistMode from '../../hooks/useAssistMode';
import { aiBudgetApi } from '../../lib/api/aiBudget.js';
import { railControlsApi } from '../../lib/api/railControls.js';
import { railProposalsApi } from '../../lib/api/railProposals.js';
import { StateChip, Unreadable } from '../../ui';
import { EadwynRunPanel, ProposalBlock, WithEadwyn, useEadwynRun } from '../../ui/EadwynControls.jsx';
import { projectSearch } from './founderToolNavigation';
import { GROW_CONTROLS, GROW_EADWYN_PAGE, answerFor, channelTable, dollars, namedQuote, proposalFrom, storedProposals, themeTable } from './growEadwynModel';

const CARD = 'min-w-0 rounded-[12px] border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900';
const MUTED = 'text-[12px] leading-relaxed text-axal-muted dark:text-gray-400';
const H2 = 'm-0 text-[14px] font-extrabold text-axal-ink dark:text-gray-100';
const TH = 'py-1.5 pr-3 text-left font-mono text-[10px] font-bold uppercase tracking-wide text-axal-muted last:pr-0 dark:text-gray-400';
const TD = 'break-words border-t border-axal-hairline py-2 pr-3 align-top text-[12.5px] text-axal-ink last:pr-0 dark:border-gray-700 dark:text-gray-200';
const LINK = 'inline-flex min-h-[44px] items-center text-[12px] font-bold text-axal-violet-deep hover:underline dark:text-violet-300';

/** The proposal's own editor: the member's version is kept beside Eadwyn's (`decide` with `edit`). */
function Editor({ proposal, onDone, onCancel }) {
  const [text, setText] = useState(proposal.value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = () => {
    if (busy || !text.trim()) return;
    setBusy(true); setError(null);
    railProposalsApi.decide(proposal.uid, 'edit', { title: proposal.title, value: text.trim() })
      .then(() => onDone(text.trim()), (e) => { setBusy(false); setError(e?.message || 'That could not be saved. Nothing changed.'); });
  };
  return (
    <div className="ewc-block ewc-proposal" data-testid="grow-eadwyn-editor">
      <label className="ewc-title" htmlFor={`edit-${proposal.uid}`}>Edit · {proposal.title}</label>
      <textarea id={`edit-${proposal.uid}`} rows={6} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)}
        className="w-full rounded-[8px] border border-axal-hairline bg-white p-2 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
      {error ? <p className="ewc-small ewc-error" role="alert">{error}</p> : null}
      <div className="ewc-acts">
        <button type="button" className="ewc-act ewc-primary" disabled={busy || !text.trim()} onClick={save} data-testid="button-grow-eadwyn-save">Keep my version</button>
        <button type="button" className="ewc-act" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** One control on one card, for one venture (the host keys it by venture, so nothing crosses a switch). */
export function GrowEadwynControl({ control, projectId, offered, search = '', source }) {
  const [budget, setBudget] = useState(null);
  const [stored, setStored] = useState({ state: 'loading', waiting: null, kept: null });
  const [editing, setEditing] = useState(false);
  const live = useRef(true);
  const quoted = useRef(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const space = projectId;

  const readStored = useCallback(() => {
    setStored((s) => ({ ...s, state: 'loading' }));
    railProposalsApi.list({ option: `control:${control.key}`, page: GROW_EADWYN_PAGE, record: `projects:${space}` })
      .then((r) => { if (live.current) setStored({ state: 'ok', ...storedProposals(r?.proposals, control) }); },
        () => { if (live.current) setStored((s) => ({ ...s, state: 'unreadable' })); });
  }, [control, space]);
  useEffect(() => { readStored(); }, [readStored]);

  const quote = useCallback(async () => {
    const [q, b] = await Promise.allSettled([
      railControlsApi.quote({ page: GROW_EADWYN_PAGE, control: control.key, space: { scope: 'project', id: space } }), aiBudgetApi.mine()]);
    if (live.current) setBudget(b.status === 'fulfilled' ? b.value : null);
    if (q.status === 'rejected') throw answerFor(q.reason, control);
    quoted.current = q.value?.quote?.uid ?? null;
    return namedQuote(q.value?.quote);
  }, [control, space]);
  const run = useCallback(async () => {
    let events;
    try { events = await railControlsApi.run({ page: GROW_EADWYN_PAGE, control: control.key, quote: quoted.current, space: { scope: 'project', id: space } }); }
    catch (e) { throw answerFor(e, control); }
    return proposalFrom(events, control);
  }, [control, space]);
  const c = useEadwynRun({ quote, run });
  const { step, answer } = c.state;
  const landed = step === 'landed' ? c.state.proposal : null;
  const proposal = landed || stored.waiting;
  const decided = (decision, value = proposal?.value) => {
    setEditing(false);
    setStored((s) => ({ state: s.state, waiting: null, kept: decision === 'discard' ? s.kept : { ...proposal, value, at: null } }));
    c.decided();
  };
  const busy = step === 'quoting' || step === 'running';

  return (
    <div className="mt-3" data-testid={`grow-eadwyn-${control.key}`}>
      {offered ? <WithEadwyn label={`${control.label} with Eadwyn`} off={proposal ? 'decide the proposal below first' : null} busy={busy} onPress={c.press} testId={`button-grow-${control.key}`} /> : null}
      {offered ? <EadwynRunPanel what={control.what} running={control.running} controller={c} budget={budget} onRetry={c.press} /> : null}
      {offered && step === 'answered' && answer ? (
        <div className="ewc-block" role="status" data-testid={`grow-eadwyn-answer-${control.key}`}>
          <p className="ewc-title"><i aria-hidden="true">◐</i>{answer.title}</p>
          <p className="ewc-line">{answer.body}</p>
          {answer.link ? <Link className={LINK} to={answer.link.path + projectSearch(search)}>{answer.link.label}</Link> : null}
        </div>
      ) : null}
      {proposal && editing ? <Editor proposal={proposal} onCancel={() => setEditing(false)} onDone={(value) => decided('edit', value)} /> : null}
      {proposal && !editing ? (
        <ProposalBlock title={proposal.title} uid={proposal.uid} source={source} charged={proposal.charged ?? null} keepLabel="Keep as note" onEdit={() => setEditing(true)} onDecided={decided}>
          <p className="m-0 whitespace-pre-wrap break-words">{proposal.value}</p>
        </ProposalBlock>
      ) : null}
      {!proposal && stored.state === 'unreadable' ? <div className="mt-2"><Unreadable what="Eadwyn’s saved proposals for this card" onRetry={readStored} /></div> : null}
      {!proposal && stored.kept ? (
        <details className="mt-2" data-testid={`grow-eadwyn-kept-${control.key}`}>
          <summary className={`${LINK} cursor-pointer`}>Your kept note · {stored.kept.title}{stored.kept.at ? ` · ${stored.kept.at}` : ''}</summary>
          <p className={`m-0 whitespace-pre-wrap break-words ${MUTED}`}>{stored.kept.value}</p>
        </details>
      ) : null}
    </div>
  );
}

export default function GrowEadwynCards({ raw, projectId, search = '', readOnly = false, onRetry }) {
  // The rail's own switch for this workspace (`CycleRoute` mounts the rail as "Grow").
  const [on] = useAssistMode('Grow');
  const channels = channelTable(raw);
  const themes = themeTable(raw);
  const pid = Number(projectId);
  const known = Number.isSafeInteger(pid) && pid > 0;
  const control = (c, table, source) => (known && !readOnly
    ? <GrowEadwynControl key={`${c.key}:${pid}`} control={c} projectId={pid} offered={on && table.state !== 'unreadable'} search={search} source={source} /> : null);
  return (
    <div className="order-4 grid min-w-0 gap-3 lg:grid-cols-2" data-testid="grow-eadwyn-cards">
      <section className={CARD} aria-labelledby="grow-channels-title" data-testid="grow-channels-card">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 id="grow-channels-title" className={H2}>Channels</h2><span className={MUTED}>This month</span></div>
        {channels.state === 'unreadable' ? <div className="mt-2"><Unreadable what="Channel results" onRetry={onRetry} /></div>
          : channels.state === 'empty' ? <p className={`mb-0 mt-2 ${MUTED}`}>No channel is recorded yet. <Link className="underline" to={'/grow/distribution' + projectSearch(search)}>Open Distribution</Link></p>
            : <table className="mt-2 w-full table-fixed border-collapse"><thead><tr><th scope="col" className={TH}>Channel</th><th scope="col" className={TH}>Spend</th><th scope="col" className={TH}>Customers</th></tr></thead>
              <tbody>{channels.rows.map((r, i) => <tr key={`${r.name}-${i}`}><td className={TD}>{r.name}</td><td className={TD}>{dollars(r.spend_cents) ?? <StateChip kind="not_recorded" />}</td><td className={TD}>{r.customers ?? <StateChip kind="not_recorded" />}</td></tr>)}</tbody></table>}
        {channels.more ? <p className={`mb-0 mt-1 ${MUTED}`}>{channels.more} more in Distribution.</p> : null}
        {control(GROW_CONTROLS.channels, channels, 'From this month’s channel records')}
      </section>
      <section className={CARD} aria-labelledby="grow-themes-title" data-testid="grow-themes-card">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 id="grow-themes-title" className={H2}>Feedback themes</h2><span className={MUTED}>Last 90 days</span></div>
        {themes.state === 'unreadable' ? <div className="mt-2"><Unreadable what="Feedback themes" onRetry={onRetry} /></div>
          : !themes.rows.length ? <p className={`mb-0 mt-2 ${MUTED}`}>{themes.unthemed ? 'No feedback has a theme yet.' : 'No feedback is recorded in the last 90 days.'} <Link className="underline" to={'/grow/product-improvement' + projectSearch(search)}>Open Feedback</Link></p>
            : <table className="mt-2 w-full table-fixed border-collapse"><thead><tr><th scope="col" className={`${TH} w-2/3`}>Theme</th><th scope="col" className={TH}>Notes</th></tr></thead>
              <tbody>{themes.rows.map((r) => <tr key={r.theme}><td className={TD}>{r.theme}</td><td className={TD}>{r.notes}</td></tr>)}</tbody></table>}
        {themes.rows.length && (themes.more || themes.unthemed) ? <p className={`mb-0 mt-1 ${MUTED}`}>{[themes.more ? `${themes.more} more in Feedback` : null, themes.unthemed ? `${themes.unthemed} without a theme` : null].filter(Boolean).join(' · ')}</p> : null}
        {control(GROW_CONTROLS.themes, themes, 'From feedback themes in the last 90 days')}
      </section>
    </div>
  );
}
