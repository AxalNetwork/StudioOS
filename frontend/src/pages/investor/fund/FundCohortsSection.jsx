// D9813 (#9813): Axal VC Fund › Cohorts, the investor side of Investor cohort access — canvas `Axal VC Fund v2
// and LP Workspace Investor Cohorts`, VF-19 to VF-26 (D6127-p3; owner answers Q1–Q3 all A). A section of
// /spinout-lab/investor-workspace with tab anchors: `#cohorts` lists the open grants (VF-19), `#cohorts/<id>` one
// cohort's ventures (VF-20) with the introduction request sheet (VF-21), a bottom sheet on a phone (VF-24C).
// Reads `investorCohortsMeApi`; the words are `fundCohortsModel.js`. No Eadwyn rail on this route (D6127); the
// intro-message draft is drawn ◇ until its backend lands (#9815), never a working control.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import Sheet from '../../../ui/Sheet.jsx';
import { StateChip } from '../../../ui/Honesty.jsx';
import { investorCohortsMeApi } from '../../../lib/api/investorCohortsMe.js';
import { CARD, LBL } from './FundWorkspaceSupport';
import {
  cardOf, cohortHash, cohortLink, countLine, grantRow, introFailure, introState, messageCheck, readProblem,
  scopeWords, weekCell, weekSummary,
} from './fundCohortsModel.js';

const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-gray-300 bg-white px-3 py-2 text-[13px] font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const PRIMARY = 'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-violet-600 px-3 py-2 text-[13px] font-semibold text-white hover:bg-violet-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-violet-600 dark:hover:bg-violet-500';
const LINK = 'inline-flex min-h-[44px] items-center text-[12.5px] font-bold text-violet-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 dark:text-violet-300';
const MUTED = 'text-[12.5px] text-gray-600 dark:text-gray-400';
const PILL = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] font-bold';
const TONE = {
  ok: `${PILL} border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300`,
  wait: `${PILL} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300`,
  declined: `${PILL} border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300`,
};
const GLYPH = { ok: '✓', wait: '◷', declined: '⊘' };
/** A state with a word and a shape, never colour alone. */
const Pill = ({ tone, children, testid }) => (
  tone === 'nr'
    ? <StateChip kind="not_recorded" label={children} data-testid={testid} />
    : <span className={TONE[tone] || TONE.declined} data-testid={testid}><span aria-hidden="true">{GLYPH[tone] || '○'}</span>{children}</span>
);
/** ◇ Needs backend work: drawn once where a value or control waits on #9815. */
export const Pending = ({ children }) => (
  <span className="inline-flex items-center gap-1 rounded-md border border-dashed border-gray-300 px-1.5 py-0.5 text-[10.5px] font-semibold text-gray-500 dark:border-gray-600 dark:text-gray-400" title="Needs backend work">
    <span aria-hidden="true">◇</span>{children}
  </span>
);
const NotInGrant = ({ children }) => <StateChip kind="not_applicable" label={children} className="border-[1.5px] border-dashed border-gray-300 dark:border-gray-600" />;

