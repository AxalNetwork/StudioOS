import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../../hooks/useAuthSync';
import { adminFormationCasesApi } from '../../../lib/api/adminFormationCases.js';
import { formationCatalogueApi } from '../../../lib/api/formationCatalogue.js';
import { AdminPageHeader, DataState, HeaderMenuItem, StateChip, usePhoneWidth } from '../../../ui';
import { Chip, Pill, useRead } from '../lab/labParts';
import { dataOf, isFailed, isLoading } from '../lab/labDesksModel';
import { FormationRefused, PAGE, useBranchRefusal } from './FormationShell';
import { BTN, BTN_P, CARD, EYE, MONO, Rows, SUB } from './formationEditorParts';
import { Band, Block, CaseName } from './formationConsoleParts';
import { SHEETS } from './formationSheets';
import { dayText, isSuperAdmin, moneyText } from './formationEditorsModel';
import {
  DOCUMENT_CLASSES, FILING_KINDS, FILING_STATES, INTENTS, REQUEST_KINDS, REQUEST_STATES, ROUTES, TRACKS, VERIFICATION, VISIBLE_TO,
  activeParty, canAct, caseActions, caseTitle, countOf, countryText, daysText, eventLine, formName, incorporationFiling, isMissing,
  isRefused, legacyFactsMissing, nameOf, newestFirst, openRequestsOf, openScreenings, partnerText, partyLabel, shareText, stageGrid, stageLine, stampText,
  waitingLine, words,
} from './formationConsoleModel';

/**
 * D6701 (#6701) — HQI-02, one formation case: who it waits on, the three
 * responsibility columns, the eleven stages, and what was recorded
 * (`GET /api/admin/formation/cases/:uid`, D6697).
 *
 * WHO READS WHAT. The Worker gives people, documents, answers and screening
 * matches to the case's HQ owner and to Super Admins, and writes each such
 * read to the access log. Any other HQ admin gets counts, and this page then
 * says "Not your case" and offers only what that admin may do: take the case
 * when it has no owner.
 *
 * EACH BLOCK STANDS ALONE. The case is one read, so when it fails the page says
 * so once with Try again. A part missing from the reply, or a read beside it
 * (the catalogue's form names), makes only its own block Unavailable.
 *
 * A PHONE READS AND ASSIGNS. The other actions are on a larger screen.
 */
export default function FormationCase() {
  const { uid } = useParams();
  return useBranchRefusal() ? <FormationRefused branch /> : <Case key={uid} uid={uid} />;
}

const crumb = (current) => ({ label: 'Programs', to: '/admin/programs', via: { label: 'Formation', to: '/admin/formation' }, current });

