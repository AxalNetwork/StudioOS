import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Card } from '../../ui';
import { shareUpdateApi } from '../../lib/api/shareUpdate.js';
import { ASK_LABELS, metricText, periodTitle } from './ShareUpdateSheet';
import { KIND_LABEL } from '../portfolio/valueAddModel';
import CorrectionSheet from './CorrectionSheet';
import {
  HISTORY_UNAVAILABLE, NOT_YET, NO_CORRECTIONS, kpiRows, latestCorrection, refusalOf, sendOutcome, sendQuestion,
  versionItems, versionNote,
} from './correctionModel';

/**
 * `/updates/:uid` — a sent update (D654, #1466), to `Cycle Action`'s
 * `action=update` `page` and `noreply` views.
 *
 * THE AUTHOR sees each ask's replies, with the module each reply became an
 * item in, who the update was sent to and who opened it, and "Ask again" on an
 * ask with no reply after 14 days.
 *
 * Each ask carries its latest reminder round (D4645-p2): how many recipients it
 * reserved, how many have an in-app reminder recorded, and how many are still
 * waiting, not confirmed, not delivered or no longer due. "Check delivery"
 * resumes and reconciles that round; it never re-sends a reminder whose outcome
 * is unknown unless the author asks for exactly that.
 *
 * Each ask also lists the support recipients promised against it (D6215):
 * "[Investor] promised support · [kind] · [date]", then Delivered, Withdrawn
 * or Cancelled with its date. Hours and outcome are never sent here.
 *
 * A RECIPIENT sees what their audience may read — the Worker decides it: the
 * Axal network gets the asks only unless the founder included the metrics —
 * and answers an ask in place. Opening the page records the open.
 *
 * D9797 (#9797, GR-51 to GR-57): THE AUTHOR corrects a sent update as its next
 * version ("Correct this update", `CorrectionSheet.jsx`), then presses Send the
 * correction, which sends that version to the same audience over the existing
 * send; saving sends nothing. A corrected update says so in its h1 and in a
 * version note, lists its KPI values under "Corrected in version N" (read from
 * `GET /:uid`), and marks Share an update's metrics as sent. The version
 * history (`GET /:uid/versions`) is read by the author and by a reader alike,
 * and is read alone: when it cannot be loaded the update still reads.
 */

/** Where each module keeps the items a reply becomes, by Grow's and Raise's module names (D686 §5.8). */
export const MODULE_LINKS = {
  talent: ['Team expansion', '/grow/team-expansion'],
  customers: ['Distribution', '/grow/distribution'],
  partnerships: ['Partnerships', '/grow/partnerships'],
  capital: ['Capital relationships', '/raise/capital-relationships'],
  // D664: a market reply is read under the market its ask links to.
  'market-expansion': ['Market expansion', '/grow/market-expansion'],
};

/** The module link, with the venture kept once the Worker returns `project_id` (S19-B). */
export function moduleHref(module, projectId) {
  const link = MODULE_LINKS[module];
  if (!link) return null;
  return projectId ? `${link[1]}?project_id=${encodeURIComponent(projectId)}` : link[1];
}

/** What a reply became, by the ask's kind. */
export const REPLY_PILL = { hire: 'Candidate', customer: 'Lead', market: 'Contact', partner: 'Partner', capital: 'Investor' };
export const PAGE_SIZE = 25;
export const SENT_FILTERS = [['all', 'All'], ['replies', 'Replies'], ['opened', 'Opened']];

const dayMon = (v) => {
  const d = v ? new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) || String(v).length <= 10 ? '' : 'Z')) : null;
  return d && !Number.isNaN(d.valueOf()) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
};
const listOf = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** "Update · October 2026" from the period, else the stored title. */
export function sentTitle(data) {
  return data.period_start && data.period_end ? `Update · ${periodTitle(data.period_start, data.period_end)}` : data.title;
}

