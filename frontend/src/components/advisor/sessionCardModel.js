/**
 * D9280 (#9280): the pure rules of a recording in the Eadwyn chat (D9274, REC1 to REC3). `RecordSession.jsx`,
 * `SessionCard.jsx`, `useChatRecordings.js` and the tests read them; nothing here fetches or renders.
 *
 * A conversation proposes; the member decides. "Accept all" is this card's waiting findings and nothing else
 * (owner's answer A to D9274 Q4), and "Build from this" only opens a module's own form with a draft in it.
 */
import { pillVariant } from '../../lib/activeRecording.js';
import { groupByModule, placementText } from '../../pages/founder/InterviewReview.jsx';
import { ENTRIES } from '../../lib/commands/registry.js';
import { MODULES } from '../../pages/cycles/modules.js';

/** What a chat recording is, as D9279 stores it. */
export const PURPOSES = [
  { value: 'team_meeting', label: 'Team meeting' }, { value: 'founder_notes', label: 'Founder notes' }, { value: 'call', label: 'Call' },
];
export const purposeWord = (p) => PURPOSES.find((x) => x.value === p)?.label || 'Recording';

/** The notetaker's transcription model, as Record a session sends it (D1346). */
const NOTETAKER_MODEL = '@cf/deepgram/nova-3';

/**
 * The setup call. The tick is the recorder saying everyone agreed before the recording, so its method is
 * `pre_agreed`. A call recorded here is this device's microphone with the call on speaker (`phone`, D1358).
 */
export function openBody({ projectId, title, purpose, clientKey, link = null, platform = null }) {
  return {
    project_id: Number(projectId), kind: 'conversation', title: String(title || '').trim(), purpose, client_key: clientKey,
    consent: { status: 'given', method: 'pre_agreed' }, live_model: null,
    ...(platform
      ? { channel: 'video', call_provider: platform, meeting_url: String(link).trim(), final_model: NOTETAKER_MODEL }
      : { channel: purpose === 'call' ? 'phone' : 'in_person' }),
  };
}

/** What still keeps Start off, in one sentence, or null. */
export function startBlock({ title, consent }) {
  if (!String(title || '').trim()) return 'Give the recording a title to start.';
  if (!consent) return 'Tick that everyone being recorded has agreed to start. Nothing records until then.';
  return null;
}

/** The month's allowance as a line, or null when the plan sets none or it was not read. */
export function allowanceLine(allowance, projectName) {
  if (!allowance || allowance.limit == null || !Number.isFinite(Number(allowance.used))) return null;
  return `Chat recordings this month: ${allowance.used} of ${allowance.limit} for ${projectName}. Customer interviews count separately.`;
}

const LIVE = { recording: 'recording', paused: 'paused', offline: 'offline', processing: 'processing', failed: 'failed', ready: 'ready', blocked: 'blocked', refused: 'refused', share: 'starting' };

/**
 * Where a recording stands. This tab's own recorder answers first, when it holds this session; otherwise the
 * Worker's read does, so a card found again after a reload says what is stored and never "Recording" by habit.
 */
export function stageOf(item, live = null) {
  const s = item?.session;
  if (live?.session && s && String(live.session.id) === String(s.id)) return LIVE[pillVariant(live)] || 'starting';
  const p = item?.processing;
  if (p?.stage === 'failed' || (p?.stale && p.stage !== 'done')) return 'failed';
  if (p?.stage === 'done') return 'ready';
  if (p?.stage) return 'processing';
  if (s?.submitted_via === 'meeting_bot' && s.status === 'draft') return 'joining';
  if (s?.status === 'recording' || s?.status === 'paused') return s.submitted_via === 'meeting_bot' ? 'notetaker' : 'elsewhere';
  if (['transcribed', 'structured', 'reviewed'].includes(s?.status)) return 'ready';
  if (s?.status === 'transcribing') return 'processing';
  return 'stopped';
}

/** Each stage's word, its glyph (colour never carries it alone), and which of the three steps it sits on. */
export const STAGES = {
  starting: { word: 'Starting', glyph: '◷', step: 0 },
  recording: { word: 'Recording', glyph: '●', step: 0 },
  paused: { word: 'Paused', glyph: '‖', step: 0 },
  offline: { word: 'Offline', glyph: '!', step: 0 },
  blocked: { word: 'Microphone blocked', glyph: '!', step: 0 },
  refused: { word: 'Did not start', glyph: '!', step: 0 },
  joining: { word: 'Notetaker joining', glyph: '◷', step: 0 },
  notetaker: { word: 'Notetaker recording', glyph: '●', step: 0 },
  elsewhere: { word: 'Open in another tab', glyph: '◷', step: 0 },
  processing: { word: 'Processing', glyph: '◷', step: 1 },
  failed: { word: 'Processing stopped', glyph: '!', step: 1 },
  stopped: { word: 'Stopped', glyph: '—', step: 1 },
  ready: { word: 'Ready', glyph: '✓', step: 2 },
};
/** The stages the Worker moves on its own, so the card reads the session again while in one. */
export const MOVING = new Set(['joining', 'notetaker', 'elsewhere', 'processing']);

