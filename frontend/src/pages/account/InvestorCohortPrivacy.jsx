/**
 * D9814 (#9814) — Account › Privacy › Investors and your cohort, the founder's
 * side of Investor cohort access (D959), built to the canvas
 * `design/incoming/Account v2 Investor Cohort Privacy Page.dc.html` (D4955-p2,
 * boards AC-12 to AC-19). Mounted under the Privacy label beside the mentor
 * card (`CohortAdvisorAccessCard`), which stays where it is.
 *
 * Two lists, each read and failing on its own (AC-16):
 *   - Investors who can see your venture (AC-12): each row's status and Hide
 *     from this investor, with an inline confirm, or Show again. Hiding is per
 *     investor across every cohort and keeps the first date (the Worker's
 *     `setFounderVisibility`). A row changes only when the Worker answers.
 *   - Introduction requests (AC-13): waiting first, then newest. Accept and
 *     Decline are final (AC-14); the investor's email shows only after Accept.
 * ◇ marks what the Worker does not serve yet (D4955-p2, Backend required):
 * the reason an investor cannot see the founder, and Eadwyn's first-email
 * proposal, which is drawn as ◇ and is never a working control (#5130).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Card from './AccountCard.jsx';
import { DataState, usePhoneWidth } from '../../ui';
import { founderCohortAccessApi } from '../../lib/api/investorCohortsFounder.js';
import {
  accessStateOf, accessSummary, dayLabel, decideIntro, emailOf, mailtoOf, messageOf, readList,
  saveVisibility, sortIntros, waitingCount,
} from './investorCohortPrivacyModel.js';

const BTN = 'inline-flex items-center justify-center rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const BTN_P = 'inline-flex items-center justify-center rounded-lg border border-violet-700 bg-violet-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-800 disabled:opacity-50 dark:border-violet-500 dark:bg-violet-600 dark:hover:bg-violet-500';
const BTN_T = 'inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-xs font-semibold text-violet-700 hover:underline dark:text-violet-300';
const SUB = 'text-xs text-gray-500 dark:text-gray-400';
const tall = (phone) => (phone ? ' min-h-[44px]' : '');

/** ◇ — a value or control the Worker does not serve yet (D4955-p2). Never a working control. */
export function BackendTag({ children }) {
  return (
    <span title="Needs backend work" className="inline-flex items-center gap-1 rounded border border-dashed border-gray-400 px-1.5 py-px text-[11px] font-semibold text-gray-600 dark:border-gray-500 dark:text-gray-300">
      <span aria-hidden="true">◇</span>{children}
    </span>
  );
}

const CHIP = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
  pd: 'border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-700 dark:bg-violet-950/40 dark:text-violet-300',
  mu: 'border-gray-300 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300',
  hd: 'border-gray-400 bg-gray-50 text-gray-800 dark:border-gray-500 dark:bg-gray-800 dark:text-gray-200',
  fl: 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300',
};
const GLYPH = { ok: '✓', pd: '◷', mu: '○', hd: '⊘', fl: '✕' };
export function Status({ kind, children, role }) {
  return (
    <span role={role} className={`inline-flex w-fit items-center gap-1 rounded-full border px-2 py-px text-[11px] font-bold ${CHIP[kind]}`}>
      <span aria-hidden="true">{GLYPH[kind]}</span>{children}
    </span>
  );
}

function AccessStatus({ item }) {
  const s = accessStateOf(item);
  if (s === 'see') return <Status kind="ok">Can see now</Status>;
  if (s === 'hidden') return <Status kind="hd">Hidden by you since {dayLabel(item.hidden_at) || 'a date not recorded'}</Status>;
  if (s === 'ended') return <Status kind="mu">Ended {dayLabel(item.ended_at) || ''}</Status>;
  return (
    <span className="flex flex-col gap-1">
      <Status kind="mu">Cannot see now</Status>
      <BackendTag>Reason not served by /founder/access yet</BackendTag>
    </span>
  );
}

