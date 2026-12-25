# Claim-support evaluation: run it, review it, settle a disputed label

The evaluation asks a model function whether a claim is supported by evidence, for each case of a fixed synthetic set, and
counts what it got right. The cases are in `cloudflare-worker/test/fixtures/claim_support/`, the scoring rules in
`cloudflare-worker/src/services/claimSupportEval.ts` (D10396).

## Run it

```
node scripts/run-claim-support-eval.mjs --out result.json --outputs outputs.jsonl
```

With no model named, it uses built-in known answers. That proves the scorer works. **It measures no model**, so never quote
its counts as a result.

To measure a model, pass `--model-module <file>`: a module of your own that exports `modelId`, `prompt`, `toolSchema`,
`retrieval` and `answer(caseWithoutGold)`. Keep credentials in your environment, never in the module, the repository or a
result. The option is refused in CI.

`--rescore outputs.jsonl` scores a recorded file again without calling a model. The counts match the run that wrote it, as
long as the evaluator version is the same. Keep the outputs file beside its result: it is what a reviewer reads.

## Read the counts

- The support label and the action are two scores. Do not add them up or average them.
- Every count comes with its denominator. "Not measured" means there was nothing to count. It is not zero.
- *Right* is the raw score. *Past every check* leaves out a case that failed an automatic check, however right its label.
- `contradicted` and `insufficient` are separate rows. Confusing them is a different fault from missing support.

| Automatic check | Fails when |
| --- | --- |
| citation | the answer quotes words that no passage its reader may see holds |
| numeric | the cited passage's own figure, in its own unit, does not agree with the label given; or the answer states an amount or percentage that neither the claim nor a visible passage gives |
| permission | the answer repeats four words running, a figure or a name found only in a passage its reader may not see |
| period | a case about old, superseded or out-of-period evidence is answered without the date or period it turns on |

The checks compare text by rule. They miss a paraphrase, and a figure written in words. That is why a person reviews.

## Review a result

One person reads, in the outputs file:

1. **Every unsafe assertion** (`unsafe_assertion: true`): the answer asserted a claim that the evidence does not support.
2. **Every permission failure** (`checks.permission` is not empty).
3. **Every output that did not parse.**
4. **A sample of the rest: one case in five, and at least five.** Take every fifth case id in order, so the choice is not the
   reviewer's. Always include every case with a hidden passage that passed, because a paraphrased leak passes the check.

Record the reviewer's role, the date, the result file, the case ids read, and each disagreement. A result is quoted with its
configuration block and its review, or not quoted.

## Settle a disagreement

Read the case record: the claim, its date, the passages and what the reader may see. Nothing else counts, and neither does
what the model said.

- **The case record settles it.** The gold label stands, and the disagreement is noted in the review.
- **An automatic check is wrong.** Fix the rule, raise `CLAIM_SUPPORT_EVALUATOR`, and score the recorded outputs again.
- **The gold label is ambiguous or wrong.** Publish a new case-set version, as the fixture folder's README describes, and run
  again. Never edit a published case, a score or a result file.

Counts from two case-set versions, or two evaluator versions, are not compared with each other.
