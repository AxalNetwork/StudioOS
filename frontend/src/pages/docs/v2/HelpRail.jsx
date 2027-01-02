/**
 * D7514 (#7514): the shared rail on the Help Center, in the viewer's own profile, for a signed-in member only. It is
 * `ui/WorkerRail.jsx` as every other page mounts it; the Help controls and their proposals are on the page itself
 * (`HelpEadwyn.jsx`). `/help` is a public route, drawn outside the shell that gives other pages their page key, so this
 * mounts the same provider around it. Each mount names its role literally, as `ArticleAuthorPage.jsx` does.
 */
import { readHqView, shellRoleFor } from '../../../lib/shellRole';
import { RailFrame } from '../../../ui';
import { RailPageProvider } from '../../../ui/railCrumbs';
import WorkerRail from '../../../ui/WorkerRail';

const NOTE = 'Eadwyn answers from the guides and drafts support tickets when you ask. You send.';
const READS = 'Reads your Help search. Answers and drafts wait under it.';

function HelpRail({ role }) {
  switch (role) {
    case 'investor': return <WorkerRail workspace="Help" role="investor" note={NOTE} reads={READS} data-testid="help-rail" />;
    case 'advisor': return <WorkerRail workspace="Help" role="advisor" note={NOTE} reads={READS} data-testid="help-rail" />;
    case 'partner': return <WorkerRail workspace="Help" role="partner" note={NOTE} reads={READS} data-testid="help-rail" />;
    case 'super_admin': return <WorkerRail workspace="Help" role="super_admin" note={NOTE} reads={READS} data-testid="help-rail" />;
    case 'admin':
    case 'branch_admin': return <WorkerRail workspace="Help" role="admin" note={NOTE} reads={READS} data-testid="help-rail" />;
    default: return <WorkerRail workspace="Help" role="founder" note={NOTE} reads={READS} data-testid="help-rail" />;
  }
}

/** Help for a signed-in member: the page and its rail, with Help's page key around both. */
export default function HelpWithRail({ user, children }) {
  const role = shellRoleFor(user?.role, user, readHqView());
  return (
    <RailPageProvider role={role}>
      {/* The rail lists no proposals on a page outside its canvas, so its "Nothing from Eadwyn on this page yet" would be
          untrue while one waits under the search. It is not shown; `READS` says where they wait. */}
      <RailFrame rail={<HelpRail role={role} />} className="[&_[data-testid=text-worker-rail-empty]]:hidden" data-testid="help-frame">{children}</RailFrame>
    </RailPageProvider>
  );
}
