#!/usr/bin/env node
/**
 * D5617: atomic claim refs, renewal, release, inspection and comment-only
 * expiry reaping; identity flags `--slot`, `--agent`, `--session`; exit 3 held,
 * 4 label fallback required. D7259: a Code Scanning remediation batch claim also
 * holds each open member tracker, and a claimed batch refuses its members' claims.
 * D5580 part 10: `--estimate-hours` records the holder's optional estimate, from
 * the first claim to done; a renewal without it keeps the last one.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { capBlockers, formatWip, localWipLabels, normalizeWipSlot, parseWipCap, readWip } from './lib/claimWip.mjs';
import { claimRef, claimMessage, parseClaim, isExpired } from './lib/claims.mjs';
import { BATCH_LABEL, parseBatch } from './lib/scanBatchIssue.mjs';

export function githubApi(repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('invalid repository');
  return async (method, path, body) => {
    try {
      return JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${path}`, '--method', method,
        ...(body === undefined ? [] : ['--input', '-'])], { input: body === undefined ? undefined : JSON.stringify(body), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) || 'null');
    } catch (error) {
      error.status = Number(/HTTP (\d{3})/.exec(String(error.stderr))?.[1]);
      throw error;
    }
  };
}
export function githubGraphql(query, variables) {
  return JSON.parse(execFileSync('gh', ['api', 'graphql', '--input', '-'], {
    input: JSON.stringify({ query, variables }), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  }));
}
async function pages(api, path) {
  const all = [];
  for (let page = 1; page <= 100; page++) {
    const rows = await api('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...rows);
    if (rows.length < 100) return all;
  }
  throw new Error('pagination cap reached');
}
async function runClaimInternal({ command, issue, slot, agent, session, ttlHours = 24, estimateHours, now = new Date(), api, log = console.log, wipReport, wipCap, repo = 'AxalNetwork/StudioOS' }) {
  const read = async number => {
    try {
      const ref = await api('GET', `git/ref/heads/claim/${number}`);
      const commit = await api('GET', `git/commits/${ref.object.sha}`);
      return { sha: ref.object.sha, claim: parseClaim(commit.message) };
    } catch (e) { if (e.status === 404) return null; throw e; }
  };
  if (command === 'reap') {
    // Matching refs is not paginated: GitHub returns the full matching list,
    // ignoring page/per_page. Paging it repeats that list until the safety cap.
    const refs = await api('GET', 'git/matching-refs/heads/claim/');
    for (const ref of refs) {
      const match = /^refs\/heads\/claim\/([1-9]\d*)$/.exec(ref.ref);
      if (!match) continue;
      const commit = await api('GET', `git/commits/${ref.object.sha}`);
      const claim = parseClaim(commit.message);
      if (!isExpired(claim, now)) continue;
      const marker = `<!-- expired-claim:${match[1]}:${ref.object.sha} -->`;
      const comments = await pages(api, `issues/${match[1]}/comments`);
      if (comments.some(c => c.body?.includes(marker))) continue;
      await api('POST', `issues/${match[1]}/comments`, { body: `${marker}\nClaim expired. The holder must renew or release it; this reaper deletes nothing.` });
    }
    return 0;
  }
  const ref = claimRef(issue);
  if (!['claim', 'renew', 'release', 'show'].includes(command)) throw new Error('expected claim, renew, release, show or reap');
  const current = await read(issue);
  if (command === 'show') { log(current); return 0; }
  if (command === 'claim' && current) { log({ held: current }); return 3; }
  const mine = claim => Boolean(claim) && claim.session === session && claim.agent === agent && claim.slot === slot;
  // D7259: only a batch the scan-remediation bot filed counts; its open members are the trackers it holds.
  const [owner, name] = repo.split('/');
  const asBatch = found => found?.user?.type === 'Bot' && !found.pull_request ? parseBatch(found, { owner, repo: name }) : null;
  const batch = asBatch(await api('GET', `issues/${issue}`));
  if (command === 'claim' && !batch) {
    for (const found of await pages(api, `issues?state=open&labels=${encodeURIComponent(BATCH_LABEL)}`)) {
      if (!asBatch(found)?.members.some(member => member.tracker === Number(issue))) continue;
      const holder = await read(found.number);
      // An expired batch ref still holds its members until its holder releases it (AGENTS.md).
      if (holder && !mine(holder.claim)) { log({ held: holder, batch: found.number, error: 'a claimed remediation batch holds this tracker' }); return 3; }
    }
  }
  if (command !== 'claim') {
    if (!current || !current.claim || current.claim.issue !== Number(issue) || !mine(current.claim)) {
      log({ held: current, error: 'holder identity does not match' }); return 3;
    }
    if (command === 'release') {
      // Members first: a failed release leaves the batch held, and a retry finishes it.
      if (batch) {
        for (const { tracker } of [...batch.members, ...batch.resolved]) {
          const member = await read(tracker);
          if (member?.claim?.batch === Number(issue) && member.claim.issue === tracker && mine(member.claim)) {
            await api('DELETE', `git/refs/heads/claim/${tracker}`);
          }
        }
      }
      await api('DELETE', `git/refs/heads/claim/${issue}`); return 0;
    }
    if (isExpired(current.claim, now)) { log({ error: 'expired; release and acquire again' }); return 3; }
  }
  if (command === 'claim' && wipReport) {
    const normalizedSlot = normalizeWipSlot(slot);
    const cap = parseWipCap(wipCap);
    let report;
    try { report = await wipReport(); }
    catch (error) {
      if (cap !== null) throw new Error(`Cannot enforce LANDING_WIP_CAP: ${error.message}`, { cause: error });
      log(`WIP report unavailable: ${error.message}. LANDING_WIP_CAP is unset; continuing.`);
    }
    if (report) {
      log(formatWip(report, normalizedSlot));
      const blockers = capBlockers(report.get(normalizedSlot), cap);
      if (blockers.length) {
        log(`LANDING_WIP_CAP=${cap}: finish ${blockers.map(pull => `#${pull.number}`).join(', ')} before claiming.`);
        return 5;
      }
    }
  }
  const message = claimMessage({ issue, slot, agent, session, at: now, ttlHours,
    estimateHours: estimateHours ?? (command === 'renew' ? current.claim.estimateHours : undefined) });
  try {
    const parent = current?.sha ?? (await api('GET', 'git/ref/heads/main')).object.sha;
    const base = await api('GET', `git/commits/${parent}`);
    const commit = await api('POST', 'git/commits', { message, tree: base.tree.sha, parents: [parent] });
    if (command === 'claim') await api('POST', 'git/refs', { ref, sha: commit.sha });
    else await api('PATCH', `git/refs/heads/claim/${issue}`, { sha: commit.sha, force: false });
    log({ acquired: parseClaim(message), sha: commit.sha });
  } catch (e) {
    if (e.status === 422) { log({ held: await read(issue) }); return 3; }
    if (e.status === 403) { log('Ref permission denied: use the label claim and explicitly record the 403 fallback in STATUS.'); return 4; }
    throw e;
  }
  if (batch) await holdMembers(batch);
  return 0;

  // Each member is its own atomic ref: a member another session holds, or wins in a race, stays with that session.
  async function holdMembers(found) {
    const held = [], elsewhere = [];
    for (const { tracker } of found.members) {
      let member = await read(tracker);
      if (member && !(mine(member.claim) && member.claim.issue === tracker)) { elsewhere.push(tracker); continue; }
      if (member && command === 'claim') { held.push(tracker); continue; }
      const text = claimMessage({ issue: tracker, slot, agent, session, at: now, ttlHours, batch: Number(issue) });
      try {
        const parent = member?.sha ?? (await api('GET', 'git/ref/heads/main')).object.sha;
        const base = await api('GET', `git/commits/${parent}`);
        const commit = await api('POST', 'git/commits', { message: text, tree: base.tree.sha, parents: [parent] });
        if (member) await api('PATCH', `git/refs/heads/claim/${tracker}`, { sha: commit.sha, force: false });
        else await api('POST', 'git/refs', { ref: claimRef(tracker), sha: commit.sha });
        held.push(tracker);
      } catch (e) {
        if (e.status !== 422) throw e;
        member = await read(tracker);
        (mine(member?.claim) && member.claim.issue === tracker ? held : elsewhere).push(tracker);
      }
    }
    log({ batch: Number(issue), members: held, heldElsewhere: elsewhere });
  }
}
export async function runClaim(options) {
  try { return await runClaimInternal(options); }
  catch (error) {
    if (error.status === 403) {
      (options.log ?? console.log)('Ref permission denied: use the label claim and explicitly record the 403 fallback in STATUS.');
      return 4;
    }
    throw error;
  }
}
export async function main(argv = process.argv.slice(2)) {
  const [command, ...args] = argv;
  const issue = args[0] && !args[0].startsWith('--') ? args.shift() : undefined;
  const rest = args;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!/^--(slot|agent|session|ttl-hours|estimate-hours|repo)$/.test(rest[i]) || !rest[i + 1]) throw new Error('invalid option');
    options[rest[i].slice(2)] = rest[i + 1];
  }
  const repo = options.repo ?? process.env.GH_REPO ?? 'AxalNetwork/StudioOS';
  const api = githubApi(repo);
  const wipReport = () => readWip({ api, pages, graphql: githubGraphql, repo, now: new Date(), labelsFile: localWipLabels() });
  if (command === '--wip') {
    if (issue) throw new Error('--wip takes no issue number');
    console.log(formatWip(await wipReport()));
    return 0;
  }
  return runClaim({ command, issue, slot: options.slot ?? process.env.AGENT_SLOT, agent: options.agent ?? process.env.AGENT_NAME,
    session: options.session ?? process.env.AGENT_SESSION, ttlHours: Number(options['ttl-hours'] ?? 24),
    estimateHours: options['estimate-hours'] === undefined ? undefined : Number(options['estimate-hours']),
    api, wipReport, wipCap: process.env.LANDING_WIP_CAP, repo });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(code => { process.exitCode = code; }).catch(e => { console.error(e.message); process.exitCode = 1; });
