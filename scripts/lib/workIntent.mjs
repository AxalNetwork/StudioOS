/**
 * D5580 part 2: the WorkIntent view derived from the #5617 claim ref, STATUS
 * claims and the claimant's open PRs (WorkItem fields it cannot fill are null),
 * the duplicate/stale/disappeared-PR/invalid-slot/expiry rules and the soft
 * proceed/coordinate/wait/serialize recommendation; tested in
 * `workIntent.test.mjs`.
 *
 * D5580 (#5580 part 2): the WorkIntent view and its soft proceed/coordinate/wait/serialize recommendation. Pure: the
 * CLI `../pr-overlap.mjs` reads GitHub and hands the rows in; `walkClaim` takes its commit reader handed in.
 *
 * A WorkIntent is DERIVED, never stored: it reads #5617's atomic claim ref (`refs/heads/claim/<issue>`, D5617), the
 * issue's STATUS comments and labels (AGENTS.md's fallback claim) and the claimant's open PRs. There is no second
 * claim store and no override store; #5618's fenced lease is joined by `leaseRead.mjs` (part 9), read-only.
 * Each intent carries a D5579 `WorkItem` projection; a WorkItem field the claim does not record is `null`.
 *
 * Predicted paths, first source that has any: the claim (v1 records none) → the linked open PRs' changed paths →
 * the holder's latest STATUS `files:` line → not recorded.
 *
 * Recommendation per intent against every other intent and every open PR no intent owns, highest wins:
 *   serialize   a critical path (part 1's CRITICAL, or an altering migration) or an exclusive resource: a shared
 *               migration file or stamp, a schema or contract path, or a release pointer
 *   wait        overlapping hunks, a shared dependency path (hub, manifest, API, baseline, generated) or an open
 *               dependency issue, or a live #5618 lease held by another slot (part 9)
 *   coordinate  a shared path with disjoint or unknown hunks, a predicted shared path, the same module, or a
 *               dependency whose state was not read
 *   proceed     none of these
 * Soft only: nothing here blocks, labels or merges.
 */
import { pathToFileURL } from 'node:url';
import { parseClaim } from './claims.mjs';
import { canonicalSlot } from './notificationRouting.mjs';
import { classify, escape } from './prOverlap.mjs';
import { criticalReason, DEPENDENCY_CLASSES } from './prRisk.mjs';

export const ACTIONS = ['proceed', 'coordinate', 'wait', 'serialize'];
export const STALE_BASE_HOURS = 72;
export const MAX_CLAIM_HOPS = 7;
export const STANDARD_SLOTS = 39;
/** The named admin slot (D8059): console configuration, never a build task. Its label is declared in labels.yml. */
export const ADMIN_SLOT = 'chatgptpro';
const SHA = /^[a-f0-9]{40}$/;
const HOUR = 3600000;
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const CLAIMED_STATES = ['state:in-progress', 'state:blocked', 'state:review'];
const SOURCE_RANK = { ref: 0, status: 1, label: 2 };
const rank = a => ACTIONS.indexOf(a);
const iso = ms => Number.isFinite(ms) ? new Date(ms).toISOString() : null;
const labelNames = issue => (issue?.labels ?? []).map(l => typeof l === 'string' ? l : l?.name).filter(n => typeof n === 'string');

/** Exclusive resources (serialize). A release pointer is the file that says what the next release is. */
export function exclusiveReason(path) {
  const c = classify(path);
  if (c === 'migration') return 'migration file';
  if (c === 'schema') return 'D1 schema';
  if (c === 'contract') return 'API contract';
  if (/^(?:CHANGELOG\.md|frontend\/src\/lib\/release\.js)$|^scripts\/release-[\w-]+\.mjs$/.test(path)) return 'release pointer';
  return null;
}

/** `S03`, `s39` or `slot:S03` → `S03`; the admin slot in any case → `chatgptpro`. Unknown is a slot past S39 with no `slot:SNN` label in the repository. */
export function checkSlot(raw, knownSlots = null) {
  const text = typeof raw === 'string' ? raw.trim().replace(/^slot:/i, '') : '';
  if (text.toLowerCase() === ADMIN_SLOT) return { ok: true, slot: ADMIN_SLOT };
  if (!/^s\d{2,3}$/i.test(text)) return { ok: false, reason: `slot "${String(raw ?? '').slice(0, 40)}" is not slot:SNN` };
  const slot = canonicalSlot(text);
  if (!slot) return { ok: false, reason: `slot "${text}" is not a slot` };
  if (Number(slot.slice(1)) <= STANDARD_SLOTS) return { ok: true, slot };
  if (!knownSlots) return { ok: true, slot, note: `slot ${slot} not verified: repository labels unreadable` };
  return knownSlots.has(slot) ? { ok: true, slot } : { ok: false, reason: `slot ${slot} is unknown: no slot:${slot} label` };
}

