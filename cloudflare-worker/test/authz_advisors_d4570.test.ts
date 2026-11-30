// #4570 slice 12 (S1 of #4554) — the `/api/advisors` and `/api/mentors` ledger routes, on the real Worker.
//
// From cloudflare-worker/test/README.md (moved by #6472): (#4570, D4570 part 12) asks the 12 unreviewed routes of
// the advisor router, which the Worker mounts twice (`/api/advisors` and `/api/mentors`, index.ts), through both
// mounts in the Worker's order (the profile-draft router first, then `advisors.ts` with its proof, deliverables and
// cohort sub-routers) on the full schema. Its first test fails if a route of either family is left `unreviewed`.
//
// Six groups, each refusal checked to change nothing (17 tables, the admin audit count, the route-written activity
// count, the mail sent) and to name nothing of the record:
//
//   * The public profile (`GET /:uid`): anyone, signed in or not, reads an active advisor's public profile. It never
//     carries the advisor's email, account or row id, an inactive session type, or a private or cohort booking
//     link. An inactive advisor and an unknown one are the same 404.
//   * The calendar (`GET /:uid/slots`): any signed-in account reads the bookable hours. The meeting link and the
//     notes are the advisor's, an admin's, and on a slot they hold a confirmed booking on, that founder's (#4715).
//     A blocked hour is listed to nobody.
//   * Booking links (`POST /booking-links/open`): a public or private link is its own key; a cohort link opens only
//     for a member of that cohort, and for anyone else is the unknown slug's 404. A refusal does not count an open.
//   * The forwarder (`POST /:uid/book`): it answers 404 for every caller and books nothing (D4570-p12: it cannot
//     reach `/slots/:id/book`, which the client calls directly).
//   * Proof consents (`/proof-consents/:token/*`, D4670): the token is the gate. A cancelled request's token is the
//     unknown token's 404. The claim shows the attester's address masked; a code goes only to the address the
//     advisor named; the advisor cannot answer their own claim even with a code; a wrong code spends only an
//     attempt, and a code answers once.
//   * Received deliverables (`/received/deliverables/:uid/*`): only the version's recipient, and only once it was
//     sent. The sender, an admin, a draft and anyone else get the same 404 and change nothing.
//   * Cohort guidance (`POST /me/cohort/:cycleId/guidance`, `PATCH /me/guidance/:uid`): an advisor writes to a
//     cohort only while assigned to it, and edits only guidance they wrote. A non-advisor (an admin included) gets
//     403; another advisor gets the unknown guidance's 404.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_advisors_d4570.test.ts
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import advisors from '../src/routes/advisors.ts';
import { mount as draftMount } from '../src/routes/advisors_profile_draft.ts';
import { attestationMailer } from '../src/services/advisorProofAttestation.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'advisors', 'fixture', 'only', 'signing', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_advisors_d4570.test.ts';
const MOUNTS = ['/api/advisors', '/api/mentors'];

// The parties. ANON is no session at all.
const ANON = null;
const FOUNDER = 2;        // in cohort 1; holds a confirmed booking on slot 430; the deliverable's recipient
const INVESTOR = 4, PARTNER = 5, OTHER_FOUNDER = 6;
const ADVISOR = 7;        // owns advisor 400 (adv-n), assigned to cohort 1, wrote guidance g-a, sent the deliverable
const PEER = 8;           // another advisor, assigned to the same cohort, with a profile of their own
const ADMIN = 9;
const LONE = 10;          // an advisor assigned to no cohort
const SUPER = 11;
const WHO: Record<string, string> = {
  null: 'no session', [FOUNDER]: 'the founder', [INVESTOR]: 'an investor', [PARTNER]: 'an Operating Partner',
  [OTHER_FOUNDER]: 'another founder', [ADVISOR]: 'the advisor', [PEER]: 'another advisor on the cohort',
  [ADMIN]: 'an admin', [LONE]: 'an unassigned advisor', [SUPER]: 'the Super Admin',
};
const SIGNED_IN = [FOUNDER, INVESTOR, PARTNER, OTHER_FOUNDER, ADVISOR, PEER, ADMIN, LONE, SUPER];
const EVERYONE: (number | null)[] = [ANON, ...SIGNED_IN];

