// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useRef, useCallback, useEffect, useLayoutEffect } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useTranslation } from 'react-i18next';
import useChatMessages from './useChatMessages';
import useEventSource, { TURN_END_HOLD_MS } from '../../../shared/hooks/useEventSource';
import {
  sendAppChatMessage,
  checkAppChatStatus,
  fetchChat,
  fetchRunInteractions,
  withdrawRoutingReview
} from '../../../api';
import { chatTurnRequest } from '../../../api/chatTurnRequest';
import { enhanceApiError, expireSession } from '../../../api/utils/apiErrors';
import { buildApiUrl } from '../../../utils/runtimeBasePath';
import { setConversationId } from '../../../utils/chatId';
import { debugLog } from '../../../utils/debugLog';
import {
  createStreamState,
  reduceRunEvent,
  getRun,
  RUN_EVENTS,
  getRuns,
  continuesRun,
  isRunFinished
} from '../../../../../shared/run/runReducer.js';
import { buildToolApproval, projectMessageRuns } from '../runToMessage';
import { isToolApprovalInteraction } from '../../../shared/run/interactionToCheckpoint';
import { failureCauseMessage } from '../utils/failureCause';
import { toolApprovalAnswer } from '../toolApprovalAnswer';
import { fetchAllLedgerEvents, lastLifecycleType } from '../../../shared/run/ledgerPages';
import { fetchWithAuthRetry, hasSseAuthProvider } from '../../../shared/utils/openSseStream';
import { invalidateChatsCache } from '../../../shared/hooks/chatListStore';
import { takeMcpAppModelContext } from '../mcpApps/modelContextStore';
import { splitFilesForWire } from '../utils/chatFileUpload';
import { refreshMyUsage } from '../../../shared/hooks/useMyUsage';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import { setConnectResumeStatus } from '../../integrations/connect/connectResumeStatus';
import useRunSteering, { isSteerFrame } from './useRunSteering';
import { useToasts } from '../../../shared/components/ToastHost';

import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { useGuardrailPrompt } from '../../../shared/contexts/guardrailPromptContextValue';
import { usePlatformConfig } from '../../../shared/contexts/platformConfigContextValue';
import { clearanceRefusalOf, maskedSendArgs, reviewRequestOf } from '../utils/clearanceRefusal';
import { holdReload } from '../../../shared/utils/reloadGuard';
import {
  MISSING_READS,
  RECOVERY_LIMIT_MS,
  RECOVERY_READ_TIMEOUT_MS,
  RECOVERY_STABLE_MS,
  RECOVERY_WATCH_MS,
  UNSURE_READS,
  decideRecovery,
  isPassingFailure,
  isUnansweredSend,
  recoveryDelay
} from '../connectionRecovery';

/** Refusals of a content guardrail before a turn started (#4432). */
const GUARDRAIL_CODES = new Set(['GUARDRAIL_WARNING', 'GUARDRAIL_BLOCKED']);

/**
 * The `details` of a content guardrail's refusal of a message, or null: a
 * `GUARDRAIL_WARNING` or `GUARDRAIL_BLOCKED` of the pre-check, which names the
 * guardrails that acted.
 *
 * @param {Error} error - As `enhanceApiError` makes it
 * @returns {Object|null}
 */
export function guardrailRefusalOf(error) {
  if (!GUARDRAIL_CODES.has(error?.code)) return null;
  const details = error.originalError?.response?.data?.details ?? error.details;
  if (!details || typeof details !== 'object' || !Array.isArray(details.guardrails)) return null;
  return details.guardrails.length > 0 ? details : null;
}

/**
 * The overrides the person makes with "Send anyway", as the server will store
 * them with the message, for the mark under it until the chat is read again.
 *
 * @param {Object} details
 * @param {string} [reason]
 * @returns {Object[]}
 */
function overridesOfRefusal(details, reason) {
  const at = new Date().toISOString();
  return details.guardrails.map(guardrail => ({
    guardrailId: guardrail.id,
    name: guardrail.name || guardrail.id,
    action: guardrail.action === 'block' ? 'block' : 'warn',
    kinds: guardrail.kinds || {},
    ...(reason ? { reason } : {}),
    at
  }));
}

/** Feature flag: send a turn and read its frames on one POST (`featureRegistry`). */
export const CHAT_POST_STREAM_FEATURE = 'chatPostStream';

/**
 * A refused POST stream (`SseHttpError`: status and problem body) in the shape
 * the JSON path's errors have, so both share one handler: the same friendly
 * texts (`enhanceApiError`), and a 401 expires the session as the API client's
 * interceptor does. A request that never reached the server (the browser's
 * "Failed to fetch") carries no text, so the handler's generic one is shown.
 *
 * @param {Error} error
 * @returns {Error}
 */
function sendErrorOf(error) {
  if (!error?.status) {
    const failed = new Error('');
    failed.originalError = error;
    return failed;
  }
  // A host with its own sign-in (the Office add-in) already refreshed or
  // expired its session on the 401 (`setSseAuthProvider`), as its axios
  // interceptor does for `_isOfficeRequest`: the main app's session is not it.
  if (error.status === 401 && !hasSseAuthProvider()) expireSession();
  return enhanceApiError({
    message: error.message,
    response: { status: error.status, data: error.body }
  });
}

/**
 * How long to wait before asking again whether a turn is running, after the
 * check itself failed: three more attempts, seven seconds of waiting in all.
 */
export const LOST_REPLY_STATUS_RETRY_MS = [1000, 2000, 4000];

/**
 * How long one such check may take before it counts as failed. The API
 * client's own limit is 30 seconds: four checks that all hang would keep the
 * answer waiting for two minutes. With this limit the search for a lost turn
 * ends after 27 seconds at the latest (four checks, and the waits between them).
 */
export const LOST_REPLY_STATUS_TIMEOUT_MS = 5000;

/** Resolves after `ms` milliseconds. */
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The promise's outcome, or a failure without a status after `ms` milliseconds. */
function within(promise, ms) {
  let timer;
  const limit = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('No answer in time')), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/**
 * The exchange id a prepared send carries: the `messageId` of its new message.
 * The server names it on the turn's `run/started` (`refs.messageId`).
 *
 * @param {Object} pending - A prepared send (`pendingMessageDataRef`)
 * @returns {string|undefined}
 */
const exchangeIdOf = pending => pending?.messages?.at(-1)?.messageId;

/** The stream state without a run and its child runs, which are drawn again from the ledger. */
function forgetRun(state, runId) {
  const forgotten = id => id === runId || state.runs[id]?.parentRunId === runId;
  return {
    ...state,
    runs: Object.fromEntries(Object.entries(state.runs).filter(([id]) => !forgotten(id))),
    order: state.order.filter(id => !forgotten(id))
  };
}

/**
 * Refusals of the chat request the user can do something about, by the code
 * the server answers with: translation key and English fallback.
 */
/** Frames that show an approval answer's turn got going (the decision is used). */
const APPROVAL_USED_EVENTS = new Set([
  RUN_EVENTS.TOOL_STARTED,
  RUN_EVENTS.TOOL_COMPLETED,
  RUN_EVENTS.STEP_DELTA
]);

/** Refusals after which an approval card must not ask again: the decision is final. */
const APPROVAL_FINAL_CODES = new Set(['APPROVAL_ALREADY_ANSWERED', 'APPROVAL_NOT_PENDING']);

/**
 * Past the end of the hold of the chat's GET stream (`TURN_END_HOLD_MS`), how
 * long a next turn followed on that stream may still take to start before it is
 * re-attached to instead.
 */
const NEXT_TURN_GRACE_MS = 500;

/** What the person's decision on an approval card reads as in the chat. */
function decisionText(t, outcome, toolName, approval, approvalResponse) {
  if (approval.plan) {
    if (outcome === 'rejected') return t('plan.approval.cancelledMessage', 'Plan cancelled');
    return approvalResponse.args
      ? t('plan.approval.approvedEditedMessage', 'Plan approved with my changes')
      : t('plan.approval.approvedMessage', 'Plan approved');
  }
  if (outcome === 'rejected') {
    return t('chat.toolApproval.rejectedMessage', 'Rejected: {{tool}}', { tool: toolName });
  }
  return outcome === 'approvedForChat'
    ? t('chat.toolApproval.approvedForChatMessage', 'Approved for this chat: {{tool}}', {
        tool: toolName
      })
    : t('chat.toolApproval.approvedMessage', 'Approved: {{tool}}', { tool: toolName });
}

/** Refusals of a continuation after a connect (#3752): the Connect card says what happened. */
const CONNECT_RESUME_CODES = new Set([
  'CONNECT_RESUME_NOT_PENDING',
  'CONNECT_RESUME_NOT_CONNECTED',
  'CONNECT_RESUME_EXPIRED'
]);

const CHAT_REFUSAL_MESSAGES = {
  CHAT_STORAGE_UNAVAILABLE: [
    'error.chatStorageUnavailable',
    'Chats cannot be stored right now, so this message was not sent. Please try again later or contact your administrator.'
  ],
  CLIENT_HISTORY_NOT_ALLOWED: [
    'error.clientHistoryNotAllowed',
    'This page is out of date. Reload it to continue the chat.'
  ],
  APPROVAL_NOT_PENDING: [
    'chat.toolApproval.notPending',
    'This approval is no longer open (it was answered, or a newer message replaced it).'
  ],
  APPROVAL_ALREADY_ANSWERED: [
    'chat.toolApproval.alreadyAnswered',
    'This approval was already answered.'
  ],
  GUEST_COOKIE_MISSING: [
    'error.guestCookieMissing',
    'This chat cannot be continued because your browser does not keep cookies for this site. Allow cookies for this site to continue chats here.'
  ]
};

/**
 * What the chat says when the message with its attachments was refused for its size, by who
 * refused it (`requestTooLargeBy`). The attachments are what makes a message large, and the
 * user can remove or shrink them; only a proxy's limit is the administrator's to change.
 */
const REQUEST_TOO_LARGE_MESSAGES = {
  proxy: [
    'error.requestTooLargeProxy',
    'Your message with its attachments was too large and was refused before it reached $t(product.nameShort). Remove or shrink an attachment and try again. If this happens with small files, tell your administrator: the reverse proxy in front of $t(product.nameShort) limits the size of a request.'
  ],
  server: [
    'error.requestTooLargeServer',
    'Your message with its attachments is larger than $t(product.nameShort) accepts. Remove or shrink an attachment and try again.'
  ]
};

/**
 * High level hook combining chat message management with streaming
 * communication for both chat and canvas pages.
 *
 * Streaming dialect: SSE v2 envelopes (`{ v: 2, seq, runId, ts, type, data }`).
 * Every envelope is folded into a per-chat StreamState by the shared run
 * reducer; the run is bound to the assistant placeholder via
 * `run/started.data.refs.messageId` and projected onto the message with
 * `projectRunToMessage`. This hook never interprets event payloads itself.
 *
 * @param {Object} options - Configuration options
 * @param {string} options.appId - The app ID
 * @param {string} options.chatId - The chat session ID
 * @param {Function} options.onMessageComplete - Callback fired when a message is completed (optional)
 * @param {Function} [options.onMessageAccepted] - Called with the chat id once the server has
 *   accepted a turn's request — the moment the chat is in the store
 * @param {Function} [options.onRunStarted] - Called with the chat id when a turn's run starts
 *   on the stream. The server announces a run only once its question is stored, so this is
 *   the earliest moment the chat is in the store; a turn's request
 *   itself is only answered when the turn ends.
 * @param {boolean} options.persistConversationId - Whether to persist iAssistant conversationId
 *   to localStorage (keyed by appId). Disable for ephemeral chats (e.g. compare mode panels)
 *   that share an appId so they don't race/overwrite each other. Defaults to true.
 * @param {boolean} options.ephemeral - When true, a chat this surface starts is a temporary
 *   one (never listed in the history, deleted `chats.temporaryRetentionHours` after its
 *   last activity) and no conversationId is stored. The chat is stored on the server
 *   either way: the request
 *   carries only the new message, an edit or a regenerate travels as
 *   `replaceFromMessageId`, and the server assembles the history.
 * @param {boolean} [options.hydrates=true] - Whether the transcript has to be fetched
 *   from the store before the surface can tell an empty chat from one still loading
 *   (see `useChatMessages`). False for a surface that only ever opens new chats.
 * @param {boolean} [options.toolApprovals=false] - The surface draws tool approval cards
 *   and answers them with `submitToolApproval` (#2945). It tells the server so with every
 *   request (`toolApprovalCapable`); a surface that does not is treated as headless and a
 *   tool call that needs approval is refused instead of waiting for a card nobody sees.
 * @param {boolean} [options.messagesRoute=true] - Whether this surface sends a message through
 *   `POST /api/chats/{chatId}/messages` when the server advertises it
 *   (`platformConfig.chats.messagesRoute`). The Office add-in and the browser extension pass
 *   false and stay on the app chat POST. The route is chosen in one place, `chatTurnRequest`.
 */
