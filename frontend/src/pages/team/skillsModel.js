/**
 * D1612 (#3945, #3952), rebuilt to the v2 boards by #4224 (D4116) — the words
 * and every pure derivation behind Team › Skills: levels and the 8 areas (the
 * /studio radar), filters and sorts, the run cost line, natural fit, the
 * agent's radar, team coverage, assignment groups and the client-side preview
 * of a pasted SKILL.md.
 *
 * v2 has no roles: a skill sits in the area of its taxonomy tags, any skill
 * can go to any agent, and natural fit (the agent's persona's two areas,
 * D4117) only sorts a list. A Worker card still carries the roles it was
 * written for; `fromWorkerSkill` keeps them as `fit`, a hint, never a label.
 *
 * Nothing here reads anything. `fromWorkerLibrary` and `fromWorkerSkillPage`
 * turn the answers of `GET /api/teams/skills` and `GET /api/teams/skills/:uid`
 * (A1, #3951) into the shapes the screens draw.
 */
import { SKILL_AXES, SKILL_AXIS_ORDER } from '../../lib/assessmentMeta.js';
import { SKILL_AREAS, areaOf } from '../../lib/skillAreas.js';

/** The /studio seniority levels, 1–5 (migrations 089/090). Index 0 is "no level". */
export const LEVELS = ['', 'Aware', 'Working', 'Proficient', 'Advanced', 'Expert'];
const LEVEL_KEYS = LEVELS.map((l) => l.toLowerCase());

/** A level as a number 1–5, from a number or a level name; null when it is not one. */
export function levelOf(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 && v <= 5 ? v : null;
  const i = LEVEL_KEYS.indexOf(String(v || '').trim().toLowerCase());
  return i >= 1 ? i : null;
}

/** The 8 radar categories, in the radar's order, with their labels. */
export const CATEGORIES = SKILL_AXIS_ORDER.map((slug) => ({ slug, label: SKILL_AXES[slug] }));
export const categoryLabel = (slug) => SKILL_AXES[slug] || null;

/**
 * v2 (#4224): the 8 areas of the /studio radar, in its order. `key` is the
 * address (`?tab=skills&area=finance`) and the persona's natural fit (D4117);
 * `axis` is the taxonomy's `category_slug`. Both come from the one table the
 * SkillEnergy image and the radar read (`lib/skillAreas.js`).
 */
export const AREAS = SKILL_AREAS.map((a) => ({ key: a.key, axis: a.axis, name: a.name }));

/** The area an address names (`finance`, `finance_ops` or `Finance`); null for anything else, an old role key included. */
export function areaFromParam(v) {
  const a = areaOf(v);
  return a ? AREAS.find((x) => x.key === a.key) : null;
}

/** The areas a skill sits in: each tag's area, once, in the radar's order. */
export function skillAreas(s) {
  const axes = new Set((Array.isArray(s?.taxonomy) ? s.taxonomy : []).map((t) => t?.category_slug));
  return AREAS.filter((a) => axes.has(a.axis));
}

/** SK0: how many of the skills read sit in each area (a skill in two areas counts in both). */
export function areaCounts(skills) {
  const list = Array.isArray(skills) ? skills : [];
  return Object.fromEntries(AREAS.map((a) => [a.key, list.filter((s) => skillAreas(s).some((x) => x.key === a.key)).length]));
}

/**
 * R5 (#4121): a skill's run cost, "$0.04 a run". No mounted Worker route
 * serves the figure yet, so every card reads null and draws "Not recorded",
 * never "$0". The builder of #4121 serves `run_cost_microusd` on the card; a
 * served zero is then a zero.
 */
export function runCostWords(s) {
  const m = s?.run_cost_microusd;
  if (!Number.isFinite(m) || m < 0) return null;
  return `$${(m / 1e6).toFixed(2)} a run`;
}

/** SK3: an agent's run-cost change if it took the skill. Not served yet (#4121), so null: "Not recorded". */
export function costChangeWords(agent) {
  const m = agent?.run_cost_change_microusd;
  if (!Number.isFinite(m)) return null;
  return `${m < 0 ? '−' : '+'}$${(Math.abs(m) / 1e6).toFixed(2)} a run`;
}

/**
 * v2 natural fit: the agent's persona fits one of the skill's areas (D4117's
 * `natural_fit`, two area keys). A hint only: it sorts, it never excludes.
 */
export function naturalFit(agent, skill) {
  const fit = Array.isArray(agent?.persona?.natural_fit) ? agent.persona.natural_fit : [];
  return skillAreas(skill).some((a) => fit.includes(a.key));
}

/**
 * SK3: every agent the read answered, the ones whose persona fits the skill
 * first. A Worker's `role_mismatch` is the D1612 rule v2 drops: it is not a
 * reason to grey an agent out. `personaOf(uid)` finds a persona the
 * assignable read does not carry (the Team's own agents list does).
 */
export function assignRows(agents, skill, personaOf = () => null) {
  return (Array.isArray(agents) ? agents : []).map((a) => {
    const withPersona = a?.persona ? a : { ...a, persona: personaOf(a?.uid) || null };
    const blocked = a?.blocked && a.blocked.code !== 'role_mismatch' ? a.blocked : null;
    // D8768: the Worker's fit (the role it was written for, or the persona's areas) or the persona's, whichever says so.
    return { ...a, persona: withPersona.persona, blocked, fit: !!a?.eligibility?.fit || naturalFit(withPersona, skill) };
  }).sort((x, y) => Number(y.fit) - Number(x.fit));
}

/** A taxonomy chip: "Capital / Network · Proficient" (the canvas's chip), the skill's own name as its title. */
export function tagChip(tag) {
  const level = LEVELS[levelOf(tag?.level) || 0];
  const cat = tag?.category_label || categoryLabel(tag?.category_slug) || tag?.skill_label || null;
  if (!cat || !level) return null;
  return { text: `${cat} · ${level}`, title: tag?.skill_label && tag.skill_label !== cat ? `${tag.skill_label} · ${level}` : undefined };
}

/**
 * D4120: what a skill's SkillEnergy image is drawn from — its slug, and the
 * area and level of its first taxonomy tag. Null when the skill has no tag
 * with both, so a card draws no image rather than a made-up area.
 */
