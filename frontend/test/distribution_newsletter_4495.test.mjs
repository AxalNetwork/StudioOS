/** D8820 (#8820), reconciliation of D4495 §3: real Beehiiv connection, publication-level figures and founder-only draft composer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, {act} from 'react';
import {mountContracts} from './_contracts_dom.mjs';
import NewsletterTab from '../src/pages/cycles/distribution/NewsletterTab.jsx';
const h=React.createElement;
const part={state:'ok',link:{publication_name:'Test newsletter',publication_id:'pub_test',connected:true,served_by:{name:'Test founder'}},can_sync:false,can_delete:false,figures:[{kind:'open_rate_avg',unit:'rate',value:.482},{kind:'click_rate_avg',unit:'rate',value:0}],posts:[]};
const tx=n=>!n?'':n.nodeType===3?n.textContent || '':n.childNodes?.length?n.childNodes.map(tx).join(''):n.textContent || '';
const button=(m,label)=>m.nodes().find(n=>n.tagName==='BUTTON'&&tx(n).trim()===label);
test('connected Newsletter reads publication aggregates, never subscriber lists or house newsletter',async()=>{
 const old=globalThis.fetch,calls=[];globalThis.fetch=async u=>{calls.push(u);throw Error('Unexpected read');};
 const m=await mountContracts(h(NewsletterTab,{projectId:7,part}));try{assert.match(m.text(),/Test newsletter on Beehiiv/);assert.match(m.text(),/48.2%/);assert.match(m.text(),/0.0%/);assert.match(m.text(),/UnsubscribesNot offered yet/);assert.match(m.text(),/No sent posts have been synced/);assert.deepEqual(calls,[]);assert.equal(button(m,'Start a newsletter draft'),undefined);}finally{await m.unmount();globalThis.fetch=old;}
});
test('not linked offers the real connector; unreadable is not an empty list and retries its own read',async()=>{
 let retried=0;const m=await mountContracts(h(NewsletterTab,{projectId:7,part:{state:'unreadable',reason:'The Beehiiv figures could not be read.'},reload(){retried++;}}));try{assert.match(m.text(),/Unavailable/);assert.doesNotMatch(m.text(),/No sent posts/);const retry=button(m,'Retry');await act(async()=>m.props(retry).onClick());assert.equal(retried,1);}finally{await m.unmount();}
 const n=await mountContracts(h(NewsletterTab,{projectId:7,part:{state:'not_linked',can_delete:true,own_connection:'none',reason:'No publication linked.'}}));try{assert.ok(n.nodes().some(x=>n.props(x)?.href==='/account/connectors/beehiiv'));assert.equal(button(n,'Start a newsletter draft'),undefined);}finally{await n.unmount();}
});
test('composer keeps edits after failed autosave and publishes through the existing sheet only after saving',async()=>{
 let fail=true,created=0,saved=0;const api={createDraft:async()=>{created++;if(fail)throw Error('Save failed');return {draft:{uid:'draft1',body:{text:'Title\nBody'}}};},saveDraft:async()=>{saved++;}};
 const m=await mountContracts(h(NewsletterTab,{projectId:7,part,publish:{state:'ok',can_publish:true},api,delay:1e6}));
 try{await act(async()=>m.props(button(m,'Start a newsletter draft')).onClick());const input=m.nodes().find(n=>n.tagName==='TEXTAREA');await act(async()=>m.props(input).onChange({target:{value:'Title\nBody'}}));await act(async()=>m.props(button(m,'Publish to…')).onClick());assert.match(m.text(),/Your edits are kept here/);assert.equal(m.props(input).value,'Title\nBody');assert.equal(created,1);assert.equal(saved,0);fail=false;await act(async()=>m.props(button(m,'Try again')).onClick());assert.match(m.text(),/Saved as you type/);assert.equal(created,2);}finally{await m.unmount();}
});

test('accepting a newsletter proposal opens this venture’s composer; another venture and a reader cannot',async()=>{
 const proposal={uid:'proposal1',decided_payload:{kind:'newsletter',project:7,text:'Accepted title\nAccepted newsletter text'}};
 for(const [project,canPublish,expected] of [[7,true,true],[8,true,false],[7,false,false]]){
 const m=await mountContracts(h(NewsletterTab,{projectId:project,part,publish:{state:'ok',can_publish:canPublish},api:{},delay:1e6}),{pathname:'/grow/distribution/newsletter',state:{newsletterProposal:proposal}});
 try{assert.equal(m.nodes().some(n=>n.tagName==='TEXTAREA'),expected);if(expected)assert.equal(m.props(m.nodes().find(n=>n.tagName==='TEXTAREA')).value,proposal.decided_payload.text);}finally{await m.unmount();}
 }
});

test('a refused module never masquerades as missing aggregates or offers drafting',async()=>{
 const m=await mountContracts(h(NewsletterTab,{projectId:7,part:{state:'refused',reason:'This venture is not shared with you.'}}));try{assert.match(m.text(),/Refused/);assert.match(m.text(),/not shared with you/);assert.doesNotMatch(m.text(),/Not recorded|Start a newsletter draft|Recent issues/);}finally{await m.unmount();}
});

// D10822 (DS6): without Beehiiv the whole tab is one card with one action.
const unlinked=(own_connection,over={})=>({state:'not_linked',can_delete:true,own_connection,reason:'Not recorded: no Beehiiv publication is linked to this venture.',...over});
const sources={module:{records:{rows:[]}},reload(){}};
const tid=(m,id)=>m.nodes().find(n=>m.props(n)?.['data-testid']===id);
test('not connected is one card whose one action opens the connector page',async()=>{
 const m=await mountContracts(h(NewsletterTab,{projectId:7,part:unlinked('none'),publish:{state:'ok',can_publish:true},sources}));
 try{
  assert.match(tx(tid(m,'newsletter-not-connected')),/Not connected.*Connect Beehiiv to send your newsletter\.Your subscribers stay in your Beehiiv account\.Connect Beehiiv$/);
  const actions=m.nodes().filter(n=>['A','BUTTON'].includes(n.tagName));
  assert.deepEqual(actions.map(n=>[tx(n),m.props(n).href]),[['Connect Beehiiv','/account/connectors/beehiiv']]);
  for(const id of ['newsletter-header','newsletter-results','cycle-part-beehiiv-distribution'])assert.ok(!tid(m,id),id);
  assert.doesNotMatch(m.text(),/Not recorded|Recent issues|Start a newsletter draft/);
 }finally{await m.unmount();}
});
test('a connected founder with no publication gets the picker, not the connect card',async()=>{
 const m=await mountContracts(h(NewsletterTab,{projectId:7,part:unlinked('connected'),sources}));
 try{
  assert.ok(!tid(m,'newsletter-not-connected'));
  assert.ok(button(m,'Choose publication'));
  assert.ok(tid(m,'cycle-part-beehiiv-distribution'));
  assert.ok(!m.nodes().some(n=>m.props(n)?.href==='/account/connectors/beehiiv'),'nobody already connected is asked to connect');
 }finally{await m.unmount();}
});
test('an unread connection is not called missing, and a reader is told who can connect',async()=>{
 for(const value of ['unreadable',undefined,'constructor']){
  let retried=0;const m=await mountContracts(h(NewsletterTab,{projectId:7,part:unlinked(value),sources,reload(){retried++;}}));
  try{
   assert.match(m.text(),/Unavailable/);assert.match(m.text(),/Your Beehiiv connection could not be read/);
   assert.doesNotMatch(m.text(),/Not connected|Connect Beehiiv/);assert.ok(!m.nodes().some(n=>m.props(n)?.href==='/account/connectors/beehiiv'));
   await act(async()=>m.props(button(m,'Retry')).onClick());assert.equal(retried,1);
  }finally{await m.unmount();}
 }
 const r=await mountContracts(h(NewsletterTab,{projectId:7,part:unlinked('none',{can_delete:false}),sources}));
 try{assert.match(tx(tid(r,'newsletter-not-connected')),/Not connected.*Only a member who can edit this venture can connect it\.$/);assert.ok(!r.nodes().some(n=>['A','BUTTON'].includes(n.tagName)));}finally{await r.unmount();}
});
test('a draft accepted before Beehiiv is connected stays reachable from the card',async()=>{
 const proposal={uid:'p2',decided_payload:{kind:'newsletter',project:7,text:'Accepted title\nAccepted text'}};
 const api={createDraft:async()=>({draft:{uid:'d1',body:{text:proposal.decided_payload.text}}}),saveDraft:async()=>{}};
 const m=await mountContracts(h(NewsletterTab,{projectId:7,part:unlinked('none'),publish:{state:'ok',can_publish:true},api,delay:1e6,sources}),{pathname:'/grow/distribution/newsletter',state:{newsletterProposal:proposal}});
 try{
  assert.equal(m.props(m.nodes().find(n=>n.tagName==='TEXTAREA')).value,proposal.decided_payload.text);
  assert.ok(button(m,'Continue newsletter draft'));
 }finally{await m.unmount();}
});
