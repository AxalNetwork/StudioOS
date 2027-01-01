// #10629 (D10629 part 2): the Worker's list of required onboarding answers is held to the three wizard pages, so a
// question added to a page and not to the checklist fails here. The client module names real routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { companyProblems } from '../src/pages/OnboardingFounderPage.jsx';

const src = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const list = src('cloudflare-worker/src/services/onboardingDrafts.ts');
const block = (flow) => list.slice(list.indexOf(`  ${flow}: [`), list.indexOf('  ],', list.indexOf(`  ${flow}: [`)));
const listed = (flow) => [...block(flow).matchAll(/\{ key: '(\w+)'/g)].map((m) => m[1]);
/** Every `v.<answer>` a wizard step's own check refuses to go on without. */
const demanded = (page) => {
  const keys = new Set();
  for (const m of src(page).matchAll(/(?:validate: ?\(?v\)? ?=> ?)([\s\S]*?)(?=\n {6}(?:render|skip|\/\/)|\} : \{\}\),)/g)) {
    for (const k of m[1].matchAll(/!v\.(\w+)/g)) keys.add(k[1]);
    for (const k of m[1].matchAll(/Array\.isArray\(v\.(\w+)\)/g)) keys.add(k[1]);
  }
  return [...keys];
};

for (const [flow, page] of [['founder', 'OnboardingFounderPage'], ['investor', 'OnboardingInvestorPage'], ['partner', 'OnboardingPartnerPage']]) {
  test(`${flow}: the checklist asks for exactly what the wizard asks for`, () => {
    // The founder's company step lists its problems instead of refusing with one sentence (part 3).
    const wanted = [...demanded(`frontend/src/pages/${page}.jsx`), ...(flow === 'founder' ? companyProblems({}).map((p) => p.field) : [])];
    assert.ok(wanted.length >= 2, `read the page's checks: ${wanted}`);
    assert.deepEqual([...listed(flow)].sort(), [...wanted].sort());
  });
}

test('the client reads the two routes this part serves', () => {
  const client = src('frontend/src/lib/api/onboardingSetup.js');
  assert.match(client, /`\/onboarding\/setup\$\{query/);
  assert.match(src('frontend/src/lib/api.js'), /`\/onboarding\/progress\?flow=\$\{encodeURIComponent\(flow\)\}`/);
});
