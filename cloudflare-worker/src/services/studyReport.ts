/**
 * D7727 (#7727): a study's report, assembled from stored rows only. No model runs here.
 *
 * ASSEMBLY. `assembleStudyReport` builds the parts in `STUDY_REPORT_PARTS` order from the study's own tables and,
 * for every record another module holds, through that module's resolver in `services/studyRefs/` (one resolve per
 * kind), so each module's access rule runs once, in its own file. A field a store does not record is not invented:
 * a part with nothing stored is `not_recorded`, and a date the source did not give is null and prints as such.
 *
 * THE STORED FORM IS SAFE TO KEEP. What `assembleStudyReport` returns is what a version freezes, and it never holds:
 *   - a quote's words: a quote is `{ ref_id, digest }`, the digest of the interview's key and the words, so withdrawn
 *     consent leaves nothing behind in an immutable row;
 *   - a passage of a granted data-room document (D6869): its citation is the title only;
 *   - an interview note, transcript, interviewee name or company: the interview resolver never returns them.
 *
 * READ AGAIN AT EVERY READ AND EXPORT. `presentStudyReport` runs on the live assembly and on every frozen version:
 *   - customer evidence is served only while the reader passes the venture's board-read check (`canReadBoard`), and
 *     the entry plan only while the reader passes `canAccessProject`; otherwise the part is withheld with its reason;
 *   - each quote is read again through the interview resolver (consent applied in SQL, D7722) and printed only when
 *     the interview still gives those words with consent; otherwise the withheld sentence;
 *   - a citation of a document that is now a data-room reference loses its passage, and so does a citation of a
 *     document that no longer exists (an own upload deleted after the version was taken): it reads title only.
 * `exportRights` reads #7716's typed `export_allowed` field when a file is written; a source that bars export has its
 * values left out of both files, wherever they are printed, and is listed as withheld, named. A version also keeps what
 * the field said when it was taken, so a right widened later changes nothing already issued (D10614 part 6).
 */
import type { Env, User } from '../types';
import { readBriefSections } from '../routes/research_project_briefs';
import { studyQuestionResponse } from '../routes/research_study_questions';
import { canReadBoard } from '../routes/_founder_validate_helpers';
import { payback } from '../routes/research_study_venture';
import { canAccessProject } from './projectAccess';
import { resolveStudyRefs, studyRefKind } from './studyRefs/registry';
import { changeMarker, ventureById } from './studyRefs/validate';
import { ALTERNATIVE_TEXT_FIELDS, PRICE_LINE_TERMS } from './studyRefs/competitor';
import type { StoredStudyRef, StudyRefResolution } from './studyRefs/types';
import { studyCompleteness, studyNeedsReview } from './studyStatus';
import { EXPORT_COLUMNS } from './researchObservations';
import { FORMULA_VERSION, SIZING_LIMITATION, TOP_DOWN_KEY, observationIdsOf, scenarioRaw, sensitivity, sizeMarket } from './marketSizing';

/** The report's parts, in the order the issue gives them. One stored row each. */
export const STUDY_REPORT_PARTS = ['scope', 'decision', 'questions', 'findings', 'observations', 'sizing', 'alternatives',
  'customer_evidence', 'entry_plan', 'brief', 'completeness', 'needs_review'] as const;
export type StudyReportPart = (typeof STUDY_REPORT_PARTS)[number];
/** The most one part may hold, in bytes of its JSON (the column's CHECK says the same). Over it, the take is refused. */
export const STUDY_REPORT_PART_BYTES_MAX = 262_144;
/** The brief's eight headings, as `ProjectBrief.jsx` draws them; `study_report_brief_headings_7727.test.mjs` pins them. */
export const BRIEF_HEADINGS = ['Executive summary', 'Key findings', 'Market context', 'Company comparison',
  'Risks and uncertainty', 'Open questions', 'Sources', 'Methodology'] as const;
export const REVIEWED_LABEL = 'Marked reviewed by the author';
export const NOT_RECORDED = 'Not recorded';
export const WITHHELD_QUOTE = 'Quote withheld: the interview no longer agrees to be quoted with these words, or it can no longer be read.';
export const EADWYN_LABEL = 'Eadwyn’s interpretation';

type Data = Record<string, unknown>;
type Project = { id: number; uid: string; title: string; question?: string | null; objective?: string | null; scope?: string | null; exclusions?: string | null };
type RefRow = StoredStudyRef & { uid: string; topic: string; label: string; segment_id: number | null; removed_at: string | null };
export type StoredPart = { part: StudyReportPart; body: Data };

const notRecorded = (reason?: string) => ({ state: 'not_recorded', ...(reason ? { reason } : {}) });
const parseJson = (v: unknown) => { if (v == null) return null; try { return JSON.parse(String(v)); } catch { return null; } };
const all = async <T>(stmt: D1PreparedStatement) => ((await stmt.all<T>()).results ?? []) as T[];
const quoteDigest = (sourceKey: string, words: string) => changeMarker({ source_key: sourceKey, words });

/** Each resolved reference as the report may print it. A reference the reader may not read is its uid, kind and state. */
function refEntry(r: RefRow, res: StudyRefResolution | undefined) {
  const state = r.removed_at ? 'reference_removed' : res?.state ?? 'unreadable';
  if (state !== 'ok' || res?.state !== 'ok') return { ref_uid: r.uid, kind: r.kind, state: state === 'refused' ? 'no_longer_readable' : state };
  return { ref_uid: r.uid, kind: r.kind, state: 'ok', label: res.label, pinned_version: res.pinned_version,
    current_version: res.current_version, is_current: res.current_version === res.pinned_version };
}

// ── Assembly ────────────────────────────────────────────────────────────────

export async function assembleStudyReport(env: Env, viewer: User, project: Project): Promise<StoredPart[]> {
  const pid = project.id;
  const study = await env.DB.prepare(`SELECT product, product_boundary, business_model, decision, horizon_months, origin_market_name,
      origin_tracked_sector, venture_project_id FROM research_studies WHERE project_id = ?`).bind(pid).first<Data>();
  const refs = await all<RefRow>(env.DB.prepare(`SELECT id, uid, owner_user_id, kind, source_key, venture_project_id, pinned_version,
      pinned_summary, topic, label, segment_id, removed_at FROM research_study_refs WHERE project_id = ? ORDER BY id`).bind(pid));
  const live = refs.filter((r) => !r.removed_at);
  // One registry pass over every live reference: each kind's own rule, once.
  const answers = await resolveStudyRefs(env, viewer, live);
  const ventureId = study?.venture_project_id == null ? null : Number(study.venture_project_id);

  const parts: Record<StudyReportPart, Data> = {
    scope: await scopePart(env, project, study),
    decision: await decisionPart(env, pid, study, refs, answers),
    questions: await questionsPart(env, pid, study, refs, answers),
    findings: await findingsPart(env, pid, viewer),
    observations: await observationsPart(live, answers),
    sizing: await sizingPart(env, live, answers),
    alternatives: await alternativesPart(env, pid, study, refs, answers),
    customer_evidence: await customerEvidencePart(env, viewer, pid, ventureId, live, answers),
    entry_plan: await entryPlanPart(env, viewer, ventureId, live, answers),
    brief: await briefPart(env, pid),
    completeness: study ? { state: 'recorded', ...(await studyCompleteness(env, pid)) } : notRecorded('No study recorded'),
    needs_review: study ? await studyNeedsReview(env, viewer, pid) : notRecorded('No study recorded'),
  };
  const out = STUDY_REPORT_PARTS.map((part) => ({ part, body: parts[part] }));
  // What each source's export right says today, kept beside the figures it covers.
  const { sources } = await exportRights(env, out);
  for (const { part, body } of out) {
    if ((part === 'observations' || part === 'sizing') && body.state === 'recorded') {
      body.export_at_issue = Object.fromEntries([...sources].map(([id, src]) => [id, src.withheld == null]));
    }
  }
  return out;
}

