// D10620: the pilot's edge and incident readiness record holds, and its checker refuses a claim with no proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { DATA, PAGE, problems, render } from './edgeIncidentReadiness.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const load = () => JSON.parse(readFileSync(join(root, DATA), 'utf8'));
const withChange = (change) => { const d = load(); change(d); return problems(d, root); };

test('D10620: the record holds, and the page shows what it says', () => {
  assert.deepEqual(problems(load(), root), []);
  const page = readFileSync(join(root, PAGE), 'utf8');
  assert.equal(render(page, load()), page, 'run node scripts/edge-incident-readiness.mjs --write');
});

test('D10620: a pass needs a test case that exists; held and unverified name what they wait on', () => {
  assert.match(withChange((d) => { d.surfaces[0].checks[0].proof = []; }).join(), /passes with no proof/);
  assert.match(withChange((d) => { d.surfaces[0].checks[0].proof[0].case = 'no such case'; }).join(), /has no case/);
  assert.match(withChange((d) => { d.surfaces[0].checks[0].proof[0].file = 'cloudflare-worker/test/absent.test.ts'; }).join(), /does not exist/);
  assert.match(withChange((d) => { d.surfaces[0].checks.at(-1).waits_on = ' '; }).join(), /waits on/);
  assert.match(withChange((d) => { d.surfaces[0].checks[0].state = 'secure'; }).join(), /unknown state/);
});

test('D10620: no surface, event, field or decider can be dropped or left blank', () => {
  assert.match(withChange((d) => { d.surfaces.pop(); }).join(), /^surfaces: expected/);
  assert.match(withChange((d) => { d.rehearsal.events.pop(); }).join(), /^rehearsal events: expected/);
  assert.match(withChange((d) => { d.surfaces[2].privacy_limit = ''; }).join(), /public_intake: privacy_limit is blank/);
  assert.match(withChange((d) => { delete d.rehearsal.events[0].decides.authorize_recovery; }).join(), /nobody decides authorize_recovery/);
  assert.match(withChange((d) => { d.recheck_by = d.read_on; }).join(), /later recheck_by/);
  assert.match(withChange((d) => { d.identities[1].credential = d.identities[0].credential; }).join(), /same credential/);
});

test('D10620: a dashboard setting stays unverified until someone is named, and a half sign-off is refused', () => {
  assert.match(withChange((d) => { d.edge_features[0].in_use = 'on'; }).join(), /seen_by/);
  assert.deepEqual(withChange((d) => { Object.assign(d.edge_features[0], { in_use: 'on', seen_by: 'Owner, 2027-01-02' }); }), []);
  assert.match(withChange((d) => { d.sign_off.decision = 'continue'; }).join(), /complete or empty/);
});

test('D10620: the record refuses anything that looks private', () => {
  for (const [value, what] of [['ops' + '@example.test', 'an email address'], ['192.0.2' + '.7', 'an IP address'], ['ab12'.repeat(8), 'an account id or key'], ['ghp' + '_synthetic0', 'a token']]) {
    assert.ok(withChange((d) => { d.surfaces[0].owner = `Security lead ${value}`; }).includes(`the record holds ${what}`), what);
  }
});
