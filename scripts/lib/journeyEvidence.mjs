/**
 * D10667 (#10667): the rules of the journey evidence record. What counts as shown, what does not, and the
 * recommendation that follows. Pure: it reads no file, runs nothing and reaches no host. `scripts/journey-evidence.mjs`
 * gathers the runs and the versions and passes them in.
 */
export const JOURNEYS = ['investor-shortlist', 'competitor-comparison', 'readiness-checklist', 'market-sizing', 'runway',
  'interview-themes', 'technology-review', 'sales-next-actions', 'board-pack', 'diligence-memo'];
export const CASES = ['expected', 'missing', 'withdrawn'];
export const BROWSER = ['desktop', 'phone', 'keyboard'];
export const HOSTS = ['axal.vc', 'app.axal.vc'];
const JOURNEY_TEXT = ['title', 'role', 'result', 'decision', 'side_effects', 'cost'];
const TIERS = { local: 27, preview: 2, human: 1 };

/** Worst first: a case is as good as the worst of its tests. `part` is every named test passing with a gap still open. */
const WORST = ['failed', 'cancelled', 'skipped', 'unauthorised', 'wrong tier', 'stale', 'missing', 'part', 'pass'];

const testsOf = (index) => [
  ...index.journeys.flatMap((j) => [...CASES.map((c) => j.cases?.[c]), ...BROWSER.map((b) => j.browser?.[b])]),
  ...index.isolation,
].flatMap((x) => x?.tests ?? []);
/** The test files the index names, once each. */
export const filesOf = (index) => [...new Set(testsOf(index).map((t) => t.file))].sort();

/** Every way the index itself is wrong; empty when it is sound. */
export function indexProblems(index) {
  const out = [];
  const ids = index.journeys.map((j) => j.id);
  if (ids.join() !== JOURNEYS.join()) out.push(`the journeys are not the ten of #10667, in order: ${ids.join(', ')}`);
  const cell = (where, c) => {
    if (!c) return out.push(`${where}: no entry`);
    if (!c.tests?.length && !c.gap) out.push(`${where}: names no test and no gap`);
    for (const t of c.tests ?? []) if (!t.file || !t.title) out.push(`${where}: a test needs a file and a title`);
    return undefined;
  };
  for (const j of index.journeys) {
    for (const k of JOURNEY_TEXT) if (!j[k]) out.push(`${j.id}: no ${k}`);
    for (const c of CASES) cell(`${j.id} ${c}`, j.cases?.[c]);
    for (const b of BROWSER) cell(`${j.id} ${b}`, j.browser?.[b]);
    if (!Array.isArray(j.defects)) out.push(`${j.id}: defects must be a list, empty when there are none`);
  }
  const want = Array.from({ length: 30 }, (_, i) => `T${String(i + 1).padStart(2, '0')}`);
  if (index.isolation.map((t) => t.id).join() !== want.join()) out.push('the isolation cases are not T01 to T30, in order');
  for (const t of index.isolation) cell(t.id, t);
  for (const [tier, n] of Object.entries(TIERS)) {
    const got = index.isolation.filter((t) => t.tier === tier).length;
    if (got !== n) out.push(`${got} ${tier} cases, not ${n}`);
  }
  return out;
}

/** The runs a named test matches. A title is matched whole, or by its start when it ends in `…`. */
const matches = (t, run) => run.file === t.file
  && (t.title.endsWith('…') ? run.title.startsWith(t.title.slice(0, -1)) : run.title === t.title);

/** What one run is worth for a case of this tier on this candidate. */
function runStatus(run, tier, candidate) {
  if (run.tier !== tier) return 'wrong tier';
  if (tier !== 'local' && !run.authorisation) return 'unauthorised';
  if (!candidate.product || run.product !== candidate.product) return 'stale';
  if (run.result === 'passed') return 'pass';
  return ['failed', 'cancelled', 'skipped'].includes(run.result) ? run.result : 'missing';
}

/**
 * One case's status from the runs. For each named test the newest run on this candidate decides, so a later failure is
 * never hidden by an earlier pass. A run on other code, of another tier, or one that did not finish is never a pass.
 */
