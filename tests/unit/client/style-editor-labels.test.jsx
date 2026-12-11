// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import StyleEditor from '../../../client/src/features/admin/components/StyleEditor';

/**
 * Every colour field of the Styles tab has an accessible name: the picker and the
 * hex input of each color, and the preset swatches. Without it, a screen reader
 * announces an unnamed color well (axe `label`, critical).
 */

// The iFinder theme sync in Theme & styles reads its state from the server;
// without an iFinder integration it stays hidden.
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: jest.fn(() => Promise.resolve({ data: { available: false } }))
}));

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildPath: path => path,
  buildAssetUrl: path => path,
  buildUploadUrl: path => path,
  buildApiUrl: path => path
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

describe('StyleEditor look picker', () => {
  it('offers IntraFind and Classic, IntraFind checked without theme.look, and saves a choice', () => {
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

describe('StyleEditor custom CSS hint (iHub 6)', () => {
  it('suggests IntraFind when the upgrade chose Classic, and opens the CSS', () => {
    render(
      <StyleEditor
        config={{
          theme: { look: 'classic', lookSetBy: 'migration' },
          customStyles: { css: 'header { color: red; }' }
        }}
        onUpdate={() => {}}
        t={t}
      />
    );
    expect(screen.getByTestId('look-custom-css-hint')).toHaveTextContent(
      'stays on the Classic look because it has custom CSS'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show custom CSS' }));
    expect(screen.queryByRole('radiogroup', { name: 'Look' })).not.toBeInTheDocument();
  });

  it('drops the upgrade marker when the admin picks a look', () => {
    const onUpdate = jest.fn();
    render(
      <StyleEditor
        config={{ theme: { look: 'classic', lookSetBy: 'migration' } }}
        onUpdate={onUpdate}
        t={t}
      />
    );
    fireEvent.click(screen.getByTestId('look-option-intrafind'));
    expect(onUpdate).toHaveBeenCalledWith({ theme: { look: 'intrafind' } });
  });

  it('says nothing for a look an admin chose', () => {
    const { unmount } = render(
      <StyleEditor
        config={{ theme: {}, customStyles: { css: 'header { color: red; }' } }}
        onUpdate={() => {}}
        t={t}
      />
    );
    expect(screen.queryByTestId('look-custom-css-hint')).not.toBeInTheDocument();
    unmount();
    render(
      <StyleEditor
        config={{ theme: { look: 'classic' }, customStyles: { css: 'header { color: red; }' } }}
        onUpdate={() => {}}
        t={t}
      />
    );
    expect(screen.queryByTestId('look-custom-css-hint')).not.toBeInTheDocument();
  });
});
