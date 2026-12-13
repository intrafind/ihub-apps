// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { IFINDER_TOKEN_KEYS, IFINDER_TOKEN_MAP } from '../../../shared/theme/ifinderTokens.js';
import {
  SEARCH_PAGE_COLORS_ATTRIBUTE,
  applySearchPageColors,
  buildSearchPageColorsCss
} from '../../../client/src/features/ifinder-search/searchPageColors';

const TOKENS_CSS = readFileSync(
  path.resolve(__dirname, '../../../client/src/styles/tokens.css'),
  'utf8'
);

afterEach(() => {
  document.documentElement.removeAttribute(SEARCH_PAGE_COLORS_ATTRIBUTE);
  document.getElementById('ihub-ifinder-search-colors')?.remove();
});

describe("iHub's colours on the iFinder search page", () => {
  test('set every iFinder variable the theme import knows to its iHub token', () => {
    const css = buildSearchPageColorsCss();

    for (const key of IFINDER_TOKEN_KEYS) {
      expect(css).toContain(`  ${key}: var(${IFINDER_TOKEN_MAP[key][0]});`);
    }
    expect(css.match(/--ifs-/g)).toHaveLength(IFINDER_TOKEN_KEYS.length);
  });

  test('point only at tokens iHub defines', () => {
    const missing = Object.values(IFINDER_TOKEN_MAP)
      .map(([token]) => token)
      .filter(token => !TOKENS_CSS.includes(`${token}:`));

    expect(missing).toEqual([]);
  });

  test("apply on the root element, light mode only, above iFinder's :root", () => {
    expect(buildSearchPageColorsCss()).toMatch(
      /^html\[data-ifs-colors="ihub"\]:not\(\[data-theme="dark"\]\) \{\n/
    );
  });

  test("turn on with iHub's colours, once, and off again", () => {
    applySearchPageColors('ihub');
    applySearchPageColors('ihub');

    expect(document.documentElement.getAttribute(SEARCH_PAGE_COLORS_ATTRIBUTE)).toBe('ihub');
    expect(document.querySelectorAll('#ihub-ifinder-search-colors')).toHaveLength(1);

    applySearchPageColors(null);
    expect(document.documentElement.hasAttribute(SEARCH_PAGE_COLORS_ATTRIBUTE)).toBe(false);
  });

  test("leave iFinder's own colours alone when the admin keeps them", () => {
    applySearchPageColors('ifinder');

    expect(document.documentElement.hasAttribute(SEARCH_PAGE_COLORS_ATTRIBUTE)).toBe(false);
    expect(document.getElementById('ihub-ifinder-search-colors')).toBeNull();
  });
});
