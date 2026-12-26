/** D8820 (#8820), GR-34/35/38–41: venture publication, single-text autosaved composer and draft-only Publish to… handoff. Reconciles D4495 §3; never reads Axal's house newsletter. */
import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { publishApi } from '../../../lib/api/publish.js';
import { DataState, StateChip } from '../../../ui/Honesty.jsx';
import Sheet from '../../../ui/Sheet.jsx';
import { BeehiivDialog, BeehiivLoading, BeehiivPosts, BeehiivPublicationPicker, BEEHIIV_CARD } from '../GrowFromBeehiiv.jsx';
import { beehiivView, CONNECT_HREF, DRAFT_ONLY, SECTIONS, placeSection, acceptedNewsletter } from '../growFromBeehiiv.js';
import PublishSheet from '../publish/PublishSheet.jsx';
import { BTN, BTN_PRIMARY, BTN_SECONDARY, LINK, MUTED } from '../publish/SendParts.jsx';
import DistributionAskIntent from './DistributionAskIntent.jsx';
import GrowFromBeehiiv from '../GrowFromBeehiiv.jsx';
import { useLandOnPart } from './distributionAnchors.js';
import { useNewsletterDraft } from './useNewsletterDraft.js';

export const NEWSLETTER_COPY = Object.freeze({title:'Your newsletter on Beehiiv',body:'Your subscribers stay in your Beehiiv account.',connect:'Connect Beehiiv',reason:'Not offered yet',results:'Results',connectTitle:'Connect Beehiiv to send your newsletter.',reader:'Only a member who can edit this venture can connect it.',unread:'Your Beehiiv connection'});
// The shared primary's dark ground is 4.4:1 under white text, so this one keeps the light theme's (5.7:1).
const CONNECT_BUTTON = `${BTN} bg-violet-600 text-white hover:bg-violet-700`;
export const NEWSLETTER_METRICS = Object.freeze(['Opens','Clicks','Unsubscribes']);
/**
 * D10822 (DS6): while no publication serves the venture, the whole tab is one card. `connect` for a member without
 * Beehiiv, `reader` for one who cannot edit the venture, `unread` when their own connection could not be read. Null
 * otherwise: a member who is connected still has a publication to choose, on the tab as GR-34 draws it.
 */
export function notConnected(view) {
  if (view.state !== 'not_linked') return null;
  if (!view.canDelete) return 'reader';
  return { connected: null, none: 'connect', unreadable: 'unread' }[view.ownConnection];
}
/**
 * D6106 (#6106): the tab, then From Beehiiv, moved here from the old Overview body (DS13): every synced issue, Sync,
 * deletes and the Add channel proposal. A refused read is said once, by the tab.
 */
