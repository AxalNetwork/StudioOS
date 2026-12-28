/**
 * D5566 part 3 (#5566): the private coding host's broker, exported for a service binding from that host's preview Worker.
 * It has the two calls the host makes and nothing else: registering a run, issuing a ticket and revoking stay in this
 * Worker. No binding names it yet, and the gate refuses every call off the preview Worker (`workspaceBrokerEnv.ts`).
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from '../types';
import { workspaceHostBroker } from '../services/agents/workspaceBrokerEnv';
import type { WorkspaceBroker } from '../services/agents/workspaceBrokerContract';

export class WorkspaceBrokerEntrypoint extends WorkerEntrypoint<Env> implements WorkspaceBroker {
  fetch() { return new Response('Not found', { status: 404 }); }
  admit(...args: Parameters<WorkspaceBroker['admit']>) { return workspaceHostBroker(this.env).admit(...args); }
  accept(...args: Parameters<WorkspaceBroker['accept']>) { return workspaceHostBroker(this.env).accept(...args); }
}