/** "Sent 1 Nov to 3 investors, 2 team members and the Axal network (asks only)": only the audiences it went to. */
export function sentSub(data) {
  const when = dayMon(data.sent_at);
  const s = data.sent_to;
  if (!s) return when ? `Sent ${when}` : 'Sent';
  // The audiences chosen (`audience`, S19-B), else those it reached.
  const chose = (key) => (data.audience ? data.audience[key] !== false : s[key] > 0);
  const parts = [];
  if (chose('investors')) parts.push(`${s.investors} investor${s.investors === 1 ? '' : 's'}`);
  if (chose('team')) parts.push(`${s.team} team member${s.team === 1 ? '' : 's'}`);
  if (chose('network')) parts.push(`the Axal network (asks only${data.network_includes_metrics ? ', with metrics' : ''})`);
  return `Sent${when ? ` ${when}` : ''}${parts.length ? ` to ${listOf(parts)}` : ''}`;
}

const at = (v) => { const t = v ? Date.parse(String(v).replace(' ', 'T')) : NaN; return Number.isNaN(t) ? -Infinity : t; };

/**
 * The author's rows after search, filter, sort (latest first) and paging:
 * replies (with their ask) and recipients, `total` counted before paging.
 */
export function sentRows(data, { q = '', filter = 'all', page = 1 } = {}) {
  const needle = q.trim().toLowerCase();
  const has = (...v) => !needle || v.some((x) => String(x ?? '').toLowerCase().includes(needle));
  const replies = filter === 'opened' ? [] : (data.asks || []).flatMap((a) => (a.replies || [])
    .filter((r) => has(a.text, ASK_LABELS[a.kind], r.name, r.message)).map((r) => ({ ask: a, reply: r })))
    .sort((x, y) => at(y.reply.created_at) - at(x.reply.created_at));
  const recipients = filter === 'replies' ? [] : (data.recipients || [])
    .filter((r) => has(r.label, r.audience)).sort((x, y) => at(y.opened_at) - at(x.opened_at));
  const all = [...replies.map((x) => ({ type: 'reply', ...x })), ...recipients.map((r) => ({ type: 'recipient', recipient: r }))];
  const total = all.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const p = Math.min(Math.max(1, page), pages);
  const shown = all.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE);
  return { total, page: p, pages, from: total ? (p - 1) * PAGE_SIZE + 1 : 0, to: (p - 1) * PAGE_SIZE + shown.length,
    replies: shown.filter((x) => x.type === 'reply'), recipients: shown.filter((x) => x.type === 'recipient').map((x) => x.recipient) };
}

/** The network as one row: "12 in the Axal network · 5 opened · 1 replied" (counted, never named). */
export function networkRow(n) {
  if (!n || !(n.sent > 0)) return null;
  return `${n.sent} in the Axal network · ${n.opened ?? 0} opened · ${n.replied ?? 0} replied`;
}

/** A recipient's state: Not delivered (why), Replied, Opened d Mon, Not opened. */
export function recipientState(r) {
  if (r.not_delivered_reason) return `Not delivered · ${r.not_delivered_reason}`;
  if (r.replied) return 'Replied';
  return r.opened_at ? `Opened ${dayMon(r.opened_at) || String(r.opened_at).slice(0, 10)}` : 'Not opened';
}

const count = (n) => Number.isSafeInteger(n) && n >= 0;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * One line for an ask's latest reminder round, from the Worker's recorded
 * progress: "Asked again 18 Nov · 2 recipients · 1 in their inbox · 1 not
 * confirmed". Null when there is no round or its counts are not numbers.
 */
export function reminderLine(r) {
  if (!r || ![r.recipients, r.notified, r.failed, r.unconfirmed, r.pending, r.skipped].every(count)) return null;
  const when = dayMon(r.asked_again_at);
  const parts = [`Asked again${when ? ` ${when}` : ''}`, plural(r.recipients, 'recipient'), `${r.notified} in their inbox`];
  if (r.pending) parts.push(`${r.pending} waiting`);
  if (r.unconfirmed) parts.push(`${r.unconfirmed} not confirmed`);
  if (r.failed) parts.push(`${r.failed} not delivered`);
  if (r.skipped) parts.push(`${r.skipped} no longer due`);
  return parts.join(' · ');
}

/** Whether "Check delivery" has anything to do: work left, or a failure that stopped before sending. */
export function reminderOpen(r) {
  return !!r && (r.settled === false || (r.states?.failed ?? 0) > 0);
}