export function energyOf(s) {
  const tag = (Array.isArray(s?.taxonomy) ? s.taxonomy : []).find((t) => SKILL_AXIS_ORDER.includes(t?.category_slug) && levelOf(t?.level));
  const slug = s?.slug || s?.uid;
  if (!tag || !slug) return null;
  return { slug: String(slug), area: tag.category_slug, level: levelOf(tag.level) };
}

export const OUTPUT_KINDS = [['draft', 'A draft for a person to accept'], ['record_change', 'A record change for a person to accept'], ['brief', 'A brief']];
export const outputWords = (s) => s?.output_label || (OUTPUT_KINDS.find(([k]) => k === s?.output_kind) || [])[1] || null;

/** "Used by N agents", the install count; a count the read did not make is null and draws "Not recorded". */
export function usedBy(n) {
  if (!Number.isFinite(n) || n < 0) return null;
  return `${n} ${n === 1 ? 'agent' : 'agents'}`;
}

/** The author line: "By Axal" or "By [Company]". */
export const authorLine = (s) => `By ${s?.author?.kind === 'axal' || s?.scope === 'hq' ? 'Axal' : (s?.author?.name || 'your company')}`;

export const SORTS = [['popular', 'Popular'], ['new', 'New'], ['az', 'A–Z']];

/**
 * The directory's area, search and sort, applied to what the read answered.
 * `area` is an area key or a radar slug. `fit` (a role key) keeps only the
 * skills written for it: the Add-an-agent step, while the Worker still pins a
 * skill to its roles. The tab never filters by it.
 */
export function directory(skills, { area = null, fit = null, q = '', sort = 'popular' } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  let list = (Array.isArray(skills) ? skills : []).filter(Boolean);
  if (fit) list = list.filter((s) => (s.fit || []).includes(fit));
  const a = area ? areaOf(area) : null;
  if (area) list = list.filter((s) => !!a && (s.taxonomy || []).some((t) => t.category_slug === a.axis));
  if (needle) list = list.filter((s) => matchesSkill(s, needle));
  const by = {
    popular: (a, b) => (Number.isFinite(b.used_by) ? b.used_by : -1) - (Number.isFinite(a.used_by) ? a.used_by : -1) || String(a.name).localeCompare(String(b.name)),
    new: (a, b) => String(b.published_at || b.updated_at || '').localeCompare(String(a.published_at || a.updated_at || '')) || String(a.name).localeCompare(String(b.name)),
    az: (a, b) => String(a.name).localeCompare(String(b.name)),
  }[sort] || null;
  return by ? [...list].sort(by) : list;
}

/** "From Axal" and "[Company]'s skills". */
export function groups(list) {
  const axal = list.filter((s) => s.scope === 'hq' || s.author?.kind === 'axal');
  return { axal, company: list.filter((s) => !axal.includes(s)) };
}

/** A possessive for a company name: "[Northwind Labs]’s skills". */
export const companySkillsTitle = (name) => `${name || 'Your company'}’s skills`;

/**
 * The agent's radar as SkillRadar's `skillVector` (slug → 0..5), from A2's
 * `radar.axes`. Null (no skills, or no read) draws "Not recorded"; an axis
 * with no tag is 0 on the drawing only, never listed as a level.
 */
export function radarVector(radar) {
  const axes = Array.isArray(radar?.axes) ? radar.axes : null;
  if (!axes || !axes.some((a) => levelOf(a.level))) return null;
  return Object.fromEntries(SKILL_AXIS_ORDER.map((slug) => [slug, levelOf(axes.find((a) => a.slug === slug)?.level) || 0]));
}

/** The radar's words beside it: the axes with a level, highest first. */
export function radarLines(radar) {
  const axes = Array.isArray(radar?.axes) ? radar.axes : [];
  return axes.map((a) => ({ label: a.label || categoryLabel(a.slug) || a.slug, level: levelOf(a.level) }))
    .filter((a) => a.level).sort((a, b) => b.level - a.level).map((a) => ({ label: a.label, text: LEVELS[a.level] }));
}

/** SK5: the radar after picking `adding` (cards with taxonomy tags), from the agent's radar now. */
export function previewRadar(radar, adding) {
  const now = radarVector(radar) || Object.fromEntries(SKILL_AXIS_ORDER.map((s) => [s, 0]));
  const next = { ...now };
  for (const s of adding || []) for (const t of s.taxonomy || []) {
    const lv = levelOf(t.level);
    if (lv && t.category_slug in next) next[t.category_slug] = Math.max(next[t.category_slug], lv);
  }
  return next;
}

/** SK8: each axis of team coverage, and whether it is a people gap covered only by agents. */
export function coverageRows(axes) {
  return SKILL_AXIS_ORDER.map((slug) => {
    const a = (Array.isArray(axes) ? axes : []).find((x) => x.slug === slug) || {};
    const people = levelOf(a.people_level);
    const agent = levelOf(a.agent_level);
    return { slug, label: a.label || categoryLabel(slug), people: people ? LEVELS[people] : null, agent: agent ? LEVELS[agent] : null, peopleGap: !people && !!agent };
  });
}

export function coverageSummary(rows) {
  const gaps = rows.filter((r) => r.peopleGap);
  if (!gaps.length) return null;
  return `${gaps.length === 1 ? 'One people gap' : `${gaps.length} people gaps`}: ${gaps.map((g) => g.label).join(', ')} ${gaps.length === 1 ? 'is' : 'are'} covered only by an agent.`;
}

/** SK3: agents grouped by company, the projects under each company after its own agents. */
export function assignGroups(agents) {
  const by = new Map();
  for (const a of Array.isArray(agents) ? agents : []) {
    const company = a?.scope?.company_name || 'Your company';
    if (!by.has(company)) by.set(company, []);
    by.get(company).push(a);
  }
  return [...by.entries()].map(([company, list]) => ({
    company,
    agents: [...list].sort((x, y) => (x.scope?.kind === 'project') - (y.scope?.kind === 'project') || String(x.scope?.project_name || '').localeCompare(String(y.scope?.project_name || ''))),
  }));
}

