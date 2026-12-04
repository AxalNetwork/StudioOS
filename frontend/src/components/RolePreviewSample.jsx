/**
 * D9265 (#9265) — the first screen of an HQ-held Investor, Advisor or Operating
 * Partner preview (`Studio Home Role Previews Page.dc.html`, SRP02 to SRP27):
 * one compact notice with "What can I do here?", the Studio heading with the
 * layout in Studio options, one Needs attention card holding a labelled Sample,
 * its read-only sheet, and the withheld parts named once.
 *
 * The sample is bundled (`rolePreviewSamples.js`): this file makes no request,
 * and its sheet's next steps are off. Arrange modules opens main's layout editor
 * unchanged (D4362: the layout is the operator's own); while it is open the
 * modules draw as main draws them in a preview, withheld.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, MoreHorizontal } from 'lucide-react';
import { Sheet } from '../ui';
import { StateChip } from '../ui/Honesty';
import { useViewMode } from '../contexts/ViewModeContext';
import StudioModules from '../pages/studio/StudioModules';
import { ResetDialog } from '../pages/studio/StudioParts';
import { ExampleChip, WithheldChip } from './RolePreviewParts';
import { viewAsPath } from './rolePreviewModel';
import { SAMPLE_COPY, authorityLines, offReason, sampleFor, sheetController, shortLabel, verbLabel } from './rolePreviewSamples';

const SampleChip = () => <ExampleChip>{SAMPLE_COPY.chip}</ExampleChip>;
/** Each home's own heading id, kept so routes and tests that find "Studio" by it still do. */
const TITLE_ID = { investor: 'text-investor-studio-title', partner: 'text-partner-studio-title', advisor: 'text-advisor-studio-title' };

