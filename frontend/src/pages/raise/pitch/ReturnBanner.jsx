import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { reportError } from '../../../lib/log';
import { markSeen, unseenBatches } from './deckV2Adapter';
import { NEW_PATH } from './newDeckModel';
import { REVIEW, returnBanner, runReviewHref } from './buildRunModel';

/**
 * D9105 (#9105, PD-2 pd2c) — "Your build finished while you were away. N
 * cards are waiting." with Review, on the studio's home.
 *
 * It reads the deck's finished runs nobody has opened
 * (`GET /api/decks/:id/batches?state=done&unseen=1`, D1600, through
 * `deckV2Adapter.unseenBatches`) for each id in `deckIds`: the current version,
 * and the newest version after it that is not current, where a deck build
 * writes (`bannerDeckIds`). It draws the newest run; more than one says so in a
 * few words, and Review opens the newest.
 *
 *   · Loading draws nothing (no skeleton, no jump). No run, no version, or a
 *     404 (anyone but the deck's writers) draws nothing.
 *   · A read that fails otherwise draws nothing and is reported.
 *   · Review marks the run seen (`markSeen`) and opens its proposal on New
 *     deck. A Seen that fails is reported and the review still opens; the
 *     banner is not cleared, so it comes back until a later Seen succeeds.
 */
export default function ReturnBanner({ deckIds = [], q = '', testId = 'pitch-return-banner' }) {
  const navigate = useNavigate();
  const [banner, setBanner] = useState(null);
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(deckIds.filter((id) => id != null));

  useEffect(() => {
    const ids = JSON.parse(key);
    setBanner(null);
    if (!ids.length) return undefined;
    let live = true;
    Promise.all(ids.map((id) => unseenBatches(id).then((a) => ({ id, a })))).then((answers) => {
      if (!live) return;
      const reads = [];
      for (const { id, a } of answers) {
        if (a?.available === true) reads.push({ deckId: id, batches: a.value?.batches });
        else if (a?.unreadable) reportError('pitch-return-banner', a);
      }
      setBanner(returnBanner(reads));
    });
    return () => { live = false; };
  }, [key]);

  if (!banner) return null;
  const review = async () => {
    if (busy) return;
    setBusy(true);
    const seen = await markSeen(banner.batchUid);
    if (seen?.available !== true) reportError('pitch-return-banner', seen);
    setBusy(false);
    navigate(runReviewHref(NEW_PATH, q, banner.deckId, banner.batchUid));
  };
  return (
    <div role="status" className="flex flex-wrap items-center gap-2.5 rounded-[10px] bg-amber-300 px-3 py-2.5 text-[12.5px] font-semibold text-amber-900 dark:border dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200" data-testid={testId}>
      <span className="min-w-[200px] flex-1" data-testid={`${testId}-line`}>
        {banner.line}{banner.more ? <span className="block text-[11.5px] font-medium" data-testid={`${testId}-more`}>{banner.more}</span> : null}
      </span>
      <button type="button" onClick={review} disabled={busy} data-testid={`${testId}-review`}
        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[8px] border border-amber-900/30 bg-white px-3 text-[12px] font-bold text-amber-900 hover:bg-amber-50 disabled:opacity-60 sm:min-h-[28px] sm:w-auto dark:border-amber-700 dark:bg-gray-900 dark:text-amber-200 dark:hover:bg-gray-800">
        {REVIEW}
      </button>
    </div>
  );
}
