import React, { useState } from 'react';
import { adminFormationCatalogueApi } from '../../../lib/api/adminFormationCatalogue.js';
import { formationReviewsApi } from '../../../lib/api/formationReviews.js';
import { StateChip, Unreadable, usePhoneWidth } from '../../../ui';
import { Dialog, ReadState, useRead, useWrite } from '../lab/labParts';
import { dataOf, isFailed } from '../lab/labDesksModel';
import { BTN, BTN_P, Blocked, CARD, Card, Choice, MONO, PageHead, Pill, ReasonField, Rows, SUB } from './formationEditorParts';
import {
  FORMATION_REFUSALS, RULE_KINDS, SCENARIO_ROUTES, SIGN_OFF_WORDS, countryName, publishBlock, reasonProblem, refusalSentence, ruleText,
  sameUser, signOffs, submitBlock, versionBar,
} from './formationEditorsModel';

/**
 * D6702 (#6702) — HQI-09, Formation › Rules: the scenarios and rules of the
 * open draft (or of the published version when no draft is open), counsel's
 * sign-off for each country the version needs, Submit for review, and
 * Publish by a second Super Admin (D6700).
 *
 * Reads `GET …/catalogue/versions` (which version), `…/versions/:v` (its
 * scenarios and rules), and `GET /api/admin/formation/reviews/versions/:v`
 * (status, last editor, review round, required countries and each country's
 * review). Writes `POST …/reviews/versions/:v/submit` (a reason, the content
 * hash as read and admitted counsel per required country), `/withdraw` and
 * `/publish` (a reason and the review round; Super Admin, behind the write
 * bar, so the platform's step-up prompt asks for the authenticator code).
 *
 * Publish is disabled with its reason beside it (`publishBlock`) when the
 * version is not in review, the viewer is not a Super Admin, the viewer is
 * its last editor ("Not you: you edited this version"), or a required
 * country's sign-off is missing; the Worker refuses the same.
 *
 * Props: `viewer` (`id`, `is_super_admin`).
 */
export default function FormationRules({ viewer }) {
  const phone = usePhoneWidth();
  const [tick, setTick] = useState(0);
  const [sheet, setSheet] = useState(null);
  const again = () => setTick((t) => t + 1);
  const versions = useRead('formation-rules-versions', tick, () => adminFormationCatalogueApi.versions());
  const bar = versionBar(dataOf(versions)?.versions || []);
  const v = bar.open?.version ?? bar.current?.version ?? null;
  const content = useRead(`formation-rules-content:${v}`, tick, () => (v ? adminFormationCatalogueApi.version(v) : null));
  const review = useRead(`formation-rules-review:${v}`, tick, () => (v ? formationReviewsApi.version(v) : null));
  const r = dataOf(review);
  const subWhy = submitBlock(r, viewer);
  const pubWhy = publishBlock(r, viewer);
  const so = r ? signOffs(r) : [];

  const actions = r ? (
    r.status === 'draft'
      ? (subWhy ? <Blocked label={`Submit draft v${v} for review`} reason={subWhy} testId="formation-rules-submit" primary />
        : <button type="button" className={BTN_P} onClick={() => setSheet('submit')} data-testid="formation-rules-submit">Submit draft v{v} for review</button>)
      : r.status === 'in_review' ? <button type="button" className={BTN} onClick={() => setSheet('withdraw')} data-testid="formation-rules-withdraw">Withdraw from review…</button> : null
  ) : null;

  return (
    <div className="flex flex-col gap-4" data-testid="formation-rules">
      <PageHead eye="Formation" title="Rules" actions={actions} testId="formation-rules-head" />
      <ReadState read={versions} what="The catalogue versions" claim="This is not a claim that no version exists." onRetry={again} testId="formation-rules-versions-read" />
      {dataOf(versions) && !v ? <StateChip kind="not_recorded" label="No catalogue version exists yet" data-testid="formation-rules-none" /> : null}
      {v ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[12px] border border-axal-hairline bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-900" data-testid="formation-rules-bar">
          {bar.current ? <Pill tone="green" glyph="✓">Published v{bar.current.version}</Pill> : <StateChip kind="not_recorded" label="No version is published" />}
          {bar.open ? <Pill tone="violet" glyph="◇">{bar.open.status === 'in_review' ? 'In review' : 'Draft'} v{bar.open.version}</Pill> : <span className={SUB}>No draft is open · showing published v{v}</span>}
          <span className={SUB}>Rule set sign-off</span>
          <ReadState read={review} what="The review" claim="This is not a claim that counsel has not signed off." onRetry={again} testId="formation-rules-review-read" />
          {r ? <SignOffChip so={so} status={r.status} /> : null}
        </div>
      ) : null}
      {r && r.status === 'in_review' && pubWhy ? (
        <div className="flex items-start gap-2 rounded-[10px] border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-testid="formation-rules-blocked">
          <div><b>Publish is blocked: {pubWhy}.</b></div>
        </div>
      ) : null}
      {v ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <section className={CARD} aria-label="Scenarios">
            <ReadState read={content} what="The scenarios and rules" claim="This is not a claim that the version has none." onRetry={again} testId="formation-rules-content-read" />
            {dataOf(content) ? <Scenarios list={dataOf(content).content?.scenarios || []} phone={phone} /> : null}
          </section>
          <div className="flex min-w-0 flex-col gap-4">
            {dataOf(content) ? <RulesList list={dataOf(content).content?.rules || []} /> : null}
            <Card title="Review and publish" testId="formation-rules-publish-card">
              {r ? (
                <>
                  <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
                    <dt className="font-semibold text-axal-muted dark:text-gray-400">Editor</dt>
                    <dd className="m-0 text-axal-ink dark:text-gray-100" data-testid="formation-rules-editor">{r.last_editor_id == null ? 'Not recorded' : sameUser(viewer, r.last_editor_id) ? 'You' : `Admin #${r.last_editor_id}`} · submits for review</dd>
                    <dt className="font-semibold text-axal-muted dark:text-gray-400">Publisher</dt>
                    <dd className="m-0 text-axal-ink dark:text-gray-100">A different Super Admin, with an authenticator code and a reason</dd>
                    <dt className="font-semibold text-axal-muted dark:text-gray-400">Counsel</dt>
                    <dd className="m-0 text-axal-ink dark:text-gray-100">
                      {so.length ? (
                        <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="formation-rules-signoffs">
                          {so.map((s) => <li key={s.country} data-testid={`formation-rules-signoff-${s.country}`}>{countryName(s.country)} · {SIGN_OFF_WORDS[s.state]}</li>)}
                        </ul>
                      ) : <StateChip kind="not_applicable" label="Not needed · no rule or scenario changed for an orderable form" />}
                    </dd>
                  </dl>
                  {pubWhy
                    ? <Blocked label={`Publish v${v}`} reason={pubWhy} testId="formation-rules-publish" primary />
                    : <button type="button" className={BTN_P} onClick={() => setSheet('publish')} data-testid="formation-rules-publish">Publish v{v}</button>}
                </>
              ) : null}
            </Card>
          </div>
        </div>
      ) : null}
      {sheet === 'submit' && r ? <SubmitSheet v={v} review={r} onClose={() => setSheet(null)} onChanged={again} /> : null}
      {sheet === 'withdraw' && r ? <WithdrawSheet v={v} review={r} onClose={() => setSheet(null)} onChanged={again} /> : null}
      {sheet === 'publish' && r ? <PublishSheet v={v} review={r} viewer={viewer} current={bar.current} onClose={() => setSheet(null)} onChanged={again} /> : null}
    </div>
  );
}

