// Ensure future workflow edits keep remediation privileges out of the scanner's PR jobs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import test from 'node:test'

const workflows = new URL('../../.github/workflows/', import.meta.url)
const read = name => readFileSync(new URL(name + '.yml', workflows), 'utf8')
const reconcile = parse(read('scan-remediation'))

test('only successful main uploads call the local reconciler with its own limited permissions', () => {
  for (const [scanner, job] of [['codeql', 'analyze'], ['semgrep', 'scan']]) {
    const workflow = parse(read(scanner))
    const { remediate, ...otherJobs } = workflow.jobs
    assert.doesNotMatch(JSON.stringify({ ...workflow, jobs: otherJobs }), /SCAN_REMEDIATION_APP_|"actions":"write"/)
    assert.deepEqual(remediate, {
      name: 'Request alert reconciliation',
      needs: ['visibility', job],
      if: "github.repository == 'AxalNetwork/StudioOS' && github.event_name == 'push' && " +
        "github.ref == 'refs/heads/main' && needs.visibility.outputs.upload == 'always'",
      uses: './.github/workflows/scan-remediation.yml',
      permissions: reconcile.jobs.reconcile.permissions,
      secrets: {
        SCAN_REMEDIATION_APP_ID: '${{ secrets.SCAN_REMEDIATION_APP_ID }}',
        SCAN_REMEDIATION_APP_PRIVATE_KEY: '${{ secrets.SCAN_REMEDIATION_APP_PRIVATE_KEY }}',
      },
    })
  }
})

test('reconciliation runs the trusted main revision only and keeps its token out of git', () => {
  const workflow = read('scan-remediation')
  assert.deepEqual(Object.keys(reconcile.on).sort(), ['schedule', 'workflow_call', 'workflow_dispatch'])
  assert.deepEqual(reconcile.on.workflow_call, { secrets: {
    SCAN_REMEDIATION_APP_ID: { required: true },
    SCAN_REMEDIATION_APP_PRIVATE_KEY: { required: true },
    SLACK_GITHUB_WEBHOOK_URL: { required: false },
  } })
  assert.deepEqual(Object.keys(reconcile.jobs), ['reconcile'])
  assert.deepEqual(reconcile.jobs.reconcile.environment, { name: 'scan-remediation', deployment: false })
  assert.equal(reconcile.jobs.reconcile.if.replace(/\s+/g, ' '),
    "github.repository == 'AxalNetwork/StudioOS' && github.ref == 'refs/heads/main' && " +
    "(((github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && " +
    "github.workflow_ref == 'AxalNetwork/StudioOS/.github/workflows/scan-remediation.yml@refs/heads/main') || " +
    "(github.event_name == 'push' && " +
    "(github.workflow_ref == 'AxalNetwork/StudioOS/.github/workflows/codeql.yml@refs/heads/main' || " +
    "github.workflow_ref == 'AxalNetwork/StudioOS/.github/workflows/semgrep.yml@refs/heads/main')))")
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}\n          persist-credentials: false/)
  assert.match(workflow, /group: studioos-code-scanning-remediation\n      cancel-in-progress: false/)
  assert.match(workflow, /GH_TOKEN: \$\{\{ steps\.app\.outputs\.token \|\| github\.token \}\}/)
  assert.match(workflow, /SCAN_ALERT: \$\{\{ inputs\.alert \}\}/)
  assert.match(workflow, /run: node scripts\/scan-remediation\/run\.mjs/)
})

test('S21 reconciliation can update trackers but cannot write code, PRs or security alerts', () => {
  const workflow = read('scan-remediation')
  assert.deepEqual(workflow.match(/^      [\w-]+: (?:read|write)$/gm), [
    '      contents: read',
    '      issues: write',
    '      pull-requests: read',
    '      security-events: read',
  ])
  assert.deepEqual(workflow.match(/^          permission-[\w-]+: (?:read|write)$/gm), [
    '          permission-contents: read',
    '          permission-issues: write',
    '          permission-pull-requests: read',
    '          permission-security-events: read',
    // D8074: the App credential also reads Dependabot and secret-scanning alerts; it writes neither.
    '          permission-vulnerability-alerts: read',
    '          permission-secret-scanning-alerts: read',
  ])
})
