/**
 * D10628 (#10628) — hand the browser the files of a previewed export: the data
 * file and its manifest, exactly as the Worker sent them.
 *
 * The Worker answers both files in one response, so a file is saved only when
 * both are in hand and whole. The text is written as UTF-8 with no byte order
 * mark: the manifest's SHA-256 and byte count are of these bytes.
 */
export function checkExportFiles(answer) {
  const files = Array.isArray(answer?.files) ? answer.files : [];
  const data = files.find((f) => f?.role === 'data');
  const manifest = files.find((f) => f?.role === 'manifest');
  const whole = (f) => !!f && typeof f.name === 'string' && typeof f.media_type === 'string' && typeof f.text === 'string'
    && new TextEncoder().encode(f.text).byteLength === f.bytes;
  if (!whole(data) || !whole(manifest)) throw new Error('The export came back incomplete.');
  return [data, manifest];
}

export function saveExportFiles(answer) {
  const files = checkExportFiles(answer);
  for (const f of files) {
    const url = URL.createObjectURL(new Blob([f.text], { type: f.media_type }));
    const a = document.createElement('a');
    a.href = url; a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    // Revoked later, not at once: revoking races the download in Safari (see csvExport.js).
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return files.map((f) => f.name);
}
