// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState, useSyncExternalStore, Suspense } from 'react';
import {
  BrowserRouter,
  HashRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
  useNavigate,
  useParams
} from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import './App.css';
import { initializeBasePath, getBasePath } from './utils/runtimeBasePath';
import { isOutsideElementEmbed } from './utils/elementEmbed';
import { isTeamsEnvironment } from './utils/teamsEnvironment';
import lazyWithRetry from './utils/lazyWithRetry';
import Layout from './shared/components/Layout';
import AppsList from './features/apps/pages/AppsList';
import StartPage from './features/apps/pages/StartPage';
import PromptsList from './features/prompts/pages/PromptsList';
import AppRouterWrapper from './features/apps/components/AppRouterWrapper';
import LegacyTasksRedirect from './features/tasks/components/LegacyTasksRedirect';
import { useAgentsRouteState } from './features/agents/hooks/useAgentsAvailable';
const ChatHistoryPage = lazyWithRetry(() => import('./features/chat/pages/ChatHistoryPage'));
const SharedChatPage = lazyWithRetry(() => import('./features/chat/pages/SharedChatPage'));
const ArtifactPage = lazyWithRetry(() => import('./features/chat/pages/ArtifactPage'));
const TasksPage = lazyWithRetry(() => import('./features/tasks/pages/TasksPage'));
const ActivityPage = lazyWithRetry(() => import('./features/activity/pages/ActivityPage'));
const NotificationsPage = lazyWithRetry(
  () => import('./features/notifications/pages/NotificationsPage')
);
const AgentChatPage = lazyWithRetry(() => import('./features/agents/pages/AgentChatPage'));
const AgentsPage = lazyWithRetry(() => import('./features/agents/pages/AgentsPage'));
const AgentPage = lazyWithRetry(() => import('./features/agents/pages/AgentPage'));
const AgentEditorPage = lazyWithRetry(() => import('./features/agents/pages/AgentEditorPage'));
const TaskDetailPage = lazyWithRetry(() => import('./features/tasks/pages/TaskDetailPage'));
const TaskEditorPage = lazyWithRetry(() => import('./features/tasks/pages/TaskEditorPage'));
const ProjectsPage = lazyWithRetry(() => import('./features/projects/pages/ProjectsPage'));
const IFinderSearchPage = lazyWithRetry(
  () => import('./features/ifinder-search/IFinderSearchPage')
);
const ProjectPage = lazyWithRetry(() => import('./features/projects/pages/ProjectPage'));
const HelpPage = lazyWithRetry(() => import('./features/help/pages/HelpPage'));
// Lazy load workflow components
const WorkflowsPage = lazyWithRetry(() => import('./features/workflows/pages/WorkflowsPage'));
const SetupWizard = lazyWithRetry(() => import('./features/setup/SetupWizard'));
const WorkflowExecutionPage = lazyWithRetry(
  () => import('./features/workflows/pages/WorkflowExecutionPage')
);
const UserWorkflowEditorPage = lazyWithRetry(
  () => import('./features/workflows/pages/UserWorkflowEditorPage')
);
// Lazy load canvas (pulls in react-quill-new/ajv — vendor-forms chunk, ~370KB)
const AppCanvas = lazyWithRetry(() => import('./features/canvas/pages/AppCanvas'));
import NotFound from './pages/error/NotFound';
import LoadingSpinner from './shared/components/LoadingSpinner';
import Unauthorized from './pages/error/Unauthorized';
import Forbidden from './pages/error/Forbidden';
import ServerError from './pages/error/ServerError';
import UnifiedPage from './pages/UnifiedPage';
import LoginPage from './pages/LoginPage';
// Lazy load admin layout and overview
const AdminLayout = lazyWithRetry(() => import('./features/admin/components/AdminLayout'));
const AdminOverview = lazyWithRetry(() => import('./features/admin/pages/AdminOverview'));
// Lazy load admin Platform pages (dismantled from SystemPage)
const AdminSecurityPage = lazyWithRetry(() => import('./features/admin/pages/AdminSecurityPage'));
const AdminGuardrailsPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGuardrailsPage')
);
const AdminGuardrailEvaluationPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGuardrailEvaluationPage')
);
const AdminGuardrailEvalSetPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGuardrailEvalSetPage')
);
const AdminGuardrailEvalComparePage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGuardrailEvalComparePage')
);
const AdminGuardrailEvalRunPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGuardrailEvalRunPage')
);
const AdminGuardrailEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGuardrailEditPage')
);
const AdminArtifactsPage = lazyWithRetry(() => import('./features/admin/pages/AdminArtifactsPage'));
const AdminLimitsPage = lazyWithRetry(() => import('./features/admin/pages/AdminLimitsPage'));
const AdminEuAiActPage = lazyWithRetry(() => import('./features/admin/pages/AdminEuAiActPage'));
const AdminBackupPage = lazyWithRetry(() => import('./features/admin/pages/AdminBackupPage'));
const AdminUpdatesPage = lazyWithRetry(() => import('./features/admin/pages/AdminUpdatesPage'));
const AdminAdvancedPage = lazyWithRetry(() => import('./features/admin/pages/AdminAdvancedPage'));
// Lazy load admin components
const AdminUsageReports = lazyWithRetry(() => import('./features/admin/pages/AdminUsageReports'));
const AdminFeedbackPage = lazyWithRetry(() => import('./features/admin/pages/AdminFeedbackPage'));
const AdminAppsPage = lazyWithRetry(() => import('./features/admin/pages/AdminAppsPage'));
const AdminAppCreatePage = lazyWithRetry(() => import('./features/admin/pages/AdminAppCreatePage'));
const AdminAppEditPage = lazyWithRetry(() => import('./features/admin/pages/AdminAppEditPage'));
const AdminShortLinks = lazyWithRetry(() => import('./features/admin/pages/AdminShortLinks'));
const AdminShortLinkEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminShortLinkEditPage')
);
const AdminModelEditPage = lazyWithRetry(() => import('./features/admin/pages/AdminModelEditPage'));
const AdminModelsPage = lazyWithRetry(() => import('./features/admin/pages/AdminModelsPage'));
const AdminProvidersPage = lazyWithRetry(() => import('./features/admin/pages/AdminProvidersPage'));
const AdminModelRoutingPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminModelRoutingPage')
);
const AdminRoutingReviewsPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminRoutingReviewsPage')
);
const AdminProviderEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminProviderEditPage')
);
const AdminProviderCreatePage = lazyWithRetry(
  () => import('./features/admin/pages/AdminProviderCreatePage')
);
const AdminProviderConnectPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminProviderConnectPage')
);
const AdminPromptsPage = lazyWithRetry(() => import('./features/admin/pages/AdminPromptsPage'));
const AdminPromptEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminPromptEditPage')
);
const AdminSkillsPage = lazyWithRetry(() => import('./features/admin/pages/AdminSkillsPage'));
const AdminSkillEditPage = lazyWithRetry(() => import('./features/admin/pages/AdminSkillEditPage'));
const AdminAgentsPage = lazyWithRetry(() => import('./features/admin/pages/AdminAgentsPage'));
const AdminAgentPage = lazyWithRetry(() => import('./features/admin/pages/AdminAgentPage'));
const AdminAgentChangesPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminAgentChangesPage')
);
const AdminAgentEditorPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminAgentEditorPage')
);
const AdminWorkflowsPage = lazyWithRetry(() => import('./features/admin/pages/AdminWorkflowsPage'));
const AdminWorkflowEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminWorkflowEditPage')
);
const WorkflowEditorPage = lazyWithRetry(() => import('./features/admin/pages/WorkflowEditorPage'));
const AdminWorkflowExecutionsPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminWorkflowExecutionsPage')
);
const AdminProjectsPage = lazyWithRetry(() => import('./features/admin/pages/AdminProjectsPage'));
const AdminProjectEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminProjectEditPage')
);
const AdminPagesPage = lazyWithRetry(() => import('./features/admin/pages/AdminPagesPage'));
const AdminPageEditPage = lazyWithRetry(() => import('./features/admin/pages/AdminPageEditPage'));
const AdminAuthPage = lazyWithRetry(() => import('./features/admin/pages/AdminAuthPage'));
const AdminOAuthPage = lazyWithRetry(() => import('./features/admin/pages/AdminOAuthPage'));
const AdminOAuthClientsPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminOAuthClientsPage')
);
const AdminOAuthClientEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminOAuthClientEditPage')
);
const AdminOAuthCimdClientEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminOAuthCimdClientEditPage')
);
const AdminOAuthConnectionsPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminOAuthConnectionsPage')
);
const AdminOAuthServerPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminOAuthServerPage')
);
const AdminUsersPage = lazyWithRetry(() => import('./features/admin/pages/AdminUsersPage'));
const AdminUserEditPage = lazyWithRetry(() => import('./features/admin/pages/AdminUserEditPage'));
const AdminUserViewPage = lazyWithRetry(() => import('./features/admin/pages/AdminUserViewPage'));
const AdminGroupsPage = lazyWithRetry(() => import('./features/admin/pages/AdminGroupsPage'));
const AdminGroupEditPage = lazyWithRetry(() => import('./features/admin/pages/AdminGroupEditPage'));
const AdminGovernancePage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGovernancePage')
);
const AdminGovernanceAccessPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGovernanceAccessPage')
);
const AdminGovernanceChatPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminGovernanceChatPage')
);
const AdminUICustomization = lazyWithRetry(
  () => import('./features/admin/pages/AdminUICustomization')
);
const AdminDisclaimerPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminDisclaimerPage')
);
const AdminLocalizationPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminLocalizationPage')
);
const AdminLoggingPage = lazyWithRetry(() => import('./features/admin/pages/AdminLoggingPage'));
const AdminVoiceInputPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminVoiceInputPage')
);
const AdminOpenSearchPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminOpenSearchPage')
);
const AdminTelemetryPage = lazyWithRetry(() => import('./features/admin/pages/AdminTelemetryPage'));
const AdminSystemResourcesPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminSystemResourcesPage')
);
const AdminScheduledTasksPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminScheduledTasksPage')
);
const AdminScheduleAssignmentEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminScheduleAssignmentEditPage')
);
const AdminRunsPage = lazyWithRetry(() => import('./features/admin/pages/AdminRunsPage'));
const AdminChatHistoryPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminChatHistoryPage')
);
const AdminFeaturesPage = lazyWithRetry(() => import('./features/admin/pages/AdminFeaturesPage'));
const AdminAnnouncementsPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminAnnouncementsPage')
);
const AdminAuditLogPage = lazyWithRetry(() => import('./features/admin/pages/AdminAuditLogPage'));
const AdminChangelogPage = lazyWithRetry(() => import('./features/admin/pages/AdminChangelogPage'));
const AdminDocsPage = lazyWithRetry(() => import('./features/admin/pages/AdminDocsPage'));
const AdminOfficeIntegrationPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminOfficeIntegrationPage')
);
const AdminBrowserExtensionPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminBrowserExtensionPage')
);
const AdminCopilotAgentPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminCopilotAgentPage')
);
const AdminNextcloudEmbedPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminNextcloudEmbedPage')
);
const AdminEmbedAuthPage = lazyWithRetry(() => import('./features/admin/pages/AdminEmbedAuthPage'));
const AdminInstallationPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminInstallationPage')
);
const AdminIntegrationBuilderPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminIntegrationBuilderPage')
);
const AdminIntegrationsPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminIntegrationsPage')
);
const AdminDocumentTemplatesPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminDocumentTemplatesPage')
);
const AdminDocumentTemplateEditPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminDocumentTemplateEditPage')
);
const AdminMarketplacePage = lazyWithRetry(
  () => import('./features/admin/pages/AdminMarketplacePage')
);
const AdminMarketplaceRegistriesPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminMarketplaceRegistriesPage')
);
const AdminMcpGatewayPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminMcpGatewayPage')
);
const AdminCredentialsPage = lazyWithRetry(
  () => import('./features/admin/pages/AdminCredentialsPage')
);
const IntegrationsPage = lazyWithRetry(() => import('./features/settings/pages/IntegrationsPage'));
const UsagePage = lazyWithRetry(() => import('./features/settings/pages/UsagePage'));
const PasswordPage = lazyWithRetry(() => import('./features/settings/pages/PasswordPage'));
const OcrPage = lazyWithRetry(() => import('./features/tools/pages/OcrPage'));
const JobListPage = lazyWithRetry(() => import('./features/tools/pages/JobListPage'));
// Personal apps: both pages are loaded lazily, so the builder components they
// share with the admin area do not grow the main bundle.
const UserAppCreatePage = lazyWithRetry(() => import('./features/apps/pages/UserAppCreatePage'));
const UserAppEditPage = lazyWithRetry(() => import('./features/apps/pages/UserAppEditPage'));
import AppProviders from './features/apps/components/AppProviders';
import UserAppsRoute from './features/apps/components/UserAppsRoute';
import { withSafeRoute } from './shared/components/SafeRoute';
import useSessionManagement from './shared/hooks/useSessionManagement';
import { useUIConfig } from './shared/contexts/UIConfigContext';
import { resolveHomePath } from './utils/homePage';
import { usePlatformConfig } from './shared/contexts/PlatformConfigContext';
import DocumentTitle from './shared/components/DocumentTitle';
import { AdminAuthProvider } from './features/admin/hooks/useAdminAuth';
import { AuthProvider } from './shared/contexts/AuthContext';
import { AiAcknowledgementProvider } from './shared/contexts/AiAcknowledgementContext';
import { GuardrailPromptProvider } from './shared/contexts/GuardrailPromptContext';
import MarkdownRenderer from './shared/components/MarkdownRenderer';
import useFeatureFlags from './shared/hooks/useFeatureFlags';
import { useChatHistoryRouteState } from './shared/hooks/useChats';
import { useScheduledTasksRouteState } from './features/tasks/hooks/useScheduledTasks';
import { useProjectsRouteState } from './features/projects/hooks/useProjects';
import { useActivityRouteState } from './features/activity/hooks/useMyActivity';
import { useNotificationsRouteState } from './features/notifications/hooks/useNotifications';

