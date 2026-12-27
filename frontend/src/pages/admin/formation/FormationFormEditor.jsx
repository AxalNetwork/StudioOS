import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { adminFormationCatalogueApi } from '../../../lib/api/adminFormationCatalogue.js';
import { formationReviewsApi } from '../../../lib/api/formationReviews.js';
import { StateChip, Unreadable, usePhoneWidth } from '../../../ui';
import { Dialog, ReadState, useRead, useWrite } from '../lab/labParts';
import { dataOf, isFailed } from '../lab/labDesksModel';
import {
  BTN, CARD, Card, Choice, Crumbs, Input, MONO, PageHead, Pill, ReasonField, Rows, SUB, Status,
} from './formationEditorParts';
import {
  FACT_STATUS, FACT_STATUSES, FEE_COLLECTORS, FORMATION_REFUSALS, OFFER_MODE, PACK_PHASES, SIGN_OFF_WORDS, changeLine, countryName,
  dayText, factSaveProblem, feeSaveProblem, formChanges, formContent, minorFrom, minorToText, moneyText, reasonProblem, refusalSentence, signOffs,
} from './formationEditorsModel';

/**
 * D6702 (#6702) — HQI-08, the country and form editor: one form of a draft
 * catalogue version, its facts with their sources and checked dates, its fee
 * lines, its pack items by phase, the changes against the published version,
 * and the templates counsel reviews for its country.
 *
 * Reads `GET …/catalogue/versions/:v` (each row with its `revision`),
 * `…/versions/:v/diff`, `…/sources` and the version's review
 * (`/api/admin/formation/reviews/versions/:v`). Each save is one
 * `PUT …/drafts/:v/:entity` with the row's revision as read and a reason, so a
 * second editor never overwrites silently: a stale revision comes back
 * `revision_conflict` and the sheet says so (HQI-11D Conflict).
 *
 * A fact cannot be saved as Recorded from here without a value, a source and
 * a checked date: the sheet says why and Save stays disabled
 * (`factSaveProblem`), as the Worker refuses `fact_unsourced`. A fee amount
 * likewise needs a source and a day. A version that is not a draft reads the
 * same, with no edit controls.
 *
 * Props: `version` (number), `formKey`.
 */
