/**
 * The topology, stated once on each tier (D209 — canvases H14 and S14).
 *
 * WHY A SERVICE AND NOT A PAGE CONSTANT. H14 and S14 state an architecture
 * rather than read a store, so their whole risk is saying something untrue —
 * and the canvases, measured against the code, did: most of what they drew
 * about the RPC surface, the shared services and who deploys what was false
 * (D209 carries the table). Two kinds of fact appear here, and they are kept
 * apart on purpose:
 *
 *   - STRUCTURAL facts the source decides: which bindings a Worker declares
 *     and what each names, which methods each RPC entrypoint declares and
 *     whether anything calls them, which workflows deploy what, which screens
 *     write Worker secrets, where Cloudflare Access is mounted. These are
 *     literals below, and `cloudflare-worker/test/topology_d209.test.ts` holds
 *     every one against the file that decides it — `wrangler.toml`,
 *     `rpc/index.ts` (through `scripts/lib/rpcSurface.mjs`),
 *     `scripts/lib/branchConfig.mjs`, `.github/workflows/`, `index.ts`. A
 *     literal that drifts fails a test rather than misleading a reader.
 *   - RUNTIME facts only this Worker can know: whether each binding is really
 *     present, which `BRANCH_*` bindings exist, whether the Analytics Engine
 *     SQL credentials are set, whether a deploy can be dispatched. These are
 *     read from `env` on every request and never written down.
 *
 * WHAT THIS IS NOT. It is not health — Platform → Deployments reads that over
 * each branch's binding — and it is not the registry, which is
 * `licence_deployments`. The HQ page composes both with this.
 *
 * NEVER A SECRET VALUE. Every credential is reduced to a boolean or to the
 * name of a script, here, before anything leaves the Worker.
 */
import type { Env } from '../types';
import { branchOf } from '../util/branch';
import { branchBindings } from './branches';
import { aeDataset, aeReadable } from './analyticsReports';
import { GATEWAY_TASKS, GATEWAY_METADATA_KEYS, advisorGatewaySlug } from './aiRouter';
import { githubConfigured } from './githubSync';
import { secretWriteTarget } from './cloudflareSecrets';

/** HQ's script name — `[env.production] name` in wrangler.toml. */
export const HQ_WORKER = 'studioos';

/** The tail consumer both HQ's config and every generated branch config declare. */
export const TAIL_CONSUMER = 'studioos-tail';

// ── the bindings a Worker declares ──────────────────────────────────────────

export type BindingSpec = {
  name: string;
  kind: string;
  /** What `[env.production]` names; null where the config names an id, not a name. */
  hq: string | null;
  /** The name a branch's generated config gives it, for a code. */
  branch: (code: string) => string | null;
  /** One resource every Worker in the account shares, by design. */
  shared: boolean;
  /** D681: this binding is declared only on HQ, never in a branch config. */
  hqOnly?: boolean;
};

/**
 * The branch rule, spelt once. `branch-provision.yml` creates resources under
 * these names and `scripts/lib/branchConfig.mjs`'s `derivedNames` writes them
 * into the generated config; the test holds this function equal to that one
 * for several codes, because a Worker cannot import a script.
 */
export function branchResourceNames(code: string) {
  return {
    worker: `studioos-${code}`,
    hostname: `${code}.axal.vc`,
    d1: `studioos-${code}`,
    queue: `studioos-${code}-job-queue`,
    dlq: `studioos-${code}-job-queue-dlq`,
    // D1528 (#3847): the agent queue, its DLQ and the task Workflow.
    agentQueue: `studioos-${code}-agent-queue`,
    agentDlq: `studioos-${code}-agent-queue-dlq`,
    agentTask: `studioos-${code}-agent-task`,
    r2: {
      FILES: `studioos-${code}-files`,
      PUBLICATIONS: `studioos-${code}-publications`,
      BACKUPS: `studioos-${code}-backups`,
      // #4201: company logos (COMPANY_LOGOS).
      COMPANY_LOGOS: `studioos-${code}-company-logos`,
    },
    // One branch index per Vectorize binding, as scripts/lib/branchConfig.mjs names them.
    vectorize: {
      VECTORIZE: `axal-search-${code}`,
      // D1556 (#3803): consented interview quotes for the deck.
      DECK_QUOTES: `axal-deck-quotes-${code}`,
    },
  };
}

