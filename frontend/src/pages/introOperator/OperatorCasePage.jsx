/**
 * D9069 (#9069): one introduction request as an operator's case, to the canvas
 * `design/incoming/Network External Introduction Requests Page.dc.html` (D7678, boards NIE13 to NIE16), at
 * `/hq/network/introductions/:uid`.
 *
 * WHAT IT READS. `GET /api/intro-requests/operator/requests/:uid`, the operator projection: state, revision, target,
 * purpose and brief, the readiness snapshot taken at submit, every event and every contact attempt. It never carries
 * the requester's private notes, and this page has no place to show one.
 *
 * WHAT IT WRITES, each with the revision it read. Take this case (assign); the moves the Worker allows from the
 * case's state (request information, ready for outreach, no route, the person's answer, introduction made, close);
 * the person to contact (recipient); and the recorded contact, which is its own panel, its own confirmation and its
 * own button: nothing else on this page records contact, and recording sends nothing. A save the Worker refuses
 * with `revision_conflict` re-reads the case, says someone else saved first and keeps what was typed.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { DataState } from '../../ui/Honesty';
import { useAuth } from '../../hooks/useAuthSync';
import { introOperatorApi } from '../../lib/api/introRequestsOperator.js';
import { introRequestsApi } from '../../lib/api/introRequests.js';
import { reportError } from '../../lib/log';
import { fourFields, newIdempotencyKey, shortUid, stamp, stateWord, targetLine } from '../introRequests/introRequestModel.js';
import { BTN, BTN_PRIMARY, Card, Chip, EYE, Facts, Frame, HINT, INPUT, LABEL, Note, PageHeader, focusEl } from '../introRequests/introKit.jsx';
import {
  CHANNELS, REREAD_CODES, WRITE_CLOSED_CODES, caseActions, deliveryWord, moveCopy, operatorEventSentence, operatorRefusal, ownerWord,
  personLabel,
} from './operatorModel.js';

const QUEUE = '/hq/network/introductions';
const crumb = (uid) => [{ label: 'HQ', to: '/hq' }, { label: 'Introduction requests', to: QUEUE }, { label: uid ? shortUid(uid) : 'Case' }];

function FourFields({ r }) {
  const f = fourFields(r);
  const last = (r.contact_attempts || []).at(-1);
  const contact = last ? deliveryWord(last) : f.contact;
  const cells = [['Request', f.request], ['Target response', f.response], ['Contact attempt', contact, last ? stamp(last.attempted_at) : null], ['Introduction', f.introduction]];
  return (
    <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Request, target response, contact and introduction">
      {cells.map(([k, s, small]) => (
        <div key={k} className="flex flex-col gap-1 rounded-xl border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-900">
          <dt className={EYE}>{k}</dt>
          <dd className="flex flex-col items-start gap-1"><Chip s={s} />{small ? <small className="font-mono text-[11.5px] text-gray-600 dark:text-gray-400">{small}</small> : null}</dd>
        </div>
      ))}
    </dl>
  );
}

/** NIE14B: one move, its panel and its one field. The typed text lives in the page, so a re-read never clears it. */
function MovePanel({ r, to, text, setText, busy, onSave, onCancel }) {
  const c = moveCopy(r.state, to);
  const missing = c.required && !String(text || '').trim();
  return (
    <Card title={c.title} id="op-move" tone="warn">
      <p className="text-[13px] text-gray-700 dark:text-gray-300">{c.effect}</p>
      {c.field ? (
        <div>
          <label htmlFor="op-move-text" className={LABEL}>{c.fieldLabel}</label>
          <textarea id="op-move-text" rows={4} className={`${INPUT} mt-1`} maxLength={c.field === 'question' ? 1000 : 2000} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={BTN} onClick={onCancel}>Cancel</button>
        <button type="button" className={BTN_PRIMARY} onClick={onSave} disabled={busy || missing} aria-busy={busy || undefined}>{busy ? 'Saving…' : c.label}</button>
      </div>
    </Card>
  );
}

/** NIE14 / NIE14B "Record contact made elsewhere": the outreach act, a person's own, recorded as a separate action. */
function ContactPanel({ who, draft, setDraft, busy, onSave, onCancel }) {
  return (
    <Card title={`Record contact you made with ${who}`} id="op-contact" tone="warn">
      <Note glyph="i">This records that <b>you</b> contacted {who}, by the channel you choose. It sends nothing: no message leaves Axal from this page.</Note>
      <fieldset className="flex flex-col gap-2">
        <legend className={LABEL}>How you contacted them</legend>
        <div className="flex flex-wrap gap-2">
          {CHANNELS.map((ch) => (
            <label key={ch.value} className={`inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-[13px] sm:min-h-[36px] ${draft.channel === ch.value ? 'border-violet-600 bg-violet-50 text-violet-900 dark:border-violet-400 dark:bg-violet-500/10 dark:text-violet-100' : 'border-gray-300 bg-white text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100'}`}>
              <input type="radio" name="op-channel" value={ch.value} checked={draft.channel === ch.value} onChange={() => setDraft({ ...draft, channel: ch.value })} />
              {ch.label}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="flex items-start gap-2 text-[13px] text-gray-900 dark:text-gray-100">
        <input type="checkbox" className="mt-1" checked={!!draft.confirmed} onChange={(e) => setDraft({ ...draft, confirmed: e.target.checked })} />
        <span>I contacted {who} myself, outside this page, and I am recording that it happened.</span>
      </label>
      <p className={HINT}>One contact is recorded once: a retry with the same record finds the first, never a second.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={BTN} onClick={onCancel}>Cancel</button>
        <button type="button" className={BTN_PRIMARY} onClick={onSave} disabled={busy || !draft.channel || !draft.confirmed} aria-busy={busy || undefined}>{busy ? 'Recording…' : 'Record contact'}</button>
      </div>
    </Card>
  );
}

/** The person to contact, from the shared directory (a provisional or organisation-only request). */
function RecipientPanel({ draft, setDraft, busy, onSave, onCancel }) {
  const [read, setRead] = useState({ status: 'idle', entries: [] });
  const search = async () => {
    setRead({ status: 'loading', entries: [] });
    try {
      const d = await introRequestsApi.searchTargets({ q: draft.q, kind: 'person' });
      setRead({ status: 'ok', entries: d.entries || [], total: d.total });
    } catch (e) {
      reportError('intro-operator:recipient-search', e);
      setRead({ status: 'error', entries: [] });
    }
  };
  return (
    <Card title="Identify the person to contact" id="op-recipient" tone="warn">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <label htmlFor="op-recipient-q" className={LABEL}>Name in the shared directory</label>
          <input id="op-recipient-q" className={`${INPUT} mt-1`} value={draft.q || ''} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
        </div>
        <button type="button" className={BTN} onClick={search} disabled={!String(draft.q || '').trim() || read.status === 'loading'}>Search</button>
      </div>
      {read.status === 'error' ? <DataState state="unavailable" what="The directory search" onRetry={search} retryLabel="Try again" /> : null}
      {read.status === 'ok' && !read.entries.length ? <DataState state="none" size="block">No published person matches.</DataState> : null}
      {read.entries.length ? (
        <ul className="flex flex-col gap-2">
          {read.entries.map((e) => (
            <li key={e.uid}>
              <button type="button" aria-pressed={draft.entry?.uid === e.uid} onClick={() => setDraft({ ...draft, entry: { uid: e.uid, name: e.name } })} className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-[13px] ${draft.entry?.uid === e.uid ? 'border-violet-600 bg-violet-50 dark:border-violet-400 dark:bg-violet-500/10' : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900'}`}>
                <span className="min-w-0"><b className="block text-gray-900 dark:text-gray-100">{e.name}</b><small className="text-gray-600 dark:text-gray-400">{[e.geography, e.source?.name].filter(Boolean).join(' · ') || 'No place or source recorded'}</small></span>
                {draft.entry?.uid === e.uid ? <Chip s={{ word: 'Chosen', glyph: '✓', tone: 'violet' }} /> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={BTN} onClick={onCancel}>Cancel</button>
        <button type="button" className={BTN_PRIMARY} onClick={onSave} disabled={busy || !draft.entry} aria-busy={busy || undefined}>{busy ? 'Saving…' : draft.entry ? `This is the person: ${draft.entry.name}` : 'Choose a person'}</button>
      </div>
    </Card>
  );
}

export default function OperatorCasePage() {
  const { uid } = useParams();
  const meId = useAuth()?.user?.id ?? null;
  const [read, setRead] = useState({ status: 'loading', request: null });
  const [panel, setPanel] = useState(null); // { kind: 'move', to } | { kind: 'contact' } | { kind: 'recipient' }
  const [text, setText] = useState({}); // typed text per move, kept across re-reads
  const [contact, setContact] = useState({ channel: '', confirmed: false, key: null });
  const [recipient, setRecipient] = useState({ q: '', entry: null });
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [writesClosed, setWritesClosed] = useState(false);
  const noticeRef = useRef(null);

  const fetchCase = useCallback(() => introOperatorApi.get(uid).then((d) => d.request), [uid]);
  const load = useCallback(() => {
    let live = true;
    setRead((x) => ({ ...x, status: 'loading' }));
    fetchCase()
      .then((r) => { if (live) setRead({ status: 'ok', request: r }); })
      .catch((e) => { if (!live) return; reportError('intro-operator:case', e); setRead({ status: e?.status === 403 ? 'refused' : e?.status === 404 ? 'missing' : 'error', code: e?.code, request: null }); });
    return () => { live = false; };
  }, [fetchCase]);
  useEffect(load, [load]);
  useEffect(() => { if (outcome) focusEl(noticeRef.current); }, [outcome]);

  /** One write. Success re-reads or takes the Worker's case; a refusal keeps the panel and what was typed. */
  const write = async (what, fn, { done, freshFrom } = {}) => {
    setBusy(true);
    setOutcome(null);
    try {
      const out = await fn();
      const fresh = freshFrom ? freshFrom(out) : await fetchCase();
      setRead({ status: 'ok', request: fresh });
      setPanel(null);
      if (done) done();
      setOutcome({ tone: 'good', text: what });
    } catch (e) {
      reportError('intro-operator:write', e);
      if (WRITE_CLOSED_CODES.includes(e?.code)) { setWritesClosed(true); setPanel(null); }
      setOutcome({ tone: 'bad', code: e?.code, lost: e?.status == null, text: operatorRefusal(e) });
      if (REREAD_CODES.includes(e?.code)) {
        const fresh = await fetchCase().catch(() => null);
        if (fresh) setRead({ status: 'ok', request: fresh });
      }
    }
    setBusy(false);
  };

  if (read.status === 'refused' || read.status === 'missing') {
    return (
      <Frame>
        <PageHeader crumb={crumb(uid)} eye="Axal operations · Introductions service" title="This case is not available to you" />
        <DataState state="refused" size="block" claim={read.status === 'missing' ? operatorRefusal({ code: 'request_not_found', status: 404 }) : operatorRefusal({ code: read.code || 'network_staff_required', status: 403 })} accessRoute={<Link to={QUEUE} className={BTN}>Back to the queue</Link>} />
      </Frame>
    );
  }
  const r = read.request;
  if (read.status === 'error' && !r) {
    return (
      <Frame>
        <PageHeader crumb={crumb(uid)} eye="Axal operations · Introductions service" title="Case" />
        <DataState state="unavailable" size="block" what="This case" claim="It is not shown as missing." onRetry={load} retryLabel="Try again" />
      </Frame>
    );
  }
  if (!r) {
    return (
      <Frame>
        <div aria-busy="true" aria-label="Loading the case" className="flex flex-col gap-3">
          <span className="block h-6 w-2/3 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <span key={i} className="block h-16 animate-pulse rounded-xl bg-gray-200 dark:bg-gray-700" />)}</div>
          <span className="block h-40 animate-pulse rounded-xl bg-gray-200 dark:bg-gray-700" />
        </div>
      </Frame>
    );
  }

  const t = targetLine(r);
  const who = t.name || 'the person';
  const acts = caseActions(r, meId, writesClosed);
  const owner = ownerWord(r, meId);
  const snap = r.policy_snapshot;
  const events = Array.isArray(r.events) ? r.events : [];
  const attempts = Array.isArray(r.contact_attempts) ? r.contact_attempts : [];

  const assign = () => write('The case is yours.', () => introOperatorApi.assign(r.uid, r.revision), { freshFrom: (o) => o.request });
  const saveMove = (to) => write(`${moveCopy(r.state, to).title}: saved.`, () => {
    const body = { expected_revision: r.revision, to };
    if (to === 'needs_information') body.question = text[to] || '';
    if (to === 'closed' && String(text[to] || '').trim()) body.outcome_note = text[to];
    return introOperatorApi.move(r.uid, body);
  }, { freshFrom: (o) => o.request, done: () => setText((x) => ({ ...x, [to]: '' })) });
  const saveContact = () => {
    // One key per contact, made when the panel opens (openContact) and kept through retries and conflicts, so a lost
    // answer is never a second record.
    const key = contact.key;
    return write(`Contact with ${who} recorded. Nothing was sent.`, () => introOperatorApi.recordContact(r.uid, { expected_revision: r.revision, channel: contact.channel, idempotency_key: key }), { done: () => setContact({ channel: '', confirmed: false, key: null }) });
  };
  const openContact = () => { setContact((c) => ({ ...c, key: c.key || newIdempotencyKey() })); setPanel({ kind: 'contact' }); };
  const saveRecipient = () => write(`${recipient.entry?.name || 'The person'} is the person to contact.`, () => introOperatorApi.setRecipient(r.uid, r.revision, recipient.entry.uid), { freshFrom: (o) => o.request, done: () => setRecipient({ q: '', entry: null }) });
  const reconcile = (a, state) => write(state === 'delivered' ? 'Recorded: it arrived.' : 'Recorded: it did not arrive.', () => introOperatorApi.reconcile(a.uid, { delivery_state: state }));

  const primaryMove = acts.moves.includes('outreach_ready') ? 'outreach_ready' : acts.moves.includes('introduction_made') ? 'introduction_made' : null;
  const header = (
    <>
      {acts.assign ? <button type="button" className={BTN_PRIMARY} onClick={assign} disabled={busy}>{busy ? 'Taking…' : 'Take this case'}</button> : null}
      {acts.moves.filter((m) => m !== primaryMove).map((m) => <button key={m} type="button" className={BTN} onClick={() => setPanel({ kind: 'move', to: m })} disabled={busy}>{moveCopy(r.state, m).label}</button>)}
      {acts.contact && panel?.kind !== 'contact' ? <button type="button" className={BTN_PRIMARY} onClick={openContact} disabled={busy}>Record contact</button> : null}
      {primaryMove ? <button type="button" className={acts.contact ? BTN : BTN_PRIMARY} onClick={() => setPanel({ kind: 'move', to: primaryMove })} disabled={busy}>{moveCopy(r.state, primaryMove).label}</button> : null}
    </>
  );

  return (
    <Frame>
      <PageHeader
        crumb={crumb(r.uid)}
        eye={`Case ${shortUid(r.uid)} · Through Axal`}
        title={`${personLabel(r.requester_name, r.requester_user_id)} → ${t.name || 'person to be identified'}`}
        sub={[r.submitted_at ? `submitted ${stamp(r.submitted_at)}` : null, owner.word === 'You' ? 'assigned to you' : owner.word === 'Unassigned' ? 'unassigned' : 'assigned to another operator', `revision ${r.revision}`].filter(Boolean).join(' · ')}
        actions={header}
      />
      {outcome ? (
        <div ref={noticeRef} tabIndex={-1} className="outline-none">
          <Note tone={outcome.tone} glyph={outcome.tone === 'good' ? '✓' : '!'} role={outcome.tone === 'good' ? 'status' : 'alert'}>
            {outcome.code === 'revision_conflict' ? <b>Someone else saved first. </b> : outcome.tone === 'bad' && !outcome.lost ? <b>Not saved. </b> : null}
            {outcome.code === 'revision_conflict' ? `The case changed before your save arrived (now revision ${r.revision}, ${stateWord(r.state).word}). It is shown below; what you typed is kept. Check it, then save again.` : outcome.text}
          </Note>
        </div>
      ) : null}
      {writesClosed ? <Note tone="warn" glyph="⊘">The Worker refused your write. You can read this case; working it needs the operator grant.</Note> : null}
      {!acts.mine && r.operator_user_id != null && !writesClosed ? <Note glyph="i">Another operator is assigned. Only they can act on this case; you can read it.</Note> : null}

      <FourFields r={r} />
      <Note glyph="→">Nothing on this page sends a message. Contact with {who} is recorded only by <b>Record contact</b>, by the operator who made it.</Note>

      {panel?.kind === 'move' ? <MovePanel r={r} to={panel.to} text={text[panel.to] || ''} setText={(v) => setText((x) => ({ ...x, [panel.to]: v }))} busy={busy} onSave={() => saveMove(panel.to)} onCancel={() => setPanel(null)} /> : null}
      {panel?.kind === 'contact' ? <ContactPanel who={who} draft={contact} setDraft={setContact} busy={busy} onSave={saveContact} onCancel={() => setPanel(null)} /> : null}
      {panel?.kind === 'recipient' ? <RecipientPanel draft={recipient} setDraft={setRecipient} busy={busy} onSave={saveRecipient} onCancel={() => setPanel(null)} /> : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card title="Person to contact" id="op-target" aside={t.kind}>
            <Facts rows={[
              ['Person', t.name || <DataState state="not_recorded" reason="not identified yet" />],
              t.organization ? ['Organisation', `${t.organization} · context only`] : null,
              ['Identified', r.target?.recipient_identified ? 'Yes · a published directory person' : 'Not yet: identify the person before outreach'],
            ]} />
            {acts.recipient && panel?.kind !== 'recipient' ? <button type="button" className={`${BTN} self-start`} onClick={() => setPanel({ kind: 'recipient' })}>{r.target?.recipient_identified ? 'Change the person' : 'Identify the person'}</button> : null}
          </Card>
          <Card title="Contact channels and suppression" id="op-channels">
            <DataState state="not_recorded" reason="this desk does not read the directory's contact points or a suppression list" />
          </Card>
          <Card title="Contact attempts" id="op-attempts" aside="recorded by operators">
            {attempts.length ? (
              <ul className="flex flex-col">
                {attempts.map((a) => (
                  <li key={a.uid} className="flex flex-col gap-2 border-t border-gray-200 py-2 first:border-t-0 dark:border-gray-700">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] text-gray-900 dark:text-gray-100">{(CHANNELS.find((c) => c.value === a.channel) || { label: a.channel }).label} · <span className="font-mono text-[12px]">{stamp(a.attempted_at)}</span></span>
                      <Chip s={deliveryWord(a)} />
                    </div>
                    {acts.reconcile && (a.delivery_state === 'pending' || a.delivery_state === 'uncertain') ? (
                      <div className="flex flex-wrap gap-2">
                        <span className="w-full text-[12.5px] text-gray-600 dark:text-gray-400">Check first. Only “It did not arrive” allows a new contact.</span>
                        <button type="button" className={BTN} onClick={() => reconcile(a, 'delivered')} disabled={busy}>It arrived</button>
                        <button type="button" className={BTN} onClick={() => reconcile(a, 'failed')} disabled={busy}>It did not arrive</button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : <DataState state="none" size="block">No contact recorded yet.</DataState>}
          </Card>
          <Card title="Activity" id="op-activity" aside="append-only">
            {events.length ? (
              <ol className="flex flex-col">
                {events.map((e, i) => (
                  <li key={i} className="flex items-start justify-between gap-3 border-t border-gray-200 py-2 first:border-t-0 dark:border-gray-700">
                    <span className="text-[13px] text-gray-900 dark:text-gray-100">{operatorEventSentence(e)}{e.type === 'moved_needs_information' && e.detail?.question ? <span className="block text-gray-600 dark:text-gray-400">“{e.detail.question}”</span> : null}<span className="block text-[11.5px] text-gray-600 dark:text-gray-400">{e.actor_user_id != null ? `${personLabel(e.actor_name, e.actor_user_id)} · ` : null}{e.visibility === 'operator' ? 'Axal only' : 'The requester sees this'}</span></span>
                    <span className="flex-none font-mono text-[11.5px] text-gray-600 dark:text-gray-400">{stamp(e.at)}</span>
                  </li>
                ))}
              </ol>
            ) : <DataState state="none" size="block">No activity recorded yet.</DataState>}
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Card title="Requester readiness" id="op-readiness" aside="summary only">
            <Facts rows={[
              ['Checked', snap?.checked_at ? <span className="font-mono">{stamp(snap.checked_at)}</span> : <DataState state="not_recorded" reason="no snapshot with this request" />],
              ['Policy', snap?.version != null ? `v${snap.version}` : <DataState state="not_recorded" />],
              ['Requirements', Array.isArray(snap?.requirements) ? `${snap.requirements.length} met at submit` : <DataState state="not_recorded" />],
            ]} />
            <p className={HINT}>The request was submitted only once every requirement was met. Evidence stays with the readiness review.</p>
          </Card>
          <Card title="Request" id="op-request" aside="what may be shared with the person">
            <Facts rows={[
              ['Purpose', r.purpose || <DataState state="not_recorded" reason="not written" />],
              ['Brief', r.shareable_brief || <DataState state="not_recorded" reason="not written" />],
              ['Cost', 'No charge · this service spends no credit'],
              ['Outcome', r.outcome_note || <DataState state="not_recorded" reason="recorded when the case closes" />],
            ]} />
          </Card>
          <Card title="Notes" id="op-notes">
            <div className="rounded-lg border border-gray-200 p-3 dark:border-gray-700"><b className="block text-[13px] text-gray-900 dark:text-gray-100">The requester’s private note</b><span className="text-[13px] text-gray-700 dark:text-gray-300">Theirs only. It is not part of this case and never shown here.</span></div>
            <div className="rounded-lg border border-gray-200 p-3 dark:border-gray-700"><b className="block text-[13px] text-gray-900 dark:text-gray-100">Operator notes · Axal only</b><DataState state="not_recorded" reason="no operator note is stored with a request yet" /></div>
          </Card>
        </div>
      </div>
    </Frame>
  );
}