// Markers a leak check can find. None is a real person, company, address or document.
const LEAKS = ['Wombat', 'wombat'];
const ADVISOR_EMAIL = 'wombat-adv@example.test';
const ATTESTER_EMAIL = 'wombat-attester@example.test';
const T_LIVE = 'tok-live-0001', T_CANCELLED = 'tok-cancel-0002', T_UNKNOWN = 'tok-none-0003';

const ROUTES = [
  'GET /api/advisors/:uid', 'GET /api/advisors/:uid/slots', 'POST /api/advisors/booking-links/open', 'POST /api/advisors/:uid/book',
  'GET /api/advisors/proof-consents/:token/claim', 'POST /api/advisors/proof-consents/:token/code', 'POST /api/advisors/proof-consents/:token/respond',
  'GET /api/advisors/received/deliverables/:uid/file', 'POST /api/advisors/received/deliverables/:uid/open', 'POST /api/advisors/received/deliverables/:uid/accept',
  'POST /api/advisors/me/cohort/:cycleId/guidance', 'PATCH /api/advisors/me/guidance/:uid',
];

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts, in its order: the profile-draft router before the advisor router, on both prefixes.
const app = new Hono<any>();
for (const m of draftMount) app.route(m.path, m.router);
for (const p of MOUNTS) app.route(p, advisors);
// As app.onError: a mapped refusal answers its own status; anything else is a 500, never a pass.
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
  return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error', why: String(err?.message) }, 500);
});
let realFetch: typeof fetch;
let realSend: typeof attestationMailer.send;
const outbound: string[] = [];
const mailed: { to: string; code: string }[] = [];
const sessions: Record<number, string> = {};
const jwt = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
const iso = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString(); // clock-ok: relative

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active, subscription_tier, subscription_status) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',102,NULL,1,'studio','active'),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1,'free','none'),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1,'free','none'),
    (${OTHER_FOUNDER},'u-of','Olu Other','olu@example.test','founder',103,NULL,1,'studio','active'),
    (${ADVISOR},'u-a','Ada Advisor','${ADVISOR_EMAIL}','advisor',NULL,NULL,1,'free','none'),
    (${PEER},'u-p','Pia Peer','pia@example.test','advisor',NULL,NULL,1,'free','none'),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1,'free','none'),
    (${LONE},'u-l','Lou Lone','lou@example.test','advisor',NULL,NULL,1,'free','none'),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1,'free','none');
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO advisors (id, uid, user_id, display_name, email, is_active) VALUES
    (400,'adv-n',${ADVISOR},'Ada Practice','${ADVISOR_EMAIL}',1),
    (401,'adv-p',${PEER},'Pia Practice','pia@example.test',1),
    (402,'adv-off',NULL,'Wombat Retired','wombat-gone@example.test',0);
  INSERT INTO advisor_session_types (id, uid, advisor_id, name, duration_minutes, is_free_intro, is_active) VALUES
    (410,'st-n',400,'Intro',60,1,1), (411,'st-x',400,'Wombat hidden type',60,1,0), (412,'st-off',402,'Retired intro',60,1,1);
  INSERT INTO advisor_booking_links (id, uid, advisor_id, slug, session_type_id, audience, cohort_ref, is_active, opens_count) VALUES
    (420,'bl-p',400,'ada-public',410,'public',NULL,1,0), (421,'bl-q',400,'wombat-private',410,'private',NULL,1,0),
    (422,'bl-c',400,'wombat-cohort',410,'cohort','1',1,0), (423,'bl-off',402,'retired-public',412,'public',NULL,1,0);
  INSERT INTO advisor_office_hour_slots (id, uid, advisor_id, starts_at, ends_at, capacity, meeting_url, notes, is_cancelled, blocked_reason) VALUES
    (430,'sl-1',400,'${iso(48)}','${iso(49)}',2,'https://meet.example.test/wombat-room','Wombat note',0,NULL),
    (431,'sl-2',400,'${iso(72)}','${iso(73)}',2,'https://meet.example.test/wombat-other','Wombat other note',0,NULL),
    (432,'sl-3',400,'${iso(96)}','${iso(97)}',1,'https://meet.example.test/wombat-blocked','Wombat blocked note',0,'Wombat private reason');
  INSERT INTO advisor_bookings (id, uid, slot_id, advisor_id, founder_user_id, status) VALUES (435,'bk-1',430,400,${FOUNDER},'confirmed');
  INSERT INTO cohort_cycles (id, year, month, start_at, end_at, status) VALUES (1,2026,11,'${iso(-200)}','${iso(400)}','active'), (2,2026,12,'${iso(300)}','${iso(900)}','upcoming');
  INSERT INTO company_week_status (user_id, cohort_cycle_id, week_number, status) VALUES (${FOUNDER},1,1,'pending');
  INSERT INTO advisor_cohort_assignments (uid, advisor_user_id, cohort_cycle_id, assigned_at, is_active) VALUES
    ('asg-a',${ADVISOR},1,'${iso(-100)}',1), ('asg-p',${PEER},1,'${iso(-100)}',1);
  INSERT INTO cohort_guidance (uid, cohort_cycle_id, advisor_user_id, body, posted_at, created_at, updated_at, title, is_draft, version) VALUES
    ('g-a',1,${ADVISOR},'Wombat guidance body','${iso(-10)}','${iso(-10)}','${iso(-10)}','Wombat title',0,1);
  INSERT INTO advisor_proof_items (id, uid, advisor_id, kind, title, detail) VALUES (440,'pi-1',400,'engagement','Wombat claim','Wombat work');
  INSERT INTO advisor_proof_consents (id, uid, proof_item_id, attester_name, attester_email, requested_at, requested_by, request_token, consent_given, created_at, updated_at) VALUES
    (450,'pc-1',440,'Wombat Attester','${ATTESTER_EMAIL}','${iso(-5)}',${ADVISOR},'${T_LIVE}',0,'${iso(-5)}','${iso(-5)}'),
    (451,'pc-2',440,'Wombat Cancelled','wombat-cancel@example.test','${iso(-5)}',${ADVISOR},'${T_CANCELLED}',0,'${iso(-5)}','${iso(-5)}');
  INSERT INTO advisor_proof_consent_cancellations (consent_id, cancelled_by, cancelled_at) VALUES (451, ${ADVISOR}, '${iso(-1)}');
  INSERT INTO advisor_engagements (id, uid, advisor_id, founder_user_id, client_name) VALUES (460,'en-1',400,${FOUNDER},'Wombat client');
  INSERT INTO advisor_deliverables (id, uid, advisor_id, engagement_id, client_name, title) VALUES (470,'dl-1',400,460,'Wombat client','Wombat deck');
  INSERT INTO advisor_deliverable_versions (id, uid, deliverable_id, version, sent_at, recipient_user_id, file_key, file_name, file_type) VALUES
    (480,'dv-sent',470,1,'${iso(-3)}',${FOUNDER},'dl/sent','deck.pdf','application/pdf'),
    (481,'dv-draft',470,2,NULL,${FOUNDER},'dl/draft','draft.pdf','application/pdf');`);
  const objects = new Map<string, Uint8Array>([
    ['dl/sent', new TextEncoder().encode('%PDF-1.4 Wombat sent deck')], ['dl/draft', new TextEncoder().encode('%PDF-1.4 Wombat draft deck')],
  ]);
  const FILES = {
    async put(key: string, body: unknown) { objects.set(key, body instanceof Uint8Array ? body : new TextEncoder().encode(String(body))); return { key }; },
    async get(key: string) { const b = objects.get(key); return b ? { body: b, arrayBuffer: async () => b.slice().buffer, httpMetadata: {}, customMetadata: {} } : null; },
    async head(key: string) { return objects.has(key) ? { key, size: objects.get(key)!.length } : null; },
    async delete(key: string | string[]) { for (const k of [key].flat()) objects.delete(k); },
    async list() { return { objects: [], truncated: false }; },
  };
  const env: any = {
    DB: d1Over(db), FILES, JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test',
  };
  async function call(who: number | null, method: string, path: string, body?: unknown) {
    const read = method === 'GET';
    const res = await app.fetch(new Request(`https://unit.test${path}`, {
      method,
      headers: { ...(who ? { authorization: `Bearer ${sessions[who]}` } : {}), ...(read ? {} : { 'content-type': 'application/json' }) },
      body: read ? undefined : JSON.stringify(body ?? {}),
    // A fresh limiter per request: this suite is about gates, and the limiter would otherwise answer 429 first.
    }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
  const TABLES = ['users', 'advisors', 'advisor_session_types', 'advisor_booking_links', 'advisor_office_hour_slots', 'advisor_bookings',
    'advisor_proof_items', 'advisor_proof_consents', 'advisor_proof_consent_codes', 'advisor_proof_consent_events',
    'advisor_engagements', 'advisor_deliverables', 'advisor_deliverable_versions', 'cohort_guidance', 'cohort_guidance_versions',
    'advisor_cohort_assignments', 'notifications_inbox'];
  /** Everything a refused route could have changed. */
  const snapshot = () => JSON.stringify([
    ...TABLES.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    // The app-wide request log writes its own `http_*` row for every request, refused or not: not the route's write.
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
    mailed.length,
  ]);
  return { db, env, call, snapshot, objects };
}

