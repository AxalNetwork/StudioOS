import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const HqAiAgentsComputePage = lazy(() => import('../pages/hq/aiAgents/HqAiAgentsComputePage.jsx'));

export default function hqAiAgentsComputeRoutes({ guard, hqOnly }) {
  return <Route path="/hq/ai-agents/operations/compute" element={guard(['admin'], hqOnly(<HqAiAgentsComputePage />))} />;
}
