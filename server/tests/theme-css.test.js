// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * GET /api/theme.css: a stock theme emits no `--ih-*` variable (the Classic
 * tokens apply), a customised value is emitted under `html:root` with the
 * derived primary ramp, dark values under `html[data-theme="dark"]`, and
 * `cssVariables` under the escape-hatch selectors that always win.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import configCache from '../configCache.js';
import { DEFAULT_LOOK } from '../../shared/looks.js';
import registerThemeRoutes, {
  CSS_VARIABLE_SELECTORS,
  STOCK_THEME_VALUES,
  IMPORTED_LIGHT_SELECTOR,
  generateThemeCSS,
  getDefaultThemeCSS
} from '../routes/themeRoutes.js';
import {
  contrastRatio,
  flattenOver,
  mixOklab,
  parseColor,
  toHex
} from '../../shared/theme/contrast.js';
import {
  controlBorderSurfacePercent,
  getEffectiveThemeColors
} from '../../shared/theme/themeContrast.js';

const stockTheme = () => ({
  ...STOCK_THEME_VALUES.light,
  darkMode: { ...STOCK_THEME_VALUES.dark }
});

/** The body of the rule for an exact selector, or null. */
function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped} \\{\\n([^}]*)\\}`).exec(css);
  return match ? match[1] : null;
}

/**
 * An active sidebar fill as the browser renders it: `color-mix(in oklab,
 * primary P%, var(--if-sunken))` keeps the alpha of a translucent sunken fill,
 * and is shown over the sidebar (`bg-sunken`), which is shown over the page,
 * which is shown over a white canvas.
 * @returns {string} hex
 */
function renderedNavFill({ primaryColor, backgroundColor, textColor }, primaryShare) {
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const page = flattenOver(parseColor(backgroundColor), white);
  const sunken = mixOklab(backgroundColor, textColor, 0.96);
  const sidebar = flattenOver(sunken, page);
  return toHex(flattenOver(mixOklab(primaryColor, sunken, primaryShare), sidebar));
}

describe('generateThemeCSS', () => {
  it('emits no variable for the stock theme, in any letter case', () => {
    assert.doesNotMatch(generateThemeCSS(stockTheme()), /--ih-|--if-/);
    const upper = {
      primaryColor: '#4F46E5',
      backgroundColor: '#F5F7F8',
      darkMode: { textColor: '#F5F5F5' }
    };
    assert.doesNotMatch(generateThemeCSS(upper), /--ih-|--if-/);
    assert.equal(generateThemeCSS({}), getDefaultThemeCSS());
    assert.equal(generateThemeCSS(null), getDefaultThemeCSS());
  });

  it('emits a custom primary, a derived hover and the ramp under html:root', () => {
    const css = generateThemeCSS({ ...stockTheme(), primaryColor: '#e30613' });
    const light = ruleBody(css, 'html:root');
    assert.ok(light, css);
    assert.match(light, /--ih-primary: #e30613;/);
    assert.match(
      light,
      /--ih-primary-dark: color-mix\(in oklab, var\(--ih-primary\) 90%, black\);/
    );
    assert.match(light, /--if-primary-50: color-mix\(in oklab, var\(--ih-primary\) 8%, white\);/);
    assert.match(light, /--if-primary-600: var\(--if-primary\);/);
    assert.match(light, /--if-primary-950: color-mix\(in oklab, var\(--ih-primary\) 47%, black\);/);
    assert.doesNotMatch(light, /--ih-bg|--ih-text/);
    // Dark inherits the light primary: nothing to emit for it.
    assert.equal(ruleBody(css, 'html[data-theme="dark"]'), null);
  });

  it('keeps a configured hover colour', () => {
    const css = generateThemeCSS({ primaryColor: '#e30613', primaryDark: '#a00010' });
    assert.match(ruleBody(css, 'html:root'), /--ih-primary-dark: #a00010;/);
  });

  it('emits dark values under html[data-theme="dark"] and resets light page colours there', () => {
    const css = generateThemeCSS({
      ...stockTheme(),
      backgroundColor: '#fafafa',
      darkMode: { ...STOCK_THEME_VALUES.dark, primaryColor: '#ff6b6b' }
    });
    assert.match(ruleBody(css, 'html:root'), /--ih-bg: #fafafa;/);
    const dark = ruleBody(css, 'html[data-theme="dark"]');
    assert.ok(dark, css);
    assert.match(dark, /--ih-primary: #ff6b6b;/);
    assert.match(dark, /--if-primary-400: color-mix\(in oklab, var\(--ih-primary\) 66%, white\);/);
    // The light page colour must not reach dark mode.
    assert.match(dark, /--ih-bg: initial;/);
    // The light rule comes first, so the dark rule wins on the same specificity.
    assert.ok(css.indexOf('html:root {') < css.indexOf('html[data-theme="dark"] {'));
  });

  it('emits cssVariables under the escape-hatch selectors, scoped to their mode', () => {
    const css = generateThemeCSS({
      cssVariables: { '--if-focus': '#1b7298', 'if-link': '#0052cc' },
      darkMode: { cssVariables: { 'if-focus': '#5ab9e2' } }
    });
    // Light values must not reach dark mode: the light rule excludes it.
    assert.equal(CSS_VARIABLE_SELECTORS.light, 'html:root:root:not([data-theme="dark"])');
    assert.match(
      ruleBody(css, CSS_VARIABLE_SELECTORS.light),
      /--if-focus: #1b7298;\n {2}--if-link: #0052cc;/
    );
    assert.match(ruleBody(css, CSS_VARIABLE_SELECTORS.dark), /--if-focus: #5ab9e2;/);
    assert.equal(ruleBody(css, 'html:root:root:root'), null);
  });

  it('derives the hover and the ramp when cssVariables set ih-primary', () => {
    const css = generateThemeCSS({ cssVariables: { 'ih-primary': '#e30613' } });
    const light = ruleBody(css, CSS_VARIABLE_SELECTORS.light);
    assert.match(light, /--ih-primary: #e30613;/);
    assert.match(
      light,
      /--ih-primary-dark: color-mix\(in oklab, var\(--ih-primary\) 90%, black\);/
    );
    assert.match(light, /--if-primary-100: color-mix\(in oklab, var\(--ih-primary\) 15%, white\);/);
  });

  it('skips theme colours that are not valid CSS colours', () => {
    const css = generateThemeCSS({
      primaryColor: 'e30613',
      textColor: 'red;} body{display:none',
      accentColor: 'oklch(62.8% 0.25 29.2)',
      darkMode: { backgroundColor: 'var(--evil)' }
    });
    assert.doesNotMatch(css, /--ih-primary|--if-primary-|--ih-text|--ih-bg|display/);
    // A valid value next to the invalid ones still applies.
    assert.match(ruleBody(css, 'html:root'), /--ih-accent: oklch\(62\.8% 0\.25 29\.2\);/);
  });

  it('keeps a color() value and skips a cssVariables colour override that is no colour', () => {
    const css = generateThemeCSS({
      primaryColor: 'color(display-p3 1 0 0)',
      cssVariables: { 'ih-primary': 'e30613', brand: 'e30613' }
    });
    const light = ruleBody(css, 'html:root');
    assert.match(light, /--ih-primary: color\(display-p3 1 0 0\);/);
    const variables = ruleBody(css, CSS_VARIABLE_SELECTORS.light);
    assert.doesNotMatch(variables, /--ih-primary/);
    // Variables that are not theme colours stay free-form.
    assert.match(variables, /--brand: e30613;/);
  });

  it('checks a cssVariables name as it is emitted, after sanitising', () => {
    // `ih-primary:` is emitted as `--ih-primary`, so it must be a colour too.
    for (const name of ['ih-primary:', 'ih-primary;', 'ih-primary ', ' --ih-primary']) {
      const css = generateThemeCSS({ cssVariables: { [name]: 'e30613' } });
      assert.doesNotMatch(css, /--ih-primary|--if-primary-/, JSON.stringify(name));
    }
    const valid = ruleBody(
      generateThemeCSS({ cssVariables: { 'ih-primary ': '#e30613' } }),
      CSS_VARIABLE_SELECTORS.light
    );
    assert.match(valid, /--ih-primary: #e30613;/);
    assert.match(valid, /--if-primary-50: /);
  });

  it('keeps a cssVariables colour override that references another variable', () => {
    const theme = {
      cssVariables: { brand: '#e30613', 'ih-primary': 'var(--brand)', 'ih-text': 'var(--x, red)' }
    };
    const variables = ruleBody(generateThemeCSS(theme), CSS_VARIABLE_SELECTORS.light);
    assert.match(variables, /--ih-primary: var\(--brand\);/);
    assert.match(variables, /--ih-text: var\(--x, red\);/);
    assert.match(variables, /--if-primary-50: /);
  });

  it('derives the fills of a customised surface and resets them in dark mode', () => {
    const css = generateThemeCSS({ surfaceColor: '#111827', textColor: '#ffffff' });
    const light = ruleBody(css, 'html:root');
    assert.match(
      light,
      /--ih-control: color-mix\(in oklab, var\(--if-surface\) 96%, var\(--if-fg\)\);/
    );
    assert.match(light, /--ih-border: color-mix/);
    assert.doesNotMatch(light, /--ih-sunken/);
    const dark = ruleBody(css, 'html[data-theme="dark"]');
    assert.match(dark, /--ih-control: initial;/);
    // A customised page colour derives the sidebar fills.
    assert.match(
      ruleBody(generateThemeCSS({ backgroundColor: '#000000' }), 'html:root'),
      /--ih-sunken: /
    );
  });

  it('sanitises cssVariables names and values', () => {
    const css = generateThemeCSS({
      cssVariables: {
        'bad name;}': 'blue; } <script>',
        ok: 'url(\\x)',
        comment: 'red /* } html { color: red */'
      }
    });
    // The value stays inside its declaration: no rule or comment can be opened or closed.
    assert.match(css, /--badname: blue {2}script;/);
    assert.match(css, /--ok: url\(x\);/);
    assert.match(css, /--comment: red {3}html {2}color: red;/);
    assert.doesNotMatch(css, /<|>|\\|\/\*|\*\//);
    assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  });
});

describe('generateThemeCSS: an imported iFinder theme (#4222)', () => {
  const imported = tokens => ({
    source: 'ifinder-file',
    importedAt: '2026-12-11T10:00:00Z',
    tokens
  });

  it('feeds the imported primary into --ih-primary, the ramp and dark mode', () => {
    const css = generateThemeCSS({
      ...stockTheme(),
      imported: imported({ '--if-primary': 'hsla(205, 100%, 30%, 1)' })
    });
    const light = ruleBody(css, 'html:root');
    assert.match(light, /--ih-primary: hsla\(205, 100%, 30%, 1\);/);
    assert.match(
      light,
      /--ih-primary-dark: color-mix\(in oklab, var\(--ih-primary\) 90%, black\);/
    );
    assert.match(light, /--if-primary-50: color-mix/);
    // html:root also matches dark mode, and dark inherits the light primary.
    assert.equal(ruleBody(css, 'html[data-theme="dark"]'), null);
  });

  it('keeps an explicit imported hover over the derived one', () => {
    const css = generateThemeCSS({
      imported: imported({ '--if-primary': '#0060a0', '--if-primary-hover': '#004a7c' })
    });
    assert.match(ruleBody(css, 'html:root'), /--ih-primary-dark: #004a7c;/);
  });

  it('writes page colours as theme colours, reset to the look in dark mode', () => {
    const css = generateThemeCSS({
      imported: imported({ '--if-bg': '#fafafa', '--if-fg': '#222222' })
    });
    assert.match(ruleBody(css, 'html:root'), /--ih-bg: #fafafa;/);
    assert.match(ruleBody(css, 'html:root'), /--ih-text: #222222;/);
    // The imported text colour also derives the muted text (no imported muted colour).
    assert.match(ruleBody(css, 'html:root'), /--ih-text-muted: (color-mix|var\(--if-fg\))/);
    const dark = ruleBody(css, 'html[data-theme="dark"]');
    assert.match(dark, /--ih-bg: initial;/);
    assert.match(dark, /--ih-text: initial;/);
  });

  it('writes other tokens in light mode only, and font and radius in every mode', () => {
    const css = generateThemeCSS({
      imported: imported({
        '--if-border': 'hsla(210, 7%, 89%, 1)',
        '--if-focus': 'hsl(198, 70%, 35%)',
        '--if-font-sans': 'Lato, sans-serif',
        '--if-radius-control': '4px'
      })
    });
    const lightOnly = ruleBody(css, IMPORTED_LIGHT_SELECTOR);
    assert.match(lightOnly, /--if-border: hsla\(210, 7%, 89%, 1\);/);
    assert.match(lightOnly, /--if-focus: hsl\(198, 70%, 35%\);/);
    assert.doesNotMatch(lightOnly, /font|radius/);
    const light = ruleBody(css, 'html:root');
    assert.match(light, /--if-font-sans: Lato, sans-serif;/);
    assert.match(light, /--if-radius-control: 4px;/);
    assert.equal(IMPORTED_LIGHT_SELECTOR, 'html:root:not(:where([data-theme="dark"]))');
  });

  it('lets a theme colour the admin changed win over the import', () => {
    const css = generateThemeCSS({
      primaryColor: '#e30613',
      textColor: '#000000',
      imported: imported({
        '--if-primary': '#0060a0',
        '--if-primary-hover': '#004a7c',
        '--if-primary-pressed': '#003a60',
        '--if-fg': '#222222',
        '--if-secondary': '#32808f'
      })
    });
    const light = ruleBody(css, 'html:root');
    assert.match(light, /--ih-primary: #e30613;/);
    assert.match(light, /--ih-text: #000000;/);
    assert.match(light, /--ih-accent: #32808f;/);
    assert.doesNotMatch(css, /#0060a0|#004a7c|#003a60|#222222/);
  });

  it('drops the whole imported primary family when the admin set a primary', () => {
    const css = generateThemeCSS({
      primaryColor: '#e30613',
      imported: imported({
        '--if-primary': '#0060a0',
        '--if-primary-fg': '#004a7c',
        '--if-primary-subtle': '#eef6fc',
        '--if-primary-subtle-strong': '#cce3f5',
        '--if-link': '#0052cc'
      })
    });
    assert.doesNotMatch(css, /#0060a0|#004a7c|#eef6fc|#cce3f5/);
    assert.match(ruleBody(css, IMPORTED_LIGHT_SELECTOR), /--if-link: #0052cc;/);
  });

  it('applies the contrast guard to stored tokens', () => {
    const css = generateThemeCSS({
      imported: imported({ '--if-primary': '#ffe066', '--if-link': '#0052cc' })
    });
    assert.doesNotMatch(css, /#ffe066/);
    assert.match(css, /--if-link: #0052cc;/);
  });

  it('applies the import without any switch (iHub 5.8)', () => {
    const theme = { imported: imported({ '--if-primary': '#0060a0', '--if-link': '#0052cc' }) };
    assert.match(generateThemeCSS(theme), /#0060a0/);
  });

  it('drops invalid stored tokens and keeps cssVariables on top', () => {
    const css = generateThemeCSS({
      cssVariables: { 'if-border': 'red' },
      imported: imported({ '--if-border': 'url(x)', '--if-link': '#0052cc', '--if-evil': 'red' })
    });
    assert.doesNotMatch(css, /url\(|--if-evil/);
    assert.match(ruleBody(css, IMPORTED_LIGHT_SELECTOR), /--if-link: #0052cc;/);
    assert.match(ruleBody(css, CSS_VARIABLE_SELECTORS.light), /--if-border: red;/);
  });
});

describe('generateThemeCSS: derived colours reach their contrast targets', () => {
  /**
   * The share in `color-mix(in oklab, var(<first>) P%, …)` of a declaration;
   * a bare `var(--if-fg)` is the text colour itself (`whenText`).
   */
  const percentOf = (rule, name, first, whenText) => {
    const match = new RegExp(
      `${name}: (?:var\\(--if-fg\\)|color-mix\\(in oklab, var\\(${first}\\) (\\d+)%, [^;]+\\));`
    ).exec(rule);
    assert.ok(match, `${name} in ${rule}`);
    return match[1] === undefined ? whenText : Number(match[1]);
  };

  for (const [label, theme] of [
    ['a white surface', { surfaceColor: '#fffffe' }],
    ['a dark surface with white text', { surfaceColor: '#111827', textColor: '#ffffff' }],
    ['a mid grey surface', { surfaceColor: '#808080' }],
    ['a mid grey surface with white text', { surfaceColor: '#808080', textColor: '#ffffff' }]
  ]) {
    it(`gives the control border 3:1 on ${label}`, () => {
      const light = ruleBody(generateThemeCSS(theme, { look: 'classic' }), 'html:root');
      const percent = percentOf(light, '--ih-border-control', '--if-surface', 0);
      const { surfaceColor, textColor } = getEffectiveThemeColors(theme).light;
      const border = toHex(mixOklab(surfaceColor, textColor, percent / 100));
      const control = toHex(mixOklab(surfaceColor, textColor, 0.96));
      assert.ok(contrastRatio(border, surfaceColor) >= 3, `${border} on ${surfaceColor}`);
      assert.ok(contrastRatio(border, control) >= 3, `${border} on ${control}`);
      assert.ok(percent <= 75);
    });
  }

  it('sizes the control border for the look it is served for', () => {
    const theme = { surfaceColor: '#a0a4a8' };
    for (const look of ['classic', 'intrafind']) {
      const light = ruleBody(generateThemeCSS(theme, { look }), 'html:root');
      const percent = percentOf(light, '--ih-border-control', '--if-surface', 0);
      const { surfaceColor, textColor } = getEffectiveThemeColors(theme, look).light;
      const border = toHex(mixOklab(surfaceColor, textColor, percent / 100));
      assert.ok(contrastRatio(border, surfaceColor) >= 3, `${look}: ${border}`);
      assert.equal(percent, controlBorderSurfacePercent(surfaceColor, textColor), look);
    }
  });

  it('keeps the Classic CSS sized for Classic alone, and defaults to the IntraFind look', () => {
    // IntraFind's lighter stock text needs larger shares; Classic must not get them.
    const theme = { surfaceColor: '#a0a4a8' };
    const classic = generateThemeCSS(theme, { look: 'classic' });
    const intrafind = generateThemeCSS(theme, { look: 'intrafind' });
    assert.notEqual(classic, intrafind);
    // No look or an unknown one means the default look, IntraFind.
    assert.equal(generateThemeCSS(theme), intrafind);
    assert.equal(generateThemeCSS(theme, { look: 'unknown' }), intrafind);
    const light = ruleBody(classic, 'html:root');
    const colors = getEffectiveThemeColors(theme, 'classic').light;
    const muted = toHex(
      mixOklab(
        colors.textColor,
        colors.surfaceColor,
        percentOf(light, '--ih-text-muted', '--if-fg', 100) / 100
      )
    );
    // The Style Editor preview shows exactly the colour the page gets.
    assert.equal(colors.textMutedColor, muted);
  });

  it('uses the text colour when no mix reaches 3:1', () => {
    // Text and surface too close: only the text colour itself is left.
    const light = ruleBody(
      generateThemeCSS({ surfaceColor: '#777777', textColor: '#222222' }),
      'html:root'
    );
    assert.ok(/--ih-border-control: (var\(--if-fg\)|color-mix)/.test(light));
  });

  it('derives muted text from a customised text colour and keeps 4.5:1', () => {
    const theme = { textColor: '#003557' };
    const css = generateThemeCSS(theme, { look: 'classic' });
    const light = ruleBody(css, 'html:root');
    const percent = percentOf(light, '--ih-text-muted', '--if-fg', 100);
    assert.ok(percent >= 60 && percent <= 100);
    const muted = toHex(mixOklab('#003557', '#ffffff', percent / 100));
    assert.ok(contrastRatio(muted, '#ffffff') >= 4.5);
    assert.ok(contrastRatio(muted, '#f9fafb') >= 4.5);
    // Not Classic grey, and not in dark mode.
    assert.match(ruleBody(css, 'html[data-theme="dark"]'), /--ih-text-muted: initial;/);
    assert.equal(getEffectiveThemeColors(theme).light.textMutedColor, muted);
  });

  it('derives muted text on a dark surface too', () => {
    const theme = { darkMode: { textColor: '#fde68a', surfaceColor: '#1f2937' } };
    const dark = ruleBody(generateThemeCSS(theme, { look: 'classic' }), 'html[data-theme="dark"]');
    const percent = percentOf(dark, '--ih-text-muted', '--if-fg', 100);
    const { textColor, surfaceColor, backgroundColor } = getEffectiveThemeColors(theme).dark;
    const muted = toHex(mixOklab(textColor, surfaceColor, percent / 100));
    assert.ok(contrastRatio(muted, surfaceColor) >= 4.5);
    assert.ok(contrastRatio(muted, backgroundColor) >= 4.5);
  });

  it('derives muted text from a customised surface alone, and resets it in dark mode', () => {
    const theme = { surfaceColor: '#cccccc' };
    const css = generateThemeCSS(theme, { look: 'classic' });
    const percent = percentOf(ruleBody(css, 'html:root'), '--ih-text-muted', '--if-fg', 100);
    const { textColor, surfaceColor, backgroundColor } = getEffectiveThemeColors(theme).light;
    const muted = toHex(mixOklab(textColor, surfaceColor, percent / 100));
    assert.ok(contrastRatio(muted, surfaceColor) >= 4.5, `${muted} on ${surfaceColor}`);
    assert.ok(contrastRatio(muted, backgroundColor) >= 4.5);
    // The preview (Classic) shows exactly what /api/theme.css serves.
    assert.equal(getEffectiveThemeColors(theme).light.textMutedColor, muted);
    assert.match(ruleBody(css, 'html[data-theme="dark"]'), /--ih-text-muted: initial;/);
  });

  it('sizes the muted text of a translucent text colour by what the screen shows', () => {
    const theme = { textColor: 'rgba(0 0 0 / .6)' };
    const percent = percentOf(
      ruleBody(generateThemeCSS(theme), 'html:root'),
      '--ih-text-muted',
      '--if-fg',
      100
    );
    // color-mix() keeps alpha (premultiplied); the text shows over white.
    const muted = mixOklab('rgba(0 0 0 / .6)', '#ffffff', percent / 100);
    assert.ok(muted.a < 1);
    assert.ok(contrastRatio(muted, '#ffffff') >= 4.5, `${toHex(muted)} on white`);
  });

  it('derives muted text and the control border from oklch() and lab() colours', () => {
    const theme = { textColor: 'oklch(30% 0.1 250)', surfaceColor: 'lab(97% 1 3)' };
    const light = ruleBody(generateThemeCSS(theme, { look: 'classic' }), 'html:root');
    const percent = percentOf(light, '--ih-text-muted', '--if-fg', 100);
    const { textColor, surfaceColor } = getEffectiveThemeColors(theme).light;
    const muted = toHex(mixOklab(textColor, surfaceColor, percent / 100));
    assert.ok(contrastRatio(muted, surfaceColor) >= 4.5, `${muted} on ${surfaceColor}`);
    const border = percentOf(light, '--ih-border-control', '--if-surface', 0);
    assert.ok(border < 75, 'the border is sized for 3:1, not the unchecked start value');
  });

  describe('the active sidebar row on a customised page colour', () => {
    // The CSS and the colours the test measures belong to one look: the default.
    const look = DEFAULT_LOOK;

    /** Fill and text of the active row as the screen shows them, from the dark rule. */
    const activeRow = theme => {
      const dark = ruleBody(generateThemeCSS(theme, { look }), 'html[data-theme="dark"]');
      const fillMatch =
        /--ih-nav-active: color-mix\(in oklab, var\(--if-primary\) (\d+)%, var\(--if-sunken\)\);/.exec(
          dark
        );
      assert.ok(fillMatch, dark);
      const textMatch = /--ih-nav-active-text: ([^;]+);/.exec(dark);
      assert.ok(textMatch, dark);
      const colors = getEffectiveThemeColors(theme, look).dark;
      const { textColor } = colors;
      const fill = renderedNavFill(colors, Number(fillMatch[1]) / 100);
      const text =
        { 'var(--if-fg)': textColor, 'var(--if-gray-900)': '#101828' }[textMatch[1]] ??
        textMatch[1];
      return { fill, text, declaration: textMatch[1] };
    };

    it('pairs dark text with a white dark-mode page and the Classic light text', () => {
      const { fill, text, declaration } = activeRow({ darkMode: { backgroundColor: '#ffffff' } });
      assert.notEqual(declaration, 'var(--if-fg)');
      assert.ok(contrastRatio(text, fill) >= 4.5, `${text} on ${fill}`);
    });

    it('keeps the text colour when it reaches 4.5:1 on the fill', () => {
      const theme = { darkMode: { backgroundColor: '#ffffff', textColor: '#1f2937' } };
      const { fill, text, declaration } = activeRow(theme);
      assert.equal(declaration, 'var(--if-fg)');
      assert.ok(contrastRatio(text, fill) >= 4.5, `${text} on ${fill}`);
    });

    it('reaches 4.5:1 on a dark page and with an oklch() page colour', () => {
      for (const backgroundColor of ['#000000', '#3b3b3b', 'oklch(95% 0.02 90)', '#e30613']) {
        const { fill, text } = activeRow({ darkMode: { backgroundColor } });
        assert.ok(contrastRatio(text, fill) >= 4.5, `${backgroundColor}: ${text} on ${fill}`);
      }
    });

    it('resets the pair in dark mode when only the light page colour changes', () => {
      const css = generateThemeCSS({ backgroundColor: '#fafaf0' }, { look });
      assert.match(ruleBody(css, 'html:root'), /--ih-nav-active: color-mix/);
      const dark = ruleBody(css, 'html[data-theme="dark"]');
      assert.match(dark, /--ih-nav-active: initial;/);
      assert.match(dark, /--ih-nav-active-text: initial;/);
      assert.match(dark, /--ih-nav-active-strong: initial;/);
      assert.match(dark, /--ih-nav-active-primary: initial;/);
    });

    /**
     * The primary-coloured text of the active items as the screen shows it,
     * each with its own fill: the row text (NavItem label and icon, rail) on
     * `--ih-nav-active`, the badge text on `--ih-nav-active-strong`.
     * @returns {{pairs: Array<{name: string, text: string, fill: string, declaration: string}>}}
     */
    const activePrimary = (theme, mode = 'dark') => {
      const selector = mode === 'dark' ? 'html[data-theme="dark"]' : 'html:root';
      const rule = ruleBody(generateThemeCSS(theme, { look }), selector);
      const fillPercent = name => {
        const match = new RegExp(
          `${name}: color-mix\\(in oklab, var\\(--if-primary\\) (\\d+)%, var\\(--if-sunken\\)\\);`
        ).exec(rule);
        assert.ok(match, `${name} in ${rule}`);
        return Number(match[1]) / 100;
      };
      const colors = getEffectiveThemeColors(theme, look)[mode];
      const textOf = name => {
        const match = new RegExp(`${name}: ([^;]+);`).exec(rule);
        assert.ok(match, `${name} in ${rule}`);
        const declaration = match[1];
        const mix = /^color-mix\(in oklab, var\(--if-primary\) (\d+)%, (#[0-9a-f]{6})\)$/.exec(
          declaration
        );
        if (declaration === 'var(--if-primary)') return { text: colors.primaryColor, declaration };
        if (mix) {
          return {
            text: toHex(mixOklab(colors.primaryColor, mix[2], Number(mix[1]) / 100)),
            declaration
          };
        }
        return { text: declaration, declaration };
      };
      const pairs = [
        { name: 'row', fill: '--ih-nav-active', text: '--ih-nav-active-primary' },
        { name: 'badge', fill: '--ih-nav-active-strong', text: '--ih-nav-active-primary-badge' }
      ].map(({ name, fill, text }) => ({
        name,
        fill: renderedNavFill(colors, fillPercent(fill)),
        ...textOf(text)
      }));
      return { pairs };
    };

    /** Asserts that every text reaches 4.5:1 on its own fill. */
    const assertReadable = (pairs, label = '') => {
      for (const { name, text, fill } of pairs) {
        assert.ok(contrastRatio(text, fill) >= 4.5, `${label} ${name}: ${text} on ${fill}`);
      }
    };

    it('pairs the primary-coloured text with the row and badge fills on a white dark-mode page', () => {
      assertReadable(activePrimary({ darkMode: { backgroundColor: '#ffffff' } }).pairs);
    });

    it('darkens a light primary until it reaches 4.5:1 on a light page', () => {
      const theme = { primaryColor: '#ffd400', darkMode: { backgroundColor: '#f5f5f5' } };
      const { pairs } = activePrimary(theme);
      for (const { declaration } of pairs) {
        assert.match(
          declaration,
          /^(color-mix\(in oklab, var\(--if-primary\) \d+%, #000000\)|#000000)$/
        );
      }
      assertReadable(pairs);
    });

    it('lightens the primary on a dark page and works with oklch() colours', () => {
      for (const theme of [
        { darkMode: { backgroundColor: '#000000' } },
        { primaryColor: '#003557', darkMode: { backgroundColor: '#111111' } },
        { primaryColor: 'oklch(55% 0.2 30)', darkMode: { backgroundColor: 'oklch(97% 0.01 90)' } }
      ]) {
        assertReadable(activePrimary(theme).pairs, JSON.stringify(theme));
      }
    });

    it('derives the pair in light mode too', () => {
      assertReadable(activePrimary({ backgroundColor: '#1a1a1a' }, 'light').pairs);
    });

    it('picks the row and badge text each for its own fill', () => {
      // White on the row passes, black on the badge passes; no one colour does both.
      const theme = { primaryColor: '#ffffff', textColor: '#ffffff', backgroundColor: '#585858' };
      const { pairs } = activePrimary(theme, 'light');
      assertReadable(pairs);
      assert.notEqual(pairs[0].declaration, pairs[1].declaration);
    });

    it('keeps the labels readable on a translucent page colour, as the browser composes it', () => {
      const theme = {
        backgroundColor: 'rgba(160 160 160 / 0.5)',
        textColor: '#000000',
        primaryColor: '#606060',
        primaryDark: '#303030'
      };
      assertReadable(activePrimary(theme, 'light').pairs, 'translucent page');
      const rule = ruleBody(generateThemeCSS(theme, { look }), 'html:root');
      const text = /--ih-nav-active-text: ([^;]+);/.exec(rule)[1];
      const colors = getEffectiveThemeColors(theme, look).light;
      const rowText = text === 'var(--if-fg)' ? colors.textColor : text;
      const fill = renderedNavFill(colors, 0.12);
      assert.ok(contrastRatio(rowText, fill) >= 4.5, `${rowText} on ${fill}`);
    });

    it('falls back to black row text when neither gray-900 nor white reaches 4.5:1', () => {
      const theme = { primaryColor: '#ffffff', textColor: '#ffffff', backgroundColor: '#606060' };
      const rule = ruleBody(generateThemeCSS(theme, { look }), 'html:root');
      assert.match(rule, /--ih-nav-active-text: #000000;/);
      const fill = renderedNavFill(getEffectiveThemeColors(theme, look).light, 0.12);
      assert.ok(contrastRatio('#000000', fill) >= 4.5, `black on ${fill}`);
      assert.ok(contrastRatio('#ffffff', fill) < 4.5);
      assert.ok(contrastRatio('#101828', fill) < 4.5);
    });

    it('resets the badge text in dark mode when only the light page colour changes', () => {
      const dark = ruleBody(
        generateThemeCSS({ backgroundColor: '#fafaf0' }, { look }),
        'html[data-theme="dark"]'
      );
      assert.match(dark, /--ih-nav-active-primary-badge: initial;/);
    });
  });

  it('resets the light muted text in dark mode when the dark derivation cannot be measured', () => {
    // A color() surface validates, but the estimator cannot read it: dark mode
    // declares no muted text of its own, so the light one must not leak in.
    const css = generateThemeCSS({
      textColor: '#003557',
      darkMode: { surfaceColor: 'color(srgb .1 .1 .1)' }
    });
    assert.match(ruleBody(css, 'html:root'), /--ih-text-muted: color-mix/);
    assert.match(ruleBody(css, 'html[data-theme="dark"]'), /--ih-text-muted: initial;/);
  });

  it('keeps a successful dark muted derivation and an own dark muted colour', () => {
    const derived = ruleBody(
      generateThemeCSS({ textColor: '#003557', darkMode: { surfaceColor: '#1f2937' } }),
      'html[data-theme="dark"]'
    );
    assert.match(derived, /--ih-text-muted: color-mix/);
    const own = ruleBody(
      generateThemeCSS({ textColor: '#003557', darkMode: { textMutedColor: '#aabbcc' } }),
      'html[data-theme="dark"]'
    );
    assert.match(own, /--ih-text-muted: #aabbcc;/);
  });

  it('keeps an own muted colour and derives nothing on a stock theme', () => {
    const own = ruleBody(
      generateThemeCSS({ textColor: '#003557', textMutedColor: '#445566' }),
      'html:root'
    );
    assert.match(own, /--ih-text-muted: #445566;/);
    assert.doesNotMatch(generateThemeCSS(stockTheme()), /--ih-|--if-/);
  });
});

describe('GET /api/theme.css', () => {
  const originalGetUI = configCache.getUI;
  afterEach(() => {
    configCache.getUI = originalGetUI;
  });

  function appWith(uiData) {
    configCache.getUI = () => ({ data: uiData });
    const app = express();
    registerThemeRoutes(app);
    return app;
  }

  it('serves CSS without custom CSS and with an ETag', async () => {
    const app = appWith({
      theme: { primaryColor: '#e30613' },
      customStyles: { css: '.x { color: red }' }
    });
    const res = await request(app).get('/api/theme.css');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/css/);
    assert.match(res.text, /--ih-primary: #e30613;/);
    // Custom CSS goes to the page as its own <style>, not through theme.css.
    assert.doesNotMatch(res.text, /\.x \{/);
    assert.ok(res.headers.etag);

    const cached = await request(app).get('/api/theme.css').set('If-None-Match', res.headers.etag);
    assert.equal(cached.status, 304);

    // The ETag follows the served CSS: a config change that changes nothing
    // on the page (a stock value written out) keeps it.
    const same = await request(
      appWith({ theme: { primaryColor: '#e30613', textColor: '#1a1a2e' } })
    ).get('/api/theme.css');
    assert.equal(same.headers.etag, res.headers.etag);
  });

  it('serves an imported theme', async () => {
    const theme = {
      imported: { source: 'ifinder-file', tokens: { '--if-primary': '#0060a0' } }
    };
    const res = await request(appWith({ theme })).get('/api/theme.css');
    assert.match(res.text, /--ih-primary: #0060a0;/);
  });

  it('serves only a comment for the stock theme', async () => {
    const res = await request(appWith({ theme: stockTheme() })).get('/api/theme.css');
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.text, /--ih-/);
  });

  it('sizes the CSS for the look the page shows, and the ETag follows it', async () => {
    const theme = { surfaceColor: '#a0a4a8' };
    // No theme.look: the page shows the default look, IntraFind.
    const standard = await request(appWith({ theme })).get('/api/theme.css');
    assert.equal(standard.text, generateThemeCSS(theme, { look: 'intrafind' }));
    const intrafind = await request(appWith({ theme: { ...theme, look: 'intrafind' } })).get(
      '/api/theme.css'
    );
    assert.equal(intrafind.text, standard.text);
    assert.equal(intrafind.headers.etag, standard.headers.etag);
    // theme.look 'classic': the page shows Classic, so the CSS is sized for it.
    const classic = await request(appWith({ theme: { ...theme, look: 'classic' } })).get(
      '/api/theme.css'
    );
    assert.equal(classic.text, generateThemeCSS(theme, { look: 'classic' }));
    assert.notEqual(classic.text, standard.text);
    assert.notEqual(classic.headers.etag, standard.headers.etag);
  });
});

describe('GET /api/theme.css?scope=element', () => {
  afterEach(() => {
    configCache.getUI = originalGetUI;
  });
  const originalGetUI = configCache.getUI;

  it('sets the variables on <ihub-app>, where the token defaults of a host page are', async () => {
    configCache.getUI = () => ({
      data: { theme: { primaryColor: '#e30613', cssVariables: { '--if-radius': '2px' } } }
    });
    const app = express();
    registerThemeRoutes(app);

    const page = await request(app).get('/api/theme.css');
    const element = await request(app).get('/api/theme.css?scope=element');

    assert.match(ruleBody(page.text, 'html:root'), /--if-primary-50:/);
    assert.doesNotMatch(page.text, /ihub-app/);
    assert.equal(ruleBody(element.text, 'html:root ihub-app'), ruleBody(page.text, 'html:root'));
    assert.equal(
      ruleBody(element.text, `${CSS_VARIABLE_SELECTORS.light} ihub-app`),
      ruleBody(page.text, CSS_VARIABLE_SELECTORS.light)
    );
    assert.notEqual(element.headers.etag, page.headers.etag);
  });
});
