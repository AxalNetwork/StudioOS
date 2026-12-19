import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { StateChip } from '../../ui/Honesty';
import { spinoutLab } from '../../lib/api';
import { reportError } from '../../lib/log';
import { LAB_WEEKS, PIPELINE_PHASES, placesLabel } from '../../lib/spinoutLab';
import { LAB_TOOLS, LAB_TRACKS } from '../../lib/spinoutLabArsenal';
import './labPublic.css';

/**
 * D7009 (#7009): the signed-out `/spinout-lab` page, built to the Public Site Spin-Out Lab canvas (#6979, D6979),
 * boards WB-01 (1440), WB-05 (390) and WB-07 (768), with the cohort card and graduates in every state WB-02 draws.
 *
 * It replaces `LabIntro` on the signed-out page only. `LabIntro` keeps serving the signed-in overview, which this
 * canvas does not draw. The canvas revises the signed-out Intro (D38) and Landing (D305, D385), so on this page the
 * words "arsenal" and "gates" and the engineering notes are gone, and tool cards are not links (D38).
 *
 * Every value is read: the cohort from `GET /api/spinout-lab/brief` (the record `useCohortRecord` makes), the
 * graduates from `GET /api/spinout-lab/graduates`. A value the record does not hold says Not recorded; a read that
 * failed says Unavailable with Try again, and never reads as "closed" or "none".
 */

/** The canvas's plain names for the three starting points, keyed by the stored track ids (D6989). */
export const START_POINTS = Object.freeze([
  { id: 'form', title: 'No company yet', copy: 'You have an idea, a prototype or research, and no company registered.' },
  { id: 'fit', title: 'Company formed, still finding customers', copy: 'Your company is registered, and you are still finding out who will pay for it.' },
  { id: 'line', title: 'Company running, testing a new product', copy: 'Your company already trades, and you want to test a second product.' },
]);
if (START_POINTS.some((p, i) => p.id !== LAB_TRACKS[i]?.id)) throw new Error('START_POINTS must follow LAB_TRACKS');

/** The eight tools the canvas draws as cards, in its order; the rest of `LAB_TOOLS` are listed after them. */
const FEATURED = ['profile', 'disc', 'score', 'market', 'deck', 'cap', 'inc', 'raise'];
export const FEATURED_TOOLS = FEATURED.map((id) => LAB_TOOLS.find((t) => t.id === id));
export const MORE_TOOLS = LAB_TOOLS.filter((t) => !FEATURED.includes(t.id));

export const BRIEF_LABEL = 'Read the programme brief';
export const EQUITY_LINE = 'Axal VC takes no equity for a place on the programme.';
export const PROMISE_COPY = 'The programme lasts four weeks. Incorporation, revenue and funding are not guaranteed. When a company is registered depends on eligibility and the jurisdiction.';
const UNAVAILABLE_CLAIM = 'This is not a statement that applications are closed.';

/** What the hero and the apply band offer, from the cohort read: 'open' | 'closed' | 'unknown' (loading or failed). */
export function cohortStateOf(read) {
  if (read?.status === 'ok' && read.cohort) return read.cohort.open ? 'open' : 'closed';
  return read?.status === 'error' ? 'unavailable' : 'loading';
}

/** The apply label: the cohort's own name when the record has one, else the next cohort. */
export function applyLabel(read) {
  const c = read?.status === 'ok' ? read.cohort : null;
  return c?.open && c.name ? `Apply to ${c.name} →` : 'Apply to the next cohort →';
}

const zoneCity = (zone) => (zone ? String(zone).split('/').pop().replace(/_/g, ' ') : null);

function NotRecordedChip() {
  return <StateChip kind="not_recorded" />;
}

