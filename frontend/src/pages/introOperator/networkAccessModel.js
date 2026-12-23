/** D10717 (#10717): the Network access view and recovery rules. Worker authorization is authoritative. */
import { branchOfUser, isSuperAdminUser } from '../../lib/shellRole.js';

export const NETWORK_ACCESS = '/hq/network/access';
export const AUDIT_LOG = '/admin/security?tab=events';
export const GRANT_KINDS = [
  { id: 'operator', label: 'Operator', group: 'Operators', description: 'Works introduction requests.' },
  { id: 'reviewer', label: 'Reviewer', group: 'Reviewers', description: 'Decides requester readiness.' },
];
export const kindLabel = (kind) => GRANT_KINDS.find((entry) => entry.id === kind)?.label;

export function accessRefusal(user, viewingBranch = false) {
  if (!user) return 'Signed out';
  if (user.role !== 'admin') return 'Admin required';
  if (branchOfUser(user) || viewingBranch) return 'HQ only';
  if (!isSuperAdminUser(user)) return 'Super admin required';
  return null;
}

export const canSeeNetworkAccess = (user, viewingBranch) => accessRefusal(user, viewingBranch) === null;
export const holderName = (holder) => holder?.name?.trim() || `HQ admin #${holder.id}`;
export const actorName = (name, id) => name?.trim() || (id == null ? 'Not recorded' : `Super Admin #${id}`);
export const validReason = (reason) => reason.trim().length > 0 && reason.trim().length <= 500;

export function validGrant(row) {
  return Boolean(row?.uid && kindLabel(row.kind) && Number.isSafeInteger(row.user?.id)
    && typeof row.user.hq_admin === 'boolean' && typeof row.reason === 'string');
}

export function readGrantList(response) {
  if (!Array.isArray(response?.grants) || !response.grants.every((row) => validGrant(row) && !row.revoked_at)) {
    throw new Error('Invalid grants response');
  }
  // The Worker orders equal dates by the grant ID. Stable sorting keeps that order.
  return [...response.grants].sort((a, b) => String(a.granted_at).localeCompare(String(b.granted_at)));
}

export function grantFor(rows, userId, kind) {
  return rows.find((row) => row.user.id === userId && row.kind === kind);
}

export function utcGrantDate(date) {
  if (!date) return 'Not recorded';
  const iso = date.includes('T') ? date : date.replace(' ', 'T');
  const parsed = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(parsed.valueOf()) ? 'Not recorded'
    : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(parsed);
}

const WRITE_REFUSAL = {
  step_up_required: 'Confirm it’s you again to change access.',
  totp_required: 'Sign in with your authenticator to change access.',
  factor_required: 'Sign in with your authenticator to change access.',
  grant_kind_invalid: 'Name the grant: operator or reviewer.',
  grant_reason_required: 'Say why, in up to 500 characters. The reason is kept with the grant.',
  grantee_not_hq_admin: 'Only an active HQ admin can be named an operator or a reviewer.',
};

/** The console's own sentence for a refused read. The Worker's words stay off the page. */
export function grantReadRefusal(error) {
  if (error?.status === 401) return 'Signed out';
  if (error?.status !== 403 && error?.status !== 423) return null;
  if (error?.data?.detail === 'HQ only') return 'HQ only';
  if (error?.data?.detail === 'Admin required') return 'Admin required';
  return 'Super admin required';
}

export function writeRefusal(error) {
  if (error?.code && WRITE_REFUSAL[error.code]) return WRITE_REFUSAL[error.code];
  if (error?.data?.detail === 'TOTP required') return WRITE_REFUSAL.totp_required;
  if (error?.status >= 400 && error.status < 500) return 'Access could not be changed.';
  return null;
}