/** What the author is told after a reminder request answered. */
export function reminderOutcome(res) {
  if (!res || ![res.recipients, res.notified, res.failed].every(count)) return 'Reminder delivery counts are unavailable.';
  const out = [`Recipients: ${res.recipients}. In-app reminders recorded: ${res.notified}. Failed: ${res.failed}.`];
  if (count(res.pending) && res.pending) out.push(`Still waiting: ${res.pending}.`);
  if (count(res.unconfirmed) && res.unconfirmed) {
    out.push(`Not confirmed: ${res.unconfirmed}. Check delivery looks for them in the inbox; nothing is sent to them again unless you choose to.`);
  }
  if (count(res.skipped) && res.skipped) out.push(`No longer due: ${res.skipped} (a reply, a new version or a changed recipient).`);
  return out.join(' ');
}

/** A key for one press, so a repeat of a request whose answer was lost finds the same round. */
export function reminderKey() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (c?.randomUUID) return c.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * One reminder press: the request, and — when its answer is lost (no status,
 * or a server error) — one repeat with the same key, which the Worker answers
 * with the original round rather than a second one.
 */
export async function pressAskAgain(api, askUid, body = {}) {
  const key = body.reminder_uid ? undefined : reminderKey();
  const send = () => api.askAgain(askUid, key ? { ...body, request_key: key } : body);
  try { return await send(); }
  catch (e) {
    if (e?.status && e.status < 500) throw e;
    return send();
  }
}

/**
 * D6215: one recorded promise against an ask, as the author reads it. The
 * first line is the promise; a later Delivered, Withdrawn or Cancelled follows.
 */
export function promiseLines(p) {
  const kind = KIND_LABEL[p.kind] || 'Other';
  const when = (v) => dayMon(v) || String(v).slice(0, 10);
  const lines = [`${p.investor || 'An investor'} promised support · ${kind}${p.promised_at ? ` · ${when(p.promised_at)}` : ''}`];
  if (p.delivered_at) lines.push(`Delivered ${when(p.delivered_at)}`);
  else if (p.withdrawn_at) lines.push(`Withdrawn ${when(p.withdrawn_at)}`);
  else if (p.cancelled_at) lines.push(`Cancelled ${when(p.cancelled_at)}`);
  return lines;
}

const ROW = 'flex items-start justify-between gap-3 border-b border-axal-hairline py-2.5 text-[12.5px] dark:border-gray-800';
const LINK = 'text-[12.5px] font-bold text-violet-700 dark:text-violet-300';
const PRIMARY = 'rounded-lg bg-violet-700 px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-50 dark:bg-violet-600';
const CONTROL = 'rounded-lg border border-axal-hairline bg-white px-2.5 py-1.5 text-[12px] dark:border-gray-700 dark:bg-gray-950';
const PILL = 'whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-bold';
const VIOLET = `${PILL} border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-200`;
const AMBER = `${PILL} border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200`;
const CORRECTED = 'ml-2 inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 align-middle text-[11px] font-bold text-violet-800 dark:border-[#4c3a8a] dark:bg-[#211f3d] dark:text-violet-400';
const SECONDARY = 'rounded-lg border border-axal-hairline bg-white px-3 py-1.5 text-[12px] font-bold max-sm:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200';

