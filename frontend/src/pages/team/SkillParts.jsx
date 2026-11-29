import React from 'react';
import { Check, Lock } from 'lucide-react';
import { Unrecorded } from '../../ui';
import SkillRadar from '../../components/play/SkillRadar.jsx';
import SkillEnergy from '../../ui/SkillEnergy.jsx';
import { areaVars } from '../../lib/skillAreas.js';
import { BTN_SECONDARY, MONO, MUTED } from './teamUi.jsx';
import { ELIGIBILITY, authorLine, costLine, eligibilityOf, energyOf, hintLine, inputsLine, outputWords, radarLines, runCostWords, skillTokensLine, tagChip, usedBy } from './skillsModel.js';

/**
 * D1612 (#3952), v2 boards by #4224 (D4116) — the pieces every skill screen
 * shares: the taxonomy and tool chips, the energy image, the run cost line
 * and its explainer (SK5), the directory card (SK1), a skill row with its
 * pinned version, and the agent's radar with "Not recorded" when it has no
 * skills.
 */

const CHIP = 'inline-flex min-h-[22px] items-center gap-1 whitespace-nowrap rounded-axal-pill border px-2 text-[11.5px] font-semibold';

export function TaxChips({ tags }) {
  const chips = (Array.isArray(tags) ? tags : []).map((t) => { const c = tagChip(t); return c ? { ...c, area: t?.category_slug } : null; }).filter(Boolean);
  if (!chips.length) return null;
  return (
    <span className="flex flex-wrap gap-1.5" data-testid="skill-tax">
      {chips.map((c) => (
        <span key={c.text} title={c.title} className={`${CHIP} border-axal-lavender-edge bg-axal-lavender text-axal-violet-deep dark:border-violet-800 dark:bg-violet-900/30 dark:text-violet-300`}>
          {c.area ? <AreaDot area={c.area} /> : null}{c.text}
        </span>
      ))}
    </span>
  );
}

/** D4120: an area's colour dot, from the shared tokens (the area chips and the SkillRadar axes use the same table). */
export function AreaDot({ area }) {
  const vars = areaVars(area);
  if (!vars) return null;
  return <span aria-hidden="true" style={vars} className="block size-[7px] shrink-0 rounded-full bg-[var(--area-l)] dark:bg-[var(--area-d)]" data-testid="area-dot" />;
}

/** A read tool as a chip: "Mercury · read", ticked when approved, locked when its sponsor hasn't approved it. */
export function ToolChip({ tool, state }) {
  const label = tool?.label || tool?.key || 'Tool';
  const blocked = state === 'no';
  return (
    <span className={`${CHIP} ${blocked ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200' : 'border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200'}`}
      data-testid="skill-tool" data-state={state || undefined}>
      {state === 'ok' ? <Check size={12} aria-hidden="true" className="text-axal-positive dark:text-emerald-300" /> : null}
      {blocked ? <Lock size={11} aria-hidden="true" /> : null}
      {label} · read
    </span>
  );
}

export function ToolChips({ tools, stateOf }) {
  const list = Array.isArray(tools) ? tools : [];
  if (!list.length) return null;
  return <span className="flex flex-wrap gap-1.5">{list.map((t) => <ToolChip key={t.key || t.label} tool={t} state={stateOf ? stateOf(t) : null} />)}</span>;
}

/** "Used by N agents", or "Not recorded" when the read made no count. */
export function UsedBy({ n }) {
  const words = usedBy(n);
  return <span className={MUTED} data-testid="skill-used-by">Used by {words ? <b className="text-axal-ink dark:text-gray-100">{words}</b> : <Unrecorded />}</span>;
}

/**
 * D4120: a skill's energy image, decorative (`aria-hidden`). A skill with no
 * tag that has both an area and a level draws an empty frame of the same
 * size, never a made-up area.
 */
export function SkillImage({ s, size = 96 }) {
  const e = energyOf(s);
  if (e) return <SkillEnergy {...e} size={size} />;
  return <span aria-hidden="true" className="block shrink-0 rounded-axal-md border border-dashed border-axal-hairline bg-axal-ground/60 dark:border-gray-700 dark:bg-gray-950/60" style={{ width: size, height: size }} data-testid="skill-image-none" />;
}

/** R5 (#4121): "Run cost · $0.04 a run", or "Not recorded" while the figure is not served — never "$0". */
export function CostLine({ s }) {
  const words = runCostWords(s);
  return <span className={MUTED} data-testid="skill-cost">Run cost · {words ? <b className="text-axal-ink dark:text-gray-100">{words}</b> : <Unrecorded />}</span>;
}

