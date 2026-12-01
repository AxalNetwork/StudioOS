import { makeZoneActions } from './zoneActionBuilder';

/**
 * The partner profile's ten Delivery and Offers zones, and what each of their
 * canvas actions actually does. `zoneActionBuilder.js` states the three
 * outcomes and the rules they follow; this file is the partner's answers.
 *
 * THE PARAGRAPH THAT STOOD HERE SAID `/network` AND `/research` WERE ABSENT,
 * and both are below. It read: "its three zones render `NetworkPage`, whose
 * bodies are three further shared components … Threading a partner-only row
 * through four files that four licences render is the shared-surface pass, not
 * this one." That was true when it was written and the shared-surface pass
 * happened; the rows landed and the paragraph did not move, so this file opened
 * by denying its own contents. A note kept past the state it describes reads as
 * current, which is the same defect as a stale `unbuilt:` reason.
 *
 * AND THE ONE THAT WAS STILL ABSENT IS HERE TOO. That paragraph read:
 * "`network/organizations` renders as a stated gap rather than as a list …
 * a header row over a page that is entirely that statement would add nothing to
 * it." True of the page it described, and the page changed: migration 224 put a
 * company name on every book contact and 226 said what that company is to the
 * firm, so the zone has its own body — the `pn3` empty state with the roll-up's
 * intended shape under it. All twenty-two zones with a canvas ops row are now
 * in this table.
 *
 * WHAT THE TEN DELIVERY AND OFFERS ZONES LOOK LIKE. Ten of thirty run. Every zone can
 * export what it is showing, because migrations 208 and 209 gave these zones
 * real stores — this is the first profile in the pass where the exports are the
 * rule rather than the exception. The writes are the gaps, and they are gaps for
 * a reason worth reading in each zone's own docblock: `opened_at` and
 * `signed_off_at` are the CLIENT'S to set, so "Chase unopened" would be the firm
 * writing a metric about itself; there is no cadence store, so "Draft all" has
 * nothing to schedule; consent is recorded per proof, so "Ask for consent" needs
 * a founder-side surface that does not exist.
 */

