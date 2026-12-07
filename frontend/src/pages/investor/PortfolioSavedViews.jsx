/** D6209, PF-20–29. The table owns its live settings; this control only stores named copies. */
import React, { useEffect, useRef, useState } from 'react';
import { portfolioSavedViewsApi as api } from '../../lib/api/portfolioSavedViews';
import { isInvestorPreview } from '../portfolio/previewModel';
import { useViewMode } from '../../contexts/ViewModeContext';


const defaults = {
  overview: { query: '', sector: 'all', stage: 'all', health: 'all', reporting: 'all', sort: 'health' },
  positions: { query: '', filter: 'all', stage: 'all', as_of: '' },
};
const labels = { query: 'Search', as_of: 'As of', filter: 'Register', sort: 'Sort', stage: 'Stage', sector: 'Sector', health: 'Health', reporting: 'Reporting' };
function settings(page, spec) { return { ...defaults[page], ...spec }; }
function matches(page, a, b) {
  const left = settings(page, a);
  const right = settings(page, b);
  return Object.keys(defaults[page]).every(key => left[key] === right[key]);
}
function describe(page, spec) {
  return Object.entries(settings(page, spec)).map(([key, value]) => labels[key] + ': ' + (!value || value === 'all' ? 'Any' : value)).join(' · ');
}

