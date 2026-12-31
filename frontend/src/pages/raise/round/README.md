# frontend/src/pages/raise/round — the round review on the Raise war-room

The numbered revisions of a raise round, drawn at `/raise/status` (`../../founder/FounderRaiseStatus.jsx`) from `/api/round-revisions` (D10647). Built to `design/incoming/raise-round-revision/`. It has no route of its own: the checklist is `?view=readiness`, the comparison `?view=compare`, and the revisions `?view=history`.

| File | What it is |
|---|---|
| `RoundReview.jsx` | The read (`useRoundReview`) and RRV-01, RRV-P1: the revision bar with Send for review, the funding goal, cash bridge, ownership before and after, money in by state, and the readiness card. Also the loading, refused, unavailable and empty states. |
| `RoundReadiness.jsx` | RRV-02, RRV-P2: the readiness checklist, its counts, the blocked "Mark done" with its reason, and the status with Undo. |
| `RoundGapSheets.jsx` | The checklist's dialogs: assign an owner, one gap's evidence and state, add a gap. |
| `RoundGoalSheet.jsx` | Set a funding goal, or change its terms. Either saves the next revision. |
| `RoundCompare.jsx` | RRV-03, RRV-P3: two revisions or saved scenarios beside today, and one of them sent for review. Also the page frame and table the history uses. |
| `RoundHistory.jsx` | RRV-05, RRV-P5: every revision, and the "Return to" dialog. |
| `RoundTermsSheet.jsx` | RRV-04, RRV-P4: one instrument's terms and what the founder says of each. |
| `RoundVerdict.jsx` | RRV-06, RRV-P6: send a revision to a reviewer, their decision, and the investor view with the button that replaces it. |
| `RoundParts.jsx` | The chip, the button that says why it is off, and the unreadable or not-recorded block. |
| `roundReviewModel.js` | Pure: words, chips, ownership rows and the form's request. |

**Rules.** Every figure, state and reason is the Worker's; nothing here works out a dilution, a total or a runway. No revision is ever edited. Without every term there is no dilution figure and no range. A currency is never added to another. A revision becomes the investor view only after its reviewer accepted it, and the page never says an investor was sent anything. A co-founder reads and is told why the buttons are off.

Tests: `frontend/test/round_review_10647.test.mjs` runs these screens over the Worker's own services and schema.
