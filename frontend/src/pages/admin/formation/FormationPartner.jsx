import React, { useState } from 'react';
import { adminFormationPartnersApi } from '../../../lib/api/adminFormationPartners.js';
import { StateChip, Unreadable, usePhoneWidth } from '../../../ui';
import { Dialog, ReadState, Refusal, useRead, useWrite } from '../lab/labParts';
import { dataOf, isFailed, isLoading } from '../lab/labDesksModel';
import {
  BTN, BTN_D, BTN_P, Blocked, CARD, Card, Choice, Crumbs, Day, Input, Lock, MONO, PageHead, Pill, ReasonField, Rows, SUB, Status,
} from './formationEditorParts';
import {
  CADENCES, DATA_ROLES, FORMATION_REFUSALS, PARTNER_STATUS, PARTNER_TEXT_MAX, SERVICES, SERVICE_LABELS, costShown, countryName,
  currentPrice, dayText, formLabel, impactSentence, isSuperAdmin, minorFrom, moneyText, partnerName, refusalSentence, statusActionBlock,
  suspendImpact, verifyBlock, verifyChecklist,
} from './formationEditorsModel';

/**
 * D6702 (#6702) — HQI-06, one formation partner: its contract link, data
 * agreement, licences, coverage by country, form and service with the
 * founder-facing price, and the cost, which only a Super Admin reads (the
 * Worker leaves `cost_minor` out for anyone else and says so with
 * `cost_visible`; this page draws "Super Admin only" in its place, never a 0).
 *
 * Verify, Suspend and End are the Super Admin's (D6692, behind the write bar:
 * the platform's step-up prompt asks for the authenticator code when the
 * Worker wants it). Verify is disabled with "No signed data agreement" until
 * one is recorded. Suspend goes Scope → Review → Result and names, before it
 * confirms, the forms that go offline because this partner is their only
 * verified partner with formation coverage on (read from every partner's
 * record). Recording the data agreement, a licence, coverage or a price is
 * any HQ admin's; a price's cost is sent only by a Super Admin.
 *
 * Props: `uid` (the partner's reference, from the route), `viewer` (the
 * signed-in user: `id`, `is_super_admin`), and `today`
 * (YYYY-MM-DD, for the current price; defaults to the browser's day).
 */
