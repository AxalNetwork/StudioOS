/**
 * D9280 (#9280): the Record step in the Eadwyn chat (D9274, REC1 and REC1B). A title, what it is, and the
 * recorder's word that everyone agreed; Start stays off until then, with its reason.
 *
 * It records through what Validate › Record a session uses: one setup call (`kind: 'conversation'`, D9279) and the
 * app's one recorder (`lib/activeRecording.js`), whose microphone is asked for inside the Start press. Nothing
 * records and nothing is written before that press. The notetaker is offered beside it; where this deployment or
 * this member cannot send it, the choice stays and says "Not available yet" (owner's answer A to D9274 Q3).
 *
 * A call is recorded here as this device's microphone with the call on speaker. A call's tab is not offered: the
 * owner ended recording a meeting from the browser (D1358).
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Mic, X } from 'lucide-react';
import { interviewSessionsApi } from '../../lib/api/interviewSessions.js';
import { channelsApi } from '../../lib/api/channels.js';
import { liveRefusal } from '../../lib/activeRecording.js';
import { getRecorder } from '../../contexts/ActiveRecordingContext.jsx';
import { useLightboxFocus } from '../../ui/Lightbox.jsx';
import { newStartKey, startRefusal } from '../../pages/founder/recordSetup.js';
import { botPlatform, botRefusal } from '../../pages/founder/meetingBotSession.js';
import MeetingBotConsentNotice from '../../pages/founder/MeetingBotConsentNotice.jsx';
import { rowOf } from '../../lib/commands/pickerModel.js';
import { ENTRIES } from '../../lib/commands/registry.js';
import { ChooseProject } from './CommandPicker.jsx';
import { PURPOSES, allowanceLine, openBody, startBlock } from './sessionCardModel.js';

const FIELD = 'mt-1 block w-full min-h-[44px] rounded-lg border border-gray-300 bg-white px-3 text-[13px] font-normal text-gray-900 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100 md:min-h-[38px]';
const GHOST = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-gray-300 bg-white px-4 text-[13px] font-semibold text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 md:min-h-[38px]';
const SOLID = 'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-violet-700 px-4 text-[13px] font-bold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[38px]';
const PLATFORM = { zoom: 'Zoom', google_meet: 'Google Meet', teams: 'Microsoft Teams' };

/** Can the notetaker be sent, for the second choice: `checking`, `available`, `unavailable` or `unreadable`. */
export function notetakerState(read) {
  if (read === undefined) return 'checking';
  if (!read || typeof read.platforms !== 'object' || read.platforms === null) return 'unreadable';
  return Object.values(read.platforms).some((v) => v === true) ? 'available' : 'unavailable';
}
const NOTETAKER_LINE = {
  checking: 'Checking whether it can join…',
  available: 'It joins a Meet, Zoom or Teams link and records there.',
  unavailable: 'The notetaker is in a limited release. Record here instead.',
  unreadable: 'Unavailable: whether it can join could not be read. Record here instead.',
};

