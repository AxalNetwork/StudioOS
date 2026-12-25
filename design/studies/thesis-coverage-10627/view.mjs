/**
 * #10627 — one case as the study draws it, in variant A (RTF-01) or B (RTF-02,
 * RTF-03, RTF-06). Pure: a case in, facts and HTML strings out.
 *
 * The figure, the confidence word, the coverage and every criterion's state are
 * what the Worker's own `computeThesisFit` returns for the case's inputs, and
 * the coverage words are the ones Deal Flow already prints (`fitCoverage`,
 * D10483). Nothing here scores, rounds or reweighs. `disputed` and `stale` are
 * laid over a criterion as study annotations; its product state stays readable
 * beside them ("counted as a match").
 *
 * THE RULE THIS FILE EXISTS FOR: B never lets one recorded match pass for four.
 * `checkFit` refuses to draw a fit whose coverage is absent or is not the count
 * of its own criteria, and the spoken line names the same count and states as
 * the drawn one.
 */
import { computeThesisFit } from '../../../cloudflare-worker/src/services/thesisFit.ts';
import { fitCoverage, moneyText } from '../../../frontend/src/pages/investor/dealflow/flowModel.js';

export const LABELS = Object.freeze({ sector: 'Sector', stage: 'Stage', region: 'Market region', ticket: 'Ticket' });
/** Word, glyph and border class per state: no two share a glyph or a border, so colour is never the only sign. */
export const STATES = Object.freeze({
  match: { word: 'Matches', glyph: '✓', cls: 'ok' },
  outside: { word: 'Outside', glyph: '✕', cls: 'no' },
  not_recorded: { word: 'Not recorded', glyph: '?', cls: 'un' },
  not_set: { word: 'Not set in your thesis', glyph: '–', cls: 'ns' },
  disputed: { word: 'Disputed', glyph: '⇄', cls: 'di' },
  stale: { word: 'Old record', glyph: '◷', cls: 'st' },
});
const ROWS = {
  project: { label: 'Company record', field: { sector: 'projects.sector', stage: 'projects.stage' } },
  markets: { label: 'Market record', field: { region: 'markets.geography_ref' } },
  deal: { label: 'Deal record', field: { ticket: 'deals.minimum_check' } },
};
const sourceOf = (key) => Object.keys(ROWS).find((k) => ROWS[k].field[key]);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayText = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
export const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const e = escapeHtml;

/** A fit B may draw: its coverage is the count of its own matched and outside criteria, out of four. */
export function checkFit(fit) {
  const known = fit.criteria.filter((c) => c.state === 'match' || c.state === 'outside').length;
  if (!fitCoverage(fit) || fit.coverage.total !== 4 || fit.criteria.length !== 4 || fit.coverage.recorded !== known) {
    throw new Error('study_fit_coverage: the coverage is absent or is not the count of the criteria');
  }
  return fit;
}

const listText = (list) => list.join(', ');
function thesisText(t, key) {
  if (key === 'ticket') {
    if (t.ticketMin == null && t.ticketMax == null) return 'Not set';
    return `${t.ticketMin == null ? 'No minimum' : moneyText(t.ticketMin, 'USD')} to ${t.ticketMax == null ? 'no maximum' : moneyText(t.ticketMax, 'USD')}`;
  }
  const [want, not] = { sector: [t.sectors, t.excludedSectors], stage: [t.stages, t.excludedStages], region: [t.regions, []] }[key];
  if (!want.length && !not.length) return 'Not set';
  return [want.length ? listText(want) : 'Any', not.length ? `never ${listText(not)}` : ''].filter(Boolean).join('; ');
}
function valueText(f, key) {
  if (key === 'ticket') return f.minimumCheck == null ? null : `${moneyText(f.minimumCheck, f.currency)} minimum check`;
  if (key === 'region') return f.regions?.length ? listText(f.regions) : null;
  return f[key] || null;
}
const noteValue = (note) => (note.criterion === 'ticket' ? `${moneyText(note.other, 'USD')} minimum check` : note.other);
const countedAs = (state) => `Counted as ${state === 'match' ? 'a match' : 'a mismatch'}.`;

/** Q1, option A: the first missing company fact in field order; an unset thesis field points at the thesis instead. */
function nextQuestion(company, criteria, f, study) {
  const missing = criteria.find((c) => c.state === 'not_recorded');
  const ask = { sector: `What sector is ${company} in?`, stage: `What stage is ${company} raising at?`, region: `Which markets does ${company} serve?`,
    ticket: f.minimumCheck == null ? `What is ${company}'s minimum check?` : `What is ${company}'s minimum check in USD?` };
  if (missing) return { key: missing.key, about: 'company', text: `${ask[missing.key]} ${missing.label} is its first missing company fact, in field order.` };
  const unset = criteria.find((c) => c.state === 'not_set');
  if (unset) return { key: unset.key, about: 'thesis', text: `What is your own ${unset.label.toLowerCase()} preference? Your thesis does not set one, so it was not compared.` };
  if (study?.kind === 'disputed') return { key: study.criterion, about: 'company', text: `Which ${study.criterion === 'ticket' ? 'minimum check' : LABELS[study.criterion].toLowerCase()} is right for ${company}? Two sources disagree.` };
  const old = criteria.find((c) => c.annotation === 'stale');
  if (old) return { key: old.key, about: 'company', text: `Is ${company}'s ${old.label.toLowerCase()} still right? Its record is over two years old.` };
  return { key: null, about: null, text: 'No field is missing: all four are recorded and set in your thesis.' };
}

