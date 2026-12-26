import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { adminFormationCasesApi } from '../../../lib/api/adminFormationCases.js';
import { DataState, StateChip } from '../../../ui';
import { Pill, Select, useRead } from '../lab/labParts';
import { dataOf, isFailed, isLoading } from '../lab/labDesksModel';
import { CaseName, CaseNames } from './formationConsoleParts';
import FormationShell, { FormationRefused, useBranchRefusal } from './FormationShell';
import { BTN, CARD, H2, MONO, SUB } from './formationEditorParts';
import { FILING_KINDS, boardColumns, filingAge, filterChoices, isRefused, words } from './formationConsoleModel';
import { dayText } from './formationEditorsModel';

/**
 * D6701 (#6701) — HQI-04, Programs › Formation › Filings: every filing by its
 * state (`GET /api/admin/formation/filings`, D6697). The read is whole, so the
 * kind and authority filters run here and each column counts what it draws.
 * Nothing is fetched from a registry: a person recorded every state.
 */
export default function FormationFilings() {
  return useBranchRefusal() ? <FormationRefused branch /> : <Board />;
}

function Board() {
  const [tick, setTick] = useState(0);
  const [kind, setKind] = useState('');
  const [authority, setAuthority] = useState('');
  const again = () => setTick((t) => t + 1);
  const read = useRead('formation-filings', tick, () => adminFormationCasesApi.filings());
  if (isRefused(read)) return <FormationRefused />;
  const reply = dataOf(read);
  const all = Object.values(reply?.by_state || {}).flatMap((l) => (Array.isArray(l) ? l : []));
  const withdrawn = reply?.by_state?.withdrawn;
  return (
    <FormationShell filings={read}>
      <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2">
        <Select label="Kind" value={kind} onChange={setKind} testId="formation-filings-kind"
          options={[{ value: '', label: 'Kind: any' }, ...filterChoices(all.map((f) => f.kind), kind).map((k) => ({ value: k, label: FILING_KINDS[k] || words(k) }))]} />
        <Select label="Authority" value={authority} onChange={setAuthority} testId="formation-filings-authority"
          options={[{ value: '', label: 'Authority: any' }, ...filterChoices(all.map((f) => f.authority_name), authority).map((a) => ({ value: a, label: a }))]} />
        <span className={SUB}>Open filings: all. Accepted and Rejected: last 30 days.</span>
      </div>
      {isLoading(read) ? <div className={`${CARD} p-4`} data-testid="formation-filings-loading"><DataState size="block" state="loading" /></div> : null}
      {isFailed(read) ? (
        <div className={`${CARD} p-4`} data-testid="formation-filings-unavailable">
          <DataState size="block" state="unavailable" what="The filings" claim="This is not a claim that nothing is filed." onRetry={again} retryLabel="Try again" />
        </div>
      ) : null}
      {reply ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5" data-testid="formation-board">
          {boardColumns(reply, { kind, authority }).map((c) => <Column key={c.key} c={c} filtered={Boolean(kind || authority)} unreadable={reply.names_unreadable} onRetry={again} />)}
        </div>
      ) : null}
      <p className={SUB} data-testid="formation-filings-foot">
        Days are counted from the submitted date recorded on the filing. No registry status is fetched: every event is recorded by a named person.
        {Array.isArray(withdrawn) ? ` ${withdrawn.length} withdrawn ${withdrawn.length === 1 ? 'filing is' : 'filings are'} not on the board.` : ''}
      </p>
    </FormationShell>
  );
}

function Column({ c, filtered, unreadable, onRetry }) {
  return (
    <section aria-label={c.label} className={`${CARD} flex min-w-0 flex-col gap-2 p-3`} data-testid={`formation-column-${c.key}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-1">
        <h2 className={H2}>{c.label}</h2>
        {c.rows ? <span className={MONO} data-testid={`formation-column-${c.key}-count`}>{c.rows.length}</span> : null}
      </header>
      {!c.rows ? <DataState state="unavailable" what={c.label} claim="This is not a claim that it is empty." onRetry={onRetry} retryLabel="Try again" /> : null}
      {c.rows?.map((f) => <Filing key={f.uid} f={f} unreadable={unreadable} />)}
      {c.rows && !c.rows.length ? <p className={SUB}>{filtered ? 'None with these filters' : c.empty} · a measured 0</p> : null}
      {c.older ? <p className={SUB}>{c.older} decided more than 30 days ago</p> : null}
    </section>
  );
}

function Filing({ f, unreadable }) {
  const age = filingAge(f);
  return (
    <article className="flex min-w-0 flex-col gap-1 rounded-[10px] border border-axal-hairline p-2.5 dark:border-gray-700" data-testid={`formation-filing-${f.uid}`}>
      <span className="text-[13px] text-axal-ink dark:text-gray-100"><CaseNames row={f} unreadable={unreadable} testId={`formation-filing-${f.uid}-names`} /></span>
      <span className="text-[13px] font-bold text-axal-ink dark:text-gray-100">{FILING_KINDS[f.kind] || words(f.kind)}{Number(f.attempt) > 1 ? ` · attempt ${f.attempt}` : ''}</span>
      <span className={SUB}>{f.authority_name || 'Authority not recorded'}</span>
      {f.legacy ? null : <span className={SUB}>{f.partner_id == null ? 'No partner yet' : <CaseName row={f} kind="partner" unreadable={unreadable} />}</span>}
      {f.legacy ? <span><Pill>Legacy order</Pill></span> : null}
      <span className="text-[12.5px] text-axal-ink dark:text-gray-100">{age || <StateChip kind="not_recorded" label="Submitted date not recorded" />}</span>
      {f.decided_on ? <span className={SUB}>Decided {dayText(f.decided_on)}</span> : null}
      <span className={SUB}>Reference {f.reference ? <span className={MONO}>{f.reference}</span> : 'not recorded'}</span>
      <Link to={`/admin/formation/cases/${encodeURIComponent(f.case_uid)}`} aria-label={`Open case ${f.case_uid}`} className={BTN}>Open case</Link>
    </article>
  );
}
