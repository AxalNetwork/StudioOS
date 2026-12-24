/**
 * D772 (#2098) PR 1 — every option on the investor's boards that runs a model.
 *
 * The input D764 PR 3 (#2089) reads to give each option the models that fit
 * its work (D720 §11, the owner's "keep the models that are best for the
 * concerned sections, modules and options"). One row per option:
 *
 *   page     the canvas board, by its names in
 *            `design/incoming/airail-every-page-data/canvas.json`
 *            ("Investor · <section>" or "Investor · <section> · <board>");
 *   key      `<verb>:<object>`, unique on its page;
 *   label    what the member sees on the control;
 *   kind     one of the canvas's fourteen task kinds, for the work this
 *            option does, which can differ from its board's own kind;
 *   handler  form, upload, draft, transcribe or none;
 *   source   where the control is: `file` (under `frontend/src/`) and `match`,
 *            the band's `surface` or the API call, which the parity test
 *            (`frontend/test/rail_options_investor_d772.test.mjs`) finds.
 *
 * An option that runs no model (a CRUD write, a client-side CSV export, the
 * Network's heuristic propositions) is not listed, and the rail lists none.
 * Boards with no row offer no such option today: Deals, Axal VC Fund, Overview, Distributions, Reporting, Network and its
 * three boards, Benchmarking and Markets.
 */
export const INVESTOR_RAIL_OPTIONS = Object.freeze([
  // Deals
  // D1243 (#3256): Pipeline's stale-deal notes retired with the Pipeline zone.
  // D1260 (#3283): Screening's memo is retired with the Lab scorer's scores it cited.
  { page: 'Investor · Deals · Commit', key: 'draft:ic-memo', label: 'Draft the memo', kind: 'reason', handler: 'draft',
    source: { file: 'pages/investor/deals/CommitZone.jsx', match: 'surface="deals/commit"' } },
  { page: 'Investor · Deals · Closing', key: 'draft:closing-cover-note', label: 'Draft the note', kind: 'write', handler: 'draft',
    source: { file: 'pages/investor/deals/ClosingZone.jsx', match: 'surface="deals/closing"' } },
  // D6866 part 4 (#6866): the closing workspace's three drafts; the Worker's runs are D5918.
  { page: 'Investor · Deals · Closing', key: 'closing:paper-summary', label: 'What is still unsigned', kind: 'write', handler: 'draft',
    source: { file: 'pages/investor/deals/ClosingWorkspace.jsx', match: 'surface="closing/paper-summary"' } },
  { page: 'Investor · Deals · Closing', key: 'closing:owner-due', label: 'Owner and due date', kind: 'write', handler: 'draft',
    source: { file: 'pages/investor/deals/ClosingWorkspace.jsx', match: 'surface="closing/owner-due"' } },
  { page: 'Investor · Deals · Closing', key: 'closing:condition-note', label: 'Evidence for a condition', kind: 'write', handler: 'draft',
    source: { file: 'pages/investor/deals/ClosingWorkspace.jsx', match: 'surface="closing/condition-note"' } },
  // Portfolio
  // D6212 (#6212): a note on what moved, from the quarter-end reads, on the Overview and on Performance.
  { page: 'Investor · Portfolio', key: 'draft:portfolio-read', label: 'Draft the note', kind: 'numbers', handler: 'draft',
    source: { file: 'pages/investor/InvestorPortfolioCanvas.jsx', match: 'surface="portfolio/overview"' } },
  { page: 'Investor · Portfolio · Performance', key: 'draft:performance-note', label: 'Draft the note', kind: 'numbers', handler: 'draft',
    source: { file: 'pages/investor/InvestorPortfolioPerformance.jsx', match: 'surface="portfolio/performance"' } },
  // D6888 (#6888): the statement sheet's covering-note proposal (D6217 PF-13a). Not a band: nothing is kept.
  { page: 'Investor · Portfolio', key: 'draft:statement-cover-note', label: 'Propose a covering note', kind: 'numbers', handler: 'draft',
    source: { file: 'pages/portfolio/StatementCoverNote.jsx', match: 'surface="portfolio/statement"' } },
  { page: 'Investor · Portfolio · Positions', key: 'draft:multiple-narrative', label: 'Draft the narrative', kind: 'numbers', handler: 'draft',
    source: { file: 'pages/investor/InvestorPortfolioPositions.jsx', match: 'surface="portfolio/positions"' } },
  { page: 'Investor · Portfolio · Updates', key: 'draft:updates-read', label: 'Draft the read', kind: 'synth', handler: 'draft',
    source: { file: 'pages/investor/InvestorPortfolioUpdates.jsx', match: 'surface="portfolio/updates"' } },
  { page: 'Investor · Portfolio · Value-add', key: 'draft:support-summary', label: 'Draft the summary', kind: 'write', handler: 'draft',
    source: { file: 'pages/investor/InvestorPortfolioValueAdd.jsx', match: 'surface="portfolio/value-add"' } },
  // Fund
  { page: 'Investor · Fund · Capital calls', key: 'draft:lp-reminder', label: 'Draft the reminder', kind: 'write', handler: 'draft',
    source: { file: 'pages/investor/InvestorFundCalls.jsx', match: 'surface="funds/calls"' } },
  // D6242 (#6242): one LP's summary on their record drawer, and a draft period's letter. A period's page,
  // `/funds/:id/reporting/:periodId`, answers the Fund board's key (lib/railPages.js), so its row is on that page.
  { page: 'Investor · Fund · LPs', key: 'draft:lp-summary', label: 'Summarise this LP', kind: 'numbers', handler: 'draft',
    source: { file: 'pages/investor/InvestorFundLPs.jsx', match: 'surface="funds/lps"' } },
  { page: 'Investor · Fund', key: 'draft:quarterly-letter', label: 'Draft the letter', kind: 'write', handler: 'draft',
    source: { file: 'pages/FundReportPeriodPage.jsx', match: 'surface="funds/reporting"' } },
  // Research
  { page: 'Investor · Research', key: 'ask:evidence', label: 'Find evidence', kind: 'research', handler: 'form',
    source: { file: 'pages/investor/InvestorResearchWorkspace.jsx', match: 'api.research.ask(' } },
  { page: 'Investor · Research · Ask', key: 'ask:question', label: 'Ask', kind: 'research', handler: 'form',
    source: { file: 'pages/research/AskZone.jsx', match: 'api.research.ask(' } },
  { page: 'Investor · Research · Ask', key: 'draft:session-brief', label: 'Draft the brief', kind: 'synth', handler: 'draft',
    source: { file: 'pages/research/AskZone.jsx', match: 'surface="research/ask"' } },
  { page: 'Investor · Research · Diligence', key: 'draft:thin-evidence', label: 'Draft', kind: 'reason', handler: 'draft',
    source: { file: 'pages/research/DiligenceRoom.jsx', match: 'surface="research/diligence"' } },
  { page: 'Investor · Research · Library', key: 'upload:document', label: 'Add to library', kind: 'search', handler: 'upload',
    source: { file: 'pages/research/LibraryZone.jsx', match: 'api.research.upload(' } },
  { page: 'Investor · Research · Library', key: 'reindex:document', label: 'Re-index', kind: 'search', handler: 'upload',
    source: { file: 'pages/research/LibraryZone.jsx', match: 'api.research.reindex(' } },
  { page: 'Investor · Research · Library', key: 'draft:index-gaps', label: 'Draft the gaps', kind: 'synth', handler: 'draft',
    source: { file: 'pages/research/LibraryZone.jsx', match: 'surface="research/library"' } },
]);

