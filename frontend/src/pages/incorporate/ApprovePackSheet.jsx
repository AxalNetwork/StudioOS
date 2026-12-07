import React, { useState } from 'react';
import { BTN_PRIMARY, BTN_SECONDARY } from '../team/teamUi.jsx';
import { Pill, TrackerSheet } from './RequestSheet.jsx';
import { day } from './caseTrackerModel.js';

/**
 * D6709 (#6709, INC20B, INC24E) — "Approve your filing pack". The documents
 * the case reads, each appointee's consent to act as the documents record
 * it, and Approve and send. The approval is the founder's answer to the
 * `approval` request, carrying the SHA-256 it was bound to (D6695, D6706):
 * a pack that changed after the request was opened is refused by the Worker,
 * not approved. Nothing reaches the registry before this.
 */
export default function ApprovePackSheet({ request, documents = { read: 'idle' }, phone = false, onApprove, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const docs = documents.read === 'ready' ? documents.value.filter((d) => !d.consent) : [];
  const consents = documents.read === 'ready' ? documents.value.filter((d) => d.consent && d.person) : [];
  const approve = async () => {
    setBusy(true); setError('');
    try { await onApprove(request); } catch (e) {
      setError(e?.code === 'approval_hash_mismatch' ? 'The filing pack changed since this request was opened. Close this and read it again.' : e?.message || 'Your approval could not be sent. Try again.');
    } finally { setBusy(false); }
  };
  return (
    <TrackerSheet phone={phone} width={600} testId="approve-pack" eyebrow={phone ? 'Approval · before the registry' : 'Approval · before anything goes to the registry'}
      title="Approve your filing pack" onClose={onClose}
      meta={phone ? null : <><Pill tone="at" glyph="▲">Waiting for you</Pill>{request.created_at ? <span>{`opened ${day(request.created_at)}`}</span> : null}</>}
      footer={<>
        <button type="button" className={`${BTN_SECONDARY} ${phone ? 'h-12' : ''}`} onClick={onClose} data-testid="approve-not-yet">Not yet</button>
        <button type="button" className={`${BTN_PRIMARY} ${phone ? 'h-12' : ''}`} onClick={approve} disabled={busy || !request.bound_sha256} data-testid="approve-send">{busy ? 'Sending…' : 'Approve and send'}</button>
      </>}>
      <section className="flex flex-col gap-1">
        <h3 className="m-0 font-mono text-[10px] font-medium uppercase tracking-[.11em] text-axal-muted dark:text-gray-400">Documents to be filed</h3>
        {documents.read === 'unread' ? <p role="alert" className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400" data-testid="approve-docs-unread">The documents could not be read. Close this and try again.</p>
          : documents.read !== 'ready' ? <p className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400">Reading…</p>
            : docs.length === 0 ? <Pill tone="nr" glyph="○" testId="approve-docs-none">No documents yet</Pill>
              : (
                <ul className="m-0 flex list-none flex-col p-0" data-testid="approve-docs">
                  {docs.map((d) => (
                    <li key={d.uid} className="flex min-h-[44px] items-center justify-between gap-3 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-800">
                      <b className="text-[13.5px] text-axal-ink dark:text-gray-100">{d.title}</b>
                      {phone ? null : <Pill tone="ok" glyph="✓">Ready</Pill>}
                    </li>
                  ))}
                </ul>
              )}
      </section>
      {consents.length ? (
        <section className="flex flex-col gap-1" data-testid="approve-appointees">
          <h3 className="m-0 font-mono text-[10px] font-medium uppercase tracking-[.11em] text-axal-muted dark:text-gray-400">Appointees</h3>
          <ul className="m-0 flex list-none flex-col p-0">
            {consents.map((d) => (
              <li key={d.uid} className="flex min-h-[44px] items-center justify-between gap-3 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-800">
                <span className="text-[13.5px] text-axal-ink dark:text-gray-100">{d.person}</span>
                {d.signed ? <Pill tone="ok" glyph="✓">{phone ? 'Consented' : 'Consented to act'}</Pill> : <Pill tone="at" glyph="▲">Not yet consented</Pill>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="m-0 rounded-axal-md border border-axal-hairline bg-axal-ground px-3 py-2 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100">
        <b>Nothing is submitted to the registry before you approve.</b> Your formation partner submits the pack after your approval. Axal VC does not file.
      </p>
      {error ? <p role="alert" className="m-0 text-[12.5px] text-axal-destructive dark:text-red-300" data-testid="approve-error">{error}</p> : null}
    </TrackerSheet>
  );
}
