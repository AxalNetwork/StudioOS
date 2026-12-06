import React, { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { newOperationKey } from '../../investor/dealflow/draftPreparationModel.js';
import { dealPreparations } from './preparationReads.js';
import { failureText, needsOutcomeRetry } from './preparationModel.js';
import { DataState } from '../../../ui/Honesty.jsx';
import { Breadcrumb, button, heading, link, panel, primary, quiet, useDraftLeaveGuard, warning } from './preparationUi.jsx';
import PagedPicker from './PagedPicker.jsx';
import useDraftFlight from './useDraftFlight.js';

// D5456 part 3: the issuer project comes from the preparation route's own picker, searched and paged on the server,
// in place of the whole `GET /api/projects` list filtered in the browser.
const loadProjects = (options) => dealPreparations.pickProjects(options);

export const describeProject = (project) => `${project.name || `Project #${project.id}`} · ${project.company_id
  ? `${project.company_name || `Company #${project.company_id}`}${project.company_archived ? ' (archived)' : ''}`
  : 'No linked company'}`;

export default function NewPreparation() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [selection, setSelection] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [refused, setRefused] = useState(false);
  const [newRound, setNewRound] = useState(false);
  const [error, setError] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const pending = useRef(null);
  const { busy, run } = useDraftFlight();
  const allowLeave = useDraftLeaveGuard(busy || !!pending.current, pathname, () => setLeaving(true));
  const current = selection;
  const issuerReady = Number.isSafeInteger(current?.company_id) && current.company_id > 0 && !current.company_archived;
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
  const locked = busy || !!pending.current || denied;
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
        {/* The picker route holds the same `read` gate as the queue, so its refusal is the workspace's refusal. */}
        {refused && <DataState state="refused" reason="Your session cannot read this private workspace." />}
        {!refused && <section className={panel}>
          <h2 className={heading}>Issuer and project</h2>
          <p className={quiet + ' mb-4'}>Company financing · USD</p>
          <PagedPicker label="Choose a project" noun="projects" name="projects" load={loadProjects} reloadKey={refresh} onRefused={() => setRefused(true)}
            selectedId={current?.id} disabled={locked} describe={describeProject}
            onSelect={(project) => { setSelection(project); setNewRound(false); setError(null); }} />
          <button className={button + ' mt-3'} type="button" disabled={locked} onClick={() => { setSelection(null); setError(null); setRefresh((n) => n + 1); }}>Refresh projects</button>
          {current && current.company_id == null && <p className={warning + ' mt-3'}>Link this project to its issuing company before creating a private draft.</p>}
          {current && current.company_archived && <p className={warning + ' mt-3'}>This project’s company is archived. Choose another issuer and project.</p>}
          {current && issuerReady && <div className="mt-3 space-y-3">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className={quiet}>Selected project</dt><dd className="font-semibold">{current.name || `Project #${current.id}`}</dd></div>
              <div><dt className={quiet}>Linked issuer</dt><dd className="font-semibold">{current.company_name || `Company #${current.company_id}`}</dd></div>
            </dl>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={newRound} disabled={locked} onChange={(event) => setNewRound(event.target.checked)} /> Start a separate round even if this project already has a private draft
            </label>
          </div>}
          {error && <div className={warning + ' my-3'} role="alert">
            {failureText(error)}
            {typeof existing === 'string' && <p><Link className={link} to={`/admin/deals/${encodeURIComponent(existing)}`}>Open existing draft</Link></p>}
          </div>}
          <button type="button" className={primary + ' mt-4'} disabled={busy || denied || (!issuerReady && !pending.current)} onClick={create}>
            {busy ? 'Creating draft…' : pending.current ? 'Check create outcome' : 'Create private draft'}
          </button>
        </section>}
      </div>
    </>
  );
}
