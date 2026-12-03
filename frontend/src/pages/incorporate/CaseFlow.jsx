/**
 * D6708 (#6708, INC13–INC18) — the founder's formation case at `/incorporate`,
 * shown only while the `formation_options` launch flag reads on and never on
 * a branch studio (`IncorporateFlow.jsx` decides). Four steps, all saved on
 * the server, so another device resumes the same case. The views are in
 * `CaseSteps.jsx`; the words and derivations in `caseFlowModel.js`; the
 * Worker calls in `caseFlowApi.js`.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { reportError } from '../../lib/log';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth';
import { BTN_PRIMARY, BTN_TEXT } from '../team/teamUi.jsx';
import { casePayment } from './incorporateAdapter.js';
import { caseSubject, choose, defaultClient, migrateDraft, openCase, readOptions, saveAnswers, stateOf } from './caseFlowApi.js';
import {
  CASE_STEPS, DEFAULT_ROLES, LEGACY_DESK, allCountries, answeredCount, answeredFounders, bpsOf, canPay, choiceBody, choiceRecord,
  foundersToAdd, knownRows, optionCard, pct, requirementState,
} from './caseFlowModel.js';
import { ActingParty, AnswerStep, CaseRail, ChoiceSheet, OptionsStep, PeopleStep, ReviewStep, SpecialistStep } from './CaseSteps.jsx';

const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';

const ACTING = [
  'You answer · Axal VC compares your answers with its playbook',
  'You choose · Axal VC shows the options; nothing is ordered',
  'You record the people · the partner checks identity after you pay',
];

const refusalText = (e) => (e?.code === 'formation_countries_invalid' ? 'Use a recognised country for every founder.' : e?.message || 'That could not be saved. Try again.');

export default function CaseFlow({ projectId = null, companyUid = null, user = null, client: given = null, payment = casePayment() }) {
  const client = useMemo(() => given || defaultClient(), [given]);
  const phone = usePhoneWidth();
  const [state, setState] = useState(null);
  const [failed, setFailed] = useState('');
  const [step, setStep] = useState(0);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [editing, setEditing] = useState(null);
  const [catalogue, setCatalogue] = useState({ forms: [] });
  const [legacyIds, setLegacyIds] = useState([]);
  const [options, setOptions] = useState({ read: 'idle' });
  const [showAll, setShowAll] = useState(false);
  const [sheet, setSheet] = useState(null);
  const [reason, setReason] = useState('');
  const [chosen, setChosen] = useState(null);
  const [people, setPeople] = useState({ read: 'idle' });
  const [shares, setShares] = useState({});
  const [quote, setQuote] = useState({ read: 'idle' });

  // Open (or resume) the case, then move an older device draft into it once.
  useEffect(() => {
    let alive = true;
    setFailed('');
    (async () => {
      try {
        const opened = await openCase(client, caseSubject({ projectId, companyUid }));
        const next = await migrateDraft(client, opened);
        if (alive) { setState(next); setStep(next.step); }
      } catch (e) { reportError('incorporate:case-open', e); if (alive) setFailed(e?.message || 'Your formation case could not be opened.'); }
    })();
    client.catalogue.get().then((c) => alive && setCatalogue(c || { forms: [] })).catch(() => {});
    api.legalJurisdictions().then((r) => alive && setLegacyIds((r?.jurisdictions || []).map((j) => j.id))).catch(() => {});
    return () => { alive = false; };
  }, [client, projectId, companyUid, tick]);

  const founders = useMemo(() => answeredFounders(state?.view?.prefill, state?.edits || {}), [state]);
  const known = useMemo(() => (state ? knownRows(state.view.prefill, { viewerId: user?.id ?? null, subject: companyUid ? 'company' : 'project', founders }) : []), [state, user, companyUid, founders]);
  const countries = useMemo(() => [...new Set([...founders.map((f) => f.residence_country), ...(state?.view?.prefill?.values?.operating_countries || [])].filter((c) => /^[A-Z]{2}$/.test(c || '')))], [founders, state]);

  const save = useCallback(async (choices, edits, extra) => {
    setBusy(true); setErr('');
    try { const next = await saveAnswers(client, state, choices, edits, extra); setState(next); return next; }
    catch (e) { if (e?.state) setState(e.state); setErr(refusalText(e)); return null; }
    finally { setBusy(false); }
  }, [client, state]);

  // The options for the latest answers; no model is called on this step.
  const loadOptions = useCallback(async (open = null) => {
    if (!state?.uid) return null;
    setOptions((o) => ({ ...o, read: 'loading' }));
    const r = await readOptions(client, state.uid, open);
    if (r.refused) { setOptions({ read: r.refused.kind === 'empty' ? 'empty' : r.refused.kind === 'off' ? 'off' : 'unread' }); return null; }
    setOptions({ read: 'ready', value: r.value });
    return r.value;
  }, [client, state?.uid]);
  useEffect(() => { if (step === 1 && options.read === 'idle') loadOptions(); }, [step, options.read, loadOptions]);

  const formOf = (key) => (catalogue.forms || []).find((f) => f.key === key) || null;
  const cards = options.read === 'ready' ? (options.value.options || []).map((o) => optionCard(o, formOf(o.form_key), legacyIds)) : [];
  const notShown = options.read === 'ready' ? (options.value.not_shown || []).map((n) => ({ ...n, label: formOf(n.form_key)?.label || n.form_key })) : [];

  const openCard = async (key) => {
    const value = await loadOptions(key);
    const o = value?.options?.find((x) => x.form_key === key);
    if (o) { setReason(''); setSheet({ card: optionCard(o, formOf(key), legacyIds), notShown: true }); }
  };

  const confirmChoice = async (card, waiver = null) => {
    const body = choiceBody({ suggestion: options.value, card, reason: waiver ? (reason || 'Confirmed with the counsel-approved waiver') : reason, revision: state.revision, waiver });
    if (!body) return;
    setBusy(true); setErr('');
    try {
      await choose(client, state.uid, body);
      setState(stateOf(await client.cases.get(state.uid)));
      setChosen(card); setSheet(null); setStep(2); setPeople({ read: 'idle' });
    } catch (e) { setErr(e?.code === 'choice_evidence_changed' ? 'Your answers changed. Compare the options again.' : refusalText(e)); if (e?.code === 'choice_evidence_changed') setOptions({ read: 'idle' }); }
    finally { setBusy(false); }
  };

  // People and their requirements (D6705).
  const loadPeople = useCallback(async () => {
    if (!state?.uid) return;
    setPeople((p) => ({ ...p, read: 'loading' }));
    try { const v = await client.people.get(state.uid); setPeople({ read: 'ready', value: v }); setState((s) => (s ? { ...s, revision: v.revision ?? s.revision } : s)); }
    catch { setPeople({ read: 'unread' }); }
  }, [client, state?.uid]);
  useEffect(() => { if (step === 2 && people.read === 'idle') loadPeople(); }, [step, people.read, loadPeople]);

  const write = async (action, body) => {
    setBusy(true); setErr('');
    try { await client.people[action](state.uid, { ...body, revision: people.value?.revision ?? state.revision }); await loadPeople(); }
    catch (e) { setErr(e?.code === 'formation_case_moved' ? 'The case changed on another device. It has been reloaded.' : 'That could not be saved. Check the details and try again.'); await loadPeople(); }
    finally { setBusy(false); }
  };
  const addFounder = (f) => {
    const bps = bpsOf(shares[f.user_id]);
    if (bps == null) { setErr(`Enter ${f.name}’s shares as a percentage.`); return; }
    write('add', { name: f.name, user_id: f.user_id, residence_country: f.residence_country ?? null, nationality: f.nationality ?? null, roles: [...DEFAULT_ROLES], ownership_bps: bps, is_entity: false });
  };

  // The case's own quote, snapshotted on the case (D6707).
  const loadQuote = useCallback(async () => {
    if (!state?.uid) return;
    setQuote({ read: 'loading' });
    try { setQuote({ read: 'ready', value: await client.quote.quoteCase(state.uid) }); } catch { setQuote({ read: 'unread' }); }
  }, [client, state?.uid]);
  useEffect(() => { if (step === 3 && quote.read === 'idle') loadQuote(); }, [step, quote.read, loadQuote]);

  if (failed) return <div role="alert" className={`mx-4 mt-6 rounded-axal-lg border border-axal-hairline bg-white px-4 py-3 text-[13px] dark:border-gray-700 dark:bg-gray-900 ${INK}`} data-testid="case-open-failed">{failed} <button type="button" className={BTN_TEXT} onClick={() => setTick((n) => n + 1)}>Try again</button></div>;
  if (!state) return <div className="mx-4 mt-6" aria-busy="true"><p className={MUTED}>Reading your formation case…</p></div>;

  const reqs = requirementState(people.value);
  const formKey = quote.value?.form_key || chosen?.key || null;
  const form = formOf(formKey);
  const chosenCard = chosen || (formKey ? { key: formKey, label: form?.label || formKey, orderable: form?.availability === 'orderable', files: legacyIds.includes(formKey) ? LEGACY_DESK : null } : null);
  const acting = step < 3 ? ACTING[step] : (chosenCard?.files || 'Axal VC prepares the order · the partner accepts the case after you pay');
  const details = state.details || {};
  const setDetail = (k, v) => setState((s) => ({ ...s, details: { ...s.details, [k]: v } }));

  const primary = step === 0 ? { label: 'Show my options', disabled: busy || state.held || answeredCount(state.choices, founders) < 5, go: async () => { const next = await save(state.choices, state.edits); if (next) { setOptions({ read: 'idle' }); setStep(1); } } }
    : step === 2 ? { label: 'Continue to review', disabled: busy || !reqs.complete || !String(details.company_name || '').trim(), go: async () => { const next = await save(state.choices, state.edits, { details }); if (next) { setQuote({ read: 'idle' }); setStep(3); } } }
      : null;

  const recap = [
    ['Choice', chosenCard ? chosenCard.label : 'Not recorded', 1],
    ['Files', chosenCard?.files || 'Not recorded', null],
    ['People', people.value ? `${(people.value.people || []).length} recorded · ${pct(people.value.requirements?.ownership_bps)} of shares` : 'Not recorded', 2],
    ['Company', String(details.company_name || '').trim() || 'Not recorded', 2],
    ['Sharing', 'Asked once its approved wording is recorded', 2],
  ];

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 pb-24 pt-6 md:px-7 md:pb-8" data-testid="case-flow" data-step={CASE_STEPS[step].id}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-mono text-[11px] font-medium uppercase tracking-[.11em] text-axal-muted dark:text-gray-400">Company creation</span>
          <h1 className={`m-0 text-[26px] font-extrabold tracking-[-.02em] ${INK}`}>Incorporate your company</h1>
          <ActingParty line={acting} />
        </div>
        {primary && !phone ? <button type="button" className={BTN_PRIMARY} onClick={primary.go} disabled={primary.disabled} data-testid="case-primary">{busy ? 'Working…' : primary.label}</button> : null}
      </header>
      <CaseRail current={step} phone={phone} />
      {err ? <p role="alert" className="m-0 rounded-axal-md border border-red-200 bg-red-50 px-3 py-2.5 text-[13px] text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200" data-testid="case-error">{err}</p> : null}

      {step === 0 ? (
        <AnswerStep known={known} founders={founders} choices={state.choices} held={state.held} countries={countries}
          setChoice={(k, v) => setState((s) => ({ ...s, choices: { ...s.choices, [k]: v } }))}
          editing={editing} setEditing={(id) => { if (editing != null && id !== editing) save(state.choices, state.edits); setEditing(id); }}
          edits={state.edits} setEdit={(id, v) => setState((s) => ({ ...s, edits: { ...s.edits, [id]: v } }))} />
      ) : null}

      {step === 1 && !sheet?.specialist ? (
        <OptionsStep read={options.read === 'ready' ? 'ready' : options.read === 'empty' || options.read === 'off' ? 'empty' : options.read === 'unread' ? 'unread' : 'loading'}
          cards={cards} notShown={notShown} notice={options.value?.notice} showAll={showAll} setShowAll={setShowAll}
          catalogueRows={allCountries(catalogue, legacyIds)} onOpen={openCard} onRetry={() => setOptions({ read: 'idle' })}
          onChangeAnswers={() => setStep(0)}
          onChoose={(card) => { setReason(''); setSheet(card.specialist ? { card, specialist: true } : { card, notShown: false }); }} />
      ) : null}
      {step === 1 && sheet?.specialist ? (
        <SpecialistStep card={sheet.card} waiver={sheet.card.specialist ? options.value?.waiver_notices?.[sheet.card.key] || null : null}
          onBack={() => setSheet(null)} onWaiver={(card) => confirmChoice(card, options.value?.waiver_notices?.[card.key])} />
      ) : null}
      {step === 1 && sheet && !sheet.specialist ? (
        <ChoiceSheet card={sheet.card} notShown={sheet.notShown} record={choiceRecord(sheet.card, { notShown: sheet.notShown, notice: options.value?.notice })}
          reason={reason} setReason={setReason} busy={busy} error={err} onBack={() => setSheet(null)} onConfirm={() => confirmChoice(sheet.card)} />
      ) : null}

      {step === 2 ? (
        people.read === 'unread' ? <p className={`m-0 text-[13px] ${INK}`} data-testid="case-people-unread">The people on this case could not be read. <button type="button" className={BTN_TEXT} onClick={loadPeople}>Try again</button></p>
          : !people.value ? <p className={MUTED}>Reading…</p>
            : <PeopleStep requirements={reqs} people={people.value.people || []} toAdd={foundersToAdd({ values: { founders } }, people.value.people)}
              shares={shares} setShare={(id, v) => setShares((s) => ({ ...s, [id]: v }))} onAddFounder={addFounder} onRemove={(p) => write('remove', { id: p.id })}
              details={details} setDetail={setDetail} message={people.value.message} busy={busy} error={null} />
      ) : null}

      {step === 3 ? (
        <ReviewStep recap={recap} quote={quote.value} read={quote.read} payment={payment} busy={busy} onRetry={loadQuote} onEdit={(s) => setStep(s)}
          payable={canPay({ payment, orderable: !!chosenCard?.orderable, requirements: reqs, quote: quote.value, held: state.held })}
          onPay={() => { if (payment?.available && typeof payment.value?.pay === 'function') payment.value.pay(state.uid); }} />
      ) : null}

      {step > 0 ? <button type="button" className={`w-fit ${BTN_TEXT}`} onClick={() => { setSheet(null); setStep(step - 1); }} data-testid="case-back">‹ Back</button> : null}
      {phone && primary ? (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-axal-hairline bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-900">
          <button type="button" className={`${BTN_PRIMARY} h-12 w-full`} onClick={primary.go} disabled={primary.disabled} data-testid="case-primary-bottom">{busy ? 'Working…' : primary.label}</button>
        </div>
      ) : null}
    </div>
  );
}
