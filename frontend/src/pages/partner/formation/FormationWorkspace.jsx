/**
 * D6712 (#6712): Formation, for the staff of a formation partner firm. Boards FORM-01, FORM-02, FORM-06, FORM-07 and
 * their phone and dark frames of the "Formation Partner Workspace" canvas (D6722); the case file is `CaseFile.jsx`.
 *
 * The firm sees only its own offers and cases. An offer carries no name and no document. The Worker decides who may read
 * and do what (D6711); a refusal is drawn, and a failed read is never an empty list.
 */
import React, { useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Sheet } from '../../../ui';
import { partnerFormationApi } from '../../../lib/api/partnerFormation';
import {
  DECLINE_REASONS, STAGE_WORDS, VIEWS, WAITING_WORDS, ageBand, ageWord, countryWord, fmtDay, inView, licenceDays, oldestOnUs, timeLeft, words, writeProblem,
} from './formationWorkModel';
import { BTN, Chip, Facts, Field, LINK, MUTED, Notice, PRIMARY, ReadGate, Refused, Section, orNot, useRead } from './parts';
import CaseFile from './CaseFile';

const TABS = [['offers', 'Case offers', '/partner/formation'], ['cases', 'My cases', '/partner/formation/cases'], ['firm', 'Our firm', '/partner/formation/firm']];
const PARTNER_SERVICE = { formation: 'Formation filings' };
const serviceWord = (s) => PARTNER_SERVICE[s] ?? words(s);

export default function FormationWorkspace({ tab }) {
  const { uid } = useParams();
  return <main className="mx-auto flex w-full max-w-6xl flex-col gap-4" data-testid="fpw">{tab === 'case' ? <CaseFile key={uid} uid={uid} /> : <Desk tab={tab} />}</main>;
}

/**
 * The three tabs, behind the firm read. The Worker answers a partner who is in no firm with empty lists, not a refusal,
 * so an empty list proves nothing about membership: only the firm read does.
 */
function Desk({ tab }) {
  const firm = useRead(partnerFormationApi.firm, 'firm');
  const shut = ['off', 'not_member', 'refused', 'loading'].includes(firm.status);
  const outside = firm.status === 'ready' && firm.data.firms.length === 0;
  // The Worker lists offers and cases for a verified firm only, so any other firm's empty list is not none.
  const suspended = (firm.data?.firms ?? []).filter((f) => f.status !== 'verified');
  const props = { unread: firm.status !== 'ready', suspended, all: suspended.length > 0 && suspended.length === firm.data.firms.length };
  return (
    <>
          <header>
            <h1 className="text-2xl font-extrabold tracking-tight text-axal-ink dark:text-gray-100">Formation</h1>
            <p className={`mt-1 max-w-3xl ${MUTED}`}>Cases Axal has assigned to your firm. You file; Axal VC does not. You see only your firm’s cases, and only what each founder agreed to share with your firm.</p>
            {!shut && !outside && <nav aria-label="Formation" className="mt-3 flex gap-1 overflow-x-auto border-b border-axal-hairline dark:border-gray-800">
              {TABS.map(([key, label, to]) => (
                <Link key={key} to={to} aria-current={key === tab ? 'page' : undefined}
                  className={`inline-flex min-h-[44px] shrink-0 items-center border-b-2 px-3 text-[13px] font-semibold ${key === tab ? 'border-violet-700 text-axal-ink dark:border-violet-400 dark:text-gray-100' : 'border-transparent text-axal-muted dark:text-gray-400'}`}>{label}</Link>
              ))}
            </nav>}
          </header>
          {outside ? <Refused /> : shut ? <ReadGate read={firm} what="your firm’s record" /> : (
            <>
              <Notices />
              {firm.status === 'unreadable' && <ReadGate read={firm} what="your firm’s record" />}
              {suspended.length > 0 && <Suspended firms={suspended} alone={props.all && suspended.length === 1} />}
              {tab === 'offers' && <Offers {...props} />}
              {tab === 'cases' && <Cases {...props} />}
              {tab === 'firm' && firm.status === 'ready' && <Firm firms={firm.data.firms} />}
            </>
          )}
    </>
  );
}

const NOTICE = {
  deletion_request: ['Axal asked your firm to delete what it holds for a case', 'Acknowledge the deletion request'],
  return_request: ['Axal asked your firm to return what it holds for a case', 'Acknowledge the return request'],
};

