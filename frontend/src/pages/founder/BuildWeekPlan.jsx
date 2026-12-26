// D10636 part 4 (#10636, BWR-01, BWR-05 to BWR-07): the week against one milestone, its capacity, its plan and what is
// unfinished. Every figure comes from the project's Work. A figure nobody records says so, and nothing here is saved.
import React, { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Unreadable, Unrecorded, usePhoneWidth } from '../../ui';
import { workAdapter } from '../work/workAdapter.js';
import { dayWords, personWords } from '../work/milestoneModel.js';
import { STATUS, agentWords, blockerWords, capacityOf, countWords, deliveryWords, estimateWords, isUnfinished, milestoneShown, overWords, personCapacityWords, planOf, weekOf } from './weekPlanModel.js';
import './buildWeekPlan.css';

const refused = (e) => e?.status === 403 || (e?.status === 404 && (e.code || e.data?.error) === 'not_found');
/** One read on its own, so a failed one costs its own card and not the page. */
function useRead(call) {
  const [read, setRead] = useState({ status: 'loading' });
  const load = useCallback(async () => {
    try { const r = await call(); return r.available ? { status: 'ready', data: r.data } : { status: 'off' }; } catch (e) { return { status: refused(e) ? 'denied' : 'error' }; }
  }, [call]);
  useEffect(() => { let live = true; setRead({ status: 'loading' }); load().then((r) => { if (live) setRead(r); }); return () => { live = false; }; }, [load]);
  return [read, async () => { setRead({ status: 'loading' }); setRead(await load()); }];
}

const Tag = ({ status }) => <span className={`fb-wp-tag is-${status}`}><span aria-hidden="true">{STATUS[status].glyph}</span>{STATUS[status].word}</span>;
const Muted = ({ children }) => <span className="fb-wp-muted">{children}</span>;

function Milestone({ read, onRetry, projectId, chosen, onChoose }) {
  const id = useId(), pick = useId();
  const { open, shown: m } = milestoneShown(read.data?.milestones, chosen);
  return <section className="fb-wp-card" aria-labelledby={id} aria-busy={read.status === 'loading'} data-testid="week-milestone">
    <h2 id={id}>{m ? m.title : 'Milestone'}</h2>
    {read.status === 'loading' ? <p>Reading the milestones…</p>
      : read.status === 'error' ? <Unreadable what="The milestones" claim="That is not a sign that there are none." onRetry={onRetry} />
        : !m ? <><p>No open milestone. Add one in Project settings to plan the week against it.</p>{read.data.can_edit ? <Link className="fb-wp-button" to={`/projects/${projectId}/settings`}>Add a milestone</Link> : null}</>
          : <>
            <dl><dt>Owner</dt><dd>{personWords(m.owner)}</dd><dt>Deadline</dt><dd>{m.due_on ? dayWords(m.due_on) : 'No deadline recorded'}</dd>
              <dt>Outcome metric</dt><dd>{m.outcome_metric || <Muted>Not recorded</Muted>}</dd><dt>Acceptance condition</dt><dd>{m.acceptance_condition || <Muted>Not recorded</Muted>}</dd></dl>
            <p><strong>Not verified.</strong> A finished task alone does not verify a milestone. {m.evidence.length ? `Evidence recorded for revision ${m.revision}: ${m.evidence.length}.` : `No evidence is recorded for revision ${m.revision}.`}</p>
            <div className="fb-wp-actions">
              {open.length > 1 ? <span className="fb-wp-pick"><label htmlFor={pick}>Plan against</label><select id={pick} value={m.uid} onChange={(e) => onChoose(e.target.value)}>{open.map((x) => <option key={x.uid} value={x.uid}>{x.title}</option>)}</select></span> : null}
              <Link className="fb-wp-button" to={`/build/kpi?project_id=${projectId}`}>Open KPI</Link>
            </div>
            <Muted>{m.uid === open[0].uid ? 'The open milestone due first. ' : ''}Which milestone a week serves is not recorded.</Muted>
          </>}
  </section>;
}

