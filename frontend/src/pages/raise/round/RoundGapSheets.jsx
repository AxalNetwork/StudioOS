import { useRef, useState } from 'react';
import { api } from '../../../lib/api';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import Sheet from '../../../ui/Sheet.jsx';
import { BTN, BTN_GHOST, EYEBROW, FIELD, MUTED, useRead } from '../useoffunds/UseOfFundsParts';
import { ErrorLine, INK, WhyButton } from './RoundParts.jsx';
import { ABOUT_WORDS, count, dayText, doneBlock, keyKeeper, personName } from './roundReviewModel.js';

/** D10647 part 3 (#10647): the checklist's three dialogs: who owns a gap, one gap's evidence and state, and a new gap. */
const LABEL = `flex flex-col gap-1 text-[12.5px] font-bold ${INK}`;
const BODY = 'flex flex-col gap-3 px-5 py-4';
const NOT_SAVED = 'It was not saved: that could not reach StudioOS. Try again.';

/** One write, its error, and no second press while it runs. */
export function useSend() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (write, done) => {
    if (busy) return;
    setBusy(true); setError('');
    let out;
    try { out = await write(); } catch (e) { setError(userFacingRaiseError(e, { fallback: NOT_SAVED })); setBusy(false); return; }
    setBusy(false); done(out);
  };
  return { busy, error, setError, run };
}
export function Footer({ send, onClose, onGo, cta, children, testId, why = null }) {
  return (
    <div className="flex flex-col gap-2"><ErrorLine testId={`${testId}-error`}>{send.error}</ErrorLine>
      <div className="flex flex-wrap items-center justify-end gap-2 max-md:[&>button]:flex-1">{children}<button type="button" className={BTN_GHOST} onClick={onClose} disabled={send.busy}>Cancel</button>
        <WhyButton why={why} className={BTN} onClick={() => { if (!send.busy) onGo(); }} testId={testId}>{send.busy ? 'Saving…' : cta}</WhyButton></div></div>
  );
}

export function AssignSheet({ review, gap, onClose, onSaved }) {
  const { people, gaps } = review.latest;
  const [who, setWho] = useState(gap.assignee?.can_reach ? gap.assignee.user_id : null);
  const [due, setDue] = useState(gap.due_on || '');
  const send = useSend();
  const owns = (id) => gaps.items.filter((g) => g.assignee?.user_id === id && g.state !== 'done').length;
  const list = people.items || [];
  // Focus starts on the person who owns it now, else the first (RRV-08).
  const first = useRef(null), startsAt = useRef(Math.max(0, list.findIndex((p) => p.user_id === who))).current;
  const go = () => {
    const before = { assignee_user_id: gap.assignee?.can_reach ? gap.assignee.user_id : null, due_on: gap.due_on };
    const next = { assignee_user_id: who, due_on: due || null };
    send.run(() => review.client.updateGap(review.projectId, gap.uid, { ...next, expected_version: gap.version }), (out) => {
      const p = list.find((x) => x.user_id === who);
      onSaved(`${p ? `${personName(p)} owns ${gap.label}` : `${gap.label} has no owner`}${due ? `, due ${dayText(due)}` : ''}.`,
        { uid: gap.uid, patch: { assignee: p ? { ...p, can_reach: true } : null, due_on: due || null }, undo: { uid: gap.uid, body: before, version: out.version } });
    });
  };
  return (
    <Sheet title={`Owner for “${gap.label}”`} sub={`Holds up: ${gap.holds_up}`} onClose={onClose} width={480} phone="sheet" initialFocus={first} testId="rrv-assign"
      footer={<Footer send={send} onClose={onClose} onGo={go} cta="Assign" testId="rrv-assign-go" why={who === null && !gap.assignee?.can_reach ? 'Choose who owns it.' : null} />}>
      <div className={BODY}>
        <fieldset className="m-0 flex flex-col border-0 p-0"><legend className={EYEBROW}>People on this venture</legend>
          {list.map((p, i) => (
            <label key={p.user_id} className={`flex min-h-[44px] items-center gap-2.5 text-[13px] ${INK}`}><input ref={i === startsAt ? first : undefined} type="radio" name="rrv-owner" checked={who === p.user_id} onChange={() => setWho(p.user_id)} data-testid={`rrv-person-${p.user_id}`} />
              <span className="flex-1">{personName(p)}</span><span className={`text-[12px] ${MUTED}`}>owns {count(owns(p.user_id))} open</span></label>
          ))}
          {gap.assignee ? <label className={`flex min-h-[44px] items-center gap-2.5 text-[13px] ${INK}`}><input type="radio" name="rrv-owner" checked={who === null} onChange={() => setWho(null)} data-testid="rrv-person-none" />No owner</label> : null}
        </fieldset>
        <label className={LABEL}>Due date<input type="date" className={FIELD} value={due} onChange={(e) => setDue(e.target.value)} data-testid="rrv-due" /></label>
        <p className={`m-0 text-[12px] ${MUTED}`}>Only founders on this venture can open its round. No message is sent: the owner sees it on this page.</p>
      </div>
    </Sheet>
  );
}

