// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ComposerWorkStrip from '../../../client/src/features/chat/components/ComposerWorkStrip';

/**
 * The line beside the composer that counts what goes on in the chat: with
 * more than one kind it folds the lists behind "Show"; with one kind the list
 * stays as it is; a notice that must be seen keeps the lists open.
 */

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key, fallback, values) =>
      String(fallback).replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''))
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const lists = <p data-testid="lists">the lists</p>;

describe('the work strip beside the composer', () => {
  test('shows the list as it is with one kind', () => {
    render(<ComposerWorkStrip counts={{ background: 3 }}>{lists}</ComposerWorkStrip>);
    expect(screen.queryByTestId('composer-work-strip')).not.toBeInTheDocument();
    expect(screen.getByTestId('lists')).toBeVisible();
  });

  test('counts each kind in one line and opens the lists on demand', () => {
    render(
      <ComposerWorkStrip counts={{ background: 5, followUps: 1, messages: 2 }}>
        {lists}
      </ComposerWorkStrip>
    );
    expect(screen.getByTestId('composer-work-strip')).toHaveTextContent(
      '5 sub-agents working · 1 follow-ups · 2 messages waiting'
    );
    expect(screen.getByTestId('lists')).not.toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Show' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByTestId('lists')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hide' })).toHaveAttribute('aria-expanded', 'true');
  });

  test('keeps the lists open while a notice must be seen', () => {
    render(
      <ComposerWorkStrip counts={{ background: 1, messages: 20 }} forceOpen>
        {lists}
      </ComposerWorkStrip>
    );
    expect(screen.getByTestId('lists')).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  test('stays open after a notice had to be seen', () => {
    const { rerender } = render(
      <ComposerWorkStrip counts={{ background: 1, messages: 20 }} forceOpen>
        {lists}
      </ComposerWorkStrip>
    );
    rerender(
      <ComposerWorkStrip counts={{ background: 1, messages: 19 }}>{lists}</ComposerWorkStrip>
    );
    expect(screen.getByTestId('lists')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hide' })).toBeInTheDocument();
  });

  test('keeps the state of the lists when a kind comes or goes', () => {
    function Item() {
      const [open, setOpen] = useState(false);
      return (
        <button type="button" onClick={() => setOpen(true)}>
          {open ? 'opened' : 'closed'}
        </button>
      );
    }
    const { rerender } = render(
      <ComposerWorkStrip counts={{ followUps: 1 }}>
        <Item />
      </ComposerWorkStrip>
    );
    fireEvent.click(screen.getByRole('button', { name: 'closed' }));
    rerender(
      <ComposerWorkStrip counts={{ followUps: 1, background: 1 }}>
        <Item />
      </ComposerWorkStrip>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByRole('button', { name: 'opened' })).toBeVisible();
    rerender(
      <ComposerWorkStrip counts={{ followUps: 1 }}>
        <Item />
      </ComposerWorkStrip>
    );
    expect(screen.getByRole('button', { name: 'opened' })).toBeVisible();
  });

  test('renders nothing without work', () => {
    const { container } = render(<ComposerWorkStrip counts={{}}>{null}</ComposerWorkStrip>);
    expect(container).toBeEmptyDOMElement();
  });
});
