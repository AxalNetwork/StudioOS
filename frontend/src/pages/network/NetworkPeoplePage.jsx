/**
 * D9025 (#9025): Network › People, the shared directory of people (D7676, NPD-01, NPD-02, NPD-09, NPD-13,
 * NPD-14), drawn inside the Network workspace shell as its fifth link (owner answer A on #7675, Q1).
 *
 * WHAT IT READS. `GET /api/network/directory/entries?kind=person` for one page of 50 and the true total
 * under the same search; the sheet reads `/entries/:uid` and the viewer's own overlay and links. My relationships
 * (D11297, NPD-01B) reads `/book-links`: the people the viewer linked a contact to, with that read's own total.
 * Team relationships needs a sharing rule that does not exist, so it draws as not available, never as a count.
 * While people publication is held (#7739), the true answer is an empty directory and the page says so.
 *
 * THE ADDRESS. `/network/people?scope=mine&q=…&c=…` is the list (no `scope` is everyone discoverable); `/network/people/:uid?q=…&c=…` is the same list with
 * a person's sheet open, so a copied link, Back and a reload all land on the same thing. Closing the sheet
 * returns to the list's address, and the shared `Sheet` returns focus to the row link that opened it (the
 * list stays mounted under the sheet, so the link is still there).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { DataState } from '../../ui/Honesty.jsx';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth.js';
import {
  CARD, DirectoryPager, DirectorySearchForm, DirectoryTotal, GHOST, INK, LaterPageFailed, MUTED,
} from './directory/DirectorySearch.jsx';
import PersonSheet from './directory/PersonSheet.jsx';
import { day, focusLine, followUpLine, linkFailure, readListState, readScope, writeScopedState } from './directory/directoryModel.js';
import { useDirectoryPage } from './directory/useDirectoryPage.js';
import { orgPath } from './directory/orgModel.js';
import { networkDirectoryApi } from '../../lib/api/networkDirectory.js';

const NOUN = ['person', 'people'];
const MINE_NOUN = ['person you linked', 'people you linked'];

const countWord = (read) => (read.state === 'ready' ? read.total.toLocaleString('en-US') : read.state === 'error' ? 'Unavailable' : 'Counting…');

function ScopeButtons({ scope, counts, onScope }) {
  const base = 'inline-flex min-h-[36px] items-center gap-1.5 rounded-[9px] border px-3 text-[12.5px] font-bold max-md:min-h-[44px]';
  const on = 'border-axal-violet bg-violet-50 text-axal-violet dark:border-violet-400 dark:bg-violet-950/40 dark:text-violet-200';
  const off = 'border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
  return (
    <div className="flex flex-col gap-1">
      <div role="group" aria-label="Whose people" className="flex flex-wrap gap-2">
        {[['all', 'Discoverable people'], ['mine', 'My relationships']].map(([key, label]) => (
          <button key={key} type="button" aria-pressed={scope === key ? 'true' : 'false'} onClick={() => { if (scope !== key) onScope(key); }}
            className={`${base} ${scope === key ? on : off}`}>{label} <span className="font-mono">{countWord(counts[key])}</span></button>
        ))}
        <button type="button" aria-pressed="false" disabled aria-describedby="people-scope-note"
          className={`${base} cursor-not-allowed border-axal-hairline bg-white text-axal-faint dark:border-gray-700 dark:bg-gray-900 dark:text-gray-500`}>Team relationships</button>
      </div>
      <span id="people-scope-note" className={`text-[11.5px] ${MUTED}`}>Team relationships are not available yet, so they are not counted here.</span>
    </div>
  );
}

/** The other scope's total under the same search, for its button. A failed count is Unavailable, never 0. */
function useScopeCount(api, scope, q, version) {
  const [count, setCount] = useState({ state: 'loading', total: null });
  useEffect(() => {
    let live = true;
    setCount({ state: 'loading', total: null });
    (async () => (scope === 'mine' ? api.relationships({ q, limit: 1 }) : api.entries({ kind: 'person', q, limit: 1 })))().then((out) => {
      const total = out?.total;
      if (live) setCount(Number.isFinite(total) ? { state: 'ready', total } : { state: 'error', total: null });
    }, () => { if (live) setCount({ state: 'error', total: null }); });
    return () => { live = false; };
  }, [api, scope, q, version]);
  return count;
}