export default function FormationFormEditor({ version, formKey }) {
  const phone = usePhoneWidth();
  const [tick, setTick] = useState(0);
  const [sheet, setSheet] = useState(null);
  const again = () => setTick((t) => t + 1);
  const read = useRead(`formation-editor:${version}`, tick, () => adminFormationCatalogueApi.version(version));
  const diff = useRead(`formation-editor-diff:${version}`, tick, () => adminFormationCatalogueApi.diff(version));
  const sources = useRead('formation-editor-sources', tick, () => adminFormationCatalogueApi.sources());
  const review = useRead(`formation-editor-review:${version}`, tick, () => formationReviewsApi.version(version));
  const data = dataOf(read);
  const crumbs = [{ label: 'Programs', to: '/admin/programs' }, { label: 'Formation', to: '/admin/formation' }, { label: 'Catalogue', to: '/admin/formation/catalogue' }, { label: `v${version} · ${formKey}` }];
  if (!data && isFailed(read) && read.error?.code === 'version_not_found') {
    return (
      <div className="flex flex-col gap-4" data-testid="formation-editor">
        <Crumbs items={crumbs} />
        <p className={SUB} data-testid="formation-editor-no-version">No catalogue version is numbered {version}.</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex flex-col gap-4" data-testid="formation-editor">
        <Crumbs items={crumbs} />
        <ReadState read={read} what={`Catalogue version ${version}`} claim="This is not a claim that the version is empty." onRetry={again} testId="formation-editor-read" />
      </div>
    );
  }
  const draft = data.version?.status === 'draft';
  const fc = formContent(data.content, formKey);
  if (!fc.form) {
    return (
      <div className="flex flex-col gap-4" data-testid="formation-editor">
        <Crumbs items={crumbs} />
        <p className={SUB} data-testid="formation-editor-no-form">Version {version} has no form with the key {formKey}.</p>
      </div>
    );
  }
  const srcList = dataOf(sources)?.sources || [];
  const srcName = (id) => (id == null ? null : srcList.find((s) => s.id === Number(id))?.title || `Source #${id}`);
  const edit = (entity, row) => setSheet({ entity, row });

  return (
    <div className="flex flex-col gap-4" data-testid="formation-editor">
      <Crumbs items={crumbs} />
      <PageHead
        eye={draft ? `Editing draft v${version} · not published` : `Version ${version} · ${data.version?.status?.replace('_', ' ')} · read only`}
        title={`${countryName(fc.form.country)} · ${fc.form.label}`} testId="formation-editor-head"
        facts={(
          <>
            <span>Offer mode <b>{OFFER_MODE[fc.form.offer_mode] || fc.form.offer_mode}</b></span>
            {fc.form.legacy_gate ? <Pill tone="muted">Legacy gate</Pill> : null}
            <span>Each save is checked against the revision you opened.</span>
          </>
        )}
        actions={<Link to="/admin/formation/catalogue" className={BTN}>Back to the catalogue</Link>}
      />
      {!draft ? <p className={`${SUB} m-0`} data-testid="formation-editor-readonly">Only a draft is edited. A published version never changes; start a draft from the catalogue.</p> : null}
      {isFailed(sources) ? <Unreadable what="The sources" claim="Each source below is shown by its number until they read." onRetry={again} announce="after-action" /> : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Facts facts={fc.facts} draft={draft} phone={phone} srcName={srcName} onEdit={(row) => edit('facts', row)} />
          <Fees fees={fc.fees} draft={draft} phone={phone} srcName={srcName} onEdit={(row) => edit('fees', row)} />
          <Card title="Pack items by phase" testId="formation-editor-pack">
            {fc.pack.length ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {Object.keys(PACK_PHASES).map((ph) => {
                  const items = fc.pack.filter((x) => x.phase === ph);
                  return items.length ? (
                    <li key={ph} className="grid gap-1 lg:grid-cols-[140px_minmax(0,1fr)]">
                      <b className="text-[13px] text-axal-ink dark:text-gray-100">{PACK_PHASES[ph]}</b>
                      <span className="text-[13px] text-axal-ink dark:text-gray-100">{items.map((x) => `${x.title} (${x.acting_party})`).join(' · ')}</span>
                    </li>
                  ) : null;
                })}
              </ul>
            ) : <StateChip kind="not_recorded" label="No pack item" />}
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Changes read={diff} formKey={formKey} onRetry={again} />
          <Templates data={data} formKey={formKey} country={fc.form.country} review={review} onRetry={again} />
        </div>
      </div>
      {sheet?.entity === 'facts' ? <FactSheet version={version} formKey={formKey} row={sheet.row} sources={srcList} onClose={() => setSheet(null)} onChanged={again} /> : null}
      {sheet?.entity === 'fees' ? <FeeSheet version={version} formKey={formKey} row={sheet.row} sources={srcList} onClose={() => setSheet(null)} onChanged={again} /> : null}
    </div>
  );
}

function Facts({ facts, draft, phone, srcName, onEdit }) {
  const cols = [
    { key: 'fact', label: 'Fact' }, { key: 'value', label: 'Value' }, { key: 'state', label: 'State' },
    { key: 'source', label: 'Source' }, { key: 'checked', label: 'Checked by and on' }, { key: 'act', label: '' },
  ];
  const rows = facts.map((x) => ({
    key: x.fact_key, testId: `formation-editor-fact-${x.fact_key}`,
    cells: {
      fact: <span><b>{x.fact_key}</b>{x.blocking ? <small className={`${SUB} block`}>blocks ordering</small> : null}</span>,
      value: x.value != null && x.value !== '' ? x.value : <StateChip kind="not_recorded" />,
      state: <Status map={FACT_STATUS} value={x.status} testId={`formation-editor-fact-state-${x.fact_key}`} />,
      source: srcName(x.source_id) || <StateChip kind="not_recorded" label="No source" />,
      checked: x.checked_on ? <span className={MONO}>{x.checked_by != null ? `Admin #${x.checked_by} · ` : ''}{dayText(x.checked_on)}</span> : <StateChip kind="not_recorded" label="Not checked" />,
      act: draft ? <button type="button" className={BTN} onClick={() => onEdit(x)} data-testid={`formation-editor-fact-edit-${x.fact_key}`}>Edit…</button> : null,
    },
  }));
  return (
    <section className={CARD} data-testid="formation-editor-facts" aria-label="Facts">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-700">
        <h2 className="m-0 text-[15px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">Facts · {facts.length}</h2>
        {draft ? <button type="button" className={BTN} onClick={() => onEdit(null)} data-testid="formation-editor-fact-add">Add a fact…</button> : null}
      </header>
      <Rows cols={cols} rows={rows} phone={phone} caption="Facts" testId="formation-editor-fact-table" empty="This form has no fact yet." />
    </section>
  );
}