/** An agent's scope line: "Company" or "[Pilot app] · project". */
export const scopeLine = (scope) => (scope?.kind === 'project' ? `${scope.project_name || 'A project'} · project` : 'Company');
/** An agent's scope chip on its profile: "Acme Inc." or "Acme › Pilot app". */
export const scopeChip = (scope) => [scope?.company_name, scope?.kind === 'project' ? scope.project_name : null].filter(Boolean).join(' › ') || null;

/** Why an agent or a skill can't be picked, in words. */
export function blockedWords(blocked) {
  if (!blocked) return null;
  if (blocked.code === 'tool_not_approved') return `Needs the ${blocked.tool?.label || 'a'} read tool, which its sponsor hasn’t approved.`;
  // v2: any skill on any agent. Natural fit sorts; it never blocks.
  if (blocked.code === 'role_mismatch') return null;
  if (blocked.code === 'skill_retired') return 'Axal retired this skill.';
  return skillRefusalWords(blocked.code);
}

// ---------------------------------------------------------------- D8768: one eligibility rule at every picker

/**
 * D8768 (#8768): the six states the Worker's one rule answers (`services/agents/skillEligibility.ts`), each with its
 * own word and glyph (TMS00). The screens never decide a state themselves: they draw what the read says.
 */
export const ELIGIBILITY = Object.freeze({
  listed: { word: 'Listed', glyph: '○', tone: 'draft' },
  published: { word: 'Published', glyph: '●', tone: 'plain' },
  eligible: { word: 'Can attach', glyph: '+', tone: 'go' },
  attached: { word: 'Attached', glyph: '✓', tone: 'done' },
  blocked: { word: 'Blocked by policy', glyph: '⊘', tone: 'warn' },
  unreadable: { word: 'Couldn’t be read', glyph: '?', tone: 'error' },
});
export const ELIGIBILITY_STATES = Object.keys(ELIGIBILITY);

/**
 * A row's eligibility as the Worker said it, or, from a read that predates D8768, derived from its `assigned` and
 * `blocked` fields. A `role_mismatch` from an older Worker is not a block (D4116): fit only sorts.
 */
export function eligibilityOf(row) {
  const e = row?.eligibility;
  if (e && ELIGIBILITY[e.state]) return { state: e.state, code: e.code || null, tool: e.tool || null, fit: !!e.fit };
  if (row?.assigned) return { state: 'attached', code: null, tool: null, fit: !!row?.fit };
  const b = row?.blocked && row.blocked.code !== 'role_mismatch' ? row.blocked : null;
  if (b) return { state: b.code === 'version_not_published' ? 'listed' : 'blocked', code: b.code, tool: b.tool || null, fit: !!row?.fit };
  if (row && row.status && row.status !== 'published') return { state: 'listed', code: 'version_not_published', tool: null, fit: false };
  return { state: 'eligible', code: null, tool: null, fit: !!row?.fit };
}

/** Only `eligible` can be ticked; every other state says why, with its recovery. */
export const canPick = (row) => eligibilityOf(row).state === 'eligible';

/** Why a skill (or an agent) is not eligible, and what to do about it; null when it is. */
export function eligibilityWhy(e, { who = 'its sponsor' } = {}) {
  const x = e?.state ? e : eligibilityOf(e);
  switch (x.state) {
    case 'eligible': case 'published': return null;
    case 'attached': return 'Already attached.';
    case 'listed': return 'Not published yet, so it can’t be attached. Axal publishes a skill only once it passes the golden-case bar.';
    case 'unreadable': return x.code === 'tools_unreadable'
      ? 'Your connected tools couldn’t be read, so whether it can be attached is not known. Try again.'
      : 'This skill couldn’t be read. Try again; it is not offered until it can be.';
    default:
      if (x.code === 'tool_not_approved') return `Needs the ${x.tool?.label || x.tool?.key || 'a'} read tool, which ${who} hasn’t approved. Approve it in Settings › Connected tools, or ask ${who}.`;
      if (x.code === 'capability_missing') return 'Uses a tool this agent has no capability for. HQ grants capabilities in AI agents › Policies.';
      return blockedWords({ code: x.code, tool: x.tool });
  }
}

/** "31 listed · 25 published · 19 can attach · 0 attached · 6 blocked by policy · 0 couldn’t be read"; null without counts. */
export function countsLine(c, { agent = true } = {}) {
  if (!c || !Number.isFinite(c.listed)) return null;
  const parts = [`${c.listed} listed`, `${c.published} published`];
  if (agent) parts.push(`${c.eligible} can attach`, `${c.attached} attached`, `${c.blocked} blocked by policy`);
  else if (Number.isFinite(c.drafts) && c.drafts) parts.push(`${c.drafts} ${c.drafts === 1 ? 'draft' : 'drafts'} (count only)`);
  parts.push(`${c.unreadable} couldn’t be read`);
  return parts.join(' · ');
}

/** TMS01: one area's line from `GET /skills`'s `areas`: "7 listed · 6 published · 1 draft of yours · 14 Axal drafts · 0 unreadable". */
export function areaLine(a) {
  if (!a || !Number.isFinite(a.listed)) return null;
  const parts = [`${a.listed} listed`, `${a.published} published`];
  if (a.drafts_company) parts.push(`${a.drafts_company} ${a.drafts_company === 1 ? 'draft' : 'drafts'} of yours`);
  if (a.drafts_axal) parts.push(`${a.drafts_axal} Axal ${a.drafts_axal === 1 ? 'draft' : 'drafts'} in qualification`);
  parts.push(`${a.unreadable} couldn’t be read`);
  return parts.join(' · ');
}

/**
 * TMS05, TMS08: an empty list said plainly, with the way on. `areas` are the read's per-area counts; `area` the
 * area the picker is filtered to (a taxonomy slug), if any. Never "No other skill of this role yet".
 */
