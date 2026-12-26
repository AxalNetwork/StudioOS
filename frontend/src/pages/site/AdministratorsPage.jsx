import React from 'react';
import SitePage from '../../components/site/SitePage';
import { ButtonLink, Eyebrow } from '../../components/site/SiteBlocks';
import {
  ADMIN_BLOCKS, ADMIN_HERO, ADMIN_KEEPS, ADMIN_STEPS, DNS_RECORDS, LICENCE_REQUEST_PATH,
} from '../../lib/siteFirm';
import './firm.css';

/**
 * The Administrators page, `/administrators`: boards AXW-05 (1440), AXW-07 (the
 * opened Technical setup) and AXW-10 (390) of the Public Site Audiences canvas
 * (D6978), built by #7008 (D7008). The hero, who it is for, the console's eight
 * places, what Axal VC keeps, how to enquire, then the DNS records in a closed
 * section.
 *
 * The DNS records are the Worker's: the CNAME target and the ownership record
 * are what `cloudflare-worker/src/services/licenceDomain.ts` asks a white-label
 * to publish and then checks (D197, D449). `firm_platform_admin_d677.test.mjs`
 * compares the rows with `recordsFor`, so the page cannot drift from the check.
 */

/**
 * "See the console" moves to the console and puts focus on its heading, so the
 * next Tab goes on from there. The anchor still works without it.
 */
function toConsole(e) {
  const el = typeof document !== 'undefined' ? document.getElementById('admin-console') : null;
  if (!el) return;
  e.preventDefault();
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  document.getElementById('fx-console-h')?.focus({ preventScroll: true });
}

const token = (r) => r.token && <span className="fx-dns-token">{r.token}</span>;

export default function AdministratorsPage() {
  return (
    <SitePage title="For Administrators">
      <section className="fx-adm-hero" aria-labelledby="fx-adm-h">
        <div className="ax-wrap fx-adm-hero-in">
          <Eyebrow>{ADMIN_HERO.eyebrow}</Eyebrow>
          <h1 id="fx-adm-h" className="ax-h1">{ADMIN_HERO.title}</h1>
          <p className="fx-adm-copy">{ADMIN_HERO.copy}</p>
          <div className="ax-row-btns">
            <ButtonLink to={LICENCE_REQUEST_PATH}>Request a licence →</ButtonLink>
            <ButtonLink href="#admin-console" variant="quiet" onClick={toConsole}>See the console</ButtonLink>
          </div>
        </div>
      </section>

      <section className="ax-wrap fx-adm-sec" aria-labelledby="fx-adm-who-h">
        <Eyebrow>Who this is for</Eyebrow>
        <h2 id="fx-adm-who-h" className="ax-h2">Organisations that support founders.</h2>
        <ul className="fx-adm-list">
          <li>Organisations that support founders in one country or region.</li>
          <li>You run the programme locally; Axal VC provides the software.</li>
          <li>For the person who runs a territory: an Axal VC subsidiary or a white-label operator. Both use the same console.</li>
        </ul>
      </section>

      <section id="admin-console" className="ax-wrap fx-adm-sec fx-adm-console" aria-labelledby="fx-console-h">
        <Eyebrow>What you run</Eyebrow>
        <h2 id="fx-console-h" className="ax-h2" tabIndex={-1}>The console’s eight areas.</h2>
        <p className="fx-adm-sub">Run your territory from one console.</p>
        <ol className="fx-adm-places">
          {ADMIN_BLOCKS.map((b) => (
            <li key={b.n} className="fx-adm-card">
              <span className="fx-adm-n" aria-hidden="true">{b.n}</span>
              <h3>{b.t}</h3>
              <p>{b.d}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="ax-wrap fx-adm-sec" aria-labelledby="fx-adm-keeps-h">
        <Eyebrow>What Axal VC keeps</Eyebrow>
        <h2 id="fx-adm-keeps-h" className="ax-h2">Three things stay with Axal VC.</h2>
        <ul className="fx-adm-list">
          {ADMIN_KEEPS.map((k) => <li key={k}>{k}</li>)}
        </ul>
      </section>

      <section className="ax-wrap fx-adm-sec" aria-labelledby="fx-adm-steps-h">
        <Eyebrow>How to enquire</Eyebrow>
        <h2 id="fx-adm-steps-h" className="ax-h2">Three steps.</h2>
        <ol className="fx-adm-places fx-adm-steps">
          {ADMIN_STEPS.map((t, i) => (
            <li key={t} className="fx-adm-card">
              <span className="fx-adm-n" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
              <h3>{t}</h3>
            </li>
          ))}
        </ol>
        <div className="fx-adm-ask"><ButtonLink to={LICENCE_REQUEST_PATH}>Request a licence →</ButtonLink></div>
      </section>

      <section className="ax-wrap fx-adm-sec fx-adm-last" aria-labelledby="fx-dns-h">
        <details className="fx-dns-box">
          <summary><h2 id="fx-dns-h">Technical setup</h2></summary>
          <p className="fx-dns-p">Add these two records at your DNS host to point your own hostname at your console.</p>
          <table className="fx-dns" aria-labelledby="fx-dns-h" data-testid="dns-records">
            <thead>
              <tr><th scope="col">Type</th><th scope="col">Host</th><th scope="col">Value</th></tr>
            </thead>
            <tbody>
              {DNS_RECORDS.map((r) => (
                <tr key={r.type}>
                  <td>{r.type}</td>
                  <td>{r.host}</td>
                  <td>{r.value}{token(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* The same rows as cards, for a phone: CSS shows one or the other. */}
          <ul className="fx-dns-cards">
            {DNS_RECORDS.map((r) => (
              <li key={r.type} className="fx-dns-card">
                <h3>{r.type}</h3>
                <dl>
                  <dt>Host</dt><dd>{r.host}</dd>
                  <dt>Value</dt><dd>{r.value}{token(r)}</dd>
                </dl>
              </li>
            ))}
          </ul>
        </details>
      </section>
    </SitePage>
  );
}
