import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

const MyResearch = lazy(() => import('../pages/research/MyResearch'));
const ResearchProject = lazy(() => import('../pages/research/ResearchProject'));

/**
 * D5157 (#5157) — My Research and the Research Project workspace. A new area,
 * so its routes live here (D528) rather than in `App.jsx`.
 *
 * THE GATE. Only the founder shell lists My Research (`shellConfig.js`), the
 * shell the Research v2 canvas draws, so the routes admit the founder and an
 * admin: a licence whose shell has no such zone would be shown another zone's
 * body (`route_role_zone_contract.test.mjs`). The Worker store itself is
 * owner-scoped for any signed-in member, so opening My Research to the other
 * licences is a shell change, not a store change. The research role is the
 * one `App.jsx` gives the other `/research/*` pages: an admin browses as a
 * founder.
 *
 * D7729 (#7729): the Study tab is one route with an optional `:section`, so
 * `/study` is the study home and each section (`study/sections/`) needs no
 * route line of its own.
 *
 * D9744 (#9744): the investor shell lists My Research too, so an investor is
 * admitted and browses in their own shell (`researchRole` stays `investor`).
 * Nothing an investor reads widens: every project route answers only the
 * caller's own rows (`checkProjectOwner`, `owner_user_id = ?`). The advisor and
 * partner shells have no such zone, so they stay refused. The role lists stay
 * literal: `route_role_zone_contract.test.mjs` reads them from this file.
 */
export default function researchProjectsRoutes({ guard, labRoles, effectiveRole }) {
  const researchRole = (!effectiveRole || effectiveRole === 'admin') ? 'founder' : effectiveRole;
  return (
    <>
      <Route path="/research/projects" element={guard(labRoles(['admin', 'founder', 'investor']), <MyResearch role={researchRole} />)} />
      <Route path="/research/projects/:uid" element={guard(labRoles(['admin', 'founder', 'investor']), <ResearchProject role={researchRole} tab="overview" />)} />
      <Route path="/research/projects/:uid/evidence" element={guard(labRoles(['admin', 'founder', 'investor']), <ResearchProject role={researchRole} tab="evidence" />)} />
      <Route path="/research/projects/:uid/findings" element={guard(labRoles(['admin', 'founder', 'investor']), <ResearchProject role={researchRole} tab="findings" />)} />
      <Route path="/research/projects/:uid/comparisons" element={guard(labRoles(['admin', 'founder', 'investor']), <ResearchProject role={researchRole} tab="comparisons" />)} />
      <Route path="/research/projects/:uid/brief" element={guard(labRoles(['admin', 'founder', 'investor']), <ResearchProject role={researchRole} tab="brief" />)} />
      <Route path="/research/projects/:uid/study/:section?" element={guard(labRoles(['admin', 'founder', 'investor']), <ResearchProject role={researchRole} tab="study" />)} />
    </>
  );
}
