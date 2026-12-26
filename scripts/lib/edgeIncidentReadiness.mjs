/**
 * D10620 (#10620): the checks and the page of the pilot's edge and incident
 * readiness record, `documentation/operations/EDGE_INCIDENT_READINESS_10620.json`.
 * It reads the repository only: a "pass" needs a named test that exists, a held
 * or unverified check names who or what it waits on, and nothing that looks
 * like a credential, an address or an account id may be in the file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DATA = 'documentation/operations/EDGE_INCIDENT_READINESS_10620.json';
export const PAGE = 'documentation/operations/EDGE_INCIDENT_READINESS_10620.md';
export const SURFACES = ['account_recovery', 'privileged_access', 'public_intake', 'file_intake', 'api_limits', 'callback_verification', 'deployment_permissions', 'managed_secrets'];
export const EVENTS = ['account_containment', 'abnormal_cost', 'connector_suspension', 'suspected_disclosure'];
const SURFACE_FIELDS = ['title', 'entry', 'owner', 'preventive_control', 'expected_signal', 'privacy_limit', 'recovery_action', 'fallback'];
const DECIDERS = ['pause_work', 'preserve_evidence', 'assess_communication', 'authorize_recovery'];
const PRIVATE = [['an email address', /[\w.+-]+@[\w-]+\.\w+/], ['an IP address', /\b\d{1,3}(?:\.\d{1,3}){3}\b/], ['an account id or key', /\b[0-9a-f]{32,}\b/i], ['a token', /\b(?:gh[pousr]_|sk_|whsec_|eyJ)[\w-]{8,}/]];
const text = (v) => typeof v === 'string' && v.trim() !== '';
const DAY = /^\d{4}-\d\d-\d\d$/;

/** Every problem in the record, as sentences; an empty list is a pass. */
export function problems(d, root) {
  const out = [];
  const sources = new Map();
  const proof = (p, where) => {
    if (!text(p?.file) || !text(p?.case)) { out.push(`${where}: a proof names a file and a case`); return; }
    if (!sources.has(p.file)) { const at = join(root, p.file); sources.set(p.file, existsSync(at) ? readFileSync(at, 'utf8').replaceAll("\\'", "'") : null); }
    const source = sources.get(p.file);
    if (source === null) out.push(`${where}: ${p.file} does not exist`);
    else if (!source.includes(p.case)) out.push(`${where}: ${p.file} has no case "${p.case}"`);
  };
  const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${what}: expected ${want.join(', ')}`); };
  if (!DAY.test(d.read_on ?? '') || !DAY.test(d.recheck_by ?? '') || !(d.recheck_by > d.read_on)) out.push('the record needs read_on and a later recheck_by');
  if (!/^[0-9a-f]{10}$/.test(d.main_revision ?? '')) out.push('the record names the main revision it read');

  const features = new Set(d.edge_features.map((f) => f.id));
  for (const f of d.edge_features) {
    for (const k of ['name', 'plan_availability', 'fallback']) if (!text(f[k])) out.push(`edge feature ${f.id}: ${k} is blank`);
    if (!String(f.source).startsWith('https://developers.cloudflare.com/')) out.push(`edge feature ${f.id}: the source is not Cloudflare's documentation`);
    if (f.in_use !== 'unverified' && !text(f.seen_by)) out.push(`edge feature ${f.id}: in_use is unverified until seen_by names who read the setting`);
  }
  same(d.surfaces.map((s) => s.id), SURFACES, 'surfaces');
  for (const s of d.surfaces) {
    for (const k of SURFACE_FIELDS) if (!text(s[k])) out.push(`${s.id}: ${k} is blank`);
    if (!['public', 'internal', 'both'].includes(s.entry)) out.push(`${s.id}: entry is public, internal or both`);
    for (const id of s.edge_options) if (!features.has(id)) out.push(`${s.id}: unknown edge feature ${id}`);
    if (!s.checks.length) out.push(`${s.id}: no checks`);
    for (const c of s.checks) {
      if (!text(c.what)) out.push(`${s.id}: a check says nothing`);
      if (c.state === 'pass') { if (!c.proof?.length) out.push(`${s.id}: "${c.what}" passes with no proof`); for (const p of c.proof ?? []) proof(p, s.id); }
      else if (!['held', 'unverified'].includes(c.state)) out.push(`${s.id}: unknown state ${c.state}`);
      else if (!text(c.waits_on)) out.push(`${s.id}: "${c.what}" does not say what it waits on`);
    }
  }
  for (const i of d.identities) for (const k of ['environment', 'may', 'credential', 'revoked_by', 'expiry_review']) if (!text(i[k])) out.push(`identity ${i.environment}: ${k} is blank`);
  if (new Set(d.identities.map((i) => i.credential)).size !== d.identities.length) out.push('two environments name the same credential');
  same(d.rehearsal.events.map((e) => e.id), EVENTS, 'rehearsal events');
  for (const e of d.rehearsal.events) {
    if (!/fictional/i.test(e.fictional_event)) out.push(`${e.id}: the event must say that it is fictional`);
    for (const k of DECIDERS) if (!text(e.decides?.[k])) out.push(`${e.id}: nobody decides ${k}`);
    if (!e.steps.length || !e.found.length) out.push(`${e.id}: steps and findings are both needed`);
    for (const s of e.steps) proof(s.proof, e.id);
  }
  const signed = Object.values(d.sign_off);
  if (signed.some(text) && !signed.every(text)) out.push('a sign-off is complete or empty');
  const raw = JSON.stringify(d);
  for (const [what, re] of PRIVATE) if (re.test(raw)) out.push(`the record holds ${what}`);
  return out;
}

