import React from 'react';
import { Link, useNavigate } from 'react-router-dom';

/** D10615 (HQA-01): HQ Analytics' two views, one tab stop. Arrow keys move between them. */
const VIEWS = [
  { id: 'activity', label: 'Account activity', to: '/admin/analytics' },
  { id: 'accepted', label: 'Accepted work', to: '/admin/analytics?view=accepted-work' },
];

export default function AnalyticsTabs({ view }) {
  const navigate = useNavigate();
  const onKeyDown = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const other = VIEWS.find((v) => v.id !== view);
    navigate(other.to, { state: { tabFocus: true } });
  };
  return (
    <div role="tablist" aria-label="Analytics views" onKeyDown={onKeyDown} className="flex gap-1 border-b border-axal-hairline dark:border-gray-800">
      {VIEWS.map((v) => {
        const on = v.id === view;
        return (
          <Link
            key={v.id}
            to={v.to}
            role="tab"
            id={`analytics-tab-${v.id}`}
            aria-selected={on ? 'true' : 'false'}
            tabIndex={on ? 0 : -1}
            className={`-mb-px flex min-h-[44px] flex-1 items-center justify-center whitespace-nowrap border-b-2 px-3 text-[13px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-axal-violet sm:flex-none ${on
              ? 'border-axal-violet text-axal-violet-deep dark:text-violet-300'
              : 'border-transparent text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'}`}
          >
            {v.label}
          </Link>
        );
      })}
    </div>
  );
}
