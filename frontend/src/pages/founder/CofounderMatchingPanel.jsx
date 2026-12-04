import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Check, Circle, MoreHorizontal, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import { cofounderNdaApi } from '../../lib/api/cofounderNda.js';
import { accountCompaniesApi } from '../../lib/api/accountCompanies.js';
import { useAuth } from '../../hooks/useAuthSync';
import { useActiveCompany } from '../../contexts/ActiveCompanyContext';
import Sheet from '../../ui/Sheet.jsx';
import {
  REASON_MAX, canOpenAgreement, cardActions, closeReason, closedLine, invitePath, longDay, projectsOf,
} from './cofounderNdaModel.js';

/**
 * D637 — co-founder matching controls (Ops canvas `sp-cofounder`), the
 * `cofounders` tab of `/build/team`. Laid out for a 390-wide phone first.
 *
 * - **Your listing:** Listed or Unlisted, with "Unlist me" (the profile stays,
 *   browse stops showing it) or "List me again".
 * - **Interest you sent:** each one, with "Withdraw interest".
 * - **Connections:** Waiting for both NDAs, Active or Closed; who has signed;
 *   the other person's name always (the NDA names them) and their email only
 *   once both have signed (D610 — the Worker withholds it until then).
 *
 * States: loading; empty; "Not recorded" for the withheld email, with its
 * reason; "Unreadable" with Try again. A failed read never draws an empty list.
 *
 * D9801 (#9801, split from #9089, canvas TMN00–TMN09): each connection card opens its mutual NDA
 * in a drawer (`CofounderNdaDrawer`, `?connection=<uid>`): "Read and sign the
 * NDA" is the tab's one primary. A party closes an open connection from the
 * card's menu with an optional reason (Q-A A). An Active card shows the email
 * with Copy, Invite to a project as a co-founder, the Co-founder Agreement for
 * admins and Lab members only, and two things with no route yet, drawn as Not
 * recorded: a PDF of the signed NDA and Eadwyn's first-message draft. The
 * listing, the interest sent and the connections are read separately, so one
 * failed read keeps the other two (TMN06C).
 */

export const CONNECTION_STATUS = {
  pending_nda: { label: 'Waiting for both NDAs', tone: 'amber' },
  active: { label: 'Active', tone: 'ok' },
  closed: { label: 'Closed', tone: 'grey' },
};

const TONE = {
  ok: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  amber: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200',
  grey: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
};

const BTN = 'min-h-[44px] w-full rounded-lg border border-gray-300 px-3 py-2 text-[13px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800 sm:w-auto';

