/**
 * D7512 (#7512, boards RAC16, RAC20, RAC20C): one "with Eadwyn" control of Calls follow-through, with its price after
 * the press, its run, and its proposal in the page. `CallFollowThrough.jsx` draws it on Who has not acted,
 * `CallFollowThroughSheets.jsx` under Plain terms, and `RoundCallSheet.jsx` on the Audience step.
 *
 * Keep hands the rows or the paragraph to the page (`onKeep`), which ticks, unticks or fills its own field. This file
 * calls no route that reminds, saves a call or sets an audience. A refused or failed run, a Discard and a decision the
 * Worker refuses call nothing. With Eadwyn off the control is not drawn; a proposal already waiting can still be decided.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import useAssistMode from '../../hooks/useAssistMode';
import { aiBudgetApi } from '../../lib/api/aiBudget.js';
import { railControlsApi } from '../../lib/api/railControls.js';
import { railProposalsApi } from '../../lib/api/railProposals.js';
import { Unreadable } from '../../ui/Honesty.jsx';
import { EadwynRunPanel, ProposalBlock, WithEadwyn, useEadwynRun } from '../../ui/EadwynControls.jsx';
import { CALLS_EADWYN_PAGE, answerFor, liveRows, namedQuote, proposalFrom, waitingProposal } from './callEadwynModel';

const MUTED = 'm-0 text-xs text-axal-muted dark:text-gray-400';
const NONE = new Map();

/** The member's own version: a paragraph to edit, or the rows to keep. Saved beside Eadwyn's (`decide` with `edit`). */
function Editor({ proposal, rows, control, onDone, onCancel }) {
  const [text, setText] = useState(proposal.value);
  const [ids, setIds] = useState(rows.map((r) => r.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const picks = control.kind === 'picks';
  const ready = picks ? ids.length > 0 : !!text.trim();
  const save = () => {
    if (busy || !ready) return;
    const kept = picks ? ids : text.trim();
    setBusy(true); setError(null);
    railProposalsApi.decide(proposal.uid, 'edit', { title: proposal.title, ...(picks ? { value: `Kept ${ids.length} of ${proposal.rows.length} proposed.`, picks: ids } : { value: kept }) })
      .then(() => onDone(kept), (e) => { setBusy(false); setError(e?.message || 'That could not be saved. Nothing changed.'); });
  };
  return (
    <div className="ewc-block ewc-proposal" data-testid={`call-eadwyn-editor-${control.key}`}>
      {picks ? (
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="ewc-title">{`Edit · ${proposal.title}`}</legend>
          {rows.map((r) => (
            <label key={r.id} className="flex min-h-[44px] items-center gap-2 text-sm md:min-h-[32px]">
              <input type="checkbox" className="h-4 w-4" checked={ids.includes(r.id)} data-testid={`call-eadwyn-pick-${r.id}`}
                onChange={() => setIds((v) => (v.includes(r.id) ? v.filter((x) => x !== r.id) : [...v, r.id]))} />
              <span>{r.name}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <>
          <label className="ewc-title" htmlFor={`edit-${proposal.uid}`}>{`Edit · ${proposal.title}`}</label>
          <textarea id={`edit-${proposal.uid}`} rows={5} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} data-testid="call-eadwyn-text"
            className="w-full rounded-lg border border-axal-hairline bg-white p-2 text-sm text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
        </>
      )}
      {error ? <p className="ewc-small ewc-error" role="alert">{error}</p> : null}
      <div className="ewc-acts">
        <button type="button" className="ewc-act ewc-primary" disabled={busy || !ready} onClick={save} data-testid={`button-call-eadwyn-save-${control.key}`}>Keep my version</button>
        <button type="button" className="ewc-act" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Every proposed row is past acting on: say so, and let the proposal go. Nothing on the page changes. */
function Spent({ proposal, control, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const discard = () => {
    if (busy) return;
    setBusy(true); setError(null);
    railProposalsApi.decide(proposal.uid, 'discard').then(onDone, (e) => { setBusy(false); setError(e?.message || 'That could not be saved. Nothing changed.'); });
  };
  return (
    <div className="ewc-block ewc-proposal" role="status" data-testid={`call-eadwyn-spent-${control.key}`}>
      <p className="ewc-title">{`${proposal.title} · proposed earlier`}</p>
      <p className="ewc-line">{control.none}</p>
      {error ? <p className="ewc-small ewc-error" role="alert">{error}</p> : null}
      <div className="ewc-acts"><button type="button" className="ewc-act" disabled={busy} onClick={discard} data-testid={`button-call-eadwyn-spent-${control.key}`}>Discard</button></div>
    </div>
  );
}

/**
 * `live` names each row the page can act on now, by the id the proposal uses; `onKeep` gets the ids, or the paragraph.
 * The host keys this by call, so nothing crosses from one call to another.
 */
export default function CallEadwyn({ control, projectId, callId, live = NONE, onKeep }) {
  const [on] = useAssistMode('Raise');
  const [budget, setBudget] = useState(null);
  const [stored, setStored] = useState({ state: 'loading', waiting: null });
  const [editing, setEditing] = useState(false);
  const mounted = useRef(true);
  const quoted = useRef(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const readStored = useCallback(() => {
    setStored({ state: 'loading', waiting: null });
    railProposalsApi.list({ option: `control:${control.key}`, page: CALLS_EADWYN_PAGE, record: `round_calls:${callId}` })
      .then((r) => { if (mounted.current) setStored({ state: 'ok', waiting: waitingProposal(r?.proposals, control) }); },
        () => { if (mounted.current) setStored({ state: 'unreadable', waiting: null }); });
  }, [control, callId]);
  useEffect(() => { readStored(); }, [readStored]);

  const quote = useCallback(async () => {
    const [q, b] = await Promise.allSettled([
      railControlsApi.quote({ page: CALLS_EADWYN_PAGE, control: control.key, space: { scope: 'project', id: projectId }, record: callId }), aiBudgetApi.mine()]);
    if (mounted.current) setBudget(b.status === 'fulfilled' ? b.value : null);
    if (q.status === 'rejected') throw answerFor(q.reason, control);
    quoted.current = q.value?.quote?.uid ?? null;
    return namedQuote(q.value?.quote);
  }, [control, projectId, callId]);
  const run = useCallback(async () => {
    let events;
    try { events = await railControlsApi.run({ page: CALLS_EADWYN_PAGE, control: control.key, quote: quoted.current, space: { scope: 'project', id: projectId } }); }
    catch (e) { throw answerFor(e, control); }
    return proposalFrom(events, control);
  }, [control, projectId]);
  const c = useEadwynRun({ quote, run });
  const { step, answer } = c.state;
  const proposal = (step === 'landed' ? c.state.proposal : null) || stored.waiting;
  const picks = control.kind === 'picks';
  const { rows, gone } = proposal && picks ? liveRows(proposal, live) : { rows: [], gone: 0 };
  const finish = (kept) => {
    setEditing(false);
    setStored({ state: 'ok', waiting: null });
    c.decided();
    if (kept != null) onKeep(kept);
  };
  const spent = picks && !!proposal && !rows.length;

  return (
    <div className="flex flex-col gap-2" data-testid={`call-eadwyn-${control.key}`}>
      {on ? (
        <div><WithEadwyn label={`${control.label} with Eadwyn`} off={proposal ? 'decide the proposal below first' : null} busy={step === 'quoting' || step === 'running'} onPress={c.press} testId={`button-call-${control.key}`} /></div>
      ) : null}
      {on ? <EadwynRunPanel what={control.what} running={control.running} controller={c} budget={budget} onRetry={c.press} /> : null}
      {on && step === 'answered' && answer ? (
        <div className="ewc-block" role="status" data-testid={`call-eadwyn-answer-${control.key}`}>
          <p className="ewc-title"><i aria-hidden="true">◐</i>{answer.title}</p>
          <p className="ewc-line">{answer.body}</p>
        </div>
      ) : null}
      {spent ? <Spent proposal={proposal} control={control} onDone={() => finish(null)} /> : null}
      {proposal && !spent && editing ? <Editor proposal={proposal} rows={rows} control={control} onCancel={() => setEditing(false)} onDone={finish} /> : null}
      {proposal && !spent && !editing ? (
        <ProposalBlock title={proposal.title} uid={proposal.uid} source={control.source} charged={proposal.charged} keepLabel={control.keep} onEdit={() => setEditing(true)}
          onDecided={(decision) => finish(decision === 'accept' ? (picks ? rows.map((r) => r.id) : proposal.value) : null)}>
          <p className="m-0 whitespace-pre-wrap break-words">{proposal.value}</p>
          {picks && proposal.why ? <p className="m-0">{proposal.why}</p> : null}
          {rows.length ? (
            <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0" aria-label="The rows this came from" data-testid={`call-eadwyn-rows-${control.key}`}>
              {rows.map((r) => <li key={r.id} className="text-sm"><b>{r.name}</b> <span className={MUTED}>{r.line}</span></li>)}
            </ul>
          ) : null}
          {gone ? <p className={MUTED} data-testid="call-eadwyn-gone">{`${gone} ${control.gone}, so not included.`}</p> : null}
          <p className={MUTED}>{control.after}</p>
        </ProposalBlock>
      ) : null}
      {!proposal && stored.state === 'unreadable' ? <Unreadable what="Eadwyn’s waiting proposal for this call" onRetry={readStored} /> : null}
    </div>
  );
}
