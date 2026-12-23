// D6866 part 4 (#6866, D6158 DX17, DX18 and DX21): one of Eadwyn's drafts on the closing workspace, beside the record it is about.
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { closingDraftsApi } from '../../../lib/api/closingDrafts';
import { railProposalsApi } from '../../../lib/api/railProposals';
import { useRailOption } from '../../../ui/railCrumbs';
import { OWNER_DUE, draftFromList, draftTarget, ownerDueEdit, ownerDueView, runOutcome } from './closingDraftModel';

/**
 * EADWYN PROPOSES; THE MEMBER DECIDES. Nothing is written by a run. Accept or an
 * edit on an owner and due date writes the checklist item through its own route
 * (D5918). A kept summary or condition note stays with Eadwyn's drafts and
 * changes no closing record (owner, 10 December), and the card says so.
 *
 * Drawn only for the checklist's own writers: an Admin or the round's lead. The
 * Worker decides that again on every call. The option is named once, by the
 * caller's `data-rail-option`, which the rail parity tests read.
 */
const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-[7px] border px-3 text-[12px] font-semibold disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[32px]';
const GHOST = `${BTN} border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800`;
const SOLID = `${BTN} border-axal-violet-deep bg-axal-violet-deep text-white hover:bg-axal-violet dark:border-violet-500 dark:bg-violet-500 dark:hover:bg-violet-400`;
const FIELD = 'mt-1 w-full min-h-[44px] rounded-[7px] border border-axal-hairline bg-white px-2 py-1.5 text-[12.5px] font-normal dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 md:min-h-[34px]';

