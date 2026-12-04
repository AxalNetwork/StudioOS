/**
 * D4535 part 3 (#4535; canvas "HQ AI Agents Workflow Run Timeline", D4137-p5) — HQ › AI agents › Operations ›
 * Workflow runs, Super Admins only (Q1 A):
 *
 *   `/hq/ai-agents/operations/workflow-runs`           the runs across every scope, newest first; empty, it says
 *                                                      so and starts nothing (SA28).
 *   `/hq/ai-agents/operations/workflow-runs/:runUid`   one run as a timeline (SA25): the header, the plan's budget as
 *                                                      a ceiling, the nodes by level with their state as a word and a
 *                                                      glyph, why a node has not started, and attempts; the final
 *                                                      brief card (SA27C); the same nodes as a list under the graph;
 *                                                      the node panel (SA26) as a dialog, a bottom sheet on a phone.
 *
 * Worker: `GET /api/admin/ai-agents/workflow-runs[/:uid]` (`adminWorkflowRunsApi`). Read only. Cancel run, the brief's
 * decision, retrying a node and Eadwyn's proposals are not built: no route serves them, and dispatch stays off
 * (D4535 §8). Node, run and per-version cost totals read Not recorded until #4536; only an attempt's own charge is
 * a figure.
 */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../../../ui';
import Lightbox from '../../../ui/Lightbox.jsx';
import { adminWorkflowRunsApi } from '../../../lib/api/adminWorkflowRuns.js';
import {
  NOT_RECORDED, attemptOf, attemptStatus, attemptTimes, briefState, budgetLine, countsLine, failurePolicy, failureWords, money,
  nodeState, runStatus, scopeLine, whyNot,
} from './workflowRunModel.js';

const BASE = '/hq/ai-agents/operations/workflow-runs';
const H2 = 'text-[15px] font-bold text-axal-ink dark:text-gray-100';
const H3 = 'text-[13.5px] font-bold text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';
const MONO = 'font-mono text-[12px] text-axal-ink dark:text-gray-200';
const LINK = 'font-semibold text-axal-violet underline-offset-2 hover:underline dark:text-violet-300';
const BTN = 'inline-flex min-h-[44px] items-center rounded-lg border border-axal-hairline bg-white px-3 py-1.5 text-[12.5px] font-semibold text-axal-ink disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-0 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200';
const TONE = {
  gray: 'border-dotted border-gray-400 text-axal-muted dark:border-gray-600 dark:text-gray-400',
  violet: 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200',
  amber: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  green: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200',
  red: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200',
  ink: 'border-gray-700 bg-gray-100 text-axal-ink dark:border-gray-400 dark:bg-gray-800 dark:text-gray-100',
};

