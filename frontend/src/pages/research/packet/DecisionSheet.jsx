/**
 * D10613 (#10613, canvas RST-37 and RST-41 step 3) — Return one item, and Decline. One sheet: a return also asks which
 * item. The page holds the write, so a send that fails keeps every word here.
 */
import React, { useId, useRef, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { FOCUS, INPUT, MUTED, PRIMARY, SECONDARY } from '../study/StudyParts.jsx';
import { ErrorLine, LABEL } from './PacketParts.jsx';
import { KIND_WORDS, REASON_MAX, itemName } from './packetRead.js';

const Star = () => <span className="text-red-700 dark:text-red-300" aria-hidden="true"> *</span>;

export default function DecisionSheet({ kind, packet, busy, failed, onSend, onClose }) {
  const id = useId();
  const returning = kind === 'return';
  const [item, setItem] = useState(null);
  const [reason, setReason] = useState('');
  const [next, setNext] = useState('');
  const [errors, setErrors] = useState({});
  const refs = { item: useRef(null), reason: useRef(null), next: useRef(null) };
  const chosen = packet.items.find((i) => i.key === item);
  const owner = packet.next_owners.find((p) => String(p.user_id) === next);

  /** A field's sentence goes once the field is changed. */
  const edit = (key, set) => (value) => { set(value); setErrors(({ [key]: _gone, ...rest }) => rest); };

  const send = () => {
    if (busy) return;
    const text = reason.trim();
    const wrong = { ...(returning && !chosen ? { item: 'Choose the item you are returning.' } : {}),
      ...(!text ? { reason: 'Write the reason.' } : text.length > REASON_MAX ? { reason: `Keep the reason under ${REASON_MAX.toLocaleString('en-US')} characters.` } : {}),
      ...(!owner ? { next: 'Choose who acts next.' } : {}) };
    setErrors(wrong);
    const first = ['item', 'reason', 'next'].find((k) => wrong[k]);
    if (first) { refs[first].current?.focus?.(); return; }
    onSend({ kind, ...(returning ? { item_key: item } : {}), reason: text, next_owner_user_id: Number(next) });
  };
  const label = busy ? 'Sending…' : returning ? `Return ${chosen ? itemName(chosen).slice(0, 40) : 'the item'}${owner ? ` to ${owner.name}` : ''}` : `Decline version ${packet.version.version}`;

  return (
    <Sheet title={returning ? 'Return one item' : `Decline version ${packet.version.version}`} eyebrow={`Version ${packet.version.version} · ${packet.version.title}`} width={480}
      onClose={busy ? () => {} : onClose} testId="packet-sheet" initialFocus={returning ? refs.item : refs.reason}
      footer={(
        <div className="flex flex-wrap justify-end gap-2 max-sm:flex-col-reverse">
          <button type="button" className={SECONDARY} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={`${PRIMARY} aria-disabled:opacity-50`} aria-disabled={busy ? 'true' : undefined} onClick={send} data-testid="packet-sheet-send">{label}</button>
        </div>
      )}>
      <div className="flex flex-col gap-4 px-5 py-4">
        <p className={MUTED}>{returning ? 'The rest of the packet keeps its place. The producer corrects this item and freezes a new version for you.' : 'The producer can reopen the packet later. This decision stays in its record.'}</p>
        {returning ? (
          <fieldset className="flex flex-col" aria-describedby={errors.item ? `${id}-item` : undefined}>
            <legend className={`mb-1 ${LABEL}`}>Which item<Star /></legend>
            {packet.items.map((i, n) => (
              <label key={i.key} className="flex min-h-[44px] items-center gap-2.5 py-1 text-[13px] text-axal-ink dark:text-gray-100">
                <input type="radio" name={`${id}-item`} checked={item === i.key} onChange={() => edit('item', setItem)(i.key)} ref={n === 0 ? refs.item : undefined} className={`h-4 w-4 shrink-0 accent-violet-700 ${FOCUS}`} data-testid={`packet-item-${i.key}`} />
                <span className="min-w-0 break-words"><b>{itemName(i)}</b><span className={`block ${MUTED}`}>{KIND_WORDS[i.kind]}{i.gap ? ` · ${i.gap}` : ''}</span></span>
              </label>
            ))}
            {errors.item ? <ErrorLine id={`${id}-item`}>{errors.item}</ErrorLine> : null}
          </fieldset>
        ) : null}
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-reason`} className={LABEL}>Reason<Star /></label>
          <textarea id={`${id}-reason`} ref={refs.reason} rows={4} required className={INPUT} value={reason} onChange={(e) => edit('reason', setReason)(e.target.value)} aria-invalid={errors.reason ? 'true' : undefined}
            aria-describedby={`${id}-reason-note${errors.reason ? ` ${id}-reason-e` : ''}`} data-testid="packet-reason" />
          <span id={`${id}-reason-note`} className={MUTED}>Kept with this decision. The recipient does not see it.</span>
          {errors.reason ? <ErrorLine id={`${id}-reason-e`}>{errors.reason}</ErrorLine> : null}
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-next`} className={LABEL}>Next owner<Star /></label>
          <select id={`${id}-next`} ref={refs.next} required className={`${INPUT} min-h-[44px]`} value={next} onChange={(e) => edit('next', setNext)(e.target.value)} aria-invalid={errors.next ? 'true' : undefined}
            aria-describedby={errors.next ? `${id}-next-e` : undefined} data-testid="packet-next-owner">
            <option value="">Choose a person</option>
            {packet.next_owners.map((p, n) => <option key={p.user_id} value={String(p.user_id)}>{p.name}{n === 0 ? ' · producer' : ''}</option>)}
          </select>
          {errors.next ? <ErrorLine id={`${id}-next-e`}>{errors.next}</ErrorLine> : null}
        </div>
        <p className={MUTED}>Fields marked * are required.</p>
        {failed}
      </div>
    </Sheet>
  );
}
