import { useCallback, useEffect, useState } from 'react';
import { api, articles, eventsPublic, circlesPublic, jobsPublic } from './api';
import { reportError } from './log';

/**
 * The public Network section's live reads (D679, #1553): the
 * Resources hub (`pages/site/ResourcesPage.jsx`), Articles and the Directory.
 *
 * Nothing here is content. Every list is a read the section's own pages
 * already make. D7011 (#7011): the hub and the Directory draw no figures.
 *
 * D6992 (#6992): a read that FAILS is not an empty list. Each live read is in
 * one of four states — `loading`, `loaded` (rows), `empty` (the read answered
 * with none) and `unavailable` (the read failed) — and a page draws the empty
 * sentence only for `empty`. `unavailable` draws "Unavailable. We could not
 * load this list." with Try again (`components/site/ListStates.jsx`). Before #6992 the hook
 * caught a failure into `[]`, so a failed read said "No open roles right now."
 */

export const words = (s) => String(s || '').replace(/_/g, ' ');

/** The four states of a live read (D6992). */
export const READ_STATES = Object.freeze(['loading', 'loaded', 'empty', 'unavailable']);

const LOADING = Object.freeze({ state: 'loading', items: null });

/** A list's state once its read has answered: `loaded` with rows, `empty` with none. */
export function listState(list) {
  return Array.isArray(list) && list.length > 0 ? 'loaded' : 'empty';
}

/**
 * Any list value as a read: `{ state, items, retry? }`. A read passes through;
 * null or undefined is still loading; an array is its rows (`loaded` or
 * `empty`). Anything else is not a list the page can draw, so it is
 * `unavailable`, never an empty list.
 */
export function listRead(value) {
  if (value == null) return LOADING;
  if (Array.isArray(value)) return { state: listState(value), items: value };
  if (typeof value === 'object' && READ_STATES.includes(value.state)) return value;
  return { state: 'unavailable', items: null };
}

/**
 * A live list as a read (D6992): `{ state, items, retry }`. `loading` first,
 * then `loaded` with its rows, `empty` when the read answered none, or
 * `unavailable` (items null) when it failed or answered something that is not
 * a list. A failure is reported, and `retry` reads again.
 */
export function useLiveList(load) {
  const [read, setRead] = useState(LOADING);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(load)
      .then((list) => {
        if (!Array.isArray(list)) throw new Error('the read answered no list');
        if (alive) setRead({ state: listState(list), items: list });
      })
      .catch((e) => {
        if (!alive) return;
        reportError('site-resources:list', e);
        setRead({ state: 'unavailable', items: null });
      });
    return () => { alive = false; };
  }, [load, attempt]);
  const retry = useCallback(() => {
    setRead(LOADING);
    setAttempt((a) => a + 1);
  }, []);
  return { ...read, retry };
}

/** How many rows each hub block shows (the canvas's `hub` slices). */
export const HUB_LIMITS = { members: 5, events: 4, articles: 3, circles: 3, jobs: 4 };

const rows = (r, key) => (Array.isArray(r?.[key]) ? r[key] : []);

/**
 * The hub's five reads. Each is the read its section's page makes:
 * the Directory's `publicListPartners`, Events' `eventsPublic.list`, Articles'
 * `articles.list`, Circles' `circlesPublic.list` and Jobs' `jobsPublic.list`.
 */
export const HUB_LOADERS = {
  members: () => api.publicListPartners({}).then((r) => rows(r, 'partners').slice(0, HUB_LIMITS.members)),
  events: () => eventsPublic.list({ limit: HUB_LIMITS.events }).then((r) => rows(r, 'events').slice(0, HUB_LIMITS.events)),
  articles: () => articles.list({ limit: HUB_LIMITS.articles }).then((r) => rows(r, 'items').slice(0, HUB_LIMITS.articles)),
  circles: () => circlesPublic.list().then((r) => rows(r, 'circles').slice(0, HUB_LIMITS.circles)),
  jobs: () => jobsPublic.list({ limit: HUB_LIMITS.jobs }).then((r) => rows(r, 'jobs').slice(0, HUB_LIMITS.jobs)),
  /** The article taxonomy, to name each article's sector as Articles does. */
  sectors: () => articles.sectors().then((r) => rows(r, 'sectors')),
};

/**
 * What a listing is filed under: the first part of its specialization, which
 * the partner writes as free text ("Legal · company formation" is "Legal").
 * Null when none is recorded.
 */
export function specializationOf(p) {
  const first = String(p?.headline || '').split(/[·,/;|]/)[0].trim().toLowerCase();
  return first || null;
}

/** At most this many pills: they are a shortcut, and search reaches every listing. */
export const MAX_SPECIALIZATION_PILLS = 8;

/**
 * The Directory's pills: All, then the specializations the loaded rows carry,
 * most common first. Just All when a pill would narrow nothing.
 */
export function specializationOptions(list) {
  const seen = new Map();
  const listings = list || [];
  for (const p of listings) {
    const key = specializationOf(p);
    if (!key) continue;
    const hit = seen.get(key) || { n: 0, label: key.charAt(0).toUpperCase() + String(p.headline).trim().slice(1, key.length) };
    seen.set(key, { ...hit, n: hit.n + 1 });
  }
  const pills = [...seen].filter(([, v]) => v.n < listings.length)
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, MAX_SPECIALIZATION_PILLS)
    .map(([value, v]) => ({ value, label: v.label }));
  return [{ value: '', label: 'All' }, ...pills];
}

/** The article filter pills: All, then the live sector taxonomy. */
export function articleFilterOptions(sectors) {
  const list = Array.isArray(sectors) ? sectors.filter((s) => s && s.key) : [];
  return [{ value: '', label: 'All' }, ...list.map((s) => ({ value: s.key, label: s.label || words(s.key) }))];
}

/** An article's category: its sector's label in the live taxonomy, or the key in words. */
export function sectorLabel(sectors, key) {
  if (!key) return null;
  const hit = Array.isArray(sectors) ? sectors.find((s) => s && s.key === key) : null;
  return (hit && hit.label) || words(key);
}

/** Up to two initials from a name, for an avatar. */
export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '·';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] || '' : '';
  return (first + last).toUpperCase();
}

const TINTS = ['#6d28d9', '#0f766e', '#b45309', '#334155', '#be185d', '#15803d', '#141118'];

/** A stable avatar colour for a key, from the canvas's avatar palette. */
export function tintFor(key) {
  const s = String(key ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return TINTS[h % TINTS.length];
}

/** A date's day, month, time and long form in its own zone, or null when it does not parse. */
export function dateParts(iso, timeZone) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return null;
  const fmt = (opts) => {
    try { return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: timeZone || 'UTC' }).format(d); } catch {
      return new Intl.DateTimeFormat('en-US', opts).format(d);
    }
  };
  return {
    day: fmt({ day: '2-digit' }),
    mon: fmt({ month: 'short' }),
    time: fmt({ hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }),
    long: fmt({ month: 'short', day: 'numeric', year: 'numeric' }),
  };
}

/** "Jul 28, 2026 · 9 min", from the fields an article row carries. */
export function articleMeta(a) {
  const when = dateParts(a?.published_at, 'UTC');
  return [when?.long, a?.read_minutes ? `${a.read_minutes} min` : null].filter(Boolean).join(' · ');
}
