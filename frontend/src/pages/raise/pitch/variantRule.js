// D9787 (#9787, D4839-p2 ⚑ Q3 A) — the page's copy of the Worker's tailoring
// rule (`cloudflare-worker/src/services/decks/variants.ts`: `cleanThesis`,
// `tailorMatch`, `tailorPlan`), so New variant shows the suggested order and the
// match chips before anything is saved. Pure: no request, no model.
//
// KEPT IN STEP BY A TEST. `cloudflare-worker/test/deck_variant_rule_parity_9787.test.ts`
// runs both copies on the same fixtures and fails when they disagree. Change the
// Worker's rule and this copy in one PR.
//
// Accept saves with no `slide_order`, so the Worker works the order out with its
// own copy and keeps the Lead marks; Edit and Discard send an order, and the
// Worker drops them. This copy only draws what Accept will save.

const norm = (v) => v.trim().toLowerCase().replace(/[_\s]+/g, '-');
const list = (v, max = 20) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 60)).slice(0, max) : []);

/** The thesis as the Worker keeps it: three lists of up to 20 entries of up to 60 characters. */
export function cleanThesis(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  return { sectors: list(t.sectors), anti_sectors: list(t.anti_sectors), stages: list(t.stages) };
}

/** The venture against the investor's thesis, as chips. An anti-thesis sector is a conflict chip. */
export function tailorMatch(venture, thesis) {
  const chips = [];
  const sector = venture?.sector ? String(venture.sector) : null;
  if (!sector) chips.push({ kind: 'sector', state: 'not_recorded', value: null, words: 'Sector: Not recorded' });
  else if (thesis.anti_sectors.some((s) => norm(s) === norm(sector))) chips.push({ kind: 'sector', state: 'conflict', value: sector, words: `Their thesis excludes ${sector}` });
  else if (thesis.sectors.some((s) => norm(s) === norm(sector))) chips.push({ kind: 'sector', state: 'match', value: sector, words: `${sector} is in their thesis` });
  else chips.push({ kind: 'sector', state: 'outside', value: sector, words: thesis.sectors.length ? `${sector} is outside their stated sectors` : 'They state no sectors' });
  const stage = venture?.stage ? String(venture.stage) : null;
  if (!stage) chips.push({ kind: 'stage', state: 'not_recorded', value: null, words: 'Stage: Not recorded' });
  else if (!thesis.stages.length) chips.push({ kind: 'stage', state: 'outside', value: stage, words: 'They state no stages' });
  else if (thesis.stages.some((s) => norm(s) === norm(stage))) chips.push({ kind: 'stage', state: 'match', value: stage, words: `${stage} is a stage they invest at` });
  else chips.push({ kind: 'stage', state: 'outside', value: stage, words: `${stage} is outside their stated stages` });
  return chips;
}

const slideText = (s) => JSON.stringify(s ?? '').toLowerCase();

/** The order and emphasis: the title first, then cards that speak to the thesis, then the rest. */
export function tailorPlan(master, thesis) {
  const words = [...thesis.sectors, ...thesis.stages].map((w) => w.toLowerCase()).filter((w) => w.length > 2);
  const idx = master.map((_, i) => i);
  const speaks = (i) => i > 0 && words.some((w) => slideText(master[i]).includes(w));
  const lead = idx.filter(speaks);
  const order = [...(master.length ? [0] : []), ...lead, ...idx.filter((i) => i > 0 && !lead.includes(i))];
  return { slide_order: order, emphasis: Object.fromEntries(lead.map((i) => [String(i), 'lead'])) };
}
