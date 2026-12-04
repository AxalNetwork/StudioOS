/** D9206: preserve App's frozen component specifier without its HQ reader/model. */
import React, { lazy, Suspense } from 'react';
export { StripState, ElsewhereInHq, StripLink } from './HqStripLinks.jsx';
const Reader = lazy(() => import('./HqSubNavStripReader.jsx'));
export default function HqSubNavStrip(props) {
  return <Suspense fallback={null}><Reader {...props} /></Suspense>;
}