export const PARTNER_ZONE_ACTIONS = {
  // ── Delivery ─────────────────────────────────────────────────────────────
  'delivery/board': [
    { label: 'Bulk status update', unbuilt: 'status moves one engagement at a time, from its own row' },
    { label: 'Saved views', unbuilt: 'filters reset between visits; no saved view is stored' },
    { label: 'Export', kind: 'export' },
  ],
  'delivery/deliverables': [
    { label: 'Chase unopened', unbuilt: 'nothing here sends mail, and an unopened deliverable means “we do not know”' },
    { label: 'Version history', unbuilt: 'only the current version number is stored, so there is no history to open' },
    { label: 'Export', kind: 'export' },
  ],
  'delivery/capacity': [
    { label: 'Reallocate', unbuilt: 'seats are granted and revoked on the engagement, not moved from here' },
    { label: 'Seat register', unbuilt: 'the seats below are the register; there is no second view of it' },
    { label: 'Export', kind: 'export' },
  ],
  'delivery/status-reports': [
    // D1424 (#3700, PH14s): the zone's one live first step. It focuses the
    // page's own Composer, where Ask fills Done and Next from the engagement
    // record at no charge (D1329). Not on the Pages canvas's `ops:`; added by
    // the profiles canvas and owner answer B.
    { label: 'New report', kind: 'handler', handler: 'newReport', primary: true },
    { label: 'Draft all', unbuilt: 'no cadence is stored, so there is no set of reports to draft' },
    { label: 'Cadence rules', unbuilt: 'report cadence is not a stored record' },
    { label: 'Export', kind: 'export' },
  ],
  'delivery/health': [
    { label: 'Change order', unbuilt: 'change orders are not a stored record' },
    { label: 'Renewal watch', unbuilt: 'no renewal date is stored to watch' },
    { label: 'Export', kind: 'export' },
  ],

  // ── Offers ───────────────────────────────────────────────────────────────
  // `New service` WAS PROSE AND THE REASON WAS TRUE OF THE OLD PAGE. It read
  // "services are added from the catalogue's own form below", which was accurate
  // when the body was a card grid with a `New offering` button sitting above it.
  // The artboard's composition has no such button — the ops row IS the header —
  // so the op opens the form the page already owns. `kind: 'handler'`, D67.
  //
  // `Pricing history` STAYS PROSE, and the reason is unchanged by migration 227:
  // the column it added is a MODEL, not a series. `service_offerings` holds one
  // price and overwrites it on edit, so there is no earlier figure to show and
  // no table that ever held one.
  'offers/catalog': [
    { label: 'New service', kind: 'handler', handler: 'newService', primary: true },
    { label: 'Pricing history', unbuilt: 'only the current price is stored and an edit overwrites it, so there is no earlier figure to open' },
    { label: 'Export', kind: 'export' },
  ],
  // BOTH WRITES RUN NOW, AND THE SECOND ONE COULD NOT BEFORE. `New perk` was
  // 'perks are added from the form below' — true, and the same shape `New
  // service` had before it became a handler onto the form it was describing.
  // `Extend` was 'an expiry is edited on the perk itself, not extended in bulk'
  // and that was not a preference: there was no expiry on a perk to edit at
  // all. Migration 228 put one there, so extending is a real edit to a real
  // column and the header op opens the set it applies to.
  'offers/perk-deals': [
    { label: 'New perk', kind: 'handler', handler: 'newPerk', primary: true },
    { label: 'Extend', kind: 'handler', handler: 'extend' },
    { label: 'Export', kind: 'export' },
  ],
  'offers/visibility': [
    { label: 'Adjust placements', unbuilt: 'placement is not a stored setting' },
    { label: 'Attribution rules', unbuilt: 'attribution is counted from engagements, never configured' },
    { label: 'Export', kind: 'export' },
  ],
  // THE FIRST REASON HERE DESCRIBED A PAGE THAT NO LONGER EXISTS, and it is
  // worth recording rather than just replacing. It read: "consent is given by
  // the founder, and no founder-side surface exists to ask from here." The
  // surface is `/attest/partner/:token`, mounted in `App.jsx`, and
  // `POST /proof/:id/consent-request` issues the credential for it — the ask
  // has been real since migration 209 and only this row still said otherwise.
  //
  // The SECOND is still exact. Nothing in this product publishes a proof page:
  // `is_published` is computed for the firm's own reading, and there is no
  // public route that renders it, so there is nothing to preview.
  // D4844 (#4844): NOT THE PRIMARY ANY MORE. Proof's one primary is `+ Add
  // proof` in the zone's heading (OF-03 draws it alone in amber); asking for
  // consent is about a result that already exists, so it is a secondary op.
  'offers/proof': [
    { label: 'Ask for consent', kind: 'handler', handler: 'askConsent' },
    { label: 'Preview public page', unbuilt: 'no public proof page is published yet, so there is nothing to preview' },
    { label: 'Export', kind: 'export' },
  ],
  // THE SECOND REASON HERE WAS WRONG ABOUT ITS OWN STORE. It read "a pass
  // reason is not a stored field on a fit rule" — and `partner_fit_rules
  // .statement` is exactly that field. The form labels it "The sentence a pass
  // quotes" and the zone's docblock calls it the field that matters, so the op
  // composes the sentences the firm already wrote rather than generating any.
  //
  // The FIRST is still exact, and for a reason a header control cannot get
  // around: which rule an edit means is the first thing the edit needs, and
  // there is nowhere in a row of buttons to say it. Editing stays on the row.
  'offers/audience-fit': [
    { label: 'Edit fit rules', unbuilt: 'every rule is edited on its own row — which rule you mean is the first thing an edit needs, and a header control cannot say it', hover: 'Every rule is edited on its own row — a header control cannot say which rule you mean.' },
    { label: 'Pass reasons', kind: 'handler', handler: 'passReasons' },
    { label: 'Export', kind: 'export' },
  ],

  // ── Pipeline ─────────────────────────────────────────────────────────────
  // THE PARAGRAPH THAT USED TO STAND HERE WAS WRONG, and it is worth saying how
  // rather than just deleting it. It read: "`/pipeline` — `Pages · Partner
  // Pipeline` specifies NO zone-header actions … Adding actions to those five
  // zones would mean inventing them", and it was believed for long enough that
  // five zones shipped with no header row at all.
  //
  // The canvas specifies seven. It always has. `design/canvases/integrated/
  // Pages · Partner Pipeline.dc.html` carries every one as `class="vm"`, and
  // the newer export in `design/incoming/` is byte-identical on that point. The
  // canvas is simply in a different shape from the others — no `PAGES` array,
  // no `route:'…'`, no `ops:[…]` — and `canvasOps` in
  // `frontend/test/profile_zone_actions.test.mjs` could only read the first
  // shape. A guard that could not parse a file reported the file as empty, and
  // this docblock repeated the guard back as if it were a fact about design.
  // The reader now understands both shapes, so these five rows are held to the
  // artboard exactly like every other zone's.
  //
  // Three of the seven run today; all three are exports, and every one of these
  // zones already loads the rows an export would write. The other four each
  // need a store that does not exist, named per entry.
  'pipeline/leads': [
    // THE REASON HERE WAS TRUE WHEN IT WAS WRITTEN AND IS NOT TRUE NOW, and it
    // is worth keeping both halves of what it said. The note read: "scoring a
    // lead against what this firm can do needs a weight per capability and a
    // capability register to hang it on. Neither is stored: a lead's fit is
    // judged by the person reading it." The `unbuilt` string a reader of this
    // table actually saw was "no capability register is stored, and no weight
    // against one, so there is nothing to edit".
    //
    // The register was built for a different zone. `partner_fit_rules` (209,
    // plus 229's `signal`) is exactly it — what this firm takes, what it passes
    // on, and the budget below which it does not bid — and `service_offerings`
    // is what it sells. `/offers/fit-rules` answered `enforcement: 'none'` while
    // nothing read them. `/pipeline/leads` now does, the response says
    // `score_and_rank` (#4696), and every receipt on a lead names its rule.
    //
    // So this op LINKS rather than opening an editor of its own. The rules are
    // edited where they are written and read everywhere they apply; a second
    // form here would be a second place to change one number, and the first
    // time the two disagreed nobody would know which the score used.
    { label: 'Edit capability rules', to: '/offers/audience-fit', linkNote: 'The rules a lead is scored against are your fit rules — edited on Offers · Audience fit, and read here.' },
  ],
  'pipeline/proposals': [
    // `opened_at` is the CLIENT'S column to set and no surface lets them, so
    // "unopened" here means "we do not know" — the reading
    // `delivery/deliverables` already documents. Nothing in this product sends
    // mail either, so a bulk nudge has neither a trigger nor a set to act on.
    { label: 'Bulk: nudge unopened', unbuilt: 'nothing here sends mail, and an unopened proposal means “we do not know” rather than “they ignored it”' },
    { label: 'Export win/loss CSV', kind: 'export' },
  ],
  'pipeline/negotiations': [
    // The canvas draws each lane as "n / 5". That 5 is the canvas's own sample
    // figure, and adopting it would be inventing this firm's limit and then
    // policing the board with it — the same call `delivery/capacity` makes
    // about the hardcoded 40 it refuses to treat as a cap.
    { label: 'WIP limit: 5 per stage', unbuilt: 'no per-stage limit is stored, and the canvas’s 5 is its own sample rather than this firm’s' },
  ],
  'pipeline/retainers': [
    { label: 'Export MRR schedule', kind: 'export' },
  ],
  'pipeline/analytics': [
    { label: 'Export chart', kind: 'export' },
    // `research_benchmarks` (216/217) is owner-scoped and exists precisely to
    // hold a figure WITH the source and sample the reader entered. Writing this
    // firm's own win rate into it would put an unsourced number in a register
    // built to refuse them.
    { label: 'Save benchmark', unbuilt: 'the benchmark register stores a figure with the source and sample you entered, and this page has neither to give it' },
  ],

  // ── Network ──────────────────────────────────────────────────────────────
  // ── Network ──────────────────────────────────────────────────────────────
  // BOTH REASONS HERE WERE TRUE OF `partner_relationships` AND ARE NOT TRUE OF
  // WHAT THIS ZONE READS. They said "no owner field is stored on a
  // relationship" and "no interaction log is stored", and that table is a
  // partner-to-partner edge carrying `relationship_type` and a hand-set
  // `strength_score` — neither an owner nor a date. Migration 224 gives the
  // firm's BOOK its own table with `firm_owner_user_id` and a dated
  // `partner_book_interactions`, which is what the `pn1` artboard's `Firm owner`
  // and `Last interaction` columns are. The reasons went with the gaps.
  //
  // `kind: 'handler'` FOR BOTH, because neither is a destination: assigning an
  // owner and logging a touch act on state this page owns, and both open its
  // own board. D67.
  'network/relationships': [
    { label: 'Assign owner', kind: 'handler', handler: 'assignOwner' },
    { label: 'Log interaction', kind: 'handler', handler: 'logInteraction' },
    { label: 'Export', kind: 'export' },
  ],
  // `New introduction` STAYS PROSE AND THE REASON IS SHARPER THAN IT WAS. It
  // read "introductions arrive as propositions; none is composed here", which
  // named the flow rather than the obstacle. The obstacle: a proposition is an
  // edge between two `users` rows, and the firm's book (migration 224) holds
  // people who mostly have no account here — so there is nothing to compose one
  // FROM, and `POST /propositions` exists nowhere to compose it WITH.
  //
  // `Consent log` IS NOW A HANDLER, and the reason it was prose turned out to be
  // a claim about the response rather than the store: "consent is recorded per
  // introduction, not as a log". The consents ARE the log — one row per side,
  // each with its own `responded_at` — and the only missing piece was returning
  // the counterpart's. Gathering what is already recorded into one chronological
  // view invents nothing, which is why it can be built.
  'network/introductions': [
    { label: 'New introduction', unbuilt: 'a proposition is an edge between two accounts and the firm’s book holds people who mostly have none, so there is nothing here to compose one from — and no write path that would accept it', hover: 'The book holds people with no recorded edge between them, so there is nothing to compose from.' },
    { label: 'Consent log', kind: 'handler', handler: 'consentLog' },
    { label: 'Export', kind: 'export' },
  ],

  // `Build records` IS A HANDLER AND IT DOES NOT BUILD A RECORD, which needs
  // saying plainly. There is no organization table and this op does not make
  // one — that absence is the subject of the whole page. What it opens is the
  // board where the firm says what each company IS to it, the single
  // organization fact migration 226 gave the book a place for, written across
  // every contact at that company. Naming it `Build records` is the canvas's
  // word for the act, and the act is real; the record is still per contact,
  // which the zone's empty state states in its own first sentence.
  //
  // `Import` STAYS PROSE. Nothing in this product ingests a contact list: there
  // is no upload, no CSV parser and no route that would accept one, and the
  // book's only writer is the form on `/network/relationships`. An op that
  // opened a file picker onto nothing would be the dead control this table
  // exists to refuse.
  'network/organizations': [
    { label: 'Build records', kind: 'handler', handler: 'buildRecords' },
    { label: 'Import', unbuilt: 'nothing here ingests a contact list — there is no upload, no parser and no route that would take one, and the book is filled a contact at a time from its own form', hover: 'Nothing here ingests a contact list; the book is filled one contact at a time from its own form.' },
    { label: 'Export', kind: 'export' },
  ],

  // ── Research ─────────────────────────────────────────────────────────────
  // TWO OPS THAT WERE `unbuilt:` AND ARE NOW THE PAGE'S OWN. `New session` said
  // "the question box below starts one" — true of the box and not of the op: a
  // box that always appends to the same thread cannot start a second one, and
  // migration 221 is what made a second one a thing that exists. `Saved
  // answers` said no answer is saved; one bit on `research_ask_answers` and the
  // ops row now keeps them.
  //
  // BOTH ARE `kind: 'handler'` RATHER THAN `to:`, because neither is a
  // destination: starting a session and switching the view to the kept ones
  // both act on state this page owns. D67.
  'research/ask': [
    { label: 'New session', kind: 'handler', handler: 'newSession' },
    { label: 'Saved answers', kind: 'handler', handler: 'savedAnswers' },
    { label: 'Export', kind: 'export' },
  ],
  // Excluded as "a card, not a body" until now, and it is a body — see the
  // note on the advisor table's copy of this zone. `Attach to proposal` states
  // the missing EDGE rather than denying that proposals exist: this row is
  // about a brief, where `research/markets` below is about a signal, and both
  // fail for the want of a link rather than the want of a proposal.
  'research/client-prep': [
    // `New brief` STAYS PROSE, AND THE REASON IS SHARPER THAN IT WAS. It read
    // "a brief exists when a founder opens their record to you; nothing here
    // asks for one" — still true of the BRIEF, and migration 222 did not change
    // it: what the firm can now write is a ROW of its own inside a brief that
    // already exists, which is a different act and has its own form on the page.
    // A control called `New brief` that added a row would name the wrong thing.
    { label: 'New brief', unbuilt: 'a brief exists because a founder opened their record to you, and nothing here can ask for one — what the firm can add is a row inside a brief it already holds, which the form below takes', hover: 'A brief exists because a founder opened their record to the firm; nothing here can ask for one.' },
    // LIVE, AND IT WAS NEVER THE PROPOSAL THAT WAS MISSING. The note said
    // "nothing links a brief to a proposal record"; `quotes` (migration 034) is
    // live and `api.myQuotes()` reads it, so what was missing was the EDGE, and
    // migration 222's `research_attachments` is it. D67.
    { label: 'Attach to proposal', kind: 'handler', handler: 'attachToProposal' },
    { label: 'Export', kind: 'export' },
  ],
  // `Re-run stale` IS THE PAGE'S OWN NOW (D593). It was prose reading
  // "sector counts are a supplied baseline; nothing re-runs one from here",
  // which stopped being the whole story when the directory's readings card got
  // the record form back: it opens that form on the first reading past ninety
  // days, or the first service line never read, and records nothing itself.
  // (The unmounted `MarketZone` body, deleted by D6285, supplied a handler for
  // it that this table never named.)
  // `Attach to proposal` STAYS PROSE: a reading attaches from its own page,
  // and nothing on this one carries a reading or a sector onto a proposal.
  // D7171 part 2 (#7171, canvas D7036 RMD-01/RMD-08): the Markets header is
  // the directory canvas's. Export view is the active tab's scoped export (D7172:
  // the label and click beside its count, `view.scoped`); New market research is drawn and disabled:
  // a research project opens for the founder licence only. Re-run stale (D593)
  // stays; Attach to proposal and Export are replaced.
  'research/geographies': [
    { label: 'Export', kind: 'export' },
  ],
  'research/markets': [
    { label: 'Re-run stale', kind: 'handler', handler: 'reRunStale' },
    { label: 'Export view', kind: 'export' },
    { label: 'New market research', unbuilt: 'research projects open for the founder licence only; this licence has none to start' },
  ],
  // BOTH OPS ARE THE PAGE'S OWN NOW. `Add document` said "the add-document form
  // below takes a file or a link" — true of the form and not of the op, which
  // is what a reader looking at the ops row reaches for; it opens the file
  // picker on that same form rather than being a second uploader. `Re-index`
  // said "indexing runs on upload; there is no re-run control", which was the
  // gap this artboard's whole composition turns on: its Thornfield row is a
  // document the firm added and never indexed, so it answers nothing in Ask and
  // there was no way to act on it from the page reporting it. There is now —
  // `POST /api/research/documents/:uid/reindex`, over the same `embed_entity`
  // job the upload path enqueues. D67.
  'research/library': [
    { label: 'Add document', kind: 'handler', handler: 'addDocument' },
    { label: 'Re-index', kind: 'handler', handler: 'reindex' },
    { label: 'Export', kind: 'export' },
  ],
};

export const partnerZoneActions = makeZoneActions(PARTNER_ZONE_ACTIONS, 'partner');
