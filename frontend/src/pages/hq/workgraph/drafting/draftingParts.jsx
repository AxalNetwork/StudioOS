// D5582 part 6 (#5582): the WorkGraph drafting page's shared parts — the header, the kind, access, outcome, reason,
// sensitive and head-state marks, the Off, Refused, Changed and refusal states, and the ◇ mark for a value the Worker
// does not serve yet. The list (`DraftingPage.jsx`, WG-10) and one asset (`DraftingAsset.jsx`, WG-11 to WG-14) both
// draw from here, on the release pages' card, cell and button classes (`../../releases/releaseParts.jsx`).
import { Link } from 'react-router-dom';
import { StateChip } from '../../../../ui/Honesty.jsx';
import { CARD, SMALL, BTN, FOCUS } from '../../releases/releaseParts';
import {
  BASE_PATH, kindOf, accessOf, sensitiveOf, groupOfOutcome, reasonWord, refusalWords, isStale,
} from './draftingModel';

export { CARD, HEAD, CELL, SMALL, MONO, FOCUS, BTN, PRIMARY, INPUT, TONE, useRead, Skeleton, Uid, Digest } from '../../releases/releaseParts';

const PILL = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold';

/** Platform › Infrastructure › WorkGraph › Drafting, then `trail` ({ label, to } or { label }). */
export function Crumbs({ trail = [] }) {
  return (
    <nav aria-label="Breadcrumb" className="text-[11px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400">
      <Link to="/admin/platform" className={`hover:underline ${FOCUS}`}>Platform</Link> › <span>Infrastructure</span> ›{' '}
      <Link to="/admin/workgraph/in-flight" className={`hover:underline ${FOCUS}`}>WorkGraph</Link> ›{' '}
      {trail.length ? <Link to={BASE_PATH} className={`hover:underline ${FOCUS}`}>Drafting</Link> : <span className="text-axal-ink dark:text-gray-100">Drafting</span>}
      {trail.map((st, i) => <span key={i}> › {st.to ? <Link to={st.to} className={`hover:underline ${FOCUS}`}>{st.label}</Link> : <span className="text-axal-ink dark:text-gray-100">{st.label}</span>}</span>)}
    </nav>
  );
}

/** The scope chips every board carries: preview, Super Admin, the selected company, and the two-step note. */
export function ScopeChips({ companyId }) {
  return (
    <div className="flex flex-col items-start gap-1.5 text-[11px] text-axal-muted md:items-end dark:text-gray-400" data-testid="drafting-scope">
      <span className="flex flex-wrap gap-1.5">
        <span className={`${PILL} border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300`}><span aria-hidden="true">◆</span>Preview · drafting</span>
        <span className={`${PILL} border-gray-300 text-gray-700 dark:border-gray-700 dark:text-gray-300`}><span aria-hidden="true">◎</span>Super Admin</span>
        <span className={`${PILL} border-gray-300 text-gray-700 dark:border-gray-700 dark:text-gray-300`}><span aria-hidden="true">◎</span>{companyId ? `Company #${companyId}` : 'No company selected'}</span>
      </span>
      <span>Writes ask for a recent two-step check</span>
    </div>
  );
}

/** A value the Worker does not serve yet: the canvas's ◇ tag, naming the issue that owns it. */
export const Pending = ({ children, issue = '#8833' }) => (
  <span className="inline-flex items-center gap-1 rounded border border-dashed border-violet-400 px-1.5 text-[10px] font-semibold text-violet-800 dark:border-violet-500 dark:text-violet-300" title="Needs backend work">
    <span aria-hidden="true">◇</span>{issue} {children}
  </span>
);
/** Not recorded, with its reason visible, and the ◇ tag when a later issue would record it. */
export const NotServed = ({ reason, pending }) => (
  <span className="inline-flex flex-wrap items-center gap-1"><StateChip kind="not_recorded" /><span className={SMALL}>{reason}</span>{pending && <Pending>{pending}</Pending>}</span>
);

