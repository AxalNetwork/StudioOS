import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import SitePage from '../../components/site/SitePage';
import { ButtonLink, EmptyNote } from '../../components/site/SiteBlocks';
import Demonstration, { DemoPanel } from './Demonstration';
import { DataState } from '../../ui/Honesty';
import { EADWYN_EXAMPLE, EADWYN_HERO, RESEARCH_CARDS } from '../../lib/siteIntelligence';
import './method.css';

/**
 * `/intelligence` (D7010, #7010): Eadwyn, from board SITE-02 (and SITE-06 at
 * 390) of the Public Site Platform canvas (D6980). One worked example a
 * signed-out visitor can read comes first, then Research, then the model list.
 *
 * Every sentence about the product was checked against the code (D678), and
 * only the true ones ship: `lib/siteIntelligence.js` keeps the ledger.
 *
 * The model table reads `GET /api/public/ai-models`, the router's own table.
 * This file names no model: while the read is out or when it returns nothing
 * the section says so, and a failed read says Unavailable with Try again
 * (SITE-04) while the rest of the page stays.
 */

const img = (name) => `/site/${name}.webp`;

/** The rows of a `/api/public/ai-models` answer the table can draw, or []. */
export function modelRows(payload) {
  const list = Array.isArray(payload?.models) ? payload.models : [];
  return list.filter((m) => m && typeof m.feature === 'string' && m.feature && typeof m.model === 'string' && m.model)
    .map((m) => ({ feature: m.feature, model: m.model, name: typeof m.name === 'string' && m.name ? m.name : m.model }));
}

/** `{ status: 'loading' | 'ok' | 'error', rows }` for the model registry, and `retry` to read it again. */
function useModelRegistry() {
  const [state, setState] = useState({ status: 'loading', rows: [] });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    import('../../lib/api')
      .then(({ publicAiModelsApi }) => publicAiModelsApi.list())
      .then((payload) => { if (alive) setState({ status: 'ok', rows: modelRows(payload) }); })
      .catch(() => { if (alive) setState({ status: 'error', rows: [] }); });
    return () => { alive = false; };
  }, [attempt]);
  const retry = useCallback(() => { setState({ status: 'loading', rows: [] }); setAttempt((n) => n + 1); }, []);
  return { state, retry };
}

/** The registry as a table, or what stands in for it. */
export function ModelTable({ state, onRetry }) {
  if (state.status === 'loading') return <EmptyNote>Reading the model registry…</EmptyNote>;
  if (state.status === 'error') {
    return <DataState state="unavailable" claim="We could not load the model list." onRetry={onRetry} retryLabel="Try again" size="block" />;
  }
  if (!state.rows.length) return <EmptyNote>No models are listed right now.</EmptyNote>;
  return (
    <div className="ax-i-tablewrap">
      <table className="ax-i-table">
        <thead>
          <tr><th scope="col">Axal VC function</th><th scope="col">Default model</th></tr>
        </thead>
        <tbody>
          {state.rows.map((r) => (
            <tr key={r.feature}>
              <th scope="row">{r.feature}</th>
              <td>
                <div className="ax-i-model">{r.name}</div>
                {r.name !== r.model && <div className="ax-mono ax-i-model-id">{r.model}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Hero() {
  return (
    <section className="ax-i-hero" aria-labelledby="i-hero-h">
      <img className="ax-i-hero-img" src={img('ead-hero')} alt="" />
      <div className="ax-i-hero-veil" aria-hidden="true" />
      <div className="ax-wrap ax-i-hero-body">
        <div className="ax-lbl ax-lbl-light">{EADWYN_HERO.eyebrow}</div>
        <h1 id="i-hero-h" className="ax-i-h1">{EADWYN_HERO.title}</h1>
        <p className="ax-i-hero-copy">{EADWYN_HERO.copy}</p>
        <div className="ax-i-ctas">
          <ButtonLink to="/studio" variant="bright">Sign in to try Eadwyn →</ButtonLink>
          <a href="#ei-example" className="ax-i-jump">See an example</a>
          <a href="#ei-models" className="ax-i-jump">See the model list</a>
        </div>
      </div>
    </section>
  );
}

function Example() {
  const { title, from, heading, lines, limit } = EADWYN_EXAMPLE;
  return (
    <Demonstration id="ei-example" title={title} limit={limit} band>
      <DemoPanel title="What the founder gave Eadwyn" kicker={from}>
        <ul className="ax-demo-notes">{lines.map((l) => <li key={l.note}>{l.note}</li>)}</ul>
      </DemoPanel>
      <DemoPanel title="Drafted by Eadwyn, the StudioOS assistant" kicker={heading}>
        <ol className="ax-demo-lines">{lines.map((l) => <li key={l.line}>{l.line}</li>)}</ol>
        <div role="img" aria-label="Keep and Edit controls, drawn as a picture" className="ax-demo-ctls"><span>Keep</span><span>Edit</span></div>
      </DemoPanel>
    </Demonstration>
  );
}

function Research() {
  return (
    <section id="ei-research" className="ax-i-research" aria-labelledby="i-research-h">
      <img className="ax-i-research-img" src={img('ead-map')} alt="" loading="lazy" />
      <div className="ax-i-research-veil" aria-hidden="true" />
      <div className="ax-wrap ax-i-sec">
        <div className="ax-lbl ax-lbl-light">01 · Research</div>
        <h2 id="i-research-h" className="ax-i-h2">A research base for the decisions that matter.</h2>
        <p className="ax-m-lede is-light">Intelligence includes Research: a large database of markets, companies, and funds.</p>
        <div className="ax-i-cards">
          {RESEARCH_CARDS.map((r) => (
            <div key={r.t} className="ax-i-card">
              <h3 className="ax-i-card-t">{r.t}</h3>
              <div className="ax-i-card-q">{r.q}</div>
              <p className="ax-i-card-d">{r.d}</p>
              {r.to && (
                <Link to={r.to} className="ax-i-card-go">
                  {r.go} <span aria-hidden="true">→</span>
                </Link>
              )}
            </div>
          ))}
        </div>
        <p className="ax-i-note">
          Ask Research anything in plain language. Answers without a retrievable source are shown as unanswered, not guessed.
        </p>
      </div>
    </section>
  );
}

function Models() {
  const { state, retry } = useModelRegistry();
  return (
    <section id="ei-models" className="ax-i-band" aria-labelledby="i-models-h">
      <div className="ax-wrap ax-i-sec">
        <div className="ax-lbl-q">02 · Models</div>
        <h2 id="i-models-h" className="ax-i-h2">The model behind each feature.</h2>
        <div className="ax-i-tablebox">
          <ModelTable state={state} onRetry={retry} />
        </div>
        <p className="ax-i-fine">Read from the model registry each time the page opens.</p>
      </div>
    </section>
  );
}

export default function IntelligencePage() {
  return (
    <SitePage title="Intelligence" className="ax-i">
      <Hero />
      <Example />
      <Research />
      <Models />
    </SitePage>
  );
}
