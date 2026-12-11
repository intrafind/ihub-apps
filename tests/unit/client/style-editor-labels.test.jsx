// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import StyleEditor from '../../../client/src/features/admin/components/StyleEditor';

/**
 * Every colour field of the Styles tab has an accessible name: the picker and the
 * hex input of each color, and the preset swatches. Without it, a screen reader
 * announces an unnamed color well (axe `label`, critical).
 */

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildPath: path => path,
  buildAssetUrl: path => path,
  buildUploadUrl: path => path,
  buildApiUrl: path => path
}));

// The internal switch of the IntraFind look; each test sets it.
let mockLookFlagOn = false;
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () => ({ isEnabled: id => id === 'intrafindLook' && mockLookFlagOn })
}));

const t = (key, fallback, options) => {
  if (typeof fallback !== 'string') return key;
  return fallback.replace('{{name}}', options?.name ?? '');
};

describe('StyleEditor colour fields', () => {
  beforeEach(() => {
    render(<StyleEditor config={{ theme: {} }} onUpdate={() => {}} t={t} />);
  });

  it('names every color picker after its color', () => {
    const pickers = document.querySelectorAll('input[type="color"]');
    expect(pickers.length).toBeGreaterThan(8);
    pickers.forEach(picker => {
      expect(picker.getAttribute('aria-label')).toMatch(/\(color picker\)$/);
    });
  });

  it('ties every hex input to the visible label of its color', () => {
    const inputs = document.querySelectorAll('input[type="text"][id^="theme-color-"]');
    expect(inputs.length).toBe(document.querySelectorAll('input[type="color"]').length);
    inputs.forEach(input => {
      expect(input.labels.length).toBe(1);
      expect(input.labels[0].textContent.trim()).not.toBe('');
    });
  });

  it('gives each preset swatch a name and keeps it from submitting a form', () => {
    const swatches = screen.getAllByRole('button', { name: /^#[0-9a-f]{6}$/i });
    expect(swatches.length).toBeGreaterThan(8);
    swatches.forEach(swatch => expect(swatch).toHaveAttribute('type', 'button'));
  });
});

describe('StyleEditor look picker (features.intrafindLook)', () => {
  afterEach(() => {
    mockLookFlagOn = false;
  });

  it('is not there while the switch is off', () => {
    render(<StyleEditor config={{ theme: {} }} onUpdate={() => {}} t={t} />);
    expect(screen.queryByRole('radiogroup', { name: 'Look' })).not.toBeInTheDocument();
  });

  it('offers IntraFind and Classic, IntraFind checked without theme.look, and saves a choice', () => {
    mockLookFlagOn = true;
    const onUpdate = jest.fn();
    render(<StyleEditor config={{ title: {}, theme: {} }} onUpdate={onUpdate} t={t} />);
    const group = screen.getByRole('radiogroup', { name: 'Look' });
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    expect(radios[0]).toHaveAccessibleName(/^IntraFind/);
    radios[1].click();
    expect(onUpdate).toHaveBeenCalledWith({ title: {}, theme: { look: 'classic' } });
    // The preview renders in the draft look.
    expect(
      screen.getByTestId('look-preview').querySelector('[data-look="intrafind"]')
    ).not.toBeNull();
  });
});

describe('StyleEditor with an imported iFinder theme (features.intrafindLook)', () => {
  afterEach(() => {
    mockLookFlagOn = false;
  });

  // The server ignores the import while the switch is off, so the contrast
  // checks must too.
  const contrastText = theme => {
    const { unmount } = render(<StyleEditor config={{ theme }} onUpdate={() => {}} t={t} />);
    const text = screen.getByRole('region', { name: 'Text contrast' }).textContent;
    unmount();
    return text;
  };
  const imported = {
    imported: { source: 'ifinder-file', tokens: { '--if-primary': '#0060a0' } }
  };

  it('checks the contrast without the import while the switch is off', () => {
    expect(contrastText(imported)).toBe(contrastText({}));
  });

  it('checks the contrast with the import while the switch is on', () => {
    mockLookFlagOn = true;
    expect(contrastText(imported)).not.toBe(contrastText({}));
  });
});