function Case({ uid }) {
  const viewer = useAuth()?.user;
  const phone = usePhoneWidth('(max-width: 639px)');
  const [tick, setTick] = useState(0);
  const [reread, setReread] = useState(null);
  const [sheet, setSheet] = useState(null);
  const read = useRead(`formation-case:${uid}`, tick, () => adminFormationCasesApi.get(uid));
  const catalogue = useRead('formation-case-forms', 0, () => formationCatalogueApi.get());
  const again = () => { setReread(null); setTick((t) => t + 1); };
  const data = reread || dataOf(read);

  if (isRefused(read)) return <FormationRefused />;
  if (isLoading(read) && !data) {
    return <Frame title="Formation case"><div className={`${CARD} p-4`} data-testid="formation-case-loading"><DataState size="block" state="loading" /></div></Frame>;
  }
  if (isMissing(read)) {
    return (
      <Frame title="No such case"><div className={`${CARD} flex flex-col items-start gap-2 p-4`} data-testid="formation-case-missing">
        <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100">No formation case has the reference {uid}.</p>
        <Link to="/admin/formation" className={BTN}>All cases</Link>
      </div></Frame>
    );
  }
  if ((isFailed(read) && !data) || !data?.case) {
    return (
      <Frame title="Formation case"><div className={`${CARD} p-4`} data-testid="formation-case-unavailable">
        <DataState size="block" state="unavailable" what="This case" claim="Nothing about it is known from this read." onRetry={again} retryLabel="Try again" />
      </div></Frame>
    );
  }

  const Sheet = sheet ? SHEETS[sheet.key] : null;
  const superAdmin = isSuperAdmin(viewer);
  const forms = dataOf(catalogue)?.forms || [];
  const ctx = { data, viewer, superAdmin, phone, open: (key, extra = {}) => setSheet({ key, ...extra }), again };
  return (
    <div className={PAGE} data-testid="formation-case">
      <Head {...ctx} forms={forms} stale={read.status === 'error'} />
      <Waiting kase={data.case} />
      {data.access === 'counts' ? <NotYours {...ctx} /> : null}
      {phone ? <p className={SUB} data-testid="formation-phone-note">On a phone you can read a case and assign its HQ owner. Open it on a larger screen for the other actions.</p> : null}
      <Screenings {...ctx} />
      <Responsibility {...ctx} />
      <Stages {...ctx} />
      <Records {...ctx} />
      <p className={SUB}>Read {stampText(data.read_at) || 'at a time not recorded'}</p>
      {Sheet ? (
        <Sheet data={data} viewer={viewer} screening={sheet.screening} onClose={() => setSheet(null)} onChanged={again}
          onReload={async () => { const fresh = await adminFormationCasesApi.get(uid); setReread(fresh); return fresh; }} />
      ) : null}
    </div>
  );
}

function Frame({ title, children }) {
  return <div className={PAGE} data-testid="formation-case-frame"><AdminPageHeader crumb={crumb('Case')} title={title} />{children}</div>;
}

function Head({ data, viewer, superAdmin, phone, open, again, forms, stale }) {
  const k = data.case;
  const s = stageLine(k);
  const order = data.fee_lines?.order;
  const allowed = caseActions(data, superAdmin).filter((a) => !a.why);
  const main = ['legacy', 'confirm', 'request'].map((key) => allowed.find((a) => a.key === key)).find(Boolean);
  const rest = allowed.filter((a) => a !== main && a.key !== 'record');
  const record = allowed.find((a) => a.key === 'record');
  const assign = allowed.find((a) => a.key === 'assign');
  const owner = (Array.isArray(data.people) ? data.people : []).find((p) => p.role === 'hq_owner');
  const facts = [
    ['Company', <CaseName key="c" row={k} kind="company" unreadable={data.names_unreadable} />], ['Project', <CaseName key="p" row={k} kind="project" unreadable={data.names_unreadable} />],
    ['Intent', INTENTS[k.intent] || words(k.intent)], ['Country', countryText(k.country)], ['Form', formName(k, forms)],
    ['Route', ROUTES[k.route]], ['Track', TRACKS[k.track]], ['Stage', `${s.top}${s.name ? ` · ${s.name}` : ''}`],
    ['HQ owner', k.mine ? 'You' : owner?.name || (k.assigned ? 'Assigned · name not shown to you' : 'Unassigned')],
    ['Partner', k.legacy ? 'No partner · recorded by the formation desk' : partnerText(k) || 'None yet'],
  ];
  const actions = phone ? (
    assign ? <button type="button" className={BTN_P} onClick={() => open('assign')} data-testid="formation-case-assign">{assign.label}</button> : null
  ) : main || record ? (
    <>
      {record ? <button type="button" className={BTN} onClick={() => open('record')} data-testid="formation-action-record">{record.label}</button> : null}
      {main ? <button type="button" className={BTN_P} onClick={() => open(main.key)} data-testid={`formation-action-${main.key}`}>{main.label}</button> : null}
    </>
  ) : assign ? <button type="button" className={BTN_P} onClick={() => open('assign')} data-testid="formation-case-assign">{assign.label}</button> : null;
  const more = phone || !(main || record) || !rest.length ? null
    : rest.map((a) => <HeaderMenuItem key={a.key} onSelect={() => open(a.key)} data-testid={`formation-action-${a.key}`}>{a.label}</HeaderMenuItem>);
  return (
    <div className="flex flex-col gap-3">
      <AdminPageHeader crumb={crumb('Case')} title={caseTitle(data) || 'Company name not recorded'} actions={actions} more={more}
        pills={k.legacy ? [{ label: 'Legacy order', tone: 'hq', testId: 'formation-case-legacy' }] : []}
        facts={`Formation case · ${k.uid}`} data-testid="formation-case-head" />
      {stale ? <p role="status" className="m-0 text-[12px] font-semibold text-amber-800 dark:text-amber-300" data-testid="formation-case-stale">This case could not be read again. What follows is from the last read. <button type="button" className={BTN} onClick={again} data-testid="formation-case-stale-retry">Try again</button></p> : null}
      <dl className="m-0 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4" data-testid="formation-case-facts">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className={EYE}>{label}</dt>
            <dd className="m-0 text-[13px] text-axal-ink dark:text-gray-100">{value || <StateChip kind="not_recorded" />}</dd>
          </div>
        ))}
      </dl>
      {order?.incorporation_id != null ? (
        <div className="flex flex-wrap gap-3">
          <Link to={`/incorporate?order=${encodeURIComponent(order.incorporation_id)}`} className="text-[12.5px] font-bold text-axal-violet hover:underline dark:text-violet-300" data-testid="formation-founder-view">Founder’s view</Link>
        </div>
      ) : null}
    </div>
  );
}

