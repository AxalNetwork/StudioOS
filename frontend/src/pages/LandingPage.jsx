import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import PublicNav from '../components/PublicNav';
import PublicFooter from '../components/PublicFooter';
import NewsletterSignup from '../components/site/NewsletterSignup';
import useForcedLightTheme from '../hooks/useForcedLightTheme';
import { arrivalTarget, useArrivalFocus } from '../hooks/useFocusRequest';
import { track } from '../lib/funnel';
import { DOOR_LINKS, SITE_ACTIONS } from '../lib/siteLinks';
import {
  HOME_DEMO, HOME_HEADLINE, HOME_HEADLINE_TEXT, HOME_OFFER, HOME_PRIMARY, HOME_STEPS, INVESTOR_EVIDENCE_ROUTE, isLive,
} from '../lib/siteHome';
import { COHORT_WEEKS, useCohortRecord } from '../lib/spinoutLab';
import { numberWord } from '../lib/numberWords';
import { StateChip } from '../ui/Honesty';
import '../components/site/site.css';
import './landingPage.css';

/**
 * The public front page (D7006, #7006), built to boards HP-01, HP-02, HP-04,
 * HP-05 and HP-07 of `design/incoming/public-site-home/` (D6977). It replaces
 * the HOME view D674 built. Light only, as the canvas says.
 *
 * Nothing here is counted, dated or priced by hand:
 *   - "Live" and "Coming soon" come from the route each step names
 *     (`lib/siteHome.js`);
 *   - the cohort card reads the public cohort record (`useCohortRecord`,
 *     `GET /api/spinout-lab/brief`), the one the Lab's own page reads;
 *   - the programme's length is the Lab's `COHORT_WEEKS`;
 *   - the essay is the newest published article, and there is no card without one.
 * The demonstration is fictional, and its chip says so.
 */

const img = (name) => `/site/${name}.webp`;

const LAB_WEEKS_WORD = numberWord(COHORT_WEEKS);

/** The four roles, in the order of the header's links, each opening its own page. */
const ROLES = [
  { key: 'founders', img: 'lane-founders', cta: 'For founders', desc: 'Record customer interviews, build your pitch from them, and prepare to raise.' },
  { key: 'investors', img: 'lane-investors', cta: 'For investors', desc: 'See the customer evidence behind a pitch, not only the deck.', soon: !INVESTOR_EVIDENCE_ROUTE },
  { key: 'partners', img: 'lane-partners', cta: 'For operating partners', desc: 'List your services for founders building on StudioOS.' },
  { key: 'advisors', img: 'lane-advisors', cta: 'For advisors', desc: 'Advise founders in office hours or one-off sessions.' },
].map((role, i) => ({ ...role, name: DOOR_LINKS[i].label, to: DOOR_LINKS[i].to }));

/** A state in words, with a glyph for "Live" so the violet is not the only sign. */
export function LiveTag({ live }) {
  return live
    ? <span className="ax-hm-tag is-live"><span aria-hidden="true">✓</span>Live</span>
    : <span className="ax-hm-tag is-soon">Coming soon</span>;
}

function Hero() {
  return (
    <section className="ax-hero" aria-labelledby="ax-hero-h">
      <div className="ax-wrap ax-hero-body">
        <div className="ax-lbl">Axal VC · StudioOS<span className="ax-hm-wide">, the founder workspace</span></div>
        {/* D6995: the same words the prerender writes into / before JavaScript runs (lib/siteHome.js). */}
        <h1 id="ax-hero-h" className="ax-h1">
          {HOME_HEADLINE.lead}<em>{HOME_HEADLINE.em}</em>
          {HOME_HEADLINE.groups.map((g) => <React.Fragment key={g}> <span className="ax-hm-keep">{g}</span></React.Fragment>)}
        </h1>
        <p className="ax-hero-copy">{HOME_OFFER}</p>
        <div className="ax-hm-btns">
          <Link to={HOME_PRIMARY.to} className="ax-btn ax-hm-btn ax-btn-primary">{HOME_PRIMARY.label} →</Link>
          <a href="#how" className="ax-btn ax-hm-btn ax-btn-quiet">See how it works</a>
        </div>
        <a href="#roles" className="ax-link ax-hm-link">Not a founder? Find your role</a>
        <p className="ax-hm-fine">Creating an account is free. Your membership is reviewed after you sign up.</p>
      </div>
      <img className="ax-hero-img" src={img('home-hero')} alt="" />
      <div className="ax-hero-veil" aria-hidden="true" />
    </section>
  );
}

