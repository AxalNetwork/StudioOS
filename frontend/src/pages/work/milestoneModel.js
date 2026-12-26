// D10636 part 3 (#10636): a milestone's words and rules as plain functions, for Project settings and Build › KPI.

export const GONE = 'Someone whose account is gone';
/** Nobody named is not the same as a person whose account is gone. */
export const personWords = (p, none = 'No owner recorded') => (!p ? none : p.name || GONE);

const LONG = { day: 'numeric', month: 'short', year: 'numeric' };
/** A calendar day, the same day everywhere. */
export function dayWords(day) {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day || '') ? new Date(`${day}T00:00:00Z`) : null;
  return at && !Number.isNaN(at.getTime()) ? at.toLocaleDateString('en-GB', { ...LONG, timeZone: 'UTC' }) : day || '';
}
/** The reader's own day for a time the Worker stored in UTC; '' when nobody recorded one. */
export function atWords(at) {
  if (!at) return '';
  const when = new Date(/[TZ]/.test(at) ? at : `${at.replace(' ', 'T')}Z`);
  return Number.isNaN(when.getTime()) ? '' : when.toLocaleDateString('en-GB', LONG);
}

const NAMES = { description: 'description', outcome_metric: 'outcome metric', acceptance_condition: 'acceptance condition' };
/** One change, from its old value to its new one (BWR-03). */
export function changeWords({ field, from, to }) {
  if (field === 'title') return `renamed it from “${from}” to “${to}”`;
  if (field === 'state') return to === 'closed' ? 'closed it' : 'reopened it';
  if (field === 'due_on') return !from ? `set the deadline to ${dayWords(to)}` : !to ? `removed the deadline, ${dayWords(from)}` : `moved the deadline from ${dayWords(from)} to ${dayWords(to)}`;
  if (field === 'owner') return !from ? `made ${personWords(to)} the owner` : !to ? `removed the owner, ${personWords(from)}` : `changed the owner from ${personWords(from)} to ${personWords(to)}`;
  const name = NAMES[field] || field;
  return !from ? `set the ${name} to “${to}”` : !to ? `removed the ${name}, “${from}”` : `changed the ${name} from “${from}” to “${to}”`;
}
/** What happened at one revision, without its number, date or reason. */
export function revisionWords(r) {
  if (r.kind === 'created') return `created by ${personWords(r.actor, 'someone not recorded')}`;
  if (r.kind === 'found') return 'as it stood when its history began. Nobody recorded who set it, or what came before.';
  const who = personWords(r.actor, 'Someone not recorded');
  if (r.kind === 'deleted') return `${who} deleted it`;
  return `${who} ${r.changes?.length ? r.changes.map(changeWords).join('; ') : 'changed it. What it changed from is older than this list.'}`;
}

/** What one piece of evidence is, in words, and where it opens. The address is offered only when it is a web one. */
export function evidenceWords(e, projectId) {
  const d = e?.detail || {};
  if (e?.kind === 'release') {
    return { title: `${d.prerelease ? 'Pre-release' : 'Release'} ${d.tag || 'with no tag'}`, note: [d.repository, d.published_at ? `published ${atWords(d.published_at)}` : 'publish date not recorded'].filter(Boolean).join(' · '),
      href: /^https:\/\//.test(d.url || '') ? d.url : null, external: true };
  }
  return { title: `Reviewed work #${d.number} ${d.title || ''}`.trim(), note: `approved by ${personWords(e?.reviewed_by, 'someone not recorded')}${d.reviewed_at ? ` · ${atWords(d.reviewed_at)}` : ''}`,
    href: e?.ref && projectId ? `/projects/${projectId}/work?item=${encodeURIComponent(e.ref)}` : null, external: false };
}

export const EMPTY = { title: '', due_on: '', state: 'open', owner: '', outcome_metric: '', acceptance_condition: '' };
export const formOf = (m) => ({ title: m.title || '', due_on: m.due_on || '', state: m.state || 'open', owner: m.owner ? m.owner.uid || 'gone' : '', outcome_metric: m.outcome_metric || '', acceptance_condition: m.acceptance_condition || '' });
const same = (a, b) => a.trim() === b.trim();
/** Only what the person changed since the form was filled, so another field somebody else changed is never sent back over theirs. */
export function patchOf(form, base) {
  const out = {};
  for (const k of Object.keys(EMPTY)) if (!same(form[k], base[k])) out[k] = k === 'title' || k === 'state' ? form[k].trim() : form[k].trim() || null;
  return out;
}
/** The fields that differ between two forms, in words: `names` gives a uid its name. */
export function differences(now, before, names = {}) {
  const person = (v) => (v ? { name: names[v] || null } : null);
  return Object.keys(EMPTY).filter((k) => !same(now[k], before[k]))
    .map((k) => changeWords({ field: k, from: k === 'owner' ? person(before[k]) : before[k], to: k === 'owner' ? person(now[k]) : now[k] }));
}
