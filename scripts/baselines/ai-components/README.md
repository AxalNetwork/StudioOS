# AI component manifests

One JSON file per AI task. Each record is one build's component manifest (D10621): the models and their fallback order,
hashes of the prompt, readers and tools, the class of data, the evaluation cases, the evaluation made on it and the
owner's approval, if any. No prompt text, question, passage or member is in here.

| File | Task |
| --- | --- |
| `research_ask.json` | Research Ask |

`scripts/ai-component-manifest.mjs` prints this build's manifest, compares two, finds the newest approved one and adds a
record. Its header has the command.

- Add records; never edit one. A changed prompt, model, reader or tool is a new digest and a new record.
- A `control` evaluation is a fixed rule's answers. No model ran, and it says nothing about accuracy in production.
- `approval` is written by the owner, on a record whose evaluation is a `reviewed_run` of that same digest.
- A build with no record of its own reads `stale`. That is reported, and stops nothing.
