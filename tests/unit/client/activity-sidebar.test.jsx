// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * The sidebar's Activity entry (#3782): there for a signed-in person when the feature is on, in
 * the rail and in the expanded navigation. Its number counts only what needs the person; running
 * work shows as a glyph, and the entry's name says both numbers for a screen reader.
 */

// `t` reads the real English strings; with a `count` it reads the `_one` or `_other` form.
jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, fallback, values) => {
    const options = typeof fallback === 'object' && fallback !== null ? fallback : values;
    const plural =
      typeof options?.count === 'number'
        ? lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`)
        : undefined;
    const found = plural ?? lookup(key);
    const text = typeof found === 'string' ? found : typeof fallback === 'string' ? fallback : key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { __esModule: true, useTranslation: () => translation };
});

const mockApi = {
  fetchChats: jest.fn(),
  fetchMyActivity: jest.fn()
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchChats: (...args) => mockApi.fetchChats(...args),
  renameChat: jest.fn(),
  deleteChat: jest.fn(),
  fetchMyActivity: (...args) => mockApi.fetchMyActivity(...args)
}));

const mockApps = [
  { id: 'acme', name: { en: 'Acme' }, color: '#4f46e5', icon: 'chat', order: 1 },
  { id: 'legal-review', name: { en: 'Legal Review' }, color: '#059669', icon: 'chat', order: 2 }
];
jest.mock('../../../client/src/shared/hooks/useApps', () => ({
  __esModule: true,
  default: () => ({ apps: mockApps, loading: false, error: null })
}));
const mockViewer = { isAuthenticated: true, isLoading: false, user: { id: 'u1', name: 'Ada' } };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => mockViewer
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
const mockFlagValues = { activity: true };
const mockFlags = {
  isEnabled: (flag, fallback = false) => mockFlagValues[flag] ?? fallback,
  isBothEnabled: (_app, _flag, fallback = false) => fallback,
  isAppFeatureEnabled: (_app, _path, fallback = false) => fallback
};
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => mockFlags
}));
jest.mock('../../../client/src/features/notifications/components/NotificationBell', () => ({
  __esModule: true,
  default: ({ variant }) => (
    <span data-testid={variant === 'rail' ? 'notification-bell-rail' : 'notification-bell'} />
  )
}));
jest.mock('../../../client/src/shared/hooks/useMediaQuery', () => ({
  __esModule: true,
  default: () => true
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/IHubLogo', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/BrandTitle', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/LanguageSelector', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/DarkModeToggle', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/auth/components/UserAuthMenu', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAssetUrl: path => `/${path}`,
  buildApiUrl: path => `/api/${path}`
}));

const AppSidebar = require('../../../client/src/shared/components/AppSidebar').default;
const {
  refreshMyActivity,
  resetMyActivityStore,
  useMyActivity
} = require('../../../client/src/features/activity/hooks/useMyActivity');

const answer = (needsYou, running) => ({
  items: [],
  nextCursor: null,
  counts: { needsYou, running }
});

function renderSidebar() {
  return render(
    <MemoryRouter initialEntries={['/apps']}>
      <AppSidebar />
    </MemoryRouter>
  );
}

beforeEach(() => {
  resetMyActivityStore();
  mockViewer.user = { id: 'u1', name: 'Ada' };
  mockFlagValues.activity = true;
  mockFlagValues.notifications = false;
  mockApi.fetchChats.mockReset();
  mockApi.fetchChats.mockResolvedValue({ items: [], nextCursor: null });
  mockApi.fetchMyActivity.mockReset();
  try {
    localStorage.clear();
  } catch {
    // no storage
  }
});

afterEach(() => resetMyActivityStore());

describe('sidebar Activity entry', () => {
  test('counts only what needs the person and names both numbers', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer(2, 3));
    renderSidebar();

    const entry = await screen.findByTestId('sidebar-activity');
    expect(entry).toHaveAttribute('href', '/activity');
    await waitFor(() => expect(entry).toHaveAccessibleName('Activity (2 need you, 3 running)'));
    // The visible number is only what needs the person; it is decoration beside the name.
    const badge = [...entry.querySelectorAll('[aria-hidden="true"]')].map(el => el.textContent);
    expect(badge).toEqual(['2']);
    expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(1);
  });

  test('shows no number while something only runs', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer(0, 1));
    renderSidebar();

    const entry = await screen.findByTestId('sidebar-activity');
    await waitFor(() => expect(entry).toHaveAccessibleName('Activity (0 need you, 1 running)'));
    const badge = [...entry.querySelectorAll('[aria-hidden="true"]')].map(el => el.textContent);
    // Only the running glyph (no text), no number.
    expect(badge.join('')).toBe('');
  });

  test('a failed request leaves the plain name, never a stale number', async () => {
    mockApi.fetchMyActivity
      .mockResolvedValueOnce(answer(2, 3))
      .mockRejectedValueOnce(new Error('offline'));
    renderSidebar();

    const entry = await screen.findByTestId('sidebar-activity');
    await waitFor(() => expect(entry).toHaveAccessibleName('Activity (2 need you, 3 running)'));
    // The next poll fails: the number it showed is gone, not kept.
    await act(async () => {
      await refreshMyActivity();
    });
    expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(entry).toHaveAccessibleName('Activity'));
    const badge = [...entry.querySelectorAll('[aria-hidden="true"]')].map(el => el.textContent);
    expect(badge.join('')).toBe('');
  });

  test('leaves its place to the bell when notifications are on', async () => {
    mockApi.fetchMyActivity.mockResolvedValue(answer(2, 3));
    mockFlagValues.notifications = true;
    renderSidebar();

    expect(await screen.findAllByTestId(/^notification-bell(-rail)?$/)).not.toHaveLength(0);
    expect(screen.queryByTestId('sidebar-activity')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-activity-rail')).not.toBeInTheDocument();
  });

  test('is not there, and asks nothing, with the feature off', async () => {
    mockFlagValues.activity = false;
    renderSidebar();

    await act(async () => {});
    expect(screen.queryByTestId('sidebar-activity-rail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-activity')).not.toBeInTheDocument();
    expect(mockApi.fetchMyActivity).not.toHaveBeenCalled();
  });
});

describe('the shared activity store', () => {
  function Probe() {
    const { items, counts } = useMyActivity();
    return (
      <span data-testid="store">
        {JSON.stringify({ runs: items.map(item => item.runId), counts })}
      </span>
    );
  }
  const read = () => JSON.parse(screen.getByTestId('store').textContent);
  const rowsOf = (...runIds) => ({
    items: runIds.map(runId => ({ runId, section: 'running' })),
    nextCursor: null,
    counts: { needsYou: 0, running: runIds.length }
  });

  test('never shows the next account what the previous one had', async () => {
    let resolveSecond;
    mockApi.fetchMyActivity
      .mockResolvedValueOnce(rowsOf('run-of-u1'))
      .mockImplementationOnce(() => new Promise(resolve => (resolveSecond = resolve)));
    const { rerender } = render(<Probe />);
    await waitFor(() => expect(read().runs).toEqual(['run-of-u1']));

    // Another account signs in in the same page.
    mockViewer.user = { id: 'u2', name: 'Bea' };
    rerender(<Probe />);
    expect(read()).toEqual({ runs: [], counts: null });
    await waitFor(() => expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(2));
    await act(async () => resolveSecond(rowsOf('run-of-u2')));
    expect(read().runs).toEqual(['run-of-u2']);
  });

  test('drops an answer asked for the previous account that lands after the switch', async () => {
    let resolveFirst;
    mockApi.fetchMyActivity
      .mockImplementationOnce(() => new Promise(resolve => (resolveFirst = resolve)))
      .mockImplementation(() => new Promise(() => {}));
    const { rerender } = render(<Probe />);
    await waitFor(() => expect(mockApi.fetchMyActivity).toHaveBeenCalledTimes(1));

    mockViewer.user = { id: 'u2', name: 'Bea' };
    rerender(<Probe />);
    await act(async () => resolveFirst(rowsOf('run-of-u1')));
    expect(read()).toEqual({ runs: [], counts: null });
  });
});