/** One line, with the authority explained once behind a disclosure (SRP11). */
export function RoleSampleNotice({ sample, viewer }) {
  const [open, setOpen] = useState(false);
  const mode = useViewMode();
  const navigate = useNavigate();
  const id = `role-sample-authority-${sample.role}`;
  const lines = authorityLines(sample, { name: viewer?.name, superAdmin: mode?.superAdmin });
  const toTeam = () => {
    mode?.exitPreview?.();
    navigate(viewAsPath(mode?.superAdmin));
  };
  return (
    <section
      role="note"
      aria-label={`${shortLabel(sample)} preview`}
      className="mb-4 rounded-[8px] border border-dashed border-axal-hairline bg-axal-ground px-3 py-2 text-[12.5px] leading-relaxed text-axal-muted dark:border-gray-700 dark:bg-gray-900/40 dark:text-gray-400"
      data-testid={`role-sample-notice-${sample.role}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[.08em] text-axal-faint dark:text-gray-500">
          <Eye size={12} aria-hidden="true" /> {shortLabel(sample)} preview
        </span>
        <span>{SAMPLE_COPY.noticeLine(sample.label)}</span>
        <button
          type="button"
          aria-expanded={open ? 'true' : 'false'}
          aria-controls={id}
          onClick={() => setOpen((v) => !v)}
          className="min-h-11 font-bold text-violet-700 underline sm:min-h-0 dark:text-violet-300"
          data-testid="button-role-sample-authority"
        >
          {SAMPLE_COPY.disclosure} <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
      </div>
      {open && (
        <dl id={id} className="mt-2 grid gap-2 border-t border-axal-hairline pt-2 sm:grid-cols-2 dark:border-gray-700" data-testid="role-sample-authority">
          {lines.map((line, i) => (
            <div key={line.term}>
              <dt className="text-[11px] font-extrabold text-gray-900 dark:text-gray-100">{line.term}</dt>
              <dd className="mt-0.5">
                {line.text}
                {i === lines.length - 1 && (
                  <> <button type="button" onClick={toTeam} className="min-h-11 font-bold text-violet-700 underline sm:min-h-0 dark:text-violet-300" data-testid="role-sample-open-team">{SAMPLE_COPY.openTeam} →</button></>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/** Layout settings, secondary (Q2 A, previews only): Arrange modules opens main's editor; Reset asks first. */
export function StudioOptions({ sample, studio }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const wasEditing = useRef(studio.editing);
  // Done in main's editor returns to Studio with focus on Studio options (SRP11).
  useEffect(() => {
    if (wasEditing.current && !studio.editing) button.current?.focus?.();
    wasEditing.current = studio.editing;
  }, [studio.editing]);
  if (!studio.canCustomise || studio.editing) return null;
  const choose = (act) => { setOpen(false); act(); };
  const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus?.(); } };
  return (
    <div className="relative shrink-0" onKeyDown={onKey}>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open ? 'true' : 'false'}
        aria-label={SAMPLE_COPY.options}
        onClick={() => setOpen((v) => !v)}
        className="sm-btn sm-btn-s min-h-11 sm:min-h-0"
        data-testid="button-studio-options"
      >
        <MoreHorizontal size={14} aria-hidden="true" /> <span className="hidden sm:inline">{SAMPLE_COPY.options}</span>
      </button>
      {open && (
        <div role="menu" aria-label={SAMPLE_COPY.options} className="absolute right-0 z-20 mt-1 w-72 rounded-lg border border-axal-hairline bg-white p-1.5 text-left shadow-lg dark:border-gray-700 dark:bg-gray-900" data-testid="menu-studio-options">
          <button type="button" role="menuitem" onClick={() => choose(studio.customise)} className="flex min-h-11 w-full flex-col items-start rounded-md px-2.5 py-1.5 text-[13px] font-bold hover:bg-axal-ground dark:text-gray-100 dark:hover:bg-gray-800" data-testid="menuitem-arrange-modules">
            {SAMPLE_COPY.arrange}
            <span className="text-[11.5px] font-normal text-axal-muted dark:text-gray-400">{SAMPLE_COPY.arrangeWhy(sample.label)}</span>
          </button>
          <button type="button" role="menuitem" onClick={() => choose(() => studio.setAskReset(true))} className="flex min-h-11 w-full flex-col items-start rounded-md px-2.5 py-1.5 text-[13px] font-bold hover:bg-axal-ground dark:text-gray-100 dark:hover:bg-gray-800" data-testid="menuitem-reset-layout">
            {SAMPLE_COPY.reset(sample.label)}
            <span className="text-[11.5px] font-normal text-axal-muted dark:text-gray-400">{SAMPLE_COPY.resetWhy(sample.modules.length)}</span>
          </button>
          <p className="border-t border-axal-hairline px-2.5 pt-1.5 text-[11.5px] text-axal-muted dark:border-gray-700 dark:text-gray-400">{SAMPLE_COPY.optionsFoot}</p>
        </div>
      )}
    </div>
  );
}

function OffButton({ children, describedBy }) {
  return (
    <button
      type="button"
      aria-disabled="true"
      aria-describedby={describedBy}
      onClick={(e) => e.preventDefault()}
      className="min-h-11 cursor-not-allowed rounded-lg border border-axal-hairline bg-gray-100 px-3 text-[13px] font-semibold text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400"
      data-off="true"
    >
      {children}
    </button>
  );
}

const TONE = {
  ok: 'border-emerald-300 text-emerald-800 dark:border-emerald-500/50 dark:text-emerald-300',
  risk: 'border-amber-300 text-amber-800 dark:border-amber-500/50 dark:text-amber-300',
  none: 'border-gray-300 text-gray-700 dark:border-gray-600 dark:text-gray-300',
};

/** The sheet's body: facts, the role's section, and the next steps, off with their reason. */
export function SampleDetail({ sample }) {
  const why = `role-sample-off-${sample.role}`;
  return (
    <div className="flex flex-col gap-4 px-5 py-4 text-[13px]" data-testid={`role-sample-detail-${sample.role}`}>
      <p className="text-[12px] text-axal-muted dark:text-gray-400">{SAMPLE_COPY.inventedReadOnly}</p>
      <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        {sample.rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-axal-muted dark:text-gray-400">{term}</dt>
            <dd className="font-semibold text-gray-900 dark:text-gray-100">{value}</dd>
          </div>
        ))}
      </dl>
      {sample.sections.map((section) => (
        <section key={section.heading}>
          <h3 className="text-[13px] font-extrabold text-gray-900 dark:text-gray-100">{section.heading}</h3>
          {section.quote && <p className="mt-1.5 border-l-2 border-violet-300 pl-3 italic text-gray-700 dark:border-violet-500/60 dark:text-gray-300">{section.quote}</p>}
          {section.items && (
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {section.items.map((item) => (
                <li key={item.label} className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full border px-2 py-px text-[11.5px] font-bold ${TONE[item.tone] || TONE.none}`}>{item.label}</span>
                  {item.note && <span className="text-[12px] text-axal-muted dark:text-gray-400">{item.note}</span>}
                </li>
              ))}
            </ul>
          )}
          {section.blocker && <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">{section.blocker}</p>}
        </section>
      ))}
      <section>
        <h3 className="text-[13px] font-extrabold text-gray-900 dark:text-gray-100">{sample.nextHeading}</h3>
        <div className="mt-1.5 flex flex-wrap gap-2">{sample.next.map((label) => <OffButton key={label} describedBy={why}>{label}</OffButton>)}</div>
        <p id={why} className="mt-1.5 text-[12px] text-axal-muted dark:text-gray-400">{offReason(sample)}</p>
      </section>
    </div>
  );
}

