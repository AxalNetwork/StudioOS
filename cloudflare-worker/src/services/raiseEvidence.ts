/** D891 / #2447: recorded provenance and the actual investor download gates. */
import { liveFiles } from './dataRoomTrash';
import type { Env, User } from '../types';
import { isSuperAdmin } from '../auth';
import { ownsVenture } from '../routes/_founder_validate_helpers';
import { logCycleWriteStatement, type CycleModules } from './cycleActivity';
import { collectEvidenceSources, candidateKey, EVIDENCE_AREAS, EVIDENCE_RULES, isLedgerEvidence, isSearchConsoleEvidence, isFounderChosen, FOUNDER_CHOSEN_KINDS, type EvidenceCandidate, type EvidenceArea, type CollectedEvidence } from './raiseEvidenceSources';
export { EVIDENCE_RULES, EVIDENCE_AREAS, collectEvidenceSources, evidenceDate, evidenceStale, evidenceHash, candidateKey } from './raiseEvidenceSources';
import { grantFolderScope, investorCommitted, tierAdmits, type FolderScope } from './dataRoomAccess';
import { hasActiveVentureNda } from './dealAccess';
import { checkClaims, claimMayBack, claimRecord, type ClaimCheck } from './raiseClaims';
import { SEARCH_CONSOLE_MEANING, SEARCH_CONSOLE_METRIC_UNITS, type SearchConsoleMetric } from './raiseSearchConsoleEvidence';
import { PROVIDER_TIMEZONE } from './searchConsoleWeeks';

/** Count a file only if a currently granted, active account can download it. D1103 — inside that grant's folders. */
export async function readableRoomFiles(env: Env, projectId: number): Promise<any[]> {
  const files = await env.DB.prepare(`SELECT * FROM data_room_files WHERE project_id = ?${await liveFiles(env.DB)}`).bind(projectId).all<any>();
  const grants = await env.DB.prepare(
    `SELECT g.id, g.investor_user_id,
       EXISTS (SELECT 1 FROM raise_prospects rp WHERE rp.project_id = g.project_id
         AND rp.stage = 'committed' AND LOWER(rp.email) = LOWER(u.email)) AS committed,
       EXISTS (SELECT 1 FROM pairwise_ndas n JOIN users owner ON owner.id = n.party_a_user_id
         JOIN projects p ON p.founder_id = owner.founder_id
         WHERE p.id = g.project_id AND COALESCE(owner.is_active, 1) = 1 AND n.party_b_user_id = g.investor_user_id AND n.status = 'active'
           AND (n.valid_until IS NULL OR datetime(n.valid_until) > datetime('now'))) AS nda_signed
     FROM data_room_grants g JOIN users u ON u.id = g.investor_user_id AND u.is_active = 1
     WHERE g.project_id = ? AND g.status = 'active'
       AND (g.expires_at IS NULL OR datetime(g.expires_at) > datetime('now'))`,
  ).bind(projectId).all<any>();
  const now = Date.now();
  const scoped = await Promise.all((grants.results || []).map(async g => ({ ...g, folders: await grantFolderScope(env, Number(g.id)) })));
  return (files.results || []).filter(f => scoped.some(g =>
    tierAdmits(f, !!g.committed, now, g.folders) && (f.visibility === 'open' || (f.visibility === 'nda' && !!g.nda_signed))));
}

export type BankFact = { id: number; fact_key: string; label: string | null; amount_cents: number | null; burn_cents: number | null; value: number | null; as_of: string };
/** Recorded Mercury facts, only while the connection and its venture relationship remain live. */
export async function mercuryFacts(env: Env, projectId: number, kind: 'runway' | 'revenue'): Promise<BankFact[]> {
  const res = await env.DB.prepare(
    `SELECT f.id, f.fact_key, f.label, f.amount_cents, f.burn_cents, f.value, f.as_of
       FROM mercury_raise_facts f JOIN integrations i ON i.id = f.integration_id
       WHERE f.project_id = ? AND f.kind = ? AND i.provider_key = 'mercury' AND i.status = 'active'
         AND EXISTS (SELECT 1 FROM projects p JOIN users u ON u.id = i.user_id AND u.is_active = 1
           WHERE p.id = f.project_id AND ((p.founder_id IS NOT NULL AND u.founder_id = p.founder_id)
             OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = u.id AND pm.status = 'accepted')))
       ORDER BY f.as_of DESC, f.id DESC`,
  ).bind(projectId, kind).all<BankFact>();
  return res.results || [];
}
export async function mercuryRunway(env: Env, projectId: number): Promise<BankFact | null> {
  return (await mercuryFacts(env, projectId, 'runway')).find(f => f.fact_key === 'runway') ?? null;
}

/** Verified receipts for the last complete UTC month; never relabelled as MRR. */
export async function verifiedMonthlyRevenue(env: Env, projectId: number) {
  return env.DB.prepare(
    `SELECT substr(received_on, 1, 7) AS month, SUM(amount_cents) AS cents
       FROM revenue_entries WHERE project_id = ? AND verification = 'verified' AND currency = 'usd'
         AND received_on >= date('now', 'start of month', '-1 month')
         AND received_on < date('now', 'start of month')
       GROUP BY substr(received_on, 1, 7) ORDER BY month DESC LIMIT 1`,
  ).bind(projectId).first<{ month: string; cents: number }>();
}

/** A malformed selection compares nothing; an absent legacy selection keeps its original default. */
export function selectedCheckSources(raw: string | null | undefined): string[] {
  if (raw == null) return ['deck', 'metrics'];
  try { const v: unknown = JSON.parse(raw); return Array.isArray(v) ? v.filter(k => k === 'deck' || k === 'metrics') : []; }
  catch { return []; }
}

// D1263 (#3286): candidates, pins and founder decisions. Existing D891 readers above stay intact.
export const EVIDENCE_OPTION = 'raise:evidence';
export const EVIDENCE_LINK_OPTION = 'raise:evidence-link';
export const EVIDENCE_PAGE = '/raise/evidence';
export const EVIDENCE_MAX_REFRESH_WRITES = 500;
const EVIDENCE_SENTENCES = {
  forbidden:'Only this venture’s founders can make this evidence decision.',
  not_found:'This evidence record is not available in this venture.',
  invalid:'The evidence request is invalid. Refresh and try again.',
  changed:'The source or evidence changed. Look again before confirming it.',
  decided:'This candidate has already been decided.',
  claim_refused:'This evidence cannot back that claim. Organic search activity never backs paying customers, revenue or conversions.',
  unreadable:'Evidence could not be read or saved. Nothing in this decision was saved; try again.',
  busy:'An evidence refresh is already running. Try again shortly.',
} as const;
export class RaiseEvidenceError extends Error {
  readonly code: keyof typeof EVIDENCE_SENTENCES;
  readonly status: 400|403|404|409|503;
  readonly sentence: string;
  constructor(code:keyof typeof EVIDENCE_SENTENCES,status:RaiseEvidenceError['status']) {
    super('raise_evidence_refused');this.code=code;this.status=status;this.sentence=EVIDENCE_SENTENCES[code];
  }
}
export type RaiseEvidenceContext = {env:Env;user:User;projectId:number;companyId:number|null;founder:boolean};
/** Repeat venture/company ownership for direct service callers. */
export async function raiseEvidenceContext(env:Env,user:User,projectId:number,activeCompany:number|null):Promise<RaiseEvidenceContext>{
  const project=await env.DB.prepare('SELECT id,founder_id,company_id FROM projects WHERE id=? AND deleted_at IS NULL').bind(projectId)
    .first<{id:number;founder_id:number|null;company_id:number|null}>();
  if(!project)throw new RaiseEvidenceError('not_found',404);
  const founder=user.role!=='admin'&&ownsVenture(project,user);
  if(!founder&&user.role!=='admin')throw new RaiseEvidenceError('forbidden',403);
  if(activeCompany!=null&&project.company_id!=null&&project.company_id!==activeCompany&&!isSuperAdmin(user))throw new RaiseEvidenceError('forbidden',403);
  if(!founder&&!isSuperAdmin(user)&&(project.company_id==null||activeCompany!==project.company_id))throw new RaiseEvidenceError('forbidden',403);
  return {env,user,projectId,companyId:project.company_id,founder};
}
function founderOnly(ctx:RaiseEvidenceContext){if(!ctx.founder)throw new RaiseEvidenceError('forbidden',403);}
const nonce=()=>crypto.randomUUID().replaceAll('-','');
const recordRef=(projectId:number)=>'project:'+projectId;
const plain=(value:unknown):Record<string,unknown>|null=>{try{const v=typeof value==='string'?JSON.parse(value):value;return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;}catch{return null;}};
export const evidenceUid=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const hashKey=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function version(v:unknown){if(!Number.isSafeInteger(v)||Number(v)<1)throw new RaiseEvidenceError('invalid',400);return Number(v);}
const MODULE_FOR:Record<EvidenceArea,CycleModules['raise']>={
  'Fundraising readiness':'fundraising-readiness','Investor narrative and Pitch deck':'investor-narrative','Use of funds':'use-of-funds','Data room':'data-room',
  'Cap table':'cap-table','Capital relationships':'capital-relationships','Legal':'fundraising-readiness','Capital model':'fundraising-readiness',
};
function activity(ctx:RaiseEvidenceContext,area:EvidenceArea,id:string,action:string,summary:string){
  return logCycleWriteStatement(ctx.env,{projectId:ctx.projectId,userId:ctx.user.id,cycle:'raise',module:MODULE_FOR[area],entityId:id,action,summary});
}
function evidenceSummary(ref: Pick<EvidenceCandidate,'kind'|'source_label'>, verb: string): string {
  const rule = EVIDENCE_RULES.find(r => r.kind === ref.kind);
  const label = ['connector','document','recorded','signed','typed'].includes(ref.source_label) ? ref.source_label : 'recorded';
  return rule ? `Evidence ${rule.kind} (${label}) ${verb}.` : `Evidence ${verb}.`;
}
/** Shared proposal metadata excludes source values and text. */
function proposalPayload(c:EvidenceCandidate){return JSON.stringify({area:c.area,kind:c.kind,source_table:c.source_table,source_ref:c.source_ref,
  source_label:c.source_label,provider:c.provider,observed_on:c.observed_on,strength:c.strength,summary:c.summary,snapshot_hash:c.snapshot_hash,private_reason:c.private_reason});}
