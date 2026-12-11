// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, renderHook } from '@testing-library/react';

import {
  applyLookFromUiConfig,
  getStoredLook,
  lookFromUiConfig
} from '../../../client/src/utils/look';
import {
  getStoredContrastPreference,
  resolveIsMoreContrast,
  setContrastPreference
} from '../../../client/src/utils/contrastPreference';
import useContrastPreference from '../../../client/src/shared/hooks/useContrastPreference';
import {
  draftLook,
  previewThemeVariables,
  withLook
} from '../../../client/src/features/admin/utils/lookPreview';

/** Make `prefers-contrast: more` answer `more`. */
function setOsContrast(more) {
  window.matchMedia = query => ({
    matches: query === '(prefers-contrast: more)' && more,
    addEventListener: () => {},
    removeEventListener: () => {}
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.removeAttribute('data-look');
  document.documentElement.removeAttribute('data-contrast');
  setOsContrast(false);
});

afterEach(() => {
  delete window.matchMedia;
});

describe('utils/look', () => {
  test('the look comes from the server; anything else is the default, IntraFind', () => {
    expect(lookFromUiConfig({ look: 'intrafind' })).toBe('intrafind');
    expect(lookFromUiConfig({ look: 'classic' })).toBe('classic');
    expect(lookFromUiConfig({ look: 'neon' })).toBe('intrafind');
    expect(lookFromUiConfig(null)).toBe('intrafind');
  });

  test('applying a UI config sets <html data-look> and caches it', () => {
    expect(applyLookFromUiConfig({ look: 'classic' })).toBe('classic');
    expect(document.documentElement.getAttribute('data-look')).toBe('classic');
    expect(localStorage.getItem('ih-look')).toBe('classic');
    expect(getStoredLook()).toBe('classic');

    applyLookFromUiConfig({});
    expect(document.documentElement.getAttribute('data-look')).toBe('intrafind');
    expect(getStoredLook()).toBe('intrafind');
  });

  test('an invalid cached look is ignored', () => {
    localStorage.setItem('ih-look', '<script>');
    expect(getStoredLook()).toBeNull();
  });
});

describe('utils/contrastPreference', () => {
  test('auto follows the system', () => {
    expect(getStoredContrastPreference()).toBe('auto');
    expect(resolveIsMoreContrast('auto')).toBe(false);
    setOsContrast(true);
    expect(resolveIsMoreContrast('auto')).toBe(true);
    expect(resolveIsMoreContrast('standard')).toBe(false);
    expect(resolveIsMoreContrast('more')).toBe(true);
  });

  test('a choice is stored and written to <html data-contrast>', () => {
    expect(setContrastPreference('more')).toBe(true);
    expect(localStorage.getItem('ih-contrast')).toBe('more');
    expect(document.documentElement.getAttribute('data-contrast')).toBe('more');
    setContrastPreference('standard');
    expect(document.documentElement.hasAttribute('data-contrast')).toBe(false);
  });

  test('an invalid choice changes nothing', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(setContrastPreference('maximum')).toBe(false);
    expect(localStorage.getItem('ih-contrast')).toBeNull();
    warn.mockRestore();
  });

  test('the hook toggles between more and standard, also against the system', () => {
    setOsContrast(true);
    const { result } = renderHook(() => useContrastPreference());
    expect(result.current).toMatchObject({ preference: 'auto', isMore: true });
    act(() => result.current.toggle());
    expect(result.current).toMatchObject({ preference: 'standard', isMore: false });
    act(() => result.current.toggle());
    expect(result.current).toMatchObject({ preference: 'more', isMore: true });
    expect(document.documentElement.getAttribute('data-contrast')).toBe('more');
  });
});

describe('features/admin/utils/lookPreview', () => {
  test('a missing theme.look means IntraFind', () => {
    expect(draftLook(undefined)).toBe('intrafind');
    expect(draftLook({ look: 'classic' })).toBe('classic');
  });

  test('withLook does not change the draft it is given', () => {
    const config = { title: {}, theme: { primaryColor: '#e30613' } };
    const next = withLook(config, 'classic');
    expect(next.theme).toEqual({ primaryColor: '#e30613', look: 'classic' });
    expect(config.theme.look).toBeUndefined();
  });

  test('stock colours become initial, changed ones pass, dark inherits the light primary', () => {
    const theme = {
      primaryColor: '#e30613',
      backgroundColor: '#f5f7f8',
      darkMode: { textColor: '#f5f5f5', surfaceColor: '#000000' }
    };
    expect(previewThemeVariables(theme, 'light')).toMatchObject({
      '--ih-primary': '#e30613',
      '--ih-bg': 'initial'
    });
    expect(previewThemeVariables(theme, 'dark')).toMatchObject({
      '--ih-primary': '#e30613',
      '--ih-text': 'initial',
      '--ih-surface': '#000000'
    });
  });
});