function Waiting({ kase }) {
  return (
    <div role="status" className={`flex flex-wrap items-center gap-2 rounded-[10px] border px-3.5 py-2.5 text-[13.5px] font-bold ${kase.closed
      ? 'border-axal-hairline bg-axal-ground text-axal-ink dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100'
      : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'}`} data-testid="formation-case-waiting">
      <span>{waitingLine(kase)}</span>
      {kase.closed ? null : <Band band={kase.clocks?.bands?.[kase.waiting_on]} />}
      {kase.on_hold && kase.hold_reason ? <span className="font-semibold">{words(kase.hold_reason)}</span> : null}
    </div>
  );
}

const some = (n, one, many) => (n === null ? `${many} not counted` : `${n} ${n === 1 ? one : many}`);

/** HFC02B, "Not your case": what this admin is given, and who to ask. */
function NotYours({ data }) {
  const k = data.case;
  return (
    <section className={`${CARD} flex flex-col gap-1.5 px-4 py-3`} aria-label="Not your case" data-testid="formation-not-yours">
      <h2 className="m-0 text-[14px] font-extrabold text-axal-ink dark:text-gray-100">{k.assigned ? 'Not your case' : 'This case has no HQ owner'}</h2>
      <p className="m-0 text-[13px] text-axal-ink dark:text-gray-100">
        {some(countOf(data.people), 'person', 'people')} and {some(countOf(data.documents), 'document', 'documents')} are on it. Their names and files are read by the HQ owner and Super Admins only, and every such read is logged.
      </p>
      <p className={SUB}>
        Its stage, who it waits on, its filings, its requests and its timeline stay readable here.
        {k.assigned ? ' Ask its HQ owner to act.' : ' Assign it to act on it.'}
      </p>
    </section>
  );
}

/** Screening matches a person has to decide (#6705): the case's HQ owner or a Super Admin. */
function Screenings({ data, superAdmin, phone, open }) {
  const list = openScreenings(data);
  if (!list.length) return null;
  const may = canAct(data.case, superAdmin) && !data.case.closed && !phone;
  return (
    <Block title={`Screening review · ${list.length}`} testId="formation-screenings">
      {list.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center justify-between gap-2" data-testid={`formation-screening-${s.id}`}>
          <span className="text-[13px] text-axal-ink dark:text-gray-100"><b>{s.name}</b> · {s.severity === 'block' ? 'Block' : 'Review'} · checked {dayText(s.screened_at) || 'on a day not recorded'}</span>
          {may ? <button type="button" className={BTN} onClick={() => open('screening', { screening: s })} data-testid={`formation-screening-${s.id}-open`}>Review the match</button> : null}
        </div>
      ))}
      <p className={SUB}>The founder never sees a match.</p>
    </Block>
  );
}

