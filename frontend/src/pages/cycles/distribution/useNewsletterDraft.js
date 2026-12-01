/** D8820 (#8820): serialize autosaves onto one existing publish_drafts row; failed writes never claim Saved. */
import { useCallback, useEffect, useRef, useState } from 'react';
export function useNewsletterDraft({projectId, api, delay=500}) {
  const [text,setText]=useState(''),[status,setStatus]=useState('idle'),[error,setError]=useState('');
  const draft=useRef(null), chain=useRef(Promise.resolve()), version=useRef(0), savedVersion=useRef(0), current=useRef(''), live=useRef(true);
  const [composing,setComposing]=useState(false);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const change=useCallback(value=>{current.current=value;version.current++;setText(value);setStatus('pending');setError('');},[]);
  const save=useCallback(()=>{
    const value=current.current, revision=version.current;
    if(savedVersion.current===revision && draft.current)return Promise.resolve(draft.current);
    if(live.current)setStatus('saving');
    const next=chain.current.then(async()=>{
      if (draft.current && savedVersion.current >= revision) return draft.current;
      if(!draft.current){const r=await api.createDraft({project_id:projectId,module:'distribution',text:value});if(!r?.draft?.uid)throw Error('The draft could not be saved.');draft.current=r.draft;}
      else await api.saveDraft(draft.current.uid,{text:value});
      savedVersion.current=revision;
      if(live.current && revision===version.current){setStatus('saved');setError('');}
      return draft.current;
    });
    chain.current=next.catch(()=>{});
    return next.catch(e=>{if(live.current && revision===version.current){setStatus('error');setError(e?.message || 'Not saved. Your edits are kept here.');}throw e;});
  },[api,projectId]);
  const flush = useCallback(async () => {
    let saved;
    do {
      saved = await save();
    } while (savedVersion.current !== version.current);
    return saved;
  }, [save]);
  useEffect(()=>{if(composing || status!=='pending')return;const timer=setTimeout(()=>{save().catch(()=>{});},delay);return()=>clearTimeout(timer);},[text,composing,status,save,delay]);
  useEffect(()=>{if(status==='saved'||status==='idle')return;const warn=e=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[status]);
  const receive=useCallback(value=>{current.current=value;version.current++;savedVersion.current=version.current;setText(value);setStatus('saved');setError('');},[]);
  const reset=useCallback(()=>{draft.current=null;current.current='';version.current=0;savedVersion.current=0;setText('');setStatus('idle');setError('');},[]);
  return {text,change,status,error,save,flush,receive,reset,composing,setComposing};
}
