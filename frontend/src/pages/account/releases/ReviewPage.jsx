import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Sheet, Unreadable } from '../../../ui';
import { releaseReviewApi as api } from '../../../lib/api/releaseReview.js';
import {
  CARD, SMALL, FOCUS, BTN, PRIMARY, INPUT, TONE, useRead, Skeleton, Uid, Digest, Audience, Refusal,
} from '../../hq/releases/releaseParts';
import { ReleaseBody } from '../../hq/releases/ReleaseView';
import {
  countWords, personName, readState, refusalOf, newKey, profileLabel, authorityLabel, NOT_COUNTED_LABELS, stamp,
} from '../../hq/releases/releasesModel';
import {
  reviewPath, scopesForUid, needsOf, authoritiesFor, decisionChoices, decisionLabel, myDecisionOn, parseCitations, decideProblem,
} from './reviewModel';

/**
 * Releases to review (D5585 part 28, #5585, #8608): boards WG-27 and WG-27B of the "WorkGraph Release Administration and
 * Review" canvas (D5580-p7), at `/account/portfolio/:uid/releases` and `/account/portfolio/:uid/releases/:release`.
 * For a member linked to the company who holds a release authority there.
 *
 * The company's scope comes from `GET /mine` (part 28): the company uid in the address names the company, and its
 * release records name the tenant. The list is the releases waiting for the reader's decision and the render approvals
 * asked of them; one release is read-only, with "Your part" (what the reader can decide, whether they cut it, their own
 * decisions), and the **Decide** sheet records their decision at the exact digest and audience they reviewed. Nothing
 * is published by a decision alone. Every route answers 404 `release_review_off` until its owner switches it on.
 */

export default function ReviewPage() {
  const { uid, release } = useParams();
  const mine = useRead(() => api.mine(), []);
  const st = readState(mine.read, mine.error);
  const scopes = st.kind === 'read' ? scopesForUid(st.read, uid) : null;
  const scope = scopes?.[0] || null;
  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4 p-4 md:p-6" data-testid="release-review-page">
      <nav aria-label="Breadcrumb" className="text-[11px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400">
        <Link to="/account/portfolio" className={`hover:underline ${FOCUS}`}>Portfolio</Link> › {scope?.companyName || 'Company'} ›{' '}
        {release ? <><Link to={reviewPath(uid)} className={`hover:underline ${FOCUS}`}>Releases to review</Link> › Release</> : 'Releases to review'}
      </nav>
      <ReviewGate state={st} scope={scope} onRetry={mine.reload}>
        {release ? <ReviewRelease scope={scope} uid={uid} manifestUid={release} /> : <ReviewList scope={scope} uid={uid} />}
      </ReviewGate>
    </div>
  );
}

/** The page before any company read: off, refused, unreadable, loading, or this company has nothing for the reader. */
export function ReviewGate({ state: st, scope, onRetry = () => {}, children }) {
  if (st.kind === 'off') return <Note title="Release review is off on this deployment." body="Its owner turns it on. Until then nothing here is read, so nothing is shown as empty." />;
  if (st.kind === 'refused') return <Note title="Refused" body={st.message || 'Sign in to review releases.'} />;
  if (st.kind === 'unreadable') return <Unreadable what="your companies with releases" claim="This is not a claim that nothing waits for you." onRetry={onRetry} size="block" />;
  if (st.kind === 'loading') return <Skeleton rows={3} />;
  if (!scope) return <Note title="No release of this company is yours to review." body="Either it has no release records, or you are not linked to it. Releases appear here when you hold a release authority in a company that has them." />;
  if (scope.revoked) return <Note title="You cannot review releases." body="Your account has been revoked, so you cannot review releases." />;
  if (!scope.authorities.length) return <Note title="You hold no release authority in this company." body="A Super Admin grants release authorities. Until you hold one, nothing here waits for your decision." />;
  return children;
}

function Note({ title, body }) {
  return (
    <section className={CARD} role="status" data-testid="release-review-note">
      <p className="text-[14px] font-bold text-axal-ink dark:text-white">{title}</p>
      <p className={`mt-1 ${SMALL}`}>{body}</p>
    </section>
  );
}

