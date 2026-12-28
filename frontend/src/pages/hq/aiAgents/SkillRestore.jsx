/**
 * D4537 part 2 (#4537; canvas "Skill Library v2 Restore", D4956-p1) — on a From Axal skill's detail
 * (`/hq/ai-agents/skills/:uid/edit`, Super Admins only):
 *
 *   SK-26  `PublishedVersions`  every published version as a table (cards below 640px) with "Restore as draft…",
 *                               the current row too (Q1 A), and "The draft has edits that were never published"
 *                               only when the current version's definition hash was recorded.
 *   SK-27  `RestoreDialog`      a published version, what happens, the draft → vK diff and a required reason.
 *   SK-28  `DiscardConfirm`     opens only after the Worker answers 409 `draft_has_changes`; "Discard edits and
 *                               restore vK" re-sends with `discard_draft: true`, "Keep my draft" sends nothing.
 *   SK-29  `Restored`           the answer in words: the toast, readiness from its `freshness`, the discarded line.
 *   SK-30  `RefusalCard`        one card per refusal code, the code shown in mono.
 *   history `LifecycleHistory`  `GET /:uid` `timeline`: publishes, decided reviews, restores and retirement.
 *
 * Worker: `POST /api/admin/ai-agents/skills/:uid/restore` (`adminHqSkillsApi.restore`), `GET /:uid/diff`,
 * `GET /:uid/pins`. A restore publishes nothing and moves no agent; the draft goes through the existing review,
 * evals and Publish gate. Eadwyn's proposals for the version (SK-26) and the reason (SK-27) are
 * `SkillRestoreProposals.jsx` (part 6); neither sends a restore.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Card } from '../../../ui';
import Lightbox from '../../../ui/Lightbox.jsx';
import { adminHqSkillsApi } from '../../../lib/api/adminHqSkills.js';
import { refusalOf } from './refusals.js';
import { readiness } from './releaseModel.js';
import { diffRows, reusedLine } from './skillLifecycleModel.js';
import { NOT_RECORDED } from './aiAgentsModel.js';
import {
  REASON_MAX, RESTORE_REASON_ERROR, RESTORE_RULE, editedAt, lastEdit, reasonState, restoreRefusal, restoredFrom, restoredLines,
  stillSuggested, timelineNotes, timelineRow, unpublishedEdits, versionRows,
} from './restoreModel.js';
import { ReasonSuggestion, VersionProposal } from './SkillRestoreProposals.jsx';

const H3 = 'text-[14px] font-bold text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';
const CELL = 'px-3 py-2 align-top text-[12.5px] text-axal-ink dark:text-gray-200';
const BTN = 'min-h-[44px] rounded-lg border border-axal-hairline bg-white px-3 py-1.5 text-[12.5px] font-semibold text-axal-ink disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-0 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200';
const PRIMARY = 'min-h-[44px] rounded-lg bg-axal-violet px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0';
const DANGER = 'min-h-[44px] rounded-lg bg-red-700 px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 dark:bg-red-600';
const FIELD = 'mt-1 w-full rounded-lg border border-axal-hairline bg-white px-2.5 py-1.5 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const LABEL = 'block text-[12.5px] font-semibold text-axal-ink dark:text-gray-200';
const CODE = 'rounded bg-gray-100 px-1 font-mono text-[11.5px] text-axal-ink dark:bg-gray-800 dark:text-gray-200';
const REC_TONE = {
  ok: 'text-emerald-700 dark:text-emerald-300',
  missing: 'text-axal-muted dark:text-gray-400',
  unreadable: 'text-amber-800 dark:text-amber-300',
};

function Agents({ agents }) {
  if (agents.state === 'value') return <span className="font-mono">{agents.value}</span>;
  if (agents.state === 'loading') return <span className={MUTED}>Reading…</span>;
  if (agents.state === 'unreadable') return <span className="text-amber-800 dark:text-amber-300">Unavailable · couldn’t be read</span>;
  return <span className={MUTED}>{NOT_RECORDED}</span>;
}

const Holds = () => <span className="text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300">The draft holds this version</span>;

function RestoreButton({ row, onRestore }) {
  if (row.holds) return <Holds />;
  if (!row.canRestore) return null;
  return <button type="button" className={BTN} onClick={() => onRestore(row.version)} data-testid="restore-open" aria-label={`Restore v${row.version} as draft…`}>Restore as draft…</button>;
}

/** SK-26 — the Published versions table, and its phone cards (SK-32 A). */
export function PublishedVersions({ skill, versions, pins, onRestore, restoredLine }) {
  const rows = versionRows(skill, versions, pins);
  const edits = unpublishedEdits(skill, versions);
  return (
    <Card className="space-y-3 px-4 py-4" data-testid="restore-versions">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className={H3}>Published versions</h3>
        <span className={MUTED}>Immutable · {rows.length} {rows.length === 1 ? 'version' : 'versions'}</span>
      </div>
      {!rows.length ? (
        <p className="text-[13px] font-semibold text-axal-ink dark:text-gray-100" data-testid="restore-empty">Nothing to restore until v1 is published.</p>
      ) : <>
        {edits === true ? (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-testid="restore-unpublished">
            <strong>The draft has edits that were never published.</strong> {lastEdit(skill)}
          </p>
        ) : null}
        {restoredLine ? <p className={MUTED} data-testid="restore-from-line">{restoredLine}</p> : null}
        <p className={MUTED}>{RESTORE_RULE}</p>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full border-collapse text-left" data-testid="restore-table">
            <thead className="border-b border-axal-hairline dark:border-gray-800">
              <tr className="text-[11.5px] uppercase tracking-wide text-axal-muted dark:text-gray-400">
                <th scope="col" className="px-3 py-2">Version</th><th scope="col" className="px-3 py-2">Published</th><th scope="col" className="px-3 py-2">By</th>
                <th scope="col" className="px-3 py-2">Release note</th><th scope="col" className="px-3 py-2">Approved by</th>
                <th scope="col" className="px-3 py-2">Runs at publish</th><th scope="col" className="px-3 py-2">Agents pinned now</th>
                <th scope="col" className="px-3 py-2"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.version} className="border-b border-axal-hairline last:border-0 dark:border-gray-800" data-testid="restore-row" data-version={r.version}>
                  <td className={CELL}>
                    <strong className="font-mono">v{r.version}</strong>{r.current ? <span className="ml-2 rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-axal-violet dark:bg-violet-950/40 dark:text-violet-300">Current</span> : null}
                    <span className={`block text-[11.5px] ${REC_TONE[r.record.kind]}`}>{r.record.text}</span>
                  </td>
                  <td className={CELL}>{r.published ?? NOT_RECORDED}</td>
                  <td className={CELL}>{r.by ?? NOT_RECORDED}</td>
                  <td className={CELL}>{r.note ?? NOT_RECORDED}</td>
                  <td className={CELL}>{r.approvedBy ?? NOT_RECORDED}</td>
                  <td className={`${CELL} font-mono`}>{r.runs ?? NOT_RECORDED}</td>
                  <td className={CELL}><Agents agents={r.agents} /></td>
                  <td className={`${CELL} text-right`}><RestoreButton row={r} onRestore={onRestore} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="space-y-2 sm:hidden" data-testid="restore-cards">
          {rows.map((r) => (
            <li key={r.version} className="space-y-1 rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-800">
              <p className="flex items-baseline justify-between gap-2 text-[13px] text-axal-ink dark:text-gray-100"><span><strong className="font-mono">v{r.version}</strong>{r.current ? ' · Current' : ''}</span><span className={MUTED}>{r.published ?? NOT_RECORDED}</span></p>
              <p className={MUTED}>By {r.by ?? NOT_RECORDED} · Note: {r.note ?? NOT_RECORDED}</p>
              <p className={MUTED}>Agents pinned now: <Agents agents={r.agents} /></p>
              <p className={`text-[11.5px] ${REC_TONE[r.record.kind]}`}>{r.record.text}</p>
              <RestoreButton row={r} onRestore={onRestore} />
            </li>
          ))}
        </ul>
        <p className={MUTED}>Agents move to a new version only when their team re-pins them.</p>
      </>}
    </Card>
  );
}

