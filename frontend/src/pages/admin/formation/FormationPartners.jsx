import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../lib/api';
import { adminFormationPartnersApi } from '../../../lib/api/adminFormationPartners.js';
import { StateChip, Unreadable, usePhoneWidth } from '../../../ui';
import { Dialog, ReadState, useRead, useWrite } from '../lab/labParts';
import { dataOf, isFailed } from '../lab/labDesksModel';
import { BTN_P, CARD, Choice, Day, MONO, PageHead, Rows, SUB, Status } from './formationEditorParts';
import {
  FORMATION_REFUSALS, PARTNER_STATUS, SERVICE_LABELS, countryName, dayText, formLabel, nextLicenceExpiry, partnerName,
  refusalSentence, singlePartnerForms,
} from './formationEditorsModel';

/**
 * D6702 (#6702) — HQI-05, Formation › Partners: the partner directory. Reads
 * `GET /api/admin/formation/partners` and then each partner's record (D6692),
 * because the list carries counts while the directory's columns (countries,
 * services, the data agreement's date, the next licence expiry) and the
 * "forms with one eligible partner only" note need the coverage and the
 * licences. A record that fails to read leaves its row with the list's own
 * facts and says Unavailable in the cells it would fill.
 *
 * "Add a partner from a partner firm" registers an existing firm as a draft
 * (`POST /`, any HQ admin); the firms come from Advisors & Partners'
 * directory list, the one read that carries a firm's reference.
 *
 * Props: `basePath` (the formation area's path; a row links to
 * `${basePath}/partners/:uid`). Every HQ admin reads and adds; the Worker
 * refuses a branch.
 */
export default function FormationPartners({ basePath = '/admin/formation' }) {
  const phone = usePhoneWidth();
  const [tick, setTick] = useState(0);
  const [adding, setAdding] = useState(false);
  const read = useRead('formation-partners', tick, async () => {
    const list = await adminFormationPartnersApi.list();
    const items = list?.items || [];
    const details = await Promise.all(items.map((p) => adminFormationPartnersApi.get(p.uid).then((d) => d, () => null)));
    return { items, details };
  });
  const data = dataOf(read);
  const again = () => setTick((t) => t + 1);

  return (
    <div className="flex flex-col gap-4" data-testid="formation-partners">
      <PageHead
        eye="Formation" title="Partners" testId="formation-partners-head"
        actions={<button type="button" className={BTN_P} onClick={() => setAdding(true)} data-testid="formation-partners-add">Add a partner from a partner firm</button>}
      />
      <ReadState read={read} what="The formation partner registry" claim="This is not a claim that no partner is registered." onRetry={again} testId="formation-partners-read" />
      {data ? <Directory data={data} phone={phone} basePath={basePath} /> : null}
      <p className={SUB}>
        Partners are HQ records, not accounts: a partner firm comes from Advisors &amp; Partners › Firms, and no partner signs in here.
      </p>
      {adding ? <AddPartner registered={(data?.items || []).map((p) => p.partner?.uid)} onClose={() => setAdding(false)} onChanged={again} basePath={basePath} /> : null}
    </div>
  );
}

