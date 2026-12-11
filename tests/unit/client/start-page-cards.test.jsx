// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * The home page's starter cards (#4231): the Recent chats card says it is
 * loading rather than "No chats yet" while the list loads, and an app offered
 * to the viewer opens where the offer is answered, as in the apps list. A star
 * set during the visit changes neither the order of the Apps card nor the app
 * of the chat input.
 */

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key, fallback, options) => {
      const text = typeof fallback === 'string' ? fallback : fallback?.defaultValue || key;
      const values = typeof fallback === 'object' ? fallback : options || {};
      return text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(values[name] ?? ''));
    },
    i18n: { language: 'en' }
  })
}));

const mockApps = [
  { id: 'chat', name: { en: 'Chat' }, color: '#4f46e5', icon: 'chat', order: 1 },
  {
    id: 'offered-app',
    name: { en: 'Offered app' },
    color: '#059669',
    icon: 'chat',
    order: 2,
    ownership: 'user',
    permissions: { canAcceptOffer: true }
  }
];
jest.mock('../../../client/src/shared/hooks/useApps', () => ({
  __esModule: true,
  default: () => ({ apps: mockApps, loading: false, error: null })
}));
let mockChats = { chats: [], loading: true };
jest.mock('../../../client/src/shared/hooks/useChats', () => ({
  __esModule: true,
  default: () => mockChats,
  useChatPersistence: () => true
}));
let mockFavorites = [];
jest.mock('../../../client/src/shared/hooks/useFavorites', () => ({
  __esModule: true,
  default: () => ({
    favorites: mockFavorites,
    isFavorite: id => mockFavorites.includes(id),
    toggleFavorite: () => {}
  })
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => ({ user: { id: 'u1', name: 'Ada' }, isAuthenticated: true })
}));
let mockStartPage = { showDefaultApp: false, appsCount: 4 };
const mockResetHeaderColor = () => {};
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  __esModule: true,
  useUIConfig: () => ({
    uiConfig: { startPage: mockStartPage },
    resetHeaderColor: mockResetHeaderColor
  })
}));
jest.mock('../../../client/src/features/chat/components/AppChatStarter', () => ({
  __esModule: true,
  default: ({ app }) => <div data-testid="chat-starter" data-app={app.id} />
}));
for (const component of ['Icon', 'IHubLogo', 'LoadingSpinner']) {
  jest.mock(`../../../client/src/shared/components/${component}`, () => ({
    __esModule: true,
    default: () => null
  }));
}
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAssetUrl: path => `/${path}`
}));

const StartPage = require('../../../client/src/features/apps/pages/StartPage').default;

// A new element each time, so a rerender renders the page again.
const page = () => (
  <MemoryRouter initialEntries={['/']}>
    <StartPage />
  </MemoryRouter>
);
const renderPage = () => render(page());

beforeEach(() => {
  mockFavorites = [];
  mockStartPage = { showDefaultApp: false, appsCount: 4 };
});

describe('the starter cards', () => {
  test('Recent chats says it is loading while the list loads', () => {
    mockChats = { chats: [], loading: true };
    renderPage();
    const card = screen.getByRole('region', { name: 'Recent chats' });
    expect(within(card).getByText('Loading…')).toBeInTheDocument();
    expect(within(card).queryByText('No chats yet')).toBeNull();
  });

  test('Recent chats says there are none once the list is loaded and empty', () => {
    mockChats = { chats: [], loading: false };
    renderPage();
    const card = screen.getByRole('region', { name: 'Recent chats' });
    expect(within(card).getByText('No chats yet')).toBeInTheDocument();
  });

  test('an app offered to the viewer opens the offer, other apps open the chat', () => {
    mockChats = { chats: [], loading: false };
    renderPage();
    const card = screen.getByRole('region', { name: 'Apps' });
    expect(within(card).getByRole('link', { name: 'Offered app' })).toHaveAttribute(
      'href',
      '/apps/offered-app/edit'
    );
    expect(within(card).getByRole('link', { name: 'Chat' })).toHaveAttribute('href', '/apps/chat');
  });
});

describe('a star set during the visit', () => {
  const appNames = () =>
    within(screen.getByRole('region', { name: 'Apps' }))
      .getAllByRole('link')
      .map(link => link.textContent)
      .filter(name => ['Chat', 'Offered app'].includes(name));

  test('keeps the order of the Apps card; the next visit ranks by it', () => {
    mockChats = { chats: [], loading: false };
    const { rerender, unmount } = renderPage();
    expect(appNames()).toEqual(['Chat', 'Offered app']);

    mockFavorites = ['offered-app'];
    rerender(page());
    expect(appNames()).toEqual(['Chat', 'Offered app']);

    unmount();
    renderPage();
    expect(appNames()).toEqual(['Offered app', 'Chat']);
  });

  test('keeps the app of the chat input', () => {
    mockChats = { chats: [], loading: false };
    mockStartPage = { showDefaultApp: true, appsCount: 4 };
    const { rerender } = renderPage();
    expect(screen.getByTestId('chat-starter')).toHaveAttribute('data-app', 'chat');

    mockFavorites = ['offered-app'];
    rerender(page());
    expect(screen.getByTestId('chat-starter')).toHaveAttribute('data-app', 'chat');
  });
});
