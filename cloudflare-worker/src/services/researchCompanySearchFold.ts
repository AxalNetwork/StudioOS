/** D9669 (#9669): the versioned Unicode fold shared by Research Company search keys and queries. */

/** Persist this version with each key. Bump it when the fold output changes so writers can rebuild old keys. */
export const RESEARCH_COMPANY_SEARCH_FOLD_VERSION = 1;

const EQUIVALENTS: Readonly<Record<string, string>> = {
  ø: 'o',
  æ: 'ae',
  œ: 'oe',
  ß: 'ss',
  ł: 'l',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ı: 'i',
  ς: 'σ',
};

/** Fold a search value without changing its punctuation, whitespace or SQL pattern characters. */
export function foldResearchCompanySearch(value: string): string {
  const unaccented = value.normalize('NFD').toLowerCase().replace(/(?=\p{Diacritic})\p{M}/gu, '');
  return Array.from(unaccented, letter => EQUIVALENTS[letter] ?? letter).join('').normalize('NFC');
}
