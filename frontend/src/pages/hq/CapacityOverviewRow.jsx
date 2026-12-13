import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { platformCapacityApi } from '../../lib/api/platformCapacity';
import { Unrecorded } from '../../ui';
import { fmtBytes, levelBand, levelOf, metricOf } from './capacityModel';

/**
 * D9791 (#9791), PL-21 A: the Capacity row in Platform's Infrastructure block.
 * "Capacity ›" links to `/admin/platform/capacity`; the value is the level and
 * "D1 5.19 GB of 10 GB · 3 open alerts", from the console's own two reads. A
 * failed read says Unavailable, never OK and never 0 alerts.
 */
export function capacitySummary(read, alerts) {
  if (read === undefined) return { level: 'reading', text: null };
  if (!read) return { level: 'unknown', text: null };
  const band = levelBand(read, alerts ? { state: 'ok', ...alerts } : alerts === null ? { state: 'unreadable' } : null);
  const d1 = metricOf(read, 'd1.size_bytes');
  const size = d1?.availability === 'measured' ? `D1 ${fmtBytes(d1.value)} of ${fmtBytes(read.d1_limit_bytes)}` : 'D1 unreadable';
  const n = alerts ? (alerts.open || []).length : null;
  const tail = alerts === undefined ? 'reading alerts…' : n === null ? 'alerts unreadable' : `${n} open alert${n === 1 ? '' : 's'}`;
  return { level: band.level, text: `${size} · ${tail}` };
}

export function CapacityOverviewValue({ read, alerts }) {
  const s = capacitySummary(read, alerts);
  const lv = levelOf(s.level);
  return (
    <span className="inline-flex flex-wrap items-baseline justify-end gap-1.5" data-testid="hq-capacity-row" data-level={s.level}>
      <span className="whitespace-nowrap text-[10.5px] font-bold text-axal-ink dark:text-gray-100"><span aria-hidden="true">{lv.glyph}</span> {s.level === 'reading' ? 'Reading' : lv.word}</span>
      {s.text ? <span className="font-mono text-[11px] text-axal-muted dark:text-gray-400">{s.text}</span> : s.level === 'unknown' && <Unrecorded reason="The capacity reading could not be read.">Unavailable</Unrecorded>}
    </span>
  );
}

/** The row itself, drawn with the overview's own `KV` so it matches its neighbours. */
export default function CapacityOverviewRow({ KV, linkClass = '' }) {
  const [read, setRead] = useState(undefined);
  const [alerts, setAlerts] = useState(undefined);
  useEffect(() => {
    let live = true;
    platformCapacityApi.read().then((d) => live && setRead(d), () => live && setRead(null));
    platformCapacityApi.alerts().then((d) => live && setAlerts(d), () => live && setAlerts(null));
    return () => { live = false; };
  }, []);
  return (
    <KV k={<Link to="/admin/platform/capacity" className={`font-bold underline ${linkClass}`}>Capacity ›</Link>}>
      <CapacityOverviewValue read={read} alerts={alerts} />
    </KV>
  );
}
