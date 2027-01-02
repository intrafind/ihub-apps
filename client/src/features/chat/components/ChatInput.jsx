// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  Suspense,
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useId
} from 'react';
import { useTranslation } from 'react-i18next';
import lazyWithRetry from '../../../utils/lazyWithRetry';
import { holdReload } from '../../../shared/utils/reloadGuard';
import Icon from '../../../shared/components/Icon';
import { UnifiedUploader, CloudStoragePicker, AttachedFilesList } from '../../upload/components';
import { pickerSkillToken } from '../../skills/utils/skillPicker';
import usePromptLauncher from '../../prompts/hooks/usePromptLauncher';
import WorkflowMentionSearch from './WorkflowMentionSearch';
import {
  insertAtCaret,
  insertAtSlash,
  insertSkillAtSlash,
  opensSlashPickerMidText,
  typeSlashAt
} from '../utils/slashCommand';
import { useEmbeddedHost } from '../../office/contexts/EmbeddedHostContext';
import ChatProjectChips from '../../projects/components/ChatProjectChips';
import ChatProjectPicker, { useOfferedProjects } from '../../projects/components/ChatProjectPicker';
import ImageGenerationControls from './ImageGenerationControls';
import ModelSelector from './ModelSelector';
import useIntegrationPicker from '../../integrations/picker/useIntegrationPicker';
import IntegrationChips from '../../integrations/picker/IntegrationChips';
import AttachedSearchChips from './AttachedSearchChips';
import { isRowOn, setRowOn } from '../../integrations/picker/pickerState';
import { appToolRefs } from '../../../shared/utils/boundIntegrationRefs';
import ModelHintBanner from './ModelHintBanner';
import ModelUsageNotice from './ModelUsageNotice';
import { VoiceInputComponent } from '../../voice/components';
import VoiceModeButton from '../../voice/components/VoiceModeButton';
import { useUIConfig } from '../../../shared/contexts/UIConfigContext';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import useAttachmentProcessing from '../../../shared/hooks/useAttachmentProcessing';
import MagicPromptLoader from '../../../shared/components/MagicPromptLoader';
import {
  computeContextUsage,
  conversationTokenFragments
} from '../../../shared/utils/tokenEstimatorClient.js';
import { modelSupportsTools } from '../../../../../shared/modelCapabilities.js';
import {
  useEstimatedTokenCount,
  useEstimatedTokensForFragments
} from '../../../shared/hooks/useEstimatedTokenCount.js';
import { modelSupportsWebSearch } from '../webSearch';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { composerLineLimits } from '../utils/composerLines';
import { submitShortcutLabel } from '../utils/submitShortcut';
import { entryKey } from '../utils/chatFileUpload';
import useComposerGuardrails from '../hooks/useComposerGuardrails';
import { browserRefusalOf } from '../utils/composerGuardrails';
import { maskForChat, useBrowserMaskScope } from '../utils/browserMasks';
import { foundCounts } from '../utils/guardrailText';
import ContextUsageButton from '../context/ContextUsageButton';
import { contextPartsOf } from '../context/contextParts';
import { useGuardrailPrompt } from '../../../shared/contexts/guardrailPromptContextValue';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ComposerQuote from '../../workspace/components/ComposerQuote';
import { focusIsFree, modalOpenOutside, noteAutoFocus } from '../../../shared/utils/focusPolicy';
import useMyUsage from '../../../shared/hooks/useMyUsage';
import { formatDeletionDate, upcomingDeletion } from '../../../utils/chatDeletion';
import './ChatInput.css';

// The command menu of the iAssistant patterns ("+" and "/"), loaded with the
// first composer that shows it.
const CommandMenu = lazyWithRetry(() => import('./command-menu/CommandMenu'));

/**
 * Stable empty default for the `messages` prop: a fresh `[]` per render would
 * invalidate the memoized history fragments and re-run the token estimate on
 * every render for surfaces that don't pass a conversation.
 */
const NO_MESSAGES = [];
// Stable, so memos that depend on the selection keep their identity.
const NO_TOOLS = [];

/** Format elapsed seconds as m:ss for the recording timer. */
const formatElapsed = seconds => {
  const total = Math.floor(seconds || 0);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};

/**
 * Chat input component following Claude's design
 * Two-line layout:
 * - Top line: User input (auto-expanding textarea)
 * - Bottom line: Actions menu (+), model selector, send/stop button
 */
