/**
 * D7730 (#7730, canvas D7703-p2 RST-07 A and RST-14 H): the study's completeness, read from #7726's Worker route.
 *
 * Seven topics in the Worker's fixed order, each with its state in words and the stored counts behind it: the
 * references attached by kind, the questions (open, answered, set aside), the evidence marked on those questions
 * (supporting, contradicting, context) and the study's own fields the topic counts. There is no score and no
 * percentage, and nothing is summed across topics. Evidence coverage ("sources answerable in Ask") is a different
 * measure and stays on Overview.
 *
 * STATES. A project with no study reads None and makes no request. A failed read, or one in a shape this screen does
 * not know (a topic missing, out of order, an unknown state or a count that is not a number), reads Unavailable with
 * Retry and draws no topic state: a count is never shown as a guessed 0. A kind the registry declares but cannot read
 * yet is named as not available. The read follows the question list, so a question added, answered or linked shows
 * here without a reload.
 */
import React, { useContext } from 'react';
import { DataState } from '../../../ui/Honesty.jsx';
import { researchStudyStatusApi } from '../../../lib/api/researchStudyStatus.js';
import { useProjectRead } from '../MyResearch.jsx';
import { refKindWord } from './studyEvidenceRead.js';
import { CARD, DT, H2, MUTED } from './StudyParts.jsx';
import { StudyQuestionsContext } from './StudyQuestions.jsx';

/** The Worker's topic order (STUDY_REF_TOPICS) and the words for each. */
export const COMPLETENESS_TOPICS = Object.freeze([
  ['customer_definition', 'Customer definition'], ['demand', 'Demand'], ['size', 'Size'], ['competition', 'Competition'],
  ['pricing', 'Pricing'], ['channels', 'Channels'], ['risks', 'Risks'],
]);

/** D7726's four states, in words. */
export const COMPLETENESS_STATES = Object.freeze({
  nothing_recorded: { words: 'Nothing recorded', glyph: '○', tone: 'text-axal-muted dark:text-gray-400' },
  in_progress: { words: 'In progress', glyph: '◐', tone: 'text-axal-ink dark:text-gray-100' },
  addressed: { words: 'Addressed', glyph: '✓', tone: 'text-emerald-700 dark:text-emerald-300' },
  contradicting_evidence: { words: 'Contradicting evidence', glyph: '△', tone: 'text-amber-800 dark:text-amber-300' },
});

/** The study's own fields a topic counts (D7726 TOPIC_OWN_FIELDS): true/false is recorded or not; a number counts segments. */
const OWN_FIELD_WORDS = {
  'study.product': 'Product',
  'study.product_boundary': 'Product boundary',
  'study.business_model': 'Business model',
  'study.horizon_months': 'Horizon',
  'segments.live': 'Segments',
  'segments.with_buyer_or_end_user': 'Segments with a buyer or user',
  'segments.beachhead': 'Beachhead segment',
  'segments.with_size_basis': 'Segments with a size basis',
  'segments.with_customer_countries': 'Segments with customer countries',
};

const count = (v) => Number.isInteger(v) && v >= 0;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** One topic of the Worker's answer as rows of words, or null when its shape is not the one D7726 returns. */
function topicView(raw, [key, label]) {
  const f = raw?.facts;
  if (!raw || raw.topic !== key || !COMPLETENESS_STATES[raw.state] || !f) return null;
  const q = f.questions, l = f.links, refs = f.references, own = f.own_fields;
  if (![q?.open, q?.answered, q?.set_aside, l?.supporting, l?.contradicting, l?.context].every(count)) return null;
  if (!refs || typeof refs !== 'object' || !Object.values(refs).every(count)) return null;
  if (!own || typeof own !== 'object' || !Object.values(own).every((v) => typeof v === 'boolean' || count(v))) return null;
  if (raw.kinds_not_available != null && !Array.isArray(raw.kinds_not_available)) return null;
  const refRows = Object.entries(refs).filter(([, n]) => n > 0).map(([kind, n]) => `${refKindWord(kind)} ${n}`);
  const refTotal = Object.values(refs).reduce((a, n) => a + n, 0);
  return {
    key, label, state: raw.state, ...COMPLETENESS_STATES[raw.state],
    lines: [
      `${plural(refTotal, 'reference', 'references')}${refRows.length ? ` (${refRows.join(', ')})` : ''}`,
      `${plural(q.open, 'open question', 'open questions')} · ${q.answered} answered · ${q.set_aside} set aside`,
      `${l.supporting} supporting · ${l.contradicting} contradicting · ${l.context} context`,
    ],
    own: Object.entries(own).map(([field, v]) => ({
      field, words: OWN_FIELD_WORDS[field] ?? field.replace(/^\w+\./, '').replace(/_/g, ' '),
      value: typeof v === 'boolean' ? (v ? 'Recorded' : 'Not recorded') : String(v),
    })),
    notAvailable: (raw.kinds_not_available ?? []).map(refKindWord),
  };
}

