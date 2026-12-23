// D7847 (#7847): the people of a partnership prospect — suggestions from the member's own book, linked only by a
// confirmed step (routes/research_partnership_prospect_people.ts). The response shapes are in D7847.md.
//
// A reference is { book_kind: 'network_connections', book_record_id: string }, as each row returns it.
//
// read(uid)          -> { prospect_uid, people: Pointer[], suggestions: { source: 'reviewed_link' | 'own_book_clues',
//                       source_label, organization_uid, organization_name, items, total, complete, dismissed }, not_included }
// confirm(uid, ref)  -> { created, person: Pointer }; a second confirm returns the first with created: false.
// dismiss(uid, ref)  -> { dismissed: true, book_kind, book_record_id, dismissed_at }; 409 person_confirmed when linked.
// remove(uid, ref)   -> { removed: true, book_kind, book_record_id }
import { request } from '../api.js';

const base = (uid) => `/research/partnership-prospects/${encodeURIComponent(uid)}/people`;
const body = ({ book_kind, book_record_id }) => JSON.stringify({ book_kind, book_record_id });

export const researchPartnershipProspectPeopleApi = {
  read: (uid) => request(base(uid)),
  confirm: (uid, ref) => request(base(uid), { method: 'POST', body: body(ref) }),
  dismiss: (uid, ref) => request(`${base(uid)}/dismissals`, { method: 'POST', body: body(ref) }),
  remove: (uid, ref) =>
    request(`${base(uid)}/${encodeURIComponent(ref.book_kind)}/${encodeURIComponent(ref.book_record_id)}`, { method: 'DELETE' }),
};