const named = (r: { text: string }) => LEAKS.filter((l) => r.text.includes(l));

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return Response.json({ error: 'not a fixture path' }, { status: 404 });
  }) as typeof fetch;
  realSend = attestationMailer.send;
  attestationMailer.send = async (_env: any, to: string, _name: string, code: string) => { mailed.push({ to, code }); return true; };
  for (const id of SIGNED_IN) sessions[id] = await jwt({ user_id: id });
});
after(() => {
  if (realFetch) globalThis.fetch = realFetch;
  if (realSend) attestationMailer.send = realSend;
  removeMigratedDatabases();
});

test('#4570 slice 12: the suite covers every /api/advisors and /api/mentors route the ledger left unreviewed, and each is verified by it', () => {
  for (const family of ['advisors', 'mentors']) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    const covered = ROUTES.map((r) => r.replace('/api/advisors', `/api/${family}`)).sort();
    assert.deepEqual(mine, covered, family);
    for (const key of covered) assert.equal(ledger[key].state, 'verified', key);
    assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
      `no /api/${family} route is left unreviewed`);
  }
});

test('#4570 slice 12: the public profile reads to anyone, carries nothing private, and an inactive advisor is the unknown one\'s 404', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const p of MOUNTS) {
    for (const who of EVERYONE) {
      const r = await f.call(who, 'GET', `${p}/adv-n`);
      assert.equal(r.status, 200, `${p}: ${WHO[String(who)]} got ${r.status}`);
      assert.equal(r.json.uid, 'adv-n');
      for (const hidden of ['email', 'user_id', 'id']) assert.equal(hidden in r.json, false, `${p}: the profile carries ${hidden}`);
      assert.doesNotMatch(r.text, new RegExp(ADVISOR_EMAIL.replace('.', '\\.')));
      assert.deepEqual(r.json.session_types.map((t: any) => t.name), ['Intro'], `${p}: an inactive session type is listed`);
      assert.deepEqual(r.json.booking_links.map((l: any) => l.slug), ['ada-public'], `${p}: a private or cohort link is listed`);
      assert.deepEqual(named(r), [], `${p}: ${WHO[String(who)]} reads something private`);
      const off = await f.call(who, 'GET', `${p}/adv-off`);
      const gone = await f.call(who, 'GET', `${p}/no-such-advisor`);
      assert.equal(off.status, 404);
      assert.deepEqual([off.status, off.text], [gone.status, gone.text], `${p}: an inactive advisor can be told from an unknown one`);
    }
  }
  assert.equal(f.snapshot(), before);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 12: the calendar needs a session; the link and notes are the advisor\'s, an admin\'s and a booked founder\'s; a blocked hour is listed to nobody', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const p of MOUNTS) {
    const anon = await f.call(ANON, 'GET', `${p}/adv-n/slots`);
    assert.equal(anon.status, 401);
    assert.deepEqual(named(anon), []);
    for (const who of SIGNED_IN) {
      const r = await f.call(who, 'GET', `${p}/adv-n/slots`);
      assert.equal(r.status, 200, `${p}: ${WHO[who]} got ${r.status} ${r.text.slice(0, 120)}`);
      const byId = new Map<number, any>(r.json.items.map((s: any) => [s.id, s]));
      assert.deepEqual([...byId.keys()].sort(), [430, 431], `${p}: ${WHO[who]} is listed a blocked hour`);
      assert.doesNotMatch(r.text, /wombat-blocked|private reason/i, `${p}: the blocked hour's link or reason reached ${WHO[who]}`);
      const whole = who === ADVISOR || who === ADMIN || who === SUPER;
      for (const id of [430, 431]) {
        const sees = whole || (who === FOUNDER && id === 430);
        assert.equal('meeting_url' in byId.get(id), sees, `${p}: slot ${id}'s link and ${WHO[who]}`);
        assert.equal('notes' in byId.get(id), sees, `${p}: slot ${id}'s notes and ${WHO[who]}`);
      }
    }
    assert.equal((await f.call(FOUNDER, 'GET', `${p}/no-such-advisor/slots`)).status, 404);
  }
  assert.equal(f.snapshot(), before);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 12: a booking link is its own key, a cohort link opens only for its cohort, and a refusal counts no open', async () => {
  const f = fixture();
  const opens = (id: number) => Number((f.db.prepare('SELECT opens_count AS n FROM advisor_booking_links WHERE id = ?').get(id) as any).n);
  for (const p of MOUNTS) {
    // A public and a private link: the slug is what is shared, and each open is counted once.
    for (const [slug, id] of [['ada-public', 420], ['wombat-private', 421]] as const) {
      for (const who of EVERYONE) {
        const was = opens(id);
        const r = await f.call(who, 'POST', `${p}/booking-links/open`, { slug });
        assert.equal(r.status, 200, `${p} ${slug}: ${WHO[String(who)]} got ${r.status}`);
        assert.equal(r.json.link.slug, slug);
        for (const hidden of ['email', 'user_id', 'id']) assert.equal(hidden in r.json.advisor, false);
        assert.equal(opens(id), was + 1, `${p} ${slug}: one open is one count`);
      }
    }
    // A cohort link: only a member of its cohort; anyone else gets the unknown slug's 404 and no count.
    const unknown = await f.call(ANON, 'POST', `${p}/booking-links/open`, { slug: 'no-such-link' });
    assert.equal(unknown.status, 404);
    for (const who of EVERYONE) {
      const was = f.snapshot();
      const r = await f.call(who, 'POST', `${p}/booking-links/open`, { slug: 'wombat-cohort' });
      if (who === FOUNDER) {
        assert.equal(r.status, 200, `${p}: the cohort's founder got ${r.status}`);
        continue;
      }
      assert.deepEqual([r.status, r.text], [unknown.status, unknown.text], `${p}: ${WHO[String(who)]} can tell the cohort link exists`);
      assert.equal(f.snapshot(), was, `${p}: ${WHO[String(who)]}'s refused open changed a row`);
    }
    // An inactive advisor's link opens for nobody.
    for (const who of EVERYONE) {
      const was = f.snapshot();
      const r = await f.call(who, 'POST', `${p}/booking-links/open`, { slug: 'retired-public' });
      assert.deepEqual([r.status, r.text], [unknown.status, unknown.text]);
      assert.equal(f.snapshot(), was);
    }
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 12: the /:uid/book forwarder books nothing for anyone', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const p of MOUNTS) {
    for (const who of EVERYONE) {
      const r = await f.call(who, 'POST', `${p}/adv-n/book`, { slot_id: 431, session_type_id: 410 });
      assert.equal(r.status, 404, `${p}: ${WHO[String(who)]} got ${r.status} ${r.text.slice(0, 120)}`);
      assert.deepEqual(named(r), []);
    }
  }
  assert.equal(f.snapshot(), before, 'a forwarded booking was written');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 12: a proof link is its own gate; a cancelled one is the unknown one; the advisor cannot answer; a code answers once', async () => {
  const f = fixture();
  for (const p of MOUNTS) {
    // The claim: anyone with the link reads it, the address masked; a cancelled or unknown link is one 404.
    const gone = await f.call(ANON, 'GET', `${p}/proof-consents/${T_UNKNOWN}/claim`);
    assert.equal(gone.status, 404);
    for (const who of EVERYONE) {
      const r = await f.call(who, 'GET', `${p}/proof-consents/${T_LIVE}/claim`);
      assert.equal(r.status, 200, `${p}: ${WHO[String(who)]} got ${r.status}`);
      assert.doesNotMatch(r.text, new RegExp(ATTESTER_EMAIL.replace('.', '\\.')), 'the attester\'s address is shown in full');
      assert.doesNotMatch(r.text, new RegExp(T_LIVE), 'the link repeats its own token');
      const cancelled = await f.call(who, 'GET', `${p}/proof-consents/${T_CANCELLED}/claim`);
      assert.deepEqual([cancelled.status, cancelled.text], [gone.status, gone.text], `${p}: a cancelled request can be told from an unknown one`);
    }
    // A code: unknown and cancelled links send nothing and write nothing.
    for (const token of [T_UNKNOWN, T_CANCELLED]) {
      const was = f.snapshot();
      const r = await f.call(ANON, 'POST', `${p}/proof-consents/${token}/code`);
      assert.equal(r.status, 404);
      assert.equal(f.snapshot(), was);
    }
  }
  // The code goes only to the address the advisor named.
  const sent = await f.call(ANON, 'POST', `${MOUNTS[0]}/proof-consents/${T_LIVE}/code`);
  assert.equal(sent.status, 200, sent.text);
  assert.deepEqual(mailed.map((m) => m.to), [ATTESTER_EMAIL]);
  const code = mailed[mailed.length - 1].code;
  const answer = { code, consent_given: true, consent_text: 'I confirm this claim.' };
  const consent = () => f.db.prepare('SELECT consent_given, consent_given_at, withdrawn_at, request_token FROM advisor_proof_consents WHERE id = 450').get();
  // The advisor is refused even with the right code, and nothing is spent or recorded.
  for (const p of MOUNTS) {
    const was = f.snapshot();
    const self = await f.call(ADVISOR, 'POST', `${p}/proof-consents/${T_LIVE}/respond`, answer);
    assert.equal(self.status, 403, self.text);
    assert.equal(self.json?.error, 'requester_cannot_attest');
    assert.equal(f.snapshot(), was, 'the advisor\'s own answer changed a row');
  }
  // A wrong code spends one attempt and nothing else; an unknown or cancelled link answers nothing.
  const consentBefore = consent();
  const wrong = await f.call(ANON, 'POST', `${MOUNTS[1]}/proof-consents/${T_LIVE}/respond`, { ...answer, code: code === '000000' ? '111111' : '000000' });
  assert.equal(wrong.status, 401);
  assert.deepEqual(consent(), consentBefore, 'a wrong code recorded an answer');
  assert.equal(Number((f.db.prepare('SELECT attempts AS n FROM advisor_proof_consent_codes WHERE consent_id = 450').get() as any).n), 1);
  for (const token of [T_UNKNOWN, T_CANCELLED]) {
    const was = f.snapshot();
    const r = await f.call(ANON, 'POST', `${MOUNTS[0]}/proof-consents/${token}/respond`, answer);
    assert.equal(r.status, 404);
    assert.equal(f.snapshot(), was);
  }
  // The attester answers once with the right code; the same code then answers nothing.
  const ok = await f.call(ANON, 'POST', `${MOUNTS[0]}/proof-consents/${T_LIVE}/respond`, answer);
  assert.equal(ok.status, 200, ok.text);
  assert.equal((consent() as any).consent_given, 1);
  assert.doesNotMatch(ok.text, new RegExp(ATTESTER_EMAIL.replace('.', '\\.')));
  const after = f.snapshot();
  const again = await f.call(ANON, 'POST', `${MOUNTS[1]}/proof-consents/${T_LIVE}/respond`, { ...answer, consent_given: false });
  assert.equal(again.status, 401, 'a spent code answered again');
  assert.equal(f.snapshot(), after);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 12: a received deliverable answers only its recipient, and only once sent; everyone else changes nothing', async () => {
  const f = fixture();
  const before = f.snapshot();
  const OPS = [
    { route: 'file', method: 'GET', sub: '/file' }, { route: 'open', method: 'POST', sub: '/open' }, { route: 'accept', method: 'POST', sub: '/accept' },
  ];
  for (const p of MOUNTS) {
    for (const op of OPS) {
      assert.equal((await f.call(ANON, op.method, `${p}/received/deliverables/dv-sent${op.sub}`)).status, 401, `${op.route}: no session`);
      const unknown = await f.call(FOUNDER, op.method, `${p}/received/deliverables/dv-none${op.sub}`);
      assert.equal(unknown.status, 404);
      for (const who of SIGNED_IN.filter((w) => w !== FOUNDER)) {
        const r = await f.call(who, op.method, `${p}/received/deliverables/dv-sent${op.sub}`);
        assert.deepEqual([r.status, r.text], [unknown.status, unknown.text], `${p} ${op.route}: ${WHO[who]} can tell the version exists`);
        assert.deepEqual(named(r), []);
      }
      // A draft is not the recipient's yet: the same 404, for the recipient too.
      const draft = await f.call(FOUNDER, op.method, `${p}/received/deliverables/dv-draft${op.sub}`);
      assert.deepEqual([draft.status, draft.text], [unknown.status, unknown.text], `${p} ${op.route}: a draft reached its recipient`);
    }
  }
  assert.equal(f.snapshot(), before);
  // The recipient: the file, the receipt, then the sign-off, each stamped as theirs.
  const file = await f.call(FOUNDER, 'GET', `${MOUNTS[1]}/received/deliverables/dv-sent/file`);
  assert.equal(file.status, 200);
  assert.match(file.text, /Wombat sent deck/);
  assert.equal((await f.call(FOUNDER, 'POST', `${MOUNTS[0]}/received/deliverables/dv-sent/open`)).status, 200);
  assert.equal((await f.call(FOUNDER, 'POST', `${MOUNTS[1]}/received/deliverables/dv-sent/accept`)).status, 200);
  const v = f.db.prepare('SELECT opened_by_user_id, signed_off_by_user_id FROM advisor_deliverable_versions WHERE id = 480').get() as any;
  assert.deepEqual([v.opened_by_user_id, v.signed_off_by_user_id], [FOUNDER, FOUNDER]);
  assert.equal((f.db.prepare('SELECT opened_at FROM advisor_deliverable_versions WHERE id = 481').get() as any).opened_at, null);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 12: an advisor writes to a cohort only while assigned, and edits only their own guidance', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const p of MOUNTS) {
    // Create: no session 401; a non-advisor 403 (an admin included); an advisor not assigned to the cohort 403.
    assert.equal((await f.call(ANON, 'POST', `${p}/me/cohort/1/guidance`, { body: 'x' })).status, 401);
    for (const who of [FOUNDER, INVESTOR, PARTNER, OTHER_FOUNDER, ADMIN, SUPER, LONE]) {
      const r = await f.call(who, 'POST', `${p}/me/cohort/1/guidance`, { body: 'A note to the batch' });
      assert.equal(r.status, 403, `${p} create: ${WHO[who]} got ${r.status} ${r.text.slice(0, 120)}`);
      // The licence decides first: a non-advisor is refused as one, never by the assignment read.
      assert.equal(r.json?.detail, who === LONE ? 'You are not assigned to this cohort' : 'Only an advisor can open a cohort batch',
        `${p} create: ${WHO[who]} was refused by the wrong gate`);
      assert.deepEqual(named(r), []);
    }
    // An advisor assigned to cohort 1 is not assigned to cohort 2.
    assert.equal((await f.call(ADVISOR, 'POST', `${p}/me/cohort/2/guidance`, { body: 'Wrong cohort' })).status, 403);
    // Edit: no session 401; a non-advisor 403; another advisor, on the same cohort, the unknown guidance's 404.
    assert.equal((await f.call(ANON, 'PATCH', `${p}/me/guidance/g-a`, { body: 'y', version: 1 })).status, 401);
    for (const who of [FOUNDER, INVESTOR, PARTNER, OTHER_FOUNDER, ADMIN, SUPER]) {
      const r = await f.call(who, 'PATCH', `${p}/me/guidance/g-a`, { body: 'Changed', version: 1 });
      assert.equal(r.status, 403, `${p} edit: ${WHO[who]} got ${r.status}`);
      assert.deepEqual(named(r), []);
    }
    const unknown = await f.call(PEER, 'PATCH', `${p}/me/guidance/g-none`, { body: 'Changed', version: 1 });
    assert.equal(unknown.status, 404);
    for (const who of [PEER, LONE]) {
      const r = await f.call(who, 'PATCH', `${p}/me/guidance/g-a`, { body: 'Changed', version: 1 });
      assert.deepEqual([r.status, r.text], [unknown.status, unknown.text], `${p} edit: ${WHO[who]} can tell the guidance exists`);
    }
  }
  assert.equal(f.snapshot(), before);
  // The rightful callers: both assigned advisors create; the author edits their own.
  for (const who of [ADVISOR, PEER]) {
    const r = await f.call(who, 'POST', `${MOUNTS[0]}/me/cohort/1/guidance`, { body: `From ${who}` });
    assert.equal(r.status, 201, `${WHO[who]} create: ${r.text.slice(0, 160)}`);
  }
  const edit = await f.call(ADVISOR, 'PATCH', `${MOUNTS[1]}/me/guidance/g-a`, { body: 'Edited by its author', version: 1 });
  assert.equal(edit.status, 200, edit.text);
  assert.equal((f.db.prepare("SELECT body FROM cohort_guidance WHERE uid = 'g-a'").get() as any).body, 'Edited by its author');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 12 (the owner\'s answer A): once the assignment ends, published guidance is frozen to its author; a draft stays theirs to edit', async () => {
  for (const p of MOUNTS) {
    const f = fixture();
    f.db.exec(`INSERT INTO cohort_guidance (uid, cohort_cycle_id, advisor_user_id, body, posted_at, created_at, updated_at, title, is_draft, version) VALUES
      ('g-d',1,${ADVISOR},'Wombat draft body','${iso(-5)}','${iso(-5)}','${iso(-5)}','Wombat draft',1,1);
      UPDATE advisor_cohort_assignments SET is_active = 0 WHERE uid = 'asg-a';`);
    const before = f.snapshot();
    // Published: every change (the words, an answer, a retirement) needs the current assignment, as publishing does.
    for (const change of [{ body: 'Changed after leaving', version: 1 }, { answer: 'A late answer' }, { retired: true }]) {
      const r = await f.call(ADVISOR, 'PATCH', `${p}/me/guidance/g-a`, change);
      assert.equal(r.status, 403, `${p} ${JSON.stringify(change)}: ${r.text.slice(0, 160)}`);
      assert.equal(r.json?.detail, 'You are not assigned to this cohort');
    }
    assert.equal(f.snapshot(), before, `${p}: a refused edit of published guidance changed a row`);
    // A draft is the author's own work in progress: still editable, and still not sent to anyone.
    const draft = await f.call(ADVISOR, 'PATCH', `${p}/me/guidance/g-d`, { body: 'Draft edited after leaving', version: 1 });
    assert.equal(draft.status, 200, draft.text);
    const row = f.db.prepare("SELECT body, is_draft FROM cohort_guidance WHERE uid = 'g-d'").get() as any;
    assert.deepEqual([row.body, row.is_draft], ['Draft edited after leaving', 1]);
    // Re-assigned, the author edits the published note again.
    f.db.exec(`UPDATE advisor_cohort_assignments SET is_active = 1 WHERE uid = 'asg-a';`);
    const back = await f.call(ADVISOR, 'PATCH', `${p}/me/guidance/g-a`, { body: 'Edited once assigned again', version: 1 });
    assert.equal(back.status, 200, back.text);
  }
  assert.deepEqual(outbound.splice(0), []);
});
