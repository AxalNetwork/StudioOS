import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sheet, Unrecorded, Unreadable } from '../../../ui';
import { releaseAdminApi as api } from '../../../lib/api/releaseAdmin.js';
import {
  CARD, HEAD, CELL, SMALL, FOCUS, BTN, PRIMARY, INPUT, TONE, useRead, Header, Tabs, Foot, Off, Refused, Skeleton, Uid, Digest,
  Audience, Empty, Refusal,
} from './releaseParts';
import {
  BASE_PATH, scopeSearch, scopeName, countWords, shortDigest, personName, stamp, readState, refusalOf, newKey,
  requirementLabel, authorityLabel, profileLabel, pieceStatusOf, REASON_LABELS, RENDER_GAP_LABELS, NOT_COUNTED_LABELS, usd,
  blockersOf, canPublish, targetLabel, TARGET_HINTS, MAX_TARGETS, refProblem, targetsProblem, webhookChoices,
  TAKEDOWN_REASONS, reasonLabel, evidenceProblem, takedownInput,
} from './releasesModel';

/**
 * HQ › Platform › Releases › one release (D5585 part 24, #5585, #8608): board WG-23 of the "WorkGraph Release
 * Administration and Review" canvas (D5580-p7), with Publish (WG-23B) and Take down (WG-23C), at
 * `/admin/platform/releases/lines/:line/releases/:release`. Super Admin, HQ only.
 *
 * It reads the release's evaluation (every pinned piece, what it owes, the decisions, the takedowns, the targets it may
 * publish to and who may take it down) and its line (the pointer a publication expects). What the release still lacks is
 * listed in the order the publication checks it, and Publish opens only when nothing is lacking; the server still decides,
 * and its refusal is shown word for word. A takedown names the digest you saw and an authority you hold here: being a
 * Super Admin grants none. Ids and digests only, never a preview of a piece.
 */

const PILL = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold';

export default function ReleaseView({ scope, scopes, lineUid, manifestUid, switches, statusError }) {
  const key = [scope?.tenantId, scope?.companyId, lineUid, manifestUid];
  const rel = useRead(() => (scope ? api.release(scope, manifestUid) : Promise.resolve(null)), key);
  const line = useRead(() => (scope ? api.line(scope, lineUid) : Promise.resolve(null)), key);
  const st = readState(rel.read, rel.error);
  const lineRead = line.read || null;
  const [sheet, setSheet] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const publishRef = useRef(null), takedownRef = useRef(null);
  const release = st.kind === 'read' ? st.read.release : null;
  const lineName = lineRead?.lineName || lineUid;
  const linePath = `${BASE_PATH}/lines/${encodeURIComponent(lineUid)}${scopeSearch(scope)}`;
  const close = () => setSheet(null);
  const reload = () => { rel.reload(); line.reload(); };
  const done = (o) => { setSheet(null); setOutcome(o); reload(); };
  const gate = publishGate(release, lineRead, line.error);
  const title = <h1 className="flex flex-wrap items-center gap-2 text-[22px] font-extrabold text-axal-ink dark:text-white">Release <Uid>{manifestUid}</Uid></h1>;
  return (
    <>
      <Header scope={scope} scopes={scopes} switches={switches} statusError={statusError} title={title}
        trail={[{ label: lineName, to: linePath }, { label: 'Release' }]} sub={subOf(release, lineRead, scope)}>
        {release && (
          <div className="flex flex-col items-start gap-1 md:items-end">
            <div className="flex flex-wrap gap-2">
              <button ref={takedownRef} type="button" className={BTN} onClick={() => setSheet('takedown')} data-testid="release-takedown">Take down…</button>
              <button ref={publishRef} type="button" className={PRIMARY} onClick={() => setSheet('publish')} disabled={!gate.open} data-testid="release-publish">Publish</button>
            </div>
            {!gate.open && <span className={SMALL} data-testid="release-publish-why">{gate.why}</span>}
          </div>
        )}
      </Header>
      <Tabs scope={scope} />
      {outcome && <Outcome outcome={outcome} onDismiss={() => setOutcome(null)} />}
      <ReleaseContent scope={scope} state={st} error={rel.error} onRetry={rel.reload} lineUid={lineUid} />
      {release && (
        <p className="text-[13px]">
          <Link to={`/admin/platform/releases/outbox${scopeSearch(scope)}${scope ? '&' : '?'}release=${encodeURIComponent(release.manifestUid)}`} className={`font-semibold text-emerald-800 hover:underline dark:text-emerald-300 ${FOCUS}`} data-testid="release-outbox-link">Outbox rows for this release ›</Link>
        </p>
      )}
      {sheet === 'publish' && release && lineRead && (
        <PublishSheet scope={scope} read={st.read} line={lineRead} opener={publishRef} onClose={close} onDone={done} onReload={() => { close(); reload(); }} />
      )}
      {sheet === 'takedown' && release && (
        <TakedownSheet scope={scope} read={st.read} opener={takedownRef} onClose={close} onDone={done} onReload={() => { close(); reload(); }} />
      )}
    </>
  );
}

