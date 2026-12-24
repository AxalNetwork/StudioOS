/**
 * D6712 (#6712): the sidebar's "Formation" row, for an account that is a live member of a formation partner firm.
 *
 * The membership is not a role, so the row follows the member's own `GET /api/partner/formation/firm`. Only a partner
 * account asks, once per account; no membership, the workspace switched off, and a read that fails all draw no row.
 */
import { useEffect, useState } from 'react';
import { Landmark } from 'lucide-react';

// `label` first, as DILIGENCE_ROW: `scripts/build-profile-routing.mjs` reads `{ to: '…'` lines as static rows.
export const FORMATION_ROW = Object.freeze({ label: 'Formation', to: '/partner/formation', icon: Landmark, match: ['/partner/formation'] });

// Loaded only for a partner account: every signed-in page draws the sidebar, and few of them need this client.
// The read is not chained onto the import: Vite counts a `.then` there as part of loading the chunk, so a refused read,
// which is every partner's answer while the workspace is off, was reported as a page that failed to load.
const readFirm = async () => {
  const client = await import('../../../lib/api/partnerFormation');
  return client.partnerFormationApi.firm();
};
const answered = new Map();
export const holdsPartner = (user) => String(user?.role || '').toLowerCase() === 'partner' || (Array.isArray(user?.licences) && user.licences.includes('partner'));

/** The row after Offers, or last in the first group; never twice. */
export function withFormationRow(groups, member) {
  if (member !== true || !Array.isArray(groups) || !groups.length) return groups;
  if (groups.some((g) => (g.items || []).some((it) => it.to === FORMATION_ROW.to))) return groups;
  const found = groups.findIndex((g) => (g.items || []).some((it) => it.to === '/offers'));
  const gi = found >= 0 ? found : 0;
  return groups.map((g, i) => {
    if (i !== gi) return g;
    const items = [...(g.items || [])];
    const at = items.findIndex((it) => it.to === '/offers');
    items.splice(at >= 0 ? at + 1 : items.length, 0, FORMATION_ROW);
    return { ...g, items };
  });
}

export function useFormationRow(groups, user, load = readFirm) {
  const id = user?.id ?? null;
  const asks = id != null && holdsPartner(user);
  const [answer, setAnswer] = useState({ id: null, yes: false });
  useEffect(() => {
    if (!asks) return undefined;
    if (answered.has(id)) { setAnswer({ id, yes: answered.get(id) }); return undefined; }
    let alive = true;
    Promise.resolve().then(load).then((r) => {
      const yes = Array.isArray(r?.firms) && r.firms.length > 0;
      answered.set(id, yes);
      if (alive) setAnswer({ id, yes });
    }).catch(() => {});
    return () => { alive = false; };
  }, [asks, id, load]);
  return withFormationRow(groups, asks && answer.id === id && answer.yes);
}
