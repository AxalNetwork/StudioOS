/** Types for the Help guides' manifest (D7514), so the Worker's typecheck can import it. */
export const SECTIONS: readonly unknown[];
export const PUBLIC_HELP_ANCHORS: Set<string>;
export function filterSectionsForRole(sections: readonly unknown[], role: unknown): unknown[];
