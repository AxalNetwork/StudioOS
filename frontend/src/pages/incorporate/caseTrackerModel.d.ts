/** Types for the parts of `caseTrackerModel.js` that `cloudflare-worker/src/services/formationPageControls.ts` reads (D10958). */
export const STEPS: readonly { key: string; label: string; stages: string[] }[];
export const REGISTERED_STAGES: readonly string[];
export function isTrackerStage(stage: string): boolean;
export function stepOf(stage: string): number;
export function day(at: unknown): string | null;
export function longDay(at: unknown): string | null;
export function stepDates(events?: readonly { id: number; at: string; to_stage: string | null }[]): Record<string, string | undefined>;
export function askerName(party: string): string;
export interface Needed { rows: { uid: string; kind: string }[]; primary: { uid: string } | null }
export function needs(requests?: readonly object[], now?: Date): Needed;
export function topLine(view: unknown, needed: Needed): { pill: string };
export function caseState(view: unknown): { key: string; head: string } | null;
