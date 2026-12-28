// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useId, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useUIConfig } from '../contexts/UIConfigContext';
import useFeatureFlags from '../hooks/useFeatureFlags';
import useApps from '../hooks/useApps';
import useChats, {
  invalidateChatsCache,
  patchChatInCache,
  removeChatFromCache,
  useChatPersistence
} from '../hooks/useChats';
import useFavorites from '../hooks/useFavorites';
import Icon from './Icon';
import ConfirmDialog from './ConfirmDialog';
import CreateMenu from './CreateMenu';
import IHubLogo from './IHubLogo';
import { getLocalizedContent } from '../../utils/localizeContent';
import { localizeUiText, resolveTranslationRefs } from '../../utils/translationRefs';
import { rankAppShortcuts, readAppShortcutConfig } from '../../utils/appShortcuts';
import useRecentAppIds from '../hooks/useRecentAppIds';
import { START_PAGE_PATH } from '../../utils/homePage';
import { readChatId, resetChatId } from '../../utils/chatId';
import { isAgentId } from '../../../../shared/agentDefinition.js';
import { storedChatPath } from '../../features/agents/utils/chatPath.js';
import { chatSource } from '../../features/agents/utils/chatSource.js';
import useMediaQuery from '../hooks/useMediaQuery';
import BrandTitle from './BrandTitle';
import { isActivePath } from '../../utils/pathUtils';
import { canAccessLink, FEATURE_ROUTES } from '../../utils/pageAccess';
import { useTranslation } from 'react-i18next';
import { deleteChat, renameChat } from '../../api';
import ChatTitleEditor from '../../features/chat/components/ChatTitleEditor';
import UserAuthMenu from '../../features/auth/components/UserAuthMenu';
import LanguageSelector from './LanguageSelector';
import DarkModeToggle from './DarkModeToggle';
import { buildAssetUrl } from '../../utils/runtimeBasePath';
import {
  useCanCreateScheduledTasks,
  useScheduledTaskNotifications,
  useScheduledTasksAvailable
} from '../../features/tasks/hooks/useScheduledTasks';
import { useProjectsAvailability } from '../../features/projects/hooks/useProjects';
import { useActivityAvailable, useMyActivity } from '../../features/activity/hooks/useMyActivity';
import NotificationBell from '../../features/notifications/components/NotificationBell';
import { useNotificationsAvailable } from '../../features/notifications/hooks/useNotifications';

import { useIFinderSearchAvailability } from '../../features/ifinder-search/useIFinderSearch';
import {
  SIDEBAR_SESSION_KEY,
  WORKSPACE_PANE_EVENT,
  shouldAutoCollapseSidebar
} from '../../features/workspace/utils/workspaceState';
import { SCHEDULED_PATH } from '../../features/tasks/routes';
import { useAgentsAvailable } from '../../features/agents/hooks/useAgentsAvailable';
import { AGENTS_PATH } from '../../features/agents/utils/agentRoutes';

const SIDEBAR_COLLAPSED_KEY = 'ihub_sidebar_collapsed';
const FAVORITE_APPS_KEY = 'ihub_favorite_apps';

/** Up to this many links from `header.links` stand on their own; more fold into "More links". */
const MAX_UNFOLDED_LINKS = 2;

// Navigation entries are real links (open-in-new-tab, middle click, history)
// like the header links they replace; external targets open in a new tab.
/** The weight of the active row's label (`--if-nav-active-weight`: 500 Classic, 600 IntraFind). */
const ACTIVE_ROW_WEIGHT = 'font-(weight:--if-nav-active-weight)';

// Active fill, text and badge are token pairs derived together from a
// customised page colour (bg-nav-active, text-nav-active-primary*).
function NavItem({
  icon,
  label,
  to,
  external = false,
  onClick,
  active,
  badge = null,
  srText = null,
  trailing = null,
  testId
}) {
  const className = `flex items-center gap-3 w-full px-3 py-2 rounded-lg text-sm transition-colors text-left ${
    active
      ? `bg-nav-active text-nav-active-primary-strong ${ACTIVE_ROW_WEIGHT}`
      : 'font-medium text-fg-secondary hover:bg-sunken-hover'
  }`;
  const content = (
    <>
      <Icon
        name={icon}
        size="sm"
        className={active ? 'text-nav-active-primary' : 'text-fg-muted'}
      />
      <span className="flex-1 min-w-0 truncate">{label}</span>
      {/* With `srText` the name says the numbers in words, and the badge is decoration. */}
      {srText ? <span className="sr-only">{` ${srText}`}</span> : null}
      {trailing}
      {badge ? (
        <span
          className="ml-auto text-xs rounded-full bg-nav-active-strong text-nav-active-primary-badge px-2 py-0.5"
          aria-hidden={srText ? 'true' : undefined}
        >
          {badge}
        </span>
      ) : null}
    </>
  );
  if (external) {
    return (
      <a
        href={to}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
        className={className}
      >
        {content}
      </a>
    );
  }
  return (
    <Link
      to={to}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={className}
      data-testid={testId}
    >
      {content}
    </Link>
  );
}

/**
 * The small glyph beside the Activity entry while something runs and nothing
 * needs the person: decoration, the entry's name says it.
 */
function RunningGlyph() {
  return (
    <span
      aria-hidden="true"
      className={
        'text-indigo-500 dark:text-indigo-300' /* palette-ok: running glyph primary-500/300; no token has these shades */
      }
    >
      <Icon name="spinner" size="xs" className="animate-spin motion-reduce:hidden" />
      <Icon name="clock" size="xs" className="hidden motion-reduce:inline-block" />
    </span>
  );
}

/**
 * The heading row of a section: the button that folds it and, on the right, the
 * link to the full list. The link stays when the section is folded.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {string|null} [props.badge]
 * @param {boolean} props.open
 * @param {() => void} props.onToggle
 * @param {{to: string, text: string, label: string, active: boolean, onClick: () => void, testId: string}} props.all
 */
function SectionHeader({ label, badge = null, open, onToggle, all }) {
  return (
    <div className="flex items-center pr-3">
      <button
        onClick={onToggle}
        className="flex flex-1 min-w-0 items-center gap-1.5 pl-4 pr-2 py-2 text-left"
        aria-expanded={open}
      >
        <Icon
          name="chevron-down"
          size="sm"
          className={`text-gray-500 transition-transform duration-150 ${open ? '' : '-rotate-90'}`}
        />
        <span className="truncate text-xs font-bold tracking-widest uppercase text-fg-muted">
          {label}
        </span>
        {badge && (
          <span className="flex-none text-xs font-semibold text-amber-800 dark:text-amber-200 bg-amber-100 dark:bg-amber-900/40 rounded px-1.5">
            {badge}
          </span>
        )}
      </button>
      <Link
        to={all.to}
        onClick={all.onClick}
        title={all.label}
        aria-label={all.label}
        aria-current={all.active ? 'page' : undefined}
        data-testid={all.testId}
        className={`flex flex-none items-center gap-1 rounded-md py-1 max-md:py-2 pl-2 pr-1 text-xs font-semibold transition-colors ${
          all.active
            ? 'bg-nav-active text-nav-active-primary-strong'
            : 'text-primary-fg hover:bg-sunken-hover'
        }`}
      >
        {all.text}
        <Icon name="chevron-right" size="xs" />
      </Link>
    </div>
  );
}