async function scopePart(env: Env, project: Project, study: Data | null) {
  const segments = study ? await all<Data>(env.DB.prepare(`SELECT uid, name, buyer, end_user, budget_holder, purchasing_unit, statistical_unit,
      industry_scheme, industry_codes_json, size_band, customer_countries_json, exclusions, beachhead, sample_note, sample_limits
      FROM research_study_segments WHERE project_id = ? AND archived_at IS NULL ORDER BY position, id`).bind(project.id)) : [];
  return {
    state: 'recorded',
    project: { title: project.title, question: project.question ?? null, objective: project.objective ?? null, scope: project.scope ?? null,
      exclusions: project.exclusions ?? null },
    study: study ? { product: study.product ?? null, product_boundary: study.product_boundary ?? null, business_model: study.business_model ?? null,
      decision_to_inform: study.decision ?? null, horizon_months: study.horizon_months ?? null,
      started_from: study.origin_market_name ? { market: study.origin_market_name, tracked_sector: study.origin_tracked_sector ?? null } : null }
      : notRecorded('No study recorded'),
    segments: segments.map(({ industry_codes_json, customer_countries_json, beachhead, ...s }) => ({
      ...s, industry_codes: parseJson(industry_codes_json) ?? [], customer_countries: parseJson(customer_countries_json) ?? [], beachhead: Number(beachhead) === 1 })),
  };
}

/** The findings a link may name, as the report prints them: a discarded interpretation has no words here. */
async function findingTexts(env: Env, projectId: number) {
  const rows = await all<{ id: number; uid: string; kind: string; text: string; state: string | null }>(env.DB.prepare(
    'SELECT f.id, f.uid, f.kind, f.text, f.state FROM research_project_findings f WHERE f.project_id = ?').bind(projectId));
  return new Map(rows.map((r) => [r.uid, r]));
}

type LinkOut = { direction: string; note: string | null; target: Data };
function linkTarget(l: Data, findings: Map<string, { kind: string; text: string; state: string | null }>, refs: Map<string, RefRow>,
  answers: Map<number, StudyRefResolution>): Data {
  if (l.ref_uid != null) {
    const r = refs.get(String(l.ref_uid));
    return r ? { type: 'reference', ...refEntry(r, answers.get(r.id)) } : { type: 'reference', ref_uid: l.ref_uid, state: 'unreadable' };
  }
  if (l.finding_removed) return { type: 'finding', finding_uid: l.finding_uid, kind: l.finding_kind, state: 'finding_removed' };
  const f = findings.get(String(l.finding_uid));
  if (!f) return { type: 'finding', finding_uid: l.finding_uid, kind: l.finding_kind, state: 'finding_removed' };
  if (f.kind === 'interpretation' && f.state === 'discarded') return { type: 'finding', finding_uid: l.finding_uid, kind: f.kind, state: 'discarded' };
  return { type: 'finding', finding_uid: l.finding_uid, kind: f.kind, state: 'ok', text: f.text, ...(f.kind === 'interpretation' ? { by: EADWYN_LABEL } : {}) };
}
const sideBySide = (links: LinkOut[]) => ({
  supporting: links.filter((l) => l.direction === 'supports'),
  contradicting: links.filter((l) => l.direction === 'contradicts'),
  context: links.filter((l) => l.direction === 'context'),
});

async function decisionPart(env: Env, pid: number, study: Data | null, refs: RefRow[], answers: Map<number, StudyRefResolution>) {
  if (!study) return notRecorded('No study recorded');
  const rows = await all<Data>(env.DB.prepare(`SELECT id, uid, outcome, rationale, reversing_assumptions, created_at
    FROM research_study_decisions WHERE project_id = ? ORDER BY id DESC`).bind(pid));
  if (!rows.length) return notRecorded('No decision recorded');
  const links = await all<Data>(env.DB.prepare(`SELECT l.direction, l.note, l.finding_uid, l.finding_kind, (l.target_kind = 'finding' AND l.finding_id IS NULL) AS finding_removed,
      r.uid AS ref_uid FROM research_study_links l LEFT JOIN research_study_refs r ON r.id = l.ref_id WHERE l.decision_id = ? ORDER BY l.id`).bind(rows[0].id));
  const findings = await findingTexts(env, pid);
  const byUid = new Map(refs.map((r) => [r.uid, r]));
  const { id: _id, ...current } = rows[0];
  return { state: 'recorded', current: { ...current, reversing_assumptions: current.reversing_assumptions ?? null,
    evidence: sideBySide(links.map((l) => ({ direction: String(l.direction), note: (l.note as string) ?? null, target: linkTarget(l, findings, byUid, answers) }))) },
  earlier_decisions: rows.length - 1 };
}

async function questionsPart(env: Env, pid: number, study: Data | null, refs: RefRow[], answers: Map<number, StudyRefResolution>) {
  if (!study) return notRecorded('No study recorded');
  const read = await studyQuestionResponse(env, pid);
  if (!read.questions.length) return notRecorded('No questions recorded');
  const findings = await findingTexts(env, pid);
  const byUid = new Map(refs.map((r) => [r.uid, r]));
  const questions = read.questions.map((q: Data) => {
    const links = (q.links as Data[]).map((l) => ({ direction: String(l.direction), note: (l.note as string) ?? null, target: linkTarget(l, findings, byUid, answers) }));
    return { uid: q.uid, topic: q.topic, text: q.text, status: q.status, answer: q.answer ?? null, gap_note: q.gap_note ?? null,
      next_validation_action: q.next_validation_action ?? null, evidence: sideBySide(links) };
  });
  return { state: 'recorded', counts: read.counts, answered: questions.filter((q) => q.status === 'answered'),
    open: questions.filter((q) => q.status === 'open'), set_aside: questions.filter((q) => q.status === 'set_aside') };
}

async function findingsPart(env: Env, pid: number, viewer: User) {
  const rows = await all<Data>(env.DB.prepare(`SELECT id, uid, kind, text, proposed_text, state, created_at, updated_at
    FROM research_project_findings WHERE project_id = ? AND owner_user_id = ? AND (state IS NULL OR state <> 'discarded') ORDER BY id`).bind(pid, viewer.id));
  if (!rows.length) return notRecorded('No findings recorded');
  // A granted data-room document (D6869) is cited by title only: its passage never enters the report. A cited document
  // that no longer exists is title only too: removing a room file from the Library deletes its document and its
  // `research_room_refs` row, so nothing is left to tell an own upload from a granted file, and the copied passage stays.
  const cites = await all<Data>(env.DB.prepare(`SELECT fc.finding_id, fc.n, fc.document_uid, fc.title, fc.page, fc.source_url, fc.retrieved_at,
      CASE WHEN rr.id IS NULL AND fc.document_id IS NOT NULL THEN fc.passage END AS passage, (rr.id IS NOT NULL) AS data_room,
      (fc.document_id IS NULL AND fc.document_uid IS NOT NULL) AS document_removed
    FROM research_project_finding_citations fc JOIN research_project_findings f ON f.id = fc.finding_id
    LEFT JOIN research_room_refs rr ON rr.document_id = fc.document_id
    WHERE f.project_id = ? AND f.owner_user_id = ? ORDER BY fc.finding_id, fc.n`).bind(pid, viewer.id));
  const item = (r: Data) => ({
    uid: r.uid, kind: r.kind, text: r.text, created_at: r.created_at, updated_at: r.updated_at,
    ...(r.kind === 'interpretation' ? { by: EADWYN_LABEL, decision: r.state, ...(r.state === 'edited' ? { eadwyn_words: r.proposed_text ?? null } : {}) } : {}),
    citations: cites.filter((c) => Number(c.finding_id) === Number(r.id)).map(({ finding_id: _f, data_room, document_removed, ...c }) => ({
      ...c, data_room: Number(data_room) === 1, retrieved_at: c.retrieved_at ?? null, page: c.page ?? null,
      ...(Number(document_removed) === 1 ? { document_removed: true } : {}) })),
  });
  return { state: 'recorded', source_facts: rows.filter((r) => r.kind === 'source_fact').map(item),
    interpretations: rows.filter((r) => r.kind === 'interpretation').map(item), conclusions: rows.filter((r) => r.kind === 'conclusion').map(item) };
}