const cell = (v) => String(v).replaceAll('|', '\\|');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => ' --- ').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');
const WORD = { pass: 'Pass', held: 'Held', unverified: 'Unverified' };
const base = (f) => `\`${f.split('/').at(-1)}\``;

/** The generated parts of the page, by marker name. */
export function sections(d) {
  const name = new Map(d.edge_features.map((f) => [f.id, f.name]));
  return {
    checklist: table(['Surface', 'Check', 'State', 'Proof, or what it waits on'], d.surfaces.flatMap((s) => s.checks.map((c, i) =>
      [i ? '' : `**${s.title}**`, c.what, WORD[c.state], c.state === 'pass' ? [...new Set(c.proof.map((p) => base(p.file)))].join(', ') : c.waits_on]))),
    surfaces: d.surfaces.map((s) => `### ${s.title}\n\n${table(['', ''], [
      ['Entry', { public: 'Public', internal: 'Internal only', both: 'Public and internal' }[s.entry]], ['Owner', s.owner], ['Prevents', s.preventive_control], ['Signal', s.expected_signal],
      ['Privacy limit', s.privacy_limit], ['Recovery', s.recovery_action], ['If the edge feature is missing', s.fallback], ['Edge options', s.edge_options.map((e) => name.get(e)).join(', ')]])}`).join('\n\n'),
    edge: table(['Feature', 'Plans', 'In use here', 'If it is not available'], d.edge_features.map((f) => [`[${f.name}](${f.source})`, f.plan_availability, WORD[f.in_use] ?? f.in_use, f.fallback])),
    identities: table(['Environment', 'What it may do', 'Credential name', 'Revoked by', 'Expiry review'], d.identities.map((i) => [`\`${i.environment}\``, i.may, `\`${i.credential}\``, i.revoked_by, i.expiry_review])),
    rehearsal: d.rehearsal.events.map((e) => `### ${e.title}\n\n${e.fictional_event}\n\n${table(['Decision', 'Who'], [
      ['Pause work', e.decides.pause_work], ['Preserve restricted evidence', e.decides.preserve_evidence], ['Assess communication duties', e.decides.assess_communication], ['Authorize recovery', e.decides.authorize_recovery]])}\n\n${
      e.steps.map((s, i) => `${i + 1}. ${s.step}: ${base(s.proof.file)}.`).join('\n')}\n\n**Found:**\n\n${e.found.map((f) => `- ${f}`).join('\n')}`).join('\n\n'),
    signoff: table(['Reviewer', 'Role', 'Date', 'Decision'], [['reviewer', 'role', 'date', 'decision'].map((k) => d.sign_off[k] ?? '_not signed_')]),
  };
}

/** The page with each generated part refreshed; throws when a marker is missing. */
export function render(page, d) {
  let out = page;
  for (const [name, body] of Object.entries(sections(d))) {
    const begin = `<!-- ${name}:begin -->`; const end = `<!-- ${name}:end -->`;
    const a = out.indexOf(begin); const b = out.indexOf(end);
    if (a < 0 || b < a) throw new Error(`${PAGE} has no ${name} markers`);
    out = `${out.slice(0, a + begin.length)}\n${body}\n${out.slice(b)}`;
  }
  return out;
}
