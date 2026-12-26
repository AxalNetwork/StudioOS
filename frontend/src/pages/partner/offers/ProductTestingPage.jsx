/**
 * D10654 part 3 (#10654): `/offers/testing`. The comparisons sit above the testing programmes (`TestingZone.jsx`), and
 * `?comparison=` opens one in their place. No new route.
 */
import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { serviceComparisonsApi } from '../../../lib/api/serviceComparisons';
import ComparisonView from './ComparisonView';
import QualifySection from './QualifySection';
import TestingZone from './TestingZone';

export default function ProductTestingPage({ api = serviceComparisonsApi }) {
  const [params, setParams] = useSearchParams();
  const uid = params.get('comparison');
  if (!uid) return <><QualifySection api={api} onOpen={(next) => setParams({ comparison: next })} /><TestingZone /></>;
  const version = /^[1-9]\d{0,5}$/.test(params.get('version') || '') ? Number(params.get('version')) : null;
  const go = (over) => setParams(Object.fromEntries(Object.entries({ comparison: uid, version, step: null, ...over }).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])));
  return <ComparisonView key={uid} api={api} uid={uid} version={version} step={params.get('step')} go={go} />;
}
