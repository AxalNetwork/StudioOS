/**
 * D10640 part 13 (#10640, COR-20) — what a partner firm's functions close to this person, as the Worker says it
 * (`services/partnerFirmAccess.ts`). Pure, so a zone, a tile and a sheet read a refusal the same way.
 */
const CLOSED = /^Not part of what you do in this firm/;

/** The Worker's sentence when a read or write is not part of this person's function, or null. Takes an error or its text. */
export const firmClosed = (e) => {
  const said = typeof e === 'string' ? e : e?.message;
  return typeof said === 'string' && CLOSED.test(said) ? said : null;
};

/** False only when a function limits this person and none of theirs changes this part. */
export const firmCan = (limited, part) => !limited || !Array.isArray(limited.can) || limited.can.includes(part);
export const firmHides = (limited, what) => Boolean(limited?.hidden?.includes(what));

const and = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
/** One line for a page this person reads in part: what they do in the firm, what is hidden, and whether they can change it. */
export function limitLine(limited, part) {
  if (!limited?.functions?.length) return null;
  const hidden = limited.hidden || [];
  return [
    `You do ${and(limited.functions)} in this firm.`,
    hidden.length ? `Hidden from you here: ${and(hidden)}.` : null,
    part && !firmCan(limited, part) ? 'You can read this page, but not change it.' : null,
  ].filter(Boolean).join(' ');
}
