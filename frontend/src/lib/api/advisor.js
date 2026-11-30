// D9285 (#9285) — the Studio interview's answer body: it carries the company or project open on screen.
// Worker: routes/advisor.ts POST /api/advisor/answer, which re-checks the member's access to that space and writes a
// project-level answer only into an open project (a company space answers `choose_project`, none `space_required`).
// `api.advisor.answer` sends this body; the open space comes from `advisorOpenSpace`.
import { getActiveProject } from '../activeProject.js';

const positiveId = (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/**
 * The space open on screen: the project picked in the switcher, else the active company, else null. A project wins
 * because it is the narrower choice; picking a company clears the project (`clearActiveProject`).
 */
export function advisorOpenSpace({ project = getActiveProject(), companyId = null } = {}) {
  const projectId = positiveId(project?.id);
  if (projectId) return { scope: 'project', id: projectId };
  const company = positiveId(companyId);
  return company ? { scope: 'company', id: company } : null;
}

/**
 * The /advisor/answer body. `space` is always sent when the caller passes the argument (null means nothing is open),
 * so the Worker never falls back to a space the conversation recorded earlier; leaving it undefined omits the key.
 * D9287: `client_key` is sent when the composer passes one (`newClientKey` in lib/advisor/composerSend.js).
 */
export function advisorAnswerBody(conversation_id, question_id, value, evidence, space, clientKey) {
  const out = { conversation_id, question_id, value };
  if (evidence != null && String(evidence).trim()) out.evidence = String(evidence).trim();
  if (space !== undefined) out.space = space && space.scope && space.id ? { scope: space.scope, id: space.id } : null;
  if (typeof clientKey === 'string' && clientKey) out.client_key = clientKey;
  return out;
}