export function KindMark({ kind }) {
  const k = kindOf(kind);
  return <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100"><span aria-hidden="true">{k?.glyph || '?'}</span>{k?.label || String(kind)}</span>;
}
export function AccessMark({ value }) {
  const a = accessOf(value);
  return <span className="inline-flex items-center gap-1 text-[12px] text-axal-ink dark:text-gray-200"><span aria-hidden="true">{a.glyph}</span>{a.label}</span>;
}
export function Sensitive({ category }) {
  const [g, w] = sensitiveOf(category);
  return <span className={`${PILL} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200`}><span aria-hidden="true">{g}</span>{w}</span>;
}
export function Outcome({ outcome, group }) {
  const g = group || groupOfOutcome(outcome);
  const tone = g?.key === 'conflict' ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-300'
    : g?.key === 'unchanged' ? 'border-gray-300 text-gray-700 dark:border-gray-700 dark:text-gray-300'
      : 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300';
  return <span className={`${PILL} ${tone}`}><span aria-hidden="true">{g?.glyph || '?'}</span>{g?.label || String(outcome)}</span>;
}
export const Reason = ({ reason }) => <span className={`${PILL} border-gray-400 text-gray-800 dark:border-gray-500 dark:text-gray-200`}><span aria-hidden="true">!</span>{reasonWord(reason)}</span>;

/** The head's state against the domain row: Current, Changed outside WorkGraph, or Reapproval required. */
export function HeadState({ kind }) {
  if (kind === 'changed') return <span className={`${PILL} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200`} data-testid="drafting-changed"><span aria-hidden="true">△</span>Changed outside WorkGraph</span>;
  if (kind === 'reapproval') return <span className={`${PILL} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200`}><span aria-hidden="true">↻</span>Reapproval required</span>;
  return <span className={`${PILL} border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300`}><span aria-hidden="true">✓</span>Current</span>;
}

export function Off() {
  return (
    <section className={CARD} role="status" data-testid="drafting-off">
      <p className="flex items-center gap-2 text-[14px] font-bold text-axal-ink dark:text-white"><StateChip kind="refused" label="Drafting unavailable on this deployment" /></p>
      <p className={`mt-1 ${SMALL}`}>Drafting runs only on the HQ preview deployment with its preview switch on (WORK_GRAPH_DRAFTING). The owner switches the drafting preview on. Nothing is read while it is off, so nothing is shown as empty.</p>
    </section>
  );
}
export function Refused({ message }) {
  return (
    <section className={CARD} role="status" data-testid="drafting-refused">
      <p className="text-[14px] font-bold text-axal-ink dark:text-white"><StateChip kind="refused" label="Not a Super Admin" /></p>
      <p className={`mt-1 ${SMALL}`}>{message || 'Drafting is for Super Admins on HQ.'} The owner grants Super Admin.</p>
    </section>
  );
}
export function NoCompany() {
  return (
    <section className={CARD} role="status" data-testid="drafting-no-company">
      <p className="text-[14px] font-bold text-axal-ink dark:text-white"><StateChip kind="refused" label="No company selected" /></p>
      <p className={`mt-1 ${SMALL}`}>Drafting acts in one company: the one selected in the company switcher, which you must belong to. Choose a company there; nothing is read until you do.</p>
    </section>
  );
}

/** A write's refusal, in the canvas's words; a stale one offers Read again. */
export function Refusal({ refusal, onReload }) {
  if (!refusal) return null;
  const stale = isStale(refusal);
  const w = refusalWords(refusal);
  return (
    <div role="alert" className={`rounded-lg border p-3 text-[12px] ${stale ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200' : 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-200'}`} data-testid="drafting-refusal">
      <p className="font-semibold"><span aria-hidden="true">{stale ? '◷ ' : '⦸ '}</span>{w.title}</p>
      <p className="mt-0.5">{w.body}</p>
      <p className="mt-0.5 font-mono text-[10px] opacity-80">{refusal.code}</p>
      {stale && onReload && <button type="button" className={`${BTN} mt-2`} onClick={onReload}>Read again</button>}
    </div>
  );
}

/** A measured None: a circle and the word, never the Not recorded shape. */
export const NoneMark = ({ children = 'None' }) => (
  <span className="inline-flex items-center gap-1 rounded-full border border-gray-300 px-2 py-px text-[11px] font-bold text-gray-700 dark:border-gray-600 dark:text-gray-300" data-platform-state="none"><span aria-hidden="true">○</span>{children}</span>
);

/** A key-value row of a card. */
export const Row = ({ k, children }) => (
  <div className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-2 border-t border-axal-hairline py-1.5 text-[12px] first:border-t-0 dark:border-gray-800">
    <span className={SMALL}>{k}</span><span className="min-w-0 break-words text-axal-ink dark:text-gray-100">{children}</span>
  </div>
);
