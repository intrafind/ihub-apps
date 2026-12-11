// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The areas of the app shell (concept "iHub in the iFinder family", Layout):
 * which rail item a route belongs to, which area panel it shows, and the
 * remembered open/closed state of each panel.
 *
 * Pure functions plus guarded storage access, so the rules can be unit-tested
 * without rendering the shell.
 */

/** The rail's areas. `other` is a page no rail item stands for (a CMS page, settings). */
export const AREAS = ['home', 'chat', 'projects', 'tasks', 'library', 'admin', 'other'];

/** Below this width the rail is hidden and the navigation opens as a drawer from a top bar. */
export const DRAWER_BELOW = 768;

/** From this width on the area panel is docked beside the content; below, it overlays it. */
export const DOCKED_FROM = 1090;

/** Where the panels' open/closed state is kept: JSON `{ chat: true, admin: false }`. */
export const PANEL_STATE_KEY = 'ihub_area_panel';

/** The key of the old sidebar (`'true'` when it was folded to its rail); migrated once. */
export const LEGACY_SIDEBAR_KEY = 'ihub_sidebar_collapsed';

/** The last chat-area route of this tab, the target of the rail's Chat item. */
export const LAST_CHAT_ROUTE_KEY = 'ihub_last_chat_route';

/**
 * Whether `pathname` is `prefix` or below it (`/apps` matches `/apps` and
 * `/apps/x`, never `/appsx`).
 *
 * @param {string} pathname
 * @param {string} prefix
 * @returns {boolean}
 */