function Pill({ tone, children }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${TONE[tone]}`}>{children}</span>;
}

/** What the email line says, from the connection the Worker returned. */
export function emailLine(conn) {
  const email = conn?.counterparty?.email;
  if (email) return { shown: true, text: email };
  if (conn?.status === 'closed') return { shown: false, text: 'Email: not shared. You did not both sign the NDA before it closed.' };
  return { shown: false, text: 'Email: shown once both NDAs are signed.' };
}

const day = (v) => {
  if (!v) return '';
  const d = new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? '' : 'Z'));
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

const PRIMARY = 'min-h-[44px] w-full rounded-lg bg-violet-600 px-3 py-2 text-[13px] font-semibold text-white hover:bg-violet-700 disabled:opacity-50 dark:bg-violet-600 dark:hover:bg-violet-500 sm:w-auto';
const NR = 'inline-flex items-center gap-1 rounded-full border border-dashed border-gray-300 px-2 py-0.5 text-[11px] text-gray-500 dark:border-gray-600 dark:text-gray-400';

function Section({ title, children, testid }) {
  return (
    <section data-testid={testid} className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
      <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{title}</h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}

/** One section's own failed read (TMN06C): not an empty list, and the other sections still work. */
function SectionUnreadable({ what, message, onRetry, testid }) {
  return (
    <div role="alert" data-testid={testid} className="rounded-lg border border-dashed border-rose-300 p-3 dark:border-rose-800">
      <p className="text-sm text-rose-700 dark:text-rose-300"><span aria-hidden="true">! </span>Unavailable · We could not load {what}.</p>
      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">This is not an empty list. Nothing is drawn from a guess.{message ? ` ${message}` : ''}</p>
      {onRetry ? <button type="button" onClick={onRetry} className={`mt-2 inline-flex items-center justify-center gap-1 ${BTN}`}><RefreshCw size={13} aria-hidden="true" /> Try again</button> : null}
    </div>
  );
}

/** Copy the shown email, saying "Copied" politely; a refused clipboard says so instead. */
function CopyEmail({ email }) {
  const [said, setSaid] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(email); setSaid('Copied'); } catch { setSaid('Copy did not work. Select the address instead.'); }
  };
  return (
    <>
      <button type="button" className={BTN} onClick={copy} aria-label={`Copy ${email}`} data-testid="connection-copy">Copy</button>
      <span aria-live="polite" className="text-[11px] text-gray-500 dark:text-gray-400">{said}</span>
    </>
  );
}

/** The next step on an Active card (TMN03, TMN03B): Invite, the Agreement for Lab members, and two ◇ items. */
function NextStep({ conn, other, invite, agreement, onInvite }) {
  return (
    <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-900 dark:bg-violet-900/10" data-testid={`connection-next-${conn.uid}`}>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">Next step</p>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {invite.kind === 'ready' && invite.projects.length === 1 ? (
          <button type="button" className={PRIMARY} onClick={() => onInvite?.(invite.projects[0], conn)} data-testid="connection-invite">
            Invite {other} to {invite.projects[0].name || 'your project'} as a co-founder
          </button>
        ) : null}
        {invite.kind === 'ready' && invite.projects.length > 1 ? (
          <div className="flex flex-col gap-1.5" data-testid="connection-invite-choose">
            <span className="text-xs text-gray-600 dark:text-gray-400">Invite {other} as a co-founder to:</span>
            {invite.projects.map((p) => (
              <button key={p.id} type="button" className={BTN} onClick={() => onInvite?.(p, conn)}>{p.name || `Project ${p.id}`}</button>
            ))}
          </div>
        ) : null}
        {invite.kind === 'ready' && !invite.projects.length ? (
          <p className="text-xs text-gray-600 dark:text-gray-400" data-testid="connection-invite-none">No project of yours to invite {other} into yet.</p>
        ) : null}
        {invite.kind === 'failed' ? (
          <p role="alert" className="text-xs text-rose-700 dark:text-rose-300" data-testid="connection-invite-unavailable"><span aria-hidden="true">! </span>Unavailable · Your projects could not be read, so Invite is not offered.</p>
        ) : null}
        {invite.kind === 'loading' ? <p className="text-xs text-gray-500 dark:text-gray-400">Reading your projects…</p> : null}
        {agreement ? (
          <Link to="/spinout-lab/cofounder-agreement" className={`inline-flex items-center justify-center ${BTN}`} data-testid="connection-agreement">Open the Co-founder Agreement</Link>
        ) : null}
      </div>
      <ul className="mt-2 space-y-1 text-[11.5px] text-gray-500 dark:text-gray-400">
        <li data-testid="connection-pdf"><span className={NR} title="Needs backend work"><span aria-hidden="true">◇</span> Needs backend work</span> Download signed NDA (PDF): no PDF is produced yet.</li>
        <li data-testid="connection-draft"><span className={NR} title="Needs backend work"><span aria-hidden="true">◇</span> Needs backend work</span> Draft a first message with Eadwyn (D5130): not a control yet, no draft is made. Eadwyn never sends.</li>
      </ul>
    </div>
  );
}

/** The card's ⋯ menu: Close this connection, for a party whose connection is open. */
function CardMenu({ conn, other, onClose }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${other}`} onClick={() => setOpen((o) => !o)}
        className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800" data-testid={`connection-menu-${conn.uid}`}>
        <MoreHorizontal size={16} aria-hidden="true" />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 z-10 mt-1 w-56 rounded-lg border border-gray-200 bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-900">
          <button type="button" role="menuitem" className="block min-h-[44px] w-full rounded-md px-3 text-left text-[13px] text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-900/20"
            onClick={() => { setOpen(false); onClose?.(conn); }} data-testid={`connection-close-${conn.uid}`}>Close this connection</button>
        </div>
      ) : null}
    </div>
  );
}

