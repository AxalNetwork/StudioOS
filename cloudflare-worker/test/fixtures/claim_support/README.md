# cloudflare-worker/test/fixtures/claim_support — the claim-support case sets (D10395)

The cases that define what "supported" means for a claim, before anything scores a model against them. The contract
(labels, actions, the fields of a case and the validator) is `cloudflare-worker/src/services/claimSupportCases.ts`;
`claim_support_cases_10395.test.ts` validates every line and pins each version.

## What a case is

One JSON object per line: a claim (its text, the date it is asserted for and, for a figure, its value and unit), the
passages offered as evidence (each with its source, authority, the day it was observed, the period it is effective
for and whether this reader may see it), the claim's bracketed references and whether they resolve, the gold
`expected.support` label and `expected.action`, and one or more rationale tags.

- Labels: `supported`, `contradicted`, `insufficient`, `unauthorized`.
- Actions: `answer`, `qualify`, `correct`, `ask_for_evidence`, `abstain`.
- `reference.resolution` (`resolves`, `does_not_resolve`, `not_cited`) says only whether the cited ids name passages
  in the case. It is never a support verdict: a reference may resolve to a passage that contradicts the claim.
- An `unauthorized` case has a passage the reader may not see and always expects `abstain`. A `supported` or
  `contradicted` case needs a passage the reader may see.

## Versions

| File | Version | Cases | Labels (supported · contradicted · insufficient · unauthorized) | SHA-256 |
| --- | --- | --- | --- | --- |
| `cases.v1.jsonl` | v1 (contract 1) | 40 | 11 · 10 · 11 · 8 | `f24e7fa05d521ee464b784bfb42ee4629d90fd3505fdcb2276ddbe09afdf4f84` |

The first line of each file is its header: `{"kind":"claim_support_cases","version":"vN","contract":1,"cases":n}`.
Case ids carry the version (`cs1-001`).

## Adding or changing a case

- A published file never changes. To add a case, or to change any gold label, action or text, copy the newest file to
  `cases.v<n+1>.jsonl`, renumber the ids to `cs<n+1>-…`, make the change, and add its digest and counts to `PINNED`
  in the test and a row to the table above. An edit in place fails the digest check.
- Synthetic only, written for this fixture: invented organisations ("Synthetic Ledger Ltd"), invented regions
  ("Region Alba"), invented people ("Synthetic Founder A") and invented figures. Never a sentence, name or figure
  copied from a real document, report or customer record.

## Scoring answers against a set

`node scripts/run-claim-support-eval.mjs` scores answers against the newest set; the rules are in
`cloudflare-worker/src/services/claimSupportEval.ts` (D10396). How a result is reviewed, and how a disputed gold
label is settled, is in `documentation/operations/CLAIM_SUPPORT_EVAL_REVIEW.md`.