/** The STATUS block of AGENTS.md, or null. A template line (`IN_PROGRESS | BLOCKED`) is not a state. */
export function parseStatus(body) {
  if (typeof body !== 'string' || !/^\s*STATUS\s*$/m.test(body)) return null;
  const task = /^\s*task:\s*#(\d+)\s+slot:\s*(\S+)\s+agent:\s*(.+?)\s*$/m.exec(body);
  if (!task) return null;
  const pr = /^\s*pr:\s*(.*)$/m.exec(body)?.[1] ?? '';
  return {
    issue: Number(task[1]), slot: task[2], agent: task[3].slice(0, 200),
    state: /^\s*state:\s*([A-Z_]+)\s*$/m.exec(body)?.[1] ?? null,
    files: /^\s*files:\s*(.*)$/m.exec(body)?.[1] ?? null,
    pr: Number(/\/pull\/(\d+)\b/.exec(pr)?.[1] ?? /#(\d+)\b/.exec(pr)?.[1]) || null,
  };
}

/** Repository paths named on a STATUS `files:` line. Globs, absolute paths and `..` are not paths. */
export function filesFromStatus(text) {
  if (typeof text !== 'string') return [];
  const out = new Set();
  for (const raw of text.split(/[\s,;]+/)) {
    const t = raw.replace(/^[`'"(]+/, '').replace(/[`'"),.:]+$/, '');
    if (!t || t.includes('..') || !/^[\w.@+-][\w./@+-]*$/.test(t)) continue;
    if (!t.includes('/') && !/\.[a-z]{1,5}$/i.test(t)) continue;
    out.add(t);
    if (out.size >= 50) break;
  }
  return [...out].sort();
}

/** `Depends on #N` / `Blocked by #N` in the issue body. */
export function dependenciesOf(body) {
  if (typeof body !== 'string') return [];
  return [...new Set([...body.matchAll(/\b(?:depends\s+on|blocked\s+by)\s+#(\d{1,7})\b/gi)].map(m => Number(m[1])))].sort((a, b) => a - b);
}

/**
 * Walks a claim ref from its head through its renewals (each a child of the claim it renews, D5617) to the first
 * commit that is not a claim of this issue: main at claim time, the intent's base. `readCommit(sha)` is the GitHub
 * git-commit object. Throws only what `readCommit` throws.
 */
export async function walkClaim(issue, headSha, readCommit, { maxHops = MAX_CLAIM_HOPS } = {}) {
  if (!SHA.test(headSha ?? '')) return { head: null, reason: 'claim ref SHA invalid' };
  const head = await readCommit(headSha);
  const claim = parseClaim(head?.message);
  if (!claim || claim.issue !== issue) return { head: null, sha: headSha, reason: 'claim metadata invalid (D5617 treats it as expired)' };
  let root = { sha: headSha, claim }, parent = head?.parents?.[0]?.sha;
  for (let hop = 0; hop < maxHops; hop++) {
    if (!SHA.test(parent ?? '')) return { head: { sha: headSha, claim }, root, base: null, reason: 'base not recorded: claim commit has no parent' };
    const commit = await readCommit(parent);
    const parsed = parseClaim(commit?.message);
    if (parsed && parsed.issue === issue) { root = { sha: parent, claim: parsed }; parent = commit?.parents?.[0]?.sha; continue; }
    const date = commit?.committer?.date ?? commit?.author?.date ?? null;
    return { head: { sha: headSha, claim }, root, base: { sha: parent, date: Number.isFinite(Date.parse(date)) ? date : null } };
  }
  return { head: { sha: headSha, claim }, root, base: null, reason: `base not recorded: more than ${maxHops} renewals` };
}

const holderKey = (slot, agent) => `${slot}|${String(agent ?? '').trim().toLowerCase()}`;

/** The registrations one issue's records hold: the claim ref, each STATUS holder not yet DONE, and bare slot labels. */
export function registrations({ issue, ref = null, issueRow = null, comments = [] }, knownSlots = null) {
  const regs = [], refused = [], notes = [];
  if (ref) {
    if (!ref.head) refused.push(`#${issue}: claim ref refused: ${ref.reason}`);
    else {
      const c = ref.head.claim, s = checkSlot(c.slot, knownSlots);
      if (!s.ok) refused.push(`#${issue}: claim ref refused: ${s.reason}`);
      else {
        if (s.note) notes.push(`#${issue}: ${s.note}`);
        const at = Date.parse(ref.root.claim.at);
        regs.push({ source: 'ref', slot: s.slot, agent: c.agent, session: c.session, at, renewedAt: Date.parse(c.at), ttlHours: c.ttlHours, estimateHours: c.estimateHours ?? null,
          expiresAt: Date.parse(c.at) + c.ttlHours * HOUR, claimSha: ref.head.sha, rootSha: ref.root.sha, base: ref.base ?? null, baseReason: ref.reason ?? null,
          key: `claim/${issue}/${ref.root.sha}` });
      }
    }
  }
  const holders = new Map();
  const rows = [...(comments ?? [])].filter(c => TRUSTED.has(c?.author_association) && Number.isFinite(Date.parse(c?.created_at)))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id ?? 0) - (b.id ?? 0));
  for (const row of rows) {
    const st = parseStatus(row.body);
    if (!st || st.issue !== issue) continue;
    const s = checkSlot(st.slot, knownSlots);
    if (!s.ok) { refused.push(`#${issue}: STATUS claim refused: ${s.reason}`); continue; }
    const key = holderKey(s.slot, st.agent);
    const h = holders.get(key) ?? { source: 'status', slot: s.slot, agent: st.agent, session: null, at: Date.parse(row.created_at), renewedAt: null,
      ttlHours: null, expiresAt: null, claimSha: null, rootSha: null, base: null, baseReason: 'base not recorded: a STATUS claim has none', key: `status/${issue}/${row.id}` };
    h.state = st.state ?? h.state; if (st.files != null) h.files = st.files; if (st.pr) h.pr = st.pr;
    holders.set(key, h);
  }
  for (const h of holders.values()) if (h.state !== 'DONE') regs.push(h);
  const labels = labelNames(issueRow);
  if (labels.some(l => CLAIMED_STATES.includes(l.toLowerCase()))) {
    for (const l of labels.filter(l => /^slot:/i.test(l))) {
      const s = checkSlot(l, knownSlots);
      if (!s.ok) { refused.push(`#${issue}: label claim refused: ${s.reason}`); continue; }
      if (!regs.some(r => r.slot === s.slot)) regs.push({ source: 'label', slot: s.slot, agent: null, session: null, at: null, renewedAt: null, ttlHours: null,
        expiresAt: null, claimSha: null, rootSha: null, base: null, baseReason: 'base not recorded: a label claim has none', key: `label/${issue}/${s.slot}` });
    }
  }
  return { regs, refused, notes };
}

const regOrder = (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || SOURCE_RANK[a.source] - SOURCE_RANK[b.source]
  || a.slot.localeCompare(b.slot) || String(a.agent ?? '').localeCompare(String(b.agent ?? ''));
const describe = r => `${r.source === 'ref' ? 'claim ref' : r.source === 'status' ? 'STATUS claim' : 'label claim'} by ${r.slot}${r.agent ? ` (${r.agent})` : ''}${r.at != null ? ` at ${iso(r.at)}` : ''}`;
const sameHolder = (a, b) => a.slot === b.slot && (a.agent == null || b.agent == null || holderKey(a.slot, a.agent) === holderKey(b.slot, b.agent));

/**
 * One winner per issue. The claim ref is the authority (D5617): a STATUS claim by its holder adds its files and PR;
 * a different holder's STATUS from before the ref is history, and one from after it is a duplicate that loses.
 * With no ref (the HTTP 403 fallback), the earliest registration wins; ties break by source, slot, agent.
 */
export function resolve(issue, regs) {
  const notes = [];
  const ordered = [...regs].sort(regOrder);
  const ref = ordered.find(r => r.source === 'ref');
  const winner = ref ?? ordered[0];
  if (!winner) return { winner: null, notes };
  for (const r of ordered) {
    if (r === winner) continue;
    if (sameHolder(r, winner)) { if (r.files != null && winner.files == null) winner.files = r.files; if (r.pr && !winner.pr) winner.pr = r.pr; continue; }
    if (ref && r.at != null && r.at < ref.at) notes.push(`#${issue}: ${describe(r)} predates the ${describe(ref)}; read as history`);
    else notes.push(`#${issue}: duplicate registration: ${describe(r)} loses to the earlier ${describe(winner)}`);
  }
  return { winner, notes };
}

const LINKS = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|part\s+of)\s+#(\d+)\b/gi;
const BRANCH_ISSUE = /^agent\/[\w.-]+\/(\d+)-/;
/** Whether a PR body links issue `n` with a closing or `part of` keyword. */
const LINK = n => ({ test: body => [...body.matchAll(LINKS)].some(m => m[1] === String(n)) });
const pathsOfPr = pr => [...new Set((pr.files ?? []).flatMap(f => typeof f === 'string' ? [f] : [f?.filename, f?.previous_filename]).filter(Boolean))].sort();

/** The open PRs an intent owns: the PR its holder's STATUS names, else every open PR whose body links the issue. */
export function linkPrs(issue, winner, prs, { scanPartial = false } = {}) {
  const open = new Map(prs.map(p => [p.number, p])), notes = [];
  if (winner.pr) {
    if (open.has(winner.pr)) return { prs: [winner.pr], notes };
    notes.push(scanPartial ? `#${issue}: PR #${winner.pr} from STATUS is not in the partial scan; not linked`
      : `#${issue}: PR #${winner.pr} from STATUS is no longer open (merged, closed or gone); dropped`);
  }
  const re = LINK(issue);
  return { prs: prs.filter(p => re.test(p.body ?? '') || BRANCH_ISSUE.exec(p.head?.ref ?? '')?.[1] === String(issue)).map(p => p.number).sort((a, b) => a - b), notes };
}

function riskOf(paths) {
  if (!paths.length) return null;
  if (paths.some(p => criticalReason(p, classify(p), []))) return 'high';
  if (paths.some(p => DEPENDENCY_CLASSES.has(classify(p)) || exclusiveReason(p))) return 'medium';
  return 'low';
}

/**
 * D5580 part 10: the holder's own estimate of the work's lifespan, counted from the first claim. It is a guess the
 * holder gave, so it changes no recommendation, and passing it releases nothing.
 */
function estimateOf(winner, now) {
  if (winner.source !== 'ref') return { status: 'not recorded', reason: `a ${winner.source === 'status' ? 'STATUS' : 'label'} claim carries no estimate` };
  if (winner.estimateHours == null) return { status: 'not recorded', reason: 'the holder gave no estimate' };
  const endsAt = winner.at + winner.estimateHours * HOUR;
  return { status: 'given', hours: winner.estimateHours, endsAt: iso(endsAt), past: now >= endsAt };
}

/**
 * Builds the intents from the CLI's records. `records`: `{ issue, ref, issueRow, comments, unreadable? }` per issue.
 * `prs`: the open PRs the scan read (with `files`, `body`, `head.ref`, `evidence`). `isAncestor(sha)` → true, false
 * or null (not checkable). `depStates`: issue number → 'open' | 'closed'.
 */
export function deriveIntents({ records = [], prs = [], knownSlots = null, isAncestor = () => null, depStates = new Map(), now = Date.now(), scanPartial = false, staleHours = STALE_BASE_HOURS }) {
  const intents = [], refused = [], notes = [];
  for (const rec of [...records].sort((a, b) => a.issue - b.issue)) {
    if (rec.unreadable) { notes.push(`#${rec.issue}: ${rec.unreadable}; not read`); continue; }
    const r = registrations(rec, knownSlots);
    refused.push(...r.refused); notes.push(...r.notes);
    const { winner, notes: dupNotes } = resolve(rec.issue, r.regs);
    notes.push(...dupNotes);
    if (!winner) continue;
    const link = linkPrs(rec.issue, winner, prs, { scanPartial });
    notes.push(...link.notes);
    const linked = prs.filter(p => link.prs.includes(p.number));
    let paths = [], pathsSource = 'not recorded';
    const prPaths = [...new Set(linked.flatMap(pathsOfPr))].sort();
    if (prPaths.length) { paths = prPaths; pathsSource = 'pr'; }
    else if (filesFromStatus(winner.files).length) { paths = filesFromStatus(winner.files); pathsSource = 'status'; }
    // Base: the claim's parent on main, else the linked PR's merge base (part 1's evidence), else not recorded.
    let base = { sha: null, date: null, source: null, reason: winner.baseReason ?? 'base not recorded' };
    if (winner.base?.sha) base = { sha: winner.base.sha, date: winner.base.date, source: 'claim' };
    else {
      const mb = linked.map(p => p.evidence?.baseAge).find(b => SHA.test(b?.mergeBase ?? ''));
      if (mb) base = { sha: mb.mergeBase, date: mb.mergeBaseDate ?? null, source: 'pr merge base' };
    }
    const ageHours = base.date ? Math.round((now - Date.parse(base.date)) / HOUR * 10) / 10 : null;
    const onMain = base.sha ? isAncestor(base.sha) : null;
    const staleWhy = onMain === false ? 'base is not an ancestor of main' : ageHours !== null && ageHours > staleHours ? `base is ${ageHours} h old (over ${staleHours} h)` : null;
    const deps = dependenciesOf(rec.issueRow?.body).filter(n => n !== rec.issue).map(n => ({ issue: n, state: depStates.get(n) ?? 'unknown' }));
    // D5617's isExpired: expired from the instant at + TTL.
    const expired = Number.isFinite(winner.expiresAt) ? now >= winner.expiresAt : null;
    const own = [];
    if (expired) own.push('claim expired; still held until its holder releases it or the owner hands it back (D5617)');
    if (rec.issueRow?.state === 'closed') own.push('issue is closed but the claim is still held');
    const labelSlots = labelNames(rec.issueRow).map(l => /^slot:/i.test(l) ? canonicalSlot(l.replace(/^slot:/i, '')) : null).filter(Boolean);
    if (rec.issueRow && labelSlots.length && !labelSlots.includes(winner.slot)) own.push(`holder ${winner.slot} does not match the issue's slot label ${labelSlots.join(', ')}`);
    intents.push({
      issue: rec.issue,
      holder: { slot: winner.slot, agent: winner.agent ?? null, session: winner.session ?? null },
      registration: { source: winner.source, registeredAt: iso(winner.at), renewedAt: iso(winner.renewedAt), ttlHours: winner.ttlHours ?? null,
        expiresAt: iso(winner.expiresAt), expired, claimSha: winner.claimSha ?? null },
      estimate: estimateOf(winner, now),
      base: { ...base, ageHours, onMain, stale: base.sha ? Boolean(staleWhy) : null, ...(staleWhy ? { staleReason: staleWhy } : {}) },
      issueState: rec.issueRow?.state ?? null,
      prs: link.prs, paths, pathsSource, dependsOn: deps,
      lease: { status: 'not read', reason: 'the #5618 lease was not read' },
      override: null,
      workItem: {
        id: `issue:${rec.issue}`, scope: null, deliverableAssetId: null,
        modifies: paths.map(p => ({ assetId: null, versionId: null, unit: { kind: 'path', id: p } })),
        baseVersionId: null, dependsOn: deps.map(d => `issue:${d.issue}`), author: null, priority: null,
        risk: riskOf(paths), idempotencyKey: winner.key,
      },
      notes: own,
    });
  }
  // Concurrent expiry: soonest expiry first, unrecorded expiry last, then issue number.
  intents.sort((a, b) => (Date.parse(a.registration.expiresAt ?? '') || Infinity) - (Date.parse(b.registration.expiresAt ?? '') || Infinity) || a.issue - b.issue);
  return { intents, refused, notes };
}

const moduleOf = path => {
  if (/(^|\/)README\.md$|\.md$|(^|\/)test\/|\.test\.|^cloudflare-worker\/sql\//.test(path)) return null;
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  return FLAT_FOLDERS.has(dir) ? null : dir || null;
};
/** Folders where each file is its own module by design (#4105 self-registration): sharing one is not a module overlap. */
export const FLAT_FOLDERS = new Set(['scripts', 'scripts/lib', 'cloudflare-worker/src/routes', 'cloudflare-worker/src/services', 'frontend/src/lib/api',
  'frontend/src/routes', 'frontend/src/components', 'frontend/src/pages', '.github/workflows']);
const stampOf = p => classify(p) === 'migration' ? /\/(\d{12})_/.exec(p)?.[1] ?? null : null;

/** The action for two path sets with no measured hunks (at least one side is a prediction). */
export function pathAction(a, b) {
  const right = new Set(b);
  let best = { action: 'proceed', rule: 'no overlap', path: null };
  const take = (action, rule, path) => { if (rank(action) > rank(best.action)) best = { action, rule, path }; };
  for (const p of a) {
    if (!right.has(p) || classify(p) === 'union') continue;
    const why = criticalReason(p, classify(p), []) ?? exclusiveReason(p);
    if (why) take('serialize', why, p);
    else if (DEPENDENCY_CLASSES.has(classify(p))) take('wait', `shared ${classify(p)} path`, p);
    else take('coordinate', 'same path; hunks not known', p);
  }
  const stamps = new Set(b.map(stampOf).filter(Boolean));
  for (const p of a) if (stampOf(p) && stamps.has(stampOf(p)) && !right.has(p)) take('serialize', `shared migration stamp ${stampOf(p)}`, p);
  if (best.action === 'proceed') {
    const mods = new Set(b.map(moduleOf).filter(Boolean));
    const shared = [...new Set(a.map(moduleOf).filter(m => m && mods.has(m)))].sort();
    if (shared.length) take('coordinate', 'same module', shared[0]);
  }
  return best;
}

/** The action for one part-1 annotated PR pair (measured hunks). */
export function pairAction(pair) {
  let best = { action: 'proceed', rule: 'no overlap', path: null };
  const take = (action, rule, path) => { if (rank(action) > rank(best.action)) best = { action, rule, path }; };
  for (const e of pair.paths ?? []) {
    const ex = exclusiveReason(e.path);
    if (e.risk === 'critical') take('serialize', e.why ?? 'critical path', e.path);
    else if (ex) take('serialize', ex, e.path);
    else if (e.risk === 'dependency') take('wait', `shared ${e.class} path`, e.path);
    else if (e.risk === 'overlapping-hunks') take('wait', 'overlapping hunks', e.path);
    else if (e.risk === 'unknown-hunks') take('coordinate', `hunks unknown${e.hunks?.reason ? `: ${e.hunks.reason}` : ''}`, e.path);
    else take('coordinate', 'same path, disjoint hunks', e.path);
  }
  for (const s of pair.migrationStamps ?? []) take('serialize', `shared migration stamp ${s}`, null);
  return best;
}

/** Adds `recommendation: { action, reasons }` to each intent. Mutates and returns the intents. */
export function recommend(intents, { prs = [], overlaps = [] } = {}) {
  const owned = new Set(intents.flatMap(i => i.prs));
  const fresh = new Map(prs.filter(p => !p.stale).map(p => [p.number, p]));
  const parties = [
    ...intents.map(i => ({ id: `i${i.issue}`, label: `#${i.issue}`, prs: i.prs, paths: i.paths, issue: i.issue })),
    ...[...fresh.values()].filter(p => !owned.has(p.number)).map(p => ({ id: `p${p.number}`, label: `PR #${p.number}`, prs: [p.number], paths: pathsOfPr(p) })),
  ];
  const pairBetween = (xs, ys) => overlaps.filter(o => (xs.includes(o.a.number) && ys.includes(o.b.number)) || (xs.includes(o.b.number) && ys.includes(o.a.number)));
  for (const intent of intents) {
    const reasons = [];
    for (const party of parties) {
      if (party.id === `i${intent.issue}`) continue;
      let best;
      const measured = intent.prs.length && party.prs.length && intent.prs.every(n => fresh.has(n)) && party.prs.every(n => fresh.has(n));
      if (measured) {
        best = pairBetween(intent.prs, party.prs).map(pairAction).sort((x, y) => rank(y.action) - rank(x.action))[0] ?? pathAction([], []);
        if (best.action === 'proceed') best = pathAction(intent.paths, party.paths);
      } else best = pathAction(intent.paths, party.paths);
      if (best.action !== 'proceed') reasons.push({ action: best.action, with: party.label, rule: best.rule, path: best.path });
    }
    if (intent.lease?.status === 'fenced') reasons.push({ action: 'wait', with: intent.lease.holderSlot, rule: `holds the live #5618 lease (fence ${intent.lease.fence})`, path: null });
    for (const d of intent.dependsOn) {
      if (d.state === 'open') reasons.push({ action: 'wait', with: `#${d.issue}`, rule: 'depends on an open issue', path: null });
      else if (d.state !== 'closed') reasons.push({ action: 'coordinate', with: `#${d.issue}`, rule: 'dependency state not read', path: null });
    }
    reasons.sort((x, y) => rank(y.action) - rank(x.action) || x.with.localeCompare(y.with, 'en', { numeric: true }));
    intent.recommendation = { action: reasons[0]?.action ?? 'proceed', reasons };
  }
  return intents;
}

/** The work section when the claim refs could not be read: Unreadable, never empty. */
export const unreadableWork = reason => ({ status: 'unreadable', reason, partial: true, intents: [], refused: [], notes: [] });

const short = sha => SHA.test(sha ?? '') ? sha.slice(0, 7) : null;
/** Lease states worth a word per claim. One reason that covers every claim is said once, under the list. */
const LEASE_SHOWN = new Set(['none', 'expired', 'held', 'fenced']);
function intentLine(i) {
  const reg = i.registration;
  const who = `${escape(i.holder.slot)}${i.holder.agent ? ` · ${escape(i.holder.agent)}` : ''}`;
  const src = reg.source === 'ref' ? `claim ref, registered ${reg.registeredAt}, expires ${reg.expiresAt}${reg.expired ? ' (expired, still held)' : ''}${i.estimate?.status === 'given' ? `, estimated ${i.estimate.hours} h${i.estimate.past ? ' (past the estimate)' : ''}` : ''}`
    : `${reg.source === 'status' ? 'STATUS' : 'label'} claim${reg.registeredAt ? `, registered ${reg.registeredAt}` : ''}, expiry not recorded`;
  const b = i.base;
  const base = b.sha ? `base ${short(b.sha)}${b.ageHours !== null ? ` (${b.ageHours} h)` : ''}${b.stale ? ` **stale**: ${escape(b.staleReason)}` : ''}` : `base not recorded`;
  const prs = i.prs.length ? `PR ${i.prs.map(n => `#${n}`).join(', ')}` : 'no PR';
  const paths = i.pathsSource === 'not recorded' ? 'paths not recorded' : `${i.paths.length} path(s) from ${i.pathsSource === 'pr' ? 'the PR' : 'STATUS files'}`;
  const l = i.lease;
  const lease = l && LEASE_SHOWN.has(l.status) ? ` · lease ${l.status} (${escape(l.reason)}${l.fence ? `; fence ${l.fence}, expires ${l.expiresAt}` : ''})` : '';
  const rec = i.recommendation;
  const why = rec?.reasons?.length ? ': ' + rec.reasons.slice(0, 5).map(r => `${r.action} with ${escape(r.with)} (${escape(r.rule)}${r.path ? ` on ${escape(r.path)}` : ''})`).join('; ')
    + (rec.reasons.length > 5 ? `; and ${rec.reasons.length - 5} more` : '') : '';
  const own = i.notes.length ? ` — ${i.notes.map(escape).join('; ')}` : '';
  return `- #${i.issue} · ${who} · ${src} · ${base} · ${prs} · ${paths}${lease} → **${rec?.action ?? 'proceed'}**${why}${own}`;
}

/** The "Work in flight" section of the #5600 summary. Every string from a claim, comment, label or path is escaped. */
export function workInFlightText(work) {
  const head = `### Work in flight${work?.partial ? ' (partial)' : ''}\n\n`;
  if (!work || work.status === 'unreadable') return `${head}Unreadable: ${escape(work?.reason ?? 'claims not read')}. This is not "no work".`;
  const body = work.intents.length ? work.intents.map(intentLine).join('\n') : 'No claimed work found.';
  const refused = work.refused.length ? '\n\nRefused:\n' + work.refused.map(r => `- ${escape(r)}`).join('\n') : '';
  const notes = work.notes.length ? '\n\nNotes:\n' + work.notes.map(n => `- ${escape(n)}`).join('\n') : '';
  const leases = work.leases?.status === 'read' ? `#5618 leases read at ${work.leases.at}` : `#5618 leases ${escape(work.leases?.status ?? 'not read')}${work.leases?.reason ? `: ${escape(work.leases.reason)}` : ''}`;
  return `${head}${body}${refused}${notes}\n\nSoft recommendations from the claims (D5617) and open PRs; nothing is blocked. ${leases}.`;
}

// ── Venture namespaces (D8078, #8078) ─────────────────────────────────────────────────────────────────────────────
// Owner, 2026-11-21: venture code lives in folders `ventures/<slug>/` of this repository (Q1 A), and only the owner
// creates a namespace, by adding it to the root `ventures.json` in a privileged PR (Q2 A).

/** A venture slug: lowercase, starts with a letter, 2 to 40 characters of letters, digits and single hyphens. */
export const VENTURE_SLUG = /^[a-z](?:[a-z0-9]|-(?=[a-z0-9])){1,39}$/;
export const VENTURE_ROOT = 'ventures/';
const VENTURE_LABELS_BEGIN = '# venture-labels:begin (generated from ventures.json, D8078; never edit by hand)';
const VENTURE_LABELS_END = '# venture-labels:end';

/**
 * `ventures.json`, checked: { version: 1, ventures: [{ slug, name, company_id }] }, slugs unique, one venture per
 * company. Returns { ok, ventures, problems }.
 */
export function validateVentures(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object' || doc.version !== 1 || !Array.isArray(doc.ventures)) {
    return { ok: false, ventures: [], problems: ['ventures.json must be { "version": 1, "ventures": [...] }'] };
  }
  const slugs = new Set();
  const companies = new Set();
  doc.ventures.forEach((v, i) => {
    const at = `ventures[${i}]`;
    if (!v || typeof v !== 'object') { problems.push(`${at} is not an object`); return; }
    const extra = Object.keys(v).filter(k => !['slug', 'name', 'company_id'].includes(k));
    if (extra.length) problems.push(`${at} has unknown fields: ${extra.join(', ')}`);
    if (typeof v.slug !== 'string' || !VENTURE_SLUG.test(v.slug)) problems.push(`${at}.slug is not a venture slug`);
    else if (slugs.has(v.slug)) problems.push(`${at}.slug ${v.slug} is used twice`);
    else slugs.add(v.slug);
    if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 80 || /[\u0000-\u001f"]/.test(v.name)) problems.push(`${at}.name must be 1 to 80 characters with no quote`);
    if (!Number.isSafeInteger(v.company_id) || v.company_id < 1) problems.push(`${at}.company_id is not a company id`);
    else if (companies.has(v.company_id)) problems.push(`${at}.company_id ${v.company_id} already has a venture`);
    else companies.add(v.company_id);
  });
  return { ok: problems.length === 0, ventures: problems.length ? [] : doc.ventures.map(v => ({ ...v })), problems };
}

/**
 * A branch name, in either shape:
 *   agent/<slot or agent>/<issue>-<slug>             platform work   → { kind: 'platform', owner, issue, slug }
 *   agent/<slot or agent>/<venture>/<issue>-<slug>   venture work    → { kind: 'venture', owner, venture, issue, slug }
 * Anything else is { kind: 'other' }. A venture segment that is not a slug is `other`, never platform.
 */
export function parseBranch(ref) {
  const name = typeof ref === 'string' ? ref.replace(/^refs\/heads\//, '') : '';
  const m = /^agent\/([\w.-]+)\/(?:([^/]+)\/)?([1-9]\d*)-([\w.-]+)$/.exec(name);
  if (!m) return { kind: 'other' };
  const [, owner, venture, issue, slug] = m;
  if (venture === undefined) return { kind: 'platform', owner, issue: Number(issue), slug };
  if (!VENTURE_SLUG.test(venture)) return { kind: 'other' };
  return { kind: 'venture', owner, venture, issue: Number(issue), slug };
}

/** The venture a path belongs to (`ventures/<slug>/…` → slug), or null for a platform path. */
export function ventureOfPath(path) {
  if (typeof path !== 'string' || !path.startsWith(VENTURE_ROOT)) return null;
  const seg = path.slice(VENTURE_ROOT.length).split('/')[0];
  return seg || null;
}

/**
 * The paths a branch may not change, for the ownership check (#8075): a venture branch changes only its own
 * venture's folder; a platform branch changes no venture's folder. A venture the owner has not declared is refused.
 * @returns [{ path, reason }]
 */
export function ventureBranchViolations(ref, paths, ventures) {
  const b = parseBranch(ref);
  const known = new Set((ventures || []).map(v => v.slug));
  const out = [];
  if (b.kind === 'venture' && !known.has(b.venture)) {
    return (paths || []).map(path => ({ path, reason: `venture ${b.venture} is not in ventures.json` }));
  }
  for (const path of paths || []) {
    const v = ventureOfPath(path);
    if (b.kind === 'venture' && v !== b.venture) out.push({ path, reason: v ? `belongs to venture ${v}, not ${b.venture}` : `is outside ventures/${b.venture}/` });
    else if (b.kind !== 'venture' && v) out.push({ path, reason: `belongs to venture ${v}: use a branch agent/<slot>/${v}/<issue>-<slug>` });
  }
  return out;
}

/** The `venture:<slug>` label entries for `.github/labels.yml`, in slug order, between their markers. */
export function ventureLabelsBlock(ventures) {
  const rows = [...(ventures || [])].sort((a, b) => (a.slug < b.slug ? -1 : 1)).flatMap(v => [
    `- name: "venture:${v.slug}"`,
    '  color: "0E8A16"',
    `  description: "Work in the ${v.name} venture namespace, ventures/${v.slug}/ (D8078)"`,
  ]);
  return [VENTURE_LABELS_BEGIN, ...rows, VENTURE_LABELS_END].join('\n');
}

/** labels.yml with its venture block replaced. Throws when the markers are missing or out of order. */
export function withVentureLabels(labelsYml, ventures) {
  const text = String(labelsYml);
  const a = text.indexOf(VENTURE_LABELS_BEGIN);
  const b = text.indexOf(VENTURE_LABELS_END);
  if (a < 0 || b < a || text.indexOf(VENTURE_LABELS_BEGIN, a + 1) >= 0) throw new Error('labels.yml has no single venture-labels block');
  return text.slice(0, a) + ventureLabelsBlock(ventures) + text.slice(b + VENTURE_LABELS_END.length);
}

/**
 * `node scripts/lib/workIntent.mjs --venture-labels [--check] [--root=<dir>]`: rewrite `.github/labels.yml`'s venture
 * block from `ventures.json`, or with `--check` exit 1 when it is out of step. The owner runs it in the PR that adds a
 * venture. `--root` (tests) reads both files under another directory instead of this repository.
 */
async function ventureLabelsCli(args) {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const root = args.find(a => a.startsWith('--root='))?.slice('--root='.length);
  const at = p => (root ? `${root}/${p}` : new URL(`../../${p}`, import.meta.url));
  const v = validateVentures(JSON.parse(readFileSync(at('ventures.json'), 'utf8')));
  if (!v.ok) { console.error(`ventures.json: ${v.problems.join('; ')}`); return 1; }
  const now = readFileSync(at('.github/labels.yml'), 'utf8');
  const next = withVentureLabels(now, v.ventures);
  if (args.includes('--check')) {
    if (now === next) return 0;
    console.error('.github/labels.yml is out of step with ventures.json: run node scripts/lib/workIntent.mjs --venture-labels');
    return 1;
  }
  if (now !== next) writeFileSync(at('.github/labels.yml'), next);
  console.log(`venture labels: ${v.ventures.length} venture(s)`);
  return 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes('--venture-labels')) {
  ventureLabelsCli(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