export function judge(cell, runs, candidate, tier = 'local') {
  if (!cell?.tests?.length) return { status: 'none', gap: cell?.gap ?? null, runs: [] };
  const used = [];
  let worst = 'pass';
  for (const t of cell.tests) {
    const all = runs.filter((r) => matches(t, r)).map((r) => ({ ...r, status: runStatus(r, tier, candidate) }));
    const titles = new Set(all.map((r) => r.title));
    const here = all.filter((r) => !['stale', 'wrong tier', 'unauthorised'].includes(r.status));
    const latest = (here.length ? here : all).sort((a, b) => (a.finished_at < b.finished_at ? 1 : -1) || b.attempt - a.attempt)[0];
    // A shortened title that fits two tests proves neither.
    const status = !latest || titles.size > 1 ? 'missing' : latest.status;
    used.push({ file: t.file, title: latest?.title ?? t.title, status, attempt: latest?.attempt ?? null, commit: latest?.commit ?? null,
      event: latest?.event ?? null, environment: latest?.environment ?? null, finished_at: latest?.finished_at ?? null });
    if (WORST.indexOf(status) < WORST.indexOf(worst)) worst = status;
  }
  return { status: worst === 'pass' && cell.gap ? 'part' : worst, gap: cell.gap ?? null, runs: used };
}

/** The whole record. `served` is one entry per host: `{ host, sha, version_id, product }` or `{ host, error }`. */
export function buildRecord({ index, runs, candidate, served = [], migrations = null, at }) {
  const problems = indexProblems(index);
  if (problems.length) throw new Error(`the journey index is not sound:\n- ${problems.join('\n- ')}`);
  const journeys = index.journeys.map((j) => {
    const cases = Object.fromEntries(CASES.map((c) => [c, judge(j.cases[c], runs, candidate)]));
    const browser = Object.fromEntries(BROWSER.map((b) => [b, judge(j.browser[b], runs, candidate)]));
    const shown = [...Object.values(cases), ...Object.values(browser)].every((c) => c.status === 'pass') && !j.defects.length && !j.waits_on.length;
    return { ...Object.fromEntries(['id', ...JOURNEY_TEXT, 'waits_on', 'defects'].map((k) => [k, j[k]])), cases, browser, qualified: shown };
  });
  const isolation = index.isolation.map((t) => ({ id: t.id, title: t.title, tier: t.tier, issues: t.issues, ...judge(t, runs, candidate, t.tier) }));
  const record = { issue: 10667, at, candidate, served, migrations, browsers: index.browsers, journeys, isolation, release: index.release };
  return { ...record, recommendation: recommend(record) };
}

/** Continue, hold or revert, with every reason. A recommendation only: nothing reads it to act. */
export function recommend({ candidate, served, browsers, journeys, isolation, release }) {
  const reasons = [];
  const cells = [...journeys.flatMap((j) => [...Object.entries(j.cases), ...Object.entries(j.browser)].map(([k, c]) => [`${j.id} ${k}`, c])),
    ...isolation.map((t) => [t.id, t])];
  const failed = cells.filter(([, c]) => c.status === 'failed').map(([k]) => k);
  if (failed.length) reasons.push(`Failed: ${failed.join(', ')}.`);
  const open = journeys.filter((j) => !j.qualified);
  if (open.length) reasons.push(`${open.length} of ${journeys.length} journeys are not fully shown.`);
  const iso = isolation.filter((t) => t.status !== 'pass');
  if (iso.length) reasons.push(`${iso.length} of ${isolation.length} isolation cases are not fully shown.`);
  const defects = journeys.flatMap((j) => j.defects);
  if (defects.length) reasons.push(`${defects.length} unresolved ${defects.length === 1 ? 'defect' : 'defects'}.`);
  const untested = Object.entries(browsers).filter(([, covered]) => !covered).map(([b]) => b);
  if (untested.length) reasons.push(`Not tested in ${untested.join(' or ')}.`);
  const read = HOSTS.map((h) => served.find((s) => s.host === h));
  if (read.some((s) => !s?.sha)) reasons.push('The version on at least one host was not read.');
  else if (new Set(read.map((s) => s.version_id)).size > 1) reasons.push('The two hosts serve different versions.');
  if (!candidate.product) reasons.push('The candidate is not a clean, committed build.');
  if (!release.recovery.evidence) reasons.push('No recovery evidence for this candidate.');
  if (release.approvals.length) reasons.push(`${release.approvals.length} approvals are outstanding.`);
  if (!release.rollback_owner) reasons.push('No rollback owner is named.');
  // Taking a version back only makes sense for one that people are being served.
  const live = !!candidate.product && read.some((s) => s?.product && s.product === candidate.product);
  return { choice: failed.length && live ? 'revert' : reasons.length ? 'hold' : 'continue', reasons, executed: false };
}

const WORDS = { pass: 'Pass', part: 'Part', none: 'No test', failed: 'FAILED', cancelled: 'Cancelled', skipped: 'Skipped', stale: 'Stale',
  missing: 'Did not run', 'wrong tier': 'Wrong tier', unauthorised: 'Not authorised' };