const contactLine = (c) => [c.name || 'Contact with no name', c.organization].filter(Boolean).join(' · ');

/** The viewer's links whose person the directory no longer shows: named by their own contact only, and removable. */
function UnavailableLinks({ unavailable, onRemove, failed }) {
  if (!unavailable?.total) return null;
  const more = unavailable.total - unavailable.contacts.length;
  return (
    <section aria-label="Links to people no longer in the directory" className="flex flex-col gap-2 rounded-[9px] bg-axal-ground p-3 dark:bg-gray-800/60" data-unavailable-links={unavailable.total}>
      <p className={`m-0 text-[12.5px] ${INK}`}><b>{unavailable.total === 1 ? '1 of your contacts is' : `${unavailable.total.toLocaleString('en-US')} of your contacts are`} linked to someone the directory no longer shows.</b> They are not in the count above.</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {unavailable.contacts.map((c) => (
          <li key={`${c.book_kind}:${c.book_record_id}`} className="flex flex-wrap items-center justify-between gap-2">
            <span className={`min-w-0 text-[12.5px] [overflow-wrap:anywhere] ${INK}`}>{contactLine(c)}</span>
            <button type="button" className={GHOST} aria-label={`Remove link from ${c.name || 'this contact'}`} onClick={() => onRemove(c)}>Remove link</button>
          </li>
        ))}
      </ul>
      {more > 0 ? <p className={`m-0 text-[11.5px] ${MUTED}`}>{more.toLocaleString('en-US')} more appear as you remove these.</p> : null}
      {failed ? <p role="alert" className="m-0 text-[12.5px] font-bold text-red-700 dark:text-red-400">{failed}</p> : null}
    </section>
  );
}

function SourceCell({ entry }) {
  return (
    <span className="flex flex-col">
      <span>{entry.source?.name || 'Source not recorded'}</span>
      {entry.source?.observed_at ? <span className={`font-mono text-[11px] ${MUTED}`}>observed {day(entry.source.observed_at)}</span> : null}
    </span>
  );
}

