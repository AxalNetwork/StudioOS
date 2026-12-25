import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../../hooks/useAuthSync';
import FormationShell, { FormationRefused, useBranchRefusal } from './FormationShell';
import FormationPartners from './FormationPartners';
import FormationPartner from './FormationPartner';
import FormationCatalogue from './FormationCatalogue';
import FormationFormEditor from './FormationFormEditor';
import FormationRules from './FormationRules';
import { BTN, SUB } from './formationEditorParts';

/**
 * D6702 part 2 (#6702) — the five addresses that mount HQ's formation editors
 * (HQI-05 to HQI-09) in the console's shell. An editor reads no route, so this
 * file reads the address and the signed-in account and passes them on. A
 * branch's admin is refused before any editor mounts, so no read is sent.
 */
const PAGES = {
  partners: () => <FormationPartners />,
  // Keyed by its record, so an open sheet never carries over to the next one.
  partner: ({ uid }, viewer) => <FormationPartner key={uid} uid={uid} viewer={viewer} />,
  catalogue: (_, viewer) => <FormationCatalogue viewer={viewer} />,
  form: ({ version, formKey }) => (/^[1-9]\d*$/.test(version)
    ? <FormationFormEditor key={`${version}/${formKey}`} version={Number(version)} formKey={formKey} />
    : <NoVersion version={version} />),
  rules: (_, viewer) => <FormationRules viewer={viewer} />,
};

/** An address whose version is not a number: said here, and nothing is asked of the Worker. */
function NoVersion({ version }) {
  return (
    <div className="flex flex-col items-start gap-3" data-testid="formation-no-version">
      <h1 className="m-0 text-[22px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">Catalogue</h1>
      <p className={SUB}>No catalogue version is called “{version}”.</p>
      <Link to="/admin/formation/catalogue" className={BTN}>Back to the catalogue</Link>
    </div>
  );
}

export default function FormationEditorPage({ page }) {
  const refused = useBranchRefusal();
  const viewer = useAuth()?.user;
  const params = useParams();
  if (refused) return <FormationRefused branch />;
  return <FormationShell heading={false} record={page === 'partner' || page === 'form'}>{PAGES[page](params, viewer)}</FormationShell>;
}
