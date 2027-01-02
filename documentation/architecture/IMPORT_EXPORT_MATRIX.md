# Import and export matrix

Every way data leaves or enters StudioOS as a file, and what each one is. Decision: D10402 (#10402).

**Kinds**

- **Interchange:** a file meant to be opened in another tool and kept.
- **Report:** a file for reading. Its columns, caps and format may change.
- **Import:** a route that accepts uploaded rows.
- **Import template:** an empty file an import route expects.
- **Leaving-member export:** the member's own data, whole.
- **Rendering, calendar file, stored file:** not data exports (the "Not covered" section says why).

**Re-import:** "unsupported" means no import route accepts that file as it was downloaded. No export and import pair here is a supported round trip. The cap table proposals import (`POST /api/captable/record/:projectId/proposals/import`) takes JSON rows parsed in the browser, not the exported CSV.

**How this list is kept true.** `cloudflare-worker/test/import_export_matrix.test.ts` reads every route file and finds each handler that:

- sets `text/csv`, or
- sets an attachment disposition, or
- calls a CSV helper from `services/csv.ts` (`csvResponse`, `toCsv`, `toSafeCsv`, `csvRow`), or
- calls an exported function whose own body calls one, in `services/` or a `routes/_*.ts` helper, or
- is a `POST` or `PUT` whose path names an import.

The test fails when such a handler has no row here, or when a row names a file or handler that no longer exists. "Gate seen in the handler" and "Seen in the handler" (row caps, formula-safe cells) are read from the handler's own text. A gate in the router's middleware, or cell escaping inside a service, is not shown there. For example, `services/capTableExport.ts` escapes every cap table cell (D10628). Each exporter's header comment gives its full scope.

## What a member can take out (D10403)

The owner decided on 2026-12-15 (#10403, recorded in D10403): **export only.**

| Area | Answer | Where it stands |
| --- | --- | --- |
| Cap table | Supported interchange (CSV/XLSX) | The record and register exports below answer CSV. There is no XLSX yet. |
| Financials | Supported interchange (CSV/XLSX) | `export.csv` answers CSV under a `.csv` name; `export.xlsx` redirects there for one release (#10554, D10554). There is no XLSX yet. |
| Network | Supported interchange (CSV only) | The member's own contacts, LinkedIn imports included, by the owner's answer on #10555 (D10555). No XLSX. |
| Fund reporting, data room, research, events, account and AI usage, and every other export | Reports only | Columns, caps and format may change. |
| Re-import | Not promised | No export and import pair is a supported round trip (see Re-import above). |
| A member who leaves | A full export | `GET /api/settings/data-export`, below. Whether it is complete is #4675 and D9045's open questions. |

## Supported interchange

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/captable/record/:projectId/export.csv` | interchange | CSV | requireAuth | formula-safe cells | unsupported | `cloudflare-worker/src/routes/captable.ts` |
| `GET /api/captable/register/:projectId/export.csv` | interchange | CSV | requireAuth canWriteProject | — | unsupported | `cloudflare-worker/src/routes/captable.ts` |
| `GET /api/contacts/book/export.csv` | interchange | CSV | router middleware or a helper (see file) | formula-safe cells; refuses over 20,000 rows (in the service) | unsupported | `cloudflare-worker/src/routes/contact_imports.ts` |
| `GET /api/financials/:projectId/export.csv` | interchange | CSV | requireAuth | formula-safe cells | unsupported | `cloudflare-worker/src/routes/financials.ts` |

`GET /api/financials/:projectId/export.xlsx` answered CSV under an `.xlsx` name until D10554 (#10554). It now answers a 308 redirect to `export.csv`, carries no data, and is kept for one release.

## Previewed downloads of the interchange files

Not further exports: these answer the same bytes as the two CSV routes above, with a manifest beside them (D10628 part 2). The page shows `GET …/export/preview` first, which holds no file. The download answers one JSON body with both files, and refuses a preview that no longer matches the reader's access or the data. Kinds, units, counts, totals and known losses are in the manifest (version 1, `services/dataExport.ts`).

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/captable/register/:projectId/export/download` | previewed interchange | CSV and manifest | requireAuth, then the venture's read gate and the advisor's level | formula-safe cells | unsupported | `cloudflare-worker/src/routes/captable.ts` |
| `GET /api/financials/:projectId/export/download` | previewed interchange | CSV and manifest | requireAuth ensureCanView | formula-safe cells | unsupported | `cloudflare-worker/src/routes/financials.ts` |

Network is not in this list: its scoped export is #10555.

## The leaving member's export

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/settings/data-export` | leaving-member export | json | requireAuth | cap 500 | unsupported | `cloudflare-worker/src/routes/settings.ts` |

## Reports

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/admin/users/:user_id/conversations/advisor` | report | CSV | requireAdmin | cap 1 | unsupported | `cloudflare-worker/src/routes/admin.ts` |
| `POST /api/admin/users/:user_id/conversations/advisor/export` | report | CSV | requireAdmin | cap 5000 | unsupported | `cloudflare-worker/src/routes/admin.ts` |
| `GET /api/admin/ai-agents/audit.csv` | report | CSV | requireSuperAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_ai_agents.ts` |
| `POST /api/admin/insights/export` | report | CSV | requireAdmin | formula-safe cells | unsupported | `cloudflare-worker/src/routes/admin_insights_export.ts` |
| `GET /api/admin/licence-packages/:packageKey/versions/export.csv` | report | CSV | requireSuperAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_licence_packages.ts` |
| `GET /api/admin/licences/:uid/package-offers/export.csv` | report | CSV | requireSuperAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_package_offers.ts` |
| `GET /api/admin/partner-profiles/export` | report | CSV | requireAdmin | formula-safe cells | unsupported | `cloudflare-worker/src/routes/admin_partner_profiles.ts` |
| `GET /api/admin/payments/change-log.csv` | report | CSV | requireSuperAdmin | formula-safe cells | unsupported | `cloudflare-worker/src/routes/admin_payments.ts` |
| `GET /api/admin/program-grants/export.csv` | report | CSV | requireSuperAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_program_grants.ts` |
| `GET /api/admin/program-grants/licences/:uid/export.csv` | report | CSV | requireSuperAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_program_grants.ts` |
| `GET /api/admin/program-pricing/decisions.csv / /api/admin/licences/decisions.csv` | report | CSV | requireSuperAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_program_pricing.ts` |
| `POST /api/admin/programs/:key/export` | report | CSV | requireAdmin isSuperAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_programs.ts` |
| `GET /api/admin/promos/export.csv` | report | CSV | requireSuperAdmin | formula-safe cells | unsupported | `cloudflare-worker/src/routes/admin_promos.ts` |
| `POST /api/admin/publications/:id{[0-9]+}/render` | report | CSV | requireAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_publications.ts` |
| `GET /api/ai-budget/cost.csv` | report | CSV | requireAuth | — | unsupported | `cloudflare-worker/src/routes/ai_budget.ts` |
| `GET /api/captable/scenarios/:uid/export.csv` | report | CSV | requireAuth | formula-safe cells | unsupported | `cloudflare-worker/src/routes/captable.ts` |
| `GET /api/cycles/build/company-creation/filings/export` | report | CSV | router middleware or a helper (see file) | formula-safe cells | unsupported | `cloudflare-worker/src/routes/company_creation_handoffs.ts` |
| `GET /api/cycles/build/modules/:slug/export` | report | CSV | requireAuth | formula-safe cells | unsupported | `cloudflare-worker/src/routes/cycle_build.ts` |
| `GET /api/cycles/grow/modules/:slug/export` | report | CSV | requireAuth | — | unsupported | `cloudflare-worker/src/routes/cycle_grow.ts` |
| `GET /api/cycles/raise/use-of-funds/export.csv` | report | CSV | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/cycle_use_of_funds.ts` |
| `GET /api/data-room/:projectUid/activity.csv` | report | CSV | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/data_room.ts` |
| `GET /api/events/:id/export` | report | CSV | canManage | — | unsupported | `cloudflare-worker/src/routes/events.ts` |
| `GET /api/founder/validate/interviews/:projectId/export.csv` | report | CSV | canWrite | cap 5000 | unsupported | `cloudflare-worker/src/routes/founder_validate.ts` |
| `GET /api/founder/validate/pain-map/:projectId/export.csv` | report | CSV | canWrite | — | unsupported | `cloudflare-worker/src/routes/founder_validate.ts` |
| `GET /api/founder/validate/summary/:projectId/export.csv` | report | CSV | canReadDecision | — | unsupported | `cloudflare-worker/src/routes/founder_validate.ts` |
| `GET /api/founder/validate/competitors/:projectId/export.csv` | report | CSV | canReadBoard | — | unsupported | `cloudflare-worker/src/routes/founder_validate.ts` |
| `GET /api/founder/validate/signals/:projectId/export.csv` | report | CSV | canReadBoard | — | unsupported | `cloudflare-worker/src/routes/founder_validate.ts` |
| `GET /api/founder/validate/evidence/:projectId/export.csv` | report | CSV | canReadDecision | cap 5000 | unsupported | `cloudflare-worker/src/routes/founder_validate.ts` |
| `GET /api/fund-admin/lps/export` | report | CSV | requireFundAdminReader | — | unsupported | `cloudflare-worker/src/routes/fund_admin.ts` |
| `GET /api/fund-reporting/drafts/:uid/export` | report | CSV | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/fund_reporting.ts` |
| `GET /api/monitoring/analytics/audit/export.csv` | report | CSV | requireSuperAdmin | cap 10000 | unsupported | `cloudflare-worker/src/routes/monitoring_analytics.ts` |
| `POST /api/monitoring/analytics/export` | report | CSV | requireAdmin | — | unsupported | `cloudflare-worker/src/routes/monitoring_analytics.ts` |
| `POST /api/research/company-export` | report | CSV | requireAuth | cap 1000; formula-safe cells | unsupported | `cloudflare-worker/src/routes/research_company_export.ts` |
| `GET /api/research/market-data/export.csv` | report | CSV | requireAuth | — | unsupported | `cloudflare-worker/src/routes/research_market_data.ts` |
| `GET /api/research/observations/export.csv` | report | CSV | requireAuth | — | unsupported | `cloudflare-worker/src/routes/research_observations.ts` |
| `GET /api/research/partnership-prospects/export` | report | CSV | requireAuth | cap 1000, formula-safe cells | unsupported | `cloudflare-worker/src/routes/research_partnership_prospects.ts` |
| `GET /api/round-calls/:uid/export.csv` | report | CSV | requireCallMember | — | unsupported | `cloudflare-worker/src/routes/round_call_follow_through.ts` |
| `GET /api/runway-bridge/:projectId/packs/:eventId/:meetingOn/export.csv` | report | CSV | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/runway_bridge.ts` |

## Import templates

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/imports/angellist/template.csv` | import template | CSV | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/imports.ts` |
| `GET /api/imports/portfolio/template.csv` | import template | CSV | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/imports.ts` |

## Imports

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `POST /api/admin/licence-pricing/countries/import / /api/admin/licences/countries/import` | import | upload | requireSuperAdminWriteBar | — | — | `cloudflare-worker/src/routes/admin_licence_pricing.ts` |
| `POST /api/admin/market-observations/imports` | import | upload | requireSuperAdminWriteBar | — | — | `cloudflare-worker/src/routes/admin_market_observation_imports.ts` |
| `POST /api/captable/record/:projectId/proposals/import` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/captable.ts` |
| `POST /api/contacts/import/linkedin-csv` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/contact_imports.ts` |
| `POST /api/contacts/import/reviews/:uid/:decision` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/contact_imports.ts` |
| `POST /api/contacts/raise-prospects/import` | import | upload | requireRaiseUser | — | — | `cloudflare-worker/src/routes/contacts.ts` |
| `POST /api/cycles/raise/prospects/import` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/cycle_raise.ts` |
| `POST /api/decks/:id/images/import` | import | upload | requireAuth | — | — | `cloudflare-worker/src/routes/deck_images.ts` |
| `POST /api/decks/imports` | import | upload | requireAuth | — | — | `cloudflare-worker/src/routes/deck_imports.ts` |
| `POST /api/decks/templates/import` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/deck_layouts.ts` |
| `POST /api/founder/validate/interviews/:id/meetings/:refUid/import` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/founder_validate_meetings.ts` |
| `POST /api/grow/opportunities/import` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/grow_opportunities.ts` |
| `POST /api/grow/prospects/import` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/grow_prospects.ts` |
| `POST /api/metrics/:projectId/import-stripe` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/metrics.ts` |
| `POST /api/progress/metrics/:projectId/import-csv` | import | upload | requireAuth | — | — | `cloudflare-worker/src/routes/progress.ts` |
| `POST /api/progress/metrics/:projectId/import-stripe` | import | upload | requireAuth | — | — | `cloudflare-worker/src/routes/progress.ts` |
| `POST /api/refer-earn/submissions/import` | import | upload | requireAuth | — | — | `cloudflare-worker/src/routes/refer_earn.ts` |
| `POST /api/research/funds/sheet/import/preview` | import | upload | requireSuperAdmin | — | — | `cloudflare-worker/src/routes/research.ts` |
| `POST /api/revenue/projects/:projectId/entries/import` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/revenue.ts` |
| `POST /api/revenue/projects/:projectId/entries/import-stripe` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/revenue.ts` |
| `POST /api/revenue/projects/:projectId/entries/import-mercury` | import | upload | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/revenue.ts` |
| `POST /api/settings/profile/linkedin-import/preview` | import | upload | requireAuth | — | — | `cloudflare-worker/src/routes/settings.ts` |
| `POST /api/settings/profile/linkedin-import/apply` | import | upload | requireAuth | — | — | `cloudflare-worker/src/routes/settings.ts` |
| `POST /api/venture-scores/hq/indices/:source/import` | import | upload | requireSuperAdminWriteBar | — | — | `cloudflare-worker/src/routes/venture_score_models.ts` |

## Personal export

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/wellbeing/reflections/export` | personal export | json | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/wellbeing_reflections.ts` |

## Built in the browser (not guarded by the test)

These downloads are built from rows the page already loaded; no Worker route answers them, so the test cannot find them. They all go through `frontend/src/lib/csvExport.js` (`downloadCsv`, `exportView`). Its `downloadCsv` quotes cells by RFC 4180 but does not neutralise a leading `=`, `+`, `-` or `@`; only a page that calls `csvSafe` or `toSafeCsv` does. All are reports, and none can be re-imported.

| Page | File |
|---|---|
| Waterfall | `frontend/src/pages/WaterfallPage.jsx` |
| Builder activity | `frontend/src/pages/account/builder/ActivityPage.jsx` |
| Builder API usage | `frontend/src/pages/account/builder/ApiUsagePage.jsx` |
| Fund history | `frontend/src/pages/investor/FundHistoryPage.jsx` |
| Deal flow | `frontend/src/pages/investor/dealflow/DealFlow.jsx` |
| Deal closing | `frontend/src/pages/investor/deals/ClosingZone.jsx` |
| Deal commitments | `frontend/src/pages/investor/deals/CommitZone.jsx` |
| Portfolio | `frontend/src/pages/portfolio/PortfolioExport.jsx` |
| Capital relationships ("Export this view") | `frontend/src/pages/raise/caprel/CapRelExportMenu.jsx` |
| Research company directory | `frontend/src/pages/research/CompanyDirectoryZone.jsx`, `frontend/src/pages/research/companyDirectoryExport.js` |
| Research geographies | `frontend/src/pages/research/GeographiesZone.jsx` |
| Research market directory | `frontend/src/pages/research/MarketDirectoryZone.jsx` |
| Workspace zone actions | `frontend/src/workspaces/zoneActionBuilder.js` |

## Not covered

These answer a file, but the file is not a data export, so the matrix lists them without a scope statement.

- **Rendering:** a page or document drawn as PDF, DOCX, ODP, PPTX or HTML (decks, summaries, statements, invoices).
- **Calendar file:** an `.ics` invitation.
- **Stored file:** a file someone uploaded, or one the platform stored and now hands back (data room, due diligence, evidence, tax forms, signed documents).
- **Not an export:** a handler the test matches by its text that sends or deletes a file rather than exporting one.

### Rendering

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/admin/contracts/templates/store/:slug/export.docx` | rendering | file | requireAdmin | — | unsupported | `cloudflare-worker/src/routes/admin_contracts.ts` |
| `GET /api/cofounder/connections/:uid/nda.pdf` | rendering | pdf | requireAuth | — | unsupported | `cloudflare-worker/src/routes/cofounder.ts` |
| `GET /api/cycles/raise/use-of-funds/export.pdf` | rendering | file | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/cycle_use_of_funds.ts` |
| `GET /api/deals/:id/summary/pdf` | rendering | pdf | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/deal_summary.ts` |
| `POST /api/decks/:id/export/html` | rendering | html | requireAuth | — | unsupported | `cloudflare-worker/src/routes/deck_exports.ts` |
| `POST /api/decks/:id/export/odp` | rendering | file | requireAuth | — | unsupported | `cloudflare-worker/src/routes/deck_exports.ts` |
| `POST /api/decks/:id/export` | rendering | presentationml.presentation | requireAuth | — | unsupported | `cloudflare-worker/src/routes/deck_exports.ts` |
| `POST /api/decks/:id/export` | rendering | pdf | requireAuth | — | unsupported | `cloudflare-worker/src/routes/decks.ts` |
| `GET /api/fund-booklets/:uid/pdf` | rendering | pdf | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/fund_booklets.ts` |
| `GET /api/mercury/investor/proposals/:uid/statement.pdf` | rendering | pdf | requireAuth | — | unsupported | `cloudflare-worker/src/routes/mercury_investor.ts` |
| `GET /api/orders/:order_ref/invoice` | rendering | pdf | requireAuth | — | unsupported | `cloudflare-worker/src/routes/orders.ts` |
| `GET /api/round-calls/:uid/export.pdf` | rendering | pdf | requireCallMember | — | unsupported | `cloudflare-worker/src/routes/round_call_follow_through.ts` |

### Calendar files

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/calendar/events.ics` | calendar file | file | requireAuth | — | unsupported | `cloudflare-worker/src/routes/calendar.ts` |
| `GET /api/events/:id/ics` | calendar file | calendar | canViewEvent canReadJoinLink | — | unsupported | `cloudflare-worker/src/routes/events.ts` |
| `GET /api/public/events.ics` | calendar file | calendar | router middleware or a helper (see file) | cap 200 | unsupported | `cloudflare-worker/src/routes/events_public.ts` |
| `GET /api/public/events/:slug/ics` | calendar file | calendar | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/events_public.ts` |
| `GET /api/learning/webinars/:uid/calendar.ics` | calendar file | calendar | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/learning_webinars.ts` |
| `GET /api/wellbeing/group-sessions/:uid/calendar.ics / /api/wellbeing/group-reservations/:uid/calendar.ics / /api/wellbeing/experts/me/group-sessions/:uid/calendar.ics` | calendar file | calendar | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/wellbeing_group_sessions.ts` |

### Stored files

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `GET /api/admin/governance/documents/:uid/versions/:n/file` | stored file | file | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/admin_governance.ts` |
| `GET /api/agent-compute/artifacts/:uid` | stored file | json | requireAuth | — | unsupported | `cloudflare-worker/src/routes/agent_compute.ts` |
| `GET /api/company/:uid/documents/:docUid/file` | stored file | pdf | requireAuth | — | unsupported | `cloudflare-worker/src/routes/company_documents.ts` |
| `GET /api/dd/reports/download/:token` | stored file | pdf html | verifyAndConsumeToken | cap 1 | unsupported | `cloudflare-worker/src/routes/dd.ts` |
| `POST /api/dd/cases/:uid/documents/download` | stored file | file | requireDdReader | — | unsupported | `cloudflare-worker/src/routes/dd.ts` |
| `GET /api/dd/documents/dl/:token` | stored file | octet-stream | requireAuth | — | unsupported | `cloudflare-worker/src/routes/dd.ts` |
| `GET /api/legal/esign/sign/:token/document` | stored file | pdf | router middleware or a helper (see file) | — | unsupported | `cloudflare-worker/src/routes/esign.ts` |
| `GET /api/files/dl/:token` | stored file | octet-stream | verifyAndConsumeToken | — | unsupported | `cloudflare-worker/src/routes/files.ts` |
| `GET /api/funds/:id/lpa/download` | stored file | file | requireAuth | — | unsupported | `cloudflare-worker/src/routes/funds.ts` |
| `GET /api/legalcap/legal/docs/:dealId/:docId/text` | stored file | file | requireAuth, role and deal access | — | unsupported | `cloudflare-worker/src/routes/legalcap.ts` |
| `GET /api/influencer/:uid/tax-form/file / /api/admin/influencers/:uid/tax-form/file` | stored file | file | router middleware or a helper (see file) | cap 1 | unsupported | `cloudflare-worker/src/routes/influencer_payouts.ts` |
| `GET /api/mark-requests/:uid/evidence` | stored file | octet-stream | requireAuth canRequesterOrHqRead | — | unsupported | `cloudflare-worker/src/routes/mark_requests.ts` |
| `GET /api/market-intel-public/publications/download/:token` | stored file | file | verifyPublicationToken | — | unsupported | `cloudflare-worker/src/routes/market_intel_public.ts` |
| `GET /api/monitoring/analytics/download/:token` | stored file | octet-stream | verifyDownloadToken | — | unsupported | `cloudflare-worker/src/routes/monitoring_analytics.ts` |
| `GET /api/partner/formation/cases/:uid/evidence/:documentUid/file` | stored file | pdf | requireAuth, then the accepted partner's own case; refused while partner access is off | — | unsupported | `cloudflare-worker/src/routes/partner_formation_evidence.ts` |
| `GET /api/reporting/documents/:uid` | stored file | pdf | requireAuth canAccessProject | — | unsupported | `cloudflare-worker/src/routes/reporting_reports.ts` |
| `GET /api/research/projects/:uid/attachments/:attachmentUid` | stored file | file | requireAuth | — | unsupported | `cloudflare-worker/src/routes/research_project_attachments.ts` |
| `GET /api/trust/accreditation/admin/accreditation/:id/file / /api/kyc/admin/accreditation/:id/file` | stored file | file | requireAdmin | — | unsupported | `cloudflare-worker/src/routes/trust_accreditation.ts` |
| `GET /api/wellbeing/experts/credentials/files/:fileUid` | stored file | file | requireAuth requireAdmin | — | unsupported | `cloudflare-worker/src/routes/wellbeing_expert_review.ts` |

### Matched by text, not an export

| Route | Kind | Format | Gate seen in the handler | Seen in the handler | Re-import | File |
|---|---|---|---|---|---|---|
| `POST /api/mail/send` | not an export (matched by text) | file | router middleware or a helper (see file) | — | — | `cloudflare-worker/src/routes/mail_accounts.ts` |
| `POST /api/research/projects/:uid/attachments` | not an export (matched by text) | file | requireAuth | — | — | `cloudflare-worker/src/routes/research_project_attachments.ts` |
| `DELETE /api/research/projects/:uid/attachments/:attachmentUid` | not an export (matched by text) | file | requireAuth | — | — | `cloudflare-worker/src/routes/research_project_attachments.ts` |
| `POST /api/research/projects/:uid/interpretations/attachments/:attachmentUid/:n` | not an export (matched by text) | file | requireAuth | — | — | `cloudflare-worker/src/routes/research_project_findings.ts` |

