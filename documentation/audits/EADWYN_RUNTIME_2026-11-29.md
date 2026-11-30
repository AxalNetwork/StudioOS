# Eadwyn runtime verification — 2026-11-29 (#9291)

A snapshot, not a spec (see this folder's README). It runs the **Required verification matrix** from the supplemental audit on #9271 (comment 7239344299, §10) against `main` at `d47ab3e59b` (2026-11-29 11:41 UTC). Every case is marked one of three ways:

- **Observed** — seen in a running app with a real account. **No case is observed in this pass.** No isolated test venture or real-role accounts exist yet: #8688 provides them, and it is open (`state:review`). The deployed version was not reached either.
- **Fixture-tested** — a test on `main` drives the case on synthetic data and passed in this run. Real SQLite with every migration for the Worker; a mounted or rendered component for the frontend. The test is named, so the evidence can be re-run.
- **Blocked** — neither of the above is possible today. The reason, and what unblocks it, is given.

Synthetic data only. No personal data is in this file, and no screenshot was taken.

## The run

All on `main` at `d47ab3e59b`, in this session, with `node --test`:

- **Frontend, 20 files: 159 tests, 159 pass, 0 fail.**
  - Composer and commands: `eadwyn_composer_intent_9275`, `eadwyn_commands_9276`, `eadwyn_composer_d652`, `eadwyn_composer_foot`.
  - Conversations and history: `eadwyn_space_client_9277`, `eadwyn_history_honesty_9288`, `eadwyn_paging_client_9290`, `eadwyn_chat_naming`, `eadwyn_orientation`.
  - Panel: `eadwyn_panel_a11y_9289`, `eadwyn_panel_actions_9284`, `eadwyn_markdown_9286`, `eadwyn_tickets_d606`, `studio_phone_d701`.
  - Interview and tasks: `advisor_answer_space_9285`, `advisor_history_4679`, `community_tasks_api_d545`.
  - Other: `icp_v2_6007`, `icp_complete_6003`, `role_previews_8730`.
- **Worker, 16 files: 204 tests, 204 pass, 0 fail.**
  - Eadwyn: `eadwyn_space_d9277`, `eadwyn_turn_lifecycle_d9290`, `eadwyn_conversations_d701`, `eadwyn_tickets_d606`, `eadwyn_tools_d854`, `eadwyn_connectors_d652`, `eadwyn_push_preview_d652`.
  - Advisor: `advisor_answer_space_9285`, `advisor_history_4679`, `advisor_company_scope`.
  - Tasks and agents: `community_tasks_d545`, `team_agents_d1496`, `scope_goals_tasks_d1529`.
  - Other: `icp_v2_6007`, `ticket_creation_recovery`, `role_previews_8730`.

Since #9271's audit (at `01e7e4b2fd`), seven of its follow-ups have merged, so many rows below are now covered by their own tests:

- #9275, command and answer separation;
- #9276, the command registry;
- #9277, conversation scope;
- #9284, panel actions;
- #9285, the interview space;
- #9288, history honesty;
- #9289, panel accessibility;
- #9290, the turn lifecycle.

Still open:

- #9278, the picker and native-form receipt (blocked);
- #9281 (`state:review`), #9282 and #9283 (both blocked), Team rooms;
- #9287, the Send label and draft (`state:review`).

## 1. Composer intent

| Case | Status | Evidence |
| --- | --- | --- |
| Active question | Fixture-tested | `eadwyn_composer_intent_9275` › "an active question and the owner…": the answer goes to the interview |
| No question | Fixture-tested | `eadwyn_composer_intent_9275` › "handleSend hands every intent to the component" |
| Pending evidence | Fixture-tested | `eadwyn_composer_intent_9275` › "pending evidence and /x: no call, pendingEvidence kept" |
| Explanation | Fixture-tested | `eadwyn_composer_intent_9275` › "explain churn opens the tutor as today" |
| Known legacy verb | Fixture-tested | `eadwyn_composer_intent_9275` › "/find investors goes to toolAuto as today, and so do the other six prefixes" |
| Valid command | Fixture-tested | `eadwyn_commands_9276` › "the owner's example resolves to Create customer segment…", "/segment, the spaced form and upper case reach the same entry" |
| Incomplete or unknown command | Fixture-tested | `eadwyn_commands_9276` › "a typo answers suggestions, not unknown"; `eadwyn_composer_intent_9275` › "pending evidence and /x: no call" |
| Literal slash | Fixture-tested | `eadwyn_composer_intent_9275` › "prose with a slash is an answer, and with pending evidence it is filed as that evidence" |
| Command text never changes an interview field | Fixture-tested | The same file: a command makes no answer call, and `pendingEvidence` is kept |

## 2. ICP action

The owner's example ("create a segment") resolves to the native form's entry. Opening that form in the chat, with its receipt, is #9278, and #9278 is blocked.

| Case | Status | Evidence or reason |
| --- | --- | --- |
| Command selection | Fixture-tested | `eadwyn_commands_9276` › "the owner's example resolves to Create customer segment on Ideal customer profile's segment form"; "a typed path resolves only to a listed entry, never to an address of its own" |
| Same target, schema and writer as the native form | Fixture-tested | `eadwyn_commands_9276` › "an action's required inputs are its form's required fields"; "parity: every module and form has its entry" |
| Native create | Fixture-tested | `icp_v2_6007` (Worker) › firmographics and disqualifiers parsed and kept; the primary ICP rules; the segment record |
| Plain-language lookup | Fixture-tested | `eadwyn_commands_9276` › "search ranks an exact alias above a near one and caps the list" |
| Missing required field | Blocked | The in-chat form and its validation are #9278. The native form's own required fields are fixture-tested above |
| Cancel | Blocked | #9278 (the in-chat form) |
| Successful save, with a record link | Blocked | #9278 (the native-form receipt in the thread) |
| Duplicate click | Blocked | #9278. The Send label and keeping the draft until the server answers are #9287 (`state:review`) |
| Timeout and retry | Blocked | #9278 for the form. The per-page chat's retry is fixture-tested under §9 |

## 3. Space isolation

| Case | Status | Evidence |
| --- | --- | --- |
| Company space | Fixture-tested | `eadwyn_space_d9277` › "the company conversation reads every project of the company it may…" |
| Project A | Fixture-tested | `eadwyn_space_d9277` › "…the project one reads only its own"; `advisor_answer_space_9285` (Worker) › "a founder with two projects answers in the older one, and the write lands there" |
| Sibling project B | Fixture-tested | `eadwyn_space_d9277` › "project → sibling project: a send proposed in one project cannot target its sibling, even one the member may write"; "the same question in two projects with different synthetic evidence reads only its own" |
| A user in both | Fixture-tested | `eadwyn_space_d9277` › "company → project: each list holds only its own space" |
| Switch with a draft | Fixture-tested | `eadwyn_space_d9277` › "switching the active company leaves a project thread where it started" |
| Async completion after a switch | Fixture-tested | `eadwyn_space_d9277` › "a pending action checks the space IT recorded, not the conversation's"; "a pending action confirmed after access to its project is lost sends nothing" |
| Access lost mid-turn | Fixture-tested | `eadwyn_space_d9277` › "a member removed between a draft and its Send…"; `eadwyn_turn_lifecycle_d9290` › "D9277 holds on a replay: a member who left the space gets space_access_lost"; `advisor_answer_space_9285` › "access lost between question and answer writes nothing" |
| Company space asks for a project | Fixture-tested | `advisor_answer_space_9285` (both) › "a company space asks Choose project and writes nothing until one is chosen" |
| Source, audience and destination shown per case | Fixture-tested | `eadwyn_space_client_9277` › "the composer header prints the conversation's space" |

## 4. Team access

Team rooms do not exist on `main`: #9281 is in review, and #9282 and #9283 are blocked on it. The room-level cases cannot run. Membership and agents, which rooms will reuse, are fixture-tested.

| Case | Status | Evidence or reason |
| --- | --- | --- |
| Human member and nonmember | Fixture-tested | `team_agents_d1496` › "the gates: stranger 403, member refused every write, advisor refused…"; `scope_goals_tasks_d1529` › "the gates: a stranger 403, a member reads and cannot write…" |
| New and removed member | Fixture-tested (space level) | `eadwyn_space_d9277` › "a company space is lost when the member leaves it or it is archived, and another member never had it" |
| Listed, unavailable and removed agent | Fixture-tested (agent level) | `team_agents_d1496` › "the registry: role_taken until removed… remove withdraws open proposals"; "the cap… pauses it with cap" |
| Private versus team thread | Blocked | No team thread exists: #9281 |
| Room and history visibility matrix | Blocked | #9281, plus the owner's open questions there (one room or several, earlier history for new members, retention) |
| Actor attribution, assignment and run readiness in a room | Blocked | #9283 (room agents). An agent's assignment outside rooms is fixture-tested in `scope_goals_tasks_d1529` › "tasks: an agent only within its works_in and may_propose and only while live" |

## 5. History

| Case | Status | Evidence or reason |
| --- | --- | --- |
| Existing profiling and general conversations | Fixture-tested | `eadwyn_conversations_d701` › "caller only: both stores, newest first"; "with no active profiling row, the newest of any state is listed"; "20 newest rail rows, merged… with the profiling row, which is never pushed out" |
| Migrated labels (pre-space rows) | Fixture-tested | `eadwyn_space_d9277` › "migration: a row with a company becomes company scope, a row with neither stays without one"; "a conversation from before spaces with no company is its owner's" |
| Renamed or deleted author | Blocked | No fixture renames or deletes a message's author. It needs one, or an observed account (#8688) |
| Refresh and resume | Fixture-tested | `eadwyn_history_honesty_9288` › "4. one stored tool envelope draws the same live and after a reload"; `eadwyn_turn_lifecycle_d9290` › replay cases |
| Unreadable is not empty | Fixture-tested | `eadwyn_history_honesty_9288` › 1–3; `eadwyn_conversations_d701` › "each half is read on its own, and a half that cannot be read is named" |
| No implicit sharing | Fixture-tested | `eadwyn_conversations_d701` › "caller only"; `eadwyn_space_d9277` › "another member never had it" |
| Stable thread links and long threads | Fixture-tested | `eadwyn_turn_lifecycle_d9290` › "a 500-message thread loads in pages with before=, every message once"; `eadwyn_paging_client_9290` |
| Phone receipts | Fixture-tested | `eadwyn_history_honesty_9288` › "5. the phone transcript shows the receipt, compactly" |

## 6. Tasks and tickets

| Case | Status | Evidence |
| --- | --- | --- |
| Community suggestion | Fixture-tested | `community_tasks_d545` › "my suggestions show each review state, with the reason on a decline only"; `eadwyn_tickets_d606` › "an approved suggestion carries the credits its grant paid; pending and declined carry none" |
| Scoped task assignment | Fixture-tested | `scope_goals_tasks_d1529` › "tasks: … a person only on the team; a company task about its own project"; "a person assignee moves the status and nothing else" |
| Agent proposal | Fixture-tested | `team_agents_d1496` › "a sponsor runs their CFO: one proposal with agent_id under the sponsor…"; "a module outside works_in and an option outside may_propose are refused" |
| Personal ticket | Fixture-tested | `studio_phone_d701` › "17. My tickets…", "18. the ticket card: no default type, Medium first…"; `ticket_creation_recovery` |
| Authorized reference | Fixture-tested | `eadwyn_panel_actions_9284` › "assignWorkHref: null with no path, a path naming no company, or no company…" |
| Reward and visibility | Fixture-tested | `eadwyn_tickets_d606` › "a rule the table lacks is null, never zero…"; `community_tasks_d545` › audience and Super Admin visibility |

## 7. Surfaces

| Case | Status | Evidence or reason |
| --- | --- | --- |
| Desktop embedded and fullscreen | Fixture-tested | `eadwyn_panel_a11y_9289` › "fullscreen uses the lightbox shell"; "closing fullscreen focuses the card" |
| Phone layout and tabs | Fixture-tested | `studio_phone_d701` › "9. one breakpoint…", "10. ?tab= picks the panel tab at every width", "13. the drawer…" |
| Phone with a real keyboard | Blocked | Needs a device or emulator with a soft keyboard on a signed-in account (#8688) |
| HQ and Admin preview against real authority | Fixture-tested (preview) | `role_previews_8730` (both) › "a preview is an admin… anything else is a member"; "the marker narrows, never grants" |
| Founder and Exploring preview | Fixture-tested (preview) | `role_previews_8730` › "the Founder preview…", "the Exploring page in preview…", "the preview interview withholds the operator's…" |
| Investor, Advisor and Operating Partner with real accounts | Blocked | Real-role accounts are #8688. `eadwyn_commands_9276` › "an investor sees none of Validate's founder actions" covers the command list only |
| Return path and input preservation | Fixture-tested (part) | `role_previews_8730` › "Back to HQ returns focus to the trigger and says the preview ended"; `studio_phone_d701` › "13. the drawer… keeping project_id". Input kept across a navigation is #9287 (`state:review`) |

## 8. Accessibility

Each row below is a fixture result, not a compliance claim.

| Case | Status | Evidence or reason |
| --- | --- | --- |
| Keyboard | Fixture-tested | `eadwyn_panel_a11y_9289` › "the keys walk the tabs in order, wrap at both ends, and Home and End go to the ends"; "a key selects the tab it lands on and moves focus to it" |
| Focus return | Fixture-tested | `eadwyn_panel_a11y_9289` › "closing fullscreen focuses the card"; `role_previews_8730` › "Back to HQ returns focus to the trigger" |
| Announcements | Fixture-tested | `eadwyn_panel_a11y_9289` › "the transcript is a log; what Eadwyn adds is announced politely, once, and nothing else is" |
| Accessible names | Fixture-tested | `eadwyn_panel_a11y_9289` › "the composer has a name of its own, not only a placeholder"; "the strip is a tablist of tabs with ids, a roving tabindex, and aria-controls" |
| Long text | Fixture-tested | `eadwyn_panel_a11y_9289` › "the composer grows to its text and its border"; "the active question wraps to two lines instead of one cut line" |
| Zoom (200% and 400%) | Blocked | Needs a browser run on a signed-in page. No fixture lays out pixels |
| Narrow viewport | Fixture-tested (breakpoint) | `studio_phone_d701` › "9. one breakpoint: the chat is a phone below 1024px". A rendered 320 px check needs a browser and #8688 |
| Screen reader | Blocked | Not run. Needs a person with a screen reader on an observed account |

## 9. Reliability

| Case | Status | Evidence or reason |
| --- | --- | --- |
| A turn that cannot be stored | Fixture-tested | `eadwyn_turn_lifecycle_d9290` › "a turn that cannot be stored runs nothing, holds nothing and says so" |
| Permission change mid-turn | Fixture-tested | `eadwyn_turn_lifecycle_d9290` › "a run that is refused takes its turn back out"; "D9277 holds on a replay…" |
| Quote and config changes | Fixture-tested (part) | `team_agents_d1496` › "the cap: … exactly at the cap is 402 agent_cap_reached… a failed spend read refuses". A quote that moves between estimate and run in the per-page chat has no fixture: Blocked on one |
| Cancel | Blocked | Cancelling a model call is not supported. The connector send proposal's cancel is a separate flow (#9271 §11.1). #9278 owns the form's cancel |
| Reload and replay | Fixture-tested | `eadwyn_turn_lifecycle_d9290` › "a reply that fails to store after the model ran is recovered on replay without a second run"; "a proposed card is stored once, even when its reply is finished on replay" |
| Interrupted stream | Fixture-tested | `eadwyn_turn_lifecycle_d9290` › "a run that was charged but whose answer was never parked is closed as lost on replay, without a second run"; "a turn stored by a request that stopped before its run took a hold runs once on replay" |
| Retries and duplicate prevention | Fixture-tested | `eadwyn_turn_lifecycle_d9290` › "a replay while the run is still going answers run_in_flight and stores nothing"; "a run id is one question…"; `eadwyn_space_d9277` › "a pending action confirmed while the member keeps the space is sent once" |
| Source unavailable versus no records | Fixture-tested | `eadwyn_turn_lifecycle_d9290` › "a failing reader is listed as unavailable, apart from one that found no matching records" |
| Offline | Blocked | Needs a browser with the network cut on a signed-in page. The client's draft-keeping is #9287 (`state:review`) |
| No false "saved" state | Fixture-tested (chat) | §9's replay rows. The in-chat form's receipt is #9278 |

## Defects

This run found no defect beyond the tasks already filed. Every test above passed. Each Blocked row names the open issue that unblocks it, or the missing fixture or real-role account (#8688). No new task is filed.

## Re-running the observed portion

Once #8688 provides the isolated venture and the five real roles, run the composer-intent rows again after #9275 (now merged), as #9291 asks. Then mark each Blocked row Observed or Blocked from a running app at the deployed version, and file any defect as its own task.
