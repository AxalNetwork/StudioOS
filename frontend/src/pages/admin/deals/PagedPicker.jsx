// D5456 part 3 (#5456, ADP-02) — one server-searched, cursor-paged picker for a private deal preparation: the
// issuer project on /admin/deals/new and the proposed lead in Parties & authority. Every page past the first is
// reachable with "Show more"; the search runs on the server. Loading, no matches, refused and unavailable are four
// different answers, and a failed read is never shown as an empty list: it says so and offers Try again.
// D10167 (#10167): with `selectedIds` it picks several (checkboxes). The choice lives with the caller, so it stays as
// it is across pages, searches and a failed read; `canAdd` says when no more may be added.
import React, { useEffect, useRef, useState } from 'react';
import { DataState, Unreadable } from '../../../ui/Honesty.jsx';
import { button, control, quiet } from './preparationUi.jsx';

const SEARCH_DELAY_MS = 250;

/** Picker state from a sequence of page reads: pure, so the four answers are tested without a DOM. */
export function pickerView({ status, items, error, query, noun }) {
  if (status === 'loading' && !items.length) return { kind: 'loading', text: `Loading ${noun}…` };
  if (error && (error.status === 401 || error.status === 403)) return { kind: 'refused', text: `Your session cannot list ${noun}.` };
  if (error && !items.length) return { kind: 'unavailable', text: `The ${noun} could not be loaded.` };
  if (!items.length) return { kind: 'empty', text: query.trim() ? `No ${noun} match “${query.trim()}”.` : `No ${noun} are available.` };
  return { kind: 'ready', text: null };
}

export default function PagedPicker({ label, noun, name, load, selectedId, onSelect, describe, disabled, reloadKey = 0, onRefused,
  selectedIds, onToggle, canAdd = true }) {
  const many = Array.isArray(selectedIds);
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState('');
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const sequence = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setApplied(query), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // A new search, a retry or a refresh starts again from the first page.
  useEffect(() => {
    const mine = ++sequence.current;
    setStatus('loading');
    setError(null);
    setItems([]);
    setCursor(null);
    load({ q: applied.trim() || undefined }).then((page) => {
      if (mine !== sequence.current) return;
      if (!Array.isArray(page?.items)) throw new Error('Invalid picker page');
      setItems(page.items);
      setCursor(page.next_cursor || null);
      setStatus('ready');
    }).catch((failure) => {
      if (mine !== sequence.current) return;
      setError(failure);
      setStatus('ready');
      if (failure?.status === 401 || failure?.status === 403) onRefused?.();
    });
  }, [applied, attempt, reloadKey, load]);

  function more() {
    if (!cursor) return;
    const mine = ++sequence.current;
    setStatus('loading');
    setError(null);
    load({ q: applied.trim() || undefined, cursor }).then((page) => {
      if (mine !== sequence.current) return;
      if (!Array.isArray(page?.items)) throw new Error('Invalid picker page');
      setItems((previous) => [...previous, ...page.items.filter((item) => !previous.some((p) => p.id === item.id))]);
      setCursor(page.next_cursor || null);
      setStatus('ready');
    }).catch((failure) => {
      if (mine !== sequence.current) return;
      setError(failure);
      setStatus('ready');
    });
  }

  const view = pickerView({ status, items, error, query: applied, noun });
  return (
    <fieldset disabled={disabled} className="space-y-3" data-testid={`picker-${name}`}>
      <legend className="sr-only">{label}</legend>
      <label className="block text-sm font-semibold">Search {noun}
        <input className={control + ' mt-1'} value={query} onChange={(event) => setQuery(event.target.value)} data-testid={`picker-${name}-search`} />
      </label>
      {view.kind === 'loading' && <p role="status" className={quiet}>{view.text}</p>}
      {view.kind === 'refused' && <DataState state="refused" reason={view.text} />}
      {view.kind === 'unavailable' && <Unreadable what={`the ${noun}`} onRetry={() => setAttempt((n) => n + 1)} />}
      {view.kind === 'empty' && <p className={quiet} data-testid={`picker-${name}-empty`}>{view.text}</p>}
      {items.map((item) => {
        const chosen = many ? selectedIds.includes(item.id) : selectedId === item.id;
        return (
          <label className="flex min-h-11 items-center gap-3 text-sm" key={item.id}>
            {many
              ? <input name={`picker-${name}`} type="checkbox" checked={chosen} disabled={!chosen && !canAdd} onChange={(event) => onToggle(item, event.target.checked)} />
              : <input name={`picker-${name}`} type="radio" checked={chosen} onChange={() => onSelect(item)} />}
            <span>{describe(item)}</span>
          </label>
        );
      })}
      {error && items.length > 0 && <Unreadable what={`more ${noun}`} onRetry={more} />}
      {cursor && !error && <button type="button" className={button} disabled={status === 'loading'} onClick={more} data-testid={`picker-${name}-more`}>
        {status === 'loading' ? 'Loading…' : `Show more ${noun}`}
      </button>}
    </fieldset>
  );
}
