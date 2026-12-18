/**
 * D10459 (#10459) — one mapping from a stored e-signature envelope status to its closing state, so the closing
 * overview, the closing list, the workspace's Paper tab and the export count the same paper the same way.
 *
 * The statuses are the ones `esign_envelopes.status` actually holds: `esign.ts` writes `sent`,
 * `partially_signed` (after the first of several signatures), `completed`, `rejected` (a signer declined) and
 * `void` (the closing void path); `admin_partners` writes `voided`, and older reads spell a decline `declined`.
 * Both spellings of each final state are accepted. A final status wins over any signature count. A status not
 * in this table is `unrecognised`: it is never read as `sent` and adds no outstanding signature.
 *
 * `frontend/src/pages/investor/deals/closingWorkspaceModel.js` carries the same table (the frontend cannot
 * import Worker code); `frontend/test/closing_final_statuses.test.mjs` pins that the two agree, status by status.
 */

export type ClosingState = 'draft' | 'sent' | 'partly_signed' | 'executed' | 'rejected' | 'void' | 'unrecognised';

/** Stored status → closing state. A signed count can move `sent` to `partly_signed`, and nothing else. */
export const ENVELOPE_STATUS_STATE: Readonly<Record<string, ClosingState>> = Object.freeze({
  draft: 'draft',
  sent: 'sent',
  partially_signed: 'partly_signed',
  completed: 'executed',
  rejected: 'rejected',
  declined: 'rejected',
  void: 'void',
  voided: 'void',
});

/** The states that end an envelope: none of them waits on a signature, whatever its counts say. */
export const FINAL_STATES: ReadonlySet<ClosingState> = new Set<ClosingState>(['executed', 'rejected', 'void']);

/** The states whose unsigned recipients are signatures still to come. */
export const AWAITING_STATES: ReadonlySet<ClosingState> = new Set<ClosingState>(['sent', 'partly_signed']);

export function closingStateOf(env: { status?: unknown; signed_count?: unknown } | null | undefined): ClosingState {
  const status = String(env?.status ?? '');
  const state = Object.prototype.hasOwnProperty.call(ENVELOPE_STATUS_STATE, status) ? ENVELOPE_STATUS_STATE[status] : 'unrecognised';
  if (state === 'sent' && (Number(env?.signed_count) || 0) > 0) return 'partly_signed';
  return state;
}

/**
 * Signatures still to come on one envelope. `counted: false` means the envelope awaits signatures but records no
 * usable recipient count, so it is reported apart (`uncounted`), never folded in as 0.
 */
export function outstandingOn(env: { status?: unknown; recipient_count?: unknown; signed_count?: unknown }):
  { awaiting: boolean; counted: boolean; outstanding: number } {
  if (!AWAITING_STATES.has(closingStateOf(env))) return { awaiting: false, counted: true, outstanding: 0 };
  const need = Number(env.recipient_count);
  if (env.recipient_count == null || !Number.isFinite(need) || need <= 0) return { awaiting: true, counted: false, outstanding: 0 };
  return { awaiting: true, counted: true, outstanding: Math.max(0, need - (Number(env.signed_count) || 0)) };
}
