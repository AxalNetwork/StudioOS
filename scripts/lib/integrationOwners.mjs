/**
 * D5580 part 10: the integration owner of each top folder, read from the
 * owner-approved `../integration-owners.json`; an unreadable map says so and is
 * never "nobody"; tested in `integrationOwners.test.mjs`.
 *
 * An integration owner is the slot to ask when two PRs meet in a folder. The map assigns, blocks and labels nothing.
 * Only the repository owner approves an entry: `scripts/` is a privileged path, so the PR that adds one is theirs to land.
 */
import { checkSlot } from './workIntent.mjs';

/** The map's `folders`, checked: a top folder name to a standard slot (`S01` to `S39`). Throws on anything else. */
export function parseOwners(text) {
  const doc = JSON.parse(text);
  const folders = doc?.folders;
  if (!folders || typeof folders !== 'object' || Array.isArray(folders)) throw new Error('the owner map has no folders');
  const out = {};
  for (const [folder, slot] of Object.entries(folders)) {
    if (!/^[\w.][\w.-]{0,99}$/.test(folder)) throw new Error(`not a top folder: ${JSON.stringify(folder)}`);
    if (!/^S\d{2}$/.test(slot) || !checkSlot(slot, new Set()).ok) throw new Error(`${folder}: not a standard slot: ${JSON.stringify(slot)}`);
    out[folder] = slot;
  }
  return out;
}

/** The snapshot's `integrationOwners` section. `read` returns the map's text. */
export function integrationOwners(read) {
  try { return { status: 'read', folders: parseOwners(read()) }; }
  catch { return { status: 'unreadable', reason: 'the integration-owner map could not be read', folders: {} }; }
}