function Directory({ data, phone, basePath }) {
  const { items, details } = data;
  const missing = details.filter((d) => !d).length;
  const single = missing ? null : singlePartnerForms(details);
  const count = (s) => items.filter((p) => p.status === s).length;
  const cols = [
    { key: 'firm', label: 'Firm' }, { key: 'status', label: 'Status' }, { key: 'countries', label: 'Countries covered' },
    { key: 'services', label: 'Services' }, { key: 'dpa', label: 'Data agreement' }, { key: 'expiry', label: 'Next licence expiry' },
    { key: 'review', label: 'Next review' }, { key: 'cases', label: 'Open cases' }, { key: 'open', label: '' },
  ];
  const unavailable = <StateChip kind="unavailable" label="Unavailable" />;
  const rows = items.map((p, i) => {
    const d = details[i];
    const countries = d ? [...new Set((d.coverage || []).map((v) => v.country))] : null;
    const services = d ? [...new Set((d.coverage || []).map((v) => v.service))] : null;
    const expiry = d ? nextLicenceExpiry(d.credentials) : null;
    return {
      key: p.uid,
      testId: `formation-partner-row-${p.uid}`,
      cells: {
        firm: <Link to={`${basePath}/partners/${encodeURIComponent(p.uid)}`} className="font-bold text-axal-violet hover:underline dark:text-violet-300">{partnerName(p)}</Link>,
        status: <Status map={PARTNER_STATUS} value={p.status} testId={`formation-partner-status-${p.uid}`} />,
        countries: !d ? unavailable : countries.length ? countries.map(countryName).join(' · ') : <StateChip kind="not_recorded" label="No coverage" />,
        services: !d ? unavailable : services.length ? services.map((s) => SERVICE_LABELS[s] || s).join(' · ') : <StateChip kind="not_recorded" label="No coverage" />,
        dpa: !d
          ? (p.dpa_signed ? 'Signed' : <Missing />)
          : d.data_terms?.dpa_signed_on ? <span className={MONO}>Signed {dayText(d.data_terms.dpa_signed_on)}</span> : <Missing />,
        expiry: !d ? unavailable : !expiry ? <StateChip kind="not_recorded" label="No licence recorded" />
          : expiry.expired ? <span className="font-semibold text-amber-800 dark:text-amber-300" data-testid={`formation-partner-expired-${p.uid}`}>▲ Expired {dayText(expiry.on)}</span>
            : <span className={MONO}>{dayText(expiry.on)}</span>,
        review: <Day text={dayText(p.next_review_on)} missing="No review date" />,
        cases: <StateChip kind="not_recorded" label="Not recorded" title="The partner registry read carries no case count." />,
        open: <Link to={`${basePath}/partners/${encodeURIComponent(p.uid)}`} className="inline-flex min-h-[44px] items-center rounded-[8px] border border-axal-hairline px-3 text-[12.5px] font-semibold text-axal-ink dark:border-gray-700 dark:text-gray-100 lg:min-h-[30px]">Open</Link>,
      },
    };
  });
  return (
    <>
      {single === null
        ? <div data-testid="formation-partners-single-unread"><Unreadable what={`${missing} partner record${missing === 1 ? '' : 's'}`} claim="Which forms have one eligible partner only is not worked out until every record reads." announce="after-action" /></div>
        : single.length ? (
          <div className="rounded-[10px] border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-testid="formation-partners-single">
            <b>Forms with one eligible partner only · {single.length}:</b>{' '}
            {single.map((f) => `${formLabel(f)} (${f.partners[0].name})`).join(', ')}. Suspending that partner takes the form offline.
          </div>
        ) : null}
      <section className={CARD}>
        <Rows cols={cols} rows={rows} phone={phone} caption="Formation partners" testId="formation-partners-table"
          empty="No formation partner is registered yet. Add one from a partner firm." />
        <footer className="border-t border-axal-hairline px-4 py-2.5 dark:border-gray-700">
          <span className={SUB} data-testid="formation-partners-foot">
            {items.length} partner{items.length === 1 ? '' : 's'} · {count('verified')} verified, {count('draft')} draft
            {count('suspended') ? `, ${count('suspended')} suspended` : ''}{count('ended') ? `, ${count('ended')} ended` : ''}
            {' '}· open cases per partner are not recorded on this read
          </span>
        </footer>
      </section>
    </>
  );
}

const Missing = () => <span className="font-semibold text-amber-800 dark:text-amber-300">▲ Missing</span>;

function AddPartner({ registered, onClose, onChanged, basePath }) {
  const [pick, setPick] = useState('');
  const firms = useRead('formation-partner-firms', 0, () => api.adminListDirectoryPartners());
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const list = (dataOf(firms)?.partners || []).filter((f) => f.uid && !registered.includes(f.uid));
  const chosen = list.find((f) => f.uid === pick);
  return (
    <Dialog title="Add a partner from a partner firm" onClose={onClose} w={w} action="Add as a draft" disabled={!pick} testId="formation-partner-add"
      onAction={() => w.run(() => adminFormationPartnersApi.create({ partner_uid: pick }))}
      done={w.reply?.uid ? <>{chosen?.name || 'The firm'} is a draft formation partner. <Link to={`${basePath}/partners/${encodeURIComponent(w.reply.uid)}`} className="underline">Open it</Link> to record its data agreement, licences and coverage.</> : null}>
      <p className={SUB}>The firm is registered as a draft. A Super Admin verifies it once its contract, data agreement, licences and coverage are recorded.</p>
      {isFailed(firms)
        ? <Unreadable what="The partner firms" claim="This is not a claim that no firm exists." />
        : <Choice label="Partner firm · nothing is preselected" value={pick} onChange={setPick} testId="formation-partner-add-pick"
            placeholder={dataOf(firms) ? (list.length ? 'Choose a firm…' : 'Every firm is already registered') : 'Reading the firms…'}
            options={list.map((f) => ({ value: f.uid, label: f.company ? `${f.name} · ${f.company}` : f.name }))} />}
    </Dialog>
  );
}

