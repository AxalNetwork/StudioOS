/**
 * D10654 part 3 (#10654): what `server.ts` seeds for `service_comparisons_10654.spec.mjs`: for each width and theme its own
 * partner firm of two people, a founder client, and an engagement between them. It is accepted after the run approves a
 * price, because an earlier acceptance is refused, and at another amount, so the two are told apart. The comparisons themselves are
 * made through the screens and the real routes. Every person, firm and figure is made up.
 */
import { createJWT } from '../../../cloudflare-worker/src/auth.ts';

export async function seedServiceComparisons(db: any, env: any) {
  const out: any[] = [];
  let n = 0;
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    n += 1;
    const base = 1065400 + n * 10, firm = base, founder = base + 5, project = base + 6;
    db.prepare("INSERT INTO partners (id, name, email) VALUES (?, ?, ?)").run(firm, `Sample Firm ${n}`, `sample-firm-${n}@example.invalid`);
    db.prepare("INSERT INTO founders (id, name, email) VALUES (?, ?, ?)").run(founder, `Sample Client ${n}`, `sample-client-${n}@example.invalid`);
    db.prepare("INSERT INTO projects (id, uid, name, founder_id, stage, created_at) VALUES (?, ?, ?, ?, 'seed', '2026-09-01 09:00:00')").run(project, `sc-venture-${n}`, `Sample Venture ${n}`, founder);
    db.prepare(`INSERT INTO engagements (id, uid, need_id, quote_id, partner_id, founder_id, project_id, price, status, created_at)
      VALUES (?, ?, 1, ?, ?, ?, ?, 5400, 'accepted', datetime('now', '+1 hour'))`).run(base + 7, `sc-engagement-${n}`, base + 8, firm, founder, project);
    const account = async (id: number, name: string) => {
      const email = `sc-${id}@example.invalid`;
      db.prepare("INSERT INTO users (id, uid, role, name, email, is_active, partner_id, subscription_tier, created_at) VALUES (?, ?, 'partner', ?, ?, 1, ?, 'studio', '2026-09-01 09:00:00')").run(id, `sc-user-${id}`, name, email, firm);
      db.prepare("INSERT INTO onboarding_progress (user_id, flow, step, total_steps, completed_at) VALUES (?, 'partner', 3, 3, '2026-09-01 09:00:00')").run(id);
      return { token: await createJWT(env, id, email, 'partner'), user: { id, role: 'partner', name, email, partner_id: firm } };
    };
    out.push({ width, theme, client: `Sample Client ${n}`, seller: await account(base + 1, 'Sample Seller'), approver: await account(base + 2, 'Sample Approver') });
  }
  return out;
}
