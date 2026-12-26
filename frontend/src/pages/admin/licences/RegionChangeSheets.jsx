/**
 * D10092 part 2 (#10092) — the Edit and Retire sheets for a named region (boards RGE02 to RGE06), opened from a row
 * of the Named regions picker, and the phone's read-only card of the regions an exclusivity names (RGE08).
 *
 * `regionChangeModel.js` holds the rules. A change is sent once, with the version of the region on screen. A `409`
 * writes nothing: the sheet sets the change against the region as it is now, and Reapply is pressed, never automatic.
 * When nobody can say whether a change was saved, the sheet says so and reads the region again before another try.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Sheet } from '../../../ui';
import { LicenceField } from './LicenceLifecycleSheets';
import { ReasonField, WriteBar, badBox, fieldInput, ghostBtn, infoBox, primaryBtn, reasonOk, useLiveRegion, utcMinute, warnBox } from './PricingImportSheet';
import { tdClass, thClass } from './PricingShell';
import { FIELD_LABELS, KIND_LABELS, NOT_RECORDED, conflictRows, editBody, editForm, fieldText, offerReapply, rebaseForm, regionDay, regionRecorder, retiredParent, sendRegionChange, settle } from './regionChangeModel';

const caption = 'text-xs text-gray-600 dark:text-gray-400';
const danger = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-rose-700 px-3.5 text-[13px] font-bold text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50';
const NEEDS_REASON = 'Give a reason. It is recorded in the audit log.';
const LENGTH = 'Say why, in 3 to 500 characters.';
const FIELD_ORDER = ['name', 'kind', 'countries', 'parent_region_id', 'reason'];
const RETIRING = (id) => [
  'It can no longer be chosen in an exclusivity’s regions, or as another region’s parent.',
  `Licences whose exclusivity already names ${id} keep it as it is.`,
  'The picker shows it only where it is already chosen, marked Retired.',
  'Nothing on this screen brings a retired region back.',
];

const recorded = (region) => `${regionRecorder(region).by} · ${regionDay(region?.created_at) || NOT_RECORDED}`;
const sentence = (names) => names.map((n) => n.toLowerCase()).join(names.length === 2 ? ' and ' : ', ');

/**
 * `onClose(latest, unsettled)`: `latest` is a newer record of this region, if one was read; `unsettled` is a change
 * the sheet closed on before the region was read again. `onRead(regions)` hands over the regions it read.
 */