export type EvidenceProposalRow={id:number;uid:string;source_ref:string;source_kind:string;source_label:string;payload_json:string;status:string;usage_log_id:number|null;model:string|null};
async function proposal(ctx:RaiseEvidenceContext,id:string,option=EVIDENCE_OPTION){
  if(!evidenceUid(id))throw new RaiseEvidenceError('not_found',404);
  const row=await ctx.env.DB.prepare(`SELECT id,uid,source_ref,source_kind,source_label,payload_json,status,usage_log_id,model FROM ai_rail_proposals
    WHERE uid=? AND record_ref=? AND rail_option=? AND kind='proposal'`).bind(id,recordRef(ctx.projectId),option).first<EvidenceProposalRow>();
  if(!row)throw new RaiseEvidenceError('not_found',404);return row;
}
export type RaiseEvidenceItem = Omit<EvidenceCandidate,'backs'|'stale'|'date_reason'> & {id:number;uid:string;project_id:number;state:'pinned'|'unpinned';proposal_uid:string|null;visibility:'private'|'summary'|'after_nda';version:number;mutation_uid:string;accepted_by:number|null;accepted_at:string;updated_at:string};
async function item(ctx:RaiseEvidenceContext,id:string){
  if(!evidenceUid(id))throw new RaiseEvidenceError('not_found',404);
  const row=await ctx.env.DB.prepare('SELECT * FROM raise_evidence_items WHERE uid=? AND project_id=?').bind(id,ctx.projectId).first<RaiseEvidenceItem>();
  if(!row)throw new RaiseEvidenceError('not_found',404);return row;
}
function itemMetadata(row:RaiseEvidenceItem){
  return {uid:row.uid,area:row.area,kind:row.kind,source_label:row.source_label,provider:row.provider,strength:row.strength,observed_on:row.observed_on,summary:row.summary,
    state:row.state,visibility:row.visibility,version:row.version};
}
function founderItem(row:RaiseEvidenceItem,found:EvidenceCandidate|undefined,failed=false){
  if(isTypedEvidence(row))found=row as unknown as EvidenceCandidate;
  const changed=found?found.snapshot_hash!==row.snapshot_hash:null,bankUnavailable=row.private_reason==='bank'&&(!found||failed);
  return {...itemMetadata(row),id:row.id,private_reason:row.private_reason,source_table:row.source_table,source_ref:row.source_ref,snapshot_hash:bankUnavailable?null:row.snapshot_hash,
    value_num:bankUnavailable?null:row.value_num,value_unit:bankUnavailable?null:row.value_unit,currency:bankUnavailable?null:row.currency,
    source_state:failed?'unreadable':!found?'not_recorded':changed?'changed':'recorded',source_changed:changed,
    stale:found?.stale??null,date_reason:found?.date_reason??'The source observation date is not recorded.'};
}
async function decisionItem(ctx:RaiseEvidenceContext,row:RaiseEvidenceItem){
  try{return founderItem(row,await live(ctx,row));}
  catch(error){return founderItem(row,undefined,(error instanceof RaiseEvidenceError)&&error.code==='unreadable');}
}
async function live(ctx:RaiseEvidenceContext,ref:Pick<EvidenceCandidate,'kind'|'area'|'source_table'|'source_ref'>,collected?:CollectedEvidence){
  // D6864: typed evidence is its own source, so the stored row is the current one.
  if(isTypedEvidence(ref))return ref as unknown as EvidenceCandidate;
  const sources=collected??await collectEvidenceSources(ctx.env,ctx.projectId,ctx.user.id,new Date().toISOString(),[ref.kind],[ref]);
  const rule=EVIDENCE_RULES.find(r=>r.kind===ref.kind);
  if(!rule)throw new RaiseEvidenceError('changed',409);
  const block=sources.blocks.find(b=>b.dataset===rule.dataset);
  if(block?.state==='unreadable')throw new RaiseEvidenceError('unreadable',503);
  const current=sources.candidates.find(c=>c.kind===ref.kind&&candidateKey(c)===candidateKey(ref));
  if(!current)throw new RaiseEvidenceError('changed',409);return current;
}

/** One-hour attempt cooldown; Look again forces refresh. */
export async function buildCandidates(ctx:RaiseEvidenceContext,opts:{force?:boolean;now?:string;sources?:CollectedEvidence}={}){
  founderOnly(ctx);const now=opts.now??new Date().toISOString(),token=nonce();
  const lease=await ctx.env.DB.prepare(`INSERT INTO raise_evidence_refreshes(project_id,last_attempt_at,lease_uid,lease_until)
    SELECT p.id,?,?,datetime(?,'+5 minutes') FROM projects p JOIN users u ON u.id=? AND u.is_active=1
    WHERE p.id=? AND p.deleted_at IS NULL AND p.company_id IS ? AND p.founder_id=u.founder_id AND u.role<>'admin' AND (u.role='founder' OR u.spinout_lab_active=1)
    ON CONFLICT(project_id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,lease_uid=excluded.lease_uid,lease_until=excluded.lease_until
    WHERE (raise_evidence_refreshes.lease_until IS NULL OR datetime(raise_evidence_refreshes.lease_until)<=datetime(?))
      AND (?=1 OR raise_evidence_refreshes.last_attempt_at IS NULL OR datetime(raise_evidence_refreshes.last_attempt_at)<datetime(?,'-1 hour'))`)
    .bind(now,token,now,ctx.user.id,ctx.projectId,ctx.companyId,now,opts.force?1:0,now).run();
  if(!lease.meta.changes){const cached=await ctx.env.DB.prepare('SELECT last_built_at,lease_until,outcome FROM raise_evidence_refreshes WHERE project_id=?').bind(ctx.projectId).first<{last_built_at:string|null;lease_until:string|null;outcome:string}>();
    return {refreshed:false,busy:cached?.lease_until!=null&&Date.parse(cached.lease_until.replace(' ','T')+'Z')>Date.parse(now),outcome:cached?.outcome??'not_recorded',changed:null,remaining:null};}
  let changed=0;
  try{
    const sources=opts.sources??await collectEvidenceSources(ctx.env,ctx.projectId,ctx.user.id,now);
    const rows=await ctx.env.DB.prepare(`SELECT id,uid,source_ref,source_kind,source_label,payload_json,status,usage_log_id,model FROM ai_rail_proposals WHERE record_ref=? AND rail_option=? AND kind='proposal'`)
      .bind(recordRef(ctx.projectId),EVIDENCE_OPTION).all<EvidenceProposalRow>();
    const byKey=new Map(rows.results.map(row=>[row.source_ref,row]));
    const pinned=await ctx.env.DB.prepare('SELECT area,source_table,source_ref FROM raise_evidence_items WHERE project_id=?').bind(ctx.projectId).all<Pick<EvidenceCandidate,'area'|'source_table'|'source_ref'>>();
    const taken=new Set(pinned.results.map(candidateKey));
    // D5837, D5842 part 2: a ledger fact or a Search Console aggregate exists only as the founder's own choice; it is never proposed.
    const pending=sources.candidates.filter(c=>!isFounderChosen(c)).filter(c=>{const row=byKey.get(candidateKey(c));return row?row.status==='proposed'&&plain(row.payload_json)?.snapshot_hash!==c.snapshot_hash:!taken.has(candidateKey(c));});
    const selected=pending.slice(0,EVIDENCE_MAX_REFRESH_WRITES);
    for(let offset=0;offset<selected.length;offset+=50){
      const statements=selected.slice(offset,offset+50).map(c=>{const previous=byKey.get(candidateKey(c));const kind=c.source_label==='connector'?'connector':'module';
        if(previous)return ctx.env.DB.prepare(`UPDATE ai_rail_proposals SET payload_json=?,source_kind=?,source_label=?,updated_at=? WHERE uid=? AND status='proposed'
          AND record_ref=? AND rail_option=? AND EXISTS(SELECT 1 FROM raise_evidence_refreshes WHERE project_id=? AND lease_uid=?)`)
          .bind(proposalPayload(c),kind,c.source_label,now,previous.uid,recordRef(ctx.projectId),EVIDENCE_OPTION,ctx.projectId,token);
        return ctx.env.DB.prepare(`INSERT INTO ai_rail_proposals(uid,user_id,rail_page,rail_option,record_ref,kind,payload_json,source_kind,source_ref,source_label)
          SELECT ?,?,?,?,?,'proposal',?,?,?,? WHERE EXISTS(SELECT 1 FROM raise_evidence_refreshes WHERE project_id=? AND lease_uid=?)
          ON CONFLICT DO NOTHING`).bind(nonce(),ctx.user.id,EVIDENCE_PAGE,EVIDENCE_OPTION,recordRef(ctx.projectId),proposalPayload(c),kind,candidateKey(c),c.source_label,ctx.projectId,token);
      });
      const results=await ctx.env.DB.batch(statements);changed+=results.reduce((n,r)=>n+Number(r.meta.changes??0),0);
    }
    const remaining=pending.length-selected.length;
    const outcome=sources.blocks.every(b=>b.state==='unreadable')?'unreadable':remaining||sources.blocks.some(b=>b.state==='unreadable')?'partial':'recorded';
    await ctx.env.DB.batch([
      ctx.env.DB.prepare(`UPDATE raise_evidence_refreshes SET last_built_at=CASE WHEN ?='recorded' THEN ? ELSE last_built_at END,outcome=?,blocks_json=?,lease_uid=NULL,lease_until=NULL WHERE project_id=? AND lease_uid=?`)
        .bind(outcome,now,outcome,JSON.stringify(sources.blocks),ctx.projectId,token),
      activity(ctx,'Fundraising readiness','refresh','evidence_refreshed','Evidence candidate refresh recorded.'),
    ]);
    return {refreshed:true,busy:false,outcome,changed,remaining};
  }catch{
    await ctx.env.DB.prepare(`UPDATE raise_evidence_refreshes SET outcome='unreadable',lease_uid=NULL,lease_until=NULL WHERE project_id=? AND lease_uid=?`).bind(ctx.projectId,token).run().catch(()=>{});
    return {refreshed:true,busy:false,outcome:'unreadable',changed,remaining:null};
  }
}

