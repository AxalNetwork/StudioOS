/** D10640 part 13 (#10640) — the firm drawer's Main account: who sets the firm's functions, and HQ's choice when no active account has the firm's email. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { partnerFirmApi } from '../../../lib/api/partnerFirm.js';
import { DataState } from '../../../ui/Honesty.jsx';
import { actionGhost } from '../../../ui';
import { Refusal, SUB } from '../partners/parts';
import { mainAccountView } from './firmsModel';

/** `stamp` changes when the firm's accounts were read again, because attaching or detaching one can change the answer. */
export default function FirmMainAccount({ firmId, stamp }) {
  const [read, setRead] = useState({ data: null, failed: false });
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState({ ok: '', refused: null });
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const data = await partnerFirmApi.mainAccount(firmId);
      if (!Array.isArray(data?.accounts)) throw new Error('The answer holds no accounts'); // Unavailable, not nobody.
      if (mine === turn.current) { setRead({ data, failed: false }); setPick(String(data.main_user_id ?? '')); }
    } catch { if (mine === turn.current) setRead({ data: null, failed: true }); }
  }, [firmId]);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [load, stamp]);
  const choose = async () => {
    setBusy(true); setSaid({ ok: '', refused: null });
    try {
      const data = await partnerFirmApi.chooseMain(firmId, pick ? Number(pick) : null);
      turn.current += 1; setRead({ data, failed: false }); setPick(String(data.main_user_id ?? '')); setSaid({ ok: 'Saved.', refused: null });
    } catch (e) { setSaid({ ok: '', refused: e?.message || 'The main account was not changed.' }); }
    setBusy(false);
  };
  if (read.failed) return <DataState size="block" state="unavailable" what="The main account" onRetry={load} />;
  if (!read.data) return <DataState size="block" state="loading" what="The main account" />;
  const v = mainAccountView(read.data);
  return <div className="flex flex-col gap-2.5 text-[13px] text-axal-ink dark:text-gray-100">
    <p className="m-0" data-testid="ap-firm-main-line">{v.line}</p>
    {v.options && <div className="flex flex-wrap items-end gap-2">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-[12.5px] font-bold">Main account
        <select value={pick} disabled={busy} onChange={(e) => { setPick(e.target.value); setSaid({ ok: '', refused: null }); }} data-testid="ap-firm-main-pick"
          className="min-h-[44px] w-full rounded-lg border border-gray-400 bg-white px-3 text-[14px] font-normal text-axal-ink dark:border-gray-500 dark:bg-gray-900 dark:text-gray-100">{v.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
      <button type="button" className={`${actionGhost} min-h-[44px]`} disabled={busy || pick === String(read.data.main_user_id ?? '')} onClick={choose} data-testid="ap-firm-main-save">{busy ? 'Saving…' : 'Save'}</button>
    </div>}
    <p role="status" className={said.ok ? 'm-0 font-bold' : 'sr-only'}>{said.ok}</p>
    <Refusal text={said.refused} testId="ap-firm-main-refusal" />
    <span className={SUB}>The main account sets which colleagues do sales, delivery, support or finance, on the firm’s own Firm Settings. Each choice is in the audit log.</span>
  </div>;
}
