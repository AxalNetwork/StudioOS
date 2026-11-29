/**
 * D9103 (#9103) — the way out of Build, drawn to board BD29 of
 * `design/incoming/Build v2 Not Drawn Page.dc.html` (D6026): BUX29 (desktop,
 * Build is done), BUX29B (one condition still open), BUX34G (phone 390) and
 * BUX35B (dark), with BD33's states. The rules are `buildWayOutModel.js`'s.
 *
 * It reads the company-creation module (`cyclesApi.module`) and the lifecycle
 * (`api.getLifecycle`); the must-haves come from the overview the page already
 * holds. Only Set stage writes (`api.updateLifecycle(projectId, { stage })`).
 * Stay in Build sends nothing, and Eadwyn's proposal only selects a choice.
 * After the stage is saved as Raise the founder lands on /raise with router
 * state that `FromBuildNote.jsx` reads once (BUX29C).
 *
 * A reader who cannot write sees the card and the current stage, never a write
 * control. A reader the module pages refuse (`refused`: a partner, investor,
 * advisor or explorer, D6026) is not sent the module read: the company
 * condition is Refused, and the card does not claim Build is done.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { cyclesApi } from '../../lib/api/cycles';
import { StateChip } from '../../ui/Honesty.jsx';
import { projectSearch } from './founderToolNavigation.js';
import {
  DEFAULT_CHOICE, STAGE_CHOICES, changeLine, eadwynProposal, handoffState, primaryLabel, saveFailure, stageForChoice, wayOutView,
} from './buildWayOutModel.js';

const PRIMARY = 'inline-flex min-h-[44px] items-center justify-center rounded-[9px] bg-axal-violet px-4 py-2 text-[13px] font-bold text-white hover:bg-axal-violet-deep disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-axal-violet dark:bg-violet-600 dark:hover:bg-violet-500';
const SECONDARY = 'inline-flex min-h-[44px] items-center justify-center rounded-[9px] border border-axal-hairline bg-white px-3 py-2 text-[12px] font-bold text-axal-violet-deep hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-violet-300 dark:hover:bg-gray-800';
const QUIET = 'inline-flex min-h-[44px] items-center justify-center rounded-[9px] px-3 py-2 text-[12px] font-bold text-axal-muted hover:bg-axal-ground dark:text-gray-400 dark:hover:bg-gray-800';
const MUTED = 'text-[12px] leading-relaxed text-axal-muted dark:text-gray-400';
const RETRY = 'inline-flex min-h-[44px] items-center text-[12px] font-bold text-red-700 hover:underline dark:text-red-300';
const SHELL = 'relative flex min-w-0 flex-col gap-3.5 overflow-hidden rounded-[14px] border-[1.5px] border-axal-lavender-edge bg-white py-[18px] pl-6 pr-5 dark:border-violet-800 dark:bg-gray-900';
const EYEBROW = 'text-[10px] font-extrabold uppercase tracking-[.09em] text-axal-violet dark:text-violet-300';

const asRead = (promise) => promise.then(
  (data) => ({ status: 'ready', data }),
  (err) => ({ status: err?.status === 403 ? 'refused' : 'unreadable', data: null }),
);

/** The two reads this card adds, each failing on its own. */
function useWayOutReads(projectId, refused) {
  const [company, setCompany] = useState({ status: 'loading' });
  const [lifecycle, setLifecycle] = useState({ status: 'loading' });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!projectId) return undefined;
    let live = true;
    setCompany(refused ? { status: 'refused' } : { status: 'loading' });
    setLifecycle({ status: 'loading' });
    if (!refused) asRead(cyclesApi.module('build', projectId, 'company-creation')).then((r) => { if (live) setCompany(r); });
    asRead(api.getLifecycle(projectId)).then((r) => { if (live) setLifecycle(r); });
    return () => { live = false; };
  }, [projectId, refused, n]);
  return { company, lifecycle, setLifecycle, retry: useCallback(() => setN((k) => k + 1), []) };
}

