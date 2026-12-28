import React from 'react';
import './demonstration.css';

/**
 * A worked example on the public site (D7010, #7010), from the Public Site
 * Platform canvas (D6980): what went in, what came out, and what the example
 * does not show. Every one carries the "Demonstration" label, because the
 * company, the people and the words in it are invented.
 */
export const DEMONSTRATION_LABEL = 'Demonstration · fictional company, Company A';

/** One panel. `title` is its heading; `kicker` the small label under it. */
export function DemoPanel({ title, kicker, children }) {
  return (
    <article className="ax-card ax-demo-panel">
      <h3 className="ax-demo-panel-t">{title}</h3>
      {kicker && <div className="ax-lbl-q">{kicker}</div>}
      {children}
    </article>
  );
}

/** The section. `id` is where a link lands; `limit` is the third panel, which every example has. */
export default function Demonstration({ id, title, limit, band = false, children }) {
  const h = `${id}-h`;
  return (
    <section id={id} aria-labelledby={h} className={`ax-demo${band ? ' is-band' : ''}`}>
      <div className="ax-wrap">
        <div className="ax-demo-head">
          <h2 id={h} className="ax-demo-t">{title}</h2>
          <span className="ax-demo-chip">{DEMONSTRATION_LABEL}</span>
        </div>
        <div className="ax-demo-grid">
          {children}
          <DemoPanel title="What this example does not show"><p>{limit}</p></DemoPanel>
        </div>
      </div>
    </section>
  );
}