/** SK5: what a run costs, inline on Assign (SK3) and on the agent's sheet (AG3). */
export function CostExplainer() {
  return (
    <p className="m-0 rounded-axal-md border border-axal-hairline bg-axal-ground/60 px-3 py-2 text-[12.5px] leading-[1.5] text-axal-ink dark:border-gray-700 dark:bg-gray-950/60 dark:text-gray-200" data-testid="skill-cost-explainer">
      <b>What a run costs.</b> Each time an agent follows a skill, its Team pays for the model’s reading and writing, at that model’s price, within the agent’s monthly cap.
      A skill with more steps or more tools reads more, so it costs more a run. Until runs are measured, the cost reads “Not recorded”.
    </p>
  );
}

const TONE = {
  draft: 'border-dashed border-axal-hairline text-axal-muted dark:border-gray-600 dark:text-gray-400',
  plain: 'border-axal-hairline text-axal-ink dark:border-gray-700 dark:text-gray-200',
  go: 'border-axal-lavender-edge bg-axal-lavender text-axal-violet-deep dark:border-violet-800 dark:bg-violet-900/30 dark:text-violet-300',
  done: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-200',
  warn: 'border-2 border-amber-400 bg-amber-50 text-amber-900 dark:border-amber-600 dark:bg-amber-900/20 dark:text-amber-100',
  error: 'border-2 border-red-300 bg-red-50 text-axal-destructive dark:border-red-800 dark:bg-red-900/20 dark:text-red-300',
};

/** D8768 (TMS00): a state's own word, glyph and border, as the Worker's one rule answered it. */
export function EligibilityChip({ row, e: given }) {
  const e = given || eligibilityOf(row);
  const look = ELIGIBILITY[e.state];
  if (!look) return null;
  return (
    <span className={`${CHIP} ${TONE[look.tone]}`} data-testid="eligibility-chip" data-state={e.state}>
      <span aria-hidden="true">{look.glyph}</span>{look.word}
    </span>
  );
}

/** D8768 (TMS01): Needs, You get and Run cost, each "Not recorded" when the read has no answer, never blank. */
export function JobLines({ s }) {
  const needs = inputsLine(s?.inputs);
  return (
    <span className="flex flex-col gap-0.5 text-[12.5px] text-axal-ink dark:text-gray-200" data-testid="skill-job-lines">
      <span data-testid="skill-needs"><b>Needs:</b> {needs || <Unrecorded />}</span>
      <span><b>You get:</b> {outputWords(s) || <Unrecorded />}</span>
      <CostLine s={s} />
    </span>
  );
}

/** SK1: a directory card: its energy image, name, area chips, tools, run cost and "Used by". */
/** D8768 part 4: `agentsLine` is the card's "Your 3 agents · …" line (`cardAgentsLine`), null for none. */
export function SkillCard({ s, onOpen, onAssign, canAssign, agentsLine = null }) {
  return (
    <article className="flex min-w-0 flex-col gap-2 rounded-axal-lg border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900" data-testid={`skill-card-${s.uid}`}>
      <SkillImage s={s} size={96} />
      <div className="flex items-start gap-2">
        <button type="button" onClick={() => onOpen(s)} className="min-w-0 flex-1 text-left text-[14.5px] font-extrabold text-axal-ink hover:underline dark:text-gray-100" data-testid={`skill-open-${s.uid}`}>{s.name}</button>
        {s.status === 'retired' ? <span className={`${CHIP} border-axal-hairline text-axal-muted dark:border-gray-700 dark:text-gray-400`}>Retired</span> : null}
        {s.status === 'draft' ? <span className={`${CHIP} border-dashed border-axal-hairline text-axal-muted dark:border-gray-600 dark:text-gray-400`}>Draft</span> : null}
        {Number.isFinite(s.version) && s.version > 0 ? <span className={MONO}>v{s.version}</span> : null}
      </div>
      {s.description ? <p className="m-0 text-[12.5px] leading-[1.45] text-axal-ink/90 dark:text-gray-300">{s.description}</p> : null}
      {s.status === 'retired' ? <span className="text-[12px] text-amber-800 dark:text-amber-200" data-testid="skill-retired-line">{s.scope === 'hq' ? 'Axal retired this skill.' : 'Retired.'} Agents still pinned to it keep working at their version.</span> : null}
      <span className={MUTED}>{authorLine(s)}</span>
      <TaxChips tags={s.taxonomy} />
      <ToolChips tools={s.tools} />
      <JobLines s={s} />
      {s.status === 'draft' ? <span className="text-[12px] text-axal-muted dark:text-gray-400" data-testid="skill-draft-why">Not published yet, so it can’t be attached.</span> : null}
      {agentsLine ? <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid={`skill-agents-line-${s.uid}`}>{agentsLine}</span> : null}
      <div className="mt-auto flex items-center gap-2 border-t border-axal-hairline pt-2.5 dark:border-gray-800">
        <span className="min-w-0 flex-1"><UsedBy n={s.used_by} /></span>
        {canAssign && s.status === 'published'
          ? <button type="button" className={`${BTN_SECONDARY} h-8 px-3 text-[12.5px]`} onClick={() => onAssign(s)} data-testid={`skill-assign-${s.uid}`}>Assign</button>
          : <button type="button" className="text-[12.5px] font-semibold text-axal-violet-deep hover:underline dark:text-violet-300" onClick={() => onOpen(s)}>Open</button>}
      </div>
    </article>
  );
}

