// D4494: Inbox display facts and the explicit mail confirmation/send boundary.
export const INBOX_EMPTY = 'No replies yet.';
export const INBOX_EMPTY_NOTE = 'Replies to your emails appear here when your mailbox allows reading.';
export const INBOX_REFUSED = 'Use your own account to read replies.';
export const INBOX_REFUSED_NOTE = 'Replies are private to the venture’s members. A support session never opens them.';
export const REPLY_ACCEPT_NOTE = 'Accept puts it in the composer. Nothing is sent until you press Send.';
const LABELS = { email: 'Email', linkedin: 'LinkedIn', whatsapp: 'WhatsApp', telegram: 'Telegram', sms: 'SMS', voice: 'Voice' };
export const channelLabel = (channel) => Object.hasOwn(LABELS, channel) ? LABELS[channel] : 'Contact log';
export const threadName = (thread) => [thread?.contact?.organization, thread?.contact?.name].filter(Boolean).join(' · ') || 'Not recorded';
export const unreadCount = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
export const bubbleDirection = (message) => message?.direction === 'outbound' ? 'outbound' : 'inbound';
export function messageTime(value) {
  if (!value) return 'Not recorded';
  const date = new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z');
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date) : 'Not recorded';
}
export function acceptedReply(proposal) {
  // #4488 owns the proposal shape; no arbitrary non-reply proposal can fill a recipient's composer.
  const value = proposal?.decided_payload ?? proposal?.payload ?? proposal;
  const kind = value?.kind;
  const text = value?.text ?? value?.body;
  return kind === 'reply' && typeof text === 'string' && text.trim() ? text : null;
}
/** D10824: the open reply proposals recorded for this prospect. One with no recorded prospect is never guessed into a thread. */
export const repliesFor = (rows, contactUid) => (Array.isArray(rows) ? rows : []).filter((p) => p?.status === 'proposed' && !!contactUid && p.payload?.contact_uid === contactUid && acceptedReply(p) != null);
/** A placed suggestion goes under what the member already wrote; it never replaces it. */
export const placeReply = (current, reply) => (current.trim() ? `${current.trimEnd()}\n\n${reply}` : reply);
/** The Worker's own refusal of a support session, which is not a failed read. */
export const readRefused = (error) => error?.status === 403 && error?.code === 'support_session_refused';
/** DS8's "Other channels": the ones it draws, any other channel with recorded replies, and Email while no mailbox can be read. */
export const otherChannels = (channels) => (channels ?? []).filter((c) => ['linkedin', 'whatsapp', 'telegram'].includes(c.channel) || (c.channel === 'email' ? c.state === 'not_connected' : c.state === 'recorded'));
export const channelState = (state) => (state === 'connected' ? 'Connected' : state === 'recorded' ? 'Recorded replies' : 'Not connected');
export const bookingHref = (contactUid) => '/calendar?new=1&with=' + encodeURIComponent(String(contactUid));
export function replySubject(thread) {
  const subject = [...(thread?.messages ?? [])].reverse().find((m) => m.subject)?.subject;
  return subject ? /^re:/i.test(subject) ? subject : 'Re: ' + subject : '';
}
/** Called only after the composer's final confirmation. Accept and draft never reach this helper. */
export async function sendConfirmedReply(api, { accountUid, recipient, subject, body }) {
  if (!accountUid || !recipient || !subject?.trim() || !body?.trim()) throw new Error('Complete the reply before sending.');
  const confirmation = await api.confirmSend(accountUid);
  if (!confirmation?.nonce) throw new Error('The send could not be confirmed. Try again.');
  const result = await api.send({ account_uid: accountUid, to: recipient, subject: subject.trim(), body, nonce: confirmation.nonce });
  if (typeof result?.sent?.uid !== 'string' || !result.sent.uid) throw new Error('The send result could not be verified. Check your mailbox.');
  return result;
}
