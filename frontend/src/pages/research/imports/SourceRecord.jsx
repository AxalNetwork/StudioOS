/**
 * D7753 part 2 (#7753) — `/research/source-imports/records/:id`: one staged record as captured (FND-I08) and the
 * decision on it (FND-I09), over `POST /mappings/record` and `POST /mappings/decide` (D7746).
 *
 * `:id` is the store's own opaque record id, never the source's; the record's source key and provider record id
 * travel in the read's body. The page draws only what the Worker returns: the fields in the source's words, blank and
 * absent kept apart, the flags by code, the private part (contact columns, withheld before upload under #7739 Q3 B;
 * a stored one masked until Show), the decision, its history newest first, and the candidates with their grounds.
 * Super Admins only (#7739 Q2 A); the Worker logs each full read. Nothing from the record is put in an address,
 * storage, the console or an error report, and there is no export, download or copy-all.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Lock, Flag } from 'lucide-react';
import { DataState, Sheet, Unrecorded } from '../../../ui';
import { researchSourceMappingsApi } from '../../../lib/api/researchSourceMappings.js';
import { reportError } from '../../../lib/log';
import SuperAdminOnlyNotice from '../../hq/SuperAdminOnlyNotice';
import {
  DECISION_LABEL, FLAG_LABEL, KIND_LABEL, NOTE_CHARS, REASON_LABEL, SENTENCES, allowedDecisions, vocabularyOf,
  candidateView, capturedFields, decisionBody, decisionGap, findRecordRef, historyNewestFirst, outcomeLabel, readFailure,
  refusalSentence, words, GROUND_LABEL,
} from './mappingModel';
import ConsoleTabs from './ConsoleTabs';
import { ConsoleHeader, Crumb, Panel, btn, foot, inputCls, linkCls, mono, primaryBtn, utcStamp } from './consoleKit';

const report = () => reportError('researchSourceMappings:record', new Error(SENTENCES.unexpected()));
const CLASS_WORD = { fact: 'Fact', prose: 'Prose', contact: 'Contact' };

export default function SourceRecord() {
  const { id } = useParams();
  const [read, setRead] = useState({ state: 'finding', data: null, ref: null });
  const [deciding, setDeciding] = useState(false);
  const [said, setSaid] = useState(null);
  const opener = useRef(null);

  // The record's two keys, found once per id and kept in memory for the reloads after a decision.
  const found = useRef({ id: null, ref: null });
  const load = useCallback(async () => {
    if (found.current.id !== id) found.current = { id, ref: null };
    setRead((r) => ({ ...r, state: found.current.ref ? 'loading' : 'finding' }));
    try {
      const ref = found.current.ref ?? await findRecordRef((q) => researchSourceMappingsApi.list(q), id);
      if (!ref) { setRead({ state: 'missing', data: null, ref: null }); return; }
      found.current.ref = ref;
      setRead((r) => ({ ...r, state: 'loading', ref }));
      const data = await researchSourceMappingsApi.record({ source_key: ref.source_key, provider_record_id: ref.provider_record_id });
      setRead({ state: 'ok', data, ref });
    } catch (e) {
      const kind = readFailure(e);
      if (kind === 'unavailable' && Number(e?.status) >= 500) report();
      setRead((r) => ({ ...r, state: kind, data: null }));
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (read.state === 'refused') return <SuperAdminOnlyNotice />;
  const data = read.data;
  const rec = data?.record;
  const title = rec?.label ?? `Record ${id}`;
  return (
    <div className="mx-auto grid w-full max-w-[1200px] gap-4 px-4 py-6 sm:px-6" data-testid="source-import-record">
      <Crumb tail={<span>{rec ? title : <span className={mono}>Record {id}</span>}</span>} />
      <ConsoleHeader
        title={title}
        sub={rec ? `Source record ${rec.record_id} · ${rec.source_key} · as captured. Not a fund until promoted.` : 'One source record as captured. Not a fund until promoted.'}
        action={rec ? <button ref={opener} type="button" className={primaryBtn} onClick={() => { setSaid(null); setDeciding(true); }}>Decide what this record is</button> : null}
      />
      <ConsoleTabs current="records" />
      <div aria-live="polite" role="status" className="sr-only">{said?.ok ? said.text : ''}</div>

      {read.state === 'finding' || read.state === 'loading' ? (
        <div className="grid gap-2" aria-busy="true">
          {[0, 1, 2, 3, 4, 5].map((i) => <span key={i} className="block h-5 w-full animate-pulse rounded bg-axal-ground dark:bg-gray-800" />)}
          <p role="status" className={foot}>{read.state === 'finding' ? 'Finding the record in the staged list…' : 'Reading the record…'}</p>
        </div>
      ) : null}
      {read.state === 'unavailable' ? <DataState state="unavailable" what={`Record ${id}`} claim="This is not a claim that the record is empty. The list, runs and report still work." onRetry={load} retryLabel="Try again" announce="always" /> : null}
      {read.state === 'missing' ? (
        <p role="alert" className="text-[13px] text-axal-ink dark:text-gray-100">{SENTENCES.record_unknown()} <Link className={linkCls} to="/research/source-imports/records">Open the staged records</Link></p>
      ) : null}
      {said && !said.ok ? <p role="alert" className="text-[13px] text-red-700 dark:text-red-300">{said.text}</p> : null}
      {said?.ok ? <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-axal-ink dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-gray-100" data-testid="source-import-record-saved">{said.text}</p> : null}

      {read.state === 'ok' && data ? <RecordBody data={data} /> : null}

      {deciding && data ? (
        <DecideSheet
          data={data}
          ref_={read.ref}
          returnFocusTo={opener}
          onClose={() => setDeciding(false)}
          onSaved={(text) => { setDeciding(false); setSaid({ ok: true, text }); load(); }}
        />
      ) : null}
    </div>
  );
}

function RecordBody({ data }) {
  const rec = data.record;
  const { fields, privatePart, bodyRead } = capturedFields(data);
  const supplied = Array.isArray(data.supplied_flags) ? data.supplied_flags : [];
  const flags = Array.isArray(rec.flags) ? rec.flags : [];
  const versions = Array.isArray(data.versions) ? data.versions : [];
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="grid content-start gap-4">
        <Panel title="Fields in the source's own words" testId="source-import-record-fields">
          {!bodyRead ? <Unrecorded reason="The store holds no body for this record's current version" reasonVisible /> : (
            <dl className="grid gap-0">
              {fields.map((f) => (
                <div key={f.column} className="grid gap-1 border-b border-axal-hairline/70 py-2 sm:grid-cols-[minmax(0,180px)_80px_minmax(0,1fr)] sm:gap-3 dark:border-gray-800">
                  <dt className="text-[13px] font-semibold text-axal-ink dark:text-gray-100">{f.column}</dt>
                  <dd className={foot}>{f.class ? CLASS_WORD[f.class] ?? f.class : 'No class'}</dd>
                  <dd className="break-words text-[13px] text-axal-ink dark:text-gray-100">
                    {f.state === 'value' ? f.text : null}
                    {f.state === 'blank' ? <Unrecorded reason="Blank in the source">Blank in the source</Unrecorded> : null}
                    {f.state === 'absent' ? <Unrecorded reason="This row did not have the column">Not in this row</Unrecorded> : null}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          <p className={`mt-2 ${foot}`}>Blank, null and absent are kept apart: "Blank in the source" is an empty cell; a column the row did not have reads "Not in this row". Values are kept as written.</p>
        </Panel>
        <Panel title="Versions">
          <ul className="grid gap-1 text-[12px] text-axal-ink dark:text-gray-100">
            {versions.map((v) => (
              <li key={v.id} className={mono}>
                {v.id} · captured {v.captured_at ? utcStamp(v.captured_at) : 'at a time not recorded'} · row hash {v.hash_checked ? 'checked' : 'declared, not checked'}
                {v.first_run_uid ? <> · <Link className={linkCls} to={`/research/source-imports/runs/${encodeURIComponent(v.first_run_uid)}`}>run {String(v.first_run_uid).slice(0, 8)}</Link></> : null}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <div className="grid content-start gap-4">
        <Panel title="Flags" testId="source-import-record-flags">
          {flags.length || supplied.length ? (
            <ul className="grid gap-1.5 text-[13px] text-axal-ink dark:text-gray-100">
              {flags.map((f) => <li key={`c-${f}`} className="flex items-start gap-1.5"><Flag size={13} aria-hidden="true" className="mt-0.5 text-amber-600 dark:text-amber-400" /> {words(FLAG_LABEL, f)} <span className={foot}>· computed</span></li>)}
              {supplied.map((f, i) => <li key={`s-${i}`} className="flex items-start gap-1.5"><Flag size={13} aria-hidden="true" className="mt-0.5 text-amber-600 dark:text-amber-400" /> <span className={mono}>{f.flag_code}</span> on {f.column_name ?? 'the record'} <span className={foot}>· supplied with the file</span></li>)}
            </ul>
          ) : <p className="text-[13px] text-axal-ink dark:text-gray-100">No flag on this record.</p>}
          <p className={`mt-2 ${foot}`}>Flags never change a value.</p>
        </Panel>
        <PrivatePart part={privatePart} />
        <Panel title="Decision" testId="source-import-record-decision">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px] text-axal-ink dark:text-gray-100">
            <dt className={foot}>Kind</dt><dd>{rec.kind ? words(KIND_LABEL, rec.kind) : <Unrecorded reason="No decision has said what this record is">Kind not decided</Unrecorded>}</dd>
            <dt className={foot}>Decision</dt><dd>{rec.decision ? words(DECISION_LABEL, rec.decision) : DECISION_LABEL.none}</dd>
            <dt className={foot}>Outcome</dt><dd>{outcomeLabel(rec)}</dd>
            <dt className={foot}>By</dt><dd>{data.decision?.decided_by_user_id != null ? `User ${data.decision.decided_by_user_id} · ${utcStamp(data.decision.decided_at) || 'at a time not recorded'}` : <span className={foot}>No decision yet</span>}</dd>
            {rec.resolved_uid ? <><dt className={foot}>Catalogue row</dt><dd><Link className={linkCls} to={`/research/funds/catalog/${encodeURIComponent(rec.resolved_uid)}`}>Open profile</Link></dd></> : null}
          </dl>
          <p className={`mt-2 ${foot}`}>A Create reads "decided, awaiting promotion" until it is promoted; it reads Created only when the Worker reports it promoted.</p>
        </Panel>
        <History history={data.history} />
      </div>
      <p className={`${foot} lg:col-span-2`}>Each opening of a full record is logged. No export, download or copy-all.</p>
    </div>
  );
}

function PrivatePart({ part }) {
  const [shown, setShown] = useState(() => new Set());
  return (
    <section className="rounded-xl border border-violet-200 bg-violet-50/60 dark:border-violet-900 dark:bg-violet-950/30" aria-labelledby="source-import-private-h" data-testid="source-import-record-private">
      <header className="border-b border-violet-200 px-4 py-3 dark:border-violet-900">
        <h2 id="source-import-private-h" className="flex items-center gap-1.5 text-[14px] font-extrabold text-axal-ink dark:text-gray-100"><Lock size={13} aria-hidden="true" /> Private · never shown to members</h2>
      </header>
      <div className="grid gap-2 px-4 py-3 text-[13px] text-axal-ink dark:text-gray-100">
        {part.length ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            {part.map((p) => (
              <React.Fragment key={p.column}>
                <dt className="font-semibold">{p.column}</dt>
                <dd>
                  {p.state === 'withheld' ? <span>Withheld · not sent</span> : null}
                  {p.state === 'masked' && !shown.has(p.column) ? (
                    <span className="flex flex-wrap items-center gap-2"><span aria-label="Masked private value" className={`${mono} rounded bg-axal-ground px-1.5 dark:bg-gray-800`}>[masked]</span>
                      <button type="button" className={linkCls} onClick={() => setShown((s) => new Set(s).add(p.column))}>Show</button></span>
                  ) : null}
                  {p.state === 'masked' && shown.has(p.column) ? <span className="break-words">{p.text}</span> : null}
                </dd>
              </React.Fragment>
            ))}
          </dl>
        ) : <p>This source has no contact column.</p>}
        <p className={foot}>Contact columns are left out before upload (#7739 Q3 B), so they read Withheld. Removing a record's private fields is on its run's page.</p>
      </div>
    </section>
  );
}

function historyLine(h) {
  if (h.event === 'promoted') return `Promoted${h.promoted_uid ? ` to ${h.promoted_uid}` : ''}`;
  const parts = [h.kind ? words(KIND_LABEL, h.kind) : null, h.decision ? words(DECISION_LABEL, h.decision) : null];
  if (h.target_id) parts.push(`to ${h.target_type === 'staged_record' ? `staged ${h.target_id} in ${h.target_source_key}` : h.target_id}`);
  if (h.ground_code) parts.push(words(GROUND_LABEL, h.ground_code));
  if (h.reason_code) parts.push(h.reason_code);
  return parts.filter(Boolean).join(' · ');
}

function History({ history }) {
  const rows = historyNewestFirst(history);
  return (
    <Panel title="History · newest first" testId="source-import-record-history">
      {rows.length ? (
        <ol className="grid gap-1.5 text-[13px] text-axal-ink dark:text-gray-100">
          {rows.map((h) => (
            <li key={h.id} className="grid gap-0.5">
              <span className={`${mono} text-axal-muted dark:text-gray-400`}>{utcStamp(h.at) || 'Time not recorded'} · {h.actor_user_id != null ? `User ${h.actor_user_id}` : 'Who not recorded'}</span>
              <span>{historyLine(h)}</span>
            </li>
          ))}
        </ol>
      ) : <p className="text-[13px] text-axal-ink dark:text-gray-100">No decision has been recorded on this record.</p>}
    </Panel>
  );
}

/* ------------------------------------------------------------------ the decision, in the shared Sheet */