/** A refusal, a failed read or an invalid link (VF-23): its words, who can fix it, and its own action. */
export function Problem({ p, onRetry, testid = 'cohorts-problem' }) {
  const refused = p.kind === 'refused' || p.kind === 'invalid';
  return (
    <div className={`${CARD} p-4`} data-testid={testid} role={refused ? 'status' : 'alert'}>
      <div className="flex flex-wrap items-center gap-2">
        <StateChip kind={refused ? 'refused' : 'unavailable'} />
        <h3 className="text-[14px] font-bold text-gray-900 dark:text-gray-100">{p.title}</h3>
      </div>
      <p className={`mt-1 ${MUTED}`}>{p.detail}</p>
      {p.who ? <p className="mt-1 text-[12px] font-semibold text-gray-700 dark:text-gray-300">{p.who}</p> : null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {p.action ? (p.action.to.startsWith('#')
          ? <a className={BTN} href={p.action.to}>{p.action.label}</a>
          : <Link className={BTN} to={p.action.to}>{p.action.label}</Link>) : null}
        {p.code === 'nda_required' ? <Pending>sign link</Pending> : null}
        {p.kind === 'unavailable' && onRetry ? <button type="button" className={BTN} onClick={onRetry}>Try again</button> : null}
      </div>
    </div>
  );
}

const Head = ({ children, sub }) => (
  <div className="mb-3">
    <h2 className="text-[17px] font-extrabold text-gray-900 dark:text-gray-100" data-section-heading="" tabIndex={-1}>{children}</h2>
    {sub ? <p className={`mt-0.5 ${MUTED}`}>{sub}</p> : null}
  </div>
);

/** VF-19: one row per open grant, with Open ventures as its primary once the NDA is signed. */
export function GrantRow({ g, today }) {
  const r = grantRow(g, today);
  return (
    <article className={`${CARD} grid gap-3 p-4 lg:grid-cols-[240px_minmax(0,1fr)_minmax(0,1fr)_220px] lg:items-start`} data-testid={`cohort-grant-${r.id}`} aria-label={r.label}>
      <div className="min-w-0">
        <h3 className="text-[15px] font-bold text-gray-900 dark:text-gray-100">{r.label}</h3>
        <div className="mt-1 flex flex-wrap items-center gap-1.5"><Pill tone={r.state.tone}>{r.state.text}</Pill></div>
        <p className="mt-1 text-[11.5px] text-gray-500 dark:text-gray-400">Cohort dates <Pending>read change</Pending></p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px] text-gray-700 dark:text-gray-300">
        <dt className={LBL}>NDA</dt><dd><Pill tone={r.nda.tone}>{r.nda.text}</Pill></dd>
        <dt className={LBL}>Signed on</dt><dd><Pending>read change</Pending></dd>
        <dt className={LBL}>Shares</dt>
        <dd>{r.shares.length ? r.shares.join(' · ') : 'Founder names and introductions only'}</dd>
      </dl>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px] text-gray-700 dark:text-gray-300">
        <dt className={LBL}>Access granted</dt><dd>{r.granted || <StateChip kind="not_recorded" />}</dd>
        <dt className={LBL}>Last day</dt>
        <dd>{r.last ? <>{r.last} <span className="text-gray-500 dark:text-gray-400">inclusive{r.left ? ` · ${r.left}` : ''}</span></> : <StateChip kind="not_recorded" />}</dd>
        <dt className={LBL}>Ventures</dt><dd className="text-gray-500 dark:text-gray-400">shown after opening <Pending>count on /me</Pending></dd>
      </dl>
      <div className="flex flex-col items-start gap-1 lg:items-end">
        {r.open && r.id != null
          ? <a className={PRIMARY} href={cohortLink(r.id)} data-testid={`cohort-open-${r.id}`}>Open ventures</a>
          : (
            <>
              <span className="text-[12.5px] font-semibold text-gray-800 dark:text-gray-200" data-testid={`cohort-wait-${r.id}`}><span aria-hidden="true">✉ </span>{r.waitText}</span>
              <Pending>Sign the NDA · sign link on /me</Pending>
            </>
          )}
      </div>
    </article>
  );
}

/** VF-19, VF-22 (none shared), VF-23 and VF-23B (refusals), VF-23C (loading). */
export function CohortsListView({ read, today, onRetry }) {
  return (
    <div data-testid="cohorts-list">
      <Head sub="HQ shares a Lab cohort with you. You read what the grant shares after you sign its NDA.">Cohorts shared with you</Head>
      {read.kind === 'loading' ? <p className={MUTED} role="status" data-testid="cohorts-loading">Reading your cohorts…</p> : null}
      {read.kind === 'failed' ? <Problem p={read.problem} onRetry={onRetry} /> : null}
      {read.kind === 'ready' && !read.items.length ? (
        <div className={`${CARD} p-4`} data-testid="cohorts-empty">
          <p className="text-[14px] font-bold text-gray-900 dark:text-gray-100"><span aria-hidden="true">○ </span>No cohort is shared with you yet</p>
          <p className={`mt-1 ${MUTED}`}>HQ shares a Lab cohort with verified investors.</p>
          <Link className={`mt-2 ${BTN}`} to="/help">Contact HQ</Link>
        </div>
      ) : null}
      {read.kind === 'ready' && read.items.length ? (
        <div className="space-y-3">{read.items.map((g) => <GrantRow key={g.uid || g.cohort?.id} g={g} today={today} />)}</div>
      ) : null}
      {read.kind === 'ready' ? (
        <div className="mt-3 space-y-1.5 text-[12px] text-gray-600 dark:text-gray-400">
          <p><strong className="text-gray-800 dark:text-gray-200">What a grant never shares.</strong> A founder’s email address or phone, a pitch deck or Demo Day material. Contact goes one way: if a founder accepts your request, they write to you first.</p>
          <p><span aria-hidden="true">○ </span>Ended grants are not listed. This list shows open grants only. <Pending>ended grants on /me</Pending></p>
        </div>
      ) : null}
    </div>
  );
}