/** SK4, SK5: a skill in a list, with its pinned version and whatever the screen puts on the right; D8769 part 3: `makes`, what it makes ("Makes a brief"). */
export function SkillRow({ s, version, retired, why, toolState, check, state, makes = null, children }) {
  return (
    <div className="flex items-start gap-2.5 border-t border-axal-hairline py-2.5 dark:border-gray-800" data-testid={`skill-row-${s.uid}`}>
      {check || null}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          <b className="text-[13.5px] text-axal-ink dark:text-gray-100">{s.name}</b>
          {version != null ? <span className={`${CHIP} border-axal-hairline text-axal-ink dark:border-gray-700 dark:text-gray-200`}>v{version}</span> : null}
          {state ? <EligibilityChip e={state} /> : null}
          {state?.fit ? <span className={`${CHIP} border-axal-lavender-edge text-axal-violet-deep dark:border-violet-800 dark:text-violet-300`} data-testid="skill-fit">Natural fit</span> : null}
          {retired ? <span className={`${CHIP} border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200`}>Retired · still pinned</span> : null}
        </span>
        {makes ? <span className="text-[12.5px] text-axal-ink dark:text-gray-200" data-testid="skill-makes">{makes}</span> : null}
        <ToolChips tools={s.tools} stateOf={toolState} />
        {skillTokensLine(s.context_tokens) ? <span className={`${MONO} text-[11.5px] text-axal-muted dark:text-gray-400`} data-testid="skill-tokens">{skillTokensLine(s.context_tokens)}</span> : null}
        {why ? <span className="text-[12px] text-amber-800 dark:text-amber-200" data-testid="skill-why">{why}</span> : null}
      </span>
      {children}
    </div>
  );
}

/**
 * SK4, SK9b: the agent's radar, computed from its skills by the Worker (A2).
 * `vector` null draws the empty ring and "Not recorded", never zeros.
 */
export function AgentRadar({ vector, radar, height = 200, label = 'Computed from its skills.', empty = 'This agent has no skills yet.' }) {
  const lines = radarLines(radar);
  return (
    <div className="flex flex-wrap items-center gap-4" data-testid="agent-radar">
      <div className="relative w-[220px] max-w-full">
        {vector ? <SkillRadar skillVector={vector} height={height} animate={false} />
          : (
            <div className="flex items-center justify-center rounded-full border border-dashed border-axal-hairline text-[13px] text-axal-muted dark:border-gray-600 dark:text-gray-400" style={{ height }} data-testid="agent-radar-none">
              Not recorded
            </div>
          )}
      </div>
      <div className="flex flex-col gap-1.5 text-[12.5px] text-axal-ink dark:text-gray-200">
        <span>{label}</span>
        {vector ? lines.map((l) => <span key={l.label}><b>{l.label}</b> · {l.text}</span>)
          : <span className={MUTED}>{empty}</span>}
      </div>
    </div>
  );
}

/**
 * D4121 (#4121): the run-cost line under the radar (AG3, SK4, SK5): a run
 * carries one skill, so it is a range from the cheapest skill's run to the
 * dearest. The specialist hint shows past 6 skills. `est` is `null` while it is read.
 */
export function RunCostLine({ est, lead = 'with' }) {
  if (est === null) return <p className={`m-0 ${MUTED}`} data-testid="run-cost-line">Working out the cost per run…</p>;
  const hint = hintLine(est);
  return (
    <div className="flex flex-col gap-1" data-testid="run-cost">
      <p className={`m-0 ${MONO} text-[12.5px] text-axal-ink dark:text-gray-100`} data-testid="run-cost-line">{costLine(est, { lead })}</p>
      {hint ? <p role="note" className="m-0 rounded-axal-md bg-axal-lavender px-3 py-2 text-[12.5px] text-axal-violet-deep dark:bg-violet-900/30 dark:text-violet-300" data-testid="run-cost-hint">{hint}</p> : null}
    </div>
  );
}
