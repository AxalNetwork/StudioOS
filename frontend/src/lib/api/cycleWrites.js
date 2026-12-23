/**
 * D661 (#1474) — the writes behind the cycle pages' Add and Edit forms
 * (`pages/cycles/forms.js`), for the stores that have no page of their own
 * yet. A factory over `request`, so `cycles.js` binds it to the app's helper
 * and `cycle_adapters_d661.test.ts` binds it to the real Worker routes.
 *
 * Grow's routes take the venture in the body (`project`), Validate's, Build's
 * and Raise's in the query, as each route reads it. Each path and method is spelled out for the
 * drift check.
 */
const seg = (v) => encodeURIComponent(String(v));
const q = (projectId) => new URLSearchParams({ project: String(projectId) }).toString();
// D695 decision 16: a cycle and a module slug reach the URL only in their own charset.
const CYCLE_KEY = /^(validate|build|raise|grow)$/;
const MODULE_SLUG = /^[a-z0-9][a-z0-9-]*$/;

export function makeCycleWrites(request) {
  return {
    // D695 decision 16: one read of a module's form choices for every cycle
    // (`routes/cycle_records.ts`). `query` follows `project`, so a search box
    // sends `{ q }` on the same path; the route hands it to the module's spec.
    formOptions: (cycle, projectId, slug, query = {}) => {
      if (!CYCLE_KEY.test(String(cycle)) || !MODULE_SLUG.test(String(slug))) return Promise.reject(new Error('That module has no form choices.'));
      const params = new URLSearchParams({ project: String(projectId) });
      for (const [key, value] of Object.entries(query || {})) if (key !== 'project' && value != null) params.append(key, String(value));
      return request(`/cycles/${cycle}/modules/${slug}/form-options?${params}`);
    },
    // D695 (#1656, PR 2b): Validate's Adds and Edits, through #1692's routes
    // (`routes/cycle_validate.ts`), the venture in the query.
    validate: {
      theme: (projectId, body) => request(`/cycles/validate/themes?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      themeUpdate: (projectId, id, body) => request(`/cycles/validate/themes/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      segment: (projectId, body) => request(`/cycles/validate/segments?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      segmentUpdate: (projectId, id, body) => request(`/cycles/validate/segments/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      competitor: (projectId, body) => request(`/cycles/validate/competitors?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      competitorUpdate: (projectId, id, body) => request(`/cycles/validate/competitors/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      signal: (projectId, body) => request(`/cycles/validate/demand-signals?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      signalUpdate: (projectId, id, body) => request(`/cycles/validate/demand-signals/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      hypothesis: (projectId, body) => request(`/cycles/validate/hypotheses?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      hypothesisUpdate: (projectId, id, body) => request(`/cycles/validate/hypotheses/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      // D6001 (#6001): Add a lead, an interview at stage `lead`, through the interview create route.
      lead: (projectId, body) => request(`/progress/discovery/${seg(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
    },
    // D695 (#1657, PR 2): Raise's Adds and Edits, through #1700's routes. The
    // venture goes in the query; the data room's routes take its uid in the
    // path, as `api.dataRoomUploadFile` and `dataRoomUpdateFile` call them.
    raise: {
      // D1146 (#3032): the model RD4 draws, from `scoring_model_versions`.
      pmfModel: (projectId) => request(`/cycles/raise/pmf/model?${q(projectId)}`),
      pmfHistory: (projectId, { limit, before } = {}) => request(`/cycles/raise/pmf/history?${new URLSearchParams({ project: String(projectId), ...(limit != null ? { limit: String(limit) } : {}), ...(before != null ? { before: String(before) } : {}) })}`),
      // #1652's caller sends no body, and Re-score sends `{ items, since }`.
      rescore: (projectId, body) => request(`/cycles/raise/readiness/rescore?${q(projectId)}`, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) }),
      narrativeVersion: (projectId, body) => request(`/cycles/raise/narrative-versions?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      narrativeVersionUpdate: (projectId, version, body) => request(`/cycles/raise/narrative-versions/${seg(version)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      deckLink: (projectId, body) => request(`/cycles/raise/deck-links?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      deckLinkUpdate: (projectId, id, body) => request(`/cycles/raise/deck-links/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      holder: (projectId, body) => request(`/cycles/raise/holders?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      holderUpdate: (projectId, id, body) => request(`/cycles/raise/holders/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      useOfFunds: (projectId, body) => request(`/cycles/raise/use-of-funds?${q(projectId)}`, { method: 'PUT', body: JSON.stringify(body) }),
      prospect: (projectId, body) => request(`/cycles/raise/prospects?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      prospectUpdate: (projectId, id, body) => request(`/cycles/raise/prospects/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      // D1192 (#3126): Import (50 rows a request) and a prospect's next step, through the one writer.
      prospectsImport: (projectId, rows) => request(`/cycles/raise/prospects/import?${q(projectId)}`, { method: 'POST', body: JSON.stringify({ rows }) }),
      prospectNextStep: (projectId, id, body) => request(`/cycles/raise/prospects/${seg(id)}/next-step?${q(projectId)}`, { method: 'PUT', body: JSON.stringify(body) }),
      upload: (projectUid, body) => request(`/data-room/${seg(projectUid)}/files`, { method: 'POST', body: JSON.stringify(body) }),
      fileUpdate: (projectUid, uid, body) => request(`/data-room/${seg(projectUid)}/files/${seg(uid)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      // D840 part 2 (#2347): the founder's own Mercury. A sync writes facts and
      // proposals; nothing reaches a module without Accept.
      mercurySync: (projectId) => request(`/cycles/raise/mercury/sync?${q(projectId)}`, { method: 'POST' }),
      acceptMercuryProposal: (projectId, id, body) => request(`/cycles/raise/mercury/proposals/${seg(id)}/accept?${q(projectId)}`, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) }),
      dismissMercuryProposal: (projectId, id) => request(`/cycles/raise/mercury/proposals/${seg(id)}/dismiss?${q(projectId)}`, { method: 'POST' }),
      deleteMercuryFact: (projectId, id) => request(`/cycles/raise/mercury/facts/${seg(id)}?${q(projectId)}`, { method: 'DELETE' }),
      // D1094 (#2959): the member's chosen Google files and calendar. A deck
      // version or a "last met" waits for Accept; a data-room copy is a fact.
      googleSync: (projectId) => request(`/cycles/raise/google/sync?${q(projectId)}`, { method: 'POST' }),
      acceptGoogleProposal: (projectId, id) => request(`/cycles/raise/google/proposals/${seg(id)}/accept?${q(projectId)}`, { method: 'POST' }),
      dismissGoogleProposal: (projectId, id) => request(`/cycles/raise/google/proposals/${seg(id)}/dismiss?${q(projectId)}`, { method: 'POST' }),
      deleteGoogleCopy: (projectId, id) => request(`/cycles/raise/google/facts/${seg(id)}?${q(projectId)}`, { method: 'DELETE' }),
    },
    grow: {
      // D4447 (#4447): campaign plans; these routes never send, post or spend.
      campaign: (projectId, body) => request('/cycles/grow/campaigns', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      campaignDetail: (projectId, uid) => request(`/cycles/grow/campaigns/${seg(uid)}?${q(projectId)}`),
      campaignCreatives: (projectId, uid) => request(`/cycles/grow/campaigns/${seg(uid)}/creatives?${q(projectId)}`),
      campaignCreative: (projectId, uid, placement, field, text) => request(`/cycles/grow/campaigns/${seg(uid)}/creatives/${seg(placement)}/${seg(field)}`, { method: 'PUT', body: JSON.stringify({ project: projectId, text }) }),
      campaignArchive: (projectId, uid) => request(`/cycles/grow/campaigns/${seg(uid)}`, { method: 'DELETE', body: JSON.stringify({ project: projectId }) }),
      campaignChannel: (projectId, uid, channelUid, body) => request(`/cycles/grow/campaigns/${seg(uid)}/channels/${seg(channelUid)}`, { method: 'PUT', body: JSON.stringify({ ...body, project: projectId }) }),
      campaignChannelRemove: (projectId, uid, channelUid) => request(`/cycles/grow/campaigns/${seg(uid)}/channels/${seg(channelUid)}`, { method: 'DELETE', body: JSON.stringify({ project: projectId }) }),
      campaignItem: (projectId, uid, body) => request(`/cycles/grow/campaigns/${seg(uid)}/items`, { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      campaignItemRemove: (projectId, uid, kind, itemUid) => request(`/cycles/grow/campaigns/${seg(uid)}/items/${seg(kind)}/${seg(itemUid)}`, { method: 'DELETE', body: JSON.stringify({ project: projectId }) }),
      campaigns: (projectId, filters = {}) => request(`/cycles/grow/campaigns?${new URLSearchParams({ ...filters, project: String(projectId) })}`),
      // D4485: monthly overview and an optional real ISO-week plan; mounted Worker read.
      distributionOverview: (projectId, { week } = {}) => request(`/cycles/grow/distribution/overview?${new URLSearchParams({ project: String(projectId), ...(week !== undefined ? { week } : {}) })}`),
      campaignUpdate: (projectId, uid, body) => request(`/cycles/grow/campaigns/${seg(uid)}`, { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      feedback: (projectId, body) => request('/cycles/grow/feedback', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      // D6865 part 2 (#6891, GR-24): Save as feedback from an Inbox reply. The reply's key links it, so the
      // reply carries "Saved as feedback"; a reply saved twice is a 409 naming the item it already is.
      feedbackFromReply: (projectId, replyKey, body) => request('/cycles/grow/feedback', { method: 'POST', body: JSON.stringify({ ...body, origin: 'inbox_reply', reply_key: replyKey, project: projectId }) }),
      channel: (projectId, body) => request('/cycles/grow/channels', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      channelSpend: (projectId, uid, month, body) => request(`/cycles/grow/channels/${seg(uid)}/spend/${seg(month)}`, { method: 'PUT', body: JSON.stringify({ ...body, project: projectId }) }),
      // D695 (#1657): Enter a KPI and Open a role, through #1697's routes.
      kpi: (projectId, body) => request('/cycles/grow/kpis', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      role: (projectId, body) => request('/cycles/grow/roles', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      partner: (projectId, body) => request('/cycles/grow/partners', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      // #3938 GR17, the founder's press: the venture's partners ranked against a need
      // (bge-m3, then the reranker). Rows `{ uid, position, line: null }`.
      partnerRank: (projectId, query) => request('/cycles/grow/partners/rank', { method: 'POST', body: JSON.stringify({ project: projectId, query }) }),
      partnerRevenue: (projectId, uid, month, body) => request(`/cycles/grow/partners/${seg(uid)}/revenue/${seg(month)}`, { method: 'PUT', body: JSON.stringify({ ...body, project: projectId }) }),
      market: (projectId, body) => request('/cycles/grow/markets', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      obligation: (projectId, body) => request('/cycles/grow/obligations', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      checklist: (projectId, key, done) => request(`/cycles/grow/checklist/${seg(key)}`, { method: 'PUT', body: JSON.stringify({ project: projectId, done: done === true }) }),
      // D6789 (#6789): mark a checklist item Not applicable (out of the score), or say it applies again.
      checklistNotApplicable: (projectId, key, na) => request(`/cycles/grow/checklist/${seg(key)}`, { method: 'PUT', body: JSON.stringify({ project: projectId, not_applicable: na === true }) }),
      // D1090 (#2955): Distribution's content calendar, typed by hand. A piece from Notion is edited in Notion.
      content: (projectId, body) => request('/cycles/grow/channels/content', { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      contentUpdate: (projectId, uid, body) => request(`/cycles/grow/channels/content/${seg(uid)}`, { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      contentDelete: (projectId, uid) => request(`/cycles/grow/channels/content/${seg(uid)}`, { method: 'DELETE', body: JSON.stringify({ project: projectId }) }),
      // Edits: a PATCH changes only the fields it is sent.
      // D6098 (#6098): rename one feedback theme, or merge it (`merge: true`); the roadmap items that answer it follow.
      feedbackTheme: (projectId, body) => request('/cycles/grow/feedback/themes', { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      // D6865 (#6865): one theme's weight and its Close the loop rows (a writer's read), and Mark told for several.
      feedbackWeight: (projectId, theme) => request(`/cycles/grow/feedback/weight?project=${encodeURIComponent(projectId)}&theme=${encodeURIComponent(theme)}`),
      feedbackTold: (projectId, uids, via) => request('/cycles/grow/feedback/told', { method: 'POST', body: JSON.stringify({ project: projectId, uids, via }) }),
      feedbackUpdate: (projectId, uid, body) => request(`/cycles/grow/feedback/${seg(uid)}`, { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      channelUpdate: (projectId, uid, body) => request(`/cycles/grow/channels/${seg(uid)}`, { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      partnerUpdate: (projectId, uid, body) => request(`/cycles/grow/partners/${seg(uid)}`, { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      marketUpdate: (projectId, uid, body) => request(`/cycles/grow/markets/${seg(uid)}`, { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      roleUpdate: (projectId, id, body) => request(`/cycles/grow/roles/${seg(id)}`, { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      obligationUpdate: (projectId, id, body) => request(`/cycles/grow/obligations/${seg(id)}`, { method: 'PATCH', body: JSON.stringify({ ...body, project: projectId }) }),
      // D840 part 3 (#2348): the founder's decision on a partner payment their Mercury proposed, and a team member deleting a Mercury figure.
      syncMercury: (projectId) => request('/cycles/grow/mercury/sync', { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      acceptMercuryPartner: (projectId, id, body = {}) => request(`/cycles/grow/mercury/partner-proposals/${seg(id)}/accept`, { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) }),
      dismissMercuryPartner: (projectId, id) => request(`/cycles/grow/mercury/partner-proposals/${seg(id)}/dismiss`, { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      deleteMercuryFact: (projectId, id) => request(`/cycles/grow/mercury/facts/${seg(id)}?${q(projectId)}`, { method: 'DELETE' }),
      // D5866 (#5866): the founder's own TikTok (D5863 sync and delete, D5864 the channel proposal). `kind` is
      // `account` (an audience snapshot) or `video` (a video's figures), as the Worker's delete reads it.
      syncTiktok: (projectId) => request('/cycles/grow/tiktok/sync', { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      deleteTiktokFact: (projectId, id, kind) => request(`/cycles/grow/tiktok/facts/${seg(id)}?${new URLSearchParams({ project: String(projectId), kind: kind === 'account' ? 'account' : 'video' })}`, { method: 'DELETE' }),
      acceptTiktokProposal: (projectId, id) => request(`/cycles/grow/tiktok/proposals/${seg(id)}/accept`, { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      dismissTiktokProposal: (projectId, id) => request(`/cycles/grow/tiktok/proposals/${seg(id)}/dismiss`, { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      // D5862 (#5862): the venture's linked Facebook Page (D5859 sync and delete, D5860 the channel proposal).
      syncFacebook: (projectId) => request('/cycles/grow/facebook/sync', { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      deleteFacebookFact: (projectId, id) => request(`/cycles/grow/facebook/facts/${seg(id)}?${q(projectId)}`, { method: 'DELETE' }),
      acceptFacebookProposal: (projectId, id) => request(`/cycles/grow/facebook/proposals/${seg(id)}/accept`, { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      dismissFacebookProposal: (projectId, id) => request(`/cycles/grow/facebook/proposals/${seg(id)}/dismiss`, { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      // D8817 (#8817): the founder's own X (D8815 sync and delete). `kind` is `audience` (the followers snapshot)
      // or `post` (a post's figures), as the Worker's delete reads it.
      syncX: (projectId) => request('/cycles/grow/x/sync', { method: 'POST', body: JSON.stringify({ project: projectId }) }),
      deleteXFact: (projectId, id, kind) => request(`/cycles/grow/x/facts/${seg(id)}?${new URLSearchParams({ project: String(projectId), kind: kind === 'audience' ? 'audience' : 'post' })}`, { method: 'DELETE' }),
    },
    // D696 (#1658): a record's own action, as `cyclesApi.recordAction` sends it; a
    // FormData body (Upload proof) goes as it is.
    recordAction: (cycle, projectId, slug, id, key, body = {}) => {
      if (!CYCLE_KEY.test(String(cycle)) || !MODULE_SLUG.test(String(slug))) return Promise.reject(new Error('That module has no records.'));
      return request(`/cycles/${cycle}/modules/${slug}/records/${seg(id)}/actions/${seg(key)}?${q(projectId)}`, {
        method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body),
      });
    },
    build: {
      // D695 (#1656, PR 3b): Build's canvas Adds and Edits, through #1695's routes (#1792).
      addFeature: (projectId, body) => request(`/cycles/build/features?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      addMustHave: (projectId, body) => request(`/cycles/build/must-haves?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      // D6031 (#6031): the MVP target date, from Prototype / MVP's summary line (null clears it).
      mvpTarget: (projectId, date) => request(`/cycles/build/project/target?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify({ mvp_target_date: date }) }),
      // D9101 (#9101, BD25): Company creation's Record IP assignment copies the caller's accepted Spin-Out application's IP answers.
      ipCopy: (projectId, applicationId) => request(`/cycles/build/project/ip-copy?${q(projectId)}`, { method: 'POST', body: JSON.stringify({ application_id: applicationId }) }),
      roadmapItem: (projectId, body) => request(`/cycles/build/roadmap?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      roadmapItemUpdate: (projectId, id, body) => request(`/cycles/build/roadmap/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      // #6041: remove an item added by mistake, with its dependency edges.
      roadmapItemDelete: (projectId, id) => request(`/cycles/build/roadmap/${seg(id)}?${q(projectId)}`, { method: 'DELETE' }),
      // The cap table's plan gate answers 402; the dialog shows it as its refusal (D651).
      founder: (projectId, body) => request(`/cycles/build/founders?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body), inlinePaywall: true }),
      founderUpdate: (projectId, id, body) => request(`/cycles/build/founders/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body), inlinePaywall: true }),
      // #6041: remove a founder added by mistake (only one with nothing attached; a 409 names what is).
      founderDelete: (projectId, id) => request(`/cycles/build/founders/${seg(id)}?${q(projectId)}`, { method: 'DELETE' }),
      risk: (projectId, body) => request(`/cycles/build/risks?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      formationStep: (projectId, body, idempotencyKey) => request(`/cycles/build/formation-steps?${q(projectId)}`, {
        method: 'POST', body: JSON.stringify(body), headers: { 'Idempotency-Key': idempotencyKey },
      }),
      formationStepUpdate: (projectId, id, body) => request(`/cycles/build/formation-steps/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      // #6041: remove the venture's own filing added by mistake, with its checklist and proof file.
      formationStepDelete: (projectId, id) => request(`/cycles/build/formation-steps/${seg(id)}?${q(projectId)}`, { method: 'DELETE' }),
      // A feature's must-have mark and due date (D662). The feature itself is
      // MVP scope's row: `mvpFeature` adds one, with the project in the path.
      feature: (projectId, id, body) => request(`/cycles/build/features/${seg(id)}?${q(projectId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
      mvpFeature: (projectId, body) => request(`/progress/mvp-scope/${seg(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      // D686 §5.3 (S18-B): a core system's connector. `{ integration_uid }`
      // for Bank, Accounting, Payroll and CRM, `{ provider_key }` for
      // Workspace, either null to unmap; `used_by` is free text.
      system: (projectId, kind, body) => request(`/cycles/build/systems/${seg(kind)}?${q(projectId)}`, { method: 'PUT', body: JSON.stringify(body) }),
      // Each kind's choices: the caller's own connections enabled for the
      // project's company whose category fits it.
      systemChoices: (projectId) => request(`/cycles/build/systems/choices?${q(projectId)}`),
      // D782 (#2114): the founder's decision on an architecture note GitHub proposed.
      acceptDesignProposal: (projectId, id) => request(`/cycles/build/solution-design/proposals/${seg(id)}/accept?${q(projectId)}`, { method: 'POST' }),
      // D1097 (#2962): dismiss an open Vercel health event; it stays dismissed until its evidence clears.
      dismissVercelHealthEvent: (projectId, id) => request(`/cycles/build/vercel/health-events/${seg(id)}?${q(projectId)}`, { method: 'DELETE' }),
      dismissDesignProposal: (projectId, id) => request(`/cycles/build/solution-design/proposals/${seg(id)}/dismiss?${q(projectId)}`, { method: 'POST' }),
      // D782 (#2115): the founder matches a GitHub login to a founder, and decides on the IP step GitHub proposed.
      matchGithubLogin: (projectId, body) => request(`/cycles/build/founding-team/github-logins?${q(projectId)}`, { method: 'POST', body: JSON.stringify(body) }),
      unmatchGithubLogin: (projectId, login) => request(`/cycles/build/founding-team/github-logins/${seg(login)}?${q(projectId)}`, { method: 'DELETE' }),
      acceptCompanyProposal: (projectId, id) => request(`/cycles/build/company-creation/proposals/${seg(id)}/accept?${q(projectId)}`, { method: 'POST' }),
      dismissCompanyProposal: (projectId, id) => request(`/cycles/build/company-creation/proposals/${seg(id)}/dismiss?${q(projectId)}`, { method: 'POST' }),
      // D8259 (#8259, BD28): "Not now" on a suggested filing; it stays hidden for this venture.
      dismissSuggestedFiling: (projectId, key) => request(`/cycles/build/company-creation/suggested-filings/${seg(key)}/dismiss?${q(projectId)}`, { method: 'POST' }),
      // D1099 (#2964): the founder's decision on the step Vercel's facts proposed. Nothing changes on Vercel.
      acceptVercelProposal: (projectId, id) => request(`/cycles/build/company-creation/vercel-proposals/${seg(id)}/accept?${q(projectId)}`, { method: 'POST' }),
      dismissVercelProposal: (projectId, id) => request(`/cycles/build/company-creation/vercel-proposals/${seg(id)}/dismiss?${q(projectId)}`, { method: 'POST' }),
    },
  };
}
