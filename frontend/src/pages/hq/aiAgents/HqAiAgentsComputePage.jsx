import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import useKeyedRead from '../../../hooks/useKeyedRead.js';
import { adminAiAgentsComputeApi as api } from '../../../lib/api/adminAiAgentsCompute.js';
import AdminPageHeader, { HeaderTab } from '../../../ui/AdminPageHeader.jsx';
import { Card, DataState, Sheet } from '../../../ui';
import { SUBTABS, TABS } from './aiAgentsModel.js';

const RUNS = '/hq/ai-agents/operations';
const COMPUTE = '/hq/ai-agents/operations/compute';
const MUTED = 'text-sm text-gray-600 dark:text-gray-400';
const ACTION = 'inline-flex min-h-11 items-center font-semibold text-violet-700 underline underline-offset-4 dark:text-violet-300';
const PROVIDER = { cloudflare: 'Cloudflare', azure: 'Azure', gcp: 'Google Cloud', aws: 'AWS', byoc: 'Bring your own cloud' };
const STATE = { waiting: 'Waiting', admitted: 'Admitted', reconciling: 'Reconciling', released: 'Released', withdrawn: 'Withdrawn' };
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const capText = (v) => v ?? 'No cap set';
const date = (v) => v == null ? 'Not recorded' : new Date(v).toLocaleString();
const amount = (v) => v == null ? 'Not recorded' : money.format(v / 1_000_000);
const cents = (v) => v == null ? 'No cap set' : amount(v * 10_000);
const held = (row) => row.admitted + row.reconciling;

function Panel({ title, children }) {
  return <Card as="section" className="space-y-2">
    <h3 className="font-semibold">{title}</h3>
    {children}
  </Card>;
}

function Facts({ items }) {
  return <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    {items.map(([name, value]) => <div key={name}><dt className={MUTED}>{name}</dt><dd className="mt-1 break-words font-semibold">{value}</dd></div>)}
  </dl>;
}

function Capacity({ count, cap, name }) {
  return <div>
    <div>{count} held · {cap == null ? 'No cap set' : `${cap} cap${count >= cap ? ' · Full' : ''}`}</div>
    {cap > 0 && <meter className="mt-1 h-2 w-full" min={0} max={cap} value={Math.min(count, cap)} aria-label={`${name} capacity held`} />}
  </div>;
}

function Providers({ rows }) {
  return <Panel title="Provider and region quotas">
    {rows.every((row) => row.cap == null) &&
      <p className={MUTED}>No provider has a cap set. These quotas admit no new containers.</p>}
    <div className="divide-y divide-gray-200 dark:divide-gray-700">
      {rows.map((row) => <details key={row.provider} className="py-2">
        <summary className="min-h-11 cursor-pointer py-2 font-semibold">
          {PROVIDER[row.provider]} <span className={MUTED}>· {held(row)} held · {row.cap == null ? 'No cap set' : `${row.cap} cap`}</span>
        </summary>
        <div className="mb-2 grid gap-2 sm:grid-cols-3">
          <Capacity count={held(row)} cap={row.cap} name={PROVIDER[row.provider]} />
          <span>{row.waiting} waiting · {row.reconciling} reconciling</span>
          <span className={MUTED}>Health unavailable</span>
        </div>
        {row.regions.length ? <ul className="grid gap-2 sm:grid-cols-2">
          {row.regions.map((region) => <li key={region.region} className="rounded-lg bg-gray-50 p-3 dark:bg-gray-800">
            <div className="font-semibold">{region.region}</div>
            <Capacity count={held(region)} cap={region.cap} name={region.region} />
            <span className={MUTED}>{region.waiting} waiting · {region.reconciling} reconciling</span>
          </li>)}
        </ul> : <p className={MUTED}>No region caps or active leases recorded.</p>}
        {row.regions.length < row.region_count && <p className={MUTED}>Showing {row.regions.length} of {row.region_count} regions.</p>}
      </details>)}
    </div>
  </Panel>;
}

