/** D6106 (#6106): GR-07's channel summary, kept under DS1 on the Overview (D6105's Q2 = A), over the Distribution module read. */
import React from 'react';
import { Link } from 'react-router-dom';
import { cellView } from '../cycleModel.js';
import { Card, NotRecorded, Pill, Table } from './DistributionParts.jsx';
import { distributionPath, distributionSearch } from './distributionModel.js';
import './overview.css';

export const SUMMARY_COLUMNS = [['channel', 'Channel'], ['state', 'State'], ['signups', 'Sign-ups'], ['customers', 'Customers'], ['spend', 'Spend'], ['cac', 'CAC'], ['period', 'Period']]
  .map(([key, label]) => ({ key, label }));
export const SIGNUPS_REASON = 'Not recorded: sign-ups are not counted per channel';

function Cell({ value, reason }) {
  const v = cellView(value);
  if (v.nr) return <span title={reason}><NotRecorded /></span>;
  return v.tone ? <Pill tone={v.tone === 'positive' ? 'positive' : 'muted'}>{v.text}</Pill> : <>{v.text}</>;
}
/** A CAC the Worker could not work out arrives as its reason, never as a number. */
function Cac({ value }) {
  const v = cellView(value);
  return v.nr || v.tone === 'muted' ? <><NotRecorded />{v.nr ? null : <span className="ds-summary-reason">{v.text.replace(/^Not recorded:\s*/, '')}</span>}</> : <>{v.text}</>;
}

export default function ChannelSummary({ status = 'loading', message = '', module = null, search = '', onRetry }) {
  const records = module?.records;
  const failed = status === 'unreadable' || (status === 'ready' && (records?.state === 'unreadable' || !Array.isArray(records?.rows)));
  const rows = records?.rows || [];
  const period = module?.card?.range || 'This month';
  return <Card className="ds-summary" data-testid="overview-channel-summary" data-state={failed ? 'unreadable' : status}>
    <header className="ds-overview-head"><h2>Channel summary</h2><Link to={distributionPath('channels', search)}>Open Channels ›</Link></header>
    {status === 'loading' ? <p role="status" className="ds-overview-sub">Loading channels…</p>
      : status === 'refused' ? <p role="status" className="ds-overview-sub">{message || 'These channels are not available to you.'}</p>
      : failed ? <div role="status"><strong>Unreadable</strong><p>Couldn’t be read. This is not a claim that there are none.</p><button type="button" className="ds-overview-link" onClick={onRetry}>Try again</button></div>
      : !rows.length ? <p className="ds-overview-sub">No channels recorded yet. <Link className="ds-overview-link" to={`/grow/distribution/new${distributionSearch(search)}`}>Add a channel</Link></p>
      : <>
        <Table columns={SUMMARY_COLUMNS} label="Channel summary">{rows.map((row) => <tr key={row.id}>
          <th scope="row">{cellView(row.cells?.channel).text}</th>
          <td><Cell value={row.cells?.state} /></td>
          <td><Cell value={null} reason={SIGNUPS_REASON} /></td>
          <td className="is-figure"><Cell value={row.cells?.customers} /></td>
          <td className="is-figure"><Cell value={row.cells?.spend} reason="Not recorded: no spend entered this month" /></td>
          <td className="is-figure"><Cac value={row.cells?.cac} /></td>
          <td>{period}</td>
        </tr>)}</Table>
        <p className="ds-overview-sub">Sign-ups are not counted per channel yet. CAC needs a spend and an attributed customer; it is never shown as $0.{records.total > rows.length ? ` Showing ${rows.length} of ${records.total} channels.` : ''}</p>
      </>}
  </Card>;
}