function Who({ name, firm, cohort }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <b className="text-sm text-gray-900 dark:text-gray-100">{name || <DataState state="not_recorded" reason="Name not recorded" reasonVisible={false}>Name not recorded</DataState>}</b>
      {firm ? <span className={SUB}>{firm}</span> : null}
      {cohort ? <span className={`${SUB} font-mono`}>{cohort}</span> : null}
    </div>
  );
}

/** One investor's control, with its own save state (AC-12, AC-16). */
function AccessControl({ item, save, confirming, phone, onHide, onShow, onConfirm, onCancel }) {
  const s = accessStateOf(item);
  const id = item.investor_user_id;
  if (save?.kind === 'saving') {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN + tall(phone)} aria-disabled="true" disabled>{save.visible ? 'Showing…' : 'Hiding…'}</button>
        <span role="status" className={SUB}>Saving</span>
      </span>
    );
  }
  if (confirming) return null;
  const failed = save?.kind === 'failed';
  if (s === 'hidden') {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN + tall(phone)} onClick={() => onShow(id)}>Show again</button>
        {failed && save.visible ? <><Status kind="fl" role="alert">Still hidden · save failed</Status><button type="button" className={BTN_T + tall(phone)} onClick={() => onShow(id)}>Try again</button></> : null}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button type="button" className={BTN + tall(phone)} onClick={() => onHide(id)}>Hide from this investor</button>
      {failed && !save.visible ? <><Status kind="fl" role="alert">Not hidden · save failed</Status><button type="button" className={BTN_T + tall(phone)} onClick={() => onConfirm(id)}>Try again</button></> : null}
      {save?.kind === 'saved' ? <span role="status" className={SUB}>Saved</span> : null}
      {s === 'ended' && !failed ? <span className={SUB}>also hides you from a later grant</span> : null}
    </span>
  );
}

function ConfirmHide({ item, phone, onConfirm, onCancel }) {
  const name = item.investor_name || 'This investor';
  return (
    <div role="group" aria-label={`Confirm hiding from ${name}`} className="flex flex-col gap-2 rounded-lg border border-violet-200 bg-violet-50 p-3 dark:border-violet-800 dark:bg-violet-950/30">
      <b className="text-sm text-gray-900 dark:text-gray-100">{name} will stop seeing your venture. They are not told you hid.</b>
      <span className={SUB}>Applies to every cohort you are in · you can show again at any time</span>
      <span className={`flex gap-2 ${phone ? 'flex-col' : ''}`}>
        <button type="button" className={BTN_P + tall(phone)} onClick={() => onConfirm(item.investor_user_id)}>Hide</button>
        <button type="button" className={BTN_T + tall(phone)} onClick={onCancel}>Cancel</button>
      </span>
    </div>
  );
}

