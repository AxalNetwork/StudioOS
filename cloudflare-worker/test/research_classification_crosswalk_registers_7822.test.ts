/** D7822 (#7822): the crosswalk generator takes a second, register crosswalk file; a proposal writes no seed; a line may
 * name its parent scheme; `--check` checks each committed file against its own seed; a register code places a company
 * by code before any label, and a code under a version with no line stays not yet considered.
 *
 * Every scheme, code, title and market here is synthetic. No publisher list is quoted and no proposed line is treated
 * as reviewed: the register crosswalk file itself waits for publisher evidence and the owner's approval (#7822).
 */
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildClassificationCrosswalk,buildRegisterCrosswalk,checkCrosswalk,isReviewed,CROSSWALKS} from '../../scripts/build-classification-crosswalk.mjs';
import {classifyCompany} from '../src/services/researchCompanyClassification.ts';
import type {NativeClassification,ClassificationCrosswalk} from '../src/services/researchCompanyClassification.ts';
import {migratedDatabase,removeMigratedDatabases} from './_storage_schema.ts';
import {INDUSTRY_SCHEMES} from '../src/routes/research_studies.ts';
import {observationFieldsError} from '../src/services/researchObservations.ts';
import {INDUSTRY_SCHEMES as SCREEN_SCHEMES,schemeLabel} from '../../frontend/src/pages/research/study/studyModel.js';
after(removeMigratedDatabases);

const ukSeedUrl=new URL('../sql/migrations/202611200106_7821_research_classification_crosswalk_uk_sic.sql',import.meta.url);
const ukAssetUrl=new URL('../../attached_assets/research-classification-crosswalk-2026-11-20.json',import.meta.url);

const scheme=(over:Record<string,unknown>={})=>({scheme:'Synthetic NO',scheme_version:'2025',publisher:'Synthetic publisher',licence:'Synthetic licence',
 source_url:'https://example.invalid/list',retrieved_on:'2026-12-03',...over});
const line=(over:Record<string,unknown>={})=>({scheme:'Synthetic NO',scheme_version:'2025',code:'73.110',match_kind:'exact',title:'Synthetic advertising activity',
 state:'mapped',market_slug:'synthetic-ads',reason:'The activity is the market’s own.',...over});
const reviewed=(over:Record<string,unknown>={})=>({reviewed_on:'2026-12-03',reviewer:'Synthetic owner',schemes:[scheme(),scheme({scheme:'Synthetic EU',scheme_version:'2.1'})],
 lines:[line()],...over});
const native=(code:string,scheme='Synthetic NO',version='2025',label:string|null=null):NativeClassification=>({scheme,scheme_version:version,code,native_label:label,language:null,source:'Synthetic register',position:0});

test('a proposal (no review date or reviewer) writes no seed, and a seed beside it fails the check', () => {
 for(const file of [reviewed({reviewed_on:null}),reviewed({reviewer:''}),reviewed({reviewed_on:'3 Dec'})]){
  assert.equal(isReviewed(file),false);
  assert.throws(()=>buildRegisterCrosswalk(file,'proposal.json'),/proposed lines have no review date and reviewer/);
 }
 assert.equal(isReviewed(reviewed()),true);
 const entry={name:'proposal.json',asset:'a',output:'o',build:buildRegisterCrosswalk};
 const proposal=JSON.stringify(reviewed({reviewed_on:null}));
 assert.deepEqual(checkCrosswalk(entry,()=>proposal,()=>false),{state:'proposal'});
 assert.deepEqual(checkCrosswalk(entry,()=>proposal,()=>true),{state:'proposal_with_seed'});
});

