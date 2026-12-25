/** D10640 part 13 (#10640, COR-20) — a page of the firm that is closed to this person, and the line on one they read in part. */
import React from 'react';
import { Link } from 'react-router-dom';
import { limitLine } from '../../lib/firmLimits.js';
import { DataState } from '../../ui/Honesty.jsx';

export const WHO_HREF = '/account/portfolio/settings#who-does-what';
const LINK = 'inline-flex min-h-[44px] items-center self-start font-bold text-violet-800 underline underline-offset-2 dark:text-violet-300';

/** Refused is an answer, so there is no Retry. It never reads as empty. */
export function FirmClosed({ reason }) {
  return <DataState size="block" state="refused" claim={`${reason} This does not mean there is nothing here.`} data-testid="firm-closed"
    accessRoute={<Link to={WHO_HREF} className={LINK}>See who sets this</Link>} />;
}
export function FirmLimitLine({ limited, part }) {
  const line = limitLine(limited, part);
  return line && <p className="mb-3 mt-0 rounded-lg border border-axal-hairline bg-axal-ground px-3 py-2 text-[12.5px] text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" data-testid="firm-limit-line">{line}</p>;
}
