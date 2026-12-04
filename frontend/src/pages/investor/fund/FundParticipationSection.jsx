import React, { useState } from 'react';
import { SectionLabel } from './FundWorkspaceSupport';
import LpApplicationForm from './LpApplicationForm';
import { SharedProofOfFunds, ProofOfFundsSheet } from '../ProofOfFunds';
import { SubscriptionBooklet } from '../../SpinoutLabLpBooklet';
import { MyCommitment } from '../../SpinoutLabLpCommitment';
import { FeeStatements } from '../../SpinoutLabLpFeeStatement';
import { MyNotices } from '../../SpinoutLabLpNotices';
import FundDocumentsShelf from './FundDocumentsShelf';
import FundHistorySection from './FundHistorySection';
import FundCallSheet from './FundCallSheet';

export default function FundParticipationSection({
  showApply, applicationLoaded, application, prefill, setApplication, derived, proofOn, openProof, portal, err, load, proofTargets, proofKey, proofSheet, setProofSheet, setProofKey,
  reads = null, today = new Date().toISOString().slice(0, 10),
}) {
  // D6130 part 3: the call sheet (VF-07), opened from a call line in My commitment.
  const [call, setCall] = useState(null);
  const notices = reads?.notices ?? null;
  const booklet = reads?.booklet ?? null;
return (
<>
      {/* application — a real submission, upserted per (applicant, fund). */}
      {showApply && application?.status !== 'declined' && (
        <div id="lp-application-entry" className="scroll-mt-6">
          <SectionLabel>Apply to participate</SectionLabel>
          <LpApplicationForm
            loaded={applicationLoaded}
            existing={application}
            prefill={prefill}
            onSubmitted={(saved) => setApplication(saved)}
          />
        </div>
      )}
      {showApply && application?.status === 'declined' && (
        <div className="rounded-xl border border-gray-200 p-4 text-sm dark:border-gray-700" data-testid="lp-application-status">
          <p className="font-semibold">Application declined</p>
          {application.review_note && <p>{application.review_note}</p>}
        </div>
      )}

      {/* D6130 part 2: an application in review, or approved with no position yet,
          is said on the first screen (FundFirstScreen), with the note from the
          fund team and the proof-of-funds door. */}

      {/* D716 (#1866): the Subscription Booklet, for the viewer's own approved application. */}
      {derived.applicationStatus === 'approved' && <SubscriptionBooklet />}

      {/* I5 · My commitment (D372) — the LP's own position, and where
          /lp-portal lands. Drawn for anyone with a holding, and when the read
          failed, so a failure is never mistaken for "no commitment". */}
      {(derived.holdings > 0 || (!portal && !!err)) && (
        <>
          <MyCommitment portal={portal} failed={!portal && !!err} onReload={load} onOpenCall={(line, fundName) => setCall({ line, fundName })}
            proof={proofOn && proofTargets.status === 'ready' ? { targets: proofTargets.read, onShare: openProof } : null} />
          <FeeStatements portal={portal} failed={!portal && !!err} onReload={load} />
        </>
      )}
      {(derived.holdings > 0 || (!portal && !!err)) && (
        <section id="documents" aria-label="Documents" tabIndex={-1} className="scroll-mt-6 space-y-6">
          {/* D6130 part 3 (VF-08): one shelf over every issued document; My notices below keeps each notice's own view. */}
          {portal && <FundDocumentsShelf portal={portal} notices={notices} booklet={booklet} onRetryNotices={reads?.reloadNotices} onRetryBooklet={reads?.reloadBooklet} />}
          <MyNotices portal={portal} />
        </section>
      )}
      {/* D6130 part 3 (VF-12): the dated history of the reader's position. */}
      {derived.holdings > 0 && portal && <FundHistorySection portal={portal} notices={notices} booklet={booklet} application={application} />}
      {call && <FundCallSheet line={call.line} fundName={call.fundName} notices={notices} today={today} onClose={() => setCall(null)} />}

      {/* D752 (#1891) · the proof of funds this investor shared, with views and Revoke. */}
      {proofOn && <SharedProofOfFunds key={proofKey} targetsState={proofTargets} onChanged={proofTargets.reload} />}
      {proofOn && proofSheet && (
        <ProofOfFundsSheet target={proofSheet} consent={proofTargets.read?.consent} minimumCents={proofTargets.read?.minimum_cents}
          onClose={() => setProofSheet(null)}
          onShared={() => { setProofKey((k) => k + 1); proofTargets.reload(); }}
          onTargetsChanged={proofTargets.reload} />
      )}


</>
);
}
