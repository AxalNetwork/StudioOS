/**
 * D6885 (#6885): one card's proposals: what is stored, a run on the member's press, and their decision on each. A
 * run never clears what stood before it: only a run that proposed something replaces it, and then the earlier
 * waiting drafts are discarded. A late answer for another case, or after the card is gone, is dropped.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ddEadwynApi } from '../../lib/api/ddEadwyn.js';
import { railProposalsChanged } from '../../ui/railShell.js';
import { refusalView, runOutcome, standing } from './ddEadwynModel.js';

const NONE = { state: 'none', at: null, rows: [], older: [] };

export function useDdEadwyn({ option, record, body, match = {}, off = false, api = ddEadwynApi }) {
  const [held, setHeld] = useState({ ...NONE, state: 'loading' });
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);
  const live = useRef(0);
  const matchKey = JSON.stringify(match);
  const load = useCallback(async () => {
    const mine = live.current;
    setHeld({ ...NONE, state: 'loading' });
    try {
      const r = await api.list(option, record);
      if (mine === live.current) setHeld(standing(r?.proposals, option, JSON.parse(matchKey)));
    } catch { if (mine === live.current) setHeld({ ...NONE, state: 'unreadable' }); }
  }, [api, option, record, matchKey]);
  useEffect(() => {
    live.current += 1;
    setNote(null); setBusy(null);
    if (!off) load();
    return () => { live.current += 1; };
  }, [load, off]);

  /** One press at a time; a refusal is said on the card and changes nothing. */
  const press = async (name, work) => {
    if (busy) return false;
    const mine = live.current;
    setBusy(name); setNote(null);
    try { await work(() => mine === live.current); railProposalsChanged(); return true; } catch (e) {
      if (mine === live.current) {
        setNote(refusalView(e?.code, e?.data?.detail && /\s/.test(e.data.detail) ? e.data.detail : e?.message || 'That did not go through. Nothing changed.'));
        // Already decided, in another tab or by an earlier press: show what stands now.
        if (e?.code === 'not_open') load();
      }
      return false;
    } finally { if (mine === live.current) setBusy(null); }
  };
  const run = (extra) => press('run', async (current) => {
    const done = await api.run(option, { ...body, ...extra });
    if (!current()) return;
    const out = runOutcome(done);
    if (out.empty) { setHeld({ ...NONE, state: 'empty' }); return; }
    if (out.note) { setNote(out.note); return; }
    const before = held.state === 'open' ? [...held.rows.map((r) => r.uid), ...held.older] : [];
    setHeld({ state: 'open', at: new Date().toISOString(), rows: out.rows, older: [] });
    // Best effort: one that will not go now is replaced by the next run.
    for (const uid of before) { try { await api.decide(uid, 'discard'); } catch { /* it stays waiting */ } }
  });
  const drop = (uids) => setHeld((x) => { const rows = x.rows.filter((r) => !uids.includes(r.uid)); return rows.length ? { ...x, rows } : { ...NONE }; });
  /** Decide one row; it leaves the card once the Worker has recorded it. */
  const decide = (uid, decision, payload) => press(uid, async (current) => { await api.decide(uid, decision, payload); if (current()) drop([uid]); });
  /** The whole note at once: each line is its own proposal, so a failure part-way leaves the rest waiting. */
  const decideAll = (decision) => press(decision, async (current) => {
    const rows = held.rows;
    for (const r of rows) { await api.decide(r.uid, decision); if (current() && decision === 'discard') drop([r.uid]); }
    if (current() && decision === 'accept') setHeld({ state: 'kept', at: new Date().toISOString(), rows, older: [] });
  });
  return { ...held, busy, note, setNote, run, decide, decideAll, drop, reload: load, api };
}