/** The cohort card on the hero (WB-01, states WB-02). Drawn on dark, so it sits in a `.dark` scope for the chips. */
export function CohortCard({ read }) {
  const state = cohortStateOf(read);
  const k = <div className="psl-coh-k">Next cohort</div>;
  if (state === 'loading') {
    return (
      <div className="psl-coh dark" aria-busy="true">
        <span className="psl-sr">Loading the cohort dates</span>
        {k}
        <dl>
          {['Cohort', 'Starts', 'Apply by', 'Places'].map((l, i) => (
            <div key={l} className="psl-coh-r"><dt>{l}</dt><dd><span className="psl-skel" style={{ width: [120, 92, 100, 28][i] }} /></dd></div>
          ))}
        </dl>
      </div>
    );
  }
  if (state === 'unavailable') {
    return (
      <div className="psl-coh dark" role="status" data-testid="lab-cohort-unavailable">
        {k}
        <p className="psl-coh-msg"><StateChip kind="unavailable" /> We could not load the cohort dates. {UNAVAILABLE_CLAIM}</p>
        <button type="button" className="ax-btn ax-btn-sm ax-btn-ghost psl-retry" onClick={() => read.retry?.()}>Try again</button>
      </div>
    );
  }
  if (state === 'closed') {
    return (
      <div className="psl-coh dark" data-testid="lab-cohort-closed">
        {k}
        <p className="psl-coh-msg"><b>Applications are closed.</b> The next cohort date is not set yet.</p>
      </div>
    );
  }
  const c = read.cohort;
  const places = c.placesUnreadable
    ? <StateChip kind="unavailable" />
    : c.places == null ? <NotRecordedChip /> : placesLabel(c.places).replace(/ places?$/, '');
  const city = zoneCity(c.zone);
  return (
    <div className="psl-coh dark" data-testid="lab-cohort-open">
      {k}
      <dl>
        <div className="psl-coh-r"><dt>Cohort</dt><dd>{c.name || <NotRecordedChip />}</dd></div>
        <div className="psl-coh-r"><dt>Starts</dt><dd>{c.startLabel || <NotRecordedChip />}</dd></div>
        <div className="psl-coh-r"><dt>Apply by</dt><dd>{c.deadlineLabel || <NotRecordedChip />}</dd></div>
        <div className="psl-coh-r"><dt>Places</dt><dd>{places}</dd></div>
      </dl>
      {c.deadlineLabel && city && <p className="psl-coh-fine">Applications close at 23:59 {city} time.</p>}
    </div>
  );
}

function Hero({ read, applyHref }) {
  const state = cohortStateOf(read);
  return (
    <section className="psl-hero" aria-labelledby="psl-h1">
      <img className="psl-hero-img" src="/site/lab-band.webp" alt="" aria-hidden="true" />
      <div className="psl-hero-veil" aria-hidden="true" />
      <div className="ax-wrap psl-hero-in">
        <div>
          <div className="ax-lbl psl-lbl-dk">Spin-Out Lab · Four weeks · By application</div>
          <h1 id="psl-h1" className="ax-h1 ax-h1-page psl-h1" tabIndex={-1}>A four-week programme for founders testing an idea or a new product.</h1>
          <p className="psl-hero-copy">Spend four weeks testing demand, building your pitch and preparing for investor conversations, alongside other founders.</p>
          <div className="psl-btns">
            {state === 'closed' ? (
              <Link to="/spinout-lab/brief" className="ax-btn ax-btn-lg ax-btn-bright">{BRIEF_LABEL}</Link>
            ) : (
              <>
                <Link to={applyHref} className="ax-btn ax-btn-lg ax-btn-bright">{applyLabel(read)}</Link>
                <Link to="/spinout-lab/brief" className="ax-btn ax-btn-lg ax-btn-ghost">{BRIEF_LABEL}</Link>
              </>
            )}
          </div>
        </div>
        <CohortCard read={read} />
      </div>
    </section>
  );
}

