import { useState } from 'react';
import AskProposal from '../../ui/AskProposal.jsx';
import { dayLabel, kindLabel, scheduleLabel } from '../../lib/cadence';
import { Shell } from './CadenceDialogs';
import {
  figuresAfter, moveWords, removalError, reviewCountWords, ritualProposal, runProposal,
} from './cadenceRemovalModel';

/**
 * D4846-p3 (#9088, canvas BD38 to BD43): the ⋯ menu on a ritual or a review, and the three confirms behind it —
 * retire a ritual, delete a ritual, delete one review. Each confirm names what leaves and how the two figures move,
 * keeps its choices when the write fails (the Worker's refusal in words, never a bare error), and closes only once
 * the Worker said yes. Retire sits above Delete; a ritual with reviews needs a ticked box that names the count.
 * Eadwyn's proposal in a confirm is a rule over the page's counts, with Accept, Edit and Discard; nothing runs until
 * a person presses something.
 */

/** The ⋯ menu: a button that opens a short list; on a phone the list is a bottom sheet (founderBuildCadence.css). */
export function RowMenu({ label, items, testId }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="fb-cadence-menu" data-testid={testId}>
      <button type="button" className="fb-cadence-menu-btn" aria-haspopup="menu" aria-expanded={open} aria-label={label}
        onClick={() => setOpen((v) => !v)} data-testid={`${testId}-open`}>⋯</button>
      {open ? (
        <div className="fb-cadence-menu-list" role="menu" aria-label={label}>
          {items.map((it) => (
            <button key={it.key} type="button" role="menuitem" className={it.danger ? 'is-danger' : ''}
              data-testid={`${testId}-${it.key}`} onClick={() => { setOpen(false); it.onSelect(); }}>{it.label}</button>
          ))}
          <button type="button" role="menuitem" className="is-cancel" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      ) : null}
    </div>
  );
}

function useWrite(run, what) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async (...args) => {
    setBusy(true); setError('');
    try { await run(...args); } catch (cause) { setError(removalError(cause, what)); setBusy(false); }
  };
  return { busy, error, go };
}

function Moves({ stats, removed, truncated }) {
  const { before, after } = figuresAfter(stats, removed, truncated);
  return (
    <dl className="fb-cadence-moves" data-testid="cadence-moves">
      <div><dt>Reviews archived</dt><dd>{moveWords(before.reviews, after.reviews)}</dd></div>
      <div><dt>Adherence, all time</dt><dd>{moveWords(before.adherence, after.adherence, '%')}</dd></div>
      {truncated ? <p>The page holds only the newest reviews, so the figures after are Not recorded until it is read again.</p> : null}
    </dl>
  );
}

function Proposal({ proposal, onAccept, onEdit, busy }) {
  const [status, setStatus] = useState('proposed');
  if (!proposal || status === 'discarded') return null;
  return (
    <div className="fb-cadence-proposal" data-testid={`cadence-proposal-${proposal.kind}`}>
      <AskProposal proposal={{ ...proposal, status }} busy={busy} onAccept={onAccept} onEdit={onEdit} onDiscard={() => setStatus('discarded')} />
    </div>
  );
}

function Foot({ error, children }) {
  return (
    <div className="fb-cadence-confirm-foot">
      {error ? <p role="alert" className="fb-cadence-confirm-error" data-testid="cadence-confirm-error">{error}</p> : null}
      <div className="fb-cadence-confirm-acts">{children}</div>
    </div>
  );
}

/** BD38 A: retire keeps every review; the ritual stops taking new ones until it is restored. */
export function RetireConfirm({ ritual, reviews, truncated, onClose, onRetire }) {
  const w = useWrite(onRetire, 'retire this ritual');
  return (
    <Shell title={`Retire ${ritual.name || 'this ritual'}?`} sub="It stops taking reviews. Restore brings it back." onClose={onClose} testid="cadence-retire-confirm">
      <div className="fb-cadence-confirm-body">
        <p>{reviews.count ? `Its ${reviewCountWords(reviews.count, truncated)} stay in the archive and in the figures.` : 'Nothing has been filed under it.'}</p>
      </div>
      <Foot error={w.error}>
        <button type="button" onClick={onClose} disabled={w.busy}>Cancel</button>
        <button type="button" className="is-primary" disabled={w.busy} onClick={() => w.go()} data-testid="cadence-retire-go">{w.busy ? 'Retiring…' : 'Retire'}</button>
      </Foot>
    </Shell>
  );
}

