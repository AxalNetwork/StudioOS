import React from 'react';
import { Link } from 'react-router-dom';
import SitePage from '../../components/site/SitePage';
import { ButtonLink, Section, SectionHead } from '../../components/site/SiteBlocks';
import { CRITERIA, FIRM_HERO, FIRM_ROUTES, PHILOSOPHY, PHILOSOPHY_OPENER } from '../../lib/siteFirm';
import './firm.css';

/**
 * The Firm page, `/about`: boards WEB-01 (1440), WEB-07 (390) and WEB-08
 * (768) of the Public Site Firm, Team and Contact canvas (D6982), built by
 * #7013 (D7013). It replaces the FIRM view of "Axal VC Website" (D677).
 *
 * The hero says what Axal VC is and offers two routes on the first screen:
 * the software, and investing or LP enquiries (`/contact?topic=invest`). The
 * old headline opens the investment philosophy. Mission, philosophy and
 * criteria are D677's copy, unchanged. The Fund I band is gone (the canvas
 * draws none; Fund I terms are #1551's), and the page closes on Meet the team
 * and the investment risks. `firm_team_7013.test.mjs` pins it.
 */
export default function FirmPage() {
  return (
    <SitePage title="Firm">
      <section className="fx-phero" aria-labelledby="fx-firm-h">
        <div className="ax-wrap fx-phero-in">
          <div className="ax-lbl">{FIRM_HERO.eyebrow}</div>
          <h1 id="fx-firm-h" className="ax-h1 ax-h1-page fx-h1">{FIRM_HERO.title}</h1>
          <p className="ax-phero-copy fx-lede">{FIRM_HERO.copy}</p>
          <ul className="fx-routes" aria-label="Where to go next">
            {FIRM_ROUTES.map((r) => (
              <li key={r.to}>
                <Link to={r.to} className="ax-card fx-route">
                  <span className="fx-route-k">{r.k}</span>
                  <span className="ax-link fx-route-l">{r.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <Section id="fx-mission" labelledBy="fx-mission-h">
        <div className="fx-two">
          <div>
            <h2 id="fx-mission-h" className="ax-lbl-q fx-label-h">Mission</h2>
            <p className="fx-mission-t">Make the earliest stage of company-building legible — to founders first, and to capital second.</p>
            <p className="fx-mission-p">Founders are asked to make irreversible decisions — equity splits, entity structure, IP assignment, pricing — usually before anyone has told them what good looks like. Most of the damage in a company&apos;s first year is structural, not strategic.</p>
            <p className="fx-mission-p">We put those decisions inside a system with defaults, evidence requirements, and expert review. The founder keeps every decision. They just stop making them blind.</p>
          </div>
          <div>
            <h2 id="fx-philosophy-h" className="ax-lbl-q fx-label-h">Investment philosophy</h2>
            <p className="fx-phil-open">{PHILOSOPHY_OPENER}</p>
            <ol className="fx-phil" aria-labelledby="fx-philosophy-h">
              {PHILOSOPHY.map((p) => (
                <li key={p.n}>
                  <span className="ax-mono fx-phil-n">{p.n}</span>
                  <div>
                    <h3 className="fx-phil-t">{p.t}</h3>
                    <p className="fx-phil-d">{p.d}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </Section>

      <Section id="fx-criteria" labelledBy="fx-criteria-h" band>
        <SectionHead id="fx-criteria-h" eyebrow="What we look for" title="Four things, weighted in this order." />
        <ol className="ax-grid-4 fx-criteria">
          {CRITERIA.map((c) => (
            <li key={c.w} className="fx-crit">
              <div className="ax-mono fx-crit-w">{c.w}</div>
              <h3 className="fx-crit-t">{c.t}</h3>
              <p className="fx-crit-d">{c.d}</p>
            </li>
          ))}
        </ol>
      </Section>

      <section aria-label="The team">
        <div className="ax-wrap fx-next">
          <ButtonLink to="/team">Meet the team →</ButtonLink>
        </div>
      </section>
      <section aria-label="Investment risks">
        <div className="ax-wrap fx-risk">
          <Link to="/risk-disclosures" className="ax-link fx-risk-l">Read investment risks →</Link>
        </div>
      </section>
    </SitePage>
  );
}