function ChatInput({
  app,
  value,
  onChange,
  onSubmit,
  isProcessing,
  onCancel,
  // Sub-agents of the running answer that a stop stops too: named on the Stop button.
  runningSubAgents = 0,
  onVoiceInput,
  onVoiceCommand,
  // Voice mode (a spoken conversation with the app): `onVoiceMode` starts it and
  // is only passed when voice mode is available here. The button sits right next
  // to Send; `voiceModeActive` is true while the voice view is open, which owns
  // the input area, so dictation is held back.
  onVoiceMode = null,
  voiceModeActive = false,
  // A dialog opened from the page (the usage guide) is open over the composer:
  // finishing an answer must not pull the focus out of it. Also a function, asked
  // at the moment the input would take the focus (a host that decides by where the
  // focus is then: the test chat of the app editor, see AppTestPanel).
  autoFocusSuspended = false,
  // Record (distinct from dictation onVoiceInput): the recording goes to the
  // selected model like an uploaded audio file.
  onRecordTranscription = null,
  transcriptionRecordEnabled = false,
  isRecordingTranscription = false,
  recordTranscriptionElapsed = 0,
  // A transcription model is selected: it takes audio and video only, so there
  // is nothing to type.
  audioOnly = false,
  onFileSelect,
  allowEmptySubmit = false,
  inputRef = null,
  formRef = null,
  disabled = false,
  uploadConfig = {},
  selectedFile = null,
  showUploader: _externalShowUploader = undefined,
  onToggleUploader: _onToggleUploader = null,
  magicPromptEnabled = false,
  onMagicPrompt = null,
  showUndoMagicPrompt = false,
  onUndoMagicPrompt = null,
  magicPromptLoading = false,
  // `null`: the app offers no tool selection; left out: nothing selected yet.
  enabledTools: enabledToolsProp,
  onEnabledToolsChange = null,
  // `@agent`: (agentId, task) => void; hands the chat over to the agent (a stored chat with a message).
  onHandOffToAgent = null,
  // `@workflow` with more than one input: (workflow) => Promise<boolean>; true when the chat
  // shows its form, so no mention is written.
  onOpenWorkflowForm = null,
  websearchEnabled = false,
  onWebsearchEnabledChange = null,
  // Sub-agents (#4668): off means the person wants none in this chat.
  subAgentsEnabled = true,
  onSubAgentsEnabledChange = null,
  // Integration scopes (#3050), from `useIntegrationScopes`: picked in the
  // "+" menu, shown as a chip under the composer.
  integrationScopes = null,
  onIntegrationScopeChange = null,
  // The searches attached to the chat (iFinder's "Attach this search"), which
  // its integration searches inside: one chip each, with a remove button.
  attachedSearches = null,
  onRemoveAttachedSearch = null,
  // Ephemeral (incognito-style) chat. When on, the chat is a temporary one: it
  // is stored like any chat but never listed in the history, and it is deleted
  // `chats.temporaryRetentionHours` after its last activity. The toggle renders
  // below the input, aligned with the send button.
  ephemeral = false,
  onEphemeralChange = null,
  // When the open kept chat is deleted (`deletesAt` of the stored chat): shown
  // once the date is close, with a hint that a new message keeps it.
  deletesAt = null,
  // Optional node (e.g. the AI disclaimer) rendered centered on the same
  // tight line as the ephemeral toggle, directly below the input box.
  disclaimer = null,
  // Optional node (e.g. the usage guide button) rendered at the left of that
  // line, opposite the ephemeral toggle.
  leadingAction = null,
  // Per-message host-context toggles. Surfaced under the `+` menu when
  // the embedded host (Outlook taskpane / browser extension side panel)
  // declares any in its EmbeddedHostAdapter.contextToggles. Empty in the
  // main web app — no toggles render and the props are inert.
  hostContextFlags = null,
  onHostContextFlagChange = null,
  // The projects of the chat (`{ containerProjectId, value, disabled,
  // attached, attachDisabled }`): chips beside the input for the project it
  // runs in and the ones it draws on, and the choice of the latter in the `+`
  // menu. Omitted where the chat takes no projects (embedded, start page,
  // canvas, office).
  projectContext = null,
  // A passage quoted from the workspace pane (`{ mode, text, source: { name } }`),
  // shown above the text and sent with it; `onRemoveQuote` drops it.
  quote = null,
  onRemoveQuote = null,
  // Where the "+" menu and the model list open: 'up' over the composer (a chat,
  // composer at the bottom of the page) or 'down' (the start page and the project
  // page, composer near the top: opening up put the menu far from the "+").
  menuDirection = 'up',
  // Model selection props
  models = [],
  selectedModel = null,
  onModelChange = null,
  currentLanguage = 'en',
  showModelSelector = true,
  // Image generation props
  model = null,
  imageAspectRatio = null,
  imageQuality = null,
  onImageAspectRatioChange = null,
  onImageQualityChange = null,
  // Skills in the `/` picker (skills feature on, and the app has skills or the
  // user may use personal skills in it). A picked skill is inserted as
  // `/<skill-name> ` into the text; the server activates it from there.
  skillsSlashEnabled = false,
  // Conversation so far. Every prior message is re-sent on each turn, so the
  // context-window indicator has to count the whole history — not just the
  // pending message (issue #2283). Optional: surfaces without it simply show
  // the pending input's share of the window.
  messages = NO_MESSAGES,
  // The chat, for the tokens it has used so far (the ring below the input).
  chatId = null,
  // Mirrors the app/user "send chat history" setting. When off, no history is
  // re-sent and the estimate covers the pending message only.
  sendChatHistory = true,
  // Clarification state
  clarificationPending = false, // When true, input is disabled waiting for clarification answer
  // Document token size warning
  fileTokenWarning = null,
  // Additional context text contributed by the host (e.g. Outlook email body +
  // pinned emails) that will be appended to the outgoing message. Included in
  // the live token-count estimate so the context-window indicator reflects what
  // will actually be sent to the LLM.
  extraContextText = '',
  // For a page that mounts more than one composer for a chat (`useFileUploadHandler`):
  // `isAttachmentProcessing` says that a file is still being processed in any of
  // them, `onAttachmentProcessingChange(id, busy)` is how this composer reports its
  // own uploader. Optional: without them the composer waits for its own uploader only.
  isAttachmentProcessing = false,
  onAttachmentProcessingChange = undefined,
  // "iFinder documents…" in the "+" menu: opens the iFinder browser that
  // attaches to this chat (`useIFinderChatAttach`). Omitted where the chat
  // does not offer it.
  onAttachIFinder = undefined,
  // Optional cap for the auto-grow textarea, in lines. Defaults to 5 lines in
  // single-line mode and 12 in multiline mode. The Outlook taskpane passes 3
  // so the input doesn't dominate the small task pane when the user pastes a
  // long prompt — issue #1467. It wins over the app's `inputMode.rows`.
  maxRows = null,
  // The conversation has started: the composer is one line that grows as the
  // user types, instead of the app's `inputMode.rows`, which are for the empty
  // chat (#3520). The page decides; the composer would lose its own notion of
  // "sent" on every remount.
  compact = false,
  // Offer a button that expands the composer to about half the pane, for a
  // long prompt in a host that caps it at a few lines (#3524). Only the Outlook
  // task pane turns it on. The expanded box collapses on send, on Escape, on a
  // second click and when the conversation starts or a new one does.
  expandable = false,
  // A message while iHub is working (#3191): opt in, given only by the chat page
  // when the server says this person may send into the running answer
  // (`maySteer`). `{ enabled, ready, blockedReason, full, onSteer(text), onSendAfter(text) }`:
  // `ready` false while the turn's run has not started (nothing to send into yet),
  // `blockedReason` while a question or an approval waits, `full` with 20 waiting.
  // While a turn runs with it, the text field stays open, Stop and Send are two
  // controls (and a menu with "Send after this answer"), and Enter never stops.
  // Left out (the Outlook pane, the canvas, the start page, the extension), the
  // composer keeps its single Send/Stop button.
  whileRunning = null,
  // What waits in the chat (the strip of messages for the running answer, the
  // notices of the ones not delivered): rendered inside the composer, above the text.
  pendingWork = null
}) {
  const { t, i18n } = useTranslation();
  // The record button's name and tooltip: what a press does now.
  const recordLabel = isRecordingTranscription
    ? t('transcription.stopRecording', 'Stop recording and send')
    : t('transcription.record', 'Record audio for the selected model');
  const { uiConfig } = useUIConfig();
  const { platformConfig } = usePlatformConfig();
  // How long the person's temporary chats are kept: their groups may change
  // it, so the installation value is only the fallback.
  const { data: myUsage } = useMyUsage({ enabled: ephemeral });
  const temporaryHours =
    myUsage?.retention?.temporaryChatsHours ?? platformConfig?.chats?.temporaryRetentionHours ?? 24;
  const deletion = ephemeral ? null : upcomingDeletion(deletesAt);
  // The embedded host (Outlook taskpane, browser extension) and its context toggles.
  const embeddedHost = useEmbeddedHost();
  const featureFlags = useFeatureFlags();
  const localInputRef = useRef(null);
  const actualInputRef = inputRef || localInputRef;
  const workflowSearchRef = useRef(null);
  const openDialogRef = useRef(null);
  const [showCloudStoragePicker, setShowCloudStoragePicker] = useState(false);
  const [cloudStorageProvider, setCloudStorageProvider] = useState(null);
  // iAssistant patterns: "+" and "/" open one command menu (CommandMenu).
  const [commandMenu, setCommandMenu] = useState({ open: false, via: 'plus' });
  // The open `/` picker's place: `{ anchor: null }` in an empty input (the
  // pick becomes the input), `{ anchor: n }` for a `/` typed after whitespace
  // at offset n (the pick replaces that `/`); null while no pick is pending.
  // See utils/slashCommand.
  const slashPickRef = useRef(null);
  // Take the pending pick, once. `{ anchor, atCaret }`: `atCaret` for the
  // command menu's "+", which inserts at the caret without consuming anything.
  const takeSlashPick = () => {
    const pending = slashPickRef.current;
    slashPickRef.current = null;
    return pending || { anchor: null, atCaret: false };
  };
  const [showWorkflowSearch, setShowWorkflowSearch] = useState(false);
  const [modelAlertAcknowledged, setModelAlertAcknowledged] = useState(false);
  // An attachment is still being processed (the audio of a video is extracted):
  // a message sent now would go without it, and it would join the next one.
  const { attachmentProcessing, onProcessingChange: handleAttachmentProcessingChange } =
    useAttachmentProcessing(isAttachmentProcessing, onAttachmentProcessingChange);
  const sendBlockedByAttachment = attachmentProcessing && !isProcessing;
  // A turn runs and this person may send into it (`whileRunning`, #3191).
  const steering = Boolean(whileRunning?.enabled) && isProcessing;

  // The browser check of the content guardrails (#4432): what the guardrails
  // whose browser check is on find while the text is typed, and a question
  // before a message with such a finding is sent. The server checks anyway.
  // The chat whose "Send masked" values this tab keeps (#4434 Q5).
  const maskScope = useBrowserMaskScope();
  const composerGuardrails = useComposerGuardrails({
    appId: app?.id || null,
    modelId: selectedModel || null,
    language: currentLanguage,
    text: value,
    enabled: !disabled,
    maskScope
  });
  const guardrailPrompt = useGuardrailPrompt();
  const announce = useAnnounce();
  const guardrailFound = composerGuardrails.found
    ? foundCounts(t, i18n.language, composerGuardrails.found)
    : '';
  const announcedFindingRef = useRef('');
  useEffect(() => {
    // Said once when it changes, not on every key.
    if (guardrailFound && guardrailFound !== announcedFindingRef.current) {
      announce(
        t('guardrails.composer.found', 'Looks like: {{found}}', {
          found: guardrailFound,
          interpolation: { escapeValue: false }
        })
      );
    }
    announcedFindingRef.current = guardrailFound;
  }, [guardrailFound, announce, t]);
  // The masked text waits for the page to take it, then goes out.
  const maskedSendRef = useRef(null);
  // The browser check of a send is under way: another send waits for it, and
  // a draft changed meanwhile is not sent or masked (`submitAfterGuardrails`).
  const guardrailCheckRef = useRef(false);
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  // The answer waits for the person (a question or an approval above): the text
  // field stays focusable, but takes no text. A pause for a question is no
  // longer processing, so this does not depend on the run going on.
  const steerBlocked = Boolean(whileRunning?.enabled) && Boolean(whileRunning?.blockedReason);
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  // The menu belongs to a running turn; it closes with it (adjusted while rendering).
  if (sendMenuOpen && !steering) setSendMenuOpen(false);
  const sendMenuId = useId();
  const steerHintId = useId();
  const steerBlockedId = useId();
  // Why attach, the model selector and voice mode are off while a turn runs with
  // `whileRunning`: on each control as its title and its accessible description.
  const availableAfterId = useId();
  const availableAfter = steering
    ? t('chat.steer.availableAfter', 'Available when the answer is finished')
    : null;
  const sendMenuButtonRef = useRef(null);
  const stopButtonRef = useRef(null);
  const sendAfterItemRef = useRef(null);
  const sendMenuRef = useRef(null);
  // Whether the focus was in the send menu when it closed for want of its action.
  const menuFocusRef = useRef(false);

  const promptsListEnabled =
    uiConfig?.promptsList?.enabled !== false && app?.features?.promptsList !== false;
  // The ephemeral toggle is shown unless the app explicitly disables the
  // setting (same gate the settings dialog used before the toggle moved here).
  const ephemeralToggleAvailable =
    typeof onEphemeralChange === 'function' && app?.settings?.ephemeral?.enabled !== false;
  const slashCommandEnabled = promptsListEnabled || skillsSlashEnabled;
  // Callers pass `null` on purpose (no tool selection), so it is told apart
  // from a prop that was left out (an empty selection).
  const offersToolSelection = enabledToolsProp !== null;
  const enabledTools = enabledToolsProp === undefined ? NO_TOOLS : enabledToolsProp;
  // The integrations picker (#2923): one row per integration of the app,
  // from the server; the "+" menu, the chips and `@` all show these rows.
  const picker = useIntegrationPicker({
    app: offersToolSelection && appToolRefs(app).length > 0 ? app : null,
    language: currentLanguage,
    enabledTools,
    onEnabledToolsChange
  });
  const mentionIntegrations = useMemo(
    () =>
      typeof onEnabledToolsChange === 'function'
        ? picker.rows
            .filter(row => row.connection?.status !== 'unavailable')
            .map(row => ({
              id: row.id,
              name: row.name,
              description: row.description,
              on: isRowOn(row, enabledTools)
            }))
        : [],
    [picker.rows, enabledTools, onEnabledToolsChange]
  );
  const agentMentionsEnabled = typeof onHandOffToAgent === 'function';
  const workflowMentionsEnabled =
    (featureFlags.isEnabled('workflows', true) &&
      Array.isArray(app?.workflows) &&
      app.workflows.length > 0) ||
    mentionIntegrations.length > 0 ||
    agentMentionsEnabled;

  // Derive the @mention query from the current input value
  const mentionQuery = showWorkflowSearch ? value.match(/@([\w.-]*)$/)?.[1] || '' : '';

  // Get selected model data for hint display
  const selectedModelData = useMemo(() => {
    return models?.find(m => m.id === selectedModel);
  }, [models, selectedModel]);

  // Reset alert acknowledgment when model changes
  useEffect(() => {
    setModelAlertAcknowledged(false);
  }, [selectedModel]);

  // Normalize files to always be an array for consistent rendering
  const normalizedFiles = useMemo(() => {
    if (!selectedFile) return [];
    return Array.isArray(selectedFile) ? selectedFile : [selectedFile];
  }, [selectedFile]);

  // Tokenize attached document content separately so large files are only
  // re-tokenized when the attachments change — not on every keystroke. The
  // tokenizer chunk is loaded lazily; counts refine once it resolves.
  const fileContent = useMemo(
    () => normalizedFiles.map(f => f?.content || '').join('\n'),
    [normalizedFiles]
  );
  const fileTokens = useEstimatedTokenCount(fileContent);
  // Debounce the typed-message estimate so we don't run the tokenizer on every
  // keystroke (matters for large pasted text).
  const valueTokens = useEstimatedTokenCount(value || '', { debounceMs: 300 });
  // Host-injected context (e.g. Outlook email body + pinned emails) that will
  // be appended to the outgoing message but isn't reflected in `value` or
  // `fileContent`. Debounced lightly since it only changes when the user
  // navigates emails or pins/unpins — not on every keystroke.
  const extraContextTokens = useEstimatedTokenCount(extraContextText || '', { debounceMs: 150 });

  // The conversation so far, flattened into the text fragments that go back to
  // the model on the next turn (message content plus attached document text).
  // Re-tokenized only when the message list actually changes, and per-fragment
  // counts are memoized, so a long conversation is not re-scanned per render.
  // The server owns the window: after a turn it reports how full the window
  // was — the system prompt, the history and everything its tools read, which
  // the client never holds. That count (`context/usage`, stored with the
  // answer) anchors the estimate; only the messages after that answer — and
  // the pending input — are estimated here. Without one (a fresh chat, an
  // older stored chat, history switched off) the whole conversation is.
  const serverContext = useMemo(() => {
    if (sendChatHistory === false || !Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const ctx = messages[i]?.context;
      if (ctx && Number(ctx.inputTokens) >= 0 && Number(ctx.contextWindow) > 0) {
        return {
          inputTokens: Number(ctx.inputTokens),
          index: i,
          // What fills that figure (#4486), when the server split it.
          breakdown: ctx.breakdown || null
        };
      }
    }
    return null;
  }, [messages, sendChatHistory]);

  const historyFragments = useMemo(
    () =>
      conversationTokenFragments(
        serverContext ? messages.slice(serverContext.index + 1) : messages,
        {
          includeHistory: sendChatHistory !== false,
          // The server leaves earlier files out only for a model that can read
          // them back with a tool (`shared/historyFileBudget.js`).
          contextWindow: modelSupportsTools(selectedModelData)
            ? selectedModelData?.contextWindow
            : undefined
        }
      ),
    [messages, serverContext, sendChatHistory, selectedModelData]
  );
  const historyTokens = useEstimatedTokensForFragments(historyFragments, { debounceMs: 150 });

  // The app's system prompt is part of every request. Sources, style/output-format
  // instructions and tool definitions are resolved server-side and stay invisible
  // here, so the estimate remains a lower bound on the real prompt size.
  const systemPromptText = useMemo(
    () => getLocalizedContent(app?.system, currentLanguage) || '',
    [app?.system, currentLanguage]
  );
  const systemTokens = useEstimatedTokenCount(systemPromptText);

  // Estimate how much of the model's context window the next request would
  // consume: system prompt + full conversation + pending input. This is a live,
  // client-side estimate using the shared tokenizer; the provider-reported count
  // after each turn is authoritative. Null when the model exposes no context window.
  // Note: extraContextTokens (e.g. Outlook email body / pinned emails) can make
  // pendingTokens non-zero even when no text has been typed and no files attached.
  const contextUsage = useMemo(() => {
    const contextWindow = selectedModelData?.contextWindow;
    if (!contextWindow) return null;
    const pendingTokens = valueTokens + fileTokens + extraContextTokens;
    return computeContextUsage({
      contextWindow,
      // The server's count already holds the system prompt and the history up
      // to its answer; messages after it are in `historyTokens`.
      inputTokens:
        (serverContext ? serverContext.inputTokens : systemTokens) + historyTokens + pendingTokens,
      maxOutputTokens: selectedModelData?.maxOutputTokens || 0
    });
  }, [
    selectedModelData,
    fileTokens,
    valueTokens,
    extraContextTokens,
    historyTokens,
    systemTokens,
    serverContext
  ]);

  // What fills the window (#4486): the server's split plus what came after it.
  const contextBreakdown = useMemo(
    () =>
      contextUsage
        ? contextPartsOf({
            serverBreakdown: serverContext?.breakdown || null,
            systemTokens,
            addedTokens:
              contextUsage.inputTokens - (serverContext ? serverContext.inputTokens : systemTokens),
            totalTokens: contextUsage.inputTokens
          })
        : null,
    [contextUsage, serverContext, systemTokens]
  );

  // Warn as the window fills up: the indicator is the only place a user can see
  // a multiturn conversation approaching the limit.
  const contextUsageTone = !contextUsage
    ? 'text-fg-muted'
    : contextUsage.remaining <= 0
      ? 'text-red-600 dark:text-red-400'
      : contextUsage.usedRatio >= 0.85
        ? 'text-amber-700 dark:text-amber-400'
        : 'text-action';

  // Determine input mode configuration
  const inputMode = app?.inputMode;
  const multilineMode = inputMode?.type === 'multiline' || inputMode === 'multiline';
  const [expandedByUser, setExpandedByUser] = useState(false);
  // A chat that starts, or a new chat, starts collapsed. Adjusted while
  // rendering, so the box never paints expanded for a frame.
  const [expandedForCompact, setExpandedForCompact] = useState(compact);
  if (expandedForCompact !== compact) {
    setExpandedForCompact(compact);
    setExpandedByUser(false);
  }
  const expanded = expandable && expandedByUser;
  const lineLimitInput = {
    multiline: multilineMode,
    rows: inputMode?.rows,
    compact,
    maxRows
  };
  const { minLines, maxLines } = composerLineLimits({ ...lineLimitInput, expanded });
  // A composer that starts at one line: a started chat, or a single-line app
  // anywhere (the start page, an empty chat). Its text row is as tall as the
  // toolbar row (the padding is in ChatInput.css), and the icons in it sit on
  // its one line. Not when expanded, where the multi-line padding applies.
  const startsOneLine = composerLineLimits(lineLimitInput).minLines === 1;
  const oneLine = startsOneLine && !expanded;
  const textRowIconTop = oneLine ? 'top-4 sm:top-5' : 'top-3';

  // How to send, for screen readers always and on screen while a multi-line
  // draft is being written: there Enter starts a new line, which a one-line
  // box does not suggest.
  const sendHintId = useId();
  const sendHint = multilineMode
    ? t('chat.sendShortcutHint', '{{submit}} to send', { submit: submitShortcutLabel() })
    : t('chat.sendEnterHint', 'Enter to send');
  const showSendHint = multilineMode && Boolean(value?.trim()) && !isProcessing;

  // First check for direct placeholder prop, then app.messagePlaceholder, then default
  const customPlaceholder = app?.messagePlaceholder
    ? typeof app.messagePlaceholder === 'object'
      ? app.messagePlaceholder[i18n.language] || app.messagePlaceholder.en
      : app.messagePlaceholder
    : null;

  // Determine placeholder text based on state
  let defaultPlaceholder;
  if (steerBlocked) {
    defaultPlaceholder = t('chat.steer.blockedPlaceholder', 'Answer the question above first');
  } else if (steering) {
    defaultPlaceholder = t('chat.steer.placeholder', 'Add an instruction for the running answer…');
  } else if (clarificationPending) {
    // When waiting for clarification response, show a helpful message
    defaultPlaceholder = t(
      'pages.appChat.answerQuestionAbove',
      'Please answer the question above to continue'
    );
  } else if (isProcessing) {
    defaultPlaceholder = t('pages.appChat.thinking');
  } else if (audioOnly) {
    defaultPlaceholder = t(
      'transcription.audioOnlyPlaceholder',
      'Upload an audio or video file, or press record, to get its transcript'
    );
  } else if (customPlaceholder) {
    defaultPlaceholder = customPlaceholder;
  } else if (allowEmptySubmit) {
    defaultPlaceholder = t('pages.appChat.optionalMessagePlaceholder', 'Type here (optional)...');
  } else {
    defaultPlaceholder = t('pages.appChat.messagePlaceholder', 'Type here...');
  }

  // Disable input when clarification is pending or when model requires alert acknowledgment
  const requiresAlertAcknowledgment =
    selectedModelData?.hint?.level === 'alert' && !modelAlertAcknowledged;
  const isInputDisabled = disabled || clarificationPending || requiresAlertAcknowledgment;
  // Sending into the running answer is blocked by what blocks any send (the
  // composer is disabled, a model alert is not acknowledged); Stop stays.
  const canSteer =
    steering &&
    !steerBlocked &&
    !disabled &&
    !requiresAlertAcknowledgment &&
    whileRunning?.ready !== false &&
    whileRunning?.full !== true &&
    Boolean(value?.trim());
  // The send menu closes once its action is no longer available (the queue
  // filled, the field was emptied), as with the turn (adjusted while rendering).
  if (sendMenuOpen && steering && !canSteer) {
    // Still on screen: whether the focus is in it decides where it goes.
    menuFocusRef.current = Boolean(sendMenuRef.current?.contains(document.activeElement));
    setSendMenuOpen(false);
  }

  const focusInputAtEnd = useCallback(() => {
    if (actualInputRef.current) {
      const el = actualInputRef.current;
      el.focus();
      const len = el.value.length;
      // Move cursor to the end so users can continue typing
      el.setSelectionRange(len, len);
    }
  }, [actualInputRef]);

  // Focus the input with the caret at `at` (clamped), after React rendered
  // the new value.
  const focusInputAt = useCallback(
    at => {
      setTimeout(() => {
        const el = actualInputRef.current;
        if (!el) return;
        el.focus();
        const position = Math.min(at, el.value.length);
        el.setSelectionRange(position, position);
      }, 0);
    },
    [actualInputRef]
  );

  // Back to the input after the picker closed without a pick: a `/` typed
  // after whitespace stays as a literal slash, with the caret behind it.
  // Called once per pick (Escape reaches the picker twice).
  const returnFromPicker = useCallback(() => {
    const pending = slashPickRef.current;
    if (!pending) return;
    slashPickRef.current = null;
    if (typeof pending.anchor === 'number') {
      focusInputAt(pending.atCaret ? pending.anchor : pending.anchor + 1);
    } else setTimeout(() => focusInputAtEnd(), 0);
  }, [focusInputAt, focusInputAtEnd]);

  // A prompt picked from the `/` search: its variables are asked for first,
  // then the text goes into the input — never sent — with the caret where
  // `{{content}}` was, or at the end. In an empty input the prompt becomes
  // the input; after whitespace it replaces the typed `/`. Resolves to
  // whether it was inserted.
  const { launch: launchPrompt, dialog: promptVariablesDialog } = usePromptLauncher();
  const insertPrompt = useCallback(
    async prompt => {
      const result = await launchPrompt(prompt);
      if (!result) {
        returnFromPicker();
        return false;
      }
      const pick = takeSlashPick();
      const next = pick.atCaret
        ? insertAtCaret(value, pick.anchor, result.text, result.caret)
        : insertAtSlash(value, pick.anchor, result.text, result.caret);
      onChange({ target: { value: next.value } });
      focusInputAt(next.caret);
      return true;
    },
    [launchPrompt, onChange, value, returnFromPicker, focusInputAt]
  );

  // A skill picked from the `/` search is not sent: `/<skill-name> ` goes
  // into the text at the picker's place, and the user keeps typing. The
  // server activates the skills named by `/name` tokens in the message.
  const insertSkill = useCallback(
    skill => {
      const pick = takeSlashPick();
      const next = pick.atCaret
        ? insertAtCaret(value, pick.anchor, `/${pickerSkillToken(skill)}`, null, {
            trailingSpace: true
          })
        : insertSkillAtSlash(value, pick.anchor, pickerSkillToken(skill));
      onChange({ target: { value: next.value } });
      focusInputAt(next.caret);
      return true;
    },
    [onChange, value, focusInputAt]
  );

  // The command menu has a picker when the server lists rows for the app (the
  // ask-the-user channel is never one), or web search, scopes, storage or image
  // generation.
  const hasTools = offersToolSelection && (picker.rows.length > 0 || picker.loading);
  // Local upload (paper-clip + dropzone) is independent from cloud storage
  // upload, which is rendered as separate entries in the actions menu.
  const localUploadEnabled = uploadConfig?.localUploadEnabled === true;
  // The storage providers the app binds and the user may use
  // (`useFileUploadHandler`).
  const cloudStorageProviders = uploadConfig?.cloudStorage?.providers || [];
  const hasCloudProviders = cloudStorageProviders.length > 0;
  const offeredProjects = useOfferedProjects(projectContext);
  const visibleScopes =
    onIntegrationScopeChange && Array.isArray(integrationScopes)
      ? integrationScopes.filter(
          integration => integration.scopePicker !== 'hidden' && integration.scopes?.length > 0
        )
      : [];
  const websearchAvailable =
    app?.websearch?.enabled === true &&
    typeof onWebsearchEnabledChange === 'function' &&
    modelSupportsWebSearch(app, model) !== false;
  const subAgentsSwitch =
    typeof onSubAgentsEnabledChange === 'function'
      ? { available: true, enabled: subAgentsEnabled !== false, onChange: onSubAgentsEnabledChange }
      : null;
  const hasPicker =
    hasTools ||
    websearchAvailable ||
    visibleScopes.length > 0 ||
    hasCloudProviders ||
    model?.supportsImageGeneration === true;
  // The host's "Include …" toggles (browser extension) give the menu a section
  // of its own.
  const hasHostContextToggles =
    Boolean(onHostContextFlagChange) &&
    Array.isArray(embeddedHost?.contextToggles) &&
    embeddedHost.contextToggles.length > 0;

  // Handler to trigger file upload dialog via ref
  const handleAttachFile = useCallback(() => {
    openDialogRef.current?.();
  }, []);

  // Handler for cloud provider selection
  const handleCloudProviderSelect = useCallback(provider => {
    setCloudStorageProvider(provider);
    setShowCloudStoragePicker(true);
  }, []);

  // Handler for cloud file selection - merges with existing files
  const handleCloudFileSelect = useCallback(
    cloudFiles => {
      const files = Array.isArray(selectedFile) ? selectedFile : selectedFile ? [selectedFile] : [];
      // Tag cloud files with source information
      const taggedCloudFiles = cloudFiles.map(file => ({
        ...file,
        source: cloudStorageProvider
      }));
      const merged = [...files, ...taggedCloudFiles];
      onFileSelect(merged.length === 1 ? merged[0] : merged);
      setShowCloudStoragePicker(false);
      setCloudStorageProvider(null);
    },
    [selectedFile, onFileSelect, cloudStorageProvider]
  );

  // Handler for local file selection - preserves cloud-sourced files.
  // The uploader hands back every local file it holds (the earlier picks plus the new ones),
  // and local files carry `source: 'local'` too, so only the cloud-sourced ones the
  // uploader does not already return are kept; keeping the local ones would add them twice.
  const handleLocalFileSelect = useCallback(
    localFiles => {
      const files = Array.isArray(selectedFile) ? selectedFile : selectedFile ? [selectedFile] : [];
      const localFilesArray = (Array.isArray(localFiles) ? localFiles : [localFiles]).filter(
        Boolean
      );
      const returned = new Set(localFilesArray.map(file => entryKey(file)));
      const cloudFiles = files.filter(
        f => f.source && f.source !== 'local' && !returned.has(entryKey(f))
      );
      const merged = [...cloudFiles, ...localFilesArray];
      onFileSelect(merged.length === 0 ? null : merged.length === 1 ? merged[0] : merged);
    },
    [selectedFile, onFileSelect]
  );

  // When processing finishes, refocus the input field. Not while voice mode is
  // open: the composer is covered then, and a focused textarea behind the view
  // takes the Space of the next push-to-talk turn, announces "Type your
  // message" and sends a typed turn voice mode knows nothing about. Read
  // through a ref, not as a dependency: ending voice mode must not refocus the
  // input either, the voice view hands focus back to the button that opened it.
  // The same goes for a dialog over the page (`autoFocusSuspended`): a focus
  // trap only handles the keys pressed inside it, so a focused composer behind
  // the dialog would take the typing and the next Tab; closing it returns the
  // focus to the control that opened it.
  const voiceModeActiveRef = useRef(voiceModeActive);
  voiceModeActiveRef.current = voiceModeActive;
  const autoFocusSuspendedRef = useRef(autoFocusSuspended);
  autoFocusSuspendedRef.current = autoFocusSuspended;
  // At the end of a turn the focus comes back only when nobody else holds it
  // (`focusIsFree`): a card that took it (an approval, a question) keeps it, and
  // a person typing in another field (the app search) keeps typing there. The
  // focus placed here is the page's, not the person's (`noteAutoFocus`): a card
  // that arrives a moment later, because the turn ended to ask, still takes it.
  // Text not sent yet is lost when the page reloads itself.
  const hasDraft = typeof value === 'string' && value.trim() !== '';
  useEffect(() => (hasDraft ? holdReload() : undefined), [hasDraft]);

  const wasProcessingRef = useRef(isProcessing);
  useEffect(() => {
    const turnEnded = wasProcessingRef.current && !isProcessing;
    wasProcessingRef.current = isProcessing;
    const suspended = autoFocusSuspendedRef.current;
    if (isProcessing || voiceModeActiveRef.current) return;
    if (typeof suspended === 'function' ? suspended() : suspended) return;
    // A dialog the host does not know of (the project page's "Add documents"
    // opens while its composer still loads) keeps the focus as well.
    if (modalOpenOutside(actualInputRef.current)) return;
    if (turnEnded && !focusIsFree()) return;
    focusInputAtEnd();
    noteAutoFocus(actualInputRef.current);
  }, [isProcessing, focusInputAtEnd, actualInputRef]);

  // Fit the textarea to its content. The lower and upper limits are CSS
  // (ChatInput.css, from `--composer-min-lines` / `--composer-max-lines`), so
  // the first paint already has the right size and there is one cap, not two.
  // A layout effect: a draft that is sent, or a chat that starts, shrinks the
  // box before the next paint rather than one frame after it.
  useLayoutEffect(() => {
    const textarea = actualInputRef.current;
    if (!textarea) return undefined;

    const autoResize = () => {
      // `auto` first, so the box can shrink to the content's height.
      textarea.style.height = 'auto';
      const borders = textarea.offsetHeight - textarea.clientHeight;
      const contentHeight = textarea.scrollHeight + borders;
      textarea.style.height = `${contentHeight}px`;
      // A scrollbar only once the content outgrows the cap: below it, a
      // rounding pixel must not show one.
      const maxHeight = Number.parseFloat(getComputedStyle(textarea).maxHeight);
      textarea.style.overflowY = contentHeight > maxHeight ? 'auto' : 'hidden';
    };

    autoResize();
    textarea.addEventListener('input', autoResize);
    return () => {
      textarea.removeEventListener('input', autoResize);
    };
  }, [value, minLines, maxLines, expanded, actualInputRef]);

  // While a turn runs (`whileRunning`): the text goes to the running answer,
  // read at its next step. Never a stop.
  const submitWhileRunning = () => {
    if (canSteer) whileRunning?.onSteer?.(value);
    setTimeout(() => focusInputAtEnd(), 0);
  };

  // "Send after this answer" (menu item, Alt+Enter): the next message once the answer is done.
  const handleSendAfter = () => {
    setSendMenuOpen(false);
    if (canSteer) whileRunning?.onSendAfter?.(value);
    setTimeout(() => focusInputAtEnd(), 0);
  };

  // Focus that was in the send menu when it went away (its action became
  // unavailable) goes back to the text field, never to the page; to Stop when
  // the field is disabled and cannot take it.
  useEffect(() => {
    if (sendMenuOpen || !menuFocusRef.current) return;
    menuFocusRef.current = false;
    if (!document.activeElement || document.activeElement === document.body) {
      const field = actualInputRef.current;
      if (field && !field.disabled) field.focus();
      else stopButtonRef.current?.focus();
    }
  }, [sendMenuOpen, actualInputRef]);

  // The send menu: closed by a press outside it, by Escape and by Tab.
  useEffect(() => {
    if (!sendMenuOpen) return undefined;
    const onPointer = event => {
      if (sendMenuRef.current?.contains(event.target)) return;
      if (sendMenuButtonRef.current?.contains(event.target)) return;
      setSendMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [sendMenuOpen]);

  const openSendMenu = ({ focusItem = false } = {}) => {
    setSendMenuOpen(true);
    if (focusItem) setTimeout(() => sendAfterItemRef.current?.focus(), 0);
  };

  const handleSendMenuItemKeyDown = e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setSendMenuOpen(false);
      sendMenuButtonRef.current?.focus();
    } else if (e.key === 'Tab') {
      setSendMenuOpen(false);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      // One item: the arrows keep it.
      e.preventDefault();
      sendAfterItemRef.current?.focus();
    }
  };

  // A submit of the form itself (an MCP app's `requestSubmit()`, a starter
  // prompt) sends nothing while an answer runs, as before: only the Send control
  // and the text field's shortcuts send into the running answer.
  const handleFormSubmit = e => {
    if (steering) {
      e.preventDefault();
      return;
    }
    handleSubmit(e);
  };

  const handleSubmit = e => {
    e.preventDefault();
    if (steering) {
      submitWhileRunning();
      return;
    }
    // A form submit (a starter prompt, `send=true`, an MCP app) does not go
    // through the disabled Send button: an unacknowledged alert blocks it here.
    if (
      (value.trim() || allowEmptySubmit) &&
      !isProcessing &&
      !sendBlockedByAttachment &&
      !requiresAlertAcknowledgment
    ) {
      if (composerGuardrails.guardrails.length > 0 && value.trim()) {
        if (guardrailCheckRef.current) return;
        guardrailCheckRef.current = true;
        void submitAfterGuardrails(e, value).finally(() => {
          guardrailCheckRef.current = false;
        });
        return;
      }
      sendNow(e);
    }
  };

  function sendNow(e) {
    onSubmit(e);
    setExpandedByUser(false);
    // Keep focus on the input so the user can continue typing
    setTimeout(() => {
      focusInputAtEnd();
    }, 0);
  }

  /**
   * The browser check before a message goes out (#4432): in test mode it only
   * counts what it would have warned about; in active mode a guardrail that
   * warns or blocks asks first. Edit keeps the text, Send masked sends it with
   * placeholders, Send anyway sends it and answers the server's question too.
   * A draft the person changed while the check or the dialog ran is theirs:
   * nothing of it is sent or masked, and the next send checks it anew.
   */
  async function submitAfterGuardrails(e, text) {
    let results = [];
    try {
      results = await composerGuardrails.check(text);
    } catch {
      results = [];
    }
    if (latestValueRef.current !== text) return;
    const { byId } = composerGuardrails;
    const wouldWarn = results.filter(result => byId.get(result.id)?.mode === 'test');
    if (wouldWarn.length > 0) {
      composerGuardrails.report(
        wouldWarn.map(result => ({
          guardrailId: result.id,
          type: 'browser_would_warn',
          kinds: result.kinds
        }))
      );
    }
    const acting = results.filter(result => {
      const guardrail = byId.get(result.id);
      return guardrail?.mode === 'active' && ['warn', 'block'].includes(guardrail.action);
    });
    if (acting.length === 0 || !guardrailPrompt) {
      sendNow(e);
      return;
    }
    const answer = await guardrailPrompt.ask(browserRefusalOf(acting, byId));
    if (latestValueRef.current !== text) return;
    const reportAll = type =>
      composerGuardrails.report(
        acting.map(result => ({ guardrailId: result.id, type, kinds: result.kinds }))
      );
    if (answer?.choice === 'sendMasked') {
      reportAll('masked_in_browser');
      // Numbered on from the chat's earlier placeholders; the values stay in
      // this tab, so the answer shows them again (#4434 Q5).
      // The server's own placeholders in the chat keep their numbers.
      const masked = maskForChat(
        text,
        acting.flatMap(result => result.findings),
        maskScope,
        messages.map(message => message?.content)
      );
      maskedSendRef.current = { text: masked, event: e };
      onChange({ target: { value: masked } });
      return;
    }
    if (answer?.choice === 'sendAnyway') {
      guardrailPrompt.preApprove?.({
        guardrailIds: acting.map(result => result.id),
        reason: answer.reason || '',
        text
      });
      sendNow(e);
      return;
    }
    reportAll('edited');
    setTimeout(() => focusInputAtEnd(), 0);
  }

  const sendNowRef = useRef(sendNow);
  sendNowRef.current = sendNow;
  useEffect(() => {
    // Only once the page took the masked text.
    const pending = maskedSendRef.current;
    if (!pending || pending.text !== value) return;
    maskedSendRef.current = null;
    sendNowRef.current(pending.event);
  }, [value]);

  // Same text area, other limits: the text, the caret and the selection stay.
  // A mouse click leaves the focus in the text area (see the button's
  // `onMouseDown`); from the keyboard it stays on the button.
  const handleToggleExpanded = () => {
    setExpandedByUser(prev => !prev);
  };

  const handleClearInput = () => {
    onChange({ target: { value: '' } });
  };

  // "Stop answer", or "Stop answer and 2 sub-agents" while sub-agents of it work.
  const stopLabel =
    runningSubAgents > 0
      ? t('chat.subAgent.stopWith', { count: runningSubAgents })
      : t('chat.steer.stop', 'Stop answer');

  const handleCancel = e => {
    e.preventDefault(); // Prevent any form submission
    if (onCancel && typeof onCancel === 'function') {
      onCancel();
    }
  };

  // Wrap onChange to detect @mention patterns in the input value
  const handleInputChange = e => {
    onChange(e);

    if (workflowMentionsEnabled) {
      const newVal = e.target.value;
      // Check if the value ends with @<word-chars> (active mention)
      const match = newVal.match(/@([\w.-]*)$/);
      if (match) {
        if (!showWorkflowSearch) setShowWorkflowSearch(true);
      } else if (showWorkflowSearch) setShowWorkflowSearch(false);
    }
  };

  const handleRemoveFile = useCallback(
    index => {
      const files = Array.isArray(selectedFile) ? selectedFile : [selectedFile];
      const updated = files.filter((_, i) => i !== index);
      onFileSelect(updated.length === 0 ? null : updated.length === 1 ? updated[0] : updated);
    },
    [selectedFile, onFileSelect]
  );

  const handleRemoveAll = useCallback(() => {
    onFileSelect(null);
  }, [onFileSelect]);

  // A `/` that opens the prompt picker: in an empty input, or at the start of
  // a word. Returns whether it did.
  const openSlashPicker = e => {
    if (!slashCommandEnabled || commandMenu.open || e.key !== '/') return false;
    const el = actualInputRef.current;
    // The `/` picker: the command menu.
    const showPicker = () => setCommandMenu({ open: true, via: 'slash' });
    if (value === '') {
      e.preventDefault();
      slashPickRef.current = { anchor: null };
      showPicker();
      return true;
    }
    if (!opensSlashPickerMidText(value, el?.selectionStart, el?.selectionEnd)) return false;
    // Typed by hand rather than by the browser: the picker takes focus while
    // the key is still being handled, and the `/` would land in its search
    // field instead. Closing the picker keeps the slash.
    e.preventDefault();
    const anchor = el.selectionStart;
    slashPickRef.current = { anchor };
    onChange({ target: { value: typeSlashAt(value, anchor) } });
    showPicker();
    return true;
  };

  // The command menu from "+": a prompt or skill picked there goes in at the
  // caret (an empty input becomes it), like one picked after a `/`.
  const openCommandMenu = () => {
    const el = actualInputRef.current;
    slashPickRef.current = value
      ? {
          anchor: typeof el?.selectionStart === 'number' ? el.selectionStart : value.length,
          atCaret: true
        }
      : { anchor: null, atCaret: true };
    setCommandMenu({ open: true, via: 'plus' });
  };

  // Closed without a pick: from "/", back to the text (the `/` typed after
  // whitespace stays); from "+", the menu gives the focus back to "+". An
  // action leaves the pending place to the prompt or skill it picks.
  const closeCommandMenu = useCallback(
    reason => {
      setCommandMenu(current => ({ ...current, open: false }));
      if (reason === 'action') return;
      // A press elsewhere goes where it was pressed: the focus is not pulled back.
      if (commandMenu.via === 'slash' && reason !== 'outside') returnFromPicker();
      else slashPickRef.current = null;
    },
    [commandMenu.via, returnFromPicker]
  );

  // Handle key events for the textarea
  const handleKeyDown = e => {
    // Read-only while a question waits above: no key changes the text (no `/`
    // picker), and nothing is sent. Escape still collapses an expanded composer.
    if (steerBlocked && e.key !== 'Escape') return;

    if (openSlashPicker(e)) {
      return;
    }

    // The command menu is open, but the keys still reach the text: its code
    // is still loading, so it has not taken the focus yet. Enter sends
    // nothing (a typed "/summary" is not a message); Escape closes the menu.
    if (commandMenu.open) {
      if (e.key === 'Enter') e.preventDefault();
      if (e.key === 'Escape') {
        e.preventDefault();
        closeCommandMenu('escape');
      }
      return;
    }

    // Forward keyboard events to the workflow mention dropdown when open
    if (showWorkflowSearch && workflowSearchRef.current?.handleKeyDown(e)) {
      return;
    }

    // Escape collapses an expanded composer; the pickers above had their turn.
    if (expanded && e.key === 'Escape') {
      e.preventDefault();
      setExpandedByUser(false);
      return;
    }

    // Enter that confirms the text of an input method (IME) is not a send.
    if (e.key === 'Enter' && (e.nativeEvent?.isComposing || e.keyCode === 229)) return;

    // Alt+Enter while a turn runs: send after this answer.
    if (steering && e.altKey && e.key === 'Enter') {
      e.preventDefault();
      handleSendAfter();
      return;
    }

    // CMD+Enter or CTRL+Enter to submit
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSubmit(e);
      return;
    }

    // In single-line mode, Enter key submits the form
    if (!multilineMode && e.key === 'Enter') {
      e.preventDefault();
      handleSubmit(e);
      return;
    }
  };

  // Extract form content to avoid duplication
  const formContent = (
    <>
      {normalizedFiles.length > 0 && (
        <AttachedFilesList
          files={normalizedFiles}
          onRemoveFile={handleRemoveFile}
          onRemoveAll={handleRemoveAll}
          disabled={isInputDisabled || isProcessing}
        />
      )}

      {fileTokenWarning?.sentInPart?.map(f => (
        <p
          key={f.fileName}
          className="mx-2 mb-2 flex items-start gap-2 text-sm text-fg-muted"
          data-testid="file-sent-in-part"
        >
          <Icon name="information-circle" size="sm" className="mt-0.5 shrink-0" />
          <span>
            {t(
              'errors.fileSentInPart',
              '“{{fileName}}” is very long. The assistant reads the parts that match your question and can look up more. Ask about specific points for the best answer.',
              { fileName: f.fileName }
            )}
          </span>
        </p>
      ))}

      {fileTokenWarning?.contextWindow && (
        <div className="mx-2 mb-2 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
          <span className="mt-0.5 shrink-0">⚠️</span>
          <div className="flex flex-col gap-1">
            <span>
              {(fileTokenWarning.files?.length || 0) > 1
                ? t('errors.documentTooLargeCombined', {
                    fileCount: fileTokenWarning.files.length,
                    estimatedTokens: fileTokenWarning.estimatedTokens.toLocaleString(i18n.language),
                    tokenLimit: fileTokenWarning.contextWindow.toLocaleString(i18n.language)
                  })
                : t('errors.documentTooLarge', {
                    fileName: fileTokenWarning.files?.[0]?.fileName || '',
                    estimatedTokens: fileTokenWarning.estimatedTokens.toLocaleString(i18n.language),
                    tokenLimit: fileTokenWarning.contextWindow.toLocaleString(i18n.language)
                  })}
            </span>
            {(fileTokenWarning.files?.length || 0) > 1 && (
              <ul className="ml-1 list-inside list-disc">
                {fileTokenWarning.files.map((f, idx) => (
                  <li key={idx}>
                    {t('errors.documentTooLargeFileItem', {
                      fileName: f.fileName,
                      estimatedTokens: f.estimatedTokens.toLocaleString(i18n.language)
                    })}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <ModelUsageNotice modelId={selectedModel} />

      {deletion && (
        <p
          className={`mx-2 mb-1 flex items-center justify-center gap-1.5 text-center text-xs ${
            deletion.urgent ? 'font-medium text-warning' : 'text-fg-muted'
          }`}
          data-testid="chat-deletion-notice"
        >
          <Icon name="clock" size="xs" className="shrink-0" />
          <span>
            {t(
              'chat.deletionNotice',
              'This chat will be deleted on {{date}}. Send a message to keep it.',
              { date: formatDeletionDate(deletion.at, i18n.language) }
            )}
          </span>
        </p>
      )}

      {/* Status line above the input: send hint left, ephemeral "not saved"
          notice centered. Rendered as one row to keep vertical space tight. */}
      {(ephemeral || showSendHint) && (
        /* The send hint is left out on mobile: a phone's keyboard has no Ctrl. */
        <div className="mx-2 mb-0.5 flex items-center justify-center gap-2 text-xs sm:grid sm:grid-cols-[1fr_auto_1fr]">
          <span
            className="hidden sm:block min-w-0 truncate text-gray-500 dark:text-gray-400"
            aria-hidden="true"
          >
            {showSendHint && sendHint}
          </span>
          <span className="min-w-0 text-center text-balance text-violet-600 dark:text-violet-400">
            {ephemeral &&
              t(
                'chat.ephemeral.activeNotice',
                'Temporary chat — not saved to your history and deleted {{hours}} hours after its last activity. Until then, members of Governance can read and export it.',
                { hours: temporaryHours }
              )}
          </span>
        </div>
      )}

      <div className="relative">
        {workflowMentionsEnabled && (
          <WorkflowMentionSearch
            ref={workflowSearchRef}
            isOpen={showWorkflowSearch}
            query={mentionQuery}
            app={app}
            onClose={() => setShowWorkflowSearch(false)}
            onSelect={async (workflowId, workflow) => {
              setShowWorkflowSearch(false);
              const formOpened = (await onOpenWorkflowForm?.(workflow)) === true;
              // Replace the @partial at the end of value with @workflowId, or
              // take it out where the workflow asks for its inputs in a form. What
              // was typed while the workflow loaded stays as it is.
              if (latestValueRef.current !== value) return;
              const newValue = value.replace(/@[\w.-]*$/, formOpened ? '' : `@${workflowId} `);
              onChange({ target: { value: newValue } });
              if (!formOpened) setTimeout(() => focusInputAtEnd(), 0);
            }}
            integrations={mentionIntegrations}
            onSelectIntegration={rowId => {
              // An integration is switched on for this chat; the `@partial`
              // goes, the question stays.
              onChange({ target: { value: value.replace(/@[\w.-]*$/, '') } });
              onEnabledToolsChange?.(setRowOn(picker.rows, enabledTools, rowId, true));
              setShowWorkflowSearch(false);
              setTimeout(() => focusInputAtEnd(), 0);
            }}
            agentsEnabled={agentMentionsEnabled}
            onSelectAgent={agentId => {
              // The chat goes to the agent; what was typed is its task.
              const rest = value.replace(/@[\w.-]*$/, '');
              onChange({ target: { value: rest } });
              setShowWorkflowSearch(false);
              onHandOffToAgent?.(agentId, rest.trim());
            }}
          />
        )}

        {/* Model hint banner - shown when selected model has a hint */}
        {selectedModelData?.hint && (
          <div className="mb-2">
            <ModelHintBanner
              key={selectedModel} // Key ensures component resets when model changes
              hint={selectedModelData.hint}
              currentLanguage={currentLanguage}
              onAcknowledge={() => setModelAlertAcknowledged(true)}
            />
          </div>
        )}

        <form
          ref={formRef}
          onSubmit={handleFormSubmit}
          autoComplete="off"
          // F6 cycles sidebar → chat log → composer → workspace pane.
          data-f6-region="composer"
          // A card that appears while focus or text is in here leaves the focus
          // alone (shared/utils/focusPolicy.js).
          data-composer=""
          // The border is a control boundary (WCAG 1.4.11, 3:1): `border-line-control`
          // is gray-500 on white (4.84:1) and gray-400 on gray-800 (5.64:1).
          className={`flex flex-col border rounded-composer bg-white dark:bg-gray-800 shadow-xs focus-within:ring-2 mb-1 ${
            ephemeral
              ? 'border-violet-400 dark:border-violet-500 focus-within:ring-violet-500 focus-within:border-violet-500'
              : 'border-line-control focus-within:ring-focus-composer focus-within:border-focus-composer'
          }`}
        >
          {pendingWork}
          {quote && <ComposerQuote quote={quote} onRemove={onRemoveQuote} />}
          {/* Top line: User input */}
          <div className="relative flex-1">
            <textarea
              autoComplete="off"
              data-lpignore="true"
              data-1p-ignore="true"
              type="text"
              value={value}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              // Not on focus: a chat page focuses the field by itself.
              onPointerDown={composerGuardrails.prepare}
              // While a turn runs with `whileRunning`, the field stays open; with a
              // question above, read-only and still focusable.
              disabled={
                (steering || steerBlocked
                  ? disabled || requiresAlertAcknowledgment
                  : isInputDisabled || isProcessing) || audioOnly
              }
              readOnly={steerBlocked}
              aria-disabled={steerBlocked ? 'true' : undefined}
              className={`chat-input-textarea${compact ? ' chat-input-textarea--compact' : ''}${
                oneLine ? ' chat-input-textarea--one-line' : ''
              }${expanded ? ' chat-input-textarea--expanded' : ''} w-full px-3 ${expandable ? 'pr-16' : 'pr-10'} bg-transparent border-0 focus:ring-0 focus:outline-hidden resize-none dark:text-gray-100 rounded-t-2xl`}
              placeholder={defaultPlaceholder}
              ref={actualInputRef}
              aria-label={t('chat.inputLabel', 'Type your message')}
              aria-describedby={
                steerBlocked
                  ? steerBlockedId
                  : steering
                    ? `${sendHintId} ${steerHintId}`
                    : sendHintId
              }
              // One row, so the content and `--composer-min-lines` decide the
              // height: the browser's default of two would set a floor of its own.
              rows={1}
              style={{ '--composer-min-lines': minLines, '--composer-max-lines': maxLines }}
            />
            <span id={sendHintId} className="sr-only">
              {sendHint}
            </span>
            {steering && (
              <span id={availableAfterId} className="sr-only">
                {availableAfter}
              </span>
            )}
            {steerBlocked && (
              <span id={steerBlockedId} className="sr-only">
                {t('chat.steer.blockedPlaceholder', 'Answer the question above first')}
              </span>
            )}
            {steering && (
              <span id={steerHintId} className="sr-only">
                {t(
                  'chat.steer.hint',
                  '$t(product.nameShort) reads it at the next step of the running answer. Alt+Enter sends it after this answer.'
                )}
              </span>
            )}
            {expandable && (
              <button
                type="button"
                className={`absolute right-3 ${textRowIconTop} text-gray-500 hover:text-gray-600 dark:hover:text-gray-300`}
                // Keep the focus, and with it the caret, in the text area.
                onMouseDown={e => e.preventDefault()}
                onClick={handleToggleExpanded}
                onKeyDown={e => {
                  if (expanded && e.key === 'Escape') {
                    e.preventDefault();
                    setExpandedByUser(false);
                  }
                }}
                aria-expanded={expanded}
                aria-label={
                  expanded
                    ? t('chat.collapseInput', 'Collapse input')
                    : t('chat.expandInput', 'Expand input')
                }
                title={
                  expanded
                    ? t('chat.collapseInput', 'Collapse input')
                    : t('chat.expandInput', 'Expand input')
                }
              >
                <Icon name={expanded ? 'arrows-pointing-in' : 'arrows-pointing-out'} size="sm" />
              </button>
            )}
            {/* Not while the field is read-only: the draft stays as it is. */}
            {value && !steerBlocked && (
              <button
                type="button"
                className={`absolute ${expandable ? 'right-9' : 'right-3'} ${textRowIconTop} text-gray-500 hover:text-gray-600 dark:hover:text-gray-300`}
                onClick={handleClearInput}
                aria-label={t('chat.clearInput', 'Clear input')}
                title={t('common.clear', 'Clear')}
              >
                <Icon name="clearCircle" size="sm" />
              </button>
            )}
          </div>

          {/* Bottom line: Actions menu, model selector, send/stop button */}
          <div className="flex items-center gap-2 px-3 pb-1.5 border-t border-gray-100 dark:border-gray-700/50 pt-1.5 sm:pb-2 sm:pt-2">
            {/* "+": the command menu (iAssistant patterns) */}
            <Suspense fallback={null}>
              <CommandMenu
                isOpen={commandMenu.open}
                openedVia={commandMenu.via}
                onOpen={openCommandMenu}
                onClose={closeCommandMenu}
                disabled={isInputDisabled || isProcessing}
                direction={menuDirection}
                offCount={
                  offersToolSelection
                    ? picker.rows.filter(row => !isRowOn(row, enabledTools)).length
                    : 0
                }
                triggerClassName={`relative p-2 rounded-control text-fg-muted hover:bg-subtle hover:text-fg transition-colors ${
                  commandMenu.open ? 'bg-subtle text-fg' : ''
                }`}
                attach={{
                  localUploadEnabled,
                  onUpload: handleAttachFile,
                  cloudProviders: cloudStorageProviders,
                  onCloudProviderSelect: handleCloudProviderSelect,
                  onIFinder: onAttachIFinder || null,
                  magicPromptEnabled,
                  onMagicPrompt,
                  magicPromptLoading,
                  showUndoMagicPrompt,
                  onUndoMagicPrompt
                }}
                tools={{
                  rows: offersToolSelection ? picker.rows : [],
                  enabledTools,
                  onEnabledToolsChange,
                  websearch: websearchAvailable
                    ? {
                        available: true,
                        enabled: Boolean(websearchEnabled),
                        onChange: onWebsearchEnabledChange
                      }
                    : null,
                  subAgents: subAgentsSwitch,
                  onConnect: picker.connect || null,
                  hasMore: hasPicker
                }}
                context={
                  hasHostContextToggles
                    ? embeddedHost.contextToggles.map(toggle => {
                        const enabled =
                          hostContextFlags?.[toggle.key] ?? toggle.defaultEnabled ?? true;
                        return {
                          key: toggle.key,
                          label: toggle.label,
                          description: toggle.description,
                          enabled,
                          onChange: next => onHostContextFlagChange(toggle.key, next)
                        };
                      })
                    : []
                }
                promptSource={{
                  appId: app?.id,
                  appSkills: app?.skills,
                  allowPersonalSkills: app?.skillSettings?.allowPersonal !== false,
                  selectedSkills: app?.skillSettings?.selected,
                  skillsEnabled: skillsSlashEnabled,
                  promptsEnabled: promptsListEnabled
                }}
                onPick={item => (item._type === 'skill' ? insertSkill(item) : insertPrompt(item))}
                integrations={{
                  rows: offersToolSelection ? picker.rows : [],
                  loading: picker.loading === true,
                  enabledTools,
                  onEnabledToolsChange,
                  websearch: websearchAvailable
                    ? {
                        available: true,
                        enabled: Boolean(websearchEnabled),
                        onChange: onWebsearchEnabledChange
                      }
                    : null,
                  scopeIntegrations: visibleScopes,
                  onScopeChange: visibleScopes.length > 0 ? onIntegrationScopeChange : null,
                  imageGeneration:
                    model?.supportsImageGeneration === true ? (
                      <ImageGenerationControls
                        app={app}
                        model={model}
                        imageAspectRatio={imageAspectRatio}
                        imageQuality={imageQuality}
                        onImageAspectRatioChange={onImageAspectRatioChange}
                        onImageQualityChange={onImageQualityChange}
                      />
                    ) : null,
                  onConnect: picker.connect || null,
                  defaultAppId:
                    app?.id && typeof onEnabledToolsChange === 'function' ? app.id : null
                }}
              />
            </Suspense>

            {/* The projects of the chat: picked in the project picker, shown as chips. */}
            {projectContext && (
              <ChatProjectPicker projectContext={projectContext} offered={offeredProjects} />
            )}
            {projectContext && <ChatProjectChips projectContext={projectContext} />}

            {/* What the next turn can reach: web search and the integrations
                switched on in this chat, with their scope. The switches live
                in the "+" menu. */}
            <IntegrationChips
              rows={picker.rows}
              enabledTools={enabledTools}
              websearch={
                websearchAvailable
                  ? {
                      available: true,
                      enabled: Boolean(websearchEnabled),
                      onChange: onWebsearchEnabledChange
                    }
                  : null
              }
              subAgents={subAgentsSwitch}
              scopeIntegrations={visibleScopes}
              onScopeChange={onIntegrationScopeChange}
              disabled={isInputDisabled || isProcessing}
            />
            <AttachedSearchChips
              searches={attachedSearches || []}
              onRemove={onRemoveAttachedSearch}
              disabled={isInputDisabled || isProcessing}
            />

            {/* Upload icon - shown directly on desktop when enabled */}
            {localUploadEnabled && (
              <button
                type="button"
                onClick={handleAttachFile}
                disabled={isInputDisabled || isProcessing}
                title={availableAfter || t('chatActions.attachFile', 'Attach File')}
                aria-label={t('chatActions.attachFile', 'Attach File')}
                aria-describedby={steering ? availableAfterId : undefined}
                className="hidden md:flex p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
              >
                <Icon name="paper-clip" size="md" />
              </button>
            )}

            {/* Magic Prompt button - shown directly on desktop when enabled */}
            {magicPromptEnabled && !showUndoMagicPrompt && (
              <button
                type="button"
                onClick={onMagicPrompt}
                disabled={isInputDisabled || isProcessing}
                title={t('common.magicPrompt', 'Magic Prompt')}
                aria-label={t('common.magicPrompt', 'Magic Prompt')}
                aria-busy={magicPromptLoading || undefined}
                className="hidden md:flex p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
              >
                {magicPromptLoading ? <MagicPromptLoader /> : <Icon name="sparkles" size="md" />}
              </button>
            )}

            {/* Undo Magic Prompt button - shown directly on desktop when enabled */}
            {showUndoMagicPrompt && (
              <button
                type="button"
                onClick={onUndoMagicPrompt}
                disabled={isInputDisabled || isProcessing}
                title={t('common.undo', 'Undo')}
                aria-label={t('chatActions.undoMagicPrompt', 'Undo magic prompt')}
                className="hidden md:flex p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
              >
                <Icon name="arrowLeft" size="md" />
              </button>
            )}

            {/* Microphone icon - shown directly when enabled */}
            {onVoiceInput && (
              // With the command menu the microphone stays in the row on a phone too.
              <div className="flex">
                <VoiceInputComponent
                  app={app}
                  onSpeechResult={onVoiceInput}
                  inputRef={actualInputRef}
                  disabled={isInputDisabled || isProcessing || voiceModeActive}
                  onCommand={onVoiceCommand}
                />
              </div>
            )}

            {/* Record. Distinct from dictation: the recording goes to the
                selected model — a transcription model answers with the
                transcript, a chat model that takes audio gets it attached. */}
            {transcriptionRecordEnabled && onRecordTranscription && (
              <button
                type="button"
                onClick={onRecordTranscription}
                disabled={isInputDisabled}
                // The name says what a press does now, so it is not also a
                // toggle (aria-pressed with "Stop …" would read "Stop …, pressed").
                aria-label={recordLabel}
                title={recordLabel}
                className={`flex items-center gap-1.5 p-2 rounded-lg transition-colors disabled:opacity-50 ${
                  isRecordingTranscription
                    ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400'
                    : 'text-red-700 dark:text-red-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                }`}
              >
                {/* Record = red dot; stop = red square (distinct from the
                    dictation microphone icon). */}
                <span
                  className={`inline-block bg-red-600 dark:bg-red-500 ${
                    isRecordingTranscription
                      ? 'w-3 h-3 rounded-xs animate-pulse'
                      : 'w-3.5 h-3.5 rounded-full'
                  }`}
                  aria-hidden="true"
                />
                {isRecordingTranscription && (
                  <span className="text-xs tabular-nums">
                    {formatElapsed(recordTranscriptionElapsed)}
                  </span>
                )}
              </button>
            )}

            {/* Image Generation Controls - Show on desktop only if model supports it */}
            {model?.supportsImageGeneration && (
              <div className="hidden md:flex gap-2">
                <ImageGenerationControls
                  app={app}
                  model={model}
                  imageAspectRatio={imageAspectRatio}
                  imageQuality={imageQuality}
                  onImageAspectRatioChange={onImageAspectRatioChange}
                  onImageQualityChange={onImageQualityChange}
                  inline={true}
                />
              </div>
            )}

            <div className="flex-1"></div>

            {/* Warning when no models are available */}
            {showModelSelector && (!models || models.length === 0) && (
              <div className="flex items-center gap-2 px-3 py-2 text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 rounded-lg border border-amber-200 dark:border-amber-800">
                <Icon name="exclamationTriangle" size="sm" />
                <span>{t('chat.modelSelector.noModels', 'No models available')}</span>
              </div>
            )}

            {/* Model Selector */}
            {showModelSelector && models && models.length > 0 && onModelChange && (
              <ModelSelector
                app={app}
                models={models}
                selectedModel={selectedModel}
                onModelChange={onModelChange}
                currentLanguage={currentLanguage}
                // An unacknowledged alert hint blocks sending, not switching:
                // picking another model is the way out of it (#3811).
                disabled={disabled || clarificationPending || isProcessing}
                disabledReason={availableAfter}
                disabledReasonId={steering ? availableAfterId : undefined}
                // Not `oneLine`: the toolbar, and with it Send, keeps its
                // place when the composer is expanded and collapsed. Its
                // height matches the one-line text row.
                compact={startsOneLine}
                dropdownDirection={menuDirection}
              />
            )}

            {/* Voice mode: a hands-free spoken conversation. Right next to Send;
                not while a turn streams or a recording runs. */}
            {onVoiceMode && (
              <VoiceModeButton
                onClick={onVoiceMode}
                active={voiceModeActive}
                disabled={
                  disabled ||
                  requiresAlertAcknowledgment ||
                  isRecordingTranscription ||
                  (isProcessing && !voiceModeActive)
                }
                disabledReason={availableAfter}
                disabledReasonId={steering ? availableAfterId : undefined}
              />
            )}

            {steering ? (
              /* While a turn runs (`whileRunning`): Stop, Send and the send menu,
                 in this order on screen and for the keyboard. Send keeps its
                 colour; Stop is its own named control, and Enter never stops. */
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  ref={stopButtonRef}
                  onClick={handleCancel}
                  aria-label={stopLabel}
                  title={stopLabel}
                  className="shrink-0 inline-flex items-center gap-1.5 p-2 sm:px-2.5 rounded-lg border border-red-600 text-red-700 hover:bg-red-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-red-500 dark:border-red-500 dark:text-red-300 dark:hover:bg-red-950/40"
                >
                  <Icon name="stop" size="md" solid />
                  <span className="hidden sm:inline text-sm font-medium">{stopLabel}</span>
                </button>
                <div className="relative flex shrink-0">
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={!canSteer}
                    aria-describedby={steerHintId}
                    className={`shrink-0 p-2 sm:p-2.5 rounded-l-lg font-medium flex items-center justify-center transition-colors ${
                      canSteer
                        ? 'bg-indigo-500 text-white hover:bg-indigo-600 dark:bg-indigo-600 dark:hover:bg-indigo-700'
                        : 'bg-gray-200 text-gray-600 cursor-not-allowed dark:bg-gray-700 dark:text-gray-300'
                    }`}
                    aria-label={t('common.send', 'Send')}
                    title={t('common.send', 'Send')}
                  >
                    <Icon name="arrow-up" size="md" />
                  </button>
                  <button
                    type="button"
                    ref={sendMenuButtonRef}
                    onClick={() => (sendMenuOpen ? setSendMenuOpen(false) : openSendMenu())}
                    onKeyDown={e => {
                      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                        e.preventDefault();
                        openSendMenu({ focusItem: true });
                      } else if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (sendMenuOpen) setSendMenuOpen(false);
                        else openSendMenu({ focusItem: true });
                      } else if (e.key === 'Escape' && sendMenuOpen) {
                        e.preventDefault();
                        setSendMenuOpen(false);
                      }
                    }}
                    disabled={!canSteer}
                    aria-haspopup="menu"
                    aria-expanded={sendMenuOpen}
                    aria-controls={sendMenuOpen ? sendMenuId : undefined}
                    aria-label={t('chat.steer.moreWays', 'More ways to send')}
                    title={t('chat.steer.moreWays', 'More ways to send')}
                    className={`shrink-0 min-w-6 px-1.5 rounded-r-lg border-l flex items-center justify-center self-stretch transition-colors ${
                      canSteer
                        ? 'border-indigo-300 bg-indigo-500 text-white hover:bg-indigo-600 dark:border-indigo-400 dark:bg-indigo-600 dark:hover:bg-indigo-700'
                        : 'border-gray-300 bg-gray-200 text-gray-600 cursor-not-allowed dark:border-gray-600 dark:bg-gray-700 dark:text-gray-300'
                    }`}
                  >
                    <Icon name="chevron-up" size="sm" />
                  </button>
                  {sendMenuOpen && (
                    <div
                      ref={sendMenuRef}
                      id={sendMenuId}
                      role="menu"
                      aria-label={t('chat.steer.moreWays', 'More ways to send')}
                      className="absolute bottom-full right-0 z-30 mb-2 min-w-max rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-800"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        ref={sendAfterItemRef}
                        onClick={handleSendAfter}
                        onKeyDown={handleSendMenuItemKeyDown}
                        aria-keyshortcuts="Alt+Enter"
                        className="flex min-h-6 w-full items-center justify-between gap-4 px-3 py-2 text-left text-sm text-gray-800 hover:bg-gray-100 focus:bg-gray-100 focus:outline-hidden dark:text-gray-100 dark:hover:bg-gray-700 dark:focus:bg-gray-700"
                      >
                        <span>{t('chat.steer.sendAfter', 'Send after this answer')}</span>
                        <kbd className="font-sans text-xs text-gray-600 dark:text-gray-400">
                          {t('chat.steer.sendAfterShortcut', 'Alt+Enter')}
                        </kbd>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* The single Send/Stop button */
              <button
                type="button"
                onClick={isProcessing ? handleCancel : handleSubmit}
                disabled={
                  isInputDisabled ||
                  sendBlockedByAttachment ||
                  (!allowEmptySubmit && !value.trim() && !isProcessing)
                }
                className={`shrink-0 p-2 sm:p-2.5 rounded-lg font-medium flex items-center justify-center transition-colors ${
                  disabled ||
                  sendBlockedByAttachment ||
                  (!allowEmptySubmit && !value.trim() && !isProcessing)
                    ? 'bg-gray-200 text-gray-600 cursor-not-allowed dark:bg-gray-700 dark:text-gray-300'
                    : isProcessing
                      ? 'bg-red-500 text-white hover:bg-red-600 dark:bg-red-600 dark:hover:bg-red-700'
                      : 'bg-indigo-500 text-white hover:bg-indigo-600 dark:bg-indigo-600 dark:hover:bg-indigo-700'
                }`}
                aria-label={
                  isProcessing
                    ? runningSubAgents > 0
                      ? stopLabel
                      : t('common.cancel', 'Cancel')
                    : t('common.send', 'Send')
                }
                title={
                  isProcessing
                    ? runningSubAgents > 0
                      ? stopLabel
                      : t('common.cancel', 'Cancel')
                    : t('common.send', 'Send')
                }
              >
                {isProcessing ? (
                  <Icon name="close" size="md" />
                ) : (
                  <Icon name="arrow-up" size="md" />
                )}
              </button>
            )}
          </div>
        </form>

        {guardrailFound && (
          <p
            className="mx-2 mb-1 flex items-center gap-1.5 text-xs text-warning"
            data-testid="composer-guardrail-findings"
          >
            <Icon name="shield-exclamation" size="xs" className="shrink-0" />
            <span>
              {t('guardrails.composer.found', 'Looks like: {{found}}', {
                found: guardrailFound,
                interpolation: { escapeValue: false }
              })}
            </span>
          </p>
        )}

        {/* Single tight line below the input: disclaimer centered, ephemeral
            (incognito) toggle and the ring with the context and the chat's
            tokens right-aligned under the send button. The active "not saved"
            notice lives in the status line above the input. */}
        <div className="flex items-center justify-between gap-2 sm:grid sm:grid-cols-[1fr_auto_1fr]">
          {leadingAction ? (
            <div className="shrink-0 justify-self-start">{leadingAction}</div>
          ) : (
            <span className="hidden sm:block" />
          )}
          <div className="min-w-0 flex-1 text-center sm:flex-none">{disclaimer}</div>
          <div className="flex shrink-0 items-center gap-1 justify-self-end">
            {ephemeralToggleAvailable && (
              <button
                type="button"
                onClick={() => onEphemeralChange(!ephemeral)}
                disabled={isInputDisabled || isProcessing}
                aria-pressed={ephemeral}
                // Explicit name: below `sm` the visible label is hidden, and
                // a `title` alone is an unreliable accessible name.
                aria-label={t('chat.ephemeral.label', 'Incognito mode')}
                title={
                  ephemeral
                    ? t(
                        'chat.ephemeral.disable',
                        'Turn off incognito — keep this chat in your history'
                      )
                    : t(
                        'chat.ephemeral.enable',
                        'Turn on incognito — the chat is not saved to your history'
                      )
                }
                className={`flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50 ${
                  ephemeral
                    ? 'bg-violet-100 text-violet-700 hover:bg-violet-200 dark:bg-violet-900/50 dark:text-violet-300 dark:hover:bg-violet-900/70'
                    : 'text-gray-500 hover:text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-300 dark:hover:bg-gray-700'
                }`}
              >
                <Icon name="ghost" size="sm" solid={ephemeral} />
                {/* Icon-only below `sm` (phones and the Outlook taskpane):
                      the label cost ~110px of the row and pushed the
                      disclaimer onto a third line. The button's `title` and
                      `aria-pressed` still name it for assistive tech. */}
                <span className="hidden sm:inline">
                  {t('chat.ephemeral.label', 'Incognito mode')}
                </span>
              </button>
            )}
            <ContextUsageButton
              usage={contextUsage}
              breakdown={contextBreakdown}
              chatId={chatId}
              messages={messages}
              processing={isProcessing}
              direction={menuDirection}
              className={contextUsageTone}
            />
          </div>
        </div>
      </div>
    </>
  );

  return (
    <div className="next-gen-chat-input-container">
      {promptVariablesDialog}
      {showCloudStoragePicker && (
        <CloudStoragePicker
          onFileSelect={handleCloudFileSelect}
          onClose={() => {
            setShowCloudStoragePicker(false);
            setCloudStorageProvider(null);
          }}
          preSelectedProvider={cloudStorageProvider}
          providers={cloudStorageProviders}
          uploadConfig={uploadConfig}
        />
      )}

      {localUploadEnabled ? (
        <UnifiedUploader
          onFileSelect={handleLocalFileSelect}
          onProcessingChange={handleAttachmentProcessingChange}
          disabled={isInputDisabled || isProcessing}
          fileData={selectedFile}
          config={uploadConfig}
          openDialogRef={openDialogRef}
        >
          {formContent}
        </UnifiedUploader>
      ) : (
        formContent
      )}
    </div>
  );
}

export default ChatInput;