/** BD38 C: delete a ritual. With reviews: name what leaves, offer Retire instead, gate on a box naming the count. */
export function DeleteRitualConfirm({ ritual, reviews, stats, truncated, onClose, onDelete, onRetireInstead }) {
  const [ticked, setTicked] = useState(false);
  const w = useWrite(onDelete, 'delete this ritual');
  const has = reviews.count > 0;
  const count = reviewCountWords(reviews.count, truncated);
  return (
    <Shell title={`Delete ${ritual.name || 'this ritual'}?`} sub={has ? 'Its reviews are deleted with it. There is no undo.' : 'Nothing has been filed under it. There is no undo.'}
      onClose={onClose} testid="cadence-delete-ritual-confirm">
      <div className="fb-cadence-confirm-body">
        <p className="fb-cadence-confirm-what">
          <strong>{ritual.name || 'Unnamed ritual'}</strong>
          <span>{kindLabel(ritual.kind)} · {ritual.weekday == null ? 'Weekday not recorded' : scheduleLabel(ritual)}</span>
        </p>
        {has ? (
          <>
            <p data-testid="cadence-delete-leaves">{`${count.charAt(0).toUpperCase()}${count.slice(1)} leave with it.`}</p>
            <Moves stats={stats} removed={reviews} truncated={truncated} />
            <Proposal proposal={ritualProposal(ritual, reviews)} busy={w.busy} onAccept={onRetireInstead} onEdit={onRetireInstead} />
            <label className="fb-cadence-confirm-tick">
              <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} data-testid="cadence-delete-tick" />
              <span>{`Delete ${ritual.name || 'this ritual'} and its ${count}`}</span>
            </label>
          </>
        ) : null}
      </div>
      <Foot error={w.error}>
        <button type="button" onClick={onClose} disabled={w.busy}>Cancel</button>
        {has ? <button type="button" disabled={w.busy} onClick={onRetireInstead} data-testid="cadence-retire-instead">Retire instead, keep the reviews</button> : null}
        <button type="button" className="is-danger" disabled={w.busy || (has && !ticked)} onClick={() => w.go()} data-testid="cadence-delete-ritual-go">
          {w.busy ? 'Deleting…' : 'Delete ritual'}
        </button>
      </Foot>
    </Shell>
  );
}

/** BD39: delete one review, naming its date, state and what moves; a Missed one is proposed for Done instead. */
export function DeleteRunConfirm({ run, stats, truncated, onClose, onDelete, onMarkDone, onEditDone }) {
  const w = useWrite(onDelete, 'delete this review');
  const done = run.state === 'done';
  const removed = { count: 1, done: done ? 1 : 0, missed: done ? 0 : 1 };
  const nr = (v, unit = '') => (v == null || String(v).trim() === '' ? 'Not recorded' : `${v}${unit}`);
  return (
    <Shell title="Delete this review?" sub="It leaves the archive and the figures. There is no undo." onClose={onClose} testid="cadence-delete-run-confirm">
      <div className="fb-cadence-confirm-body">
        <dl className="fb-cadence-confirm-facts">
          <div><dt>Ritual</dt><dd>{nr(run.ritual_name)}</dd></div>
          <div><dt>Date</dt><dd>{dayLabel(run.run_date)}</dd></div>
          <div><dt>State</dt><dd>{done ? 'Done' : 'Missed'}</dd></div>
          {done ? <div><dt>Outcome</dt><dd>{nr(run.outcome)}</dd></div> : null}
          {done ? <div><dt>Length</dt><dd>{nr(run.duration_minutes, ' min')}</dd></div> : null}
          {done ? <div><dt>Notes</dt><dd>{nr(run.notes)}</dd></div> : null}
        </dl>
        <Moves stats={stats} removed={removed} truncated={truncated} />
        <Proposal proposal={runProposal(run)} busy={w.busy} onAccept={onMarkDone} onEdit={onEditDone} />
      </div>
      <Foot error={w.error}>
        <button type="button" onClick={onClose} disabled={w.busy}>Cancel</button>
        <button type="button" className="is-danger" disabled={w.busy} onClick={() => w.go()} data-testid="cadence-delete-run-go">
          {w.busy ? 'Deleting…' : 'Delete review'}
        </button>
      </Foot>
    </Shell>
  );
}
