/**
 * D7753 part 2 (#7753) — bulk mapping from a private file on this device (FND-I09, "Company or round · bulk
 * mapping"), in the shared Sheet: choose → preview (`POST /mappings/bulk/preview`, writes nothing) → apply with the
 * preview's digest (`POST /mappings/bulk/apply`). The file is read in this browser into memory and dropped when the
 * Sheet closes: never stored, never re-offered, its name never shown. Preview and result name records by id and count
 * only. A list the Worker refuses is refused whole, in our words for its code and the row it names.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Sheet } from '../../../ui';
import { researchSourceMappingsApi } from '../../../lib/api/researchSourceMappings.js';
import { DECISION_LABEL, MAX_LIST, problemSentence, readMappingFile, refusalSentence, workerCount, words } from './mappingModel';
import { btn, foot, mono, primaryBtn } from './consoleKit';

/** D7754: a figure as the Worker sent it, or "not recorded" (never NaN, never 0 for a missing one). */
const figure = (n) => { const c = workerCount(n); return c == null ? 'not recorded' : c.toLocaleString('en-US'); };

const STEPS = ['Choose a file', 'Preview', 'Result'];

export default function BulkMapping({ onClose, returnFocusTo }) {
  const [list, setList] = useState(null);
  const [phase, setPhase] = useState('choose');
  const [problem, setProblem] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const input = useRef(null);
  const said = useRef(null);
  const step = phase === 'choose' || phase === 'reading' ? 0 : phase === 'done' ? 2 : 1;
  const busy = phase === 'reading' || phase === 'previewing' || phase === 'applying';

  useEffect(() => { if (phase === 'done' || phase === 'previewed') said.current?.focus?.(); }, [phase]);

  const choose = async (file) => {
    setProblem(null); setRefusal(null); setPreview(null); setList(null);
    if (!file) return;
    setPhase('reading');
    try {
      let text;
      try { text = await file.text(); } catch { text = null; }
      setList(readMappingFile(text));
      setPhase('chosen');
    } catch (e) {
      setProblem(problemSentence(e));
      setPhase('choose');
    } finally {
      if (input.current) input.current.value = '';
    }
  };

  const runPreview = async () => {
    if (!list || busy) return;
    setPhase('previewing'); setRefusal(null);
    try {
      setPreview(await researchSourceMappingsApi.bulkPreview({ entries: list.entries }));
      setPhase('previewed');
    } catch (e) {
      setRefusal(refusalSentence(e));
      setPhase('chosen');
    }
  };

  const apply = async () => {
    if (!list || !preview?.preview_digest || busy) return;
    setPhase('applying'); setRefusal(null);
    try {
      setResult(await researchSourceMappingsApi.bulkApply({ entries: list.entries, preview_digest: preview.preview_digest }));
      setPhase('done');
    } catch (e) {
      setRefusal(refusalSentence(e));
      setPhase('previewed');
    }
  };

  const close = () => { if (!busy) onClose(phase === 'done'); };
  const footer = (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <button type="button" className={btn} onClick={close} aria-disabled={busy}>{phase === 'done' ? 'Close' : 'Cancel'}</button>
      {phase === 'chosen' || phase === 'previewing' ? <button type="button" className={primaryBtn} aria-disabled={busy} onClick={runPreview}>Preview</button> : null}
      {phase === 'previewed' || phase === 'applying' ? (
        <button type="button" className={primaryBtn} aria-disabled={busy || !preview?.would_change} onClick={() => { if (preview?.would_change) apply(); }}>
          {workerCount(preview?.would_change) ? `Apply ${figure(preview.would_change)} decisions` : 'Nothing to apply'}
        </button>
      ) : null}
    </div>
  );

  return (
    <Sheet title="Map records from a file" eyebrow="Staged records · bulk mapping" width={640} onClose={close} returnFocusTo={returnFocusTo} footer={footer} testId="source-import-bulk-sheet">
      <div className="grid gap-4 px-5 py-4">
        <ol aria-label="Steps" className="flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i === step ? 'step' : undefined} className={i === step ? 'font-bold text-axal-ink dark:text-gray-100' : 'text-axal-muted dark:text-gray-400'}>
              <span className={mono}>{i < step ? '✓' : i + 1}</span> {s}
            </li>
          ))}
        </ol>

        {step === 0 ? (
          <div className="grid gap-2">
            <p className="text-[13px] text-axal-ink dark:text-gray-100">A CSV whose header names its columns, or JSON entries: <span className={mono}>source_key, provider_record_id, kind, decision</span>, and for a link <span className={mono}>target_type, target_id, ground</span>, with <span className={mono}>reason</span> where the decision needs one. At most {MAX_LIST} rows. A private note is never read from a file.</p>
            <label className="grid gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
              The mapping file
              <input ref={input} type="file" accept=".csv,.json,text/csv,application/json" className="text-[13px]" onChange={(e) => choose(e.target.files?.[0])} data-testid="source-import-bulk-file" />
            </label>
            <p className={foot}>Read in this browser, not uploaded whole, and dropped when this closes.</p>
            {phase === 'reading' ? <p role="status" className={foot}>Reading the file…</p> : null}
          </div>
        ) : null}

        {problem ? <p role="alert" className="text-[13px] text-red-700 dark:text-red-300" data-testid="source-import-bulk-problem">{problem}</p> : null}

        {list && step >= 0 && phase !== 'done' ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px] text-axal-ink dark:text-gray-100" data-testid="source-import-bulk-rows">
            <dt className={foot}>Rows</dt><dd className={mono}>{list.rows.toLocaleString('en-US')}</dd>
            {Object.entries(list.byDecision).map(([d, n]) => (
              <React.Fragment key={d}><dt className={foot}>{words(DECISION_LABEL, d) || 'A decision the Worker will check'}</dt><dd className={mono}>{n.toLocaleString('en-US')}</dd></React.Fragment>
            ))}
          </dl>
        ) : null}

        {preview && phase !== 'done' ? (
          <div ref={said} tabIndex={-1} role="status" className="rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid="source-import-bulk-preview">
            <p className="text-[13px] font-bold text-axal-ink dark:text-gray-100">Nothing has been written.</p>
            <p className={`${mono} text-axal-ink dark:text-gray-100`}>{figure(preview.entries)} checked · {figure(preview.would_change)} would change · {figure(preview.unchanged)} already stand</p>
            <p className={foot}>Preview by store id and count only. Applying names this preview's digest, so a record changed since is refused.</p>
          </div>
        ) : null}

        {refusal ? (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-900/20" data-testid="source-import-bulk-refused">
            <p className="text-[13px] font-bold text-red-800 dark:text-red-200">Refused whole</p>
            <p className="text-[13px] text-axal-ink dark:text-gray-100">{refusal}</p>
          </div>
        ) : null}

        {phase === 'done' && result ? (
          <div ref={said} tabIndex={-1} role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-900/20" data-testid="source-import-bulk-result">
            <p className="text-[13px] font-bold text-axal-ink dark:text-gray-100">Applied</p>
            <p className={`${mono} text-axal-ink dark:text-gray-100`}>{figure(result.written)} decisions written · {figure(result.unchanged)} already stood</p>
            <p className={foot}>Each decision is in its record's history. The file is not kept.</p>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