export default function FormationPartner({ uid, viewer, today }) {
  const phone = usePhoneWidth();
  const day = today || new Date().toISOString().slice(0, 10);
  const [tick, setTick] = useState(0);
  const [sheet, setSheet] = useState(null);
  const read = useRead(`formation-partner:${uid}`, tick, () => adminFormationPartnersApi.get(uid));
  const p = dataOf(read);
  const again = () => setTick((t) => t + 1);
  const sa = isSuperAdmin(viewer);
  const crumbs = [{ label: 'Programs', to: '/admin/programs' }, { label: 'Formation', to: '/admin/formation' }, { label: 'Partners', to: '/admin/formation/partners' }, { label: p ? partnerName(p) : 'Partner' }];

  if (!p) {
    return (
      <div className="flex flex-col gap-4" data-testid="formation-partner">
        <Crumbs items={crumbs} />
        {isFailed(read) && read.error?.code === 'formation_partner_not_found'
          ? <p className={SUB} data-testid="formation-partner-missing">No formation partner has that reference.</p>
          : <ReadState read={read} what="This partner’s record" claim="This is not a claim that the partner has no record." onRetry={again} testId="formation-partner-read" />}
      </div>
    );
  }
  const verify = verifyBlock(p, viewer);
  const canVerify = p.status === 'draft' || p.status === 'suspended';
  const endWhy = statusActionBlock(p, viewer, 'ended');
  const writable = p.status !== 'ended';

  const actions = sa ? (
    <>
      {p.status !== 'ended' ? <button type="button" className={BTN_D} onClick={() => setSheet('end')} disabled={Boolean(endWhy)} data-testid="formation-partner-end">End…</button> : null}
      {p.status === 'verified' ? <button type="button" className={BTN} onClick={() => setSheet('suspend')} data-testid="formation-partner-suspend">Suspend…</button> : null}
      {canVerify ? <button type="button" className={BTN_P} onClick={() => setSheet('verify')} data-testid="formation-partner-verify">Verify…</button> : null}
    </>
  ) : (
    <>
      {canVerify ? <Blocked label="Verify…" reason={verify} testId="formation-partner-verify" /> : null}
      {p.status === 'verified' ? <Blocked label="Suspend…" reason="Super Admin only" testId="formation-partner-suspend" /> : null}
      {p.status !== 'ended' ? <Blocked label="End…" reason="Super Admin only" testId="formation-partner-end" /> : null}
    </>
  );
  const v = p.verification;
  return (
    <div className="flex flex-col gap-4" data-testid="formation-partner">
      <Crumbs items={crumbs} />
      <PageHead
        eye={`Formation partner · from partner firm ${p.partner?.name || ''}`.trim()} title={partnerName(p)} testId="formation-partner-head" actions={actions}
        facts={(
          <>
            <Status map={PARTNER_STATUS} value={p.status} testId="formation-partner-status" />
            {v ? <span data-testid="formation-partner-verified">Verified by <b>{sameAs(viewer, v.by)}</b> on <b className={MONO}>{dayText(v.at)}</b>{v.what_was_checked ? ` · checked: ${v.what_was_checked}` : ''}</span>
              : <span>Not verified yet</span>}
            <span>Next review <Day text={dayText(p.next_review_on)} missing="No review date" /></span>
          </>
        )}
      />
      {p.status_change && p.status !== 'verified' ? (
        <p className={`${SUB} m-0`} data-testid="formation-partner-status-change">
          {PARTNER_STATUS[p.status]?.label || p.status} on {dayText(p.status_change.at)} by {sameAs(viewer, p.status_change.by)}{p.status_change.reason ? `: “${p.status_change.reason}”` : ''}
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Contract on file" testId="formation-partner-contract">
              <KV rows={[
                ['Partner deal', p.deal_id != null ? <span className={MONO}>#{p.deal_id}</span> : <StateChip kind="not_recorded" label="No partner deal linked" />],
                ['Services', p.coverage.length ? [...new Set(p.coverage.map((c) => SERVICE_LABELS[c.service] || c.service))].join(' · ') : <StateChip kind="not_recorded" label="No coverage" />],
              ]} />
            </Card>
            <DataAgreement p={p} writable={writable} onChanged={again} />
          </div>
          <Licences p={p} phone={phone} writable={writable} onChanged={again} />
          <Coverage p={p} viewer={viewer} phone={phone} today={day} writable={writable} onChanged={again} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Card title="Measured turnaround"><StateChip kind="not_recorded" /><p className={`${SUB} m-0`}>No store measures a partner’s time from submitted to accepted yet.</p></Card>
          <Card title="HQ confirmation"><StateChip kind="not_recorded" /><p className={`${SUB} m-0`}>How many of this partner’s first registrations HQ has confirmed is not recorded on the partner’s record.</p></Card>
          <Card title="Open cases"><StateChip kind="not_recorded" /><p className={`${SUB} m-0`}>The partner record carries no case list. The Cases queue filters by partner.</p></Card>
          <Card title={`Members · ${p.members.filter((m) => !m.revoked).length}`} testId="formation-partner-members">
            {p.members.filter((m) => !m.revoked).length
              ? <ul className="m-0 flex list-none flex-col gap-1 p-0">{p.members.filter((m) => !m.revoked).map((m) => <li key={m.uid} className="text-[13px] text-axal-ink dark:text-gray-100">{m.user_name || `Member #${m.user_id}`} · {m.role === 'lead' ? 'Lead' : 'Staff'}</li>)}</ul>
              : <StateChip kind="not_recorded" label="No member acts for this partner" />}
          </Card>
        </div>
      </div>
      {sheet === 'verify' ? <VerifySheet p={p} viewer={viewer} onClose={() => setSheet(null)} onChanged={again} /> : null}
      {sheet === 'suspend' || sheet === 'end' ? <StatusSheet p={p} to={sheet === 'end' ? 'ended' : 'suspended'} onClose={() => setSheet(null)} onChanged={again} /> : null}
    </div>
  );
}

const sameAs = (viewer, id) => (id == null ? 'Not recorded' : viewer?.id != null && Number(viewer.id) === Number(id) ? 'you' : `Admin #${id}`);

function KV({ rows }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
      {rows.map(([k, val]) => (
        <React.Fragment key={k}>
          <dt className="text-[12px] font-semibold text-axal-muted dark:text-gray-400">{k}</dt>
          <dd className="m-0 min-w-0 break-words text-[13px] text-axal-ink dark:text-gray-100">{val}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

const orNR = (v, missing = 'Not recorded') => (v ? v : <StateChip kind="not_recorded" label={missing} />);

function DataAgreement({ p, writable, onChanged }) {
  const [open, setOpen] = useState(false);
  const d = p.data_terms || {};
  return (
    <Card title="Data agreement" testId="formation-partner-dpa"
      right={writable ? <button type="button" className={BTN} onClick={() => setOpen(true)} data-testid="formation-partner-dpa-edit">Record…</button> : null}>
      <KV rows={[
        ['Signed on', d.dpa_signed_on ? <span className={MONO}>{dayText(d.dpa_signed_on)}</span> : <span className="font-semibold text-amber-800 dark:text-amber-300" data-testid="formation-partner-dpa-missing">▲ Not signed</span>],
        ['Role', orNR(DATA_ROLES[d.data_role])],
        ['Transfer basis', orNR(d.transfer_mechanism)],
        ['Retention', orNR(d.retention_terms)],
        ['Deletion contact', orNR(d.deletion_contact)],
        ['Restricted places', d.restricted_places?.length ? d.restricted_places.join(' · ') : <StateChip kind="not_recorded" label="None recorded" />],
      ]} />
      {open ? <DataAgreementSheet p={p} onClose={() => setOpen(false)} onChanged={onChanged} /> : null}
    </Card>
  );
}

function DataAgreementSheet({ p, onClose, onChanged }) {
  const d = p.data_terms || {};
  const [opened] = useState({
    dpa_signed_on: d.dpa_signed_on || '', data_role: d.data_role || '', transfer_mechanism: d.transfer_mechanism || '',
    retention_terms: d.retention_terms || '', deletion_contact: d.deletion_contact || '',
  });
  const [f, setF] = useState(opened);
  const set = (k) => (val) => setF((x) => ({ ...x, [k]: val }));
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  // Only what changed here: the Worker keeps the rest, so a term another admin saved meanwhile stays.
  const body = Object.fromEntries(Object.entries(f).filter(([k, val]) => val !== opened[k]).map(([k, val]) => [k, val === '' ? null : val]));
  return (
    <Dialog title={`Data agreement · ${partnerName(p)}`} onClose={onClose} w={w} action="Save" disabled={!Object.keys(body).length} testId="formation-partner-dpa-sheet"
      onAction={() => w.run(() => adminFormationPartnersApi.updateDataTerms(p.uid, body))} done="The data agreement is saved.">
      <Input label="Signed on" type="date" value={f.dpa_signed_on} onChange={set('dpa_signed_on')} testId="formation-partner-dpa-signed" help="Verify needs this date." />
      <Choice label="Role" value={f.data_role} onChange={set('data_role')} options={Object.entries(DATA_ROLES).map(([value, label]) => ({ value, label }))} testId="formation-partner-dpa-role" />
      <Input label="Transfer basis" value={f.transfer_mechanism} onChange={set('transfer_mechanism')} maxLength={PARTNER_TEXT_MAX} testId="formation-partner-dpa-transfer" />
      <Input label="Retention" value={f.retention_terms} onChange={set('retention_terms')} maxLength={PARTNER_TEXT_MAX} testId="formation-partner-dpa-retention" />
      <Input label="Deletion contact" value={f.deletion_contact} onChange={set('deletion_contact')} maxLength={PARTNER_TEXT_MAX} testId="formation-partner-dpa-deletion" />
    </Dialog>
  );
}

function Licences({ p, phone, writable, onChanged }) {
  const [open, setOpen] = useState(false);
  const cols = [
    { key: 'type', label: 'Type' }, { key: 'number', label: 'Number' }, { key: 'regulator', label: 'Regulator' }, { key: 'country', label: 'Country' },
    { key: 'expiry', label: 'Expiry' }, { key: 'evidence', label: 'Evidence' }, { key: 'checked', label: 'Checked' },
  ];
  const rows = p.credentials.map((c) => ({
    key: c.uid, testId: `formation-partner-licence-${c.uid}`,
    cells: {
      type: c.licence_type, number: <span className={MONO}>{c.licence_number}</span>, regulator: c.regulator, country: countryName(c.country),
      expiry: c.current ? <span className={MONO}>{dayText(c.valid_until)}</span> : <span className="font-semibold text-amber-800 dark:text-amber-300">▲ Expired {dayText(c.valid_until)}</span>,
      evidence: c.evidence_document_id != null ? <Pill tone="green" glyph="✓">Stored</Pill> : <Pill tone="amber" glyph="▲">Missing</Pill>,
      checked: c.checked ? `${dayText(c.checked.on)}` : <StateChip kind="not_recorded" label="Not checked" />,
    },
  }));
  return (
    <section className={CARD} data-testid="formation-partner-licences" aria-label="Licences">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-700">
        <h2 className="m-0 text-[15px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">Licences · {p.credentials.length}</h2>
        {writable ? <button type="button" className={BTN} onClick={() => setOpen(true)} data-testid="formation-partner-licence-add">Add a licence…</button> : null}
      </header>
      <Rows cols={cols} rows={rows} phone={phone} caption="Licences" testId="formation-partner-licence-table" empty="No licence is recorded. Coverage is switched on only for a country with a current licence." />
      {open ? <LicenceSheet p={p} onClose={() => setOpen(false)} onChanged={onChanged} /> : null}
    </section>
  );
}

function LicenceSheet({ p, onClose, onChanged }) {
  const [f, setF] = useState({ country: '', licence_type: '', licence_number: '', regulator: '', valid_until: '', checked_on: '' });
  const set = (k) => (val) => setF((x) => ({ ...x, [k]: k === 'country' ? val.toUpperCase() : val }));
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const ready = /^[A-Z]{2}$/.test(f.country) && f.licence_type.trim() && f.licence_number.trim() && f.regulator.trim() && f.valid_until;
  return (
    <Dialog title={`Add a licence · ${partnerName(p)}`} onClose={onClose} w={w} action="Add the licence" disabled={!ready} testId="formation-partner-licence-sheet"
      onAction={() => w.run(() => adminFormationPartnersApi.addCredential(p.uid, { ...f, checked_on: f.checked_on || null }))} done="The licence is recorded.">
      <Input label="Country · two letters" value={f.country} onChange={set('country')} maxLength={2} testId="formation-partner-licence-country" />
      <Input label="Type" value={f.licence_type} onChange={set('licence_type')} testId="formation-partner-licence-type" />
      <Input label="Number" value={f.licence_number} onChange={set('licence_number')} testId="formation-partner-licence-number" />
      <Input label="Regulator" value={f.regulator} onChange={set('regulator')} testId="formation-partner-licence-regulator" />
      <Input label="Valid until" type="date" value={f.valid_until} onChange={set('valid_until')} testId="formation-partner-licence-until" />
      <Input label="Checked on" type="date" value={f.checked_on} onChange={set('checked_on')} testId="formation-partner-licence-checked" />
    </Dialog>
  );
}

function Coverage({ p, viewer, phone, today, writable, onChanged }) {
  const [sheet, setSheet] = useState(null);
  const toggle = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const showCost = costShown(p, viewer);
  const cols = [
    { key: 'form', label: 'Country · form' }, { key: 'service', label: 'Service' }, { key: 'on', label: 'On' },
    { key: 'price', label: 'Founder-facing price' }, { key: 'cost', label: 'Cost' }, { key: 'act', label: '' },
  ];
  const rows = p.coverage.map((c) => {
    const price = currentPrice(c, today);
    return {
      key: c.uid, testId: `formation-partner-coverage-${c.uid}`,
      cells: {
        form: `${countryName(c.country)} · ${c.form_key}`,
        service: SERVICE_LABELS[c.service] || c.service,
        on: writable
          ? <button type="button" className={BTN} aria-pressed={c.on} disabled={toggle.busy} data-testid={`formation-partner-coverage-toggle-${c.uid}`}
              onClick={() => toggle.run(() => adminFormationPartnersApi.updateCoverage(p.uid, c.uid, { on: !c.on }).then((r) => { onChanged(); return r; }))}>{c.on ? '✓ On' : 'Off'}</button>
          : (c.on ? '✓ On' : 'Off'),
        price: price ? <span className={MONO}>{moneyText(price.founder_price_minor, price.currency)} · {CADENCES[price.cadence] || price.cadence}</span> : <StateChip kind="not_recorded" label="Price not set" />,
        cost: !showCost
          ? <StateChip kind="refused" label="Super Admin only" data-testid={`formation-partner-cost-${c.uid}`} />
          : price && price.cost_minor != null
            ? <span className={MONO} data-testid={`formation-partner-cost-${c.uid}`}>{moneyText(price.cost_minor, price.currency)}</span>
            : <StateChip kind="not_recorded" label="Cost not set" data-testid={`formation-partner-cost-${c.uid}`} />,
        act: writable ? <button type="button" className={BTN} onClick={() => setSheet({ kind: 'price', coverage: c })} data-testid={`formation-partner-price-add-${c.uid}`}>Add a price…</button> : null,
      },
    };
  });
  return (
    <section className={CARD} data-testid="formation-partner-coverage" aria-label="Coverage and prices">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-700">
        <h2 className="m-0 text-[15px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">Coverage and prices</h2>
        {writable ? <button type="button" className={BTN_P} onClick={() => setSheet({ kind: 'coverage' })} data-testid="formation-partner-coverage-add">Add coverage…</button> : null}
      </header>
      <Rows cols={cols} rows={rows} phone={phone} caption="Coverage and prices" testId="formation-partner-coverage-table" empty="No coverage is recorded. Add a country, form and service; it is created off." />
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <Refusal text={toggle.refusal} testId="formation-partner-coverage-refusal" />
        <p className={`${SUB} m-0`}>Coverage is switched on only for a verified partner with a current licence in that country. No money moves to a partner on the platform; the partner bills its own fee.{showCost ? '' : ' Cost is the Super Admin’s.'}</p>
      </div>
      {sheet?.kind === 'coverage' ? <CoverageSheet p={p} onClose={() => setSheet(null)} onChanged={onChanged} /> : null}
      {sheet?.kind === 'price' ? <PriceSheet p={p} coverage={sheet.coverage} viewer={viewer} today={today} onClose={() => setSheet(null)} onChanged={onChanged} /> : null}
    </section>
  );
}

function CoverageSheet({ p, onClose, onChanged }) {
  const [f, setF] = useState({ country: '', form_key: '', service: '' });
  const set = (k) => (val) => setF((x) => ({ ...x, [k]: k === 'country' ? val.toUpperCase() : k === 'form_key' ? val.toLowerCase() : val }));
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const ready = /^[A-Z]{2}$/.test(f.country) && /^[a-z][a-z0-9_]{1,63}$/.test(f.form_key) && f.service;
  return (
    <Dialog title={`Add coverage · ${partnerName(p)}`} onClose={onClose} w={w} action="Add, switched off" disabled={!ready} testId="formation-partner-coverage-sheet"
      onAction={() => w.run(() => adminFormationPartnersApi.addCoverage(p.uid, f))} done="The coverage row is added, switched off. Switch it on once the partner is verified and licensed there.">
      <Input label="Country · two letters" value={f.country} onChange={set('country')} maxLength={2} testId="formation-partner-coverage-country" />
      <Input label="Form key · as the catalogue names it" value={f.form_key} onChange={set('form_key')} testId="formation-partner-coverage-form" />
      <Choice label="Service" value={f.service} onChange={set('service')} options={SERVICES.map((s) => ({ value: s, label: SERVICE_LABELS[s] }))} testId="formation-partner-coverage-service" />
    </Dialog>
  );
}

function PriceSheet({ p, coverage, viewer, today, onClose, onChanged }) {
  const sa = isSuperAdmin(viewer);
  const [f, setF] = useState({ price: '', currency: '', cadence: '', effective_from: today, cost: '' });
  const set = (k) => (val) => setF((x) => ({ ...x, [k]: k === 'currency' ? val.toUpperCase() : val }));
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const cur = /^[A-Z]{3}$/.test(f.currency) ? f.currency : 'USD';
  const founder = minorFrom(f.price, cur);
  const cost = minorFrom(f.cost, cur);
  const ready = Number.isFinite(founder) && founder !== null && /^[A-Z]{3}$/.test(f.currency) && f.cadence && f.effective_from && !Number.isNaN(cost);
  const body = { founder_price_minor: founder, currency: f.currency, cadence: f.cadence, effective_from: f.effective_from, ...(sa && cost !== null ? { cost_minor: cost } : {}) };
  return (
    <Dialog title={`Add a price · ${countryName(coverage.country)} ${coverage.form_key}`} onClose={onClose} w={w} action="Add the price" disabled={!ready} testId="formation-partner-price-sheet"
      onAction={() => w.run(() => adminFormationPartnersApi.addPrice(p.uid, coverage.uid, body))} done="The price is recorded.">
      <Input label="Founder-facing price" inputMode="decimal" value={f.price} onChange={set('price')} testId="formation-partner-price-amount" />
      <Input label="Currency · three letters" value={f.currency} onChange={set('currency')} maxLength={3} testId="formation-partner-price-currency" />
      <Choice label="Cadence" value={f.cadence} onChange={set('cadence')} options={Object.entries(CADENCES).map(([value, label]) => ({ value, label }))} testId="formation-partner-price-cadence" />
      <Input label="In force from" type="date" value={f.effective_from} onChange={set('effective_from')} testId="formation-partner-price-from" />
      {sa
        ? <Input label="Cost · Super Admin only" inputMode="decimal" value={f.cost} onChange={set('cost')} testId="formation-partner-price-cost" help="What the partner costs Axal. Leave it empty if it is not known." />
        : <Lock testId="formation-partner-price-cost-lock">Cost is the Super Admin’s</Lock>}
    </Dialog>
  );
}

function VerifySheet({ p, viewer, onClose, onChanged }) {
  const [checked, setChecked] = useState('');
  const [review, setReview] = useState('');
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const block = verifyBlock(p, viewer);
  const ready = !block && checked.trim() && review;
  return (
    <Dialog title="Verify partner" sub={`${partnerName(p)} · ${PARTNER_STATUS[p.status]?.label || p.status}`} onClose={onClose} w={w}
      action={block ? `Verify · ${block}` : 'Verify'} disabled={!ready} testId="formation-partner-verify-sheet"
      onAction={() => w.run(() => adminFormationPartnersApi.verify(p.uid, { what_was_checked: checked.trim(), next_review_on: review }))}
      done={`${partnerName(p)} is verified. Its coverage can now be switched on.`}>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-testid="formation-partner-verify-checklist">
        {verifyChecklist(p).map((x) => (
          <li key={x.key} className={`flex items-center gap-2 text-[13px] ${x.ok ? 'text-emerald-800 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`} data-testid={`formation-partner-verify-${x.key}`}>
            <span aria-hidden="true">{x.ok ? '✓' : '✕'}</span>{x.text}<span className="sr-only">{x.ok ? ' met' : ' not met'}</span>
          </li>
        ))}
      </ul>
      {block ? <p className="m-0 text-[12.5px] font-semibold text-red-700 dark:text-red-300" data-testid="formation-partner-verify-block">{block}</p> : null}
      <Input label="What was checked" value={checked} onChange={setChecked} maxLength={PARTNER_TEXT_MAX} testId="formation-partner-verify-what" />
      <Input label="Next review" type="date" value={review} onChange={setReview} testId="formation-partner-verify-review" />
      <p className={`${SUB} m-0`}>Your authenticator code is asked for when you confirm, as on Licences.</p>
    </Dialog>
  );
}

function StatusSheet({ p, to, onClose, onChanged }) {
  const ending = to === 'ended';
  const [step, setStep] = useState(1);
  const [reason, setReason] = useState('');
  const [otick, setOtick] = useState(0);
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const others = useRead(`formation-partner-impact:${p.uid}`, otick, async () => {
    const list = (await adminFormationPartnersApi.list({ status: 'verified' }))?.items || [];
    return Promise.all(list.filter((x) => x.uid !== p.uid).map((x) => adminFormationPartnersApi.get(x.uid)));
  });
  const impact = dataOf(others) ? suspendImpact(p, dataOf(others)) : null;
  const verb = ending ? 'Ending' : 'Suspending';
  const name = partnerName(p);
  const scope = (
    <div className="flex flex-col gap-2" data-testid="formation-partner-impact">
      {isLoading(others) ? <span className={SUB}>Working out which forms go offline…</span> : null}
      {isFailed(others) ? <Unreadable what="The other partners’ records" claim="Which forms go offline is not known until they read." onRetry={() => setOtick((t) => t + 1)} /> : null}
      {impact ? (
        <>
          <div className={`rounded-[10px] border px-3.5 py-2.5 text-[13px] ${impact.offline.length ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200' : 'border-axal-hairline text-axal-ink dark:border-gray-700 dark:text-gray-100'}`} data-testid="formation-partner-impact-offline">
            <b>{impactSentence(impact, verb)}</b>
            {impact.stays.length ? ` ${impact.stays.map((s) => `${formLabel(s)} stays orderable through ${s.through.join(', ')}`).join('; ')}.` : ''}
          </div>
          <p className={`${SUB} m-0`}>{impact.coverageOn} coverage row{impact.coverageOn === 1 ? '' : 's'} switch off in the same change. Open cases stay with {name} until you reassign them. No new offers.</p>
        </>
      ) : null}
    </div>
  );
  const onAction = () => {
    if (!ending && step === 1) { setStep(2); return; }
    w.run(() => (ending ? adminFormationPartnersApi.end(p.uid, { reason: reason.trim() }) : adminFormationPartnersApi.suspend(p.uid, { reason: reason.trim() })));
  };
  const reviewing = ending || step === 2;
  return (
    <Dialog title={ending ? `End ${name}` : `Suspend ${name}`} sub={ending ? 'The record stops changing. The firm is registered again to work with it.' : undefined}
      onClose={onClose} w={w} tone={reviewing ? 'danger' : 'primary'} testId={ending ? 'formation-partner-end-sheet' : 'formation-partner-suspend-sheet'}
      action={reviewing ? (ending ? `End ${name}` : `Suspend ${name}`) : 'Review'}
      disabled={!impact || (reviewing && !reason.trim())} onAction={onAction}
      done={`${name} is ${ending ? 'ended' : 'suspended'}.${impact?.offline.length ? ` ${impact.offline.map(formLabel).join(' and ')} now read Information only.` : ''} Its open cases are listed for reassignment in Cases.`}>
      {!ending ? (
        <div className="flex flex-wrap gap-1.5" data-testid="formation-partner-suspend-steps">
          {['Scope', 'Review', 'Result'].map((s, i) => {
            const at = w.reply ? 3 : step;
            return <Pill key={s} tone={i + 1 === at ? 'violet' : 'muted'}>{`${i + 1} · ${s}`}</Pill>;
          })}
        </div>
      ) : null}
      {w.reply ? null : scope}
      {reviewing && !w.reply ? (
        <>
          <ReasonField value={reason} onChange={setReason} testId={ending ? 'formation-partner-end-reason' : 'formation-partner-suspend-reason'} />
          <p className={`${SUB} m-0`}>Your authenticator code is asked for when you confirm. {ending ? '' : 'Resume is Verify again, with a code.'}</p>
        </>
      ) : null}
    </Dialog>
  );
}
