// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import Button from '../../../shared/components/Button';
import ActionMenu from '../../../shared/components/ActionMenu';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import ChatLevelBadge from './ChatLevelBadge';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import useMediaQuery from '../../../shared/hooks/useMediaQuery';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { agentPath } from '../../agents/utils/agentRoutes';
import { appEditPath } from '../../apps/utils/appEditTarget';
import { WORKSPACE_PANE_ID } from '../../workspace/components/WorkspacePane';
import { usePopoverPanel } from '../hooks/usePopoverPanel';
import useChatHeaderActions from '../hooks/useChatHeaderActions';
import ChatTitleEditor from './ChatTitleEditor';
import ExportDialog from './ExportDialog';

/**
 * The items of the chat header's "More chat actions" menu, in order, for the
 * header's state. Pure, so the order and the conditions are testable.
 *
 * @param {Object} state
 * @param {(key: string, fallback: string) => string} state.t
 * @param {Object} state.show - Which actions the page offers (booleans):
 *   `share` (only while the Share button is hidden), `newChat`, `export`, `canvas`,
 *   `backToChat`, `compare`, `parameters`, `settings`, `editApp`, `artifacts`,
 *   `allApps`, `handoff`, `deleteChat`
 * @param {Object} state.checked - `{ compare, parameters }`
 * @param {Object} state.disabled - `{ compare }`
 * @param {Object<string, () => void>} state.handlers - One per action id
 * @returns {Array<{ id: string, label: string, icon: string, onSelect: Function }>}
 */
export function chatHeaderMenuItems({ t, show, checked = {}, disabled = {}, handlers }) {
  const all = [
    { id: 'share', label: t('pages.appChat.share', 'Share'), icon: 'share' },
    { id: 'newChat', label: t('pages.appChat.newChat', 'New Chat'), icon: 'plus-circle' },
    { id: 'export', label: t('common.export', 'Export'), icon: 'download' },
    { id: 'canvas', label: t('pages.appChat.canvas', 'Canvas'), icon: 'document-text' },
    { id: 'backToChat', label: t('pages.appCanvas.backToChat', 'Back to Chat'), icon: 'chat' },
    {
      id: 'compare',
      label: t('chat.compareMode.toggle', 'Compare Mode'),
      icon: 'document-duplicate',
      checked: Boolean(checked.compare),
      disabled: Boolean(disabled.compare)
    },
    {
      id: 'parameters',
      label: t('chatHeader.parameters', 'Parameters'),
      icon: 'document-chart-bar',
      checked: Boolean(checked.parameters)
    },
    { id: 'settings', label: t('settings.title', 'Settings'), icon: 'settings' },
    { id: 'editApp', label: t('pages.appChat.editApp', 'Edit App'), icon: 'edit' },
    { id: 'artifacts', label: t('chatArtifacts.open', 'Artifacts'), icon: 'archive-box' },
    { id: 'allApps', label: t('common.backToAppsList', 'Back to apps list'), icon: 'arrowLeft' },
    {
      id: 'handoff',
      label: t('agents.handoff.menu', 'Hand over to an agent'),
      icon: 'arrows-right-left'
    },
    {
      id: 'deleteChat',
      label: t('chatHeader.deleteChat', 'Delete chat'),
      icon: 'trash',
      danger: true
    }
  ];
  return all.filter(item => show[item.id]).map(item => ({ ...item, onSelect: handlers[item.id] }));
}

