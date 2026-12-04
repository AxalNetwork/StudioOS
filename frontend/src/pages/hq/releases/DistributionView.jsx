import { useEffect, useRef, useState } from 'react';
import { Sheet, Unreadable } from '../../../ui';
import { releaseAdminApi as api } from '../../../lib/api/releaseAdmin.js';
import {
  CARD, HEAD, CELL, SMALL, MONO, FOCUS, BTN, PRIMARY, INPUT, TONE, useRead, Header, Tabs, Foot, Off, Refused, Skeleton, Empty, Refusal, Audience,
} from './releaseParts';
import {
  AUDIENCES, scopeName, countWords, personName, stamp, readState, refusalOf, newKey, WEBHOOK_LIMIT, ORIGIN_LIMIT, webhookRefFor,
  webhookNameProblem, webhookUrlProblem, webhookSeqFor, activeWebhooks, originProblem, normalOrigin,
} from './releasesModel';

/**
 * HQ › Platform › Releases › Distribution (D5585 part 27, #5585, #8608): board WG-26 of the "WorkGraph Release
 * Administration and Review" canvas (D5580-p7), at `/admin/platform/releases/distribution` (the owner's answer A of
 * 2026-11-29: its own tab). Super Admin, HQ only.
 *
 * Where one company's releases may be read and sent: its signed webhooks for external distribution (part 20), with
 * Register and Disable, and the browser origins allowed to read its public site records (part 18), with Add and Remove.
 * Every write names the `seq` it saw. Whether the deployment holds the webhook signing key is a yes or no; the key is
 * never shown. Nothing here sends anything: a webhook receives a release only when a publication names its reference.
 */

export default function DistributionView({ scope, scopes, switches, statusError }) {
  const key = [scope?.tenantId, scope?.companyId];
  const hooks = useRead(() => (scope ? api.webhooks(scope) : Promise.resolve(null)), key);
  const origins = useRead(() => (scope ? api.siteOrigins(scope) : Promise.resolve(null)), key);
  const hst = readState(hooks.read, hooks.error);
  const ost = readState(origins.read, origins.error);
  const [sheet, setSheet] = useState(null);
  const opener = useRef(null);
  const close = () => setSheet(null);
  const doneHooks = () => { setSheet(null); hooks.reload(); };
  const doneOrigins = () => { setSheet(null); origins.reload(); };
  const title = <h1 className="text-[22px] font-extrabold text-axal-ink dark:text-white">Distribution</h1>;
  const sub = `Where ${scopeName(scope) || 'this company'}’s releases may be read and sent: its signed webhooks for external distribution, and the browser origins allowed to read its public site records.`;
  return (
    <>
      <Header scope={scope} scopes={scopes} switches={switches} statusError={statusError} title={title} sub={sub} trail={[{ label: 'Distribution' }]}>
        {hst.kind === 'read' && <button ref={opener} type="button" className={PRIMARY} onClick={() => setSheet({ kind: 'register' })} data-testid="distribution-register">Register a webhook</button>}
      </Header>
      <Tabs scope={scope} />
      <DistributionContent scope={scope} hooks={hst} origins={ost} onRetryHooks={hooks.reload} onRetryOrigins={origins.reload}
        onDisable={(w) => setSheet({ kind: 'disable', webhook: w })} onAddOrigin={() => setSheet({ kind: 'add-origin' })} onRemoveOrigin={(o) => setSheet({ kind: 'remove-origin', origin: o })} />
      {sheet?.kind === 'register' && hst.kind === 'read' && <RegisterWebhookSheet scope={scope} webhooks={hst.read.webhooks || []} opener={opener} onClose={close} onDone={doneHooks} />}
      {sheet?.kind === 'disable' && <DisableWebhookSheet scope={scope} webhook={sheet.webhook} opener={opener} onClose={close} onDone={doneHooks} />}
      {sheet?.kind === 'add-origin' && ost.kind === 'read' && <OriginSheet scope={scope} op="allow" list={ost.read} opener={opener} onClose={close} onDone={doneOrigins} />}
      {sheet?.kind === 'remove-origin' && ost.kind === 'read' && <OriginSheet scope={scope} op="remove" origin={sheet.origin} list={ost.read} opener={opener} onClose={close} onDone={doneOrigins} />}
    </>
  );
}

