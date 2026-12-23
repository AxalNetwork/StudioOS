/**
 * D7755 (#7755) — `/research/source-imports/columns/:source?`: where each source column goes and whether it may be
 * served, the source's terms, list name and allowed kinds, and its flag counts with Recompute (FND-I10), over
 * `/rules` (D7747). Every rule and count is the Worker's: Serve is offered only where the Worker names no blocker and
 * never for a contact column, and a class is read-only. Column names and codes only; no record's value is read here.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Sheet, Unrecorded } from '../../../ui';
import { researchFundsApi } from '../../../lib/api/researchFunds.js';
import { researchSourceRulesApi } from '../../../lib/api/researchSourceRules.js';
import SuperAdminOnlyNotice from '../../hq/SuperAdminOnlyNotice';
import { KIND_LABEL, reportSources, words } from './mappingModel';
import {
  BLOCKER_LABEL, RULE_SENTENCES, codeWord, columnBody, destinationWord, roleWord, serveOffered, serveView, termsState, writeFailure,
} from './promotionModel';
import ConsoleTabs from './ConsoleTabs';
import { useMappingReport } from './SourceImportReport';
import { ConsoleHeader, Crumb, Panel, Table, btn, foot, inputCls, linkCls, mono, primaryBtn, utcStamp } from './consoleKit';
import { FlagCounts, HeldColumns, Note, Skeleton, Unread, Verdict, WriteFailure, bodyText, dlCls, figure, useSourceRead } from './sourceParts';

const CLASS_WORD = { fact: 'Fact', prose: 'Prose', contact: 'Contact' };
const TREATMENT_WORD = { stored: 'stored', withheld: 'not sent', held: 'held' };
const NOTHING = {};

export default function SourceColumns() {
  const { source } = useParams();
  const [sources, loadSources] = useMappingReport();
  if (sources.state === 'refused') return <SuperAdminOnlyNotice />;
  const keys = sources.state === 'ok' ? reportSources(sources.data?.summary).map((s) => s.source_key) : [];
  return (
    <div className="mx-auto grid w-full max-w-[1200px] gap-4 px-4 py-6 sm:px-6" data-testid="source-import-columns">
      <Crumb tail="Columns" />
      <ConsoleHeader title={source ? `Columns · ${source}` : 'Columns'} sub="Where each source column goes, and whether it may be served. A class is fixed by the source's first run." />
      <ConsoleTabs current="columns" />
      {sources.state === 'loading' ? <p role="status" className={foot}>Reading the sources…</p> : null}
      {sources.state === 'unavailable' ? <Unread what="The source list" claim="This is not a claim that nothing is staged." onRetry={loadSources} testId="source-import-columns-sources-unavailable" /> : null}
      {keys.length ? (
        <nav aria-label="Sources" className="flex flex-wrap gap-2">
          {keys.map((k) => <Link key={k} to={`/research/source-imports/columns/${encodeURIComponent(k)}`} aria-current={k === source ? 'page' : undefined} className={k === source ? primaryBtn : btn}>{k}</Link>)}
        </nav>
      ) : null}
      {sources.state === 'ok' && !keys.length ? <p className={bodyText}>Nothing is staged, so no source has columns yet. <Link className={linkCls} to="/research/source-imports">Choose a file on Runs and sources</Link></p> : null}
      {source ? <SourceRules key={source} sourceKey={source} /> : keys.length ? <p className={bodyText}>Choose a source to read its columns.</p> : null}
    </div>
  );
}

function SourceRules({ sourceKey }) {
  const askSource = useCallback(() => researchSourceRulesApi.source(sourceKey), [sourceKey]);
  const [read, load] = useSourceRead(askSource, RULE_SENTENCES, 'researchSourceRules:source');
  const [lists, loadLists] = useSourceRead(researchSourceRulesApi.vocabulary, NOTHING, 'researchSourceRules:vocabulary');
  const [editing, setEditing] = useState(null);
  const [said, setSaid] = useState(null);
  const heading = useRef(null);
  // A saved change is read next (FND-I16): the Sheet has closed by the time this runs.
  useEffect(() => { if (said) heading.current?.focus?.(); }, [said]);

  if (read.state === 'refused') return <SuperAdminOnlyNotice />;
  if (read.state === 'loading') return <Skeleton words="Reading the column rules…" />;
  if (read.state === 'answered') return <Note tone="refused" role="alert" title="Refused by the Worker" testId="source-import-columns-answered"><p>{read.sentence}</p></Note>;
  if (read.state !== 'ok') return <Unread what="The column rules" claim="This is not a claim that the source has no columns or no terms review." onRetry={() => load()} testId="source-import-columns-unavailable" />;
  const data = read.data;
  const columns = Array.isArray(data?.columns) ? data.columns : null;
  const vocab = lists.state === 'ok' && Array.isArray(lists.data?.destinations) && Array.isArray(lists.data?.roles) && Array.isArray(lists.data?.kinds) ? lists.data : null;
  const saved = (text) => { setEditing(null); setSaid({ text }); load({ quiet: true }); };

  return (
    <>
      {said ? <Note ref={heading} tone="ok" role="status" title={said.text} testId="source-import-columns-saved" /> : null}
      {!vocab && lists.state !== 'loading' ? <Unread what="The Worker's lists of roles, destinations and kinds" claim="Nothing can be changed here until they are read." onRetry={() => loadLists()} testId="source-import-columns-lists-unavailable" /> : null}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <Panel title="Columns" testId="source-import-columns-table">
          {columns ? (
            <Table
              caption={`Columns of ${sourceKey}`}
              columns={[{ key: 'column', label: 'Column' }, { key: 'cls', label: 'Class · treatment' }, { key: 'role', label: 'Role' }, { key: 'destination', label: 'Destination' }, { key: 'serve', label: 'Serve' }, { key: 'cells', label: '# Cells never served', num: true }, { key: 'change', label: 'Change' }]}
              rows={columns.map((c) => ({
                key: c.column, column: <span className="break-words">{c.column}</span>,
                cls: `${CLASS_WORD[c.class] ?? c.class} · ${TREATMENT_WORD[c.treatment] ?? c.treatment ?? 'not recorded'}`,
                role: c.role ? roleWord(c.role) : 'None',
                destination: destinationWord(c.destination) || <Unrecorded />,
                serve: <ServeCell column={c} />,
                cells: figure(c.cells_not_eligible_to_serve),
                change: c.class === 'contact' ? <span className={foot}>Held privately</span>
                  : <button type="button" className={btn} aria-label={`Change ${c.column}`} aria-disabled={!vocab} onClick={() => { if (vocab) { setSaid(null); setEditing(c); } }}>Change</button>,
              }))}
            />
          ) : <Unrecorded reason="The Worker's answer carried no columns" reasonVisible />}
          <p className={`mt-2 ${foot}`}>Cheque, stated fund capital, manager AUM and revenue threshold are four different destinations. "Cells never served" are cells shaped like contact details.</p>
        </Panel>
        <div className="grid gap-4">
          <Terms sourceKey={sourceKey} read={read} kinds={vocab?.kinds ?? null} onSaved={saved} />
          <Flags sourceKey={sourceKey} flags={data?.flags} vocabulary={vocab} onDone={() => load({ quiet: true })} />
        </div>
      </div>
      {editing && vocab ? <ColumnSheet sourceKey={sourceKey} column={editing} vocab={vocab} onClose={() => setEditing(null)} onSaved={saved} onUnknown={() => load({ quiet: true })} /> : null}
    </>
  );
}

function ServeCell({ column }) {
  const s = serveView(column);
  if (s.state === 'unrecorded') return <Unrecorded reason="The Worker did not say whether it is served" />;
  return <span>{s.text}{s.why ? <small className={`block ${foot}`}>{s.why}</small> : null}</span>;
}

/* ------------------------------------------------------------------ terms, list name and allowed kinds */

