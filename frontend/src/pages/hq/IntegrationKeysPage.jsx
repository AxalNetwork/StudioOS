import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import AdminBoardFrame from '../admin/AdminBoardFrame';
import { IntegrationKeysPanel } from '../admin/consoles/IntegrationKeysConsole';
import { GithubSyncPanel } from '../admin/consoles/GithubSyncConsole';
import RequestedToolsSection from './RequestedToolsSection';

/**
 * HQ · Integration keys — the Super Admin's own row (the owner's ruling,
 * 2026-10-20). The providers' OAuth keys and, below them, GitHub Sync: the
 * mirror's token and webhook secret, which are the same kind of thing (a
 * credential the Worker holds as a secret) and were the next tab over.
 *
 * Both used to be tabs of the Admin Console (`/admin`, the `integration-keys`
 * and `github` tabs), open to every admin, and items of the Platform strip.
 * The owner moved them here, Super Admin only: App.jsx wraps the route in
 * `hqOnly`, the Worker's reads take `requireSuperAdmin`, and the writes keep
 * D223's `requireSuperAdminWriteBar`. The old links redirect here
 * (`LegacyContractsRedirect`), `?tab=github` to `#github`.
 *
 * The rail is the board's frame, in the viewer's tier, named for the section
 * the address opens: H27 Integration keys, or H28 GitHub sync at `#github`.
 *
 * D9822 (#9822, PL-24 to PL-28): Requested tools, members' "Request a connector" submissions, sits below GitHub sync
 * at `#requested-tools`, so `#github` keeps its place. It makes its own read and draws its own states, so a failed or
 * refused read there never reaches the keys above.
 */
export default function IntegrationKeysPage() {
  const { hash } = useLocation();
  const github = hash === '#github';
  const requested = hash === '#requested-tools';
  // `#requested-tools` keeps the Integration keys board: the rail's registry (railOptions/superAdmin.js) names no other.
  const board = github ? 'GitHub sync' : 'Integration keys';
  const githubRef = useRef(null);
  const requestedRef = useRef(null);
  useEffect(() => {
    if (github) githubRef.current?.scrollIntoView?.({ block: 'start' });
    if (requested) requestedRef.current?.querySelector?.('#requested-tools')?.scrollIntoView?.({ block: 'start' });
  }, [github, requested]);

  return (
    <AdminBoardFrame
      workspace={board}
      note={`Eadwyn reads the ${board} section on this page. Nothing here changes until you act on it.`}
      data-testid="hq-integration-keys-page"
    >
      <div className="min-w-0 space-y-6">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-extrabold tracking-tight text-axal-ink dark:text-gray-100">
            <KeyRound size={18} aria-hidden="true" /> Integration keys
          </h1>
          <p className="mt-1 text-[13px] text-axal-muted dark:text-gray-400">
            The keys Axal holds for each provider, GitHub Sync&apos;s token, and the tools members asked for. Super Admin only.
          </p>
          <nav aria-label="On this page" className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px]" data-testid="hq-keys-on-this-page">
            <a href="#hq-keys-providers-anchor" className="inline-flex min-h-[44px] items-center font-semibold text-emerald-700 hover:underline dark:text-emerald-300 md:min-h-0">Provider keys</a>
            <a href="#github" className="inline-flex min-h-[44px] items-center font-semibold text-emerald-700 hover:underline dark:text-emerald-300 md:min-h-0">GitHub sync</a>
            <a href="#requested-tools" className="inline-flex min-h-[44px] items-center font-semibold text-emerald-700 hover:underline dark:text-emerald-300 md:min-h-0">Requested tools</a>
          </nav>
        </div>
        <section id="hq-keys-providers-anchor" aria-labelledby="hq-keys-providers" className="scroll-mt-4" data-testid="hq-integration-keys-section">
          <h2 id="hq-keys-providers" className="sr-only">Provider keys</h2>
          <IntegrationKeysPanel />
        </section>
        <section
          id="github"
          ref={githubRef}
          aria-labelledby="hq-keys-github"
          className="scroll-mt-4 border-t border-axal-hairline pt-6 dark:border-gray-800"
          data-testid="hq-github-sync-section"
        >
          <h2 id="hq-keys-github" className="mb-3 text-base font-bold text-axal-ink dark:text-gray-100">GitHub Sync</h2>
          <GithubSyncPanel />
        </section>
        <div ref={requestedRef}>
          <RequestedToolsSection />
        </div>
      </div>
    </AdminBoardFrame>
  );
}