/** Review before closing (TMN05A): an optional reason up to 200 characters; focus starts on Keep it. */
export function CloseConnectionDialog({ conn, busy = false, error = '', onKeep, onConfirm }) {
  const [reason, setReason] = useState('');
  const keep = useRef(null);
  const other = conn?.counterparty?.name || 'the other founder';
  return (
    <Sheet title={`Close your connection with ${other}?`} eyebrow="Review" width={480} onClose={onKeep} initialFocus={keep} testId="close-connection"
      footer={(
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" ref={keep} className={BTN} onClick={onKeep} disabled={busy}>Keep it</button>
          <button type="button" className="min-h-[44px] w-full rounded-lg bg-rose-600 px-3 py-2 text-[13px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50 sm:w-auto"
            disabled={busy} onClick={() => onConfirm?.(closeReason(reason))} data-testid="close-connection-confirm">{busy ? 'Closing…' : 'Close connection'}</button>
        </div>
      )}>
      <div className="space-y-3 px-5 py-4 text-[13px] text-gray-700 dark:text-gray-300">
        <p>Neither of you can sign this NDA afterwards, and you cannot send interest to each other again. If you have not both signed, emails stay hidden.</p>
        <label className="block text-[12px] font-medium text-gray-700 dark:text-gray-300">
          Reason (only you and the platform see it)
          <textarea value={reason} maxLength={REASON_MAX} rows={2} onChange={(e) => setReason(e.target.value)} aria-describedby="close-reason-hint"
            className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100" data-testid="close-connection-reason" />
        </label>
        <p id="close-reason-hint" className="text-[11px] text-gray-500 dark:text-gray-400">Optional · up to 200 characters · {reason.length} / {REASON_MAX}</p>
        {error ? <p role="alert" className="text-rose-700 dark:text-rose-300" data-testid="close-connection-error">{error}</p> : null}
      </div>
    </Sheet>
  );
}

/**
 * The panel from a finished read. Pure, so each state renders in a test.
 * `read.failed` names a section whose own read failed ({ listing, sent, connections }: its message); the rest draw.
 */