/** What the panel draws: loading, none (no study), unavailable, or the seven topics in order. */
export function completenessView(read, hasStudy) {
  if (!hasStudy) return { state: 'none' };
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok') return { state: 'unavailable' };
  if (read.value?.recorded === false) return { state: 'none' };
  const topics = read.value?.recorded === true && Array.isArray(read.value.topics) ? read.value.topics : null;
  if (!topics || topics.length !== COMPLETENESS_TOPICS.length) return { state: 'unavailable' };
  const rows = COMPLETENESS_TOPICS.map((t, i) => topicView(topics[i], t));
  return rows.every(Boolean) ? { state: 'value', rows } : { state: 'unavailable' };
}

/** A key that changes whenever the question list does, so completeness is read again after a question write. */
function questionsKey(questions) {
  const rows = Array.isArray(questions?.value?.questions) ? questions.value.questions : [];
  return rows.map((r) => `${r.uid}:${r.version}:${r.status}:${r.topic}:${Array.isArray(r.links) ? r.links.length : ''}`).join('|');
}

function Reader({ projectUid, studyVersion }) {
  const { questions } = useContext(StudyQuestionsContext) ?? {};
  const [read, retry] = useProjectRead(() => researchStudyStatusApi.completeness(projectUid),
    `${projectUid}:${studyVersion}:${questionsKey(questions)}`);
  return <Panel view={completenessView(read, true)} onRetry={retry} />;
}

function Panel({ view, onRetry }) {
  return (
    <section className={CARD} aria-labelledby="study-completeness-h" data-testid="study-completeness">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="study-completeness-h" className={H2}>Completeness</h3>
        <span className={MUTED}>No score, no percentage</span>
      </div>
      {view.state !== 'value' ? (
        <DataState state={view.state} what="Study completeness" onRetry={onRetry} size="block">
          {view.state === 'none' ? 'None. This project has no study, so no topic is measured.' : undefined}
        </DataState>
      ) : (
        <ul className="divide-y divide-axal-hairline dark:divide-gray-700" data-testid="completeness-topics">
          {view.rows.map((r) => (
            <li key={r.key} className="grid gap-1 py-3 sm:grid-cols-[170px_190px_minmax(0,1fr)] sm:gap-3" data-testid={`completeness-${r.key}`}>
              <span className={DT}>{r.label}</span>
              <span className={`text-[13px] font-bold ${r.tone}`} data-state={r.state}>
                <span aria-hidden="true">{r.glyph} </span>{r.words}
              </span>
              <div className="min-w-0 break-words">
                {r.lines.map((line) => <p key={line} className="text-[12.5px] text-axal-ink dark:text-gray-200">{line}</p>)}
                {r.own.length ? (
                  <p className={MUTED}>{r.own.map((o) => `${o.words}: ${o.value}`).join(' · ')}</p>
                ) : null}
                {r.notAvailable.length ? (
                  <p className={MUTED}>Not available yet: {r.notAvailable.join(', ')}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className={MUTED}>Evidence coverage, the sources answerable in Ask, is on Overview and says nothing about completeness.</p>
    </section>
  );
}

export default function StudyCompleteness({ projectUid, hasStudy, studyVersion }) {
  // No study: None, and no request.
  if (!hasStudy) return <Panel view={completenessView(null, false)} />;
  return <Reader projectUid={projectUid} studyVersion={studyVersion} />;
}