/** SK-30 — one refusal, its code in mono. */
export function RefusalCard({ refusal, onReload }) {
  return (
    <div role="alert" className="space-y-1 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-[12.5px] text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200" data-testid="restore-refusal" data-code={refusal.code ?? ''}>
      <p><strong>Refused</strong>{refusal.code ? <> · <code className={CODE}>{refusal.status} {refusal.code}</code></> : null}</p>
      <p>{refusal.text}</p>
      {refusal.detail ? <p>{refusal.detail}</p> : null}
      {refusal.next === 'reload' && onReload ? <button type="button" className={BTN} onClick={onReload}>Reload</button> : null}
    </div>
  );
}

function DiffBlock({ uid, version }) {
  const [state, setState] = useState({ loading: true });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    adminHqSkillsApi.diff(uid, { from: 'draft', to: `v${version}` })
      .then((d) => { if (live) setState({ rows: diffRows(d) }); })
      .catch(() => { if (live) setState({ error: true }); });
    return () => { live = false; };
  }, [uid, version, attempt]);
  return (
    <section className="space-y-1" data-testid="restore-diff">
      <h4 className="text-[12.5px] font-semibold text-axal-ink dark:text-gray-200">What changes in the draft <span className={MUTED}>· draft → v{version}</span></h4>
      {state.loading ? <p role="status" className={MUTED}>Reading the comparison…</p> : null}
      {state.error ? <p className="text-[12.5px] text-amber-800 dark:text-amber-300" data-testid="restore-diff-unreadable">Unavailable · the comparison couldn’t be read. The reason and Restore still work. <button type="button" className="underline" onClick={() => setAttempt((n) => n + 1)}>Try again</button></p> : null}
      {state.rows ? (state.rows.changed ? (
        <div className="space-y-1 text-[12.5px] text-axal-ink dark:text-gray-200">
          {state.rows.fields.map((f) => <p key={f.label}><strong className="capitalize">{f.label}</strong>: {f.from} → {f.to}</p>)}
          <ol className="list-decimal space-y-0.5 pl-5">
            {state.rows.steps.map((s, i) => <li key={i} className={s.kind === 'added' ? 'text-emerald-700 dark:text-emerald-300' : s.kind === 'removed' ? 'text-red-700 line-through dark:text-red-300' : MUTED}>{s.kind === 'added' ? '+ ' : s.kind === 'removed' ? '− ' : ''}{s.text}</li>)}
          </ol>
        </div>
      ) : <p className={MUTED}>The draft already matches v{version}.</p>) : null}
    </section>
  );
}

