/**
 * #10627 — which slot sees which case, in which variant, in which position, and
 * the validator that proves the table keeps every property the guide claims.
 *
 * Fixed before any session. Nine slots of eight views are 72 views over 24
 * cases: three judgments per case. Three cannot be split evenly over two
 * variants, so NO CASE IS BALANCED: each is judged twice in one variant and once in
 * the other. Balance holds one level up, per category and per slot. Order can
 * not be even either with nine slots: five see A first, four see B first.
 *
 * The table was found by a search and is data; `validateAllocation` is what
 * makes it trustworthy. An entry is `<case><variant>`, in viewing order.
 */
import { CASES, CATEGORIES } from './cases.mjs';

export const SLOTS = 9, VIEWS = 8, JUDGMENTS = 3, BLOCK = VIEWS / 2;
export const VARIANTS = Object.freeze(['A', 'B']);
export const SLOT_IDS = Object.freeze(Array.from({ length: SLOTS }, (_, i) => `P${i + 1}`));

const TABLE = Object.freeze({
  P1: 'C05A C09A C17A C01A C15B C23B C03B C07B',
  P2: 'C17B C04B C09B C23B C02A C16A C08A C24A',
  P3: 'C23A C07A C14A C11A C01B C12B C05B C20B',
  P4: 'C02B C11B C15B C20B C19A C22A C13A C05A',
  P5: 'C18A C21A C01A C10A C17B C07B C12B C14B',
  P6: 'C13B C03B C24B C06B C08A C18A C04A C10A',
  P7: 'C21A C19A C06A C15A C16B C04B C24B C09B',
  P8: 'C10B C18B C22B C08B C11A C20A C14A C03A',
  P9: 'C12A C13A C02A C22A C21B C06B C19B C16B',
});

export const ALLOCATION = Object.freeze(Object.entries(TABLE).map(([slot, line]) => Object.freeze({
  slot, views: Object.freeze(line.split(' ').map((v) => Object.freeze({ case: v.slice(0, 3), variant: v.slice(3) }))),
})));

/** Every broken property, in words; an empty list is a valid allocation. */
export function validateAllocation(allocation, cases = CASES) {
  const errors = [];
  const need = (ok, message) => { if (!ok) errors.push(message); };
  const category = new Map(cases.map((c) => [c.id, c.category]));
  const list = Array.isArray(allocation) ? allocation : [];
  need(list.length === SLOTS && SLOT_IDS.every((id, i) => list[i]?.slot === id), `slots must be ${SLOT_IDS[0]} to ${SLOT_IDS.at(-1)}, once each and in order`);
  need(category.size === SLOTS * VIEWS / JUDGMENTS && CATEGORIES.every((c) => cases.filter((x) => x.category === c).length === 4), 'there must be 24 distinct cases, four in each category');

  const judged = new Map(cases.map((c) => [c.id, []]));
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, { A: 0, B: 0, positions: Array(VIEWS).fill(0), first: { A: 0, B: 0 } }]));
  for (const [index, { slot, views }] of list.entries()) {
    if (!Array.isArray(views) || views.length !== VIEWS) { errors.push(`${slot}: must have ${VIEWS} views`); continue; }
    const strange = views.find((v) => !category.has(v?.case) || !VARIANTS.includes(v?.variant));
    if (strange) { errors.push(`${slot}: unknown case or variant ${JSON.stringify(strange)}`); continue; }
    need(new Set(views.map((v) => v.case)).size === VIEWS, `${slot}: sees a case twice`);
    const blocks = [views.slice(0, BLOCK), views.slice(BLOCK)];
    need(blocks.every((b) => b.every((v) => v.variant === b[0].variant)) && blocks[0][0].variant !== blocks[1][0].variant,
      `${slot}: must see four views of one variant, then four of the other`);
    need(blocks.every((b) => new Set(b.map((v) => category.get(v.case))).size === BLOCK), `${slot}: sees a category twice inside one variant`);
    need(new Set(views.map((v) => category.get(v.case))).size === CATEGORIES.length, `${slot}: does not see every category`);
    need(views[0].variant === VARIANTS[index % 2], `${slot}: must see ${VARIANTS[index % 2]} first, so that A-first and B-first slots alternate`);
    views.forEach((v, i) => {
      judged.get(v.case).push({ slot, variant: v.variant, position: i });
      const c = byCategory[category.get(v.case)];
      c[v.variant] += 1; c.positions[i] += 1;
      if (i < BLOCK) c.first[v.variant] += 1;
    });
  }
  for (const [id, seen] of judged) {
    const a = seen.filter((s) => s.variant === 'A').length;
    need(seen.length === JUDGMENTS, `${id}: has ${seen.length} judgments, not ${JUDGMENTS}`);
    need(a >= 1 && a < seen.length, `${id}: is not judged in both variants`);
    need(new Set(seen.map((s) => s.position)).size === seen.length, `${id}: comes at the same position twice`);
  }
  for (const [name, c] of Object.entries(byCategory)) {
    need(c.A === c.B, `${name}: ${c.A} views in A and ${c.B} in B`);
    need(c.positions.every((n) => n === 1 || n === 2), `${name}: must come once or twice at every position`);
    need(c.first.A >= 2 && c.first.B >= 2, `${name}: must come at least twice in each variant before the slot has seen the other one`);
  }
  return errors;
}