const LINE = 'm-0 text-[13px] leading-normal text-axal-ink dark:text-gray-100';

/** Founder, Partner, Registry: what each holds, the one it waits on marked in words and by its border. */
function Responsibility({ data, viewer, again }) {
  const k = data.case;
  const active = activeParty(k);
  const f = incorporationFiling(data);
  const founder = (Array.isArray(data.people) ? data.people : []).find((p) => p.role === 'founder');
  const now = (party) => (active === party ? <Pill tone="amber" glyph="◷">Waiting here</Pill> : null);
  const asks = (party) => {
    const list = openRequestsOf(data, party);
    if (!list) return <DataState state="unavailable" what="The requests" claim="This is not a claim that none is open." onRetry={again} retryLabel="Try again" />;
    return list.length
      ? <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[13px] text-axal-ink dark:text-gray-100">{list.map((r) => <li key={r.uid}>{r.title}{r.due_on ? ` · due ${dayText(r.due_on)}` : ''}</li>)}</ul>
      : <p className={LINE}>No open request.</p>;
  };
  const clock = (party) => {
    const d = daysText(k.clocks?.days?.[party]);
    return <p className={SUB}>{d ? `Has held the case for ${d}${k.clocks?.clocks_complete === false ? ' since its clocks began' : ''}` : 'Time held not recorded'}</p>;
  };
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-3" data-testid="formation-columns">
      <Block title="Founder" right={now('founder')} active={active === 'founder'} testId="formation-column-founder">
        <p className={LINE}><b>{founder ? nameOf(founder.user_id, data, null, viewer) : data.access === 'counts' ? 'Name not shown to you' : 'Not recorded'}</b></p>
        {k.legacy && openRequestsOf(data, 'founder')?.length === 0 ? <p className={LINE}>A legacy order has no request record.</p> : asks('founder')}
        {clock('founder')}
      </Block>
      <Block title="Partner" right={now('partner')} active={active === 'partner'} testId="formation-column-partner">
        {k.legacy ? <p className={LINE}>No partner · recorded by the formation desk</p> : (
          <>
            <p className={LINE}><b>{partnerText(k) || 'No partner yet'}</b></p>
            {k.partner_id == null && k.partner_offer_returned ? <p className={LINE}>The last offer was declined or expired.</p> : null}
            {asks('partner')}{clock('partner')}
          </>
        )}
      </Block>
      <Block title="Registry" right={now('registry')} active={active === 'registry'} ok={Array.isArray(data.filings)} what="The filings" onRetry={again} testId="formation-column-registry">
        <p className={LINE}><b>{f?.authority_name || 'Authority not recorded'}</b></p>
        {f ? (
          <p className={LINE}>{FILING_STATES[f.state]?.label || words(f.state)}{f.submitted_on ? ` · submitted ${dayText(f.submitted_on)}` : ''}{Number.isFinite(f.days_since_submitted) ? ` · ${daysText(f.days_since_submitted)}` : ''}</p>
        ) : <p className={LINE}>{k.legacy && k.stage === 'registered' ? 'The order was recorded as filed.' : 'Nothing submitted yet.'}</p>}
        {f?.registration_number
          ? <p className={LINE}>Registration number <span className={MONO}>{f.registration_number}</span></p>
          : k.legacy || f?.state === 'accepted' ? <p className="m-0 text-[13px] font-bold text-axal-ink dark:text-gray-100" data-testid="formation-number-missing">Registration number not recorded</p> : null}
        {legacyFactsMissing(data) ? <p className={SUB}>The registry date is not recorded either.</p> : null}
        <p className={SUB}>A registry is never a user. Each event here is recorded by a named person.</p>
      </Block>
    </div>
  );
}

