import React from 'react';
import { Link } from 'react-router-dom';
import { BTN_PRIMARY } from '../team/teamUi.jsx';
import { companyPathFor } from '../account/companies/companiesModel.js';
import { Pill } from './RequestSheet.jsx';
import { afterRegistration, registrationFacts } from './caseTrackerModel.js';

/**
 * D6709 (#6709, INC21, INC21B) — the registered case: the registration
 * record, what was written to the company, and the after-registration items
 * from the pack. Each fact the read does not carry is "Not recorded", never
 * blank. The after-registration rows (tax number, 83(b), bank account) are
 * drawn only when the pack carries them; without a pack, "No suggested
 * filings yet".
 */

const CARD = 'rounded-axal-lg border border-axal-hairline bg-white px-[18px] py-4 dark:border-gray-700 dark:bg-gray-900';
const H2 = 'm-0 text-[15px] font-extrabold text-axal-ink dark:text-gray-100';
/** The page title once registered: the recorded legal name, or the company. */
export const registeredTitle = (name) => `${name || 'Your company'} is registered`;

const NR = <Pill tone="nr" glyph="○">Not recorded</Pill>;

function Facts({ rows, testId }) {
  return (
    <dl className="m-0 grid grid-cols-[150px_1fr] gap-x-3 gap-y-2 text-[13px]" data-testid={testId}>
      {rows.map(([k, v]) => (
        <React.Fragment key={k}>
          <dt className="text-axal-muted dark:text-gray-400">{k}</dt>
          <dd className="m-0 break-words text-axal-ink dark:text-gray-100">{v ?? NR}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

export function RegistrationCards({ view, phone = false }) {
  const f = registrationFacts(view);
  return (
    <div className={`grid gap-4 ${phone ? '' : 'md:grid-cols-2'}`}>
      <section className={CARD} aria-label="Registration">
        <h2 className={`${H2} mb-3`}>Registration</h2>
        <Facts testId="registered-facts" rows={[
          ['Registry', f.registry],
          ['Registration number', f.number ? <span className="font-mono">{f.number}</span> : null],
          ['Registry date', f.date],
          ['Certificate', f.certificate ? 'In your documents' : null],
        ]} />
      </section>
      <section className={CARD} aria-label="What was written to the company">
        <h2 className={`${H2} mb-3`}>What was written to the company</h2>
        <Facts testId="registered-written" rows={[
          ['Legal name', f.companyName],
          ['Registration number', f.number ? <span className="font-mono">{f.number}</span> : null],
          ['Incorporation date', f.date],
        ]} />
      </section>
    </div>
  );
}

export function AfterRegistration({ view }) {
  const after = afterRegistration(view);
  return (
    <section className={CARD} aria-label="After registration" data-testid="after-registration">
      <span className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={H2}>After registration</h2>
        {after.items.length ? <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400">{`${after.items.length} item${after.items.length === 1 ? '' : 's'} · from the pack`}</span> : null}
      </span>
      {!after.recorded ? (
        <p className="m-0 flex flex-wrap items-center gap-2 text-[12.5px] text-axal-muted dark:text-gray-400" data-testid="after-registration-unrecorded">
          <Pill tone="nr" glyph="○">Not recorded</Pill> This read does not carry the pack's after-registration list.
        </p>
      ) : after.items.length === 0 ? (
        <p className="m-0 flex flex-wrap items-center gap-2 text-[12.5px] text-axal-muted dark:text-gray-400" data-testid="after-registration-none">
          <Pill tone="ne" glyph="–">No suggested filings yet</Pill> Add your own in Company creation.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {after.items.map((i) => (
            <li key={i.key} className="flex min-h-[44px] flex-wrap items-center justify-between gap-3 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-800" data-testid={`after-${i.key}`}>
              <span className="flex min-w-0 flex-col">
                <b className="text-[13.5px] text-axal-ink dark:text-gray-100">{i.title}</b>
                {i.line ? <span className="text-[12.5px] text-axal-muted dark:text-gray-400">{i.line}</span> : null}
              </span>
              <Pill tone="nr" glyph="○">Open</Pill>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The footer: Open the company, only when the record names it. */
export function OpenCompany({ view, phone = false }) {
  const f = registrationFacts(view);
  if (!f.companyUid) return null;
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 ${phone ? '' : `${CARD}`}`}>
      {phone ? null : <span className="text-[12.5px] text-axal-muted dark:text-gray-400">Opens the company page with the legal facts filled.</span>}
      <Link to={companyPathFor(f.companyUid)} className={`${BTN_PRIMARY} ${phone ? 'h-12 w-full justify-center' : ''}`} data-testid="registered-open-company">{`Open ${f.companyName || 'the company'}`}</Link>
    </div>
  );
}
