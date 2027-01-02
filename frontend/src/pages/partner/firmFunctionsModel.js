/** D10640 part 13 (#10640, COR-20) — what "Who does what" on Firm Settings says: each function in words, and one person's form. Pure. */
export const FIRM_FUNCTIONS = [
  ['sales', 'Sales', 'Changes leads, proposals, retainers and offers, and hands signed work to Delivery. Reads delivery and what was paid, but does not open invoices.'],
  ['delivery', 'Delivery', 'Records delivery work, disputes and reviews. Does not see leads, prices, renewals, invoices or client contacts.'],
  ['support', 'Support', 'Records disputes and reviews. Reads leads, prices and renewals, but not invoices or client contacts.'],
  ['finance', 'Finance', 'Issues invoices and records payments. Reads signed prices and renewals, but not leads, proposals or delivery work.'],
];
export const functionWords = (held) => FIRM_FUNCTIONS.filter(([k]) => held.includes(k)).map(([, label]) => label).join(', ');
export const personLabel = (p) => p.name || `Unnamed account ${p.user_id}`;

/** What one person does, in a line. No function is full access, which must not read as none. */
export function personLine(p) {
  if (p.main) return 'Main account. Does everything here.';
  const what = p.functions.length ? functionWords(p.functions) : 'Everything in the firm';
  return p.in_firm ? what : `${what} · left the firm`;
}
export function firmFunctionsForm(p) {
  const name = personLabel(p);
  return {
    title: `What ${name} does here`, submit: 'Save', done: `Saved what ${name} does.`,
    note: p.in_firm ? 'With any box ticked, this person sees and changes only what it gives, for every client. With none, they do everything in the firm.' : 'This person left the firm. Clear every box to end what they held.',
    initial: Object.fromEntries(FIRM_FUNCTIONS.map(([k]) => [k, p.functions.includes(k)])),
    fields: FIRM_FUNCTIONS.map(([key, label, hint]) => ({ key, label, hint, check: true })),
    body: (v) => FIRM_FUNCTIONS.map(([k]) => k).filter((k) => v[k]),
  };
}
