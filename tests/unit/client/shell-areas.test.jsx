// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  LAST_CHAT_ROUTE_KEY,
  LEGACY_SIDEBAR_KEY,
  PANEL_STATE_KEY,
  areaForPath,
  chatRailTarget,
  isExternalLink,
  panelForArea,
  readLastChatRoute,
  readPanelState,
  rememberChatRoute,
  shellPlan,
  writePanelState
} from '../../../client/src/shared/components/shell/areas';

/**
 * The rules of the app shell (#4230): which rail item a route belongs to,
 * which panel it shows, the stored panel state with the one-time takeover of
 * the old sidebar's folded state, and the target of the rail's Chat item.
 */

/** A Web Storage stand-in. */
function memoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
    data
  };
}

describe('areaForPath', () => {
  test.each([
    ['/', 'home'],
    ['/start', 'home'],
    ['/apps', 'chat'],
    ['/apps/chat/c/123', 'chat'],
    ['/chats', 'chat'],
    ['/chat-history', 'chat'],
    ['/share/abc', 'chat'],
    ['/artifacts/c1/a1', 'chat'],
    ['/projects', 'projects'],
    ['/projects/p1', 'projects'],
    ['/tasks/new', 'tasks'],
    ['/prompts', 'library'],
    ['/skills/x', 'library'],
    ['/admin', 'admin'],
    ['/admin/models', 'admin'],
    ['/pages/faq', 'other'],
    ['/settings/usage', 'other'],
    ['/appsx', 'other'],
    ['/administrator', 'other']
  ])('%s belongs to %s', (path, area) => {
    expect(areaForPath(path)).toBe(area);
  });
});

describe('panelForArea', () => {
  test('admin shows the admin panel, tasks none, everything else the chat panel', () => {
    expect(panelForArea('admin')).toBe('admin');
    expect(panelForArea('tasks')).toBeNull();
    for (const area of ['home', 'chat', 'projects', 'library', 'other']) {
      expect(panelForArea(area)).toBe('chat');
    }
  });
});

describe('the stored panel state', () => {
  test('is empty without storage or a stored value', () => {
    expect(readPanelState(null)).toEqual({});
    expect(readPanelState(memoryStore())).toEqual({});
  });

  test('takes over a folded old sidebar once, as a hidden chat panel', () => {
    const store = memoryStore({ [LEGACY_SIDEBAR_KEY]: 'true' });
    expect(readPanelState(store)).toEqual({ chat: false });
    expect(store.getItem(LEGACY_SIDEBAR_KEY)).toBeNull();
    expect(JSON.parse(store.getItem(PANEL_STATE_KEY))).toEqual({ chat: false });
  });

  test('takes over an expanded old sidebar as an open chat panel', () => {
    const store = memoryStore({ [LEGACY_SIDEBAR_KEY]: 'false' });
    expect(readPanelState(store)).toEqual({ chat: true });
  });

  test('a stored chat state wins over the old key, which is still removed', () => {
    const store = memoryStore({
      [LEGACY_SIDEBAR_KEY]: 'true',
      [PANEL_STATE_KEY]: JSON.stringify({ chat: true, admin: false })
    });
    expect(readPanelState(store)).toEqual({ chat: true, admin: false });
    expect(store.getItem(LEGACY_SIDEBAR_KEY)).toBeNull();
  });

  test('ignores broken or foreign values', () => {
    expect(readPanelState(memoryStore({ [PANEL_STATE_KEY]: '{oops' }))).toEqual({});
    expect(readPanelState(memoryStore({ [PANEL_STATE_KEY]: '[true]' }))).toEqual({});
    expect(
      readPanelState(
        memoryStore({ [PANEL_STATE_KEY]: JSON.stringify({ chat: 'no', admin: false }) })
      )
    ).toEqual({ admin: false });
  });

  test('is written per panel', () => {
    const store = memoryStore();
    writePanelState('chat', false, store);
    writePanelState('admin', true, store);
    expect(JSON.parse(store.getItem(PANEL_STATE_KEY))).toEqual({ chat: false, admin: true });
  });

  test('a storage that throws does not break the shell', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {}
    };
    expect(readPanelState(broken)).toEqual({});
    expect(writePanelState('chat', false, broken)).toEqual({ chat: false });
  });
});