// BD29's own tags (the canvas's `tg`: Met ✓, Not met ○, Saving ◷); Unavailable and Refused are D5129's chips.
const TAG = 'inline-flex w-fit items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-bold leading-[1.6]';
const OWN_TAGS = {
  met: ['✓', 'Met', 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700/60 dark:bg-emerald-900/20 dark:text-emerald-300'],
  open: ['○', 'Not met', 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/45 dark:bg-amber-500/10 dark:text-amber-300'],
  saving: ['◷', 'Saving…', 'border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-400/40 dark:bg-violet-400/10 dark:text-violet-300'],
};
function Tag({ state, ...rest }) {
  if (state === 'refused' || state === 'unavailable') return <StateChip kind={state} {...rest} />;
  const [glyph, word, tone] = OWN_TAGS[state] || OWN_TAGS.open;
  return <span className={`${TAG} ${tone}`} {...rest}><span aria-hidden="true">{glyph}</span>{word}</span>;
}
function ConditionChip({ state }) {
  return <Tag state={state} data-testid="way-out-chip" data-state={state} />;
}

function Conditions({ view, onRetry }) {
  return (
    <ol className="m-0 flex list-none flex-col gap-1.5 p-0" data-testid="way-out-conditions">
      {view.conditions.map((c) => (
        <li key={c.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-[10px] border border-axal-hairline px-3 py-2 dark:border-gray-800" data-testid={`way-out-condition-${c.key}`} data-state={c.state}>
          <b className="text-[13px] text-axal-ink dark:text-gray-100">{c.title}</b>
          <ConditionChip state={c.state} />
          <span className={MUTED}>
            {c.state === 'unavailable' ? `${c.source} could not be read. This is not a claim that it is met or open.`
              : c.state === 'refused' ? 'This belongs to the venture’s founders. A partner, investor, advisor or explorer can’t open module pages.'
                : [c.value, c.next, c.source].filter(Boolean).join(' · ')}
          </span>
          {c.state === 'unavailable' && onRetry
            ? <button type="button" className={RETRY} onClick={onRetry} data-testid={`way-out-retry-${c.key}`}>Try again</button>
            : <span />}
        </li>
      ))}
    </ol>
  );
}

function Skeleton({ phone }) {
  return (
    <section className={SHELL} aria-busy="true" aria-label="Loading the way out of Build" data-testid="way-out-loading">
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 bg-axal-violet dark:bg-violet-500" />
      <span className="h-2.5 w-24 animate-pulse rounded bg-axal-ground dark:bg-gray-800" />
      <span className="h-5 w-2/3 animate-pulse rounded bg-axal-ground dark:bg-gray-800" />
      <div className={`grid gap-2.5 ${phone ? 'grid-cols-1' : 'sm:grid-cols-3'}`}>
        {[0, 1, 2].map((i) => <span key={i} className="h-[72px] animate-pulse rounded-xl bg-axal-ground dark:bg-gray-800" />)}
      </div>
    </section>
  );
}

function Proposal({ proposal, accepted, onAccept, onOther, onDismiss }) {
  return (
    <aside aria-label="Eadwyn" className="flex min-w-0 flex-col gap-2 rounded-xl border border-axal-hairline bg-axal-ground/60 px-3.5 py-3 dark:border-gray-800 dark:bg-gray-800/40" data-testid="way-out-proposal">
      <span className={EYEBROW}>Eadwyn · Proposal · next stage</span>
      <p className="m-0 text-[13px] leading-normal text-axal-ink dark:text-gray-100"><b>{proposal.lead}</b> {proposal.text}</p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="way-out-cites">
        {proposal.cites.map((c) => (
          <li key={c.key} className="flex justify-between gap-2 rounded-[7px] border border-axal-hairline bg-white px-2 py-1 text-[11.5px] dark:border-gray-700 dark:bg-gray-900" data-testid={`way-out-cite-${c.key}`}>
            {c.href ? <Link to={c.href} className="font-semibold text-axal-violet-deep hover:underline dark:text-violet-300">{c.name}</Link> : <span className="font-semibold text-axal-ink dark:text-gray-100">{c.name}</span>}
            <span className="text-right text-axal-muted dark:text-gray-400">{c.value}</span>
          </li>
        ))}
      </ul>
      {accepted ? <p role="status" className="m-0 text-[12px] font-bold text-axal-ink dark:text-gray-100" data-testid="way-out-accepted">Accepted · Raise is selected above. Nothing is saved yet.</p> : (
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={SECONDARY} onClick={onAccept} data-testid="way-out-accept">Accept</button>
        <button type="button" className={SECONDARY} onClick={onOther} data-testid="way-out-other">Pick another stage</button>
        <button type="button" className={QUIET} onClick={onDismiss} data-testid="way-out-dismiss">Dismiss</button>
      </div>)}
      <p className={`m-0 ${MUTED}`}>{proposal.note}</p>
    </aside>
  );
}

function SaveState({ saving, failure, notice, onRetry }) {
  if (saving) return <span role="status" data-testid="way-out-saving"><Tag state="saving" /></span>;
  if (failure) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-x-2 rounded-[10px] border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300" data-testid={failure.state === 'refused' ? 'way-out-refused' : 'way-out-failed'}>
        {failure.state === 'refused' ? <StateChip kind="refused" /> : <b>! Not saved</b>}
        <span>{failure.text}{failure.state === 'refused' ? '' : ' Your choice is kept.'}</span>
        {failure.state !== 'refused' && <button type="button" className={RETRY} onClick={onRetry}>Try again</button>}
      </div>
    );
  }
  if (notice) return <p role="status" className={`m-0 ${MUTED}`} data-testid="way-out-notice">{notice}</p>;
  return null;
}

export default function BuildWayOut({ overview, projectId, search = '', readOnly = false, refused = false, phone = false, onView }) {
  const navigate = useNavigate();
  const { company, lifecycle, setLifecycle, retry } = useWayOutReads(projectId, refused);
  const view = wayOutView({ overview, company, lifecycle, search });
  const [choice, setChoice] = useState(null);
  const [proposalState, setProposalState] = useState('shown');
  const [confirming, setConfirming] = useState(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);

  const current = view.lifecycle.state === 'ok' ? view.lifecycle.stage : null;
  const selected = choice ?? (current === 'raise' || current === 'grow' ? current : DEFAULT_CHOICE);
  useEffect(() => { onView?.(view.state); }, [onView, view.state]);

  if (!projectId || view.state === 'hidden') return null;
  if (view.state === 'loading') return <Skeleton phone={phone} />;

  const pick = (id) => { setChoice(id); setFailure(null); setNotice(null); };
  const save = async (id) => {
    const stage = stageForChoice(id);
    setFailure(null);
    if (stage == null) { setConfirming(null); setNotice('You stay in Build. Nothing was saved.'); return; }
    setSaving(true);
    try {
      const next = await api.updateLifecycle(projectId, { stage });
      setLifecycle({ status: 'ready', data: next });
      setConfirming(null);
      if (stage === 'raise') { navigate(`/raise${projectSearch(search)}`, { state: handoffState('raise') }); return; }
      setNotice(`Your stage is now ${STAGE_CHOICES.find((s) => s.id === id)?.name}. Build stays readable.`);
    } catch (err) {
      setFailure(saveFailure(err));
    } finally {
      setSaving(false);
    }
  };

  const stageLine = view.lifecycle.state === 'ok' ? `Stage · ${view.lifecycle.label}`
    : view.lifecycle.state === 'refused' ? 'Stage · Refused' : view.lifecycle.state === 'unavailable' ? 'Stage · Unavailable' : 'Stage · Loading';
  const writes = !readOnly && !refused;

  if (view.state !== 'done') {
    const eyebrow = view.state === 'open' ? 'Almost done' : view.state === 'empty' ? 'Build' : 'The way out of Build';
    const headline = view.state === 'open' ? view.headline
      : view.state === 'empty' ? 'Mark the must-haves that finish Build'
        : view.state === 'refused' ? 'Whether Build is done is the founders’ to see' : 'Whether Build is done could not be read';
    return (
      <section className={SHELL} aria-labelledby="way-out-title" data-testid="way-out" data-state={view.state}>
        <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${view.state === 'unavailable' ? 'bg-red-500' : 'bg-axal-violet dark:bg-violet-500'}`} />
        <div className="flex flex-col gap-1">
          <span className={EYEBROW}>{eyebrow}</span>
          <h2 id="way-out-title" className="m-0 text-[20px] font-extrabold leading-tight tracking-[-.02em] text-axal-ink dark:text-gray-100">{headline}</h2>
        </div>
        {view.state === 'empty'
          ? <p className={`m-0 ${MUTED}`}>No must-haves are marked on Prototype / MVP yet. Build is done when every must-have is done and the company is filed.</p>
          : <Conditions view={view} onRetry={retry} />}
        {view.action && writes && (
          <div className={`flex ${phone ? 'flex-col items-stretch' : 'flex-wrap items-center'} gap-2.5`}>
            <Link to={view.action.href} className={PRIMARY} data-testid="way-out-action">{view.action.label}</Link>
            {view.state === 'open' && <span className={MUTED}>Raise and Grow appear once both are met.</span>}
          </div>
        )}
        {view.action && !writes && <Link to={view.action.href} className={`${SECONDARY} self-start`} data-testid="way-out-open">Open {view.state === 'open' ? view.openItem.source : 'Prototype / MVP'}</Link>}
      </section>
    );
  }

  const proposal = writes && proposalState !== 'dismissed' ? eadwynProposal(view) : null;
  const summary = `Must-haves ${view.must.value} done · ${view.company.value}`;
  return (
    <section className={SHELL} aria-labelledby="way-out-title" data-testid="way-out" data-state="done">
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 bg-axal-violet dark:bg-violet-500" />
      <div className={`grid min-w-0 gap-4 ${phone ? '' : 'xl:grid-cols-[minmax(0,1fr)_320px]'}`}>
        <div className="flex min-w-0 flex-col gap-3.5">
          <div className="flex flex-col gap-1">
            <span className={EYEBROW}>Build is done</span>
            <h2 id="way-out-title" className={`m-0 font-extrabold leading-tight tracking-[-.02em] text-axal-ink dark:text-gray-100 ${phone ? 'text-[19px]' : 'text-[22px]'}`}>Choose where the venture goes next</h2>
            <span className={`${MUTED} font-mono`} data-testid="way-out-summary">{summary}</span>
            <span className={MUTED} data-testid="way-out-stage">
              {stageLine}
              {view.lifecycle.state === 'unavailable' && <button type="button" className={`${RETRY} ml-2 min-h-0`} onClick={retry}>Try again</button>}
            </span>
          </div>

          {phone && writes ? (
            <div className="flex flex-col gap-2" data-testid="way-out-phone-choices">
              {confirming ? (
                <div className="flex flex-col gap-2 rounded-xl border border-axal-lavender-edge bg-axal-lavender px-3 py-3 dark:border-violet-800 dark:bg-violet-900/30" data-testid="way-out-confirm">
                  <b className="text-[14px] text-axal-ink dark:text-gray-100">Set your stage to {STAGE_CHOICES.find((s) => s.id === confirming)?.name}?</b>
                  <span className={MUTED}>{changeLine(view, confirming)}</span>
                  <button type="button" className={`${PRIMARY} w-full`} disabled={saving} onClick={() => save(confirming)} data-testid="way-out-set">{saving ? 'Saving…' : primaryLabel(confirming)}</button>
                  <button type="button" className={`${QUIET} w-full`} disabled={saving} onClick={() => { setConfirming(null); setFailure(null); }}>Cancel</button>
                </div>
              ) : STAGE_CHOICES.map((c) => (
                <button key={c.id} type="button" data-testid={`way-out-choice-${c.id}`}
                  className={c.stage ? `${SECONDARY} min-h-[52px] w-full justify-start text-left text-[13px]` : `${QUIET} min-h-[48px] w-full`}
                  onClick={() => { pick(c.id); if (c.stage) setConfirming(c.id); else save(c.id); }}>
                  {c.stage ? `${c.label} · ${c.phone}` : c.label}
                </button>
              ))}
            </div>
          ) : (
            <fieldset className="m-0 min-w-0 border-0 p-0" disabled={!writes || saving}>
              <legend className="sr-only">Next stage</legend>
              <div role="radiogroup" aria-label="Next stage" className={`grid gap-2.5 ${phone ? 'grid-cols-1' : 'sm:grid-cols-3'}`} data-testid="way-out-choices">
                {STAGE_CHOICES.map((c) => {
                  const on = writes ? selected === c.id : (current ?? 'build') === (c.stage ?? 'build');
                  return (
                    <label key={c.id} data-testid={`way-out-choice-${c.id}`} data-checked={on ? 'true' : 'false'}
                      className={`flex min-h-[44px] cursor-pointer flex-col gap-1 rounded-xl px-3.5 py-3 text-[12.5px] ${on
                        ? 'border-2 border-axal-violet bg-axal-lavender dark:border-violet-500 dark:bg-violet-900/30'
                        : 'border border-axal-hairline bg-white dark:border-gray-800 dark:bg-gray-900'}`}>
                      <input type="radio" name="way-out-stage" value={c.id} checked={on} onChange={() => pick(c.id)} className="m-0 self-start accent-violet-600" />
                      <b className="text-[14px] text-axal-ink dark:text-gray-100">{c.label}</b>
                      <span className="text-axal-muted dark:text-gray-400">{c.detail}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}

          {writes && !phone && (
            <div className="flex flex-wrap items-center gap-2.5">
              <button type="button" className={PRIMARY} disabled={saving} onClick={() => save(selected)} data-testid="way-out-set">{saving ? 'Saving…' : primaryLabel(selected)}</button>
              <span className={MUTED} data-testid="way-out-change">{changeLine(view, selected)}</span>
            </div>
          )}
          {!writes && <p role="status" className={`m-0 ${MUTED}`} data-testid="way-out-read-only">Read only · the venture’s founders set its stage.</p>}
          <SaveState saving={saving && !phone} failure={failure} notice={notice} onRetry={() => save(phone ? (confirming || selected) : selected)} />
        </div>
        {proposal && (
          <Proposal proposal={proposal} accepted={proposalState === 'accepted'}
            onAccept={() => { pick(proposal.choice); setProposalState('accepted'); if (phone) setConfirming(proposal.choice); }}
            onOther={() => setProposalState('dismissed')}
            onDismiss={() => setProposalState('dismissed')} />
        )}
      </div>
    </section>
  );
}
