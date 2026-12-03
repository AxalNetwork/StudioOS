/** D8820 (#8820), GR-32/33/38–41: publication-level Beehiiv figures and serving-member actions. */
import React, { useRef, useState } from 'react';
import { beehiivApi } from '../../lib/api/beehiiv.js';
import { StateChip, DataState } from '../../ui/Honesty.jsx';
import Sheet from '../../ui/Sheet.jsx';
import Lightbox from '../../ui/Lightbox.jsx';
import { BTN_PRIMARY, BTN_SECONDARY, LINK, MUTED } from './publish/SendParts.jsx';
import GrowProposalDestinations from './GrowProposalDestinations.jsx';
import { beehiivView, CONNECT_HREF, count, rate, syncSentence } from './growFromBeehiiv.js';

export const BEEHIIV_CARD = 'min-w-0 rounded-xl border border-axal-hairline bg-white p-4 text-sm text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
export default function GrowFromBeehiiv(props) { return <BeehiivPart key={props.projectId} {...props}/>; }
function BeehiivPart({ part, projectId, slug = 'distribution', reload, channels = [], api = beehiivApi }) {
  const v = beehiivView(part), revenue = slug === 'revenue-and-traction';
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [note, setNote] = useState('');
  const [modal, setModal] = useState(null), [revision, setRevision] = useState(0);
  const lock = useRef(false);
  const act = async(fn, success) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { const r = await fn(); setNote(typeof success === 'function' ? success(r) : success || 'Saved.'); setModal(null); setRevision(n=>n+1); reload?.({keepParts:true}); }
    catch(e) { setError(e?.data?.detail || e?.message || 'That change could not be saved. Nothing changed; try again.'); }
    finally { lock.current = false; setBusy(false); }
  };
  return <section id="from-beehiiv" className={`${BEEHIIV_CARD} flex scroll-mt-4 flex-col gap-3`} aria-label="From Beehiiv" data-testid={`cycle-part-beehiiv-${slug}`}>
    <header className="flex flex-wrap items-start justify-between gap-3"><div><span className={`text-xs ${MUTED}`}>From Beehiiv{v.publication ? ` · ${v.publication}` : ''}</span><h2 className="text-base font-bold">From Beehiiv{revenue ? ' · Subscribers, not revenue' : ''}</h2></div><div className="flex flex-wrap items-center gap-2"><span className={`text-xs ${MUTED}`}>{v.source}</span>
      {revenue ? v.canSync && <a className={LINK} href={`/grow/distribution?project_id=${projectId}#from-beehiiv`}>Sync on Distribution →</a> : v.canSync && <><button type="button" className={BTN_PRIMARY} disabled={busy} onClick={()=>act(()=>api.sync(projectId),r=>syncSentence(r?.counts))}>{busy ? 'Syncing…' : 'Sync from Beehiiv'}</button><button type="button" className={BTN_SECONDARY} disabled={busy} onClick={()=>setModal({kind:'publication'})}>Change publication</button></>}
    </div></header>
    {v.note && <p className={MUTED}>{v.note}</p>}
    {v.state === 'loading' ? <BeehiivLoading label="Loading Beehiiv figures"/> : v.state === 'unreadable' ? <DataState state="unavailable" reason={v.reason || 'The Beehiiv figures could not be read.'} onRetry={reload}/> : v.state !== 'ok' ? <div className="space-y-2"><DataState state="not_recorded" reason={v.reason || 'Beehiiv has not been synced for this venture yet.'}/>{v.state === 'not_linked' && <>{v.canDelete && <a className={LINK} href={CONNECT_HREF}>Connect Beehiiv →</a>}{v.canDelete && !revenue && <button type="button" className={`${BTN_SECONDARY} ml-2`} onClick={()=>setModal({kind:'publication'})}>Choose publication</button>}</>}</div> : <>
      {!v.connected && <p className={MUTED}><StateChip kind="not_recorded" label="Not connected"/> These are the last figures read.</p>}
      <div className={`grid grid-cols-2 gap-3 ${revenue ? '' : 'xl:grid-cols-5'}`} data-testid="beehiiv-figures">{v.figuresFailed && <DataState state="unavailable" reason={v.figuresReason} onRetry={reload}/>} {v.figures.map(f=><div key={f.kind} className="flex min-w-0 flex-col gap-1 rounded-lg border border-axal-hairline p-3 dark:border-gray-700"><span className={MUTED}>{f.label}</span>{f.text === 'Not recorded' ? <DataState state="not_recorded" reason={f.reason || 'Beehiiv gave no figure.'}/> : <><strong className="break-words font-mono text-xl">{f.text}</strong><span className={`text-xs ${MUTED}`}>{f.change ? `${f.change.delta >= 0 ? '+' : ''}${f.change.delta} since ${f.change.since}` : f.unit === 'rate' ? 'Publication, on the snapshot day' : ''}</span></>}<span className={`text-xs ${MUTED}`}>{f.source}</span>{v.canDelete && f.id != null && <button type="button" className={`${LINK} self-start`} disabled={busy} aria-label={`Delete ${f.label}`} onClick={()=>setModal({kind:'fact', row:f})}>Delete</button>}</div>)}</div>
      {!revenue && (v.postsFailed ? <DataState state="unavailable" reason={v.postsReason} onRetry={reload}/> : <BeehiivPosts posts={v.posts} canDelete={v.canDelete} busy={busy} onDelete={row=>setModal({kind:'post',row})}/>)}
    </>}
    {!revenue && v.proposal?.state === 'pending' && <div className="space-y-2 rounded-xl border border-violet-200 bg-violet-50 p-3 dark:border-violet-900 dark:bg-violet-950"><p className={`text-xs ${MUTED}`}>Proposed from your Beehiiv publication</p><h3 className="font-bold">{v.proposal.sentence}</h3><p>Readers who arrive from the newsletter will count toward that channel.</p>{v.proposal.can_decide && <div className="flex flex-wrap gap-2"><button type="button" className={BTN_SECONDARY} disabled={busy} onClick={()=>setModal({kind:'channel'})}>Accept</button><button type="button" className={BTN_SECONDARY} disabled={busy} onClick={()=>act(()=>api.dismissChannel(projectId),'Dismissed. It will not be asked again.')}>Dismiss</button></div>}</div>}
    {!revenue && projectId && (v.proposal?.state === 'accepted' || revision>0) && <GrowProposalDestinations projectId={projectId} source="beehiiv" revision={revision} onChanged={reload} canUndo={v.canSync}/>}
    {note && <p role="status">{note}</p>}{error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    {modal?.kind === 'publication' && <BeehiivPublicationPicker projectId={projectId} api={api} onClose={()=>setModal(null)} onSaved={()=>{setModal(null);reload?.();}}/>}
    {modal?.kind === 'channel' && <ChannelDialog channels={channels} busy={busy} error={error} publication={v.publication} onClose={()=>!busy&&setModal(null)} onAccept={extra=>act(()=>api.acceptChannel(projectId,extra),'Tracked as a Distribution channel.')}/>}
    {(modal?.kind === 'fact' || modal?.kind === 'post') && <BeehiivDialog title={modal.kind === 'post' ? 'Delete this post’s figures?' : 'Delete this figure?'} testId="beehiiv-delete" onCancel={()=>!busy&&setModal(null)} actions={<><button type="button" className={BTN_SECONDARY} disabled={busy} onClick={()=>setModal(null)}>Cancel</button><button type="button" className={`${BTN_SECONDARY} text-red-700 dark:text-red-300`} disabled={busy} onClick={()=>act(()=>modal.kind === 'post' ? api.deletePost(projectId,modal.row.id) : api.deleteFact(projectId,modal.row.id),'Deleted. The next sync will not bring it back.')}>{busy?'Deleting…':'Delete'}</button></>}><p>{modal.row.label || modal.row.title}</p><p>The next sync will not bring it back.{modal.kind === 'post' ? ' The post stays in Beehiiv.' : ''}</p>{error && <p role="alert">{error}</p>}</BeehiivDialog>}
  </section>;
}
export function BeehiivLoading({label}) { return <div aria-busy="true" role="status" aria-label={label} className="space-y-3">{[1,2,3].map(n=><div key={n} className="h-8 rounded bg-gray-100 motion-safe:animate-pulse dark:bg-gray-800"/>)}</div>; }
export function BeehiivPosts({posts,canDelete=false,busy=false,onDelete,recent=false}) {
  const rows = recent ? posts.slice(0,5) : posts.slice(0,20);
  if (!rows.length) return <DataState state="not_recorded" reason="No sent posts have been synced yet."/>;
  return <div><p className={`mb-2 text-xs ${MUTED}`}>{recent ? 'The last five sent posts' : 'Last 20 sent posts'}</p><ul className="space-y-3">{rows.map(p=><li key={p.id} className="rounded-lg border border-axal-hairline p-3 dark:border-gray-700"><div className="flex flex-wrap justify-between gap-2"><strong className="min-w-0 break-words">{p.title || 'Untitled post'}</strong><span className={`font-mono text-xs ${MUTED}`}>{p.sent_at || 'Sent date Not recorded'}</span></div><dl className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-5">{[['Recipients',count(p.recipients),p.recipients_reason],...(!recent?[['Unique opens',count(p.unique_opens),p.open_reason]]:[]),['Open rate',rate(p.open_rate),p.open_reason],...(!recent?[['Unique clicks',count(p.unique_clicks),p.click_reason]]:[]),['Click rate',rate(p.click_rate),p.click_reason]].map(([label,value,reason])=><div key={label}><dt className={`text-xs ${MUTED}`}>{label}</dt><dd className="font-mono">{value === 'Not recorded' ? <DataState state="not_recorded" reason={reason || 'Beehiiv gave no figure for this post.'}/> : value}</dd></div>)}</dl><p className={`mt-2 text-xs ${MUTED}`}>{p.source}</p>{canDelete && <button type="button" className={LINK} disabled={busy} aria-label={`Delete figures for ${p.title || 'this post'}`} onClick={()=>onDelete(p)}>Delete</button>}</li>)}</ul></div>;
}
function ChannelDialog({channels,publication,busy,error,onClose,onAccept}) {
  const [choice,setChoice] = useState('new'), [utm,setUtm] = useState('newsletter');
  return <BeehiivDialog title={`Track ${publication || 'your publication'} as a Distribution channel`} testId="beehiiv-channel" onCancel={onClose} actions={<><button type="button" className={BTN_SECONDARY} disabled={busy} onClick={onClose}>Cancel</button><button type="button" className={BTN_PRIMARY} disabled={busy || choice==='new'&&!/^[a-z0-9_-]+$/.test(utm)} onClick={()=>onAccept(choice==='new'?{utm_source:utm}:{growth_channel_uid:choice})}>{busy?'Saving…':'Accept'}</button></>}><p>Choose the channel its readers count toward. Nothing is linked until you press Accept.</p><fieldset disabled={busy}><legend>Channel</legend><label className="flex min-h-11 items-center gap-2"><input type="radio" name="beehiiv-channel" checked={choice==='new'} onChange={()=>setChoice('new')}/>Create a channel · {publication || 'Newsletter'}</label>{channels.filter(c=>c.uid && typeof c.name === 'string' && c.name.trim()).map(c=><label key={c.uid} className="flex min-h-11 items-center gap-2"><input type="radio" name="beehiiv-channel" checked={choice===c.uid} onChange={()=>setChoice(c.uid)}/>Link {c.name}</label>)}</fieldset>{choice==='new' && <label className="flex flex-col gap-1">UTM source<input className="min-h-11 rounded-lg border p-2 dark:border-gray-700 dark:bg-gray-950" value={utm} onChange={e=>setUtm(e.target.value)} aria-describedby="beehiiv-utm-help"/><span id="beehiiv-utm-help" className={MUTED}>Lowercase letters, numbers, hyphens or underscores.</span></label>}{error && <p role="alert">{error}</p>}</BeehiivDialog>;
}
export function BeehiivPublicationPicker({projectId,api=beehiivApi,onClose,onSaved}) { return <PublicationPicker key={projectId} projectId={projectId} api={api} onClose={onClose} onSaved={onSaved}/>; }
function PublicationPicker({projectId,api,onClose,onSaved}) {
  const [read,setRead]=useState(null),[error,setError]=useState(''),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[round,setRound]=useState(0);
  const lock=useRef(false);
  React.useEffect(()=>{let live=true;setRead(null);setError('');api.publications(projectId).then(r=>{if(!live)return;setRead(r);setSelected(r.link?.publication_id || '');if(r.choices_error)setError(r.choices_error.detail);}).catch(e=>{if(live)setError(e?.data?.detail || e?.message || 'Beehiiv could not be read. Nothing changed; try again.');});return()=>{live=false;};},[projectId,api,round]);
  const save=async()=>{if(lock.current)return;lock.current=true;setBusy(true);setError('');try{await api.setPublication(projectId,selected);onSaved();}catch(e){setError(e?.data?.detail || e?.message || 'That publication could not be saved. Nothing changed.');}finally{lock.current=false;setBusy(false);}};
  return <Sheet title="Choose which publication belongs to this venture" width={520} phone="sheet" onClose={()=>!busy&&onClose()} testId="beehiiv-publication-picker" footer={<><button type="button" className={BTN_SECONDARY} disabled={busy} onClick={onClose}>Cancel</button><button type="button" className={BTN_PRIMARY} disabled={busy || !selected || !Array.isArray(read?.choices) || !!read?.served_by} onClick={save}>{busy?'Saving…':'Save'}</button></>}>
    {error && <div role="alert"><p>{error}</p><button type="button" className={BTN_SECONDARY} disabled={busy} onClick={()=>setRound(n=>n+1)}>Try again</button><a className={`${LINK} ml-2`} href={CONNECT_HREF}>Open Beehiiv connector</a></div>}
    {!read&&!error && <BeehiivLoading label="Reading your Beehiiv publications"/>}
    {read?.served_by ? <p>A teammate’s Beehiiv already serves this venture. They can unlink it.{read.served_by.name ? ` Served by ${read.served_by.name}.` : ''}</p> : Array.isArray(read?.choices) && <fieldset disabled={busy}><legend>Your Beehiiv publications</legend>{read.choices.length ? read.choices.map(p=><label key={p.id} className="flex min-h-11 items-center gap-3 break-words"><input type="radio" name="beehiiv-publication" checked={selected===p.id} onChange={()=>setSelected(p.id)}/>{p.name || 'Unnamed publication'}</label>) : <p>No publication was listed by your Beehiiv.</p>}</fieldset>}
  </Sheet>;
}

/** Shared Lightbox owns the focus trap, Escape stack and return focus; destructive confirmations start on Cancel. */
export function BeehiivDialog({title,onCancel,actions,children,testId}) {
  const cancel=useRef(null), buttons=React.Children.toArray(actions.props.children);
  return <Lightbox title={title} onClose={onCancel} initialFocus={cancel} width={540} phone="sheet" testId={testId} footer={<div className="flex flex-wrap justify-end gap-2">{buttons.map((button,index)=>index===0?React.cloneElement(button,{ref:cancel}):button)}</div>}>{children}</Lightbox>;
}
