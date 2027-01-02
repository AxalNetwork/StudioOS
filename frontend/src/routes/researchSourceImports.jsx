import React, { lazy } from 'react';
import { Route } from 'react-router-dom';

// One import site for the pages, so the entry chunk carries one preload list, not one each (#4573 budget).
const consolePages = () => import('../pages/research/imports/consolePages.js');
const page = (name) => lazy(() => consolePages().then((m) => ({ default: m[name] })));
const SourceImportsPage = page('SourceImportsPage');
const SourceImportRun = page('SourceImportRun');
const StagedRecords = page('StagedRecords');
const SourceRecord = page('SourceRecord');
const SourceColumns = page('SourceColumns');
const PromoteRecords = page('PromoteRecords');
const SourceImportReport = page('SourceImportReport');

/**
 * D7753 (#7753) — Research › Funds › Source imports, the private Super Admin console (canvas D7738, boards FND-I00 to
 * FND-I06; the owner's answer A on #7738: this address, Super Admins only on HQ, one link beside the Sheets card).
 *
 * THE GATE. `guard(['admin'], …)` draws the existing Admin only notice for anyone else, and `hqOnly` the existing
 * Super Admin only notice for an administrator without the elevation; in both the page never mounts, so it makes no
 * request. Writes need a recent step-up on the Worker (`requireSuperAdminWriteBar`). Part 2 (D7753-p2) adds the
 * staged records, one record with its decision, and the report (FND-I07 to FND-I09, FND-I12). Part 3 (D7755)
 * adds the column rules of one source and promotion (FND-I10, FND-I11). Nothing from the file or a record is ever in an
 * address: `:uid` is the Worker's own run id, `:id` the store's own record id and `:source` a source key.
 */
export default function researchSourceImportsRoutes({ guard, hqOnly }) {
  return (
    <>
      <Route path="/research/source-imports" element={guard(['admin'], hqOnly(<SourceImportsPage />))} />
      <Route path="/research/source-imports/runs/:uid" element={guard(['admin'], hqOnly(<SourceImportRun />))} />
      <Route path="/research/source-imports/records" element={guard(['admin'], hqOnly(<StagedRecords />))} />
      <Route path="/research/source-imports/records/:id" element={guard(['admin'], hqOnly(<SourceRecord />))} />
      <Route path="/research/source-imports/columns/:source?" element={guard(['admin'], hqOnly(<SourceColumns />))} />
      <Route path="/research/source-imports/promote" element={guard(['admin'], hqOnly(<PromoteRecords />))} />
      <Route path="/research/source-imports/report" element={guard(['admin'], hqOnly(<SourceImportReport />))} />
    </>
  );
}
