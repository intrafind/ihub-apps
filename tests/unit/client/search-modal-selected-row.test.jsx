// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The selected row of the search dialog (`shared/components/SearchModal`)
 * keeps the fixed primary tint, which a customised surface or text colour
 * does not move. Its text must be a fixed pair too, or a light text colour
 * shows near-white on the light tint. The other rows follow the theme.
 */

import '@testing-library/jest-dom';
import { render, screen, within } from '@testing-library/react';

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => fallback || key })
}));

// jsdom has no layout, so no scrollIntoView.
beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
});

const SearchModal = require('../../../client/src/shared/components/SearchModal').default;

const ITEMS = [
  { id: 'a', name: 'Alpha', group: 'Favourites' },
  { id: 'b', name: 'Beta', group: 'Favourites' }
];

function renderModal(renderResult) {
  render(
    <SearchModal
      isOpen
      onClose={() => {}}
      onSelect={() => {}}
      items={ITEMS}
      fuseKeys={['name']}
      getGroupLabel={item => item.group}
      renderResult={renderResult}
    />
  );
  return screen.getAllByRole('option');
}

describe('SearchModal selected row', () => {
  test('tells renderResult which row sits on the fixed tint', () => {
    const renderResult = jest.fn(item => <span>{item.name}</span>);
    renderModal(renderResult);
    expect(renderResult).toHaveBeenCalledWith(ITEMS[0], { selected: true });
    expect(renderResult).toHaveBeenCalledWith(ITEMS[1], { selected: false });
  });

  test('the selected row has one border colour, the tint one, and a fixed header text', () => {
    const [selected, other] = renderModal(item => <span>{item.name}</span>);
    expect(selected).toHaveAttribute('aria-selected', 'true');
    expect(selected).toHaveClass('bg-indigo-50', 'border-indigo-200');
    expect(selected).not.toHaveClass('border-line-subtle');
    expect(selected).not.toHaveClass('hover:bg-surface-muted');
    expect(within(selected).getByText('Favourites')).toHaveClass(
      'text-gray-500',
      'dark:text-gray-400'
    );
    expect(other).toHaveClass('border-line-subtle', 'hover:bg-surface-muted');
    expect(other).not.toHaveClass('bg-indigo-50');
  });
});
