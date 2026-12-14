# A4 / S13 handoff: restoring the local commits (2026-12-14)

Nothing here was pushed to a PR branch. `#10006` (the Actions queue alert) was open, and `#10221` permits only new
draft PRs, so each PR's existing head is unchanged on GitHub. This folder holds each continuation as a git bundle and
as a patch series. `SHA256SUMS` covers every file.

| PR | Branch on GitHub | Head on GitHub (prerequisite) | Local head | Bundle | Patches |
|---|---|---|---|---|---|
| #10100 (#7824) | `agent/claude/7824-company-read-access` | `53a0be5382acab200bd352073c781fa303b1db9d` | `a18d133a9a` | `pr10100-7824.bundle` | `patches/pr10100-7824/` (1) |
| #10309 (#10246) | `agent/claude/10246-recovery-next` | `3e22b67860d63440921d5138e535e2821afe7f6f` | `51b984c08d` | `pr10309-10246.bundle` | `patches/pr10309-10246/` (2) |
| #10307 (#10272–#10274) | `agent/claude/10272-smoke-identity` | `f43ce9426792f5189b2ccac09a4cbbcbd29f970b` | `9f5ea4807b` | `pr10307-10272-10274.bundle` | `patches/pr10307-10272-10274/` (2) |

## Restore one continuation (from the bundle)

```bash
sha256sum -c SHA256SUMS
```

```bash
git fetch origin agent/claude/10272-smoke-identity
```

```bash
git bundle verify pr10307-10272-10274.bundle
```

```bash
git fetch pr10307-10272-10274.bundle a4/10307:a4/10307
```

The bundle refs are `a4/7824`, `a4/10246` and `a4/10307`. Check first that the GitHub head still equals the
prerequisite in the table. If it moved, merge or rebase on the branch's new head instead. Do not force-push.

## Or apply the patch series

```bash
git checkout -b a4/10307 origin/agent/claude/10272-smoke-identity
```

```bash
git am patches/pr10307-10272-10274/*.patch
```

## Publish (owner, or the next S13 session, once #10006 has closed)

Push each local head to its own PR branch with a plain, fast-forward push (for example
`git push origin a4/10307:agent/claude/10272-smoke-identity`). Keep each PR's ready/draft state as it is. Run no
workflow re-run and no dispatch. `node scripts/ci/agent-provenance.mjs --base origin/main --head HEAD` passed on all
three local heads.
