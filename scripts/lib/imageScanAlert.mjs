/**
 * D10422 (#10422): the rules for the weekly scan of the container images built from main. Pure: an image and its
 * Trivy JSON report go in, the findings that block it come out; those and the image's open issue give one action.
 * A report this file does not recognise is `unknown`. It never closes an issue and never counts as clean.
 */

/** Issues and comments are public, so only these authors' issues are trusted to be the scan's own. */
const AUTHORS = new Set(['github-actions[bot]', 'guillaumelauzier']);
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
const BLOCKING = new Set(['CRITICAL', 'HIGH']);
const MAX_ROWS = 200;
// GitHub refuses an issue over 65,536 characters. This leaves room for the text around the table.
const MAX_TABLE = 60_000;
export const LABELS = ['ci', 'deps', 'slot:S01', 'state:ready', 'priority:high'];

/**
 * Each image keeps the policy its pull-request workflow applies. `artifact` is the name the scan was given, so a
 * report filed under the wrong image is refused. Both images are Debian; another OS means the scan was incomplete.
 */
export const IMAGES = {
  'meeting-bot': {
    title: 'Meeting bot image', fixableOnly: true, artifact: /^ghcr\.io\/axalnetwork\/studioos\/meeting-bot:sha-[0-9a-f]{40}$/,
    policy: 'HIGH or CRITICAL findings that have a fixed version', source: 'meeting-bot/', gate: 'meeting-bot-image.yml',
  },
  'agent-compute': {
    title: 'Agent compute image', fixableOnly: false, artifact: /^studioos-agent-compute:local$/,
    policy: 'every HIGH or CRITICAL finding, with or without a fixed version', source: 'agent-compute/', gate: 'agent-compute-image.yml',
  },
};

const policyOf = image => {
  if (!Object.hasOwn(IMAGES, image)) throw new Error('image_unknown');
  return IMAGES[image];
};
const unknown = reason => ({ state: 'unknown', reason, findings: [] });
const text = value => typeof value === 'string' && value.trim() !== '';
// These strings come from the image's own packages, so nothing that could leave a code span or a table cell is kept.
const clean = value => value.trim().replace(/[^\w.:+~@/, -]/g, '?').slice(0, 120);

/** `{ state: 'read' | 'unknown', reason, findings }` for one image's scan report, given as the file's text. */
export function readReport(image, raw) {
  const policy = policyOf(image);
  let report;
  try { report = JSON.parse(raw); } catch { return unknown('report_unreadable'); }
  if (report?.SchemaVersion !== 2 || report.ArtifactType !== 'container_image') return unknown('report_unrecognised');
  if (!policy.artifact.test(report.ArtifactName ?? '')) return unknown('report_other_image');
  if (report.Metadata?.OS?.Family !== 'debian') return unknown('os_unrecognised');
  // Trivy lists the OS packages it checked even when none is vulnerable. Without that entry they were not checked.
  if (!Array.isArray(report.Results) || !report.Results.some(r => r?.Class === 'os-pkgs')) return unknown('os_packages_not_scanned');
  const found = new Map();
  for (const result of report.Results) {
    const rows = result?.Vulnerabilities ?? [];
    if (!Array.isArray(rows)) return unknown('findings_unrecognised');
    for (const row of rows) {
      if (!SEVERITIES.includes(row?.Severity) || ![row.VulnerabilityID, row.PkgName, row.InstalledVersion].every(text)) {
        return unknown('findings_unrecognised');
      }
      if (!BLOCKING.has(row.Severity) || (policy.fixableOnly && !text(row.FixedVersion))) continue;
      const finding = {
        severity: row.Severity, id: clean(row.VulnerabilityID), pkg: clean(row.PkgName),
        installed: clean(row.InstalledVersion), fixed: text(row.FixedVersion) ? clean(row.FixedVersion) : null,
      };
      found.set(rowOf(finding), finding);
    }
  }
  const order = f => SEVERITIES.indexOf(f.severity) + ' ' + rowOf(f);
  return { state: 'read', reason: null, findings: [...found.values()].sort((a, b) => (order(a) < order(b) ? -1 : 1)) };
}

const rowOf = f => `| \`${f.pkg}\` | \`${f.installed}\` | ${f.fixed ? `\`${f.fixed}\`` : 'none yet'} | \`${f.id}\` |`;
/** The rows the issue lists: the first ones, up to the row limit and the size limit. */
function shownRows(findings) {
  const rows = [];
  let size = 0;
  for (const row of findings.slice(0, MAX_ROWS).map(rowOf)) {
    size += row.length + 1;
    if (size > MAX_TABLE) break;
    rows.push(row);
  }
  return rows;
}
export const markerOf = image => `<!-- studioos-image-scan:v1 ${image} -->`;

/** The image's own open issue: a trusted author's, opening with the image's marker. The oldest one wins. */
export function issueFor(image, issues) {
  policyOf(image);
  return issues.filter(i => !i.pull_request && i.state === 'open' && AUTHORS.has(i.user?.login) && i.body?.startsWith(markerOf(image)))
    .sort((a, b) => a.number - b.number)[0] ?? null;
}

function bodyOf(image, findings, runUrl) {
  const { title, policy, source, gate } = IMAGES[image];
  const shown = shownRows(findings);
  return [
    markerOf(image),
    `The weekly scan of the ${title.toLowerCase()} built from \`main\` found ${findings.length} blocking finding${findings.length === 1 ? '' : 's'}. ` +
      `This image is blocked by ${policy}, the same rule as \`${gate}\`.`,
    ['| Package | Installed | Fixed in | Advisory |', '| --- | --- | --- | --- |', ...shown].join('\n'),
    ...(findings.length > shown.length ? [`${findings.length - shown.length} more are in the run's report.`] : []),
    `**Next:** raise the package or the base image in \`${source}\`. The scan closes this issue when the image is clean.`,
    `[Latest scan](${runUrl}). Each scan rewrites this text, so keep notes in comments.`,
  ].join('\n\n');
}

/**
 * One action for one image: `open`, `update`, `close`, `none` (clean, and no issue) or `unknown`. `added` holds the
 * findings an update lists for the first time: an edit notifies nobody, so those are worth a comment.
 */
export function decide(image, scan, issue, runUrl) {
  const { title } = policyOf(image);
  if (scan?.state !== 'read') return { action: 'unknown', reason: scan?.reason ?? 'report_unreadable' };
  if (!scan.findings.length) return issue ? { action: 'close', number: issue.number, comment: `The [latest scan](${runUrl}) found nothing that blocks this image.` } : { action: 'none' };
  const body = bodyOf(image, scan.findings, runUrl);
  if (!issue) return { action: 'open', title: `[image scan] ${title} has blocking vulnerabilities`, body, labels: LABELS };
  const added = shownRows(scan.findings).filter(row => !issue.body.includes(row));
  return {
    action: 'update', number: issue.number, body, added: added.length,
    comment: added.length ? `The [latest scan](${runUrl}) lists ${added.length} finding${added.length === 1 ? '' : 's'} this issue did not have.` : null,
  };
}
