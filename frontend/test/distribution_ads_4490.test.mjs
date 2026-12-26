/**
 * From frontend/test/README.md (moved by #6472): `distribution_ads_4490.test.mjs` checks the Ads
 * banner, months nobody recorded, budget sliders and honest creative drafts (D10821 moved the spend to one table).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup as html } from 'react-dom/server';
import AdsTab, { AdsContent, SpendTable } from '../src/pages/cycles/distribution/AdsTab.jsx';
import { AD_MONEY_BANNER, sliderAmount, amountSlider, budgetTotal, spendMonths, spendCell } from '../src/pages/cycles/distribution/adsModel.js';
const h=React.createElement;
const campaign={uid:'a',name:'Launch',budget_cents:10000,starts_on:'2026-09-01',ends_on:'2026-11-30'};
const channel={uid:'g',name:'Google Search',planned_budget_cents:6000,budget_type:'lifetime',months:[{month:'2026-09',spend_cents:2000,source:'manual'},{month:'2026-11',spend_cents:0,source:'mercury'}]};
const flat=el=>html(el).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
test('banner is present even without a campaign',()=>{assert.ok(html(h(AdsTab,{})).includes(AD_MONEY_BANNER));});
test('a missing month says Not recorded and is never a zero; a recorded zero is a zero',()=>{
 assert.deepEqual(spendMonths([channel],campaign),['2026-09','2026-10','2026-11']);
 assert.deepEqual(spendCell(channel,'2026-10'),{state:'missing'});
 const out=flat(h(SpendTable,{channels:[channel],campaign}));
 assert.match(out,/Google Search \$20\.00 Manual Not recorded \$0\.00 Mercury/);
 const empty=flat(h(SpendTable,{channels:[{...channel,months:[]}],campaign}));assert.doesNotMatch(empty,/\$/);assert.equal((empty.match(/Not recorded/g)||[]).length,3);
 assert.deepEqual(spendMonths([channel],{}),[]);
});
test('slider amounts round to cents, clamp, and total known budgets',()=>{
 assert.equal(sliderAmount(60,10000),6000);assert.equal(amountSlider(6000,10000),60);assert.equal(sliderAmount(150,10000),10000);assert.equal(sliderAmount(-1,10000),0);assert.equal(sliderAmount(50,null),null);
 assert.equal(budgetTotal([channel,{planned_budget_cents:4000}]),10000);assert.equal(budgetTotal([{planned_budget_cents:null}]),null);
});
test('no platform is claimed, and creative drafts are honest',()=>{
 const out=html(h(AdsContent,{data:{campaign,channels:[channel],can_write:true},creatives:[]}));
 assert.equal((out.match(/Not recorded: no ad account connected/g)||[]).length,2);
 assert.match(out,/nothing runs from here/);
 assert.equal((out.match(/Write it, or ask Eadwyn/g)||[]).length,4);assert.match(out,/Creative proposals and their price quote are not offered yet/);
});
