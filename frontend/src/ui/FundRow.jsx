/**
 * D8683 part 3 (#8683): loads an investor fund row (`FundStandingRow.jsx`) only
 * for a sidebar that draws one, so no other visitor downloads it. While it
 * loads, and if it cannot be loaded, the row is the plain link.
 */
import React from 'react';
import { Link } from 'react-router-dom';

function PlainRow({ item, collapsed, active, label, onNavigate }) {
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={`flex items-center text-gray-600 dark:text-gray-300 ${collapsed ? 'flex-col gap-0.5 px-1 py-2 text-[10px]' : 'gap-3 px-5 py-2 text-sm'}`}
    >
      {Icon && <Icon size={collapsed ? 18 : 16} aria-hidden="true" />}{collapsed ? item.short : label}
    </Link>
  );
}

const StandingRow = React.lazy(() => import('./FundStandingRow').then(
  (m) => ({ default: m.FundStandingNavRow }),
  () => ({ default: PlainRow }),
));

export default function FundRow(props) {
  return <React.Suspense fallback={<PlainRow {...props} />}><StandingRow {...props} /></React.Suspense>;
}
