// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `CheckableList` (the document and page lists of the "Add item" dialog): a
 * row that cannot be chosen says why in words, as a text badge that is part
 * of the checkbox's name, instead of being greyed out with `opacity-60`
 * (UX concept 4.6, WCAG 1.4.3 / 1.4.1).
 */
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

const CheckableList =
  require('../../../client/src/features/projects/components/item-dialog/CheckableList').default;

const rows = [
  {
    key: 'a',
    checked: true,
    disabled: true,
    muted: true,
    status: 'Already linked',
    onToggle: jest.fn(),
    content: <span>Lease.pdf</span>
  },
  {
    key: 'b',
    checked: false,
    onToggle: jest.fn(),
    content: <span>Offer.docx</span>,
    badge: <span>File</span>
  }
];

describe('CheckableList unavailable rows', () => {
  test('Given an unavailable CheckableList row, then it shows a text badge and no opacity-60', () => {
    const { container } = render(<CheckableList rows={rows} testId="list" />);
    const unavailable = screen.getByRole('checkbox', { name: /Lease\.pdf/ });
    expect(unavailable).toBeDisabled();
    expect(unavailable).toBeChecked();
    // The status is text, and part of the checkbox's name.
    expect(unavailable).toHaveAccessibleName('Lease.pdf Already linked');
    const badge = screen.getByText('Already linked');
    expect(badge).toHaveAttribute('data-testid', 'checkable-row-status');
    // Contrast-safe pair in both themes, no transparency.
    expect(badge).toHaveClass(
      'text-gray-700',
      'bg-gray-100',
      'dark:text-gray-200',
      'dark:bg-gray-700'
    );
    expect(container.querySelector('.opacity-60')).toBeNull();
    expect(container.innerHTML).not.toMatch(/opacity-/);
  });

  test('Given an available row, then it has no status badge and keeps its hover', () => {
    render(<CheckableList rows={rows} />);
    const available = screen.getByRole('checkbox', { name: /Offer\.docx/ });
    expect(available).toBeEnabled();
    expect(available.closest('label')).toHaveClass('hover:bg-gray-50');
    expect(screen.getAllByTestId('checkable-row-status')).toHaveLength(1);
    expect(screen.getByText('File')).toBeInTheDocument();
  });
});
