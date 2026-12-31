| Raise round review (`raise-round-revision/`) | founder | `/raise/status`, `/raise/status?view=readiness`, `/raise/status?view=compare`, `/raise/status?view=history` | `FounderRaiseStatus` with `pages/raise/round/RoundReview.jsx`, `RoundReadiness.jsx`, `RoundCompare.jsx`, `RoundHistory.jsx` and `RoundTermsSheet.jsx` | {backend} | UPGRADE | D10647 part 3 (#10647): the war-room's revision bar, funding goal, cash bridge, ownership, money in and readiness (RRV-01, RRV-P1), the readiness checklist (RRV-02, RRV-P2) and their states (RRV-07). Part 4: comparing scenarios (RRV-03, RRV-P3), an instrument's terms (RRV-04, RRV-P4), History and return (RRV-05, RRV-P5). Left: the reviewer's verdict with the issued investor view (RRV-06) |

backend:
- `round_revisions.ts`
