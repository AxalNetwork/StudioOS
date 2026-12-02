/**
 * D8989 part 2 (#8989, canvas `Wellness Member Home Facilitator Sessions`, WFS-01): the tab strip My practice
 * (`/wellbeing/practice`) and its Group sessions tab share. Tabs are links; the current one carries aria-current.
 * Its own small module, so My practice does not load the group-sessions screens to draw two links.
 */
import React from 'react';
import { Link } from 'react-router-dom';

const PRACTICE_TABS = [
  { key: 'practice', label: 'Services and bookings', to: '/wellbeing/practice' },
  { key: 'group-sessions', label: 'Group sessions', to: '/wellbeing/practice/group-sessions' },
];
const TAP = 'min-h-[44px]';

export function PracticeTabs({ current }) {
  return (
    <nav aria-label="My practice" className="-mb-px flex gap-1 overflow-x-auto border-b border-axal-hairline dark:border-gray-800" data-testid="practice-tabs">
      {PRACTICE_TABS.map((t) => (
        <Link
          key={t.key}
          to={t.to}
          aria-current={t.key === current ? 'page' : undefined}
          className={`whitespace-nowrap border-b-2 px-3 py-2 text-[13px] font-semibold ${TAP} inline-flex items-center ${
            t.key === current
              ? 'border-axal-violet text-axal-ink dark:text-gray-100'
              : 'border-transparent text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'
          }`}
          data-testid={`practice-tab-${t.key}`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