function LeasePanel({ uid, close }) {
  const read = useKeyedRead(uid, async () => {
    try { return { lease: (await api.lease(uid)).lease }; }
    catch (error) {
      if ([400, 403, 404].includes(error?.status)) return { status: error.status };
      throw error;
    }
  });
  const lease = read.data?.lease;
  const runLink = /^[0-9A-Za-z-]{8,64}$/.test(uid) ? RUNS + '?run=' + encodeURIComponent(uid) : RUNS;
  return <Sheet title="Run lease" onClose={close} phone="full" size="tall">
    {read.status === 'loading' && <div role="status"><DataState state="loading" size="block" /><span className="sr-only">Loading run lease</span></div>}
    {read.status === 'unreadable' && <DataState state="unavailable" what="Run lease" size="block" onRetry={read.reload} />}
    {read.data?.status === 403 && <p role="alert">Super Admin access is required.</p>}
    {read.data?.status === 400 && <p role="alert">This run reference is invalid.</p>}
    {read.data?.status === 404 && <p role="status">No admission record was found for this run.</p>}
    {lease && <div className="space-y-5">
      <p className="break-all font-mono text-sm">{lease.run_uid}</p>
      <Facts items={[
        ['Lease state', STATE[lease.state]], ['Tenant', lease.tenant_id],
        ['Provider', PROVIDER[lease.provider]], ['Region', lease.region],
        ['Entered queue', date(lease.enqueued_at)], ['Admitted', date(lease.admitted_at)], ['Lease expires', date(lease.lease_expires_at)],
      ]} />
      <h2 className="font-semibold">Provider quote</h2>
      <Facts items={['Compute seconds', 'Boot', 'Storage', 'Image pull', 'Network and egress', 'Idle allocation', 'Upper bound', 'Reserve basis'].map(label => [label, 'Unavailable'])} />
      <h2 className="font-semibold">Admission accounting</h2>
      <Facts items={[
        ['Reserved', amount(lease.reserve_microusd)], ['Charged', amount(lease.charged_microusd)],
        ['Measurement', lease.measured === true ? 'Measured' : lease.measured === false ? 'Reserve charged · not measured' : 'Not recorded'],
      ]} />
      <Link className={ACTION} to={runLink}>Open run log</Link>
    </div>}
  </Sheet>;
}