/**
 * The calm chat header of the iAssistant patterns (issue #4225), shown by
 * `SharedAppHeader` on the chat and canvas pages.
 *
 * Left to right: the app's 24px tile; the chat's title (renamed in place with
 * `ChatTitleEditor` once the chat is stored; the app's name until it has a
 * title) and, under it, the app's name, which opens the app's description (in a
 * chat with an agent the name is a link to the agent's page);
 * then the ghost buttons **Share** and **Sources** (the workspace) and the
 * "More chat actions" menu with everything else. On a phone Share moves into
 * the menu. The `show*` flags pick the menu's entries; the `on*` callbacks run
 * them.
 *
 * @param {Object} props
 * @param {Object} props.app - The app of the chat
 * @param {string|Object} props.title - The app's name, plain or per language
 * @param {string|Object} [props.description] - The app's description, plain or per language
 * @param {string} [props.color] - The app's colour, for its tile
 * @param {string} [props.icon] - The app's icon, for its tile
 * @param {string} props.currentLanguage - The UI language, to localize title and description
 * @param {string} [props.appId] - The app's id
 * @param {string} [props.chatId] - The chat's id
 * @param {string|null} [props.conversationTitle=null] - The chat's title, when it has one
 * @param {Object[]} [props.messages=[]] - The chat's messages; export needs at least one
 * @param {Object} [props.exportSettings={}] - The app's export settings
 * @param {boolean} [props.showClearButton=false] - Offer a new chat (`onClearChat`)
 * @param {boolean} [props.showConfigButton=true] - Offer the chat settings (`onToggleConfig`)
 * @param {boolean} [props.showParametersButton=false] - Offer the parameters (`onToggleParameters`)
 * @param {boolean} [props.parametersVisible=false] - The parameters are shown
 * @param {boolean} [props.showShareButton=false] - Offer sharing (`onShare`)
 * @param {boolean} [props.showCanvasButton=false] - Offer the canvas (`onToggleCanvas`)
 * @param {boolean} [props.showBackToChatButton=false] - Offer the way back from the canvas (`onToggleCanvas`)
 * @param {boolean} [props.showBackButton=true] - Offer the way back to the apps list
 * @param {boolean} [props.showEditAppButton=true] - Offer editing the app to whoever may edit it
 * @param {boolean} [props.showArtifactsButton=false] - Offer the artifacts (`onOpenArtifacts`)
 * @param {boolean} [props.showCompareModeToggle=false] - Offer the compare mode (`onCompareModeChange`)
 * @param {boolean} [props.compareModeActive=false] - The compare mode is on
 * @param {boolean} [props.compareModeDisabled=false] - The compare mode cannot be changed now
 * @param {boolean} [props.chatStored=false] - The chat is stored: it can be renamed and deleted
 * @param {boolean} [props.showSourcesButton=false] - The page has a workspace
 * @param {boolean} [props.sourcesOpen=false] - The workspace is open
 * @param {() => void} [props.onToggleSources] - Opens or closes the workspace
 * @param {() => void} [props.onBack] - Goes to the apps list
 * @param {() => void} [props.onChatDeleted] - The chat was deleted: leave it
 * @param {() => void} [props.onHandOff] - Offer "Hand over to an agent" (a stored chat with
 *   messages, for a person who may use agents)
 * @returns {JSX.Element}
 */