import { useIFinderSearchRouteState } from './features/ifinder-search/useIFinderSearch';
// Lazy load Teams features (only needed in Microsoft Teams environment)
const TeamsWrapper = lazyWithRetry(() => import('./features/teams/TeamsWrapper'));
const TeamsAuthStart = lazyWithRetry(() => import('./features/teams/TeamsAuthStart'));
const TeamsAuthEnd = lazyWithRetry(() => import('./features/teams/TeamsAuthEnd'));

// Create safe versions of components that need error boundaries
const SafeAppsList = withSafeRoute(AppsList);
const SafeStartPage = withSafeRoute(StartPage);
const SafeAppRouterWrapper = withSafeRoute(AppRouterWrapper);
const SafeAppCanvas = withSafeRoute(AppCanvas);
const SafeUnifiedPage = withSafeRoute(UnifiedPage);
const SafePromptsList = withSafeRoute(PromptsList);

// Detect Teams environment without loading the Teams SDK (~484KB). The
// detection is shared with Layout, which keeps the classic header in Teams.
function useIsTeamsEnvironment() {
  const [isTeams] = useState(isTeamsEnvironment);
  return isTeams;
}

// Chat-history preview page. Feature-flag gating has to happen INSIDE the
// providers: App() renders above <AppProviders>, so hooks called there only
// ever see the default (empty, still-loading) platform config and a route
// conditionally rendered from App() could never turn on. Deciding in the
// element also avoids flashing the 404 page while the config is loading.
function ChatHistoryRoute() {
  // The capability needs the auth status as well as the platform config, and
  // the two resolve independently — see `useChatHistoryRouteState`, which owns
  // the wait so a signed-in user is never shown the 404 while it is running.
  const state = useChatHistoryRouteState();
  if (state === 'loading') return <AdminLoading />;
  if (state === 'unavailable') return <NotFound />;
  return (
    <Suspense fallback={<AdminLoading />}>
      <ChatHistoryPage />
    </Suspense>
  );
}