const EVIDENCE = {
  stored: ['green', '✓', 'Stored'], missing: ['amber', '▲', 'Missing'], not_started: ['muted', '○', 'Not started'],
  hidden: ['muted', '⊘', 'Not shown to you'],
};
const STAGE_COLS = [
  { key: 'stage', label: 'Stage' }, { key: 'role', label: 'Responsible' }, { key: 'owner', label: 'Named owner' },
  { key: 'evidence', label: 'Evidence' }, { key: 'completed', label: 'Completed' },
];

function Stages({ data, viewer, again }) {
  const phone = usePhoneWidth();
  const k = data.case;
  const rows = stageGrid(data);
  const nr = <StateChip kind="not_recorded" />;
  return (
    <Block title="Eleven stages · from the playbook" ok={rows !== null} what="The stages" onRetry={again} flush={!k.legacy} testId="formation-stages">
      {k.legacy ? (
        <>
          <p className={LINE}><StateChip kind="not_applicable" /></p>
          <p className={LINE}>A legacy order has two steps, packet ready and filed. The eleven stages were never recorded for it.</p>
        </>
      ) : (
        <>
          <Rows phone={phone} caption="The case’s eleven stages" testId="formation-stage-grid" cols={STAGE_COLS} rows={(rows || []).map((r) => ({
            key: r.n, current: r.state === 'current', testId: `formation-stage-${r.n}`,
            cells: {
              stage: <span className="flex flex-wrap items-center gap-2"><span className={MONO}>{r.n}</span>{r.name}{r.state === 'current' ? <Pill tone="violet" glyph="●">Now</Pill> : null}</span>,
              role: r.role ? partyLabel(r.role) : nr,
              owner: r.owner != null ? nameOf(r.owner, data, null, viewer) : r.role && data.access === 'counts' ? 'Not shown to you' : r.state === 'ahead' ? <StateChip kind="not_recorded" label="Not assigned" /> : nr,
              evidence: EVIDENCE[r.evidence] ? <Pill tone={EVIDENCE[r.evidence][0]} glyph={EVIDENCE[r.evidence][1]}>{EVIDENCE[r.evidence][2]}</Pill> : nr,
              completed: r.completed ? <span className={MONO}>{dayText(r.completed)}</span> : r.state === 'current' ? 'In progress' : r.state === 'ahead' ? 'Not started' : nr,
            },
          }))} />
          <p className={`${SUB} px-4 py-3`}>The case records its own steps, grouped here under the playbook’s stages. Stages 2 to 6 have no record of their own.</p>
        </>
      )}
    </Block>
  );
}

const TABS = [
  { key: 'timeline', label: 'Timeline', part: 'timeline' }, { key: 'people', label: 'People and ownership', part: 'people' },
  { key: 'filings', label: 'Filings', part: 'filings' }, { key: 'documents', label: 'Documents', part: 'documents' },
  { key: 'requests', label: 'Requests', part: 'requests' }, { key: 'fees', label: 'Fee lines' }, { key: 'choice', label: 'Choice record' },
];

function Records(ctx) {
  const { data, again } = ctx;
  const [tab, setTab] = useState('timeline');
  const Panel = PANELS[tab];
  const t = TABS.find((x) => x.key === tab);
  const ok = tab === 'fees' ? Array.isArray(data.fee_lines?.catalogue) : tab === 'choice' ? data.choice !== undefined : countOf(data[t.part]) !== null;
  // People and ownership is two lists that can hold the same person, so its tab gives no one count.
  const n = (x) => (x.key === 'fees' ? countOf(data.fee_lines?.catalogue) : x.part && x.key !== 'people' ? countOf(data[x.part]) : null);
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="What is recorded on this case" className="relative flex gap-2 overflow-x-auto pb-1 lg:flex-wrap" data-testid="formation-case-tabs">
        {TABS.map((x) => <Chip key={x.key} on={tab === x.key} onClick={() => setTab(x.key)} testId={`formation-case-tab-${x.key}`}>{x.label}{n(x) !== null ? <span className="font-mono tabular-nums">{n(x)}</span> : null}</Chip>)}
      </div>
      <Block title={t.label} ok={ok} onRetry={again} flush testId={`formation-panel-${tab}`}>{ok ? <Panel {...ctx} /> : null}</Block>
    </div>
  );
}

