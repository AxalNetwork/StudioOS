/**
 * D9834 (#9834 part 1, canvas "Eadwyn Rail Shell", boards ERL-04, ERL-12, ERL-13): what the working rail
 * says, as data. The rail is a record of what Eadwyn left on this page, never a place to ask it anything:
 * no text box, no chips, no command menu (owner, 29 Nov; D652 amendment). Top to bottom it draws the
 * header, Proposals waiting, Recent on this page and one trust line. The switch, the models, the prices
 * and the usage live in the settings sheet (ERL-03, owner 16 Nov), never in the rail itself.
 *
 * FOUR STATES, IN WORDS. Each is a sentence, never a colour alone:
 *   off          Eadwyn is switched off for this page in the settings sheet. Stored proposals still list.
 *   checking     The proposals read has not answered. Nothing looks ready that is not.
 *   unavailable  The proposals read failed. The page still works and nothing was charged; Retry reads again.
 *   empty        Read, and nothing is waiting and nothing ran: one line.
 *   ready        Read, and something is waiting.
 *
 * RECENT ON THIS PAGE reads #9667's run list, which is not on main. Until it is, `RECENT_READY` is false
 * and the rail draws no Recent block: the canvas draws one only when it holds a run, so the empty line
 * and the states above stay true without it.
 */

export const RAIL_STATE_COPY = Object.freeze({
  unavailable: Object.freeze({ glyph: '!', title: 'Eadwyn is unavailable.', body: 'Everything on this page still works. Nothing was charged.' }),
  off: Object.freeze({ glyph: '–', title: 'Eadwyn is off on this page.', body: 'Turn it on in Eadwyn settings.' }),
  checking: Object.freeze({ glyph: '◌', title: 'Checking Eadwyn…', body: 'Proposals below are stored and stay reviewable.' }),
});

export const RAIL_EMPTY = 'Nothing from Eadwyn on this page yet.';
export const RAIL_NONE_WAITING = 'None waiting on this page.';
export const RAIL_NO_RUNS = 'No runs on this page yet.';
/** The settings switch's label and the line under it (ERL-03). */
export const RAIL_SWITCH_LABEL = 'Eadwyn on this page';
export const RAIL_SWITCH_NOTE = 'Off: no “with Eadwyn” control on this page drafts anything. The page works as usual.';
/** The trust line when the host names none: the platform's one rule (D720 §9). */
export const RAIL_TRUST_DEFAULT = 'Eadwyn drafts; you send.';

/** #9667 (the recent-runs read) is not on main; flip this when it lands, with its read. */
export const RECENT_READY = false;

const KIND_WORD = Object.freeze({ draft: 'Draft', proposal: 'Proposal', note: 'Note' });

/** The reading the rail keeps for `GET /api/ai/rail/proposals?page=&status=proposed`. */
export function railShellState({ aiOn, proposals }) {
  if (!aiOn) return 'off';
  if (!proposals || proposals.loading) return 'checking';
  if (proposals.error) return 'unavailable';
  return waitingList(proposals).length > 0 ? 'ready' : 'empty';
}

/**
 * What the rail's body draws for a state: the status block (off, checking, unavailable), the one empty line,
 * and Proposals waiting. Off still lists what is stored; Checking and Unavailable list only rows already
 * read, so a failed or pending read never shows "None waiting".
 */
export function railLayout(state, waiting) {
  return {
    block: state in RAIL_STATE_COPY,
    empty: state === 'empty',
    proposals: state === 'ready' || state === 'off' || (Number.isInteger(waiting) && waiting > 0),
  };
}

/** Only rows still waiting for a press. A read that failed or has not answered lists nothing. */
export function waitingList(proposals) {
  if (!proposals || proposals.loading || proposals.error) return [];
  const list = Array.isArray(proposals.list) ? proposals.list : [];
  return list.filter((p) => p && typeof p.uid === 'string' && p.status === 'proposed');
}

/**
 * D6885: a page that ran or decided a proposal sends this window event, and the rail beside it reads again.
 * An event and not an import: a page importing this file makes it a chunk of its own, which every page's
 * preload list in the shell's entry chunk would then name (check-bundle-budget).
 */
export const RAIL_PROPOSALS_CHANGED = 'studioos:rail-proposals-changed';
export function watchRailProposals(read) {
  const on = () => { read(); };
  window.addEventListener(RAIL_PROPOSALS_CHANGED, on);
  return () => window.removeEventListener(RAIL_PROPOSALS_CHANGED, on);
}

/** D6885: the first row of each run, by record and option; a row with no run id stands alone. */
export function oncePerRun(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter((p) => {
    const run = p?.usage_log_id == null ? p?.uid : `${p.rail_option}|${p.record_ref}|${p.usage_log_id}`;
    if (seen.has(run)) return false;
    seen.add(run);
    return true;
  });
}

/**
 * The spine's badge and the heading's count: a number only while the read answered. Unknown is null, so
 * a failed read never draws "0 waiting".
 */
export function waitingCount(proposals) {
  if (!proposals || proposals.loading || proposals.error) return null;
  return waitingList(proposals).length;
}

/**
 * One row of Proposals waiting: the option's label where the page names it, else the kind; and the day it
 * was proposed. Nothing from the payload is printed: a payload is model output and is read in review.
 */
export function proposalRow(p, options = []) {
  const opt = Array.isArray(options) ? options.find((o) => o && o.key === p.rail_option) : null;
  const kind = KIND_WORD[p.kind] || 'Proposal';
  const title = opt?.label || kind;
  const day = typeof p.created_at === 'string' ? p.created_at.slice(0, 10) : '';
  return { uid: p.uid, title, line: [opt?.label ? kind : null, day ? `Proposed ${day}` : null].filter(Boolean).join(' · ') };
}

/** The spine's accessible name: "Open Eadwyn", with the count when there is one. */
export function spineLabel(count) {
  if (!Number.isInteger(count) || count <= 0) return 'Open Eadwyn';
  return `Open Eadwyn: ${count} ${count === 1 ? 'proposal' : 'proposals'} waiting`;
}
