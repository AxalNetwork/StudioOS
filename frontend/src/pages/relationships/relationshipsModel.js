/**
 * D1357 (#3572, LinkedIn part 8) — relationship intelligence's words and
 * rules, pure: the sharing setting (RI1, RI7), "Who knows them" on a record
 * (RI2), the ask (RI3), the introducer's inbox (RI4), the log (RI5) and
 * follow-ups (RI6). No React and no fetch: `SharingCard.jsx`,
 * `WhoKnowsStrip.jsx`, `IntroductionsDesk.jsx` and `DraftFlow.jsx` draw it,
 * over `relationshipsApi` (D1356, D4329, D4464, D4330).
 *
 * THE RULES (D1357 §2):
 *   · nothing is shared until the member turns it on, one switch per team;
 *   · a teammate who did not share is absent: no count, no gap, no locked row;
 *   · no contact detail ever: a person is a name, a company and a title;
 *   · Axal never contacts the person: an introduction is asked of the teammate;
 *   · Accept and Made are two steps; Made is recorded when the intro is sent;
 *   · an outcome is what someone recorded; until then "Not recorded".
 *
 * D4464: `summaryField` reads the Network canvas's caller-scoped summary
 * (`relationshipsApi.summary`) one field at a time. A field the read could
 * not record (`recording[key].recorded === false`) is always "Not recorded",
 * never 0 — the Worker's own 503 carries the same `recording` map, so a
 * degraded read and a healthy one holding a zero look identical to this
 * function and only differ in the one flag it checks.
 */
import { NOT_RECORDED } from '../../lib/absence';

export { NOT_RECORDED };

// ─────────────────────────────────────────────────────────── RI1, RI7 sharing

export const SHARE_TITLE = 'Let my team see who I know';
export const SHARE_LINE = 'One switch per team. Nothing is shared until you turn it on.';
/** D10408 (the owner's answer B): said before the switch, because a venture's agents read the same rows its team does. */
export const SHARE_AGENTS = 'A venture team includes its AI agents. They see the same details as your teammates.';
export const TEAM_SEES = Object.freeze([
  'That you know someone',
  'Their name, company and title',
  'Where you know them from, and since when',
]);
export const NEVER_SHARED = Object.freeze([
  'Their email and phone',
  'Your notes and your messages',
  'Their LinkedIn link',
]);
export const NEVER_CONTACTS = 'Axal never contacts anyone on your behalf. A teammate who wants an introduction asks you, and you decide.';
export const SHARING_UNREAD = 'Your sharing setting could not be read.';
export const NO_TEAMS = 'You are not on a team yet, so there is no one to share with.';
export const stopTitle = (team) => `Stop sharing with ${team}?`;
export const STOP_LINE = 'They stop seeing who you know on their next read. Requests already sent stay in your inbox.';
export const STOP_AGAIN = 'You can turn it back on at any time.';
export const KEEP_SHARING = 'Keep sharing';
export const STOP_SHARING = 'Stop sharing';
/** D10408: a share made before the card named the agents covers people only. */
export const ON_PEOPLE_ONLY = 'On for your teammates, not for AI agents. Turn it off and on again to include them.';
/** "Off", "On", "Turned off just now", or that a venture's share does not cover its agents yet. */
export function shareState(team, justOff = false) {
  if (justOff) return 'Turned off just now';
  if (!team?.shared) return 'Off';
  return team.kind === 'venture' && team.agents === false ? ON_PEOPLE_ONLY : 'On';
}

/** "3 members · your venture" style: the team's label and kind, never who is on it. */
export const teamLine = (t) => [t?.label || 'Your team', t?.kind ? kindWord(t.kind) : null].filter(Boolean).join(' · ');
const KIND_WORDS = { venture: 'your venture', studio: 'studio staff', firm: 'your firm', fund: 'your fund' };
const kindWord = (k) => KIND_WORDS[k] || String(k).replace(/_/g, ' ');

// ─────────────────────────────────────────────────────────── RI2 who knows them

export const STRIP_TITLE = 'Who knows them';
export const STRIP_MAX = 3;
export const STRIP_EMPTY = 'Nobody on your teams has shared knowing them.';
export const STRIP_UNREAD = 'Axal could not read who knows them.';
/** "Teammates who chose to share that they know Alex Example." */
export const stripLine = (subject) => `Teammates who chose to share that they know ${subject}.`;
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'them';

