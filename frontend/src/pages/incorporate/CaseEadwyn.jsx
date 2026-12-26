/**
 * D10958 (#10958, board INC19E): "Tell me where my case is" on the case tracker: the price after the press, the run, and
 * the read-out, which the founder keeps as a note, edits or discards.
 *
 * It reads the case and nothing else. No press here answers a request, approves a pack or moves the case, and no route
 * that does is imported. A refused or failed run shows its reason and changes nothing. With Eadwyn off for Build the
 * control is not drawn; a read-out already waiting can still be decided. One written before the case moved says so.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import useAssistMode from '../../hooks/useAssistMode';
import { aiBudgetApi } from '../../lib/api/aiBudget.js';
import { railControlsApi } from '../../lib/api/railControls.js';
import { railProposalsApi } from '../../lib/api/railProposals.js';
import { Unreadable } from '../../ui/Honesty.jsx';
import { EadwynRunPanel, ProposalBlock, WithEadwyn, useEadwynRun } from '../../ui/EadwynControls.jsx';
import { CASE_EADWYN_PAGE, CASE_READOUT as CONTROL, READS, answerFor, movedSince, namedQuote, proposalFrom, storedReadouts } from './caseEadwynModel.js';

const MUTED = 'm-0 text-[12.5px] text-axal-muted dark:text-gray-400';
const FAILED = 'That could not be saved. Nothing changed.';

/** The founder's own version, saved beside Eadwyn's (`decide` with `edit`). */
function Editor({ readout, onDone, onCancel }) {
  const [text, setText] = useState(readout.value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = () => {
    const value = text.trim();
    if (busy || !value) return;
    setBusy(true); setError(null);
    railProposalsApi.decide(readout.uid, 'edit', { title: readout.title, value }).then(() => onDone(value), (e) => { setBusy(false); setError(e?.message || FAILED); });
  };
  return (
    <div className="ewc-block ewc-proposal" data-testid="case-eadwyn-editor">
      <label className="ewc-title" htmlFor={`edit-${readout.uid}`}>{`Edit · ${readout.title}`}</label>
      <textarea id={`edit-${readout.uid}`} rows={5} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} data-testid="case-eadwyn-text"
        className="w-full rounded-axal-md border border-axal-hairline bg-white p-2 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
      {error ? <p className="ewc-small ewc-error" role="alert">{error}</p> : null}
      <div className="ewc-acts">
        <button type="button" className="ewc-act ewc-primary" disabled={busy || !text.trim()} onClick={save} data-testid="button-case-eadwyn-save">Keep my version</button>
        <button type="button" className="ewc-act" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Moved({ on }) {
  return <p className={MUTED} data-testid="case-eadwyn-moved">{`Your case has changed since this was written${on ? ` on ${on}` : ''}. The case on this page is current.`}</p>;
}

/** `kase` and `open` are the tracker's own reads; the host keys this by case, so nothing crosses from one to another. */
export default function CaseEadwyn({ kase, space, open }) {
  const [on] = useAssistMode('Build');
  const [budget, setBudget] = useState(null);
  const [stored, setStored] = useState({ state: 'loading', waiting: null, kept: null });
  const [editing, setEditing] = useState(false);
  const mounted = useRef(true);
  const quoted = useRef(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const { id } = kase;
  const { scope, id: spaceId } = space;

  const readStored = useCallback(() => {
    setStored((s) => ({ ...s, state: 'loading' }));
    railProposalsApi.list({ option: `control:${CONTROL.key}`, page: CASE_EADWYN_PAGE, record: `formation_cases:${id}` })
      .then((r) => { if (mounted.current) setStored({ state: 'ok', ...storedReadouts(r?.proposals) }); },
        () => { if (mounted.current) setStored((s) => ({ ...s, state: 'unreadable' })); });
  }, [id]);
  useEffect(() => { readStored(); }, [readStored]);

  const quote = useCallback(async () => {
    const [q, b] = await Promise.allSettled([
      railControlsApi.quote({ page: CASE_EADWYN_PAGE, control: CONTROL.key, space: { scope, id: spaceId }, record: id }), aiBudgetApi.mine()]);
    if (mounted.current) setBudget(b.status === 'fulfilled' ? b.value : null);
    if (q.status === 'rejected') throw answerFor(q.reason);
    quoted.current = q.value?.quote?.uid ?? null;
    return namedQuote(q.value?.quote);
  }, [scope, spaceId, id]);
  const run = useCallback(async () => {
    let events;
    try { events = await railControlsApi.run({ page: CASE_EADWYN_PAGE, control: CONTROL.key, quote: quoted.current, space: { scope, id: spaceId } }); }
    catch (e) { throw answerFor(e); }
    return { ...proposalFrom(events), prior: null };
  }, [scope, spaceId]);
  const c = useEadwynRun({ quote, run });
  const { step, answer } = c.state;
  const readout = (step === 'landed' ? c.state.proposal : null) || stored.waiting;
  const decided = (decision, value = readout?.value) => {
    setEditing(false);
    setStored((s) => ({ state: s.state === 'unreadable' ? s.state : 'ok', waiting: null, kept: decision === 'discard' ? s.kept : { ...readout, value } }));
    c.decided();
  };
  const { kept } = stored;

  if (!on && !readout && !kept && stored.state !== 'unreadable') return null;
  return (
    <section aria-label="Eadwyn on your case" className="flex flex-col gap-2" data-testid="case-eadwyn">
      {on ? (
        <>
          <div><WithEadwyn label={CONTROL.label} off={readout ? 'decide the read-out below first' : null} busy={step === 'quoting' || step === 'running'} onPress={c.press} testId="button-case-eadwyn" /></div>
          <p className={MUTED} data-testid="case-eadwyn-reads">{READS}</p>
          <EadwynRunPanel what={CONTROL.what} running={CONTROL.running} controller={c} budget={budget} onRetry={c.press} />
        </>
      ) : null}
      {on && step === 'answered' && answer ? (
        <div className="ewc-block" role="status" data-testid="case-eadwyn-answer">
          <p className="ewc-title"><i aria-hidden="true">◐</i>{answer.title}</p>
          <p className="ewc-line">{answer.body}</p>
        </div>
      ) : null}
      {readout && editing ? <Editor readout={readout} onCancel={() => setEditing(false)} onDone={(value) => decided('edit', value)} /> : null}
      {readout && !editing ? (
        <ProposalBlock title={readout.title} uid={readout.uid} source={CONTROL.source} charged={readout.charged} keepLabel="Keep as note" onEdit={() => setEditing(true)} onDecided={decided}>
          <p className="m-0 whitespace-pre-wrap break-words" data-testid="case-eadwyn-readout">{readout.value}</p>
          {movedSince(readout.prior, kase, open) ? <Moved on={readout.on} /> : null}
        </ProposalBlock>
      ) : null}
      {!readout && stored.state === 'unreadable' ? <Unreadable what="Eadwyn’s saved read-outs for this case" onRetry={readStored} /> : null}
      {!readout && kept ? (
        <details data-testid="case-eadwyn-kept">
          <summary className="inline-flex min-h-[44px] cursor-pointer items-center text-[12.5px] font-bold text-axal-violet-deep dark:text-violet-300">{`Your kept note · ${kept.title}${kept.on ? ` · ${kept.on}` : ''}`}</summary>
          <p className={`whitespace-pre-wrap break-words ${MUTED}`}>{kept.value}</p>
          {movedSince(kept.prior, kase, open) ? <Moved on={kept.on} /> : null}
        </details>
      ) : null}
    </section>
  );
}
