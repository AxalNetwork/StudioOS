import React, { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../../lib/api.js';
import useKeyedRead from '../../../hooks/useKeyedRead.js';
import { newOperationKey } from '../../investor/dealflow/draftPreparationModel.js';
import { dealPreparations, readPrivate, readQueue } from './preparationReads.js';
import { failureText, needsOutcomeRetry } from './preparationModel.js';
import { Breadcrumb, button, control, heading, link, panel, primary, quiet, ReadState, useDraftLeaveGuard, warning } from './preparationUi.jsx';
import useDraftFlight from './useDraftFlight.js';

const PAGE_SIZE = 20;

async function loadProjects() {
  // The general Project API is broader than preparation. Establish access
  // through the private route before offering any of its project records.
  await readQueue({ limit: 1 });
  const projects = await api.listProjects();
  if (!Array.isArray(projects)) throw new Error('Invalid project list');
  return projects;
}

export default function NewPreparation() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const read = useKeyedRead('eligible-projects', () => readPrivate(loadProjects));
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState(null);
  const [newRound, setNewRound] = useState(false);
  const [error, setError] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const pending = useRef(null);
  const { busy, run } = useDraftFlight();
  const allowLeave = useDraftLeaveGuard(busy || !!pending.current, pathname, () => setLeaving(true));
  const projects = read.data?.kind === 'ready' && !read.refreshError ? read.data.value : null;
  const matches = (projects || []).filter((p) => String(p.name || '').toLowerCase().includes(search.trim().toLowerCase()));
  const current = selection && projects?.find((p) => p.id === selection.id && p.company_id === selection.company_id);
  const issuerReady = Number.isSafeInteger(current?.company_id) && current.company_id > 0;
  const denied = error?.status === 403 || error?.status === 423;

  function create() {
    if ((!issuerReady || denied) && !pending.current) return;
    void run(async (isCurrent) => {
      const operation = pending.current || {
        projectId: current.id, companyId: current.company_id, operationKey: newOperationKey(), newRound, content: { currency: 'USD' },
      };
      pending.current = operation;
      setError(null);
      try {
        const saved = await dealPreparations.create(operation);
        if (!isCurrent()) return;
        if (typeof saved?.preparation_uid !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(saved.preparation_uid)) throw new Error('Invalid create acknowledgment');
        pending.current = null;
        allowLeave.current = true;
        navigate(`/admin/deals/${encodeURIComponent(saved.preparation_uid)}`, { replace: true });
      } catch (failure) {
        if (!isCurrent()) return;
        if (!needsOutcomeRetry(failure)) pending.current = null;
        setError(failure);
      }
    });
  }
  const locked = busy || !!pending.current || denied || read.refreshing;
  const existing = error?.code === 'open_preparation_exists' ? error.data?.preparation_uid : null;
  return (
    <>
      <Breadcrumb>New private draft</Breadcrumb>
      <h1 className="mt-2 text-2xl font-bold tracking-tight">New private draft</h1>
      <p className={quiet}>Choose the project and check its linked issuing company before creating the draft.</p>
      {leaving && (busy || pending.current) && <p className={warning + ' mt-3'} role="alert">
        {busy ? 'Wait for creation to finish before leaving.' : 'Check the create outcome before leaving.'}
      </p>}
      <div className="mt-5">
        <ReadState name="the project picker" read={read} />
        {projects && (
          <section className={panel}>
            <h2 className={heading}>Issuer and project</h2>
            <p className={quiet + ' mb-4'}>Company financing · USD</p>
            <fieldset disabled={locked} className="space-y-3">
              <legend className="sr-only">Choose a project</legend>
              <label className="block text-sm font-semibold">Search projects
                <input className={control + ' mt-1'} value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
              </label>
              <button className={button} type="button" onClick={() => { setSelection(null); setPage(0); setError(null); read.reload(); }}>Refresh projects</button>
              {matches.length === 0 && <p className={quiet}>{search.trim() ? 'No project matches this search.' : 'No projects are available.'}</p>}
              {matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((project) => (
                <label className="flex min-h-11 items-center gap-3 text-sm" key={project.id}>
                  <input name="preparation-project" type="radio" checked={current?.id === project.id} onChange={() => {
                    setSelection({ id: project.id, company_id: project.company_id }); setNewRound(false); setError(null);
                  }} />
                  <span>{project.name || `Project #${project.id}`} <span className={quiet}>· {project.company_id ? `Issuer company #${project.company_id}` : 'No linked company'}</span></span>
                </label>
              ))}
              {matches.length > PAGE_SIZE && <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={button} disabled={!page} onClick={() => setPage((p) => p - 1)}>Previous</button>
                <span className={quiet}>Page {page + 1}</span>
                <button type="button" className={button} disabled={(page + 1) * PAGE_SIZE >= matches.length} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>}
              {current && !issuerReady && <p className={warning}>Link this project to its issuing company before creating a private draft.</p>}
              {current && issuerReady && <>
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                  <div><dt className={quiet}>Selected project</dt><dd className="font-semibold">{current.name || `Project #${current.id}`}</dd></div>
                  <div><dt className={quiet}>Linked issuer</dt><dd className="font-semibold">Company #{current.company_id}</dd></div>
                </dl>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" checked={newRound} onChange={(event) => setNewRound(event.target.checked)} /> Start a separate round even if this project already has a private draft
                </label>
              </>}
            </fieldset>
            {error && <div className={warning + ' my-3'} role="alert">
              {failureText(error)}
              {typeof existing === 'string' && <p><Link className={link} to={`/admin/deals/${encodeURIComponent(existing)}`}>Open existing draft</Link></p>}
            </div>}
            <button type="button" className={primary + ' mt-4'} disabled={busy || denied || read.refreshing || (!issuerReady && !pending.current)} onClick={create}>
              {busy ? 'Creating draft…' : pending.current ? 'Check create outcome' : 'Create private draft'}
            </button>
          </section>
        )}
      </div>
    </>
  );
}