function Demonstration() {
  return (
    <section className="ax-band ax-hm-sec" aria-labelledby="ax-demo-h">
      <div className="ax-wrap">
        <div className="ax-hm-head">
          <h2 id="ax-demo-h" className="ax-hm-h2">From one interview to one slide.</h2>
          <span className="ax-hm-tag">{HOME_DEMO.chip}</span>
        </div>
        <div className="ax-hm-demo">
          <article className="ax-card ax-hm-card">
            <h3 className="ax-hm-h3">What the customer said</h3>
            <div className="ax-mono ax-hm-who">{HOME_DEMO.who}</div>
            <blockquote className="ax-hm-quote">{HOME_DEMO.quote}</blockquote>
          </article>
          <article className="ax-card ax-hm-card">
            <h3 className="ax-hm-h3">The slide built from it</h3>
            <div className="ax-hm-slide">
              <div className="ax-lbl-q">Problem</div>
              <div className="ax-display ax-hm-slide-t">{HOME_DEMO.slide}</div>
              <div className="ax-hm-slide-src">Source: {HOME_DEMO.quote}</div>
            </div>
          </article>
          <article className="ax-card ax-hm-card">
            <h3 className="ax-hm-h3">What this example does not show</h3>
            <p className="ax-hm-p">{HOME_DEMO.limits}</p>
          </article>
        </div>
      </div>
    </section>
  );
}

function HowItWorks() {
  return (
    <section id="how" className="ax-hm-sec" aria-labelledby="ax-how-h">
      <div className="ax-wrap">
        <h2 id="ax-how-h" className="ax-hm-h2">How it works</h2>
        <ol className="ax-hm-steps">
          {HOME_STEPS.map((s, i) => (
            <li key={s.title} className="ax-card ax-hm-card">
              <div className="ax-hm-step-top">
                <span className="ax-mono ax-hm-n">{i + 1}</span>
                <LiveTag live={isLive(s)} />
              </div>
              <h3 className="ax-hm-h3 ax-hm-step-t">{s.title}</h3>
              <p className="ax-hm-p">{s.desc}</p>
            </li>
          ))}
        </ol>
        <p className="ax-hm-p">Eadwyn, the assistant inside StudioOS, drafts and checks. You make the calls.</p>
      </div>
    </section>
  );
}

function Roles() {
  return (
    <section id="roles" className="ax-hm-sec ax-hm-roles-sec" aria-labelledby="ax-roles-h">
      <div className="ax-wrap">
        <h2 id="ax-roles-h" className="ax-hm-h2">Find your role.</h2>
        <div className="ax-hm-roles">
          {ROLES.map((r) => (
            <article key={r.key} className="ax-card ax-hm-role">
              <img className="ax-hm-role-img" src={img(r.img)} alt="" loading="lazy" />
              <div className="ax-hm-role-body">
                <div className="ax-hm-chips">
                  <h3 className={`ax-hm-chip is-${r.key}`}><i aria-hidden="true" />{r.name}</h3>
                  {r.soon && <LiveTag live={false} />}
                </div>
                <p className="ax-hm-p">{r.desc}</p>
                <Link to={r.to} className="ax-link ax-hm-role-link">{r.cta} →</Link>
              </div>
            </article>
          ))}
        </div>
        <ul className="ax-hm-quietlinks">
          <li>Already an LP in an Axal VC fund? <Link to={SITE_ACTIONS.lpLogin} className="ax-link">LP sign in</Link></li>
          <li><Link to="/administrators" className="ax-link">Run StudioOS in your territory</Link></li>
          <li><Link to="/influencers" className="ax-link">Influencer programme</Link></li>
        </ul>
      </div>
    </section>
  );
}

const COHORT_ROWS = ['Cohort', 'Starts', 'Apply by', 'Places'];

