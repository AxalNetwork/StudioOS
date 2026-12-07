import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lightbox } from '../../../ui';
import { REPORT_ACTIONS, REPORT_LABELS, reportDate } from './reportInboxModel.js';
import { button, link, notice, primary, problem } from './reportInboxStyles.js';

export default function ReportMoveDialog({ report, target, verify, save, onClose, onMissing, onSaved, reviewLabel }) {
  const [stage, setStage] = useState('review');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState(null);
  const lock = useRef(false);
  const codeRef = useRef(null);
  const id = useId();
  const action = REPORT_ACTIONS[target];
  const label = REPORT_LABELS[target];
  const close = () => { if (!lock.current) (failure === 'missing' ? onMissing() : onClose()); };

  useEffect(() => { if (stage === 'verify') codeRef.current?.focus?.(); }, [stage, failure]);

  async function confirm(event) {
    event.preventDefault();
    if (lock.current || code.length !== 6) return;
    lock.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await verify(code);
      if (result?.ok !== true) throw new Error('Unexpected step-up receipt');
    } catch (error) {
      const unconfigured = error?.code === 'totp_not_configured';
      const invalid = error?.status === 401 || error?.code === 'totp_invalid';
      setFailure(unconfigured ? 'authenticator' : invalid ? 'code' : 'verify');
      setCode('');
      lock.current = false;
      setBusy(false);
      return;
    }

    try {
      const result = await save(report.uid, target);
      if (result?.ok !== true || result.uid !== report.uid || result.status !== target) {
        throw new Error('Unexpected report status receipt');
      }
      onSaved(target);
    } catch (error) {
      setFailure(error?.status === 404 ? 'missing'
        : error?.code === 'factor_required' || error?.data?.required_factor === 'totp' || error?.data?.detail === 'TOTP required' ? 'authenticator'
          : error?.status === 403 ? 'refused' : 'save');
      setCode('');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const unusable = ['missing', 'authenticator', 'refused'].includes(failure);
  return (
    <Lightbox label={action + ' report'} title={action + ' report?'} eyebrow={reviewLabel || "Change status"} sub={report.uid}
      onClose={close} phone="sheet" width={600} testId="security-report-move">
      <div className="space-y-4 text-sm">
        <div className="rounded-lg bg-axal-ground p-3 dark:bg-gray-900">
          <p className="font-semibold">{report.affected}</p>
          <p>Chosen status · {REPORT_LABELS[report.status]} → <strong>{label}</strong></p>
        </div>
        {target === 'open' && report.resolved_at && <p>First resolved stays {reportDate(report.resolved_at)}.</p>}
        {stage === 'review' && <>
          <p>The member can see the new status in Help. Your status change is recorded in the admin audit log.</p>
          <div className="flex justify-end gap-2">
            <button type="button" className={button} onClick={close}>Cancel</button>
            <button type="button" className={primary} data-testid="security-report-continue" onClick={() => setStage('verify')}>{action}</button>
          </div>
        </>}
        {stage === 'verify' && (
          <form className="space-y-3" onSubmit={confirm}>
            {failure === 'code' && <p id={id + '-error'} className={problem} role="alert">That code did not match. {label} is still chosen.</p>}
            {failure === 'verify' && <p className={problem} role="alert">The code could not be verified. Try a fresh code.</p>}
            {failure === 'save' && <p className={problem} role="alert">The status change could not be confirmed. Verify with a fresh code to try again.</p>}
            {failure === 'refused' && <p className={problem} role="alert">The status change was refused. Only HQ Super Admins can move a report.</p>}
            {failure === 'missing' && <p className={notice} role="alert">There is no such report.</p>}
            {failure === 'authenticator' && (
              <div className={notice} role="alert">
                <p>Changing a report’s status requires a session signed in with an authenticator app.</p>
                <Link className={link} to="/account/security">Open Account › Security</Link>
              </div>
            )}
            {!unusable && <>
              <label htmlFor={id + '-code'} className="block font-semibold">Code from your authenticator app</label>
              <input id={id + '-code'} ref={codeRef} type="text" inputMode="numeric" autoComplete="one-time-code"
                value={code} maxLength={6} disabled={busy} aria-invalid={failure === 'code' || undefined}
                aria-describedby={failure === 'code' ? id + '-error' : undefined}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                className="w-full max-w-[14rem] rounded-lg border border-axal-hairline px-3 py-2 font-mono text-lg tracking-[.3em] dark:border-gray-700 dark:bg-gray-900" />
            </>}
            <div className="flex justify-end gap-2">
              <button type="button" className={button} disabled={busy} onClick={close}>{unusable ? 'Close' : 'Cancel'}</button>
              {!unusable && <button type="submit" className={primary} disabled={busy || code.length !== 6}>
                {busy ? 'Verifying…' : 'Verify and ' + action.toLowerCase()}
              </button>}
            </div>
          </form>
        )}
      </div>
    </Lightbox>
  );
}
