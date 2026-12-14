# A1 / S17 handoff: #10237 and #10240 (local-only work, 2026-12-14)

Nothing here was pushed: under #10006 neither open PR branch was updated.
Base for everything: main `5f02a5ad7f4b031f5e036a92ccc03172d795ace3`.

| What | Local head | On top of |
|---|---|---|
| #10237 / PR #10303 | `842e5298460e91ce574d50a17a9aa9c485dd1130` | PR head `a63c947fce736465e500689363b986091df50992` |
| #10240 / PR #10310 | `b302efc40b949f88fb606e7b9535eacb3e8fff37` | PR head `3794ce215d26fa01bca700b012676b6f7a487d4b` |
| Composition, never to publish | `3a66a919b402b83913e223ce11d7e63a90827e9a` | main + #10240 local + PR #10338 `b80d2e3cc2` + PR #10296 `a74e2d653b` |

## Restore from the bundle (needs a clone with main)

    sha256sum -c SHA256SUMS
    git fetch origin main
    git bundle verify a1-s17.bundle
    git fetch ./a1-s17.bundle 'refs/heads/a1/*:refs/heads/a1/*'

## Or apply a patch to its PR branch (only once publication is permitted)

    git checkout agent/claude-s17/10237-api-drift-unresolved   # at a63c947fce
    git am 10237/*.patch
    git checkout agent/claude-s17/10240-test-collection-execution   # at 3794ce215d
    git am 10240/*.patch

`compose-10240-on-10296-checker.diff` is how `scripts/check-test-collection.mjs`
ends up after composition, shown against #10296's head: whichever PR lands second
takes this resolution.
