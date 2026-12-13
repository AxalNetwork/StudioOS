/** D9825: display rules for the D5058 Worker contract. The Worker checks every write. */
export const STATUS_ACTIONS = {
  activate: { label: 'Activate', to: 'active', from: ['proposed'], effect: 'This licence starts granting access.' },
  suspend: { label: 'Suspend', to: 'suspended', from: ['active', 'renewal_pending'], effect: 'Access under this licence stops until it is resumed.' },
  resume: { label: 'Resume', to: 'active', from: ['suspended'], effect: 'Access under this licence is restored.' },
  renewal_pending: { label: 'Mark renewal pending', to: 'renewal_pending', from: ['active'], effect: 'Access under this licence continues while renewal is pending.' },
  expire: { label: 'Expire', to: 'expired', from: ['active', 'suspended', 'renewal_pending'], effect: 'Access under this licence ends. Renewal records a new term.' },
  terminate: { label: 'End', to: 'terminated', from: ['proposed', 'active', 'suspended', 'renewal_pending', 'expired'], effect: 'Access under this licence ends. End is final.' },
};

const RENEWABLE = ['active', 'renewal_pending', 'expired'];

export function availableActions(lifecycle) {
  if (!lifecycle) return [];
  const { licence, actions } = lifecycle;
  if (!Number.isSafeInteger(licence.revision) || licence.revision < 0) return [];
  const allowed = Object.keys(STATUS_ACTIONS).filter((action) => (
    actions.includes(action) && STATUS_ACTIONS[action].from.includes(licence.status)
  ));
  if (RENEWABLE.includes(licence.status)) allowed.unshift('renew');
  return allowed;
}

export function selectLifecycle(answer, uid) {
  const licence = answer?.licences?.find?.((item) => item.uid === uid);
  if (!licence || !Array.isArray(licence.terms) || !Array.isArray(answer.history) || !Array.isArray(answer.actions)) {
    throw new Error('The lifecycle record could not be read.');
  }
  return {
    licence, actions: answer.actions,
    history: answer.history.filter((event) => event.licence_uid === uid),
    others: answer.licences.filter((item) => item.uid !== uid),
  };
}

export function renewalBody(form, expected_revision, reason) {
  const { starts_on, ends_on, agreement_version, pairs } = form;
  const errors = {};
  if (!starts_on) errors.starts_on = 'Choose a start date.';
  if (ends_on && starts_on && ends_on <= starts_on) errors.ends_on = 'The end date must be after the start date.';
  const entries = pairs.map(({ name, value }) => [name.trim(), value.trim()]).filter(([name, value]) => name || value);
  if (entries.some(([name, value]) => !name || !value)) errors.renewal_terms = 'Enter a label and value for each renewal term.';
  else if (new Set(entries.map(([name]) => name)).size !== entries.length) errors.renewal_terms = 'Use each renewal term label once.';
  const renewal_terms = Object.fromEntries(entries);
  if (JSON.stringify(renewal_terms).length > 4000) errors.renewal_terms = 'The renewal terms are too long.';
  return {
    errors,
    body: { expected_revision, reason, starts_on, ends_on: ends_on || null, agreement_version: agreement_version.trim() || null, renewal_terms },
  };
}

export function newTermForm() {
  return { starts_on: '', ends_on: '', agreement_version: '', pairs: [] };
}
