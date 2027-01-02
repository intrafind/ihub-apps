// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
  Suspense,
  lazy
} from 'react';
import { v4 as uuidv4 } from 'uuid';
import {
  getOrCreateChatId,
  mintChatId,
  readChatId,
  resetChatId,
  clearConversationId
} from '../../../utils/chatId';
import { BrowserMaskScopeContext } from '../../chat/utils/browserMasks';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  deleteChat,
  downloadChatArtifactsZip,
  fetchAppDetails,
  fetchChat,
  fetchChatArtifact,
  fetchChatArtifactPdf,
  fetchChatArtifacts,
  fetchChatFileBlob,
  fetchChatFilePdf,
  fetchChatFileText,
  fetchChatFiles,
  deleteChatFile,
  keepChat,
  reviseChatArtifact,
  fetchUserWorkflow,
  fetchWorkflow
} from '../../../api';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { buildPath } from '../../../utils/runtimeBasePath';
import { debugLog } from '../../../utils/debugLog';
import {
  imagesNeedVision,
  payloadFieldsOf,
  toApiFileField
} from '../../chat/messageAttachments/attachmentPayload';
import { attachmentIdsOf } from '../../chat/messageAttachments/attachmentViews';
import Icon from '../../../shared/components/Icon';
import ShareDialog from '../../chat/components/ShareDialog';
import ArtifactShareDialog from '../../chat/components/ArtifactShareDialog';
import ArtifactViewerHost from '../../chat/components/ArtifactViewerHost';
import ComposerDock from '../../workspace/components/ComposerDock';
import WorkspaceLayout from '../../workspace/components/WorkspaceLayout';
import { composeQuotedMessage } from '../../workspace/utils/quote';
import AiFirstTurnNotice from '../../chat/components/AiFirstTurnNotice';
import AgentPausedNotice from '../../agents/components/AgentPausedNotice';
import AiAcknowledgementNote from '../../chat/components/AiAcknowledgementNote';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import lazyWithRetry from '../../../utils/lazyWithRetry';
import useIFinderChatAttach from '../../chat/ifinder/useIFinderChatAttach';

// Import our custom hooks and components
import useIntegrationDocumentAttachment from '../hooks/useIntegrationDocumentAttachment';
import {
  DOCUMENT_ID_PARAM,
  DOCUMENT_INTEGRATION_PARAM,
  DOCUMENT_SCOPE_PARAM,
  isChatReadyForDocument,
  readPendingDocument
} from '../utils/pendingDocument';
import useAppChat from '../../chat/hooks/useAppChat';
import useVoiceCommands from '../../voice/hooks/useVoiceCommands';
import useVoiceMode from '../../voice/hooks/useVoiceMode';
import useVoiceModeAvailability from '../../voice/hooks/useVoiceModeAvailability';
import VoiceModeDock from '../../voice/components/VoiceModeDock';
import useAppSettings from '../../../shared/hooks/useAppSettings';
import useFileUploadHandler from '../../../shared/hooks/useFileUploadHandler';
import useChatFilePreUpload from '../../chat/hooks/useChatFilePreUpload';
import ChatFilesContext from '../../chat/contexts/ChatFilesContext';
import { attachStoredFileToMail, mailAttachState } from '../../chat/utils/attachToMail';
import { consumePendingChatStart } from '../../chat/startChatHandoff';
import useSourceFileAttachment from '../hooks/useSourceFileAttachment';
import useArtifactReuse from '../../chat/hooks/useArtifactReuse';
import useMagicPrompt from '../../../shared/hooks/useMagicPrompt';
import { useConnectResume } from '../../integrations/connect/useConnectResume';
import useNextcloudEmbedAttachments from '../../nextcloud-embed/hooks/useNextcloudEmbedAttachments';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import useMediaQuery from '../../../shared/hooks/useMediaQuery';
import useChats, {
  invalidateChatsCache,
  useChatPersistence,
  useChatPersistenceResolving
} from '../../../shared/hooks/useChats';
import { modelSupportsTools } from '../../../../../shared/modelCapabilities.js';
import { ensureTokenizer, estimateTokensSync } from '../../../shared/utils/tokenEstimatorClient.js';
import { holdStartFocus } from '../../../shared/utils/focusPolicy';
import ChatInput from '../../chat/components/ChatInput';
import PendingWorkStrip from '../../chat/components/PendingWorkStrip';
import FollowUpStrip from '../../chat/components/FollowUpStrip';
import useChatFollowUps from '../../chat/hooks/useChatFollowUps';
import BackgroundSubAgentStrip from '../../chat/components/BackgroundSubAgentStrip';
import ComposerWorkStrip from '../../chat/components/ComposerWorkStrip';
import useChatBackgroundSubAgents from '../../chat/hooks/useChatBackgroundSubAgents';
import { SubAgentWaitingChip } from '../../chat/components/InteractionStack';
import DroppedMessageNotices from '../../chat/components/DroppedMessageNotices';
import { notSentText } from '../../chat/hooks/useRunSteering';
import { composerWhileRunning, withCopiedText } from '../../chat/composerWhileRunning';
import { useToasts } from '../../../shared/components/ToastHost';
import FloatingComposer from '../../chat/components/FloatingComposer';
import ChatMessageList from '../../chat/components/ChatMessageList';
import useFollowStartedRun from '../../chat/hooks/useFollowStartedRun';
import useFollowBackgroundReport from '../../chat/hooks/useFollowBackgroundReport';
import CompareModeView from '../../chat/components/CompareModeView';
import StarterPromptsView from '../../chat/components/StarterPromptsView';
import GreetingView from '../../chat/components/GreetingView';
import NoMessagesView from '../../chat/components/NoMessagesView';
import InputVariables from '../../chat/components/InputVariables';
import VariablesPanel from '../../chat/components/VariablesPanel';
import useVariablesPanel from '../../chat/hooks/useVariablesPanel';
import ChatStartForm from '../../chat/components/ChatStartForm';
import UsageGuideButton from '../../chat/components/UsageGuideButton';
import useUsageGuide from '../../chat/hooks/useUsageGuide';
import {
  isStartFormEnabled,
  startFormWorkflowIdOf,
  localizeVariables,
  renderStartFormPrompt,
  resolveVariableValues
} from '../../chat/utils/startForm';
import SharedAppHeader from '../components/SharedAppHeader';
import AgentChatLine from '../../agents/components/AgentChatLine';
import HandoffDialog from '../../agents/components/HandoffDialog';
import WaitingWorkflowNote from '../../workflows/components/WaitingWorkflowNote';
import { useStartFormWorkflow } from '../../workflows/hooks/useStartFormWorkflow';
import { chatStartOf, needsForm, resentFormOf } from '../../workflows/utils/workflowChatStart';
import GoalComposerControl from '../../agents/components/GoalComposerControl';
import { GOAL_RUNS_FEATURE } from '../../../../../shared/goalRuns.js';
import { storedChatPath } from '../../agents/utils/chatPath.js';
import PersonalAppNotice from '../components/PersonalAppNotice';
import AIDisclaimerBanner from '../../chat/components/AIDisclaimerBanner';
import { recordAppUsage } from '../../../utils/recentApps';
import { saveAppSettings, loadAppSettings } from '../../../utils/appSettings';
import {
  decodeAudioFileToBuffer,
  recordingToAudioAttachment
} from '../../upload/utils/fileProcessing';
import { transcribeAudioBuffer } from '../../../utils/transcribeAudioBuffer';
import { getTranscriptionErrorMessage } from '../../../utils/transcriptionErrors';
import { startLiveTranscription } from '../../../utils/liveTranscription';
import { AudioBufferRecorder } from '../../../utils/audioRecorder';
import ScheduledRunBanner from '../../tasks/components/ScheduledRunBanner';
import ChatProjectChips from '../../projects/components/ChatProjectChips';
import {
  MAX_ATTACHED_PROJECTS,
  useChatAttachedProjects
} from '../../projects/hooks/useChatAttachedProjects';
import { ATTACH_PROJECT_QUERY_PARAM, PROJECT_QUERY_PARAM } from '../../projects/utils/projectView';
import { appAllowsUserProjects } from '../../../../../shared/appProjects.js';
import { isMicrophoneEnabled } from '../../../../../shared/voiceMode.js';
import useIntegrationScopes from '../../chat/hooks/useIntegrationScopes';
import { linkedRunId } from '../../chat/utils/runLink';
import { activeSubAgentCount } from '../../chat/subAgentState.js';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

// A workflow's form is its own chunk: most chats never show one.
const StartWorkflowModal = lazy(() => import('../../workflows/components/StartWorkflowModal'));
const WorkflowStartForm = lazy(() => import('../../workflows/components/WorkflowStartForm'));

/**
 * Initialize variables with default values from app configuration
 * @param {Object} app - The app configuration
 * @param {string} currentLanguage - The current language
 * @returns {Object} - Object with initialized variables
 */
const getInitializedVariables = (app, currentLanguage) => {
  const initialVars = {};

  if (app && app.variables && Array.isArray(app.variables)) {
    app.variables.forEach(variable => {
      // For select variables with predefined values, ensure we store the value, not the label
      if (variable.predefinedValues && variable.defaultValue) {
        // If defaultValue is an object with language keys
        if (typeof variable.defaultValue === 'object') {
          const localizedLabel = getLocalizedContent(variable.defaultValue, currentLanguage);
          // Find the matching value for the localized label
          const matchingOption = variable.predefinedValues.find(
            option => getLocalizedContent(option.label, currentLanguage) === localizedLabel
          );
          // Use the value from predefined values if found, otherwise use the localized label
          initialVars[variable.name] = matchingOption ? matchingOption.value : localizedLabel;
        } else {
          // If defaultValue is a direct string, use it as is
          initialVars[variable.name] = variable.defaultValue;
        }
      } else if (variable.type === 'select' && variable.options) {
        // For select variables, handle options with localization
        let matchingOption = null;
        // Try to find option that matches defaultValue
        if (variable.defaultValue) {
          matchingOption = variable.options.find(option => option.value === variable.defaultValue);
        }

        // Get localized label if available
        const localizedLabel =
          typeof variable.label === 'object'
            ? getLocalizedContent(variable.label, currentLanguage)
            : variable.label || variable.name;

        // Use the value from predefined values if found, otherwise use the localized label
        initialVars[variable.name] = matchingOption ? matchingOption.value : localizedLabel;
      } else {
        // For other variables, use standard localization
        const localizedDefaultValue =
          typeof variable.defaultValue === 'object'
            ? getLocalizedContent(variable.defaultValue, currentLanguage)
            : variable.defaultValue || '';
        initialVars[variable.name] = localizedDefaultValue;
      }
    });
  }

  return initialVars;
};

/** Starter prompts, else the greeting, else the empty-chat note. */
const startupView = (app, welcomeMessage, handleStarterPromptClick, onOpenUsageGuide) => {
  const starterPrompts = app?.starterPrompts || [];
  if (starterPrompts.length > 0) {
    return (
      <StarterPromptsView
        starterPrompts={starterPrompts}
        onSelectPrompt={handleStarterPromptClick}
        onOpenUsageGuide={onOpenUsageGuide}
      />
    );
  }
  if (welcomeMessage) return <GreetingView welcomeMessage={welcomeMessage} />;
  return <NoMessagesView />;
};

const renderStartupState = (
  app,
  welcomeMessage,
  handleStarterPromptClick,
  hydrating,
  modeResolving,
  t,
  onOpenUsageGuide = undefined
) => {
  // The app details can arrive before the platform config and the auth status
  // do, and until both have, nothing here knows which chat `/apps/:appId`
  // opens — a new one, or the one this tab remembers. Painting the greeting on
  // that guess and correcting it a frame later is a visible flicker, so this
  // window renders nothing at all.
  if (modeResolving) return null;

  // A chat starts with an empty `messages` whether it is brand new or holds a
  // hundred turns — the difference only arrives with
  // `GET /api/chats/:id`. Greeting the user as if this were a new chat and then
  // swapping in the history a moment later is the flash this guard prevents.
  if (hydrating) {
    return <LoadingSpinner message={t('pages.appChat.loadingChat', 'Loading chat...')} />;
  }

  // The AI notice (Art. 50(1)) sits with the startup view in every layout. It
  // is UI only: not a message, so it ends with the first one.
  return (
    <>
      {startupView(app, welcomeMessage, handleStarterPromptClick, onOpenUsageGuide)}
      <AiFirstTurnNotice app={app} />
    </>
  );
};

// The query string an embedded chat reads: none. Module-level, so its identity
// is stable across renders like the router's own.
const NO_SEARCH_PARAMS = new URLSearchParams();

/** Whether a message is half of a transcription turn (its audio is not kept). */
const isTranscriptionTurn = (messages, messageId) =>
  messages.some(message => message.id === messageId && message.transcription);

/** A message can go out with text, attachments, or — where the app allows it — neither. */
const hasSomethingToSend = (content, files, app) =>
  Boolean(content) || files.length > 0 || app?.allowEmptyContent === true;

/** A message's images, audio and documents (each one or a list) as one list. */
const attachmentsOf = ({ imageData, audioData, fileData }) =>
  [imageData, audioData, fileData].flatMap(data => (data ? [data].flat() : []));

/**
 * Whether a resend of `messageId` would have something to send: checked
 * before the exchange is taken off the screen. A reopened chat keeps only
 * references to a question's files, so a question that was files alone has
 * nothing to send again and stays where it is.
 */
const canResend = (messages, messageId, app) => {
  const index = messages.findIndex(message => message.id === messageId);
  if (index < 0) return false;
  const target = messages[index];
  const question =
    target.role === 'assistant'
      ? messages
          .slice(0, index)
          .reverse()
          .find(message => message.role === 'user')
      : target;
  if (!question) return false;
  return hasSomethingToSend(question.rawContent || question.content, attachmentsOf(question), app);
};

/** The first non-empty text, trimmed ('' when there is none). */
const firstText = (...texts) => (texts.find(Boolean) || '').trim();

/** Stop a recorder and turn its recording into an audio attachment (null: nothing recorded). */
const recordedAttachment = async (recorder, fileName) => {
  const { audioBuffer } = await recorder.stop();
  return audioBuffer ? recordingToAudioAttachment(audioBuffer, fileName) : null;
};

/** The selection with one more attachment: a single one stays an object. */
const withAttachment = (held, attachment) => {
  const others = held ? [held].flat() : [];
  return others.length > 0 ? [...others, attachment] : attachment;
};

/** The name a file's transcription turn is shown under. */
const audioFileLabel = (file, fallback) =>
  (file.extractedFromVideo && file.originalVideoName) || file.fileName || fallback;

/** Release the microphone of a recording that is thrown away. */
const cancelRecording = recording => {
  if (recording?.kind === 'transcribe') recording.session.cancel();
  else if (recording?.kind === 'attach') recording.recorder.cancel();
};

/** How long after a first answer the chat list is fetched again for a generated title. */
const TITLE_REFRESH_DELAY_MS = 6000;

// Longest audio sent to a transcription model (the server holds up to ~70
// minutes for a batch model and caps a session at 70 minutes).
const MAX_TRANSCRIPTION_SECONDS = 3600;
// Longest recording attached to a chat model that takes audio: it goes in the
// chat request as 16 kHz WAV (~1.9 MB a minute), within the request size limit.
const MAX_ATTACHED_RECORDING_SECONDS = 900;

/** How often the first read of a chat for `maySteer` is tried, and the step of its back-off. */
const STEERING_READ_TRIES = 3;
const STEERING_READ_RETRY_MS = 2000;

// Loaded on first use: "Save as prompt" is one click among many, and the
// editor brings the apps list and the icon picker with it.
const PromptEditorModal = lazyWithRetry(() => import('../../prompts/components/PromptEditorModal'));
// Loaded on first use too: "Save as skill" only shows under a drafted skill.
const SkillEditorModal = lazyWithRetry(() => import('../../skills/components/SkillEditorModal'));
// Loaded on first use too: the usage guide opens in it only from a start form
// or compare mode.
const UsageGuideDialog = lazyWithRetry(() => import('../../chat/components/UsageGuideDialog'));
// "Attach from iFinder": the iFinder browser, loaded the first time it opens.
const IFinderChatAttachDialog = lazyWithRetry(
  () => import('../../chat/ifinder/IFinderChatAttachDialog')
);

/**
 * The chat page of an app.
 *
 * @param {Object} props
 * @param {Object|null} [props.preloadedApp] - App config already fetched by the caller
 * @param {boolean} [props.embedded=false] - Rendered inside another page instead of on
 *   the app's own route — the admin app editor's test panel (issue #2510). The app id
 *   comes from `appId`, the host page's URL is neither read nor changed, nothing
 *   navigates away from the host (canvas and "open in app" open a new tab), and
 *   nothing this browser remembers about the app is read or written: chat id,
 *   settings, variables, recent apps, the iAssistant conversation. Every mount is a
 *   new chat that starts from the app's own defaults, as a new user would see it.
 * @param {boolean|(() => boolean)} [props.focusComposerOnStart=true] - Whether the message
 *   box takes the focus when the chat starts. A host page that keeps the focus elsewhere
 *   passes false; a host that decides by where the focus is at that moment passes a
 *   function, asked when the box would take it. After the first message the box behaves
 *   as always.
 * @param {string|null} [props.appId] - The app to show when `embedded`
 * @param {string|null} [props.testProjectId] - When `embedded`: the admin project this chat
 *   tests (Admin → Projects → Try in chat, #3309). Every turn names it, and the server runs
 *   it with that project as the only one in scope, as a temporary chat.
 * @param {string|null} [props.agentId] - The chat is a chat of this agent (feature
 *   `agents`, `AgentChatPage`): the agent is the app, and the chat keeps its address under
 *   `/agents/{agentId}/chats/…` instead of `/apps/…`.
 */