/**
 * Every binding `[env.production]` declares, in the order the page lists
 * them. The test fails when wrangler.toml gains a binding this list lacks, or
 * names a resource differently.
 */
export const BINDINGS: readonly BindingSpec[] = [
  { name: 'DB', kind: 'D1 database', hq: 'studioos-db', branch: (c) => branchResourceNames(c).d1, shared: false },
  { name: 'TOKENS', kind: 'KV namespace', hq: null, branch: () => null, shared: false },
  { name: 'RATE_LIMITS', kind: 'KV namespace', hq: null, branch: () => null, shared: false },
  { name: 'OAUTH_KV', kind: 'KV namespace', hq: null, branch: () => null, shared: false, hqOnly: true },
  { name: 'FILES', kind: 'R2 bucket', hq: 'studioos-files', branch: (c) => branchResourceNames(c).r2.FILES, shared: false },
  { name: 'PUBLICATIONS', kind: 'R2 bucket', hq: 'studioos-publications', branch: (c) => branchResourceNames(c).r2.PUBLICATIONS, shared: false },
  { name: 'BACKUPS', kind: 'R2 bucket', hq: 'studioos-backups', branch: (c) => branchResourceNames(c).r2.BACKUPS, shared: false },
  // #4201 (#4152 G1): the company logo store.
  { name: 'COMPANY_LOGOS', kind: 'R2 bucket', hq: 'studioos-company-logos', branch: (c) => branchResourceNames(c).r2.COMPANY_LOGOS, shared: false },
  { name: 'JOB_QUEUE', kind: 'Queue', hq: 'studioos-job-queue', branch: (c) => branchResourceNames(c).queue, shared: false },
  { name: 'AGENT_QUEUE', kind: 'Queue', hq: 'studioos-agent-queue', branch: (c) => branchResourceNames(c).agentQueue, shared: false },
  { name: 'AGENT_SCOPE', kind: 'Durable Object namespace', hq: 'AgentScope', branch: () => 'AgentScope', shared: false },
  // #3852 (E0): the `sdk` runtime's Agent, an evaluation behind the same seam.
  { name: 'AGENT_SCOPE_SDK', kind: 'Durable Object namespace', hq: 'ScopeAgent', branch: () => 'ScopeAgent', shared: false },
  // A Workflow is per script like a DO class; its name is the branch's own (`agentTask`).
  { name: 'AGENT_TASK', kind: 'Workflow', hq: 'AgentTaskWorkflow', branch: () => 'AgentTaskWorkflow', shared: false },
  { name: 'PIPELINE_ROOM', kind: 'Durable Object namespace', hq: 'PipelineRoom', branch: () => 'PipelineRoom', shared: false },
  { name: 'MEETING_BOT_RUN', kind: 'Durable Object namespace', hq: 'MeetingBotRun', branch: () => 'MeetingBotRun', shared: false },
  { name: 'MEETING_BOT_CONTAINER', kind: 'Durable Object namespace', hq: 'MeetingBotContainer', branch: () => null, shared: false, hqOnly: true },
  { name: 'ONBOARDING_CHAT', kind: 'Durable Object namespace', hq: 'OnboardingChat', branch: () => 'OnboardingChat', shared: false },
  // D1577 (#3824): the deck's co-editing room.
  { name: 'DECK_PRESENCE', kind: 'Durable Object namespace', hq: 'DeckPresence', branch: () => 'DeckPresence', shared: false },
  // D1502 part 2 (#3753): a deck's generation runs, and the per-account step throttles.
  { name: 'DECK_GEN_ROOM', kind: 'Durable Object namespace', hq: 'DeckGenRoom', branch: () => 'DeckGenRoom', shared: false },
  { name: 'AI_GOVERNOR', kind: 'Durable Object namespace', hq: 'AiGovernor', branch: () => 'AiGovernor', shared: false },
  // D1581 (#3828): the phone remote for Present.
  { name: 'DECK_REMOTE', kind: 'Durable Object namespace', hq: 'DeckRemote', branch: () => 'DeckRemote', shared: false },
  // D5581 part 2 (#5581): WorkGraph leases, one object per tenant, company and asset.
  { name: 'WORK_GRAPH_LEASE', kind: 'Durable Object namespace', hq: 'WorkGraphLease', branch: () => 'WorkGraphLease', shared: false },
  // D5586 part 3 (#5586): #5570's admission coordinator, one object for every tenant sharing a provider quota.
  { name: 'WORKSPACE_ADMISSION', kind: 'Durable Object namespace', hq: 'WorkspaceAdmission', branch: () => 'WorkspaceAdmission', shared: false },
  { name: 'VECTORIZE', kind: 'Vectorize index', hq: 'axal-search', branch: (c) => branchResourceNames(c).vectorize.VECTORIZE, shared: false },
  // D1556 (#3803): consented interview quotes for the deck (bge-m3, 1024 dimensions).
  { name: 'DECK_QUOTES', kind: 'Vectorize index', hq: 'axal-deck-quotes', branch: (c) => branchResourceNames(c).vectorize.DECK_QUOTES, shared: false },
  { name: 'ANALYTICS', kind: 'Analytics Engine dataset', hq: 'studioos_metrics', branch: () => 'studioos_metrics', shared: true },
  { name: 'AI', kind: 'Workers AI', hq: null, branch: () => null, shared: true },
  { name: 'BROWSER', kind: 'Browser Rendering', hq: null, branch: () => null, shared: true },
  // D1544 (#3784): resizes a deck image to a model's reference size before an edit.
  { name: 'IMAGES', kind: 'Images', hq: null, branch: () => null, shared: true },
  // D4176 (#4176): Learning video on Cloudflare Stream, account-wide like Images.
  { name: 'STREAM', kind: 'Stream', hq: null, branch: () => null, shared: true },
  // D10485 (#10485): each Worker's own version id and tag, read by /api/public/version.
  { name: 'CF_VERSION_METADATA', kind: 'Version metadata', hq: null, branch: () => null, shared: true },
  { name: 'ASSETS', kind: 'Static assets', hq: './docs', branch: () => './docs', shared: false },
];

