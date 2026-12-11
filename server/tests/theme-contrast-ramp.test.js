// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The shared theme helpers: colour parsing and WCAG contrast
 * (shared/theme/contrast.js), the derived primary ramp
 * (shared/theme/primaryRamp.js), the stock-value rule
 * (shared/theme/themeDefaults.js) and the Style Editor's checks
 * (shared/theme/themeContrast.js).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseColor,
  relativeLuminance,
  contrastRatio,
  mixOklab,
  toHex
} from '../../shared/theme/contrast.js';
import {
  PRIMARY_RAMP_STEPS,
  buildPrimaryRamp,
  derivedHoverExpression
} from '../../shared/theme/primaryRamp.js';
import { isCustomisedThemeValue, normalizeThemeValue } from '../../shared/theme/themeDefaults.js';
import {
  getThemeContrastChecks,
  estimateRampStep,
  formatContrastRatio
} from '../../shared/theme/themeContrast.js';

const near = (actual, expected, tolerance = 0.02) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≉ ${expected}`);

/** Distance between two colours in sRGB units. */
const distance = (a, b) => {
  const x = parseColor(a);
  const y = parseColor(b);
  return Math.hypot(x.r - y.r, x.g - y.g, x.b - y.b);
};

describe('parseColor', () => {
  it('parses hex, rgb() and hsl() forms', () => {
    assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
    assert.deepEqual(parseColor('#4F46E5'), { r: 79, g: 70, b: 229, a: 1 });
    assert.deepEqual(parseColor('#00000080'), { r: 0, g: 0, b: 0, a: 128 / 255 });
    assert.deepEqual(parseColor('rgb(79, 70, 229)'), { r: 79, g: 70, b: 229, a: 1 });
    assert.deepEqual(parseColor('rgba(0 0 0 / 50%)'), { r: 0, g: 0, b: 0, a: 0.5 });
    const hsl = parseColor('hsl(0, 100%, 50%)');
    assert.deepEqual([hsl.r, hsl.g, hsl.b].map(Math.round), [255, 0, 0]);
    const hsla = parseColor('hsla(120deg 100% 25% / .5)');
    assert.deepEqual([hsla.r, hsla.g, hsla.b].map(Math.round), [0, 128, 0]);
    assert.equal(hsla.a, 0.5);
  });

  it('parses the CSS named colours', () => {
    assert.deepEqual(parseColor('White'), { r: 255, g: 255, b: 255, a: 1 });
    assert.deepEqual(parseColor('rebeccapurple'), { r: 102, g: 51, b: 153, a: 1 });
    assert.deepEqual(parseColor('transparent'), { r: 0, g: 0, b: 0, a: 0 });
  });

  it('converts hue units to degrees', () => {
    const turn = parseColor('hsl(0.75turn 100% 50%)');
    assert.deepEqual([turn.r, turn.g, turn.b].map(Math.round), [128, 0, 255]);
    const rad = parseColor(`hsl(${Math.PI}rad 100% 50%)`);
    assert.deepEqual([rad.r, rad.g, rad.b].map(Math.round), [0, 255, 255]);
    const grad = parseColor('hsl(200grad 100% 50%)');
    assert.deepEqual([grad.r, grad.g, grad.b].map(Math.round), [0, 255, 255]);
  });

  it('parses oklch(), oklab(), lab(), lch() and hwb() (CSS Color 4)', () => {
    // sRGB red in each notation.
    for (const red of [
      'oklch(62.8% 0.2577 29.23)',
      'oklch(0.628 0.2577 29.23deg)',
      'oklab(0.628 0.2249 0.1258)',
      'oklab(62.8% 56.2% 31.4%)',
      'lab(54.29% 80.82 69.91)',
      'lch(54.29% 106.84 40.85)',
      'lch(54.29 71.2% 0.11347turn)',
      'hwb(0 0% 0%)',
      'hwb(0grad 0 0)'
    ]) {
      assert.ok(
        distance(toHex(parseColor(red)), '#ff0000') < 3,
        `${red} → ${toHex(parseColor(red))}`
      );
    }
    // The D65 Lab values of red read as D50 (CSS lab()) give a near red.
    assert.ok(distance(toHex(parseColor('lab(53.24% 80.09 67.2)')), '#ff0000') < 10);
    assert.equal(toHex(parseColor('hwb(120 0% 0%)')), '#00ff00');
    assert.equal(toHex(parseColor(`hwb(${Math.PI}rad 0% 0%)`)), '#00ffff');
    // Whiteness + blackness ≥ 100 %: a grey.
    assert.equal(toHex(parseColor('hwb(200 60% 60%)')), '#808080');
    // Above 100 %, the ratio still counts (CSS normalises w / (w + b)): 1:2 is a third.
    assert.equal(toHex(parseColor('hwb(0 100% 200%)')), '#555555');
    assert.equal(toHex(parseColor('hwb(0 300% 100%)')), '#bfbfbf');
    // A negative value counts as 0; in-range values are unchanged.
    assert.equal(toHex(parseColor('hwb(0 -20% 0%)')), '#ff0000');
    assert.equal(toHex(parseColor('hwb(0 20% 30%)')), '#b33333');
    assert.equal(toHex(parseColor('lab(100% 0 0)')), '#ffffff');
    assert.equal(toHex(parseColor('oklch(0% 0 0)')), '#000000');
    // `none` is 0; an achromatic oklch() has no hue.
    assert.equal(toHex(parseColor('oklch(100% 0 none)')), '#ffffff');
    assert.equal(toHex(parseColor('lch(none none none)')), '#000000');
    // The Classic gray-900 token.
    assert.ok(distance(toHex(parseColor('oklch(21% 0.034 264.665)')), '#101828') < 3);
  });

  it('reads the alpha of the CSS Color 4 functions', () => {
    assert.equal(parseColor('oklch(62.8% 0.2577 29.23 / 0.5)').a, 0.5);
    assert.equal(parseColor('lab(50% 20 30 / 25%)').a, 0.25);
    assert.equal(parseColor('hwb(120 10% 20% / none)').a, 0);
    assert.equal(parseColor('lch(50% 30 120 / 2)').a, 1);
  });

  it('clips colours outside sRGB to the gamut', () => {
    // A display-p3 green far outside sRGB: every channel stays in 0–255.
    const green = parseColor('oklch(87% 0.37 142)');
    for (const channel of [green.r, green.g, green.b]) assert.ok(channel >= 0 && channel <= 255);
    assert.equal(toHex(green), '#00ff00');
  });

  it('returns null for what it does not understand', () => {
    for (const value of [
      'color(display-p3 1 0 0)',
      'color-mix(in oklab, red, blue)',
      'oklch(50%, 0.1, 20)',
      'oklch(50% 0.1)',
      'lch(50% 30 20%)',
      'hwb(10% 0 0)',
      'lab(50 1 2 3)',
      // A decimal point needs a digit after it: CSS reads `100.` as `100` and `.`.
      'lab(100. 0 0)',
      'rgb(100. 0 0)',
      'hsl(10. 50% 50%)',
      'currentcolor',
      '#12',
      'rgb(1,2)',
      '',
      null,
      42
    ]) {
      assert.equal(parseColor(value), null, String(value));
    }
  });
});

describe('contrast', () => {
  it('computes WCAG luminance and ratios', () => {
    near(relativeLuminance('#ffffff'), 1, 1e-9);
    near(relativeLuminance('#000000'), 0, 1e-9);
    near(contrastRatio('#000', '#fff'), 21, 1e-9);
    near(contrastRatio('#ffffff', '#4f46e5'), 6.29);
    near(contrastRatio('#ffffff', '#e30613'), 4.88);
    near(contrastRatio('#777777', '#ffffff'), 4.48);
    assert.equal(contrastRatio('nope', '#fff'), null);
  });

  it('composites a translucent text colour over the background', () => {
    near(contrastRatio('rgba(0, 0, 0, 0)', '#ffffff'), 1, 1e-9);
  });

  it('mixes in OKLab like color-mix()', () => {
    assert.equal(toHex(mixOklab('#4f46e5', '#ffffff', 1)), '#4f46e5');
    assert.equal(toHex(mixOklab('#4f46e5', '#ffffff', 0)), '#ffffff');
    // Close to the Classic hover indigo-700 #4338ca.
    assert.ok(distance(toHex(mixOklab('#4f46e5', '#000', 0.9)), '#4338ca') < 8);
  });
});

describe('primaryRamp', () => {
  it('lists every step and builds declarations for a source variable', () => {
    assert.deepEqual(PRIMARY_RAMP_STEPS, [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]);
    const ramp = buildPrimaryRamp('ih-host-primary');
    assert.deepEqual(
      Object.keys(ramp),
      PRIMARY_RAMP_STEPS.map(step => `--if-primary-${step}`)
    );
    assert.equal(
      ramp['--if-primary-100'],
      'color-mix(in oklab, var(--ih-host-primary) 15%, white)'
    );
    assert.equal(ramp['--if-primary-600'], 'var(--if-primary)');
    assert.equal(ramp['--if-primary-700'], 'var(--if-primary-hover)');
    assert.equal(
      ramp['--if-primary-900'],
      'color-mix(in oklab, var(--ih-host-primary) 67%, black)'
    );
    assert.equal(derivedHoverExpression(), 'color-mix(in oklab, var(--ih-primary) 90%, black)');
  });

  it('gives back the Classic indigo ramp from #4f46e5', () => {
    const classic = {
      50: '#eef2ff',
      100: '#e0e7ff',
      200: '#c7d2fe',
      300: '#a5b4fc',
      400: '#818cf8',
      500: '#6366f1',
      800: '#3730a3',
      900: '#312e81'
    };
    for (const [step, hex] of Object.entries(classic)) {
      const estimate = estimateRampStep('#4f46e5', Number(step));
      assert.ok(distance(estimate, hex) < 14, `${step}: ${estimate} vs ${hex}`);
    }
  });
});

describe('themeDefaults', () => {
  it('treats stock values as not customised', () => {
    assert.equal(normalizeThemeValue(' #ABC '), '#aabbcc');
    assert.equal(isCustomisedThemeValue('light', 'primaryColor', '#4F46E5'), false);
    assert.equal(isCustomisedThemeValue('light', 'primaryColor', ''), false);
    assert.equal(isCustomisedThemeValue('light', 'primaryColor', undefined), false);
    assert.equal(isCustomisedThemeValue('light', 'primaryColor', '#e30613'), true);
    assert.equal(isCustomisedThemeValue('dark', 'backgroundColor', '#1a1a2e'), false);
    assert.equal(isCustomisedThemeValue('dark', 'backgroundColor', '#f5f7f8'), true);
  });
});

describe('getThemeContrastChecks', () => {
  it('passes everywhere for the Classic theme', () => {
    const checks = getThemeContrastChecks({ primaryColor: '#4f46e5', backgroundColor: '#f5f7f8' });
    assert.equal(checks.length, 6);
    assert.ok(
      checks.every(check => check.passes),
      JSON.stringify(checks)
    );
    const lightFill = checks.find(c => c.mode === 'light' && c.id === 'onPrimary');
    assert.equal(lightFill.background, '#4f46e5');
  });

  it('warns for a light primary that white text cannot sit on', () => {
    const checks = getThemeContrastChecks({ primaryColor: '#ffd400' });
    const failing = checks.filter(check => !check.passes).map(c => `${c.mode}:${c.id}`);
    assert.ok(failing.includes('light:onPrimary'));
    assert.ok(failing.includes('light:primaryOnBackground'));
    assert.ok(failing.includes('dark:onPrimary'));
  });

  it('warns for a dark primary whose derived text is too dark on the dark page', () => {
    const checks = getThemeContrastChecks({ primaryColor: '#003557' });
    const darkText = checks.find(c => c.mode === 'dark' && c.id === 'primaryOnBackground');
    assert.equal(darkText.passes, false);
    // An explicit lighter dark-mode primary fixes it.
    const fixed = getThemeContrastChecks({
      primaryColor: '#003557',
      darkMode: { primaryColor: '#4a9fd8' }
    }).find(c => c.mode === 'dark' && c.id === 'primaryOnBackground');
    assert.equal(fixed.passes, true);
  });

  it('checks white text on what a translucent primary shows over the page', () => {
    const checks = getThemeContrastChecks({ primaryColor: 'rgba(0 0 0 / 0)' });
    const lightFill = checks.find(c => c.mode === 'light' && c.id === 'onPrimary');
    assert.equal(lightFill.background, '#ffffff');
    assert.equal(lightFill.passes, false);
  });

  it('checks a named primary colour', () => {
    const checks = getThemeContrastChecks({ primaryColor: 'white' });
    const lightFill = checks.find(c => c.mode === 'light' && c.id === 'onPrimary');
    assert.equal(lightFill.passes, false);
  });

  it('warns for text that does not stand out from the surface colour', () => {
    const checks = getThemeContrastChecks({ surfaceColor: '#111827' });
    const light = checks.find(c => c.mode === 'light' && c.id === 'textOnSurface');
    assert.equal(light.passes, false);
    const fixed = getThemeContrastChecks({ surfaceColor: '#111827', textColor: '#ffffff' }).find(
      c => c.mode === 'light' && c.id === 'textOnSurface'
    );
    assert.equal(fixed.passes, true);
    // Dark mode keeps the Classic dark surface and text.
    assert.equal(checks.find(c => c.mode === 'dark' && c.id === 'textOnSurface').passes, true);
  });

  it('measures oklch(), lab() and hwb() colours', () => {
    const checks = getThemeContrastChecks({
      primaryColor: 'oklch(51.1% 0.262 276.97)',
      surfaceColor: 'lab(100% 0 0)',
      textColor: 'hwb(0 0% 100%)',
      darkMode: { backgroundColor: 'lch(15% 5 260)' }
    });
    assert.ok(
      checks.every(check => typeof check.ratio === 'number' && check.passes !== null),
      JSON.stringify(checks)
    );
    const surface = checks.find(c => c.mode === 'light' && c.id === 'textOnSurface');
    near(surface.ratio, 21, 0.01);
  });

  it('reports pairs it cannot parse as not checked', () => {
    const checks = getThemeContrastChecks({ surfaceColor: 'color(srgb 1 1 1)' });
    assert.equal(checks.length, 6);
    const surface = checks.find(c => c.mode === 'light' && c.id === 'textOnSurface');
    assert.equal(surface.ratio, null);
    assert.equal(surface.passes, null);
    // The other pairs are still measured.
    assert.ok(checks.filter(c => c.passes === null).length === 1);
  });

  it('marks a ratio as not checked for a colour format it cannot read', () => {
    const checks = getThemeContrastChecks({ surfaceColor: 'color(srgb 1 1 1)' });
    const surface = checks.find(c => c.mode === 'light' && c.id === 'textOnSurface');
    assert.equal(surface.unchecked, 'format');
  });

  it('checks a cssVariables override of a theme colour in its own mode', () => {
    const checks = getThemeContrastChecks({ cssVariables: { 'ih-primary': '#ffffff' } });
    const light = checks.find(c => c.mode === 'light' && c.id === 'onPrimary');
    assert.equal(light.background, '#ffffff');
    assert.equal(light.passes, false);
    // The light override rule does not apply in dark mode.
    const dark = checks.find(c => c.mode === 'dark' && c.id === 'onPrimary');
    assert.equal(dark.passes, true);
    // A dark override is checked in dark mode only.
    const darkChecks = getThemeContrastChecks({
      darkMode: { cssVariables: { '--ih-surface': '#f3f4f6' } }
    });
    const darkSurface = darkChecks.find(c => c.mode === 'dark' && c.id === 'textOnSurface');
    assert.equal(darkSurface.passes, false);
    assert.equal(darkChecks.find(c => c.mode === 'light' && c.id === 'textOnSurface').passes, true);
  });

  it('matches a cssVariables override by the name the browser sees', () => {
    // `ih-primary;` is emitted as `--ih-primary`.
    const checks = getThemeContrastChecks({ cssVariables: { 'ih-primary;': '#ffffff' } });
    const light = checks.find(c => c.mode === 'light' && c.id === 'onPrimary');
    assert.equal(light.passes, false);
  });

  it('ignores overrides the browser does not apply', () => {
    // Custom properties are case-sensitive, and an invalid value is not emitted.
    for (const cssVariables of [{ '--IH-Primary': '#ffffff' }, { 'ih-primary': 'ffffff' }]) {
      const light = getThemeContrastChecks({ cssVariables }).find(
        c => c.mode === 'light' && c.id === 'onPrimary'
      );
      assert.equal(light.passes, true, JSON.stringify(cssVariables));
    }
  });

  it('reports a var() override as not checked', () => {
    const checks = getThemeContrastChecks({
      cssVariables: { 'ih-primary': 'var(--brand, #ffffff)' }
    });
    const light = checks.filter(c => c.mode === 'light' && c.id !== 'textOnSurface');
    for (const check of light) {
      assert.equal(check.ratio, null, check.id);
      assert.equal(check.passes, null, check.id);
      assert.equal(check.unchecked, 'reference', check.id);
    }
    assert.ok(checks.filter(c => c.mode === 'dark').every(c => c.passes === true));
  });

  it('formats a failing ratio that rounds up to the minimum as below it', () => {
    const check = getThemeContrastChecks({ primaryColor: 'rgb(118.66 118.66 118.66)' }).find(
      c => c.mode === 'light' && c.id === 'onPrimary'
    );
    assert.ok(check.ratio < 4.5 && check.ratio.toFixed(2) === '4.50');
    assert.equal(check.passes, false);
    assert.equal(formatContrastRatio(check), '<4.50');
    assert.equal(formatContrastRatio({ ratio: 4.5, passes: true }), '4.50');
    assert.equal(formatContrastRatio({ ratio: 4.494, passes: false }), '4.49');
    assert.equal(formatContrastRatio({ ratio: 6.2875, passes: true }), '6.29');
    assert.equal(formatContrastRatio({ ratio: null, passes: null }), null);
  });

  it('measures text on a translucent surface over the page', () => {
    const checks = getThemeContrastChecks({
      backgroundColor: '#000000',
      surfaceColor: 'rgba(255 255 255 / 0)',
      textColor: '#000000'
    });
    const surface = checks.find(c => c.mode === 'light' && c.id === 'textOnSurface');
    assert.equal(surface.background, '#000000');
    assert.equal(surface.passes, false);
  });
});

describe('isSafeCssColor and theme validation', () => {
  it('accepts CSS colours and rejects anything else', async () => {
    const { isSafeCssColor } = await import('../../shared/theme/contrast.js');
    for (const ok of [
      '#e30613',
      '#E36',
      '#e3061380',
      'rgb(227, 6, 19)',
      'rgba(227 6 19 / 50%)',
      'hsl(357 95% 46%)',
      'hsla(357, 95%, 46%, .5)',
      'oklch(62.8% 0.25 29.2)',
      'oklab(0.6 0.2 0.1 / 0.5)',
      'lab(50% 40 59.5)',
      'lch(52.2% 72.2 50)',
      'Tomato',
      'transparent',
      'rgb(1 2 3)',
      'rgb(10% 20% 30% / .5)',
      'rgb(none 2 3)',
      'hsl(0.75turn 100% 50%)',
      'hwb(120 10% 20%)',
      'hwb(none 10 20 / none)',
      'lch(52.2% 72.2 0.5turn / 50%)',
      'color(display-p3 1 0 0)',
      'color(srgb 0.1 0.2 0.3 / 50%)',
      'lab(100 0 0)',
      'lab(100.0 0 0)',
      'lab(.5 0 0)'
    ]) {
      assert.equal(isSafeCssColor(ok), true, ok);
    }
    for (const bad of [
      'e30613',
      '#12345',
      'var(--x)',
      'color-mix(in oklab, red, blue)',
      'red; }',
      'rgb(1, 2)',
      'oklch(50% 0.1)',
      'rgb(1px 2 3)',
      'rgb(1 2 3px)',
      'rgb(1, 2 3)',
      'rgb(1, 2, 3 / 0.5)',
      'rgb(1, 2%, 3)',
      'rgb(1 2 3 4)',
      'rgb(none, 2, 3)',
      'rgba(1, 2, 3, .5px)',
      'hsl(10px 50% 50%)',
      'hsl(10, 50, 50)',
      'oklch(50px 0.1 120)',
      'lab(1deg 2 3)',
      'lch(50% 30 20%)',
      'hwb(10% 0 0)',
      'oklab(0.5, 0.1, 0.1)',
      'color(display-p3 1px 0 0)',
      'color(unknown 1 0 0)',
      'lab(100. 0 0)',
      'color(srgb 1. 0 0)',
      'oklch(50% 0.1 120. / 1)',
      'notacolour',
      '',
      null
    ]) {
      assert.equal(isSafeCssColor(bad), false, String(bad));
    }
  });

  it('checks cssVariables that override a theme colour, and only those', async () => {
    const { findInvalidThemeColors } = await import('../../shared/theme/themeValidation.js');
    const problems = findInvalidThemeColors({
      cssVariables: { 'ih-primary': 'e30613', brand: 'anything goes' },
      darkMode: { cssVariables: { '--IH-Text': 'nope', '--ih-bg': '#111111' } }
    });
    assert.deepEqual(
      problems.map(problem => problem.pointer),
      ['/theme/cssVariables/ih-primary', '/theme/darkMode/cssVariables/--IH-Text']
    );
  });

  it('checks a cssVariables name as it is emitted, after sanitising', async () => {
    const { findInvalidThemeColors, isThemeColorVariable } =
      await import('../../shared/theme/themeValidation.js');
    for (const name of ['ih-primary:', 'ih-primary;', 'ih-primary ', ' --ih-primary']) {
      assert.equal(isThemeColorVariable(name), true, JSON.stringify(name));
    }
    assert.deepEqual(
      findInvalidThemeColors({ cssVariables: { 'ih-primary:': 'e30613' } }).map(p => p.pointer),
      ['/theme/cssVariables/ih-primary:']
    );
  });

  it('accepts a var() reference for a cssVariables colour override', async () => {
    const { findInvalidThemeColors, isValidThemeColorOverride } =
      await import('../../shared/theme/themeValidation.js');
    assert.deepEqual(
      findInvalidThemeColors({
        cssVariables: { brand: '#e30613', 'ih-primary': 'var(--brand)' },
        darkMode: { cssVariables: { 'ih-text': 'var(--fg, #ffffff)' } }
      }),
      []
    );
    assert.equal(isValidThemeColorOverride('var(--brand, nope)'), false);
    // The function name is case-insensitive in CSS; the fallback is still checked.
    assert.equal(isValidThemeColorOverride('VAR(--brand)'), true);
    assert.equal(isValidThemeColorOverride('Var(--Brand, #E30613)'), true);
    assert.equal(isValidThemeColorOverride('VAR(--brand, nope)'), false);
    assert.equal(isValidThemeColorOverride('VARS(--brand)'), false);
    assert.equal(isValidThemeColorOverride('var(brand)'), false);
    assert.equal(isValidThemeColorOverride('calc(1px)'), false);
  });

  it('lists invalid theme colours with JSON pointers', async () => {
    const { findInvalidThemeColors, isAppliedThemeValue } =
      await import('../../shared/theme/themeValidation.js');
    assert.deepEqual(findInvalidThemeColors({ primaryColor: '#e30613', darkMode: {} }), []);
    const problems = findInvalidThemeColors({
      primaryColor: 'e30613',
      darkMode: { surfaceColor: 'nope' }
    });
    assert.deepEqual(
      problems.map(p => p.pointer),
      ['/theme/primaryColor', '/theme/darkMode/surfaceColor']
    );
    assert.equal(isAppliedThemeValue('light', 'primaryColor', 'e30613'), false);
    assert.equal(isAppliedThemeValue('light', 'primaryColor', '#4f46e5'), false);
    assert.equal(isAppliedThemeValue('light', 'primaryColor', '#e30613'), true);
  });

  it('previews dark mode with the light primary when dark is stock', async () => {
    const { getEffectiveThemeColors } = await import('../../shared/theme/themeContrast.js');
    const colors = getEffectiveThemeColors({
      primaryColor: '#e30613',
      backgroundColor: '#fafafa',
      darkMode: { primaryColor: '#4f46e5', backgroundColor: '#1a1a2e' }
    });
    assert.equal(colors.dark.primaryColor, '#e30613');
    assert.equal(colors.dark.backgroundColor, '#101828');
    assert.equal(colors.light.backgroundColor, '#fafafa');
  });
});

describe('getThemeContrastChecks with an imported iFinder theme', () => {
  const imported = { tokens: { '--if-primary': '#0060a0', '--if-bg': '#ffffff' } };

  it('checks the imported primary when the admin kept the stock primary', () => {
    const onPrimary = getThemeContrastChecks({ imported }, 'intrafind').find(
      check => check.id === 'onPrimary' && check.mode === 'light'
    );
    assert.equal(onPrimary.background, '#0060a0');
    assert.equal(onPrimary.passes, true);
  });

  it('does not check an imported primary the contrast guard drops', () => {
    const pale = { tokens: { '--if-primary': '#ffe066' } };
    const onPrimary = getThemeContrastChecks({ imported: pale }, 'intrafind').find(
      check => check.id === 'onPrimary' && check.mode === 'light'
    );
    assert.equal(onPrimary.background, '#2e843d');
  });

  it('checks the admin’s own primary, which wins over the import', () => {
    const onPrimary = getThemeContrastChecks({ primaryColor: '#e30613', imported }).find(
      check => check.id === 'onPrimary' && check.mode === 'light'
    );
    assert.equal(onPrimary.background, '#e30613');
  });
});
