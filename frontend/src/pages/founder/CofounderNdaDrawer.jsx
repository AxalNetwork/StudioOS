import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Circle } from 'lucide-react';
import Sheet from '../../ui/Sheet.jsx';
import { cofounderNdaApi } from '../../lib/api/cofounderNda.js';
import {
  NDA_TITLE, NAME_MAX, PLAIN, SIGN_WHY, closedLine, longDay, ndaSections, ndaTitle, partyOf, partyParam, readFailure,
  signFailure, signReady,
} from './cofounderNdaModel.js';

/**
 * D9801 (#9801, split from #9089): one co-founder connection's mutual NDA, a 640 drawer on Team › Co-founders and a full-screen sheet
 * on a phone (canvas TMN01, TMN02, TMN06, TMN07B–C; owner pick Q-B A). The reader sees their own copy and who has
 * signed, ticks the box, types their name and signs; the form stays put on a failure. An admin who is not one of the
 * two founders reads with no form and no Close (Q-C A), and picks Founder A's or Founder B's copy with `?party=a|b`
 * (default B, D4570-p17; the TMN06J departure in D9801). Opened by `/build/team?tab=cofounders&connection=<uid>`,
 * also for an admin with no company. Who is a party comes from `partyOf`: the reply's `i_am_party` once #9802 ships,
 * until then the admin's own connection list; when neither can be read the drawer stays read only.
 *
 * Not recorded (no route, D9801-p2): a notice to the other founder when one signs, and a PDF of the signed NDA.
 */

const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-gray-300 px-3 py-2 text-[13px] font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800';
const PRIMARY = 'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-violet-600 px-3 py-2 text-[13px] font-semibold text-white hover:bg-violet-700 dark:bg-violet-600 dark:hover:bg-violet-500';
const OFF = 'inline-flex min-h-[44px] cursor-not-allowed items-center justify-center rounded-lg bg-gray-200 px-3 py-2 text-[13px] font-semibold text-gray-500 dark:bg-gray-800 dark:text-gray-400';
const CHIP = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold';
const CHIPS = {
  ready: `${CHIP} border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-800 dark:bg-violet-900/30 dark:text-violet-300`,
  ok: `${CHIP} border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300`,
  ref: `${CHIP} border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-900/30 dark:text-rose-300`,
  un: `${CHIP} border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-900/30 dark:text-rose-300`,
  none: `${CHIP} border-gray-200 bg-gray-50 text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300`,
  nr: `${CHIP} border-dashed border-gray-300 bg-white text-gray-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-400`,
  load: `${CHIP} border-gray-200 bg-white text-gray-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400`,
};
const Chip = ({ kind, glyph, children, testid }) => (
  <span className={CHIPS[kind]} data-testid={testid}><span aria-hidden="true">{glyph}</span>{children}</span>
);