/** The venture's data-room files, by the reference a gap stores. */
function useFiles(projectId, client) {
  return useRead(async () => { const p = await client.getProject(projectId); const room = await client.dataRoom(p.uid); return (room?.files || []).map((f) => ({ ref: `data_room_files:${f.id}`, name: f.name })); }, `rrv-files:${projectId}`);
}

export function GapSheet({ review, gap, onClose, onSaved, files: client = api }) {
  const [f, setF] = useState({ label: gap.label, holds_up: gap.holds_up, evidence_ref: gap.evidence?.ref || '', state: gap.state });
  const files = useFiles(review.projectId, client);
  const send = useSend();
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const known = files.data?.some((x) => x.ref === f.evidence_ref);
  const usable = f.evidence_ref && (known || (f.evidence_ref === gap.evidence?.ref && gap.evidence.state === 'attached')) ? f.evidence_ref : null;
  const why = doneBlock(gap, review.latest.instruments, usable);
  const go = (state) => {
    const body = { expected_version: gap.version };
    if (f.label.trim() !== gap.label) body.label = f.label.trim();
    if (f.holds_up.trim() !== gap.holds_up) body.holds_up = f.holds_up.trim();
    if ((f.evidence_ref || null) !== (gap.evidence?.ref || null)) body.evidence_ref = f.evidence_ref || null;
    if (state !== gap.state || state === 'done') body.state = state;
    send.run(() => review.client.updateGap(review.projectId, gap.uid, body), () => onSaved(state === 'done' ? `${f.label.trim()} is done.` : `${f.label.trim()} is saved.`, { uid: gap.uid, patch: { state } }));
  };
  return (
    <Sheet title={gap.label} sub={gap.carried ? 'Carried from the revision before.' : undefined} eyebrow="Readiness gap" onClose={onClose} width={520} phone="sheet" testId="rrv-gap"
      footer={(
        <Footer send={send} onClose={onClose} onGo={() => go(f.state)} cta="Save" testId="rrv-gap-save" why={!f.label.trim() || !f.holds_up.trim() ? 'Name the gap and what it holds up.' : f.state === 'done' && why ? 'Its evidence is gone. Attach a document, or reopen the gap.' : null}>
          {gap.state === 'done' ? <button type="button" className={BTN_GHOST} onClick={() => { if (!send.busy) go('open'); }} data-testid="rrv-gap-reopen">Reopen</button>
            : <WhyButton why={why} onClick={() => { if (!send.busy) go('done'); }} testId="rrv-gap-done">Mark done</WhyButton>}
        </Footer>
      )}>
      <div className={BODY}>
        <label className={LABEL}>Gap<input className={FIELD} maxLength={160} value={f.label} onChange={set('label')} data-testid="rrv-gap-label" /></label>
        <label className={LABEL}>What it holds up<input className={FIELD} maxLength={200} value={f.holds_up} onChange={set('holds_up')} data-testid="rrv-gap-holds" /></label>
        <label className={LABEL}>Evidence
          <select className={FIELD} value={f.evidence_ref} onChange={set('evidence_ref')} disabled={files.status !== 'ready'} data-testid="rrv-gap-evidence">
            <option value="">{files.status === 'loading' ? 'Reading the data room…' : 'None attached'}</option>
            {f.evidence_ref && !known ? <option value={f.evidence_ref}>{gap.evidence?.state === 'gone' ? 'The attached document, no longer in the data room' : 'The attached document'}</option> : null}
            {(files.data || []).map((x) => <option key={x.ref} value={x.ref}>{x.name}</option>)}
          </select></label>
        {files.status === 'unreadable' ? <p role="alert" className={`m-0 flex flex-wrap items-center gap-2 text-[12px] ${INK}`} data-testid="rrv-gap-files-unreadable">The data room could not be read, so no document can be chosen. <button type="button" className={BTN_GHOST} onClick={files.reload}>Retry</button></p> : null}
        {files.status === 'ready' && !files.data.length ? <p className={`m-0 text-[12px] ${MUTED}`}>The data room has no file yet. Add the document there first.</p> : null}
        {gap.state === 'done' ? null : (
          <fieldset className="m-0 flex flex-wrap gap-x-5 border-0 p-0"><legend className={EYEBROW}>State</legend>
            {[['open', 'Open'], ['in_progress', 'In progress']].map(([k, word]) => <label key={k} className={`flex min-h-[44px] items-center gap-2 text-[13px] ${INK}`}><input type="radio" name="rrv-gap-state" checked={f.state === k} onChange={() => setF((x) => ({ ...x, state: k }))} data-testid={`rrv-gap-${k}`} />{word}</label>)}
          </fieldset>
        )}
      </div>
    </Sheet>
  );
}

