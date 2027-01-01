/**
 * D7755 (#7755) — `/research/source-imports/promote`: what a source's decided records would do in the Funds
 * catalogue, promoting them in the Worker's batches, taking one back and withdrawing a source (FND-I11), over
 * `/promotions` (D7751), beside the source's terms (D7747) and the five outcomes (D7746).
 *
 * The Worker decides. Promote is offered only where its preview answers and the terms it reads permit; a source with
 * no review reads Not recorded, a list a person held reads as held with who and why, and a failed read reads
 * Unavailable. After each write every read runs again. The source is this page's state, never in the address, and a
 * record is named by its id only.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Unrecorded } from '../../../ui';
import { researchSourcePromotionsApi } from '../../../lib/api/researchSourcePromotions.js';
import { researchSourceRulesApi } from '../../../lib/api/researchSourceRules.js';
import SuperAdminOnlyNotice from '../../hq/SuperAdminOnlyNotice';
import { KIND_LABEL, pageLine, reportSources, workerCount, words } from './mappingModel';
import {
  ACTION_LABEL, EVENT_LABEL, PROMOTION_SENTENCES, RULE_SENTENCES, SKIP_LABEL, WITHDRAW_LABEL, attemptFor, codeWord, destinationWord, lastWithdrawal,
  offered, previewView, termsState, trailRows, unsettledFor,
} from './promotionModel';
import ConsoleTabs from './ConsoleTabs';
import { OutcomesBySource, useMappingReport } from './SourceImportReport';
import { PromoteSheet, Uid, UndoSheet, WithdrawSheet } from './PromotionSheets';
import { ConsoleHeader, Crumb, Panel, Table, btn, foot, linkCls, mono, primaryBtn, utcStamp } from './consoleKit';
import { Note, Skeleton, Unread, Verdict, bodyText, dlCls, figure, useSourceRead } from './sourceParts';

const NOTHING = {};
const userWord = (id) => (id != null ? `User ${id}` : null);

export default function PromoteRecords() {
  const [report, loadReport] = useMappingReport();
  const [source, setSource] = useState(null);
  if (report.state === 'refused') return <SuperAdminOnlyNotice />;
  const keys = reportSources(report.data?.summary).map((s) => s.source_key);
  return (
    <div className="mx-auto grid w-full max-w-[1200px] gap-4 px-4 py-6 sm:px-6" data-testid="source-import-promote">
      <Crumb tail="Promote" />
      <ConsoleHeader title="Promote" sub="Reviewed records into the Funds catalogue, previewed first. A record reads Created only after it is promoted." />
      <ConsoleTabs current="promote" />
      <Panel title="Five outcomes · by source"><OutcomesBySource read={report} onRetry={loadReport} testId="source-import-promote-outcomes" /></Panel>
      {keys.length ? (
        <div role="group" aria-label="Source" className="flex flex-wrap gap-2">
          {keys.map((k) => <button key={k} type="button" aria-pressed={k === source} className={k === source ? primaryBtn : btn} onClick={() => setSource(k)}>{k}</button>)}
        </div>
      ) : null}
      {source ? <SourcePromotion key={source} sourceKey={source} reloadReport={loadReport} /> : keys.length ? <p className={bodyText}>Choose a source to preview what it would promote. A preview writes nothing.</p> : null}
    </div>
  );
}

function SourcePromotion({ sourceKey, reloadReport }) {
  const [offset, setOffset] = useState(0);
  const askTerms = useCallback(() => researchSourceRulesApi.source(sourceKey), [sourceKey]);
  const askPreview = useCallback(() => researchSourcePromotionsApi.preview(sourceKey, offset), [sourceKey, offset]);
  const askTrail = useCallback(() => researchSourcePromotionsApi.history(sourceKey), [sourceKey]);
  const [terms, loadTerms] = useSourceRead(askTerms, RULE_SENTENCES, 'Rules:source');
  const [preview, loadPreview] = useSourceRead(askPreview, PROMOTION_SENTENCES, 'Promotions:preview');
  const [trail, loadTrail] = useSourceRead(askTrail, PROMOTION_SENTENCES, 'Promotions:history');
  const [lists, loadLists] = useSourceRead(researchSourcePromotionsApi.vocabulary, NOTHING, 'Promotions:vocabulary');
  const [picked, setPicked] = useState([]);
  const [sheet, setSheet] = useState(null);
  const heading = useRef(null);
  const closed = useRef(false);
  // A Sheet that wrote returns focus to the source's heading, so the changed figures are read next (FND-I16).
  useEffect(() => { if (!sheet && closed.current) { closed.current = false; heading.current?.focus?.(); } }, [sheet]);
  useEffect(() => { setPicked([]); }, [offset, preview.data]);

  if ([terms, preview, trail].some((r) => r.state === 'refused')) return <SuperAdminOnlyNotice />;
  const reread = () => { closed.current = true; loadTerms(); loadPreview(); loadTrail(); reloadReport(); };
  const state = termsState(terms);
  const max = workerCount(lists.data?.limits?.MAX_RECORDS);
  const reasons = Array.isArray(lists.data?.withdraw_reasons) ? lists.data.withdraw_reasons : null;
  const pending = unsettledFor(sourceKey);
  const view = preview.state === 'ok' ? previewView(preview.data) : null;
  const canOffer = state === 'open' && view !== null && max !== null && max > 0 && !pending;
  const openPromote = () => {
    const attempt = attemptFor(sourceKey, picked);
    setSheet({ kind: 'promote', attempt, pending: Boolean(pending), actions: Object.fromEntries((view?.records ?? []).map((r) => [r.provider_record_id, r.action])) });
  };
  return (
    <>
      <h2 ref={heading} tabIndex={-1} className="text-[16px] font-extrabold text-axal-ink dark:text-gray-100">Source {sourceKey}</h2>
      {pending ? (
        <Note tone="warn" role="status" title="One promotion of this source is not settled" testId="source-import-promote-pending">
          <p>It is not known whether it was written. Nothing else is promoted from this source until the same request is answered.</p>
          <div><button type="button" className={btn} onClick={openPromote}>Open the request</button></div>
        </Note>
      ) : null}

      <Panel title="Terms" testId="source-import-promote-terms">
        <dl className={dlCls}>
          <dt className={foot}>Verdict</dt><dd><Verdict read={terms} /></dd>
          <dt className={foot}>List name</dt><dd className="break-words">{terms.state === 'ok' ? terms.data?.publication?.source_name || <Unrecorded reason="No list name has been set" /> : terms.state === 'loading' ? 'Reading…' : 'Unavailable'}</dd>
        </dl>
        {state === 'unavailable' ? <div className="mt-2"><Unread what="This source's terms" claim="This is not a hold and not a missing review. Nothing is offered until they are read." onRetry={() => loadTerms()} testId="source-import-promote-terms-unavailable" /></div> : null}
        {state === 'no_list_name' || state === 'no_review' ? <p className={`mt-2 ${bodyText}`} data-testid="source-import-promote-no-review">No promotion is offered: nothing is promoted from a source with no terms review.</p> : null}
        {state === 'held' ? <Held trail={trail} onRetry={() => loadTrail()} /> : null}
        <p className={`mt-2 ${foot}`}><Link className={linkCls} to={`/research/source-imports/columns/${encodeURIComponent(sourceKey)}`}>Open this source's columns, list name and kinds</Link></p>
      </Panel>

      <Panel title="Preview · nothing is written" testId="source-import-promote-preview">
        {preview.state === 'loading' ? <Skeleton words="Working out what each record would do…" /> : null}
        {preview.state === 'unavailable' ? <Unread what="The preview" claim="This is not a claim that nothing would be promoted." onRetry={() => loadPreview()} testId="source-import-promote-preview-unavailable" /> : null}
        {preview.state === 'answered' ? (
          <Note title="No promotion is offered" role="status" testId="source-import-promote-not-offered">
            <p>{preview.sentence}</p>
            {preview.counts.length ? <ul className={mono}>{preview.counts.map(([label, n]) => <li key={label}>{n.toLocaleString('en-US')} {label}</li>)}</ul> : null}
          </Note>
        ) : null}
        {view ? <Preview view={view} picked={picked} setPicked={setPicked} max={max} canOffer={canOffer} onPromote={openPromote} setOffset={setOffset} onUndo={(record) => setSheet({ kind: 'undo', record })} /> : null}
        {view && lists.state !== 'loading' && max === null ? <div className="mt-2"><Unread what="The Worker's batch size" claim="Nothing can be promoted until it is read." onRetry={() => loadLists()} /></div> : null}
      </Panel>

      <Trail read={trail} onRetry={() => loadTrail()} onUndo={(record) => setSheet({ kind: 'undo', record })} />

      <Panel title="Withdraw this source" testId="source-import-promote-withdraw">
        <p className={bodyText}>{state === 'open' ? 'Hides every row and statement of its list from members. Nothing is deleted.'
          : state === 'held' ? 'This list is already hidden from members, so there is nothing to withdraw.'
            : state === 'loading' ? 'Reading the terms…' : state === 'unavailable' ? 'Not offered until the terms are read.' : 'Not offered: a source with no reviewed list has nothing published to withdraw.'}</p>
        {state === 'open' && reasons ? <button type="button" className={`mt-2 ${btn}`} onClick={() => setSheet({ kind: 'withdraw' })}>Withdraw this source</button> : null}
        {state === 'open' && !reasons && lists.state !== 'loading' ? <Unread what="The withdrawal reasons" claim="Withdrawal is not offered until they are read." onRetry={() => loadLists()} /> : null}
      </Panel>

      {sheet?.kind === 'promote' ? <PromoteSheet attempt={sheet.attempt} pending={sheet.pending} actions={sheet.actions} onClose={() => setSheet(null)} onChanged={reread} /> : null}
      {sheet?.kind === 'undo' ? <UndoSheet sourceKey={sourceKey} record={sheet.record} onClose={() => setSheet(null)} onChanged={reread} /> : null}
      {sheet?.kind === 'withdraw' ? <WithdrawSheet sourceKey={sourceKey} listName={terms.data?.publication?.source_name} reasons={reasons ?? []} onClose={() => setSheet(null)} onChanged={reread} /> : null}
    </>
  );
}

/** A person decided this list may not be shown: why, who and when, from the trail when the hold was made here. */
function Held({ trail, onRetry }) {
  const event = trail.state === 'ok' ? lastWithdrawal(trail.data?.events) : null;
  const none = <Unrecorded reason="The trail holds no withdrawal of this source: its terms review says so on its own" reasonVisible />;
  return (
    <div className="mt-3 grid gap-2">
      <Note tone="warn" title="Held by a person: this list may not be shown" testId="source-import-promote-held">
        <p>No promotion is offered while it stands. This is a decision, not a failed read.</p>
        {trail.state === 'loading' ? <p className={foot}>Reading who held it…</p> : trail.state === 'ok' ? (
          <dl className={dlCls}>
            <dt className={foot}>Reason</dt><dd>{event ? codeWord(WITHDRAW_LABEL, event.reason_code) || <Unrecorded /> : none}</dd>
            {event ? <><dt className={foot}>By</dt><dd>{userWord(event.actor_user_id) ?? <Unrecorded />} · {utcStamp(event.at) || 'at a time not recorded'}</dd></> : null}
          </dl>
        ) : <Unread what="Who held it, and why" claim="The hold itself was read and stands." onRetry={onRetry} />}
      </Note>
    </div>
  );
}