/** Whether Publish opens, and why not in words. The line's pointer is needed: a publication names the one it expects. */
export function publishGate(release, lineRead, lineError) {
  if (!release) return { open: false, why: '' };
  if (release.published) return { open: false, why: 'This release is what the line’s pointer names now.' };
  if (blockersOf(release).length) return { open: false, why: 'Publish opens when nothing below is lacking.' };
  if (lineError) return { open: false, why: 'Publish needs the line’s pointer, and the line could not be read.' };
  if (!lineRead) return { open: false, why: 'Reading the line’s pointer…' };
  return { open: canPublish(release), why: '' };
}

function subOf(release, lineRead, scope) {
  if (!release) return `One release of ${scopeName(scope)}.`;
  const item = (lineRead?.manifests || []).find((m) => m.manifestUid === release.manifestUid);
  const by = personName(lineRead?.people, release.authorUserId);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Audience value={release.audience} />
      <span>Digest <Digest value={release.digest} /></span>
      <span>· base {release.baseManifestUid ? <Uid>{release.baseManifestUid}</Uid> : 'none, the line’s first release'}</span>
      <span>· {release.partial ? 'Partial' : 'Full'} · {countWords(release.components.length, 'piece', 'pieces')}</span>
      <span>· cut by {by || <Unrecorded reason="no name the answer could give" />}{item ? ` on ${stamp(item.createdAt)}` : ''}</span>
      <span>· {release.repinOf ? <>re-pins <Uid>{release.repinOf}</Uid></> : 'not a re-pin'}</span>
      <span className={`${PILL} ${release.published ? TONE.ok : TONE.muted}`}><span aria-hidden="true">{release.published ? '▶' : '○'}</span>{release.published ? 'Published' : 'Not published'}</span>
    </span>
  );
}

function Outcome({ outcome, onDismiss }) {
  const text = outcome.kind === 'published'
    ? `Published${outcome.replayed ? ' (a retry of the same publication: nothing was done twice)' : ''}. The pointer names this release at head seq ${outcome.headSeq}; ${countWords(outcome.effects, 'outbox row', 'outbox rows')} queued. Nothing is delivered until the drain runs.`
    : outcome.changed
      ? `Taken down (takedown ${outcome.takedownId}). ${countWords(outcome.retracts, 'retraction row', 'retraction rows')} queued for confirmed deliveries.`
      : `Already down: the first takedown stands (takedown ${outcome.takedownId}) and nothing new was queued.`;
  return (
    <div role="status" className={`flex flex-wrap items-start justify-between gap-2 rounded-lg border p-3 text-[13px] ${TONE.ok}`} data-testid="release-outcome">
      <p><span aria-hidden="true">✓ </span>{text}</p>
      <button type="button" className={BTN} onClick={onDismiss}>Dismiss</button>
    </div>
  );
}

