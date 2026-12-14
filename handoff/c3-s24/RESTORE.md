# S24 / C3 handoff, 2026-12-14: #10264, #10279, #10265

Session: https://claude.ai/code/session_01Dzfwa5YkTdvqQ5ChF9wPCD (slot S24, agent claude).
Main at handoff: `5f02a5ad7f4b031f5e036a92ccc03172d795ace3`.

#10006 (the Actions queue alert) was open for this whole session. The existing PR branches were
therefore not pushed to. Each issue's new commit is here, and the branch `claude/charming-volta-ocgeot`
also reaches it, so every SHA below can be fetched from GitHub.

| Issue | PR (live head, untouched) | New local head | New commits on top of the PR head |
|---|---|---|---|
| #10264 | #10297 `67986f695a949539dde80078dce05e09416e79bb` | `f0783e8d8d7118a71e608741ed337b634c6d896d` | `f0783e8d` |
| #10279 | #10286 `2723fc1f6de2a916df2812aeec87476e5065b346` | `40a372e14db07fd7cc36059f62cd0ba372fe272a` | `40a372e1` |
| #10265 | #10295 `2a90d21498c3483466353cb67e361ec34a162ae9` | `eb99773446ff3d29f29b5bfafc975d88135c730c` | merge of `40a372e1` (clean), then `eb997734` |

## Verify the files

```bash
cd handoff/c3-s24 && sha256sum -c SHA256SUMS
```

```bash
git bundle verify handoff/c3-s24/c3-s24.bundle
```

The bundle needs two commits that are already on main (`49b2bbb140cf`, `ac84c9ce761d`).

## Restore, option 1: from the bundle (exact SHAs)

```bash
git fetch handoff/c3-s24/c3-s24.bundle 'refs/heads/c3/*:refs/remotes/c3/*'
```

This gives `c3/10264`, `c3/10279` and `c3/10265` at the heads in the table. The same SHAs can
also be fetched from `origin claude/charming-volta-ocgeot`.

## Restore, option 2: the patches, onto each live PR head

Apply #10279 first, because #10265 merges it.

```bash
git checkout agent/claude/10279-contract-paths && git am handoff/c3-s24/patches/10279/*.patch
```

```bash
git checkout agent/claude/10264-magic-link-queue && git am handoff/c3-s24/patches/10264/*.patch
```

```bash
git checkout agent/claude/10265-billing-webhook-paths && git merge --no-edit agent/claude/10279-contract-paths && git am handoff/c3-s24/patches/10265/*.patch
```

All three were replayed in a scratch clone, and each tree equals the matching bundle head.

## Integration order (once #10006 closes and the owner allows the pushes)

1. Push `40a372e1` to #10286 (`agent/claude/10279-contract-paths`) as a normal fast-forward.
2. Push `eb997734` to #10295 (`agent/claude/10265-billing-webhook-paths`) as a fast-forward. It
   already contains the clean merge of step 1. CI's provenance check passes when #10279 is a linked
   task, as it did for `2a90d214`.
3. Push `f0783e8d` to #10297 (`agent/claude/10264-magic-link-queue`) as a fast-forward.
4. Landing (owner, T2): #10286 first, then #10295. #10282 (S08, #10266) can land before or after
   #10286: their edits to `build-worker-contracts.yml` merge cleanly, `paths:` against the steps. Once
   #10282's runner is in the steps, the guard requires `scripts/ci/run-counted-tests.mjs` and
   `scripts/ci/test-count-reporter.mjs`, which #10286 now lists.

None of these is a force-push or a rebase. Keep each PR's draft or ready state as it is.
