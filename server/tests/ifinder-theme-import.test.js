// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder token mapping and validator (shared/theme/ifinderTokens.js),
 * the theme file parser and import (shared/theme/ifinderThemeImport.js) and
 * the contrast guard (#4222). Fixture: iFinder's own default colours
 * (fixtures/ifinder-theme/css-color.css, hsla() notation).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IFINDER_TOKEN_KEYS,
  IFINDER_TOKEN_MAP,
  IMPORTED_TOKEN_KINDS,
  MAX_TOKEN_ENTRIES,
  checkTokenValue,
  guardContrast,
  normalizeFontStack,
  validateIfinderTokens,
  validateImportedTokens
} from '../../shared/theme/ifinderTokens.js';
import {
  MAX_THEME_FILE_BYTES,
  importIfinderTheme,
  parseIfinderTheme
} from '../../shared/theme/ifinderThemeImport.js';
import { isSafeCssColor } from '../../shared/theme/contrast.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const IFINDER_DEFAULTS = fs.readFileSync(
  path.join(here, 'fixtures', 'ifinder-theme', 'css-color.css'),
  'utf8'
);

/**
 * iFinder's `HOST_THEME_TOKEN_KEYS` (searchbar/app/js/services/ihub/hostTheme.ts),
 * copied: the two lists are one contract and must stay identical.
 */
const IFINDER_HOST_THEME_TOKEN_KEYS = [
  '--ifs-primary-color',
  '--ifs-primary-color__hover',
  '--ifs-primary-color__active',
  '--ifs-primary-color-light',
  '--ifs-primary-color-light__active',
  '--ifs-font-color__primary',
  '--ifs-secondary',
  '--ifs-page-color-background',
  '--ifs-grey__lightest',
  '--ifs-font-color__dark',
  '--ifs-font-color__standard',
  '--ifs-font-color__light',
  '--ifs-font-color__lightest',
  '--ifs-border-color',
  '--ifs-control-border-color',
  '--ifs-focus-color',
  '--ifs-source-title',
  '--ifs-hit-title-visited',
  '--ifs-keyword-highlight',
  '--ifs-semantic-success__dark',
  '--ifs-semantic-info__dark',
  '--ifs-semantic-warning',
  '--ifs-semantic-error',
  '--ifs-semantic-info__light',
  '--ifs-semantic-error__light',
  '--ifs-font__standard',
  '--ifs-border-radius',
  '--ifs-modal__wrapper-background-color'
];

describe('the key list and the mapping', () => {
  it('equals iFinder’s HOST_THEME_TOKEN_KEYS, in order', () => {
    assert.deepEqual([...IFINDER_TOKEN_KEYS], IFINDER_HOST_THEME_TOKEN_KEYS);
    assert.equal(IFINDER_TOKEN_KEYS.length, 28);
  });

  it('maps every key, and only those, onto --if-* tokens', () => {
    assert.deepEqual(Object.keys(IFINDER_TOKEN_MAP).sort(), [...IFINDER_TOKEN_KEYS].sort());
    for (const tokens of Object.values(IFINDER_TOKEN_MAP)) {
      for (const token of tokens) assert.match(token, /^--if-[a-z-]+$/);
    }
    assert.deepEqual(IFINDER_TOKEN_MAP['--ifs-page-color-background'], ['--if-bg', '--if-surface']);
    assert.deepEqual(IFINDER_TOKEN_MAP['--ifs-font__standard'], ['--if-font-sans']);
    assert.deepEqual(IFINDER_TOKEN_MAP['--ifs-border-radius'], ['--if-radius-control']);
    assert.equal(IMPORTED_TOKEN_KINDS['--if-font-sans'], 'font');
    assert.equal(IMPORTED_TOKEN_KINDS['--if-radius-control'], 'length');
    assert.equal(IMPORTED_TOKEN_KINDS['--if-primary'], 'colour');
  });
});