function SignOffChip({ so, status }) {
  if (status === 'published') return <StateChip kind="not_applicable" label="Published" data-testid="formation-rules-signoff" />;
  if (!so.length) return <StateChip kind="not_applicable" label="Counsel not needed" data-testid="formation-rules-signoff" />;
  const missing = so.filter((s) => s.state !== 'approved');
  return missing.length
    ? <StateChip kind="not_recorded" label={`Counsel has not signed off · ${missing.map((s) => s.country).join(', ')}`} data-testid="formation-rules-signoff" />
    : <Pill tone="green" glyph="✓" testId="formation-rules-signoff">Counsel signed off</Pill>;
}

function Scenarios({ list, phone }) {
  const cols = [{ key: 'key', label: 'Scenario' }, { key: 'form', label: 'Form' }, { key: 'route', label: 'Route' }, { key: 'waiver', label: 'Waiver' }];
  const rows = [...list].sort((a, b) => (`${a.scenario_key}${a.form_key}` < `${b.scenario_key}${b.form_key}` ? -1 : 1)).map((s) => ({
    key: `${s.form_key}:${s.scenario_key}`, testId: `formation-rules-scenario-${s.form_key}-${s.scenario_key}`,
    cells: {
      key: <span className={MONO}>{s.scenario_key}</span>, form: s.form_key,
      route: s.route === 'refer_counsel' ? <Pill tone="violet">{SCENARIO_ROUTES[s.route]}</Pill> : <Pill>{SCENARIO_ROUTES[s.route] || s.route}</Pill>,
      waiver: s.waiver_allowed ? 'Waiver allowed' : 'No waiver',
    },
  }));
  return (
    <>
      <header className="border-b border-axal-hairline px-4 py-3 dark:border-gray-700"><h2 className="m-0 text-[15px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">Scenarios · {list.length}</h2></header>
      <Rows cols={cols} rows={rows} phone={phone} caption="Scenarios" testId="formation-rules-scenarios" empty="This version has no scenario." />
    </>
  );
}

function RulesList({ list }) {
  const rules = [...list].sort((a, b) => Number(a.position) - Number(b.position) || (a.rule_key < b.rule_key ? -1 : 1));
  return (
    <Card title="Rules · in order" testId="formation-rules-rules">
      {rules.length ? (
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {rules.map((x) => (
            <li key={x.rule_key} className="grid grid-cols-[auto_minmax(0,1fr)] gap-2" data-testid={`formation-rules-rule-${x.rule_key}`}>
              <span className={MONO}>{x.rule_key}</span>
              <span><b className="text-[13px] text-axal-ink dark:text-gray-100">{RULE_KINDS[x.kind] || x.kind}</b><small className={`${SUB} block break-words`}>{ruleText(x.rule)}</small></span>
            </li>
          ))}
        </ol>
      ) : <StateChip kind="not_recorded" label="No rule in this version" />}
      <p className={`${SUB} m-0`}>The first rule that applies decides.</p>
    </Card>
  );
}

