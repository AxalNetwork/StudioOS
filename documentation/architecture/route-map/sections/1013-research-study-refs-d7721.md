### Research study references (#7721, D7721)

No page or canvas is implemented here. Every route is mounted under `/api/research/projects` by
`routes/research_study_refs.ts`, owner-scoped through `checkProjectOwner`; each reference is read through its source
module's own rule (`services/studyRefs/`). Client: `frontend/src/lib/api/researchStudyRefs.js`.

| Route | Purpose |
| --- | --- |
| `POST /:uid/study/refs` | Add a reference to a record in another module, pinned to its current version |
| `GET /:uid/study/refs` | The live references, each resolved for the caller (ok, refused, gone, unreadable, not available) |
| `DELETE /:uid/study/refs/:refUid` | Mark a reference removed; the row stays |