async function observationsPart(live: RefRow[], answers: Map<number, StudyRefResolution>) {
  const refs = live.filter((r) => r.kind === 'market_observation');
  if (!refs.length) return notRecorded('No observations referenced');
  return { state: 'recorded', items: refs.map((r) => {
    const res = answers.get(r.id);
    if (res?.state !== 'ok') return refEntry(r, res);
    return { ...refEntry(r, res), fields: Object.fromEntries(EXPORT_COLUMNS.map((k) => [k, res.pinned[k] ?? null])) };
  }) };
}

async function sizingPart(env: Env, live: RefRow[], answers: Map<number, StudyRefResolution>) {
  const refs = live.filter((r) => r.kind === 'sizing_version');
  if (!refs.length) return notRecorded('No sizing version referenced');
  const items: Data[] = [];
  for (const r of refs) {
    const res = answers.get(r.id);
    if (res?.state !== 'ok') { items.push(refEntry(r, res)); continue; }
    // The sizing gate (canEditProjectData) passed in the resolver; the version's own rows are read for it alone.
    const v = await env.DB.prepare(`SELECT id, version_number, formula_version, scenario, tam, sam, som, som_limit, currency, reference_year,
        horizon_months, revenue_basis, tam_override_reason, created_at FROM market_sizing_versions WHERE uid = ? AND project_id = ?`)
      .bind(r.source_key, r.venture_project_id).first<Data>();
    if (!v) { items.push({ ref_uid: r.uid, kind: r.kind, state: 'gone' }); continue; }
    const estimates = await all<Data>(env.DB.prepare(`SELECT scenario, input_key, used, value, unit, currency, source_kind, note, source_title,
        source_url, source_name FROM market_sizing_input_estimates WHERE version_id = ? ORDER BY id`).bind(v.id));
    const scenarios = await all<Data>(env.DB.prepare(`SELECT scenario, tam, sam, som, som_limit FROM market_sizing_scenarios WHERE version_id = ? ORDER BY id`).bind(v.id));
    // A version saved before #7725 keeps its inputs in the earlier table, labelled entered or assumption.
    const inputs = estimates.length
      ? estimates.filter((e) => Number(e.used) === 1 && e.input_key !== TOP_DOWN_KEY).map((e) => ({
        scenario: e.scenario, input_key: e.input_key, value: e.value, unit: e.unit,
        source: e.source_kind === 'assumption' ? 'assumption' : (e.source_title ?? e.source_name ?? null), source_kind: e.source_kind,
        source_url: e.source_url ?? null, note: e.note ?? null }))
      : (await all<Data>(env.DB.prepare(`SELECT input_key, value, unit, label, note, source_title, source_url FROM market_sizing_version_inputs
          WHERE version_id = ? ORDER BY id`).bind(v.id))).map((i) => ({ scenario: 'base', input_key: i.input_key, value: i.value, unit: i.unit,
        source: i.label === 'assumption' ? 'assumption' : (i.source_title ?? null), source_kind: i.label, source_url: i.source_url ?? null, note: i.note ?? null }));
    const used = (s: string) => inputs.filter((i) => i.scenario === s).map((i) => ({ input_key: String(i.input_key), value: Number(i.value) }));
    const extra = { targetYear: v.reference_year == null ? null : String(v.reference_year), revenueBasis: v.revenue_basis ?? null };
    let formula: string[] | null = null;
    // The formula in words is recomputed from the version's own inputs, only for the formula this code still holds.
    if (Number(v.formula_version) === FORMULA_VERSION) {
      try { formula = sizeMarket(scenarioRaw(used('base'), { tamOverrideReason: v.tam_override_reason, ...extra })).formula; } catch { formula = null; }
    }
    const has = (s: string) => scenarios.some((x) => x.scenario === s);
    const sens = sensitivity({ base: { inputs: used('base'), tamOverrideReason: v.tam_override_reason },
      ...(has('low') ? { low: { inputs: used('low'), tamOverrideReason: v.tam_override_reason } } : {}),
      ...(has('high') ? { high: { inputs: used('high'), tamOverrideReason: v.tam_override_reason } } : {}) }, extra);
    items.push({ ...refEntry(r, res), version_number: v.version_number, formula_version: v.formula_version, currency: v.currency,
      reference_year: v.reference_year ?? null, horizon_months: v.horizon_months, created_at: v.created_at,
      formula_in_words: formula, scenarios: [{ scenario: 'base', tam: v.tam, sam: v.sam, som: v.som, som_limit: v.som_limit }, ...scenarios],
      inputs, sensitivity: sens, limitation: SIZING_LIMITATION });
  }
  return { state: 'recorded', items };
}

async function alternativesPart(env: Env, pid: number, study: Data | null, refs: RefRow[], answers: Map<number, StudyRefResolution>) {
  if (!study) return notRecorded('No study recorded');
  const alts = await all<Data>(env.DB.prepare(`SELECT a.id, a.uid, a.kind, a.name, a.target_customer, a.distribution, a.buying_process, a.implementation_cost,
      a.switching_cost, a.reason_to_switch, a.differentiation_claim
    FROM research_study_alternatives a WHERE a.project_id = ? AND a.removed_at IS NULL ORDER BY a.id`).bind(pid));
  if (!alts.length) return notRecorded('No alternatives recorded');
  const links = await all<{ alternative_id: number; ref_id: number }>(env.DB.prepare(`SELECT alternative_id, ref_id FROM research_study_alternative_links
    WHERE project_id = ? AND removed_at IS NULL AND field = 'price' ORDER BY id`).bind(pid));
  const byId = new Map(refs.map((r) => [r.id, r]));
  return { state: 'recorded', terms_matched: PRICE_LINE_TERMS, items: alts.map((a) => ({
    uid: a.uid, kind: a.kind, name: a.name,
    fields: Object.fromEntries(ALTERNATIVE_TEXT_FIELDS.map((f) => [f, a[f] ?? null])),
    // Each price on its own stated terms: nothing converted, annualised or summed.
    prices: links.filter((l) => Number(l.alternative_id) === Number(a.id)).map((l) => {
      const r = byId.get(Number(l.ref_id));
      if (!r) return { state: 'unreadable' };
      const res = answers.get(r.id);
      if (r.removed_at || res?.state !== 'ok') return refEntry(r, res);
      const p = res.pinned;
      return { ...refEntry(r, res), competitor_name: p.competitor_name ?? null, product: p.product ?? null, plan: p.plan ?? null,
        amount: p.amount ?? null, terms: Object.fromEntries(PRICE_LINE_TERMS.map((t) => [t, p[t] ?? null])), region: p.region ?? null,
        captured_on: p.captured_on ?? null, source_kind: p.source_kind ?? null, source_url: p.source_url ?? null, withdrawn: !!p.withdrawn };
    }),
  })) };
}