// ── the RPC surface ─────────────────────────────────────────────────────────

export type RpcMethod = { name: string; called: boolean; authenticated: boolean };
export type RpcSide = {
  class: string;
  exported_by: 'hq' | 'branch';
  called_over: string;
  methods: RpcMethod[];
};

const m = (name: string, called: boolean, authenticated = false): RpcMethod => ({ name, called, authenticated });

/**
 * Both entrypoint classes, method for method, in declaration order.
 *
 * `called` is whether anything in the Worker calls the method ACROSS THE TIER
 * BOUNDARY; `authenticated` is whether it takes a secret. Both are derived in
 * the test from the source — the class's own parameter lists, and the D207
 * harvest of every `fanOut`, `branchRead`, `.stub.` and `HQ` call — so a
 * method gaining its first caller, or losing its last, fails the test until
 * this list says so. Since D266 every declared method has a caller: licence
 * gained its own in D244 (a branch with no licence copy pulls one), reportUsage
 * in D266 (a branch reports its quarter every morning), and the two that never
 * would — revenueSummary and promoCeiling — were retired rather than left
 * declared. An uncalled method is still a state this list can carry and the
 * page can draw; which methods are in it is named, never counted, because the
 * count moves with every method that gains or loses a caller.
 */
export const RPC_SURFACE: { hqCallsBranch: RpcSide; branchCallsHq: RpcSide } = {
  hqCallsBranch: {
    class: 'HqEntrypoint',
    exported_by: 'branch',
    called_over: 'BRANCH_<CODE>',
    methods: [
      m('health', true),
      m('overview', true),
      m('searchAccounts', true),
      // D245 — HQ's Funds registry fans out to it (admin_hq.ts). A read, no secret.
      m('fundsRegistry', true),
      // D483 — H15's approval age fans out to it (admin_hq.ts). A read of durations, no secret.
      m('approvalAges', true),
      // D485 — HQ · Support fans out to it (admin_hq_support.ts). A read, no secret.
      m('openTickets', true),
      // D486 — H15's activation funnel fans out to it (admin_hq.ts). A read of counts, no secret.
      m('activation', true),
      // D893 — Admin › Insights' Super Admin scope reads one branch (insightsScope.ts). A read of counts, no secret.
      m('insights', true),
      // D4438 — HQ's SEG7 summary over this studio's own database.
      m('personaSegmentOverview', true),
      // D954 — Admin › Programs' Super Admin scope reads one branch (programCatalogue.ts). A read of counts, no secret.
      m('programs', true),
      // D487 — H18's games card fans out to it (admin_content.ts). A read, no secret.
      m('gameHoldings', true),
      m('applyLicence', true),
      m('applyPromoCeiling', true),
      m('promoCeilingReadback', true),
      // D9747 — a Stripe event for this branch's customer (billingForward.ts). Off until HQ switches it on. The
      // message carries its own per-branch signature, so it takes no HQ_RPC_SECRET argument.
      m('recordForwardedStripeEvent', true),
      m('applyEscalationAnswer', true),
      // D1003 — HQ's decision on a segment suggestion (persona_segments.ts). HQ-authored, no secret.
      m('applySegmentSuggestionAnswer', true),
      m('publishTemplate', true),
      // D487 — HQ · Content's games push (admin_content.ts). HQ-authored, no secret.
      m('publishGames', true),
      m('applyBenchmarks', true),
      m('openSupportSession', true, true),
      m('moveAccountOut', true, true),
      m('inviteAccount', true, true),
      // D11265 — HQ asks either side what became of a move (admin_support_sessions.ts, accountMoves.ts).
      m('moveOutState', true, true),
      m('moveInvitationStates', true, true),
      // D262 — HQ's unbind route and licence termination both call it.
      m('unbindAdmin', true, true),
      // D4669 part 2 — HQ · Security's sign-out on branch deployments (admin_security.ts), on request.
      m('emergencySignOut', true, true),
    ],
  },
  branchCallsHq: {
    class: 'BranchEntrypoint',
    exported_by: 'hq',
    called_over: 'HQ',
    methods: [
      m('escalate', true),
      // D1003 — a subsidiary's segment suggestion (persona_segments.ts). Checked against licence_deployments, no secret.
      m('segmentSuggestion', true),
      m('licence', true, true),
      m('reportUsage', true, true),
      // D5949 — a branch's promo issued and spend, on the 05:10 run (promoIssuedReport.ts).
      m('reportPromoIssued', true, true),
      m('reportProgramUsage', true, true),
      // D9747 — a branch asks whether HQ delivered every sale of a quarter (billingForwardGap.ts). A count.
      m('forwardedSales', true, true),
    ],
  },
};

