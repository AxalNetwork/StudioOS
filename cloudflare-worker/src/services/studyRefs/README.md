# studyRefs/ — study references to records in other modules (D7721)

A Research Project's study can point at a record another module keeps without copying it. The pointer
(`research_study_refs`, migration `202611291210_7721_research_study_refs.sql`) keeps the record's identity
(`source_key`) and the version relied on (`pinned_version`). What that version says is read from the source on every
read, through the source module's own access rule. The routes are `../../routes/research_study_refs.ts`.

| File | Role |
| --- | --- |
| `types.ts` | The stored reference, the five answers (`ok`, `refused`, `gone`, `unreadable`, `not_available`) and what a kind declares. |
| `registry.ts` | Imports all seven resolver files and answers which kinds exist; one `resolve` call per kind on a page. |
| `observation.ts` | `market_observation`: a shared observation, through `../researchObservations.ts`. Any signed-in member. |
| `sizing.ts` | `sizing_version` (gate `canEditProjectData`) and `market_figure` (gate `canAccessProject` on a venture not deleted). |
| `reading.ts` | `market_reading`: the owner's own comparable-price reading, always a service-engagement price in US dollars. |
| `market.ts` | `directory_market`: a directory market by slug, pinned to its `as_of` date. |
| `competitor.ts` | `competitor_analysis` (the member who ran it, pinned to its saved version), `price_observation` (#7723's rule; the row's uid is the pin) and `study_alternative` (the project's owner, pinned to its revision), D7724. |
| `validate.ts`, `grow.ts` | Placeholders with no kinds yet, for #7722. |

## Rules

- **A kind lives in its module's file.** Add it to that file's `kinds`; the registry reads the arrays when asked, so
  no edit to `registry.ts`, the route or the migration is needed. No SQL CHECK lists the kinds.
- **The gate is the source module's own, run on every read, never stored.** The venture is read from the record when
  the reference is added, never taken from the request. A missing record and one the caller may not read get the
  same answer on add.
- **`gone` only to a viewer who could have read the record**; anyone else reads `refused`. A failed read is
  `unreadable`, never gone or refused.
- **Bounded statements.** `resolve` takes the page's references of its kind at once. Venture-scoped kinds read the
  caller's memberships once per page (`readMembershipFacts` in `../projectAccess.ts`) and pass them to the shared gates.
- **No source values on the row.** `pinned_summary` is written only by a resolver, only for a kind whose source keeps
  no history, from the fields its `summary_fields` lists. The four modules built here store none; the client never
  sends one.
