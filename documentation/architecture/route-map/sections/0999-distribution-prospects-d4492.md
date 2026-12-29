### Distribution Prospects (D4492, #4492; part of #3722)

`/grow/distribution/prospects` mounts the venture's existing customer pipeline
and individual prospect sheets. The Grow form-options reader supplies write
permission; false, failed and malformed responses disable write controls.
`?import=1` opens the consent-aware CSV import for writers.

The campaign wizard uses one venture/segment consent-summary reading in
Audience and Schedule. Unrecorded segment or imported-list membership remains
Not recorded. Marketing consent and venture suppression remain the stores
introduced by #4511. This integration adds no sending or migration.

D10823 (#10823) builds DS7 and MK7: the card's last recorded event with the
sent step and its day (`step_sent`), and the sheet's Sequence line and sent
steps (`sequences`, `steps_sent` on `GET /api/grow/prospects/:uid`), with Book
a demo beside Move to.
