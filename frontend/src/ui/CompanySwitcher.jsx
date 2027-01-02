import React, { Suspense, lazy, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronDown, Plus } from 'lucide-react';
import { useActiveCompany as _useActiveCompany } from '../contexts/ActiveCompanyContext';
import { api, getActiveCompanyId, setActiveCompanyId, initActiveCompanyId } from '../lib/api';
import { companyActionsApi } from '../lib/api/companyActions';
import { clearActiveProject, getActiveProject, selectProject, useActiveProject } from '../lib/activeProject.js';
import { switcher as readPortfolioSwitcher } from '../pages/account/companies/portfolioAdapter.js';
import { accountCompaniesApi } from '../lib/api/accountCompanies';

/** D5454 part 7: only the create form needs it, so it stays off the first visit. */
const FirstProjectField = lazy(() => import('./FirstProject.jsx'));

/**
 * CompanySwitcher — the ONLY way the active company changes.
 *
 * Lifted out of App.jsx with SidebarNav, which is its sole caller. Context is
 * declared in ../contexts/ActiveCompanyContext and provided by ProtectedLayout,
 * so this reads and writes that one context rather than owning company state.
 * It fetches the user's memberships from the membership-scoped
 * /company/memberships endpoint (not the public company directory), populates
 * the context, and lets the user switch between them.
 *
 * "Add a new company" now posts to /company/create, which has been complete on
 * the worker since it was written: it inserts the `company_profiles` row AND
 * the `user_company_links` row that makes the creator its primary admin. Only
 * this button was disabled, so the feature read as missing when the whole
 * server half already worked.
 *
 * WHAT SWITCHING DOES. The active company is sent as `X-Company-Id` on every
 * request and VERIFIED server-side against `user_company_links`, so a forged
 * value is ignored rather than obeyed. Migrations 189 and 193-198 put a
 * `company_id` on the rows each role owns, and the worker narrows on it: a
 * founder's projects and everything hanging off them, the investor's deal-flow
 * relationships and the funds they run, the partner's quotes, engagements,
 * catalog, pitches and perks, and the founder's advisor roster. A project
 * records the company it was created in, so this applies to new work and not
 * only to what the backfill reached.
 *
 * WHAT IT DELIBERATELY DOES NOT DO, which is not the same as unfinished:
 *
 *   - SHARED MARKETPLACES stay whole. The deal list, the founder-needs board,
 *     the service and perk catalogues and syndication exist to show work from
 *     people you have no relationship with yet; narrowing them would hide the
 *     thing the page is for.
 *   - ACCOUNT-LEVEL THINGS stay yours rather than a firm's — your calendar,
 *     your perk credits, your referral code, your marketplace profile, an LP's
 *     own positions. A balance belongs to a person.
 *   - THE ADVISOR'S Practice and Expertise rows genuinely are not separated,
 *     and that one IS unfinished: both are served by `routes/advisors.ts`, the
 *     `/office-hours` implementation, which is task #124 and under a
 *     do-not-touch instruction. See UNRESOLVED_ITEMS.md U4.
 *
 * The notice below tells the first two to everyone and the third only to the
 * people it affects, rather than claiming the whole thing is still landing.
 *
 * No page may show more than one company's data, and no page may change the
 * active company on its own — pages read ActiveCompanyContext, and this
 * component is the single writer.
 */

/**
 * What the switcher does and does not move, said once, at the point of use.
 *
 * The old wording — "company separation is still rolling out" — was true when
 * nothing was scoped and became a lie as each stage landed: it told a founder
 * their data might be leaking between companies when it no longer was. It is
 * REPLACED rather than deleted, because deleting it would leave two real
 * things unsaid, and a person would read either as a bug:
 *
 *   1. Shared marketplaces and account-level data are the SAME in every
 *      company, by design and permanently.
 *   2. An advisor's Practice and Expertise rows really are unseparated,
 *      because they run on frozen code (task #124, UNRESOLVED_ITEMS.md U4).
 *
 * Only (2) is a limitation, and only advisors see it. Naming those two rows is
 * safe in a way the old notice's vagueness was not: if the freeze lifts and
 * they are scoped, this line goes — and the test pinning `routes/advisors.ts`
 * as unscoped fails at the same moment, so the claim cannot go stale quietly.
 */
