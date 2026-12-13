import React from 'react';
import { Link } from 'react-router-dom';
import SitePage from '../../components/site/SitePage';
import { ButtonLink } from '../../components/site/SiteBlocks';
import { DOORS } from '../../lib/siteDoors';
import { PRODUCT_PAGES } from '../../data/productPages';
import { FOUNDER_TIERS, INVESTOR_TIERS } from '../../data/pricing';
import { PLAN_CARDS } from '../../lib/sitePricing';
import { priceOf } from '../../lib/pricingModel';
import { PRICE_READING, PRICE_UNREAD, planOfKey, usePlansRead } from '../../lib/planPrices';
import { planKeyOfSpec, registerPathFor } from '../../lib/planIntent';
import { majorToMinor, toMajorString } from '../../lib/money';
import NotFoundPage from '../NotFoundPage';
import './doors.css';

/**
 * One door page — Founders, Investors & LPs, Operating Partners or Advisors —
 * from the DOORS view of the owner's canvas (D676, #1550). The copy is
 * `lib/siteDoors.js`; this file is the canvas's layout and its per-door logic
 * (`doorFor()`: the accent, the flow chips, the chapter and plan helpers).
 *
 * The sections, in the canvas's order: the hero; the problem and what you get;
 * how it works, with the Eadwyn note; in the product; plans (only when a plan
 * resolves in the catalogue), with how AI use is paid in tokens under them
 * (owner, 2026-10-13); the aside (when the door has one); questions; the
 * closing band.
 *
 * D6985 (#6985): a door's plans are Pricing's cards for its tab (`PLAN_CARDS`
 * in `lib/sitePricing.js`, the list `/pricing` draws): which plans, what each
 * is called and in what order. The price is the plans read's
 * (`GET /api/public/plans-and-packs`, D1050), found by the card's `match`
 * licence key as Pricing finds it, never typed; only the monthly price is
 * read. A card lists the catalogue's features (`data/pricing.js`, as on main)
 * where that catalogue has the tier, and otherwise only says what the plan is
 * for (D6985 leaves which cards carry a list to the owner). The highlighted
 * card is Pricing's, or the door's where Pricing's card does not say.
 * The door owns its words for a plan (`desc`, `cta`, a custom plan's
 * contact); a door plan Pricing does not sell cannot render, and a Pricing
 * card the door has no words for still does.
 */

/** Pricing's tabs (`PLAN_CARDS` keys, `/pricing?for=`) that a door can name as its `pricingTab`. */
export const PRICING_TABS = Object.freeze(['founder', 'investor', 'advisor', 'operating-partner']);

/** The paywall's feature list for a tier, where `data/pricing.js` has one (founder and investor only). */
const PAYWALL_TIERS = { founder: FOUNDER_TIERS, investor: INVESTOR_TIERS };
const featuresOf = (tab, id) => (PAYWALL_TIERS[tab]?.find((t) => t.id === id)?.features || []).slice();

/** One Pricing card as a door tier, before any price is read: a free card is free, a paid one unpriced. */
function tierOfCard(tab, spec) {
  return {
    id: spec.id, name: spec.name, tag: spec.tag, match: spec.match || null, lane: spec.lane || null, cta: spec.cta || null,
    free: !!spec.free, custom: !!spec.custom, planKey: planKeyOfSpec(spec), tab,
    // Pricing's highlighted card; a card that does not say leaves it to the door's words.
    highlight: typeof spec.highlight === 'boolean' ? spec.highlight : undefined,
    priceMonthly: spec.free ? 0 : null, features: featuresOf(tab, spec.id),
  };
}

/** Pricing's cards, by tab, before any price is read. */
export const CATALOGUE = Object.freeze(Object.fromEntries(
  PRICING_TABS.map((tab) => [tab, (PLAN_CARDS[tab] || []).map((spec) => tierOfCard(tab, spec))]),
));

/** The catalogue with each paid card priced from the plans read, as Pricing prices it; a card it could not price stays unpriced. */
export function pricedCatalogue(read) {
  const data = read?.status === 'ready' ? read.data : null;
  const priced = Object.fromEntries(Object.entries(CATALOGUE).map(([tab, tiers]) => [tab, tiers.map((t) => {
    if (t.free || t.custom || !data || !t.match) return { ...t };
    const month = priceOf(planOfKey(data, t.match), 'month');
    const usd = month && String(month.currency || 'usd').toLowerCase() === 'usd';
    const major = usd ? toMajorString(month.unit_amount, 'USD') : null;
    return { ...t, priceMonthly: major === null ? null : Number(major) };
  })]));
  return { ...priced, reading: !read || read.status === 'loading' };
}

