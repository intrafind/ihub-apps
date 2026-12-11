// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useUIConfig } from '../../contexts/UIConfigContext';
import useApps from '../../hooks/useApps';
import useChats, {
  invalidateChatsCache,
  patchChatInCache,
  removeChatFromCache,
  useChatPersistence
} from '../../hooks/useChats';
import useFavorites from '../../hooks/useFavorites';
import useRecentAppIds from '../../hooks/useRecentAppIds';
import Icon from '../Icon';
import ConfirmDialog from '../ConfirmDialog';
import CreateMenu from '../CreateMenu';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { rankAppShortcuts, readAppShortcutConfig } from '../../../utils/appShortcuts';
import { START_PAGE_PATH } from '../../../utils/homePage';
import { readChatId, resetChatId } from '../../../utils/chatId';
import { isActivePath } from '../../../utils/pathUtils';
import { CHAT_GROUPS, chatRecencyGroup } from '../../../utils/chatGroups';
import { deleteChat, renameChat } from '../../../api';
import ChatTitleEditor from '../../../features/chat/components/ChatTitleEditor';
import { ACTIVE_MARKER, ACTIVE_ROW_WEIGHT } from './navStyles';
import useRailItems, { useConfiguredLinks } from './useRailItems';
import { isExternalLink } from './areas';

const FAVORITE_APPS_KEY = 'ihub_favorite_apps';

/** Row actions stay visible where there is no hover (touch screens). */
const ROW_ACTION_VISIBILITY =
  'opacity-0 [@media(hover:none)]:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100';

/** A collapsible section heading of the panel ("Apps", "Recents"). */
function SectionHeader({ label, badge = null, open, onToggle }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex items-center gap-1.5 w-full px-4 py-2 text-left"
      aria-expanded={open}
    >
      <Icon
        name="chevron-down"
        size="sm"
        className={`text-fg-muted transition-transform duration-150 ${open ? '' : '-rotate-90'}`}
      />
      <span className="text-xs font-bold tracking-widest uppercase text-fg-muted">{label}</span>
      {badge && (
        <span className="text-xs font-semibold text-primary-fg bg-primary-subtle rounded px-1.5">
          {badge}
        </span>
      )}
    </button>
  );
}

/**
 * The rail's area items as panel rows, for the hosted mode, where the host's
 * rail replaces iHub's: Projects, Scheduled tasks (with the number of new runs)
 * and Library, each only where its feature is on for the viewer.
 *
 * @param {Object} props
 * @param {string} [props.area] - The current area.
 * @param {() => void} props.onNavigate
 * @returns {JSX.Element|null}
 */
