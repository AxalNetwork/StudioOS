/** D8820 (#8820), GR-36: Beehiiv body inside the existing Publish sheet, rendered as text, never provider HTML. */
import React from 'react';
import { StateChip } from '../../ui/Honesty.jsx';
import { DRAFT_ONLY } from './growFromBeehiiv.js';
import { MUTED } from './publish/SendParts.jsx';
export default function BeehiivPreview({preview}) {
  const fields=preview?.preview?.fields || [], counts=preview?.preview?.counts || [];
  const title=fields.find(f=>f.name==='title')?.value || '';
  // The Worker emits only escaped paragraphs; render the same input as escaped React text.
  const body=String(fields.find(f=>f.name==='body_html')?.value || '');
  const decode=value=>value.replace(/&(amp|lt|gt|quot|#39);/g,(_,key)=>({'amp':'&','lt':'<','gt':'>','quot':'"','#39':"'"}[key]));
  const lines=[...body.matchAll(/<p>([\s\S]*?)<\/p>/g)].map(m=>decode(m[1]));
  return <div className="flex min-w-0 flex-col gap-3" data-testid="beehiiv-preview">
    <div><p className={`text-xs ${MUTED}`}>Title (your first line)</p><h3 className="break-words text-lg font-bold">{title}</h3></div>
    <div className="rounded-lg border border-dashed border-gray-400 p-3 dark:border-gray-600"><span className={MUTED}>Subtitle · No subtitle field yet </span><StateChip kind="provisional" label="Not offered yet"/></div>
    <div className="mx-auto w-full max-w-prose space-y-3 break-words text-sm leading-relaxed" aria-label="Email preview">{lines.length ? lines.map((line,index)=><p key={index}>{line}</p>) : <p className={MUTED}>Nothing under the title.</p>}</div>
    {counts.filter(c=>Number.isFinite(c.used)).map(c=><p key={c.name} className={`font-mono text-xs ${c.used>c.limit ? 'text-red-700 dark:text-red-300' : MUTED}`}>{c.used} of {c.limit} {c.name}</p>)}
    <p className={`text-xs ${MUTED}`}>Plain paragraphs. No source per line is recorded. <StateChip kind="provisional" label="Per-line sources · Not offered yet"/></p><p>{preview.account} on Beehiiv · {DRAFT_ONLY}</p>
  </div>;
}