/** A catalogue tier's monthly price, as the page prints it: the read's, or why there is none. */
export function formatPrice(tier, reading = false) {
  if (typeof tier?.priceMonthly !== 'number' || !Number.isFinite(tier.priceMonthly)) return reading ? PRICE_READING : PRICE_UNREAD;
  const cents = Math.round(tier.priceMonthly * 100) % 100 !== 0;
  return `$${tier.priceMonthly.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: 2 })}`;
}

function tierFor(door, id, catalogue) {
  if (!id || !door.pricingTab) return null;
  return (catalogue[door.pricingTab] || []).find((t) => t.id === id) || null;
}

/**
 * The plans that render: Pricing's cards for the door's tab, in Pricing's
 * order, under Pricing's names and at the read's prices, each with the door's
 * own words for it.
 */
export function resolvePlans(door, catalogue = CATALOGUE) {
  if (!door.pricingTab) return [];
  const words = new Map((door.plans || []).map((p) => [p.id, p]));
  return (catalogue[door.pricingTab] || []).map((tier) => {
    const own = words.get(tier.id) || {};
    const plan = {
      tier: tier.id, name: tier.name || tier.id, desc: own.desc || tier.tag || '', highlight: typeof tier.highlight === 'boolean' ? tier.highlight : !!own.highlight, tag: own.tag,
      features: (tier.features || []).slice(), cta: own.cta || tier.cta || 'Get started',
    };
    // #6983 (X1): a plan priced by agreement says so, and never prints "Price not read".
    if (tier.custom) {
      const contact = own.custom || { note: 'Pricing agreed with Axal VC', cta: 'Contact Axal VC', to: '/contact?topic=invest' };
      return { ...plan, price: 'Custom', period: contact.note, cta: contact.cta, to: contact.to };
    }
    return { ...plan, price: formatPrice(tier, catalogue.reading), period: '/ month', to: planRegisterPath(door, tier) };
  });
}

/**
 * #6984 (X2): a paid plan's button opens registration with that plan, as Pricing's cards do (`registerPathFor`):
 * `plan`, `interval` (the door shows the monthly price, so monthly) and the Pricing return as `next`, with `seen`
 * when a price was read. A free card keeps the door's lane link.
 */
export function planRegisterPath(door, tier) {
  if (!tier?.planKey) return undefined;
  const seen = typeof tier.priceMonthly === 'number' && tier.priceMonthly > 0 ? majorToMinor(tier.priceMonthly, 'USD') : null;
  return registerPathFor({ lane: tier.lane, tab: tier.tab, planKey: tier.planKey, interval: 'monthly', seen });
}

/** A chapter's list, with any `{price}` filled from the catalogue (or the line left out). */
export function chapterList(door, list = [], catalogue = CATALOGUE) {
  return list.flatMap((li) => {
    if (typeof li === 'string') return [li];
    const tier = tierFor(door, li.tier, catalogue);
    return tier ? [li.t.replace('{price}', formatPrice(tier, catalogue.reading))] : [];
  });
}

const nn = (i) => String(i + 1).padStart(2, '0');

function Lbl({ children }) {
  return <div className="ax-lbl ax-door-lbl">{children}</div>;
}

function Flow({ steps }) {
  return (
    <ol className="ax-door-flow">
      {steps.map((t, i) => (
        <li key={t}>
          {i > 0 && <span className="ax-door-arrow" aria-hidden="true">→</span>}
          <span className={`ax-door-chip${i === steps.length - 1 ? ' is-last' : ''}`}>{t}</span>
        </li>
      ))}
    </ol>
  );
}

function Chapter({ door, c, n, catalogue }) {
  const list = chapterList(door, c.list, catalogue);
  return (
    <li className="ax-door-chap">
      <div className="ax-door-chap-head">
        <div className="ax-display ax-door-chap-n" aria-hidden="true">{n}</div>
        <div className="ax-lbl-q">{c.k}</div>
      </div>
      <div>
        <h3 className="ax-door-chap-t">{c.t}</h3>
        <p className="ax-door-chap-d">{c.d}</p>
        {c.flow?.length > 0 && <Flow steps={c.flow} />}
        {list.length > 0 && (
          <ul className="ax-door-list">
            {list.map((li) => <li key={li} className="ax-door-li"><span className="ax-door-dot" aria-hidden="true" />{li}</li>)}
          </ul>
        )}
        {c.soon && <div className="ax-door-soon">Coming soon · {c.soon}</div>}
      </div>
    </li>
  );
}

