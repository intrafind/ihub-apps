// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin command palette (Cmd+K / Ctrl+K) takes the keys typed right after
 * the shortcut. Its search field is focused in the same task that opens it, so
 * no key in between lands on the page and is lost: "Ctrl+K, New app, Enter"
 * opens the "New app" page however fast it is typed.
 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter, useLocation } from 'react-router-dom';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, defaultOrOptions) => (typeof defaultOrOptions === 'string' ? defaultOrOptions : key)
  })
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  makeAdminApiCall: jest.fn().mockResolvedValue({ data: {} })
}));

const AdminCommandPalette =
  require('../../../client/src/features/admin/components/AdminCommandPalette').default;

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderPalette() {
  return render(
    <MemoryRouter initialEntries={['/admin/apps']}>
      <AdminCommandPalette />
      <LocationProbe />
    </MemoryRouter>
  );
}

const searchField = () => screen.getByPlaceholderText('Search pages, actions, entities...');

beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the admin command palette', () => {
  test('has its search field focused as soon as Ctrl+K opened it', async () => {
    // Given an admin page
    const user = userEvent.setup({ delay: null, advanceTimers: jest.advanceTimersByTime });
    renderPalette();

    // When Ctrl+K is pressed
    await user.keyboard('{Control>}k{/Control}');

    // Then the search field has the focus, before any frame was drawn
    expect(searchField()).toHaveFocus();
  });

  test('keeps the keys typed right after Ctrl+K and opens what they name', async () => {
    // Given an admin page
    const user = userEvent.setup({ delay: null, advanceTimers: jest.advanceTimersByTime });
    renderPalette();

    // When Ctrl+K, "New app" and Enter are typed without a pause
    await user.keyboard('{Control>}k{/Control}New app');
    expect(searchField()).toHaveValue('New app');
    await user.keyboard('{Enter}');
    await act(async () => {
      jest.runOnlyPendingTimers();
    });

    // Then the "New app" page is open
    expect(screen.getByTestId('location')).toHaveTextContent('/admin/apps/new');
  });
});