function AppChat({
  preloadedApp = null,
  embedded = false,
  focusComposerOnStart = true,
  appId: embeddedAppId = null,
  testProjectId: embeddedTestProjectId = null,
  agentId = null
}) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const currentLanguage = i18n.language;
  const routeParams = useParams();
  // Embedded, the route and the query string belong to the host page.
  // An agent chat has the agent as its app, under an address of its own.
  const agentRoute = !embedded && Boolean(agentId);
  const appId = embedded ? embeddedAppId : agentRoute ? agentId : routeParams.appId;
  // The address of a new chat of the app.
  const chatStartPath = agentRoute ? `/agents/${appId}/chats/new` : `/apps/${appId}`;
  const routeChatId = embedded ? undefined : routeParams.chatId;
  const navigate = useNavigate();
  // For reads that finish later: `navigate` changes with the location, and the
  // reads must not start again for that.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const [urlSearchParams] = useSearchParams();
  const searchParams = embedded ? NO_SEARCH_PARAMS : urlSearchParams;
  // Embedded: where this app's own page lives, for links that must not point
  // at the host page.
  const appPagePath = embedded ? buildPath(`/apps/${encodeURIComponent(appId)}`) : null;
  // Only a host page's embedded chat tests a project; the route never does.
  const testProjectId = embedded ? embeddedTestProjectId : null;
  // What a project test adds to every request; the same object while the project is.
  const projectTestParams = useMemo(
    () => (testProjectId ? { testProjectId } : {}),
    [testProjectId]
  );
  const openInNewTab = useCallback(path => {
    window.open(buildPath(path), '_blank', 'noopener,noreferrer');
  }, []);
  const featureFlags = useFeatureFlags();
  const prefillMessage = searchParams.get('prefill') || '';
  const pendingDocument = useMemo(() => readPendingDocument(searchParams), [searchParams]);
  const documentIds = pendingDocument?.documentIds ?? null;
  // A chat started from a project page (`?project=<id>`, #1036 spec 1 §6.3):
  // the project rides on the chat request as `projectId`.
  const projectParam = searchParams.get(PROJECT_QUERY_PARAM);
  // A chat started with projects attached (`?attachProject=<id>`, once per
  // project): the way someone who took a project from the catalog uses it,
  // and the projects ticked in the start page's chat input.
  const attachProjectParams = searchParams.getAll(ATTACH_PROJECT_QUERY_PARAM);
  const [app, setApp] = useState(preloadedApp);
  const agentPaused = Boolean(app?.agent?.paused);
  const [input, setInput] = useState(prefillMessage);
  // Work until done (feature `goalRuns`): the next message of an agent chat goes
  // as a goal. A task started from the agent's page may ask for it (`?goal=1`).
  const [goalActive, setGoalActive] = useState(() => searchParams.get('goal') === '1');
  const [goalDoneWhen, setGoalDoneWhen] = useState(() => searchParams.get('doneWhen') || '');
  // What the composer holds as of the last render, for a send that finishes later.
  const inputValueRef = useRef(input);
  inputValueRef.current = input;
  // Set by handleResendMessage once the resend content/variables/files have
  // been applied to state; the effect below fires the actual submit only
  // after React has committed that state, so handleSubmit's closure reads
  // the resent values instead of racing them (see handleResendMessage).
  const [pendingAutoSubmit, setPendingAutoSubmit] = useState(false);
  const [loading, setLoading] = useState(!preloadedApp);
  const [error, setError] = useState(null);
  const [showConfig, setShowConfig] = useState(false);
  const [variables, setVariables] = useState({});
  const [showParameters, setShowParameters] = useState(false);
  // The chat a message was last sent in. With a start form, it keeps the chat
  // a chat once the form is sent: regenerating or deleting the first exchange
  // empties the transcript, and the resend goes out through the composer.
  const [sentInChatId, setSentInChatId] = useState(null);
  // One share dialog for both: a short link to the app, and the stored
  // conversation itself as a read-only link. The latter is gated by the
  // server's answer (feature on, admin switch on, storage up) and needs a
  // durable chat.
  const [showShare, setShowShare] = useState(false);
  const [sharingArtifact, setSharingArtifact] = useState(null);
  // A file "Use in app…" handed to this chat (`startChatHandoff`'s `attachment`), waiting
  // to be copied into it (`useSourceFileAttachment`). `key` tells two hand-overs apart.
  const [pendingSourceAttachment, setPendingSourceAttachment] = useState(null);
  // The chat a handed-over file opened: it waits for the user's own message, so
  // the app's auto-start does not send one first (the pending state above is
  // cleared once the copy is made; this stays for the chat).
  const sourceStartedChatRef = useRef(null);
  const auth = useOptionalAuth();
  // A short link belongs to the signed-in user who creates it.
  const signedOut = auth ? auth.isAuthenticated !== true : false;
  // Whether the viewer may use agents (as `useAgentsAvailable`, from the auth state read here).
  const agentsAvailable =
    featureFlags.isEnabled('agents', false) && auth?.user?.permissions?.agents === true;
  const shareEnabled = featureFlags.isBothEnabled(app, 'shortLinks', true) && !signedOut;
  const { platformConfig } = usePlatformConfig();
  const chatSharingEnabled = platformConfig?.chats?.sharing?.enabled === true;
  const artifactsEnabled = platformConfig?.artifacts?.enabled !== false;
  const officePdf = platformConfig?.pdfPreview?.enabled === true;
  // The chat whose MCP App view saved a file in this visit (see mcpAppHost).
  const [viewFilesChatId, setViewFilesChatId] = useState(null);
  const artifactSharingEnabled =
    chatSharingEnabled && platformConfig?.chats?.sharing?.allowArtifacts !== false;
  // "Save as prompt" on a sent message: offered to a signed-in user when the
  // installation lets users keep prompts of their own (#2519).
  const userPromptsEnabled =
    platformConfig?.userPrompts?.enabled === true && auth?.isAuthenticated === true;
  // Skills are opt-in per app (`skillSettings.enabled`). In an app that
  // turned them on, personal skills (own or shared) are offered in the `/`
  // picker unless it opts out with `skillSettings.allowPersonal: false` —
  // also without global skills of its own.
  const appSkillsEnabled = app?.skillSettings?.enabled === true;
  const personalSkillsAvailable =
    appSkillsEnabled &&
    platformConfig?.userSkills?.enabled === true &&
    auth?.isAuthenticated === true &&
    app?.skillSettings?.allowPersonal !== false;
  const [promptDraft, setPromptDraft] = useState(null);
  const [promptSavedNotice, setPromptSavedNotice] = useState(false);
  const handleSaveAsPrompt = useMemo(
    () =>
      userPromptsEnabled ? text => setPromptDraft({ prompt: text, appId: app?.id || null }) : null,
    [userPromptsEnabled, app?.id]
  );
  // "Save as skill" on an answer that drafts a skill (e.g. from the
  // skill-builder skill): the skill editor opens filled in. Offered to a
  // signed-in user when the installation lets users keep skills (the server's
  // `userSkills.enabled` already includes the skills feature).
  const userSkillsEnabled =
    platformConfig?.userSkills?.enabled === true && auth?.isAuthenticated === true;
  const [skillDraft, setSkillDraft] = useState(null);
  const [savedSkillName, setSavedSkillName] = useState(null);
  const handleSaveAsSkill = useMemo(
    () => (userSkillsEnabled ? draft => setSkillDraft(draft) : null),
    [userSkillsEnabled]
  );
  useEffect(() => {
    if (!savedSkillName) return undefined;
    const timer = setTimeout(() => setSavedSkillName(null), 5000);
    return () => clearTimeout(timer);
  }, [savedSkillName]);

  // Compare mode state
  // Check both platform-wide feature flag AND app-level setting. A project test
  // has none: the compare panels send and resend with their own parameters, and
  // one that left out the project would answer from the app's other knowledge.
  const compareModeFeatureEnabled =
    !testProjectId &&
    featureFlags.isEnabled('compareMode', false) &&
    app?.features?.compareMode?.enabled !== false;
  const [compareModeActive, setCompareModeActive] = useState(false);
  // Whether anything — the start form or a message — has been sent to the
  // compare panels. Entering or leaving compare mode starts the panels afresh,
  // and with them the form and the composer's size.
  const [compareSent, setCompareSent] = useState(false);
  // The values "Send masked" keeps for a comparison (#4434 Q5): its own, shared
  // by the composer and both panels, never the regular chat's.
  const [compareMaskScope, setCompareMaskScope] = useState(() => `compare-${uuidv4()}`);
  const changeCompareMode = useCallback(active => {
    setCompareModeActive(active);
    setCompareSent(false);
    setCompareMaskScope(`compare-${uuidv4()}`);
  }, []);
  // Imperative handle exposed by CompareModeView for sendMessage / clearAll / cancelAll.
  const compareViewRef = useRef(null);
  // Each panel reports its processing state; compare mode is "processing" if any are active.
  const [panelProcessing, setPanelProcessing] = useState([false, false]);
  const compareIsProcessing = panelProcessing.some(Boolean);
  const handlePanelProcessingChange = useCallback((index, value) => {
    setPanelProcessing(prev => {
      if (prev[index] === value) return prev;
      const next = prev.slice();
      next[index] = value;
      return next;
    });
  }, []);

  // How the chat being opened was last answered — read from the stored chat
  // document on hydrate and handed to `useAppSettings` as its last layer, so
  // reopening a chat comes back with the websearch toggle, tools and style it
  // was using rather than the app's defaults. Null for a new chat, and reset
  // to null the moment the chat changes so one chat's setup never leaks into
  // the next.
  const [chatSettings, setChatSettings] = useState(null);
  // How the open chat came about (`origin` on the stored chat). A scheduled
  // run's chat shows the run header — task, time, status, approval.
  const [chatOrigin, setChatOrigin] = useState(null);
  // Where a chat handed over to an agent came from (the chat's `handoff`).
  const [chatHandoff, setChatHandoff] = useState(null);
  // The handoff dialog when open: `{ agentId, task }` from `@agent`, or `{}` from the menu.
  const [handoffStart, setHandoffStart] = useState(null);
  // A workflow's form filled in on the Workflows page or over this chat, until the
  // chat took it: `{ start: { text, workflowStart }, chatId, status }` with
  // status `ready`, `sending` or `held` (turned away; the person decides).
  const [pendingWorkflow, setPendingWorkflow] = useState(null);
  // The workflow form open over the chat: `{ workflow, inputs }`, with the answers
  // (`inputs`) when a start is edited.
  const [formWorkflow, setFormWorkflow] = useState(null);
  // The form of the message being sent again (`resentFormOf`), with the chat and
  // the text it belongs to: another message must not go out with its answers.
  const resentWorkflowRef = useRef(null);
  // The stored chat's title (`title` on the stored chat), as its document had it.
  const [hydratedChatTitle, setHydratedChatTitle] = useState(null);
  // The project the open chat runs in (`projectId` on the stored chat), or
  // the one this visit started it in; null for a chat outside any project.
  const [chatProjectId, setChatProjectId] = useState(null);
  // The projects attached to the chat besides its container (`attachedProjectIds`
  // on the stored chat): picked in the project bar, sent as `projects`.
  const [attachedProjectIds, setAttachedProjectIds] = useState([]);
  const containerProjectId = chatProjectId || (embedded ? null : projectParam) || null;

  // Shared app settings hook
  const {
    selectedModel,
    selectedStyle,
    selectedOutputFormat,
    sendChatHistory,
    ephemeral,
    thinkingEnabled,
    thinkingLevel,
    thinkingThoughts,
    enabledTools,
    websearchEnabled,
    subAgentsEnabled,
    imageAspectRatio,
    imageQuality,
    integrationScopes: selectedIntegrationScopes,
    integrationSearches,
    models,
    styles,
    setSelectedModel,
    setSelectedStyle,
    setSelectedOutputFormat,
    setSendChatHistory,
    setEphemeral,
    setThinkingEnabled,
    setThinkingLevel,
    setThinkingThoughts,
    setEnabledTools,
    setWebsearchEnabled,
    setSubAgentsEnabled,
    setImageAspectRatio,
    setImageQuality,
    setIntegrationScopes,
    setIntegrationSearches,
    modelsLoading,
    settingsInitializedFor,
    chatSettingsApplied
  } = useAppSettings(appId, app, { chatSettings, isolated: embedded, withTranscription: true });

  // Where the chat's integrations search and whom they ask (#3050): the "+"
  // menu and the inline picker change it, every turn sends it.
  const {
    integrations: integrationScopeOptions,
    scopes: integrationScopes,
    setScope: setIntegrationScope,
    loading: integrationScopesLoading
  } = useIntegrationScopes({
    app,
    modelId: selectedModel,
    language: currentLanguage,
    selected: selectedIntegrationScopes,
    onChange: setIntegrationScopes
  });

  // The search the chat's integrations search inside ("Attach this search" in
  // the iFinder browser), `{ ifinder: { name, query, searchProfile, filters } }`.
  // Every turn sends it once one was attached or removed here; before that a
  // turn leaves the chat's stored one as it is.
  const searchesTouchedRef = useRef(false);
  const attachIntegrationSearch = useCallback(
    (integrationId, search) => {
      searchesTouchedRef.current = true;
      setIntegrationSearches(current => ({ ...(current || {}), [integrationId]: search }));
    },
    [setIntegrationSearches]
  );
  const removeIntegrationSearch = useCallback(
    integrationId => {
      searchesTouchedRef.current = true;
      setIntegrationSearches(current => {
        const next = { ...(current || {}) };
        delete next[integrationId];
        return next;
      });
    },
    [setIntegrationSearches]
  );
  const attachIFinderSearch = useCallback(
    search => attachIntegrationSearch('ifinder', search),
    [attachIntegrationSearch]
  );
  // An integration with an attached search searches its profile only: the
  // composer shows that profile, fixed, until the search is removed.
  const composerScopeOptions = useMemo(
    () =>
      integrationScopeOptions.map(integration => {
        const profile = integrationSearches?.[integration.id]?.searchProfile;
        if (!profile) return integration;
        const scopes = integration.scopes?.some(scope => scope.id === profile)
          ? integration.scopes
          : [...(integration.scopes || []), { id: profile, name: profile }];
        return { ...integration, scopes, current: profile, fixed: true };
      }),
    [integrationScopeOptions, integrationSearches]
  );
  const attachedSearchChips = useMemo(
    () =>
      Object.entries(integrationSearches || {})
        .filter(([, search]) => search?.searchProfile)
        .map(([integrationId, search]) => ({
          integrationId,
          name: search.name || '',
          query: search.query || '',
          filterCount: Array.isArray(search.filters) ? search.filters.length : 0
        })),
    [integrationSearches]
  );

  // When tools feature is disabled platform-wide, hide tool UI entirely
  const toolsFeatureEnabled = featureFlags.isEnabled('tools', true);
  // The app may hand work to sub-agents: the person can switch them off for the chat (#4668).
  const subAgentsOffered =
    featureFlags.isEnabled('subAgents', false) &&
    (app?.delegation === 'normal' || app?.delegation === 'extensive');
  const effectiveEnabledTools = toolsFeatureEnabled ? enabledTools : null;

  // Apply settings and variables from URL parameters once app data is loaded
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

    if (Object.keys(newVars).length) {
      setVariables(v => ({ ...v, ...newVars }));
    }

    if (changed) {
      const newSearch = new URLSearchParams(searchParams);
      [
        'model',
        'style',
        'outfmt',
        'history',
        'prefill',
        'send',
        ...Object.keys(newVars).map(v => `var_${v}`)
      ].forEach(k => newSearch.delete(k));
      // Only the query changes; the router keeps its own path. Never pass
      // `window.location.pathname` here: it already holds the deployment's base
      // path, which the router adds again (`/ihub/ihub/apps/…`).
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

  // State for managing parameter changes on mobile
  const [tempVariables, setTempVariables] = useState({});

  // State for document token size warning
  const [fileTokenWarning, setFileTokenWarning] = useState(null);

  // Record recent usage of this app. An admin testing it is not using it.
  useEffect(() => {
    if (!embedded) recordAppUsage(appId);
  }, [appId, embedded]);

  // Custom hooks for complex functionality
  const fileUploadHandler = useFileUploadHandler();
  const magicPromptHandler = useMagicPrompt();

  // True while audio is being transcribed (uploaded audio or video, or a
  // stopped recording finishing). Turns Send into Stop.
  const [isTranscribing, setIsTranscribing] = useState(false);

  // Aborts an in-flight upload/video transcription (the Stop button).
  const transcribeAbortRef = useRef(null);

  // Auto-attach files selected in Nextcloud (no-op outside the Nextcloud embed).
  const currentModelObject = useMemo(
    () => models?.find(m => m.id === selectedModel) || null,
    [models, selectedModel]
  );
  useNextcloudEmbedAttachments(fileUploadHandler, app, currentModelObject);
  // A transcription model selected in the model selector: audio and video are
  // its only input, and the transcript is its answer.
  const transcriptionModel =
    currentModelObject?.modelType === 'transcription' ? currentModelObject : null;
  // Compare mode sends one message to two models: chat models only.
  const chatModels = useMemo(
    () => (models || []).filter(m => m.modelType !== 'transcription'),
    [models]
  );

  // Consume the start-page handoff: the already-processed file payload plus the
  // feature toggles the user picked in that page's actions menu (web search,
  // tools, image settings — issue #2322). The message text and
  // auto-send still arrive via the `prefill` / `send=true` query params.
  //
  // Gated on `app && !modelsLoading` on purpose: `useAppSettings` seeds those
  // same values from the app config on exactly that gate, and its effect is
  // registered before this one, so applying here reliably lands *after* the
  // seeding instead of being overwritten by it.
  const handoffAppliedRef = useRef(false);
  useEffect(() => {
    handoffAppliedRef.current = false;
  }, [appId]);
  useEffect(() => {
    // Embedded: a handoff waiting in this tab is meant for the app's own page.
    if (embedded || handoffAppliedRef.current || !app || modelsLoading) return;
    // Right after a navigation from another app's chat ("Use in app…") `app` is
    // still that app for a render, and the page is mounted afresh once this app
    // has loaded: a handoff taken now would be lost with it.
    if (String(app.id).toLowerCase() !== String(appId).toLowerCase()) return;
    const handoff = consumePendingChatStart(appId);
    handoffAppliedRef.current = true;
    if (!handoff) return;
    if (handoff.files) {
      fileUploadHandler.setSelectedFile(handoff.files);
    }
    if (handoff.workflow) {
      setPendingWorkflow({ start: handoff.workflow, chatId, status: 'ready' });
    }
    if (handoff.attachment?.source) {
      sourceStartedChatRef.current = chatId;
      setPendingSourceAttachment({ key: Date.now(), attachment: handoff.attachment });
    }
    const settings = handoff.settings;
    if (!settings) return;
    if (Array.isArray(settings.enabledTools)) setEnabledTools(settings.enabledTools);
    if (typeof settings.websearchEnabled === 'boolean')
      setWebsearchEnabled(settings.websearchEnabled);
    if (settings.imageAspectRatio) setImageAspectRatio(settings.imageAspectRatio);
    if (settings.imageQuality) setImageQuality(settings.imageQuality);
  }, [app, appId, modelsLoading, embedded]); // eslint-disable-line @eslint-react/exhaustive-deps

  // Check document token size against model context window and warn user if needed
  useEffect(() => {
    if (!fileUploadHandler.selectedFile) {
      setFileTokenWarning(null);
      return;
    }

    const currentModel = models?.find(m => m.id === selectedModel);
    // A file over the model's limit is sent in part, when the model can read the
    // rest (RequestBuilder on the server). Otherwise the whole file goes out.
    const fileLimit =
      currentModel?.maxFileTokens &&
      modelSupportsTools(currentModel) &&
      !ephemeral &&
      !app?.prompt &&
      !app?.outputSchema
        ? currentModel.maxFileTokens
        : null;
    if (!currentModel?.contextWindow && !fileLimit) {
      setFileTokenWarning(null);
      return;
    }

    // Collect all document files (single or multiple)
    const files = Array.isArray(fileUploadHandler.selectedFile)
      ? fileUploadHandler.selectedFile
      : [fileUploadHandler.selectedFile];

    const documentFiles = files.filter(f => f.type === 'document' && f.content);
    if (documentFiles.length === 0) {
      setFileTokenWarning(null);
      return;
    }

    // Estimate token count per file using the shared tokenizer (gpt-tokenizer),
    // loaded lazily so it stays out of the eager bundle. This is a
    // cross-provider approximation; the provider-reported count after the turn
    // is authoritative.
    let cancelled = false;
    ensureTokenizer().then(() => {
      if (cancelled) return;
      const all = documentFiles.map((f, index) => ({
        fileName:
          f.fileName ||
          f.name ||
          t('common.untitledFile', 'Document {{index}}', { index: index + 1 }),
        estimatedTokens: estimateTokensSync(f.content || '')
      }));
      const sentInPart = fileLimit ? all.filter(f => f.estimatedTokens > fileLimit) : [];
      const perFile = all.filter(f => !sentInPart.includes(f));
      const totalEstimatedTokens = perFile.reduce((sum, f) => sum + f.estimatedTokens, 0);

      // Warn when document content alone would exceed 80% of the model's context
      // window. The estimate is the combined total across ALL attached documents.
      if (currentModel.contextWindow && totalEstimatedTokens > currentModel.contextWindow * 0.8) {
        setFileTokenWarning({
          estimatedTokens: totalEstimatedTokens,
          contextWindow: currentModel.contextWindow,
          files: perFile,
          sentInPart
        });
      } else if (sentInPart.length > 0) {
        setFileTokenWarning({ sentInPart });
      } else {
        setFileTokenWarning(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [fileUploadHandler.selectedFile, selectedModel, models, app, ephemeral, t]);

  const inputRef = useRef(null);
  const ackSubmitRef = useRef(false);
  const formRef = useRef(null);
  // The chat this page is showing. `/apps/:appId/c/:chatId` names one outright
  // — that is how the history opens a stored conversation — while `/apps/:appId`
  // falls back to the id this tab already holds for the app. State rather than a
  // ref, because changing it has to re-run the message hook, the stream state
  // and the hydration below.
  // Chat ids this tab minted itself. Such an id cannot exist in the chat
  // store by construction, so asking for it can only ever 404 — and that round
  // trip is paid for with a "Loading chat…" spinner where the greeting and the
  // starter prompts belong, plus a red `API Error` in the console every time.
  const mintedChatIdsRef = useRef(new Set());
  // Whether this viewer's chats are kept in a history (they are stored either
  // way). Read up here because it decides what opening `/apps/:appId` means.
  const chatPersistence = useChatPersistence();
  // The new chat `/apps/:appId` shows while chats are kept, as
  // `{ appId, id }`. Opening an app starts a new chat then — the previous one
  // is a click away in the history — but re-resolving on the same visit must
  // not keep minting, so the id is held until the URL names a chat.
  const freshChatRef = useRef(null);
  // Embedded, the chat is never the one this tab holds for the app page, and
  // it is not stored for it either.
  const resolveChatId = useCallback(() => {
    if (routeChatId) {
      freshChatRef.current = null;
      return routeChatId;
    }
    // `/agents/:agentId/chats/new` says "a new chat" in its address, so it
    // starts one whether chats are kept in a history or not.
    if (!embedded && (chatPersistence || agentRoute)) {
      if (freshChatRef.current?.appId !== appId) {
        const minted = resetChatId(appId);
        mintedChatIdsRef.current.add(minted);
        freshChatRef.current = { appId, id: minted };
      }
      return freshChatRef.current.id;
    }
    // Without a history there is no list to find the chat in again, so the tab
    // remembers which chat it had for the app — its id, not its transcript —
    // and returning to the app reopens it from the store.
    const stored = embedded ? null : readChatId(appId);
    if (stored) return stored;
    const minted = embedded ? mintChatId() : getOrCreateChatId(appId);
    mintedChatIdsRef.current.add(minted);
    return minted;
  }, [appId, routeChatId, embedded, chatPersistence, agentRoute]);
  const [chatId, setChatId] = useState(resolveChatId);
  // Ref to store variables for resend operations to avoid race condition with state updates
  const pendingVariablesRef = useRef(null);

  // Follow the URL: another app, or another chat under the same app. An
  // embedded chat has no URL to follow; it keeps the chat it was mounted with.
  useEffect(() => {
    if (embedded) return;
    const next = resolveChatId();
    setChatId(current => (current === next ? current : next));
  }, [resolveChatId, embedded]);

  /**
   * Leave the current chat and start a fresh one for this app. A URL that names
   * a stored chat has to be dropped along with it, or the effect above would
   * immediately pin the chat that was just left. Nothing is lost for a kept
   * chat — it simply stays in the history. A temporary one is deleted on the
   * way out: it is listed nowhere, so leaving it is the end of it, and the
   * store should not hold it until it expires.
   *
   * @returns {string} The new chat id.
   */
  // `options.keepTemporary`: the caller deletes the temporary chat being left
  // itself, later ("Use in app" in this same app still copies a file out of it).
  // Called as an event handler too, so only a plain `true` counts.
  const startNewChat = useCallback(
    options => {
      if (leavingTemporaryChatRef.current && options?.keepTemporary !== true) {
        deleteChat(chatId).catch(() => {
          // Gone already, or never stored: the retention sweep is the backstop.
        });
      }
      const nextChatId = embedded ? mintChatId() : resetChatId(appId);
      // Minted here, so the store has never heard of it: skip the hydration
      // round trip that could only 404.
      mintedChatIdsRef.current.add(nextChatId);
      // Leaving `/c/:chatId` below re-resolves the chat; this is the one it
      // has to land on.
      if (!embedded) freshChatRef.current = { appId, id: nextChatId };
      setChatId(nextChatId);
      // `?project=` started the chat being left; the new one is not in it.
      if (routeChatId || projectParam) navigate(chatStartPath, { replace: true });
      return nextChatId;
    },
    [appId, navigate, routeChatId, embedded, chatId, projectParam, chatStartPath]
  );
  // For work that outlives the render it started in (the hydration below).
  const startNewChatRef = useRef(startNewChat);
  useLayoutEffect(() => {
    startNewChatRef.current = startNewChat;
  }, [startNewChat]);
  // Whether the chat on screen is a temporary chat the store already holds —
  // the one `startNewChat` deletes on the way out. A ref, synced after each
  // commit further down once both halves are known.
  const leavingTemporaryChatRef = useRef(false);

  /**
   * Determine if the response should trigger auto-redirect to canvas mode
   * Simplified to check if canvas is enabled and response is substantial
   * @param {string} response - The AI response content
   * @param {string} userInput - The user's input that triggered the response
   * @returns {boolean} True if should redirect to canvas
   */
  const shouldAutoRedirectToCanvas = useCallback(
    (response, userInput) => {
      debugLog('🔍 shouldAutoRedirectToCanvas check:', {
        hasResponse: !!response,
        responseLength: response?.length || 0,
        hasUserInput: !!userInput,
        hasApp: !!app,
        canvasEnabled: app?.features?.canvas
      });

      if (!response || !userInput || !app) return false;
      const shouldRedirect = response.length > 200 && app?.features?.canvas === true;

      debugLog('📋 Auto-redirect decision:', {
        shouldRedirect,
        responseLength: response.length,
        canvasEnabled: app?.features?.canvas
      });
      return shouldRedirect;
    },
    [app]
  );

  // Handle opening content in canvas mode
  const handleOpenInCanvas = useCallback(
    content => {
      if (!content || !app) return;

      const encodedContent = encodeURIComponent(content);
      const canvasPath = `/apps/${appId}/canvas?content=${encodedContent}`;
      if (embedded) openInNewTab(canvasPath);
      else navigate(canvasPath);
    },
    [navigate, appId, app, embedded, openInNewTab]
  );

  // Handle auto-redirect to canvas when message is completed
  const handleMessageComplete = useCallback(
    (aiResponse, userInput) => {
      debugLog('🎯 handleMessageComplete called:', {
        responseLength: aiResponse?.length || 0,
        userInput,
        canvasEnabled: app?.features?.canvas,
        shouldRedirect: shouldAutoRedirectToCanvas(aiResponse, userInput)
      });

      // Check if we should auto-redirect to canvas mode. Embedded, that would
      // be an unasked-for new tab; the canvas button still opens one.
      if (!embedded && shouldAutoRedirectToCanvas(aiResponse, userInput)) {
        debugLog('🎨 Auto-redirecting to canvas mode with response:', {
          responseLength: aiResponse?.length,
          userInput
        });
        handleOpenInCanvas(aiResponse);
      }
    },
    [shouldAutoRedirectToCanvas, handleOpenInCanvas, app, embedded]
  );

  // Every chat is stored: the server owns the transcript, a turn posts only
  // the new message, and a past conversation gets back on screen through the
  // hydration below. What varies is whether the chat is *kept* in the history
  // or temporary — incognito, an anonymous visitor, an installation without
  // the history. `storedTemporary` is what the store said about the open
  // chat; a chat not stored yet will be created the way the toggles say now.
  const [storedTemporary, setStoredTemporary] = useState(null);
  // The call that waits for a connection (#3752), as the stored chat reports it.
  const [pendingConnect, setPendingConnect] = useState(null);
  // When the stored chat is deleted by the age rule, as the server works it
  // out for its owner. A new message moves the date, so a turn clears it.
  const [chatDeletesAt, setChatDeletesAt] = useState(null);
  const chatTemporary = storedTemporary ?? (ephemeral || !chatPersistence);
  // `chatPersistence` answers false until the platform config and the auth
  // status have both landed, so an early false is "not known yet", not "no".
  // The startup state has to wait it out: it decides which chat `/apps/:appId`
  // opens, and a chat whose history arrives a frame later greets the user first.
  const chatModeResolving = useChatPersistenceResolving();

  // A send the server refused and the person took back (the AI-use notice, a
  // content guardrail's Edit): the text and the files are theirs again, in the
  // composer. The panels of a comparison share it. A workflow's form comes back
  // as a form: its text alone would start nothing.
  const restoreRefusedSend = args => {
    const text = args?.displayMessage?.meta?.rawContent ?? args?.apiMessage?.content;
    const form = args?.displayMessage?.meta?.workflowStart;
    if (form?.inputs) {
      const start = { text, workflowStart: form };
      setPendingWorkflow({ start, chatId, status: 'held' });
      void editWorkflowStart(start);
      return;
    }
    if (form) resentWorkflowRef.current = { chatId, text, form };
    if (typeof text === 'string' && text) setInput(text);
    const files = ['imageData', 'audioData', 'fileData']
      .flatMap(field => [args?.apiMessage?.[field]].flat())
      .filter(Boolean);
    if (files.length > 0) fileUploadHandler.setSelectedFile(toApiFileField(files));
  };

  const {
    messages,
    hydrating,
    finishHydration,
    processing,
    clarificationPending,
    sendMessage: sendChatMessage,
    resendMessage: prepareResend,
    deleteMessage,
    editMessage,
    clearMessages,
    cancelGeneration,
    addSystemMessage,
    submitClarificationResponse,
    submitToolApproval,
    submitConnectResume,
    conversationTitle,
    loadServerMessages,
    reattachToRun,
    restorePendingApproval,
    rereadStoredChat,
    resetConversationState,
    addUserMessage,
    addAssistantMessage,
    updateAssistantMessage,
    runningRunId,
    steering
  } = useAppChat({
    appId,
    chatId,
    onMessageComplete: handleMessageComplete,
    // A turn that starts is already in the store: a new chat belongs in the
    // history (running) now, not when its answer lands — which for a long
    // workflow is minutes away, and never happens here if the user leaves.
    onRunStarted: () => {
      // The chat is now created the way the toggles said: pin that, so a
      // later flip of the inputs (a session that expires and takes the
      // history with it) cannot make a kept chat read as temporary — and get
      // it deleted by New chat.
      if (storedTemporary === null) setStoredTemporary(chatTemporary);
      setChatDeletesAt(null);
      if (chatPersistence && !chatTemporary) invalidateChatsCache();
    },
    // Embedded, the app page's iAssistant conversation stays untouched.
    persistConversationId: !embedded,
    // Runtime-selectable: seeded from app.ephemeral but the user can toggle it in
    // the chat settings. When on, a new chat is created as a temporary one.
    ephemeral,
    // This page draws tool approval cards and answers them (#2945).
    toolApprovals: true,
    // The server refused the turn until the AI-use notice is confirmed and the
    // user closed the dialog: the message goes back into the composer.
    // So is what the person attached to it.
    onSendRefused: restoreRefusedSend,
    // The dialog about a model not approved for the chat names the models, and
    // a switch to an approved one shows in the model picker.
    models,
    onModelSwitch: setSelectedModel
  });
  const aiAcknowledgement = useAiAcknowledgement();

  // A run started from the transcript ("Run again" on the card of a run that
  // needs attention) is followed like a run found running when the chat opens.
  useFollowStartedRun({ chatId, reattachToRun, loadServerMessages });

  // Form-based start (issue #2581): a new chat — or a new comparison, whose
  // panels hold transcripts of their own — opens with the start form in place
  // of the composer, and the variables are asked for nowhere else.
  const startFormActive = isStartFormEnabled(app);
  // …or with the form of a workflow (`startForm.workflow`), which then answers
  // in the chat. A comparison has one turn for two models, and a workflow none.
  const startFormWorkflow = useStartFormWorkflow(
    compareModeActive ? null : startFormWorkflowIdOf(app)
  );
  const workflowFormActive = ['loading', 'ready'].includes(startFormWorkflow.status);
  const startFormMissing = startFormWorkflow.status === 'unavailable';
  const noQuestionYet = sentInChatId !== chatId && !messages.some(m => m.role === 'user');
  const showFormMissing = startFormMissing && noQuestionYet && !hydrating;
  useEffect(() => {
    if (showFormMissing) announce(t('pages.appChat.startForm.workflowUnavailable'));
  }, [showFormMissing, announce, t]);
  const showStartForm =
    (workflowFormActive && noQuestionYet) ||
    (startFormActive && (compareModeActive ? !compareSent : noQuestionYet));
  const showVariablesPanel =
    app?.variables?.length > 0 && !startFormActive && !(workflowFormActive && showStartForm);
  // Collapsed, expanded and pinned state of that panel beside the chat.
  // Documents attached in the composer are uploaded to the chat's file store
  // as soon as they are attached; the message then names them by id.
  const chatFileUploads = useChatFilePreUpload({
    chatId,
    app,
    selectedFile: fileUploadHandler.selectedFile,
    setSelectedFile: fileUploadHandler.setSelectedFile,
    setAttachmentProcessing: fileUploadHandler.setAttachmentProcessing,
    ephemeral
  });
  // "iFinder documents…" in the composer's "+" menu: pick documents or a search in the iFinder
  // browser and attach them to this chat.
  const ifinderAttach = useIFinderChatAttach({
    app,
    chatId,
    currentModel: currentModelObject,
    fileUploadHandler,
    serverFiles: { enabled: chatFileUploads.enabled, ephemeral },
    scopeIntegrations: integrationScopeOptions,
    onAttachSearch: attachIFinderSearch
  });
  const variablesPanel = useVariablesPanel({ app, appId, chatId });
  // Whether the user may pick the model: in the composer, or on the start form.
  const modelSelectionAllowed =
    app?.disallowModelSelection !== true && app?.settings?.model?.enabled !== false;

  // What an MCP App view in this chat may do in the composer: post a follow-up
  // message (`ui/message`) the way a starter prompt with autoSend does.
  const mcpAppHost = useMemo(
    () => ({
      sendMessage: text => {
        setInput(text);
        // Not the user's typed message: a quote waiting in the composer stays there.
        skipQuoteRef.current = true;
        setTimeout(() => formRef.current?.requestSubmit(), 0);
      },
      isProcessing: processing,
      // This page shows the approval card for a view's own call that needs
      // approval (#2945); hosts without it get the call refused.
      toolApprovals: true,
      // A file a view hands over (`ui/download-file`) is kept on the answer,
      // where the chat is stored and the server keeps files.
      saveFiles: Boolean(chatPersistence) && artifactsEnabled,
      // The header's Files controls follow the messages; a file a view saved
      // is not in them until the chat is read again.
      onFilesSaved: () => setViewFilesChatId(chatId)
    }),
    [processing, chatPersistence, artifactsEnabled, chatId]
  );

  // A kept chat can be shared as a read-only link once it has a message. A
  // temporary one is the conversation its owner asked not to keep.
  const chatShareOffered = chatSharingEnabled && chatPersistence && !chatTemporary;
  // Local-only turns (`isGreeting`) are not stored, so they neither make a chat
  // shareable nor start one below.
  const chatShareReady =
    chatShareOffered && Boolean(chatId) && messages.some(message => !message.isGreeting);

  // The Artifacts panel lists what the chat produced, so it is offered once an
  // answer brought a picture or a file. Every chat is stored, an anonymous
  // visitor's and one on an installation without the history included, and
  // its artifact routes serve them all; a chat the server does not have
  // answers 404, read as "no files".
  const artifactsAvailable =
    Boolean(chatId) &&
    (viewFilesChatId === chatId ||
      messages.some(
        message =>
          message.artifacts?.length > 0 ||
          message.generatedFiles?.length > 0 ||
          message.images?.length > 0
      ));
  // Files the user (or an add-in) uploaded to the chat: the questions name them
  // by id. Together with the generated files they make the Files drawer.
  const uploadedFilesAvailable =
    Boolean(chatId) &&
    messages.some(message => message.role === 'user' && attachmentIdsOf(message).length > 0);
  const filesDrawerAvailable = artifactsAvailable || uploadedFilesAvailable;
  const uploadedSource = useMemo(
    () => ({
      list: () =>
        fetchChatFiles(chatId).catch(error => {
          if (error?.status === 404 || error?.response?.status === 404) return { items: [] };
          throw error;
        }),
      fetchText: id => fetchChatFileText(chatId, id),
      fetchBlob: id => fetchChatFileBlob(chatId, id),
      fetchPdf: officePdf ? (id, options) => fetchChatFilePdf(chatId, id, options) : undefined,
      remove: id => deleteChatFile(chatId, id)
    }),
    [chatId, officePdf]
  );
  // "Attach to email": Outlook task pane, while a mail is being written. Re-read
  // whenever the open item changes (switching from a received mail to a draft).
  const [mailAttach, setMailAttach] = useState(() => mailAttachState());
  useEffect(() => {
    if (!mailAttach.supported) return undefined;
    const refresh = () => setMailAttach(mailAttachState());
    document.addEventListener('ihub:itemchanged', refresh);
    return () => document.removeEventListener('ihub:itemchanged', refresh);
  }, [mailAttach.supported]);
  const mailAttachSource = useMemo(
    () => (mailAttach.supported ? { ...mailAttach, attach: attachStoredFileToMail } : null),
    [mailAttach]
  );
  // The workspace pane of this chat (ArtifactViewerHost): the message cards and
  // the header's Files button open things in it.
  const workspaceRef = useRef(null);
  // Whether the workspace pane shows: the chat header's Sources button
  // (iAssistant patterns) carries it as aria-expanded.
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  // A passage quoted from the pane ("Ask about" / "Edit with AI"), shown above
  // the composer and sent with the next message.
  const [workspaceQuote, setWorkspaceQuote] = useState(null);
  // Set by the submits the user did not type (a resend, an auto-send, an MCP App
  // message): they leave a pending quote where it is.
  const skipQuoteRef = useRef(false);
  // An accepted failover offer, for the next send: the model that could not
  // answer and whether later failovers of the chat switch on their own.
  const failoverFromRef = useRef(null);
  // A quote belongs to the chat it was taken in: another chat, or a cleared one,
  // starts without it.
  useEffect(() => {
    setWorkspaceQuote(null);
  }, [chatId, appId]);
  const filesContext = useMemo(
    () => ({
      openFile: fileId => workspaceRef.current?.openFile(fileId),
      fetchBlob: uploadedSource.fetchBlob
    }),
    [uploadedSource]
  );
  const artifactSource = useMemo(
    () => ({
      list: () =>
        fetchChatArtifacts(chatId).catch(error => {
          if (error?.status === 404 || error?.response?.status === 404) return { items: [] };
          throw error;
        }),
      fetchBlob: id => fetchChatArtifact(chatId, id),
      fetchPdf: officePdf ? (id, options) => fetchChatArtifactPdf(chatId, id, options) : undefined,
      zip: ids => downloadChatArtifactsZip(chatId, ids)
    }),
    [chatId, officePdf]
  );

  // `/apps/:appId` always opens a new durable chat, so once this one has been
  // started the URL has to name it — otherwise a reload would leave it for a
  // blank one. Replaced rather than pushed: Back should lead to where the user
  // came from, not to an empty copy of this chat. Both routes render the same
  // element, so the running turn is not interrupted. Only the fresh chat of
  // this visit is pinned, and not while it hydrates: leaving `/c/:chatId` for
  // the bare route keeps the chat that was left — its id first, then its
  // messages — on screen for a render, and pinning it would send the user
  // straight back into it.
  const chatStarted = messages.some(message => message.role === 'user' && !message.isGreeting);
  // The composer is compact (one line that grows as the user types) once the
  // conversation has started; the app's `inputMode.rows` are for the empty
  // chat only (#3520). A stored chat on its way in counts as started, so the
  // composer does not show the empty chat's rows until its transcript lands;
  // a chat this tab minted is new, and hydrates in a frame.
  const composerCompact = compareModeActive
    ? compareSent
    : chatStarted || (hydrating && !mintedChatIdsRef.current.has(chatId));
  // After the commit, not during render: a render React throws away must not
  // decide what a later New chat deletes.
  useEffect(() => {
    leavingTemporaryChatRef.current = chatTemporary && chatStarted;
  }, [chatTemporary, chatStarted]);

  /**
   * The incognito toggle. Whether a chat is kept is fixed when it is created,
   * so on a chat that has started the toggle acts on the chat itself:
   * switching it on in a kept chat starts a new, temporary one (the kept one
   * stays in the history), and switching it off in a temporary chat keeps that
   * chat — nothing on screen is lost either way.
   *
   * @param {boolean} next - Whether incognito is to be on.
   */
  const handleEphemeralChange = useCallback(
    async next => {
      if (!chatStarted || next === chatTemporary) {
        setEphemeral(next);
        return;
      }
      if (next) {
        setEphemeral(true);
        cancelGeneration('incognito');
        clearMessages();
        resetConversationState();
        startNewChat();
        return;
      }
      try {
        await keepChat(chatId);
        setStoredTemporary(false);
        setEphemeral(false);
        invalidateChatsCache();
      } catch (err) {
        addSystemMessage(
          t(
            'chat.ephemeral.keepFailed',
            'This chat could not be saved to your history: {{error}}',
            {
              error: err?.message || ''
            }
          ),
          true
        );
      }
    },
    [
      chatStarted,
      chatTemporary,
      chatId,
      setEphemeral,
      cancelGeneration,
      clearMessages,
      resetConversationState,
      startNewChat,
      addSystemMessage,
      t
    ]
  );
  // The chat is in the store, with its attached projects: they are changed
  // with `PATCH`, never by a message (a stale tab would put back a project
  // that another tab removed). Only a chat that is not stored yet carries its
  // picks on the message.
  const chatStoredServerSide = Boolean(routeChatId) || chatStarted;
  // Hand the chat over to an agent (menu or `@agent`): a stored chat with something in it.
  const canHandOff = Boolean(
    agentsAvailable &&
    !embedded &&
    chatPersistence &&
    chatStoredServerSide &&
    chatId &&
    messages.some(message => !message.isGreeting)
  );
  // The open chat's stored title for the header: the history list (the sidebar's
  // Recents) has renames and generated titles first, the chat's document the rest.
  const { chats: storedChats } = useChats();
  const storedChatTitle =
    (storedChats || []).find(chat => chat.id === chatId)?.title || hydratedChatTitle || null;
  // One controller for the projects attached to the chat, shared by the chips
  // and the project picker: their changes cannot race, and a failure is still shown
  // after the menu has closed.
  const attachedProjects = useChatAttachedProjects({
    chatId,
    stored: chatStoredServerSide,
    value: attachedProjectIds,
    onChange: setAttachedProjectIds
  });
  useEffect(() => {
    if (
      embedded ||
      routeChatId ||
      !chatPersistence ||
      hydrating ||
      !chatStarted ||
      chatId !== freshChatRef.current?.id
    )
      return;
    navigate(agentRoute ? `/agents/${appId}/chats/${chatId}` : `/apps/${appId}/c/${chatId}`, {
      replace: true
    });
  }, [
    embedded,
    routeChatId,
    chatPersistence,
    hydrating,
    chatStarted,
    appId,
    chatId,
    navigate,
    agentRoute
  ]);

  // Hydrate the chat from the store. No browser copy is kept, so this fetch is
  // the only thing that puts a stored transcript back on screen — when the
  // history opens a chat by URL, when a started chat, pinned to its URL above,
  // is reloaded, and when the tab comes back to the chat it remembers. A chat
  // this tab minted but never sent is not in the store yet: that 404 is the
  // ordinary case for a new chat, not a failure worth reporting.
  useEffect(() => {
    // Switching chats drops the previous chat's setup immediately, rather than
    // waiting for the new one's document to arrive. In the gap the app's own
    // defaults apply, which is what a chat with no stored settings gets too —
    // leaving the old ones in place would answer the new chat with the
    // previous one's tools.
    setChatSettings(null);
    setChatOrigin(null);
    setChatHandoff(null);
    setHydratedChatTitle(null);
    setChatProjectId(null);
    setStoredTemporary(null);
    setPendingConnect(null);
    setChatDeletesAt(null);
    // The attached search belongs to the chat it was attached in. A stored chat
    // brings its own back with its settings; a chat this tab started never
    // loads settings, so the reset of useAppSettings would not run for it.
    setIntegrationSearches({});
    searchesTouchedRef.current = false;
    // A stored chat brings its own list when it loads below.
    setAttachedProjectIds(
      embedded
        ? []
        : [...new Set(attachProjectParams.filter(Boolean))].slice(0, MAX_ATTACHED_PROJECTS)
    );
    // eslint-disable-next-line @eslint-react/exhaustive-deps -- once per chat, not per URL change
  }, [chatId]);

  /**
   * The chat has started in its container project: keep the project once
   * the URL drops `?project=` (a stored chat's URL is pinned to `/c/:chatId`).
   * The store records it with the chat, so a reload gets it back from there.
   */
  const adoptContainerProject = useCallback(() => {
    if (!containerProjectId) return;
    setChatProjectId(prev => prev || containerProjectId);
  }, [containerProjectId]);

  // A message while iHub is working (#3191): the feature `steering`, and the
  // server's word that this person may send into the chat's running answer.
  const steeringEnabled = featureFlags.isEnabled('steering', false);
  // Work until done: only in a chat of an agent that decides its own steps (a
  // fixed agent follows its workflow).
  const goalRunsAvailable =
    agentRoute &&
    app?.agent?.mode !== 'fixed' &&
    featureFlags.isEnabled(GOAL_RUNS_FEATURE, false) &&
    !compareModeActive;
  const sendsGoal = goalRunsAvailable && goalActive;
  // Follow-ups (#3197): only in a stored chat that is kept, with the feature on.
  const followUps = useChatFollowUps({
    chatId,
    enabled: featureFlags.isEnabled('followUps', false) && chatPersistence && !chatTemporary,
    processing
  });
  // How many sub-agents the last answer sent to the background so far.
  const backgroundStarted = (
    [...messages].reverse().find(m => m.role === 'assistant' && !m.isGreeting)?.toolActivity
      ?.items || []
  ).filter(item => item.kind === 'delegate' && item.child?.state === 'background').length;
  // Sub-agents that work in the background (#3196): only in a stored chat that is kept.
  // A chat nobody wrote in yet is not stored, the server does not know it.
  const backgroundSubAgents = useChatBackgroundSubAgents({
    chatId,
    enabled:
      featureFlags.isEnabled('subAgents', false) &&
      chatPersistence &&
      !chatTemporary &&
      messages.some(message => !message.isGreeting),
    processing,
    started: backgroundStarted
  });
  // The report of one starts an answer nobody asked for: it is followed here.
  useFollowBackgroundReport({
    chatId,
    working: backgroundSubAgents.items.length,
    processing,
    messages,
    rereadStoredChat,
    reattachToRun
  });
  const adoptSteering = steering.adopt;
  const steeringRevision = steering.revision;
  const refreshSteering = steering.refresh;
  const { show: showToast } = useToasts();
  // A chat started here is read once its first turn runs, for `maySteer`. A
  // read that fails is tried again a few times while the same run goes on; the
  // server's no (`maySteer: false`) ends it like a yes.
  useEffect(() => {
    if (!steeringEnabled || !runningRunId || steering.maySteer !== null) return undefined;
    let cancelled = false;
    let timer = null;
    const attempt = async tries => {
      const read = await refreshSteering();
      if (cancelled || read || tries >= STEERING_READ_TRIES) return;
      timer = setTimeout(() => void attempt(tries + 1), STEERING_READ_RETRY_MS * tries);
    };
    void attempt(1);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [steeringEnabled, runningRunId, steering.maySteer, refreshSteering]);

  // The chat on screen, for work that outlives the render it started in. Set
  // when React commits the switch, before any effect of it: a render React
  // discards or has not committed yet (a navigation renders in a transition)
  // leaves the chat still on screen as the current one.
  const currentChatIdRef = useRef(chatId);
  useLayoutEffect(() => {
    currentChatIdRef.current = chatId;
  }, [chatId]);

  // The chat the last hydration attempt was for.
  const chatHydratedRef = useRef(null);
  // Whether the fetch below is still out. A re-run of the effect must not end
  // hydration behind its back — that is the greeting flash all over again.
  const hydrationPendingRef = useRef(false);
  useEffect(() => {
    if (!app) return undefined;
    const attempt = chatId;
    if (chatHydratedRef.current === attempt) {
      // This chat has already been fetched (or deliberately not fetched).
      // Nothing else clears the loading flag, so say so here.
      if (!hydrationPendingRef.current) finishHydration();
      return undefined;
    }
    // The chat being left is still on screen for the render that switched
    // away from it; the switch clears it and this effect runs again then.
    // Hydration is left alone rather than finished: finishing here would
    // uncover the greeting in between.
    if (messages.length > 0) return undefined;
    if (mintedChatIdsRef.current.has(chatId)) {
      // This tab minted the id, so the store has never heard of it: asking
      // would buy a guaranteed 404, a console error, and a spinner where the
      // greeting and the starter prompts belong.
      chatHydratedRef.current = attempt;
      hydrationPendingRef.current = false;
      finishHydration();
      return undefined;
    }
    chatHydratedRef.current = attempt;
    hydrationPendingRef.current = true;
    // Opened from a link (`/c/:chatId`), not a chat this tab remembers.
    const openedByUrl = Boolean(routeChatId) && routeChatId === chatId;

    // Superseded only by another attempt — a different chat — never by a
    // re-render. A turn started during the round trip used to
    // cancel this fetch through the effect's own cleanup and, because the
    // guard above was already latched, the stored transcript was then lost for
    // the rest of the chat's life.
    // A switch to a chat that is not fetched (its first render still shows
    // the chat left) leaves the attempt ref as it was: the chat on screen is
    // compared too, so the answer for the chat left is never taken for it.
    const owns = () => chatHydratedRef.current === attempt && currentChatIdRef.current === attempt;
    // What the steering strip lists while the read is out stays.
    const steeringSince = steeringRevision?.() ?? null;
    void (async () => {
      try {
        const result = await fetchChat(chatId);
        if (!owns()) return;
        // An agent's address names the agent: a chat of another agent or app
        // opens at its own address instead of under this agent's name.
        const storedAppId = result?.chat?.appId;
        if (agentRoute && storedAppId && storedAppId !== appId) {
          navigateRef.current(storedChatPath(storedAppId, chatId), { replace: true });
          return;
        }
        // The store is the source of truth, so it replaces whatever is here —
        // and an empty transcript still ends the loading state rather than
        // letting the greeting appear a beat late. A turn started meanwhile is
        // kept, with the stored history restored in front of it.
        const storedMessages = Array.isArray(result?.messages) ? result.messages : [];
        // A run still going is replayed below: it draws the messages it read.
        const runningNow =
          result?.chat?.status === 'running' ? result.chat.activeRunId || null : null;
        loadServerMessages(storedMessages, { preserveLocal: true, activeRunId: runningNow });
        // Whether this person may send into a running answer, and what waits for it.
        adoptSteering(result, { since: steeringSince });
        // `modelId` lives on the chat document rather than inside `settings`,
        // so it is folded in here; `useAppSettings` still checks the app
        // allows it before selecting it.
        const stored = result?.chat?.settings;
        const storedModelId = result?.chat?.modelId;
        setChatSettings(
          stored || storedModelId
            ? { ...stored, ...(storedModelId ? { modelId: storedModelId } : {}) }
            : null
        );
        // The variables the chat was given, over the app's defaults: the
        // panel shows them again, and a start form's chat continues with them.
        if (result?.chat?.variables) setVariables(v => ({ ...v, ...result.chat.variables }));
        setChatOrigin(result?.chat?.origin || null);
        setChatHandoff(result?.chat?.handoff || null);
        setHydratedChatTitle(result?.chat?.title || null);
        setChatProjectId(result?.chat?.projectId || null);
        setStoredTemporary(result?.chat?.temporary === true);
        setChatDeletesAt(result?.chat?.deletesAt || null);
        setPendingConnect(result?.chat?.pendingConnect || null);
        setAttachedProjectIds(
          Array.isArray(result?.chat?.attachedProjectIds) ? result.chat.attachedProjectIds : []
        );
        // Opening a chat is what "seen" means: this same GET cleared the
        // chat's unseen flag server-side, so every list already on screen is
        // now showing a badge the server no longer reports.
        invalidateChatsCache();

        // The turn may still be generating. A kept chat's run outlives the
        // browser that started it, so reopening the chat has to re-attach to
        // it — replay what the ledger already holds, then follow the stream —
        // or the answer only appears after the turn ends and the page is
        // loaded a second time. `onSettled` re-reads the transcript once it
        // finishes, because the store, not this surface, is what the answer
        // finally was.
        // ...unless its answer is already in the transcript we just read.
        // The server stores the answer *before* it releases the run — the two
        // take the chat lock separately, and the other order lets a reader see
        // a settled chat whose answer is not stored yet and clear the unseen
        // flag on it permanently. The cost of the safe order is this window:
        // `status` still says `running` while the reply is already here. Keying
        // off the status alone, the client renders the stored answer and then
        // mints a second bubble and replays the same tokens into it — and it
        // never recovers on its own, because the run has ended and `onSettled`
        // has no end to wait for, so `processing` sticks until a reload.
        const activeRunId =
          result?.chat?.status === 'running' ? result.chat.activeRunId || null : null;
        const answered =
          activeRunId !== null &&
          storedMessages.some(
            message => message.role === 'assistant' && message.runId === activeRunId
          );
        const runningRunId = answered ? null : activeRunId;
        // The chat waits for an approval, or was opened from the Activity
        // page's link to a turn that does (`#run-<runId>`): the turn stored no
        // answer, so its card is put back from the run's pending
        // interactions, to be answered here.
        const linked =
          linkedRunId(window.location.hash) || result?.chat?.toolApproval?.pending?.runId;
        if (!runningRunId && linked) {
          restorePendingApproval(linked).catch(err =>
            console.warn('Could not put the waiting approval back:', err.message)
          );
        }
        if (runningRunId) {
          reattachToRun(runningRunId, {
            onSettled: async () => {
              if (!owns()) return;
              // Replaces the transcript, placeholder included: the store now
              // holds the assistant message this surface was rendering live,
              // and it is the version that survives a reload. The chat hook's
              // read yields to a later one — the server may already run the
              // next turn of a message that waited, and this read can have
              // been served before that turn's answer was stored. It then
              // gives the chat as the later read (a next turn's, the scheduled
              // run's reload) found it, so the call waiting for a connection
              // is the one that read saw.
              const settled = await rereadStoredChat();
              if (!owns() || !settled) return;
              // The turn that just settled may have left a call waiting for a connection.
              setPendingConnect(settled?.chat?.pendingConnect || null);
              // Or an approval: the transcript just read holds no card for it.
              const waiting = settled?.chat?.toolApproval?.pending?.runId;
              if (waiting) await restorePendingApproval(waiting);
            }
          });
        }
      } catch (err) {
        if (!owns()) return;
        if (err?.status !== 404) {
          console.warn('Failed to load the stored chat, starting empty:', err.message);
        } else if (openedByUrl) {
          // The URL names a chat the store does not know (deleted, or a wrong or
          // old link). Say so and leave the URL for a new chat, rather than
          // showing an empty chat under the unknown id.
          showToast({
            id: `chat-not-found-${attempt}`,
            tone: 'info',
            text: t(
              'pages.appChat.chatNotFound',
              'This chat was not found. It may have been deleted, or the link is wrong. A new chat is open instead.'
            )
          });
          startNewChatRef.current?.();
        }
        finishHydration();
      } finally {
        if (owns()) hydrationPendingRef.current = false;
      }
    })();

    return undefined;
  }, [
    app,
    appId,
    agentRoute,
    chatId,
    routeChatId,
    messages.length,
    loadServerMessages,
    finishHydration,
    adoptSteering,
    steeringRevision,
    showToast,
    t
  ]);

  // A scheduled run that was waiting on this chat's approval finished on the
  // server: its answer is in the store, not on screen, so read it back — unless
  // the user moved to another chat meanwhile, whose transcript this is not.
  // It is the chat hook's read, as every read after a turn: it yields to a
  // later one (a re-attach's or a next turn's), and keeps what was sent or
  // deleted while it was out.
  const reloadScheduledRunChat = useCallback(async () => {
    if (!chatId) return;
    await rereadStoredChat();
  }, [chatId, rereadStoredChat]);

  // A finished turn is what changes the chat list: a brand-new chat appears in
  // it, an existing one moves to the top and may have gained a derived title,
  // and opening this chat cleared its unseen flag. The sidebar is mounted once
  // in Layout for the whole session, so without this its Recents would keep
  // showing the list it fetched when the page first loaded. Every terminal
  // branch of a turn clears `processing`, so the transition covers a failed
  // turn too — that one is stored as well.
  const wasProcessingRef = useRef(false);
  const messagesCountRef = useRef(0);
  messagesCountRef.current = messages.length;
  const titleRefreshRef = useRef(null);
  useEffect(() => {
    const wasProcessing = wasProcessingRef.current;
    wasProcessingRef.current = processing;
    if (chatPersistence && wasProcessing && !processing) {
      invalidateChatsCache();
      // The first answer of a chat may also get a generated title (#2314),
      // which the server writes in the background after the turn has ended —
      // there is no open stream left to announce it on. One more look at the
      // list a few seconds later picks it up; later turns never retitle.
      if (messagesCountRef.current <= 2) {
        clearTimeout(titleRefreshRef.current);
        titleRefreshRef.current = setTimeout(invalidateChatsCache, TITLE_REFRESH_DELAY_MS);
      }
    }
  }, [processing, chatPersistence]);
  useEffect(() => () => clearTimeout(titleRefreshRef.current), []);

  // Auto-send message if send=true query parameter is present
  const autoSendTriggered = useRef(false);
  // The intent has to be latched on the first render that sees it: the
  // URL-parameter effect above strips `send` and `prefill` as soon as it
  // applies anything, so by the time the settings below are ready the query
  // string no longer says the message should be sent.
  const autoSendPending = useRef(false);

  // Reset auto-send trigger when appId changes
  useEffect(() => {
    autoSendTriggered.current = false;
    autoSendPending.current = false;
  }, [appId]);

  useEffect(() => {
    if (searchParams.get('send') === 'true' && prefillMessage && !autoSendTriggered.current) {
      autoSendPending.current = true;
    }
    if (!autoSendPending.current || autoSendTriggered.current) return;
    if (!app || processing) return;
    // Wait for the model catalogue before firing. `useAppSettings` resolves
    // the app's initial model (and its output format, …) only
    // once the catalogue has loaded, and a model carried over from the start
    // page arrives via `?model=` which the URL-parameter effect above applies
    // on the same gate. Sending before that goes out as `modelId: null`,
    // which the server rejects with `400 Invalid request` — a race only slow
    // devices lost, so on a phone the handoff from the start page failed
    // while on a desktop the 100 ms below always covered it.
    if (modelsLoading || !selectedModel) return;
    // A document the link names is attached first: a message sent while it loads would go out
    // without it. The attach removes its parameters from the address when it is done, which runs
    // this effect again.
    if (pendingDocument) return;

    autoSendTriggered.current = true;
    autoSendPending.current = false;

    // Clean up the send and prefill parameters from URL so a later reload
    // doesn't repopulate the input with the already-sent message
    const newSearch = new URLSearchParams(searchParams);
    newSearch.delete('send');
    newSearch.delete('prefill');
    newSearch.delete('goal');
    newSearch.delete('doneWhen');
    navigate({ search: newSearch.toString() }, { replace: true });

    // A start form has no composer to submit: it shows the prefilled text and
    // sends it, as the template's {{content}}, once the form is filled in.
    if (showStartForm) return;

    // Trigger the form submission after a short delay to ensure everything is initialized
    setTimeout(() => {
      if (formRef.current) {
        formRef.current.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
    }, 100);
  }, [
    app,
    processing,
    prefillMessage,
    searchParams,
    navigate,
    modelsLoading,
    selectedModel,
    showStartForm,
    pendingDocument
  ]);

  // Attach the document a link names (`?documentId=…&integration=…`, "Open in App" or a link from
  // another system) the way the Nextcloud embed attaches its files: the original, through the
  // integration, as an image, audio or document attachment — and say so when it cannot be attached.
  useIntegrationDocumentAttachment({
    pending: pendingDocument,
    // This chat's own app and the model its settings picked: not the previous app's, which the
    // settings still hold for the render in which a new app has loaded and its settings are not
    // initialized yet. The model decides what an image or audio needs, so with no model there is
    // nothing to attach to; the attach starts as soon as one is selected.
    appId,
    chatId,
    ready: isChatReadyForDocument({
      app,
      appId,
      modelsLoading,
      settingsInitializedFor,
      model: currentModelObject
    }),
    app,
    currentModel: currentModelObject,
    fileUploadHandler,
    addSystemMessage,
    serverFiles: { enabled: chatFileUploads.enabled, ephemeral },
    onIntegrationBound: refs => setEnabledTools(prev => [...new Set([...(prev || []), ...refs])]),
    onConsumed: () => {
      // Clean the link's parameters from the URL to prevent a second attach on refresh
      const newSearch = new URLSearchParams(searchParams);
      [DOCUMENT_ID_PARAM, DOCUMENT_SCOPE_PARAM, DOCUMENT_INTEGRATION_PARAM].forEach(k =>
        newSearch.delete(k)
      );
      navigate({ search: newSearch.toString() }, { replace: true });
    }
  });

  // Copy the file "Use in app…" handed over into this new chat and show it in the composer
  // like a picked cloud file; nothing is sent.
  useSourceFileAttachment({
    pending: pendingSourceAttachment,
    ready: isChatReadyForDocument({
      app,
      appId,
      modelsLoading,
      settingsInitializedFor,
      model: currentModelObject
    }),
    chatId,
    app,
    currentModel: currentModelObject,
    fileUploadHandler,
    addSystemMessage,
    serverFiles: { enabled: chatFileUploads.enabled, ephemeral },
    onDone: ({ attached } = {}) => {
      // A temporary chat the file was copied out of goes once the copy is made.
      // A failed copy keeps it, so nothing is lost while the copy can be tried
      // again; the retention sweep removes it later.
      const leftTemporary = attached ? pendingSourceAttachment?.deleteAfter : null;
      if (leftTemporary) {
        deleteChat(leftTemporary).catch(() => {
          // Gone already: the retention sweep is the backstop.
        });
      }
      setPendingSourceAttachment(null);
    }
  });

  // Auto-start conversation if app.autoStart is enabled
  const autoStartTriggered = useRef(false);

  // Reset auto-start trigger when appId or chatId changes
  useEffect(() => {
    autoStartTriggered.current = false;
  }, [appId, chatId]);

  // The latest values the delayed send below has to re-check. Hydration can
  // land inside those 300 ms, and the timer closes over nothing else.
  const autoStartGateRef = useRef(null);
  autoStartGateRef.current = {
    hydrating,
    chatModeResolving,
    messageCount: messages.length
  };

  useEffect(() => {
    // Check if we should auto-start the conversation
    const shouldAutoStart =
      app?.autoStart === true && // App has autoStart enabled
      !isStartFormEnabled(app) && // A start form is sent by the user, not on open
      !startFormWorkflowIdOf(app) &&
      // The form of a workflow is the first message
      !pendingWorkflow &&
      messages.length === 0 && // No messages yet
      // …and an empty transcript really does mean "new chat". It is also what
      // a chat with a hundred stored turns looks like
      // until `GET /api/chats/:id` answers, so firing here would append a
      // blank turn — and re-prompt the model with the whole history — every
      // single time the user opens that chat from the history.
      !hydrating &&
      !chatModeResolving &&
      !processing && // Not currently processing
      // The opening turn waits for the checked scopes: a stored one the
      // server no longer accepts would refuse it, and it is not retried.
      !integrationScopesLoading &&
      !autoStartTriggered.current && // Haven't triggered yet
      // A chat opened with a handed-over file ("Use in app") waits for the user.
      !pendingSourceAttachment &&
      sourceStartedChatRef.current !== chatId &&
      selectedModel && // Model is selected
      app.variables; // Variables are initialized

    if (shouldAutoStart) {
      debugLog('Auto-starting conversation for app:', appId);
      autoStartTriggered.current = true;

      // Send an empty message to trigger the LLM
      // The empty user message will be filtered out in ChatMessageList
      setTimeout(() => {
        // Re-check: the stored transcript may have landed while this timer
        // was pending, and this was never a new chat after all.
        const gate = autoStartGateRef.current;
        if (gate.hydrating || gate.chatModeResolving || gate.messageCount > 0) {
          debugLog('Auto-start abandoned: the chat is not empty after all');
          return;
        }
        const params = {
          modelId: selectedModel,
          style: selectedStyle,
          outputFormat: selectedOutputFormat,
          language: currentLanguage,
          ...(thinkingEnabled !== null ? { thinkingEnabled } : {}),
          ...(thinkingLevel !== null ? { thinkingLevel } : {}),
          ...(thinkingThoughts !== null ? { thinkingThoughts } : {}),
          ...(effectiveEnabledTools !== null && effectiveEnabledTools !== undefined
            ? { enabledTools: effectiveEnabledTools }
            : {}),
          ...(app?.websearch?.enabled ? { websearchEnabled } : {}),
          ...(subAgentsOffered ? { subAgentsEnabled } : {}),
          ...(imageAspectRatio ? { imageAspectRatio } : {}),
          ...(imageQuality ? { imageQuality } : {}),
          ...(Object.keys(integrationScopes).length > 0 ? { integrationScopes } : {}),
          ...(Object.keys(integrationSearches || {}).length > 0 || searchesTouchedRef.current
            ? { integrationSearches: integrationSearches || {} }
            : {}),
          ...(containerProjectId ? { projectId: containerProjectId } : {}),
          ...projectTestParams
        };

        // Prepare validated variables
        const validatedVariables = {};
        if (app?.variables && app.variables.length > 0) {
          app.variables.forEach(varConfig => {
            const currentValue = variables[varConfig.name];
            const isEmptyOrWhitespace =
              currentValue === undefined ||
              currentValue === null ||
              (typeof currentValue === 'string' && currentValue.trim() === '');

            if (isEmptyOrWhitespace) {
              const defaultValue =
                typeof varConfig.defaultValue === 'object'
                  ? getLocalizedContent(varConfig.defaultValue, currentLanguage)
                  : varConfig.defaultValue || '';
              validatedVariables[varConfig.name] = defaultValue;
            } else {
              validatedVariables[varConfig.name] = currentValue;
            }
          });
        }

        // Send empty message to trigger auto-start
        sendChatMessage({
          displayMessage: {
            content: '', // Empty content - will be filtered out in ChatMessageList
            meta: {
              rawContent: '',
              variables:
                app?.variables && app.variables.length > 0 ? { ...validatedVariables } : undefined
            }
          },
          apiMessage: {
            content: '',
            promptTemplate: app?.prompt || null,
            variables: { ...validatedVariables },
            imageData: null,
            fileData: null
          },
          params,
          sendChatHistory,
          messageMetadata: {
            customResponseRenderer: app?.customResponseRenderer,
            outputFormat: selectedOutputFormat
          }
        });
        // As for a typed first turn (this blank turn starts the chat too).
        adoptContainerProject();
      }, 300); // Small delay to ensure everything is initialized
    }
  }, [
    app,
    containerProjectId,
    projectTestParams,
    adoptContainerProject,
    messages.length,
    hydrating,
    chatModeResolving,
    processing,
    appId,
    selectedModel,
    selectedStyle,
    selectedOutputFormat,
    sendChatHistory,
    currentLanguage,
    variables,
    thinkingEnabled,
    thinkingLevel,
    thinkingThoughts,
    effectiveEnabledTools,
    imageAspectRatio,
    imageQuality,
    integrationScopes,
    integrationScopesLoading,
    integrationSearches,
    sendChatMessage,
    getLocalizedContent,
    chatId,
    pendingSourceAttachment
  ]);

  // Determine which integrations this app uses
  // Set up voice commands
  const { handleVoiceInput, handleVoiceCommand } = useVoiceCommands({
    messages,
    clearChat: () => {
      cancelGeneration('voice');
      clearMessages();
      resetConversationState();
      startNewChat();
      if (!embedded) clearConversationId(appId);

      // Reset the chat input to empty
      setInput('');

      // Clear any selected file and hide the uploader
      fileUploadHandler.clearSelectedFile();
      fileUploadHandler.hideUploader();

      // Reset variables to their default values when clearing via voice command
      if (app && app.variables) {
        const initialVars = getInitializedVariables(app, currentLanguage);
        setVariables(initialVars);

        // Also update the saved settings with the reset variables
        const settings = {
          selectedModel,
          selectedStyle,
          selectedOutputFormat,
          sendChatHistory,
          variables: initialVars
        };
        if (!embedded) saveAppSettings(appId, settings);
      }
    },
    sendMessage: text => {
      setInput(text);
      setTimeout(() => {
        formRef.current?.requestSubmit();
      }, 0);
    },
    isProcessing: processing,
    currentText: input,
    setInput,
    onConfirmClear: () =>
      window.confirm(
        t('pages.appChat.confirmClear', 'Are you sure you want to clear the entire chat history?')
      )
  });

  // Get UI config for fallback to widget greeting

  useEffect(() => {
    // Store mounted state to prevent state updates after unmount
    let isMounted = true;

    const loadData = async () => {
      // Skip fetching if app data is already preloaded
      if (preloadedApp) {
        // Still initialize variables if needed
        if (preloadedApp.variables && isMounted) {
          const initialVars = getInitializedVariables(preloadedApp, currentLanguage);
          if (isMounted) {
            setVariables(initialVars);
          }
        }
        return;
      }

      try {
        setLoading(true);

        // Add a small delay to allow i18n to fully initialize
        await new Promise(resolve => setTimeout(resolve, 100));

        // Only proceed if still mounted
        if (!isMounted) return;

        debugLog('Fetching app data for:', appId);
        const appData = await fetchAppDetails(appId);

        // Safety check for component unmounting during async operations
        if (!isMounted) return;

        if (isMounted) {
          setApp(appData);
        }

        // Process variables if available
        if (appData.variables && isMounted) {
          const initialVars = getInitializedVariables(appData, currentLanguage);
          if (isMounted) {
            setVariables(initialVars);
          }
        }

        if (isMounted) {
          setError(null);
        }
      } catch (err) {
        console.error('Error loading app data:', err);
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

    void loadData();

    // Cleanup function to handle component unmount
    return () => {
      isMounted = false;
    };
  }, [appId, currentLanguage, t, preloadedApp]);

  // Load saved variables from sessionStorage when initializing. Embedded, the
  // test shows the app's own defaults.
  useEffect(() => {
    if (app && !loading && !embedded) {
      const savedSettings = loadAppSettings(appId);
      if (savedSettings && savedSettings.variables) {
        setVariables(savedSettings.variables);
        debugLog('Restored app variables from sessionStorage:', savedSettings.variables);
      }
    }
  }, [app, loading, appId, embedded]);

  // Save variables to sessionStorage whenever they change
  useEffect(() => {
    if (app && !loading && !embedded) {
      const settings = {
        variables
      };

      saveAppSettings(appId, settings);
    }
  }, [app, loading, appId, variables, embedded]);

  // Calculate the welcome message to display (if any) - show greeting when configured
  const welcomeMessage = useMemo(() => {
    // Don't show welcome message if there are any messages, while the chat mode
    // is still unknown, or while a stored transcript is still on its way — see
    // renderStartupState.
    if (!app || loading || hydrating || chatModeResolving || messages.length > 0) return null;

    // Skip if starter prompts are configured - they take priority
    if (app.starterPrompts && app.starterPrompts.length > 0) {
      return null;
    }

    // Get the greeting message if configured
    const userLanguage = currentLanguage.split('-')[0].toLowerCase();

    let greeting = null;

    // Check if app has its own greeting
    if (app.greeting) {
      greeting =
        typeof app.greeting === 'object'
          ? app.greeting[userLanguage] || app.greeting.en
          : app.greeting;
    }

    return greeting;
  }, [app, loading, hydrating, chatModeResolving, currentLanguage, messages.length]);

  // Determine if input should be centered (only when showing example prompts)
  const shouldCenterInput = useMemo(() => {
    if (!app || loading || messages.length > 0) return false;

    return true;
  }, [app, loading, messages.length]);

  // Handle magic prompt with hooks
  const handleMagicPrompt = async () => {
    const enhancedPrompt = await magicPromptHandler.handleMagicPrompt(input, app, appId);
    if (enhancedPrompt) {
      setInput(enhancedPrompt);
    }
  };

  const handleUndoMagicPrompt = () => {
    const restoredInput = magicPromptHandler.handleUndoMagicPrompt();
    if (restoredInput !== null) {
      setInput(restoredInput);
    }
  };

  const handleInputChange = e => {
    setInput(e.target.value);
  };

  const handleStarterPromptClick = prompt => {
    if (prompt && typeof prompt === 'object') {
      if (prompt.message) {
        setInput(prompt.message);
      }
      if (prompt.variables) {
        setVariables(prev => ({ ...prev, ...prompt.variables }));
      }

      // If autoSend is enabled, automatically submit the form
      if (prompt.autoSend) {
        // Use setTimeout to ensure state updates are applied before submission
        setTimeout(() => {
          if (formRef.current) {
            skipQuoteRef.current = true;
            formRef.current.requestSubmit();
          }
        }, 0);
      } else {
        // Only focus input if not auto-sending
        if (inputRef.current) {
          inputRef.current.focus();
        }
      }
    } else {
      setInput(prompt);
      if (inputRef.current) {
        inputRef.current.focus();
      }
    }
  };

  // Usage guide (issue #2838): the app's pre-written "how do I use this app?"
  // text, shown without a model call. It is help, not a conversation turn, so
  // it opens in a dialog in every state and never enters the transcript — the
  // starter prompts stay, nothing is stored or exported, and it stays available
  // while an answer is being written.
  const usageGuide = useUsageGuide(app, currentLanguage);
  const [usageGuideViewerOpen, setUsageGuideViewerOpen] = useState(false);
  const showUsageGuide = () => {
    if (usageGuide.available) setUsageGuideViewerOpen(true);
  };
  const renderUsageGuideButton = () =>
    usageGuide.available ? <UsageGuideButton onClick={showUsageGuide} /> : null;

  const handleEditMessage = (messageId, newContent) => {
    editMessage(messageId, newContent);
  };

  // Variables of a message being resent, when it had any. Kept in a ref as
  // well, so validation sees them before the state update has committed.
  const restoreVariables = restored => {
    if (!restored) return;
    setVariables(restored);
    pendingVariablesRef.current = restored;
  };

  const handleResendMessage = (messageId, editedContent) => {
    // A transcription turn's audio is not kept: there is nothing to resend,
    // and preparing a resend would already remove the transcript.
    if (isTranscriptionTurn(messages, messageId)) return;
    if (editedContent === undefined && !canResend(messages, messageId, app)) return false;
    const resendData = prepareResend(messageId, editedContent);
    const filesToRestore = attachmentsOf(resendData);

    // Allow resending if there's content OR if the app allows empty content (for variable-only messages)
    if (!hasSomethingToSend(resendData.content, filesToRestore, app)) return false;

    const resentForm = resentFormOf(messages, messageId);
    resentWorkflowRef.current = resentForm && {
      chatId,
      text: resendData.content || '',
      form: resentForm
    };
    setInput(resendData.content || '');
    restoreVariables(resendData.variables);

    // The message's images, audio and documents become the selection again.
    fileUploadHandler.setSelectedFile(toApiFileField(filesToRestore));

    // Held from here on: resending the first exchange of a form-started chat
    // empties the transcript, and the composer has to stay to send it.
    setSentInChatId(chatId);

    // Submitting via a bare setTimeout races React's commit of the state set
    // above: when this whole resend is itself already running inside a
    // setTimeout (ChatMessage's edit-then-resend flow), the update can still
    // be pending when the timer fires, so handleSubmit reads the stale
    // (often empty) input and silently no-ops — the edited text is left
    // sitting in the box instead of being resent. Flagging it here and
    // submitting from the effect below guarantees the state is committed
    // first.
    setPendingAutoSubmit(true);
    return true;
  };

  /**
   * The model was busy or down and the person chose the model offered instead
   * (#4516): the chat switches to it and sends the question again. With
   * `failoverFrom` the server checks the offer again and sends to that model
   * or to none: never to a model it picks in its place.
   *
   * @param {string} messageId - The failed answer
   * @param {string} modelId - The model to answer with
   * @param {Object} [options]
   * @param {string|null} [options.failoverFrom] - The model that could not answer
   * @param {boolean} [options.failoverAlways] - "Every time in this chat": later
   *   failovers of this chat switch on their own
   */
  const handleResendWithModel = (
    messageId,
    modelId,
    { failoverFrom = null, failoverAlways = false } = {}
  ) => {
    if (typeof modelId !== 'string' || !modelId) return;
    if (!canResend(messages, messageId, app)) return;
    // The resend would be dropped while an attachment is processed, with the offer gone.
    if (fileUploadHandler.isAttachmentProcessing) return;
    setSelectedModel(modelId);
    failoverFromRef.current =
      typeof failoverFrom === 'string' && failoverFrom && failoverFrom !== modelId
        ? { from: failoverFrom, always: failoverAlways === true }
        : null;
    if (handleResendMessage(messageId) === false) failoverFromRef.current = null;
  };

  // Fires the actual resubmission only after the state handleResendMessage
  // just set (input/variables/files) has committed — see the comment there.
  useEffect(() => {
    if (!pendingAutoSubmit) return;
    setPendingAutoSubmit(false);
    skipQuoteRef.current = true;
    formRef.current?.requestSubmit();
  }, [pendingAutoSubmit]);

  /**
   * The request parameters of an answer to a question the app asked. The
   * container project rides along like on every turn: a chat that is not
   * stored server-side has no stored chat to recover it from.
   *
   * @param {Object} [extra] - Further parameters (`voiceMode`).
   * @returns {Object}
   */
  const clarificationParams = useCallback(
    (extra = {}) => ({
      modelId: selectedModel,
      style: selectedStyle,
      outputFormat: selectedOutputFormat,
      language: currentLanguage,
      ...(containerProjectId ? { projectId: containerProjectId } : {}),
      ...projectTestParams,
      ...(!chatStoredServerSide && attachedProjectIds.length > 0
        ? { projects: attachedProjectIds }
        : {}),
      ...extra
    }),
    [
      selectedModel,
      selectedStyle,
      selectedOutputFormat,
      currentLanguage,
      containerProjectId,
      projectTestParams,
      attachedProjectIds,
      chatStoredServerSide
    ]
  );

  /**
   * Handle clarification response submission.
   * Formats the response and continues the conversation.
   *
   * @param {Object} response - The clarification response
   */
  const handleClarificationSubmit = useCallback(
    response => {
      submitClarificationResponse(response, clarificationParams());
    },
    [submitClarificationResponse, clarificationParams]
  );

  /**
   * Handle clarification skip.
   * Creates a skip response and continues the conversation.
   *
   * @param {Object} response - The skip response
   */
  const handleClarificationSkip = useCallback(
    response => {
      submitClarificationResponse(response, clarificationParams());
    },
    [submitClarificationResponse, clarificationParams]
  );

  /**
   * Answer a tool approval card (#2945): the decision goes out as the next
   * message, with the same continuation parameters a clarification answer uses.
   *
   * @param {{interactionId: string, decision: 'approve'|'reject', grant?: 'chat'}} answer
   */
  const handleToolApproval = useCallback(
    answer => {
      submitToolApproval(answer, clarificationParams());
    },
    [submitToolApproval, clarificationParams]
  );

  // "Open in App" on a source: a new chat of the chosen app, with the source's
  // document attached (see the effect above). The one source action that is
  // this page's own — every other one runs in the sources panel — because it
  // needs the app router, which the embedded hosts do not have (issue #2453).
  const handleOpenSourceInApp = useCallback(
    (source, targetAppId) => {
      if (!targetAppId || !source?.ref?.id) return;
      const params = new URLSearchParams({
        prefill: source.title || '',
        [DOCUMENT_ID_PARAM]: source.ref.id,
        ...(source.ref.scope ? { [DOCUMENT_SCOPE_PARAM]: source.ref.scope } : {}),
        // The system the document comes from: the installation id, which is the provider id
        // of an integration's sources.
        [DOCUMENT_INTEGRATION_PARAM]: source.provider
      });
      const targetPath = `/apps/${targetAppId}?${params.toString()}`;
      if (embedded) openInNewTab(targetPath);
      else navigate(targetPath);
    },
    [navigate, embedded, openInNewTab]
  );

  // "Use in app…" and "Copy to project…" on a generated file of this chat. Another app
  // opens through the handoff; this same app starts a new chat here and attaches the
  // copy at once. Not from an embedded chat: another app's chat opens through the router.
  const useFileInThisApp = useCallback(
    attachment => {
      // A temporary chat is deleted when it is left, but the copy still reads
      // the file out of it: it goes once the copy is made (`onDone` above).
      const leftTemporary = leavingTemporaryChatRef.current ? chatId : null;
      sourceStartedChatRef.current = startNewChat({ keepTemporary: true });
      setPendingSourceAttachment({
        key: Date.now(),
        attachment,
        ...(leftTemporary ? { deleteAfter: leftTemporary } : {})
      });
    },
    [startNewChat, chatId]
  );
  // Edit in draw.io: a `.drawio` file of this chat opens in the draw.io editor
  // the admin set, and Save keeps the edit as a new file next to it.
  const diagramEditorConfig = platformConfig?.artifacts?.diagramEditor;
  const diagramEditor = useMemo(
    () =>
      chatId &&
      !embedded &&
      artifactsEnabled &&
      diagramEditorConfig?.enabled &&
      diagramEditorConfig.url
        ? {
            url: diagramEditorConfig.url,
            save: (artifact, xml) => reviseChatArtifact(chatId, artifact.id, xml)
          }
        : null,
    [chatId, embedded, artifactsEnabled, diagramEditorConfig?.enabled, diagramEditorConfig?.url]
  );
  const artifactReuse = useArtifactReuse({
    owner: chatId ? { chatId } : null,
    enabled: !embedded,
    currentAppId: appId,
    onUseInCurrentApp: useFileInThisApp
  });

  // The chat header deleted the chat on screen (iAssistant patterns): leave it
  // like the sidebar does — a new chat id, the app's URL (replace), no messages.
  // The deleted chat is gone already, so it is not deleted again on the way out.
  const leaveDeletedChat = () => {
    setWorkspaceQuote(null);
    cancelGeneration('clear-chat');
    clearMessages();
    resetConversationState();
    startNewChat({ keepTemporary: true });
    if (!embedded) clearConversationId(appId);
    setInput('');
  };

  const clearChat = () => {
    if (
      window.confirm(
        t('pages.appChat.confirmClear', 'Are you sure you want to clear the entire chat history?')
      )
    ) {
      setWorkspaceQuote(null);
      cancelGeneration('clear-chat');

      if (compareModeActive) {
        // Clear every compare panel (regenerates their chatIds internally)
        compareViewRef.current?.clearAll();
        setCompareSent(false);
        setCompareMaskScope(`compare-${uuidv4()}`);
      } else {
        // Clear regular chat
        clearMessages();
        resetConversationState();
        startNewChat();
        if (!embedded) clearConversationId(appId);
      }

      // Reset the chat input to empty
      setInput('');

      // Clear any selected file and hide the uploader
      fileUploadHandler.clearSelectedFile();
      fileUploadHandler.hideUploader();

      // Reset variables to their default values
      if (app && app.variables) {
        const initialVars = getInitializedVariables(app, currentLanguage);
        setVariables(initialVars);

        // Also update the saved settings with the reset variables
        const settings = {
          selectedModel,
          selectedStyle,
          selectedOutputFormat,
          sendChatHistory,
          variables: initialVars
        };
        if (!embedded) saveAppSettings(appId, settings);
      }
    }
  };

  // --- Audio to the selected model ---
  //
  // Audio always goes to the model selected in the chat:
  // - A transcription model answers with the transcript. Each uploaded file
  //   (or recording) is a turn of its own: its name as the question, the
  //   transcript streaming into the answer. The audio travels over the realtime
  //   socket, not the chat request, so in a stored chat the server stores the
  //   turn (services/chat/transcriptionTurn.js) and a chat model selected next
  //   answers follow-ups from it.
  // - A chat model that takes audio gets a recording attached, like an
  //   uploaded file, and sent with whatever is typed.
  // Dictation (the microphone) is separate: its text goes into the input field.

  // The recording in progress: `{ kind: 'transcribe', session, turn }` or
  // `{ kind: 'attach', recorder }`.
  const recordingRef = useRef(null);
  // True while a recording is being set up (microphone permission, socket) —
  // the window in which recordingRef is still null but a recording IS starting.
  const recorderStartingRef = useRef(false);
  // Set on unmount so async work resolving afterwards (a permission prompt
  // granted post-navigation) releases the microphone instead of capturing on.
  const disposedRef = useRef(false);
  const [isRecordingTranscription, setIsRecordingTranscription] = useState(false);
  const [recordElapsed, setRecordElapsed] = useState(0);

  const transcriptionErrorText = useCallback(
    err =>
      err?.code === 'too-long'
        ? t(
            'transcription.errors.tooLong',
            'This audio is {{duration}}s long, which exceeds the {{max}}s limit for transcription.',
            { duration: Math.round(err.duration), max: err.max }
          )
        : err?.code === 'mic'
          ? t(
              'transcription.errors.mic',
              'Could not access the microphone. Please grant permission and try again.'
            )
          : getTranscriptionErrorMessage(err, t),
    [t]
  );

  // A transcription that failed says why; a cancelled one does not.
  const reportTranscriptionFailure = useCallback(
    failure => {
      if (!failure || failure.code === 'aborted' || disposedRef.current) return;
      addSystemMessage(transcriptionErrorText(failure), true);
    },
    [addSystemMessage, transcriptionErrorText]
  );

  /**
   * Open a transcription turn on screen: the audio's name as the question and
   * an answer that grows with the transcript. `chat` goes in the session's
   * `start` frame, so the server stores the same turn — under the same
   * exchange id, which is what lets deleting it here fork the stored history.
   *
   * @param {string} label - What the question shows (the file name).
   * @param {{name: string, type?: string, bytes?: number}} attachment
   */
  const openTranscriptionTurn = useCallback(
    (label, attachment) => {
      const answerId = `msg-${uuidv4()}`;
      let shown = '';
      // Both halves are marked: the audio is not kept, so the question can be
      // neither edited nor resent (the stored turn carries the same mark).
      const mark = { transcription: true };
      return {
        chat: {
          chatId,
          appId,
          ...(ephemeral ? { ephemeral: true } : {}),
          clientMessageId: answerId,
          attachment,
          // The container, so a stored chat whose first turn is a recording
          // is listed in its project at once (the server resolves it like
          // the chat POST's `projectId`).
          ...(containerProjectId ? { projectId: containerProjectId } : {})
        },
        open() {
          addUserMessage(label, { ...mark, clientMessageId: answerId });
          addAssistantMessage(answerId);
          updateAssistantMessage(answerId, '', true, mark);
          setSentInChatId(chatId);
          // The turn starts the chat, and a stored chat's URL is pinned to
          // `/c/:chatId` without `?project=`: keep the project, so the next
          // chat-model turn carries it too.
          adoptContainerProject();
        },
        show(text) {
          shown = text;
          updateAssistantMessage(answerId, text, true, mark);
        },
        // Ends the answer. A failure keeps what was transcribed so far.
        finish(text, failure) {
          const noSpeech = failure ? '' : t('transcription.noSpeechInFile', '(no speech detected)');
          updateAssistantMessage(answerId, firstText(text, shown) || noSpeech, false, mark);
          reportTranscriptionFailure(failure);
        }
      };
    },
    [
      chatId,
      appId,
      ephemeral,
      addUserMessage,
      addAssistantMessage,
      updateAssistantMessage,
      reportTranscriptionFailure,
      adoptContainerProject,
      t
    ]
  );

  const busyWithAudio = useCallback(() => {
    if (!transcribeAbortRef.current && !recordingRef.current) return false;
    addSystemMessage(
      t('transcription.errors.busy', 'A transcription is already running. Stop it first.'),
      true
    );
    return true;
  }, [addSystemMessage, t]);

  /** Transcribe one audio attachment into its turn; resolves with the transcript. */
  const transcribeFile = useCallback(
    async (file, turn, signal) => {
      // Audio extracted from a video keeps its WAV Blob: decoding that skips
      // re-parsing the base64 data URL.
      const audioBuffer = await decodeAudioFileToBuffer(
        file.blob instanceof Blob ? file.blob : file.base64
      );
      if (audioBuffer?.duration > MAX_TRANSCRIPTION_SECONDS) {
        throw Object.assign(new Error('too-long'), {
          code: 'too-long',
          duration: audioBuffer.duration,
          max: MAX_TRANSCRIPTION_SECONDS
        });
      }
      turn.show('');
      return transcribeAudioBuffer(audioBuffer, {
        modelId: transcriptionModel.id,
        signal,
        chat: turn.chat,
        onDelta: partial => turn.show(partial)
      });
    },
    [transcriptionModel]
  );

  /**
   * One file's turn: open it, transcribe the file into it, end it.
   * Resolves with the failure, or null.
   */
  const transcribeOneFile = useCallback(
    async (file, signal) => {
      const name = audioFileLabel(file, t('transcription.recording', 'Recording'));
      const turn = openTranscriptionTurn(name, {
        name,
        type: file.fileType || 'audio',
        bytes: file.fileSize
      });
      turn.open();
      try {
        const text = await transcribeFile(file, turn, signal);
        if (!disposedRef.current) turn.finish(text, null);
        return null;
      } catch (err) {
        if (!disposedRef.current) turn.finish('', err);
        return err;
      }
    },
    [openTranscriptionTurn, transcribeFile, t]
  );

  // The files in order, until one fails or the chat is left.
  const transcribeEach = useCallback(
    async (files, signal) => {
      for (const file of files) {
        if (disposedRef.current) return;
        if (await transcribeOneFile(file, signal)) return;
      }
    },
    [transcribeOneFile]
  );

  /**
   * Transcribe uploaded audio (or the audio of a video) with the selected
   * transcription model, one turn per file; stops at the first failure.
   *
   * @param {Object[]} files - The audio attachments.
   * @param {Object[]} [others] - The other attachments: they stay attached, for
   *   a chat model the user may switch to next.
   */
  const transcribeFiles = useCallback(
    async (files, others = []) => {
      if (busyWithAudio()) return;
      setInput('');
      fileUploadHandler.setSelectedFile(toApiFileField(others));
      fileUploadHandler.hideUploader();

      const abortController = new AbortController();
      transcribeAbortRef.current = abortController;
      setIsTranscribing(true);
      try {
        await transcribeEach(files, abortController.signal);
      } finally {
        transcribeAbortRef.current = null;
        setIsTranscribing(false);
      }
    },
    [busyWithAudio, fileUploadHandler, transcribeEach]
  );

  // A chat model that takes audio: attach the recording and send it with
  // whatever is typed, once React has committed the attachment.
  const sendRecordingAsAttachment = useCallback(
    async recorder => {
      let attachment = null;
      try {
        attachment = await recordedAttachment(
          recorder,
          `${t('transcription.recording', 'Recording')}.wav`
        );
      } catch (err) {
        reportTranscriptionFailure(err);
        return;
      }
      if (disposedRef.current || !attachment) return;
      fileUploadHandler.setSelectedFile(withAttachment(fileUploadHandler.selectedFile, attachment));
      setPendingAutoSubmit(true);
    },
    [fileUploadHandler, reportTranscriptionFailure, t]
  );

  // A transcription model: the microphone is off now; Stop cancels what is
  // left of the transcription.
  const finishRecordedTranscription = useCallback(
    async (session, turn) => {
      setIsTranscribing(true);
      transcribeAbortRef.current = { abort: () => session.cancel() };
      if (!session.text()) turn.show(t('transcription.transcribing', 'Transcribing…'));
      let text = '';
      let failure = null;
      try {
        text = await session.stop();
      } catch (err) {
        failure = err;
        text = err?.partialText || '';
      } finally {
        transcribeAbortRef.current = null;
        setIsTranscribing(false);
      }
      if (!disposedRef.current) turn.finish(text, failure);
    },
    [t]
  );

  const stopRecording = useCallback(async () => {
    const recording = recordingRef.current;
    if (!recording) return;
    recordingRef.current = null;
    setIsRecordingTranscription(false);
    if (recording.kind === 'attach') await sendRecordingAsAttachment(recording.recorder);
    else await finishRecordedTranscription(recording.session, recording.turn);
  }, [sendRecordingAsAttachment, finishRecordedTranscription]);

  // Record for a transcription model: its transcript grows in the answer.
  const startTranscribedRecording = useCallback(
    async onMaxDuration => {
      const label = t('transcription.recording', 'Recording');
      const turn = openTranscriptionTurn(label, { name: label, type: 'audio/wav' });
      const listening = t('transcription.listening', 'Listening…');
      let session = null;
      session = await startLiveTranscription({
        modelId: transcriptionModel.id,
        chat: turn.chat,
        onText: text => turn.show(text || listening),
        // The session failed while the user was still speaking.
        onError: err => {
          if (!session || recordingRef.current?.session !== session) return;
          recordingRef.current = null;
          setIsRecordingTranscription(false);
          turn.finish(err.partialText || '', err);
        },
        onTick: setRecordElapsed,
        maxDurationSeconds: MAX_TRANSCRIPTION_SECONDS,
        onMaxDuration
      });
      if (!disposedRef.current) {
        turn.open();
        turn.show(listening);
      }
      return { kind: 'transcribe', session, turn };
    },
    [transcriptionModel, openTranscriptionTurn, t]
  );

  // Record for a chat model that takes audio: the audio is kept in the tab.
  const startAttachedRecording = useCallback(async onMaxDuration => {
    const recorder = new AudioBufferRecorder({
      maxDurationSeconds: MAX_ATTACHED_RECORDING_SECONDS,
      onTick: setRecordElapsed,
      onMaxDuration
    });
    try {
      await recorder.start();
    } catch (err) {
      throw Object.assign(err instanceof Error ? err : new Error('mic'), { code: 'mic' });
    }
    return { kind: 'attach', recorder };
  }, []);

  const startRecording = useCallback(async () => {
    // Re-entrancy: a second click while the permission prompt is open would
    // start a second recorder and orphan the first (hot mic).
    if (recorderStartingRef.current) return;
    if (busyWithAudio()) return;
    const onMaxDuration = () => stopRecording();
    recorderStartingRef.current = true;
    // A transcription model gets the recording live; a chat model gets it attached.
    const begin = transcriptionModel ? startTranscribedRecording : startAttachedRecording;
    let recording = null;
    try {
      recording = await begin(onMaxDuration);
    } catch (err) {
      reportTranscriptionFailure(err);
      return;
    } finally {
      recorderStartingRef.current = false;
    }
    if (disposedRef.current) {
      // Unmounted while the permission prompt was open — release the mic.
      cancelRecording(recording);
      return;
    }
    recordingRef.current = recording;
    setRecordElapsed(0);
    setIsRecordingTranscription(true);
  }, [
    transcriptionModel,
    busyWithAudio,
    stopRecording,
    startTranscribedRecording,
    startAttachedRecording,
    reportTranscriptionFailure
  ]);

  const handleRecordTranscription = useCallback(() => {
    if (recordingRef.current) stopRecording();
    else startRecording();
  }, [startRecording, stopRecording]);

  // Cancel an in-flight transcription (wired to the Stop button).
  const cancelTranscription = useCallback(() => {
    if (transcribeAbortRef.current) transcribeAbortRef.current.abort();
  }, []);

  // Stop any active recording and abort an in-flight transcription if the
  // component unmounts, so no microphone stream or WebSocket is left open.
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      cancelRecording(recordingRef.current);
      recordingRef.current = null;
      if (transcribeAbortRef.current) {
        transcribeAbortRef.current.abort();
        transcribeAbortRef.current = null;
      }
    };
  }, []);

  // An agent's plan that waits for approval at the end of the chat (`PlanApprovalCard`).
  const lastApproval = messages.at(-1)?.toolApproval;
  const waitingPlanId =
    lastApproval?.plan && lastApproval.status === 'pending' && !lastApproval.decision
      ? lastApproval.interactionId
      : null;

  /**
   * Send the composer's message — or, with `startFormMessage`, the rendered
   * start form, which already holds the composer's text as its {{content}}.
   *
   * @param {Event} e
   * @param {string|null} [startFormMessage]
   */
  /**
   * Send the message. `startFormMessage` is a start form's rendered prompt.
   * `voiceText` is a turn from voice mode: it goes out like typed text (same
   * prompt, model, tools and variables), flagged as a voice turn, and leaves
   * the files staged in the composer alone. It is marked as spoken unless it
   * was typed into the voice dock (`typedInVoiceMode`). `text` is a typed
   * message the chat sends on the user's behalf (the retry after connecting
   * an integration): an ordinary typed turn that, like a voice turn, leaves
   * the composer alone. `workflowStart` is the filled-in form of a workflow,
   * which `text` repeats for the reader. Resolves true when the message was sent.
   */
  const handleSubmit = async (
    e,
    startFormMessage = null,
    { voiceText, typedInVoiceMode = false, text, workflowStart: filledIn = null } = {}
  ) => {
    e.preventDefault();
    // The filled-in form of a workflow, or the one of the message sent again.
    // A reopened chat has no answers any more: the server takes them from the earlier run.
    const resent = resentWorkflowRef.current;
    const resentForm =
      !filledIn &&
      startFormMessage === null &&
      typeof (voiceText ?? text) !== 'string' &&
      resent?.chatId === chatId &&
      resent.text.trim() === input.trim()
        ? resent.form
        : null;
    const workflowStart = filledIn || (resentForm?.inputs ? resentForm : null);
    const startsWorkflow = Boolean(filledIn || resentForm);
    // An accepted failover offer (#4516) belongs to this send only: taken now,
    // so a send that stops early below leaves nothing for a later message.
    const failoverOffer = failoverFromRef.current;
    failoverFromRef.current = null;
    const isVoiceTurn = typeof voiceText === 'string';
    const ownText = isVoiceTurn ? voiceText : text;
    // A spoken or automatic turn is its own message: a file staged in the
    // composer belongs to the typed message it was added for, so it neither
    // goes out with an unrelated sentence nor is cleared from the composer by it.
    const leavesComposer = typeof ownText === 'string';
    const selectedFile = leavesComposer ? null : fileUploadHandler.selectedFile;
    // An attachment is still being processed (e.g. the audio of a video is
    // extracted), in whichever composer it was added: the message would go
    // without it. Each composer holds back its own Send; this is the backstop
    // for the one that was not told.
    if (fileUploadHandler.isAttachmentProcessing) return;
    const ownTyped = startFormMessage ?? (leavesComposer ? ownText : input);
    // A passage quoted from the workspace pane goes with what was typed in the composer.
    const skipQuote = skipQuoteRef.current;
    skipQuoteRef.current = false;
    const quote =
      !leavesComposer && startFormMessage === null && !skipQuote ? workspaceQuote : null;
    const typed = quote ? composeQuotedMessage(quote, ownTyped, t) : ownTyped;

    // While recording, "send" means: finish the recording — sent to the
    // selected model, with anything typed when that is a chat model.
    if (recordingRef.current || recorderStartingRef.current) {
      stopRecording();
      return;
    }
    // Audio is still being transcribed.
    if (transcribeAbortRef.current) return;

    if (!typed.trim() && !selectedFile && !app?.allowEmptyContent) {
      return;
    }

    // Use pending variables from ref if available (for resend operations),
    // otherwise use the state variables. This avoids race condition with async state updates.
    const currentVariables = pendingVariablesRef.current || variables;

    // A start form checks its own required fields; after it, the variables
    // are no longer on screen to be filled in.
    if (app?.variables && !startFormActive && !startsWorkflow) {
      const missingRequiredVars = app.variables
        .filter(v => v.required)
        .filter(v => !currentVariables[v.name] || currentVariables[v.name].trim() === '');
      if (missingRequiredVars.length > 0) {
        const errorMessage =
          t('error.missingRequiredFields', 'Please fill in all required fields:') +
          ' ' +
          missingRequiredVars.map(v => getLocalizedContent(v.label, currentLanguage)).join(', ');
        addSystemMessage(errorMessage, true);
        if (window.innerWidth < 768) {
          if (!showParameters) toggleParameters();
        } else {
          variablesPanel.expand();
        }
        // Clear pending variables ref on validation failure
        pendingVariablesRef.current = null;
        return;
      }
    }

    if (compareModeActive ? compareIsProcessing : processing) return;

    // Audio goes to the selected model. A transcription model answers each
    // audio file with its transcript and nothing else: no text reaches it, from
    // the composer, an auto-send or a resend. Any other model has to take
    // audio itself.
    const selected = selectedFile ? [selectedFile].flat() : [];
    const audioFiles = selected.filter(f => f?.type === 'audio');
    if (!compareModeActive && transcriptionModel) {
      if (audioFiles.length > 0) {
        transcribeFiles(
          audioFiles,
          selected.filter(f => f?.type !== 'audio')
        );
      }
      return;
    }
    if (!compareModeActive && audioFiles.length > 0) {
      if (currentModelObject?.supportsAudio !== true) {
        addSystemMessage(
          t(
            'transcription.errors.modelTakesNoAudio',
            'The selected model cannot process audio. Select a model that can, or a transcription model, or remove the audio attachment.'
          ),
          true
        );
        return;
      }
    }

    // Images go to a model that can see them. The uploader only offers them to such a model, so
    // this is the case where the model was switched after the image was attached.
    if (!compareModeActive && imagesNeedVision(selectedFile, currentModelObject)) {
      addSystemMessage(
        t(
          'error.modelTakesNoImage',
          'The selected model cannot process images. Select a model with vision, or remove the image attachment.'
        ),
        true
      );
      return;
    }

    // AI-use acknowledgement (#3326): the user confirms the notice before the
    // first message. Nothing was cleared yet, so Cancel leaves the draft as it is.
    // A second submit while the dialog is open waits for nothing: one send per confirmation.
    if (aiAcknowledgement) {
      if (ackSubmitRef.current) return;
      ackSubmitRef.current = true;
      let confirmed = false;
      try {
        confirmed = await aiAcknowledgement.ensureAcknowledged({ hasPendingMessage: true });
      } finally {
        ackSubmitRef.current = false;
      }
      if (!confirmed) return;
    }

    // The message is the text that was typed, and nothing else: its files go out as the
    // payload below and are shown from `message.attachments` (derived from that payload), never
    // as markup pasted into the text.
    const messageContent = typed.trimEnd();

    const params = {
      modelId: selectedModel,
      style: selectedStyle,
      outputFormat: selectedOutputFormat,
      language: currentLanguage,
      ...(thinkingEnabled !== null ? { thinkingEnabled } : {}),
      ...(thinkingLevel !== null ? { thinkingLevel } : {}),
      ...(thinkingThoughts !== null ? { thinkingThoughts } : {}),
      ...(effectiveEnabledTools !== null && effectiveEnabledTools !== undefined
        ? { enabledTools: effectiveEnabledTools }
        : {}),
      ...(app?.websearch?.enabled ? { websearchEnabled } : {}),
      ...(subAgentsOffered ? { subAgentsEnabled } : {}),
      ...(imageAspectRatio ? { imageAspectRatio } : {}),
      ...(imageQuality ? { imageQuality } : {}),
      ...(documentIds?.length ? { documentIds } : {}),
      ...(isVoiceTurn ? { voiceMode: true } : {}),
      // The message is the goal; the server checks it after each turn.
      ...(sendsGoal ? { goal: goalDoneWhen.trim() ? { doneWhen: goalDoneWhen.trim() } : {} } : {}),
      ...(Object.keys(integrationScopes).length > 0 ? { integrationScopes } : {}),
      // The search the chat's integrations search inside, or `{}` once removed.
      ...(Object.keys(integrationSearches || {}).length > 0 || searchesTouchedRef.current
        ? { integrationSearches: integrationSearches || {} }
        : {}),
      // The container project: accepted on the first turn and fixed for the
      // chat afterwards; the same id on later turns is accepted too, which
      // keeps a chat that is not stored server-side inside its project.
      ...(containerProjectId ? { projectId: containerProjectId } : {}),
      // A project test (#3309): the server puts this one project in scope and
      // keeps the chat temporary. Every turn says so, the server keeps no state.
      ...projectTestParams,
      // The projects picked for this chat; the server adds them to the chat's own.
      ...(!chatStoredServerSide && attachedProjectIds.length > 0
        ? { projects: attachedProjectIds }
        : {}),
      // An accepted failover offer (#4516): the model that could not answer.
      ...(failoverOffer ? { failoverFrom: failoverOffer.from } : {}),
      ...(failoverOffer?.always ? { failoverAlways: true } : {})
    };

    debugLog('📤 Sending message with params:', params);

    // Validate variables: fall back to defaults if empty or whitespace-only
    const validatedVariables = {};
    if (app?.variables && app.variables.length > 0) {
      app.variables.forEach(varConfig => {
        const currentValue = currentVariables[varConfig.name];
        const isEmptyOrWhitespace =
          currentValue === undefined ||
          currentValue === null ||
          (typeof currentValue === 'string' && currentValue.trim() === '');

        if (isEmptyOrWhitespace) {
          // Use default value if current value is empty/whitespace
          const defaultValue =
            typeof varConfig.defaultValue === 'object'
              ? getLocalizedContent(varConfig.defaultValue, currentLanguage)
              : varConfig.defaultValue || '';
          validatedVariables[varConfig.name] = defaultValue;
        } else {
          // Use current value
          validatedVariables[varConfig.name] = currentValue;
        }
      });
    }

    // Which messages carry the app variables. Beside the chat they may change
    // between messages, so every message does. With a start form only the
    // form's message does, or a resend of it (which restored them): the server
    // keeps them for the rest of the chat.
    const carriesVariables =
      !startFormActive || startFormMessage !== null || pendingVariablesRef.current !== null;

    // Prepare the message structure for sending
    const messageStructure = {
      displayMessage: {
        content: messageContent,
        meta: {
          rawContent: typed,
          variables:
            carriesVariables && app?.variables?.length > 0 ? { ...validatedVariables } : undefined,
          ...(isVoiceTurn && !typedInVoiceMode ? { inputMode: 'voice' } : {}),
          // Without its answers too: the page then still knows it as a form.
          ...(startsWorkflow ? { workflowStart: workflowStart || resentForm } : {}),
          ...(sendsGoal ? { goal: { doneWhen: goalDoneWhen.trim() || null } } : {})
        }
      },
      apiMessage: {
        content: typed,
        // A start form's message is its prompt, already rendered; the ones
        // after it go as typed.
        promptTemplate: startFormActive || startsWorkflow ? null : app?.prompt || null,
        ...(workflowStart ? { workflowStart } : {}),
        variables: carriesVariables ? { ...validatedVariables } : undefined,
        // What goes to the server: none, one object or a list per kind
        ...payloadFieldsOf(selectedFile)
      },
      params,
      sendChatHistory,
      messageMetadata: {
        customResponseRenderer: app?.customResponseRenderer,
        outputFormat: selectedOutputFormat
      }
    };

    // If compare mode is active, broadcast to every panel; otherwise send through the regular chat
    if (compareModeActive) {
      compareViewRef.current?.sendMessage(messageStructure);
      setCompareSent(true);
    } else if (waitingPlanId && typed.trim() && !selectedFile && !startsWorkflow) {
      // A plan waits for approval: what the person writes is what they want
      // changed in it, not a new task that drops the plan.
      submitToolApproval(
        { interactionId: waitingPlanId, decision: 'changes', feedback: typed },
        clarificationParams()
      );
      voiceTurnSentRef.current = true;
    } else {
      sendChatMessage(messageStructure);
      setSentInChatId(chatId);
      // A goal goes with one message; the next one is a plain message again.
      if (sendsGoal) {
        setGoalActive(false);
        setGoalDoneWhen('');
      }
      adoptContainerProject();
      voiceTurnSentRef.current = true;
    }

    if (!leavesComposer) {
      setInput('');
      if (quote) setWorkspaceQuote(null);
      magicPromptHandler.resetMagicPrompt();
      fileUploadHandler.clearSelectedFile();
      fileUploadHandler.hideUploader();
    }
    // Clear pending variables ref after successful submission
    pendingVariablesRef.current = null;
    if (!leavesComposer) resentWorkflowRef.current = null;
    // Unpinned, the parameters make room for the conversation once sent.
    if (showVariablesPanel) variablesPanel.collapseAfterSend();
    return true;
  };

  // The first message of a form-started chat: the app's prompt, rendered with
  // the form's answers and, as {{content}}, text prefilled from the URL.
  const startFormMessage = showStartForm
    ? renderStartFormPrompt(
        app,
        resolveVariableValues(app, variables, currentLanguage),
        currentLanguage,
        input
      )
    : '';
  const handleStartFormSubmit = e => handleSubmit(e, startFormMessage);

  // Send a workflow's form as a message of this chat. The server starts the
  // workflow and its result is the answer.
  const sendWorkflow = start => handleSubmit({ preventDefault() {} }, null, start);
  const sendWorkflowForm = (workflow, inputs) =>
    sendWorkflow(chatStartOf(workflow, inputs, currentLanguage, t));

  // A filled-in form goes out as soon as its chat can send: with its model and
  // its checked scopes. Its answers are kept until the chat took them, and never
  // go to another chat.
  const waitingWorkflow = pendingWorkflow?.chatId === chatId ? pendingWorkflow : null;
  useEffect(() => {
    setPendingWorkflow(current => (current && current.chatId !== chatId ? null : current));
    setFormWorkflow(null);
  }, [chatId]);
  const waitingWorkflowText =
    (waitingWorkflow && transcriptionModel && t('pages.appChat.startForm.needsChatModel')) ||
    (waitingWorkflow?.status === 'held' && t('pages.appChat.startForm.notStarted')) ||
    null;
  useEffect(() => {
    if (waitingWorkflowText) announce(waitingWorkflowText);
  }, [waitingWorkflowText, announce]);
  const pendingWorkflowReady =
    waitingWorkflow?.status === 'ready' &&
    !transcriptionModel &&
    !fileUploadHandler.isAttachmentProcessing &&
    Boolean(app && selectedModel) &&
    !modelsLoading &&
    !hydrating &&
    !chatModeResolving &&
    !processing &&
    !integrationScopesLoading;
  const sendWorkflowRef = useRef(sendWorkflow);
  sendWorkflowRef.current = sendWorkflow;
  useEffect(() => {
    if (!pendingWorkflowReady) return;
    const { start } = pendingWorkflow;
    const settle = next =>
      setPendingWorkflow(current => (current?.start === start ? next(current) : current));
    settle(current => ({ ...current, status: 'sending' }));
    sendWorkflowRef
      .current(start)
      .catch(() => false)
      .then(sent => settle(current => (sent ? null : { ...current, status: 'held' })));
  }, [pendingWorkflowReady, pendingWorkflow]);

  const openChatIdRef = useRef(chatId);
  openChatIdRef.current = chatId;
  // `@workflow`: one with more than the text of a message opens its form.
  const openWorkflowForm = async item => {
    try {
      const workflow =
        item.kind === 'personal'
          ? { ...(await fetchUserWorkflow(item.id)).workflow, id: item.id }
          : item;
      if (!needsForm(workflow) || openChatIdRef.current !== chatId) return false;
      setFormWorkflow({ workflow });
      return true;
    } catch {
      return false; // The mention still starts it.
    }
  };
  // The answers of a form that waits, in its form again. Until it is sent, the
  // note above the message box keeps them.
  const editWorkflowStart = async ({ workflowStart: { workflowId, inputs } }) => {
    try {
      const workflow = workflowId.startsWith('uwf_')
        ? { ...(await fetchUserWorkflow(workflowId)).workflow, id: workflowId }
        : await fetchWorkflow(workflowId);
      if (openChatIdRef.current === chatId) setFormWorkflow({ workflow, inputs });
    } catch (error) {
      console.error('Failed to load the form of the workflow:', error);
    }
  };

  // Voice mode: a hands-free spoken conversation, a different way of talking to
  // this same chat. Not in compare mode (one turn, two models), on the start
  // form, with a transcription model (audio files only) or embedded in a host.
  const voiceAvailability = useVoiceModeAvailability(app);
  const voiceModeAllowed =
    voiceAvailability.available &&
    !embedded &&
    !compareModeActive &&
    !showStartForm &&
    !transcriptionModel;
  const voiceTurnSentRef = useRef(false);
  // A voice mode turn, spoken or typed into the dock: resolves to whether the
  // chat took it (a missing required variable, a recording in progress or a
  // running turn all turn it away).
  const sendVoiceTurn = async (text, { typed = false } = {}) => {
    voiceTurnSentRef.current = false;
    await handleSubmit({ preventDefault() {} }, null, {
      voiceText: text,
      typedInVoiceMode: typed
    });
    return voiceTurnSentRef.current;
  };

  // After connecting an integration from a Connect card, the browser comes
  // back here and the server continues the call that waited for the
  // connection, once (#3752). The chat sends no message of its own: only the
  // id of the stored call.
  useConnectResume({
    chatId,
    pendingConnect,
    // A turn sent before the chat has resolved its model goes out without a
    // `modelId` and the server refuses it (400). It also waits for the checked
    // scopes (a stored one the server no longer accepts would refuse it, and
    // the continuation is not repeated) and for the reopened chat's own settings
    // (its model and enabled integrations) to be applied.
    ready:
      !hydrating &&
      !modelsLoading &&
      Boolean(selectedModel) &&
      !integrationScopesLoading &&
      Boolean(chatSettings) === chatSettingsApplied,
    busy:
      processing ||
      compareIsProcessing ||
      isTranscribing ||
      isRecordingTranscription ||
      fileUploadHandler.isAttachmentProcessing,
    resume: request => submitConnectResume(request, clarificationParams({ sendChatHistory }))
  });
  // The answer to a question the app asked, spoken.
  const answerVoiceClarification = answer =>
    submitClarificationResponse(answer, clarificationParams({ voiceMode: true }));
  const voiceMode = useVoiceMode({
    availability: voiceAvailability,
    language: currentLanguage,
    messages,
    processing,
    clarificationPending,
    sendTurn: sendVoiceTurn,
    answerClarification: answerVoiceClarification,
    cancelGeneration,
    onEnded: reason => {
      if (reason === 'time-limit') {
        addSystemMessage(
          t('voiceMode.timeLimit', {
            defaultValue_one: 'Voice mode ended after {{count}} minute.',
            defaultValue_other: 'Voice mode ended after {{count}} minutes.',
            count: voiceAvailability.settings.maxSessionMinutes
          }),
          false
        );
      }
    }
  });
  // The app's question answered in the chat (an option, or Skip) while voice
  // mode is on: the continuation is a voice turn, read out like the rest.
  const onClarificationSubmitInChat = voiceMode.active
    ? voiceMode.answerInChat
    : handleClarificationSubmit;
  const onClarificationSkipInChat = voiceMode.active
    ? voiceMode.answerInChat
    : handleClarificationSkip;
  // Another chat or app is not the conversation voice mode was started in.
  const endVoiceMode = voiceMode.end;
  useEffect(() => {
    endVoiceMode('user');
  }, [chatId, appId, endVoiceMode]);

  // Function to reload the current app
  const clearAppCache = useCallback(() => {
    // Client-side caching for apps was removed; simply reload
    window.location.reload();
  }, []);

  const toggleConfig = () => {
    setShowConfig(!showConfig);
  };

  const toggleParameters = () => {
    // On desktop the parameters sit beside the chat: the header's toggle
    // collapses and expands that panel.
    if (window.innerWidth >= 768) {
      variablesPanel.toggleCollapsed();
      return;
    }
    // On mobile, prepare temp variables when opening
    if (!showParameters) {
      setTempVariables({ ...variables });
    }
    setShowParameters(!showParameters);
  };

  const handleParametersOk = () => {
    // Apply temp variables to actual variables
    setVariables({ ...tempVariables });
    setShowParameters(false);
  };

  const handleParametersCancel = () => {
    // Discard changes and close modal
    setTempVariables({});
    setShowParameters(false);
  };

  const handleTempVariableChange = newVariables => {
    setTempVariables(newVariables);
  };

  // Memoize localizedVariables calculation to prevent unnecessary work on every render
  const localizedVariables = useMemo(
    () => localizeVariables(app?.variables, currentLanguage),
    [app?.variables, currentLanguage]
  );

  // Initialize temp variables when variables change
  useEffect(() => {
    if (!showParameters) {
      setTempVariables({ ...variables });
    }
  }, [variables, showParameters]);

  // Voice mode takes the composer's place. The phone and the desktop layout
  // each mount a composer (one hidden by CSS), but the dock must exist once: its
  // keyboard listeners are on the window. `48rem` is Tailwind's `md`.
  const isDesktopLayout = useMediaQuery('(min-width: 48rem)');

  // The projects of the chat, for the composer's chips and project picker and for the
  // start form. Where the app takes no personal projects (switched off after
  // the chat began), none is shown: the answers do not use them, so chips
  // saying "in project X" would mislead. A chat is never moved into a
  // project once it exists.
  const projectContextOfChat =
    embedded || !appAllowsUserProjects(app)
      ? undefined
      : {
          chatId,
          stored: chatStoredServerSide,
          containerProjectId,
          value: attachedProjectIds,
          onChange: setAttachedProjectIds,
          disabled: processing || hydrating,
          // The project picker is only offered until the first message: after
          // that the chat's projects can only be reviewed (chips).
          started: messages.length > 0,
          attached: attachedProjects
        };

  // What the workspace pane's Files index lists: the chat's generated and
  // uploaded files, through the owner's routes.
  const workspaceFiles = useMemo(
    () => ({
      artifacts: chatId ? artifactSource : null,
      uploaded: chatId ? uploadedSource : null,
      mailAttach: mailAttachSource,
      zipName: conversationTitle || getLocalizedContent(app?.name, currentLanguage) || 'artifacts'
    }),
    [
      chatId,
      artifactSource,
      uploadedSource,
      mailAttachSource,
      conversationTitle,
      app?.name,
      currentLanguage
    ]
  );

  // "Ask about" / "Edit with AI" from the pane: the passage goes above the
  // composer, and the caret into it.
  const quoteIntoComposer = useCallback(quote => {
    setWorkspaceQuote(quote);
    requestAnimationFrame(() => {
      const composers = Array.from(
        document.querySelectorAll(
          '[data-workspace-composer] textarea, [data-f6-region="composer"] textarea'
        )
      );
      composers.find(element => element.offsetParent !== null)?.focus();
    });
  }, []);

  // The latest answer, for the full-screen composer dock: plain text, short.
  const latestAnswer = useMemo(() => {
    const last = [...messages].reverse().find(m => m.role === 'assistant' && !m.isGreeting);
    if (!last) return null;
    const text = String(typeof last.content === 'string' ? last.content : '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#>*_`[\]()|-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);
    return { text, streaming: Boolean(last.loading) };
  }, [messages]);

  // A message typed while iHub is working (#3191): read at the next step of the
  // running answer, or sent as the next message once it is done ('afterwards').
  // The field is emptied at once; a message that could not be sent comes back
  // into it (unless something new was typed meanwhile) and a toast says why.
  const handleSteer = async (text, mode) => {
    const runId = runningRunId;
    if (!runId || !text?.trim()) return;
    setInput('');
    const result = await steering.send(runId, text, mode);
    // Delivered, or another chat is on screen now: its input is not this text's place.
    if (result.delivered || result.chatLeft) return;
    // Something new was typed meanwhile: it stays, and the text comes back as a
    // notice with "Copy to input" instead of being lost.
    // The ref is set at once: a second refusal before the next render sees the
    // text back in the field and does not overwrite it.
    if (inputValueRef.current) steering.giveBack(text);
    else {
      inputValueRef.current = text;
      setInput(text);
    }
    showToast({
      id: `steer-not-sent-${Date.now()}`,
      tone: result.error ? 'danger' : 'info',
      text: result.error
        ? notSentText(t, result.error)
        : t(
            'chat.steer.answerFinished',
            'Not sent. The answer had already finished: press Send to send it as a new message.'
          )
    });
  };

  // Offered where the server says so, in the chat page only: not in a comparison,
  // not while a recording is transcribed.
  const whileRunning = composerWhileRunning({
    steeringEnabled,
    maySteer: steering.maySteer,
    compareModeActive,
    isTranscribing,
    runningRunId,
    clarificationPending,
    full: steering.full,
    onSteer: text => void handleSteer(text, 'steer'),
    onSendAfter: text => void handleSteer(text, 'afterwards')
  });

  // The questions and approvals of the newest answer's sub-agents, as a chip beside the composer.
  const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant' && !m.isGreeting);
  const subAgentCards = lastAssistant?.subAgentInteractions || [];
  const subAgentChip =
    subAgentCards.length > 0 ? <SubAgentWaitingChip cards={subAgentCards} /> : null;
  // The sub-agents a stop of the running answer stops too.
  const runningSubAgents = processing ? activeSubAgentCount(lastAssistant?.toolActivity) : 0;

  // What waits for the running answer and what was not delivered, inside the composer.
  const steeringWork =
    steeringEnabled && (steering.items.length > 0 || steering.dropped.length > 0) ? (
      <>
        <PendingWorkStrip
          items={steering.items}
          onAction={(action, item) => {
            if (action === 'remove') void steering.remove(item);
          }}
        />
        {steering.full && (
          <p className="mx-2 mt-1 text-xs text-amber-800 dark:text-amber-300">
            {t('chat.steer.full', '20 messages are waiting. Remove one or wait.')}
          </p>
        )}
        <DroppedMessageNotices
          items={steering.dropped}
          onCopy={(item, event) => {
            // The composer whose notice it was (the page's or the full-screen dock's).
            const field =
              event?.currentTarget?.closest?.('form')?.querySelector('textarea') ||
              inputRef.current;
            setInput(current => withCopiedText(current, item.text));
            steering.dismissDropped(item.id);
            setTimeout(() => field?.focus(), 0);
          }}
          onDismiss={steering.dismissDropped}
        />
      </>
    ) : null;
  // The follow-ups that wait in this chat (#3197): a chip each, cancelled by the owner.
  const followUpWork =
    followUps.items.length > 0 ? (
      <FollowUpStrip items={followUps.items} onCancel={followUps.cancel} />
    ) : null;
  // The sub-agents that work on after their answer: a chip each, stopped by the owner.
  const backgroundWork =
    backgroundSubAgents.items.length > 0 ? (
      <BackgroundSubAgentStrip
        items={backgroundSubAgents.items}
        onStop={backgroundSubAgents.stop}
      />
    ) : null;
  // Work until done, while no answer runs.
  const goalControl =
    goalRunsAvailable && !processing ? (
      <GoalComposerControl
        active={goalActive}
        onActiveChange={setGoalActive}
        doneWhen={goalDoneWhen}
        onDoneWhenChange={setGoalDoneWhen}
      />
    ) : null;
  const pendingWork =
    subAgentChip || steeringWork || followUpWork || backgroundWork || goalControl ? (
      <>
        {goalControl}
        {subAgentChip}
        <ComposerWorkStrip
          counts={{
            background: backgroundSubAgents.items.length,
            followUps: followUps.items.length,
            messages: steeringEnabled ? steering.items.length : 0
          }}
          // A message that was not delivered, or a full queue, must be seen.
          forceOpen={steeringEnabled && (steering.dropped.length > 0 || steering.full)}
        >
          {backgroundWork}
          {followUpWork}
          {steeringWork}
        </ComposerWorkStrip>
      </>
    ) : null;

  // `own`: the full-screen dock's composer. It mounts and unmounts with the dock, so
  // it must not take the page's `inputRef` / `formRef`: React would leave them null
  // when it goes, and every `formRef.current.requestSubmit()` (resend, auto-send)
  // would then do nothing.
  const renderComposer = ({ own = false } = {}) => {
    const currentModel = models.find(m => m.id === selectedModel);

    // In compare mode, processing/cancel must reflect every panel — not the regular chat.
    // A running transcription also counts as "processing" so the Send button
    // becomes a Stop button that cancels it.
    const effectiveProcessing =
      (compareModeActive ? compareIsProcessing : processing) || isTranscribing;
    const effectiveCancel = isTranscribing
      ? cancelTranscription
      : compareModeActive
        ? () => compareViewRef.current?.cancelAll()
        : runningSubAgents > 0
          ? (...args) => {
              const count = runningSubAgents;
              cancelGeneration(...args);
              announce(t('chat.subAgent.stopped', { count }));
            }
          : cancelGeneration;

    const commonProps = {
      app,
      // A paused agent takes no message; the notice above says why.
      disabled: agentPaused,
      value: input,
      onChange: handleInputChange,
      onSubmit: handleSubmit,
      isProcessing: effectiveProcessing,
      onCancel: effectiveCancel,
      runningSubAgents: compareModeActive || isTranscribing ? 0 : runningSubAgents,
      // Dictation into the input field — nothing to type into while a
      // transcription model is selected.
      onVoiceInput: !transcriptionModel && isMicrophoneEnabled(app) ? handleVoiceInput : undefined,
      onVoiceCommand:
        !transcriptionModel && isMicrophoneEnabled(app) ? handleVoiceCommand : undefined,
      audioOnly: !compareModeActive && Boolean(transcriptionModel),
      // Voice mode: the waveform button next to Send.
      onVoiceMode: voiceModeAllowed ? voiceMode.toggle : undefined,
      voiceModeActive: voiceMode.active,
      // Record (separate from the dictation mic above): the recording goes to
      // the selected model, so only to one that takes audio.
      transcriptionRecordEnabled:
        !compareModeActive && (Boolean(transcriptionModel) || currentModel?.supportsAudio === true),
      // Not while a transcription finishes or an answer streams — except to
      // stop the recording that is running.
      onRecordTranscription:
        isTranscribing || (processing && !isRecordingTranscription)
          ? undefined
          : handleRecordTranscription,
      isRecordingTranscription,
      recordTranscriptionElapsed: recordElapsed,
      onFileSelect: chatFileUploads.handleFileSelect,
      // The phone and the desktop layout each mount a composer, hidden by CSS
      // only: all of them have to know that an attachment is being processed
      isAttachmentProcessing: fileUploadHandler.isAttachmentProcessing,
      onAttachmentProcessingChange: fileUploadHandler.setAttachmentProcessing,
      onAttachIFinder: ifinderAttach.available ? ifinderAttach.open : undefined,
      // An image goes to the server for text recognition where the app's chats use it (#3986)
      uploadConfig: fileUploadHandler.createUploadConfig(app, currentModel, {
        recognizeImages: chatFileUploads.recognizesImages,
        recognizedImageTypes: chatFileUploads.recognizedImageTypes
      }),
      // While recording, Send stops the recording and sends it — with or
      // without anything typed.
      allowEmptySubmit:
        app?.allowEmptyContent ||
        fileUploadHandler.selectedFile !== null ||
        isRecordingTranscription,
      inputRef: own ? undefined : inputRef,
      formRef: own ? undefined : formRef,
      selectedFile: fileUploadHandler.selectedFile,
      showUploader: fileUploadHandler.showUploader,
      onToggleUploader: fileUploadHandler.toggleUploader,
      magicPromptEnabled: featureFlags.isAppFeatureEnabled(app, 'magicPrompt.enabled', false),
      onMagicPrompt: handleMagicPrompt,
      showUndoMagicPrompt: magicPromptHandler.showUndoMagicPrompt,
      onUndoMagicPrompt: handleUndoMagicPrompt,
      magicPromptLoading: magicPromptHandler.magicLoading,
      enabledTools: effectiveEnabledTools,
      onEnabledToolsChange: toolsFeatureEnabled ? setEnabledTools : undefined,
      websearchEnabled,
      onWebsearchEnabledChange: app?.websearch?.enabled ? setWebsearchEnabled : undefined,
      subAgentsEnabled,
      onSubAgentsEnabledChange: subAgentsOffered ? setSubAgentsEnabled : undefined,
      integrationScopes: composerScopeOptions,
      onIntegrationScopeChange: setIntegrationScope,
      attachedSearches: attachedSearchChips,
      onRemoveAttachedSearch: removeIntegrationSearch,
      // The project the chat runs in (started from the project page) and the
      // ones it draws on, chosen in the project picker. A chat is never moved into a
      // project once it exists.
      projectContext: projectContextOfChat,
      // Ephemeral chat toggle (rendered next to the send button)
      // Only where there is a history to keep a chat in: without one every
      // chat is temporary already, and the toggle would change nothing.
      // What the toggle shows: the open chat's own state once it has started.
      ephemeral: chatPersistence && (chatStarted ? chatTemporary : ephemeral),
      deletesAt: chatDeletesAt,
      onEphemeralChange: chatPersistence ? handleEphemeralChange : undefined,
      // Image generation props
      model: currentModel,
      imageAspectRatio,
      imageQuality,
      onImageAspectRatioChange: setImageAspectRatio,
      onImageQualityChange: setImageQuality,
      // Skills in the `/` picker: a picked skill goes into the text as
      // `/<skill-name> ` and the server activates it from the message.
      skillsSlashEnabled:
        featureFlags.isEnabled('skills', false) &&
        appSkillsEnabled &&
        ((Array.isArray(app?.skills) && app.skills.length > 0) || personalSkillsAvailable),
      // Clarification state
      clarificationPending,
      // Document token size warning
      fileTokenWarning,
      // Conversation so far + the history toggle, so the context-window
      // indicator reflects everything the next turn will send — not just the
      // pending message (issue #2283).
      messages,
      chatId,
      sendChatHistory,
      // A passage quoted from the workspace pane, sent with the next message.
      quote: workspaceQuote,
      onRemoveQuote: () => setWorkspaceQuote(null),
      // A message while iHub is working (#3191): only here, and only when the
      // server says this person may send into the running answer.
      whileRunning,
      pendingWork
    };

    // Always use ChatInput (which now has the NextGen design with model selector)
    return (
      <>
        <AiAcknowledgementNote />
        <AgentPausedNotice paused={app?.agent?.paused} className="mb-3" />
        {showFormMissing && (
          <p className="mb-3 text-center text-sm text-fg-muted">
            {t('pages.appChat.startForm.workflowUnavailable')}
          </p>
        )}
        {waitingWorkflowText && (
          <WaitingWorkflowNote
            text={waitingWorkflowText}
            needsChatModel={Boolean(transcriptionModel)}
            onStart={() => setPendingWorkflow({ ...waitingWorkflow, status: 'ready' })}
            // A workflow without inputs has no form to edit.
            onEdit={
              waitingWorkflow.start.workflowStart
                ? () => void editWorkflowStart(waitingWorkflow.start)
                : undefined
            }
            onDiscard={() => setPendingWorkflow(null)}
          />
        )}
        <ChatInput
          {...commonProps}
          // `@agent`: hand the chat over to the agent, with what was typed as its task.
          onHandOffToAgent={
            canHandOff ? (agentId, task) => setHandoffStart({ agentId, task }) : undefined
          }
          // Not in a comparison, for a transcription model or while an answer is
          // written: there, `@workflow` stays text.
          onOpenWorkflowForm={
            compareModeActive || transcriptionModel || processing ? undefined : openWorkflowForm
          }
          models={models}
          selectedModel={selectedModel}
          onModelChange={setSelectedModel}
          currentLanguage={currentLanguage}
          showModelSelector={!compareModeActive && modelSelectionAllowed}
          compact={composerCompact}
          // AI disclaimer shares the tight line below the input with the
          // ephemeral toggle; shown after the first submitted message.
          disclaimer={messages.length > 0 ? <AIDisclaimerBanner /> : null}
          // The usage guide: one control, in the same place in every state,
          // bottom left under the input, opposite the incognito toggle.
          leadingAction={renderUsageGuideButton()}
          // The guide is a modal dialog: an answer that finishes while it is open
          // must not move the focus to the composer behind it.
          // A host that keeps the focus (a restart after the app editor saved) holds it
          // back until the first message; a host that decides when the chat has loaded
          // (`focusComposerOnStart` as a function) is asked then.
          autoFocusSuspended={
            usageGuideViewerOpen || (messages.length === 0 && holdStartFocus(focusComposerOnStart))
          }
        />
      </>
    );
  };

  // The chat of the full-screen workspace pane: the composer dock, bound to the
  // same draft as the chat's own composer. Swappable for a chat column (§12 Q1).
  const renderComposerDock = dock => (
    <ComposerDock {...dock} composer={renderComposer({ own: true })} latest={latestAnswer} />
  );

  // Helper function to render the appropriate chat input component. `layout`
  // names the layout it is rendered in ('mobile' / 'desktop'), or none where
  // there is only one.
  const renderChatInput = layout => {
    const showDock = voiceMode.active && (!layout || (layout === 'desktop') === isDesktopLayout);
    return (
      <>
        {/* Always the same wrapper, so the composer is never remounted: its
            draft, menus and an attachment still being processed survive voice
            mode. `contents` adds no box while it shows. */}
        <div className="contents" hidden={voiceMode.active} inert={voiceMode.active}>
          {/* In a comparison, "Send masked" keeps its values for the comparison. */}
          <BrowserMaskScopeContext value={compareModeActive ? compareMaskScope : chatId || null}>
            {renderComposer()}
          </BrowserMaskScopeContext>
        </div>
        {showDock && (
          // The dock types into the composer's draft: what is typed stays when
          // voice mode ends, and a draft from before shows up in the dock.
          <VoiceModeDock voiceMode={voiceMode} value={input} onChange={setInput} />
        )}
      </>
    );
  };

  // The start form, for a new chat — or, below the compare panels' model
  // pickers, for a new comparison, which it is then sent to as a whole.
  const renderStartForm = () => {
    // A chat of unknown mode shows nothing, and a stored one its transcript
    // first — see renderStartupState. Compare panels never load anything.
    if (!compareModeActive && chatModeResolving) return null;
    if (!compareModeActive && hydrating) {
      return <LoadingSpinner message={t('pages.appChat.loadingChat', 'Loading chat...')} />;
    }
    return (
      <div className="min-h-full flex items-center justify-center p-4">
        <div className="w-full max-w-2xl">
          <AiFirstTurnNotice app={app} />
          <AgentPausedNotice paused={app?.agent?.paused} className="my-3" />
          {workflowFormActive ? (
            startFormWorkflow.workflow ? (
              <Suspense fallback={<LoadingSpinner message={t('app.loading')} />}>
                <WorkflowStartForm
                  workflow={startFormWorkflow.workflow}
                  submitLabel={app?.startForm?.submitLabel}
                  onSubmit={inputs => void sendWorkflowForm(startFormWorkflow.workflow, inputs)}
                  disabled={
                    agentPaused || processing || !selectedModel || Boolean(transcriptionModel)
                  }
                  errorMessage={
                    transcriptionModel
                      ? t('pages.appChat.startForm.needsChatModel')
                      : messages.filter(m => m.role === 'system' && m.error).at(-1)?.content || null
                  }
                  usageGuideAction={renderUsageGuideButton()}
                />
              </Suspense>
            ) : (
              <LoadingSpinner message={t('app.loading')} />
            )
          ) : (
            <ChatStartForm
              app={app}
              localizedVariables={localizedVariables}
              variables={variables}
              onVariablesChange={setVariables}
              message={input}
              onMessageChange={setInput}
              uploadConfig={fileUploadHandler.createUploadConfig(
                app,
                models.find(m => m.id === selectedModel),
                {
                  recognizeImages: chatFileUploads.recognizesImages,
                  recognizedImageTypes: chatFileUploads.recognizedImageTypes
                }
              )}
              selectedFile={fileUploadHandler.selectedFile}
              onFileSelect={chatFileUploads.handleFileSelect}
              isAttachmentProcessing={fileUploadHandler.isAttachmentProcessing}
              onAttachmentProcessingChange={fileUploadHandler.setAttachmentProcessing}
              onSubmit={handleStartFormSubmit}
              canSubmit={
                !agentPaused &&
                (startFormMessage.trim() !== '' ||
                  fileUploadHandler.selectedFile !== null ||
                  app?.allowEmptyContent === true)
              }
              isProcessing={
                (compareModeActive ? compareIsProcessing : processing) || isTranscribing
              }
              welcomeMessage={welcomeMessage}
              errorMessage={
                messages.filter(m => m.role === 'system' && m.error).at(-1)?.content || null
              }
              // The first message picks its model here, as the composer would;
              // a comparison has a picker per panel instead.
              models={compareModeActive ? null : models}
              selectedModel={selectedModel}
              onModelChange={setSelectedModel}
              showModelSelector={modelSelectionAllowed}
              usageGuideAction={renderUsageGuideButton()}
              currentLanguage={currentLanguage}
            />
          )}
        </div>
      </div>
    );
  };

  if (loading) {
    return <LoadingSpinner message={t('app.loading')} />;
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-screen">
        <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded-lg max-w-md">
          <p className="font-bold">{t('pages.appChat.errorTitle', 'Error')}</p>
          <p>{error}</p>
          <button
            onClick={clearAppCache}
            className="mt-3 bg-red-500 hover:bg-red-600 text-white font-bold py-2 px-4 rounded-sm"
          >
            {t('pages.appChat.clearCache', 'Clear Cache & Reload')}
          </button>
        </div>
      </div>
    );
  }

  return (
    // The values "Send masked" kept in this tab belong to this chat (#4434 Q5).
    <BrowserMaskScopeContext value={chatId || null}>
      <ChatFilesContext.Provider value={filesContext}>
        <ArtifactViewerHost
          messages={messages}
          chatId={chatId}
          inline
          // The admin test panel is far narrower than the viewport: never split there.
          forceSheet={embedded}
          controllerRef={workspaceRef}
          onOpenChange={setWorkspaceOpen}
          files={workspaceFiles}
          onQuote={quoteIntoComposer}
          // An HTML artifact's `sendPrompt` posts like an MCP App view's follow-up message.
          promptHost={mcpAppHost}
          renderFullScreenChat={renderComposerDock}
          onShare={
            artifactSharingEnabled && chatShareReady && chatId
              ? artifact => setSharingArtifact(artifact)
              : null
          }
          onUseInApp={artifactReuse.onUseInApp}
          onCopyToProject={artifactReuse.onCopyToProject}
          diagramEditor={diagramEditor}
          newTabUrl={artifact =>
            chatId
              ? `/artifacts/${encodeURIComponent(chatId)}/${encodeURIComponent(artifact.id)}`
              : null
          }
        >
          <div className="flex flex-col flex-1 h-full max-h-full min-h-0 overflow-hidden px-4 md:px-6 pt-2 sm:pt-4 pb-2">
            {/* Shared App Header */}
            <SharedAppHeader
              app={app}
              appId={appId}
              chatId={chatId}
              mode="chat"
              messages={messages}
              variables={variables}
              onClearChat={clearChat}
              currentLanguage={currentLanguage}
              models={models}
              styles={styles}
              selectedModel={selectedModel}
              selectedStyle={selectedStyle}
              selectedOutputFormat={selectedOutputFormat}
              sendChatHistory={sendChatHistory}
              thinkingEnabled={thinkingEnabled}
              thinkingLevel={thinkingLevel}
              thinkingThoughts={thinkingThoughts}
              enabledTools={effectiveEnabledTools}
              imageAspectRatio={imageAspectRatio}
              imageQuality={imageQuality}
              onModelChange={setSelectedModel}
              onStyleChange={setSelectedStyle}
              onOutputFormatChange={setSelectedOutputFormat}
              onSendChatHistoryChange={setSendChatHistory}
              onThinkingEnabledChange={setThinkingEnabled}
              onThinkingLevelChange={setThinkingLevel}
              onThinkingThoughtsChange={setThinkingThoughts}
              onEnabledToolsChange={setEnabledTools}
              onImageAspectRatioChange={setImageAspectRatio}
              onImageQualityChange={setImageQuality}
              showConfig={showConfig}
              onToggleConfig={toggleConfig}
              onToggleParameters={toggleParameters}
              showParameters={window.innerWidth >= 768 ? !variablesPanel.collapsed : showParameters}
              hideParametersButton={!showVariablesPanel}
              onShare={() => setShowShare(true)}
              showShareButton={(shareEnabled && !agentRoute) || chatShareReady}
              onOpenArtifacts={() => workspaceRef.current?.openFiles()}
              showArtifactsButton={filesDrawerAvailable}
              chatStored={chatStoredServerSide && !embedded}
              onChatDeleted={leaveDeletedChat}
              // Hand the chat over to an agent: a stored chat with something in it.
              onHandOff={canHandOff ? () => setHandoffStart({}) : undefined}
              showSourcesButton={filesDrawerAvailable}
              sourcesOpen={workspaceOpen}
              onToggleSources={() => workspaceRef.current?.toggleFiles('sources')}
              conversationTitle={conversationTitle || storedChatTitle}
              showCompareModeToggle={compareModeFeatureEnabled && chatModels.length >= 2}
              compareModeActive={compareModeActive}
              onCompareModeChange={changeCompareMode}
              compareModeDisabled={processing || compareIsProcessing}
              showBackButton={!embedded}
              showEditAppButton={!embedded && !agentRoute}
              onOpenCanvas={embedded ? () => openInNewTab(`/apps/${appId}/canvas`) : undefined}
            />

            <PersonalAppNotice app={app} />
            <AgentChatLine app={app} handoff={chatHandoff} />

            {chatOrigin?.createdVia === 'scheduled-task' && (
              <ScheduledRunBanner origin={chatOrigin} onRunChanged={reloadScheduledRunChat} />
            )}

            {showVariablesPanel && showParameters && (
              <div
                role="presentation"
                className="md:hidden fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
                onClick={e => {
                  // Close modal when clicking backdrop
                  if (e.target === e.currentTarget) {
                    handleParametersCancel();
                  }
                }}
              >
                <div className="w-full bg-white dark:bg-gray-800 rounded-lg max-h-[90vh] overflow-hidden flex flex-col shadow-xl">
                  <div className="flex justify-between items-center p-4 border-b dark:border-gray-700 shrink-0">
                    <h3 className="font-medium text-gray-900 dark:text-gray-100">
                      {t('pages.appChat.inputParameters')}
                    </h3>
                    <button
                      onClick={handleParametersCancel}
                      className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 p-1"
                    >
                      <Icon name="close" size="lg" className="text-current" />
                    </button>
                  </div>
                  <div className="p-4 overflow-y-auto flex-1">
                    <InputVariables
                      variables={tempVariables}
                      setVariables={handleTempVariableChange}
                      localizedVariables={localizedVariables}
                    />
                  </div>
                  <div className="flex gap-3 p-4 border-t dark:border-gray-700 bg-gray-50 dark:bg-gray-900 shrink-0">
                    <button
                      onClick={handleParametersCancel}
                      className="flex-1 px-4 py-2 text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 font-medium"
                    >
                      {t('common.cancel', 'Cancel')}
                    </button>
                    <button
                      onClick={handleParametersOk}
                      className="flex-1 px-4 py-2 text-white bg-action rounded-lg hover:bg-action-hover font-medium"
                    >
                      {t('common.ok', 'OK')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Embedded, the chat sits in a panel far narrower than the viewport its
          breakpoints measure, so the input variables stack above it instead of
          taking a side column. */}
            {/* The workspace pane shares the area under the app header with the chat:
            the header keeps the full width, the pane is part of the app. */}
            <WorkspaceLayout className="gap-2 [&>section]:rounded-lg [&>section]:border [&>section]:border-gray-200 dark:[&>section]:border-gray-700">
              <div
                className={`flex flex-col flex-1 gap-4 overflow-hidden mx-auto w-full ${embedded ? '' : 'md:flex-row'}`}
              >
                {/* `data-voice-scope`: where the voice dock looks for the answer it
            reads out, to mark the part still to be said (read-along). */}
                <div
                  data-voice-scope
                  className={`relative flex flex-col max-w-6xl mx-auto w-full ${embedded ? 'flex-1 min-h-0' : 'h-full'}`}
                >
                  {compareModeActive ? (
                    /* Compare Mode View */
                    <>
                      <div className="flex-1 min-h-0 overflow-hidden">
                        <CompareModeView
                          ref={compareViewRef}
                          maskScope={compareMaskScope}
                          app={app}
                          appId={appId}
                          models={chatModels}
                          currentLanguage={currentLanguage}
                          outputFormat={selectedOutputFormat}
                          sendChatHistory={sendChatHistory}
                          onPanelProcessingChange={handlePanelProcessingChange}
                          onMessageComplete={handleMessageComplete}
                          onOpenInCanvas={handleOpenInCanvas}
                          canvasEnabled={app?.features?.canvas === true}
                          onClarificationSubmit={onClarificationSubmitInChat}
                          onClarificationSkip={onClarificationSkipInChat}
                          onToolApproval={handleToolApproval}
                          onSendRefused={restoreRefusedSend}
                          onOpenSourceInApp={handleOpenSourceInApp}
                          linkPath={appPagePath}
                          startForm={showStartForm ? renderStartForm() : null}
                        />
                      </div>
                      {!showStartForm && (
                        <div className="shrink-0 px-4 pt-2">
                          <div className="w-full max-w-3xl mx-auto">{renderChatInput()}</div>
                        </div>
                      )}
                    </>
                  ) : showStartForm ? (
                    /* Start form, in place of the transcript and the composer */
                    <div className="flex-1 min-h-0 overflow-y-auto">
                      {projectContextOfChat?.containerProjectId && (
                        <div className="w-full max-w-3xl mx-auto px-4 pt-2">
                          <ChatProjectChips projectContext={projectContextOfChat} />
                        </div>
                      )}
                      {renderStartForm()}
                    </div>
                  ) : shouldCenterInput ? (
                    /* Centered layout for example prompts */
                    <>
                      {/* Mobile layout: content centers, input at bottom */}
                      <div className="flex flex-col h-full md:hidden">
                        <div className="flex-1 overflow-hidden flex flex-col">
                          {messages.length > 0 ? (
                            <div className="w-full h-full overflow-y-auto flex flex-col">
                              <ChatMessageList
                                scheduleEnabledTools={effectiveEnabledTools}
                                scheduleIntegrationScopes={integrationScopes}
                                scheduleWebsearchEnabled={
                                  app?.websearch?.enabled ? websearchEnabled : null
                                }
                                messages={messages}
                                mcpAppHost={mcpAppHost}
                                outputFormat={selectedOutputFormat}
                                onDelete={deleteMessage}
                                onEdit={handleEditMessage}
                                onResend={handleResendMessage}
                                onResendWithModel={handleResendWithModel}
                                // Editing starts a typed run voice mode knows nothing about.
                                editable={!voiceMode.active}
                                appId={appId}
                                chatId={chatId}
                                modelId={selectedModel}
                                onOpenInCanvas={handleOpenInCanvas}
                                onSaveAsPrompt={handleSaveAsPrompt}
                                onSaveAsSkill={handleSaveAsSkill}
                                onUseAnswerInApp={artifactReuse.onUseAnswerInApp}
                                canvasEnabled={app?.features?.canvas === true}
                                app={app}
                                models={models}
                                onClarificationSubmit={onClarificationSubmitInChat}
                                onClarificationSkip={onClarificationSkipInChat}
                                onToolApproval={handleToolApproval}
                                onOpenSourceInApp={handleOpenSourceInApp}
                                linkPath={appPagePath}
                              />
                            </div>
                          ) : (
                            <div className="w-full h-full overflow-y-auto">
                              <div className="min-h-full flex items-center justify-center p-4">
                                <div className="w-full max-w-3xl">
                                  {renderStartupState(
                                    app,
                                    welcomeMessage,
                                    handleStarterPromptClick,
                                    hydrating,
                                    chatModeResolving,
                                    t,
                                    usageGuide.available ? showUsageGuide : undefined
                                  )}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="shrink-0 px-4 pt-2">
                          <div className="w-full max-w-3xl mx-auto">
                            {renderChatInput('mobile')}
                          </div>
                        </div>
                      </div>

                      {/* Desktop layout: everything centered together */}
                      <div className="hidden md:flex md:flex-col md:h-full md:items-center md:justify-center">
                        <div className="w-full max-w-3xl">
                          {messages.length > 0 ? (
                            <div className="mb-8">
                              <ChatMessageList
                                scheduleEnabledTools={effectiveEnabledTools}
                                scheduleIntegrationScopes={integrationScopes}
                                scheduleWebsearchEnabled={
                                  app?.websearch?.enabled ? websearchEnabled : null
                                }
                                messages={messages}
                                mcpAppHost={mcpAppHost}
                                outputFormat={selectedOutputFormat}
                                onDelete={deleteMessage}
                                onEdit={handleEditMessage}
                                onResend={handleResendMessage}
                                onResendWithModel={handleResendWithModel}
                                // Editing starts a typed run voice mode knows nothing about.
                                editable={!voiceMode.active}
                                appId={appId}
                                chatId={chatId}
                                modelId={selectedModel}
                                onOpenInCanvas={handleOpenInCanvas}
                                onSaveAsPrompt={handleSaveAsPrompt}
                                onSaveAsSkill={handleSaveAsSkill}
                                onUseAnswerInApp={artifactReuse.onUseAnswerInApp}
                                canvasEnabled={app?.features?.canvas === true}
                                app={app}
                                models={models}
                                onClarificationSubmit={onClarificationSubmitInChat}
                                onClarificationSkip={onClarificationSkipInChat}
                                onToolApproval={handleToolApproval}
                                onOpenSourceInApp={handleOpenSourceInApp}
                                linkPath={appPagePath}
                              />
                            </div>
                          ) : (
                            <div className="mb-8">
                              {renderStartupState(
                                app,
                                welcomeMessage,
                                handleStarterPromptClick,
                                hydrating,
                                chatModeResolving,
                                t,
                                usageGuide.available ? showUsageGuide : undefined
                              )}
                            </div>
                          )}
                          <div>{renderChatInput('desktop')}</div>
                        </div>
                      </div>
                    </>
                  ) : (
                    /* Standard layout for normal chat and starter prompts */
                    <>
                      {/* Mobile layout: content scrollable, input at bottom */}
                      <div className="relative flex flex-col h-full md:hidden">
                        <div className="flex-1 overflow-hidden flex flex-col">
                          <ChatMessageList
                            scheduleEnabledTools={effectiveEnabledTools}
                            scheduleIntegrationScopes={integrationScopes}
                            scheduleWebsearchEnabled={
                              app?.websearch?.enabled ? websearchEnabled : null
                            }
                            messages={messages}
                            mcpAppHost={mcpAppHost}
                            outputFormat={selectedOutputFormat}
                            onDelete={deleteMessage}
                            onEdit={handleEditMessage}
                            onResend={handleResendMessage}
                            onResendWithModel={handleResendWithModel}
                            // Editing starts a typed run voice mode knows nothing about.
                            editable={!voiceMode.active}
                            appId={appId}
                            chatId={chatId}
                            modelId={selectedModel}
                            starterPrompts={app?.starterPrompts || []}
                            onSelectPrompt={handleStarterPromptClick}
                            welcomeMessage={welcomeMessage}
                            showCenteredInput={shouldCenterInput}
                            onOpenInCanvas={handleOpenInCanvas}
                            onSaveAsPrompt={handleSaveAsPrompt}
                            onSaveAsSkill={handleSaveAsSkill}
                            onUseAnswerInApp={artifactReuse.onUseAnswerInApp}
                            canvasEnabled={app?.features?.canvas === true}
                            app={app}
                            models={models}
                            onClarificationSubmit={onClarificationSubmitInChat}
                            onClarificationSkip={onClarificationSkipInChat}
                            onToolApproval={handleToolApproval}
                            onOpenSourceInApp={handleOpenSourceInApp}
                            linkPath={appPagePath}
                          />
                        </div>
                        {/* Floats over the transcript, which scrolls behind it. */}
                        <FloatingComposer>{renderChatInput('mobile')}</FloatingComposer>
                      </div>

                      {/* Desktop layout: the transcript fills the column, the composer floats over it */}
                      <div className="relative hidden md:flex md:flex-col md:h-full">
                        <ChatMessageList
                          scheduleEnabledTools={effectiveEnabledTools}
                          scheduleIntegrationScopes={integrationScopes}
                          scheduleWebsearchEnabled={
                            app?.websearch?.enabled ? websearchEnabled : null
                          }
                          messages={messages}
                          mcpAppHost={mcpAppHost}
                          outputFormat={selectedOutputFormat}
                          onDelete={deleteMessage}
                          onEdit={handleEditMessage}
                          onResend={handleResendMessage}
                          onResendWithModel={handleResendWithModel}
                          // Editing starts a typed run voice mode knows nothing about.
                          editable={!voiceMode.active}
                          appId={appId}
                          chatId={chatId}
                          modelId={selectedModel}
                          starterPrompts={app?.starterPrompts || []}
                          onSelectPrompt={handleStarterPromptClick}
                          welcomeMessage={welcomeMessage}
                          showCenteredInput={shouldCenterInput}
                          onOpenInCanvas={handleOpenInCanvas}
                          onSaveAsPrompt={handleSaveAsPrompt}
                          onSaveAsSkill={handleSaveAsSkill}
                          onUseAnswerInApp={artifactReuse.onUseAnswerInApp}
                          canvasEnabled={app?.features?.canvas === true}
                          app={app}
                          models={models}
                          onClarificationSubmit={onClarificationSubmitInChat}
                          onClarificationSkip={onClarificationSkipInChat}
                          onToolApproval={handleToolApproval}
                          onOpenSourceInApp={handleOpenSourceInApp}
                          linkPath={appPagePath}
                        />

                        {/* The composer shares the messages' reading column. */}
                        <FloatingComposer>{renderChatInput('desktop')}</FloatingComposer>
                      </div>
                    </>
                  )}
                </div>

                {showVariablesPanel && (
                  <VariablesPanel
                    variables={variables}
                    setVariables={setVariables}
                    localizedVariables={localizedVariables}
                    stacked={embedded}
                    collapsed={variablesPanel.collapsed}
                    pinned={variablesPanel.pinned}
                    onToggleCollapsed={variablesPanel.toggleCollapsed}
                    onTogglePinned={variablesPanel.togglePinned}
                  />
                )}
              </div>
            </WorkspaceLayout>
            {promptDraft && (
              <Suspense fallback={null}>
                <PromptEditorModal
                  initial={promptDraft}
                  onClose={() => setPromptDraft(null)}
                  onSaved={() => {
                    setPromptDraft(null);
                    setPromptSavedNotice(true);
                    setTimeout(() => setPromptSavedNotice(false), 3000);
                  }}
                />
              </Suspense>
            )}
            {promptSavedNotice && (
              <div
                role="status"
                className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-md bg-gray-900 text-white text-sm px-4 py-2 shadow-lg"
              >
                {t('prompts.notices.savedToLibrary', 'Saved to your prompts')}
              </div>
            )}
            {skillDraft && (
              <Suspense fallback={null}>
                <SkillEditorModal
                  initial={skillDraft}
                  onClose={() => setSkillDraft(null)}
                  onSaved={saved => {
                    setSkillDraft(null);
                    setSavedSkillName(saved?.name || skillDraft.name);
                  }}
                />
              </Suspense>
            )}
            {savedSkillName && (
              <div
                role="status"
                className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-md bg-gray-900 text-white text-sm px-4 py-2 shadow-lg"
              >
                {t('skills.notices.savedFromChat', {
                  defaultValue: 'Saved to your skills. Type /{{name}} in a chat to use it.',
                  name: savedSkillName
                })}
              </div>
            )}
            {/* Mounted while the app has a guide and opened by state, like the other
          dialogs, so its focus trap sees the open transition. */}
            {ifinderAttach.mounted && (
              <Suspense fallback={null}>
                <IFinderChatAttachDialog
                  isOpen={ifinderAttach.isOpen}
                  onClose={ifinderAttach.close}
                  destination={ifinderAttach.destination}
                  userId={ifinderAttach.userId}
                />
              </Suspense>
            )}
            {usageGuide.available && (
              <Suspense fallback={null}>
                <UsageGuideDialog
                  isOpen={usageGuideViewerOpen}
                  question={usageGuide.question}
                  content={usageGuide.content}
                  onClose={() => setUsageGuideViewerOpen(false)}
                />
              </Suspense>
            )}
            {artifactReuse.elements}
            {sharingArtifact && (
              <ArtifactShareDialog
                isOpen
                onClose={() => setSharingArtifact(null)}
                chatId={chatId}
                artifact={{ id: sharingArtifact.id, name: sharingArtifact.name }}
              />
            )}
            {formWorkflow && (
              <Suspense fallback={null}>
                <StartWorkflowModal
                  workflow={formWorkflow.workflow}
                  inputs={formWorkflow.inputs}
                  isOpen
                  modelChoice={false}
                  onClose={() => setFormWorkflow(null)}
                  startRequest={async inputs => ({ data: inputs })}
                  onStarted={inputs => {
                    setFormWorkflow(null);
                    setPendingWorkflow({
                      start: chatStartOf(formWorkflow.workflow, inputs, currentLanguage, t),
                      chatId,
                      status: 'ready'
                    });
                  }}
                />
              </Suspense>
            )}
            {handoffStart && chatId && (
              <HandoffDialog
                chatId={chatId}
                initialAgentId={handoffStart.agentId}
                initialTask={handoffStart.task}
                onClose={() => setHandoffStart(null)}
              />
            )}
            {showShare && (
              <ShareDialog
                isOpen={showShare}
                onClose={() => setShowShare(false)}
                appName={app?.name}
                chatShare={chatShareOffered ? { chatId, ready: chatShareReady } : null}
                // An agent is its owner's: a link to it would only answer
                // "not found" to anyone else.
                appLink={
                  shareEnabled && !agentRoute
                    ? {
                        appId,
                        // A link to the app points at the app, never at one stored
                        // chat: the recipient does not own it and could only ever
                        // get a 404 from it.
                        path: embedded
                          ? appPagePath
                          : routeChatId
                            ? window.location.pathname.replace(/\/c\/[^/]+$/, '')
                            : window.location.pathname,
                        params: {
                          model: selectedModel,
                          style: selectedStyle,
                          outfmt: selectedOutputFormat,
                          history: sendChatHistory,
                          prefill: prefillMessage,
                          ...Object.fromEntries(
                            Object.entries(variables).map(([k, v]) => [`var_${k}`, v])
                          )
                        }
                      }
                    : null
                }
              />
            )}
          </div>
        </ArtifactViewerHost>
      </ChatFilesContext.Provider>
    </BrowserMaskScopeContext>
  );
}

export default AppChat;