/** The deletion and return requests nobody at the firm has acknowledged. The case may no longer open: its assignment ended. */
function Notices() {
  const read = useRead(partnerFormationApi.notices, 'notices');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  if (read.status === 'unreadable') return <ReadGate read={read} what="deletion and return requests" />;
  const acknowledge = async (uid) => {
    setBusy(uid); setError(null);
    try { await partnerFormationApi.acknowledgeNotice(uid); } catch (e) { setError({ uid, ...writeProblem(e) }); }
    setBusy(null); read.reload();
  };
  return (read.data?.notices ?? []).filter((n) => !n.acknowledged_at).map((n) => {
    const [title, action] = NOTICE[n.kind] ?? [words(n.kind), 'Acknowledge'];
    return (
      <Notice key={n.uid} tone="warn" title={title} testid="fpw-notice" action={<button type="button" className={BTN} disabled={busy != null} onClick={() => acknowledge(n.uid)}>{busy === n.uid ? 'Saving…' : action}</button>}>
        <span className="break-all font-mono">{n.case_uid}</span> · sent {fmtDay(n.sent_at ?? n.requested_at)}. Acknowledging tells Axal your firm has the request.
        {error?.uid === n.uid && <b role="alert" className="block">{error.text}</b>}
      </Notice>
    );
  });
}

const Unsure = () => <p className={MUTED} data-testid="fpw-unsure">Nothing is listed. Your firm’s record could not be read, so this list may not be complete.</p>;

function Offers({ unread, all }) {
  const read = useRead(partnerFormationApi.offers, 'offers');
  const [open, setOpen] = useState(null);
  const [done, setDone] = useState(null);
  return (
    <>
      {done && <Notice tone="ok" title={done.answer === 'accept' ? 'Accepted. The case is in My cases.' : 'Declined. The case went back to Axal.'} action={done.answer === 'accept' && <Link className={BTN} to={`/partner/formation/cases/${done.uid}`}>Open the case</Link>} testid="fpw-answered" />}
      <ReadGate read={read} what="your case offers">
        {({ offers }) => (offers.length === 0
          ? unread ? <Unsure /> : all ? <p className={MUTED}>No case is offered to your firm now. This does not mean there are none.</p> : <Section title="No offers right now" testid="fpw-no-offers"><p className={MUTED}>Axal offers cases for the forms you cover. You are told when one arrives.</p></Section>
          : (
            <>
              <p className="text-[13px] text-axal-ink dark:text-gray-100">{offers.length === 1 ? '1 offer waiting for your answer' : `${offers.length} offers waiting for your answer`}</p>
              <ul className="grid gap-4 lg:grid-cols-2">{offers.map((o) => <li key={o.assignment}><Offer offer={o} onAnswer={(answer) => setOpen({ offer: o, answer })} /></li>)}</ul>
            </>
          ))}
      </ReadGate>
      {open && <AnswerSheet {...open} onClose={() => setOpen(null)} onDone={() => { setDone({ answer: open.answer, uid: open.offer.case_uid }); setOpen(null); read.reload(); }} onMoved={read.reload} />}
    </>
  );
}

const formTitle = (r) => `${countryWord(r.country) ?? 'Country not recorded'} · ${r.form_key ? words(r.form_key) : 'form not recorded'}`;

function Offer({ offer, onAnswer }) {
  const left = timeLeft(offer.expires_at, Date.now());
  return (
    <Section title={formTitle(offer)} testid="fpw-offer" foot={left ? 'Accepting means your firm will file this case. You cannot change the form, the price or the country facts.' : 'Axal may offer it to another partner. Nothing was shared with you.'}>
      <Facts rows={[
        ['Answer within', left ? <><Chip tone="warn" glyph="◔">{left}</Chip> <span className={MUTED}>by {fmtDay(offer.expires_at)}</span></> : <Chip glyph="✕">Expired</Chip>],
        ['Service', serviceWord(offer.service)], ['Route', orNot(offer.path && words(offer.path))],
        ['Stage', STAGE_WORDS[offer.stage] ?? words(offer.stage)], ['People', offer.people_count],
        ['Hidden until you accept', 'Company name and the founder’s name. Names, roles and ownership of each person. Every document.'],
      ]} />
      {left && <div className="flex flex-wrap justify-end gap-2"><button type="button" className={BTN} onClick={() => onAnswer('decline')}>Decline…</button><button type="button" className={PRIMARY} onClick={() => onAnswer('accept')}>Accept the offer</button></div>}
    </Section>
  );
}

