### Research source field review (#10622, D10622)

No page is implemented here: part 3 builds boards FND-I18 to FND-I25 from `researchSourceFieldsApi`
(`frontend/src/lib/api/researchSourceFields.js`). Every route is mounted under `/api/research-source-imports` by
`routes/research_source_fields.ts`, behind #7745's imported gate: reads need a Super Admin, writes the Super Admin write
bar, and every route refuses a support session. Shapes are in `documentation/architecture/decisions/D10622-p1.md`.

| Route | Purpose |
| --- | --- |
| `GET /fields/vocabulary` | States, reasons, destinations, units and limits |
| `GET /fields` | One run and source: reconciled counts, then 100 fields a page |
| `POST /fields/record` | One field with every stored version of it |
| `POST /fields/parse` | Read 25 of a run's records into fields; accepts nothing |
| `POST /fields/decide` | Accept, exclude or reopen up to 100 fields, all or none |
| `POST /fields/column/preview` | What a currency or unit rule would change; writes nothing |
| `POST /fields/column/apply` | The previewed rule as a new dated version |
| `POST /fields/recheck` | Read 100 held fields again; accepted and excluded fields are not read |
| `GET, POST /fields/rights` | One source's store, display, model use and export rights |
| `POST /fields/readers` | Grant or end a Super Admin's raw-value access to a restricted source |
| `POST /fields/restrict` | Mark a source restricted; no route lifts it |