// ── Analytics Engine ────────────────────────────────────────────────────────

/** What reads the shared dataset — every `aeSql` call site, by the surface it feeds. */
export const AE_READERS = [
  'HQ · Platform · Health — whether the dataset answers, and its last request row, over twenty-four hours (D4854)',
  'HQ · Analytics · Technical — the platform-wide request log, not split by branch',
  'HQ · Monitoring · traffic by branch — super admin only (D161)',
  'HQ · Platform · Deployments — HQ\'s own acts against each branch over thirty days (D163)',
  'HQ · Analytics — signed-in accounts per branch per week, as counts; super admin only (D210)',
] as const;

/**
 * Figures a reader might expect to come from the shared dataset, and do not.
 * The canvas drew all three as Analytics Engine reads; each is something else.
 */
export const NOT_FROM_ANALYTICS = [
  'The benchmark median a branch receives. HQ computes it from each branch\'s overview() over its '
    + 'binding (D148), and a branch that does not answer is left out of the count rather than read '
    + 'from here.',
  'Guardrail counts. HQ reads them from its own database — the turn audit and the usage log — and '
    + 'they are platform-wide, not per branch.',
  'Statements. They are built from what a branch reports over reportUsage — each branch sends its '
    + 'previous and current quarter every morning (D266) — not from anything read here.',
] as const;