export function RegionChangeSheet({ api, action, region, regions, onClose, onDone, onRead }) {
  const id = useId();
  const retire = action === 'retire';
  const titleRef = useRef(null);
  const alertRef = useRef(null);
  const inFlight = useRef(false);
  const [base, setBase] = useState(region); // the version on screen, and the one every change names
  const [form, setForm] = useState(() => editForm(region));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null); // 'save' | 'read'
  const [conflict, setConflict] = useState(null);
  const [problem, setProblem] = useState(null);
  const [live, announce] = useLiveRegion('region-change-live');
  const named = `${region.id} ${region.name}`;
  const set = (field) => (event) => setForm((old) => ({ ...old, [field]: event.target.value }));

  useEffect(() => { const first = FIELD_ORDER.find((field) => errors[field]); if (first) document.getElementById(`${id}-${first}`)?.focus(); }, [errors, id]);
  useEffect(() => { if (conflict || problem) alertRef.current?.focus?.(); }, [conflict, problem]);

  const take = (answer, sent) => {
    if (answer.state === 'saved') { onDone({ action: sent.action, region: answer.region, readBack: answer.readBack, at: utcMinute() }); return; }
    if (answer.state === 'invalid') { setConflict(null); setErrors(answer.fields); return; }
    if (answer.state === 'conflict' && answer.current) { setProblem(null); setConflict(answer); return; }
    if (answer.state === 'conflict') { setConflict(null); setProblem({ kind: 'reread', text: answer.message, pending: answer.pending }); return; }
    setConflict(null);
    if (answer.unknown) setProblem({ kind: 'unknown', text: 'The result is unavailable. Read the region again before trying again.', pending: answer.pending, unknown: true });
    else if (answer.code === 'region_fingerprint_required') setProblem({ kind: 'reread', text: answer.message, pending: answer.pending });
    else setProblem({ kind: answer.state, text: `${answer.message} Nothing was saved. Your entries are kept.` });
  };

  async function send(change) {
    if (inFlight.current) return;
    inFlight.current = true;
    setErrors({}); setProblem(null); setBusy('save');
    announce('Saving the region.');
    try { take(await sendRegionChange(api, change), change); } finally { inFlight.current = false; setBusy(null); announce(''); }
  }

  function submit(event) {
    event.preventDefault();
    if (inFlight.current || conflict || problem?.pending) return;
    const reason = form.reason.trim();
    const short = !reason ? NEEDS_REASON : !reasonOk(reason) ? LENGTH : null;
    if (retire) {
      if (short) { setErrors({ reason: short }); return; }
      send({ action, region: base, body: { reason } });
      return;
    }
    const built = editBody(base, form);
    const parent = retiredParent(base, form, regions);
    const found = { ...(built.errors || {}), ...(parent ? { parent_region_id: parent } : {}), ...(short ? { reason: short } : {}) };
    if (Object.keys(found).length) { setErrors(found); return; }
    send({ action, region: base, body: built.body });
  }

  async function reread() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy('read');
    const { pending, unknown } = problem;
    try {
      const { regions: latest } = await api.regions();
      const now = settle(base, pending, latest);
      onRead?.(latest);
      if (!now) setProblem({ kind: 'reread', text: `${region.id} is not in the named regions. Go back and read them again.`, pending, unknown });
      else if (now.state === 'recorded') onDone({ action, region: now.region, readBack: true, found: true });
      else if (now.state === 'conflict') { setProblem(null); setConflict(now); }
      else {
        setBase(now.region);
        const parent = retire ? null : retiredParent(now.region, form, latest);
        setErrors(parent ? { parent_region_id: parent } : {});
        setProblem({ kind: 'unchanged', text: `The region is as you opened it. Nothing was saved. ${parent ? `${parent} Your other entries` : 'Your entries'} are kept.` });
      }
    } catch {
      setProblem({ kind: 'reread', text: unknown ? 'The named regions could not be read, so the result is still unknown.' : 'The named regions could not be read. Nothing was saved.', pending, unknown });
    } finally { inFlight.current = false; setBusy(null); }
  }

  const discard = () => {
    if (inFlight.current) return;
    const { pending, unknown = false } = problem || {};
    onClose(conflict?.current || (base === region ? null : base), pending ? { region: base, pending, unknown } : null);
  };
  const offer = conflict ? offerReapply(conflict) : null;
  const reapplyNow = () => { setBase(offer.change.region); setForm(rebaseForm(offer.change.region, offer.change.body)); send(offer.change); };
  const blocked = Boolean(busy || problem?.pending);
  const sends = retire ? [] : Object.keys(editBody(base, { ...form, reason: 'x' }).body || {}).filter((field) => field !== 'reason').map((field) => FIELD_LABELS[field]);
  const footer = conflict ? (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={`${ghostBtn} min-h-11`} onClick={discard} disabled={Boolean(busy)}>Discard my change</button>
      {offer.change && <button type="button" className={retire ? danger : `${primaryBtn} min-h-11`} onClick={reapplyNow} disabled={Boolean(busy)}>{busy ? 'Saving…' : 'Reapply my change'}</button>}
    </div>
  ) : (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {!retire && <p className={`${caption} mr-auto`} data-testid="region-sends">{sends.length ? `Sends only the ${sentence(sends)}, with the version you read.` : 'Nothing changed yet.'}</p>}
      <button type="button" className={`${ghostBtn} min-h-11`} onClick={discard} disabled={Boolean(busy)}>Cancel</button>
      <button type="submit" form={`${id}-form`} className={retire ? danger : `${primaryBtn} min-h-11`} disabled={blocked}>{busy === 'save' ? 'Saving…' : retire ? 'Retire region' : 'Save changes'}</button>
    </div>
  );

  return (
    <Sheet alert={retire} describedBy={retire && !conflict ? `${id}-what` : undefined} width={640} initialFocus={titleRef} onClose={discard} testId={`region-${action}-sheet`}
      eyebrow="Consequential action · named region" footer={footer}
      title={<span ref={titleRef} tabIndex={-1} className="outline-none">{retire ? `Retire ${named}?` : `Edit ${named}`}</span>}>
      <div className="flex flex-col gap-4 px-5 py-4">
        {live}
        {conflict ? <Conflict id={id} alertRef={alertRef} region={base} conflict={conflict} offer={offer} retire={retire} />
          : <>
            {problem && <div ref={alertRef} tabIndex={-1} role="alert" className={`${problem.kind === 'unknown' || problem.kind === 'unchanged' ? warnBox : badBox} flex flex-col items-start gap-2 outline-none`} data-testid="region-problem" data-kind={problem.kind}>
              <p>{problem.kind === 'unknown' && <strong>? Result unknown · </strong>}{problem.text}</p>
              {problem.pending && <button type="button" className={`${ghostBtn} min-h-11`} onClick={reread} disabled={Boolean(busy)}>{busy === 'read' ? 'Reading…' : 'Read the region again'}</button>}
            </div>}
            <form id={`${id}-form`} onSubmit={submit} className="flex flex-col gap-4" noValidate>
              <WriteBar what={retire ? 'retire a named region' : 'change a named region'} />
              {retire ? <RetireFacts id={id} region={base} /> : <EditFields id={id} region={base} regions={regions} form={form} set={set} errors={errors} disabled={blocked} />}
              {errors.form && <p role="alert" className="text-xs font-semibold text-rose-700 dark:text-rose-300">{errors.form}</p>}
              <ReasonField id={`${id}-reason`} value={form.reason} onChange={(reason) => setForm((old) => ({ ...old, reason }))} error={errors.reason} disabled={blocked} />
              {retire && <p className={caption}>Sends the version of the region you read; if it changed meanwhile, nothing is retired.</p>}
            </form>
          </>}
      </div>
    </Sheet>
  );
}

