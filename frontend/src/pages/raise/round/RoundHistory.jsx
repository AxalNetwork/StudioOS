import { useRef, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { BTN_GHOST, MUTED, Skeleton, useRead } from '../useoffunds/UseOfFundsParts';
import { BOX, Chip, INK, TD, TH, WhyButton } from './RoundParts.jsx';
import { CompareTable, RoundPage, SideMissing } from './RoundCompare.jsx';
import { Footer, useSend } from './RoundGapSheets.jsx';
import { REVISION_CHIP, changedWords, dayText, keyKeeper, personName, plural, returnRows, reopened, verdictWords } from './roundReviewModel.js';

/**
 * D10647 part 4 (#10647): the round's revisions and "Return to" an earlier one (RRV-05, RRV-P5). Returning saves the
 * next revision with the old terms (Q1, option A): nothing is edited or removed.
 */
export function HistoryView({ review, phone, onBack, onCompare }) {
  const { view, latest } = review;
  const [open, setOpen] = useState(null);
  const off = view.viewer.owner ? null : view.viewer.reason;
  const chosen = view.revisions.find((r) => r.uid === open);
  const what = (r, i) => { const w = changedWords(r, view.revisions[i + 1]); return !r.terms ? r.terms_reason : w ? w[0].toUpperCase() + w.slice(1) : 'What changed is not in hand'; };
  // An answer is kept with the version it was about, whatever came later.
  const answer = (r) => (r.review.verdict ? <span className={`block text-[12px] ${MUTED}`} data-testid={`rrv-answer-${r.revision}`}>{verdictWords(r.review)}{r.review.verdict.reason ? <>: <span className="whitespace-pre-wrap break-words">{r.review.verdict.reason}</span></> : ''}</span> : null);
  const actions = (r) => (r.uid === latest.uid ? <span className={`text-[12px] ${MUTED}`}>Latest</span> : (
    <span className="flex flex-wrap items-center gap-2">
      <button type="button" className={BTN_GHOST} onClick={() => onCompare(`revision:${r.uid}`)} aria-label={`Compare r${r.revision} with r${latest.revision}`} data-testid={`rrv-compare-${r.revision}`}>Compare</button>
      <WhyButton why={off || (r.terms ? null : r.terms_reason)} showWhy={false} onClick={() => setOpen(r.uid)} testId={`rrv-return-${r.revision}`}>Return to r{r.revision}</WhyButton>
    </span>
  ));
  const state = (r) => <Chip chip={REVISION_CHIP[r.state] || REVISION_CHIP.draft} />;
  return (
    <RoundPage title="Round revisions" sub={`Every revision is kept as it was saved. ${view.issued.reason}`} back={onBack} testId="rrv-history">
      {off ? <p className={`m-0 text-[12.5px] ${MUTED}`}>{off}</p> : null}
      <section className={BOX} aria-label="Revisions, newest first">
        {phone ? (
          <ul className="m-0 flex list-none flex-col p-0">{view.revisions.map((r, i) => (
            <li key={r.uid} className="flex flex-col gap-1.5 border-t border-axal-hairline py-3 first:border-0 dark:border-gray-800" data-testid={`rrv-rev-${r.revision}`}>
              <span className={`flex flex-wrap items-center gap-2 text-[13px] ${INK}`}><b>r{r.revision}</b>{state(r)}<span className={MUTED}>{dayText(r.made_at)} · {personName(r.made_by)}</span></span>
              <span className={`text-[12.5px] ${INK}`}>{what(r, i)}{answer(r)}</span>{actions(r)}</li>
          ))}</ul>
        ) : (
          <table className="w-full border-collapse"><caption className="sr-only">The round’s revisions, newest first</caption>
            <thead><tr>{['Rev.', 'State', 'What changed', 'By', 'When', 'Action'].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
            <tbody>{view.revisions.map((r, i) => (
              <tr key={r.uid} data-testid={`rrv-rev-${r.revision}`}><th scope="row" className={`${TD} text-left font-bold`}>r{r.revision}</th><td className={TD}>{state(r)}</td><td className={TD}>{what(r, i)}{answer(r)}</td><td className={TD}>{personName(r.made_by)}</td><td className={`${TD} whitespace-nowrap`}>{dayText(r.made_at)}</td><td className={TD}>{actions(r)}</td></tr>
            ))}</tbody></table>
        )}
        {view.revisions_not_listed ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="rrv-not-listed">{plural(view.revisions_not_listed, 'earlier revision')} not listed here.</p> : null}
      </section>
      {chosen ? <ReturnSheet review={review} to={chosen} onClose={() => setOpen(null)} onDone={(text) => onBack(text, true)} /> : null}
    </RoundPage>
  );
}

function ReturnSheet({ review, to, onClose, onDone }) {
  // What was open when the dialog opened: a revision saved meanwhile is refused by the Worker, never gone back over.
  const [{ latest, view }] = useState(() => ({ latest: review.latest, view: review.view }));
  const phone = usePhoneWidth();
  const send = useSend(), key = useRef(null);
  key.current ??= keyKeeper();
  const next = latest.revision + 1;
  const read = useRead(() => review.client.compare(review.projectId, `revision:${latest.uid}`, `return:${to.uid}`), `rrv-return:${review.projectId}:${latest.uid}:${to.uid}`);
  const out = read.status === 'ready' ? read.data : null;
  const go = () => send.run(() => review.client.returnTo(review.projectId, to.uid, { expected_revision: latest.revision, request_key: key.current([to.uid, latest.revision]) }),
    (s) => onDone(s.state === 'unchanged' ? `r${s.revision} already has the terms of r${to.revision}, so no revision was saved.` : `r${s.revision} is saved with the terms of r${to.revision}. r${latest.revision} is kept.`));
  const gaps = out?.b.changed ? reopened(latest.gaps, out.b.changed) : null;
  return (
    <Sheet title={`Return to r${to.revision}?`} sub={`This makes r${next}, a new draft with r${to.revision}’s terms. r${latest.revision} is kept. Nothing is deleted.`} onClose={onClose} width={640} phone="full" testId="rrv-return-sheet"
      footer={<Footer send={send} onClose={onClose} onGo={go} cta={`Make r${next} from r${to.revision}`} testId="rrv-return-go" />}>
      <div className="flex flex-col gap-3 px-5 py-4 text-[12.5px]">
        {read.status === 'unreadable' ? <div role="alert" className="flex flex-wrap items-center gap-2" data-testid="rrv-return-unread"><span className={INK}>What r{next} would add up to could not be read. You can still return: only the terms are copied.</span><button type="button" className={BTN_GHOST} onClick={read.reload}>Try again</button></div>
          : !out ? <Skeleton lines={5} /> : (
            <>
              <CompareTable rows={returnRows(latest.terms, to.terms, out, view.round)} heads={[`r${latest.revision}, now`, `r${next}, from r${to.revision}`]} phone={phone} caption={`r${latest.revision} and what r${next} would hold`} testId="rrv-return-table" />
              <SideMissing side={{ ...out.a, name: `r${latest.revision}` }} query={`?project_id=${review.projectId}`} /><SideMissing side={{ ...out.b, name: `r${next}` }} query={`?project_id=${review.projectId}`} />
              {gaps === null ? null : gaps.length ? <p className={`m-0 ${INK}`} data-testid="rrv-return-gaps"><b>{plural(gaps.length, 'readiness gap')}</b> {gaps.length === 1 ? 'gives' : 'give'} up {gaps.length === 1 ? 'its' : 'their'} evidence, and {gaps.length === 1 ? 'opens' : 'open'} again if done: {gaps.map((g) => g.label).join(', ')}.</p> : null}
            </>
          )}
        <p className={`m-0 ${MUTED}`}>Nothing is sent to an investor.{latest.state === 'in_review' ? ` The review request for r${latest.revision} is withdrawn.` : ''} What is known of each instrument stays as it is today.</p>
      </div>
    </Sheet>
  );
}