const WEEK_TONE = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
  grace: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300',
  failed: 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-900/30 dark:text-rose-300',
  pending: 'border-gray-300 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300',
  nr: 'border-dashed border-gray-300 bg-white text-gray-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-400',
};
const WEEK_GLYPH = { ok: '✓', grace: '◐', failed: '✕', pending: '◷', nr: '—' };

/** The Week 1 → n strip: a word and a glyph per week; the deliverables show on hover and on focus. */
export function WeekStrip({ weeks }) {
  const list = Array.isArray(weeks) ? [...weeks].sort((a, b) => Number(a.week) - Number(b.week)) : [];
  if (!list.length) return <p className="text-[12px] text-gray-500 dark:text-gray-400" data-testid="weeks-none"><span aria-hidden="true">○ </span>No week recorded yet</p>;
  const cells = list.map(weekCell);
  return (
    <div>
      <div role="list" aria-label={`Weekly progress, Week ${cells[0].week} to Week ${cells[cells.length - 1].week}`} className="flex gap-1 overflow-x-auto pb-1 sm:grid sm:grid-cols-7 sm:overflow-visible" data-testid="week-strip">
        {cells.map((c) => (
          <span key={c.week} role="listitem" tabIndex={0} aria-label={c.name} title={`Week ${c.week} · ${c.word} · ${c.of}`}
            className={`group relative flex min-h-[44px] min-w-[64px] flex-1 flex-col sm:min-w-0 items-start rounded-md border px-1.5 py-1 text-[11px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 ${WEEK_TONE[c.tone]}`}>
            <b className="text-[10.5px]">W{c.week}</b>
            <span><span aria-hidden="true">{WEEK_GLYPH[c.tone]} </span>{c.word}</span>
            <span aria-hidden="true" className="pointer-events-none absolute left-0 top-full z-10 mt-1 hidden whitespace-nowrap rounded-md bg-gray-900 px-2 py-1 text-[11px] font-medium text-white group-hover:block group-focus:block dark:bg-gray-100 dark:text-gray-900">{c.of}</span>
          </span>
        ))}
      </div>
      <p className="mt-1 text-[11.5px] text-gray-500 dark:text-gray-400">{weekSummary(list)} · Week {cells[0].week} → Week {cells[cells.length - 1].week} recorded</p>
    </div>
  );
}