/** WG-23's body for one read state (exported for the page's test): what it lacks, its pieces and its decisions. */
export function ReleaseContent({ scope, state: st, error, onRetry, lineUid }) {
  const company = scopeName(scope);
  const read = st.kind === 'read' ? st.read : null;
  const release = read?.release || null;
  if (!scope) return <Empty title="This release's company is not chosen." body="Open the release from its company's line." />;
  if (st.kind === 'off') return <Off />;
  if (st.kind === 'refused') return <Refused message={st.message} />;
  if (st.kind === 'loading') return <Skeleton rows={4} />;
  if (st.kind === 'unreadable') {
    if (error?.code === 'not_found' || error?.code === 'wrong_tenant') {
      return <Empty title={error.code === 'not_found' ? 'No such release.' : `This release is not one of ${company}'s.`} body={error.message || ''} action={<Link to={`${BASE_PATH}${scopeSearch(scope)}`} className={BTN}>Back to lines</Link>} />;
    }
    return <Unreadable what="this release" claim="This is not a claim that it lacks nothing." onRetry={onRetry} size="block" />;
  }
  if (lineUid && release.lineAssetUid !== lineUid) {
    return <Empty title="This release is on another line." body={`It belongs to line ${release.lineAssetUid}.`} action={<Link to={`/admin/platform/releases/lines/${encodeURIComponent(release.lineAssetUid)}/releases/${encodeURIComponent(release.manifestUid)}${scopeSearch(scope)}`} className={BTN}>Open it on its line</Link>} />;
  }
  return (
    <>
      <ReleaseBody release={release} people={read.people} />
      <Foot cost={read.cost} />
    </>
  );
}

/**
 * One release's evaluation as both its pages draw it (part 28: the reviewer's page reuses it, read-only): what it still
 * lacks, its pinned pieces with their evidence, and the decisions and takedowns. Ids, digests and names only.
 */
