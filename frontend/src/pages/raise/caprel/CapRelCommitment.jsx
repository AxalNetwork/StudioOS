import { useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import { cyclesWrite } from '../../../lib/api/cycles';
import { CURRENCY_CODES } from '../../../lib/money.js';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { Lightbox } from '../../../ui';
import { COMMITMENT_CHOICES, commitmentBody, commitmentForm, commitmentOf, statusCounts } from './capRelModel';

/**
 * D6076 (#6076) — how sure an investor's commitment is, and what backs it, to
 * the canvas's CRL6 (`dStatus`): the amount and its currency, then Soft, Signed
 * outside Axal with a file from the data room, or Received outside Axal with
 * the day the money arrived. `CapRelPipeline.jsx` opens it on a card's own
 * Status and draws the same fields when one card moves to Committed.
 *
 * Every value is the founder's. A blank amount is saved as "Amount not
 * recorded", never 0. A save carries the card as it was opened
 * (`commitment_token`), so one made over someone else's change is refused and
 * nothing is written.
 */

const MUTED = 'text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-violet-600';
const FIELD = `w-full rounded-lg border border-axal-hairline bg-white px-3 py-2 text-[13px] max-lg:min-h-11 text-axal-ink ${FOCUS} dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100`;
const EYE = `text-[10.5px] font-extrabold uppercase tracking-[.06em] ${MUTED}`;
const BTN = `inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-[12.5px] font-semibold disabled:opacity-50 lg:min-h-[36px] ${FOCUS}`;
const BTN_P = `${BTN} border-axal-violet bg-axal-violet text-white hover:bg-violet-700 dark:border-violet-500 dark:bg-violet-600 dark:hover:bg-violet-500`;
const BTN_S = `${BTN} border-axal-hairline bg-white text-axal-ink hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800`;
const ALERT = 'm-0 text-[12.5px] text-red-700 dark:text-red-300';

/** The round's currency, so a new amount starts in the one the round adds up. A failed read leaves the check's currency. */
function useRoundCurrency(projectId) {
  const [currency, setCurrency] = useState(null);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.raiseRound(projectId))
      .then((d) => { if (live) setCurrency(d?.round?.currency || null); })
      .catch(() => { if (live) setCurrency(null); });
    return () => { live = false; };
  }, [projectId]);
  return currency;
}

/** The venture's data-room files, read when Signed or Received is chosen. */
function useRoomFiles(projectId, wanted) {
  const [n, setN] = useState(0);
  const [state, setState] = useState({ status: 'loading', files: [] });
  useEffect(() => {
    if (!wanted) return undefined;
    let live = true;
    setState({ status: 'loading', files: [] });
    (async () => {
      try {
        const p = await api.getProject(projectId);
        const room = await api.dataRoom(p.uid);
        if (live) setState({ status: 'ready', files: (room?.files || []).map((f) => ({ id: f.id, name: f.name })) });
      } catch (e) {
        if (live) setState({ status: e?.status === 403 ? 'refused' : 'unreadable', files: [] });
      }
    })();
    return () => { live = false; };
  }, [projectId, wanted, n]);
  return { ...state, reload: () => setN((x) => x + 1) };
}

function RoomFile({ projectId, value, onChange, required }) {
  const room = useRoomFiles(projectId, true);
  const missing = value !== '' && room.status === 'ready' && !room.files.some((f) => String(f.id) === value);
  return (
    <div className="flex flex-col gap-1">
      <label className="flex flex-col gap-1.5"><span className={EYE}>Signed document{required ? '' : ' (optional)'}</span>
        <select className={FIELD} value={value} disabled={room.status !== 'ready'} onChange={(e) => onChange(e.target.value)} data-testid="caprel-commitment-file">
          <option value="">{room.status === 'loading' ? 'Reading the data room…' : 'Attach a file'}</option>
          {missing ? <option value={value}>The attached file, no longer in the data room</option> : null}
          {room.files.map((f) => <option key={f.id} value={String(f.id)}>{f.name}</option>)}
        </select>
      </label>
      {room.status === 'unreadable' ? (
        <p role="alert" className={ALERT} data-testid="caprel-commitment-file-unreadable">The data room could not be read. This is not a claim that it is empty.{' '}
          <button type="button" className="font-semibold underline" onClick={room.reload}>Try again</button></p>
      ) : null}
      {room.status === 'refused' ? <p role="alert" className={ALERT} data-testid="caprel-commitment-file-refused">You do not have access to this venture’s data room, so you cannot attach a file here.</p> : null}
      {room.status === 'ready' && !room.files.length ? <p className={`m-0 text-[12px] ${MUTED}`} data-testid="caprel-commitment-file-none">The data room has no file yet. Add the signed document there first.</p> : null}
      {missing ? <p className="m-0 text-[12px] text-amber-800 dark:text-amber-300">The document attached before is no longer in the data room. Attach another.</p> : null}
    </div>
  );
}

/** The form's state for one card. The currency follows the round until the founder picks one or an amount is already saved. */
export function useCommitment(projectId, prospect) {
  const [f, setF] = useState(() => commitmentForm(prospect));
  const round = useRoundCurrency(projectId);
  const currency = f.currency || round || prospect.currency || 'USD';
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  return { f, currency, round, set, result: commitmentBody({ ...f, currency }, prospect.commitment_token) };
}