export default function PortfolioSavedViews({ page, spec, apply, active, setActive, triggerRef }) {
  const dialog = useRef(null);
  const [items, setItems] = useState(null);
  const [revision, refresh] = useState(0);
  const [edit, setEdit] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [receipt, setReceipt] = useState('');
  const [open, setOpen] = useState(false);
  const mode = useViewMode();
  const viewAs = mode?.isImpersonating === true;
  const preview = isInvestorPreview(mode);
  const changed = active && !matches(page, active.spec, spec);
  const saveAllowed = items && items.length < 100 && !matches(page, spec, {}) && !preview;
  useEffect(() => {
    if (!open) return;
    if (viewAs || preview) {
      setItems(null);
      setReadError(viewAs ? 'Refused. Exit View As to manage your private views.' : 'Saved views are private in admin preview.');
      return;
    }
    let live = true;
    setItems(null);
    setReadError('');
    api.list(page).then(({ items: rows }) => {
      if (!Array.isArray(rows)) throw new Error();
      if (live) setItems(rows);
    }).catch(e => {
      if (live) setReadError(e.status === 403 ? 'Refused. An investor licence is required to access private Portfolio views.' : 'Unreadable. Your table is still available.');
    });
    return () => { live = false; };
  }, [open, page, revision, viewAs, preview]);

  function begin(kind, view) {
    setError('');
    setName(kind === 'rename' ? view.name : '');
    setEdit({ kind, uid: view?.uid, spec: { ...spec } });
  }
  function show(create = false) {
    setReceipt('');
    setError('');
    setEdit(null);
    if (create) begin('save');
    setOpen(true);
    dialog.current.showModal();
  }
  function choose(view) {
    apply(settings(page, view.spec));
    setActive(view);
    dialog.current.close();
  }
  const selected = edit?.uid && items?.find(view => view.uid === edit.uid);
  async function submit(event) {
    event.preventDefault();
    if (busy || !items || preview || (edit.kind === 'save' ? !saveAllowed : !selected)) return;
    setBusy(true);
    setError('');
    try {
      if (edit.kind === 'save') {
        const view = await api.create({ page, name: name.trim(), spec: edit.spec });
        setActive(view);
        setReceipt('View saved.');
      } else if (edit.kind === 'rename') {
        await api.rename(selected.uid, selected.version, name.trim());
        if (active?.uid === selected.uid) setActive({ ...active, name: name.trim() });
        setReceipt('View renamed.');
      } else {
        await api.remove(selected.uid, selected.version);
        if (active?.uid === selected.uid) setActive(null);
        setReceipt('View deleted. Your table settings are unchanged.');
      }
      setEdit(null);
      refresh(n => n + 1);
    } catch (e) {
      setError(e.status === 409 || e.status === 404 ? 'The list changed. Refresh the list and review your change.' : e.status === 403 ? 'Refused. Your view was not changed.' : 'The change could not be confirmed. Refresh the list.');
    } finally { setBusy(false); }
  }
  return <div className="pf-saved-views">
    <button ref={triggerRef} className="pf-btn is-quiet" type="button" aria-haspopup="dialog" onClick={() => show()}>Saved views ▾</button>
    {changed && <><button type="button" onClick={() => show(true)} disabled={preview || viewAs}>Save as new view</button>
      <button type="button" onClick={() => { apply(settings(page, active.spec)); }}>Back to {active.name}</button></>}
    <dialog ref={dialog} aria-label="Saved views" onClose={() => setOpen(false)} onCancel={e => { if (busy) e.preventDefault(); }}>
      <h3>Saved views</h3>
      <p>Private to you · {page === 'overview' ? 'Overview' : 'Positions'}</p>
      {preview && <p>Admin preview · Changes are disabled.</p>}
      {readError && <p role="alert">{readError} <button type="button" onClick={() => refresh(n => n + 1)}>Retry saved views</button></p>}
      {!items && !readError && <p role="status">Reading saved views…</p>}
      {items && !edit && <>
        {items.length === 0 && <p>No saved views yet.</p>}
        <ul>{items.map(view => <li key={view.uid}>
          <button type="button" onClick={() => choose(view)}>{view.name}{active?.uid === view.uid && !changed ? ' ✓ Applied' : ''}</button>
          <p>{describe(page, view.spec)}</p><small>Changed {view.updated_at?.slice(0, 10)}</small>
          <div><button type="button" disabled={preview} onClick={() => begin('rename', view)}>Rename {view.name}</button>
          <button type="button" disabled={preview} onClick={() => begin('delete', view)}>Delete {view.name}</button></div>
        </li>)}</ul>
        <p>{items.length} of 100 saved</p>
        <button type="button" disabled={!saveAllowed} onClick={() => begin('save')}>Save current view…</button>
        {matches(page, spec, {}) && <p>Set a filter or change the sort first.</p>}
        {items.length >= 100 && <p>Remove a saved view before adding another.</p>}
      </>}
      {edit && <form onSubmit={submit}>
        <h4>{edit.kind === 'save' ? 'Save current view' : edit.kind === 'rename' ? 'Rename view' : 'Delete view'}</h4>
        {edit.kind === 'delete' ? <p>Delete “{selected?.name}” from your private list? The table and its positions stay available.</p> : <>
          <p>{describe(page, selected?.spec || edit.spec)}</p>
          <label>Name <input autoFocus required value={name} maxLength={100} onChange={e => setName(e.target.value)} /></label>
          {edit.kind === 'save' && <button type="button" onClick={() => {
            const details = Object.entries(edit.spec).filter(([key, value]) => value && value !== defaults[page][key]);
            setName(details.map(([, value]) => value).join(', ').slice(0, 100));
          }}>Use suggested name</button>}
          {name.length >= 90 && <span>{name.length} of 100</span>}
        </>}
        {error && <p role="alert">{error} <button type="button" onClick={() => { setError(''); refresh(n => n + 1); }}>Refresh list</button></p>}
        <button disabled={busy || preview || !items || Boolean(error) || (edit.kind === 'save' ? !saveAllowed : !selected) || (edit.kind !== 'delete' && !name.trim())}>{edit.kind === 'save' ? 'Save view' : edit.kind === 'rename' ? 'Save name' : 'Confirm delete'}</button>
        <button type="button" disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
      </form>}
      <p role="status">{receipt}</p>
      <button type="button" disabled={busy} onClick={() => dialog.current.close()}>Close</button>
    </dialog>
  </div>;
}

export function viewCaption(page, active, spec) {
  return active ? ' · view: ' + active.name + (matches(page, active.spec, spec) ? '' : ' · changed') : '';
}
