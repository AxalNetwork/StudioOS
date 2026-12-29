/**
 * D10637-p1 (#10637, HG01) — "Unmet delivery needs" on Grow › Talent: the
 * responsibilities Team › Coverage records as a gap or thin, and Defer.
 *
 * One list for every width: a grid row on a desktop, a stacked card on a phone.
 * Resolve opens one row at a time. Defer is the only decision here; changing
 * who covers the work is Team's. A deferred row stays listed as the gap it is.
 *
 * STATES. No company, no coverage list, everything covered, not a member,
 * could not be read, and read but not allowed to defer each say so in words. A
 * failed read is never drawn as "all covered".
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { growTalentGapsApi } from '../../lib/api/growTalentGaps';
import { DataState, Unrecorded } from '../../ui/Honesty';

const day = (v) => {
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : `${String(v).replace(' ', 'T').replace(/Z?$/, 'Z')}`);
  return Number.isNaN(d.getTime()) ? String(v) : new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d);
};
const time = (v) => new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(v));
const tomorrow = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const COVERAGE = { gap: ['✕', 'Gap'], thin: ['◐', 'Thin'] };

export default function TalentGaps({ projectId }) {
  const [read, setRead] = useState({ state: 'loading' });
  const [open, setOpen] = useState(null);
  const [said, setSaid] = useState('');
  const titleId = useId();
  const run = useRef(0);
  const load = useCallback(async () => {
    const mine = ++run.current;
    try {
      const data = await growTalentGapsApi.read(projectId);
      // An answer in another shape is a list this page cannot read, not an empty one.
      if (!Array.isArray(data?.gaps) || Number.isNaN(Date.parse(data.read_at))) throw new Error('unreadable');
      if (mine === run.current) setRead({ state: 'value', data });
    } catch (e) {
      if (mine === run.current) setRead({ state: e?.status === 403 || e?.status === 404 ? 'refused' : 'unavailable', message: e?.message });
    }
  }, [projectId]);
  useEffect(() => { load(); return () => { run.current += 1; }; }, [load]);

  const coverage = `/build/team?mode=workspace&project_id=${encodeURIComponent(projectId)}&tab=coverage`;
  const { data } = read;
  return <section className="a5-card min-w-0" aria-labelledby={titleId} data-testid="talent-gaps">
    <div className="fg-gaps-head">
      <div><h2 id={titleId}>Unmet delivery needs</h2><p>Responsibilities with no one fully covering them, read from Team › Coverage</p></div>
      {data && <span>Read {time(data.read_at)}</span>}
    </div>
    <p className="sr-only" role="status">{said}</p>
    {read.state === 'loading' ? <p className="fg-gaps-line" role="status">Loading unmet delivery needs…</p>
      : read.state === 'refused' ? <DataState state="refused" size="block" what="Unmet delivery needs" reason={read.message} />
      : read.state === 'unavailable' ? <DataState state="unavailable" size="block" what="Coverage" claim="Gaps are not shown as zero. The rest of Talent still works." onRetry={load} retryLabel="Try again" />
      : !data.company ? <p className="fg-gaps-line"><Unrecorded /> This venture has no company, so no one has recorded who covers its work.</p>
      : data.tracked == null ? <p className="fg-gaps-line"><Unrecorded /> No responsibility is listed for {data.company.name} yet. <Link to={coverage}>Open Coverage in Team</Link></p>
      : <>
        {data.gaps.length === 0 ? <p className="fg-gaps-line"><b>Every listed responsibility is covered.</b></p>
          : <ul className="fg-gaps" aria-label="Uncovered responsibilities">
            {data.gaps.map((g) => <Gap key={g.function_name} gap={g} data={data} projectId={projectId} coverage={coverage}
              open={open === g.function_name} onToggle={() => setOpen(open === g.function_name ? null : g.function_name)}
              onReload={load} onDeferred={(next, until) => {
                run.current += 1;
                setRead({ state: 'value', data: next });
                setSaid(`${g.function_name} is deferred to ${day(until)}. It stays on this list.`);
              }} />)}
          </ul>}
        <div className="fg-gaps-foot">
          <span>{data.gaps.length} of {data.tracked} {data.tracked === 1 ? 'responsibility needs' : 'responsibilities need'} someone · {data.covered} covered
            {data.coverage_saved_at && <> · coverage last saved {day(data.coverage_saved_at)}. When each gap opened is not recorded.</>}</span>
          <Link to={coverage}>Open Coverage in Team</Link>
        </div>
      </>}
  </section>;
}

function Gap({ gap, data, projectId, coverage, open, onToggle, onDeferred, onReload }) {
  const panel = useId();
  const button = useRef(null);
  const [glyph, word] = COVERAGE[gap.state];
  const d = gap.deferral;
  return <li data-testid={`talent-gap-${gap.function_name}`}>
    <div className="fg-gap-row">
      <h3>{gap.function_name}</h3>
      <span className={`fg-gap-chip is-${gap.state}`}><span aria-hidden="true">{glyph}</span>{word}</span>
      <span className="fg-gap-who">{gap.covered_by ? (gap.state === 'thin' ? `${gap.covered_by} · part` : gap.covered_by) : gap.state === 'gap' ? 'Unassigned' : <Unrecorded>Who covers it is not recorded</Unrecorded>}</span>
      <button ref={button} type="button" className="fg-gap-btn" aria-expanded={open} aria-controls={panel} aria-label={`Resolve ${gap.function_name}`} onClick={onToggle}>Resolve</button>
    </div>
    {d && <p className="fg-gap-deferred"><b>{d.ended ? `Deferral ended ${day(d.until)}` : `Deferred to ${day(d.until)}`}</b> · {d.reason}
      <small>{d.decided_by || 'Someone no longer listed'}, {day(d.decided_at)}</small></p>}
    <div id={panel} hidden={!open}>
      {open && <Resolve gap={gap} data={data} projectId={projectId} coverage={coverage} onReload={onReload}
        onClose={() => { onToggle(); button.current?.focus(); }} onDeferred={onDeferred} />}
    </div>
  </li>;
}

function Resolve({ gap, data, projectId, coverage, onClose, onDeferred, onReload }) {
  const id = useId();
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const blocked = !data.can_defer;
  const why = blocked ? data.defer_blocked : !until || !reason.trim() ? 'Pick a date and say why.' : null;
  async function submit(e) {
    e.preventDefault();
    if (why || busy) return;
    setBusy(true); setError(null);
    try {
      const next = await growTalentGapsApi.defer(projectId, { function_name: gap.function_name, until, reason: reason.trim(), replaces: gap.deferral?.uid ?? null });
      onDeferred(next, until);
      onClose();
    } catch (err) {
      setError({ message: err?.message || 'This could not be saved. Try again.', stale: err?.status === 409 || err?.status === 404 });
      setBusy(false);
    }
  }
  return <div className="fg-gap-resolve" role="group" aria-label={`Resolve ${gap.function_name}`}>
    <form onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <h4>{gap.deferral ? 'Change the date' : 'Defer'}</h4>
      <p>Pick a date to come back to it. It stays listed here as a {gap.state === 'gap' ? 'gap' : 'thin responsibility'} until then.</p>
      <label htmlFor={`${id}d`}>Come back on</label>
      <input id={`${id}d`} type="date" min={tomorrow()} value={until} disabled={blocked} onChange={(e) => setUntil(e.target.value)} />
      <label htmlFor={`${id}r`}>Why it can wait</label>
      <textarea id={`${id}r`} rows={2} maxLength={500} value={reason} disabled={blocked} onChange={(e) => setReason(e.target.value)} />
      {error && <p className="fg-gap-error" role="alert">{error.message} {error.stale && <button type="button" onClick={() => { setError(null); onReload(); }}>Reload the list</button>}</p>}
      <div className="fg-gap-actions">
        <button type="submit" className="fg-gap-btn is-primary" aria-disabled={!!why || busy} aria-describedby={why ? `${id}w` : undefined}>{busy ? 'Saving…' : 'Defer'}</button>
        <button type="button" className="fg-gap-btn" onClick={onClose}>Close</button>
      </div>
      {why && <p id={`${id}w`} className="fg-gap-why">{why}</p>}
    </form>
    <div>
      <h4>Give it to someone</h4>
      <p>Record who covers it on Team. Asking a teammate to accept it, and requesting a role for it, are not available here yet.</p>
      <Link to={coverage}>Change who covers it</Link>
      <Link to={`/grow/team-expansion/new?project_id=${encodeURIComponent(projectId)}`}>Open a role</Link>
    </div>
  </div>;
}