export default function NetworkPeoplePage({ api = networkDirectoryApi }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { uid } = useParams();
  const phone = usePhoneWidth();
  const { q, stack } = useMemo(() => readListState(location.search), [location.search]);
  const scope = useMemo(() => readScope(location.search), [location.search]);
  const mine = scope === 'mine';
  // One page reader for both scopes; `mine` is the reader's key, so switching scope never shows the other's rows.
  const reader = useMemo(() => ({ entries: async (p) => (p.kind === 'mine' ? api.relationships(p) : api.entries(p)) }), [api]);
  const read = useDirectoryPage({ kind: mine ? 'mine' : 'person', q, stack, api: reader });
  const [version, setVersion] = useState(0);
  const other = useScopeCount(api, mine ? 'all' : 'mine', q, version);
  const { retry } = read;
  const linksChanged = useCallback(() => { setVersion((n) => n + 1); if (mine) retry(); }, [mine, retry]);
  const [removeFailed, setRemoveFailed] = useState(null);
  const removeLink = useCallback(async (contact) => {
    setRemoveFailed(null);
    try { await api.unlinkContact(contact); linksChanged(); } catch (err) { setRemoveFailed(linkFailure(err, 'write').text); }
  }, [api, linksChanged]);

  const go = useCallback((next) => navigate(`/network/people${writeScopedState({ scope, ...next })}`), [navigate, scope]);
  const listHref = `/network/people${writeScopedState({ scope, q, stack })}`;
  const personHref = (id) => `/network/people/${encodeURIComponent(id)}${writeScopedState({ scope, q, stack })}`;

  const closeSheet = useCallback(() => navigate(listHref), [navigate, listHref]);
  const shownStack = read.laterFailed ? (read.shownStack || stack.slice(0, read.page - 1)) : stack;

  const rows = read.rows;
  let results;
  if (read.state === 'loading') {
    results = <DataState state="loading" size="block" />;
  } else if (read.state === 'error') {
    results = (
      <DataState state="unavailable" size="block" announce="always" what={mine ? 'My relationships' : 'People'}
        claim={mine ? 'It is not a claim that you have linked nobody.' : 'It is not a claim that the directory is empty.'} onRetry={read.retry} retryLabel="Try again" data-people-unreadable="" />
    );
  } else if (!rows.length) {
    results = q ? (
      <DataState state="none" size="block" data-people-no-match=""
        action={<button type="button" className="text-[12.5px] font-bold text-axal-violet hover:underline dark:text-violet-300" onClick={() => go({ q: '', stack: [] })}>Clear search</button>}>
        ○ 0 people match “{q}” among the people {mine ? 'you linked' : 'you can see'}. Check the spelling or try part of the name.
      </DataState>
    ) : mine ? (
      <DataState state="none" size="block" data-mine-empty="">
        ○ You have not linked anyone yet. Open a person under Discoverable people and choose Link a contact.
      </DataState>
    ) : (
      <DataState state="none" size="block" data-people-empty="">
        ○ No people yet. Nobody has been published to the shared directory.
      </DataState>
    );
  } else if (phone) {
    results = (
      <ul className="m-0 flex list-none flex-col p-0" aria-label="People">
        {rows.map((e) => (
          <li key={e.uid} className="border-t border-axal-hairline first:border-t-0 dark:border-gray-800">
            <Link to={personHref(e.uid)} data-person-uid={e.uid}
              className="flex min-h-[44px] flex-col gap-0.5 py-3 [overflow-wrap:anywhere]">
              <h2 className={`m-0 text-[14px] font-bold ${INK}`}>{e.name}</h2>
              {mine ? e.contacts.map((c) => (
                <span key={`${c.book_kind}:${c.book_record_id}`} className={`text-[12px] ${MUTED}`}>In your book: {contactLine(c)}. Follow-ups: {followUpLine(c)}. Last activity: {day(c.last_activity_at) || 'not recorded'}.</span>
              )) : (<>
                <span className={`text-[12px] ${MUTED}`}>{[e.geography || 'Geography not recorded', focusLine(e) || 'Focus not recorded'].join(' · ')}</span>
                <span className={`text-[11.5px] ${MUTED}`}>{e.source?.name || 'Source not recorded'}</span>
              </>)}
            </Link>
          </li>
        ))}
      </ul>
    );
  } else if (mine) {
    results = (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <caption className="sr-only">{`My relationships${q ? ` matching “${q}”` : ''}. ${read.total} results, page ${read.page}.`}</caption>
          <thead><tr className={`text-[11px] uppercase tracking-[.04em] ${MUTED}`}>
            <th scope="col" className="py-2 pr-3 font-bold">Directory person</th>
            <th scope="col" className="py-2 pr-3 font-bold">In your book</th>
            <th scope="col" className="py-2 pr-3 font-bold">Last activity</th>
            <th scope="col" className="py-2 font-bold">Open follow-ups</th>
          </tr></thead>
          <tbody>{rows.flatMap((e) => e.contacts.map((c, i) => (
            <tr key={`${e.uid}:${c.book_kind}:${c.book_record_id}`} className={`align-top ${i ? '' : 'border-t border-axal-hairline dark:border-gray-800'} ${e.uid === uid ? 'bg-violet-50/60 dark:bg-violet-950/30' : ''}`}>
              {i ? null : (
                <th scope="rowgroup" rowSpan={e.contacts.length} className="py-2.5 pr-3 font-normal">
                  <Link to={personHref(e.uid)} data-person-uid={e.uid} className="font-bold text-axal-ink hover:text-axal-violet hover:underline dark:text-gray-100 dark:hover:text-violet-300">{e.name}</Link>
                </th>
              )}
              <td className={`py-2.5 pr-3 ${INK}`}>{contactLine(c)}</td>
              <td className={`py-2.5 pr-3 font-mono ${INK}`}>{day(c.last_activity_at) || <DataState state="not_recorded" />}</td>
              <td className={`py-2.5 ${INK}`}>{followUpLine(c)}</td>
            </tr>
          )))}</tbody>
        </table>
      </div>
    );
  } else {
    results = (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <caption className="sr-only">{`People${q ? ` matching “${q}”` : ''}. ${read.total} results, page ${read.page}.`}</caption>
          <thead><tr className={`text-[11px] uppercase tracking-[.04em] ${MUTED}`}>
            <th scope="col" className="py-2 pr-3 font-bold">Person</th>
            <th scope="col" className="py-2 pr-3 font-bold">Geography</th>
            <th scope="col" className="py-2 pr-3 font-bold">Focus · stage</th>
            <th scope="col" className="py-2 font-bold">Profile source</th>
          </tr></thead>
          <tbody>{rows.map((e) => (
            <tr key={e.uid} className={`border-t border-axal-hairline align-top dark:border-gray-800 ${e.uid === uid ? 'bg-violet-50/60 dark:bg-violet-950/30' : ''}`}>
              <td className="py-2.5 pr-3">
                <Link to={personHref(e.uid)} data-person-uid={e.uid} className="font-bold text-axal-ink hover:text-axal-violet hover:underline dark:text-gray-100 dark:hover:text-violet-300">{e.name}</Link>
              </td>
              <td className={`py-2.5 pr-3 ${INK}`}>{e.geography || <DataState state="not_recorded" />}</td>
              <td className={`py-2.5 pr-3 ${INK}`}>{focusLine(e) || <DataState state="not_recorded" />}</td>
              <td className={`py-2.5 ${INK}`}><SourceCell entry={e} /></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-network-people="">
      <section className={`${CARD} flex flex-col gap-3`} aria-labelledby="people-find">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="people-find" className={`m-0 text-[16px] font-extrabold ${INK}`}>Find people</h2>
            <p className={`m-0 mt-0.5 text-[12px] ${MUTED}`}>Counts are for people you are allowed to see. Opening someone never makes them your relationship.</p>
          </div>
        </div>
        <ScopeButtons scope={scope} counts={mine ? { mine: read, all: other } : { all: read, mine: other }}
          onScope={(next) => navigate(`/network/people${writeScopedState({ scope: next, q })}`)} />
        <DirectorySearchForm q={q} onSearch={(term) => go({ q: term, stack: [] })} label="Search people by name" placeholder="Search people by name" />
        <DirectoryTotal state={read.state} total={read.total} q={q} noun={mine ? MINE_NOUN : NOUN} />
        {results}
        {mine && read.state === 'ready' ? <UnavailableLinks unavailable={read.answer?.unavailable} onRemove={removeLink} failed={removeFailed} /> : null}
        {read.laterFailed ? <LaterPageFailed page={read.laterFailed} shown={rows.length} onRetry={read.retry} /> : null}
        {read.state === 'ready' && rows.length ? (
          <DirectoryPager page={read.page} shown={rows.length} total={read.total} hasNext={!!read.next && !read.laterFailed}
            onPrev={() => go({ q, stack: shownStack.slice(0, -1) })}
            onNext={() => go({ q, stack: [...shownStack, read.next] })} />
        ) : null}
        <p className={`m-0 text-[11.5px] ${MUTED}`}>{mine
          ? 'My relationships lists the people you linked to a contact in your own book. Saving someone does not add them here. Only you can see this list.'
          : 'The shared directory lists published profiles from named sources. A listing is not a relationship, and nobody is contacted when you open, save or note someone.'}</p>
      </section>
      {uid ? <PersonSheet uid={uid} onClose={closeSheet} api={api} orgHref={(orgUid) => orgPath(orgUid)} onLinksChanged={linksChanged} /> : null}
    </div>
  );
}
