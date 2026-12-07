/**
 * D6000 (#6000, V3): Retry on a Customer research row whose transcription
 * failed. It calls the existing `POST /founder/validate/sessions/:id/process`
 * ("retry a failed or stale run, from the stage it reached"), then reads the
 * table again, so the row shows the state the Worker now records. The read
 * sends a session id to a writer only, so a reader gets no Retry. A refusal
 * opens one dialog with the Worker's sentence; nothing changes on the row.
 */
import Lightbox from '../../ui/Lightbox';

const FAILED = 'The retry did not start. The audio is kept, and nothing on this interview changed.';

/** `{ text, label, onClick }` for a failed row a writer can retry, else null. */
export function retryTranscriptionAction(row, ctx, run) {
  if (!ctx?.canWrite || row?.state !== 'failed' || row?.sessionId == null || typeof run !== 'function') return null;
  const close = () => ctx.openDialog?.(null);
  return {
    text: 'Retry',
    // On a phone the row's tap is Retry, ahead of opening the interview (VA03m).
    primary: true,
    label: `Retry the transcription for ${row.name || 'this interview'}`,
    onClick: async () => {
      try {
        await run(row.sessionId);
        ctx.reload?.();
      } catch (err) {
        ctx.openDialog?.(
          <Lightbox label="The retry did not start" title="The retry did not start" onClose={close} testId="research-retry-refused">
            <p role="alert" className="m-0 text-[13px] leading-relaxed text-axal-ink dark:text-gray-100">{err?.message || FAILED}</p>
          </Lightbox>,
        );
      }
    },
  };
}