function Terms({ sourceKey, read, kinds, onSaved }) {
  const p = read.data?.publication;
  const state = termsState(read);
  const never = read.data?.not_promotable && typeof read.data.not_promotable === 'object' ? Object.entries(read.data.not_promotable) : null;
  const allowed = Array.isArray(p?.allowed_kinds) ? p.allowed_kinds : null;
  const [name, setName] = useState(p?.source_name ?? '');
  const [picked, setPicked] = useState(allowed ?? []);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const listId = useId();
  const [names, loadNames] = useSourceRead(readListNames, NOTHING, 'researchSourceRules:listNames');

  const send = async (change, text) => {
    if (busy) return;
    setBusy(true); setFailure(null);
    try {
      const answer = await researchSourceRulesApi.setSource({ source_key: sourceKey, ...change });
      if (answer?.ok === true) onSaved(text); else setFailure(writeFailure(null, RULE_SENTENCES));
    } catch (e) {
      const f = writeFailure(e, RULE_SENTENCES, { answeredStore: true });
      const columns = e?.data?.names?.columns;
      setFailure(f.code === 'served_columns_not_permitted' && Array.isArray(columns) ? { ...f, sentence: `${f.sentence} Columns: ${columns.filter((c) => typeof c === 'string').join(', ')}.` } : f);
    } finally { setBusy(false); }
  };
  const nameChanged = name.trim() !== '' && name !== (p?.source_name ?? '');
  const sameKinds = allowed && picked.length === allowed.length && picked.every((k) => allowed.includes(k));
  return (
    <Panel title="Terms and list" testId="source-import-columns-terms">
      <div className="grid gap-3">
        <dl className={dlCls}>
          <dt className={foot}>Verdict</dt><dd><Verdict read={read} /></dd>
          <dt className={foot}>Reviewed</dt><dd><Unrecorded reason="The rules route does not send the review's date" /></dd>
          <dt className={foot}>List name</dt><dd className="break-words">{p?.source_name || <Unrecorded reason="No list name has been set" />}</dd>
          <dt className={foot}>Set by</dt><dd>{p?.set_by_user_id != null ? `User ${p.set_by_user_id} · ${utcStamp(p.set_at) || 'at a time not recorded'}` : <Unrecorded reason="Nobody has set this source's list" />}</dd>
          <dt className={foot}>Held privately</dt><dd><HeldColumns held={read.data?.held_privately} /></dd>
        </dl>
        {state === 'no_list_name' || state === 'no_review' ? <p className={bodyText} data-testid="source-import-columns-no-review">Nothing of this source may be served or promoted until its list has a terms review.</p> : null}
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (nameChanged) send({ source_name: name }, 'List name saved'); }}>
          <label className={`grid gap-1 ${bodyText} font-semibold`}>List name
            <input className={inputCls} list={listId} value={name} maxLength={200} autoComplete="off" onChange={(e) => setName(e.target.value)} data-testid="source-import-list-name" />
          </label>
          <datalist id={listId}>{(names.state === 'ok' ? names.data : []).map((n) => <option key={n.name} value={n.name}>{n.verdict ?? 'Verdict not recorded'}</option>)}</datalist>
          <p className={foot}>Suggestions are the lists the Funds directory names. A reviewed list with no fund in it yet is not among them: type its name exactly. The Worker takes only a name with a terms review.</p>
          {names.state === 'unavailable' ? <Unread what="The suggested names" claim="A name can still be typed." onRetry={() => loadNames()} /> : null}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={btn} aria-disabled={busy || !nameChanged}>Save list name</button>
            {p?.source_name ? <button type="button" className={btn} aria-disabled={busy} onClick={() => send({ source_name: null }, 'List name removed')}>Remove list name</button> : null}
          </div>
        </form>
        <fieldset className="grid gap-1">
          <legend className={`${bodyText} font-semibold`}>Allowed kinds</legend>
          {kinds && allowed ? (
            <>
              <div className="flex flex-wrap gap-x-4">
                {kinds.map((k) => (
                  <label key={k} className={`inline-flex min-h-[44px] items-center gap-1.5 ${bodyText}`}>
                    <input type="checkbox" checked={picked.includes(k)} onChange={(e) => setPicked((v) => (e.target.checked ? [...v, k] : v.filter((x) => x !== k)))} />
                    {words(KIND_LABEL, k)}
                  </label>
                ))}
              </div>
              <div><button type="button" className={btn} aria-disabled={busy || sameKinds || !picked.length} onClick={() => { if (!sameKinds && picked.length) send({ allowed_kinds: picked }, 'Allowed kinds saved'); }}>Save allowed kinds</button></div>
            </>
          ) : allowed ? <p className={bodyText}>{allowed.map((k) => words(KIND_LABEL, k)).join(', ')}</p> : <Unrecorded reason="The Worker's answer named no allowed kinds" reasonVisible />}
          <p className={foot}>A company, a funding round and an individual are never promoted.</p>
        </fieldset>
        {never?.length ? <p className={bodyText}>Decided as Create or Link, but of a kind this source may not promote: {never.map(([k, n], i) => <React.Fragment key={k}>{i ? ', ' : ''}{words(KIND_LABEL, k)} <span className={mono}>{figure(n)}</span></React.Fragment>)}.</p> : null}
        <WriteFailure failure={failure} testId="source-import-terms-failure" again="Save again: the same setting is not written twice." />
      </div>
    </Panel>
  );
}