export function emptyEligible({ counts, areas, area = null, q = '' } = {}) {
  if (String(q || '').trim()) return { text: 'No skill matches this search. Your picks are kept.', way: null };
  const name = (slug) => areaOf(slug)?.name || slug;
  const here = area ? (areas || []).find((a) => a.area === area) : null;
  const best = (areas || []).filter((a) => a.eligible > 0 && a.area !== area).sort((x, y) => y.eligible - x.eligible)[0] || null;
  const way = best ? { area: best.area, text: `${name(best.area)} has ${best.eligible} you can attach.` } : null;
  if (here && here.listed && !here.published) return { text: `${name(area)} is a draft-only area: ${here.listed} listed, none published yet. A draft can’t be attached.`, way };
  if (here && !here.listed) return { text: `No skills in ${name(area)} yet.`, way };
  if (counts && counts.published === 0 && counts.listed > 0) return { text: `None of the ${counts.listed} listed skills is published yet. A draft can’t be attached.`, way };
  if (counts && counts.published > 0 && counts.eligible === 0) {
    return { text: `Nothing here can be attached now: ${counts.attached} attached, ${counts.blocked} blocked by policy, ${counts.unreadable} couldn’t be read.`, way };
  }
  return { text: 'No published skill yet.', way };
}

// ---------------------------------------------------------------- D8768 part 3: keyboard, live line and the TMS09 states

/**
 * TMS15's listbox: the row ↑ / ↓ / Home / End move to, from `at` in a list of `n` rows; null for any other key (the
 * caller lets it through). It stops at the ends rather than wrapping, so a screen reader hears the last row twice
 * instead of jumping to the top unannounced.
 */
export function listboxMove(at, key, n) {
  if (!(n > 0)) return null;
  const i = Number.isInteger(at) && at >= 0 && at < n ? at : 0;
  switch (key) {
    case 'ArrowDown': return Math.min(n - 1, i + 1);
    case 'ArrowUp': return Math.max(0, i - 1);
    case 'Home': return 0;
    case 'End': return n - 1;
    default: return null;
  }
}

/**
 * TMS15: Space on a row. Only an `eligible` row is ticked or unticked; any other row stays as it is and says why
 * (its state's word, then the reason and recovery), so a keyboard user hears what a sighted one reads on the row.
 */
export function spaceOnRow(s, picked) {
  const e = eligibilityOf(s);
  const name = s?.name || 'This skill';
  if (e.state === 'eligible') return { tick: true, say: picked?.has?.(s.uid) ? `${name} removed from your picks.` : `${name} picked.` };
  const why = eligibilityWhy(e);
  return { tick: false, say: `${name}: ${ELIGIBILITY[e.state]?.word || 'not available'}.${why ? ` ${why}` : ''}` };
}

/**
 * TMS15's live line, said politely after each search or area change: "3 can attach, 3 blocked in Finance". It counts
 * the rows shown, so it always matches the list a person is looking at.
 */
