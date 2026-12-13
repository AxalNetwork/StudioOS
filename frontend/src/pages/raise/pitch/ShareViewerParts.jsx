import React, { useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import { deckPublishApi } from '../../../lib/api/deckPublish.js';
import { reportError } from '../../../lib/log';
import {
  ACCEPT_AND_OPEN, NDA_GATE_TITLE, NDA_UNREADABLE, SIGN_IN_TO_ACCEPT, closedCard, figureChips, frozenLine,
} from './shareModel';
import { VOICE_LABEL, sharedVoice } from './voiceModel';
import { ndaFailure } from './pitchSafeErrors.js';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { ProofPill, ProofSheet } from './ShareProof.jsx';

/**
 * D902 (#2681) — the parts of the investor's viewer (PD20, PD22) that a link's
 * NDA and its closed state need. The share read decides: a link that asks for
 * the NDA sends no card until it is accepted on this link, and a closed link
 * sends the venture's name and nothing from the deck.
 */

const CARD = 'mx-auto mt-12 flex max-w-xl flex-col gap-3 rounded-[14px] border border-gray-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900';
const MUTED = 'text-[13px] leading-[1.5] text-gray-600 dark:text-slate-400';
const BTN = 'inline-flex min-h-[38px] items-center justify-center rounded-lg px-4 text-sm font-semibold';

/** PD22: "This link is no longer open." and who to ask. Nothing from the deck is shown. */
export function ClosedLink({ error }) {
  const card = closedCard(error);
  return (
    <div className={CARD} data-testid="share-closed">
      <h1 className="m-0 text-lg font-semibold text-gray-900 dark:text-slate-100">{card.title}</h1>
      <p className={`m-0 ${MUTED}`}>{card.line}</p>
    </div>
  );
}

/**
 * PD20 A: the NDA's text, a name field and Accept and open. Accepting needs a
 * signed-in account (the owner has not answered otherwise); without one, the
 * gate offers Sign in and comes back to this link.
 */
export function NdaGate({ token, gate, onAccepted }) {
  const [nda, setNda] = useState({ status: 'loading', text: null });
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);

  useEffect(() => {
    let alive = true;
    api.deckShareNdaText(token)
      .then((r) => { if (alive) setNda({ status: 'ok', text: String(r?.text || '') }); })
      .catch((e) => { reportError('NdaGate:text', e); if (alive) setNda({ status: 'error', text: null }); });
    return () => { alive = false; };
  }, [token]);

  const accept = async () => {
    if (!name.trim() || busy || nda.status !== 'ok') return;
    setBusy(true); setFailed(null);
    try {
      await api.deckShareNda(token, { signed_by: name.trim() });
      onAccepted?.();
    } catch (e) {
      reportError('NdaGate:accept', e);
      setFailed(ndaFailure(e));
    } finally { setBusy(false); }
  };

  const here = typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '';
  return (
    <div className={CARD} data-testid="share-nda-gate">
      <span className="font-mono text-[10.5px] uppercase tracking-[.07em] text-gray-500 dark:text-slate-400">
        {gate?.project_name || 'This venture'} · {frozenLine({ version: gate?.frozen?.version, created_at: gate?.frozen?.as_of })}
      </span>
      <h1 className="m-0 text-lg font-semibold text-gray-900 dark:text-slate-100">{NDA_GATE_TITLE}</h1>
      {nda.status === 'loading' ? <p className={`m-0 ${MUTED}`}>Reading the NDA…</p> : null}
      {nda.status === 'error' ? <p role="alert" className={`m-0 ${MUTED}`} data-testid="share-nda-unreadable">{NDA_UNREADABLE}</p> : null}
      {nda.status === 'ok' ? (
        <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-[12.5px] leading-[1.55] text-gray-800 dark:bg-slate-800 dark:text-slate-200" data-testid="share-nda-text">{nda.text}</div>
      ) : null}
      {gate?.signed_in ? (
        <>
          <label className="flex flex-col gap-1 text-[12.5px] text-gray-700 dark:text-slate-300">
            Your full name
            <input className="min-h-[36px] rounded-lg border border-gray-300 px-2.5 dark:border-slate-600 dark:bg-slate-900" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} data-testid="share-nda-name" />
          </label>
          <button type="button" className={`${BTN} bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50`} onClick={accept} disabled={busy || !name.trim() || nda.status !== 'ok'} data-testid="share-nda-accept">
            {busy ? 'Recording…' : ACCEPT_AND_OPEN}
          </button>
        </>
      ) : (
        <a className={`${BTN} bg-violet-600 text-white hover:bg-violet-700`} href={`/login?next=${encodeURIComponent(here)}`} data-testid="share-nda-sign-in">{SIGN_IN_TO_ACCEPT}</a>
      )}
      <p className={`m-0 text-[12px] ${MUTED}`}>Nothing from the deck opens until the NDA is accepted. Accepting is recorded with the venture.</p>
      {failed ? <p role="alert" className="m-0 text-[12.5px] font-semibold text-red-600 dark:text-red-400" data-testid="share-nda-failed">{failed}</p> : null}
    </div>
  );
}

export const EMAIL_GATE_TITLE = 'Enter your email to read this deck';
export const EMAIL_GATE_NOTE = 'The venture sees the address you give. Nothing from the deck opens until you do.';

