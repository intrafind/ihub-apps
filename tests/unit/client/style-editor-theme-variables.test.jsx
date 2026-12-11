// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A CSS variable that overrides a theme colour (`ih-primary` …) must be a
 * colour or a var() reference, as the save check and the server require. The
 * Styles tab refuses such a value in the add form and marks a stored one, so
 * the save message never points at a mark that is not there.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import StyleEditor from '../../../client/src/features/admin/components/StyleEditor';
import {
  hasStyleEditorField,
  splitThemeColorProblems
} from '../../../client/src/features/admin/utils/styleEditorFields';
import { findInvalidThemeColors } from '../../../shared/theme/themeValidation.js';

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildPath: path => path,
  buildAssetUrl: path => path,
  buildUploadUrl: path => path,
  buildApiUrl: path => path
}));

// StyleEditor reads the look switch; these tests run with it off (Classic).
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false })
}));

const t = (key, fallback, options) =>
  typeof fallback === 'string'
    ? fallback.replaceAll(/\{\{(\w+)\}\}/g, (match, name) => options?.[name] ?? match)
    : key;

function renderVariables(theme, onUpdate = jest.fn()) {
  render(<StyleEditor config={{ theme }} onUpdate={onUpdate} t={t} />);
  fireEvent.click(screen.getByRole('button', { name: /CSS Variables/ }));
  return onUpdate;
}

describe('StyleEditor theme-colour variables', () => {
  it('refuses to add a theme-colour variable whose value is no colour', () => {
    const onUpdate = renderVariables({});
    fireEvent.click(screen.getByRole('button', { name: 'Add Variable' }));
    fireEvent.change(screen.getByLabelText('Name (without --)'), {
      target: { value: 'ih-primary' }
    });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'brand-red' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));

    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      '--ih-primary sets a theme colour, so its value must be a CSS colour or a var() reference'
    );
    expect(screen.getByLabelText('Value')).toHaveAttribute('aria-invalid', 'true');
  });

  it('adds a theme-colour variable with a colour, and any other variable freely', () => {
    const onUpdate = renderVariables({});
    fireEvent.click(screen.getByRole('button', { name: 'Add Variable' }));
    fireEvent.change(screen.getByLabelText('Name (without --)'), {
      target: { value: 'brand' }
    });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'brand-red' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
    expect(onUpdate.mock.calls[0][0].theme.cssVariables).toEqual({ brand: 'brand-red' });
  });

  it('marks a stored theme-colour variable whose value is no colour', () => {
    renderVariables({ cssVariables: { 'ih-primary': 'brand-red', brand: 'anything' } });
    const invalid = screen.getByLabelText('--ih-primary');
    expect(invalid).toHaveAttribute('aria-invalid', 'true');
    expect(invalid).toHaveAccessibleDescription(/sets a theme colour/);
    expect(screen.getByLabelText('--brand')).not.toHaveAttribute('aria-invalid');
  });
});

describe('styleEditorFields', () => {
  it('knows which problems the Style Editor marks', () => {
    const problems = findInvalidThemeColors({
      primaryColor: 'x',
      cssVariables: { 'ih-primary': 'x' },
      darkMode: {
        primaryColor: 'x',
        primaryDark: 'x',
        accentColor: 'x',
        cssVariables: { 'ih-bg': 'x' }
      }
    });
    expect(splitThemeColorProblems(problems)).toEqual({
      marked: [
        'theme/primaryColor',
        'theme/darkMode/primaryColor',
        'theme/cssVariables/ih-primary'
      ],
      unmarked: [
        'theme/darkMode/primaryDark',
        'theme/darkMode/accentColor',
        'theme/darkMode/cssVariables/ih-bg'
      ]
    });
    expect(hasStyleEditorField('/theme/textMutedColor')).toBe(true);
    expect(hasStyleEditorField('/elsewhere/primaryColor')).toBe(false);
  });

  it('matches the dark-mode fields the Style Editor shows', () => {
    render(<StyleEditor config={{ theme: {} }} onUpdate={() => {}} t={t} />);
    const darkFields = [...document.querySelectorAll('input[id^="theme-color-dark-"]')].map(input =>
      input.id.replace('theme-color-dark-', '')
    );
    const lightFields = [...document.querySelectorAll('input[id^="theme-color-"]')]
      .map(input => input.id.replace('theme-color-', ''))
      .filter(id => !id.startsWith('dark-'));
    for (const key of darkFields) expect(hasStyleEditorField(`/theme/darkMode/${key}`)).toBe(true);
    for (const key of lightFields) expect(hasStyleEditorField(`/theme/${key}`)).toBe(true);
    expect(darkFields).toHaveLength(5);
  });
});
