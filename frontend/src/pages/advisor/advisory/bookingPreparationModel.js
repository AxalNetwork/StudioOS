/**
 * #10083 (D10083): what a booking's preparation block shows, from the Worker's read or its failure. The page computes
 * nothing else: no questions or links are invented, and a missing record is never shown as an empty list.
 *
 *   loading          the read has not answered yet
 *   unavailable      the read failed (503 preparation_unavailable, a network error, anything but 404)
 *   hidden           404: the caller is not this booking's founder or advisor, so nothing is shown
 *   not_recorded     the founder has prepared nothing for this session
 *   recorded         the founder's questions (or null) and links (possibly none) as the Worker returned them
 */
export function preparationView({ loading = false, error = null, data = null } = {}) {
  if (loading) return { state: 'loading' };
  if (error) return error.status === 404 ? { state: 'hidden' } : { state: 'unavailable' };
  const p = data?.preparation;
  if (!p || p.state !== 'recorded') return { state: 'not_recorded' };
  const materials = Array.isArray(p.materials)
    ? p.materials.filter((m) => m && typeof m.url === 'string' && /^https:\/\//.test(m.url))
      .map((m) => ({ label: String(m.label || m.url), url: m.url }))
    : [];
  return {
    state: 'recorded',
    questions: typeof p.questions === 'string' && p.questions.trim() ? p.questions : null,
    materials,
    updatedAt: p.updated_at || null,
  };
}
