import React from 'react';
import ExportPreviewButton from '../../../components/ExportPreview.jsx';
import { capTableRegisterApi } from '../../../lib/api/capTableRegister';

/**
 * D10628 (#10628) — Export… for one venture's cap table: the preview sheet over
 * the recorded register's CSV. Drawn in Overview's tool bar and on Import and
 * export. `refused` is the sentence for a reader whose access allows no file.
 */
export const EXPORT_REFUSED = 'Export is unavailable with your access.';

export default function CapTableExport({ projectId, refused = false, testId, className, onRefreshPage }) {
  return (
    <ExportPreviewButton key={projectId} name="Cap table" testId={testId} className={className} refused={refused ? EXPORT_REFUSED : null} onRefreshPage={onRefreshPage}
      load={(o) => capTableRegisterApi.exportPreview(projectId, o)} download={(preview, o) => capTableRegisterApi.exportDownload(projectId, preview, o)} />
  );
}
