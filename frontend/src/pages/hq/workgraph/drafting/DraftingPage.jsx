import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Sheet, Unreadable } from '../../../../ui';
import { StateChip } from '../../../../ui/Honesty.jsx';
import { getActiveCompanyId } from '../../../../lib/api.js';
import { adminWorkgraphDraftingApi as api } from '../../../../lib/api/adminWorkgraphDrafting.js';
import { releaseAdminApi } from '../../../../lib/api/releaseAdmin.js';
import AdminBoardFrame from '../../../admin/AdminBoardFrame';
import DraftingAsset from './DraftingAsset';

// D5582 part 7 (WG-15): the domain screens' Confirm strip ships in this page's chunk, which the route already loads
// lazily. A screen that imported ConfirmStrip.jsx directly would make it (and the parts it shares with this page)
// chunks of their own, each named in the entry chunk's preload lists, which check-bundle-budget holds at 722 KiB.
export { default as ConfirmStrip } from './ConfirmStrip';
import {
  CARD, HEAD, CELL, SMALL, MONO, FOCUS, BTN, PRIMARY, INPUT, useRead, Skeleton, Uid, Digest, Crumbs, ScopeChips, Pending,
  NotServed, NoneMark, KindMark, AccessMark, Off, Refused, NoCompany, Refusal,
} from './draftingParts';
import {
  BASE_PATH, KINDS, ACCESS, kindOf, kindFromSearch, assetPath, assetName, sourceWords, headWords, listCounts, readState,
  refusalOf, countWords,
} from './draftingModel';

/**
 * HQ › Platform › WorkGraph › Drafting (D5582 part 6, #5582): boards WG-10 (Drafting assets, with Register an asset)
 * and, through `DraftingAsset.jsx`, WG-11 to WG-14 and WG-16 to WG-19 of the "WorkGraph Frozen Export and Confirm"
 * canvas (D5580-p6), at the owner's route A, `/admin/workgraph/drafting` and `/admin/workgraph/drafting/:asset`.
 * Super Admin, HQ only, on the HQ preview deployment with WORK_GRAPH_DRAFTING=preview: every read and write goes to
 * the existing drafting routes, which answer 404 `drafting_unavailable` otherwise, drawn as its own state, never an
 * empty list. The company is the one selected in the company switcher, verified by the Worker. Writes ask for a TOTP
 * sign-in and a recent step-up (`request()`); every write names the head and digest the person saw.
 *
 * Nothing here publishes, signs, merges or picks a variant. A value the Worker does not serve (the asset's name,
 * Current or Changed per listed asset, the approver, history, a pick route, rendered downloads, Eadwyn's explanations)
 * reads Not recorded with its ◇ tag. The domain screens' Confirm strip (WG-15) is `ConfirmStrip.jsx` (D5582 part 7),
 * mounted on the template publication result and the partner's saved quote version.
 */
