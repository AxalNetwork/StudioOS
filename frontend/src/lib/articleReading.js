/**
 * D7012 (#7012): what the public Articles pages decide, apart from drawing it: the essay the list features and that
 * Latest never repeats, the sectors that have an article, and the one "Next" link an essay ends in (boards WS-04, WS-05).
 */

/** The featured essay, and the rest without it, so no article is drawn in both. */
export function splitFeatured(featured, items) {
  const pick = featured?.id != null ? featured : null;
  return { featured: pick, latest: pick ? (items || []).filter((a) => a.id !== pick.id) : (items || []) };
}

/** Whether a sector's pill leads to an article. A count nobody could read is not a zero, so that sector stays. */
export function sectorHasArticle(sectors, key) {
  if (!key) return true;
  return (sectors || []).find((s) => s?.key === key)?.published !== 0;
}

export const NEXT_FALLBACK = Object.freeze({ label: 'See what Axal VC looks for →', to: '/about' });
const NEXT = [
  { label: 'Review StudioOS security practices →', to: '/trust', tags: ['cybersecurity', 'zero trust', 'security', 'privacy', 'compliance'] },
  { label: 'For operating partners →', to: '/for-service-partners', tags: ['partnerships', 'partnership', 'global partnerships', 'operating partners', 'service partners'] },
  { label: 'See how founders use StudioOS →', to: '/for-founders', tags: ['ai', 'portfolio support', 'venture support', 'founders', 'startups', 'company formation', 'spin outs'] },
];
const plain = (t) => String(t ?? '').trim().toLowerCase().replace(/^#/, '').replace(/[-_\s]+/g, ' ');

/** The one Next link: the essay's first tag that has a destination, else what Axal VC looks for (owner, 2026-12-13). */
export function nextLinkFor(tags) {
  for (const t of Array.isArray(tags) ? tags : []) {
    const hit = NEXT.find((n) => n.tags.includes(plain(t)));
    if (hit) return { label: hit.label, to: hit.to };
  }
  return NEXT_FALLBACK;
}

/** The author's other essays: never this one, two at most. */
export const moreFromAuthor = (items, slug) => (items || []).filter((a) => a.slug !== slug).slice(0, 2);
