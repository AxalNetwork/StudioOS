// D10636 part 3 (#10636, BWR-03, BWR-06, BWR-11): milestones and their evidence on Build › KPI, and the revisions of one.
// Nothing here verifies a milestone: recorded evidence is shown, and the verdict stays "Not verified".
import React, { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Unreadable, usePhoneWidth } from '../../ui';
import { workAdapter } from '../work/workAdapter.js';
import { atWords, dayWords, evidenceWords, personWords, revisionWords } from '../work/milestoneModel.js';

const Tag = ({ glyph, tone, children }) => <span className={`fb-ms-tag is-${tone}`}><span aria-hidden="true">{glyph}</span>{children}</span>;
const refused = (e) => e?.status === 403 || (e?.status === 404 && (e.code || e.data?.error) === 'not_found');

function EvidenceItem({ e, projectId }) {
  const w = evidenceWords(e, projectId);
  const title = !w.href ? w.title : w.external ? <a href={w.href} target="_blank" rel="noreferrer">{w.title}</a> : <Link to={w.href}>{w.title}</Link>;
  return <div className="fb-ms-evidence">{title}<span className="fb-ms-muted"> · {w.note}</span></div>;
}
/** What is recorded for the revision that stands; with none, why the project's own releases may not be there to record. */
function Evidence({ m, releases, projectId, onRetry }) {
  if (m.evidence.length) return m.evidence.map((e) => <EvidenceItem key={e.uid} e={e} projectId={projectId} />);
  if (releases.state === 'not_connected') return <><Tag glyph="▲" tone="warn">Unavailable</Tag><div className="fb-ms-muted">This project's repository is not connected. No other project's build is shown in its place.</div></>;
  if (releases.state === 'unreadable') return <><Tag glyph="▲" tone="warn">Unavailable</Tag><div className="fb-ms-muted">This project's releases could not be read. <button type="button" className="fb-ms-link" onClick={onRetry}>Try again</button></div></>;
  return <><span className="fb-ms-muted">None recorded for revision {m.revision}.</span>{releases.state === 'failing' ? <div className="fb-ms-muted">The repository's last sync failed. A newer release may be missing.</div> : null}</>;
}
const text = (v) => (v ? <span className="fb-ms-text">{v}</span> : <span className="fb-ms-muted">Not recorded</span>);
const due = (m) => (m.due_on ? `Due ${dayWords(m.due_on)}` : 'No deadline recorded');
const Verdict = () => <Tag glyph="◌" tone="none">Not verified</Tag>;

function Revisions({ milestone, projectId, adapter }) {
  const id = useId();
  const [read, setRead] = useState({ status: 'loading' });
  const load = useCallback(async () => {
    setRead({ status: 'loading' });
    try { const r = await adapter.milestoneHistory(projectId, milestone.uid); return r.available ? { status: 'ready', data: r.data } : { status: 'off', reason: r.reason }; } catch { return { status: 'error' }; }
  }, [adapter, projectId, milestone.uid]);
  // The revision is here so an edit made in another tab is read again when the list is.
  useEffect(() => { let live = true; load().then((r) => { if (live) setRead(r); }); return () => { live = false; }; }, [load, milestone.revision]);
  const { data } = read, last = data?.revisions?.at(-1);
  return <section className="fb-kpi-card fb-ms-history" aria-labelledby={id} aria-busy={read.status === 'loading'} data-testid="milestone-revisions">
    <h2 id={id}>Revisions of “{milestone.title}”</h2>
    {read.status === 'loading' ? <p className="fb-ms-muted">Reading the revisions…</p> : read.status === 'off' ? <p>{read.reason}</p>
      : read.status === 'error' ? <Unreadable what="These revisions" claim="That is not a sign that nothing changed." onRetry={async () => setRead(await load())} />
        : !data.revisions.length ? <p>No revision is on record. This milestone is older than its history, which begins with its next change.</p>
          : <ol>{data.revisions.map((r) => <li key={r.revision}><strong>Revision {r.revision}</strong> · {r.kind === 'found' ? '' : `${atWords(r.at)} · `}{revisionWords(r)}{/[.]$/.test(revisionWords(r)) ? '' : '.'}{r.reason ? ` Reason: “${r.reason}”` : ''}
            {r.evidence.map((e) => <div key={e.uid} className={e.withdrawn ? 'fb-ms-withdrawn' : undefined}><EvidenceItem e={e} projectId={projectId} />{e.withdrawn ? <span className="fb-ms-muted">Withdrawn {atWords(e.withdrawn.at)} by {personWords(e.withdrawn.by)}. Reason: “{e.withdrawn.reason}”</span> : null}</div>)}</li>)}</ol>}
    {data?.more ? <p className="fb-ms-muted">Only the newest {data.revisions.length} are shown, back to revision {last.revision}.</p> : null}
    <p className="fb-ms-muted">Evidence stays bound to the revision it was recorded against.</p>
  </section>;
}

export default function BuildMilestones({ projectId, adapter = workAdapter }) {
  const phone = usePhoneWidth();
  const [read, setRead] = useState({ status: 'loading' });
  const [chosen, setChosen] = useState(null);
  const load = useCallback(async () => {
    try { const r = await adapter.milestoneEvidence(projectId); return r.available ? { status: 'ready', data: r.data } : { status: 'off' }; } catch (e) { return { status: refused(e) ? 'denied' : 'error' }; }
  }, [adapter, projectId]);
  useEffect(() => { let live = true; setRead({ status: 'loading' }); setChosen(null); load().then((r) => { if (live) setRead(r); }); return () => { live = false; }; }, [load]);
  const retry = async () => { setRead({ status: 'loading' }); setRead(await load()); };
  const { data } = read, rows = data?.milestones || [], shown = rows.find((m) => m.uid === chosen) || rows[0];
  const settings = `/projects/${projectId}/settings`;
  const pick = (m) => <button type="button" className="fb-ms-link" aria-pressed={shown.uid === m.uid} onClick={() => setChosen(m.uid)}>Revision {m.revision}{m.revised_at ? ` · ${atWords(m.revised_at)}` : ''}<span className="sr-only">, show the revisions of {m.title}</span></button>;
  const closed = (m) => (m.state === 'closed' ? <span className="fb-ms-muted"> · Closed</span> : null);
  return <div className="fb-ms" data-testid="build-milestones">
    <section className="fb-kpi-card" aria-label="Milestones" aria-busy={read.status === 'loading'}>
      <div className="fb-ms-head"><div><h2>Milestones and their evidence</h2><p className="fb-ms-muted">A milestone is verified by a reviewed artifact or a build result from this project, never by a finished task.</p></div>
        {data?.can_edit ? <Link className="fb-ms-button" to={settings}>{rows.length ? 'Add or edit in Settings' : 'Add a milestone'}</Link> : null}</div>
      {read.status === 'loading' ? <p className="fb-ms-pad">Reading the milestones…</p>
        : read.status === 'off' ? <p className="fb-ms-pad">Milestones are part of Work, which is not switched on yet.</p>
          : read.status === 'denied' ? <p className="fb-ms-pad">Only this startup's team can read its milestones.</p>
            : read.status === 'error' ? <div className="fb-ms-pad"><Unreadable what="The milestones" claim="That is not a sign that there are none." onRetry={retry} /></div>
              : !rows.length ? <p className="fb-ms-pad">No milestones yet.</p>
                : phone ? <ul className="fb-ms-cards">{rows.map((m) => <li key={m.uid}><strong>{m.title}</strong><span className="fb-ms-muted">{personWords(m.owner)} · {due(m)}{closed(m)}</span>{pick(m)}
                  <div><b>Outcome metric:</b> {text(m.outcome_metric)}</div><div><b>Acceptance condition:</b> {text(m.acceptance_condition)}</div><div><b>Evidence:</b> <Evidence m={m} releases={data.sources.releases} projectId={projectId} onRetry={retry} /></div><Verdict /></li>)}</ul>
                  : <div className="fb-ms-wrap"><table className="fb-ms-table"><thead><tr>{['Milestone', 'Owner · deadline', 'Outcome metric', 'Acceptance condition', 'Evidence', 'Verdict'].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
                    <tbody>{rows.map((m) => <tr key={m.uid}><th scope="row"><strong>{m.title}</strong>{closed(m)}<div>{pick(m)}</div></th><td>{personWords(m.owner)}<div className="fb-ms-muted">{due(m)}</div></td><td>{text(m.outcome_metric)}</td><td>{text(m.acceptance_condition)}</td>
                      <td><Evidence m={m} releases={data.sources.releases} projectId={projectId} onRetry={retry} /></td><td><Verdict /></td></tr>)}</tbody></table></div>}
    </section>
    {shown ? <Revisions key={shown.uid} milestone={shown} projectId={projectId} adapter={adapter} /> : null}
  </div>;
}
