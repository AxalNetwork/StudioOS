// D6716 part 2 (#6716): no question names a country or a kind of company, so none steers a founder to the few the old
// arrays held. Every string of every persona list and question bank is read, on the Worker and in the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';

const COUNTRY = /\b(Delaware|Wyoming|Nevada|Singapore|Estonia|Ireland|France|Germany|Netherlands|Canada|India|Cayman|England|United (?:States|Kingdom)|UK|USA?|EU|LATAM)\b|\bU\.(?:S|K)\./;
const FORM = /\b(C-?\s?Corps?|S-?\s?Corps?|LLCs?|LLPs?|Ltd|Limited company|Pte|PBC|GmbH|SAS|B\.?V|O[ÜU]|Inc)\b/i;
// Not about where to incorporate: a legal test for one country's investors, and the rules an investor or partner knows.
const REVIEWED = ['accreditation', 'investor.sector.fintech_regulatory', 'partner.ma.dd.regulatory_navigation'];

const named = (text) => COUNTRY.test(text) || FORM.test(text);
/** Every string in a value, with the key or id of the question that holds it. */
function strings(value, question = '', seen = new Set()) {
  if (typeof value === 'string') return [{ question, text: value }];
  if (!value || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  const at = value.key || value.id || question;
  return Object.values(value).flatMap((v) => strings(v, at, seen));
}
async function read() {
  const files = ['../../cloudflare-worker/src/personas.ts', '../src/lib/personas.js'];
  for (const dir of ['../../cloudflare-worker/src/services/advisor/banks/', '../src/lib/advisor/banks/']) {
    for (const f of readdirSync(new URL(dir, import.meta.url)).filter((x) => /\.(ts|js)$/.test(x))) files.push(dir + f);
  }
  return (await Promise.all(files.map(async (file) => strings(await import(new URL(file, import.meta.url).href)).map((s) => ({ file, ...s }))))).flat();
}

test('the check knows a country and a kind of company when it reads one', () => {
  for (const text of ['a Delaware C-Corp', 'an LLC', 'Preferred: UK', 'the U.S. market', 'a Pte Ltd', 'a C Corp']) assert.ok(named(text), text);
  for (const text of ['Tell us about your company', 'Incorporation', 'who will use this', 'What kind of company, and where?', 'a sample']) assert.ok(!named(text), text);
});

test('no question names a country or a kind of company, but for the reviewed ones', async () => {
  const all = await read();
  assert.ok(all.length > 2000 && new Set(all.map((s) => s.file)).size > 15, `read ${all.length} strings`);
  const found = all.filter((s) => named(s.text));
  assert.deepEqual(found.filter((s) => !REVIEWED.includes(s.question)), []);
  assert.deepEqual([...new Set(found.map((s) => s.question))].sort(), [...REVIEWED].sort(), 'a reviewed name that no longer names one comes off the list');
});

test('where a founder plans to incorporate is asked in words, the same way on both sides', async () => {
  const [w, f] = await Promise.all([import('../../cloudflare-worker/src/personas.ts'), import('../src/lib/personas.js')]);
  const of = (m) => m.PERSONAS.find((p) => p.id === 'founder_new').follow_up_questions.find((q) => q.key === 'jurisdiction');
  assert.deepEqual(of(w), { key: 'jurisdiction', prompt: 'Where do you plan to incorporate, if you know yet?', type: 'text' });
  assert.deepEqual(of(f), of(w));
});
