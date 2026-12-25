// D1614 WK9 (#4419): a project's label and milestone catalogues in Settings. Milestones have their own part (D10636).
import React, { useEffect, useState } from 'react';
import { workAdapter } from './workAdapter.js';
import { BTN_PRIMARY, BTN_SECONDARY, BTN_TEXT } from '../team/teamUi.jsx';
import { reviewError } from './TaskTimeline.jsx';
import MilestoneSettings from './MilestoneSettings.jsx';
export const LABEL_COLORS = ['gray','red','orange','yellow','green','teal','blue','purple','pink'];
function Labels({ projectId, canManage, adapter }) {
  const [rows,setRows] = useState(null), [edit,setEdit] = useState(null), [title,setTitle] = useState('');
  const [color,setColor] = useState('gray'), [error,setError] = useState(''), [busy,setBusy] = useState(false);
  const reset = () => {setEdit(null);setTitle('');setColor('gray');};
  const load = async () => { const r=await adapter.labels(projectId); if (!r.available) {setError(r.reason);return;} setRows(r.data?.labels || []); };
  useEffect(() => { let live=true;setRows(null);adapter.labels(projectId).then((r)=>{if(live){if(r.available)setRows(r.data?.labels || []);else setError(r.reason);}},()=>{if(live)setError('labels could not be read.');});return()=>{live=false;};},[adapter,projectId]);
  const change = async (fn) => {if(busy)return;setBusy(true);setError('');try{const r=await fn();if(!r.available){setError(r.reason);return;}await load();reset();}catch(e){setError(reviewError(e));}finally{setBusy(false);}};
  const choose = (r) => {setEdit(r.uid);setTitle(r.name);setColor(r.color || 'gray');};
  return <section className="mt-3 space-y-2" aria-label="Labels">
    <h3 className="font-semibold">Labels</h3>
    {rows === null && !error && <p>Reading…</p>}
    {rows?.length === 0 && <p>No labels yet.</p>}
    <ul>{rows?.map((r)=><li key={r.uid} className="flex flex-wrap items-center gap-2 py-1">
      <span>{r.name}{` · ${r.color}`}</span>
      {canManage && <><button type="button" disabled={busy} className={BTN_TEXT} aria-label={`Edit ${r.name}`} onClick={()=>choose(r)}>Edit</button>
        <button type="button" disabled={busy} className={BTN_TEXT} aria-label={`Delete ${r.name}`} onClick={()=>change(()=>adapter.deleteLabel(projectId,r.uid))}>Delete</button></>}
    </li>)}</ul>
    {canManage && <form onSubmit={(e)=>{e.preventDefault();if(!title.trim())return;const payload={name:title.trim(),color};
      change(()=>edit?adapter.updateLabel(projectId,edit,payload):adapter.createLabel(projectId,payload));}} className="space-y-2">
      <label className="block">Label name<input aria-label="Label name" maxLength={80} required value={title} onChange={(e)=>setTitle(e.target.value)} className="block w-full rounded border p-2 dark:bg-gray-900 dark:border-gray-700" /></label>
      <label>Color <select aria-label="Label color" value={color} onChange={(e)=>setColor(e.target.value)} className="dark:bg-gray-900">{LABEL_COLORS.map((c)=><option key={c}>{c}</option>)}</select></label>
      <button type="submit" disabled={busy || !title.trim()} className={BTN_PRIMARY}>{edit?'Save label':'Create label'}</button>
      {edit && <button type="button" className={BTN_SECONDARY} onClick={reset}>Cancel edit</button>}
    </form>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
export default function WorkSettings({ projectId, canManage, adapter=workAdapter }) {
  return <div><Labels projectId={projectId} canManage={canManage} adapter={adapter} /><MilestoneSettings projectId={projectId} canManage={canManage} adapter={adapter} /></div>;
}
