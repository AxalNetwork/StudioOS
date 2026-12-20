# Column key rotation (`KEK_PII`)

How to replace the column cipher's master key without losing a value or leaving a window where stored values can't be read. The design and its limits are in `documentation/architecture/decisions/D10506.md`. The code is `cloudflare-worker/src/services/columnCipher.ts` (the keyring), `services/columnCipherRewrap.ts` (the job) and `routes/admin_column_cipher.ts` (the route).

This runbook names secrets, never their values. Generate a key with `openssl rand -hex 32` on the operator's own machine, and never paste one into an issue, a PR, a log or a chat.

**Who runs it.** Every step is owner-run. No agent sets a production secret, deploys or applies a re-wrap: those need the owner's own instruction (D10506, #10506 "Out of scope").

## The secrets

| Name | Kind | What it holds |
| --- | --- | --- |
| `KEK_PII` | secret | The current key. It writes every new value. |
| `KEK_PII_ID` | variable | The current key's id: lower case, digits, `_` or `-`, at most 32 characters, never `legacy`. While it is unset, values are written as `v1.<payload>` with no id, as before D10506. |
| `KEK_PII_PREVIOUS` | secret | A JSON object of earlier keys by id, such as `{"k1":"…","legacy":"…"}`. These keys are only read. `legacy` names the key that wrote the values that carry no id. |
| `KEK_PII_INDEX_ID` | variable | The id of the key the lookup index uses. It is required while `KEK_PII_PREVIOUS` holds any key. |

With none of the last three set, the Worker behaves exactly as it did before D10506.

## Steps

Run each step on preview first (`STAGING.md`), then on production. Each step ships with a normal deploy (`DEPLOY.md`), and a secret change takes effect on that deploy.

1. **Name the current key** (no new key yet). Set `KEK_PII_ID=k1` and deploy.
   - `KEK_PII` is unchanged, so every existing value still decrypts and every index value is unchanged.
   - New values now carry `v1.k1.`.
2. **Re-wrap onto `k1`.** Call `GET /api/admin/column-cipher/rewrap` as a Super Admin. It returns each column's `total`, `current` and `pending` counts.
   - Then `POST /api/admin/column-cipher/rewrap` with `{"column":"integrations.credentials_enc"}`. That is a dry run: `rewrapped` counts what would change and nothing is written.
   - Repeat with `"apply": true`, carrying `after_id` from each answer's `next_after_id` until `done` is true. Do the same for `integrations.webhook_secret_enc`.
   - Check that the GET answers `pending: 0`, apart from any `unreadable` rows (below).
3. **Add the new key.** Set, together:
   - `KEK_PII` = the new key
   - `KEK_PII_ID=k2`
   - `KEK_PII_PREVIOUS={"k1":"<old key>","legacy":"<old key>"}`
   - `KEK_PII_INDEX_ID=k1`

   Then deploy.
   - Values carrying `k1` or no id still decrypt under the old key, and new values carry `k2`.
   - The index stays on `k1`, so every lookup keeps matching.
4. **Re-wrap onto `k2`.** Repeat step 2. Every value in the two `integrations` columns now carries `v1.k2.`.
5. **Recompute the lookup index** (per column, its own follow-up; see D10506). Set `KEK_PII_INDEX_ID=k2` only once each lookup reads `indexHmacCandidates`, which matches the old and the new index value. Then recompute each `*_index` / `*_hash` column. Until then, leave `KEK_PII_INDEX_ID=k1`.
6. **Verify.** Run the GET: every column reads `pending: 0`. Unreadable rows are listed below.
7. **Retire the old key. Not yet possible.** About thirty other columns, listed in D10506, are encrypted with the same key. Today only the two `integrations` columns have a re-wrap target, so every other column still holds values the old key wrote. Removing it would make those values unreadable. Keep `k1` and `legacy` in `KEK_PII_PREVIOUS` until every column in D10506's list has its own target and reads `pending: 0`. Then:
   - Remove `KEK_PII_PREVIOUS` and `KEK_PII_INDEX_ID`.
   - Keep `KEK_PII_ID=k2` and deploy.
   - Keep the old key offline until the next D1 backup cycle has passed. A restore from before step 4 still needs it.

## Rollback

- **Before step 7:** set the secrets back to the previous step's values and deploy. Values re-wrapped to `k2` stay readable only while `k2` is in the keyring. So, to roll back after step 4, add `"k2":"<new key>"` to `KEK_PII_PREVIOUS` and make `k1` current again.
- **D1:** the job changes only the two ciphertext columns. A Time Travel bookmark taken before step 4 restores them (`D1_RECOVERY.md`), and the keys that wrote them must still be in the keyring.

## Unreadable rows

A row the keyring cannot read is counted in `unreadable` and left as it is. That covers a key id the keyring does not hold, a value written under a key nobody kept, or a tampered value. Its read path already shows it as unavailable. Do not retire a key while such rows exist until the owner decides what happens to each one; the route never shows which rows they are.

## What this does not cover

- `cryptoBox` (`AXAL_ENCRYPTION_SECRET`) and the R2 object key (`KEK_R2`): separate ciphers with their own rules.
- The other column-cipher columns. D10506 lists them in the order they follow, and each needs its own target in the job before step 7.
