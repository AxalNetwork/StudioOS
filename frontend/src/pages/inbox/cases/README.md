# frontend/src/pages/inbox/cases — review cases (D10633)

<!-- index: none -->

A review case asks one named person to accept, return or reassign a shortlist
or a diligence request. Built to `design/incoming/notifications-review-decisions/`
(boards NRD-01 to NRD-07). Everything is read and written through
`frontend/src/lib/api/reviewCases.js`; the rules are the Worker's, in
`cloudflare-worker/src/routes/review_cases.ts`.

No route is minted here. `frontend/src/pages/InboxPage.jsx` picks by the query:

- `/inbox` stays All notifications;
- `/inbox?view=mine` and `/inbox?view=others` are the two lists (`CaseList.jsx`),
  and `&at=<case>` returns to a row;
- `/inbox?case=<case>&rev=<n>` is the case (`CasePage.jsx`, with
  `CaseSheets.jsx` for Return and Reassign).

`CaseParts.jsx` holds the shared pieces, `caseRead.js` the words with no React,
and `caseHooks.js` the read that keeps what is drawn. `SendForReview.jsx` starts
a case and shows its result on the sender's own page: the study's Shortlist
panel and each open request in the data room.

## The rules for changing it

- The five records stay separate. Never draw one as another, and never move a
  case because it was read or because a delivery failed.
- An answer of the wrong shape is Unavailable, never an empty list.
- A decision keeps its request id until it is answered. Never send the same
  words again under a new one.
- A typed reason is kept until a return is recorded, also when a newer revision
  refused it.
- A newer list or revision is announced, not swapped in under the reader.
- Access that ended shows no name, title or venture.