describe('features/admin/utils/lookPreview: colour fields', () => {
  const {
    inheritedColourFor,
    isClassicDefaultIgnored,
    previewThemeVariables
  } = require('../../../client/src/features/admin/utils/lookPreview');
  const { INTRAFIND_TOKENS } = require('../../../shared/looks');
  const field = (mode, key, theme, edited) =>
    inheritedColourFor({ look: 'intrafind', mode, key, theme, edited });

  test('an unset colour shows the IntraFind value', () => {
    expect(field('light', 'primaryColor', { primaryColor: '#4f46e5' })).toEqual({
      colour: INTRAFIND_TOKENS.light['--if-primary'],
      source: 'look'
    });
    expect(field('dark', 'surfaceColor', { darkMode: { surfaceColor: '#16213e' } })).toEqual({
      colour: INTRAFIND_TOKENS.dark['--if-surface'],
      source: 'look'
    });
  });

  test('dark Primary, Primary dark and Accent show the light value they inherit', () => {
    const theme = { primaryColor: '#e30613', accentColor: '#0055aa', darkMode: {} };
    expect(field('dark', 'primaryColor', theme)).toEqual({ colour: '#e30613', source: 'light' });
    expect(field('dark', 'accentColor', theme)).toEqual({ colour: '#0055aa', source: 'light' });
    // Page colours are per mode: a light background does not reach dark mode.
    expect(field('dark', 'backgroundColor', { backgroundColor: '#fafafa' }).source).toBe('look');
  });

  test('a set colour, an edited field and Classic show their own value', () => {
    expect(field('light', 'primaryColor', { primaryColor: '#e30613' })).toBeNull();
    expect(field('light', 'primaryColor', { primaryColor: '#4f46e5' }, true)).toBeNull();
    expect(
      inheritedColourFor({ look: 'classic', mode: 'light', key: 'primaryColor', theme: {} })
    ).toBeNull();
  });

  test('typing the Classic default in IntraFind is flagged, other values are not', () => {
    expect(isClassicDefaultIgnored('intrafind', 'light', 'primaryColor', '#4F46E5')).toBe(true);
    expect(isClassicDefaultIgnored('intrafind', 'light', 'primaryColor', '#e30613')).toBe(false);
    expect(isClassicDefaultIgnored('classic', 'light', 'primaryColor', '#4f46e5')).toBe(false);
  });

  test('the preview carries the derived variables of the draft and clears the rest', () => {
    const light = previewThemeVariables({ textColor: '#102030', surfaceColor: '#fdfdf0' }, 'light');
    expect(light['--ih-text']).toBe('#102030');
    expect(light['--ih-text-muted']).toMatch(/color-mix/);
    expect(light['--ih-border-control']).toMatch(/color-mix/);
    expect(light['--ih-primary']).toBe('initial');
    const dark = previewThemeVariables(
      { primaryColor: '#e30613', backgroundColor: '#fafafa' },
      'dark'
    );
    expect(dark['--ih-primary']).toBe('#e30613');
    expect(dark['--if-primary-50']).toMatch(/color-mix/);
    expect(dark['--ih-bg']).toBe('initial');
  });

  test('each preview box is sized for its own look, as /api/theme.css is', () => {
    const { buildThemeDeclarations } = require('../../../shared/theme/themeCss');
    const theme = { surfaceColor: '#a0a4a8' };
    const served = look => Object.fromEntries(buildThemeDeclarations('light', theme, theme, look));
    for (const look of ['classic', 'intrafind']) {
      const box = previewThemeVariables(theme, 'light', look);
      expect(box['--ih-text-muted']).toBe(served(look)['--ih-text-muted']);
      expect(box['--ih-border-control']).toBe(served(look)['--ih-border-control']);
    }
    // IntraFind's lighter stock text needs a larger share than Classic's.
    expect(previewThemeVariables(theme, 'light', 'intrafind')['--ih-text-muted']).not.toBe(
      previewThemeVariables(theme, 'light', 'classic')['--ih-text-muted']
    );
  });
});