function Fees({ fees, draft, phone, srcName, onEdit }) {
  const cols = [{ key: 'line', label: 'Line' }, { key: 'by', label: 'Collected by' }, { key: 'amount', label: 'Amount' }, { key: 'source', label: 'Source' }, { key: 'act', label: '' }];
  const rows = fees.map((x) => ({
    key: x.line_key, testId: `formation-editor-fee-${x.line_key}`,
    cells: {
      line: x.label, by: FEE_COLLECTORS[x.collected_by] || x.collected_by,
      amount: x.amount_cents != null ? <span className={MONO}>{moneyText(x.amount_cents, x.currency)}</span> : <StateChip kind="not_recorded" />,
      source: srcName(x.source_id) ? `${srcName(x.source_id)}${x.checked_on ? ` · ${dayText(x.checked_on)}` : ''}` : <StateChip kind="not_recorded" label="No source" />,
      act: draft ? <button type="button" className={BTN} onClick={() => onEdit(x)} data-testid={`formation-editor-fee-edit-${x.line_key}`}>Edit…</button> : null,
    },
  }));
  return (
    <Card title="Fee lines" testId="formation-editor-fees" flush>
      <Rows cols={cols} rows={rows} phone={phone} caption="Fee lines" testId="formation-editor-fee-table" empty="This form has no fee line." />
    </Card>
  );
}

function Changes({ read, formKey, onRetry }) {
  const list = dataOf(read) ? formChanges(dataOf(read), formKey) : [];
  const from = dataOf(read)?.from;
  return (
    <Card title={dataOf(read) ? `Changes against ${from ? `published v${from.version}` : 'nothing published'} · ${list.length}` : 'Changes'} testId="formation-editor-changes">
      <ReadState read={read} what="The changes" claim="This is not a claim that nothing changed." onRetry={onRetry} testId="formation-editor-changes-read" />
      {dataOf(read) ? (list.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {list.map((c) => {
            const l = changeLine(c);
            return (
              <li key={`${c.entity}:${JSON.stringify(c.key)}`} className="text-[13px] text-axal-ink dark:text-gray-100" data-testid={`formation-editor-change-${l.what}`}>
                <b>{l.what}</b>
                {l.text ? <span className={`${SUB} block`}>{l.text}</span> : l.fields.map((f) => (
                  <span key={f.field} className="block">{f.field} <del className="text-red-700 dark:text-red-300">{f.from}</del> → <ins className="text-emerald-800 no-underline dark:text-emerald-300">{f.to}</ins></span>
                ))}
              </li>
            );
          })}
        </ul>
      ) : <p className={`${SUB} m-0`}>No change to this form.</p>) : null}
    </Card>
  );
}