/** SQL NOT NULL provenance is also the batch's guard: no successful first write means the entire decision rolls back. */
function itemProvenance(ctx:RaiseEvidenceContext,uid:string,token:string,column:string,before:string|null,after:string,source:Pick<EvidenceCandidate,'source_label'|'source_ref'>,proposalId:number|null=null){
  return ctx.env.DB.prepare(`INSERT INTO fill_provenance(target_table,target_row_id,target_column,proposal_id,fill_class,proposed_value,written_value,edited,citation_json,model,task,decided_by,target_row_ref,ai_usage_log_id,ai_proposal_id)
    VALUES('raise_evidence_items',(SELECT id FROM raise_evidence_items WHERE uid=? AND project_id=? AND mutation_uid=?),?,NULL,'restatement',?,?,0,?,NULL,'raise:evidence',?,?,NULL,?)`)
    .bind(uid,ctx.projectId,token,column,after,after,JSON.stringify({source_kind:source.source_label==='connector'?'connector':'module',source_ref:source.source_ref,source_label:source.source_label,prior_value:before}),ctx.user.id,uid,proposalId);
}
function proposalProvenance(ctx:RaiseEvidenceContext,q:EvidenceProposalRow,token:string,written:string){
  return ctx.env.DB.prepare(`INSERT INTO fill_provenance(target_table,target_row_id,target_column,proposal_id,fill_class,proposed_value,written_value,edited,citation_json,model,task,decided_by,target_row_ref,ai_usage_log_id,ai_proposal_id)
    VALUES('ai_rail_proposals',(SELECT id FROM ai_rail_proposals WHERE uid=? AND record_ref=? AND json_extract(decided_payload_json,'$.decision_uid')=?),'status',NULL,'restatement',?,?,0,?,NULL,'raise:evidence',?,?,NULL,?)`)
    .bind(q.uid,recordRef(ctx.projectId),token,written,written,JSON.stringify({source_kind:q.source_kind,source_ref:q.source_ref,source_label:q.source_label,prior_value:'proposed'}),ctx.user.id,q.uid,q.id);
}
async function decideBatch(ctx:RaiseEvidenceContext,statements:ReturnType<Env['DB']['prepare']>[],check?:()=>Promise<boolean|RaiseEvidenceError|null>){
  try{await ctx.env.DB.batch(statements);}catch{const conflict=check?await check().catch(()=>false):false;if(conflict instanceof RaiseEvidenceError)throw conflict;if(conflict)throw new RaiseEvidenceError('decided',409);throw new RaiseEvidenceError('unreadable',503);}
}

/** Accept the displayed snapshot with values rebuilt by code. */
export async function acceptItem(ctx:RaiseEvidenceContext,uid:string,expectedHash:unknown){
  founderOnly(ctx);if(!hashKey(expectedHash))throw new RaiseEvidenceError('invalid',400);
  const q=await proposal(ctx,uid);if(q.status!=='proposed')throw new RaiseEvidenceError('decided',409);
  const offered=plain(q.payload_json);if(!offered||offered.snapshot_hash!==expectedHash)throw new RaiseEvidenceError('changed',409);
  const current=await live(ctx,offered as EvidenceCandidate);if(current.snapshot_hash!==expectedHash)throw new RaiseEvidenceError('changed',409);
  const token=nonce(),id=nonce();
  const claim=ctx.env.DB.prepare(`UPDATE ai_rail_proposals SET status='accepted',decided_payload_json=?,decided_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
    WHERE uid=? AND record_ref=? AND rail_option=? AND status='proposed' AND json_extract(payload_json,'$.snapshot_hash')=?
    AND EXISTS(SELECT 1 FROM projects p JOIN users u ON u.id=? AND u.is_active=1 WHERE p.id=? AND p.deleted_at IS NULL AND p.company_id IS ?
      AND p.founder_id=u.founder_id AND u.role<>'admin' AND (u.role='founder' OR u.spinout_lab_active=1))`)
    .bind(JSON.stringify({decision_uid:token,snapshot_hash:expectedHash}),uid,recordRef(ctx.projectId),EVIDENCE_OPTION,expectedHash,ctx.user.id,ctx.projectId,ctx.companyId);
  const pin=ctx.env.DB.prepare(`INSERT INTO raise_evidence_items(uid,project_id,area,kind,source_table,source_ref,provider,source_label,strength,observed_on,summary,value_num,value_unit,currency,snapshot_hash,proposal_uid,visibility,private_reason,mutation_uid,accepted_by,updated_by)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM ai_rail_proposals WHERE uid=? AND record_ref=? AND json_extract(decided_payload_json,'$.decision_uid')=?)`)
    .bind(id,ctx.projectId,current.area,current.kind,current.source_table,current.source_ref,current.provider,current.source_label,current.strength,current.observed_on,current.summary,current.value_num,current.value_unit,current.currency,current.snapshot_hash,q.uid,current.private_reason?'private':'after_nda',current.private_reason,token,ctx.user.id,ctx.user.id,q.uid,recordRef(ctx.projectId),token);
  await decideBatch(ctx,[claim,pin,itemProvenance(ctx,id,token,'snapshot_hash',null,current.snapshot_hash,current,q.id),activity(ctx,current.area,id,'evidence_accepted',evidenceSummary(current,'accepted'))],async()=> (await proposal(ctx,uid)).status!=='proposed');
  return decisionItem(ctx,await item(ctx,id));
}
export async function dismissItem(ctx:RaiseEvidenceContext,uid:string){
  founderOnly(ctx);const q=await proposal(ctx,uid);if(q.status!=='proposed')throw new RaiseEvidenceError('decided',409);
  const offered=plain(q.payload_json);if(!offered||!EVIDENCE_AREAS.includes(offered.area as EvidenceArea))throw new RaiseEvidenceError('changed',409);
  const token=nonce();
  const claim=ctx.env.DB.prepare(`UPDATE ai_rail_proposals SET status='discarded',decided_payload_json=?,decided_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
    WHERE uid=? AND record_ref=? AND rail_option=? AND status='proposed' AND EXISTS(SELECT 1 FROM projects p JOIN users u ON u.id=? AND u.is_active=1
      WHERE p.id=? AND p.deleted_at IS NULL AND p.company_id IS ? AND p.founder_id=u.founder_id AND u.role<>'admin' AND (u.role='founder' OR u.spinout_lab_active=1))`)
    .bind(JSON.stringify({decision_uid:token}),uid,recordRef(ctx.projectId),EVIDENCE_OPTION,ctx.user.id,ctx.projectId,ctx.companyId);
  await decideBatch(ctx,[claim,proposalProvenance(ctx,q,token,'discarded'),activity(ctx,offered.area as EvidenceArea,uid,'evidence_dismissed',evidenceSummary(offered as EvidenceCandidate,'dismissed'))],async()=> (await proposal(ctx,uid)).status!=='proposed');
  return {uid,status:'discarded'};
}

/**
 * D5073: many decisions in one request. Each row runs the SAME function a single press runs (`acceptItem`,
 * `dismissItem`, `setSharing`), so every check stays per row: the founder gate, the snapshot hash an accept
 * must still match, the version a share must still hold, the source-changed refusal. Rows are independent
 * (a refusal on one writes nothing for it and does not stop the others), and the answer is one authoritative
 * result per row, in the order sent. At most `EVIDENCE_BATCH_MAX` rows; a row sent twice is refused the second time.
 */
export const EVIDENCE_BATCH_MAX=50;
export type EvidenceBatchRow={id:string;ok:true;item:unknown}|{id:string;ok:false;code:string;message:string};
export async function decideMany(ctx:RaiseEvidenceContext,action:unknown,rows:unknown){
  founderOnly(ctx);
  if(action!=='accept'&&action!=='dismiss'&&action!=='share')throw new RaiseEvidenceError('invalid',400);
  if(!Array.isArray(rows)||rows.length===0||rows.length>EVIDENCE_BATCH_MAX)throw new RaiseEvidenceError('invalid',400);
  const seen=new Set<string>(),results:EvidenceBatchRow[]=[];
  for(const row of rows){
    const r=row&&typeof row==='object'&&!Array.isArray(row)?row as Record<string,unknown>:null;
    const id=typeof r?.id==='string'?r.id:'';
    if(!r||!id||id.length>64||seen.has(id)){results.push({id,ok:false,code:'invalid',message:EVIDENCE_SENTENCES.invalid});continue;}
    seen.add(id);
    try{
      const item=action==='accept'?await acceptItem(ctx,id,r.snapshot_hash)
        :action==='dismiss'?await dismissItem(ctx,id)
        :await setSharing(ctx,id,{version:r.version,visibility:r.visibility});
      results.push({id,ok:true,item});
    }catch(e){
      const err=e instanceof RaiseEvidenceError?e:new RaiseEvidenceError('unreadable',503);
      results.push({id,ok:false,code:err.code,message:err.sentence});
    }
  }
  const applied=results.filter(x=>x.ok).length;
  return{action,requested:rows.length,applied,failed:rows.length-applied,results};
}

