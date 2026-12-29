import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { adminFormationCatalogueApi } from '../../../lib/api/adminFormationCatalogue.js';
import { formationCatalogueApi } from '../../../lib/api/formationCatalogue.js';
import { StateChip, Unreadable, usePhoneWidth } from '../../../ui';
import { Dialog, ReadState, useRead, useWrite } from '../lab/labParts';
import { dataOf, isFailed, isLoading } from '../lab/labDesksModel';
import {
  BTN, BTN_P, Blocked, CARD, Card, Choice, Input, Lock, MONO, PageHead, Pill, ReasonField, Rows, SUB, Status,
} from './formationEditorParts';
import {
  AVAILABILITY, FORMATION_REFUSALS, OFFER_MODE, RESTRICTED_KINDS, attentionRows, catalogueFoot, catalogueRows, countryName, dayText,
  gatesKnown, isSuperAdmin, reasonProblem, refusalSentence, versionBar,
} from './formationEditorsModel';

/**
 * D6702 (#6702) — HQI-07, Formation › Catalogue: the version bar (the
 * published current version and the open draft), every form with its
 * founder-facing availability and what is known of its order gates, the
 * facts due for review, the restricted places, and Pause a form.
 *
 * Reads, each alone so one failure never blanks the rest:
 *   GET /api/admin/formation/catalogue/versions            the bar
 *   GET /api/admin/formation/catalogue/versions/:v         the forms (the open draft's, else the current one's)
 *   GET /api/formation/catalogue                           availability, as the founder reads it (published)
 *   GET /api/admin/formation/catalogue/versions/:v/attention   Review due
 *   GET /api/admin/formation/catalogue/restricted          Restricted places
 *
 * Pausing and resuming a form (D6693) and changing a restricted place (D6699)
 * are the Super Admin's: an admin without that right reads the same page with
 * those controls disabled and the reason beside them (HQI-11C). Opening or
 * starting a draft is any HQ author's. The Worker does not return each gate's
 * pass or fail to HQ yet, so the gates cell says what the founder read
 * implies (`gatesKnown`); the PR lists it as a departure.
 *
 * Props: `viewer`. A form links to
 * `/admin/formation/catalogue/:version/:formKey` (FormationFormEditor) and the
 * bar to `/admin/formation/rules` (FormationRules).
 */
export default function FormationCatalogue({ viewer }) {
  const phone = usePhoneWidth();
  const sa = isSuperAdmin(viewer);
  const [tick, setTick] = useState(0);
  const [sheet, setSheet] = useState(null);
  const again = () => setTick((t) => t + 1);
  const versions = useRead('formation-catalogue-versions', tick, () => adminFormationCatalogueApi.versions());
  const bar = versionBar(dataOf(versions)?.versions || []);
  const shown = bar.open?.version ?? bar.current?.version ?? null;
  const content = useRead(`formation-catalogue-content:${shown}`, tick, () => (shown ? adminFormationCatalogueApi.version(shown) : null));
  const published = useRead('formation-catalogue-published', tick, () => formationCatalogueApi.get());
  const attention = useRead(`formation-catalogue-attention:${shown}`, tick, () => (shown ? adminFormationCatalogueApi.attention(shown) : null));
  const places = useRead('formation-catalogue-restricted', tick, () => adminFormationCatalogueApi.restrictedPlaces());

  const openDraft = bar.open
    ? <Link to="/admin/formation/rules" className={BTN_P} data-testid="formation-catalogue-open-draft">Draft v{bar.open.version} · review and submit</Link>
    : <button type="button" className={BTN_P} onClick={() => setSheet({ kind: 'draft' })} disabled={!bar.current} data-testid="formation-catalogue-start-draft">Start a draft</button>;

  return (
    <div className="flex flex-col gap-4" data-testid="formation-catalogue">
      <PageHead eye="Formation" title="Catalogue" testId="formation-catalogue-head"
        actions={<>{sa ? null : <Lock testId="formation-catalogue-readonly">Read only · pausing a form and restricted places are Super Admin only</Lock>}{openDraft}</>} />
      <VersionBar read={versions} bar={bar} onRetry={again} />
      <section className={CARD} aria-label="Forms">
        <ReadState read={content} what="The catalogue’s forms" claim="This is not a claim that the catalogue has no form." onRetry={again} testId="formation-catalogue-forms-read" />
        {isFailed(published) ? <div className="px-4 pt-3"><Unreadable what="The founder-facing availability" claim="Each form’s state below is unknown, not withdrawn." onRetry={again} announce="after-action" /></div> : null}
        {dataOf(content) ? (
          <FormsTable content={dataOf(content)} published={dataOf(published)} reading={isLoading(published)} phone={phone} sa={sa}
            onPause={(row, paused) => setSheet({ kind: 'pause', row, paused })} />
        ) : null}
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <ReviewDue read={attention} onRetry={again} />
        <Restricted read={places} sa={sa} phone={phone} onRetry={again} onAdd={() => setSheet({ kind: 'place' })} onRemove={(place) => setSheet({ kind: 'unplace', place })} />
      </div>
      {sheet?.kind === 'pause' ? <PauseSheet row={sheet.row} paused={sheet.paused} onClose={() => setSheet(null)} onChanged={again} /> : null}
      {sheet?.kind === 'draft' ? <DraftSheet from={bar.current} onClose={() => setSheet(null)} onChanged={again} /> : null}
      {sheet?.kind === 'place' ? <PlaceSheet onClose={() => setSheet(null)} onChanged={again} /> : null}
      {sheet?.kind === 'unplace' ? <UnplaceSheet place={sheet.place} onClose={() => setSheet(null)} onChanged={again} /> : null}
    </div>
  );
}