describe('iFinder’s own defaults', () => {
  it('parses every colour of css-color.css, resolving var() chains', () => {
    const { tokens, unresolved } = parseIfinderTheme(IFINDER_DEFAULTS);
    assert.deepEqual(unresolved, []);
    assert.equal(tokens['--ifs-primary-color'], 'hsla(130, 48%, 35%, 1)');
    // --ifs-font-color__standard: var(--ifs-grey-700)
    assert.equal(tokens['--ifs-font-color__standard'], 'hsla(214, 10%, 27%, 1)');
    // --ifs-grey__lightest: var(--ifs-grey-50)
    assert.equal(tokens['--ifs-grey__lightest'], 'hsla(210, 9%, 96%, 1)');
    // --ifs-font-color__primary: var(--ifs-primary-color)
    assert.equal(tokens['--ifs-font-color__primary'], 'hsla(130, 48%, 35%, 1)');
  });

  it('accepts every mapped value of the defaults, in hsla() notation', () => {
    const result = importIfinderTheme(IFINDER_DEFAULTS);
    assert.deepEqual(result.rejected, []);
    // The file has every key but the font and the radius.
    const keys = new Set(result.accepted.map(entry => entry.key));
    for (const key of IFINDER_TOKEN_KEYS) {
      if (key === '--ifs-font__standard' || key === '--ifs-border-radius') continue;
      assert.ok(keys.has(key), key);
    }
    assert.ok(result.ignored > 40, `ignored ${result.ignored}`);
    assert.equal(result.tokens['--if-primary'], 'hsla(130, 48%, 35%, 1)');
    assert.equal(result.tokens['--if-bg'], 'hsl(0, 0%, 100%)');
    assert.equal(result.tokens['--if-surface'], 'hsl(0, 0%, 100%)');
    assert.equal(result.tokens['--if-scrim'], 'hsla(0, 0%, 80%, 0.7)');
    // Two of iFinder's own pairs are below AA: its green text on its light
    // tint (4.17:1) and its warning orange on white (3.52:1). The guard keeps
    // iHub's values for those two roles, and the list marks them.
    assert.deepEqual(
      result.fallbacks.map(f => [f.pair, f.tokens]),
      [
        ['primary-fg-on-subtle', ['--if-primary-fg']],
        ['warning-on-bg', ['--if-warning']]
      ]
    );
    assert.equal(result.tokens['--if-primary-fg'], undefined);
    assert.equal(result.tokens['--if-primary-subtle'], 'hsla(127, 29%, 94%, 1)');
    assert.equal(result.tokens['--if-warning'], undefined);
    assert.deepEqual(
      result.accepted.filter(entry => entry.dropped).map(entry => entry.token),
      ['--if-primary-fg', '--if-warning']
    );
  });

  it('takes the font and radius of iFinder’s typography and radius files', () => {
    const { accepted, rejected } = validateIfinderTokens({
      '--ifs-font__standard': 'LatoLatinWeb, Arial, Helvetica, sans-serif',
      '--ifs-border-radius': '6px'
    });
    assert.deepEqual(rejected, []);
    assert.equal(accepted['--if-font-sans'], 'Lato, Arial, Helvetica, sans-serif');
    assert.equal(accepted['--if-radius-control'], '6px');
  });
});