/** AC-12: Investors who can see your venture. Exported for the tests, which render it with fixed props. */
export function AccessList({ read, saves = {}, confirmFor = null, phone = false, onHide, onShow, onConfirm, onCancel, onRetry }) {
  const title = 'Investors who can see your venture';
  if (read.status === 'loading') {
    return (
      <Card title={title}>
        <div aria-busy="true" className="flex flex-col gap-3" data-testid="ica-access-loading">
          {[0, 1, 2].map((i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_120px] gap-3">
              <span className="h-3.5 rounded bg-gray-100 dark:bg-gray-800" /><span className="h-3.5 rounded bg-gray-100 dark:bg-gray-800" /><span className="h-7 rounded bg-gray-100 dark:bg-gray-800" />
            </div>
          ))}
          <span role="status" className={SUB}>Reading who can see your venture…</span>
        </div>
      </Card>
    );
  }
  if (read.status === 'refused') {
    return (
      <Card title={title}>
        <DataState state="refused" size="block" claim="Sign in to see who can see your venture. Your session has ended." />
      </Card>
    );
  }
  if (read.status !== 'ready') {
    return (
      <Card title={title}>
        <div data-testid="ica-access-unreadable">
          <DataState state="unavailable" size="block" what="Who can see your venture" claim="This is not a claim that no investor has access. Your requests below still work." onRetry={onRetry} retryLabel="Try again" />
        </div>
      </Card>
    );
  }
  const items = read.items;
  if (items.length === 0) {
    return (
      <Card title={title}>
        <div data-testid="ica-access-empty" className="flex flex-col gap-1">
          <b className="text-sm text-gray-900 dark:text-gray-100">No investor has access to your cohort</b>
          <span className={SUB}>If HQ gives one access, you are told here and by notice. No action needed.</span>
        </div>
      </Card>
    );
  }
  return (
    <Card title={title} description={`Open access first · ${accessSummary(items)}`}>
      <ul className="divide-y divide-gray-200 dark:divide-gray-700" data-testid="ica-access">
        {items.map((it) => {
          const key = `${it.investor_user_id}-${it.cohort_cycle_id}-${it.granted_at}`;
          const confirming = confirmFor === it.investor_user_id && accessStateOf(it) !== 'hidden';
          return (
            <li key={key} data-investor={it.investor_user_id} data-state={accessStateOf(it)}
              className={`py-3 ${phone ? 'flex flex-col gap-2' : 'grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] items-start gap-4'}`}>
              <Who name={it.investor_name} firm={it.firm} cohort={it.cohort_label} />
              <div className="flex flex-col gap-1">
                <AccessStatus item={it} />
                <span className={SUB}>Granted {dayLabel(it.granted_at) || 'on a date not recorded'} · Last day {dayLabel(it.ends_at) || 'not recorded'}</span>
              </div>
              {confirming
                ? <ConfirmHide item={it} phone={phone} onConfirm={onConfirm} onCancel={onCancel} />
                : <AccessControl item={it} save={saves[it.investor_user_id]} phone={phone} onHide={onHide} onShow={onShow} onConfirm={onConfirm} onCancel={onCancel} />}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Eadwyn's first-email proposal (AC-13): drawn as ◇ until the draft route and #5130's run exist. Not a control. */
function EadwynProposalPending() {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-gray-300 p-2.5 dark:border-gray-600" data-testid="ica-eadwyn-pending">
      <span aria-hidden="true" className="grid h-5 w-5 place-items-center rounded-full bg-violet-100 text-[11px] font-bold text-violet-800 dark:bg-violet-950 dark:text-violet-200">E</span>
      <span className="text-xs font-semibold text-gray-800 dark:text-gray-200">Eadwyn proposal · first email</span>
      <BackendTag>Draft route not built (#5130)</BackendTag>
    </div>
  );
}

function IntroRow({ intro, decideState, phone, onAsk, onRetry, focusCopy }) {
  const state = intro.state ?? 'pending';
  const msg = messageOf(intro);
  const email = emailOf(intro);
  const mailto = mailtoOf(intro);
  const inv = intro.investor || {};
  const [copied, setCopied] = useState(false);
  const copyRef = useRef(null);
  useEffect(() => { if (focusCopy && copyRef.current) copyRef.current.focus(); }, [focusCopy]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(email); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <li className="flex flex-col gap-2 py-3" data-intro={intro.uid} data-state={state}>
      <div className={`flex gap-2 ${phone ? 'flex-col' : 'items-start justify-between'}`}>
        <div className="min-w-0">
          <b className="text-sm text-gray-900 dark:text-gray-100">{inv.name || <DataState state="not_recorded" reasonVisible={false}>Name not recorded</DataState>}</b>
          {inv.firm ? <span className="text-[13px] text-gray-500 dark:text-gray-400"> · {inv.firm}</span> : null}
          <div className={SUB}>{intro.cohort_label} · asked {dayLabel(intro.created_at) || 'on a date not recorded'}</div>
        </div>
        {state === 'pending' ? <Status kind="pd">Waiting for you</Status>
          : state === 'accepted' ? <Status kind="ok">Accepted {dayLabel(intro.decided_at) || ''}</Status>
            : <Status kind="hd">Declined {dayLabel(intro.decided_at) || ''}</Status>}
      </div>
      {msg
        ? <blockquote className="whitespace-pre-wrap border-l-[3px] border-gray-300 bg-gray-50 px-2.5 py-2 text-[13px] leading-relaxed text-gray-800 dark:border-gray-600 dark:bg-gray-800/60 dark:text-gray-200">{msg}</blockquote>
        : <p className="text-[12.5px] italic text-gray-500 dark:text-gray-400">No message</p>}
      {state === 'pending' ? (
        decideState?.kind === 'failed' ? (
          <span className="flex flex-wrap items-center gap-2">
            <Status kind="fl" role="alert">Your answer was not saved</Status>
            <button type="button" className={BTN_P + tall(phone)} onClick={() => onRetry(intro.uid)}>Try again</button>
          </span>
        ) : (
          <span className={`flex gap-2 ${phone ? 'flex-col' : 'flex-wrap items-center'}`}>
            <button type="button" className={BTN_P + tall(phone)} onClick={(e) => onAsk(intro.uid, true, e.currentTarget)}>Accept</button>
            <button type="button" className={BTN + tall(phone)} onClick={(e) => onAsk(intro.uid, false, e.currentTarget)}>Decline</button>
            <span className={SUB}>once, final</span>
          </span>
        )
      ) : null}
      {state === 'accepted' ? (
        <>
          {email ? (
            <span className={`flex gap-2 ${phone ? 'flex-col' : 'flex-wrap items-center'}`} data-testid="ica-email">
              <span className="rounded border border-gray-200 bg-gray-50 px-2 py-1 font-mono text-xs text-gray-900 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100">{email}</span>
              <button type="button" ref={copyRef} className={BTN + tall(phone)} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
              <a className={BTN + tall(phone)} href={mailto}>Write to them</a>
              <span className={SUB}>opens your mail app · you write first</span>
            </span>
          ) : decideState?.emailUnread ? (
            <DataState state="unavailable" what="Their email address" claim="Your answer was saved." />
          ) : (
            <DataState state="not_recorded" reason="Their email address is not recorded on their account." />
          )}
          <EadwynProposalPending />
        </>
      ) : null}
    </li>
  );
}

/** AC-13: Introduction requests. Exported for the tests. */
export function IntroList({ read, decides = {}, banner = null, phone = false, onAsk, onRetry, onRetryRead, focusCopyUid = null }) {
  const title = 'Introduction requests';
  if (read.status === 'loading') {
    return (
      <Card title={title}>
        <div aria-busy="true" className="flex flex-col gap-2" data-testid="ica-intros-loading">
          <span className="h-3.5 w-3/5 rounded bg-gray-100 dark:bg-gray-800" /><span className="h-10 rounded bg-gray-100 dark:bg-gray-800" /><span className="h-7 w-1/2 rounded bg-gray-100 dark:bg-gray-800" />
          <span className={SUB}>No Accept or Decline until the read returns.</span>
        </div>
      </Card>
    );
  }
  if (read.status === 'refused') {
    return <Card title={title}><DataState state="refused" size="block" claim="Sign in to see your introduction requests. Your session has ended." /></Card>;
  }
  if (read.status !== 'ready') {
    return (
      <Card title={title}>
        <div data-testid="ica-intros-unreadable">
          <DataState state="unavailable" size="block" what="Your introduction requests" claim="This is not a claim that there are no requests. The access list above still works." onRetry={onRetryRead} retryLabel="Try again" />
        </div>
      </Card>
    );
  }
  const items = sortIntros(read.items);
  const waiting = waitingCount(items);
  return (
    <Card title={title} description={items.length ? `Waiting ones first, then newest · ${waiting} waiting for you` : null}>
      {banner ? <DecideBanner banner={banner} /> : null}
      {items.length === 0 ? (
        <div data-testid="ica-intros-empty" className="flex flex-col gap-1">
          <b className="text-sm text-gray-900 dark:text-gray-100">No investor has asked for an introduction</b>
          <span className={SUB}>Requests appear here and by notice.</span>
        </div>
      ) : (
        <ul className="divide-y divide-gray-200 dark:divide-gray-700" data-testid="ica-intros">
          {items.map((i) => (
            <IntroRow key={i.uid} intro={i} decideState={decides[i.uid]} phone={phone} onAsk={onAsk} onRetry={onRetry} focusCopy={focusCopyUid === i.uid} />
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">Contact goes one way: the investor never receives your address here. After you accept, you write to them first; they are told you accepted by notice.</p>
    </Card>
  );
}

/** AC-14B's banners: 409 already_decided, 404 intro_not_found, and the announcement after Accept. */
export function DecideBanner({ banner }) {
  if (banner.kind === 'already_decided') {
    return <div role="alert" className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[12.5px] text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"><b>You already answered this request</b><p>Nothing changed. The row shows your answer.</p></div>;
  }
  if (banner.kind === 'not_found') {
    return <div role="alert" className="mb-3 rounded-lg border border-gray-300 bg-gray-50 p-3 text-[12.5px] text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"><b>This request no longer exists</b><p>Nothing was saved. The list was read again.</p></div>;
  }
  if (banner.kind === 'saved') {
    return <p role="status" className="mb-3 text-xs text-gray-600 dark:text-gray-300">{banner.text}</p>;
  }
  return null;
}

/** AC-14: the decide dialog; a bottom sheet on a phone (AC-17c). Exported for the tests. */
export function DecideDialog({ intro, accepted, busy, phone, onCancel, onConfirm }) {
  const headRef = useRef(null);
  useEffect(() => { headRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);
  const inv = intro.investor || {};
  const title = accepted ? `Accept ${inv.name ? `${inv.name}’s` : 'this'} request?` : 'Decline?';
  const body = accepted
    ? 'You will see their email address and write to them first. They are told you accepted. You cannot change this answer.'
    : 'They are told you declined. You cannot change this answer.';
  const ok = accepted ? 'Accept' : 'Decline';
  return (
    <div className={`fixed inset-0 z-50 flex bg-gray-900/40 dark:bg-black/60 ${phone ? 'items-end' : 'items-center justify-center'}`}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="ica-decide-title" aria-describedby="ica-decide-body"
        className={`flex flex-col gap-3 bg-white p-5 shadow-xl dark:bg-gray-900 ${phone ? 'w-full rounded-t-2xl' : 'w-[480px] max-w-[92vw] rounded-xl border border-gray-200 dark:border-gray-700'}`}>
        <div className="flex items-start justify-between gap-2">
          <h2 id="ica-decide-title" ref={headRef} tabIndex={-1} className="text-base font-bold text-gray-900 outline-none dark:text-gray-100">{title}</h2>
          <button type="button" aria-label="Close" className={BTN_T + tall(phone)} onClick={onCancel} disabled={busy}>✕</button>
        </div>
        <div id="ica-decide-body" className="flex flex-col gap-1.5">
          <p className="text-[13px] leading-relaxed text-gray-800 dark:text-gray-200">{body}</p>
          <p className={SUB}>{[inv.name, inv.firm, intro.cohort_label].filter(Boolean).join(' · ')}</p>
        </div>
        <div className={`flex gap-2 ${phone ? 'flex-col-reverse' : 'justify-end'}`}>
          <button type="button" className={BTN + tall(phone)} onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className={BTN_P + tall(phone)} onClick={onConfirm} aria-disabled={busy || undefined} disabled={busy}>{busy ? 'Saving…' : ok}</button>
        </div>
      </div>
    </div>
  );
}

/** The group: both lists, each read on its own. */
export default function InvestorCohortPrivacy({ api = founderCohortAccessApi }) {
  const phone = usePhoneWidth();
  const [access, setAccess] = useState({ status: 'loading', items: null });
  const [intros, setIntros] = useState({ status: 'loading', items: null });
  const [saves, setSaves] = useState({});
  const [confirmFor, setConfirmFor] = useState(null);
  const [decides, setDecides] = useState({});
  const [asking, setAsking] = useState(null); // { uid, accepted, busy }
  const [banner, setBanner] = useState(null);
  const [focusCopyUid, setFocusCopyUid] = useState(null);
  const opener = useRef(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const loadAccess = useCallback(async () => {
    setAccess({ status: 'loading', items: null });
    const r = await readList(api.access);
    if (live.current) setAccess(r);
  }, [api]);
  const loadIntros = useCallback(async () => {
    setIntros({ status: 'loading', items: null });
    const r = await readList(api.intros);
    if (live.current) setIntros(r);
  }, [api]);
  useEffect(() => { loadAccess(); loadIntros(); }, [loadAccess, loadIntros]);

  const setVisible = async (investorUserId, visible) => {
    setConfirmFor(null);
    setSaves((s) => ({ ...s, [investorUserId]: { kind: 'saving', visible } }));
    const { items, outcome } = await saveVisibility(api, access.items, investorUserId, visible);
    if (!live.current) return;
    setAccess({ status: 'ready', items });
    setSaves((s) => ({ ...s, [investorUserId]: outcome.kind === 'reread' ? undefined : outcome }));
    if (outcome.kind === 'reread') loadAccess();
  };

  const ask = (uid, accepted, el) => { opener.current = el || null; setBanner(null); setAsking({ uid, accepted, busy: false }); };
  const cancel = useCallback(() => {
    setAsking(null);
    opener.current?.focus?.();
  }, []);
  const confirm = async () => {
    if (!asking) return;
    const { uid, accepted } = asking;
    setAsking({ ...asking, busy: true });
    const before = intros.items;
    const { intros: next, outcome } = await decideIntro(api, before, uid, accepted);
    if (!live.current) return;
    setAsking(null);
    setIntros({ status: 'ready', items: next });
    setDecides((d) => ({ ...d, [uid]: outcome }));
    if (outcome.kind === 'saved') {
      const name = before.find((i) => i.uid === uid)?.investor?.name;
      setBanner({ kind: 'saved', text: outcome.state === 'accepted' ? `Accepted. ${name ? `${name}’s` : 'Their'} email address is now shown.` : 'Declined. They are told you declined.' });
      if (outcome.state === 'accepted') setFocusCopyUid(uid);
    } else if (outcome.kind === 'already_decided' || outcome.kind === 'not_found') {
      setBanner({ kind: outcome.kind });
    } else {
      opener.current?.focus?.();
    }
  };
  const retryDecide = (uid) => {
    const accepted = decides[uid]?.accepted;
    setDecides((d) => ({ ...d, [uid]: undefined }));
    setAsking({ uid, accepted: accepted !== false, busy: false });
  };

  const askingIntro = asking && intros.status === 'ready' ? intros.items.find((i) => i.uid === asking.uid) : null;
  return (
    <section aria-labelledby="ica-group" className="flex flex-col gap-3" id="investors-and-your-cohort" data-testid="investor-cohort-privacy">
      <div>
        <h3 id="ica-group" className="text-base font-bold text-gray-900 dark:text-gray-100">Investors and your cohort</h3>
        <p className="mt-0.5 max-w-[720px] text-[13px] text-gray-500 dark:text-gray-400">
          HQ can give a verified investor access to your Lab cohort. They read your venture’s summary and weekly progress after signing an NDA. They never see your email address.
        </p>
      </div>
      <AccessList read={access} saves={saves} confirmFor={confirmFor} phone={phone}
        onHide={(id) => setConfirmFor(id)} onShow={(id) => setVisible(id, true)}
        onConfirm={(id) => setVisible(id, false)} onCancel={() => setConfirmFor(null)} onRetry={loadAccess} />
      <IntroList read={intros} decides={decides} banner={banner} phone={phone} onAsk={ask} onRetry={retryDecide} onRetryRead={loadIntros} focusCopyUid={focusCopyUid} />
      {askingIntro ? <DecideDialog intro={askingIntro} accepted={asking.accepted} busy={asking.busy} phone={phone} onCancel={cancel} onConfirm={confirm} /> : null}
    </section>
  );
}
