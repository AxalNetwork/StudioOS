import { BOT_FAILURE_DETAIL } from '../durable-objects/meeting-bot-run';
import { botParticipants } from '../services/meetingBotParticipants';
import { BotError, dispatchBot, sessionBot, botControl, botView, stopSessionBot } from '../services/meetingBots';
/**
 * D657 — interview sessions on Validate: record, transcribe live and in full,
 * mark, review, delete. Mounted on `/api/founder/validate` beside
 * `founder_validate.ts`, whose paths it does not share.
 *
 *   GET    /sessions/models                 the live and final speech-to-text models, priced
 *   POST   /sessions                        D685: set up in one call (Who, How, Transcript, Consent)
 *   POST   /interviews/:id/sessions         open a session on an interview
 *   PUT    /sessions/:id/points/:pointId    D685: tick or untick a talking point
 *   POST   /sessions/:id/finish             D685: the chunks to expect; queues processing
 *   POST   /sessions/:id/process            D685: retry a failed or stale run
 *   POST   /sessions/:id/summarise          D685: the summary, run again
 *   GET    /interviews/:id/sessions         the interview's sessions
 *   GET    /sessions/:id                    one session: segments, marks, chunks
 *   PATCH  /sessions/:id/consent            record consent to record
 *   POST   /sessions/:id/{start,pause,resume,stop}
 *   PUT    /sessions/:id/chunks/:seq        one audio chunk, idempotent by seq
 *
 * D872 (#2519) — a call recording uploaded as a file. Both opening routes take
 * `{ source: 'upload', attestation: { agreed: true, method }, duration_ms }`:
 * the founder's word that everyone recorded agreed (verbal | written |
 * pre_agreed) is the session's consent, with its method and time; the session
 * opens `stopped` (`submitted_via 'upload'`, nothing live), takes the
 * uploader's 16 kHz mono WAV parts on the chunk route up to 3 hours, and
 * `/finish` runs the recorder's pipeline. `frontend/src/lib/recordingUpload.js`.
 *   GET    /sessions/active                 D685: the caller's recordings in flight
 *   GET    /meetings/setup                  D875: the Zoom and Google Meet setup, step by step, from stored rows
 *   GET    /meetings/upcoming               D875: the caller's calendar calls in the next 14 days, not yet attached
 *   GET    /meetings/calls?project_id=      D878: one venture's calls (Zoom, Meet, uploads, the bot), each with its audio
 *   POST   /sessions/:id/marks              mark a moment (D685: gated, client_key, capped)
 *   GET    /sessions/:id/live               WebSocket: the live transcript
 *   POST   /sessions/:id/transcribe         the final transcript
 *   PATCH  /sessions/:id/segments/:segId    assign a passage's speaker
 *   PATCH  /sessions/:id/speakers           D878: { from, to } renames one speaker in every passage
 *   GET    /sessions/:id/receipt            what each job cost, and the budget left
 *   GET    /sessions/:id/audio              one signed download per recorded chunk (D690)
 *   DELETE /sessions/:id                    the session, its audio and its transcript
 *   DELETE /sessions/:id/audio              D877: the audio only; the transcript stays
 *   GET    /sessions/audio-retention        D877: how long the caller's call audio is kept
 *   PUT    /sessions/audio-retention        D877: { days: 1..3650 | null } (null keeps it until deleted)
 *
 * A session belongs to a `discovery_interviews` row, so a Spin-Out Lab
 * venture's interviews (ordinary `projects` rows) get sessions with no
 * Lab-specific code. Every route but the model list is gated on `canWrite`,
 * the venture's own founder or an admin: a session holds a recording of
 * someone else's voice, so nobody reads it who could not write it.
 */
import { readTranslation } from '../services/sessionTranslation';
import { Hono } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { canWrite, type ProjectRef } from './_founder_validate_helpers';
import { budgetRefusalMessage, estimateCostUsd } from '../services/aiRouter';
import * as aiBudget from '../services/aiBudget';
import {
  AUDIO_CHANNELS, AUDIO_PREFIX, CHANNELS, CHUNK_MIME, CONSENT, CONSENT_METHODS, CONVERSATION_PURPOSES, CONVERSATION_SENTENCES, SESSION_KINDS, MAX_CHUNK_BYTES, MAX_CHUNKS, MAX_UPLOAD_MS,
  TRANSITIONS, UPLOAD_ATTESTATIONS, UPLOAD_BYTES_PER_SECOND, UPLOAD_SOURCE, WAV_HEADER_BYTES, consentBlocks, deleteSession, deleteSessionAudio,
  isUploadWav, listChunks, loadSession, putChunk, recordReceipt, sessionHasAudio, replaceWithFinal, transition,
  type SessionRow, type StoredSegment,
} from '../services/interviewSessions';
import { DEFAULT_FINAL_MODEL, DEFAULT_LIVE_MODEL, isChoosable, listSttModels } from '../services/sttModels';
import {
  DEFAULT_CALL_AUDIO_RETENTION_DAYS, MAX_RETENTION_DAYS, MIN_RETENTION_DAYS, retentionFor, setRetention, validRetention,
} from '../services/callAudioRetention';
import { WHISPER_TURBO } from '../services/sttFormats';
import { holdBlock, liveChoice, openLiveRelay } from '../services/liveTranscription';
import { memberPlanTier } from '../services/ai/drawJobs';
import { railFor } from '../util/railContext';
import {
  SETUP_CHANNELS, activeSessionOf, callRefusal, interviewCard, languageFor, listPoints, markInterviewHeld,
  pointStatements, sessionExtras,
} from '../services/sessionSetup';
import { setInterviewStage } from '../services/validateWriters';
import {
  CUSTOMER_RESEARCH_PAGE, DIGEST_OPTIONS, DIGEST_PAGE, TRANSCRIBE_OPTIONS, afterChunkStored, chunkAudioMinutes, finishSession, isStale, processingOf, recoverSession, summaryOf, transcribeChunk,
} from '../services/interviewProcessing';
import { consentRefusal, digestConsentRefusal, modelFrom, processingBusy, refusedBody, refusedStatus } from './founder_validate_structure';
import { digestSession, withdrawDigest } from '../services/validateEngine';
import { activeSessionsOf } from '../services/sessionSweeper';
import { conversationAllowance, conversationCapRefusal, interviewCapRefusal } from '../middleware/requireTier';
import { logCycleWriteStatement } from '../services/cycleActivity';
import { QUOTE_WITHHELD } from '../services/cycleValidate';
import { redactContacts, redactSummaryJson, redactSummaryValue } from '../services/contactRedaction';
import { mintDownloadToken } from '../services/signedDownload';
import { consentForSession } from '../services/channels/consent';
import { meetingSetup, upcomingCalls } from '../services/channels/meetingSetup';
import { callList } from '../services/channels/callList';
import { MEETING_ERRORS, MeetingProviderError } from '../services/channels/meetings';
import { assertStorageRoom } from '../services/storageRoom';

import { parseOutputs, outputPreferences, preferenceStatement, quoteOutputs, outputStates, retryOutput, isCallOutput } from '../services/callOutputs';

const sessions = new Hono<{ Bindings: Env }>();

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json' },
});
const notFound = (what: string) => json({ detail: `${what} not found` }, 404);

type Owner = { id: number; project_id: number; interviewee_name: string | null };

/** The interview, its project and the caller, or the Response that refuses them. */
async function scopeInterview(c: any, interviewId: number): Promise<{ user: User; interview: Owner } | Response> {
  if (!Number.isSafeInteger(interviewId) || interviewId <= 0) return json({ detail: 'Invalid interview id' }, 400);
  const user = (await requireAuth(c)) as User;
  const interview = await c.env.DB.prepare(
    'SELECT id, project_id, interviewee_name FROM discovery_interviews WHERE id = ?',
  ).bind(interviewId).first() as Owner | null;
  if (!interview) return notFound('Interview');
  const project = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?')
    .bind(interview.project_id).first() as ProjectRef | null;
  if (!project) return notFound('Project');
  // D685 — 404, not 403: another member learns nothing, not even that the
  // interview exists.
  if (!canWrite(project, user)) return notFound('Interview');
  return { user, interview };
}

/** The session, its interview and the caller, or the refusal. */
async function scopeSession(c: any): Promise<{ user: User; session: SessionRow; interview: Owner } | Response> {
  const session = await loadSession(c.env, Number(c.req.param('id')));
  if (!session) {
    await requireAuth(c);
    return notFound('Session');
  }
  const s = await scopeInterview(c, session.interview_id);
  if (s instanceof Response) return s;
  return { ...s, session };
}

/** D5353 — an inserted session is not usable until the atomic setup batch stamped it complete. */
function incompleteSetup(session: SessionRow): Response | null {
  return session.setup_complete_at ? null : json({
    detail: 'setup_incomplete',
    message: 'This session setup has not finished. Finish setup or delete it before recording.',
    session_id: session.id,
  }, 409);
}

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

// ---------------------------------------------------------------------------
// The model list
// ---------------------------------------------------------------------------

sessions.get('/sessions/models', async (c) => {
  await requireAuth(c);
  return json(listSttModels());
});

// D685 §5.6 — the caller's own recordings in flight, for the pill and the
// recovery on app load. Declared above `/sessions/:id` so "active" is never
// read as an id. Filtered on the caller, not on a project scope.
// D4412: per-member/project choices and a read-only price, before :id routes.
sessions.get('/sessions/outputs', async (c) => {
  const user = (await requireAuth(c)) as User;
  const projectId = Number(c.req.query('project_id'));
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return json({ detail: 'project_id_required' }, 400);
  const project = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?').bind(projectId).first<ProjectRef>();
  if (!project || !canWrite(project, user)) return notFound('Project');
  let selected;
  try { selected = c.req.query('outputs') == null ? await outputPreferences(c.env, user.id, projectId) : parseOutputs(JSON.parse(c.req.query('outputs')!)); }
  catch { return json({ detail: 'invalid_outputs' }, 400); }
  if (!selected) return json({ detail: 'invalid_outputs' }, 400);
  const minutes = Number(c.req.query('minutes') || 30);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 180) return json({ detail: 'invalid_duration' }, 400);
  return json({ outputs: selected, quote: await quoteOutputs(c.env, user.id, selected, minutes) });
});
sessions.post('/sessions/:id/outputs/:output/retry', async (c) => {
  const s = await scopeSession(c); if (s instanceof Response) return s;
  const output = c.req.param('output');
  if (s.session.created_by_user_id !== s.user.id || s.session.consent_status !== 'given') return notFound('Session');
  if (!isCallOutput(output)) return json({ detail: 'invalid_output' }, 400);
  await retryOutput(c.env, s.session.id, output);
  return json({ outputs: await outputStates(c.env, s.session) });
});

sessions.get('/sessions/active', async (c) => {
  const user = (await requireAuth(c)) as User;
  return json({ items: await activeSessionsOf(c.env, user.id) });
});