function AreaLinks({ area, onNavigate }) {
  const { primary, bottom } = useRailItems(area);
  const newRuns = bottom.find(item => item.id === 'notifications')?.badge || null;
  const items = primary.filter(item => ['projects', 'tasks', 'library'].includes(item.id));
  if (items.length === 0) return null;
  return (
    <ul className="px-2 pb-1" data-testid="chat-panel-areas">
      {items.map(item => {
        const badge = item.id === 'tasks' ? newRuns : null;
        return (
          <li key={item.id}>
            <Link
              to={item.to}
              onClick={onNavigate}
              aria-current={item.active ? 'page' : undefined}
              className={`flex items-center gap-3 w-full px-3 py-2 rounded-lg text-sm transition-colors text-left ${
                item.active
                  ? `bg-primary-subtle text-primary-fg ${ACTIVE_ROW_WEIGHT} ${ACTIVE_MARKER}`
                  : 'font-medium text-fg-secondary hover:bg-sunken-hover'
              }`}
            >
              <Icon
                name={item.icon}
                size="sm"
                className={item.active ? 'text-primary-fg' : 'text-fg-muted'}
              />
              <span className="flex-1 min-w-0 truncate">{item.label}</span>
              {badge && (
                <span className="text-xs font-semibold text-primary-fg bg-primary-subtle rounded px-1.5">
                  <span className="sr-only">, </span>
                  {badge}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The Chat panel of the shell (concept "AreaPanel", Chat area): New chat and
 * Create, the search over apps and chats, the favourite and featured apps,
 * the recent chats grouped by date, All chats, and the internal links an admin
 * configured (`ui.json` `header.links`).
 *
 * Home, Projects, Library and the other pages show this panel too until they
 * get panels of their own.
 *
 * @param {Object} props
 * @param {() => void} [props.onNavigate] - Called when a link was followed (closes the drawer or the overlay).
 * @param {string} [props.area] - The current area (marks the current area link).
 * @param {boolean} [props.withRailLinks=false] - The rail is hidden (the hosted mode): list what
 *   it would have offered, the gated areas (Projects, Scheduled tasks with its new runs, Library)
 *   and the external links.
 * @returns {JSX.Element}
 */
export default function ChatPanel({ onNavigate = () => {}, area, withRailLinks = false }) {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const { uiConfig } = useUIConfig();
  const location = useLocation();
  const navigate = useNavigate();
  const { internal, external } = useConfiguredLinks();
  const configuredLinks = withRailLinks ? [...internal, ...external] : internal;

  const { apps, loading: appsLoading, error: appsError } = useApps();
  // Durable chats. The capability — a store is configured and this viewer can
  // own chats — is the gate for every part of the history UI; the hook is inert
  // and issues no request when it is off.
  const chatsEnabled = useChatPersistence();
  const { chats, loading: chatsLoading, error: chatsError, hasMore: hasMoreChats } = useChats();
  const { favorites: favoriteAppIds, isFavorite, toggleFavorite } = useFavorites(FAVORITE_APPS_KEY);

  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef(null);
  // The user opened the search with its button: move the focus into the field
  // (instead of autoFocus, which would also fire on a remount).
  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);
  const [search, setSearch] = useState('');
  const [appsOpen, setAppsOpen] = useState(true);
  const [recentsOpen, setRecentsOpen] = useState(true);
  const [renamingChatId, setRenamingChatId] = useState(null);
  const [chatActionError, setChatActionError] = useState(null);
  // A row simply vanishing is nothing a screen reader reports: say it.
  const [chatActionStatus, setChatActionStatus] = useState(null);
  // Deleting a row unmounts the focused button in the same commit the
  // confirmation is torn down; the focus goes to the Recents list instead.
  const recentsRef = useRef(null);
  const restoreRecentsFocusRef = useRef(false);
  const [confirmDialog, setConfirmDialog] = useState(null);

  // Without chat history the search only covers apps — say so.
  const searchLabel = chatsEnabled
    ? t('sidebar.searchChatsApps', 'Search chats & apps')
    : t('sidebar.searchApps', 'Search apps');
  const allChatsLabel = t('sidebar.allChats', 'All chats');
  const untitledChatLabel = t('chatHistory.untitled', 'Untitled chat');
  const unseenHint = t('chatHistory.unseenHint', 'This chat answered while you were away');
  const runningHint = t('chatHistory.runningHint', 'This chat is still working on an answer');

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
  // Only the `recent` mode needs the list, and it stays live (the panel is mounted once).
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

  const panelApps = useMemo(() => {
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

  const appsById = useMemo(() => new Map(apps.map(app => [app.id, app])), [apps]);

  // `GET /api/chats` returns the stored document only, so the app's name,
  // colour and icon are joined here from the list the panel already holds.
  const recentChats = useMemo(() => {
    if (!chatsEnabled) return [];
    const q = search.trim().toLowerCase();
    const now = new Date();
    const decorated = chats.map(chat => {
      const app = appsById.get(chat.appId);
      return {
        ...chat,
        appName: (app && getLocalizedContent(app.name, currentLanguage)) || chat.appId || '',
        appColor: app?.color || '#4f46e5',
        appIcon: app?.icon || 'chat',
        group: chatRecencyGroup(chat.lastMessageAt || chat.updatedAt || chat.createdAt, now)
      };
    });
    const matched = q
      ? decorated.filter(
          c => (c.title || '').toLowerCase().includes(q) || c.appName.toLowerCase().includes(q)
        )
      : decorated;
    return matched.slice(0, sidebarChatsCount);
  }, [chatsEnabled, chats, appsById, currentLanguage, search, sidebarChatsCount]);

  // Recents by day: Today, Yesterday, Last 7 days, Older (the same buckets as All chats).
  const recentGroups = useMemo(
    () =>
      CHAT_GROUPS.map(group => ({
        group,
        items: recentChats.filter(chat => chat.group === group)
      })).filter(entry => entry.items.length > 0),
    [recentChats]
  );
  const groupLabel = group =>
    ({
      today: t('chatHistory.group.today', 'Today'),
      yesterday: t('chatHistory.group.yesterday', 'Yesterday'),
      last7days: t('chatHistory.group.last7days', 'Last 7 days'),
      older: t('chatHistory.group.older', 'Older')
    })[group] || group;

  const unseenChatCount = useMemo(
    () => chats.reduce((total, chat) => total + (chat.hasUnseenActivity ? 1 : 0), 0),
    [chats]
  );
  const unseenLabel =
    unseenChatCount > 0
      ? t('sidebar.unseenBadge', '{{count}} new', { count: unseenChatCount })
      : null;

  // One ref per row's Rename button, so ending an inline rename hands the
  // keyboard back to it (the button is remounted after the editor closes).
  const renameButtonRefsRef = useRef(new Map());
  const renameButtonRefFor = chatId => {
    const refs = renameButtonRefsRef.current;
    if (!refs.has(chatId)) refs.set(chatId, { current: null });
    return refs.get(chatId);
  };

  // A chat without an app has nowhere to open: send it to the list.
  const chatLinkFor = chat => (chat.appId ? `/apps/${chat.appId}/c/${chat.id}` : '/chats');

  // Rename and delete answer in the shared list immediately and reconcile afterwards.
  const handleRenameChat = useCallback(
    async (chatId, title) => {
      setRenamingChatId(null);
      setChatActionError(null);
      setChatActionStatus(null);
      patchChatInCache(chatId, { title, titleSetByUser: true });
      try {
        // The server normalizes the title: show what it stored.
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
   * Leaves a chat that has just been deleted: the open chat's URL goes to its
   * app's, and the tab's stored chat id of that app is dropped, so the app
   * opens on a new chat. Other chats on screen are left alone.
   *
   * @param {Object} chat - The deleted chat.
   * @returns {void}
   */
  const leaveDeletedChat = useCallback(
    chat => {
      if (!chat?.appId) return;
      if (readChatId(chat.appId) === chat.id) resetChatId(chat.appId);
      if (location.pathname === `/apps/${chat.appId}/c/${chat.id}`) {
        navigate(`/apps/${chat.appId}`, { replace: true });
      }
    },
    [location.pathname, navigate]
  );

  const requestDeleteChat = useCallback(
    (e, chat) => {
      e.preventDefault();
      e.stopPropagation();
      // A drawer is a focus-trapped modal of its own; two traps on one Tab key is worse.
      onNavigate();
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
          invalidateChatsCache();
        }
      });
    },
    [t, untitledChatLabel, onNavigate, leaveDeletedChat]
  );

  // `/apps/:appId/c/:chatId` matches the app row as well as the chat row; only
  // the chat row is "the current page".
  const isOnStoredChatRoute = /^\/apps\/[^/]+\/c\//.test(location.pathname);
  const isOnChats = location.pathname.startsWith('/chats');
  const isOnApps = location.pathname === '/apps' || location.pathname === '/apps/';

  const favLabel = fav =>
    fav
      ? t('pages.appsList.unfavorite', 'Remove from favorites')
      : t('pages.appsList.favorite', 'Add to favorites');

  const linkIconFor = url => {
    if (url.startsWith('/prompts')) return 'sparkles';
    if (url.startsWith('/pages/')) return 'document';
    return 'link';
  };

  const renderChatRow = chat => {
    const to = chatLinkFor(chat);
    const isActive = location.pathname === to;
    const title = chat.title || untitledChatLabel;
    return (
      <li
        key={chat.id}
        className={`group flex items-center rounded-lg transition-colors ${
          isActive ? `bg-primary-subtle ${ACTIVE_MARKER}` : 'hover:bg-sunken-hover'
        }`}
      >
        {renamingChatId === chat.id ? (
          <div className="flex-1 min-w-0 px-2 py-1">
            <ChatTitleEditor
              value={chat.title || ''}
              onCommit={next => handleRenameChat(chat.id, next)}
              onCancel={() => setRenamingChatId(null)}
              returnFocusRef={renameButtonRefFor(chat.id)}
              className="text-sm"
            />
          </div>
        ) : (
          <>
            {/* A link, so middle-click and open-in-new-tab work; the row
                actions are siblings, never nested inside it. */}
            <Link
              to={to}
              onClick={onNavigate}
              title={title}
              aria-current={isActive ? 'page' : undefined}
              className={`flex-1 flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-sm text-left min-w-0 ${
                isActive ? `text-primary-fg ${ACTIVE_ROW_WEIGHT}` : 'text-fg-secondary'
              }`}
            >
              <span
                className="w-5 h-5 rounded-md flex items-center justify-center flex-none text-white"
                style={{ backgroundColor: chat.appColor }}
              >
                <Icon name={chat.appIcon} size="sm" className="w-3 h-3" />
              </span>
              <span className="flex-1 truncate">{title}</span>
              {chat.status === 'running' && (
                <span
                  role="img"
                  aria-label={runningHint}
                  title={runningHint}
                  className="w-3 h-3 rounded-full border-2 border-line-control border-t-primary animate-spin motion-reduce:animate-none flex-none"
                />
              )}
              {chat.hasUnseenActivity && (
                <span
                  role="img"
                  aria-label={unseenHint}
                  title={unseenHint}
                  className="w-1.5 h-1.5 rounded-full bg-primary flex-none"
                />
              )}
            </Link>
            <button
              type="button"
              ref={renameButtonRefFor(chat.id)}
              onClick={e => {
                e.preventDefault();
                e.stopPropagation();
                setChatActionError(null);
                setRenamingChatId(chat.id);
              }}
              aria-label={t('chatHistory.rename', 'Rename chat')}
              title={t('chatHistory.rename', 'Rename chat')}
              className={`w-7 h-7 flex-none rounded-lg flex items-center justify-center text-fg-muted hover:bg-track transition-colors ${ROW_ACTION_VISIBILITY}`}
            >
              <Icon name="pencil" size="sm" className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={e => requestDeleteChat(e, chat)}
              aria-label={t('chatHistory.delete', 'Delete chat')}
              title={t('chatHistory.delete', 'Delete chat')}
              className={`w-7 h-7 flex-none mr-1 rounded-lg flex items-center justify-center text-fg-muted hover:bg-track hover:text-danger transition-colors ${ROW_ACTION_VISIBILITY}`}
            >
              <Icon name="trash" size="sm" className="w-3.5 h-3.5" />
            </button>
          </>
        )}
      </li>
    );
  };

  return (
    <>
      <nav
        aria-label={t('chatHistory.title', 'Chats')}
        className="flex flex-1 min-h-0 flex-col"
        data-testid="chat-panel"
      >
        {/* New chat, Create, search */}
        <div className="px-4 pt-1 pb-1 flex gap-2">
          <Link
            to={START_PAGE_PATH}
            onClick={onNavigate}
            className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold transition-colors"
          >
            <Icon name="plus" size="sm" />
            {t('sidebar.newChat', 'New chat')}
          </Link>
          <CreateMenu variant="expanded" onNavigate={onNavigate} />
          <button
            type="button"
            onClick={() => {
              setSearchOpen(s => !s);
              if (searchOpen) setSearch('');
            }}
            title={searchLabel}
            aria-label={searchLabel}
            aria-expanded={searchOpen}
            className={`w-11 flex items-center justify-center rounded-xl border transition-colors ${
              searchOpen
                ? 'border-primary bg-primary-subtle text-primary-fg'
                : 'border-line bg-bg text-fg-muted hover:bg-sunken-hover'
            }`}
          >
            <Icon name="search" size="sm" />
          </button>
        </div>

        {searchOpen && (
          <div className="px-4 pb-2">
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted">
                <Icon name="search" size="sm" />
              </span>
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={searchLabel}
                aria-label={searchLabel}
                ref={searchInputRef}
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-line-control bg-surface text-sm text-fg outline-hidden focus:border-primary"
              />
            </div>
          </div>
        )}

        {/* Scrollable middle */}
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col pb-2">
          {withRailLinks && <AreaLinks area={area} onNavigate={onNavigate} />}

          {/* Apps */}
          <SectionHeader
            label={t('sidebar.apps', 'Apps')}
            open={appsOpen}
            onToggle={() => setAppsOpen(o => !o)}
          />
          {appsOpen && (
            <div className="px-2 pb-2">
              {panelApps.length === 0 && (
                <p className="text-xs text-fg-muted px-3 py-1">
                  {appsLoading
                    ? t('sidebar.loadingApps', 'Loading…')
                    : appsError && apps.length === 0
                      ? t('sidebar.appsUnavailable', 'Apps could not be loaded')
                      : apps.length === 0
                        ? getLocalizedContent(
                            uiConfig?.errorPages?.noApps?.title,
                            currentLanguage
                          ) || t('sidebar.noApps', 'No apps available')
                        : t('sidebar.noAppsMatch', 'No apps match')}
                </p>
              )}
              <ul>
                {panelApps.map(app => {
                  const name = getLocalizedContent(app.name, currentLanguage) || app.id;
                  const fav = isFavorite(app.id);
                  const isActive =
                    location.pathname === `/apps/${app.id}` ||
                    location.pathname.startsWith(`/apps/${app.id}/`);
                  return (
                    <li
                      key={app.id}
                      className={`flex items-center rounded-lg transition-colors ${
                        isActive ? `bg-primary-subtle ${ACTIVE_MARKER}` : 'hover:bg-sunken-hover'
                      }`}
                    >
                      <Link
                        to={`/apps/${app.id}`}
                        onClick={onNavigate}
                        title={name}
                        aria-current={isActive && !isOnStoredChatRoute ? 'page' : undefined}
                        className={`flex-1 flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-sm text-left min-w-0 ${
                          isActive
                            ? `text-primary-fg ${ACTIVE_ROW_WEIGHT}`
                            : 'font-medium text-fg-secondary'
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
                        type="button"
                        onClick={e => handleToggleFav(e, app.id)}
                        aria-pressed={fav}
                        aria-label={favLabel(fav)}
                        title={favLabel(fav)}
                        className="w-8 h-8 flex-none mr-1 rounded-lg flex items-center justify-center hover:bg-track transition-colors"
                      >
                        <Icon
                          name="star"
                          size="sm"
                          className={fav ? 'text-star' : 'text-fg-muted'}
                          solid={fav}
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
              <Link
                to="/apps"
                onClick={onNavigate}
                aria-current={isOnApps ? 'page' : undefined}
                className="flex items-center gap-2.5 w-full px-3 py-1.5 mt-1 rounded-lg text-primary-fg text-sm font-semibold hover:bg-sunken-hover transition-colors"
              >
                <span className="w-6 h-6 flex items-center justify-center flex-none">
                  <Icon name="table-cells" size="sm" />
                </span>
                <span className="flex-1">{t('sidebar.allApps', 'All apps')}</span>
                <span className="text-xs font-bold text-fg-tertiary bg-sunken-hover rounded-full px-2 py-0.5">
                  {apps.length}
                </span>
              </Link>
            </div>
          )}

          {/* Recents — the viewer's stored chats, by day */}
          {chatsEnabled && (
            <>
              <SectionHeader
                label={t('sidebar.recents', 'Recents')}
                badge={unseenLabel}
                open={recentsOpen}
                onToggle={() => setRecentsOpen(o => !o)}
              />
              {recentsOpen && (
                // `tabIndex={-1}` so deleting a row has somewhere to put the focus.
                <div ref={recentsRef} tabIndex={-1} className="px-2 pb-2 outline-hidden">
                  {/* A count of 0 hides the rows on purpose: the section is the "All chats" link. */}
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
                  {recentGroups.map(({ group, items }) => (
                    <div key={group}>
                      <h3 className="px-3 pt-2 pb-1 text-xs font-medium text-fg-muted">
                        {groupLabel(group)}
                      </h3>
                      <ul>{items.map(renderChatRow)}</ul>
                    </div>
                  ))}
                  <Link
                    to="/chats"
                    onClick={onNavigate}
                    aria-current={isOnChats ? 'page' : undefined}
                    className="flex items-center gap-2.5 w-full px-3 py-1.5 mt-1 rounded-lg text-primary-fg text-sm font-semibold hover:bg-sunken-hover transition-colors"
                  >
                    <span className="w-5 h-5 flex items-center justify-center flex-none">
                      <Icon name="clock" size="sm" />
                    </span>
                    <span className="flex-1">{allChatsLabel}</span>
                    {chats.length > 0 && (
                      // How many are loaded, not how many exist (the list is cursor-paged).
                      <span className="text-xs font-bold text-fg-tertiary bg-sunken-hover rounded-full px-2 py-0.5">
                        {chats.length}
                        {hasMoreChats ? '+' : ''}
                      </span>
                    )}
                  </Link>
                </div>
              )}
            </>
          )}

          {/* The internal links an admin configured (FAQ, prompts, CMS pages). */}
          {configuredLinks.length > 0 && (
            <ul className="px-2 pt-2 mt-auto border-t border-line">
              {configuredLinks.map(link => {
                const label = getLocalizedContent(link.name, currentLanguage) || link.url;
                const external = isExternalLink(link.url);
                const active = !external && isActivePath(location.pathname, link.url);
                if (external) {
                  return (
                    <li key={link.url}>
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-3 w-full px-3 py-2 rounded-lg text-sm font-medium text-fg-secondary hover:bg-sunken-hover transition-colors text-left"
                      >
                        <Icon
                          name={link.icon || 'external-link'}
                          size="sm"
                          className="text-fg-muted"
                        />
                        <span className="flex-1 min-w-0 truncate">{label}</span>
                        <span className="sr-only">
                          {t('shell.rail.newTab', '(opens in a new tab)')}
                        </span>
                      </a>
                    </li>
                  );
                }
                return (
                  <li key={link.url}>
                    <Link
                      to={link.url}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={`flex items-center gap-3 w-full px-3 py-2 rounded-lg text-sm transition-colors text-left ${
                        active
                          ? `bg-primary-subtle text-primary-fg ${ACTIVE_ROW_WEIGHT} ${ACTIVE_MARKER}`
                          : 'font-medium text-fg-secondary hover:bg-sunken-hover'
                      }`}
                    >
                      <Icon
                        name={link.icon || linkIconFor(link.url)}
                        size="sm"
                        className={active ? 'text-primary-fg' : 'text-fg-muted'}
                      />
                      <span className="flex-1 min-w-0 truncate">{label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </nav>

      {/* Outside the panel so the confirmation survives a collapse and is never
          nested in the drawer's focus trap. */}
      <ConfirmDialog
        isOpen={!!confirmDialog}
        {...confirmDialog}
        onDeny={() => setConfirmDialog(null)}
      />

      {/* Portalled out of the panel: deleting from the drawer or the overlay closes it (hidden
          and inert) before the confirmation opens, and a live region or alert inside a hidden
          panel would never be read. */}
      {typeof document !== 'undefined' &&
        createPortal(
          <>
            <span
              role="status"
              aria-live="polite"
              className="sr-only"
              data-testid="chat-panel-status"
            >
              {chatActionStatus}
            </span>
            {chatActionError && (
              <div
                role="alert"
                className="fixed bottom-4 left-4 z-50 max-w-xs rounded-lg border border-danger bg-danger-subtle px-3 py-2 text-xs text-danger-strong shadow-lg"
              >
                {chatActionError}
              </div>
            )}
          </>,
          document.body
        )}
    </>
  );
}
