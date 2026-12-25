/**
 * D7736 (#7736, canvas D7703-p4 RST-27, C, D and F) — "Asked to review": the report versions a teammate named the
 * reader on, from `GET /api/research/reviews`. A row opens that one version and nothing else; the study's title is
 * text, never a link. None is a sentence with no count, and a failed read is Unavailable, never None.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { researchStudyReviewsApi } from '../../../lib/api/researchStudyReviews.js';
import { DataState } from '../../../ui/Honesty';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { CARD, DT, FOCUS, H2, MUTED, NOTICE, PRIMARY, SECONDARY } from './StudyParts.jsx';
import { VerdictTag } from './StudyVerdicts.jsx';
import { sharedView } from './studyReviewRead.js';

const Open = ({ row, first }) => (
  <Link className={`${first ? PRIMARY : SECONDARY} max-lg:w-full`} to={`/research/reviews/${encodeURIComponent(row.share)}`}
    aria-label={`Open ${row.title}, version ${row.version}`} data-testid={`review-open-${row.share}`}>Open</Link>
);

function Table({ rows }) {
  return (
    <table className="w-full border-collapse text-left text-[13px] text-axal-ink dark:text-gray-100">
      <thead>
        <tr className="border-b border-axal-hairline dark:border-gray-700">
          {['Study', 'Version', 'Named by', 'Your verdict'].map((h) => <th key={h} scope="col" className={`${DT} py-2 pr-4`}>{h}</th>)}
          <th scope="col" className="py-2"><span className="sr-only">Action</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.share} className="border-b border-axal-hairline align-top last:border-b-0 dark:border-gray-700" data-testid={`review-row-${r.share}`}>
            <td className="break-words py-3 pr-4 font-bold">{r.title}</td>
            <td className="py-3 pr-4">Version {r.version}<div className={MUTED}>{r.taken}</div></td>
            <td className="py-3 pr-4">{r.named}</td>
            <td className="py-3 pr-4"><VerdictTag verdict={r.verdict}>{r.verdictLine}</VerdictTag></td>
            <td className="py-3 text-right"><Open row={r} first={i === 0} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Cards({ rows }) {
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r, i) => (
        <li key={r.share} className="flex flex-col items-start gap-1.5 rounded-lg border border-axal-hairline p-3 text-[13px] text-axal-ink dark:border-gray-700 dark:text-gray-100" data-testid={`review-row-${r.share}`}>
          <b className="max-w-full break-words">{r.title}</b>
          <span>Version {r.version} · {r.taken}</span>
          <span className={MUTED}>{r.named}</span>
          <VerdictTag verdict={r.verdict}>{r.verdictLine}</VerdictTag>
          <Open row={r} first={i === 0} />
        </li>
      ))}
    </ul>
  );
}

export default function StudyReviewList() {
  const phone = usePhoneWidth();
  const [read, setRead] = useState({ status: 'loading' });
  const seq = useRef(0);
  const head = useRef(null);
  const load = useCallback(async () => {
    const id = ++seq.current;
    setRead({ status: 'loading' });
    let next;
    try { next = { status: 'ok', value: await researchStudyReviewsApi.shared() }; } catch (error) { next = { status: 'failed', error }; }
    if (seq.current === id) setRead(next);
  }, []);
  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);
  const v = sharedView(read);

  return (
    <div className="flex flex-col gap-4" data-testid="study-review-list">
      <nav aria-label="Breadcrumb" className={MUTED}>
        <Link to="/account" className="font-bold text-violet-700 hover:underline dark:text-violet-300">Account</Link> / <b aria-current="page">Asked to review</b>
      </nav>
      <div>
        <h1 ref={head} tabIndex={-1} className={`text-[22px] font-extrabold text-axal-ink dark:text-white ${FOCUS}`}>Asked to review</h1>
        <p className={MUTED}>Report versions a teammate named you on. Each one is frozen and read-only, with no download. Newest first.</p>
      </div>
      {v.state === 'loading' ? <section className={CARD} aria-busy="true"><DataState state="loading" size="block" /></section> : null}
      {v.state === 'unavailable' ? (
        <DataState state="unavailable" size="block" what="The versions shared with you" claim="This is not the same as nothing shared with you." retryLabel="Try again"
          onRetry={() => { head.current?.focus?.(); load(); }} data-testid="review-list-unavailable" />
      ) : null}
      {v.state === 'none' ? (
        <section className={CARD} aria-labelledby="review-none-h" data-testid="review-list-none">
          <h2 id="review-none-h" className={H2}>Nothing has been shared with you for review.</h2>
          <p className={MUTED}>When a study’s owner names you on a report version, it appears here.</p>
        </section>
      ) : null}
      {v.state === 'value' ? (
        <>
          <section className={CARD} aria-labelledby="review-list-h" data-testid="review-list-rows">
            <h2 id="review-list-h" className={H2}>Shared with you</h2>
            {phone ? <Cards rows={v.rows} /> : <Table rows={v.rows} />}
          </section>
          <div className={NOTICE}>
            <b>Open goes to the version only.</b>
            <span>Nothing here opens the owner’s project, their other versions or their Library. A verdict is your word on one frozen version. It is never a score, an approval of the venture, or advice.</span>
          </div>
        </>
      ) : null}
    </div>
  );
}