/** GR-54: the version history, read alone — loading, Unavailable, only version 1, or the list newest first. */
export function VersionHistory({ versions, current }) {
  const state = versions?.state || 'loading';
  const items = state === 'ready' ? versionItems(versions.items, current) : [];
  return (
    <Card padding="lg">
      <section id="versions" aria-labelledby="sent-versions-title" data-testid="sent-versions">
        <div className="flex items-center justify-between gap-2">
          <h2 id="sent-versions-title" className="text-sm font-extrabold">Version history</h2>
          {items.length > 1 && <span className="text-[11.5px] text-axal-muted">{items.length} versions</span>}
        </div>
        {state === 'loading' && <p role="status" className="mt-1 text-[12.5px] text-axal-muted" data-testid="sent-versions-loading">Loading versions</p>}
        {state === 'unavailable' && (
          <p role="alert" className="mt-1 text-[12.5px] text-axal-muted" data-testid="sent-versions-unavailable"><span className="font-bold">Unavailable.</span> {HISTORY_UNAVAILABLE}</p>
        )}
        {state === 'ready' && (
          <ol className="mt-1">
            {items.map((v) => (
              <li key={v.version} className={ROW} data-testid="sent-version">
                <span className="min-w-0">
                  <span className="block font-semibold">Version {v.version}{v.current && <span className="ml-2 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">✓ Current</span>}</span>
                  <span className="block text-axal-muted">{v.date} · {v.title} · by {v.by} · {v.noReason ? <span>○ {v.why}</span> : v.why}</span>
                </span>
                {items.length > 1 && (
                  <button type="button" className={`${SECONDARY} opacity-60`} aria-disabled="true" title={NOT_YET} aria-description={NOT_YET} onClick={(e) => e.preventDefault()}
                    data-testid={v.current ? 'sent-version-diff' : 'sent-version-see'}>
                    ◇ {v.current ? 'What changed' : `See version ${v.version}`}
                  </button>
                )}
              </li>
            ))}
          </ol>
        )}
        {state === 'ready' && items.length <= 1 && <p className="mt-1 text-[12.5px] text-axal-muted" data-testid="sent-versions-empty">{NO_CORRECTIONS}</p>}
        {state === 'ready' && items.length > 1 && <p className="mt-1 text-[11.5px] text-axal-faint">◇ {NOT_YET}: the history keeps each version’s title and who published it, not what an earlier version said.</p>}
      </section>
    </Card>
  );
}

/** GR-53: Send the correction, then what it reached. Nothing is sent before the press. */
function SendCorrection({ offer, onSend, busy, result }) {
  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50 p-3 text-[12.5px] dark:border-[#4c3a8a] dark:bg-[#211f3d]" data-testid="sent-correction-send">
      {result?.ok
        ? <p role="status" className="m-0 font-semibold" data-testid="sent-correction-result">{result.text}</p>
        : <>
          <p className="m-0">{sendQuestion(offer.version)}</p>
          {result && <p role="alert" className="m-0 mt-1 font-semibold text-red-700 dark:text-red-400" data-testid="sent-correction-refused">{result.text}</p>}
          <button type="button" className={`${PRIMARY} mt-2 max-sm:min-h-[44px] max-sm:w-full`} disabled={busy} onClick={onSend} data-testid="sent-correction-press">
            {busy ? 'Sending…' : 'Send the correction'}
          </button>
        </>}
    </div>
  );
}