/** One value of the open cohort: what the record holds, or the state's own word. Never 0. */
function cohortValue(cohort, row) {
  if (row === 'Places') {
    if (cohort.placesUnreadable) return <StateChip kind="unavailable" />;
    return cohort.places > 0 ? cohort.places : <StateChip kind="not_recorded" />;
  }
  return { Cohort: cohort.name, Starts: cohort.startLabel, 'Apply by': cohort.deadlineLabel }[row] || <StateChip kind="not_recorded" />;
}

/**
 * The cohort card in the states HP-02 draws. `read` is `useCohortRecord()`'s
 * value. A failed read never says applications are closed, and a closed
 * programme is not a failed read. It sits on the dark band, so it carries a
 * `.dark` scope for the shared state chips.
 */
export function CohortCard({ read }) {
  const box = useRef(null);
  let body;
  if (read.status === 'loading') {
    body = (
      <div aria-busy="true" data-testid="home-cohort-loading">
        <span className="ax-hm-sr">Loading the cohort dates</span>
        <dl className="ax-hm-dl" aria-hidden="true">
          {COHORT_ROWS.map((k) => <React.Fragment key={k}><dt>{k}</dt><dd><span className="ax-hm-skel" /></dd></React.Fragment>)}
        </dl>
      </div>
    );
  } else if (read.status !== 'ok' || !read.cohort) {
    // The button leaves with this state, so focus moves to the card, which stays.
    const again = () => { box.current?.focus?.(); read.retry?.(); };
    body = (
      <div className="ax-hm-coh-msg" role="status" data-testid="home-cohort-unavailable">
        <StateChip kind="unavailable" />
        <p>We could not load the cohort dates. This is not a statement that applications are closed.</p>
        <button type="button" className="ax-btn ax-hm-btn ax-btn-ghost" onClick={again}><span aria-hidden="true">↻</span> Try again</button>
      </div>
    );
  } else if (!read.cohort.open) {
    body = (
      <div className="ax-hm-coh-msg" data-testid="home-cohort-closed">
        <strong><span aria-hidden="true">– </span>Applications are closed.</strong>
        <p>The next cohort date is not set yet.</p>
      </div>
    );
  } else {
    body = (
      <dl className="ax-hm-dl" data-testid="home-cohort-open">
        {COHORT_ROWS.map((k) => <React.Fragment key={k}><dt>{k}</dt><dd>{cohortValue(read.cohort, k)}</dd></React.Fragment>)}
      </dl>
    );
  }
  const failed = read.status !== 'loading' && (read.status !== 'ok' || !read.cohort);
  return <div ref={box} tabIndex={-1} className={`ax-hm-coh dark${failed ? ' is-failed' : ''}`}>{body}</div>;
}

function LabBand() {
  const read = useCohortRecord();
  return (
    <section className="ax-hm-lab" aria-labelledby="ax-lab-h">
      <img className="ax-hm-art" src={img('lab-band')} alt="" loading="lazy" />
      <div className="ax-hm-veil" aria-hidden="true" />
      <div className="ax-wrap ax-hm-lab-body">
        <div className="ax-hm-lab-copy">
          <div className="ax-lbl ax-lbl-light">Spin-Out Lab · a separate programme, by application</div>
          <h2 id="ax-lab-h" className="ax-hm-h2">A {LAB_WEEKS_WORD}-week programme for founders.</h2>
          <p>
            You spend {LAB_WEEKS_WORD} weeks testing demand, building your pitch and preparing for investor
            conversations, alongside other founders.
          </p>
        </div>
        <CohortCard read={read} />
        <Link to="/spinout-lab" className="ax-btn ax-hm-btn ax-btn-bright ax-hm-lab-cta">See the programme →</Link>
      </div>
    </section>
  );
}

function OnYourOwn() {
  return (
    <section className="ax-hm-own" aria-labelledby="ax-own-h">
      <div className="ax-wrap ax-hm-own-in">
        <h2 id="ax-own-h">Not joining a cohort? Use StudioOS on your own.</h2>
        <ul className="ax-hm-own-list">
          <li className="ax-hm-tag">Testing a first idea</li>
          <li className="ax-hm-tag">Preparing a raise</li>
        </ul>
        <Link to={DOOR_LINKS[0].to} className="ax-link ax-hm-link">For founders →</Link>
      </div>
    </section>
  );
}