/** Versioned sharing; changed sources require explicit confirmation. */
export async function setSharing(ctx:RaiseEvidenceContext,uid:string,data:Record<string,unknown>){
  founderOnly(ctx);if(Object.keys(data).some(k=>!['version','visibility','state','confirm_current'].includes(k)))throw new RaiseEvidenceError('invalid',400);
  const old=await item(ctx,uid),expected=version(data.version);if(expected!==old.version)throw new RaiseEvidenceError('changed',409);
  if(data.visibility!==undefined&&!['private','summary','after_nda'].includes(String(data.visibility)))throw new RaiseEvidenceError('invalid',400);
  if(data.state!==undefined&&!['pinned','unpinned'].includes(String(data.state)))throw new RaiseEvidenceError('invalid',400);
  if(data.confirm_current!==undefined&&typeof data.confirm_current!=='boolean')throw new RaiseEvidenceError('invalid',400);
  // D5837: a ledger fact is pinned to one exact revision. A correction is re-reviewed onto the new revision (a new, Private item),
  // never confirmed in place, so "confirm current" cannot share a superseded figure.
  // D5842 part 2: a Search Console aggregate is pinned to one exact set of day revisions in the same way; a corrected week is re-reviewed.
  if(isFounderChosen(old)&&data.confirm_current===true)throw new RaiseEvidenceError('changed',409);
  let visibility=(data.visibility??old.visibility) as RaiseEvidenceItem['visibility'];const state=(data.state??old.state) as RaiseEvidenceItem['state'];
  // Unpin and make-private remain possible when the source is gone or unreadable.
  let current:Omit<EvidenceCandidate,'backs'|'stale'|'date_reason'>=old;
  if(state==='pinned'&&(visibility!=='private'||data.confirm_current===true||old.state!=='pinned')){
    current=await live(ctx,old);if(current.snapshot_hash!==old.snapshot_hash&&data.confirm_current!==true)throw new RaiseEvidenceError('changed',409);
  }else if(data.confirm_current===true)current=await live(ctx,old);
  if(current.private_reason&&current.private_reason!==old.private_reason&&data.visibility===undefined)visibility='private';
  const token=nonce();
  const change=ctx.env.DB.prepare(`UPDATE raise_evidence_items SET visibility=?,state=?,snapshot_hash=?,source_label=?,provider=?,strength=?,observed_on=?,summary=?,value_num=?,value_unit=?,currency=?,private_reason=?,version=version+1,mutation_uid=?,updated_by=?,updated_at=CURRENT_TIMESTAMP
    WHERE uid=? AND project_id=? AND version=? AND EXISTS(SELECT 1 FROM projects p JOIN users u ON u.id=? AND u.is_active=1
      WHERE p.id=? AND p.deleted_at IS NULL AND p.company_id IS ? AND p.founder_id=u.founder_id AND u.role<>'admin' AND (u.role='founder' OR u.spinout_lab_active=1))`)
    .bind(visibility,state,current.snapshot_hash,current.source_label,current.provider,current.strength,current.observed_on,current.summary,current.value_num,current.value_unit,current.currency,current.private_reason,token,ctx.user.id,uid,ctx.projectId,expected,ctx.user.id,ctx.projectId,ctx.companyId);
  await decideBatch(ctx,[change,itemProvenance(ctx,uid,token,'visibility',old.visibility,visibility,current),
    itemProvenance(ctx,uid,token,'state',old.state,state,current),itemProvenance(ctx,uid,token,'snapshot_hash',old.snapshot_hash,current.snapshot_hash,current),
    ctx.env.DB.prepare(`UPDATE raise_claims SET state='not_backed',checked_at=NULL WHERE project_id=? AND id IN
      (SELECT l.claim_id FROM raise_claim_evidence l JOIN raise_evidence_items i ON i.id=l.item_id AND i.project_id=l.project_id WHERE i.uid=? AND i.project_id=? AND i.mutation_uid=?)`).bind(ctx.projectId,uid,ctx.projectId,token),
    activity(ctx,old.area,uid,'evidence_changed',evidenceSummary(old,'sharing or pin state changed')),
  ],async()=> (await item(ctx,uid)).version!==expected ? new RaiseEvidenceError('changed',409) : null);
  return decisionItem(ctx,await item(ctx,uid));
}

/** Links require current evidence and verified provenance. */
export async function linkClaim(ctx:RaiseEvidenceContext,claimUid:string,data:Record<string,unknown>,remove=false){
  founderOnly(ctx);if(Object.keys(data).some(k=>!['item_id','item_version','proposal_uid'].includes(k))||!evidenceUid(claimUid)||!evidenceUid(data.item_id))throw new RaiseEvidenceError('invalid',400);
  const claim=await ctx.env.DB.prepare('SELECT id,uid,claim_kind FROM raise_claims WHERE uid=? AND project_id=?').bind(claimUid,ctx.projectId).first<{id:number;uid:string;claim_kind:string}>();
  if(!claim)throw new RaiseEvidenceError('not_found',404);
  const selected=await item(ctx,data.item_id),token=nonce();
  // D5842 part 2: an item may back only the claims its source can honestly back (organic search never backs paying customers).
  if(!remove&&!claimMayBack(selected,claim.claim_kind))throw new RaiseEvidenceError('claim_refused',409);
  const readLink=()=>ctx.env.DB.prepare('SELECT id FROM raise_claim_evidence WHERE project_id=? AND claim_id=? AND item_id=?').bind(ctx.projectId,claim.id,selected.id).first();
  const existing=await readLink();
  if(remove&&!existing)throw new RaiseEvidenceError('not_found',404);
  if(!remove&&existing)throw new RaiseEvidenceError('decided',409);
  if(!remove){
    const expected=version(data.item_version);if(expected!==selected.version||selected.state!=='pinned')throw new RaiseEvidenceError('changed',409);
    const current=await live(ctx,selected);if(current.snapshot_hash!==selected.snapshot_hash)throw new RaiseEvidenceError('changed',409);
  }
  let q:EvidenceProposalRow|null=null;
  if(data.proposal_uid!==undefined){
    if(remove||!evidenceUid(data.proposal_uid))throw new RaiseEvidenceError('invalid',400);
    q=await proposal(ctx,data.proposal_uid,EVIDENCE_LINK_OPTION);const payload=plain(q.payload_json);
    if(q.status!=='proposed')throw new RaiseEvidenceError('decided',409);
    if(q.usage_log_id==null||!q.model||payload?.claim_id!==claimUid||payload?.item_id!==selected.uid||payload?.snapshot_hash!==selected.snapshot_hash)throw new RaiseEvidenceError('changed',409);
    const run=await ctx.env.DB.prepare('SELECT id FROM ai_usage_logs WHERE id=? AND user_id=? AND model=? AND rail_option=? AND record_ref=?').bind(q.usage_log_id,ctx.user.id,q.model,EVIDENCE_LINK_OPTION,recordRef(ctx.projectId)).first();
    if(!run)throw new RaiseEvidenceError('forbidden',403);
  }
  const statements:ReturnType<Env['DB']['prepare']>[]=[];
  if(q)statements.push(ctx.env.DB.prepare(`UPDATE ai_rail_proposals SET status='accepted',decided_payload_json=?,decided_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
    WHERE uid=? AND record_ref=? AND rail_option=? AND status='proposed'`).bind(JSON.stringify({decision_uid:token}),q.uid,recordRef(ctx.projectId),EVIDENCE_LINK_OPTION));
  if(remove){
    statements.push(ctx.env.DB.prepare(`UPDATE raise_claim_evidence SET mutation_uid=? WHERE claim_id=? AND item_id=? AND project_id=? AND EXISTS
      (SELECT 1 FROM projects p JOIN users u ON u.id=? AND u.is_active=1 WHERE p.id=? AND p.deleted_at IS NULL AND p.company_id IS ?
       AND p.founder_id=u.founder_id AND u.role<>'admin' AND (u.role='founder' OR u.spinout_lab_active=1))`)
      .bind(token,claim.id,selected.id,ctx.projectId,ctx.user.id,ctx.projectId,ctx.companyId));
  }else{
    statements.push(ctx.env.DB.prepare(`INSERT INTO raise_claim_evidence(project_id,claim_id,item_id,how,proposal_uid,created_by,mutation_uid)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM raise_evidence_items WHERE id=? AND project_id=? AND state='pinned' AND version=? AND snapshot_hash=?)
      AND (? IS NULL OR EXISTS(SELECT 1 FROM ai_rail_proposals WHERE uid=? AND record_ref=? AND json_extract(decided_payload_json,'$.decision_uid')=?))
      AND EXISTS(SELECT 1 FROM projects p JOIN users u ON u.id=? AND u.is_active=1 WHERE p.id=? AND p.deleted_at IS NULL AND p.company_id IS ?
        AND p.founder_id=u.founder_id AND u.role<>'admin' AND (u.role='founder' OR u.spinout_lab_active=1))`)
      .bind(ctx.projectId,claim.id,selected.id,q?'eadwyn_accepted':'founder',q?.uid??null,ctx.user.id,token,selected.id,ctx.projectId,selected.version,selected.snapshot_hash,
        q?.uid??null,q?.uid??null,recordRef(ctx.projectId),token,ctx.user.id,ctx.projectId,ctx.companyId));
  }
  // A no-op, a duplicate link or a failed permission check cannot leave provenance or activity.
  statements.push(ctx.env.DB.prepare(`INSERT INTO fill_provenance(target_table,target_row_id,target_column,proposal_id,fill_class,proposed_value,written_value,edited,citation_json,model,task,decided_by,target_row_ref,ai_usage_log_id,ai_proposal_id)
    VALUES('raise_claim_evidence',(SELECT id FROM raise_claim_evidence WHERE project_id=? AND claim_id=? AND item_id=? AND mutation_uid=?),'how',NULL,'restatement',?,?,0,?,?,?, ?,?,?,?)`)
    .bind(ctx.projectId,claim.id,selected.id,token,remove?'unlinked':q?'eadwyn_accepted':'founder',remove?'unlinked':q?'eadwyn_accepted':'founder',
      JSON.stringify({source_kind:q?'eadwyn':selected.source_label==='connector'?'connector':'module',source_ref:selected.source_ref,source_label:selected.source_label,
        prior_value:remove?'linked':null,claim_uid:claimUid,item_uid:selected.uid}),q?.model??null,q?EVIDENCE_LINK_OPTION:EVIDENCE_OPTION,ctx.user.id,claimUid,q?.usage_log_id??null,q?.id??null));
  if(remove)statements.push(ctx.env.DB.prepare('DELETE FROM raise_claim_evidence WHERE project_id=? AND claim_id=? AND item_id=? AND mutation_uid=?').bind(ctx.projectId,claim.id,selected.id,token));
  statements.push(ctx.env.DB.prepare("UPDATE raise_claims SET state='not_backed',checked_at=NULL WHERE id=? AND project_id=?").bind(claim.id,ctx.projectId),activity(ctx,selected.area,claimUid,remove?'evidence_unlinked':'evidence_linked',evidenceSummary(selected,remove?'unlinked from a claim':'linked to a claim; its state needs checking')));
  await decideBatch(ctx,statements,async()=>{
    if(q&&(await proposal(ctx,q.uid,EVIDENCE_LINK_OPTION)).status!=='proposed')return new RaiseEvidenceError('decided',409);
    if((await item(ctx,selected.uid)).version!==selected.version)return new RaiseEvidenceError('changed',409);
    const linked=await readLink();
    return remove&&!linked?new RaiseEvidenceError('not_found',404):!remove&&linked?new RaiseEvidenceError('decided',409):null;
  });
  return {claim_id:claimUid,item_id:selected.uid,linked:!remove,how:remove?null:q?'eadwyn_accepted':'founder'};
}

