/**
 * D10629 part 6 (#10629): what Eadwyn says about a member's setup, from the one checklist (`services/onboardingSetup.ts`).
 *
 * The `readSetup` tool answers with it and Studio draws it above Eadwyn's thread, so the two never disagree. Pure: it
 * reads nothing.
 *
 * RULES
 *   · No stored answer is repeated. A missing answer is its label, and two answers that disagree are only said to.
 *     A venture's name, a person's name and an amount are left out too: a tool's result is kept in the thread.
 *   · A check that could not be read is said as one. Then nothing is called done and no next step is offered.
 *   · It says who can put a thing right. It never does it, asks for it or promises it.
 */
type NoteCheck = { key: string; state: string; passes: boolean; [detail: string]: any };
export type SetupForNote = { complete: boolean; checks: NoteCheck[]; first_task: { label: string; route: string } | null };
export type SetupNote = { lines: string[]; next: { label: string; route: string } | null };

const UNREAD: Record<string, string> = {
  required_answers: 'your saved answers', review: 'your review', permission: 'your permissions', services: 'your services', availability: 'your availability', ai_budget: 'your AI allowance',
};
const words = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
function day(stamp: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(stamp ?? ''));
  return m ? ` on ${new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}` : '';
}

function answers(c: NoteCheck): string[] {
  const missing = (c.missing ?? []).map((m: { label: string }) => m.label);
  return [
    ...(missing.length ? [`${missing.length === 1 ? '1 required answer is' : `${missing.length} required answers are`} missing: ${words(missing)}.`] : []),
    ...(c.contradictions?.length ? ['Two of your answers disagree. The form shows which.'] : []),
    ...(c.ready_to_finish ? ['Every answer is given. Finish the form to send it.'] : []),
  ];
}
function permission(c: NoteCheck): string[] {
  if (c.state === 'not_yet') return []; // It opens with the membership review, which is said on its own.
  if (c.state === 'no_licence') return ['I can’t open Fund for you: it needs the Institutional plan.'];
  const where = c.scope === 'venture' ? 'this venture' : 'that workspace';
  const who = c.renewed_by?.kind === 'venture_owner' ? ' Its owner can renew it.' : c.renewed_by ? ' The Axal team can renew it.' : '';
  return [`I can’t open ${where} for you: your access ${c.state === 'suspended' ? 'is suspended' : `ended${day(c.ended_on)}`}.${who}`];
}
function review(c: NoteCheck): string[] {
  if (c.state === 'in_review') return ['The Axal team is reviewing what you sent. There is nothing to do.'];
  if (c.state === 'declined') return ['Your review was declined.'];
  return c.state === 'not_yet' ? ['Nothing has been sent for review yet.'] : [];
}
const SAY: Record<string, (c: NoteCheck) => string[]> = { required_answers: answers, permission, review, services: () => ['Your catalogue has no service yet.'] };

export function setupNote(setup: SetupForNote | null): SetupNote {
  if (!setup) return { lines: ['This account has no member setup.'], next: null };
  const unread = setup.checks.filter((c) => c.state === 'unreadable');
  const next = setup.first_task && { label: setup.first_task.label, route: setup.first_task.route };
  return {
    lines: [
      ...(next ? [`Next: ${next.label}.`] : []),
      ...setup.checks.filter((c) => !c.passes && c.state !== 'unreadable').flatMap((c) => SAY[c.key]?.(c) ?? []),
      ...(unread.length ? [`I couldn’t read ${words(unread.map((c) => UNREAD[c.key] ?? 'one check'))}, so your setup stays open.`] : []),
      ...(setup.complete ? ['Every setup check was read and passes.'] : []),
    ],
    next,
  };
}