export default function DraftingPage() {
  const { asset } = useParams();
  const companyId = getActiveCompanyId();
  return (
    <AdminBoardFrame workspace="WorkGraph" note="Eadwyn reads this company's drafting assets. It explains and proposes; nothing here publishes, signs or merges on its own." data-testid="hq-drafting-frame">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 p-4 md:p-6">
        {asset ? <DraftingAsset assetUid={asset} companyId={companyId} /> : <ListView companyId={companyId} />}
      </div>
    </AdminBoardFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-10 · Drafting assets

function ListView({ companyId }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const kind = kindFromSearch(search);
  const list = useRead(() => api.assets({ kind }), [kind, companyId]);
  const st = readState(list.read, list.error);
  const [registering, setRegistering] = useState(false);
  const opener = useRef(null);
  const assets = st.kind === 'read' ? st.read.assets || [] : [];
  const tenantId = assets.find((a) => Number.isSafeInteger(a.tenant_id))?.tenant_id ?? null;
  return (
    <>
      <Crumbs />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-3xl">
          <h1 className="text-[22px] font-extrabold text-axal-ink dark:text-white">Drafting</h1>
          <p className="mt-1 text-[13px] text-axal-muted dark:text-gray-400">The approved revision WorkGraph pins for each deck, template and offer in this company. Nothing here publishes, signs or merges by itself: every head move is a named person’s approval of an exact digest.</p>
        </div>
        <div className="flex flex-col items-start gap-2 md:items-end">
          <ScopeChips companyId={companyId} />
          {st.kind === 'read' && <button ref={opener} type="button" className={PRIMARY} onClick={() => setRegistering(true)} data-testid="drafting-register">Register an asset</button>}
        </div>
      </header>
      <ListContent state={st} kind={kind} companyId={companyId} onRetry={list.reload} onRegister={() => setRegistering(true)} />
      {registering && (
        <RegisterSheet companyId={companyId} knownTenantId={tenantId} opener={opener} onClose={() => setRegistering(false)}
          onRegistered={(uid) => { setRegistering(false); navigate(assetPath(uid)); }} />
      )}
    </>
  );
}

/** WG-10's body for one read state (exported for the page's test): the filter, the assets, or the state. */
export function ListContent({ state: st, kind, companyId, onRetry, onRegister }) {
  if (st.kind === 'off') return <Off />;
  if (st.kind === 'refused') return <Refused message={st.message} />;
  if (st.kind === 'no_company') return <NoCompany />;
  if (st.kind === 'unreadable') return <Unreadable what="The asset list" claim="This is not a claim that this company has no drafting assets. Register an asset still works once it reads." onRetry={onRetry} size="block" />;
  if (st.kind === 'loading') return <Skeleton rows={4} />;
  const assets = st.read.assets || [];
  const c = listCounts(assets);
  const company = companyId ? `company #${companyId}` : 'this company';
  const filtered = kind ? ` · ${kindOf(kind).label} only` : '';
  return (
    <>
      <KindFilter kind={kind} />
      {assets.length === 0 ? (
        <section className={CARD} data-testid="drafting-empty">
          <p className="text-[14px] font-bold text-axal-ink dark:text-white">{kind ? `No ${kindOf(kind).label.toLowerCase()} asset in ${company} yet.` : `No drafting asset in ${company} yet.`}</p>
          <p className={`mt-1 ${SMALL}`}>The list was read and holds none{filtered}: <b>0</b> is a measured zero, not a failed read. Register a deck, template or offer to pin its current version as head 1.</p>
          <div className="mt-3 flex flex-wrap items-center gap-2"><button type="button" className={PRIMARY} onClick={() => onRegister()}>Register an asset</button><span className={SMALL}>After it registers, the asset opens with its adopted head.</span></div>
        </section>
      ) : (
        <section className={`${CARD} p-0`} aria-labelledby="as-h">
          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <h2 id="as-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Drafting assets</h2>
            <span className={SMALL} data-testid="drafting-count">{countWords(c.all, 'asset', 'assets')} in {company}{filtered} · {c.withHead} with an approved head, {c.without} with none · newest first, up to 50</span>
          </div>
          <div className="hidden md:block">
            <table className="w-full border-collapse" data-testid="drafting-table">
              <thead><tr>
                <th scope="col" className={HEAD}>Asset · name <Pending>name</Pending></th>
                <th scope="col" className={HEAD}>Access class</th>
                <th scope="col" className={HEAD}>Head</th>
                <th scope="col" className={HEAD}>Head digest</th>
                <th scope="col" className={HEAD}>Source row</th>
                <th scope="col" className={HEAD}>Current or Changed <Pending>per-asset read</Pending></th>
                <th scope="col" className={HEAD}><span className="sr-only">Open</span></th>
              </tr></thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.asset_uid}>
                    <td className={CELL}><div className="flex flex-col items-start gap-0.5"><KindMark kind={a.kind} /><b className="text-[13px]">{assetName(a)}</b><Uid>{a.asset_uid}</Uid></div></td>
                    <td className={CELL}><AccessMark value={a.access_class} /></td>
                    <td className={CELL}>{a.head_revision_uid ? <div className="flex flex-col"><b className={MONO}>{a.head_seq}</b><span className={SMALL}>{headWords(a.head_seq)}</span></div> : <span className="flex flex-col items-start gap-0.5"><NoneMark /><span className={SMALL}>no approved revision yet</span></span>}</td>
                    <td className={CELL}>{a.head_revision_uid ? <Digest value={a.digest} /> : <span className="flex flex-col items-start gap-0.5"><StateChip kind="not_applicable" /><span className={SMALL}>no head to digest</span></span>}</td>
                    <td className={CELL}>{sourceWords(a.source_locator, a.source_id) || <span className="flex flex-col items-start gap-0.5"><StateChip kind="not_applicable" /><span className={SMALL}>no head names a row</span></span>}</td>
                    <td className={CELL}><NotServed reason="the list never reads the domain row; open the asset" /></td>
                    <td className={CELL}><Link to={`/admin/workgraph/drafting/${encodeURIComponent(a.asset_uid)}`} className={`font-semibold text-emerald-800 hover:underline dark:text-emerald-300 ${FOCUS}`} aria-label={`Open ${assetName(a)}`}>Open asset ›</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="flex flex-col md:hidden" data-testid="drafting-cards">
            {assets.map((a) => (
              <li key={a.asset_uid} className="flex flex-col gap-1.5 border-t border-axal-hairline px-4 py-3 dark:border-gray-800">
                <span className="flex flex-wrap items-center gap-2"><KindMark kind={a.kind} /><AccessMark value={a.access_class} /></span>
                <b className="text-[14px] text-axal-ink dark:text-white">{assetName(a)}</b>
                <span className={SMALL}>{a.head_revision_uid ? `Head ${a.head_seq} · ${headWords(a.head_seq)}` : 'No head: no approved revision yet'}</span>
                {a.head_revision_uid && <span className="flex items-center gap-1 text-[12px]"><span className={SMALL}>Digest</span><Digest value={a.digest} /></span>}
                <Link to={`/admin/workgraph/drafting/${encodeURIComponent(a.asset_uid)}`} className={`${BTN} w-full`}>Open asset</Link>
              </li>
            ))}
          </ul>
          <div className={`flex flex-wrap gap-x-6 gap-y-1 border-t border-axal-hairline px-4 py-2 dark:border-gray-800 ${SMALL}`}>
            <span><b>Name</b> the list returns ids only, so each asset reads by its kind and source row until a title read exists.</span>
            <span><b>Current or Changed</b> the list never reads the domain row; it shows when one asset is opened.</span>
          </div>
        </section>
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <section className={CARD}><p className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400">Kinds</p><p className="mt-1 text-[12px] text-axal-ink dark:text-gray-200">Decks come from Pitch Deck Studio, templates from HQ contract templates, offers from partner quotes. Signed agreements and envelopes have no drafting here: they are never edited.</p></section>
        <section className={CARD}><p className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400">Head</p><p className="mt-1 text-[12px] text-axal-ink dark:text-gray-200">The head number counts approved revisions since registration. Each move is a named person’s approval of one exact digest.</p></section>
        <section className={CARD}><p className="font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400">Elsewhere</p><p className="mt-1 text-[12px] text-axal-ink dark:text-gray-200">A frozen export’s publication is on <Link to="/admin/platform/releases" className={`font-semibold text-emerald-800 hover:underline dark:text-emerald-300 ${FOCUS}`}>the release page</Link>. Work in flight is on <Link to="/admin/workgraph/in-flight" className={`font-semibold text-emerald-800 hover:underline dark:text-emerald-300 ${FOCUS}`}>WorkGraph</Link>.</p></section>
      </div>
    </>
  );
}

function KindFilter({ kind }) {
  const all = [{ key: null, label: 'All', to: BASE_PATH }, ...KINDS.map((k) => ({ key: k.key, label: k.label, to: `${BASE_PATH}?kind=${k.filter}` }))];
  return (
    <nav aria-label="Filter by kind" className="flex gap-1 overflow-x-auto" data-testid="drafting-filter">
      {all.map((f) => {
        const on = f.key === kind;
        return <Link key={f.label} to={f.to} aria-current={on ? 'true' : undefined} className={`inline-flex min-h-[44px] shrink-0 items-center rounded-full border px-3 text-[12px] font-semibold md:min-h-[32px] ${FOCUS} ${on ? 'border-emerald-700 bg-emerald-50 text-emerald-900 dark:border-emerald-400 dark:bg-emerald-950 dark:text-emerald-200' : 'border-axal-hairline text-axal-muted hover:text-axal-ink dark:border-gray-700 dark:text-gray-400 dark:hover:text-white'}`}>{f.label}</Link>;
      })}
    </nav>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-10B · Register an asset

function RegisterSheet({ companyId, knownTenantId, opener, onClose, onRegistered }) {
  const [kind, setKind] = useState('pitch_deck');
  const [sourceId, setSourceId] = useState('');
  const [accessClass, setAccessClass] = useState('confidential');
  const [tenant, setTenant] = useState(knownTenantId ? String(knownTenantId) : '');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  // When this company has no asset yet, its tenant may still be known from its release lines (release admin's scopes).
  const scopes = useRead(() => (knownTenantId || !companyId ? Promise.resolve(null) : releaseAdminApi.scopes()), [knownTenantId, companyId]);
  const scoped = scopes.read?.scopes?.find((s) => s.companyId === companyId) || null;
  const fixedTenant = knownTenantId || scoped?.tenantId || null;
  useEffect(() => { if (fixedTenant) setTenant(String(fixedTenant)); }, [fixedTenant]);
  const k = kindOf(kind);
  const idOk = /^[1-9][0-9]{0,14}$/.test(sourceId.trim());
  const tenantOk = /^[1-9][0-9]{0,14}$/.test(String(tenant).trim());
  const submit = async (e) => {
    e.preventDefault();
    if (!idOk || !tenantOk || busy) return;
    setBusy(true); setRefusal(null);
    try {
      const res = await api.register({ tenantId: Number(tenant), kind, sourceId: Number(sourceId.trim()), accessClass });
      onRegistered(res.assetUid);
    } catch (err) {
      setRefusal(refusalOf(err));
      setBusy(false);
    }
  };
  return (
    <Sheet title="Register an asset" label="Register a drafting asset" width={520} testId="drafting-register-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-3 px-5 py-4">
        <p className={SMALL}>Registers the record and adopts its current version as head 1. One asset per record: registering it again opens the same asset. Nothing in the record changes.</p>
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Company · tenant
          {fixedTenant
            ? <span className={`${INPUT} flex items-center gap-2 bg-gray-50 dark:bg-gray-900`} data-testid="drafting-tenant-fixed">{companyId ? `Company #${companyId}` : 'No company'} · tenant {fixedTenant} <span className={SMALL}>{knownTenantId ? 'from this company’s assets' : 'from this company’s release lines'}</span></span>
            : <input className={INPUT} inputMode="numeric" value={tenant} onChange={(e) => setTenant(e.target.value)} aria-describedby="rg-tenant" data-testid="drafting-tenant-input" />}
          {!fixedTenant && <span id="rg-tenant" className={`font-normal ${SMALL}`}>Company #{companyId ?? '—'} from the company switcher. No asset or release line names its tenant yet, so give it: WorkGraph holds a company under one tenant, and another is refused.</span>}
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-[12px] font-semibold text-axal-ink dark:text-gray-100">Kind</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Kind">
            {KINDS.map((x) => (
              <label key={x.key} className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3 text-[13px] md:min-h-[34px] ${kind === x.key ? 'border-emerald-700 dark:border-emerald-400' : 'border-axal-hairline dark:border-gray-700'} text-axal-ink dark:text-gray-100`}>
                <input type="radio" name="kind" value={x.key} checked={kind === x.key} onChange={() => setKind(x.key)} />{x.label}{x.counsel ? ' · counsel' : ''}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          {k.sourceLabel}
          <input className={INPUT} inputMode="numeric" value={sourceId} onChange={(e) => setSourceId(e.target.value)} data-testid="drafting-source-id" />
          <span className={`font-normal ${SMALL}`}>{k.sourceHelp}</span>
        </label>
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Access class
          <select className={INPUT} value={accessClass} onChange={(e) => setAccessClass(e.target.value)}>{ACCESS.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</select>
          <span className={`font-normal ${SMALL}`}>Defaults to Confidential.</span>
        </label>
        <p className={SMALL}>Asks for your two-step code if your last check has lapsed.</p>
        <Refusal refusal={refusal} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={!idOk || !tenantOk || busy} data-testid="drafting-register-submit">{busy ? 'Registering…' : 'Register and adopt'}</button>
        </div>
      </form>
    </Sheet>
  );
}
