/**
 * D9822 (#9822) — the Requested tools section's rules as plain functions (HQ › Integration keys, PL-24 to PL-28).
 *
 * Paging: `GET /api/connectors/requests?page=` answers 50 a page, newest first, by offset. A request sent between two
 * reads shifts the offset, so the next page can repeat rows already shown. `mergePage` keeps the first copy of each id;
 * a page shorter than 50 is the end of the list.
 *
 * Grouping (PL-28): a rule over the rows on screen, not a model run and not a write. Spellings that read the same once
 * case, spaces and punctuation are dropped ("Sample CRM", "samplecrm"), or that extend another spelling by whole words
 * ("Sample CRM Pro"), are one family. `groupRows` counts every displayed row exactly once, so the groups add up to the rows shown.
 */
export const PAGE_SIZE = 50;

/** Rows after another page: the shown rows first, then each new id once, in the order read. */
export function mergePage(shown, page) {
  const seen = new Set(shown.map((r) => r.id));
  const added = [];
  for (const r of page || []) {
    if (r == null || seen.has(r.id)) continue;
    seen.add(r.id);
    added.push(r);
  }
  return { rows: [...shown, ...added], added };
}

/** The list has ended when a page comes back with fewer than a full page of rows. */
export const isLastPage = (page) => !Array.isArray(page) || page.length < PAGE_SIZE;

/** A spelling's comparable form: lower case, letters and digits only. */
export const fold = (tool) => String(tool ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const MIN_STEM = 4;
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const word = (n) => WORDS[n] ?? String(n);

/** A spelling's words: lower case, letters and digits, split at everything else. */
const words = (tool) => String(tool ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * The family each folded spelling belongs to: the shortest other spelling it extends by whole words ("Sample CRM Pro"
 * extends "Sample CRM", and so "samplecrm"; "Tool 10" does not extend "Tool 1"), else itself.
 */
export function families(rows) {
  const stems = new Map(); // fold → the folds it extends by whole words
  for (const r of rows) {
    const f = fold(r.tool);
    if (!f) continue;
    const w = words(r.tool);
    const set = stems.get(f) ?? new Set();
    for (let k = 1; k < w.length; k += 1) set.add(w.slice(0, k).join(''));
    stems.set(f, set);
  }
  const forms = [...stems.keys()].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  const root = new Map();
  for (const f of forms) {
    const stem = forms.find((s) => s.length >= MIN_STEM && s !== f && stems.get(f).has(s) && root.get(s) === s);
    root.set(f, stem ?? f);
  }
  return root;
}

/**
 * The groups over the displayed rows. `split` holds folded spellings the reader moved to their own group (Edit).
 * Each group: `label` (its most used spelling, the newer one on a tie), `count`, `spellings` ([{ tool, count }], most
 * used first), `fold`. Sorted by count, then label. Every row with a tool name is in exactly one group.
 */
export function groupRows(rows, split = new Set()) {
  const root = families(rows);
  const byKey = new Map();
  for (const r of rows) {
    const f = fold(r.tool);
    if (!f) continue;
    const key = split.has(f) ? f : root.get(f);
    if (!byKey.has(key)) byKey.set(key, { fold: key, count: 0, spellings: new Map() });
    const g = byKey.get(key);
    g.count += 1;
    const s = g.spellings.get(r.tool) ?? { tool: r.tool, count: 0 };
    s.count += 1;
    g.spellings.set(r.tool, s);
  }
  return [...byKey.values()].map((g) => {
    const spellings = [...g.spellings.values()].sort((a, b) => b.count - a.count);
    return { fold: g.fold, count: g.count, label: spellings[0].tool, spellings };
  }).sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

/** The grouped view's lines: groups seen more than once, then the tools named once each folded into one line. */
export function groupedLines(groups) {
  const many = groups.filter((g) => g.count > 1);
  const once = groups.filter((g) => g.count === 1);
  const lines = many.map((g) => ({ ...g, kind: 'group' }));
  if (once.length) lines.push({ kind: 'once', count: once.length, label: `${once.length} other ${once.length === 1 ? 'tool' : 'tools'}, named once each`, spellings: [], fold: null });
  return lines;
}

/** "9 + 6 + 4 = 19": the sum the grouped view prints under its lines. */
export const sumLine = (lines) => lines.map((l) => l.count).join(' + ');

/**
 * Eadwyn's proposal, or null when no tool on the page is spelled more than one way. It names the family with the most
 * requests; Accept groups every family on the page.
 */
export function proposal(rows) {
  const multi = groupRows(rows).filter((g) => g.spellings.length > 1);
  if (!multi.length) return null;
  const top = multi[0];
  const names = top.spellings.map((s) => s.tool).join(', ');
  const more = multi.length - 1;
  return {
    uid: 'requested-tools-spellings',
    status: 'proposed',
    eyebrow: 'Eadwyn · group the spellings',
    source: 'Page data · no model run',
    family: top.fold,
    families: multi.map((g) => g.fold),
    text: `On this page, ${top.count} of ${rows.length} requests name ${top.label} under ${word(top.spellings.length)} spellings (${names}). Group them?`
      + (more ? ` ${more} other ${more === 1 ? 'tool is' : 'tools are'} spelled more than one way too.` : ''),
    note: `A view of the newest ${rows.length} only. Not saved, and the requests are not changed.`,
  };
}

/** The spellings Edit lists: each spelling of a family with more than one, but the one the group is named for. */
export function editableSpellings(rows) {
  return groupRows(rows).filter((g) => g.spellings.length > 1).flatMap((g) => g.spellings.slice(1).map((s) => ({
    tool: s.tool, fold: fold(s.tool), count: s.count, family: g.label,
  })));
}

/** The connector page for a tool the catalogue already lists (by its name or its key), else null. */
export function catalogueKey(tool, catalogue) {
  const f = fold(tool);
  if (!f || !Array.isArray(catalogue)) return null;
  const hit = catalogue.find((c) => c && (fold(c.display_name) === f || fold(c.key) === f));
  return hit ? String(hit.key) : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** D1's CURRENT_TIMESTAMP ("2026-11-29 10:42:00", UTC) as epoch ms, or null. */
export function stampMs(at) {
  const s = String(at || '').trim();
  if (!s) return null;
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s.replace(' ', 'T') : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** "29 Nov 2026, 10:42 UTC", or null when the time is not recorded. */
export function sentAt(at) {
  const ms = stampMs(at);
  if (ms == null) return null;
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

/** "3 hours ago", "2 days ago"; null when the time is not recorded. */
export function sentAgo(at, now = Date.now()) {
  const ms = stampMs(at);
  if (ms == null) return null;
  const mins = Math.max(0, Math.floor((now - ms) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} ${mins === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

/** The section's failure, by the read's status: refused (403) or unreadable (anything else). */
export const failureKind = (err) => (err?.status === 403 ? 'refused' : 'unreadable');

/** What Copy puts on the clipboard: the tool, what for, and who asked, as ids. */
export const copyText = (r) => `${r.tool}\n${r.use}\nRequester #${r.user_id} · company #${r.company_id}${sentAt(r.created_at) ? ` · ${sentAt(r.created_at)}` : ''}`;