export default function ChatPageHeader({
  app,
  title,
  description,
  color,
  icon,
  showClearButton = false,
  showConfigButton = true,
  showParametersButton = false,
  showShareButton = false,
  showCanvasButton = false,
  showBackToChatButton = false,
  showBackButton = true,
  showEditAppButton = true,
  parametersVisible = false,
  onClearChat,
  onToggleConfig,
  onToggleParameters,
  onToggleCanvas,
  onShare,
  onOpenArtifacts,
  showArtifactsButton = false,
  currentLanguage,
  messages = [],
  // The model list with the router entry: the level badge's names.
  models = [],
  exportSettings = {},
  appId,
  chatId,
  conversationTitle = null,
  showCompareModeToggle = false,
  compareModeActive = false,
  onCompareModeChange,
  compareModeDisabled = false,
  chatStored = false,
  onHandOff,
  showSourcesButton = false,
  sourcesOpen = false,
  onToggleSources,
  onBack,
  onChatDeleted
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const announce = useAnnounce();
  const featureFlags = useFeatureFlags();
  const narrow = useMediaQuery('(max-width: 639px)');
  const editPath = showEditAppButton ? appEditPath(app, user, appId) : null;
  const exportEnabled = featureFlags.isBothEnabled(app, 'export', true);
  const { rename, remove } = useChatHeaderActions(chatId);
  const [editing, setEditing] = useState(false);
  const [renamedTitle, setRenamedTitle] = useState(null);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const renameButtonRef = useRef(null);
  const info = usePopoverPanel('bottom');

  const appName = typeof title === 'object' ? getLocalizedContent(title, currentLanguage) : title;
  const appDescription =
    typeof description === 'object'
      ? getLocalizedContent(description, currentLanguage)
      : description;
  // A rename shows at once; the chat's own title catches up with its next load.
  const chatTitle = renamedTitle ?? conversationTitle;
  const heading = chatTitle || appName || '';
  const canRename = Boolean(chatStored && chatId);

  // A rename belongs to the chat it was made in: another chat starts from its own title.
  const [titleChatId, setTitleChatId] = useState(chatId);
  if (titleChatId !== chatId) {
    setTitleChatId(chatId);
    setRenamedTitle(null);
    setEditing(false);
  }

  // The chat on screen now: a rename answered after a switch is not this chat's title.
  const currentChatIdRef = useRef(chatId);
  useEffect(() => {
    currentChatIdRef.current = chatId;
  }, [chatId]);

  const commitRename = async next => {
    setEditing(false);
    if (!next || next === chatTitle) return;
    const renamedChatId = chatId;
    setRenamedTitle(next);
    try {
      const saved = await rename(next);
      if (currentChatIdRef.current !== renamedChatId) return;
      setRenamedTitle(saved);
      announce(t('chatHistory.renamed', 'Chat renamed'));
    } catch {
      if (currentChatIdRef.current !== renamedChatId) return;
      setRenamedTitle(null);
      announce(t('chatHistory.renameFailed', 'The chat could not be renamed. Please try again.'));
    }
  };

  // A delete answered after a switch to another chat does not leave that chat.
  const deleteChatNow = async () => {
    const deletedChatId = chatId;
    setDeleting(true);
    setDeleteError(null);
    try {
      await remove();
      setConfirmDelete(false);
      announce(t('chatHistory.deleted', 'Chat deleted'));
      if (currentChatIdRef.current !== deletedChatId) return;
      if (onChatDeleted) onChatDeleted();
      else navigate(`/apps/${appId}`, { replace: true });
    } catch {
      if (currentChatIdRef.current !== deletedChatId) {
        setConfirmDelete(false);
        announce(t('chatHistory.deleteFailed', 'The chat could not be deleted. Please try again.'));
        return;
      }
      setDeleteError(
        t('chatHistory.deleteFailed', 'The chat could not be deleted. Please try again.')
      );
    } finally {
      setDeleting(false);
    }
  };

  const menuItems = chatHeaderMenuItems({
    t,
    show: {
      share: showShareButton && narrow,
      newChat: showClearButton,
      export: exportEnabled && messages.length > 0,
      canvas: showCanvasButton,
      backToChat: showBackToChatButton,
      compare: showCompareModeToggle,
      parameters: showParametersButton,
      settings: showConfigButton,
      editApp: Boolean(editPath),
      artifacts: showArtifactsButton,
      allApps: showBackButton,
      handoff: Boolean(onHandOff && canRename),
      deleteChat: canRename
    },
    checked: { compare: compareModeActive, parameters: parametersVisible },
    disabled: { compare: compareModeDisabled },
    handlers: {
      share: () => onShare?.(),
      newChat: () => onClearChat?.(),
      export: () => setShowExportDialog(true),
      canvas: () => onToggleCanvas?.(),
      backToChat: () => onToggleCanvas?.(),
      compare: () => !compareModeDisabled && onCompareModeChange?.(!compareModeActive),
      parameters: () => onToggleParameters?.(),
      settings: () => onToggleConfig?.(),
      editApp: () => navigate(editPath),
      artifacts: () => onOpenArtifacts?.(),
      allApps: () => (onBack ? onBack() : navigate('/apps')),
      handoff: () => onHandOff?.(),
      deleteChat: () => {
        setDeleteError(null);
        setConfirmDelete(true);
      }
    }
  });

  // An agent has a page of its own, which says more than the description: its name
  // links there, as the heading or under the chat's title.
  const agentTo = app?.agent && appName ? agentPath(app.id) : null;
  const agentLinkClass =
    'underline-offset-2 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus';

  // The app's name and description. Under a chat title the app's name opens it;
  // before the chat has a title (the heading is the app's name) an info button does.
  const appInfo = agentTo ? null : appName ? (
    <div className="relative inline-flex max-w-full" ref={info.rootRef}>
      <button
        ref={info.buttonRef}
        type="button"
        onClick={() => info.setOpen(open => !open)}
        aria-expanded={info.open}
        aria-controls={info.open ? info.panelId : undefined}
        aria-haspopup="dialog"
        aria-label={chatTitle ? undefined : t('common.appInfo', 'App info')}
        title={chatTitle ? undefined : t('common.appInfo', 'App info')}
        className={
          chatTitle
            ? 'truncate text-xs text-fg-muted underline-offset-2 hover:text-fg hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus'
            : 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-fg-muted hover:bg-subtle hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus'
        }
        data-testid="chat-header-app"
      >
        {chatTitle ? appName : <Icon name="information-circle" size="sm" />}
      </button>
      {info.open && (
        <div
          ref={info.panelRef}
          id={info.panelId}
          role="dialog"
          aria-label={t('common.appInfo', 'App info')}
          style={info.panelStyle}
          className={`absolute ${info.side === 'bottom' ? 'top-full mt-1' : 'bottom-full mb-1'} start-0 z-30 w-72 max-w-[calc(100vw-2rem)] rounded-card border border-line bg-surface-raised p-3 text-sm text-fg shadow-lg`}
        >
          <p className="font-semibold">{appName}</p>
          {appDescription && <p className="mt-1 text-fg-muted">{appDescription}</p>}
        </div>
      )}
    </div>
  ) : null;

  return (
    <header
      className="mb-2 flex h-12 shrink-0 items-center gap-3 border-b border-line px-1 sm:mb-3 sm:h-14 sm:px-4"
      data-testid="chat-page-header"
    >
      <span
        aria-hidden="true"
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control bg-primary text-on-primary"
        style={color ? { backgroundColor: color } : undefined}
      >
        {icon || <Icon name="chat" size="sm" />}
      </span>

      <div className="min-w-0 flex-1">
        {editing ? (
          <ChatTitleEditor
            value={chatTitle || ''}
            placeholder={appName}
            label={t('chatHeader.editTitle', 'Rename chat')}
            onCommit={commitRename}
            onCancel={() => setEditing(false)}
            returnFocusRef={renameButtonRef}
            className="w-full max-w-md rounded-control border border-line-control bg-surface px-2 py-0.5 text-base font-semibold text-fg"
          />
        ) : (
          <div className="flex min-w-0 items-center gap-1">
            <h1 className="truncate text-base font-semibold leading-tight text-fg">
              {agentTo && !chatTitle ? (
                <Link to={agentTo} className={agentLinkClass} data-testid="chat-header-agent">
                  {heading}
                </Link>
              ) : (
                heading
              )}
            </h1>
            <ChatLevelBadge messages={messages} models={models} />
            {!chatTitle && appInfo}
            {canRename && (
              <button
                ref={renameButtonRef}
                type="button"
                onClick={() => setEditing(true)}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-fg-muted hover:bg-subtle hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
                aria-label={t('chatHeader.editTitle', 'Rename chat')}
                title={t('chatHeader.editTitle', 'Rename chat')}
                data-testid="chat-header-rename"
              >
                <Icon name="pencil" size="sm" />
              </button>
            )}
          </div>
        )}
        {chatTitle && appInfo}
        {chatTitle && agentTo && (
          <Link
            to={agentTo}
            className={`block w-fit max-w-full truncate text-xs text-fg-muted hover:text-fg ${agentLinkClass}`}
            data-testid="chat-header-agent"
          >
            {appName}
          </Link>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {showShareButton && !narrow && (
          <Button variant="ghost" onClick={onShare} data-testid="chat-header-share">
            <Icon name="share" size="sm" />
            {t('pages.appChat.share', 'Share')}
          </Button>
        )}
        {showSourcesButton && (
          <Button
            variant="ghost"
            onClick={onToggleSources}
            aria-expanded={sourcesOpen}
            aria-controls={sourcesOpen ? WORKSPACE_PANE_ID : undefined}
            data-testid="chat-header-sources"
          >
            <Icon name="book-open" size="sm" />
            <span className="max-sm:sr-only">{t('chatHeader.sources', 'Sources')}</span>
          </Button>
        )}
        <ActionMenu
          label={t('chatHeader.more', 'More chat actions')}
          items={menuItems}
          buttonClassName="inline-flex h-9 w-9 items-center justify-center rounded-control text-fg-muted hover:bg-subtle hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
          testId="chat-header-more"
        />
      </div>

      {exportEnabled && (
        <ExportDialog
          isOpen={showExportDialog}
          onClose={() => setShowExportDialog(false)}
          messages={messages}
          settings={exportSettings}
          appId={appId}
          chatId={chatId}
        />
      )}
      <ConfirmDialog
        isOpen={confirmDelete}
        title={t('chatHistory.deleteTitle', 'Delete chat')}
        message={t('chatHistory.deleteMessage', {
          title: chatTitle || t('chatHistory.untitled', 'Untitled chat'),
          defaultValue:
            'Delete “{{title}}”? The conversation and everything in it is removed for good.'
        })}
        confirmLabel={t('common.delete', 'Delete')}
        danger
        busy={deleting}
        error={deleteError}
        onConfirm={deleteChatNow}
        onDeny={() => setConfirmDelete(false)}
      />
    </header>
  );
}
