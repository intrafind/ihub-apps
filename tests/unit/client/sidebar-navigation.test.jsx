// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';

/**
 * How the sidebar stays short: the full lists open from the section headings,
 * several configured links fold into "More links", and the collapsed rail
 * scrolls its destinations while the account controls stay in reach.
 */

const mockT = (key, second, third) => {
  const template = typeof second === 'string' ? second : (second?.defaultValue ?? key);
  const options = typeof second === 'string' ? third : second;
  return String(template).replace('{{count}}', String(options?.count ?? ''));
};
const mockTranslation = { t: mockT, i18n: { language: 'en' } };
jest.mock('react-i18next', () => ({ __esModule: true, useTranslation: () => mockTranslation }));
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchChats: () => Promise.resolve({ items: [], nextCursor: null })
}));
const mockApps = [
  { id: 'acme', name: { en: 'Acme' }, color: '#4f46e5', icon: 'chat', order: 1 },
  { id: 'legal', name: { en: 'Legal' }, color: '#059669', icon: 'chat', order: 2 }
];
jest.mock('../../../client/src/shared/hooks/useApps', () => ({
  __esModule: true,
  default: () => ({ apps: mockApps, loading: false, error: null })
}));
const mockUser = { id: 'u1', name: 'Ada', permissions: { agents: true } };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: mockUser })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: { chats: { persistence: true } }, isLoading: false })
}));
jest.mock('../../../client/src/shared/hooks/useAuthKey', () => ({
  __esModule: true,
  default: () => 'user:u1'
}));
const mockUiConfig = { uiConfig: {} };
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  __esModule: true,
  useUIConfig: () => mockUiConfig
}));
const mockOn = {};
const mockFlags = {
  isEnabled: (flag, fallback = false) => mockOn[flag] ?? fallback,
  isBothEnabled: (_app, _flag, fallback = false) => fallback,
  isAppFeatureEnabled: (_app, _path, fallback = false) => fallback
};
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => mockFlags
}));
jest.mock('../../../client/src/shared/hooks/useMediaQuery', () => ({
  __esModule: true,
  default: () => true
}));
for (const component of ['Icon', 'IHubLogo', 'BrandTitle', 'LanguageSelector', 'DarkModeToggle']) {
  jest.doMock(`../../../client/src/shared/components/${component}`, () => ({
    __esModule: true,
    default: () => null
  }));
}
jest.mock('../../../client/src/features/auth/components/UserAuthMenu', () => ({
  __esModule: true,
  default: () => <button type="button">Account</button>
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAssetUrl: path => `/${path}`,
  buildApiUrl: path => `/api/${path}`,
  getRelativePathname: path => path,
  getRelativePath: path => path
}));

const AppSidebar = require('../../../client/src/shared/components/AppSidebar').default;

const PROMPTS = { name: { en: 'Prompts' }, url: '/prompts' };
const FAQ = { name: { en: 'FAQ' }, url: '/pages/faq' };
const DOCS = { name: { en: 'Documentation' }, url: 'https://example.com/docs' };
const CODE = { name: { en: 'Code' }, url: 'https://example.com/code' };

/** Moves between pages without the sidebar's own links. */
function Go() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate('/apps')}>go to apps</button>
      <button onClick={() => navigate(-1)}>go back</button>
    </>
  );
}

const renderSidebar = async ({ path = '/start', links = [] } = {}) => {
  mockUiConfig.uiConfig = { header: { links } };
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <AppSidebar />
      <Go />
    </MemoryRouter>
  );
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  return view;
};

beforeEach(() => {
  localStorage.clear();
  for (const flag of Object.keys(mockOn)) delete mockOn[flag];
});