/** The three starting points: a radio group, chosen by keyboard or pointer, the choice said in words. */
export function StartingPoints({ track, onTrack }) {
  const move = (e, i) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = START_POINTS[(i + step + START_POINTS.length) % START_POINTS.length];
    onTrack(next.id);
    e.currentTarget.parentElement?.children?.[START_POINTS.indexOf(next)]?.focus?.();
  };
  return (
    <section aria-labelledby="psl-sp-h">
      <div className="ax-wrap ax-section">
        <div className="ax-lbl">Three starting points</div>
        <h2 id="psl-sp-h" className="ax-h2 psl-mt14">Where is the company today?</h2>
        <p className="ax-lede psl-mt12">Pick the one closest to you. The four weeks are the same for everyone; your starting point changes which tools you use first.</p>
        <div className="psl-sps" role="radiogroup" aria-labelledby="psl-sp-h">
          {START_POINTS.map((p, i) => {
            const on = track === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on || (!START_POINTS.some((x) => x.id === track) && i === 0) ? 0 : -1}
                className={`psl-sp${on ? ' is-sel' : ''}`}
                onClick={() => onTrack(p.id)}
                onKeyDown={(e) => move(e, i)}
                data-track={p.id}
              >
                <span className="psl-sp-top">
                  <span className={`psl-radio${on ? ' is-on' : ''}`} aria-hidden="true">{on ? '✓' : ''}</span>
                  {on && <span className="psl-selw">Selected</span>}
                </span>
                <span className="psl-sp-t">{p.title}</span>
                <span className="psl-sp-d">{p.copy}</span>
              </button>
            );
          })}
        </div>
        <p className="psl-small psl-mt14">Your choice goes with you to the application, where you can change it.</p>
      </div>
    </section>
  );
}