// D9280 (#9280) — the caller's own chat recordings in one venture, newest first, for the cards in the Eadwyn chat
// and their recovery after a reload, with the month's allowance the Record step says. A recording is its recorder's:
// another writer of the venture is never listed one here. A draft never started is not a recording; one the
// notetaker is joining is. Ten at a time: `before` is the last id shown, and `more` says older ones wait (part 2,
// Validate's list). Declared above `/sessions/:id`, as `active` is.
const CONVERSATIONS_PAGE = 10; // the read asks for one more, to know whether older ones wait
sessions.get('/sessions/conversations', async (c) => {
  const user = (await requireAuth(c)) as User;
  const projectId = Number(c.req.query('project_id'));
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return json({ detail: 'project_id_required' }, 400);
  const project = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?').bind(projectId).first() as ProjectRef | null;
  if (!project || !canWrite(project, user)) return notFound('Project');
  const asked = c.req.query('before');
  const before = asked === undefined ? Number.MAX_SAFE_INTEGER : Number(asked);
  if (!Number.isSafeInteger(before) || before <= 0) return json({ detail: 'before_invalid' }, 400);
  const rows = await c.env.DB.prepare(
    `SELECT * FROM interview_sessions
      WHERE project_id = ? AND created_by_user_id = ? AND id < ? AND kind = 'conversation' AND setup_complete_at IS NOT NULL
        AND (status <> 'draft' OR submitted_via = 'meeting_bot')
      ORDER BY id DESC LIMIT 11`,
  ).bind(projectId, user.id, before).all<SessionRow>();
  const found = rows.results || [];
  return json({
    more: found.length > CONVERSATIONS_PAGE,
    items: found.slice(0, CONVERSATIONS_PAGE).map((s) => ({ session: s, processing: processingOf(s) })),
    allowance: await conversationAllowance(c.env, user.id, projectId),
  });
});

// D877 (#2524) — how long the caller's call audio is kept. Declared above
// `/sessions/:id` so "audio-retention" is never read as an id. The member's
// own setting; `days: null` keeps the audio until they delete it.
sessions.get('/sessions/audio-retention', async (c) => {
  const user = (await requireAuth(c)) as User;
  const r = await retentionFor(c.env, user.id);
  return json({ ...r, default_days: DEFAULT_CALL_AUDIO_RETENTION_DAYS, min_days: MIN_RETENTION_DAYS, max_days: MAX_RETENTION_DAYS });
});

sessions.put('/sessions/audio-retention', async (c) => {
  const user = (await requireAuth(c)) as User;
  const body = await c.req.json().catch(() => null) as { days?: unknown } | null;
  if (!body || !('days' in body) || !validRetention(body.days)) {
    return json({ detail: 'invalid_retention', message: `Choose a number of days from ${MIN_RETENTION_DAYS} to ${MAX_RETENTION_DAYS}, or keep the audio until you delete it.` }, 400);
  }
  return json(await setRetention(c.env, user.id, body.days));
});

// D875 (#2522) — Meeting Capture: is the caller set up for Zoom and Google
// Meet, and which of their own upcoming calls can be attached to an interview.
// The setup read calls no provider; the upcoming read reads only the caller's
// own primary calendar, and answers title, time, provider and link.
sessions.get('/meetings/setup', async (c) => {
  const user = (await requireAuth(c)) as User;
  return json(await meetingSetup(c.env, user.id));
});

// D878 (#2525) — Record a session › Calls: one venture's calls across its
// interviews, for the Calls and Retention boards. Scoped as every session
// route is (`canWrite`); another member's venture answers 404.
sessions.get('/meetings/calls', async (c) => {
  const user = (await requireAuth(c)) as User;
  const projectId = Number(c.req.query('project_id'));
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return json({ detail: 'project_id_required' }, 400);
  const project = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?').bind(projectId).first() as ProjectRef | null;
  if (!project || !canWrite(project, user)) return notFound('Project');
  return json(await callList(c.env, projectId));
});

sessions.get('/meetings/upcoming', async (c) => {
  const user = (await requireAuth(c)) as User;
  try {
    return json(await upcomingCalls(c.env, user.id));
  } catch (e) {
    if (!(e instanceof MeetingProviderError)) throw e;
    const status = e.retryable ? 503 : /_(not_connected|reconnect)$/.test(e.code) ? 409 : 502;
    return json({ detail: e.code, message: MEETING_ERRORS[e.code] }, status);
  }
});

// D886 B1: all bot controls stay behind the session's normal tenant scope.
const botFailure = (e: unknown) => e instanceof BotError
  ? json(e.body(), e.status)
  : json({ code: 'bot_unavailable', detail: 'The meeting bot is temporarily unavailable.', message: 'The meeting bot is temporarily unavailable.' }, 503);

sessions.post('/sessions/:id/bot', async (c) => {
  const scoped = await scopeSession(c); if (scoped instanceof Response) return scoped;
  if (scoped.session.created_by_user_id !== scoped.user.id) return notFound('Session');
  const unfinished = incompleteSetup(scoped.session); if (unfinished) return unfinished;
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ code: 'invalid_body', message: 'Provide a meeting link.' }, 400);
  try { return json({ bot: await dispatchBot(c.env, scoped.user, scoped.session, body) }, 202); }
  catch (e) { return botFailure(e); }
});
sessions.get('/sessions/:id/bot', async (c) => {
  const scoped = await scopeSession(c); if (scoped instanceof Response) return scoped;
  if (scoped.session.created_by_user_id !== scoped.user.id) return notFound('Session');
  if (!c.env.MEETING_BOT_RUN) return json({ code: 'bot_unavailable', message: 'The meeting bot is not set up here.' }, 503);
  try {
    const run = await sessionBot(c.env, scoped.session.id, scoped.user.id);
    if (!run) return json({bot:null});
    const response=await botControl(c.env,run.uid,'init');
    if (!response.ok) return botFailure(new BotError(503,'bot_unavailable','The meeting bot is temporarily unavailable.'));
    const detail = await c.env.DB.prepare('SELECT failure_detail FROM meeting_bots WHERE uid = ?')
      .bind(run.uid).first<{ failure_detail: string | null }>();
    return json({ bot: { ...await response.json() as Record<string, unknown>,
      failure_detail: typeof detail?.failure_detail === 'string' && BOT_FAILURE_DETAIL.test(detail.failure_detail) ? detail.failure_detail : null } });
  } catch (e) { return botFailure(e); }
});
// D886 B7: identities are a separate creator-only read, never the content-free status DTO.
sessions.get('/sessions/:id/bot/participants', async (c) => {
  const scoped = await scopeSession(c); if (scoped instanceof Response) return scoped;
  if (scoped.session.created_by_user_id !== scoped.user.id) return notFound('Session');
  try { return json(await botParticipants(c.env, scoped.session.id, scoped.user.id)); }
  catch (e) { return botFailure(e); }
});
sessions.post('/sessions/:id/bot/stop', async (c) => {
  const scoped = await scopeSession(c); if (scoped instanceof Response) return scoped;
  if (scoped.session.created_by_user_id !== scoped.user.id) return notFound('Session');
  try {
    await stopSessionBot(c.env, scoped.session.id, scoped.user.id, true);
    const run = await sessionBot(c.env, scoped.session.id, scoped.user.id);
    return json({ bot: run ? botView(run) : null });
  } catch (e) { return botFailure(e); }
});

// ---------------------------------------------------------------------------
// Opening a session
// ---------------------------------------------------------------------------

/**
 * Text chat and manual entry record no audio: their messages arrive with the
 * request and become `final` segments at once, each with its author and time.
 */
function messagesToSegments(raw: unknown): StoredSegment[] | null {
  if (!Array.isArray(raw)) return null;
  const out: StoredSegment[] = [];
  for (const m of raw.slice(0, 2000)) {
    const body = text(m?.text, 8000);
    if (!body) continue;
    const at = Number(m?.at_ms);
    out.push({
      start_ms: Number.isSafeInteger(at) && at >= 0 ? at : null,
      end_ms: null,
      speaker_label: text(m?.author, 80) || 'Speaker ?',
      speaker_raw: null,
      text: body,
    });
  }
  return out;
}

/**
 * Open a session on an interview the caller may write (D657, widened by D685
 * §5.1). Shared by the setup call and the per-interview route, so the two
 * cannot disagree on a rule. Every value is checked before anything is
 * written; the refusal is a Response.
 */
type OpenPlan = {
  channel: string; audio: boolean; consent: string; method: string; liveModel: string | null; finalModel: string | null;
  language: string | null; callProvider: string | null; meetingUrl: string | null; clientKey: string | null;
  messages: StoredSegment[] | null; quoteConsent: boolean;
  /** D872: a call recording uploaded as a file, and its declared length. */
  upload: { durationMs: number } | null;
};

/** D872 (#2519): the attestation an upload needs, in the founder's words. */
const ATTESTATION_SENTENCE = 'Confirm that everyone recorded agreed (out loud, in writing, or beforehand) before uploading.';

/**
 * D872 — an upload's own checks, before anything is written: an audio
 * channel, the founder's attestation, and a length within the cap. The
 * attestation is the session's recording consent, with its method and time,
 * as a member's word is on a forwarded recording (D754 way B).
 */
function planUpload(body: any, audio: boolean): { method: string; durationMs: number } | Response {
  if (!audio) return json({ detail: 'upload_needs_audio_channel', accepted: [...AUDIO_CHANNELS] }, 400);
  const method = String(body?.attestation?.method || '');
  if (body?.attestation?.agreed !== true || !(UPLOAD_ATTESTATIONS as readonly string[]).includes(method)) {
    return json({ detail: 'attestation_required', message: ATTESTATION_SENTENCE, accepted: UPLOAD_ATTESTATIONS }, 400);
  }
  const durationMs = Number(body?.duration_ms);
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) return json({ detail: 'duration_required', message: 'The recording\'s length could not be read.' }, 400);
  if (durationMs > MAX_UPLOAD_MS) {
    return json({ detail: 'upload_too_long', message: 'A recording can be at most 3 hours long. Trim it, or upload it in parts.', max_ms: MAX_UPLOAD_MS }, 413);
  }
  return { method, durationMs };
}