function PlanCard({ p, to }) {
  return (
    <div className={`ax-door-plan${p.highlight ? ' is-hi' : ''}`} data-tier={p.tier}>
      {p.tag && <span className="ax-door-plan-tag">{p.tag}</span>}
      <div className="ax-door-plan-head">
        {p.step && <span className="ax-mono ax-door-plan-step">{p.step}</span>}
        <h3 className="ax-door-plan-name">{p.name}</h3>
        {p.desc && <span className="ax-door-plan-desc">{p.desc}</span>}
      </div>
      <div className="ax-door-plan-price">
        <div className="ax-display ax-door-plan-amt">{p.price}</div>
        <div className="ax-door-plan-per">{p.period}</div>
      </div>
      {p.features.length > 0 && (
        <ul className="ax-door-plan-feats">
          {p.features.map((f) => <li key={f}><span className="ax-door-tick" aria-hidden="true">✓</span>{f}</li>)}
        </ul>
      )}
      <Link to={p.to || to} className="ax-btn ax-door-plan-cta">{p.cta}</Link>
    </div>
  );
}

/** How AI use is paid, under the plans: the plan for the workspace, tokens for the AI. */
function Tokens({ tokens }) {
  return (
    <div className="ax-door-tokens" role="group" aria-labelledby="ax-door-tokens-h">
      <div>
        <div className="ax-lbl-q">{tokens.k}</div>
        <h3 id="ax-door-tokens-h" className="ax-door-tokens-t">{tokens.t}</h3>
        <p className="ax-door-note">{tokens.d}</p>
        {tokens.link && <a className="ax-door-tokens-link" href={tokens.link.href} data-testid="door-token-packs">{tokens.link.label}</a>}
      </div>
      <ul className="ax-door-tokens-list">
        {tokens.points.map((t) => (
          <li key={t} className="ax-door-aside-item"><span className="ax-door-dot" aria-hidden="true" />{t}</li>
        ))}
      </ul>
    </div>
  );
}

