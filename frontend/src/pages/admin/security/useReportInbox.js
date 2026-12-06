import { useCallback, useEffect, useRef, useState } from 'react';
import { securityReportsApi } from '../../../lib/api/trustContent.js';
import { readReportInbox } from './reportInboxModel.js';

export function useReportInbox(enabled = true, list = securityReportsApi.list, status) {
  const [read, setRead] = useState({ state: 'loading' });
  const request = useRef(0);
  const refresh = useCallback(async () => {
    if (!enabled) return null;
    const id = ++request.current;
    setRead({ state: 'loading' });
    let result;
    try {
      result = readReportInbox(await list(status));
    } catch (error) {
      result = { state: error?.status === 403 ? 'refused' : 'unavailable',
        branchRefused: error?.code === 'hq_only' || error?.data?.detail === 'HQ only' };
    }
    if (request.current !== id) return null;
    setRead(result);
    return result;
  }, [enabled, list, status]);
  useEffect(() => {
    if (enabled) refresh();
    return () => { request.current += 1; };
  }, [enabled, refresh]);
  return { read, refresh };
}

/** The Security Overview keeps only the count and oldest date from the open-only read. */
export function useReportOverview(enabled) {
  const [summary, setSummary] = useState({ state: 'loading' });
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++request.current;
    if (!enabled) return;
    setSummary({ state: 'loading' });
    try {
      const { items, complete, observedAt } = readReportInbox(await securityReportsApi.list('open'));
      if (request.current === id) {
        setSummary({ state: 'ready', count: items.length, oldest: items[0]?.created_at, complete, observedAt });
      }
    } catch {
      if (request.current === id) setSummary({ state: 'unavailable' });
    }
  }, [enabled]);
  useEffect(() => {
    refresh();
    return () => { request.current += 1; };
  }, [refresh]);
  return { summary: enabled ? summary : null, refresh };
}
