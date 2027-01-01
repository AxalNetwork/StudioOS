/** D4492: the sole prospect email read, with recorded activity and explicit permission/status edits. */
import React,{useEffect,useRef,useState} from 'react';
import { Link } from 'react-router-dom';
import { Pill,Sheet,Skeleton } from '../../../ui';
import { ConsentFields,PROSPECT_BUTTON,PROSPECT_INPUT } from './AddProspectSheet';
import { bookingHref } from './inboxModel';
import { PROSPECT_COLUMNS,companyLine,nextProspectStatus,prospectActivity,prospectRefusal,sequenceLine,sourceLabel,statusLabel } from './prospectsModel';
const checkedDetail=data=>{
  if(!data||typeof data.uid!=='string'||typeof data.email!=='string'||!PROSPECT_COLUMNS.some(([status])=>status===data.status)||!Array.isArray(data.consents)||!Array.isArray(data.replies)||!Array.isArray(data.tasks))throw new Error('Unreadable prospect');
  return data;
};
export default function ProspectSheet({uid,projectId,api,canWrite=false,onClose,onChanged}){
  const [state,setState]=useState({status:'loading'}),[error,setError]=useState(''),[busy,setBusy]=useState(false),[basis,setBasis]=useState('none'),[country,setCountry]=useState(''),[proof,setProof]=useState('');const lock=useRef(false);
  const load=async()=>{const data=checkedDetail(await api.detail(uid,projectId));setState({status:'ready',data});const consent=data.consents?.find(c=>c.channel==='email');setBasis(consent?.basis||'none');setProof(consent?.proof||'');setCountry(data.country||'');};
  useEffect(()=>{let live=true;setState({status:'loading'});api.detail(uid,projectId).then(checkedDetail).then(data=>{if(live){setState({status:'ready',data});const value=data.consents?.find(c=>c.channel==='email');setBasis(value?.basis||'none');setProof(value?.proof||'');setCountry(data.country||'');}},err=>{if(live)setState({status:'unreadable',reason:prospectRefusal(err,'This prospect could not be read.')});});return()=>{live=false;};},[uid,projectId,api]);
  const save=async fn=>{if(!canWrite||lock.current)return;lock.current=true;setBusy(true);setError('');try{await fn();await load();onChanged?.();}catch(err){setError(prospectRefusal(err));}finally{lock.current=false;setBusy(false);}};
  const d=state.data,next=nextProspectStatus(d?.status);
  return <Sheet title={d?.name||'Prospect'} width={480} onClose={onClose} testId="prospect-sheet" footer={d?<div className="flex flex-wrap justify-end gap-2"><Link className={PROSPECT_BUTTON} to={bookingHref(uid)}>Book a demo</Link>{next?<button type="button" className={`${PROSPECT_BUTTON} bg-axal-violet text-white dark:bg-violet-600 dark:text-white`} disabled={!canWrite||busy} onClick={()=>save(()=>api.status(uid,{project:projectId,status:next[0]}))}>Move to {next[1]}</button>:null}</div>:null}>
    {state.status==='loading'?<div className="p-5"><Skeleton.Text lines={5}/></div>:state.status!=='ready'?<p role="alert" className="p-5">{state.reason}</p>:<div className="space-y-4 p-5 text-sm">
      <Pill tone="info">{statusLabel(d.status)}</Pill><p className="break-words font-mono text-xs">{d.utm?.utm_campaign||'UTM not recorded'}</p>
      <dl className="space-y-3"><div><dt className="text-axal-muted dark:text-gray-400">Company</dt><dd>{companyLine(d)}</dd></div><div><dt className="text-axal-muted dark:text-gray-400">Country</dt><dd data-testid="prospect-country-value">{d.country||'Not recorded'}</dd></div><div><dt className="text-axal-muted dark:text-gray-400">Email</dt><dd className="break-words" data-testid="prospect-email">{d.email}</dd></div><div><dt className="text-axal-muted dark:text-gray-400">Source</dt><dd>{sourceLabel(d.source)}</dd></div><div><dt className="text-axal-muted dark:text-gray-400">Sequence</dt><dd data-testid="prospect-sequence">{!Array.isArray(d.sequences)?'Unreadable: their sequence could not be read.':!d.sequences.length?'Not enrolled in a sequence':d.sequences.map(s=><span key={s.uid} className="block">{sequenceLine(s)} <span className="text-axal-muted dark:text-gray-400">({s.name})</span></span>)}</dd></div></dl>
      <section className="space-y-2"><h3 className="font-semibold">Country</h3><label className="block">Two-letter code, empty to clear<input type="text" maxLength={2} value={country} onChange={e=>setCountry(e.target.value.toUpperCase())} disabled={!canWrite||busy} className={PROSPECT_INPUT} data-testid="prospect-country-input"/></label><button type="button" className={PROSPECT_BUTTON} disabled={!canWrite||busy} onClick={()=>save(()=>api.country(uid,{project:projectId,country}))}>Save country</button></section>
      <section><h3 className="font-semibold">Consent</h3>{d.consents?.length?<ul>{d.consents.map(c=><li key={c.channel}>{c.channel} · {c.basis==='none'?'No consent yet':c.basis==='opted_in'?'Opted in':'Wrote first'} · Recorded {c.recorded_at||'date not recorded'}</li>)}</ul>:<p>Not recorded</p>}</section>
      <section><h3 className="font-semibold">Activity</h3><ul className="space-y-2">{prospectActivity(d).map((row,i)=><li key={i} className="flex gap-3"><span className="w-16 shrink-0 font-mono text-xs leading-5 text-axal-muted dark:text-gray-400">{row.day}</span><span>{row.text}</span></li>)}{(d.tasks||[]).map((t,i)=><li key={`task-${i}`}>Follow-up · {t.done?'Done':t.due_date||'Due date not recorded'}</li>)}</ul></section>
      <section className="space-y-3 border-t border-axal-hairline pt-4 dark:border-gray-700"><h3 className="font-semibold">Email marketing permission</h3><ConsentFields basis={basis} proof={proof} onBasis={setBasis} onProof={setProof} disabled={!canWrite||busy}/><button type="button" className={PROSPECT_BUTTON} disabled={!canWrite||busy} onClick={()=>save(()=>api.consent(uid,'email',{project:projectId,basis,proof}))}>{busy?'Saving…':'Save permission'}</button></section>
      {!canWrite?<p className="text-xs text-axal-muted dark:text-gray-400">You can read this venture’s prospects but not change them.</p>:null}
      {error?<p role="alert" className="text-red-700 dark:text-red-300">{error}</p>:null}
    </div>}
  </Sheet>;
}
