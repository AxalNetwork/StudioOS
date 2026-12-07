/**
 * D6708 (#6708, INC13–INC18) — the founder's formation case, step by step.
 * Pure views over props, so the tests render each step without a browser;
 * `CaseFlow.jsx` holds the reads and writes.
 *
 *   AnswerStep     INC13  what we already know, each with its source; five questions
 *   OptionsStep    INC14  up to three options from the Worker's rules, why, what
 *                         would change it, sourced requirements, fee lines, who files;
 *                         the empty frame; See all countries (information, alphabetical)
 *   SpecialistStep INC15  a specialist first: no option, price or payment
 *   ChoiceSheet    INC16  what the choice records, your reason, Confirm my choice
 *   PeopleStep     INC17  requirements, people and shares, the company, sharing
 *   ReviewStep     INC18  your case, fee lines by who is paid and who collects,
 *                         one total per currency, the charge; Pay only when payable
 *
 * No Ask (Eadwyn) on the options and choice steps, and no model is called
 * there. No legal line is typed here: the notice is the options read's.
 */
import React, { useEffect, useRef } from 'react';
import Pill from '../../ui/Pill.jsx';
import { BTN_PRIMARY, BTN_SECONDARY, BTN_TEXT, FIELD } from '../team/teamUi.jsx';
import { NOT_RECORDED } from '../../lib/absence.js';
import {
  CASE_STEPS, CHECKING, MAX_QUESTIONS_ON_SCREEN, NOTHING_SENT, NOT_ALL_COUNTRIES, NOT_SUMMED, QUESTIONS, ROLE_WORDS, SAVED_ON_CASE,
  PAY_NEXT, SPECIALIST_LINE, WORDING_PENDING, answeredCount, caseStepLine, chargeLine, countryName, feeGroups, pct,
} from './caseFlowModel.js';

const CARD = 'rounded-axal-lg border border-axal-hairline bg-white px-[18px] py-4 dark:border-gray-700 dark:bg-gray-900';
const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';
const EYEBROW = 'font-mono text-[11px] font-medium uppercase tracking-[.11em] text-axal-muted dark:text-gray-400';
const LABEL = 'text-[12.5px] font-bold text-axal-ink dark:text-gray-100';
// INC24 (phone 390): every target is at least 44px below `sm`; the desktop sizes are unchanged.
export const TAP = 'min-h-[44px] sm:min-h-0';
const B_TEXT = `${BTN_TEXT} ${TAP}`;
const B_SECONDARY = `${BTN_SECONDARY} ${TAP}`;
const B_PRIMARY = `${BTN_PRIMARY} ${TAP}`;
// INC24: the people table becomes cards on a phone.
const ROW = 'flex flex-wrap items-center gap-2 rounded-axal-md border border-axal-hairline p-3 dark:border-gray-700 sm:rounded-none sm:border-0 sm:border-t sm:p-0 sm:py-2 sm:first:border-t-0 sm:dark:border-gray-800';

