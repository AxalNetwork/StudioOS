/** D9206 (#9206): the sidebar count without importing licence terms or their editor. */
export function needsCount(needs) {
  if (!needs || needs.available === false) return null;
  if (Number.isInteger(needs.count)) return needs.count;
  return Array.isArray(needs.items) ? needs.items.length : null;
}

