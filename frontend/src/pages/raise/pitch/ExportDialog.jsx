import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../lib/api';
import { googleWorkspace } from '../../../lib/api/googleWorkspace';
import { reportError } from '../../../lib/log';
import { Lightbox } from '../../../ui';
import { versionRows } from './pitchStudioModel';
import { effectiveDeck, exportableCards } from './preflightUiModel';
import { GateBody, PreflightMeasure } from './PreflightPanel';
import useSendCheck from './useSendCheck';
import {
  EXPORT_TITLE, FORMATS, OPTIONS_WHERE, GOOGLE_CONNECT, GOOGLE_CONNECT_HREF, GOOGLE_CONNECT_LINK, GOOGLE_STATE_UNREADABLE, OPEN_LINK,
  chartsAsTextLine, exportButton, exportDiagnostic, exportFailure, exportFileName, exportedLine, googleCreatedLine, googleOpenHref, googleState,
  lastExportLine, needsConnect, optionsApply, presentHref, whatExportDoes,
} from './presentExportModel';
import {
  DEFAULT_PRESET, PRESETS, ackNeeded, copyAnnouncement, exportingLine, ledgerSettings, parseReport, planOf, presetOf, recordedLine, reportLines,
} from './exportDisclosureModel';
import ShareDialog from './ShareDialog';
import { CopyPicker, ExportCompleted, ExportHistory, ExportPreview, NotesAck } from './ExportDisclosure';
import {
  SHOW_IN_DRAFT, confirmWords, confirmedIds, confirmedLine, draftDiffers, findingKey, inDraft, liveLinks, olderVersionsToRead, scopeLine, showInDraftLabel, stillSendLine,
} from './exportGateModel';
import { deckInvestorLinksApi } from '../../../lib/api/deckInvestorLinks';

/** D8772 part 4: one version's investor links, in the shape `liveLinks` reads; a refused read is `available: false`. */
const readInvestorLinks = (deckId) => Promise.resolve(deckInvestorLinksApi.investorLinks(deckId))
  .then((value) => ({ available: true, value }), (e) => { reportError('ExportDialog:investor-links', e); return { available: false }; });
import { cardUid } from './editorModel';

/**
 * D901 (#2680) — the export dialog (PD17), opened from the current-deck card.
 *
 * PDF and PowerPoint go through today's `POST /api/decks/:id/export`; HTML
 * through `POST /api/decks/:id/export/html`. D1112 (#2992): both carry the
 * two options, speaker notes and the Sources appendix, for every format. The Worker records every export
 * (`deck_exports`, with the file's fingerprint) before it hands the file over,
 * and the dialog says so before the write. A failure reads as PD25 does: what
 * could not be produced, and that nothing was shared.
 *
 * D904 (#2683): Google Slides creates a new, editable presentation in the
 * member's own Drive (`POST /api/decks/:id/export/google-slides`). Until
 * Google is connected the dialog says so, with the one link that connects it,
 * and offers no Export; after it, "Created in Google Slides · Open ›".
 *
 * D1604 (#3716, pd8b): the Slides-suite file (.odp) through D1603's
 * `POST /api/decks/:id/export/odp` (#3882, on main), with the same two
 * options, the same ledger row and the same failure sentence. Opened from the
 * header's Share ▾ › Export….
 *
 * D4598 (#4598) part 2 — the version picker names which version Export reads,
 * and this dialog now checks THAT version's own effective content itself
 * (`exportableCards`: a hidden card is in no export, as `visibleCards` already
 * rules on the Worker), instead of only saying it was not the version the
 * editor's own gate checked (part 1). Picking another version invalidates
 * whatever the check found and runs it again (`useSendCheck`); Export stays
 * disabled until that check is clean or its warnings are confirmed through
 * "Export anyway" — the same confirm the editor's own gate already offers,
 * not a second one.
 *
 * D8771 (#8771) — before a founder sends the file: the dialog opens on the
 * Investor copy (no speaker notes, the Sources appendix; owner questions Q1
 * and Q2, drawn as A), offers the Working copy and Custom, and previews the
 * file from the version's own cards — its pages or slides and size, What
 * leaves Axal VC, and what is editable (`ExportDisclosure.jsx`). An export
 * that carries a card's notes asks for the acknowledgment every time (Q4, A).
 * The finished export names the frozen version, format, copy and settings,
 * the file's fingerprint (`X-Content-SHA256`) and what the writer made
 * (`X-Deck-Export-Report`), with Download again while the dialog is open and
 * the version in Present. A failure offers Try again with the same settings.
 *
 * D8772 (#8772) part 3 — the preflight gate in this dialog (PTF05 to PTF07), and
 * only that: it says what it checked ("Checked: v7 · the saved version Export
 * sends"); its rows offer "Show in your draft" when the editor is open
 * (`onShowInDraft`, for a card the draft still has); "Export anyway" is now the
 * checkbox "Export v7 with these 3 warnings", which can be unticked, and Export
 * says it waits for it; with unsaved edits on this version, a note says how the
 * draft differs (`draftDiffers`, from the editor's `draft`). The export sends the
 * confirmed warnings' ids (`confirmed`) and the ledger line adds "Exported with
 * 3 warnings confirmed" (`deck_exports.warnings_confirmed`).
 * D8771 part 3: while an export runs, the copy, format, version and both
 * settings are locked and the start is announced; the finished export takes
 * focus and says who recorded it and when; a failure moves focus to Try
 * again. The venture's export history (`ExportHistory`) lists what each
 * export carried, Not recorded for an older row, and offers Try again when
 * it cannot be read. No file is kept (Q3, answered no by the owner).
 * Part 4 (PTX05): the finished export can open Share in this dialog's place, on
 * the version it made, to see what an investor link would send. That makes no link.
 */

