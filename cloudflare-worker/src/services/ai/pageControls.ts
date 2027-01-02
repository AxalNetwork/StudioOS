/**
 * D9835 (#9835) — the registry of ✦ page controls: a press on a page that asks Eadwyn for one thing about one record,
 * priced before it runs and answered as a proposal, never written into the record.
 *
 * A control names its page (a matrix row, `railMatrix.ts`), its key (`<verb>:<object>`, run as the rail option
 * `control:<key>`), the spaces it works in (D9277: a company or a project), how it finds and reads its record inside
 * that space, what it asks the model, and how it reads the answer into a proposal's payload.
 *
 * Each surface issue registers its own controls in `PAGE_CONTROLS` (D5130.md:39 maps them); this file and
 * `routes/rail_run.ts` only give them one contract. Grow's two came first (D4865), then Calls' three (D7512), then Help's two (D7514). A press with no control
 * registered answers `unknown_control`, and the tests register fixtures through `railRunRoutes({ controls })`.
 *
 * THE RECORD BELONGS TO THE SPACE. `read` is given the space the member was just found to be in, and must bind it:
 * a project control reads a row `WHERE project_id = space.projectId`, a company control a row of `space.companyId`.
 * A record of another project or company is therefore "not found", never read.
 */
import type { Env, User } from '../../types';
import type { Space, SpaceKind } from '../eadwynSpace';
import type { RunOptions } from '../aiRouter';
import { GROW_CONTROLS } from '../growPageControls';
import { CALL_CONTROLS } from '../callPageControls';
import { HELP_CONTROLS } from '../helpPageControls';
import { FORMATION_CONTROLS } from '../formationPageControls';

/** A control's key: the rail option grammar's `<verb>:<object>`. */
export const CONTROL_KEY_RE = /^[a-z]{1,24}:[a-z0-9_-]{1,60}$/;

export interface ControlRecord {
  /** The record's table, as `record_ref` names it. */
  type: string;
  id: number;
  /** The columns the control reads, for the run and for the before-and-after check. */
  row: Record<string, unknown>;
}

export interface PageControl {
  /** The matrix page key the control sits on. */
  page: string;
  key: string;
  /** What the control says, for logs and the receipt; the surface draws its own words. */
  label: string;
  /** The router task the run is priced and run as. */
  task: RunOptions['task'];
  scopes: readonly SpaceKind[];
  /**
   * The record in this space, or null when it is not there (another space's record reads as missing). `user` is the
   * member who pressed, for a record with a rule of its own on who may act on it (D7512); refused reads as missing.
   */
  read(env: Env, space: Space, recordId: number | null, user: User): Promise<ControlRecord | null>;
  /**
   * D4865 (ERL-20): why the record holds too little to run on, in a sentence for the member, or null when it is
   * enough. Asked before a price is read and again before the run: a short record is never priced and never run.
   */
  short?(record: ControlRecord): string | null;
  /** What the model is told, from the record alone. */
  messages(record: ControlRecord, space: Space): { messages: NonNullable<RunOptions['messages']>; guardText: string };
  /** The model's answer as a proposal payload, or null when it is not one the record supports. */
  parse(output: string, record: ControlRecord): Record<string, unknown> | null;
  /** The longest answer the run asks for. */
  maxTokens?: number;
}

/** Surface issues add their controls here. */
export const PAGE_CONTROLS: readonly PageControl[] = Object.freeze([...GROW_CONTROLS, ...CALL_CONTROLS, ...HELP_CONTROLS, ...FORMATION_CONTROLS]);

/** The control registered for this page and key, or null. Pages match without regard to case, as the matrix does. */
export function controlFor(controls: readonly PageControl[], page: unknown, key: unknown): PageControl | null {
  if (typeof page !== 'string' || typeof key !== 'string' || !CONTROL_KEY_RE.test(key)) return null;
  const p = page.trim().toLowerCase();
  return controls.find((c) => c.page.toLowerCase() === p && c.key === key) ?? null;
}

/** The option a control's run is logged under (`ai_usage_logs`, `ai_rail_proposals.rail_option`). */
export const controlOption = (key: string): string => `control:${key}`;

/** The record's columns in a stable order, so two reads compare as text. */
export function recordDigest(row: Record<string, unknown> | null | undefined): string {
  if (!row) return '';
  return JSON.stringify(Object.keys(row).sort().map((k) => [k, row[k] ?? null]));
}