function useAppChat({
  appId,
  chatId: initialChatId,
  onMessageComplete,
  onMessageAccepted,
  onRunStarted,
  persistConversationId = true,
  ephemeral = false,
  hydrates = true,
  toolApprovals = false,
  onSendRefused,
  messagesRoute = true,
  models = null,
  onModelSwitch
}) {
  const { t } = useTranslation();
  // The AI-use acknowledgement gate; null outside its provider (then the server decides).
  const acknowledgement = useAiAcknowledgement();
  // The content guardrail dialog; null outside its provider (the refusal is then shown as an error).
  const guardrailPrompt = useGuardrailPrompt();
  // The last send, to roll back and retry once when the server answers 428.
  const lastSendRef = useRef(null);
  // Sends the queued turn: on its own POST stream, or GET-then-POST (`openTurn`).
  const openTurnRef = useRef(null);
  // Re-attach after a dropped POST stream; `reattachToRun` is declared below.
  const reattachToRunRef = useRef(null);
  const restorePendingApprovalRef = useRef(null);
  // Read when a turn is sent, so switching the flag takes effect on the next send.
  const postStreamEnabled = useFeatureFlags().isEnabled(CHAT_POST_STREAM_FEATURE, false);
  const postStreamEnabledRef = useRef(postStreamEnabled);
  postStreamEnabledRef.current = postStreamEnabled;
  // Read when a turn is sent too: the messages route, when this surface may use it and
  // the server offers it.
  const { platformConfig } = usePlatformConfig() ?? {};
  const messagesRouteRef = useRef(false);
  messagesRouteRef.current = messagesRoute && platformConfig?.chats?.messagesRoute === true;
  // Whether the stream open now is a turn's own POST stream (it ends with its
  // turn) rather than the chat's GET stream (it carries every run of the chat).
  const onPostStreamRef = useRef(false);
  const onSendRefusedRef = useRef(onSendRefused);
  onSendRefusedRef.current = onSendRefused;
  // The model list (names, the router's levels) for the dialog about a model
  // that is not approved for the chat, and who follows a switch to another one.
  const modelsRef = useRef(models);
  modelsRef.current = models;
  const onModelSwitchRef = useRef(onModelSwitch);
  onModelSwitchRef.current = onModelSwitch;
  // "Send anyway" for a model not approved for the chat holds for that chat
  // and model: the next messages carry it (the server checks and records each).
  const clearanceChoiceRef = useRef(null);
  // Use the chatId directly instead of storing it in a ref
  // This allows the useChatMessages hook to properly react to chatId changes.
  //
  // The fallback is minted once and then kept. Evaluating `chat-${uuidv4()}`
  // inline made every render of a caller with a falsy chatId a *different*
  // chat: a fresh sessionStorage key, a reset stream state, and a new chat id
  // on the wire for every keystroke that re-rendered the surface.
  const [fallbackChatId] = useState(() => `chat-${uuidv4()}`);
  const chatId = initialChatId || fallbackChatId;
  const [processing, setProcessing] = useState(false);
  const [conversationTitle, setConversationTitle] = useState(null);
  // Clarification state - tracks when a clarification question is pending
  const [clarificationPending, setClarificationPending] = useState(false);
  const activeClarificationRef = useRef(null); // Store active clarification data
  // The turn's own run while it runs (not a workflow a tool started inside it):
  // where a message for the running answer goes.
  const [runningRunId, setRunningRunId] = useState(null);
  const runningRunIdRef = useRef(null);
  const markRunningRun = useCallback(runId => {
    runningRunIdRef.current = runId;
    setRunningRunId(runId);
  }, []);
  // Messages the person sends into the running answer (#3191).
  const steering = useRunSteering({ chatId });
  const { show: showToast } = useToasts();
  const steeringRef = useRef(steering);
  steeringRef.current = steering;
  // The next turn the server made of messages the answer did not read
  // (`steer/applied` with `nextRunId`): `{ runId, chatId, texts, userMessageId,
  // placeholderId, scheduled }`. `scheduled` while the switch to its stream waits.
  const nextTurnRef = useRef(null);
  // The next turn whose stream was just opened: asked about once it is connected.
  const followCheckRef = useRef(null);
  // The run of the last frame a re-attached turn's stream could not place
  // (`isStrayRunFrame`): the chat is asked about it once.
  const strayCheckRef = useRef(null);
  // The re-attach to the next turn should its start not come on the held stream.
  const followTimerRef = useRef(null);
  // `rereadStoredChat`, declared below the event handler that needs it.
  const rereadStoredChatRef = useRef(null);
  useEffect(() => () => clearTimeout(followTimerRef.current), []);
  // Counts each turn this page sends and each Stop: a follow of an earlier
  // turn (its re-attach, the read that checks it) that started before one is
  // no longer this surface's and changes nothing.
  const takeoverCountRef = useRef(0);
  // The run this surface re-attached to after reopening the chat, and what to
  // do when it settles. Set by `reattachToRun`, consumed once by `handleEvent`.
  const reattachedRunRef = useRef(null);
  // The answer whose connection is being restored (`startRecovery`), or null.
  const recoveryRef = useRef(null);
  const startRecoveryRef = useRef(null);
  const endRecoveryRef = useRef(null);
  // The send of the turn on screen, kept after the server took it: its message
  // is what a broken turn is looked for by.
  const turnSendRef = useRef(null);
  /**
   * A new turn or a Stop takes the stream: no earlier turn is followed any
   * more. The turn re-attached to on reopening is not either: its stream is
   * closed, its end never comes, and a frame of the page's own turn must not
   * count as one of a run it cannot place (`isStrayRunFrame`).
   */
  const takeOverStream = useCallback(() => {
    takeoverCountRef.current += 1;
    reattachedRunRef.current = null;
    strayCheckRef.current = null;
    nextTurnRef.current = null;
    followCheckRef.current = null;
    clearTimeout(followTimerRef.current);
    followTimerRef.current = null;
    endRecoveryRef.current?.({ left: true });
  }, []);

  // Refs to keep mutable values between renders without relying on window
  const lastMessageIdRef = useRef(null);
  // Latest `onMessageAccepted`, read when a send resolves rather than bound
  // into the send callbacks.
  const onMessageAcceptedRef = useRef(onMessageAccepted);
  const onRunStartedRef = useRef(onRunStarted);
  useEffect(() => {
    onMessageAcceptedRef.current = onMessageAccepted;
    onRunStartedRef.current = onRunStarted;
  });
  const pendingMessageDataRef = useRef(null);
  const lastUserMessageRef = useRef(null);
  const isCancellingRef = useRef(false);
  // How often a person pressed Stop: `isCancellingRef` falls back after 100 ms,
  // and the search for a lost turn (`findLostTurn`) runs for seconds.
  const stopCountRef = useRef(0);
  const messageMetadataRef = useRef(null); // Store metadata for the current message
  // Stored id of the message an edit, a regenerate or a delete replaces.
  // Latched by `deleteFromMessage`, consumed by the next send. It survives an
  // abandoned resend on purpose: the local transcript was already truncated,
  // so forking the stored one at the same point is what puts the two back in
  // agreement.
  const pendingReplaceFromRef = useRef(null);
  // The approval card a sent decision came from, until its turn gets going:
  // `{ messageId, toolApproval }` (#2945). A turn refused before that reopens it.
  const approvalRetryRef = useRef(null);
  // The continuation after a connect that is in flight (#3752): its integration
  // and the assistant placeholder it draws into.
  const connectResumeRef = useRef(null);

  // Never persist the iAssistant conversationId for ephemeral chats.
  const shouldPersistConversationId = persistConversationId && !ephemeral;

  // Reacts to chatId changes; the transcript itself comes from the store.
  const {
    messages,
    messagesRef,
    hydrating,
    finishHydration,
    addUserMessage,
    addAssistantMessage,
    updateAssistantMessage,
    appendToAssistantMessage,
    deleteMessage,
    removeMessage,
    editMessage,
    addSystemMessage,
    clearMessages,
    getMessagesForApi,
    loadServerMessages
  } = useChatMessages(chatId, { hydrates });

  const detachEventSourceRef = useRef();

  // Per-chat SSE v2 stream state (one reducer for every surface). Kept in a
  // ref: it is the authoritative accumulation and is folded synchronously per
  // envelope, so no React batching race can drop a frame.
  const streamStateRef = useRef(createStreamState(chatId));
  // runId → assistant message id (bound on run/started via refs.messageId).
  const runMessageMapRef = useRef(new Map());

  // The chat on screen, for work that outlives the render it started in. A
  // re-attach replays a run's ledger over several awaits and then connects;
  // if the user moves to another chat meanwhile, the rest of that replay (and
  // the stream after it) belongs to the chat that was left and must not be
  // folded into the one now open. Set in a layout effect so the switch is
  // visible before any awaited replay step can resume.
  const currentChatIdRef = useRef(chatId);
  useLayoutEffect(() => {
    currentChatIdRef.current = chatId;
  }, [chatId]);

  // `/apps/:appId/c/:chatId` swaps chats without remounting this hook, so a
  // chat change has to tear the current turn down the way `clearChat` does.
  // The first run is the mount, where there is nothing to tear down.
  const chatMountedRef = useRef(false);
  useEffect(() => {
    streamStateRef.current = createStreamState(chatId);
    runMessageMapRef.current = new Map();
    // A pending fork belongs to the chat it was latched in.
    pendingReplaceFromRef.current = null;
    if (!chatMountedRef.current) {
      chatMountedRef.current = true;
      return;
    }
    // Leaving a chat mid-turn: `useEventSource` has already released this
    // surface's stream slot, but nothing else knows the turn is over. Without
    // this the composer of the chat just opened stays disabled behind a Stop
    // button, and a queued-but-unsent message would be posted to the wrong
    // chat as soon as the new stream connected.
    setProcessing(false);
    setClarificationPending(false);
    // A title the server sent belongs to the chat it was sent for.
    setConversationTitle(null);
    activeClarificationRef.current = null;
    markRunningRun(null);
    nextTurnRef.current = null;
    followCheckRef.current = null;
    strayCheckRef.current = null;
    clearTimeout(followTimerRef.current);
    followTimerRef.current = null;
    lastMessageIdRef.current = null;
    // The prompt of the chat being left. It used to survive the switch, and
    // `reattachToRun` folds a ledger replay through the *live* `handleEvent` —
    // so a replayed `run/ended` for the chat just opened reached
    // `onMessageComplete(content, lastUserMessageRef.current)` carrying the
    // previous chat's question. On a canvas-enabled app that is enough to
    // navigate the user out of the chat they just opened, into canvas, with
    // one chat's answer under another's prompt.
    lastUserMessageRef.current = null;
    pendingMessageDataRef.current = null;
    turnSendRef.current = null;
    endRecoveryRef.current?.();
    isCancellingRef.current = false;
  }, [chatId, markRunningRun]);

  /**
   * The way out the person chose for a model not approved for this chat
   * ("Send anyway", a confirmation), while they stay on that chat and model.
   *
   * @param {string} forChatId
   * @param {string} [modelId]
   * @returns {Object}
   */
  const clearanceParamsFor = useCallback((forChatId, modelId) => {
    const choice = clearanceChoiceRef.current;
    if (!choice || choice.chatId !== forChatId || !modelId || choice.modelId !== modelId) return {};
    return { clearanceOverride: choice.override };
  }, []);

  /**
   * The protocol fields every send shares, consumed once per request.
   *
   * @param {boolean} [sendChatHistory=true] - The viewer's "Include chat history in
   *   requests" setting. A turn posts one message either way, so it travels as a
   *   field of its own.
   * @returns {Object} Extra request params.
   */
  const takeProtocolParams = useCallback(
    (sendChatHistory = true) => {
      const replaceFromMessageId = pendingReplaceFromRef.current;
      pendingReplaceFromRef.current = null;
      return {
        // A chat the user does not want kept: the incognito toggle, the
        // compare panels and the canvas — the last two mint their own chat ids
        // (`compare-<uuid>`, `canvas-<uuid>`) and fan a single user submit out
        // to several of them, so they never belong in a history list. Only the
        // turn that creates the chat decides; the server ignores it after.
        ...(ephemeral ? { ephemeral: true } : {}),
        // Edit and regenerate do not speak through a truncated array: the
        // server forks its stored history here instead.
        ...(replaceFromMessageId ? { replaceFromMessageId } : {}),
        // "Include chat history in requests". A turn posts one message
        // whatever the setting, so without this field the server would keep
        // prepending the stored transcript and the opt-out would be inert.
        //
        // Sent in *both* directions, not only when off. The chat document
        // merges settings, so a turn that omits the key leaves the stored
        // value alone — which meant the toggle could be turned off and never
        // back on: every later reopen restored `false` from the document, and
        // ticking it on again recorded nothing. `sessionRoutes` only tests
        // `=== false`, so the wire behaviour is unchanged; only what gets
        // recorded is fixed.
        sendChatHistory: sendChatHistory !== false
      };
    },
    [ephemeral]
  );

  /**
   * Truncate the transcript from `messageId` (inclusive) — the local half of a
   * delete, an edit or a regenerate.
   *
   * That truncated array used to be the whole message to the server, since the
   * client posted it. A turn posts only the new message, so the same intent has
   * to travel explicitly: latch the id the stored history knows
   * this message by and let the next send carry it as `replaceFromMessageId`.
   *
   * A hydrated message carries the store's own id on `serverId`. A turn made in
   * this same session has none — no stream frame reports the id the store
   * minted for it — but the store did record the exchange id this client sent
   * as `clientMessageId`, and the fork lookup accepts either. Without that the
   * majority case (regenerate the answer you just got) would send no fork id at
   * all and the server would append the retry onto the untouched history,
   * duplicating the exchange in the stored transcript on every retry.
   *
   * @param {string} messageId - Message to truncate from.
   */
  const deleteFromMessage = useCallback(
    messageId => {
      const target = messagesRef.current.find(m => m.id === messageId);
      pendingReplaceFromRef.current = target?.unsent
        ? // The server never had it: what it was to replace itself is what is stored.
          target.replacesFrom || null
        : typeof target?.serverId === 'string'
          ? target.serverId
          : typeof target?.clientMessageId === 'string'
            ? target.clientMessageId
            : null;
      deleteMessage(messageId);
    },
    [deleteMessage, messagesRef]
  );

  /**
   * Put the approval card back to asking after the turn carrying its
   * decision failed before it started (#2945): the server kept the approval
   * open, so the same decision can be sent again. A final refusal (already
   * answered, no longer pending) leaves the card as it is.
   *
   * @param {string} [code] - the error code the turn failed with
   */
  const reopenToolApproval = useCallback(
    code => {
      const retry = approvalRetryRef.current;
      approvalRetryRef.current = null;
      if (!retry || APPROVAL_FINAL_CODES.has(code)) return;
      const owner = messagesRef.current.find(m => m.id === retry.messageId);
      if (!owner) return;
      updateAssistantMessage(owner.id, owner.content || '', false, {
        toolApproval: retry.toolApproval,
        awaitingInput: true,
        loading: false
      });
    },
    [messagesRef, updateAssistantMessage]
  );

  /**
   * A clarification answer the server refused before its turn started (a
   * content guardrail, and the person chose Edit): the answer and its
   * placeholder go, and the question is open again on its card.
   */
  const reopenClarification = useCallback(
    retry => {
      if (retry.answerMessageId) removeMessage(retry.answerMessageId);
      if (retry.placeholderId) removeMessage(retry.placeholderId);
      const owner = messagesRef.current.find(m => m.id === retry.ownerId);
      if (owner) {
        updateAssistantMessage(owner.id, owner.content || '', false, {
          clarification: owner.clarification,
          clarificationAnswered: false,
          awaitingInput: true,
          loading: false
        });
      }
      lastMessageIdRef.current = retry.ownerId;
      activeClarificationRef.current = retry.clarification;
      setClarificationPending(true);
    },
    [messagesRef, removeMessage, updateAssistantMessage]
  );

  // Withdrawing is the person's privacy control: they hear whether it
  // worked, and why not when an administrator decided first.
  const withdrawReview = useCallback(
    reviewId => {
      if (!reviewId) return;
      withdrawRoutingReview(reviewId).then(
        () =>
          showToast({
            id: `review-withdrawn-${reviewId}`,
            text: t(
              'chat.routingReview.withdrawn',
              'Your request was withdrawn. The shared copy of the chat is deleted.'
            )
          }),
        error =>
          showToast({
            id: `review-withdraw-failed-${reviewId}`,
            text:
              error?.response?.data?.code === 'REVIEW_CLOSED'
                ? t(
                    'chat.routingReview.withdrawClosed',
                    'An administrator has already decided on this request, so it cannot be withdrawn.'
                  )
                : t(
                    'chat.routingReview.withdrawFailed',
                    'The request could not be withdrawn. Please try again.'
                  ),
            tone: 'danger'
          })
      );
    },
    [t, showToast]
  );

  /**
   * Tell the person that their request for approval is filed, with the way to
   * withdraw it. Touches no message, so it also serves a reply that comes `late`,
   * after another chat was opened or a newer message sent.
   */
  const confirmReviewRequest = useCallback(
    (requested, { late = false } = {}) => {
      if (!guardrailPrompt?.askClearance) return;
      void guardrailPrompt
        .askClearance({
          details: {
            requested: true,
            late,
            modelId: requested.review?.modelId,
            review: requested.review
          },
          models: modelsRef.current
        })
        .then(answer => {
          if (answer?.choice === 'withdrawReview') withdrawReview(answer.reviewId);
        });
    },
    [guardrailPrompt, withdrawReview]
  );

  /**
   * Answer a send the server refused or that failed before its turn started:
   * the AI-use acknowledgement asks and retries once, a tool approval card asks
   * again, anything else is rendered into the assistant placeholder (401 →
   * session expired). Shared by both ways a turn is sent (`openTurn`).
   *
   * @param {Error} error - `code`, `status`, `isAuthRequired`, `userFriendlyMessage`
   */
  const handleSendError = useCallback(
    error => {
      const pendingSend = pendingMessageDataRef.current;
      if (
        error?.code === 'AI_ACKNOWLEDGEMENT_REQUIRED' &&
        acknowledgement &&
        pendingSend &&
        !pendingSend.acknowledgementRetried
      ) {
        // Not an error to show: ask the user to confirm the AI-use notice, then send
        // the very same prepared request once more. The prepared request, not
        // arguments rebuilt from it, so what a first attempt consumed (the stored-history
        // fork of an edit or regenerate) is still on it, and a clarification answer or
        // a tool approval is retried as itself.
        const own = lastSendRef.current?.pending === pendingSend ? lastSendRef.current : null;
        const placeholderId = lastMessageIdRef.current;
        const originChatId = pendingSend.chatId;
        detachEventSourceRef.current?.();
        setProcessing(false);
        void acknowledgement.handleAcknowledgementRequired().then(ok => {
          if (ok && currentChatIdRef.current === originChatId) {
            pendingSend.acknowledgementRetried = true;
            pendingMessageDataRef.current = pendingSend;
            setProcessing(true);
            openTurnRef.current?.();
            return;
          }
          // Declined, or the user moved to another chat meanwhile: take the turn back.
          pendingMessageDataRef.current = null;
          if (own) {
            removeMessage(own.userMessageId);
            if (placeholderId) removeMessage(placeholderId);
            // The fork of an edit or regenerate was consumed by the first attempt: put it back,
            // so the send the user makes after confirming still replaces the stored exchange.
            const fork = pendingSend.params?.replaceFromMessageId;
            if (fork) pendingReplaceFromRef.current = fork;
            if (ok === false) onSendRefusedRef.current?.(own.args);
          } else {
            // A tool approval or a clarification answer: stop the placeholder's spinner and
            // give the approval card its question back.
            const placeholder = messagesRef.current.find(m => m.id === placeholderId);
            if (placeholder)
              updateAssistantMessage(placeholderId, placeholder.content || '', false);
            reopenToolApproval('AI_ACKNOWLEDGEMENT_REQUIRED');
          }
        });
        return;
      }
      // A content guardrail warned about the message or refused it before its
      // turn started (#4432): ask the person. "Send anyway" sends the very same
      // prepared request again with the confirmation the server gave; "Edit"
      // takes the turn back and puts the text into the composer.
      const guardrailDetails = guardrailRefusalOf(error);
      if (guardrailDetails && guardrailPrompt && pendingSend) {
        const own = lastSendRef.current?.pending === pendingSend ? lastSendRef.current : null;
        const placeholderId = lastMessageIdRef.current;
        const originChatId = pendingSend.chatId;
        detachEventSourceRef.current?.();
        setProcessing(false);
        void guardrailPrompt
          .ask({
            code: error.code,
            details: guardrailDetails,
            text: own?.args?.apiMessage?.content
          })
          .then(answer => {
            // The person moved to another chat, or another send started, while
            // the dialog was open: this one is over, and the chat on screen now
            // is left as it is.
            if (currentChatIdRef.current !== originChatId) return;
            if (pendingMessageDataRef.current && pendingMessageDataRef.current !== pendingSend) {
              return;
            }
            if (answer?.choice === 'sendAnyway' && guardrailDetails.confirmation) {
              pendingSend.params = {
                ...pendingSend.params,
                guardrailConfirmation: {
                  token: guardrailDetails.confirmation,
                  ...(answer.reason ? { reason: answer.reason } : {})
                }
              };
              // The mark under the message, before the stored chat says the same.
              if (own) {
                const sent = messagesRef.current.find(m => m.id === own.userMessageId);
                if (sent) {
                  updateAssistantMessage(own.userMessageId, sent.content || '', false, {
                    guardrailOverrides: overridesOfRefusal(guardrailDetails, answer.reason)
                  });
                }
              }
              pendingMessageDataRef.current = pendingSend;
              setProcessing(true);
              openTurnRef.current?.();
              return;
            }
            pendingMessageDataRef.current = null;
            if (own) {
              removeMessage(own.userMessageId);
              if (placeholderId) removeMessage(placeholderId);
              const fork = pendingSend.params?.replaceFromMessageId;
              if (fork) pendingReplaceFromRef.current = fork;
              onSendRefusedRef.current?.(own.args);
            } else if (pendingSend.clarificationRetry) {
              reopenClarification(pendingSend.clarificationRetry);
            } else {
              const placeholder = messagesRef.current.find(m => m.id === placeholderId);
              if (placeholder)
                updateAssistantMessage(placeholderId, placeholder.content || '', false);
              reopenToolApproval(error.code);
            }
          });
        return;
      }
      // The model picked is not approved for how sensitive the chat is
      // (enforce mode of model routing): nothing was sent. Ask the person:
      // another model or a way out sends the same prepared request again;
      // "Edit" and "Mask and edit" put the message back into the composer.
      // "Ask for approval" sends it again as a request to an administrator,
      // which the server answers with ROUTING_REVIEW_REQUESTED (below).
      const clearanceDetails = clearanceRefusalOf(error);
      const reviewRequested = reviewRequestOf(error);
      if ((clearanceDetails || reviewRequested) && guardrailPrompt?.askClearance && pendingSend) {
        const own = lastSendRef.current?.pending === pendingSend ? lastSendRef.current : null;
        const placeholderId = lastMessageIdRef.current;
        const originChatId = pendingSend.chatId;
        detachEventSourceRef.current?.();
        setProcessing(false);
        // The message goes back into the composer, masked when asked.
        const restore = masked => {
          pendingMessageDataRef.current = null;
          if (own) {
            removeMessage(own.userMessageId);
            if (placeholderId) removeMessage(placeholderId);
            const fork = pendingSend.params?.replaceFromMessageId;
            if (fork) pendingReplaceFromRef.current = fork;
            onSendRefusedRef.current?.(
              masked ? maskedSendArgs(own.args, clearanceDetails?.maskKinds) : own.args
            );
          } else if (pendingSend.clarificationRetry) {
            reopenClarification(pendingSend.clarificationRetry);
          } else {
            const placeholder = messagesRef.current.find(m => m.id === placeholderId);
            if (placeholder)
              updateAssistantMessage(placeholderId, placeholder.content || '', false);
            reopenToolApproval(error.code);
          }
        };
        if (reviewRequested) {
          // Nothing was sent; the request is filed. The message waits in the
          // composer until an administrator approved.
          restore(false);
          confirmReviewRequest(reviewRequested);
          return;
        }
        void guardrailPrompt
          .askClearance({ details: clearanceDetails, models: modelsRef.current })
          .then(answer => {
            if (currentChatIdRef.current !== originChatId) return;
            if (pendingMessageDataRef.current && pendingMessageDataRef.current !== pendingSend) {
              return;
            }
            const resend = params => {
              pendingSend.params = { ...pendingSend.params, ...params };
              pendingMessageDataRef.current = pendingSend;
              setProcessing(true);
              openTurnRef.current?.();
            };
            if (answer?.choice === 'override') {
              const override = {
                kind: answer.kind,
                ...(answer.reason ? { reason: answer.reason } : {}),
                // The level it was given for: a kept choice does not cover a
                // later message at a higher level; the server asks again then.
                ...(clearanceDetails.level ? { level: clearanceDetails.level } : {})
              };
              // The server keeps soft rules set aside for the rest of the chat; a
              // request for approval is filed once.
              if (answer.kind !== 'dismiss' && answer.kind !== 'review') {
                clearanceChoiceRef.current = {
                  chatId: originChatId,
                  modelId: pendingSend.params?.modelId ?? clearanceDetails.modelId,
                  override
                };
              }
              resend({ clearanceOverride: override });
              return;
            }
            if (answer?.choice === 'useModel' && answer.modelId) {
              onModelSwitchRef.current?.(answer.modelId);
              resend({ modelId: answer.modelId });
              return;
            }
            if (answer?.choice === 'withdrawReview') withdrawReview(answer.reviewId);
            restore(answer?.choice === 'sendMasked');
          });
        return;
      }
      // The server declined to continue the call after a connect (expired,
      // already continued, not connected yet): nothing ran, no error bubble —
      // the Connect card says what happened and the placeholder goes away.
      const attempt = connectResumeRef.current;
      if (attempt && CONNECT_RESUME_CODES.has(error?.code)) {
        connectResumeRef.current = null;
        setConnectResumeStatus(attempt.integration, { state: 'refused', code: error.code });
        // Only while this attempt still owns the stream: a refusal that arrives
        // after the user moved to another chat or started another turn must
        // not stop that one.
        if (attempt.placeholderId && attempt.placeholderId === lastMessageIdRef.current) {
          removeMessage(attempt.placeholderId);
          detachEventSourceRef.current?.();
          setProcessing(false);
        }
        return;
      }
      if (attempt) {
        connectResumeRef.current = null;
        setConnectResumeStatus(attempt.integration, null);
      }
      if (lastMessageIdRef.current && !isCancellingRef.current) {
        // Only show error if this wasn't a manual cancellation
        let errorMessage;

        // Check if this is a session expiration error (401)
        if (error.isAuthRequired || error.status === 401) {
          errorMessage = t(
            'error.sessionExpired',
            'Your session has expired. Please log in again to continue.'
          );
          debugLog('🔐 Session expired during chat message send');
          // The authTokenExpired event should already be dispatched by the API client
          // which will trigger the auto-redirect flow in AuthContext
        } else if (GUARDRAIL_CODES.has(error.code) && error.originalMessage) {
          // The administrator's message of the guardrail, not a generic 403 text.
          errorMessage = error.originalMessage;
        } else if (CHAT_REFUSAL_MESSAGES[error.code]) {
          // A refusal of the chat itself, not of this message: the server's
          // English reason would tell the user nothing they can act on.
          const [key, fallback] = CHAT_REFUSAL_MESSAGES[error.code];
          errorMessage = t(key, fallback);
        } else if (REQUEST_TOO_LARGE_MESSAGES[error.requestTooLarge]) {
          const [key, fallback] = REQUEST_TOO_LARGE_MESSAGES[error.requestTooLarge];
          errorMessage = t(key, fallback);
        } else {
          // Use the userFriendlyMessage from the enhanced error, or fall back to a generic message
          errorMessage =
            error.userFriendlyMessage ||
            error.message ||
            t(
              'error.failedToGenerateResponse',
              'Failed to generate response. Please try again or select a different model.'
            );
        }

        // Preserve any streamed content that might have been accumulated
        const currentMessage = messagesRef.current.find(m => m.id === lastMessageIdRef.current);
        updateAssistantMessage(
          lastMessageIdRef.current,
          (currentMessage?.content || '') + '\n\n' + errorMessage,
          false
        );
      }
      detachEventSourceRef.current?.();
      setProcessing(false);
      reopenToolApproval(error?.code);
    },
    [
      t,
      messagesRef,
      updateAssistantMessage,
      reopenToolApproval,
      reopenClarification,
      acknowledgement,
      guardrailPrompt,
      removeMessage,
      withdrawReview,
      confirmReviewRequest
    ]
  );

  /**
   * What became of a turn whose POST reply was lost (`sendPendingMessage`).
   *
   * The server is asked whether the chat is producing. Its answer decides; a
   * check that fails for a reason that may pass (`isPassingFailure`) is
   * repeated after {@link LOST_REPLY_STATUS_RETRY_MS}, because one lost status
   * request says nothing about the turn. A check that gets no answer within
   * {@link LOST_REPLY_STATUS_TIMEOUT_MS} is such a failure, so the search has an
   * end when requests hang instead of failing. The stream is the second witness: once
   * it has shown the run of this send (`runStarted`, set by `handleEvent`), the
   * server has the turn, whatever the check says or however often it fails
   * (the turn may have ended while the check was on its way).
   *
   * @param {Object} pending - The send whose reply was lost
   * @returns {Promise<'running'|'missing'|'left'>} `running`: the server has
   *   the turn. `missing`: nothing shows it; the lost reply is a failure.
   *   `left`: this surface no longer waits for the turn, because the user
   *   opened another chat, sent again or stopped it.
   */
  const findLostTurn = useCallback(async pending => {
    const stopsBefore = stopCountRef.current;
    const replaced = () => pendingMessageDataRef.current !== pending;
    // One check, then one more after each wait; `null` marks the last one.
    for (const retryIn of [...LOST_REPLY_STATUS_RETRY_MS, null]) {
      let failure = null;
      let status = null;
      try {
        status = await checkAppChatStatus(pending.appId, pending.chatId, {
          timeout: LOST_REPLY_STATUS_TIMEOUT_MS
        });
      } catch (error) {
        failure = error;
      }
      if (replaced()) return 'left';
      if (status?.processing || pending.runStarted) return 'running';
      // Stopped by the user while it was looked for: the turn is over, and
      // what Stop wrote under the answer is all there is to say.
      if (stopCountRef.current !== stopsBefore) return 'left';
      // An answer is final, and so is a refusal.
      const again = failure && retryIn !== null && isPassingFailure(failure);
      if (!again) return 'missing';
      await wait(retryIn);
      if (replaced()) return 'left';
    }
    return 'missing';
  }, []);

  /**
   * Send the message queued by sendMessage / submitClarificationResponse once
   * the stream is connected (GET-then-POST). On failure the error is rendered
   * into the assistant placeholder (401 → session expired) and the stream is
   * closed.
   *
   * A lost reply is not a failure and never stops the turn: the client asks
   * whether the turn is running (`findLostTurn`) and keeps listening.
   */
  const sendPendingMessage = useCallback(async () => {
    const pending = pendingMessageDataRef.current;
    if (!pending) return;
    const { appId, chatId, messages, params } = pending;
    pending.posted = true;
    try {
      await sendAppChatMessage(
        appId,
        chatId,
        messages,
        toolApprovals ? { ...params, toolApprovalCapable: true } : params,
        { messagesRoute: messagesRouteRef.current }
      );
      // The reply can come after another chat was opened and written in: that
      // message still waits for its own stream and must not be dropped.
      if (pendingMessageDataRef.current === pending) pendingMessageDataRef.current = null;
      // The server has the turn — the chat is in the store from here on.
      onMessageAcceptedRef.current?.(chatId);
    } catch (error) {
      // The POST is answered when the turn ends, so a turn longer than the
      // request timeout (axios, the ingress's proxy-read-timeout) loses the
      // reply, not the turn: the server keeps running it and the open stream
      // still carries every frame. Keep listening instead of reporting a failure.
      const lostReply = error?.isTimeout || error?.status === 502 || error?.status === 504;
      const unanswered = !lostReply && isUnansweredSend(error);
      if (pending.recovering) {
        // The stream broke as well, and what became of the message is being
        // found out. Only the server's own refusal still says something about it.
        if (lostReply || unanswered || recoveryRef.current?.send !== pending) return;
        endRecoveryRef.current?.();
        pending.recovering = false;
        pendingMessageDataRef.current = pending;
      }
      if (unanswered && pending.runStarted) {
        // The stream showed the turn: it has it, and is still being read.
        if (pendingMessageDataRef.current === pending) pendingMessageDataRef.current = null;
        onMessageAcceptedRef.current?.(chatId);
        return;
      }
      if (lostReply && !isCancellingRef.current) {
        const turn = await findLostTurn(pending);
        if (turn === 'running') {
          pendingMessageDataRef.current = null;
          onMessageAcceptedRef.current?.(chatId);
          return;
        }
        // Stopped, or the chat now open (or the send made since) owns the
        // placeholder and the stream: reporting this reply there would write
        // into the wrong answer and close a stream that is not this turn's.
        if (turn === 'left') return;
      }
      // The chat on screen, or the send made since, is not this one's to report in.
      const sentSince = pendingMessageDataRef.current && pendingMessageDataRef.current !== pending;
      if (sentSince || currentChatIdRef.current !== chatId) {
        // A filed request for approval shares a copy of the chat: the person
        // still hears of it, and can withdraw it.
        const filed = reviewRequestOf(error);
        if (filed) confirmReviewRequest(filed, { late: true });
        return;
      }
      if ((lostReply || unanswered) && !isCancellingRef.current) {
        startRecoveryRef.current?.({ send: pending, refuse: () => handleSendError(error) });
        return;
      }
      handleSendError(error);
    }
  }, [toolApprovals, handleSendError, confirmReviewRequest, findLostTurn]);

  /**
   * Whether a frame belongs to a run this page cannot place while it follows a
   * turn it re-attached to: a run of its own (not a child of a run it knows)
   * that is neither the re-attached one nor bound to a message here. Its
   * stream can connect after the re-attached turn ended and the server started
   * the next one (a message that waited for the answer), so the frames that
   * ended the one and announced the other never came. Drawing such a run into
   * the re-attached turn's answer would overwrite that answer.
   *
   * @param {Object} envelope - SSE v2 envelope, already folded
   * @returns {boolean}
   */
  const isStrayRunFrame = useCallback(
    envelope => {
      const attached = reattachedRunRef.current?.runId;
      const { runId, type, data } = envelope;
      if (!attached || !runId || runId === attached) return false;
      if (runMessageMapRef.current.has(runId)) return false;
      const run = getRun(streamStateRef.current, runId);
      // A stream-level frame names the chat, not a run.
      if (!run) return false;
      const parentRunId = data?.parentRunId || run.parentRunId;
      // A child of the followed run is its own, bound or not yet.
      if (parentRunId)
        return parentRunId !== attached && !runMessageMapRef.current.has(parentRunId);
      // A turn's first frame names the message it answers: one shown here is
      // this page's (its own turn, which may wait for a place first).
      if (type === RUN_EVENTS.RUN_STARTED || type === RUN_EVENTS.RUN_QUEUED) {
        const refMessageId = data?.refs?.messageId;
        if (
          typeof refMessageId === 'string' &&
          messagesRef.current.some(m => m.id === refMessageId)
        )
          return false;
      }
      return true;
    },
    [messagesRef]
  );

  /**
   * Resolve the assistant message a run belongs to. `run/started` binds the
   * run via `refs.messageId` (the exchange id we handed the server); anything
   * else falls back to the current placeholder — except a run this page cannot
   * place (`isStrayRunFrame`), which is bound to nothing.
   */
  const bindRunToMessage = useCallback(
    envelope => {
      const runId = envelope.runId;
      if (isStrayRunFrame(envelope)) return null;
      if (envelope.type === RUN_EVENTS.RUN_STARTED) {
        const refMessageId = envelope.data?.refs?.messageId;
        const known =
          typeof refMessageId === 'string' && messagesRef.current.some(m => m.id === refMessageId);
        // A child run (workflow launched by a tool inside the turn) belongs to
        // its parent's message.
        const parentMessageId = envelope.data?.parentRunId
          ? runMessageMapRef.current.get(envelope.data.parentRunId)
          : null;
        runMessageMapRef.current.set(
          runId,
          known ? refMessageId : parentMessageId || lastMessageIdRef.current
        );
      }
      return runMessageMapRef.current.get(runId) || lastMessageIdRef.current;
    },
    [messagesRef, isStrayRunFrame]
  );

  /**
   * Settle a re-attached run once, when it reaches a terminal frame.
   *
   * Guarded on the run id: a chat can have several runs in flight (a workflow
   * child, a superseded turn), and only the one this surface re-attached to
   * should trigger the caller's re-read.
   *
   * `transportFailure` is the exception, and it has to be: a stream-level
   * error carries the *chat* id as its `runId` (`syntheticStreamError` stamps
   * `runId: streamId`), so there is no run to match against. Re-attaching is
   * the case that needs it most — the turn it follows outlived the browser
   * that started it, so the connection dropping or timing out is the ordinary
   * ending, not an exceptional one. Without it the attachment stayed latched
   * forever: `onSettled` never ran, the caller never re-read the store, and
   * the chat kept a partial projection and a running badge until a reload.
   *
   * @param {string|null} runId - The run that reached a terminal frame
   * @param {Object} [options]
   * @param {boolean} [options.transportFailure=false] - Settle whatever is
   *   attached, because the stream itself failed and named no run
   */
  const settleReattachedRun = useCallback((runId, { transportFailure = false } = {}) => {
    const pending = reattachedRunRef.current;
    if (!pending || (!transportFailure && pending.runId !== runId)) return;
    reattachedRunRef.current = null;
    pending.onSettled?.();
  }, []);

  /**
   * Follow the next turn the server made of messages the answer did not read,
   * once the frames that announce it are in: its stream is opened like the one
   * of a turn re-attached to (the ledger first, then the chat's stream), drawn
   * into the answer already placed for it, and what waits behind it is read
   * from the chat again. The transcript is read once the turn ends.
   *
   * @param {string} runId - The next turn's run
   */
  const reattachNextTurn = useCallback(runId => {
    const next = nextTurnRef.current;
    if (!next || next.runId !== runId || !next.scheduled) return;
    nextTurnRef.current = { ...next, scheduled: false };
    if (currentChatIdRef.current !== next.chatId) return;
    // Its frames that came on the ended answer's stream are drawn again from the ledger.
    streamStateRef.current = forgetRun(streamStateRef.current, runId);
    followCheckRef.current = runId;
    void reattachToRunRef.current?.(runId, {
      replaceMessageId: next.placeholderId,
      onSettled: () => rereadStoredChatRef.current?.()
    });
  }, []);

  /**
   * Follow the next turn the server made of messages the answer did not read.
   *
   * On the chat's GET stream, the stream itself carries it: the stream stays
   * open past the answer's end while the switch waits (`holdAfterTurnEnd`) and
   * follows the next turn's `run/started` like any turn's, into the answer
   * already placed for it. Opening a second stream there would draw the frames
   * that already arrived twice. Only should that `run/started` not come before
   * the hold ends is the turn re-attached to.
   *
   * A turn's own POST stream ends with its turn, so the next turn is re-attached
   * to: the ledger first, then the chat's stream.
   *
   * @param {string} runId - The next turn's run
   */
  const followNextTurn = useCallback(
    runId => {
      const next = nextTurnRef.current;
      if (!next || next.runId !== runId || !next.scheduled) return;
      void steeringRef.current.refresh();
      if (onPostStreamRef.current) {
        reattachNextTurn(runId);
        return;
      }
      nextTurnRef.current = { ...next, onStream: true };
      // The answer that ended said so; the next one is on its way.
      setProcessing(true);
      clearTimeout(followTimerRef.current);
      followTimerRef.current = setTimeout(() => {
        followTimerRef.current = null;
        reattachNextTurn(runId);
      }, TURN_END_HOLD_MS + NEXT_TURN_GRACE_MS);
    },
    [reattachNextTurn]
  );

  /**
   * A message the person sent into the answer is the question of the next turn
   * (`steer/applied` with `nextRunId`). The server started that turn on its own;
   * it has no request of this page. Its question and an answer to draw into are
   * placed at once, bound to its run, so a frame of it that arrives before the
   * switch lands there and never in the answer that ended. Several messages
   * that make one question arrive as one frame each: they are joined as the
   * server joins them.
   *
   * @param {Object} envelope - The `steer/applied` frame
   */
  const prepareNextTurn = useCallback(
    envelope => {
      const { nextRunId, id, text } = envelope.data || {};
      const content = typeof text === 'string' ? text : '';
      const next = nextTurnRef.current;
      if (next?.runId === nextRunId) {
        // One frame per message: two messages with the same text are both in
        // the question, as the server joins them.
        if (!next.ids.includes(id)) {
          next.ids = [...next.ids, id];
          next.texts = [...next.texts, content];
          const question = next.texts.join('\n\n');
          editMessage(next.userMessageId, question);
          // The question its completion is told is the one on screen.
          if (lastMessageIdRef.current === next.placeholderId)
            lastUserMessageRef.current = question;
        }
        return;
      }
      const userMessageId = addUserMessage(content, { clientMessageId: id });
      // The server names the next turn's message by the first message's id.
      const placeholderId = addAssistantMessage(id);
      runMessageMapRef.current.set(nextRunId, placeholderId);
      lastMessageIdRef.current = placeholderId;
      lastUserMessageRef.current = content;
      nextTurnRef.current = {
        runId: nextRunId,
        chatId,
        ids: [id],
        texts: [content],
        userMessageId,
        placeholderId,
        scheduled: true
      };
      // After the frames of this read: the ones behind it may belong to the same turn.
      setTimeout(() => followNextTurn(nextRunId), 0);
    },
    [addUserMessage, addAssistantMessage, editMessage, chatId, followNextTurn]
  );

  /**
   * A message the next turn was to be made of was dropped after all
   * (`steer/dropped` after its `steer/applied` with `nextRunId`: the turn could
   * not start, or a newer message took the chat). It leaves the question placed
   * for that turn; a question left with nothing goes with its answer, and the
   * turn is no longer followed. A turn whose run this page saw start keeps what
   * it drew (its failure is shown there).
   *
   * @param {string} id - The dropped message
   */
  const dropFromNextTurn = useCallback(
    id => {
      const next = nextTurnRef.current;
      if (!next || !next.ids.includes(id)) return;
      if (getRun(streamStateRef.current, next.runId)) return;
      const at = next.ids.indexOf(id);
      next.ids = next.ids.filter((_, index) => index !== at);
      next.texts = next.texts.filter((_, index) => index !== at);
      if (next.ids.length > 0) {
        editMessage(next.userMessageId, next.texts.join('\n\n'));
        return;
      }
      nextTurnRef.current = null;
      clearTimeout(followTimerRef.current);
      followTimerRef.current = null;
      if (followCheckRef.current === next.runId) followCheckRef.current = null;
      runMessageMapRef.current.delete(next.runId);
      removeMessage(next.userMessageId);
      removeMessage(next.placeholderId);
      if (lastMessageIdRef.current === next.placeholderId) lastMessageIdRef.current = null;
      if (reattachedRunRef.current?.runId === next.runId) {
        reattachedRunRef.current = null;
        detachEventSourceRef.current?.();
      }
      // Nothing else runs here: the turn that ended handed over to this one.
      if (!runningRunIdRef.current || runningRunIdRef.current === next.runId) {
        markRunningRun(null);
        setProcessing(false);
      }
    },
    [editMessage, removeMessage, markRunningRun]
  );

  /**
   * After the turn `runId` settled: when the chat runs another turn by now (the
   * next one, which a message that waited made), it is followed like a turn
   * re-attached to on reopening. No frame of the turn that ended tells this page
   * about it, and its question may be stored already and its answer not yet.
   *
   * @param {string} runId - The turn that settled
   * @param {Object|null} body - The chat as read after its end
   * @param {number} takeovers - `takeoverCountRef` when the settling began
   */
  const followTurnAfter = useCallback(
    (runId, body, takeovers) => {
      const nextRunId = body?.chat?.status === 'running' ? body.chat.activeRunId : null;
      if (!nextRunId || nextRunId === runId) return;
      const answered = (Array.isArray(body?.messages) ? body.messages : []).some(
        message => message.role === 'assistant' && message.runId === nextRunId
      );
      if (
        answered ||
        currentChatIdRef.current !== chatId ||
        takeoverCountRef.current !== takeovers ||
        reattachedRunRef.current
      ) {
        return;
      }
      // What of it came on the stream it was never bound on is drawn again from its ledger.
      streamStateRef.current = forgetRun(streamStateRef.current, nextRunId);
      followCheckRef.current = nextRunId;
      void reattachToRunRef.current?.(nextRunId, {
        onSettled: () => rereadStoredChatRef.current?.()
      });
    },
    [chatId]
  );

  /**
   * Once the stream of a followed next turn is open: a turn that ended before
   * that (the stub of a model can be that fast) sends nothing more on it, so the
   * chat is asked. Not running that turn any more, and nothing of it arrived:
   * the store has it.
   *
   * @param {string} runId - The followed turn's run
   */
  const verifyFollowedTurn = useCallback(
    async runId => {
      let body = null;
      // What was listed while the read was out stays (see `useRunSteering.adopt`).
      const since = steeringRef.current.revision?.() ?? null;
      const takeovers = takeoverCountRef.current;
      try {
        body = await fetchChat(chatId);
      } catch {
        return;
      }
      // A turn sent or a Stop since: the stream is no longer the followed run's.
      if (
        currentChatIdRef.current !== chatId ||
        takeoverCountRef.current !== takeovers ||
        reattachedRunRef.current?.runId !== runId
      ) {
        return;
      }
      steeringRef.current.adopt(body, { since });
      // The chat read decides: a resumed stream of a turn that ended in the
      // meantime may carry its start (replayed) and never its end.
      const running = body?.chat?.status === 'running' && body.chat.activeRunId === runId;
      if (running) return;
      // A turn that paused for the person is released without a stored answer:
      // its card on screen is all there is of it, so nothing is settled.
      if (getRun(streamStateRef.current, runId)?.status === 'paused') return;
      detachEventSourceRef.current?.();
      setProcessing(false);
      markRunningRun(null);
      const pending = reattachedRunRef.current;
      reattachedRunRef.current = null;
      // The transcript is read first: the answer of the next run goes after it.
      await pending?.onSettled?.();
      followTurnAfter(runId, body, takeovers);
    },
    [chatId, markRunningRun, followTurnAfter]
  );

  /**
   * The run a message for the running answer goes to (`runningRunId`), and the
   * next turn made of messages the answer did not read, as the frames of the
   * chat's stream move them: a turn's own run that starts or goes on after a
   * pause is it; one that pauses, ends or whose stream breaks is not.
   *
   * @param {Object} envelope - SSE v2 envelope
   * @param {Object|null} run - Its run as folded
   */
  const trackRunToSendInto = useCallback(
    (envelope, run) => {
      const { type, runId, data } = envelope;
      const topLevel = !data?.parentRunId && !run?.parentRunId;
      const next = nextTurnRef.current;
      if (type === RUN_EVENTS.RUN_STARTED && !data?.parentRunId) {
        markRunningRun(runId);
        // The next turn, followed on this stream: the switch is done. Its start
        // can come in the same read as the frame that announced it, before the
        // follow was scheduled: what waits behind it is read here then, and its
        // end reads the transcript.
        if (next?.runId === runId && next.scheduled) {
          nextTurnRef.current = { ...next, scheduled: false, onStream: true };
          setProcessing(true);
          if (!next.onStream) void steeringRef.current.refresh();
        }
      } else if (type === RUN_EVENTS.RUN_RESUMED && run && topLevel) {
        // A turn continued after a pause keeps its run.
        markRunningRun(runId);
      } else if (type === RUN_EVENTS.RUN_PAUSED && runningRunIdRef.current === runId) {
        // Paused for the person: nothing to send into until it goes on.
        markRunningRun(null);
      } else if (type === RUN_EVENTS.STREAM_ERROR) {
        // The stream broke without the turn's end: its run is not the one to send into.
        markRunningRun(null);
      } else if (type === RUN_EVENTS.RUN_ENDED && run && topLevel) {
        if (runningRunIdRef.current === runId) markRunningRun(null);
        // Messages sent into it that no frame settled: the chat is asked a moment later.
        steeringRef.current.checkAfterEnd(runId);
        // A next turn followed on this stream: once it ends, the store has it.
        if (next?.runId === runId && next.onStream && !next.scheduled) {
          nextTurnRef.current = null;
          void rereadStoredChatRef.current?.();
        }
      }
    },
    [markRunningRun]
  );

  const handleEvent = useCallback(
    async event => {
      const envelope = event?.envelope;
      if (!envelope) {
        debugLog('🔍 Ignoring non-envelope stream event:', event?.type);
        return;
      }
      const { type, runId, data } = envelope;

      // A paused run continuing under its id belongs to the answer being
      // written now, not to the message that showed the pause.
      if (continuesRun(getRun(streamStateRef.current, runId), envelope)) {
        runMessageMapRef.current.delete(runId);
      }
      // Fold into the per-chat stream state. Turn boundaries legitimately skip
      // stream seqs (the server keeps emitting after we abort), so the chat
      // surface never re-syncs on a gap.
      const streamState = { ...reduceRunEvent(streamStateRef.current, envelope), gap: null };
      streamStateRef.current = streamState;

      // A message the person sent into the answer (#3191): what became of it is
      // the server's frame. A replayed one (the ledger of a turn re-attached to)
      // only redraws the answer.
      if (isSteerFrame(envelope)) {
        if (!event.replay) {
          steeringRef.current.onFrame(envelope);
          if (type === RUN_EVENTS.STEER_APPLIED && typeof data?.nextRunId === 'string') {
            prepareNextTurn(envelope);
          } else if (type === RUN_EVENTS.STEER_DROPPED && typeof data?.id === 'string') {
            dropFromNextTurn(data.id);
          }
        }
        // A frame of a run this page does not show (one queued again in the next
        // turn's run) changes no message.
        if (!runMessageMapRef.current.has(runId)) return;
      }

      // The answer that was reconnected goes on: nothing to watch for any more.
      if (!event.replay && recoveryRef.current?.watch && runId === recoveryRef.current.runId) {
        clearInterval(recoveryRef.current.watch);
        recoveryRef.current.watch = null;
      }

      if (type === RUN_EVENTS.STREAM_CONNECTED) {
        const followed = followCheckRef.current;
        followCheckRef.current = null;
        // The connection of a broken answer is back. A later stream (of the next
        // turn) is none of its business.
        if (recoveryRef.current && !recoveryRef.current.connectedAt)
          endRecoveryRef.current?.({ connected: true });
        if (followed) void verifyFollowedTurn(followed);
        await sendPendingMessage();
        return;
      }

      // A tool approval answer (#2945) is used once its turn does something;
      // a turn that failed before that left the approval open, so its card
      // asks again.
      if (approvalRetryRef.current) {
        if (APPROVAL_USED_EVENTS.has(type)) {
          approvalRetryRef.current = null;
        } else if (type === RUN_EVENTS.STREAM_ERROR) {
          reopenToolApproval(data?.code);
        }
      }

      const messageId = bindRunToMessage(envelope);
      const run = getRun(streamState, runId);
      // A run this page cannot place while it follows a re-attached one: the
      // chat is asked whether that one is still running (once per such run).
      if (!messageId && isStrayRunFrame(envelope) && strayCheckRef.current !== runId) {
        strayCheckRef.current = runId;
        void verifyFollowedTurn(reattachedRunRef.current.runId);
      }

      // A turn's own run (not a workflow a tool started inside it) is under way,
      // and its question is stored.
      if (type === RUN_EVENTS.RUN_STARTED && !data?.parentRunId) {
        // The run of the send that still waits for its POST reply: proof that
        // the server has the turn, should that reply be lost (`findLostTurn`).
        const pending = pendingMessageDataRef.current;
        const exchangeId = data?.refs?.messageId;
        if (pending && typeof exchangeId === 'string' && exchangeId === exchangeIdOf(pending)) {
          pending.runStarted = true;
        }
        onRunStartedRef.current?.(chatId);
      }
      trackRunToSendInto(envelope, run);

      if (type === RUN_EVENTS.META) {
        if (data?.title) setConversationTitle(data.title);
        if (data?.conversationId && appId && shouldPersistConversationId) {
          setConversationId(appId, data.conversationId);
        }
      }

      // Stream-level error (transport failure / error before any run started):
      // nothing to project, append the error message to the reply.
      if (type === RUN_EVENTS.STREAM_ERROR && !run) {
        endRecoveryRef.current?.();
        // Before the early return below, which is what used to strand a
        // re-attached turn: the stream names the chat rather than the run, so
        // nothing further down could ever have matched it.
        settleReattachedRun(null, { transportFailure: true });
        if (messageId && !isCancellingRef.current) {
          const currentMessage = messagesRef.current.find(m => m.id === messageId);
          const errorMessage =
            failureCauseMessage(t, data) ||
            data?.message ||
            t('error.streamingError', 'An error occurred during streaming');
          updateAssistantMessage(
            messageId,
            (currentMessage?.content || '') + '\n\n' + errorMessage,
            false
          );
        }
        setProcessing(false);
        return;
      }

      if (!run || !messageId) {
        debugLog('🔍 Stream event without a bound message:', type, runId);
        return;
      }

      if (type === RUN_EVENTS.STREAM_ERROR && isCancellingRef.current) {
        // Manual cancellation — don't render the error, just stop.
        setProcessing(false);
        return;
      }

      // A workflow launched by a tool inside the turn is its own run, a child
      // of the chat run (`parentRunId`). The message shows the chat run's
      // answer plus the workflow state of its children; a child's lifecycle
      // frames only refresh the message — the chat run completes it.
      const parentRun = run.parentRunId ? getRun(streamState, run.parentRunId) : null;
      const rootRun = parentRun || run;
      const isChildFrame = rootRun !== run;
      const childRuns = getRuns(streamState).filter(r => r.parentRunId === rootRun.runId);
      const { content, loading, extras } = projectMessageRuns(rootRun, childRuns, {
        fallbackErrorMessage: t('error.streamingError', 'An error occurred during streaming'),
        errorMessageFor: error => failureCauseMessage(t, error)
      });

      switch (isChildFrame ? 'child-frame' : type) {
        case RUN_EVENTS.INTERACTION_RAISED:
          if (extras.awaitingInput && extras.clarification) {
            debugLog('📝 Clarification raised:', extras.clarification);
            activeClarificationRef.current = extras.clarification;
            setClarificationPending(true);
          }
          updateAssistantMessage(messageId, content, loading, extras);
          break;

        case RUN_EVENTS.RUN_PAUSED:
          updateAssistantMessage(messageId, content, loading, extras);
          if (extras.awaitingInput) {
            // The turn hands control back to the user (finishReason
            // 'clarification', which the server still sends); processing stops but the clarification stays pending.
            setProcessing(false);
          }
          break;

        case RUN_EVENTS.RUN_ENDED: {
          // The answer used tokens: the usage limits shown update.
          if (!rootRun.parentRunId) void refreshMyUsage();
          // A re-attached turn is settled: hand back to the caller so it can
          // re-read the stored transcript. The replay and the live stream meet
          // at a fetch boundary, so what is on screen may be missing a delta
          // that fell in it; the store is what the answer actually was.
          settleReattachedRun(rootRun.runId);
          // Include stored metadata (customResponseRenderer, outputFormat) in the message.
          // Preserve workflow-set outputFormat — don't let the app default overwrite it.
          const metadata = {
            finishReason: rootRun.finishReason,
            ...messageMetadataRef.current,
            ...(extras.outputFormat && { outputFormat: extras.outputFormat })
          };

          if (extras.awaitingInput || rootRun.finishReason === 'clarification') {
            debugLog('📝 Run ended while a clarification is pending');
            // Keep the message in awaiting-input state, don't mark it complete
            updateAssistantMessage(messageId, content, false, {
              ...extras,
              ...metadata,
              awaitingInput: true
            });
            // Processing stops but clarification is still pending
            setProcessing(false);
            // Don't call onMessageComplete yet - wait for clarification response
            break;
          }

          updateAssistantMessage(messageId, content, false, { ...extras, ...metadata });

          if (rootRun.status === 'error' || rootRun.error) {
            // A failed run: content already carries the stream/error message.
            setProcessing(false);
            break;
          }

          if (onMessageComplete) {
            onMessageComplete(content, lastUserMessageRef.current);
          }
          setProcessing(false);
          // Reset clarification state when done normally
          setClarificationPending(false);
          activeClarificationRef.current = null;
          break;
        }

        case RUN_EVENTS.STREAM_ERROR:
          // A refused (or failed) call may have used tokens or hit a limit.
          void refreshMyUsage();
          // Preserve any streamed content (the projection appends the error text)
          updateAssistantMessage(messageId, content, false, extras);
          settleReattachedRun(rootRun.runId);
          setProcessing(false);
          break;

        default:
          updateAssistantMessage(messageId, content, loading, extras);
      }
    },
    [
      appId,
      chatId,
      bindRunToMessage,
      isStrayRunFrame,
      sendPendingMessage,
      prepareNextTurn,
      dropFromNextTurn,
      verifyFollowedTurn,
      trackRunToSendInto,
      reopenToolApproval,
      settleReattachedRun,
      updateAssistantMessage,
      onMessageComplete,
      t,
      messagesRef,
      shouldPersistConversationId
    ]
  );

  const holdAfterTurnEnd = useCallback(
    runId => steeringRef.current.hasWaitingFor(runId) || nextTurnRef.current?.scheduled === true,
    []
  );

  // Declared below, once everything it needs is.
  const onStreamDroppedRef = useRef(null);
  const { initEventSource, startTurn, detachEventSource, stopEventSource } = useEventSource({
    appId,
    chatId: chatId,
    onEvent: handleEvent,
    onProcessingChange: setProcessing,
    // True only while this surface is following a turn it did not start, which
    // is what makes the heartbeat's "nothing is running on this chat" answer
    // safe to act on. A turn this surface sent itself is briefly connected
    // before its POST lands, and acting on it there would cancel it.
    // Nor for an answer reconnected after a break: the server may take minutes to
    // pick it up again, and the chat is asked meanwhile (`endRecovery`).
    isFollowingExistingRun: () => reattachedRunRef.current !== null && !recoveryRef.current?.watch,
    // Open past the turn's end while messages sent into it wait for their frame,
    // or while the switch to the next turn made of them waits.
    holdAfterTurnEnd: holdAfterTurnEnd,
    onStreamDropped: drop => onStreamDroppedRef.current?.(drop)
  });

  // Store the detach function in a ref for access in callbacks
  detachEventSourceRef.current = detachEventSource;

  /**
   * Say under an answer what its connection is doing (`message.connection`,
   * `ConnectionNotice`). The text of the answer stays as it is.
   *
   * @param {string|null} messageId
   * @param {Object|undefined} connection - `{ state, onAction? }`, or nothing to say
   * @param {Object} [extra] - Further fields of the message; `loading` stays as it is without it
   */
  const showConnection = useCallback(
    (messageId, connection, { loading, ...extra } = {}) => {
      const message = messagesRef.current.find(m => m.id === messageId);
      if (!message) return;
      updateAssistantMessage(messageId, message.content || '', loading ?? message.loading, {
        ...extra,
        connection
      });
    },
    [messagesRef, updateAssistantMessage]
  );

  /**
   * Keep the drawn answer of a turn whose stream broke with nothing coming
   * back to replace it: it says so, and no longer shows as running.
   *
   * @param {string|null} messageId
   * @param {string} [drawn] - What it showed when the stream broke, should a
   *   replay have cleared it since
   */
  const keepDroppedAnswer = useCallback(
    (messageId, drawn = '') => {
      const now = messagesRef.current.find(m => m.id === messageId);
      if (drawn && now && !now.content) updateAssistantMessage(messageId, drawn, false);
      showConnection(messageId, { state: 'lost' }, { loading: false });
      setProcessing(false);
    },
    [messagesRef, showConnection, updateAssistantMessage]
  );

  // Counts the re-reads of the stored transcript: only the one started last may
  // replace what is on screen.
  const storedReadRef = useRef(0);
  // The re-read started last: what an overtaken one hands its caller.
  const latestStoredReadRef = useRef(null);

  /**
   * Re-read the stored transcript of this chat once a re-attached turn has
   * settled: the store is the authority on what the answer finally was, and
   * fills what a re-attach could not (a resume that timed out, a gap).
   *
   * Every caller that re-reads after a turn (a surface's re-attach on reopen
   * too) goes through here, so the reads take turns. A read is not applied when
   * a later one was started while it was out: an answer that ends hands over to
   * the next turn the server started at once, and the read for the answer can
   * have been served while that turn's question was stored and its answer not
   * yet. Replacing the transcript with it would take the next turn's answer off
   * the screen, and the next turn's own read would then find a changed
   * transcript and keep off it.
   *
   * An overtaken read hands its caller what the read that overtook it gives,
   * never its own chat: the caller takes more of the chat than the messages (a
   * call waiting for a connection), and the newer read is what the chat is now.
   *
   * @returns {Promise<Object|null>} The chat as read and applied (for what the
   *   caller takes of it besides the messages), or null when it could not be
   *   read, the chat is no longer the one on screen, or the transcript changed
   *   while it was out (a turn sent, a message deleted)
   */
  const rereadStoredChat = useCallback(() => {
    const stillCurrent = () => currentChatIdRef.current === chatId;
    if (!chatId || !stillCurrent()) return Promise.resolve(null);
    const read = ++storedReadRef.current;
    // A later read is out: its chat is the newer one.
    const overtaken = () => storedReadRef.current !== read;
    const before = new Set(messagesRef.current.map(message => message.id));
    const reading = (async () => {
      try {
        const settled = await fetchChat(chatId);
        if (!stillCurrent()) return null;
        invalidateChatsCache();
        if (overtaken()) return latestStoredReadRef.current;
        if (!Array.isArray(settled?.messages)) return settled;
        // A turn sent while the read was out may not be in it: replacing would
        // take it off the screen while its stream goes on. A message deleted
        // meanwhile is still stored: replacing would bring it back. What is drawn stays.
        const now = messagesRef.current;
        if (now.length !== before.size || now.some(message => !before.has(message.id))) {
          return null;
        }
        loadServerMessages(settled.messages);
        return settled;
      } catch (err) {
        // The live projection stays on screen; it is very probably right.
        console.warn('Could not re-read the settled chat:', err.message);
        return overtaken() ? latestStoredReadRef.current : null;
      }
    })();
    latestStoredReadRef.current = reading;
    return reading;
  }, [chatId, loadServerMessages, messagesRef]);
  rereadStoredChatRef.current = rereadStoredChat;

  /**
   * Stop restoring the connection of an answer.
   *
   * @param {Object} [options]
   * @param {boolean} [options.connected=false] - It is back. The recovery is kept
   *   for a stream that breaks again at once (`RECOVERY_STABLE_MS`).
   * @param {boolean} [options.left=false] - A new turn or a Stop took over: the
   *   answer's "Try again" would reach into that turn, so it goes, and an edit
   *   that was not sent becomes a message of its own.
   */
  const endRecovery = useCallback(
    ({ connected = false, left = false } = {}) => {
      if (left) {
        for (const message of messagesRef.current) {
          if (message.connection?.state === 'failed') {
            showConnection(message.id, { state: 'lost' });
          }
          // An edit that was not sent forks the stored chat at the message it was
          // to replace. With a turn stored since, that would delete the turn.
          if (message.unsent && message.replacesFrom) {
            updateAssistantMessage(message.id, message.content || '', false, {
              replacesFrom: undefined
            });
          }
        }
      }
      const recovery = recoveryRef.current;
      if (!recovery) return;
      clearTimeout(recovery.timer);
      clearTimeout(recovery.limit);
      clearInterval(recovery.watch);
      recovery.watch = null;
      if (connected) {
        recovery.connectedAt = Date.now();
        // A restarted server may still have to pick the answer up, or find that it
        // cannot continue it, and says nothing on the stream until then.
        recovery.watch = setInterval(async () => {
          const body = await fetchChat(chatId).catch(() => null);
          if (recoveryRef.current !== recovery || !recovery.watch || !body) return;
          const { runId, messageId, onSettled } = recovery;
          if (decideRecovery(body, { runId }).action === 'follow') return;
          startRecoveryRef.current?.({ runId, messageId, onSettled });
        }, RECOVERY_WATCH_MS);
      } else recoveryRef.current = null;
      const shown = messagesRef.current.find(m => m.id === recovery.messageId)?.connection;
      if (shown?.state === 'reconnecting') showConnection(recovery.messageId, undefined);
    },
    [chatId, messagesRef, showConnection, updateAssistantMessage]
  );
  endRecoveryRef.current = endRecovery;

  /**
   * Restore an answer whose connection broke before the answer ended.
   *
   * What is drawn stays, with "Connection lost. Reconnecting…" under it. The
   * chat is read until the server answers (it may be restarting), and says what
   * comes next (`decideRecovery`): the running answer is re-attached to like one
   * found running when a chat opens, an ended one is taken from the store, and
   * a message the server does not have is offered to be sent again. After
   * `RECOVERY_LIMIT_MS` the person is asked to try again.
   *
   * @param {Object} turn
   * @param {string|null} [turn.runId] - The turn's run, when a frame named it
   * @param {string|null} [turn.messageId] - The answer on screen; the last one without it
   * @param {Object|null} [turn.send] - The send whose message may not be stored
   * @param {boolean} [turn.resend=false] - The person asked to send it again: it is
   *   sent as soon as the server says that it does not have it
   * @param {Function} [turn.onSettled] - See {@link reattachToRun}
   * @param {Function} [turn.refuse] - Reports the failure as it is, when the chat
   *   cannot say what became of the message
   */
  const startRecovery = useCallback(
    ({ runId = null, messageId, send = null, resend = false, onSettled, refuse }) => {
      const answerId = messageId || lastMessageIdRef.current;
      const before = recoveryRef.current;
      // A re-attach that failed, or a connection that broke again at once, goes on
      // with the back-off and the limit of the recovery it belongs to.
      const goesOn =
        before?.messageId === answerId &&
        (!before.connectedAt || Date.now() - before.connectedAt < RECOVERY_STABLE_MS);
      if (before) {
        clearTimeout(before.timer);
        clearTimeout(before.limit);
        clearInterval(before.watch);
      }
      detachEventSourceRef.current?.();
      // A send still waiting for its reply is this recovery's from here on: left
      // in place, it would go out a second time when the stream is connected again.
      const inFlight = pendingMessageDataRef.current;
      if (inFlight) {
        inFlight.recovering = true;
        pendingMessageDataRef.current = null;
      }
      const recovery = {
        messageId: answerId,
        runId: runId || (goesOn ? before.runId : null),
        send,
        resend,
        onSettled: onSettled || (goesOn ? before.onSettled : null) || rereadStoredChat,
        refuse,
        drawn:
          (goesOn && before.drawn) ||
          messagesRef.current.find(m => m.id === answerId)?.content ||
          '',
        attempt: goesOn ? before.attempt : 0,
        startedAt: goesOn ? before.startedAt : Date.now(),
        absent: 0,
        timer: null,
        limit: null,
        watch: null,
        connectedAt: null
      };
      recoveryRef.current = recovery;
      reattachedRunRef.current = null;
      followCheckRef.current = null;
      strayCheckRef.current = null;
      markRunningRun(null);
      setProcessing(true);
      showConnection(answerId, { state: 'reconnecting' }, { loading: true });

      const current = () => recoveryRef.current === recovery;
      const again = () =>
        startRecoveryRef.current?.({
          runId: recovery.runId,
          messageId: answerId,
          send,
          resend,
          onSettled: recovery.onSettled
        });
      const giveUp = () => {
        if (!current()) return;
        endRecovery();
        detachEventSourceRef.current?.();
        reattachedRunRef.current = null;
        followCheckRef.current = null;
        showConnection(answerId, { state: 'failed', onAction: again }, { loading: false });
        setProcessing(false);
      };
      recovery.limit = setTimeout(
        giveUp,
        Math.max(0, recovery.startedAt + RECOVERY_LIMIT_MS - Date.now())
      );

      // Whether the message and its empty answer exist on this page only: they
      // then stay when the transcript is read again (`loadServerMessages`).
      const markUnsent = unsent => {
        for (const message of messagesRef.current) {
          const asked = message.role === 'user' && message.clientMessageId === exchangeIdOf(send);
          if (!asked && message.id !== answerId) continue;
          updateAssistantMessage(message.id, message.content || '', message.loading === true, {
            unsent,
            ...(asked ? { replacesFrom: send.params?.replaceFromMessageId } : {})
          });
        }
      };
      const connectId = send?.messages?.at(-1)?.connectResume?.id;
      const sendAgain = () => {
        endRecovery();
        if (connectId && connectResumeRef.current) {
          setConnectResumeStatus(connectResumeRef.current.integration, { state: 'resuming' });
        }
        setProcessing(true);
        markUnsent(false);
        lastMessageIdRef.current = answerId;
        lastUserMessageRef.current = send.messages.at(-1)?.content ?? null;
        // A send of its own: a late reply to the first one is not this one's.
        const resent = { ...send, posted: false, recovering: false };
        if (lastSendRef.current?.pending === send) lastSendRef.current.pending = resent;
        pendingMessageDataRef.current = resent;
        openTurnRef.current?.();
      };
      const offerSendAgain = () => {
        endRecovery();
        // Its Connect card must not say that the call was continued.
        if (connectId && connectResumeRef.current) {
          setConnectResumeStatus(connectResumeRef.current.integration, null);
        }
        markUnsent(true);
        showConnection(
          answerId,
          {
            state: 'notStored',
            onAction: () => {
              if (processingRef.current) return;
              const { replaceFromMessageId: fork, ...params } = send.params || {};
              const asked = messagesRef.current.find(
                m => m.role === 'user' && m.clientMessageId === exchangeIdOf(send)
              );
              // Still what it replaces only when no other turn came since (`endRecovery`).
              const resent = fork && !asked?.replacesFrom ? { ...send, params } : send;
              takeOverStream();
              startRecoveryRef.current?.({ messageId: answerId, send: resent, resend: true });
            }
          },
          { loading: false }
        );
        setProcessing(false);
      };
      /** The store has the turn: its transcript replaces what is drawn. */
      const showStored = (body, since) => {
        const takeovers = takeoverCountRef.current;
        endRecovery();
        // A re-read that is still out is older than this one.
        storedReadRef.current += 1;
        latestStoredReadRef.current = Promise.resolve(body);
        steeringRef.current.adopt(body, { since });
        loadServerMessages(body.messages);
        invalidateChatsCache();
        setProcessing(false);
        const waiting = body.chat?.toolApproval?.pending?.runId;
        if (waiting && toolApprovals) void restorePendingApprovalRef.current?.(waiting);
        if (recovery.onSettled === rereadStoredChat) {
          followTurnAfter(recovery.runId, body, takeovers);
          return;
        }
        // The surface takes more of the chat than its messages.
        void (async () => {
          await recovery.onSettled();
          followTurnAfter(recovery.runId, await latestStoredReadRef.current, takeovers);
        })();
      };

      const schedule = () => {
        if (!current()) return;
        const delay = recoveryDelay(recovery.attempt);
        recovery.attempt += 1;
        if (delay === 0) void attempt();
        else recovery.timer = setTimeout(attempt, delay);
      };
      const attempt = async () => {
        if (!current()) return;
        recovery.timer = null;
        const since = steeringRef.current.revision?.() ?? null;
        let body;
        try {
          body = await within(fetchChat(chatId), RECOVERY_READ_TIMEOUT_MS);
        } catch (error) {
          if (!current()) return;
          if (isPassingFailure(error)) schedule();
          else if (error.status !== 404) giveUp();
          else if (send && !recovery.runId) body = { chat: null, messages: [] };
          else {
            // The chat is gone: what is drawn is all there is.
            endRecovery();
            keepDroppedAnswer(answerId, recovery.drawn);
          }
          if (!body) return;
        }
        if (!current()) return;
        // Not a chat (an answer this page cannot read): the failure is told as it is.
        if (!body && !recovery.runId && refuse) {
          endRecovery();
          refuse();
          return;
        }
        const next = decideRecovery(body, {
          runId: recovery.runId,
          // A continuation after a connect adds no message the store could show.
          exchangeId: send && !connectId ? exchangeIdOf(send) : null,
          connectId
        });
        if (next.action === 'missing' || next.action === 'unsure') {
          if (!send) {
            endRecovery();
            keepDroppedAnswer(answerId, recovery.drawn);
            return;
          }
          recovery.absent += 1;
          const enough = next.action === 'unsure' ? UNSURE_READS : MISSING_READS;
          // A message this page never got to send cannot appear a moment later.
          if (send.posted && recovery.absent < enough) schedule();
          else if (resend) sendAgain();
          else offerSendAgain();
          return;
        }
        // The server has the message: it must never be sent a second time.
        if (send) {
          recovery.send = null;
          markUnsent(false);
          onMessageAcceptedRef.current?.(chatId);
        }
        recovery.runId = next.runId;
        if (next.action === 'stored') {
          showStored(body, since);
          return;
        }
        const attached = await reattachToRunRef.current?.(next.runId, {
          replaceMessageId: answerId,
          recovery: { live: next.action === 'follow', isCurrent: current },
          onSettled: recovery.onSettled,
          onNothing: ({ stopped }) => {
            if (!current()) return;
            // The server says it runs: its journal is only not there yet.
            if (!stopped && body?.chat?.status === 'running') {
              schedule();
              return;
            }
            endRecovery();
            keepDroppedAnswer(answerId, recovery.drawn);
          }
        });
        if (!current()) return;
        // The journal has no text of an unfinished step: what was drawn stays until
        // the server sends the step anew.
        const redrawn = messagesRef.current.find(m => m.id === answerId);
        if (attached === true && redrawn && !redrawn.content && recovery.drawn) {
          updateAssistantMessage(answerId, recovery.drawn, true);
        }
        if (attached === 'unreachable') schedule();
        // Ended or paused in the replay. A re-attached one ends on its stream's start.
        else if (attached === false && !recovery.timer) endRecovery();
      };
      schedule();
    },
    [
      chatId,
      endRecovery,
      followTurnAfter,
      keepDroppedAnswer,
      loadServerMessages,
      markRunningRun,
      messagesRef,
      rereadStoredChat,
      showConnection,
      takeOverStream,
      toolApprovals,
      updateAssistantMessage
    ]
  );
  startRecoveryRef.current = startRecovery;

  // The chat's GET stream broke, or could not be opened.
  onStreamDroppedRef.current = ({ runId }) => {
    const attached = reattachedRunRef.current;
    const dropped = runId || attached?.runId || runningRunIdRef.current;
    const run = dropped ? getRun(streamStateRef.current, dropped) : null;
    const answer = messagesRef.current.find(m => m.id === lastMessageIdRef.current);
    // Stopped, ended, or waiting for the person: no frame is missing.
    if (isCancellingRef.current || !answer?.loading || answer.awaitingInput || isRunFinished(run)) {
      endRecovery();
      setProcessing(false);
      return;
    }
    const send = turnSendRef.current;
    startRecovery({
      runId: dropped,
      send: !dropped && exchangeIdOf(send) === answer.id ? send : null,
      onSettled: attached?.onSettled
    });
  };

  useEffect(
    () => () => {
      clearTimeout(recoveryRef.current?.timer);
      clearTimeout(recoveryRef.current?.limit);
      clearInterval(recoveryRef.current?.watch);
      recoveryRef.current = null;
    },
    []
  );

  // A page that reloads itself once the server is back would take away a
  // message that was not sent, and the answer this hook is bringing back.
  const reloadLoses =
    processing ||
    messages.some(m => m.unsent || ['reconnecting', 'failed'].includes(m.connection?.state));
  useEffect(() => (reloadLoses ? holdReload() : undefined), [reloadLoses]);

  /**
   * A turn's POST stream broke before the turn's end. A kept chat's turn goes
   * on without it; a temporary one was stopped by the server, so its drawn
   * answer is all there is.
   *
   * @param {string|null} runId - The turn's run, once named
   * @param {Object} [options]
   * @param {boolean} [options.durable] - What the server said on the stream's
   *   `stream/connected`: whether the turn outlives its connection. Unknown
   *   (an older server) falls back to whether this surface asked for a
   *   temporary chat.
   */
  const resumeDroppedTurn = useCallback(
    (runId, { durable } = {}) => {
      const messageId = runMessageMapRef.current.get(runId) || lastMessageIdRef.current;
      if (typeof durable === 'boolean' ? !durable : ephemeral) {
        keepDroppedAnswer(messageId);
        return;
      }
      startRecovery({ runId, messageId, send: runId ? null : turnSendRef.current });
    },
    [ephemeral, keepDroppedAnswer, startRecovery]
  );

  /**
   * Send the turn queued in `pendingMessageDataRef`.
   *
   * With the `chatPostStream` flag the POST itself streams the turn
   * (`Accept: text/event-stream`, one connection). Without it the chat's GET
   * stream is opened first and the POST goes out on its `stream/connected`
   * (`sendPendingMessage`). Both paths answer refusals with `handleSendError`.
   */
  const openTurn = useCallback(() => {
    const pending = pendingMessageDataRef.current;
    if (!pending) return;
    turnSendRef.current = pending;
    // The chat's GET stream; the POST goes to the route `chatTurnRequest` chooses.
    const url = buildApiUrl(`apps/${pending.appId}/chat/${pending.chatId}`);
    if (!postStreamEnabledRef.current) {
      onPostStreamRef.current = false;
      initEventSource(url);
      return;
    }
    onPostStreamRef.current = true;
    pending.posted = true;
    const params = toolApprovals
      ? { ...pending.params, toolApprovalCapable: true }
      : pending.params;
    const turnRequest = chatTurnRequest({
      appId: pending.appId,
      chatId: pending.chatId,
      messages: pending.messages,
      params,
      messagesRoute: messagesRouteRef.current
    });
    startTurn(buildApiUrl(turnRequest.path), turnRequest.body, {
      // The turn is the server's from here (the chat is in the store); a
      // refusal can no longer happen.
      onAccepted: () => {
        if (pendingMessageDataRef.current === pending) pendingMessageDataRef.current = null;
        onMessageAcceptedRef.current?.(pending.chatId);
      },
      onRefused: error => handleSendError(sendErrorOf(error)),
      // JSON instead of a stream: an @workflow mention, or (messages route) a
      // turn that waits for a place or runs in another server process; its
      // frames come over the GET (it backfills what it missed on connect).
      onAnswer: () => {
        if (pendingMessageDataRef.current === pending) pendingMessageDataRef.current = null;
        onMessageAcceptedRef.current?.(pending.chatId);
        onPostStreamRef.current = false;
        initEventSource(url);
      },
      onDropped: resumeDroppedTurn,
      // No answer to the POST at all (a proxy's 502/504, a network failure, the
      // accept timeout): the server may have the turn all the same.
      onLost: refuse => {
        if (isCancellingRef.current || currentChatIdRef.current !== pending.chatId) refuse();
        else startRecovery({ send: pending, refuse });
      }
    }).catch(error => handleSendError(sendErrorOf(error)));
  }, [
    initEventSource,
    startTurn,
    toolApprovals,
    handleSendError,
    resumeDroppedTurn,
    startRecovery
  ]);
  openTurnRef.current = openTurn;

  /**
   * Send a chat message and start streaming the response.
   *
   * @param {Object} displayMessage - Message shown in the UI
   * @param {Object} apiMessage - Message payload for the API
   * @param {Object} params - Parameters for the request (model, style ...)
   * @param {boolean} sendChatHistory - Include full chat history in request
   * @param {Object} messageMetadata - Metadata to attach to the assistant message (e.g., customResponseRenderer)
   * @param {string[]} [requestedSkills] - Skills to pre-activate for this turn (slash command)
   */
  const sendMessage = useCallback(
    args => {
      const {
        displayMessage,
        apiMessage,
        params,
        sendChatHistory = true,
        messageMetadata = null,
        requestedSkills = null
      } = args;
      try {
        // Reset cancellation flag when starting a new message
        isCancellingRef.current = false;

        // Detach only: the server supersedes a turn still running on this chat
        // when the new message arrives, and says so in what it records.
        detachEventSource();
        takeOverStream();
        setProcessing(true);
        // The run of an earlier turn is not the one to send into: this turn's
        // `run/started` names its own.
        markRunningRun(null);
        const exchangeId = `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        lastMessageIdRef.current = exchangeId;

        // Store the user message content for the onMessageComplete callback
        lastUserMessageRef.current = apiMessage.content;

        // Store message metadata (customResponseRenderer, outputFormat) for completion
        messageMetadataRef.current = messageMetadata;

        // Ensure we extract content properly and default to empty string if needed
        const contentToAdd =
          typeof displayMessage === 'string' ? displayMessage : displayMessage?.content || '';

        const userMessageId = addUserMessage(contentToAdd, {
          ...displayMessage?.meta,
          // The exchange id is what the store files this turn under
          // (`clientMessageId`), so it is the only handle an edit or a
          // regenerate of a turn made in this session can fork the stored
          // history by.
          clientMessageId: exchangeId,
          imageData: apiMessage.imageData,
          fileData: apiMessage.fileData,
          audioData: apiMessage.audioData
        });
        addAssistantMessage(exchangeId);

        // Documents the server already stores (pre-uploaded from the composer,
        // or kept from an earlier turn) travel as ids; the rest inline.
        const wireFiles = splitFilesForWire(apiMessage.fileData);
        const messagesForAPI = getMessagesForApi({
          role: 'user',
          content: apiMessage.content,
          promptTemplate: apiMessage.promptTemplate || null,
          variables: apiMessage.variables || {},
          messageId: exchangeId,
          imageData: apiMessage.imageData,
          fileData: wireFiles.fileData,
          ...(wireFiles.fileIds.length > 0 ? { fileIds: wireFiles.fileIds } : {}),
          audioData: apiMessage.audioData,
          // The host item (Outlook email/meeting, the extension's page); the
          // server renders it as tagged blocks around `content`.
          ...(apiMessage.hostContext ? { hostContext: apiMessage.hostContext } : {}),
          // The filled-in form of a workflow: the server starts it with these inputs.
          ...(apiMessage.workflowStart ? { workflowStart: apiMessage.workflowStart } : {})
        });

        // What open MCP App views reported since the last message; the server
        // hands it to the model with this turn only.
        const mcpAppContext = takeMcpAppModelContext(chatId);

        pendingMessageDataRef.current = {
          appId,
          chatId: chatId,
          messages: messagesForAPI,
          params: {
            ...params,
            ...(requestedSkills?.length ? { requestedSkills } : {}),
            ...(mcpAppContext.length > 0 ? { mcpAppContext } : {}),
            ...clearanceParamsFor(chatId, params?.modelId),
            ...takeProtocolParams(sendChatHistory)
          }
        };

        lastSendRef.current = { args, userMessageId, pending: pendingMessageDataRef.current };

        openTurn();
      } catch (err) {
        console.error('Error sending message:', err);
        addSystemMessage(
          `Error: ${t('error.sendMessageFailed', 'Failed to send message.')} ${
            err.message || t('error.tryAgain', 'Please try again.')
          }`,
          true
        );
        setProcessing(false);
      }
    },
    [
      detachEventSource,
      takeOverStream,
      addUserMessage,
      addAssistantMessage,
      getMessagesForApi,
      openTurn,
      addSystemMessage,
      takeProtocolParams,
      clearanceParamsFor,
      markRunningRun,
      t,
      appId,
      chatId
    ]
  );

  /**
   * Prepare content for resending a previous message.
   * Returns an object with content and variables to restore.
   */
  const resendMessage = useCallback(
    (messageId, editedContent) => {
      const messageToResend = messages.find(m => m.id === messageId);
      if (!messageToResend)
        return { content: '', variables: null, imageData: null, fileData: null, audioData: null };

      let contentToResend = editedContent;
      let variablesToRestore = null;
      let imageDataToRestore = null;
      let fileDataToRestore = null;
      let audioDataToRestore = null;

      if (messageToResend.role === 'assistant') {
        const idx = messages.findIndex(m => m.id === messageId);
        const prevUser = [...messages.slice(0, idx)].reverse().find(m => m.role === 'user');
        if (!prevUser)
          return { content: '', variables: null, imageData: null, fileData: null, audioData: null };
        imageDataToRestore = prevUser.imageData || null;
        fileDataToRestore = prevUser.fileData || null;
        audioDataToRestore = prevUser.audioData || null;
        // If there's file/audio data, use rawContent to avoid including file HTML in the text
        // Otherwise fall back to content for backward compatibility
        contentToResend =
          imageDataToRestore || fileDataToRestore || audioDataToRestore
            ? prevUser.rawContent || ''
            : prevUser.rawContent || prevUser.content;
        variablesToRestore = prevUser.variables || null;
        deleteFromMessage(prevUser.id);
      } else {
        deleteFromMessage(messageId);
        if (contentToResend === undefined) {
          imageDataToRestore = messageToResend.imageData || null;
          fileDataToRestore = messageToResend.fileData || null;
          audioDataToRestore = messageToResend.audioData || null;
          // If there's file/audio data, use rawContent to avoid including file HTML in the text
          // Otherwise fall back to content for backward compatibility
          contentToResend =
            imageDataToRestore || fileDataToRestore || audioDataToRestore
              ? messageToResend.rawContent || ''
              : messageToResend.rawContent || messageToResend.content;
        }
        variablesToRestore = messageToResend.variables || null;
        if (!imageDataToRestore) imageDataToRestore = messageToResend.imageData || null;
        if (!fileDataToRestore) fileDataToRestore = messageToResend.fileData || null;
        if (!audioDataToRestore) audioDataToRestore = messageToResend.audioData || null;
      }

      // Return content, variables, and file data
      return {
        content: contentToResend || '',
        variables: variablesToRestore,
        imageData: imageDataToRestore,
        fileData: fileDataToRestore,
        audioData: audioDataToRestore
      };
    },
    [messages, deleteFromMessage]
  );

  // Read at stop time, so a turn running with no stream attached is still
  // stopped without making the callback change with every `processing` flip.
  const processingRef = useRef(false);
  // After commit, not during render: a render React discards must not leave a
  // value here that the committed state never had.
  useLayoutEffect(() => {
    processingRef.current = processing;
  }, [processing]);

  /**
   * A person stopped the turn: the one place this hook tells the server to.
   *
   * @param {string} [source] - The control that asked; anything else (a click
   *   event handed over by `onClick={cancelGeneration}`) records as the Stop button.
   */
  const cancelGeneration = useCallback(
    source => {
      // Set flag to prevent error messages during manual cancellation
      isCancellingRef.current = true;
      stopCountRef.current += 1;

      // Not awaited: it reports its own failure, and the UI must not wait on the network.
      stopEventSource({
        source: typeof source === 'string' ? source : 'stop-button',
        force: processingRef.current
      });

      if (lastMessageIdRef.current) {
        // Append the cancellation note via a functional setState updater so it
        // always concatenates onto the LATEST content — never an out-of-date
        // snapshot from messagesRef. Previously this read content from
        // messagesRef and passed `read + note` to updateAssistantMessage,
        // which wholesale-replaced the message. Any chunks that arrived
        // between the read and the write were lost, and if the read happened
        // before the first chunk landed the entire streamed body was erased.
        // The sub-agent cards go with the answer: no frame clears them once
        // the stream stops, and the server cancels them with the run.
        appendToAssistantMessage(
          lastMessageIdRef.current,
          t('message.generationCancelled', ' [Generation cancelled]'),
          { loading: false, cancelled: true, subAgentInteractions: undefined }
        );
      }

      setProcessing(false);
      setClarificationPending(false);
      activeClarificationRef.current = null;
      // Messages that waited for the stopped answer: its stream is closed, so
      // the chat is asked what became of them.
      if (runningRunIdRef.current) {
        steeringRef.current.checkAfterEnd(runningRunIdRef.current, { reason: 'run_stopped' });
      }
      markRunningRun(null);
      // A next turn this page was about to follow is not followed any more: Stop
      // ends what runs here, and a re-attach to it would draw it running again.
      takeOverStream();

      // Reset the cancellation flag after a short delay to allow cleanup to complete
      setTimeout(() => {
        isCancellingRef.current = false;
      }, 100);
    },
    [stopEventSource, appendToAssistantMessage, t, markRunningRun, takeOverStream]
  );

  /**
   * Submit a response to a clarification question.
   * Updates the current message with the response and continues the conversation.
   *
   * @param {Object|string} rawResponse - The clarification response (object or simple value)
   * @param {string} rawResponse.questionId - ID of the question being answered
   * @param {boolean} rawResponse.answered - Whether the question was answered (vs skipped)
   * @param {boolean} rawResponse.skipped - Whether the question was skipped
   * @param {*} rawResponse.value - The actual response value
   * @param {string} rawResponse.displayText - Human-readable display text
   * @param {Object} params - Parameters for the continuation request
   */
  const submitClarificationResponse = useCallback(
    (rawResponse, params = {}) => {
      debugLog('📝 Submitting clarification response:', rawResponse);

      if (!activeClarificationRef.current) {
        console.warn('No active clarification to respond to');
        return;
      }

      const clarificationData = activeClarificationRef.current;
      const messageId = lastMessageIdRef.current;

      // Normalize response - handle both object and simple value formats
      // ClarificationCard may pass either an object or just the value depending on whether questionId was set
      let response;
      if (typeof rawResponse === 'object' && rawResponse !== null && 'value' in rawResponse) {
        // Full response object
        response = rawResponse;
      } else {
        // Simple value - convert to full response object
        const value = rawResponse;
        const displayText = Array.isArray(value) ? value.join(', ') : String(value);
        response = {
          questionId: clarificationData.questionId,
          answered: true,
          skipped: false,
          value,
          displayText
        };
      }

      // Update the assistant message to mark clarification as responded
      // Just store a flag - the answer is shown in the user message below
      if (messageId) {
        const currentMessage = messagesRef.current.find(m => m.id === messageId);
        if (currentMessage) {
          updateAssistantMessage(messageId, currentMessage.content || '', false, {
            clarification: currentMessage.clarification,
            clarificationAnswered: true,
            awaitingInput: false,
            loading: false
          });
        }
      }

      // Clear clarification state
      setClarificationPending(false);
      activeClarificationRef.current = null;

      // Create user message content - just the answer (question is shown on assistant message)
      const userMessageContent = response.skipped
        ? t('clarification.skipped', 'Skipped')
        : response.displayText;

      // Continue the conversation with the response
      // The response is sent as a special message that the server will process
      try {
        isCancellingRef.current = false;
        detachEventSource();
        takeOverStream();
        setProcessing(true);

        const exchangeId = `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        lastMessageIdRef.current = exchangeId;

        // Add a user message with minimal clarification metadata (questionId links to the question in previous message)
        const answerMessageId = addUserMessage(userMessageContent, {
          clarificationResponse: {
            questionId: response.questionId,
            value: response.value,
            skipped: response.skipped
          },
          isClarificationAnswer: true,
          // Same reason as `sendMessage`: the store files this turn under the
          // exchange id, so an edit of it later has something to fork from.
          clientMessageId: exchangeId
        });

        // Add placeholder for assistant response
        addAssistantMessage(exchangeId);

        // Build the messages for API - just the answer value (question context is in chat history)
        const messagesForAPI = getMessagesForApi({
          role: 'user',
          content: response.skipped ? '[Skipped]' : String(response.value),
          messageId: exchangeId,
          clarificationResponse: {
            questionId: response.questionId,
            value: response.value,
            skipped: response.skipped
          }
        });

        pendingMessageDataRef.current = {
          appId,
          chatId: chatId,
          messages: messagesForAPI,
          params: {
            ...params,
            clarificationResponse: {
              questionId: response.questionId,
              value: response.value,
              skipped: response.skipped
            },
            // Same protocol as `sendMessage`: this path builds its own body
            // and would otherwise fork away from it.
            ...takeProtocolParams()
          },
          // What to put back when the server refuses the answer before its
          // turn starts (a content guardrail, Edit): the question stays open.
          clarificationRetry: {
            ownerId: messageId,
            clarification: clarificationData,
            answerMessageId,
            placeholderId: exchangeId
          }
        };

        openTurn();
      } catch (err) {
        console.error('Error submitting clarification response:', err);
        addSystemMessage(
          `Error: ${t('error.clarificationFailed', 'Failed to submit clarification response.')} ${
            err.message || t('error.tryAgain', 'Please try again.')
          }`,
          true
        );
        setProcessing(false);
        setClarificationPending(false);
      }
    },
    [
      detachEventSource,
      takeOverStream,
      updateAssistantMessage,
      addUserMessage,
      addAssistantMessage,
      getMessagesForApi,
      openTurn,
      addSystemMessage,
      messagesRef,
      takeProtocolParams,
      t,
      appId,
      chatId
    ]
  );

  /**
   * Answer a tool approval (#2945): Approve, Approve and allow the tool for
   * this chat, or Reject. The decision travels as the next message
   * (`approvalResponse`); the server answers the approval exactly once and,
   * on approve, runs the stored call with the arguments shown on the card (or
   * as the person edited them there, `answer.args`),
   * then the assistant continues in a new answer.
   *
   * @param {Object} answer
   * @param {string} answer.interactionId - The approval's interaction id
   * @param {'approve'|'reject'|'changes'} answer.decision - `changes`: an agent's plan goes back
   *   to it with `answer.feedback`, which is the text of the message
   * @param {'chat'|null} [answer.grant] - `'chat'`: allow this tool for the rest of the chat
   * @param {Object} [params] - Parameters for the continuation request (model, style, …)
   */
  const submitToolApproval = useCallback(
    (answer, params = {}) => {
      const decided = toolApprovalAnswer(answer);
      if (!decided) return;
      const { outcome, approvalResponse, feedback } = decided;
      const { interactionId } = approvalResponse;
      const owner = messagesRef.current.find(m => m.toolApproval?.interactionId === interactionId);
      if (!owner || owner.toolApproval.decision) return;
      const toolName = owner.toolApproval.toolName || owner.toolApproval.toolId;
      // The card shows the decision instead of its buttons from here on —
      // unless the turn fails before it starts (`reopenToolApproval`).
      approvalRetryRef.current = { messageId: owner.id, toolApproval: owner.toolApproval };
      updateAssistantMessage(owner.id, owner.content || '', false, {
        // Edited arguments are what runs: the card shows those from here on.
        toolApproval: {
          ...owner.toolApproval,
          decision: outcome,
          ...(approvalResponse.args ? { args: approvalResponse.args, argsEdited: true } : {})
        },
        awaitingInput: false,
        loading: false
      });

      const displayText =
        feedback || decisionText(t, outcome, toolName, owner.toolApproval, approvalResponse);
      try {
        isCancellingRef.current = false;
        detachEventSource();
        takeOverStream();
        setProcessing(true);
        // The run of an earlier turn is not the one to send into: this turn's
        // `run/started` names its own.
        markRunningRun(null);
        const exchangeId = `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        lastMessageIdRef.current = exchangeId;
        addUserMessage(displayText, {
          approvalResponse,
          isApprovalAnswer: true,
          clientMessageId: exchangeId
        });
        addAssistantMessage(exchangeId);
        pendingMessageDataRef.current = {
          appId,
          chatId,
          messages: getMessagesForApi({
            role: 'user',
            content: displayText,
            messageId: exchangeId,
            approvalResponse
          }),
          params: { ...params, ...takeProtocolParams() }
        };
        openTurn();
      } catch (err) {
        console.error('Error submitting tool approval:', err);
        addSystemMessage(
          `Error: ${t('chat.toolApproval.submitFailed', 'The decision could not be sent.')} ${
            err.message || t('error.tryAgain', 'Please try again.')
          }`,
          true
        );
        setProcessing(false);
      }
    },
    [
      detachEventSource,
      takeOverStream,
      updateAssistantMessage,
      addUserMessage,
      addAssistantMessage,
      getMessagesForApi,
      openTurn,
      addSystemMessage,
      messagesRef,
      takeProtocolParams,
      markRunningRun,
      t,
      appId,
      chatId
    ]
  );

  /**
   * Continue the call that waited for a connection (#3752). The chat sends one
   * message that carries only `connectResume { id }`: no text, no tool, no
   * arguments (the server holds them). The assistant answers in a new message
   * and no user message is added.
   *
   * @param {{id: string, integration: string}} request - The chat's pending record
   * @param {Object} [params] - Parameters for the continuation request (model, style, …)
   * @returns {boolean} Whether the chat took it
   */
  const submitConnectResume = useCallback(
    ({ id, integration }, params = {}) => {
      if (!id) return false;
      try {
        isCancellingRef.current = false;
        detachEventSource();
        takeOverStream();
        setProcessing(true);
        // The run of an earlier turn is not the one to send into: this turn's
        // `run/started` names its own.
        markRunningRun(null);
        const exchangeId = `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        lastMessageIdRef.current = exchangeId;
        addAssistantMessage(exchangeId);
        connectResumeRef.current = { integration, placeholderId: exchangeId };
        pendingMessageDataRef.current = {
          appId,
          chatId,
          messages: getMessagesForApi({
            role: 'user',
            content: '',
            messageId: exchangeId,
            connectResume: { id }
          }),
          // The viewer's history setting rides along as on any turn: the default
          // `true` would be stored over a chat that opted out.
          params: { ...params, ...takeProtocolParams(params.sendChatHistory) }
        };
        turnSendRef.current = pendingMessageDataRef.current;
        onPostStreamRef.current = false;
        initEventSource(buildApiUrl(`apps/${appId}/chat/${chatId}`));
        return true;
      } catch (err) {
        console.error('Error continuing after a connect:', err);
        connectResumeRef.current = null;
        setProcessing(false);
        return false;
      }
    },
    [
      detachEventSource,
      takeOverStream,
      addAssistantMessage,
      getMessagesForApi,
      initEventSource,
      takeProtocolParams,
      markRunningRun,
      appId,
      chatId
    ]
  );

  const resetConversationState = useCallback(() => {
    setConversationTitle(null);
  }, []);

  /**
   * Re-attach to a turn that is still running on the server.
   *
   * A durable chat outlives the browser: its turn keeps generating after the
   * tab closes, and the answer is written to the store when it ends. Until
   * this existed, reopening such a chat showed the stored transcript — the
   * question, and nothing after it — and then sat there. The stream was never
   * connected, so no frame could arrive, and the partial answer already in the
   * ledger was never asked for. The chat looked stuck until the turn ended and
   * the page was reloaded a second time.
   *
   * Two steps, in this order:
   *
   * 1. **Replay the ledger.** The run's events are fetched and folded through
   *    the same `handleEvent` the live stream uses, so tool calls, progress
   *    and partial text are reconstructed exactly as they were rendered the
   *    first time rather than through a second, parallel projection.
   * 2. **Then connect.** Connecting first would interleave live frames with
   *    replayed ones out of order. This way every live frame folds on top of a
   *    finished replay.
   *
   * The ledger has no text deltas and no thinking, and the window between the
   * two steps is a fetch apart. The stream closes both gaps: it is opened with
   * `resumeRun` and the last ledger seq replayed, and the server starts it with
   * the step in progress and the ledger events after that seq
   * (`server/services/chat/chatResume.js`). `onSettled` stays the backstop: the
   * caller re-reads the stored transcript when the turn ends, and the store is
   * the authority on what the answer finally was.
   *
   * @param {string} runId - The run the chat document reports as active
   * @param {Object} [options]
   * @param {string} [options.replaceMessageId] - A message already showing this
   *   run (a dropped POST stream): the replay redraws it instead of a new one.
   * @param {Function} [options.onNothing] - Called, and nothing re-attached,
   *   when the replay has no such run or the server stopped it because its
   *   client left (a temporary chat): there is nothing to come back.
   * @param {Function} [options.onSettled] - Called once the turn is no longer running
   *   It is told `{ stopped }`: whether the server stopped the run.
   * @param {{live: boolean, isCurrent: () => boolean}} [options.recovery] - Restoring a broken connection
   *   (`startRecovery`): a journal that cannot be read is no reason to go on
   *   without it, and a run that is not `live` is drawn without opening a stream.
   * @returns {Promise<boolean|'unreachable'>} Whether the surface attached to a
   *   live turn; `'unreachable'` (with `recovery` only) when the journal could not
   *   be read, and nothing was changed
   */
  const reattachToRun = useCallback(
    async (runId, { onSettled, replaceMessageId, onNothing, recovery } = {}) => {
      if (!runId || !appId || !chatId) return false;

      // The replay needs somewhere to write. `bindRunToMessage` falls back to
      // `lastMessageIdRef` for a run whose `run/started` names no message id —
      // which is every run replayed from the ledger, since the message id it
      // referenced belongs to the browser session that started the turn.
      const placeholderId = replaceMessageId || addAssistantMessage();
      lastMessageIdRef.current = placeholderId;
      setProcessing(true);

      // Still the chat this replay was started for? The chat switch itself has
      // already reset the stream state and the busy flag for the new chat.
      // A Stop pressed while it waits on the ledger cancels it as well.
      // A turn sent while it waits takes the stream as well.
      const stopsAtStart = stopCountRef.current;
      const takeoversAtStart = takeoverCountRef.current;
      const stillCurrent = () =>
        currentChatIdRef.current === chatId &&
        stopCountRef.current === stopsAtStart &&
        takeoverCountRef.current === takeoversAtStart &&
        // The recovery gave up, or another one took over, while the ledger was read.
        (!recovery || recovery.isCurrent());

      let ended = false;
      let pausedAgain = false;
      let replayedEvents = false;
      // The last ledger seq replayed: the server resumes the stream after it.
      let lastLedgerSeq = 0;
      try {
        const { events } = await fetchAllLedgerEvents(async (cursor, limit) => {
          const cursorParam = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
          const res = await fetchWithAuthRetry(
            buildApiUrl(
              `runs/${encodeURIComponent(runId)}/events?limit=${limit}${cursorParam}&view=sse`
            ),
            { method: 'GET', headers: { Accept: 'application/json' } }
          );
          if (!res.ok) {
            throw Object.assign(new Error(`Run replay failed (${res.status})`), {
              status: res.status
            });
          }
          return res.json();
        });
        // Read whole: the run is drawn anew from it, so nothing is doubled.
        if (recovery && events.length > 0 && stillCurrent()) {
          const before = streamStateRef.current;
          streamStateRef.current = forgetRun(before, runId);
          for (const id of Object.keys(before.runs)) {
            if (!streamStateRef.current.runs[id]) runMessageMapRef.current.delete(id);
          }
        }
        for (const envelope of events) {
          if (!stillCurrent()) return false;
          if (!envelope || envelope.v !== 2) continue;
          // The ledger numbers a run's own events; the live stream numbers the
          // chat's. Folding a ledger seq would poison gap detection with a
          // counter from the wrong space.
          const { seq: ledgerSeq, ...live } = envelope;
          if (Number.isInteger(ledgerSeq) && ledgerSeq > lastLedgerSeq) lastLedgerSeq = ledgerSeq;
          await handleEvent({ envelope: live, replay: true });
        }
        // The last lifecycle frame says where the run is: a turn continued
        // after a pause keeps its id, so the replay may pass a pause.
        replayedEvents = events.length > 0;
        const last = lastLifecycleType(events);
        ended = last === RUN_EVENTS.RUN_ENDED;
        pausedAgain = last === RUN_EVENTS.RUN_PAUSED;
      } catch (err) {
        if (recovery && isPassingFailure(err)) return 'unreachable';
        // One line: the message can carry server text.
        console.warn(
          'Could not replay the running turn:',
          String(err?.message).replace(/[\r\n]+/g, ' ')
        );
      }

      if (!stillCurrent()) return false;

      if (onNothing) {
        // Without events the state still holds what the broken stream drew.
        const replayed = replayedEvents ? getRun(streamStateRef.current, runId) : null;
        const stopped = replayed?.cause?.kind === 'client_disconnected';
        if (!replayed || stopped) {
          onNothing({ stopped });
          return false;
        }
      }

      if (recovery && !recovery.live && pausedAgain) {
        // It waits for the person: its card is drawn, and no frame will come.
        setProcessing(false);
        return false;
      }

      if (ended) {
        // It finished between the chat document being read and this replay.
        // Nothing to attach to, and the store already has the answer.
        setProcessing(false);
        const readsBefore = storedReadRef.current;
        void (async () => {
          await onSettled?.();
          // The server may already run the next turn of a message that waited:
          // the transcript just read then has its question and no answer.
          if (storedReadRef.current === readsBefore) return;
          followTurnAfter(runId, await latestStoredReadRef.current, takeoversAtStart);
        })();
        return false;
      }

      // The replay may have passed a pause (a turn continued after a
      // clarification or an approval keeps its run id). A run that is live
      // again is processing and waits for nobody; one that paused again
      // keeps what the replay of its pause set.
      if (!pausedAgain) {
        setProcessing(true);
        setClarificationPending(false);
        activeClarificationRef.current = null;
      }
      reattachedRunRef.current = { runId, onSettled };
      // A run that ends after the replay above and before the stream below is
      // registered sends nothing on it (the server resumes only a run it still
      // produces): once connected, the chat is asked (`verifyFollowedTurn`).
      followCheckRef.current = runId;
      // The stream starts with what the ledger does not have: the text and
      // thinking of the step in progress, then the ledger past what was
      // replayed here, then the live frames.
      onPostStreamRef.current = false;
      initEventSource(
        buildApiUrl(
          `apps/${appId}/chat/${chatId}?resumeRun=${encodeURIComponent(runId)}&afterLedgerSeq=${lastLedgerSeq}`
        )
      );
      return true;
    },
    [appId, chatId, addAssistantMessage, handleEvent, initEventSource, followTurnAfter]
  );
  reattachToRunRef.current = reattachToRun;

  /**
   * Put a tool approval that still waits back on screen (#3782). The stored
   * transcript holds no card for a tool approval, so a chat opened again, from
   * the Notifications page's link to the run, has nothing to answer it with. The
   * run's pending interactions are read, and its tool approval of this chat is
   * drawn as the card it was; the card answers it as any other
   * (`submitToolApproval`). A turn that wrote text before the tool call stored
   * that text as the run's answer: the card joins that message, so the run is
   * one bubble and the link's scroll target (its first `data-run-id`) holds it.
   *
   * @param {string} runId - The run the link names
   * @returns {Promise<boolean>} Whether a card was put back
   */
  const restorePendingApproval = useCallback(
    async runId => {
      if (!runId || !chatId) return false;
      const forChat = chatId;
      let items = [];
      try {
        const body = await fetchRunInteractions(runId);
        items = Array.isArray(body?.items) ? body.items : [];
      } catch (err) {
        // The chat shows its transcript; the run can still be stopped.
        console.warn('Could not read what the run waits for:', err.message);
        return false;
      }
      if (currentChatIdRef.current !== forChat) return false;
      const approval = items.find(
        item =>
          isToolApprovalInteraction(item) &&
          (item.status ?? 'pending') === 'pending' &&
          item.source?.chatId === forChat
      );
      if (!approval) return false;
      if (messagesRef.current.some(m => m.toolApproval?.interactionId === approval.id)) {
        return false;
      }
      const card = { toolApproval: buildToolApproval(approval), awaitingInput: true };
      const stored = messagesRef.current.find(m => m.role === 'assistant' && m.runId === runId);
      if (stored) {
        updateAssistantMessage(stored.id, stored.content ?? '', false, card);
        return true;
      }
      const messageId = addAssistantMessage();
      updateAssistantMessage(messageId, '', false, { runId, ...card });
      return true;
    },
    [chatId, addAssistantMessage, updateAssistantMessage, messagesRef]
  );
  restorePendingApprovalRef.current = restorePendingApproval;

  return {
    chatId: chatId,
    messages,
    processing,
    // True while the stored transcript is still being fetched, so a
    // surface can render a loading state instead of flashing its greeting.
    hydrating,
    finishHydration,
    clarificationPending,
    conversationTitle,
    // The run of the turn that runs now, or null; and the messages for it (#3191).
    runningRunId,
    steering,
    sendMessage,
    resendMessage,
    deleteMessage: deleteFromMessage,
    editMessage,
    clearMessages,
    cancelGeneration,
    addSystemMessage,
    submitClarificationResponse,
    submitToolApproval,
    submitConnectResume,
    loadServerMessages,
    reattachToRun,
    restorePendingApproval,
    // The read of the stored transcript a re-attach's `onSettled` makes.
    rereadStoredChat,
    resetConversationState,
    // Local turns built outside the chat pipeline: a transcription model's
    // turn (the audio's name, then the transcript as the answer), whose audio
    // goes over the realtime socket rather than the chat request.
    addUserMessage,
    addAssistantMessage,
    updateAssistantMessage,
    removeMessage
  };
}

export default useAppChat;