export function CapacityBoard({ data, retry, refreshing }) {
  const { coordinator, policy, policy_readable, registered_agents } = data;
  const policyAbsent = policy_readable ? 'Not recorded' : 'Unavailable';
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-xl font-bold">Compute capacity</h2>
      <button type="button" className={ACTION} onClick={retry} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
    </div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <Panel title="Registered agents"><p className="text-2xl font-bold">{registered_agents ?? 'Unavailable'}</p><p className={MUTED}>Registered agents hold no capacity.</p></Panel>
      <Panel title="Compute leases holding capacity"><p className="text-2xl font-bold">{coordinator?.held ?? 'Unavailable'}</p>
        <p className={MUTED}>{coordinator == null ? 'Coordinator unavailable' : `Effective concurrent cap ${coordinator.effective_cap}`}. Actual running containers unavailable.</p>
      </Panel>
    </div>
    <Panel title="Platform workspace ceilings">
      {policy ? <Facts items={[
        ['Registered agents', capText(policy.agents_cap)], ['Live agents', capText(policy.live_agents_cap)],
        ['AI spend per month', cents(policy.ai_spend_cap_cents)], ['Compute spend per month', cents(policy.compute_spend_cap_cents)],
      ]} /> : <p className={MUTED}>Workspace ceilings: {policyAbsent}.</p>}
      <div className="flex flex-wrap gap-x-4">
        <Link className={ACTION} to="/hq/ai-agents/operations/spend">Spend and agent budgets</Link>
        <Link className={ACTION} to="/hq/ai-agents/operations/policies">AI agents policy</Link>
      </div>
      <p className={MUTED}>AI agents policy pause: {policy?.paused === true ? 'Paused' : policy?.paused === false ? 'Off' : policyAbsent}.</p>
    </Panel>
    {!coordinator ? <DataState state="unavailable" size="block" what="Admission coordinator" onRetry={retry} /> : <>
      {coordinator.limits.halted && <p role="status">Compute coordinator halted.</p>}
      <Providers rows={coordinator.providers} />
      <Panel title="Tenant admission">
        <p className={MUTED}>Per tenant: {coordinator.limits.per_tenant_running} holding, {coordinator.limits.per_tenant_waiting} waiting.</p>
        {coordinator.tenant_count === 0 ? <DataState state="none" size="block">No tenants have active leases.</DataState> :
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{coordinator.tenants.map(row =>
            <li key={row.tenant_id} className="rounded-lg bg-gray-50 p-3 dark:bg-gray-800">
              <div className="font-semibold">Tenant #{row.tenant_id}</div>
              <div>{row.admitted} admitted · {row.waiting} waiting · {row.reconciling} reconciling</div>
              {row.oldest_wait_at != null && <div className={MUTED}>Oldest wait began {date(row.oldest_wait_at)}</div>}
            </li>,
          )}</ul>}
        {coordinator.tenants.length < coordinator.tenant_count && <p className={MUTED}>Showing {coordinator.tenants.length} of {coordinator.tenant_count} tenants.</p>}
      </Panel>
      <Panel title="Waiting and reconciling">
        <p className={MUTED}>{coordinator.waiting} of {coordinator.limits.max_waiting} waiting · {coordinator.reconciling} reconciling</p>
        {coordinator.oldest_wait_at != null && <p className={MUTED}>Oldest wait began {date(coordinator.oldest_wait_at)}.</p>}
        {!coordinator.queue_count ? <DataState state="none" size="block" action={<Link className={ACTION} to={RUNS}>Open run log</Link>}>No runs are waiting or reconciling.</DataState> :
          <ul className="divide-y divide-gray-200 dark:divide-gray-700">{coordinator.queue.map(lease => <li key={lease.run_uid} className="py-2">
            <Link className={`${ACTION} break-all`} to={`${COMPUTE}?lease=${encodeURIComponent(lease.run_uid)}`}>{lease.run_uid}</Link>
            <p>{STATE[lease.state]} · Tenant #{lease.tenant_id} · {PROVIDER[lease.provider]} / {lease.region}</p>
            <p className={MUTED}>{lease.state === 'reconciling' ? 'Holding capacity pending provider confirmation.' :
              lease.quota === 'unset' ? 'Provider or region cap is unset.' : lease.quota === 'full' ? 'Provider or region quota is full.' : 'Waiting for admission.'} Reserved {amount(lease.reserve_microusd)}.</p>
          </li>)}</ul>}
        {coordinator.queue.length < coordinator.queue_count && <p className={MUTED}>Showing {coordinator.queue.length} of {coordinator.queue_count} records.</p>}
      </Panel>
      <Panel title="Performance and usage"><p className={MUTED}>Start latency, completion, errors, resource use, egress and cost per success are not recorded.</p></Panel>
    </>}
  </>;
}

export default function HqAiAgentsComputePage() {
  const [params, setParams] = useSearchParams();
  const uid = params.get('lease');
  const read = useKeyedRead('compute', async () => {
    try { return await api.overview(); }
    catch (error) {
      if (error?.status === 403) return { refused: true };
      throw error;
    }
  });
  return <div className="space-y-4">
    <AdminPageHeader title="AI agents" pills={[{ label: 'HQ only', tone: 'hq' }]}
      tabs={TABS.map(tab => <HeaderTab key={tab.key} to={tab.to} active={tab.key === 'operations'}>{tab.label}</HeaderTab>)} />
    <nav className="flex flex-wrap gap-2" aria-label="AI agents operations">
      {SUBTABS.operations.map(tab => <HeaderTab key={tab.key} to={tab.to} active={false}>{tab.label}</HeaderTab>)}
      <HeaderTab to="/hq/ai-agents/operations/compute" active>Compute</HeaderTab>
    </nav>
    {read.status === 'loading' && <div role="status"><DataState state="loading" size="block" /><span className="sr-only">Loading compute capacity</span></div>}
    {read.status === 'unreadable' && <DataState state="unavailable" size="block" what="Compute capacity" onRetry={read.reload} />}
    {read.refreshError && <DataState state="unavailable" size="block" what="Latest capacity snapshot" reason="Showing the previous snapshot." onRetry={read.reload} />}
    {read.data?.refused && <p role="alert">Super Admin access is required.</p>}
    {read.data && !read.data.refused && <CapacityBoard data={read.data} retry={read.reload} refreshing={read.refreshing} />}
    {uid !== null && <LeasePanel uid={uid} close={() => setParams({}, { replace: true })} />}
  </div>;
}