/** A state as a word and a glyph, never colour alone. */
export function StateChip({ s, testid }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] font-semibold ${TONE[s.tone] ?? TONE.gray}`} data-testid={testid}>
      <span aria-hidden="true">{s.glyph}</span>{s.word}
    </span>
  );
}

function useRead(read, key) {
  const [state, set] = useState({ loading: true });
  const [retry, again] = useState(0);
  useEffect(() => {
    let live = true;
    set({ loading: true });
    Promise.resolve().then(read).then(
      (data) => { if (live) set({ data }); },
      (e) => { if (live) set({ error: true, status: e?.status ?? null }); },
    );
    return () => { live = false; };
  }, [key, retry]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, retry: () => again((n) => n + 1) };
}

/** SA29H / SA29J: a failed read is Unreadable with Try again; a refusal is said as one, never as "no runs". */
function ReadFailed({ state, what, claim }) {
  if (state.status === 403) {
    return <Card className="space-y-1 px-4 py-4" data-testid="workflow-runs-refused"><p role="alert" className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">Only a Super Admin can open workflow runs.</p><p className={MUTED}>Nothing is shown because the read was refused. On a branch deployment this page is HQ only.</p></Card>;
  }
  if (state.status === 404) {
    return <Card className="space-y-1 px-4 py-4" data-testid="workflow-run-missing"><p role="alert" className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">There is no such workflow run.</p><Link to={BASE} className={LINK}>All workflow runs</Link></Card>;
  }
  return (
    <Card className="space-y-2 px-4 py-4" data-testid="workflow-runs-unreadable">
      <p role="alert" className="text-[13px] text-axal-ink dark:text-gray-100"><strong>Unavailable</strong> · {what} couldn’t be read. {claim}</p>
      <button type="button" className={BTN} onClick={state.retry}>Try again</button>
    </Card>
  );
}

function Skeleton({ rows = 3 }) {
  return (
    <Card className="space-y-2 px-4 py-4" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => <span key={i} className="block h-4 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />)}
      <span role="status" className={MUTED}>Reading workflow runs…</span>
    </Card>
  );
}

// ─── The list (and SA28, its empty state) ───────────────────────────────────

export function WorkflowRunList() {
  const [cursor, setCursor] = useState(null);
  const state = useRead(() => adminWorkflowRunsApi.workflowRuns({ cursor }), cursor ?? '');
  return (
    <div className="space-y-3" data-testid="workflow-runs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={H2}>Workflow runs</h2>
        <Link to="/hq/ai-agents/operations" className={LINK}>Open the run log</Link>
      </div>
      <p className={MUTED}>Each run is one Startup Assessment-style workflow, frozen at the version it was admitted on. Nothing on this page starts, cancels or decides a run.</p>
      {state.loading ? <Skeleton /> : state.error ? <ReadFailed state={state} what="The workflow runs" claim="This is not a claim that there are none." /> : (
        !state.data.runs?.length ? (
          <Card className="space-y-1 px-4 py-4" data-testid="workflow-runs-empty">
            <p className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">No workflow runs yet.</p>
            <p className={MUTED}>A run is admitted only once a workflow is published and runs are switched on. Neither is switched on yet, so there is no Start button here.</p>
          </Card>
        ) : (
          <Card className="px-0 py-0">
            <ul className="divide-y divide-axal-hairline dark:divide-gray-800">
              {state.data.runs.map((r) => (
                <li key={r.uid} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3" data-testid="workflow-run-row">
                  <StateChip s={runStatus(r.status)} />
                  <Link to={`${BASE}/${encodeURIComponent(r.uid)}`} className={`${LINK} min-h-[44px] content-center sm:min-h-0`}>
                    {r.workflow?.name ?? r.workflow?.slug ?? NOT_RECORDED}{Number.isInteger(r.workflow?.version) ? ` · v${r.workflow.version}` : ''}
                  </Link>
                  <span className={MUTED}>{scopeLine(r.scope)}</span>
                  <span className={MUTED}>Started {r.started_at ?? NOT_RECORDED} by {r.started_by?.name ?? NOT_RECORDED}</span>
                  <span className={MUTED}>{r.plan_unreadable ? 'Plan unreadable' : countsLine(r.nodes)}</span>
                </li>
              ))}
            </ul>
          </Card>
        )
      )}
      <div className="flex gap-2">
        {cursor ? <button type="button" className={BTN} onClick={() => setCursor(null)}>Newest</button> : null}
        {state.data?.next_cursor ? <button type="button" className={BTN} onClick={() => setCursor(state.data.next_cursor)}>Older runs</button> : null}
      </div>
    </div>
  );
}

// ─── One run (SA25 to SA27C) ────────────────────────────────────────────────

function Fact({ k, children }) {
  return <div className="min-w-0"><dt className="text-[11.5px] text-axal-muted dark:text-gray-400">{k}</dt><dd className="text-[13px] text-axal-ink dark:text-gray-100">{children}</dd></div>;
}

function NodeCard({ node, titles, onOpen }) {
  const s = nodeState(node.state);
  const last = Array.isArray(node.attempts) && node.attempts.length ? node.attempts[node.attempts.length - 1] : null;
  const why = whyNot(node, titles);
  const failed = node.state === 'failed';
  return (
    <article className={`space-y-1.5 rounded-xl border bg-white px-3 py-3 dark:bg-gray-900 ${failed ? 'border-red-300 dark:border-red-800' : 'border-axal-hairline dark:border-gray-800'}`}
      aria-label={`${node.title}: ${s.word}`} data-testid="workflow-node" data-state={node.state}>
      <div className="flex flex-wrap items-center gap-2">
        <StateChip s={s} />
        <span className="ml-auto font-mono text-[11px] text-axal-muted dark:text-gray-400">{last ? attemptOf(last.attempt, node.policy?.attempts_allowed) : `0 of ${node.policy?.attempts_allowed ?? NOT_RECORDED}`}</span>
      </div>
      <button type="button" onClick={() => onOpen(node.key)} className="min-h-[44px] text-left text-[14px] font-bold text-axal-ink underline-offset-2 hover:underline sm:min-h-0 dark:text-gray-100">{node.title}</button>
      <p className="font-mono text-[11.5px] text-axal-ink break-words dark:text-gray-300">{node.skill?.slug ?? NOT_RECORDED} · pinned v{node.skill?.version ?? '?'}</p>
      <p className={MUTED}>{node.role_key ?? NOT_RECORDED} · {node.agent?.name ?? NOT_RECORDED}{node.approval === 'required' ? ' · Needs a person’s decision' : ''}</p>
      {node.state !== 'not_started' ? <p className={MUTED}>{last && money(last.charged_microusd) ? `${money(last.charged_microusd)} charged for this attempt` : 'Last attempt’s cost: Not recorded'}</p> : null}
      {why ? <p className={MUTED} data-testid="workflow-node-why">{why}</p> : null}
      {failed ? <p className="text-[12px] font-semibold text-red-700 dark:text-red-300">{failureWords(node.reason) ?? 'The node failed'}{node.reason ? <><br /><code className="font-mono text-[11px] font-normal">{node.reason}</code></> : null}</p> : null}
      {failed ? <p className={MUTED}>{failurePolicy(node.policy)}</p> : null}
    </article>
  );
}

function BriefCard({ detail, onOpen }) {
  const b = briefState(detail);
  return (
    <article className="space-y-2 rounded-xl border-[1.5px] border-dashed border-gray-300 bg-white px-3 py-3 dark:border-gray-600 dark:bg-gray-900" aria-label="Final brief" data-testid="workflow-brief" data-kind={b.kind}>
      <p className="font-mono text-[11px] uppercase tracking-wider text-axal-muted dark:text-gray-400">Final brief · a proposal</p>
      <p className="text-[14px] font-bold text-axal-ink dark:text-gray-100">{b.title}</p>
      {b.open?.length ? <ul className="space-y-0.5">{b.open.map((t) => <li key={t} className={MUTED}>{t}</li>)}</ul> : null}
      {b.failed.length ? <p className="text-[12px] text-axal-ink dark:text-gray-200" data-testid="workflow-brief-failed">{b.failed.join(' and ')} failed: the brief will mark {b.failed.length === 1 ? 'its' : 'their'} sections missing.</p> : null}
      <p className={MUTED}>{b.line}</p>
      <button type="button" className={`${LINK} min-h-[44px] text-[12.5px] sm:min-h-0`} onClick={onOpen}>Sections of the brief</button>
    </article>
  );
}

function NodePanel({ node, titles, onClose }) {
  const s = nodeState(node.state);
  return (
    <Lightbox label={`${node.title} · node detail`} eyebrow="Node" title={node.title} sub={s.word} onClose={onClose} width={560} phone="sheet" testId="workflow-node-panel">
      <div className="space-y-4 px-5 py-4 text-[12.5px] text-axal-ink dark:text-gray-200">
        <section className="space-y-1">
          <h4 className={H3}>The plan</h4>
          <dl className="grid grid-cols-[minmax(0,9rem)_1fr] gap-x-3 gap-y-1">
            <dt className="font-semibold">Skill</dt><dd className="font-mono break-words">{node.skill?.slug ?? NOT_RECORDED} · pinned v{node.skill?.version ?? '?'}</dd>
            <dt className="font-semibold">Role · agent</dt><dd>{node.role_key ?? NOT_RECORDED} · {node.agent?.name ?? NOT_RECORDED}</dd>
            <dt className="font-semibold">Model asked for</dt><dd>{node.requested_model ?? 'The agent’s own'}</dd>
            <dt className="font-semibold">Depends on</dt><dd>{node.depends_on?.length ? node.depends_on.map((k) => titles[k] ?? k).join(', ') : 'Nothing: it starts with the run'}</dd>
            <dt className="font-semibold">Attempts allowed</dt><dd>{node.policy?.attempts_allowed ?? NOT_RECORDED}</dd>
            <dt className="font-semibold">Timeout</dt><dd>{Number.isFinite(node.policy?.timeout_ms) ? `${Math.round(node.policy.timeout_ms / 60000)} min` : NOT_RECORDED}</dd>
            <dt className="font-semibold">If it fails</dt><dd>{failurePolicy(node.policy)}</dd>
            <dt className="font-semibold">Decision</dt><dd>{node.approval === 'required' ? 'A person decides its output in the team’s queue' : 'No decision needed'}</dd>
          </dl>
          {whyNot(node, titles) ? <p className={MUTED}>{whyNot(node, titles)}</p> : null}
        </section>
        <section className="space-y-2">
          <h4 className={H3}>Attempts</h4>
          {node.attempts === null ? <p className="text-amber-800 dark:text-amber-300" data-testid="workflow-attempts-unreadable">Unavailable · the attempts couldn’t be read. This is not a claim that none ran.</p>
            : !node.attempts.length ? <p className={MUTED}>No attempt has run.</p> : (
              <ol className="space-y-2">
                {node.attempts.map((a) => (
                  <li key={a.uid} className="space-y-0.5 rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-800" data-testid="workflow-attempt">
                    <p className="font-semibold">{attemptOf(a.attempt, node.policy?.attempts_allowed)} · {attemptStatus(a.status)}</p>
                    <p className={MUTED} data-testid="workflow-attempt-times">{attemptTimes(a)}</p>
                    <p className={MUTED}>Model: {a.model ?? NOT_RECORDED} · Charged: {money(a.charged_microusd) ?? NOT_RECORDED}</p>
                    {a.refusal ? <p className="text-red-700 dark:text-red-300">{failureWords(a.refusal)} <code className="font-mono text-[11px]">{a.refusal}</code></p> : null}
                    <Link to={`/hq/ai-agents/operations?run=${encodeURIComponent(a.uid)}`} className={LINK}>Open attempt</Link>
                  </li>
                ))}
              </ol>
            )}
        </section>
        <section className="space-y-1">
          <h4 className={H3}>Output</h4>
          {!node.output ? <p className={MUTED}>No output: the node has not run.</p> : (
            <p className={MUTED}>{node.output.recorded ? 'An output is recorded' : 'No output recorded'} · {node.output.evidence_refs} evidence {node.output.evidence_refs === 1 ? 'reference' : 'references'} cited. The output and who decided it are read in the team’s queue, not here.</p>
          )}
        </section>
        <p className={MUTED}>Node cost: Not recorded · waits on cost by version (#4536)</p>
      </div>
    </Lightbox>
  );
}

function BriefPanel({ detail, onClose }) {
  const b = briefState(detail);
  const byKey = Object.fromEntries((detail.nodes ?? []).map((n) => [n.key, n]));
  return (
    <Lightbox label="Final brief" eyebrow="Final brief · a proposal" title={b.title} onClose={onClose} width={640} phone="sheet" testId="workflow-brief-panel">
      <div className="space-y-3 px-5 py-4 text-[12.5px] text-axal-ink dark:text-gray-200">
        {detail.brief?.notice ? <p className="rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-800">{detail.brief.notice}</p> : null}
        <p className={MUTED}>Each section names the nodes that feed it. Complete, Partial or Missing is decided when the brief is assembled; until then each source shows its node’s state and the version it is pinned to.</p>
        <ul className="space-y-2">
          {(detail.brief?.sections ?? []).map((s) => (
            <li key={s.key} className="rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-800" data-testid="workflow-brief-section">
              <p className="font-semibold">{s.title}{s.required ? '' : ' · optional'}</p>
              <ul className="mt-1 space-y-0.5">
                {s.sources.map((k) => {
                  const n = byKey[k];
                  return <li key={k} className="flex flex-wrap items-center gap-2">{n ? <StateChip s={nodeState(n.state)} /> : null}<span>{n?.title ?? k}</span><span className={MUTED}>{n?.skill?.slug ?? NOT_RECORDED} · pinned v{n?.skill?.version ?? '?'}</span></li>;
                })}
              </ul>
            </li>
          ))}
        </ul>
        <p className={MUTED}>{b.line}</p>
      </div>
    </Lightbox>
  );
}

export function WorkflowRunDetail({ uid }) {
  const state = useRead(() => adminWorkflowRunsApi.workflowRun(uid), uid);
  const [open, setOpen] = useState(null);
  if (state.loading) return <Skeleton rows={6} />;
  if (state.error) return <ReadFailed state={state} what="This run" claim="This is not a claim that it has no nodes." />;
  const d = state.data;
  const run = d.run ?? {};
  const st = runStatus(run.status);
  if (d.plan_unreadable) {
    return <Card className="space-y-1 px-4 py-4"><StateChip s={st} /><p role="alert" className="text-[13px] text-axal-ink dark:text-gray-100">The run’s plan couldn’t be read, so its nodes are not shown.</p></Card>;
  }
  const titles = Object.fromEntries((d.nodes ?? []).map((n) => [n.key, n.title]));
  const byKey = Object.fromEntries((d.nodes ?? []).map((n) => [n.key, n]));
  const budget = budgetLine(d.budget);
  const node = open && open !== 'brief' ? byKey[open] : null;
  return (
    <div className="space-y-3" data-testid="workflow-run" data-status={run.status}>
      <nav aria-label="Breadcrumb" className={MUTED}><Link to={BASE} className={LINK}>Workflow runs</Link> › {run.workflow?.name ?? 'Workflow'} run</nav>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className={H2}>{run.workflow?.name ?? run.workflow?.slug ?? 'Workflow'} run</h2>
          <StateChip s={st} testid="workflow-run-status" />
          <p className={MUTED}>One run, frozen at v{run.workflow?.version ?? '?'} when it was admitted. Each node is one assessment; the final brief is a proposal for a person to decide.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/hq/ai-agents/operations" className={BTN}>Open in run log</Link>
          <button type="button" className={BTN} disabled title="Cancelling a run is not switched on yet" data-testid="workflow-cancel">Cancel run</button>
        </div>
      </header>
      <Card className="space-y-3 px-4 py-4">
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Fact k="Workflow"><span>{run.workflow?.name ?? NOT_RECORDED}</span> <span className="block font-mono text-[11.5px] text-axal-muted dark:text-gray-400">{run.workflow?.slug ?? NOT_RECORDED}</span></Fact>
          <Fact k="Version · definition hash"><span className={MONO}>v{run.workflow?.version ?? '?'} · {run.workflow?.definition_hash ? run.workflow.definition_hash.slice(0, 8) : NOT_RECORDED}</span></Fact>
          <Fact k="Scope">{scopeLine(run.scope)}</Fact>
          <Fact k="Started by">{run.started_by?.name ?? NOT_RECORDED}</Fact>
          <Fact k="Started"><span className={MONO}>{run.started_at ?? NOT_RECORDED}</span></Fact>
          <Fact k="Ended">{run.ended_at ? <span className={MONO}>{run.ended_at}</span> : <span className={MUTED}>Not ended</span>}</Fact>
        </dl>
        {run.cancel_requested_at ? <p className="text-[12.5px] text-axal-ink dark:text-gray-200" data-testid="workflow-cancel-requested"><StateChip s={{ word: 'Cancel requested', glyph: '■', tone: 'ink' }} /> <span className={MONO}>{run.cancel_requested_at}</span> · nothing new starts</p> : null}
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-axal-hairline pt-3 dark:border-gray-800">
          <span className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">{budget ?? `Budget: ${NOT_RECORDED}`}</span>
          <span className={MUTED}>The ceiling this plan allows, not spend.</span>
          <span className={MUTED}>Run cost: Not recorded · waits on cost by version (#4536)</span>
        </div>
      </Card>
      {d.attempts_unreadable ? <p role="alert" className="text-[12.5px] text-amber-800 dark:text-amber-300">Unavailable · the attempts couldn’t be read, so no node shows its attempts or costs.</p> : null}
      <section aria-label="Nodes by level" className="grid gap-3 lg:grid-flow-col lg:auto-cols-fr" data-testid="workflow-graph">
        {(d.levels ?? []).map((level, i) => (
          <div key={i} className="space-y-3" data-testid="workflow-level">
            <p className="font-mono text-[11px] uppercase tracking-wider text-axal-muted dark:text-gray-400">Level {i + 1}{i > 0 ? ' · after level ' + i : ''}</p>
            {level.map((k) => byKey[k] ? <NodeCard key={k} node={byKey[k]} titles={titles} onOpen={setOpen} /> : null)}
          </div>
        ))}
        <div className="space-y-3">
          <p className="font-mono text-[11px] uppercase tracking-wider text-axal-muted dark:text-gray-400">Then</p>
          <BriefCard detail={d} onOpen={() => setOpen('brief')} />
        </div>
      </section>
      <Card className="space-y-2 px-4 py-4">
        <h3 className={H3}>The same nodes, as a list</h3>
        <ol className="space-y-1" data-testid="workflow-node-list">
          {(d.nodes ?? []).map((n) => (
            <li key={n.key} className="flex flex-wrap items-center gap-2 text-[12.5px] text-axal-ink dark:text-gray-200">
              <StateChip s={nodeState(n.state)} />
              <button type="button" className={`${LINK} min-h-[44px] sm:min-h-0`} onClick={() => setOpen(n.key)}>{n.title}</button>
              <span className={MUTED}>{n.depends_on?.length ? `after ${n.depends_on.map((k) => titles[k] ?? k).join(', ')}` : 'starts with the run'}</span>
              {whyNot(n, titles) ? <span className={MUTED}>· {whyNot(n, titles)}</span> : null}
            </li>
          ))}
        </ol>
      </Card>
      {node ? <NodePanel node={node} titles={titles} onClose={() => setOpen(null)} /> : null}
      {open === 'brief' ? <BriefPanel detail={d} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

export default function WorkflowRuns({ view }) {
  return view.run ? <WorkflowRunDetail key={view.run} uid={view.run} /> : <WorkflowRunList />;
}
