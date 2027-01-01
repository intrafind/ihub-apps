// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef, useMemo, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import { abortCauseText } from '../../../shared/utils/abortCause';
import { sendMessageFeedback, answerInteraction } from '../../../api';
import StarRating from '../../../shared/components/StarRating';
import MessageVariables from './MessageVariables';
import Icon from '../../../shared/components/Icon';
import { splitThoughts } from '../splitThoughts';
import StreamingMarkdown from './StreamingMarkdown';
import { applyAnswerLinkPolicy } from '../../../utils/answerLinks';
import { sanitizeUntrustedHtml } from '../../../utils/untrustedHtml';
import {
  htmlToMarkdown,
  markdownToHtml,
  isMarkdown,
  cleanHtmlForExport
} from '../../../utils/markdownUtils';
import CustomResponseRenderer from '../../../shared/components/CustomResponseRenderer';
import ClarificationCard from './ClarificationCard';
import ApprovalCard from './ApprovalCard';
import PlanApprovalCard from './plan/PlanApprovalCard';
import McpElicitationCard from './McpElicitationCard';
import InteractionStack from './InteractionStack';
import GeneratedImage from './GeneratedImage';
import AnswerSources, { CitedSources, ReadSources, hasAnswerResults } from './AnswerSources';
import { findTrailingSourceList, resolveCitations } from '../../../../../shared/sources/index.js';
import SearchStatusIndicator from './SearchStatusIndicator';
import SearchSummary from './SearchSummary';
import ToolActivity from './ToolActivity';
import GuardrailNotice from './GuardrailNotice';
import GuardrailOverrideMark from './GuardrailOverrideMark';
import { isActiveItem, isActivityLineBusy } from '../activityHeadline.js';
import { settleActivity } from '../settleActivity.js';
import { withStoredSkills } from '../../../../../shared/run/toolActivity.js';
import { useGracedActivity } from '../hooks/useGracedActivity';
import WorkflowStepIndicator from './WorkflowStepIndicator';
import PlanCard from './plan/PlanCard';
import usePersonalWorkflowNames from '../hooks/usePersonalWorkflowNames';
import HumanCheckpoint from '../../workflows/components/HumanCheckpoint';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import ReadAloudButton from '../../voice/components/ReadAloudButton';
import { useReadAloudAvailability } from '../../voice/hooks/useReadAloud';
import useReadAloudPlayback from '../../voice/hooks/useReadAloudPlayback';

/**
 * Renders a workflow checkpoint inline in a chat bubble. The checkpoint is an
 * interaction of the workflow's run (run id === execution id), answered
 * through the one answer endpoint. Tracks which checkpoint id the user already
 * responded to so the card disappears after submit (preventing double-submit
 * 400s) while still rendering the next checkpoint when a new one arrives. Keys
 * the inner component by checkpoint id so internal state (selectedOption,
 * submitting, etc.) resets between sequential checkpoints in the same workflow.
 */
function ChatCheckpoint({ executionId, checkpoint }) {
  const [respondedId, setRespondedId] = useState(null);
  if (!checkpoint || checkpoint.id === respondedId) return null;
  return (
    <div className="mt-3">
      <HumanCheckpoint
        key={checkpoint.id}
        checkpoint={checkpoint}
        displayData={checkpoint.displayData}
        // The next question after the person's own answer takes focus; the first one
        // does not, so it never pulls the person out of the composer.
        takeFocus={respondedId !== null}
        onRespond={async ({ checkpointId, response, data, skipped = false }) => {
          await answerInteraction(
            executionId,
            checkpointId,
            skipped ? { skipped: true } : { value: response, ...(data ? { data } : {}) },
            { channel: 'chat' }
          );
          setRespondedId(checkpointId);
        }}
      />
    </div>
  );
}
import AnswerBasis from './AnswerBasis';
import FailoverOffer from './FailoverOffer';
import { basisEntries, splitScope } from './answerBasisModel';
import ExportDialog from './ExportDialog';
import CaseFileDialog from './CaseFileDialog';
import MessageFeedbackDialog from './MessageFeedbackDialog';
import McpAppViews from '../mcpApps/McpAppViews';
import ConnectCards from '../../integrations/connect/ConnectCard';
import ScheduledTaskProposalCards from '../../tasks/components/ScheduledTaskProposalCard';
import ScheduleThisAction from '../../tasks/components/ScheduleThisAction';
import GeneratedFiles from './GeneratedFiles';
import NeedsAttentionCard from './NeedsAttentionCard';
import ConnectionNotice from './ConnectionNotice';
import WakeLine from './WakeLine';
import { findSkillDraft } from '../../skills/utils/skillDraft';
import { matchesModelFilter, modelSupportsTools } from '../../../../../shared/modelCapabilities.js';
import FeedbackThumbs, { TOOLBAR_BUTTON_CLASS } from './FeedbackThumbs';
import ActionMenu from '../../../shared/components/ActionMenu';
import useMediaQuery from '../../../shared/hooks/useMediaQuery';
import useRovingToolbar from '../../../shared/hooks/useRovingToolbar';
import {
  recalledThumb,
  rememberThumb,
  resolveFeedbackStyle,
  thumbOfRating
} from '../utils/feedbackStyle';
import { isAnswerToolbarPinned } from '../utils/answerToolbar';
import { canUseAnswerInApp } from '../utils/useInApp';
import './ChatMessage.css';
import { useChatFiles } from '../contexts/ChatFilesContext';
import { useChatDiagnostics } from '../contexts/ChatDiagnosticsContext';
import { failureCauseMessage } from '../utils/failureCause';
import ConnectionErrorDetails from '../../admin/components/ConnectionErrorDetails';
import MessageAttachments from './MessageAttachments';
import { submitShortcutLabel } from '../utils/submitShortcut';
import { VoiceWaveIcon } from '../../voice/components/VoiceModeButton';
import { appHasToolBindings } from '../../../shared/utils/boundIntegrationRefs';
import { writeClipboardHtml, writeClipboardText } from '../../../shared/utils/clipboard';
import { restoreForChat, useBrowserMaskScope } from '../utils/browserMasks';

/**
 * Why a run could not go on after a server restart (`server/services/run/jobs/resume.js`): the
 * codes with a text of their own under `error.runResume`.
 */
const RESUME_END_CODES = new Set([
  'PICKUP_LIMIT',
  'RESUME_EXPIRED',
  'RESUME_FORMAT_OUTDATED',
  'RESUME_TRANSCRIPT_CHANGED',
  'RESUME_FILE_MISSING',
  'UNKNOWN_OUTCOME'
]);

/**
 * When a run was continued after a server restart, in the reader's locale: the
 * time, with the date when it was not today.
 */
