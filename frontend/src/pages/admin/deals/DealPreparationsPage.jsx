import React from 'react';
import { useParams } from 'react-router-dom';
import { useActiveCompany } from '../../../contexts/ActiveCompanyContext.js';
import PreparationQueue from './PreparationQueue';
import NewPreparation from './NewPreparation';
import PreparationEditor from './PreparationEditor';

export default function DealPreparationsPage({ screen, actor }) {
  const { dealId } = useParams();
  const { company } = useActiveCompany();
  if (actor?.role !== 'admin' || !actor.id) return null;

  // Browser state is scoped to this actor, active company and preparation.
  // Navigation, logout or company changes retire all pending replies.
  const scope = JSON.stringify([actor.id, company?.id, screen, dealId]);
  return (
    <div key={scope} className="mx-auto w-full max-w-6xl px-4 py-5 text-gray-950 sm:px-6 dark:text-gray-100">
      {screen === 'queue' && <PreparationQueue />}
      {screen === 'new' && <NewPreparation />}
      {screen === 'editor' && <PreparationEditor uid={dealId} actor={actor} />}
    </div>
  );
}
