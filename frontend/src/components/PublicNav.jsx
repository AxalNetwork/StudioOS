import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Menu, X, ChevronDown, FileText, Network, CalendarDays, Users, Briefcase,
} from 'lucide-react';
import AxalLogo from './AxalLogo';
import {
  DOOR_LINKS, MENU_LINKS, NETWORK_LINKS, PRICING_LINK, SITE_ACTIONS,
} from '../lib/siteLinks';
import { useAuth } from '../hooks/useAuthSync';
import './site/site.css';

/**
 * The public header and phone menu, to board HP-03 (D7005, #7005; first built
 * from the owner's website canvas, D674).
 *
 * Fixed rather than sticky, and 64px tall: the twenty-odd public pages that
 * render it pad their tops by `pt-16` to clear it, so it must not grow.
 * At 1060px and below the links fold into the menu button. The bar's type is
 * set in rem capped by the screen's width, and the button drops its arrow on a
 * narrow screen or with enlarged text, so the bar stays on one line at 320px.
 */
const NET_ICONS = {
  overview: Network,
  articles: FileText,
  directory: Users,
  events: CalendarDays,
  circles: Users,
  jobs: Briefcase,
};

/**
 * D10177 (#10177, the owner's answer A): the header's one primary button. A signed-in visitor reads
 * "Open workspace →" where a signed-out one reads "Create account →".
 * D7005 (#7005): "Sign in" is drawn only beside "Create account →". `/login` ends the session of whoever opens it
 * (`AuthScreen` in App.jsx), so a member must never be offered it; the phone menu gives them the LP workspace by name.
 * While the account is still being read with no remembered user (a probe after a sign-in link, or a
 * re-check), the header shows neither, so a member never sees "Create account →" flash before their own.
 */
export function primaryAction({ user, loading, oauthBootstrapping } = {}) {
  if (user) return { to: SITE_ACTIONS.workspace, label: 'Open workspace →' };
  if (loading || oauthBootstrapping) return null;
  return { to: SITE_ACTIONS.apply, label: 'Create account →' };
}

/**
 * The skip link's move: focus (and so the next Tab) goes to the page's `<main>`.
 * Every page that renders this header has one `<main>`, whatever its id, so the
 * link finds it by element and falls back to its own `#main` when there is none.
 */
export function skipToMain(event, doc = document) {
  const main = doc.querySelector('main');
  if (!main) return;
  event.preventDefault();
  if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
  main.focus({ preventScroll: true });
  main.scrollIntoView?.({ block: 'start' });
}

/** One row of the phone menu: the current page says so in words as well as in colour. */
function MenuLink({ link, current }) {
  return (
    <Link to={link.to} aria-current={current}>
      {link.label}
      {current && <span className="ax-mobilemenu-now" aria-hidden="true">Current page</span>}
    </Link>
  );
}

export default function PublicNav() {
  const { pathname } = useLocation();
  const action = primaryAction(useAuth() || {});
  const signedOut = action?.to === SITE_ACTIONS.apply;
  const [menuOpen, setMenuOpen] = useState(false);
  const [netOpen, setNetOpen] = useState(false);
  const menuTriggerRef = useRef(null);
  const netRef = useRef(null);
  const netTriggerRef = useRef(null);

  // A route change closes both menus.
  useEffect(() => { setMenuOpen(false); setNetOpen(false); }, [pathname]);

  // D8839: Escape leaves the mobile menu and returns keyboard focus to its trigger.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      setMenuOpen(false);
      menuTriggerRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  // The Network menu closes on Escape or a click outside it.
  useEffect(() => {
    if (!netOpen) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      const focusInside = netRef.current?.contains(document.activeElement);
      setNetOpen(false);
      if (focusInside) netTriggerRef.current?.focus();
    };
    const onDown = (e) => { if (netRef.current && !netRef.current.contains(e.target)) setNetOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [netOpen]);

  const current = (to) => (pathname === to || pathname.startsWith(`${to}/`) ? 'page' : undefined);
  const inNetwork = NETWORK_LINKS.some((l) => current(l.to));

  return (
    <header className="ax-site-chrome ax-navbar">
      <a href="#main" className="ax-skip" onClick={(e) => skipToMain(e)}>Skip to main content</a>
      <div className="ax-wrap ax-navbar-row">
        <Link to="/" aria-label="Axal VC home" className="ax-navbar-logo">
          <AxalLogo size="site" onLight />
        </Link>

        <nav className="ax-navlinks" aria-label="Main">
          {DOOR_LINKS.map((l) => (
            <Link key={l.to} to={l.to} className="ax-navlink" aria-current={current(l.to)}>{l.label}</Link>
          ))}
          <div className="ax-netmenu-wrap" ref={netRef}>
            <button
              ref={netTriggerRef}
              type="button"
              className="ax-navlink"
              aria-expanded={netOpen}
              aria-haspopup="true"
              aria-current={inNetwork ? 'page' : undefined}
              onClick={() => setNetOpen((v) => !v)}
            >
              Network <ChevronDown size={14} aria-hidden="true" />
            </button>
            {netOpen && (
              <div className="ax-netmenu">
                {NETWORK_LINKS.map((l) => {
                  const Icon = NET_ICONS[l.icon] || Network;
                  return (
                    <Link key={l.to} to={l.to} onClick={() => setNetOpen(false)}>
                      <span className="ax-netmenu-icon"><Icon size={17} aria-hidden="true" /></span>
                      <span>
                        <span className="ax-netmenu-t">{l.label}</span>
                        <span className="ax-netmenu-b" style={{ display: 'block' }}>{l.blurb}</span>
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
          <Link to={PRICING_LINK.to} className="ax-navlink" aria-current={current(PRICING_LINK.to)}>{PRICING_LINK.label}</Link>
        </nav>

        <div className="ax-nav-actions">
          {signedOut && <Link to={SITE_ACTIONS.signIn} className="ax-signin">Sign in</Link>}
          {action && (
            <Link to={action.to} className="ax-btn ax-btn-primary ax-nav-cta">
              <span>{action.label.replace(/ →$/, '')}<span className="ax-nav-cta-arrow">{' →'}</span></span>
            </Link>
          )}
          <button
            type="button"
            className="ax-burger"
            ref={menuTriggerRef}
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? 'ax-menu' : undefined}
          >
            {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {menuOpen && (
        <nav id="ax-menu" className="ax-mobilemenu" aria-label="Menu">
          <div className="ax-wrap">
            {DOOR_LINKS.map((l) => <MenuLink key={l.to} link={l} current={current(l.to)} />)}
            <div className="ax-mobilemenu-h" id="ax-menu-network">Network</div>
            <div className="ax-mobilemenu-sub" role="group" aria-labelledby="ax-menu-network">
              {NETWORK_LINKS.map((l) => <MenuLink key={l.to} link={l} current={current(l.to)} />)}
            </div>
            {MENU_LINKS.map((l) => <MenuLink key={l.to} link={l} current={current(l.to)} />)}
            <div className="ax-mobilemenu-in">
              {signedOut && <Link to={SITE_ACTIONS.signIn} className="ax-btn ax-btn-quiet">Sign in</Link>}
              <Link to={SITE_ACTIONS.lpLogin} className="ax-mobilemenu-lp">{signedOut ? 'Already an LP? LP sign in' : SITE_ACTIONS.lpLabel}</Link>
            </div>
          </div>
        </nav>
      )}
    </header>
  );
}
