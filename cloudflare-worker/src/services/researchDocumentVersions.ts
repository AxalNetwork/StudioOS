/**
 * D10614 part 2 (#10614): the content versions of a Library document (`research_document_versions`). An index run
 * records one when the file it read differs from the document's last version; reading the same file again adds nothing.
 */
import type { Env } from '../types';

/** The digest that tells two versions apart: SHA-256 of the stored file's bytes, in hex. */
export async function contentDigest(bytes: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The write for one index run, for the batch that sets `indexed_at`. `readAt` is that run's revision. */
export function documentVersionStatement(env: Env, documentId: number, digest: string, readAt: string): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO research_document_versions (document_id, version_no, content_sha256, read_at)
     SELECT d.id, COALESCE((SELECT MAX(v.version_no) FROM research_document_versions v WHERE v.document_id = d.id), 0) + 1, ?, ?
       FROM research_documents d
      WHERE d.id = ?
        AND ? IS NOT (SELECT v.content_sha256 FROM research_document_versions v WHERE v.document_id = d.id ORDER BY v.version_no DESC LIMIT 1)`,
  ).bind(digest, readAt, documentId, digest);
}
