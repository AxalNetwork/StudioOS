// D4487: venture-scoped Campaigns read, honest filters/attention rows and the URL detail sheet.
import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { cyclesWrite } from '../../../lib/api/cycles.js';
import { distributionStates } from './distributionStates.js';
import CampaignCard from './CampaignCard.jsx';
import CampaignSheet from './CampaignSheet.jsx';
import { STATE, campaignNeeds, campaignPath, number, sortCampaigns } from './campaignModel.js';
import { useInboxUnread } from './InboxTab.jsx';
import { unreadCount } from './inboxModel.js';
import { useDueSteps } from './SequenceBuilder.jsx';
import { dueCount } from './sequenceModel.js';
const readWritePermission=projectId=>cyclesWrite.formOptions('grow',projectId,'distribution',{campaign:'permission'});
/** MK1: one card, four kinds. A count that could not be read says so; a loading or zero count draws no row. */
export function CampaignsNeedYou({campaigns=[],unreadable=false,replies,due,search=''}) {
  const waiting=unreadCount(replies?.count),steps=dueCount(due),inbox=`/grow/distribution/inbox${search}`,prospects=`/grow/distribution/prospects${search}`;
  const rows=[unreadable&&{tag:'CAMPAIGNS',text:'Unreadable: campaigns that need a tag or a budget could not be read.'},
    ...campaignNeeds(campaigns).map(n=>({...n,to:`${campaignPath('new',search)}${search?'&':'?'}edit=${encodeURIComponent(n.uid)}&step=${n.step}`})),
    replies?.state==='unreadable'?{tag:'REPLIES',text:'Unreadable: replies could not be counted.',action:'Open Inbox',to:inbox}:waiting>0&&{tag:'REPLIES',text:`${number(waiting)} ${waiting===1?'reply waits':'replies wait'}.`,action:'Open Inbox',to:inbox},
    due?.state==='unreadable'?{tag:'SEQUENCE',text:'Unreadable: due sequence steps could not be counted.',action:'Open Prospects',to:prospects}:steps>0&&{tag:'SEQUENCE',text:`${number(steps)} ${steps===1?'step':'steps'} due.`,action:'Review and send',to:prospects}].filter(Boolean);
  return rows.length>0&&<section className="cm-card" data-testid="campaigns-need-you"><h2>Needs you</h2>{rows.map(n=><div className="cm-needs-row" key={`${n.uid||''}:${n.tag}`}><span className="cm-tag">{n.tag}</span><p>{n.text}</p>{n.to&&<Link className="cm-button" to={n.to}>{n.action}</Link>}</div>)}</section>;
}
export function CampaignsList({read,status='all',query='',onStatus,onQuery,search='',canWrite=true,writeReason='',needs=null}) {
  const loading=read.state==='loading',rows=sortCampaigns(read.campaigns||[]),all=read.counts?.all;
  return <div className="cm-root cm-stack">
    {needs??<CampaignsNeedYou campaigns={rows} search={search}/>}
    <div className="cm-filters"><div role="radiogroup" aria-label="Campaign status">{[['all','All'],...Object.entries(STATE).map(([key,state])=>[key,state.label])].map(([key,label])=><button type="button" key={key} className="cm-button" role="radio" aria-checked={status===key} onClick={()=>onStatus?.(key)}>{label}{read.state==='ready'?` · ${number(read.counts?.[key])}`:''}</button>)}</div><label className="cm-search"><span className="sr-only">Search campaigns</span><input className="cm-input" type="search" placeholder="Search campaigns" value={query} onChange={e=>onQuery?.(e.target.value)}/></label></div>
    {loading?<div className="cm-grid" role="status" aria-label="Loading campaigns">{[1,2,3].map(n=><div key={n} className="cm-card cm-skeleton"/>)}<span className="sr-only">Loading campaigns…</span></div>:read.state!=='ready'?<p role="alert">Unreadable: campaigns could not be read.</p>:!rows.length?<section className="cm-card cm-empty"><h2>{all===0?'No campaigns yet.':'No campaigns match.'}</h2><p className="cm-muted">{all===0?'A campaign groups your channels, audience, budget and posts toward one goal.':'Try another status or search.'}</p>{all===0&&(canWrite?<Link className="cm-primary" to={campaignPath('new',search)}>+ New campaign</Link>:<><button type="button" className="cm-primary" disabled title={writeReason}>+ New campaign</button><p className="cm-muted">{writeReason}</p></>)}</section>:<div className="cm-grid">{rows.map(c=><CampaignCard key={c.uid} campaign={c} search={search}/>)}</div>}
  </div>;
}
export default function CampaignsTab({projectId,role,search='',campaignUid,api=cyclesWrite.grow,readPermission=readWritePermission,inboxApi,sequencesApi}) {
  const navigate=useNavigate();const [status,setStatus]=useState('all'),[query,setQuery]=useState(''),[tick,setTick]=useState(0),[read,setRead]=useState({state:'loading'}),[permission,setPermission]=useState({state:'loading',can_write:false});
  useEffect(()=>{let live=true;setPermission({state:'loading',can_write:false});if(projectId)readPermission(projectId).then(data=>{if(live)setPermission(typeof data?.can_write==='boolean'?{state:'ready',can_write:data.can_write}:{state:'unreadable',can_write:false});},()=>{if(live)setPermission({state:'unreadable',can_write:false});});return()=>{live=false;};},[projectId,readPermission,tick]);
  useEffect(()=>{let live=true;setRead({state:'loading'});if(!projectId)return()=>{live=false;};const timer=setTimeout(()=>{api.campaigns(projectId,{status,q:query}).then(data=>{if(live)setRead({state:'ready',...data});},()=>{if(live)setRead({state:'unreadable'});});},query?180:0);return()=>{live=false;clearTimeout(timer);};},[projectId,status,query,tick,api]);
  // Needs you covers the whole venture, so a status filter or a search never hides a row.
  const [whole,setWhole]=useState({rows:[],unreadable:false}),replies=useInboxUnread(projectId,inboxApi?{api:inboxApi}:{}),due=useDueSteps(projectId,sequencesApi?{api:sequencesApi}:{});
  useEffect(()=>{let live=true;if(projectId)api.campaigns(projectId,{status:'all',q:''}).then(d=>{if(live)setWhole({rows:d?.campaigns||[],unreadable:false});},()=>{if(live)setWhole({rows:[],unreadable:true});});return()=>{live=false;};},[projectId,tick,api]);
  const controls=distributionStates({role,canWrite:permission.state==='ready'?permission.can_write:null});
  return <div className="cm-root"><CampaignsList read={read} needs={<CampaignsNeedYou campaigns={whole.rows} unreadable={whole.unreadable} replies={replies} due={due} search={search}/>} status={status} query={query} onStatus={setStatus} onQuery={setQuery} search={search} canWrite={!controls.manual.disabled} writeReason={controls.manual.reason}/>{(read.state==='unreadable'||permission.state==='unreadable')&&<button className="cm-button" onClick={()=>setTick(v=>v+1)}>Try again</button>}{campaignUid&&<CampaignSheet key={`${projectId}:${campaignUid}`} projectId={projectId} uid={campaignUid} role={role} canWrite={permission.can_write} permissionState={permission.state} search={search} api={api} onClose={()=>navigate(campaignPath('',search))} onChanged={()=>setTick(v=>v+1)}/>}</div>;
}