function AnswerSheet({ offer, answer, onClose, onDone, onMoved }) {
  const [reason, setReason] = useState(DECLINE_REASONS[0]);
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const sending = useRef(false);
  const declining = answer === 'decline';
  // An answer nobody saw is read before it is given again: accepting twice would say the offer is gone when the firm holds the case.
  const waits = !!error && (error.unknown || error.conflict || error.gone);
  const once = async (fn) => {
    if (sending.current) return;
    sending.current = true; setBusy(true);
    try { await fn(); } finally { sending.current = false; setBusy(false); }
  };
  const send = () => (waits ? null : once(async () => {
    setError(null);
    try {
      await (declining ? partnerFormationApi.decline(offer.assignment, [reason, detail.trim()].filter(Boolean).join('. ')) : partnerFormationApi.accept(offer.assignment));
      onDone();
    } catch (e) { const p = writeProblem(e); setError(p); if (p.conflict || p.gone) onMoved(); }
  }));
  const check = () => once(async () => {
    try {
      const [{ cases }, { offers }] = await Promise.all([partnerFormationApi.cases(), partnerFormationApi.offers()]);
      if (!declining && cases.some((c) => c.case_uid === offer.case_uid)) { onDone(); return; }
      if (offers.some((o) => o.assignment === offer.assignment)) setError({ text: 'Your answer was not recorded. The offer is still open; you can answer it again.' });
      else { setError({ text: 'This offer is no longer open to your firm.', gone: true }); onMoved(); }
    } catch { setError({ text: 'The offer could not be read either. Check again before you answer it.', unknown: true }); }
  });
  const close = () => { if (error?.unknown) onMoved(); onClose(); };
  return (
    <Sheet title={declining ? 'Decline this offer' : 'Accept and file this case'} eyebrow={formTitle(offer)} onClose={busy ? () => {} : close} testId="fpw-answer"
      footer={<div className="flex flex-wrap justify-end gap-2"><button type="button" className={BTN} disabled={busy} onClick={close}>Back</button><button type="button" className={PRIMARY} disabled={busy || waits || (declining && reason === 'Another reason' && !detail.trim())} onClick={send}>{busy ? 'Saving…' : declining ? 'Decline the offer' : 'Accept the offer'}</button></div>}>
      <div className="flex flex-col gap-4">
        {error && <Notice tone="bad" role="alert" title={error.text} testid="fpw-answer-error" action={error.unknown && <button type="button" className={BTN} disabled={busy} onClick={check}>Check the offer</button>} />}
        {declining ? (
          <>
            <Field label="Reason" required><select value={reason} onChange={(e) => setReason(e.target.value)}>{DECLINE_REASONS.map((r) => <option key={r}>{r}</option>)}</select></Field>
            <Field label="Detail for Axal" required={reason === 'Another reason'} hint="Only Axal reads this. The founder is not told why."><textarea rows={3} maxLength={1900} value={detail} onChange={(e) => setDetail(e.target.value)} /></Field>
            <p className={MUTED}>Declining returns the case to Axal. Nothing about it stays with your firm.</p>
          </>
        ) : <Notice title="People and documents open only once the founder agrees to share with your firm.">Until then the case says they are not available to your firm yet.</Notice>}
      </div>
    </Sheet>
  );
}

