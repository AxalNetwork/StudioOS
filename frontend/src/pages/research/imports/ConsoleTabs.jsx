/**
 * D7753 part 2 (#7753) — the console's views (D7738's sub-navigation): Runs and sources, Staged records, Columns,
 * Promote and Report. All five are offered since D7755 built Columns and Promote.
 */
import React from 'react';
import { Link } from 'react-router-dom';

const VIEWS = [
  ['runs', 'Runs and sources', '/research/source-imports'],
  ['records', 'Staged records', '/research/source-imports/records'],
  ['columns', 'Columns', '/research/source-imports/columns'],
  ['promote', 'Promote', '/research/source-imports/promote'],
  ['report', 'Report', '/research/source-imports/report'],
];

const base = 'inline-flex min-h-[44px] items-center whitespace-nowrap border-b-2 px-1 text-[13px] font-bold';

export default function ConsoleTabs({ current }) {
  return (
    <nav aria-label="Source imports" className="-mx-1 overflow-x-auto border-b border-axal-hairline dark:border-gray-700" data-testid="source-imports-views">
      <ul className="flex gap-5 px-1">
        {VIEWS.map(([key, label, to]) => (
          <li key={key}>
            <Link
              to={to}
              aria-current={key === current ? 'page' : undefined}
              className={`${base} ${key === current ? 'border-axal-violet text-axal-ink dark:border-violet-400 dark:text-gray-100' : 'border-transparent text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'}`}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
