/**
 * D9834 part 3 (#9834, canvas "Eadwyn Rail Shell", ERL-28 to ERL-34): whether Eadwyn can answer the Studio home
 * conversation right now, and what each action does about it. The conversation is the page, so the rail stays a
 * spine on Studio (D5130 Q1 A) and this state is drawn in the conversation itself.
 *
 * Two kinds of action:
 *   - local, which work at once whatever the state: the history, Skip, Copy conversation, scrolling;
 *   - service, which need Eadwyn: Explain and Send (an answer, a message, an "explain …" line or an option).
 *
 * THE STATES (`availabilityReducer`):
 *   checking  no call has answered yet (and `rechecking`, after Retry). Service actions say "checking" and
 *             are not pressable.
 *   up        a call answered. Nothing is drawn.
 *   down      a service call got no answer, or Eadwyn said it is not taking work (`isUnreachable`).
 *             Service actions stay focusable, aria-disabled, with the reason in their name; the typed
 *             answer stays in the box.
 *   back      a call answered after `down`. "Eadwyn is back", said once; the member's next Send clears it.
 *
 * There is no availability read on the Worker yet (#5130's Worker task), so the state is what the
 * conversation's own calls saw: the start, each answer, each Explain, and Retry's progress read.
 */

export const AVAIL = Object.freeze({ CHECKING: 'checking', RECHECKING: 'rechecking', UP: 'up', DOWN: 'down', BACK: 'back' });

export const initialAvailability = AVAIL.CHECKING;

/**
 * Events:
 *   `answered`     a call got an answer, whatever it said;
 *   `sent`         the member's own Send got an answer, which also ends "Eadwyn is back";
 *   `unreachable`  a service call got none, or a not-taking-work refusal;
 *   `retry`        the banner's Retry, which reads again. `rechecking` draws as checking, and its answer
 *                  draws Back, because it follows `down`.
 * A Retry from anything but `down` changes nothing, so a second press never hides a state that is already known.
 */
export function availabilityReducer(state, event) {
  const s = Object.values(AVAIL).includes(state) ? state : initialAvailability;
  const recovering = s === AVAIL.DOWN || s === AVAIL.RECHECKING;
  switch (event?.type) {
    case 'answered':
      return recovering || s === AVAIL.BACK ? AVAIL.BACK : AVAIL.UP;
    case 'sent':
      return recovering ? AVAIL.BACK : AVAIL.UP;
    case 'unreachable':
      return AVAIL.DOWN;
    case 'retry':
      return s === AVAIL.DOWN ? AVAIL.RECHECKING : s;
    default:
      return s;
  }
}

/**
 * A failure that says Eadwyn cannot answer, not that the answer was refused: no response at all (a network
 * error has no status), a timeout, or a not-taking-work status (423, 429, 502, 503, 504). A 4xx refusal of
 * the answer itself (needs evidence, invalid, needs a project) is an answer, and leaves the state alone.
 */
export function isUnreachable(e) {
  if (!e) return false;
  if (e.name === 'AbortError') return false;
  const status = Number.isFinite(e.status) ? e.status : null;
  if (status == null || status === 0) return true;
  return status === 408 || status === 423 || status === 429 || status === 502 || status === 503 || status === 504;
}

/** A service action is pressable only while Eadwyn has answered. */
export function serviceReady(state) {
  return state === AVAIL.UP || state === AVAIL.BACK;
}

export const AVAIL_COPY = Object.freeze({
  down: Object.freeze({
    title: 'Eadwyn is unavailable right now.',
    body: 'Your history is here, and you can copy it or skip a question. Explain and Send need Eadwyn.',
  }),
  checking: Object.freeze({
    title: 'Checking Eadwyn…',
    body: 'History, Skip and copy work now. Explain and Send wait until the check answers.',
  }),
  back: Object.freeze({ title: 'Eadwyn is back.', body: 'Send it when you are ready.' }),
  draftKept: 'Your draft is still here.',
  notSent: 'Not sent. Eadwyn is unavailable; your draft is kept.',
  copied: 'Conversation copied.',
  copyFailed: 'Could not copy. Select the history and copy it instead.',
});

/**
 * The name a service action carries in each state, so the reason is heard on focus (ERL-32): "Explain",
 * "Explain · checking…", "Explain · unavailable"; Send is "Send again · when Eadwyn is back" while down.
 */
export function serviceActionName(action, state) {
  if (serviceReady(state)) return action;
  if (state === AVAIL.CHECKING || state === AVAIL.RECHECKING) return `${action} · checking…`;
  return action === 'Send' ? 'Send again · when Eadwyn is back' : `${action} · unavailable`;
}

/** The banner for a state, or null where none is drawn (`up`). `hasDraft` adds the kept-draft sentence to Back. */
export function bannerFor(state, { hasDraft = false } = {}) {
  if (state === AVAIL.DOWN) return { tone: 'down', glyph: '!', ...AVAIL_COPY.down, retry: true };
  if (state === AVAIL.CHECKING || state === AVAIL.RECHECKING) return { tone: 'checking', glyph: '◌', ...AVAIL_COPY.checking, retry: false };
  if (state === AVAIL.BACK) {
    return { tone: 'back', glyph: '✓', title: AVAIL_COPY.back.title, body: hasDraft ? `${AVAIL_COPY.draftKept} ${AVAIL_COPY.back.body}` : '', retry: false };
  }
  return null;
}

/**
 * The history as plain text, for Copy conversation: one line per message, "Eadwyn:" or "You:", in order. Lines
 * still sending or not sent are left out (they are not in the history yet), and so are tool envelopes.
 */
export function conversationText(messages) {
  if (!Array.isArray(messages)) return '';
  return messages
    .filter((m) => m && (m.role === 'assistant' || m.role === 'user') && !m.sending && !m.unsent)
    .map((m) => [m.role === 'user' ? 'You' : 'Eadwyn', String(m.content ?? '').trim()])
    .filter(([, t]) => t)
    .map(([who, t]) => `${who}: ${t}`)
    .join('\n\n');
}

/**
 * A docs link named for its target (ERL-31): "Learn about <subject>", never a bare "Learn" repeated beside every
 * question. Null when there is no subject to name, and the caller then draws no link.
 */
export function learnLinkLabel(subject) {
  const s = String(subject ?? '').replace(/\s+/g, ' ').trim();
  return s ? `Learn about ${s}` : null;
}