function Authorities({ list }) {
  return <span className="flex flex-wrap gap-1.5">{list.map((a) => <span key={a} className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE.muted}`}>{authorityLabel(a)}</span>)}</span>;
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-27 · Releases to review

function ReviewList({ scope, uid }) {
  const read = useRead(() => api.pending(scope), [scope.tenantId, scope.companyId]);
  const st = readState(read.read, read.error);
  return (
    <>
      <header>
        <h1 className="text-[22px] font-extrabold text-axal-ink dark:text-white">Releases to review</h1>
        <p className="mt-1 max-w-3xl text-[13px] text-axal-muted dark:text-gray-400">Releases in {scope.companyName} that need a decision under an authority you hold. You decide at the exact digest you reviewed; nothing is published by your decision alone.</p>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-[12px]"><span className={SMALL}>Your authorities here:</span><Authorities list={scope.authorities} /></p>
      </header>
      <PendingContent uid={uid} state={st} onRetry={read.reload} company={scope.companyName} />
    </>
  );
}

/** WG-27's body for one read state (exported for the page's test). */
export function PendingContent({ uid, state: st, onRetry = () => {}, company }) {
  if (st.kind === 'loading') return <Skeleton rows={3} />;
  if (st.kind === 'off') return <Note title="Release review is off on this deployment." body="Its owner turns it on." />;
  if (st.kind === 'refused') return <Note title="Refused" body={st.message || 'You cannot review this company’s releases.'} />;
  if (st.kind === 'unreadable') return <Unreadable what="the releases waiting for you" claim="This is not a claim that none waits." onRetry={onRetry} size="block" />;
  const read = st.read;
  const pending = read.pending || [];
  const renders = read.renderPending || [];
  const author = (id) => personName(read.people, id) || 'someone not named here';
  return (
    <>
      <section className={`${CARD} p-0`} aria-labelledby="pd-h" data-testid="release-review-pending">
        <h2 id="pd-h" className="px-4 py-3 text-[15px] font-bold text-axal-ink dark:text-white">Waiting for your decision <span className={SMALL}>· {countWords(pending.length, 'release', 'releases')} in {company} · newest first</span></h2>
        {pending.length === 0
          ? <p className="border-t border-axal-hairline px-4 py-6 text-[13px] dark:border-gray-800">Nothing waits for your decision. A release leaves this list once you decide each profile you can.</p>
          : (
            <ul className="flex flex-col">
              {pending.map((p) => (
                <li key={p.manifestUid} className="flex flex-wrap items-center justify-between gap-3 border-t border-axal-hairline px-4 py-3 text-[12px] dark:border-gray-800">
                  <span className="flex flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2"><Uid>{p.manifestUid}</Uid><Digest value={p.digest} /></span>
                    <span className="flex flex-wrap items-center gap-2"><span className={SMALL}>line</span><Uid>{p.lineAssetUid}</Uid><Audience value={p.audience} /></span>
                    <span>{p.profiles.map((pr) => <span key={pr} className="mr-2"><b>{profileLabel(pr)}</b> <span className={SMALL}>as {(p.authorities?.[pr] || []).map(authorityLabel).join(' or ')}</span></span>)}</span>
                    <span className={SMALL}>cut by {author(p.authorUserId)}</span>
                  </span>
                  <Link to={`/account/portfolio/${encodeURIComponent(uid)}/releases/${encodeURIComponent(p.manifestUid)}`} className={PRIMARY} aria-label={`Review release ${p.manifestUid}`}>Review</Link>
                </li>
              ))}
            </ul>
          )}
        <p className={`border-t border-axal-hairline px-4 py-2 dark:border-gray-800 ${SMALL}`}>Lines are named by id: line names are not part of this read. A release a takedown covers is not listed.</p>
      </section>
      <section className={`${CARD} p-0`} aria-labelledby="rp-h" data-testid="release-review-renders">
        <h2 id="rp-h" className="px-4 py-3 text-[15px] font-bold text-axal-ink dark:text-white">Renders waiting for your approval <span className={SMALL}>· {countWords(renders.length, 'release', 'releases')}</span></h2>
        {renders.length === 0
          ? <p className="border-t border-axal-hairline px-4 py-4 text-[13px] dark:border-gray-800">No render approval is asked of you.</p>
          : (
            <ul className="flex flex-col">
              {renders.map((r) => (
                <li key={r.manifestUid} className="flex flex-col gap-1 border-t border-axal-hairline px-4 py-3 text-[12px] dark:border-gray-800">
                  <span className="flex flex-wrap items-center gap-2"><Uid>{r.manifestUid}</Uid><Audience value={r.audience} /></span>
                  <span>{r.pieces.map((pc) => <span key={pc.revision} className="mr-3"><b>{pc.role}</b> <span className={SMALL}>{pc.kind}</span> <Uid>{pc.revision}</Uid></span>)}</span>
                  <span className={SMALL}>{r.profiles.map(profileLabel).join(', ')} · cut by {author(r.authorUserId)}</span>
                </li>
              ))}
            </ul>
          )}
        <p className={`border-t border-axal-hairline px-4 py-2 dark:border-gray-800 ${SMALL}`}>Setting a render’s ceiling comes in the next part of this page.</p>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// WG-27B · One release, and Decide

function ReviewRelease({ scope, uid, manifestUid }) {
  const read = useRead(() => api.release(scope, manifestUid), [scope.tenantId, scope.companyId, manifestUid]);
  const st = readState(read.read, read.error);
  const [deciding, setDeciding] = useState(false);
  const [done, setDone] = useState(null);
  const opener = useRef(null);
  const r = st.kind === 'read' ? st.read : null;
  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex flex-wrap items-center gap-2 text-[22px] font-extrabold text-axal-ink dark:text-white">Release <Uid>{manifestUid}</Uid></h1>
          {r && (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-axal-muted dark:text-gray-400">
              Read-only. <Audience value={r.release.audience} /> · digest <Digest value={r.release.digest} /> · {r.release.partial ? 'Partial' : 'Full'} · {countWords(r.release.components.length, 'piece', 'pieces')} · cut by {personName(r.people, r.release.authorUserId) || 'someone not named here'}
              <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${r.release.published ? TONE.ok : TONE.muted}`}>{r.release.published ? '▶ Published' : '○ Not published'}</span>
            </p>
          )}
        </div>
        {r && <button ref={opener} type="button" className={PRIMARY} disabled={!r.mine.decidable.length} onClick={() => setDeciding(true)} data-testid="release-review-decide">Decide…</button>}
      </header>
      {done && <p role="status" className={`rounded-lg border p-3 text-[13px] ${TONE.ok}`} data-testid="release-review-done">Recorded: {decisionLabel(done.decision)} on {profileLabel(done.profile)}{done.replayed ? ' (a retry of the same decision: nothing was recorded twice)' : ''}. <Link to={reviewPath(uid)} className={`font-semibold underline ${FOCUS}`}>Back to releases to review</Link></p>}
      <ReleaseReviewContent state={st} error={read.error} onRetry={read.reload} uid={uid} />
      {deciding && r && (
        <DecideSheet scope={scope} read={r} opener={opener} onClose={() => setDeciding(false)}
          onDone={(d) => { setDeciding(false); setDone(d); read.reload(); }} onReload={() => { setDeciding(false); read.reload(); }} />
      )}
    </>
  );
}

