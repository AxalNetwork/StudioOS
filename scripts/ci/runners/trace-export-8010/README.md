# Trace-export contract fixtures (D8010)

The #8010 child's own folder: the deterministic **synthetic** fixture set for
the D8010 trace-export contract and a prototype consumer of the offer the
exporter publishes. Nothing here runs on a runner, calls the engine or is
imported by the supervisor, the workflow or the acceptance verifier.

| File | Purpose |
| --- | --- |
| `fixtures.mjs` | The fixture set: 17 USTAR archive vectors, 34 offer vectors (written by the real `../trace-exporter.mjs` from a synthetic archive, then changed one way each) and 11 outcome vectors. |
| `offer-validator.mjs` | Prototype consumer: checks one `ready` offer against the expected receipt (candidate SHA, plan digest, logical shard, child run and attempt, generation), the sealed inventory, sizes and digests; refuses a second offer for the same logical result; maps the supervisor outcome and the offer check to what an acceptance verifier may conclude. |
| `consume-fixtures.mjs` | Runs every vector and prints the matched count; `--write <new-dir>` writes the archive vectors and a SHA-256 manifest, refusing an existing directory. |

Rules for adding here:

- Every fixture is synthetic and says so. No file here may claim live export,
  host-loss cleanup, native qualification or pilot acceptance.
- Reuse the exporter's reader, limits and envelope. Do not add a trace parser
  or a second result ledger; trace files stay opaque bytes.
- A new vector names the exact answer it expects, and
  `frontend/test/runner_trace_export_8010.test.mjs` pins the counts.
- Integration into the supervisor (S09) and the acceptance verifier (s38)
  happens in their files, not here.

Run: `node scripts/ci/runners/trace-export-8010/consume-fixtures.mjs`.
