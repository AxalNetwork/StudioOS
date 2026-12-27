/**
 * The Intelligence page's words, and the ledger of what was kept. The page
 * follows board SITE-02 of the Public Site Platform canvas (D6980, built by
 * #7010, D7010); Research and Models keep the words of the first canvas,
 * `design/canvases/integrated/Eadwyn Intelligence Page.dc.html` (D678, #1552).
 *
 * Every sentence on those canvases is a claim about the product, and a claim
 * ships only if the code makes it true (brief, rule 3). `INTEL_CLAIMS` lists
 * each one they make, whether it shipped, and why: a kept claim names
 * the code that makes it true, a dropped one says what the code does instead.
 * `methodology_intelligence_d678.test.mjs` reads this ledger: a kept claim must
 * render and its evidence must still be in the file it names; a dropped one
 * must not appear on the page.
 *
 * The model table is not here. It is read from `GET /api/public/ai-models`,
 * the router's own table, and this file names no model.
 */

export const EADWYN_HERO = {
  eyebrow: 'Intelligence · Eadwyn',
  title: 'Eadwyn is the assistant inside StudioOS.',
  copy: 'Eadwyn drafts and summarises. You make the calls.',
};

/**
 * The worked example (SITE-02): three notes of an invented interview, and the
 * summary drawn from them. Each summary line sits beside the one note it comes
 * from, so no line can say what no note says; the board's two lines that did
 * ("[x] hours a day", "has not tried a tool") do not ship.
 *
 * The work shown is the `summarise_interview` task (`summariseTranscript` in
 * `services/interviewStructuring.ts`), which reads notes written as messages
 * as well as a call and drops a line that cites nothing. Keep and Edit stand
 * for the review of each suggestion (`founder/InterviewReview.jsx`).
 */
export const EADWYN_EXAMPLE = {
  title: 'An example: one interview, summarised',
  from: 'Three notes from Interview 4',
  heading: 'Summary of Interview 4',
  lines: [
    { note: 'Delivery notes arrive as paper and photos.', line: 'Delivery notes come in on paper and as photos.' },
    { note: 'Two people re-type them each morning.', line: 'Two people re-enter them every morning.' },
    { note: 'Errors show up at month-end billing.', line: 'Mistakes surface at month-end billing.' },
  ],
  limit: 'A made-up example. Eadwyn works only from the notes you give it and can be wrong. You decide what to keep.',
};

/**
 * The three research cards, with only the sentences that are true. D7178 (#7044, RCL01): the Companies card opens
 * `/research/companies`; a signed-out visitor goes through sign-in and comes back to it (`lib/pendingNext.js`).
 */
export const RESEARCH_CARDS = [
  { t: 'Markets', q: 'How big is it, and is it moving?', d: 'A stale figure shows its age instead of passing as current.' },
  { t: 'Companies', q: 'Who else is building this?', d: 'Competitor profiles, direct or adjacent, with the public sources behind them.',
    to: '/research/companies', go: 'Open Companies · sign in' },
  { t: 'Funds', q: 'Who writes this cheque?', d: 'Funds by thesis, stage, and cheque range, with the path in: warm, cold, or not yet assessed.' },
];

/**
 * Each claim the canvas makes. `evidence` is `[file, text the file holds]`;
 * `instead` is what the code does, for a claim that is not true of it.
 */
