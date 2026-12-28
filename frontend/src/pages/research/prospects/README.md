# frontend/src/pages/research/prospects — partnership prospects (D7857)

<!-- index: none -->

A partnership prospect is a directory company a member may partner with, kept
with one objective, a next action and the member's own words. The screens here
are built to boards RCN-01 to RCN-03 of
`design/incoming/Research Companies Partnership Prospects Page.dc.html`:

- `TrackProspect.jsx` is the action. Any page may mount it with a directory
  company's `uid` and `name`; the page keeps its own rule about who sees it.
  `TrackSheet.jsx`, the create sheet, loads when the button is pressed.
- `ProspectList.jsx` is `/research/prospects` and `ProspectDetail.jsx` is
  `/research/prospects/:uid` (`frontend/src/routes/researchProspects.jsx`).
- `prospectsRead.js` holds every word, order, draft and refusal, pure, so a
  test can read them. `prospectUi.jsx` holds what the screens draw alike.

Everything is read and written through
`frontend/src/lib/api/researchPartnershipProspects.js`; the rules are the
Worker's, in `cloudflare-worker/src/routes/research_partnership_prospects.ts`.

## The rules for changing it

- The label is "Partnership state" everywhere. It says how far a partnership
  between two companies has got. It is not a Network relationship and not the
  partner book's Prospect; never use their words for it.
- Authorized overlap is drawn nowhere, not even as a disabled choice.
- An unknown stays unknown: a criterion reads Not recorded, an overlap nobody
  found reads "not assessed", a failed read reads Unavailable. No score, no rank.
- Rationale and notes are the author's alone. Never write one to the browser's
  storage, a URL or a log.
- Act on the Worker's answer. `created: false` is the prospect that already
  existed; a failed save keeps every typed word.
- People and the hand-off are #7858. They mount at the marked place in
  `ProspectDetail.jsx`; until then the page draws nothing for them.
