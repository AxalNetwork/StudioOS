/**
 * D1414 (#3696) — THE SEAM between Incorporate and what is not on main yet,
 * in `agentsAdapter.js`'s style (D1497). Each answers `{ available: true,
 * value }` or `{ available: false, reason, waitsOn }`. A body changes when its
 * route lands; nothing else does.
 *
 *   #3855  orderCompany  the company an order created or filled. Owner answer
 *                        Q9: the company appears at payment, marked "Filing
 *                        in progress", and the UI follows `company_uid` when
 *                        the order carries it. `GET /api/legal/incorporate/
 *                        status` does not carry it yet (D1415 part 3), so
 *                        "Open company" and "now appears in Portfolio" are
 *                        not drawn, never promised.
 *   #3706  askPanel      the Ask panel and its quote. Until it exists the Ask
 *                        button draws nothing (Team's `AskButton`, D1497), and
 *                        no field trigger is drawn.
 */

import { formationCasesApi } from '../../lib/api/formationCases.js';
import { payCase } from './caseFlowApi.js';

export const unavailable = (reason, waitsOn) => ({ available: false, reason, waitsOn });

/** The order's company, when the order names one (`company_uid`). */
export function orderCompany(order) {
  if (order && order.company_uid) return { available: true, value: { uid: order.company_uid, name: order.company_name || null } };
  return unavailable('The company is linked when the order carries it.', '#3855');
}

/** The Ask panel on Incorporate's steps. */
export const askPanel = () => unavailable('Ask opens when its panel is built.', '#3706');

/** D6688: an order has exactly one subject. A new company still starts with a project. */
export function orderSubject(companyUid, projectId) {
  if (companyUid) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(companyUid)) throw new Error('Choose a recorded company.');
    return { company_uid: companyUid };
  }
  if (!Number.isSafeInteger(Number(projectId)) || Number(projectId) < 1) throw new Error('Choose a recorded project.');
  return { project_id: Number(projectId) };
}

export function startSubjects(companies, projects) {
  const admin = row => !row.archived_at && (row.is_primary_admin || ['Owner', 'Admin', 'Founder'].includes(row.my_role));
  const mine = (projects || []).filter(row => row.my_seat === 'owner' && row.company_id == null && !row.company_uid);
  const managed = (companies || []).filter(admin);
  return {
    companies: managed.filter(row => row.formation_state === 'not_incorporated'),
    projects: mine.filter(row => row.formation_state === 'not_incorporated'),
    excluded: [...managed, ...mine].filter(row => ['in_formation', 'incorporated'].includes(row.formation_state)).length,
    unreadable: [...managed, ...mine].some(row => !['not_incorporated', 'in_formation', 'incorporated'].includes(row.formation_state)),
  };
}

/**
 * D6708 (#6708): the two seams the founder's formation case reads, both
 * answered by #9663's routes (D9663) since part 2.
 *
 *   formationOptionsSwitch  `GET /api/formation/options-switch` → `{ on }`:
 *                           the global `formation_options` row only, missing
 *                           is off, no override (D6704), always off on a
 *                           branch studio. A failed read is unavailable, and
 *                           unavailable is off: today's flow, no rule output.
 *   casePayment             a case is paid through the order routes with
 *                           `case_uid` (D9663 §3): the case moves chosen →
 *                           details → quoted at the revision read, then
 *                           `POST /api/legal/incorporation/order` takes the
 *                           subject, form and price from the case, and the
 *                           existing payment step (INC3) confirms it.
 */
export async function formationOptionsSwitch(read = formationCasesApi.optionsSwitch) {
  try {
    const r = await read();
    return { available: true, value: r?.on === true };
  } catch {
    return unavailable('The new formation flow opens when its launch switch can be read.', 'GET /api/formation/options-switch');
  }
}

/** Not read yet (embedded, a branch studio, or before the read answers): off. */
export const SWITCH_NOT_READ = Object.freeze(unavailable('The launch switch is not read here.', 'GET /api/formation/options-switch'));

export const casePayment = () => ({ available: true, value: { pay: payCase } });
