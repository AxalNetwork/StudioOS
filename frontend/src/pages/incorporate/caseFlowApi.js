/**
 * D6708 (#6708) — the founder's formation case against the Worker, with the
 * clients passed in, so a test drives two "devices" against one mocked API.
 *
 *   openCase      POST /api/formation/cases opens or returns the subject's one
 *                 open case (D6703), so a second device gets the same case.
 *   saveAnswers   POST /:uid/answers at the revision read; a moved case is
 *                 re-read, never overwritten.
 *   readOptions   GET /:uid/options (D6704): the rule output, or a refusal in
 *                 the founder's words. No model is called on this step.
 *   choose        POST /:uid/choice.
 *   migrateDraft  the device draft (`incorporate:draft`), once, into the case.
 *   toDetails     part 2 (D9663): POST /:uid/details, chosen → details, at the
 *                 revision read; a case already there is not moved twice.
 *   payCase       part 2 (D9663): details → quoted with the case's own quote,
 *                 then the order with `case_uid`, which the existing payment
 *                 step (INC3) confirms. Nothing about the form or the price
 *                 is sent: the Worker takes both from the case.
 */
import { formationCasesApi } from '../../lib/api/formationCases.js';
import { formationCasePeopleApi } from '../../lib/api/formationCasePeople.js';
import { formationCatalogueApi } from '../../lib/api/formationCatalogue.js';
import { incorporationQuoteApi } from '../../lib/api/incorporationQuote.js';
import { api } from '../../lib/api.js';
import { clearDraft, loadDraft } from './incorporateModel.js';
import { answersPayload, choicesFromAnswers, draftDetails, editsFromAnswers, optionsRefusal, resumeStep } from './caseFlowModel.js';

export const defaultClient = () => ({ cases: formationCasesApi, people: formationCasePeopleApi, catalogue: formationCatalogueApi, quote: incorporationQuoteApi, order: (body) => api.legalIncorporationOrder(body) });

/** The subject body: one project or one company, never both (D6703). */
export function caseSubject({ projectId = null, companyUid = null }) {
  if (companyUid) return { company_uid: String(companyUid) };
  const id = Number(projectId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Choose a recorded project.');
  return { project_id: id };
}

/** Open (or resume) the subject's case and the screen it resumes on. */
export async function openCase(client, subject) {
  const view = await client.cases.create(subject);
  return stateOf(view);
}

export function stateOf(view) {
  const values = view?.answers?.values || null;
  return {
    view, uid: view?.case?.uid || null, revision: view?.case?.revision ?? 0, held: !!view?.case?.held,
    choices: choicesFromAnswers(values), edits: editsFromAnswers(values, view?.prefill),
    details: values?.details && typeof values.details === 'object' ? values.details : {},
    step: resumeStep(view),
  };
}

/** Save the screen's answers on the case; `extra` keeps the case's details beside them. */
export async function saveAnswers(client, state, choices, edits, extra = {}) {
  const answers = answersPayload(choices, state.view?.prefill, edits, { details: state.details, ...extra });
  try {
    return stateOf(await client.cases.saveAnswers(state.uid, answers, state.revision));
  } catch (e) {
    if (e?.code === 'formation_case_moved' || e?.status === 409) {
      const fresh = stateOf(await client.cases.get(state.uid));
      const err = new Error('The case changed on another device. It has been reloaded.');
      err.code = 'formation_case_moved'; err.state = fresh;
      throw err;
    }
    throw e;
  }
}

/** The options for the case's latest answers, or `{ refused: { kind } }`. */
export async function readOptions(client, uid, open = null) {
  try { return { value: await client.cases.options(uid, open) }; } catch (e) { return { refused: optionsRefusal(e) }; }
}

export const choose = (client, uid, body) => client.cases.choose(uid, body);

/**
 * The device draft moves into the case once. When the case already has its
 * details the draft is simply cleared; when the save fails the draft stays,
 * so nothing typed is lost.
 */
export async function migrateDraft(client, state, store = globalThis.localStorage) {
  const draft = loadDraft(store);
  if (!draft) return state;
  const details = draftDetails(draft);
  if (!details) { clearDraft(store); return state; }
  if (state.details && Object.keys(state.details).length) { clearDraft(store); return state; }
  const prior = state.view?.answers?.values || {};
  try {
    const next = stateOf(await client.cases.saveAnswers(state.uid, { ...prior, details, migrated_from_device: true }, state.revision));
    clearDraft(store);
    return next;
  } catch { return state; }
}

/** chosen → details, once the choice is recorded. Answers `{ stage, revision }`. */
export async function toDetails(client, uid) {
  const view = await client.cases.get(uid);
  const { stage, revision } = view?.case || {};
  if (stage !== 'chosen') return { stage, revision };
  const moved = await client.cases.advance(uid, 'details', { revision });
  return { stage: moved.stage, revision: moved.revision };
}

const payRefusal = (code, message) => Object.assign(new Error(message), { code });

/**
 * Pay the case: move it to `quoted` with the quote the review step snapshotted
 * (`quote_uid`), then order it with `case_uid` only. The answer is the order
 * (`client_secret`, or `status: 'paid'` on a keyless dev Worker) for INC3.
 */
export async function payCase(client, state, { quoteUid, details = {} } = {}) {
  if (!state?.uid) throw payRefusal('formation_case_invalid', 'Open your formation case first.');
  if (typeof quoteUid !== 'string' || !quoteUid) throw payRefusal('formation_quote_required', 'Read the fee lines before paying.');
  const companyName = String(details.company_name || '').trim();
  if (!companyName) throw payRefusal('company_name_required', 'Enter the company name before paying.');
  const { stage, revision } = await toDetails(client, state.uid);
  const paymentStage = stage === 'details'
    ? (await client.cases.advance(state.uid, 'quoted', { revision, quote_uid: quoteUid })).stage
    : stage;
  if (paymentStage !== 'quoted') throw payRefusal('formation_case_stage', 'This case cannot be paid at this step.');
  const office = String(details.registered_office || '').trim();
  return client.order({ case_uid: state.uid, company_name: companyName, registered_agent_address: office || null });
}
