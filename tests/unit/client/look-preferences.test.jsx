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
  test('the look comes from the server; anything else is Classic', () => {
    expect(lookFromUiConfig({ look: 'intrafind' })).toBe('intrafind');
    expect(lookFromUiConfig({ look: 'classic' })).toBe('classic');
    expect(lookFromUiConfig({ look: 'neon' })).toBe('classic');
    expect(lookFromUiConfig(null)).toBe('classic');
  });

  test('applying a UI config sets <html data-look> and caches it', () => {
    expect(applyLookFromUiConfig({ look: 'intrafind' })).toBe('intrafind');
    expect(document.documentElement.getAttribute('data-look')).toBe('intrafind');
    expect(localStorage.getItem('ih-look')).toBe('intrafind');
    expect(getStoredLook()).toBe('intrafind');

    applyLookFromUiConfig({});
    expect(document.documentElement.getAttribute('data-look')).toBe('classic');
    expect(getStoredLook()).toBe('classic');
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
  const { lookColourFor } = require('../../../client/src/features/admin/utils/lookPreview');
  const { INTRAFIND_TOKENS } = require('../../../shared/looks');

  test('an unchanged colour shows the IntraFind value; a changed one or Classic shows its own', () => {
    expect(lookColourFor('intrafind', 'light', 'primaryColor', '#4f46e5')).toBe(
      INTRAFIND_TOKENS.light['--if-primary']
    );
    expect(lookColourFor('intrafind', 'dark', 'surfaceColor', '#16213e')).toBe(
      INTRAFIND_TOKENS.dark['--if-surface']
    );
    expect(lookColourFor('intrafind', 'light', 'primaryColor', '#e30613')).toBeNull();
    expect(lookColourFor('classic', 'light', 'primaryColor', '#4f46e5')).toBeNull();
  });
});