function Weeks() {
  return (
    <section className="ax-band" aria-labelledby="psl-wk-h">
      <div className="ax-wrap ax-section">
        <div className="ax-lbl">Four weeks</div>
        <h2 id="psl-wk-h" className="ax-h2 psl-mt14">Week by week</h2>
        <ol className="psl-wks">
          {LAB_WEEKS.map((w, i) => (
            <li key={w.n} className="ax-card psl-wk">
              <h3>{w.n} · {w.name}</h3>
              <ul>{PIPELINE_PHASES[i].plain.map((line) => <li key={line}>{line}</li>)}</ul>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Tools() {
  return (
    <section aria-labelledby="psl-tl-h">
      <div className="ax-wrap ax-section">
        <div className="psl-shead">
          <div>
            <div className="ax-lbl">The tools you use</div>
            <h2 id="psl-tl-h" className="ax-h2"><span className="ax-mono">{LAB_TOOLS.length}</span> tools, all in StudioOS.</h2>
          </div>
          <p className="psl-small psl-shead-note">You use them inside your workspace once your membership is approved. They are not open from this page.</p>
        </div>
        <ul className="psl-tools">
          {FEATURED_TOOLS.map((t) => (
            <li key={t.id} className="ax-card psl-tool">
              <div className="psl-tile"><img src={`/site/${t.pub.art}`} alt="" aria-hidden="true" loading="lazy" /></div>
              <div className="psl-tool-b">
                <h3>{t.pub.name}</h3>
                <p>{t.pub.line}</p>
                <span className="psl-mo"><i aria-hidden="true">◔</i>Members only</span>
              </div>
            </li>
          ))}
        </ul>
        <div className="ax-card psl-more">
          <div className="psl-more-h"><h3>Also in StudioOS</h3><span className="psl-mo"><i aria-hidden="true">◔</i>Members only</span></div>
          <ul>{MORE_TOOLS.map((t) => <li key={t.id}>{t.pub.name}</li>)}</ul>
        </div>
      </div>
    </section>
  );
}

function NoPromise() {
  return (
    <section aria-labelledby="psl-pr-h">
      <div className="ax-wrap psl-promise-wrap">
        <div className="psl-promise">
          <h2 id="psl-pr-h">What the programme does not promise</h2>
          <p>{PROMISE_COPY}</p>
        </div>
      </div>
    </section>
  );
}

/** Graduates, as `GET /spinout-lab/graduates` answers: a list, none yet, or unavailable (D4661: a failure is a 503). */
export function useGraduates() {
  const [read, setRead] = useState({ status: 'loading', list: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    spinoutLab.graduates()
      .then((r) => { if (alive) setRead(Array.isArray(r) ? { status: 'ok', list: r } : { status: 'error', list: null }); })
      .catch((e) => { reportError('spinout-lab:graduates', e); if (alive) setRead({ status: 'error', list: null }); });
    return () => { alive = false; };
  }, [attempt]);
  return { ...read, retry: () => { setRead({ status: 'loading', list: null }); setAttempt((a) => a + 1); } };
}

export function Graduates({ read }) {
  let body;
  if (read.status === 'loading') {
    body = <ul className="psl-grads" aria-hidden="true">{[0, 1, 2, 3].map((i) => <li key={i}><span className="psl-skel psl-skel-lt" style={{ width: 140 }} /></li>)}</ul>;
  } else if (read.status === 'error') {
    body = (
      <div className="psl-grad-msg" role="status" data-testid="lab-graduates-unavailable">
        <p><StateChip kind="unavailable" /> We could not load the graduates list. This is not a statement that there are none.</p>
        <button type="button" className="ax-btn ax-btn-sm ax-btn-quiet" onClick={read.retry}>Try again</button>
      </div>
    );
  } else if (read.list.length === 0) {
    body = <p className="psl-grad-msg" data-testid="lab-graduates-none"><StateChip kind="not_applicable" label="None" /> No graduates yet.</p>;
  } else {
    body = (
      <ul className="psl-grads">
        {read.list.map((g, i) => (
          <li key={g.id ?? `${g.name}-${i}`}>
            <b>{g.name || <StateChip kind="not_recorded" />}</b>
            <span aria-hidden="true">·</span>
            <span className="ax-mono">{g.cohort || <StateChip kind="not_recorded" />}</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section className="ax-band" aria-labelledby="psl-gr-h">
      <div className="ax-wrap ax-section">
        <div className="ax-lbl">Earlier cohorts</div>
        <h2 id="psl-gr-h" className="ax-h2 psl-mt14">Graduates</h2>
        <p className="psl-small psl-mt8">Companies that finished the four weeks, with the cohort they joined.</p>
        {body}
      </div>
    </section>
  );
}

function ApplyBand({ read, track, applyHref }) {
  const state = cohortStateOf(read);
  const name = state === 'open' ? read.cohort.name : null;
  const point = START_POINTS.find((p) => p.id === track);
  return (
    <section aria-labelledby="psl-ap-h">
      <div className="ax-wrap ax-section">
        <div className="psl-apply">
          <div className="psl-apply-l">
            <div className="ax-lbl psl-lbl-dk">How to apply</div>
            <h2 id="psl-ap-h">{name ? `Apply to ${name}.` : state === 'closed' ? 'Applications are closed.' : 'Apply to the next cohort.'}</h2>
            {point && state !== 'closed' && <p className="psl-apply-sp">Starting point: <b>{point.title}</b></p>}
            <p className="psl-apply-eq">{EQUITY_LINE}</p>
            <p className="psl-apply-fine">You create an account first. Your membership is reviewed and you sign an agreement before your workspace opens.</p>
          </div>
          <div className="psl-apply-r">
            {state === 'closed'
              ? <Link to="/spinout-lab/brief" className="ax-btn ax-btn-lg ax-btn-bright">{BRIEF_LABEL}</Link>
              : <Link to={applyHref} className="ax-btn ax-btn-lg ax-btn-bright">{applyLabel(read)}</Link>}
          </div>
        </div>
      </div>
    </section>
  );
}

function Solo() {
  return (
    <section aria-label="Using StudioOS on your own">
      <div className="ax-wrap">
        <div className="psl-solo">
          <h3>Not joining a cohort? Use StudioOS on your own.</h3>
          <Link to="/for-founders" className="ax-link">For founders →</Link>
        </div>
      </div>
    </section>
  );
}

/** The page body. `read` is `useCohortRecord()`; `graduates` is `useGraduates()`. */
export default function LabPublic({ read, graduates, track, onTrack, applyHref }) {
  return (
    <div className="psl">
      <Hero read={read} applyHref={applyHref} />
      <StartingPoints track={track} onTrack={onTrack} />
      <Weeks />
      <Tools />
      <NoPromise />
      <Graduates read={graduates} />
      <ApplyBand read={read} track={track} applyHref={applyHref} />
      <Solo />
    </div>
  );
}
