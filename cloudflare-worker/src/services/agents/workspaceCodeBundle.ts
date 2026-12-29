/**
 * D5566 part 4 (#5566): the code a coding job starts from. It reads one exact commit of the venture's own approved
 * repository from GitHub and answers it as a Git bundle, with the commands the owner's policy names.
 *
 * WHAT IT MAY READ. The repository in `spec.repo_id`, only when one installation for the same tenant, company and project
 * is approved and not revoked in D1 (`venture_git_installations`, D5569). That row is read again after the download.
 *
 * THE CREDENTIAL. A GitHub App token for that one repository with `contents: read`, minted for this call and revoked after
 * it. The App's key stays with the signer behind `GitSigner`. No token enters the bundle, the job, a log or an answer.
 *
 * WHAT PROVES THE CONTENT. The bundle holds one commit without its history. Git names every object by its hash, so the
 * guest's checkout of the exact base commit fails unless the content is that commit's (`run-job.mjs`). Here the pack is
 * only bounded and its own checksum checked. Anything missing, refused or malformed answers null and the job cannot start.
 */
import type { Env } from '../../types';
import type { Materialization } from './workspaceBrokerContract';
import type { WorkspaceSpec } from './workspaceSpec';

/** The privileged signer's one call: a short-lived App JWT. The key never reaches this Worker's own code. */
export interface GitSigner { appJwt(appId: number): Promise<string> }
export type CodeBundleDeps = { db: Env['DB']; signer: GitSigner; commands: string[][]; fetch: typeof fetch; now(): number };
type Installation = { uid: string; app_id: number; installation_id: number; repository_id: number; repository_full_name: string };

/** The guest takes 8 MiB of input in all, as base64, so the pack stays well inside it. */
export const MAX_PACK_BYTES = 5 * 1024 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
const SHA = /^[a-f0-9]{40}$/;
const FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const encoder = new TextEncoder(), decoder = new TextDecoder();
const refuse = (code: string): never => { throw new Error(code); };

/** The rule the guest applies to its commands, applied to the owner's policy before a job is ever built. */
export function jobCommands(value: unknown): string[][] | null {
  return Array.isArray(value) && value.length > 0 && value.length <= 10
    && value.every(command => Array.isArray(command) && command.length <= 32 && ['node', 'git', 'npm'].includes(command[0])
      && command.every(arg => typeof arg === 'string' && arg.length <= 2000 && !arg.includes('\0'))) ? value as string[][] : null;
}

const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};
async function bounded(response: Response, cap: number): Promise<Uint8Array> {
  if (response.status !== 200 && response.status !== 201) { await response.body?.cancel(); refuse('github_refused'); }
  const reader = response.body?.getReader(); if (!reader) return refuse('github_empty');
  const parts: Uint8Array[] = []; let length = 0;
  for (;;) {
    const next = await reader.read(); if (next.done) return concat(parts);
    length += next.value.length; if (length > cap) { await reader.cancel(); refuse('code_too_large'); }
    parts.push(next.value);
  }
}

/** One Git packet line: four hex digits of length, then the text. */
const line = (text: string) => (text.length + 4).toString(16).padStart(4, '0') + text;
/** Protocol v2 `fetch` for one commit with no history. No `thin-pack`: a bundle must hold every object it needs. */
export const fetchRequest = (sha: string): string => line('command=fetch') + line('object-format=sha1') + '0001'
  + line('no-progress') + line('ofs-delta') + line('deepen 1') + line(`want ${sha}`) + line('done') + '0000';

/** The pack out of a protocol v2 answer. An error line or a cut answer leaves no whole pack. Refuses unless the answer is whole, for this commit, and the pack's checksum holds. */
export async function packOf(answer: Uint8Array, sha: string): Promise<Uint8Array> {
  const parts: Uint8Array[] = []; let at = 0, section = '', ended = false;
  while (at < answer.length) {
    if (ended) refuse('pack_malformed');
    const head = decoder.decode(answer.subarray(at, at + 4)); if (!/^[0-9a-f]{4}$/.test(head)) refuse('pack_malformed');
    const size = parseInt(head, 16);
    if (size < 4) { at += 4; if (size === 0) ended = true; else if (size === 1) section = ''; else refuse('pack_malformed'); continue; }
    const data = answer.subarray(at + 4, at + size); at += size;
    if (!section) section = decoder.decode(data).trim();
    else if (section === 'shallow-info') { if (decoder.decode(data).trim() !== `shallow ${sha}`) refuse('pack_malformed'); }
    else if (data[0] === 1) parts.push(data.subarray(1));
    else if (data[0] !== 2) refuse('pack_refused');
  }
  const pack = concat(parts);
  if (!ended) refuse('pack_malformed');
  if (pack.length > MAX_PACK_BYTES) refuse('code_too_large');
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-1', pack.subarray(0, -20)));
  if (!sum.every((byte, i) => byte === pack[pack.length - 20 + i])) refuse('pack_malformed');
  return pack;
}
export const bundleOf = (sha: string, pack: Uint8Array): Uint8Array => concat([encoder.encode(`# v2 git bundle\n${sha} HEAD\n\n`), pack]);
function base64(bytes: Uint8Array): string {
  let raw = ''; for (let at = 0; at < bytes.length; at += 16384) raw += String.fromCharCode(...bytes.subarray(at, at + 16384));
  return btoa(raw);
}