function ReplyForm({ ask, onReply }) {
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const [state, setState] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    try {
      const r = await onReply(ask.uid, { message, email: email || undefined });
      setState({ ok: true, text: r?.landed_module ? 'Sent. It reached the company.' : 'Sent.' });
      setMessage('');
    } catch (err) { setState({ ok: false, text: err?.message || 'That reply did not send.' }); }
  };
  return (
    <form onSubmit={submit} className="mt-2 space-y-1.5">
      <textarea aria-label={`Reply to ${ASK_LABELS[ask.kind]}`} className="w-full rounded border border-axal-hairline bg-white p-2 dark:border-gray-700 dark:bg-gray-950" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Your reply" />
      {(ask.kind !== 'market') && <input aria-label="Their email" className="w-full rounded border border-axal-hairline bg-white px-2 py-1 dark:border-gray-700 dark:bg-gray-950" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="The person's email (optional)" />}
      <button type="submit" className={PRIMARY} disabled={!message.trim()}>Reply</button>
      {state && <p role="status" className={`text-[12px] ${state.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>{state.text}</p>}
    </form>
  );
}

/** The page body from props alone. `data` is the Worker's `/page` answer. */
export function SentUpdateView({ data, onReply = null, onAskAgain = null, onCheckReminder = null, reminderBusy = false, initial = {}, correction = null }) {
  const author = Array.isArray(data.recipients);
  const c = correction || {};
  const corrected = latestCorrection(c.detail, c.versions?.state === 'ready' ? c.versions.items : null);
  const note = versionNote(corrected);
  const canCorrect = author && !!c.detail && !!c.onCorrect && !c.denied;
  const [menu, setMenu] = useState(false);
  const metrics = Array.isArray(data.metrics) ? data.metrics : null;
  const [q, setQ] = useState(initial.q || '');
  const [filter, setFilter] = useState(initial.filter || 'all');
  const [page, setPage] = useState(initial.page || 1);
  const view = useMemo(() => (author ? sentRows(data, { q, filter, page }) : null), [author, data, q, filter, page]);
  const searching = !!q.trim();
  return (
    <div className="space-y-4" data-testid={author ? 'sent-update-author' : 'sent-update-recipient'}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-extrabold">{author ? sentTitle(data) : data.title}{corrected && <span className={CORRECTED} data-testid="sent-corrected"><span aria-hidden="true">↻</span> Corrected</span>}</h1>
          <p className="text-[12.5px] text-axal-muted">
            {author ? sentSub(data) : `Sent ${dayMon(data.sent_at) || String(data.sent_at || '').slice(0, 10)}`}
            {corrected && ` · version ${corrected.version}${corrected.date ? `, corrected ${corrected.date}` : ''}`}
          </p>
        </div>
        {canCorrect && <button type="button" className={`${SECONDARY} hidden sm:inline-flex`} onClick={c.onCorrect} data-testid="sent-correct">Correct this update</button>}
        {(canCorrect || c.detail) && (
          <div className="relative sm:hidden">
            <button type="button" className={`${SECONDARY} min-w-[44px]`} aria-label="More actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} data-testid="sent-more">⋯</button>
            {menu && (
              <div role="menu" className="absolute right-0 z-10 mt-1 w-48 rounded-lg border border-axal-hairline bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-900" data-testid="sent-more-menu">
                {canCorrect && <button type="button" role="menuitem" className="block min-h-[44px] w-full rounded px-3 text-left text-[13px]" onClick={() => { setMenu(false); c.onCorrect(); }}>Correct</button>}
                <a role="menuitem" href="#versions" className="flex min-h-[44px] w-full items-center rounded px-3 text-[13px]" onClick={() => setMenu(false)}>Version history</a>
              </div>
            )}
          </div>
        )}
      </div>
      {note && (
        <p className="-mt-2 text-[12.5px] text-axal-muted" data-testid="sent-version-note">
          <span aria-hidden="true">↻ </span>{note} · <a className={LINK} href="#versions">Version history</a>
        </p>
      )}
      {c.denied && <p role="alert" className="text-[12.5px] text-axal-muted" data-testid="sent-correct-denied">{c.denied}</p>}
      {c.saved && <p role="status" className="text-[12.5px] font-semibold" data-testid="sent-correction-saved">{c.saved}</p>}
      {author && c.offer && <SendCorrection offer={c.offer} onSend={c.onSend} busy={c.sendBusy} result={c.sendResult} />}
      {author && (
        <div className="flex flex-wrap items-center gap-2" data-testid="sent-controls">
          <input type="search" aria-label="Search replies" placeholder="Search replies…" className={`${CONTROL} min-w-[12rem] flex-1`} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <div role="group" aria-label="Show" className="flex gap-1">{SENT_FILTERS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => { setFilter(key); setPage(1); }}
              className={`${CONTROL} ${filter === key ? 'border-violet-300 bg-violet-50 font-bold text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200' : ''}`}>{label}</button>
          ))}</div>
          <select aria-label="Sort" className={CONTROL} value="latest" onChange={() => {}}><option value="latest">Latest</option></select>
        </div>
      )}
      {corrected && (
        <Card padding="lg">
          <section data-testid="sent-corrected-values">
            <h2 className="text-sm font-extrabold">Corrected in version {corrected.version}</h2>
            {kpiRows(c.detail).length === 0
              ? <p className="mt-1 text-[12.5px] text-axal-muted">This version carries no KPI values.</p>
              : <ul>{kpiRows(c.detail).map((k) => (
                <li key={k.key} className={ROW}><span className="font-semibold">{k.label}</span><span className="text-axal-muted">{k.text ?? 'Not recorded'} · KPI value</span></li>
              ))}</ul>}
            <p className="mt-2 text-[11.5px] text-axal-faint">A correction changes the update’s KPI values; the Metrics below are Share an update’s figures, which stay as sent.</p>
          </section>
        </Card>
      )}
      {metrics && (
        <Card padding="lg">
          <h2 className="text-sm font-extrabold">Metrics{corrected && <span className="ml-2 text-[11.5px] font-semibold text-axal-muted" data-testid="sent-metrics-as-sent">as sent</span>}</h2>
          {metrics.length === 0
            ? <p className="mt-1 text-[12.5px] text-axal-muted">No metric was recorded for this period, so the metrics were left out.</p>
            : <ul>{metrics.map((m) => { const t = metricText(m); return <li key={m.key} className={ROW}><span className="font-semibold">{m.label}</span><span className="text-axal-muted">{t.value}{t.value !== 'Not recorded' ? ` · ${t.detail}` : ''}</span></li>; })}</ul>}
          {corrected && <p className="mt-2 text-[11.5px] text-axal-faint"><span aria-hidden="true">◇ </span>Metrics as sent in version 1. These stay as sent.</p>}
        </Card>
      )}
      {Array.isArray(data.highlights) && (
        <Card padding="lg">
          <h2 className="text-sm font-extrabold">Highlights</h2>
          <ul>{data.highlights.map((l, i) => <li key={i} className={ROW}><span>{l.text}</span><span className="text-[11.5px] text-violet-700 dark:text-violet-300">Source: {l.source?.label}</span></li>)}</ul>
          {data.lowlights?.length > 0 && <><h2 className="mt-3 text-sm font-extrabold">Lowlights</h2>
            <ul>{data.lowlights.map((l, i) => <li key={i} className={ROW}><span>{l.text}</span><span className="text-[11.5px] text-violet-700 dark:text-violet-300">Source: {l.source?.label}</span></li>)}</ul></>}
        </Card>
      )}
      {(!author || filter !== 'opened') && <Card padding="lg">
        <h2 className="text-sm font-extrabold">{author ? 'Replies to asks' : 'Asks'}</h2>
        <ul>{(data.asks || []).map((a) => {
          const all = a.replies || [];
          const replies = author ? view.replies.filter((x) => x.ask.uid === a.uid).map((x) => x.reply) : [];
          // A capital ask linked to a call: its replies land on the call, so it has no noreply row here.
          const onCall = a.kind === 'capital' && !!a.link_ref;
          if (author && searching && replies.length === 0) return null;
          return (
            <li key={a.uid} className="border-b border-axal-hairline py-2.5 text-[12.5px] dark:border-gray-800" data-testid="sent-ask">
              <div className="font-semibold">{ASK_LABELS[a.kind]} · {a.text}</div>
              {a.kind==='capital'&&(a.link_ref?<Link className={LINK} to={(author?'/raise/capital-relationships/calls/':'/round-calls/')+encodeURIComponent(a.link_ref)}>{author?'Open the call':'Open the private round call'}</Link>:a.link_reason&&<p className="text-axal-muted">{a.link_reason}</p>)}
              {replies.map((r) => {
                const href = moduleHref(r.landed_module, data.project_id);
                const when = dayMon(r.created_at);
                return (
                  <div key={r.uid} className={ROW} data-testid="sent-reply">
                    <span className="min-w-0">
                      <span className="block font-semibold">{a.kind === 'hire' ? `${r.name || 'Someone'} proposed a candidate` : (r.name || 'Someone')}{when ? ` · ${when}` : ''}</span>
                      <span className="block text-axal-muted">{r.message}</span>
                      {href ? <Link className={LINK} to={href}>Open in {MODULE_LINKS[r.landed_module][0]}</Link> : <span className="text-[11.5px] text-axal-muted">{r.landed_reason}</span>}
                    </span>
                    <span className={VIOLET}>{REPLY_PILL[a.kind] || 'Reply'}</span>
                  </div>
                );
              })}
              {author && !searching && (a.promises || []).map((p, i) => {
                const [line, later] = promiseLines(p);
                return (
                  <div key={`promise-${i}`} className={ROW} data-testid="sent-promise">
                    <span className="min-w-0">
                      <span className="block font-semibold">{line}</span>
                      {later && <span className="block text-axal-muted">{later}</span>}
                      <span className="block text-[11.5px] text-axal-muted">From their support ledger. Hours and outcome are not shown here.</span>
                    </span>
                    <span className={VIOLET}>Promise</span>
                  </div>
                );
              })}
              {author && all.length === 0 && !onCall && (
                <div className={ROW} data-testid="sent-noreply">
                  <span className="text-axal-muted">{a.can_ask_again ? 'No replies after 14 days.' : 'No replies yet.'}</span>
                  <span className="flex items-center gap-2">
                    {a.can_ask_again && <span className={AMBER}>No replies</span>}
                    {a.can_ask_again && onAskAgain && <button type="button" className={PRIMARY} disabled={reminderBusy} onClick={() => onAskAgain(a.uid)}>Ask again</button>}
                  </span>
                </div>
              )}
              {author && reminderLine(a.reminder) && (
                <div className={ROW} data-testid="sent-reminder">
                  <span className="text-axal-muted">{reminderLine(a.reminder)}</span>
                  {reminderOpen(a.reminder) && onCheckReminder && (
                    <span className="flex flex-wrap items-center gap-2">
                      <button type="button" className={CONTROL} disabled={reminderBusy} onClick={() => onCheckReminder(a.uid, a.reminder.reminder_uid)}>Check delivery</button>
                      {a.reminder.unconfirmed > 0 && (
                        <button type="button" className={CONTROL} disabled={reminderBusy} title="Someone whose reminder may already have arrived could get it twice."
                          onClick={() => onCheckReminder(a.uid, a.reminder.reminder_uid, true)}>Send the unconfirmed again</button>
                      )}
                    </span>
                  )}
                </div>
              )}
              {!author && onReply && <ReplyForm ask={a} onReply={onReply} />}
            </li>
          );
        })}</ul>
        {author && <p className="mt-2 text-[11.5px] text-axal-faint">Each reply became an item in the module that asked, unless it says why not.</p>}
        {author && (data.asks || []).some((a) => a.reminder) && (
          <p className="mt-1 text-[11.5px] text-axal-faint" data-testid="sent-reminder-guarantee">A reminder reaches each recipient once per round in the in-app inbox. Email and push follow each person's notification settings and are not guaranteed exactly once.</p>
        )}
        {author && data.reminders_readable === false && <p className="mt-1 text-[11.5px] text-axal-faint">Reminder progress: Unreadable.</p>}
        {author && data.promises_readable === false && <p className="mt-1 text-[11.5px] text-axal-faint" data-testid="sent-promises-unavailable">Promises against these asks: Unavailable. They could not be read.</p>}
      </Card>}
      {author && filter !== 'replies' && (
        <Card padding="lg">
          <h2 className="text-sm font-extrabold">Opened</h2>
          <ul>{view.recipients.map((r, i) => (
            <li key={i} className={ROW} data-testid="sent-recipient">
              <span>{r.label || `${r.audience} recipient`}</span>
              <span className="text-axal-muted">{recipientState(r)}</span>
            </li>
          ))}
          {networkRow(data.network) && !q.trim() && <li className={ROW} data-testid="sent-network"><span>{networkRow(data.network)}</span></li>}</ul>
        </Card>
      )}
      {author && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-[12px] text-axal-muted" data-testid="sent-paging">
          <span>{view.total ? `${view.from}–${view.to} of ${view.total}` : searching ? 'Nothing matches this search.' : '0 of 0'}</span>
          {view.pages > 1 && <span className="flex gap-1">
            <button type="button" className={CONTROL} disabled={view.page <= 1} onClick={() => setPage(view.page - 1)} aria-label="Previous page">‹</button>
            <button type="button" className={CONTROL} disabled={view.page >= view.pages} onClick={() => setPage(view.page + 1)} aria-label="Next page">›</button>
          </span>}
        </nav>
      )}
      {(c.detail || c.versions) && <VersionHistory versions={c.versions} current={c.detail?.version ?? null} />}
    </div>
  );
}

export default function SentUpdatePage() {
  const { uid } = useParams();
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [reminder, setReminder] = useState(null);
  const [reminderBusy, setReminderBusy] = useState(false);
  const sending = useRef(false);
  const load = useCallback(async () => {
    setState({ loading: true, error: null, data: null });
    try { setState({ loading: false, error: null, data: await shareUpdateApi.page(uid) }); }
    catch (e) { setState({ loading: false, error: e?.status === 404 ? 'This update was not found.' : (e?.message || 'Unreadable'), data: null }); }
  }, [uid]);
  useEffect(() => { load(); }, [load]);
  const remind = async (askUid, body) => {
    if (sending.current) return;
    sending.current = true;
    setReminderBusy(true);
    setReminder(null);
    try {
      setReminder(reminderOutcome(await pressAskAgain(shareUpdateApi, askUid, body)));
    } catch (error) {
      setReminder(error?.status === 409
        ? 'This ask is no longer eligible for a reminder. Check the refreshed update.'
        : 'The reminder outcome could not be confirmed. Check the refreshed update before trying again.');
    } finally {
      await load();
      setReminderBusy(false);
      sending.current = false;
    }
  };
  // D9797: the update's own record and its versions, each read alone so a failed read hides only itself.
  const [detail, setDetail] = useState(null);
  const [versions, setVersions] = useState({ state: 'loading', items: [] });
  const [open, setOpen] = useState(false);
  const [denied, setDenied] = useState(null);
  const [saved, setSaved] = useState(null);
  const [offer, setOffer] = useState(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [sendResult, setSendResult] = useState(null);
  const sendingCorrection = useRef(false);
  const readDetail = useCallback(async () => {
    try { const d = await shareUpdateApi.detail(uid); setDetail(d); return d; } catch { setDetail(null); return null; }
  }, [uid]);
  const readVersions = useCallback(async () => {
    setVersions((v) => ({ state: 'loading', items: v.items }));
    try {
      const out = await shareUpdateApi.versions(uid);
      setVersions(Array.isArray(out?.items) ? { state: 'ready', items: out.items } : { state: 'unavailable', items: [] });
    } catch { setVersions({ state: 'unavailable', items: [] }); }
  }, [uid]);
  useEffect(() => { readDetail(); readVersions(); }, [readDetail, readVersions]);
  const reread = async () => { const d = await readDetail(); await readVersions(); return d; };
  const onSaved = async (fresh) => {
    setOpen(false);
    if (fresh) setDetail(fresh);
    setSaved(`Version ${fresh?.version ?? ''} saved. Nothing was sent.`.replace('Version  saved', 'Saved'));
    setSendResult(null);
    if (fresh?.version) setOffer({ version: fresh.version });
    await readVersions();
  };
  const sendCorrection = async () => {
    if (sendingCorrection.current) return;
    sendingCorrection.current = true;
    setSendBusy(true);
    setSendResult(null);
    try {
      const res = await shareUpdateApi.send(uid);
      setSendResult({ ok: true, text: sendOutcome(res) });
      setSaved(null);
      await load();
    } catch (e) {
      const r = refusalOf(e, { sending: true });
      if (r.denied) setDenied(r.text);
      setSendResult({ ok: false, text: r.text });
    } finally {
      setSendBusy(false);
      sendingCorrection.current = false;
    }
  };
  const correction = {
    detail, versions, denied, saved, offer, sendBusy, sendResult,
    onCorrect: () => setOpen(true), onSend: sendCorrection,
  };
  const askAgain = (askUid) => remind(askUid, {});
  const checkReminder = (askUid, reminderUid, resend = false) => remind(askUid, { reminder_uid: reminderUid, ...(resend ? { resend_ambiguous: true } : {}) });
  return (
    <main className="mx-auto max-w-3xl p-4">
      {state.loading && <p className="text-[12.5px] text-axal-muted">Loading this update…</p>}
      {state.error && <Card padding="lg"><p className="text-[12.5px]">{state.error}</p></Card>}
      {reminder && <p role="status" className="mb-3 text-sm">{reminder}</p>}
      {state.data && <SentUpdateView data={state.data} onReply={shareUpdateApi.reply} onAskAgain={askAgain} onCheckReminder={checkReminder} reminderBusy={reminderBusy} correction={correction} />}
      {open && detail && (
        <CorrectionSheet detail={detail} api={shareUpdateApi} onClose={() => setOpen(false)} onSaved={onSaved} onReload={reread}
          onDenied={(text) => { setDenied(text); setOpen(false); }} />
      )}
    </main>
  );
}