function Templates({ data, formKey, country, review, onRetry }) {
  const t = (data.form_templates || []).find((x) => x.form_key === formKey)?.templates || [];
  const so = dataOf(review) ? signOffs(dataOf(review)).find((s) => s.country === country) : null;
  return (
    <Card title={`Templates · counsel review for ${countryName(country)}`} testId="formation-editor-templates">
      {t.length ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {t.map((x) => (
            <li key={x.item_key} className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-axal-ink dark:text-gray-100">
              <span className={MONO}>{x.template_key}</span>
              {x.counsel_required ? (x.body_sha256 ? <Pill tone="muted">Counsel required</Pill> : <StateChip kind="not_recorded" label="No template body" />) : <StateChip kind="not_applicable" label="No counsel needed" />}
            </li>
          ))}
        </ul>
      ) : <StateChip kind="not_recorded" label="No template in the pack" />}
      <ReadState read={review} what="The counsel review" claim="This is not a claim that counsel has not signed off." onRetry={onRetry} testId="formation-editor-review-read" />
      {dataOf(review) ? (
        <p className={`${SUB} m-0`} data-testid="formation-editor-signoff">
          {so ? `${countryName(country)}: ${SIGN_OFF_WORDS[so.state]}.` : `${countryName(country)} needs no counsel sign-off in this version as it stands.`} Counsel signs off a country’s rule set and templates together.
        </p>
      ) : null}
    </Card>
  );
}

/**
 * A check covers what it was made on. The Worker records whoever sends the day as the person who checked, so:
 *   - a save that leaves the value (or amount) and the source alone sends no day, and the checker stays;
 *   - once either differs from the stored row, the stored day is taken out of the field. The day of the new check has to
 *     be typed, and the save sends it, so the record never says somebody checked a value they did not see.
 */
const checkedField = (f, row, changed) => (!changed && f.checked_on === (row?.checked_on || '') ? {} : { checked_on: f.checked_on || null });

/** One change of the sheet's fields. `changed(fields)` says whether the checked content differs from the stored row. */
const applyChange = (row, changed) => (k, val) => (x) => {
  const next = { ...x, [k]: val };
  if (k === 'checked_on' || !row?.checked_on || changed(x) === changed(next)) return next;
  if (changed(next)) return next.checked_on === row.checked_on ? { ...next, checked_on: '' } : next;
  return next.checked_on === '' ? { ...next, checked_on: row.checked_on } : next;
};

const NEW_CHECK = (day) => `The check of ${dayText(day)} does not cover this change. Type the day of the new check.`;

const sourcePlaceholder = (sources) => (sources.length ? 'Choose a source…' : 'No source is recorded');

const KEY_RE = /^[a-z0-9_]{1,64}$/;

function FactSheet({ version, formKey, row, sources, onClose, onChanged }) {
  const [f, setF] = useState({
    fact_key: row?.fact_key || '', value: row?.value ?? '', status: row?.status || 'not_recorded',
    source_id: row?.source_id != null ? String(row.source_id) : '', checked_on: row?.checked_on || '', blocking: Boolean(row?.blocking), reason: '',
  });
  const changed = (x) => x.value !== (row?.value ?? '') || x.source_id !== (row?.source_id != null ? String(row.source_id) : '');
  const set = (k) => (val) => setF(applyChange(row, changed)(k, val));
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const recheck = row?.checked_on && changed(f) && !f.checked_on ? NEW_CHECK(row.checked_on) : null;
  const problem = factSaveProblem({ status: f.status, value: f.value, source_id: f.source_id || null, checked_on: f.checked_on || null });
  const ready = KEY_RE.test(f.fact_key) && !problem && !reasonProblem(f.reason);
  const fields = {
    value: f.value === '' ? null : f.value, status: f.status, blocking: f.blocking ? 1 : 0,
    source_id: f.source_id ? Number(f.source_id) : null, ...checkedField(f, row, changed(f)),
  };
  return (
    <Dialog title={row ? `Edit ${row.fact_key}` : 'Add a fact'} sub={`Draft v${version} · ${formKey}`} onClose={onClose} w={w} action="Save change"
      disabled={!ready} testId="formation-editor-fact-sheet"
      onAction={() => w.run(() => adminFormationCatalogueApi.saveRow(version, 'facts', { key: { form_key: formKey, fact_key: f.fact_key }, fields, revision: row?.revision ?? null, reason: f.reason.trim() }))}
      done="The fact is saved in the draft.">
      {row ? null : <Input label="Fact key · lower case and underscores" value={f.fact_key} onChange={set('fact_key')} testId="formation-editor-fact-key" />}
      <Input label="Value" value={f.value} onChange={set('value')} testId="formation-editor-fact-value" />
      <Choice label="State" value={f.status} onChange={set('status')} options={FACT_STATUSES.map((s) => ({ value: s, label: FACT_STATUS[s].label }))} testId="formation-editor-fact-status" />
      <Choice label="Source" value={f.source_id} onChange={set('source_id')} placeholder={sourcePlaceholder(sources)} options={sources.map((s) => ({ value: String(s.id), label: s.title }))} testId="formation-editor-fact-source" />
      <Input label="Checked on" type="date" value={f.checked_on} onChange={set('checked_on')} testId="formation-editor-fact-checked" />
      {recheck ? <p className={`${SUB} m-0`} data-testid="formation-editor-fact-recheck">{recheck}</p> : null}
      <label className="flex min-h-[44px] items-center gap-2 text-[13px] text-axal-ink dark:text-gray-100">
        <input type="checkbox" checked={f.blocking} onChange={(e) => set('blocking')(e.target.checked)} data-testid="formation-editor-fact-blocking" /> Blocks ordering when it is not fresh
      </label>
      {problem ? <p role="alert" className="m-0 rounded-[8px] border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] font-semibold text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300" data-testid="formation-editor-fact-problem">✕ {problem}</p> : null}
      <ReasonField value={f.reason} onChange={set('reason')} testId="formation-editor-fact-reason" />
    </Dialog>
  );
}