function DecideSheet({ data, ref_, onClose, onSaved, returnFocusTo }) {
  const rec = data.record;
  const current = data.decision;
  const candidates = (Array.isArray(data.candidates) ? data.candidates : []).map(candidateView);
  const [form, setForm] = useState(() => ({
    kind: current?.kind ?? rec.kind ?? '',
    decision: current?.decision ?? '',
    candidate: candidates.find((c) => !c.blocked && current?.target_id && c.target.id === current.target_id) ?? null,
    verified: current?.ground_code === 'operator_verified',
    reason: current?.reason_code ?? '',
    note: current?.note ?? '',
  }));
  const [state, setState] = useState({ busy: false, sentence: null });
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  // D7754: the kinds, decisions and reason codes are the ones the Worker sent with this record, never a copy here.
  const vocab = vocabularyOf(data);
  const decisions = allowedDecisions(vocab, form.kind);
  const gap = vocab ? decisionGap(form, vocab) : SENTENCES.lists_missing();
  const link = form.decision === 'link';

  const save = async () => {
    if (gap || state.busy) return;
    setState({ busy: true, sentence: null });
    try {
      const answer = await researchSourceMappingsApi.decide(decisionBody(ref_, form));
      const row = answer?.record;
      onSaved(answer?.unchanged ? 'Nothing changed: that decision already stands.' : `Saved. ${row ? outcomeLabel(row) : words(DECISION_LABEL, form.decision)}.`);
    } catch (e) {
      setState({ busy: false, sentence: refusalSentence(e) });
    }
  };

  const footer = (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <button type="button" className={btn} onClick={() => { if (!state.busy) onClose(); }}>Cancel</button>
      <span className="flex flex-wrap items-center gap-2">
        {gap ? <span className={foot}>{gap}</span> : null}
        <button type="button" className={primaryBtn} aria-disabled={Boolean(gap) || state.busy} onClick={save} data-testid="source-import-decide-save">{state.busy ? 'Saving…' : 'Save decision'}</button>
      </span>
    </div>
  );

  return (
    <Sheet title={rec.label ?? `Record ${rec.record_id}`} eyebrow="Decide what this record is" width={760} phone="sheet" onClose={() => { if (!state.busy) onClose(); }} returnFocusTo={returnFocusTo} footer={footer} testId="source-import-decide-sheet">
      <div className="grid gap-4 px-5 py-4 text-[13px] text-axal-ink dark:text-gray-100">
        <section className="grid gap-2" aria-labelledby="cands-h">
          <h3 id="cands-h" className="text-[13px] font-extrabold">Candidates · from fixed rules, suggestions only</h3>
          {candidates.length ? (
            <ul className="grid gap-2" data-testid="source-import-candidates">
              {candidates.map((c) => (
                <li key={c.key} className={`rounded-lg border p-2 ${c.sharedWebsite ? 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20' : 'border-axal-hairline dark:border-gray-700'}`}>
                  <label className="flex min-h-[44px] items-start gap-2">
                    <input
                      type="radio" name="candidate" className="mt-1" aria-disabled={c.blocked ? 'true' : undefined}
                      checked={form.candidate?.key === c.key}
                      onChange={() => { if (!c.blocked) set({ candidate: c, decision: 'link' }); }}
                    />
                    <span>
                      <b className={mono}>{c.target.id}</b> · {c.where}
                      {!c.staged ? <> · <Link className={linkCls} to={`/research/funds/catalog/${encodeURIComponent(c.target.id)}`}>Open profile</Link></> : null}
                      <small className={`block ${foot}`}>Ground: {c.groundLabel}</small>
                      {c.blocked ? <small className="block font-semibold text-amber-800 dark:text-amber-200">{c.blocked}</small> : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          ) : <p>No candidate: no served row or staged record shares its name, manager and fund number, or website.</p>}
        </section>

        <fieldset className="grid gap-3">
          <legend className="text-[13px] font-extrabold">Decision</legend>
          <label className="grid gap-1 text-[12px] font-semibold">
            Kind
            <select className={inputCls} value={form.kind} onChange={(e) => set({ kind: e.target.value, decision: allowedDecisions(vocab, e.target.value).includes(form.decision) ? form.decision : '' })} data-testid="source-import-decide-kind">
              <option value="">Choose what the record is</option>
              {(vocab?.kinds ?? []).map((k) => <option key={k} value={k}>{words(KIND_LABEL, k)}</option>)}
            </select>
          </label>
          <div role="radiogroup" aria-label="Decision" className="flex flex-wrap gap-2">
            {decisions.map((d) => (
              <label key={d} className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-[9px] border px-3 ${form.decision === d ? 'border-axal-violet bg-violet-50 dark:border-violet-400 dark:bg-violet-950/40' : 'border-axal-hairline dark:border-gray-700'}`}>
                <input type="radio" name="decision" value={d} checked={form.decision === d} onChange={() => set({ decision: d })} />
                {words(DECISION_LABEL, d)}
              </label>
            ))}
          </div>
          {!vocab ? <p role="alert" className={foot} data-testid="source-import-decide-lists-missing">{SENTENCES.lists_missing()}</p> : null}
          {vocab && form.kind && decisions.length < vocab.decisions.length ? <p className={foot}>A company, a funding round or an individual can only be retained privately or rejected here. Create and Link are not offered.</p> : null}
          {form.decision === 'create' ? <p className={foot}>A Create reads "decided, awaiting promotion" until it is promoted.</p> : null}
          {link ? (
            <>
              <p>Target: {form.candidate ? <><b className={mono}>{form.candidate.target.id}</b> · {form.candidate.where} · {form.candidate.groundLabel}</> : <span className={foot}>choose a candidate above</span>}</p>
              <label className="flex min-h-[44px] items-center gap-2">
                <input type="checkbox" checked={form.verified} onChange={(e) => set({ verified: e.target.checked })} />
                I checked this link myself (ground: Checked by a person, with a reason code)
              </label>
            </>
          ) : null}
          <label className="grid gap-1 text-[12px] font-semibold">
            Reason code
            <select className={`${inputCls} ${mono}`} value={form.reason} onChange={(e) => set({ reason: e.target.value })} data-testid="source-import-decide-reason">
              <option value="">None</option>
              {(vocab?.reasonCodes ?? []).map((r) => <option key={r} value={r}>{words(REASON_LABEL, r)} · {r}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-[12px] font-semibold">
            Private note <span className={foot}>at most {NOTE_CHARS} characters; only Super Admins read it</span>
            <textarea className={`${inputCls} min-h-[72px] py-2`} maxLength={NOTE_CHARS} value={form.note} onChange={(e) => set({ note: e.target.value })} autoComplete="off" />
          </label>
        </fieldset>

        {state.sentence ? <p role="alert" className="text-[13px] text-red-700 dark:text-red-300" data-testid="source-import-decide-refused">{state.sentence}</p> : null}
        <History history={data.history} />
      </div>
    </Sheet>
  );
}
