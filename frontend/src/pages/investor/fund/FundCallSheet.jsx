// D6130 part 3 (#6130): the capital call sheet — canvas `Axal VC Fund v2 and
// LP Workspace`, VF-07 and its states (VF-07B): the amount owed, received to
// date, issued and due dates, where to wire (masked, behind the phone check
// that `WireDetails` already draws, with Show the full account number) and
// the call's notice PDF. A paid line says when it was paid and shows no wire
// details. Each receipt by date and the call's purpose are not on the
// reader's read and say so. Nothing here writes.
import React, { useState } from 'react';
import Sheet from '../../../ui/Sheet';
import { Unrecorded } from '../../../ui';
import { WireDetails } from '../../SpinoutLabLpCommitment';
import { openNoticePdf } from '../../SpinoutLabLpNotices';
import { callSheetView, noticeForLine } from '../../../lib/fundShelfModel';
import { MONO } from './FundWorkspaceSupport';

const ROW = 'flex min-h-[44px] items-center justify-between gap-3 border-b border-gray-100 text-[13.5px] text-gray-900 dark:border-gray-800 dark:text-gray-100';
const ACT = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-gray-200 bg-white px-3 text-[12.5px] font-bold text-gray-800 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const TONE = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300',
  warn: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300',
  bad: 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300',
};
const GLYPH = { ok: '✓', warn: '◔', bad: '▲' };
const NOT_ON_READ = 'Not on your read';

const clipboardCopy = (text) => {
  if (!globalThis.navigator?.clipboard?.writeText) return Promise.reject(new Error('no clipboard'));
  return globalThis.navigator.clipboard.writeText(text);
};

export default function FundCallSheet({ line, fundName, notices, today, onClose, copy = clipboardCopy }) {
  const v = callSheetView(line, today);
  const notice = noticeForLine(notices, line);
  const [copied, setCopied] = useState('');
  const [pdf, setPdf] = useState({ busy: false, error: '' });
  if (!v) return null;

  const copyRef = async () => {
    try { await copy(v.reference); setCopied('Reference copied.'); }
    catch { setCopied('The reference could not be copied. Select it and copy it by hand.'); }
  };
  const openPdf = async () => {
    setPdf({ busy: true, error: '' });
    try { await openNoticePdf(notice.uid); setPdf({ busy: false, error: '' }); }
    catch (e) { setPdf({ busy: false, error: e?.message || 'The notice PDF could not be opened.' }); }
  };

  return (
    <Sheet eyebrow={`Capital call${fundName ? ` · ${fundName}` : ''}`} title={v.title} onClose={onClose} width={520} testId="fund-call-sheet"
      footer={(
        <div className="flex flex-wrap items-center gap-2">
          {v.reference && <button type="button" className={ACT} onClick={copyRef} data-testid="call-sheet-copy-reference">Copy reference</button>}
          <button type="button" className={ACT} onClick={onClose}>Close</button>
          <span role="status" className="text-[12px] text-gray-500 dark:text-gray-400">{copied}</span>
        </div>
      )}>
      <div className="px-5 py-4">
        <div className="text-[10.5px] font-extrabold uppercase tracking-[.09em] text-gray-500 dark:text-gray-400">Amount owed</div>
        <div className={`${MONO} mt-1 text-[28px] font-extrabold text-gray-900 dark:text-gray-100`}>{v.owed ?? <Unrecorded />}</div>
        <span className={`mt-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12px] font-semibold ${TONE[v.tone]}`} data-testid="call-sheet-state">
          <span aria-hidden="true">{GLYPH[v.tone]}</span>{v.word}
        </span>
        <div className="mt-4">
          <div className={ROW}><span>Received to date</span><span className={MONO}>{v.received ?? <Unrecorded />}</span></div>
          {v.stillOwed && <div className={ROW} data-testid="call-sheet-still-owed"><span>Still owed</span><span className={MONO}>{v.stillOwed}</span></div>}
          <div className={ROW}><span>Each receipt</span><span className="text-[12.5px] text-gray-500 dark:text-gray-400">{NOT_ON_READ}</span></div>
          <div className={ROW}><span>Issued on</span><span className={MONO}>{v.issued ?? <Unrecorded />}</span></div>
          <div className={ROW}><span>Due date</span><span className={MONO}>{v.due ?? 'No due date recorded'}</span></div>
          {v.paidOn && <div className={ROW} data-testid="call-sheet-paid-on"><span>Paid date</span><span className={MONO}>{v.paidOn}</span></div>}
          <div className={ROW}><span>Purpose</span><span className="text-[12.5px] text-gray-500 dark:text-gray-400">{NOT_ON_READ}</span></div>
        </div>
        {v.wire ? (
          <div className="-mx-3 mt-4" data-testid="call-sheet-wire"><WireDetails fundId={line.fund_id} line={line} /></div>
        ) : line.state === 'paid' ? (
          <p className="mt-4 text-[12.5px] text-gray-600 dark:text-gray-300" data-testid="call-sheet-nothing-to-wire">Nothing to wire. Wire details are not shown for a paid line.</p>
        ) : (
          <p className="mt-4 text-[12.5px] text-gray-600 dark:text-gray-300" data-testid="call-sheet-no-instructions">The fund gives wire details on Axal VC Spin-Out Fund I lines only. Ask the fund team where to send this one.</p>
        )}
        <div className="mt-4">
          {notice ? (
            <button type="button" className={ACT} onClick={openPdf} disabled={pdf.busy} data-testid="call-sheet-notice-pdf">
              {pdf.busy ? 'Opening…' : `${v.title.replace('Capital call', 'Capital call notice')} (PDF)`}
            </button>
          ) : (
            <p className="text-[12px] text-gray-500 dark:text-gray-400" data-testid="call-sheet-no-notice">
              {notices?.status === 'unreadable' ? 'Your notices could not be read, so the notice for this call is not offered. This is not a claim that none was issued.' : 'No notice is issued on the platform for this call.'}
            </p>
          )}
          {pdf.error && <p role="alert" className="mt-1 text-[12px] text-red-700 dark:text-red-400">{pdf.error}</p>}
        </div>
      </div>
    </Sheet>
  );
}
