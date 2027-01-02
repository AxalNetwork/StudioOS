# Getting files back

What to do when files in `studioos-files` are lost or damaged. For the database, start at
[`D1_RECOVERY.md`](D1_RECOVERY.md). How each copy is set up is in [`INCIDENT_RESPONSE.md`](INCIDENT_RESPONSE.md)
(Backups, and "Independent file copy and heartbeat").

**Today (2026-12-24) no member file can be restored.** Both copies are off until the owner and counsel act, so there is
nothing to restore from. The D1 drill that passed on 2026-12-22 restored the database only.

## What is covered

Only files in a record class with a written legal basis and `locked_copy: yes` are ever copied (D6650, D6654). No class
has one yet. A file outside those classes, such as a member's data-room upload, has no copy, and losing the bucket
loses it.

| Copy | Where | Restored with |
|---|---|---|
| Primary | `studioos-backups`, prefix `files-recovery/`, same account | `scripts/file-recovery.py restore` |
| Outside | A bucket outside the production account, encrypted | `scripts/file-recovery-independent.py restore` |

## Before you start

1. **Stop the writers** and restore the database first, by `D1_RECOVERY.md`. File rows in D1 say which files should exist.
2. **Check the erasure ledger is complete.** `record_suppression_ledger` lives in D1. A database restored to an earlier
   time has forgotten every erasure since then, and a file restore would bring those files back. List the erasures made
   after the restore point from the erasure requests on record. If one is missing from the ledger, stop: do not restore
   files until it is back.
3. **Choose the snapshot** by its run id. The heartbeat names the run and its counts.
4. **Use a private machine**, never a workflow. The target holds members' files in the clear.

## Check the snapshot first

`check` reads the whole snapshot, compares every file with its size and SHA-256, and saves nothing. It takes the same
settings as the restore below, without `--target`: put `check` where the command says `restore`.

| Answer | Meaning | Do |
|---|---|---|
| `sound` | Every file a restore would write is good | Restore |
| `not_sound` | `damaged` files came back with other bytes. `unreadable` ones could not be fetched or decrypted | Run it again if files were only unreadable. Then check the other copy and an earlier snapshot |
| `empty` | The snapshot holds no files | Choose another snapshot |
| Any other failure | Nothing was checked | Check the ledger, the run id and the keys |

It counts every bad file, so two snapshots can be compared before one is chosen. Compare `snapshot_at` with the time of
the loss, and `ledger_newest_erasure_at` with step 2 above. Each file is opened in a private temporary folder and removed at once, so
use the same private machine.

## Restore

From the primary copy:

```bash
CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=… \
FILE_RECOVERY_DESTINATION_ACCESS_KEY_ID=… FILE_RECOVERY_DESTINATION_SECRET_ACCESS_KEY=… \
python3 scripts/file-recovery.py restore --run-id <snapshot> --target <new private folder> --d1-database-id <id>
```

From the outside copy, when the production account or its bucket is gone:

```bash
CLOUDFLARE_ACCOUNT_ID=… DR_COPY_ENDPOINT=… DR_COPY_BUCKET=… \
FILE_DR_RESTORE_ACCESS_KEY_ID=… FILE_DR_RESTORE_SECRET_ACCESS_KEY=… \
python3 scripts/file-recovery-independent.py restore --run-id <snapshot> --target <new private folder> \
  --identity <age key file> --ledger-sqlite <local copy of the recovered D1>
```

Use `--d1-database-id <id>` in place of `--ledger-sqlite` when Cloudflare can be reached. `CLOUDFLARE_ACCOUNT_ID` is the
production account's id, used only to check that the outside bucket is not in it. A provider other than R2 also needs
`FILE_DR_EXTERNAL_ACCOUNT_CONFIRMED=true`. The `FILE_DR_RESTORE_*` key is read-only, and no workflow holds the production one.

Both commands read the whole ledger before any file, never fetch an erased one, check every file's size and SHA-256, and
print counts only.

| Answer | Meaning | Do |
|---|---|---|
| `restored`, `failed: 0` | Every file is back or was erased | Check `ledger_newest_erasure_at` (outside copy) against step 2 |
| `incomplete` | A file failed its check and the restore stopped there | Keep the folder for the record, try the other copy or an earlier snapshot in a new folder |
| Any other failure | Nothing was restored | The message is general on purpose. Check the ledger, the run id and the keys |

## Put the files back

**No command does this yet.** The restored files are named by the hash of their key, and the snapshot's manifest holds
the real keys. Before the first live restore someone must build and test a step that:

- writes only a key whose D1 row still exists, and never one in the ledger;
- refuses to replace an object that is already there;
- reads each object back and compares its SHA-256;
- keeps a private list of what it wrote, and prints counts only.

Do not copy files into the live bucket by hand: a wrong key gives one venture another's document.

## After

1. Compare D1 file rows with the objects: rows without an object, and objects without a row.
2. As a member of the venture, open one restored file. As a member of another venture, check that it is refused.
3. Delete the private folder and the key file from the machine. Record the run id, counts, times and who did it.

## Acceptance checklist

Nothing here is ticked by a synthetic test on a developer's machine.

| # | Proof | Who | State on 2026-12-24 |
|---|---|---|---|
| 1 | D1 restore drill passes | owner, dispatched | **Done**, [run 51068875461](https://github.com/AxalNetwork/StudioOS/actions/runs/51068875461): 1,423 table counts match, throwaway database deleted |
| 2 | Outside **preview** bucket, with its writer and reader keys, and `FILE_DR_PREVIEW_ENABLED=true` | owner | Not done |
| 3 | `file-recovery.yml`, mode `synthetic-proof`, passes | owner dispatches | Not run. The one attempt was skipped |
| 4 | One `dr-drill.yml` run where the D1 and file jobs both pass, and its marker says `recovery_proven` | owner dispatches | Not run (#8531) |
| 5 | Suppression drill on the preview D1 skips the erased object | owner dispatches | Not run (#6654) |
| 6 | Counsel records a legal basis for each class to be kept | owner, counsel | Not done (#6650, #6654) |
| 7 | Seven-year lock on `files-recovery/`, then `FILE_RECOVERY_ENABLED=true`, and one snapshot run with a healthy heartbeat | owner | Not done |
| 8 | Outside **production** bucket and `FILE_DR_SECOND_COPY_ENABLED=true`, and one run whose heartbeat says the copy is `verified` | owner | Not done (#6653) |
| 9 | `check` answers `sound` for a production snapshot in each copy | owner or whoever they name | Not done. Built 2026-12-25, run on made-up files only |
| 10 | One whole snapshot restored from each copy to a private machine, with the time taken | owner or whoever they name | Not done |
| 11 | The put-back step built, tested and rehearsed on preview | not assigned | Not started |

Steps 2 to 5 use made-up files. They prove the path, not that members' files are covered. Steps 6 to 11 do that.
