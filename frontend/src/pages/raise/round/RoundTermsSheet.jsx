import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Sheet from '../../../ui/Sheet.jsx';
import { FIELD, LINK, MUTED } from '../useoffunds/UseOfFundsParts';
import { Chip, INK } from './RoundParts.jsx';
import { Footer, useSend } from './RoundGapSheets.jsx';
import { TERM_CHIP, keyKeeper, termChoices, termValue } from './roundReviewModel.js';

/**
 * D10647 part 4 (#10647): one SAFE or note's terms as the latest revision holds them (RRV-04, RRV-P4), and what the
 * founder says of each. A value is typed on the cap table only; here a term is said to be absent, not verified or
 * unreadable. Saving makes the next revision.
 */
export function TermsSheet({ review, uid, query, onClose, onSaved }) {
  const [{ latest, asked }] = useState(() => ({ latest: review.latest, asked: review.latest.review.state === 'in_review' }));
  const it = latest.instruments.items?.find((i) => i.instrument_uid === uid);
  const [said, setSaid] = useState({});
  const send = useSend(), key = useRef(null);
  key.current ??= keyKeeper();
  if (!it) return null;
  const next = latest.revision + 1, off = review.view.viewer.owner ? null : review.view.viewer.reason;
  const moved = it.terms.some((t) => t.state === 'changed_since' || t.state === 'not_in_revision');
  const why = off || (Object.keys(said).length || moved ? null : 'Say something new about a term first.');
  const go = () => {
    const body = { ...(Object.keys(said).length ? { instruments: [{ instrument_uid: uid, terms: said }] } : {}) };
    send.run(() => review.client.save(review.projectId, { ...body, expected_revision: latest.revision, request_key: key.current(body) }),
      (s) => onSaved(s.state === 'unchanged' ? `Nothing changed since r${s.revision}, so no revision was saved.` : `r${s.revision} is saved. r${latest.revision} is kept.`));
  };
  const say = (term) => (e) => { const v = e.target.value; send.setError(''); setSaid((x) => { const { [term]: _, ...rest } = x; return v ? { ...rest, [term]: v } : rest; }); };
  const currency = it.terms.find((t) => t.term === 'currency')?.value;
  const name = it.name || 'Unnamed holder';
  return (
    <Sheet title={`Terms of ${name}`} sub={`${it.kind === 'note' ? 'Convertible note' : 'SAFE'} · as r${latest.revision} holds them`} onClose={onClose} width={640} phone="full" testId="rrv-terms"
      footer={<Footer send={send} onClose={onClose} onGo={go} cta={`Save as r${next}`} testId="rrv-terms-save" why={why} />}>
      <div className="flex flex-col gap-3 px-5 py-4 text-[12.5px]">
        {it.blocking.length ? <p className={`m-0 rounded-[10px] border border-amber-500 bg-amber-50 px-3 py-2.5 dark:bg-amber-500/10 ${INK}`} data-testid="rrv-terms-blocking"><b>≈ Partly specified.</b> No dilution figure and no range until: {it.blocking.map((m) => m.sentence).join(' ')}</p>
          : <p className={`m-0 ${MUTED}`}>Every term that sets its conversion is known.</p>}
        <ul className="m-0 flex list-none flex-col p-0">{it.terms.map((t) => {
          const choices = off ? [] : termChoices(t);
          return (
            <li key={t.term} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-t border-axal-hairline py-2.5 first:border-0 md:grid-cols-[170px_minmax(0,1fr)_200px] dark:border-gray-800" data-testid={`rrv-term-${t.term}`}>
              <b className={INK}>{t.label}</b>
              <span className={`flex flex-wrap items-center gap-2 max-md:justify-end ${INK}`}>{termValue(t, currency)}<Chip chip={TERM_CHIP[t.state] || TERM_CHIP.not_recorded} /></span>
              {choices.length ? <select className={`${FIELD} max-md:col-span-2`} value={said[t.term] || ''} onChange={say(t.term)} aria-label={`What is known of the ${t.label.toLowerCase()}`} data-testid={`rrv-say-${t.term}`}>
                <option value="">Leave as it is</option>{choices.map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select> : null}
            </li>
          );
        })}</ul>
        <p className={`m-0 ${INK}`}>To type a figure, a date or a basis, <Link className={LINK} to={`/raise/cap-table/instrument/${encodeURIComponent(uid)}${query}`}>open {it.name || 'the instrument'} on the cap table</Link>. Then come back and save the next revision, which takes it.</p>
        {moved ? <p className={`m-0 ${INK}`} data-testid="rrv-terms-moved">The cap table has changed since r{latest.revision}. Saving takes what it holds today.</p> : null}
        <p className={`m-0 ${MUTED}`}>Saving makes r{next}. r{latest.revision} is kept, and nothing is sent to an investor.{asked ? ` The review request for r${latest.revision} is withdrawn.` : ''}</p>
      </div>
    </Sheet>
  );
}
