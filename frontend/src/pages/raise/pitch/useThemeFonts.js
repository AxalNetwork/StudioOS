/** D8770 (#8770): the hook that loads a theme's faces, for the template preview, the editor, Present and the print page. */
import { useEffect } from 'react';
import { fontsHref } from './deckFace.js';

const loaded = new Set();
/** The theme's faces, from Google Fonts (each under an open licence), once per page. */
export function useThemeFonts(theme) {
  const href = fontsHref(theme);
  useEffect(() => {
    if (!href || loaded.has(href) || typeof document === 'undefined' || !document.head) return;
    loaded.add(href);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute('data-template-fonts', '');
    document.head.appendChild(link);
  }, [href]);
}
