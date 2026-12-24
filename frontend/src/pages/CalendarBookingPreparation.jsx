// D8732 part 4 (#8732, SAV02) — "Preparation" on an advisor session in the
// Calendar item drawer: the founder's questions and the links they shared, read
// for this one booking (`GET /api/advisors/bookings/:id/preparation`, D10083).
// The states and the words are in advisor/bookingPreparationView.js.
import { useEffect, useState } from 'react';
import { advisorPreparationApi } from '../lib/api/advisorPreparation';
import { Unreadable } from '../ui';
import { preparationView } from './advisor/bookingPreparationView';

const INK = 'text-axal-ink dark:text-gray-200';
const MUTED = 'text-axal-muted dark:text-gray-400';
const EYEBROW = 'text-[10.5px] font-extrabold uppercase tracking-[.07em] text-axal-muted dark:text-gray-400';
const SECTION = 'flex flex-col gap-1.5 border-t border-axal-hairline px-5 py-3.5 dark:border-gray-700';
const LINK = 'inline-flex min-h-[44px] items-center break-words font-semibold text-axal-violet hover:text-axal-violet-deep sm:min-h-0 dark:text-violet-400 dark:hover:text-violet-300';

export default function CalendarBookingPreparation({ bookingId, founder, status }) {
  const [read, setRead] = useState({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let left = false;
    setRead({ status: 'loading' });
    advisorPreparationApi.readBookingPreparation(bookingId).then(
      (body) => { if (!left) setRead({ status: 'ok', body }); },
      (e) => { if (!left) setRead({ status: 'error', httpStatus: e?.status }); },
    );
    return () => { left = true; };
  }, [bookingId, attempt]);

  const v = preparationView(read, { id: bookingId, founder, status });
  if (v.state === 'hidden') return null;
  return (
    <section className={SECTION} data-testid="cal-item-preparation">
      <h3 className={`m-0 ${EYEBROW}`}>Preparation</h3>
      {v.state === 'loading' ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="cal-item-preparation-loading">Reading…</p> : null}
      {v.state === 'unreadable'
        ? <div data-testid="cal-item-preparation-unreadable"><Unreadable what="The preparation" claim="That is not the same as nothing being prepared." onRetry={() => setAttempt((n) => n + 1)} /></div>
        : null}
      {v.state === 'not_recorded' ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="cal-item-preparation-none">{v.line}</p> : null}
      {v.state === 'recorded' ? (
        <>
          {v.questions
            ? <p className={`m-0 whitespace-pre-line break-words text-[13px] leading-relaxed ${INK}`} data-testid="cal-item-preparation-questions">{v.questions}</p>
            : <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="cal-item-preparation-no-questions">{v.questionsLine}</p>}
          {v.links.length ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {v.links.map((l, i) => (
                <li key={i} className="text-[12.5px]" data-testid="cal-item-preparation-link">
                  <a className={LINK} href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>
                  <span className={MUTED}> · {l.host}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {v.withheldLine ? <p className={`m-0 text-[12px] ${MUTED}`} data-testid="cal-item-preparation-withheld">{v.withheldLine}</p> : null}
          {v.endedLine ? <p className={`m-0 text-[12px] ${MUTED}`} data-testid="cal-item-preparation-ended">{v.endedLine}</p> : null}
          <p className={`m-0 text-[11.5px] ${MUTED}`} data-testid="cal-item-preparation-whose">{v.whose}</p>
        </>
      ) : null}
    </section>
  );
}