function EditFields({ id, region, regions, form, set, errors, disabled }) {
  const parents = regions.filter((item) => item.id !== region.id && (!item.retired_at || item.id === region.parent_region_id || item.id === form.parent_region_id));
  const unlisted = region.parent_region_id && !parents.some((item) => item.id === region.parent_region_id);
  return (
    <>
      <dl className="m-0 grid grid-cols-[8rem_minmax(0,1fr)] gap-y-1 text-sm">
        <dt className={caption}>Code</dt><dd className="m-0"><span className="font-mono">{region.id}</span> · permanent, it cannot be changed</dd>
        <dt className={caption}>Recorded by</dt><dd className="m-0">{recorded(region)}</dd>
      </dl>
      <LicenceField id={`${id}-name`} label="Name (required)" error={errors.name} hint="1 to 120 characters.">
        {(props) => <input {...props} disabled={disabled} className={fieldInput} maxLength={120} value={form.name} onChange={set('name')} />}
      </LicenceField>
      <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0" disabled={disabled} aria-describedby={errors.kind ? `${id}-kind-message` : undefined}>
        <legend className="text-sm font-semibold">Kind (required)</legend>
        {Object.entries(KIND_LABELS).map(([key, label], i) => <label key={key} className="flex min-h-11 items-center gap-2 text-sm">
          <input type="radio" id={i ? undefined : `${id}-kind`} name={`${id}-kind`} value={key} checked={form.kind === key} onChange={set('kind')} />{label}</label>)}
        {errors.kind && <p id={`${id}-kind-message`} className="w-full text-xs font-semibold text-rose-700 dark:text-rose-300">{errors.kind}</p>}
      </fieldset>
      <LicenceField id={`${id}-countries`} label="Countries (required)" error={errors.countries} hint="Two-letter codes. A subnational region or a metro lies in exactly one country.">
        {(props) => <input {...props} disabled={disabled} className={fieldInput} value={form.countries} onChange={set('countries')} />}
      </LicenceField>
      <LicenceField id={`${id}-parent_region_id`} label="Parent region (optional)" error={errors.parent_region_id} hint="The parent must contain these countries.">
        {(props) => <select {...props} disabled={disabled} className={fieldInput} value={form.parent_region_id} onChange={set('parent_region_id')}>
          <option value="">No parent</option>
          {unlisted && <option value={region.parent_region_id}>{region.parent_region_id}</option>}
          {parents.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.id}{item.retired_at ? ' · retired' : ''}</option>)}
        </select>}
      </LicenceField>
      <p className={infoBox}>When a licence’s exclusivity or another region names {region.id}, its kind, countries and parent are kept. Its name can still change.</p>
    </>
  );
}