export default function DoorPage({ door: key }) {
  const read = usePlansRead();
  const door = DOORS[key];
  if (!door) return <NotFoundPage />;
  const meta = PRODUCT_PAGES[door.meta]?.meta || {};
  const catalogue = pricedCatalogue(read);
  const plans = resolvePlans(door, catalogue);
  const status = [
    ...door.live.map((s) => ({ t: s.t, route: s.route, soon: false })),
    ...door.soon.map((t) => ({ t, soon: true })),
  ];
  const ctas = (
    <>
      <ButtonLink to={door.primary.to} variant="primary">{door.primary.t}</ButtonLink>
      <ButtonLink to={door.secondary.to} variant="ghost">{door.secondary.t}</ButtonLink>
    </>
  );

  return (
    <SitePage title={meta.title} description={meta.description}>
      <div className="ax-door" data-door={key} style={{ '--door-accent': door.accent, '--door-text': door.accentText, '--door-soft': door.soft }}>

        <section className="ax-door-hero" aria-labelledby="ax-door-h">
          <img className="ax-door-hero-img" src={door.img} alt={door.imgAlt} style={{ objectPosition: door.imgPos }} />
          <div className="ax-door-hero-veil" aria-hidden="true" />
          <div className="ax-door-wrap ax-door-hero-body">
            <div className="ax-door-hero-text">
              <div className="ax-door-badge">{door.label}</div>
              <h1 id="ax-door-h" className="ax-h1">{door.h1}</h1>
              <p className="ax-door-who">{door.who}</p>
              <div className="ax-row-btns">{ctas}</div>
              {door.lpSignIn && (
                <p className="ax-door-who ax-door-lp-signin">
                  {door.lpSignIn.lead} <Link to={door.lpSignIn.to}>{door.lpSignIn.t}</Link>
                </p>
              )}
            </div>
          </div>
        </section>

        <section className="ax-door-problem" aria-labelledby="ax-door-problem-h">
          <div className="ax-door-wrap ax-door-2">
            <div>
              <h2 id="ax-door-problem-h" className="ax-lbl ax-door-lbl ax-door-lblh">The problem</h2>
              <p className="ax-display ax-door-problem-t">{door.problem}</p>
            </div>
            <div>
              <div className="ax-lbl-q">What you get</div>
              <ul className="ax-door-facts">
                {door.facts.map((t, i) => (
                  <li key={t} className="ax-door-fact">
                    <div className="ax-mono ax-door-fact-n">{nn(i)}</div>
                    <div className="ax-door-fact-t">{t}</div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="ax-door-wrap ax-door-how" aria-labelledby="ax-door-how-h">
          <Lbl>How it works</Lbl>
          <h2 id="ax-door-how-h" className="ax-door-h2">{door.chaptersTitle}</h2>
          <ol className="ax-door-chapters">
            {door.chapters.map((c, i) => <Chapter key={c.k} door={door} c={c} n={nn(i)} catalogue={catalogue} />)}
          </ol>
          <aside id="ax-door-eadwyn" className="ax-door-eadwyn" aria-label="Eadwyn">
            <div className="ax-door-eadwyn-mark" aria-hidden="true">E</div>
            <div>
              <div className="ax-door-eadwyn-t">{door.eadwynT}</div>
              <p className="ax-door-eadwyn-d">{door.eadwynD}</p>
            </div>
          </aside>
        </section>

        <section className="ax-door-wrap ax-door-status" aria-labelledby="ax-door-status-h">
          <div className="ax-door-split">
            <div>
              <Lbl>In the product</Lbl>
              <h2 id="ax-door-status-h" className="ax-door-h2-sm">{door.statusTitle}</h2>
              <p className="ax-door-note">{door.statusNote}</p>
            </div>
            <ul className="ax-door-status-list">
              {status.map((s) => (
                <li key={s.t} className={`ax-door-status-row${s.soon ? ' is-soon' : ''}`} data-route={s.route}>
                  <span>{s.t}</span>
                  <span className={`ax-door-pill${s.soon ? ' is-soon' : ''}`}>{s.soon ? 'Coming soon' : 'Live'}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {plans.length > 0 && (
          <section id="door-pricing" className="ax-door-plans" aria-labelledby="ax-door-plans-h">
            <div className="ax-door-wrap ax-door-plans-in">
              <Lbl>Plans</Lbl>
              <h2 id="ax-door-plans-h" className="ax-door-h2">{door.plansTitle}</h2>
              {door.plansSub && <p className="ax-door-lede">{door.plansSub}</p>}
              <div className="ax-door-plan-grid" style={{ '--plan-cols': plans.length }}>
                {plans.map((p) => <PlanCard key={p.name} p={p} to={door.primary.to} />)}
              </div>
              {door.planNote && <p className="ax-door-plan-note">{door.planNote}</p>}
              {door.tokens && <Tokens tokens={door.tokens} />}
            </div>
          </section>
        )}

        {door.aside && (
          <section className="ax-door-wrap ax-door-aside" aria-labelledby="ax-door-aside-h">
            <div className="ax-door-aside-box">
              <div>
                <h2 id="ax-door-aside-h" className="ax-door-h2-sm ax-door-aside-t">{door.aside.t}</h2>
                <p className="ax-door-note">
                  {door.aside.d}
                  {door.aside.link && ' '}
                  {door.aside.link && <Link to={door.aside.link.to} data-testid="door-aside-pricing">{door.aside.link.t}</Link>}
                </p>
                <div className="ax-door-aside-cta">
                  <ButtonLink to={door.aside.to} variant="primary">{door.aside.cta}</ButtonLink>
                </div>
              </div>
              <ul className="ax-door-aside-items">
                {door.aside.items.map((t) => (
                  <li key={t} className="ax-door-aside-item"><span className="ax-door-dot" aria-hidden="true" />{t}</li>
                ))}
              </ul>
            </div>
          </section>
        )}

        <section className="ax-door-faq" aria-labelledby="ax-door-faq-h">
          <div className="ax-door-wrap ax-door-split ax-door-faq-in">
            <div>
              <Lbl>Questions</Lbl>
              <h2 id="ax-door-faq-h" className="ax-door-h2-sm">Answered in plain terms.</h2>
            </div>
            <ol className="ax-door-faq-list">
              {door.faq.map((q, i) => (
                <li key={q.q} className="ax-door-faq-row">
                  <div className="ax-mono ax-door-faq-n" aria-hidden="true">{nn(i)}</div>
                  <div>
                    <h3 className="ax-door-faq-q">{q.q}</h3>
                    <p className="ax-door-faq-a">{q.a}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="ax-door-close" aria-labelledby="ax-door-close-h">
          <div className="ax-door-close-img" aria-hidden="true" style={{ backgroundImage: `url("${door.img}")`, backgroundPosition: door.closePos }} />
          <div className="ax-door-close-veil" aria-hidden="true" />
          <div className="ax-door-wrap ax-door-close-body">
            <h2 id="ax-door-close-h">{door.closing}</h2>
            {door.closeNote && <p className="ax-door-close-note">{door.closeNote}</p>}
            <div className="ax-row-btns">{ctas}</div>
          </div>
        </section>

      </div>
    </SitePage>
  );
}
