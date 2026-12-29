/**
 * D9280 (#9280): the member's chat recordings in the open project, held for the Eadwyn chat. Read once per project
 * (`GET /founder/validate/sessions/conversations`), so a reload finds each card again; one started here is added
 * where the thread stood. A failed read is `state: 'unreadable'`, never an empty list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { interviewSessionsApi } from '../../lib/api/interviewSessions.js';

const EMPTY = { state: 'idle', cards: [], allowance: null };

export function useChatRecordings(projectId, api = interviewSessionsApi) {
  const [held, setHeld] = useState(EMPTY);
  const gen = useRef(0);
  const load = useCallback(async () => {
    const mine = ++gen.current;
    if (!projectId) { setHeld(EMPTY); return; }
    try {
      const r = await api.conversations(projectId);
      if (mine !== gen.current) return;
      if (!Array.isArray(r?.items)) throw new Error('unreadable');
      setHeld((x) => ({
        state: 'ready', allowance: r.allowance || null,
        // Kept where it was started: a second read moves no card.
        cards: r.items.map((item) => ({ item, after: x.cards.find((c) => c.item.session.id === item.session.id)?.after })),
      }));
    } catch { if (mine === gen.current) setHeld((x) => ({ ...x, state: 'unreadable' })); }
  }, [projectId, api]);
  useEffect(() => { setHeld(EMPTY); load(); return () => { gen.current += 1; }; }, [load]);
  const add = useCallback((session, after) => {
    setHeld((x) => ({ ...x, cards: [...x.cards.filter((c) => c.item.session.id !== session.id), { item: { session, processing: null }, after }] }));
  }, []);
  return { ...held, reload: load, add };
}