function planSession(body: any, legacy: boolean): OpenPlan | Response {
  const channel = String(body?.channel || '');
  const offered: readonly string[] = legacy ? CHANNELS : SETUP_CHANNELS;
  if (!offered.includes(channel)) return json({ detail: 'invalid_channel', accepted: offered }, 400);
  const audio = AUDIO_CHANNELS.has(channel);
  if (body?.outputs !== undefined && (!audio || parseOutputs(body.outputs) === null)) return json({ detail: 'invalid_outputs' }, 400);

  if (body?.source != null && body.source !== UPLOAD_SOURCE) return json({ detail: 'invalid_source', accepted: [UPLOAD_SOURCE] }, 400);
  if (body?.source === UPLOAD_SOURCE) {
    const up = planUpload(body, audio);
    if (up instanceof Response) return up;
    const finalModel = String(body?.final_model || DEFAULT_FINAL_MODEL);
    if (!isChoosable(finalModel, 'final')) return json({ detail: 'model_not_offered', model: finalModel, kind: 'final' }, 400);
    const lang = languageFor(body?.language, null);
    if (!lang.ok) return json({ detail: 'invalid_language', message: lang.message }, 400);
    return {
      channel, audio, consent: 'given', method: up.method, liveModel: null, finalModel, language: lang.language,
      callProvider: null, meetingUrl: null, clientKey: text(body?.client_key, 100), messages: null, quoteConsent: false,
      upload: { durationMs: up.durationMs },
    };
  }

  const consent = audio ? String(body?.consent?.status || 'not_recorded') : 'not_recorded';
  if (!(CONSENT as readonly string[]).includes(consent)) return json({ detail: 'invalid_consent', accepted: CONSENT }, 400);
  const method = consent === 'given' ? String(body?.consent?.method || '') : '';
  if (consent === 'given' && !(CONSENT_METHODS as readonly string[]).includes(method)) {
    return json({ detail: 'consent_method_required', accepted: CONSENT_METHODS }, 400);
  }
  // A text session records no audio, so it has no recording consent. A method
  // picked there is consent to QUOTE the chat (D685 §5.1.4).
  const quoteConsent = channel === 'text' && (CONSENT_METHODS as readonly string[]).includes(String(body?.consent?.method || ''));

  const callProvider = text(body?.call_provider, 40);
  const meetingUrl = text(body?.meeting_url, 500);
  const refusal = callRefusal(channel, callProvider, meetingUrl);
  if (refusal) return json({ detail: 'invalid_call', message: refusal }, 400);

  // `live_model: null` is "Live transcript off": no socket, no cost.
  let liveModel: string | null = null;
  let finalModel: string | null = null;
  if (audio) {
    liveModel = body?.live_model === null ? null : String(body?.live_model || DEFAULT_LIVE_MODEL);
    if (liveModel && !isChoosable(liveModel, 'live')) return json({ detail: 'model_not_offered', model: liveModel, kind: 'live' }, 400);
    finalModel = String(body?.final_model || DEFAULT_FINAL_MODEL);
    if (!isChoosable(finalModel, 'final')) return json({ detail: 'model_not_offered', model: finalModel, kind: 'final' }, 400);
  }
  const lang = languageFor(body?.language, liveModel);
  if (!lang.ok) return json({ detail: 'invalid_language', message: lang.message }, 400);

  return {
    channel, audio, consent, method, liveModel, finalModel, language: lang.language, callProvider,
    meetingUrl, clientKey: text(body?.client_key, 100), messages: audio ? null : messagesToSegments(body?.messages), quoteConsent,
    upload: null,
  };
}

/** The session already opened under this member's `client_key`, if any. */
async function replayed(env: Env, userId: number, clientKey: string | null): Promise<SessionRow | null> {
  if (!clientKey) return null;
  return await env.DB.prepare('SELECT * FROM interview_sessions WHERE created_by_user_id = ? AND client_key = ?')
    .bind(userId, clientKey).first<SessionRow>() ?? null;
}

async function sessionBody(env: Env, session: SessionRow) {
  return { session, ...(await sessionExtras(env, session)) };
}

/**
 * D4628 — a confirmed duplicate-key race: two Starts met the unique index on
 * `(created_by_user_id, client_key)` (migration 452). Checked by column, not
 * by "any exception", so a genuine failure after the insert (a later write
 * that throws for its own reason) is never mistaken for the one case the
 * acceptance criteria ask us to keep answering as a duplicate-start success.
 */
const CLIENT_KEY_RACE = /UNIQUE constraint failed:.*interview_sessions\.client_key/i;
function isClientKeyRace(e: unknown): boolean {
  return CLIENT_KEY_RACE.test(String((e as Error)?.message ?? e));
}

/**
 * Insert the session for an interview. `create` is the INSERT of a new
 * interview (POST /sessions with no pick); it runs in the same D1 batch as
 * the session's INSERT, which takes the new interview's id from
 * `last_insert_rowid()`: one transaction, so when a second Start racing past
 * the replay check meets the client_key index, its interview rolls back with
 * it (D685 §5.1.1). `setup_complete_at` is left NULL here on purpose — this
 * is the one write every retry must find already done before it is safe to
 * finish the rest (`finishSetup`, D4628, #4628): a row with this `client_key`
 * now exists, but its setup is not yet the committed result.
 */
async function openOn(env: Env, user: User, interview: { id: number | null; project_id: number }, plan: OpenPlan, body: any,
  create: D1PreparedStatement | null = null, extra: ((uid: string) => D1PreparedStatement[]) | null = null): Promise<SessionRow> {
  // D1170 — Record a Session checks storage once, at its start, against the
  // venture owner's plan (D1169 §1). It refuses only a plan already full; a
  // session in progress is never cut, so its chunks are never weighed.
  if (plan.audio) await assertStorageRoom(env, { projectId: interview.project_id }, 0, user);
  const uid = crypto.randomUUID();
  // D872: an upload records nothing live. It opens stopped, its length the file's, and takes chunks at once.
  const up = plan.upload;
  const insert = env.DB.prepare(
    `INSERT INTO interview_sessions
       (uid, interview_id, project_id, created_by_user_id, channel, status, consent_status, consent_method, consent_at,
        live_model, final_model, language, call_provider, meeting_url, client_key,
        submitted_via, active_ms, started_at, stopped_at)
     VALUES (?, COALESCE(?, last_insert_rowid()), ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'given' THEN datetime('now') END, ?, ?, ?, ?, ?, ?,
             ?, ?, CASE WHEN ? = 1 THEN datetime('now') END, CASE WHEN ? = 1 THEN datetime('now') END)`,
  ).bind(uid, interview.id, interview.project_id, user.id, plan.channel, up ? 'stopped' : 'draft', plan.consent, plan.method || null, plan.consent,
    plan.liveModel, plan.finalModel, plan.language, plan.callProvider, plan.meetingUrl, plan.clientKey,
    up ? UPLOAD_SOURCE : null, up ? up.durationMs : 0, up ? 1 : 0, up ? 1 : 0);
  const selection = [
    ...(body?.outputs === undefined ? [] : [env.DB.prepare('UPDATE interview_sessions SET outputs = ? WHERE uid = ?')
      .bind(JSON.stringify(parseOutputs(body.outputs)), uid)]),
    // D9279: a conversation session's kind, title, purpose and thread, in the insert's own batch.
    ...(extra ? extra(uid) : []),
  ];
  const ins = selection.length ? (await env.DB.batch([...(create ? [create] : []), insert, ...selection]))[create ? 1 : 0]
    : create ? (await env.DB.batch([create, insert]))[1] : await insert.run();
  return (await loadSession(env, Number(ins.meta?.last_row_id)))!;
}

/**
 * D4628 (#4628) — the writes `openOn`'s insert does not cover: the output
 * preference, the talking points, the interview's channel and quote consent,
 * the audit row, and — for an upload or a pasted chat — the held-stage move
 * and the content itself. The held-stage move and the pasted content run
 * first, because each is already its own safe-to-repeat write
 * (`markInterviewHeld` is best-effort and idempotent by design;
 * `replaceWithFinal` replaces its segments in one batch, so a retry after a
 * failed attempt lands the same content, never a second copy); everything
 * else lands in ONE D1 batch, whose last statement stamps
 * `setup_complete_at`. So this function either finishes a session in full or
 * leaves it exactly as it was — a reader never sees a "finished" row that is
 * missing a point, a preference or its submitted text, and a caller that
 * sees this throw knows nothing from it landed, and can call it again with
 * the same `plan`/`body` once the fault clears (that is what a resumed
 * retry, or a losing racer's own replay, does).
 */
async function finishSetup(env: Env, user: User, session: SessionRow, plan: OpenPlan, body: any): Promise<SessionRow> {
  const up = plan.upload;
  // An uploaded call has been held.
  if (up) await markInterviewHeld(env, session, user.id);
  if (plan.messages && plan.messages.length) {
    await replaceWithFinal(env, session, plan.messages, plan.channel === 'text' ? 'text_chat' : 'manual_entry', null);
    // A text session is held the moment its chat is in.
    await markInterviewHeld(env, session, user.id);
    // D765 (#2090), D720 §6: the chat is stored; Summarise and Structure are the founder's press.
  }
  const interview = { id: session.interview_id, project_id: session.project_id };
  const stmts = [
    ...(body?.outputs === undefined ? [] : [preferenceStatement(env, user.id, interview.project_id, parseOutputs(body.outputs)!)]),
    ...(await pointStatements(env, session.id, interview.project_id, body?.points)),
    // The interview takes its channel from its first session (D685 §5.4).
    env.DB.prepare('UPDATE discovery_interviews SET channel = COALESCE(channel, ?) WHERE id = ?').bind(plan.channel, interview.id),
    ...(plan.quoteConsent ? [env.DB.prepare('UPDATE discovery_interviews SET quote_consent = 1 WHERE id = ?').bind(interview.id)] : []),
    env.DB.prepare(`INSERT INTO activity_logs (action, details, actor, user_id, project_id) VALUES (?, ?, ?, ?, ?)`)
      .bind('interview_session_created', JSON.stringify({
        session_uid: session.uid, interview_id: interview.id, channel: plan.channel, consent: plan.consent,
        // D872: the attestation, with its method; its time is the session's consent_at.
        ...(up ? { source: UPLOAD_SOURCE, attested: plan.method } : {}),
      }), `user:${user.id}`, user.id, interview.project_id),
    // D4628 — the last statement: set only once everything above committed
    // with it, so "exists" and "finished" are never the same question.
    env.DB.prepare(`UPDATE interview_sessions SET setup_complete_at = datetime('now') WHERE id = ?`).bind(session.id),
  ];
  await env.DB.batch(stmts);
  return (await loadSession(env, session.id))!;
}

/**
 * D4628 — a session already opened under this `client_key`. Complete, it is
 * the replay's answer exactly as before (the committed result, not run
 * again). Incomplete — the insert landed but `finishSetup` never committed —
 * this request's own `plan`/`body` carries the same content a retry must,
 * so finishing it now IS the resume the acceptance criteria ask for: never a
 * silent "it worked" for writes that have not run. If finishing it still
 * fails, the caller is told plainly that setup has not finished, instead of
 * being handed a false success.
 */
async function resumeOrReplay(env: Env, user: User, existing: SessionRow, plan: OpenPlan, body: any): Promise<Response> {
  if (existing.setup_complete_at) return json(await sessionBody(env, existing), 200);
  try {
    const finished = await finishSetup(env, user, existing, plan, body);
    return json(await sessionBody(env, finished), 200);
  } catch {
    return json({
      detail: 'setup_incomplete',
      message: 'This session was opened but its setup has not finished. Retry the same request (the same client key) to complete it.',
      session: existing,
    }, 202);
  }
}

/**
 * D685 §5.1.1 — one live session per member: both setup routes refuse an
 * audio session while another is recording or paused, before anything is
 * written, as `/start` refuses it too. A text session records nothing.
 *
 * The per-interview route refuses too (#1588): a row's "Record a session" or a
 * draft's Start opened while recording would otherwise hand the recorder a
 * second session, and the page could not offer the live one in its place.
 */
