/**
 * D9278 (#9278): what Eadwyn's command picker lists, says and records, with no React and no network.
 *
 * The composer opens the picker on a line that starts with "/" (`intentOf` answers `command`, D9275) and the
 * Actions button opens the same list with a search box. Both read D9276's registry through `pickerList`:
 *
 *  - "/" alone, or Actions with nothing typed, lists everything the viewer may use: the shortcuts first, then
 *    each cycle's modules and forms in the registry's order (owner answer A to D9274 Q2).
 *  - Typed text answers the full command (`/validate/ideal-customer-profile<create-segment>`, "Exact match") or
 *    an alias (`/segment`) first, then the best search matches (`grammar.search`).
 *  - A project-only entry in a company chat asks Choose project first (#9277); with no space open it is listed,
 *    off, with the reason. An entry the registry marks unavailable (`/team` until #9282) is listed, off, with its
 *    own reason. An entry the viewer may not see is never listed (`visibleTo`).
 *
 * The receipt a form leaves in the thread (`receiptFor`) has the five states the canvas draws (CMD4B). This
 * composer makes four: Prepared while the form is open, Saved only after the module's own writer answered,
 * Failed with the draft kept, and Cancelled. Awaiting approval belongs to an agent's proposal (#9283) and is
 * never produced here; an accepted AI proposal is never worded as saved.
 *
 * `destinationHold` is the re-check at Save: a form opened in one space and saved after the member switched to
 * another is held once, naming where it saves, and writes only on a second, explicit press. The Worker's writer
 * still decides permission on every write.
 */
import { ENTRIES, SECTIONS, visibleTo } from './registry.js';
import { parse, search } from './grammar.js';

/** How many search matches a typed query lists at most (the whole list is browsed with "/" alone). */
export const TYPED_LIMIT = 8;

/** The one line a project-only entry carries when no company or project is open. */
export const NO_SPACE = 'Open a company or project in the switcher first.';

/** The words of an entry's row: its name, where it lives, what it does and what to type. */
export function rowOf(entry, space) {
  const name = entry.kind === 'action' ? entry.shortLabel
    : entry.kind === 'module' ? `Open ${entry.moduleTitle}` : entry.label;
  const crumb = entry.kind === 'action' ? `${entry.sectionTitle} › ${entry.moduleTitle}`
    : entry.kind === 'module' ? entry.sectionTitle : 'Shortcut';
  const typed = entry.kind === 'action' && entry.aliases[0] ? `/${entry.aliases[0]}` : entry.path;
  const projectOnly = entry.scopes.includes('project');
  let off = null;
  if (entry.coverage === 'unavailable') off = entry.unavailable || 'Not available yet.';
  else if (projectOnly && !space) off = NO_SPACE;
  return {
    id: entry.id, entry, name, crumb, typed, line: entry.preview || '',
    off, needsProject: !off && projectOnly && space?.scope === 'company',
  };
}

/** The group a row is listed under when browsing. */
const groupOf = (entry) => (entry.kind === 'shortcut' ? 'Shortcuts' : SECTIONS[entry.section] || entry.sectionTitle);

/**
 * The list for what was typed. `text` is the composer's line or the Actions search ("/" optional);
 * `viewer` is `{ role, spinoutLabActive }`; `space` is `{ scope, id, name }` or null.
 * Answers `{ mode, title, groups: [{ label, rows }], rows, none, exact }`.
 */
