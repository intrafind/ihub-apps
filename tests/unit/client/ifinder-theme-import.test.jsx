// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import IfinderThemeImport from '../../../client/src/features/admin/components/IfinderThemeImport';
import StyleEditor from '../../../client/src/features/admin/components/StyleEditor';
import {
  checkThemeFile,
  themeColoursOverridingImport,
  withImportedTheme,
  withoutImportedTheme,
  withoutImportRemoval
} from '../../../client/src/features/admin/utils/ifinderImport';
import { previewThemeVariables } from '../../../client/src/features/admin/utils/lookPreview';

/**
 * Import iFinder theme in Admin → UI Customization → Theme & styles (#4222):
 * paste, check, see what is taken and skipped, apply into the draft, remove.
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

/** Fills `{{x}}` placeholders of the English fallback. */
const t = (key, fallback, options = {}) =>
  typeof fallback === 'string'
    ? fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options[name] ?? ''))
    : key;

const SAMPLE = `:root {
  --ifs-primary-color: hsla(205, 100%, 30%, 1);
  --ifs-grey-700: hsla(214, 10%, 27%, 1);
  --ifs-font-color__standard: var(--ifs-grey-700);
  --ifs-page-color-background: url(https://evil.example/bg.png);
  --ifs-tab-color: var(--ifs-primary-color);
}`;

/** The component with its draft held in state, as the Style Editor holds it. */
function Harness({ initial = { theme: {} } }) {
  const [config, setConfig] = useState(initial);
  return <IfinderThemeImport config={config} onUpdate={setConfig} look="intrafind" t={t} />;
}

const openAndCheck = text => {
  fireEvent.click(screen.getByRole('button', { name: /Import (another )?iFinder theme/ }));
  fireEvent.change(screen.getByLabelText('Theme file content'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Check values' }));
};

describe('IfinderThemeImport', () => {
  it('marks the values the contrast guard keeps out and names them', () => {
    render(<Harness />);
    openAndCheck(':root { --ifs-primary-color: #ffe066; --ifs-source-title: #0052cc; }');
    expect(screen.getByRole('list', { name: 'Values iHub takes (1)' })).toBeInTheDocument();
    expect(screen.getByText(/Not imported: too little contrast/)).toBeInTheDocument();
    const warning = screen.getByTestId('ifinder-import-contrast');
    expect(warning).toHaveTextContent('White text on the primary colour');
    expect(warning).toHaveTextContent('--if-primary');
  });

  it('moves focus to the status after Apply and to the open button after Remove', async () => {
    render(<Harness />);
    openAndCheck(SAMPLE);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.getByTestId('ifinder-import-status')).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Remove import' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Import iFinder theme' })).toHaveFocus()
    );
  });

  it('ties a file error to the upload field and survives a file that cannot be read', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Import iFinder theme' }));
    const input = document.querySelector('input[type="file"]');
    const broken = { name: 'custom.css', size: 10, text: () => Promise.reject(new Error('io')) };
    await act(async () => {
      fireEvent.change(input, { target: { files: [broken] } });
    });
    const error = await screen.findByText('The file could not be read');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toContain(error.id);

    const big = { name: 'custom.css', size: 600 * 1024, text: async () => '' };
    await act(async () => {
      fireEvent.change(input, { target: { files: [big] } });
    });
    expect(screen.getByText('The file is larger than 512 KB.')).toBeInTheDocument();
  });

  it('lists taken and skipped values, previews them and applies them to the draft', () => {
    const onUpdate = jest.fn();
    render(
      <IfinderThemeImport config={{ theme: {} }} onUpdate={onUpdate} look="intrafind" t={t} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Import iFinder theme' }));
    fireEvent.change(screen.getByLabelText('Theme file content'), { target: { value: SAMPLE } });
    fireEvent.click(screen.getByRole('button', { name: 'Check values' }));

    const taken = screen.getByRole('list', { name: 'Values iHub takes (2)' });
    expect(within(taken).getByText('--if-primary')).toBeInTheDocument();
    expect(within(taken).getByText('--if-fg')).toBeInTheDocument();
    const skipped = screen.getByTestId('ifinder-import-skipped');
    expect(within(skipped).getByText('--ifs-page-color-background')).toBeInTheDocument();
    expect(within(skipped).getByText(/url\(\), braces/)).toBeInTheDocument();
    expect(screen.getByText(/2 other --ifs-\* values/)).toBeInTheDocument();
    expect(screen.getByTestId('ifinder-import-preview')).toHaveAttribute('data-look', 'intrafind');

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const next = onUpdate.mock.calls[0][0];
    expect(next.theme.imported).toEqual({
      source: 'ifinder-file',
      importedAt: expect.any(String),
      tokens: { '--if-primary': 'hsla(205, 100%, 30%, 1)', '--if-fg': 'hsla(214, 10%, 27%, 1)' }
    });
  });

  it('shows a stored import and removes it', () => {
    const onUpdate = jest.fn();
    const config = withImportedTheme(
      { theme: { look: 'intrafind' } },
      { '--if-primary': '#0060a0' }
    );
    render(<IfinderThemeImport config={config} onUpdate={onUpdate} look="intrafind" t={t} />);
    expect(screen.getByTestId('ifinder-import-status')).toHaveTextContent('1 values imported');
    fireEvent.click(screen.getByRole('button', { name: 'Remove import' }));
    expect(onUpdate.mock.calls[0][0].theme).toEqual({ look: 'intrafind', imported: null });
  });

  it('appears in the Style Editor, in both looks', () => {
    const { unmount } = render(
      <StyleEditor config={{ theme: { look: 'classic' } }} onUpdate={() => {}} t={t} />
    );
    expect(screen.getByTestId('ifinder-theme-import')).toBeInTheDocument();
    unmount();
    render(<StyleEditor config={{ theme: {} }} onUpdate={() => {}} t={t} />);
    expect(screen.getByTestId('ifinder-theme-import')).toBeInTheDocument();
  });
});