// Scheduled tasks. Gated inside the element for the same reason as
// ChatHistoryRoute: the feature state comes from the platform config and the
// auth status, both of which only resolve inside the providers.
function ScheduledTasksRoute({ component: Component }) {
  const state = useScheduledTasksRouteState();
  if (state === 'loading') return <AdminLoading />;
  if (state === 'unavailable') return <NotFound />;
  return (
    <Suspense fallback={<AdminLoading />}>
      <Component />
    </Suspense>
  );
}

// Activity (#3782): the viewer's own running and waiting work. Gated inside
// the element for the same reason as ChatHistoryRoute: the feature flag and the
// auth status only resolve inside the providers. Not for anonymous visitors and
// not in an embed.
function ActivityRoute() {
  const state = useActivityRouteState();
  if (state === 'loading') return <AdminLoading />;
  if (state === 'unavailable') return <NotFound />;
  return (
    <Suspense fallback={<AdminLoading />}>
      <ActivityPage />
    </Suspense>
  );
}

// Notifications: the Activity tab with every notification of the viewer. Gated
// by the feature `notifications`, like ActivityRoute by `activity`.
function NotificationsRoute() {
  const state = useNotificationsRouteState();
  if (state === 'loading') return <AdminLoading />;
  if (state === 'unavailable') return <NotFound />;
  return (
    <Suspense fallback={<AdminLoading />}>
      <NotificationsPage />
    </Suspense>
  );
}

// Agents (feature `agents`, a preview that ships off, and the group permission
// `agents`). Gated inside the element: the feature flags arrive with the
// platform config and the permissions with the auth status, after the first render.
function AgentsRoute({ component: Component }) {
  const { platformConfig, isLoading } = usePlatformConfig();
  const state = useAgentsRouteState();
  if ((isLoading && !platformConfig) || state === 'loading') return <AdminLoading />;
  if (state === 'unavailable') return <NotFound />;
  return (
    <Suspense fallback={<AdminLoading />}>
      <Component />
    </Suspense>
  );
}

