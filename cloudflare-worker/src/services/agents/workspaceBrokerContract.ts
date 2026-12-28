/**
 * D5566 part 3 (#5566): what the private coding host (`workspace-engine/`) and the main Worker's broker agree on: the two
 * calls the host makes, the output it hands over and the one check of that output. Both sides run the same check, because
 * the broker never takes the host's word for it. Pure: no I/O and no binding.
 */
import { workspacePath, workspaceRefusal, type ExecutionArtifacts, type ExecutionRef, type ExecutorCapabilities, type WorkspaceResult,
  type WorkspaceSpec } from './workspaceSpec';
import type { WorkspaceAudience } from './workspaceSecurity';

export type Materialization = { bundle_b64: string; commands: string[][] };
export type WorkspaceOutput = { version: 1; run_id: string; execution_generation: number; base_sha: string;
  changed: ({ path: string; sha256: string; bytes: string } | { path: string; deleted: true })[] };
export type SignedArtifacts = ExecutionArtifacts & { signature_verified: boolean; manifest_sha256: string };
export type Admission = { spec: WorkspaceSpec; capabilities: ExecutorCapabilities; image_ref: string; budget_ref: string; materialization?: Materialization };
export interface WorkspaceBroker {
  /** The real main-Worker bridge must redeem the audience grant and re-check current roles/run/policy. */
  admit(ticket: string, audience: WorkspaceAudience, target: WorkspaceSpec | ExecutionRef): Promise<WorkspaceResult<Admission>>;
  accept(spec: WorkspaceSpec, output: WorkspaceOutput): Promise<WorkspaceResult<SignedArtifacts>>;
}

export const workspaceHash = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
export async function workspaceExecutionId(spec: Pick<WorkspaceSpec, 'tenant_id' | 'run_id' | 'attempt' | 'execution_generation'>): Promise<string> {
  return 'ws-' + await workspaceHash(new TextEncoder().encode(JSON.stringify([spec.tenant_id, spec.run_id, spec.attempt, spec.execution_generation])));
}

/** This check runs outside the untrusted sandbox, before any broker artifact/signature/publication step. */
export async function validateWorkspaceOutput(spec: WorkspaceSpec, output: unknown): Promise<WorkspaceResult<WorkspaceOutput>> {
  const data = output as WorkspaceOutput;
  if (!data || data.version !== 1 || data.run_id !== spec.run_id || data.execution_generation !== spec.execution_generation || data.base_sha !== spec.base_sha
    || Object.keys(data).some(key => !['version', 'run_id', 'execution_generation', 'base_sha', 'changed'].includes(key))
    || !Array.isArray(data.changed) || data.changed.length > 100) return workspaceRefusal('workspace_result_invalid', 422);
  const paths = new Set<string>(); let total = 0, decodedTotal = 0;
  for (const file of data.changed) {
    if (!file || typeof file.path !== 'string' || !workspacePath(file.path) || paths.has(file.path) || !spec.scope_paths.some(scope => file.path === scope || file.path.startsWith(scope + '/'))) return workspaceRefusal('workspace_scope_violation', 403);
    paths.add(file.path);
    if ('deleted' in file) {
      if (file.deleted !== true || Object.keys(file).some(key => !['path', 'deleted'].includes(key))) return workspaceRefusal('workspace_result_invalid', 422);
      continue;
    }
    if (Object.keys(file).some(key => !['path', 'sha256', 'bytes'].includes(key)) || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)
      || typeof file.bytes !== 'string') return workspaceRefusal('workspace_result_invalid', 422);
    total += file.bytes.length;
    if (total > 3 * 1024 * 1024) return workspaceRefusal('workspace_artifact_limit', 422);
    if (file.bytes.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.bytes)) return workspaceRefusal('workspace_result_invalid', 422);
    let raw: string;
    try { raw = atob(file.bytes); if (btoa(raw) !== file.bytes) return workspaceRefusal('workspace_result_invalid', 422); }
    catch { return workspaceRefusal('workspace_result_invalid', 422); }
    const decoded = Uint8Array.from(raw, char => char.charCodeAt(0));
    decodedTotal += decoded.byteLength;
    if (decodedTotal > 2 * 1024 * 1024) return workspaceRefusal('workspace_artifact_limit', 422);
    if (await workspaceHash(decoded) !== file.sha256) return workspaceRefusal('workspace_artifact_hash_mismatch', 422);
  }
  return { ok: true, value: structuredClone(data) };
}
