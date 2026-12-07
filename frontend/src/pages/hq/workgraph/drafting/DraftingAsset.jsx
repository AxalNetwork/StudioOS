import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sheet, Unreadable } from '../../../../ui';
import { StateChip } from '../../../../ui/Honesty.jsx';
import { adminWorkgraphDraftingApi as api } from '../../../../lib/api/adminWorkgraphDrafting.js';
import { releaseAdminApi } from '../../../../lib/api/releaseAdmin.js';
import {
  CARD, HEAD, CELL, SMALL, MONO, FOCUS, BTN, PRIMARY, INPUT, useRead, Skeleton, Uid, Digest, Crumbs, ScopeChips, Pending,
  NotServed, NoneMark, KindMark, AccessMark, Sensitive, Outcome, Reason, HeadState, Off, Refused, NoCompany, Refusal, Row,
} from './draftingParts';
import {
  BASE_PATH, KINDS, kindOf, assetName, sourceWords, headWords, readState, unitText, unitLabel, outcomeCounts,
  conflictsOf, parseDraft, confirmProblem, lineProblem, refusalOf, newKey, LEASE_TTL_MS, leaseAfter, fencesOf, clock,
  countWords, bytesWords, releasePageFor, PROFILE_WORDS,
} from './draftingModel';

/**
 * One drafting asset (D5582 part 6, #5582): boards WG-11 (the pinned revision, its units and counsel reservations),
 * WG-12 (conflict review, from the refused candidate), WG-13 (renewed approval: Adopt current), WG-14 (frozen export,
 * with the media pinned beside a deck) and WG-16C (a candidate with no conflicts) of the "WorkGraph Frozen Export and
 * Confirm" canvas (D5580-p6), plus Confirm publication of a saved domain version. Every write names the head (and the
 * digest) the person saw; the Worker refuses a stale one and nothing is written. No pick, merge, publication or
 * signature is made here.
 */