// ── deploys, secrets and access ─────────────────────────────────────────────

/** Every workflow invoking `wrangler deploy`, explicitly distinguishing offline validation from publication. */
export const DEPLOY_WORKFLOWS = [
  {
    file: 'archive-observer-deploy.yml',
    trigger: 'on archive observer or tail consumer changes in a push to main, or by hand from main; enablement variable required',
    deploys: 'only the independent studioos-archive-observer-disabled Worker, using its separate deploy token after an offline package check',
  },
  {
    file: 'agent-compute-image.yml',
    trigger: 'on each pull request affecting general compute',
    deploys: 'nothing: validates offline Worker packaging with --dry-run and builds/scans the image without publishing or Cloudflare credentials',
  },
  {
    file: 'agent-compute-preview.yml',
    trigger: 'by hand from main; owner dispatch and independent environment approval required',
    deploys: 'only the separately configured general compute preview host, with admission disabled; no production binding or enablement',
  },
  {
    file: 'cloudflare-worker-deploy.yml',
    trigger: 'on every push to main, or by hand',
    deploys: 'HQ, the studioos Worker, after its D1 migrations are applied; then every provisioning or live branch, each after its own',
  },
  {
    file: 'branch-provision.yml',
    trigger: 'by hand, or when HQ\'s Deploy step dispatches it',
    deploys: 'one new branch; it refuses a code that is already provisioned',
  },
  {
    file: 'meeting-bot-deploy.yml',
    trigger: 'on bot changes in a push to main, or by hand; owner deployment gate required',
    deploys: 'the private studioos-meeting-bot Worker and its runtime image, independently of HQ and branches',
  },
  {
    file: 'merge-control-deploy.yml',
    trigger: 'on Merge Control changes in a push to main, or by hand from main; owner deployment gate required',
    deploys: 'the independent studioos-merge-control Worker, its repository coordinator and Queue consumer',
  },
  {
    file: 'pr-preview-deploy.yml',
    trigger: 'after each preview build finishes, from main (D7146)',
    deploys: 'a preview Worker per pull request, serving the SPA its credential-free build produced, with no bindings',
  },
  {
    file: 'workspace-image.yml',
    trigger: 'on each pull request affecting the workspace engine (D5566)',
    deploys: 'nothing: validates offline workspace host packaging with --dry-run and builds/scans the image without publishing or Cloudflare credentials',
  },
] as const;

/**
 * The workflow that deploys a branch's CURRENT code (D253): its `branches` job
 * redeploys every provisioning or live branch after HQ, on every push to main,
 * from a generated `wrangler.branch.<code>.toml`. Until D253 this named
 * provisioning, which deployed a branch once and nothing ever again (task
 * 356). The test holds both names to their deploy lines, so S14 can say who
 * deployed and who provisioned the branch without typing a file name.
 */
export const BRANCH_DEPLOYED_BY = 'cloudflare-worker-deploy.yml';

/** The workflow that deployed a branch the first time, and refuses to again. */
export const BRANCH_PROVISIONED_BY = 'branch-provision.yml';