/** "LinkedIn, since 2021", or the source alone. A date nobody recorded is left out, never guessed. */
export function howLine(how) {
  const source = how?.source_label || how?.source || null;
  const year = /^(\d{4})/.exec(String(how?.connected_since || ''))?.[1] ?? null;
  return [source, year ? `since ${year}` : null].filter(Boolean).join(', ') || null;
}

/** One teammate's row: "Lena Hart knows Alex Example", "Northwind (co-founders) · LinkedIn, since 2021", and the ask. */
export function whoKnowsRow(p) {
  const teammate = p?.teammate?.name || 'A teammate';
  const person = p?.person?.name || 'them';
  return {
    key: `${p?.teammate?.id}-${p?.ref}`,
    ref: p?.ref, teammateId: p?.teammate?.id, teammate,
    knows: `${teammate} knows ${person}`,
    detail: [p?.person?.company && p?.person?.title ? `${p.person.title}, ${p.person.company}` : p?.person?.company || p?.person?.title || null,
      p?.team?.label || null, howLine(p?.how)].filter(Boolean).join(' · '),
    ask: `Ask ${firstName(teammate)} for an introduction`,
    person: p?.person?.name || null,
  };
}

/** The strip's rows: at most three, in the read's (or the ranking's) order. Nothing about anyone else. */
export function stripRows(people, max = STRIP_MAX) {
  return (Array.isArray(people) ? people : []).slice(0, max).map(whoKnowsRow);
}

// ─────────────────────────────────────────────────────────── RI3 the ask

export const REASON_LABEL = 'Why you’d like the introduction';
export const REASON_HELP = (teammate) => `${firstName(teammate)} sees this.`;
export const CONTEXT_LABEL = (person) => `Context for ${firstName(person)} (optional)`;
export const CONTEXT_HELP = (teammate) => `A short note ${firstName(teammate)} can forward. Only the two of you read it.`;
export const ASK_SENDS = (teammate, person) => `Axal sends your request to ${firstName(teammate)} only. Nobody contacts ${firstName(person)} unless ${firstName(teammate)} does.`;
// D4330 (#4330, part 8b, merged): "Ask", never "Fill" — Eadwyn drafts only once asked, and the quote
// (`estimate: true`) always runs before the draft itself. `useDraftFlow` (`DraftFlow.jsx`) is the shared
// two-press behaviour; these are only the words on the button.
export const ASK_DRAFT_FROM_RECORD = 'Ask Eadwyn to draft from this record';
export const SENT_TITLE = 'Request sent';
export const SENT_LINE = (teammate) => `${firstName(teammate)} decides. You will see their answer in Network › Introductions.`;
export const NOTE_MAX = 1000;
/** Whether the ask can be sent: a reason in words, both notes within their size. */
export function askReady({ reason, context }) {
  const r = String(reason ?? '').trim();
  return r.length > 0 && r.length <= NOTE_MAX && String(context ?? '').trim().length <= NOTE_MAX;
}

// ─────────────────────────────────────────────────────────── RI4–RI6 introductions

export const STATUS_LABEL = Object.freeze({ pending: 'Asked', accepted: 'Accepted', declined: 'Declined', made: 'Made', withdrawn: 'Withdrawn' });
export const STATUS_FILTERS = Object.freeze(['pending', 'accepted', 'declined', 'made', 'withdrawn']);
export const OUTCOMES = Object.freeze([
  { id: 'meeting_held', label: 'Meeting held' },
  { id: 'replied', label: 'Replied' },
  { id: 'no_reply', label: 'No reply' },
  { id: 'not_a_fit', label: 'Not a fit' },
]);
export const LOG_EMPTY = 'No introductions yet. Ask one from “Who knows them” on an investor, a company or a fund.';
export const LOG_UNREAD = 'Your introductions could not be read.';
export const INBOX_EMPTY = 'Nobody has asked you for an introduction.';
export const NOT_NOW = 'Not now';
export const WRITE_INTRO = 'Write the intro';
export const SENDS_NOTHING = 'Axal sends nothing itself. The intro goes from your own mailbox, to the address you choose.';
export const ASK_DRAFT_INTRO = 'Ask Eadwyn to draft the intro';
export const ASK_DRAFT_FOLLOW_UP = 'Ask Eadwyn to draft a follow-up';
// D4329's introLink (`?intro=<uid>`): the one it names may have left the desk
// (declined elsewhere, or not this caller's to see) by the time it is opened.
export const INTRO_GONE = 'That introduction request is no longer on your desk.';
// D4330: the quote line before any draft runs — never $0, and nothing is charged until it is confirmed.
export const DRAFT_REFUSED = 'Eadwyn could not draft this. Try again.';
export function draftEstimateLine(estimate) {
  const n = Number(estimate?.hold_microusd);
  if (estimate?.hold_microusd == null || !Number.isFinite(n) || n <= 0) return null;
  const usd = n / 1_000_000;
  return `Holds up to $${usd.toFixed(usd < 1 ? 4 : 2)} in AI tokens. Nothing is charged until you confirm.`;
}

