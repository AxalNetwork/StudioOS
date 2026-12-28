/**
 * #10627 — the 24 synthetic study cases, four of each kind. INPUTS ONLY.
 *
 * A case holds a made-up thesis and a made-up company's recorded facts, in the
 * shapes the Worker's `computeThesisFit` takes. It never holds a fit figure, a
 * confidence word or a coverage count: `view.mjs` gets those by running the
 * real function, so a case cannot claim a result the product would not give.
 *
 * `study` is a study-only annotation (D10627): `disputed` and `stale` are not
 * product states, the Worker has neither, and neither changes the fit.
 *   disputed: { criterion, other }  a second made-up source gives `other`
 *   stale:    { source }            that source row is over two years old
 *
 * Every company, thesis and date is invented. `minimumCheck` and the ticket
 * range are whole currency units, as `deals.minimum_check` stores them.
 */

/** The day the study screens say they were read. Ages are measured from it, never from the clock. */
export const AS_OF = '2026-12-15';

export const CATEGORIES = Object.freeze(['missing', 'unset', 'outside', 'disputed', 'stale', 'complete']);

const thesis = (over = {}) => ({
  sectors: ['Robotics', 'Climate', 'Health'], stages: ['Seed', 'Series A'], regions: ['Europe', 'North America'],
  excludedSectors: [], excludedStages: [], ticketMin: 250000, ticketMax: 2000000, ...over,
});
const facts = (over = {}, dates = {}) => ({
  sector: 'Robotics', stage: 'Seed', regions: ['Europe'], minimumCheck: 500000, currency: 'USD', ...over,
  updatedAt: { project: '2026-10-06', deal: '2026-11-02', markets: '2026-09-14', ...dates },
});
const row = (id, category, company, about, t, f, study = null) => Object.freeze({ id, category, company, about, thesis: t, facts: f, study });

export const CASES = Object.freeze([
  // Missing: the company has not recorded something the thesis asks for.
  row('C01', 'missing', 'Alder Test Co', 'Inspection robots', thesis(),
    facts({ stage: null, regions: null, minimumCheck: null, currency: null }, { deal: null, markets: null })),
  row('C02', 'missing', 'Birch Test Co', 'Heat pump controls', thesis(),
    facts({ sector: null, stage: 'Series A', regions: null, minimumCheck: null, currency: null }, { deal: null, markets: null })),
  row('C03', 'missing', 'Cedar Test Co', 'Clinic scheduling', thesis(),
    facts({ sector: 'Health', regions: null, minimumCheck: 400000, currency: 'EUR' }, { markets: null })),
  row('C04', 'missing', 'Damson Test Co', 'Freight pricing', thesis(),
    facts({ sector: null, stage: null, regions: null, minimumCheck: null, currency: null }, { deal: null, markets: null })),

  // Unset: the thesis has no preference for something, so it was never tested.
  row('C05', 'unset', 'Elder Test Co', 'Battery recycling', thesis({ ticketMin: null, ticketMax: null }), facts({ sector: 'Climate' })),
  row('C06', 'unset', 'Fir Test Co', 'Warehouse arms', thesis({ regions: [] }), facts({ regions: ['APAC'] })),
  row('C07', 'unset', 'Gorse Test Co', 'Patient intake', thesis({ regions: [], ticketMin: null, ticketMax: null }), facts({ sector: 'Health', regions: ['MENA'], minimumCheck: 3000000 })),
  row('C08', 'unset', 'Hazel Test Co', 'Grid forecasting', thesis({ stages: [], regions: [], ticketMin: null, ticketMax: null }), facts({ sector: 'Climate', stage: 'Series B', regions: ['LATAM'] })),

  // Outside range: everything is recorded and at least one value does not fit.
  row('C09', 'outside', 'Iris Test Co', 'Grid storage software', thesis(), facts({ sector: 'Climate', stage: 'Series A', minimumCheck: 3000000 })),
  row('C10', 'outside', 'Juniper Test Co', 'Lending software', thesis({ excludedSectors: ['Fintech'] }), facts({ sector: 'Fintech' })),
  row('C11', 'outside', 'Kelp Test Co', 'Surgical imaging', thesis(), facts({ sector: 'Health', stage: 'Series B', regions: ['APAC'] })),
  row('C12', 'outside', 'Larch Test Co', 'Course marketplace', thesis(), facts({ sector: 'Education', stage: 'Series B', regions: ['Africa'] })),

  // Disputed (study only): all four are recorded and match, and a second source disagrees with one.
  row('C13', 'disputed', 'Maple Test Co', 'Pick-and-place arms', thesis({ stages: ['Seed'] }), facts(), { kind: 'disputed', criterion: 'stage', other: 'Series A' }),
  row('C14', 'disputed', 'Nettle Test Co', 'Soil sensors', thesis(), facts({ sector: 'Climate' }), { kind: 'disputed', criterion: 'sector', other: 'Agriculture' }),
  row('C15', 'disputed', 'Oak Test Co', 'Remote triage', thesis({ regions: ['Europe'] }), facts({ sector: 'Health' }), { kind: 'disputed', criterion: 'region', other: 'North America' }),
  row('C16', 'disputed', 'Pine Test Co', 'Drone surveying', thesis(), facts({ stage: 'Series A', minimumCheck: 1000000 }), { kind: 'disputed', criterion: 'ticket', other: 3000000 }),

  // Stale (study only): all four are recorded and match, and one source row is over two years old.
  row('C17', 'stale', 'Quince Test Co', 'Carbon accounting', thesis(), facts({ sector: 'Climate' }, { markets: '2024-10-09' }), { kind: 'stale', source: 'markets' }),
  row('C18', 'stale', 'Rowan Test Co', 'Welding cells', thesis(), facts({}, { project: '2024-06-20' }), { kind: 'stale', source: 'project' }),
  row('C19', 'stale', 'Sorrel Test Co', 'Pharmacy stock', thesis(), facts({ sector: 'Health', stage: 'Series A' }, { deal: '2024-08-12' }), { kind: 'stale', source: 'deal' }),
  row('C20', 'stale', 'Teasel Test Co', 'Flood modelling', thesis({ regions: ['North America'] }), facts({ sector: 'Climate', regions: ['North America'] }, { markets: '2024-03-04' }), { kind: 'stale', source: 'markets' }),

  // Complete: all four recorded, all match, nothing disputed or old.
  row('C21', 'complete', 'Umber Test Co', 'Ward scheduling', thesis(), facts({ sector: 'Health' })),
  row('C22', 'complete', 'Viola Test Co', 'Solar inspection', thesis(), facts({ sector: 'Climate', stage: 'Series A', regions: ['North America'], minimumCheck: 750000 })),
  row('C23', 'complete', 'Willow Test Co', 'Cobot safety', thesis({ sectors: ['Robotics'] }), facts({ minimumCheck: 250000 })),
  row('C24', 'complete', 'Yarrow Test Co', 'Lab automation', thesis(), facts({ sector: 'Health', regions: ['Europe', 'North America'], minimumCheck: 1500000 })),
]);
