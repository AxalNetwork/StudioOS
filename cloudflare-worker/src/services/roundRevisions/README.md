# Round revisions (D10647)

The numbered revisions of a raise round, its readiness gaps, the state of each
instrument's terms and the comparison of two scenarios (#10647). The decision is
`documentation/architecture/decisions/D10647-p2.md`, and part 5 for the review; the routes are
`../../routes/round_revisions.ts`.

| File | What it holds |
| --- | --- |
| `access.ts` | Who reaches a venture's round, and who a gap can be assigned to. |
| `terms.ts` | A revision's terms: validation, what is carried, and which parts changed. Pure. |
| `instruments.ts` | Each instrument's term states, and which ones stop a dilution figure. Pure. |
| `ownership.ts` | Ownership before and after, through the cap table's `simulate`, and the difference of two sides. Pure. |
| `money.ts` | Indicated, signed, received and withdrawn, one line per currency. Pure. |
| `position.ts` | Uses, cash and commitments, read from the stores that hold them. |
| `store.ts` | The reads and writes of the revisions, term states and gaps. |
| `packet.ts` | What a reviewer is shown, frozen when the revision is sent, and whether it moved since. Pure. |
| `review.ts` | Sending to a reviewer, their verdict, and making an accepted revision the investor view. |
| `read.ts` | The three reads the routes answer. |
| `refusal.ts` | The one error these files throw. |

Rules for adding to it:

- Never update a revision. A changed term is the next number.
- Never give a share or a percentage while a term that sets it is missing.
- Never add two currencies, and never add received to signed.
- Never write `raise_rounds`, the cap table, the plan or the books from here.
- Only the named reviewer accepts a revision, and only an accepted one is issued (`D10647-p5.md`). Neither row is ever updated.
