/**
 * D9834 part 2 (#9834, ERL-04, ERL-05, ERL-09 to ERL-11): the shared pieces a page's own "with Eadwyn"
 * control is built from. The words and the steps are `eadwynRun.js`'s; a surface supplies its own `quote`
 * and `run` and decides where the pieces sit on its card.
 *
 *   WithEadwyn       the ✦ button on the card ("✦ Summarise with Eadwyn"); `off` draws it disabled with the
 *                    reason in its name ("· not for your role"), and nothing then can be pressed
 *   useEadwynRun     press → quote → confirm → run → landed, through `runReducer`
 *   EadwynRunPanel   what the card shows for the current step: the price check, the confirmation (Run,
 *                    Cancel), the run in progress, a quote that could not be read, a run that did not finish,
 *                    and out of tokens (Top up)
 *   EadwynRefusal    a refusal at the control: out of tokens (Top up) or no licence (nothing to press)
 *   ProposalBlock    the proposal in the card, "proposed, not kept", with Keep, Edit and Discard
 *
 * Nothing here writes a record. Keep, Edit and Discard decide the proposal (`POST
 * /api/ai/rail/proposals/:uid/decide`, D780) when the block names its uid, or call the surface's own handlers;
 * the page's own Save writes.
 */
import { useCallback, useReducer, useRef, useState } from 'react';
import { ADD_TOKENS_PATH } from '../lib/aiTokens.js';
import { railProposalsApi } from '../lib/api/railProposals.js';
import { RUN_COPY, allowanceLeft, confirmLine, holdMoney, initialRun, refusalLine, runReducer } from './eadwynRun.js';
import './eadwynControls.css';

export function WithEadwyn({ label, off = null, onPress, busy = false, buttonRef, testId = 'button-with-eadwyn' }) {
  const name = off ? `${label} · ${off}` : label;
  return (
    <button
      type="button"
      ref={buttonRef}
      className="ewc-btn"
      onClick={off || busy ? undefined : onPress}
      {...(off ? { 'aria-disabled': 'true', 'data-off': 'true', title: off } : {})}
      {...(busy ? { 'aria-disabled': 'true', 'aria-busy': 'true' } : {})}
      data-testid={testId}
    >
      <span aria-hidden="true" className="ewc-mark">✦</span> {name}
    </button>
  );
}

/**
 * `quote()` resolves `{ model, hold_microusd }` (the Worker's hold, D897); `run(quote)` resolves the proposal
 * the run left. Either may reject; a token refusal becomes "out of tokens", anything else its own state.
 */
export function useEadwynRun({ quote, run }) {
  const [state, dispatch] = useReducer(runReducer, initialRun);
  const live = useRef(0);
  const press = useCallback(() => {
    dispatch({ type: 'press' });
    const ticket = ++live.current;
    Promise.resolve()
      .then(() => quote())
      .then((q) => { if (ticket === live.current) dispatch({ type: 'quoted', quote: q }); },
        (error) => { if (ticket === live.current) dispatch({ type: 'quote_error', error }); });
  }, [quote]);
  const cancel = useCallback(() => { live.current += 1; dispatch({ type: 'cancel' }); }, []);
  const start = useCallback((q) => {
    dispatch({ type: 'run' });
    const ticket = ++live.current;
    Promise.resolve()
      .then(() => run(q))
      .then((proposal) => { if (ticket === live.current) dispatch({ type: 'landed', proposal }); },
        (error) => { if (ticket === live.current) dispatch({ type: 'run_error', error }); });
  }, [run]);
  const decided = useCallback(() => dispatch({ type: 'decided' }), []);
  return { state, press, cancel, start, decided };
}

export function EadwynRefusal({ refusal, resets = null }) {
  const line = refusalLine(refusal);
  if (!line) return null;
  return (
    <div className="ewc-block ewc-refused" role="alert" data-testid="eadwyn-refusal">
      <p className="ewc-title"><i aria-hidden="true">⊘</i>{line}</p>
      {refusal === 'tokens' && (
        <div className="ewc-acts">
          <a href={ADD_TOKENS_PATH} className="ewc-act" data-testid="link-eadwyn-top-up">Top up</a>
          {resets && <span className="ewc-small">Resets {resets}</span>}
        </div>
      )}
    </div>
  );
}

