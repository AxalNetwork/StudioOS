// D10509 (#10509): the Affinity importer's in-isolate cache of a list's status field belongs to one connection.
// Two members' connections name the same list id; each must be answered from its own account.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { importAffinityList, listAffinityLists } from '../src/integrations/providers/affinity.ts';
import { encryptCredentials } from '../src/integrations/secrets.ts';

const LIST = '77';
const FIELD: Record<string, number> = { 'key-a': 11, 'key-b': 22 };
const env: any = { JWT_SECRET: 'synthetic-secret-for-tests-only-0123456789' };
const rows: Record<number, any> = {
  1: { id: 1, uid: 'int-a', user_id: 1, credentials_enc: await encryptCredentials(env, 'int-a', { api_key: 'key-a' }) },
  2: { id: 2, uid: 'int-b', user_id: 2, credentials_enc: await encryptCredentials(env, 'int-b', { api_key: 'key-b' }) },
};
env.DB = { prepare: () => ({ bind: (id: number) => ({ first: async () => rows[id] ?? null }) }) };

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
let fieldReads: string[] = [];
globalThis.fetch = (async (input: any, init: any) => {
  const url = String(input?.url ?? input);
  const key = atob(String(new Headers(init?.headers).get('authorization')).slice('Basic '.length)).slice(1);
  if (url.endsWith(`/lists/${LIST}/fields`)) {
    fieldReads.push(key);
    return Response.json([{ id: FIELD[key], name: 'Status', dropdown_options: [{ id: 1, text: key }] }]);
  }
  if (url.endsWith('/lists')) return Response.json([{ id: Number(LIST), name: 'Pipeline' }]);
  return Response.json({ list_entries: [] });
}) as typeof fetch;

const importAs = (integrationId: number) => importAffinityList(env, {} as any, integrationId, LIST, {});

test("one connection's status field never answers another's for the same list id", async () => {
  await listAffinityLists(env, 1);
  assert.deepEqual(fieldReads, ['key-a']);
  fieldReads = [];
  await importAs(2);
  assert.deepEqual(fieldReads, ['key-b'], 'the second member reads their own account');
});

test('a connection still reuses its own reading, from the list or from an import', async () => {
  fieldReads = [];
  await importAs(1);
  await importAs(2);
  assert.deepEqual(fieldReads, []);
});