const VERSION_STATUS = { draft: 'Draft', in_review: 'In review', published: 'Published', retired: 'Retired' };

function VersionBar({ read, bar, onRetry }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-axal-hairline bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-900" data-testid="formation-catalogue-bar">
      <ReadState read={read} what="The catalogue versions" claim="This is not a claim that no version is published." onRetry={onRetry} testId="formation-catalogue-bar-read" />
      {dataOf(read) ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {bar.current
            ? <><Pill tone="green" glyph="✓" testId="formation-catalogue-published">Published v{bar.current.version}</Pill><span className={`${SUB} font-mono`}>{dayText(bar.current.published_at) || 'publication day not recorded'}{bar.current.published_by != null ? ` · by Admin #${bar.current.published_by}` : ''}</span></>
            : <StateChip kind="not_recorded" label="No version is published" data-testid="formation-catalogue-published" />}
          {bar.open
            ? <><Pill tone="violet" glyph="◇" testId="formation-catalogue-draft">{VERSION_STATUS[bar.open.status]} v{bar.open.version}</Pill><span className={SUB}>{bar.open.created_by != null ? `started by Admin #${bar.open.created_by}` : ''}</span></>
            : <span className={SUB} data-testid="formation-catalogue-draft">No draft is open</span>}
        </div>
      ) : null}
      <Link to="/admin/formation/rules" className="text-[12.5px] font-bold text-axal-violet hover:underline dark:text-violet-300">Review and publish are on Rules</Link>
    </div>
  );
}

function FormsTable({ content, published, reading, phone, sa, onPause }) {
  const v = content.version?.version;
  const draft = content.version?.status === 'draft';
  const rows = catalogueRows(content.content, published);
  const cols = [{ key: 'country', label: 'Country' }, { key: 'form', label: 'Form' }, { key: 'state', label: 'State' }, { key: 'gates', label: 'Order gates' }, { key: 'act', label: '' }];
  const list = rows.map((r) => {
    const g = gatesKnown(r);
    const pausable = r.offer_mode === 'orderable' || r.legacy;
    return {
      key: r.key, testId: `formation-catalogue-row-${r.key}`,
      cells: {
        country: phone ? `${countryName(r.country)} · ${r.label}` : countryName(r.country),
        form: phone ? null : <span><b>{r.label}</b><small className={`${SUB} block font-mono`}>{r.key}{r.availability || !r.availability_read ? '' : ` · in v${v} only`}</small></span>,
        state: r.availability
          ? <Status map={AVAILABILITY} value={r.availability} testId={`formation-catalogue-state-${r.key}`} />
          : !r.availability_read
            ? (reading ? <span className={SUB} data-testid={`formation-catalogue-state-${r.key}`}>Reading…</span> : <StateChip kind="unavailable" label="Unavailable" data-testid={`formation-catalogue-state-${r.key}`} />)
            : <StateChip kind="not_applicable" label={`Not published · ${OFFER_MODE[r.offer_mode] || r.offer_mode} in v${v}`} data-testid={`formation-catalogue-state-${r.key}`} />,
        gates: (
          <span className="inline-flex flex-wrap items-center gap-1.5" data-testid={`formation-catalogue-gates-${r.key}`}>
            {g.kind === 'legacy' ? <Pill tone="muted">Legacy gate</Pill> : null}
            {g.kind === 'all' ? <Pill tone="green" glyph="✓">{g.text}</Pill> : <span className={SUB}>{g.kind === 'legacy' ? 'price only' : g.text}</span>}
          </span>
        ),
        act: (
          <span className="flex flex-wrap gap-1.5">
            {draft ? <Link to={`/admin/formation/catalogue/${v}/${encodeURIComponent(r.key)}`} className={BTN} data-testid={`formation-catalogue-edit-${r.key}`}>Edit</Link> : null}
            {pausable ? (sa
              ? <>
                  <button type="button" className={BTN} onClick={() => onPause(r, true)} data-testid={`formation-catalogue-pause-${r.key}`}>Pause…</button>
                  <button type="button" className={BTN} onClick={() => onPause(r, false)} data-testid={`formation-catalogue-resume-${r.key}`}>Resume…</button>
                </>
              : <Blocked label="Pause…" reason="Super Admin only" testId={`formation-catalogue-pause-${r.key}`} />) : null}
          </span>
        ),
      },
    };
  });
  const cs = phone ? cols.filter((c) => c.key !== 'form') : cols;
  return (
    <>
      <Rows cols={cs} rows={list} phone={phone} caption={`Forms in version ${v}`} testId="formation-catalogue-table" empty={`Version ${v} has no form.`} />
      <footer className="border-t border-axal-hairline px-4 py-2.5 dark:border-gray-700">
        <span className={SUB} data-testid="formation-catalogue-foot">{catalogueFoot(rows)} · showing version {v}{draft ? ' (draft)' : ''} · whether a form is paused is not returned to HQ on this read</span>
      </footer>
      {phone ? <p className={`${SUB} px-4 pb-3`}>Editing, publishing and pausing are easier on the desktop.</p> : null}
    </>
  );
}