/** One Needs attention card with the sample, its verb, and the read-only sheet it opens (SRP02 → SRP03 → SRP04). */
export function SampleAttention({ sample, onStatus }) {
  const [open, setOpen] = useState(false);
  const verb = useRef(null);
  const sheet = useMemo(() => sheetController({ setOpen, setStatus: onStatus, trigger: verb }), [onStatus]);
  const heading = `role-sample-attention-${sample.role}`;
  return (
    <section aria-labelledby={heading} className="mb-4 rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900/40" data-testid="role-sample-attention">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 id={heading} className="text-[15px] font-extrabold tracking-tight text-gray-900 dark:text-gray-100">{SAMPLE_COPY.attentionHeading}</h2>
        <SampleChip />
        <span className="text-[12px] text-axal-muted dark:text-gray-400">{SAMPLE_COPY.invented}</span>
      </div>
      <div className="grid gap-3 rounded-lg border-[1.5px] border-dashed border-violet-300 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center dark:border-violet-500/50" data-testid="role-sample-item">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wide text-axal-faint dark:text-gray-500">{sample.kind}</p>
          <p className="mt-0.5 text-[14px] font-extrabold text-gray-900 dark:text-gray-100">{sample.title}</p>
          <p className="mt-0.5 text-[13px] text-gray-700 dark:text-gray-300">{sample.reason}</p>
          <p className="mt-0.5 text-[12px] text-axal-muted dark:text-gray-400">{sample.meta}</p>
        </div>
        <button
          ref={verb}
          type="button"
          onClick={sheet.open}
          aria-label={verbLabel(sample)}
          className="sm-btn sm-btn-p min-h-11 w-full justify-center sm:w-auto"
          data-testid="button-role-sample-open"
        >
          {sample.verb}
        </button>
      </div>
      {open && (
        <Sheet
          label={sample.sheetTitle}
          title={sample.sheetTitle}
          eyebrow={sample.kind}
          onClose={sheet.close}
          returnFocusTo={verb}
          width={560}
          testId="role-sample-sheet"
          headerActions={<SampleChip />}
          footer={(
            <div className="flex w-full flex-wrap items-center gap-3">
              <button type="button" onClick={sheet.close} className="sm-btn sm-btn-p min-h-11" data-testid="button-role-sample-back">{SAMPLE_COPY.back}</button>
              <span className="text-[12px] text-axal-muted dark:text-gray-400">Esc also closes. Focus returns to {sample.verb}.</span>
            </div>
          )}
        >
          <SampleDetail sample={sample} />
        </Sheet>
      )}
    </section>
  );
}