// User projects (#1036). Gated inside the element for the same reason as
// ChatHistoryRoute: `platformConfig.projects.userProjects` and the auth status
// only resolve inside the providers.
function ProjectsRoute({ component: Component }) {
  const state = useProjectsRouteState();
  if (state === 'loading') return <AdminLoading />;
  if (state === 'unavailable') return <NotFound />;
  return (
    <Suspense fallback={<AdminLoading />}>
      <Component />
    </Suspense>
  );
}

// iFinder's own search page. Gated inside the element for the same reason as
// ChatHistoryRoute: the auth status (with its per-user `ifinderSearch` flag)
// only resolves inside the providers.
function IFinderSearchRoute() {
  const { t } = useTranslation();
  const state = useIFinderSearchRouteState();
  const loading = (
    <LoadingSpinner message={t('ifinderSearch.loading', 'Loading the iFinder search…')} />
  );
  if (state === 'loading') return loading;
  if (state === 'unavailable') return <NotFound />;
  return (
    <Suspense fallback={loading}>
      <IFinderSearchPage />
    </Suspense>
  );
}

// Loading component for lazy-loaded admin components
function AdminLoading() {
  return (
    <div className="flex items-center justify-center p-8">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      <span className="ml-3 text-gray-600">Loading admin panel...</span>
    </div>
  );
}

// Helper to wrap lazy admin components with suspense and error boundary
function LazyAdminRoute({ component: Component }) {
  return (
    <Suspense fallback={<AdminLoading />}>
      <Component />
    </Suspense>
  );
}

/**
 * Checks setup status and redirects when unconfigured.
 * Reads the setup.configured flag from the platform config (included in /api/auth/status)
 * which is already fetched on every page load — no extra API call needed.
 *
 * When unconfigured, always redirects to /setup — the setup wizard handles
 * authentication internally as one of its steps.
 *
 * If the user explicitly skipped setup this session, the redirect is suppressed
 * until the next session/tab. The setup_configured flag is set after wizard completion
 * as a fast-path so navigation back to '/' doesn't re-trigger the redirect before the
 * refreshed platform config arrives.
 */
// sessionStorage emits no change events, so subscribing is a no-op; each render
// re-reads the current value — same semantics as a direct read, but pure.
const subscribeToNothing = () => () => {};
const useSessionFlag = key =>
  useSyncExternalStore(subscribeToNothing, () => !!sessionStorage.getItem(key));

function SetupCheck({ children }) {
  const navigate = useNavigate();
  const { platformConfig, isLoading: platformLoading } = usePlatformConfig();
  // User deliberately chose "Skip" this session — don't redirect again until next session
  const sessionSkipped = useSessionFlag('setup_skipped');
  // Fast-path: wizard just completed in this session
  const sessionConfigured = useSessionFlag('setup_configured');

  // Derive setup state: null = still loading, true/false = known
  // `setup.disabled` is the admin's persistent "don't show the onboarding" switch.
  const setupConfigured =
    sessionConfigured || sessionSkipped
      ? true
      : platformLoading || !platformConfig
        ? null
        : platformConfig.setup?.disabled === true || (platformConfig.setup?.configured ?? true);

  useEffect(() => {
    if (setupConfigured === null) return;
    if (!setupConfigured) {
      navigate('/setup', { replace: true });
    }
  }, [setupConfigured, navigate]);

  // Also covers `false`: the effect above is navigating to the wizard, and
  // rendering children meanwhile would let the "/" redirect win the race and
  // carry the user past setup.
  if (!setupConfigured) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
      </div>
    );
  }

  return children;
}

// The "/" route is a pointer, never a page of its own: every view it can send
// users to has its own route (/start, /apps, /pages/:id, /apps/:id), so the URL,
// the sidebar's active item and bookmarks always match what is on screen. Which
// one is admin-configurable (Admin → UI Customization → Start Page) and lives in
// the UI config, so wait for that to load before redirecting.
function HomeRoute() {
  const { uiConfig, isLoading } = useUIConfig();
  if (isLoading) return <AdminLoading />;
  return <Navigate to={resolveHomePath(uiConfig)} replace />;
}

// A run's page moved from /workflows/executions/:id to /workflows/runs/:id; the
// old address still opens the run, with its query and anchor.
function WorkflowRunRedirect() {
  const { executionId } = useParams();
  const { search, hash } = useLocation();
  return (
    <Navigate to={`/workflows/runs/${encodeURIComponent(executionId)}${search}${hash}`} replace />
  );
}

/**
 * @param {Object} props
 * @param {'browser'|'hash'} [props.router] - `browser` (default): routes are
 *   paths under the deployment base path. `hash`: routes live in the URL hash
 *   (`#/apps/…`), for `<ihub-app>` embedded in a host page whose path belongs
 *   to the host (src/embed/index.js).
 */