export function Card({ title, aside, children, testId }) {
  return (
    <section className={CARD} data-testid={testId}>
      {title ? (
        <header className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className={`m-0 text-[15px] font-extrabold tracking-[-.02em] ${INK}`}>{title}</h2>
          {aside ? <span className="ml-auto">{aside}</span> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** Who acts on this step: the founder, Axal VC, or the formation desk. Drawn on every step. */
export function ActingParty({ line }) {
  return <p className={`m-0 ${MUTED}`} data-testid="case-acting">{line}</p>;
}

export function CaseRail({ current, phone }) {
  if (phone) {
    return (
      <div className="flex flex-col gap-1.5" data-testid="case-steps-phone">
        <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400">{caseStepLine(current)}</span>
        <span className="h-1 rounded-full bg-axal-ground dark:bg-gray-800"><span className="block h-1 rounded-full bg-axal-violet" style={{ width: `${Math.round(((current + 1) / CASE_STEPS.length) * 100)}%` }} /></span>
      </div>
    );
  }
  return (
    <ol className={`${CARD} m-0 flex list-none flex-wrap gap-x-5 gap-y-2`} aria-label="Steps" data-testid="case-steps">
      {CASE_STEPS.map((s, i) => (
        <li key={s.id} className="flex items-center gap-2" aria-current={i === current ? 'step' : undefined} data-testid={`case-step-${s.id}`}>
          <span className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-full text-[11px] font-bold ${i === current ? 'bg-axal-violet text-white dark:bg-violet-500' : i < current ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' : 'bg-axal-ground text-axal-muted dark:bg-gray-800 dark:text-gray-400'}`}>{i < current ? '✓' : i + 1}</span>
          <span className={`text-[13px] ${i === current ? `font-bold ${INK}` : 'text-axal-muted dark:text-gray-400'}`}>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

function Radio({ name, value, checked, label, onChange }) {
  return (
    <label className={`flex min-h-[44px] cursor-pointer items-center sm:min-h-[40px] gap-2 rounded-axal-md border px-3 py-2 text-[13px] ${checked ? 'border-axal-violet bg-axal-lavender font-semibold dark:border-violet-500 dark:bg-violet-900/30' : 'border-axal-hairline dark:border-gray-700'} ${INK}`}>
      <input type="radio" name={name} value={value} checked={checked} onChange={() => onChange(value)} className="accent-violet-600" />
      {label}
    </label>
  );
}

function Question({ n, text, children }) {
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" data-testid="case-question">
      <legend className={`mb-2 ${LABEL}`}><span className="mr-2 font-mono text-axal-muted dark:text-gray-400">{n}</span>{text}</legend>
      {children}
    </fieldset>
  );
}

// ---------------------------------------------------------------- INC13

export function AnswerStep({ known, founders, choices, setChoice, editing, setEditing, edits, setEdit, countries, held }) {
  const done = answeredCount(choices, founders);
  const qs = QUESTIONS.slice(0, MAX_QUESTIONS_ON_SCREEN);
  const set = (k) => (v) => setChoice(k, v);
  return (
    <>
      <Card title="What we already know" aside={<span className={MUTED}>Editing changes this case only</span>} testId="case-known">
        <dl className="m-0 grid grid-cols-1 gap-y-2 text-[13px] sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)_auto] sm:gap-x-4">
          {known.map((r) => (
            <React.Fragment key={r.key}>
              <dt className={MUTED}>{r.label}</dt>
              <dd className={`m-0 ${INK}`} data-testid={`case-known-${r.key}`}>{r.value === NOT_RECORDED ? <span className="text-axal-muted dark:text-gray-400">{NOT_RECORDED}</span> : r.value}</dd>
              <dd className={`m-0 ${MUTED}`}>{r.source}</dd>
            </React.Fragment>
          ))}
        </dl>
      </Card>
      {held ? <p role="status" className={`${CARD} m-0 text-[13px] ${INK}`} data-testid="case-held">{CHECKING}</p> : null}
      <Card title="Five questions" aside={<span className={MUTED} data-testid="case-answered">{done} of 5 answered</span>} testId="case-questions">
        <div className="flex flex-col gap-5">
          <Question n={1} text={qs[0].text}>
            {founders.map((f) => (
              <div key={f.user_id} className="flex flex-wrap items-center gap-2 text-[13px]">
                <b className={INK}>{f.name || NOT_RECORDED}:</b>
                {editing === f.user_id ? (
                  <input aria-label={`Where ${f.name || 'this founder'} lives`} className={`${FIELD} max-w-[240px]`} value={edits[f.user_id] ?? ''} onChange={(e) => setEdit(f.user_id, e.target.value)} placeholder="Country" data-testid={`case-lives-${f.user_id}`} />
                ) : (
                  <span className={INK}>lives and works in {countryName(f.residence_country) || NOT_RECORDED}</span>
                )}
                <button type="button" className={B_TEXT} onClick={() => setEditing(editing === f.user_id ? null : f.user_id)}>{editing === f.user_id ? 'Done' : 'Change'}</button>
              </div>
            ))}
            <span className="flex flex-wrap items-center gap-2">
              {choices.lives_confirmed ? <Pill tone="ok">Confirmed</Pill> : <Pill tone="warn">To confirm · pre-filled from your profiles</Pill>}
              {!choices.lives_confirmed ? <button type="button" className={B_SECONDARY} onClick={() => setChoice('lives_confirmed', true)} data-testid="case-confirm-lives">Confirm</button> : null}
            </span>
          </Question>
          <Question n={2} text={qs[1].text}>
            <div role="radiogroup" className="flex flex-wrap gap-2">
              {founders.map((f) => <Radio key={f.user_id} name="case-runs" value={String(f.user_id)} checked={choices.runs === String(f.user_id)} label={f.name || NOT_RECORDED} onChange={set('runs')} />)}
              <Radio name="case-runs" value="someone_else" checked={choices.runs === 'someone_else'} label="Someone else" onChange={set('runs')} />
            </div>
            {choices.runs === 'someone_else' ? (
              <select aria-label="Where they run it from" className={`${FIELD} max-w-[260px]`} value={choices.runs_country} onChange={(e) => setChoice('runs_country', e.target.value)} data-testid="case-runs-country">
                <option value="">Where they run it from</option>
                {countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
              </select>
            ) : null}
          </Question>
          <Question n={3} text={qs[2].text}>
            <div role="radiogroup" className="flex flex-wrap gap-2">{qs[2].choices.map(([v, l]) => <Radio key={v} name="case-funding" value={v} checked={choices.funding === v} label={l} onChange={set('funding')} />)}</div>
            <span className={LABEL}>{qs[2].follow.text}</span>
            <div role="radiogroup" className="flex flex-wrap gap-2">{qs[2].follow.choices.map(([v, l]) => <Radio key={v} name="case-investor" value={v} checked={choices.investor_request === v} label={l} onChange={set('investor_request')} />)}</div>
            {choices.investor_request === 'yes' ? <input aria-label="The document the investor sent" className={`${FIELD} max-w-[360px]`} value={choices.investor_document} onChange={(e) => setChoice('investor_document', e.target.value)} placeholder="Name the document, e.g. its title and date" data-testid="case-investor-document" /> : null}
          </Question>
          <Question n={4} text={qs[3].text}>
            <div role="radiogroup" className="flex flex-wrap gap-2">{qs[3].choices.map(([v, l]) => <Radio key={v} name="case-activity" value={v} checked={choices.activity === v} label={l} onChange={set('activity')} />)}</div>
          </Question>
          <Question n={5} text={qs[4].text}>
            <div role="radiogroup" className="flex flex-wrap gap-2">{qs[4].choices.map(([v, l]) => <Radio key={v} name="case-exists" value={v} checked={choices.exists === v} label={l} onChange={set('exists')} />)}</div>
          </Question>
        </div>
        <p className={`m-0 mt-4 ${MUTED}`}>{done === 5 ? SAVED_ON_CASE : 'Confirm the pre-filled answer to see your options. Your answers stay saved if you leave.'}</p>
      </Card>
    </>
  );
}

// ---------------------------------------------------------------- INC14

function FeeRows({ fees }) {
  if (!fees.length) return <p className={`m-0 ${MUTED}`}>{NOT_RECORDED}</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {fees.map((f) => (
        <li key={f.key} className="flex flex-wrap items-baseline justify-between gap-2 text-[12.5px]" data-testid={`case-fee-${f.key}`} data-known={f.known ? '1' : '0'}>
          <span className={INK}>{f.label}</span>
          <span className={`font-mono ${f.known ? INK : 'text-axal-muted dark:text-gray-400'}`}>{f.amount}{f.known && f.currency ? ` ${f.currency}` : ''}</span>
          <span className={`w-full ${MUTED}`}>{f.who}{f.source ? ` · ${f.source}` : ''}</span>
        </li>
      ))}
    </ul>
  );
}

export function OptionCard({ card, onChoose }) {
  return (
    <article className={`${CARD} flex flex-col gap-3`} data-testid={`case-option-${card.key}`}>
      <header className="flex flex-wrap items-center gap-2">
        <span className="flex min-w-0 flex-col">
          {card.country ? <span className={EYEBROW}>{card.country}</span> : null}
          <b className={`text-[14.5px] ${INK}`}>{card.label}</b>
        </span>
        <Pill tone={card.availability.tone}>{card.availability.label}</Pill>
        {card.specialist ? <Pill tone="warn">A specialist first</Pill> : null}
      </header>
      <div><p className={`m-0 mb-1 ${EYEBROW}`}>Why this is here</p><ul className={`m-0 list-disc pl-5 text-[13px] ${INK}`}>{card.why.map((w) => <li key={w}>{w}</li>)}</ul></div>
      <div><p className={`m-0 mb-1 ${EYEBROW}`}>What would change it</p><ul className={`m-0 list-disc pl-5 text-[13px] ${INK}`}>{card.change.map((w) => <li key={w}>{w}</li>)}</ul></div>
      <div>
        <p className={`m-0 mb-1 ${EYEBROW}`}>What it requires</p>
        {card.requirements.length ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {card.requirements.map((r) => <li key={r.key} className="text-[12.5px]"><b className={INK}>{r.label}</b> <span className={INK}>{r.value}</span> <span className={MUTED}>· {r.source}</span></li>)}
          </ul>
        ) : <p className={`m-0 ${MUTED}`}>{NOT_RECORDED}</p>}
      </div>
      <div><p className={`m-0 mb-1 ${EYEBROW}`}>Fee lines</p><FeeRows fees={card.fees} /></div>
      <p className={`m-0 ${MUTED}`} data-testid={`case-option-${card.key}-files`}>Who files: {card.files}</p>
      {onChoose ? <button type="button" className={`w-fit ${card.orderable && !card.specialist ? B_PRIMARY : B_SECONDARY}`} onClick={() => onChoose(card)} data-testid={`case-choose-${card.key}`}>{card.specialist ? 'See the specialist route' : 'Choose this option'}</button> : null}
    </article>
  );
}

export function OptionsStep({ read, cards, notShown, notice, onChoose, onChangeAnswers, showAll, setShowAll, catalogueRows, onOpen, onRetry }) {
  if (read === 'loading') return <Card title="Options to compare"><p className={MUTED}>Reading…</p></Card>;
  if (read === 'unread') return <Card title="Options to compare" testId="case-options-unread"><p className={`m-0 ${INK}`}>Your options could not be read.</p><button type="button" className={`mt-2 ${B_SECONDARY}`} onClick={onRetry}>Try again</button></Card>;
  const all = showAll ? (
    <Card title="All countries · information" aside={<span className={MUTED}>{catalogueRows.length} forms</span>} testId="case-all-countries">
      <p className={`m-0 mb-2 ${MUTED}`}>{NOT_ALL_COUNTRIES}</p>
      <ul className="m-0 flex list-none flex-col p-0">
        {catalogueRows.map((r) => (
          <li key={r.key} className="flex flex-wrap items-center gap-2 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-800" data-testid={`case-all-${r.key}`}>
            <span className={`min-w-0 flex-1 text-[13px] ${INK}`}>{r.country} · {r.label}</span>
            <Pill tone={r.availability.tone}>{r.availability.label}</Pill>
            <span className={`w-full sm:w-auto ${MUTED}`}>{r.files}</span>
            <button type="button" className={B_TEXT} onClick={() => onOpen(r.key)} data-testid={`case-open-${r.key}`}>Open card</button>
          </li>
        ))}
      </ul>
    </Card>
  ) : null;
  if (read === 'empty' || !cards.length) {
    return (
      <>
        <Card title="We have no option to compare for your answers yet" testId="case-options-empty">
          <p className={`m-0 text-[13px] ${INK}`}>The playbook has no form that fits these answers. Your answers are saved. You can read every country as information; nothing is ordered.</p>
          <span className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={B_SECONDARY} onClick={() => setShowAll(true)} data-testid="case-see-all">See all countries</button>
            <button type="button" className={B_TEXT} onClick={onChangeAnswers}>Change answers</button>
          </span>
        </Card>
        {all}
      </>
    );
  }
  return (
    <>
      <Card title="Options to compare, from the Axal VC playbook" aside={<button type="button" className={B_TEXT} onClick={onChangeAnswers}>Change answers</button>} testId="case-options">
        {notice?.text ? <p className={`m-0 ${MUTED}`} data-testid="case-notice">{notice.text}</p> : null}
      </Card>
      <div className="grid gap-3 lg:grid-cols-3">{cards.map((c) => <OptionCard key={c.key} card={c} onChoose={onChoose} />)}</div>
      {notShown.length ? (
        <Card title="Not shown, and why" testId="case-not-shown">
          <ul className="m-0 flex list-none flex-col gap-1 p-0">{notShown.map((n) => <li key={n.form_key} className="text-[12.5px]"><b className={INK}>{n.label || n.form_key}</b> <span className={MUTED}>· {n.reason}</span></li>)}</ul>
          {!showAll ? <button type="button" className={`mt-2 ${B_TEXT}`} onClick={() => setShowAll(true)} data-testid="case-see-all">See all countries</button> : null}
        </Card>
      ) : !showAll ? <button type="button" className={`w-fit ${B_TEXT}`} onClick={() => setShowAll(true)} data-testid="case-see-all">See all countries</button> : null}
      {all}
    </>
  );
}

// ---------------------------------------------------------------- INC15

export function SpecialistStep({ card, waiver, onBack, onWaiver }) {
  return (
    <Card title="This needs a specialist first" testId="case-specialist">
      <p className={`m-0 text-[13px] ${INK}`}>{SPECIALIST_LINE}</p>
      <p className={`m-0 mt-3 ${EYEBROW}`}>The form</p>
      <p className={`m-0 text-[13px] ${INK}`}>{card.label}{card.country ? ` · ${card.country}` : ''}</p>
      <p className={`m-0 mt-3 ${EYEBROW}`}>Why it is a specialist case</p>
      <ul className={`m-0 list-disc pl-5 text-[13px] ${INK}`}>{card.why.map((w) => <li key={w}>{w}</li>)}</ul>
      <p className={`m-0 mt-3 ${MUTED}`}>Price: not applicable on this route. A structure memo from a named licensed adviser is recorded by Axal VC with the partner that accepts the case.</p>
      {waiver ? (
        <div className="mt-3 rounded-axal-md border border-axal-hairline px-3 py-2.5 dark:border-gray-700" data-testid="case-waiver">
          <p className={`m-0 mb-1 ${EYEBROW}`}>Counsel-approved waiver</p>
          <p className={`m-0 whitespace-pre-wrap text-[12.5px] ${INK}`}>{waiver.text}</p>
          <button type="button" className={`mt-2 ${B_SECONDARY}`} onClick={() => onWaiver(card)} data-testid="case-waiver-choose">Confirm with this waiver</button>
        </div>
      ) : null}
      <button type="button" className={`mt-3 ${B_TEXT}`} onClick={onBack}>‹ Back to options</button>
    </Card>
  );
}

// ---------------------------------------------------------------- INC16

export function ChoiceSheet({ card, notShown, record, reason, setReason, busy, error, onConfirm, onBack }) {
  // INC26 accessibility: focus moves to the sheet's title and Esc closes it.
  const title = useRef(null);
  useEffect(() => { title.current?.focus?.(); }, []);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="case-choice-title" className="fixed inset-0 z-30 flex items-end justify-center bg-black/30 sm:items-center" data-testid="case-choice"
      onKeyDown={(e) => { if (e.key === 'Escape') onBack(); }}>
      <div className={`${CARD} max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-b-none sm:rounded-b-axal-lg`}>
        <p className={`m-0 ${EYEBROW}`}>{notShown ? 'Your choice · from all countries' : 'Your choice'}</p>
        <h2 id="case-choice-title" ref={title} tabIndex={-1} className={`m-0 mt-1 text-[17px] font-extrabold outline-none ${INK}`}>{card.label}{card.country ? ` · ${card.country}` : ''}</h2>
        <span className="mt-2 flex flex-wrap gap-2"><Pill tone={card.availability.tone}>{card.availability.label}</Pill>{notShown ? <Pill tone="neutral">Not among your options</Pill> : null}</span>
        <label className="mt-3 flex flex-col gap-1.5">
          <span className={LABEL}>Why this one?</span>
          <textarea className={`${FIELD} h-20 py-2`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={4000} data-testid="case-choice-reason" />
          <span className={MUTED}>Recorded with your choice. Required.</span>
        </label>
        <p className={`m-0 mt-3 ${EYEBROW}`}>What is recorded</p>
        <dl className="m-0 grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12.5px]">{record.map(([k, v]) => <React.Fragment key={k}><dt className={MUTED}>{k}</dt><dd className={`m-0 ${INK}`}>{v}</dd></React.Fragment>)}</dl>
        <p className={`m-0 mt-3 ${EYEBROW}`}>Who would file</p>
        <p className={`m-0 text-[12.5px] ${INK}`}>{card.files}</p>
        {error ? <p role="alert" className="m-0 mt-2 text-[12.5px] text-red-700 dark:text-red-300">{error}</p> : null}
        <span className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={B_SECONDARY} onClick={onBack}>Back to options</button>
          <button type="button" className={B_PRIMARY} disabled={busy || !reason.trim()} onClick={onConfirm} data-testid="case-choice-confirm">{busy ? 'Working…' : 'Confirm my choice'}</button>
        </span>
        <p className={`m-0 mt-2 ${MUTED}`}>Confirming records your choice. Nothing is ordered or paid.</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- INC17

export function PeopleStep({ requirements, people, toAdd, shares, setShare, onAddFounder, onRemove, details, setDetail, message, busy, error }) {
  return (
    <>
      <Card title="What this form asks" testId="case-requirements">
        {requirements.needs.length ? (
          <>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">{requirements.needs.map((n) => <li key={n.key} className={`text-[13px] ${INK}`} data-testid={`case-need-${n.key}`}>▲ {n.label}{n.partnerCovers ? <span className={MUTED}> · the partner can provide this</span> : null}</li>)}</ul>
            <p role="alert" className="m-0 mt-2 text-[12.5px] font-semibold text-amber-800 dark:text-amber-300" data-testid="case-blocked">Payment stays closed until these are met. Blocked before payment, not after.</p>
          </>
        ) : <p className={`m-0 text-[13px] ${INK}`} data-testid="case-requirements-met">Every recorded requirement is met.</p>}
      </Card>
      {message ? <p role="status" className={`${CARD} m-0 text-[13px] ${INK}`}>{message}</p> : null}
      <Card title="People" aside={<span className={MUTED} data-testid="case-ownership">Total {requirements.ownership} of shares{requirements.ownershipComplete ? ' · adds up' : ''}</span>} testId="case-people">
        <ul className="m-0 flex list-none flex-col gap-2 p-0 sm:gap-0">
          {people.map((p) => (
            <li key={p.id} className={ROW} data-testid={`case-person-${p.id}`}>
              <b className={`min-w-0 flex-1 text-[13px] ${INK}`}>{p.name}</b>
              <span className={MUTED}>{(p.roles || []).map((r) => ROLE_WORDS[r] || r).join(' · ')}</span>
              <span className={MUTED}>{countryName(p.residence_country) || NOT_RECORDED}</span>
              <span className={`font-mono text-[12.5px] ${INK}`}>{pct(p.ownership_bps)}</span>
              <Pill tone="neutral">Identity checked later by the partner</Pill>
              <button type="button" className={B_TEXT} onClick={() => onRemove(p)} disabled={busy}>Remove</button>
            </li>
          ))}
          {toAdd.map((f) => (
            <li key={`add-${f.user_id}`} className={ROW} data-testid={`case-add-${f.user_id}`}>
              <b className={`min-w-0 flex-1 text-[13px] ${INK}`}>{f.name} <span className={MUTED}>from your project</span></b>
              <span className={MUTED}>Director · Shareholder · Beneficial owner</span>
              <label className="flex items-center gap-1.5 text-[12.5px]"><span className={MUTED}>Shares %</span>
                <input inputMode="decimal" aria-label={`Shares for ${f.name}`} className={`${FIELD} w-20`} value={shares[f.user_id] ?? ''} onChange={(e) => setShare(f.user_id, e.target.value)} data-testid={`case-share-${f.user_id}`} />
              </label>
              <button type="button" className={B_SECONDARY} onClick={() => onAddFounder(f)} disabled={busy} data-testid={`case-add-founder-${f.user_id}`}>Add</button>
            </li>
          ))}
        </ul>
        {!people.length && !toAdd.length ? <p className={`m-0 ${MUTED}`}>No one is recorded on this case yet.</p> : null}
      </Card>
      <Card title="Company" testId="case-company">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5"><span className={LABEL}>Company name</span><input className={FIELD} value={details.company_name || ''} onChange={(e) => setDetail('company_name', e.target.value)} data-testid="case-company-name" /></label>
          <label className="flex flex-col gap-1.5"><span className={LABEL}>Registered office</span><input className={FIELD} value={details.registered_office || ''} onChange={(e) => setDetail('registered_office', e.target.value)} data-testid="case-registered-office" /></label>
        </div>
      </Card>
      <Card title="Sharing with the formation partner" testId="case-sharing">
        <p className={`m-0 text-[13px] ${INK}`}>What is shared: names, dates of birth and home addresses; nationality and country of residence; roles and shares; the documents you upload for the filing.</p>
        <p className={`m-0 mt-2 ${MUTED}`} data-testid="case-consent-pending">{WORDING_PENDING}: the sharing consent is asked once its approved wording is recorded.</p>
        {people.length > 1 ? <p className={`m-0 mt-2 ${MUTED}`} data-testid="case-cofounder-notice">Other people on this case: not told yet. Their notice is sent once a partner accepts the case.</p> : null}
        <p className={`m-0 mt-2 ${MUTED}`}>{NOTHING_SENT}</p>
      </Card>
      {error ? <p role="alert" className="m-0 rounded-axal-md border border-red-200 bg-red-50 px-3 py-2.5 text-[13px] text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{error}</p> : null}
    </>
  );
}

// ---------------------------------------------------------------- INC18

/** The pay action's words: the charge the quote says Axal VC collects now. */
export const payLabel = (c, busy) => (busy ? 'Working…' : `Pay ${c?.charge || ''}`.trim());

export function ReviewStep({ recap, quote, read, payable, payment, onPay, onEdit, busy, onRetry, ordered = false, pinned = false }) {
  const groups = read === 'ready' ? feeGroups(quote) : [];
  const c = read === 'ready' ? chargeLine(quote) : null;
  return (
    <>
      <Card title="Your case" testId="case-recap">
        <dl className="m-0 grid grid-cols-[minmax(0,140px)_minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-[13px]">
          {recap.map(([k, v, step]) => <React.Fragment key={k}><dt className={MUTED}>{k}</dt><dd className={`m-0 ${INK}`}>{v}</dd><dd className="m-0">{step != null && !ordered ? <button type="button" className={B_TEXT} onClick={() => onEdit(step)}>Edit</button> : null}</dd></React.Fragment>)}
        </dl>
      </Card>
      <Card title="Fee lines" aside={<span className={MUTED}>grouped by who is paid and who collects</span>} testId="case-fees">
        {read === 'loading' ? <p className={MUTED}>Reading…</p> : read !== 'ready' ? (
          <span className="flex flex-wrap items-center gap-2" data-testid="case-quote-unread"><span className={`text-[13px] ${INK}`}>The fee lines could not be read.</span><button type="button" className={B_SECONDARY} onClick={onRetry}>Try again</button></span>
        ) : (
          <>
            {groups.map((g) => (
              <div key={g.key} className="mb-3" data-testid={`case-fee-group-${g.key}`}>
                <p className={`m-0 mb-1 ${EYEBROW}`}>{g.title}</p>
                <FeeRows fees={g.lines} />
              </div>
            ))}
            {c.totals.length ? (
              <ul className="m-0 flex list-none flex-col gap-1 border-t border-axal-hairline p-0 pt-2 dark:border-gray-700" data-testid="case-totals">
                {c.totals.map((t) => <li key={t.currency} className="flex justify-between text-[13px]"><span className={LABEL}>Total in {t.currency}{t.complete ? '' : ' · known lines only'}</span><b className={`font-mono ${INK}`}>{t.amount}</b></li>)}
              </ul>
            ) : null}
            {c.many ? <p className={`m-0 mt-1 ${MUTED}`} data-testid="case-not-summed">{NOT_SUMMED}</p> : null}
            <p className="m-0 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-axal-md bg-axal-lavender px-3 py-2.5 dark:bg-violet-900/20" data-testid="case-charge">
              <b className={`text-[13.5px] ${INK}`}>Charged now</b>
              <b className={`font-mono text-[16px] ${INK}`}>{c.charge || NOT_RECORDED}</b>
              <span className={`w-full ${MUTED}`}>{c.chargeLine}</span>
            </p>
          </>
        )}
      </Card>
      {ordered ? null : payable ? (
        <>
          <p className={`m-0 ${MUTED}`} data-testid="case-pay-next">{PAY_NEXT}</p>
          {pinned ? null : <button type="button" className={`w-fit ${B_PRIMARY}`} onClick={onPay} disabled={busy} data-testid="case-pay">{payLabel(c, busy)}</button>}
        </>
      ) : (
        <p className={`${CARD} m-0 text-[13px] ${INK}`} data-testid="case-no-pay">{payment?.available ? 'This form cannot be paid for yet.' : payment?.reason || 'This form cannot be paid for yet.'} Nothing is ordered or charged.</p>
      )}
    </>
  );
}