const NOTE = `${SUB} px-4 py-3`;

function Timeline({ data, viewer }) {
  const rows = newestFirst(data.timeline);
  if (!rows.length) return <p className={NOTE}>No event is recorded on this case · a measured 0</p>;
  return (
    <>
      <ol className="m-0 flex list-none flex-col p-0">
        {rows.map((e) => {
          const l = eventLine(e, data, null, viewer);
          return (
            <li key={e.id} className="flex flex-col gap-1 border-b border-axal-hairline px-4 py-2.5 dark:border-gray-800 sm:flex-row sm:gap-4" data-testid={`formation-event-${e.id}`}>
              <span className={`${MONO} shrink-0 sm:w-44`}>{stampText(e.at) || 'Time not recorded'}</span>
              <span className="min-w-0 text-[13px] text-axal-ink dark:text-gray-100"><b>{l.who}</b> {l.what}.{l.extra ? <span className={`block break-words ${SUB}`}>{l.extra}</span> : null}</span>
            </li>
          );
        })}
      </ol>
      <p className={NOTE}>Newest first · {rows.length} of {rows.length} events</p>
    </>
  );
}

const hidden = (n, one, many, which) => (
  <div className="px-4 py-3" data-testid={`formation-${which}-count`}>
    <p className={LINE}><b>{some(n, one, many)}</b></p>
    <p className={SUB}>Only the case’s HQ owner and Super Admins read them. Every such read is logged.</p>
  </div>
);

function People({ data, phone, again }) {
  if (!Array.isArray(data.people)) {
    return <>{hidden(countOf(data.people), 'person', 'people', 'people')}{hidden(countOf(data.participants), 'director or owner', 'directors and owners', 'participants')}</>;
  }
  return (
    <>
      <Rows phone={phone} caption="People" testId="formation-people" empty="No person is on this read." cols={[{ key: 'name', label: 'Person' }, { key: 'role', label: 'Role on the case' }]}
        rows={data.people.map((p) => ({ key: `${p.role}-${p.user_id}`, cells: { name: p.name || <StateChip kind="not_recorded" label="Name not recorded" />, role: p.role === 'founder' ? 'Founder' : 'HQ owner' } }))} />
      <Participants data={data} phone={phone} again={again} />
      <p className={NOTE}>No identity document is stored on a case. Birth dates, nationalities and addresses are not sent to this page.</p>
    </>
  );
}

const PARTICIPANT_COLS = [
  { key: 'name', label: 'Director or owner' }, { key: 'roles', label: 'Roles' }, { key: 'share', label: 'Ownership' },
  { key: 'verified', label: 'Verification' }, { key: 'consent', label: 'Consent to act' },
];