/** SK-27 and SK-28 — the restore dialog, and the discard confirmation it becomes after `draft_has_changes`. */
export function RestoreDialog({ skill, versions, initialVersion, onClose, onRestored, onReload }) {
  const published = [...(versions ?? [])].sort((a, b) => b.version - a.version);
  const [version, setVersion] = useState(initialVersion ?? published[0]?.version);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  // Every reason Eadwyn suggested here: none of them can be sent as written (owner Q2, A).
  const [suggested, setSuggested] = useState([]);
  const field = useRef(null);
  const r = reasonState(reason);
  const unedited = stillSuggested(reason, suggested);
  const fieldError = (touched && !r.fits && r.length > 0) || refusal?.field;

  const send = async (discard) => {
    setBusy(true); setRefusal(null); setFailed(false);
    try {
      const answer = await adminHqSkillsApi.restore(skill.uid, { fromVersion: version, reason, discardDraft: discard });
      onRestored(answer);
    } catch (e) {
      const { code, data } = refusalOf(e);
      if (code === 'draft_has_changes' && !discard) setConfirm(true);
      else if (code || e?.status === 403 || e?.status === 404) {
        setConfirm(false);
        setRefusal(restoreRefusal(code || (e?.status === 403 ? 'forbidden' : 'not_found'), data, version));
      } else setFailed(true);
    } finally { setBusy(false); }
  };

  // Two dialogs, not one redrawn: each key mounts its own, so focus moves into it and Tab stays there.
  if (confirm) {
    return (
      <Lightbox key="discard" label="The draft has edits that were never published" title="The draft has edits that were never published" sub="The server answered draft_has_changes"
        onClose={() => setConfirm(false)} width={560} phone="sheet" testId="restore-discard"
        footer={<div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} disabled={busy} onClick={() => setConfirm(false)}>Keep my draft</button>
          <button type="button" className={DANGER} disabled={busy} aria-busy={busy || undefined} onClick={() => send(true)}>{busy ? 'Restoring…' : `Discard edits and restore v${version}`}</button>
        </div>}>
        <div className="space-y-3 px-5 py-4 text-[13px] text-axal-ink dark:text-gray-100">
          <p>Restoring v{version} replaces them. They are kept in the audit log, not in the draft.</p>
          <dl className="grid grid-cols-[minmax(0,9rem)_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            <dt className="font-semibold">Last edited by</dt><dd>{skill.updated_by?.name || NOT_RECORDED}</dd>
            <dt className="font-semibold">Last edited at</dt><dd>{editedAt(skill) ?? NOT_RECORDED}</dd>
          </dl>
          <div><p className="text-[12.5px] font-semibold">Your reason · read only</p><p className="mt-1 whitespace-pre-wrap rounded-lg border border-axal-hairline bg-gray-50 px-2.5 py-1.5 dark:border-gray-700 dark:bg-gray-800">{reason}</p></div>
          {failed ? <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-300">The restore didn’t go through. Nothing changed. Your reason is kept.</p> : null}
        </div>
      </Lightbox>
    );
  }

  return (
    <Lightbox key="restore" label={`Restore ${skill.name} as the draft`} title={`Restore ${skill.name} v${version} as the draft`} sub="Copies a published version into the draft. Publishes nothing."
      onClose={onClose} width={640} phone="sheet" testId="restore-dialog"
      footer={<div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={BTN} disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className={PRIMARY} disabled={busy || !r.fits || unedited} aria-busy={busy || undefined}
          title={!r.fits ? 'Write a reason of at least 10 characters' : unedited ? 'Change Eadwyn’s suggestion first' : undefined} onClick={() => send(false)} data-testid="restore-go">
          {busy ? 'Restoring…' : `Restore v${version} as draft`}
        </button>
      </div>}>
      <div className="space-y-3 px-5 py-4">
        <label className={LABEL}>Version · published versions only
          <select value={version} onChange={(e) => { setVersion(Number(e.target.value)); setRefusal(null); }} className={FIELD} data-testid="restore-version">
            {published.map((v) => <option key={v.version} value={v.version}>v{v.version}{v.published_at ? ` · published ${v.published_at}` : ''}{v.by?.name ? ` · ${v.by.name}` : ''}</option>)}
          </select>
        </label>
        <section className="space-y-1 text-[12.5px] text-axal-ink dark:text-gray-200">
          <h4 className="font-semibold">What happens</h4>
          <ul className="list-disc space-y-0.5 pl-5">
            <li>v{version}’s name, purpose, steps, tools, output kind, tags and roles become the draft. You become its author, so a second Super Admin reviews it.</li>
            <li>Nothing is published and no agent moves. v{skill.version ?? '—'} stays current.</li>
            <li>The draft ships as v{(skill.version ?? 0) + 1} only after a new review, the evals and the Publish gate.</li>
            <li>An open review is withdrawn, because it was asked about another definition.</li>
          </ul>
        </section>
        <DiffBlock uid={skill.uid} version={version} />
        <label className={LABEL}>Reason · required, 10 to {REASON_MAX} characters · kept in the audit log
          <textarea ref={field} value={reason} rows={3} maxLength={REASON_MAX + 50} className={FIELD} placeholder={`Why go back to v${version}?`}
            aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError ? 'restore-reason-error' : undefined}
            onChange={(e) => { setReason(e.target.value); if (refusal?.field) setRefusal(null); }} onBlur={() => setTouched(true)} data-testid="restore-reason" />
        </label>
        <div className="flex justify-between text-[12px]">
          {fieldError ? <span id="restore-reason-error" role="alert" className="text-red-700 dark:text-red-300">{RESTORE_REASON_ERROR}</span> : <span className={MUTED} data-testid="restore-hint">{unedited ? 'Eadwyn’s words. Change them before you restore: the reason is yours.' : r.hint}</span>}
          <span className={MUTED} aria-live="polite" data-testid="restore-count">{r.length} / {REASON_MAX}</span>
        </div>
        <ReasonSuggestion key={version} skill={skill} version={version}
          onUse={(text) => { setSuggested((all) => [...all, text]); setReason(text); if (refusal?.field) setRefusal(null); field.current?.focus?.(); }} />
        {refusal && !refusal.field ? <RefusalCard refusal={refusal} onReload={onReload} /> : null}
        {failed ? <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-300" data-testid="restore-failed">The restore didn’t go through. Nothing changed. Your reason is kept.</p> : null}
      </div>
    </Lightbox>
  );
}

