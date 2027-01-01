/**
 * D8530 part 2 (#10113): the research tables D8530 once listed under Q3 (`left`) belong to a research project, not a
 * venture; the inventory keys them `research_project` and no venture event selects them.
 * Their `project_id` references `research_projects(id)` or `research_studies(project_id)`, so a venture and a research
 * project can share a number without being related. These synthetic fixtures give venture 81 and research project 81
 * different owners and check, from the migrated schema, what each delete reaches. Nothing here deletes by project_id
 * on a venture's behalf; the count below is read-only evidence of what such a delete would reach.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openSchema } from './_schema_once.mjs';
import { RESEARCH_TABLES, VENTURE_SPACE_STORES } from '../src/services/ventureSpaceDataInventory.ts';

const PART2 = readFileSync(new URL('../../documentation/architecture/decisions/D8530-p2.md', import.meta.url), 'utf8');
const PART1 = readFileSync(new URL('../../documentation/architecture/decisions/D8530.md', import.meta.url), 'utf8');
const Q3_TEXT = PART1.slice(PART1.indexOf('\n### Q3 '), PART1.indexOf('\n### Q4 '));
const RESEARCH_PARENTS = new Set(['research_projects', 'research_studies']);

type Db = ReturnType<typeof openSchema>;
const fkOf = (db: Db, t: string) => (db.prepare(`SELECT "table" AS parent, "to" AS col, on_delete FROM pragma_foreign_key_list(?) WHERE "from" = 'project_id'`).all(t) as any[])[0];
const listedLeft = () => VENTURE_SPACE_STORES.filter((s) => s.kind === 'd1_table' && s.answers.hard_delete?.is === 'unspecified'
  && (s.answers.hard_delete as any).question === 'Q3').map((s) => s.name);
const d1 = () => VENTURE_SPACE_STORES.filter((s) => s.kind === 'd1_table' && s.name !== 'projects');

/** A synthetic row with the given project_id: every NOT NULL column without a default gets a value its CHECK accepts. */
function insertSynthetic(db: Db, table: string, projectId: number, n: number) {
  const cols = db.prepare('SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info(?)').all(table) as any[];
  const sql = String((db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table) as any).sql);
  // Each column's own CHECK: the first value of an IN list, and the JSON type it asks for.
  const firstOf = new Map<string, string>();
  for (const m of sql.matchAll(/\b(\w+)\b[^,]*?CHECK\s*\(\s*(\w+)\s+IN\s*\(\s*'([^']+)'/gi)) if (!firstOf.has(m[2])) firstOf.set(m[2], m[3]);
  const jsonType = new Map([...sql.matchAll(/json_type\(\s*(\w+)\s*\)\s*=\s*'(\w+)'/g)].map((m) => [m[1], m[2]]));
  // Where a table's CHECK ties two nullable columns together, the fixture names one (n keeps rows distinct).
  const OVERRIDES: Record<string, Record<string, unknown>> = {
    research_study_links: { question_id: n + 1 },
    research_market_estimates: { currency: 'EUR' },
  };
  const values: Record<string, unknown> = { project_id: projectId, ...(OVERRIDES[table] ?? {}) };
  for (const c of cols) {
    if (c.name in values || c.pk === 1 || !c.nn || c.d != null) continue;
    if (firstOf.has(c.name)) values[c.name] = firstOf.get(c.name);
    else if (/_json$/.test(c.name)) values[c.name] = jsonType.get(c.name) === 'array' ? '[]' : '{}';
    else if (/INT|REAL|NUM/i.test(c.type)) values[c.name] = (n % 30) + 1;
    else values[c.name] = `syn-${table}-${c.name}-${n}`.padEnd(32, 'x').slice(0, 48);
  }
  const keys = Object.keys(values);
  db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => values[k] as any));
}

function fixture() {
  const db = openSchema();
  db.exec(`INSERT INTO founders(id,name,email) VALUES (3,'Venture founder','a@example.test'),(4,'Researcher','b@example.test');
    INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES (701,'a@example.test','[Venture founder]','founder',3,1),
      (702,'b@example.test','[Researcher]','founder',4,1);
    INSERT INTO projects(id,uid,name,founder_id) VALUES (81,'venture-81','Venture 81',3);
    INSERT INTO research_projects(id,uid,owner_user_id,title,question,created_by) VALUES
      (81,'research-81',702,'[Research 81]','Q',702),(9,'research-9',701,'[Research 9]','Q',701);
    INSERT INTO research_studies(project_id,owner_user_id,created_by,venture_project_id) VALUES (81,702,702,NULL),(9,701,701,81);`);
  return db;
}