export function ReleaseBody({ release, people }) {
  return (
    <>
      <Lacks release={release} people={people} />
      <Pieces release={release} people={people} />
      <Decisions release={release} people={people} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// What this release still lacks

const roleOf = (release, asset) => (release.components.find((c) => c.asset === asset)?.role) || asset;
const reasonWords = (rs) => (rs || []).map((r) => (REASON_LABELS[r] || [null, r])[1]).join(', ');

function blockerText(b, release, people) {
  const who = (id) => personName(people, id) || `Person ${id}`;
  switch (b.kind) {
    case 'taken_down':
      return <>A takedown covers {b.takedown.scope === 'manifest' ? 'the whole release' : <>the piece <Uid>{b.takedown.revisionUid}</Uid></>}: {reasonLabel(b.takedown.reasonCode)}, {stamp(b.takedown.createdAt)}. It cannot go out again.</>;
    case 'rebuild_required':
      return <><b>{b.piece.role}</b> must be rebuilt ({reasonWords(b.piece.reasons)}). Rebuild it and cut a new release.</>;
    case 'reapproval_required':
      return <><b>{b.piece.role}</b> needs re-approval ({reasonWords(b.piece.reasons)}).{b.piece.headRevisionUid ? <> Its head now is <Uid>{b.piece.headRevisionUid}</Uid>: cut a new release on the current head.</> : null}</>;
    case 'attestation_missing':
      return <><b>{b.piece.role}</b> lacks evidence: {b.requirements.map(requirementLabel).join(', ')}.</>;
    case 'render_unadmitted': {
      const g = b.gap;
      const cost = Number.isFinite(g.chargedMicrousd) && Number.isFinite(g.reserveMicrousd) ? ` charged ${usd(g.chargedMicrousd)} against a reserve of ${usd(g.reserveMicrousd)}` : '';
      return <><b>{g.role || roleOf(release, g.asset)}</b> has a render gap: {RENDER_GAP_LABELS[g.gap] || g.gap}{cost}{g.admissionCode ? ` (${g.admissionCode})` : ''}.</>;
    }
    case 'changes_requested':
      return <>{who(b.userId)} asks for changes.</>;
    case 'approval_required': {
      const others = (release.notCounted || []).filter((d) => d.profile === b.profile).length;
      return <>{profileLabel(b.profile)} has no approval that counts.{others ? ` ${countWords(others, 'decision is', 'decisions are')} not counted, see below.` : ''}</>;
    }
    default:
      return b.kind;
  }
}

function Lacks({ release, people }) {
  const items = blockersOf(release);
  return (
    <section className={`${CARD} ${items.length ? 'border-amber-300 dark:border-amber-800' : ''}`} aria-labelledby="lk-h" data-testid="release-lacks">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="lk-h" className="text-[15px] font-bold text-axal-ink dark:text-white">What this release still lacks</h2>
        <span className={SMALL}>{items.length ? `${countWords(items.length, 'item blocks', 'items block')} publishing` : 'nothing blocks publishing'}</span>
      </div>
      {items.length === 0
        ? <p className="mt-2 text-[13px]">{release.published ? 'Nothing is lacking. This release is what the line’s pointer names now.' : 'Nothing is lacking. Publish is open; the server checks everything again when you publish.'}</p>
        : (
          <ol className="mt-2 flex flex-col gap-2">
            {items.map((b, i) => (
              <li key={i} className="flex gap-2 text-[13px] text-axal-ink dark:text-gray-100" data-kind={b.kind}>
                <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 font-mono text-[11px] font-bold text-amber-900 dark:bg-amber-900 dark:text-amber-100">{i + 1}</span>
                <span>{blockerText(b, release, people)}</span>
              </li>
            ))}
          </ol>
        )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Pinned pieces

const sourceOf = (s) => (s ? [s.store, s.locator, s.id, s.revision].filter(Boolean).join(' · ') : '');

function PieceStatus({ piece }) {
  const s = pieceStatusOf(piece.status);
  return (
    <div className="flex flex-col items-start gap-1">
      <span className={`${PILL} ${TONE[s.tone]}`}><span aria-hidden="true">{s.glyph}</span>{s.label}</span>
      {(piece.reasons || []).map((r) => { const [g, w] = REASON_LABELS[r] || ['·', r]; return <span key={r} className={SMALL}><span aria-hidden="true">{g} </span>{w}</span>; })}
      {piece.headRevisionUid && piece.headRevisionUid !== piece.revision && <span className={SMALL}>head now <Uid>{piece.headRevisionUid}</Uid></span>}
      {piece.render?.gap && <span className={`${PILL} ${TONE.warn}`}><span aria-hidden="true">$</span>Render gap · {RENDER_GAP_LABELS[piece.render.gap] || piece.render.gap}</span>}
    </div>
  );
}

function Evidence({ piece, people }) {
  return (
    <div className="flex flex-col gap-1">
      {(piece.missingAttestations || []).map((k) => <span key={k} className="text-[12px] text-amber-900 dark:text-amber-200"><span aria-hidden="true">○ </span>{requirementLabel(k)} missing</span>)}
      {!(piece.missingAttestations || []).length && !(piece.attestations || []).length && <span className={SMALL}>nothing owed</span>}
      {(piece.attestations || []).map((a) => (
        <span key={a.id} className="text-[12px]">
          <span aria-hidden="true">✓ </span>{requirementLabel(a.requirement)} · {a.actorKind === 'agent' ? <>agent run <Uid>{a.agentRunId}</Uid> for {personName(people, a.userId) || `person ${a.userId}`}</> : (personName(people, a.userId) || `Person ${a.userId}`)}
          {' · '}{a.authority ? authorityLabel(a.authority) : <span className={SMALL}>no authority needed</span>} · <Uid>{a.evidenceRef}</Uid> · {stamp(a.at)}
        </span>
      ))}
    </div>
  );
}

function Pieces({ release, people }) {
  return (
    <section className={`${CARD} p-0`} aria-labelledby="pc-h">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 id="pc-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Pinned pieces <span className={SMALL}>· {countWords(release.components.length, 'piece', 'pieces')}</span></h2>
        <span className={SMALL}>Ids and digests only, never a preview</span>
      </div>
      <div className="hidden md:block">
        <table className="w-full border-collapse" data-testid="release-pieces-table">
          <thead><tr>{['Role · profile', 'Revision · digest · source', 'Status', 'Evidence · who · ref · when'].map((h) => <th key={h} scope="col" className={HEAD}>{h}</th>)}</tr></thead>
          <tbody>
            {release.components.map((c) => (
              <tr key={c.revision}>
                <td className={CELL}><b>{c.role}</b><div className={SMALL}>{c.kind} · {c.access}</div><div className={SMALL}>{c.profiles.map(profileLabel).join(', ')}</div></td>
                <td className={CELL}><div className="flex flex-col gap-0.5"><Uid>{c.revision}</Uid><Digest value={c.digest} /><span className={`font-mono ${SMALL}`}>{sourceOf(c.source)}</span></div></td>
                <td className={CELL}><PieceStatus piece={c} /></td>
                <td className={CELL}><Evidence piece={c} people={people} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col md:hidden" data-testid="release-pieces-cards">
        {release.components.map((c) => (
          <li key={c.revision} className="flex flex-col gap-2 border-t border-axal-hairline px-4 py-3 dark:border-gray-800">
            <span><b>{c.role}</b> <span className={SMALL}>· {c.kind} · {c.access} · {c.profiles.map(profileLabel).join(', ')}</span></span>
            <span className="flex flex-wrap items-center gap-1"><Uid>{c.revision}</Uid><Digest value={c.digest} /></span>
            <PieceStatus piece={c} />
            <Evidence piece={c} people={people} />
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Decisions and takedowns

function Decisions({ release, people }) {
  const who = (id) => personName(people, id) || `Person ${id}`;
  return (
    <section className="grid gap-4 md:grid-cols-2">
      <div className={CARD} data-testid="release-approvals">
        <h2 className="text-[15px] font-bold text-axal-ink dark:text-white">Approvals that count <span className={SMALL}>· {release.approvals.length}</span></h2>
        {release.approvals.length === 0 ? <p className={`mt-2 ${SMALL}`}>None yet.</p> : (
          <ul className="mt-2 flex flex-col gap-1 text-[12px]">
            {release.approvals.map((a) => <li key={`${a.profile}:${a.approvalRef}`}><b>{profileLabel(a.profile)}</b> · {who(a.reviewerUserId)} · {authorityLabel(a.authority)} · <Uid>{a.approvalRef}</Uid> · {stamp(a.decidedAt)}</li>)}
          </ul>
        )}
        <h3 className="mt-3 text-[13px] font-bold text-axal-ink dark:text-white">Profiles missing approval</h3>
        <p className="mt-1 text-[12px]">{release.missingApprovals.length ? release.missingApprovals.map(profileLabel).join(', ') : 'None'}</p>
      </div>
      <div className={CARD} data-testid="release-not-counted">
        <h2 className="text-[15px] font-bold text-axal-ink dark:text-white">Decisions that do not count <span className={SMALL}>· {release.notCounted.length} · one reason each</span></h2>
        {release.notCounted.length === 0 ? <p className={`mt-2 ${SMALL}`}>None.</p> : (
          <ul className="mt-2 flex flex-col gap-1 text-[12px]">
            {release.notCounted.map((d, i) => <li key={i}><b>{profileLabel(d.profile)}</b> · {who(d.reviewerUserId)} · {authorityLabel(d.authority)} · {String(d.decision).replace(/_/g, ' ')} · {stamp(d.decidedAt)} · <span className="font-semibold">{NOT_COUNTED_LABELS[d.reason] || d.reason}</span></li>)}
          </ul>
        )}
        <h3 className="mt-3 text-[13px] font-bold text-axal-ink dark:text-white">Takedowns covering this release</h3>
        {release.takedowns.length === 0 ? <p className="mt-1 text-[12px]">None</p> : (
          <ul className="mt-1 flex flex-col gap-1 text-[12px]" data-testid="release-takedowns">
            {release.takedowns.map((t) => <li key={t.id}><Uid>takedown {t.id}</Uid> · {t.scope === 'manifest' ? 'the whole release' : <>one piece <Uid>{t.revisionUid}</Uid></>} · {reasonLabel(t.reasonCode)} · {stamp(t.createdAt)}</li>)}
          </ul>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-23B · Publish

function TargetRow({ row, targets, webhooks, audience, onChange, onRemove, index }) {
  const hooks = webhookChoices(webhooks, audience);
  const problem = row.ref ? refProblem(row.ref) : null;
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-axal-hairline p-2 md:flex-row md:items-start dark:border-gray-800">
      <label className="flex flex-col gap-1 text-[12px] font-semibold md:w-[190px]">
        <span className="sr-only">Target {index + 1}</span>
        <select value={row.target} onChange={(e) => onChange({ target: e.target.value, ref: '' })} className={INPUT}>
          {targets.map((t) => <option key={t} value={t}>{targetLabel(t)}</option>)}
        </select>
      </label>
      <label className="flex flex-1 flex-col gap-1 text-[12px] font-semibold">
        <span className="sr-only">Reference for target {index + 1}</span>
        {row.target === 'external_distribution' && webhooks
          ? (
            <select value={row.ref} onChange={(e) => onChange({ ...row, ref: e.target.value })} className={INPUT}>
              <option value="">{hooks.length ? 'Choose a webhook' : 'No active webhook carries this audience'}</option>
              {hooks.map((w) => <option key={w.ref} value={w.ref}>{w.name} · {w.ref}</option>)}
            </select>
          )
          : <input value={row.ref} onChange={(e) => onChange({ ...row, ref: e.target.value })} className={`${INPUT} font-mono`} placeholder={TARGET_HINTS[row.target] || ''} maxLength={120} />}
        <span className={`font-normal ${problem ? 'text-red-700 dark:text-red-300' : SMALL}`}>{problem || TARGET_HINTS[row.target] || ''}</span>
      </label>
      <button type="button" onClick={onRemove} className={BTN} aria-label={`Remove target ${index + 1}`}>✕</button>
    </li>
  );
}

function PublishSheet({ scope, read, line, opener, onClose, onDone, onReload }) {
  const release = read.release;
  const targets = Array.isArray(read.targets) ? read.targets : [];
  const expected = line.published?.manifestUid || null;
  const hooks = useRead(() => (targets.includes('external_distribution') ? api.webhooks(scope) : Promise.resolve(null)), [scope.tenantId, scope.companyId]);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('release-publish'));
  useEffect(() => { key.current = newKey('release-publish'); }, [rows]);
  const problem = targetsProblem(rows);
  const submit = async (e) => {
    e.preventDefault();
    if (problem) return;
    setBusy(true); setRefusal(null);
    try {
      const res = await api.publish(scope, release.manifestUid, {
        digest: release.digest, expectedManifestUid: expected, effects: rows.map((r) => ({ target: r.target, ref: r.ref.trim() })), idempotencyKey: key.current,
      });
      onDone({ kind: 'published', headSeq: res.headSeq, effects: (res.effectIds || []).length, replayed: !!res.replayed });
    } catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Publish ${release.manifestUid}`} label={`Publish release ${release.manifestUid}`} width={620} testId="release-publish-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
          <dt className={SMALL}>Digest you reviewed</dt><dd><Digest value={release.digest} /> <span className={SMALL}>first 8 of 64</span></dd>
          <dt className={SMALL}>Pointer expected</dt><dd>{expected ? <Uid>{expected}</Uid> : 'No release published yet'} · head seq {line.headSeq}</dd>
          <dt className={SMALL}>Line</dt><dd>{line.lineName || <Uid>{line.lineAssetUid}</Uid>} · <Audience value={release.audience} /></dd>
        </dl>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-[13px] font-bold text-axal-ink dark:text-white">Targets · {rows.length} of {MAX_TARGETS}</legend>
          {targets.length === 0 && <p className={SMALL}>This release can go to no target: the pointer moves and nothing is queued.</p>}
          {rows.length > 0 && (
            <ul className="flex flex-col gap-2">
              {rows.map((r, i) => (
                <TargetRow key={i} index={i} row={r} targets={targets} webhooks={hooks.read?.webhooks || null} audience={release.audience}
                  onChange={(next) => setRows(rows.map((x, j) => (j === i ? next : x)))} onRemove={() => setRows(rows.filter((_, j) => j !== i))} />
              ))}
            </ul>
          )}
          {targets.length > 0 && (
            <button type="button" className={`${BTN} self-start`} disabled={rows.length >= MAX_TARGETS} onClick={() => setRows([...rows, { target: targets[0], ref: '' }])} data-testid="release-add-target">+ Add target</button>
          )}
          <p className={SMALL}>Only the targets this release can carry are offered: a PR needs a code piece, a signed document a contract piece, a website a public line. A webhook is picked from the company’s <Link to={`/admin/platform/releases/distribution${scopeSearch(scope)}`} className={`font-semibold underline ${FOCUS}`} data-testid="release-distribution-link">Distribution tab</Link> (active, and carrying this audience).{hooks.error ? ' The webhook list could not be read; type its reference.' : ''}</p>
          {rows.length === 0 && targets.length > 0 && <p className={SMALL}>With no target, the pointer moves and nothing is queued.</p>}
          {problem && rows.length > 0 && <p className="text-[12px] text-red-700 dark:text-red-300" role="alert">{problem}</p>}
        </fieldset>
        <Refusal refusal={refusal} onReload={onReload} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !!problem} data-testid="release-publish-submit">{busy ? 'Publishing…' : `Publish at ${shortDigest(release.digest)}…`}</button>
        </div>
        <p className={SMALL}>The server checks everything again. If something is lacking, or the pointer has moved, it refuses with its reason and nothing is published.</p>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-23C · Take down: scope, review, result

function TakedownSheet({ scope, read, opener, onClose, onDone, onReload }) {
  const release = read.release;
  const may = read.takedown?.authorities || [];
  const yours = read.takedown?.yours || [];
  const revoked = !!read.takedown?.revoked;
  const [step, setStep] = useState('scope');
  const [what, setWhat] = useState('release');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [authority, setAuthority] = useState(yours[0] || '');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const [result, setResult] = useState(null);
  const key = useRef(newKey('release-takedown'));
  useEffect(() => { key.current = newKey('release-takedown'); }, [what, reason, evidence, authority]);
  const input = takedownInput(release, { what, reason, evidence, authority });
  const piece = input?.component ? release.components.find((c) => c.revision === input.component.revisionUid) : null;
  const evProblem = evidence ? evidenceProblem(evidence) : null;
  const ready = !!input && !revoked && !!reason && !evidenceProblem(evidence) && yours.includes(authority);
  const submit = async () => {
    setBusy(true); setRefusal(null);
    try {
      const res = await api.takedown(scope, release.manifestUid, { ...input, idempotencyKey: key.current });
      setResult({ kind: 'taken_down', takedownId: res.takedownId, changed: !!res.changed, retracts: (res.retractEffectIds || []).length });
      setStep('result');
    } catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  const steps = [['scope', 'Scope'], ['review', 'Review'], ['result', 'Result']];
  return (
    <Sheet title="Take down" label={`Take down release ${release.manifestUid}`} width={620} testId="release-takedown-sheet" onClose={result ? () => onDone(result) : onClose} returnFocusTo={opener}>
      <div className="flex flex-col gap-4 p-4">
        <ol className="flex gap-3 text-[12px]" aria-label="Steps">
          {steps.map(([k, l], i) => <li key={k} aria-current={step === k ? 'step' : undefined} className={step === k ? 'font-bold text-axal-ink dark:text-white' : SMALL}>{i + 1} {l}</li>)}
        </ol>
        {step === 'scope' && (
          <>
            <fieldset className="flex flex-col gap-1 text-[12px]">
              <legend className="font-semibold text-axal-ink dark:text-gray-100">What</legend>
              <label className="flex min-h-[44px] items-center gap-2 md:min-h-0"><input type="radio" name="td-what" value="release" checked={what === 'release'} onChange={() => setWhat('release')} />The whole release</label>
              {release.components.map((c) => (
                <label key={c.revision} className="flex min-h-[44px] items-center gap-2 md:min-h-0"><input type="radio" name="td-what" value={c.revision} checked={what === c.revision} onChange={() => setWhat(c.revision)} />One piece: <b>{c.role}</b> <Uid>{c.revision}</Uid></label>
              ))}
              <span className={SMALL}>A piece is taken down at its digest wherever it is pinned.</span>
            </fieldset>
            <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
              Reason
              <select value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} data-testid="release-takedown-reason">
                <option value="">Choose a reason</option>
                {TAKEDOWN_REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
              Evidence reference
              <input value={evidence} onChange={(e) => setEvidence(e.target.value)} className={`${INPUT} font-mono`} maxLength={200} placeholder="A rights notice, an order, a ticket" />
              <span className={`font-normal ${evProblem ? 'text-red-700 dark:text-red-300' : SMALL}`}>{evProblem || 'Where the reason is recorded. Ids only.'}</span>
            </label>
            {revoked
              ? <p role="alert" className={`rounded-lg border p-3 text-[12px] ${TONE.bad}`}>Your account is revoked in this company, so you cannot take anything down here.</p>
              : yours.length === 0
                ? (
                  <div role="alert" className={`rounded-lg border p-3 text-[12px] ${TONE.warn}`} data-testid="release-takedown-no-authority">
                    <p className="font-semibold">You hold none of the authorities that may take this release down here.</p>
                    <p className="mt-1">It may be taken down under: {may.map(authorityLabel).join(', ')}. Being a Super Admin grants none; an authority is granted on the <Link to={`/admin/platform/releases/authorities${scopeSearch(scope)}`} className={`font-semibold underline ${FOCUS}`} data-testid="release-authorities-link">Authorities tab</Link>.</p>
                  </div>
                )
                : (
                  <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
                    Authority you act under
                    <select value={authority} onChange={(e) => setAuthority(e.target.value)} className={INPUT} data-testid="release-takedown-authority">
                      {yours.map((a) => <option key={a} value={a}>{authorityLabel(a)}</option>)}
                    </select>
                    <span className={`font-normal ${SMALL}`}>Being a Super Admin grants none. Only authorities you hold here, and that this release allows, are listed.</span>
                  </label>
                )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={BTN} onClick={onClose}>Cancel</button>
              <button type="button" className={PRIMARY} disabled={!ready} onClick={() => setStep('review')} data-testid="release-takedown-next">Review takedown</button>
            </div>
          </>
        )}
        {step === 'review' && (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]" data-testid="release-takedown-review">
              <dt className={SMALL}>What</dt><dd>{piece ? <>One piece: <b>{piece.role}</b> <Uid>{piece.revision}</Uid></> : 'The whole release'}</dd>
              <dt className={SMALL}>Reason</dt><dd>{reasonLabel(reason)}</dd>
              <dt className={SMALL}>Evidence</dt><dd><Uid>{input?.evidenceRef}</Uid></dd>
              <dt className={SMALL}>Authority</dt><dd>{authorityLabel(authority)}</dd>
              <dt className={SMALL}>Digest you saw</dt><dd><code className="font-mono text-[11px]">{shortDigest(release.digest)}…</code>{piece && <> · piece <code className="font-mono text-[11px]">{shortDigest(piece.digest)}…</code></>}</dd>
            </dl>
            <p className={`rounded-lg border p-3 text-[12px] ${TONE.bad}`}><b>Permanent.</b> The record is kept and never served again, and there is no lift. Confirmed deliveries of {piece ? 'this piece' : 'this release'} get a retraction row in the outbox.</p>
            <Refusal refusal={refusal} onReload={onReload} />
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={BTN} onClick={() => { setRefusal(null); setStep('scope'); }}>Back</button>
              <button type="button" className={`${PRIMARY} bg-red-700 hover:bg-red-800 dark:bg-red-600 dark:hover:bg-red-500`} disabled={busy} onClick={submit} data-testid="release-takedown-submit">{busy ? 'Taking down…' : 'Take down'}</button>
            </div>
          </>
        )}
        {step === 'result' && result && (
          <>
            <p role="status" className={`rounded-lg border p-3 text-[13px] ${TONE.ok}`} data-testid="release-takedown-result">
              {result.changed
                ? <>Taken down: takedown <Uid>{String(result.takedownId)}</Uid>. {countWords(result.retracts, 'retraction row', 'retraction rows')} queued for confirmed deliveries.</>
                : <>Already down: the first takedown stands (takedown <Uid>{String(result.takedownId)}</Uid>) and nothing new was queued.</>}
            </p>
            <div className="flex justify-end"><button type="button" className={PRIMARY} onClick={() => onDone(result)}>Done</button></div>
          </>
        )}
      </div>
    </Sheet>
  );
}
