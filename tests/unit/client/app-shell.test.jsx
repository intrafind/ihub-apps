// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * The app shell (#4230): the family rail with the current area marked, the
 * area panel that hides and shows with its state remembered per panel and is
 * `inert` while hidden, the hosted mode without a rail, and the phone drawer
 * (a modal dialog that Escape closes).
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

let mockWide = true;
let mockPhone = false;
jest.mock('../../../client/src/shared/hooks/useMediaQuery', () => ({
  __esModule: true,
  default: query => {
    if (query.includes('1090')) return mockWide;
    if (query.includes('768')) return !mockPhone;
    return true;
  }
}));

const mockUiConfig = {
  uiConfig: {
    header: {
      links: [
        { name: { en: 'FAQ' }, url: '/pages/faq' },
        { name: { en: 'iFinder Search' }, url: 'https://ifinder.example.com' }
      ]
    }
  }
};
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  __esModule: true,
  useUIConfig: () => mockUiConfig
}));
let mockUser = { id: 'u1', isAdmin: true, permissions: {} };
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  __esModule: true,
  useAuth: () => ({ isAuthenticated: true, user: mockUser })
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: (_flag, fallback = false) => fallback })
}));
jest.mock('../../../client/src/shared/hooks/useChats', () => ({
  __esModule: true,
  useChatPersistence: () => true
}));
jest.mock('../../../client/src/features/tasks/hooks/useScheduledTasks', () => ({
  __esModule: true,
  useScheduledTasksAvailable: () => true,
  useCanCreateScheduledTasks: () => true,
  useScheduledTaskNotifications: () => ({ count: 2 })
}));
jest.mock('../../../client/src/features/projects/hooks/useProjects', () => ({
  __esModule: true,
  useProjectsAvailability: () => ({ userProjectsEnabled: true })
}));
for (const component of ['Icon', 'IHubLogo', 'BrandTitle', 'DarkModeToggle', 'LanguageSelector']) {
  jest.mock(`../../../client/src/shared/components/${component}`, () => ({
    __esModule: true,
    default: () => null
  }));
}
jest.mock('../../../client/src/features/auth/components/UserAuthMenu', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAssetUrl: path => `/${path}`
}));

const AppShell = require('../../../client/src/shared/components/shell/AppShell').default;
const { PANEL_STATE_KEY } = require('../../../client/src/shared/components/shell/areas');
const {
  SIDEBAR_SESSION_KEY,
  WORKSPACE_PANE_EVENT
} = require('../../../client/src/features/workspace/utils/workspaceState');

const defaultPanel = () => <a href="/x">Panel link</a>;

function renderShell({
  path = '/apps',
  area = 'chat',
  panelKey = 'chat',
  showRail = true,
  renderPanel = defaultPanel
} = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppShell area={area} panelKey={panelKey} showRail={showRail} renderPanel={renderPanel}>
        <main data-f6-region="main">Content</main>
      </AppShell>
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mockWide = true;
  mockPhone = false;
  mockUser = { id: 'u1', isAdmin: true, permissions: {} };
});