const VALIDATE_KINDS = ['discovery_interview', 'validate_experiment', 'validate_demand_signal', 'validate_payment', 'validate_waitlist'];

async function customerEvidencePart(env: Env, viewer: User, pid: number, ventureId: number | null, live: RefRow[],
  answers: Map<number, StudyRefResolution>) {
  if (ventureId == null) return notRecorded('No linked venture recorded');
  const base = { venture_project_id: ventureId };
  const gate = await ventureGate(env, viewer, ventureId, 'board');
  if (gate) return { ...base, ...gate };
  const refs = live.filter((r) => VALIDATE_KINDS.includes(r.kind) && Number(r.venture_project_id) === ventureId);
  if (!refs.length) return { ...base, ...notRecorded('No customer evidence referenced') };
  const segments = await all<{ id: number; name: string }>(env.DB.prepare(
    'SELECT id, name FROM research_study_segments WHERE project_id = ? AND archived_at IS NULL ORDER BY position, id').bind(pid));
  type Group = { segment: string; interviews_held: number; experiments_with_results: number; stages: Record<string, number>; quotes: Data[] };
  const groups = new Map<string, Group>();
  const withheld: Record<string, number> = {};
  let waitlist: number | null = null;
  for (const r of refs) {
    const res = answers.get(r.id);
    if (res?.state !== 'ok') { const s = refEntry(r, res).state; withheld[s] = (withheld[s] ?? 0) + 1; continue; }
    const d = res.pinned;
    if (r.kind === 'validate_waitlist') { waitlist = (waitlist ?? 0) + Number(d.count ?? 0); continue; }
    // Counts are grouped by the study segment the reference was filed under, else the Validate segment's name.
    const name = segments.find((s) => s.id === r.segment_id)?.name ?? (d.segment_name ? String(d.segment_name) : 'No segment recorded');
    if (!groups.has(name)) groups.set(name, { segment: name, interviews_held: 0, experiments_with_results: 0, stages: {}, quotes: [] });
    const g = groups.get(name)!;
    if (r.kind === 'discovery_interview') {
      if (d.counted === true) g.interviews_held += 1;
      // The words are not kept: only which interview and a digest of the words, read again at every read.
      for (const words of Array.isArray(d.phrases) ? d.phrases : []) {
        if (typeof words === 'string' && words.trim()) g.quotes.push({ ref_id: r.id, digest: await quoteDigest(r.source_key, words) });
      }
    } else if (r.kind === 'validate_experiment') {
      if (d.counted === true) g.experiments_with_results += 1;
    } else if (typeof d.stage === 'string' && d.counted === true) {
      g.stages[d.stage] = (g.stages[d.stage] ?? 0) + 1;
    }
  }
  return { ...base, state: 'recorded', groups: [...groups.values()], venture_waitlist: waitlist, withheld };
}

async function entryPlanPart(env: Env, viewer: User, ventureId: number | null, live: RefRow[], answers: Map<number, StudyRefResolution>) {
  if (ventureId == null) return notRecorded('No linked venture recorded');
  const base = { venture_project_id: ventureId };
  const gate = await ventureGate(env, viewer, ventureId, 'project');
  if (gate) return { ...base, ...gate };
  const channels = live.filter((r) => r.kind === 'grow_channel_month' && Number(r.venture_project_id) === ventureId);
  if (!channels.length) return { ...base, ...notRecorded('No growth channel referenced') };
  // Revenue per account comes from a readable sizing version of the same venture, in its own currency, if one is referenced.
  let acv: number | null = null; let currency: string | null = null;
  for (const r of live.filter((x) => x.kind === 'sizing_version' && Number(x.venture_project_id) === ventureId && answers.get(x.id)?.state === 'ok')) {
    const row = await env.DB.prepare(`SELECT i.value, v.currency FROM market_sizing_versions v JOIN market_sizing_version_inputs i ON i.version_id = v.id
      WHERE v.uid = ? AND v.project_id = ? AND i.input_key = 'acv'`).bind(r.source_key, ventureId).first<{ value: number; currency: string }>();
    if (row) { acv = Number(row.value); currency = row.currency; break; }
  }
  return { ...base, state: 'recorded', channels: channels.map((r) => {
    const res = answers.get(r.id);
    if (res?.state !== 'ok') return refEntry(r, res);
    const current = (res.pinned.current ?? res.pinned) as Data;
    return { ...refEntry(r, res), recorded: res.pinned.attached ?? null, current, payback: payback(current, acv, currency) };
  }) };
}

async function briefPart(env: Env, pid: number) {
  const row = await env.DB.prepare('SELECT sections_json, version, updated_at FROM research_project_briefs WHERE project_id = ?').bind(pid)
    .first<{ sections_json: string; version: number; updated_at: string }>();
  const sections = row ? readBriefSections(parseJson(row.sections_json)) : null;
  return { state: sections ? 'recorded' : 'not_recorded', brief_version: row?.version ?? null, updated_at: row?.updated_at ?? null,
    sections: BRIEF_HEADINGS.map((heading, i) => {
      const s = sections?.[i];
      return { heading, text: s?.text ? s.text : null, reviewed_label: s?.text && s.reviewed ? REVIEWED_LABEL : null };
    }) };
}

// ── Gates read again at every read ──────────────────────────────────────────

/** Null when the reader passes the venture's read check; otherwise the part's withheld body. */
async function ventureGate(env: Env, viewer: User, ventureId: number, rule: 'board' | 'project'): Promise<Data | null> {
  const v = await ventureById(env, ventureId);
  if (!v || v.deleted_at) return { state: 'withheld', reason: 'venture_gone' };
  const ok = rule === 'board' ? canReadBoard(v, viewer) : await canAccessProject(env, viewer, v);
  return ok ? null : { state: 'withheld', reason: 'venture_not_readable' };
}

/**
 * The report as this reader may see it now, from the stored parts (live or frozen): the venture parts re-gated, every
 * quote re-read through the interview resolver and printed only with consent, and a data-room citation title only.
 */
export async function presentStudyReport(env: Env, viewer: User, projectId: number, stored: readonly StoredPart[]): Promise<StoredPart[]> {
  const out: StoredPart[] = [];
  for (const { part, body } of stored) {
    if ((part === 'customer_evidence' || part === 'entry_plan') && body.venture_project_id != null && body.state !== 'withheld') {
      const gate = await ventureGate(env, viewer, Number(body.venture_project_id), part === 'customer_evidence' ? 'board' : 'project');
      if (gate) { out.push({ part, body: { venture_project_id: body.venture_project_id, ...gate } }); continue; }
    }
    if (part === 'customer_evidence' && Array.isArray(body.groups)) { out.push({ part, body: await withQuotes(env, viewer, projectId, body) }); continue; }
    if (part === 'findings') { out.push({ part, body: await withoutRoomPassages(env, body) }); continue; }
    out.push({ part, body });
  }
  return out;
}

