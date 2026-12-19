// IC decision pages' rules (#6155, D6155): who may change a record, the
// recusal request, and the tally in words. Interim: proposal 1 of the IC
// design brief replaces ICDecisionPage.jsx and ICDecisionsPage.jsx, so these
// stay as small as the Worker's own rules in cloudflare-worker/src/routes/ic.ts.

// PUT /api/ic/:uid answers 403 unless the caller wrote the record or is an
// Admin (ic.ts, `d.created_by !== user.id && !isAdmin(user)`). The page offers
// Save memo, Record decision and Outcome on exactly that rule.
export function canChangeDecision(user, decision) {
  if (!user || !decision) return false;
  if (String(user.role || '').toLowerCase() === 'admin') return true;
  return decision.created_by != null && user.id != null && Number(decision.created_by) === Number(user.id);
}

export const AUTHOR_ONLY_LINE = 'Only the person who opened this record, or an Admin, can change its memo, terms, conditions, decision and outcome.';

// POST /api/ic/:uid/vote with `recused` needs the declared conflict as its
// rationale, and the Worker keeps a recusal final.
export function recusalBody(declaration) {
  const rationale = String(declaration ?? '').trim();
  if (!rationale) return null;
  return { vote: 'recused', rationale };
}

export const RECUSAL_FINAL_LINE = 'A recusal is final: your declaration stands and no later vote from you is recorded.';

export function ownRecusal(user, votes) {
  if (!user || user.id == null) return null;
  return (votes || []).find((v) => Number(v.user_id) === Number(user.id) && v.vote === 'recused') || null;
}

// D8248 (#8248): the words a stored vote reads as, on every IC screen. The
// owner chose the Commit canvas's words (option A on #6144): `yes` reads
// Invest, `no` reads Pass. The stored values and the Worker's contract
// (`yes | no | abstain | recused`, cloudflare-worker/src/routes/ic.ts) are
// unchanged; only the words a person reads move. Recused keeps its own word,
// apart from Abstain. Every screen prints a vote through this table.
export const VOTE_WORDS = { yes: 'Invest', no: 'Pass', abstain: 'Abstain', recused: 'Recused' };

/** A stored vote in words; an unknown value is shown as stored, never as a vote word. */
export function voteWord(vote) {
  return Object.hasOwn(VOTE_WORDS, String(vote)) ? VOTE_WORDS[vote] : String(vote ?? 'Not recorded');
}

// The tally in words and numbers. A count the read did not carry is
// "Not recorded", never 0. Recused sits beside the tally, never in it.
export function tallyText(tally) {
  if (!tally || typeof tally !== 'object') return 'Votes not recorded';
  const n = (k) => (Number.isFinite(Number(tally[k])) && tally[k] !== null && tally[k] !== undefined ? String(Number(tally[k])) : 'Not recorded');
  return ['yes', 'no', 'abstain', 'recused'].map((k) => `${VOTE_WORDS[k]} ${n(k)}`).join(' · ');
}

export const CONDITION_WORDS = { open: 'Open', met: 'Met', waived: 'Waived' };

// D6154: partners may use Commit only; other Deals zones keep their original guards.
export function canOpenCommitRoom(role) {
  return role === 'admin' || role === 'investor' || role === 'partner';
}

// Cast rationale counts exclude final recusal declarations, as DX7 already does.
export function ballotOf(decision) {
  const votes = decision?.votes ?? [];
  const recused = votes.filter((v) => v.vote === 'recused');
  const cast = votes.filter((v) => v.vote !== 'recused');
  return {
    eligible: null,
    voted: cast.length,
    recused: recused.length,
    rationales: cast.filter((v) => String(v.rationale || '').trim().length > 0).length,
  };
}

// D10463 (#10463): proposed terms are lines the author wrote, in the order
// written, and a label may repeat (two tranches). They were sent as an object
// keyed by label, so a second line with the same label replaced the first.
// They are now sent as an ordered list of { label, value }. The Worker stores
// `terms` as JSON without reading it (routes/ic.ts), and its one other reader,
// routes/deal_context.ts, counts terms as present unless the stored text is
// empty, `{}` or `null`, so a sheet with no line left sends null, never [].

/** The sheet's rows as the payload: blank labels dropped, repeats kept, in order; null when none remain. */
export function termsPayload(rows) {
  const lines = (Array.isArray(rows) ? rows : [])
    .filter((row) => String(row?.label ?? '').trim())
    .map((row) => ({ label: String(row.label).trim(), value: String(row?.value ?? '') }));
  return lines.length ? lines : null;
}

/**
 * A stored `terms` as lines, in stored order: a list (from D10463 on) or an
 * object (every record before it). A line with no label is not shown.
 */
export function termLines(terms) {
  const text = (value) => (value == null ? '' : String(value));
  if (Array.isArray(terms)) {
    return terms.filter((line) => line && typeof line === 'object' && text(line.label).trim())
      .map((line) => ({ label: text(line.label), value: text(line.value) }));
  }
  if (terms && typeof terms === 'object') return Object.entries(terms).map(([label, value]) => ({ label, value: text(value) }));
  return [];
}
