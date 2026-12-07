import { lazy, Suspense } from 'react';
import { stripWanted } from './confirmStripModel';

const ConfirmStrip = lazy(() => import('./ConfirmStrip'));

/**
 * D5582 part 7 (#5582): where a domain screen (the deck after Keep, a template's publication result, a partner's saved
 * quote version) offers WG-15's strip. For anyone who is not a Super Admin it renders nothing and loads nothing: the
 * strip's code and its read stay out of the founder's, HQ author's and partner's page, which is unchanged.
 */
export default function ConfirmStripSlot({ user, kind, sourceId, testId }) {
  if (!stripWanted(user, kind, sourceId)) return null;
  return (
    <Suspense fallback={null}>
      <ConfirmStrip kind={kind} sourceId={String(sourceId)} testId={testId} />
    </Suspense>
  );
}