test('--check reads each file against its own seed: current, stale, or reviewed with no seed', () => {
 const file=reviewed();const seed=buildRegisterCrosswalk(file,'r.json');
 const entry={name:'r.json',asset:'a',output:'o',build:buildRegisterCrosswalk};
 const read=(text:string)=>(url:string)=>url==='a'?JSON.stringify(file):text;
 assert.deepEqual(checkCrosswalk(entry,read(seed),()=>true),{state:'current'});
 assert.deepEqual(checkCrosswalk(entry,read(seed+'-- edited\n'),()=>true),{state:'stale'});
 assert.deepEqual(checkCrosswalk(entry,read(seed),()=>false),{state:'missing'});
 // The UK file is still checked against the UK seed as committed, byte for byte.
 assert.equal(CROSSWALKS[0].name,'research-classification-crosswalk-2026-11-20.json');
 assert.equal(CROSSWALKS[0].build,buildClassificationCrosswalk);
 assert.deepEqual(checkCrosswalk(CROSSWALKS[0]),{state:'current'});
 assert.equal(buildClassificationCrosswalk(JSON.parse(readFileSync(ukAssetUrl,'utf8'))),readFileSync(ukSeedUrl,'utf8'));
});

test('a line names its parent only when it says so; no parent equivalence is assumed', () => {
 const sql=buildRegisterCrosswalk(reviewed({lines:[
  line(),
  line({code:'62.010',title:'Synthetic software activity',market_slug:'synthetic-software',
   parent:{scheme:'Synthetic EU',scheme_version:'2.1',code:'62.10',title:'Synthetic parent software activity'}}),
 ]}),'r.json');
 // No parent: the normalized industry is the line's own scheme, code and title.
 assert.match(sql,/VALUES\('Synthetic NO','2025','73\.110','exact','Synthetic NO','2025','73\.110','Synthetic advertising activity','mapped','synthetic-ads'/);
 // A named parent: the parent's scheme, version, code and title.
 assert.match(sql,/VALUES\('Synthetic NO','2025','62\.010','exact','Synthetic EU','2\.1','62\.10','Synthetic parent software activity','mapped','synthetic-software'/);
 assert.throws(()=>buildRegisterCrosswalk(reviewed({lines:[line({parent:{scheme:'Synthetic NO',scheme_version:'2025',code:'73.11',title:'x'}})]})),/cannot be its own parent/);
 assert.throws(()=>buildRegisterCrosswalk(reviewed({lines:[line({parent:{scheme:'Synthetic EU',scheme_version:'2.1',code:'73.11'}})]})),/a parent names its scheme, version, code and title/);
});

test('every line is checked: a listed scheme, the code as published, one reason, a market only when mapped', () => {
 const cases:[Record<string,unknown>,RegExp][]=[
  [reviewed({lines:[line({scheme:'Unlisted'})]}),/does not list/],
  [reviewed({lines:[line(),line()]}),/listed twice/],
  [reviewed({lines:[line({market_slug:null})]}),/a mapped line names a market/],
  [reviewed({lines:[line({state:'outside_tracked_markets'})]}),/an outside line names no market/],
  [reviewed({lines:[line({state:'unmapped'})]}),/state is mapped or outside_tracked_markets/],
  [reviewed({lines:[line({reason:'two\nlines'})]}),/one-line reason/],
  [reviewed({lines:[line({match_kind:'fuzzy'})]}),/exact or prefix/],
  [reviewed({lines:[line({code:''})]}),/code as published/],
  [reviewed({lines:[]}),/at least one line/],
  [reviewed({schemes:[scheme({licence:''})]}),/publisher, licence/],
  [reviewed({schemes:[scheme(),scheme()]}),/scheme listed twice/],
 ];
 for(const [file,message]of cases)assert.throws(()=>buildRegisterCrosswalk(file),message);
 const outside=buildRegisterCrosswalk(reviewed({lines:[line({state:'outside_tracked_markets',market_slug:null})]}));
 assert.match(outside,/'outside_tracked_markets',NULL,/);
});

test('the seed is deterministic and quotes values; the same file always writes the same seed', () => {
 const a=buildRegisterCrosswalk(reviewed({lines:[line({code:'73.120',title:'B'}),line({code:'73.110',title:'A’s "quoted" O\'Brien'})]}),'r.json');
 const b=buildRegisterCrosswalk(reviewed({lines:[line({code:'73.110',title:'A’s "quoted" O\'Brien'}),line({code:'73.120',title:'B'})]}),'r.json');
 assert.equal(a,b);
 assert.ok(a.indexOf("'73.110'")<a.indexOf("'73.120'"));
 assert.match(a,/O''Brien/);
 assert.match(a,/^-- D7822: generated by scripts\/build-classification-crosswalk\.mjs from r\.json/);
});

test('applied to the schema, a register code places a company by code before any label; another version stays not yet considered', () => {
 const db=migratedDatabase();
 db.exec('PRAGMA foreign_keys=ON'); // D1 enforces foreign keys; the test database does so only when asked.
 db.prepare('INSERT INTO research_market_directory(slug,name,company_count,source_name,source_boundary,as_of) VALUES(?,?,0,?,?,?)').run('synthetic-ads','Synthetic ads','Synthetic','Synthetic only','2026-12-03');
 db.exec(buildRegisterCrosswalk(reviewed({lines:[line(),line({code:'99.000',state:'outside_tracked_markets',market_slug:null,title:'Synthetic outside activity'})]}),'r.json'));
 const rules=db.prepare('SELECT * FROM research_classification_crosswalk').all() as unknown as ClassificationCrosswalk[];
 assert.equal(rules.length,2);
 // A register row with only a code: placed by code, with its proof.
 const placed=classifyCompany(null,[native('73.110')],rules);
 assert.deepEqual([placed.state,placed.market_slug,placed.method],['mapped','synthetic-ads','code']);
 assert.equal((placed.proof.crosswalk as any).industry_code,'73.110');
 // The code wins over a label that would read otherwise.
 const labelled=classifyCompany('software',[native('73.110','Synthetic NO','2025','Synthetic label')],rules);
 assert.deepEqual([labelled.market_slug,labelled.method],['synthetic-ads','code']);
 // Outside by code.
 assert.deepEqual([classifyCompany(null,[native('99.000')],rules).state],['outside_tracked_markets']);
 // The same code under a version with no line: not yet considered, never guessed from another version.
 assert.equal(classifyCompany(null,[native('73.110','Synthetic NO','2007')],rules).state,'not_yet_considered');
 // A market the catalogue does not hold is refused by the schema.
 assert.throws(()=>db.exec(buildRegisterCrosswalk(reviewed({lines:[line({code:'73.130',market_slug:'not-a-market'})]}),'r.json')),/FOREIGN KEY/);
});

test('NACE Rev. 2.1 is its own observation scheme (owner answer A, 2026-12-04), never read as Rev. 2', () => {
 // The 2025 national revisions (SN2025, TOL 2025, EMTAK 2025) derive from Rev. 2.1, so their lines name it as parent.
 assert.ok(INDUSTRY_SCHEMES.includes('nace_rev21'));
 assert.ok(INDUSTRY_SCHEMES.includes('nace_rev2'), 'Rev. 2 stays: Eurostat SBS observations are coded in it');
 assert.equal(observationFieldsError({industry_scheme:'nace_rev21',industry_code:'73.11'}),null);
 for(const near of ['nace_rev2.1','NACE','NACE Rev. 2.1','nace_rev_21'])
  assert.equal(observationFieldsError({industry_scheme:near,industry_code:'73.11'}),'invalid_industry_scheme',near);
 // The study screen offers exactly the Worker's list, in the same order, with Rev. 2.1 in words.
 assert.deepEqual(SCREEN_SCHEMES.map((o:{value:string})=>o.value),[...INDUSTRY_SCHEMES]);
 assert.equal(schemeLabel('nace_rev21'),'NACE Rev. 2.1');
 assert.equal(schemeLabel('nace_rev2'),'NACE Rev. 2');
 // A register line names the Rev. 2.1 parent by that string; the seed carries it as the normalized scheme.
 const sql=buildRegisterCrosswalk(reviewed({lines:[line({parent:{scheme:'nace_rev21',scheme_version:'2.1',code:'73.11',title:'Synthetic parent title'}})]}),'r.json');
 assert.match(sql,/'Synthetic NO','2025','73\.110','exact','nace_rev21','2\.1','73\.11','Synthetic parent title'/);
});