function isAtOrBelow(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * The area a route belongs to; the rail marks its item as the current page.
 *
 * @param {string} pathname - The router pathname (without the base path).
 * @returns {'home'|'chat'|'projects'|'tasks'|'library'|'admin'|'other'}
 *
 * @example
 * areaForPath('/apps/chat/c/123'); // 'chat'
 * areaForPath('/admin/models');    // 'admin'
 */
export function areaForPath(pathname = '/') {
  const path = pathname || '/';
  if (path === '/' || isAtOrBelow(path, '/start')) return 'home';
  if (isAtOrBelow(path, '/admin')) return 'admin';
  if (
    isAtOrBelow(path, '/apps') ||
    isAtOrBelow(path, '/chats') ||
    isAtOrBelow(path, '/chat-history') ||
    isAtOrBelow(path, '/share') ||
    isAtOrBelow(path, '/artifacts')
  ) {
    return 'chat';
  }
  if (isAtOrBelow(path, '/projects')) return 'projects';
  if (isAtOrBelow(path, '/tasks')) return 'tasks';
  if (isAtOrBelow(path, '/prompts') || isAtOrBelow(path, '/skills')) return 'library';
  return 'other';
}

/**
 * The panel an area shows. Home, Projects, Library and the other pages use the
 * Chat panel until they get panels of their own; Tasks shows none.
 *
 * @param {string} area - An area from {@link areaForPath}.
 * @returns {'chat'|'admin'|null}
 */
export function panelForArea(area) {
  if (area === 'admin') return 'admin';
  if (area === 'tasks') return null;
  return 'chat';
}

/**
 * What the shell shows for a route: whether the shell is used at all, whether
 * the rail is shown, the area and its panel.
 *
 * In the hosted mode (`mode=family`, iHub inside iFinder) the host brings the
 * rail, so iHub shows none, on every page of the shell including the admin;
 * the panel then has to carry the area links the rail would have had, and an
 * area without a panel of its own (Tasks, the admin for a viewer without admin
 * rights) shows the Chat panel instead, so no page is left without navigation.
 *
 * @param {Object} options
 * @param {string} options.pathname
 * @param {boolean} options.showSidebar - The standard pages' shell is on (not an embed, not `sidebar=false`).
 * @param {boolean} options.adminProvidesOwnMain - An admin page inside the shell (not the workflow editor).
 * @param {boolean} options.hostedMode - `embed=true&mode=family`.
 * @param {boolean} options.canAccessAdmin - Full or content admin.
 * @returns {{ useShell: boolean, showRail: boolean, area: string,
 *   panelKey: 'chat'|'admin'|null, panelAreaLinks: boolean }}
 */
export function shellPlan({
  pathname,
  showSidebar,
  adminProvidesOwnMain,
  hostedMode,
  canAccessAdmin
}) {
  const useShell = Boolean(showSidebar || adminProvidesOwnMain);
  const hosted = Boolean(hostedMode) && useShell;
  const area = areaForPath(pathname);
  let panelKey = panelForArea(area);
  if (panelKey === 'admin' && !canAccessAdmin) panelKey = null;
  if (hosted && panelKey === null) panelKey = 'chat';
  return { useShell, showRail: !hosted, area, panelKey, panelAreaLinks: hosted };
}

/**
 * Safe access to a Web Storage area (private windows and blocked storage throw).
 *
 * @param {'localStorage'|'sessionStorage'} name
 * @returns {Storage|null}
 */
function storage(name) {
  try {
    return typeof window !== 'undefined' ? window[name] : null;
  } catch {
    return null;
  }
}

/**
 * Reads the panels' stored state. On the first run it takes over the old
 * sidebar's folded state (`ihub_sidebar_collapsed`) for the Chat panel and
 * removes that key, so a user who folded the sidebar keeps a folded panel.
 *
 * @param {Storage|null} [store] - Defaults to `localStorage`; injectable for tests.
 * @returns {Record<string, boolean>} `true` for an open panel, `false` for a hidden one.
 */
export function readPanelState(store = storage('localStorage')) {
  if (!store) return {};
  let state = {};
  try {
    const raw = store.getItem(PANEL_STATE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      state = Object.fromEntries(
        Object.entries(parsed).filter(([, value]) => typeof value === 'boolean')
      );
    }
  } catch {
    state = {};
  }
  try {
    const legacy = store.getItem(LEGACY_SIDEBAR_KEY);
    if (legacy !== null) {
      if (!('chat' in state)) state = { ...state, chat: legacy !== 'true' };
      store.setItem(PANEL_STATE_KEY, JSON.stringify(state));
      store.removeItem(LEGACY_SIDEBAR_KEY);
    }
  } catch {
    // Storage is read-only or full: the state still applies for this page view.
  }
  return state;
}

/**
 * Stores whether a panel is open.
 *
 * @param {string} panel - `chat` or `admin`.
 * @param {boolean} open
 * @param {Storage|null} [store]
 * @returns {Record<string, boolean>} The whole stored state after the change.
 */
export function writePanelState(panel, open, store = storage('localStorage')) {
  const next = { ...readPanelState(store), [panel]: Boolean(open) };
  try {
    store?.setItem(PANEL_STATE_KEY, JSON.stringify(next));
  } catch {
    // Not remembered; the panel still changes for this page view.
  }
  return next;
}

/**
 * Remembers a chat-area route of this tab (an app, a chat, the chat list), so
 * the rail's Chat item returns to it.
 *
 * @param {string} pathWithSearch - The route, with its query string.
 * @param {Storage|null} [store] - Defaults to `sessionStorage`.
 * @returns {void}
 */
export function rememberChatRoute(pathWithSearch, store = storage('sessionStorage')) {
  if (!pathWithSearch || areaForPath(pathWithSearch.split('?')[0]) !== 'chat') return;
  try {
    store?.setItem(LAST_CHAT_ROUTE_KEY, pathWithSearch);
  } catch {
    // The rail falls back to its default target.
  }
}

/**
 * The last chat-area route of this tab, as stored by {@link rememberChatRoute}.
 *
 * @param {Storage|null} [store] - Defaults to `sessionStorage`.
 * @returns {string|null}
 */
export function readLastChatRoute(store = storage('sessionStorage')) {
  try {
    const last = store?.getItem(LAST_CHAT_ROUTE_KEY) || null;
    return last && areaForPath(last.split('?')[0]) === 'chat' ? last : null;
  } catch {
    return null;
  }
}

/**
 * The target of the rail's Chat item: the last chat-area route of this tab
 * (the shell keeps it in state, so the rail follows without a lag), else the
 * chat list, else (without stored chats) the apps.
 *
 * @param {{ chatsEnabled: boolean, lastRoute?: string|null }} options
 * @returns {string}
 */
export function chatRailTarget({ chatsEnabled, lastRoute = null }) {
  if (lastRoute && areaForPath(lastRoute.split('?')[0]) === 'chat') return lastRoute;
  return chatsEnabled ? '/chats' : '/apps';
}

/**
 * Whether a configured header link leaves iHub (an absolute `http(s)` URL or
 * `mailto:`). External links are the rail's family links; the internal ones
 * are listed in the Chat panel.
 *
 * @param {string} url
 * @returns {boolean}
 */
export function isExternalLink(url) {
  return typeof url === 'string' && (/^https?:\/\//i.test(url) || url.startsWith('mailto:'));
}