async function withQuotes(env: Env, viewer: User, projectId: number, body: Data): Promise<Data> {
  const groups = body.groups as { quotes: { ref_id: number; digest: string }[] }[];
  const ids = [...new Set(groups.flatMap((g) => g.quotes.map((q) => Number(q.ref_id))))];
  const words = new Map<string, string>();
  if (ids.length) {
    // The reference rows are the study's own, removed ones too: a version may quote an interview later unlinked.
    const rows = await all<StoredStudyRef>(env.DB.prepare(`SELECT id, owner_user_id, kind, source_key, venture_project_id, pinned_version, pinned_summary
      FROM research_study_refs WHERE project_id = ? AND kind = 'discovery_interview' AND id IN (SELECT value FROM json_each(?))`)
      .bind(projectId, JSON.stringify(ids)));
    const kind = studyRefKind('discovery_interview');
    let answers = new Map<number, StudyRefResolution>();
    try { if (kind && rows.length) answers = await kind.resolve(env, viewer, rows); } catch { answers = new Map(); }
    for (const r of rows) {
      const res = answers.get(r.id);
      if (res?.state !== 'ok' || !Array.isArray(res.pinned.phrases)) continue;
      for (const w of res.pinned.phrases) if (typeof w === 'string') words.set(`${r.id}|${await quoteDigest(r.source_key, w)}`, w);
    }
  }
  return { ...body, groups: groups.map((g) => ({ ...g, quotes: g.quotes.map((q) => {
    const w = words.get(`${q.ref_id}|${q.digest}`);
    return w == null ? { state: 'withheld', text: WITHHELD_QUOTE } : { state: 'ok', text: w };
  }) })) };
}

