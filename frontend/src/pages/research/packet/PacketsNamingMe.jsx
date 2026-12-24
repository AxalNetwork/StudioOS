/**
 * D10613 (#10613) — the packets part of Asked to review (`/research/reviews`), from `GET /api/research/packets`, and
 * the page `?packet=` opens there. The report versions above it are `StudyReviewList.jsx` (#7736), unchanged.
 */
import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { researchPacketsApi } from '../../../lib/api/researchPackets.js';
import { DataState } from '../../../ui/Honesty';
import { CARD, H2, MUTED, SECONDARY } from '../study/StudyParts.jsx';
import StudyReviewList from '../study/StudyReviewList.jsx';
import PacketPage from './PacketPage.jsx';
import { useRead } from './useRead.js';
import { Loading, NAME } from './PacketParts.jsx';
import { PACKET_PARAM, day, namingView, reviewHref } from './packetRead.js';

const listNaming = () => researchPacketsApi.naming();

function Packets() {
  const [read, retry] = useRead(listNaming);
  const v = namingView(read);
  return (
    <section className={CARD} aria-labelledby="packets-h" data-testid="packets-naming-me">
      <h2 id="packets-h" className={H2}>Decision packets</h2>
      {v.state === 'loading' ? <Loading what="the packets that name you" /> : null}
      {v.state === 'unavailable' ? <DataState state="unavailable" size="block" what="The packets that name you" claim="This is not the same as none naming you." retryLabel="Try again" onRetry={retry} data-testid="packets-unavailable" /> : null}
      {v.state === 'none' ? <p className={MUTED} data-testid="packets-none">No one has named you on a packet. When someone does, it appears here.</p> : null}
      {v.state === 'value' ? (
        <ul className="flex flex-col">
          {v.rows.map((p) => (
            <li key={p.uid} className="flex flex-wrap items-center justify-between gap-3 border-t border-axal-hairline py-3 first:border-t-0 dark:border-gray-700" data-testid={`packet-row-${p.uid}`}>
              <div className="flex min-w-0 flex-1 basis-[240px] flex-col gap-0.5">
                <b className={`break-words ${NAME}`}>{p.title}</b>
                <span className={MUTED}>Version {p.version} · frozen {day(p.frozen_at)} · from {p.producer_name}</span>
                <span className={MUTED}>{p.as === 'reviewer' ? 'You are the reviewer' : 'You are the recipient'} · {p.status}</span>
              </div>
              <Link className={`${SECONDARY} max-sm:w-full`} to={reviewHref(p.uid)} aria-label={`Open ${p.title}, version ${p.version}`}>Open</Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export default function AskedToReview() {
  const [params] = useSearchParams();
  const uid = params.get(PACKET_PARAM);
  if (uid) return <PacketPage key={uid} uid={uid} view={params.get('view')} />;
  return <div className="flex flex-col gap-4"><StudyReviewList /><Packets /></div>;
}
