/**
 * D10449 (#10449): every extraction reports how much it kept, and a cut is never reported as complete.
 *
 * The limits are unchanged (40,000 characters, 200 blocks, 4,000 characters a block); what changes is that a cut is
 * counted, the status is `partial`, and the Research library stores such a document as `partial` with a note rather
 * than `indexed`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { MAX_BLOCKS, MAX_BLOCK_CHARS, MAX_MD_CHARS, extractionFrom } from '../src/services/deckExtract.ts';
import { cutCoverageNote, embedAndUpsertById } from '../src/services/vectorize.ts';

const para = (i: number) => `Paragraph ${i}: synthetic deck text about a warehouse robotics startup.`;

test('a short document is ok with full coverage', () => {
  const md = `# Pitch\n\n${para(1)}\n\n\n# Team\n\n${para(2)}`;
  const r = extractionFrom(md);
  assert.equal(r.status, 'ok');
  const c = r.coverage!;
  assert.equal(c.cut, false);
  assert.equal(c.chars_kept, c.chars_converted);
  assert.equal(c.chars_converted, md.length);
  assert.equal(c.blocks_kept, c.blocks_found);
  assert.equal(c.blocks_kept, r.chunks.length);
  assert.equal(c.blocks_shortened, 0);
  assert.equal(cutCoverageNote(c), null);
});

test('text past the character limit is partial, with kept and total counts that add up', () => {
  // About 60,000 characters in paragraphs, under 200 blocks so only the character limit applies.
  const blocks = Array.from({ length: 150 }, (_, i) => `# Section ${i}\n${'word '.repeat(80)}`);
  const md = blocks.join('\n');
  assert.ok(md.length > MAX_MD_CHARS);
  const r = extractionFrom(md);
  assert.equal(r.status, 'partial');
  const c = r.coverage!;
  assert.equal(c.cut, true);
  assert.equal(c.chars_converted, md.trim().length);
  assert.ok(c.chars_kept <= MAX_MD_CHARS && c.chars_kept > 0);
  assert.equal(c.chars_kept, r.markdown.length);
  assert.ok(c.chars_kept < c.chars_converted);
  assert.equal(c.blocks_kept, r.chunks.length);
  assert.ok(c.blocks_found >= c.blocks_kept);
  const note = cutCoverageNote(c)!;
  assert.match(note, new RegExp(`${c.chars_kept.toLocaleString('en-US')} of ${c.chars_converted.toLocaleString('en-US')} characters`));
  assert.match(note, /beyond the size limit/);
});

test('more than 200 blocks is partial, and the dropped blocks are counted', () => {
  // Blocks split on headings or runs of blank lines (unchanged from main), so two blank lines separate them.
  const md = Array.from({ length: 260 }, (_, i) => para(i)).join('\n\n\n');
  assert.ok(md.length < MAX_MD_CHARS, 'the fixture must cut on blocks, not characters');
  const r = extractionFrom(md);
  assert.equal(r.status, 'partial');
  const c = r.coverage!;
  assert.equal(c.blocks_found, 260);
  assert.equal(c.blocks_kept, MAX_BLOCKS);
  assert.equal(r.chunks.length, MAX_BLOCKS);
  assert.equal(c.chars_kept, c.chars_converted, 'no characters were cut');
  assert.match(cutCoverageNote(c)!, /200 of 260 passages/);
});

test('an over-long block is partial, and each shortened block is counted', () => {
  const md = `# A\n${'a'.repeat(MAX_BLOCK_CHARS + 500)}\n# B\n${'b'.repeat(MAX_BLOCK_CHARS + 1)}\n# C\nshort`;
  const r = extractionFrom(md);
  assert.equal(r.status, 'partial');
  const c = r.coverage!;
  assert.equal(c.blocks_shortened, 2);
  assert.equal(c.blocks_found, c.blocks_kept);
  for (const ch of r.chunks) assert.ok(ch.text.length <= MAX_BLOCK_CHARS);
  assert.match(cutCoverageNote(c)!, /2 passages shortened/);
});

test('empty conversion stays empty, with no coverage claim', () => {
  const r = extractionFrom('   \n\n ');
  assert.equal(r.status, 'empty');
  assert.equal(r.coverage, undefined);
  assert.equal(cutCoverageNote(undefined), null);
  assert.equal(cutCoverageNote(null), null);
});

// ---------- the Research library -------------------------------------------------------------------------------

const MIGRATION = readFileSync(new URL('../sql/migrations/213_research_library.sql', import.meta.url), 'utf8');
const coerce = (a: any[]) => a.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));

function libraryEnv(body: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT, role TEXT);`);
  db.exec(MIGRATION);
  db.exec(`INSERT INTO users (id, email, role) VALUES (1, 'a@example.test', 'advisor')`);
  const upserted: any[] = [];
  const env: any = {
    DB: {
      prepare(sql: string) {
        const st = () => db.prepare(sql);
        return {
          bind: (...args: any[]) => ({
            all: async () => ({ results: st().all(...coerce(args)) }),
            first: async () => st().get(...coerce(args)) ?? null,
            run: async () => ({ meta: st().run(...coerce(args)) }),
          }),
          all: async () => ({ results: st().all() }),
          first: async () => st().get() ?? null,
          run: async () => ({ meta: st().run() }),
        };
      },
    },
    FILES: { get: async () => ({ arrayBuffer: async () => new TextEncoder().encode(body).buffer }) },
    VECTORIZE: { upsert: async (vs: any[]) => { upserted.push(...vs); }, deleteByIds: async () => {}, query: async () => ({ matches: [] }) },
    AI: { run: async () => ({ data: [Array.from({ length: 768 }, () => 0.02)] }) },
  };
  db.prepare(`INSERT INTO research_documents (uid, owner_user_id, title, r2_key, content_type)
              VALUES ('u1', 1, 'Doc', 'research/1/u1.md', 'text/markdown')`).run();
  const id = (db.prepare(`SELECT id FROM research_documents WHERE uid='u1'`).get() as any).id;
  return { env, db, id, upserted };
}

const docRow = (db: DatabaseSync, id: number) => db.prepare(`SELECT * FROM research_documents WHERE id = ?`).get(id) as any;
const noteOf = (row: any) => String(row.index_note ?? '');

test('a cut library document is stored partial with a note, never indexed', async () => {
  const body = Array.from({ length: 260 }, (_, i) => para(i)).join('\n\n\n');
  const { env, db, id, upserted } = libraryEnv(body);
  const ok = await embedAndUpsertById(env, 'research_doc' as any, id);
  assert.equal(ok, true, 'every passage was written, so the run is not retried');
  assert.equal(upserted.length, MAX_BLOCKS);
  const row = docRow(db, id);
  assert.equal(row.index_state, 'partial');
  assert.notEqual(row.index_state, 'indexed');
  assert.match(noteOf(row), /Only part of this document was read/);
  assert.match(noteOf(row), /200 of 260 passages/);
});

test('an uncut library document is still indexed', async () => {
  const { env, db, id } = libraryEnv(`# One\n\n${para(1)}\n\n\n# Two\n\n${para(2)}`);
  assert.equal(await embedAndUpsertById(env, 'research_doc' as any, id), true);
  assert.equal(docRow(db, id).index_state, 'indexed');
});
