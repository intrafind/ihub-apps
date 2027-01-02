// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useRef, useCallback, useEffect, useMemo, useReducer } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { v4 as uuidv4 } from 'uuid';
import { ArrowsPointingInIcon, ArrowsPointingOutIcon } from '@heroicons/react/24/outline';
import Icon from '../../../shared/components/Icon';
import ChatMessageList from '../../chat/components/ChatMessageList';
import ChatInput from '../../chat/components/ChatInput';
import ChatStartForm from '../../chat/components/ChatStartForm';
import ChatHeader from './chat/ChatHeader';
import OfficeContextStrip from './chat/OfficeContextStrip';
import OfficeFilesView from './chat/OfficeFilesView';
import ItemSelectorDialog from './apps-dialog';
import VariablesDialog, {
  buildInitialVariablesMap,
  getValidVariableDefinitions,
  mergeStarterPromptVariablesIntoValues,
  missingRequiredVariableNames
} from './variables-dialog';
import SettingsDialog from './settings-dialog';
import useOfficeChatAdapter from '../hooks/useOfficeChatAdapter';
import useOutlookMailContextSnapshot from '../hooks/useOutlookMailContextSnapshot';
import useAppSettings from '../../../shared/hooks/useAppSettings';
import useFileUploadHandler from '../../../shared/hooks/useFileUploadHandler';
import useOutlookMailActions from '../hooks/useOutlookMailActions';
import {
  buildPromptTemplate,
  buildHostContext,
  buildFileDataFromMailAttachments,
  collectAttachmentsForSend
} from '../utilities/buildChatApiMessages';
import { renderUserMessage } from '../../../../../shared/promptContext.js';
import { isOutlookAppointmentMode } from '../utilities/officeCapabilities';
import {
  buildOfficeStarterPrompts,
  combineStarterPromptWithTypedText
} from '../utilities/officeStarterPrompts';
import { OFFICE_APPS_PAGE_PATH } from '../utilities/officeStartPage';
import { buildWebChatUrl } from '../utilities/officeChatHistory';
import { canConfirmExternalOpen, openExternalUrlSettled } from '../../../utils/externalNavigation';
import usePinnedEmails from '../hooks/usePinnedEmails';
import useAiNoticeMenuItem from '../hooks/useAiNoticeMenuItem';
import AiAcknowledgementNote from '../../chat/components/AiAcknowledgementNote';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import { sameContext } from '../utilities/contextFingerprint';
import { consumePendingChatStart } from '../../chat/startChatHandoff';
import { getLocalizedContent } from '../../../utils/localizeContent';
import {
  isStartFormEnabled,
  localizeVariables,
  resolveVariableValues
} from '../../chat/utils/startForm';
import { renderStartFormPrompt } from '../../../../../shared/startFormPrompt.js';
import { officeLocale } from '../utilities/officeLocale';
import { fetchApps } from '../../../api';
import { useOfficeConfig } from '../contexts/OfficeConfigContext';
import { useEmbeddedHost } from '../contexts/EmbeddedHostContext';
import { appHasToolBindings } from '../../../shared/utils/boundIntegrationRefs';
import './OfficeChatPanel.css';

/**
 * Put the cursor back into the composer. After the AI-use dialog closes the
 * Send button is disabled while the answer starts, so "return focus to the
 * opener" would drop focus to the page body. Deferred: the dialog's own focus
 * trap hands focus back as it unmounts, and this has to come after that.
 */
function focusComposer() {
  window.setTimeout(() => {
    try {
      document.querySelector('.office-chat-input textarea')?.focus();
    } catch {
      /* no composer in this view */
    }
  }, 0);
}

// How long the popped-out chat waits for a quiet moment before telling the
// pane what it looks like now — and, while an answer streams and there is no
// quiet moment, how long it goes without telling it at most.
const POPOUT_REPORT_DEBOUNCE_MS = 500;
const POPOUT_REPORT_MAX_WAIT_MS = 2000;

function buildParamsFromApp(app) {
  const params = { language: officeLocale };
  if (app?.preferredOutputFormat) params.outputFormat = String(app.preferredOutputFormat);
  if (app?.preferredStyle) params.style = String(app.preferredStyle);
  return params;
}

/**
 * @param {object} props
 * @param {string} [props.homePath] - Where the back button leads: the start page
 *   or the apps list, whichever the admin made the pane's home.
 * @param {boolean} [props.chatPersistence=false] - Whether chats are kept in a
 *   history (every chat is stored; without one each is temporary). Fixed for
 *   the panel's lifetime: the pane only mounts it once that is known.
 * @param {string|null} [props.openChatId] - A stored chat to open instead of a
 *   new one — the history page hands it over. Also the chat the pop-out window
 *   hands back (or the pane hands to it).
 * @param {{ variables?: object, inputValue?: string, pinnedEmails?: object[] }|null} [props.restoredChat] -
 *   What the chat had besides its transcript when it moved between the pane
 *   and the pop-out window.
 * @param {{ role: 'pane', open: (state: object) => void, error?: string|null,
 *       dismissError?: () => void }
 *   | { role: 'child', dock: (state: object) => void, report: (state: object) => void,
 *       reportPinned: (pinnedEmails: object[]) => void }|null} [props.popout] -
 *   Moving the chat into a larger window and back. `pane` offers to pop the
 *   chat out (and reports when the window could not be opened); `child` is
 *   the popped-out chat, which offers to go back.
 * @param {(options: { returnChatId: string|null }) => void} [props.onOpenHistory] -
 *   Go to the chat history; `returnChatId` is the chat to come back to.
 * @param {boolean} [props.officePdf=false] - Whether the server shows Word files and
 *   presentations as PDF.
 */