/** Rail buttons; the active one uses the paired nav-active fill and primary text. */
const railItemClass = active =>
  `w-10 h-10 flex items-center justify-center rounded-xl transition-colors ${
    active ? 'bg-nav-active text-nav-active-primary' : 'text-fg-muted hover:bg-sunken-hover'
  }`;

/**
 * The chat panel: new chat, search, apps, recent chats and the account controls.
 *
 * @param {Object} props
 * @param {boolean} [props.mobileOpen=false] - The mobile drawer is open
 * @param {() => void} [props.onMobileClose] - Close the mobile drawer
 * @param {boolean} [props.hosted=false] - The hosted mode (iHub inside iFinder, `mode=family`):
 *   no brand and no account controls (account menu, language, dark mode), because the host's
 *   app bar has them; new chat, apps and recent chats stay.
 * @returns {JSX.Element}
 */
export default function AppSidebar({
  mobileOpen = false,
  onMobileClose = () => {},
  hosted = false
}) {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const { user, isAuthenticated } = useAuth();
  const { uiConfig } = useUIConfig();
  const featureFlags = useFeatureFlags();
  const location = useLocation();
  // The location now, for work that finishes after the render that started it.
  const pathnameRef = useRef(location.pathname);
  pathnameRef.current = location.pathname;
  const navigate = useNavigate();

  const { apps, loading: appsLoading, error: appsError } = useApps();
  // Durable chats. The capability — a store is configured and this viewer can
  // own chats — is the gate for every part of the history UI; the hook is inert
  // and issues no request when it is off.
  const chatsEnabled = useChatPersistence();
  // Scheduled tasks: shown to users who may create them; the badge counts
  // runs that finished while they were away.
  const tasksAvailable = useScheduledTasksAvailable();
  const canCreateTasks = useCanCreateScheduledTasks();
  const tasksEnabled = tasksAvailable && canCreateTasks;
  // Agents: the feature on and the group permission `agents`.
  const agentsEnabled = useAgentsAvailable();
  // Notices of follow-ups are toasted, not counted: the Tasks page does not list them.
  const { items: taskNotifications } = useScheduledTaskNotifications();
  const unseenTaskRuns = taskNotifications.filter(item => item.kind !== 'notice').length;
  // Activity (#3782): the viewer's running and waiting work. The badge counts
  // only what needs the viewer; a glyph shows that something runs.
  const activityEnabled = useActivityAvailable();
  const notificationsEnabled = useNotificationsAvailable();
  // With the bell on, it stands for Activity: it counts what waits and its panel
  // links to the page, so the navigation has no entry of its own.
  const activityEntry = activityEnabled && !notificationsEnabled;
  const { counts: activityCounts } = useMyActivity({ enabled: activityEntry });
  // User projects (#1036): shown when the platform offers them to this viewer.
  const { userProjectsEnabled: projectsEnabled } = useProjectsAvailability();
  // iFinder's own search page: shown when the admin turned it on.
  const { enabled: ifinderSearchEnabled } = useIFinderSearchAvailability();
  const { chats, loading: chatsLoading, error: chatsError } = useChats();
  // Render exactly one sidebar variant instead of mounting both and hiding one with CSS.
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const { favorites: favoriteAppIds, isFavorite, toggleFavorite } = useFavorites(FAVORITE_APPS_KEY);

  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [appsOpen, setAppsOpen] = useState(true);
  const [recentsOpen, setRecentsOpen] = useState(true);
  // `null` until the user decides: then the group is open on one of its own pages.
  const [linksOpen, setLinksOpen] = useState(null);
  const [renamingChatId, setRenamingChatId] = useState(null);
  // Rename/delete report through the same one-line slot the list already uses
  // for loading and empty states — the sidebar has no toast surface.
  const [chatActionError, setChatActionError] = useState(null);
  // Success has to be said out loud too: a row simply vanishing is nothing a
  // screen reader reports. `ChatHistoryPage` already announces both; the same
  // action on the same chat was silent here.
  const [chatActionStatus, setChatActionStatus] = useState(null);
  // Deleting a row unmounts the button that was focused, in the same commit
  // the confirmation is torn down — so the dialog's focus trap restores focus
  // onto a detached node and the keyboard ends up on `<body>`, outside the
  // sidebar entirely. `ChatHistoryPage` already solves this; the same three
  // lines were missing here.
  const recentsRef = useRef(null);
  const restoreRecentsFocusRef = useRef(false);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const drawerRef = useRef(null);
  const expandButtonRef = useRef(null);
  const collapseButtonRef = useRef(null);
  const refocusAfterToggle = useRef(false);
  const linksButtonRef = useRef(null);
  const focusLinksRef = useRef(false);

  // Same gate as the /prompts route in App.jsx.
  const promptsEnabled =
    uiConfig?.promptsList?.enabled !== false && featureFlags.isEnabled('promptsLibrary', true);
  // Without chat history the search only covers apps — say so.
  const searchLabel = chatsEnabled
    ? t('sidebar.searchChatsApps', 'Search chats & apps')
    : t('sidebar.searchApps', 'Search apps');
  const sidebarLabel = t('sidebar.label', 'Sidebar');
  const navigationLabel = t('sidebar.navigation', 'Navigation');
  const allChatsLabel = t('sidebar.allChats', 'All chats');
  const untitledChatLabel = t('chatHistory.untitled', 'Untitled chat');
  const unseenHint = t('chatHistory.unseenHint', 'This chat answered while you were away');
  const runningHint = t('chatHistory.runningHint', 'This chat is still working on an answer');

  // A drawer left open while the viewport grows to desktop would keep the
  // page scroll locked with nothing visible — close it.
  useEffect(() => {
    if (isDesktop && mobileOpen) onMobileClose();
  }, [isDesktop, mobileOpen, onMobileClose]);

  // Mobile drawer is a modal dialog: move focus into it, keep Tab inside,
  // close on Escape, lock page scroll, and hand focus back when it closes.
  useEffect(() => {
    if (!mobileOpen) return;
    const opener = document.activeElement;
    const focusables = () =>
      Array.from(
        drawerRef.current?.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) || []
      ).filter(el => el.offsetParent !== null);
    focusables()[0]?.focus();
    const onKey = e => {
      if (e.key === 'Escape') {
        onMobileClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const els = focusables();
      if (els.length === 0) return;
      const first = els[0];
      const last = els.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
    };
  }, [mobileOpen, onMobileClose]);

  const persistCollapsed = value => {
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(value));
    } catch {
      // ignore storage failures (private mode, etc.)
    }
  };

  // The workspace pane folds the sidebar to its rail below 1280px when it opens
  // (once per tab session) and unfolds it when it closes. A fold the pane made
  // is not saved, and an expand by the user always wins.
  const autoCollapsedRef = useRef(false);
  const userExpandedRef = useRef(false);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  useEffect(() => {
    const onPane = event => {
      const detail = event.detail || {};
      if (detail.open) {
        let already = false;
        try {
          already = sessionStorage.getItem(SIDEBAR_SESSION_KEY) === 'true';
        } catch {
          already = false;
        }
        if (
          !shouldAutoCollapseSidebar({
            viewportWidth: window.innerWidth,
            collapsed: collapsedRef.current,
            alreadyThisSession: already,
            userExpanded: userExpandedRef.current
          })
        ) {
          return;
        }
        try {
          sessionStorage.setItem(SIDEBAR_SESSION_KEY, 'true');
        } catch {
          // Without storage it may fold again in this tab: harmless.
        }
        autoCollapsedRef.current = true;
        setCollapsed(true);
        detail.onCollapsed?.();
      } else if (autoCollapsedRef.current) {
        autoCollapsedRef.current = false;
        setCollapsed(false);
      }
    };
    window.addEventListener(WORKSPACE_PANE_EVENT, onPane);
    return () => window.removeEventListener(WORKSPACE_PANE_EVENT, onPane);
  }, []);

  const toggleCollapsed = useCallback(() => {
    refocusAfterToggle.current = true;
    autoCollapsedRef.current = false;
    setCollapsed(prev => {
      if (prev) userExpandedRef.current = true;
      persistCollapsed(!prev);
      return !prev;
    });
    setSearchOpen(false);
    setSearch('');
  }, []);

  /** Expand the sidebar for something the rail has no room for. */
  const expandFromRail = () => {
    autoCollapsedRef.current = false;
    userExpandedRef.current = true;
    setCollapsed(false);
    persistCollapsed(false);
  };

  // Collapsing swaps the whole tree, which would drop keyboard focus to <body>;
  // land it on the counterpart toggle instead.
  useEffect(() => {
    if (focusLinksRef.current) {
      focusLinksRef.current = false;
      linksButtonRef.current?.focus();
      return;
    }
    if (!refocusAfterToggle.current) return;
    refocusAfterToggle.current = false;
    (collapsed ? expandButtonRef : collapseButtonRef).current?.focus();
  }, [collapsed]);

  const handleToggleFav = useCallback(
    (e, appId) => {
      e.preventDefault();
      e.stopPropagation();
      toggleFavorite(appId);
    },
    [toggleFavorite]
  );

  // Which apps the Apps section shows, in which order and how many — shared
  // with the start page and configured under UI Customization → Start Page.
  const { mode, featuredAppIds, sidebarCount, sidebarChatsCount } = useMemo(
    () => readAppShortcutConfig(uiConfig),
    [uiConfig]
  );

  // Only the `recent` mode needs the list, and it has to stay live: this
  // sidebar is mounted once in the Layout, so a read on mount would keep the
  // ranking it had when the app booted no matter how many apps were opened
  // since. Usage is recorded on navigation, so the list only ever reorders
  // right after the user left it.
  const recentAppIds = useRecentAppIds(mode === 'recent');

  // Favorites first, then the admin's default apps, then the rest by mode.
  const rankedApps = useMemo(
    () =>
      rankAppShortcuts(apps, {
        favoriteAppIds,
        featuredAppIds,
        mode,
        recentAppIds,
        currentLanguage
      }),
    [apps, favoriteAppIds, featuredAppIds, mode, recentAppIds, currentLanguage]
  );

  const sidebarApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = rankedApps;
    if (q) {
      list = list.filter(a => {
        const name = getLocalizedContent(a.name, currentLanguage) || '';
        const desc = getLocalizedContent(a.description, currentLanguage) || '';
        return name.toLowerCase().includes(q) || desc.toLowerCase().includes(q);
      });
    }
    return list.slice(0, sidebarCount);
  }, [rankedApps, search, currentLanguage, sidebarCount]);

  // The collapsed rail has room for icons only, so it shows the same ranking
  // trimmed to what fits next to the navigation buttons.
  const railApps = useMemo(
    () => rankedApps.slice(0, Math.min(sidebarCount, 4)),
    [rankedApps, sidebarCount]
  );

  const appsById = useMemo(() => new Map(apps.map(app => [app.id, app])), [apps]);

  // `GET /api/chats` returns the stored document and nothing else, so the app's
  // name, colour and icon are joined here from the list the sidebar already
  // holds. Filtering is client-side over the page that is loaded: the shared
  // search box is the same one that filters apps, and the API has no query
  // parameter, so a match here means "among the recent chats you have".
  const recentChats = useMemo(() => {
    if (!chatsEnabled) return [];
    const q = search.trim().toLowerCase();
    const decorated = chats.map(chat => {
      const source = chatSource(chat, appsById.get(chat.appId), currentLanguage, t);
      return {
        ...chat,
        appName: source.name,
        appColor: source.color || '#4f46e5',
        appIcon: source.icon || 'chat'
      };
    });
    const matched = q
      ? decorated.filter(
          c => (c.title || '').toLowerCase().includes(q) || c.appName.toLowerCase().includes(q)
        )
      : decorated;
    return matched.slice(0, sidebarChatsCount);
  }, [chatsEnabled, chats, appsById, currentLanguage, t, search, sidebarChatsCount]);

  // Chats that finished a run while nobody was watching. Counted over the
  // loaded page, which is the newest one — a chat can only become unseen by
  // finishing a turn, so anything unseen is recent by construction.
  const unseenChatCount = useMemo(
    () => chats.reduce((total, chat) => total + (chat.hasUnseenActivity ? 1 : 0), 0),
    [chats]
  );
  const unseenLabel =
    unseenChatCount > 0
      ? t('sidebar.unseenBadge', '{{count}} new', { count: unseenChatCount })
      : null;

  // One ref per row's Rename button, so ending an inline rename can hand the
  // keyboard back to it. The button is swapped out for the editor while the
  // rename is open, so the node has to be reached through a ref that follows
  // the remount — the editor's own capture is detached by then, and focus
  // would fall to `<body>`, which in the mobile drawer escapes its focus trap.
  const renameButtonRefsRef = useRef(new Map());
  const renameButtonRefFor = chatId => {
    const refs = renameButtonRefsRef.current;
    if (!refs.has(chatId)) refs.set(chatId, { current: null });
    return refs.get(chatId);
  };

  // A chat is opened inside its app. `appId` is set for every chat the chat
  // route creates, but the document allows null, and there is nowhere to open
  // such a chat — send those to the list rather than to `/apps/null/c/…`.
  const chatLinkFor = chat => (chat.appId ? storedChatPath(chat.appId, chat.id) : '/chats');

  // Rename and delete answer in the shared list immediately and reconcile
  // afterwards. Waiting for the refetch would leave the old title — or the
  // deleted row — on screen for a round trip, and if that refetch fails the
  // hook keeps the list it already had, so the row would simply never go away.
  const handleRenameChat = useCallback(
    async (chatId, title) => {
      setRenamingChatId(null);
      setChatActionError(null);
      setChatActionStatus(null);
      patchChatInCache(chatId, { title, titleSetByUser: true });
      try {
        // The server normalizes the title (whitespace collapsed, length
        // capped), so show what it actually stored rather than what was typed.
        const result = await renameChat(chatId, title);
        if (typeof result?.title === 'string') {
          patchChatInCache(chatId, { title: result.title });
        }
        setChatActionStatus(t('chatHistory.renamed', 'Chat renamed'));
      } catch {
        setChatActionError(
          t('chatHistory.renameFailed', 'The chat could not be renamed. Please try again.')
        );
      }
      invalidateChatsCache();
    },
    [t]
  );

  // Runs in the same commit that removes the row, so it wins the race against
  // the focus trap's restore onto the now-detached button.
  useLayoutEffect(() => {
    if (!restoreRecentsFocusRef.current) return;
    restoreRecentsFocusRef.current = false;
    recentsRef.current?.focus();
  });

  /**
   * Get off a chat that has just been deleted.
   *
   * The sidebar sits next to the chat it deletes, so the row goes and the pane
   * keeps the conversation on screen — a transcript of something that no longer
   * exists, and a composer that would post the next message into a chat id the
   * store has forgotten. This leaves the chat's own URL for the app's, and
   * drops the id this tab holds for that app when it is the deleted one, so the
   * app opens on a new chat rather than resolving straight back to this one.
   *
   * Only what this tab is actually showing is touched: deleting some other app's
   * chat from the sidebar leaves the chat in front of the user alone.
   *
   * @param {Object} chat - The chat that was deleted.
   * @returns {void}
   */
  const leaveDeletedChat = useCallback(
    chat => {
      if (!chat?.appId) return;
      if (readChatId(chat.appId) === chat.id) resetChatId(chat.appId);
      // Where the viewer is now, not where they were when they asked to
      // delete: they may have moved on while the delete was out.
      const pathname = pathnameRef.current;
      // `replace`, so Back does not return to a chat that is gone.
      if (pathname === `/apps/${chat.appId}/c/${chat.id}`) {
        navigate(`/apps/${chat.appId}`, { replace: true });
      } else if (isAgentId(chat.appId) && pathname === `/agents/${chat.appId}/chats/${chat.id}`) {
        navigate(`/agents/${chat.appId}/chats/new`, { replace: true });
      }
    },
    [navigate]
  );

  const requestDeleteChat = useCallback(
    (e, chat) => {
      e.preventDefault();
      e.stopPropagation();
      // The mobile drawer is a focus-trapped modal of its own; leaving it open
      // behind the confirmation would put two traps on the same Tab key.
      onMobileClose();
      setConfirmDialog({
        title: t('chatHistory.deleteTitle', 'Delete chat'),
        message: t('chatHistory.deleteMessage', {
          title: chat.title || untitledChatLabel,
          defaultValue:
            'Delete “{{title}}”? The conversation and everything in it is removed for good.'
        }),
        confirmLabel: t('common.delete', 'Delete'),
        danger: true,
        onConfirm: async () => {
          setConfirmDialog(null);
          setChatActionError(null);
          setChatActionStatus(null);
          removeChatFromCache(chat.id);
          try {
            await deleteChat(chat.id);
            restoreRecentsFocusRef.current = true;
            setChatActionStatus(t('chatHistory.deleted', 'Chat deleted'));
            leaveDeletedChat(chat);
          } catch {
            setChatActionError(
              t('chatHistory.deleteFailed', 'The chat could not be deleted. Please try again.')
            );
          }
          // Either way: on success this reconciles with the server, on failure
          // it puts the chat that is still there back.
          invalidateChatsCache();
        }
      });
    },
    [t, untitledChatLabel, onMobileClose, leaveDeletedChat]
  );

  // `/apps/:appId/c/:chatId` matches the app row's prefix test as well as the
  // Recents row for that exact chat. `aria-current="page"` names *the* current
  // page, so the broader match yields: hearing "current page" on two links
  // with different hrefs tells a screen-reader user nothing.
  const isOnStoredChatRoute = /^\/apps\/[^/]+\/c\//.test(location.pathname);

  const isOnPrompts = location.pathname.startsWith('/prompts');
  const isOnChats = location.pathname.startsWith('/chats');
  const isOnTasks = location.pathname.startsWith(SCHEDULED_PATH);
  const isOnAgents =
    location.pathname === AGENTS_PATH || location.pathname.startsWith(`${AGENTS_PATH}/`);
  const agentsLabel = t('sidebar.agents', 'Agents');
  const isOnProjects = location.pathname.startsWith('/projects');
  const isOnActivity = location.pathname.startsWith('/activity');
  // Workflows: one entry with no count (Activity counts what waits).
  const workflowsEnabled = featureFlags.isEnabled('workflows', true);
  const isOnWorkflows = location.pathname.startsWith('/workflows');
  const workflowsLabel = t('sidebar.workflows', 'Workflows');
  const activityLabel = t('sidebar.activity', 'Activity');
  const needsYouCount = activityCounts?.needsYou ?? 0;
  const runningCount = activityCounts?.running ?? 0;
  // The name says both numbers; without an answer from the server it says none.
  const activityNumbers = activityCounts
    ? `(${t('activity.badge.needsYou', '{{count}} need you', {
        count: needsYouCount
      })}, ${t('activity.badge.running', '{{count}} running', { count: runningCount })})`
    : null;
  const activityName = activityNumbers ? `${activityLabel} ${activityNumbers}` : activityLabel;

  const isOnIFinderSearch = location.pathname === '/search';
  const ifinderSearchLabel = t('sidebar.ifinderSearch', 'Document search');
  const projectsLabel = t('sidebar.projects', 'Projects');
  const tasksLabel = t('sidebar.tasks', 'Scheduled');
  const unseenTasksLabel =
    unseenTaskRuns > 0
      ? t('sidebar.unseenBadge', '{{count}} new', { count: unseenTaskRuns })
      : null;
  const isOnApps = location.pathname === '/apps';

  const linkIconFor = url => {
    if (/^https?:\/\//.test(url)) return 'external-link';
    if (url.startsWith('mailto:')) return 'mail';
    if (url.startsWith('/prompts')) return 'sparkles';
    if (url.startsWith('/pages/')) return 'document';
    if (url === '/') return 'home';
    return 'link';
  };

  // Header links from config (CMS pages, prompts, external), excluding entries
  // already represented by dedicated buttons. Feature gating + page access apply.
  const configuredLinks = useMemo(() => {
    const links = uiConfig?.header?.links;
    if (!Array.isArray(links)) return [];
    return links.filter(link => {
      if (!link?.url) return false;
      if (link.url === '/' || link.url === '/apps') return false;
      // The Workflows entry has its own place in the sidebar.
      if (link.url === '/workflows' && workflowsEnabled) return false;
      if (link.url.startsWith('/prompts') && !promptsEnabled) return false;
      const featureId = FEATURE_ROUTES[link.url];
      if (featureId && !featureFlags.isEnabled(featureId, true)) return false;
      return canAccessLink(link, { uiConfig, isAuthenticated, user });
    });
  }, [uiConfig, featureFlags, isAuthenticated, user, promptsEnabled, workflowsEnabled]);

  // The library is a place of the product, so it keeps its own row. The other
  // links, also one to a filtered library (`/prompts?…`), fold into one row once there are more than a few of them.
  const isLibraryLink = link => link.url === '/prompts';
  const libraryLinks = configuredLinks.filter(isLibraryLink);
  const otherLinks = configuredLinks.filter(link => !isLibraryLink(link));
  const foldLinks = otherLinks.length > MAX_UNFOLDED_LINKS;
  const isExternalLink = url => /^https?:\/\//.test(url) || url.startsWith('mailto:');
  const isActiveLink = link =>
    !isExternalLink(link.url) && isActivePath(location.pathname, link.url);
  const isOnFoldedLink = foldLinks && otherLinks.some(isActiveLink);
  const linksShown = linksOpen ?? isOnFoldedLink;
  // Folding the group on one of its pages holds for that visit only.
  useEffect(() => {
    if (!isOnFoldedLink) setLinksOpen(prev => (prev === false ? null : prev));
  }, [isOnFoldedLink]);
  const moreLinksLabel = t('sidebar.moreLinks', 'More links');
  const linksGroupId = useId();

  const logoSrc = uiConfig?.header?.logo?.url ? buildAssetUrl(uiConfig.header.logo.url) : null;
  const logoAlt =
    localizeUiText(uiConfig?.header?.logo?.alt, currentLanguage, t) ||
    t('product.nameShort', 'iHub');
  // Vendor tagline is only shown when configured (no hard-coded vendor name).
  const tagline = uiConfig?.header?.tagline
    ? resolveTranslationRefs(getLocalizedContent(uiConfig.header.tagline, currentLanguage), t)
    : null;

  // Plain render helper (not a nested component) to avoid remounting on render.
  const renderBrandMark = size =>
    logoSrc ? (
      <img
        src={logoSrc}
        alt={logoAlt}
        className="object-contain"
        style={{ width: size, height: size }}
      />
    ) : (
      <IHubLogo size={size} />
    );

  const favLabel = fav =>
    fav
      ? t('pages.appsList.unfavorite', 'Remove from favorites')
      : t('pages.appsList.favorite', 'Add to favorites');

  // ---- Collapsed rail (desktop only) ----
  const rail = (
    <aside
      data-f6-region="sidebar"
      className="max-md:hidden flex w-18 flex-none flex-col items-center gap-1.5 bg-sunken border-r border-line py-4"
      aria-label={sidebarLabel}
    >
      {!hosted && (
        <Link
          to="/"
          title={t('sidebar.home', 'Home')}
          aria-label={t('sidebar.home', 'Home')}
          className="mb-1 rounded-lg p-0.5 hover:bg-sunken-hover transition-colors"
        >
          {renderBrandMark(28)}
        </Link>
      )}

      <button
        ref={expandButtonRef}
        title={t('sidebar.expand', 'Expand sidebar')}
        aria-label={t('sidebar.expand', 'Expand sidebar')}
        onClick={toggleCollapsed}
        className={railItemClass(false)}
      >
        <Icon name="chevron-right" size="md" />
      </button>

      {notificationsEnabled && <NotificationBell variant="rail" />}

      <Link
        to={START_PAGE_PATH}
        title={t('sidebar.newChat', 'New chat')}
        aria-label={t('sidebar.newChat', 'New chat')}
        className="w-10 h-10 flex items-center justify-center rounded-xl bg-primary text-white hover:bg-primary-hover transition-colors"
      >
        <Icon name="plus" size="md" />
      </Link>

      <CreateMenu variant="rail" />

      <button
        title={searchLabel}
        aria-label={searchLabel}
        onClick={() => {
          expandFromRail();
          setSearchOpen(true);
        }}
        className={railItemClass(false)}
      >
        <Icon name="search" size="md" />
      </button>

      {/* Only the destinations scroll, so the account controls below stay in
          reach however many there are. The create menu above opens beside the
          rail and must not sit in a scrolling box, which would cut it off. */}
      <nav
        aria-label={navigationLabel}
        className="flex flex-1 min-h-0 w-full flex-col items-center gap-1.5 overflow-y-auto overflow-x-hidden py-1 [scrollbar-width:thin] *:flex-none"
        data-testid="sidebar-rail-nav"
      >
        {activityEntry && (
          <Link
            to="/activity"
            title={activityName}
            aria-label={activityName}
            aria-current={isOnActivity ? 'page' : undefined}
            className={`relative ${railItemClass(isOnActivity)}`}
            data-testid="sidebar-activity-rail"
          >
            <Icon name="inbox" size="md" />
            {needsYouCount > 0 ? (
              <span
                className={
                  'absolute -top-0.5 -right-0.5 min-w-[1.125rem] h-[1.125rem] px-1 flex items-center justify-center rounded-full bg-amber-700 text-white text-xs font-semibold ring-2 ring-sunken' /* palette-ok: needs-you count badge amber-700 fill with white text in both modes; bg-warning turns amber-400 in dark */
                }
                aria-hidden="true"
              >
                {needsYouCount}
              </span>
            ) : runningCount > 0 ? (
              <span
                className={
                  'absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-indigo-500 ring-2 ring-sunken' /* palette-ok: running dot primary-500 in both modes; no fill token for it (ring-focus has the value but not the role) */
                }
                aria-hidden="true"
              />
            ) : null}
          </Link>
        )}

        <Link
          to="/apps"
          title={t('sidebar.browseApps', 'Browse all apps')}
          aria-label={t('sidebar.browseApps', 'Browse all apps')}
          aria-current={isOnApps ? 'page' : undefined}
          className={railItemClass(isOnApps)}
        >
          <Icon name="home" size="md" />
        </Link>

        {workflowsEnabled && (
          <Link
            to="/workflows"
            title={workflowsLabel}
            aria-label={workflowsLabel}
            aria-current={isOnWorkflows ? 'page' : undefined}
            className={railItemClass(isOnWorkflows)}
            data-testid="sidebar-workflows-rail"
          >
            <Icon name="workflow" size="md" />
          </Link>
        )}

        {/* Collapsing must not lose the history: the rail carries the same
            "All chats" destination the expanded Recents section ends with, and
            the dot stands in for its unseen badge. */}
        {chatsEnabled && (
          <Link
            to="/chats"
            title={allChatsLabel}
            aria-label={unseenLabel ? `${allChatsLabel} (${unseenLabel})` : allChatsLabel}
            aria-current={isOnChats ? 'page' : undefined}
            className={`relative ${railItemClass(isOnChats)}`}
          >
            <Icon name="clock" size="md" />
            {unseenChatCount > 0 && (
              <span
                className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-indigo-500 ring-2 ring-gray-50 dark:ring-gray-900"
                aria-hidden="true"
              />
            )}
          </Link>
        )}

        {tasksEnabled && (
          <Link
            to={SCHEDULED_PATH}
            title={tasksLabel}
            aria-label={unseenTasksLabel ? `${tasksLabel} (${unseenTasksLabel})` : tasksLabel}
            aria-current={isOnTasks ? 'page' : undefined}
            className={`relative ${railItemClass(isOnTasks)}`}
          >
            <Icon name="calendar" size="md" />
            {unseenTaskRuns > 0 && (
              <span
                className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-indigo-500 ring-2 ring-gray-50 dark:ring-gray-900"
                aria-hidden="true"
              />
            )}
          </Link>
        )}

        {agentsEnabled && (
          <Link
            to={AGENTS_PATH}
            title={agentsLabel}
            aria-label={agentsLabel}
            aria-current={isOnAgents ? 'page' : undefined}
            className={railItemClass(isOnAgents)}
            data-testid="sidebar-agents-rail"
          >
            <Icon name="cpu-chip" size="md" />
          </Link>
        )}

        {projectsEnabled && (
          <Link
            to="/projects"
            title={projectsLabel}
            aria-label={projectsLabel}
            aria-current={isOnProjects ? 'page' : undefined}
            className={railItemClass(isOnProjects)}
          >
            <Icon name="folder" size="md" />
          </Link>
        )}

        {ifinderSearchEnabled && (
          <Link
            to="/search"
            title={ifinderSearchLabel}
            aria-label={ifinderSearchLabel}
            aria-current={isOnIFinderSearch ? 'page' : undefined}
            className={railItemClass(isOnIFinderSearch)}
          >
            <Icon name="document-search" size="md" />
          </Link>
        )}

        {/* The library: prompts, and skills when that feature is on. */}
        {promptsEnabled && (
          <Link
            to="/prompts"
            title={t('sidebar.library', 'Library')}
            aria-label={t('sidebar.library', 'Library')}
            aria-current={isOnPrompts ? 'page' : undefined}
            className={railItemClass(isOnPrompts)}
          >
            <Icon name="sparkles" size="md" />
          </Link>
        )}

        {foldLinks ? (
          <button
            title={moreLinksLabel}
            aria-label={moreLinksLabel}
            onClick={() => {
              focusLinksRef.current = true;
              expandFromRail();
              setLinksOpen(true);
            }}
            className={railItemClass(isOnFoldedLink)}
            data-testid="sidebar-more-links-rail"
          >
            <Icon name="link" size="md" />
          </button>
        ) : (
          otherLinks.map(link => {
            const label = getLocalizedContent(link.name, currentLanguage) || link.url;
            const active = isActiveLink(link);
            return isExternalLink(link.url) ? (
              <a
                key={link.url}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                title={label}
                aria-label={label}
                className={railItemClass(false)}
              >
                <Icon name={linkIconFor(link.url)} size="md" />
              </a>
            ) : (
              <Link
                key={link.url}
                to={link.url}
                title={label}
                aria-label={label}
                aria-current={active ? 'page' : undefined}
                className={railItemClass(active)}
              >
                <Icon name={linkIconFor(link.url)} size="md" />
              </Link>
            );
          })
        )}

        <div className="w-8 h-px bg-track my-1" aria-hidden="true" />

        {railApps.map(app => {
          const name = getLocalizedContent(app.name, currentLanguage) || app.id;
          return (
            <Link
              key={app.id}
              to={`/apps/${app.id}`}
              title={name}
              aria-label={name}
              className="w-10 h-10 flex items-center justify-center rounded-xl text-white transition hover:brightness-110"
              style={{ backgroundColor: app.color || '#4f46e5' }}
            >
              <Icon name={app.icon} size="md" />
            </Link>
          );
        })}
      </nav>

      {!hosted && (
        <>
          {uiConfig?.header?.languageSelector?.enabled !== false && (
            <LanguageSelector variant="sidebar" />
          )}
          <DarkModeToggle variant="sidebar" className="mb-1" />
          <UserAuthMenu variant="sidebar" collapsed className="flex justify-center" />
        </>
      )}
    </aside>
  );

  // ---- Expanded content (shared by desktop-expanded and mobile drawer) ----
  const closeLabel = mobileOpen
    ? t('sidebar.closeMenu', 'Close navigation')
    : t('sidebar.collapse', 'Collapse sidebar');

  const renderLinkItem = link => (
    <NavItem
      key={link.url}
      icon={linkIconFor(link.url)}
      label={getLocalizedContent(link.name, currentLanguage) || link.url}
      to={link.url}
      external={isExternalLink(link.url)}
      onClick={onMobileClose}
      active={isActiveLink(link)}
    />
  );

  const expandedContent = (
    <>
      {/* Header */}
      <div className="px-4 pt-4 pb-0 flex items-center gap-2.5">
        {hosted ? (
          // The host's app bar carries the brand; the collapse button stays on the right.
          <span className="flex-1" aria-hidden="true" />
        ) : (
          <Link
            to="/"
            onClick={onMobileClose}
            title={t('sidebar.home', 'Home')}
            className="flex items-center gap-2.5 flex-1 min-w-0 rounded-lg -ml-1 pl-1 py-1 hover:bg-sunken-hover transition-colors text-left"
          >
            <span className="flex-none">{renderBrandMark(30)}</span>
            <span className="flex-1 min-w-0 leading-tight">
              <BrandTitle
                uiConfig={uiConfig}
                currentLanguage={currentLanguage}
                className="block text-base text-fg truncate"
              />
              {tagline && (
                <span className="block text-xs text-fg-muted tracking-wide truncate">
                  {tagline}
                </span>
              )}
            </span>
          </Link>
        )}
        {/* The bell; on a phone it is in the top bar, outside the drawer. */}
        {notificationsEnabled && !mobileOpen && <NotificationBell />}
        {/* Collapse on desktop, close on mobile */}
        <button
          ref={mobileOpen ? undefined : collapseButtonRef}
          title={closeLabel}
          aria-label={closeLabel}
          onClick={() => {
            if (mobileOpen) onMobileClose();
            else toggleCollapsed();
          }}
          className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:bg-sunken-hover hover:text-fg-muted-strong transition-colors flex-none"
        >
          <Icon name={mobileOpen ? 'x' : 'chevron-left'} size="sm" />
        </button>
      </div>

      {/* New chat + search */}
      <div className="px-4 pt-3.5 pb-1 flex gap-2">
        <Link
          to={START_PAGE_PATH}
          onClick={onMobileClose}
          className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-sm font-semibold transition-colors"
        >
          <Icon name="plus" size="sm" />
          {t('sidebar.newChat', 'New chat')}
        </Link>
        <CreateMenu variant="expanded" onNavigate={onMobileClose} />
        <button
          onClick={() => {
            setSearchOpen(s => !s);
            if (searchOpen) setSearch('');
          }}
          title={searchLabel}
          aria-label={searchLabel}
          aria-expanded={searchOpen}
          className={`w-11 flex items-center justify-center rounded-xl border transition-colors ${
            searchOpen
              ? 'border-indigo-300 dark:border-indigo-700 bg-primary-subtle text-primary-fg'
              : 'border-line bg-bg text-gray-500 hover:bg-gray-50 dark:hover:bg-gray-800'
          }`}
        >
          <Icon name="search" size="sm" />
        </button>
      </div>

      {searchOpen && (
        <div className="px-4 pb-2">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">
              <Icon name="search" size="sm" />
            </span>
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={searchLabel}
              aria-label={searchLabel}
              autoFocus
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-indigo-200 dark:border-indigo-700 bg-surface text-sm outline-hidden focus:border-indigo-400 dark:text-fg"
            />
          </div>
        </div>
      )}

      {/* Scrollable middle */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col">
        {/* Nav items */}
        <nav className="px-2 pt-2 pb-1" aria-label={navigationLabel}>
          {activityEntry && (
            <NavItem
              icon="inbox"
              label={activityLabel}
              srText={activityNumbers}
              to="/activity"
              onClick={onMobileClose}
              active={isOnActivity}
              badge={needsYouCount > 0 ? String(needsYouCount) : null}
              trailing={needsYouCount === 0 && runningCount > 0 ? <RunningGlyph /> : null}
              testId="sidebar-activity"
            />
          )}
          {workflowsEnabled && (
            <NavItem
              icon="workflow"
              label={workflowsLabel}
              to="/workflows"
              onClick={onMobileClose}
              active={isOnWorkflows}
              testId="sidebar-workflows"
            />
          )}
          {tasksEnabled && (
            <NavItem
              icon="calendar"
              label={tasksLabel}
              to={SCHEDULED_PATH}
              onClick={onMobileClose}
              active={isOnTasks}
              badge={unseenTasksLabel}
            />
          )}
          {agentsEnabled && (
            <NavItem
              icon="cpu-chip"
              label={agentsLabel}
              to={AGENTS_PATH}
              onClick={onMobileClose}
              active={isOnAgents}
              testId="sidebar-agents"
            />
          )}
          {projectsEnabled && (
            <NavItem
              icon="folder"
              label={projectsLabel}
              to="/projects"
              onClick={onMobileClose}
              active={isOnProjects}
            />
          )}
          {ifinderSearchEnabled && (
            <NavItem
              icon="document-search"
              label={ifinderSearchLabel}
              to="/search"
              onClick={onMobileClose}
              active={isOnIFinderSearch}
            />
          )}
          {libraryLinks.map(renderLinkItem)}
          {!foldLinks && otherLinks.map(renderLinkItem)}
          {foldLinks && (
            <>
              <button
                ref={linksButtonRef}
                type="button"
                onClick={() => setLinksOpen(!linksShown)}
                aria-expanded={linksShown}
                aria-controls={linksShown ? linksGroupId : undefined}
                className="flex items-center gap-3 w-full px-3 py-2 rounded-lg text-sm font-medium text-left text-fg-secondary hover:bg-sunken-hover transition-colors"
                data-testid="sidebar-more-links"
              >
                <Icon name="link" size="sm" className="text-fg-muted" />
                <span className="flex-1 min-w-0 truncate">{moreLinksLabel}</span>
                <Icon
                  name="chevron-down"
                  size="sm"
                  className={`text-fg-muted transition-transform duration-150 ${
                    linksShown ? '' : '-rotate-90'
                  }`}
                />
              </button>
              {linksShown && (
                <div id={linksGroupId} role="group" aria-label={moreLinksLabel} className="pl-4">
                  {otherLinks.map(renderLinkItem)}
                </div>
              )}
            </>
          )}
        </nav>

        {/* Apps section */}
        <SectionHeader
          label={t('sidebar.apps', 'Apps')}
          open={appsOpen}
          onToggle={() => setAppsOpen(o => !o)}
          all={{
            to: '/apps',
            text:
              apps.length > 1
                ? t('sidebar.allCount', 'All {{count}}', { count: apps.length })
                : t('sidebar.all', 'All'),
            label:
              apps.length > 1
                ? t('sidebar.allAppsCount', 'All {{count}} apps', { count: apps.length })
                : t('sidebar.allApps', 'All apps'),
            active: isOnApps,
            onClick: onMobileClose,
            testId: 'sidebar-all-apps'
          }}
        />
        {appsOpen && (
          <div className="px-2 pb-2">
            {sidebarApps.length === 0 && (
              <p className="text-xs text-fg-muted px-3 py-1">
                {appsLoading
                  ? t('sidebar.loadingApps', 'Loading…')
                  : appsError && apps.length === 0
                    ? t('sidebar.appsUnavailable', 'Apps could not be loaded')
                    : apps.length === 0
                      ? getLocalizedContent(uiConfig?.errorPages?.noApps?.title, currentLanguage) ||
                        t('sidebar.noApps', 'No apps available')
                      : t('sidebar.noAppsMatch', 'No apps match')}
              </p>
            )}
            {sidebarApps.map(app => {
              const name = getLocalizedContent(app.name, currentLanguage) || app.id;
              const fav = isFavorite(app.id);
              const isActive =
                location.pathname === `/apps/${app.id}` ||
                location.pathname.startsWith(`/apps/${app.id}/`);
              return (
                <div
                  key={app.id}
                  className={`flex items-center rounded-lg transition-colors ${
                    isActive ? 'bg-nav-active' : 'hover:bg-sunken-hover'
                  }`}
                >
                  <Link
                    to={`/apps/${app.id}`}
                    onClick={onMobileClose}
                    title={name}
                    aria-current={isActive && !isOnStoredChatRoute ? 'page' : undefined}
                    // The active fill and its text are a token pair, derived
                    // together from a customised page colour (docs/design-tokens.md).
                    className={`flex-1 flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-sm font-medium text-left min-w-0 ${
                      isActive ? 'text-fg-nav-active' : 'text-fg-secondary'
                    }`}
                  >
                    <span
                      className="w-6 h-6 rounded-lg flex items-center justify-center flex-none text-white"
                      style={{ backgroundColor: app.color || '#4f46e5' }}
                    >
                      <Icon name={app.icon} size="sm" className="w-3.5 h-3.5" />
                    </span>
                    <span className="flex-1 truncate">{name}</span>
                  </Link>
                  <button
                    onClick={e => handleToggleFav(e, app.id)}
                    aria-pressed={fav}
                    aria-label={favLabel(fav)}
                    title={favLabel(fav)}
                    className="w-8 h-8 flex-none mr-1 rounded-lg flex items-center justify-center hover:bg-track transition-colors"
                  >
                    <Icon
                      name="star"
                      size="sm"
                      className={fav ? 'text-amber-500' : 'text-fg-muted'}
                      solid={fav}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Recents section — the viewer's stored chats */}
        {chatsEnabled && (
          <>
            <SectionHeader
              label={t('sidebar.recents', 'Recents')}
              badge={unseenLabel}
              open={recentsOpen}
              onToggle={() => setRecentsOpen(o => !o)}
              all={{
                to: '/chats',
                text: t('sidebar.all', 'All'),
                label: allChatsLabel,
                active: isOnChats,
                onClick: onMobileClose,
                testId: 'sidebar-all-chats'
              }}
            />
            {recentsOpen && (
              // `tabIndex={-1}` so deleting a row has somewhere to put the
              // focus the removed button was holding.
              <div ref={recentsRef} tabIndex={-1} className="px-2 pb-2 outline-hidden">
                {/* A count of 0 hides the rows on purpose, so there is no
                    empty state to explain — the heading keeps its "All chats" link. */}
                {sidebarChatsCount > 0 && recentChats.length === 0 && (
                  <p className="text-xs text-fg-muted px-3 py-1">
                    {chatsLoading
                      ? t('sidebar.loadingChats', 'Loading…')
                      : chatsError && chats.length === 0
                        ? t('sidebar.chatsUnavailable', 'Chats could not be loaded')
                        : chats.length === 0
                          ? t('sidebar.noChats', 'No chats yet')
                          : t('sidebar.noChatsMatch', 'No chats match')}
                  </p>
                )}
                {recentChats.map(chat => {
                  const to = chatLinkFor(chat);
                  const isActive = location.pathname === to;
                  const title = chat.title || untitledChatLabel;
                  return (
                    <div
                      key={chat.id}
                      className={`group flex items-center rounded-lg transition-colors ${
                        isActive ? 'bg-nav-active' : 'hover:bg-sunken-hover'
                      }`}
                    >
                      {renamingChatId === chat.id ? (
                        <div className="flex-1 min-w-0 px-2 py-1">
                          <ChatTitleEditor
                            value={chat.title || ''}
                            onCommit={next => handleRenameChat(chat.id, next)}
                            onCancel={() => setRenamingChatId(null)}
                            returnFocusRef={renameButtonRefFor(chat.id)}
                            className="text-[0.8125rem]"
                          />
                        </div>
                      ) : (
                        <>
                          {/* Stays a link so middle-click and open-in-new-tab
                              still work; the row actions are siblings, never
                              nested inside it. */}
                          <Link
                            to={to}
                            onClick={onMobileClose}
                            title={title}
                            aria-current={isActive ? 'page' : undefined}
                            // Paired fill and text of the active row (bg-nav-active).
                            className={`flex-1 flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-sm text-left min-w-0 ${
                              isActive ? 'text-fg-nav-active' : 'text-fg-secondary'
                            }`}
                          >
                            <span
                              className="w-5 h-5 rounded-md flex items-center justify-center flex-none text-white"
                              style={{ backgroundColor: chat.appColor }}
                            >
                              <Icon name={chat.appIcon} size="sm" className="w-3 h-3" />
                            </span>
                            <span className="flex-1 truncate text-[0.8125rem]">{title}</span>
                            {chat.status === 'running' && (
                              <span
                                role="img"
                                aria-label={runningHint}
                                title={runningHint}
                                className="w-3 h-3 rounded-full border-2 border-line-control border-t-indigo-500 dark:border-t-indigo-400 animate-spin motion-reduce:animate-none flex-none"
                              />
                            )}
                            {chat.hasUnseenActivity && (
                              <span
                                role="img"
                                aria-label={unseenHint}
                                title={unseenHint}
                                className="w-1.5 h-1.5 rounded-full bg-indigo-500 flex-none"
                              />
                            )}
                          </Link>
                          <button
                            ref={renameButtonRefFor(chat.id)}
                            onClick={e => {
                              e.preventDefault();
                              e.stopPropagation();
                              setChatActionError(null);
                              setRenamingChatId(chat.id);
                            }}
                            aria-label={t('chatHistory.rename', 'Rename chat')}
                            title={t('chatHistory.rename', 'Rename chat')}
                            className="w-7 h-7 flex-none rounded-lg flex items-center justify-center text-fg-muted opacity-0 max-md:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 hover:bg-track transition-colors"
                          >
                            <Icon name="pencil" size="sm" className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={e => requestDeleteChat(e, chat)}
                            aria-label={t('chatHistory.delete', 'Delete chat')}
                            title={t('chatHistory.delete', 'Delete chat')}
                            className="w-7 h-7 flex-none mr-1 rounded-lg flex items-center justify-center text-fg-muted opacity-0 max-md:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 hover:bg-track hover:text-red-600 dark:hover:text-red-400 transition-colors"
                          >
                            <Icon name="trash" size="sm" className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Account section (the host has its own in the hosted mode) */}
      {!hosted && (
        <div className="border-t border-gray-100 dark:border-gray-800 px-2 py-2 flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <UserAuthMenu variant="sidebar" />
          </div>
          {uiConfig?.header?.languageSelector?.enabled !== false && (
            <LanguageSelector variant="sidebar" />
          )}
          <DarkModeToggle variant="sidebar" />
        </div>
      )}
    </>
  );

  return (
    <>
      {/* Desktop sidebar */}
      {isDesktop &&
        (collapsed ? (
          rail
        ) : (
          <aside
            data-f6-region="sidebar"
            className="max-md:hidden flex w-71 flex-none flex-col bg-sunken border-r border-line"
            aria-label={sidebarLabel}
          >
            {expandedContent}
          </aside>
        ))}

      {/* Mobile drawer */}
      {!isDesktop && mobileOpen && (
        <div
          className="md:hidden fixed inset-0 z-40"
          role="dialog"
          aria-modal="true"
          aria-label={navigationLabel}
        >
          <div
            className="absolute inset-0 bg-black/50"
            onClick={onMobileClose}
            aria-hidden="true"
          />
          <aside
            ref={drawerRef}
            className="absolute inset-y-0 left-0 w-71 max-w-[85vw] flex flex-col bg-sunken border-r border-line shadow-xl"
            aria-label={sidebarLabel}
          >
            {expandedContent}
          </aside>
        </div>
      )}

      {/* Outside both variants so the confirmation survives a collapse and is
          never nested in the drawer's own focus trap. */}
      <ConfirmDialog
        isOpen={!!confirmDialog}
        {...confirmDialog}
        onDeny={() => setConfirmDialog(null)}
      />

      {/* Out here for the same reason. Deleting from the mobile drawer closes
          it before the confirmation opens — two focus traps on one Tab key is
          worse — so an error rendered inside the Recents section was unmounted
          before it could ever be read, and then replayed the next time the
          drawer opened. */}
      <span role="status" aria-live="polite" className="sr-only">
        {chatActionStatus}
      </span>
      {chatActionError && (
        <div
          role="alert"
          className="fixed bottom-4 left-4 z-50 max-w-xs rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-xs text-red-800 dark:text-red-200 shadow-lg"
        >
          {chatActionError}
        </div>
      )}
    </>
  );
}