function Capacity({ read, onRetry, waiting }) {
  const id = useId();
  const c = read.status === 'ready' ? capacityOf(read.data) : null;
  const waits = waiting.map((r) => `“${r.card.title}” ${blockerWords(r.card).replace(/^W/, 'w')}`);
  return <section className="fb-wp-capacity" aria-labelledby={id} aria-busy={read.status === 'loading'} data-testid="week-capacity">
    <h2 id={id}>Capacity this week <Muted>· three kinds, never added together</Muted></h2>
    <div className="fb-wp-three">
      <div className="fb-wp-card"><h3>People</h3>
        {read.status === 'loading' ? <p>Reading the workload…</p> : read.status !== 'ready' ? <Unreadable what="The workload" claim="That is not a sign that nobody has work." onRetry={onRetry} />
          : !c.people.length ? <p>No open work is assigned to a person, and no capacity is recorded.</p>
            : <><strong className="fb-wp-figure">{c.planned} {c.capacity == null ? 'points planned' : `of ${c.capacity} points planned`}</strong>
              {c.capacity == null ? <p>{c.recorded ? `Capacity is recorded for ${c.recorded} of ${c.people.length} people, so there is no total.` : 'No one has entered a weekly capacity, so over-allocation cannot be read.'}</p> : null}
              <ul>{c.people.map((p) => <li key={p.uid}>{personCapacityWords(p)}</li>)}</ul>
              <Muted>Open work only, in estimate points.{c.unestimated ? ' Work with no estimate is not in the total.' : ''}</Muted></>}
      </div>
      <div className="fb-wp-card"><h3>AI budget</h3><Unrecorded reason="No weekly AI budget is kept for a venture" /><p>No weekly AI budget is kept for a venture.</p></div>
      <div className="fb-wp-card"><h3>Technical</h3><Unrecorded reason="No build slots are kept for a venture" /><p>No build slots are kept for a venture.</p></div>
    </div>
    {c?.over.length || waits.length ? <div className="fb-wp-warning" role="status" data-testid="week-warning"><span aria-hidden="true">↑</span><div>
      {c?.over.length ? <p><strong>Over-allocated: {overWords(c.over)}.</strong></p> : null}
      {waits.length ? <p>{waits.length === 1 ? 'One item waits' : `${waits.length} items wait`} on unfinished work: {waits.join('; ')}.</p> : null}</div></div> : null}
  </section>;
}