export default function NewsletterTab({sources=null,...props}) {
  useLandOnPart('newsletter');
  const channels=(sources?.module?.records?.rows||[]).map(row=>({uid:row.id,name:row.cells?.channel}));
  return <><Newsletter key={props.projectId} {...props}/>{sources && props.part?.state!=='refused' && !notConnected(beehiivView(props.part)) && <GrowFromBeehiiv slug="distribution" part={props.part} projectId={props.projectId} reload={sources.reload} channels={channels}/>}</>;
}
function Newsletter({projectId,part,publish,loading=false,reload,api=publishApi,delay=500}) {
  const v=beehiivView(loading?null:part),[picking,setPicking]=useState(false),[composing,setComposing]=useState(false),[handoff,setHandoff]=useState(null),[ask,setAsk]=useState(null),[discard,setDiscard]=useState(false);
  const draft=useNewsletterDraft({projectId,api,delay}),[opening,setOpening]=useState(false),[openError,setOpenError]=useState('');
  const location=useLocation(), accepted=useRef(null), startButton=useRef(null), openingLock=useRef(false);
  const canDraft=!!projectId && publish?.state==='ok' && publish.can_publish===true;
  useEffect(()=>{const proposal=acceptedNewsletter([location.state?.newsletterProposal],projectId);if(!canDraft || !proposal || accepted.current===proposal.uid)return;accepted.current=proposal.uid;const value=proposal.decided_payload || proposal.payload;draft.change(value.text);setComposing(true);},[location.state,projectId,canDraft,draft.change]);
  const save = async (afterSave) => {
    if (openingLock.current || draft.composing) return;
    openingLock.current = true;
    setOpening(true);
    setOpenError('');
    try {
      afterSave(await draft.flush());
    } catch {
      setOpenError('Not saved. Your edits are kept here. Try again.');
    } finally {
      openingLock.current = false;
      setOpening(false);
    }
  };
  const openPublish = () => save((d) => setHandoff({kind:'draft',uid:d.uid}));
  const close=()=>{if(openingLock.current)return;if(['pending','saving','error'].includes(draft.status))setDiscard(true);else setComposing(false);};
  if(v.state==='refused')return <section className={BEEHIIV_CARD} data-testid="distribution-newsletter"><DataState state="refused" reason={v.reason}/></section>;
  const card=notConnected(v);
  return <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]" data-testid="distribution-newsletter">
    {card ? <section id="from-beehiiv" className="flex min-w-0 scroll-mt-4 flex-col items-start gap-2.5 rounded-xl border-[1.5px] border-dashed border-gray-300 bg-white p-5 text-sm text-axal-ink dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 sm:p-7 lg:col-span-2" aria-labelledby="newsletter-connect-title" data-testid="newsletter-not-connected">
      {card==='unread' ? <DataState state="unavailable" what={NEWSLETTER_COPY.unread} onRetry={reload}/> : <StateChip kind="not_recorded" label="Not connected"/>}
      <h2 id="newsletter-connect-title" className="text-[17px] font-extrabold">{card==='unread' ? 'Your newsletter' : NEWSLETTER_COPY.connectTitle}</h2>
      <p className={MUTED}>{NEWSLETTER_COPY.body}</p>
      {card==='connect' && <Link className={CONNECT_BUTTON} to={CONNECT_HREF}>{NEWSLETTER_COPY.connect}</Link>}
      {card==='reader' && <p>{NEWSLETTER_COPY.reader}</p>}
      {canDraft && draft.text && <button type="button" className={BTN_SECONDARY} ref={startButton} onClick={()=>setComposing(true)}>Continue newsletter draft</button>}
    </section> : <>
    <section className={`${BEEHIIV_CARD} order-1 lg:col-span-2`} aria-label="Your newsletter on Beehiiv" data-testid="newsletter-header"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className={`text-xs ${MUTED}`}>{NEWSLETTER_COPY.title}</p><h2 className="text-base font-bold">{v.publication ? `${v.publication} on Beehiiv` : NEWSLETTER_COPY.title}</h2></div>{v.publication && <StateChip kind={v.connected?'value':'not_recorded'} label={v.connected?'Connected':'Not connected'}/>}</div><p className="my-2">You publish from Beehiiv. Axal VC creates drafts only.</p>{v.servedBy && <p className={`text-xs ${MUTED}`}>Served by {v.servedBy}{v.source ? ` · ${v.source}` : ''}</p>}
      {v.state==='loading'?<BeehiivLoading label="Loading the Newsletter tab"/>:v.state==='not_linked'?<><DataState state="not_recorded" reason={v.reason}/>{v.canDelete && <button type="button" className={BTN_SECONDARY} onClick={()=>setPicking(true)}>Choose publication</button>}</>:null}
      {v.canSync && <button type="button" className={`${BTN_SECONDARY} mt-2`} onClick={()=>setPicking(true)}>Change publication</button>}
    </section>
    <section className={`${BEEHIIV_CARD} order-2 lg:order-4 lg:col-start-2 lg:row-start-3`} aria-label="Results" data-testid="newsletter-results"><h2 className="font-bold">Results</h2>{v.state==='loading'?<BeehiivLoading label="Loading newsletter results"/>:(v.state==='unreadable'||v.figuresFailed)?<DataState state="unavailable" reason={v.figuresReason || v.reason || 'The Beehiiv figures could not be read.'} onRetry={reload}/>:<dl className="mt-3 grid grid-cols-2 gap-3">{[['Opens','open_rate_avg'],['Clicks','click_rate_avg']].map(([label,kind])=>{const f=v.figures.find(x=>x.kind===kind);return <div key={kind} data-testid={`newsletter-metric-${label.toLowerCase()}`}><dt className={MUTED}>{label}</dt><dd className="mt-1 font-mono text-xl">{f && f.text!=='Not recorded'?f.text:<DataState state="not_recorded" reason={f?.reason || `Beehiiv has given no ${label==='Opens'?'average open':'average click'} rate yet.`}/>}</dd>{f?.source && <dd className={`mt-1 text-xs ${MUTED}`}>{f.source}</dd>}</div>;})}<div data-testid="newsletter-metric-unsubscribes"><dt className={MUTED}>Unsubscribes</dt><dd className="mt-1"><StateChip kind="provisional" label="Not offered yet"/></dd><dd className={`text-xs ${MUTED}`}>Not read from Beehiiv.</dd></div></dl>}<p className={`mt-3 text-xs ${MUTED}`}>Publication-level figures only. Never a list or a subscriber.</p></section>
    {canDraft ? <section className={`${BEEHIIV_CARD} order-3 flex flex-wrap items-center justify-between gap-3 lg:order-2 lg:col-span-2`}><div><h2 className="font-bold">Start a newsletter draft</h2><p className={MUTED}>Write it here, then Publish to… creates a draft in your Beehiiv publication.</p><p>{DRAFT_ONLY}</p></div><button type="button" className={BTN_PRIMARY} ref={startButton} onClick={()=>setComposing(true)}>{draft.text?'Continue newsletter draft':'Start a newsletter draft'}</button></section> : publish?.empty?.sentence ? <p className={MUTED}>{publish.empty.sentence}</p> : publish?.state==='unreadable' ? <DataState state="unavailable" reason={publish.reason || 'Publishing permissions could not be read.'} onRetry={reload}/> : null}
    <section className={`${BEEHIIV_CARD} order-4 lg:order-3 lg:col-start-1 lg:row-start-3`} aria-label="Recent issues"><div className="flex flex-wrap justify-between gap-2"><h2 className="font-bold">Recent issues</h2><Link className={LINK} to={{search:location.search,hash:'#from-beehiiv'}}>See all in From Beehiiv →</Link></div>{v.state==='loading'?<BeehiivLoading label="Loading recent issues"/>:(v.state==='unreadable'||v.postsFailed)?<DataState state="unavailable" reason={v.postsReason || v.reason || 'The sent posts could not be read.'} onRetry={reload}/>:<BeehiivPosts posts={v.posts} recent/>}</section></>}
    {picking && <BeehiivPublicationPicker projectId={projectId} onClose={()=>setPicking(false)} onSaved={()=>{setPicking(false);reload?.();}}/>}
    {composing && !handoff && <Sheet title="New newsletter draft" eyebrow={v.publication ? `Newsletter draft · for ${v.publication}` : 'Newsletter draft'} width={760} testId="newsletter-composer" onClose={close} returnFocusTo={startButton} footer={<div className="flex flex-wrap items-center gap-3"><button type="button" className={BTN_PRIMARY} disabled={opening || draft.composing || !draft.text.trim()} onClick={openPublish}>{opening?'Saving…':'Publish to…'}</button><span>{DRAFT_ONLY}</span></div>}>
      <p>One text. The first line is the title; every other line becomes a paragraph in Beehiiv.</p><p role="status" className={`my-2 text-xs ${MUTED}`}>{draft.status==='saved'?'Saved as you type':draft.status==='saving'?'Saving…':draft.status==='pending'?'Not saved yet':draft.status==='error'?'Not saved. Your edits are kept here.':'Write your draft below.'}</p>
      <label className="flex flex-col gap-2 font-semibold">Newsletter draft text<textarea className="min-h-80 w-full resize-none rounded-xl border border-axal-hairline bg-white p-3 text-sm font-normal leading-relaxed dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100" value={draft.text} readOnly={opening} onChange={e=>draft.change(e.target.value)} onCompositionStart={()=>draft.setComposing(true)} onCompositionEnd={()=>draft.setComposing(false)} aria-describedby="newsletter-sections"/></label>
      <p id="newsletter-sections" className={`mt-2 text-xs ${MUTED}`}>Section headings are lines in the one text today. Ask a customer first; only a story they agreed to share goes here.</p><div className="my-3 space-y-2">{SECTIONS.map(section=><div key={section} className="flex flex-wrap items-center justify-between gap-2 border-b border-axal-hairline py-2 dark:border-gray-700"><b>{section}</b><button type="button" className={LINK} disabled={opening} onClick={()=>setAsk(section)}>Ask Eadwyn for this section</button></div>)}</div><button type="button" className={BTN_SECONDARY} disabled>+ Add a section</button><span className="ml-2"><StateChip kind="provisional" label="Sections stored as sections · Not offered yet"/></span>
      {(draft.error || openError) && <div role="alert"><p>{openError || draft.error}</p><button type="button" className={BTN_SECONDARY} disabled={opening} onClick={()=>save(()=>{})}>Try again</button></div>}
    </Sheet>}
    {ask && <DistributionAskIntent projectId={projectId} kinds={[{kind:'newsletter',newsletter_section:ask}]} target="form" onClose={()=>setAsk(null)} onAccept={rows=>{for(const p of rows){const value=p.decided_payload || p.payload;if(value?.kind==='newsletter')draft.change(placeSection(draft.text,ask,value.text));}setAsk(null);}}/>}
    {handoff && <PublishSheet projectId={projectId} module="distribution" start={handoff} initialText={draft.text} publicationId={v.publicationId} beehiivOnly returnFocusTo={startButton} onDraftSaved={draft.receive} onCompleted={draft.reset} onClose={()=>{setHandoff(null);setComposing(false);}} api={api} delay={delay}/>}
    {discard && <BeehiivDialog title="Keep editing this newsletter?" testId="newsletter-unsaved" onCancel={()=>setDiscard(false)} actions={<><button type="button" className={BTN_SECONDARY} onClick={()=>setDiscard(false)}>Keep editing</button><button type="button" className={BTN_PRIMARY} disabled={opening} onClick={()=>save(()=>{setDiscard(false);setComposing(false);})}>Save and close</button></>}><p>Your edits have not been saved yet. Save them before closing.</p>{draft.error&&<p role="alert">{draft.error}</p>}</BeehiivDialog>}
  </div>;
}