async function liveRefusal(env: Env, userId: number, plan: OpenPlan): Promise<Response | null> {
  // D872: an upload records nothing live, so it is never refused for a recording in flight.
  if (!plan.audio || plan.upload) return null;
  const live = await activeSessionOf(env, userId);
  return live ? json({ error: 'session_active', session_id: live.id, message: 'You are already recording another session. Stop it, or return to it, first.' }, 409) : null;
}

sessions.post('/interviews/:id/sessions', async (c) => {
  const s = await scopeInterview(c, Number(c.req.param('id')));
  if (s instanceof Response) return s;
  const body = await c.req.json<any>().catch(() => ({}));
  const plan = planSession(body, true);
  if (plan instanceof Response) return plan;
  const again = await replayed(c.env, s.user.id, plan.clientKey);
  if (again) return resumeOrReplay(c.env, s.user, again, plan, body);
  const busy = await liveRefusal(c.env, s.user.id, plan);
  if (busy) return busy;
  let session: SessionRow;
  try {
    session = await openOn(c.env, s.user, s.interview, plan, body);
  } catch (e) {
    // D4628 — only a confirmed client_key race is swallowed as a duplicate
    // Start; any other failure here stays visible (it throws, uncaught).
    if (!isClientKeyRace(e)) throw e;
    const raced = await replayed(c.env, s.user.id, plan.clientKey);
    if (!raced) throw e;
    return resumeOrReplay(c.env, s.user, raced, plan, body);
  }
  // D4628 — a failure here is NOT swallowed into a false "success": it
  // throws, uncaught, and the row (already inserted, not yet finished) is
  // resumed on the next request carrying this same client_key.
  session = await finishSetup(c.env, s.user, session, plan, body);
  return json(await sessionBody(c.env, session), 201);
});

/**
 * D9279 (#9279) — open a conversation session: a team meeting, founder notes or a call, recorded from the chat box
 * as Validate › Record a session does, with no interviewee. The owner's answer A: it keeps the `discovery_interviews`
 * row a session needs, marked `kind = 'conversation'`, so capture, transcription, structuring and placements run
 * unchanged, and Customer research leaves it out. Its rules, checked before anything is written:
 *   - a project, a title and a purpose; never a picked interview;
 *   - an audio channel, and the recorder's confirmation that everyone agreed, given at the start (the owner's
 *     answer 2, D656): nothing is recorded or written without it;
 *   - its own allowance on the free tier (answer 1), not the customer-interview cap;
 *   - a thread, when one is named, is the caller's own Eadwyn conversation.
 * The answer carries the session's review path and the thread it came from, for #9280's card.
 */
async function openConversation(c: any, user: User, projectId: number, plan: OpenPlan, body: any): Promise<Response> {
  if (body?.interview_id != null || body?.interviewee != null) {
    return json({ detail: 'conversation_takes_no_interviewee', message: CONVERSATION_SENTENCES.conversation_takes_no_interviewee }, 400);
  }
  const rawTitle = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!rawTitle) return json({ detail: 'title_required', message: CONVERSATION_SENTENCES.title_required }, 400);
  if (rawTitle.length > 120) return json({ detail: 'title_too_long', message: CONVERSATION_SENTENCES.title_too_long }, 400);
  const purpose = String(body?.purpose || '');
  if (!(CONVERSATION_PURPOSES as readonly string[]).includes(purpose)) {
    return json({ detail: 'invalid_purpose', message: CONVERSATION_SENTENCES.invalid_purpose, accepted: CONVERSATION_PURPOSES }, 400);
  }
  if (!plan.audio) return json({ detail: 'conversation_needs_audio', message: CONVERSATION_SENTENCES.conversation_needs_audio, accepted: [...AUDIO_CHANNELS] }, 400);
  if (plan.consent !== 'given') {
    return json({ detail: 'consent_required', message: CONVERSATION_SENTENCES.consent_required, accepted: CONSENT_METHODS }, 400);
  }
  let thread: string | null = null;
  if (body?.thread_uid != null) {
    const named = typeof body.thread_uid === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(body.thread_uid) ? body.thread_uid : null;
    // D9279: the caller's own Eadwyn conversation, in this venture's project space (D9277), never another venture's.
    const own = named ? await c.env.DB.prepare(
      `SELECT uid FROM eadwyn_conversations WHERE uid = ? AND user_id = ? AND scope_kind = 'project' AND project_id = ?`,
    ).bind(named, user.id, projectId).first() as { uid: string } | null : null;
    if (!own) return notFound('Thread');
    thread = own.uid;
  }
  const capped = await conversationCapRefusal(c.env, user.id, projectId);
  if (capped) return json(capped, 402);
  // Written in the session's own batch (openOn), never on its own: the interview row a session needs, marked a
  // conversation, then the session's own kind, title, purpose and thread.
  const create = c.env.DB.prepare(
    `INSERT INTO discovery_interviews
       (project_id, interviewee_name, interview_date, channel, stage, booked_at, kind, created_at, updated_at)
     VALUES (?, ?, date('now'), ?, 'booked', datetime('now'), 'conversation', datetime('now'), datetime('now'))`,
  ).bind(projectId, rawTitle, plan.channel);
  const extra = (uid: string) => [c.env.DB.prepare(
    `UPDATE interview_sessions SET kind = 'conversation', conversation_title = ?, conversation_purpose = ?, origin_thread_uid = ?
      WHERE uid = ?`,
  ).bind(rawTitle, purpose, thread, uid)];
  let session: SessionRow;
  try {
    session = await openOn(c.env, user, { id: null, project_id: projectId }, plan, body, create, extra);
  } catch (e) {
    if (!isClientKeyRace(e)) throw e;
    const raced = await replayed(c.env, user.id, plan.clientKey);
    if (!raced) throw e;
    return resumeOrReplay(c.env, user, raced, plan, body);
  }
  session = await finishSetup(c.env, user, session, plan, body);
  return json({ ...(await sessionBody(c.env, session)), review_path: `/validate/session/${session.id}`, thread }, 201);
}

/**
 * D685 §5.1 — one setup call. Creates the interview from Who when none is
 * picked (booked, today), or takes a picked one still in the pipeline, and
 * opens the session on it. A repeated `client_key` answers the same pair.
 */
sessions.post('/sessions', async (c) => {
  const user = (await requireAuth(c)) as User;
  const body = await c.req.json<any>().catch(() => ({}));
  const projectId = Number(body?.project_id);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return json({ detail: 'project_id_required' }, 400);
  const project = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?').bind(projectId).first() as ProjectRef | null;
  if (!project) return notFound('Project');
  if (!canWrite(project, user)) return notFound('Project');

  const plan = planSession(body, false);
  if (plan instanceof Response) return plan;
  const again = await replayed(c.env, user.id, plan.clientKey);
  if (again) return resumeOrReplay(c.env, user, again, plan, body);
  // D685 §5.1.1 — one live session per member: the setup call refuses while
  // the caller is recording or paused, as Start does (audio only; see liveRefusal).
  const busy = await liveRefusal(c.env, user.id, plan);
  if (busy) return busy;

  // D9279 (#9279): a conversation session (a team meeting, founder notes, a call) opens without an interviewee.
  const kind = body?.kind == null ? 'interview' : String(body.kind);
  if (!(SESSION_KINDS as readonly string[]).includes(kind)) return json({ detail: 'invalid_kind', accepted: SESSION_KINDS }, 400);
  if (kind === 'conversation') return openConversation(c, user, projectId, plan, body);

  let interview: { id: number | null; project_id: number };
  let create: D1PreparedStatement | null = null;
  const pickedId = body?.interview_id == null ? null : Number(body.interview_id);
  if (pickedId != null) {
    const picked = await c.env.DB.prepare('SELECT id, project_id, stage FROM discovery_interviews WHERE id = ?')
      .bind(pickedId).first<{ id: number; project_id: number; stage: string | null }>();
    if (!picked || picked.project_id !== projectId) return notFound('Interview');
    // D872: a recording of a call already held can be uploaded onto its interview.
    if (!plan.upload && !['lead', 'invited', 'booked'].includes(String(picked.stage))) {
      return json({ detail: 'interview_not_in_pipeline', message: 'That interview has already been held. Pick one still to come, or name someone new.' }, 409);
    }
    if (!plan.upload && picked.stage !== 'booked') {
      await setInterviewStage(c.env, { projectId, userId: user.id, interviewId: picked.id, stage: 'booked' });
    }
    interview = picked;
  } else {
    const name = text(body?.interviewee?.name, 120);
    if (!name) return json({ detail: 'interviewee_name_required', message: 'Name the person you are talking to.' }, 400);
    if (typeof body?.interviewee?.name === 'string' && body.interviewee.name.trim().length > 120) {
      return json({ detail: 'interviewee_name_too_long', message: 'A name is at most 120 characters.' }, 400);
    }
    // progress.ts's whole free-tier check, not the constant alone: one check for every creator (D757).
    const capped = await interviewCapRefusal(c.env, user.id, projectId);
    if (capped) return json(capped, 402);
    // Written in the session's own batch (openOn), never on its own.
    create = c.env.DB.prepare(
      `INSERT INTO discovery_interviews
         (project_id, interviewee_name, interviewee_company, interview_date, channel, stage, booked_at, created_at, updated_at)
       VALUES (?, ?, ?, date('now'), ?, 'booked', datetime('now'), datetime('now'), datetime('now'))`,
    ).bind(projectId, name, text(body?.interviewee?.company, 160), plan.channel);
    interview = { id: null, project_id: projectId };
  }

  let session: SessionRow;
  try {
    session = await openOn(c.env, user, interview, plan, body, create);
  } catch (e) {
    // D4628 — two Start clicks racing past the replay check meet the unique
    // index: the second answers the first's session. Any other failure here
    // stays visible (it throws, uncaught) instead of being reported as a
    // false success.
    if (!isClientKeyRace(e)) throw e;
    const raced = await replayed(c.env, user.id, plan.clientKey);
    if (!raced) throw e;
    return resumeOrReplay(c.env, user, raced, plan, body);
  }
  // D4628 — a failure here is NOT swallowed into a false "success": it
  // throws, uncaught, and the row (already inserted, not yet finished) is
  // resumed on the next request carrying this same client_key.
  session = await finishSetup(c.env, user, session, plan, body);
  return json(await sessionBody(c.env, session), 201);
});

sessions.get('/interviews/:id/sessions', async (c) => {
  const s = await scopeInterview(c, Number(c.req.param('id')));
  if (s instanceof Response) return s;
  const rows = await c.env.DB.prepare(
    'SELECT * FROM interview_sessions WHERE interview_id = ? ORDER BY created_at DESC, id DESC',
  ).bind(s.interview.id).all<SessionRow>();
  const card = await interviewCard(c.env, s.interview.id);
  const items = [];
  for (const row of rows.results || []) {
    const extra = await sessionExtras(c.env, row);
    items.push({ ...row, call_label: extra.call_label, meeting_url: extra.meeting_url, points: extra.points, points_covered: extra.points_covered });
  }
  return json({ interview: card, items });
});