const short = (sha) => (sha ? `\`${sha.slice(0, 10)}\`` : 'not read');
const cellText = (s) => String(s).replaceAll('|', '\\|').replaceAll('\n', ' ');
const issues = (list) => (list.length ? list.map((n) => `#${n}`).join(', ') : 'nothing');

/** The record as Markdown, for a person deciding a release. */
export function renderRecord(r) {
  const { choice, reasons } = r.recommendation;
  const at = (c) => (c.runs.length ? [...new Set(c.runs.map((x) => `\`${x.file}\``))].join(', ') : 'none');
  const lines = [
    `**Recommendation: ${choice}.** This is advice. Nothing reads it to act, and the release and merge gates are unchanged.`, '',
    ...reasons.map((x) => `- ${x}`), '',
    '## Versions', '', '| | Commit | Worker version |', '| --- | --- | --- |',
    `| Candidate | ${short(r.candidate.commit)}${r.candidate.product ? '' : ' (uncommitted changes)'} | not deployed by this task |`,
    ...HOSTS.map((h) => { const s = r.served.find((x) => x.host === h); return `| ${h} | ${s?.sha ? `${short(s.sha)}, ${s.product === r.candidate.product ? 'the same product code as the candidate' : 'different product code'}` : cellText(s?.error ?? 'not read')} | ${s?.version_id ? `\`${s.version_id}\`` : 'not read'} |`; }), '',
    `- **Tests ran on:** ${short(r.candidate.tested)}, whose product code is ${r.candidate.product ? 'the candidate\'s' : 'not the candidate\'s'}.`,
    `- **Data compatibility:** ${r.migrations ? (r.migrations.added.length ? `the candidate adds ${r.migrations.added.length} migrations to what is served: ${r.migrations.added.map((m) => `\`${m}\``).join(', ')}` : `the candidate adds no migration to what is served (${r.migrations.total} files, the latest \`${r.migrations.latest}\`)`) : 'not compared'}. The production ledger was not read.`,
    `- **Recovery evidence:** ${r.release.recovery.evidence ?? r.release.recovery.gap}`,
    `- **Rollback owner:** ${r.release.rollback_owner ?? 'not named'}`,
    `- **Outstanding approvals:** ${r.release.approvals.length ? '' : 'none'}`, ...r.release.approvals.map((a) => `  - ${a}`), '',
    '## Journeys', '', '| Journey | Expected result | Missing input | Withdrawn permission | Desktop | Phone | Keyboard | Defects |', '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...r.journeys.map((j) => `| ${j.title} | ${[...CASES.map((c) => j.cases[c]), ...BROWSER.map((b) => j.browser[b])].map((c) => WORDS[c.status]).join(' | ')} | ${j.defects.length} |`), '',
    'Only "Pass" counts. "Part" means the tests passed and a named gap is still open.', '',
    `Browsers: ${Object.entries(r.browsers).map(([b, v]) => `${b} ${v ? 'run' : 'not run'}`).join(', ')}.`, '',
    ...r.journeys.flatMap((j) => [`### ${j.title}`, '',
      `- **Role:** ${j.role}`, `- **Result:** ${j.result}`, `- **Decision:** ${j.decision}`, `- **Side effects:** ${j.side_effects}`, `- **Cost:** ${j.cost}`,
      ...CASES.map((c) => `- **${{ expected: 'Expected result', missing: 'Missing input', withdrawn: 'Withdrawn permission' }[c]}:** ${WORDS[j.cases[c].status]}. ${at(j.cases[c])}${j.cases[c].gap ? `. ${j.cases[c].gap}` : ''}`),
      ...BROWSER.map((b) => `- **${b[0].toUpperCase()}${b.slice(1)}:** ${WORDS[j.browser[b].status]}. ${at(j.browser[b])}${j.browser[b].gap ? `. ${j.browser[b].gap}` : ''}`),
      `- **Waits on:** ${issues(j.waits_on)}`, `- **Unresolved defects:** ${j.defects.length ? j.defects.join(' ') : 'none found'}`, '']),
    '## Isolation cases', '', '| Case | Tier | Status | Still open | Evidence |', '| --- | --- | --- | --- | --- |',
    ...r.isolation.map((t) => `| ${t.id} ${cellText(t.title)} | ${t.tier} | ${WORDS[t.status]} | ${cellText(t.gap ?? '')} | ${at(t)} |`), '',
  ];
  return `${lines.join('\n').trimEnd()}\n`;
}
