import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const HqAiAgentsPage = lazy(() => import('../pages/hq/aiAgents/HqAiAgentsPage'));

/**
 * `/hq/ai-agents/operations/workflow-runs[/:runUid]` — D4535 part 3 (#4535), HQ › AI agents › Operations › Workflow
 * runs: the skill workflow runs across every scope and one run as a timeline (canvas D4137-p5, SA25 to SA31). The
 * same page as the other HQ › AI agents addresses, which reads the address with `viewFor`. HQ only (Q1 A); the
 * Worker re-checks every read with `requireSuperAdmin`.
 */
export default function hqAiAgentsWorkflowRunsRoutes({ guard, hqOnly }) {
  return (
    <>
      <Route path="/hq/ai-agents/operations/workflow-runs" element={guard(['admin'], hqOnly(<HqAiAgentsPage />))} />
      <Route path="/hq/ai-agents/operations/workflow-runs/:runUid" element={guard(['admin'], hqOnly(<HqAiAgentsPage />))} />
    </>
  );
}
