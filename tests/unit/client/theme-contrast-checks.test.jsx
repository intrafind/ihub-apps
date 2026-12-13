// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Style Editor's text contrast list (ThemeContrastChecks): a failing ratio
 * never rounds up to look like the minimum, and a `cssVariables` override set
 * by a `var()` reference is listed as not checked.
 */
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import ThemeContrastChecks from '../../../client/src/features/admin/components/ThemeContrastChecks.jsx';

/** Returns the English fallback with its `{{placeholders}}` filled in. */
const t = (key, fallback, values = {}) =>
  String(fallback ?? key).replaceAll(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? ''));

describe('ThemeContrastChecks', () => {
  it('shows a failing ratio that rounds to 4.50 as below 4.50, in the row and the warning', () => {
    render(<ThemeContrastChecks theme={{ primaryColor: 'rgb(118.66 118.66 118.66)' }} t={t} />);
    const row = screen.getByText('Light mode: white text on the primary colour').closest('li');
    expect(row).toHaveTextContent('<4.50:1');
    expect(row).toHaveTextContent('Too low');
    expect(row).not.toHaveTextContent(/(^|[^<])4\.50:1/);
    expect(
      screen.getByText(
        'Light mode: white text on the primary colour has a contrast of <4.50:1, below 4.5:1.'
      )
    ).toBeInTheDocument();
  });

  it('checks a literal cssVariables override of the primary colour', () => {
    render(<ThemeContrastChecks theme={{ cssVariables: { 'ih-primary': '#ffffff' } }} t={t} />);
    const row = screen.getByText('Light mode: white text on the primary colour').closest('li');
    expect(row).toHaveTextContent('1.00:1');
    expect(row).toHaveTextContent('Too low');
  });

  it('lists a var() override as not checked, with its own reason', () => {
    render(
      <ThemeContrastChecks theme={{ cssVariables: { 'ih-primary': 'var(--brand)' } }} t={t} />
    );
    const row = screen.getByText('Light mode: white text on the primary colour').closest('li');
    expect(row).toHaveTextContent('Not checked: this colour is set by a CSS variable reference');
    expect(screen.queryByText('Some text may be hard to read')).not.toBeInTheDocument();
  });
});
