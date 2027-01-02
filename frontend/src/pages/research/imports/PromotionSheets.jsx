/**
 * D7755 (#7755) — the three writes of the Promote board in the shared Sheet (FND-I11): promote one batch, undo one
 * record, withdraw a source behind its typed confirmation. Each shows the Worker's result or its refusal in the
 * Worker's words. A write whose outcome is not known is drawn as neither: a promotion goes again with the same key and
 * the same records, an undo or a withdrawal can be sent again because the Worker answers a second one without writing.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sheet, Unrecorded } from '../../../ui';
import { researchSourcePromotionsApi } from '../../../lib/api/researchSourcePromotions.js';
import { workerCount } from './mappingModel';
import { ACTION_LABEL, PROMOTION_SENTENCES, WITHDRAW_LABEL, codeWord, keepUnsettled, promotionResult, settle, withdrawWord, writeFailure } from './promotionModel';
import { Table, btn, foot, inputCls, linkCls, mono, primaryBtn } from './consoleKit';
import { Note, WriteFailure, bodyText, dlCls, figure } from './sourceParts';

export const Uid = ({ uid }) => (typeof uid === 'string' && uid
  ? <Link className={`${linkCls} ${mono} break-all`} to={`/research/funds/catalog/${encodeURIComponent(uid)}`}>{uid}</Link> : <span className={foot}>None</span>);

/** One write from a Sheet: busy, its failure, its answer. Focus moves to the answer when it lands. */
function useWrite() {
  const [state, setState] = useState({ busy: false, failure: null, answer: null });
  const result = useRef(null);
  useEffect(() => { if (state.answer || state.failure) result.current?.focus?.(); }, [state.answer, state.failure]);
  return [state, setState, result];
}

