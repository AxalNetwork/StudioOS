/**
 * D9816 (#9816) — the pieces Expertise › Profile draws around its draft (canvas
 * D4823-p2, EX-17 to EX-22): the status line, a field's Changed tag with Show
 * published, the Publish and Discard confirms, the toast, and the ◇ Draft with
 * Eadwyn control that waits for its backend.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { inertOutside, lockScroll, tabbable, tabTarget } from '../../../ui/lightboxFocus.js';
import { useEscapeClose } from '../../../components/useEscapeClose.js';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth';
import { buttonClass, ghostButtonClass } from './kit';
import { stamp, tagDiffText } from './profileDraftModel.js';

/** Focus an element when it can take focus; the test DOM has no focus(). */
export function focusEl(el) {
  if (el && typeof el.focus === 'function') el.focus();
}

const CHIP = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold';
const chip = {
  published: `${CHIP} border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300`,
  draft: `${CHIP} border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300`,
  warn: `${CHIP} border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200`,
  plain: `${CHIP} border-gray-300 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300`,
};

/**
 * "Published [date] · Draft saved [date, time] · only you can see the draft".
 * Each state names itself in words: Unreadable never reads as No draft.
 */
export function StatusLine({ phase, published, draft, unsaved, saving }) {
  const pub = stamp(published?.updated_at);
  let dr;
  if (phase === 'loading') dr = <span role="status">Checking for a draft…</span>;
  else if (phase === 'unreadable') dr = <span className={chip.warn}>Draft unreadable</span>;
  else if (phase === 'none' || phase === 'noProfile') dr = <span className={chip.plain}>No draft</span>;
  else {
    dr = (
      <>
        <span className={chip.draft}>Draft saved <span className="font-mono font-semibold">{stamp(draft?.updated_at, true) || 'time not recorded'}</span></span>
        {phase === 'stale' ? <span className={chip.warn}>▲ Out of date</span> : null}
      </>
    );
  }
  const own = phase === 'draft' || phase === 'stale';
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[12px] text-gray-700 dark:text-gray-300" aria-label="Profile status" data-testid="profile-status" data-phase={phase}>
      <span className={chip.published}>Published</span>
      <span>{pub ? <b>{pub}</b> : 'date not recorded'}</span>
      <span aria-hidden="true">·</span>
      {dr}
      {own ? <span className="text-gray-600 dark:text-gray-400">🔒 only you can see the draft</span> : null}
      {saving ? <span className={chip.plain} role="status">Saving draft…</span> : null}
      {unsaved && !saving ? <span className={chip.warn} data-testid="profile-unsaved">Unsaved edits</span> : null}
    </div>
  );
}

/**
 * Under a field that differs from the published profile: the Changed tag, the
 * tag difference for a list, and Show published (a disclosure, read-only).
 */