const BTN = 'inline-flex min-h-[36px] items-center justify-center gap-2 whitespace-nowrap rounded-[9px] px-3.5 text-[12.5px] font-bold';
const GHOST = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;
const PRIMARY = `${BTN} bg-axal-violet text-white hover:bg-axal-violet-deep disabled:opacity-60`;
const MUTED = 'text-[12.5px] leading-[1.45] text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ExportDialog({ versions, current, kit = null, refresh = null, draft = null, onShowInDraft = null, onClose, readLinks = readInvestorLinks }) {
  const rows = versionRows(versions);
  const [format, setFormat] = useState('pdf');
  // D8771 part 4: the version whose investor link the finished export asked to see.
  const [linkOf, setLinkOf] = useState(null);
  const [versionId, setVersionId] = useState(current?.id ?? rows[0]?.id ?? null);
  // D8771: the investor copy every time the dialog opens (Q2, drawn as A).
  const [notes, setNotes] = useState(PRESETS[DEFAULT_PRESET].notes);
  const [sources, setSources] = useState(PRESETS[DEFAULT_PRESET].sources);
  const [ack, setAck] = useState(false);
  const [file, setFile] = useState(null);
  const notesRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const [failRef, setFailRef] = useState(null);
  const [done, setDone] = useState(null);
  const [ledger, setLedger] = useState({ status: 'loading', rows: [] });
  const [google, setGoogle] = useState({ status: 'idle', state: null });
  const [created, setCreated] = useState(null);
  const version = versions.find((v) => String(v.id) === String(versionId)) || current || null;

  // D4598 (#4598) part 2: the picked version's own cards (less any hidden one), read
  // once per version and cached, so switching back to a version already read never
  // refetches it. `base.cards`/`base.theme` are the editor's own, in memory; this read
  // is Export's own, so the dialog checks correctly even opened without an editor.
  const [contentById, setContentById] = useState({});
  const [contentFailed, setContentFailed] = useState(null);
  const [contentTry, setContentTry] = useState(0);
  useEffect(() => {
    const id = version?.id ?? null;
    if (id == null || contentById[id]) return;
    let live = true;
    setContentFailed(null);
    Promise.resolve(api.deckGet(id)).then((r) => {
      const d = r?.deck || r;
      if (live) setContentById((m) => (m[id] ? m : { ...m, [id]: { slides: Array.isArray(d?.slides) ? d.slides : [], theme: d?.theme ?? null, methodId: d?.method_id ?? null } }));
    }, (e) => {
      reportError('ExportDialog:content', e);
      if (live) setContentFailed(id);
    });
    return () => { live = false; };
  }, [version?.id, contentById, contentTry]);
  const content = version?.id != null ? contentById[version.id] : null;
  const contentUnreadable = contentFailed != null && contentFailed === version?.id && !content;
  const cards = useMemo(() => (content ? exportableCards(content.slides) : null), [content]);
  const eDeck = useMemo(() => effectiveDeck(version?.id, version?.version, cards, content?.theme), [version?.id, version?.version, cards, content?.theme]);
  const send = useSendCheck({ kind: 'export', deck: eDeck, kit, refresh });

  // D8772 part 4 (PTF07): with the newest version picked, the investor links older versions still send, read once
  // per version (a link is pinned to its version's row). A read that fails is named, never counted as none.
  const older = useMemo(() => olderVersionsToRead(versions, version), [versions, version]);
  const [linkReads, setLinkReads] = useState({});
  const linksAsked = useRef(new Set());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    for (const v of older.read) {
      if (linksAsked.current.has(v.id)) continue;
      linksAsked.current.add(v.id);
      Promise.resolve(readLinks(v.id)).then((r) => r, () => null).then((r) => {
        if (mounted.current) setLinkReads((m) => ({ ...m, [v.id]: liveLinks(r) }));
      });
    }
  }, [older, readLinks]);
  const stillSends = older.read.length ? stillSendLine(older.read.map((v) => ({ version: v.version, links: linkReads[v.id] ?? null })), older.unread) : null;

  const readLedger = useCallback(() => {
    if (!versionId) return;
    api.deckExportList(versionId)
      .then((r) => setLedger({ status: 'ok', rows: Array.isArray(r?.exports) ? r.exports : [] }))
      .catch((e) => { reportError('ExportDialog:ledger', e); setLedger({ status: 'error', rows: [] }); });
  }, [versionId]);
  useEffect(() => { readLedger(); }, [readLedger]);

  // D1091's connection read, once, when Google Slides is first chosen.
  useEffect(() => {
    if (format !== 'google_slides' || google.status !== 'idle') return;
    setGoogle({ status: 'loading', state: null });
    googleWorkspace.mine()
      .then((m) => setGoogle({ status: 'ok', state: googleState(m) }))
      .catch((e) => { reportError('ExportDialog:google', e); setGoogle({ status: 'ok', state: 'unreadable' }); });
  }, [format, google.status]);
  const isGoogle = format === 'google_slides';
  const connectFirst = isGoogle && google.state === 'connect';

  // D8771: the acknowledgment is for this combination only; any change asks again.
  useEffect(() => { setAck(false); }, [notes, sources, format, version?.id]);
  const copy = presetOf(notes, sources);
  const pick = (k) => {
    if (k === 'custom') { notesRef.current?.focus(); return; }
    setNotes(PRESETS[k].notes);
    setSources(PRESETS[k].sources);
  };
  const mustAck = optionsApply(format) && ackNeeded(notes, cards);
  // D8771 part 3 (PTX11): a change of copy or setting says, politely, what goes into the file; nothing is said on open.
  const [said, setSaid] = useState(null);
  const opened = useRef(true);
  useEffect(() => {
    if (opened.current) { opened.current = false; return; }
    const plan = cards ? planOf(format, cards, { notes, sources, theme: content?.theme, methodId: content?.methodId }) : null;
    setSaid(copyAnnouncement(presetOf(notes, sources), plan, { notes, sources }));
  }, [notes, sources]); // eslint-disable-line react-hooks/exhaustive-deps
  // PTX06/PTX11: a failure is an alert, and focus goes to Try again; the settings are kept.
  const retryRef = useRef(null);
  useEffect(() => { if (failed) retryRef.current?.focus?.(); }, [failed]);

  const run = async () => {
    if (!version?.id || busy) return;
    setBusy(true); setFailed(null); setFailRef(null); setDone(null); setCreated(null); setFile(null);
    // D8771: the settings this export carries, as the completed panel says them.
    const sent = { format, version, notes, sources };
    // D8772 part 3: the warnings this export goes out with, confirmed, for its ledger row.
    const confirmed = confirmedIds(send.gate, send.confirmed);
    try {
      if (format === 'google_slides') {
        const res = await api.deckExportGoogleSlides(version.id, { notes, sources, confirmed });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          setFailed(exportFailure(format, res.status, body));
          if (needsConnect(body)) setGoogle({ status: 'ok', state: 'connect' });
          if (body?.error === 'export_not_recorded_created') setCreated({ converted: body.converted, href: googleOpenHref(body.url), charts: null });
          return;
        }
        setCreated({ converted: body?.converted, href: googleOpenHref(body?.url), charts: body?.charts, report: reportLines(body?.report), ...sent });
        readLedger();
        return;
      }
      const r = format === 'html'
        ? await api.deckExportHtml(version.id, { notes, sources, confirmed })
        : format === 'odp'
          ? await api.deckExportOdp(version.id, { notes, sources, confirmed })
          : await api.deckExport(version.id, format, { notes, sources, confirmed });
      if (!r.ok) {
        const body = await r.json().catch(() => null);
        setFailed(exportFailure(format, r.status, body));
        setFailRef(exportDiagnostic(body));
        return;
      }
      const blob = await r.blob();
      const name = exportFileName(version.title, version.version, format);
      download(blob, name);
      setFile({ blob, name });
      const plan = cards ? planOf(format, cards, { notes, sources, theme: content?.theme, methodId: content?.methodId }) : null;
      setDone({
        ...sent, line: exportedLine(format, version),
        hash: r.headers?.get?.('X-Content-SHA256') ?? null,
        report: parseReport(r.headers?.get?.('X-Deck-Export-Report') ?? null),
        count: plan ? plan.count : null, unit: plan ? plan.unit : null,
      });
      readLedger();
    } catch (e) {
      reportError('ExportDialog:export', e);
      setFailed(exportFailure(format, 0, null));
    } finally { setBusy(false); }
  };

  // D4598 (#4598) part 2: the gate's own confirm — the warnings found for the CURRENT
  // combination are confirmed, which unblocks Export; it does not export by itself, so
  // a press never exports twice. D8772 part 3: a checkbox, so it can be taken back.
  const apply = optionsApply(format);
  const gate = send.gate;
  const words = confirmWords(version?.version, gate?.look?.length || 0, exportButton(format));
  const waiting = Boolean(gate?.open && gate.anyway && !send.confirmed);
  // D8772 part 3 (PTF05): "Show in your draft" closes this dialog and selects the element in the editor.
  const showInDraft = onShowInDraft && draft && cards
    ? (row) => onShowInDraft({ uid: cardUid(cards[row.card]), block: row.block ?? null, key: findingKey(row, cards) })
    : null;
  const showWords = showInDraft ? { word: SHOW_IN_DRAFT, label: showInDraftLabel, can: (r) => inDraft(draft, r, cards) } : null;
  const differs = send.ready && cards ? draftDiffers({ draft, version, rows: gate ? [...(gate.fix || []), ...(gate.look || [])] : [], slides: cards }) : null;
  if (linkOf) return <ShareDialog projectId={linkOf.project_id} deck={linkOf} kit={kit} refresh={String(linkOf.id) === String(current?.id) ? refresh : null} onClose={onClose} onCreated={() => {}} />;

  return (
    <Lightbox
      label="Export"
      title={EXPORT_TITLE(version)}
      width={560}
      onClose={() => !busy && onClose()}
      testId="pitch-export-dialog"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={GHOST} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={PRIMARY} onClick={run} disabled={busy || !version?.id || connectFirst || (isGoogle && google.status === 'loading') || contentUnreadable || send.blocked || (mustAck && !ack)} aria-describedby={waiting ? 'pitch-export-why' : undefined} data-testid="pitch-export-run">
            {busy ? 'Exporting…' : exportButton(format)}
          </button>
        </div>
      )}
    >
      <div className="flex flex-col gap-3.5">
        {/* D4598 (#4598) part 2: off-screen, like the editor's own check (`PreflightPanel.jsx`). */}
        {send.pf.running ? (
          <PreflightMeasure key={send.pf.running.done} card={send.pf.running.snapshot.slides[send.pf.running.done]} index={send.pf.running.done}
            theme={send.pf.running.snapshot.theme} kit={kit} onMeasured={send.pf.onMeasured} />
        ) : null}
        <CopyPicker copy={copy} onPick={pick} disabled={busy} said={said} />
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Format">
          {FORMATS.map((f) => {
            const on = f.id === format;
            return (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={on}
                aria-disabled={!f.available || busy}
                disabled={!f.available || busy}
                onClick={() => { if (!f.available || busy) return; setFormat(f.id); setCreated(null); setFailed(null); }}
                className={`flex flex-col gap-0.5 rounded-[10px] border px-3 py-2.5 text-left ${on ? 'border-axal-violet bg-axal-lavender dark:bg-violet-950/40' : 'border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900'} ${f.available ? '' : 'cursor-not-allowed opacity-60'}`}
                data-testid={`pitch-export-format-${f.id}`}
              >
                <span className={`text-[13px] font-bold ${INK}`}>{f.label}</span>
                <span className="text-[11.5px] text-axal-muted dark:text-gray-400">{f.available ? f.line : f.reason}</span>
              </button>
            );
          })}
        </div>
        <label className={`flex items-center justify-between gap-3 text-[12.5px] ${INK}`}>
          <span>Version</span>
          <select
            className="min-h-[34px] rounded-[8px] border border-axal-hairline bg-white px-2 font-mono text-[12px] dark:border-gray-700 dark:bg-gray-900"
            value={versionId ?? ''}
            disabled={busy}
            onChange={(e) => setVersionId(e.target.value)}
            data-testid="pitch-export-version"
          >
            {rows.map((r) => <option key={r.id} value={r.id}>{r.label} · saved {r.saved}{r.current ? ' · current' : ''}</option>)}
          </select>
        </label>
        {/*
          D4598 (#4598) part 2: Export checks the picked version's own effective content
          (`useSendCheck`). Picking another version is a new combination: the check runs
          again, and Export stays disabled until it is clean or confirmed below.
        */}
        {contentUnreadable ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-axal-hairline p-3 dark:border-gray-700" role="alert" data-testid="pitch-export-content-failed">
            <span className="text-[12.5px] font-semibold text-axal-destructive dark:text-red-300">This version's content could not be read, so it could not be checked.</span>
            <button type="button" className={GHOST} onClick={() => setContentTry((t) => t + 1)} data-testid="pitch-export-content-retry">Try again</button>
          </div>
        ) : !send.ready ? (
          <span role="status" className={MUTED} data-testid="pitch-export-checking">
            {send.pf.running ? `Checking before export · slide ${Math.min(send.pf.progress.done + 1, send.pf.progress.total)} of ${send.pf.progress.total}` : 'Checking before export…'}
          </span>
        ) : gate?.open ? (
          <div className="flex flex-col gap-2 rounded-[10px] border border-axal-hairline p-3 dark:border-gray-700" role="alertdialog" aria-label="Before you export" data-testid="pitch-export-gate">
            {/* D8772 part 3 (PTF05): what this check read — the saved version, never the draft. */}
            <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-export-scope">{scopeLine(version?.version)}</span>
            <GateBody gate={gate} prefix="pitch-export-gate" onShow={showInDraft} show={showWords} />
            {gate.anyway ? (
              <label className="flex items-start gap-2.5 rounded-[10px] border border-axal-hairline px-3 py-2.5 text-[12.5px] dark:border-gray-700" data-testid="pitch-export-gate-confirm">
                <input type="checkbox" className="mt-0.5" checked={send.confirmed} onChange={(e) => send.confirm(Boolean(e.target.checked))} data-testid="pitch-export-gate-anyway" />
                <span className="flex flex-col gap-0.5">
                  <b className={INK}>{words.label}</b>
                  <span className="text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-export-gate-record">{words.record}</span>
                </span>
              </label>
            ) : null}
            {waiting ? <span id="pitch-export-why" className={MUTED} data-testid="pitch-export-why">{words.waits}</span> : null}
            {send.confirmed ? (
              <span role="status" className="text-[12.5px] font-semibold text-amber-800 dark:text-amber-300" data-testid="pitch-export-confirmed">{words.done}</span>
            ) : null}
          </div>
        ) : null}
        {/* D8772 part 3 (PTF05): with unsaved edits on this version, how the draft differs from what is exported. */}
        {differs ? (
          <p className="m-0 rounded-[10px] border border-violet-200 bg-violet-50 px-3 py-2 text-[12px] leading-[1.45] text-axal-ink dark:border-violet-900 dark:bg-violet-950/40 dark:text-gray-100" data-testid="pitch-export-draft-differs">{differs}</p>
        ) : null}
        {/* D8772 part 4 (PTF07): investor links that still send an older version than the one exported. */}
        {stillSends ? <p className={`m-0 ${MUTED}`} data-testid="pitch-export-links-still-send">{stillSends}</p> : null}
        <div className="flex flex-col gap-2 text-[12.5px]">
          <label className={`flex items-center gap-2 ${apply ? INK : 'text-axal-muted dark:text-gray-500'}`}>
            <input ref={notesRef} type="checkbox" checked={notes} disabled={!apply || busy} onChange={(e) => setNotes(e.target.checked)} data-testid="pitch-export-notes" /> Include speaker notes
          </label>
          <label className={`flex items-center gap-2 ${apply ? INK : 'text-axal-muted dark:text-gray-500'}`}>
            <input type="checkbox" checked={sources} disabled={!apply || busy} onChange={(e) => setSources(e.target.checked)} data-testid="pitch-export-sources" /> Include a Sources appendix
          </label>
          {apply && (notes || sources) ? <span className={MUTED} data-testid="pitch-export-where">{OPTIONS_WHERE[format]}</span> : null}
        </div>
        <ExportPreview format={format} slides={content?.slides ?? null} cards={cards} notes={notes} sources={sources} theme={content?.theme ?? null} methodId={content?.methodId ?? null} />
        {mustAck ? <NotesAck cards={cards} checked={ack} onChange={setAck} disabled={busy} /> : null}
        {busy ? <span role="status" className={MUTED} data-testid="pitch-export-exporting">{exportingLine(format, version)}</span> : null}
        {isGoogle && connectFirst ? (
          <div className="flex flex-col gap-1.5 rounded-[10px] border border-axal-hairline px-3 py-2.5 dark:border-gray-700" data-testid="pitch-export-google-connect">
            <span className={`text-[12.5px] ${INK}`}>{GOOGLE_CONNECT}</span>
            <Link to={GOOGLE_CONNECT_HREF} className="text-[12.5px] font-bold text-axal-violet hover:underline dark:text-violet-300" data-testid="pitch-export-google-connect-link">{GOOGLE_CONNECT_LINK}</Link>
          </div>
        ) : null}
        {isGoogle && google.state === 'unreadable' ? <span className={MUTED} data-testid="pitch-export-google-unreadable">{GOOGLE_STATE_UNREADABLE}</span> : null}
        <p className={`m-0 ${MUTED}`} data-testid="pitch-export-what">{whatExportDoes(version, format)}</p>
        <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-export-last">
          {ledger.status === 'ok' ? lastExportLine(ledger.rows) : ' '}
        </span>
        {ledger.status === 'ok' && ledger.rows[0] ? <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-export-last-settings">{ledgerSettings(ledger.rows[0])}</span> : null}
        {/* D8772 part 3: the ledger's own record of the warnings that export confirmed. */}
        {ledger.status === 'ok' && confirmedLine(ledger.rows[0]) ? <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="pitch-export-last-confirmed">{confirmedLine(ledger.rows[0])}</span> : null}
        <ExportHistory ledger={ledger} fileHash={done?.hash ?? null} onRetry={readLedger} onDownloadAgain={file ? () => download(file.blob, file.name) : null} />
        {failed ? (
          <div role="alert" className="rounded-[10px] bg-red-50 px-3 py-2.5 text-[12.5px] font-semibold text-axal-destructive dark:bg-red-950/40 dark:text-red-300" data-testid="pitch-export-failed">
            {failed}
            {failRef ? <span className="mt-1 block font-mono text-[11px] font-normal" data-testid="pitch-export-failed-ref">{failRef}</span> : null}
          </div>
        ) : null}
        {/* D8771: the same version, format and settings, once more. */}
        {failed ? <button ref={retryRef} type="button" className={`${GHOST} self-start`} onClick={run} disabled={busy || (mustAck && !ack)} data-testid="pitch-export-retry">Try again</button> : null}
        {created ? (
          <div role="status" className="flex flex-col gap-1 rounded-[10px] bg-emerald-50 px-3 py-2.5 text-[12.5px] font-semibold text-axal-positive dark:bg-emerald-950/40 dark:text-emerald-300" data-testid="pitch-export-google-created">
            <span>
              {googleCreatedLine(created.converted)}
              {created.href ? <> · <a href={created.href} target="_blank" rel="noopener noreferrer" className="underline" data-testid="pitch-export-google-open">{OPEN_LINK}</a></> : null}
            </span>
            {chartsAsTextLine(created.charts) ? <span className="font-normal" data-testid="pitch-export-google-charts">{chartsAsTextLine(created.charts)}</span> : null}
            {created.format ? <span className="font-normal" data-testid="pitch-export-google-settings">{ledgerSettings({ notes: created.notes, sources: created.sources })}</span> : null}
            {created.report && created.report.length ? <span className="font-normal" data-testid="pitch-export-google-report">The writer made: {created.report.join(' · ')}.</span> : null}
          </div>
        ) : null}
        {done ? (
          <ExportCompleted done={done} recorded={ledger.status === 'ok' ? recordedLine(ledger.rows, done.hash) : null} onDownloadAgain={file ? () => download(file.blob, file.name) : null} presentTo={done.version?.id != null ? presentHref(done.version.project_id ?? null, done.version.id) : null}
            onPreviewLink={done.version?.id != null && done.version.project_id != null ? () => setLinkOf(done.version) : null} />
        ) : null}
      </div>
    </Lightbox>
  );
}
