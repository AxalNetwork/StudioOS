import React, { useEffect, useState } from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { RailTrust } from '../../../ui/RailShell.jsx';
import { RAIL_EMPTY, spineLabel } from '../../../ui/railShell.js';
import { RailSpine } from '../../../ui/WorkerRail.jsx';
import { ARCHIVED } from './archivedModel.js';

/**
 * D9829 part 2 (#9829) — the reduced Eadwyn rail beside Portfolio › Archived (CMP20, CMP20B; the owner's answer of
 * 4 December). Account has no Eadwyn rail anywhere else. It names what is read, lists the one proposal with Review,
 * and says what Eadwyn never does. It reads nothing, runs no model and has no settings: the proposal is the tab's own
 * rule over the trash dates, and it is answered on the tab. Drawn at 1024px and up, where the frame has a column.
 */
export default function ArchivedRail({ proposal }) {
  const [collapsed, setCollapsed] = useState(false);
  // The frame's track narrows through this attribute (`workerRail.css`); it is given back as it was found.
  useEffect(() => {
    const root = globalThis.document?.documentElement;
    if (!root?.setAttribute) return undefined;
    const was = root.getAttribute?.('data-worker-rail') ?? null;
    root.setAttribute('data-worker-rail', collapsed ? 'collapsed' : 'open');
    return () => { if (was == null) root.removeAttribute?.('data-worker-rail'); else root.setAttribute('data-worker-rail', was); };
  }, [collapsed]);
  const count = proposal ? 1 : 0;
  const review = () => {
    const at = document.getElementById?.('archived-proposal');
    at?.scrollIntoView?.({ block: 'center' });
    at?.focus?.();
  };
  return (
    <aside className="fwr" aria-label="Eadwyn AI" data-collapsed={collapsed ? 'true' : 'false'} data-testid="archived-rail">
      <div className="fwr-title">
        <img src="/eadwyn-ai.png" alt="" width="26" height="26" className="fwr-mark" />
        <span className="fwr-title-stack">
          <span className="fwr-title-text">Eadwyn AI</span>
          {collapsed ? null : <small className="fwr-reads">{ARCHIVED.reads}</small>}
        </span>
        {collapsed ? <RailSpine count={count} /> : null}
        <button type="button" className="fwr-toggle" onClick={() => setCollapsed((v) => !v)} aria-expanded={!collapsed} aria-controls="archived-rail-body"
          title={collapsed ? spineLabel(count) : 'Collapse Eadwyn'} data-testid="archived-rail-toggle">
          {collapsed ? <PanelRightOpen size={14} aria-hidden="true" /> : <PanelRightClose size={14} aria-hidden="true" />}
          <span className="fwr-sr">{collapsed ? 'Expand Eadwyn' : 'Collapse Eadwyn'}</span>
        </button>
      </div>
      {collapsed ? null : (
        <div className="fwr-body" id="archived-rail-body">
          <div className="fwr-rb">
            {proposal ? (
              <section className="fwr-sec" aria-labelledby="archived-rail-h">
                <h2 id="archived-rail-h" className="fwr-eyebrow">Proposals waiting<i className="fwr-count"> · 1</i></h2>
                <ul className="fwr-list">
                  <li className="fwr-row">
                    <span className="fwr-row-text"><b>{proposal}</b></span>
                    <button type="button" className="fwr-btn fwr-btn-sm" aria-label={`Review: ${proposal}`} onClick={review} data-testid="archived-rail-review">Review</button>
                  </li>
                </ul>
              </section>
            ) : <p className="fwr-none" data-testid="archived-rail-empty">{RAIL_EMPTY}</p>}
          </div>
          <RailTrust>{ARCHIVED.trust}</RailTrust>
        </div>
      )}
    </aside>
  );
}