/** The approved installation for this exact scope and repository (one at most: the table's unique index), or null. */
async function approved(db: Env['DB'], spec: WorkspaceSpec): Promise<Installation | null> {
  const row = await db.prepare(`SELECT i.uid, i.app_id, i.installation_id, i.repository_id, i.repository_full_name
      FROM venture_git_installations i
      JOIN projects p ON p.id = i.project_id AND p.company_id = i.company_id
      JOIN company_profiles c ON c.id = i.company_id
     WHERE i.tenant_id = ? AND i.company_id = ? AND i.project_id = ? AND i.repository_id = ?
       AND i.revoked_at IS NULL AND i.approved_by_user_id IS NOT NULL
       AND p.deleted_at IS NULL AND COALESCE(c.archived_at, '') = ''`)
    .bind(spec.tenant_id, spec.company_id, spec.project_id, spec.repo_id).first<Installation>();
  return row && FULL_NAME.test(row.repository_full_name) ? row : null;
}

/** The job's materialization, or null. A refusal is logged as a code only. */
export async function workspaceCodeBundle(deps: CodeBundleDeps, spec: WorkspaceSpec): Promise<Materialization | null> {
  let token: string | null = null;
  const api = async (method: string, path: string, credential: string, body?: unknown) => deps.fetch('https://api.github.com' + path, { method,
    redirect: 'manual', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${credential}`,
      'User-Agent': 'StudioOS-workspace-broker', 'X-GitHub-Api-Version': '2026-03-10', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    const commands = jobCommands(deps.commands); if (!commands || !SHA.test(spec.base_sha)) return null;
    const grant = await approved(deps.db, spec); if (!grant) return null;
    const minted = JSON.parse(decoder.decode(await bounded(await api('POST', `/app/installations/${grant.installation_id}/access_tokens`, await deps.signer.appJwt(grant.app_id),
      { repository_ids: [grant.repository_id], permissions: { contents: 'read' } }), MAX_JSON_BYTES))) as { token?: unknown; expires_at?: unknown; permissions?: Record<string, string>; repositories?: { id: number; full_name: string }[] };
    if (typeof minted.token !== 'string' || !/^[A-Za-z0-9_.-]{1,1024}$/.test(minted.token)) return refuse('token_invalid');
    token = minted.token;
    const expires = Date.parse(String(minted.expires_at)), held = Object.entries(minted.permissions ?? {});
    if (!(expires > deps.now() + 30_000) || !held.some(([name]) => name === 'contents') || held.some(([name, level]) => !['contents', 'metadata'].includes(name) || level !== 'read')
      || minted.repositories?.length !== 1 || minted.repositories[0].id !== grant.repository_id
      || minted.repositories[0].full_name.toLowerCase() !== grant.repository_full_name.toLowerCase()) refuse('token_invalid');
    const answer = await deps.fetch(`https://github.com/${grant.repository_full_name}.git/git-upload-pack`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Basic ${btoa(`x-access-token:${token}`)}`, 'Content-Type': 'application/x-git-upload-pack-request', Accept: 'application/x-git-upload-pack-result',
        'Git-Protocol': 'version=2', 'User-Agent': 'StudioOS-workspace-broker' }, body: fetchRequest(spec.base_sha) });
    // Packet framing adds a few bytes per 64 KiB; the pack itself is capped exactly in `packOf`.
    const pack = await packOf(await bounded(answer, MAX_PACK_BYTES + 256 * 1024), spec.base_sha);
    const still = await approved(deps.db, spec); if (still?.uid !== grant.uid) refuse('access_withdrawn');
    return { bundle_b64: base64(bundleOf(spec.base_sha, pack)), commands: structuredClone(commands) };
  } catch (error) {
    console.warn('[workspace] code_bundle_refused', error instanceof Error && /^[a-z_]{1,40}$/.test(error.message) ? error.message : 'code_bundle_failed');
    return null;
  } finally {
    // It would expire within the hour anyway; a failed revocation changes nothing for the job.
    if (token) await api('DELETE', '/installation/token', token).then(r => r.body?.cancel(), () => {});
  }
}
