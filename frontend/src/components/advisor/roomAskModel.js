/**
 * D9283 part 3 (#9283) — asking an agent in a team room, pure: the `@` being typed, what the menu lists, the request a
 * send carries, and what the room says of a request. `RoomAsk.jsx` and `TeamRoom.jsx` draw it.
 *
 * Every state and refusal is the Worker's own (`services/teamRoomRequests.ts`). A state this page has no words for is
 * said to be unknown, never drawn as working or done.
 */

/** The `@` word the caret is at the end of, at the start of the text or after a space: `{ at, word }`, or null. */
export function mentionAt(text, caret = String(text ?? '').length) {
  const m = /(?:^|\s)@([^\s@]{0,40})$/.exec(String(text ?? '').slice(0, caret));
  return m ? { at: caret - m[1].length - 1, word: m[1] } : null;
}

/** The text with the `@` word replaced by the agent's name, or with the name put first when none was typed; and where the caret goes. */
export function withMention(text, name, caret = String(text ?? '').length) {
  const s = String(text ?? '');
  const m = mentionAt(s, caret);
  if (!m) return { text: `@${name} ${s}`, caret: name.length + 2 };
  const head = `${s.slice(0, m.at)}@${name} `;
  return { text: head + s.slice(caret).replace(/^ /, ''), caret: head.length };
}

/** The agents the typed word matches, by name; all of them for an empty word. */
export function matching(agents, word = '') {
  const w = word.trim().toLowerCase();
  return (agents || []).filter((a) => !w || String(a.name || '').toLowerCase().split(/\s+/).some((p) => p.startsWith(w)) || String(a.name || '').toLowerCase().startsWith(w));
}

/** Whether an agent can be asked, and if not why, in the Worker's words. */
export const whyNot = (a) => (a.ready && a.approvers?.length ? null
  : a.stopped?.message || (a.approvers?.length ? 'This agent cannot take a request now.' : 'Nobody in this room may approve this agent’s answer.'));

/** The request an agent starts with: its first action, and the approver only when there is exactly one to name. */
export const newAsk = (agent) => ({ agent, action: 0, approver: agent.approvers.length === 1 ? agent.approvers[0].uid : '' });

/** What a send carries, or null while no approver is named. */
export function mentionOf(ask) {
  const a = ask?.agent?.actions?.[ask.action];
  if (!a || !ask.agent.approvers.some((p) => p.uid === ask.approver)) return null;
  return { agent: ask.agent.uid, approver: ask.approver, module: a.module, option: a.option };
}

/** The same request sent again carries the same key; any change to it is a new request with a new one. */
export function keyFor(kept, text, mention, make = () => crypto.randomUUID()) {
  const what = JSON.stringify([text, mention]);
  return kept?.what === what ? kept : { what, key: make() };
}

const LIVE = ['starting', 'working', 'waiting'];
/** Whether any request on these messages can still change, so the room is read again. */
export const anyLive = (messages) => (messages || []).some((m) => !m.deleted && LIVE.includes(m.request?.state));

/** What the room says under a message that asked an agent: `{ word, tone, text }`, or null for any other message. */
export function requestView(message) {
  const r = message?.deleted ? null : message?.request;
  if (!r) return null;
  const agent = r.agent || 'The agent';
  switch (r.state) {
    case 'refused': return { word: 'Not started', tone: 'stopped', text: r.stopped?.message || 'Nothing was started.' };
    case 'starting': return { word: 'Starting', tone: 'live', text: `${agent} has been asked.` };
    case 'working': return { word: 'Working', tone: 'live', text: `${agent} is writing an answer. ${r.approver} decides it.` };
    case 'waiting': return { word: 'Waiting for approval', tone: 'live', text: `Only ${r.approver} can approve ${agent}’s answer. Nothing is posted until then.`, decide: true };
    case 'approved': return { word: 'Approved', tone: 'done', text: `${r.approver} approved the answer.` };
    case 'declined': return { word: 'Declined', tone: 'stopped', text: 'The answer was discarded. Nothing was posted.' };
    case 'ended': return { word: 'Ended', tone: 'stopped', text: r.stopped?.message || 'The agent stopped before it wrote an answer.' };
    default: return { word: 'State unknown', tone: 'stopped', text: `What became of ${agent}’s answer could not be read.` };
  }
}

/** "Requested by A · approved by B" on an agent's reply; null when the read does not name both. */
export const replyLine = (message) => (!message?.deleted && message?.reply?.requested_by && message.reply.approved_by
  ? `Requested by ${message.reply.requested_by} · approved by ${message.reply.approved_by}` : null);

/** The newest page read again, joined to the pages already read: a message in both is the newer copy, and none is lost. */
export function withLatest(pages, fresh) {
  const now = new Set((fresh || []).map((m) => m.uid));
  return [fresh || [], ...pages.map((p) => (p || []).filter((m) => !now.has(m.uid)))];
}