function Footer({ busy, done, leave, onClose, children }) {
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <button type="button" className={btn} aria-disabled={busy} onClick={() => { if (!busy) onClose(); }}>{done || leave ? 'Close' : 'Cancel'}</button>
      {done ? null : <span className="flex flex-wrap items-center gap-2">{children}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ promote one batch */

/** `attempt` is the source's request (its records and its key), `pending` whether an earlier send of it is unsettled. */
export function PromoteSheet({ attempt, pending, actions, onClose, onChanged }) {
  const [state, setState, result] = useWrite();
  // Once a send may have written, the request stays open until the Worker answers it, even past a rate limit or a step-up.
  const [open, setOpen] = useState(pending);
  const done = state.answer !== null;
  const send = async () => {
    if (state.busy) return;
    setState({ busy: true, failure: null, answer: null });
    // Kept from before the send, so leaving the page while it is on its way cannot start a second request.
    keepUnsettled(attempt);
    const unknown = (failure) => { setOpen(true); setState({ busy: false, failure, answer: null }); };
    let answer;
    try {
      answer = await researchSourcePromotionsApi.promote({ source_key: attempt.source_key, provider_record_ids: [...attempt.provider_record_ids], idempotency_key: attempt.idempotency_key });
    } catch (e) {
      const failure = writeFailure(e, PROMOTION_SENTENCES);
      if (failure.state === 'unknown') unknown(failure);
      else {
        if (failure.state === 'refused' || !open) settle(attempt.source_key);
        if (failure.state === 'refused') { setOpen(false); onChanged(); }
        setState({ busy: false, failure, answer: null });
      }
      return;
    }
    const view = promotionResult(answer);
    if (view.state === 'unknown') { unknown(writeFailure(null, PROMOTION_SENTENCES)); return; }
    settle(attempt.source_key);
    setOpen(false);
    setState({ busy: false, failure: null, answer: { view, records: answer.records } });
    onChanged();
  };
  const refused = state.failure?.state === 'refused';
  return (
    <Sheet
      title={done ? 'Promotion result' : 'Review: promote into the Funds catalogue'} eyebrow={`Promote · ${attempt.source_key}`} width={760} phone="sheet"
      onClose={() => { if (!state.busy) onClose(); }} testId="source-import-promote-sheet"
      footer={(
        <Footer busy={state.busy} done={done || refused} leave={open} onClose={onClose}>
          <button type="button" className={primaryBtn} aria-disabled={state.busy} onClick={send} data-testid="source-import-promote-send">
            {state.busy ? 'Promoting…' : open ? 'Send the same request again' : 'Promote these records'}
          </button>
        </Footer>
      )}
    >
      <div className={`grid gap-4 px-5 py-4 ${bodyText}`}>
        {!done ? (
          <>
            {open && !state.failure ? <Note tone="warn" title="Outcome not known"><p>An earlier send of this request had no answer. Send the same request again: if it was written, nothing is written twice.</p></Note> : null}
            <Table
              caption="Records in this request"
              columns={[{ key: 'id', label: 'Record id' }, { key: 'action', label: 'Would' }]}
              rows={attempt.provider_record_ids.map((id) => ({ key: id, id: <span className={`${mono} break-all`}>{id}</span>, action: codeWord(ACTION_LABEL, actions?.[id]) || 'As previewed' }))}
            />
            <p className={foot}>The Worker plans each record again before it writes, and writes the whole batch or none of it. A record it refuses does not stop the others.</p>
          </>
        ) : <PromotionResult ref={result} answer={state.answer} />}
        {state.failure ? <div ref={result} tabIndex={-1}><WriteFailure failure={state.failure} testId="source-import-promote-failure" again="The same key goes with it, so nothing is written twice." /></div> : null}
      </div>
    </Sheet>
  );
}

const PromotionResult = React.forwardRef(function PromotionResult({ answer }, ref) {
  const { view, records } = answer;
  const warn = view.tone === 'warn';
  return (
    <>
      <Note ref={ref} tone={view.tone} role={warn ? 'alert' : 'status'} title={view.text} testId="source-import-promote-result">
        <dl className={dlCls}>
          <dt className={foot}>Records written now</dt><dd className={mono}>{figure(view.written)}</dd>
          {view.state === 'replayed' ? <><dt className={foot}>Written by the first request</dt><dd className={mono}>{figure(view.counts.already_promoted)}</dd></> : (
            <><dt className={foot}>{view.state === 'nothing' ? 'To create' : 'Created'}</dt><dd className={mono}>{figure(view.counts.create)}</dd><dt className={foot}>{view.state === 'nothing' ? 'To link' : 'Linked'}</dt><dd className={mono}>{figure(view.counts.link)}</dd>
              <dt className={foot}>Refused</dt><dd className={mono}>{figure(view.counts.refused)}</dd></>
          )}
          <dt className={foot}>Statements read back</dt><dd className={mono}>{figure(view.statements)} of {figure(view.expected)} expected</dd>
        </dl>
      </Note>
      <Table
        caption="Each record"
        columns={[{ key: 'id', label: 'Record id' }, { key: 'what', label: 'Result' }, { key: 'uid', label: 'Profile' }]}
        rows={records.map((r) => ({
          key: r.provider_record_id, id: <span className={`${mono} break-all`}>{r.provider_record_id}</span>,
          what: r.action === 'refused' ? codeWord(PROMOTION_SENTENCES, r.refusal) : r.action === 'create' ? 'Created' : r.action === 'link' ? 'Linked' : codeWord(ACTION_LABEL, r.action),
          uid: <Uid uid={r.uid} />,
        }))}
      />
      {view.left?.length ? (
        <div data-testid="source-import-promote-left">
          <p>The first request did not write these records. The preview says what each would do now, and a new request promotes them.</p>
          <ul>{view.left.map((id) => <li key={id} className={`${mono} break-all`}>{id}</li>)}</ul>
        </div>
      ) : null}
    </>
  );
});

/* ------------------------------------------------------------------ undo one */

const REMOVED = [['origin', 'promotion'], ['statements', 'statements'], ['row', 'catalogue rows']];

export function UndoSheet({ sourceKey, record, onClose, onChanged }) {
  const [state, setState, result] = useWrite();
  const undo = async () => {
    if (state.busy) return;
    setState({ busy: true, failure: null, answer: null });
    try {
      const answer = await researchSourcePromotionsApi.undo({ source_key: sourceKey, provider_record_id: record.provider_record_id });
      const known = answer?.removed && workerCount(answer.removed.origin) === 1;
      setState({ busy: false, answer: known ? answer : null, failure: known ? null : writeFailure(null, PROMOTION_SENTENCES) });
    } catch (e) {
      setState({ busy: false, answer: null, failure: writeFailure(e, PROMOTION_SENTENCES) });
    }
    onChanged();
  };
  const done = state.answer !== null;
  return (
    <Sheet
      title="Undo one record" eyebrow={`Promote · ${sourceKey}`} width={560} phone="sheet" onClose={() => { if (!state.busy) onClose(); }} testId="source-import-undo-sheet"
      footer={<Footer busy={state.busy} done={done} leave={state.failure?.state === 'unknown'} onClose={onClose}><button type="button" className={primaryBtn} aria-disabled={state.busy} onClick={undo} data-testid="source-import-undo-send">{state.busy ? 'Undoing…' : 'Undo this promotion'}</button></Footer>}
    >
      <div className={`grid gap-3 px-5 py-4 ${bodyText}`}>
        <p>Record <span className={`${mono} break-all`}>{record.provider_record_id}</span> · profile <Uid uid={record.uid} /></p>
        {!done ? <p className={foot}>Only what this promotion wrote is removed. A created profile leaves the catalogue and its decision waits for promotion again. A linked profile stays, without this record's statements.</p> : (
          <Note ref={result} tone="ok" role="status" title={state.answer.mode === 'linked' ? 'Undone. The linked profile stays.' : 'Undone. The profile left the catalogue.'} testId="source-import-undo-result">
            <ul className={mono}>{REMOVED.map(([k, label]) => <li key={k}>{label} removed: {figure(state.answer.removed[k])}</li>)}</ul>
          </Note>
        )}
        {state.failure ? <div ref={result} tabIndex={-1}><WriteFailure failure={state.failure} testId="source-import-undo-failure" again="Send it again: if the record was already undone, the Worker says it has no standing promotion." /></div> : null}
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ withdraw a source */

export function WithdrawSheet({ sourceKey, listName, reasons, onClose, onChanged }) {
  const [state, setState, result] = useWrite();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const word = withdrawWord(sourceKey);
  const why = !reason ? 'Choose a reason first' : typed !== word ? `Type ${word} to confirm` : null;
  const withdraw = async () => {
    if (why || state.busy) return;
    setState({ busy: true, failure: null, answer: null });
    try {
      const answer = await researchSourcePromotionsApi.withdraw({ source_key: sourceKey, reason_code: reason });
      const known = answer?.withdrawn === true && typeof answer.written === 'boolean';
      setState({ busy: false, answer: known ? answer : null, failure: known ? null : writeFailure(null, PROMOTION_SENTENCES) });
    } catch (e) {
      setState({ busy: false, answer: null, failure: writeFailure(e, PROMOTION_SENTENCES) });
    }
    onChanged();
  };
  const done = state.answer !== null;
  return (
    <Sheet
      title={`Withdraw source ${sourceKey}`} eyebrow="Promote · withdraw a source" width={560} phone="sheet" onClose={() => { if (!state.busy) onClose(); }} testId="source-import-withdraw-sheet"
      footer={(
        <Footer busy={state.busy} done={done} leave={state.failure?.state === 'unknown'} onClose={onClose}>
          {why ? <span className={foot}>{why}</span> : null}
          <button type="button" className={primaryBtn} aria-disabled={Boolean(why) || state.busy} onClick={withdraw} data-testid="source-import-withdraw-send">{state.busy ? 'Withdrawing…' : 'Withdraw this source'}</button>
        </Footer>
      )}
    >
      <div className={`grid gap-3 px-5 py-4 ${bodyText}`}>
        {!done ? (
          <>
            <dl className={dlCls}>
              <dt className={foot}>List</dt><dd className="break-words">{listName}</dd>
              <dt className={foot}>Hidden at once</dt><dd>Every row and statement of this list, and of any other list this source's standing promotions were written under. <Unrecorded reason="The Worker does not send how many">Count not recorded</Unrecorded></dd>
              <dt className={foot}>Deleted</dt><dd>Nothing. Staged records and decisions stay.</dd>
              <dt className={foot}>To reverse it</dt><dd>A new terms review.</dd>
            </dl>
            <label className="grid gap-1 font-semibold">Reason, as members read it
              <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="source-import-withdraw-reason">
                <option value="">Choose a reason</option>
                {reasons.map((r) => <option key={r} value={r}>{codeWord(WITHDRAW_LABEL, r)}</option>)}
              </select>
            </label>
            <label className="grid gap-1 font-semibold"><span>Type <span className={mono}>{word}</span></span>
              <input className={`${inputCls} ${mono}`} value={typed} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setTyped(e.target.value)} data-testid="source-import-withdraw-typed" />
            </label>
          </>
        ) : (
          <Note ref={result} tone="ok" role="status" title={state.answer.written ? 'Withdrawn' : 'Already withdrawn. Nothing was written.'} testId="source-import-withdraw-result">
            <p>The list may no longer be shown. Nothing was deleted.</p>
            {Array.isArray(state.answer.other_lists) && state.answer.other_lists.length ? (
              <><p>These lists may no longer be shown either, because promotions of this source were written under them:</p>
                <ul>{state.answer.other_lists.map((name) => <li key={name} className="break-words">{name}</li>)}</ul></>
            ) : null}
          </Note>
        )}
        {state.failure ? <div ref={result} tabIndex={-1}><WriteFailure failure={state.failure} testId="source-import-withdraw-failure" again="Send it again: a source already withdrawn is not written twice." /></div> : null}
      </div>
    </Sheet>
  );
}
