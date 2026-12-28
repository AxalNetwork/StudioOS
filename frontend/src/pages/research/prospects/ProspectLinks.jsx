/**
 * D7857 (#7857) — the links a member added to a prospect. Each says it was added by the member and not
 * checked: the Worker stores the address and never opens it. Add and Remove are one request each under the
 * version on screen; a refused or unanswered one keeps what was typed.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { researchPartnershipProspectsApi } from '../../../lib/api/researchPartnershipProspects.js';
import { useLeaveGuard } from '../../../lib/leaveGuard.js';
import { shortDate } from '../researchHome.js';
import { LENGTHS, hostWords, safeHref } from './prospectsRead.js';
import { BTN, CARD, Field, H2, INPUT, LINK, SMALL, SaveAlert } from './prospectUi.jsx';
import { useSave } from './useSave.js';

export default function ProspectLinks({ prospect, onSaved, onNewer }) {
  const id = useId();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ url: '', label: '' });
  const s = useSave();
  const dirty = adding && Boolean(draft.url.trim() || draft.label.trim());
  useLeaveGuard(dirty);
  // Focus follows the form: into it when it opens, back to its button when it closes.
  const field = useRef(null);
  const opener = useRef(null);
  const wasAdding = useRef(false);
  useEffect(() => {
    if (adding) field.current?.focus?.(); else if (wasAdding.current) opener.current?.focus?.();
    wasAdding.current = adding;
  }, [adding]);
  const send = async (body, words) => {
    const next = await s.save(() => researchPartnershipProspectsApi.update(prospect.uid, { version: prospect.version, ...body }));
    if (next) onSaved(next, words);
    return next;
  };
  const add = async (e) => {
    e?.preventDefault?.();
    if (!draft.url.trim()) return;
    const link = { url: draft.url.trim(), ...(draft.label.trim() ? { label: draft.label.trim() } : {}) };
    if (await send({ links_add: [link] }, 'Link added.')) { setDraft({ url: '', label: '' }); setAdding(false); }
  };
  const set = (key) => (e) => { const { value } = e.target; setDraft((d) => ({ ...d, [key]: value })); };
  return (
    <section className={CARD} aria-label="Links you added" data-testid="prospect-links">
      <h2 className={H2}>Links you added</h2>
      <p className={`m-0 ${SMALL}`}>Added by you, not checked. StudioOS keeps the address and never opens it.</p>
      <SaveAlert failure={s.failure} testId="prospect-links-failure">
        {s.newer ? <button type="button" className={BTN} onClick={() => { onNewer(s.newer); s.clear(); }}>Reload</button> : null}
      </SaveAlert>
      {prospect.links.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {prospect.links.map((l) => {
            const href = safeHref(l.url);
            const name = l.label || hostWords(l.url);
            return (
              <li key={l.id} className="flex items-center justify-between gap-2 text-[13px] text-axal-ink dark:text-gray-100" data-testid={`prospect-link-${l.id}`}>
                <span className="min-w-0 break-words">{href ? <a className={LINK} href={href} target="_blank" rel="noreferrer nofollow">{name} <span aria-hidden="true">↗</span></a> : name}<span className={`block ${SMALL}`}>{hostWords(l.url)} · added by you {shortDate(l.added_on)}</span></span>
                <button type="button" className={BTN} disabled={s.busy} aria-label={`Remove ${name}`} onClick={() => send({ links_remove: [l.id] }, 'Link removed.')}>Remove</button>
              </li>
            );
          })}
        </ul>
      ) : <p className={`m-0 ${SMALL}`} data-testid="prospect-links-empty">You added no link.</p>}
      {adding ? (
        <form className="flex flex-col gap-3" onSubmit={add} noValidate data-testid="prospect-link-form">
          <Field id={`${id}-url`} label="Link"><input id={`${id}-url`} type="url" inputMode="url" ref={field} className={INPUT} readOnly={s.busy} maxLength={LENGTHS.state_basis_url} value={draft.url} onChange={set('url')} data-testid="prospect-link-url" /></Field>
          <Field id={`${id}-label`} label="Label" note={<span className={SMALL}>optional</span>}><input id={`${id}-label`} className={INPUT} readOnly={s.busy} maxLength={LENGTHS.link_label} value={draft.label} onChange={set('label')} data-testid="prospect-link-label" /></Field>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={BTN} disabled={!draft.url.trim()} aria-busy={s.busy || undefined} data-testid="prospect-link-save">{s.busy ? 'Saving…' : 'Add link'}</button>
            <button type="button" className={BTN} disabled={s.busy} onClick={() => { setAdding(false); setDraft({ url: '', label: '' }); s.clear(); }}>Cancel</button>
          </div>
        </form>
      ) : <button type="button" ref={opener} className={`${BTN} self-start`} onClick={() => setAdding(true)} data-testid="prospect-link-open">Add a link</button>}
    </section>
  );
}