function ReviewDue({ read, onRetry }) {
  const rows = dataOf(read) ? attentionRows(dataOf(read)) : [];
  return (
    <Card title={dataOf(read) ? `Review due · ${rows.length}` : 'Review due'} testId="formation-catalogue-review-due">
      <ReadState read={read} what="The facts due for review" claim="This is not a claim that every fact is fresh." onRetry={onRetry} testId="formation-catalogue-review-read" />
      {dataOf(read) ? (rows.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((x) => (
            <li key={`${x.form_key}:${x.fact_key}`} className="flex flex-wrap items-center justify-between gap-2" data-testid={`formation-catalogue-due-${x.form_key}-${x.fact_key}`}>
              <span><b className="text-[13px] text-axal-ink dark:text-gray-100">{x.form_key} · {x.fact_key}</b><small className={`${SUB} block`}>{x.checked_on ? `checked ${dayText(x.checked_on)}` : 'no checked date'}{x.blocking ? ' · blocks ordering' : ''}</small></span>
              {x.why === 'disputed' ? <Pill tone="amber" glyph="▲">Disputed</Pill> : <StateChip kind="stale" label={x.label} />}
            </li>
          ))}
        </ul>
      ) : <p className={`${SUB} m-0`} data-testid="formation-catalogue-due-none">No fact is disputed or older than {Math.round(Number(dataOf(read).max_age_days || 183) / 30.5)} months · a measured none.</p>) : null}
      <p className={`${SUB} m-0`}>A fact is due after six months or when it is disputed.</p>
    </Card>
  );
}

function Restricted({ read, sa, phone, onRetry, onAdd, onRemove }) {
  const list = dataOf(read)?.places || [];
  const cols = [{ key: 'place', label: 'Place' }, { key: 'kind', label: 'Kind' }, { key: 'source', label: 'Source' }, { key: 'checked', label: 'Checked' }, { key: 'act', label: '' }];
  return (
    <Card title={dataOf(read) ? `Restricted places · ${list.length}` : 'Restricted places'} testId="formation-catalogue-restricted" flush
      right={sa ? <button type="button" className={BTN} onClick={onAdd} data-testid="formation-catalogue-restricted-add">Add · Super Admin</button> : <Lock testId="formation-catalogue-restricted-lock">Super Admin edits</Lock>}>
      <div className="px-4 pt-3"><ReadState read={read} what="The restricted places" claim="This is not a claim that no place is restricted." onRetry={onRetry} testId="formation-catalogue-restricted-read" /></div>
      {dataOf(read) ? (
        <Rows cols={cols} phone={phone} caption="Restricted places" testId="formation-catalogue-restricted-table" empty="No place is restricted."
          rows={list.map((x) => ({
            key: String(x.id), testId: `formation-catalogue-place-${x.id}`,
            cells: {
              place: <span className={MONO}>{x.place}</span>, kind: RESTRICTED_KINDS[x.kind] || x.kind, source: x.source?.title,
              checked: <span className={MONO}>{dayText(x.checked_on)}</span>,
              act: sa ? <button type="button" className={BTN} onClick={() => onRemove(x)} data-testid={`formation-catalogue-place-remove-${x.id}`}>Remove…</button> : null,
            },
          }))} />
      ) : null}
      <p className={`${SUB} m-0 px-4 py-3`}>Checked before options, at payment, at the partner offer and before submission.</p>
    </Card>
  );
}