async function evidenceRead<T>(read:()=>Promise<T>):Promise<T|null>{try{return await read();}catch{return null;}}
function parseSourceBlocks(raw:string|undefined){
  try{const blocks:unknown=JSON.parse(raw??'null');if(!Array.isArray(blocks))return null;
    return blocks.map(b=>({dataset:b.dataset,state:b.state,count:b.count,...(b.state==='unreadable'?{reason:'This source could not be read. Try again.'}:{})}));
  }catch{return null;}
}
const unreadableBlock={state:'unreadable',rows:null,has_more:null,reason:'This evidence block could not be read. Try again.'} as const;
/** Independent read blocks; admins receive safe metadata. */
export async function readRaiseEvidence(ctx:RaiseEvidenceContext,query:{limit?:number;offset?:number;refresh?:boolean}={}){
  const limit=query.limit??50,offset=query.offset??0;if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||offset>1000000)throw new RaiseEvidenceError('invalid',400);
  let sources:CollectedEvidence|null=null,refresh:any={refreshed:false,outcome:'founder_only'};
  if(ctx.founder){try{refresh=await buildCandidates(ctx,{force:query.refresh});}catch{refresh={refreshed:false,outcome:'unreadable',reason:'Candidates could not be prepared. Try again.'};}}
  // D1264 (#3287): each claim's state from the pinned evidence, checked on the founder's read; an admin reads the last check.
  let check:ClaimCheck|null=null,claimCheck:any=null;
  if(ctx.founder){try{check=await checkClaims(ctx.env,ctx.projectId);claimCheck={outcome:check.outcome,surfaces:check.surfaces};}
    catch{claimCheck={outcome:'unreadable',surfaces:null,reason:'Claims could not be checked. Try again.'};}}
  const records=new Map(check?.claims.map(c=>[JSON.stringify([c.surface,c.surface_version,c.field_key]),claimRecord(c)])??[]);
  const rawItems=await evidenceRead(()=>ctx.env.DB.prepare(`SELECT * FROM raise_evidence_items WHERE project_id=? AND (?=1 OR (private_reason IS NULL AND kind NOT IN (SELECT value FROM json_each(?)))) ORDER BY id DESC LIMIT ? OFFSET ?`)
    .bind(ctx.projectId,ctx.founder?1:0,JSON.stringify(FOUNDER_CHOSEN_KINDS),limit+1,offset).all<RaiseEvidenceItem>());
  const rawProposals=await evidenceRead(()=>ctx.env.DB.prepare(`SELECT id,uid,source_ref,source_kind,source_label,payload_json,status,usage_log_id,model FROM ai_rail_proposals
    WHERE record_ref=? AND rail_option=? AND kind='proposal' AND status='proposed'
      AND (?=1 OR json_extract(payload_json,'$.private_reason') IS NULL) ORDER BY id DESC LIMIT ? OFFSET ?`)
    .bind(recordRef(ctx.projectId),EVIDENCE_OPTION,ctx.founder?1:0,limit+1,offset).all<EvidenceProposalRow>());
  let sourceCoverage:{blocks_json:string;last_attempt_at:string|null}|null=null;
  if(ctx.founder){
    const refs=[...(rawItems?.results.slice(0,limit)??[]),...(rawProposals?.results.slice(0,limit).map(q=>plain(q.payload_json))??[])]
      .filter((r):r is {kind:string;source_ref:string}=>!!r&&typeof r.kind==='string'&&typeof r.source_ref==='string')
      .map(r=>({kind:r.kind,source_ref:r.source_ref}));
    sources=await collectEvidenceSources(ctx.env,ctx.projectId,ctx.user.id,new Date().toISOString(),[...new Set(refs.map(r=>r.kind))],refs);
    sourceCoverage=await evidenceRead(()=>ctx.env.DB.prepare('SELECT blocks_json,last_attempt_at FROM raise_evidence_refreshes WHERE project_id=?').bind(ctx.projectId).first<{blocks_json:string;last_attempt_at:string|null}>());
  }
  const current=new Map(sources?.candidates.map(c=>[candidateKey(c),c])??[]);
  const items=await(async()=>{try{
    if(!rawItems) return unreadableBlock;const rows=rawItems;
    return {state:'recorded',rows:rows.results.slice(0,limit).map(row=>{
      const found=current.get(candidateKey(row));const rule=EVIDENCE_RULES.find(r=>r.kind===row.kind);
      const failed=rule&&sources?.blocks.some(b=>b.dataset===rule.dataset&&b.state==='unreadable');
      return ctx.founder?founderItem(row,found,!!failed):itemMetadata(row);
    }),has_more:rows.results.length>limit};
  }catch{return unreadableBlock;}})();
  const proposals=await(async()=>{try{
    if(!rawProposals)return unreadableBlock;const rows=rawProposals;
    return {state:'recorded',rows:rows.results.slice(0,limit).map(q=>{const offered=plain(q.payload_json);if(!offered)throw new Error('proposal_unreadable');
      const found=current.get(q.source_ref),fresh=found?.snapshot_hash===offered.snapshot_hash;
      const rule=EVIDENCE_RULES.find(r=>r.kind===offered.kind),failed=rule&&sources?.blocks.some(b=>b.dataset===rule.dataset&&b.state==='unreadable');
      const bankUnavailable=offered.private_reason==='bank'&&(!found||failed);
      const metadata={uid:q.uid,area:offered.area,kind:offered.kind,source_label:offered.source_label,provider:offered.provider,strength:offered.strength,observed_on:offered.observed_on,summary:offered.summary,status:q.status};
      if(!ctx.founder)return metadata;
      return {...metadata,source_table:offered.source_table,source_ref:offered.source_ref,snapshot_hash:bankUnavailable?null:offered.snapshot_hash,value_num:fresh?found?.value_num??null:null,
        value_unit:fresh?found?.value_unit??null:null,currency:fresh?found?.currency??null:null,can_accept:!!fresh,source_state:failed?'unreadable':fresh?'recorded':found?'changed':'not_recorded',
        date_reason:found?.date_reason??'The source observation date is not recorded.',stale:found?.stale??null};
    }),has_more:rows.results.length>limit};
  }catch{return unreadableBlock;}})();
  const claims=await(async()=>{try{
    const rows=await ctx.env.DB.prepare('SELECT id,uid,surface,surface_version,field_key,claim_kind,stated_value,state,checked_at FROM raise_claims WHERE project_id=? ORDER BY id DESC LIMIT ? OFFSET ?')
      .bind(ctx.projectId,limit+1,offset).all<{id:number;uid:string;surface:string;surface_version:string;field_key:string;claim_kind:string;stated_value:string|null;state:string;checked_at:string|null}>();
    const links=await ctx.env.DB.prepare(`SELECT c.uid AS claim_uid,i.uid AS item_uid,i.version AS item_version,l.how FROM raise_claim_evidence l JOIN raise_claims c ON c.id=l.claim_id AND c.project_id=l.project_id
      JOIN raise_evidence_items i ON i.id=l.item_id AND i.project_id=l.project_id WHERE l.project_id=? AND (?=1 OR (i.private_reason IS NULL AND i.kind NOT IN (SELECT value FROM json_each(?)))) AND c.uid IN (SELECT value FROM json_each(?))`).bind(ctx.projectId,ctx.founder?1:0,JSON.stringify(FOUNDER_CHOSEN_KINDS),JSON.stringify(rows.results.slice(0,limit).map(r=>r.uid))).all<{claim_uid:string;item_uid:string;item_version:number;how:string}>();
    return {state:'recorded',rows:rows.results.slice(0,limit).map(row=>ctx.founder?{...row,record:records.get(JSON.stringify([row.surface,row.surface_version,row.field_key]))??null,links:links.results.filter(l=>l.claim_uid===row.uid)}:
      {uid:row.uid,surface:row.surface,claim_kind:row.claim_kind,state:row.state,checked_at:row.checked_at}),has_more:rows.results.length>limit};
  }catch{return unreadableBlock;}})();
  const coverage=await(async()=>{try{const result=await ctx.env.DB.prepare(`SELECT area,source_label,state,visibility,COUNT(*) AS count FROM raise_evidence_items
    WHERE project_id=? AND (?=1 OR (private_reason IS NULL AND kind NOT IN (SELECT value FROM json_each(?)))) GROUP BY area,source_label,state,visibility`).bind(ctx.projectId,ctx.founder?1:0,JSON.stringify(FOUNDER_CHOSEN_KINDS))
      .all<{area:string;source_label:string;state:string;visibility:string;count:number}>();return {state:'recorded',groups:result.results};}
    catch{return {state:'unreadable',groups:null,reason:'Coverage could not be read. Try again.'};}})();
  // D1266 (#3289): who opened the shared evidence in the last 30 days (`open_evidence`), for the founders and the venture's admins.
  const opens=await(async()=>{try{const rows=await ctx.env.DB.prepare(`SELECT COALESCE(NULLIF(TRIM(u.display_name),''),u.name) AS investor,l.user_id,l.created_at AS at FROM data_room_access_log l
      JOIN users u ON u.id=l.user_id WHERE l.project_id=? AND l.action='open_evidence' AND datetime(l.created_at)>datetime('now','-30 days') ORDER BY l.created_at DESC,l.id DESC LIMIT 200`)
      .bind(ctx.projectId).all<{investor:string;user_id:number;at:string}>();
    const all=rows.results||[];
    return {state:'recorded',days:30,count:all.length,investors:new Set(all.map(r=>r.user_id)).size,capped:all.length>=200,rows:all.slice(0,20).map(r=>({investor:r.investor,at:r.at}))};}
    catch{return {state:'unreadable',days:30,count:null,investors:null,rows:null,reason:'Investor opens could not be read. Try again.'};}})();
  return {items,opens,proposals,claims,coverage,sources:ctx.founder?parseSourceBlocks(sourceCoverage?.blocks_json):null,source_coverage_at:ctx.founder?sourceCoverage?.last_attempt_at??null:null,live_sources:ctx.founder?sources?.blocks??null:null,refresh,claim_check:claimCheck,permissions:{can_decide:ctx.founder,can_share:ctx.founder},limit,offset};
}

