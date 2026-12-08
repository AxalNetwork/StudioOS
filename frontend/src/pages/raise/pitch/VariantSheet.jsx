// D9787 (#9787, PS-16, D4839-p2) — New variant: a side sheet that makes a
// version of the current deck for one investor. The same cards, in their order.
//
//   Name            required, up to 80 characters.
//   Investor        optional, from this venture's prospects (the Raise form
//                   options, as Share reads them); a failed read turns it off.
//   Their thesis    sectors, sectors they exclude and stages, typed by the
//                   founder from what the investor states. "Draft with Eadwyn"
//                   is drawn ◇ (not built: no Eadwyn route drafts a thesis).
//   Match           the venture's sector and stage against the thesis, from
//                   the page's copy of `tailorMatch` (⚑ Q3 A).
//   Order           the proposal: the suggested order from the page's copy of
//                   `tailorPlan`, with Accept, Edit and Discard. Accept saves no
//                   order, so the Worker keeps the Lead marks; Edit (Move up and
//                   Move down on each card) and Discard (the version's order)
//                   send the order, and the marks drop.
//
// Nothing is saved until Save variant (`createDeckVariant`). A refusal keeps
// every entry; a failure offers Try again. On a save the sheet closes and the
// Decks tile reads its variants again, so the new one is drawn there and in
// Share › Version or variant.
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { cyclesWrite } from '../../../lib/api/cycles';
import { deckInvestorLinksApi } from '../../../lib/api/deckInvestorLinks';
import { reportError } from '../../../lib/log';
import { cardTitle } from './editorModel';
import { cleanThesis, tailorMatch } from './variantRule.js';
import {
  CHIP_MAX, CHIP_CHARS, MATCH_GLYPH, NAME_MAX, VARIANT_COPY,
  addChip, keptLine, leadLine, moveCard, orderFor, orderRows, saveRefusal, suggestedLine, variantBody,
} from './variantSheetModel.js';

const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] leading-[1.45] text-axal-muted dark:text-gray-400';
const LABEL = `text-[12px] font-bold ${INK}`;
const INPUT = 'w-full rounded-[9px] border border-axal-hairline bg-white px-3 py-2 text-[13px] text-axal-ink max-sm:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const BTN = 'inline-flex min-h-[36px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground max-sm:min-h-[44px] aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const GHOST = 'inline-flex min-h-[36px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] px-3 text-[12.5px] font-bold text-axal-violet-deep hover:bg-axal-lavender max-sm:min-h-[44px] aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:text-violet-300 dark:hover:bg-violet-950/40';
const PRIMARY = 'inline-flex min-h-[36px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] bg-axal-violet px-4 text-[13px] font-bold text-white hover:bg-axal-violet-deep max-sm:min-h-[44px] aria-disabled:cursor-not-allowed aria-disabled:opacity-60 dark:bg-violet-500 dark:hover:bg-violet-400';
const CHIP = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] font-bold';
const MATCH_TONE = {
  match: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
  conflict: 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300',
  outside: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300',
  not_recorded: 'border-axal-hairline bg-white text-axal-muted dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400',
};
const LEAD = 'inline-flex items-center gap-1 rounded-full border border-axal-lavender-edge bg-axal-lavender px-2 py-0.5 text-[10.5px] font-bold text-axal-violet dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300';

const THESIS_FIELDS = [
  ['sectors', 'Sectors', 'Type a sector, then Enter'],
  ['anti_sectors', 'Sectors they exclude', 'Type a sector, then Enter'],
  ['stages', 'Stages', 'Type a stage, then Enter'],
];

function ThesisField({ field, label, hint, values, onChange }) {
  const [draft, setDraft] = useState('');
  const id = useId();
  const add = () => { const next = addChip(values, draft); if (next !== values) onChange(next); setDraft(''); };
  return (
    <div className="flex flex-col gap-1.5" data-testid={`variant-thesis-${field}`}>
      <label htmlFor={id} className={LABEL}>{label}</label>
      {values.length ? (
        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={label}>
          {values.map((v) => (
            <li key={v} className={`${CHIP} border-axal-hairline bg-axal-ground text-axal-ink dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100`}>
              {v}
              <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}
                className="-my-1 inline-flex h-6 w-6 items-center justify-center rounded-full text-axal-muted hover:bg-axal-hairline max-sm:h-11 max-sm:w-11 dark:text-gray-400 dark:hover:bg-gray-700" data-testid={`variant-thesis-remove-${field}`}>×</button>
            </li>
          ))}
        </ul>
      ) : null}
      <input id={id} value={draft} maxLength={CHIP_CHARS} disabled={values.length >= CHIP_MAX} placeholder={hint} className={INPUT}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
        onBlur={() => { if (draft.trim()) add(); }}
        data-testid={`variant-thesis-input-${field}`} />
      <span className="text-[11px] text-axal-muted dark:text-gray-400">{values.length} of {CHIP_MAX} · up to {CHIP_CHARS} characters each</span>
    </div>
  );
}