function FeeSheet({ version, formKey, row, sources, onClose, onChanged }) {
  const initial = minorToText(row?.amount_cents, row?.currency);
  const [f, setF] = useState({ amount: initial, source_id: row?.source_id != null ? String(row.source_id) : '', checked_on: row?.checked_on || '', reason: '' });
  const changed = (x) => !Object.is(minorFrom(x.amount, row.currency), minorFrom(initial, row.currency)) || x.source_id !== (row?.source_id != null ? String(row.source_id) : '');
  const set = (k) => (val) => setF(applyChange(row, changed)(k, val));
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const recheck = row.checked_on && changed(f) && !f.checked_on ? NEW_CHECK(row.checked_on) : null;
  const minor = minorFrom(f.amount, row.currency);
  const problem = Number.isNaN(minor) ? 'Type the amount as a number, such as 120.00.' : feeSaveProblem({ amount_cents: minor, source_id: f.source_id || null, checked_on: f.checked_on || null });
  const ready = !problem && !reasonProblem(f.reason);
  return (
    <Dialog title={`Edit ${row.label}`} sub={`Draft v${version} · ${formKey} · ${row.currency}`} onClose={onClose} w={w} action="Save change" disabled={!ready} testId="formation-editor-fee-sheet"
      onAction={() => w.run(() => adminFormationCatalogueApi.saveRow(version, 'fees', {
        key: { form_key: formKey, line_key: row.line_key },
        fields: { amount_cents: minor, source_id: f.source_id ? Number(f.source_id) : null, ...checkedField(f, row, changed(f)) },
        revision: row.revision, reason: f.reason.trim(),
      }))}
      done="The fee line is saved in the draft.">
      <Input label={`Amount · ${row.currency} · empty when not recorded`} inputMode="decimal" value={f.amount} onChange={set('amount')} testId="formation-editor-fee-amount" />
      <Choice label="Source" value={f.source_id} onChange={set('source_id')} placeholder={sourcePlaceholder(sources)} options={sources.map((s) => ({ value: String(s.id), label: s.title }))} testId="formation-editor-fee-source" />
      <Input label="Checked on" type="date" value={f.checked_on} onChange={set('checked_on')} testId="formation-editor-fee-checked" />
      {recheck ? <p className={`${SUB} m-0`} data-testid="formation-editor-fee-recheck">{recheck}</p> : null}
      {problem ? <p role="alert" className="m-0 text-[12.5px] font-semibold text-red-700 dark:text-red-300" data-testid="formation-editor-fee-problem">✕ {problem}</p> : null}
      <ReasonField value={f.reason} onChange={set('reason')} testId="formation-editor-fee-reason" />
    </Dialog>
  );
}
