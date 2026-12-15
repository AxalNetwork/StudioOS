# Asset retention: where the previous deploy's assets come from

A tab opened before a deploy still asks for the previous build's hashed chunks. The Worker can answer them only if the deploy ships them again. `scripts/build-frontend.mjs` keeps 72 hours of deployed assets, at least three builds, within an 18,000-file cap (D1364), seeded from whatever `docs/assets` and `docs/.asset-retention.json` hold when it runs. This page says where those come from (D10484, #10484).

## The sources, in order

`scripts/restore-spa-retention.mjs restore` runs after the cache restore and before the build. The first source that yields a verified tree wins:

| Order | Source | Result | Configured by |
| --- | --- | --- | --- |
| 1 | The Actions cache (`spa-assets-*`), restored by `actions/cache/restore` | `restored`, via `cache` | always; a miss after 7 days unused is normal |
| 2 | The durable store: `spa-retention/latest.tar.gz` in the bucket `SPA_RETENTION_BUCKET` names | `restored`, via `store` | the owner (see below); unset means "not configured" |
| 3 | The live hosts: the build `index.html` serves, walked through its module graph | `rebuilt`, via `hosts` | `--host` on the command line |
| - | none of them | `absent` | - |

Which of sources 2 and 3 production uses is the owner's decision on #10484. Until it is made, the workflow is unchanged: the cache is the only source, and a miss warns.

`absent` warns and the deploy still ships, as a cache miss always has. Whether `absent` should block a release waits on the timing objectives decision.

## What is verified before a file is seeded

- The name is safe, is hashed (`<name>-<hash>.<ext>`), and the ledger lists it (a rebuild has no ledger yet, so it checks only the name).
- A fetched file's content type matches its extension: JavaScript for `.js`, `text/css` for `.css`, and so on.
- A text file's body is not the SPA HTML shell. The Worker's not-found fallback answers a missing hashed path with `200 text/html`, so a 200 alone proves nothing.

A rejected file is never written to `docs/assets` and is dropped from every generation of the ledger. A file that a restored JS or CSS file refers to but that was not restored is listed as unresolved. Both are named in the run summary.

## Where the result is written

- **The run summary:** one line, `Retention source (D10484): <source> ...`, on every run.
- **The release evidence:** `$RUNNER_TEMP/release-evidence/spa-retention.json` holds the source, the via, the counts, the rejected and unresolved files, and what was tried before.
- **The step outputs:** `source` and `via`. `capture-spa-previous.mjs` treats `SPA_RETENTION_SOURCE` set to `restored` or `rebuilt` as restored.

## The durable store (option A on #10484)

`scripts/record-asset-deploy.mjs` stamps the ledger after a confirmed publish. When `SPA_RETENTION_BUCKET` is set, it then writes one archive (`docs/assets` plus the ledger) to two keys:
- `spa-retention/<commit>.tar.gz`;
- `spa-retention/latest.tar.gz`.

A failed write is named in the summary and changes neither that step's exit nor the cache save that follows.

What the owner would provision, and nothing more:
- one private R2 bucket (proposed name `studioos-spa-retention`), with no public access and no custom domain;
- R2 object read and write on the release job's Cloudflare token, for that bucket only;
- the repository variable `SPA_RETENTION_BUCKET` set to the bucket's name.

**Size bound.**
- Each archive holds at most the retention cap: 18,000 files, one deploy's `docs/assets`.
- Today's tree is a few tens of MB; compressed, it is smaller.
- `latest` is overwritten on each deploy. The per-commit keys need a lifecycle rule; 14 days, to match the release evidence, is proposed. With it, the bucket holds about one archive per deploy for two weeks.

## How to rebuild the store by hand

Only the owner does this, and only with the bucket provisioned. These steps write to production storage; read every command first.
1. Download the newest `production-release-*` evidence for the commit production serves. It does not contain the tree.
2. Run the release workflow again for that commit. The deploy restores (cache, store or hosts), builds and publishes; the stamp step then writes a fresh `latest.tar.gz`.

Nothing else writes the store. There is no separate seeding script, so a bad copy is never written by hand.

## Rules

- **Docs:** `docs/` is never committed (D529); the store is not a second copy of the source.
- **Serving:** the Worker serves old assets only from its own assets binding. The store is read only by the deploy job.
- **Retention rules:** the window, the floor and the cap are D1364's. This page does not change them.