export function FieldChange({ fieldKey, label, published, diff }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const tags = diff ? tagDiffText(diff) : '';
  return (
    <div className="mt-1.5 text-[11.5px]" data-testid={`profile-changed-${fieldKey}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 font-bold text-violet-800 dark:text-violet-300">
          <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-violet-600 dark:bg-violet-400" />
          Changed<span className="sr-only"> from the published {label}</span>
        </span>
        {tags ? <span className="text-gray-700 dark:text-gray-300" data-testid={`profile-tags-${fieldKey}`}>{tags}</span> : null}
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}
          className="min-h-[44px] rounded px-1 font-semibold text-emerald-800 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600 lg:min-h-0 dark:text-emerald-300">
          {open ? 'Hide published ▴' : 'Show published ▾'}
        </button>
      </div>
      {open ? (
        <div id={id} className="mt-1 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200">
          <span className="block text-[10px] font-extrabold uppercase tracking-[.09em] text-gray-600 dark:text-gray-400">Published · read-only</span>
          {published}
        </div>
      ) : null}
    </div>
  );
}

/**
 * ◇ Draft with Eadwyn: drawn where the canvas puts it, never a working control.
 * No `expertise/profile` Eadwyn surface exists yet (#9094); until it does the
 * button is disabled and says why.
 */
export function EadwynSeed() {
  const id = useId();
  return (
    <span className="mt-1.5 inline-flex flex-wrap items-center gap-2 text-[11px]">
      <button type="button" disabled aria-describedby={id} data-testid="profile-eadwyn-seed"
        className="inline-flex items-center gap-1 rounded-lg border border-dashed border-violet-300 px-2 py-1 font-semibold text-violet-800 disabled:cursor-not-allowed disabled:opacity-70 dark:border-violet-700 dark:text-violet-300">
        <i aria-hidden="true" className="not-italic">◇</i>Draft with Eadwyn
      </button>
      <span id={id} className="text-gray-600 dark:text-gray-400">Not built yet: Eadwyn has no proposal for this page (#9094).</span>
    </span>
  );
}

/** A modal: inert page behind, Tab kept inside, `initial` focused. A bottom sheet on a phone. */
function Modal({ role = 'dialog', labelledBy, describedBy, initial, onClose, busy, children, testid }) {
  const layer = useRef(null);
  const box = useRef(null);
  const phone = usePhoneWidth();
  useEscapeClose(busy ? null : onClose);
  useEffect(() => {
    const releaseInert = inertOutside(layer.current);
    const releaseScroll = lockScroll(document.body);
    focusEl(initial?.current || tabbable(box.current)[0] || box.current);
    return () => { releaseInert(); releaseScroll(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const keyDown = (e) => {
    if (e.key !== 'Tab') return;
    const targets = tabbable(box.current, document.activeElement);
    const next = tabTarget(targets, document.activeElement, e.shiftKey);
    if (next !== null) { e.preventDefault(); focusEl(targets[next] || box.current); }
  };
  return (
    <div ref={layer} className="fixed inset-0 z-50" role="presentation">
      <div className="absolute inset-0 bg-[rgba(24,24,27,.42)] dark:bg-[rgba(3,7,18,.66)]" aria-hidden="true" onClick={busy ? undefined : onClose} />
      <div ref={box} role={role} aria-modal="true" aria-labelledby={labelledBy} aria-describedby={describedBy} tabIndex={-1}
        onKeyDown={keyDown} data-testid={testid} data-layout={phone ? 'sheet' : 'dialog'}
        className={phone
          ? 'absolute inset-x-0 bottom-0 max-h-[88%] overflow-y-auto rounded-t-[20px] bg-white px-4 pb-[calc(20px+env(safe-area-inset-bottom))] pt-3 shadow-xl dark:bg-gray-950'
          : 'absolute left-1/2 top-[10vh] max-h-[80vh] w-[760px] max-w-[calc(100vw-32px)] -translate-x-1/2 overflow-y-auto rounded-2xl border border-gray-200 bg-white p-5 shadow-2xl dark:border-gray-700 dark:bg-gray-900'}>
        {children({ phone })}
      </div>
    </div>
  );
}

/** EX-18A / EX-21B: "Publish n changes?" as Published → Draft rows, Cancel focused. */
export function PublishConfirm({ title, rows, busy, onCancel, onPublish }) {
  const id = useId();
  const cancel = useRef(null);
  return (
    <Modal labelledBy={`${id}-t`} describedBy={`${id}-d`} initial={cancel} onClose={onCancel} busy={busy} testid="profile-publish-confirm">
      {({ phone }) => (
        <>
          <h2 id={`${id}-t`} className="text-[17px] font-extrabold text-gray-900 dark:text-gray-100">{title}</h2>
          {phone ? (
            <div className="mt-3 space-y-2">
              {rows.map((r) => (
                <div key={r.key} className="rounded-xl border border-gray-200 p-3 text-[12.5px] dark:border-gray-700" data-testid={`profile-publish-row-${r.key}`}>
                  <b className="text-gray-900 dark:text-gray-100">{r.label}</b>
                  <span className="mt-1 block text-[10px] font-extrabold uppercase tracking-[.09em] text-gray-600 dark:text-gray-400">Published</span>
                  <span className="block text-gray-700 line-clamp-2 dark:text-gray-300">{r.published}</span>
                  <span className="mt-1 block text-[10px] font-extrabold uppercase tracking-[.09em] text-violet-800 dark:text-violet-300">Draft</span>
                  <span className="block text-gray-900 line-clamp-2 dark:text-gray-100">{r.draft}</span>
                  {r.tags ? <span className="mt-1 block text-gray-700 dark:text-gray-300">{tagDiffText(r.tags)}</span> : null}
                </div>
              ))}
            </div>
          ) : (
            <table className="mt-3 w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="text-[10px] uppercase tracking-[.09em] text-gray-600 dark:text-gray-400">
                  <th className="py-1.5 pr-3">Field</th><th className="py-1.5 pr-3">Published</th><th aria-hidden="true" /><th className="py-1.5">Draft</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-t border-gray-200 align-top dark:border-gray-700" data-testid={`profile-publish-row-${r.key}`}>
                    <th scope="row" className="py-2 pr-3 font-bold text-gray-900 dark:text-gray-100">{r.label}</th>
                    <td className="py-2 pr-3 text-gray-700 dark:text-gray-300"><span className="line-clamp-2">{r.published}</span></td>
                    <td className="py-2 pr-3 text-gray-500 dark:text-gray-400"><span aria-hidden="true">→</span><span className="sr-only">becomes</span></td>
                    <td className="py-2 text-gray-900 dark:text-gray-100">
                      <span className="line-clamp-2">{r.draft}</span>
                      {r.tags ? <span className="mt-0.5 block text-[11.5px] text-gray-700 dark:text-gray-300">{tagDiffText(r.tags)}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p id={`${id}-d`} className="mt-3 text-[12.5px] text-gray-700 dark:text-gray-300">Founders see this as soon as you publish. Long text shows its first two lines.</p>
          <div className={`mt-4 flex gap-2 ${phone ? 'flex-col-reverse' : 'justify-end'}`}>
            <button ref={cancel} type="button" className={ghostButtonClass} onClick={onCancel} disabled={busy} data-testid="profile-publish-cancel">Cancel</button>
            <button type="button" className={buttonClass} onClick={onPublish} disabled={busy} data-testid="profile-publish-submit">{busy ? 'Publishing…' : 'Publish changes'}</button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** EX-18C: "Discard your draft?" naming what goes, Cancel focused. */
export function DiscardConfirm({ text, busy, onCancel, onDiscard }) {
  const id = useId();
  const cancel = useRef(null);
  return (
    <Modal role="alertdialog" labelledBy={`${id}-t`} describedBy={`${id}-d`} initial={cancel} onClose={onCancel} busy={busy} testid="profile-discard-confirm">
      {({ phone }) => (
        <>
          <h2 id={`${id}-t`} className="text-[17px] font-extrabold text-gray-900 dark:text-gray-100">Discard your draft?</h2>
          <p id={`${id}-d`} className="mt-2 text-[13px] text-gray-700 dark:text-gray-300">{text}</p>
          <div className={`mt-4 flex gap-2 ${phone ? 'flex-col-reverse' : 'justify-end'}`}>
            <button ref={cancel} type="button" className={ghostButtonClass} onClick={onCancel} disabled={busy} data-testid="profile-discard-cancel">Cancel</button>
            <button type="button" onClick={onDiscard} disabled={busy} data-testid="profile-discard-submit"
              className="min-h-[44px] rounded-lg bg-red-700 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-red-800 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 lg:min-h-0">
              {busy ? 'Discarding…' : 'Discard draft'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** A notice about the draft: amber for a state to act on, red (an alert) for a failure. */
export function DraftNotice({ tone = 'amber', title, children, action, testid }) {
  const cls = tone === 'red'
    ? 'border-red-200 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200'
    : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100';
  return (
    <div className={`flex flex-wrap items-start gap-3 rounded-xl border px-3 py-2.5 text-[12.5px] ${cls}`} role={tone === 'red' ? 'alert' : undefined} data-testid={testid}>
      <div className="min-w-0 flex-1"><b>{title}</b>{children ? <div className="mt-0.5">{children}</div> : null}</div>
      {action || null}
    </div>
  );
}

/** A polite toast that hides itself after a while. */
export function DraftToast({ text, link, onDone }) {
  useEffect(() => {
    const t = setTimeout(() => onDone?.(), 8000);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div role="status" data-testid="profile-toast"
      className="fixed bottom-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-xl bg-gray-900 px-4 py-2.5 text-[12.5px] font-semibold text-white shadow-lg lg:bottom-6 dark:bg-gray-100 dark:text-gray-900">
      <span aria-hidden="true">✓</span>{text}{link || null}
    </div>
  );
}