/** WG-27B's body for one read state (exported for the page's test): Your part, then the release as its admin page draws it. */
export function ReleaseReviewContent({ state: st, error, onRetry = () => {}, uid }) {
  if (st.kind === 'loading') return <Skeleton rows={4} />;
  if (st.kind === 'off') return <Note title="Release review is off on this deployment." body="Its owner turns it on." />;
  if (st.kind === 'refused') return <Note title="Refused" body={st.message || 'You cannot read this release.'} />;
  if (st.kind === 'unreadable') {
    if (error?.code === 'not_found' || error?.code === 'wrong_tenant') {
      return <Note title="No such release in this company." body={error.message || ''} />;
    }
    return <Unreadable what="this release" claim="This is not a claim that it needs nothing from you." onRetry={onRetry} size="block" />;
  }
  const { release, mine, people } = st.read;
  return (
    <>
      <YourPart mine={mine} release={release} people={people} />
      <ReleaseBody release={release} people={people} />
      <p className={SMALL}><Link to={reviewPath(uid)} className={`hover:underline ${FOCUS}`}>‹ Releases to review</Link></p>
    </>
  );
}

function YourPart({ mine, release, people }) {
  return (
    <section className={`${CARD} border-emerald-300 dark:border-emerald-800`} aria-labelledby="yp-h" data-testid="release-review-your-part">
      <h2 id="yp-h" className="text-[15px] font-bold text-axal-ink dark:text-white">Your part</h2>
      <dl className="mt-2 grid gap-x-4 gap-y-2 text-[12px] md:grid-cols-[auto_1fr]">
        <dt className={SMALL}>Profiles you can decide</dt>
        <dd>{mine.decidable.length ? mine.decidable.map((p) => <span key={p} className="mr-3"><b>{profileLabel(p)}</b> as {authoritiesFor(p, mine.authorities).map(authorityLabel).join(' or ')}</span>) : 'None: no authority you hold approves a profile in this release.'}</dd>
        <dt className={SMALL}>Did you cut it?</dt>
        <dd>{mine.author ? 'Yes. An author cannot approve their own release; you can still reject or request changes.' : `No · cut by ${personName(people, release.authorUserId) || 'someone not named here'}. An author cannot approve their own.`}</dd>
        <dt className={SMALL}>Your live decisions</dt>
        <dd>
          {mine.decisions.length === 0 ? 'None on this release.' : (
            <ul className="flex flex-col gap-1">
              {mine.decisions.map((d) => (
                <li key={d.profile}><b>{profileLabel(d.profile)}</b> · {decisionLabel(d.decision)} as {authorityLabel(d.authority)} · {stamp(d.decidedAt)} · {d.counts ? <span className="font-semibold text-emerald-800 dark:text-emerald-300">counts</span> : <span className="font-semibold">does not count: {NOT_COUNTED_LABELS[d.reason] || d.reason}</span>}</li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
    </section>
  );
}

/** The Decide form over the release read (exported for the page's test). */
export function DecideForm({ read, form, set }) {
  const { release, mine } = read;
  const choices = decisionChoices(mine, form.profile);
  const needs = needsOf(form.profile);
  const asks = form.decision === 'approve';
  const own = myDecisionOn(mine, form.profile);
  const problem = decideProblem({ ...form, citations: parseCitations(form.citations) }, mine);
  return (
    <>
      <p className="rounded-lg border border-axal-hairline bg-axal-ground/60 p-3 text-[12px] dark:border-gray-800 dark:bg-gray-800/40">You are deciding on <Digest value={release.digest} /> · release <Uid>{release.manifestUid}</Uid> · audience <Audience value={release.audience} /></p>
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
        Profile
        <select value={form.profile} onChange={(e) => set({ profile: e.target.value, authority: authoritiesFor(e.target.value, mine.authorities)[0] || '', decision: '' })} className={INPUT} data-testid="decide-profile">
          {mine.decidable.map((p) => <option key={p} value={p}>{profileLabel(p)}</option>)}
        </select>
      </label>
      <fieldset className="flex flex-col gap-1 text-[12px]">
        <legend className="font-semibold text-axal-ink dark:text-gray-100">Decision</legend>
        <div className="flex flex-wrap gap-2">
          {choices.map((c) => (
            <label key={c.key} className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-axal-hairline px-2 md:min-h-[34px] dark:border-gray-800 ${c.open ? '' : 'opacity-60'}`} title={c.why || undefined}>
              <input type="radio" name="decide-decision" value={c.key} checked={form.decision === c.key} disabled={!c.open} onChange={() => set({ decision: c.key })} />{c.label}
            </label>
          ))}
        </div>
        {choices.filter((c) => !c.open).map((c) => <span key={c.key} className={SMALL}>{c.why}</span>)}
        {own && <span className={SMALL}>Your live decision here: {decisionLabel(own.decision)} as {authorityLabel(own.authority)}. A new one replaces it.</span>}
      </fieldset>
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
        Authority
        <select value={form.authority} onChange={(e) => set({ authority: e.target.value })} className={INPUT} data-testid="decide-authority">
          {authoritiesFor(form.profile, mine.authorities).map((a) => <option key={a} value={a}>{authorityLabel(a)}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
        Approval reference <span className={`font-normal ${SMALL}`}>optional: a board minute, a ticket</span>
        <input value={form.approvalRef} onChange={(e) => set({ approvalRef: e.target.value })} maxLength={200} className={`${INPUT} font-mono`} />
      </label>
      {asks && needs.citations && (
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Citations · {profileLabel(form.profile)} needs them
          <textarea value={form.citations} onChange={(e) => set({ citations: e.target.value })} rows={2} className={`${INPUT} py-2 font-mono`} data-testid="decide-citations" />
          <span className={`font-normal ${SMALL}`}>The revision ids of this company’s evidence you relied on, separated by commas or spaces. Up to 32.</span>
        </label>
      )}
      {asks && needs.rights && (
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Rights reference · needed
          <input value={form.rightsRef} onChange={(e) => set({ rightsRef: e.target.value })} maxLength={200} className={`${INPUT} font-mono`} data-testid="decide-rights" />
        </label>
      )}
      {asks && needs.disclosure && (
        <label className="flex flex-col gap-1 text-[12px] font-semibold text-axal-ink dark:text-gray-100">
          Disclosure reference · needed
          <input value={form.disclosureRef} onChange={(e) => set({ disclosureRef: e.target.value })} maxLength={200} className={`${INPUT} font-mono`} data-testid="decide-disclosure" />
        </label>
      )}
      {form.decision && problem && <p className="text-[12px] text-red-700 dark:text-red-300" role="alert" data-testid="decide-problem">{problem}</p>}
    </>
  );
}

function DecideSheet({ scope, read, opener, onClose, onDone, onReload }) {
  const first = read.mine.decidable[0] || '';
  const [form, setForm] = useState({ profile: first, authority: authoritiesFor(first, read.mine.authorities)[0] || '', decision: '', approvalRef: '', citations: '', rightsRef: '', disclosureRef: '' });
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('release-decide'));
  useEffect(() => { key.current = newKey('release-decide'); }, [form]);
  const citations = parseCitations(form.citations);
  const problem = decideProblem({ ...form, citations }, read.mine);
  const needs = needsOf(form.profile);
  const approve = form.decision === 'approve';
  const submit = async (e) => {
    e.preventDefault();
    if (problem) return;
    setBusy(true); setRefusal(null);
    try {
      const res = await api.decide(scope, read.release.manifestUid, {
        digest: read.release.digest, audience: read.release.audience, profile: form.profile, authority: form.authority, decision: form.decision,
        approvalRef: form.approvalRef.trim() || null,
        citations: approve && needs.citations ? citations : [],
        rightsRef: approve && needs.rights ? form.rightsRef.trim() : null,
        disclosureRef: approve && needs.disclosure ? form.disclosureRef.trim() : null,
        idempotencyKey: key.current,
      });
      onDone({ profile: form.profile, decision: form.decision, replayed: !!res?.replayed });
    } catch (err) { setRefusal(refusalOf(err)); } finally { setBusy(false); }
  };
  return (
    <Sheet title={`Decide · ${profileLabel(form.profile)}`} label="Record your decision on this release" width={560} testId="release-decide-sheet" onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-4 p-4">
        <DecideForm read={read} form={form} set={set} />
        <Refusal refusal={refusal} onReload={onReload} />
        <p className={SMALL}>A decision asks for a recent step-up. It is recorded at this digest only, and publishes nothing by itself.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !!problem} data-testid="release-decide-submit">{busy ? 'Recording…' : form.decision ? `Record ${decisionLabel(form.decision).toLowerCase()}` : 'Record decision'}</button>
        </div>
      </form>
    </Sheet>
  );
}

