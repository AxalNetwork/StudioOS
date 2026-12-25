/** D4492: seven contact stages, safe card words and recorded marketing permission summaries. */
export const PROSPECT_COLUMNS=[['new','New'],['invited','Invited'],['contacted','Contacted'],['replied','Replied'],['qualified','Qualified'],['active','Active'],['passed','Passed']];
export const SOURCE_CHIPS=[['','All sources'],['import','Import'],['linkedin_csv','LinkedIn CSV'],['website','Website sign-up'],['lovable','Lovable sign-up'],['manual','Added by hand'],['update_ask','Update ask']];
export const CONSENT_CHOICES=[
  {value:'opted_in',label:'Opted in on a form',hint:'Keep the form and date as proof'},
  {value:'wrote_first',label:'Wrote to you first',hint:'Their message is the proof'},
  {value:'none',label:'No consent yet',hint:'Steps stay blocked until they agree'},
];
export const sourceLabel=value=>SOURCE_CHIPS.find(([key])=>key===value)?.[1]||'CRM';
export const nextProspectStatus=status=>PROSPECT_COLUMNS[PROSPECT_COLUMNS.findIndex(([key])=>key===status)+1]||null;
export const initials=name=>String(name||'?').trim().split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase();
export function consentLine(state){
  const d=state?.status==='ready'?state.data:null;
  if(!d?.available||![d.email_reachable,d.opted_in?.whatsapp,d.opted_in?.sms,d.no_consent].every(Number.isFinite))return 'Consent: Not recorded';
  return `Consent: ${d.email_reachable} can be emailed · ${d.opted_in.whatsapp} opted into WhatsApp · ${d.opted_in.sms} into SMS · ${d.no_consent} have no consent recorded and are left out of messaging.`;
}
export const reachableLabel=state=>state?.status==='ready'&&state.data?.available&&Number.isFinite(state.data.email_reachable)?`${state.data.email_reachable} reachable`:'Not recorded';
/** Stored times are UTC, with or without a zone. */
const timeOf=value=>{const d=new Date(typeof value==='string'&&!/[zZ]|[+-]\d\d:?\d\d$/.test(value)?`${value.replace(' ','T')}Z`:value);return value&&Number.isFinite(d.getTime())?d:null;};
export const shortDay=value=>{const d=timeOf(value);return d?new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',timeZone:'UTC'}).format(d):null;};
/** D10823: only the parts that are recorded. No contact has a stored title, so its line appears once one does. */
export const companyLine=row=>[row?.company||'Company not recorded',row?.title].filter(Boolean).join(' · ');
export const statusLabel=status=>PROSPECT_COLUMNS.find(([key])=>key===status)?.[1]||'Status not recorded';
/** D10823: MK7d's Sequence line, from the state the Worker computed. */
export function sequenceLine(s){
  if(s?.state==='stopped_replied')return `Paused at step ${s.step} · they replied`;
  if(s?.state==='stopped_optout')return `Stopped at step ${s.step} · they opted out`;
  if(s?.state==='due')return `Step ${s.step} is due`;
  if(s?.state==='done')return 'Every step was sent';
  return `Step ${s?.step??'not recorded'}${s?.reason?` · ${s.reason}`:''}`;
}
/** D10823: MK7d's Activity, oldest first, from recorded events only. */
export function prospectActivity(d){
  const rows=[{at:d.created_at,text:'Added'},...(d.steps_sent||[]).map(s=>({at:s.at,text:`Sequence step ${s.step} sent`})),
    ...(d.replies||[]).map(r=>({at:r.created_at,text:r.direction==='inbound'?'Replied':'Outbound reply recorded'}))];
  return rows.map((row,i)=>({...row,i,time:timeOf(row.at)?.getTime()??-Infinity})).sort((a,b)=>a.time-b.time||a.i-b.i).map(({at,text})=>({day:shortDay(at)||'Date not recorded',text}));
}
export function prospectStatusLine(row,now=new Date()){
  if(row.due_date){const today=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;return row.due_date===today?'Follow-up due today':`Follow-up due ${row.due_date}`;}
  // DS7: the last recorded event in words, whichever of a reply and a sent step is newer.
  const replied=timeOf(row.replied_at),sent=timeOf(row.step_sent?.at);
  if(sent&&(!replied||sent>replied))return `Step ${row.step_sent.step} sent ${shortDay(row.step_sent.at)}`;
  if(replied)return `Replied ${shortDay(row.replied_at)}`;
  return statusLabel(row.status);
}
/** The server's own bounded refusal sentence, never Error.message. */
export const prospectRefusal=(error,fallback='This could not be saved. Reload before trying again.')=>typeof error?.data?.detail==='string'?error.data.detail:fallback;
