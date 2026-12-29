/** D4490, D10821: DS5's Ads tab. A plan, the spend somebody recorded and creative drafts; no ad platform is read or changed. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { growAdsApi } from '../../../lib/api/growAds.js';
import { growDistributionAsk } from '../../../lib/api/growDistributionAsk.js';
import { cyclesWrite } from '../../../lib/api/cycles.js';
import { AskButtonView } from '../../../ui/AskButton.jsx';
import { Card, LoadingSkeleton, SourceChip, StatusNote } from './DistributionParts.jsx';
import DistributionAskIntent from './DistributionAskIntent.jsx';
import { ProposalCard } from './WaitingForYou.jsx';
import { notifyDistribution, receiptLine } from './distributionAskModel.js';
import { AD_MONEY_BANNER, NO_AD_ACCOUNT, PLACEMENTS, X_LIMIT, sliderAmount, amountSlider, budgetTotal, monthLabel, placementProposals, spendCell, spendMonths } from './adsModel.js';
import './ads.css';
const money = value => value == null ? 'Not set' : new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value/100);
const EMPTY = Object.freeze([]);
const PLAN = ['planned_budget_cents','budget_type','starts_on','ends_on'];
const omit = (all,keys) => Object.fromEntries(Object.entries(all).filter(([key])=>!keys.includes(key)));

/** DS5's budget planner: every channel in one table, saved together so one save never drops another row's edit. */
function BudgetPlanner({ campaign, channels, edits, onEdit, disabled, onSave }) {
  const rows=channels.map(c=>({...c,...edits[c.uid]})), changed=rows.filter((c,i)=>PLAN.some(k=>(c[k]??null)!==(channels[i][k]??null)));
  return <Card aria-label="Budget planner"><h2>Budget planner · {campaign.name}</h2><p className="ads-sub">A plan only. Each platform charges your own account.</p>
    {!rows.length ? <p className="ds-not-recorded">Not recorded: no paid channels in this campaign.</p> : <table role="table" aria-label="Budget planner" className="ds-table ads-plan"><thead><tr>{['Channel','Budget','Amount','Kind','Dates'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(c=>{const set=patch=>onEdit(c.uid,patch);return <tr key={c.uid}>
        <th scope="row">{c.name}</th>
        <td data-label="Budget"><input type="range" aria-label={`${c.name} budget share`} min="0" max="100" value={amountSlider(c.planned_budget_cents,campaign.budget_cents)} disabled={disabled||campaign.budget_cents==null} onChange={e=>set({planned_budget_cents:sliderAmount(e.target.value,campaign.budget_cents)})} /></td>
        <td data-label="Amount"><input type="number" id={`ads-amount-${c.uid}`} aria-label={`${c.name} amount in dollars${c.budget_type==='daily'?' a day':''}`} min="0" step="0.01" placeholder="Not set" disabled={disabled} value={c.planned_budget_cents==null?'':c.planned_budget_cents/100} onChange={e=>set({planned_budget_cents:e.target.value===''?null:Math.round(Number(e.target.value)*100)})} />{c.budget_type==='daily'&&<span className="ads-sub">a day</span>}</td>
        <td data-label="Kind"><div role="group" aria-label={`${c.name} budget type`} className="ads-kind">{[['daily','Daily'],['lifetime','Lifetime']].map(([type,label])=><button type="button" key={type} aria-pressed={c.budget_type===type} disabled={disabled} onClick={()=>set({budget_type:type})}>{label}</button>)}</div></td>
        <td data-label="Dates"><div className="ads-dates"><input type="date" aria-label={`${c.name} start date`} disabled={disabled} value={c.starts_on||''} onChange={e=>set({starts_on:e.target.value||null})} /><input type="date" aria-label={`${c.name} end date`} disabled={disabled} value={c.ends_on||''} onChange={e=>set({ends_on:e.target.value||null})} /></div></td>
      </tr>;})}</tbody></table>}
    <div className="ads-row"><span className="ads-sub">Planned total</span><b className="ads-mono">{money(budgetTotal(rows))} of {money(campaign.budget_cents)} campaign budget</b></div>
    {rows.some(c=>c.budget_type==='daily')&&<p className="ads-sub">Daily amounts are per day; this sum is not a lifetime commitment.</p>}
    {rows.length>0&&<button type="button" className="ads-button" disabled={disabled||!changed.length} onClick={()=>onSave(changed)}>Save the plan</button>}
  </Card>;
}
/** DS5's spend table: a channel a row, a month a column, and who recorded each amount. */
export function SpendTable({ channels, campaign, until, mercuryVisible }) {
  const months=spendMonths(channels,campaign,until);
  return <div><h2>Spend per channel, per month</h2>
    {!campaign.starts_on||!campaign.ends_on ? <p className="ds-not-recorded">Not recorded: the campaign has no start and end date.</p> : !months.length ? <p className="ads-sub">No month of this campaign has started yet.</p> : !channels.length ? <p className="ds-not-recorded">Not recorded: no paid channels in this campaign.</p> :
      <div className="ds-table-scroll" role="region" aria-label="Spend table" tabIndex={0}><table role="table" aria-label="Spend per channel, per month" className="ds-table"><thead><tr><th scope="col">Channel</th>{months.map(m=><th key={m} scope="col">{monthLabel(m,months)}</th>)}</tr></thead>
        <tbody>{channels.map(c=><tr key={c.uid}><th scope="row">{c.name}{c.spend_reason&&c.months.length===0&&<small>{c.spend_reason}</small>}</th>{months.map(m=>{const cell=spendCell(c,m);return <td key={m}>{cell.state==='recorded'?<><span className="ads-mono">{money(cell.cents)}</span> <SourceChip source={cell.source} /></>:<span className="ds-not-recorded">{cell.state==='unreadable'?'Unreadable':'Not recorded'}</span>}</td>;})}</tr>)}</tbody></table></div>}
    <p className="ads-sub">A month nobody recorded is a gap, not a zero. Mercury wins over a hand-entered amount for the same month.{mercuryVisible===false?' Mercury amounts are shown to the venture’s team only.':''}</p>
  </div>;
}
function Creative({ placement:p, text, saved, disabled, askDisabled, askTitle, proposals, onText, onSave, onAsk, onDecide }) {
  const count=[...text].length;
  return <div className="ads-creative" data-testid={`ads-creative-${p.key}`}><label>{p.name}<textarea maxLength={2000} placeholder="Write it, or ask Eadwyn" value={text} disabled={disabled} onChange={e=>onText(e.target.value)} /></label>
    {p.key==='x_promoted_post'&&<p className={count>X_LIMIT?'ads-over':'ads-sub'}><span className="ads-mono">{count}</span> / {X_LIMIT} characters{count>X_LIMIT?': too long for X':''}</p>}
    <div className="ads-row"><button type="button" className="ads-button" disabled={disabled||text===saved} onClick={onSave}>Save draft</button>{!text&&<AskButtonView disabled={askDisabled} onClick={onAsk} title={askTitle} />}</div>
    {proposals.map(row=><ProposalCard key={row.uid} proposal={row} busy={disabled} onDecide={onDecide} />)}
  </div>;
}
export function AdsContent({ data, creatives=EMPTY, proposals=EMPTY, onSavePlan, onSaveCreative, onAskCreatives, onDecide, onRetryProposals, receipt=null, aiOff=false, busy=false }) {
  const [plan,setPlan]=useState({}),[texts,setTexts]=useState({}),root=useRef(null),settled=useRef({rows:[],keys:[]});
  // An edit stays until the read that carries it, so a save never shows the old value and never drops another edit.
  useEffect(()=>{const {rows,keys}=settled.current;settled.current={rows:[],keys:[]};if(rows.length)setPlan(v=>omit(v,rows));if(keys.length)setTexts(v=>omit(v,keys));},[data,creatives]);
  const campaign=data.campaign, disabled=!data.can_write||busy, askDisabled=disabled||aiOff||!onAskCreatives;
  const saved=Object.fromEntries(creatives.map(c=>[`${c.placement}:${c.field}`,c.text]));
  const savePlan=async rows=>{if(await onSavePlan?.(rows))settled.current.rows.push(...rows.map(r=>r.uid));};
  const saveText=async(p,key,text)=>{if(await onSaveCreative?.(p,text))settled.current.keys.push(key);};
  const decide=async(p,decision,edited)=>{if(await onDecide?.(p,decision,edited)&&decision!=='discard')settled.current.keys.push(`${p.payload.placement}:${p.payload.creative_field}`);};
  const change=uid=>{const input=root.current?.querySelector(`[id="ads-amount-${uid}"]`);input?.scrollIntoView({block:'center'});input?.focus();};
  const leads=data.channels.filter(c=>c.leads!=null||c.leads_reason);
  return <div className="ads-tab" ref={root}>
    {data.channels.filter(c=>c.budget_reached).map(c=><div className="ads-reached" key={c.uid}><StatusNote tone="warn"><b>{campaign.name} reached its {c.name} budget.</b> Check it on {c.name}: nothing is paused from here.</StatusNote><button type="button" className="ads-button" disabled={disabled} onClick={()=>change(c.uid)}>Change the budget</button></div>)}
    <div className="ads-two">
      <BudgetPlanner campaign={campaign} channels={data.channels} edits={plan} onEdit={(uid,patch)=>setPlan(v=>({...v,[uid]:{...v[uid],...patch}}))} disabled={disabled} onSave={savePlan} />
      <Card><SpendTable channels={data.channels} campaign={campaign} until={data.period?.until} mercuryVisible={data.mercury_visible} /><div className="ads-targeting"><h3>Targeting</h3><p>{data.targeting||<span className="ds-not-recorded">Not recorded: no audience segment</span>}</p></div></Card>
    </div>
    <div className="ads-pair"><Card className="ads-dashed"><h2>Estimated reach</h2><p className="ds-not-recorded">{NO_AD_ACCOUNT}</p></Card>
      <Card className="ads-dashed"><h2>Live performance</h2><p className="ds-not-recorded">{NO_AD_ACCOUNT}</p>{leads.length>0&&<p className="ads-sub">New contacts in the last 7 days, by UTM source: {leads.map(c=>`${c.name} ${c.leads_reason?'Unreadable':c.leads}`).join(' · ')}</p>}</Card></div>
    <Card><div className="ads-row"><div><h2>Creatives per placement</h2><p className="ads-sub">Accepted drafts join the campaign as drafts; nothing runs from here.</p></div></div>
      {receipt&&<p role="status" className="ads-sub">Eadwyn’s drafts are below each placement. {receiptLine(receipt)}</p>}
      {proposals===false&&<p role="alert">Unreadable: waiting drafts could not be read. <button type="button" className="ads-button" onClick={onRetryProposals}>Try again</button></p>}
      <div className="ads-creatives">{PLACEMENTS.map(p=>{const key=`${p.key}:${p.field}`,text=texts[key]??saved[key]??'';return <Creative key={key} placement={p} text={text} saved={saved[key]??''} disabled={disabled} askDisabled={askDisabled} askTitle={!onAskCreatives?'Creative proposals are not offered yet':undefined}
        proposals={placementProposals(proposals||EMPTY,campaign.uid,p.key)} onText={value=>setTexts(v=>({...v,[key]:value}))} onSave={()=>saveText(p,key,text)} onAsk={()=>onAskCreatives?.(p.key)} onDecide={decide} />;})}</div>
      <div className="ads-row"><span>Draft 4 creatives</span><AskButtonView disabled={askDisabled} onClick={()=>onAskCreatives?.()} sub={!onAskCreatives?'Creative proposals and their price quote are not offered yet.':'You see the most it can cost before it runs'} /></div>
    </Card>
  </div>;
}
/** D4490 integration (#4484): the creatives Ask reuses #4488/#4512's quote/run/accept contract, scoped to this campaign.
 * Accepting an ad_creative proposal with target="campaign" writes the creative row itself (distributionDrafts.ts), so
 * this tab only re-reads. D10821: the Ask closes once its drafts exist, and they wait under their own placement. */
export default function AdsTab({ projectId, aiOff=false, onAskCreatives }) {
  const [campaigns,setCampaigns]=useState(null),[uid,setUid]=useState(''),[data,setData]=useState(null),[creatives,setCreatives]=useState(EMPTY),[error,setError]=useState(''),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[listed,setListed]=useState(0);
  const [askOpen,setAskOpen]=useState(false),[askPlacement,setAskPlacement]=useState(null),[proposals,setProposals]=useState(EMPTY),[receipt,setReceipt]=useState(null),[waiting,setWaiting]=useState(0);
  const again=()=>setRevision(n=>n+1), canWrite=data?.can_write===true;
  useEffect(()=>{let live=true;setCampaigns(null);setUid('');setData(null);setError('');if(projectId) cyclesWrite.grow.campaigns(projectId).then(r=>{if(live){setCampaigns(r.campaigns);setUid(r.campaigns[0]?.uid||'');}}).catch(()=>{if(live)setError('Unreadable: campaigns could not be read');});return()=>{live=false;};},[projectId,listed]);
  useEffect(()=>{setData(null);setAskOpen(false);setReceipt(null);setProposals(EMPTY);},[projectId,uid]);
  useEffect(()=>{let live=true;if(uid&&projectId){setError('');Promise.all([growAdsApi.read(projectId,uid),cyclesWrite.grow.campaignCreatives(projectId,uid)]).then(([d,c])=>{if(live){setData(d);setCreatives(c.creatives);}}).catch(()=>{if(live){setData(null);setError('Unreadable: ads could not be read');}});}return()=>{live=false;};},[projectId,uid,revision]);
  useEffect(()=>{let live=true;if(uid&&projectId&&canWrite) growDistributionAsk.proposals(projectId,uid).then(r=>{if(!Array.isArray(r?.proposals))throw new Error('Proposals shape');if(live)setProposals(r.proposals);}).catch(()=>{if(live)setProposals(false);});return()=>{live=false;};},[projectId,uid,canWrite,waiting]);
  const save=async(run,failed='The draft could not be saved. Your changes are still here; try once more.')=>{setBusy(true);setError('');try{await run();again();return true;}catch{setError(failed);return false;}finally{setBusy(false);}};
  const askCreatives=placementKey=>{setAskPlacement(placementKey||null);setReceipt(null);setAskOpen(true);onAskCreatives?.(placementKey);};
  const askKinds=(askPlacement?PLACEMENTS.filter(p=>p.key===askPlacement):PLACEMENTS).map(p=>({kind:'ad_creative',placement:p.key,field:p.field}));
  const askApi=useMemo(()=>({...growDistributionAsk,run:async body=>{const r=await growDistributionAsk.run(body);setReceipt(r.receipt??{});setProposals(rows=>[...(rows||[]),...r.proposals]);setAskOpen(false);return r;}}),[projectId,uid]);
  const decide=async(p,decision,edited)=>{
    const done=await save(async()=>{await growDistributionAsk.decide(p.uid,{project:projectId,decision,edited});setProposals(rows=>(rows||[]).filter(r=>r.uid!==p.uid));notifyDistribution(projectId);},'That draft could not be decided. It has been read again.');
    if(!done)setWaiting(n=>n+1);
    return done;
  };
  return <><StatusNote><b>{AD_MONEY_BANNER}</b></StatusNote>
    {campaigns?.length>0&&<label className="ads-campaign">Campaign<select value={uid} onChange={e=>setUid(e.target.value)} disabled={busy}>{campaigns.map(c=><option key={c.uid} value={c.uid}>{c.name}</option>)}</select></label>}
    {error&&<p role="alert">{error}{!data&&<> <button type="button" className="ads-button" onClick={()=>campaigns?again():setListed(n=>n+1)}>Try again</button></>}</p>}{campaigns&&!uid&&!error&&<Card><p>Choose or create a campaign to plan its ads.</p></Card>}{projectId&&!data&&!error&&(uid||!campaigns)&&<LoadingSkeleton label="ads" />}
    {data&&<AdsContent key={`${projectId}:${uid}`} data={data} creatives={creatives} proposals={proposals} receipt={receipt} aiOff={aiOff} onAskCreatives={askCreatives} onDecide={decide} onRetryProposals={()=>setWaiting(n=>n+1)} busy={busy}
      onSavePlan={rows=>save(async()=>{for(const c of rows) await cyclesWrite.grow.campaignChannel(projectId,uid,c.uid,Object.fromEntries(PLAN.map(k=>[k,c[k]])));})}
      onSaveCreative={(p,text)=>save(()=>cyclesWrite.grow.campaignCreative(projectId,uid,p.key,p.field,text))} />}
    {askOpen&&!aiOff&&data?<DistributionAskIntent projectId={projectId} campaignUid={uid} target="campaign" kinds={askKinds} api={askApi} onClose={()=>setAskOpen(false)} />:null}</>;
}
