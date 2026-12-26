// D10636 part 5 (#10636, BWR-04, BWR-06, BWR-12): the technology review, this venture's own repository and its releases this
// week. No build is kept for a venture, so none is claimed, and another project's record is never shown in its place.
import React, { useCallback, useId } from 'react';
import { Link } from 'react-router-dom';
import { Sheet, Unreadable, Unrecorded } from '../../ui';
import { evidenceWords } from '../work/milestoneModel.js';
import { releasesOf, weekOf } from './weekPlanModel.js';
import { useWorkRead } from './useWorkRead.js';
import './buildWeekPlan.css';

const CONNECTORS = '/account/connectors';
function Release({ item }) {
  const w = evidenceWords({ kind: 'release', ...item });
  return <li>{w.href ? <a href={w.href} target="_blank" rel="noreferrer">{w.title}</a> : <strong>{w.title}</strong>}<span className="fb-wp-muted"> · {w.note}</span></li>;
}
function Repository({ state }) {
  if (state === 'connected') return <p><strong>Connected.</strong> Only this venture’s own repository is read here.</p>;
  if (state === 'failing') return <><p><strong>Connected, but its last sync failed.</strong> A newer release may be missing.</p><Link className="fb-wp-button" to={CONNECTORS}>Open connectors</Link></>;
  return <><p><strong>Unavailable.</strong> This venture’s repository is not connected. Nothing from another project is shown in its place.</p><Link className="fb-wp-button" to={CONNECTORS}>Connect repository access</Link></>;
}

export default function TechnologyReview({ projectId, adapter, now, onClose }) {
  const repo = useId(), builds = useId(), rel = useId();
  const [read, retry] = useWorkRead(useCallback(() => adapter.milestoneEvidence(projectId), [adapter, projectId]));
  const source = read.data?.sources?.releases, unread = read.status === 'error' || source?.state === 'unreadable';
  const r = source && !unread ? releasesOf(source, weekOf(now)) : null;
  return <Sheet title="Technology review" width={560} phone="sheet" onClose={onClose}>
    <div className="fb-wp fb-wp-review" data-testid="technology-review" aria-busy={read.status === 'loading'}>
      {read.status === 'loading' ? <p>Reading this venture’s repository…</p>
        : read.status === 'off' ? <p>The technology review is part of Work, which is not switched on yet.</p>
          : read.status === 'denied' ? <p>Only this startup’s team can read its technology review.</p>
            : unread ? <Unreadable what="This venture’s repository record" claim="That is not a sign that nothing was released." onRetry={retry} />
              : <>
                <section className="fb-wp-card" aria-labelledby={repo}><h3 id={repo}>Repository</h3><Repository state={source.state} /></section>
                <section className="fb-wp-card" aria-labelledby={builds}><h3 id={builds}>Builds this week</h3><Unrecorded reason="No build results are kept for a venture" /><p>No build results are kept for a venture yet.</p></section>
                <section className="fb-wp-card" aria-labelledby={rel} data-testid="review-releases"><h3 id={rel}>Releases this week</h3>
                  {source.state === 'not_connected' && !source.items.length ? <p>Unavailable until the repository is connected.</p> : <>
                    <p><strong>{r.count}</strong></p>
                    {r.week.length ? <ul>{r.week.map((x) => <Release key={x.ref} item={x} />)}</ul> : null}
                    {r.last ? <><p>The last one before this week:</p><ul><Release item={r.last} /></ul></> : null}
                    {r.undated ? <p>No publish date is recorded for {r.undated} {r.undated === 1 ? 'release' : 'releases'}, so no week counts {r.undated === 1 ? 'it' : 'them'}.</p> : null}
                    {source.state === 'not_connected' ? <p>These were read while the repository was connected. A newer release may be missing.</p> : null}</>}
                </section>
                <p>Record a release as evidence for a milestone in <Link to={`/projects/${projectId}/settings`}>Project settings</Link>.</p>
              </>}
    </div>
  </Sheet>;
}