function Cases({ unread, suspended, all }) {
  const [params, setParams] = useSearchParams();
  const read = useRead(partnerFormationApi.cases, 'cases');
  const view = VIEWS.some(([k]) => k === params.get('view')) ? params.get('view') : 'all';
  const now = Date.now();
  return (
    <ReadGate read={read} what="your cases">
      {({ cases }) => {
        if (!cases.length && unread) return <Unsure />;
        if (!cases.length && all) return <p className={MUTED} data-testid="fpw-cases-suspended">Your firm’s cases are not listed now. This does not mean there are none.</p>;
        if (!cases.length) return <Section title="No cases assigned yet" testid="fpw-no-cases"><p className={MUTED}>Cases appear here after you accept an offer.</p><div><Link className={BTN} to="/partner/formation">Case offers</Link></div></Section>;
        const shown = inView(cases, view);
        const oldest = oldestOnUs(cases);
        return (
          <>
            {oldest && <div><Link className={PRIMARY} to={`/partner/formation/cases/${oldest.case_uid}`}>Open oldest waiting on us · {ageWord(oldest.stage_entered_at, now) ?? 'age not recorded'}</Link></div>}
            <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
              {VIEWS.map(([key, label]) => <button key={key} type="button" aria-pressed={key === view} className={`${BTN} ${key === view ? '!border-violet-700 !text-violet-800 dark:!border-violet-400 dark:!text-violet-200' : ''}`} onClick={() => setParams(key === 'all' ? {} : { view: key }, { replace: true })}>{label} <span className="font-mono">{inView(cases, key).length}</span></button>)}
            </div>
            {shown.length === 0 ? <p className={MUTED}>No case is in this view.</p> : (
              <ul className="flex flex-col gap-3" data-testid="fpw-cases">
                {shown.map((c) => {
                  const band = ageBand(c, now);
                  return (
                    <li key={c.case_uid} className="rounded-axal-lg border border-axal-hairline bg-white px-4 py-3 dark:border-gray-800 dark:bg-gray-900">
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <div className="min-w-0">
                          <Link className={LINK} to={`/partner/formation/cases/${c.case_uid}`}>{formTitle(c)}</Link>
                          <p className={`break-all font-mono ${MUTED}`}>{c.case_uid}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[13px] text-axal-ink dark:text-gray-100">
                          <span>{STAGE_WORDS[c.stage] ?? words(c.stage)}</span>
                          <Chip tone={c.waiting_on === 'partner' ? 'warn' : 'muted'}>Waiting on {WAITING_WORDS[c.waiting_on] ?? words(c.waiting_on)}</Chip>
                          {c.on_hold && <Chip tone="warn" glyph="❚❚">On hold</Chip>}
                          <span className="font-mono">{orNot(ageWord(c.stage_entered_at, now))}</span>
                          {band && <Chip tone={band === 'Under 24h' ? 'muted' : 'warn'}>{band}</Chip>}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className={MUTED}>All {cases.length} open {cases.length === 1 ? 'case' : 'cases'} assigned to your firm. Ages count from when the case entered its stage; a case with the registry has no age band.{suspended.length > 0 ? ' Only a verified firm’s cases are listed.' : ''}</p>
          </>
        );
      }}
    </ReadGate>
  );
}

const STOPPED = {
  suspended: (who, its) => [`Axal has suspended ${who}`, `Accepting, recording and requests are off until Axal resumes it. ${its} open cases may be reassigned.`],
  ended: (who, its) => [`${who[0].toUpperCase()}${who.slice(1)} no longer works with Axal on formation`, `${its} offers and cases are not listed. Ask Axal if that is wrong.`],
  draft: (who, its) => [`Axal has not verified ${who} yet`, `${its} offers and cases are listed once it has.`],
};
/** One notice per firm the Worker lists nothing for, with the reason. */
const Suspended = ({ firms, alone }) => (
  <div className="flex flex-col gap-2" data-testid="fpw-suspended">
    {firms.map((f) => { const [title, text] = (STOPPED[f.status] ?? STOPPED.draft)(alone ? 'your firm' : f.name, alone ? 'Your' : 'Its'); return <Notice key={f.uid} tone="warn" title={title}>{text}</Notice>; })}
  </div>
);
const STATUS = { verified: ['ok', '✓', 'Verified'], suspended: ['warn', '❚❚', 'Suspended by Axal'], ended: ['muted', '✕', 'Ended'], draft: ['muted', '○', 'Not verified yet'] };

function Firm({ firms }) {
  const now = Date.now();
  return (
    <>
      {firms.map((f) => {
        const [tone, glyph, word] = STATUS[f.status] ?? ['muted', null, words(f.status)];
        return (
          <div key={f.uid} className="flex flex-col gap-4">
            <Section title={f.name} aside={<Chip tone={tone} glyph={glyph}>{word}</Chip>} foot="Read only. Axal keeps this record, and adds and removes members. Prices and Axal’s costs are not shown here."><Facts rows={[['Your access', orNot(f.role && words(f.role))]]} /></Section>
            <Section title="Coverage" count={f.coverage.length}>
              {f.coverage.length === 0 ? <p className={MUTED}>No form is covered yet, so no case is offered.</p> : <ul className="divide-y divide-axal-hairline dark:divide-gray-800">{f.coverage.map((c) => <li key={c.uid ?? `${c.country}-${c.form_key}-${c.service}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[13px] text-axal-ink dark:text-gray-100"><span>{formTitle(c)} · {serviceWord(c.service)}</span><Chip tone={c.is_on ? 'ok' : 'muted'} glyph={c.is_on ? '✓' : null}>{c.is_on ? 'On' : 'Off'}</Chip></li>)}</ul>}
            </Section>
            <Section title="Licences" count={f.licences.length}>
              {f.licences.length === 0 ? <p className={MUTED}>No licence is on record.</p> : <ul className="divide-y divide-axal-hairline dark:divide-gray-800">{f.licences.map((l) => {
                const days = licenceDays(l.valid_until, now);
                return <li key={l.uid} className="py-2"><p className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">{words(l.licence_type)} · {countryWord(l.country)}</p><Facts rows={[['Number', orNot(l.licence_number)], ['Regulator', orNot(l.regulator)], ['Expiry', <>{orNot(fmtDay(l.valid_until), 'No expiry recorded')} {days != null && <Chip tone={days < 0 ? 'bad' : 'warn'} glyph="▲">{days < 0 ? 'Expired' : days === 0 ? 'Expires today' : `Expires in ${days} ${days === 1 ? 'day' : 'days'}`}</Chip>}</>], ['Checked by Axal', orNot(fmtDay(l.checked_on))]]} /></li>;
              })}</ul>}
            </Section>
          </div>
        );
      })}
    </>
  );
}
