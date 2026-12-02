/**
 * D6139 part 2 (#6139) — the Accreditation tab: the verification letters
 * investors upload (owner answer A: a letter from a CPA, an attorney, a
 * broker-dealer or a registered adviser), read and decided by the fund team
 * over part 1's routes (`routes/trust_accreditation.ts`).
 *
 * - The list carries no file. Open letter reads the bytes into the page's
 *   own watermarked viewer (`KycViewer`, no download); the Worker logs it.
 * - Mark In review, Accept and Send back are the Worker's one decision route.
 *   Each asks for the authenticator code when the last check has lapsed
 *   (`request()` and `StepUpModal`), and a paused studio is refused.
 * - Accept is the only writer of `accreditation_v1 = satisfied`. Its period is
 *   HQ's (Renewals › How long a check lasts); this tab never computes a date.
 * - A reviewer is never offered their own letter's decisions.
 * - How long a letter is kept waits on #5510; the tab says it is not set.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { kycAccreditationApi } from '../../../lib/api/kycAccreditation.js';
import { kycGovernanceApi } from '../../../lib/api/kycGovernance.js';
import { useAuth } from '../../../hooks/useAuthSync';
import { reportError } from '../../../lib/log';
import { Lightbox, actionDanger, actionGhost, actionPrimary } from '../../../ui';
import Pill from '../../../ui/Pill.jsx';
import KycViewer from './KycViewer';
import { personHref } from './kycModel';
import {
  CHIPS, REASON_MAX, REASON_MIN, acceptLine, accreditationMonths, allowed, doneLine, letterRow, listLead,
  reasonProblem, refusalWord, retentionLine,
} from './accreditationModel';
import { BTN, CARD, Chip, EYE, FIELD, MUTED, ReadFailed } from './KycParts';

const CODE = 'A decision asks for your authenticator code when your last check has lapsed.';

function Decision({ title, testId, button, danger = false, ready = true, run, onClose, onDone, children }) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  const lock = useRef(false);
  const close = () => { if (!lock.current) onClose(); };
  const go = async () => {
    if (lock.current || !ready) return;
    lock.current = true; setBusy(true); setRefusal('');
    try { onDone(await run()); } catch (e) {
      reportError('KycAccreditation:decide', e);
      setRefusal(refusalWord(e));
    } finally { lock.current = false; setBusy(false); }
  };
  return (
    <Lightbox label={title} title={title} onClose={close} width={560} testId={testId}
      footer={(
        <div className="flex flex-col gap-2">
          {refusal && <p className="m-0 text-[12.5px] text-red-700 dark:text-red-300" role="alert" data-testid={`${testId}-refused`}>{refusal}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={actionGhost} onClick={close} disabled={busy}>Cancel</button>
            <button type="button" className={danger ? actionDanger : actionPrimary} onClick={go} disabled={!ready || busy} data-testid={`${testId}-go`}>{busy ? 'Saving…' : button}</button>
          </div>
        </div>
      )}>
      <div className="flex flex-col gap-3 text-[13px]">
        {children}
        <p className={`m-0 text-[12px] ${MUTED}`}>{CODE} Recorded under your name.</p>
      </div>
    </Lightbox>
  );
}

function SendBack({ row, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const problem = reasonProblem(reason);
  return (
    <Decision title={`Send ${row.who}’s letter back?`} testId="kyc-accr-sendback" button="Send back" danger ready={!problem}
      run={() => kycAccreditationApi.decide(row.id, { decision: 'send_back', reason: reason.trim() })} onClose={onClose} onDone={onDone}>
      <p className="m-0">The letter is not accepted. A requirement it put in review is waiting again, and they can upload a new letter.</p>
      <label className="flex flex-col gap-1">
        <span className={EYE}>Why · the member reads this</span>
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={REASON_MAX} className={`${FIELD} w-full`} data-testid="kyc-accr-sendback-reason" />
        <span className={`text-[12px] ${reason.trim() && problem ? 'text-red-700 dark:text-red-300' : MUTED}`} data-testid="kyc-accr-sendback-hint">
          {reason.trim() && problem ? problem : `${REASON_MIN} to ${REASON_MAX} characters.`}
        </span>
      </label>
    </Decision>
  );
}

function Letter({ l, viewerId, onOpen, onAsk }) {
  const row = letterRow(l);
  const can = allowed(l, viewerId);
  return (
    <li className={`${CARD} flex flex-col gap-2 p-3`} data-testid="kyc-accr-row">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          {row.memberId != null
            ? <Link to={personHref(row.memberId)} className="text-[14px] font-bold text-axal-ink hover:underline dark:text-gray-100" data-testid={`kyc-accr-who-${row.id}`}>{row.who}</Link>
            : <span className="text-[14px] font-bold" data-testid={`kyc-accr-who-${row.id}`}>{row.who}</span>}
          <span className={`text-[12.5px] ${MUTED}`} data-testid={`kyc-accr-basis-${row.id}`}>{row.basis} · uploaded {row.uploaded} · {row.file}</span>
        </div>
        <Pill tone={row.tone} data-testid={`kyc-accr-state-${row.id}`}>{row.state}</Pill>
      </div>
      {(row.decided || row.kept) && (
        <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid={`kyc-accr-decided-${row.id}`}>{[row.decided, row.kept].filter(Boolean).join(' · ')}</p>
      )}
      {row.reason && <p className="m-0 text-[12.5px]" data-testid={`kyc-accr-reason-${row.id}`}>Reason given: {row.reason}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN} onClick={() => onOpen(row)} data-testid={`kyc-accr-open-${row.id}`}>Open letter</button>
        {can.start && <button type="button" className={BTN} onClick={() => onAsk('start', row)} data-testid={`kyc-accr-start-${row.id}`}>Mark In review</button>}
        {can.accept && <button type="button" className={BTN} onClick={() => onAsk('accept', row)} data-testid={`kyc-accr-accept-${row.id}`}>Accept</button>}
        {can.sendBack && <button type="button" className={BTN} onClick={() => onAsk('sendBack', row)} data-testid={`kyc-accr-sendback-${row.id}`}>Send back</button>}
        {can.own && ['submitted', 'in_review'].includes(row.status) && <span className={`text-[12px] ${MUTED}`} data-testid={`kyc-accr-own-${row.id}`}>Your own letter. Another reviewer decides it.</span>}
      </div>
    </li>
  );
}

export default function KycAccreditation({ me: meProp = null }) {
  const auth = useAuth();
  const me = meProp || auth?.user || null;
  const [chip, setChip] = useState('open');
  const [read, setRead] = useState({ kind: 'loading', data: null });
  const [months, setMonths] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [ask, setAsk] = useState(null);
  const [done, setDone] = useState('');

  const load = useCallback(async (which) => {
    setRead((r) => ({ kind: 'loading', data: r.data }));
    try { setRead({ kind: 'ok', data: await kycAccreditationApi.letters(which) }); } catch (e) {
      reportError('KycAccreditation:list', e);
      setRead({ kind: 'failed', data: null, detail: e?.message || null });
    }
  }, []);
  useEffect(() => { load(chip); }, [chip, load]);
  useEffect(() => {
    let live = true;
    kycGovernanceApi.kycPeriods().then((p) => { if (live) setMonths(accreditationMonths(p)); }).catch((e) => reportError('KycAccreditation:periods', e));
    return () => { live = false; };
  }, []);

  const finish = (result) => { setDone(doneLine(result, ask.row)); setAsk(null); load(chip); };
  const items = read.data?.items || [];

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="kyc-accreditation">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-[16px] font-extrabold">Accreditation letters</h2>
        <p className={`m-0 text-[12.5px] ${MUTED}`}>Letters investors upload from a CPA, an attorney, a broker-dealer or a registered adviser. Accepting one meets their accreditation requirement. Every look and every decision is recorded.</p>
      </div>
      <div role="tablist" aria-label="Which letters" className="flex flex-wrap gap-2">
        {CHIPS.map((c) => <Chip key={c.key} on={chip === c.key} onClick={() => { setDone(''); setChip(c.key); }} testId={`kyc-accr-chip-${c.key}`}>{c.label}</Chip>)}
      </div>
      {done && <p className="m-0 text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300" role="status" data-testid="kyc-accr-done">{done}</p>}
      {read.kind === 'loading' && !read.data && <p className={`m-0 text-[13px] ${MUTED}`}>Reading the letters…</p>}
      {read.kind === 'failed' && <ReadFailed what="The accreditation letters" detail={read.detail} onRetry={() => load(chip)} testId="kyc-accr-failed" />}
      {read.data && (
        <>
          <p className="m-0 text-[13px]" data-testid="kyc-accr-lead">{listLead(items, chip)}</p>
          {items.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {items.map((l) => <Letter key={l.id} l={l} viewerId={me?.id ?? null} onOpen={setViewing} onAsk={(kind, row) => { setDone(''); setAsk({ kind, row }); }} />)}
            </ul>
          )}
          <p className={`m-0 text-[12px] ${MUTED}`} data-testid="kyc-accr-retention">{retentionLine(read.data.retention)}</p>
        </>
      )}
      {viewing && (
        <KycViewer userId={null} doc={{ id: viewing.id, title: `${viewing.who} · ${viewing.basis}` }} viewer={me?.name || null}
          fetchDoc={() => kycAccreditationApi.letterBlob(viewing.id)} onClose={() => setViewing(null)} />
      )}
      {ask?.kind === 'start' && (
        <Decision title={`Mark ${ask.row.who}’s letter In review?`} testId="kyc-accr-startdlg" button="Mark In review"
          run={() => kycAccreditationApi.decide(ask.row.id, { decision: 'in_review' })} onClose={() => setAsk(null)} onDone={finish}>
          <p className="m-0">Nothing is decided yet. Other reviewers see that you are reading it.</p>
        </Decision>
      )}
      {ask?.kind === 'accept' && (
        <Decision title={`Accept ${ask.row.who}’s letter?`} testId="kyc-accr-acceptdlg" button="Accept"
          run={() => kycAccreditationApi.decide(ask.row.id, { decision: 'accept' })} onClose={() => setAsk(null)} onDone={finish}>
          <p className="m-0" data-testid="kyc-accr-accept-line">{acceptLine(ask.row, months)}</p>
          <p className={`m-0 text-[12.5px] ${MUTED}`}>Accept only a letter from a CPA, an attorney, a broker-dealer or a registered adviser that says they are accredited.</p>
        </Decision>
      )}
      {ask?.kind === 'sendBack' && <SendBack row={ask.row} onClose={() => setAsk(null)} onDone={finish} />}
    </div>
  );
}