export function pickerLiveLine(rows, { area = null, q = '' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const n = (st) => list.filter((s) => eligibilityOf(s).state === st).length;
  const where = area ? `in ${areaOf(area)?.name || area}` : 'in all areas';
  const needle = String(q || '').trim();
  const head = `${n('eligible')} can attach, ${n('blocked')} blocked ${where}`;
  const tail = [n('attached') ? `${n('attached')} attached` : null, n('unreadable') ? `${n('unreadable')} couldn’t be read` : null].filter(Boolean);
  return `${head}${needle ? ` for “${needle}”` : ''}${tail.length ? `; ${tail.join(', ')}` : ''}.`;
}

/** TMS09 Loading: the counts line before the read lands. Every figure is "—", never 0. */
export const COUNTS_LOADING = '— listed · — published · — can attach · — attached · — blocked by policy · — couldn’t be read';

/** "10:42", the local time a list was read at; null without a valid time. */
export function readAtWords(at) {
  const d = at instanceof Date ? at : at == null ? null : new Date(at);
  if (!d || Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** TMS09 Offline: what is kept and what waits. `n` picks; `at` when the list was read. */
export function offlineWords(n, at = null) {
  const when = readAtWords(at);
  const picks = n > 0 ? `Your ${n} ${n === 1 ? 'pick is' : 'picks are'} kept; ` : '';
  return `${when ? `The list is from ${when}. ` : ''}${picks}${n > 0 ? 'adding' : 'Adding'} waits until you’re back.`;
}

/** TMS09 Failure: the list could not be read. Never "No skills", and never a guess. */
export const pickerFailureWords = (n = 0) => `Nothing below is a guess, and this isn’t “No skills”.${n > 0 ? ` Your ${n} ${n === 1 ? 'pick is' : 'picks are'} kept.` : ''}`;

/** The refusals a skill can meet between the read and the save: a gate that changed in the meantime (TMS09 race). */
const RACE_CODES = new Set(['skill_suspended', 'skill_retired', 'tool_not_approved', 'capability_missing', 'version_not_published', 'not_found']);

/**
 * TMS09 "Refused at save · race": the Worker refused one picked skill (`skill_uid`) because a gate changed after the
 * list was read. The save is one list, so nothing changed; the refused skill is unticked and the other picks stay
 * for one more Add. Null when the refusal is not about one of `chosen`.
 */
export function raceRefusal(out, chosen) {
  if (!out || out.available || !RACE_CODES.has(out.code) || !out.skill_uid) return null;
  const hit = (Array.isArray(chosen) ? chosen : []).find((s) => s.uid === out.skill_uid);
  if (!hit) return null;
  const why = out.code === 'skill_suspended' ? 'HQ suspended it a moment ago'
    : out.code === 'skill_retired' ? 'Axal retired it a moment ago'
      : out.code === 'tool_not_approved' ? 'a tool it needs is no longer approved'
        : out.code === 'capability_missing' ? 'this agent no longer holds a capability it needs'
          : 'it is no longer published here';
  const rest = chosen.length - 1;
  return {
    uid: hit.uid,
    text: `${hit.name} was not added: ${why} (${out.code}). Nothing changed. ${rest > 0 ? `It is taken out of your picks; Add again for the other ${rest}.` : 'It is taken out of your picks.'}`,
  };
}

/**
 * TMS02's "Your agents" line on a skill's page, from `/skills/:uid/assignable`'s counts (the agents the caller
 * manages): "1 attached · 1 can attach · 1 blocked". Null without counts; "couldn’t be read" only when some could not.
 */
export function yourAgentsLine(c) {
  if (!c || !Number.isFinite(c.eligible) || !Number.isFinite(c.listed)) return null;
  // `countEligibility` over agents: `listed` is every agent judged, one state each.
  const total = c.listed;
  const parts = [`${c.attached} attached`, `${c.eligible} can attach`, `${c.blocked} blocked`];
  if (c.unreadable) parts.push(`${c.unreadable} couldn’t be read`);
  return `Your ${total} ${total === 1 ? 'agent' : 'agents'} · ${parts.join(' · ')}`;
}

/**
 * D8768 part 4 (TMS01): a directory card's agent line, from `GET /skills/yours` (`block`). While it is read the counts
 * are "—", never 0 (TMS09); a failed read says so and guesses nothing; a caller who manages no agent, or a card with no
 * published version, gets no line.
 */
export const CARD_AGENTS_LOADING = 'Your agents · —';
export const CARD_AGENTS_UNREADABLE = 'Which of your agents can take it couldn’t be read';
export function cardAgentsLine(block, s) {
  if (!s || s.status === 'draft' || !(Number(s.version) > 0)) return null;
  if (!block) return CARD_AGENTS_LOADING;
  if (!block.available) return CARD_AGENTS_UNREADABLE;
  if (!(Number(block.value?.agents) > 0)) return null;
  return yourAgentsLine(block.value?.skills?.[s.uid]) ?? null;
}

/**
 * D8768 part 5 (TMS01, owner's answer A of 2026-12-03): the directory's "Show" filter, read from the same
 * `GET /skills/yours` answer as the cards' agent line (`block`). `all` is the library's own list (published, and the
 * caller's drafts); `attach` keeps a published skill at least one of the caller's agents can take (`eligible` > 0);
 * `blocked` keeps one that policy blocks for at least one of them (`blocked` > 0). Until the read answers, when it
 * fails, or when the caller manages no agent, `attach` and `blocked` list nothing and say which (`state`): a skill is
 * never shown as attachable on a guess, and an unjudged skill is left out, not counted.
 */
export const SHOWS = Object.freeze([['all', 'Published and yours'], ['attach', 'Can attach'], ['blocked', 'Blocked']]);
export const showFromParam = (v) => (v === 'attach' || v === 'blocked' ? v : 'all');
export function showState(block) {
  if (!block) return 'loading';
  if (!block.available) return 'unreadable';
  return Number(block.value?.agents) > 0 ? 'ok' : 'no-agents';
}
export function showSkills(list, block, show) {
  const all = Array.isArray(list) ? list : [];
  if (show !== 'attach' && show !== 'blocked') return { list: all, state: 'ok' };
  const state = showState(block);
  if (state !== 'ok') return { list: [], state };
  const key = show === 'attach' ? 'eligible' : 'blocked';
  const counts = block.value?.skills || {};
  return {
    list: all.filter((s) => s && s.status !== 'draft' && Number(s.version) > 0 && Number(counts[s.uid]?.[key]) > 0),
    state,
  };
}
/** The figure beside each Show choice: how many skills it would list, or null ("—") while it cannot be known. */
export function showCount(list, block, show) {
  const r = showSkills(list, block, show);
  return r.state === 'ok' ? r.list.length : null;
}
/** What an empty Show choice says, and where it leads: never "No skills" for a read that did not answer. */
export function showEmptyWords(show, state, where) {
  const blocked = show === 'blocked';
  if (state === 'loading') {
    return blocked
      ? 'Checking which skills policy blocks for your agents. Nothing is shown as blocked until that answers.'
      : 'Checking which of your agents can take each skill. Nothing is shown as able to attach until that answers.';
  }
  if (state === 'unreadable') {
    return blocked
      ? 'Which skills policy blocks for your agents couldn’t be read, so no skill is shown as blocked. Show Published and yours to see every skill.'
      : 'Which of your agents can take each skill couldn’t be read, so no skill is shown as able to attach. Show Published and yours to see every skill.';
  }
  if (state === 'no-agents') return 'You manage no agent in this company, so no skill can be attached by you. Show Published and yours to see every skill.';
  return show === 'attach'
    ? `None of your agents can take a skill ${where}. Blocked shows the ones policy stops, with the reason.`
    : `Policy blocks no skill ${where} for your agents.`;
}

/** TMS08 (owner's Q2 open in D8769; built to option A): the wizard's Next on the Skills step says when it goes on without any. */
export const wizardSkillsNext = (picked) => (picked > 0 ? 'Next: model and cap' : 'Next: model and cap, with no skills');

/** D8768: what a picker's search reads: the name, the job, what it needs and what it proposes. */
export function matchesSkill(s, q) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return true;
  const inputs = Array.isArray(s?.inputs) ? s.inputs.map((i) => i?.field) : [];
  return [s?.name, s?.description, outputWords(s), ...inputs].filter(Boolean).join(' ').toLowerCase().includes(needle);
}

/** A picker's rows: matched by `q`, natural fit first, then the Worker's own order. The picks are never touched. */
export function pickerRows(list, q = '') {
  return (Array.isArray(list) ? list : []).filter((s) => matchesSkill(s, q))
    .map((s, i) => ({ s, i, fit: eligibilityOf(s).fit })).sort((a, b) => Number(b.fit) - Number(a.fit) || a.i - b.i).map((x) => x.s);
}

/** TMS02: "Needs: …" from D4667's inputs; null is "Not recorded", never "nothing". */
export function inputsLine(inputs) {
  if (!Array.isArray(inputs)) return null;
  if (!inputs.length) return 'Nothing recorded';
  return inputs.map((i) => (i.required ? i.field : `${i.field} (optional)`)).join(' · ');
}

/** The Worker's skill refusals in words (A1, A2). */
/** D4533 B1: the longest release note a version keeps (`RELEASE_NOTE_MAX` in the Worker's `skillPublish.ts`). */
export const RELEASE_NOTE_MAX = 2000;

/** A publish's release note: blank is no note (null), never an empty string; too long is told before sending. */
export function releaseNoteBody(text) {
  const note = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (note.length > RELEASE_NOTE_MAX) return { ok: false, problem: skillRefusalWords('release_note_too_long') };
  return { ok: true, note: note || null };
}

export function skillRefusalWords(code, detail) {
  switch (code) {
    case 'not_manager': case 'not_member': return 'Only this team’s editors can do this.';
    case 'write_tool': return 'Write tools aren’t allowed: agents only read.';
    case 'tool_not_read_only': return detail ? `${detail} can change records. Skills may only use read-only tools.` : 'Skills may only use read-only tools: agents only read.';
    case 'needs_approval': return 'A second Super Admin approves this draft before it is published.';
    case 'golden_cases_failing': return 'This draft is below 9 of 10 golden-case runs, so it can’t be published yet.';
    case 'replacement_required': return 'An Axal skill is retired from HQ, with the skill that replaces it.';
    case 'unknown_taxonomy': return 'One of its taxonomy skills is not one of the /studio skills.';
    case 'no_steps': return 'A skill needs at least one step.';
    case 'too_long': return 'This SKILL.md is too long.';
    case 'invalid_skill': return `This skill can’t be saved. ${detail ? `Check ${detail}.` : 'Check each field.'}`;
    case 'name_missing': return 'A skill needs a name.';
    case 'purpose_missing': return 'A skill needs a one-line description.';
    case 'steps_invalid': return 'A skill needs between one and twenty steps, each a short line.';
    case 'tags_invalid': case 'tag_unknown': return 'Pick at least one /studio skill, at a level, to set its area.';
    case 'output_invalid': return 'Choose what the skill produces.';
    case 'skill_md_invalid': return 'That SKILL.md could not be read. It needs frontmatter between --- lines with a name and a description, then the steps.';
    case 'not_editor': return 'Only this skill’s editors can do this.';
    case 'scope_invalid': return 'Skills are written for a company. Open the company’s Team to write one.';
    case 'slug_taken': return 'A skill with that name already exists here.';
    case 'version_changed': return 'Someone published this skill a moment ago. Reload it and try again.';
    case 'skill_retired': return 'Axal retired this skill. It keeps working at its pinned version.';
    case 'skill_suspended': return 'HQ suspended this skill. Agents don’t use it until a fixed version is published.';
    case 'role_mismatch': return 'This agent could not take it yet: the skill is still held to the agents it was written for.';
    case 'tool_not_approved': return detail ? `Needs the ${detail} read tool, which its sponsor hasn’t approved.` : 'That tool is not one its sponsor approved for read-only use.';
    case 'version_not_published': return 'Only a published version can be pinned.';
    case 'release_note_too_long': return `Keep the release note to ${RELEASE_NOTE_MAX} characters.`;
    case 'release_note_invalid': return 'The release note must be text.';
    default: return 'It could not be saved. Try again.';
  }
}

export const PROBLEM_FIELDS = { write_tool: 'tools', unknown_taxonomy: 'taxonomy', missing_taxonomy: 'taxonomy', no_steps: 'steps', too_long: 'markdown', missing_name: 'name' };

const MAX_MD = 32 * 1024;

/** Parses `[a, b]`, `{a: b}` or a bare scalar from one frontmatter line's value. */
function yamlValue(raw) {
  const v = String(raw || '').trim();
  if (v.startsWith('[') && v.endsWith(']')) return v.slice(1, -1).split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  if (v.startsWith('{') && v.endsWith('}')) {
    return Object.fromEntries(v.slice(1, -1).split(',').map((p) => p.split(':').map((x) => x.trim().replace(/^['"]|['"]$/g, ''))).filter((p) => p[0]));
  }
  return v.replace(/^['"]|['"]$/g, '');
}

/** A pasted `taxonomy:` value in words, "capital-network: proficient"; null when it names none. */
function taxonomyText(v) {
  if (Array.isArray(v)) return v.join(', ') || null;
  if (v && typeof v === 'object') return Object.entries(v).map(([k, l]) => `${k}: ${l}`).join(', ') || null;
  return v ? String(v) : null;
}

/**
 * SK4 "Paste a SKILL.md": a preview of what the Worker will parse, so the
 * sheet can show the frontmatter row by row and what will be refused. The
 * text is untrusted data; it is only ever drawn as text. The Worker's import
 * (A1) is the parse that counts; this one never saves anything.
 */
export function parseSkillMd(text) {
  const src = String(text || '');
  const problems = [];
  if (src.length > MAX_MD) problems.push('too_long');
  const m = /^\s*---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n([\s\S]*))?$/.exec(src);
  const front = {};
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const at = line.indexOf(':');
      if (at > 0) front[line.slice(0, at).trim()] = yamlValue(line.slice(at + 1));
    }
  }
  const body = m ? (m[2] || '') : src;
  const steps = body.split(/\r?\n/).map((l) => /^\s*\d+[.)]\s+(.+)$/.exec(l)?.[1]?.trim()).filter(Boolean);
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const tools = list(front.tools);
  const rows = [
    { key: 'name', value: front.name || null, ok: !!front.name },
    { key: 'taxonomy', value: taxonomyText(front.taxonomy), ok: !!taxonomyText(front.taxonomy) },
    { key: 'output', value: front.output || null, ok: !!front.output },
    { key: 'tools', value: tools.join(' · ') || null, ok: tools.every((t) => /\.read$/.test(t)) },
  ];
  if (!front.name) problems.push('missing_name');
  if (!taxonomyText(front.taxonomy)) problems.push('missing_taxonomy');
  if (tools.some((t) => !/\.read$/.test(t))) problems.push('write_tool');
  if (!steps.length) problems.push('no_steps');
  return { front, steps, rows, problems, writeTools: tools.filter((t) => !/\.read$/.test(t)) };
}

/** Words for a preview problem, beside the sheet's Save as draft. */
export function problemWords(code, parsed) {
  if (code === 'write_tool') {
    const t = parsed?.writeTools?.[0];
    return t ? `Write tools aren’t allowed: agents only read. Replace ${t} with ${t.replace(/\.[a-z_]+$/, '.read')}, or remove it.` : skillRefusalWords('write_tool');
  }
  if (code === 'missing_name') return 'It needs a name in its frontmatter.';
  if (code === 'missing_taxonomy') return 'It needs a taxonomy in its frontmatter: at least one /studio skill at a level, which sets its area.';
  return skillRefusalWords(code);
}

/** A safe file name for Download: the skill's slug, else its name, as `<slug>.skill.md`. */
export function skillFileName(s) {
  const base = String(s?.slug || s?.name || 'skill').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'skill';
  return `${base}.skill.md`;
}

/** "Update to v3" when the pinned version is behind the published one. */
export const updateLabel = (s) => (Number.isFinite(s?.pinned_version) && Number.isFinite(s?.current_version) && s.current_version > s.pinned_version ? `Update to v${s.current_version}` : null);

// ── Run cost (D4121, #4121) ───────────────────────────────────────────────────
// A run carries one skill (#3954): a skill costs its tokens on each run that
// uses it, and more skills never make one run dearer. So an agent's cost per
// run is a range, from its cheapest skill's run to its dearest. An estimate the
// Worker could not price is `{ available: false }` and reads "Not recorded";
// no figure here is ever "$0.00" for a price nobody read.

const NOT_RECORDED_COST = 'Not recorded';
/** A persona area key (`personas.ts` AREAS) in words. */
const AREA_WORDS = { product: 'Product', engineering: 'Engineering', design: 'Design', gtm: 'GTM', marketing: 'Marketing', finance: 'Finance', legal: 'Legal', capital: 'Capital' };
export const areaWord = (k) => AREA_WORDS[k] || null;

/** 1240 → "1.2k", 800 → "800". */
export function tokensWord(n) {
  if (!Number.isFinite(n) || n < 0) return null;
  return n >= 1000 ? `${(Math.round(n / 100) / 10).toString()}k` : String(Math.round(n));
}
/** A skill card's line: "+≈1.2k tokens on each run that uses it", or null when it was never measured. */
export const skillTokensLine = (t) => (Number.isFinite(t) ? `+≈${tokensWord(t)} tokens on each run that uses it` : null);

/** A per-run figure: "$0.05", "< $0.01" for a real fraction of a cent, "Not recorded" when unknown. */
export function perRunUsd(v) {
  if (!Number.isFinite(v)) return NOT_RECORDED_COST;
  if (v > 0 && v < 0.005) return '< $0.01';
  return `$${v.toFixed(2)}`;
}
const capWord = (cap) => (Number.isFinite(cap) ? ` · cap $${Number.isInteger(cap) ? cap : cap.toFixed(2)}/month` : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "$0.03–$0.05", or one figure when the cheapest and dearest runs cost the same. */
export function perRunRange(est) {
  const lo = perRunUsd(est?.cheapest?.est_usd_per_run);
  const hi = perRunUsd(est?.est_usd_per_run);
  return lo === hi ? hi : `${lo}–${hi}`;
}

/**
 * The cost line. AG3 and SK5 ("With 4 skills ≈ $0.03–$0.05 per run · cap
 * $20/month") and the profile ("6 skills ≈ $0.03–$0.05 per run · cap $20/month").
 */
export function costLine(est, { lead = 'with' } = {}) {
  if (!est?.available) return `Cost per run: ${NOT_RECORDED_COST}`;
  const n = Number(est.skills) || 0;
  const head = lead === 'with' ? (n ? `With ${plural(n, 'skill')}` : 'With no skills') : (n ? plural(n, 'skill') : 'No skills');
  return `${head} ≈ ${perRunRange(est)} per run${capWord(est.cap_usd)}`;
}

/** SK3: "Ilyse: $0.02 → $0.04 per run with this skill": a run without a skill, then a run with it. */
export function changeLine(name, est, skillUid) {
  const run = (est?.runs || []).find((r) => r.skill_uid === skillUid);
  if (!est?.available || !est.baseline || !run) return `${name}: ${NOT_RECORDED_COST}`;
  return `${name}: ${perRunUsd(est.baseline.est_usd_per_run)} → ${perRunUsd(run.est_usd_per_run)} per run with this skill`;
}

const spread = (h) => (Number.isFinite(h?.areas) && h.areas > 1 ? ` across ${h.areas} areas` : '');

/** AG3 and SK5: "9 skills across 3 areas. Consider adding Ilyse for GTM: a specialist keeps each agent focused." */
export function hintLine(est) {
  const h = est?.hint;
  if (!h) return null;
  const area = areaWord(h.area);
  const head = `${plural(est.skills, 'skill')}${spread(h)}.`;
  if (h.suggest?.name && area) return `${head} Consider adding ${h.suggest.name} for ${area}: a specialist keeps each agent focused.`;
  return `${head} Consider a specialist${area ? ` for ${area}` : ''}: it keeps each agent focused.`;
}

/** SK3: "Kade would have 9 skills across 3 areas. Consider a specialist." */
export function warningLine(name, est) {
  if (!est?.hint) return null;
  return `${name} would have ${plural(est.skills, 'skill')}${spread(est.hint)}. Consider a specialist.`;
}

// ---------------------------------------------------------------- A1's answers (#3951), as the screens draw them

/** A tool key as the chip names it: `mercury.read` → "Mercury", `data_room.read` → "Data room". */
export function toolName(key) {
  const base = String(key || '').replace(/\.[a-z_]+$/i, '').replace(/[_-]+/g, ' ').trim();
  return base ? base[0].toUpperCase() + base.slice(1) : 'Tool';
}

/**
 * One card of `GET /api/teams/skills` (or `skill` of `GET /api/teams/skills/:uid`)
 * as the screens draw it. Its `roles` become `fit`, a hint the tab never
 * prints. A tag's area is the area table's short name.
 */
export function fromWorkerSkill(c) {
  if (!c || typeof c !== 'object') return null;
  const hq = c.scope === 'hq';
  return {
    uid: c.uid, slug: c.slug || null, scope: c.scope, status: c.status,
    version: Number.isFinite(c.version) ? c.version : null,
    author: hq ? { kind: 'axal' } : { kind: 'company', name: typeof c.author === 'string' && c.author ? c.author : null },
    // D8768: the customer's job line (no routing clause, no planning text) where the Worker serves it.
    name: c.name, description: c.job ?? c.purpose ?? c.description ?? null,
    // D8768: what it needs (D4667), null when not recorded; why it cannot be attached at all, and what to take instead.
    inputs: Array.isArray(c.inputs) ? c.inputs.filter((i) => i && typeof i.field === 'string').map((i) => ({ field: i.field, required: i.required !== false })) : null,
    attach_refusal: typeof c.attach_refusal === 'string' ? c.attach_refusal : null,
    alternative: c.alternative && typeof c.alternative.uid === 'string' ? { uid: c.alternative.uid, name: String(c.alternative.name || '') } : null,
    ...(c.eligibility ? { eligibility: eligibilityOf(c) } : {}),
    ...(Array.isArray(c.tools_to_grant) ? { tools_to_grant: c.tools_to_grant.filter((t) => typeof t === 'string') } : {}),
    ...(c.assigned !== undefined ? { assigned: !!c.assigned, pinned_version: Number.isFinite(c.pinned_version) ? c.pinned_version : null, blocked: c.blocked || null } : {}),
    steps: Array.isArray(c.steps) ? c.steps : [],
    tools: (Array.isArray(c.tools) ? c.tools : []).map((t) => (typeof t === 'string' ? { key: t, label: toolName(t) } : t)).filter(Boolean),
    output_kind: c.output_kind || null, output_label: c.output_label || null,
    fit: (Array.isArray(c.roles) ? c.roles : []).map((r) => (typeof r === 'string' ? r : r?.key)).filter(Boolean),
    taxonomy: (Array.isArray(c.tags) ? c.tags : Array.isArray(c.taxonomy) ? c.taxonomy : []).map((t) => ({
      skill_slug: t.slug ?? t.skill_slug, skill_label: t.label ?? t.skill_label ?? null,
      category_slug: t.category ?? t.category_slug ?? null,
      category_label: areaOf(t.category ?? t.category_slug)?.name || null,
      level: t.level,
    })),
    used_by: Number.isFinite(c.used_by) ? c.used_by : null,
    run_cost_microusd: Number.isFinite(c.run_cost_microusd) ? c.run_cost_microusd : null,
    updated_at: c.updated_at || null,
    can_write: !!c.can_write,
    // #5964 (D4538 part 2): the Axal skill and version an extension was copied from; null for a standalone skill.
    based_on: c.based_on && typeof c.based_on === 'object' && typeof c.based_on.skill_uid === 'string'
      ? { skill_uid: c.based_on.skill_uid, version: Number.isSafeInteger(c.based_on.version) ? c.based_on.version : null }
      : null,
    // #5964: a writer's unpublished edits differ from the version shown (the compare page says they are not in it).
    draft_differs: !!c.draft && draftKey(c.draft) !== draftKey(c),
    // #4538 (D4538 part 5): the writer's draft version, sent back as `expected_draft_hash` by the rebase; null for a reader.
    draft_hash: typeof c.draft_hash === 'string' && /^[a-f0-9]{64}$/.test(c.draft_hash) ? c.draft_hash : null,
    // #5964: the role labels, read only by the compare page's Roles part (the tab itself never prints a role).
    role_labels: (Array.isArray(c.roles) ? c.roles : []).map((r) => (typeof r === 'string' ? r : r?.label || r?.key)).filter(Boolean),
  };
}

/** The parts a draft and its published version share, as one comparable value. */
function draftKey(p) {
  const tools = (Array.isArray(p.tools) ? p.tools : []).map((t) => (typeof t === 'string' ? t : t?.key));
  const tags = (Array.isArray(p.tags) ? p.tags : []).map((t) => [t?.slug ?? t?.skill_slug, t?.level]);
  const roles = (Array.isArray(p.roles) ? p.roles : []).map((r) => (typeof r === 'string' ? r : r?.key));
  return JSON.stringify([p.name, p.purpose, p.steps, tools, p.output_kind, tags, roles]);
}

/** `GET /api/teams/skills?company=` → `{ can_edit, figures, skills }`: Axal's and the company's, one list. */
export function fromWorkerLibrary(r) {
  const hq = (Array.isArray(r?.hq) ? r.hq : []).map(fromWorkerSkill).filter(Boolean);
  const co = (Array.isArray(r?.company?.skills) ? r.company.skills : []).map(fromWorkerSkill).filter(Boolean);
  return {
    can_edit: !!r?.company?.can_write,
    // #5964: the company's name, for the compare page's "Why … extended it" and the Extend dialog.
    company_name: typeof r?.company?.name === 'string' ? r.company.name : null,
    figures: { skills: { axal: hq.length, company: r?.company ? co.length : 0 }, agents_with_skills: null, updates_available: null },
    // D8768 (TMS01): per area, listed · published · drafts (counted, never named) · unreadable; null from an older Worker.
    areas: Array.isArray(r?.areas) ? r.areas : null,
    skills: [...hq, ...co],
  };
}

/**
 * D8768: `GET /api/teams/agents/:uid/skills/available` and `GET /api/teams/:scope/:id/skills/eligible` →
 * `{ skills, counts, areas, tools_unreadable }`. Counts a read did not make are null ("Not recorded"), never zeros.
 */
export function fromWorkerEligible(r) {
  return {
    skills: (Array.isArray(r?.skills) ? r.skills : []).map(fromWorkerSkill).filter(Boolean),
    counts: r?.counts && Number.isFinite(r.counts.listed) ? r.counts : null,
    areas: Array.isArray(r?.areas) ? r.areas : null,
    tools_unreadable: !!r?.tools_unreadable,
  };
}

/** `GET /api/teams/skills/:uid` → `{ skill (with markdown and versions), can_edit }`. */
export function fromWorkerSkillPage(r) {
  const skill = fromWorkerSkill(r?.skill);
  if (!skill) return { skill: null, can_edit: false };
  // D4533 B1: the Worker answers each version's note as `release_note` (null: none was written, every version before it).
  const versions = (Array.isArray(r?.versions) ? r.versions : []).map((v) => ({ version: v.version, published_at: v.published_at, note: v.release_note || v.note || null }));
  return { skill: { ...skill, markdown: r.skill.skill_md ?? r.skill.markdown ?? null, versions }, can_edit: skill.can_write };
}
