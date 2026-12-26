import React, { useId, useState } from 'react';
import SitePage from '../../components/site/SitePage';
import { ButtonLink, PageHero } from '../../components/site/SiteBlocks';
import Demonstration, { DemoPanel } from './Demonstration';
import { FUNDS_EXAMPLE, PLATFORM_ACCOUNT_NOTE, PLATFORM_HERO, PLATFORM_LAYERS, QUOTE_EXAMPLE } from '../../lib/siteFirm';
import { PLATFORM_MODULE_COUNT } from '../../lib/siteModules';
import './firm.css';

/**
 * The Platform page, `/platform` (D7010, #7010): boards SITE-01, SITE-05 (390)
 * and SITE-07 (768) of the Public Site Platform canvas (D6980).
 *
 * Two demonstrations a signed-out visitor can read come first; the tools
 * follow. A tool card is not a link: every tool's route is guarded, so a link
 * would land a visitor on a sign-in wall. Focus or hover says how to open it
 * (SITE-08), and Escape puts that away. `platform_walkthrough_7010.test.mjs`
 * holds both.
 */

const WALKTHROUGH = { to: '/demo', label: 'Request a walkthrough' };

function ToolCard({ tool }) {
  const tip = useId();
  const [hushed, setHushed] = useState(false);
  return (
    <li className="fx-tool-li">
      {/* Focusable so the tooltip is reachable from the keyboard (SITE-08); Enter does nothing. */}
      <article
        className={`fx-tool${hushed ? ' is-hushed' : ''}`}
        tabIndex={0}
        aria-describedby={tip}
        onKeyDown={(e) => { if (e.key === 'Escape') setHushed(true); }}
        onBlur={() => setHushed(false)}
        onMouseLeave={() => setHushed(false)}
      >
        <div className="fx-tool-tile" aria-hidden="true">
          {tool.img && <img src={`/site/tool-${tool.img}.webp`} alt="" loading="lazy" />}
        </div>
        <div className="fx-tool-x">
          <h4 className="fx-tool-t">{tool.t}</h4>
          <p className="fx-tool-d">{tool.d}</p>
          <span className="fx-tool-mem"><span>Members only ·</span> <span>sign in to open</span></span>
        </div>
        <span id={tip} role="tooltip" className="fx-tool-tip">Create an account or sign in to open this tool.</span>
      </article>
    </li>
  );
}

function FundsSplit() {
  const parts = FUNDS_EXAMPLE.split;
  return (
    <>
      <div className="ax-demo-bar" aria-hidden="true">{parts.map((p) => <span key={p.k} style={{ flex: p.v }} />)}</div>
      <div className="ax-mono ax-demo-parts">
        {parts.map((p, i) => <span key={p.k}>{p.k} {p.v}%{i < parts.length - 1 ? ' ·' : ''}</span>)}
      </div>
    </>
  );
}

export default function PlatformPage() {
  const { slide } = QUOTE_EXAMPLE;
  return (
    <SitePage title="Platform">
      <PageHero
        id="fx-plat-h"
        eyebrow={PLATFORM_HERO.eyebrow}
        title={PLATFORM_HERO.title}
        copy={PLATFORM_HERO.copy}
        actions={(
          <>
            <ButtonLink to="/register">Create account →</ButtonLink>
            <ButtonLink to={WALKTHROUGH.to} variant="quiet">{WALKTHROUGH.label}</ButtonLink>
          </>
        )}
      >
        <p className="fx-plat-note">{PLATFORM_ACCOUNT_NOTE}</p>
      </PageHero>

      <Demonstration id="fx-quote" title={QUOTE_EXAMPLE.title} limit={QUOTE_EXAMPLE.limit} band>
        <DemoPanel title="What the customer said" kicker={QUOTE_EXAMPLE.note}>
          <p>{QUOTE_EXAMPLE.context}</p>
          <blockquote className="ax-demo-quote">“{QUOTE_EXAMPLE.quote}”</blockquote>
        </DemoPanel>
        <DemoPanel title="The slide built from it">
          <div className="ax-demo-slide is-spread">
            <div className="ax-lbl-q">{slide.label}</div>
            <div className="ax-display ax-demo-slide-t">{slide.headline}</div>
            <div className="ax-demo-slide-s">Source: “{QUOTE_EXAMPLE.quote}” · {slide.source}</div>
          </div>
        </DemoPanel>
      </Demonstration>

      <Demonstration id="fx-funds" title={FUNDS_EXAMPLE.title} limit={FUNDS_EXAMPLE.limit}>
        <DemoPanel title="What the founder entered" kicker="Use-of-funds plan">
          <dl className="ax-demo-split">
            {FUNDS_EXAMPLE.split.map((p) => (
              <React.Fragment key={p.k}><dt>{p.k}</dt><dd className="ax-mono">{p.v}%</dd></React.Fragment>
            ))}
          </dl>
        </DemoPanel>
        <DemoPanel title="The slide built from it">
          <div className="ax-demo-slide">
            <div className="ax-lbl-q">Use of funds</div>
            <FundsSplit />
          </div>
        </DemoPanel>
      </Demonstration>

      <section className="fx-tools" aria-labelledby="fx-tools-h">
        <div className="ax-wrap">
          <div className="fx-tools-head">
            <h2 id="fx-tools-h" className="ax-h2">Everything in StudioOS</h2>
            <p><b className="ax-mono">{PLATFORM_MODULE_COUNT} modules</b> · counted from the product</p>
          </div>
          {PLATFORM_LAYERS.map((g) => (
            <div key={g.t} className="fx-tools-g">
              <h3 className="ax-lbl-q fx-tools-gt">{g.t}</h3>
              <ul className="fx-tools-l">{g.mods.map((m) => <ToolCard key={m.to} tool={m} />)}</ul>
            </div>
          ))}
          <p className="fx-plat-note">Each tool opens after you create an account or sign in.</p>
        </div>
      </section>

      <section className="fx-end" aria-labelledby="fx-end-h">
        <img src="/site/door-founders.webp" alt="" loading="lazy" />
        <div className="fx-end-veil" aria-hidden="true" />
        <div className="ax-wrap fx-end-in">
          <h2 id="fx-end-h">Start with your first customer interview.</h2>
          <div className="ax-row-btns">
            <ButtonLink to="/register" variant="bright">Create account →</ButtonLink>
            <ButtonLink to={WALKTHROUGH.to} variant="ghost">{WALKTHROUGH.label}</ButtonLink>
          </div>
        </div>
      </section>
    </SitePage>
  );
}
