/** D8062 supersedes D6766. GitHub deletes merged branches, the preview workflow stays read-only. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { BASELINE, diffBaseline, parseBaseline, readLive } from '../../scripts/ops/check-github-admin.mjs';

const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');

test('PR previews still signal closure for Worker cleanup with no repository write grant', () => {
  const preview = parse(read('.github/workflows/pr-preview.yml'));
  assert.ok(preview.on.pull_request.types.includes('closed'));
  assert.deepEqual(preview.permissions, { contents: 'read' });
  for (const [name, job] of Object.entries(preview.jobs)) {
    assert.deepEqual(job.permissions ?? preview.permissions, { contents: 'read' }, name);
  }
  assert.ok(!Object.hasOwn(preview.jobs, 'delete-merged-branch'));
});

test('the admin drift check detects disabled or unreadable native branch cleanup', async () => {
  const { rows } = parseBaseline(read(BASELINE));
  const row = rows.find(r => r.key === 'repo.delete_branch_on_merge');
  assert.equal(row?.expected, 'true');
  const repository = 'example/repository';
  for (const [value, status] of [[true, 'match'], [false, 'drift'], [undefined, 'unreadable']]) {
    const reader = {
      async get(path) {
        if (path === '/repos/' + repository + '/actions/permissions') return { status: 200, body: { enabled: true } };
        if (path === '/repos/' + repository) return { status: 200, body: { delete_branch_on_merge: value } };
        return { status: 404 };
      },
    };
    const live = await readLive({ reader, repository });
    assert.equal(diffBaseline([row], live).results[0].status, status);
  }
});
