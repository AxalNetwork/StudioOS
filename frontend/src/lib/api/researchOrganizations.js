/** D7826 (#7826): Research organizations (`routes/research_organizations.ts`): a member's two reads, and the admin writes (with D7827's adviser action). No screen yet. */
import { request } from '../api.js';

const at = (uid) => `/research/organizations/${encodeURIComponent(uid)}`;
const send = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });
export const researchOrganizationsApi = {
  read: (uid) => request(at(uid)),
  ofRecord: (type, uid) => request(`/research/organizations/record/${encodeURIComponent(type)}/${encodeURIComponent(uid)}`),
  create: (body) => send('/research/organizations', body),
  addRole: (uid, body) => send(`${at(uid)}/roles`, body),
  confirmLink: (uid, body) => send(`${at(uid)}/links`, body),
  addRelationship: (uid, body) => send(`${at(uid)}/relationships`, body),
  // D7827 (#7827): the admin adviser role action, by the exact publisher name.
  adviserDryRun: (publisher) => send('/research/organizations/advisers/dry-run', { publisher }),
  adviserApply: (publisher) => send('/research/organizations/advisers/apply', { publisher }),
};