export function pickerList({ text = '', viewer, space = null, entries = ENTRIES } = {}) {
  const visible = entries.filter((e) => visibleTo(e, viewer));
  const where = space?.name ? `Actions in ${space.name}` : 'Actions';
  const query = String(text ?? '').trim().replace(/^\//, '').trim();
  if (!query) {
    const ordered = [...visible.filter((e) => e.kind === 'shortcut'), ...visible.filter((e) => e.kind !== 'shortcut')];
    const groups = [];
    for (const entry of ordered) {
      const label = groupOf(entry);
      if (groups[groups.length - 1]?.label !== label) groups.push({ label, rows: [] });
      groups[groups.length - 1].rows.push(rowOf(entry, space));
    }
    return { mode: 'browse', title: where, groups, rows: groups.flatMap((g) => g.rows), none: null, exact: false };
  }
  const parsed = parse(`/${query}`, { viewer, entries });
  // The full command (`/<section>/<module>` with or without `<action>`) is exact; an alias is a match.
  const exact = !!parsed.entry && query.includes('/');
  const found = search(query, visible, TYPED_LIMIT);
  const list = parsed.entry ? [parsed.entry, ...found.filter((e) => e !== parsed.entry)].slice(0, TYPED_LIMIT) : found;
  const rows = list.map((e) => rowOf(e, space));
  return {
    mode: 'search', title: exact ? 'Exact match' : where, groups: [{ label: '', rows }], rows,
    none: rows.length ? null : `/${query}`, exact,
  };
}

/** The first row a keyboard may select, or -1. */
export const firstOpen = (rows) => rows.findIndex((r) => !r.off);

/** The next selectable row from `at` in direction `step` (wrapping), or `at` when none is open. */
export function moveActive(rows, at, step) {
  const n = rows.length;
  if (!n) return -1;
  for (let k = 1; k <= n; k += 1) {
    const i = (((at < 0 ? (step > 0 ? -1 : 0) : at) + step * k) % n + n) % n;
    if (!rows[i].off) return i;
  }
  return at;
}

/** The polite announcement: the count and the active row (ECM-A). */
export function announce(list, active) {
  if (!list) return '';
  if (list.none) return `No action matches ${list.none}. Nothing was sent.`;
  const open = list.rows.filter((r) => !r.off);
  const count = list.mode === 'browse' ? `${open.length} you can use` : `${list.rows.length} ${list.rows.length === 1 ? 'result' : 'results'}`;
  const row = list.rows[active];
  if (!row) return `${count}.`;
  return `${count}. ${row.name}, ${row.crumb}, ${active + 1} of ${list.rows.length}.`;
}

/** The count line in the picker's head. */
export function countLine(list, active) {
  if (!list) return '';
  if (list.none) return 'No results';
  if (list.mode === 'browse') return `${list.rows.filter((r) => !r.off).length} you can use · shortcuts first`;
  const n = list.rows.length;
  const row = list.rows[active];
  const head = `${n} ${n === 1 ? 'result' : 'results'}${list.exact ? ' · exact' : ''}`;
  return row ? `${head} · ${row.name}, ${active + 1} of ${n}` : head;
}

/** A space as the composer reads it: the open project, else the open company, else null. */
export function spaceOf({ project = null, company = null } = {}) {
  if (project?.id != null && String(project.id).trim() !== '') {
    return { scope: 'project', id: String(project.id), name: project.name || 'this project', companyUid: project.company?.uid || null };
  }
  if (company?.id != null) return { scope: 'company', id: String(company.id), uid: company.uid || null, name: company.company_name || company.name || 'this company' };
  return null;
}

const sameSpace = (a, b) => (!a && !b) || (!!a && !!b && a.scope === b.scope && String(a.id) === String(b.id));

/**
 * The re-check at Save. `openedIn` is the space the form was opened in, `now` the space open at Save,
 * `dest` the project it saves to, `confirmed` whether the member already pressed Save once after the
 * switch. Answers null (go on) or the sentence the form holds with.
 */
export function destinationHold({ openedIn, now, dest, confirmed }) {
  if (confirmed || sameSpace(openedIn, now)) return null;
  const moved = now?.name ? `You switched to ${now.name}.` : 'You closed the project this form was opened in.';
  return `Not saved yet. ${moved} This form still saves to ${dest.name}. Press Save to ${dest.name} to save it there, or Cancel.`;
}

/** Whether a failed write may have landed: no answer came back (the connection dropped or timed out). */
export const uncertain = (error) => !error || error.status == null;

/** Writers that answer the same record for the same values, so a second Save never makes a second one. */
const SAME_ON_RETRY = { 'validate.ideal-customer-profile.create-segment': 'the same name' };

/** The sentence a failed Save shows in the form. */
export function failedSentence(row, dest, error) {
  if (!uncertain(error)) return error?.message || 'This could not be saved. Try again.';
  const same = SAME_ON_RETRY[row.id];
  return same
    ? `${dest.name} did not answer before the connection dropped. Your draft is kept. Saving again checks ${dest.name} for ${same} first, so a second one is never made.`
    : `${dest.name} did not answer before the connection dropped. Your draft is kept. It may have been saved: check ${row.entry.moduleTitle || dest.name} before saving again.`;
}

const clock = (at) => {
  const d = at instanceof Date ? at : new Date(at);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * One receipt's words. `r` is `{ state, row, dest, who, at, result, error }`; `state` is one of
 * prepared, saved, failed, cancelled. Answers `{ state, role, glyph, title, where, by, link }`.
 */
export function receiptFor(r) {
  const label = r.row.name;
  const crumb = r.row.crumb;
  const dest = r.dest?.name || 'this project';
  const at = clock(r.at);
  const href = r.row.entry.result && r.dest?.id ? `${r.row.entry.result}?project_id=${encodeURIComponent(r.dest.id)}` : null;
  const name = r.result && typeof r.result.name === 'string' ? r.result.name : null;
  switch (r.state) {
    case 'prepared':
      return { state: 'prepared', role: 'status', glyph: '◷', title: `Draft · ${label}`, where: `Open in the form · not saved · ${dest}`, by: `Prepared by you${at ? ` · ${at}` : ''}`, link: null };
    case 'saved': {
      const again = r.result && r.result.created === false;
      return {
        state: 'saved', role: 'status', glyph: '✓',
        title: again ? `Already saved · ${label}` : `Saved · ${label}`,
        where: `${name ? `${name} · ` : ''}in ${dest} · ${crumb}${again ? ' · it was there already, so nothing new was made' : ''}`,
        by: `Requested by ${r.who || 'you'}${at ? ` · ${at}` : ''}`,
        link: href ? { href, text: `Open ${r.row.entry.moduleTitle || 'it'} ›` } : null,
      };
    }
    case 'failed':
      return { state: 'failed', role: 'alert', glyph: '!', title: `Not saved · ${label}`, where: failedSentence(r.row, r.dest || { name: dest }, r.error), by: `You${at ? ` · ${at}` : ''}`, link: null };
    default:
      return { state: 'cancelled', role: 'status', glyph: '—', title: `Cancelled · ${label}`, where: 'Nothing was saved. The interview question is still waiting.', by: `You${at ? ` · ${at}` : ''}`, link: null };
  }
}
