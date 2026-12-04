### WorkGraph release review, part 10 (#5585, D5585-p10)

The page is Releases to review at `/account/portfolio/<uid>/releases` (D5585-p28: the list, one release and Decide; the render-ceiling and attestation sheets follow). Signed in, for people linked to the company, and **off by default**: until
`WORK_GRAPH_RELEASE_ADMIN` is `on` (the same switch as the Super-Admin release routes), every route answers 404
`release_review_off` before any D1 read. Mounted at `/api/work-graph/releases` by
`cloudflare-worker/src/routes/release_reviews.ts`.

| Route | Purpose |
| --- | --- |
| `GET /mine` | Part 28 (D5585-p28): the caller's linked companies (not archived) with release records, each in its release tenant, with their authorities there, whether they are revoked, and how many releases and render approvals wait for them; the page's scope and the Inbox count |
| `GET /pending?tenant_id&company_id` | The manifests awaiting the caller's decision: only profiles a release authority they hold can decide, ids and digests only; since part 11 (D5585-p11) each author's id, named only when linked to the company |
| `POST /manifests/:manifest/decisions` | Record the caller's own approve, reject, request for changes or withdrawal, at the digest they reviewed (step-up) |
| `POST /attestations` | Attest a component revision at its digest, under a release authority the requirement names (step-up) |

Authority comes only from the per-company store for the caller; being a Super Admin adds nothing. Every write is an
audit row.