/** D9763: what the founder's read says once consent was withdrawn after the recording. */
export const WITHDRAWN_TEXT = 'The interviewee withdrew consent, so their answers and the transcript were deleted. The record of the withdrawal is kept.';

sessions.get('/sessions/:id', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const [segments, marks, chunks] = await Promise.all([
    c.env.DB.prepare(
      // D757 (#1927): `created_at` is a chat message's time, for "Heard in".
      `SELECT id, source, start_ms, end_ms, speaker_label, text, model, created_at,
              source_lang, translated_text, translated_lang, translation_status FROM interview_transcript_segments
        WHERE session_id = ? ORDER BY source, COALESCE(start_ms, 0), id`,
    ).bind(s.session.id).all(),
    c.env.DB.prepare('SELECT id, offset_ms, label, created_at FROM interview_session_marks WHERE session_id = ? ORDER BY offset_ms')
      .bind(s.session.id).all(),
    listChunks(c.env, s.session.id),
  ]);
  const quoteConsent = await c.env.DB.prepare('SELECT quote_consent FROM discovery_interviews WHERE id = ?')
    .bind(s.session.interview_id).first() as { quote_consent: number | null } | null;
  return json({
    session: s.session,
    ...(await sessionExtras(c.env, s.session)),
    // D754 (#1893): the chat's consent record, for the session page; null for any other session.
    channel_consent: await consentForSession(c.env, s.session.id),
    processing: processingOf(s.session),
    // D9763: a withdrawal after the recording deleted the answers and the transcript; the read says so (never "Not recorded").
    withdrawal: s.session.consent_withdrawn_at ? { withdrawn_at: s.session.consent_withdrawn_at, text: WITHDRAWN_TEXT } : null,
    summary: summaryOf(s.session),
    // D757 (#1924): this route admits writers only (scopeInterview), so it always reads the draft.
    digest: await sessionDigest(c.env, s.session, { writer: true, quoteConsent: quoteConsent?.quote_consent === 1 }),
    // D857 (#2502): each segment keeps its own words in `text`; its translation, decrypted for this writer, sits beside it.
    segments: await Promise.all(((segments.results || []) as Array<Record<string, any>>).map(async ({ translated_text, ...seg }) => ({
      ...seg,
      translation: seg.translation_status === 'done' ? await readTranslation(c.env, Number(seg.id), translated_text) : null,
    }))),
    marks: marks.results || [],
    chunks: chunks.map((ch) => ({ seq: ch.seq, size_bytes: ch.size_bytes, start_ms: ch.start_ms })),
  });
});

// ---------------------------------------------------------------------------
// D757 (#1924) — the digest: read, Keep and Edit
// ---------------------------------------------------------------------------

/**
 * The digest's typed sections, grouped from the proposals of the structure
 * run beside it (`digest_run_id`), so the summary and the suggestions never
 * disagree. Kinds D757's finding-kinds task adds are named here already, so
 * they land in their section without a change to this read.
 */
export const DIGEST_SECTIONS: Record<string, (kind: string, payload: Record<string, unknown>) => boolean> = {
  pain_points: (k) => k === 'pain_severity' || k === 'pain_point',
  jobs_to_be_done: (k) => k === 'job_to_be_done',
  objections: (k) => k === 'objection',
  willingness_to_pay: (k, p) => k === 'willingness_to_pay' || k === 'budget'
    || (k === 'demand_signal' && ['would_pay', 'loi', 'pre_sale'].includes(String(p.signal))),
  competitors: (k) => k === 'competitor_mention' || k === 'alternative',
  next_steps: (k) => k === 'next_step',
};

const parseObj = (raw: unknown): Record<string, any> | null => {
  try { const v = raw ? JSON.parse(String(raw)) : null; return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
};

/**
 * The session's digest as a reader may see it. A writer sees the draft
 * (`kept: false`) or the kept digest; every other reader allowed the
 * transcript sees the kept digest only, or null. A quote is withheld from a
 * reader who is not a writer unless the interviewee consented to be quoted
 * (`QUOTE_WITHHELD`, as the Customer research record withholds it).
 */
export async function sessionDigest(env: Env, session: SessionRow, opts: { writer: boolean; quoteConsent: boolean }) {
  const d = parseObj(session.digest_json);
  if (!d) return null;
  const kept = !!session.digest_kept_at;
  if (!opts.writer && !kept) return null;
  const quote = (q: unknown) => (opts.writer || opts.quoteConsent ? (typeof q === 'string' ? q : null) : QUOTE_WITHHELD);
  const sections: Record<string, any[]> = Object.fromEntries(Object.keys(DIGEST_SECTIONS).map((k) => [k, []]));
  const runId = session.digest_run_id ?? d.run_id ?? null;
  if (runId) {
    const rows = (await env.DB.prepare(
      `SELECT id, kind, status, payload_json, edited_payload_json, citation_json FROM validate_proposals
        WHERE session_id = ? AND run_id = ? ORDER BY id`,
    ).bind(session.id, runId).all<any>()).results ?? [];
    for (const r of rows) {
      const payload = parseObj(r.edited_payload_json) ?? parseObj(r.payload_json) ?? {};
      for (const [key, test] of Object.entries(DIGEST_SECTIONS)) {
        if (!test(String(r.kind), payload)) continue;
        sections[key].push({ proposal_id: r.id, kind: r.kind, status: r.status, payload, quote: quote(parseObj(r.citation_json)?.quote ?? null) });
        break;
      }
    }
  }
  // D9763: no email address or phone number leaves in the digest, including one stored before redaction.
  return redactSummaryValue({
    kept,
    kept_at: session.digest_kept_at ?? null,
    kept_by: session.digest_kept_by ?? null,
    model: d.model ?? null,
    written_at: d.written_at ?? null,
    parts: d.parts ?? null,
    source: d.source ?? null,
    overview: Array.isArray(d.overview) ? d.overview : [],
    key_quotes: (Array.isArray(d.key_quotes) ? d.key_quotes : []).map((k: any) => ({ ...k, quote: quote(k?.quote) })),
    decisions: Array.isArray(d.decisions) ? d.decisions : [],
    next_steps: Array.isArray(d.next_steps) ? d.next_steps : [],
    sections,
  });
}

const MAX_DIGEST_TEXT = 400;
const digestText = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return t && t.length <= MAX_DIGEST_TEXT ? t : null;
};