test('the inventory keys a table to a research project exactly when its project_id points into research, and no venture event selects it', () => {
  const db = fixture();
  try {
    const byParent = d1().filter((s) => RESEARCH_PARENTS.has(fkOf(db, s.name)?.parent)).map((s) => s.name).sort();
    assert.ok(byParent.length > 0, 'sanity: the schema has research-parented tables');
    // A table with a research parent is never listed as a venture's.
    assert.deepEqual(d1().filter((s) => byParent.includes(s.name) && s.keyed_by !== 'research_project').map((s) => `${s.name} (${s.keyed_by})`), [],
      'its project_id is a research project\'s: key it research_project, not a venture');
    assert.deepEqual([...RESEARCH_TABLES].sort(), byParent, 'a table keyed research_project must reference research_projects or research_studies');
    // A research_* table listed as a venture's must prove it: its project_id references projects(id).
    assert.deepEqual(d1().filter((s) => s.name.startsWith('research_') && s.keyed_by !== 'research_project' && fkOf(db, s.name)?.parent !== 'projects')
      .map((s) => s.name), [], 'a research_* table keyed to a venture has no foreign key to projects');
    for (const t of RESEARCH_TABLES) {
      const s = d1().find((x) => x.name === t)!;
      assert.equal(fkOf(db, t).on_delete, 'CASCADE', `${t} is deleted with its research parent`);
      for (const e of ['move', 'archive', 'restore', 'hard_delete'] as const) assert.equal(s.answers[e].is, 'not_applicable', `${t} ${e}`);
      assert.match(PART2, new RegExp('`' + t + '`'), `D8530-p2.md names ${t}`);
      assert.doesNotMatch(Q3_TEXT, new RegExp('`' + t + '`'), `D8530.md Q3 still lists ${t}`);
    }
    const counted = PART2.match(/\((\d+) tables? in research\)/);
    assert.ok(counted, 'D8530-p2.md states the research count');
    assert.equal(Number(counted![1]), RESEARCH_TABLES.length, 'D8530-p2.md: update the research count and list the table under its parent');
    // What Q3 still asks about has no foreign key on project_id at all, and D8530.md counts it.
    assert.deepEqual(listedLeft().filter((t) => fkOf(db, t)), []);
    const q3 = Q3_TEXT.match(/\((\d+) tables\)/);
    assert.equal(Number(q3?.[1]), listedLeft().length, 'D8530.md Q3: update its count');
    const rest = PART2.match(/\((\d+) tables? with no foreign key\)/);
    assert.equal(Number(rest![1]), listedLeft().length, 'D8530-p2.md: update the count of Q3 tables with no foreign key');
  } finally { db.close(); }
});

test('venture 81 and research project 81 are independent: each delete reaches only its own rows', () => {
  const db = fixture();
  try {
    const research = [...RESEARCH_TABLES].sort();
    // research_studies already holds 81 and 9; every other research table gets one row for each project.
    research.filter((t) => t !== 'research_studies').forEach((t, i) => { insertSynthetic(db, t, 81, i); insertSynthetic(db, t, 9, i + 1000); });
    const count = (pid: number) => research.reduce((n, t) => n + Number((db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE project_id = ?`).get(pid) as any).n), 0);
    const per = research.length;
    assert.equal(count(81), per);
    assert.equal(count(9), per);
    db.exec('PRAGMA foreign_keys = ON');
    // Each project_id 81 resolves to research project 81 (other columns' synthetic references are not this test's subject).
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all().filter((r: any) => research.includes(r.table) && RESEARCH_PARENTS.has(r.parent)), []);
    // Every row numbered 81 belongs to the researcher's project, not to venture 81's founder.
    assert.equal((db.prepare('SELECT owner_user_id AS o FROM research_projects WHERE id = 81').get() as any).o, 702);
    // What a delete by project_id on venture 81's behalf would reach: all of research project 81, none of it the venture's.
    assert.equal(count(81), per, 'read-only: a project_id = 81 delete would remove the researcher\'s rows');
    // The venture's own delete: no research row is removed; the study linked to it loses only its link.
    db.exec('DELETE FROM projects WHERE id = 81');
    assert.deepEqual([count(81), count(9)], [per, per]);
    assert.equal((db.prepare('SELECT venture_project_id AS v FROM research_studies WHERE project_id = 9').get() as any).v, null);
    // The research project's own delete cascades its rows, and leaves research project 9's.
    db.exec('DELETE FROM research_projects WHERE id = 81');
    assert.deepEqual([count(81), count(9)], [0, per]);
  } finally { db.close(); }
});