function PauseSheet({ row, paused, onClose, onChanged }) {
  const [reason, setReason] = useState('');
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const problem = reasonProblem(reason, 10);
  return (
    <Dialog title={paused ? 'Pause this form now?' : 'Resume this form now?'} sub={`${countryName(row.country)} · ${row.label}`} onClose={onClose} w={w}
      action={paused ? 'Pause now' : 'Resume now'} disabled={Boolean(problem)} testId="formation-catalogue-pause-sheet"
      onAction={() => w.run(() => (paused ? formationCatalogueApi.pause(row.key, reason.trim()) : formationCatalogueApi.resume(row.key, reason.trim())))}
      done={paused ? `${row.label} is paused. Founders on the order page see it is paused; open cases continue as they are.` : `${row.label} is orderable again if every other gate passes.`}>
      <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100">{paused ? 'New orders stop at once. Open cases continue as they are.' : 'New orders resume on the next read, if every other gate passes.'}</p>
      <ReasonField value={reason} onChange={setReason} testId="formation-catalogue-pause-reason" placeholder="At least 10 characters." />
      <p className={`${SUB} m-0`}>An instant action: no draft, no second person. Your authenticator code is asked for when you confirm.</p>
    </Dialog>
  );
}

function DraftSheet({ from, onClose, onChanged }) {
  const [reason, setReason] = useState('');
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  return (
    <Dialog title="Start a draft" sub={from ? `Copied from published v${from.version}` : undefined} onClose={onClose} w={w} action="Start the draft"
      disabled={Boolean(reasonProblem(reason))} testId="formation-catalogue-draft-sheet"
      onAction={() => w.run(() => adminFormationCatalogueApi.createDraft(reason.trim()))}
      done={w.reply?.version ? `Draft v${w.reply.version} is open. Edit a form from the table.` : null}>
      <p className={`${SUB} m-0`}>One draft is open at a time. A published version never changes.</p>
      <ReasonField value={reason} onChange={setReason} testId="formation-catalogue-draft-reason" />
    </Dialog>
  );
}

function PlaceSheet({ onClose, onChanged }) {
  const [f, setF] = useState({ place: '', kind: '', source_id: '', checked_on: '', reason: '' });
  const set = (k) => (val) => setF((x) => ({ ...x, [k]: k === 'place' ? val.toUpperCase() : val }));
  const sources = useRead('formation-catalogue-sources', 0, () => adminFormationCatalogueApi.sources());
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const ready = /^[A-Z]{2}(-[A-Z0-9]{1,9})?$/.test(f.place) && f.kind && f.source_id && f.checked_on && !reasonProblem(f.reason);
  return (
    <Dialog title="Add a restricted place" onClose={onClose} w={w} action="Add the place" disabled={!ready} testId="formation-catalogue-place-sheet"
      onAction={() => w.run(() => adminFormationCatalogueApi.addRestrictedPlace({ place: f.place, kind: f.kind, source_id: Number(f.source_id), checked_on: f.checked_on, reason: f.reason.trim() }))}
      done={`${f.place} is restricted. It shows on the next read.`}>
      <Input label="Place · a country code, or a code and a region" value={f.place} onChange={set('place')} maxLength={12} testId="formation-catalogue-place-code" />
      <Choice label="Kind" value={f.kind} onChange={set('kind')} options={Object.entries(RESTRICTED_KINDS).map(([value, label]) => ({ value, label }))} testId="formation-catalogue-place-kind" />
      {isFailed(sources) ? <Unreadable what="The sources" claim="This is not a claim that no source is recorded." />
        : <Choice label="Source" value={f.source_id} onChange={set('source_id')} testId="formation-catalogue-place-source"
            options={(dataOf(sources)?.sources || []).map((s) => ({ value: String(s.id), label: s.title }))} />}
      <Input label="Checked on" type="date" value={f.checked_on} onChange={set('checked_on')} testId="formation-catalogue-place-checked" />
      <ReasonField value={f.reason} onChange={set('reason')} testId="formation-catalogue-place-reason" />
    </Dialog>
  );
}

function UnplaceSheet({ place, onClose, onChanged }) {
  const [reason, setReason] = useState('');
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  return (
    <Dialog title={`Remove ${place.place} from the restricted places?`} onClose={onClose} w={w} tone="danger" action="Remove"
      disabled={Boolean(reasonProblem(reason))} testId="formation-catalogue-unplace-sheet"
      onAction={() => w.run(() => adminFormationCatalogueApi.removeRestrictedPlace(place.id, reason.trim()))} done={`${place.place} is no longer restricted.`}>
      <ReasonField value={reason} onChange={setReason} testId="formation-catalogue-unplace-reason" />
    </Dialog>
  );
}
