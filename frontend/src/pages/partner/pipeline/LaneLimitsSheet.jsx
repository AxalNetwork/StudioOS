import React, { useRef, useState } from 'react';
import Sheet from '../../../ui/Sheet';
import { ghostButtonClass } from '../kit';
import { laneLimitAttribution, parseLaneLimit } from './negotiationLaneLimits';

const INVALID = 'Use a whole number, 0 or more, or Clear for no limit.';
const button = `${ghostButtonClass} min-h-[44px] disabled:opacity-50`;

function LimitRow({ lane, limit, change, count, fill, locked, readOnly, saving, onSave }) {
  const { key, name } = lane;
  const [draft, setDraft] = useState(fill == null ? null : String(fill));
  const [status, setStatus] = useState(null);
  const current = limit == null ? '' : String(limit);
  const input = draft ?? current;
  const fieldId = `lane-limit-${key}`;
  const invalid = status?.kind === 'invalid';
  const failed = status?.kind === 'failed';
  const pendingClear = failed && status.limit === null;
  const steppedValue = parseLaneLimit(input) ?? limit ?? 0;
  // A lane whose limit could not be read (`undefined`) says nothing about who set it.
  const attribution = limit === undefined ? null : laneLimitAttribution(change, limit);

  const changeDraft = (value) => {
    setDraft(value);
    setStatus(null);
  };

  const save = async (clear) => {
    if (locked || limit === undefined || (!clear && !failed && input === current)) return;
    const next = clear ? null : parseLaneLimit(input);
    if (next === undefined) {
      setStatus({ kind: 'invalid' });
      return;
    }
    const kind = await onSave(key, next);
    setStatus({ kind, limit: next, previous: limit });
    if (kind === 'saved') setDraft(null);
  };

  return (
    <form aria-label={`Change limit for ${name}`} onSubmit={(event) => { event.preventDefault(); void save(pendingClear); }}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 rounded-lg border border-axal-hairline p-3 dark:border-gray-700">
      <div className="col-span-2 flex flex-wrap items-baseline justify-between gap-x-2">
        <label htmlFor={fieldId} className="text-sm font-bold">Limit for {name}</label>
        <span className="text-xs text-axal-muted">{count == null ? 'Open count unavailable' : `Now: ${count} open`}</span>
      </div>
      <div className="flex min-w-0 items-stretch gap-1">
        <input type="text" inputMode="numeric" id={fieldId} value={input}
          placeholder={limit === undefined ? 'Unavailable' : 'No limit'} disabled={locked || limit === undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid || failed ? `${fieldId}-feedback` : undefined}
          onChange={(event) => changeDraft(event.target.value)}
          className="min-h-[44px] w-full min-w-0 rounded-lg border border-axal-hairline bg-white px-2 font-mono text-sm dark:border-gray-700 dark:bg-gray-900" />
        {!readOnly && (
          <div className="flex gap-1 sm:hidden">
            <button type="button" aria-label={`Decrease limit for ${name}`}
              className={`${button} min-w-[44px]`} disabled={locked || limit === undefined || steppedValue === 0}
              onClick={() => changeDraft(String(steppedValue - 1))}>−</button>
            <button type="button" aria-label={`Increase limit for ${name}`}
              className={`${button} min-w-[44px]`} disabled={locked || limit === undefined || steppedValue === Number.MAX_SAFE_INTEGER}
              onClick={() => changeDraft(String(steppedValue + 1))}>+</button>
          </div>
        )}
      </div>
      <div className="flex gap-1">
        {!readOnly ? (
          <>
            <button type="submit" className={button}
              disabled={locked || limit === undefined || (!failed && input === current)}>
              {failed ? 'Try again' : 'Save'}
            </button>
            {limit != null && (
              <button type="button" className={button} disabled={locked} onClick={() => void save(true)}>Clear</button>
            )}
          </>
        ) : null}
      </div>
      {input === '0' && <p className="col-span-2 text-xs text-axal-muted">0 means this lane should be empty.</p>}
      {attribution && (
        <p className="col-span-2 text-xs text-axal-muted" data-testid={`lane-limit-attribution-${key}`} data-kind={attribution.kind}>
          {attribution.text}
          {attribution.at ? (
            <>
              {' · '}{attribution.verb} on{' '}
              <time dateTime={attribution.at}>{new Date(attribution.at).toLocaleDateString(undefined, { timeZone: 'UTC' })}</time>
            </>
          ) : null}
        </p>
      )}
      {(invalid || failed) && (
        <p id={`${fieldId}-feedback`} role="alert" className="col-span-2 text-xs font-semibold text-red-700 dark:text-red-300">
          {invalid ? INVALID : `Not saved. Previous limit: ${status.previous ?? 'no limit'}.`}
        </p>
      )}
      <div role="status" className="col-span-2 text-xs text-axal-muted">
        {saving ? 'Saving…' : status?.kind === 'saved' ? 'Saved' : draft == null || status ? null
          : draft !== String(fill) ? 'Not saved yet'
            : `Not saved yet · filled from Eadwyn’s proposal. ${limit == null ? 'There is no limit now.' : `The limit is still ${limit}.`}`}
      </div>
    </form>
  );
}

/** `fills`: numbers accepted from Eadwyn's proposal, by lane, not saved yet. `drafter`: the control that asks for one. */
export default function LaneLimitsSheet({ lanes, busy, readOnly, fills = {}, drafter = null, onReadOnly, onSave, onClose }) {
  const request = useRef(false);
  const [saving, setSaving] = useState(null);

  const save = async (stage, limit) => {
    if (request.current || busy || readOnly) return null;
    request.current = true;
    setSaving(stage);
    try {
      return await onSave(stage, limit);
    } catch (error) {
      if (error?.status === 403) {
        onReadOnly();
        return 'forbidden';
      }
      return error?.status === 400 ? 'invalid' : 'failed';
    } finally {
      request.current = false;
      setSaving(null);
    }
  };

  return (
    <Sheet title="Lane limits · for the whole firm" label="Lane limits" eyebrow="Negotiations"
      width={640} phone="full" testId="negotiation-lane-limits" onClose={onClose}
      footer={<div className="flex justify-end"><button type="button" className={button} onClick={onClose}>Close</button></div>}>
      <div className="space-y-3 px-4 py-3">
        <p className="text-sm text-axal-muted">
          Limits are a guide. Moving a deal into a full lane is still allowed. Each lane saves on its own.
        </p>
        {!readOnly && drafter}
        {readOnly && (
          <p role="alert" className="rounded-lg border border-axal-hairline p-3 text-sm">
            Only partner accounts on this firm can change lane limits. Ask your firm’s admin.
          </p>
        )}
        {lanes.map((lane) => (
          <LimitRow key={lane.key} lane={lane} limit={lane.limit} change={lane.change}
            count={lane.count} fill={fills[lane.key]} locked={busy || saving != null || readOnly}
            readOnly={readOnly} saving={saving === lane.key} onSave={save} />
        ))}
        <p className="text-xs text-axal-muted">The firm’s limits apply to every company in the switcher.</p>
      </div>
    </Sheet>
  );
}
