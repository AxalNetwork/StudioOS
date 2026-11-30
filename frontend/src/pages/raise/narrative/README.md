# frontend/src/pages/raise/narrative — the Investor narrative tool

The founder's Investor narrative tool at `/raise/investor-narrative` (D906,
#2454), built to the owner's "Investor narrative" canvas:
`design/incoming/Investor Narrative Page.dc.html` and
`design/incoming/Investor Narrative · Boards.dc.html` (NAR1–NAR21).

| File | What it is |
|---|---|
| `narrativeAccess.js` | D9206: the narrative boundary-role set, shared with the shell without importing narrative derivations. |
| `NarrativeTool.jsx` | The tool's tab bar (`NarrativeTabBar`), drawn under the module page's header on Home, and its tab pages (`NarrativeTabPage`): Story, Positioning, Check and Versions with Compare. |
| `NarrativeAdmin.jsx` | D914 (#2698): an admin's reason gate and the NAR13 read-only banner, the notes thread, the founder's "Who read this narrative", and the NAR14a and NAR14b panels. D1463 (#3713): the gate is `../../../ui/ReasonGate.jsx` in grant mode (8 hours, 3–200 characters), under `AccessBanner`'s countdown; the founder's list shows each read's span and is on Home too. |
| `narrativeModel.js` | Pure: the addresses, the tabs, the words, and every derivation from the reads (the saved versions, one version's words and its consistency check, two versions side by side, the positioning rows; D909's tiles, Needs you, footer, based-on and Read by lines, and New version's "Creates v[n] for …" line). |
| `StoryTab.jsx` | Story (D910, NAR2): the sections rail, the writing surface, the audience note, Insert a figure (NAR3) and Save version, over D908's stores and PITCH's source registry. D1114 adds "Draft ▾" (Draft this section, Shorten, Plain words; #4046 renamed it from "Ask Eadwyn ▾"), AI off (NAR17b), out of tokens (NAR17c), bound figures inside the sentence, and `?insert=` from Home's From Mercury. |
| `StoryComponents.jsx` | NAR21: the bound-figure chip, the claim pills, the section dots, the source chips and the grade ramp, light and dark. |
| `storyModel.js` | Pure: Story's derivations (sections, bound figures against the registry, typed numbers as claims, the dots, the order, the save plan and its dialog). |
| `PositioningTab.jsx` | D911: the Positioning tab. NAR4's core positioning and "This version", NAR5's proposal lightbox (Accept or Discard, one at a time), and NAR18's moved notice. |
| `ObjectionsPanel.jsx` | D913 (#2697): NAR10's Objections panel beside Story's writing surface, read on its own from `GET /narrative/objections`, whose "Answer it" asks Eadwyn to draft the open section (`draft:narrative-objection`, writes nothing); and `ObjectionsCard`, Home's "Objections heard" from `parts.narrative.objections`. |
| `NarrativeCoach.jsx` | D1558 (#3805, deck v2 C10): beside Story, "Deck ready to send" (`GET /deck-ready`, free): each row opens the editor at its card with its Grid area selected; and "Coach against the deck", one run under `review:narrative-coach` whose findings each carry a proposal and, where it names a card, a link to it. Never a conversation; nothing written. A reader runs nothing. |
| `NarrativeOwnedHome.jsx` | D7103 (#7103, RA-14, RA-17): Home as the module's own page (D6049's `homes`): the state line, D909's tiles, Needs you and Objections heard, RA-17's Versions table, first use's set-up card, and Save version's dialog (`?save=version`), one write per press. |
| `narrativeHomeModel.js` | D7103: pure: Home's #5129 state, the header's Save version from the part's capability map, the dialog's reducer and body over `POST /narrative-versions`, the state line and the Versions rows. |
| `coachModel.js` | D1558: pure: the coach's words, the item's heading, the finding's link and the dropped line. |
| `ClaimsTab.jsx` | D912 (#2696): NAR6's Claims tab (State, Source and Section filters, "Needs you first", the 100% bar by best source with Not backed dashed, its legend and Table) and NAR7's drawer, a full sheet on a phone (NAR19c): candidates and Eadwyn's proposed links on lavender (NAR15c when none), and for a Mismatch both figures, "Use the record's figure" and "Keep mine, with a note". |
| `CheckTab.jsx` | D912: NAR8, the check against the deck and the metrics as "Check against" chooses, with Run the check and "Last checked"; it replaces D906's Check body and keeps "Nothing compared yet.". NAR9's Phrase the fix, per mismatch, wording with no number and the check's figures under it; "Accept into [section]" places it in Story (`?fix=`). |
| `claimsModel.js` | D912: pure: the filters, the bar's whole-percent shares, the claim and check lines, the fix's scope and parts, and Story's address for an accepted fix. |
| `ExportDialog.jsx` | D6070 (#6070, RAN22): "Take vN out" from Story: Copy text, a watermarked PDF (DOCX shown, not offered), the include checklist with Not recorded sections left out, a preview of exactly what goes out, the export log, and the blocked-clipboard fallback. A PDF is made only after the Worker's export log (`cloudflare-worker/src/routes/narrative_exports.ts`) records it; an admin copies the text only, recorded with their read reason first. |
| `exportModel.js` | D6070: pure: the export's heading (version, audience, date, revision), its blocks and text, bound figures as shown at export time, the checklist defaults, the states' words and the log lines. |
| `narrativePdf.js` | D6070: the PDF on jsPDF from `exportModel.js`'s blocks, every page watermarked with the version and the date. |
| `BuildDeckDialog.jsx` | D9104 (#9104, RAN24b): "Build a deck from v[n]", the confirm before the hand-off to Pitch deck studio, opened from Story's Share ▾ and the Versions table's Deck cell. It reads the deck outline only (`POST /api/decks/narrative/outline`, nothing runs or is charged) and the deck versions, and Continue opens `/raise/pitch/new?…&from=narrative`. |
| `buildDeckModel.js` | D9104: pure: the Deck cell, the Share items, the outline's answer as a state (a 403 or a 404 is refused, never "Coming later"), and the confirm's lines (outline, not current, price, Read by). |
| `PitchPositioningRedirect.jsx` | D911: `/raise/pitch/positioning`, now a redirect to the tab that keeps the query and hash and adds `?moved=positioning`. |

D909 (#2693) adds `NarrativeHome` to `NarrativeTool.jsx`: Home's tiles, Needs
you and footer. CycleRoute draws it as the module's part
(`CYCLE_DEFS.raise.parts`) from the module read's `parts.narrative`. The
Versions tab reads that part for each version's based-on line and Read by,
compares through D908's `GET /narrative/compare`, and offers Duplicate (behind
a dialog) and "Make vN the start of a new version" (`/new?start_from=version-N`).


## Where the tool lives

The tool is the Investor narrative module, not a page beside it. Home is
CycleRoute's module page (`../../cycles/CycleModulePage.jsx`), which already
draws the versions card, the versions table, From Mercury and Eadwyn's
"Phrase the fix". The tab words (`/story`, `/positioning`, `/check`,
`/versions`) arrive on the module's record route, `/raise/:slug/:id`, and
CycleRoute draws `NarrativeTabPage` for them instead of a record
(`isNarrativeTab`). A version's own page is still its number
(`/raise/investor-narrative/4`), and `/new` is still New version. No route is
added, so every cycle-route rule (`cyclePaths.js`, `cycle_spacing_d694`) holds.

## The rules for adding here

- **Every figure comes from a mounted read.** A read that fails says so where its
  figure would be; a value nobody recorded reads "Not recorded", never 0. No
  canvas sample (`[Northwind Labs]`, `[$18,400]`) ever reaches a page.
- **A figure is bound or a claim, never a bare number** (D910). A bound figure
  is drawn from PITCH's registry with its Source, date and grade; a typed
  number is a claim, "Founder's figure" until #2430 states it.
- **Every write opens a dialog that says what it changes.** Save version lists
  each section it saves and says when a section's words are the deck's.
- **A tile with no store is a dash with its reason, never 0** (D909). Claims
  backed waits for #2430. Objections answered counts the objections heard
  (D913), but which section answers each waits on the owner's call on #2697.
- **A board waits for its store.** Claims' states are D1264's store since D912, and the
  check reads the deck's cards; objections are read since D913. Each is a slot task
  on #2454 (D906 §6). Build a board in the PR that builds its
  read, add its derivation to `narrativeModel.js`, and test it in
  `frontend/test/narrative_tool_d906.test.mjs` or its own file.
- **The check is drawn in the Worker's own words.** The page states each figure's
  result as the consistency section sends it and re-derives nothing; the
  check's own fixes are #2447 and D906 part 1.
- **An admin reads, and changes nothing** (D914). `CycleRoute` wraps every
  narrative page in `NarrativeAdminGate` for an admin: a reason first, then the
  page read only, with no New version, Add, edit, fill or draft. The Worker
  refuses their writes (`admin_read_only`) and their reads without a reason
  (`read_reason_required`) on its own; the page only draws what it answers.


The D914 read-only flag also reaches D911's Positioning tab: admins read its core and version wording, with no edit, Adjust, proposal or decision controls. The corresponding draft and proposal routes use the narrative's read/write gate.