/**
 * D1564 (#3811; owner decision E = B): a link published as a page asks for
 * the reader's email first. The share read sends no card, and uses no view,
 * until this browser has given one on this link.
 */
export function EmailGate({ token, gate, onPassed }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const ok = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
  const submit = async (e) => {
    e?.preventDefault?.();
    if (!ok || busy) return;
    setBusy(true); setFailed(null);
    try {
      await deckPublishApi.gateEmail(token, email.trim());
      onPassed?.();
    } catch (err) {
      reportError('EmailGate:submit', err);
      setFailed(userFacingRaiseError(err, { fallback: 'Your email could not be recorded. Try again.', scope: 'raise:pitch:share-email' }));
    } finally { setBusy(false); }
  };
  return (
    <div className="px-4">
    <form className={CARD} onSubmit={submit} data-testid="share-email-gate">
      <span className="font-mono text-[10.5px] uppercase tracking-[.07em] text-gray-500 dark:text-slate-400">
        {gate?.project_name || 'This venture'} · {frozenLine({ version: gate?.frozen?.version, created_at: gate?.frozen?.as_of })}
      </span>
      <h1 className="m-0 text-lg font-semibold text-gray-900 dark:text-slate-100">{EMAIL_GATE_TITLE}</h1>
      <label className="flex flex-col gap-1 text-[12.5px] text-gray-700 dark:text-slate-300">
        Your email
        <input type="email" autoComplete="email" inputMode="email" className="min-h-[44px] rounded-lg border border-gray-300 px-2.5 dark:border-slate-600 dark:bg-slate-900"
          value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} data-testid="share-email-input" />
      </label>
      <button type="submit" className={`${BTN} min-h-[44px] bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50`} disabled={busy || !ok} data-testid="share-email-submit">
        {busy ? 'Opening…' : 'Read the deck'}
      </button>
      <p className={`m-0 text-[12px] ${MUTED}`}>{EMAIL_GATE_NOTE}</p>
      {failed ? <p role="alert" className="m-0 text-[12.5px] font-semibold text-red-600 dark:text-red-400" data-testid="share-email-failed">{failed}</p> : null}
    </form>
    </div>
  );
}

/**
 * PD20 B: each figure on the shared version with a small source chip under it. D9786 (PS-14): a figure the
 * share read sent with a data-room citation also carries "See the proof", which opens its proof sheet.
 */
export function FigureSources({ slides, token = null, venture = null }) {
  const rows = figureChips(slides);
  const [proof, setProof] = useState(null);
  if (!rows.length) return null;
  return (
    <section className="deck-print-cta mx-auto my-6 flex max-w-4xl flex-col gap-2 px-4" data-testid="share-figure-sources" aria-label="Figures and their sources">
      <span className="font-mono text-[10.5px] uppercase tracking-[.07em] text-gray-500 dark:text-slate-400">Figures and their sources</span>
      <div className="flex flex-wrap gap-2">
        {rows.map((r, i) => (
          <div key={`${r.card}-${i}`} className="flex flex-col rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900">
            <span className="text-[12.5px] font-semibold text-gray-900 dark:text-slate-100">{r.label} · {r.value}</span>
            <span className="mt-1 self-start rounded-full bg-gray-100 px-2 py-0.5 font-mono text-[10px] text-gray-600 dark:bg-slate-800 dark:text-slate-400">Card {r.card} · {r.chip}</span>
            {token && r.proofRef ? <ProofPill fig={r} onOpen={(fig, el) => setProof({ fig, opener: { current: el } })} /> : null}
          </div>
        ))}
      </div>
      {proof ? <ProofSheet token={token} fig={proof.fig} venture={venture} returnFocusTo={proof.opener} onClose={() => setProof(null)} /> : null}
    </section>
  );
}

/**
 * D1569 (#3816): each card's AI voice-over, always labelled "AI voice". The
 * share read sends a card's voice only as a signed link, after every gate of
 * the link passed (`withVoiceLinks`); a card without one draws nothing.
 */
export function CardVoices({ slides }) {
  const rows = (slides || []).map((s, i) => ({ i, v: sharedVoice(s), title: typeof s?.title === 'string' ? s.title : '' })).filter((r) => r.v);
  if (!rows.length) return null;
  return (
    <section className="deck-print-cta mx-auto my-6 flex max-w-4xl flex-col gap-2 px-4" data-testid="share-card-voices" aria-label={`${VOICE_LABEL} on these cards`}>
      <span className="font-mono text-[10.5px] uppercase tracking-[.07em] text-gray-500 dark:text-slate-400">{VOICE_LABEL}</span>
      {rows.map((r) => (
        <div key={r.i} className="flex flex-col gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900" data-testid={`share-card-voice-${r.i + 1}`}>
          <span className="text-[12.5px] font-semibold text-gray-900 dark:text-slate-100">
            Card {r.i + 1}{r.title ? ` · ${r.title}` : ''} <span className="ml-1 rounded-full bg-violet-100 px-2 py-0.5 text-[10.5px] font-bold text-violet-700 dark:bg-violet-950/40 dark:text-violet-300">{r.v.label}</span>
          </span>
          <audio controls preload="none" src={r.v.url} className="w-full" aria-label={`${r.v.label}: card ${r.i + 1}`} />
        </div>
      ))}
    </section>
  );
}