function MatchChips({ chips }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Match" data-testid="variant-match">
      {chips.map((c) => (
        <li key={c.kind} className={`${CHIP} ${MATCH_TONE[c.state]}`} data-state={c.state} data-testid={`variant-match-${c.kind}`}>
          <span aria-hidden="true">{MATCH_GLYPH[c.state]}</span>{c.words}
        </li>
      ))}
    </ul>
  );
}

export default function VariantSheet({ deck, versionLabel, slides, venture, projectId, onClose, onSaved }) {
  const master = useMemo(() => (Array.isArray(slides) ? slides : []), [slides]);
  const titles = useMemo(() => master.map((c, i) => cardTitle(c, i)), [master]);
  const [name, setName] = useState('');
  const [prospect, setProspect] = useState('');
  const [prospects, setProspects] = useState({ status: 'loading', rows: [] });
  const [raw, setRaw] = useState({ sectors: [], anti_sectors: [], stages: [] });
  const [mode, setMode] = useState('proposed');
  const [edited, setEdited] = useState(null);
  const [save, setSave] = useState({ status: 'idle', problem: null });
  const nameRef = useRef(null);
  const orderHead = useRef(null);
  const focusAfter = useRef(null);
  const thesis = useMemo(() => cleanThesis(raw), [raw]);
  const chips = useMemo(() => tailorMatch(venture || {}, thesis), [venture, thesis]);
  const shown = useMemo(() => orderFor(mode, master, thesis, edited), [mode, master, thesis, edited]);
  const rows = orderRows(shown.order, titles, shown.emphasis, shown.lead);
  const ventureName = String(venture?.name || '').trim() || 'The venture';

  useEffect(() => {
    let alive = true;
    if (projectId == null) { setProspects({ status: 'error', rows: [] }); return undefined; }
    cyclesWrite.formOptions('raise', projectId, 'pitch-deck')
      .then((r) => { if (alive) setProspects({ status: 'ok', rows: Array.isArray(r?.prospects) ? r.prospects : [] }); })
      .catch((e) => { reportError('VariantSheet:prospects', e); if (alive) setProspects({ status: 'error', rows: [] }); });
    return () => { alive = false; };
  }, [projectId]);

  useEffect(() => {
    const at = focusAfter.current;
    if (!at) return;
    focusAfter.current = null;
    (at === 'name' ? nameRef.current : orderHead.current)?.focus?.();
  });

  const pickProspect = (value) => {
    setProspect(value);
    const p = prospects.rows.find((r) => String(r.value) === String(value));
    if (p && !name.trim()) setName(`For ${String(p.label).split(' · ')[0]}`.slice(0, NAME_MAX));
  };
  const choose = (next) => {
    if (next === 'edited') setEdited(orderFor('accepted', master, thesis).order);
    setMode(next);
    setSave((s) => (s.status === 'blocked' ? { status: 'idle', problem: null } : s));
    focusAfter.current = 'order';
  };
  const move = (pos, by) => setEdited((o) => moveCard(o, pos, pos + by));

  const submit = async () => {
    if (save.status === 'saving') return;
    if (!name.trim()) { setSave({ status: 'blocked', problem: { kind: 'refused', code: 'name_missing', title: VARIANT_COPY.nameMissing, note: null } }); focusAfter.current = 'name'; return; }
    const body = variantBody({ name, prospectId: prospect || null, thesis, mode, edited, count: master.length });
    if (!body) { setSave({ status: 'blocked', problem: { kind: 'refused', code: 'choose', title: VARIANT_COPY.chooseFirst, note: null } }); focusAfter.current = 'order'; return; }
    setSave({ status: 'saving', problem: null });
    try {
      const r = await deckInvestorLinksApi.createDeckVariant(deck.id, body);
      setSave({ status: 'idle', problem: null });
      onSaved?.(r?.variant || null, { name: body.name, count: master.length });
    } catch (e) {
      const problem = saveRefusal(e);
      // A refusal is the Worker's answer, not a fault: only a failure is reported.
      if (problem.kind === 'failed') reportError('VariantSheet:save', e);
      setSave({ status: 'error', problem });
    }
  };

  const saving = save.status === 'saving';
  const problem = save.problem;
  const footer = (
    <div className="flex w-full flex-wrap items-center gap-2" data-testid="variant-footer">
      <span className="mr-auto text-[11.5px] text-axal-muted dark:text-gray-400">{VARIANT_COPY.footer(versionLabel)}</span>
      <button type="button" className={GHOST} onClick={onClose} data-testid="variant-cancel">Cancel</button>
      <button type="button" className={PRIMARY} aria-disabled={saving ? 'true' : undefined} onClick={submit} data-testid="variant-save">
        {saving ? 'Saving…' : problem?.kind === 'failed' ? 'Try again' : 'Save variant'}
      </button>
    </div>
  );

  return (
    <Sheet title={`New variant of ${versionLabel}`} eyebrow="New variant" width={640} onClose={onClose} footer={footer} testId="variant-sheet" initialFocus={nameRef}>
      <div className="flex flex-col gap-5 px-5 py-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="variant-name" className={LABEL}>Name</label>
          <input id="variant-name" ref={nameRef} value={name} maxLength={NAME_MAX} className={INPUT} placeholder="For [an investor]"
            aria-invalid={problem?.code === 'name_missing' ? 'true' : undefined} aria-describedby="variant-name-count"
            onChange={(e) => setName(e.target.value)} data-testid="variant-name" />
          <span id="variant-name-count" className="text-[11px] text-axal-muted dark:text-gray-400">{name.length} / {NAME_MAX}</span>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="variant-investor" className={LABEL}>Investor (optional)</label>
          {prospects.status === 'loading' ? <span className={MUTED} data-testid="variant-prospects-loading">Reading prospects…</span> : null}
          <select id="variant-investor" value={prospect} disabled={prospects.status !== 'ok'} className={INPUT} onChange={(e) => pickProspect(e.target.value)} data-testid="variant-investor">
            <option value="">No investor chosen</option>
            {prospects.rows.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
          {prospects.status === 'error' ? (
            <span className={MUTED} data-testid="variant-prospects-unread">{VARIANT_COPY.prospectsUnread} {VARIANT_COPY.prospectsUnreadNote}</span>
          ) : <span className="text-[11px] text-axal-muted dark:text-gray-400">From your prospects in Capital relationships.</span>}
        </div>

        <section className="flex flex-col gap-3" aria-labelledby="variant-thesis-h">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="variant-thesis-h" className={`m-0 text-[13px] font-extrabold ${INK}`}>{VARIANT_COPY.thesisHead}</h3>
            <span className="flex items-center gap-2">
              <button type="button" className={GHOST} aria-disabled="true" aria-describedby="variant-draft-later" onClick={() => {}} data-testid="variant-draft-eadwyn">Draft with Eadwyn</button>
              <span id="variant-draft-later" className="text-[11px] text-axal-muted dark:text-gray-400">◇ {VARIANT_COPY.draftLater}</span>
            </span>
          </div>
          {THESIS_FIELDS.map(([field, label, hint]) => (
            <ThesisField key={field} field={field} label={label} hint={hint} values={raw[field]} onChange={(v) => setRaw((t) => ({ ...t, [field]: v }))} />
          ))}
        </section>

        <section className="flex flex-col gap-2" aria-labelledby="variant-match-h">
          <h3 id="variant-match-h" className={`m-0 text-[13px] font-extrabold ${INK}`}>Match with {ventureName}</h3>
          <MatchChips chips={chips} />
          <span className={MUTED}>
            {ventureName}’s sector {venture?.sector || 'Not recorded'} and stage {venture?.stage || 'Not recorded'}, from its company record, against what you typed.
          </span>
        </section>

        <section className="flex flex-col gap-2.5" aria-labelledby="variant-order-h" data-testid="variant-order" data-mode={mode}>
          <h3 id="variant-order-h" ref={orderHead} tabIndex={-1} className={`m-0 text-[13px] font-extrabold outline-none ${INK}`}>Order</h3>
          {!master.length ? <p className={`m-0 ${MUTED}`} data-testid="variant-no-cards">{VARIANT_COPY.noCards}</p> : (
            <div className="flex flex-col gap-2.5 rounded-[12px] border border-axal-lavender-edge bg-axal-lavender/40 p-3 dark:border-violet-900 dark:bg-violet-950/20">
              {mode === 'proposed' ? (
                <p className="m-0 text-[12.5px] text-axal-ink dark:text-gray-200" id="variant-suggested" data-testid="variant-suggested">
                  <span className={`${LEAD} mr-1.5`}>Suggested</span>{suggestedLine(thesis, versionLabel)}
                </p>
              ) : null}
              {mode === 'accepted' ? <p className="m-0 text-[12.5px] font-semibold text-axal-ink dark:text-gray-200" role="status" data-testid="variant-accepted">Accepted · suggested order. {leadLine(shown.emphasis)}</p> : null}
              {mode === 'edited' || mode === 'discarded' ? (
                <p className="m-0 text-[12.5px] text-axal-ink dark:text-gray-200" role="status" data-testid="variant-lead-dropped">
                  {mode === 'edited' ? 'Your order.' : `${versionLabel}’s order.`} {VARIANT_COPY.leadOnly}
                </p>
              ) : null}
              <ol className="m-0 flex list-none flex-col gap-1 p-0" aria-label={mode === 'edited' ? 'Your order' : mode === 'discarded' ? `${versionLabel} order` : 'Suggested order'}>
                {rows.map((r, pos) => (
                  <li key={r.key} className="flex flex-wrap items-center gap-2 rounded-[9px] bg-white px-2.5 py-1.5 dark:bg-gray-900" data-testid="variant-order-row" data-card={r.card}>
                    <span className="w-6 font-mono text-[11.5px] text-axal-muted dark:text-gray-400">{String(r.pos).padStart(2, '0')}</span>
                    <span className={`min-w-0 flex-1 text-[12.5px] ${INK}`}>Card {r.card} · {r.title}</span>
                    {r.moved && (mode === 'proposed' || mode === 'accepted') && r.lead ? <span className="text-[11px] text-axal-muted dark:text-gray-400">{r.moved} in {versionLabel}</span> : null}
                    {r.lead ? <span className={LEAD} data-testid="variant-lead">Lead</span> : null}
                    {r.dropped ? <span className="text-[11px] text-axal-muted line-through dark:text-gray-400" data-testid="variant-lead-struck">Lead dropped</span> : null}
                    {mode === 'edited' ? (
                      <span className="flex gap-1">
                        <button type="button" className={BTN} aria-label={`Move card ${r.card} up`} aria-disabled={pos === 0 ? 'true' : undefined} onClick={() => pos > 0 && move(pos, -1)} data-testid="variant-move-up">↑</button>
                        <button type="button" className={BTN} aria-label={`Move card ${r.card} down`} aria-disabled={pos === rows.length - 1 ? 'true' : undefined} onClick={() => pos < rows.length - 1 && move(pos, 1)} data-testid="variant-move-down">↓</button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ol>
              <p className={`m-0 ${MUTED}`} data-testid="variant-kept">{keptLine(shown.order, master.length, versionLabel)} Nothing is saved until Save variant.</p>
              <div className="flex flex-wrap gap-2" data-testid="variant-proposal-actions">
                {mode !== 'accepted' ? <button type="button" className={BTN} aria-describedby="variant-lead-rule" onClick={() => choose('accepted')} data-testid="variant-accept">Accept</button> : null}
                {mode !== 'edited' ? <button type="button" className={GHOST} onClick={() => choose('edited')} data-testid="variant-edit">Edit</button> : null}
                {mode !== 'discarded' ? <button type="button" className={GHOST} onClick={() => choose('discarded')} data-testid="variant-discard">Discard</button> : null}
              </div>
              <p id="variant-lead-rule" className="m-0 text-[11.5px] text-axal-muted dark:text-gray-400">{VARIANT_COPY.leadRule}</p>
            </div>
          )}
        </section>

        {saving ? <p className={`m-0 ${MUTED}`} role="status" data-testid="variant-saving">Saving the variant… Save variant is off until it answers.</p> : null}
        {problem ? (
          <div role="alert" className="flex flex-col gap-1 rounded-[12px] border border-dashed border-red-200 bg-red-50/60 px-3 py-2.5 dark:border-red-900 dark:bg-red-950/30" data-testid="variant-problem" data-code={problem.code || problem.kind}>
            <b className="text-[13px] text-red-800 dark:text-red-300">{problem.title}</b>
            {problem.note ? <span className="text-[12px] text-axal-ink dark:text-gray-300">{problem.note}</span> : null}
            {problem.code === 'order_invalid' || problem.code === 'figure_not_in_master' ? (
              <span><button type="button" className={GHOST} onClick={() => choose('discarded')} data-testid="variant-reset">Reset to {versionLabel}’s order</button></span>
            ) : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