/** One founder's card (VF-20, VF-20B): only the fields `cardOf` keeps are ever drawn. */
export function VentureCard({ v: raw, scope, onAsk, askRef }) {
  const v = cardOf(raw);
  const sum = scope.includes('summary');
  const wk = scope.includes('weekly_progress');
  const name = v.founder_name || null;
  const intro = introState(v.intro);
  const venture = v.venture;
  return (
    <article className={`${CARD} flex flex-col gap-2 p-4`} data-testid={`venture-${v.founder_user_id}`} aria-label={name || 'Founder'}>
      {!sum ? (
        <>
          <span className="text-[11.5px] font-semibold text-gray-500 dark:text-gray-400">Founder</span>
          <h3 className="text-[15px] font-bold text-gray-900 dark:text-gray-100">{name || <StateChip kind="not_recorded" label="Name not recorded" />}</h3>
          <p><NotInGrant>Summary is not in this grant</NotInGrant></p>
        </>
      ) : !venture ? (
        <>
          <span className="text-[11.5px] font-semibold text-gray-500 dark:text-gray-400">{name || <StateChip kind="not_recorded" label="Name not recorded" />}</span>
          <h3 className="text-[15px] font-bold"><StateChip kind="not_recorded" label="Venture not recorded yet" /></h3>
          <p className={MUTED}>The founder has no venture on the platform yet.</p>
        </>
      ) : (
        <>
          <span className="text-[11.5px] font-semibold text-gray-500 dark:text-gray-400">{name || <StateChip kind="not_recorded" label="Name not recorded" />}</span>
          <h3 className="text-[15px] font-bold text-gray-900 dark:text-gray-100">{venture.name || <StateChip kind="not_recorded" label="Name not recorded" />}</h3>
          <p className={MUTED}>{venture.tagline || <StateChip kind="not_recorded" label="Tagline not recorded" />}</p>
          <div className="flex flex-wrap gap-2 text-[12px] text-gray-700 dark:text-gray-300">
            <span className="rounded-md border border-gray-200 px-2 py-0.5 dark:border-gray-700"><span className="text-gray-500 dark:text-gray-400">Sector </span>{venture.sector || <i className="not-italic text-gray-500 dark:text-gray-400">Not recorded</i>}</span>
            <span className="rounded-md border border-gray-200 px-2 py-0.5 dark:border-gray-700"><span className="text-gray-500 dark:text-gray-400">Stage </span>{venture.stage || <i className="not-italic text-gray-500 dark:text-gray-400">Not recorded</i>}</span>
          </div>
        </>
      )}
      {wk ? <WeekStrip weeks={v.weeks} /> : <p><NotInGrant>Weekly progress is not in this grant</NotInGrant></p>}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-2 dark:border-gray-800" data-testid={`intro-${v.founder_user_id}`}>
        {intro.ask ? (
          <>
            <span className="text-[12px] text-gray-500 dark:text-gray-400">{intro.text}</span>
            <button type="button" ref={askRef} className={BTN} onClick={() => onAsk?.(v)} data-testid={`ask-${v.founder_user_id}`}>Ask for an introduction</button>
          </>
        ) : (
          <span className="flex flex-col gap-0.5">
            <Pill tone={intro.key === 'accepted' ? 'ok' : intro.key === 'declined' ? 'declined' : 'wait'}>{intro.text}</Pill>
            {intro.key === 'pending' ? <span className="text-[11.5px] text-gray-500 dark:text-gray-400">Asked on <Pending>read change: not on the ventures read</Pending> · {intro.sub}</span> : null}
            {intro.sub && intro.key !== 'pending' ? <span className="text-[11.5px] text-gray-500 dark:text-gray-400">{intro.sub}</span> : null}
          </span>
        )}
      </div>
    </article>
  );
}

