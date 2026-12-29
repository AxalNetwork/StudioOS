/**
 * D8683 part 3 (#8683): the member's standing in the two investor fund rows,
 * read once and shared by the sidebar and the pages those rows open, so a row
 * and its page cannot disagree.
 *
 *   useFundStandingSource  a sidebar row's: reads for one member under one company,
 *                          and again when either changes. Both rows call it and
 *                          share one read. A failed read is tried again on the next page.
 *   useFundStanding        a page's: the same value, and no read of its own.
 *   refreshFundStanding    reads again after an application, a new fund or a Refresh.
 */
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { api, spinoutLab } from '../lib/api';
import { IDLE, LOADING, WITHHELD, readFundStanding } from '../lib/fundStandingModel.js';

const CLIENT = {
  funds: () => api.fundsList(),
  application: () => spinoutLab.lpApplication(),
  portal: () => api.fundsLpPortal({ view: 'studio' }),
};

/** One value with its listeners. `turn` drops an answer that a later read, or another member, has replaced. */
export function createFundStandingStore(client = CLIENT) {
  let value = IDLE;
  let key = null;
  let turn = 0;
  let pending = null;
  const listeners = new Set();
  const set = (next) => { value = next; for (const l of listeners) l(); };
  const read = () => {
    const mine = ++turn;
    pending = readFundStanding(client).then((next) => {
      if (mine !== turn) return;
      pending = null;
      set(next);
    });
    return pending;
  };
  return {
    get: () => value,
    subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); },
    /** `null` (signed out) clears it, `'preview'` withholds it, any other key is a member under a company. */
    open(next) {
      if (next === key) return undefined;
      key = next;
      turn += 1;
      pending = null;
      if (next === null) { set(IDLE); return undefined; }
      if (next === 'preview') { set(WITHHELD); return undefined; }
      set(LOADING);
      return read();
    },
    refresh() { return key === null || key === 'preview' ? undefined : read(); },
    /** Once for both rows: a retry already on its way is the same retry. */
    retryUnread() { return !pending && (value.lp === 'unread' || value.gp === 'unread') ? this.refresh() : undefined; },
  };
}

const store = createFundStandingStore();
const idle = () => IDLE;

export const refreshFundStanding = () => store.refresh();

export function useFundStanding() {
  return useSyncExternalStore(store.subscribe, store.get, idle);
}

/** Which standing a row asks for: none signed out, withheld for an administrator, else the member's own. */
export function standingKey({ user, companyUid }) {
  if (user?.id == null) return null;
  if (user.role === 'admin') return 'preview';
  return `${user.id}:${companyUid || ''}`;
}

export function useFundStandingSource({ user, companyUid, pathname }) {
  const key = standingKey({ user, companyUid });
  // Before paint, so another member's standing is never drawn.
  useLayoutEffect(() => { store.open(key); }, [key]);
  useEffect(() => { store.retryUnread(); }, [pathname]);
  return useFundStanding();
}
