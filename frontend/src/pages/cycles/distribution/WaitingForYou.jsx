/** D4488 (#4488): Distribution's open proposals in an exclusive Ask intent, with safe text bulk acceptance. */
import { useCallback, useEffect, useRef, useState } from 'react';
import AskIntent from '../../../ui/AskIntent.jsx';
import { AskButtonView } from '../../../ui/AskButton.jsx';
import { useHeaderAskClaim } from '../../../ui/HeaderAsk.jsx';
import { closeAskPanel, useAskPanel } from '../../../ui/eadwynPanel.js';
import { ADD_TOKENS_PATH } from '../../../lib/aiTokens';
import { growDistributionAsk } from '../../../lib/api/growDistributionAsk.js';
import { growChannelsApi } from '../../../lib/api/growChannels.js';
import { acceptWay, waitingEyebrow, waitingModel, proposalLabel, notifyDistribution, SAFE_LINE, WAITING_OUT } from './distributionAskModel.js';
export const BUTTON = 'min-h-[44px] rounded-lg border border-axal-lavender-edge px-3 py-2 text-sm font-semibold disabled:opacity-45 dark:border-violet-700';
const PRIMARY = `${BUTTON} bg-axal-violet text-white`;
const GHOST = 'min-h-[44px] rounded-lg px-3 py-2 text-sm font-semibold text-axal-violet-deep hover:underline disabled:opacity-45 dark:text-violet-300';
const WAY = { Safe: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-300', 'One by one': 'border-gray-300 bg-gray-50 text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200' };

export function ProposalCard({ proposal, busy, onDecide, channelName, now = {}, way = null }) {
  const v = proposal.payload, fields = v.kind === 'campaign_fields';
  const [editing, setEditing] = useState(false), [value, setValue] = useState(v.text ?? '');
  const [values, setValues] = useState(v.values ?? {});
  const [selected, setSelected] = useState(() => Object.keys(v.values ?? {}).filter(k => now[k] == null || now[k] === ''));
  const chosen = Object.fromEntries(Object.entries(values).filter(([key]) => selected.includes(key)));
  return <article className="rounded-xl border border-axal-lavender-edge bg-white p-3 dark:border-violet-900 dark:bg-gray-950" data-testid={`distribution-proposal-${proposal.uid}`}>
    <div className="mb-2 flex items-start justify-between gap-2"><h3 className="min-w-0 break-words text-sm font-semibold">{proposalLabel(proposal)}{channelName?` · ${channelName}`:''}{way?null:' · draft'}</h3>{way?<span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold ${WAY[way]}`} data-testid="proposal-way">{way}</span>:null}</div>
    {fields ? <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr>{['Field','Now','Will place','Source','Select'].map(s=><th key={s} className="p-1">{s}</th>)}</tr></thead><tbody>{Object.entries(values).map(([key,val])=><tr key={key}><th className="p-1">{{name:'Name',goal:'Goal',segment_id:'Audience'}[key]}</th><td className="p-1">{now[key] == null || now[key] === '' ? 'Blank' : now[key]}</td><td className="p-1">{editing && key !== 'segment_id' ? <input aria-label={`Edit ${key}`} className="w-full min-w-16 border p-1 dark:bg-gray-900" value={val ?? ''} onChange={e=>setValues({...values,[key]:e.target.value})}/> : val ?? 'Not recorded'}</td><td className="p-1">Eadwyn</td><td className="p-1"><label className="flex min-h-[44px] min-w-[44px] items-center justify-center"><input type="checkbox" className="h-5 w-5" aria-label={`Select ${key}`} checked={selected.includes(key)} onChange={e=>setSelected(s=>e.target.checked?[...s,key]:s.filter(k=>k!==key))}/></label></td></tr>)}</tbody></table><p className="my-2 text-xs">Dates: Not placed here: you type them.</p></div>
      : editing ? <textarea className="min-h-28 w-full rounded-lg border p-2 text-sm dark:bg-gray-900" aria-label={`Edit ${proposalLabel(proposal)}`} value={value} maxLength={2000} onChange={e=>setValue(e.target.value)}/> : <p className="whitespace-pre-wrap break-words text-sm">{v.text}</p>}
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className={PRIMARY} disabled={busy || fields && !selected.length || !fields && !value.trim()} onClick={()=>onDecide(proposal,fields || editing?'edit':'accept',fields?{values:chosen}:editing?{text:value}:undefined)}>{fields ? `Accept selected (${selected.length})` : editing ? 'Accept edit' : 'Accept'}</button>
      <button type="button" className={BUTTON} disabled={busy} onClick={()=>setEditing(!editing)}>{editing?'Cancel edit':'Edit'}</button>
      <button type="button" className={GHOST} disabled={busy} onClick={()=>onDecide(proposal,'discard')}>Discard</button>
    </div>
  </article>;
}
function useWaiting(projectId,campaignUid,api) {
  const key = JSON.stringify([projectId,campaignUid===undefined?'all':campaignUid]);
  const [state,setState] = useState({key,rows:null,error:false});
  const seq = useRef(0);
  const reload = useCallback(async()=>{
    const request = ++seq.current;
    if(!Number.isSafeInteger(Number(projectId))||Number(projectId)<1){setState({key,rows:null,error:true});return;}
    try {
      const r = await api.proposals(projectId,campaignUid);
      if (!Array.isArray(r?.proposals)) throw new Error('Unreadable proposals');
      if (request === seq.current) setState({key,rows:campaignUid===null?r.proposals.filter(p=>p.payload?.campaign_uid==null):r.proposals,error:false});
    // A failed reload keeps the rows already read for this venture: a card may hold an edit nobody has saved.
    } catch { if (request === seq.current) setState(s=>({key,rows:s.key===key?s.rows:null,error:true})); }
  },[projectId,campaignUid,api,key]);
  useEffect(()=>{
    setState({key,rows:null,error:false}); reload();
    const change=e=>{if(e.detail?.project===projectId)reload();};
    window.addEventListener('distribution-proposals-changed',change);
    return()=>{seq.current++;window.removeEventListener('distribution-proposals-changed',change);};
  },[projectId,key,reload]);
  const setRows = update => setState(s => s.key === key ? {...s,rows:typeof update === 'function'?update(s.rows??[]):update} : s);
  return { rows:state.key===key?state.rows:null,setRows,error:state.key===key&&state.error,reload };
}
/** Channel names for the rows that point at one. A name that cannot be read is left out, never guessed. */
function useChannelNames(projectId,rows,readChannels) {
  const wanted=Boolean(rows?.some(p=>p.payload?.channel_uid));
  const [names,setNames]=useState({projectId:null,map:{}});
  useEffect(()=>{
    if(!wanted)return undefined;
    let live=true;
    readChannels(projectId).then(r=>{if(live&&Array.isArray(r?.channels))setNames({projectId,map:Object.fromEntries(r.channels.map(c=>[c.uid,c.name]))});},()=>{});
    return()=>{live=false;};
  },[projectId,wanted,readChannels]);
  return names.projectId===projectId?names.map:{};
}
export default function WaitingForYou({ projectId,campaignUid,onAccept,onClose,onRows,outOfTokens=false,api=growDistributionAsk,readChannels=growChannelsApi.channels }) {
  const {rows,setRows,error,reload} = useWaiting(projectId,campaignUid,api);
  const [busy,setBusy] = useState(false),[failed,setFailed] = useState(false);
  const identity=JSON.stringify([projectId,campaignUid===undefined?'all':campaignUid]);
  const scope=useRef(identity);scope.current=identity;
  useEffect(()=>{setBusy(false);setFailed(false);},[identity]);
  const model = waitingModel(rows);
  const names = useChannelNames(projectId,rows,readChannels);
  useEffect(()=>{onRows?.(rows === null ? null : model.count);},[rows,model.count,onRows]);
  const decide = async(p,decision,edited)=>{setBusy(true);setFailed(false);try{const r=await api.decide(p.uid,{project:projectId,decision,edited});notifyDistribution(projectId);if(scope.current!==identity)return;if(decision!=='discard')onAccept?.([r.proposal]);setRows(s=>s.filter(v=>v.uid!==p.uid));}catch{if(scope.current===identity){setFailed(true);await reload();}}finally{if(scope.current===identity)setBusy(false);}};
  const all = async()=>{setBusy(true);setFailed(false);try{
    // The Worker takes at most fifty at a time; the button counts them all, so all of them are sent.
    const uids=model.safe.map(p=>p.uid);let refused=false;
    for(let n=0;n<uids.length;n+=50){const r=await api.acceptSafe({project:projectId,uids:uids.slice(n,n+50)});notifyDistribution(projectId);if(scope.current!==identity)return;onAccept?.(r.results.filter(v=>v.status===200).map(v=>v.proposal));refused=refused||r.results.some(v=>v.status!==200);}
    setFailed(refused);await reload();
  }catch{if(scope.current===identity){setFailed(true);await reload();}}finally{if(scope.current===identity)setBusy(false);}};
  return <AskIntent exclusive label="Waiting for you" title="Waiting for you" eyebrow={waitingEyebrow(rows,error)} onClose={onClose} testId="distribution-waiting" footer={<><button className={PRIMARY} type="button" disabled={busy || !model.safe.length} onClick={all} data-testid="distribution-accept-safe">{rows === null ? 'Accept all safe' : `Accept all safe (${model.safe.length})`}</button><p className="text-xs text-axal-muted dark:text-gray-400">{SAFE_LINE}</p></>}>
    {outOfTokens ? <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">{WAITING_OUT} <a className="underline" href={ADD_TOKENS_PATH}>Add tokens</a></p> : null}
    {error ? <p role="alert">{rows === null ? 'Unreadable: proposals could not be read.' : 'The list could not be refreshed. These are the proposals last read.'} <button className={BUTTON} onClick={reload}>Try again</button></p> : null}
    {rows === null ? error ? null : <div role="status" aria-label="Loading proposals" className="space-y-3">{[1,2,3].map(n=><div key={n} className="h-28 animate-pulse rounded-xl bg-axal-lavender dark:bg-gray-800"/>)}</div> : model.count ? <div className="space-y-3">{model.rows.map(p=><ProposalCard key={p.uid} proposal={p} busy={busy} onDecide={decide} way={acceptWay(p)} channelName={names[p.payload?.channel_uid]}/>)}</div> : error ? null : <p>Nothing waits for you.</p>}
    {failed ? <p role="alert">Some proposals could not be accepted. Check the remaining rows and try again.</p> : null}
  </AskIntent>;
}
/** Header owns its venture-scoped count; unreadable reads never become a badge. */
export function DistributionAskHeader({projectId,campaignUid,onAccept,state='rest',title,sub,disabled=false,ariaLabel,api=growDistributionAsk}) {
  const ask=useAskPanel(), available=ask.available;
  useHeaderAskClaim(available);
  const {rows} = useWaiting(projectId,campaignUid,api);
  const [open,setOpen] = useState(false);
  return available ? <><AskButtonView disabled={disabled} ariaLabel={ariaLabel} waiting={rows === null?null:waitingModel(rows).count} expanded={open && ask.open} onClick={()=>{if(open && ask.open)closeAskPanel();else setOpen(true);}} testId="distribution-ask" state={state} title={title} sub={sub}/>{open?<WaitingForYou projectId={projectId} campaignUid={campaignUid} onAccept={onAccept} outOfTokens={state==='out'} api={api} onClose={()=>setOpen(false)}/>:null}</> : null;
}
