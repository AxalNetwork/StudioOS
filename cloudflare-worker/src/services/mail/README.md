# Email services (#3547)

Email from the member's own mailbox. Part 1 (D1340, #3548) connects the
mailboxes and sends; part 2 (D1341, #3549) drafts. A draft needs no mailbox,
and mail never goes out on Axal's house token: `../email.ts` stays for system mail.

| File | Purpose |
| --- | --- |
| `accounts.ts` | D1340: `mail_accounts` (migration 647): credentials sealed by `../columnCipher.ts` (the EIN helper) with the row's uid as AAD, the client's view without them, expiry and disconnect; the one-use nonces of a send and an OAuth state (`mail_nonces`). #4654: one state per mailbox: `lifecycle_rev` guards every provider completion (a verify, send or thread read after a disconnect or reconnect changes nothing), a connection is applied only if it started after the last disconnect and not before the one on the row, and a member has one row per provider and normalized address (migration `202611071555_mail_account_lifecycle.sql`, which also merges existing duplicates). |
| `adapters/` | D1340: one `MailAdapter` per provider: `send`, `verify`, `revoke`, and `listThread` where the account can read. |
| `intents.ts` | D1341: what a draft is for, by relationship: one table, no imports, read by the Worker and by the composer (#3552). |
| `contextPack.ts` | D1341: the records a draft may quote for one person (`kind:id`), each read through its module's own read (`../records/read.ts`) or the founder's own engagement rule; a ref the member cannot read is "Record not found." |
| `blocks.ts` | D1341: live update blocks (KPIs, raise status, project progress, interview insights, the one-liner), computed now under each module's gate; nothing recorded is no block. |
| `drafts.ts` | D1341: the draft request, the prompt (the ticked records and the blocks only), the model's `{subject, body}`, and the member's own `mail_drafts` rows (migration 648). D9830 part 2: `family_uid` says which draft a version belongs to, and `draftFamily` names every version of one. `runDraft` runs and stores one draft for the route and for D1343's `mail_draft` MCP tool (`../../mcp/tools/mail.ts`). |
| `sendOps.ts` | D4665 (#4665): a send is an operation with a recorded outcome (`mail_send_ops`, migration 202611071530): admitted before any provider I/O, `pending → accepted / refused / uncertain`, the member's hourly reservation, and the key a replay recovers by. |
| `draftQuote.ts` | D4666 (#4666): the signed quote that binds an estimate to the operation it prices (a hash of the exact prompt, the model, the maximum hold, an expiry), and the check a run must pass before the router reserves anything. |
| `mcpTools.ts` | D1343: the services the MCP tools `mail_context` and `mail_draft` run, handed to `../../mcp/tools/mail.ts` by `index.ts` (`bindMailTools`), so the MCP server, which `auth.ts` reaches, imports none of `services/mail/` (D707's and D714's import guards). |
| `shares.ts` | D1342 (#3550): Network members' address shares (`mail_address_shares`, migration 649). A pair opens on a mutual introduction accept (`askBoth`), or lazily when a member lists their matches; each side shares, declines or revokes on its own; the other's address is served only while both have shared (D414 elsewhere). A match is the person kind `member:<share uid>` in `contextPack.ts`. |
| `profileRecords.ts` | D1348 (#3555): the other profiles' person kinds (`deal`, `holding`, `coinvestor`, `client`, `cohort`, `engagement`, `lead`, `application`, `ticket`), each read under its module's own rule with its sources and `as_of`; `profileOf`, and `caseOnly`, which keeps an admin's pack to the case they hold. |
| `people.ts` | D1348: the People pane, grouped per profile as the canvas draws it, and `markerOf`: "Follow-up due" and "Needs a reply" derived, never stored. |
| `moduleRecipients.ts` | D1345: the LP’s own fund GP (`fund_gp`) and the advisor’s own linked work product client (`work_product`), scoped through their modules for the two retired Messages starters. |

The routes are `../../routes/mail_accounts.ts`, `../../routes/mail_drafts.ts`,
`../../routes/mail_shares.ts` and `../../routes/mail_people.ts` (D1348), all mounted at `/api/mail`. A new provider adds an adapter in `adapters/` and a
row in `adapters/index.ts`. A new person kind goes in `MODULES` in
`contextPack.ts`, with a fixed statement and the module's record spec, and in
`RELATIONSHIP_OF` in `intents.ts`.