describe('ifinderImport helpers', () => {
  it('accepts only .scss and .css files up to 512 KB', () => {
    expect(checkThemeFile({ name: 'custom-overrides.scss', size: 1000 })).toBeNull();
    expect(checkThemeFile({ name: 'custom.CSS', size: 512 * 1024 })).toBeNull();
    expect(checkThemeFile({ name: 'custom.css', size: 512 * 1024 + 1 })).toBe('too-large');
    expect(checkThemeFile({ name: 'theme.json', size: 10 })).toBe('wrong-type');
  });

  it('names the theme colours that win over the import', () => {
    expect(
      themeColoursOverridingImport(
        { primaryColor: '#e30613', textColor: '#1a1a2e' },
        { '--if-primary': '#0060a0', '--if-fg': '#222222', '--if-border': '#dddddd' }
      )
    ).toEqual(['primaryColor']);
  });

  it('adds and removes the import without changing the input', () => {
    const config = { theme: { primaryColor: '#e30613' } };
    const withImport = withImportedTheme(config, { '--if-link': '#0052cc' }, new Date(0));
    expect(config.theme.imported).toBeUndefined();
    expect(withImport.theme.imported.importedAt).toBe('1970-01-01T00:00:00.000Z');
    // Removal is sent as `null`, so the server tells it from a form without an import.
    expect(withoutImportedTheme(withImport)).toEqual({
      theme: { ...config.theme, imported: null }
    });
    expect(withImport.theme.imported).not.toBeNull();
  });

  it('withoutImportRemoval drops only the removal marker', () => {
    const removed = { title: 'x', theme: { primaryColor: '#e30613', imported: null } };
    expect(withoutImportRemoval(removed)).toEqual({
      title: 'x',
      theme: { primaryColor: '#e30613' }
    });
    expect(removed.theme.imported).toBeNull();
    const kept = { theme: { imported: { source: 'ifinder-sync', tokens: {} } } };
    expect(withoutImportRemoval(kept)).toBe(kept);
    expect(withoutImportRemoval(null)).toBeNull();
  });

  it('puts imported tokens into the preview box like the server does', () => {
    const theme = {
      imported: {
        tokens: {
          '--if-primary': '#0060a0',
          '--if-border': '#dddddd',
          '--if-radius-control': '4px'
        }
      }
    };
    const light = previewThemeVariables(theme, 'light');
    expect(light['--ih-primary']).toBe('#0060a0');
    expect(light['--if-border']).toBe('#dddddd');
    expect(light['--if-radius-control']).toBe('4px');
    const dark = previewThemeVariables(theme, 'dark');
    expect(dark['--ih-primary']).toBe('#0060a0');
    expect(dark['--if-border']).toBeUndefined();
    expect(dark['--if-radius-control']).toBe('4px');
  });
});
