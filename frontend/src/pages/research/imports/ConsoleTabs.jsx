/**
 * D7753 part 2 (#7753) — the console's views (D7738's sub-navigation): Runs and sources, Staged records, Columns,
 * Promote and Report. Columns and Promote are drawn but not offered: their Worker routes (#7747 column rules, #7751
 * promotion) are not mounted, so the console has no page for them and says so.
 */
import React from 'react';
import { Link } from 'react-router-dom';

const VIEWS = [
  ['runs', 'Runs and sources', '/research/source-imports'],
  ['records', 'Staged records', '/research/source-imports/records'],
  ['columns', 'Columns', null, 'Not built: the column rules routes (#7747) are not mounted'],
  ['promote', 'Promote', null, 'Not built: the promotion routes (#7751) are not mounted'],
  ['report', 'Report', '/research/source-imports/report'],
];

const base = 'inline-flex min-h-[44px] items-center whitespace-nowrap border-b-2 px-1 text-[13px] font-bold';

export default function ConsoleTabs({ current }) {
  return (
    <nav aria-label="Source imports" className="-mx-1 overflow-x-auto border-b border-axal-hairline dark:border-gray-700" data-testid="source-imports-views">
      <ul className="flex gap-5 px-1">
        {VIEWS.map(([key, label, to, why]) => (
          <li key={key}>
            {to ? (
              <Link
                to={to}
                aria-current={key === current ? 'page' : undefined}
                className={`${base} ${key === current ? 'border-axal-violet text-axal-ink dark:border-violet-400 dark:text-gray-100' : 'border-transparent text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'}`}
              >
                {label}
              </Link>
            ) : (
              <span aria-disabled="true" title={why} className={`${base} cursor-not-allowed border-transparent text-axal-muted/70 dark:text-gray-500`}>
                {label}<span className="sr-only">. {why}.</span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}
