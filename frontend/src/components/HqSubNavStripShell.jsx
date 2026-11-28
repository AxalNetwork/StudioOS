/** D9206 (#9206): defer HQ health/model code until an authenticated HQ strip is displayed. */
import React, { lazy, Suspense } from 'react';
export { StripLink } from './HqStripLinks.jsx';
const Strip = lazy(() => import('./HqSubNavStrip.jsx'));
export default function HqSubNavStripShell(props) {
  return <Suspense fallback={null}><Strip {...props} /></Suspense>;
}