describe('the family rail', () => {
  test('names its items and marks the current area', () => {
    renderShell({ path: '/projects', area: 'projects' });
    const rail = screen.getByRole('navigation', { name: 'Product navigation' });
    const current = within(rail).getByRole('link', { name: 'Projects' });
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(within(rail).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
    expect(within(rail).getByRole('link', { name: 'Chat' })).toHaveAttribute('href', '/chats');
    expect(within(rail).getByRole('link', { name: 'Administration' })).toHaveAttribute(
      'href',
      '/admin'
    );
  });

  test('lists the external header links as family links that open in a new tab', () => {
    renderShell();
    const link = screen.getByRole('link', { name: /iFinder Search/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAccessibleName('iFinder Search (opens in a new tab)');
    // Internal links belong to the Chat panel, not to the rail.
    expect(screen.queryByRole('link', { name: 'FAQ' })).toBeNull();
  });

  test('says how many task runs are new', () => {
    renderShell();
    expect(screen.getByRole('link', { name: 'Notifications, 2 new' })).toHaveAttribute(
      'href',
      '/tasks'
    );
  });

  test('offers no Admin item to a user without admin rights', () => {
    mockUser = { id: 'u2', isAdmin: false, permissions: {} };
    renderShell();
    expect(screen.queryByRole('link', { name: 'Administration' })).toBeNull();
  });

  test('offers Help to full admins only: the documentation refuses content admins', () => {
    renderShell();
    expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/admin/docs');
  });

  test('a content admin gets Administration but no Help', () => {
    mockUser = { id: 'u3', isAdmin: false, permissions: { contentAdmin: true } };
    renderShell();
    expect(screen.getByRole('link', { name: 'Administration' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Help' })).toBeNull();
  });

  test('Chat follows the chat route without a lag, and keeps it when the area changes', () => {
    const { unmount } = renderShell({ path: '/apps/legal/c/42' });
    expect(screen.getByRole('link', { name: 'Chat' })).toHaveAttribute('href', '/apps/legal/c/42');
    unmount();
    renderShell({ path: '/projects', area: 'projects' });
    expect(screen.getByRole('link', { name: 'Chat' })).toHaveAttribute('href', '/apps/legal/c/42');
  });

  test('is absent in the hosted mode, while the panel stays', () => {
    renderShell({ showRail: false });
    expect(screen.queryByRole('navigation', { name: 'Product navigation' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Panel link' })).toBeVisible();
  });
});

describe('the area panel', () => {
  test('hides and shows; the hidden panel is inert, the choice is stored', () => {
    renderShell();
    const panel = screen.getByTestId('area-panel');
    expect(panel).not.toHaveAttribute('inert');

    const hide = screen.getByRole('button', { name: 'Hide panel' });
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    expect(hide).toHaveAttribute('aria-controls', panel.id);
    fireEvent.click(hide);

    expect(panel).toHaveAttribute('inert');
    expect(panel).toHaveAttribute('hidden');
    expect(JSON.parse(localStorage.getItem(PANEL_STATE_KEY))).toEqual({ chat: false });
    const show = screen.getByRole('button', { name: 'Show panel' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(show);

    fireEvent.click(show);
    expect(panel).not.toHaveAttribute('inert');
    expect(JSON.parse(localStorage.getItem(PANEL_STATE_KEY))).toEqual({ chat: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hide panel' }));
  });

  test('starts hidden when that was stored, per panel', () => {
    localStorage.setItem(PANEL_STATE_KEY, JSON.stringify({ chat: false, admin: true }));
    const { unmount } = renderShell();
    expect(screen.getByTestId('area-panel')).toHaveAttribute('hidden');
    unmount();
    renderShell({ path: '/admin', area: 'admin', panelKey: 'admin' });
    expect(screen.getByTestId('area-panel')).not.toHaveAttribute('hidden');
  });

  test('takes over the folded old sidebar', () => {
    localStorage.setItem('ihub_sidebar_collapsed', 'true');
    renderShell();
    expect(screen.getByTestId('area-panel')).toHaveAttribute('hidden');
    expect(localStorage.getItem('ihub_sidebar_collapsed')).toBeNull();
  });

  test('overlays the content between 768 and 1089 px: content inert, Escape closes', () => {
    mockWide = false;
    renderShell();
    const panel = screen.getByTestId('area-panel');
    expect(panel).toHaveAttribute('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Show panel' }));
    expect(panel).not.toHaveAttribute('hidden');
    expect(panel).toHaveAttribute('data-mode', 'overlay');
    expect(screen.getByTestId('shell-content')).toHaveAttribute('inert');
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(panel).toHaveAttribute('hidden');
    expect(screen.getByTestId('shell-content')).not.toHaveAttribute('inert');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show panel' }));
    // Never stored: the overlay is a passing state.
    expect(localStorage.getItem(PANEL_STATE_KEY)).toBeNull();
  });

  test('a click beside the overlay closes it and hands the focus back to Show panel', () => {
    mockWide = false;
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Show panel' }));
    fireEvent.click(screen.getByTestId('overlay-scrim'));
    expect(screen.getByTestId('area-panel')).toHaveAttribute('hidden');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show panel' }));
  });

  test('Escape leaves the overlay open while a dialog opened from it has the key', () => {
    mockWide = false;
    renderShell({
      renderPanel: () => (
        <div role="alertdialog" aria-modal="true" aria-label="Delete chat">
          Delete?
        </div>
      )
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show panel' }));
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.getByTestId('area-panel')).not.toHaveAttribute('hidden');
  });

  test('a dialog from the overlay closes only the phone drawer, not the overlay', () => {
    mockWide = false;
    renderShell({
      renderPanel: (_close, { closeDrawer }) => (
        <button type="button" onClick={closeDrawer}>
          Delete chat
        </button>
      )
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show panel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
    expect(screen.getByTestId('area-panel')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('shell-content')).toHaveAttribute('inert');
  });

  test('is not shown for an area without a panel (Tasks)', () => {
    renderShell({ path: '/tasks', area: 'tasks', panelKey: null });
    expect(screen.queryByTestId('area-panel')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show panel' })).toBeNull();
  });
});

describe('the workspace pane', () => {
  const openPane = onCollapsed =>
    act(() => {
      window.dispatchEvent(
        new CustomEvent(WORKSPACE_PANE_EVENT, { detail: { open: true, onCollapsed } })
      );
    });

  test('folds the docked panel below 1280 px, once per tab', () => {
    window.innerWidth = 1200;
    renderShell();
    const onCollapsed = jest.fn();
    openPane(onCollapsed);
    expect(screen.getByTestId('area-panel')).toHaveAttribute('hidden');
    expect(onCollapsed).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(SIDEBAR_SESSION_KEY)).toBe('true');
  });

  test('leaves the overlay (768–1089 px) alone: nothing announced, the once-per-tab fold kept', () => {
    mockWide = false;
    window.innerWidth = 1000;
    renderShell();
    const onCollapsed = jest.fn();
    openPane(onCollapsed);
    expect(onCollapsed).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(SIDEBAR_SESSION_KEY)).toBeNull();
  });
});

describe('the phone drawer', () => {
  test('a dialog from the panel closes the drawer first', () => {
    mockPhone = true;
    mockWide = false;
    renderShell({
      renderPanel: (_close, { closeDrawer }) => (
        <button type="button" onClick={closeDrawer}>
          Delete chat
        </button>
      )
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
    expect(screen.getByTestId('shell-drawer')).toHaveAttribute('hidden');
  });

  test('opens from the top bar as a modal dialog with the rail and the panel; Escape closes it', () => {
    mockPhone = true;
    mockWide = false;
    renderShell();
    const drawer = screen.getByTestId('shell-drawer');
    expect(drawer).toHaveAttribute('hidden');
    expect(drawer).toHaveAttribute('inert');

    const menu = screen.getByRole('button', { name: 'Open navigation' });
    fireEvent.click(menu);
    const dialog = screen.getByRole('dialog', { name: 'Navigation' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    // Marked as the shell's own: F6 and the overlay's Escape still work while it is open.
    expect(dialog).toHaveAttribute('data-shell-drawer');
    expect(within(dialog).getByTestId('drawer-rail')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Panel link' })).toBeInTheDocument();
    expect(screen.getByTestId('shell-content')).toHaveAttribute('inert');

    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(drawer).toHaveAttribute('hidden');
    expect(screen.getByTestId('shell-content')).not.toHaveAttribute('inert');
  });
});
