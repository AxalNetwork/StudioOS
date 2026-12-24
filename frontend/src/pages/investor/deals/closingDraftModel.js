// D6866 part 4 (#6866): the pure rules of Eadwyn's three drafts on the closing workspace. Read by ClosingDraft.jsx and its test.

export const PAPER = 'closing:paper-summary';
export const OWNER_DUE = 'closing:owner-due';
export const CONDITION = 'closing:condition-note';

/** The run's ids and the record its proposals are stored under, for one draft. */
export function draftTarget(option, { dealId, itemUid, conditionUid }) {
  if (option === OWNER_DUE) return { ids: { deal_id: dealId, item_uid: itemUid }, record: `closing-item:${itemUid}` };
  if (option === CONDITION) return { ids: { deal_id: dealId, condition_uid: conditionUid }, record: `ic-condition:${conditionUid}` };
  return { ids: { deal_id: dealId }, record: `deal:${dealId}` };
}

/** The member's stored proposals for one record: the open one, else the last one kept. An owner and due date once kept are the item's own. */
export function draftFromList(list, option) {
  const rows = (Array.isArray(list) ? list : []).filter((p) => p && p.rail_option === option);
  const open = rows.find((p) => p.status === 'proposed');
  if (open) return { state: 'open', uid: open.uid, payload: open.payload || {} };
  if (option === OWNER_DUE) return { state: 'none' };
  const kept = rows.find((p) => p.status === 'accepted' || p.status === 'edited');
  if (!kept) return { state: 'none' };
  return { state: 'kept', uid: kept.uid, payload: { ...kept.payload, ...(kept.decided_payload || {}) }, at: String(kept.decided_at || '').slice(0, 10) || null };
}

const DROPPED = {
  record_changed: 'The records changed while Eadwyn was reading them, so nothing was proposed. Try again.',
  invalid_draft: 'Eadwyn had nothing usable to propose. Nothing was saved.',
};

/** What a run answered: an open draft, or one sentence saying why there is none. */
export function runOutcome(answer) {
  const p = Array.isArray(answer?.proposals) ? answer.proposals[0] : null;
  if (p?.uid) { const { uid, ...payload } = p; return { draft: { state: 'open', uid, payload } }; }
  return { note: answer?.refusal?.message || answer?.message || DROPPED[answer?.dropped?.[0]?.why] || DROPPED.invalid_draft };
}

/** The proposed owner and due date in words. A person the proposal does not name is never shown as a number. */
export function ownerDueView(payload) {
  return {
    owner: payload?.owner_name || payload?.owner_label || (payload?.owner_user_id != null ? 'A person on this deal, name not read' : 'No owner'),
    due: payload?.due_date || 'No due date',
    reason: payload?.reason || null,
  };
}

/** The member's edit as the route takes it: an owner left as proposed stays that person, a changed one is a label. */
export function ownerDueEdit(payload, form) {
  const shown = payload?.owner_name || payload?.owner_label || '';
  const owner = String(form.owner ?? '').trim();
  const keep = owner === shown;
  return {
    owner_user_id: keep ? payload?.owner_user_id ?? null : null,
    owner_label: keep ? payload?.owner_label ?? null : owner || null,
    due_date: String(form.due ?? '').trim() || null,
  };
}
