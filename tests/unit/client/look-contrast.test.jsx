// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { readFileSync } from 'fs';
import path from 'path';

import { contrastRatio, mixOklab, toHex } from '../../../shared/theme/contrast';
import { DERIVED_FILL_VARIABLES } from '../../../shared/theme/themeCss';
import {
  INTRAFIND_TOKENS,
  LOOK_CONTRAST_PAIRS,
  intrafindTokens,
  parseLook,
  resolveLook
} from '../../../shared/looks';

/**
 * The IntraFind look promises WCAG 2.2 AA for every documented colour pair in
 * light, dark and enhanced contrast (issue #4220): 4.5:1 for text and 3:1 for
 * control borders and the focus ring; with enhanced contrast 7:1 for text and
 * 4.5:1 for control borders. The pairs and values live in shared/looks.js; this
 * test also pins those values to client/src/styles/looks/intrafind.css.
 */

const repoRoot = path.resolve(__dirname, '../../..');
const css = readFileSync(path.join(repoRoot, 'client/src/styles/looks/intrafind.css'), 'utf8');

/**
 * The declarations of the first rule whose selector is exactly `selector`.
 * @param {string} selector
 * @returns {Record<string, string>}
 */
function declarationsOf(selector) {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`rule not found: ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  const result = {};
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    result[match[1]] = match[2].replace(/\s+/g, ' ').trim();
  }
  return result;
}

const RULES = {
  light: "[data-look='intrafind']:where(:not([data-theme='dark']))",
  dark: "[data-look='intrafind']:where([data-theme='dark'])",
  enhancedLight: "[data-look='intrafind']:where([data-contrast='more']:not([data-theme='dark']))",
  enhancedDark: "[data-look='intrafind']:where([data-contrast='more'][data-theme='dark'])"
};

const VARIANTS = ['light', 'dark', 'enhancedLight', 'enhancedDark'];

/** The literal colour of a declaration, also behind a `var(--ih-…, #hex)` fallback. */
function literalColour(value) {
  const match = /^(?:var\(--ih-[\w-]+,\s*)?(#[0-9a-f]{6})\)?$/i.exec(value);
  return match ? match[1].toLowerCase() : null;
}

describe('IntraFind look: values in intrafind.css and shared/looks.js agree', () => {
  test.each(VARIANTS)('%s: every literal colour matches', variant => {
    const declared = declarationsOf(RULES[variant]);
    const expected = INTRAFIND_TOKENS[variant];
    let compared = 0;
    for (const [name, value] of Object.entries(declared)) {
      const colour = literalColour(value);
      if (!colour || !(name in expected)) continue;
      expect([name, colour]).toEqual([name, expected[name]]);
      compared += 1;
    }
    expect(compared).toBeGreaterThan(8);
  });

  test.each(VARIANTS)('%s: every colour token of the rule is known to shared/looks.js', variant => {
    const declared = declarationsOf(RULES[variant]);
    const expected = INTRAFIND_TOKENS[variant];
    const colourTokens = Object.keys(declared).filter(
      // The active sidebar row's tokens point at other tokens (`var(--if-…)`).
      name =>
        !/shadow|focus-width|scrim|highlight|border-default|neutral-control|nav-active/.test(name)
    );
    for (const name of colourTokens) {
      expect([name, name in expected]).toEqual([name, true]);
    }
  });
});

describe('IntraFind look: contrast of every documented pair', () => {
  const cases = VARIANTS.flatMap(variant =>
    LOOK_CONTRAST_PAIRS.filter(([, , , modes]) => !modes || modes.includes(variant)).map(
      ([fg, bg, kind]) => [variant, fg, bg, kind]
    )
  );

  test.each(cases)('%s: %s on %s (%s)', (variant, fg, bg, kind) => {
    const tokens = intrafindTokens(variant);
    const enhanced = variant.startsWith('enhanced');
    const minimum =
      kind === 'text' ? (enhanced ? 7 : 4.5) : enhanced && fg === '--if-border-control' ? 4.5 : 3;
    expect(tokens[fg]).toBeDefined();
    expect(tokens[bg]).toBeDefined();
    const ratio = contrastRatio(tokens[fg], tokens[bg]);
    // Rounded down to two places, as contrast checkers report it.
    expect(Math.floor(ratio * 100) / 100).toBeGreaterThanOrEqual(minimum);
  });
});

describe('IntraFind look: enhanced contrast on customer page and surface colours', () => {
  /**
   * The tokens of an enhanced variant as the browser resolves them when an admin
   * set the page and surface colour: a token the enhanced rule does not declare
   * keeps its base rule's `var(--ih-…, …)`, which reads the customer colour or
   * the fill /api/theme.css derives from it (DERIVED_FILL_VARIABLES, mixed from
   * the resolved `--if-bg` / `--if-surface` and `--if-fg`).
   */
  function resolvedWithCustomerColours(variant, customer) {
    const base = variant === 'enhancedLight' ? 'light' : 'dark';
    const baseRule = declarationsOf(RULES[base]);
    const enhancedRule = declarationsOf(RULES[variant]);
    const tokens = intrafindTokens(variant);
    const customerValues = { '--ih-bg': customer, '--ih-surface': customer };
    const derived = {
      ...DERIVED_FILL_VARIABLES.backgroundColor,
      ...DERIVED_FILL_VARIABLES.surfaceColor
    };
    const reads = name => /^var\((--ih-[\w-]+),/.exec(baseRule[name] || '')?.[1];
    // Page and surface first: the derived fills are mixed from them.
    for (const name of ['--if-bg', '--if-surface']) {
      if (!(name in enhancedRule) && customerValues[reads(name)]) {
        tokens[name] = customerValues[reads(name)];
      }
    }
    for (const name of Object.keys(baseRule)) {
      const ih = reads(name);
      if (name in enhancedRule || !ih || !derived[ih]) continue;
      const mix = /^color-mix\(in oklab, var\((--if-[\w-]+)\) (\d+)%, var\(--if-fg\)\)$/.exec(
        derived[ih]
      );
      if (!mix) continue;
      tokens[name] = toHex(mixOklab(tokens[mix[1]], tokens['--if-fg'], Number(mix[2]) / 100));
    }
    return tokens;
  }

  const cases = [
    ['enhancedLight', '#a0a4a8'],
    ['enhancedLight', '#111827'],
    ['enhancedLight', '#fafaf0'],
    ['enhancedDark', '#ffffff'],
    ['enhancedDark', '#2a2a40']
  ].flatMap(([variant, customer]) =>
    LOOK_CONTRAST_PAIRS.filter(([, , , modes]) => !modes || modes.includes(variant)).map(
      ([fg, bg, kind]) => [variant, customer, fg, bg, kind]
    )
  );

  test.each(cases)('%s on %s: %s on %s (%s)', (variant, customer, fg, bg, kind) => {
    const tokens = resolvedWithCustomerColours(variant, customer);
    const minimum = kind === 'text' ? 7 : fg === '--if-border-control' ? 4.5 : 3;
    const ratio = contrastRatio(tokens[fg], tokens[bg]);
    expect(Math.floor(ratio * 100) / 100).toBeGreaterThanOrEqual(minimum);
  });

  test.each(['enhancedLight', 'enhancedDark'])(
    '%s: the active sidebar row keeps the pair of the pinned page, not the customer one',
    variant => {
      // /api/theme.css picks the row text for the customer page colour
      // (--ih-nav-active-text, e.g. white on a dark page): enhanced contrast
      // replaces the page, so it must replace that pairing too.
      const rule = declarationsOf(RULES[variant]);
      for (const name of [
        '--if-nav-active',
        '--if-fg-nav-active',
        '--if-nav-active-strong',
        '--if-nav-active-primary',
        '--if-nav-active-primary-strong',
        '--if-nav-active-primary-badge'
      ]) {
        expect([name, rule[name]]).toEqual([name, expect.any(String)]);
        expect([name, rule[name]]).toEqual([name, expect.not.stringContaining('--ih-')]);
      }
    }
  );
});

describe('resolveLook', () => {
  test.each([
    [false, undefined, 'classic'],
    [false, { look: 'intrafind' }, 'classic'],
    [true, undefined, 'intrafind'],
    [true, {}, 'intrafind'],
    [true, { look: 'intrafind' }, 'intrafind'],
    [true, { look: 'classic' }, 'classic'],
    [true, { look: 'something-else' }, 'intrafind']
  ])('flag %p, theme %p → %s', (flag, theme, expected) => {
    expect(resolveLook(flag, theme)).toBe(expected);
  });

  test('parseLook accepts only the two looks', () => {
    expect(parseLook('intrafind')).toBe('intrafind');
    expect(parseLook('classic')).toBe('classic');
    expect(parseLook('Classic')).toBeNull();
    expect(parseLook(undefined)).toBeNull();
  });
});

describe('Style Editor contrast checks in the IntraFind look', () => {
  test('a stock theme is checked against the IntraFind green, not Classic indigo', () => {
    const { getThemeContrastChecks } = require('../../../shared/theme/themeContrast');
    const checks = getThemeContrastChecks({ primaryColor: '#4f46e5' }, 'intrafind');
    expect(checks.find(c => c.mode === 'light' && c.id === 'onPrimary').background).toBe('#2e843d');
    const darkText = checks.find(c => c.mode === 'dark' && c.id === 'primaryOnBackground');
    expect(darkText.foreground).toBe(INTRAFIND_TOKENS.dark['--if-primary-fg']);
    expect(darkText.background).toBe('#14171a');
    expect(checks.every(c => c.passes)).toBe(true);
  });
});
