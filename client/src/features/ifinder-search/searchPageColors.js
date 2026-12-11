// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * iHub's colours on iFinder's search page.
 *
 * iFinder's web UI takes its colours, font and corner radius from `--ifs-*`
 * variables, defined on `:root` in its own stylesheet. The page runs in
 * iHub's document (no frame, no shadow DOM), so iHub can set those variables
 * itself: each one points at the iHub token the iFinder theme import maps it
 * to (`IFINDER_TOKEN_MAP`, used the other way round).
 *
 * The rule sits on the root element with a higher specificity than `:root`
 * (0,2,1 against 0,1,0), so it wins whichever stylesheet loads last, iFinder's
 * own variables built from these ones follow, and dialogs iFinder appends to
 * `<body>` get the colours too. It refers to iHub's tokens with `var()`, so a
 * theme change in iHub shows at once. Light mode only: iFinder has no dark
 * colours, and its few fixed colours would stay light.
 */
import { IFINDER_TOKEN_MAP } from '../../../../shared/theme/ifinderTokens.js';

/** The attribute on `<html>` that turns iHub's colours on. */
export const SEARCH_PAGE_COLORS_ATTRIBUTE = 'data-ifs-colors';

const STYLE_ID = 'ihub-ifinder-search-colors';

/**
 * The CSS that maps iHub's theme onto iFinder's variables.
 * @returns {string}
 */
export function buildSearchPageColorsCss() {
  const declarations = Object.entries(IFINDER_TOKEN_MAP).map(
    ([ifinderVariable, [ihubToken]]) => `  ${ifinderVariable}: var(${ihubToken});`
  );
  return `html[${SEARCH_PAGE_COLORS_ATTRIBUTE}="ihub"]:not([data-theme="dark"]) {\n${declarations.join('\n')}\n}\n`;
}

/**
 * Show the search page in iHub's colours, or in iFinder's own.
 * @param {'ihub'|'ifinder'|null} colors - From the page settings; null when the page closes
 * @param {Document} [doc]
 */
export function applySearchPageColors(colors, doc = document) {
  const root = doc.documentElement;
  if (colors !== 'ihub') {
    root.removeAttribute(SEARCH_PAGE_COLORS_ATTRIBUTE);
    return;
  }
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = buildSearchPageColorsCss();
    doc.head.append(style);
  }
  root.setAttribute(SEARCH_PAGE_COLORS_ATTRIBUTE, 'ihub');
}