/** "✓ You signed 26 Nov 2026 as Avery Stone" / "○ Jordan has not signed": a word and a glyph, never colour alone. */
export function SignatureLines({ conn, other, admin = false }) {
  // An admin who is not a party is read as side B (cofounder.ts serializeConnectionFor): i_* is Founder B, they_* and
  // the counterparty are Founder A.
  const rows = admin
    ? [[`Founder A (${other})`, conn?.they_signed_at, conn?.they_signed_name], ['Founder B', conn?.i_signed_at, conn?.i_signed_name]]
    : [['You', conn?.i_signed_at, conn?.i_signed_name], [other, conn?.they_signed_at, conn?.they_signed_name]];
  return (
    <ul className="space-y-1 text-[13px] text-gray-700 dark:text-gray-300" aria-label="Who has signed the NDA" data-testid="nda-signatures">
      {rows.map(([who, at, name]) => {
        const when = longDay(at);
        return (
          <li key={who} className="flex items-start gap-1.5">
            {at
              ? <Check size={14} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              : <Circle size={14} className="mt-0.5 shrink-0 text-gray-400" aria-hidden="true" />}
            <span>
              {at ? `${who} signed ${when || '(date not recorded)'}` : `${who} ${who === 'You' ? 'have' : 'has'} not signed`}
              {at && name ? ` as ${name}` : ''}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The NDA text: a focusable region that scrolls inside the drawer, a heading per clause (TMN09A). */
export function NdaText({ body }) {
  const parts = ndaSections(body);
  return (
    <div role="document" aria-label="NDA text" tabIndex={0} data-testid="nda-text"
      className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-4 text-[13px] leading-relaxed text-gray-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:border-gray-800 dark:bg-gray-950 dark:text-gray-200">
      {parts.map((p, i) => (
        <div key={i} className={i ? 'mt-3' : ''}>
          {p.heading ? <h4 className="text-[13px] font-semibold text-gray-900 dark:text-gray-100">{p.heading}</h4> : null}
          <p className={p.lines ? 'whitespace-pre-line' : ''}>{p.text}</p>
        </div>
      ))}
    </div>
  );
}

/** The fixed sign form (TMN01, TMN02A, TMN06E): Sign stays off until the box is ticked and a name typed. */
export function SignForm({ ticked, name, busy, error, onTick, onName, onSign, onCancel }) {
  const ready = signReady(ticked, name);
  const tickErr = error?.field === 'tick';
  const nameErr = error?.field === 'name';
  return (
    <form aria-busy={busy ? 'true' : 'false'} data-testid="nda-sign-form"
      onSubmit={(e) => { e.preventDefault(); if (ready && !busy) onSign?.(); }} className="space-y-2.5">
      <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-[13px] text-gray-900 dark:text-gray-100">
        <input type="checkbox" checked={!!ticked} disabled={busy} onChange={(e) => onTick?.(e.target.checked)}
          aria-describedby={tickErr ? 'nda-sign-error' : undefined} data-testid="nda-accept"
          className="h-5 w-5 rounded border-gray-300 text-violet-600 dark:border-gray-600 dark:bg-gray-900" />
        I have read this NDA and accept its terms
      </label>
      <label className="block text-[12px] font-medium text-gray-700 dark:text-gray-300">
        Your full name
        <input type="text" value={name} maxLength={NAME_MAX} disabled={busy} autoComplete="name"
          placeholder="e.g. your legal name" onChange={(e) => onName?.(e.target.value)}
          aria-describedby={`nda-name-hint${nameErr ? ' nda-sign-error' : ''}`} aria-invalid={nameErr ? 'true' : undefined}
          data-testid="nda-name"
          className="mt-1 block min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100" />
      </label>
      <p id="nda-name-hint" className="text-[11px] text-gray-500 dark:text-gray-400">1 to 200 characters. Recorded with your signature; the NDA text above does not change.</p>
      {error ? <p id="nda-sign-error" role="alert" className="text-[12.5px] text-rose-700 dark:text-rose-300" data-testid="nda-sign-error"><span aria-hidden="true">! </span>{error.text}</p> : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className={BTN} onClick={onCancel} disabled={busy}>Not now</button>
        {busy
          ? <button type="button" className={PRIMARY} aria-disabled="true" data-testid="nda-sign">Signing…</button>
          : ready
            ? <button type="submit" className={PRIMARY} data-testid="nda-sign">Sign the NDA</button>
            : <button type="button" className={OFF} aria-disabled="true" aria-describedby="nda-sign-why" data-testid="nda-sign">Sign the NDA</button>}
      </div>
      {!ready && !busy ? <p id="nda-sign-why" className="text-[11px] text-gray-500 dark:text-gray-400">{SIGN_WHY}</p> : null}
    </form>
  );
}

/** "You signed 26 Nov 2026": the receipt, a status region; the notice to the other founder is Not recorded. */
export function Receipt({ conn, other, headingRef }) {
  return (
    <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-900/20" data-testid="nda-receipt">
      <h3 ref={headingRef} tabIndex={-1} className="text-[13px] font-semibold text-emerald-800 focus:outline-none dark:text-emerald-200">
        <span aria-hidden="true">✓ </span>You signed {longDay(conn?.i_signed_at) || '(date not recorded)'}
      </h3>
      <p className="mt-1 text-[12.5px] text-emerald-900 dark:text-emerald-100">
        {conn?.they_signed_at
          ? `You have both signed. ${other}’s email is on the card.`
          : `${other} sees this next time they open Co-founders. Their email appears here once they sign.`}
      </p>
      {!conn?.they_signed_at ? (
        <p className="mt-1 text-[11.5px] text-gray-600 dark:text-gray-400" data-testid="nda-notice-not-recorded">
          <span aria-hidden="true">◌ </span>Not recorded: no message is sent to {other} when you sign.
        </p>
      ) : null}
    </div>
  );
}

/** The admin's choice of copy (TMN06J): Founder A or Founder B, a pair of pressed buttons, B by default. */
export function CopySwitch({ copy = 'b', other, onCopy }) {
  const opts = [['a', `Founder A · ${other}`], ['b', 'Founder B · name not in this reply']];
  return (
    <div role="group" aria-label="Whose copy to read" className="flex flex-wrap gap-1.5" data-testid="nda-copy-switch">
      {opts.map(([k, label]) => (
        <button key={k} type="button" aria-pressed={copy === k} data-testid={`nda-copy-${k}`} onClick={() => onCopy?.(k)}
          className={copy === k
            ? 'inline-flex min-h-[44px] items-center rounded-lg border border-violet-500 bg-violet-50 px-3 py-2 text-[13px] font-semibold text-violet-800 dark:border-violet-400 dark:bg-violet-900/30 dark:text-violet-200'
            : BTN}>
          {label}
        </button>
      ))}
    </div>
  );
}

const Notice = ({ tone = 'r', title, detail, onRetry, testid }) => (
  <div role={tone === 'r' ? 'alert' : 'status'} data-testid={testid}
    className={`mt-3 rounded-lg border p-3 text-[13px] ${tone === 'r' ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-900/20 dark:text-rose-200' : 'border-gray-200 bg-gray-50 text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300'}`}>
    <p className="font-semibold">{title}</p>
    {detail ? <p className="mt-1 text-[12px] opacity-90">{detail}</p> : null}
    {onRetry ? <button type="button" className={`mt-2 ${BTN}`} onClick={onRetry}>Try again</button> : null}
  </div>
);

/**
 * The drawer from its reads. Pure, so each board renders in a test.
 *  conn: { kind: 'loading' } | { kind: 'failed', failure } | { kind: 'ready', value }
 *  nda:  { kind: 'loading' } | { kind: 'failed', failure } | { kind: 'ready', value }
 */
export function CofounderNdaView({
  conn, nda, form = {}, receiptRef, onClose, onRetryConnection, onRetryNda, onTick, onName, onSign,
  relation = true, copy = 'b', onCopy,
}) {
  const c = conn?.kind === 'ready' ? conn.value : null;
  if (conn?.kind === 'failed') {
    const f = conn.failure;
    return (
      <Sheet title={f.kind === 'not_party' || f.kind === 'no_licence' ? 'Co-founder connection' : NDA_TITLE} width={640} onClose={onClose} testId="nda-drawer"
        footer={<div className="flex justify-end"><button type="button" className={BTN} onClick={onClose}>Back to Co-founders</button></div>}>
        <div className="px-5 py-4">
          {f.kind === 'not_party' || f.kind === 'no_licence'
            ? <div data-testid="nda-refused"><Chip kind="ref" glyph="⊘">Refused</Chip><p className="mt-2 text-[13px] text-gray-700 dark:text-gray-300">{f.text}</p></div>
            : <><Chip kind="un" glyph="!">Unavailable</Chip><Notice title={f.text} detail="This is not an empty record. Nothing is drawn from a guess." onRetry={onRetryConnection} testid="nda-connection-unavailable" /></>}
        </div>
      </Sheet>
    );
  }
  if (!c) {
    return (
      <Sheet title={NDA_TITLE} width={640} onClose={onClose} testId="nda-drawer">
        <div className="px-5 py-4" data-testid="nda-loading"><Chip kind="load" glyph="⋯">Reading the connection…</Chip></div>
      </Sheet>
    );
  }
  // relation: true (a party), false (an admin who is not one), null (an admin whose relation could not be read).
  const admin = relation === false;
  const unknown = relation === null;
  const other = c.counterparty?.name || 'The other founder';
  const closed = c.status === 'closed';
  const mine = !!c.i_signed_at;
  const doc = nda?.kind === 'ready' ? nda.value : null;
  const title = doc ? ndaTitle(doc.title) : NDA_TITLE;
  const eyebrow = admin ? 'Co-founder connection · admin view'
    : `Co-founders · your copy${doc?.document_id != null ? ` · document ${doc.document_id}` : ''}`;
  const sub = admin ? null : `Between you and ${c.counterparty?.name || 'your co-founder'}`;
  const state = admin || unknown
    ? <><Chip kind="none" glyph={closed ? '■' : c.status === 'active' ? '●' : '⧗'}>{closed ? 'Closed' : c.status === 'active' ? 'Active' : 'Waiting for both NDAs'}</Chip> <Chip kind="none" glyph="⊘" testid="nda-read-only">Read only</Chip></>
    : closed ? <Chip kind="none" glyph="■">Closed</Chip>
      : mine ? <Chip kind="ok" glyph="✓">Signed {longDay(c.i_signed_at) || ''}</Chip>
        : <Chip kind="ready" glyph="▸">Ready to sign</Chip>;

  let footer = null;
  if (unknown) {
    footer = <div className="flex items-center justify-between gap-2"><span className="text-[12px] text-gray-500 dark:text-gray-400">Read only · no sign form</span><button type="button" className={BTN} onClick={onClose}>Close</button></div>;
  } else if (admin) {
    footer = <div className="flex items-center justify-between gap-2"><span className="text-[12px] text-gray-500 dark:text-gray-400">Read only · no sign form</span><button type="button" className={BTN} onClick={onClose}>Close</button></div>;
  } else if (mine || closed) {
    footer = <div className="flex justify-end"><button type="button" className={BTN} onClick={onClose}>Back to Co-founders</button></div>;
  } else if (doc) {
    footer = <SignForm {...form} onTick={onTick} onName={onName} onSign={onSign} onCancel={onClose} />;
  } else {
    footer = (
      <div className="space-y-1">
        <div className="flex justify-end gap-2"><button type="button" className={BTN} onClick={onClose}>Not now</button><button type="button" className={OFF} aria-disabled="true">Sign the NDA</button></div>
        <p className="text-right text-[11px] text-gray-500 dark:text-gray-400">The sign form opens once the NDA text has loaded.</p>
      </div>
    );
  }

  return (
    <Sheet title={title} eyebrow={eyebrow} sub={sub} width={640} onClose={onClose} testId="nda-drawer" footer={footer}>
      <div className="space-y-3 px-5 py-4" data-testid={admin ? 'nda-admin' : 'nda-reader'}>
        <div className="flex flex-wrap items-center gap-1.5">{state}</div>
        {admin ? (
          <div className="space-y-2 text-[13px] text-gray-700 dark:text-gray-300">
            <p className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 dark:border-gray-800 dark:bg-gray-900"><span aria-hidden="true">⊘ </span>You are viewing as an admin. Only the two founders can sign.</p>
            <p>Founder A: <strong className="text-gray-900 dark:text-gray-100">{other}</strong>. Founder B’s name is not in this reply.</p>
            <p data-testid="nda-admin-email">Founder A’s email: {c.counterparty?.email || <Chip kind="nr" glyph="◌">Not recorded</Chip>}</p>
            <CopySwitch copy={copy} other={other} onCopy={onCopy} />
          </div>
        ) : null}
        {unknown ? (
          <p className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-[13px] text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300" data-testid="nda-relation-unknown">
            <span aria-hidden="true">⊘ </span>We could not tell whether you are one of the two founders, so this NDA opens read only. Nothing was signed.
            {onRetryConnection ? <> <button type="button" className="underline" onClick={onRetryConnection}>Try again</button></> : null}
          </p>
        ) : null}
        {!admin && !unknown && !mine && !closed && c.they_signed_at ? (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-[13px] text-emerald-800 dark:border-emerald-900 dark:bg-emerald-900/20 dark:text-emerald-200" data-testid="nda-they-signed">
            <span aria-hidden="true">✓ </span>{other} signed {longDay(c.they_signed_at) || ''}. Sign to see each other’s email.
          </p>
        ) : null}
        <SignatureLines conn={c} other={other} admin={admin} />
        {!admin && !unknown && mine ? <Receipt conn={c} other={other} headingRef={receiptRef} /> : null}
        {closed ? (
          <div data-testid="nda-closed">
            {!mine && !admin && !unknown ? <p className="text-[13px] text-gray-700 dark:text-gray-300"><Chip kind="ref" glyph="⊘">Refused</Chip> This connection is closed, so its NDA can no longer be signed. The NDA stays readable.</p> : null}
            <p className="mt-1 text-[12px] text-gray-500 dark:text-gray-400" data-testid="nda-closed-line">{closedLine(c)}</p>
          </div>
        ) : null}
        {!admin && !unknown && !mine && !closed && doc ? <p className="text-[12.5px] text-gray-600 dark:text-gray-400">{PLAIN}</p> : null}
        {admin && doc ? <p className="text-[12px] font-semibold text-gray-600 dark:text-gray-400" data-testid="nda-copy-label">Founder {copy === 'a' ? 'A' : 'B'}’s copy</p> : null}
        {nda?.kind === 'failed'
          ? nda.failure.kind === 'preparing'
            ? <div data-testid="nda-preparing"><Chip kind="load" glyph="⋯">Being prepared</Chip><Notice tone="i" title={nda.failure.text} detail="The documents are written just after the connection opens." onRetry={onRetryNda} /></div>
            : <div data-testid="nda-unavailable"><Chip kind="un" glyph="!">Unavailable</Chip><Notice title={nda.failure.text} onRetry={onRetryNda} /></div>
          : doc ? <NdaText body={doc.body} />
            : <div data-testid="nda-text-loading"><Chip kind="load" glyph="⋯">Opening the NDA…</Chip></div>}
      </div>
    </Sheet>
  );
}

/** Reads the connection and its NDA, signs, and tells the page what changed. */
export default function CofounderNdaDrawer({ uid, client = cofounderNdaApi, admin = false, copy: copyIn = 'b', onCopy, onClose, onChanged }) {
  const copy = partyParam(copyIn);
  const [conn, setConn] = useState({ kind: 'loading' });
  const [relation, setRelation] = useState(true);
  const [nda, setNda] = useState({ kind: 'loading' });
  const [form, setForm] = useState({ ticked: false, name: '', busy: false, error: null });
  const receiptRef = useRef(null);
  const [justSigned, setJustSigned] = useState(false);

  // The connection, then (for an admin whose reply has no `i_am_party`) their own list to tell whether they are a
  // party. Resolves to the relation, or undefined when the connection read failed.
  const readConnection = useCallback(async () => {
    setConn({ kind: 'loading' });
    let value;
    try { value = await client.connection(uid); } catch (e) {
      setConn({ kind: 'failed', failure: readFailure(e, 'connection') });
      return undefined;
    }
    let listed = null;
    if (admin && typeof value?.i_am_party !== 'boolean' && client.list) {
      try {
        const read = await client.list();
        listed = Array.isArray(read?.items) ? read.items.map((x) => x?.uid) : null;
      } catch { listed = null; }
    }
    const rel = partyOf(value, { admin, listed });
    setRelation(rel);
    setConn({ kind: 'ready', value });
    return rel;
  }, [admin, client, uid]);
  const readNda = useCallback((rel) => {
    setNda({ kind: 'loading' });
    return client.nda(uid, rel === false ? copy : null)
      .then((value) => setNda({ kind: 'ready', value }))
      .catch((e) => setNda({ kind: 'failed', failure: readFailure(e, 'nda') }));
  }, [client, uid, copy]);
  const relRef = useRef(undefined);
  useEffect(() => {
    let live = true;
    readConnection().then((rel) => { relRef.current = rel; if (live && rel !== undefined) readNda(rel); });
    return () => { live = false; };
    // The connection is read once per uid; a change of copy re-reads only the NDA (below).
  }, [readConnection]);
  const firstCopy = useRef(true);
  useEffect(() => {
    if (firstCopy.current) { firstCopy.current = false; return; }
    if (relRef.current === false) readNda(false);
  }, [copy]);
  useEffect(() => { if (justSigned) receiptRef.current?.focus?.(); }, [justSigned]);

  const sign = async () => {
    if (!signReady(form.ticked, form.name) || form.busy) return;
    setForm((f) => ({ ...f, busy: true, error: null }));
    try {
      const value = await client.sign(uid, form.name);
      setConn({ kind: 'ready', value });
      setForm((f) => ({ ...f, busy: false }));
      setJustSigned(true);
      onChanged?.(value);
    } catch (e) {
      const failure = signFailure(e);
      setForm((f) => ({ ...f, busy: false, error: failure }));
      if (failure.kind === 'closed') readConnection();
    }
  };

  return (
    <CofounderNdaView conn={conn} nda={nda} form={form} receiptRef={receiptRef} onClose={onClose}
      relation={relation} copy={copy} onCopy={onCopy}
      onRetryConnection={() => readConnection().then((rel) => { relRef.current = rel; if (rel !== undefined) readNda(rel); })}
      onRetryNda={() => readNda(relRef.current)}
      onTick={(ticked) => setForm((f) => ({ ...f, ticked, error: f.error?.field === 'tick' ? null : f.error }))}
      onName={(name) => setForm((f) => ({ ...f, name, error: f.error?.field === 'name' ? null : f.error }))}
      onSign={sign} />
  );
}
