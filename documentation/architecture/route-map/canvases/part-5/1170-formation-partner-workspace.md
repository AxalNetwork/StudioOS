| Formation Partner Workspace | partner (a formation firm) | `/partner/formation` (Case offers), `/partner/formation/cases` (My cases), `/partner/formation/cases/:uid` (the case file and Record a filing), `/partner/formation/firm` (Our firm) | `frontend/src/pages/partner/formation/FormationWorkspace.jsx` | {backend} | CURRENT | Canvas landed 2026-11-15 (D6722, #6722); built in D6712 (#6712), which lists the departures. Every route answers 404 until `FORMATION_PARTNER_ACCESS_ENABLED` is `true`. The sidebar row shows only to a member of a formation firm. An offer names no person or document; people and documents need the founder's agreement; Submitted needs its two preconditions. |

backend:
- `partner_formation.ts` (D6711)
- `partner_formation_gates.ts` (D6712)
