/**
 * #10416 (D10416): an agent's custom MCP tool result is capped at `TOOL_RESULT_MAX` UTF-8 bytes, cut on a whole
 * character, and its evidence `bytes` is the whole result's encoded length. ASCII, two-, three- and four-byte text,
 * each at 8,191, 8,192 and 8,193 encoded bytes of JSON.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/agent_tool_result_bytes_10416.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { AGENT } from './_agent_engine_fixture.ts';
import { fundWorld } from './_skill_fund_fixture.ts';
import { capResult, readTools, TOOL_RESULT_MAX, utf8Prefix } from '../src/services/agents/agentTools.ts';

after(removeMigratedDatabases);

const enc = new TextEncoder();
const strict = new TextDecoder('utf-8', { fatal: true });
const bytesOf = (s: string) => enc.encode(s).length;
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** A string whose JSON (quotes included) is exactly `total` UTF-8 bytes: as many `ch` as fit, then ASCII padding. */
function exactly(ch: string, total: number): string {
  const w = bytesOf(ch);
  const k = Math.floor((total - 2) / w);
  const s = ch.repeat(k) + 'a'.repeat(total - 2 - k * w);
  assert.equal(bytesOf(JSON.stringify(s)), total);
  return s;
}

test('capResult: at most 8,192 UTF-8 bytes, whole characters only, and truncated only when cut', () => {
  // Mutations checked: the comparison back to `text.length` → the 8,193-byte multibyte results pass uncut; the cut
  // back to `text.slice(0, TOOL_RESULT_MAX)` → the cut text is over 8,192 bytes, and for 😀 it can end on half a pair.
  assert.equal(TOOL_RESULT_MAX, 8192);
  for (const ch of ['a', 'é', '€', '😀']) {
    for (const total of [TOOL_RESULT_MAX - 1, TOOL_RESULT_MAX, TOOL_RESULT_MAX + 1]) {
      const s = exactly(ch, total);
      const out = capResult(s) as any;
      const label = `${ch} at ${total} bytes`;
      if (total <= TOOL_RESULT_MAX) {
        assert.equal(out, s, `${label}: kept whole`);
        continue;
      }
      assert.equal(out.truncated, true, `${label}: marked truncated`);
      const b = bytesOf(out.text);
      assert.ok(b <= TOOL_RESULT_MAX, `${label}: ${b} bytes`);
      assert.ok(b > TOOL_RESULT_MAX - 4, `${label}: cut no more than one character short (${b})`);
      assert.ok(!LONE.test(out.text), `${label}: a surrogate pair was split`);
      assert.ok(!strict.decode(enc.encode(out.text)).includes('�'), `${label}: decodes cleanly`);
      assert.ok(JSON.stringify(s).startsWith(out.text), `${label}: a prefix of the JSON`);
    }
  }
});

test('utf8Prefix ends on a character boundary at every limit around a four-byte character', () => {
  const s = 'ab😀c';
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((n) => utf8Prefix(s, n)), ['', 'a', 'ab', 'ab', 'ab', 'ab', 'ab😀', 'ab😀c']);
});

test('evidence: bytes is the encoded length of the whole result, and complete follows it', async () => {
  // Mutation checked: `bytes` back to `JSON.stringify(...).length` → the multibyte cases read their UTF-16 length.
  const f = fundWorld({ skillTools: ['read_ledger'] });
  try {
    f.w.env.CUSTOM_MCP_ENABLED = 'true';
    const SRV = 'c'.repeat(32);
    const cfg = { pattern: 'mcp', url: 'https://cccc.example/mcp', hosts: ['cccc.example'], accepted_scopes: [], approved: { read_ledger: 'f'.repeat(64) }, drift: [] };
    f.w.db.prepare(`INSERT INTO integrations (uid, user_id, provider_key, display_name, status, auth_type, config_json, capabilities_json, scopes_json)
      VALUES (?, 10, ?, 'Ledger', 'active', 'mcp_oauth', ?, '[]', '[]')`).run(SRV, `custom:${SRV}`, JSON.stringify(cfg));
    f.w.db.prepare('UPDATE team_agents SET tool_grants_json = ? WHERE id = ?').run(JSON.stringify([{ integration_uid: SRV, tool: 'read_ledger' }]), AGENT);
    const agent = f.w.db.prepare('SELECT * FROM team_agents WHERE id = ?').get(AGENT) as any;
    for (const [ch, total] of [['€', TOOL_RESULT_MAX], ['€', TOOL_RESULT_MAX + 1], ['😀', TOOL_RESULT_MAX + 1]] as const) {
      const value = exactly(ch, total);
      const deps = { call: (async () => ({ untrusted: true, data: value })) as any };
      const out: any = await readTools(f.w.env, agent, [{ integration_uid: SRV, tool: 'read_ledger', arguments: {} }], `exec-${total}`, deps);
      assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
      const e = out.evidence[0];
      assert.equal(e.bytes, total, `${ch} at ${total}`);
      assert.equal(e.complete, total <= TOOL_RESULT_MAX, `${ch} at ${total}: complete`);
    }
  } finally { f.w.close(); }
});