/**
 * It also does not say "everything below is dedicated to the selected company".
 * That wording was tried and it contradicts the contract above: the shared
 * marketplaces and the account-level rows SIT BELOW this switcher and stay the
 * same in every company by design. The positive claim is made only about what
 * is actually scoped — the rows a person owns — and the shared half is named
 * beside it, so neither sentence can be read as the other's bug.
 */
/** D1140 (#3020): the switcher's way to every company (CMP19a). D1413 (#3696 Q1): the section is Portfolio. */
export const MANAGE_LABEL = 'Open Portfolio';
/** D1413 (#3696, PF5): the project rows' read failed; the companies still list. */
export const PROJECTS_UNREAD = 'Projects could not be read';

/**
 * D1413 (#3696, PF5) — the switcher's projects, from `GET /api/account/switcher`
 * (D1415 part 2): each company's projects nested under it, then the standalone
 * projects. A block that failed is null, never [].
 */
export function switcherProjects(answer) {
  if (!answer || !Array.isArray(answer.companies)) return { byCompany: null, standalone: null };
  const byCompany = new Map();
  let ok = true;
  for (const c of answer.companies) {
    if (c.projects?.available) byCompany.set(c.uid, c.projects.value || []);
    else ok = false;
  }
  return { byCompany: ok ? byCompany : null, standalone: answer.standalone?.available ? answer.standalone.value || [] : null };
}

/** The trigger's words: the project picked (with its company or "Standalone"), else the company. */
export function selectionLabel(company, project, state) {
  if (project && project.id != null) {
    const name = project.name || 'A project';
    return { name, type: 'Project', sub: project.company?.name ? `in ${project.company.name}` : (project.company ? 'in its company' : 'Standalone') };
  }
  return { name: companyLabel(company, state), type: company?.company_name ? 'Company' : null, sub: null };
}
export const SHARED_NOTICE = 'Projects, deals, funds and quotes belong to the company selected here. Marketplaces and your account settings are shared across your companies.';
const ADVISOR_NOTICE = 'Practice and Expertise are not yet separated by company.';

/** A date a person can compare, or nothing. Never an invented placeholder. */
export function createdOn(value) {
  if (!value) return 'date not recorded';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? 'date not recorded'
    : parsed.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * D699 — the membership read's state, shared with the phone band's company
 * pill. The switcher stays the one reader and the one writer: the band only
 * reads this, so its pill keeps the switcher's honesty rules ("…" while the
 * read runs, "Unavailable" when it failed, "No company" when there is none)
 * without a second request.
 */
let readState = { loading: true, failed: false };
const readListeners = new Set();
export function setReadState(next) {
  readState = next;
  for (const listen of readListeners) listen();
}
function subscribeReadState(listen) {
  readListeners.add(listen);
  return () => readListeners.delete(listen);
}
function currentReadState() { return readState; }
export function useCompanyReadState() {
  return useSyncExternalStore(subscribeReadState, currentReadState, currentReadState);
}

/** The name the switcher and the phone pill show. Never an invented company. */
export function companyLabel(company, { loading = false, failed = false } = {}) {
  if (company?.company_name) return company.company_name;
  if (loading) return '…';
  return failed ? 'Unavailable' : 'No company';
}

/**
 * @param role  the caller's role, passed straight through from SidebarNav,
 *              which already has it. Used only to decide whether the advisor
 *              limitation applies — telling a founder that Practice is
 *              unseparated would name two rows their sidebar does not have.
 */
export function useCompanySwitch() {
  const { company, setCompany, companies, setCompanies } = _useActiveCompany();
  const currentCompany = useRef(company);
  currentCompany.current = company;
  function switchTo(next) {
    // D1413 (PF5): a project picked in another company no longer describes the
    // selection; one in this company (`selectProject` sets it first) stays.
    const picked = getActiveProject();
    if (picked && picked.company?.uid !== next?.uid) clearActiveProject();
    setActiveCompanyId(next.id);
    setCompany(next);
  }
  // D1413 (#3696, PF4a): Portfolio's New company sends the address and the legal fields too (D1415 part 2).
  async function create(name, extra = {}) {
    const created = await api.createCompany({ ...extra, company_name: name });
    setCompanies([...companies, created]);
    clearActiveProject();
    setActiveCompanyId(created.id);
    setCompany(created);
    return created;
  }
  async function leave(uid) {
    await companyActionsApi.leave(uid);
    setCompanies((rows) => rows.filter((row) => row.uid !== uid));
    if (getActiveProject()?.company?.uid === uid) clearActiveProject();
    if (currentCompany.current?.uid === uid) {
      setActiveCompanyId(null);
      setCompany(null);
    }
  }
  return { company, companies, switchTo, create, leave };
}