export default function ClosingDraft({ 'data-rail-option': option, label, run, sources, empty, dealId, itemUid, conditionUid, acceptBlocked = null, onSaved, ...rest }) {
  const { record } = draftTarget(option, { dealId, itemUid, conditionUid });
  const [draft, setDraft] = useState({ state: 'loading' });
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const blockedId = useId();
  // A late answer for another record, or after the card closed, is dropped.
  const live = useRef(0);
  const ownerDue = option === OWNER_DUE;
  useRailOption(busy === 'run' || draft.state === 'open' ? option : null, label);

  const load = useCallback(async () => {
    const mine = live.current;
    setDraft({ state: 'loading' });
    try {
      const r = await railProposalsApi.list({ option, record });
      if (mine === live.current) setDraft(draftFromList(r?.proposals, option));
    } catch { if (mine === live.current) setDraft({ state: 'unreadable' }); }
  }, [option, record]);
  useEffect(() => {
    live.current += 1;
    setForm(null); setNote(''); setBusy('');
    load();
    return () => { live.current += 1; };
  }, [load]);

  async function press(kind, work) {
    const mine = live.current;
    setBusy(kind); setNote('');
    try { await work(() => mine === live.current); }
    catch (e) {
      if (mine !== live.current) return;
      setNote(e?.message || 'That could not be saved. Nothing changed.');
      // Someone, or another tab, already decided it: show what stands now.
      if (e?.code === 'proposal_decided' || e?.code === 'not_open') { setForm(null); load(); }
    } finally { if (mine === live.current) setBusy(''); }
  }
  const doRun = () => press('run', async (current) => {
    const out = runOutcome(await closingDraftsApi.run(option, draftTarget(option, { dealId, itemUid, conditionUid }).ids));
    if (!current()) return;
    setForm(null);
    if (out.draft) setDraft(out.draft); else setNote(out.note);
  });
  const decide = (decision) => press(decision, async (current) => {
    const p = draft.payload;
    if (ownerDue) await closingDraftsApi.decideOwnerDue(draft.uid, decision, decision === 'edit' ? ownerDueEdit(p, form) : undefined);
    else await railProposalsApi.decide(draft.uid, decision, decision === 'edit' ? { ...p, text: form.text.trim() } : undefined);
    if (!current()) return;
    setForm(null);
    if (ownerDue && decision !== 'discard') onSaved?.();
    else await load();
  });
  const startEdit = () => setForm(ownerDue
    ? { owner: draft.payload.owner_name || draft.payload.owner_label || '', due: draft.payload.due_date || '' }
    : { text: draft.payload.text || '' });

  const open = draft.state === 'open';
  const view = ownerDue && open ? ownerDueView(draft.payload) : null;
  const blocked = open && acceptBlocked ? acceptBlocked : null;
  return (
    <section {...rest} data-rail-option={option} aria-label={label} data-testid={`closing-draft-${option.split(':')[1]}`}
      className="space-y-2 rounded-[10px] border border-violet-200 bg-violet-50/50 p-3 dark:border-violet-900 dark:bg-violet-950/20">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10.5px] font-extrabold uppercase tracking-wide text-violet-800 dark:text-violet-200"><i aria-hidden="true" className="not-italic">✦</i> Eadwyn · {label}</span>
        {open ? <span className="rounded-[4px] border border-violet-300 px-1.5 py-0.5 text-[10.5px] font-bold text-violet-800 dark:border-violet-700 dark:text-violet-200" data-testid="closing-draft-state">Draft · not saved</span> : null}
        {draft.state === 'kept' ? <span className="rounded-[4px] border border-gray-300 px-1.5 py-0.5 text-[10.5px] font-bold text-gray-700 dark:border-gray-700 dark:text-gray-300" data-testid="closing-draft-state">Kept{draft.at ? ` ${draft.at}` : ''}</span> : null}
      </div>

      {draft.state === 'loading' ? <p className="text-[12px] text-gray-600 dark:text-gray-400">Reading…</p> : null}
      {draft.state === 'unreadable' ? (
        <p className="text-[12.5px] text-red-700 dark:text-red-300" role="alert" data-testid="closing-draft-unavailable">
          Unavailable: your earlier drafts could not be read. That is not a claim that there is none.
          <button type="button" onClick={load} className="ml-1 inline-flex min-h-[44px] items-center underline md:min-h-0">Try again</button>
        </p>
      ) : null}
      {draft.state === 'none' ? <p className="text-[12.5px] text-gray-700 dark:text-gray-300">{empty}</p> : null}

      {view && !form ? (
        <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[12.5px] text-axal-ink dark:text-gray-200" data-testid="closing-draft-owner-due">
          <dt className="text-gray-600 dark:text-gray-400">Owner</dt><dd>{view.owner}</dd>
          <dt className="text-gray-600 dark:text-gray-400">Due</dt><dd className="font-mono">{view.due}</dd>
          {view.reason ? <><dt className="text-gray-600 dark:text-gray-400">Why</dt><dd>{view.reason}</dd></> : null}
        </dl>
      ) : null}
      {!ownerDue && !form && (open || draft.state === 'kept') ? <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-axal-ink dark:text-gray-200" data-testid="closing-draft-text">{draft.payload.text}</p> : null}
      {form && ownerDue ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-[11.5px] font-semibold">Owner<input className={FIELD} value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} data-testid="closing-draft-edit-owner" /></label>
          <label className="text-[11.5px] font-semibold">Due date<input type="date" className={FIELD} value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} data-testid="closing-draft-edit-due" /></label>
        </div>
      ) : null}
      {form && !ownerDue ? <textarea rows={5} className={FIELD} aria-label={`${label}, edit before keeping`} value={form.text} onChange={(e) => setForm({ text: e.target.value })} data-testid="closing-draft-edit-text" /> : null}

      <p className="text-[11px] text-gray-600 dark:text-gray-400">Sources: {sources}</p>
      {note ? <p className="text-[12px] text-gray-800 dark:text-gray-200" role="status" data-testid="closing-draft-note">{note}</p> : null}

      <div className="flex flex-wrap items-center gap-2">
        {open && !form ? <button type="button" className={SOLID} disabled={busy !== '' || !!blocked} aria-describedby={blocked ? blockedId : undefined} onClick={() => decide('accept')}>{busy === 'accept' ? 'Saving…' : 'Accept'}</button> : null}
        {open && !form ? <button type="button" className={GHOST} disabled={busy !== ''} onClick={startEdit}>Edit</button> : null}
        {form ? <button type="button" className={SOLID} disabled={busy !== '' || !!blocked || (!ownerDue && !form.text.trim())} aria-describedby={blocked ? blockedId : undefined} onClick={() => decide('edit')}>{busy === 'edit' ? 'Saving…' : 'Keep my edit'}</button> : null}
        {form ? <button type="button" className={GHOST} disabled={busy !== ''} onClick={() => setForm(null)}>Cancel</button> : null}
        {open ? <button type="button" className={GHOST} disabled={busy !== ''} onClick={() => decide('discard')}>{busy === 'discard' ? 'Discarding…' : 'Discard'}</button> : null}
        {!open && draft.state !== 'loading' ? <button type="button" className={GHOST} disabled={busy !== ''} onClick={doRun}>{busy === 'run' ? 'Eadwyn is reading…' : draft.state === 'kept' ? 'Draft again' : run}</button> : null}
        {blocked ? <span id={blockedId} className="basis-full text-[11.5px] text-amber-800 dark:text-amber-300" data-testid="closing-draft-blocked">{blocked}</span> : null}
      </div>
      <p className="text-[11px] text-gray-600 dark:text-gray-400">
        {ownerDue ? 'Eadwyn drafts. The item changes only when you accept.' : 'Eadwyn drafts. A draft you keep stays with Eadwyn’s drafts; nothing on this deal changes.'}
      </p>
    </section>
  );
}