function Plan({ rows, projectId, milestone, phone }) {
  const cell = (r) => {
    const { card: c } = r, blockers = blockerWords(c), delivery = deliveryWords(c), agents = agentWords(c), estimate = estimateWords(c);
    return {
      work: <><Link to={`/projects/${projectId}/work?item=${encodeURIComponent(c.uid)}`}>{c.title}</Link><Muted>{c.milestone ? (c.milestone.uid === milestone?.uid ? 'Serves the milestone · ' : `Serves “${c.milestone.title}” · `) : ''}{c.scheduled ? 'Scheduled' : 'Due'} {dayWords(r.day)}</Muted></>,
      who: c.assignee?.kind === 'person' ? <>{c.assignee.name || 'Name not recorded'}{c.needs_reassignment ? <Muted>No longer on the Team</Muted> : null}</> : <Muted>No one named</Muted>,
      agents: agents || <Muted>None</Muted>, estimate: estimate || <Muted>Not estimated</Muted>,
      blockers: blockers ? <span className="fb-wp-blocked">{blockers}</span> : <Muted>None</Muted>, delivery: delivery || <Muted>Not recorded</Muted>,
    };
  };
  if (phone) return <ul className="fb-wp-cards">{rows.map((r) => { const c = cell(r); return <li key={r.card.uid}>{c.work}<Tag status={r.status} /><div><b>Responsible:</b> {c.who}</div><div><b>AI contributors:</b> {c.agents}</div><div><b>Estimate:</b> {c.estimate}</div><div><b>Blockers:</b> {c.blockers}</div><div><b>Supporting delivery:</b> {c.delivery}</div></li>; })}</ul>;
  return <div className="fb-wp-wrap"><table className="fb-wp-table"><thead><tr>{['Work', 'Responsible', 'AI contributors', 'Estimate', 'Blockers', 'Supporting delivery', 'Status'].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
    <tbody>{rows.map((r) => { const c = cell(r); return <tr key={r.card.uid}><th scope="row">{c.work}</th><td>{c.who}</td><td>{c.agents}</td><td>{c.estimate}</td><td>{c.blockers}</td><td>{c.delivery}</td><td><Tag status={r.status} /></td></tr>; })}</tbody></table></div>;
}

function Actuals({ plan, projectId }) {
  const id = useId(), why = useId();
  const open = plan.planned.filter((r) => isUnfinished(r.status)), ended = plan.planned.filter((r) => r.status === 'stopped');
  return <section className="fb-wp-card" aria-labelledby={id} data-testid="week-actuals">
    <div className="fb-wp-head"><h2 id={id}>Plan against actuals</h2><Muted>{countWords(plan.planned)}</Muted></div>
    {open.length ? <><p id={why}>Move to next week is not available: how often an item has moved is not recorded.</p>
      <ul className="fb-wp-moves">{open.map((r) => <li key={r.card.uid}><div><strong>{r.card.title}</strong><Muted>{STATUS[r.status].word}</Muted></div>
        <button type="button" className="fb-wp-button" aria-disabled="true" aria-describedby={why}>Move to next week<span className="sr-only">, {r.card.title}</span></button></li>)}</ul></> : null}
    {ended.length ? <p><strong>Stopped:</strong> {ended.map((r) => r.card.title).join(', ')}. Why is not recorded.</p> : null}
    {plan.earlier.length ? <p data-testid="week-earlier"><strong>Still open from before this week: {plan.earlier.length}.</strong> The oldest is “{plan.earlier[0].card.title}”, {dayWords(plan.earlier[0].day)}. They are not counted above.</p> : null}
    <div className="fb-wp-actions"><Link className="fb-wp-button" to={`/build/cadence?project_id=${projectId}`}>Start the weekly review</Link><Link className="fb-wp-button" to={`/projects/${projectId}/work`}>Open Work</Link></div>
  </section>;
}

export default function BuildWeekPlan({ projectId, adapter = workAdapter, now }) {
  const phone = usePhoneWidth(), id = useId();
  const [chosen, setChosen] = useState(null);
  const [board, retryBoard] = useRead(useCallback(() => adapter.board(projectId), [adapter, projectId]));
  const [milestones, retryMilestones] = useRead(useCallback(() => adapter.milestoneEvidence(projectId), [adapter, projectId]));
  const [workload, retryWorkload] = useRead(useCallback(() => adapter.workload(projectId, { weeks: 1 }), [adapter, projectId]));
  // Work being off, or closed to this person, is one fact about all three reads, so it is said once.
  const all = [board, milestones, workload], is = (status) => all.some((r) => r.status === status);
  if (is('off') || is('denied')) return <section className="fb-wp-card" data-testid="build-week-plan"><h2>The plan</h2><p>{is('off') ? 'The weekly plan is part of Work, which is not switched on yet.' : 'Only this startup’s team can read its weekly plan. Ask its founder for a place on the team.'}</p></section>;
  const plan = board.status === 'ready' ? planOf(board.data?.items, weekOf(now)) : null;
  const { shown } = milestoneShown(milestones.data?.milestones, chosen);
  return <div className="fb-wp" data-testid="build-week-plan">
    <Milestone read={milestones} onRetry={retryMilestones} projectId={projectId} chosen={chosen} onChoose={setChosen} />
    <Capacity read={workload} onRetry={retryWorkload} waiting={(plan?.planned || []).filter((r) => r.status === 'blocked' && r.card.blockers?.length)} />
    <section className="fb-wp-card" aria-labelledby={id} aria-busy={board.status === 'loading'} data-testid="week-plan">
      <h2 id={id}>The plan</h2>
      {board.status === 'loading' ? <p>Loading this week…</p>
        : board.status === 'error' ? <Unreadable what="This week’s plan" claim="That is not a sign that nothing is planned." onRetry={retryBoard} />
          : !plan.planned.length ? <p>Nothing is planned for this week. An item is in the plan when its time block or due date falls in it. Give one a time block with Schedule work, in Workload. <Link to={`/projects/${projectId}/work?view=workload`}>Open Workload</Link></p>
            : <Plan rows={plan.planned} projectId={projectId} milestone={shown} phone={phone} />}
    </section>
    {plan && (plan.planned.length || plan.earlier.length) ? <Actuals plan={plan} projectId={projectId} /> : null}
  </div>;
}
