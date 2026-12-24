import React from 'react';
import { Link } from 'react-router-dom';
import { openCookiePreferences } from '../lib/cookieConsent';
import { OWNERSHIP_NOTICE } from '../lib/legalNotice';
import { builtRelease, releaseBadge, releaseTitle } from '../lib/release';
import {
  DOOR_LINKS, NETWORK_LINKS, PRODUCT_LINKS, FIRM_LINKS, LEGAL_FOOTER_LINKS, SOCIAL_LINKS,
} from '../lib/siteLinks';
import AxalLogo from './AxalLogo';
import BrandIcon from '../ui/BrandIcon.jsx';
import './site/site.css';

/**
 * The public footer, to board HP-06 (D7005, #7005; first built from the owner's
 * website canvas, D674).
 *
 * Four columns (For, Network, Product, Firm), the social row, the legal row,
 * the ownership line with the release beside it, and the disclosure. Every list
 * comes from `lib/siteLinks.js`, the same lists the header reads. The ownership
 * line is `OWNERSHIP_NOTICE`, shared with the onboarding footer.
 */
const COLUMNS = [
  { title: 'For', links: DOOR_LINKS },
  { title: 'Network', links: NETWORK_LINKS },
  { title: 'Product', links: PRODUCT_LINKS },
  { title: 'Firm', links: FIRM_LINKS },
];

export default function PublicFooter() {
  const release = releaseBadge(builtRelease());
  return (
    <footer className="ax-site-chrome ax-footer">
      <div className="ax-footer-glow" aria-hidden="true" />
      <div className="ax-footer-rule" aria-hidden="true" />
      <div className="ax-wrap ax-footer-body">
        <div className="ax-foot-grid">
          <div className="ax-foot-brand">
            <Link to="/" aria-label="Axal VC home" className="ax-foot-home"><AxalLogo size="site" onDark /></Link>
            <p className="ax-foot-tag">Axal VC is a venture firm. It built StudioOS, where founders turn customer interviews into a pitch and keep the quotes behind it.</p>
            <ul className="ax-socials" aria-label="Axal VC on social media">
              {SOCIAL_LINKS.map(({ key, label, href }) => (
                <li key={key}>
                  <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label} style={key === 'linkedin' ? { minWidth: 44, minHeight: 44 } : undefined}>
                    {/* D687: the one copy of each mark, monochrome as the canvas draws the footer. */}
                    <BrandIcon provider={key} size={18} variant="bare" tone={key === 'linkedin' ? 'blue' : 'current'} />
                  </a>
                </li>
              ))}
            </ul>
          </div>
          {COLUMNS.map(({ title, links }) => (
            <nav key={title} aria-label={title}>
              <h2>{title}</h2>
              <ul className="ax-foot-list">
                {links.map((l) => <li key={l.to}><Link to={l.to}>{l.label}</Link></li>)}
              </ul>
            </nav>
          ))}
        </div>

        <div className="ax-foot-legal-copy">
          <div className="ax-foot-legal">
            {LEGAL_FOOTER_LINKS.map((l) => (l.action === 'cookies'
              ? <button key={l.label} type="button" onClick={openCookiePreferences}>{l.label}</button>
              : <Link key={l.to} to={l.to}>{l.label}</Link>))}
          </div>
          <div className="ax-foot-own">
            <p className="ax-foot-small">{OWNERSHIP_NOTICE}</p>
            {release && <span className="ax-foot-release" data-testid="release-tag" title={releaseTitle(release)}>{release.label}</span>}
          </div>
          <p className="ax-foot-small">
            <strong>Disclosure:</strong> Investment in startups involves a high degree of risk and may result in the loss of your entire investment. Nothing on this site is an offer to sell securities — see <Link to="/risk-disclosures">Risk Disclosures</Link>.
          </p>
        </div>
      </div>
    </footer>
  );
}