export default function RecordSession({
  dest, space, allowance = null, onStarted, onClose, api = interviewSessionsApi, bots = channelsApi, recorder = getRecorder(),
}) {
  const [project, setProject] = useState(dest);
  const [how, setHow] = useState('here');
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('team_meeting');
  const [link, setLink] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [bot, setBot] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const box = useRef(null);
  // One key per choice: a Start pressed again after a lost answer opens the same recording, never a second one. The
  // notetaker has its own, or "Record here" after a failed send would replay the call it had set up.
  const key = useRef(null);
  if (!key.current) key.current = newStartKey();
  const heading = useId();
  const why = useId();
  const onTab = useLightboxFocus(box, { onClose: () => { if (!busy) onClose(); } });
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => bots.botAvailability()).then((r) => { if (live) setBot(r ?? null); }, () => { if (live) setBot(null); });
    return () => { live = false; };
  }, [bots]);

  const canSend = notetakerState(bot) === 'available';
  const sending = how === 'notetaker' && canSend;
  const platform = botPlatform(link);
  const block = startBlock({ title, consent: agreed })
    || (sending && !platform ? 'Paste a Google Meet, Zoom or Teams link to send the notetaker.' : null)
    || (sending && bot.platforms[platform] !== true ? `The notetaker is not available yet for ${PLATFORM[platform]}.` : null);

  const start = useCallback(async () => {
    if (block || busy || !project) return;
    setRefusal(null);
    const held = sending ? null : liveRefusal(recorder.getSnapshot(), recorder.isCapturing());
    if (held) { setRefusal({ text: held.text, liveHref: `/validate/record/live?session=${encodeURIComponent(held.sessionId)}` }); return; }
    // The microphone is asked for inside this press, or iOS starts it suspended (D685 §5.6.5).
    if (!sending) recorder.prepare();
    setBusy(true);
    let opened = null;
    try {
      const r = await api.open(openBody({ projectId: project.id, title, purpose, clientKey: `${key.current}${sending ? '-bot' : ''}`, ...(sending ? { link, platform } : {}) }));
      opened = r.session;
      if (sending) {
        await api.sendBot(r.session.id, { meeting_url: link.trim() });
        onStarted({ ...r.session, submitted_via: 'meeting_bot' });
        return;
      }
      onStarted(r.session);
      recorder.begin({ session: r.session, interview: null, callLabel: r.call_label ?? null, points: [], video: false });
    } catch (e) {
      if (!sending) recorder.release();
      setRefusal(opened && sending ? { text: botRefusal(e) } : startRefusal(e));
      setBusy(false);
    }
  }, [block, busy, project, sending, recorder, api, title, purpose, link, platform, onStarted]);

  const quota = allowanceLine(allowance, project?.name || 'this project');
  const options = [
    { key: 'here', icon: Mic, name: 'Record here', line: 'This device’s microphone. Put a call on speaker.' },
    { key: 'notetaker', icon: Bot, name: 'Send the notetaker to a call', line: NOTETAKER_LINE[notetakerState(bot)], off: !canSend, tag: notetakerState(bot) === 'unavailable' ? 'Not available yet' : null },
  ];
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={heading} tabIndex={-1} onKeyDown={onTab} data-testid="record-session"
        className="flex max-h-[92dvh] w-full max-w-[620px] flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl dark:bg-gray-900 sm:rounded-2xl">
        <header className="flex items-start gap-3 border-b border-gray-200 px-5 py-4 dark:border-gray-800">
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[10.5px] font-extrabold uppercase tracking-[0.09em] text-gray-600 dark:text-gray-400">Eadwyn{project ? ` · ${project.name}` : ''}</p>
            <h2 id={heading} className="m-0 text-[19px] font-extrabold text-gray-900 dark:text-gray-100">Record a session</h2>
            <p className="m-0 text-[12.5px] text-gray-600 dark:text-gray-400">The summary and proposed findings come back to this chat.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="flex h-11 w-11 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"><X size={18} aria-hidden="true" /></button>
        </header>
        {!project ? (
          <ChooseProject row={rowOf(ENTRIES.find((e) => e.id === 'shortcut.record'), space)} space={space} onBack={onClose} onOpen={setProject} />
        ) : (
          <>
            <div className="flex flex-col gap-4 overflow-y-auto px-5 py-4">
              <div role="radiogroup" aria-label="How" className="grid gap-2.5 sm:grid-cols-2">
                {options.map((o) => {
                  const on = how === o.key;
                  return (
                    <button key={o.key} type="button" role="radio" aria-checked={on} aria-disabled={o.off || undefined} data-testid={`record-how-${o.key}`}
                      onClick={() => { if (!o.off) setHow(o.key); }}
                      className={`flex flex-col gap-1 rounded-xl border p-3 text-left ${on ? 'border-violet-600 bg-violet-50 dark:border-violet-500 dark:bg-violet-950/40' : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900'} ${o.off ? 'cursor-default' : ''}`}>
                      <o.icon size={16} aria-hidden="true" className="text-violet-700 dark:text-violet-300" />
                      <b className="text-[13px] text-gray-900 dark:text-gray-100">{o.name}</b>
                      {o.tag ? <span className="self-start rounded border border-gray-300 px-1.5 py-0.5 text-[10.5px] font-bold text-gray-700 dark:border-gray-600 dark:text-gray-300">— {o.tag}</span> : null}
                      <span className="text-[12px] text-gray-600 dark:text-gray-400">{o.line}</span>
                    </button>
                  );
                })}
              </div>
              {sending ? (
                <label className="text-[12.5px] font-semibold text-gray-900 dark:text-gray-100">Meeting link
                  <input type="url" className={FIELD} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" data-testid="record-link" />
                  <span className="mt-1 block text-[11.5px] font-normal text-gray-600 dark:text-gray-400">Meet, Zoom or Teams. The notetaker joins the call and records it there.</span>
                </label>
              ) : null}
              <label className="text-[12.5px] font-semibold text-gray-900 dark:text-gray-100">Title
                <input className={FIELD} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Weekly product sync" data-testid="record-title" />
              </label>
              <div role="radiogroup" aria-label="What it is" className="flex flex-col gap-1.5">
                <span aria-hidden="true" className="text-[12.5px] font-semibold text-gray-900 dark:text-gray-100">What it is</span>
                <div className="flex flex-wrap gap-2">
                  {PURPOSES.map((p) => (
                    <button key={p.value} type="button" role="radio" aria-checked={purpose === p.value} onClick={() => setPurpose(p.value)} data-testid={`record-purpose-${p.value}`}
                      className={`min-h-[44px] rounded-full border px-3.5 text-[12.5px] font-semibold md:min-h-[34px] ${purpose === p.value ? 'border-violet-600 bg-violet-50 text-violet-900 dark:border-violet-500 dark:bg-violet-950/40 dark:text-violet-100' : 'border-gray-300 bg-white text-gray-800 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200'}`}>{p.label}</button>
                  ))}
                </div>
              </div>
              <fieldset className="rounded-xl border border-gray-200 px-3 pb-3 dark:border-gray-700">
                <legend className="px-1 text-[12.5px] font-semibold text-gray-900 dark:text-gray-100">Consent</legend>
                <label className="flex min-h-[44px] items-start gap-2.5 text-[13px] text-gray-900 dark:text-gray-100">
                  <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} data-testid="record-consent" className="mt-0.5 h-5 w-5 flex-shrink-0 accent-violet-700" />
                  <span><b>{sending ? 'Everyone on the call has agreed.' : 'Everyone being recorded has agreed.'}</b>
                    <span className="block text-[12px] text-gray-600 dark:text-gray-400">You record this on everyone’s behalf. Without it, nothing records and nothing is written.</span></span>
                </label>
                {sending ? <MeetingBotConsentNotice /> : null}
              </fieldset>
              {quota ? <p className="m-0 text-[12px] text-gray-600 dark:text-gray-400" data-testid="record-allowance">{quota}</p> : null}
              {refusal ? (
                <p role="alert" className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200" data-testid="record-refusal">
                  {refusal.text}{refusal.liveHref ? <> <Link to={refusal.liveHref} className="font-semibold underline">Return to that recording</Link></> : null}
                </p>
              ) : null}
            </div>
            <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-200 px-5 py-3 dark:border-gray-800">
              <span id={why} className="min-w-[180px] flex-1 text-[12px] text-gray-600 dark:text-gray-400" data-testid="record-why">{block || 'It stays in this chat, and is listed in Validate › Customer research. It is not an interview.'}</span>
              <button type="button" onClick={onClose} disabled={busy} className={GHOST}>Cancel</button>
              <button type="button" onClick={start} disabled={busy} aria-disabled={block ? true : undefined} aria-describedby={why} data-testid="record-start" className={`${SOLID} ${block ? 'cursor-not-allowed opacity-50' : ''}`}>
                {sending ? null : <Mic size={14} aria-hidden="true" />}{busy ? 'Starting…' : sending ? 'Send the notetaker' : 'Start recording'}
              </button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