/** CRL6's fields. */
export function CommitmentFields({ projectId, prospect, form }) {
  const { f, currency, round, set } = form;
  const was = commitmentOf(prospect);
  return (
    <div className="flex flex-col gap-3" data-testid="caprel-commitment-fields">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_120px]">
        <label className="flex flex-col gap-1.5"><span className={EYE}>Amount</span>
          <input className={`${FIELD} font-mono`} inputMode="decimal" placeholder="Type an amount" value={f.amount} onChange={(e) => set({ amount: e.target.value })} data-testid="caprel-commitment-amount" /></label>
        <label className="flex flex-col gap-1.5"><span className={EYE}>Currency</span>
          <select className={FIELD} value={currency} onChange={(e) => set({ currency: e.target.value })} data-testid="caprel-commitment-currency">
            {CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
      </div>
      {f.amount.trim() === '' ? <p className={`m-0 text-[12px] ${MUTED}`} data-testid="caprel-commitment-blank">Left blank, the amount stays “Amount not recorded”. It is never counted as 0.</p> : null}
      {round && f.amount.trim() !== '' && currency !== round ? <p className="m-0 text-[12px] text-amber-800 dark:text-amber-300" data-testid="caprel-commitment-other-currency">The round is in {round}. An amount in {currency} is listed and never added to it.</p> : null}
      {was.basis === 'check' && was.text ? (
        <p className="m-0 text-[12px] text-amber-800 dark:text-amber-300" data-testid="caprel-commitment-from-check">
          {statusCounts(prospect.commit_status)
            ? `The round counts ${was.text} from this investor today. That is their indicative check, not a commitment you recorded. Saving replaces it in the round with what you type here, or with no amount if you leave it blank.`
            : `Their indicative check is ${was.text}. It is not used as the commitment.`}
        </p>
      ) : null}
      <fieldset className="m-0 flex flex-col gap-2.5 border-0 p-0" data-testid="caprel-status-field">
        <legend className="sr-only">How sure is it?</legend>
        {COMMITMENT_CHOICES.map((o) => (
          <div key={o.value || 'none'} className="flex flex-col gap-2">
            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 lg:min-h-0">
              <input type="radio" className={`mt-0.5 h-4 w-4 flex-none accent-violet-600 ${FOCUS}`} name="caprel-status" value={o.value} checked={f.status === o.value} onChange={() => set({ status: o.value })} data-testid={`caprel-status-${o.value || 'none'}`} />
              <span className="min-w-0"><span className={`block text-[13px] font-semibold ${INK}`}>{o.label}</span><span className={`block text-[12px] ${MUTED}`}>{o.hint}</span></span>
            </label>
            {f.status === o.value && (o.value === 'signed' || o.value === 'wired') ? (
              <div className="flex flex-col gap-3 pl-6">
                {o.value === 'wired' ? (
                  <label className="flex flex-col gap-1.5"><span className={EYE}>Date the money arrived</span>
                    <input className={FIELD} type="date" value={f.received_on} onChange={(e) => set({ received_on: e.target.value })} data-testid="caprel-commitment-received" /></label>
                ) : null}
                <RoomFile projectId={projectId} value={f.file} onChange={(file) => set({ file })} required={o.value === 'signed'} />
              </div>
            ) : null}
          </div>
        ))}
      </fieldset>
      <p className={`m-0 text-[12px] ${MUTED}`}>A status you do not set stays “Status not recorded” and is not counted as committed. Eadwyn never sets a status or an amount.</p>
    </div>
  );
}

/** One commitment save's outcome: busy, the sentence for a failure, and whether the card changed since it was opened. */
export function useCommitmentSave() {
  const [s, setS] = useState({ busy: false, error: '', changed: false });
  const run = async (fn) => {
    setS({ busy: true, error: '', changed: false });
    try { await fn(); setS({ busy: false, error: '', changed: false }); return true; } catch (e) {
      setS({ busy: false, error: userFacingRaiseError(e, { fallback: 'The commitment could not be saved' }), changed: e?.code === 'changed_since_open' });
      return false;
    }
  };
  return { ...s, run };
}

/** The canvas's two buttons, with the refusal above them. `changed` offers the latest card instead of a second try. */
export function CommitmentFooter({ save, problem, leave, onLeave, cta, onGo, onLatest, testId }) {
  const [tried, setTried] = useState(false);
  const error = save.error || (tried ? problem : '');
  return (
    <div className="flex flex-col gap-2">
      {error ? <p role="alert" className={ALERT} data-testid={`${testId}-error`}>{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={BTN_S} onClick={onLeave} disabled={save.busy} data-testid={`${testId}-leave`}>{leave}</button>
        {save.changed
          ? <button type="button" className={BTN_P} onClick={onLatest} data-testid={`${testId}-latest`}>Review the latest</button>
          : <button type="button" className={BTN_P} disabled={save.busy} onClick={() => { setTried(true); if (!problem) onGo(); }} data-testid={`${testId}-go`}>{save.busy ? 'Saving…' : cta}</button>}
      </div>
    </div>
  );
}

function StatusForm({ projectId, prospect, name, onClose, onDone }) {
  const form = useCommitment(projectId, prospect);
  const save = useCommitmentSave();
  const go = async () => {
    if (await save.run(() => cyclesWrite.raise.prospectUpdate(projectId, prospect.id, form.result.body))) { onDone?.(); onClose(); }
  };
  return (
    <Lightbox label="Commitment status" testId="caprel-status-dialog" onClose={onClose} width={560} title={`How sure is ${name}’s commitment?`} sub="Only what you set here counts."
      footer={<CommitmentFooter testId="caprel-status" save={save} problem={form.result.error} leave={prospect.commit_status ? 'Cancel' : 'Leave it unset'} onLeave={onClose} cta="Save status" onGo={go} onLatest={() => onDone?.()} />}>
      <div className="px-5 py-4"><CommitmentFields projectId={projectId} prospect={prospect} form={form} /></div>
    </Lightbox>
  );
}

/** A committed investor's commitment on its own (CRL6). A re-read that changed the card starts the form again from it. */
export function StatusDialog(props) {
  return <StatusForm key={props.prospect.commitment_token} {...props} />;
}