export const INTEL_CLAIMS = [
  // Hero
  { id: 'assistant', kept: true, text: 'Eadwyn is the assistant inside StudioOS.',
    evidence: ['cloudflare-worker/src/services/advisor/guardrails.ts', 'You are Eadwyn, the Axal StudioOS assistant.'] },
  { id: 'beta', kept: false, text: 'Beta 1.0',
    instead: 'No release of Eadwyn is named or versioned in the code, and nothing can withdraw a beta.' },
  { id: 'intro', kept: false,
    text: 'Eadwyn keeps every profile’s backlog in order, lets you choose the model behind each feature, and reads a research base of markets, companies, and funds.',
    instead: 'Two of its three parts are false; see "backlog" and "model-pick".' },

  // 01 · Backlog
  { id: 'backlog', kept: false, text: 'The next task, across every feature you use.',
    instead: 'Studio’s Eadwyn panel has Proposed, Pending and Completed buckets (AdvisorProgressWidget), but they hold Eadwyn’s interview questions from `GET /api/advisor/queue`, ranked by the state machine (focus page, Lab week, milestones, recent activity), not open work from every feature ranked oldest and most blocking first.' },
  { id: 'backlog-order', kept: false, text: 'The oldest and most blocking item rises first.',
    instead: 'The queue is ranked by `pickNext` in services/advisor/stateMachine.ts, not by age or blocking.' },

  // 02 · Models
  { id: 'model-pick', kept: false, text: 'Pick the model behind each feature page.',
    instead: 'The rail lets a member pick a model only on a page with a row in the Worker’s model list (`GET /api/ai/rail`, D764), and the rail is mounted by the workspace pages, not by every feature page (see "rail-everywhere").' },
  { id: 'rail-everywhere', kept: false, text: 'Every feature page has a side rail.',
    instead: 'The Worker AI rail is mounted by the workspace pages, not by every feature page.' },
  { id: 'rail-switch', kept: false, text: 'lets you switch to another for that page',
    instead: 'See "model-pick".' },
  { id: 'no-silent-swap', kept: false, text: 'Nothing swaps silently.',
    instead: 'The router falls back to a smaller sibling on a failure or a slow answer (`fallbackChain` in services/aiRouter.ts). Each run records it (`fallback_used`), but D678 could not show that every surface tells the member, so the claim is not proven.' },
  { id: 'safety-screen', kept: false, text: 'A safety screen (Llama Guard) runs before any answer is shown.',
    instead: 'Llama Guard screens the member’s message on the Eadwyn chat (`classifyInput` in routes/advisor.ts, ai.ts, eadwyn.ts). The feature pages’ AI runs (Validate’s fills, Research Ask, interview structuring) are not screened, and the screen reads the question, not the answer.' },
  { id: 'model-table', kept: true, text: 'Default model',
    evidence: ['cloudflare-worker/src/routes/public.ts', "publicRoutes.get('/ai-models'"] },

  // 03 · Language
  { id: 'language', kept: false, text: 'It answers in the way you speak.',
    instead: 'Nothing in Eadwyn’s prompts or routes adapts its wording to the member’s language, terms or level of detail.' },
  { id: 'read-aloud', kept: false, text: 'replies can be read back aloud',
    instead: 'The router has no text-to-speech model and the app no speech output. Voice notes are transcribed (`POST /api/advisor/transcribe`), but the sentence pairs that with read-back, so it goes.' },

  // 04 · Persona
  { id: 'persona', kept: false, text: 'It learns who you are from the work, not a form.',
    instead: 'The archetype card (`/studio/archetype`, D602, D619) reads Eadwyn’s conversational archetype and skills, but the section’s other claims (values from answers feeding values alignment, activity raising or lowering confidence, every part saying what would make it surer, a persona the member can correct) were not matched to code. An unproven claim does not ship.' },

  // 05 · Research
  { id: 'research-base', kept: true, text: 'Intelligence includes Research: a large database of markets, companies, and funds.',
    evidence: ['frontend/src/App.jsx', 'path="/research/funds"'] },
  { id: 'research-uses', kept: false, text: 'Use it to size a market, compare yourself with competitors, and find where to raise.',
    instead: 'Market sizing (TAM, SAM, SOM) lives on the project, not in Research.' },
  { id: 'research-dates', kept: false, text: 'Every figure carries its source and date.',
    instead: 'A fund directory row now prints its reported date or says it has none (`reportedOf` in pages/research/fundDirectoryRead.js, D7758), but a row’s other figures (HQ, focus, vintage) carry no date of their own.' },
  { id: 'research-rows', kept: false, text: 'Eadwyn cites the rows it read.',
    instead: 'Research Ask cites the member’s own documents; no code has Eadwyn cite research rows.' },
  { id: 'research-markets-data', kept: false, text: 'Sector and stage data with sources and run dates.',
    instead: 'Markets carry sources and run dates, but no stage dimension was found in them.' },
  { id: 'research-stale', kept: true, text: 'A stale figure shows its age instead of passing as current.',
    evidence: ['frontend/src/pages/research/MarketReading.jsx', 'stale at ${STALE_AT} days'] },
  { id: 'research-companies', kept: true, text: 'Competitor profiles, direct or adjacent, with the public sources behind them.',
    evidence: ['frontend/src/pages/research/CompanyAnalysis.jsx', '<option value="adjacent">Adjacent</option>'] },
  { id: 'research-pricing', kept: false, text: 'Compare positioning and pricing side by side.',
    instead: 'A competitor analysis has no pricing field.' },
  { id: 'research-funds', kept: true, text: 'Funds by thesis, stage, and cheque range, with the path in: warm, cold, or not yet assessed.',
    evidence: ['frontend/src/pages/research/FundsZone.jsx', 'const lo = usd(row.cheque_min_cents);'] },
  { id: 'research-ask', kept: true, text: 'Answers without a retrievable source are shown as unanswered, not guessed.',
    evidence: ['cloudflare-worker/src/routes/research.ts', "reason: 'no_source'"] },

  // 06 · Architecture
  { id: 'federated', kept: false, text: 'An open, federated model, grown by everyone who contributes.',
    instead: 'Every model runs on Cloudflare Workers AI (`provider` in the router’s table); nothing trains locally or merges updates.' },

  // The hero line and the example (SITE-02). D678's closing lines ("never acts for you", "always a human click")
  // are not on the redraw; they left with their section, not because they stopped being true.
  { id: 'drafts', kept: true, text: 'Eadwyn drafts and summarises. You make the calls.',
    evidence: ['cloudflare-worker/src/routes/ai.ts', 'nothing you write is sent, saved or shared by you.'] },
  { id: 'example-notes-only', kept: true, text: 'Eadwyn works only from the notes you give it and can be wrong.',
    evidence: ['cloudflare-worker/src/services/interviewStructuring.ts', 'Do not write a sentence the transcript does not support.'] },
  { id: 'example-you-decide', kept: true, text: 'You decide what to keep.',
    evidence: ['frontend/src/pages/founder/InterviewReview.jsx', 'onAccept, onDiscard'] },
  { id: 'beta-withdrawn', kept: false, text: 'the beta can be withdrawn',
    instead: 'See "beta".' },
];
