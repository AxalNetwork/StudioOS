/**
 * D6106 (#6106): the parts of the old Overview body that DS13 sends to Channels, under DS2's own blocks and over the
 * Distribution module read: the at-a-glance chart, From Mercury, From Facebook, From X, From TikTok, and what was
 * published from here. This read is not the channel table's, so either can fail and the other still draws.
 */
import React from 'react';
import { DataState } from '../../../ui/Honesty.jsx';
import { CardBody } from '../CycleOverview';
import GrowFromFacebook from '../GrowFromFacebook.jsx';
import GrowFromMercury from '../GrowFromMercury.jsx';
import GrowFromTiktok from '../GrowFromTiktok.jsx';
import GrowFromX from '../GrowFromX.jsx';
import { PublishedFromHere } from '../publish/PublishEntry.jsx';
import { Card } from './DistributionParts.jsx';
import './overview.css';
import { useLandOnPart } from './distributionAnchors.js';

/** Each connector part: its anchor, its name, its block of the read and its component. */
const PARTS = [
  ['from-mercury', 'From Mercury', 'from_mercury', GrowFromMercury],
  ['from-facebook', 'From Facebook', 'from_facebook', GrowFromFacebook],
  ['from-x', 'From X', 'from_x', GrowFromX],
  ['from-tiktok', 'From TikTok', 'from_tiktok', GrowFromTiktok],
];

/** A part whose read is waiting, refused or failed keeps its anchor and says which. */
function PartState({ id, title, status, message, onRetry }) {
  return <Card id={id} className="ds-part-state" aria-label={title} aria-busy={status === 'loading' || undefined} data-testid={`channels-part-${id}`} data-state={status}>
    <h2>{title}</h2>
    {status === 'loading' ? <p role="status">Loading {title}…</p>
      : status === 'refused' ? <DataState state="refused" reason={message || 'These figures are not available to you.'} />
      : <DataState state="unavailable" size="block" reason={`${title} could not be read. This is not a claim that there is nothing.`} onRetry={onRetry} retryLabel="Try again" />}
  </Card>;
}

export default function ChannelSources({ projectId, status = 'loading', message = '', module = null, reload, onRetry, search = '' }) {
  useLandOnPart('channels');
  const card = module?.card || null;
  // The card's step names a channel to pause; its own link is this module, so it is drawn as words.
  const next = card?.state === 'empty' ? null : card?.next?.text;
  return <>
    <Card className="ds-glance" data-testid="channels-glance" data-state={status}>
      <header className="ds-overview-head"><h2>Channels at a glance</h2>{card?.range && <span>{card.range}</span>}</header>
      {status === 'loading' ? <p role="status" aria-busy="true">Loading the channel chart…</p>
        : status === 'refused' ? <DataState state="refused" reason={message || 'These figures are not available to you.'} />
        : status !== 'ready' ? <DataState state="unavailable" size="block" reason="The channel chart could not be read. This is not a claim that there is nothing." onRetry={onRetry} retryLabel="Try again" />
        : <><CardBody card={card} onRetry={onRetry} search={search} />{card?.state === 'ok' && card.caption && <p>{card.caption}</p>}{next && <p className="ds-glance-next">{next}</p>}</>}
    </Card>
    {PARTS.map(([id, title, key, Part]) => (status === 'ready'
      ? <Part key={id} slug="distribution" part={module?.parts?.[key]} projectId={projectId} reload={reload} />
      : <PartState key={id} id={id} title={title} status={status} message={message} onRetry={onRetry} />))}
    {status === 'ready' && <PublishedFromHere part={module?.parts?.publish} />}
  </>;
}