describe("the rail's Chat item", () => {
  test('goes to the chat list, or to the apps without stored chats', () => {
    expect(chatRailTarget({ chatsEnabled: true })).toBe('/chats');
    expect(chatRailTarget({ chatsEnabled: false, lastRoute: null })).toBe('/apps');
    // A stored route outside the chat area does not count.
    expect(chatRailTarget({ chatsEnabled: true, lastRoute: '/admin' })).toBe('/chats');
  });

  test('goes back to the last chat route of the tab', () => {
    const store = memoryStore();
    rememberChatRoute('/apps/chat/c/42?x=1', store);
    rememberChatRoute('/admin/models', store);
    expect(store.getItem(LAST_CHAT_ROUTE_KEY)).toBe('/apps/chat/c/42?x=1');
    expect(readLastChatRoute(store)).toBe('/apps/chat/c/42?x=1');
    expect(chatRailTarget({ chatsEnabled: true, lastRoute: readLastChatRoute(store) })).toBe(
      '/apps/chat/c/42?x=1'
    );
  });
});

describe('isExternalLink', () => {
  test.each([
    ['https://ifinder.example.com', true],
    ['HTTP://example.com', true],
    ['mailto:help@example.com', true],
    ['/pages/faq', false],
    ['/prompts', false],
    [undefined, false]
  ])('%s → %s', (url, external) => {
    expect(isExternalLink(url)).toBe(external);
  });
});

describe('shellPlan', () => {
  const base = {
    showSidebar: true,
    adminProvidesOwnMain: false,
    hostedMode: false,
    canAccessAdmin: true
  };

  test('a standard page: the shell with the rail and the Chat panel', () => {
    expect(shellPlan({ ...base, pathname: '/apps' })).toEqual({
      useShell: true,
      showRail: true,
      area: 'chat',
      panelKey: 'chat',
      panelAreaLinks: false
    });
  });

  test('Tasks has no panel of its own while the rail is there', () => {
    expect(shellPlan({ ...base, pathname: '/tasks' }).panelKey).toBeNull();
  });

  test('hosted mode: no rail; the panel carries the area links, Tasks shows the Chat panel', () => {
    const plan = shellPlan({ ...base, hostedMode: true, pathname: '/tasks' });
    expect(plan.showRail).toBe(false);
    expect(plan.panelKey).toBe('chat');
    expect(plan.panelAreaLinks).toBe(true);
  });

  test('hosted mode in the admin: no rail either, the admin panel stays', () => {
    const plan = shellPlan({
      ...base,
      showSidebar: false,
      adminProvidesOwnMain: true,
      hostedMode: true,
      pathname: '/admin/models'
    });
    expect(plan).toMatchObject({ useShell: true, showRail: false, panelKey: 'admin' });
  });

  test('no admin panel without admin rights', () => {
    expect(
      shellPlan({
        ...base,
        showSidebar: false,
        adminProvidesOwnMain: true,
        canAccessAdmin: false,
        pathname: '/admin'
      }).panelKey
    ).toBeNull();
  });

  test('hosted mode in the admin without admin rights: the Chat panel, so there is a way out', () => {
    const plan = shellPlan({
      ...base,
      showSidebar: false,
      adminProvidesOwnMain: true,
      hostedMode: true,
      canAccessAdmin: false,
      pathname: '/admin'
    });
    expect(plan).toMatchObject({ showRail: false, panelKey: 'chat', panelAreaLinks: true });
  });

  test('outside the shell (classic header layouts) nothing applies', () => {
    expect(shellPlan({ ...base, showSidebar: false, pathname: '/apps' }).useShell).toBe(false);
  });
});