function SubmitSheet({ v, review, onClose, onChanged }) {
  const [reason, setReason] = useState('');
  const [pick, setPick] = useState({});
  const admissions = useRead('formation-rules-admissions', 0, () => formationReviewsApi.admissions());
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const req = review.required_countries || [];
  const list = dataOf(admissions)?.admissions || [];
  const ready = !reasonProblem(reason) && req.every((c) => pick[c]);
  return (
    <Dialog title={`Submit draft v${v} for review`} onClose={onClose} w={w} action="Submit for review" disabled={!ready} testId="formation-rules-submit-sheet"
      onAction={() => w.run(() => formationReviewsApi.submit(v, {
        reason: reason.trim(), content_sha256: review.content_sha256,
        reviewers: Object.fromEntries(req.map((c) => [c, Number(pick[c])])),
      }))}
      done={req.length ? `Draft v${v} is in review. Counsel for ${req.map(countryName).join(', ')} is asked to sign off.` : `Draft v${v} is in review. No counsel sign-off is needed; a different Super Admin publishes it.`}>
      {req.length ? (
        isFailed(admissions) ? <Unreadable what="The admitted counsel" claim="This is not a claim that no counsel is admitted." /> : req.map((c) => (
          <Choice key={c} label={`Counsel for ${countryName(c)}`} value={pick[c] || ''} onChange={(val) => setPick((x) => ({ ...x, [c]: val }))} testId={`formation-rules-submit-counsel-${c}`}
            placeholder={list.some((a) => a.country === c) ? 'Choose admitted counsel…' : 'No counsel is admitted for this country'}
            options={list.filter((a) => a.country === c).map((a) => ({ value: String(a.user_id), label: `Counsel #${a.user_id}` }))} />
        ))
      ) : <p className={`${SUB} m-0`} data-testid="formation-rules-submit-no-counsel">No orderable form’s rules changed, so no counsel sign-off is needed.</p>}
      <ReasonField value={reason} onChange={setReason} testId="formation-rules-submit-reason" />
    </Dialog>
  );
}

function WithdrawSheet({ v, review, onClose, onChanged }) {
  const [reason, setReason] = useState('');
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  return (
    <Dialog title={`Withdraw v${v} from review?`} onClose={onClose} w={w} action="Withdraw" disabled={Boolean(reasonProblem(reason))} testId="formation-rules-withdraw-sheet"
      onAction={() => w.run(() => formationReviewsApi.withdraw(v, { reason: reason.trim(), review_round: review.review_round }))}
      done={`Version ${v} is a draft again. Counsel’s reviews of this round no longer count.`}>
      <ReasonField value={reason} onChange={setReason} testId="formation-rules-withdraw-reason" />
    </Dialog>
  );
}

function PublishSheet({ v, review, viewer, current, onClose, onChanged }) {
  const [reason, setReason] = useState('');
  const w = useWrite(onChanged, FORMATION_REFUSALS, refusalSentence);
  const so = signOffs(review);
  const block = publishBlock(review, viewer);
  return (
    <Dialog title={`Publish v${v}`} onClose={onClose} w={w} action={`Publish v${v}`} disabled={Boolean(block) || Boolean(reasonProblem(reason))} testId="formation-rules-publish-sheet"
      onAction={() => w.run(() => formationReviewsApi.publish(v, { reason: reason.trim(), review_round: review.review_round }))}
      done={`Version ${v} is published and current.${current ? ` Published v${current.version} is kept in history.` : ''}`}>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px] text-axal-ink dark:text-gray-100">
        <dt className="font-semibold text-axal-muted dark:text-gray-400">Editor</dt><dd className="m-0">{review.last_editor_id == null ? 'Not recorded' : `Admin #${review.last_editor_id}`}</dd>
        <dt className="font-semibold text-axal-muted dark:text-gray-400">Publisher</dt><dd className="m-0">You · Super Admin · not the editor</dd>
        <dt className="font-semibold text-axal-muted dark:text-gray-400">Counsel</dt><dd className="m-0">{so.length ? so.map((s) => `${countryName(s.country)} · ${SIGN_OFF_WORDS[s.state]}`).join('; ') : 'Not needed · no rule or scenario changed'}</dd>
        <dt className="font-semibold text-axal-muted dark:text-gray-400">Replaces</dt><dd className="m-0">{current ? `Published v${current.version} · kept in history` : 'Nothing published yet'}</dd>
      </dl>
      {block ? <p className="m-0 text-[12.5px] font-semibold text-red-700 dark:text-red-300">{block}</p> : null}
      <ReasonField value={reason} onChange={setReason} testId="formation-rules-publish-reason" />
      <p className={`${SUB} m-0`}>Your authenticator code is asked for when you confirm, as on Licences.</p>
    </Dialog>
  );
}
