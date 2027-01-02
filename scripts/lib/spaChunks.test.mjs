/**
 * #3590: `spaChunks.mjs` over the built Vite fixture: lazy JS and CSS named,
 * malformed or unsafe dependency lists fail closed, module-script entries only,
 * and which retained generation is captured.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { assetPath, assetProblem, declaredLength, entriesFromLedger, entryIdentityProblem, entryRefsFromHtml, parseViteMapDeps } from './spaChunks.mjs';
import { smokeRows } from './releaseRollback.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
// Actual Vite 8.3.4 output from a two-module app with lazy CSS; never executed.
const built = readFileSync(new URL('../fixtures/vite-lazy-entry.js', import.meta.url), 'utf8');
const map = refs => `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=${JSON.stringify(refs)})))=>i.map(i=>d[i]);`;

test('#3590: the built Vite fixture names its lazy JS and CSS', () => {
  assert.deepEqual(parseViteMapDeps(built), ['/assets/lazy-DjuSBO6k.js', '/assets/lazy-C9phDneD.css']);
});

test('#3590: decode JSON escapes and deduplicate without executing the entry', () => {
  const source = String.raw`const __vite__mapDeps=(x,c=__vite__mapDeps,d=(c.f||(c.f=["assets\/one.js","assets/one.js","./assets/two.css"])))=>x.map(x=>d[x]);globalThis.__spaParserExecuted=true;`;
  assert.deepEqual({ refs: parseViteMapDeps(source), executed: globalThis.__spaParserExecuted }, {
    refs: ['/assets/one.js', '/assets/two.css'], executed: undefined,
  });
});

test('#3590: missing, empty, malformed and unsafe dependency lists fail closed', () => {
  for (const source of [
    'export const unrelated=[];', map([]), map([null]), map([1]),
    map(['https://other.test/assets/one.js']), map(['assets/../one.js']),
    map(['assets/%2e%2e/one.js']), map(['assets/image.svg']),
    'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=[compute()])))=>i.map(i=>d[i]);',
    'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/one.js",])))=>i.map(i=>d[i]);',
    'const __vite__mapDeps=bad; const unrelated=(m.f||(m.f=["assets/one.js"]));',
  ]) assert.throws(() => parseViteMapDeps(source), Error);
  assert.throws(() => assetPath('../assets/one.js'), /Invalid/);
});

test('#3590: only module-script entries, in either attribute order, seed the graph', () => {
  assert.deepEqual(entryRefsFromHtml(`<link rel="modulepreload" href="/assets/shared.js"><link href="/assets/style.css">
    <script src='/assets/current.js' type='module'></script><script type="module" src="/assets/current.js"></script>
    <script src="/assets/legacy.js"></script>`), ['/assets/current.js']);
  assert.deepEqual(entryRefsFromHtml(`<script type="module" src="https://apex.test/assets/current.js?version=2"></script>
    <script type="module" src="/assets/current.js#module"></script><script type="module" src="https://other.test/assets/vendor.js"></script>
    <script type="module" src="/telemetry.js"></script>`, 'https://apex.test'), ['/assets/current.js']);
});

const ledger = { builds: [
  { files: ['index-new.js', 'helper.js', 'style.css'] },
  { files: ['index-old.js', 'helper.js', 'style.css'] },
] };
const readAsset = file => file.startsWith('index-') ? built : 'export const helper=1;';

test('#3590: pre-build capture selects newest; the scheduled cache selects previous', () => {
  assert.deepEqual([
    entriesFromLedger({ ledger, readAsset }),
    entriesFromLedger({ ledger, readAsset, generation: 1 }),
    entriesFromLedger({ ledger: { builds: [ledger.builds[0]] }, readAsset, generation: 1 }),
  ], [
    { entries: ['/assets/index-new.js'], reason: null },
    { entries: ['/assets/index-old.js'], reason: null },
    { entries: [], reason: 'no-previous-build' },
  ]);
});

test('#3590: an unreadable retained generation is not silently omitted', () => {
  for (const bad of [{}, { builds: [] }, { builds: [{}] }, { builds: [{ files: [] }] },
    { builds: [{ files: ['../index.js'] }] }, { builds: [{ files: [42] }] },
    { builds: [{ files: ['helper.js'] }] }]) {
    assert.throws(() => entriesFromLedger({ ledger: bad, readAsset }), Error);
  }
  assert.throws(() => entriesFromLedger({ ledger, readAsset() { throw new Error('missing retained asset'); } }), /missing retained/);
  assert.throws(() => entriesFromLedger({ ledger, readAsset: () => 'const __vite__mapDeps=bad;' }), /Unreadable/);
  assert.throws(() => entriesFromLedger({ ledger: { builds: [{}] }, generation: 1, readAsset }), /Unreadable/);
});

test('#3590: HTTP 200 and the right JS/CSS MIME type are both required', () => {
  const cases = [
    [200, 'application/javascript; charset=utf-8', '/assets/a.js', false],
    [200, 'text/javascript', '/assets/a.js', false],
    [200, 'text/css; charset=utf-8', '/assets/a.css', false],
    [404, 'application/javascript', '/assets/a.js', true],
    [200, 'text/html', '/assets/a.js', true],
    [200, 'application/javascript', '/assets/a.css', true],
    [200, 'application/not-javascript', '/assets/a.js', true],
    [200, '', '/assets/a.js', true],
  ];
  assert.deepEqual(cases.map(([status, ctype, ref]) => assetProblem({ status, ctype }, ref) !== null), cases.map(c => c[3]));
});

test('D9168 (#9168): with a Cache-Control given, a hashed asset must be immutable', () => {
  // Mutation checked: the immutable test dropped → a max-age=0 asset passes.
  const js = 'text/javascript';
  assert.equal(assetProblem({ status: 200, ctype: js, cacheControl: 'public, max-age=31536000, immutable' }, '/assets/a.js'), null);
  assert.equal(assetProblem({ status: 200, ctype: js, cacheControl: 'immutable' }, '/assets/a.js'), null);
  assert.match(assetProblem({ status: 200, ctype: js, cacheControl: 'public, max-age=0, must-revalidate' }, '/assets/a.js'), /not immutable \(D9168\)/);
  assert.match(assetProblem({ status: 200, ctype: js, cacheControl: '' }, '/assets/a.js'), /"\(none\)" is not immutable/);
  assert.match(assetProblem({ status: 200, ctype: js, cacheControl: 'no-immutable-here' }, '/assets/a.js'), /not immutable/);
  // Without it (the lazy-entry walk), only status and type count, as before.
  assert.equal(assetProblem({ status: 200, ctype: js }, '/assets/a.js'), null);
  // Status and type still come first.
  assert.match(assetProblem({ status: 404, ctype: js, cacheControl: 'immutable' }, '/assets/a.js'), /HTTP 404/);
});

function run(script, cwd, env, args = []) {
  return spawnSync(process.execPath, [...args, join(ROOT, script)], {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 20000,
  });
}

test('#3590: capture CLI preserves entry identity and distinguishes an absent cache', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spa-capture-3590-'));
  try {
    mkdirSync(join(dir, 'docs/assets'), { recursive: true });
    writeFileSync(join(dir, 'docs/.asset-retention.json'), JSON.stringify(ledger));
    for (const f of ['index-new.js', 'index-old.js', 'helper.js']) writeFileSync(join(dir, 'docs/assets', f), readAsset(f));
    const output = join(dir, 'previous.json');
    const command = (...extra) => spawnSync(process.execPath, [join(ROOT, 'scripts/capture-spa-previous.mjs'), output, ...extra], {
      cwd: dir, env: { ...process.env, SMOKE_CACHE_RESTORED: 'cache-key' }, encoding: 'utf8', timeout: 10000,
    });
    const first = command();
    const latest = JSON.parse(readFileSync(output, 'utf8'));
    const second = command('--previous-generation');
    const previous = JSON.parse(readFileSync(output, 'utf8'));
    const miss = spawnSync(process.execPath, [join(ROOT, 'scripts/capture-spa-previous.mjs'), output], {
      cwd: dir, env: { ...process.env, SMOKE_CACHE_RESTORED: '' }, encoding: 'utf8', timeout: 10000,
    });
    assert.deepEqual([first.status, latest, second.status, previous, miss.status, JSON.parse(readFileSync(output, 'utf8'))], [
      0, { entries: ['/assets/index-new.js'], reason: null }, 0, { entries: ['/assets/index-old.js'], reason: null },
      0, { entries: [], reason: 'cache-miss' },
    ]);
    // Fixture pages in a temporary folder.
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
    writeFileSync(join(dir, 'docs/index.html'), '<script type="module" src="/assets/exact-entry.js"></script>');
    const withShell = command();
    const shellManifest = JSON.parse(readFileSync(output, 'utf8'));
    const oldGeneration = command('--previous-generation');
    assert.deepEqual([withShell.status, shellManifest, oldGeneration.status, JSON.parse(readFileSync(output, 'utf8'))], [
      0, { entries: ['/assets/index-new.js', '/assets/exact-entry.js'], reason: null },
      0, { entries: ['/assets/index-old.js'], reason: null },
    ]);
    writeFileSync(join(dir, 'docs/.asset-retention.json'), '{}');
    const corrupt = command();
    assert.deepEqual([corrupt.status, JSON.parse(readFileSync(output, 'utf8'))], [0, { entries: [], reason: 'capture-failed' }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const FAKE_FETCH = `
import {appendFileSync} from 'node:fs';
const attempts=new Map();
const realTimeout=globalThis.setTimeout;
globalThis.setTimeout=(fn,ms,...args)=>{
 if(ms===7) appendFileSync(process.env.REQUEST_LOG, JSON.stringify(['sleep',String(ms)])+'\\n');
 return realTimeout(fn,ms,...args);
};
const map=refs=>'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f='+JSON.stringify(refs)+'))) => i.map(i=>d[i]);';
globalThis.fetch=async(input,init={})=>{
 const u=new URL(typeof input==='string'?input:input.url), p=u.pathname;
 appendFileSync(process.env.REQUEST_LOG, JSON.stringify([u.origin,p])+'\\n');
 const js='application/javascript', imm='public, max-age=31536000, immutable', headers={'strict-transport-security':'max-age=31536000','x-content-type-options':'nosniff','x-frame-options':'DENY','referrer-policy':'strict-origin-when-cross-origin','cross-origin-resource-policy':'same-site','content-security-policy':"default-src 'self'; script-src 'self'"};
 // D10274: a Google config that is JSON but not an object, and a Worker that answers JSON while it is down.
 const scalar={'google-false':'false','google-zero':'0','google-string':'"x"','google-null':'null','google-empty-object':'{}'}[process.env.FAULT];
 if(p==='/api/auth/google/config' && scalar) return new Response(scalar,{headers:{'content-type':'application/json'}});
 if(p==='/api/auth/google/config') return Response.json({configured:false,popup:false,client_id:null});
 if(p==='/api/health' && process.env.FAULT==='health-503') return Response.json({ok:false},{status:503});
 if(p==='/api/health' && process.env.FAULT==='health-html-503') return new Response('<!doctype html><html><body>Error</body></html>',{status:503,headers:{'content-type':'text/html'}});
 if(p==='/api/health') return Response.json({status:'ok',app:'StudioOS API',runtime:'Cloudflare Workers'});
 // D9191: the connector flags answer only the release token the smoke was given.
 if(p==='/api/health-detail') return (init.headers||{}).Authorization==='Bearer '+process.env.SMOKE_HEALTH_DETAIL_TOKEN ? Response.json({connectors_oauth:{github:true}}) : Response.json({error:'unauthorized'},{status:401});
 if(p==='/api/public/version') return Response.json({sha:'a'.repeat(40),version_id:null,built_at:null,missing:['version_id','built_at']});
 if(p.startsWith('/api/')) return Response.json({}, {status:503});
 if(p.startsWith('/assets/')) {
  if(process.env.FAULT==='retry' && ['/assets/index-current.js','/assets/lazy-current.js'].includes(p)) {
   const key=u.origin+p, n=(attempts.get(key)||0)+1; attempts.set(key,n);
   if(n===1) return new Response('',{status:404});
  }
  if(process.env.FAULT==='entry-mime' && p==='/assets/index-current.js') return new Response(map(['assets/lazy-current.js']),{headers:{'content-type':'text/html'}});
  if(p==='/assets/nested-current.js') return new Response(map(['assets/nested-leaf.js']),{headers:{'content-type':js,'cache-control':imm}});
  if(process.env.FAULT==='timeout' && u.host==='app.test' && p==='/assets/lazy-current.js') return new Promise((resolve,reject)=>{
   if(init.signal.aborted) reject(new Error('fixture aborted'));
   else init.signal.addEventListener('abort',()=>reject(new Error('fixture aborted')),{once:true});
  });
  if(process.env.FAULT==='missing' && u.host==='app.test' && p==='/assets/lazy-current.js') return new Response('',{status:404});
  if(process.env.FAULT==='css-mime' && p==='/assets/lazy-previous.css') return new Response('html',{headers:{'content-type':'text/html'}});
  if(process.env.FAULT==='previous-entry' && p==='/assets/index-previous.js') return new Response('',{status:404});
  // D10273: a lazy leaf that answers 200, a JS type and immutable with no bytes; sent bare, with a zero length,
  // and compressed with a length that is the encoding's, never the file's.
  const emptyHeaders={'empty-leaf':{},'empty-leaf-zero':{'content-length':'0'},'empty-leaf-gzip':{'content-length':'20','content-encoding':'gzip'}}[process.env.FAULT];
  if(emptyHeaders && p==='/assets/lazy-current.js') return new Response('',{headers:{'content-type':js,'cache-control':imm,...emptyHeaders}});
  if(['many','many-retry'].includes(process.env.FAULT) && p.startsWith('/assets/missing-')) return new Response('',{status:404});
  if(p==='/assets/index-current.js' || p==='/assets/index-previous.js') {
   const kind=p.includes('current')?'current':'previous';
   const refs=['many','many-retry'].includes(process.env.FAULT) && kind==='current'?Array.from({length:30},(_,i)=>'assets/missing-'+i+'.js'):['assets/lazy-'+kind+'.js','assets/lazy-'+kind+'.css','assets/shared.js'];
   return new Response(process.env.FAULT==='map' && kind==='current'?'export const noMap=1;':map(refs),{headers:{'content-type':js,'cache-control':imm}});
  }
  return new Response('fixture',{headers:{'content-type':p.endsWith('.css')?'text/css':js,'cache-control':process.env.FAULT==='mutable-cache'?'public, max-age=0, must-revalidate':imm}});
 }
 // D10272: 'stale-app' is a host whose fresh HTML still loads the previous build's entry, which still resolves.
 const entry=process.env.STALE_SHELL==='1' || (process.env.FAULT==='stale-app' && u.host.startsWith('app.'))?'previous':'current';
 // D10273: a blank document on the apex root only.
 if(process.env.FAULT==='blank-apex' && u.host==='axal.vc' && p==='/') return new Response('<!doctype html><html><head></head><body></body></html>',{headers:{...headers,'content-type':'text/html'}});
 // D4582: /login is the sign-in page: its own title and canonical in the document, and noindex in its header.
 if(p==='/login' && process.env.FAULT==='login-home') return new Response('<html><head><title>From idea to funded company — Axal VC StudioOS</title><link rel="canonical" href="https://axal.vc/"></head><div id="root"></div></html>',{headers:{...headers,'content-type':'text/html'}});
 if(p==='/login') return new Response('<html><head><title>Sign in — Axal VC StudioOS</title><link rel="canonical" href="https://axal.vc/login"><meta property="og:title" content="Sign in — Axal VC StudioOS"></head><div id="root"></div><script type="module" src="/assets/index-'+entry+'.js"></script><link href="/assets/style.css"></html>',{headers:{...headers,'x-robots-tag':'noindex, follow','content-type':'text/html'}});
 // D9166: a shell whose inline script has no hash in the policy, and one sent without the policy.
 const inline=process.env.FAULT==='shell-csp' && p==='/about' ? '<script>unhashed()</script>' : '';
 // D9166-p2: Cloudflare's JavaScript Detections script, appended at the edge with this request's ray id; and a
 // lookalike that loads something else, which must still fail.
 const ray=(Math.random()*2**52).toString(16).replace('.','').padEnd(16,'0').slice(0,16);
 const jsd=(src)=>'<script>(function(){function c(){var b=a.contentDocument;if(b){var d=b.createElement(\\'script\\');d.innerHTML="window.__CF$cv$params={r:\\''+ray+'\\',t:\\'MTc5NjU1Mzg4NA==\\'};var u=\\''+src+'?ray='+ray+'\\',a=document.createElement(\\'script\\');a.src=u;";b.getElementsByTagName(\\'head\\')[0].appendChild(d)}}})();</script>';
 const edge=process.env.FAULT==='cf-jsd' ? jsd('/cdn-cgi/challenge-platform/scripts/jsd/main.js') : process.env.FAULT==='cf-jsd-lookalike' && p==='/about' ? jsd('/cdn-cgi/challenge-platform/scripts/other.js') : '';
 const sent=process.env.FAULT==='no-csp' && p==='/about' ? Object.fromEntries(Object.entries(headers).filter(([k])=>k!=='content-security-policy')) : headers;
 return new Response('<html><meta property="og:title" content="Insights — Axal VC"><div id="root"></div>'+inline+'<script type="module" src="/assets/index-'+entry+'.js"></script><link href="/assets/style.css">'+edge+'</html>',{headers:{...sent,'content-type':'text/html'}});
};`;

function smoke(fault = '', stale = false, malformed = false, absent = false, nested = false, artifact = false, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'spa-live-3590-'));
  try {
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
    writeFileSync(join(dir, 'fake.mjs'), FAKE_FETCH);
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
    writeFileSync(join(dir, 'index.html'), '<script type="module" src="/assets/index-current.js"></script>');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets/index-current.js'), map(['assets/lazy-current.js','assets/lazy-current.css','assets/shared.js']));
    const files = ['index-current.js'];
    if (nested) {
      files.push('nested-current.js');
      writeFileSync(join(dir, 'assets/nested-current.js'), map(['assets/nested-leaf.js']));
    }
    writeFileSync(join(dir, '.asset-retention.json'), JSON.stringify({ builds: [{ files }] }));
    writeFileSync(join(dir, 'previous.json'), malformed ? '{}' : JSON.stringify(absent ? { entries: [], reason: 'cache-miss' } : { entries: ['/assets/index-previous.js'], reason: null }));
    writeFileSync(join(dir, 'current.json'), fault === 'current-input' ? '{}' : JSON.stringify({ entries: files.map(f => '/assets/'+f), reason: null }));
    if (fault === 'capture-failed') writeFileSync(join(dir, 'previous.json'), JSON.stringify({ entries: [], reason: 'capture-failed' }));
    writeFileSync(join(dir, 'requests.jsonl'), '');
    writeFileSync(join(dir, 'summary.md'), '');
    const result = run('scripts/check-spa-live.mjs', ROOT, {
      SMOKE_HOSTS: 'https://apex.test https://app.test', SMOKE_RETRIES: fault === 'many-retry' ? '3' : fault === 'retry' ? '2' : '1', SMOKE_RETRY_MS: fault === 'retry' ? '7' : '1',
      SMOKE_TIMEOUT_MS: '100', SKIP_LIVE_SMOKE: '0', SMOKE_HEALTH_DETAIL_TOKEN: 'd9191-fixture-release-token', SMOKE_BUILD_DIR: dir, SMOKE_PREVIOUS_BUILD: join(dir, 'previous.json'),
      SMOKE_CURRENT_BUILD: artifact || ['current-input', 'missing-current'].includes(fault) ? join(dir, fault === 'missing-current' ? 'missing.json' : 'current.json') : '',
      SMOKE_API_PROBE: '', SMOKE_API_PROBE_LIMITED: '', SMOKE_CONNECTORS_STRICT: '',
      GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
      REQUEST_LOG: join(dir, 'requests.jsonl'), FAULT: fault, STALE_SHELL: stale ? '1' : '',
      ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v === 'BUILD_DIR' ? dir : v])),
    }, ['--import', pathToFileURL(join(dir, 'fake.mjs')).href]);
    return { ...result, summary: readFileSync(join(dir, 'summary.md'), 'utf8'), requests: readFileSync(join(dir, 'requests.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('#3590: the CLI probes both generations on both hosts, deduplicates leaves and includes /hq', () => {
  const result = smoke();
  const checked = result.requests.filter(([,p]) => p.startsWith('/assets/') || p==='/hq');
  const files = ['/hq','/assets/style.css','/assets/index-current.js','/assets/lazy-current.js','/assets/lazy-current.css','/assets/shared.js','/assets/index-previous.js','/assets/lazy-previous.js','/assets/lazy-previous.css'];
  assert.deepEqual({ status: result.status, checked }, { status: 0, checked: ['https://apex.test','https://app.test'].flatMap(host => files.map(p => [host,p])) });
  assert.equal((result.stdout.match(/1 entry chunk\(s\), 3 lazy JS\/CSS file\(s\), 0 failure\(s\)/g) || []).length, 4);
  assert.equal((result.summary.match(/1 entry chunk\(s\), 3 lazy JS\/CSS file\(s\), 0 failure\(s\)/g) || []).length, 4);
});

test('#3590: a missing JS on only the second host, wrong CSS MIME, lost old entry and missing map fail', () => {
  for (const [fault, needle] of [['missing','https://app.test/assets/lazy-current.js'], ['css-mime','/assets/lazy-previous.css'],
    ['previous-entry','/assets/index-previous.js'], ['entry-mime','unexpected Content-Type'], ['map','Missing __vite__mapDeps'], ['timeout','/assets/lazy-current.js']]) {
    const result = smoke(fault);
    assert.deepEqual({ status: result.status, named: result.stderr.includes(needle) }, { status: 1, named: true });
  }
});

test('D9168 (#9168): a hashed file the shell references without immutable fails the live smoke, naming it', () => {
  // Mutation checked: cacheControl no longer passed to assetProblem in check-spa-live.mjs → this smoke passes.
  const result = smoke('mutable-cache');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\/assets\/style\.css — Cache-Control "public, max-age=0, must-revalidate" is not immutable \(D9168\)/);
});

test('#3590: a stale live shell cannot hide the just-built entry', () => {
  const result = smoke('missing', true, false, false, false, true);
  assert.deepEqual({ status: result.status, current: result.requests.some(([host,p]) => host==='https://app.test' && p==='/assets/lazy-current.js') }, { status: 1, current: true });
});

test('#3590: a nested dependency map in the built generation is checked too', () => {
  const result = smoke('', false, false, false, true);
  assert.deepEqual({ status: result.status, leaves: result.requests.filter(([,p]) => p==='/assets/nested-leaf.js') },
    { status: 0, leaves: [['https://apex.test','/assets/nested-leaf.js'],['https://app.test','/assets/nested-leaf.js']] });
});

test('D9166: a shell route without the shell CSP, or with inline code it does not hash, fails the live smoke', () => {
  // Mutation checked: the shellCspProblems call removed from checkRoute → both runs pass.
  for (const [fault, needle] of [['no-csp', /missing security header content-security-policy\b(?!-)/], ['shell-csp', /inline <script> 'sha256-[^']+' has no hash/]]) {
    const result = smoke(fault);
    assert.equal(result.status, 1, fault);
    assert.match(result.stderr, needle, fault);
    assert.match(result.stderr, /A SPA shell response is missing a security header/, `${fault}: the run prints the headers hint`);
  }
});

test('D9166-p2: Cloudflare\'s JavaScript Detections script on every shell passes the live smoke; a lookalike still fails', () => {
  const edge = smoke('cf-jsd');
  assert.equal(edge.status, 0, edge.stderr);
  assert.doesNotMatch(edge.stdout + edge.stderr, /has no hash/);
  const lookalike = smoke('cf-jsd-lookalike');
  assert.equal(lookalike.status, 1, 'a script loading anything but jsd/main.js is not skipped');
  assert.match(lookalike.stderr, /inline <script> 'sha256-[^']+' has no hash/);
});

test('D4582: a /login that carries the homepage head, or is indexable, fails the live smoke', () => {
  const result = smoke('login-home');
  assert.equal(result.status, 1);
  for (const want of [/\/login x-robots-tag is "\(none\)"/, /\/login canonical is "https:\/\/axal\.vc\/", not its own address/, /\/login title is "From idea to funded company/]) {
    assert.match(result.stderr, want);
  }
});

test('#3590: all failed lazy files are fetched but only the first five per build/host are printed', () => {
  const result = smoke('many');
  assert.deepEqual({ status: result.status, requested: result.requests.filter(([,p]) => p.startsWith('/assets/missing-')).length,
    printed: (result.stderr.match(/\[spa-live\] FAIL  current build /g) || []).length }, { status: 1, requested: 60, printed: 10 });
});

test('#3590: widespread missing leaves are attempted in waves before retries', () => {
  const result = smoke('many-retry');
  const requested = result.requests.filter(([,p]) => p.startsWith('/assets/missing-'));
  const wave = Array.from({length:30}, (_,i) => '/assets/missing-'+i+'.js');
  assert.deepEqual({ status: result.status, requested }, { status: 1,
    requested: ['https://apex.test','https://app.test'].flatMap(host => [...wave,...wave,...wave].map(p => [host,p])) });
});

test('#3590: unreadable manifests fail without suppressing existing live probes', () => {
  for (const fault of ['', 'capture-failed', 'current-input', 'missing-current']) {
    const result = smoke(fault, false, fault === '');
    // D10206: /api/health-detail needs the release token, which is never sent to these fixture hosts.
    assert.deepEqual({ status: result.status,
      probes: result.requests.filter(([,p]) => ['/hq', '/api/health', '/api/health-detail', '/api/__smoke/rate-limited', '/api/auth/google/config'].includes(p)),
      liveGraph: result.requests.filter(([,p]) => p==='/assets/lazy-current.js').length,
      reported: result.stderr.includes('input is unreadable'),
    }, { status: 1,
      probes: ['https://apex.test','https://app.test'].flatMap(host => ['/api/health', '/api/__smoke/rate-limited', '/api/auth/google/config', '/hq'].map(p => [host,p])),
      liveGraph: 2, reported: true });
  }
});

test('#3590: transient entry and lazy-leaf misses recover within the retry budget', () => {
  const result = smoke('retry');
  assert.deepEqual({ status: result.status,
    attempts: result.requests.filter(([,p]) => ['/assets/index-current.js','/assets/lazy-current.js'].includes(p)).length,
    backoffs: result.requests.filter(([host,p]) => host === 'sleep' && p === '7').length,
  }, { status: 0, attempts: 8, backoffs: 4 });
});

test('#3590: a cache miss reports unavailable coverage instead of a previous-build pass', () => {
  const result = smoke('', false, false, true);
  assert.deepEqual({ status: result.status, warning: result.summary.includes('Previous build not verified'),
    claimed: result.stdout.includes('previous build:'), oldRequested: result.requests.some(([,p]) => p==='/assets/index-previous.js') },
  { status: 0, warning: true, claimed: false, oldRequested: false });
});

// D10488 (#10488): the scheduled smoke on the default hosts sets SMOKE_REQUIRE_PREVIOUS=1. An unchecked previous
// build is then NOT RUN and the run INCOMPLETE (exit 3), never green; the deploy's jobs do not set it.
test('#10488: with SMOKE_REQUIRE_PREVIOUS a cache miss or a failed capture ends incomplete, not green', () => {
  // Mutations checked: the flag ignored (cache miss exits 0, green with the old bundle unchecked); the incomplete exit
  // folded into 1 (a host failure the rollback would read); the failed capture kept as a host-failure row.
  const required = { SMOKE_REQUIRE_PREVIOUS: '1' };
  const miss = smoke('', false, false, true, false, false, required);
  assert.deepEqual({ status: miss.status, notRun: /NOT RUN {2}Previous build check: cache-miss/.test(miss.stderr),
    incomplete: /INCOMPLETE: every live check that ran passed/.test(miss.stderr), summary: miss.summary.includes('Previous build check: NOT RUN'),
    green: miss.stdout.includes('All live route checks passed'), oldRequested: miss.requests.some(([,p]) => p === '/assets/index-previous.js') },
  { status: 3, notRun: true, incomplete: true, summary: true, green: false, oldRequested: false });
  const failed = smoke('capture-failed', false, false, false, false, false, required);
  assert.deepEqual({ status: failed.status, notRun: /NOT RUN {2}Previous build check: capture-failed/.test(failed.stderr),
    hostRow: failed.stderr.includes('Previous lazy-build input is unreadable') },
  { status: 3, notRun: true, hostRow: false });
  const unreadable = smoke('', false, true, false, false, false, required);
  assert.deepEqual([unreadable.status, /NOT RUN {2}Previous build check: unreadable-input/.test(unreadable.stderr)], [3, true]);
  // A host failure still wins: exit 1, which the rollback decision reads, with the NOT RUN line beside it.
  const broken = smoke('missing', false, false, true, false, false, required);
  assert.deepEqual([broken.status, /NOT RUN/.test(broken.stderr)], [1, true]);
  // A checked previous build is unaffected by the flag.
  assert.equal(smoke('', false, false, false, false, false, required).status, 0);
});

test('#10488: without the flag the same manifests exit as before', () => {
  // Mutation checked: the flag read as always on (the deploy smoke turns incomplete on a release cache miss).
  const miss = smoke('', false, false, true);
  assert.deepEqual([miss.status, /NOT RUN/.test(miss.stderr), miss.summary.includes('Previous build not verified')], [0, false, true]);
  const failed = smoke('capture-failed');
  assert.deepEqual([failed.status, failed.stderr.includes('Previous lazy-build input is unreadable')], [1, true]);
});

test('#10488: the deploy workflow never sets SMOKE_REQUIRE_PREVIOUS', () => {
  // Its spa-smoke and rollback jobs feed the rollback decision; a release cache miss stays a warning (DEPLOY.md §2.1).
  const deploy = readFileSync(join(ROOT, '.github/workflows/cloudflare-worker-deploy.yml'), 'utf8');
  assert.doesNotMatch(deploy, /SMOKE_REQUIRE_PREVIOUS/);
});

test('#3590: deploy verification cannot gate publishing or skip sibling jobs; the schedule stays', () => {
  const source = readFileSync(join(ROOT,'.github/workflows/cloudflare-worker-deploy.yml'),'utf8');
  const deploy = source.split('\n  spa-smoke:')[0];
  const job = source.split('\n  spa-smoke:')[1].split('\n  schema-drift:')[0];
  const schedule = readFileSync(join(ROOT,'.github/workflows/post-deploy-smoke.yml'),'utf8');
  const restore = deploy.indexOf('uses: actions/cache/restore@');
  const capture = deploy.indexOf('run: node scripts/capture-spa-previous.mjs');
  const build = deploy.indexOf('run: npm run build -- --seed-restored-tree');
  const current = deploy.indexOf('run: node scripts/capture-spa-previous.mjs', capture+1);
  // The deploy job's own transfer: admission may keep an artifact too (#10490).
  const transfer = deploy.indexOf('uses: actions/upload-artifact@', deploy.indexOf('\n  deploy:\n'));
  const publish = deploy.indexOf('npx --no-install wrangler deploy --config');
  const save = deploy.indexOf('uses: actions/cache/save@');
  const live = job.indexOf('run: node scripts/check-spa-live.mjs');
  const stepAt = (text,at) => text.slice(text.lastIndexOf('      - name:',at),at);
  const step = stepAt(job,live);
  assert.deepEqual({ order: restore>=0 && restore<capture && capture<build && build<current && current<transfer && transfer<publish && publish<save,
    noPrePublishSmoke: !deploy.includes('run: node scripts/check-spa-live.mjs'),
    independent: /needs: deploy/.test(job) && /schema-drift:[\s\S]*?needs: deploy/.test(source) && /branches:[\s\S]*?needs: deploy/.test(source),
    captureSoft: /continue-on-error: true/.test(stepAt(deploy,capture)) && /continue-on-error: true/.test(stepAt(deploy,current)),
    currentInput: /SMOKE_CACHE_RESTORED: 'built'/.test(stepAt(deploy,current)),
    transferSoft: /continue-on-error: true/.test(stepAt(deploy,transfer)) && /spa-smoke-current.json[\s\S]*spa-smoke-previous.json/.test(deploy.slice(transfer,publish)),
    exactRun: /name: spa-smoke-inputs\n/.test(deploy) && /name: spa-smoke-inputs\n/.test(job) && /overwrite: true/.test(deploy.slice(transfer,publish)),
    download: /uses: actions\/download-artifact@[a-f0-9]{40}/.test(job) && /continue-on-error: true/.test(stepAt(job,job.indexOf('uses: actions/download-artifact@'))),
    bothHosts: /SMOKE_HOSTS: 'https:\/\/axal.vc https:\/\/app.axal.vc'/.test(step),
    current: /SMOKE_CURRENT_BUILD: \$\{\{ runner.temp \}\}\/spa-smoke\/spa-smoke-current.json/.test(step),
    previous: /SMOKE_PREVIOUS_BUILD: \$\{\{ runner.temp \}\}\/spa-smoke\/spa-smoke-previous.json/.test(step),
    noSoftFailure: !/continue-on-error/.test(step),
    schedule: /cron: '0 \*\/6 \* \* \*'/.test(schedule), scheduledCache: /restore-keys: \|\s*spa-assets-/.test(schedule),
    generation: /capture-spa-previous.mjs "\$RUNNER_TEMP\/spa-smoke-previous.json" --previous-generation/.test(schedule),
    captureInput: /SMOKE_CACHE_RESTORED: \$\{\{ steps.retention.outputs.cache-matched-key \}\}/.test(deploy),
    scheduledInput: /SMOKE_CACHE_RESTORED: \$\{\{ steps.retention.outputs.cache-matched-key \}\}/.test(schedule),
    scheduledSoftCapture: /Capture the retained previous lazy entry\n        continue-on-error: true/.test(schedule),
    scheduledManifest: /SMOKE_PREVIOUS_BUILD:.*format\('\{0\}\/spa-smoke-previous.json', runner.temp\)/.test(schedule),
    scheduledRun: /run: node scripts\/check-spa-live.mjs/.test(schedule),
    scheduledCurrent: /SMOKE_BUILD_DIR:.*steps.retention.outputs.cache-matched-key != '' && 'docs' \|\| '' \}\}/.test(schedule),
    customHosts: ['SMOKE_BUILD_DIR:', 'SMOKE_PREVIOUS_BUILD:'].every(key => (schedule.split('\n').find(line => line.includes(key)) || '').includes("github.event.inputs.hosts == '' || github.event.inputs.hosts == 'https://axal.vc https://app.axal.vc'")),
  }, { order:true,noPrePublishSmoke:true,independent:true,captureSoft:true,currentInput:true,transferSoft:true,exactRun:true,download:true,
    bothHosts:true,current:true,previous:true,noSoftFailure:true,schedule:true,scheduledCache:true,generation:true,
    captureInput:true,scheduledInput:true,scheduledSoftCapture:true,scheduledManifest:true,scheduledRun:true,scheduledCurrent:true,customHosts:true });
});

// D10272, D10273, D10274 (#10272-#10274): the production pair's own names, because the apex leniency and the
// apex routing text both key on `//axal.vc`; the fake fetch answers any host. Every version probe serves this sha.
const PROD = { SMOKE_HOSTS: 'https://axal.vc https://app.axal.vc', SMOKE_EXPECT_SHA: 'a'.repeat(40) };

test('D10272: entry identity: only a member of the current manifest passes, file names only', () => {
  assert.equal(entryIdentityProblem(['/assets/index-new.js'], ['/assets/index-new.js', '/assets/nested.js']), null);
  assert.equal(entryIdentityProblem(['/assets/index-old.js'], []), null, 'no manifest: the caller warns instead');
  assert.equal(entryIdentityProblem(['/assets/index-old.js'], ['/assets/index-new.js']),
    'HTML loads entry index-old.js, not the build just shipped (expected index-new.js)');
  const many = Array.from({ length: 7 }, (_, i) => `/assets/e${i}.js`);
  assert.match(entryIdentityProblem(['/assets/x.js'], many), /expected e0\.js, e1\.js, e2\.js, e3\.js, e4\.js, and 2 more\)$/);
});

test('D10272: a host whose fresh HTML loads the previous entry fails, though the Worker serves the expected sha', () => {
  // Both the deploy's transferred manifest and the schedule's restored build directory carry the current entry.
  for (const artifact of [true, false]) {
    const result = smoke('stale-app', false, false, false, false, artifact, PROD);
    assert.equal(result.status, 1, `artifact=${artifact}`);
    assert.match(result.stderr, /FAIL {2}https:\/\/app\.axal\.vc\/ — HTML loads entry index-previous\.js, not the build just shipped \(expected index-current\.js\)/);
    assert.match(result.stderr, /FAIL {2}https:\/\/app\.axal\.vc\/hq — HTML loads entry index-previous\.js/);
    assert.doesNotMatch(result.stderr, /https:\/\/axal\.vc\/\S* — HTML loads entry/, 'the apex serves the current entry');
    assert.match(result.stdout, /PASS {2}https:\/\/app\.axal\.vc\/api\/public\/version \(serves aaaaaaaaaaaa: the deployed sha\)/);
    assert.match(result.stdout, /PASS {2}https:\/\/app\.axal\.vc previous build: 1 entry chunk/, 'the previous entry still resolves: the walk is unchanged');
  }
});

test('D10272: controls: the current entry passes, a lost previous entry still fails, and no manifest only warns', () => {
  const current = smoke('', false, false, false, false, true, PROD);
  assert.equal(current.status, 0, current.stderr);
  assert.doesNotMatch(current.stderr, /Entry identity not checked/);
  const lost = smoke('previous-entry', false, false, false, false, true, PROD);
  assert.equal(lost.status, 1);
  assert.match(lost.stderr, /FAIL {2}previous build https:\/\/app\.axal\.vc\/assets\/index-previous\.js — HTTP 404/);
  const manual = smoke('stale-app', false, false, false, false, false, { ...PROD, SMOKE_BUILD_DIR: '', SMOKE_CURRENT_BUILD: '' });
  assert.equal(manual.status, 0, manual.stderr);
  assert.equal((manual.stderr.match(/WARN {2}Entry identity not checked: no current build manifest/g) || []).length, 1);
});

test('D10273: a blank document on the apex root fails the shell contract, naming the mount node', () => {
  const result = smoke('blank-apex', false, false, false, false, true, PROD);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FAIL {2}https:\/\/axal\.vc\/ — missing `<div id="root">` mount node; missing hashed `\/assets\/\*\.js` module script/);
  const healthy = smoke('', false, false, false, false, true, PROD);
  assert.match(healthy.stdout, /PASS {2}https:\/\/axal\.vc\/ \(SPA shell \+ security headers\)/, 'the apex root is a shell route');
});

test('D10273: a lazy chunk that answers 200 with no bytes fails, naming the URL; a 404 keeps its message', () => {
  for (const fault of ['empty-leaf', 'empty-leaf-zero', 'empty-leaf-gzip']) {
    const result = smoke(fault);
    assert.equal(result.status, 1, fault);
    assert.match(result.stderr, /FAIL {2}current build https:\/\/apex\.test\/assets\/lazy-current\.js — empty body/, fault);
  }
  const missing = smoke('missing');
  assert.match(missing.stderr, /FAIL {2}current build https:\/\/app\.test\/assets\/lazy-current\.js — HTTP 404 \(expected 200\)/);
});

test('D10273: a body length is taken from an uncompressed positive Content-Length only', () => {
  assert.equal(declaredLength('1234', null), 1234);
  assert.equal(declaredLength('1234', 'identity'), 1234);
  for (const [length, encoding] of [[null, null], ['0', null], ['', null], ['12a', null], ['-4', null], ['20', 'gzip'], ['20', 'br']]) {
    assert.equal(declaredLength(length, encoding), null, `${length}/${encoding}`);
  }
  assert.equal(assetProblem({ status: 200, ctype: 'text/javascript', cacheControl: 'immutable', size: 0 }, '/assets/a.js'), 'empty body');
  assert.equal(assetProblem({ status: 200, ctype: 'text/javascript', cacheControl: 'immutable', size: 1 }, '/assets/a.js'), null);
  assert.equal(assetProblem({ status: 200, ctype: 'text/javascript', cacheControl: 'immutable' }, '/assets/a.js'), null, 'unmeasured');
});

test('D10274: a Worker that answers JSON 503 passes routing and fails availability, with no routing help', () => {
  const result = smoke('health-503', false, false, false, false, true, PROD);
  assert.equal(result.status, 1);
  for (const host of ['axal.vc', 'app.axal.vc']) {
    assert.match(result.stdout, new RegExp(`PASS {2}https://${host.replace('.', '\\.')}/api/health \\(API reaches Worker, limiter EXEMPT\\)`));
    assert.match(result.stderr, new RegExp(`FAIL {2}https://${host.replace('.', '\\.')}/api/health — Worker reached, health not ok: HTTP 503`));
  }
  assert.doesNotMatch(result.stderr, /returned HTML instead of a Worker JSON response/);
  // The rollback decision reads FAIL rows that name a live URL (releaseRollback.smokeRows): this one does.
  assert.ok(smokeRows(result.stderr).includes('https://axal.vc/api/health — Worker reached, health not ok: HTTP 503'));
});

test('D10274: controls: an HTML 503 still fails routing; another probe path is routing only and says so', () => {
  const html = smoke('health-html-503', false, false, false, false, true, PROD);
  assert.equal(html.status, 1);
  assert.match(html.stderr, /FAIL {2}https:\/\/axal\.vc\/api\/health — apex \/api\/\* answered with HTML \(HTTP 503/);
  assert.match(html.stderr, /returned HTML instead of a Worker JSON response/);
  assert.doesNotMatch(html.stderr, /health not ok/);
  const other = smoke('health-503', false, false, false, false, true, { ...PROD, SMOKE_API_PROBE: '/api/other-probe' });
  assert.equal(other.status, 0, other.stderr);
  assert.match(other.stdout, /PASS {2}https:\/\/axal\.vc\/api\/other-probe \(API reaches Worker, limiter EXEMPT; routing only, availability not checked on \/api\/other-probe\)/);
});

test('D10274: a Google config that is JSON but not an object fails without echoing it; {} keeps the field message', () => {
  for (const [fault, raw] of [['google-false', 'false'], ['google-zero', '0'], ['google-string', '"x"'], ['google-null', 'null']]) {
    const result = smoke(fault, false, false, false, false, true, PROD);
    assert.equal(result.status, 1, fault);
    assert.match(result.stderr, /FAIL {2}https:\/\/axal\.vc\/api\/auth\/google\/config — body is not a JSON object/, fault);
    assert.doesNotMatch(result.stderr, /request failed/, `${fault}: refused, not crashed`);
    assert.ok(!result.stderr.includes(raw === '"x"' ? raw : `"${raw}"`), `${fault}: the body is not echoed`);
  }
  const empty = smoke('google-empty-object', false, false, false, false, true, PROD);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /google\/config — `configured` is not a boolean; `popup` is not a boolean; `client_id` is handed out while `popup` is off/);
});
