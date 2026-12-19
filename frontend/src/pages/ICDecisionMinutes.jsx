/** D6154 DE22d, D10465: the meeting this decision was taken in, its minutes, and the deal's later meetings apart. */
import React,{useEffect,useState} from 'react';
import {api} from '../lib/api';
import {DataState} from '../ui/Honesty';
import {amendRefusal,dayText} from './icDecisionModel.js';

const MEETING_STATUS={scheduled:'Scheduled',cancelled:'Cancelled',completed:'Held'};
const statusWord=s=>MEETING_STATUS[s]||(s?String(s):'Not recorded');

// The decision read (GET /api/ic/:uid) serves `meeting` since D10465. Without
// it (an older Worker), the commit room's minutes are read only for the
// decision it calls current, never borrowed for another (D6154).
export default function ICDecisionMinutes({uid,meeting,onChanged}){
 if(meeting!==undefined)return <DecisionMeeting uid={uid} block={meeting} onChanged={onChanged}/>;
 return <CommitRoomMinutes uid={uid}/>;
}

function MinutesBody({minutes,onSaved}){
 const [edit,setEdit]=useState(null),[busy,setBusy]=useState(false),[writeError,setWriteError]=useState(null);
 const save=async()=>{setBusy(true);setWriteError(null);try{await api.icRecordMinutes(minutes.meeting_uid,edit);setEdit(null);onSaved?.();}catch(e){setWriteError(e);}finally{setBusy(false);}};
 if(edit!==null)return <form onSubmit={e=>{e.preventDefault();save();}}><label className="block text-sm">Meeting minutes<textarea className="w-full rounded-lg border border-gray-300 bg-transparent p-2 dark:border-gray-700" value={edit} onChange={e=>setEdit(e.target.value)} rows={5}/></label>{writeError&&<DataState state={writeError.status===403?'refused':'unavailable'} reason={writeError.message||'Minutes could not be saved. Your draft is kept.'}/>}<button className="min-h-11 underline" disabled={busy}>Save minutes</button><button type="button" className="min-h-11 px-3" onClick={()=>setEdit(null)} disabled={busy}>Cancel</button></form>;
 return <><div className="my-3 whitespace-pre-wrap text-sm">{minutes.recorded?minutes.minutes:<DataState state="not_recorded" reason="No minutes have been saved for this meeting."/>}</div>{minutes.recorded&&minutes.recorded_by&&<p className="text-xs text-gray-600 dark:text-gray-400">Recorded by {minutes.recorded_by} · {dayText(minutes.recorded_at)}</p>}{minutes.may_record?<button className="min-h-11 underline" onClick={()=>setEdit(minutes.minutes||'')}>Edit minutes</button>:<p className="text-xs text-gray-600 dark:text-gray-400">The meeting’s organiser or an Admin edits minutes.</p>}</>;
}

function LinkMeeting({uid,options,onChanged}){
 const [pick,setPick]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(null);
 const link=async()=>{if(!pick||busy)return;setBusy(true);setError(null);try{await api.icUpdate(uid,{meeting_uid:pick});onChanged?.();}catch(e){setError(e);}finally{setBusy(false);}};
 if(!options?.length)return <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">This deal has no meeting to link.</p>;
 return <fieldset className="mt-3"><legend className="text-sm font-medium">Link the meeting it was taken in</legend>
  {options.map(m=><label key={m.uid} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name={`ic-link-${uid}`} value={m.uid} checked={pick===m.uid} onChange={()=>setPick(m.uid)}/>{m.title||'Meeting'} · {dayText(m.start_at)}</label>)}
  {error&&<DataState state={error.status===403?'refused':'unavailable'} reason={amendRefusal(error)}/>}
  <p id={`ic-link-hint-${uid}`} className="text-xs text-gray-600 dark:text-gray-400">{pick?'Linking stores this meeting with the decision. It is not replaced later.':'Pick a meeting to link.'}</p>
  <button type="button" className="min-h-11 rounded-lg border border-gray-300 px-3 text-sm dark:border-gray-700" aria-disabled={!pick||busy} aria-describedby={`ic-link-hint-${uid}`} onClick={link}>Link meeting</button>
 </fieldset>;
}

