/**
 * D7011 (#7011) — a public Network list in each of its states, one look for
 * the hub, the Directory, Circles and Jobs (canvas
 * `design/incoming/public-site-network-lists/`, board WS-06):
 *
 *   Loaded       the page's own rows
 *   Empty        the read answered with none: a dashed box, a dash, one action
 *   Unavailable  the read failed: a red solid box, ⊘ and Try again
 *   Loading      a line that says so, over a skeleton of the rows
 *
 * They differ in words, glyph, border and fill, never in colour alone. A list
 * that is still loading, or whose read failed, never says it is empty.
 *
 * `PillGroup` and `ListSearch` are the toolbar the Directory and Jobs draw
 * above loaded rows. Classes are `ax-nl-*` in `pages/site/networkLists.css`.
 */
import React, { useRef } from 'react';
import { Link } from 'react-router-dom';
import { Ban, RotateCw } from 'lucide-react';
import '../../pages/site/networkLists.css';

/** What a failed list read says, after "Unavailable." */
export const LIST_UNAVAILABLE = 'We could not load this list.';

/** Nothing to list. `action` is the one next step; `also` is a quieter link under it. */
export function ListEmpty({ title, action, also, note, children, ...rest }) {
  return (
    <div className="ax-nl-empty" data-list-state="empty" {...rest}>
      <p className="ax-nl-state-t"><span aria-hidden="true">– </span>{title}</p>
      {action && <Link to={action.to} className="ax-btn ax-btn-primary ax-nl-btn">{action.label}</Link>}
      {children}
      {also && <Link to={also.to} className="ax-nl-link">{also.label}</Link>}
      {note && <p className="ax-nl-note">{note}</p>}
    </div>
  );
}

/** Rows exist, and the search or filters match none of them: the query stays, and one button clears it. */
export function ListNoMatch({ title, hint, onClear }) {
  return (
    <div className="ax-nl-empty" data-list-state="no-match" role="status">
      <p className="ax-nl-state-t"><span aria-hidden="true">– </span>{title}</p>
      <p className="ax-nl-note">{hint}</p>
      <button type="button" onClick={onClear} className="ax-btn ax-btn-quiet ax-nl-btn">Clear filters</button>
    </div>
  );
}

/** The read failed. Nothing is known about the list, so nothing is claimed about it. */
export function ListUnavailable({ onRetry, claim = LIST_UNAVAILABLE, ...rest }) {
  return (
    <div className="ax-nl-unavailable" data-list-state="unavailable" role="alert" {...rest}>
      <p className="ax-nl-state-t"><Ban size={16} aria-hidden="true" /><span>Unavailable. {claim}</span></p>
      <button type="button" onClick={onRetry} className="ax-btn ax-btn-quiet ax-nl-btn"><RotateCw size={15} aria-hidden="true" />Try again</button>
    </div>
  );
}

/** The read is out. `label` says which list ("Loading circles…"). */
export function ListLoading({ label }) {
  return (
    <div className="ax-nl-loading" data-list-state="loading" aria-busy="true">
      <p className="ax-nl-note">{label}</p>
      <div aria-hidden="true" className="ax-nl-skel">
        {[['55%', '22%'], ['48%', '26%'], ['60%', '20%']].map(([a, b]) => (
          <div key={a}><span style={{ width: a }} /><span style={{ width: b }} /></div>
        ))}
      </div>
    </div>
  );
}

/**
 * Filter pills. One Tab stop, on the chosen pill; the arrow keys, Home and End
 * move between pills, and Space or Enter chooses (WS-06). On a phone the row
 * scrolls sideways.
 */
export function PillGroup({ options, value, onChange, label }) {
  const refs = useRef([]);
  const chosen = Math.max(0, options.findIndex((o) => o.value === value));
  const onKeyDown = (e, i) => {
    const last = options.length - 1;
    const to = { ArrowRight: i === last ? 0 : i + 1, ArrowDown: i === last ? 0 : i + 1, ArrowLeft: i === 0 ? last : i - 1, ArrowUp: i === 0 ? last : i - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    refs.current[to]?.focus();
  };
  return (
    <div className="ax-nl-pills" role="group" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => { refs.current[i] = el; }}
          type="button"
          tabIndex={i === chosen ? 0 : -1}
          aria-pressed={o.value === value}
          className="ax-nl-pill"
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The search field. Typing searches; Enter searches at once where the page passes `onEnter`. */
export const ListSearch = React.forwardRef(function ListSearch({ label, placeholder, value, onChange, onEnter }, ref) {
  return (
    <input
      ref={ref}
      type="search"
      className="ax-nl-search"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) onEnter(); }}
    />
  );
});