/** SK-29 — the restore's answer: what happened, and readiness from its `freshness`. */
export function Restored({ answer }) {
  const lines = restoredLines(answer);
  const ready = readiness(answer?.freshness);
  const reused = reusedLine(answer?.freshness);
  return (
    <Card className="space-y-2 px-4 py-4" data-testid="restore-done">
      <p role="status" className="text-[13px] font-semibold text-emerald-800 dark:text-emerald-300">{lines.toast}</p>
      <p className="text-[12.5px] text-axal-ink dark:text-gray-200"><strong>{ready.label}</strong>{ready.reasons.length ? `: ${ready.reasons.join(' ')}` : ''}</p>
      {reused ? <p className={MUTED}>{reused}</p> : null}
      {lines.discarded ? <p className={MUTED} data-testid="restore-discarded">{lines.discarded}</p> : null}
      <p className={MUTED}>Ask for a review in the Review card below, then run the evals and publish through the gate.</p>
    </Card>
  );
}

/** The skill's lifecycle history, newest first, from `GET /:uid` `timeline`. */
export function LifecycleHistory({ timeline }) {
  const state = timelineNotes(timeline);
  return (
    <Card className="space-y-2 px-4 py-4" data-testid="restore-history">
      <h3 className={H3}>Lifecycle history</h3>
      {state.unreadable ? <p className="text-[12.5px] text-amber-800 dark:text-amber-300">Unreadable · the history was not in the answer. This is not a claim that nothing happened.</p> : <>
        {state.notes.map((n) => <p key={n} className="text-[12.5px] text-amber-800 dark:text-amber-300" data-testid="restore-history-note">{n}</p>)}
        {!timeline.rows.length ? <p className={MUTED}>Nothing has been published, reviewed, restored or retired yet.</p> : (
          <ol className="space-y-2">
            {timeline.rows.map((row) => {
              const t = timelineRow(row);
              return (
                <li key={row.id} className="rounded-lg border border-axal-hairline px-3 py-2 dark:border-gray-800" data-testid="restore-history-row" data-kind={row.kind}>
                  <p className="text-[12.5px] font-semibold text-axal-ink dark:text-gray-100">{t.title}</p>
                  <p className={MUTED}>{t.by} · {t.at}</p>
                  {t.lines.map((l) => <p key={l} className={MUTED}>{l}</p>)}
                </li>
              );
            })}
          </ol>
        )}
      </>}
    </Card>
  );
}

