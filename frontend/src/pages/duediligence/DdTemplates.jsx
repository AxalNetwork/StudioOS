/**
 * D1250 (#3265, DDL13) — Templates, from D1249's store (`GET /api/dd/templates`).
 * A card per depth (Lite, Standard, Deep) with its version, sections and
 * items; the chosen depth's table: each section's weight and its share of the
 * total, whether it blocks, and the items it seeds at each depth.
 *
 * WHO EDITS. The Worker says (`can_edit`): a Super Admin on HQ edits weights
 * and blocking and saves the next version (`POST /api/dd/templates`), which
 * applies to new cases only. Anyone else reads the same table, with the
 * canvas's one sentence: "HQ edits templates. You choose one when you open a
 * case." No disabled control stands in for the editor.
 *
 * D8792-p3 (#8792, DDL30 to DDL38, approved 2026-12-04, every question A):
 * on a phone the table stays one contained region that scrolls sideways
 * (role, label, and a tab stop only while it overflows), the Section column
 * stays put, a line says how many columns are in view, the switch is a
 * 104 × 44 label with its word (Blocks or No), Weight inputs are 64 × 44 and
 * Save takes the full width below md. A 402 is the plan gate (See plans).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { ddDeskApi } from '../../lib/api/ddDesk.js';
import { reportError } from '../../lib/log';
import {
  LIST_LOCKED_SUB, PLANS_PATH, TEMPLATES_NOTE, columnsInView, depthWord, listFailure, lockedTitle, scrollLine, templateBody, templateCard,
  templateDraftState, weightShares,
} from './ddListModel.js';
import { Dialog, Note, Refusal, btnCls, cardCls, eyebrowCls, inputCls, muted, primaryCls, useSend } from './DdUi.jsx';

// DDL38: the Section column stays put while the numbers move; long names wrap inside its 136 px.
const STICKY = 'sticky left-0 z-[1] w-[136px] min-w-[136px] max-w-[136px] [overflow-wrap:anywhere] md:w-auto md:max-w-none';

function SaveDialog({ depth, current, draft, changes, onClose, onSaved }) {
  const { busy, error, send } = useSend();
  const next = current.built_in ? 1 : Number(current.version) + 1;
  const submit = () => send(async () => {
    const r = await ddDeskApi.saveTemplate(depth, templateBody(depth, current, draft).sections);
    onSaved(r?.template);
  }, 'The template could not be saved.');
  return (
    <Dialog title={`Save ${depthWord(depth)} as version v${next}`} testId="dd-template-save" onClose={onClose} onSubmit={submit} action="Save as new version" busy={busy}>
      <ul className="m-0 list-disc space-y-1 pl-5 text-[13px] text-gray-800 dark:text-gray-200" data-testid="dd-template-changes">
        {changes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <p className={`m-0 text-[12.5px] ${muted}`}>A new version applies to new cases. Open cases keep theirs. Every studio opens {depthWord(depth)} cases with it from now on.</p>
      <Refusal text={error} testId="dd-template-save-error" />
    </Dialog>
  );
}

export default function DdTemplates() {
  const [read, setRead] = useState(null);
  const [depth, setDepth] = useState('standard');
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState(null);
  const [saved, setSaved] = useState(null);
  const regionRef = useRef(null);
  const [overflow, setOverflow] = useState({ overflows: false, inView: 6 });

  const load = useCallback(async () => {
    setRead(null);
    try { setRead(await ddDeskApi.templates()); } catch (e) {
      reportError('DdTemplates:read', e);
      setRead(listFailure(e) === 'locked' ? { locked: true, title: lockedTitle(e) } : { failed: true });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const t = read?.templates?.find((x) => x.depth === depth);
  const current = t?.current || null;
  useEffect(() => {
    setDraft(current ? current.sections.map((s) => ({ key: s.key, title: s.title, weight: String(s.weight), blocking: s.blocking })) : null);
    setProblem(null);
  }, [current]);

  // DDL38: the region is focusable and says it scrolls only while the table is wider than it.
  const measure = useCallback(() => {
    const el = regionRef.current;
    if (!el || typeof el.scrollWidth !== 'number' || typeof el.clientWidth !== 'number') return;
    const overflows = el.scrollWidth > el.clientWidth + 1;
    const first = el.querySelector?.('th');
    const sectionW = first && typeof first.offsetWidth === 'number' && first.offsetWidth > 0 ? first.offsetWidth : 136;
    const ths = Array.from(el.querySelectorAll?.('th') || []).slice(1).map((th) => th.offsetWidth).filter((w) => w > 0);
    const inView = columnsInView(el.clientWidth - sectionW, el.scrollLeft, ths.length === 6 ? ths : undefined);
    setOverflow((o) => (o.overflows === overflows && o.inView === inView ? o : { overflows, inView }));
  }, []);
  useEffect(() => {
    measure();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, read, depth]);

  if (!read) {
    return (
      <div aria-busy="true">
        <p role="status" className={`m-0 text-[13px] ${muted}`} data-testid="dd-templates-loading">Reading the templates…</p>
      </div>
    );
  }
  if (read.locked) {
    return (
      <div className={`${cardCls} flex flex-col items-start gap-2 p-5`} data-testid="dd-templates-locked">
        <p className="m-0 inline-flex items-center gap-1.5 text-[12px] font-semibold text-gray-700 dark:text-gray-300"><Lock size={12} aria-hidden="true" />Not on your plan</p>
        <p className="m-0 text-[14px] font-bold text-gray-900 dark:text-gray-100">{read.title}</p>
        <p className={`m-0 text-[12.5px] ${muted}`}>{LIST_LOCKED_SUB}</p>
        <Link to={PLANS_PATH} className={`${primaryCls} min-h-11`} data-testid="dd-templates-see-plans">See plans</Link>
      </div>
    );
  }
  if (read.failed) {
    return (
      <div className={`${cardCls} flex flex-col items-start gap-2 p-5`} data-testid="dd-templates-failed">
        <p className="m-0 text-[14px] font-bold text-gray-900 dark:text-gray-100">The templates could not be read.</p>
        <p className={`m-0 text-[12.5px] ${muted}`}>This is not an empty store: the built-in catalog still opens cases.</p>
        <button type="button" className={`${btnCls} min-h-11`} onClick={load}>Try again</button>
      </div>
    );
  }
  const edit = read.can_edit === true;
  const rows = edit && draft ? draft : (current?.sections || []);
  const shares = weightShares(rows);
  const state = edit && draft && current ? templateDraftState(current, draft) : null;
  const sum = (k) => (current?.sections || []).reduce((a, s) => a + (s.by_depth?.[k] || 0), 0);

  return (
    <div className="flex flex-col gap-4" data-testid="dd-templates">
      {edit
        ? <p className={`m-0 text-[13px] ${muted}`} data-testid="dd-templates-hq">The diligence checklists every studio uses. Weights and blocking sections drive the indicative risk.</p>
        : <Note testId="dd-templates-readonly">{TEMPLATES_NOTE}</Note>}
      <div className="grid gap-2 md:grid-cols-3 md:gap-3" role="group" aria-label="Template depth">
        {read.templates.map((x) => {
          const c = templateCard(x);
          const on = x.depth === depth;
          return (
            <button key={x.depth} type="button" aria-pressed={on} onClick={() => setDepth(x.depth)} data-testid={`dd-template-card-${x.depth}`}
              className={`${cardCls} flex min-h-16 gap-3 p-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 ${on ? 'bg-violet-50 ring-2 ring-violet-500 dark:bg-violet-500/10 dark:ring-violet-400' : 'hover:bg-gray-50 dark:hover:bg-gray-800'}`}>
              <span aria-hidden="true" className={`mt-0.5 h-[18px] w-[18px] flex-none rounded-full ${on ? 'border-[5px] border-violet-600 bg-white dark:border-violet-400 dark:bg-gray-900' : 'border-[1.5px] border-gray-400 dark:border-gray-500'}`} />
              <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="text-[15px] font-bold text-gray-900 dark:text-gray-100">
                  {c.name}
                  {on ? <span className="ml-2 inline-flex h-5 items-center rounded-full border border-violet-200 bg-white px-2 align-[2px] text-[10.5px] font-semibold text-violet-700 dark:border-violet-500/40 dark:bg-gray-900 dark:text-violet-300" data-testid="dd-template-selected">Selected</span> : null}
                </span>
                <span className={`font-mono text-[12px] ${muted}`}>{c.version}</span>
              </span>
              <span className={`mt-1 block text-[12.5px] ${muted}`}>{c.counts}</span>
              <span className={`block text-[12.5px] ${muted}`}>{c.blurb}</span>
              </span>
            </button>
          );
        })}
      </div>

      {current ? (
        <section className={`${cardCls} p-4`} data-testid="dd-template-table">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="m-0 text-[15px] font-bold text-gray-900 dark:text-gray-100">{depthWord(depth)} · {current.built_in ? 'the built-in version' : `version v${current.version}`}</h2>
            {current.created_by_name ? <span className={`text-[12.5px] ${muted}`}>Saved by {current.created_by_name}</span> : null}
            {edit && state && !state.error ? <span className={`text-[12.5px] ${muted}`} data-testid="dd-template-draft">Editing a draft of v{current.built_in ? 1 : Number(current.version) + 1}</span> : null}
          </div>
          <div
            ref={regionRef}
            onScroll={measure}
            role="region"
            aria-label={`${depthWord(depth)} sections`}
            tabIndex={overflow.overflows ? 0 : undefined}
            data-testid="dd-template-region"
            className="overflow-x-auto rounded-[10px] border border-axal-hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 dark:border-gray-800"
            style={{ scrollPaddingLeft: 136 }}
          >
            <table className="w-full min-w-[720px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="bg-[#faf9fc] dark:bg-gray-800/60">
                  {['Section', 'Weight', 'Share', 'Blocking', 'Lite items', 'Standard items', 'Deep items'].map((h, k) => (
                    <th key={h} scope="col" className={`px-3 py-2.5 ${eyebrowCls}${k === 0 ? ` ${STICKY} bg-[#faf9fc] dark:bg-gray-800` : ''}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((s, i) => {
                  const src = current.sections.find((x) => x.key === s.key) || {};
                  return (
                    <tr key={s.key} className="border-t border-axal-hairline dark:border-gray-800" data-testid={`dd-template-row-${s.key}`}>
                      <th scope="row" className={`px-3 py-2.5 font-semibold text-gray-900 dark:text-gray-100 ${STICKY} bg-white dark:bg-gray-900`}>{s.title}</th>
                      <td className="px-3 py-2.5">
                        {edit ? (
                          <input aria-label={`Weight of ${s.title}`} inputMode="decimal" className={`${inputCls.replace('w-full', 'w-16')} h-11 font-mono`} value={s.weight}
                            onChange={(e) => setDraft((d) => d.map((x, j) => (j === i ? { ...x, weight: e.target.value } : x)))} />
                        ) : <span className="font-mono">{s.weight}</span>}
                      </td>
                      <td className="px-3 py-2.5 font-mono">{shares[i] == null ? '—' : `${shares[i]}%`}</td>
                      <td className="px-3 py-2.5">
                        {edit ? (
                          // D8792 (#8792): the switch is named by `aria-label`, not by an `sr-only` span. That span is
                          // `position: absolute` with no positioned ancestor inside the table's `overflow-x-auto`, so it
                          // escaped the scroller and widened the whole document on a phone (325 px at 320, 448 px with
                          // long section names). D8792-p3 (DDL30, Q2 A): the label is the whole 104 × 44 cell and shows
                          // its word, Blocks or No; the switch's name stays "<section> blocks".
                          <label className="inline-flex h-11 min-w-[104px] cursor-pointer items-center gap-2 rounded-lg px-1.5 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-violet-600" data-testid={`dd-template-switch-${s.key}`}>
                            <input type="checkbox" role="switch" aria-label={`${s.title} blocks`} aria-checked={Boolean(s.blocking)} checked={Boolean(s.blocking)}
                              className="h-5 w-5 accent-violet-600"
                              // DDL30C: the browser scrolls only the 20 px box into view; bring the whole ringed cell in.
                              onFocus={(e) => e.currentTarget.parentElement?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })}
                              onChange={(e) => setDraft((d) => d.map((x, j) => (j === i ? { ...x, blocking: e.target.checked } : x)))} />
                            <span aria-hidden="true" className={`text-[12.5px] font-semibold ${s.blocking ? 'text-gray-900 dark:text-gray-100' : muted}`}>{s.blocking ? 'Blocks' : 'No'}</span>
                          </label>
                        ) : (s.blocking ? <span className="inline-flex h-[22px] items-center gap-1 rounded-md border border-gray-300 px-[7px] text-[11.5px] font-semibold text-gray-900 dark:border-gray-600 dark:text-gray-100"><Lock size={11} aria-hidden="true" />Blocking</span> : <span className={muted}>—</span>)}
                      </td>
                      <td className="px-3 py-2.5 font-mono">{src.by_depth?.lite ?? 0}</td>
                      <td className="px-3 py-2.5 font-mono">{src.by_depth?.standard ?? 0}</td>
                      <td className="px-3 py-2.5 font-mono">{src.by_depth?.deep ?? 0}</td>
                    </tr>
                  );
                })}
                <tr className="border-t border-axal-hairline font-bold dark:border-gray-800">
                  <th scope="row" className={`px-3 py-2.5 text-gray-900 dark:text-gray-100 ${STICKY} bg-white dark:bg-gray-900`}>Total</th>
                  <td className="px-3 py-2.5" />
                  <td className="px-3 py-2.5 font-mono">{shares.some((x) => x == null) ? '—' : '100%'}</td>
                  <td className="px-3 py-2.5" />
                  <td className="px-3 py-2.5 font-mono">{sum('lite')}</td>
                  <td className="px-3 py-2.5 font-mono">{sum('standard')}</td>
                  <td className="px-3 py-2.5 font-mono">{sum('deep')}</td>
                </tr>
              </tbody>
            </table>
          </div>
          {scrollLine(overflow.overflows, overflow.inView) ? (
            <p className={`m-0 mt-2 text-[12px] ${muted}`} data-testid="dd-template-scroll-line">{scrollLine(overflow.overflows, overflow.inView)}</p>
          ) : null}
          <p className={`m-0 mt-2 text-[12px] ${muted}`}>The items a template seeds are the catalog’s; a template chooses them and never rewrites them.</p>
          {edit ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className={`text-[12.5px] ${muted}`}>A new version applies to new cases. Open cases keep theirs.</span>
              <button type="button" className={`${primaryCls} min-h-12 w-full justify-center md:min-h-11 md:w-auto lg:min-h-0`} data-testid="dd-template-save-open"
                onClick={() => { const st = templateDraftState(current, draft); if (st.error) setProblem(st.error); else { setProblem(null); setSaving(true); } }}>
                Save as new version
              </button>
            </div>
          ) : null}
          <Refusal text={problem} testId="dd-template-problem" />
          {saved ? <p role="status" className="m-0 mt-2 text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300" data-testid="dd-template-saved">{saved}</p> : null}
          {t?.versions?.length ? (
            <p className={`m-0 mt-3 text-[12px] ${muted}`} data-testid="dd-template-versions">
              Versions: {t.versions.map((v) => (v.built_in ? 'built-in' : `v${v.version}${v.created_by_name ? ` by ${v.created_by_name}` : ''}`)).join(' · ')}
            </p>
          ) : null}
        </section>
      ) : null}

      {saving && current && state ? (
        <SaveDialog depth={depth} current={current} draft={draft} changes={state.changed} onClose={() => setSaving(false)}
          onSaved={(tpl) => { setSaving(false); setSaved(`${depthWord(depth)} version v${tpl?.version ?? ''} is saved. New cases open with it.`); load(); }} />
      ) : null}
    </div>
  );
}