/** VF-20: a cohort's head and its cards; VF-23C holds the count and the Ask buttons back while reading. */
export function CohortVenturesView({ grant, read, today, onRetry, onAsk, notice, askRefs }) {
  const g = grant ? grantRow(grant, today) : null;
  const scope = read.kind === 'ready' ? (read.value.scope || []) : (grant?.scope || []);
  const label = (read.kind === 'ready' && read.value.cohort?.label) || g?.label || 'Spin-Out Lab cohort';
  const shares = scopeWords(scope);
  return (
    <div data-testid="cohort-ventures">
      <a className={LINK} href="#cohorts">← Cohorts</a>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[17px] font-extrabold text-gray-900 dark:text-gray-100" data-section-heading="" tabIndex={-1}>{label}</h2>
          <p className={MUTED}>
            Shares {shares.length ? shares.join(' · ') : 'founder names and introductions only'}
            {g?.last ? <> · last day of access <b className="text-gray-900 dark:text-gray-100">{g.last}</b>{g.left ? ` (${g.left})` : ''}</> : null}
          </p>
        </div>
        {read.kind === 'ready' ? <p className="text-[13px] font-semibold text-gray-800 dark:text-gray-200" data-testid="cohort-count">{countLine(read.value.ventures)}</p> : null}
      </div>
      {notice ? <p role="status" className="mb-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-[12.5px] text-gray-800 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200" data-testid="cohort-notice">{notice}</p> : null}
      {read.kind === 'loading' ? (
        <div data-testid="ventures-loading" role="status">
          <p className={MUTED}>Reading the ventures…</p>
          <div className="mt-2 grid gap-3 md:grid-cols-2" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => <div key={i} className={`${CARD} h-44 animate-pulse bg-gray-100 dark:bg-gray-800`} />)}
          </div>
        </div>
      ) : null}
      {read.kind === 'failed' ? <Problem p={read.problem} onRetry={onRetry} testid="ventures-problem" /> : null}
      {read.kind === 'ready' && !read.value.ventures?.length ? (
        <div className={`${CARD} p-4`} data-testid="ventures-empty">
          <p className="text-[14px] font-bold text-gray-900 dark:text-gray-100"><span aria-hidden="true">○ </span>No ventures to show in this cohort yet</p>
          <p className={`mt-1 ${MUTED}`}>Ventures appear once their founders start Week 1.</p>
          <a className={`mt-2 ${BTN}`} href="#cohorts">← Cohorts</a>
        </div>
      ) : null}
      {read.kind === 'ready' && read.value.ventures?.length ? (
        <div className="grid gap-3 md:grid-cols-2">
          {read.value.ventures.map((v) => (
            <VentureCard key={v.founder_user_id} v={v} scope={scope} onAsk={onAsk}
              askRef={(el) => { if (askRefs) askRefs.current[v.founder_user_id] = el; }} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** VF-21, VF-21B, VF-24C: the request sheet. The text stays on every failure; one press sends one request. */
export function IntroSheet({ cohortLabel, founder, form, onText, onSend, onClose }) {
  const name = founder?.founder_name || 'this founder';
  const v = founder?.venture;
  const check = messageCheck(form.text);
  const blocked = form.busy || !!check.over;
  return (
    <Sheet
      title={`Ask ${name} for an introduction`}
      eyebrow={`Introduction request · ${cohortLabel}`}
      sub={v?.name ? [v.name, v.sector, v.stage].filter(Boolean).join(' · ') : undefined}
      width={560}
      phone="sheet"
      onClose={onClose}
      testId="intro-sheet"
      footer={(
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="button" className={PRIMARY} disabled={blocked} aria-disabled={blocked} onClick={onSend} data-testid="intro-send">
            {form.busy ? 'Sending…' : 'Send request'}
          </button>
        </div>
      )}
    >
      <div className="space-y-3 px-5 py-4 text-[13px] text-gray-700 dark:text-gray-300">
        <p className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 dark:border-gray-800 dark:bg-gray-900">
          The founder is told you asked. They can accept or decline. Your email address goes to them only if they accept, and they write first. You never receive their address here.
        </p>
        <label className="block text-[12.5px] font-semibold text-gray-800 dark:text-gray-200" htmlFor="intro-message">Message (optional)</label>
        <textarea id="intro-message" rows={5} value={form.text} onChange={(e) => onText(e.target.value)} placeholder="Say why you would like to meet (optional)"
          aria-describedby="intro-count intro-rule" aria-invalid={check.over ? true : undefined}
          className={`block w-full rounded-lg border bg-white px-3 py-2 text-[13px] text-gray-900 dark:bg-gray-900 dark:text-gray-100 ${check.over ? 'border-rose-400 dark:border-rose-500' : 'border-gray-300 dark:border-gray-600'}`}
          data-testid="intro-message" />
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-gray-500 dark:text-gray-400">
          <span id="intro-rule">One request per founder on this grant.</span>
          <span id="intro-count" aria-live="polite" className={check.over ? 'font-bold text-rose-700 dark:text-rose-300' : ''} data-testid="intro-count">{check.count}</span>
        </div>
        {check.error ? <p role="alert" className="text-[12.5px] font-semibold text-rose-700 dark:text-rose-300" data-testid="intro-too-long"><span aria-hidden="true">✕ </span>{check.error}</p> : null}
        {!form.text ? (
          <div className="rounded-lg border border-dashed border-gray-300 p-2.5 text-[12px] text-gray-600 dark:border-gray-600 dark:text-gray-400" data-testid="intro-eadwyn">
            <span className="font-semibold text-gray-800 dark:text-gray-200">Eadwyn · draft a message</span> <Pending>Eadwyn draft route</Pending>
            <p className="mt-1">Not a control yet: no draft is made. When it lands, a draft fills the box only after you press Accept, and nothing is sent until you press Send request.</p>
          </div>
        ) : null}
        {form.error ? (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-800 dark:border-rose-900 dark:bg-rose-900/20 dark:text-rose-200" data-testid="intro-error">
            <p className="font-semibold">{form.error.title}</p>
            <p className="text-[12px]">{form.error.detail}</p>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

/** The section: reads the grants, and the ventures of the cohort the hash names. */
export default function FundCohortsSection({ client = investorCohortsMeApi, now = today }) {
  const { hash } = useLocation();
  const where = cohortHash(hash);
  const [grants, setGrants] = useState({ kind: 'loading' });
  const [ventures, setVentures] = useState({ kind: 'loading' });
  const [asking, setAsking] = useState(null);
  const [form, setForm] = useState({ text: '', busy: false, error: null });
  const [notice, setNotice] = useState('');
  const askRefs = useRef({});

  const readGrants = useCallback(() => {
    setGrants({ kind: 'loading' });
    return client.grants()
      .then((r) => setGrants({ kind: 'ready', items: Array.isArray(r?.items) ? r.items : [] }))
      .catch((e) => setGrants({ kind: 'failed', problem: readProblem(e, 'grants') }));
  }, [client]);
  const readVentures = useCallback((id) => {
    setVentures({ kind: 'loading' });
    return client.ventures(id)
      .then((value) => setVentures({ kind: 'ready', value: { ...value, ventures: Array.isArray(value?.ventures) ? value.ventures : [] } }))
      .catch((e) => setVentures({ kind: 'failed', problem: readProblem(e, 'ventures') }));
  }, [client]);
  useEffect(() => { readGrants(); }, [readGrants]);
  useEffect(() => {
    setNotice('');
    if (where.view === 'cohort') readVentures(where.cycleId);
  }, [where.view, where.cycleId, readVentures]);

  const grant = grants.kind === 'ready' ? grants.items.find((g) => String(g?.cohort?.id) === String(where.cycleId)) : null;
  const closeSheet = (focusId) => {
    setAsking(null);
    setForm({ text: '', busy: false, error: null });
    const el = askRefs.current[focusId];
    if (el && typeof el.focus === 'function') setTimeout(() => el.focus(), 0);
  };
  const send = async () => {
    if (!asking || form.busy || messageCheck(form.text).over) return;
    setForm((f) => ({ ...f, busy: true, error: null }));
    const who = asking.founder_name || 'the founder';
    try {
      const r = await client.askIntro(where.cycleId, asking.founder_user_id, form.text);
      setVentures((s) => (s.kind !== 'ready' ? s : {
        ...s,
        value: { ...s.value, ventures: s.value.ventures.map((v) => (v.founder_user_id === asking.founder_user_id ? { ...v, intro: { uid: r?.intro?.uid ?? null, state: 'pending' } } : v)) },
      }));
      setNotice(`Request sent to ${who}.`);
      setAsking(null);
      setForm({ text: '', busy: false, error: null });
    } catch (e) {
      const f = introFailure(e);
      if (f.close) {
        setAsking(null);
        setForm({ text: '', busy: false, error: null });
        setNotice(`${f.title}. ${f.detail}`);
        readVentures(where.cycleId);
      } else setForm((s) => ({ ...s, busy: false, error: f }));
    }
  };

  return (
    <section id="cohorts" aria-label="Cohorts" tabIndex={-1} className="scroll-mt-6 space-y-3" data-testid="fund-cohorts">
      {where.view === 'cohort'
        ? <CohortVenturesView grant={grant} read={ventures} today={now()} onRetry={() => readVentures(where.cycleId)} onAsk={(v) => { setNotice(''); setForm({ text: '', busy: false, error: null }); setAsking(v); }} notice={notice} askRefs={askRefs} />
        : <CohortsListView read={grants} today={now()} onRetry={readGrants} />}
      {asking ? (
        <IntroSheet cohortLabel={(ventures.kind === 'ready' && ventures.value.cohort?.label) || grant?.cohort?.label || 'Spin-Out Lab cohort'}
          founder={cardOf(asking)} form={form} onText={(text) => setForm((f) => ({ ...f, text, error: f.error?.kind === 'too_long' ? null : f.error }))}
          onSend={send} onClose={() => closeSheet(asking.founder_user_id)} />
      ) : null}
    </section>
  );
}

