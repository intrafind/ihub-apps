// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';
import { useNavigate } from 'react-router-dom';
import ChatActionsMenu from './ChatActionsMenu';
import ExportDialog from './ExportDialog';
import { useAuth } from '../../../shared/contexts/AuthContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { appEditPath } from '../../apps/utils/appEditTarget';

/**
 * A reusable header component for chat interfaces
 */
function ChatHeader({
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
  // Off where the header is not the page, e.g. the admin app editor's test panel.
  showBackButton = true,
  showEditAppButton = true,
  parametersVisible = false,
  onClearChat,
  onToggleConfig,
  onToggleParameters,
  onToggleCanvas,
  // Opens the share dialog: the conversation and/or a link to the app.
  onShare,
  // Opens the Artifacts panel: every file the conversation produced.
  onOpenArtifacts,
  showArtifactsButton = false,
  currentLanguage,
  isMobile = false,
  messages = [],
  exportSettings = {},
  appId,
  chatId,
  conversationTitle = null,
  // Compare mode props
  showCompareModeToggle = false,
  compareModeActive = false,
  onCompareModeChange,
  compareModeDisabled = false
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const featureFlags = useFeatureFlags();
  const editPath = showEditAppButton ? appEditPath(app, user, appId) : null;

  // Check if export is enabled at both platform and app levels
  const exportEnabled = featureFlags.isBothEnabled(app, 'export', true);

  // Default icon if none provided
  const defaultIcon = <Icon name="chat" className="text-white" />;

  // Toggle visibility of the description tooltip on mobile
  const [showDescription, setShowDescription] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);

  // Auto hide description tooltip on mobile after 3 seconds
  useEffect(() => {
    if (isMobile && showDescription) {
      const timer = setTimeout(() => setShowDescription(false), 3000);
      return () => clearTimeout(timer);
    }
  }, [isMobile, showDescription]);

  const handleBack = () => {
    navigate('/apps');
  };

  return (
    <div className="flex flex-col mb-2 pb-2 border-b sm:mb-4 sm:pb-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center">
          {showBackButton && (
            <button
              onClick={handleBack}
              className="mr-2 bg-neutral-control hover:bg-neutral-control-hover text-neutral-control-fg p-1.5 rounded-full flex items-center justify-center h-8 w-8 sm:mr-3 sm:p-2 sm:h-10 sm:w-10"
              title={t('common.backToAppsList', 'Back to apps list')}
              aria-label={t('common.backToAppsList', 'Back to apps list')}
            >
              <Icon name="arrowLeft" size="sm" />
            </button>
          )}
          <div
            className="w-8 h-8 rounded-full flex items-center justify-center mr-2 sm:w-10 sm:h-10 sm:mr-3"
            style={{ backgroundColor: color }}
          >
            {icon || defaultIcon}
          </div>
          <div className="relative">
            <h1 className="text-lg font-bold leading-tight flex items-center sm:text-2xl">
              {typeof title === 'object' ? getLocalizedContent(title, currentLanguage) : title}
              {isMobile && description && (
                <button
                  className="ml-1 text-gray-500"
                  onClick={() => setShowDescription(prev => !prev)}
                  onMouseEnter={() => setShowDescription(true)}
                  onMouseLeave={() => setShowDescription(false)}
                  aria-label={t('common.appInfo', 'App info')}
                  title={
                    typeof description === 'object'
                      ? getLocalizedContent(description, currentLanguage)
                      : description
                  }
                >
                  <Icon name="information-circle" size="sm" />
                </button>
              )}
            </h1>
            {!isMobile && (
              <p className="text-gray-600 dark:text-gray-300 text-sm">
                {typeof description === 'object'
                  ? getLocalizedContent(description, currentLanguage)
                  : description}
              </p>
            )}
            {conversationTitle && (
              <p className="text-indigo-600 dark:text-indigo-400 text-xs mt-0.5 truncate max-w-xs">
                {conversationTitle}
              </p>
            )}
            {isMobile && showDescription && (
              <div className="absolute z-10 mt-2 p-2 bg-white border rounded-sm shadow-sm text-xs max-w-xs">
                {typeof description === 'object'
                  ? getLocalizedContent(description, currentLanguage)
                  : description}
              </div>
            )}
          </div>
        </div>

        {/* Action buttons on the right */}
        <div className="flex items-center gap-2">
          {/* Desktop action buttons - hidden on mobile */}
          <div className="hidden md:flex items-center gap-2">
            {showBackToChatButton && (
              <button
                onClick={onToggleCanvas}
                className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 p-2 rounded-full flex items-center justify-center h-10 w-10"
                title={t('pages.appCanvas.backToChat', 'Back to Chat')}
                aria-label={t('pages.appCanvas.backToChat', 'Back to Chat')}
              >
                <Icon name="chat" size="sm" />
              </button>
            )}
            {showCanvasButton && (
              <button
                onClick={onToggleCanvas}
                className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 p-2 rounded-full flex items-center justify-center h-10 w-10"
                title={t('pages.appChat.canvasMode', 'Canvas Mode')}
                aria-label={t('pages.appChat.canvasMode', 'Canvas Mode')}
              >
                <Icon name="document-text" size="sm" />
              </button>
            )}
            {showClearButton && (
              <button
                onClick={onClearChat}
                className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 p-2 rounded-full flex items-center justify-center h-10 w-10"
                title={t('pages.appChat.newChat', 'New Chat')}
                aria-label={t('pages.appChat.newChat', 'New Chat')}
              >
                <Icon name="trash" size="sm" />
              </button>
            )}
            {exportEnabled && messages && messages.length > 0 && exportSettings && (
              <button
                onClick={() => setShowExportDialog(true)}
                className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 p-2 rounded-full flex items-center justify-center h-10 w-10"
                title={t('common.export', 'Export')}
                aria-label={t('common.export', 'Export')}
              >
                <Icon name="download" size="sm" />
              </button>
            )}
            {showShareButton && (
              <button
                onClick={onShare}
                className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 p-2 rounded-full flex items-center justify-center h-10 w-10"
                title={t('pages.appChat.share', 'Share')}
                aria-label={t('pages.appChat.share', 'Share')}
              >
                <Icon name="share" size="sm" />
              </button>
            )}
            {showArtifactsButton && (
              <button
                onClick={onOpenArtifacts}
                className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 p-2 rounded-full flex items-center justify-center h-10 w-10"
                title={t('chatArtifacts.open', 'Artifacts')}
                aria-label={t('chatArtifacts.open', 'Artifacts')}
                data-testid="open-artifacts"
              >
                <Icon name="archive-box" size="sm" />
              </button>
            )}
            {showCompareModeToggle && (
              <button
                onClick={() => !compareModeDisabled && onCompareModeChange?.(!compareModeActive)}
                disabled={compareModeDisabled}
                className={`p-2 rounded-full flex items-center justify-center h-10 w-10 transition-colors ${
                  compareModeActive
                    ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                    : 'bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200'
                } ${compareModeDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                title={t('chat.compareMode.toggle', 'Compare Mode')}
                aria-label={t('chat.compareMode.toggle', 'Compare Mode')}
              >
                <Icon name="document-duplicate" size="sm" />
              </button>
            )}
            {editPath && (
              <button
                onClick={() => navigate(editPath)}
                className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 p-2 rounded-full flex items-center justify-center h-10 w-10"
                title={t('pages.appChat.editApp', 'Edit App')}
                aria-label={t('pages.appChat.editApp', 'Edit App')}
              >
                <Icon name="edit" size="sm" />
              </button>
            )}
            {showConfigButton && (
              <button
                onClick={onToggleConfig}
                className="bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 p-2 rounded-full flex items-center justify-center h-10 w-10"
                title={t('settings.title')}
                aria-label={t('settings.title')}
              >
                <Icon name="settings" size="sm" />
              </button>
            )}
          </div>

          {/* Mobile burger menu - shown on mobile/tablet */}
          <div className="md:hidden">
            <ChatActionsMenu
              app={app}
              onClearChat={onClearChat}
              onToggleConfig={onToggleConfig}
              onShare={onShare}
              showShareButton={showShareButton}
              onOpenArtifacts={onOpenArtifacts}
              showArtifactsButton={showArtifactsButton}
              showConfigButton={showConfigButton}
              showClearButton={showClearButton}
              messages={messages}
              exportSettings={exportSettings}
              onToggleCanvas={onToggleCanvas}
              showCanvasButton={showCanvasButton}
              onToggleParameters={onToggleParameters}
              showParametersButton={showParametersButton}
              parametersVisible={parametersVisible}
              appId={appId}
              chatId={chatId}
              showEditAppButton={showEditAppButton}
              showCompareModeToggle={showCompareModeToggle}
              compareModeActive={compareModeActive}
              onCompareModeChange={onCompareModeChange}
              compareModeDisabled={compareModeDisabled}
            />
          </div>
        </div>
      </div>

      {/* Export Dialog - only render if export is enabled */}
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
    </div>
  );
}
export default ChatHeader;