describe('validateIfinderTokens: attacks and wrong values', () => {
  const reasonOf = (key, value, options) =>
    validateIfinderTokens({ [key]: value }, options).rejected[0]?.reason;

  it('refuses url(), expression, semicolons, braces, backslashes and comments', () => {
    const key = '--ifs-primary-color';
    assert.equal(reasonOf(key, 'url(https://evil.example/x.png)'), 'forbidden');
    assert.equal(reasonOf(key, 'URL(x)'), 'forbidden');
    assert.equal(reasonOf(key, 'expression(alert(1))'), 'forbidden');
    assert.equal(reasonOf(key, 'red; background: red'), 'forbidden');
    assert.equal(reasonOf(key, 'red} body { display:none'), 'forbidden');
    assert.equal(reasonOf(key, 'red{'), 'forbidden');
    assert.equal(reasonOf(key, '\\72 ed'), 'forbidden');
    assert.equal(reasonOf(key, 'red /* x */'), 'forbidden');
  });

  it('refuses values that are not colours, too long or empty', () => {
    const key = '--ifs-primary-color';
    assert.equal(reasonOf(key, 'var(--x)'), 'invalid-colour');
    assert.equal(reasonOf(key, 'color-mix(in oklab, red 50%, white)'), 'invalid-colour');
    assert.equal(reasonOf(key, 'notacolour'), 'invalid-colour');
    assert.equal(reasonOf(key, 'rgb(1, 2)'), 'invalid-colour');
    assert.equal(reasonOf(key, 'red !important'), 'invalid-colour');
    assert.equal(reasonOf(key, `#${'f'.repeat(130)}`), 'too-long');
    assert.equal(reasonOf(key, '   '), 'not-text');
    assert.equal(reasonOf(key, 42), 'not-text');
  });

  it('accepts the colour notations iFinder and browsers produce', () => {
    for (const value of [
      '#2e843d',
      '#fff',
      'white',
      'transparent',
      'rgb(46, 132, 61)',
      'rgba(0, 0, 0, 0.5)',
      'rgb(0 0 0 / 50%)',
      'hsl(0, 0%, 100%)',
      'hsla(130, 48%, 35%, 1)',
      'hsl(130deg 48% 35% / .5)',
      'oklch(55% 0.12 145)'
    ]) {
      assert.ok(isSafeCssColor(value), value);
      // The highlight is not a guarded role: any safe colour will do.
      assert.equal(reasonOf('--ifs-keyword-highlight', value), undefined, value);
    }
  });

  it('takes only opaque, measurable colours for the roles the contrast guard checks', () => {
    for (const value of [
      '#2e843d',
      'rgb(46 132 61)',
      'hsla(130, 48%, 35%, 1)',
      'white',
      'oklch(55% 0.12 145)'
    ]) {
      assert.equal(reasonOf('--ifs-primary-color', value), undefined, value);
    }
    for (const value of [
      'transparent',
      'rgba(0, 0, 0, 0.5)',
      'color(display-p3 0.2 0.5 0.3)',
      '#2e843d80'
    ]) {
      assert.equal(reasonOf('--ifs-primary-color', value), 'unmeasurable', value);
      assert.equal(reasonOf('--ifs-font-color__standard', value), 'unmeasurable', value);
    }
    assert.equal(reasonOf('--ifs-keyword-highlight', 'currentColor'), 'unmeasurable');
    assert.equal(
      reasonOf('--ifs-modal__wrapper-background-color', 'hsla(0, 0%, 80%, 0.7)'),
      undefined
    );
    assert.deepEqual(
      validateImportedTokens({ '--if-link': 'color(display-p3 0.1 0.3 0.6)' }).rejected,
      [{ key: '--if-link', reason: 'unmeasurable' }]
    );
  });

  it('asks the browser when cssSupports is given', () => {
    const no = () => false;
    assert.equal(reasonOf('--ifs-primary-color', '#2e843d', { cssSupports: no }), 'invalid-colour');
    assert.equal(reasonOf('--ifs-border-radius', '6px', { cssSupports: no }), 'invalid-length');
    const yes = () => true;
    assert.equal(
      reasonOf('--ifs-keyword-highlight', 'oklch(55% 0.1 1)', { cssSupports: yes }),
      undefined
    );
  });

  it('accepts only safe lengths for the radius', () => {
    const key = '--ifs-border-radius';
    for (const ok of ['0', '6px', '0.375rem', '1em', '50%']) {
      assert.equal(reasonOf(key, ok), undefined, ok);
    }
    for (const bad of ['6', 'calc(1px + 2px)', '-4px', '6px 8px', 'var(--r)', '1e3px']) {
      assert.equal(reasonOf(key, bad), 'invalid-length', bad);
    }
  });

  it('accepts only fonts from the allowlist', () => {
    const key = '--ifs-font__standard';
    assert.equal(reasonOf(key, 'Comic Sans MS, cursive'), 'font-not-allowed');
    assert.equal(reasonOf(key, 'Roboto'), 'font-not-allowed');
    assert.equal(reasonOf(key, '"Lato<script>"'), 'font-not-allowed');
    assert.equal(reasonOf(key, 'Roboto, sans-serif', { fontAllowlist: ['Roboto'] }), undefined);
    assert.equal(normalizeFontStack('\'Inter\', "Lato", system-ui'), 'Inter, Lato, system-ui');
    assert.equal(
      normalizeFontStack('Open Sans, sans-serif', ['Open Sans']),
      "'Open Sans', sans-serif"
    );
  });

  it('lists unknown keys and refuses more than 64 entries', () => {
    const { accepted, rejected } = validateIfinderTokens({
      '--ifs-primary-color': '#2e843d',
      '--ifs-something-new': 'red',
      '--if-primary': 'red'
    });
    assert.deepEqual(accepted, { '--if-primary': '#2e843d' });
    assert.deepEqual(
      rejected.map(entry => entry.reason),
      ['unknown-key', 'unknown-key']
    );

    const many = Object.fromEntries(
      Array.from({ length: MAX_TOKEN_ENTRIES + 1 }, (_, i) => [`--ifs-x-${i}`, 'red'])
    );
    assert.deepEqual(validateIfinderTokens(many), {
      accepted: {},
      rejected: [{ key: '*', reason: 'too-many' }]
    });
  });

  it('ignores non-objects and inherited keys', () => {
    assert.deepEqual(validateIfinderTokens(null), { accepted: {}, rejected: [] });
    assert.deepEqual(validateIfinderTokens(['red']), { accepted: {}, rejected: [] });
    const polluted = JSON.parse('{"__proto__": {"--ifs-primary-color": "red"}}');
    assert.deepEqual(validateIfinderTokens(polluted).accepted, {});
  });

  it('keeps an explicit hover colour as its own token', () => {
    const { accepted } = validateIfinderTokens({
      '--ifs-primary-color': '#2e843d',
      '--ifs-primary-color__hover': '#123456'
    });
    assert.equal(accepted['--if-primary-hover'], '#123456');
  });

  it('checkTokenValue trims the value', () => {
    assert.deepEqual(checkTokenValue('colour', '  #abc  '), { value: '#abc' });
  });
});

