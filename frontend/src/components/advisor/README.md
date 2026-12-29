# components/advisor — Eadwyn's chat, its question widget and their pieces

Eadwyn AI is the Studio assistant; these files draw it. The filenames keep the
old "advisor" name, the copy does not (see `PersonalAdvisor.jsx`'s header).

| File | What it is |
|---|---|
| `PersonalAdvisor.jsx` | The chat: bootstrap and history, the transcript and its bubbles, the composer, the tutor, the fullscreen view and the phone frame. |
| `StudioInterview.jsx` | What every Studio home mounts: the full chat while the interview is open, one collapsed row once it is complete (D324). |
| `interviewCompleteRow.jsx` | That collapsed "interview complete" row (D324). |
| `AdvisorProgressWidget.jsx` | The question widget's Proposed, Pending and Completed buckets, from `/advisor/queue` and `/advisor/answered`. |
| `AdvisorFilledBanner.jsx` | The page banner naming the fields Eadwyn filled on this page, with Review. |
| `EadwynPanels.jsx` | The chat's Tasks and My tickets tabs. |
| `PacketTasks.jsx` | The Tasks tab's decision packets: those the member reviews, and one task's detail with its receipt. It reads only; the decision is made on the packet's page (D10613). |
| `RecordSession.jsx` | D9280: the Record step: title, what it is, consent, this device or the notetaker. Loads when Record is pressed. |
| `SessionCard.jsx` | D9280: a recording in the thread, from recording to its summary, findings and Build from this, and a finding's receipt. |
| `sessionCardModel.js` | D9280: their pure rules: the setup call, where a recording stands, the findings, what Accept all sends and what Build from this fills. |
| `useChatRecordings.js` | D9280: the open project's recordings, read once and again after a reload. |
| `threadWithCards.js` | D9280: where each card sits among the messages. Eager, so it stays apart from the model above. |
| `eadwynPhone.jsx` | The phone pieces (D701), importable by a Node test. |
| `TeamRoom.jsx` | D9282: a team room in the chat column: its reads, history, roster and composer. |
| `RoomAsk.jsx`, `roomAskModel.js` | D9283: asking an agent in a room: the `@` menu, the bar naming the action and the one approver, what became of a request, and the names on a reply. The model holds the rules and words. |
| `transcriptPieces.jsx` | D9288: the unreadable notice with Retry and the tool-turn preview, importable by a Node test. |
| `sendState.jsx` | D9287: Sending… or Not sent under the member's own line, with a Retry that names that line's key (#9397 review B), importable by a Node test. |

The rule for adding here: `PersonalAdvisor.jsx`, `StudioInterview.jsx` and
`AdvisorProgressWidget.jsx` reach `../../lib/advisor/router.js`, which a Node
test cannot import, so a piece a test must render goes in a module that does
not (`eadwynPhone.jsx`, `transcriptPieces.jsx`, `sendState.jsx`), and pure rules go in
`../../lib/advisor/`. A failed read says it failed and offers Retry; it never
draws the empty state of the thing it could not read (D9288).