export function EadwynRunPanel({ what, running, controller, budget = null, resets = null, onRetry }) {
  const { state, cancel, start } = controller;
  if (state.step === 'quoting') {
    return <p className="ewc-small" role="status" data-testid="eadwyn-run-quoting">{RUN_COPY.quoting}</p>;
  }
  if (state.step === 'confirm') {
    return (
      <div className="ewc-block ewc-confirm" role="group" aria-label="Confirm run" data-testid="eadwyn-run-confirm">
        <p className="ewc-title">{what}</p>
        <p className="ewc-line">{confirmLine(state.quote, allowanceLeft(budget))}</p>
        <div className="ewc-acts">
          <button type="button" className="ewc-act ewc-primary" onClick={() => start(state.quote)} data-testid="button-eadwyn-run">Run</button>
          <button type="button" className="ewc-act" onClick={cancel} data-testid="button-eadwyn-cancel">Cancel</button>
        </div>
      </div>
    );
  }
  if (state.step === 'running') {
    return (
      <div className="ewc-block ewc-running" role="status" data-testid="eadwyn-run-running">
        <p className="ewc-title"><i aria-hidden="true">◷</i>{running}</p>
        <span className="ewc-small">Held: up to {holdMoney(state.quote?.hold_microusd)}</span>
      </div>
    );
  }
  if (state.step === 'quote_failed' || state.step === 'run_failed') {
    return (
      <div className="ewc-block ewc-failed" role="status" data-testid={`eadwyn-run-${state.step.replace('_', '-')}`}>
        <p className="ewc-title"><i aria-hidden="true">!</i>{state.step === 'quote_failed' ? RUN_COPY.quoteFailed : RUN_COPY.runFailed}</p>
        <div className="ewc-acts">
          <button type="button" className="ewc-act" onClick={onRetry} data-testid="button-eadwyn-retry">Retry</button>
        </div>
      </div>
    );
  }
  if (state.step === 'refused') return <EadwynRefusal refusal={state.refusal} resets={resets} />;
  return null;
}

/**
 * The proposal in the card (ERL-04, ERL-10). `uid` decides it on the Worker; without one, the surface's own
 * `onKeep`, `onEdit` and `onDiscard` handle it. A refused decision says why and changes nothing.
 */
export function ProposalBlock({ title, uid = null, source = null, charged = null, keepLabel = 'Keep', onKeep, onEdit, onDiscard, onDecided, children }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const decide = (decision, handler) => {
    if (busy) return;
    setError(null);
    if (!uid) { handler?.(); onDecided?.(decision); return; }
    setBusy(true);
    Promise.resolve()
      .then(() => railProposalsApi.decide(uid, decision))
      .then(() => { setBusy(false); handler?.(); onDecided?.(decision); },
        (e) => { setBusy(false); setError(e?.message || 'That could not be saved. Nothing changed.'); });
  };
  return (
    <section className="ewc-block ewc-proposal" aria-label={`${title}, ${RUN_COPY.proposed}`} data-testid="eadwyn-proposal">
      <p className="ewc-title"><i aria-hidden="true">✦</i>{title} · {RUN_COPY.proposed}</p>
      <div className="ewc-body">{children}</div>
      {(source || charged !== null) && (
        <p className="ewc-small" data-testid="text-eadwyn-proposal-source">
          {source}{source && charged !== null ? ' · ' : ''}{charged !== null ? `charged ${holdMoney(charged)}` : ''}
        </p>
      )}
      {error && <p className="ewc-small ewc-error" role="alert" data-testid="text-eadwyn-proposal-error">{error}</p>}
      <div className="ewc-acts">
        <button type="button" className="ewc-act ewc-primary" disabled={busy} onClick={() => decide('accept', onKeep)} data-testid="button-eadwyn-keep">{keepLabel}</button>
        {onEdit && <button type="button" className="ewc-act" disabled={busy} onClick={() => { setError(null); onEdit(); }} data-testid="button-eadwyn-edit">Edit</button>}
        <button type="button" className="ewc-act" disabled={busy} onClick={() => decide('discard', onDiscard)} data-testid="button-eadwyn-discard">Discard</button>
      </div>
    </section>
  );
}
