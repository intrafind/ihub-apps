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
import registerThemeRoutes, {
  STOCK_THEME_VALUES,
  generateThemeCSS,
  getDefaultThemeCSS
} from '../routes/themeRoutes.js';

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

  it('emits cssVariables under the escape-hatch selectors', () => {
    const css = generateThemeCSS({
      cssVariables: { '--if-focus': '#1b7298', 'if-link': '#0052cc' },
      darkMode: { cssVariables: { 'if-focus': '#5ab9e2' } }
    });
    assert.match(
      ruleBody(css, 'html:root:root:root'),
      /--if-focus: #1b7298;\n {2}--if-link: #0052cc;/
    );
    assert.match(ruleBody(css, 'html:root:root[data-theme="dark"]'), /--if-focus: #5ab9e2;/);
  });

  it('sanitises names and values', () => {
    const css = generateThemeCSS({
      primaryColor: 'red;} body{display:none',
      cssVariables: { 'bad name;}': 'blue; } <script>', ok: 'url(\\x)' }
    });
    // The value stays inside its declaration: no rule can be opened or closed.
    assert.match(css, /--ih-primary: red bodydisplay:none;/);
    assert.match(css, /--badname: blue {2}script;/);
    assert.match(css, /--ok: url\(x\);/);
    assert.doesNotMatch(css, /<|>|\\/);
    // Only the rules' own braces remain.
    assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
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
  });

  it('serves only a comment for the stock theme', async () => {
    const res = await request(appWith({ theme: stockTheme() })).get('/api/theme.css');
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.text, /--ih-/);
  });
});
