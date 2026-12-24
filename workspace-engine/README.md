# Coding workspace candidate (D5566)

A separate, disabled preview host for the WorkspaceSpec/ExecutorAdapter contract in D5565. This is not the meeting bot or the v1 deterministic runner. The existing AgentTaskWorkflow remains the task dispatcher, retry authority and usage ledger; it can start, watch and stop a job here (D5566 part 5), but only through a binding that no configuration names.

- `container/` holds the pinned, non-root coding image and one-job materializer.
- `worker/` holds the private Durable Object controller and Cloudflare adapter.
- `test/` holds actual local Docker fixtures and the pinned SBOM/vulnerability scanner.

The candidate configuration is `wrangler.toml`. Both the default and preview flag are off. No main Worker binding or production environment is added. The main Worker now holds the broker this host needs (D5566 part 3), but nothing binds it, so every operation is still refused; do not replace it with an allow-all bridge. The calls and the output check both sides share are in `cloudflare-worker/src/services/agents/workspaceBrokerContract.ts`. A job's code arrives as a Git bundle of the base commit without its history (D5566 part 4). See `documentation/architecture/decisions/D5566.md` for the evidence boundary, integration prerequisites and teardown procedure.

Add another provider through the shared adapter contract, not a second task engine. Never grant the guest a D1, broad object-store, signing, GitHub or provider credential. Hostile coding workloads remain ineligible for this pilot until containment and hosted network/region enforcement have been verified.

The scan denied the earlier candidate for Git 2.54.0; the image now requires Git 2.54.1-r0 or later (D5566 part 2). The image workflow's scan result on the exact commit decides admission, and a denial must not be waived to activate the pilot. The owner's preview setup, inventory and teardown steps are in `documentation/architecture/decisions/D5566-p2.md`.
