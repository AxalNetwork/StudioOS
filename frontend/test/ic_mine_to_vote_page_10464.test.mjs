/**
 * D10464 (#10464): the decisions list reads 'Mine to vote' and its count from the Worker's own `mine_to_vote` list, and
 * says what the history views were cut from; the sentence about 'the 100 most recent decisions' is gone.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/ic_mine_to_vote_page_10464.test.mjs
 */
import test from 'node:test'; import assert from 'node:assert/strict';
import React from 'react'; import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../src/hooks/useAuthSync.jsx';
import { ICDecisionsList } from '../src/pages/ICDecisionsPage.jsx';
const h=React.createElement;
globalThis.localStorage={getItem:()=>null,setItem(){},removeItem(){}};
const row=(uid,status)=>({uid,title:uid,status,votes:[],tally:{yes:0,no:0,abstain:0,recused:0},roster:{available:false}});
const html=p=>renderToString(h(MemoryRouter,null,h(AuthProvider,null,h(ICDecisionsList,p)))).replace(/<!-- -->/g,'');
test('Mine to vote reads the served list and count; the history says what it was cut from',()=>{
  const a=html({items:[row('a','draft')],inScope:140,mineToVote:{available:true,total:3,rows:[row('old','voting')]}});
  assert.match(a,/Mine to vote <span>3<\/span>/); assert.match(a,/Showing the 1 most recently updated of 3/);
  assert.match(a,/The other views show the 1 most recently updated of 140 decisions/); assert.doesNotMatch(a,/100 most recent/);
  const b=html({items:[row('a','draft')],inScope:1,mineToVote:undefined});
  assert.match(b,/Mine to vote <span>Unavailable<\/span>/); assert.doesNotMatch(b,/other views show/);
});