/** Everything the screens and the scorer read about one case. */
export function caseView(c) {
  const fit = checkFit(computeThesisFit(c.thesis, c.facts));
  const criteria = fit.criteria.map((x) => {
    const source = sourceOf(x.key), value = valueText(c.facts, x.key), known = x.state === 'match' || x.state === 'outside';
    const annotation = c.study && known && (c.study.criterion === x.key || c.study.source === source) ? c.study.kind : null;
    const row = ROWS[source].label, date = x.source_updated_at ? dayText(x.source_updated_at) : null;
    const dateText = date ? `${row} updated ${date}${value ? '.' : `; its ${LABELS[x.key].toLowerCase()} field is empty.`}` : `No ${row.toLowerCase()}, so there is no date.`;
    const note = annotation === 'disputed' ? `Another source says ${noteValue(c.study)}. ${countedAs(x.state)}`
      : annotation === 'stale' ? `This record is over two years old. ${countedAs(x.state)}`
        : known ? '' : `${value && x.state === 'not_recorded' ? `${x.reason} ` : ''}Not counted as a match or a mismatch.`;
    return { key: x.key, label: LABELS[x.key], state: x.state, annotation, shown: STATES[annotation || x.state], value,
      thesisValue: thesisText(c.thesis, x.key), field: `${ROWS[source].label} · ${ROWS[source].field[x.key]}`, date, dateText, reason: x.reason, note };
  });
  const count = (f) => criteria.filter(f).length;
  return { id: c.id, company: c.company, about: c.about,
    figure: fit.score, word: fit.confidence_label, label: fit.label, coverage: fitCoverage(fit), recorded: fit.coverage.recorded,
    matches: count((x) => x.state === 'match'), outside: count((x) => x.state === 'outside'), notSet: count((x) => x.state === 'not_set'),
    study: c.study?.kind || null, criteria, next: nextQuestion(c.company, criteria, c.facts, c.study) };
}

/** What a screen reader says for the fit cell (RTF-08), one phrase. */
export function spokenFit(v, variant) {
  const head = v.figure == null ? `Fit to my thesis: ${v.label.toLowerCase()}` : `Fit to my thesis, ${v.figure}, ${v.word.toLowerCase()} confidence`;
  if (variant === 'A') return `${head}.`;
  const say = { match: 'matches', outside: 'is outside', not_recorded: 'not recorded', not_set: 'not set in your thesis' };
  return `${head}, based on ${v.coverage}. ${v.criteria.map((c) => `${c.label} ${c.annotation === 'disputed' ? `disputed, two sources disagree, counted as ${c.state === 'match' ? 'a match' : 'a mismatch'}`
    : c.annotation === 'stale' ? `on an old record, counted as ${c.state === 'match' ? 'a match' : 'a mismatch'}` : say[c.state]}.`).join(' ')}`;
}

const chip = (cls, glyph, text) => `<span class="tg ${cls}">${glyph ? `<span aria-hidden="true">${glyph}</span>` : ''}${e(text)}</span>`;
const stateChip = (c) => chip(c.shown.cls, c.shown.glyph, c.shown.word);

/** The fit cell. The drawn parts are hidden from the accessibility tree and the one spoken phrase stands for them. */
export function fitCellHtml(v, variant) {
  const figure = v.figure == null ? `<span class="mu">${e(v.label)}</span>` : `<b class="mo fig">${v.figure}</b> <span class="mu">(${e(v.word)})</span>`;
  const annotated = v.criteria.filter((c) => c.annotation).length;
  const chips = variant === 'A' ? '' : [
    v.recorded < 4 ? chip('un', '?', v.coverage) : chip('', '', v.coverage),
    v.outside ? chip('no', '✕', `${v.outside} outside`) : '',
    v.notSet ? chip('ns', '–', `${v.notSet} not set in your thesis`) : '',
    annotated ? chip(STATES[v.study].cls, STATES[v.study].glyph, v.study === 'disputed' ? `${annotated} disputed` : `${annotated} on an old record`) : '',
  ].join('');
  return `<div class="fit" tabindex="0" role="group" data-fit="${v.id}" aria-labelledby="say-${v.id}"><span class="sr" id="say-${v.id}">${e(spokenFit(v, variant))}</span>`
    + `<span class="drawn" aria-hidden="true">${figure}${chips}</span></div>`;
}

