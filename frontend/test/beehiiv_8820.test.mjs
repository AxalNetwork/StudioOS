/** D8820 (#8820): measured zero, rates, identity-safe preselection, draft rendering, immutable text and uncertain outcomes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, {act} from 'react';
import {waitForAct} from './_waitUntil.mjs';
import {mountContracts} from './_contracts_dom.mjs';
import GrowFromBeehiiv, {BeehiivPublicationPicker} from '../src/pages/cycles/GrowFromBeehiiv.jsx';
import BeehiivPreview from '../src/pages/cycles/GrowBeehiivPreview.jsx';
import {beehiivView,count,rate,placeSection,newsletterLine,publicationDestination} from '../src/pages/cycles/growFromBeehiiv.js';
import {destinationRows,footState,resultSummary,historyRow,failedLine,actionsOf} from '../src/pages/cycles/publish/publishModel.js';
const h=React.createElement;
const part={state:'ok',can_sync:false,can_delete:false,link:{publication_name:'Test publication',publication_id:'pub_test',connected:true},figures:[{id:1,kind:'subscribers_active',label:'active subscribers',unit:'count',count:0,source:'From Beehiiv, as of 2026-11-20'},{id:2,kind:'open_rate_avg',label:'average open rate',unit:'rate',value:null,reason:'Beehiiv gave none.'}],posts:[]};
const tx=n=>!n?'':n.nodeType===3?n.textContent || '':n.childNodes?.length?n.childNodes.map(tx).join(''):n.textContent || '';
const button=(m,label)=>m.nodes().find(n=>n.tagName==='BUTTON'&&tx(n).trim()===label);
async function click(m,n){await act(async()=>m.props(n).onClick());await m.flush();}
test('counts and fractional rates distinguish recorded zero, missing, malformed and out-of-range',()=>{
 assert.equal(count(0),'0');assert.equal(count(null),'Not recorded');assert.equal(count(-1),'Not recorded');assert.equal(count('0'),'Not recorded');
 assert.equal(rate(0),'0.0%');assert.equal(rate(.482),'48.2%');for(const x of [null,undefined,NaN,-.1,1.1,'0'])assert.equal(rate(x),'Not recorded');
 assert.equal(beehiivView(part).publicationId,'pub_test');assert.equal(beehiivView(part).figures[1].text,'Not recorded');
});
test('preselects the exact enabled publication id only, never a duplicate name or another provider',()=>{
 const rows=destinationRows({connections:[{provider_key:'beehiiv',destinations:[{uid:'off',external_account_id:'pub_test',account:'Same',enabled:false},{uid:'other',external_account_id:'pub_other',account:'Same',enabled:true},{uid:'right',external_account_id:'pub_test',account:'Same',enabled:true}]}]});
 assert.equal(publicationDestination(rows,'pub_test'),'right');assert.equal(publicationDestination(rows,'missing'),null);assert.equal(publicationDestination([{uid:'x',provider_key:'x',external_account_id:'pub_test',on:true}],'pub_test'),null);
});
test('section acceptance changes only its one-text section and preserves consent heading and title',()=>{
 const input='Title\nIntro\nOld intro\n\nWhat shipped\nKept\nCustomer story (with consent)\nStory';
 assert.equal(placeSection(input,'Intro','New intro'),'Title\nIntro\nNew intro\n\nWhat shipped\nKept\nCustomer story (with consent)\nStory');
 assert.equal(placeSection(input,'not a section','bad'),input);
});
test('newsletter lines report stored aggregates and missing/unreadable reasons without fabricating a count',()=>{
 assert.equal(newsletterLine({newsletter:{recipients:0,open_rate:0,click_rate:null,as_of:'2026-11-20'}}),'Newsletter · 0 recipients · 0.0% opened · Not recorded clicked, as of 2026-11-20');
 assert.equal(newsletterLine({newsletter:null,newsletter_reason:'Unavailable: read failed'}),'Unavailable: read failed');
});
test('draft outcomes never label a Beehiiv success Sent; unknown cannot retry and plan failure names paid drafts',()=>{
 const s={uid:'s1',status:'sent',provider_key:'beehiiv'};
 assert.equal(historyRow(s).status.word,'Draft created');assert.match(resultSummary([s]).title,/draft created/i);
 assert.match(failedLine({...s,status:'failed',error_code:'plan_required'}),/paid plan/);
 assert.equal(actionsOf({...s,status:'unknown'},true).retry,false);assert.equal(actionsOf({...s,status:'unknown'},true).markNotSent,true);
 assert.equal(footState({text:'Title',ticked:['d'],previews:[{destination_uid:'d',sendable:false}],checking:false}).on,false);
});
test('a reader sees recorded zero and visible missing reason, without serving-member or delete actions',async()=>{
 const m=await mountContracts(h(GrowFromBeehiiv,{projectId:null,part}));try{assert.match(m.text(),/active subscribers0/);assert.match(m.text(),/Beehiiv gave none/);for(const label of ['Delete','Sync from Beehiiv','Change publication','Accept','Dismiss'])assert.equal(button(m,label),undefined);}finally{await m.unmount();}
});
test('sync failure preserves the figures and surfaces the Worker refusal; double press makes one request',async()=>{
 let reject,calls=0;const api={sync:()=>{calls++;return new Promise((_,r)=>{reject=r;});}};
 const m=await mountContracts(h(GrowFromBeehiiv,{projectId:null,part:{...part,can_sync:true},api}));
 try{const sync=button(m,'Sync from Beehiiv');await act(async()=>{m.props(sync).onClick();m.props(sync).onClick();});assert.equal(calls,1);await act(async()=>reject(new Error('Beehiiv asked us to wait. Try again in a minute.')));assert.match(m.text(),/Try again in a minute/);assert.match(m.text(),/active subscribers0/);}finally{await m.unmount();}
});
test('preview shows both Worker counters and escaped paragraph text, never executes returned HTML',async()=>{
 const m=await mountContracts(h(BeehiivPreview,{preview:{account:'Test',preview:{fields:[{name:'title',value:'Title'},{name:'body_html',value:'<p>&lt;script&gt;bad&lt;/script&gt; &amp; honest</p>'}],counts:[{name:'title characters',used:251,limit:250},{name:'characters',used:280,limit:20000}]}}}));
 try{assert.match(m.text(),/251 of 250 title characters/);assert.match(m.text(),/280 of 20000 characters/);assert.match(m.text(),/<script>bad<\/script> & honest/);assert.equal(m.nodes().some(n=>n.tagName==='SCRIPT'),false);assert.match(m.text(),/Draft only: not sent to subscribers/);}finally{await m.unmount();}
});
test('publication list failure keeps Save off and permits its own retry',async()=>{
 let calls=0;const api={publications:async()=>{calls++;if(calls===1)return {choices:null,choices_error:{detail:'Beehiiv could not be read. Nothing changed; try again.'}};return {choices:[{id:'pub_test',name:'Test'}],link:null};}};
 const m=await mountContracts(h(BeehiivPublicationPicker,{projectId:7,api,onClose(){},onSaved(){}}));try{await m.flush();assert.match(m.text(),/Nothing changed/);assert.equal(m.props(button(m,'Save')).disabled,true);await click(m,button(m,'Try again'));assert.equal(calls,2);assert.match(m.text(),/Test/);}finally{await m.unmount();}
});

test('figures failure keeps recent posts visible, and posts failure keeps actual results',async()=>{
 const {default:Newsletter}=await import('../src/pages/cycles/distribution/NewsletterTab.jsx');
 const p={...part,figures_state:'unreadable',figures_reason:'Figure read failed.',posts:[{id:4,title:'Recorded sent issue',recipients:4,open_rate:.5,click_rate:0}]};
 const m=await mountContracts(h(Newsletter,{projectId:7,part:p,reload(){}}));try{assert.match(m.text(),/Unavailable/);assert.match(m.text(),/Figure read failed/);assert.match(m.text(),/Recorded sent issue/);}finally{await m.unmount();}
 const n=await mountContracts(h(Newsletter,{projectId:7,part:{...p,figures_state:'ok',figures:[{kind:'open_rate_avg',unit:'rate',value:.5}],posts_state:'unreadable',posts_reason:'Post read failed.'},reload(){}}));try{assert.match(n.text(),/50.0%/);assert.match(n.text(),/Post read failed/);assert.doesNotMatch(n.text(),/No sent posts/);}finally{await n.unmount();}
});

test('composer handoff resumes one draft and preselects only its enabled publication before preview, never confirm',async()=>{
 const {default:PublishSheet}=await import('../src/pages/cycles/publish/PublishSheet.jsx');
 let creates=0,archived=0,confirmed=0,previews=[];
 const api={destinations:async()=>({can_publish:true,connections:[{provider_key:'beehiiv',destinations:[{uid:'wrong',external_account_id:'pub_other',account:'Same',enabled:true},{uid:'correct',external_account_id:'pub_test',account:'Same',enabled:true}]}]}),draft:async()=>({draft:{uid:'kept',body:{text:'Saved title\nSaved body'}}}),createDraft:async()=>{creates++;throw Error('Must reuse');},saveDraft:async()=>({}),archiveDraft:async()=>{archived++;},preview:async(uid,dests)=>{previews.push([uid,dests]);return {previews:dests.map(uid=>({destination_uid:uid,provider_key:'beehiiv',account:'Same',audience:'Draft only: not sent to subscribers',sendable:true,preview:{fields:[],counts:[]}}))};},confirm:async()=>{confirmed++;}};
 const m=await mountContracts(h(PublishSheet,{projectId:7,module:'distribution',start:{kind:'draft',uid:'kept'},initialText:'Local text',publicationId:'pub_test',beehiivOnly:true,api,delay:0,onClose(){}}));
 try{await waitForAct(()=>previews.length>0);assert.deepEqual(previews.at(-1),['kept',['correct']]);assert.equal(creates,0);assert.equal(confirmed,0);assert.equal(m.nodes().some(n=>m.props(n)?.['data-testid']==='publish-dest-wrong'),false);assert.equal(m.props(m.nodes().find(n=>n.tagName==='TEXTAREA')).value,'Saved title\nSaved body');}finally{await m.unmount();}assert.equal(archived,0);
});

test('delete requires a pressed confirmation, retains the figure/dialog on refusal, and prevents duplicate writes',async()=>{
 let calls=0;const api={deleteFact:async()=>{calls++;throw Error('The figure could not be deleted.');}};
 const m=await mountContracts(h(GrowFromBeehiiv,{projectId:null,part:{...part,can_delete:true},api}));
 try{const open=m.nodes().find(n=>m.props(n)?.['aria-label']==='Delete active subscribers');await click(m,open);assert.equal(calls,0);await click(m,button(m,'Cancel'));assert.equal(calls,0);await click(m,open);await act(async()=>{const confirm=m.nodes().filter(n=>n.tagName==='BUTTON'&&tx(n)==='Delete').at(-1);m.props(confirm).onClick();m.props(confirm).onClick();});assert.equal(calls,1);assert.match(m.text(),/could not be deleted/);assert.match(m.text(),/Delete this figure/);assert.match(m.text(),/active subscribers0/);}finally{await m.unmount();}
});

test('autosave reports Saving until acknowledged, serializes one row, and keeps a newer edit when an older write lands',async()=>{
 const {useNewsletterDraft}=await import('../src/pages/cycles/distribution/useNewsletterDraft.js');
 let hook,resolveCreate,created=0,saves=[];
 const api={createDraft:()=>{created++;return new Promise(r=>{resolveCreate=r;});},saveDraft:async(uid,body)=>{saves.push([uid,body.text]);}};
 function Probe(){hook=useNewsletterDraft({projectId:7,api,delay:1e6});return h('p',null,hook.status);}
 const m=await mountContracts(h(Probe));
 try{await act(async()=>hook.change('Title\nFirst'));let first,second;await act(async()=>{first=hook.save();});assert.equal(hook.status,'saving');assert.equal(created,1);await act(async()=>hook.change('Title\nSecond'));await act(async()=>{second=hook.save();});await act(async()=>resolveCreate({draft:{uid:'one'}}));await act(async()=>{await first;await second;});assert.equal(created,1);assert.deepEqual(saves,[['one','Title\nSecond']]);assert.equal(hook.text,'Title\nSecond');assert.equal(hook.status,'saved');}finally{await m.unmount();}
});


test('a refused resume cannot create a replacement draft',async()=>{
 const {default:PublishSheet}=await import('../src/pages/cycles/publish/PublishSheet.jsx');
 let creates=0,closes=0;
 const api={destinations:async()=>({can_publish:true,connections:[]}),draft:async()=>{throw Error('Draft read refused');},createDraft:async()=>{creates++;return {draft:{uid:'replacement'}};}};
 const m=await mountContracts(h(PublishSheet,{projectId:7,module:'distribution',start:{kind:'draft',uid:'kept'},initialText:'Saved text',publicationId:'pub_test',beehiivOnly:true,api,onClose:()=>{closes++;}}));
 try{
  await waitForAct(()=>m.text().includes('Draft read refused'));
  assert.equal(m.props(button(m,'Save draft')).disabled,true);
  await click(m,button(m,'Save draft'));
  assert.equal(creates,0);
  await click(m,m.nodes().find(n=>n.tagName==='BUTTON'&&m.props(n)?.['aria-label']==='Close'));
  assert.equal(closes,1);
 }finally{await m.unmount();}
});

test('newsletter confirmation keeps the same draft key across an uncertain response and reopening',async()=>{
 const {default:PublishSheet}=await import('../src/pages/cycles/publish/PublishSheet.jsx');
 const calls=[];
 const api={
  destinations:async()=>({can_publish:true,connections:[{provider_key:'beehiiv',destinations:[{uid:'correct',external_account_id:'pub_test',account:'Same',enabled:true}]}]}),
  draft:async()=>({draft:{uid:'kept',body:{text:'Saved title\nSaved body'}}}),
  saveDraft:async()=>({}),
  preview:async()=>({previews:[{destination_uid:'correct',provider_key:'beehiiv',account:'Same',sendable:true,envelope_hash:'checked',preview:{fields:[],counts:[]}}]}),
  confirm:async(uid,body)=>{calls.push([uid,body]);throw Object.assign(Error('Gateway unavailable'),{status:502});},
 };
 for(let visit=0;visit<2;visit++){
  const m=await mountContracts(h(PublishSheet,{projectId:7,module:'distribution',start:{kind:'draft',uid:'kept'},publicationId:'pub_test',beehiivOnly:true,api,delay:0,onClose(){}}));
  try{
   const review=()=>m.nodes().find(n=>m.props(n)?.['data-testid']==='publish-review');
   await waitForAct(()=>review()&&!m.props(review()).disabled);
   assert.equal(calls.length,visit);
   await click(m,review());
   assert.equal(calls.length,visit);
   const confirm=m.nodes().find(n=>m.props(n)?.['data-testid']==='publish-confirm-send');
   assert.equal(tx(confirm),'Create draft');
   await click(m,confirm);
   assert.match(m.text(),/could not confirm whether Beehiiv created the draft/i);
  }finally{await m.unmount();}
 }
 assert.equal(calls.length,2);
 assert.deepEqual(calls[1],calls[0]);
 assert.equal(calls[0][0],'kept');
 assert.equal(calls[0][1].destination_uid,'correct');
});

test('the composer saves the newest revision before opening the existing draft',async()=>{
 const {default:Newsletter}=await import('../src/pages/cycles/distribution/NewsletterTab.jsx');
 let releaseCreate, stored;
 const resumed=[];
 const api={
  createDraft:({text})=>new Promise(resolve=>{releaseCreate=()=>{stored=text;resolve({draft:{uid:'kept'}});};}),
  saveDraft:async(uid,{text})=>{assert.equal(uid,'kept');stored=text;},
  draft:async uid=>{resumed.push(stored);return {draft:{uid,body:{text:stored}}};},
  destinations:async()=>({can_publish:true,connections:[]}),
 };
 const m=await mountContracts(h(Newsletter,{projectId:7,part,publish:{state:'ok',can_publish:true},api,delay:10000}));
 try{
  await click(m,button(m,'Start a newsletter draft'));
  const composer=m.nodes().find(n=>n.tagName==='TEXTAREA');
  await act(async()=>m.props(composer).onChange({target:{value:'Initial text'}}));
  await act(async()=>{m.props(button(m,'Publish to…')).onClick();});
  await waitForAct(()=>!!releaseCreate);
  await act(async()=>m.props(composer).onChange({target:{value:'Newest text'}}));
  await act(async()=>releaseCreate());
  await waitForAct(()=>resumed.length>0);
  assert.deepEqual(resumed,['Newest text']);
 }finally{await m.unmount();}
});
