// D6387: durable reporter state on one operator-pinned issue. The scheduled
// workflow serializes writers. Exact-attempt dispatch never uses this store.
const checkpointMarker = 'studioos-workflow-failure-checkpoint:v1';
const gapTitle = '[alert] workflow failure checkpoint lost';
const bot = 'github-actions[bot]';
const positive = value => Number.isSafeInteger(value) && value > 0;

async function* pages(api, path) {
  for (let page = 1; page <= 20; page++) {
    const rows = await api(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    if (!Array.isArray(rows) || rows.length > 100) throw new Error('invalid_checkpoint_listing');
    yield* rows;
    if (rows.length < 100) return;
  }
  throw new Error('incomplete_checkpoint_listing');
}

export function createIssueCheckpointStore({ api, repository, issueNumber }) {
  if (!/^[1-9][0-9]*$/.test(issueNumber ?? '') || !positive(Number(issueNumber))) {
    throw new Error('checkpoint_issue_not_configured');
  }
  const issues = '/repos/' + repository + '/issues';
  const issuePath = issues + '/' + issueNumber;
  const comments = issuePath + '/comments';
  const gapMarker = '<!-- studioos-workflow-failure-checkpoint-gap:v1 ' + issueNumber + ' -->';
  return {
    async read() {
      const issue = await api(issuePath);
      if (issue?.number !== Number(issueNumber) || issue.pull_request) throw new Error('invalid_checkpoint_issue');
      let found;
      for await (const row of pages(api, comments)) {
        if (row.user?.login !== bot || typeof row.body !== 'string' || !row.body.includes(checkpointMarker)) continue;
        if (found || !positive(row.id)) throw new Error('ambiguous_checkpoint_comment');
        const match = /^<!-- studioos-workflow-failure-checkpoint:v1 (.+) -->$/.exec(row.body);
        if (!match) throw new Error('malformed_checkpoint_comment');
        const state = JSON.parse(match[1]);
        if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('malformed_checkpoint_comment');
        found = { id: row.id, state };
      }
      return found;
    },

    async write(previous, state) {
      if (previous && (state.until < previous.state.until || state.activation !== previous.state.activation ||
          state.recoveryFloor !== previous.state.recoveryFloor)) {
        throw new Error('checkpoint_regression');
      }
      const body = '<!-- ' + checkpointMarker + ' ' + JSON.stringify(state) + ' -->';
      if (Buffer.byteLength(body) > 60_000) throw new Error('checkpoint_comment_too_large');
      const saved = await api(previous ? issues + '/comments/' + previous.id : comments, {
        method: previous ? 'PATCH' : 'POST', body: JSON.stringify({ body }),
      });
      if (!positive(saved?.id) || (previous && saved.id !== previous.id) || saved.user?.login !== bot || saved.body !== body) {
        throw new Error('checkpoint_write_unconfirmed');
      }
    },

    async alertGap(description) {
      for await (const issue of pages(api, issues + '?state=open&labels=ci%2Cobservability')) {
        if (!issue.pull_request && issue.user?.login === bot && issue.title === gapTitle &&
            typeof issue.body === 'string' && issue.body.includes(gapMarker)) return;
      }
      // A lost create response is retried by the next scheduled pass after
      // discovering the issue in the listing. Never re-POST in this pass.
      await api(issues, {
        method: 'POST', body: JSON.stringify({
          title: gapTitle, body: description + '\n\n' + gapMarker, labels: ['ci', 'observability'],
        }),
      });
    },
  };
}
