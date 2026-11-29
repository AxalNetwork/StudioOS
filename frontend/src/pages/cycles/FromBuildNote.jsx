/**
 * D9103 (#9103, BUX29C of the Build v2 Not Drawn canvas): the "From Build" note
 * on the Raise overview, shown once after the way out of Build set the stage to
 * Raise. It comes from router state only (`handoffState` in
 * `buildWayOutModel.js`), never from a store, and the state is cleared from the
 * history entry as soon as it is read, so reloading /raise does not show it again.
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { fromBuildNote } from './buildWayOutModel.js';

export default function FromBuildNote({ className = '' }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [note] = useState(() => fromBuildNote(location.state));
  useEffect(() => {
    if (location.state?.fromBuild) {
      const { fromBuild: _drop, ...rest } = location.state;
      navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: Object.keys(rest).length ? rest : null });
    }
  }, [location, navigate]);
  if (!note) return null;
  return (
    <div role="status" className={`${className} flex items-start gap-2.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-[13px] text-emerald-900 dark:border-emerald-700/60 dark:bg-emerald-900/20 dark:text-emerald-200`.trim()} data-testid="raise-from-build">
      <span aria-hidden="true" className="font-bold">✓</span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <b>{note.title}</b>
        <span>{note.text}</span>
      </div>
    </div>
  );
}