/** D5501: the operator command dispatches the same verified main release. */
export const DEPLOY_BY_HAND =
  'From a checkout, the root npm run deploy dispatches the verified main release for HQ, '
  + 'including preflight, migrations and publication. Nothing deploys a branch by hand.';

/**
 * THE CANVAS SAID "NO SCREEN WRITES TO CLOUDFLARE DIRECTLY". Three do: each
 * writes Worker secrets through the Cloudflare API, onto this Worker's own
 * script. None deploys code. The test holds this list to every `setSecret`
 * caller under routes/.
 */
export const SECRET_WRITERS = [
  { screen: 'Integration keys', writes: 'a provider\'s OAuth client id and secret' },
  // D270 — the owner and name are wrangler.toml vars, shown read-only; the screen writes neither.
  { screen: 'GitHub Sync', writes: 'the repository token and the webhook secret' },
  { screen: 'Stripe', writes: 'the webhook signing secret' },
] as const;

/**
 * THE CANVAS SAID ACCESS GUARDS /hq AND /admin/*. It guards identity and business documents; `index.ts` records why it was taken off /api/admin/*. The
 * test holds this list to every `requireCfAccess()` mount.
 */
export const CF_ACCESS_PATHS = [
  '/api/kyc/admin/:userId/document',
  '/api/kyc/admin/:userId/document/*',
  '/api/kyc/businesses/:id/documents/:documentId',
] as const;

// ── the payload ─────────────────────────────────────────────────────────────

export type Topology = ReturnType<typeof describeTopology>;

/** The gatewayed task classes as the page names them: an id (code) and a label (voice). */
function gatewayRoutes(): Array<{ id: string; label: string }> {
  return GATEWAY_TASKS.map((id) => ({
    id,
    label: id === 'advisor_turn' ? 'Eadwyn\'s turns' : 'Eadwyn\'s explanations',
  }));
}

/**
 * This Worker's topology. Pure over `env`: no D1 read, no network, so it
 * cannot fail on a store and needs no unreadable state of its own.
 */