/** PF5: a project row in the list, with its dashed mark and "Project" badge; a violet check when it is the one picked. */
function ProjectRow({ p, picked, onPick, indent = false, formationState }) {
  const mark = String(p.name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';
  return (
    <button type="button" onClick={onPick} data-testid={`switcher-project-${p.id}`}
      className={`w-full flex items-center gap-2 ${indent ? 'pl-8' : 'pl-3'} pr-3 py-2 text-xs text-left transition-colors ${picked ? 'text-violet-700 dark:text-violet-300 font-semibold bg-violet-50 dark:bg-violet-900/30' : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800'}`}>
      <span aria-hidden="true" className="w-5 h-5 rounded border border-dashed border-gray-300 dark:border-gray-600 text-[8.5px] font-bold flex items-center justify-center flex-none">{mark}</span>
      <span className="truncate flex-1">{p.name}{!indent && ['in_formation', 'not_incorporated'].includes(formationState) && <span className="block text-[10px] font-normal text-gray-500 dark:text-gray-400">{formationState === 'in_formation' ? 'In formation' : 'Not a company yet'}</span>}</span>
      <span className="flex-none rounded-full border border-gray-200 px-1.5 text-[9.5px] font-semibold text-gray-600 dark:border-gray-700 dark:text-gray-400">Project</span>
      {picked && <span className="flex-none">✓</span>}
    </button>
  );
}

/** The action the trigger's accessible name ends with, after its visible text (D7661). */
export const SWITCH_ACTION = 'switch company or project';

/**
 * D7661 (#7661): what the expanded trigger shows, which is also its accessible
 * name. The button carries no `aria-label`. The one it had read "Switch
 * company or project" and did not contain the words on the button (WCAG 2.5.3,
 * axe `label-content-name-mismatch`), so a speech-input user saying "No
 * company" or a company's name could not reach it. The name is now the
 * visible text first, in the order it is drawn, then the action: "No
 * company, switch company or project", "Example Ventures, Company, switch
 * company or project". It is one screen-reader-only sentence, and the drawn
 * parts are `aria-hidden`. Commas in separate hidden spans would each be a
 * block, and the browser then reads "No company , switch …". The initials
 * mark repeats the name, so it is not read. Nothing on screen changes.
 */
export function switcherTriggerName(selection) {
  return [selection.name, selection.type, selection.sub, SWITCH_ACTION].filter(Boolean).join(', ');
}

export function SwitcherTriggerFace({ selection, abbr }) {
  return (
    <>
      <span className="sr-only">{switcherTriggerName(selection)}</span>
      <div aria-hidden="true" className={`w-6 h-6 rounded text-[10px] font-bold flex items-center justify-center flex-none ${selection.type === 'Project' ? 'border border-dashed border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200' : 'bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300'}`}>{abbr}</div>
      <span aria-hidden="true" className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="text-xs font-medium text-gray-800 dark:text-gray-200 truncate">{selection.name}</span>
          {selection.type ? <span className="flex-none rounded-full border border-gray-200 px-1.5 text-[9.5px] font-semibold text-gray-600 dark:border-gray-700 dark:text-gray-400" data-testid="switcher-type">{selection.type}</span> : null}
        </span>
        {selection.sub ? <span className="truncate text-[10.5px] text-gray-500 dark:text-gray-400" data-testid="switcher-sub">{selection.sub}</span> : null}
      </span>
    </>
  );
}

function CompanySwitcher({ collapsed, role }) {
  const { company, setCompany, companies, setCompanies, markAnswered } = _useActiveCompany();
  const { switchTo, create } = useCompanySwitch();
  const activeProject = useActiveProject();
  const [projectsRead, setProjectsRead] = useState({ status: 'loading', byCompany: null, standalone: null });
  const [projectsTick, setProjectsTick] = useState(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const ref = useRef(null);
  const pendingRead = useRef(null);
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);

  // Create, then select. Appending to `companies` rather than refetching keeps
  // the one-writer rule intact: this component owns both writes.
  const [firstProject, setFirstProject] = useState(null);
  async function submitNew(e) {
    e.preventDefault();
    const name = newName.trim();
    if (!name || !firstProject || saving) return;
    setSaving(true);
    setError('');
    try {
      await create(name, { first_project: firstProject });
      setNewName('');
      setAdding(false);
      setOpen(false);
    } catch (err) {
      // Surface the server's reason. The endpoint 400s on a missing name and
      // can 401 on an expired session; both are worth reading verbatim rather
      // than flattening to "something went wrong".
      setError(err?.message || 'Could not create the company.');
    } finally {
      setSaving(false);
    }
  }

  const readCompanies = useCallback(() => {
    if (pendingRead.current) return;
    const attempt = {};
    pendingRead.current = attempt;
    const savedId = initActiveCompanyId();
    setLoading(true);
    setReadState({ loading: true, failed: false });
    api.listMyCompanies()
      .then(list => {
        if (pendingRead.current !== attempt) return;
        // D10505: a company was created, chosen or left while this list was out. It is the earlier
        // answer: drawing it would drop the new company and move the member back. Read again.
        if (getActiveCompanyId() !== savedId) {
          pendingRead.current = null;
          readCompanies();
          return;
        }
        const arr = Array.isArray(list) ? list : [];
        setCompanies(arr);
        // Memberships still decide whether a persisted selection is valid.
        const restored = savedId ? arr.find((co) => co.id === savedId) : null;
        const next = restored || arr[0] || null;
        setActiveCompanyId(next?.id ?? null);
        setCompany(next);
        // With setCompany, in one render: the page then mounts once, already on this company (#11314).
        markAnswered?.();
        setLoadError('');
        setReadState({ loading: false, failed: false });
      })
      .catch((err) => {
        if (pendingRead.current !== attempt) return;
        markAnswered?.();
        setLoadError(err?.message || 'Could not load your companies.');
        setReadState({ loading: false, failed: true });
      })
      .finally(() => {
        if (pendingRead.current !== attempt) return;
        pendingRead.current = null;
        setLoading(false);
      });
  }, [setCompanies, setCompany, markAnswered]);

  useEffect(() => {
    readCompanies();
    return () => { pendingRead.current = null; };
  }, [readCompanies]);

  useEffect(() => {
    const moved = previousPath.current !== pathname;
    previousPath.current = pathname;
    if (!loadError) return undefined;
    if (moved) readCompanies();
    window.addEventListener('focus', readCompanies);
    return () => window.removeEventListener('focus', readCompanies);
  }, [loadError, pathname, readCompanies]);

  // D1413 (#3696, PF5): the projects nested under each company, read when the list opens.
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setProjectsRead((s) => ({ ...s, status: 'loading' }));
    Promise.all([readPortfolioSwitcher(), accountCompaniesApi.projects().catch(() => null)]).then(([out, projects]) => {
      if (!alive) return;
      const parts = out.available ? switcherProjects(out.value) : { byCompany: null, standalone: null };
      // A block that failed is said, never drawn as no projects: `switcherProjects`
      // answers null for it even when the read itself answered.
      const whole = out.available && parts.byCompany != null && parts.standalone != null;
      setProjectsRead({ status: whole ? 'ready' : 'error', ...parts, formation: new Map((Array.isArray(out.value?.companies) ? out.value.companies : []).map(co => [co.uid, co.formation_state])), projectFormation: new Map((Array.isArray(projects?.projects) ? projects.projects : []).map(p => [p.id, p.formation_state])) });
    });
    return () => { alive = false; };
  }, [open, projectsTick]);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  // No fallback company name. "My Company" here read as a real company that the
  // dropdown then contradicted with "No company yet." — the button and the list
  // must agree about whether anything exists.
  const selection = selectionLabel(company, activeProject, { loading, failed: !!loadError });
  const displayName = selection.name;
  const abbr = (displayName === '…' ? '…' :
    displayName.replace(/\s+/g, ' ').trim().split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?');

  // How many entries share each name, so a duplicate can be labelled and a
  // unique name left alone.
  const sameName = new Map();
  for (const co of companies) sameName.set(co.company_name, (sameName.get(co.company_name) || 0) + 1);

  const dropdownContent = (
    <div className={
      collapsed
        ? 'absolute left-full top-0 ml-2 z-50 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl overflow-hidden min-w-[200px]'
        : 'absolute left-3 right-3 top-full mt-1 z-50 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl overflow-hidden'
    }>
      {loading && <div className="px-3 py-2.5 text-xs text-gray-500">Loading…</div>}
      {!loading && loadError && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-xs text-red-600 dark:text-red-400">
          <span role="status">{loadError}</span>
          <button type="button" className="min-h-[44px] font-semibold underline" onClick={readCompanies}>Try again</button>
        </div>
      )}
      {!loading && !loadError && companies.length === 0 && (
        <div className="px-3 py-2.5 text-xs text-gray-500">No company yet.</div>
      )}
      {!loading && companies.length > 0 && (
        <div className="px-3 pt-2 pb-1 font-mono text-[10px] font-semibold uppercase tracking-[.11em] text-gray-500 dark:text-gray-400">Companies</div>
      )}
      {!loading && companies.map((co) => {
        const coAbbr = (co.company_name || '?').trim().split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase();
        const isActive = company?.id === co.id && !activeProject;
        const nested = projectsRead.byCompany?.get(co.uid) || [];
        // Only when a name is genuinely ambiguous. `/company/create` now
        // refuses a name the caller already holds and migration 192 dedupes
        // repeated LINKS, but neither touches two SEPARATE companies that were
        // created with the same name before those landed — deleting one would
        // be deleting a company that may hold projects. So they stay, and the
        // list stops pretending they are interchangeable: without this the two
        // rows are pixel-identical and picking the wrong one shows an empty
        // workspace with no way to tell why. Silent on the normal path.
        const ambiguous = sameName.get(co.company_name) > 1;
        return (
          <React.Fragment key={co.uid ?? co.id}>
          <button
            type="button"
            onClick={() => { switchTo(co); clearActiveProject(); setOpen(false); }}
            data-testid={`switcher-company-${co.uid ?? co.id}`}
            className={`w-full flex items-center gap-2 px-3 py-2.5 text-xs text-left transition-colors ${
              isActive
                ? 'text-violet-700 dark:text-violet-300 font-medium bg-violet-50 dark:bg-violet-900/30'
                : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800'
            }`}
          >
            <div className="w-5 h-5 rounded bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 text-[9px] font-bold flex items-center justify-center flex-none">
              {coAbbr}
            </div>
            <span className="truncate flex-1">
              {co.company_name}
              {projectsRead.formation?.get(co.uid) === 'in_formation' && <span className="block text-[10px] font-normal text-gray-500 dark:text-gray-400" data-testid={`switcher-formation-${co.uid}`}>In formation</span>}
              {ambiguous && (
                <span className="block text-[10px] font-normal text-gray-500 dark:text-gray-400">
                  created {createdOn(co.created_at)}
                </span>
              )}
            </span>
            <span className="flex-none rounded-full border border-violet-200 bg-violet-50 px-1.5 text-[9.5px] font-semibold text-violet-700 dark:border-violet-800 dark:bg-violet-900/30 dark:text-violet-300">Company</span>
            {isActive && <span className="flex-none">✓</span>}
          </button>
          {nested.map((p) => (
            <ProjectRow key={p.id} p={p} picked={String(activeProject?.id) === String(p.id)}
              onPick={() => { selectProject({ id: p.id, name: p.name, company: { uid: co.uid, name: co.company_name } }, { companies, switchTo }); setOpen(false); }} indent />
          ))}
          </React.Fragment>
        );
      })}
      {!loading && projectsRead.status === 'error' && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 text-[11px] text-gray-600 dark:text-gray-400" role="alert" data-testid="switcher-projects-unread">
          {PROJECTS_UNREAD}
          <button type="button" className="font-semibold text-violet-700 underline dark:text-violet-300" onClick={() => setProjectsTick((n) => n + 1)}>Try again</button>
        </div>
      )}
      {!loading && projectsRead.standalone?.length > 0 && (
        <div className="border-t border-gray-100 dark:border-gray-800" data-testid="switcher-standalone">
          <div className="px-3 pt-2 pb-1 font-mono text-[10px] font-semibold uppercase tracking-[.11em] text-gray-500 dark:text-gray-400">Standalone projects</div>
          {projectsRead.standalone.map((p) => (
            <ProjectRow key={p.id} p={p} picked={String(activeProject?.id) === String(p.id)}
              formationState={projectsRead.projectFormation?.get(p.id)}
              onPick={() => { selectProject({ id: p.id, name: p.name, company: null }, { companies, switchTo }); setOpen(false); }} />
          ))}
        </div>
      )}
      <div className={companies.length > 0 ? 'border-t border-gray-100 dark:border-gray-800' : ''}>
        {role !== 'exploring' && !adding && (
          <button
            type="button"
            onClick={() => { setAdding(true); setError(''); }}
            className="w-full flex items-center gap-2 px-3 py-2.5 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
          >
            <Plus size={12} />
            Create company
          </button>
        )}
        {role !== 'exploring' && !adding && (
          <Link to="/account/portfolio?new=project" onClick={() => setOpen(false)}
            className="w-full flex items-center gap-2 px-3 py-2.5 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors" data-testid="switcher-create-project">
            <Plus size={12} />
            Create project
          </Link>
        )}
        {role !== 'exploring' && !adding && <Link to="/incorporate" onClick={() => setOpen(false)} className="flex min-h-11 w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-800" data-testid="switcher-incorporate">Incorporate a company</Link>}
        {role !== 'exploring' && adding && (
          <form onSubmit={submitNew} className="px-3 py-2.5 space-y-2">
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { setAdding(false); setError(''); } }}
              placeholder="Company name"
              maxLength={200}
              className="w-full px-2 py-1.5 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-800 dark:text-gray-200"
            />
            <Suspense fallback={null}>
              <FirstProjectField onChange={setFirstProject} id="switcher-first-project" disabled={saving}
                className="w-full px-2 py-1.5 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-800 dark:text-gray-200" />
            </Suspense>
            {error && <div className="text-[11px] text-red-600 dark:text-red-400">{error}</div>}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={!newName.trim() || !firstProject || saving}
                className="flex-1 px-2 py-1.5 text-xs rounded bg-violet-600 text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-violet-700 transition-colors"
              >
                {saving ? 'Creating…' : 'Create'}
              </button>
              <button
                type="button"
                onClick={() => { setAdding(false); setError(''); }}
                className="px-2 py-1.5 text-xs rounded border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400"
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
      {/* D1140 (#3020, CMP19a): every company and its ventures, in one place under Account. */}
      <Link
        to="/account/portfolio"
        onClick={() => setOpen(false)}
        className="flex items-center px-3 py-2.5 text-xs font-semibold text-violet-700 dark:text-violet-300 hover:bg-gray-50 dark:hover:bg-gray-800"
        data-testid="switcher-manage"
      >
        {MANAGE_LABEL} ›
      </Link>
      <div className="border-t border-gray-100 dark:border-gray-800 px-3 py-2 text-[11px] leading-snug text-gray-500 dark:text-gray-400">
        {SHARED_NOTICE}
        {role === 'advisor' ? <> {ADVISOR_NOTICE}</> : null}
      </div>
    </div>
  );

  if (collapsed) {
    return (
      <div ref={ref} className="relative flex justify-center py-2 px-1 border-b border-gray-200 dark:border-gray-700 flex-none">
        <button
          data-company-switcher=""
          type="button"
          onClick={() => setOpen(v => !v)}
          title={displayName}
          className="w-8 h-8 rounded-lg bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300 text-xs font-bold flex items-center justify-center hover:bg-violet-200 dark:hover:bg-violet-900/60 transition-colors"
        >
          {abbr}
        </button>
        {open && dropdownContent}
      </div>
    );
  }

  return (
    <div ref={ref} className="relative px-3 py-2 border-b border-gray-200 dark:border-gray-700 flex-none">
      <button
        data-company-switcher=""
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        data-testid="switcher-trigger"
        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 border border-gray-200 dark:border-gray-700 transition-colors text-left"
      >
        <SwitcherTriggerFace selection={selection} abbr={abbr} />
        <ChevronDown size={12} className={`flex-none text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && dropdownContent}
    </div>
  );
}

export default CompanySwitcher;