// D4604: an accepted intro's delivery attempt, as the Worker records it (`delivery`, the teammate's own only).
// Delivered and recorded are two facts: a send the mail server took can still be waiting for its record.
export const DELIVERY_LINE = Object.freeze({
  sending: 'This intro is being sent. Reload in a moment to see whether it went.',
  unconfirmed: 'Your mail server may or may not have taken this intro. Look in your Sent folder, then say which. Sending it again before you know could deliver it twice.',
  record_pending: 'Sent: your mail server took this intro. Its record here is not updated yet. Updating it sends nothing.',
  not_sent: 'The last send of this intro did not go out. You can write it again.',
});
export const UPDATE_RECORD = 'Update the record';
/** The delivery state of a request, or null. `canWrite` is false while a send is in flight, unconfirmed or delivered. */
export function deliveryOf(r) {
  const state = r?.status === 'accepted' ? r?.delivery?.state ?? null : null;
  if (!state || !DELIVERY_LINE[state]) return { state: null, line: null, operationUid: null, canWrite: true };
  return { state, line: DELIVERY_LINE[state], operationUid: r.delivery.operation_uid ?? null, canWrite: state === 'not_sent' };
}

/** "Omar Reyes → Lena Hart": who asked, and who was asked. */
export const whoLine = (r) => `${r?.requester?.name || 'A teammate'} → ${r?.teammate?.name || 'A teammate'}`;
/** "Alex Example · Bluefern Capital". */
export const personOf = (r) => [r?.person?.name, r?.person?.company].filter(Boolean).join(' · ') || 'Someone';
/** The log's Outcome cell: what was recorded, else Not recorded. */
export const outcomeOf = (r) => r?.outcome?.value ? (r.outcome.label || r.outcome.value) : NOT_RECORDED;
/** "Asked of you": a request to the caller, still to answer or accepted and not yet made. */
export const isOpenForMe = (r) => r?.status === 'pending' || r?.status === 'accepted';
/** The intro email's subject: "Intro: Alex (Bluefern) ↔ Omar (Northwind Labs)". */
export function introSubject(r, askerCompany = null) {
  const person = `${firstName(r?.person?.name)}${r?.person?.company ? ` (${r.person.company})` : ''}`;
  const asker = `${firstName(r?.requester?.name)}${askerCompany ? ` (${askerCompany})` : ''}`;
  return `Intro: ${person} ↔ ${asker}`;
}

/** The team a row was asked on, by the caller's own team labels (never another team's). */
export const teamLabelOf = (r, teams = []) => (teams.find((t) => t.key === r?.team_key)?.label) || 'Your team';

/**
 * #4611 finding 11 — THE NOTE THE DECLINE FORM PROMISES, AND WHO MAY READ IT.
 *
 * The decline form's own label is "A note they will read (optional)". The note
 * is stored on `relationship_interactions.decision_note`, and
 * `interactionView` has always returned it to BOTH people on the request — and
 * nothing in `frontend/src/` referenced the field. `grep decision_note` over
 * the whole frontend returned nothing. So the teammate typed an explanation,
 * the product told them the asker would read it, the Worker served it, and the
 * asker's log had no column and no cell for it. The notification only said
 * "There is a note for you", pointing at a page that would not show it.
 *
 * WHAT THE DECISION CONTEXT IS. A bare note is not an explanation; it is a
 * sentence with no subject. The line pairs the note with the verdict and its
 * date — "Declined on 2026-11-04" — so the asker reads WHY beside WHAT, which
 * is the finding's "with the relevant decision context".
 *
 * WHO. Only the two people on a request can read it, which is already true at
 * the API: every read names the caller in its WHERE clause, so a third party's
 * request is 404 and is in no response this function ever sees. Nothing is
 * widened here; the field that was already being served is finally drawn.
 *
 * A NOTE ON AN ACCEPTANCE IS SHOWN TOO. The same column holds it, the same
 * person wrote it for the same reader, and suppressing it would be a second
 * version of this bug.
 */
