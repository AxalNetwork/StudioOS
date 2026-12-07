/**
 * D9763 (#9763, owner decision 2A) — the words for a summary of a partial
 * interview, from the Worker's `summary.partial`
 * (`{ reasons, missing_parts, asked, planned }`, `interviewProcessing.ts`
 * `partialOf`). The chip is the platform's Partial modifier (Platform States,
 * D5129, ST-01: "Partial · 2 of 3"); the sentence beside it says why. Null
 * when the summary is of a complete interview, so nothing is drawn.
 */

const partList = (parts) => {
  const n = parts.map(String);
  return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`;
};

export function partialView(partial) {
  const reasons = Array.isArray(partial?.reasons) ? partial.reasons : [];
  if (!reasons.length) return null;
  const lines = [];
  const missing = Array.isArray(partial.missing_parts) ? partial.missing_parts : [];
  if (reasons.includes('missing_part')) {
    lines.push(missing.length
      ? `${missing.length === 1 ? 'Part' : 'Parts'} ${partList(missing)} of the recording never arrived.`
      : 'Part of the recording never arrived.');
  }
  const asked = Number(partial.asked);
  const planned = Number(partial.planned);
  const counted = Number.isFinite(asked) && Number.isFinite(planned) && planned > 0;
  if (reasons.includes('questions_not_reached')) {
    lines.push(counted ? `${asked} of ${planned} questions were asked.` : 'Not every planned question was asked.');
  }
  return {
    chip: reasons.includes('questions_not_reached') && counted ? `Partial · ${asked} of ${planned} questions` : 'Partial',
    reason: `${lines.join(' ')} The summary covers only what was said.`,
  };
}