// D1265 (#3288): what an investor may see of the pack, and the one read SCORING uses.
export type EvidenceAudienceVia='data_room'|'round_call'|'invited';
export type EvidenceAudience={investorUserId:number;via:EvidenceAudienceVia[];grantId:number|null;folders:FolderScope;committed:boolean};
/** An investor in the raise (#2430 owner question 3): a data-room grant, a round-call recipient or an invited investor.
 *  An advisor grant has no evidence scope to read (no such column; this part has no migration), so it admits no one. */
export async function evidenceAudience(env:Env,projectId:number,investorUserId:number,throwOnError=false):Promise<EvidenceAudience|null>{
  const row=await env.DB.prepare(`SELECT
      (SELECT g.id FROM data_room_grants g WHERE g.project_id=p.id AND g.investor_user_id=u.id AND g.status='active'
        AND (g.expires_at IS NULL OR datetime(g.expires_at)>datetime('now')) ORDER BY g.id LIMIT 1) AS grant_id,
      EXISTS(SELECT 1 FROM round_call_recipients r JOIN round_calls c ON c.id=r.call_id
        WHERE c.project_id=p.id AND r.investor_user_id=u.id AND c.state IN ('sent','closed')) AS recipient,
      EXISTS(SELECT 1 FROM deals d WHERE d.project_id=p.id AND (EXISTS(SELECT 1 FROM deal_invitations i WHERE i.deal_id=d.id AND i.investor_user_id=u.id)
        OR EXISTS(SELECT 1 FROM commitments k WHERE k.deal_id=d.id AND k.investor_user_id=u.id))) AS invited
    FROM projects p JOIN users u ON u.id=? AND u.is_active=1 AND u.role<>'admin'
    WHERE p.id=? AND p.deleted_at IS NULL AND (p.founder_id IS NULL OR u.founder_id IS NULL OR u.founder_id<>p.founder_id)`)
    .bind(investorUserId,projectId).first<{grant_id:number|null;recipient:number;invited:number}>();
  if(!row)return null;
  const via:EvidenceAudienceVia[]=[];
  if(row.grant_id!=null)via.push('data_room');if(Number(row.recipient)===1)via.push('round_call');if(Number(row.invited)===1)via.push('invited');
  if(!via.length)return null;
  const grantId=row.grant_id==null?null:Number(row.grant_id);
  // No grant opens no folder: an empty scope, so tierAdmits refuses every file.
  return {investorUserId,via,grantId,folders:grantId==null?new Set<number>():await grantFolderScope(env,grantId,throwOnError),committed:await investorCommitted(env,projectId,investorUserId,throwOnError)};
}
/** The NDA the room uses. D4631 part 2: the shared rule (services/dealAccess.ts), the same one the data room and the deal read. */
export async function evidenceNda(env:Env,projectId:number,investorUserId:number):Promise<boolean>{
  return hasActiveVentureNda(env,projectId,investorUserId);
}
/** Bank-derived figures (owner question 1) may carry a value after the NDA; never a bank line, a balance or one investor's money. */
const BANK_FIGURES=new Set(['bank-runway','bank-revenue','mapped-bank-spend','kpi-snapshot']);
const ONE_INVESTOR=new Set(['round-call-response','typed-commitment','confirmed-receipt','accepted-safe']);
/** The data-room file an item stands on, when it stands on one. */
const FILE_KINDS=new Set(['bank-statement','revenue-proof']);
function valueWithheld(row:Pick<RaiseEvidenceItem,'kind'|'private_reason'>):string|null{
  if(ONE_INVESTOR.has(row.kind))return 'One investor’s money is not shared with another investor.';
  if(row.private_reason==='bank'&&!BANK_FIGURES.has(row.kind))return 'A bank line is never shared; the item says it is recorded.';
  return null;
}
const SHARED_MAX=500;
/** D6864 (RA-32): evidence the founder adds by hand. Source "Typed: stated by you", strength Anecdote, Private on save. */
export const TYPED_EVIDENCE_KIND='stated-by-founder';
export const TYPED_EVIDENCE_TABLE='raise_evidence_typed';
const isTypedEvidence=(r:{kind:string;source_table:string}):boolean=>r.kind===TYPED_EVIDENCE_KIND&&r.source_table===TYPED_EVIDENCE_TABLE;
type CurrentShared={row:RaiseEvidenceItem;stale:boolean|null};
/** Pinned items shared beyond Private whose source still matches the fingerprint the founder accepted, computed now. */
async function currentShared(env:Env,projectId:number):Promise<{rows:CurrentShared[];partial:boolean}>{
  const shared=await env.DB.prepare(`SELECT * FROM raise_evidence_items WHERE project_id=? AND state='pinned' AND visibility IN ('summary','after_nda') ORDER BY id LIMIT ?`)
    .bind(projectId,SHARED_MAX).all<RaiseEvidenceItem>();
  const byOwner=new Map<number,RaiseEvidenceItem[]>();
  const rows:CurrentShared[]=[];let partial=false;const now=new Date().toISOString();
  for(const row of shared.results||[]){
    // D6864: evidence typed by hand is its own source; there is nothing to re-collect, so it stays as stated.
    if(isTypedEvidence(row)){rows.push({row,stale:null});continue;}
    if(row.accepted_by==null)continue;const k=Number(row.accepted_by);byOwner.set(k,[...(byOwner.get(k)??[]),row]);}
  // The bank owner is the founder who accepted the item, never the reader.
  for(const [owner,group] of byOwner){
    let sources:CollectedEvidence;
    try{sources=await collectEvidenceSources(env,projectId,owner,now,[...new Set(group.map(r=>r.kind))],group.map(r=>({kind:r.kind,source_ref:r.source_ref})));}
    catch{partial=true;continue;}
    const current=new Map(sources.candidates.map(c=>[candidateKey(c),c]));
    for(const row of group){
      const rule=EVIDENCE_RULES.find(r=>r.kind===row.kind);
      if(!rule||sources.blocks.some(b=>b.dataset===rule.dataset&&b.state==='unreadable')){partial=true;continue;}
      const found=current.get(candidateKey(row));
      if(found&&found.snapshot_hash===row.snapshot_hash)rows.push({row,stale:found.stale});
    }
  }
  return {rows,partial};
}
/** A quote needs its interview's consent now, not only when it was accepted. */
async function quoteConsented(env:Env,projectId:number,row:RaiseEvidenceItem):Promise<boolean>{
  if(row.kind!=='consented-quote'&&row.private_reason!=='quote')return true;
  if(row.source_table!=='discovery_interviews')return false;
  const id=Number(row.source_ref.split(':')[0]);if(!Number.isSafeInteger(id)||id<1)return false;
  return !!await env.DB.prepare('SELECT 1 AS yes FROM discovery_interviews WHERE id=? AND project_id=? AND quote_consent=1').bind(id,projectId).first();
}
/** A file the room would refuse this reader is refused here too: its tier, expiry, the grant's folders, then its NDA gate. */
async function fileAdmits(env:Env,projectId:number,row:RaiseEvidenceItem,aud:EvidenceAudience,nda:boolean):Promise<boolean>{
  if(!FILE_KINDS.has(row.kind))return true;
  const id=Number(row.source_ref.split(':')[0]);if(!Number.isSafeInteger(id)||id<1)return false;
  const file=row.kind==='revenue-proof'
    ?await env.DB.prepare(`SELECT d.visibility,d.access_tier,d.access_expires_at,d.folder_id FROM revenue_entries r JOIN data_room_files d ON d.id=r.proof_document_id AND d.project_id=r.project_id WHERE r.id=? AND r.project_id=?${await liveFiles(env.DB,'d')}`).bind(id,projectId).first<any>()
    :await env.DB.prepare(`SELECT visibility,access_tier,access_expires_at,folder_id FROM data_room_files WHERE id=? AND project_id=?${await liveFiles(env.DB)}`).bind(id,projectId).first<any>();
  return !!file&&tierAdmits(file,aud.committed,Date.now(),aud.folders)&&(file.visibility==='open'||(file.visibility==='nda'&&nda));
}
async function logOpenEvidence(env:Env,projectId:number,userId:number){
  try{await env.DB.prepare(`INSERT INTO data_room_access_log(project_id,file_id,user_id,action,created_at) VALUES(?,NULL,?,'open_evidence',?)`).bind(projectId,userId,new Date().toISOString()).run();}
  catch{console.error('[raise_evidence] open_evidence log insert failed');}
}
function sharedClaims(env:Env,projectId:number,itemUids:string[]){
  return env.DB.prepare(`SELECT DISTINCT c.uid,c.surface,c.claim_kind,c.state,c.checked_at,i.uid AS item_uid FROM raise_claim_evidence l
    JOIN raise_claims c ON c.id=l.claim_id AND c.project_id=l.project_id JOIN raise_evidence_items i ON i.id=l.item_id AND i.project_id=l.project_id
    WHERE l.project_id=? AND i.uid IN (SELECT value FROM json_each(?)) ORDER BY c.id`).bind(projectId,JSON.stringify(itemUids))
    .all<{uid:string;surface:string;claim_kind:string;state:string;checked_at:string|null;item_uid:string}>();
}
const BEFORE_NDA='Figures, files and quotes open once the NDA is signed.';
/** The investor's read (owner questions 1–4): before the NDA, coverage only; after it, each item the founder shared, After NDA
 *  with its value and Summary without. Never a private item, a balance, a bank line, another investor's name or money, an
 *  unconsented quote or a file the room refuses. Each open writes `open_evidence`. */
