/**
 * D1351 (#3566, part 2 of #3564) — the member's own book: LinkedIn's
 * Connections.csv imported on the server, the suggested duplicates it leaves,
 * and notes and follow-ups on a contact
 * (`cloudflare-worker/src/routes/contact_imports.ts`, under `/api/contacts`).
 * `preview` writes nothing; `importLinkedinCsv` writes one import job.
 */
import { api, request } from '../api.js';

const enc = encodeURIComponent;
const fileBody = (file) => { const fd = new FormData(); fd.append('file', file); return fd; };
const bookQuery = (q, page, filters) => new URLSearchParams({ ...(filters.source !== undefined ? { source: filters.source } : {}), ...(filters.follow_up !== undefined ? { follow_up: filters.follow_up } : {}), ...(q ? { q } : {}), ...(page > 1 ? { page: String(page) } : {}) });

export const contactsBookApi = {
  // D1352/D4464: own book; optional third argument { source: linkedin_csv|csv|typed, follow_up: open }.
  book: (q = '', page = 1, filters = {}) => request(`/contacts/book?${bookQuery(q, page, filters)}`),
  // D10555: every row that search and those filters show, all pages, as CSV. Answers { filename, rows }.
  exportCsv: (q = '', filters = {}) => api._downloadCsv(`/contacts/book/export.csv?${bookQuery(q, 1, filters)}`, 'my-contacts.csv'),
  // D6558: add to the own book only; a URL/email match returns a pending review, never an invitation.
  add: (person) => request('/contacts/book', { method: 'POST', body: JSON.stringify(person) }),
  previewLinkedinCsv: (file) => request('/contacts/import/linkedin-csv?preview=1', { method: 'POST', body: fileBody(file) }),
  importLinkedinCsv: (file) => request('/contacts/import/linkedin-csv', { method: 'POST', body: fileBody(file) }),
  reviews: () => request('/contacts/import/reviews'),
  decideReview: (uid, decision) => request(`/contacts/import/reviews/${enc(uid)}/${enc(decision)}`, { method: 'POST' }),
  // #5310 (NW1): overdue open follow-ups on the own book, oldest due first, and their total.
  followUpsDue: (limit = 5) => request(`/contacts/book/follow-ups-due?limit=${enc(limit)}`),
  notes: (contactId) => request(`/contacts/book/${enc(contactId)}/notes`),
  addNote: (contactId, body) => request(`/contacts/book/${enc(contactId)}/notes`, { method: 'POST', body: JSON.stringify({ body }) }),
  tasks: (contactId) => request(`/contacts/book/${enc(contactId)}/tasks`),
  addTask: (contactId, title, dueOn = null) => request(`/contacts/book/${enc(contactId)}/tasks`, { method: 'POST', body: JSON.stringify({ title, due_on: dueOn }) }),
  setTaskDone: (contactId, uid, done) => request(`/contacts/book/${enc(contactId)}/tasks/${enc(uid)}`, { method: 'PATCH', body: JSON.stringify({ done }) }),
};
