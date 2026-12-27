import { useState } from 'react';
import { reportError } from '../lib/log';

/** Every kind of column in the file (`BOOK_EXPORT_HEADER` in the Worker), and what is left out. */
export const EXPORT_SAYS = 'Name, email, company, title, LinkedIn URL, dates, sources, number of notes and follow-ups. Your note text is not in the file.';

/**
 * D10555 (#10555) — "Export CSV" on the member's own contacts: every row the
 * current search and filters show, all pages (`GET /api/contacts/book/export.csv`).
 * It says what was downloaded, or why nothing was.
 */
export default function ContactsExport({ books, q = '', filters = {}, total, className }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const run = async () => {
    if (busy) return;
    setBusy(true); setNote(null);
    try {
      const { filename, rows } = await books.exportCsv(q.trim(), filters);
      setNote({ text: `Downloaded ${rows} ${rows === 1 ? 'contact' : 'contacts'} as ${filename}.` });
    } catch (e) {
      reportError('ContactsExport:csv', e);
      setNote({ failed: true, text: e?.message || 'Your contacts could not be exported. Try again.' });
    } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" className={className} onClick={run} disabled={!total} aria-disabled={busy || undefined}
        title={total === 0 ? 'There is no contact to export.' : EXPORT_SAYS} data-testid="contacts-export">
        {busy ? 'Exporting…' : 'Export CSV'}
      </button>
      {note && <p role={note.failed ? 'alert' : 'status'} className={`order-last m-0 w-0 min-w-full text-[12.5px] ${note.failed ? 'text-red-700 dark:text-red-300' : 'text-axal-muted dark:text-gray-400'}`} data-testid="contacts-export-note">{note.text}</p>}
    </>
  );
}
