/** D8820 (#8820): publication-only Beehiiv views from the existing Grow read; no subscriber data or inferred permissions. */
export const CONNECT_HREF = '/account/connectors/beehiiv';
export const DRAFT_ONLY = 'Draft only: not sent to subscribers';
export const SECTIONS = ['Intro', 'What shipped', 'Customer story (with consent)', 'Call to action'];
const text = (v) => typeof v === 'string' && v.trim() ? v : null;
export const whole = (v) => Number.isSafeInteger(v) && v >= 0 ? v : null;
export const count = (v) => whole(v) === null ? 'Not recorded' : v.toLocaleString('en-US');
export const rate = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? `${(v * 100).toFixed(1)}%` : 'Not recorded';
export function beehiivView(part) {
  if (!part) return { state: 'loading', figures: [], posts: [] };
  return {
    state: ['ok', 'not_linked', 'not_recorded', 'unreadable', 'refused'].includes(part.state) ? part.state : 'unreadable',
    reason: text(part.reason), source: text(part.source), note: text(part.note),
    publicationId: text(part.link?.publication_id), publication: text(part.link?.publication_name), servedBy: text(part.link?.served_by?.name),
    connected: part.link ? part.link.connected === true : false,
    // D10822: the viewer's own sign-in, given only while no publication serves the venture. Unknown is never 'none'.
    ownConnection: ['connected', 'none'].includes(part.own_connection) ? part.own_connection : 'unreadable',
    figuresFailed: part.figures_state === 'unreadable', figuresReason: text(part.figures_reason),
    postsFailed: part.posts_state === 'unreadable', postsReason: text(part.posts_reason),
    canSync: part.can_sync === true, canDelete: part.can_delete === true,
    proposal: part.proposal || null,
    figures: (Array.isArray(part.figures) ? part.figures : []).map(f => ({...f, text: f.unit === 'rate' ? rate(f.value) : count(f.count)})),
    posts: Array.isArray(part.posts) ? part.posts : [],
  };
}
export function syncSentence(c) {
  if (!c) return 'Sync finished. Reload to read the figures.';
  const counts = [whole(c.facts) !== null && `${count(c.facts)} figures`, whole(c.posts) !== null && `${count(c.posts)} posts`].filter(Boolean).join(' · ');
  const kept = whole(c.kept_deleted) > 0 ? ` ${count(c.kept_deleted)} kept deleted.` : '';
  return `${c.partial ? 'Some figures could not be read; the rest landed.' : 'Synced from Beehiiv.'}${counts ? ` ${counts}.` : ''}${kept}`;
}
/** Worker rendering trims blank lines and treats the first nonempty line as the title. */
export function draftLines(value) {
  const [title = '', ...lines] = String(value || '').split(/\r?\n/).map(v=>v.replace(/\t/g, ' ').trim()).filter(Boolean);
  return { title, lines };
}
/** Preserve the rest of the single text when a section proposal is accepted. */
export function placeSection(value, heading, proposed) {
  if (!SECTIONS.includes(heading) || !text(proposed)) return value;
  const lines = String(value || '').split('\n');
  const at = lines.findIndex(v=>v.trim() === heading);
  if (at < 0) return `${value}${value ? '\n\n' : ''}${heading}\n${proposed}`;
  let end = at + 1;
  while (end < lines.length && !SECTIONS.includes(lines[end].trim())) end++;
  return [...lines.slice(0, at+1), proposed, '', ...lines.slice(end)].join('\n');
}
export function newsletterLine(row) {
  const n = row?.newsletter;
  if (!n) return row?.newsletter_reason || 'Not recorded: newsletter figures have not been synced for this update.';
  return `Newsletter · ${count(n.recipients)} recipients · ${rate(n.open_rate)} opened · ${rate(n.click_rate)} clicked${text(n.as_of) ? `, as of ${n.as_of}` : ' · date Not recorded'}`;
}
/** A destination is selected by the API's external publication id, never by a potentially duplicate display name. */
export function publicationDestination(rows, publicationId) {
  return (rows || []).find(d => d.provider_key === 'beehiiv' && d.external_account_id === publicationId && d.on === true)?.uid || null;
}

/** Only a Worker-decided newsletter proposal of this venture may enter its composer. */
export function acceptedNewsletter(rows,projectId) {
  return (rows || []).find(p=>{const v=p?.decided_payload || p?.payload;return v?.kind==='newsletter' && v.project===projectId && typeof v.text==='string' && v.text.trim();}) || null;
}
