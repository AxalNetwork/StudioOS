/** D4496 (#4496): fixed Distribution notes and truthful retry/plan states, with the shared HQ access banner. */
import React, { createContext, useContext } from 'react';
import { Link } from 'react-router-dom';
import { AccessBanner } from '../../../ui/ReasonGate.jsx';
import { ADD_TOKENS_PATH } from '../../../lib/aiTokens.js';
import { DISTRIBUTION_COPY, FORM_LEAD, READ_LEAD } from './distributionStates.js';
import './distributionStates.css';
export const DistributionStateContext=createContext(null);
export const useDistributionState=()=>useContext(DistributionStateContext);
const ICON={negative:'!',amber:'!'};
/** One DS11 note: a mark, its first sentence in bold, and at most one control. */
function StateNote({note,onRetry}) {
  const {tone,text,lead,icon=ICON[tone],action,readOnly}=note, rest=lead?text.slice(lead.length):'';
  return <div role="status" className={`ds-state-note is-${tone}`} data-state={note.key}>
    {icon&&<span className="ds-state-icon" aria-hidden="true" data-icon={icon}/>}<p>{tone==='plain'?text:<><strong>{lead??text}</strong>{rest}</>}</p>
    {readOnly&&<span className="ds-state-chip"><span aria-hidden="true">⊘ </span>Read only</span>}
    {action&&<Link className="ds-state-action min-h-[44px]" to={action.href}>{action.label}</Link>}
    {onRetry&&<button type="button" className="ds-state-action min-h-[44px]" onClick={onRetry}>Try again</button>}
  </div>;
}
export function DistributionReadError({onRetry, form=false}) {
  return <StateNote onRetry={onRetry} note={{key:form?'form':'read',tone:'negative',lead:form?FORM_LEAD:READ_LEAD,text:form?DISTRIBUTION_COPY.formError:DISTRIBUTION_COPY.readError}}/>;
}
export function DistributionWaitingNote({outOfTokens}) {
  return outOfTokens ? <p role="status" className="ds-state-note is-amber dark:text-amber-200">{DISTRIBUTION_COPY.waitingOut} <a className="ds-state-action min-h-[44px]" href={ADD_TOKENS_PATH}>Add tokens</a></p> : null;
}
export default function DistributionStates({model,onRetry,onEndAccess,onExpireAccess,children}) {
  const access=model.adminAccess;
  return <DistributionStateContext.Provider value={model}><div className="ds-states dark:text-gray-200" data-testid="distribution-states">
    {access?.reason&&<AccessBanner viewer="admin" reason={access.reason} endsAt={access.endsAt} onEnd={onEndAccess} onExpire={onExpireAccess}/>}
    {model.notes.map(note=><StateNote key={note.key} note={note} onRetry={note.retry?onRetry:undefined}/>)}
    {model.locked ? <section className="ds-state-lock dark:bg-gray-900"><div aria-hidden="true" className="ds-state-placeholders"><div/><div/><div/></div><p><strong>{model.manual.reason}</strong></p><a className="ds-state-action is-primary" href="/pricing">Upgrade to unlock</a></section> : children}
  </div></DistributionStateContext.Provider>;
}