export function CofounderMatchingView({
  read, busy = false, error = '', notice = '', onRetry, onUnlist, onRelist, onWithdraw, onBrowse,
  onOpen, onCloseConnection, onInvite, invite = { kind: 'idle' }, agreement = false,
}) {
  if (read.kind === 'loading') {
    return <p className="text-sm text-gray-500 dark:text-gray-400" data-testid="matching-loading"><span aria-hidden="true">⋯ </span>Loading your matching…</p>;
  }
  if (read.kind === 'unreadable') {
    return (
      <div data-testid="matching-unreadable" className="rounded-xl border border-dashed border-rose-300 p-4 dark:border-rose-800">
        <p className="text-sm text-rose-700 dark:text-rose-300">Matching could not be read just now.</p>
        {read.message ? <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{read.message}</p> : null}
        <button type="button" onClick={onRetry} className={`mt-3 inline-flex items-center justify-center gap-1 ${BTN}`}>
          <RefreshCw size={13} aria-hidden="true" /> Try again
        </button>
      </div>
    );
  }
  const { me, sent, connections } = read;
  const failed = read.failed || {};
  const conns = Array.isArray(connections) ? connections : [];
  return (
    <div className="space-y-3" data-testid="cofounder-matching">
      {error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300" data-testid="matching-error">{error}</p> : null}
      {notice ? <p role="status" className="text-sm text-gray-700 dark:text-gray-300" data-testid="matching-notice">{notice}</p> : null}

      <Section title="Your listing" testid="matching-listing">
        {failed.listing !== undefined ? (
          <SectionUnreadable what="your listing" message={failed.listing} onRetry={onRetry} testid="matching-listing-unreadable" />
        ) : !me ? (
          <p className="text-sm text-gray-600 dark:text-gray-400">You have no co-founder profile yet, so you are not listed.</p>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Pill tone={me.listed ? 'ok' : 'grey'}>{me.listed ? 'Listed' : 'Unlisted'}</Pill>
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {me.listed ? 'Founders browsing can see your profile and send interest.' : 'Your profile is kept, but nobody browsing can see it.'}
              </span>
            </div>
            {me.listed
              ? <button type="button" className={BTN} disabled={busy} onClick={onUnlist}>Unlist me</button>
              : <button type="button" className={BTN} disabled={busy} onClick={onRelist}>List me again</button>}
          </div>
        )}
      </Section>

      <Section title="Interest you sent" testid="matching-sent">
        {failed.sent !== undefined ? (
          <SectionUnreadable what="the interest you sent" message={failed.sent} onRetry={onRetry} testid="matching-sent-unreadable" />
        ) : !sent.length ? (
          <div data-testid="matching-sent-empty">
            <p className="text-sm text-gray-600 dark:text-gray-400">You have not sent interest to anyone.</p>
            {onBrowse ? <button type="button" className={`mt-2 ${BTN}`} onClick={onBrowse}>Browse profiles</button> : null}
          </div>
        ) : (
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {sent.map((s) => (
              <li key={s.user_uid} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-gray-900 dark:text-gray-100">{s.name || 'Name not recorded'}</div>
                  <div className="text-xs text-gray-500 dark:text-gray-400">
                    {s.looking_for ? `Looking for: ${s.looking_for}` : 'Looking for: not recorded'}
                    {s.sent_at ? ` · sent ${day(s.sent_at)}` : ''}
                    {!s.listed ? ' · no longer listed' : ''}
                    {s.connection_uid ? ' · mutual, see Connections' : ''}
                  </div>
                </div>
                <button type="button" className={BTN} disabled={busy} onClick={() => onWithdraw?.(s)}>Withdraw interest</button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Connections" testid="matching-connections">
        {failed.connections !== undefined ? (
          <SectionUnreadable what="your connections. Your listing and the interest you sent still work" message={failed.connections} onRetry={onRetry} testid="matching-connections-unreadable" />
        ) : !conns.length ? (
          <div data-testid="matching-connections-empty">
            <p className="text-sm font-medium text-gray-900 dark:text-gray-100">No connection yet. One opens when interest is mutual.</p>
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">One opens when you and another founder both send interest. Then each of you reads and signs your own copy of the NDA here, and you each see the other’s email.</p>
            {onBrowse ? <button type="button" className={`mt-2 ${PRIMARY}`} onClick={onBrowse}>Browse co-founders</button> : null}
          </div>
        ) : (
          <ul className="space-y-3">
            {conns.map((c) => {
              const st = CONNECTION_STATUS[c.status] || { label: c.status, tone: 'grey' };
              const email = emailLine(c);
              const other = c.counterparty?.name || 'The other founder';
              const party = c.i_am_party !== false;
              const acts = cardActions(c, { party });
              const opened = longDay(c.created_at);
              const lookingFor = c.counterparty?.profile?.looking_for;
              return (
                <li key={c.uid} data-testid={`connection-${c.uid}`} className="rounded-lg border border-gray-200 p-3 dark:border-gray-800">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{other}</h3>
                        <span className="sr-only">Status:</span><Pill tone={st.tone}>{st.label}</Pill>
                      </div>
                      <p className="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400">{opened ? `Connection opened ${opened}` : 'Opened date not recorded'}</p>
                    </div>
                    {acts.canClose && onCloseConnection ? <CardMenu conn={c} other={other} onClose={onCloseConnection} /> : null}
                  </div>
                  <ul className="mt-2 space-y-1 text-xs text-gray-700 dark:text-gray-300" aria-label="Who has signed the NDA">
                    {[['You', c.i_signed_at], [other, c.they_signed_at]].map(([who, at]) => (
                      <li key={who} className="flex items-center gap-1.5">
                        {at
                          ? <Check size={13} className="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                          : <Circle size={13} className="text-gray-400" aria-hidden="true" />}
                        {who} {at ? `signed ${day(at)}` : who === 'You' ? 'have not signed' : 'has not signed'}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <p className={`text-xs ${email.shown ? 'text-gray-900 dark:text-gray-100' : 'text-gray-500 dark:text-gray-400'}`} data-testid={`connection-email-${c.uid}`}>
                      {email.shown ? <>Email: <a className="text-violet-700 underline dark:text-violet-300" href={`mailto:${email.text}`}>{email.text}</a></> : email.text}
                    </p>
                    {email.shown && c.status === 'active' ? <CopyEmail email={email.text} /> : null}
                  </div>
                  {c.status === 'closed' ? (
                    <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400" data-testid={`connection-closed-${c.uid}`}>
                      {closedLine(c)}
                    </p>
                  ) : null}
                  {lookingFor ? <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">Looking for: “{lookingFor}”</p> : null}
                  {onOpen ? (
                    <div className="mt-3">
                      <button type="button" className={acts.nda.primary ? PRIMARY : BTN} onClick={() => onOpen(c.uid)} data-testid={`connection-open-${c.uid}`}>
                        {acts.nda.label}
                      </button>
                    </div>
                  ) : null}
                  {acts.active && party && onOpen ? <NextStep conn={c} other={other} invite={invite} agreement={agreement} onInvite={onInvite} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}

const settle = (p) => p.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));

/**
 * The tab's container. The NDA drawer itself is mounted by the Team page (`CofounderNdaDrawer`), so a direct link
 * opens it with no company and no team read (TMN06J); `refresh` changes when the drawer signed, and reloads this.
 */
export default function CofounderMatchingPanel({ client = api, nda = cofounderNdaApi, projects = accountCompaniesApi, onBrowse, refresh = 0 }) {
  const [read, setRead] = useState({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [closing, setClosing] = useState(null);
  const [closeError, setCloseError] = useState('');
  const [invite, setInvite] = useState({ kind: 'idle' });
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const user = useAuth()?.user || null;
  const { company } = useActiveCompany();

  const load = useCallback(async () => {
    setRead((r) => (r.kind === 'ready' ? r : { kind: 'loading' }));
    const [me, sent, conns] = await Promise.all([
      settle(client.cofounderMe().catch((e) => {
        if (e?.status === 404) return null; // no profile yet: a state, not a failure
        throw e;
      })),
      settle(client.cofounderSentInterests()),
      settle(client.cofounderListConnections()),
    ]);
    if (!me.ok && !sent.ok && !conns.ok) {
      setRead({ kind: 'unreadable', message: me.error?.message || '' });
      return;
    }
    const failed = {};
    if (!me.ok) failed.listing = me.error?.message || '';
    if (!sent.ok) failed.sent = sent.error?.message || '';
    if (!conns.ok) failed.connections = conns.error?.message || '';
    setRead({
      kind: 'ready', failed,
      me: me.ok ? me.value : null,
      sent: sent.ok && Array.isArray(sent.value?.items) ? sent.value.items : [],
      connections: conns.ok && Array.isArray(conns.value?.items) ? conns.value.items : [],
    });
  }, [client]);
  useEffect(() => { load(); }, [load, refresh]);

  const hasActive = read.kind === 'ready' && read.connections.some((c) => c.status === 'active' && c.i_am_party !== false);
  useEffect(() => {
    if (!hasActive || invite.kind !== 'idle') return;
    setInvite({ kind: 'loading' });
    projects.projects()
      .then((r) => setInvite({ kind: 'ready', projects: projectsOf(r, company?.uid) }))
      .catch(() => setInvite({ kind: 'failed' }));
  }, [hasActive, invite.kind, projects, company?.uid]);

  const act = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); await load(); } catch (e) { setError(e?.message || 'That did not save.'); } finally { setBusy(false); }
  };
  const setConnection = (uid) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'cofounders');
    next.set('connection', uid);
    setSearchParams(next);
  };
  const confirmClose = async (reason) => {
    setBusy(true); setCloseError('');
    try {
      await nda.close(closing.uid, reason);
      const who = closing.counterparty?.name || 'the other founder';
      const both = !!(closing.i_signed_at && closing.they_signed_at);
      setClosing(null);
      setNotice(`Connection with ${who} closed.${both ? '' : ' Emails stay hidden.'}`);
      await load();
    } catch (e) {
      setCloseError(e?.message || 'The connection was not closed. Try again.');
    } finally { setBusy(false); }
  };

  return (
    <>
      <CofounderMatchingView
        read={read} busy={busy} error={error} notice={notice} onRetry={load} onBrowse={onBrowse}
        onUnlist={() => act(() => client.cofounderUnlistMe())}
        onRelist={() => act(() => client.cofounderUpsertMe({ ...read.me, listed: true }))}
        onWithdraw={(s) => act(() => client.cofounderWithdrawInterest(s.user_uid))}
        onOpen={setConnection}
        onCloseConnection={(c) => { setCloseError(''); setClosing(c); }}
        invite={invite} agreement={canOpenAgreement(user)}
        onInvite={(p, c) => navigate(invitePath(p.id, c.uid))}
      />
      {closing ? <CloseConnectionDialog conn={closing} busy={busy} error={closeError} onKeep={() => setClosing(null)} onConfirm={confirmClose} /> : null}
    </>
  );
}
