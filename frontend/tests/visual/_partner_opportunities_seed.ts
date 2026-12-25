/**
 * D10640 part 11 (#10640) — what `server.ts` seeds for `partner_opportunities_10640.spec.mjs`: one operating partner firm
 * per width and theme, because a scope is handed off once. Each firm has two colleagues and three clients: a signed scope
 * nobody recorded an owner for, an engagement with a deliverable sent and an invoice not yet due, and an open need it has
 * not bid on. The session is minted by the Worker's own `createJWT`. Every person, client and figure is made up.
 */
import { createJWT } from '../../../cloudflare-worker/src/auth.ts';

const VIEWS = ['1440-light', '1440-dark', '390-light', '390-dark'];
/** `firm-*`: the same firm again for `partner_firm_functions_10640.spec.mjs`, whose main account HQ chooses. */
const TAGS = [...VIEWS, ...VIEWS.map((v) => `firm-${v}`)];

export async function seedPartnerOpportunities(db: any, env: any) {
  const firms: Record<string, unknown> = {};
  for (const [i, tag] of TAGS.entries()) {
    const at = 106400 + i * 10, P = at, email = `partner-${tag}@example.invalid`;
    const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
    run("INSERT INTO partners (id, uid, name, email, status) VALUES (?, ?, 'Kestrel Made-up Partners', ?, 'active')", P, `po-p-${i}`, `firm-${tag}@example.invalid`);
    for (const [n, name] of ['Priya Made-up', 'Tomas Made-up'].entries()) run("INSERT INTO users (id, uid, role, name, email, is_active, partner_id, kyc_status, created_at) VALUES (?, ?, 'partner', ?, ?, 1, ?, 'approved', '2026-09-01 09:00:00')", at + n, `po-u-${at + n}`, name, n ? `colleague-${tag}@example.invalid` : email, P);
    for (const id of [at, at + 1]) run("INSERT INTO onboarding_progress (user_id, flow, step, total_steps, completed_at) VALUES (?, 'partner', 3, 3, '2026-09-01 09:00:00')", id);
    for (const [n, name] of ['Larchmont Made-up', 'Ostrander Made-up', `Quillon ${tag}`].entries()) {
      const id = at + n;
      run('INSERT INTO founders (id, name, email) VALUES (?, ?, ?)', id, name, `client-${id}@example.invalid`);
      run("INSERT INTO projects (id, uid, name, founder_id, stage) VALUES (?, ?, ?, ?, 'seed')", id, `po-pr-${id}`, name, id);
      run('INSERT INTO founder_needs (id, uid, project_id, founder_id, category, title, description, budget_max, status) VALUES (?, ?, ?, ?, ?, ?, ?, 9000, ?)', id, `po-n-${id}`, id, id, 'gtm', ['Go-to-market sprint', 'Sales ops reset', 'Hiring plan'][n], 'Made-up need', n === 2 ? 'open' : 'filled');
      if (n === 2) continue;
      run("INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables, status, decided_at, created_at) VALUES (?, ?, ?, ?, 12000, ?, 'accepted', '2026-10-15T10:00:00Z', '2026-10-05T10:00:00Z')", id, `po-q-${id}`, id, P, 'Market map\nPilot playbook\nPipeline review, 6 weekly sessions');
      run('INSERT INTO engagements (id, uid, need_id, quote_id, partner_id, founder_id, project_id, price, status) VALUES (?, ?, ?, ?, ?, ?, ?, 12000, ?)', id, `po-e-${id}`, id, id, P, id, id, n ? 'in_progress' : 'accepted');
    }
    run("INSERT INTO engagement_deliverables (id, uid, engagement_id, title, version, sent_at) VALUES (?, ?, ?, 'Forecast model', 'v2', '2026-10-12')", at, `po-d-${at}`, at + 1);
    run("INSERT INTO engagement_invoices (uid, invoice_number, engagement_id, total_cents, issued_at, due_at) VALUES (?, ?, ?, 900000, '2026-10-12T10:00:00Z', '2026-11-12')", `po-i-${at}`, `PO-${at}`, at + 1);
    const mate = `colleague-${tag}@example.invalid`;
    firms[tag] = { firm: P, colleague: { token: await createJWT(env, at + 1, mate, 'partner'), user: { id: at + 1, role: 'partner', name: 'Tomas Made-up', email: mate, partner_id: P, kyc_status: 'approved' } }, token: await createJWT(env, at, email, 'partner'), user: { id: at, role: 'partner', name: 'Priya Made-up', email, partner_id: P, kyc_status: 'approved' }, signed: at, sent: at + 1, lead: at + 2, engagement: `po-e-${at}`, deliverable: at };
  }
  return firms;
}