export function decisionLine(r) {
  const note = String(r?.decision_note || '').trim();
  if (!note) return null;
  const verdict = STATUS_LABEL[r?.status] || r?.status || 'Answered';
  const on = String(r?.decided_at || '').slice(0, 10);
  return { note, context: on ? `${verdict} on ${on}` : verdict };
}

/**
 * The log's rows, newest first: sent and received together, each with who for,
 * the team, the status, the outcome and the caller's own follow-up.
 */
export function logRows(read, teams = []) {
  const rows = [...(read?.sent || []).map((r) => ({ ...r, side: 'sent' })), ...(read?.received || []).map((r) => ({ ...r, side: 'received' }))];
  return rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).map((r) => ({
    uid: r.uid, side: r.side, when: String(r.created_at || '').slice(0, 10) || NOT_RECORDED,
    who: whoLine(r), person: personOf(r), team: teamLabelOf(r, teams),
    status: STATUS_LABEL[r.status] || r.status, statusKey: r.status, outcome: outcomeOf(r),
    followUp: followUpLine(r.follow_up), decision: decisionLine(r), row: r,
  }));
}

/** The follow-up cell: "Due 4 Nov", "Snoozed to 10 Nov", "Done", or none. */
export function followUpLine(f) {
  if (!f) return '—';
  if (f.state === 'done') return 'Done';
  if (f.state === 'snoozed') return `Snoozed to ${f.snoozed_until}`;
  if (f.state === 'due') return `Due ${f.due_on}`;
  return `On ${f.due_on}`;
}

/** RI6: the follow-ups worth a card, due ones first. "Follow up with Ravi Mehta · Lena introduced you on 14 Oct · no reply recorded". */
export function followUps(read) {
  const rows = [...(read?.sent || []), ...(read?.received || [])].filter((r) => r.follow_up && r.follow_up.state !== 'done');
  const rank = { due: 0, snoozed: 1, scheduled: 2 };
  return rows.sort((a, b) => (rank[a.follow_up.state] ?? 9) - (rank[b.follow_up.state] ?? 9)).map((r) => ({
    uid: r.uid, state: r.follow_up.state,
    title: `Follow up with ${r?.person?.name || 'them'}`,
    line: [r.made_at ? `${r?.teammate?.name || 'Your teammate'} introduced you on ${String(r.made_at).slice(0, 10)}` : `${STATUS_LABEL[r.status] || r.status}`,
      r?.outcome?.value ? `outcome: ${r.outcome.label}` : 'no outcome recorded'].join(' · '),
    when: followUpLine(r.follow_up),
  }));
}

/** A date `n` days from `from` (YYYY-MM-DD), for Snooze and a new follow-up. */
export function dayAfter(from, n) {
  const d = new Date(`${String(from).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ────────────────────────────────────────────────────────────── D4464 summary

export const SUMMARY_UNREAD = 'Your network summary could not be read.';
export const SUMMARY_TITLE = 'Your network';

/**
 * One field of `relationshipsApi.summary()`'s body, by its `recording` key
 * ("sharing.teams_shared", "teammates_sharing", "requests.made_90d", …).
 * "Not recorded" whenever that key's own read failed, whatever the value is
 * standing in for it — never the 0 a failed count happens to default to.
 */
export function summaryField(data, key, value) {
  const rec = data?.recording?.[key];
  if (rec && rec.recorded === false) return NOT_RECORDED;
  return Number.isFinite(value) ? value : NOT_RECORDED;
}

/**
 * D6257-p2 (NW6): a read the server REFUSED, as its own sentence. A 403 is
 * not a failed read: Try again would be refused the same way, so it is drawn
 * as Refused with the server's words (a support session, a team you are not
 * on). Anything else returns null and stays the "could not be read" state.
 */
export function readRefusal(error) {
  if (Number(error?.status) !== 403) return null;
  const message = error?.data?.message || error?.data?.detail;
  return typeof message === 'string' && message.trim() ? message.trim() : 'This was refused.';
}