export async function investorEvidence(env:Env,projectId:number,investorUserId:number){
  const aud=await evidenceAudience(env,projectId,investorUserId);
  if(!aud)throw new RaiseEvidenceError('not_found',404);
  const nda=await evidenceNda(env,projectId,investorUserId);
  const view=await sharedView(env,projectId,aud,nda);
  await logOpenEvidence(env,projectId,investorUserId);
  return view;
}
/** #6629 (D6629): the same read for the deal summary PDF, by the same audience, NDA and sharing rules, and not logged:
 *  the download writes its own `data_room_access_log` row once the file is made. Null for a reader with no audience. */
export async function investorEvidenceView(env:Env,projectId:number,investorUserId:number){
  const aud=await evidenceAudience(env,projectId,investorUserId);
  if(!aud)return null;
  return sharedView(env,projectId,aud,await evidenceNda(env,projectId,investorUserId));
}
/** #6173 (D6173): the investment case's Main evidence, the coverage this investor's `investorEvidence` read shows, by
 *  the same audience, NDA and sharing rules. Counts by area, kind and source only, never an item; not logged as an open,
 *  since nothing is opened (the Evidence block's own read logs `open_evidence`). `null` when the investor is no audience. */
export async function investorEvidenceCoverage(env:Env,projectId:number,investorUserId:number){
  const aud=await evidenceAudience(env,projectId,investorUserId);
  if(!aud)return null;
  const view=await sharedView(env,projectId,aud,await evidenceNda(env,projectId,investorUserId));
  return {coverage:view.coverage,partial:view.partial};
}
/** #6172: Team evidence metadata through the same sharing gates as the Evidence tab.
 * Caller has already checked deal access and NDA. No item or individual score is disclosed. */
export async function dealTeamEvidence(env: Env, projectId: number, userId: number, staffOrOwner: boolean) {
  const audience = staffOrOwner ? STAFF_AUDIENCE(userId) : await evidenceAudience(env, projectId, userId);
  if (!audience) return { state: 'not_recorded', reason: 'No Team evidence is shared with you on this deal.' };
  const view = await sharedView(env, projectId, audience, true);
  if (!('groups' in view.coverage)) return view.coverage;
  const teamKinds = new Set(EVIDENCE_RULES.filter(rule => rule.backs.includes('team')).map(rule => rule.kind));
  const groups = view.coverage.groups.filter(group => teamKinds.has(group.kind));
  return { state: 'recorded', data: { groups, partial: view.partial, source: 'Shared Team evidence' } };
}
/** D6167 (#6167, D4631's `staff` audience): an Admin or an Operating Partner on the deal page reads the projection an
 *  investor reads, never the founder's own pack: what the founder shared beyond Private, through every grant's folders,
 *  not as a committed investor. `nda` is the caller's: the admin is exempt, the venture's NDA binds a partner (D4631). */
const STAFF_AUDIENCE=(staffUserId:number):EvidenceAudience=>({investorUserId:staffUserId,via:[],grantId:null,folders:null,committed:false});
/** Each staff open is logged as `open_evidence_staff`, apart from investors' `open_evidence`, so the founder's
 *  "who opened" list (D1266) never counts the studio as an investor. */
export async function staffEvidence(env:Env,projectId:number,staffUserId:number,nda:boolean){
  const view=await sharedView(env,projectId,STAFF_AUDIENCE(staffUserId),nda);
  try{await env.DB.prepare(`INSERT INTO data_room_access_log(project_id,file_id,user_id,action,created_at) VALUES(?,NULL,?,'open_evidence_staff',?)`).bind(projectId,staffUserId,new Date().toISOString()).run();}
  catch{console.error('[raise_evidence] open_evidence_staff log insert failed');}
  return {...view,reader:'staff' as const};
}
/** The projection an investor reads, and the founder's preview of it: the same rules, with no log. */
async function sharedView(env:Env,projectId:number,aud:EvidenceAudience,nda:boolean,only:ReadonlySet<string>|null=null){
  let admitted:CurrentShared[]|null=null,partial=false;
  try{
    const current=await currentShared(env,projectId);partial=current.partial;admitted=[];
    for(const c of current.rows)if((!only||only.has(c.row.uid))&&await quoteConsented(env,projectId,c.row)&&await fileAdmits(env,projectId,c.row,aud,nda))admitted.push(c);
  }catch{admitted=null;}
  const unreadable={state:'unreadable',reason:'The shared evidence could not be read. Try again.'} as const;
  const coverage=admitted==null?unreadable:{state:'recorded',groups:[...admitted.reduce((m,{row})=>{
    const k=JSON.stringify([row.area,row.kind,row.source_label]);const g=m.get(k)??{area:row.area,kind:row.kind,source_label:row.source_label,count:0,newest:null as string|null};
    g.count+=1;if(row.observed_on&&(!g.newest||row.observed_on>g.newest))g.newest=row.observed_on;m.set(k,g);return m;
  },new Map<string,{area:string;kind:string;source_label:string;count:number;newest:string|null}>()).values()]};
  if(!nda)return {nda_signed:false,before_nda:BEFORE_NDA,coverage,items:null,claims:null,partial};
  let ledger:Map<string,Record<string,unknown>>|null=new Map();
  if(admitted?.some(a=>isLedgerEvidence(a.row))){try{ledger=await ledgerContexts(env,projectId,admitted.filter(a=>isLedgerEvidence(a.row)).map(a=>a.row.uid));}catch{ledger=null;}}
  let searchConsole:Map<string,Record<string,unknown>>|null=new Map();
  if(admitted?.some(a=>isSearchConsoleEvidence(a.row))){try{searchConsole=await searchConsoleContexts(env,projectId,admitted.filter(a=>isSearchConsoleEvidence(a.row)).map(a=>a.row.uid));}catch{searchConsole=null;}}
  const items=admitted==null||ledger==null||searchConsole==null?unreadable:{state:'recorded',rows:admitted.flatMap(({row,stale})=>{
    const context=isLedgerEvidence(row)?ledger!.get(row.uid):undefined;
    // D5837: a ledger fact travels only with its own line's context; without it (no current selection) it is not shown.
    if(isLedgerEvidence(row)&&!context)return [];
    // D5842 part 2: the same for a Search Console aggregate: its window, metric, units and coverage, never the property's URL.
    const scContext=isSearchConsoleEvidence(row)?searchConsole!.get(row.uid):undefined;
    if(isSearchConsoleEvidence(row)&&!scContext)return [];
    const base={uid:row.uid,area:row.area,kind:row.kind,source_label:row.source_label,provider:row.provider,strength:row.strength,observed_on:row.observed_on,summary:row.summary,stale,sharing:row.visibility,
      ...(context?{ledger:row.visibility==='after_nda'&&!valueWithheld(row)?context:{...context,amount:null}}:{}),
      ...(scContext?{search_console:row.visibility==='after_nda'?scContext:{...scContext,value:null,numerator:null,denominator:null}}:{})};
    if(row.visibility!=='after_nda')return {...base,value_num:null,value_unit:null,currency:null,value_reason:'Shared as a summary only.'};
    const withheld=valueWithheld(row);
    return withheld?{...base,value_num:null,value_unit:null,currency:null,value_reason:withheld}:{...base,value_num:row.value_num,value_unit:row.value_unit,currency:row.currency,value_reason:row.value_num==null?'No figure is recorded for this item.':null};
  })};
  let claims:any=unreadable;
  if(admitted){try{const res=await sharedClaims(env,projectId,admitted.map(a=>a.row.uid));const by=new Map<string,any>();
    for(const r of res.results||[]){const c=by.get(r.uid)??{uid:r.uid,surface:r.surface,claim_kind:r.claim_kind,state:r.state,checked_at:r.checked_at,items:[] as string[]};c.items.push(r.item_uid);by.set(r.uid,c);}
    claims={state:'recorded',rows:[...by.values()]};}catch{claims=unreadable;}}
  return {nda_signed:true,before_nda:null,coverage,items,claims,partial};
}

