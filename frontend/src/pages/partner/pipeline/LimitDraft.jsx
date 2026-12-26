/**
 * #9817 (PP-10 B, PP-11) — Eadwyn's suggested lane limits. `DraftLimits` is the control in the Lane limits sheet:
 * it shows the price, then runs. `LimitProposal` is what the run leaves on the board, with Accept, Edit and Discard.
 *
 * Neither saves a limit. Accept and Edit decide the proposal and fill the sheet's fields; the person presses Save.
 */
import React, { useState } from 'react';
import { EadwynRunPanel, ProposalBlock, WithEadwyn } from '../../../ui/EadwynControls';
import { railProposalsApi } from '../../../lib/api/railProposals';
import { limitDraftLines, parseLaneLimit } from './negotiationLaneLimits';

export const NO_LIMIT_DRAFT = 'Eadwyn returned nothing usable, so there is no suggestion. No limit changed. You were charged only for what the run used.';
const READS = 'Eadwyn reads today’s open negotiations and the days since each last recorded move, for the whole firm. No history of a lane is stored.';

export function DraftLimits({ controller, note, off }) {
  const { state, press } = controller;
  return (
    <div className="space-y-2" data-testid="draft-lane-limits">
      <WithEadwyn label="Draft limits with Eadwyn" off={off} onPress={press} busy={state.step === 'quoting' || state.step === 'running'} />
      <EadwynRunPanel what="Suggest a limit for each lane" running="Reading the lanes…" controller={controller} onRetry={press} />
      {note && <p role="status" className="text-xs text-axal-muted">{note}</p>}
      <p className="text-xs text-axal-muted">{READS}</p>
    </div>
  );
}

export function LimitProposal({ proposal, lanes, blockRef, onFill, onDecided }) {
  const lines = limitDraftLines(proposal.payload, lanes);
  const fills = Object.fromEntries(lines.filter((line) => line.fill !== null).map((line) => [line.key, line.fill]));
  const changes = Object.keys(fills).length > 0;
  const [edits, setEdits] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const decide = async (decision) => {
    if (busy) return;
    const typed = decision === 'edit' ? Object.entries(edits).map(([key, value]) => [key, parseLaneLimit(value)]) : [];
    if (typed.some(([, limit]) => limit === undefined)) { setError('Use a whole number, 0 or more, in every lane.'); return; }
    const mine = Object.fromEntries(typed);
    setBusy(true);
    setError('');
    try {
      await railProposalsApi.decide(proposal.uid, decision, decision === 'edit'
        ? { ...proposal.payload, lanes: Object.fromEntries(Object.entries(proposal.payload.lanes).map(([key, lane]) => [key, key in mine ? { ...lane, suggested_limit: mine[key] } : lane])) }
        : undefined);
      if (decision === 'edit') onFill(mine);
      onDecided();
    } catch (failure) {
      setError(failure?.message || 'That could not be saved. Nothing changed.');
      setBusy(false);
    }
  };

  const editing = edits !== null;
  return (
    <div ref={blockRef} tabIndex={-1} className="rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600" data-testid="lane-limit-proposal">
      <ProposalBlock title="Lane limits" uid={editing ? null : proposal.uid}
        keepLabel={editing ? 'Use my numbers' : changes ? 'Accept' : 'Keep the limits as they are'}
        onKeep={editing ? () => { void decide('edit'); } : () => { if (changes) onFill(fills); onDecided(); }}
        onEdit={!editing && changes ? () => setEdits(Object.fromEntries(Object.entries(fills).map(([key, limit]) => [key, String(limit)]))) : undefined}
        onDiscard={editing ? () => { void decide('discard'); } : onDecided}>
        <ul className="m-0 list-none space-y-2 p-0">
          {lines.map((line) => (
            <li key={line.key}>
              {editing && line.key in edits ? (
                <label className="flex flex-wrap items-center gap-2 font-semibold">{line.name}
                  <input type="text" inputMode="numeric" value={edits[line.key]} aria-invalid={error && parseLaneLimit(edits[line.key]) === undefined ? true : undefined}
                    onChange={(event) => setEdits((old) => ({ ...old, [line.key]: event.target.value }))}
                    className="min-h-[44px] w-24 rounded-lg border border-axal-hairline bg-white px-2 font-mono text-sm dark:border-gray-700 dark:bg-gray-900" />
                </label>
              ) : <strong>{line.name} · {line.text}</strong>}
              <span className="block">{line.reason}</span>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="mt-2 text-xs font-semibold text-red-700 dark:text-red-300">{error}</p>}
        <p className="mt-2 text-xs">{changes ? 'Accept fills these numbers into Lane limits, and you save each lane there. ' : ''}Eadwyn never sets a limit. It read today’s board, not a trend.</p>
      </ProposalBlock>
    </div>
  );
}
