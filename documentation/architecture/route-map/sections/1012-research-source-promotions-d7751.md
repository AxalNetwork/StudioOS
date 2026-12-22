### Research source promotions (#7751, D7751)

No page is implemented here, and no client method (#7755 builds FND-I11). Every route is mounted under
`/api/research-source-imports` by `routes/research_source_promotions.ts`, behind #7745's imported gate: reads need a
Super Admin, writes the Super Admin write bar, and every route refuses a support session.

| Route | Purpose |
| --- | --- |
| `GET /promotions/vocabulary` | Refusal codes, cell skips, withdrawal reasons and bounds |
| `GET /promotions/preview` | What each staged record would do; codes, column names and counts, 100 a page; writes nothing |
| `POST /promotions` | Promote 1 to 20 records in one batch; the same key again writes nothing |
| `POST /promotions/undo` | Remove exactly what one record's promotion wrote; refused while anything else names the entry |
| `POST /promotions/withdraw` | Set the list's review to not allowed; deletes nothing |
| `GET /promotions/history` | The append-only trail, newest first |
