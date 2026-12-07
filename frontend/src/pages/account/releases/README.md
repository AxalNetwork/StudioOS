# pages/account/releases — Releases to review

D5585 part 28 (#5585, #8608): a member's reviewer page for WorkGraph releases, boards WG-27 and WG-27B of the "WorkGraph
Release Administration and Review" canvas (D5580-p7), at `/account/portfolio/<uid>/releases` and
`/account/portfolio/<uid>/releases/<release>` (`frontend/src/routes/releaseReview.jsx`).

| File | What it holds |
| --- | --- |
| `ReviewPage.jsx` | The page. The company's scope comes from `GET /api/work-graph/releases/mine`; then the releases waiting for the reader's decision and the render approvals asked of them, one release read-only with "Your part", and the Decide sheet. One release's body is the admin page's own (`../../hq/releases/ReleaseView.jsx`, `ReleaseBody`). |
| `reviewModel.js` | The page's pure rules: the scope for a company uid, what waits across companies (the Inbox count), what each profile's approval needs and who approves it (mirrors `POLICY_PROFILES`), which decisions are open, and the check before sending. |

Every read and write goes through `frontend/src/lib/api/releaseReview.js`; every route answers 404 `release_review_off`
until its owner sets `WORK_GRAPH_RELEASE_ADMIN=on`. A decision asks for a recent step-up. The render-ceiling and
attestation sheets, and the Inbox count, come in the next part.
