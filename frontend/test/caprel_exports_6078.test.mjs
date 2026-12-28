import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toCsv } from '../src/lib/csvExport.js';
import { pipelineCsv, commitmentsCsv } from '../src/pages/raise/caprel/capRelExports.js';

test('pipeline CSV preserves the column order, zero, and spreadsheet-safe text', () => {
  const { header, rows } = pipelineCsv([
    { name: '=1+1', firm: '+Firm', email: '@name', stage: 'committed', fit: 0, next_step: '  -Follow up',
      next_step_due: '2026-11-20', last_contact: '2026-11-14', commit_status: 'signed', amount_cents: 0, currency: 'JPY', commitment_minor: 1250000, commitment_currency: 'KWD', commitment_revision: 1 },
    // D6076: a commitment kept on a card that left Committed is not exported as one.
    { name: 'Back', stage: 'diligence', amount_cents: 500000, currency: 'USD', commitment_minor: 400000, commitment_currency: 'USD', commitment_revision: 2 },
    { name: 'Surname, "Name"' },
  ]);
  assert.equal(toCsv(header, rows),
    'Name,Firm,Email,Stage,Fit,Next step,Due,Last contact,Status,Check,Check currency,Commitment,Commitment currency\r\n' +
    "'=1+1,'+Firm,'@name,Committed,0,'  -Follow up,2026-11-20,2026-11-14,Signed,0,JPY,1250.000,KWD\r\n" +
    'Back,,,Diligence,,,,,,5000.00,USD,,\r\n' +
    '"Surname, ""Name""",,,,,,,,,,,,');
});

test('commitments CSV retains separate lines and leaves unrecorded amounts, statuses and closes empty', () => {
  const { header, rows } = commitmentsCsv({ investors: [{ name: 'Investor', lines: [
    { cents: 0, currency: 'USD', amount_basis: 'commitment', status: 'signed', status_label: 'Signed', source_label: 'Typed', close_name: 'First close' },
    { cents: null, currency: 'KWD', status: 'not_recorded', status_label: 'Not recorded', source_label: 'Recorded', via: 'Not a close' },
    { cents: 1234, currency: 'KWD', amount_basis: 'check', status: 'soft', status_label: 'Soft', source_label: 'Typed' },
  ] }] });
  assert.equal(toCsv(header, rows), 'Investor,Amount,Amount from,Status,Source,Close\r\n' +
    'Investor,0.00,Commitment,Signed,Typed,First close\r\nInvestor,,,,Recorded,\r\nInvestor,1.234,Indicative check,Soft,Typed,');
});
