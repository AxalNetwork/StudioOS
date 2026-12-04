// D7753 (#7753), #4573 shell budget: the console's five pages behind one import site. The route area
// (frontend/src/routes/researchSourceImports.jsx) is in the entry chunk, where each lazy import carries its own
// preload list; one shared import keeps one list there. All five load together on the first console visit.
export { default as SourceImportsPage } from './SourceImportsPage';
export { default as SourceImportRun } from './SourceImportRun';
export { default as StagedRecords } from './StagedRecords';
export { default as SourceRecord } from './SourceRecord';
export { default as SourceImportReport } from './SourceImportReport';