function DecisionMeeting({uid,block,onChanged}){
 const heading=<h2 className="font-semibold">Meeting this decision was taken in</h2>;
 const box='lg:col-span-12 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900';
 if(!block||block.available!==true)return <section className={box}>{heading}<DataState state="unavailable" reason={block?.reason||'The meeting this decision was taken in could not be read.'} onRetry={onChanged} retryLabel="Try again"/></section>;
 const later=Array.isArray(block.later_meetings)?block.later_meetings:[];
 return <section className={box}>{heading}
  {!block.meeting?<>
   <p className="mt-1 text-sm font-medium">Not linked</p>
   <DataState state="not_recorded" reason={block.reason||'No IC meeting is linked to this decision.'}/>
   {block.may_link&&<LinkMeeting uid={uid} options={block.deal_meetings} onChanged={onChanged}/>}
  </>:<>
   <p className="text-xs text-gray-600 dark:text-gray-400">{block.source==='stored'?'Stored when the decision was recorded. A later meeting never replaces it.':'The deal’s meeting at this moment. It is stored with the decision when the decision is recorded.'}</p>
   <dl className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
    <div><dt className="text-xs text-gray-600 dark:text-gray-400">Meeting</dt><dd>{block.meeting.title||'Meeting'}</dd></div>
    <div><dt className="text-xs text-gray-600 dark:text-gray-400">When</dt><dd>{dayText(block.meeting.start_at)}</dd></div>
    <div><dt className="text-xs text-gray-600 dark:text-gray-400">Status</dt><dd>{statusWord(block.meeting.status)}</dd></div>
    <div><dt className="text-xs text-gray-600 dark:text-gray-400">Invited</dt><dd>{block.room?.available?`${block.room.invited} · an invitation, not a vote`:'Not recorded'}</dd></div>
   </dl>
   <h3 className="mt-3 text-sm font-semibold">Minutes</h3>
   {block.minutes?.available?<MinutesBody minutes={block.minutes} onSaved={onChanged}/>:<DataState state="not_recorded" reason={block.minutes?.reason||'No meeting minutes are linked.'}/>}
  </>}
  {block.meeting&&<div className="mt-4 border-t border-gray-100 pt-3 dark:border-gray-800">
   <h3 className="text-sm font-semibold">Later meetings for this deal · {later.length}</h3>
   <p className="text-xs text-gray-600 dark:text-gray-400">Listed apart. They are not the meeting above and never replace its roster or minutes.</p>
   {later.length?<ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-800">{later.map(m=><li key={m.uid} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{dayText(m.start_at)} · {m.title||'Meeting'}{m.cancel_reason?` · ${m.cancel_reason}`:''}</span><span className="text-gray-600 dark:text-gray-400">{statusWord(m.status)}</span></li>)}</ul>:<p className="mt-2 text-sm text-gray-600 dark:text-gray-400">None.</p>}
  </div>}
 </section>;
}

function CommitRoomMinutes({uid}){
 const [read,setRead]=useState(null),[readError,setReadError]=useState(null),[retry,setRetry]=useState(0);
 useEffect(()=>{let live=true;setRead(null);setReadError(null);api.icCommitRoom().then(r=>{if(live)setRead(r);},e=>{if(live)setReadError(e);});return()=>{live=false;};},[uid,retry]);
 const linked=read?.current?.uid===uid,minutes=linked?read.minutes:null;
 return <section className="lg:col-span-12 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900"><h2 className="font-semibold">Minutes</h2>
  {readError?<DataState state={readError.status===403?'refused':'unavailable'} reason={readError.message||'The meeting could not be read.'} onRetry={()=>setRetry(n=>n+1)} retryLabel="Try again"/>:!read?<p role="status">Reading the linked meeting…</p>:!linked?<DataState state="not_recorded" reason="Minutes for this decision are not available here."/>:!minutes?.available?<DataState state="not_recorded" reason="No meeting minutes are linked."/>:<>
   <p className="text-sm text-gray-600 dark:text-gray-400">{minutes.meeting_title||'Meeting'}</p>
   <MinutesBody minutes={minutes} onSaved={()=>setRetry(n=>n+1)}/>
  </>}
 </section>;
}
