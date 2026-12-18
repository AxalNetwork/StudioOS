/**
 * D8732 part 3 (#8732) — what the Calendar drawer says about a booked advisor
 * session's preparation: the founder's questions and the links they shared,
 * from the read #10083 adds (`GET /api/advisors/bookings/:id/preparation`,
 * D10083). Pure, so a Node test drives every state from synthetic sessions
 * (`advisor_booking_preparation_view_8732.test.mjs`).
 *
 * States (AGENTS.md § House rules, Honesty):
 * - `recorded`: the questions (or none) and each https link.
 * - `not_recorded`: the founder gave nothing. It is never an empty list.
 * - `unreadable`: the read failed, or returned a shape this page does not
 *   know. The drawer shows Unreadable with Try again.
 * - `hidden`: a 404. The booking is not the viewer's (D10083 answers 404
 *   rather than confirm it exists), so the drawer draws no section.
 * - `loading`: no answer yet.
 *
 * The canvas (`Studio Home Advisor Page.dc.html`, SAV02) marks preparation
 * "prep questions · proposed" and draws no layout for it, so the words reuse
 * the drawer's existing whose-line. The drawer wiring and the client method
 * follow once #10083's route is on main.
 */

/** A link the drawer may open: a full https address and a non-empty name. */
function safeLink(m) {
  if (!m || typeof m !== 'object') return null;
  const label = typeof m.label === 'string' ? m.label.trim() : '';
  if (!label || typeof m.url !== 'string') return null;
  let u;
  try {
    u = new URL(m.url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  return { label, url: u.href, host: u.host };
}

/** Who the founder is in a sentence, never blank. */
const whoOf = (founder) => (typeof founder === 'string' && founder.trim() ? founder.trim() : 'The founder');

/**
 * `read` is `{ status: 'loading' }`, `{ status: 'ok', body }` or
 * `{ status: 'error', httpStatus }`. `founder` is the booking's founder name.
 */
export function preparationView(read, founder) {
  const who = whoOf(founder);
  const whose = `What ${who} prepared for this session. Nothing from their venture is shown here.`;
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status === 'error') {
    if (read.httpStatus === 404) return { state: 'hidden' };
    return { state: 'unreadable', line: 'The preparation for this session could not be read.' };
  }
  const body = read.status === 'ok' ? read.body : null;
  if (!body || typeof body !== 'object') return { state: 'unreadable', line: 'The preparation for this session could not be read.' };
  if (body.state === 'not_recorded') {
    return { state: 'not_recorded', line: `${who} has not added questions or material for this session.`, whose };
  }
  if (body.state !== 'recorded' || (body.materials != null && !Array.isArray(body.materials))) {
    return { state: 'unreadable', line: 'The preparation for this session could not be read.' };
  }
  const questions = typeof body.questions === 'string' && body.questions.trim() ? body.questions.trim() : null;
  const given = Array.isArray(body.materials) ? body.materials : [];
  const links = given.map(safeLink).filter(Boolean);
  const withheld = given.length - links.length;
  if (!questions && links.length === 0 && withheld === 0) {
    return { state: 'not_recorded', line: `${who} has not added questions or material for this session.`, whose };
  }
  return {
    state: 'recorded',
    questions,
    questionsLine: questions ? null : `${who} added no questions.`,
    links,
    withheldLine: withheld > 0 ? `${withheld === 1 ? '1 link' : `${withheld} links`} could not be shown.` : null,
    whose,
  };
}
