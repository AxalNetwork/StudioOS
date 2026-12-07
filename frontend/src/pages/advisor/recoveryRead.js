/** D8677: keep a last-good answer within the mounted visit, and clear it on a refusal. */
export function startRecovery(previous) {
  const attempts = (previous?.attempts || 0) + 1;
  return previous
    ? { ...previous, attempts, retrying: true }
    : { state: 'loading', data: null, attempts };
}

export function recoveryReady(previous, data, state, now = Date.now()) {
  return { state, data, attempts: previous?.attempts || 1, lastGood: now };
}

export function recoveryFailure(previous, error, state, now = Date.now()) {
  const status = Number.isInteger(error?.status) ? error.status : null;
  const code = typeof error?.code === 'string' ? error.code : null;
  const refused = status === 401 || status === 403 || code === 'advisor_licence_required';
  return {
    state, status, code, refused, attempts: previous?.attempts || 1, failedAt: now,
    data: refused ? null : previous?.data ?? null,
    lastGood: refused ? null : previous?.lastGood ?? null,
  };
}
