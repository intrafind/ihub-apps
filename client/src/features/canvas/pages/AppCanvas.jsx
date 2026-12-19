// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import DOMPurify from 'dompurify';

// Import components
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import SharedAppHeader from '../../apps/components/SharedAppHeader';

// Import canvas-specific components
import CanvasChatPanel from '../components/CanvasChatPanel';
import CanvasEditor from '../components/CanvasEditor';
import FloatingToolbox from '../components/FloatingToolbox';
import CanvasContentConfirmationModal from '../components/CanvasContentConfirmationModal';
import ShareDialog from '../../chat/components/ShareDialog';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';

// Import hooks and utilities
import useAppChat from '../../chat/hooks/useAppChat';
import useVoiceCommands from '../../voice/hooks/useVoiceCommands';
import useAppSettings from '../../../shared/hooks/useAppSettings';
import useCanvas from '../hooks/useCanvas';
import { deleteChat, fetchAppDetails } from '../../../api';
import { markdownToHtml, isMarkdown } from '../../../utils/markdownUtils';
import { sanitizeUntrustedHtml } from '../../../utils/untrustedHtml';
import { applyAnswerLinkPolicy } from '../../../utils/answerLinks';
import { verifiedLinkMap } from '../../../../../shared/sources/answerLinks.js';
import { getOrCreateChatId, readChatId, resetChatId } from '../../../utils/chatId';
import useStoredChatHydration from '../../chat/hooks/useStoredChatHydration';

// Import AI-assisted canvas specific styles
import './AppCanvas.css';

/**
 * The canvas chat this tab has for an app, or a new one. Records in `freshRef`
 * whether it was minted just now, which tells hydration there is nothing in
 * the store to fetch.
 *
 * @param {string} appId - App id.
 * @param {{current: string|null}} freshRef - Set to the id when it is new.
 * @returns {string} The chat id.
 */
function openCanvasChatId(appId, freshRef) {
  const remembered = readChatId(appId, 'canvas');
  const id = remembered || getOrCreateChatId(appId, 'canvas');
  freshRef.current = remembered ? null : id;
  return id;
}

