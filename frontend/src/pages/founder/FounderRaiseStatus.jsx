import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, ChevronRight, CircleDot, FileText, RefreshCw, Target } from 'lucide-react';
import { api } from '../../lib/api';
import { text } from '../../lib/absence';
import { WorkerRail } from '../../ui';
import './founderRaiseStatus.css';
import ZoneToolbar from '../../workspaces/ZoneToolbar';
import { founderZoneActions } from '../../workspaces/founderZoneActions';
import { founderZoneFilters } from '../../workspaces/founderZoneFilters';
import { LensLink } from '../../workspaces/lens';
import { RoundReview, useRoundReview } from '../raise/round/RoundReview.jsx';

const asList = (value, key) => Array.isArray(value) ? value : (Array.isArray(value?.[key]) ? value[key] : []);
const clean = (value) => String(value ?? '').trim();
const money = (value, currency = 'USD') => {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return 'Not recorded';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(value));
};
const date = (value) => {
  if (!value) return 'Not recorded';
  const parsed = new Date(`${value}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? String(value) : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(parsed);
};
const stateText = (value) => text(value).replace(/[_-]/g, ' ');
const stateTone = (value) => {
  const normalized = clean(value).toLowerCase();
  if (['signed', 'filed', 'closed', 'done', 'passed', 'committed'].includes(normalized)) return 'good';
  if (['due', 'partial', 'in progress', 'active', 'contacted'].includes(normalized)) return 'warn';
  return 'open';
};

export default function FounderRaiseStatus() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedId = searchParams.get('project_id');
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState(Number(requestedId) || null);
  const [records, setRecords] = useState({});
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('overview');
  const lastAutoLoad = useRef(null);

  const load = async () => {
    setLoading(true);
    const nextErrors = {};
    try {
      const listResponse = await api.listProjects();
      const available = asList(listResponse, 'items');
      const requested = Number(requestedId);
      const selected = available.find((item) => Number(item.id) === requested) || available[0];
      setProjects(available);
      setProjectId(selected?.id || null);
      if (!selected) {
        setRecords({});
        setLoading(false);
        return;
      }
      if (String(selected.id) !== requestedId) {
        setSearchParams((old) => {
          const next = new URLSearchParams(old);
          next.set('project_id', String(selected.id));
          return next;
        }, { replace: true });
      }
      const calls = {
        round: api.raiseRound(selected.id),
        prospects: api.raiseProspects(selected.id),
        legal: api.listDocuments(selected.id),
      };
      const results = await Promise.allSettled(Object.entries(calls).map(async ([key, request]) => [key, await request]));
      const next = {};
      results.forEach((result, index) => {
        const key = Object.keys(calls)[index];
        if (result.status === 'fulfilled') next[key] = result.value[1];
        else nextErrors[key] = result.reason?.message || 'Unavailable';
      });
      setRecords(next);
    } catch (cause) {
      nextErrors.projects = cause?.message || 'The project list is unavailable.';
      setRecords({});
    } finally {
      setErrors(nextErrors);
      setLoading(false);
    }
  };

  useEffect(() => {
    const key = requestedId || 'default';
    if (lastAutoLoad.current === key) return;
    lastAutoLoad.current = key;
    load();
  }, [requestedId]);

  const project = projects.find((item) => Number(item.id) === Number(projectId));
  // D10647 part 3 (#10647): the round's revisions, above the open items. `?view=` is one of its own pages.
  const review = useRoundReview(project?.id || null);
  const roundPage = review.latest && ['readiness', 'history', 'compare'].includes(searchParams.get('view')) ? searchParams.get('view') : null;
  const showRoundPage = (name) => setSearchParams((old) => {
    const next = new URLSearchParams(old);
    if (name) next.set('view', name); else next.delete('view');
    return next;
  });
  const roundInfo = records.round || {};
  const round = roundInfo.round || null;
  const prospects = asList(records.prospects, 'items');
  const documents = asList(records.legal, 'documents');
  // `at` IS THE FIX FOR THE `Timeline` CHIP, and it is one line per source.
  //
  // That chip was refused with "the assembled rows carry a state but no date, so
  // they cannot be put in order" — a true statement about THESE OBJECTS and a
  // false one about the data behind them. `raise_prospects` and `legal_documents`
  // both carry `created_at` and `updated_at`, and both routes `SELECT *`, so every
  // date was already on this page; the mapper simply did not copy it across. The
  // refusal described its own twenty lines and read as a fact about the API.
  //
  // `updated_at` LEADS, because the question the timeline answers is "what moved
  // last", not "what was filed first". A row with neither is kept and sorts last
  // rather than being dropped: a document with no timestamp is still a document.
  const rows = useMemo(() => [
    ...documents.map((document, index) => ({
      id: `document-${document.id || index}`,
      label: text(document.title || document.name || document.doc_type, 'Untitled legal document'),
      owner: text(document.owner_name || document.owner, 'Not recorded'),
      state: stateText(document.status),
      holds: text(document.holds_up || document.blocks || document.next_step, 'Not recorded'),
      at: document.updated_at || document.created_at || null,
      source: 'Legal record',
    })),
    ...prospects.map((prospect, index) => ({
      id: `prospect-${prospect.id || index}`,
      label: text(prospect.name || prospect.investor_name || prospect.company, 'Unnamed investor prospect'),
      owner: text(prospect.owner_name || prospect.owner, 'Not recorded'),
      state: stateText(prospect.stage || prospect.status),
      holds: text(prospect.next_step || prospect.notes || prospect.holds_up, 'Not recorded'),
      at: prospect.updated_at || prospect.created_at || null,
      source: 'Investor prospect',
    })),
  ], [documents, prospects]);
  // `Date.parse` on a stored `YYYY-MM-DD HH:MM:SS` is the one comparison this
  // needs and the only place a bad string can appear as a confident order, so an
  // unparseable stamp sorts LAST rather than as epoch zero — which would put it
  // at the top under the heading "most recent".
  const stampOf = (row) => {
    const t = Date.parse(row.at || '');
    return Number.isFinite(t) ? t : -Infinity;
  };
  const visibleRows = filter === 'blockers' ? rows.filter((row) => !['signed', 'filed', 'closed', 'done', 'passed', 'committed'].includes(row.state.toLowerCase()))
    : filter === 'investors' ? rows.filter((row) => row.source === 'Investor prospect')
      : filter === 'timeline' ? [...rows].sort((a, b) => stampOf(b) - stampOf(a))
        : rows;
  const target = round?.target_amount;
  const raised = roundInfo.raised;
  const coverage = target != null && Number(target) > 0 && Number.isFinite(Number(raised)) ? Math.min(100, Math.round(Number(raised) / Number(target) * 100)) : null;
  const query = projectId ? `?project_id=${projectId}` : '';
  const blockerCount = Array.isArray(roundInfo.blockers) ? roundInfo.blockers.length : (Number.isFinite(Number(roundInfo.blockers)) ? Number(roundInfo.blockers) : null);
  const openDate = round?.open_date || round?.opened_at || round?.start_date;

  return <main className="fr-status" data-testid="founder-raise-status">
    <div className="fr-status-shell">
      <section className="fr-status-main">
        <header className="fr-status-header">
          <div className="fr-status-crumb"><Link to="/raise/pitch" data-testid="link-status-back"><ArrowLeft size={13} /> Raise</Link><span>/</span><strong>Status</strong>{roundPage ? <><span>/</span><strong>{{ readiness: 'Readiness', history: 'Round revisions', compare: 'Compare' }[roundPage]}</strong></> : null}</div>
          <div className="fr-status-title-row"><div><h1>Raise war-room</h1><p className="fr-status-subtitle">Blockers, investor list, timeline and the pace that decides the close.</p></div></div>
          <nav className="fr-status-zone-nav" aria-label="Raise sections">
            <LensLink to={query ? `/raise/status${query}` : '/raise/status'} className="is-active" data-testid="link-status-zone">Status</LensLink>
            <LensLink to={`/raise/pitch${query}`}>Pitch</LensLink><LensLink to={`/raise/capital${query}`}>Capital</LensLink><LensLink to={`/raise/legal${query}`}>Legal</LensLink><LensLink to={`/raise/data-room${query}`}>Data room</LensLink>
          </nav>
          {roundPage ? null : <ZoneToolbar
              filters={founderZoneFilters('raise/status', { value: filter, onChange: setFilter })}
              actions={founderZoneActions('raise/status', { query, view: { scope: project?.name, header: ['Record', 'Source', 'Owner', 'State', 'Holds up', 'Last moved'], rows, cells: (r) => [r.label, r.source, r.owner, r.state, r.holds, r.at] } })}
            />}
        </header>
        {(errors.projects || Object.keys(errors).length > 0) && <div className="fr-status-alert" role="alert" data-testid="status-raise-status-partial"><AlertCircle size={16} /><span>{errors.projects || 'Some selected-project raise records are unavailable.'}</span><button type="button" onClick={load}><RefreshCw size={13} /> Retry</button></div>}
        {!loading && !errors.projects && project ? <div className="fr-status-review"><RoundReview review={review} settings={round} query={query} page={roundPage} onPage={showRoundPage} /></div> : null}
        {roundPage && !loading ? null : loading ? <StatusSkeleton /> : errors.projects ? <UnavailableStatus onRetry={load} /> : !project ? <EmptyStatus /> : <StatusContent project={project} round={round} roundInfo={roundInfo} target={target} raised={raised} coverage={coverage} rows={visibleRows} allRows={rows} blockerCount={blockerCount} openDate={openDate} documents={documents} prospects={prospects} errors={errors} filter={filter} query={query} reviewed={!!review.latest} />}
      </section>
      <PageRail project={project} rows={rows} target={target} raised={raised} currency={round?.currency} errors={errors} reviewed={!!review.latest} />
    </div>
  </main>;
}

function StatusContent({ project, round, roundInfo, target, raised, coverage, rows, allRows, blockerCount, openDate, documents, prospects, errors, filter, query, reviewed }) {
  const currency = round?.currency || 'USD';
  return <div className="fr-status-content">
    <div className="fr-status-context"><div><span className="fr-status-label">Selected startup</span><strong data-testid="text-status-project">{text(project.name)}</strong><span>{text(project.sector, 'Sector not recorded')}</span></div><div className="fr-status-context-right"><span className="fr-status-label">Round record</span><strong>{errors.round ? 'Round source unavailable' : text(round?.name, 'No round recorded')}</strong><span>{errors.round ? 'Could not read this source' : (openDate ? `Open since ${date(openDate)}` : 'Open date not recorded')}</span></div></div>
    {/* D10647 part 3: once a revision is drawn it holds the target, the money and the close date, so the older totals,
        which count another way, do not stand beside them. */}
    {reviewed ? null : <div className="fr-status-stat-strip">
      <Stat label="Signed" value={errors.round ? 'Unavailable' : money(raised, currency)} note={errors.round ? 'Round source unavailable' : (coverage !== null ? `${coverage}% of target` : 'Committed amount')} muted={Boolean(errors.round)} />
      <Stat label="Weighted pipeline" value="Unavailable" note="Probability data not returned" muted />
      <Stat label="Blockers" value={blockerCount === null ? 'Unavailable' : blockerCount} note={blockerCount === null ? 'No blocker source' : `${blockerCount} explicitly tracked`} muted={blockerCount === null} />
      <Stat label="Projected close" value={errors.round ? 'Unavailable' : date(round?.close_date)} note={errors.round ? 'Round source unavailable' : (round?.close_date ? 'From round record' : 'Close date not recorded')} muted={Boolean(errors.round)} />
    </div>}
    <section className="fr-status-card fr-status-items">
      <div className="fr-status-card-head"><div><Target size={16} /><h2>Open items, and what each one holds up</h2></div><span>{allRows.length} stored record{allRows.length === 1 ? '' : 's'}</span></div>
            {/* Its filter row is the zone header's now, where the canvas draws
          it. Overview, Blockers and Investors moved across unchanged;
          Timeline joined them as prose, having never been drawn at all. */}
      {rows.length ? <div className="fr-status-table-wrap"><table><thead><tr><th>Blocker / record</th><th>Owner</th><th>State</th><th>Holds up</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} data-testid={`row-raise-status-${row.id}`}><td><strong>{row.label}</strong><small>{row.source}{filter === 'timeline' ? ` · ${row.at ? String(row.at).slice(0, 10) : 'no date recorded'}` : ''}</small></td><td>{row.owner}</td><td><span className={`fr-status-pill pill-${stateTone(row.state)}`}>{row.state}</span></td><td>{row.holds}</td></tr>)}</tbody></table></div> : <div className="fr-status-inline-empty"><CircleDot size={18} /><div><strong>{filter === 'overview' || filter === 'timeline' ? 'No raise records are stored.' : 'No records match this view.'}</strong><p>FR1 shows only records returned for the selected startup.</p></div></div>}
      <p className="fr-status-note">The table combines stored legal records and investor prospects. Owners, hold-up consequences, and blocker classifications are shown only when returned by their source; the page does not infer close risk from names or ordering.</p>
    </section>
    <div className="fr-status-lower-grid">{reviewed ? null : <section className="fr-status-card"><div className="fr-status-card-head"><div><CheckCircle2 size={16} /><h2>Round coverage</h2></div><span>{errors.round ? 'Source unavailable' : (round ? 'Stored round fields' : 'No round')}</span></div><div className="fr-status-coverage-row"><span>Target</span><strong>{errors.round ? 'Unavailable' : money(target, currency)}</strong></div><div className="fr-status-coverage-row"><span>Committed</span><strong>{errors.round ? 'Unavailable' : money(raised, currency)}</strong></div><div className="fr-status-coverage-row"><span>Investor prospects</span><strong>{errors.prospects ? 'Unavailable' : prospects.length}</strong></div><p className="fr-status-note">Weighted conversion and pace-to-close are not computed without explicit probability and timeline fields.</p><Link className="fr-status-editor-link" to={`/raise/capital${query}`}>Open capital workspace <ChevronRight size={13} /></Link></section>}<section className="fr-status-card"><div className="fr-status-card-head"><div><FileText size={16} /><h2>Source coverage</h2></div><span>Read-only</span></div><div className="fr-status-coverage-row"><span>Legal records</span><strong>{errors.legal ? 'Unavailable' : documents.length}</strong></div><div className="fr-status-coverage-row"><span>Investor records</span><strong>{errors.prospects ? 'Unavailable' : prospects.length}</strong></div><div className="fr-status-coverage-row"><span>Timeline events</span><strong>Unavailable</strong></div><p className="fr-status-note">Use the detailed workspaces to update source records. This war-room does not create blockers or investor activity.</p></section></div>
  </div>;
}

function Stat({ label, value, note, muted }) { return <div className={`fr-status-stat ${muted ? 'is-muted' : ''}`}><span>{label}</span><strong>{value}</strong><small>{note}</small></div>; }
function PageRail({ project, rows, target, raised, currency = 'USD', errors, reviewed }) {
  return <WorkerRail
    workspace="Raise"
    className="fr-status-rail"
    stance="Manual war-room view"
    note="This page reads the selected venture’s round and raise records. It does not score prospects or rank blockers. Only a founder saves a revision or assigns a gap."
    coverage={[project ? `${rows.length} stored raise record${rows.length === 1 ? '' : 's'}` : 'No project selected']}
    coverageNote={project ? (errors.round ? 'Round totals are currently unavailable.' : reviewed ? 'The round’s figures are in its latest revision.' : `${money(raised, currency)} committed against ${money(target, currency)} target`) : 'Select a startup to read its raise status.'}
    unavailable={[['Weighted pace', 'No probability timeline is connected.'], ['AI war-room brief', 'No automated summary or write action is enabled.']]}
    footer="Stored records and the round’s own revisions"
  />;
}
function UnavailableStatus({ onRetry }) { return <div className="fr-status-empty" data-testid="unavailable-raise-status"><AlertCircle size={24} /><h2>Project source unavailable</h2><p>The selected startup cannot be read right now. No empty-state or raise totals are inferred from this failed request.</p><button type="button" onClick={onRetry}><RefreshCw size={13} /> Retry</button></div>; }
function EmptyStatus() { return <div className="fr-status-empty" data-testid="empty-raise-status"><Target size={24} /><h2>No startup is available</h2><p>This founder raise status is scoped to authenticated startup records. There is no project to inspect yet.</p><Link to="/raise/pitch">Back to raise</Link></div>; }
function StatusSkeleton() { return <div className="fr-status-loading" data-testid="status-raise-status-loading"><i /><i /><div><i /><i /><i /><i /></div></div>; }