/** D11177: the directors and owners on the case. A reply without them is unavailable, which is not "none recorded". */
function Participants({ data, phone, again }) {
  const list = data.participants;
  if (!Array.isArray(list)) {
    return (
      <div className="border-t border-axal-hairline px-4 py-3 dark:border-gray-700" data-testid="formation-participants-unavailable">
        <DataState size="block" state="unavailable" what="The directors and owners" claim="This is not a claim that none is recorded." onRetry={again} retryLabel="Try again" />
      </div>
    );
  }
  return (
    <div className="border-t border-axal-hairline dark:border-gray-700">
      <Rows phone={phone} caption="Directors and owners" testId="formation-participants" empty="No director or owner is recorded on this case · a measured 0" cols={PARTICIPANT_COLS}
        rows={list.map((p) => {
          const v = VERIFICATION[p.verification_state];
          return {
            key: p.uid, testId: `formation-participant-${p.uid}`,
            cells: {
              name: <span className="flex flex-col"><span>{p.name || <StateChip kind="not_recorded" label="Name not recorded" />}</span><span className={SUB}>{p.is_entity ? 'Entity' : 'Person'}</span></span>,
              roles: p.roles?.length ? p.roles.map((r, i) => (i ? words(r).toLowerCase() : words(r))).join(', ') : <StateChip kind="not_recorded" label="No role recorded" />,
              share: shareText(p.ownership_bps) ? <span className={MONO}>{shareText(p.ownership_bps)}</span> : <StateChip kind="not_recorded" />,
              verified: <Pill tone={v?.tone} glyph={v?.glyph}>{v?.label || words(p.verification_state) || 'Not recorded'}</Pill>,
              consent: p.consent_to_act_at ? <span className={MONO}>{dayText(p.consent_to_act_at)}</span> : <StateChip kind="not_recorded" label="No consent recorded" />,
            },
          };
        })} />
    </div>
  );
}

function Filings({ data, phone }) {
  const nr = <StateChip kind="not_recorded" />;
  return (
    <>
      <Rows phone={phone} caption="Filings" testId="formation-filings-table" empty="No filing is on this case · a measured 0"
        cols={[{ key: 'kind', label: 'Kind' }, { key: 'authority', label: 'Authority' }, { key: 'reference', label: 'Reference' }, { key: 'submitted', label: 'Submitted' }, { key: 'outcome', label: 'Outcome' }, { key: 'number', label: 'Registration number' }]}
        rows={data.filings.map((f) => ({
          key: f.uid,
          cells: {
            kind: `${FILING_KINDS[f.kind] || words(f.kind)} · attempt ${f.attempt}`,
            authority: f.authority_name || nr,
            reference: f.reference ? <span className={MONO}>{f.reference}</span> : nr,
            submitted: f.submitted_on ? <span className={MONO}>{dayText(f.submitted_on)}</span> : <StateChip kind="not_recorded" label="Not submitted" />,
            outcome: <span className="flex flex-col items-start gap-1"><Pill tone={FILING_STATES[f.state]?.tone} glyph={FILING_STATES[f.state]?.glyph}>{FILING_STATES[f.state]?.label || words(f.state)}</Pill>{f.decided_on ? <span className={SUB}>{dayText(f.decided_on)}</span> : null}{f.rejection_reason ? <span className={SUB}>{f.rejection_reason}</span> : null}{f.recorded_after_the_fact ? <span className={SUB}>Recorded after the fact</span> : null}</span>,
            number: f.registration_number ? <span className={MONO}>{f.registration_number}</span> : nr,
          },
        }))} />
      <p className={NOTE}>A registration number or a registry date appears only when a named person records it.</p>
    </>
  );
}

function Documents({ data, phone }) {
  if (!Array.isArray(data.documents)) return hidden(countOf(data.documents), 'document', 'documents', 'documents');
  return (
    <>
      <Rows phone={phone} caption="Documents" testId="formation-documents" empty="No document is on this case · a measured 0"
        cols={[{ key: 'class', label: 'Class' }, { key: 'doc', label: 'Document' }, { key: 'who', label: 'Who may see it' }, { key: 'at', label: 'Added' }]}
        rows={data.documents.map((d) => ({ key: d.uid, cells: { class: DOCUMENT_CLASSES[d.class] || words(d.class), doc: <span className={MONO}>{d.document_id}</span>, who: VISIBLE_TO[d.visible_to] || words(d.visible_to), at: <span className={MONO}>{dayText(d.created_at) || 'Not recorded'}</span> } }))} />
      <p className={NOTE}>No identity document is held here.</p>
    </>
  );
}

