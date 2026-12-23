/** #10083 (D10083): the founder's preparation for one booked session — their questions and shared links — as the booking's advisor reads it. */
import React, { useEffect, useState } from 'react';
import { advisorPreparationApi } from '../../../lib/api/advisorPreparation.js';
import { preparationView } from './bookingPreparationModel.js';

export default function BookingPreparation({ bookingId }) {
  const [read, setRead] = useState({ loading: true });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setRead({ loading: true });
    advisorPreparationApi.readBookingPreparation(bookingId).then(
      (data) => { if (!cancelled) setRead({ data }); },
      (error) => { if (!cancelled) setRead({ error }); },
    );
    return () => { cancelled = true; };
  }, [bookingId, attempt]);

  const v = preparationView(read);
  if (v.state === 'hidden') return null;
  return (
    <div className="mt-2 rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-900/40 p-2.5">
      <div className="text-[11px] font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">Preparation</div>
      {v.state === 'loading' && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Loading the preparation…</p>}
      {v.state === 'unavailable' && (
        <p role="alert" className="mt-1 text-xs text-rose-700 dark:text-rose-300">
          Unavailable: the preparation could not be read.
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className="ml-2 underline">Retry</button>
        </p>
      )}
      {v.state === 'not_recorded' && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Not recorded: the founder has not prepared anything for this session.</p>}
      {v.state === 'recorded' && (
        <div className="mt-1 space-y-1.5">
          {v.questions
            ? <p className="text-xs text-gray-700 dark:text-gray-300 whitespace-pre-wrap">{v.questions}</p>
            : <p className="text-xs text-gray-500 dark:text-gray-400">No questions recorded.</p>}
          {v.materials.length > 0 && (
            <ul className="space-y-0.5">
              {v.materials.map((m) => (
                <li key={m.url} className="text-xs">
                  <a href={m.url} target="_blank" rel="noopener noreferrer" className="text-violet-600 dark:text-violet-400 hover:underline break-all">{m.label}</a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