/* ------------------------------------------------------------------ the preview */

const wouldWrite = (r) => [...(Array.isArray(r.row_fields) ? r.row_fields : []), ...(Array.isArray(r.statements) ? r.statements.map((s) => destinationWord(`fact:${s?.fact}`)) : [])].filter(Boolean).join(', ').replace(/_/g, ' ');
const idText = (id) => <span className={`${mono} inline-block min-w-[7rem] break-all`}>{id}</span>;
const leftOut = (r) => Object.entries(r.skipped && typeof r.skipped === 'object' ? r.skipped : {}).map(([why, cols]) => `${codeWord(SKIP_LABEL, why)}: ${(Array.isArray(cols) ? cols : []).join(', ')}`);

function Preview({ view, picked, setPicked, max, canOffer, onPromote, setOffset, onUndo }) {
  const offers = view.records.filter(offered).map((r) => r.provider_record_id);
  const toggle = (id, on) => setPicked((v) => (on ? (v.length < max && !v.includes(id) ? [...v, id] : v) : v.filter((x) => x !== id)));
  const changed = new Set((view.changed ?? []).map((r) => r.provider_record_id));
  const line = pageLine({ offset: view.offset, count: view.records.length, total: view.total });
  const cell = (r) => {
    const id = r.provider_record_id;
    if (offered(r) && canOffer) {
      const full = picked.length >= max && !picked.includes(id);
      return (
        <label className="inline-flex min-h-[44px] items-center gap-2">
          <input type="checkbox" checked={picked.includes(id)} aria-disabled={full} onChange={(e) => toggle(id, e.target.checked)} />
          {idText(id)}
        </label>
      );
    }
    return idText(id);
  };
  return (
    <div className="grid gap-4">
      <dl className={`${dlCls} sm:grid-cols-[auto_1fr_auto_1fr]`} data-testid="source-import-promote-counts">
        <dt className={foot}>Rows to create</dt><dd className={mono}>{figure(view.counts.create)}</dd>
        <dt className={foot}>Rows to link</dt><dd className={mono}>{figure(view.counts.link)}</dd>
        <dt className={foot}>Refused</dt><dd className={mono}>{figure(view.counts.refused)}</dd>
        <dt className={foot}>Of those, held back for a person</dt><dd className={mono}>{view.held?.none ? 'None' : figure(view.held?.n)}</dd>
        <dt className={foot}>Already promoted</dt><dd className={mono}>{figure(view.counts.already_promoted)}</dd>
        <dt className={foot}>Staged in all</dt><dd className={mono}>{figure(view.total)}</dd>
      </dl>
      {view.nothing ? (
        <Note title="Nothing from this source would be promoted" role="status" testId="source-import-promote-nothing">
          <p>{view.total === 0 ? 'No record of this source is staged.' : 'This is an answer, not a fault. Each record below says why it stays where it is, and nothing leaves the private store.'}</p>
          <p><Link className={linkCls} to="/research/source-imports/records">Open the staged records</Link></p>
        </Note>
      ) : null}
      {view.refusals === null ? <Unrecorded reason="The Worker sent no refusal counts" reasonVisible /> : view.refusals.length ? (
        <section>
          <h3 className={`mb-1 ${bodyText} font-extrabold`}>Why records are refused</h3>
          <Table caption="Refused records by reason" testId="source-import-promote-refusals" columns={[{ key: 'word', label: 'Reason' }, { key: 'n', label: '# Records', num: true }]} rows={view.refusals.map((r) => ({ key: r.code, word: r.word, n: figure(r.n) }))} />
        </section>
      ) : null}
      {view.changed === null ? <Unrecorded reason="The Worker did not say which records changed since they were decided" reasonVisible /> : view.changed.length ? (
        <Note tone="warn" role="status" title="Changed since a person decided them" testId="source-import-promote-changed">
          <p>The source stated these records again after their decision. They can still be promoted, with the newer values. To clear one, decide it again with a new note: the same decision with the same note counts as no change.</p>
          <ul tabIndex={0} aria-label="Records changed since their decision" className="grid max-h-64 gap-1 overflow-y-auto">
            {view.changed.map((r) => <li key={r.provider_record_id}>{idText(r.provider_record_id)} {codeWord(ACTION_LABEL, r.action)}</li>)}
          </ul>
          <p><Link className={linkCls} to="/research/source-imports/records">Open the staged records to decide again</Link></p>
        </Note>
      ) : null}
      {view.moved.length ? (
        <section data-testid="source-import-promote-moved">
          <h3 className={`mb-1 ${bodyText} font-extrabold`}>Promoted, then changed</h3>
          <ul className="grid gap-2">
            {view.moved.map((r) => (
              <li key={`${r.why}-${r.provider_record_id}`} className={`flex flex-wrap items-center gap-2 ${bodyText}`}>
                <span className={`${mono} break-all`}>{r.provider_record_id}</span> {r.why}. <Uid uid={r.uid} />
                <button type="button" className={btn} aria-label={`Undo ${r.provider_record_id}`} onClick={() => onUndo(r)}>Undo</button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {view.records.length ? (
        <section>
          <h3 className={`mb-1 ${bodyText} font-extrabold`}>Each record</h3>
          {offers.length && canOffer ? (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <button type="button" className={btn} onClick={() => setPicked(offers.slice(0, max))}>Choose the first {max} on this page</button>
              <button type="button" className={btn} aria-disabled={!picked.length} onClick={() => setPicked([])}>Clear</button>
              <button type="button" className={primaryBtn} aria-disabled={!picked.length} onClick={() => { if (picked.length) onPromote(); }} data-testid="source-import-promote-open">Promote the chosen records</button>
              <span className={foot}>{picked.length ? '' : 'Choose a record first. '}The Worker takes at most {max} records a request.</span>
            </div>
          ) : null}
          <Table
            caption="What each record would do"
            testId="source-import-promote-records"
            columns={[{ key: 'id', label: 'Record id' }, { key: 'kind', label: 'Kind' }, { key: 'action', label: 'Would' }, { key: 'writes', label: 'Fields it writes' }, { key: 'left', label: 'Left out' }, { key: 'uid', label: 'Profile' }]}
            rows={view.records.map((r) => ({
              key: r.provider_record_id, id: cell(r), kind: r.kind ? words(KIND_LABEL, r.kind) : <Unrecorded reason="No decision has said what this record is">Kind not decided</Unrecorded>,
              action: <span>{codeWord(ACTION_LABEL, r.action)}{r.action === 'refused' ? <small className={`block ${foot}`}>{codeWord(PROMOTION_SENTENCES, r.refusal)}</small> : null}{changed.has(r.provider_record_id) ? <small className={`block ${foot}`}>Changed since its decision</small> : null}</span>,
              writes: wouldWrite(r) || 'None',
              left: leftOut(r).length ? <ul>{leftOut(r).map((t) => <li key={t} className="break-words">{t}</li>)}</ul> : 'None',
              uid: r.action === 'already_promoted' || r.action === 'link' ? <Uid uid={r.uid} /> : r.uid ? <span className={`${mono} break-all`}>{r.uid}</span> : 'None',
            }))}
          />
        </section>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={foot}>{line ?? <Unrecorded reason="The Worker's answer carried no offset or total">Position not recorded</Unrecorded>}. How many statements would be written: <Unrecorded reason="The Worker names each record's statements and sends no total" />.</span>
        <span className="flex gap-2">
          <button type="button" className={btn} aria-disabled={!(view.offset > 0)} onClick={() => { if (view.offset > 0) setOffset(Math.max(0, view.offset - 100)); }}>Previous</button>
          <button type="button" className={btn} aria-disabled={view.next === null} onClick={() => { if (view.next !== null) setOffset(view.next); }}>Next</button>
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the trail */

function Trail({ read, onRetry, onUndo }) {
  const rows = read.state === 'ok' ? trailRows(read.data?.events) : [];
  return (
    <Panel title="Promoted, undone and withdrawn · newest first" testId="source-import-promote-trail">
      {read.state === 'loading' ? <Skeleton words="Reading the trail…" /> : null}
      {read.state === 'unavailable' || read.state === 'answered' ? <Unread what="The trail" claim="This is not a claim that nothing was promoted." onRetry={onRetry} testId="source-import-promote-trail-unavailable" /> : null}
      {read.state === 'ok' && !Array.isArray(read.data?.events) ? <Unrecorded reason="The Worker's answer carried no trail" reasonVisible /> : null}
      {read.state === 'ok' && Array.isArray(read.data?.events) && !rows.length ? <p className={bodyText}>Nothing of this source has been promoted.</p> : null}
      {rows.length ? (
        <Table
          caption="The promotion trail"
          columns={[{ key: 'at', label: 'When' }, { key: 'event', label: 'What' }, { key: 'id', label: 'Record id' }, { key: 'uid', label: 'Profile' }, { key: 'by', label: 'By' }, { key: 'undo', label: 'Take back' }]}
          rows={rows.map((e) => ({
            key: e.id, at: <span className={mono}>{utcStamp(e.at) || 'Not recorded'}</span>,
            event: <span>{codeWord(EVENT_LABEL, e.event)}{e.event === 'promoted' && e.mode ? ` · ${e.mode}` : ''}{e.reason_code ? <small className={`block ${foot}`}>{codeWord(WITHDRAW_LABEL, e.reason_code)}</small> : null}</span>,
            id: e.provider_record_id ? idText(e.provider_record_id) : 'The whole source',
            uid: e.event === 'promoted' && e.standing ? <Uid uid={e.catalogue_uid} /> : e.catalogue_uid ? <span className={`${mono} break-all`}>{e.catalogue_uid}</span> : 'None',
            by: userWord(e.actor_user_id) ?? <Unrecorded />,
            undo: e.standing ? <button type="button" className={btn} aria-label={`Undo ${e.provider_record_id}`} onClick={() => onUndo({ provider_record_id: e.provider_record_id, uid: e.catalogue_uid })}>Undo</button> : <span className={foot}>Nothing standing</span>,
          }))}
        />
      ) : null}
      <p className={`mt-2 ${foot}`}>At most the newest 200 events. A withdrawal hides a list; what was promoted from it can still be undone one record at a time.</p>
    </Panel>
  );
}