describe('validateImportedTokens (stored --if-* tokens)', () => {
  it('accepts mapped tokens and refuses others', () => {
    const { accepted, rejected } = validateImportedTokens({
      '--if-primary': '#0060a0',
      '--if-font-sans': 'Lato, sans-serif',
      '--if-shadow-md': '0 0 1px red',
      '--if-link': 'url(x)'
    });
    assert.deepEqual(accepted, { '--if-primary': '#0060a0', '--if-font-sans': 'Lato, sans-serif' });
    assert.deepEqual(rejected, [
      { key: '--if-shadow-md', reason: 'unknown-key' },
      { key: '--if-link', reason: 'forbidden' }
    ]);
  });

  it('refuses a missing or oversized token map', () => {
    assert.equal(validateImportedTokens(undefined).rejected[0].key, '*');
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`--if-x${i}`, 'red']));
    assert.equal(validateImportedTokens(many).rejected[0].reason, 'too-many');
  });
});

describe('parseIfinderTheme', () => {
  it('reads only root declarations; comments, nested blocks and other rules are ignored', () => {
    const scss = `
      // sample custom override
      $brand: #0060a0;
      @import 'base';
      /* --ifs-secondary: red; */
      :root {
        --ifs-primary-color: hsla(205, 100%, 30%, 1); // the brand
        --ifs-border-radius: 4px;
        .nested { --ifs-secondary: red; }
        @media (min-width: 10px) { --ifs-focus-color: red; }
        --ifs-font-color__standard: #333
      }
      .button { --ifs-primary-color: red; }
      @media print { :root { --ifs-primary-color: black; } }
      html, :root { --ifs-border-radius: 8px; }
    `;
    const { tokens } = parseIfinderTheme(scss);
    assert.deepEqual(tokens, {
      '--ifs-primary-color': 'hsla(205, 100%, 30%, 1)',
      '--ifs-font-color__standard': '#333',
      '--ifs-border-radius': '8px'
    });
  });

  it('lets the last declaration win and strips !important', () => {
    const { tokens } = parseIfinderTheme(
      ':root{--ifs-secondary:red;--ifs-secondary:blue !important}'
    );
    assert.deepEqual(tokens, { '--ifs-secondary': 'blue' });
  });

  it('resolves var() with fallbacks and drops what it cannot resolve', () => {
    const { tokens, unresolved } = parseIfinderTheme(`:root {
      --ifs-a: #111111;
      --ifs-b: var(--ifs-a);
      --ifs-c: var(--ifs-missing, var(--ifs-b));
      --ifs-focus-color: var(--ifs-missing);
      --ifs-loop-1: var(--ifs-loop-2);
      --ifs-loop-2: var(--ifs-loop-1);
      --ifs-border-color: var(--other-product-token);
    }`);
    assert.equal(tokens['--ifs-b'], '#111111');
    assert.equal(tokens['--ifs-c'], '#111111');
    // A reference to another product's variable cannot be resolved here.
    assert.deepEqual(unresolved.sort(), [
      '--ifs-border-color',
      '--ifs-focus-color',
      '--ifs-loop-1',
      '--ifs-loop-2'
    ]);
  });

  it('matches the parentheses of a var() fallback', () => {
    const { tokens, unresolved } = parseIfinderTheme(`:root {
      --ifs-a: var(--ifs-missing, rgb(1, 2, 3));
      --ifs-b: var(--ifs-missing, rgb(1, 2, 3)) solid var(--x);
      --ifs-c: var(--ifs-a) 1px;
      --ifs-d: hsla(var(--ifs-h), 50%, 40%, 1);
    }`);
    assert.equal(tokens['--ifs-a'], 'rgb(1, 2, 3)');
    assert.deepEqual(unresolved.sort(), ['--ifs-b', '--ifs-c', '--ifs-d']);
    const result = importIfinderTheme(':root { --ifs-focus-color: var(--ifs-x, red) blue; }');
    assert.deepEqual(result.rejected, [{ key: '--ifs-focus-color', reason: 'unresolved' }]);
  });

  it('keeps // inside parentheses, even after a space', () => {
    const result = importIfinderTheme(
      ':root { --ifs-page-color-background: url( //evil.example/a.png); --ifs-secondary: teal; }'
    );
    assert.deepEqual(
      result.rejected.map(entry => entry.reason),
      ['forbidden']
    );
    assert.equal(result.tokens['--if-secondary'], 'teal');
  });

  it('reads html:root rules', () => {
    assert.deepEqual(parseIfinderTheme('html:root { --ifs-secondary: teal; }').tokens, {
      '--ifs-secondary': 'teal'
    });
  });

  it('keeps SCSS interpolation as text, so the validator refuses it', () => {
    const result = importIfinderTheme(
      ':root { --ifs-primary-color: #{$brand}; --ifs-secondary: teal; }'
    );
    assert.deepEqual(result.rejected, [
      { key: '--ifs-primary-color', reason: 'forbidden', value: '#{$brand}' }
    ]);
    assert.equal(result.tokens['--if-secondary'], 'teal');
  });

  it('keeps url(https://…) intact, so it is refused instead of cut', () => {
    const result = importIfinderTheme(
      ':root { --ifs-page-color-background: url(https://evil.example/a.png); --ifs-secondary: teal; }'
    );
    assert.deepEqual(
      result.rejected.map(entry => entry.reason),
      ['forbidden']
    );
    assert.equal(result.tokens['--if-secondary'], 'teal');
  });

  it('lists an unresolved known key as skipped', () => {
    const result = importIfinderTheme(':root { --ifs-focus-color: var(--ifs-nowhere); }');
    assert.deepEqual(result.rejected, [{ key: '--ifs-focus-color', reason: 'unresolved' }]);
  });

  it('refuses a file larger than 512 KB', () => {
    assert.throws(() => parseIfinderTheme(' '.repeat(MAX_THEME_FILE_BYTES + 1)), RangeError);
    assert.deepEqual(parseIfinderTheme(null), { tokens: {}, unresolved: [] });
  });
});