export function AddGapSheet({ review, onClose, onSaved }) {
  const { latest: r } = review;
  const [f, setF] = useState({ label: '', holds_up: '', about: 'other', instrument: '', term: '' });
  const send = useSend();
  const key = useRef(null);
  key.current ??= keyKeeper();
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value, ...(k === 'instrument' ? { term: '' } : {}) }));
  const items = r.instruments.items || [];
  const one = items.find((i) => i.instrument_uid === f.instrument);
  const about = f.about === 'instrument';
  const why = !f.label.trim() || !f.holds_up.trim() ? 'Name the gap and what it holds up.' : about && !(one && f.term) ? 'Choose the instrument and its term.' : null;
  const go = () => {
    const body = { label: f.label.trim(), holds_up: f.holds_up.trim(), about: f.about, ...(about ? { instrument_uid: f.instrument, term: f.term } : {}) };
    send.run(() => review.client.addGap(review.projectId, r.uid, { ...body, request_key: key.current(body) }), () => onSaved(`${body.label} is on the checklist. It has no owner yet.`));
  };
  return (
    <Sheet title="Add a gap" eyebrow={`Readiness for r${r.revision}`} onClose={onClose} width={520} phone="sheet" testId="rrv-add" footer={<Footer send={send} onClose={onClose} onGo={go} cta="Add it" testId="rrv-add-go" why={why} />}>
      <div className={BODY}>
        <label className={LABEL}>What is missing<input className={FIELD} maxLength={160} value={f.label} onChange={set('label')} data-testid="rrv-add-label" /></label>
        <label className={LABEL}>What it holds up<input className={FIELD} maxLength={200} value={f.holds_up} onChange={set('holds_up')} data-testid="rrv-add-holds" /></label>
        <label className={LABEL}>It is about<select className={FIELD} value={f.about} onChange={set('about')} data-testid="rrv-add-about">
          {ABOUT_WORDS.filter(([k]) => k !== 'instrument' || items.length).map(([k, word]) => <option key={k} value={k}>{word}</option>)}</select></label>
        {about ? (
          <div className="grid grid-cols-2 gap-2">
            <label className={LABEL}>Instrument<select className={FIELD} value={f.instrument} onChange={set('instrument')} data-testid="rrv-add-instrument"><option value="">Choose</option>{items.map((i) => <option key={i.instrument_uid} value={i.instrument_uid}>{i.name || 'Unnamed holder'}</option>)}</select></label>
            <label className={LABEL}>Term<select className={FIELD} value={f.term} onChange={set('term')} disabled={!one} data-testid="rrv-add-term"><option value="">Choose</option>{(one?.terms || []).map((t) => <option key={t.term} value={t.term}>{t.label}{t.state === 'recorded' ? '' : ' (missing)'}</option>)}</select></label>
          </div>
        ) : null}
        <p className={`m-0 text-[12px] ${MUTED}`}>When this part of the round changes in a later revision, the gap gives up its evidence and opens again.</p>
      </div>
    </Sheet>
  );
}