function App({ router = 'browser' } = {}) {
  // Use the custom hook for session management
  useSessionManagement();
  const { uiConfig } = useUIConfig();
  const { platformConfig } = usePlatformConfig();
  const featureFlags = useFeatureFlags();
  const adminPages = platformConfig?.admin?.pages || {};
  const showAdminPage = key => adminPages[key] !== false;
  const isTeams = useIsTeamsEnvironment();

  // Initialize runtime base path detection on app start
  useEffect(() => {
    initializeBasePath();
  }, []);

  // Prevent default drag and drop behavior globally to avoid files opening in browser.
  // In a host page (<ihub-app>), drops outside the element are the host's.
  useEffect(() => {
    const preventDefaults = e => {
      if (isOutsideElementEmbed(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };

    // Prevent default behavior for drag and drop events on the window
    window.addEventListener('dragover', preventDefaults);
    window.addEventListener('drop', preventDefaults);

    return () => {
      window.removeEventListener('dragover', preventDefaults);
      window.removeEventListener('drop', preventDefaults);
    };
  }, []);

  // Get base path for React Router
  const basename = getBasePath();
  // A hash router has no base path: the hash belongs to the app alone.
  const Router = router === 'hash' ? HashRouter : BrowserRouter;
  const routerProps = router === 'hash' ? {} : { basename };

  const loadingSpinner = (
    <div className="flex items-center justify-center min-h-screen">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
    </div>
  );

  // Router content shared between Teams and non-Teams paths
  const routerContent = (
    <Router {...routerProps}>
      {/* Global markdown renderer for Mermaid diagrams and other markdown features */}
      <MarkdownRenderer />
      {/* Document title management - must be inside Router for useLocation/useParams */}
      <DocumentTitle />

      <Routes>
        {/* Teams authentication routes */}
        <Route
          path="/teams/auth-start"
          element={
            <Suspense fallback={<AdminLoading />}>
              <TeamsAuthStart />
            </Suspense>
          }
        />
        <Route
          path="/teams/auth-end"
          element={
            <Suspense fallback={<AdminLoading />}>
              <TeamsAuthEnd />
            </Suspense>
          }
        />
        <Route path="/teams/tab" element={<Layout />}>
          <Route index element={<SafeAppsList />} />
        </Route>

        {/* Standalone login page — rendered outside Layout (no sidebar/header) */}
        <Route path="login" element={<LoginPage />} />

        {/* A shared chat — rendered outside Layout: a public share opens with
            nobody signed in, and the shell has nothing to show such a visitor.
            The server decides per link who may open it. */}
        <Route
          path="share/:shareId"
          element={
            <Suspense fallback={<AdminLoading />}>
              <SharedChatPage />
            </Suspense>
          }
        />

        {/* One artifact of a chat, full window ("Open in new tab" of the viewer) —
            outside Layout: the page is the artifact under a slim toolbar. */}
        <Route
          path="artifacts/:chatId/:artifactId"
          element={
            <Suspense fallback={<AdminLoading />}>
              <ArtifactPage />
            </Suspense>
          }
        />

        {/* First-run setup wizard — rendered outside Layout */}
        <Route
          path="setup"
          element={
            <Suspense fallback={<AdminLoading />}>
              <SetupWizard />
            </Suspense>
          }
        />

        {/* Regular application routes */}
        <Route path="/" element={<Layout />}>
          <Route
            index
            element={
              <SetupCheck>
                <HomeRoute />
              </SetupCheck>
            }
          />
          {/* Start page — greeting, the default app's chat input and featured apps */}
          <Route path="start" element={<SafeStartPage />} />
          {/* Apps browser — full list with search/filter */}
          <Route path="apps" element={<SafeAppsList />} />
          {/* Chat history page — feature-flagged, uses mock data */}
          {/* Chat history preview — the element gates on the feature flag (see
              ChatHistoryRoute); the route itself is always registered. */}
          <Route path="chats" element={<ChatHistoryRoute />} />
          {/* Scheduled — gated in the element (see ScheduledTasksRoute). */}
          <Route path="scheduled" element={<ScheduledTasksRoute component={TasksPage} />} />
          <Route
            path="scheduled/new"
            element={<ScheduledTasksRoute component={TaskEditorPage} />}
          />
          <Route
            path="scheduled/:taskId"
            element={<ScheduledTasksRoute component={TaskDetailPage} />}
          />
          <Route
            path="scheduled/:taskId/edit"
            element={<ScheduledTasksRoute component={TaskEditorPage} />}
          />
          {/* The pages lived under /tasks; old links and bookmarks redirect. */}
          <Route path="tasks/*" element={<LegacyTasksRedirect />} />
          {/* Agents (feature `agents`) — gated in the element (see AgentsRoute). */}
          <Route path="agents" element={<AgentsRoute component={AgentsPage} />} />
          <Route path="agents/new" element={<AgentsRoute component={AgentEditorPage} />} />
          <Route path="agents/:agentId" element={<AgentsRoute component={AgentPage} />} />
          <Route
            path="agents/:agentId/edit"
            element={<AgentsRoute component={AgentEditorPage} />}
          />
          <Route
            path="agents/:agentId/chats/new"
            element={<AgentsRoute component={AgentChatPage} />}
          />
          <Route
            path="agents/:agentId/chats/:chatId"
            element={<AgentsRoute component={AgentChatPage} />}
          />
          {/* Activity — gated in the element (see ActivityRoute). */}
          <Route path="activity" element={<ActivityRoute />} />
          <Route path="activity/notifications" element={<NotificationsRoute />} />
          {/* User projects — gated in the element (see ProjectsRoute). */}
          <Route path="projects" element={<ProjectsRoute component={ProjectsPage} />} />
          <Route path="projects/:projectId" element={<ProjectsRoute component={ProjectPage} />} />
          <Route path="search" element={<IFinderSearchRoute />} />
          {/* Help: the user pages of the documentation. The page itself shows the
              not-found page when Help is switched off (Admin → Features). */}
          <Route path="help/*" element={<LazyAdminRoute component={HelpPage} />} />
          {uiConfig?.promptsList?.enabled !== false &&
            featureFlags.isEnabled('promptsLibrary', true) && (
              <Route path="prompts" element={<SafePromptsList />} />
            )}
          {/* Workflow routes - conditionally rendered based on feature flag */}
          {featureFlags.isEnabled('workflows', true) && (
            <>
              {/* The tabs are addresses: Back returns to the tab you came from */}
              <Route path="workflows" element={<LazyAdminRoute component={WorkflowsPage} />} />
              <Route path="workflows/mine" element={<LazyAdminRoute component={WorkflowsPage} />} />
              <Route path="workflows/runs" element={<LazyAdminRoute component={WorkflowsPage} />} />
              <Route
                path="workflows/runs/:executionId"
                element={<LazyAdminRoute component={WorkflowExecutionPage} />}
              />
              {/* Earlier address of a run: links in chats and bookmarks keep working */}
              <Route path="workflows/executions/:executionId" element={<WorkflowRunRedirect />} />
              {/* Personal workflows: the server refuses when the feature is off */}
              <Route
                path="workflows/mine/:workflowId"
                element={<LazyAdminRoute component={UserWorkflowEditorPage} />}
              />
            </>
          )}
          {/* Personal apps. `/apps/new` is the create page for a viewer who may
              create personal apps and the chat of an app with the ID `new` for
              everyone else; the element decides (see UserAppsRoute), so the chat
              keeps its `:appId` and nothing changes while the feature is off. */}
          <Route
            path="apps/:appId"
            element={
              <UserAppsRoute
                page="create"
                component={UserAppCreatePage}
                fallback={<SafeAppRouterWrapper />}
              />
            }
          />
          <Route
            path="apps/:appId/edit"
            element={<UserAppsRoute page="edit" component={UserAppEditPage} />}
          />
          {/* Opening a stored chat. Same element and guards as the bare app
              route — AppChat reads `:chatId` and hydrates it from the durable
              chat store instead of the id this tab holds in sessionStorage.
              It must stay the same tree as the bare route (UserAppsRoute around
              the chat), or the first message of a chat remounts it mid-turn.
              `apps` is already in both KNOWN_ROUTES lists and only the
              top-level segment matters for base-path detection, so neither
              list changes. */}
          <Route
            path="apps/:appId/c/:chatId"
            element={<UserAppsRoute page="chat" fallback={<SafeAppRouterWrapper />} />}
          />
          <Route
            path="apps/:appId/canvas"
            element={
              <Suspense fallback={<AdminLoading />}>
                <SafeAppCanvas />
              </Suspense>
            }
          />
          <Route path="pages/:pageId" element={<SafeUnifiedPage />} />

          {/* ── Admin area – all pages wrapped in AdminLayout (sidebar + auth) ── */}
          {/* WorkflowEditorPage is intentionally OUTSIDE AdminLayout (full-screen editor) */}
          {showAdminPage('workflows') && (
            <Route
              path="admin/workflows/:id/edit"
              element={<LazyAdminRoute component={WorkflowEditorPage} />}
            />
          )}
          <Route
            path="admin"
            element={
              <Suspense fallback={<AdminLoading />}>
                <AdminLayout />
              </Suspense>
            }
          >
            {/* Overview dashboard */}
            {showAdminPage('home') && (
              <Route index element={<LazyAdminRoute component={AdminOverview} />} />
            )}

            {/* AI Workspace */}
            {showAdminPage('apps') && (
              <Route path="apps" element={<LazyAdminRoute component={AdminAppsPage} />} />
            )}
            {/* Before apps/:appId, so "new" is the create page and never an app ID. */}
            {showAdminPage('apps') && (
              <Route path="apps/new" element={<LazyAdminRoute component={AdminAppCreatePage} />} />
            )}
            {showAdminPage('apps') && (
              <Route path="apps/:appId" element={<LazyAdminRoute component={AdminAppEditPage} />} />
            )}
            {showAdminPage('models') && (
              <Route path="models" element={<LazyAdminRoute component={AdminModelsPage} />} />
            )}
            {showAdminPage('models') && (
              <Route
                path="models/:modelId"
                element={<LazyAdminRoute component={AdminModelEditPage} />}
              />
            )}
            {showAdminPage('providers') && (
              <Route path="providers" element={<LazyAdminRoute component={AdminProvidersPage} />} />
            )}
            {showAdminPage('models') && (
              <Route
                path="model-routing"
                element={<LazyAdminRoute component={AdminModelRoutingPage} />}
              />
            )}
            {/* Not behind the Models page switch: reviewers of approval
                requests (#4515) reach these and nothing else. */}
            <Route
              path="routing-reviews"
              element={<LazyAdminRoute component={AdminRoutingReviewsPage} />}
            />
            <Route
              path="routing-reviews/:reviewId"
              element={<LazyAdminRoute component={AdminRoutingReviewsPage} />}
            />
            {showAdminPage('providers') && (
              <Route
                path="providers/new"
                element={<LazyAdminRoute component={AdminProviderCreatePage} />}
              />
            )}
            {showAdminPage('providers') && (
              <Route
                path="providers/connect"
                element={<LazyAdminRoute component={AdminProviderConnectPage} />}
              />
            )}
            {showAdminPage('providers') && (
              <Route
                path="providers/:providerId"
                element={<LazyAdminRoute component={AdminProviderEditPage} />}
              />
            )}
            {/* Prompts & Variables - Always accessible */}
            <Route path="prompts" element={<LazyAdminRoute component={AdminPromptsPage} />} />
            {showAdminPage('prompts') && (
              <Route
                path="prompts/:promptId"
                element={<LazyAdminRoute component={AdminPromptEditPage} />}
              />
            )}
            {showAdminPage('skills') && (
              <Route path="skills" element={<LazyAdminRoute component={AdminSkillsPage} />} />
            )}
            {showAdminPage('skills') && (
              <Route
                path="skills/:skillName"
                element={<LazyAdminRoute component={AdminSkillEditPage} />}
              />
            )}
            {showAdminPage('agents') && (
              <Route path="agents" element={<LazyAdminRoute component={AdminAgentsPage} />} />
            )}
            {showAdminPage('agents') && (
              <Route
                path="agents/new"
                element={<LazyAdminRoute component={AdminAgentEditorPage} />}
              />
            )}
            {showAdminPage('agents') && (
              <Route
                path="agents/:agentId"
                element={<LazyAdminRoute component={AdminAgentPage} />}
              />
            )}
            {showAdminPage('agents') && (
              <Route
                path="agents/:agentId/changes"
                element={<LazyAdminRoute component={AdminAgentChangesPage} />}
              />
            )}
            {showAdminPage('agents') && (
              <Route
                path="agents/:agentId/edit"
                element={<LazyAdminRoute component={AdminAgentEditorPage} />}
              />
            )}
            {showAdminPage('projects') && (
              <Route path="projects" element={<LazyAdminRoute component={AdminProjectsPage} />} />
            )}
            {showAdminPage('projects') && (
              <Route
                path="projects/new"
                element={<LazyAdminRoute component={AdminProjectEditPage} />}
              />
            )}
            {showAdminPage('projects') && (
              <Route
                path="projects/:id"
                element={<LazyAdminRoute component={AdminProjectEditPage} />}
              />
            )}
            {showAdminPage('workflows') && (
              <Route path="workflows" element={<LazyAdminRoute component={AdminWorkflowsPage} />} />
            )}
            {showAdminPage('workflows') && (
              <Route
                path="workflows/new"
                element={<LazyAdminRoute component={AdminWorkflowEditPage} />}
              />
            )}
            {showAdminPage('workflows') && (
              <Route
                path="workflows/executions"
                element={<LazyAdminRoute component={AdminWorkflowExecutionsPage} />}
              />
            )}
            {showAdminPage('workflows') && (
              <Route
                path="workflows/:id"
                element={<LazyAdminRoute component={AdminWorkflowEditPage} />}
              />
            )}
            {featureFlags.isEnabled('marketplace', true) && (
              <Route
                path="marketplace"
                element={<LazyAdminRoute component={AdminMarketplacePage} />}
              />
            )}
            {featureFlags.isEnabled('marketplace', true) && (
              <Route
                path="marketplace/registries"
                element={<LazyAdminRoute component={AdminMarketplaceRegistriesPage} />}
              />
            )}

            {/* Access & Identity */}
            {showAdminPage('users') && (
              <Route path="users" element={<LazyAdminRoute component={AdminUsersPage} />} />
            )}
            {showAdminPage('users') && (
              <Route
                path="users/:userId/view"
                element={<LazyAdminRoute component={AdminUserViewPage} />}
              />
            )}
            {showAdminPage('users') && (
              <Route
                path="users/:userId"
                element={<LazyAdminRoute component={AdminUserEditPage} />}
              />
            )}
            {showAdminPage('groups') && (
              <Route path="groups" element={<LazyAdminRoute component={AdminGroupsPage} />} />
            )}
            {showAdminPage('groups') && (
              <Route
                path="groups/:groupId"
                element={<LazyAdminRoute component={AdminGroupEditPage} />}
              />
            )}
            {showAdminPage('governance') && (
              <>
                <Route
                  path="governance"
                  element={<LazyAdminRoute component={AdminGovernancePage} />}
                />
                <Route
                  path="governance/accesses/:accessId"
                  element={<LazyAdminRoute component={AdminGovernanceAccessPage} />}
                />
                <Route
                  path="governance/accesses/:accessId/chats/:chatId"
                  element={<LazyAdminRoute component={AdminGovernanceChatPage} />}
                />
              </>
            )}
            {showAdminPage('auth') && (
              <Route path="auth" element={<LazyAdminRoute component={AdminAuthPage} />} />
            )}
            <Route path="oauth" element={<LazyAdminRoute component={AdminOAuthPage} />} />
            <Route
              path="oauth/clients"
              element={<LazyAdminRoute component={AdminOAuthClientsPage} />}
            />
            {/* Before the generic :clientId route: a metadata-document client's
                id is a URL, so it travels base64url-encoded under its own
                path rather than as a client id segment. */}
            <Route
              path="oauth/clients/cimd/:encodedClientId"
              element={<LazyAdminRoute component={AdminOAuthCimdClientEditPage} />}
            />
            <Route
              path="oauth/clients/:clientId"
              element={<LazyAdminRoute component={AdminOAuthClientEditPage} />}
            />
            <Route
              path="oauth/connections"
              element={<LazyAdminRoute component={AdminOAuthConnectionsPage} />}
            />
            <Route
              path="oauth/server"
              element={<LazyAdminRoute component={AdminOAuthServerPage} />}
            />

            {/* MCP gateway (outbound MCP servers are installed integrations) */}
            <Route
              path="mcp/gateway"
              element={<LazyAdminRoute component={AdminMcpGatewayPage} />}
            />

            <Route
              path="credentials"
              element={<LazyAdminRoute component={AdminCredentialsPage} />}
            />

            {/* Integrations: Installed, Catalog and Inbound tabs */}
            <Route
              path="integrations"
              element={<LazyAdminRoute component={AdminIntegrationsPage} />}
            />
            {/* The integration builder: "Add manually" (new) and "Edit in
                builder" of a custom integration (by installation id). */}
            <Route
              path="integrations/builder/:instanceId"
              element={<LazyAdminRoute component={AdminIntegrationBuilderPage} />}
            />
            {/* One installation: overview, settings (dedicated editor or the
                generic form), releases. */}
            <Route
              path="integrations/:instanceId"
              element={<LazyAdminRoute component={AdminInstallationPage} />}
            />
            <Route
              path="office-integration"
              element={<LazyAdminRoute component={AdminOfficeIntegrationPage} />}
            />
            <Route
              path="browser-extension"
              element={<LazyAdminRoute component={AdminBrowserExtensionPage} />}
            />
            <Route
              path="copilot-agent"
              element={<LazyAdminRoute component={AdminCopilotAgentPage} />}
            />
            <Route
              path="nextcloud-embed"
              element={<LazyAdminRoute component={AdminNextcloudEmbedPage} />}
            />
            <Route path="embed-auth" element={<LazyAdminRoute component={AdminEmbedAuthPage} />} />

            {/* Customization */}
            {showAdminPage('ui') && (
              <Route path="ui" element={<LazyAdminRoute component={AdminUICustomization} />} />
            )}
            {showAdminPage('ui') && (
              <Route
                path="disclaimer"
                element={<LazyAdminRoute component={AdminDisclaimerPage} />}
              />
            )}
            {showAdminPage('ui') && (
              <Route
                path="localization"
                element={<LazyAdminRoute component={AdminLocalizationPage} />}
              />
            )}
            {showAdminPage('pages') && (
              <Route path="pages" element={<LazyAdminRoute component={AdminPagesPage} />} />
            )}
            {showAdminPage('ui') && (
              <Route
                path="document-templates"
                element={<LazyAdminRoute component={AdminDocumentTemplatesPage} />}
              />
            )}
            {showAdminPage('ui') && (
              <Route
                path="document-templates/:templateId"
                element={<LazyAdminRoute component={AdminDocumentTemplateEditPage} />}
              />
            )}
            {showAdminPage('pages') && (
              <Route
                path="pages/:pageId"
                element={<LazyAdminRoute component={AdminPageEditPage} />}
              />
            )}
            {showAdminPage('shortlinks') && (
              <Route path="shortlinks" element={<LazyAdminRoute component={AdminShortLinks} />} />
            )}
            {showAdminPage('shortlinks') && (
              <Route
                path="shortlinks/:code"
                element={<LazyAdminRoute component={AdminShortLinkEditPage} />}
              />
            )}

            {/* Observability */}
            {showAdminPage('usage') && (
              <Route path="usage" element={<LazyAdminRoute component={AdminUsageReports} />} />
            )}
            {showAdminPage('feedback') && (
              <Route path="feedback" element={<LazyAdminRoute component={AdminFeedbackPage} />} />
            )}
            {showAdminPage('logging') && (
              <Route path="logging" element={<LazyAdminRoute component={AdminLoggingPage} />} />
            )}
            {showAdminPage('telemetry') && (
              <Route path="telemetry" element={<LazyAdminRoute component={AdminTelemetryPage} />} />
            )}
            {showAdminPage('system') && (
              <Route
                path="system-resources"
                element={<LazyAdminRoute component={AdminSystemResourcesPage} />}
              />
            )}
            {showAdminPage('chatHistory') && (
              <Route
                path="chat-history"
                element={<LazyAdminRoute component={AdminChatHistoryPage} />}
              />
            )}
            <Route
              path="scheduled-tasks"
              element={<LazyAdminRoute component={AdminScheduledTasksPage} />}
            />
            <Route
              path="scheduled-tasks/assigned/:assignmentId"
              element={<LazyAdminRoute component={AdminScheduleAssignmentEditPage} />}
            />
            <Route path="runs" element={<LazyAdminRoute component={AdminRunsPage} />} />
            {showAdminPage('system') && (
              <Route
                path="voice-input"
                element={<LazyAdminRoute component={AdminVoiceInputPage} />}
              />
            )}
            {showAdminPage('system') && (
              <Route
                path="opensearch"
                element={<LazyAdminRoute component={AdminOpenSearchPage} />}
              />
            )}

            {/* Observability - Audit Log */}
            <Route path="audit-log" element={<LazyAdminRoute component={AdminAuditLogPage} />} />

            {/* Platform */}
            <Route path="changelog" element={<LazyAdminRoute component={AdminChangelogPage} />} />
            <Route path="docs/*" element={<LazyAdminRoute component={AdminDocsPage} />} />
            {showAdminPage('features') && (
              <Route path="features" element={<LazyAdminRoute component={AdminFeaturesPage} />} />
            )}
            {showAdminPage('announcements') && (
              <Route
                path="announcements"
                element={<LazyAdminRoute component={AdminAnnouncementsPage} />}
              />
            )}
            {showAdminPage('system') && (
              <Route path="security" element={<LazyAdminRoute component={AdminSecurityPage} />} />
            )}
            {showAdminPage('system') && (
              <Route
                path="guardrails"
                element={<LazyAdminRoute component={AdminGuardrailsPage} />}
              />
            )}
            {showAdminPage('system') && (
              <Route
                path="guardrails/evaluation"
                element={<LazyAdminRoute component={AdminGuardrailEvaluationPage} />}
              />
            )}
            {showAdminPage('system') && (
              <Route
                path="guardrails/evaluation/sets/:setId"
                element={<LazyAdminRoute component={AdminGuardrailEvalSetPage} />}
              />
            )}
            {showAdminPage('system') && (
              <Route
                path="guardrails/evaluation/compare"
                element={<LazyAdminRoute component={AdminGuardrailEvalComparePage} />}
              />
            )}
            {showAdminPage('system') && (
              <Route
                path="guardrails/evaluation/runs/:runId"
                element={<LazyAdminRoute component={AdminGuardrailEvalRunPage} />}
              />
            )}
            {showAdminPage('system') && (
              <Route
                path="guardrails/:guardrailId"
                element={<LazyAdminRoute component={AdminGuardrailEditPage} />}
              />
            )}
            {showAdminPage('system') && (
              <Route path="artifacts" element={<LazyAdminRoute component={AdminArtifactsPage} />} />
            )}
            {showAdminPage('system') && (
              <Route path="limits" element={<LazyAdminRoute component={AdminLimitsPage} />} />
            )}
            {showAdminPage('system') && (
              <Route path="eu-ai-act" element={<LazyAdminRoute component={AdminEuAiActPage} />} />
            )}
            {showAdminPage('system') && (
              <Route path="backup" element={<LazyAdminRoute component={AdminBackupPage} />} />
            )}
            {showAdminPage('system') && (
              <Route path="updates" element={<LazyAdminRoute component={AdminUpdatesPage} />} />
            )}
            {showAdminPage('system') && (
              <Route path="advanced" element={<LazyAdminRoute component={AdminAdvancedPage} />} />
            )}
            {/* Legacy system route redirect */}
            <Route path="system" element={<Navigate replace to="/admin/security" />} />
          </Route>
          <Route
            path="settings/integrations"
            element={<LazyAdminRoute component={IntegrationsPage} />}
          />
          <Route path="settings/usage" element={<LazyAdminRoute component={UsagePage} />} />
          <Route path="settings/password" element={<LazyAdminRoute component={PasswordPage} />} />
          {featureFlags.isEnabled('toolsService', true) && (
            <>
              <Route path="tools/ocr-ai" element={<LazyAdminRoute component={OcrPage} />} />
              <Route path="tools/jobs" element={<LazyAdminRoute component={JobListPage} />} />
            </>
          )}
          <Route path="unauthorized" element={<Unauthorized />} />
          <Route path="forbidden" element={<Forbidden />} />
          <Route path="server-error" element={<ServerError />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </Router>
  );

  return (
    <AppProviders>
      <AuthProvider>
        <AdminAuthProvider>
          <AiAcknowledgementProvider>
            <GuardrailPromptProvider>
              {isTeams ? (
                <Suspense fallback={loadingSpinner}>
                  <TeamsWrapper>{routerContent}</TeamsWrapper>
                </Suspense>
              ) : (
                routerContent
              )}
            </GuardrailPromptProvider>
          </AiAcknowledgementProvider>
        </AdminAuthProvider>
      </AuthProvider>
    </AppProviders>
  );
}
export default App;