/** The withheld parts, named once (Q3 A): the modules and what sits above them. Collapsed on a phone. */
export function WithheldSummary({ sample }) {
  const [open, setOpen] = useState(false);
  const heading = `role-sample-rest-${sample.role}`;
  const list = `role-sample-rest-list-${sample.role}`;
  return (
    <section aria-labelledby={heading} className="rounded-xl border border-dashed border-axal-hairline px-4 py-3 dark:border-gray-700" data-testid="role-sample-withheld">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={heading} className="text-[14px] font-extrabold text-gray-900 dark:text-gray-100">Also on {sample.who}’s Studio</h2>
        <WithheldChip>{SAMPLE_COPY.withheld}</WithheldChip>
        <button
          type="button"
          aria-expanded={open ? 'true' : 'false'}
          aria-controls={list}
          onClick={() => setOpen((v) => !v)}
          className="min-h-11 text-[12.5px] font-bold text-violet-700 underline sm:hidden dark:text-violet-300"
        >
          {SAMPLE_COPY.restCount(sample.modules.length + sample.own.length)} <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
      </div>
      <div id={list} className={open ? 'mt-2' : 'mt-2 hidden sm:block'}>
        <p className="text-[12.5px] text-axal-muted dark:text-gray-400">{SAMPLE_COPY.restWhy}</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <div>
            <p className="text-[10.5px] font-bold uppercase tracking-wide text-axal-faint dark:text-gray-500">{sample.modules.length} modules</p>
            <ul className="mt-1 text-[13px] text-gray-800 dark:text-gray-200">{sample.modules.map((m) => <li key={m}>{m}</li>)}</ul>
          </div>
          <div>
            <p className="text-[10.5px] font-bold uppercase tracking-wide text-axal-faint dark:text-gray-500">{SAMPLE_COPY.aboveModules}</p>
            <ul className="mt-1 text-[13px] text-gray-800 dark:text-gray-200">{sample.own.map((m) => <li key={m}>{m}</li>)}</ul>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * The preview's Studio, in the 390 order the canvas sets (SRP20): the notice,
 * the role and Studio options, the sample and its verb, then the withheld parts.
 * `as` and `testId` keep the home's own root, so the Dashboard finds it as before.
 */
export default function RolePreviewStudio({ role, studio, user, embedded = false, as: Root = 'section', testId, className = '' }) {
  const sample = sampleFor(role);
  const [status, setStatus] = useState('');
  if (!sample) return null;
  return (
    <Root className={`sm-tokens ${className}`.trim()} data-testid={testId} data-role-sample={role}>
      <RoleSampleNotice sample={sample} viewer={user} />
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {!embedded && <h1 className="text-[22px] font-extrabold tracking-tight text-gray-900 dark:text-gray-100" data-testid={TITLE_ID[role]}>Studio</h1>}
            <span className="rounded-full bg-violet-50 px-2 py-px text-[12px] font-bold text-violet-700 dark:bg-violet-500/15 dark:text-violet-300" data-testid="badge-role-sample-role">{sample.label}</span>
            <StateChip kind="not_applicable" label={SAMPLE_COPY.previewChip} />
          </div>
          <p className="mt-1 text-[13px] text-axal-muted dark:text-gray-400">{sample.sub}</p>
        </div>
        <StudioOptions sample={sample} studio={studio} />
      </header>
      <p role="status" aria-live="polite" className={status ? 'mb-3 text-[12.5px] font-semibold text-gray-700 dark:text-gray-300' : 'sr-only'} data-testid="status-role-sample">{status}</p>
      <SampleAttention sample={sample} onStatus={setStatus} />
      {studio.editing
        ? <StudioModules studio={studio} tiles={{}} withheld />
        : <><WithheldSummary sample={sample} /><ResetDialog studio={studio} /></>}
    </Root>
  );
}