async function keepDigest(env: Env, session: SessionRow, user: User, digestJson: string, action: 'interview_digest_kept' | 'interview_digest_edited', summary?: { text: string; citations: string }) {
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE interview_sessions SET digest_json = ?, digest_kept_at = datetime('now'), digest_kept_by = ?,
              summary = COALESCE(?, summary), summary_citations_json = COALESCE(?, summary_citations_json), updated_at = datetime('now')
        WHERE id = ?`,
    // D9763: what is kept is redacted, whatever the draft or the edit carried.
    ).bind(redactSummaryJson(digestJson), user.id, summary ? redactContacts(summary.text) : null, redactSummaryJson(summary?.citations), session.id),
    logCycleWriteStatement(env, {
      projectId: session.project_id, userId: user.id, cycle: 'validate', module: 'customer-research',
      entityId: session.interview_id, action,
      summary: action === 'interview_digest_kept' ? `Interview ${session.interview_id} summary kept` : `Interview ${session.interview_id} summary edited and kept`,
    }),
  ]);
}

/** Keep the draft as it stands: a writer's own record from now on. */
sessions.post('/sessions/:id/digest/keep', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  if (!parseObj(s.session.digest_json)) return json({ error: 'no_digest', detail: 'This session has no summary to keep yet.' }, 409);
  await keepDigest(c.env, s.session, s.user, String(s.session.digest_json), 'interview_digest_kept');
  const session = (await loadSession(c.env, s.session.id))!;
  return json({ ok: true, digest: await sessionDigest(c.env, session, { writer: true, quoteConsent: false }) });
});

/**
 * Edit, then keep. The overview's sentences and the next steps may be
 * reworded or removed (`{ index, text }`, each index one the draft holds; a
 * next step may also be added, without a citation). A key quote may only be
 * removed: every quote sent must be one the digest already holds, word for
 * word, or nothing is saved. Decisions are kept as written.
 */
sessions.patch('/sessions/:id/digest', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const d = parseObj(s.session.digest_json);
  if (!d) return json({ error: 'no_digest', detail: 'This session has no summary to edit yet.' }, 409);
  const body = await c.req.json<any>().catch(() => ({}));
  const bad = (detail: string) => json({ error: 'invalid_digest_edit', detail }, 400);
  const next = { ...d };
  const overview: any[] = Array.isArray(d.overview) ? d.overview : [];
  if (body?.overview !== undefined) {
    if (!Array.isArray(body.overview) || !body.overview.length) return bad('Keep at least one overview sentence.');
    const out: any[] = [];
    for (const item of body.overview) {
      const at = Number(item?.index);
      const text = digestText(item?.text);
      if (!Number.isInteger(at) || !overview[at] || !text) return bad('Each overview sentence names one the summary holds, with 1 to 400 characters.');
      out.push({ ...overview[at], text });
    }
    next.overview = out;
  }
  if (body?.next_steps !== undefined) {
    const steps: any[] = Array.isArray(d.next_steps) ? d.next_steps : [];
    if (!Array.isArray(body.next_steps)) return bad('next_steps is a list.');
    const out: any[] = [];
    for (const item of body.next_steps) {
      const text = digestText(item?.text);
      const who = item?.who === 'me' || item?.who === 'them' ? item.who : null;
      if (!text) return bad('Each next step has 1 to 400 characters.');
      if (item?.index === undefined || item?.index === null) { out.push({ text, who, cite: null }); continue; }
      const at = Number(item.index);
      if (!Number.isInteger(at) || !steps[at]) return bad('Each next step names one the summary holds, or none to add one.');
      out.push({ ...steps[at], text, who });
    }
    next.next_steps = out;
  }
  if (body?.key_quotes !== undefined) {
    const quotes: any[] = Array.isArray(d.key_quotes) ? d.key_quotes : [];
    if (!Array.isArray(body.key_quotes)) return bad('key_quotes is a list.');
    const out: any[] = [];
    for (const q of body.key_quotes) {
      // The read shows quotes redacted (D9763), so a quote stored before redaction is matched as it was shown.
      const held = quotes.find((k) => typeof q === 'string' && typeof k?.quote === 'string' && redactContacts(k.quote) === redactContacts(q));
      if (!held) return json({ error: 'quote_rewrite_refused', detail: 'A key quote can be removed, never rewritten. Nothing was saved.' }, 400);
      if (!out.includes(held)) out.push(held);
    }
    next.key_quotes = out;
  }
  const sentences = (next.overview as any[]).map((o) => ({ text: o.text, cites: o.cite ? [o.cite] : [] }));
  await keepDigest(c.env, s.session, s.user, JSON.stringify(next), 'interview_digest_edited', {
    text: sentences.map((x) => x.text).join(' '), citations: JSON.stringify(sentences),
  });
  const session = (await loadSession(c.env, s.session.id))!;
  return json({ ok: true, digest: await sessionDigest(c.env, session, { writer: true, quoteConsent: false }) });
});

/**
 * D685 §5.2 — tick or untick a talking point. The offset is the Worker's:
 * the active time so far, counting the open interval while recording.
 */
sessions.put('/sessions/:id/points/:pointId', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const body = await c.req.json<any>().catch(() => ({}));
  if (typeof body?.covered !== 'boolean') return json({ detail: 'covered_required' }, 400);
  const pointId = Number(c.req.param('pointId'));
  const r = body.covered
    ? await c.env.DB.prepare(
      `UPDATE interview_session_points
          SET covered_at = datetime('now'),
              covered_offset_ms = (SELECT active_ms + CASE WHEN status = 'recording' AND recording_since IS NOT NULL
                   THEN MAX(0, CAST(ROUND((julianday('now') - julianday(recording_since)) * 86400000) AS INTEGER)) ELSE 0 END
                 FROM interview_sessions WHERE id = ?)
        WHERE id = ? AND session_id = ?`,
    ).bind(s.session.id, pointId, s.session.id).run()
    : await c.env.DB.prepare(
      'UPDATE interview_session_points SET covered_at = NULL, covered_offset_ms = NULL WHERE id = ? AND session_id = ?',
    ).bind(pointId, s.session.id).run();
  if (!Number(r.meta?.changes || 0)) return notFound('Point');
  const points = await listPoints(c.env, s.session.id);
  return json({ points, points_covered: points.filter((p) => p.covered).length });
});

/** D757: the statuses past recording, where consent changes only as the route below allows. */
const AFTER_RECORDING = ['stopped', 'transcribed', 'structured', 'reviewed'];

sessions.patch('/sessions/:id/consent', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  if (!AUDIO_CHANNELS.has(s.session.channel)) return json({ detail: 'no_audio_on_this_channel' }, 400);
  const before = s.session.status;
  if (!['draft', 'paused', ...AFTER_RECORDING, ...(s.session.submitted_via === 'meeting_bot' ? ['recording'] : [])].includes(before)) return json({ detail: 'consent_locked', status: before }, 409);
  const body = await c.req.json<any>().catch(() => ({}));
  const status = String(body?.status || '');
  if (!(CONSENT as readonly string[]).includes(status)) return json({ detail: 'invalid_consent', accepted: CONSENT }, 400);
  if (before === 'recording' && s.session.submitted_via === 'meeting_bot' && status !== 'declined') return json({ detail: 'consent_locked', status: before }, 409);
  const method = status === 'given' ? String(body?.method || '') : '';
  if (status === 'given' && !(CONSENT_METHODS as readonly string[]).includes(method)) {
    return json({ detail: 'consent_method_required', accepted: CONSENT_METHODS }, 400);
  }
  // D757: after a recording, exactly two changes. Consent recorded after the
  // fact for an imported call (not_recorded → given), and a withdrawal (given
  // or not_recorded → declined). A declined session stays declined: a
  // re-consent is a new session.
  const was = s.session.consent_status;
  const after = AFTER_RECORDING.includes(before);
  if (after && !((status === 'given' && was === 'not_recorded') || (status === 'declined' && (was === 'given' || was === 'not_recorded')))) {
    return json({ detail: 'consent_locked', status: before }, 409);
  }
  await c.env.DB.prepare(
    `UPDATE interview_sessions SET consent_status = ?, consent_method = ?,
            consent_at = CASE WHEN ? = 'given' THEN datetime('now') ELSE NULL END, updated_at = datetime('now')
      WHERE id = ?`,
  ).bind(status, method || null, status, s.session.id).run();
  if (status === 'declined') {
    try { await stopSessionBot(c.env, s.session.id, s.session.created_by_user_id); } catch (e) { return botFailure(e); }
  }
  // A paused recording whose consent is withdrawn is stopped, not resumed.
  if (status !== 'given' && s.session.status === 'paused') await transition(c.env, s.session, 'stop');
  // D765 (#2090): consent given no longer starts a summary; the founder presses Summarise.
  if (after && status === 'declined') await withdrawDigest(c.env, s.session.id, s.user.id);
  return json({ session: await loadSession(c.env, s.session.id) });
});

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

for (const action of Object.keys(TRANSITIONS) as (keyof typeof TRANSITIONS)[]) {
  sessions.post(`/sessions/:id/${action}`, async (c) => {
    const s = await scopeSession(c);
    if (s instanceof Response) return s;
    const unfinished = incompleteSetup(s.session); if (unfinished) return unfinished;
    if (!AUDIO_CHANNELS.has(s.session.channel)) return json({ detail: 'no_audio_on_this_channel' }, 400);
    if (s.session.submitted_via === 'meeting_bot') return json({ code: 'bot_control_required', message: 'Use the meeting bot controls for this session.' }, 409);
    // THE WORKER ENFORCES CONSENT. A page that hides the button is not the gate.
    if (action === 'start' || action === 'resume') {
      const blocked = consentBlocks(s.session.channel, s.session.consent_status, {
        hasAudio: await sessionHasAudio(c.env, s.session.id), submittedVia: s.session.submitted_via ?? null,
      });
      if (blocked) return json(blocked, 409);
    }
    // D685 §5.1 — one live session per member: a second Start refuses.
    if (action === 'start' || action === 'resume') {
      const live = await activeSessionOf(c.env, s.user.id, s.session.id);
      if (live) return json({ error: 'session_active', session_id: live.id, message: 'You are already recording another session. Stop it, or return to it, first.' }, 409);
    }
    if (!(await transition(c.env, s.session, action))) {
      return json({ detail: 'invalid_transition', status: s.session.status, action }, 409);
    }
    return json({ session: await loadSession(c.env, s.session.id) });
  });
}

/**
 * D872 — an uploaded recording's chunk: the uploader's format only, so its
 * bytes are its duration, and never past the cap. A repeated `seq` is not
 * counted twice: `putChunk` answers it as a duplicate.
 */
async function uploadChunkRefusal(env: Env, sessionId: number, seq: number, mime: string, bytes: Uint8Array): Promise<Response | null> {
  if (CHUNK_MIME[mime] !== 'wav' || !isUploadWav(bytes)) {
    return json({ detail: 'upload_format', message: 'An uploaded recording arrives as 16 kHz mono WAV parts from StudioOS\'s uploader.' }, 415);
  }
  const stored = await env.DB.prepare(
    'SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS b, COALESCE(MAX(seq = ?), 0) AS dup FROM interview_session_chunks WHERE session_id = ?',
  ).bind(seq, sessionId).first<{ n: number; b: number; dup: number }>();
  if (stored?.dup) return null;
  const audioBytes = Number(stored?.b ?? 0) - WAV_HEADER_BYTES * Number(stored?.n ?? 0) + (bytes.byteLength - WAV_HEADER_BYTES);
  if (audioBytes > (MAX_UPLOAD_MS / 1000) * UPLOAD_BYTES_PER_SECOND) {
    return json({ detail: 'upload_too_long', message: 'A recording can be at most 3 hours long. Trim it, or upload it in parts.', max_ms: MAX_UPLOAD_MS }, 413);
  }
  return null;
}

sessions.put('/sessions/:id/chunks/:seq', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const unfinished = incompleteSetup(s.session); if (unfinished) return unfinished;
  if (!c.env.FILES) return json({ detail: 'storage_not_configured' }, 503);
  if (!AUDIO_CHANNELS.has(s.session.channel)) return json({ detail: 'no_audio_on_this_channel' }, 400);
  if (s.session.submitted_via === 'meeting_bot') return json({ code: 'bot_upload_required', message: 'Bot audio uses its one-time upload permission.' }, 409);
  const blocked = consentBlocks(s.session.channel, s.session.consent_status, {
    hasAudio: await sessionHasAudio(c.env, s.session.id), submittedVia: s.session.submitted_via ?? null,
  });
  if (blocked) return json(blocked, 409);
  if (!['recording', 'paused', 'stopped'].includes(s.session.status)) {
    return json({ detail: 'not_recording', status: s.session.status }, 409);
  }
  const seq = Number(c.req.param('seq'));
  if (!Number.isSafeInteger(seq) || seq < 0 || seq >= MAX_CHUNKS) return json({ detail: 'invalid_seq', max: MAX_CHUNKS - 1 }, 400);
  const mime = String(c.req.header('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!CHUNK_MIME[mime]) return json({ detail: 'unsupported_type', accepted: Object.keys(CHUNK_MIME) }, 415);
  const declared = Number(c.req.header('content-length'));
  if (Number.isFinite(declared) && declared > MAX_CHUNK_BYTES) return json({ detail: 'too_large', max_bytes: MAX_CHUNK_BYTES }, 413);
  const bytes = await c.req.arrayBuffer();
  if (!bytes.byteLength) return json({ detail: 'empty_chunk' }, 400);
  if (bytes.byteLength > MAX_CHUNK_BYTES) return json({ detail: 'too_large', max_bytes: MAX_CHUNK_BYTES }, 413);
  if (s.session.submitted_via === UPLOAD_SOURCE) {
    const refused = await uploadChunkRefusal(c.env, s.session.id, seq, mime, new Uint8Array(bytes));
    if (refused) return refused;
  }
  // For placing passages on the timeline only; never billed on.
  const rawStart = Number(c.req.header('x-chunk-start-ms'));
  const startMs = Number.isSafeInteger(rawStart) && rawStart >= 0 ? Math.min(rawStart, 24 * 3600 * 1000) : null;
  try {
    const r = await putChunk(c.env, s.session, s.user.id, seq, mime, bytes, startMs);
    // D685 §5.9 — a chunk arriving after /finish moves the upload count, and
    // the last one queues the processing job.
    if (!r.duplicate) await afterChunkStored(c.env, s.session.id, s.user.id);
    return json({ ok: true, seq, duplicate: r.duplicate }, r.duplicate ? 200 : 201);
  } catch (e) {
    console.error('[sessions] chunk store failed:', (e as Error).message);
    return json({ detail: 'storage_write_failed' }, 502);
  }
});

/** The furthest a mark can sit: the time recorded so far, on the Worker's clock. */
export function markCeiling(session: { active_ms: number; recording_since: string | null }, now = Date.now()): number {
  const since = session.recording_since ? Date.parse(session.recording_since.replace(' ', 'T') + 'Z') : NaN;
  return Math.max(0, session.active_ms + (Number.isFinite(since) ? Math.max(0, now - since) : 0));
}

// D685 §5.7 — a mark is taken while recording or paused, and after Stop too:
// Stop is posted before the capture's last flush, as for chunks. A replayed
// `client_key` answers the mark already stored; the offset is capped at the
// time actually recorded.
sessions.post('/sessions/:id/marks', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  if (!['recording', 'paused', 'stopped'].includes(s.session.status)) {
    return json({ detail: 'not_recording', message: 'A moment can be marked only while the session is recording, paused or just stopped.', status: s.session.status }, 409);
  }
  const body = await c.req.json<any>().catch(() => ({}));
  const offset = Number(body?.offset_ms);
  if (!Number.isSafeInteger(offset) || offset < 0) return json({ detail: 'invalid_offset' }, 400);
  const key = typeof body?.client_key === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(body.client_key) ? body.client_key : null;
  if (body?.client_key != null && !key) return json({ detail: 'invalid_client_key' }, 400);
  if (key) {
    const prior = await c.env.DB.prepare('SELECT id, offset_ms, label FROM interview_session_marks WHERE session_id = ? AND client_key = ?')
      .bind(s.session.id, key).first<{ id: number; offset_ms: number; label: string | null }>();
    if (prior) return json({ mark: prior, duplicate: true });
  }
  const at = Math.min(offset, markCeiling(s.session));
  const label = text(body?.label, 200);
  const r = await c.env.DB.prepare(
    'INSERT OR IGNORE INTO interview_session_marks (session_id, offset_ms, label, client_key) VALUES (?, ?, ?, ?)',
  ).bind(s.session.id, at, label, key).run();
  if (key && Number(r.meta?.changes || 0) === 0) {
    // Two replays raced; the other one stored it.
    const prior = await c.env.DB.prepare('SELECT id, offset_ms, label FROM interview_session_marks WHERE session_id = ? AND client_key = ?')
      .bind(s.session.id, key).first<{ id: number; offset_ms: number; label: string | null }>();
    return json({ mark: prior, duplicate: true });
  }
  return json({ mark: { id: Number(r.meta?.last_row_id), offset_ms: at, label } }, 201);
});

// ---------------------------------------------------------------------------
// The live transcript
// ---------------------------------------------------------------------------

sessions.get('/sessions/:id/live', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  if (String(c.req.header('upgrade') || '').toLowerCase() !== 'websocket') return json({ detail: 'websocket_required' }, 426);
  if (!s.session.live_model) return json({ detail: 'live_off', message: 'Live transcript is off for this session.' }, 409);
  const blocked = consentBlocks(s.session.channel, s.session.consent_status, {
    hasAudio: await sessionHasAudio(c.env, s.session.id), submittedVia: s.session.submitted_via ?? null,
  });
  if (blocked) return json(blocked, 409);
  if (s.session.status !== 'recording') return json({ detail: 'not_recording', status: s.session.status }, 409);
  // #3936 (D1478 task 2, part 2): the live job's (VA2) rules, as run() applies a speech job's: offered, live, and the plan's lock.
  let tier: Awaited<ReturnType<typeof memberPlanTier>>;
  try { tier = await memberPlanTier(c.env, s.user.id); }
  catch { return json({ ok: false, refusal: 'misconfigured', message: 'Unreadable: your plan could not be read. Nothing was run.' }, 503); }
  const choice = liveChoice(s.session.live_model, c.env as any, tier);
  if (!choice.ok) {
    const refusal = choice.code === 'plan_locked' ? 'plan_locked' : 'model_not_offered';
    await recordReceipt(c.env, s.session.id, {
      kind: 'live', model: s.session.live_model, requested_model: s.session.live_model, fallback_used: false,
      audio_minutes: 0, cost_microusd: 0, outcome: 'refused', refusal,
    });
    return json({ ok: false, refusal, message: choice.message }, choice.code === 'plan_locked' ? 402 : 409);
  }
  const first = await holdBlock(c.env, s.user.id, s.session.live_model);
  if (!first.ok) {
    await recordReceipt(c.env, s.session.id, {
      kind: 'live', model: s.session.live_model, requested_model: s.session.live_model, fallback_used: false,
      audio_minutes: 0, cost_microusd: 0, outcome: 'refused', refusal: first.refusal,
    });
    return json({ ok: false, refusal: first.refusal, message: first.message }, 402);
  }
  let ctx: { waitUntil(p: Promise<unknown>): void } | undefined;
  try { ctx = c.executionCtx; } catch { ctx = undefined; }
  return openLiveRelay(c.env, ctx, s.session, s.user.id, s.interview.interviewee_name, first.reservation);
});

// ---------------------------------------------------------------------------
// The final transcript
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// D685 §5.9–§5.10 — processed without a button
// ---------------------------------------------------------------------------

/**
 * After Stop: the chunks to expect. The job is queued once every one is
 * stored; `auto: false` (the rail's Manual mode) stops it after Transcribing.
 */
sessions.post('/sessions/:id/finish', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const unfinished = incompleteSetup(s.session); if (unfinished) return unfinished;
  if (!AUDIO_CHANNELS.has(s.session.channel)) return json({ detail: 'no_audio_on_this_channel' }, 400);
  const blocked = await consentRefusal(c.env, s.session);
  if (blocked) return blocked;
  if (s.session.status !== 'stopped') return json({ detail: 'stop_first', status: s.session.status }, 409);
  const busy = processingBusy(s.session);
  if (busy && s.session.processing_stage !== 'uploading') return busy;
  const body = await c.req.json<any>().catch(() => ({}));
  const lastSeq = Number(body?.last_seq);
  if (!Number.isSafeInteger(lastSeq) || lastSeq < 0 || lastSeq >= MAX_CHUNKS) return json({ detail: 'invalid_last_seq', max: MAX_CHUNKS - 1 }, 400);
  // D770 (#2095): only the Stop sheet's "Summarise and place with Eadwyn" sends `auto: true`; anything else is transcribe only (D765, #2090).
  const out = await finishSession(c.env, s.session, s.user.id, lastSeq, body?.auto === true);
  return json({ ok: true, processing: { stage: out.stage, done: out.done, total: out.total, error: null }, queued: out.queued }, 202);
});

/** Retry a failed or stale run, from the stage it reached. */
sessions.post('/sessions/:id/process', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const blocked = await consentRefusal(c.env, s.session);
  if (blocked) return blocked;
  const out = await recoverSession(c.env, s.session, s.user.id);
  if (!out.ok) return json({ detail: out.detail, message: out.message }, 409);
  return json({ ok: true, processing: processingOf((await loadSession(c.env, s.session.id))!) }, 202);
});

/**
 * The summary, run again (the job runs it once). Not gated on audio: a text
 * or imported session has a final transcript and no recording.
 */
sessions.post('/sessions/:id/summarise', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const blocked = await digestConsentRefusal(c.env, s.session);
  if (blocked) return blocked;
  const busy = processingBusy(s.session);
  if (busy) return busy;
  const body = await c.req.json<{ model?: string }>().catch(() => ({} as { model?: string }));
  const picked = modelFrom(body?.model);
  if ('refused' in picked) return json(refusedBody('model_not_offered'), 400);
  // D757: the engine's run, forced (a button always runs).
  const out = await digestSession(c.env, {
    sessionId: s.session.id, userId: s.user.id, trigger: 'manual', stages: ['summarise'], force: true, model: picked.model,
    // D778 part 8: Summarise's option on the session it summarises; the press's headers win.
    rails: { summarise: railFor(c, { page: DIGEST_PAGE, option: DIGEST_OPTIONS.summarise }, `session:${s.session.id}`) },
  });
  if (out.status === 'not_writable') return json({ detail: 'Forbidden' }, 403);
  if (out.status === 'skipped') return json({ error: 'no_final_transcript', detail: 'This session has no final transcript to summarise yet.' }, 409);
  if (out.status === 'refused') {
    if (out.reason === 'busy') return json({ error: 'digest_running', detail: out.note }, 409);
    if (out.reason === 'consent_not_recorded') return (await digestConsentRefusal(c.env, (await loadSession(c.env, s.session.id))!)) ?? json({ error: 'consent_not_recorded' }, 409);
    return json(refusedBody(out.refusal), refusedStatus(out.refusal));
  }
  if (out.status === 'done' && out.summary && !out.summary.ok && out.summary.reason === 'no_citation') {
    return json({ error: 'no_citation', detail: 'The summary could not be tied to the transcript, so none is stored.' }, 422);
  }
  return json({ ok: true, summary: summaryOf((await loadSession(c.env, s.session.id))!) }, 201);
});

sessions.post('/sessions/:id/transcribe', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  if (!c.env.FILES) return json({ detail: 'storage_not_configured' }, 503);
  if (!AUDIO_CHANNELS.has(s.session.channel)) return json({ detail: 'no_audio_on_this_channel' }, 400);
  if (!['stopped', 'transcribed', 'structured', 'reviewed'].includes(s.session.status)) {
    return json({ detail: 'stop_first', status: s.session.status }, 409);
  }
  // D685 §5.9 — never two writers: the processing job transcribes on its own.
  const busy = processingBusy(s.session);
  if (busy) return busy;
  const body = await c.req.json<any>().catch(() => ({}));
  const model = String(body?.model || s.session.final_model || DEFAULT_FINAL_MODEL);
  if (!isChoosable(model, 'final')) return json({ detail: 'model_not_offered', model }, 400);

  const chunks = await listChunks(c.env, s.session.id);
  if (!chunks.length) return json({ error: 'no_audio', message: 'This session has no recorded audio yet.' }, 400);
  if (chunks.some((ch) => !ch.r2_key.startsWith(AUDIO_PREFIX))) {
    console.error('[sessions] refusing a key outside validate-audio/');
    return json({ detail: 'storage_read_failed' }, 502);
  }

  // UP FRONT, FOR THE WHOLE JOB. A spent budget runs nothing and stores
  // nothing: the job is quoted at its dearest (the chosen model, or the
  // default it may fall back to) and held, then the hold is released and each
  // chunk is billed through the router as it runs.
  const minutesPer = chunks.map((ch) => chunkAudioMinutes(ch, s.session));
  const totalMinutes = minutesPer.reduce((a, b) => a + b, 0);
  const quote = Math.max(estimateCostUsd(model, 0, 0, totalMinutes), estimateCostUsd(WHISPER_TURBO, 0, 0, totalMinutes));
  if (s.user.id > 0) {
    let held: Awaited<ReturnType<typeof aiBudget.reserveAiBudget>>;
    // D762: held at the billed price, as each chunk is then charged through the router.
    try { held = await aiBudget.reserveAiBudget(c.env, s.user.id, aiBudget.billedUsdToMicro(quote, await aiBudget.memberChargeMultiplier(c.env, s.user.id))); }
    catch { return json({ ok: false, refusal: 'misconfigured', message: 'Unreadable: your AI allowance and top-up balance could not be checked.' }, 503); }
    if (!held.ok) {
      await recordReceipt(c.env, s.session.id, {
        kind: 'final', model, requested_model: model, fallback_used: false,
        audio_minutes: totalMinutes, cost_microusd: 0, outcome: 'refused', refusal: held.refusal,
      });
      // D791: a paused member is refused 403, in the pause's words; a budget stop is 402.
      return json({ ok: false, refusal: held.refusal, message: budgetRefusalMessage(held.refusal, held.refusal === 'spend_limit' ? held : null) },
        held.refusal === 'ai_paused' ? 403 : 402);
    }
    await aiBudget.settleAiReservation(c.env, held.reservation, 0, true);
  }

  await c.env.DB.prepare(`UPDATE interview_sessions SET status = 'transcribing', updated_at = datetime('now') WHERE id = ?`)
    .bind(s.session.id).run();

  const segments: StoredSegment[] = [];
  let language: string | null = null;
  let modelUsed = model;
  let fallback = false;
  let costMicro = 0;
  let cursorMs = 0;
  for (let i = 0; i < chunks.length; i++) {
    const ch = chunks[i];
    const fail = async (refusal: string, message: string, status: number) => {
      await c.env.DB.prepare(`UPDATE interview_sessions SET status = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(s.session.status, s.session.id).run();
      await recordReceipt(c.env, s.session.id, {
        kind: 'final', model: modelUsed, requested_model: model, fallback_used: fallback,
        audio_minutes: totalMinutes, cost_microusd: costMicro, outcome: refusal.startsWith('budget') ? 'refused' : 'failed', refusal,
      });
      return json({ ok: false, refusal, message }, status);
    };
    const offset = ch.start_ms ?? cursorMs;
    // The same per-chunk call the processing job makes (D685 §5.9).
    const r = await transcribeChunk(c.env, {
      session: s.session, userId: s.user.id, chunk: ch, model, intervieweeName: s.interview.interviewee_name, offsetMs: offset,
      // D778 part 6: the press's page and option win; the inventory's stand for a client that sent none.
      rail: railFor(c, { page: CUSTOMER_RESEARCH_PAGE, option: TRANSCRIBE_OPTIONS.recording }, `session:${s.session.id}`),
    });
    if (!r.ok) return fail(r.refusal, r.message, r.refusal === 'chunk_missing' ? 502 : r.budget ? 402 : 503);
    costMicro += r.costMicro;
    if (r.fallback) { fallback = true; modelUsed = r.model; }
    language = language || r.language;
    const placed = r.segments;
    segments.push(...placed);
    const lastEnd = placed.reduce((m, p) => Math.max(m, p.end_ms ?? 0), offset);
    cursorMs = Math.max(cursorMs, lastEnd);
  }

  const transcript = await replaceWithFinal(c.env, s.session, segments, modelUsed, language);
  await recordReceipt(c.env, s.session.id, {
    kind: 'final', model: modelUsed, requested_model: model, fallback_used: fallback,
    audio_minutes: totalMinutes, cost_microusd: costMicro, outcome: 'ok',
  });
  return json({
    ok: true,
    transcript,
    language,
    segments: segments.length,
    usage: { model: modelUsed, requested_model: model, fallback_used: fallback, audio_minutes: totalMinutes, cost_microusd: costMicro },
  });
});