/** D1266 (#3289): the investor the founder previews as — invited, holding an unscoped grant, not committed. */
const PREVIEW_AUDIENCE:EvidenceAudience={investorUserId:0,via:['data_room'],grantId:null,folders:null,committed:false};
export const PREVIEW_AS='An invited investor with a data-room grant to every folder, not yet committed. A grant scoped to some folders, or a committed-only file, opens less or more.';
/** See as an investor (VR11) and the Share dialog's "Who can see this now" (VR5): the investor's own projection, never logged
 *  as an open, and the number of investors who hold a grant and an NDA now. Counts only: no investor is named here. */
/** D6864 (RA-27/RA-28): what a pack shared outside Axal shows, built on the founder's own preview reader (no grant scope, not
 *  committed) so it shows no more than an invited investor on Axal would at the same point. `only` narrows it to the items
 *  the founder ticked. Never logged as an investor open. */
export async function outsidePackView(env:Env,projectId:number,nda:boolean,only:ReadonlySet<string>|null){
  return sharedView(env,projectId,PREVIEW_AUDIENCE,nda,only);
}
export async function previewEvidence(ctx:RaiseEvidenceContext,nda:boolean){
  founderOnly(ctx);
  const view=await sharedView(ctx.env,ctx.projectId,PREVIEW_AUDIENCE,nda);
  const audience=await evidenceRead(()=>ctx.env.DB.prepare(`SELECT COUNT(DISTINCT g.investor_user_id) AS grants,
      COUNT(DISTINCT CASE WHEN EXISTS(SELECT 1 FROM pairwise_ndas n JOIN users owner ON owner.id=n.party_a_user_id JOIN projects p ON p.founder_id=owner.founder_id
        WHERE p.id=g.project_id AND COALESCE(owner.is_active,1)=1 AND n.party_b_user_id=g.investor_user_id AND n.status='active' AND (n.valid_until IS NULL OR datetime(n.valid_until)>datetime('now')))
        THEN g.investor_user_id END) AS ndas
    FROM data_room_grants g JOIN users u ON u.id=g.investor_user_id AND u.is_active=1
    WHERE g.project_id=? AND g.status='active' AND (g.expires_at IS NULL OR datetime(g.expires_at)>datetime('now'))`).bind(ctx.projectId).first<{grants:number;ndas:number}>());
  return {...view,preview:true,preview_as:PREVIEW_AS,
    audience:audience?{state:'recorded',data_room:Number(audience.grants)||0,nda_signed:Number(audience.ndas)||0}:{state:'unreadable',data_room:null,nda_signed:null,reason:'Who can see this could not be read. Try again.'}};
}

/** D10648 part 2 (#10648): the same preview for one named investor, by a grant of this venture. The audience, folders,
 *  commitment and NDA are that investor's own as recorded now, never the caller's word for them. A scope or
 *  commitment that cannot be read fails the preview, where the investor's own read only opens less. An ended grant is not the
 *  whole answer: an investor on a sent round call or an invited one still reads, so `via` says how. Never logged as an open. */
export async function previewEvidenceForGrant(ctx:RaiseEvidenceContext,grantUid:string){
  founderOnly(ctx);
  const grant=await ctx.env.DB.prepare('SELECT investor_user_id FROM data_room_grants WHERE uid=? AND project_id=?').bind(grantUid,ctx.projectId).first<{investor_user_id:number}>();
  if(!grant)throw new RaiseEvidenceError('not_found',404);
  const investor=Number(grant.investor_user_id),aud=await evidenceAudience(ctx.env,ctx.projectId,investor,true);
  if(!aud)return {preview:true as const,grant_uid:grantUid,open:false as const,reason:'This investor can read none of this venture’s evidence now: the grant has ended or the account is closed.'};
  const view=await sharedView(ctx.env,ctx.projectId,aud,await evidenceNda(ctx.env,ctx.projectId,investor));
  return {...view,preview:true as const,grant_uid:grantUid,open:true as const,via:aud.via,all_folders:aud.folders===null,committed:aud.committed};
}

/**
 * D5837: what a reader learns about a shared ledger fact, by item uid: the figure, the one line's label, the report, basis,
 * currency, period and revision it was read from, and its exact amount. Never another line, the report itself, the snapshot
 * uid or the connection. Only current selections: a withdrawn or replaced one has no context, so its item is not shown.
 */
export async function ledgerContexts(env:Env,projectId:number,itemUids:string[]):Promise<Map<string,Record<string,unknown>>>{
  if(!itemUids.length)return new Map();
  const rows=(await env.DB.prepare(`SELECT i.uid AS item_uid,s.figure,s.report,s.line_label,s.basis,s.currency,s.period_start,s.period_end,s.as_of,s.revision,s.provider,s.amount
    FROM raise_ledger_selections s JOIN raise_evidence_items i ON i.id=s.item_id AND i.project_id=s.project_id
    WHERE s.project_id=? AND s.status='current' AND i.uid IN (SELECT value FROM json_each(?))`).bind(projectId,JSON.stringify(itemUids)).all<Record<string,any>>()).results??[];
  return new Map(rows.map(r=>[String(r.item_uid),{figure:r.figure,report:r.report,line:r.line_label,basis:r.basis,currency:r.currency,
    period:r.as_of?{as_of:r.as_of}:{start:r.period_start,end:r.period_end},revision:Number(r.revision),provider:r.provider,amount:r.amount}]));
}

/**
 * D5842 part 2: what a reader learns about a shared Search Console aggregate, by item uid: the metric and its words, unit,
 * the week and its time zone, search type, coverage, the meaning sentence and the value. Never the property's URL, a page,
 * a query, a fingerprint or another property. Only current selections: a withdrawn or replaced one has none, so it is not shown.
 */
export async function searchConsoleContexts(env:Env,projectId:number,itemUids:string[]):Promise<Map<string,Record<string,unknown>>>{
  if(!itemUids.length)return new Map();
  const rows=(await env.DB.prepare(`SELECT i.uid AS item_uid,s.metric,s.unit,s.week_start,s.week_end,s.search_type,s.value,s.numerator,s.denominator,s.days_reported,s.days_not_returned
    FROM raise_search_console_selections s JOIN raise_evidence_items i ON i.id=s.item_id AND i.project_id=s.project_id
    WHERE s.project_id=? AND s.status='current' AND i.uid IN (SELECT value FROM json_each(?))`).bind(projectId,JSON.stringify(itemUids)).all<Record<string,any>>()).results??[];
  return new Map(rows.map(r=>[String(r.item_uid),{metric:r.metric,label:SEARCH_CONSOLE_METRIC_UNITS[r.metric as SearchConsoleMetric]?.label??null,unit:r.unit,
    search_type:r.search_type,data_state:'final',aggregation_type:'byProperty',timezone:PROVIDER_TIMEZONE,window:{from:r.week_start,to:r.week_end},
    coverage:{days:7,days_reported:Number(r.days_reported),days_not_returned:Number(r.days_not_returned)},meaning:SEARCH_CONSOLE_MEANING,
    value:r.value==null?null:Number(r.value),numerator:r.numerator==null?null:Number(r.numerator),denominator:r.denominator==null?null:Number(r.denominator)}]));
}

async function sha256Hex(text:string){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
/** The one read SCORING uses (owner question 6): only items shared beyond Private, current at read, with a hash of exactly what was read. */
export async function evidencePack(env:Env,projectId:number,opts:{audience:'scoring'}){
  if(opts?.audience!=='scoring')throw new RaiseEvidenceError('invalid',400);
  const current=await currentShared(env,projectId);
  // D5837, D5842 part 2: model scoring stays outside both founder-chosen pilots, so neither is in the scoring pack.
  const items=current.rows.filter(({row})=>!isFounderChosen(row)).map(({row,stale})=>{const withheld=valueWithheld(row);const rule=EVIDENCE_RULES.find(r=>r.kind===row.kind);
    return {uid:row.uid,area:row.area,kind:row.kind,source_label:row.source_label,provider:row.provider,strength:row.strength,observed_on:row.observed_on,stale,
      sharing:row.visibility,backs:[...(rule?.backs??[])],value_num:withheld?null:row.value_num,value_unit:withheld?null:row.value_unit,currency:withheld?null:row.currency};})
    .sort((a,b)=>a.uid<b.uid?-1:a.uid>b.uid?1:0);
  const res=await sharedClaims(env,projectId,items.map(i=>i.uid));
  const claims=[...new Map((res.results||[]).map(r=>[r.uid,{uid:r.uid,surface:r.surface,claim_kind:r.claim_kind,state:r.state}])).values()].sort((a,b)=>a.uid<b.uid?-1:a.uid>b.uid?1:0);
  const pack_hash=await sha256Hex(JSON.stringify({project_id:projectId,items,claims}));
  return {audience:'scoring' as const,items,claims,partial:current.partial,pack_hash};
}
