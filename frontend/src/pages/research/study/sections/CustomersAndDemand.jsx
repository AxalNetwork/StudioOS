/**
 * D7732 (#7732, canvas D7703-p2 RST-09) — Customers and demand: the linked venture's interviews, experiments and
 * demand records, per study segment, read only through `researchStudyVenture.js` (D7722) under Validate's own access
 * and interview-privacy rules. Counts, dates and quotes are drawn exactly as the read returns them; nothing is summed
 * across kinds or currencies. The sample note and limits are the study segment's own fields, saved through its route.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { researchStudyVentureApi } from '../../../../lib/api/researchStudyVenture.js';
import { researchStudiesApi } from '../../../../lib/api/researchStudies.js';
import { formatMinor } from '../../../../lib/money.js';
import { DataState, StateChip } from '../../../../ui/Honesty.jsx';
import { CARD, DD, DT, H2, INPUT, MUTED, PRIMARY, SECONDARY } from '../StudyParts.jsx';
import { segmentBody, segmentDraft, studyHref, ventureCase } from '../studyModel.js';
import {
  DEMAND_KIND_WORDS, DIRECTION_WORDS, blockState, demandSegments, errorState, ventureReadState, withheldWords,
} from '../studyVentureRead.js';

const VALIDATE = '/validate';

export function useVentureRead(read, projectUid, enabled) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({});
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    setState({});
    read(projectUid).then((value) => { if (alive) setState({ value }); }, (error) => { if (alive) setState({ error }); });
    return () => { alive = false; };
  }, [read, projectUid, enabled, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}

/** No venture, a venture gone, or one this person can no longer read: why the section is empty, and the way to Scope. */
export function NoVenture({ projectUid, what, state }) {
  const words = state === 'gone'
    ? 'The linked venture has been removed, so nothing can be read from it.'
    : `This study is not linked to a venture, so ${what} cannot be read. Link the venture in Scope.`;
  return (
    <section className={CARD} data-testid="venture-none">
      <h3 className={H2}>{state === 'gone' ? 'The linked venture is gone' : 'No venture linked'}</h3>
      <DataState state="not_recorded" reason={words} />
      <Link className={SECONDARY} to={studyHref(projectUid, 'scope')} data-testid="link-scope">Open Scope</Link>
    </section>
  );
}

/** A module block that is not readable: Refused in its own words, or Unavailable with Retry. Never an empty list. */
export function BlockProblem({ block, what, retry, testid }) {
  const s = blockState(block);
  if (s === 'refused') return <DataState state="refused" what={what} size="block" data-testid={testid} />;
  return <DataState state="unavailable" what={what} onRetry={retry} size="block" data-testid={testid} />;
}

const Direction = ({ d }) => (
  <span className={d === 'contradicts' || d === 'mixed' ? 'font-bold text-red-700 dark:text-red-300' : d === 'supports' ? 'font-bold text-emerald-700 dark:text-emerald-300' : MUTED}
    data-direction={d}>{DIRECTION_WORDS[d]}</span>
);
const money = (cents, currency) => (cents == null ? null : formatMinor(cents, currency, { trimWhole: true }));

function Interviews({ seg }) {
  return (
    <div className="flex flex-col gap-2" data-testid={`interviews-${seg.key}`}>
      <h4 className={DT}>What people said · qualitative</h4>
      <p className={DD}>
        Interviews held <b data-testid={`held-${seg.key}`}>{seg.interviews_held ?? 'Not recorded'}</b>
        {seg.held_from ? <span className={MUTED}> · {seg.held_from === seg.held_to ? seg.held_from : `${seg.held_from} to ${seg.held_to}`}</span> : null}
      </p>
      {seg.interviews.length ? (
        <ul className="flex flex-col gap-1">
          {seg.interviews.map((e) => (
            <li key={e.uid} className="flex flex-wrap gap-x-2 text-[12.5px]" data-testid={`interview-${e.uid}`}>
              <span>Interview</span><span className={MUTED}>{e.date || 'Date not recorded'} · {e.status || 'Status not recorded'}{e.fit ? ` · fit ${e.fit}` : ''}</span>
              <Direction d={e.direction} />
            </li>
          ))}
        </ul>
      ) : <DataState state="none">No interview attached.</DataState>}
      {seg.quotes.length ? (
        <div className="flex flex-col gap-1" data-testid={`quotes-${seg.key}`}>
          <span className={MUTED}>Quotes from interviews that agreed to be quoted</span>
          {seg.quotes.map((q, i) => <blockquote key={i} className="border-l-2 border-violet-300 pl-2 text-[13px] dark:border-violet-700">“{q.text}”{q.date ? <span className={MUTED}> · {q.date}</span> : null}</blockquote>)}
        </div>
      ) : <span className={MUTED}>No interview here agreed to be quoted.</span>}
      {seg.themes.length ? <p className={MUTED}>Linked: {seg.themes.map((t) => t.title).filter(Boolean).join(' · ')}</p> : null}
    </div>
  );
}

