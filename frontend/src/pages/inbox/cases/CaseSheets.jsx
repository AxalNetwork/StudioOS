/**
 * D10633 (#10633, canvas NRD-02) — Return with a reason, and Reassign to another person. The page holds the write and
 * the reason as it is typed, so a send that fails, or one that a newer revision refused, keeps the words.
 */
import React, { useId, useRef, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { INPUT, MUTED, PRIMARY, SECONDARY } from '../../research/study/StudyParts.jsx';
import { NOUN, REASON_MAX } from './caseRead.js';

export const LABEL = 'text-[12.5px] font-bold text-axal-ink dark:text-gray-100';
export const FieldError = ({ id, children }) => (children ? <p role="alert" id={id} className="text-[12.5px] font-semibold text-red-700 dark:text-red-300">{children}</p> : null);

export function SheetFooter({ busy, onClose, onSend, children, testid }) {
  return (
    <div className="flex flex-wrap justify-end gap-2 max-sm:flex-col-reverse">
      <button type="button" className={SECONDARY} onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className={`${PRIMARY} aria-disabled:opacity-50`} aria-disabled={busy ? 'true' : undefined} onClick={onSend} data-testid={testid}>{busy ? 'Sending…' : children}</button>
    </div>
  );
}

export function ReturnSheet({ c, busy, failed, draft = '', onDraft, onSend, onClose }) {
  const id = useId();
  const field = useRef(null);
  const [reason, setReason] = useState(draft);
  const [error, setError] = useState(null);
  const send = () => {
    if (busy) return;
    const text = reason.trim();
    const wrong = !text ? 'Write the reason.' : text.length > REASON_MAX ? `Keep the reason under ${REASON_MAX.toLocaleString('en-US')} characters.` : null;
    setError(wrong);
    if (wrong) { field.current?.focus?.(); return; }
    onSend(text);
  };
  return (
    <Sheet title={`Return revision ${c.revision}`} eyebrow={c.title} width={480} testId="case-return-sheet" initialFocus={field} onClose={busy ? () => {} : onClose}
      footer={<SheetFooter busy={busy} onClose={onClose} onSend={send} testid="case-return-send">Return to {c.sender_name || 'the sender'}</SheetFooter>}>
      <div className="flex flex-col gap-4 px-5 py-4">
        <p className={MUTED}>The {NOUN[c.kind]} goes back to {c.sender_name || 'the sender'} with your reason. Nothing else about it changes.</p>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-r`} className={LABEL}>Reason (required)</label>
          <textarea id={`${id}-r`} ref={field} rows={5} required className={INPUT} value={reason} onChange={(e) => { setReason(e.target.value); onDraft?.(e.target.value); setError(null); }}
            aria-invalid={error ? 'true' : undefined} aria-describedby={`${id}-n${error ? ` ${id}-e` : ''}`} data-testid="case-reason" />
          <span id={`${id}-n`} className={MUTED}>{c.sender_name || 'The sender'} reads it with your decision.</span>
          <FieldError id={`${id}-e`}>{error}</FieldError>
        </div>
        {failed}
      </div>
    </Sheet>
  );
}

export function ReassignSheet({ c, busy, failed, onSend, onClose }) {
  const id = useId();
  const field = useRef(null);
  const [to, setTo] = useState('');
  const [error, setError] = useState(null);
  const person = c.reassign_to.find((p) => String(p.user_id) === to);
  const send = () => {
    if (busy) return;
    if (!person) { setError('Choose a person.'); field.current?.focus?.(); return; }
    onSend(person);
  };
  return (
    <Sheet title="Reassign this case" eyebrow={c.title} width={480} testId="case-reassign-sheet" initialFocus={field} onClose={busy ? () => {} : onClose}
      footer={<SheetFooter busy={busy} onClose={onClose} onSend={send} testid="case-reassign-send">Reassign{person ? ` to ${person.name}` : ''}</SheetFooter>}>
      <div className="flex flex-col gap-4 px-5 py-4">
        <p className={MUTED}>{c.as === 'reviewer' ? 'The case moves to them. Your notification then stops offering actions.' : `The case moves to them, and ${c.reviewer_name || 'the reviewer'} can no longer act on it.`}</p>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-p`} className={LABEL}>New reviewer (required)</label>
          <select id={`${id}-p`} ref={field} required className={`${INPUT} min-h-[44px]`} value={to} onChange={(e) => { setTo(e.target.value); setError(null); }}
            aria-invalid={error ? 'true' : undefined} aria-describedby={error ? `${id}-e` : `${id}-n`} data-testid="case-reassign-to">
            <option value="">Choose a person</option>
            {c.reassign_to.map((p) => <option key={p.user_id} value={String(p.user_id)}>{p.name}</option>)}
          </select>
          <span id={`${id}-n`} className={MUTED}>Only people on {c.venture.name || 'this venture'} who may see this case are listed.</span>
          <FieldError id={`${id}-e`}>{error}</FieldError>
        </div>
        {failed}
      </div>
    </Sheet>
  );
}
