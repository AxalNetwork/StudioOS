/**
 * D9265 (#9265, canvas `Studio Home Role Previews`, SRP02 to SRP11, SRP20 to SRP26, SRP30, SRP31): the first screen
 * of an HQ operator's Investor, Advisor or Operating Partner Studio preview.
 *
 * In order: one compact notice (the preview and the operator's authority, explained once, behind "What can I do
 * here?"); the Studio header with the role and **Studio options** (Customise moved there, in previews only: owner's
 * answer Q2 A); one **Sample** that needs attention, with its reason and a verb that opens a read-only sheet (Q1 A);
 * and one section naming what a preview withholds (Q3 A). Closing the sheet returns focus to the verb on the same
 * card and announces it. The sample is bundled data (`rolePreviewSamples.js`): nothing is read for it and nothing it
 * shows can be sent, saved or changed.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, CalendarClock, Check, ChevronDown, ChevronUp, Eye, FileText, Lock, MoreHorizontal, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import Sheet from '../../ui/Sheet';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth.js';
import { ResetDialog } from '../../pages/studio/StudioParts';
import { authorityLines, previewSample, whoseStudio, withheldCount } from './rolePreviewSamples';
import './rolePreview.css';

const ICON = { deal: FileText, session: CalendarClock, risk: AlertTriangle };
// The home's own h1 test id, kept so whatever finds a role's Studio home finds it in a preview too.
const TITLE_ID = { investor: 'text-investor-studio-title', advisor: 'text-advisor-studio-title', partner: 'text-partner-studio-title' };

// Arrange modules swaps this screen for main's layout editor, which unmounts it; Done mounts it again. This flag,
// set when Arrange modules is picked, puts focus back on Studio options when it does (SRP11).
let refocusOptions = false;

/** The one notice: one line, and the authority explanation behind a disclosure (SRP11, SRP25). */
function PreviewNotice({ sample, viewer }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="rp-note" role="note" aria-label={`${sample.short} preview`} data-testid="role-preview-notice">
      <div className="rp-note-line">
        <span className="rp-chip"><Eye size={13} aria-hidden="true" /> {sample.short} preview</span>
        <span className="rp-note-text">You are looking at the {sample.label} role, not a person. The work below is a sample.</span>
        <button type="button" className="rp-disc" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} data-testid="role-preview-what-can-i-do">
          What can I do here? {open ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
        </button>
      </div>
      {open && (
        <dl className="rp-auth" id={id} data-testid="role-preview-authority">
          {authorityLines(sample, viewer).map(([dt, dd]) => (
            <div key={dt}><dt>{dt}</dt><dd>{dd}{dt === 'A real member’s Studio' && <> <Link to="/hq/team">Open Team</Link></>}</dd></div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** The two options and the footer line, in the desktop menu and in the phone's bottom sheet alike (SRP10, SRP24). */
function OptionItems({ sample, pick, studio, role }) {
  return (
    <>
      <button type="button" role={role} className="rp-opt-item" onClick={pick(() => { refocusOptions = true; studio.customise(); })} data-testid="studio-options-arrange">
        Arrange modules<span>Your own preview layout for the {sample.label} Studio. A member’s layout is theirs and is not changed.</span>
      </button>
      <button type="button" role={role} className="rp-opt-item" onClick={pick(() => studio.setAskReset(true))} data-testid="studio-options-reset">
        Reset to the {sample.label} default<span>{sample.modules.length} modules, in the order a new member starts with.</span>
      </button>
      <p className="rp-menu-foot">Arranging modules shows nothing more: they stay withheld in a preview.</p>
    </>
  );
}

/**
 * Studio options: Arrange modules (main's layout editor) and Reset to the role's default. A secondary button that
 * opens a menu; on a phone, a ⋯ icon button that opens a bottom sheet.
 */
function StudioOptions({ sample, studio, optionsRef, phone }) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);
  useEffect(() => {
    if (!open || phone) return undefined;
    menuRef.current?.querySelector('[role="menuitem"]')?.focus();
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); optionsRef.current?.focus(); } };
    const onDown = (e) => { if (!menuRef.current?.contains(e.target) && !optionsRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
  }, [open, phone, optionsRef]);
  if (!studio?.canCustomise) return null;
  const pick = (fn) => () => { setOpen(false); fn(); };
  const onMenuKey = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(menuRef.current?.querySelectorAll('[role="menuitem"]') || [])];
    const i = items.indexOf(document.activeElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };
  return (
    <div className="rp-opt">
      <button
        ref={optionsRef}
        type="button"
        className={phone ? 'sm-btn sm-btn-s rp-opt-icon' : 'sm-btn sm-btn-s'}
        aria-haspopup={phone ? 'dialog' : 'menu'}
        aria-expanded={open}
        aria-label={phone ? 'Studio options' : undefined}
        onClick={() => setOpen((o) => !o)}
        data-testid="button-studio-options"
      >
        <MoreHorizontal size={16} aria-hidden="true" />{!phone && ' Studio options'}
      </button>
      {open && !phone && (
        <div ref={menuRef} className="rp-menu" role="menu" aria-label="Studio options" onKeyDown={onMenuKey} data-testid="studio-options-menu">
          <OptionItems sample={sample} pick={pick} studio={studio} role="menuitem" />
        </div>
      )}
      {open && phone && (
        <Sheet title="Studio options" eyebrow={`${sample.label} preview`} onClose={() => setOpen(false)} returnFocusTo={optionsRef} phone="sheet" testId="studio-options-sheet">
          <div className="rp-opt-sheet"><OptionItems sample={sample} pick={pick} studio={studio} /></div>
        </Sheet>
      )}
    </div>
  );
}

/** What a preview withholds, named once (owner's answer Q3 A, SRP04, SRP22). On a phone the lists fold under one line. */
function Withheld({ sample, phone }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const n = withheldCount(sample);
  const lists = (
    <div className="rp-wh-cols" id={id}>
      <div><h3>{sample.modules.length} modules</h3><ul>{sample.modules.map((m) => <li key={m}>{m}</li>)}</ul></div>
      <div><h3>Above the modules</h3><ul>{sample.own.map((m) => <li key={m}>{m}</li>)}</ul></div>
    </div>
  );
  return (
    <section className="rp-withheld" aria-labelledby={`${id}-h`} data-testid="role-preview-withheld">
      <h2 id={`${id}-h`}>Also on {whoseStudio(sample)} <span className="rp-chip rp-chip-quiet"><Lock size={12} aria-hidden="true" /> Withheld in preview</span></h2>
      <p className="rp-muted">These hold a member’s own records, so a preview shows none of them, and none is shown as 0.</p>
      {phone ? (
        <>
          <button type="button" className="rp-disc rp-wh-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} data-testid="role-preview-withheld-toggle">
            {n} parts hold a member’s own records {open ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          </button>
          {open && lists}
        </>
      ) : lists}
    </section>
  );
}

/** The read-only sheet for the sample (SRP03, SRP06, SRP08, SRP21). Every action is off, and says why. */
function SampleSheet({ sample, onClose, returnFocusTo }) {
  const whyId = useId();
  return (
    <Sheet
      title={sample.sheetTitle}
      eyebrow={sample.kind}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
      width={560}
      testId="role-preview-sample-sheet"
      footer={(
        <div className="rp-sheet-foot">
          <button type="button" className="sm-btn sm-btn-p" onClick={onClose} data-testid="button-sample-back">Back to Studio</button>
          <span className="rp-muted">Esc also closes. Focus returns to {sample.verb}.</span>
        </div>
      )}
    >
      <div className="rp-sheet" data-testid="role-preview-sample-body">
        <p className="rp-sample-line"><span className="rp-sample">Sample</span> Invented for this preview · not a member’s record · read only</p>
        <dl className="rp-facts">
          {sample.facts.map(([dt, dd]) => <div key={dt}><dt>{dt}</dt><dd>{dd}</dd></div>)}
        </dl>
        {sample.fit && (
          <section aria-label={sample.fit.title}>
            <h3>{sample.fit.title}</h3>
            <ul className="rp-fit">
              {sample.fit.rows.map(([k, v, ok]) => (
                <li key={k}>{ok ? <Check size={13} aria-hidden="true" /> : <X size={13} aria-hidden="true" />} {k} · {v}</li>
              ))}
            </ul>
            <p className="rp-muted">{sample.fit.note}</p>
          </section>
        )}
        {sample.notes && (
          <section aria-label={sample.notes.title}>
            <h3>{sample.notes.title}</h3>
            <p className="rp-quote">{sample.notes.text}</p>
          </section>
        )}
        {sample.milestones && (
          <section aria-label={sample.milestones.title}>
            <h3>{sample.milestones.title}</h3>
            <ul className="rp-ms">
              {sample.milestones.rows.map(([name, when, state]) => <li key={name}><b>{name}</b><span>{when}</span><span>{state}</span></li>)}
            </ul>
          </section>
        )}
        {sample.blocker && (
          <section aria-label={sample.blocker.title}>
            <h3>{sample.blocker.title}</h3>
            <p>{sample.blocker.text}</p>
          </section>
        )}
        <section aria-label={sample.next.title}>
          <h3>{sample.next.title}</h3>
          <div className="rp-off">
            {sample.next.actions.map((a) => (
              <button key={a} type="button" className="sm-btn sm-btn-s" aria-disabled="true" aria-describedby={whyId} onClick={(e) => e.preventDefault()}>{a}</button>
            ))}
          </div>
          <p className="rp-muted" id={whyId}>These buttons are off in a sample: there is no member to act for. In {sample.who}’s own Studio this card opens {sample.dest}.</p>
        </section>
      </div>
    </Sheet>
  );
}

/**
 * The first screen of a role preview. `studio` is the home's `useStudioLayout`; `viewer` is the signed-in person;
 * `embedded` leaves out the "Studio" h1 when the page owns it (a multi-licence Studio, D4474).
 */
export default function RolePreviewFirstScreen({ role, studio, viewer, embedded = false }) {
  const sample = previewSample(role);
  const phone = usePhoneWidth();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('');
  const verbRef = useRef(null);
  const optionsRef = useRef(null);
  // Done in the layout editor returns here with focus on Studio options (SRP11).
  useEffect(() => {
    if (!refocusOptions) return;
    refocusOptions = false;
    optionsRef.current?.focus();
  }, []);
  if (!sample) return null;
  const Icon = ICON[sample.icon] || FileText;
  const close = () => {
    setOpen(false);
    setStatus('Sample closed. You are back on Studio.');
  };
  return (
    <div className="rp-root sm-tokens" data-testid={`role-preview-${role}`}>
      <PreviewNotice sample={sample} viewer={viewer} />
      <header className="rp-head">
        <div>
          <div className="rp-title">
            {!embedded && <h1 data-testid={TITLE_ID[role]}>Studio</h1>}
            <span className="rp-role" data-testid="role-preview-role">{sample.label}</span>
            <span className="rp-chip rp-chip-quiet">Preview</span>
          </div>
          <p className="rp-sub">{sample.sub}</p>
        </div>
        <StudioOptions sample={sample} studio={studio} optionsRef={optionsRef} phone={phone} />
      </header>
      <p className="rp-status" role="status" aria-live="polite" data-testid="role-preview-status">{status}</p>
      <section className="rp-card" aria-labelledby="rp-att" data-testid="role-preview-sample-card">
        <div className="rp-card-top">
          <h2 id="rp-att">Needs attention</h2>
          <span className="rp-sample">Sample</span>
          <span className="rp-muted">Invented for this preview · not a member’s record</span>
        </div>
        <div className="rp-item">
          <span className="rp-kind"><Icon size={14} aria-hidden="true" /> {sample.kind}</span>
          <p className="rp-item-title">{sample.title}</p>
          <p className="rp-reason">{sample.reason}</p>
          <p className="rp-muted">{sample.meta}</p>
          <button ref={verbRef} type="button" className="sm-btn sm-btn-p rp-verb" onClick={() => { setStatus(''); setOpen(true); }} data-testid="button-role-preview-verb">
            {sample.verb}
          </button>
        </div>
      </section>
      <Withheld sample={sample} phone={phone} />
      {open && <SampleSheet sample={sample} onClose={close} returnFocusTo={verbRef} />}
      {studio && <ResetDialog studio={studio} />}
    </div>
  );
}