/** B's four criteria and the next question: in the open row at a desk, in the sheet on a phone. */
export function fieldsHtml(v) {
  return `<dl class="fields">${v.criteria.map((c) => `<div class="f" data-field="${c.key}"><dt>${c.label}</dt><dd>${stateChip(c)}</dd>`
    + `<dd class="basis">${c.value ? `${e(c.value)}. ` : ''}<span class="mu">${e(c.dateText)}${c.note ? ` ${e(c.note)}` : ''}</span></dd>`
    + `<dd><button type="button" class="btn t" aria-haspopup="dialog" data-evidence="${c.key}">${c.label} evidence <span aria-hidden="true">›</span></button></dd></div>`).join('')}</dl>`
    + `<div class="next"><span class="eye">Next question</span><p>${e(v.next.text)}</p>${v.next.about === 'thesis' ? '<button type="button" class="btn" data-open-thesis>Read your thesis</button>' : ''}</div>`
    + '<p class="mu blocked"><span aria-hidden="true">⊘</span> There is no company record to open: this company is made up for the study.</p>';
}

/** B's evidence for one criterion (RTF-03). */
export function evidenceHtml(v, key) {
  const c = v.criteria.find((x) => x.key === key);
  const line = (term, value, note = '') => `<div><dt>${term}</dt><dd>${value}${note ? `<span class="mu small">${note}</span>` : ''}</dd></div>`;
  return `<dl class="ev">${line('State', stateChip(c), e(c.note))}${line('Company value', c.value ? e(c.value) : 'Not recorded')}${line(`Your thesis: ${c.label.toLowerCase()}`, e(c.thesisValue))}`
    + `${line('Source', e(c.field))}${line('Source row updated', c.date ? e(c.date) : 'No date', c.date ? 'When any field of that record last changed, not when this one value was set.' : e(c.dateText))}${line('Why', e(c.reason))}</dl>`
    + `<h3 class="eye">Other criteria</h3><ul class="others">${v.criteria.filter((x) => x.key !== key).map((x) => `<li><button type="button" class="btn t" data-evidence="${x.key}">${x.label}</button> ${stateChip(x)} <span class="mu small">${e(x.dateText)}</span></li>`).join('')}</ul>`;
}

/** The thesis the case is compared with: the same panel, reached the same way, in both variants. */
export const thesisHtml = (c) => `<dl class="ev">${Object.keys(LABELS).map((k) => `<div><dt>${LABELS[k]}</dt><dd>${e(thesisText(c.thesis, k))}</dd></div>`).join('')}</dl>`;

const cell = (value) => (value ? e(value) : '<i class="mu">Not recorded</i>');
const at = (v, key) => v.criteria.find((c) => c.key === key).value;

/** The row at a desk: the live list's columns, with the fit column the boards add. */
export function tableHtml(views, variant, open = new Set()) {
  return `<table><caption class="sr">Companies</caption><thead><tr><th scope="col">Company</th><th scope="col">Sector</th><th scope="col">Stage</th><th scope="col">Market region</th><th scope="col" class="w">Fit to my thesis</th></tr></thead><tbody>${views.map((v) => {
    const on = variant === 'B' && open.has(v.id);
    return `<tr class="${on ? 'on' : ''}"><th scope="row"><b>${e(v.company)}</b><span class="mu small">${e(v.about)}</span></th><td>${cell(at(v, 'sector'))}</td><td>${cell(at(v, 'stage'))}</td><td>${cell(at(v, 'region'))}</td>`
      + `<td><div class="fitline">${fitCellHtml(v, variant)}${variant === 'B' ? `<button type="button" class="btn t" data-fields="${v.id}" aria-expanded="${on}" aria-controls="fields-${v.id}" aria-label="Fields for ${e(v.company)}">Fields <span aria-hidden="true">${on ? '▴' : '▾'}</span></button>` : ''}</div></td></tr>`
      + (variant === 'B' ? `<tr class="on" id="fields-${v.id}"${on ? '' : ' hidden'}><td colspan="5"><div class="card inner" data-case="${v.id}">${fieldsHtml(v)}</div></td></tr>` : '');
  }).join('')}</tbody></table>`;
}

/** The card on a phone (RTF-06). The four criteria open as a sheet, so no table is wider than the screen. */
export function cardsHtml(views, variant) {
  return `<ul class="cards">${views.map((v) => `<li class="card" data-case="${v.id}"><b>${e(v.company)}</b><span class="mu small">${e(v.about)}</span>`
    + `<span class="mu small">${['sector', 'stage', 'region'].map((k) => (at(v, k) ? e(at(v, k)) : `${LABELS[k]} not recorded`)).join(' · ')}</span>${fitCellHtml(v, variant)}`
    + `${variant === 'B' ? `<button type="button" class="btn" aria-haspopup="dialog" data-sheet="${v.id}" aria-label="Show the four criteria for ${e(v.company)}">Show the four criteria</button>` : ''}</li>`).join('')}</ul>`;
}