function Measured({ seg }) {
  return (
    <div className="flex flex-col gap-2" data-testid={`measured-${seg.key}`}>
      <h4 className={DT}>What was measured · experiments</h4>
      {seg.measured.length ? (
        <ul className="flex flex-col gap-1.5">
          {seg.measured.map((e) => (
            <li key={e.uid} className="flex flex-col text-[12.5px]" data-testid={`experiment-${e.uid}`}>
              <span><b>{e.title || 'Untitled experiment'}</b> <span className={MUTED}>· {e.method || 'Method not recorded'} · {e.status || 'Status not recorded'}</span></span>
              <span>Result: {e.result || <DataState state="not_recorded" reason="No result recorded" />} · <Direction d={e.direction} /></span>
            </li>
          ))}
        </ul>
      ) : <DataState state="none">No experiment attached.</DataState>}
      {seg.measured.length ? <span className={MUTED}>Validate stores no pass or fail; the direction is the one linked to a hypothesis.</span> : null}
    </div>
  );
}

function Demand({ seg }) {
  return (
    <div className="flex flex-col gap-2" data-testid={`demand-${seg.key}`}>
      <h4 className={DT}>Demand records · as the Worker groups them</h4>
      <dl className="flex flex-col gap-1 text-[12.5px]">
        {seg.stages.map((s) => (
          <div key={s.key} className="flex flex-wrap items-baseline justify-between gap-x-3">
            <dt className="min-w-0">{s.label}{s.word ? <span className={MUTED}> · {s.word}</span> : null}</dt>
            <dd className="min-w-0" data-testid={`stage-${seg.key}-${s.key}`}>
              {s.state === 'value' ? s.value : s.state === 'none' ? <span className={MUTED}>None attached</span> : <DataState state="not_recorded" reason={s.reason} />}
            </dd>
          </div>
        ))}
      </dl>
      {seg.demand.length ? (
        <ul className="flex flex-col gap-1">
          {seg.demand.map((e) => (
            <li key={e.uid} className="text-[12.5px]" data-testid={`record-${e.uid}`}>
              {DEMAND_KIND_WORDS[e.demand] || e.demand || 'Demand record'}
              <span className={MUTED}> · {e.status || 'status not recorded'}{money(e.amount_cents, e.currency) ? ` · ${money(e.amount_cents, e.currency)}` : ''}{e.period ? ` ${e.period}` : ''}{e.date ? ` · ${e.date}` : ''}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {seg.waitlist.map((w) => (
        <p key={w.uid} className={MUTED} data-testid={`waitlist-${w.uid}`}>Venture waitlist {w.count ?? 'not recorded'} · venture-wide, not counted in any segment</p>
      ))}
    </div>
  );
}

/** The founder's sample note and limits, the study segment's own fields (#7719), saved through its route. */
function SampleNote({ projectUid, seg, archived, replace }) {
  const [draft, setDraft] = useState({ sample_note: seg.sample_note || '', sample_limits: seg.sample_limits || '' });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const save = async (e) => {
    e?.preventDefault?.();
    setBusy(true); setFailure(null);
    try {
      await researchStudiesApi.saveSegment(projectUid, seg.uid, segmentBody({ ...segmentDraft(seg), ...draft }, seg.version));
      if (replace) replace(await researchStudiesApi.read(projectUid));
    } catch (err) {
      setFailure(err?.code === 'segment_changed' ? 'Someone saved this segment first. Nothing was overwritten; your text is kept.' : err?.message || 'The sample note could not be saved.');
    } finally { setBusy(false); }
  };
  if (archived) {
    return (
      <dl className="grid gap-1" data-testid={`sample-${seg.uid}`}>
        <dt className={DT}>Sample note</dt><dd className={DD}>{seg.sample_note || <DataState state="not_recorded" />}</dd>
        <dt className={DT}>Sample limits</dt><dd className={DD}>{seg.sample_limits || <DataState state="not_recorded" />}</dd>
      </dl>
    );
  }
  const field = (name, label) => (
    <label className="grid gap-1 text-[12px] font-bold">{label}
      <textarea className={INPUT} rows={2} maxLength={1000} value={draft[name]} onChange={(ev) => setDraft((d) => ({ ...d, [name]: ev.target.value }))} data-testid={`input-${name}-${seg.uid}`} />
    </label>
  );
  return (
    <form className="grid gap-2 sm:grid-cols-2" onSubmit={save} data-testid={`sample-${seg.uid}`}>
      {field('sample_note', 'Sample note')}
      {field('sample_limits', 'Sample limits')}
      {failure ? <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-300 sm:col-span-2">{failure}</p> : null}
      <button type="submit" className={`${PRIMARY} sm:col-span-2 sm:justify-self-end`} disabled={busy} data-testid={`save-sample-${seg.uid}`}>{busy ? 'Saving…' : 'Save sample note'}</button>
    </form>
  );
}

/**
 * A Validate segment the read grouped with no study segment: link it to one of the study's segments that has no
 * Validate link yet. The id is the one the read returned; it is saved through the study segment's own route.
 */
function LinkValidate({ seg, studySegments, projectUid, replace }) {
  const free = studySegments.filter((s) => !s.validate_segment);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  if (!free.length) return <p className={MUTED}>Every study segment already has a Validate segment linked. Unlink one in Scope to link this one.</p>;
  const link = async () => {
    const target = free.find((s) => s.uid === pick);
    if (!target) return;
    setBusy(true); setFailure(null);
    try {
      await researchStudiesApi.saveSegment(projectUid, target.uid, segmentBody({ ...segmentDraft(target), validate_segment_id: seg.validate_segment_id }, target.version));
      if (replace) replace(await researchStudiesApi.read(projectUid));
    } catch (err) {
      setFailure(err?.message || 'The link could not be saved.');
    } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid={`link-validate-${seg.key}`}>
      <label className="grid gap-1 text-[12px] font-bold">Link this Validate segment to
        <select className={INPUT} value={pick} onChange={(e) => setPick(e.target.value)} data-testid={`select-link-${seg.key}`}>
          <option value="">Choose a study segment</option>
          {free.map((s) => <option key={s.uid} value={s.uid}>{s.name}</option>)}
        </select>
      </label>
      <button type="button" className={SECONDARY} disabled={busy || !pick} onClick={link} data-testid={`button-link-${seg.key}`}>{busy ? 'Linking…' : 'Link segment'}</button>
      {failure ? <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-300">{failure}</p> : null}
    </div>
  );
}

function SegmentBlock({ seg, validate, retry, projectUid, archived, replace, studySegments }) {
  const ok = blockState(validate) === 'ok';
  return (
    <section className={CARD} aria-label={seg.name} data-testid={`segment-${seg.key}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={H2}>{seg.name}</h3>
        {seg.contradicted ? <StateChip kind="not_applicable" label="Contradicting evidence" /> : null}
      </div>
      {ok ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Interviews seg={seg} />
          <Measured seg={seg} />
          <div className="lg:col-span-2"><Demand seg={seg} /></div>
        </div>
      ) : <BlockProblem block={validate} what="Validate’s interviews, experiments and demand records" retry={retry} testid={`validate-problem-${seg.key}`} />}
      {seg.study ? <SampleNote projectUid={projectUid} seg={seg.study} archived={archived} replace={replace} /> : null}
      {!seg.study && seg.validate_segment_id != null && !archived ? <LinkValidate seg={seg} studySegments={studySegments} projectUid={projectUid} replace={replace} /> : null}
    </section>
  );
}

export default function CustomersAndDemand({ projectUid, data, archived, replace }) {
  const venture = ventureCase(data?.venture);
  const linked = venture.state !== 'none';
  const read = useVentureRead(researchStudyVentureApi.demand, projectUid, linked);
  const studySegments = Array.isArray(data?.segments) ? data.segments : [];
  const head = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className={H2}>Customers and demand</h2>
        <p className={MUTED}>Read from the linked venture in Validate. Nothing here is summed across kinds or currencies.</p>
      </div>
      {linked ? <Link className={SECONDARY} to={VALIDATE} data-testid="link-validate">Open in Validate</Link> : null}
    </div>
  );
  if (!linked) return <div className="flex flex-col gap-3">{head}<NoVenture projectUid={projectUid} what="interviews and demand records" /></div>;
  if (venture.state === 'no_access') return <div className="flex flex-col gap-3">{head}<DataState state="refused" what="the linked venture" size="block" /></div>;
  if (read.error) {
    return (
      <div className="flex flex-col gap-3">{head}
        {errorState(read.error) === 'refused'
          ? <DataState state="refused" what="the venture’s demand evidence" claim={read.error.message} size="block" data-testid="demand-refused" />
          : <DataState state="unavailable" what="The venture’s demand evidence" onRetry={read.retry} size="block" data-testid="demand-unavailable" />}
      </div>
    );
  }
  if (read.value === undefined) return <div className="flex flex-col gap-3">{head}<DataState state="loading" what="Demand evidence" /></div>;
  const whole = ventureReadState(read.value);
  if (whole === 'none' || whole === 'gone') return <div className="flex flex-col gap-3">{head}<NoVenture projectUid={projectUid} what="interviews and demand records" state={whole} /></div>;
  if (whole !== 'ok') return <div className="flex flex-col gap-3">{head}<DataState state="unavailable" what="The venture’s demand evidence" onRetry={read.retry} size="block" /></div>;
  const validate = read.value.validate;
  const groups = demandSegments(validate, studySegments);
  // A study segment the read did not group still shows, with its sample note: the read's failure never hides it.
  const unread = studySegments.filter((s) => !groups.some((g) => g.study?.uid === s.uid)).map((s) => ({
    key: s.uid, name: s.name, study: s, interviews: [], quotes: [], themes: [], measured: [], demand: [], waitlist: [], stages: [],
    interviews_held: null, contradicted: false, empty: true,
  }));
  const withheld = withheldWords(validate);
  return (
    <div className="flex flex-col gap-3" data-testid="customers-and-demand">
      {head}
      {archived ? <p className={MUTED}>Archived: read-only.</p> : null}
      {blockState(validate) !== 'ok' ? <BlockProblem block={validate} what="Validate" retry={read.retry} testid="validate-problem" /> : null}
      {withheld ? <p className={MUTED} data-testid="validate-withheld">{withheld}</p> : null}
      {groups.map((g) => <SegmentBlock key={g.key} seg={g} validate={validate} retry={read.retry} projectUid={projectUid} archived={archived} replace={replace} studySegments={studySegments} />)}
      {unread.map((s) => (
        <section key={s.key} className={CARD} data-testid={`segment-${s.key}`}>
          <h3 className={H2}>{s.name}</h3>
          {blockState(validate) === 'ok' ? <DataState state="none">No interview, experiment or demand record is attached to this segment.</DataState> : null}
          <SampleNote projectUid={projectUid} seg={s.study} archived={archived} replace={replace} />
        </section>
      ))}
      {!groups.length && !unread.length && blockState(validate) === 'ok' ? <DataState state="none" size="block">No study segment and no attached evidence yet.</DataState> : null}
    </div>
  );
}