describe('the one entry for agents and workflows', () => {
  test.each([
    [{ agents: true, workflows: true }, 'Agents & workflows', '/workflows'],
    [{ agents: false, workflows: true }, 'Workflows', '/workflows'],
    [{ agents: true, workflows: false }, 'Agents', '/agents']
  ])('%o: says %s and opens %s', async (flags, name, href) => {
    Object.assign(mockOn, flags);
    await renderSidebar();
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
    expect(document.querySelectorAll('a[href="/workflows"], a[href="/agents"]')).toHaveLength(1);
  });

  test('is absent with both off', async () => {
    Object.assign(mockOn, { agents: false, workflows: false });
    await renderSidebar();
    expect(document.querySelectorAll('a[href="/workflows"], a[href="/agents"]')).toHaveLength(0);
  });

  test.each(['/agents', '/agents/agt_1', '/workflows/runs'])('is current on %s', async path => {
    mockOn.agents = true;
    await renderSidebar({ path });
    expect(screen.getByRole('link', { name: 'Agents & workflows' })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });
});

describe('the links to the full lists', () => {
  test('sit in the section headings and stay when a section is folded', async () => {
    await renderSidebar();
    const allApps = screen.getByRole('link', { name: 'All 2 apps' });
    expect(allApps).toHaveAttribute('href', '/apps');
    expect(allApps).toHaveTextContent('All 2');
    expect(screen.getByRole('link', { name: 'All chats' })).toHaveAttribute('href', '/chats');
    // One way to the apps browser, not two.
    expect(document.querySelectorAll('a[href="/apps"]')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Apps' }));
    expect(screen.queryByRole('link', { name: 'Acme' })).toBeNull();
    expect(screen.getByRole('link', { name: 'All 2 apps' })).toBeInTheDocument();
  });

  test('say which one is the current page', async () => {
    await renderSidebar({ path: '/apps' });
    expect(screen.getByRole('link', { name: 'All 2 apps' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(screen.getByRole('link', { name: 'All chats' })).not.toHaveAttribute('aria-current');
  });
});

describe('More links', () => {
  test('up to two links stand on their own', async () => {
    await renderSidebar({ links: [PROMPTS, FAQ, DOCS] });
    expect(screen.queryByTestId('sidebar-more-links')).toBeNull();
    expect(screen.getByRole('link', { name: 'FAQ' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Documentation' })).toBeInTheDocument();
  });

  test('three or more fold, and Prompts keeps its own entry', async () => {
    await renderSidebar({ links: [PROMPTS, FAQ, DOCS, CODE] });
    const more = screen.getByRole('button', { name: 'More links' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('link', { name: 'Prompts' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'FAQ' })).toBeNull();

    fireEvent.click(more);
    const group = screen.getByRole('group', { name: 'More links' });
    expect(within(group).getAllByRole('link')).toHaveLength(3);
    expect(within(group).getByRole('link', { name: 'Code' })).toHaveAttribute('target', '_blank');
  });

  test('are open on one of their pages, and can still be folded there', async () => {
    await renderSidebar({ path: '/pages/faq', links: [FAQ, DOCS, CODE] });
    expect(screen.getByRole('link', { name: 'FAQ' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'More links' }));
    expect(screen.queryByRole('link', { name: 'FAQ' })).toBeNull();

    // Only for this visit: coming back shows the current page again.
    fireEvent.click(screen.getByRole('button', { name: 'go to apps' }));
    fireEvent.click(screen.getByRole('button', { name: 'go back' }));
    expect(screen.getByRole('link', { name: 'FAQ' })).toBeInTheDocument();
  });
});

describe('the collapsed rail', () => {
  beforeEach(() => localStorage.setItem('ihub_sidebar_collapsed', 'true'));

  test('scrolls the destinations and keeps the account controls outside', async () => {
    await renderSidebar({ links: [PROMPTS, FAQ, DOCS, CODE] });
    const nav = screen.getByTestId('sidebar-rail-nav');
    expect(nav).toHaveClass('overflow-y-auto', 'min-h-0');
    expect(nav).not.toContainElement(screen.getByRole('button', { name: 'Account' }));
    expect(nav.querySelectorAll('a[href="/prompts"]')).toHaveLength(1);
  });

  test('keeps a link to a filtered library beside the library itself', async () => {
    const favorites = { name: { en: 'Favorite prompts' }, url: '/prompts?filter=favorites' };
    await renderSidebar({ links: [PROMPTS, favorites] });
    expect(screen.getByRole('link', { name: 'Favorite prompts' })).toHaveAttribute(
      'href',
      '/prompts?filter=favorites'
    );
  });

  test('More links expands the sidebar with the links open and focused', async () => {
    await renderSidebar({ links: [FAQ, DOCS, CODE] });
    fireEvent.click(screen.getByRole('button', { name: 'More links' }));
    const more = screen.getByTestId('sidebar-more-links');
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(more).toHaveFocus();
    expect(screen.getByRole('link', { name: 'FAQ' })).toBeInTheDocument();
  });
});