/** WG-26's body (exported for the page's test): webhooks, then site origins, each with its own read state. */
export function DistributionContent({ scope, hooks, origins, onRetryHooks = () => {}, onRetryOrigins = () => {}, onDisable = () => {}, onAddOrigin = () => {}, onRemoveOrigin = () => {} }) {
  const company = scopeName(scope);
  if (!scope) return <Empty title="No company is chosen." body="Choose a company with release lines." />;
  if (hooks.kind === 'off' || origins.kind === 'off') return <Off />;
  if (hooks.kind === 'refused' || origins.kind === 'refused') return <Refused message={hooks.message || origins.message} />;
  return (
    <>
      {hooks.kind === 'loading' && <Skeleton rows={3} />}
      {hooks.kind === 'unreadable' && <Unreadable what={`${company}'s webhooks`} claim="This is not a claim that it has none." onRetry={onRetryHooks} size="block" />}
      {hooks.kind === 'read' && <Webhooks scope={scope} read={hooks.read} company={company} onDisable={onDisable} />}
      {origins.kind === 'loading' && <Skeleton rows={2} />}
      {origins.kind === 'unreadable' && <Unreadable what={`${company}'s site origins`} claim="This is not a claim that it allows none." onRetry={onRetryOrigins} size="block" />}
      {origins.kind === 'read' && <Origins read={origins.read} company={company} onAdd={onAddOrigin} onRemove={onRemoveOrigin} />}
      <section className={`${CARD} grid gap-3 md:grid-cols-2`}>
        <div><h2 className="text-[13px] font-bold text-axal-ink dark:text-white">One shared key</h2><p className={`mt-1 ${SMALL}`}>Every webhook on this deployment is signed with the same key, a Worker secret. There is no key per webhook, and the key is never shown here.</p></div>
        <div><h2 className="text-[13px] font-bold text-axal-ink dark:text-white">Where references are used</h2><p className={`mt-1 ${SMALL}`}>A release’s Publish sheet picks an external distribution target by its reference. Only active webhooks that carry the line’s audience are offered.</p></div>
      </section>
      {hooks.kind === 'read' && <Foot cost={hooks.read.cost} />}
    </>
  );
}

function Who({ people, id }) {
  return <span>{personName(people, id) || `Person ${id}`}</span>;
}

function CopyRef({ value }) {
  const [copied, setCopied] = useState(false);
  const copy = () => { try { navigator.clipboard?.writeText(value).then(() => setCopied(true), () => {}); } catch { /* no clipboard */ } };
  return (
    <span className="inline-flex items-center gap-1">
      <code className="font-mono text-[11px]">{value}</code>
      <button type="button" onClick={copy} className={`min-h-[44px] rounded px-1 text-[11px] font-semibold text-emerald-800 md:min-h-0 dark:text-emerald-300 ${FOCUS}`} aria-label={`Copy the reference ${value}`}>{copied ? '✓ Copied' : '⧉ Copy'}</button>
    </span>
  );
}

