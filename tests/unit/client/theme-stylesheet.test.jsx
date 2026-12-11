// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The customer theme goes in after the app CSS: the /api/theme.css link and
 * then the admin's custom CSS are the last elements of <head>, on every call.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

// runtimeBasePath uses `import.meta`, which the Jest transform cannot parse. The
// mock keeps its contract: a base path, or the extension's absolute API origin.
let mockApiOrigin = null;
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: endpoint =>
    (mockApiOrigin ? `${mockApiOrigin}/api/` : '/ihub/api/') + endpoint.replace(/^\//, ''),
  buildAssetUrl: asset => `/ihub/${asset.replace(/^\//, '')}`
}));
import {
  ensureThemeStylesheet,
  applyCustomStyles,
  applyThemeStyles,
  markSurface,
  loadEmbeddedTheme,
  THEME_STYLESHEET_ID,
  CUSTOM_STYLES_ID
} from '../../../client/src/shared/theme/loadThemeStylesheet';

const lastTwoIds = () => [...document.head.children].slice(-2).map(el => el.id);

describe('loadThemeStylesheet', () => {
  beforeEach(() => {
    document.head.innerHTML = '<style id="app-css">body{}</style>';
  });
  afterEach(() => {
    mockApiOrigin = null;
    document.documentElement.removeAttribute('data-surface');
  });

  it('puts the theme link and then the custom CSS at the end of <head>', () => {
    applyThemeStyles({ customStyles: { css: '.x{color:red}' } }, 1);
    expect(lastTwoIds()).toEqual([THEME_STYLESHEET_ID, CUSTOM_STYLES_ID]);
    expect(document.getElementById(THEME_STYLESHEET_ID).getAttribute('href')).toBe(
      '/ihub/api/theme.css?v=1'
    );

    // A stylesheet added later (a lazy chunk) does not stay behind them.
    const late = document.createElement('style');
    late.id = 'late-chunk';
    document.head.appendChild(late);
    applyThemeStyles({ customStyles: { css: '.x{color:blue}' } }, 2);
    expect(lastTwoIds()).toEqual([THEME_STYLESHEET_ID, CUSTOM_STYLES_ID]);
    expect(document.querySelectorAll(`#${THEME_STYLESHEET_ID}`)).toHaveLength(1);
    expect(document.getElementById(CUSTOM_STYLES_ID).textContent).toBe('.x{color:blue}');
  });

  it('keeps the custom CSS last when a stylesheet is added later', async () => {
    applyCustomStyles('.x{}');
    const lazy = document.createElement('style');
    lazy.id = 'lazy-chunk';
    document.head.appendChild(lazy);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.head.lastElementChild.id).toBe(CUSTOM_STYLES_ID);
  });

  it('keeps the URL of an existing theme link when none is given', () => {
    const link = document.createElement('link');
    link.id = THEME_STYLESHEET_ID;
    link.rel = 'stylesheet';
    link.setAttribute('href', './api/theme.css');
    document.head.prepend(link);
    ensureThemeStylesheet();
    expect(link.getAttribute('href')).toBe('./api/theme.css');
    expect(document.head.lastElementChild).toBe(link);
  });

  it('removes the custom CSS when there is none', () => {
    applyCustomStyles('.x{}');
    applyCustomStyles('');
    expect(document.getElementById(CUSTOM_STYLES_ID)).toBeNull();
  });

  it('loads the stylesheet from the extension API origin', () => {
    mockApiOrigin = 'https://ihub.example.com';
    const link = ensureThemeStylesheet();
    expect(link.getAttribute('href')).toBe('https://ihub.example.com/api/theme.css');
  });

  it('logs only the status of a failed UI config request, never the error object', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = Object.assign(new Error('Request failed'), {
      response: { status: 401 },
      config: { headers: { Authorization: 'Bearer secret-token' } }
    });
    await loadEmbeddedTheme(() => Promise.reject(error));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual(['Could not load the custom CSS of the theme (401).']);
    warn.mockRestore();
  });

  it('marks the surface on <html>', () => {
    markSurface('office');
    expect(document.documentElement.getAttribute('data-surface')).toBe('office');
  });
});