function Requests({ data, viewer, phone }) {
  return (
    <Rows phone={phone} caption="Requests" testId="formation-requests" empty="No request is on this case · a measured 0"
      cols={[{ key: 'title', label: 'For' }, { key: 'by', label: 'Asked by' }, { key: 'of', label: 'Of' }, { key: 'due', label: 'Due' }, { key: 'state', label: 'State' }]}
      rows={data.requests.map((r) => {
        const s = REQUEST_STATES[r.state];
        return {
          key: r.uid,
          cells: {
            title: <span className="flex flex-col"><span>{r.title}</span><span className={SUB}>{REQUEST_KINDS[r.kind] || words(r.kind)}</span></span>,
            by: r.asked_by_user_id != null ? `${partyLabel(r.asked_by_party)} · ${nameOf(r.asked_by_user_id, data, null, viewer)}` : partyLabel(r.asked_by_party),
            of: partyLabel(r.asked_of_party),
            due: r.due_on ? <span className={MONO}>{dayText(r.due_on)}</span> : <StateChip kind="not_recorded" label="No due date" />,
            state: <Pill tone={s?.tone} glyph={s?.glyph}>{s?.label || words(r.state)}</Pill>,
          },
        };
      })} />
  );
}

function Fees({ data, phone }) {
  const order = data.fee_lines.order;
  return (
    <>
      <Rows phone={phone} caption="Fee lines" testId="formation-fees" empty="The case’s form has no fee line in the catalogue."
        cols={[{ key: 'line', label: 'Line' }, { key: 'payee', label: 'Payee' }, { key: 'by', label: 'Collected by' }, { key: 'amount', label: 'Amount' }, { key: 'checked', label: 'Source checked' }]}
        rows={data.fee_lines.catalogue.map((l) => ({ key: l.line_key, cells: {
          line: l.label, payee: l.payee, by: l.collected_by === 'axal' ? 'Axal' : words(l.collected_by),
          amount: l.amount_cents == null ? <StateChip kind="not_recorded" /> : <span className={MONO}>{moneyText(l.amount_cents, l.currency)}</span>,
          checked: l.checked_on ? <span className={MONO}>{dayText(l.checked_on)}</span> : <StateChip kind="not_recorded" />,
        } }))} />
      <p className={NOTE} data-testid="formation-order">
        {order ? <>Order {order.incorporation_id} · {order.amount_cents == null ? 'amount not recorded' : moneyText(order.amount_cents, order.currency)} · {words(order.status).toLowerCase()}. </> : 'No order is on this case. '}
        Each amount stays in its own currency; there is no total across currencies.
      </p>
    </>
  );
}

function answerRows(answers) {
  if (!answers || typeof answers !== 'object') return [];
  return Object.entries(answers).filter(([, v]) => v !== null && v !== '').map(([k, v]) => [words(k), typeof v === 'object' ? JSON.stringify(v) : v === true ? 'Yes' : v === false ? 'No' : String(v)]);
}

function ChoiceRecord({ data }) {
  const c = data.choice;
  if (!c) return <p className={NOTE}><StateChip kind="not_recorded" /> No answer is recorded on this case.</p>;
  const rows = answerRows(c.answers);
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3">
      <p className={LINE}>Recorded {stampText(c.recorded_at) || 'at a time not recorded'} · case revision <span className={MONO}>{c.case_revision}</span></p>
      {data.access === 'counts' ? <p className={SUB}>Only the case’s HQ owner and Super Admins read the answers.</p> : rows.length ? (
        <dl className="m-0 grid grid-cols-1 gap-2 sm:grid-cols-2">{rows.map(([k, v]) => <div key={k} className="min-w-0"><dt className={EYE}>{k}</dt><dd className="m-0 break-words text-[13px] text-axal-ink dark:text-gray-100">{v}</dd></div>)}</dl>
      ) : <p className={LINE}><StateChip kind="not_recorded" /> The answers are empty.</p>}
      <p className={SUB}>Read only. The founder records the choice.</p>
    </div>
  );
}

const PANELS = { timeline: Timeline, people: People, filings: Filings, documents: Documents, requests: Requests, fees: Fees, choice: ChoiceRecord };
