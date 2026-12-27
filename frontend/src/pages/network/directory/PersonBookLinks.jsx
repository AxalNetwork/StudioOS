/**
 * D11297 (#11297): the viewer's own contacts linked to a directory person, in the Person Sheet's private area
 * (D7676 NPD-02 "In your book"). A link is made one contact at a time: find the contact, choose it, then confirm
 * that the two are the same person. Nothing is matched automatically, nobody is told, and neither record changes.
 * Reads and writes `/api/network/directory/book-links`, which answers only for the signed-in member.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { networkDirectoryApi } from '../../../lib/api/networkDirectory.js';
import { DataState } from '../../../ui/Honesty.jsx';
import { GHOST, INK, MUTED, PRIMARY } from './DirectorySearch.jsx';
import { BOOK_WORD, day, linkFailure } from './directoryModel.js';

const keyOf = (c) => `${c.book_kind}:${c.book_record_id}`;
const nameOf = (c) => c.name || 'Contact with no name';

export default function PersonBookLinks({ uid, name, api = networkDirectoryApi, onChanged }) {
  const inputId = useId();
  const [read, setRead] = useState({ state: 'loading', contacts: [], failure: null });
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const [found, setFound] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const [error, setError] = useState(null);
  const search = useRef(0);

  useEffect(() => {
    let live = true;
    setRead({ state: 'loading', contacts: [], failure: null });
    (async () => api.personLinks(uid))().then(
      (out) => { if (live) setRead({ state: 'ready', contacts: Array.isArray(out?.contacts) ? out.contacts : [], failure: null }); },
      (err) => { if (live) setRead({ state: 'failed', contacts: [], failure: linkFailure(err) }); },
    );
    return () => { live = false; };
  }, [uid, attempt, api]);

  const find = useCallback(async (q) => {
    const mine = ++search.current;
    setFound({ state: 'loading' }); setChosen(null); setError(null);
    try {
      const out = await api.bookContacts(q);
      if (mine === search.current) setFound({ state: 'ready', q, contacts: out?.contacts || [], total: Number(out?.total ?? 0) });
    } catch { if (mine === search.current) setFound({ state: 'failed', q }); }
  }, [api]);

  const close = () => { search.current += 1; setOpen(false); setFound(null); setChosen(null); setTerm(''); setError(null); };

  const change = async (run, done, after) => {
    setBusy(true); setError(null); setSaid('');
    try {
      await run();
      after?.();
      setSaid(done);
      setAttempt((n) => n + 1);
      onChanged?.();
    } catch (err) { setError(linkFailure(err, 'write').text); }
    finally { setBusy(false); }
  };

  const frame = (body) => (
    <section aria-label="In your book, private to you" data-person-links={read.state}
      className="flex flex-col gap-3 rounded-[12px] border-[1.5px] border-dashed border-violet-300 bg-violet-50/40 p-4 dark:border-violet-700 dark:bg-violet-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={`m-0 text-[14px] font-extrabold ${INK}`}>In your book</h3>
        <span className="text-[11px] font-bold uppercase tracking-[.06em] text-axal-violet dark:text-violet-300">Private to you</span>
      </div>
      {body}
      <p role="status" aria-live="polite" className={`m-0 text-[12px] ${INK}`}>{said}</p>
    </section>
  );

  if (read.state === 'loading') return frame(<DataState state="loading" size="block" />);
  if (read.state === 'failed') {
    return frame(read.failure.kind === 'refused'
      ? <DataState state="refused" size="block" claim={read.failure.text} data-links-refused="" />
      : <DataState state="unavailable" size="block" announce="always" claim={`${read.failure.text} It is not a claim that you have none.`} onRetry={() => setAttempt((n) => n + 1)} retryLabel="Read again" />);
  }

  return frame(<>
    {read.contacts.length ? (
      <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={`Your contacts linked to ${name}`}>
        {read.contacts.map((c) => (
          <li key={keyOf(c)} className="flex flex-wrap items-center justify-between gap-2" data-linked-contact={keyOf(c)}>
            <span className={`min-w-0 text-[12.5px] [overflow-wrap:anywhere] ${INK}`}>
              <b>{nameOf(c)}</b>{c.organization ? ` · ${c.organization}` : ''}
              <span className={`block text-[11.5px] ${MUTED}`}>{BOOK_WORD[c.book_kind]} · linked {day(c.linked_at) || 'on a date not recorded'}</span>
            </span>
            <button type="button" className={GHOST} disabled={busy} aria-label={`Remove link to ${nameOf(c)}`}
              onClick={() => change(() => api.unlinkContact(c), `Removed the link to ${nameOf(c)}. The contact stays in your book.`)}>Remove link</button>
          </li>
        ))}
      </ul>
    ) : <p className={`m-0 text-[12.5px] ${MUTED}`} data-no-links="">○ None of your contacts is linked to {name}.</p>}
    {!open ? (
      <div><button type="button" className={GHOST} disabled={busy} onClick={() => { setOpen(true); find(''); }}>Link a contact</button></div>
    ) : chosen ? (
      <div className="flex flex-col gap-2 rounded-[9px] bg-white p-3 dark:bg-gray-900" data-confirm-link="">
        <p className={`m-0 text-[12.5px] ${INK}`}>
          Is <b>{nameOf(chosen)}</b>{chosen.organization ? ` (${chosen.organization})` : ''} in your book the same person as <b>{name}</b>?
          Only you can see the link. Nobody is contacted, and neither record changes.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={PRIMARY} disabled={busy}
            onClick={() => change(() => api.linkContact(uid, chosen), `Linked ${nameOf(chosen)} to ${name}. Nobody was contacted.`, close)}>Yes, link them</button>
          <button type="button" className={GHOST} disabled={busy} onClick={() => { setChosen(null); setError(null); }}>Choose another contact</button>
        </div>
      </div>
    ) : (
      <div className="flex flex-col gap-2">
        <form role="search" className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); find(term.trim()); }}>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor={inputId} className={`text-[12px] font-bold ${INK}`}>Find a contact in your book</label>
            <input id={inputId} type="search" value={term} maxLength={100} onChange={(e) => setTerm(e.target.value)}
              className="min-h-[38px] w-full min-w-0 rounded-[9px] border border-axal-hairline bg-white px-3 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 max-md:min-h-[44px]" />
          </span>
          <button type="submit" className={GHOST}>Find</button>
          <button type="button" className={GHOST} onClick={close}>Cancel</button>
        </form>
        {found?.state === 'loading' ? <DataState state="loading" size="block" /> : null}
        {found?.state === 'failed' ? <DataState state="unavailable" size="block" announce="always" what="Your contacts" claim="It is not a claim that your book is empty." onRetry={() => find(found.q)} retryLabel="Search again" /> : null}
        {found?.state === 'ready' ? (<>
          <p role="status" className={`m-0 text-[12px] ${MUTED}`} data-found-total={found.total}>
            {found.total === 0 ? (found.q ? `No contact in your book matches “${found.q}”.` : 'Your book has no contacts yet.')
              : `${found.contacts.length.toLocaleString('en-US')} of ${found.total.toLocaleString('en-US')} ${found.total === 1 ? 'contact' : 'contacts'}${found.total > found.contacts.length ? '. Search to narrow the list.' : ''}`}
          </p>
          <ul className="m-0 flex list-none flex-col p-0" aria-label="Contacts in your book">
            {found.contacts.map((c) => (
              <li key={keyOf(c)} className="flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-800">
                <span className={`min-w-0 text-[12.5px] [overflow-wrap:anywhere] ${INK}`}>
                  <b>{nameOf(c)}</b>{c.organization ? ` · ${c.organization}` : ''}
                  <span className={`block text-[11.5px] ${MUTED}`}>{BOOK_WORD[c.book_kind]}{c.linked
                    ? ` · ${c.linked.uid === uid ? 'already linked here' : `linked to ${c.linked.name || 'someone no longer in the directory'}`}` : ''}</span>
                </span>
                {c.linked ? null : <button type="button" className={GHOST} aria-label={`Choose ${nameOf(c)}`} onClick={() => setChosen(c)}>Choose</button>}
              </li>
            ))}
          </ul>
        </>) : null}
      </div>
    )}
    {error ? <p role="alert" className="m-0 text-[12.5px] font-bold text-red-700 dark:text-red-400" data-link-failed="">{error}</p> : null}
  </>);
}