export default function AppCanvas() {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const { appId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // App and loading states
  const [app, setApp] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Shared app settings hook
  const {
    selectedModel,
    selectedStyle,
    selectedOutputFormat,
    sendChatHistory,
    enabledTools,
    models,
    styles,
    setSelectedModel,
    setSelectedStyle,
    setSelectedOutputFormat,
    setSendChatHistory,
    setEnabledTools,
    modelsLoading
  } = useAppSettings(appId, app);

  // Apply settings from query parameters once data is loaded
  useEffect(() => {
    if (!app || modelsLoading) return;

    const newVars = {};
    let changed = false;

    const m = searchParams.get('model');
    if (m) {
      setSelectedModel(m);
      changed = true;
    }
    const st = searchParams.get('style');
    if (st) {
      setSelectedStyle(st);
      changed = true;
    }
    const out = searchParams.get('outfmt');
    if (out) {
      setSelectedOutputFormat(out);
      changed = true;
    }
    const hist = searchParams.get('history');
    if (hist) {
      setSendChatHistory(hist === 'true');
      changed = true;
    }

    searchParams.forEach((value, key) => {
      if (key.startsWith('var_')) {
        newVars[key.slice(4)] = value;
        changed = true;
      }
    });

    if (changed) {
      const newSearch = new URLSearchParams(searchParams);
      ['model', 'style', 'outfmt', 'history', ...Object.keys(newVars).map(v => `var_${v}`)].forEach(
        k => newSearch.delete(k)
      );
      navigate({ search: newSearch.toString() }, { replace: true });
    }
  }, [
    app,
    modelsLoading,
    navigate,
    searchParams,
    setSelectedModel,
    setSelectedOutputFormat,
    setSelectedStyle,
    setSendChatHistory
  ]);

  // Canvas editor states
  const [showExportMenu, setShowExportMenu] = useState(false);

  // Chat states
  const [inputValue, setInputValue] = useState('');
  const [panelSizes, setPanelSizes] = useState({ chat: 35, canvas: 65 });
  const [isDragging, setIsDragging] = useState(false);

  // Configuration panel states
  const [showConfig, setShowConfig] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const auth = useOptionalAuth();
  // A short link belongs to the signed-in user who creates it.
  const signedOut = auth ? auth.isAuthenticated !== true : false;
  const shareEnabled = app?.features?.shortLinks !== false && !signedOut;

  // Content confirmation modal state
  const [showContentModal, setShowContentModal] = useState(false);
  const [contentModalData, setContentModalData] = useState(null);

  const quillRef = useRef(null);
  // The canvas chat id this tab minted rather than remembered: it cannot be in
  // the store yet, so hydration skips the fetch that could only 404.
  const freshChatIdRef = useRef(null);
  const chatId = useRef(null);
  if (chatId.current === null) chatId.current = openCanvasChatId(appId, freshChatIdRef);
  const selectionStateRef = useRef({ selectedText: '', editorContent: '' });

  useEffect(() => {
    chatId.current = openCanvasChatId(appId, freshChatIdRef);
  }, [appId]);
  const chatInputRef = useRef(null);

  // Initialize custom hooks
  // Chat message management. The canvas chat is stored like any chat, as a
  // temporary one: it belongs to the document being edited, not the history.
  // The tab remembers which chat it is, so a reload fetches it back.
  const canvasChat = useAppChat({
    appId,
    chatId: chatId.current,
    ephemeral: true,
    // The server refused the turn until the AI-use notice is confirmed and the user declined:
    // the prompt goes back into the input instead of being lost.
    onSendRefused: args => {
      const text = args?.displayMessage?.meta?.rawContent ?? args?.apiMessage?.content;
      if (typeof text === 'string' && text) setInputValue(text);
    }
  });
  const {
    messages,
    processing,
    sendMessage: sendChatMessage,
    resendMessage: prepareResend,
    deleteMessage,
    editMessage,
    clearMessages,
    cancelGeneration,
    addSystemMessage
  } = canvasChat;
  useStoredChatHydration({
    chat: canvasChat,
    chatId: chatId.current,
    isFreshChat: chatId.current === freshChatIdRef.current
  });
  // The canvas chat's messages, read when an answer is inserted (its sources vouch for links).
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  /** Leave the canvas chat for a new one; the old one is listed nowhere, so it goes. */
  const resetCanvasChat = useCallback(() => {
    if (messages.some(message => message.role === 'user')) {
      deleteChat(chatId.current).catch(() => {});
    }
    clearMessages();
    chatId.current = resetChatId(appId, 'canvas');
    freshChatIdRef.current = chatId.current;
  }, [appId, clearMessages, messages]);

  // Handle general prompt submission - simplified to match AppChat
  const handlePromptSubmit = useCallback(
    async (e, options = {}) => {
      // If called with a string as first parameter (for edit actions), treat it as inputText
      const inputText = typeof e === 'string' ? e : null;
      const textToSubmit = inputText || inputValue;

      // Only call preventDefault if e is actually an event object
      if (e && typeof e === 'object' && typeof e.preventDefault === 'function') {
        e.preventDefault();
      }

      if (!textToSubmit.trim()) return;

      // Prevent sending during active processing
      if (processing) {
        return;
      }

      // Clear the input field if using the input value (not for edit actions)
      if (!inputText) {
        setInputValue('');
      }

      // Add context about selected text and current document
      const { selectedText: currentSelectedText, editorContent: currentEditorContent } =
        selectionStateRef.current;
      let contextualInput = textToSubmit;
      if (currentSelectedText) {
        contextualInput += `\n\nSelected text: "${currentSelectedText}"`;
      }
      if (currentEditorContent.trim()) {
        const plainEditorContent = DOMPurify.sanitize(currentEditorContent, {
          ALLOWED_TAGS: [],
          ALLOWED_ATTR: []
        });
        contextualInput += `\n\nCurrent document context: ${plainEditorContent.substring(0, 500)}...`;
      }

      try {
        sendChatMessage({
          displayMessage: {
            content: textToSubmit,
            meta: {
              rawContent: textToSubmit,
              selectedText: currentSelectedText || null,
              hasDocumentContext: !!currentEditorContent.trim(),
              ...options
            }
          },
          apiMessage: {
            content: contextualInput,
            ...options
          },
          params: {
            modelId: selectedModel,
            style: options?.bypassAppPrompts ? 'normal' : selectedStyle,
            outputFormat: selectedOutputFormat,
            language: currentLanguage,
            bypassAppPrompts: true,
            ...(enabledTools && enabledTools.length > 0 ? { enabledTools } : {})
          },
          sendChatHistory
        });

        if (!inputText) {
          setInputValue('');
        }
      } catch (error) {
        console.error('Error sending prompt:', error);
        addSystemMessage(
          `Error: ${t('error.sendMessageFailed', 'Failed to send message.')} ${
            error.message || t('error.tryAgain', 'Please try again.')
          }`,
          true
        );
      }
    },
    [
      inputValue,
      processing,
      sendChatMessage,
      addSystemMessage,
      selectedModel,
      selectedStyle,
      selectedOutputFormat,
      currentLanguage,
      sendChatHistory,
      enabledTools,
      t
    ]
  );

  // Voice commands setup
  useVoiceCommands({
    messages,
    clearChat: () => {
      clearCanvasContent();
      resetCanvasChat();
    },
    sendMessage: text => {
      handlePromptSubmit(text); // This will be treated as a string input
    },
    isProcessing: processing,
    currentText: '', // Not used in canvas mode
    setInput: () => {} // Not used in canvas mode
  });

  // Resend message functionality for ChatInput
  const handleResendMessage = useCallback(
    (messageId, editedContent) => {
      const resendData = prepareResend(messageId, editedContent);
      const { content: text } = resendData;

      if (text || app?.allowEmptyContent) {
        handlePromptSubmit(text || '');
      }
    },
    [prepareResend, handlePromptSubmit, app?.allowEmptyContent]
  );

  // Initialize unified canvas hook after handlePromptSubmit is defined
  const canvasHook = useCanvas(appId, null, { quillRef, chatInputRef }, handlePromptSubmit);

  // Extract all canvas functionality from the unified hook
  const {
    // Content management
    content: editorContent,
    setContent: setEditorContent,
    setContentWithConfirmation,
    clearContent: clearCanvasContent,

    // Selection and editing state
    selection,
    selectedText,
    cursorPosition,
    setSelection,
    setSelectedText,

    // Editing functions
    handleSelectionChange,
    handleEditAction
  } = canvasHook;

  useEffect(() => {
    selectionStateRef.current = { selectedText, editorContent };
  }, [selectedText, editorContent]);

  // Load app data
  useEffect(() => {
    let isMounted = true;

    const loadApp = async () => {
      try {
        setLoading(true);

        // Load app data
        const appData = await fetchAppDetails(appId);

        if (!isMounted) return;

        setApp(appData);
        setError(null);
      } catch (err) {
        console.error('Failed to load app:', err);
        if (isMounted) {
          setError(
            t('error.failedToLoadApp', 'Failed to load application data. Please try again later.')
          );
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    void loadApp();
    return () => {
      isMounted = false;
    };
  }, [appId, t]);

  // Save settings when they change (same as AppChat)
  useEffect(() => {
    if (app) {
      // Additional canvas-specific settings can be saved here
      // The main app settings are handled by useAppSettings hook
    }
  }, [app]);

  // Handle resizing panels
  const handleMouseDown = useCallback(e => {
    setIsDragging(true);
    e.preventDefault();
  }, []);

  const handleMouseMove = useCallback(
    e => {
      if (!isDragging) return;

      const containerWidth = window.innerWidth;
      const newChatWidth = Math.max(20, Math.min(60, (e.clientX / containerWidth) * 100));

      setPanelSizes({
        chat: newChatWidth,
        canvas: 100 - newChatWidth
      });
    },
    [isDragging]
  );

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  useEffect(() => {
    if (isDragging) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [isDragging, handleMouseMove, handleMouseUp]);

  // Handle canceling/stopping the current request
  const handleCancel = useCallback(() => {
    cancelGeneration();
    window.pendingEdit = null;
  }, [cancelGeneration]);

  // Handle input change for controlled input
  const handleInputChange = useCallback(e => {
    setInputValue(e.target.value);
  }, []);

  // Handle content modal actions
  const handleContentModalReplace = useCallback(() => {
    if (contentModalData?.onReplace) {
      contentModalData.onReplace();
    }
    setShowContentModal(false);
    setContentModalData(null);
  }, [contentModalData]);

  const handleContentModalAppend = useCallback(() => {
    if (contentModalData?.onAppend) {
      contentModalData.onAppend();
    }
    setShowContentModal(false);
    setContentModalData(null);
  }, [contentModalData]);

  const handleContentModalCancel = useCallback(() => {
    if (contentModalData?.onCancel) {
      contentModalData.onCancel();
    }
    setShowContentModal(false);
    setContentModalData(null);
  }, [contentModalData]);

  // Helper functions

  const clearCanvas = () => {
    if (
      window.confirm(
        t('canvas.confirmClear', 'Are you sure you want to clear the document and chat history?')
      )
    ) {
      clearCanvasContent();
      resetCanvasChat();
    }
  };

  const toggleConfig = () => {
    setShowConfig(!showConfig);
  };

  const clearSelectedText = useCallback(() => {
    setSelection(null);
    setSelectedText('');
    if (quillRef.current) {
      const quill = quillRef.current.getEditor();
      quill.setSelection(null);
    }
  }, [setSelectedText, setSelection]);

  const handleInsertAnswer = useCallback(
    text => {
      if (!quillRef.current || !text) return;
      const quill = quillRef.current.getEditor();
      // A model's answer: Markdown is rendered (and sanitized) as in the chat;
      // anything else is pasted as HTML, so it is sanitized the same way first.
      // The document leaves the chat (export, mail), so a link no source of the
      // canvas chat backs becomes its text and its address (`utils/answerLinks`).
      const links = { mode: 'text', verified: verifiedLinkMap(messagesRef.current) };
      const html = isMarkdown(text)
        ? markdownToHtml(text, { links })
        : applyAnswerLinkPolicy(sanitizeUntrustedHtml(text), links);
      const index = selection ? selection.index : cursorPosition;
      if (selection && selection.length > 0) {
        quill.deleteText(selection.index, selection.length);
      }
      quill.clipboard.dangerouslyPasteHTML(index, html);
      quill.setSelection(index + html.length, 0);
      setEditorContent(quill.root.innerHTML);
      setSelection(null);
      setSelectedText('');
    },
    [quillRef, selection, cursorPosition, setEditorContent, setSelectedText, setSelection]
  );

  // Handle voice input for canvas editor
  const handleCanvasVoiceInput = useCallback(() => {
    // The text is already inserted into the editor by CanvasVoiceInput component
    // We just need to trigger a content update to ensure parent state is synchronized
    if (quillRef.current) {
      const quill = quillRef.current.getEditor();
      const currentContent = quill.root.innerHTML;
      setEditorContent(currentContent);
    }
  }, [setEditorContent]);

  // Save canvas-specific settings when they change
  useEffect(() => {
    if (appId) {
      sessionStorage.setItem(`canvas_panel_sizes_${appId}`, JSON.stringify(panelSizes));
    }
  }, [appId, panelSizes]);

  // Load canvas-specific settings on mount
  useEffect(() => {
    // Load canvas-specific settings from sessionStorage
    // Main app settings are handled by useAppSettings hook
    const loadSettings = () => {
      // Load panel sizes
      const savedPanelSizes = sessionStorage.getItem(`canvas_panel_sizes_${appId}`);
      if (savedPanelSizes) {
        try {
          setPanelSizes(JSON.parse(savedPanelSizes));
        } catch (error) {
          console.error('Error loading panel sizes:', error);
        }
      }
    };

    loadSettings();
  }, [appId]);

  // Handle initial content from URL params (for auto-redirect from chat)
  useEffect(() => {
    const initialContent = searchParams.get('content');
    if (initialContent) {
      // Convert markdown to HTML if needed
      // From the chat (or a link someone else made): sanitized like an answer. No
      // source comes with it, so every link in it to another site becomes text.
      const links = { mode: 'text' };
      const contentToSet = isMarkdown(initialContent)
        ? markdownToHtml(initialContent, { links })
        : applyAnswerLinkPolicy(sanitizeUntrustedHtml(initialContent), links);

      // Use confirmation modal if there's existing content
      const loadInitialContent = async () => {
        try {
          const result = await setContentWithConfirmation(contentToSet, modalData => {
            setContentModalData({
              ...modalData,
              title: t('canvas.confirmReplaceWithNewContentTitle', 'Content from Chat')
            });
            setShowContentModal(true);
          });

          console.log('Content loading result:', result);
        } catch (error) {
          console.error('Error loading initial content:', error);
        } finally {
          // Always clear the URL parameter regardless of user choice
          const newSearchParams = new URLSearchParams(searchParams);
          newSearchParams.delete('content');
          navigate(`/apps/${appId}/canvas?${newSearchParams.toString()}`, { replace: true });
        }
      };

      void loadInitialContent();
    }
  }, [searchParams, appId, navigate, setContentWithConfirmation, t]);

  if (loading) {
    return <LoadingSpinner message={t('app.loading')} />;
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-screen">
        <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded-lg max-w-md">
          <p className="font-bold">{t('pages.appCanvas.errorTitle', 'Error')}</p>
          <p>{error}</p>
          <button
            onClick={() => window.location.reload()}
            className="mt-3 bg-red-500 hover:bg-red-600 text-white font-bold py-2 px-4 rounded-sm"
          >
            {t('common.retry', 'Retry')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="canvas-container flex flex-col flex-1 h-full max-h-full min-h-0 overflow-hidden pt-4 pb-2 bg-white">
      {/* Shared Header */}
      <SharedAppHeader
        app={app}
        appId={appId}
        mode="canvas"
        messages={messages}
        editorContent={editorContent}
        onClearCanvas={clearCanvas}
        currentLanguage={currentLanguage}
        models={models}
        styles={styles}
        selectedModel={selectedModel}
        selectedStyle={selectedStyle}
        selectedOutputFormat={selectedOutputFormat}
        sendChatHistory={sendChatHistory}
        enabledTools={enabledTools}
        onModelChange={setSelectedModel}
        onStyleChange={setSelectedStyle}
        onOutputFormatChange={setSelectedOutputFormat}
        onSendChatHistoryChange={setSendChatHistory}
        onEnabledToolsChange={setEnabledTools}
        showConfig={showConfig}
        onToggleConfig={toggleConfig}
        onShare={() => setShowShare(true)}
        showShareButton={shareEnabled}
      />

      {/* Main Content Area */}
      <div className="flex flex-1 min-h-0 overflow-hidden gap-2 px-4 pb-4">
        {/* Chat Panel */}
        <CanvasChatPanel
          messages={messages}
          inputValue={inputValue}
          onInputChange={handleInputChange}
          onSubmit={handlePromptSubmit}
          isProcessing={processing}
          onCancel={handleCancel}
          onDelete={deleteMessage}
          onEdit={editMessage}
          onResend={handleResendMessage}
          app={app}
          appId={appId}
          chatId={chatId.current}
          selectedText={selectedText}
          onClearSelection={clearSelectedText}
          width={panelSizes.chat}
          inputRef={chatInputRef}
          onInsertAnswer={handleInsertAnswer}
          modelId={selectedModel}
          models={models}
        />

        {/* Resize Handle */}
        <div
          className="canvas-resize-handle w-1 bg-gray-300 hover:bg-gray-400 cursor-col-resize shrink-0 rounded-full"
          onMouseDown={handleMouseDown}
        />

        {/* Canvas Panel */}
        <CanvasEditor
          content={editorContent}
          onContentChange={setEditorContent}
          onSelectionChange={handleSelectionChange}
          processing={processing}
          showExportMenu={showExportMenu}
          onToggleExportMenu={setShowExportMenu}
          editorRef={quillRef}
          width={panelSizes.canvas}
          app={app}
          onVoiceInput={handleCanvasVoiceInput}
        />
      </div>

      {/* Floating Toolbox */}
      {app && !loading && (
        <FloatingToolbox
          onAction={(action, description) =>
            handleEditAction(action, description, selectedText, currentLanguage)
          }
          isProcessing={processing}
          hasSelection={!!selectedText}
          editorContent={editorContent}
        />
      )}

      {/* Content Confirmation Modal */}
      <CanvasContentConfirmationModal
        isOpen={showContentModal}
        currentContent={contentModalData?.currentContent || ''}
        newContent={contentModalData?.newContent || ''}
        title={contentModalData?.title}
        onConfirm={handleContentModalReplace}
        onAppend={handleContentModalAppend}
        onCancel={handleContentModalCancel}
      />
      {shareEnabled && showShare && (
        <ShareDialog
          isOpen={showShare}
          onClose={() => setShowShare(false)}
          appName={app?.name}
          appLink={{
            appId,
            path: window.location.pathname,
            params: {
              model: selectedModel,
              style: selectedStyle,
              outfmt: selectedOutputFormat,
              history: sendChatHistory
            }
          }}
        />
      )}
    </div>
  );
}
