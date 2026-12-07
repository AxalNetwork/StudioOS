/**
 * D8682 (#8682): what the signed-in narrow header and its menus say, for every
 * role but the founder below 1024px (the founder keeps the phone band, D699).
 * Pure, so the six roles are tested without a browser.
 *
 * The row has four jobs, one place each (AMN00): workspace (☰), shell
 * shortcuts (⋯), notifications (the bell) and account (initials). The name,
 * email, role and release tag live in the account menu.
 */
import { resolveHeldLicences } from '../../lib/activeRole.js';
import { releaseBadge, releaseTitle } from '../../lib/release.js';
import { EMAIL_ROLES } from '../../lib/paletteIndex.js';

const ROLE_WORD = {
  admin: 'Admin', founder: 'Founder', partner: 'Operating partner', investor: 'Investor',
  advisor: 'Advisor', exploring: 'Exploring',
};

/** The account menu's rows: main's `UserDropdown` rows, in its order, by held licence (D4473). */
export function accountMenuRows(user, pathname = '') {
  const held = resolveHeldLicences({ user });
  const investor = held.includes('investor');
  const staff = user?.role === 'admin';
  const rows = [];
  if (held.includes('founder')) rows.push({ label: 'Your profile', to: '/profile' });
  rows.push({ label: 'Account', to: '/account' }, { label: 'Usage', to: '/account/usage' },
    { label: 'Connectors', to: '/account/connectors' }, { label: 'Trust Center', to: '/trust/me' },
    { label: investor ? 'Companies' : 'Portfolio', to: '/account/portfolio' });
  if (investor) rows.push({ label: 'Portfolio', to: '/portfolio' });
  if (!staff) rows.push({ label: 'Licences', to: '/account/licences' });
  rows.push({ label: 'Billing', to: '/account/billing' });
  // Perks is the menu's one role-conditional row (App.jsx's UserDropdown says why).
  if (staff || held.some((l) => l === 'founder' || l === 'partner')) rows.push({ label: 'Perks', to: '/perks' });
  rows.push(
    { label: 'Calendar', to: '/calendar', current: /^\/calendar(\/|$)/.test(pathname) },
    { label: 'Events', to: '/my/events', current: /^\/my\/events(\/|$)/.test(pathname) },
    { label: 'Learning', to: '/learning' }, { label: 'Help Center', to: '/help' }, { label: 'Pricing', to: '/pricing' },
  );
  return rows;
}

/** The account trigger's accessible name: the full name, so initials are never the only label (AMN80). */
export function accountLabel(user, { loading = false, actingAs = null } = {}) {
  if (loading || !user) return 'Account menu, loading';
  if (actingAs) return `Account menu, acting as ${actingAs}`;
  return `Account menu, ${user.name || user.email || 'your account'}`;
}

/** The line under the name in the account menu: the role, and the branch when the deployment is one. */
export function roleLine(user, { superAdmin = false, branch = null } = {}) {
  const role = superAdmin ? 'Super Admin' : (ROLE_WORD[user?.role] || 'Member');
  if (!branch) return role;
  const where = [branch.name || branch.code, ...(branch.territories || [])].filter(Boolean).join(' · ');
  const status = branch.status && branch.status !== 'active' ? ` · ${String(branch.status).toUpperCase()}` : '';
  return `${role} · ${where} · BRANCH${status}`;
}

/**
 * The bell's accessible name. `count` is null when the unread count could not
 * be read: that is not "no unread" (AMN60).
 */
export function bellLabel(count) {
  if (count == null) return 'Notifications, unread count unavailable';
  if (count > 99) return 'Notifications, more than 99 unread';
  return count > 0 ? `Notifications, ${count} unread` : 'Notifications';
}

const SHORTCUTS = {
  email: { key: 'email', label: 'Email', line: 'Your Axal inbox', to: '/email' },
  wellness: { key: 'wellness', label: 'Wellness', line: 'Today’s check-in', to: '/wellbeing?period=today' },
  refer: { key: 'refer', label: 'Refer & Earn', line: 'Invite a founder or investor', to: '/referrals' },
};

/**
 * Q1 A (owner, 2026-12-04): the header's secondary doors in one named menu.
 * The same roles as the desktop row: Email for the roles `/email` admits,
 * Wellness for founder and admin, Refer & Earn for everyone.
 */
export function shortcutsFor(activeRole) {
  const list = [];
  if (EMAIL_ROLES.includes(activeRole)) list.push(SHORTCUTS.email);
  if (activeRole === 'founder' || activeRole === 'admin') list.push(SHORTCUTS.wellness);
  list.push(SHORTCUTS.refer);
  return list;
}

export const shortcutsLabel = (items) => `Shortcuts: ${items.map((i) => i.label).join(', ')}`;

/**
 * Q2 A (owner, 2026-12-04): below 1024px the row shows the stage word only
 * ("alpha", "beta"); a stable release shows none. The full tag goes in the
 * account menu's footer.
 */
export function releaseWord(tag) {
  const badge = releaseBadge(tag);
  if (!badge || badge.stage === 'stable') return null;
  return { word: badge.stage, title: releaseTitle(badge), stage: badge.stage };
}

export function releaseFooter(tag) {
  const badge = releaseBadge(tag);
  return badge ? `Release ${badge.label}` : null;
}

/**
 * The line under the account menu's header that says whose settings these
 * are: viewing a role (Preview shell) or acting as a person (support session).
 * Viewing a role never acts as that role; acting as a person does (AMN43).
 */
export function contextLine({ previewing = null, actingAs = null, operator = null } = {}) {
  if (actingAs) {
    return {
      tone: 'acting',
      text: `Acting as ${actingAs}. Support session by ${operator || 'an operator'}. What you change here changes their account.`,
    };
  }
  if (previewing) {
    return {
      tone: 'preview',
      text: `Previewing the ${previewing} shell. You are signed in as yourself; nothing here acts as ${/^[aeiou]/i.test(previewing) ? 'an' : 'a'} ${previewing.toLowerCase()}. These are your own account settings.`,
    };
  }
  return null;
}