/** The summary's words: the digest's overview, else the older summary's sentences, else null. */
export function summaryWords(read) {
  const rows = read?.digest?.overview?.length ? read.digest.overview : read?.summary?.sentences;
  const text = (Array.isArray(rows) ? rows : []).map((x) => String(x?.text || '').trim()).filter(Boolean).join(' ');
  return text || null;
}

const KIND = {
  demand_signal: 'Demand signal', competitor_mention: 'Competitor mention', quotable_line: 'Quotable line', experiment_idea: 'Experiment idea',
  hypothesis_new: 'Hypothesis', evidence: 'Evidence', market_fact: 'Market fact', firmographic: 'Customer detail', job_to_be_done: 'Job to be done',
  alternative: 'Alternative', budget: 'Budget', timing: 'Timing', urgency: 'Urgency', buying_trigger: 'Buying trigger', objection: 'Objection',
  follow_up: 'Follow-up', decision: 'Decision', prototype_ask: 'Prototype ask', interview_summary: 'Summary line', verdict_contribution: 'For the verdict',
};
const moduleOf = (slug) => MODULES.validate.find((m) => m.slug === slug) || null;

/** The findings the card lists: the latest run of each source, as the review lists them. */
export function findingsOf(read) {
  return groupByModule(read).flatMap((g) => g.placements).map((p) => ({
    id: p.id, kind: p.kind, status: p.status, word: KIND[p.kind] || 'Finding', text: placementText(p),
    quote: p.cite?.source_deleted ? (p.cite.source_note || 'Deleted at the source.') : (p.cite?.quote || null),
    module: moduleOf(p.slug)?.name || null, slug: p.slug || null, canAccept: p.can_accept === true, payload: p.edited_payload || p.payload || {},
  }));
}
export const waitingOf = (findings) => findings.filter((f) => f.status === 'pending');
/** What "Accept all" sends: this card's waiting findings that have somewhere to go, at most the Worker's 50. */
export const acceptAllIds = (findings) => waitingOf(findings).filter((f) => f.canAccept).map((f) => f.id).slice(0, 50);

/** A finding's receipt in the thread: only an accept that the module's writer answered leaves one. */
export function findingReceipt({ finding, session, who, at }) {
  return {
    title: `${finding.word} placed`,
    text: `${finding.text}${finding.module ? ` · Validate › ${finding.module}` : ''}`,
    by: `Accepted by ${who || 'you'}${at ? ` · ${at}` : ''}`,
    href: finding.slug ? `/validate/${finding.slug}?project_id=${encodeURIComponent(session.project_id)}` : null,
  };
}

const first = (findings, kinds) => findings.find((f) => f.status !== 'discarded' && kinds.includes(f.kind)) || null;
const cut = (text, n) => { const t = String(text || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/**
 * "Build from this": the forms this session has something for, each with the draft it opens with. Only words the
 * session holds are filled; a field it says nothing about stays the form's own. A conversation never proposes a
 * segment (owner's answer A on #9279): its form opens with the summary as context and no name.
 */
export function buildChoices({ summary, findings }) {
  const out = [];
  const add = (id, why, draft) => { const entry = ENTRIES.find((e) => e.id === id); if (entry) out.push({ entry, why, draft }); };
  const job = first(findings, ['job_to_be_done']);
  if (summary || job) add('validate.ideal-customer-profile.create-segment', summary ? 'prefilled from the summary' : 'prefilled from a finding', { ...(summary ? { context: cut(summary, 1000) } : {}), ...(job ? { job_to_be_done: job.payload.job } : {}) });
  const signal = first(findings, ['demand_signal']);
  if (signal) add('validate.demand-signals.record-signal', 'prefilled from a finding', { kind: signal.payload.signal, status: 'to_confirm' });
  const rival = first(findings, ['competitor_mention', 'alternative']);
  if (rival) add('validate.market-intelligence.add-competitor', `prefilled: ${rival.payload.name}`, { company: cut(rival.payload.name, 120), ...(rival.payload.context ? { why: rival.payload.context } : {}) });
  const claim = first(findings, ['hypothesis_new', 'experiment_idea']);
  if (claim) add('validate.experiments.create-hypothesis', 'prefilled from a finding', { claim: cut(claim.payload.claim || claim.payload.title, 500), ...(claim.payload.disproof ? { disproof: claim.payload.disproof } : {}) });
  return out;
}