async function withoutRoomPassages(env: Env, body: Data): Promise<Data> {
  const kinds = ['source_facts', 'interpretations', 'conclusions'] as const;
  const uids = kinds.flatMap((k) => ((body[k] as Data[] | undefined) ?? []).flatMap((f) => (f.citations as Data[]).map((c) => c.document_uid)))
    .filter((u): u is string => typeof u === 'string');
  if (!uids.length) return body;
  // One read: the cited documents that still exist, and which of them are data-room references now.
  const rows = await all<{ uid: string; room: number }>(env.DB.prepare(`SELECT d.uid, EXISTS (SELECT 1 FROM research_room_refs r WHERE r.document_id = d.id) AS room
    FROM research_documents d WHERE d.uid IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...new Set(uids)])));
  const room = new Set(rows.filter((r) => Number(r.room) === 1).map((r) => r.uid));
  const present = new Set(rows.map((r) => r.uid));
  // A document deleted since the version was taken (an own upload the author removed) is title only, as in the live read.
  const strip = (c: Data) => (typeof c.document_uid !== 'string' ? c
    : room.has(c.document_uid) ? { ...c, passage: null, data_room: true }
      : !present.has(c.document_uid) && c.passage != null ? { ...c, passage: null, document_removed: true } : c);
  return { ...body, ...Object.fromEntries(kinds.filter((k) => Array.isArray(body[k])).map((k) => [k, (body[k] as Data[]).map((f) => ({
    ...f, citations: (f.citations as Data[]).map(strip) }))])) };
}

/**
 * Why a source's values are left out of a file (D10614 part 6): `bars_export`, its terms do not allow export now;
 * `no_longer_allows_export`, they did when this version was taken; `barred_at_issue`, they did not then and do now.
 */
export type ExportWithheld = 'bars_export' | 'no_longer_allows_export' | 'barred_at_issue';
type ExportSource = { name: string; withheld: ExportWithheld | null };
export type ExportRights = {
  /** By source id: every source this report prints a figure from. `withheld` is null while its values may be exported. */
  sources: Map<string, ExportSource>;
  /**
   * By sizing reference uid: the inputs (`scenario|input_key`) that rest on a source whose values are withheld, with
   * those sources. `unconfirmed` when the version's own rows are gone, so nothing says what it rests on.
   */
  sizing: Map<string, { inputs: Map<string, ExportSource[]> } | 'unconfirmed'>;
};

/** What a file may carry, read now from #7716's typed field and compared with what the version kept. */
export async function exportRights(env: Env, parts: readonly StoredPart[]): Promise<ExportRights> {
  const itemsOf = (part: StudyReportPart) => ((parts.find((p) => p.part === part)?.body.items as Data[] | undefined) ?? []).filter((i) => i.state === 'ok');
  const atIssue: Record<string, unknown> = Object.assign({}, ...parts.map((p) => p.body.export_at_issue ?? {}));
  const frozen = itemsOf('sizing').map((v) => ({ uid: String(v.ref_uid), n: Number(v.version_number) }));
  const sizingUids = frozen.map((v) => v.uid);
  // The version is the one this report froze. The reference's `source_key` moves when its owner acknowledges a newer one.
  // An input's own observation, and the one its currency conversion or price adjustment used. The rows are append-only.
  const used = sizingUids.length ? await all<Data>(env.DB.prepare(`SELECT r.uid AS ref_uid, v.id AS version_id, e.scenario, e.input_key,
      e.observation_id, e.conversion_json, e.adjustment_json
    FROM json_each(?) f JOIN research_study_refs r ON r.uid = json_extract(f.value, '$.uid') AND r.kind = 'sizing_version'
    LEFT JOIN market_sizing_versions v ON v.project_id = r.venture_project_id AND v.version_number = json_extract(f.value, '$.n')
    LEFT JOIN market_sizing_input_estimates e ON e.version_id = v.id AND e.used = 1`).bind(JSON.stringify(frozen))) : [];
  const observationIds = [...new Set(used.flatMap((e) => observationIdsOf(e)))];
  const sourceOf = new Map((observationIds.length ? await all<{ id: number; source_id: string }>(env.DB.prepare(
    'SELECT id, source_id FROM research_market_observations WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(observationIds))) : [])
    .map((o) => [Number(o.id), String(o.source_id)]));

  const ids = new Set([...itemsOf('observations').map((o) => (o.fields as Data | undefined)?.source_id).filter((x) => x != null).map(String), ...sourceOf.values()]);
  const rows = ids.size ? await all<{ id: string; name: string; export_allowed: number | null }>(env.DB.prepare(
    'SELECT id, name, export_allowed FROM research_market_sources WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id').bind(JSON.stringify([...ids]))) : [];
  const sources: ExportRights['sources'] = new Map(rows.map((r) => {
    const then = atIssue[String(r.id)];
    // A version from before this was kept says nothing about then, so it follows the right as it stands now.
    const withheld = Number(r.export_allowed) === 1 ? (then === false ? 'barred_at_issue' : null) : then === true ? 'no_longer_allows_export' : 'bars_export';
    return [String(r.id), { name: r.name, withheld }];
  }));

  const sizing: ExportRights['sizing'] = new Map(sizingUids.map((uid) => [uid, 'unconfirmed']));
  for (const e of used) {
    const uid = String(e.ref_uid);
    if (e.version_id == null) continue;
    if (sizing.get(uid) === 'unconfirmed') sizing.set(uid, { inputs: new Map() });
    // An observation or source that is no longer stored cannot be shown to allow export.
    const barred = observationIdsOf(e).map((id): ExportSource => sources.get(sourceOf.get(id) ?? '') ?? { name: 'a source no longer recorded', withheld: 'bars_export' })
      .filter((src) => src.withheld != null);
    if (barred.length) (sizing.get(uid) as { inputs: Map<string, ExportSource[]> }).inputs.set(`${e.scenario}|${e.input_key}`, barred);
  }
  return { sources, sizing };
}

const WITHHELD_WORDS: Record<ExportWithheld, string> = {
  bars_export: 'does not allow export', no_longer_allows_export: 'no longer allows export',
  barred_at_issue: 'did not allow export when this version was taken',
};
const WITHHELD_STATE: Record<ExportWithheld, string> = {
  bars_export: 'withheld_source_bars_export', no_longer_allows_export: 'withheld_source_bars_export',
  barred_at_issue: 'withheld_source_barred_export_at_issue',
};
const SIZING_UNCONFIRMED = 'withheld from export \\(its stored inputs are gone, so their sources cannot be checked\\)';

/** One sizing version's withheld inputs: its own scenario's figures are computed from them, so they are withheld too. */
function sizingWithheld(rights: ExportRights, refUid: unknown) {
  const held = rights.sizing.get(String(refUid));
  if (held == null || held === 'unconfirmed') return null;
  const names = (keys: string[]) => [...new Set(keys.flatMap((k) => (held.inputs.get(k) ?? []).map((src) => src.name)))].join(', ');
  return {
    input: (scenario: unknown, key: unknown) => names([`${scenario}|${key}`]),
    // Barred now outweighs barred only when the version was taken.
    state: (scenario: unknown, key: unknown) => WITHHELD_STATE[(held.inputs.get(`${scenario}|${key}`) ?? []).every((src) => src.withheld === 'barred_at_issue') ? 'barred_at_issue' : 'bars_export'],
    scenario: (scenario: unknown) => names([...held.inputs.keys()].filter((k) => k.startsWith(`${scenario}|`) && k !== `${scenario}|${TOP_DOWN_KEY}`)),
  };
}

/** Revenue per account is read from a referenced sizing version, so a payback gives it away. */
const paybackWithheld = (rights: ExportRights) => [...rights.sizing.values()].some((v) => v === 'unconfirmed' || v.inputs.has('base|acv'));

/** Each part's JSON, or the first part over the cap. Nothing is cut. */
export function serialiseParts(parts: readonly StoredPart[]): { rows: { part: string; json: string }[]; bytes: number } | { over: string } {
  const rows: { part: string; json: string }[] = [];
  let bytes = 0;
  for (const p of parts) {
    const json = JSON.stringify(p.body);
    const size = new TextEncoder().encode(json).length;
    if (size > STUDY_REPORT_PART_BYTES_MAX) return { over: p.part };
    rows.push({ part: p.part, json });
    bytes += size;
  }
  return { rows, bytes };
}

// ── Files ───────────────────────────────────────────────────────────────────

/**
 * Text as Markdown that can only ever be text: `&`, `<` and `>` become entities (no HTML), and every character
 * Markdown gives meaning to is backslash-escaped, so a stored `# x`, `[a](javascript:…)` or `<img>` adds no heading,
 * link or HTML. Line breaks are kept as hard breaks; a line cannot start a block of its own.
 */
export function mdText(v: unknown): string {
  if (v == null || (typeof v === 'string' && v.trim() === '')) return NOT_RECORDED;
  return String(v).replace(/\r\n?/g, '\n').split('\n').map((line) => line
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#+\-.!|~=:]/g, (ch) => '\\' + ch)).join('  \n');
}
const mdDate = (v: unknown) => (v == null || v === '' ? 'date not given by the source' : mdText(v));
const label = (name: string, v: unknown) => `**${name}:** ${mdText(v)}`;

export type ReportHead = { project_title: string; version: number; taken_at: string; taken_by: string | null };

function evidenceLines(e: { supporting: LinkOut[]; contradicting: LinkOut[]; context: LinkOut[] } | undefined): string[] {
  if (!e) return [];
  const line = (l: LinkOut) => {
    const t = l.target;
    const what = t.state !== 'ok' ? `${mdText(t.kind)} ${mdText(t.ref_uid ?? t.finding_uid)}: ${mdText(String(t.state).replace(/_/g, ' '))}`
      : t.type === 'reference' ? `${mdText(t.label)} \\(${mdText(t.kind)}\\)` : `${t.by ? mdText(t.by) + ': ' : ''}${mdText(t.text)}`;
    return `  - ${what}${l.note ? ' — ' + mdText(l.note) : ''}`;
  };
  const block = (title: string, list: LinkOut[]) => [`- ${title}${list.length ? '' : ': none linked'}`, ...list.map(line)];
  // Contradicting evidence is printed beside the support, never after a fold.
  return [...block('Supporting evidence', e.supporting), ...block('Contradicting evidence', e.contradicting), ...block('Context', e.context)];
}

function sourceLine(f: Data): string {
  return `Source: ${mdText(f.source_name)}${f.source_dataset_or_edition ? ', ' + mdText(f.source_dataset_or_edition) : ''}; published ${mdDate(f.published_at)}; retrieved ${mdDate(f.retrieved_at)}`;
}

/** The report as Markdown for one numbered version. Every figure carries its source line. */
export function reportMarkdown(head: ReportHead, parts: readonly StoredPart[], rights: ExportRights): string {
  const { sources } = rights;
  const P = Object.fromEntries(parts.map((p) => [p.part, p.body])) as Record<StudyReportPart, Data>;
  const out: string[] = [`# ${mdText(head.project_title)} — study report, version ${head.version}`, '',
    `Version ${head.version}, taken ${mdText(head.taken_at)}${head.taken_by ? ' by ' + mdText(head.taken_by) : ''}. Assembled from stored records; no model wrote it.`, ''];
  const nr = (b: Data) => (b.state === 'withheld' ? `Withheld: ${mdText(String(b.reason).replace(/_/g, ' '))}.` : `${NOT_RECORDED}${b.reason ? ': ' + mdText(b.reason) : ''}.`);
  const section = (title: string, b: Data, body: () => string[]) => { out.push(`## ${title}`, ''); out.push(...(b.state === 'recorded' ? body() : [nr(b)]), ''); };

  section('Scope', P.scope, () => {
    const s = P.scope; const pr = s.project as Data; const st = s.study as Data;
    const lines = [label('Question', pr.question), label('Objective', pr.objective), label('Scope', pr.scope), label('Exclusions', pr.exclusions), ''];
    if (st.state === 'not_recorded') lines.push(nr(st));
    else lines.push(label('Product', st.product), label('Product boundary', st.product_boundary), label('Business model', st.business_model),
      label('Decision to inform', st.decision_to_inform), label('Horizon in months', st.horizon_months),
      label('Started from', st.started_from ? (st.started_from as Data).market : null));
    lines.push('', '### Segments', '');
    const segs = s.segments as Data[];
    if (!segs.length) lines.push(`${NOT_RECORDED}.`);
    for (const g of segs) lines.push(`- ${mdText(g.name)}${g.beachhead ? ' \\(beachhead\\)' : ''}: buyer ${mdText(g.buyer)}; end user ${mdText(g.end_user)}; statistical unit ${mdText(g.statistical_unit)}; size band ${mdText(g.size_band)}; countries ${mdText((g.customer_countries as string[]).join(', '))}`);
    return lines;
  });
  section('Decision', P.decision, () => {
    const d = P.decision.current as Data;
    return [label('Outcome', String(d.outcome).replace(/_/g, ' ')), label('Rationale', d.rationale), label('Assumptions that could reverse it', d.reversing_assumptions),
      label('Recorded', d.created_at), ...evidenceLines(d.evidence as never)];
  });
  section('Questions', P.questions, () => {
    const lines: string[] = [];
    for (const [title, key] of [['Answered', 'answered'], ['Open', 'open'], ['Set aside', 'set_aside']] as const) {
      const qs = (P.questions[key] as Data[]) ?? [];
      lines.push(`### ${title}`, '');
      if (!qs.length) lines.push('None.', '');
      for (const q of qs) lines.push(`**${mdText(q.text)}** \\(${mdText(q.topic)}\\)`, '', label('Answer', q.answer), label('Gap', q.gap_note),
        label('Next validation', q.next_validation_action), ...evidenceLines(q.evidence as never), '');
    }
    return lines;
  });
  section('Findings', P.findings, () => {
    const lines: string[] = [];
    for (const [title, key] of [['Source facts', 'source_facts'], ['Interpretations', 'interpretations'], ['Conclusions', 'conclusions']] as const) {
      const fs = (P.findings[key] as Data[]) ?? [];
      lines.push(`### ${title}`, '');
      if (!fs.length) lines.push('None.', '');
      for (const f of fs) {
        lines.push(`- ${f.by ? `${mdText(f.by)}${f.decision === 'edited' ? ', edited by the author' : ''}: ` : ''}${mdText(f.text)}`);
        if (f.decision === 'edited') lines.push(`  - Eadwyn’s words: ${mdText(f.eadwyn_words)}`);
        for (const c of (f.citations as Data[])) {
          lines.push(`  - \\[${c.n}\\] ${mdText(c.title)}${c.page != null ? ', page ' + mdText(c.page) : ''}${c.data_room ? ' \\(data\\-room document: title only\\)' : c.document_removed ? ' \\(document removed: title only\\)' : c.passage ? ': “' + mdText(c.passage) + '”' : ''}${c.retrieved_at ? '; retrieved ' + mdText(c.retrieved_at) : ''}`);
        }
      }
      lines.push('');
    }
    return lines;
  });
  section('Observations', P.observations, () => (P.observations.items as Data[]).map((o) => {
    if (o.state !== 'ok') return `- ${mdText(o.kind)} ${mdText(o.ref_uid)}: ${mdText(String(o.state).replace(/_/g, ' '))}`;
    const f = o.fields as Data;
    const src = sources.get(String(f.source_id));
    if (!src || src.withheld) return `- ${mdText(o.label)}: withheld from export — source ${mdText(src?.name ?? f.source_name)} ${WITHHELD_WORDS[src?.withheld ?? 'bars_export']}`;
    return [`- **${mdText(f.metric_label ?? f.metric_key)}**: ${mdText(f.value)} ${mdText(f.unit)}; statistical unit ${mdText(f.statistical_unit)}; geography ${mdText(f.geography_code)}; period ${mdText(f.period)}`,
      `  - ${sourceLine(f)}`, `  - Usage note: ${mdText(f.license_or_usage_note)}`, `  - Limitations: ${mdText(f.limitations)}`].join('\n');
  }));
  section('Market sizing', P.sizing, () => (P.sizing.items as Data[]).flatMap((v) => {
    if (v.state !== 'ok') return [`- ${mdText(v.kind)} ${mdText(v.ref_uid)}: ${mdText(String(v.state).replace(/_/g, ' '))}`];
    const lines = [`### Sizing version ${mdText(v.version_number)}, formula version ${mdText(v.formula_version)}`, ''];
    const held = sizingWithheld(rights, v.ref_uid);
    if (!held) return [...lines, `Figures and inputs ${SIZING_UNCONFIRMED}.`, ''];
    const why = (names: string) => `withheld from export — ${mdText(names)}`;
    for (const s of v.scenarios as Data[]) lines.push(held.scenario(s.scenario) ? `- ${mdText(s.scenario)}: ${why(`computed from ${held.scenario(s.scenario)}`)}`
      : `- ${mdText(s.scenario)}: TAM ${mdText(s.tam)} ${mdText(v.currency)}, SAM ${mdText(s.sam)}, SOM ${mdText(s.som)} — source: sizing version ${mdText(v.version_number)}, computed from the inputs below`);
    lines.push('', 'Formula in words:', ...(held.scenario('base') ? [`computed from ${held.scenario('base')}, withheld from export`] : (v.formula_in_words as string[] | null) ?? [`${NOT_RECORDED} for this formula version`]).map((l) => `- ${mdText(l)}`), '', 'Inputs:');
    for (const i of v.inputs as Data[]) lines.push(held.input(i.scenario, i.input_key) ? `- ${mdText(i.scenario)} ${mdText(i.input_key)}: ${why(`source ${held.input(i.scenario, i.input_key)}`)}`
      : `- ${mdText(i.scenario)} ${mdText(i.input_key)}: ${mdText(i.value)} ${mdText(i.unit)} — source: ${i.source === 'assumption' ? 'assumption' : mdText(i.source)}${i.note ? '; ' + mdText(i.note) : ''}`);
    const sens = v.sensitivity as Data;
    const anyHeld = ['base', 'low', 'high'].some((x) => held.scenario(x));
    lines.push('', anyHeld ? 'Sensitivity: withheld from export, computed from the withheld inputs' : sens.available ? `Sensitivity: ${(sens.ranked as Data[]).map((x) => `${mdText(x.input_key)} moves SOM by ${mdText(x.effect)}`).join('; ') || 'no input moved'}` : `Sensitivity: ${mdText(sens.reason)}`,
      '', `Limitation: ${mdText(v.limitation)}`, '');
    return lines;
  }));
  section('Alternatives and prices', P.alternatives, () => (P.alternatives.items as Data[]).flatMap((a) => [
    `### ${mdText(a.name)} \\(${mdText(String(a.kind).replace(/_/g, ' '))}\\)`, '',
    ...Object.entries(a.fields as Data).map(([k, v]) => label(k.replace(/_/g, ' '), v)),
    ...(a.prices as Data[]).map((p) => p.state !== 'ok' ? `- Price ${mdText(p.ref_uid)}: ${mdText(String(p.state).replace(/_/g, ' '))}`
      : `- Price: ${mdText(p.amount)} ${mdText((p.terms as Data).currency)} on stated terms ${Object.entries(p.terms as Data).filter(([k]) => k !== 'currency').map(([k, v]) => `${k.replace(/_/g, ' ')} ${mdText(v)}`).join(', ')}; region ${mdText(p.region)}; captured ${mdDate(p.captured_on)} — source: ${mdText(p.source_kind)} ${mdText(p.source_url)}`),
    '']));
  section('Customer evidence', P.customer_evidence, () => {
    const ce = P.customer_evidence;
    // Partial evidence says so: a referenced record that could not be read is counted here, never dropped silently.
    const unread = Object.entries((ce.withheld as Record<string, number> | undefined) ?? {});
    return [...(ce.groups as Data[]).flatMap((g) => [
      `### ${mdText(g.segment)}`, '', `- Interviews held: ${g.interviews_held}`, `- Experiments with results: ${g.experiments_with_results}`,
      ...Object.entries(g.stages as Data).map(([k, v]) => `- ${mdText(k.replace(/_/g, ' '))}: ${v}`),
      ...(g.quotes as Data[]).map((q) => q.state === 'ok' ? `- Quote: “${mdText(q.text)}”` : `- ${mdText(q.text)}`), '']),
    ...(ce.venture_waitlist != null ? [`- Venture waitlist: ${mdText(ce.venture_waitlist)}`] : []),
    ...(unread.length ? ['', `Not included: ${unread.map(([s, n]) => `${n} ${n === 1 ? 'reference' : 'references'} ${mdText(s.replace(/_/g, ' '))}`).join('; ')}\\.`] : [])];
  });
  section('Entry plan', P.entry_plan, () => (P.entry_plan.channels as Data[]).map((ch) => {
    if (ch.state !== 'ok') return `- Channel ${mdText(ch.ref_uid)}: ${mdText(String(ch.state).replace(/_/g, ' '))}`;
    const c = ch.current as Data; const pb = ch.payback as Data;
    return `- ${mdText(ch.label)}: month ${mdText(c.month)}, spend ${mdText(c.spend_cents)} cents ${mdText(c.currency)}, customers ${mdText(c.customers)}, CAC ${mdText(c.cac_cents)} cents — source: Grow; payback ${pb.state === 'recorded' && paybackWithheld(rights) ? 'withheld from export \\(computed from a withheld sizing input\\)' : pb.state === 'recorded' ? mdText(Number(pb.months).toFixed(1)) + ' months' : mdText(pb.reason)}`;
  }));
  out.push('## Brief', '');
  for (const s of P.brief.sections as Data[]) out.push(`### ${mdText(s.heading)}`, '', s.text ? mdText(s.text) : `${NOT_RECORDED}.`, ...(s.reviewed_label ? ['', `_${mdText(s.reviewed_label)}_`] : []), '');
  section('Completeness', P.completeness, () => ((P.completeness.topics as Data[]) ?? []).map((t) => `- ${mdText(String(t.topic).replace(/_/g, ' '))}: ${mdText(String(t.state).replace(/_/g, ' '))}`));
  out.push('## What needs review', '');
  const nrv = P.needs_review;
  if (nrv.recorded === false || nrv.state === 'not_recorded') out.push(`${NOT_RECORDED}.`);
  else {
    const refs = (nrv.references as Data[]) ?? []; const fq = (nrv.findings_question_changed as Data[]) ?? [];
    if (!refs.length && !fq.length) out.push('Nothing flagged.');
    for (const r of refs) out.push(`- ${mdText(r.label ?? r.kind)}: ${mdText((r.reasons as string[]).join(', ').replace(/_/g, ' '))}`);
    for (const f of fq) out.push(`- Finding ${mdText(f.finding_uid)}: the question it answers was reworded after it was linked`);
  }
  const withheld = [...sources.values()].flatMap((s) => (s.withheld ? [{ name: s.name, words: WITHHELD_WORDS[s.withheld] }] : []));
  if (withheld.length) out.push('', '## Withheld from export', '', ...withheld.map((s) => `- Source ${mdText(s.name)} ${s.words}, so its values, and figures computed from them, are left out.`));
  return out.join('\n') + '\n';
}

export const EVIDENCE_CSV_HEADER = ['report_version', 'part', 'item', 'item_kind', 'direction', 'state', 'label', 'text', 'title', 'page', 'passage',
  'item_source', 'item_url', 'item_retrieved_at', ...EXPORT_COLUMNS] as const;

/** One line per cited item with its provenance. Written by the caller with `toSafeCsv`, so a formula is text. */
export function evidenceRows(version: number, parts: readonly StoredPart[], rights: ExportRights): unknown[][] {
  const { sources } = rights;
  const P = Object.fromEntries(parts.map((p) => [p.part, p.body])) as Record<StudyReportPart, Data>;
  const blankObs: unknown[] = EXPORT_COLUMNS.map(() => null);
  const row = (part: string, item: unknown, kind: unknown, o: Partial<Record<'direction' | 'state' | 'label' | 'text' | 'title' | 'page' | 'passage' | 'source' | 'url' | 'retrieved_at', unknown>>, obs = blankObs) =>
    [version, part, item, kind, o.direction ?? null, o.state ?? 'ok', o.label ?? null, o.text ?? null, o.title ?? null, o.page ?? null, o.passage ?? null,
      o.source ?? null, o.url ?? null, o.retrieved_at ?? null, ...obs];
  const rows: unknown[][] = [];
  const links = (part: string, item: unknown, e: Data | undefined) => {
    for (const dir of ['supporting', 'contradicting', 'context'] as const) for (const l of ((e?.[dir] as LinkOut[]) ?? [])) {
      const t = l.target;
      rows.push(row(part, item, t.type === 'reference' ? t.kind : t.kind, { direction: dir, state: t.state, label: t.label ?? t.ref_uid ?? t.finding_uid,
        text: t.state === 'ok' ? t.text ?? null : null }));
    }
  };
  if (P.decision.state === 'recorded') links('decision', (P.decision.current as Data).uid, (P.decision.current as Data).evidence as Data);
  if (P.questions.state === 'recorded') for (const k of ['answered', 'open', 'set_aside']) for (const q of (P.questions[k] as Data[])) links('questions', q.uid, q.evidence as Data);
  if (P.findings.state === 'recorded') for (const k of ['source_facts', 'interpretations', 'conclusions']) for (const f of (P.findings[k] as Data[])) {
    for (const c of f.citations as Data[]) rows.push(row('findings', f.uid, 'citation', { label: f.by ?? null, title: c.title, page: c.page,
      passage: c.data_room || c.document_removed ? null : c.passage, url: c.source_url, retrieved_at: c.retrieved_at,
      state: c.data_room ? 'data_room_title_only' : c.document_removed ? 'document_removed_title_only' : 'ok' }));
  }
  if (P.observations.state === 'recorded') for (const o of P.observations.items as Data[]) {
    if (o.state !== 'ok') { rows.push(row('observations', o.ref_uid, o.kind, { state: o.state })); continue; }
    const f = o.fields as Data; const src = sources.get(String(f.source_id));
    if (!src || src.withheld) rows.push(row('observations', o.ref_uid, o.kind, { state: WITHHELD_STATE[src?.withheld ?? 'bars_export'], source: src?.name ?? f.source_name }));
    else rows.push(row('observations', o.ref_uid, o.kind, { label: o.label, source: f.source_name, url: f.source_url, retrieved_at: f.retrieved_at },
      EXPORT_COLUMNS.map((k) => f[k] ?? null)));
  }
  if (P.sizing.state === 'recorded') for (const v of P.sizing.items as Data[]) {
    if (v.state !== 'ok') { rows.push(row('sizing', v.ref_uid, v.kind, { state: v.state })); continue; }
    const held = sizingWithheld(rights, v.ref_uid);
    if (!held) { rows.push(row('sizing', v.ref_uid, 'sizing_version', { state: 'withheld_source_unconfirmed' })); continue; }
    for (const i of v.inputs as Data[]) rows.push(held.input(i.scenario, i.input_key)
      ? row('sizing', v.ref_uid, 'sizing_input', { state: held.state(i.scenario, i.input_key), label: `${i.scenario} ${i.input_key}`, source: held.input(i.scenario, i.input_key) })
      : row('sizing', v.ref_uid, 'sizing_input', { label: `${i.scenario} ${i.input_key}`, text: `${i.value} ${i.unit}`,
      source: i.source === 'assumption' ? 'assumption' : i.source, url: i.source_url }));
  }
  if (P.alternatives.state === 'recorded') for (const a of P.alternatives.items as Data[]) for (const p of a.prices as Data[]) {
    rows.push(p.state !== 'ok' ? row('alternatives', a.uid, 'price', { state: p.state })
      : row('alternatives', a.uid, 'price', { label: `${p.competitor_name} ${p.product} ${p.plan}`, text: `${p.amount} ${(p.terms as Data).currency} ${PRICE_LINE_TERMS.filter((t) => t !== 'currency').map((t) => `${t}=${(p.terms as Data)[t] ?? ''}`).join(' ')}`,
        source: p.source_kind, url: p.source_url, retrieved_at: p.captured_on }));
  }
  if (P.customer_evidence.state === 'recorded') {
    for (const g of P.customer_evidence.groups as Data[]) for (const q of g.quotes as Data[]) {
      rows.push(row('customer_evidence', g.segment, 'quote', { state: q.state, text: q.text }));
    }
    // A referenced record that could not be read: one line per state, with how many, so partial evidence shows.
    for (const [state, n] of Object.entries((P.customer_evidence.withheld as Record<string, number> | undefined) ?? {})) {
      rows.push(row('customer_evidence', null, 'unread_references', { state, text: String(n) }));
    }
  }
  return rows;
}