// D878 (#2525) — Rename speaker (MC5): one speaker's name in every passage
// of the session, so "Speaker 3" becomes a name once, not line by line.
sessions.patch('/sessions/:id/speakers', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const body = await c.req.json<any>().catch(() => ({}));
  const from = text(body?.from, 80);
  const to = text(body?.to, 80);
  if (!from || !to) return json({ detail: 'speaker_label_required' }, 400);
  const r = await c.env.DB.prepare(
    'UPDATE interview_transcript_segments SET speaker_label = ? WHERE session_id = ? AND speaker_label = ?',
  ).bind(to, s.session.id, from).run();
  const renamed = Number(r.meta?.changes || 0);
  if (!renamed) return notFound('Speaker');
  return json({ ok: true, speaker_label: to, renamed });
});

sessions.patch('/sessions/:id/segments/:segmentId', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const body = await c.req.json<any>().catch(() => ({}));
  const label = text(body?.speaker_label, 80);
  if (!label) return json({ detail: 'speaker_label_required' }, 400);
  const r = await c.env.DB.prepare(
    'UPDATE interview_transcript_segments SET speaker_label = ? WHERE id = ? AND session_id = ?',
  ).bind(label, Number(c.req.param('segmentId')), s.session.id).run();
  if (!Number(r.meta?.changes || 0)) return notFound('Segment');
  return json({ ok: true, speaker_label: label });
});