function formatResumeTime(at) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '';
  const time = { hour: '2-digit', minute: '2-digit' };
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], time)
    : date.toLocaleString([], { ...time, year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** Whether a stored answer says that its run needs the person (`error.needs`, ids only). */
function hasNeeds(message) {
  return Array.isArray(message?.needs) && message.needs.length > 0;
}

/** How an answer ends when it stopped before it was complete. */
/** The copy-options chevron of the answer toolbar: narrower than a button, still a 24×24 target. */
const COPY_OPTIONS_BUTTON_CLASS = TOOLBAR_BUTTON_CLASS.replace('w-8', 'w-6');

const INTERRUPTED_FINISH_REASONS = new Set(['length', 'connection_closed', 'error']);

/**
 * One message of a chat transcript — the user's or an answer — with its
 * actions (copy, edit, feedback, "Save as prompt", "Save as skill", …).
 * Every chat surface renders messages through it: main chat, compare mode,
 * canvas, the Office add-in and shared transcripts. The props are documented
 * where they are destructured.
 */
function ChatMessage({
  message: givenMessage,
  outputFormat = 'markdown',
  onDelete,
  onEdit,
  onResend,
  onResendWithModel = null,
  editable = true,
  appId,
  chatId,
  modelId,
  compact = false, // New prop to indicate compact mode (for widget or mobile)
  onOpenInCanvas,
  onInsert,
  insertAction = null, // { variant: 'icon'|'primary', labelKey: string } — Office host promotes the per-message insert action to a labelled primary button; web app default keeps the legacy icon button on the action row.
  // The host's answer actions, rendered as a split button under the primary
  // variant: `[{ id, label, icon }]` in menu order. Outlook passes the actions
  // its current mode supports — answer / answer all / forward / new in read
  // mode, insert while composing (issue #2446). Omitted or empty keeps the
  // single-action button driven by `onInsert`.
  insertActions = null,
  defaultInsertActionId = null, // Which of `insertActions` the main button runs.
  onInsertAction = null, // (actionId, content) => void
  // Changes when the chat goes on or its newest answer settles: the "needs
  // attention" card reads its run again (ChatMessageList).
  attentionRevision = null,
  isLatestAssistantMessage = false, // Keeps the primary insert button always-visible on the most recent assistant response inside small Outlook panes.
  canvasEnabled = false,
  app = null, // App configuration for custom response rendering
  models = [], // Available models for determining if model param should be included in link
  onClarificationSubmit = null, // Callback when a clarification response is submitted
  onClarificationSkip = null, // Callback when a clarification is skipped
  // Tool approval (#2945): `({ interactionId, decision, grant }) => void`.
  onToolApproval = null,
  // `(source, appId)`: open a source in a new chat of another app ("Open in
  // App"). Only surfaces with a router pass it.
  onOpenSourceInApp = null,
  // Page the copy-link action points at. Defaults to the current page; a host
  // page that isn't the app's own route (the admin app editor) passes the app's.
  linkPath = null,
  // A shared, read-only transcript: no delete, no feedback, no edits. The
  // viewer is not the owner and none of those actions could reach the chat.
  readOnly = false,
  // The tools enabled in the chat right now, for "Schedule this…".
  scheduleEnabledTools = null,
  // The chat's integration scopes right now, for "Schedule this…".
  scheduleIntegrationScopes = null,
  // The chat's web search switch right now (`null`: the app has no web
  // search), for "Schedule this…".
  scheduleWebsearchEnabled = null,
  // What an MCP App view in this answer, and "Continue" under an answer
  // stopped at its time limit, may do in the composer:
  // `{ sendMessage(text), isProcessing }`. Surfaces without a composer omit it.
  mcpAppHost = null,
  // Whether an answer of this chat is being written: nothing can be sent now.
  answerRunning = false,
  // `(text) => void`: offer "Save as prompt" on the user's own messages. The
  // page passes it when the user may keep prompts of their own.
  onSaveAsPrompt = null,
  // `(draft) => void`: offer "Save as skill" on an answer that drafts a skill
  // (a SKILL.md, as the skill-builder skill hands it over). The page passes it
  // when the user may keep skills of their own.
  onSaveAsSkill = null,
  // The chat's link policy (`useAnswerLinkPolicy`): links in the answer that no
  // source of the chat backs ask first, become text, or stay. Applied to answers
  // only, never to what the user wrote.
  linkPolicy = null,
  // `(message) => void`: offer "Use in app…" on a finished answer, which opens
  // a new chat of another app with the answer attached as a file. Pages with a
  // router and a stored chat (or a share) pass it.
  onUseAnswerInApp = null
}) {
  // The values "Send masked" kept in this tab go back into the answer on
  // screen, and into what the person copies or inserts into their document
  // (#4434 Q5). Whatever goes to a server keeps the placeholders and takes
  // `givenMessage`: feedback, read aloud, Canvas, "Use in app…".
  const maskScope = useBrowserMaskScope();
  const message = useMemo(
    () =>
      givenMessage?.role === 'assistant' && maskScope && typeof givenMessage.content === 'string'
        ? { ...givenMessage, content: restoreForChat(givenMessage.content, maskScope) }
        : givenMessage,
    [givenMessage, maskScope]
  );
  const chatFiles = useChatFiles();
  const { t } = useTranslation();
  const auth = useOptionalAuth();
  // The admin test panel shows what to check below a failed model call.
  const showFailureDiagnostics = useChatDiagnostics();
  const featureFlags = useFeatureFlags();
  // Response feedback is off when either the platform flag or this app's
  // `features.feedback` says so. One check for every surface: ChatMessage is
  // what main chat, compare mode, canvas and the Office add-in all render.
  const feedbackEnabled = featureFlags.isBothEnabled(app, 'feedback', true);
  // The iAssistant patterns: answer toolbar, thumbs (or the app's stars).
  const feedbackStyle = resolveFeedbackStyle(app);
  // A touch screen has no hover to reveal the toolbar: it stays visible there.
  const coarsePointer = useMediaQuery('(hover: none)');
  const answerToolbar = useRovingToolbar();
  const copyOptionsRef = useRef(null);

  // Debug loading state changes
  // useEffect(() => {
  //   if (message.id && message.role === 'assistant') {
  //     console.log(`💬 Message ${message.id} loading state:`, message.loading);
  //   }
  // }, [message.loading, message.id, message.role]);

  const isUser = message.role === 'user';
  const isError = message.error === true;
  // A personal workflow the person mentioned shows by its name, not its id.
  const withMentionNames = usePersonalWorkflowNames(
    isUser && typeof message.content === 'string' ? message.content : null
  );
  // What the turn is doing (searches, files being written, "Waiting for the
  // model…"), without the rows still in their grace period (#3534).
  // A turn the user stopped (or that failed in transport) never delivers the
  // frames that end its rows, and a decided approval leaves its row behind:
  // settle both before the grace period is applied.
  const stoppedHere =
    !message.loading &&
    (message.cancelled === true ||
      message.error === true ||
      INTERRUPTED_FINISH_REASONS.has(message.finishReason));
  const approvalDecided = Boolean(message.toolApproval?.decision);
  const settledActivity = useMemo(
    () =>
      settleActivity(withStoredSkills(message.toolActivity, message.activeSkills), {
        interrupted: stoppedHere,
        decided: approvalDecided
      }),
    [message.toolActivity, message.activeSkills, stoppedHere, approvalDecided]
  );
  const toolActivity = useGracedActivity(settledActivity);
  // Its headline shows a spinner or a label, so the three-dot loader below
  // stands down: two loaders on one message are one too many.
  // While the plan of a planned agent runs, its card says what goes on: the
  // answer's own line is over unless one of its rows still works.
  const planWorks =
    Boolean(message.planRunId) && !(toolActivity?.items || []).some(item => isActiveItem(item));
  const activityLoading = Boolean(message.loading) && !planWorks;
  const activityLineBusy = planWorks || isActivityLineBusy(toolActivity, message.loading);

  // Everything the answer found and which of it the answer cites — shared by
  // the inline citation badges and the sources panel under the answer.
  const fallbackId = useId();
  const messageKey = message.id || fallbackId;
  const answerText = typeof message.content === 'string' ? message.content : '';
  // The answer as it came, with the placeholders: for what goes to a server.
  const sentAnswerText = typeof givenMessage.content === 'string' ? givenMessage.content : '';
  // Read aloud: offered on every finished message when a TTS model is set up
  // in Admin → Voice Input and this app has not opted out.
  const readAloud = useReadAloudAvailability(app);
  const readAloudPlayback = useReadAloudPlayback(messageKey);
  const citationView = useMemo(
    () => (!isUser && message.sources ? resolveCitations(answerText, message.sources) : null),
    [isUser, answerText, message.sources]
  );
  // A list of sources the model wrote at the end of a finished answer repeats
  // "Cited in this answer" right under it, so it is not shown (#3522). Every
  // entry of it is among the cited sources, since citations are resolved on
  // the whole text. Not while the answer streams (the cited list is not there
  // yet); the stored text, copy and export keep it.
  const trailingSourceList = useMemo(
    () =>
      !isUser && !message.loading && citationView?.cited.length
        ? findTrailingSourceList(answerText, citationView)
        : null,
    [isUser, message.loading, citationView, answerText]
  );
  // The footer at the answer's end (#3521): the cited list, then one row with
  // the entry to everything found and the chip saying what the answer is based
  // on (the kinds of source the server named, "About this answer" behind it).
  // Only once the answer is complete. An answer that cites nothing lists what
  // was read for it in the cited list's place.
  const finished = !message.loading;
  const hasCited = Boolean(citationView?.cited.length);
  const hasRead = Boolean(citationView?.read?.length);
  const hasList = hasCited || hasRead;
  const hasResults = hasAnswerResults(citationView);
  // The basis chip, and the amber chip for a project that could not be used.
  // Drawn from what the server sent: a message stored without `answerBasis` has
  // no chip, and nothing is derived from its other fields.
  const showAnswerBasis =
    !isUser &&
    !isError &&
    finished &&
    (basisEntries(message.answerBasis, message.workflowResult).length > 0 ||
      splitScope(message.knowledgeScope).unavailable.length > 0);
  const showSourcesBlock = !isUser && finished && (hasList || hasResults);
  const showFooterRow = !isUser && finished && (hasResults || showAnswerBasis);
  // `@container`: the basis chip drops its nouns when the row is narrow (the Office taskpane).
  // A size container adds no width to the bubble around it, so a one-word answer ("OK")
  // would squeeze the chip down to its icon; the intrinsic width stands in for the row's
  // content, and the bubble's max-width still caps it on a narrow pane.
  const footerRowBase =
    '@container [contain-intrinsic-inline-size:16rem] flex flex-wrap items-center gap-x-2 gap-y-1.5';
  const footerRowClass = hasList ? `${footerRowBase} mt-2` : footerRowBase;
  const citations = useMemo(
    () =>
      citationView?.cited.length
        ? {
            messageKey,
            numberOfUrl: citationView.numberOfUrl,
            numberOfMarker: citationView.numberOfMarker,
            byNumber: new Map(citationView.cited.map(source => [source.n, source]))
          }
        : null,
    [citationView, messageKey]
  );
  // The skill a finished answer drafts, for "Save as skill" — only read once
  // the answer is complete, and only where the button can be offered. An
  // answer that was cancelled or cut off may hold half a skill, so it offers
  // nothing.
  const interrupted =
    message.cancelled === true || INTERRUPTED_FINISH_REASONS.has(message.finishReason);
  // The model finished normally but wrote nothing — a reasoning model can end
  // its turn right after thinking. Without a notice the bubble is just blank.
  const nothingWritten =
    !answerText.trim() &&
    !message.images?.length &&
    !message.generatedFiles?.length &&
    !message.artifacts?.length;
  const emptyAnswer =
    !isUser &&
    !isError &&
    !message.loading &&
    !message.cancelled &&
    message.finishReason === 'stop' &&
    nothingWritten;
  // The answer hit the model's output limit. The server says whether the
  // thinking used it all up (`limitReachedIn`); an answer stored before it
  // did falls back to whether anything was written. A turn that produced a
  // file or an image has an answer, so it is never "no answer".
  const outputLimit =
    message.finishReason !== 'length'
      ? null
      : !nothingWritten
        ? 'cutOff'
        : message.limitReachedIn === 'reasoning'
          ? 'reasoning'
          : 'noAnswer';
  // Stopped at the time limit of an answer (`platform.runs.interactive.maxWallClockMinutes`):
  // the server names the limit with the cause, live (`run/ended.cause`) and stored alike.
  const timeLimitMinutes =
    !isUser && message.abortCause?.kind === 'time_limit' ? message.abortCause.limit?.value : null;
  // Retry needs a place that can resend: not a shared, read-only transcript.
  const canRetry = !readOnly && typeof onResend === 'function';
  // The model was busy or down and the server offers another one (#4516):
  // under the newest answer only, where sending again makes sense.
  const offeredModelId =
    !isUser &&
    isLatestAssistantMessage &&
    !readOnly &&
    typeof onResendWithModel === 'function' &&
    typeof message.failureDiagnostics?.failoverModel === 'string'
      ? message.failureDiagnostics.failoverModel
      : null;
  // "Continue" under the latest answer stopped at its time limit sends a normal
  // follow-up message through the chat's composer (#3777); a surface without a
  // composer, or a shared transcript, offers none.
  const canContinue =
    Number.isFinite(timeLimitMinutes) &&
    !readOnly &&
    isLatestAssistantMessage &&
    typeof mcpAppHost?.sendMessage === 'function';
  const handleContinue = () => {
    if (!canContinue || mcpAppHost.isProcessing === true) return;
    mcpAppHost.sendMessage(t('pages.appChat.timeLimitContinueMessage', 'Continue'));
  };
  const skillDraft = useMemo(
    () =>
      onSaveAsSkill && !isUser && !isError && !readOnly && !message.loading && !interrupted
        ? // Saved on the server: the stored text, with the browser's placeholders.
          findSkillDraft(typeof givenMessage.content === 'string' ? givenMessage.content : '')
        : null,
    [onSaveAsSkill, isUser, isError, readOnly, message.loading, interrupted, givenMessage.content]
  );
  const hasVariables = message.variables && Object.keys(message.variables).length > 0;
  const [isEditing, setIsEditing] = useState(false);

  // Helper function to get editable content (plain text without HTML badges)
  const getEditableContent = () => {
    if (message.rawContent !== undefined) return message.rawContent;
    return typeof message.content === 'string' ? message.content : message.content || '';
  };

  const [editedContent, setEditedContent] = useState(getEditableContent());
  // What read aloud speaks: the user's own words, or the answer without its
  // reasoning (thoughts live apart in message.thoughts).
  const speechText = (() => {
    const text = isUser ? getEditableContent() : sentAnswerText;
    return typeof text === 'string' && text.trim() ? text : '';
  })();
  const editTextareaRef = useRef(null);
  const [showActions, setShowActions] = useState(false);
  const [insertDropdownOpen, setInsertDropdownOpen] = useState(false);
  const insertDropdownRef = useRef(null);
  const [copied, setCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [showFeedbackForm, setShowFeedbackForm] = useState(false);
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackRating, setFeedbackRating] = useState(0); // 0-5 rating scale
  const [feedbackSubmitted, setFeedbackSubmitted] = useState(false);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  // Why the last submission failed, shown inline in the dialog (not alert()).
  const [feedbackError, setFeedbackError] = useState(null);
  const [activeFeedback, setActiveFeedback] = useState(0); // Track active rating (0-5)
  const [showThoughts, setShowThoughts] = useState(false);
  const thoughtsId = useId();
  const messageRef = useRef(null); // Ref to scope DOM queries to this specific message
  const [showCopyMenu, setShowCopyMenu] = useState(false);
  // The copy options are a disclosure: Escape closes them, back on the chevron.
  const closeCopyMenuOnEscape = event => {
    if (event.key === 'Escape' && showCopyMenu) {
      event.stopPropagation();
      setShowCopyMenu(false);
      copyOptionsRef.current?.focus();
    }
  };
  const copyMenuRef = useRef(null);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [showCaseFile, setShowCaseFile] = useState(false);
  // The server keeps a record only of answers of signed-in people.
  const canSaveCaseFile =
    featureFlags.isEnabled('caseFiles', false) &&
    !readOnly &&
    !message.loading &&
    Boolean(message.runId) &&
    Boolean(auth?.user?.id) &&
    auth.user.id !== 'anonymous';

  // Get custom renderer info from message metadata (set when message completes)
  // This survives re-renders and component unmounting/remounting
  const customRendererFromMessage = message.customResponseRenderer;
  const outputFormatFromMessage = message.outputFormat;

  // Close copy menu on outside click
  useEffect(() => {
    const handleClick = e => {
      if (copyMenuRef.current && !copyMenuRef.current.contains(e.target)) {
        setShowCopyMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  // Close insert dropdown on outside click
  useEffect(() => {
    const handleClick = e => {
      if (insertDropdownRef.current && !insertDropdownRef.current.contains(e.target)) {
        setInsertDropdownOpen(false);
      }
    };
    if (insertDropdownOpen) {
      document.addEventListener('mousedown', handleClick);
      return () => document.removeEventListener('mousedown', handleClick);
    }
  }, [insertDropdownOpen]);

  // Auto-grow the edit textarea and clamp at a soft max-height (60vh, capped at 480px).
  // Mirrors the autosize pattern used by ChatInput / ClarificationInput.
  useEffect(() => {
    if (!isEditing || !editTextareaRef.current) return;
    const el = editTextareaRef.current;
    el.style.height = 'auto';
    const viewportCap = typeof window !== 'undefined' ? window.innerHeight * 0.6 : 480;
    const maxHeight = Math.min(viewportCap, 480);
    const next = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [editedContent, isEditing]);

  // When entering edit mode, focus the textarea and place the cursor at the end.
  useEffect(() => {
    if (!isEditing || !editTextareaRef.current) return;
    const el = editTextareaRef.current;
    el.focus();
    const pos = el.value.length;
    try {
      el.setSelectionRange(pos, pos);
    } catch {
      // setSelectionRange can throw on some input types; ignore.
    }
  }, [isEditing]);

  const handleCopy = (format = 'text') => {
    // Use the original streamed content directly
    const raw = typeof message.content === 'string' ? message.content : message.content || '';

    let data;
    switch (format) {
      case 'html': {
        // Convert to HTML and clean up interactive elements (buttons, toolbars).
        // The HTML leaves the chat (a mail, a document), where nothing can ask
        // before a link opens: in an answer, a link no source of the chat backs
        // becomes its text and its address (`utils/answerLinks`).
        const links = isUser ? null : { mode: 'text', verified: linkPolicy?.verified };
        if (isMarkdown(raw)) data = markdownToHtml(raw, { links });
        else data = links ? applyAnswerLinkPolicy(sanitizeUntrustedHtml(raw), links) : raw;
        data = cleanHtmlForExport(data);
        break;
      }
      case 'markdown':
        // For markdown format, return the raw content if it's already markdown, otherwise convert
        data = isMarkdown(raw) ? raw : htmlToMarkdown(raw);
        break;
      default:
        // For text format, always return the original raw content
        data = raw;
    }

    const copyPromise =
      format === 'html' ? writeClipboardHtml(data, raw) : writeClipboardText(data);

    copyPromise
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
        setShowCopyMenu(false);
      })
      .catch(err => {
        console.error('Failed to copy content: ', err);
      });
  };

  const handleDownload = () => {
    // Open the export dialog for single message download
    setShowExportDialog(true);
  };

  const handleCopyLink = () => {
    // Get the current page URL (without query params)
    const currentUrl = new URL(window.location.href);
    const baseUrl = `${currentUrl.origin}${linkPath || currentUrl.pathname}`;

    // The message text: a user turn's content is exactly what was typed
    const messageContent = typeof message.content === 'string' ? message.content : '';

    // Create URLSearchParams to build the query string
    const params = new URLSearchParams();

    // Add prefill parameter with the message content
    params.set('prefill', messageContent);

    // Add send=true to auto-execute
    params.set('send', 'true');

    // Add variables if they exist
    const variables = message.meta?.variables || message.variables;
    if (variables && Object.keys(variables).length > 0) {
      Object.entries(variables).forEach(([key, value]) => {
        params.set(`var_${key}`, value);
      });
    }

    // Determine if we should include the model parameter
    // Model should be included if:
    // 1. There are more than one model available (after filtering)
    // 2. The selected model is not the default/preferred model
    if (app && models && models.length > 0 && modelId) {
      // Filter models the same way as ModelSelector.jsx
      let availableModels =
        app.allowedModels && app.allowedModels.length > 0
          ? models.filter(model => app.allowedModels.includes(model.id))
          : models;

      // Filter by tools requirement
      if (appHasToolBindings(app)) {
        availableModels = availableModels.filter(modelSupportsTools);
      }

      // Apply model settings filter if specified
      if (app.settings?.model?.filter) {
        const filter = app.settings.model.filter;
        availableModels = availableModels.filter(model => matchesModelFilter(model, filter));
      }

      // Check if there are multiple models available
      if (availableModels.length > 1) {
        // Determine the default model
        // Priority: app.preferredModel > model with default flag > first available model
        const defaultModelFromList = availableModels.find(m => m.default);
        const defaultModel =
          app.preferredModel ||
          (defaultModelFromList ? defaultModelFromList.id : availableModels[0]?.id);

        // Include model parameter only if selected model is not the default
        if (modelId !== defaultModel) {
          params.set('model', modelId);
        }
      }
    }

    // Construct the final URL
    const shareableLink = `${baseUrl}?${params.toString()}`;

    // Copy to clipboard
    writeClipboardText(shareableLink)
      .then(() => {
        setLinkCopied(true);
        setTimeout(() => setLinkCopied(false), 2000);
      })
      .catch(err => {
        console.error('Failed to copy link: ', err);
      });
  };

  const handleDelete = () => {
    if (onDelete) {
      onDelete(message.id);
    }
  };

  const handleEdit = () => {
    setIsEditing(true);
    setEditedContent(getEditableContent());
  };

  const handleResend = () => {
    if (onResend) {
      onResend(message.id);
    }
  };

  const handleSaveEdit = () => {
    const original = getEditableContent();
    const trimmed = editedContent.trim();

    // Empty edit: no-op (cancel out of edit mode without touching the conversation).
    if (trimmed === '') {
      setIsEditing(false);
      setEditedContent(original);
      return;
    }

    // Unchanged content: just close the editor; don't truncate or re-run.
    if (editedContent === original) {
      setIsEditing(false);
      return;
    }

    if (onEdit) {
      onEdit(message.id, editedContent);
    }
    setIsEditing(false);

    // Automatically resend the message after editing
    if (onResend && isUser) {
      // Use a slightly longer delay to ensure state updates are processed
      setTimeout(() => {
        // Directly pass the edited content to parent component for resending
        onResend(message.id, editedContent); // Pass the edited content as a second parameter
      }, 250); // Increased delay to ensure edit is processed first
    }
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditedContent(getEditableContent());
  };

  const handleEditKeyDown = e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      handleCancelEdit();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      handleSaveEdit();
    }
  };

  // Handle feedback submission
  const handleFeedbackSubmit = async e => {
    e.preventDefault();

    if (!feedbackRating || feedbackRating <= 0) return;

    setSubmittingFeedback(true);
    setFeedbackError(null);

    try {
      // Ensure we're using exactly the same message ID that was initially created
      // Use the messageId property if available, otherwise fall back to id
      const exactMessageId = message.messageId || message.id;

      console.log(`Submitting feedback with exact messageId: ${exactMessageId}`);

      await sendMessageFeedback({
        messageId: exactMessageId,
        appId,
        chatId,
        modelId,
        rating: feedbackRating, // Numeric rating (1-5)
        feedback: feedbackText,
        // The stored text: the values masked in the browser stay out of it.
        messageContent: givenMessage.content.substring(0, 300), // Send a snippet for context
        ...(message.runId ? { runId: message.runId } : {}) // Recorded as a human/event on the run
      });

      // Keep the feedback button activated only after successful submission
      setActiveFeedback(feedbackRating);

      setFeedbackSubmitted(true);
      setTimeout(() => {
        setShowFeedbackForm(false);
        // Reset after hiding the form
        setTimeout(() => {
          setFeedbackSubmitted(false);
          setFeedbackText('');
        }, 300);
      }, 1500);
    } catch (error) {
      console.error('Error submitting feedback:', error);
      setFeedbackError(
        t('error.feedbackSubmission', 'Error submitting feedback. Please try again.')
      );
    } finally {
      setSubmittingFeedback(false);
    }
  };

  // Handle star rating click
  const handleStarRatingClick = rating => {
    // Set the rating and show the feedback form
    setFeedbackRating(rating);
    setShowFeedbackForm(true);
  };

  // Reset feedback when modal is closed without submission
  const handleCloseModal = () => {
    // Only reset if feedback wasn't submitted: a discarded comment is gone.
    if (!feedbackSubmitted) {
      setFeedbackRating(0);
      setFeedbackText('');
    }
    setFeedbackError(null);
    setShowFeedbackForm(false);
  };

  // Render the message content based on the output format
  const renderContent = () => {
    // Ensure content is always a string for rendering
    let storedContent =
      typeof message.content === 'string' ? message.content : message.content || '';
    // Without a list of sources the model wrote at its end (see trailingSourceList).
    if (trailingSourceList) storedContent = answerText.slice(0, trailingSourceList.start).trimEnd();

    // A turn that was stopped or that failed is reconstructed here when the
    // chat is reopened from the store. The live paths write their notice into
    // the message content as it happens; a hydrated message carries only the
    // flag and, for a failure, the stored reason. Without this the bubble
    // renders empty — a stopped answer and a crashed one both look like the
    // model replied with nothing.
    // A stopped turn reopened from the store says who stopped it and from where.
    const causeText = message.abortCause
      ? abortCauseText(t, message.abortCause, {
          userId: auth?.user?.id,
          isAdmin: auth?.user?.isAdmin === true
        })
      : '';
    const cancelledNote = causeText
      ? ` [${t('message.generationCancelledBy', {
          cause: causeText,
          defaultValue: 'Generation cancelled: {{cause}}'
        })}]`
      : t('message.generationCancelled', ' [Generation cancelled]');
    let contentToRender = storedContent;
    if (message.fromServer && message.cancelled && !storedContent.includes(cancelledNote)) {
      contentToRender = `${storedContent}${cancelledNote}`;
    } else if (message.fromServer && isError && !storedContent) {
      contentToRender =
        message.errorCode === 'RUN_INTERRUPTED'
          ? t(
              'error.runInterrupted',
              'The server stopped while this answer was being written, and it could not be continued.'
            )
          : RESUME_END_CODES.has(message.errorCode)
            ? t(`error.runResume.${message.errorCode}`, message.errorMessage || '')
            : failureCauseMessage(t, { failureCause: message.failureDiagnostics?.messageKey }) ||
              message.errorMessage ||
              t('error.streamingError', 'An error occurred during streaming');
    }

    if (isEditing) {
      const trimmed = editedContent.trim();
      const sendDisabled = trimmed === '';
      const submitShortcut = submitShortcutLabel();
      return (
        <div className="chat-widget-message-edit w-full">
          <textarea
            ref={editTextareaRef}
            value={editedContent}
            onChange={e => setEditedContent(e.target.value)}
            onKeyDown={handleEditKeyDown}
            className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg shadow-xs focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 resize-none"
            style={{ minHeight: compact ? '80px' : '96px' }}
            aria-label={t('chatMessage.editMessage', 'Edit message')}
          />
          <div
            className={`mt-2 flex items-center ${compact ? 'justify-end' : 'justify-between'} gap-2 flex-wrap`}
          >
            {!compact && (
              <p className="text-xs text-gray-500">
                {t('chatMessage.editHint', '{{submit}} to send · Esc to cancel', {
                  submit: submitShortcut
                })}
              </p>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCancelEdit}
                className="px-3 py-1.5 text-sm font-medium bg-gray-100 text-gray-700 rounded-md hover:bg-gray-200 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                disabled={sendDisabled}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium bg-indigo-600 text-white rounded-md hover:bg-indigo-700 transition-colors disabled:bg-indigo-300 disabled:cursor-not-allowed"
              >
                <Icon name="send" size="sm" className="text-white" />
                <span>{t('common.send')}</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (message.loading) {
      // console.log('🔄 Rendering loading state for message:', contentToRender);

      // A known phase means SearchStatusIndicator is showing, and it brings
      // its own animation — see the fallback dots below.
      const hasSearchStatus = !isUser && !!message.searchStatus;

      // Check if we should use custom renderer (prioritize message metadata over app prop)
      const customRendererName = customRendererFromMessage || app?.customResponseRenderer;
      const effectiveOutputFormat = outputFormatFromMessage || outputFormat;

      // For JSON output with custom renderer, OR JSON with empty content, show a clean loading indicator
      // This prevents empty ```json``` code blocks from appearing before any content arrives
      if (!isUser && effectiveOutputFormat === 'json' && (customRendererName || !contentToRender)) {
        return (
          <div className="flex items-center space-x-2 text-gray-600 dark:text-gray-400">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600"></div>
            <span className="text-sm">
              {t('chatMessage.generatingResponse', 'Generating response...')}
            </span>
          </div>
        );
      }

      // For loading assistant messages with markdown or JSON, use StreamingMarkdown
      if (!isUser && (effectiveOutputFormat === 'markdown' || effectiveOutputFormat === 'json')) {
        const mdContent =
          effectiveOutputFormat === 'json'
            ? `\u0060\u0060\u0060json\n${contentToRender}\n\u0060\u0060\u0060`
            : contentToRender;
        return (
          <div className="flex flex-col">
            <StreamingMarkdown
              content={mdContent}
              citations={effectiveOutputFormat === 'json' ? null : citations}
              links={linkPolicy}
              streaming
            />
            {hasSearchStatus && <SearchStatusIndicator status={message.searchStatus} />}
            <SearchSummary summary={message.searchSummary} />
            {/* The generic three-dot pulse is the fallback indicator only.
                SearchStatusIndicator animates its own dots and names the phase
                it is in, and the activity headline has its own spinner, so
                showing either with these put two loaders on one message. The
                same goes for the line that says the page reconnects. */}
            {!hasSearchStatus && !activityLineBusy && !message.connection && (
              <div className="flex mt-2">
                <span className="inline-block w-2 h-2 bg-gray-500 rounded-full animate-pulse motion-reduce:animate-none"></span>
                <span
                  className="ml-1 inline-block w-2 h-2 bg-gray-500 rounded-full animate-pulse motion-reduce:animate-none"
                  style={{ animationDelay: '0.2s' }}
                ></span>
                <span
                  className="ml-1 inline-block w-2 h-2 bg-gray-500 rounded-full animate-pulse motion-reduce:animate-none"
                  style={{ animationDelay: '0.4s' }}
                ></span>
              </div>
            )}
          </div>
        );
      }
      // For user messages or non-markdown, render as plain text
      return (
        <div className="flex items-center">
          <span>{contentToRender}</span>
          <span className="ml-2 inline-block w-2 h-2 bg-gray-500 rounded-full animate-pulse motion-reduce:animate-none"></span>
          <span
            className="ml-1 inline-block w-2 h-2 bg-gray-500 rounded-full animate-pulse motion-reduce:animate-none"
            style={{ animationDelay: '0.2s' }}
          ></span>
          <span
            className="ml-1 inline-block w-2 h-2 bg-gray-500 rounded-full animate-pulse motion-reduce:animate-none"
            style={{ animationDelay: '0.4s' }}
          ></span>
        </div>
      );
    }

    if (isError) {
      return (
        <div className="flex items-center">
          <Icon name="exclamation-circle" className="mr-1.5 text-red-500 shrink-0" />
          <span className="break-all">{contentToRender}</span>
        </div>
      );
    }

    // Check effective format: message-level metadata overrides app-level prop
    const effectiveFormat = outputFormatFromMessage || outputFormat;
    if (!isUser && (effectiveFormat === 'markdown' || effectiveFormat === 'json')) {
      let mdContent = contentToRender;

      // Check if we should use custom renderer (prioritize message metadata over app prop)
      const customRendererName = customRendererFromMessage || app?.customResponseRenderer;
      const effectiveOutputFormat = effectiveFormat;

      // For JSON output with custom renderer, wait until message is complete
      if (effectiveOutputFormat === 'json' && customRendererName) {
        // While streaming, show a loading indicator instead of incomplete JSON
        if (message.loading) {
          return (
            <div className="flex items-center space-x-2 text-gray-600 dark:text-gray-400">
              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600"></div>
              <span className="text-sm">
                {t('chatMessage.generatingResponse', 'Generating response...')}
              </span>
            </div>
          );
        }

        // Message is complete, try to parse and render with custom renderer
        try {
          const parsedData =
            typeof message.content === 'string' ? JSON.parse(message.content) : message.content;

          return (
            <CustomResponseRenderer
              componentName={customRendererName}
              data={parsedData}
              rendererConfig={app?.rendererConfig}
            />
          );
        } catch (error) {
          console.error('Error parsing JSON for custom renderer:', error);
          // Fall through to default JSON rendering on parse error
        }
      }

      if (effectiveOutputFormat === 'json') {
        let jsonString = '';
        try {
          jsonString =
            typeof message.content === 'string'
              ? JSON.stringify(JSON.parse(message.content), null, 2)
              : JSON.stringify(message.content, null, 2);
        } catch {
          jsonString =
            typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
        }
        mdContent = `\u0060\u0060\u0060json\n${jsonString}\n\u0060\u0060\u0060`;
      }
      // The same place in the tree as while the answer streamed (a div, then this
      // component): the finished answer keeps its instance, so a link dialog the
      // person opened while iHub was still writing stays open, and a click made
      // in the moment the answer ends still finds its link.
      return (
        <div>
          <StreamingMarkdown
            content={mdContent}
            citations={effectiveOutputFormat === 'json' ? null : citations}
            links={isUser ? null : linkPolicy}
          />
        </div>
      );
    }

    // A user message is its text and nothing else (its files are `message.attachments`,
    // drawn above the bubble), shown as typed: the first line keeps its leading
    // indentation, trailing whitespace goes.
    const userText =
      isUser && typeof contentToRender === 'string'
        ? withMentionNames(contentToRender).trimEnd()
        : null;

    return (
      <div
        className="wrap-break-word whitespace-pre-wrap"
        style={{ boxSizing: 'content-box', display: 'inline-block' }}
      >
        {userText ?? contentToRender}
      </div>
    );
  };

  // Don't apply bubble styling when showing ClarificationCard (it has its own styling)
  const hasPendingClarification = message.clarification && !message.clarificationAnswered;
  // A turn that is still loading and has no text yet shows only a placeholder.
  const awaitingFirstWords =
    message.loading && !(typeof message.content === 'string' && message.content.trim());
  const showBubble = !hasPendingClarification;
  // A user turn's files are a block of their own above the bubble. A turn that is only
  // files has no text to put in a bubble, so the bubble is left out.
  const hasAttachments =
    isUser && Array.isArray(message.attachments) && message.attachments.length > 0;
  const attachmentsOnly =
    hasAttachments &&
    !isEditing &&
    !message.loading &&
    !hasVariables &&
    !(typeof message.content === 'string' && message.content.trim());
  // The host's answer actions, when it supplies more than the single insert.
  // Every entry is a distinct action with its own handler; the main button runs
  // the resolved default and the chevron opens the rest (issue #2446).
  const messageActions = Array.isArray(insertActions) && onInsertAction ? insertActions : [];
  const defaultMessageAction =
    messageActions.find(action => action.id === defaultInsertActionId) || messageActions[0] || null;
  const showInsertDropdown = messageActions.length > 1;
  const runMessageAction = action => {
    if (action) onInsertAction(action.id, message.content);
    else onInsert(message.content);
  };

  // iAssistant patterns: an answer's text gets the look's line height.
  // Not while the answer has no words yet: the placeholder is not an answer.
  const familyAnswer = !isUser && !isError && !hasPendingClarification && !awaitingFirstWords;
  // iAssistant patterns: the answer's toolbar (copy, thumbs, more).
  const showAnswerToolbar = !isUser;
  const toolbarPinned = isAnswerToolbarPinned({
    isUser,
    isLatestAssistantMessage,
    coarsePointer
  });
  const actionsVisible = toolbarPinned || showActions || readAloudPlayback.state !== 'idle';
  const showFeedback = feedbackEnabled && !readOnly && !isUser && !isError && !message.loading;

  // Thumbs: up records 5, down records 1 with the comment (FeedbackThumbs). Rejects
  // when the feedback could not be sent, so the thumbs show the error.
  const submitThumbs = async ({ rating, comment }) => {
    await sendMessageFeedback({
      messageId: message.messageId || message.id,
      appId,
      chatId,
      modelId,
      rating,
      feedback: comment,
      scale: 'thumbs',
      messageContent: sentAnswerText.substring(0, 300),
      ...(message.runId ? { runId: message.runId } : {})
    });
    setActiveFeedback(rating);
    rememberThumb(message.messageId || message.id, thumbOfRating(rating));
  };

  // The answer toolbar's "More actions" menu: what is not one of its buttons.
  const moreAnswerActions = showAnswerToolbar
    ? [
        {
          id: 'download',
          label: t('chatMessage.downloadMessage', 'Download message'),
          icon: 'download',
          onSelect: handleDownload
        },
        ...(onUseAnswerInApp && canUseAnswerInApp(message)
          ? [
              {
                id: 'use-in-app',
                label: t('chatMessage.useInApp', 'Use in app…'),
                icon: 'chat-bubble-left-right',
                onSelect: () => onUseAnswerInApp(givenMessage)
              }
            ]
          : []),
        ...(!isError && canvasEnabled && onOpenInCanvas
          ? [
              {
                id: 'canvas',
                label: t('chatMessage.openInCanvas', 'Open in Canvas'),
                icon: 'document-text',
                onSelect: () => onOpenInCanvas(givenMessage.content)
              }
            ]
          : []),
        ...(!isError && onInsert && insertAction?.variant !== 'primary'
          ? [
              {
                id: 'insert',
                label: t('canvas.insertIntoDocument', 'Insert into document'),
                icon: 'arrow-right',
                onSelect: () => onInsert(message.content)
              }
            ]
          : []),
        ...(canSaveCaseFile
          ? [
              {
                id: 'case-file',
                label: t('caseFile.action', 'Save for support…'),
                icon: 'document-text',
                onSelect: () => setShowCaseFile(true)
              }
            ]
          : []),
        ...(!readOnly
          ? [
              {
                id: 'delete',
                label: t('chatMessage.deleteMessage', 'Delete message'),
                icon: 'trash',
                danger: true,
                onSelect: handleDelete
              }
            ]
          : [])
      ]
    : [];

  return (
    <div
      ref={messageRef}
      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} chat-widget-message ${isUser ? 'user' : 'assistant'}`}
      onMouseEnter={() => setShowActions(true)}
      onMouseLeave={() => {
        // Focus inside (the thumbs-down comment, a menu) keeps the actions shown.
        if (!messageRef.current?.contains(document.activeElement)) setShowActions(false);
      }}
      onFocus={() => setShowActions(true)}
      onBlur={e => {
        // Only hide actions if focus is leaving the entire message container
        if (!e.currentTarget.contains(e.relatedTarget)) {
          setShowActions(false);
        }
      }}
    >
      {/* Who speaks, for screen readers: the bubbles differ only visually. The
          trailing space keeps the label apart from the text that follows. An
          error notice, the placeholder before the first words of an answer
          and a question the assistant waits on are not an answer, so they get
          no label. */}
      {(isUser || (!isError && !hasPendingClarification && !awaitingFirstWords)) && (
        <span className="sr-only" data-testid="message-sender-label">
          {isUser
            ? t('chatMessage.senderLabel.user', 'You said:')
            : t('chatMessage.senderLabel.assistant', 'AI-generated answer:')}{' '}
        </span>
      )}
      {hasAttachments && (
        <MessageAttachments
          attachments={message.attachments}
          onOpenFile={chatFiles?.openFile}
          fetchFileBlob={chatFiles?.fetchBlob}
          compact={compact}
        />
      )}
      <div
        className={`${
          showBubble
            ? `chat-widget-message-content whitespace-normal ${isError ? 'error' : ''}`
            : 'w-full'
        }${familyAnswer ? ' leading-prose' : ''}`}
        // Inline, not a utility class: the bubble's own `display` is unlayered CSS and would win
        style={attachmentsOnly ? { display: 'none' } : undefined}
      >
        {/* A turn the user spoke in voice mode: live turns carry `inputMode`,
            hydrated ones `metadata.inputMode`. */}
        {isUser && (message.inputMode === 'voice' || message.metadata?.inputMode === 'voice') && (
          <span
            className="mr-1.5 inline-flex align-text-bottom opacity-70"
            title={t('voiceMode.voiceMessage', 'Spoken message')}
          >
            <VoiceWaveIcon className="h-3.5 w-3.5" />
            {/* The colon and space: without them a screen reader (or a manual
                copy) runs the marker into the text, "Spoken messageWhat is". */}
            <span className="sr-only">{t('voiceMode.voiceMessage', 'Spoken message')}: </span>
          </span>
        )}
        {/* A message sent to work until done: it is the agent's goal. */}
        {isUser && message.goal && (
          <span
            data-testid="goal-message-marker"
            className="mb-1 flex flex-wrap items-center gap-1 text-xs font-medium opacity-80"
          >
            <Icon name="flag" size="xs" aria-hidden="true" />
            {t('agents.goal.marker', 'Goal')}
            {message.goal.doneWhen && (
              <span className="font-normal">
                {' · '}
                {t('agents.goal.doneWhenMarker', 'done when: {{condition}}', {
                  condition: message.goal.doneWhen
                })}
              </span>
            )}
          </span>
        )}
        {/* Unified workflow step progress indicator. A result alone is enough:
            a workflow interrupted before it reported a step still names itself
            and links its execution. */}
        {!isUser && (message.workflowSteps?.length > 0 || message.workflowResult) && (
          <WorkflowStepIndicator
            steps={message.workflowSteps}
            currentStep={message.workflowStep}
            result={message.workflowResult}
            loading={message.loading}
          />
        )}
        {/* The plan of a planned agent's run: one card, live and after a reload */}
        {!isUser && message.planRunId && (
          <PlanCard
            runId={message.planRunId}
            loading={message.loading}
            version={(message.workflowSteps || [])
              .map(step => `${step.nodeId || step.id}:${step.status}`)
              .concat(message.workflowCheckpoint ? ['waiting'] : [])
              .join('|')}
          />
        )}
        {/* Human-in-the-loop checkpoint for chat-launched workflows */}
        {!isUser && message.workflowCheckpoint?.checkpoint && (
          <ChatCheckpoint
            executionId={message.workflowCheckpoint.executionId}
            checkpoint={message.workflowCheckpoint.checkpoint}
          />
        )}
        {/* A question an MCP server asked in the middle of a tool call */}
        {!isUser && message.mcpElicitation?.interaction && (
          <McpElicitationCard
            key={message.mcpElicitation.interaction.id}
            interaction={message.mcpElicitation.interaction}
            runId={message.mcpElicitation.runId}
          />
        )}
        {/* Questions and approvals of the answer's sub-agents, each on its own card */}
        {!isUser && message.subAgentInteractions?.length > 0 && (
          <InteractionStack cards={message.subAgentInteractions} />
        )}
        {/* Show just the question for answered clarifications (at top of bubble) */}
        {!isUser && message.clarification && message.clarificationAnswered && (
          <div className="flex items-start gap-2">
            <Icon
              name="question-mark-circle"
              size="sm"
              className="text-indigo-500 dark:text-indigo-400 mt-0.5 shrink-0"
            />
            <p className="text-slate-800 dark:text-slate-200">{message.clarification.question}</p>
          </div>
        )}
        {/* A content guardrail's warning about the answer, or why it was withdrawn */}
        {!isUser && message.guardrailNotices?.length > 0 && (
          <GuardrailNotice notices={message.guardrailNotices} />
        )}
        {/* Thinking/thoughts toggle: kept above the answer so it stays put while the
            answer streams in below it, instead of being pushed down as content grows. */}
        {!isUser && message.thoughts && message.thoughts.length > 0 && (
          <div className="mb-2 text-xs text-gray-600 dark:text-gray-400">
            <button
              type="button"
              onClick={() => setShowThoughts(!showThoughts)}
              aria-expanded={showThoughts}
              aria-controls={thoughtsId}
              className="group inline-flex items-center gap-1.5 max-w-full py-1 -my-1 rounded-sm text-start hover:text-gray-900 dark:hover:text-gray-200 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <Icon
                name="light-bulb"
                size="sm"
                className="shrink-0 text-gray-500 dark:text-gray-400"
              />
              <span>{t('pages.appChat.thinkingProcess')}</span>
              <Icon
                name="chevron-down"
                size="sm"
                className={`shrink-0 transition-transform motion-reduce:transition-none ${showThoughts ? 'rotate-180' : ''}`}
              />
            </button>
            {showThoughts && (
              <ul id={thoughtsId} className="list-disc pl-4 mt-1 space-y-1">
                {splitThoughts(message.thoughts).map((th, idx) => (
                  /* Streamed reasoning is one merged block of text and carries its
                     own line breaks (numbered steps, blank lines); without this it
                     collapses into a single run-on paragraph. */
                  <li key={idx} className="whitespace-pre-wrap">
                    {typeof th === 'string'
                      ? th
                      : t(`thoughts.${th.name}`, {
                          defaultValue: th.content || JSON.stringify(th)
                        })}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {/* Searches, sources and other tool calls behind the answer. Above it,
            like the thoughts, so it stays put while the answer streams. */}
        {/* With the activity: the messages the person sent while the answer was
            written, each a row at the step where it was read, live and reopened. */}
        {/* An answer a follow-up started says so above it. */}
        {!isUser && message.wake && (
          <WakeLine wake={message.wake} live={Boolean(message.loading)} />
        )}
        {!isUser && (toolActivity || message.appliedMessages?.length > 0) && (
          <ToolActivity
            activity={toolActivity}
            loading={activityLoading}
            applied={message.appliedMessages}
          />
        )}
        {/* Interactive MCP App views the answer's tool calls rendered. */}
        {!isUser && message.mcpApps?.length > 0 && (
          <McpAppViews
            views={message.mcpApps}
            appId={appId}
            chatId={chatId}
            readOnly={readOnly}
            host={mcpAppHost}
          />
        )}
        {/* MCP servers with per-user sign-in the answer's tools could not use yet. */}
        {!isUser && message.scheduledTaskProposals?.length > 0 && (
          <ScheduledTaskProposalCards
            proposals={message.scheduledTaskProposals}
            chatId={chatId}
            readOnly={readOnly}
          />
        )}
        {!isUser && message.integrationAuthRequired?.length > 0 && (
          <ConnectCards prompts={message.integrationAuthRequired} readOnly={readOnly} />
        )}
        {renderContent()}
        {offeredModelId && (
          <FailoverOffer
            requestedModelId={message.modelId || message.model || null}
            offeredModelId={offeredModelId}
            models={models}
            onAccept={({ always = false } = {}) =>
              onResendWithModel(message.id, offeredModelId, {
                failoverFrom: message.modelId || message.model || null,
                failoverAlways: always
              })
            }
            // "Try again" asks the model that failed again, whatever the picker shows now.
            onRetry={
              canRetry
                ? () => {
                    const failed = message.modelId || message.model;
                    if (failed && onResendWithModel) onResendWithModel(message.id, failed);
                    else handleResend();
                  }
                : null
            }
          />
        )}
        {/* A failed model call in the admin test panel: status, host, what to check. */}
        {!isUser && showFailureDiagnostics && message.failureDiagnostics?.messageKey && (
          <ConnectionErrorDetails
            details={message.failureDiagnostics}
            className="mt-2"
            textClassName="text-sm text-gray-700 dark:text-gray-300"
          />
        )}
        {/* Files the answer's tools generated (a PDF from the pdf skill). */}
        {!isUser && message.generatedFiles?.length > 0 && (
          <GeneratedFiles files={message.generatedFiles} chatId={chatId} />
        )}
        {/* A drafted skill goes into the skill editor, filled in, to review and save. */}
        {skillDraft && (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => onSaveAsSkill(skillDraft)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 transition-colors"
              aria-label={t('chatMessage.saveAsSkillNamed', {
                defaultValue: 'Save as skill: {{name}}',
                name: skillDraft.name
              })}
            >
              <Icon name="sparkles" size="sm" />
              {t('chatMessage.saveAsSkill', 'Save as skill')}
            </button>
          </div>
        )}
        {isUser && hasVariables && <MessageVariables variables={message.variables} />}

        {/* Display generated images */}
        {message.images && message.images.length > 0 && (
          <div className="mt-3 space-y-2">
            {message.images.map((image, idx) => (
              <GeneratedImage key={image.id || idx} image={image} chatId={chatId} index={idx} />
            ))}
          </div>
        )}

        {/* Clarification UI - show card for pending clarifications */}
        {!isUser && message.clarification && !message.clarificationAnswered && (
          <ClarificationCard
            clarification={message.clarification}
            onSubmit={onClarificationSubmit}
            onSkip={onClarificationSkip}
          />
        )}

        {/* Tool approval (#2945): the call waits for the user's decision. */}
        {!isUser && message.toolApproval && !message.toolApproval.plan && (
          <ApprovalCard approval={message.toolApproval} onDecide={onToolApproval} editable />
        )}

        {/* An agent's plan waits: the person approves it, changes it or sends it back. */}
        {!isUser && message.toolApproval?.plan && (
          <PlanApprovalCard approval={message.toolApproval} onDecide={onToolApproval} />
        )}

        {/* What the finished turn searched for and found. Rendered here rather
            than inside the loading branch above so it survives the answer:
            while streaming it sits under the partial text, afterwards it sits
            with the other provenance. */}
        {!isUser && !message.loading && <SearchSummary summary={message.searchSummary} />}

        {/* Where the answer came from, at its end (#3521): the sources it
            cites, listed like footnotes; under them one row with the entry
            to everything it found ("N results", opening the sources panel)
            at the start and what the answer is based on (the chip "Project ·
            Web", opening "About this answer") at the end. How it searched stays above the answer
            (ToolActivity). Not while the answer streams, so nothing grows
            or jumps under the text — but the sources component stays
            mounted, because the inline badges open its panel from the text,
            and a panel open when the answer completes stays open. Workflow
            result attribution is handled by WorkflowStepIndicator above. */}
        {!isUser && (
          <div
            className={
              showSourcesBlock
                ? 'mt-3 border-t border-gray-200 pt-2 dark:border-gray-700'
                : undefined
            }
          >
            {showSourcesBlock && hasCited && (
              <CitedSources messageKey={messageKey} sources={citationView.cited} />
            )}
            {showSourcesBlock && hasRead && (
              <ReadSources messageKey={messageKey} sources={citationView.read} />
            )}
            <div className={showFooterRow ? footerRowClass : undefined}>
              {citationView && (
                <AnswerSources
                  messageKey={messageKey}
                  sources={message.sources}
                  citations={citationView}
                  onOpenInApp={onOpenSourceInApp}
                  entryHidden={!finished}
                />
              )}
              {showAnswerBasis && (
                <AnswerBasis
                  className="ms-auto"
                  answerBasis={message.answerBasis}
                  workflowResult={message.workflowResult}
                  knowledgeScope={message.knowledgeScope}
                  provenance={message.provenance}
                  images={message.images}
                  chatId={chatId}
                  models={models}
                  modelId={message.modelId}
                  routing={message.routing}
                  failover={message.failover}
                  newest={isLatestAssistantMessage}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Sent despite a content guardrail: which one, what it found, the reason. */}
      {isUser && message.guardrailOverrides?.length > 0 && (
        <GuardrailOverrideMark overrides={message.guardrailOverrides} />
      )}

      {/*
        Primary insert action (Office taskpane). Renders as a labelled brand-coloured
        button beneath the bubble — the dominant CTA for "add this response to my
        email / document" inside Outlook, where the action used to be a tiny icon
        lost amongst the copy/feedback chrome (see issue #1450). Always visible on
        the latest assistant message so it stays in view on small panes; older
        assistant turns fade their button with the rest of the action row.
      */}
      {!isUser &&
        !isError &&
        !message.loading &&
        (onInsert || defaultMessageAction) &&
        insertAction?.variant === 'primary' && (
          <div
            className={`mt-2 w-full transition-opacity duration-200 ${
              isLatestAssistantMessage || showActions ? 'opacity-100' : 'opacity-60'
            }`}
          >
            <div className="relative flex w-full" ref={insertDropdownRef}>
              {/* Main action button — square-right when the chevron is shown, fully rounded otherwise */}
              <button
                type="button"
                onClick={() => runMessageAction(defaultMessageAction)}
                className={`inline-flex flex-1 items-center justify-center gap-2 px-3 py-2 text-sm font-semibold bg-indigo-600 text-white shadow-xs hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:ring-offset-1 transition-colors ${showInsertDropdown ? 'rounded-l-md' : 'rounded-md'}`}
              >
                <Icon
                  name={defaultMessageAction?.icon || 'arrow-right'}
                  size="sm"
                  className="text-white"
                />
                <span>
                  {defaultMessageAction?.label ||
                    t(
                      insertAction.labelKey || 'office.insertIntoDocument',
                      insertAction.labelKey === 'office.insertIntoEmail'
                        ? 'Add to email'
                        : 'Add to document'
                    )}
                </span>
              </button>

              {/* Dropdown toggle — email hosts only (showInsertDropdown is false for Word/PowerPoint) */}
              {showInsertDropdown && (
                <>
                  <button
                    type="button"
                    onClick={() => setInsertDropdownOpen(prev => !prev)}
                    className="inline-flex items-center px-2 py-2 rounded-r-md text-sm font-semibold bg-indigo-700 text-white shadow-xs hover:bg-indigo-800 border-l border-indigo-500 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:ring-offset-1 transition-colors"
                    aria-haspopup="menu"
                    aria-expanded={insertDropdownOpen}
                    title={t('office.insertOptions', 'More options')}
                    aria-label={t('office.insertOptions', 'More options')}
                  >
                    <Icon
                      name={insertDropdownOpen ? 'chevronUp' : 'chevronDown'}
                      size="sm"
                      className="text-white"
                    />
                  </button>

                  {insertDropdownOpen && (
                    <div
                      role="menu"
                      className="absolute bottom-full mb-1 right-0 z-50 w-48 rounded-md bg-white dark:bg-gray-800 shadow-lg ring-1 ring-black/5 focus:outline-hidden"
                    >
                      <div className="py-1">
                        {messageActions.map(action => (
                          <button
                            key={action.id}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              runMessageAction(action);
                              setInsertDropdownOpen(false);
                            }}
                            className="flex w-full items-center gap-2 px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                          >
                            <Icon name={action.icon || 'arrow-right'} size="sm" />
                            <span className="flex-1 text-left">{action.label}</span>
                            {action.id === defaultMessageAction?.id && (
                              <Icon name="check" size="sm" className="text-indigo-600" />
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}

      {!isUser && message.connection && (
        <ConnectionNotice connection={message.connection} disabled={answerRunning} />
      )}
      {!isUser && message.resumedAfterRestart && (
        <div
          className="mb-1 flex items-start gap-1.5 text-xs text-fg-muted-strong"
          data-testid="answer-resumed"
        >
          <Icon
            name="refresh"
            size="sm"
            className="mt-0.5 shrink-0 text-fg-muted"
            aria-hidden="true"
          />
          <span>
            {/* Why it continued is the server's (`reason` of `run/resumed`). */}
            {message.resumedAfterRestart.reason === 'takeover'
              ? t('pages.appChat.resumedAfterTakeover', {
                  time: formatResumeTime(message.resumedAfterRestart.at),
                  defaultValue:
                    'Continued at {{time}} by another server process after the one writing this answer stopped responding.'
                })
              : t('pages.appChat.resumedAfterRestart', {
                  time: formatResumeTime(message.resumedAfterRestart.at),
                  defaultValue:
                    'Continued at {{time}} after the server restarted while this answer was being written.'
                })}
          </span>
        </div>
      )}
      {/* The answer stopped at a call whose outcome is unknown: the card the
          server words for it (a shared transcript has no run to ask). */}
      {!isUser && !readOnly && message.runId && hasNeeds(message) && (
        <NeedsAttentionCard
          runId={message.runId}
          takeFocus={isLatestAssistantMessage}
          revision={attentionRevision}
        />
      )}
      {Number.isFinite(timeLimitMinutes) && !message.loading && (
        <div
          className="mb-1 flex flex-wrap items-start gap-x-2 gap-y-1 text-xs text-fg-muted-strong"
          data-testid="answer-time-limit"
        >
          <span className="flex items-start gap-1.5">
            <Icon
              name="clock"
              size="sm"
              className="mt-0.5 shrink-0 text-fg-muted"
              aria-hidden="true"
            />
            <span>
              {t('pages.appChat.timeLimit', {
                count: timeLimitMinutes,
                defaultValue_one:
                  'Stopped: this answer reached the time limit of {{count}} minute. What it wrote so far is kept.',
                defaultValue_other:
                  'Stopped: this answer reached the time limit of {{count}} minutes. What it wrote so far is kept.'
              })}
            </span>
          </span>
          {canContinue && (
            <button
              type="button"
              onClick={handleContinue}
              disabled={mcpAppHost.isProcessing === true}
              className={
                'underline text-indigo-700 hover:text-indigo-900 disabled:opacity-50 disabled:no-underline dark:text-indigo-300' /* palette-ok: link primary-700/300 with 900 hover; no token matches */
              }
              data-testid="answer-time-limit-continue"
            >
              {t('pages.appChat.timeLimitContinue', 'Continue')}
            </button>
          )}
        </div>
      )}

      {/* Info about finish reason and retry options */}
      {!isUser && !isError && !message.loading && message.finishReason && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600 mb-1">
          {outputLimit && (
            <>
              <Icon
                name="exclamation-triangle"
                size="sm"
                className="shrink-0 text-amber-500"
                aria-hidden="true"
              />
              <span className="text-amber-800 dark:text-amber-300">
                {outputLimit === 'reasoning'
                  ? t(
                      'pages.appChat.outputLimit.reasoning',
                      'The model used its whole output limit for thinking and never got to the answer. Try again, or ask for something smaller, such as one change at a time.'
                    )
                  : outputLimit === 'noAnswer'
                    ? t(
                        'pages.appChat.outputLimit.noAnswer',
                        'The model reached its output limit before it wrote an answer. Try again, or ask for something smaller.'
                      )
                    : t(
                        'pages.appChat.outputLimit.cutOff',
                        'The answer is incomplete: the model reached its output limit. Ask it to continue, or for a shorter answer.'
                      )}
              </span>
              {outputLimit !== 'cutOff' && canRetry && (
                <button
                  type="button"
                  onClick={() => handleResend()}
                  className="underline text-amber-700 dark:text-amber-300"
                >
                  {t('common.retry', 'Retry')}
                </button>
              )}
            </>
          )}
          {emptyAnswer && (
            <>
              <Icon name="exclamation-circle" size="sm" className="text-amber-500" />
              <span>{t('pages.appChat.emptyAnswer', 'The model returned no answer.')}</span>
              <button onClick={() => handleResend()} className="underline text-amber-700">
                {t('common.retry', 'Retry')}
              </button>
            </>
          )}
          {/* A stop at the time limit is not a failure: the notice above says
              it neutrally and offers "Continue" instead of a red Retry. */}
          {/* A message a content guardrail refused would be refused again: no Retry. */}
          {(message.finishReason === 'connection_closed' || message.finishReason === 'error') &&
            !Number.isFinite(timeLimitMinutes) &&
            !offeredModelId &&
            !message.guardrailNotices?.some(notice => notice.kind === 'blocked') && (
              <>
                <Icon name="exclamation-circle" size="sm" className="text-red-500" />
                <button onClick={() => handleResend()} className="underline text-red-600">
                  {t('common.retry', 'Retry')}
                </button>
              </>
            )}
        </div>
      )}

      {/* Combined action icons and feedback buttons in a single row. A little
          further down under the answer's footer row, which starts at the same
          edge, so the two do not read as one toolbar. */}
      {showAnswerToolbar ? (
        <div className={`${showFooterRow ? 'mt-2' : 'mt-1'}`}>
          {/* iAssistant patterns: one Tab stop, ←/→ between the buttons. Always
              visible on the newest answer and on touch screens. */}
          <div
            role="toolbar"
            aria-label={t('chatMessage.toolbar.label', 'Answer actions')}
            ref={answerToolbar.ref}
            onKeyDown={answerToolbar.onKeyDown}
            onFocus={answerToolbar.onFocus}
            data-testid="answer-toolbar"
            data-pinned={toolbarPinned ? 'true' : undefined}
            className={`flex flex-wrap items-center gap-0.5 text-xs transition-opacity duration-200 ${
              actionsVisible ? 'opacity-100' : 'opacity-0 focus-within:opacity-100'
            }`}
          >
            <div className="relative inline-flex items-center" ref={copyMenuRef}>
              <button
                type="button"
                data-toolbar-item
                onClick={() => handleCopy('text')}
                className={TOOLBAR_BUTTON_CLASS}
                title={t('chatMessage.copyAnswer', 'Copy answer')}
                aria-label={t('chatMessage.copyAnswer', 'Copy answer')}
              >
                {copied ? <Icon name="check" size="sm" /> : <Icon name="copy" size="sm" />}
              </button>
              <button
                type="button"
                data-toolbar-item
                onClick={() => setShowCopyMenu(!showCopyMenu)}
                onKeyDown={closeCopyMenuOnEscape}
                ref={copyOptionsRef}
                className={COPY_OPTIONS_BUTTON_CLASS}
                title={t('chatMessage.copyOptions', 'More copy options')}
                aria-label={t('chatMessage.copyOptions', 'More copy options')}
                aria-expanded={showCopyMenu}
              >
                <Icon name="chevron-down" size="sm" />
              </button>
              {showCopyMenu && (
                <div className="absolute start-0 top-full z-50 mt-1 w-40 max-w-[calc(100vw-2rem)] rounded-card border border-line bg-surface-raised py-1 text-fg shadow-lg">
                  {['text', 'markdown', 'html'].map(format => (
                    <button
                      key={format}
                      type="button"
                      onClick={() => handleCopy(format)}
                      onKeyDown={closeCopyMenuOnEscape}
                      className="block w-full whitespace-nowrap px-3 py-1 text-start text-sm hover:bg-subtle"
                    >
                      {format === 'text'
                        ? t('canvas.export.copyText', 'as Text')
                        : format === 'markdown'
                          ? t('canvas.export.copyMarkdown', 'as Markdown')
                          : t('canvas.export.copyHTML', 'as HTML')}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {showFeedback && feedbackStyle === 'thumbs' && (
              <FeedbackThumbs
                onSubmit={submitThumbs}
                initial={recalledThumb(message.messageId || message.id)}
              />
            )}
            {showFeedback && feedbackStyle === 'stars' && (
              // Its stars are items of the toolbar: one Tab stop, arrows between them.
              <span data-toolbar-group className="inline-flex">
                <StarRating
                  rating={activeFeedback}
                  onRatingChange={handleStarRatingClick}
                  allowHalfStars
                  size="w-4 h-4"
                  showTooltip
                  className="mx-1 shrink-0"
                />
              </span>
            )}

            {readAloud.available && !message.loading && !isError && !isEditing && speechText && (
              <span data-toolbar-group className="inline-flex">
                <ReadAloudButton
                  messageId={messageKey}
                  text={speechText}
                  playback={readAloudPlayback}
                />
              </span>
            )}

            <ActionMenu
              label={t('chatMessage.moreActions', 'More actions')}
              items={moreAnswerActions}
              buttonClassName={TOOLBAR_BUTTON_CLASS}
              buttonProps={{ 'data-toolbar-item': true }}
              align="start"
              placement="top"
              testId="answer-more"
            />
          </div>
        </div>
      ) : (
        <div className={`${showFooterRow ? 'mt-2' : 'mt-1'} px-1`}>
          <div
            className={`flex items-center ${compact ? 'gap-1 flex-wrap' : 'gap-3'} text-xs transition-opacity duration-200 ${
              actionsVisible ? 'opacity-100' : 'opacity-0'
            } text-gray-500`}
          >
            {/* Standard actions first */}
            <div className="relative inline-flex items-center" ref={copyMenuRef}>
              <button
                onClick={() => handleCopy('text')}
                className="flex items-center gap-1 hover:text-gray-700 transition-colors duration-150"
                title={t('pages.appChat.copyToClipboard')}
                aria-label={t('pages.appChat.copyToClipboard')}
              >
                {copied ? <Icon name="check" size="sm" /> : <Icon name="copy" size="sm" />}
              </button>
              <button
                onClick={() => setShowCopyMenu(!showCopyMenu)}
                className="ml-1 hover:text-gray-700"
                title={t('canvas.export.copyOptions', 'Copy Options')}
                aria-label={t('canvas.export.copyOptions', 'Copy Options')}
                aria-expanded={showCopyMenu}
              >
                <Icon name="chevron-down" size="sm" />
              </button>
              {showCopyMenu && (
                /* User rows are right-aligned: the menu opens leftward (issue #2592). */
                <div
                  className={`absolute right-0 mt-1 w-40 max-w-[calc(100vw-2rem)] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-sm shadow-sm z-50 text-gray-700 dark:text-gray-200`}
                >
                  <button
                    onClick={() => handleCopy('text')}
                    className="block px-3 py-1 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 w-full text-left whitespace-nowrap"
                  >
                    {t('canvas.export.copyText', 'as Text')}
                  </button>
                  <button
                    onClick={() => handleCopy('markdown')}
                    className="block px-3 py-1 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 w-full text-left whitespace-nowrap"
                  >
                    {t('canvas.export.copyMarkdown', 'as Markdown')}
                  </button>
                  <button
                    onClick={() => handleCopy('html')}
                    className="block px-3 py-1 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 w-full text-left whitespace-nowrap"
                  >
                    {t('canvas.export.copyHTML', 'as HTML')}
                  </button>
                </div>
              )}
            </div>

            {/* Download button - opens export dialog */}
            <button
              onClick={handleDownload}
              className="flex items-center gap-1 hover:text-gray-700 transition-colors duration-150"
              title={t('chatMessage.downloadMessage', 'Download message')}
              aria-label={t('chatMessage.downloadMessage', 'Download message')}
            >
              <Icon name="download" size="sm" />
            </button>

            {readAloud.available && !message.loading && !isError && !isEditing && speechText && (
              <ReadAloudButton
                messageId={messageKey}
                text={speechText}
                playback={readAloudPlayback}
              />
            )}

            {isUser && editable && (
              <>
                {/* A transcription turn's audio is not kept: nothing to edit, resend or
                  link to (a link would send its name, not the recording). The text of a
                  workflow's form only repeats its answers: editing it changes nothing. */}
                {!message.transcription && !message.workflowStart && (
                  <button
                    onClick={handleEdit}
                    className="flex items-center gap-1 hover:text-gray-700 transition-colors duration-150"
                    title={t('chatMessage.editMessage', 'Edit message')}
                    aria-label={t('chatMessage.editMessage', 'Edit message')}
                  >
                    <Icon name="edit" size="sm" />
                  </button>
                )}

                {!message.transcription && (
                  <button
                    onClick={handleResend}
                    className="flex items-center gap-1 hover:text-gray-700 transition-colors duration-150"
                    title={t('chatMessage.resendMessage', 'Resend message')}
                    aria-label={t('chatMessage.resendMessage', 'Resend message')}
                  >
                    <Icon name="refresh" size="sm" />
                  </button>
                )}

                {/* A link restores the text of a turn; a turn that is only files has none */}
                {!message.transcription && !message.workflowStart && !attachmentsOnly && (
                  <button
                    onClick={handleCopyLink}
                    className="flex items-center gap-1 hover:text-blue-600 transition-colors duration-150"
                    title={t('chatMessage.copyLink', 'Copy link')}
                    aria-label={t('chatMessage.copyLink', 'Copy link')}
                  >
                    {linkCopied ? <Icon name="check" size="sm" /> : <Icon name="link" size="sm" />}
                  </button>
                )}

                {!message.workflowStart && (
                  <ScheduleThisAction
                    content={
                      typeof message.rawContent === 'string' ? message.rawContent : message.content
                    }
                    appId={appId}
                    enabledTools={scheduleEnabledTools}
                    integrationScopes={scheduleIntegrationScopes}
                    websearchEnabled={scheduleWebsearchEnabled}
                  />
                )}
              </>
            )}

            {isUser && !readOnly && onSaveAsPrompt && (
              <button
                onClick={() => onSaveAsPrompt(getEditableContent())}
                className="flex items-center gap-1 hover:text-indigo-600 transition-colors duration-150"
                title={t('chatMessage.saveAsPrompt', 'Save as prompt')}
                aria-label={t('chatMessage.saveAsPrompt', 'Save as prompt')}
              >
                <Icon name="document-plus" size="sm" />
              </button>
            )}

            {!readOnly && (
              <button
                onClick={handleDelete}
                className="flex items-center gap-1 hover:text-red-500 transition-colors duration-150"
                title={t('chatMessage.deleteMessage', 'Delete message')}
                aria-label={t('chatMessage.deleteMessage', 'Delete message')}
              >
                <Icon name="trash" size="sm" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Feedback form modal */}
      {feedbackEnabled && feedbackStyle === 'stars' && (
        <MessageFeedbackDialog
          isOpen={showFeedbackForm}
          rating={feedbackRating}
          onRatingChange={setFeedbackRating}
          comment={feedbackText}
          onCommentChange={text => {
            setFeedbackText(text);
            setFeedbackError(null);
          }}
          submitting={submittingFeedback}
          submitted={feedbackSubmitted}
          error={feedbackError}
          onSubmit={handleFeedbackSubmit}
          onClose={handleCloseModal}
        />
      )}

      {showCaseFile && (
        <CaseFileDialog runId={message.runId} onClose={() => setShowCaseFile(false)} />
      )}

      {/* Export Dialog for single message */}
      {showExportDialog && (
        <ExportDialog
          isOpen={showExportDialog}
          onClose={() => setShowExportDialog(false)}
          messages={[message]}
          settings={{}}
          verifiedLinks={linkPolicy?.verified || null}
          appId={appId}
          chatId={chatId}
          isSingleMessage={true}
        />
      )}
    </div>
  );
}

export default ChatMessage;
