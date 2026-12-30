/** D4492 DS7/MK7: data-backed customer pipeline and private sheets; independent of the in-progress Distribution shell. */
import React,{useEffect,useRef,useState} from 'react';
import { Card,Pill,Sheet,Skeleton } from '../../../ui';
import { growProspectsApi } from '../../../lib/api/growProspects';
import { cyclesWrite } from '../../../lib/api/cycles';
import AddProspectSheet,{PROSPECT_BUTTON,PROSPECT_INPUT} from './AddProspectSheet';
import ProspectSheet from './ProspectSheet';
import { companyLine,initials,PROSPECT_COLUMNS,prospectRefusal,prospectStatusLine,SOURCE_CHIPS,sourceLabel } from './prospectsModel';

function useRead(load,deps){const[state,setState]=useState({status:'loading'});useEffect(()=>{let live=true;setState({status:'loading'});load().then(data=>{if(live)setState({status:'ready',data});},()=>{if(live)setState({status:'unreadable'});});return()=>{live=false;};},deps);return state;}
// D6316: independent column pages; a filter/venture refresh invalidates pending reads.
function usePipeline(api,projectId,source,nonce){
  const[state,setState]=useState({status:'loading'}),generation=useRef(0),locks=useRef(new Set());
  useEffect(()=>{const current=++generation.current;locks.current.clear();setState({status:'loading'});
    api.list({project:projectId,source,per_status:20}).then(data=>{
      if(typeof data?.available!=='boolean'||!Array.isArray(data.columns)||(data.available&&(!Number.isInteger(data.total)||data.columns.length!==7||data.columns.some(c=>!Number.isInteger(c.count)||!Array.isArray(c.cards)))))throw Error('Pipeline shape');
      if(current===generation.current)setState({status:'ready',data});
    }).catch(()=>{if(current===generation.current)setState({status:'unreadable'});});
    return()=>{generation.current++;};
  },[api,projectId,source,nonce]);
  const more=async status=>{
    const column=state.data?.columns.find(c=>c.status===status);
    if(state.status!=='ready'||!column?.next_cursor||locks.current.has(status))return;
    const current=generation.current;locks.current.add(status);
    const update=fn=>{if(current===generation.current)setState(s=>({...s,data:{...s.data,columns:s.data.columns.map(c=>c.status===status?fn(c):c)}}));};
    update(c=>({...c,loading:true,error:''}));
    try{
      const page=await api.list({project:projectId,source,per_status:20,cursor:column.next_cursor});
      const next=page?.columns?.[0];
      if(!page.available||page.columns.length!==1||next.status!==status||!Array.isArray(next.cards)||!Number.isInteger(next.more)||(next.more>0&&!next.next_cursor))throw Error('Pipeline page shape');
      update(c=>({...next,cards:[...c.cards,...next.cards.filter(row=>!c.cards.some(saved=>saved.uid===row.uid))],loading:false}));
    }catch(error){update(c=>({...c,loading:false,error:error?.data?.detail||'More prospects could not be read. Try again or reload the pipeline.'}));}
    finally{if(current===generation.current)locks.current.delete(status);}
  };
  return {state,more};
}
export function ProspectCard({row,onOpen}){
  return <Card as="article" padding="none" className="min-w-0 space-y-2 p-3 xl:p-2" data-testid="prospect-card"><button type="button" onClick={()=>onOpen?.(row.uid)} className="flex min-h-11 w-full min-w-0 items-center gap-2 text-left xl:flex-col xl:items-start xl:gap-1"><span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-axal-lavender text-xs font-semibold text-axal-violet-deep dark:bg-violet-900/30 dark:text-violet-300">{initials(row.name)}</span><span className="w-full min-w-0 break-words text-sm font-semibold xl:text-[13px]">{row.name||'Name not recorded'}</span></button>
    <p className="break-words text-xs text-axal-muted dark:text-gray-400">{companyLine(row)}</p><Pill tone="neutral" className="max-w-full !whitespace-normal">{sourceLabel(row.source)}</Pill>
    <p className="break-words font-mono text-[11px] text-axal-muted dark:text-gray-400">{row.utm?.utm_campaign||'UTM not recorded'}</p><p className="text-xs text-axal-muted dark:text-gray-400">{prospectStatusLine(row)}</p>
  </Card>;
}
export function ProspectsView({state,source='',onSource=()=>{},onOpen,onAdd,onImport,onMore,onRetry,canWrite=false}){
  const d=state.status==='ready'?state.data:null;
  return <section className="min-w-0 space-y-4" data-testid="distribution-prospects">
    <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-semibold">Pipeline</h2><p className="text-xs text-axal-muted dark:text-gray-400">{d?.available&&Number.isFinite(d.total)?`${d.total} ${d.total===1?'prospect':'prospects'}`:state.status==='loading'?'Reading…':state.status==='unreadable'?'Unreadable':'Not recorded'}</p></div><div className="flex flex-wrap gap-2"><button type="button" className={PROSPECT_BUTTON} disabled={!canWrite} onClick={onImport}>Import contacts</button><button type="button" className={PROSPECT_BUTTON} disabled={!canWrite} onClick={onAdd}>+ Add a prospect</button></div></div>
    <div className="flex flex-wrap gap-2" aria-label="Prospect sources">{SOURCE_CHIPS.map(([key,label])=><button type="button" key={key} aria-pressed={source===key} onClick={()=>onSource(key)} className={`${PROSPECT_BUTTON} ${source===key?'border-axal-violet bg-axal-lavender text-axal-violet-deep dark:bg-violet-900/30 dark:text-violet-300':''}`}>{label}</button>)}</div>
    {state.status==='loading'?<div role="status" aria-label="Loading prospects"><Skeleton.Text lines={5}/></div>:state.status==='unreadable'?<p role="alert">The pipeline could not be read. <button type="button" className={PROSPECT_BUTTON} onClick={onRetry}>Try again</button></p>:!d?.available?<p>{d?.reason||'Not recorded'}</p>:d.total===0?<Card><p className="text-sm text-axal-muted dark:text-gray-400">No prospects yet.</p></Card>:<div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-7 xl:gap-2" data-testid="prospect-pipeline-columns">{PROSPECT_COLUMNS.map(([key,label])=>{const col=d.columns.find(c=>c.status===key);return <section key={key} className="min-w-0 space-y-2" aria-label={label}><h3 className="flex flex-wrap items-center justify-between gap-1 text-sm font-semibold">{label}<span className="font-mono text-xs text-axal-muted dark:text-gray-400">{Number.isFinite(col?.count)?col.count:'Not recorded'}</span></h3>{(col?.cards||[]).map(row=><ProspectCard key={row.uid} row={row} onOpen={onOpen}/>)}{col?.more>0?(onMore?<button type="button" onClick={()=>onMore(key)} disabled={col.loading} className={`${PROSPECT_BUTTON} w-full`}>{col.loading?'Loading…':`+${col.more} more`}</button>:<p className="text-xs text-axal-muted dark:text-gray-400">+{col.more} more · Narrow the source filter.</p>):null}{col?.error?<p role="alert" className="text-xs">{col.error} <button type="button" className={PROSPECT_BUTTON} onClick={onRetry}>Reload pipeline</button></p>:null}</section>;})}</div>}
    <p className="text-xs text-axal-muted dark:text-gray-400">Sources: imports, LinkedIn, website sign-ups, Lovable sign-ups, CRM, update asks.</p>
  </section>;
}
export function ProspectSettingsSheet({projectId,api,settings,suppressions,canWrite,onClose,onChanged}){
  const saved=settings.data?.settings;const[from,setFrom]=useState(saved?.quiet_from||'20:00'),[to,setTo]=useState(saved?.quiet_to||'08:00'),[email,setEmail]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);const lock=useRef(false);
  const save=async fn=>{if(!canWrite||lock.current)return;lock.current=true;setBusy(true);setError('');try{await fn();setEmail('');onChanged();}catch(e){setError(prospectRefusal(e));}finally{lock.current=false;setBusy(false);}};
  return <Sheet title="Outreach settings" width={480} onClose={onClose} testId="prospect-settings-sheet"><div className="space-y-5 p-5 text-sm">
    <section className="space-y-3"><h3 className="font-semibold">Quiet hours</h3><p className="text-xs text-axal-muted dark:text-gray-400">{settings.status==='unreadable'?'Quiet hours could not be read.':settings.status==='loading'?'Reading quiet hours…':saved?`${saved.quiet_from}–${saved.quiet_to} their time`:'Not recorded: quiet hours have not been saved.'}</p><label className="block">From<input type="time" value={from} onChange={e=>setFrom(e.target.value)} className={PROSPECT_INPUT}/></label><label className="block">To<input type="time" value={to} onChange={e=>setTo(e.target.value)} className={PROSPECT_INPUT}/></label><button type="button" className={PROSPECT_BUTTON} disabled={!canWrite||busy} onClick={()=>save(()=>api.saveSettings({project:projectId,quiet_from:from,quiet_to:to,tz_mode:'recipient'}))}>Save quiet hours</button></section>
    <section className="space-y-3"><h3 className="font-semibold">Suppression list</h3>{suppressions.status==='loading'?<Skeleton.Text lines={2}/>:suppressions.status!=='ready'?<p>Suppression list: Not recorded</p>:suppressions.data.count===0?<p className="text-axal-muted dark:text-gray-400">The suppression list is empty.</p>:<ul>{suppressions.data.entries.map(row=><li key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline py-2 dark:border-gray-700"><span>Suppression {row.id} · {row.reason} · {row.created_at}</span><button type="button" className={PROSPECT_BUTTON} disabled={!canWrite||busy} onClick={()=>save(()=>api.unsuppress(row.id,projectId))}>Remove suppression</button></li>)}</ul>}<p className="text-xs text-axal-muted dark:text-gray-400">Addresses are kept as keyed hashes and cannot be read back here.</p><label className="block">Address to suppress<input type="email" autoComplete="off" value={email} onChange={e=>setEmail(e.target.value)} className={PROSPECT_INPUT}/></label><button type="button" className={PROSPECT_BUTTON} disabled={!canWrite||busy||!email.trim()} onClick={()=>save(()=>api.suppress({project:projectId,email,reason:'manual'}))}>Add suppression</button></section>
    <p className="text-xs text-axal-muted dark:text-gray-400">Every outreach email must carry a one-click opt-out. Nothing sends from this page.</p>{error?<p role="alert" className="text-red-700 dark:text-red-300">{error}</p>:null}
  </div></Sheet>;
}
function ImportSheet({projectId,api,canWrite,onClose,onChanged}){
  const[file,setFile]=useState(null),[result,setResult]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);const lock=useRef(false);
  const save=async()=>{if(!file||!canWrite||lock.current)return;lock.current=true;setBusy(true);setError('');try{if(file.size>1_000_000)throw{data:{detail:'Import a CSV file up to 1 MB.'}};const data=await api.importCsv({project:projectId,csv:await file.text()});setResult(data);onChanged();}catch(e){setError(prospectRefusal(e));}finally{lock.current=false;setBusy(false);}};
  return <Sheet title="Import contacts" width={480} onClose={onClose} testId="prospect-import-sheet" footer={<button type="button" className={PROSPECT_BUTTON} disabled={!file||!canWrite||busy} onClick={save}>{busy?'Importing…':'Import contacts'}</button>}><div className="space-y-4 p-5 text-sm"><p>CSV, up to 1,000 rows and 1 MB. Include name, email and consent_basis. Use opted_in or wrote_first with consent_proof, or none. Optional: company, source, campaign, note and consent_channel.</p><label className="block">CSV file<input type="file" accept=".csv,text/csv" onChange={e=>{setFile(e.target.files?.[0]||null);setResult(null);}} className={PROSPECT_INPUT}/></label><p className="text-xs text-axal-muted dark:text-gray-400">A LinkedIn file alone does not establish marketing consent. Add the explicit per-row consent columns before importing it into this pipeline.</p>{result?<div role="status"><p>{result.imported} imported</p><ul>{result.errors.map(row=><li key={row.row}>Row {row.row} · {row.field}: {row.message}</li>)}</ul></div>:null}{error?<p role="alert" className="text-red-700 dark:text-red-300">{error}</p>:null}</div></Sheet>;
}
export default function ProspectsTab({projectId,ventureName,canWrite=false,api=growProspectsApi,campaignApi=cyclesWrite.grow,importing=false}){
  const[source,setSource]=useState(''),[nonce,setNonce]=useState(0),[sheet,setSheet]=useState(null),[selected,setSelected]=useState(null);
  const reload=()=>setNonce(n=>n+1);
  useEffect(()=>{if(importing&&canWrite)setSheet('import');},[importing,canWrite]);
  const {state,more}=usePipeline(api,projectId,source,nonce);
  const settings=useRead(async()=>{const d=await api.settings(projectId);if(!d||!Object.hasOwn(d,'settings'))throw Error('Settings shape');return d;},[projectId,nonce,api]);
  const suppressions=useRead(async()=>{const d=await api.suppressions(projectId);if(!Number.isInteger(d?.count)||!Array.isArray(d?.entries))throw Error('Suppression shape');return d;},[projectId,nonce,api]);
  const campaigns=useRead(async()=>{const d=await campaignApi.campaigns(projectId);if(!Array.isArray(d?.campaigns))throw Error('Campaign shape');return d.campaigns;},[projectId,campaignApi]);
  return <div className="min-w-0 space-y-4"><ProspectsView state={state} source={source} onSource={setSource} onRetry={reload} onOpen={setSelected} onAdd={()=>setSheet('add')} onImport={()=>setSheet('import')} onMore={more} canWrite={canWrite}/>
    <Card padding="sm"><div className="flex flex-wrap items-center justify-between gap-3 text-sm"><p>Quiet hours · {settings.status==='loading'?'Reading…':settings.status==='unreadable'?'Unreadable':settings.data?.settings?`${settings.data.settings.quiet_from}–${settings.data.settings.quiet_to} their time`:'Not recorded'}</p><p>Suppression list · {suppressions.status==='loading'?'Reading…':suppressions.status!=='ready'?'Unreadable':`${suppressions.data.count} ${suppressions.data.count===1?'address never gets':'addresses never get'} a message`}</p><button type="button" className={PROSPECT_BUTTON} onClick={()=>setSheet('settings')}>Outreach settings</button></div><p className="mt-2 text-xs text-axal-muted dark:text-gray-400">Every outreach email must carry a one-click opt-out. Nothing sends here.</p></Card>
    {sheet==='add'?<AddProspectSheet projectId={projectId} ventureName={ventureName} canWrite={canWrite} api={api} campaigns={{status:campaigns.status,rows:campaigns.data||[]}} onClose={()=>setSheet(null)} onAdded={uid=>{setSheet(null);reload();setSelected(uid);}}/>:null}
    {sheet==='settings'?<ProspectSettingsSheet projectId={projectId} api={api} settings={settings} suppressions={suppressions} canWrite={canWrite} onClose={()=>setSheet(null)} onChanged={reload}/>:null}
    {sheet==='import'?<ImportSheet projectId={projectId} api={api} canWrite={canWrite} onClose={()=>setSheet(null)} onChanged={reload}/>:null}
    {selected?<ProspectSheet key={selected} uid={selected} projectId={projectId} api={api} canWrite={canWrite} onClose={()=>setSelected(null)} onChanged={reload}/>:null}
  </div>;
}