/**
 * One session's cost lines, in time order: `kind` is the step. D658 — the
 * language-model lines (Structured, Re-structured, Asked) live in
 * `interview_structure_receipts` (446), because this table's CHECK admits
 * only speech-to-text kinds; D685's summary lines (Summarised, Re-summarised)
 * in `interview_summary_receipts` (453). The receipt route and the Customer
 * research record's Cost section (D690, #1692) both read it.
 */
export async function sessionReceiptLines(env: Env, sessionId: number): Promise<any[]> {
  const rows = await env.DB.prepare(
    `SELECT kind, model, requested_model, fallback_used, audio_minutes, cost_microusd, outcome, refusal, created_at
       FROM (
         SELECT kind, model, requested_model, fallback_used, audio_minutes, cost_microusd, outcome, refusal, created_at, id, 0 AS src
           FROM interview_session_receipts WHERE session_id = ?
         UNION ALL
         SELECT step, model, requested_model, fallback_used, 0, cost_microusd, outcome, refusal, created_at, id, 1
           FROM interview_structure_receipts WHERE session_id = ?
         UNION ALL
         SELECT step, model, requested_model, fallback_used, 0, cost_microusd, outcome, refusal, created_at, id, 2
           FROM interview_summary_receipts WHERE session_id = ?
       ) ORDER BY created_at, src, id`,
  ).bind(sessionId, sessionId, sessionId).all();
  return rows.results || [];
}

sessions.get('/sessions/:id/receipt', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  const items = await sessionReceiptLines(c.env, s.session.id);
  let budget: Record<string, unknown> | null = null;
  let budgetError: string | null = null;
  try {
    const b: any = await aiBudget.loadAiBudget(c.env, s.user.id);
    budget = {
      // D783: a member has no day cap, so nothing is left "today" apart from the month.
      day_left_microusd: b.daily_capped ? Math.max(0, b.daily_microusd - b.day_spend_microusd - b.day_reserved_microusd) : null,
      month_left_microusd: Math.max(0, b.monthly_microusd - b.month_spend_microusd - b.month_reserved_microusd),
      balance_microusd: b.balance_microusd,
    };
  } catch {
    budgetError = 'Unreadable: your AI allowance and top-up balance could not be read.';
  }
  return json({
    items,
    total_cost_microusd: items.reduce((a: number, r: any) => a + Number(r.cost_microusd || 0), 0),
    budget,
    budget_error: budgetError,
  });
});

/**
 * D690 (#1692) — a session's recorded audio, as one signed download per
 * chunk (decision 11): `{ parts: [{ seq, url, mime, start_ms, expires_at }] }`
 * in `seq` order, or null when the session has no chunk.
 *
 * Each URL is `routes/files.ts`' single-use, two-minute token (audience
 * `validate-audio:<session uid>`), served as an attachment, so a player
 * fetches each part once, as a blob, and asks again for fresh URLs. Every key
 * is checked against `AUDIO_PREFIX` first, as transcribe checks it.
 */
export async function sessionAudioParts(env: Env, session: SessionRow, userId: number):
  Promise<Array<{ seq: number; url: string; mime: string | null; start_ms: number | null; expires_at: string }> | null> {
  const chunks = await listChunks(env, session.id);
  if (!chunks.length) return null;
  if (chunks.some((ch) => !ch.r2_key.startsWith(AUDIO_PREFIX))) throw new Error('A chunk key is outside validate-audio/');
  const parts = [];
  for (const ch of chunks) {
    const { token, expires_at } = await mintDownloadToken(env, {
      key: ch.r2_key, audience: `validate-audio:${session.uid}`, userId, ttlSec: 120,
    });
    parts.push({ seq: Number(ch.seq), url: `/api/files/dl/${token}`, mime: ch.mime ?? null, start_ms: ch.start_ms ?? null, expires_at });
  }
  return parts;
}

// D690 (#1692) — Open recording. Behind `scopeSession`, so anyone who cannot
// write the venture gets 404, as for every other session route.
sessions.get('/sessions/:id/audio', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  // D754 (#1893): audio is played back only while consent stands — not on a
  // session whose consent was withdrawn, nor on a chat that never had it.
  // Discard (DELETE) still works.
  const blocked = await consentRefusal(c.env, s.session);
  if (blocked) return blocked;
  try {
    const parts = await sessionAudioParts(c.env, s.session, Number(s.user.id));
    // D877: audio removed while the text stayed says so, and why.
    if (!parts && s.session.audio_removed_at) {
      return json({ detail: 'audio_removed', reason: s.session.audio_removed_reason ?? null, removed_at: s.session.audio_removed_at,
        message: s.session.audio_removed_reason === 'retention'
          ? 'This call\'s audio was removed after your retention period. Its transcript is kept.'
          : 'You deleted this session\'s audio. Its transcript is kept.' }, 404);
    }
    if (!parts) return json({ detail: 'This session has no recorded audio.' }, 404);
    return json({ parts });
  } catch (e) {
    console.error('[sessions] audio refused:', (e as Error).message);
    return json({ detail: 'storage_read_failed' }, 502);
  }
});

/**
 * D685 §5.9 — a run that is moving is waited for; a failed or stale one
 * (including a row the old synchronous route left in `transcribing`) is not.
 */
function runMoving(session: SessionRow): boolean {
  const moving = session.processing_stage && !['done', 'failed'].includes(session.processing_stage) && !isStale(session);
  const legacyStuck = !session.processing_stage && session.status === 'transcribing';
  return Boolean(moving || (legacyStuck && !isStale({ ...session, processing_stage: 'transcribing', processing_updated_at: session.updated_at })));
}

// D877 (#2524) — remove the session's audio and keep its text. The same
// wait as deleting the session: a run that is moving still reads the chunks.
sessions.delete('/sessions/:id/audio', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  try { await stopSessionBot(c.env, s.session.id, s.session.created_by_user_id); } catch (e) { return botFailure(e); }
  s.session = (await loadSession(c.env, s.session.id)) ?? s.session;
  if (runMoving(s.session)) return json({ detail: 'transcribing', message: 'Wait for the transcript to finish.' }, 409);
  try {
    const r = await deleteSessionAudio(c.env, s.session, s.user.id, 'deleted');
    const after = await loadSession(c.env, s.session.id);
    return json({ ok: true, audio_chunks_deleted: r.keys.length, audio_removed_at: after?.audio_removed_at ?? null, audio_removed_reason: after?.audio_removed_reason ?? null });
  } catch (e) {
    console.error('[sessions] audio delete failed:', (e as Error).message);
    return json({ detail: 'delete_failed' }, 502);
  }
});

sessions.delete('/sessions/:id', async (c) => {
  const s = await scopeSession(c);
  if (s instanceof Response) return s;
  try { await stopSessionBot(c.env, s.session.id, s.session.created_by_user_id); } catch (e) { return botFailure(e); }
  s.session = (await loadSession(c.env, s.session.id)) ?? s.session;
  if (runMoving(s.session)) return json({ detail: 'transcribing', message: 'Wait for the transcript to finish.' }, 409);
  try {
    const r = await deleteSession(c.env, s.session, s.user.id);
    return json({ ok: true, audio_chunks_deleted: r.keys.length });
  } catch (e) {
    console.error('[sessions] delete failed:', (e as Error).message);
    return json({ detail: 'delete_failed' }, 502);
  }
});

export default sessions;