/** The list names a mounted route returns: the lists the directory shows, and those taken down. */
async function readListNames() {
  const r = await researchFundsApi.list({ limit: 1 });
  return [...(Array.isArray(r?.sources) ? r.sources : []), ...(Array.isArray(r?.removed_sources) ? r.removed_sources : [])]
    .filter((s) => typeof s?.name === 'string').map((s) => ({ name: s.name, verdict: s.verdict ?? null }));
}

/* ------------------------------------------------------------------ flags */

function Flags({ sourceKey, flags, vocabulary, onDone }) {
  const [state, setState] = useState({ busy: false, failure: null, answer: null });
  const recompute = async () => {
    if (state.busy) return;
    setState({ busy: true, failure: null, answer: null });
    let next;
    try {
      const answer = await researchSourceRulesApi.recomputeFlags({ source_key: sourceKey });
      next = answer?.ok === true ? { answer, failure: null } : { answer: null, failure: writeFailure(null, RULE_SENTENCES) };
    } catch (e) { next = { answer: null, failure: writeFailure(e, RULE_SENTENCES) }; }
    setState({ busy: false, ...next });
    onDone();
  };
  return (
    <Panel title="Flags · by rule" testId="source-import-columns-flags">
      <div className="grid gap-2">
        <FlagCounts flags={flags} vocabulary={vocabulary} />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btn} aria-disabled={state.busy} onClick={recompute}>{state.busy ? 'Recomputing…' : 'Recompute flags'}</button>
          {state.answer ? <p role="status" className={bodyText} data-testid="source-import-flags-result">Recomputed. {figure(state.answer.found)} found, {figure(state.answer.inserted)} new.</p> : null}
        </div>
        <WriteFailure failure={state.failure} testId="source-import-flags-failure" again="Recompute again: no flag is stored twice." />
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------ one column */

function ColumnSheet({ sourceKey, column, vocab, onClose, onSaved, onUnknown }) {
  const [form, setForm] = useState({ role: column.role ?? '', destination: column.destination, serve: column.serve === true });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const roles = [...new Set([...vocab.roles, ...(column.role ? [column.role] : [])])];
  const offered = serveOffered(column, form.destination);
  const body = columnBody(sourceKey, column, form);
  const save = async () => {
    if (busy || !body) return;
    setBusy(true); setFailure(null);
    try {
      const answer = await researchSourceRulesApi.setColumn(body);
      if (answer?.ok === true) { onSaved(answer.changed === false ? `Nothing changed: ${column.column} already stood that way` : `Saved ${column.column}`); return; }
      setFailure(writeFailure(null, RULE_SENTENCES));
    } catch (e) {
      const f = writeFailure(e, RULE_SENTENCES, { answeredStore: true });
      setFailure(f);
      if (f.state === 'unknown') onUnknown();
    }
    setBusy(false);
  };
  const footer = (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <button type="button" className={btn} onClick={() => { if (!busy) onClose(); }}>Cancel</button>
      <span className="flex flex-wrap items-center gap-2">
        {!body ? <span className={foot}>Nothing is changed yet</span> : null}
        <button type="button" className={primaryBtn} aria-disabled={busy || !body} onClick={save} data-testid="source-import-column-save">{busy ? 'Saving…' : 'Save column'}</button>
      </span>
    </div>
  );
  return (
    <Sheet title={column.column} eyebrow={`Column rule · ${sourceKey}`} width={560} phone="sheet" onClose={() => { if (!busy) onClose(); }} footer={footer} testId="source-import-column-sheet">
      <div className={`grid gap-4 px-5 py-4 ${bodyText}`}>
        <p>Class: <b>{CLASS_WORD[column.class] ?? column.class}</b> · {TREATMENT_WORD[column.treatment] ?? column.treatment} <span className={foot}>· fixed by the first run</span></p>
        <label className="grid gap-1 font-semibold">Role
          <select className={inputCls} value={form.role} onChange={(e) => set({ role: e.target.value })} data-testid="source-import-column-role">
            <option value="">None</option>
            {roles.map((r) => <option key={r} value={r}>{roleWord(r)}</option>)}
          </select>
        </label>
        <label className="grid gap-1 font-semibold">Destination
          <select className={inputCls} value={form.destination} onChange={(e) => set({ destination: e.target.value })} data-testid="source-import-column-destination">
            {vocab.destinations.map((d) => <option key={d} value={d}>{destinationWord(d)}</option>)}
          </select>
        </label>
        {offered ? (
          <label className="flex min-h-[44px] items-center gap-2">
            <input type="checkbox" checked={form.serve} onChange={(e) => set({ serve: e.target.checked })} data-testid="source-import-column-serve" />
            Serve this column to members
          </label>
        ) : (
          <div className="grid gap-1" data-testid="source-import-column-serve-off">
            <p>Serve is not offered: {form.destination === 'none' ? 'a column held privately is not served' : codeWord(BLOCKER_LABEL, column.serve_blocked_by) || 'the Worker did not say that it may be'}.</p>
            {column.serve && form.destination !== 'none' ? (
              <label className="flex min-h-[44px] items-center gap-2">
                <input type="checkbox" checked={!form.serve} onChange={(e) => set({ serve: !e.target.checked })} />
                Stop serving this column
              </label>
            ) : null}
          </div>
        )}
        <WriteFailure failure={failure} testId="source-import-column-failure" again="Save again: the same rule is not written twice." />
      </div>
    </Sheet>
  );
}