function OfficeChatPanel({
  authData,
  selectedApp,
  setSelectedApp,
  onLogout,
  homePath = OFFICE_APPS_PAGE_PATH,
  chatPersistence = false,
  openChatId = null,
  restoredChat = null,
  popout = null,
  onOpenHistory,
  officePdf = false
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const officeConfig = useOfficeConfig();
  const embeddedHost = useEmbeddedHost();

  const appName = getLocalizedContent(selectedApp?.name, officeLocale);
  const greetingTitle = getLocalizedContent(selectedApp?.greeting?.title, officeLocale);
  const greetingSubtitle = getLocalizedContent(selectedApp?.greeting?.subtitle, officeLocale);

  // Chats this panel minted and has not sent anything in yet. Such a chat is
  // not in the store, so there is nothing to fetch
  // when it comes on screen — asking would only buy a 404 and a spinner.
  const freshChatIdsRef = useRef(new Set());
  const mintChatId = useCallback(() => {
    const id = `office-${uuidv4()}`;
    freshChatIdsRef.current.add(id);
    return id;
  }, []);

  // Chat ID: use a stable ref, reset on item change or new chat. A chat opened
  // from the history starts out as that stored chat.
  const [initialChatId] = useState(() => openChatId || mintChatId());
  const chatIdRef = useRef(initialChatId);
  // Opened from the history: the chat already has its variables, and the
  // store's copy arrives with the transcript, so nothing asks for them first.
  const openedStoredChatRef = useRef(Boolean(openChatId));
  const selectedStarterPromptRef = useRef(null);
  const isFreshChat = freshChatIdsRef.current.has(chatIdRef.current);
  // Every chat goes to the store; this is whether it is kept in the history.
  // An app marked `ephemeral` never keeps one, as in the web app — the pane has
  // no incognito toggle, so the app's own setting is the whole answer.
  const chatTemporary = !chatPersistence || selectedApp?.ephemeral === true;
  // The email snapshot a start-page handoff brought along, kept for the start
  // form that sends it: the user edited it there (dropped attachments, body
  // off), and this panel's own snapshot knows nothing of those edits.
  const handoffContextRef = useRef(null);

  // A chat stops being fresh once the server has its first turn — not when it
  // is sent: the request goes out only after the stream connects, and until
  // then the store has never heard of it.
  // The set is a ref; a re-render lets the panel see the chat is stored now.
  const [, noteAccepted] = useReducer(n => n + 1, 0);
  const handleMessageAccepted = useCallback(id => {
    if (freshChatIdsRef.current.delete(id)) noteAccepted();
  }, []);

  // The server asked for the AI-use notice and the user closed the dialog: the
  // message goes back into the composer. Set below, where the uploader exists.
  const sendRefusedRef = useRef(null);
  const adapter = useOfficeChatAdapter({
    appId: selectedApp?.id,
    chatId: chatIdRef.current,
    onMessageAccepted: handleMessageAccepted,
    ephemeral: chatTemporary,
    isFreshChat,
    fileUploadConfig: selectedApp?.upload?.fileUpload,
    app: selectedApp,
    onSendRefused: args => sendRefusedRef.current?.(args),
    // The message list below draws tool approval cards and answers them
    // (#2945, #4176) — in the Outlook pane, its pop-out window and the
    // browser extension alike, which all render this panel.
    toolApprovals: true
  });
  // The AI-use acknowledgement gate; null where no provider is mounted.
  const acknowledgement = useAiAcknowledgement();
  const aiNoticeMenuItem = useAiNoticeMenuItem();
  // Set when a send was held back because the host context changed while the
  // user was confirming; cleared by the next edit or send.
  const [contextChangedNote, setContextChangedNote] = useState(false);
  // A stored chat is being fetched. A fresh one has nothing to wait for, so it
  // shows its greeting straight away.
  const loadingStoredChat = !isFreshChat && adapter.hydrating === true;

  const {
    models,
    selectedModel,
    setSelectedModel,
    enabledTools,
    setEnabledTools,
    websearchEnabled,
    setWebsearchEnabled,
    hostContextFlags,
    setHostContextFlags,
    modelsLoading
  } = useAppSettings(selectedApp?.id, selectedApp, {
    // What a reopened chat was last answered with (model, tools, websearch).
    chatSettings: adapter.storedChatSettings ?? null
  });
  const fileUploadHandler = useFileUploadHandler();
  const mailSnapshot = useOutlookMailContextSnapshot();
  const currentModel = models.find(m => m.id === selectedModel) || null;

  const uploadConfig = fileUploadHandler.createUploadConfig(selectedApp, currentModel);

  const [inputValue, setInputValue] = useState(() =>
    typeof restoredChat?.inputValue === 'string' ? restoredChat.inputValue : ''
  );
  const [appPromptVariables, setAppPromptVariables] = useState({});
  // The variables a chat moved between the pane and the pop-out window had —
  // applied once, over the app's defaults, by the app-change effect below.
  const restoredVariablesRef = useRef(
    restoredChat?.variables && typeof restoredChat.variables === 'object'
      ? restoredChat.variables
      : null
  );
  const [isSelectorOpen, setIsSelectorOpen] = useState(false);
  const [isVariablesOpen, setIsVariablesOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [selectorItems, setSelectorItems] = useState([]);
  // Emails the user has explicitly attached to this chat (pin/collect mode,
  // or bulk-pulled via Mailbox 1.15+ multi-select). Survives ItemChanged so
  // the user can navigate between emails while building up a context set;
  // wiped on new-chat / app-switch alongside the chat history. Shared with
  // the start page, which hands its collected emails over via the handoff.
  const {
    pinnedEmails,
    setPinnedEmails,
    addEmails: handleAddEmails,
    unpin: handleUnpin,
    clearPinned: handleClearPinned,
    addEmailsLoading
  } = usePinnedEmails(restoredChat?.pinnedEmails);

  // The host item as the adapter will send it, for the live token estimate.
  // Mirrors what useOfficeChatAdapter sends — the snapshot override already
  // carries the user's body opt-out and attachment removals.
  const { buildSnapshotOverride, ctx: mailCtx } = mailSnapshot;
  const estimateHostContext = useMemo(
    () =>
      buildHostContext({
        item: buildSnapshotOverride(),
        currentItemId: mailCtx?.itemId,
        pinned: pinnedEmails
      }),
    [buildSnapshotOverride, mailCtx, pinnedEmails]
  );

  // Attachment text for the live token estimate. The adapter extracts document
  // attachments (current email + pinned emails) into fileData at send time and
  // the server stitches their content into the prompt — so they must be counted
  // too, or the indicator wildly undercounts (a single document can dwarf the
  // email body). Mirrors the send path: same attachment merge, same extraction
  // pipeline. Extraction is
  // async (JSZip/pdfjs/mammoth), so this lives in state guarded against stale
  // results; attachments only change on email navigation, pin/unpin, or
  // banner removals, so the cost stays off the keystroke path.
  const [attachmentFiles, setAttachmentFiles] = useState(null);
  const attachmentsForEstimate = useMemo(() => {
    const removed = mailSnapshot.removedAttachmentIds;
    const current = (mailSnapshot.ctx?.attachments ?? []).filter(a => !removed?.has(a?.id));
    return collectAttachmentsForSend(current, pinnedEmails, mailSnapshot.ctx?.itemId ?? null);
  }, [mailSnapshot.ctx, mailSnapshot.removedAttachmentIds, pinnedEmails]);
  useEffect(() => {
    let stale = false;
    const extraction =
      attachmentsForEstimate.length === 0
        ? Promise.resolve(null)
        : buildFileDataFromMailAttachments(attachmentsForEstimate, selectedApp?.upload?.fileUpload);
    extraction
      .then(files => {
        if (!stale) setAttachmentFiles(files);
      })
      .catch(() => {
        if (!stale) setAttachmentFiles(null);
      });
    return () => {
      stale = true;
    };
  }, [attachmentsForEstimate, selectedApp?.upload?.fileUpload]);

  // The blocks exactly as the server renders them, without the typed text
  // (ChatInput counts that separately).
  const estimateContextText = useMemo(
    () =>
      renderUserMessage({ content: '', hostContext: estimateHostContext, files: attachmentFiles }),
    [estimateHostContext, attachmentFiles]
  );
  // itemId of the email currently open in Outlook. Lets us hide the
  // "Add this email" affordance once it's already in the pin list, and
  // dedupe in the prompt builder. Derived from the snapshot hook — the
  // single reader of the Outlook item on every ihub:itemchanged — instead
  // of a second parallel fetch, so the pin state can never disagree with
  // the banner about which email is open.
  const currentItemId = mailSnapshot.ctx?.itemId ?? null;
  // Whether the current Outlook item is a calendar appointment, used to
  // swap the starter-prompt set and hide the pin-email controls (which
  // don't apply to a single meeting). Comes from the snapshot's itemKind;
  // while the snapshot is (re)loading we fall back to a cheap synchronous
  // probe of the live item so users moving between Inbox and Calendar see
  // the right prompts without waiting for the fetch.
  const isAppointment = mailSnapshot.ctx
    ? mailSnapshot.ctx.itemKind === 'appointment'
    : isOutlookAppointmentMode();
  // Incremented each time a message is sent (manual submit or starter prompt)
  // to trigger auto-collapse of the OfficeContextStrip, giving the user more
  // reading space for the assistant's response. The strip listens to changes
  // and collapses when this counter increments (see issue for attachments
  // auto-collapse).
  const [collapseStripCounter, setCollapseStripCounter] = useState(0);

  // Initialize variables when app changes
  useEffect(() => {
    if (!selectedApp?.id) {
      setAppPromptVariables({});
      setIsVariablesOpen(false);
      return;
    }
    const restoredVariables = restoredVariablesRef.current;
    restoredVariablesRef.current = null;
    const initial = {
      ...buildInitialVariablesMap(selectedApp.variables),
      ...restoredVariables
    };
    setAppPromptVariables(initial);
    const defs = getValidVariableDefinitions(selectedApp.variables);
    const missingRequired = defs.some(
      d => d.required === true && !String(initial[d.name] ?? '').trim()
    );
    // A start form asks for them itself; a chat from the history has them.
    setIsVariablesOpen(
      missingRequired && !isStartFormEnabled(selectedApp) && !openedStoredChatRef.current
    );
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [selectedApp?.id]);

  // A reopened chat continues with the variables it was given, over the app's
  // defaults — otherwise the next turn would send the defaults and replace them.
  // Those values belong to that chat, so what the pane had before they were
  // merged in is kept aside and put back when the chat is left: the next chat
  // carries on with the user's own values, not with the stored chat's.
  const variablesBeforeStoredRef = useRef(null);
  const { storedChatVariables } = adapter;
  useEffect(() => {
    if (!storedChatVariables) return;
    setAppPromptVariables(prev => {
      // Kept from the latest queued values, not from a render-time copy: the
      // app's defaults may land in the same commit as the stored values.
      // Idempotent, so a repeated updater call keeps the first capture.
      if (variablesBeforeStoredRef.current === null) variablesBeforeStoredRef.current = prev;
      return { ...prev, ...storedChatVariables };
    });
  }, [storedChatVariables]);
  const leaveStoredVariables = useCallback(() => {
    const before = variablesBeforeStoredRef.current;
    variablesBeforeStoredRef.current = null;
    if (before) setAppPromptVariables(before);
  }, []);

  // Mirror of `pinnedEmails` for the ItemChanged listener — using a ref
  // avoids re-binding the document listener every time the array changes.
  const pinnedEmailsRef = useRef([]);
  useEffect(() => {
    pinnedEmailsRef.current = pinnedEmails;
  }, [pinnedEmails]);

  // Same for the adapter: useOfficeChatAdapter returns a fresh object every
  // render, so depending on it directly would re-run the listener effect on
  // every keystroke and streaming chunk. The previous version did exactly
  // that AND ran a full mail fetch (including attachment downloads) per
  // render, saturating the Office item API and widening the stale-snapshot
  // race — the snapshot hook is the single item reader now.
  const adapterRef = useRef(adapter);
  useEffect(() => {
    adapterRef.current = adapter;
  });

  // Latest input, for the item-change handler (bound once, like the refs above).
  const inputValueRef = useRef(inputValue);
  useEffect(() => {
    inputValueRef.current = inputValue;
  }, [inputValue]);

  // itemId the current conversation belongs to. The chat starts over when the
  // mail snapshot publishes a *different* email. Driving this off the
  // snapshot rather than off the `ihub:itemchanged` event is the whole point:
  // at event time `Office.context.mailbox.item.itemId` still names the
  // previous email, so the event-driven version reset the chat one email
  // behind the one on screen and answered about the wrong mail (#2509).
  const chatItemIdRef = useRef(null);

  // The conversation set aside by the last automatic new chat, so the user
  // can bring it back. Its transcript stays in the chat store under its own
  // chatId, and restoring the id reloads it.
  const [previousChat, setPreviousChat] = useState(null);

  useEffect(() => {
    // No item means the snapshot is reloading, or the user deselected /
    // multi-selected. Neither is a different email: ignore it entirely so the
    // ref keeps naming the last email actually shown.
    if (currentItemId == null) return;
    const previousItemId = chatItemIdRef.current;
    chatItemIdRef.current = currentItemId;
    // Nothing to start over from on the first published snapshot.
    if (previousItemId == null || currentItemId === previousItemId) return;

    // Pinned emails are the whole point of the feature, so they must
    // survive an item change. We only reset the chat history (and the
    // staged input) when the user has nothing pinned — otherwise we'd
    // silently throw away the context they were assembling. A response
    // still streaming belongs to the conversation on screen; clearing now
    // would drop it mid-answer.
    if (pinnedEmailsRef.current.length > 0) return;
    if (adapterRef.current.processing) return;

    const hadMessages = adapterRef.current.messages.length > 0;
    const typed = inputValueRef.current;
    // Keep an earlier restorable chat when the one on screen is empty —
    // clicking through several emails must not lose the offer.
    if (hadMessages || typed) {
      setPreviousChat({
        chatId: chatIdRef.current,
        inputValue: typed,
        starterPrompt: selectedStarterPromptRef.current
      });
    }
    chatIdRef.current = mintChatId();
    handoffContextRef.current = null;
    leaveStoredVariables();
    selectedStarterPromptRef.current = null;
    adapterRef.current.clearMessages();
    setInputValue('');
    // The refs above are read, not tracked — the effect must run on a
    // published item change and nothing else (the callbacks never change).
  }, [currentItemId, mintChatId, leaveStoredVariables]);

  const handleRestorePreviousChat = useCallback(() => {
    if (!previousChat) return;
    // The chatId change makes the chat hook reload that transcript.
    chatIdRef.current = previousChat.chatId;
    leaveStoredVariables();
    selectedStarterPromptRef.current = previousChat.starterPrompt;
    setInputValue(previousChat.inputValue);
    setPreviousChat(null);
  }, [previousChat, leaveStoredVariables]);

  // Once the new conversation has its own content, the offer is stale.
  const showRestorePreviousChat = !!previousChat && adapter.messages.length === 0;

  // Answer actions for the item the pane is attached to: reply / reply all /
  // forward / new in read mode, insert while the user is composing (#2446).
  const mailActions = useOutlookMailActions({ officeConfig, messages: adapter.messages });

  // The compact icon button (hosts that do not promote the action to a primary
  // button — the browser-extension side panel) and any surface that renders no
  // action list. Running the resolved default keeps the notice strip as the one
  // place the outcome is reported, including "there is no mail item here".
  const {
    runAction: runMailAction,
    defaultActionId: defaultMailActionId,
    dismissNotice: dismissMailNotice
  } = mailActions;

  // Outcome of the last "Open in web app" that could not hand the chat to the
  // browser: `{ chatId, url }`. It shares the notice strip with the answer
  // actions, and whichever ran last owns it.
  const [webNotice, setWebNotice] = useState(null);

  const runAnswerAction = useCallback(
    (actionId, content) => {
      setWebNotice(null);
      return runMailAction(actionId, content);
    },
    [runMailAction]
  );
  const handleInsert = useCallback(
    content => runAnswerAction(defaultMailActionId, content),
    [runAnswerAction, defaultMailActionId]
  );

  // The live host context, for the check after the AI-use dialog.
  const liveContextRef = useRef(null);
  liveContextRef.current = mailSnapshot.loading ? null : mailSnapshot.ctx;

  const submitMessage = useCallback(
    async (messageText, overrides = {}) => {
      const text = (messageText ?? '').trim();

      // Resend can pass a `selectedFile` override to bypass async state updates;
      // otherwise we read whatever the user has staged in the uploader — one
      // file or, with `allowMultiple`, several. UnifiedUploader names a
      // document `document`; `file` is what this panel used to be handed.
      const sf =
        'selectedFile' in overrides ? overrides.selectedFile : fileUploadHandler.selectedFile;
      const uploads = Array.isArray(sf) ? sf : sf ? [sf] : [];
      const uploadsOf = kinds => {
        const found = uploads.filter(upload => kinds.includes(upload?.type));
        return found.length === 0 ? null : found.length === 1 ? found[0] : found;
      };
      const imageData = uploadsOf(['image']);
      const fileData = uploadsOf(['document', 'file']);
      if (!text && !imageData && !fileData && !selectedApp?.allowEmptyContent) return;

      // An app that starts with a form sends its prompt rendered, once, with
      // the variables (`overrides.variables`); the messages after it go as
      // typed and without them. Otherwise every message carries both.
      const startForm = isStartFormEnabled(selectedApp);
      const promptTemplate = startForm
        ? null
        : buildPromptTemplate(selectedStarterPromptRef.current, selectedApp);
      const variables = startForm
        ? overrides.variables
        : (overrides.variables ?? appPromptVariables);
      const params = buildParamsFromApp(selectedApp);
      if (selectedModel) params.modelId = selectedModel;
      if (enabledTools?.length) params.enabledTools = enabledTools;
      if (selectedApp?.websearch?.enabled) params.websearchEnabled = websearchEnabled;
      // Per-message host-context opt-out flags from the `+` menu, e.g.
      // { pageText: false } in the browser extension. The Outlook
      // taskpane no longer uses this for body / attachments — those
      // controls live on OfficeContextStrip and are forwarded via
      // params.hostContextOverride (mailSnapshot.buildSnapshotOverride).
      // See issue #1467.
      params.hostContextFlags = hostContextFlags;
      // Emails the user has explicitly attached to this chat — pin/collect
      // mode or bulk-pulled via native multi-select. Stripped from the
      // outgoing server payload inside useOfficeChatAdapter once their
      // bodies have been merged into apiMessage.content.
      // The start page's collected emails arrive with the handed-over message,
      // before this panel's own pin state has caught up.
      params.pinnedEmails = Array.isArray(overrides.pinnedEmails)
        ? overrides.pinnedEmails
        : pinnedEmails;

      // Mail context snapshot — the user can drop individual attachments
      // and toggle the body off via OfficeContextStrip / its embedded
      // OfficeMailContextBanner before send. Forwarding the edited
      // snapshot here avoids a second host.readMessageContext() round-trip
      // inside the adapter and ensures the user's removals (and body
      // opt-out) are honored. Null falls back to the adapter's own fetch
      // (extension side panel, no-context routes).
      // The start page passes the snapshot the user edited there — this
      // panel's own snapshot is still loading when a handed-over message goes out.
      const snapshotOverride =
        'hostContextOverride' in overrides
          ? overrides.hostContextOverride
          : mailSnapshot.buildSnapshotOverride();
      if (snapshotOverride) params.hostContextOverride = snapshotOverride;

      // AI-use acknowledgement (#3326): the user confirms the notice before the
      // message leaves. Nothing is cleared yet, so a declined dialog keeps the
      // draft, the files and the mail context as they are. This is the one seam
      // of every send: typed, starter prompt, start page hand-off, resend.
      if (acknowledgement) {
        let asked = false;
        setContextChangedNote(false);
        const allowed = await acknowledgement.ensureAcknowledged({
          hasPendingMessage: true,
          onAsk: () => {
            asked = true;
          }
        });
        if (asked) focusComposer();
        if (!allowed) {
          // A start-page hand-off or a resend has nothing in the input yet. A start
          // form keeps its own values and stays where it is.
          if (text && !startForm) setInputValue(text);
          return;
        }
        // The dialog does not block Outlook or the browser: the user may have
        // opened another email or tab meanwhile. The message was captured at the
        // press, so it is not sent on its own then; one more press sends it.
        if (asked && !sameContext(snapshotOverride, liveContextRef.current)) {
          if (text && !startForm) setInputValue(text);
          setContextChangedNote(true);
          return;
        }
      }

      adapter.sendMessage({
        // The form's message keeps its variables in the transcript: a chat
        // that is not stored posts its history, and that is what carries them
        // to the server. A stored chat keeps them on the chat document.
        displayMessage: {
          content: text,
          ...(startForm && variables ? { meta: { variables } } : {})
        },
        apiMessage: {
          content: text,
          promptTemplate,
          variables,
          imageData,
          fileData
        },
        params,
        sendChatHistory: selectedApp?.sendChatHistory !== false
      });

      setInputValue('');
      selectedStarterPromptRef.current = null;
      fileUploadHandler.clearSelectedFile();
      // Trigger auto-collapse of the OfficeContextStrip so the user has more
      // reading space for the assistant's response.
      setCollapseStripCounter(prev => prev + 1);
    },
    [
      selectedApp,
      appPromptVariables,
      adapter,
      selectedModel,
      enabledTools,
      websearchEnabled,
      hostContextFlags,
      pinnedEmails,
      fileUploadHandler,
      mailSnapshot,
      acknowledgement
    ]
  );

  /**
   * Answer a tool approval card (#2945, #4176): the decision goes out as the
   * next message, with the model, style, output format and language a typed
   * message sends.
   *
   * @param {{interactionId: string, decision: 'approve'|'reject', grant?: 'chat'}} answer
   */
  const { submitToolApproval, processing: adapterProcessing } = adapter;
  const handleToolApproval = useCallback(
    answer => {
      const params = buildParamsFromApp(selectedApp);
      if (selectedModel) params.modelId = selectedModel;
      submitToolApproval(answer, params);
    },
    [submitToolApproval, selectedApp, selectedModel]
  );

  // What an MCP App view in this chat may do: post a follow-up message
  // (`ui/message`) as if the user had typed it, and show the approval card for
  // its own call to a tool that needs approval.
  const mcpAppHost = useMemo(
    () => ({
      sendMessage: text => {
        submitMessage(text);
      },
      isProcessing: adapterProcessing,
      toolApprovals: true
    }),
    [submitMessage, adapterProcessing]
  );

  const handleSubmit = useCallback(
    e => {
      e?.preventDefault?.();
      submitMessage(inputValue);
    },
    [submitMessage, inputValue]
  );

  // Resend a previous message in the Outlook taskpane.
  // adapter.resendMessage truncates the conversation at the original message
  // and returns the content/files to re-run. The stored imageData/fileData is
  // a *combined* array of manual uploads + email attachments (see #1326). We
  // must only re-attach the manual uploads here — the email attachments will
  // be re-pulled fresh by useOfficeChatAdapter so the user still sees the
  // current message context, not a stale one. Manual uploads carry a
  // `type: 'image' | 'document' | 'file'` field; email attachments do not.
  const pickManualUploads = data => {
    if (!data) return [];
    const arr = Array.isArray(data) ? data : [data];
    return arr.filter(d => d && (d.type === 'image' || d.type === 'document' || d.type === 'file'));
  };

  // The server asked for the AI-use notice, the turn was taken back and the user
  // closed the dialog: the text, and the files they attached, are theirs again.
  sendRefusedRef.current = args => {
    const text = args?.displayMessage?.meta?.rawContent ?? args?.apiMessage?.content;
    if (typeof text === 'string' && text) setInputValue(text);
    const manuals = [
      ...pickManualUploads(args?.apiMessage?.imageData),
      ...pickManualUploads(args?.apiMessage?.fileData)
    ];
    if (manuals.length > 0) {
      fileUploadHandler.setSelectedFile(manuals.length === 1 ? manuals[0] : manuals);
    }
    focusComposer();
  };

  const handleResend = useCallback(
    (messageId, editedContent) => {
      const { content, imageData, fileData, variables } = adapter.resendMessage(
        messageId,
        editedContent
      );
      // Every manual upload the message had, in the uploader's own shape: one
      // file, or an array of several.
      const manuals = [...pickManualUploads(imageData), ...pickManualUploads(fileData)];
      const manualUpload =
        manuals.length === 0 ? null : manuals.length === 1 ? manuals[0] : manuals;

      if (!content && !manualUpload && !selectedApp?.allowEmptyContent) return;

      // Mirror the manual upload back into the uploader UI so the user sees
      // the file pill before submit, then send with an explicit override so
      // submitMessage doesn't depend on the async state update.
      fileUploadHandler.clearSelectedFile();
      if (manualUpload) {
        fileUploadHandler.setSelectedFile(manualUpload);
      }
      // Resending a start form's message resends the variables it set.
      submitMessage(content || '', {
        selectedFile: manualUpload,
        ...(isStartFormEnabled(selectedApp) && variables ? { variables } : {})
      });
    },
    [adapter, selectedApp, submitMessage, fileUploadHandler]
  );

  const handlePromptSelect = useCallback(
    prompt => {
      if (prompt.raw != null) {
        selectedStarterPromptRef.current = prompt.raw;
      } else {
        selectedStarterPromptRef.current = { system: selectedApp?.system };
      }
      const pv = prompt.raw?.variables;
      if (pv && typeof pv === 'object' && selectedApp?.variables?.length) {
        setAppPromptVariables(prev =>
          mergeStarterPromptVariablesIntoValues(selectedApp.variables, pv, prev)
        );
      }

      // A note the user has already typed rides along under the prompt's
      // message instead of being replaced by it — otherwise "Generate a
      // reply" silently threw the note away and the model answered without it.
      const message = combineStarterPromptWithTypedText(prompt.message, inputValue);
      // If the selected prompt supports autoSend (or it's a default Outlook prompt which
      // always auto-sends), fire it directly without requiring the user to press send.
      if (prompt.autoSend) {
        setInputValue(message);
        submitMessage(message);
      } else {
        setInputValue(message);
      }
    },
    [selectedApp, submitMessage, inputValue]
  );

  // Start-page handoff (issue #2368): the user collected emails, edited the
  // open email's context and typed (or picked) a message on the start page,
  // then this app opened. Send it as soon as the panel is ready — once the
  // model list has settled, so the app's preferred model rides along — with
  // the state prepared there, which this panel's own snapshot and pins do not
  // have yet. An app prompt that does not auto-send, or an app whose required
  // variables are still missing (the variables dialog opens for them), gets
  // the text placed in the input instead so the user finishes it here.
  const submitMessageRef = useRef(submitMessage);
  useEffect(() => {
    submitMessageRef.current = submitMessage;
  });
  const handoffAppliedRef = useRef(false);
  useEffect(() => {
    if (handoffAppliedRef.current || !selectedApp?.id || modelsLoading) return;
    handoffAppliedRef.current = true;
    const handoff = consumePendingChatStart(selectedApp.id);
    if (!handoff) return;

    const pins = Array.isArray(handoff.pinnedEmails) ? handoff.pinnedEmails : [];
    if (pins.length > 0) setPinnedEmails(pins);

    // A starter prompt brings its own system prompt and variable presets,
    // exactly as picking it inside the panel would.
    const starterPrompt = handoff.starterPrompt ?? null;
    selectedStarterPromptRef.current = starterPrompt;
    const initialVariables = buildInitialVariablesMap(selectedApp.variables);
    const presets = starterPrompt?.variables;
    const variables =
      presets && typeof presets === 'object' && selectedApp.variables?.length
        ? mergeStarterPromptVariablesIntoValues(selectedApp.variables, presets, initialVariables)
        : initialVariables;
    if (variables !== initialVariables) setAppPromptVariables(variables);

    const text = typeof handoff.text === 'string' ? handoff.text : '';
    const missingRequired = missingRequiredVariableNames(
      getValidVariableDefinitions(selectedApp.variables),
      variables
    );
    // A start form is sent by the user: the text waits in it as its message.
    const canSend =
      handoff.autoSend !== false &&
      !isStartFormEnabled(selectedApp) &&
      (text.trim().length > 0 || selectedApp.allowEmptyContent === true) &&
      missingRequired.length === 0;

    if (canSend) {
      submitMessageRef.current(text, {
        pinnedEmails: pins,
        hostContextOverride: handoff.hostContextOverride ?? null,
        variables
      });
    } else {
      if (isStartFormEnabled(selectedApp) && handoff.hostContextOverride) {
        handoffContextRef.current = handoff.hostContextOverride;
      }
      setInputValue(text);
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [selectedApp?.id, modelsLoading]);

  const handleOpenSelector = useCallback(() => {
    fetchApps()
      .then(data => {
        if (Array.isArray(data)) setSelectorItems(data);
        setIsSelectorOpen(true);
      })
      .catch(() => setIsSelectorOpen(true));
  }, []);

  const handleSelectApp = useCallback(
    newApp => {
      chatIdRef.current = mintChatId();
      handoffContextRef.current = null;
      openedStoredChatRef.current = false;
      // The app-change effect sets the new app's defaults.
      variablesBeforeStoredRef.current = null;
      selectedStarterPromptRef.current = null;
      adapter.clearMessages();
      setInputValue('');
      setPinnedEmails([]);
      setPreviousChat(null);
      setSelectedApp(newApp);
      setIsSelectorOpen(false);
    },
    [adapter, setSelectedApp, setPinnedEmails, mintChatId]
  );

  const handleNewChat = useCallback(() => {
    chatIdRef.current = mintChatId();
    handoffContextRef.current = null;
    leaveStoredVariables();
    selectedStarterPromptRef.current = null;
    adapter.clearMessages();
    setInputValue('');
    setPinnedEmails([]);
    setPreviousChat(null);
  }, [adapter, setPinnedEmails, mintChatId, leaveStoredVariables]);

  const localizedVariables = useMemo(
    () => localizeVariables(selectedApp?.variables, officeLocale),
    [selectedApp?.variables]
  );

  // The chat as it moves between the pane and the pop-out window: which chat
  // (the store has its transcript — and an answer still streaming into it is
  // followed live on arrival), and what the user set up or typed but did not
  // send yet.
  const buildPopoutChatState = () => {
    const chatId = chatIdRef.current;
    return {
      app: selectedApp,
      chatId,
      // Nothing sent yet: the other window starts a new chat of its own rather
      // than asking the store for one it has never heard of.
      fresh: freshChatIdsRef.current.has(chatId),
      variables: appPromptVariables,
      inputValue
    };
  };
  const buildPopoutChatStateRef = useRef(buildPopoutChatState);
  useEffect(() => {
    buildPopoutChatStateRef.current = buildPopoutChatState;
  });

  // The popped-out chat keeps the pane up to date, so the pane can take it
  // back however the window closes — including with its X, which gives the
  // window no chance to say goodbye. Attachments of collected emails are
  // megabytes, so they go separately and only when the collection changes.
  const popoutChild = popout?.role === 'child' ? popout : null;
  const reportPopoutState = popoutChild?.report;
  const reportPopoutPinned = popoutChild?.reportPinned;
  const providePopoutState = popoutChild?.provideState;
  const currentChatId = chatIdRef.current;
  const lastPopoutReportRef = useRef(0);
  // A change the debounce is still holding back.
  const popoutReportPendingRef = useRef(false);
  useEffect(() => {
    if (!reportPopoutState) return undefined;
    popoutReportPendingRef.current = true;
    const overdue = Date.now() - lastPopoutReportRef.current >= POPOUT_REPORT_MAX_WAIT_MS;
    const timer = setTimeout(
      () => {
        popoutReportPendingRef.current = false;
        lastPopoutReportRef.current = Date.now();
        reportPopoutState(buildPopoutChatStateRef.current());
      },
      overdue ? 0 : POPOUT_REPORT_DEBOUNCE_MS
    );
    return () => clearTimeout(timer);
  }, [
    reportPopoutState,
    currentChatId,
    adapter.messages,
    appPromptVariables,
    inputValue,
    selectedApp?.id
  ]);
  // The window's X gives no warning, but the page still unloads: send what
  // the debounce is holding back, so text typed just before closing is not
  // lost. Best effort — the host may already be tearing the window down.
  useEffect(() => {
    if (!reportPopoutState) return undefined;
    const flush = () => {
      if (!popoutReportPendingRef.current) return;
      popoutReportPendingRef.current = false;
      try {
        reportPopoutState(buildPopoutChatStateRef.current());
      } catch {
        // The bridge is gone with the window.
      }
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, [reportPopoutState]);
  useEffect(() => {
    reportPopoutPinned?.(pinnedEmails);
  }, [reportPopoutPinned, pinnedEmails]);
  // And the pane can ask for the chat as it is this moment, when it takes the
  // chat back without the window's say-so ("Show the chat here instead").
  useEffect(() => {
    if (!providePopoutState) return undefined;
    providePopoutState(() => ({
      ...buildPopoutChatStateRef.current(),
      pinnedEmails: pinnedEmailsRef.current
    }));
    return () => providePopoutState(null);
  }, [providePopoutState]);

  if (!authData) return null;
  if (!selectedApp) return <Navigate to={homePath} replace />;

  // Only the app's own starter prompts — the admin's Outlook defaults are the
  // start page's quick starters and do not follow the user into an app.
  const starterPrompts = buildOfficeStarterPrompts({
    app: selectedApp,
    officeConfig,
    isAppointment,
    language: officeLocale
  });

  // Form-based start (issue #2581): a new chat opens with the app's variables
  // as a form — the email goes along with it — and the composer takes over
  // once it is sent. The variables are asked for nowhere else.
  const startForm = isStartFormEnabled(selectedApp);
  // Whether the user may pick the model: in the composer, or on the start form.
  const modelSelectionAllowed =
    selectedApp?.disallowModelSelection !== true && selectedApp?.settings?.model?.enabled !== false;
  const chatStarted = adapter.messages.some(m => m.role === 'user' && !m.isGreeting);
  // Not while a stored chat is loading: it has been started already, its
  // messages just have not arrived.
  const showStartForm = startForm && !loadingStoredChat && !chatStarted;
  // Once the chat has started, the composer is one line that grows as the user
  // types (#3520); the app's `inputMode.rows` are for the empty chat only.
  const composerCompact = chatStarted || loadingStoredChat;
  const startFormVariables = resolveVariableValues(selectedApp, appPromptVariables, officeLocale);
  const startFormMessage = showStartForm
    ? renderStartFormPrompt(selectedApp, startFormVariables, officeLocale, inputValue)
    : '';
  const handleStartFormSubmit = e => {
    e?.preventDefault?.();
    const hostContextOverride = handoffContextRef.current;
    handoffContextRef.current = null;
    submitMessage(startFormMessage, {
      variables: startFormVariables,
      ...(hostContextOverride ? { hostContextOverride } : {})
    });
  };

  // The chat is in the store once the server has its first turn. Before that
  // there is nothing to open elsewhere or come back to.
  const chatInStore = !freshChatIdsRef.current.has(chatIdRef.current);

  // Continue this chat in the web app (issue #2591). It is a stored chat, so
  // the browser opens it at the web app's own chat route and carries on from
  // the same transcript — nothing is copied. `window.open` is a silent no-op in
  // the task pane, so this goes through the host's own API; when even that
  // cannot report success — the extension's tab can still be refused after the
  // hand-off — the notice gives the address to open by hand.
  const handleOpenInWeb = async () => {
    const chatId = chatIdRef.current;
    const url = buildWebChatUrl(officeConfig?.baseUrl, selectedApp?.id, chatId);
    if (!url) return;
    dismissMailNotice();
    setWebNotice(null);
    // From the popped-out window the pane opens the browser, and cannot tell
    // whether it did — so the address is shown either way.
    if (!(await openExternalUrlSettled(url)) || !canConfirmExternalOpen()) {
      setWebNotice({ chatId, url });
    }
  };

  const menuItems = [
    ...(!startForm && getValidVariableDefinitions(selectedApp?.variables).length > 0
      ? [
          {
            key: 'variables',
            label: t('office.menu.variables', 'Show variables'),
            onClick: () => setIsVariablesOpen(true)
          }
        ]
      : []),
    ...(chatPersistence && onOpenHistory
      ? [
          {
            key: 'history',
            label: t('office.menu.history', 'Chat history'),
            // Back from the history returns to this chat — unless it is not in
            // the store yet (nothing sent), in which case there is nothing to
            // return to.
            onClick: () => onOpenHistory({ returnChatId: chatInStore ? chatIdRef.current : null })
          }
        ]
      : []),
    // The chat opens by its id, kept or temporary — the web app reads it from
    // the store with the same account. Disabled — not hidden — until the
    // server has its first turn, so the entry does not appear out of nowhere
    // once the first answer starts.
    ...(officeConfig?.baseUrl
      ? [
          {
            key: 'openInWeb',
            label: t('office.menu.openInWeb', 'Open in web app'),
            disabled: !chatInStore,
            onClick: handleOpenInWeb
          }
        ]
      : []),
    ...aiNoticeMenuItem,
    {
      key: 'settings',
      label: t('office.menu.settings', 'Settings'),
      onClick: () => setIsSettingsOpen(true)
    },
    { key: 'logout', label: t('office.menu.logout', 'Logout'), onClick: onLogout }
  ];

  // Moving the chat to the larger window and back. Not while an answer is
  // being written: the request belongs to the window that sent it, and a chat
  // that is not stored would lose the rest of that answer.
  const popoutAction =
    popout?.role === 'pane' && typeof popout.open === 'function'
      ? {
          key: 'popout',
          icon: ArrowsPointingOutIcon,
          label: t('office.popout.open', 'Open in a larger window'),
          disabled: adapter.processing,
          onClick: () => popout.open({ ...buildPopoutChatState(), pinnedEmails })
        }
      : popoutChild
        ? {
            key: 'dock',
            icon: ArrowsPointingInIcon,
            label: t('office.popout.dock', 'Back to the Outlook pane'),
            disabled: adapter.processing,
            onClick: () => popoutChild.dock({ ...buildPopoutChatState(), pinnedEmails })
          }
        : null;

  const hasMessages = adapter.messages.length > 0;

  // One strip for the outcome of whichever ran last: an answer action or "Open
  // in web app". The address belongs to one chat, so it goes once that chat is
  // left. The host call cannot always tell a blocked window from an opened one,
  // so the fallback does not claim that nothing opened.
  const webNoticeForChat = webNotice?.chatId === chatIdRef.current ? webNotice : null;
  const notice = webNoticeForChat?.url
    ? {
        tone: 'info',
        message: t(
          'office.openInWeb.fallback',
          'If the chat did not open in your browser, open this address:'
        ),
        url: webNoticeForChat.url
      }
    : webNoticeForChat?.error
      ? { tone: 'error', message: webNoticeForChat.error }
      : popout?.error
        ? { tone: 'error', message: popout.error }
        : mailActions.notice;
  const dismissNotice = () => {
    setWebNotice(null);
    popout?.dismissError?.();
    dismissMailNotice();
  };

  return (
    <div className="office-task-pane h-screen w-full flex flex-col p-0 bg-slate-50 dark:bg-slate-900">
      <div className="flex-1 min-h-0 flex flex-col w-full">
        <div className="flex flex-col h-full min-h-0 w-full overflow-hidden bg-white dark:bg-slate-900">
          <ChatHeader
            showCheckmark={false}
            selectedApp={{ name: appName || 'Select app' }}
            onItemClick={handleOpenSelector}
            onWriteClick={handleNewChat}
            onBackClick={() => navigate(homePath, { replace: true })}
            backLabel={
              homePath === OFFICE_APPS_PAGE_PATH
                ? t('office.startPage.backToApps', 'Back to app selection')
                : t('office.startPage.backToStart', 'Back to start page')
            }
            menuItems={menuItems}
            actions={popoutAction ? [popoutAction] : []}
          />

          <div className="flex-1 flex flex-col min-h-0">
            {/* A stored chat on its way from the history: no greeting and no
                starter prompts for a chat that is not empty. */}
            {!hasMessages && loadingStoredChat && (
              <div
                role="status"
                className="office-greeting flex items-center justify-center gap-2 border-b border-slate-100 bg-slate-50/60 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-400"
              >
                <span
                  className="h-4 w-4 rounded-full border-2 border-slate-300 border-t-slate-700 animate-spin dark:border-slate-600 dark:border-t-slate-300"
                  aria-hidden
                />
                {t('office.history.loadingChat', 'Loading chat…')}
              </div>
            )}

            {showStartForm && (
              <div className="flex-1 min-h-0 overflow-y-auto p-3">
                <AiAcknowledgementNote className="pb-2 text-xs text-slate-700 dark:text-slate-200" />
                <ChatStartForm
                  app={selectedApp}
                  localizedVariables={localizedVariables}
                  variables={appPromptVariables}
                  onVariablesChange={setAppPromptVariables}
                  message={inputValue}
                  onMessageChange={setInputValue}
                  uploadConfig={uploadConfig}
                  selectedFile={fileUploadHandler.selectedFile}
                  onFileSelect={fileUploadHandler.handleFileSelect}
                  onSubmit={handleStartFormSubmit}
                  canSubmit={
                    !mailSnapshot.loading &&
                    (startFormMessage.trim() !== '' ||
                      fileUploadHandler.selectedFile != null ||
                      selectedApp?.allowEmptyContent === true)
                  }
                  isProcessing={adapter.processing}
                  welcomeMessage={
                    greetingTitle || greetingSubtitle
                      ? { title: greetingTitle, subtitle: greetingSubtitle }
                      : null
                  }
                  models={models}
                  selectedModel={selectedModel}
                  onModelChange={setSelectedModel}
                  showModelSelector={modelSelectionAllowed}
                  currentLanguage={officeLocale}
                />
              </div>
            )}

            {/* Empty state: greeting + starter prompts */}
            {!showStartForm && !hasMessages && !loadingStoredChat && (
              <div className="office-greeting border-b border-slate-100 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-800/40">
                <div className="flex flex-col items-center office-greeting-header text-center">
                  {greetingTitle || greetingSubtitle ? (
                    <>
                      {greetingTitle && (
                        <p className="office-greeting-title font-semibold text-slate-900 dark:text-slate-100">
                          {greetingTitle}
                        </p>
                      )}
                      {greetingSubtitle && (
                        <p className="office-greeting-subtitle text-slate-600 dark:text-slate-400">
                          {greetingSubtitle}
                        </p>
                      )}
                    </>
                  ) : (
                    <div
                      className="office-greeting-badge flex items-center justify-center rounded-xl bg-linear-to-br from-violet-500 via-fuchsia-500 to-cyan-400 text-white font-bold shadow-lg"
                      aria-hidden
                    >
                      AI
                    </div>
                  )}
                </div>
                {starterPrompts.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {starterPrompts.map(prompt => (
                      <button
                        key={prompt.key}
                        type="button"
                        onClick={() => handlePromptSelect(prompt)}
                        className="office-starter-prompt w-full text-left rounded-lg border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 transition-colors text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:hover:border-slate-600 dark:text-slate-200"
                      >
                        {prompt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Messages */}
            {!showStartForm && (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <OfficeFilesView
                  chatId={chatIdRef.current}
                  messages={adapter.messages}
                  zipName={appName || undefined}
                  officePdf={officePdf}
                >
                  <ChatMessageList
                    messages={adapter.messages}
                    outputFormat={selectedApp?.preferredOutputFormat || 'markdown'}
                    onDelete={adapter.deleteMessage}
                    onEdit={adapter.editMessage}
                    onResend={handleResend}
                    editable={true}
                    compact={true}
                    onInsert={handleInsert}
                    insertAction={embeddedHost?.insertAction}
                    insertActions={mailActions.actions}
                    defaultInsertActionId={defaultMailActionId}
                    onInsertAction={runAnswerAction}
                    appId={selectedApp?.id}
                    chatId={chatIdRef.current}
                    app={selectedApp}
                    showAvatars={false}
                    onToolApproval={handleToolApproval}
                    mcpAppHost={mcpAppHost}
                    // A stored chat keeps its generated images; don't warn that
                    // they are lost on leaving.
                  />
                </OfficeFilesView>
              </div>
            )}

            {/* Collapsible context strip: hosts the email-body banner +
                the pinned-emails toolbar behind a single chevron so the
                chat input stays accessible on small Outlook task panes.
                See issue #1467. Renders nothing when there's no mail
                context (extension side panel, compose mode, etc.). */}
            <OfficeContextStrip
              ctx={mailSnapshot.ctx}
              loading={mailSnapshot.loading}
              visibleAttachments={mailSnapshot.visibleAttachments}
              removedAttachmentIds={mailSnapshot.removedAttachmentIds}
              onRemoveAttachment={mailSnapshot.removeAttachment}
              onRestoreAttachments={mailSnapshot.restoreAttachments}
              includeBody={mailSnapshot.includeBody}
              onToggleBody={mailSnapshot.setIncludeBody}
              pinned={pinnedEmails}
              onUnpin={handleUnpin}
              onClearPinned={handleClearPinned}
              onAddEmails={handleAddEmails}
              canAddEmails={!isAppointment && !!currentItemId}
              addEmailsLoading={addEmailsLoading}
              // The open email is already attached: disable the button and
              // show "Already added".
              addEmailsDisabled={
                !!currentItemId && pinnedEmails.some(p => p.itemId === currentItemId)
              }
              collapseOnMessageSent={collapseStripCounter}
            />

            {/* The pane started a new chat because the user opened a
                different email. Offer the previous conversation back
                instead of discarding it silently (issue #2450). */}
            {showRestorePreviousChat && (
              <div
                role="status"
                className="shrink-0 flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200"
              >
                <span className="flex-1">
                  {t('office.chatReset.message', 'New chat started for this email.')}
                </span>
                <button
                  type="button"
                  onClick={handleRestorePreviousChat}
                  className="shrink-0 rounded px-1.5 py-0.5 font-medium text-indigo-700 hover:bg-black/5 dark:text-indigo-300 dark:hover:bg-white/10"
                >
                  {t('office.chatReset.restore', 'Restore previous chat')}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviousChat(null)}
                  aria-label={t('common.close', 'Close')}
                  className="shrink-0 rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <Icon name="close" size="sm" />
                </button>
              </div>
            )}

            {/* Outcome of the last answer action. Replaces the bare
                window.alert the reply/insert helpers used to raise: a failed
                Office call names the error here (and the answer is on the
                clipboard where one could be lost), an attached-original
                forward explains itself. See issue #2446. "Open in web app"
                reports here too. */}
            {notice && (
              <div
                role={notice.tone === 'error' ? 'alert' : 'status'}
                className={`shrink-0 flex items-start gap-2 border-t px-3 py-2 text-xs ${
                  notice.tone === 'error'
                    ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200'
                    : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200'
                }`}
              >
                <span className="flex-1 min-w-0">
                  {notice.message}
                  {notice.url && (
                    // One click selects the whole address for copying; it is
                    // long and has no spaces, so it may break anywhere.
                    <span className="mt-0.5 block select-all break-all font-mono">
                      {notice.url}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={dismissNotice}
                  aria-label={t('common.close', 'Close')}
                  className="shrink-0 rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <Icon name="close" size="sm" />
                </button>
              </div>
            )}

            {/* Input */}
            {!showStartForm && (
              <div className="office-chat-input border-t border-gray-200 bg-white shrink-0 dark:border-slate-700 dark:bg-slate-900">
                {/* The AI-use notice is pending (the user closed the dialog), or the
                    mail or page changed while they were confirming. A notice, not an
                    error: neutral, no dismiss button. */}
                <AiAcknowledgementNote className="px-3 pt-2 text-xs text-slate-700 dark:text-slate-200" />
                {contextChangedNote && (
                  <p
                    role="status"
                    data-testid="ai-ack-context-changed"
                    className="px-3 pt-2 text-xs text-slate-700 dark:text-slate-200"
                  >
                    {t(
                      'aiAcknowledgement.contextChanged',
                      'What you selected changed while you were confirming. Check it, then send again.'
                    )}
                  </p>
                )}
                <ChatInput
                  app={selectedApp}
                  value={inputValue}
                  onChange={e => setInputValue(e?.target?.value ?? e)}
                  onSubmit={handleSubmit}
                  // While the snapshot reloads we don't know which email is
                  // open, and `buildSnapshotOverride()` returns null — the
                  // adapter would then do its own `readMessageContext()` and
                  // could answer about a different email than the strip shows.
                  // A stored chat that is still loading has no history to
                  // continue yet.
                  disabled={mailSnapshot.loading || loadingStoredChat}
                  isProcessing={adapter.processing}
                  onCancel={() => adapter.cancelGeneration('office')}
                  allowEmptySubmit={!!selectedApp?.allowEmptyContent}
                  currentLanguage={officeLocale}
                  showModelSelector={modelSelectionAllowed}
                  models={models}
                  selectedModel={selectedModel}
                  onModelChange={setSelectedModel}
                  uploadConfig={uploadConfig}
                  onFileSelect={fileUploadHandler.handleFileSelect}
                  selectedFile={fileUploadHandler.selectedFile}
                  showUploader={fileUploadHandler.showUploader}
                  onToggleUploader={fileUploadHandler.toggleUploader}
                  enabledTools={appHasToolBindings(selectedApp) ? enabledTools : null}
                  onEnabledToolsChange={appHasToolBindings(selectedApp) ? setEnabledTools : null}
                  websearchEnabled={websearchEnabled}
                  onWebsearchEnabledChange={
                    selectedApp?.websearch?.enabled ? setWebsearchEnabled : null
                  }
                  hostContextFlags={hostContextFlags}
                  onHostContextFlagChange={(key, value) =>
                    setHostContextFlags(prev => ({ ...prev, [key]: value }))
                  }
                  clarificationPending={adapter.clarificationPending}
                  // Conversation so far + the app's history setting, so the
                  // context-window indicator counts the whole multiturn context.
                  messages={adapter.messages}
                  chatId={chatIdRef.current}
                  sendChatHistory={selectedApp?.sendChatHistory !== false}
                  // Include email body, pinned emails AND extracted attachment
                  // content in the live token estimate so the context-window
                  // indicator accounts for what will actually be sent to the LLM.
                  extraContextText={estimateContextText}
                  // Keep the input from dominating the small Outlook task pane;
                  // long prompts scroll inside the 3-line box, whatever rows
                  // the app asks for. Issue #1467.
                  maxRows={3}
                  compact={composerCompact}
                  // ...and the expand button opens about half the pane for a
                  // long prompt. Issue #3524.
                  expandable
                />
              </div>
            )}
          </div>
        </div>
      </div>

      <ItemSelectorDialog
        items={selectorItems}
        selectedApp={selectedApp}
        isOpen={isSelectorOpen}
        onSelect={handleSelectApp}
        onClose={() => setIsSelectorOpen(false)}
      />
      <VariablesDialog
        variables={selectedApp?.variables}
        currentValues={appPromptVariables}
        closeRequiresRequiredComplete
        isOpen={isVariablesOpen}
        onClose={() => setIsVariablesOpen(false)}
        onCancel={() => {
          setIsVariablesOpen(false);
          const defs = getValidVariableDefinitions(selectedApp?.variables);
          const missing = missingRequiredVariableNames(defs, appPromptVariables);
          if (missing.length > 0) navigate(homePath, { replace: true });
        }}
        onSave={setAppPromptVariables}
      />
      <SettingsDialog
        user={authData?.user}
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
}

export default OfficeChatPanel;
