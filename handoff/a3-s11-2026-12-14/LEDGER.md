# A3 / S11 ledger — 2026-12-14

Main `5f02a5ad7f`. PR heads unchanged since the snapshot: #10101 `ce2df49430`, #10182 `c116a733c1`, #10283 `4ee184c503`
(all open, non-draft; none merged to main). #10151 `080c0eee9c` is merged into #10101's branch, **not main**.
Claims: `claim.mjs claim` returned exit 4 (ref 403) for all three issues; the `slot:S11` label claim stands.

| # | Issue | Status | Commit | Evidence | Remaining action |
|---|---|---|---|---|---|
| 1 | #8687 | verified | `ce2df49430` | readiness spec 28/28 + screens of Checking, Ready, Your turn, Unavailable at 1440/390 match EML-02..05 | land #10101 (owner) |
| 2 | #8687 | implemented locally | `7828677a1a` | new `email_readiness_outbox_8687` 6/6: early presses send no request and no message; double press and retry deliver one message, counted in the Worker's outbox. Mutations 3: 2 caught, 1 equivalent (Send is also `disabled` while busy) | push to #10101 after #10006 closes |
| 3 | #8687 | verified | `ce2df49430` | expiry, error, timeout, unsupported, 15 s stall and retry with address kept: readiness spec cases at 1440/390 | none |
| 4 | #8687 | verified | `ce2df49430` | Your turn group named by the line, focus to group then Send, polite region + one `role=alert` | none |
| 5 | #8687 | verified | `ce2df49430` | #10151 is an ancestor of the #10101 head; alternate-method spec 10/10 | lands with #10101 |
| 6 | #8687 | implemented locally | `0476e73a0d` (scratch) | #10309 then #10101 merge with no conflict; both recovery links and the gate kept; 219 unit, 118 visual, 36 `public_journey` (G2 + lanes), 0 skipped | S13 (#10246) to confirm the order: #10309 first, then #10101 merges main once |
| 7 | #8687 | blocked | — | local stand-in runs done at 1440 and 390 | the Cloudflare test-key / preview run needs an authorized preview (owner) |
| 8 | #8770 | verified | `c116a733c1` | migration additive, nullable, sorts after main's latest; main+#10182 schema guards all exit 0 | applied by the deploy after landing |
| 9 | #8770 | verified | `c116a733c1` | theme test: apply stores sanitized theme, both Keep paths apply it, other fills keep base | none |
| 10 | #8770 | verified | `c116a733c1` | locks win and are listed with D1572's `lockedLine`; unchanged locked parts not listed | none |
| 11 | #8770 | implemented locally | `b843a3bd73` | example body ignored; saved version clean through `keep` and `keep-slides`; mutations caught | push to #10182 after #10006 |
| 12 | #8770 | implemented locally | `b843a3bd73` | pre-migration row keeps D898 theme; explicit editor theme saved as next version; 4/4 mutations caught across tasks 11-12 | same |
| 13 | #8770 | blocked | — | PTP06 draws "Kitchen Table · cream / From the template you used on <date>"; a kept version stores no template origin | owner/reviewer picks storage (options on #8770) |
| 14 | #8770 | blocked | — | review pack of 10 screenshots (long title is asserted by DOM, sparse data, missing media, 390, blank structure), overflow checks 10/10 | baselines must be drawn in CI's pinned container (no dispatch under #10006); the owner reviews them |
| 15 | #10267 | verified | `4ee184c503` | two lanes; budget stop counted apart from API errors; 100-call and 60 s caps unchanged | none |
| 16 | #10267 | verified | `4ee184c503` | cursor survives a new coordinator on the same storage; a stall reports and steps past | none |
| 17 | #10267 | implemented locally | `2093c4d8dc` | budget-stopped dispatch stays reserved, sent once, same profile/generation as an unbudgeted run; 2/2 mutations caught | push to #10283 after #10006 |
| 18 | #10267 | verified | `4ee184c503` | 8 × 6 = 48 observed in 2 ticks, 32 publication calls left each tick, 48 dispatches | none |
| 19 | #10267 | verified | `4ee184c503` | burst (worst 2 unseen ticks, pass of 3), delayed responses and missed ticks are separate tests; D10267 states the burst limit apart | PR body's first sentence overstates ("every admitted candidate … within two ticks"): qualify as steady state when next edited |
| 20 | #10267 | blocked | — | worst-case publication turn is 36 calls, not 32; a budget stop in the outbox's job-page read escapes `publish()`; a 36 reserve keeps every bound (2 × 64 = 128, no slack) | S39 answers the two questions posted on #10267 |
