# Split guard ledgers

These reviewed records are committed inputs, not generated build output. New
entries require the same review as before the split. Never rewrite another
feature's file to add your own entry.

| Directory | Record |
| --- | --- |
| `auth-inventory/` | One JSON map per route family; see its README for states and seeding. |
| `sql-prepare/` | One JSON map per Worker source file; new interpolation sites still fail. |
| `company-scope/` | One JSON map per route family: every route that reads the selected company, filter or target (D8526). |
| `ai-components/` | One JSON ledger per AI task: recorded component manifests, their evaluation and approval (D10621). |
| `test-collection.json` | Test files and browser specs nothing runs, each with why; `check-test-collection.mjs` fails on an unlisted one and on a stale entry (#9035). |
| `upload-intake.json` | Every place the Worker takes in a file: covered by the pilot refusal, exempt with why, or open (D11103). `cloudflare-worker/test/upload_intake_inventory_11103.test.ts` fails on an unlisted one and on a stale entry. |
