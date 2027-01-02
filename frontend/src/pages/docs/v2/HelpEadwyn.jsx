/**
 * D7514 (#7514, boards HC3B and ERL-25): Eadwyn on the Help Center's search. "Ask Eadwyn about this" answers from the
 * guides the search found; "Draft a support ticket" fills the ticket sheet. `DocsLayout.jsx` draws it under a signed-in
 * member's results, and on the home while a proposal is waiting.
 *
 * NOTHING HERE SENDS A TICKET. Keep opens the member's own sheet (`HelpTicketSheet.jsx`) with the draft in it, and its
 * Submit is the only way out. A refused quote, a failed run, a Discard and a decision the Worker refuses open nothing.
 * "Open a ticket" is drawn by the page whatever this file does, so support never waits on Eadwyn.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import useAssistMode from '../../../hooks/useAssistMode';
import { useActiveProject } from '../../../lib/activeProject.js';
import { initActiveCompanyId } from '../../../lib/api.js';
import { aiBudgetApi } from '../../../lib/api/aiBudget.js';
import { helpCenterApi } from '../../../lib/api/helpCenter.js';
import { railControlsApi } from '../../../lib/api/railControls.js';
import { railProposalsApi } from '../../../lib/api/railProposals.js';
import { Unreadable } from '../../../ui/Honesty.jsx';
import { EadwynRunPanel, ProposalBlock, WithEadwyn, useEadwynRun } from '../../../ui/EadwynControls.jsx';
import { useRailPage } from '../../../ui/railCrumbs.js';
import { guideHref } from '../helpCenter';
import { HELP_CONTROLS, answerFor, namedQuote, pageWords, proposalFrom, readsAsQuestion, waitingProposal } from './helpEadwynModel';

const MUTED = 'm-0 text-[12px] leading-relaxed text-gray-600 dark:text-gray-300';
const LINK = 'inline-flex min-h-[44px] items-center font-semibold text-violet-700 underline md:min-h-0 dark:text-violet-300';

function Control({ control, page, space, query, guides, cameFrom, on, onKeep }) {
  const [budget, setBudget] = useState(null);
  const [stored, setStored] = useState({ state: 'loading', waiting: null });
  const mounted = useRef(true);
  const quoted = useRef(null);
  const asked = useRef(null);
  const askKey = `${query}\n${cameFrom ?? ''}`;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const readStored = useCallback(() => {
    setStored({ state: 'loading', waiting: null });
    railProposalsApi.list({ option: `control:${control.key}`, page })
      .then((r) => { if (mounted.current) setStored({ state: 'ok', waiting: waitingProposal(r?.proposals, control) }); },
        () => { if (mounted.current) setStored({ state: 'unreadable', waiting: null }); });
  }, [control, page]);
  useEffect(() => { readStored(); }, [readStored]);

  const quote = useCallback(async () => {
    let ask;
    asked.current = askKey;
    try { ask = await helpCenterApi.ask({ query, cameFrom, guides }); } catch (e) { throw answerFor(e, control); }
    const [q, b] = await Promise.allSettled([railControlsApi.quote({ page, control: control.key, space, record: ask.id }), aiBudgetApi.mine()]);
    if (mounted.current) setBudget(b.status === 'fulfilled' ? b.value : null);
    if (q.status === 'rejected') throw answerFor(q.reason, control);
    quoted.current = q.value?.quote?.uid ?? null;
    return namedQuote(q.value?.quote);
  }, [control, page, space, query, cameFrom, guides, askKey]);
  const run = useCallback(async () => {
    let events;
    try { events = await railControlsApi.run({ page, control: control.key, quote: quoted.current, space }); } catch (e) { throw answerFor(e, control); }
    return proposalFrom(events, control);
  }, [control, page, space]);
  const c = useEadwynRun({ quote, run });
  const { step, answer } = c.state;
  // A price is for the search it was asked about: once that changes, a price on show is withdrawn, and so is an answer
  // about it. A run already started goes on: it is charged, and its proposal names its own search.
  const { cancel } = c;
  const current = asked.current === askKey;
  useEffect(() => { if (step === 'confirm' && asked.current !== askKey) cancel(); }, [step, askKey, cancel]);

  const proposal = (step === 'landed' ? c.state.proposal : null) || stored.waiting;
  const ticket = control.key === HELP_CONTROLS.ticket.key;
  const off = proposal ? 'decide the one below first' : !space ? 'open a company or project first' : null;
  if (!query && !proposal) return null;
  return (
    <div className="grid gap-2" data-testid={`help-eadwyn-${ticket ? 'ticket' : 'answer'}`}>
      {on && query ? (
        <div><WithEadwyn label={control.label} off={off} busy={step === 'quoting' || step === 'running'} onPress={c.press} testId={`button-help-${ticket ? 'draft' : 'ask'}`} /></div>
      ) : null}
      {on && query ? <EadwynRunPanel what={control.what} running={control.running} controller={c} budget={budget} onRetry={c.press} /> : null}
      {on && query && current && step === 'answered' && answer ? (
        <div className="ewc-block" role="status" data-testid="help-eadwyn-said">
          <p className="ewc-title"><i aria-hidden="true">◐</i>{answer.title}</p>
          <p className="ewc-line">{answer.body}</p>
        </div>
      ) : null}
      {proposal ? (
        <ProposalBlock title={proposal.title} uid={proposal.uid} source={control.source} charged={proposal.charged}
          keepLabel={ticket ? 'Edit and send…' : `Open ${proposal.guides[0].title}`}
          onDecided={(decision) => { setStored({ state: 'ok', waiting: null }); c.decided(); if (decision === 'accept') onKeep(proposal); }}>
          {proposal.query ? <p className={MUTED}>{`Your search: “${proposal.query}”`}</p> : null}
          {ticket ? <p className="m-0 font-bold">{proposal.ticketTitle}</p> : null}
          <p className="m-0 whitespace-pre-wrap break-words">{proposal.value}</p>
          {ticket ? <p className={MUTED}>This opens the ticket form with the draft in it. Nothing is sent until you press Submit ticket there.</p> : (
            <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
              <span className={MUTED}>{`From ${proposal.guides.length} guide${proposal.guides.length === 1 ? '' : 's'}:`}</span>
              {proposal.guides.map((g) => <Link key={g.anchor} to={guideHref(g.anchor)} className={LINK} data-testid="help-eadwyn-cite">{g.title}</Link>)}
            </p>
          )}
        </ProposalBlock>
      ) : null}
      {!proposal && query && stored.state === 'unreadable' ? <Unreadable what={ticket ? 'Eadwyn’s waiting ticket draft' : 'Eadwyn’s waiting answer'} onRetry={readStored} /> : null}
    </div>
  );
}

/** Which guides are read, in words: the search's own first results, or guides that match only some of its words. */
const readLine = (n, matched) => (!n ? '' : matched ? ` and the first ${n === 1 ? 'guide' : `${n} guides`} it found` : ` and ${n === 1 ? 'a guide that matches' : `${n} guides that match`} some of its words`);

