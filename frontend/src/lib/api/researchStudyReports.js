// D7727 (#7727): a study's report — the live assembly, numbered immutable versions, and each version's files.
// Worker: routes/research_study_reports.ts (/api/research/projects), owner only.
//   GET  /research/projects/:uid/study/report                                  the live assembly
//   GET  /research/projects/:uid/study/report/versions                         the versions, newest first
//   POST /research/projects/:uid/study/report/versions                         take the next version (owner in person)
//   GET  /research/projects/:uid/study/report/versions/:version                one version, with later_version_exists
//   GET  /research/projects/:uid/study/report/versions/:version/export.md      that version as Markdown
//   GET  /research/projects/:uid/study/report/versions/:version/evidence.csv   one line per cited item
// Consent to quote, the venture's read check and the data-room rule are applied again at every read and file.
import { api, request } from '../api.js';

const reportPath = (uid) => `/research/projects/${encodeURIComponent(uid)}/study/report`;
const versionPath = (uid, version) => `${reportPath(uid)}/versions/${encodeURIComponent(version)}`;

export const researchStudyReportsApi = {
  live: (uid) => request(reportPath(uid)),
  versions: (uid) => request(`${reportPath(uid)}/versions`),
  /** `{ uid, version, parts }`; 403 `support_read_only`, 409 `project_archived`, 413 `report_part_too_large` with `part`. */
  takeVersion: (uid) => request(`${reportPath(uid)}/versions`, { method: 'POST', body: '{}' }),
  version: (uid, version) => request(versionPath(uid, version)),
  // The Worker names each file `study-report-<project uid>-v<n>`; the fallback, for a response without that header,
  // keeps the same name so two studies' files never collide. `opts.signal` aborts the fetch and saves nothing.
  downloadMarkdown: (uid, version, opts) => api._downloadCsv(`${versionPath(uid, version)}/export.md`, `study-report-${uid}-v${version}.md`, opts),
  downloadEvidenceCsv: (uid, version, opts) => api._downloadCsv(`${versionPath(uid, version)}/evidence.csv`, `study-report-${uid}-v${version}-evidence.csv`, opts),
};