/** The newest published essay, or null: while it loads, when none is published, and when the read fails. */
function useLatestEssay() {
  const [essay, setEssay] = useState(null);
  useEffect(() => {
    let alive = true;
    import('../lib/api')
      .then(({ articles }) => articles.list({ limit: 1 }))
      .then((r) => {
        const first = Array.isArray(r?.items) ? r.items[0] : null;
        if (alive && first?.slug && first.title) setEssay(first);
      })
      .catch(() => {}); // HP-02: no essay card, and no error for a visitor
    return () => { alive = false; };
  }, []);
  return essay;
}

function essayDate(iso) {
  const d = new Date(iso || NaN);
  return Number.isNaN(d.getTime())
    ? 'Date not recorded'
    : new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(d);
}

export function FirmAndProduct({ essay }) {
  return (
    <section className="ax-hm-sec" aria-label="The firm, the software and an essay">
      <div className={`ax-wrap ax-hm-firm${essay ? ' has-essay' : ''}`}>
        <div className="ax-card ax-hm-card">
          <h2 className="ax-hm-h2s">Axal VC is the firm.</h2>
          <p className="ax-hm-p">Axal VC is a Geneva-based venture firm investing at pre-seed.</p>
          <Link to="/about" className="ax-link ax-hm-link">About the firm →</Link>
        </div>
        <div className="ax-card ax-hm-card">
          <h2 className="ax-hm-h2s">StudioOS is the software.</h2>
          <p className="ax-hm-p">StudioOS is the workspace Axal VC built for founders and the people who work with them.</p>
          <div className="ax-hm-links">
            <Link to="/platform" className="ax-link ax-hm-link">See the platform →</Link>
            <Link to="/pricing" className="ax-link ax-hm-link">Pricing →</Link>
          </div>
          <p className="ax-hm-fine">Creating an account is free. Paid plans are listed on Pricing.</p>
        </div>
        {essay && (
          <article className="ax-card ax-hm-card ax-hm-essay" data-testid="home-essay">
            <div className="ax-lbl-q">Essay</div>
            <h3 className="ax-hm-h3 ax-hm-step-t">{essay.title}</h3>
            <div className="ax-mono ax-hm-who">{essay.author || 'Author not recorded'} · {essayDate(essay.published_at)}</div>
            <Link to={`/articles/${essay.slug}`} className="ax-link ax-hm-link">Read the essay →</Link>
          </article>
        )}
      </div>
    </section>
  );
}

function ClosingBand() {
  return (
    <section className="ax-hm-close" aria-labelledby="ax-close-h">
      <img className="ax-hm-art" src={img('door-founders')} alt="" loading="lazy" />
      <div className="ax-hm-veil" aria-hidden="true" />
      <div className="ax-wrap ax-hm-close-in">
        <h2 id="ax-close-h">{HOME_HEADLINE_TEXT}</h2>
        <div className="ax-hm-btns">
          <Link to={HOME_PRIMARY.to} className="ax-btn ax-hm-btn ax-btn-bright">{HOME_PRIMARY.label} →</Link>
          <Link to="/contact" className="ax-btn ax-hm-btn ax-btn-ghost">Talk to us</Link>
        </div>
      </div>
    </section>
  );
}

export default function LandingPage() {
  useForcedLightTheme();
  const essay = useLatestEssay();
  // Task #2 — funnel: top of the signup funnel. First-touch attribution
  // (utm_*, ref, lane…) is captured by the tracker itself on page load.
  useEffect(() => {
    track('landing_view');
  }, []);
  // #10245 (D10245): arriving here puts focus on the hero's <h1>, without scrolling (SitePage does the same).
  const mainRef = useRef(null);
  useArrivalFocus(() => arrivalTarget(mainRef.current));
  return (
    <div className="ax-site">
      <PublicNav />
      <main ref={mainRef} className="ax-home ax-in">
        <Hero />
        <Demonstration />
        <HowItWorks />
        <Roles />
        <LabBand />
        <OnYourOwn />
        <FirmAndProduct essay={essay} />
        <ClosingBand />
        <NewsletterSignup />
      </main>
      <PublicFooter />
    </div>
  );
}