function Webhooks({ scope, read, company, onDisable }) {
  const list = read.webhooks || [];
  const active = activeWebhooks(list).length;
  return (
    <section className={`${CARD} p-0`} aria-labelledby="wh-h" data-testid="distribution-webhooks">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 id="wh-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Webhooks <span className={SMALL}>· {active} active of at most {WEBHOOK_LIMIT} · {list.length - active} disabled</span></h2>
        {read.signing
          ? <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE.ok}`} data-testid="distribution-signing"><span aria-hidden="true">⚿ </span>Signing key set on this deployment · never shown</span>
          : <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE.warn}`} data-testid="distribution-signing"><span aria-hidden="true">⚿ </span>Signing key not set</span>}
      </div>
      {!read.signing && (
        <p role="status" className={`mx-4 mb-3 rounded-lg border p-3 text-[12px] ${TONE.warn}`}>
          <b>Signing key not set on this deployment: webhooks are recorded, nothing is sent.</b> Register and Disable still work. External distribution to a webhook is withheld until the owner sets the signing key (a Worker secret of at least 32 characters). The key itself is never shown.
        </p>
      )}
      {list.length === 0
        ? <p className="border-t border-axal-hairline px-4 py-6 text-[13px] dark:border-gray-800">{company} has no webhook yet. Register one to send its releases to an outside service.</p>
        : (
          <>
            <div className="hidden md:block">
              <table className="w-full border-collapse">
                <thead><tr>{['Name · URL', 'Audiences', 'State', 'Reference · used when publishing', 'Changed', ''].map((h, i) => <th key={i} scope="col" className={HEAD}>{h}</th>)}</tr></thead>
                <tbody>
                  {list.map((w) => (
                    <tr key={w.name}>
                      <td className={CELL}><b>{w.name}</b><div className={`${SMALL} break-all`}>{w.url || 'no URL recorded'}</div></td>
                      <td className={CELL}><span className="flex flex-wrap gap-2">{(w.audiences || []).map((a) => <Audience key={a} value={a} />)}</span></td>
                      <td className={CELL}><State active={w.active} /></td>
                      <td className={CELL}><CopyRef value={w.ref || webhookRefFor(scope, w.name)} /></td>
                      <td className={CELL}><span className={SMALL}><Who people={read.people} id={w.changedByUserId} /> · {stamp(w.changedAt)} · seq {w.seq}</span></td>
                      <td className={CELL}>{w.active && <button type="button" className={`${BTN} text-[12px]`} onClick={() => onDisable(w)} aria-label={`Disable ${w.name}`}>Disable…</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="flex flex-col md:hidden">
              {list.map((w) => (
                <li key={w.name} className="flex flex-col gap-1 border-t border-axal-hairline px-4 py-3 text-[12px] dark:border-gray-800">
                  <span className="flex items-center justify-between gap-2"><b>{w.name}</b><State active={w.active} /></span>
                  <span className={`${SMALL} break-all`}>{w.url || 'no URL recorded'}</span>
                  <span className="flex flex-wrap gap-2">{(w.audiences || []).map((a) => <Audience key={a} value={a} />)}</span>
                  <CopyRef value={w.ref || webhookRefFor(scope, w.name)} />
                  <span className={SMALL}><Who people={read.people} id={w.changedByUserId} /> · {stamp(w.changedAt)} · seq {w.seq}</span>
                  {w.active && <button type="button" className={`${BTN} self-start text-[12px]`} onClick={() => onDisable(w)} aria-label={`Disable ${w.name}`}>Disable…</button>}
                </li>
              ))}
            </ul>
          </>
        )}
    </section>
  );
}

const State = ({ active }) => (active
  ? <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE.ok}`}><span aria-hidden="true">●</span>Active</span>
  : <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE.muted}`}><span aria-hidden="true">○</span>Disabled</span>);