export function describeTopology(env: Env) {
  const code = branchOf(env);
  const tier: 'hq' | 'branch' = code ? 'branch' : 'hq';
  const bag = env as unknown as Record<string, unknown>;
  const present = (name: string) => bag[name] != null;

  const bindings = BINDINGS.filter((b) => !code || !b.hqOnly).map((b) => ({
    name: b.name,
    kind: b.kind,
    resource: code ? b.branch(code) : b.hq,
    shared: b.shared,
    present: present(b.name),
  }));

  // HQ binds one line per provisioned branch; a branch should bind none.
  // Either way this is read, not assumed: a binding added by hand under the
  // BRANCH_ prefix shows up here, on the tier where it would be wrong.
  const branchLinks = branchBindings(env).map((b) => ({ code: b.code, binding: b.binding }));

  const readable = aeReadable(env);
  const target = secretWriteTarget(env);

  const base = {
    tier,
    code,
    worker: code ? branchResourceNames(code).worker : HQ_WORKER,
    bindings,
    rpc: {
      exports: tier === 'hq' ? RPC_SURFACE.branchCallsHq : RPC_SURFACE.hqCallsBranch,
      calls: tier === 'hq' ? RPC_SURFACE.hqCallsBranch : RPC_SURFACE.branchCallsHq,
    },
    analytics: {
      dataset: aeDataset(env),
      bound: present('ANALYTICS'),
      readable_here: readable,  // false on branch deployments (D230); they share the dataset but only HQ reads
      written_here: [
        'One point per metered API request — path, method, role, status and tier — with the writing '
          + 'Worker\'s branch code, or hq, in the sixth blob. It is carried per row, not as an index '
          + '(D161).',
        ...(tier === 'hq'
          ? ['One point per HQ act against a branch — the branch-action mirror (D163).']
          : []),
      ],
      read_by: [...AE_READERS],
      not_from_here: [...NOT_FROM_ANALYTICS],
    },
    ai_gateway: {
      // Labels, not task ids: the ids are code, and the product's voice is Eadwyn's.
      routes: gatewayRoutes(),
      slug_set: advisorGatewaySlug(env) !== null,
      // D261 — was `carries_metadata: false`. What a gatewayed call now
      // carries, and which task classes carry it ON THIS WORKER: the gatewayed
      // ones when a slug is set, and none when it is not, because a call that
      // reaches Workers AI directly carries no gateway option at all.
      metadata: {
        keys: [...GATEWAY_METADATA_KEYS],
        carried_by: advisorGatewaySlug(env) !== null ? gatewayRoutes() : [],
      },
    },
    tail: { consumer: TAIL_CONSUMER },
    deploys: {
      workflows: DEPLOY_WORKFLOWS.map((w) => ({ ...w })),
      by_hand: DEPLOY_BY_HAND,
      branch_deployed_by: BRANCH_DEPLOYED_BY,
      branch_provisioned_by: BRANCH_PROVISIONED_BY,
      // D253: the push-to-main workflow's `branches` job redeploys every
      // provisioning or live branch after HQ, so a branch runs main's code
      // rather than the code it was provisioned with (task 356).
      branch_redeployed: true,
    },
    secret_writes: {
      screens: SECRET_WRITERS.map((s) => ({ ...s })),
      // The script a write would land on, or null when this Worker holds no
      // Cloudflare API token to write with. Never the token.
      target,
    },
  };

  if (tier === 'hq') {
    return {
      ...base,
      links: { hq: null, branches: branchLinks },
      // THE RULE, NOT A GUESS PER BRANCH. What a branch's resources are called
      // follows from its code; the registry carries the worker and database
      // names, and this carries the rest once, with <code> standing in.
      branch_naming: branchResourceNames('<code>'),
      access: { paths: [...CF_ACCESS_PATHS] },
      deploy_dispatch: { available: githubConfigured(env) },
    };
  }

  // THE BRANCH'S "CANNOT" LIST IS READ, NOT RECITED. S14 drew three refusals
  // as facts. Reaching another branch depends on a binding added by hand.
  // Reading Analytics Engine does not: a branch never reads the shared
  // dataset (D230), and the sentence still says whether the SQL API
  // credentials are present. Deploying stays refused whatever this Worker holds.
  const hqBound = present('HQ');
  return {
    ...base,
    // Structural, not read: the registry refuses a hostname that is not
    // `<code>.axal.vc`, and the boot assertion refuses an APP_URL on any other
    // host (D106), so a branch that answers at all answers here.
    hostname: branchResourceNames(code as string).hostname,
    links: {
      hq: { bound: hqBound, service: HQ_WORKER, entrypoint: RPC_SURFACE.branchCallsHq.class },
      branches: branchLinks,
    },
    access: null,
    deploy_dispatch: { available: false },
    cannot: [
      {
        what: 'Reach another branch',
        holds: branchLinks.length === 0,
        why: branchLinks.length === 0
          ? 'Its one service binding is to HQ. The generator never copies a services table into a '
            + 'branch\'s config (D207), and no BRANCH_ binding is present on this Worker now.'
          : `This Worker holds a binding to ${branchLinks.map((b) => b.code).join(', ')}, which a `
            + 'generated branch config never writes. It was added by hand.',
      },
      {
        what: 'Read Analytics Engine',
        holds: !readable,
        why: Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_AE_API_TOKEN)
          ? 'The SQL API credentials are set on this Worker. A branch still does not read the shared '
            + 'dataset: that read stays at HQ. It writes through its binding.'
          : 'Its SQL API credentials are not set here. A branch would not read the shared dataset '
            + 'even if they were. It writes through its binding and cannot read it back.',
      },
      {
        what: 'Deploy anything, itself included',
        holds: true,
        why: 'The one route that dispatches a deploy is HQ-only, whatever secrets this Worker holds '
          + '(D106).',
      },
    ],
  };
}