function RetireFacts({ id, region }) {
  const facts = [['Code', region.id], ['Name', region.name], ['Kind', fieldText('kind', region.kind)], ['Countries', fieldText('countries', region.countries)], ['Parent', fieldText('parent_region_id', region.parent_region_id)], ['Recorded by', recorded(region)]];
  return (
    <>
      <p className="text-sm font-semibold">✓ Active <span aria-hidden="true">→</span><span className="sr-only">becomes</span> ⊘ Retired</p>
      <dl className="m-0 grid grid-cols-[8rem_minmax(0,1fr)] gap-y-1 text-sm">{facts.map(([label, value]) => <React.Fragment key={label}><dt className={caption}>{label}</dt><dd className="m-0">{value}</dd></React.Fragment>)}</dl>
      <section id={`${id}-what`} className={warnBox}>
        <h3 className="m-0 font-semibold">What retiring does</h3>
        <ul className="m-0 mt-1 list-disc space-y-1 pl-5">{RETIRING(region.id).map((line) => <li key={line}>{line}</li>)}</ul>
      </section>
    </>
  );
}

function Conflict({ id, alertRef, region, conflict, offer, retire }) {
  const gone = Boolean(conflict.current.retired_at);
  const inUse = conflict.code === 'region_in_use';
  const rows = conflictRows(region, conflict);
  const sent = offer.change && !retire ? Object.keys(offer.change.body).filter((field) => field !== 'reason').map((field) => FIELD_LABELS[field]) : [];
  return (
    <>
      <div ref={alertRef} tabIndex={-1} role="alert" className={`${warnBox} outline-none`} data-testid="region-conflict" data-code={conflict.code}>
        <p><strong>Nothing was saved.</strong> {gone ? 'This region is now retired, so it cannot be changed.' : conflict.message}</p>
        {gone ? <p>Discard your change; your reason is not sent.</p> : inUse && <p>A licence or another region names {region.id}, or its parent changed: only its name can change.</p>}
      </div>
      <div className="overflow-x-auto rounded-lg border border-gray-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 dark:border-gray-800" tabIndex={0} role="region" aria-label="Your change and the region now">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <caption className="sr-only">Your change set against the region as it is recorded now</caption>
          <thead><tr>{['Field', 'When you opened it', 'Your change', 'Recorded now'].map((head) => <th key={head} scope="col" className={thClass}>{head}</th>)}</tr></thead>
          <tbody>{rows.map((row) => <tr key={row.field} data-testid={`region-conflict-${row.field}`}>
            <th scope="row" className={`${tdClass} text-left font-semibold`}>{row.label}</th><td className={tdClass}>{row.read}</td>
            <td className={tdClass}>{row.mine ?? <span className={caption}>No change</span>}</td>
            <td className={tdClass}>{row.now}{row.changed && <strong className="block text-amber-800 dark:text-amber-300">▲ Changed</strong>}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className={caption}>Recorded by {recorded(conflict.current)}. The region read does not say who made the newer change.</p>
      <p className="text-sm" id={`${id}-kept`}><span className="font-semibold">Your reason</span> · {conflict.pending.body.reason}{!gone && ' · kept'}</p>
      {!gone && <p className={infoBox}>{offer.change
        ? `Reapply ${retire ? 'retires the region' : `sends your ${sentence(sent)}`} against the record as it is now, with its new version. Nothing is sent until you press it.`
        : offer.why}</p>}
    </>
  );
}

/** RGE08: the regions an exclusivity names, with their state and recorder. A code the read does not hold says so. */
export function ChosenRegions({ codes, regions }) {
  const known = Array.isArray(regions) ? regions : [];
  return (
    <section className="mt-3 rounded-md border border-gray-200 p-3 text-sm dark:border-gray-800" data-testid="exclusivity-chosen-regions" aria-labelledby="chosen-regions-h">
      <h4 id="chosen-regions-h" className="text-xs font-semibold text-gray-600 dark:text-gray-400">Named regions on this exclusivity · {codes.length}</h4>
      <ul className="m-0 mt-2 list-none space-y-2 p-0">{codes.map((code) => {
        const region = known.find((item) => item.id === code);
        return <li key={code}>
          <p className="flex flex-wrap items-center gap-x-2"><span className="font-mono">{code}</span>{region && <><strong>{region.name}</strong><span>{region.retired_at ? `⊘ Retired ${regionDay(region.retired_at) || ''}` : '✓ Active'}</span></>}</p>
          {region ? <p className={caption}>{fieldText('kind', region.kind)} · {fieldText('countries', region.countries)} · {region.parent_region_id ? `parent ${region.parent_region_id}` : 'no parent'}<br />Recorded by {recorded(region)}</p>
            : <p className={caption}>○ {NOT_RECORDED}: the named regions hold no record of this code.</p>}
        </li>;
      })}</ul>
    </section>
  );
}