/** SK-26 to SK-30 together, as the skill detail mounts them. */
export default function SkillRestore({ data, restored, onRestored, reload }) {
  const [pins, setPins] = useState(null);
  const [open, setOpen] = useState(null);
  const uid = data.skill.uid;
  useEffect(() => {
    const controller = new AbortController();
    setPins(null);
    adminHqSkillsApi.pins(uid, { signal: controller.signal })
      .then((p) => { if (!controller.signal.aborted) setPins(Array.isArray(p?.versions) ? p : 'error'); })
      .catch(() => { if (!controller.signal.aborted) setPins('error'); });
    return () => controller.abort();
  }, [uid]);
  return <>
    {restored ? <Restored answer={restored} /> : null}
    <PublishedVersions skill={data.skill} versions={data.versions} pins={pins} onRestore={setOpen} restoredLine={restored ? null : restoredFrom(data.timeline)} />
    {versionRows(data.skill, data.versions, pins).some((r) => r.canRestore) ? (
      <VersionProposal key={`${data.skill.draft_hash}-${data.skill.version}`} skill={data.skill} onAccept={setOpen} onReload={reload} />
    ) : null}
    {open != null ? (
      <RestoreDialog skill={data.skill} versions={data.versions} initialVersion={open} onClose={() => setOpen(null)} onReload={() => { setOpen(null); reload(); }}
        onRestored={(answer) => { setOpen(null); onRestored(answer); }} />
    ) : null}
    <LifecycleHistory timeline={data.timeline} />
  </>;
}