describe('guardContrast', () => {
  it('drops a pale primary with its hover and pressed colours', () => {
    const { fallbacks, tokens } = guardContrast({
      '--if-primary': '#ffe066',
      '--if-primary-hover': '#ffd633',
      '--if-primary-pressed': '#ffcc00',
      '--if-secondary': '#32808f'
    });
    assert.deepEqual(
      fallbacks.map(f => [f.pair, f.token]),
      [['on-primary', '--if-primary']]
    );
    assert.deepEqual(tokens, { '--if-secondary': '#32808f' });
  });

  it('keeps IntraFind navy, which white text reads well on', () => {
    assert.deepEqual(guardContrast({ '--if-primary': 'rgb(0, 53, 87)' }).fallbacks, []);
  });

  it('drops light body text, a weak tint pair and a faint focus ring', () => {
    const { fallbacks, tokens } = guardContrast({
      '--if-fg': '#bbbbbb',
      '--if-primary-fg': '#9fd3a8',
      '--if-focus': '#dddddd',
      '--if-border': '#eeeeee'
    });
    assert.deepEqual(
      fallbacks.map(f => f.pair),
      ['text-on-bg', 'primary-fg-on-bg', 'focus-on-bg']
    );
    assert.equal(fallbacks[2].minimum, 3);
    assert.deepEqual(tokens, { '--if-border': '#eeeeee' });
  });

  it('checks every text role and status colour, on the page and on its tint', () => {
    const { fallbacks, tokens } = guardContrast({
      '--if-fg-muted': '#aaaaaa',
      '--if-fg-subtle': '#cccccc',
      '--if-fg-strong': '#999999',
      '--if-link': '#88aaff',
      '--if-link-visited': '#cc99ff',
      '--if-success': '#66cc88',
      '--if-info': '#3b82f6',
      '--if-info-subtle': '#3b82f6',
      '--if-warning': '#ff9933',
      '--if-danger': '#ff6666',
      '--if-danger-subtle': '#fff0f1',
      '--if-border-control': '#eeeeee'
    });
    assert.deepEqual(
      fallbacks.map(f => f.pair),
      [
        'strong-on-bg',
        'muted-on-bg',
        'placeholder-on-bg',
        'link-on-bg',
        'link-visited-on-bg',
        'success-on-bg',
        'info-on-bg',
        'info-on-tint',
        'warning-on-bg',
        'danger-on-bg',
        'control-border-on-bg'
      ]
    );
    // The IntraFind error tint stays: the look's own red on it is the look's business.
    assert.deepEqual(tokens, { '--if-danger-subtle': '#fff0f1' });
  });

  it('drops the second colour too when the colour left in place still fails', () => {
    const { fallbacks, tokens } = guardContrast({
      '--if-fg': '#777777',
      '--if-bg': '#222222',
      '--if-surface': '#222222'
    });
    assert.deepEqual(fallbacks[0].tokens.sort(), ['--if-bg', '--if-fg', '--if-surface']);
    assert.deepEqual(tokens, {});
  });

  it('keeps the colour that is fine when dropping the other one is enough', () => {
    const { tokens } = guardContrast({ '--if-fg': '#3e444c', '--if-bg': '#3e444c' });
    assert.deepEqual(tokens, { '--if-fg': '#3e444c' });
  });

  it('passes an import that is as good as the look where the look itself is lower', () => {
    // Classic placeholder grey (#99a1af) is 2.6:1 on white; #8a929e is better.
    assert.deepEqual(guardContrast({ '--if-fg-subtle': '#8a929e' }, 'classic').fallbacks, []);
    assert.equal(guardContrast({ '--if-fg-subtle': '#8a929e' }, 'intrafind').fallbacks.length, 1);
  });

  it('treats a colour it cannot measure as failing', () => {
    const { fallbacks, tokens } = guardContrast({
      '--if-primary': 'color(display-p3 0.9 0.9 0.5)'
    });
    assert.equal(fallbacks[0].ratio, null);
    assert.deepEqual(tokens, {});
  });

  it('does not blame an imported page colour for a weak pair of the look itself', () => {
    // Classic control borders (#d1d5dc) are below 3:1 on white already.
    assert.deepEqual(
      guardContrast({ '--if-bg': '#fafafa', '--if-surface': '#fafafa' }).fallbacks,
      []
    );
  });

  it('checks both looks by default, and drops nothing on its own result', () => {
    assert.deepEqual(guardContrast({}).fallbacks, []);
    const first = guardContrast({
      '--if-primary': '#ffe066',
      '--if-fg': '#777777',
      '--if-bg': '#222222',
      '--if-link': '#0052cc',
      '--if-warning': '#ff9933'
    });
    assert.deepEqual(guardContrast(first.tokens).fallbacks, []);
    assert.equal(guardContrast({ '--if-primary': '#ffe066' }, 'classic').fallbacks.length, 1);
  });
});
