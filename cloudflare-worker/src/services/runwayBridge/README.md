# Runway bridge (D10639 part 2)

The runway forecast traced to dated, unrestricted operating cash (#10639). The
decision is `documentation/architecture/decisions/D10639-p2.md`; the routes are
`../../routes/runway_bridge.ts`.

| File | What it holds |
| --- | --- |
| `bridge.ts` | The cash bridge per entity, currency and closed month over D5833's statements, what was restricted on a day, and when a balance is stale. Pure. |
| `assumptions.ts` | A revision's assumptions and scenarios: their validation, canonical order and fingerprint. Pure. |
| `forecast.ts` | The runway (through `runwayOf`, D10478), the monthly commitments and the scenario comparison. Pure. |
| `dates.ts` | Month ends, days and the "early Oct 2027" words, all in UTC. Pure. |
| `exportPack.ts` | The board export of one revision. Pure. |
| `store.ts` | The reads, and the writes to this feature's three append-only tables. |

Rules for adding to it:

- Never plug a gap. A month that does not reconcile returns its difference and
  `unresolved`, and gives no burn and no runway.
- Never write a second runway formula: call `runwayOf`.
- Never write a statement, a line or a pin from here.
- Never add two currencies. A mixed total is a state, not a number.
- The page and the export both print `viewOf`, so they cannot disagree.