/** The handlers a row may name (D771 and D772, S1 2026-10-19). */
export const RAIL_OPTION_HANDLERS = Object.freeze(['form', 'upload', 'draft', 'transcribe', 'none']);

/**
 * Every file an investor board renders that could hold a model-running
 * control. The parity test reads each for `<ZoneDraft surface=…>` bands,
 * a draft card that keeps nothing (`data-draft-surface=…`, D6888) and
 * `api.research.ask|upload|reindex(` calls; each one found must be a row.
 */
export const INVESTOR_BOARD_FILES = Object.freeze([
  'workspaces/investor/InvestorDealsRoutes.jsx',
  'pages/investor/deals/ScreeningZone.jsx',
  'pages/investor/deals/CommitZone.jsx', 'pages/investor/deals/ClosingZone.jsx', 'pages/investor/deals/ClosingWorkspace.jsx',
  'pages/investor/InvestorPortfolioCanvas.jsx', 'pages/investor/InvestorPortfolioPositions.jsx',
  'pages/portfolio/StatementCoverNote.jsx',
  'pages/PortfolioPerformancePage.jsx', 'pages/investor/InvestorPortfolioPerformance.jsx', 'pages/investor/InvestorPortfolioUpdates.jsx',
  'pages/investor/InvestorPortfolioValueAdd.jsx', 'pages/SpinoutLabLpWorkspacePage.jsx',
  'pages/investor/InvestorFundLanding.jsx', 'pages/investor/InvestorFundLPs.jsx',
  'pages/investor/InvestorFundCalls.jsx', 'pages/investor/InvestorFundAccounting.jsx',
  'pages/investor/InvestorFundReporting.jsx', 'pages/FundReportPeriodPage.jsx', 'pages/investor/InvestorNetworkWorkspace.jsx',
  'pages/investor/InvestorResearchWorkspace.jsx', 'pages/research/AskZone.jsx',
  'pages/research/DiligenceZone.jsx', 'pages/research/DiligenceRoom.jsx', 'pages/research/DiligenceFile.jsx',
  'pages/research/BenchmarkingZone.jsx', 'pages/research/BenchmarkDetail.jsx',
  'pages/research/MarketDirectoryZone.jsx', 'pages/research/MarketReading.jsx', 'pages/research/MarketSectorProfile.jsx',
  'pages/research/LibraryZone.jsx',
]);

// D1420 (#3864): Ask-panel chips that run a model on POST /api/ai/rail/run but
// are not rail actions (the AIRail holds only model choice and consumption,
// the owner, 2026-10-31), so they stay out of the rail-option list and its
// wiring tests. `scripts/build-rail-matrix.mjs` lists each one with its kind's
// models, so `GET /api/ai/rail?page=` offers it with its own pick. S1 draws
// the chip in the Ask panel (#3706).
export const INVESTOR_ASK_CHIPS = [
  // D1420 (#3864): Eadwyn proposes layout changes as cards in the Ask panel; nothing changes until Accept.
  { page: 'Investor · Home', route: '/studio', key: 'studio:layout', label: 'Arrange my Studio for this stage', kind: 'plan', handler: 'form' },
];
