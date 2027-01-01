import React from 'react';
import { TONE } from '../../../lib/fundCloseModel.js';

const GLYPH = { ok: '✓', hd: '‖', sp: '↷' };
/** D10653: a close state as a glyph and a word, so it never rests on color alone. */
export function CloseTag({ tone, children }) {
  const kind = TONE[tone] ?? 'sp';
  return <span className={`fc-tag fc-tag-${kind}`}><span aria-hidden="true">{GLYPH[kind]}</span><span className="fc-tag-word">{children}</span></span>;
}