/** `query` is the search on the page ('' on the home), `guides` the anchors to read for it (`matched`: they are its results), and `onTicket` opens the sheet. */
export default function HelpEadwyn({ query, guides, matched = true, onTicket }) {
  const railPage = useRailPage();
  const page = railPage?.page ?? null;
  const project = useActiveProject();
  const [on] = useAssistMode('Help');
  const navigate = useNavigate();
  // The open project, else the active company, by id. Help is outside the shell that loads the company's record, and the
  // Worker checks the member's access to either before it prices anything.
  const [companyId] = useState(() => initActiveCompanyId());
  const scope = project?.id ? 'project' : 'company';
  const id = Number(project?.id || companyId) || null;
  const space = useMemo(() => (id ? { scope, id } : null), [scope, id]);
  const [leaveOut, setLeaveOut] = useState(false);
  const [draft, setDraft] = useState(null);
  const from = pageWords(railPage?.cameFrom);
  const cameFrom = leaveOut ? null : railPage?.cameFrom ?? null;
  // A profile whose Help has no page key has nothing to price on.
  if (!page) return null;
  const shared = { page, space, query, guides, cameFrom, on };
  const open = (d) => onTicket({ kind: 'ticket', title: d.ticketTitle, description: d.value });
  return (
    <section aria-label="Eadwyn on this search" className={query ? 'grid gap-3 rounded-2xl border border-gray-200 bg-white px-4 py-4 dark:border-gray-800 dark:bg-gray-900' : 'contents'} data-testid="help-eadwyn">
      {on && query ? (
        <div className="grid gap-1">
          {guides.length && readsAsQuestion(query) ? <p className="m-0 font-mono text-[10px] font-medium uppercase tracking-[0.11em] text-gray-500 dark:text-gray-400">Your search reads like a question</p> : null}
          <p className={MUTED}>{`Eadwyn reads your search${readLine(guides.length, matched)}, nothing else in your account.`}</p>
          <p className={`${MUTED} flex flex-wrap items-center gap-x-2`} data-testid="help-eadwyn-from">
            <span>{from ? (leaveOut ? `The page you came from (${from}) is left out.` : `It is also told you came from ${from}.`) : 'The page you came from is not recorded.'}</span>
            {from ? <button type="button" onClick={() => setLeaveOut((v) => !v)} className={LINK} data-testid="button-help-eadwyn-from">{leaveOut ? 'Include it' : 'Leave it out'}</button> : null}
          </p>
        </div>
      ) : null}
      {/* On the home, with no search, only a proposal still waiting is drawn, so the section draws no box of its own. */}
      <div className={query ? 'grid gap-3' : 'contents'}>
        {guides.length || !query ? <Control {...shared} control={HELP_CONTROLS.answer} onKeep={(p) => navigate(guideHref(p.guides[0].anchor))} /> : null}
        <Control {...shared} control={HELP_CONTROLS.ticket} onKeep={(p) => { setDraft(p); open(p); }} />
      </div>
      {draft ? (
        <p className={MUTED} role="status" data-testid="help-eadwyn-kept">
          Your draft went into the ticket form. It is sent only if you press Submit ticket.{' '}
          <button type="button" onClick={() => open(draft)} className={LINK} data-testid="button-help-eadwyn-reopen">Open the draft again</button>
        </p>
      ) : null}
    </section>
  );
}
