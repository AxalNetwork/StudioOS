/**
 * D9287 (#9287) — what Send will do, said before it is pressed, and how a send that failed is sent again.
 *
 * `sendLabel(text, ctx)` is the one line above Studio's Eadwyn composer, from #9275's `intentOf`:
 *
 *  - `answer`  — "Answering: How often do you want the digest? → Settings": the active question and the page the
 *                answer lands on (the open project's name too, when one is open).
 *  - `message` — "Message to: Only you": a line with no question active (none asked, or the question paused) that is
 *                no action.
 *                Eadwyn's conversation is the member's own.
 *  - `action`  — "Action: Create customer segment in Project Atlas": a tool prefix or verb, in the open project.
 *  - `explain` — "Explain: churn": the tutor opens; nothing is saved.
 *  - `command` — "Command: not sent yet": #9275's notice; nothing is sent.
 *
 * The key: every answer is sent with a client key (`newClientKey`). A send that failed (a refusal or no answer from
 * the server) keeps its key on the unsent line, and its Retry — or Send of the same text for the same question —
 * sends that key again, so `POST /api/advisor/answer` answers `duplicate` instead of writing twice
 * (routes/advisor.ts, `claimAnswerKey`). `answerOutcome` reads that answer the way a first one is read.
 *
 * Pure: no React, no network.
 */
import { explainTopic, intentOf } from './composerIntent.js';

const TOOL_PREFIX = /^\/(?:tool|find|open|book|schedule|draft|start)\b\s*/i;
const MAX = 80;

const clip = (s) => (s.length > MAX ? `${s.slice(0, MAX - 1).trimEnd()}…` : s);
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "/validate/customer-research" → "Validate › Customer research"; null for no page. */
export function pageName(path) {
  const parts = String(path || '').split(/[?#]/)[0].split('/').filter(Boolean);
  if (!parts.length) return null;
  return parts.map((p) => capital(decodeURIComponent(p).replace(/[-_]+/g, ' '))).join(' › ');
}

/**
 * @param {string} text the composer's text
 * @param {{ question?: object|null, spaceName?: string|null }} [ctx]
 *   `question` is the active interview question (null while it is paused); `spaceName` is the open project's name.
 * @returns {{ mode: 'answer'|'message'|'action'|'explain'|'command', label: string, text: string }}
 */
export function sendLabel(text, { question = null, spaceName = null } = {}) {
  const raw = String(text ?? '').trim();
  const q = question;
  const space = typeof spaceName === 'string' && spaceName.trim() ? spaceName.trim() : null;
  const intent = raw ? intentOf(raw, { question: q }) : (q ? 'answer' : 'tool');
  if (intent === 'answer') {
    const page = pageName(q?.page_target);
    const where = [page, space].filter(Boolean).join(' · ');
    return { mode: 'answer', label: 'Answering', text: `${clip(String(q?.prompt || 'this question'))}${where ? ` → ${where}` : ''}` };
  }
  if (intent === 'explain') return { mode: 'explain', label: 'Explain', text: clip(explainTopic(raw) || raw) };
  if (intent === 'command') return { mode: 'command', label: 'Command', text: 'not sent yet' };
  // `tool`: an action when it is a tool prefix or verb, otherwise a message.
  const isAction = raw && (TOOL_PREFIX.test(raw) || intentOf(raw, { question: { id: 'probe' } }) === 'tool');
  if (!isAction) return { mode: 'message', label: 'Message to', text: 'Only you' };
  const what = capital(raw.replace(TOOL_PREFIX, '').trim()) || 'Run a tool';
  return { mode: 'action', label: 'Action', text: `${clip(what)}${space ? ` in ${space}` : ''}` };
}

/** A fresh key for one answer: 8–64 of [A-Za-z0-9_-], what the Worker accepts. */
export function newClientKey(rand = globalThis.crypto) {
  if (rand?.randomUUID) return `ans-${rand.randomUUID()}`;
  return `ans-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * The key to send: the unsent line's own when this is the same text for the same question (a Retry, or Send pressed
 * again on the kept text), else a fresh one.
 */
export function keyFor(unsent, { text, questionId }, fresh = newClientKey) {
  if (unsent && unsent.kind === 'answer' && unsent.key && unsent.text === text && unsent.questionId === questionId) {
    return unsent.key;
  }
  return fresh();
}

/**
 * Read an /answer reply. A `duplicate` is the first write's own answer (`saved_status`); `nextUnknown` says the
 * reply carries no next question (the bookkeeping after the write failed), so the composer asks for it.
 */
export function answerOutcome(r) {
  const duplicate = r?.status === 'duplicate';
  const status = duplicate ? (r?.saved_status || 'saved') : r?.status;
  return { status, duplicate, nextUnknown: Boolean(r?.next_unknown) };
}

/**
 * Send one answer and say what came back: `answered` (`r`, a 2xx body), `handled` (a 422 evidence / schema answer or
 * a 409 Choose project, read by the composer as before) or `unsent` (any other refusal, or no answer from the server:
 * the text stays in the box and Retry sends the same key), with the line's `reason`.
 */
export async function deliverAnswer(send) {
  try {
    return { kind: 'answered', r: await send() };
  } catch (e) {
    const data = e?.data || null;
    const handled = (e?.status === 422 && Boolean(data) && (data.status === 'needs_evidence' || data.status === 'invalid'))
      || (e?.status === 409 && data?.status === 'needs_project');
    return handled ? { kind: 'handled', error: e } : { kind: 'unsent', error: e, reason: unsentReason(e) };
  }
}

/**
 * The line under an unsent message: the refusal's own sentence when the Worker sent one (`message`, or an `error`
 * that is a sentence rather than a code), else what happened, in words we wrote.
 */
export function unsentReason(e) {
  const data = e?.data || null;
  if (typeof data?.message === 'string' && data.message.trim()) return data.message.trim();
  if (typeof data?.error === 'string' && /\s/.test(data.error.trim())) return data.error.trim();
  if (!e || e.status == null || e.status === 0) return 'Not sent: no answer from the server.';
  if (e.status === 423 || e.status === 429 || e.status === 503) return 'Not sent: Eadwyn is not taking answers right now.';
  if (e.status >= 500) return 'Not sent: the server could not take it.';
  return 'Not sent.';
}
