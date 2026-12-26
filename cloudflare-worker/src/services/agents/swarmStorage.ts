/**
 * D5586 part 8 (#5586): the storage a venture uses, which its policy's `storage_quota_bytes` is checked against. It reads
 * the WorkGraph object tables (#5583); a venture's other files are not WorkGraph output and are not in it. Read-only.
 *
 * It is its own module because the coordinator Durable Object imports it: `swarmRecorders.ts` brings the AI model
 * catalogue with it, and through that most of the Worker.
 */
import type { Env } from '../../types';

/**
 * The bytes a venture's stored WorkGraph objects hold, or null when they could not be read. Both tables record
 * every object, so a venture with none has a real 0. An open upload counts whole, since its bytes are arriving; one that
 * completed is a blob, and one abandoned or failed holds nothing.
 */
export async function readStorageUsed(env: Partial<Pick<Env, 'DB'>> | undefined, v: { tenant_id: number; company_id: number }): Promise<number | null> {
  try {
    const r = await env!.DB!.prepare(`SELECT
        (SELECT COALESCE(SUM(byte_length), 0) FROM work_graph_blobs WHERE tenant_id = ? AND company_id = ? AND deleted_at IS NULL)
      + (SELECT COALESCE(SUM(byte_length), 0) FROM work_graph_media_uploads WHERE tenant_id = ? AND company_id = ? AND status = 'open') AS bytes`)
      .bind(v.tenant_id, v.company_id, v.tenant_id, v.company_id).first<{ bytes: number }>();
    return Number.isSafeInteger(r?.bytes) && r!.bytes >= 0 ? r!.bytes : null;
  } catch {
    return null;
  }
}