export default function DraftingAsset({ assetUid, companyId }) {
  const list = useRead(() => api.assets(), [companyId]);
  const one = useRead(() => api.asset(assetUid), [assetUid, companyId]);
  const st = readState(one.read, one.error, { one: true });
  const listSt = readState(list.read, list.error);
  const row = listSt.kind === 'read' ? (list.read.assets || []).find((a) => a.asset_uid === assetUid) || null : null;
  const kind = (st.kind === 'read' ? st.read.document?.kind : null) || row?.kind || null;
  const [sheet, setSheet] = useState(null);
  const [leases, setLeases] = useState({});
  const [leasesOff, setLeasesOff] = useState(false);
  const [candidate, setCandidate] = useState(null);
  const [adopted, setAdopted] = useState(null);
  const [frozen, setFrozen] = useState(null);
  const [confirmed, setConfirmed] = useState(null);
  const opener = useRef(null);
  const reload = () => { one.reload(); list.reload(); };
  const head = st.kind === 'read' ? { uid: st.read.headRevisionUid, digest: st.read.digest } : row?.head_revision_uid ? { uid: row.head_revision_uid, digest: row.digest } : null;
  const name = row ? assetName(row) : (kindOf(kind)?.label || 'Asset');
  const open = (what) => (e) => { opener.current = e?.currentTarget || null; setSheet(what); };

  if (st.kind === 'off') return <><Crumbs trail={[{ label: assetUid }]} /><Off /></>;
  if (st.kind === 'refused') return <><Crumbs trail={[{ label: assetUid }]} /><Refused message={st.message} /></>;
  if (st.kind === 'missing' && !companyId) return <><Crumbs trail={[{ label: assetUid }]} /><NoCompany /></>;
  if (st.kind === 'missing') {
    return (
      <>
        <Crumbs trail={[{ label: assetUid }]} />
        <section className={CARD} role="status" data-testid="drafting-missing">
          <p className="text-[14px] font-bold text-axal-ink dark:text-white"><StateChip kind="refused" label="Not in this company" /></p>
          <p className={`mt-1 ${SMALL}`}>No drafting asset <Uid>{assetUid}</Uid> in company #{companyId}. It may be in another company: choose that company in the company switcher. <Link to={BASE_PATH} className={`font-semibold text-emerald-800 hover:underline dark:text-emerald-300 ${FOCUS}`}>Back to Drafting</Link></p>
        </section>
      </>
    );
  }
  const k = kindOf(kind);
  return (
    <>
      <Crumbs trail={[{ label: name }]} />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2">{kind && <KindMark kind={kind} />}{row && <AccessMark value={row.access_class} />}<Uid>{assetUid}</Uid></div>
          <h1 className="mt-1.5 text-[22px] font-extrabold text-axal-ink dark:text-white">{name} <Pending>name</Pending></h1>
          <p className="mt-1 text-[13px] text-axal-muted dark:text-gray-400">
            {st.kind === 'changed'
              ? 'Adopting the current row makes it the next head. It is your approval of the exact units as they read now, and it invalidates the approvals of the head it replaces.'
              : `The ${k ? k.units[1] : 'units'} as the head pins them.${k?.counsel ? ' Template actions also need counsel.' : ''}`}
          </p>
        </div>
        <div className="flex flex-col items-start gap-2 md:items-end">
          <ScopeChips companyId={companyId} />
          <div className="flex flex-wrap gap-2">
            {st.kind === 'changed' && <button type="button" className={PRIMARY} onClick={open('adopt')} data-testid="drafting-adopt">Adopt current</button>}
            {st.kind === 'read' && <button type="button" className={PRIMARY} onClick={open('propose')} data-testid="drafting-propose">Propose a candidate</button>}
            {st.kind === 'read' && <button type="button" className={BTN} onClick={open('freeze')} data-testid="drafting-freeze">Freeze this revision</button>}
            {(st.kind === 'read' || st.kind === 'changed') && head && <button type="button" className={BTN} onClick={open('confirm')} data-testid="drafting-confirm">Confirm publication</button>}
          </div>
        </div>
      </header>

      {st.kind === 'loading' && <Skeleton rows={5} />}
      {st.kind === 'unreadable' && <Unreadable what="This asset’s domain row" claim="This is not a claim that the asset has no units. The pinned revision below still shows the head as recorded." onRetry={one.reload} size="block" />}

      {adopted && <AdoptResult result={adopted} />}
      {confirmed && <ConfirmResult result={confirmed} />}
      {frozen && <FreezeResult result={frozen} tenantId={row?.tenant_id ?? null} companyId={companyId} />}
      {candidate?.conflict && <ConflictReview plan={candidate.conflict} kind={kind} headSeq={row?.head_seq ?? null} headRevisionUid={head?.uid} onClose={() => setCandidate(null)} />}
      {candidate?.result && <CandidateResult result={candidate.result} kind={kind} />}

      {st.kind === 'changed' && <ChangedPanel row={row} name={name} />}
      {(st.kind === 'read' || st.kind === 'unreadable' || st.kind === 'changed') && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-4">
            {st.kind === 'read' && (
              <UnitList kind={kind} units={st.read.document?.units || []} headSeq={row?.head_seq ?? null}
                leases={kind === 'legal_template' ? leases : null} leasesOff={leasesOff}
                onLease={kind === 'legal_template' ? async (clauseId, body) => {
                  try {
                    const res = await api.lease(assetUid, clauseId, body);
                    setLeases((m) => ({ ...m, [clauseId]: leaseAfter(res) }));
                  } catch (err) {
                    const r = refusalOf(err);
                    const after = r.lease ? leaseAfter({ ...r.lease, code: r.code }) : { state: 'refused', code: r.code };
                    if (after?.state === 'off') setLeasesOff(true);
                    setLeases((m) => ({ ...m, [clauseId]: after }));
                  }
                } : null} />
            )}
          </div>
          <div className="flex flex-col gap-4">
            <PinnedCard row={row} head={head} changed={st.kind === 'changed'} />
            <section className={CARD} aria-labelledby="hi-h">
              <h2 id="hi-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Earlier revisions</h2>
              <p className="mt-1"><NotServed reason="no route reads an asset’s revision history" pending="history read" /></p>
            </section>
            <WhereItWaits kind={kind} />
          </div>
        </div>
      )}

      {sheet === 'propose' && st.kind === 'read' && (
        <ProposeSheet assetUid={assetUid} kind={kind} name={name} head={head} headSeq={row?.head_seq ?? null} fences={fencesOf(leases)} opener={opener}
          onClose={() => setSheet(null)}
          onResult={(res) => { setSheet(null); setCandidate(res); if (res.result) reload(); }} />
      )}
      {sheet === 'adopt' && head && (
        <AdoptSheet assetUid={assetUid} name={name} head={head} headSeq={row?.head_seq ?? null} opener={opener} onClose={() => setSheet(null)}
          onAdopted={(res) => { setSheet(null); setAdopted(res); setCandidate(null); reload(); }} onReload={() => { setSheet(null); reload(); }} />
      )}
      {sheet === 'freeze' && st.kind === 'read' && (
        <FreezeSheet assetUid={assetUid} kind={kind} name={name} head={head} headSeq={row?.head_seq ?? null} source={sourceWords(row?.source_locator, row?.source_id)}
          tenantId={row?.tenant_id ?? null} companyId={companyId} opener={opener} onClose={() => setSheet(null)}
          onFrozen={(res) => { setSheet(null); setFrozen(res); }} onReload={() => { setSheet(null); reload(); }} />
      )}
      {sheet === 'confirm' && head && (
        <ConfirmSheet assetUid={assetUid} kind={kind} name={name} head={head} headSeq={row?.head_seq ?? null} fences={fencesOf(leases)}
          candidateDigest={candidate?.result?.digest || null} opener={opener} onClose={() => setSheet(null)}
          onConfirmed={(res) => { setSheet(null); setConfirmed(res); reload(); }} onReload={() => { setSheet(null); reload(); }} />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-11 · the pinned revision and the units

export function PinnedCard({ row, head, changed }) {
  return (
    <section className={CARD} aria-labelledby="pin-h" data-testid="drafting-pinned">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="pin-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Pinned revision</h2><HeadState kind={changed ? 'changed' : 'current'} /></div>
      <div className="mt-2">
        <Row k="Head">{row ? <><b className={MONO}>{row.head_seq}</b> · {headWords(row.head_seq)}</> : <NotServed reason="this asset is not in the list’s newest 50" />}</Row>
        <Row k="Head revision">{head ? <Uid>{head.uid}</Uid> : <NoneMark />}</Row>
        <Row k="Digest">{head ? <><Digest value={head.digest} /> <span className={SMALL}>first 8 of 64</span></> : <NoneMark />}</Row>
        <Row k="Source row">{sourceWords(row?.source_locator, row?.source_id) || <NotServed reason="read from the list, which does not hold this asset" />}</Row>
        <Row k="Domain row">{changed ? <span className={SMALL}>no longer reads as this head</span> : <span className={SMALL}>reads as this head</span>}</Row>
        <Row k="Approved by · when"><NotServed reason="no read route for the approval event" pending="approver read" /></Row>
      </div>
    </section>
  );
}

/** WG-11's units: in document order, each with its text and sensitive chips; a template's carry counsel reservations. */
export function UnitList({ kind, units, headSeq, leases, leasesOff, onLease }) {
  const k = kindOf(kind);
  const word = k ? k.units : ['unit', 'units'];
  return (
    <section className={`${CARD} p-0`} aria-labelledby="un-h" data-testid="drafting-units">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2"><h2 id="un-h" className="text-[15px] font-bold capitalize text-axal-ink dark:text-white">{word[1]}</h2><span className={SMALL}>{countWords(units.length, word[0], word[1])}{headSeq ? ` in head ${headSeq}` : ''}, in document order</span></div>
        <span className={SMALL}>Sensitive categories need a person’s review</span>
      </div>
      {units.length === 0 ? <p className={`border-t border-axal-hairline px-4 py-3 dark:border-gray-800 ${SMALL}`}><NoneMark /> The head holds no {word[1]}.</p> : (
        <ol className="flex flex-col">
          {units.map((u) => (
            <li key={u.id} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 border-t border-axal-hairline px-4 py-3 dark:border-gray-800">
              <span className={`${MONO} text-[12px] font-semibold text-axal-ink dark:text-gray-100`}>{unitLabel(u)}</span>
              <div className="flex min-w-0 flex-col gap-1">
                <span className={`whitespace-pre-wrap break-words text-[12px] ${u.text ? 'text-axal-ink dark:text-gray-100' : 'italic text-axal-muted dark:text-gray-400'}`}>{unitText(u)}</span>
                {u.sensitive?.length > 0 && <span className="flex flex-wrap gap-1">{u.sensitive.map((s) => <Sensitive key={s} category={s} />)}</span>}
              </div>
              {leases && <div className="col-start-2"><LeaseCell clauseId={u.id} lease={leases[u.id]} off={leasesOff} onLease={onLease} /></div>}
            </li>
          ))}
        </ol>
      )}
      {leases && (
        <p className={`border-t border-axal-hairline px-4 py-2 dark:border-gray-800 ${SMALL}`}>
          {leasesOff ? 'Reservations off on this deployment (the clause reservation switch is off). Candidates and Confirm publication do not ask for reservations while it is off. The owner switches clause reservations on.'
            : 'Counsel reservations: no route lists them, so this column shows only what you reserved here. A reservation lasts five minutes; renew it before it lapses. Your live reservations go with a candidate and Confirm publication.'}
        </p>
      )}
    </section>
  );
}

function LeaseCell({ clauseId, lease, off, onLease }) {
  const [busy, setBusy] = useState(false);
  const act = (body) => async () => { setBusy(true); try { await onLease(clauseId, body); } finally { setBusy(false); } };
  const small = `${BTN} md:min-h-[28px] md:px-2 md:text-[12px]`;
  if (off || lease?.state === 'off') return <span className={SMALL} data-testid="drafting-lease-off"><span aria-hidden="true">– </span>Reservations off</span>;
  const mine = lease?.state === 'mine' || lease?.state === 'renewed';
  return (
    <div className="flex flex-col items-start gap-1" data-testid="drafting-lease">
      {mine && <span className="text-[12px] text-emerald-800 dark:text-emerald-300"><span aria-hidden="true">{lease.state === 'renewed' ? '↻ ' : '● '}</span>{lease.state === 'renewed' ? 'Renewed until' : 'Reserved by you until'} <span className={MONO}>{clock(lease.expiresAt)}</span></span>}
      {lease?.state === 'busy' && <span className="text-[12px] text-amber-900 dark:text-amber-200"><span aria-hidden="true">◐ </span>Held by someone else until <span className={MONO}>{clock(lease.expiresAt)}</span> · user #{lease.userId ?? '—'} <Pending>holder name</Pending></span>}
      {lease?.state === 'released' && <span className={SMALL}><span aria-hidden="true">○ </span>Released</span>}
      {lease?.state === 'refused' && <span className="text-[12px] text-red-800 dark:text-red-300"><span aria-hidden="true">⦸ </span>Refused · <code className="text-[10px]">{lease.code}</code></span>}
      {!lease && <span className={SMALL}>Not reserved by you</span>}
      <span className="flex flex-wrap gap-1">
        {mine
          ? <><button type="button" className={small} disabled={busy} onClick={act({ op: 'renew', fence: lease.fence, ttlMs: LEASE_TTL_MS })}>Renew</button><button type="button" className={small} disabled={busy} onClick={act({ op: 'release', fence: lease.fence })}>Release</button></>
          : <button type="button" className={small} disabled={busy} onClick={act({ op: 'acquire', ttlMs: LEASE_TTL_MS })} aria-label={`Reserve ${clauseId}`}>Reserve</button>}
      </span>
    </div>
  );
}

function WhereItWaits({ kind }) {
  return (
    <section className={CARD} aria-labelledby="ww-h">
      <h2 id="ww-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Where a candidate waits <span className={SMALL}>by kind</span></h2>
      <ul className="mt-2 flex flex-col gap-2">
        {KINDS.map((x) => (
          <li key={x.key} className={`rounded-lg border p-2 text-[12px] ${x.key === kind ? 'border-emerald-300 dark:border-emerald-800' : 'border-axal-hairline dark:border-gray-800'}`}>
            <KindMark kind={x.key} /> <b className="text-axal-ink dark:text-gray-100">{x.waits}</b>
            <p className={SMALL}>{x.waitsHow}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-13 · Changed outside WorkGraph, Adopt current and its result

export function ChangedPanel({ row, name }) {
  return (
    <section role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="drafting-changed-panel">
      <p className="text-[14px] font-bold"><span aria-hidden="true">△ </span>{name} changed outside WorkGraph.</p>
      <p className="mt-1 text-[12px]">A save on its own screen moved the record{row?.head_seq ? `; it no longer reads as head ${row.head_seq}` : ''}. Drafting and freezing are refused until a person adopts the current row.</p>
      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-amber-200 bg-white p-3 dark:border-amber-900 dark:bg-gray-900">
          <p className="text-[12px] font-bold text-axal-ink dark:text-white">Head {row?.head_seq ?? ''} · pinned</p>
          <Row k="Revision">{row?.head_revision_uid ? <Uid>{row.head_revision_uid}</Uid> : <NotServed reason="this asset is not in the list’s newest 50" />}</Row>
          <Row k="Digest">{row?.digest ? <Digest value={row.digest} /> : <NoneMark />}</Row>
          <Row k="Source row">{sourceWords(row?.source_locator, row?.source_id) || <NoneMark />}</Row>
        </div>
        <div className="rounded-lg border border-amber-200 bg-white p-3 dark:border-amber-900 dark:bg-gray-900">
          <p className="text-[12px] font-bold text-axal-ink dark:text-white">Current row · saved outside WorkGraph</p>
          <Row k="Version · digest"><NotServed reason="known after Adopt current; the read refuses with “stale revision” and returns no row" pending="current row on the stale read" /></Row>
          <Row k="Saved by · when"><NotServed reason="no read serves it" pending="saver read" /></Row>
        </div>
      </div>
    </section>
  );
}

export function AdoptResult({ result }) {
  const inv = result.invalidatedApprovals || [];
  return (
    <section className={CARD} aria-labelledby="ad-h" data-testid="drafting-adopt-result">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="ad-h" className="text-[15px] font-bold text-axal-ink dark:text-white">{result.adopted ? 'Adopted' : 'Already the head'}</h2><HeadState kind="current" /></div>
      <div className="mt-2">
        <Row k="New head"><Uid>{result.headRevisionUid}</Uid></Row>
        {result.adopted && <Row k="Previous head">{result.previousRevisionUid ? <Uid>{result.previousRevisionUid}</Uid> : <NoneMark />}</Row>}
        <Row k="Digest"><Digest value={result.digest} /></Row>
        {result.adopted && <Row k="Request">{result.replayed ? 'a replay of an earlier identical request: nothing new was written' : 'applied now'}</Row>}
        {!result.adopted && <Row k="Outcome">The domain row already reads as the head. Nothing was written.</Row>}
      </div>
      {result.adopted && (
        <div className="mt-3">
          <p className="text-[12px] font-bold text-axal-ink dark:text-white">Approvals invalidated · {inv.length}</p>
          {inv.length === 0 ? <p className={SMALL}><NoneMark /> No approval named the previous head.</p> : (
            <ul className="mt-1 flex flex-col gap-1">{inv.map((a, i) => <li key={`${a.approvalRef}-${i}`} className="flex flex-wrap items-center gap-2 text-[12px]"><code className="font-mono text-[11px]">{a.approvalRef}</code>{a.approvalDigest ? <Digest value={a.approvalDigest} /> : <StateChip kind="not_recorded" />}<span className={SMALL}>approved digest</span></li>)}</ul>
          )}
          <p className="mt-2 flex flex-wrap items-center gap-1 text-[12px]"><b className="text-axal-ink dark:text-white">Exports that pinned the previous head</b> <NotServed reason="no route lists the manifests that pin an asset; each reads Reapproval required on the release page" pending="manifests by asset" /></p>
        </div>
      )}
    </section>
  );
}

function AdoptSheet({ assetUid, name, head, headSeq, opener, onClose, onAdopted, onReload }) {
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('drafting-adopt'));
  const submit = async (e) => {
    e.preventDefault();
    if (!reviewed || busy) return;
    setBusy(true); setRefusal(null);
    try { onAdopted(await api.adopt(assetUid, { headRevisionUid: head.uid, idempotencyKey: key.current })); } catch (err) { setRefusal(refusalOf(err)); setBusy(false); }
  };
  return (
    <Sheet title={`Adopt current · ${name}`} label="Adopt the current domain row" width={560} testId="drafting-adopt-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-3 px-5 py-4">
        <p className="text-[13px] text-axal-ink dark:text-gray-100">This is your approval of the exact units of the record as it reads now. It becomes the next head, and every approval of {headSeq ? `head ${headSeq}` : 'the current head'} (digest <code className="font-mono">{head.digest?.slice(0, 8)}</code>) stops counting. Exports that pinned it will need reapproval.</p>
        <label className="flex min-h-[44px] items-center gap-2 text-[13px] text-axal-ink dark:text-gray-100"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} data-testid="drafting-adopt-reviewed" />I reviewed the current record on its own screen.</label>
        <p className={SMALL}>Asks for your two-step code if your last check has lapsed.</p>
        <p className={SMALL}>Expected head: {headSeq ? `${headSeq} ` : ''}<Uid>{head.uid}</Uid>. If it moved, nothing is written.</p>
        <Refusal refusal={refusal?.currentHead ? { ...refusal, message: refusal.message } : refusal} onReload={onReload} />
        {refusal?.currentHead && <p className={SMALL}>Current head <Uid>{refusal.currentHead}</Uid>. Read it again before adopting.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={!reviewed || busy} data-testid="drafting-adopt-submit">{busy ? 'Adopting…' : 'Adopt current'}</button>
        </div>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-11B · Propose a candidate; WG-12 · conflict review; WG-16C · no conflicts

function ProposeSheet({ assetUid, kind, name, head, headSeq, fences, opener, onClose, onResult }) {
  const [ours, setOurs] = useState('');
  const [theirs, setTheirs] = useState('');
  const [oursRef, setOursRef] = useState('');
  const [theirsRef, setTheirsRef] = useState('');
  const [jurisdiction, setJurisdiction] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('drafting-candidate'));
  useEffect(() => { key.current = newKey('drafting-candidate'); }, [ours, theirs, oursRef, theirsRef, jurisdiction]);
  const k = kindOf(kind);
  const po = parseDraft(kind, ours), pt = parseDraft(kind, theirs);
  const refOk = (s) => /^\S.{0,149}$/.test(s.trim()) && s.trim().length <= 150;
  const jurOk = kind !== 'legal_template' || /^[A-Za-z][A-Za-z0-9 _.-]{0,39}$/.test(jurisdiction.trim());
  const ready = po.ok && pt.ok && refOk(oursRef) && refOk(theirsRef) && jurOk;
  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setRefusal(null);
    try {
      const res = await api.propose(assetUid, { headRevisionUid: head.uid, ours: po.value, theirs: pt.value,
        contributors: { ours: oursRef.trim(), theirs: theirsRef.trim() }, jurisdiction: kind === 'legal_template' ? jurisdiction.trim() : undefined,
        fences, idempotencyKey: key.current });
      onResult({ result: res });
    } catch (err) {
      const r = refusalOf(err);
      if (r.code === 'merge_conflict' && r.plan) { onResult({ conflict: r.plan }); return; }
      setRefusal(r); setBusy(false);
    }
  };
  const area = (label, value, set, parsed, ref, setRef, id) => (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={`${id}-d`} className="text-[12px] font-semibold text-axal-ink dark:text-gray-100">{label} · paste a draft</label>
      <textarea id={`${id}-d`} rows={8} value={value} onChange={(e) => set(e.target.value)} className={`${INPUT} min-h-[160px] py-2 font-mono text-[12px]`} data-testid={`drafting-${id}`} />
      {value && !parsed.ok && <span className="text-[11px] text-red-800 dark:text-red-300">{parsed.problem}</span>}
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">Contributor ref<input className={INPUT} value={ref} onChange={(e) => setRef(e.target.value)} data-testid={`drafting-${id}-ref`} /></label>
    </div>
  );
  return (
    <Sheet title={`Propose a candidate · ${name}`} label="Propose a drafting candidate" width={760} testId="drafting-propose-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-3 px-5 py-4">
        <p className={SMALL}>Two drafts against {headSeq ? `head ${headSeq} ` : 'the head '}<Uid>{head.uid}</Uid>. The merge runs on the server; nothing is published. {k?.key === 'pitch_deck' ? 'A deck candidate waits as a proposal for the founder’s Keep or Discard.' : k?.key === 'legal_template' ? 'A template candidate waits for counsel as a research draft.' : 'An offer candidate is not stored: the plan comes back and the partner saves the next version.'}</p>
        <p className={SMALL}>{kind === 'pitch_deck' ? 'A deck draft is its slides as a JSON array.' : kind === 'offer' ? 'An offer draft is a JSON object: price_cents, change_summary, note.' : 'A template draft is its markdown text.'}</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {area('Ours', ours, setOurs, po, oursRef, setOursRef, 'ours')}
          {area('Theirs', theirs, setTheirs, pt, theirsRef, setTheirsRef, 'theirs')}
        </div>
        {kind === 'legal_template' && (
          <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">Jurisdiction<input className={INPUT} value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} data-testid="drafting-jurisdiction" /><span className={`font-normal ${SMALL}`}>One research draft per template and jurisdiction; a second is refused, never overwritten.</span></label>
        )}
        <p className={SMALL}>Asks for your two-step code if your last check has lapsed{kind === 'legal_template' ? ` · ${countWords(Object.keys(fences).length, 'clause reservation', 'clause reservations')} of yours go with the request` : ''}.</p>
        <Refusal refusal={refusal} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={!ready || busy} data-testid="drafting-propose-submit">{busy ? 'Proposing…' : 'Propose candidate'}</button>
        </div>
      </form>
    </Sheet>
  );
}

function Counts({ plan }) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="drafting-counts">
      {outcomeCounts(plan).map((g) => (
        <li key={g.key} className="flex flex-col items-start gap-0.5 rounded-lg border border-axal-hairline p-2 dark:border-gray-800">
          <Outcome group={g} />
          <b className={`${MONO} text-[18px] text-axal-ink dark:text-white`}>{g.n}</b>
          <span className={SMALL}>{g.words}</span>
        </li>
      ))}
    </ul>
  );
}

const SIDES = [['base', 'Base'], ['ours', 'Ours'], ['theirs', 'Theirs']];

function ConflictCard({ c, headSeq }) {
  const [tab, setTab] = useState('base');
  const side = (key) => {
    const u = c[key];
    return u ? <span className={`whitespace-pre-wrap break-words text-[12px] ${u.text ? 'text-axal-ink dark:text-gray-100' : 'italic text-axal-muted dark:text-gray-400'}`}>{unitText(u)}</span> : <NoneMark>Absent</NoneMark>;
  };
  return (
    <article className="rounded-xl border border-red-200 p-3 dark:border-red-900" data-testid="drafting-conflict" aria-labelledby={`cf-${c.unitId}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <b id={`cf-${c.unitId}`} className="text-[13px] text-axal-ink dark:text-white">{c.label}</b>
        <Outcome outcome="conflict" /><Reason reason={c.reason} />{c.sensitive.map((s) => <Sensitive key={s} category={s} />)}
        {c.personDecides && <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-gray-900 px-2 py-0.5 text-[11px] font-bold text-gray-900 dark:border-gray-100 dark:text-gray-100" data-testid="drafting-person-decides"><span aria-hidden="true">✋</span>A person decides</span>}
      </div>
      <div className="mt-2 hidden grid-cols-3 gap-2 md:grid">
        {SIDES.map(([key, label]) => <div key={key} className="min-w-0 rounded-lg bg-gray-50 p-2 dark:bg-gray-800/60"><p className={`${SMALL} font-semibold`}>{label}{key === 'base' && headSeq ? ` · head ${headSeq}` : ''}</p>{side(key)}</div>)}
      </div>
      <div className="mt-2 md:hidden">
        <div role="tablist" aria-label={`${c.label} versions`} className="flex gap-1">
          {SIDES.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={`min-h-[44px] flex-1 rounded-lg border text-[12px] font-semibold ${FOCUS} ${tab === key ? 'border-emerald-700 text-axal-ink dark:border-emerald-400 dark:text-white' : 'border-axal-hairline text-axal-muted dark:border-gray-700 dark:text-gray-400'}`}>{label}</button>)}
        </div>
        <div role="tabpanel" className="mt-2 rounded-lg bg-gray-50 p-2 dark:bg-gray-800/60">{side(tab)}</div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2" role="radiogroup" aria-label={`Pick for ${c.label}`} aria-disabled="true">
        <span className={SMALL}>Pick</span>
        {SIDES.map(([key, label]) => <span key={key} role="radio" aria-checked="false" aria-disabled="true" className="inline-flex min-h-[44px] items-center rounded-lg border border-dashed border-axal-hairline px-3 text-[12px] text-axal-muted opacity-60 md:min-h-[28px] dark:border-gray-700 dark:text-gray-400">{label}</span>)}
        <span className={SMALL}>{c.personDecides ? 'no pick: sensitive units are for a person' : 'no pick yet'}</span><Pending>pick route</Pending>
      </div>
    </article>
  );
}

/** WG-12: the refused candidate's plan. Nothing was stored; no pick is submitted from here (no route takes one). */
export function ConflictReview({ plan, kind, headSeq, headRevisionUid, onClose }) {
  const conflicts = conflictsOf(plan);
  const total = Object.keys(plan?.outcomes || {}).length;
  const k = kindOf(kind);
  const word = k ? k.units : ['unit', 'units'];
  const settled = outcomeCounts(plan).filter((g) => g.key !== 'conflict' && g.n > 0);
  const review = plan?.review || [];
  const decide = conflicts.filter((c) => c.personDecides);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="cr-h" data-testid="drafting-conflict-review">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="cr-h" className="text-[18px] font-extrabold text-axal-ink dark:text-white">Conflict review</h2>{onClose && <button type="button" className={BTN} onClick={onClose}>Close review</button>}</div>
      <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-3 text-[13px] text-red-950 dark:border-red-800 dark:bg-red-950 dark:text-red-100">
        <p className="font-bold"><span aria-hidden="true">✕ </span>{conflicts.length} of {countWords(total, word[0], word[1])} in conflict in this candidate.</p>
        <p className="mt-0.5 text-[12px]">Merge conflict: the server stored no candidate and no WorkGraph revision.{decide.length ? ` ${decide.length === 1 ? 'One is' : `${decide.length} are`} sensitive (${decide.map((c) => c.label).join(', ')}): a person decides ${decide.length === 1 ? 'it' : 'those'}.` : ''} Base is {headSeq ? `head ${headSeq} ` : 'the head '}{headRevisionUid && <Uid>{headRevisionUid}</Uid>}.{plan?.requiresHumanConfirmation ? ' Needs a person’s confirmation.' : ''}</p>
      </div>
      <Counts plan={plan} />
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-3">{conflicts.map((c) => <ConflictCard key={c.unitId} c={c} headSeq={headSeq} />)}</div>
        <aside className={CARD} aria-label="Eadwyn">
          <p className="text-[13px] font-bold text-axal-ink dark:text-white"><span aria-hidden="true">E </span>Eadwyn · conflict explanations</p>
          <p className="mt-1"><NotServed reason="no route explains a conflict or proposes a pick" pending="Eadwyn explanation route" /></p>
          <p className={`mt-1 ${SMALL}`}>Eadwyn never picks a sensitive unit and never submits.</p>
        </aside>
      </div>
      <details className={CARD}>
        <summary className={`min-h-[44px] cursor-pointer text-[13px] font-semibold text-axal-ink md:min-h-0 dark:text-white ${FOCUS}`}>Merged and unchanged · {countWords(total - conflicts.length, word[0], word[1])}</summary>
        <p className={`mt-1 ${SMALL}`}>{settled.length ? settled.map((g) => `${g.label} ${g.n}`).join(' · ') : 'None'}</p>
      </details>
      <details className={CARD}>
        <summary className={`min-h-[44px] cursor-pointer text-[13px] font-semibold text-axal-ink md:min-h-0 dark:text-white ${FOCUS}`}>Review items · {review.length}</summary>
        {review.length ? <ul className="mt-1 flex flex-col gap-1">{review.map((r) => <li key={r.unitId} className="flex flex-wrap items-center gap-1 text-[12px]"><span className={MONO}>{r.unitId}</span>{(r.categories || []).map((s) => <Sensitive key={s} category={s} />)}</li>)}</ul> : <p className={SMALL}><NoneMark /></p>}
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={PRIMARY} disabled aria-disabled="true" data-testid="drafting-submit-combined">Submit combined revision</button>
        <Pending>submit route (chooseVariant has none)</Pending>
        <span className={SMALL}>{countWords(conflicts.length, `${word[0]} still needs`, `${word[1]} still need`)} a pick. Propose again with the drafts reconciled.</span>
      </div>
    </section>
  );
}

/** WG-16C: a candidate with no conflicts, stored where its kind waits (or, for an offer, returned only). */
export function CandidateResult({ result, kind }) {
  const plan = result.plan;
  const k = kindOf(kind);
  const review = plan?.review || [];
  return (
    <section className={CARD} aria-labelledby="cd-h" data-testid="drafting-candidate">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="cd-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Candidate · no conflicts</h2><span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"><span aria-hidden="true">✓</span>Ready for a person’s confirmation</span></div>
      <div className="mt-2"><Counts plan={plan} /></div>
      <div className="mt-2">
        <Row k="Candidate digest"><Digest value={result.digest} /></Row>
        <Row k="Revision written">{result.stored ? <Uid>{result.stored.revisionUid}</Uid> : <NoneMark>None · not stored</NoneMark>}</Row>
        <Row k="Waits as">{result.stored ? <>{k?.waits || 'Stored'} <span className={SMALL}>{sourceWords(result.stored.source?.locator, result.stored.source?.id) || ''}</span></> : (k?.waitsHow || 'Not stored')}</Row>
        <Row k="Review items">{review.length ? <span className="flex flex-wrap gap-1">{review.map((r) => <span key={r.unitId} className="inline-flex items-center gap-1"><span className={MONO}>{r.unitId}</span>{(r.categories || []).map((s) => <Sensitive key={s} category={s} />)}</span>)}</span> : <NoneMark />}</Row>
      </div>
      <p className={`mt-2 ${SMALL}`}>The head moves only when a person confirms the saved version (Confirm publication), at the digest they approved.</p>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-14 · Freeze this revision and the frozen export

function FreezeSheet({ assetUid, kind, name, head, headSeq, source, tenantId, companyId, opener, onClose, onFrozen, onReload }) {
  const k = kindOf(kind);
  const lines = useRead(() => (tenantId && companyId ? releaseAdminApi.lines({ tenantId, companyId }) : Promise.reject({ status: 0, code: 'no_scope' })), [tenantId, companyId]);
  const lineList = lines.read?.lines || null;
  const linesOff = lines.error?.code === 'release_admin_off';
  const [line, setLine] = useState('');
  const [role, setRole] = useState(k?.role || 'component');
  const [partial, setPartial] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('drafting-freeze'));
  useEffect(() => { key.current = newKey('drafting-freeze'); }, [line, role, partial]);
  const roleOk = /^[a-z][a-z0-9_]{0,39}$/.test(role);
  const ready = !lineProblem(line) && roleOk;
  const submit = async (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setRefusal(null);
    try {
      const res = await api.freeze(assetUid, { headRevisionUid: head.uid, approvedDigest: head.digest, lineAssetUid: line.trim(), role, profile: k?.profile, partial, idempotencyKey: key.current });
      onFrozen({ ...res, lineAssetUid: line.trim() });
    } catch (err) { setRefusal(refusalOf(err)); setBusy(false); }
  };
  return (
    <Sheet title={`Freeze ${headSeq ? `head ${headSeq}` : 'the head'} · ${name}`} label="Freeze the approved head" width={640} testId="drafting-freeze-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-3 px-5 py-4">
        <div>
          <Row k="Head being frozen">{headSeq ? <b className={MONO}>{headSeq} </b> : null}<Uid>{head.uid}</Uid></Row>
          <Row k="Approved digest"><Digest value={head.digest} /> <span className={SMALL}>the head’s digest</span></Row>
          <Row k="Source row">{source || <StateChip kind="not_recorded" />}</Row>
        </div>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-[12px] font-semibold text-axal-ink dark:text-gray-100">Release line</legend>
          {lineList && lineList.length > 0 && (
            <div className="flex flex-col gap-1" role="radiogroup" aria-label="Release line">
              {lineList.map((l) => (
                <label key={l.lineAssetUid} className="flex min-h-[44px] items-center gap-2 rounded-lg border border-axal-hairline px-3 text-[13px] text-axal-ink md:min-h-[34px] dark:border-gray-700 dark:text-gray-100">
                  <input type="radio" name="line" value={l.lineAssetUid} checked={line === l.lineAssetUid} onChange={() => setLine(l.lineAssetUid)} />
                  <b>{l.lineName || 'Unnamed line'}</b><span className={SMALL}>audience {l.audience}</span>
                </label>
              ))}
              <span className={SMALL}>Lines come from the release page; they cannot be made here.</span>
            </div>
          )}
          {lineList && lineList.length === 0 && (
            <p className={SMALL} data-testid="drafting-no-line"><NoneMark>0 lines</NoneMark> No release line in this company yet. Lines are made on the release page, not here, and freezing waits until one exists. <Link to="/admin/platform/releases" className={`font-semibold text-emerald-800 hover:underline dark:text-emerald-300 ${FOCUS}`}>Open the release page</Link></p>
          )}
          {!lineList && (
            <>
              {lines.error && <p className={SMALL}>{linesOff ? <StateChip kind="refused" label="Release admin off" /> : <StateChip kind="unavailable" label="Release lines · Unavailable" />} {linesOff ? 'Release lines are not listed while release admin is off. The owner switches it on.' : 'The line list could not be read; this is not a claim that none exists.'} Paste a line id of this company instead.</p>}
              {!lines.error && <p className={SMALL}>Reading release lines…</p>}
              <input className={INPUT} value={line} onChange={(e) => setLine(e.target.value)} placeholder="Release line id" aria-label="Release line id" data-testid="drafting-line-input" />
            </>
          )}
        </fieldset>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">Role<input className={INPUT} value={role} onChange={(e) => setRole(e.target.value)} />{!roleOk && <span className="font-normal text-red-800 dark:text-red-300">Lower-case letters, digits and underscores.</span>}</label>
          <div className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">Profile<span className={`${INPUT} flex items-center bg-gray-50 dark:bg-gray-900`}>{PROFILE_WORDS[k?.profile] || k?.profile}</span><span className={`font-normal ${SMALL}`}>The one profile a {k?.label.toLowerCase()} may declare.</span></div>
        </div>
        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="text-[12px] font-semibold text-axal-ink dark:text-gray-100">Package</legend>
          {[[false, 'Full'], [true, 'Partial']].map(([v, label]) => <label key={label} className="inline-flex min-h-[44px] items-center gap-2 text-[13px] text-axal-ink md:min-h-[30px] dark:text-gray-100"><input type="radio" name="package" checked={partial === v} onChange={() => setPartial(v)} />{label}</label>)}
          <span className={SMALL}>A full package may not drop a piece the line’s published release has.</span>
        </fieldset>
        <p className="rounded-lg border border-axal-hairline p-2 text-[12px] text-axal-ink dark:border-gray-700 dark:text-gray-200">Freezing does not publish or sign. It writes a manifest that pins this exact revision{kind === 'pitch_deck' ? ' and the media revisions the deck embeds' : ''}. Publication stays on the release page.</p>
        <p className={SMALL}>Asks for your two-step code if your last check has lapsed. Try again sends the same request key, so it cannot freeze twice.</p>
        <Refusal refusal={refusal} onReload={onReload} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={!ready || busy} data-testid="drafting-freeze-submit">{busy ? 'Freezing…' : 'Freeze this revision'}</button>
        </div>
      </form>
    </Sheet>
  );
}

/** WG-14's result, from the freeze answer: the manifest, the pinned revision and every media revision pinned beside it. */
export function FreezeResult({ result, tenantId, companyId }) {
  const media = result.media || [];
  return (
    <section className={CARD} aria-labelledby="fz-h" data-testid="drafting-frozen">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="fz-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Frozen export</h2><span className={SMALL}>{result.replayed ? 'a replay: the same manifest as before, nothing new written' : 'frozen now'}</span></div>
      <div className="mt-2 grid grid-cols-1 gap-x-6 md:grid-cols-2">
        <div>
          <Row k="Manifest"><Uid>{result.manifestUid}</Uid></Row>
          <Row k="Manifest digest"><Digest value={result.digest} /></Row>
          <Row k="Base manifest">{result.baseManifestUid ? <Uid>{result.baseManifestUid}</Uid> : <NoneMark>None · the line’s first</NoneMark>}</Row>
        </div>
        <div>
          <Row k="Pins revision"><Uid>{result.pinned?.revisionUid}</Uid></Row>
          <Row k="Pinned digest"><Digest value={result.pinned?.digest} /></Row>
          <Row k="Source row">{sourceWords(result.pinned?.source?.locator, result.pinned?.source?.id) || <StateChip kind="not_recorded" />}</Row>
        </div>
      </div>
      <div className="mt-3">
        <p className="text-[12px] font-bold text-axal-ink dark:text-white">Media versions pinned beside it · {media.length}</p>
        {media.length === 0 ? <p className={SMALL}><NoneMark /> The frozen revision embeds no WorkGraph media.</p> : (
          <>
            <table className="mt-1 hidden w-full border-collapse md:table" data-testid="drafting-media">
              <thead><tr>{['Media asset', 'Revision', 'Kind', 'Digest', 'Size', 'Embedded in'].map((h) => <th key={h} scope="col" className={HEAD}>{h}</th>)}</tr></thead>
              <tbody>{media.map((m) => (
                <tr key={m.revisionUid}>
                  <td className={CELL}><Uid>{m.assetUid}</Uid></td>
                  <td className={CELL}><Uid>{m.revisionUid}</Uid></td>
                  <td className={CELL}>{m.kind}<div className={SMALL}>{m.mediaProfile}</div></td>
                  <td className={CELL}><Digest value={m.digest} /></td>
                  <td className={`${CELL} ${MONO}`}>{bytesWords(m.byteLength)}</td>
                  <td className={CELL}>{(m.units || []).length ? (m.units || []).map((u) => unitLabel({ id: u, kind: 'card_area' })).join(' · ') : <StateChip kind="not_recorded" />}</td>
                </tr>
              ))}</tbody>
            </table>
            <ul className="mt-1 flex flex-col gap-2 md:hidden">{media.map((m) => (
              <li key={m.revisionUid} className="rounded-lg border border-axal-hairline p-2 text-[12px] dark:border-gray-800"><Uid>{m.revisionUid}</Uid> · {m.kind} · {bytesWords(m.byteLength)}<div><Digest value={m.digest} /></div></li>
            ))}</ul>
          </>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {['PDF', 'DOCX', 'PPTX'].map((f) => <button key={f} type="button" className={BTN} disabled aria-disabled="true"><span aria-hidden="true">⤓ </span>Download {f}</button>)}
        <span className={SMALL}>Not rendered yet</span><Pending>render</Pending>
      </div>
      <p className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
        <span className={SMALL}>Status, missing approvals and publication are on the release page.</span>
        <Link to={releasePageFor({ lineAssetUid: result.lineAssetUid, manifestUid: result.manifestUid, tenantId, companyId })} className={`font-semibold text-emerald-800 hover:underline dark:text-emerald-300 ${FOCUS}`} data-testid="drafting-open-release">Open on the release page ›</Link>
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Confirm publication (WG-15's action, on this page)

function ConfirmSheet({ assetUid, kind, name, head, headSeq, fences, candidateDigest, opener, onClose, onConfirmed, onReload }) {
  const k = kindOf(kind);
  const [publishedId, setPublishedId] = useState('');
  const [digest, setDigest] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('drafting-confirm'));
  useEffect(() => { key.current = newKey('drafting-confirm'); }, [publishedId, digest]);
  const problem = confirmProblem({ publishedId, digest });
  const submit = async (e) => {
    e.preventDefault();
    if (problem || busy) return;
    setBusy(true); setRefusal(null);
    try {
      onConfirmed(await api.confirm(assetUid, { headRevisionUid: head.uid, approvedDigest: digest.trim(), publishedId: publishedId.trim(), fences, idempotencyKey: key.current }));
    } catch (err) { setRefusal(refusalOf(err)); setBusy(false); }
  };
  return (
    <Sheet title={`Confirm publication · ${name}`} label="Confirm a saved domain version" width={560} testId="drafting-confirm-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-3 px-5 py-4">
        <p className="text-[13px] text-axal-ink dark:text-gray-100">Records a version saved on its own screen ({k?.key === 'pitch_deck' ? 'the founder’s Keep' : k?.key === 'legal_template' ? 'counsel’s publication' : 'the partner’s quote save'}) as the next head, at the digest you approved. A different digest is refused and nothing is written.</p>
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">{k?.publishedLabel || 'Saved version id'}<input className={INPUT} inputMode="numeric" value={publishedId} onChange={(e) => setPublishedId(e.target.value)} data-testid="drafting-published-id" /><span className={`font-normal ${SMALL}`}>{k?.publishedHelp}</span></label>
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">Digest you approved<input className={`${INPUT} font-mono text-[12px]`} value={digest} onChange={(e) => setDigest(e.target.value)} data-testid="drafting-approved-digest" /></label>
        <div className="flex flex-wrap items-center gap-2">
          {candidateDigest
            ? <button type="button" className={BTN} onClick={() => setDigest(candidateDigest)} data-testid="drafting-use-candidate">Use the candidate digest you reviewed here</button>
            : <span className={SMALL}>No candidate was proposed on this page.</span>}
          <span className="inline-flex items-center gap-1"><NotServed reason="no read serves a saved version’s digest" pending="saved version digest" /></span>
        </div>
        <p className={SMALL}>Asks for your two-step code if your last check has lapsed. Expected head: {headSeq ? `${headSeq} ` : ''}<Uid>{head.uid}</Uid>{kind === 'legal_template' ? ` · ${countWords(Object.keys(fences).length, 'clause reservation', 'clause reservations')} of yours go with the request` : ''}.</p>
        {(publishedId || digest) && problem && <p className="text-[11px] text-red-800 dark:text-red-300">{problem}</p>}
        <Refusal refusal={refusal} onReload={onReload} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={!!problem || busy} data-testid="drafting-confirm-submit">{busy ? 'Confirming…' : 'Confirm publication'}</button>
        </div>
      </form>
    </Sheet>
  );
}

export function ConfirmResult({ result }) {
  const inv = result.impact?.invalidatedApprovals || [];
  return (
    <section className={CARD} aria-labelledby="cf-h" data-testid="drafting-confirm-result">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="cf-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Publication confirmed{result.headSeq ? ` · head ${result.headSeq}` : ''}</h2><HeadState kind="current" /></div>
      <div className="mt-2">
        <Row k="New head"><Uid>{result.revisionUid}</Uid></Row>
        <Row k="Previous head">{result.previousRevisionUid ? <Uid>{result.previousRevisionUid}</Uid> : <NoneMark />}</Row>
        <Row k="Request">{result.replayed ? 'a replay of an earlier identical request: nothing new was written' : 'applied now'}</Row>
        <Row k="Approvals invalidated">{inv.length ? countWords(inv.length, 'approval', 'approvals') : <NoneMark />}</Row>
      </div>
    </section>
  );
}