function Origins({ read, company, onAdd, onRemove }) {
  const list = read.origins || [];
  const history = read.history || [];
  return (
    <section className={CARD} aria-labelledby="or-h" data-testid="distribution-origins">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="or-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Site origins <span className={SMALL}>· {list.length} of at most {ORIGIN_LIMIT} · list seq {read.seq}</span></h2>
        <button type="button" className={`${BTN} text-[12px]`} onClick={onAdd} disabled={list.length >= ORIGIN_LIMIT} data-testid="distribution-add-origin">Add origin</button>
      </div>
      <p className={`mt-1 ${SMALL}`}>The exact https origins whose browsers may read {company}’s published site records.</p>
      {list.length === 0
        ? <p className="mt-2 text-[13px]">No origin is allowed, so no browser may read {company}’s site records from another site.</p>
        : (
          <ul className="mt-2 flex flex-col gap-1">
            {list.map((o) => (
              <li key={o.origin} className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span><code className="font-mono">{o.origin}</code> <span className={SMALL}>· added by <Who people={read.people} id={o.allowedByUserId} /> · {stamp(o.allowedAt)}</span></span>
                <button type="button" className={`${BTN} text-[12px]`} onClick={() => onRemove(o.origin)} aria-label={`Remove ${o.origin}`}>Remove…</button>
              </li>
            ))}
          </ul>
        )}
      <h3 className="mt-3 text-[13px] font-bold text-axal-ink dark:text-white">History · {countWords(history.length, 'change', 'changes')}</h3>
      {history.length === 0 ? <p className={SMALL}>No change yet.</p> : (
        <ul className="mt-1 flex flex-col gap-0.5 text-[12px]">
          {history.map((h) => (
            <li key={h.seq}><code className={MONO}>{h.op === 'allow' ? '+ allowed' : '− removed'}</code> <code className="font-mono">{h.origin}</code> <span className={SMALL}>· <Who people={read.people} id={h.actorUserId} /> · {stamp(h.at)}</span></li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Sheets

/** The register form (exported for the page's test). */
export function RegisterWebhookForm({ scope, webhooks, name, setName, url, setUrl, audiences, setAudiences }) {
  const nameErr = name ? webhookNameProblem(name) : null;
  const urlErr = url ? webhookUrlProblem(url) : null;
  const existing = (webhooks || []).find((w) => w.name === name) || null;
  const toggle = (k) => setAudiences(audiences.includes(k) ? audiences.filter((a) => a !== k) : [...audiences, k]);
  return (
    <>
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} className={`${INPUT} font-mono`} data-testid="webhook-name" />
        <span className={`font-normal ${nameErr ? 'text-red-700 dark:text-red-300' : SMALL}`}>{nameErr || (name ? `Lower-case letters, digits and hyphens. The reference becomes ${webhookRefFor(scope, name)}.` : 'Lower-case letters, digits and hyphens.')}</span>
      </label>
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
        URL
        <input value={url} onChange={(e) => setUrl(e.target.value)} maxLength={500} className={`${INPUT} font-mono`} data-testid="webhook-url" />
        <span className={`font-normal ${urlErr ? 'text-red-700 dark:text-red-300' : SMALL}`}>{urlErr || 'https, on a public host.'}</span>
      </label>
      <fieldset className="flex flex-col gap-1 text-[12px]">
        <legend className="font-semibold text-axal-ink dark:text-gray-100">Audiences it may carry</legend>
        <div className="flex flex-wrap gap-2">
          {AUDIENCES.map((a) => (
            <label key={a.key} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-axal-hairline px-2 md:min-h-[34px] dark:border-gray-800">
              <input type="checkbox" checked={audiences.includes(a.key)} onChange={() => toggle(a.key)} /><span aria-hidden="true">{a.glyph}</span>{a.label}
            </label>
          ))}
        </div>
        {!audiences.length && <span className={SMALL}>Choose at least one.</span>}
      </fieldset>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-[12px]" data-testid="webhook-opened-on">
        <dt className={SMALL}>Opened on</dt>
        <dd>{existing ? `seq ${existing.seq} · ${existing.active ? 'replaces the active webhook of this name' : 'registers this name again'}` : 'seq 0 · a new name'} · {activeWebhooks(webhooks).length} of {WEBHOOK_LIMIT} active</dd>
      </dl>
    </>
  );
}

function RegisterWebhookSheet({ scope, webhooks, opener, onClose, onDone }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [audiences, setAudiences] = useState([]);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('webhook-register'));
  useEffect(() => { key.current = newKey('webhook-register'); }, [name, url, audiences]);
  const ready = !webhookNameProblem(name) && !webhookUrlProblem(url) && audiences.length > 0;
  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setRefusal(null);
    try {
      await api.registerWebhook(scope, { name, url: url.trim(), audiences, expectedSeq: webhookSeqFor(webhooks, name), idempotencyKey: key.current });
      onDone();
    } catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Register a webhook" label="Register a webhook" width={560} testId="webhook-register-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        <RegisterWebhookForm scope={scope} webhooks={webhooks} name={name} setName={setName} url={url} setUrl={setUrl} audiences={audiences} setAudiences={setAudiences} />
        <Refusal refusal={refusal} onReload={onDone} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !ready} data-testid="webhook-register-submit">{busy ? 'Registering…' : 'Register webhook'}</button>
        </div>
      </form>
    </Sheet>
  );
}

function DisableWebhookSheet({ scope, webhook, opener, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('webhook-disable'));
  const submit = async () => {
    setBusy(true); setRefusal(null);
    try { await api.disableWebhook(scope, { name: webhook.name, expectedSeq: webhook.seq, idempotencyKey: key.current }); onDone(); }
    catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Disable ${webhook.name}`} label={`Disable the webhook ${webhook.name}`} width={480} testId="webhook-disable-sheet" onClose={onClose} returnFocusTo={opener}>
      <div className="flex flex-col gap-4 p-4">
        <p className="text-[13px]">Publish stops offering <code className="font-mono">{webhook.ref || webhookRefFor(scope, webhook.name)}</code>. Its record and history stay, and the name can be registered again.</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-[12px]"><dt className={SMALL}>Opened on</dt><dd>seq {webhook.seq} · active</dd></dl>
        <Refusal refusal={refusal} onReload={onDone} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="button" className={`${PRIMARY} bg-red-700 hover:bg-red-800 dark:bg-red-600 dark:hover:bg-red-500`} disabled={busy} onClick={submit} data-testid="webhook-disable-submit">{busy ? 'Disabling…' : `Disable ${webhook.name}`}</button>
        </div>
      </div>
    </Sheet>
  );
}

function OriginSheet({ scope, op, origin = '', list, opener, onClose, onDone }) {
  const [value, setValue] = useState(origin);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey(`site-origin-${op}`));
  useEffect(() => { key.current = newKey(`site-origin-${op}`); }, [value, op]);
  const problem = op === 'allow' && value ? originProblem(value) : null;
  const ready = op === 'remove' || (value && !originProblem(value));
  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setRefusal(null);
    try { await api.changeSiteOrigin(scope, { op, origin: normalOrigin(value), expectedSeq: list.seq, idempotencyKey: key.current }); onDone(); }
    catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  const n = (list.origins || []).length;
  return (
    <Sheet title={op === 'allow' ? 'Add origin' : `Remove ${origin}`} label={op === 'allow' ? 'Add a site origin' : 'Remove a site origin'} width={480} testId="origin-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        {op === 'allow'
          ? (
            <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
              Origin
              <input value={value} onChange={(e) => setValue(e.target.value)} maxLength={270} className={`${INPUT} font-mono`} placeholder="https://www.example.com" data-testid="origin-input" />
              <span className={`font-normal ${problem ? 'text-red-700 dark:text-red-300' : SMALL}`}>{problem || 'https and a host name, nothing after it (an optional port is allowed).'}</span>
            </label>
          )
          : <p className="text-[13px]">Browsers on <code className="font-mono">{origin}</code> can no longer read this company’s site records.</p>}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-[12px]"><dt className={SMALL}>Opened on</dt><dd>list seq {list.seq} · {n} of {ORIGIN_LIMIT}</dd></dl>
        <Refusal refusal={refusal} onReload={onDone} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !ready} data-testid="origin-submit">{busy ? 'Saving…' : op === 'allow' ? 'Add origin' : 'Remove origin'}</button>
        </div>
      </form>
    </Sheet>
  );
}
