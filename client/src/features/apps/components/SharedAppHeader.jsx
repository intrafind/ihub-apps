// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import ChatHeader from '../../chat/components/ChatHeader';
import ChatPageHeader from '../../chat/components/ChatPageHeader';
import useFamilyPatterns from '../../../shared/hooks/useFamilyPatterns';
import AppConfigForm from './AppConfigForm';
import Icon from '../../../shared/components/Icon';
import { useTranslation } from 'react-i18next';

/**
 * Shared app header component for both chat and canvas modes
 * Handles header display and configuration panel
 */
function SharedAppHeader({
  app,
  appId,
  chatId,
  mode = 'chat', // 'chat' or 'canvas'
  messages = [],
  editorContent = '',
  variables = {},
  onClearChat,
  onClearCanvas,
  currentLanguage,

  // Settings props
  models,
  styles,
  selectedModel,
  selectedStyle,
  selectedOutputFormat,
  sendChatHistory,
  thinkingEnabled,
  thinkingLevel,
  thinkingThoughts,
  enabledTools: _enabledTools,
  imageAspectRatio,
  imageQuality,
  onModelChange,
  onStyleChange,
  onOutputFormatChange,
  onSendChatHistoryChange,
  onThinkingEnabledChange,
  onThinkingLevelChange,
  onThinkingThoughtsChange,
  onEnabledToolsChange: _onEnabledToolsChange,
  onImageAspectRatioChange,
  onImageQualityChange,

  // Config panel state
  showConfig,
  onToggleConfig,

  // Chat-specific props
  onToggleParameters,
  showParameters,
  // The variables are filled in elsewhere (a start form), not in the panel.
  hideParametersButton = false,
  onShare,
  showShareButton = false,
  onOpenArtifacts,
  showArtifactsButton = false,
  conversationTitle = null,

  // Compare mode props
  showCompareModeToggle = false,
  compareModeActive = false,
  onCompareModeChange,
  compareModeDisabled = false,

  // Embedding: a host page that isn't the app's own route (the admin app
  // editor's test panel) hides the navigation buttons and opens the canvas
  // itself instead of navigating away.
  showBackButton = true,
  showEditAppButton = true,
  onOpenCanvas,

  // iAssistant patterns (ChatPageHeader): the chat is stored (rename, delete),
  // and the Sources button that opens and closes the workspace.
  chatStored = false,
  showSourcesButton = false,
  sourcesOpen = false,
  onToggleSources,
  onChatDeleted
}) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  // With features.intrafindLook on, the calm header (issue #4225) replaces ChatHeader.
  const family = useFamilyPatterns();

  const handleToggleCanvas = () => {
    if (mode === 'chat' && onOpenCanvas) {
      onOpenCanvas();
    } else if (mode === 'chat') {
      navigate(`/apps/${appId}/canvas`);
    } else {
      navigate(`/apps/${appId}`);
    }
  };

  const handleClear = () => {
    if (mode === 'canvas') {
      onClearCanvas?.();
    } else {
      onClearChat?.();
    }
  };

  // Close settings panel with ESC when open
  useEffect(() => {
    if (!showConfig) return;
    const handleKeyDown = e => {
      if (e.key === 'Escape') {
        onToggleConfig();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showConfig, onToggleConfig]);

  // Determine if we should show the clear button
  const showClearButton =
    mode === 'canvas' ? messages.length > 0 || editorContent.trim() : messages.length > 0;

  // App icon: use app-configured icon if available, otherwise fall back to mode-based icon
  const defaultIconName = mode === 'canvas' ? 'edit' : 'chat';
  const appIcon = <Icon name={app?.icon || defaultIconName} size="lg" className="text-white" />;

  const exportSettings = {
    model: selectedModel,
    style: selectedStyle,
    outputFormat: selectedOutputFormat,
    variables
  };

  return (
    <>
      {/* Header */}
      <div className="shrink-0">
        {family ? (
          <ChatPageHeader
            app={app}
            title={app?.name}
            description={app?.description}
            color={app?.color}
            icon={<Icon name={app?.icon || defaultIconName} size="sm" className="text-white" />}
            showClearButton={showClearButton}
            showConfigButton={true}
            showParametersButton={
              mode === 'chat' && !hideParametersButton && app?.variables && app.variables.length > 0
            }
            showCanvasButton={mode === 'chat' && app?.features?.canvas === true}
            showBackToChatButton={mode === 'canvas'}
            showBackButton={showBackButton}
            showEditAppButton={showEditAppButton}
            onClearChat={handleClear}
            onToggleConfig={onToggleConfig}
            onToggleCanvas={handleToggleCanvas}
            onToggleParameters={onToggleParameters}
            currentLanguage={currentLanguage}
            isMobile={mode === 'chat' ? window.innerWidth < 768 : undefined}
            parametersVisible={showParameters}
            onShare={onShare}
            showShareButton={showShareButton}
            onOpenArtifacts={onOpenArtifacts}
            showArtifactsButton={mode === 'chat' && showArtifactsButton}
            messages={messages}
            exportSettings={exportSettings}
            appId={appId}
            chatId={chatId}
            conversationTitle={conversationTitle}
            showCompareModeToggle={showCompareModeToggle}
            compareModeActive={compareModeActive}
            onCompareModeChange={onCompareModeChange}
            compareModeDisabled={compareModeDisabled}
            chatStored={mode === 'chat' && chatStored}
            showSourcesButton={mode === 'chat' && showSourcesButton}
            sourcesOpen={sourcesOpen}
            onToggleSources={onToggleSources}
            onChatDeleted={onChatDeleted}
          />
        ) : (
          <ChatHeader
            app={app}
            title={app?.name}
            description={app?.description}
            color={app?.color}
            icon={appIcon}
            showClearButton={showClearButton}
            showConfigButton={true}
            showParametersButton={
              mode === 'chat' && !hideParametersButton && app?.variables && app.variables.length > 0
            }
            showCanvasButton={mode === 'chat' && app?.features?.canvas === true}
            showBackToChatButton={mode === 'canvas'}
            showBackButton={showBackButton}
            showEditAppButton={showEditAppButton}
            onClearChat={handleClear}
            onToggleConfig={onToggleConfig}
            onToggleCanvas={handleToggleCanvas}
            onToggleParameters={onToggleParameters}
            currentLanguage={currentLanguage}
            isMobile={mode === 'chat' ? window.innerWidth < 768 : undefined}
            parametersVisible={showParameters}
            onShare={onShare}
            showShareButton={showShareButton}
            onOpenArtifacts={onOpenArtifacts}
            showArtifactsButton={mode === 'chat' && showArtifactsButton}
            messages={messages}
            exportSettings={exportSettings}
            appId={appId}
            chatId={chatId}
            conversationTitle={conversationTitle}
            showCompareModeToggle={showCompareModeToggle}
            compareModeActive={compareModeActive}
            onCompareModeChange={onCompareModeChange}
            compareModeDisabled={compareModeDisabled}
          />
        )}
      </div>

      {/* Configuration Panel */}
      {showConfig && (
        <div
          className={`relative shrink-0 bg-white dark:bg-gray-800 p-4 rounded-lg mb-4 shadow-xs border border-gray-200 dark:border-gray-700 ${
            mode === 'canvas' ? 'canvas-config-panel' : 'bg-gray-100 dark:bg-gray-800'
          }`}
        >
          <button
            onClick={onToggleConfig}
            className="absolute top-2 right-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 p-1"
            aria-label={t('common.close', 'Close')}
          >
            <Icon name="close" size="lg" className="text-current" />
          </button>
          <AppConfigForm
            app={app}
            models={models}
            styles={styles}
            selectedModel={selectedModel}
            selectedStyle={selectedStyle}
            selectedOutputFormat={selectedOutputFormat}
            sendChatHistory={sendChatHistory}
            thinkingEnabled={thinkingEnabled}
            thinkingLevel={thinkingLevel}
            thinkingThoughts={thinkingThoughts}
            imageAspectRatio={imageAspectRatio}
            imageQuality={imageQuality}
            onModelChange={onModelChange}
            onStyleChange={onStyleChange}
            onOutputFormatChange={onOutputFormatChange}
            onSendChatHistoryChange={onSendChatHistoryChange}
            onThinkingEnabledChange={onThinkingEnabledChange}
            onThinkingLevelChange={onThinkingLevelChange}
            onThinkingThoughtsChange={onThinkingThoughtsChange}
            onImageAspectRatioChange={onImageAspectRatioChange}
            onImageQualityChange={onImageQualityChange}
            currentLanguage={currentLanguage}
          />
        </div>
      )}
    </>
  );
}

export default SharedAppHeader;
