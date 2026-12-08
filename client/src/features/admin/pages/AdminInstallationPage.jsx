// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Badge from '../../../shared/components/Badge';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import AdminTabs from '../components/AdminTabs';
import AdminLoadError from '../components/AdminLoadError';
import IntegrationTestResults from '../components/IntegrationTestResults';
import IntegrationConnectionsDialog from '../components/integrations/IntegrationConnectionsDialog';
import IntegrationInstallForm from '../components/integrations/IntegrationInstallForm';
import IntegrationReleaseNotes from '../components/integrations/IntegrationReleaseNotes';
import IntegrationFactList from '../components/integrations/IntegrationFactList';
import { InstallationStatusPills } from '../components/integrations/IntegrationPills';
import InstallationMigrationPanel from '../components/integrations/InstallationMigrationPanel';
import InstallationBackups from '../components/integrations/InstallationBackups';
import InstallationSkillsPanel from '../components/integrations/InstallationSkillsPanel';
import {
  MigrationConfirmDialog,
  MigrationLog,
  MigrationOutcome
} from '../components/integrations/MigrationParts';
import useMigrationActions from '../components/integrations/useMigrationActions';
import { isMigrationBlocked, isSettingsReadOnly } from '../components/integrations/migrationState';
import { SideEffectBadge } from '../components/integrations/ActionToggleList';
import { pickText } from '../components/integrations/ConfigFieldInput';
import { installationFacts } from '../components/integrations/integrationFacts';
import { integrationGroup, integrationGroupOf } from '../components/integrations/integrationGroups';
import { appsBindingInstallation } from '../components/integrations/integrationBindings';
import {
  InstallationEditor,
  editorInstance,
  hasDedicatedEditor
} from '../components/integrations/editors';
import {
  CALLOUT_CLASS,
  CHECKBOX_CLASS,
  DANGER_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';
import {
  deleteInstalledIntegration,
  fetchInstalledIntegration,
  fetchInstalledIntegrations,
  fetchIntegrationDefinitionFile,
  markInstalledIntegrationActionsReviewed,
  saveIntegrationInstructions,
  setInstalledIntegrationApproval,
  setInstalledIntegrationEnabled,
  setIntegrationActionSideEffects,
  testInstalledIntegration
} from '../../../api/integrationsAdminApi';
import { ApprovalModeSelect } from '../components/ToolApprovalFields';
import {
  actionsPendingReview,
  approvalPayload,
  normalizeApproval,
  withActionMode,
  withDefaultMode,
  withNewOrChangedMode
} from '../components/integrations/installationApproval';
import ActionReviewBadge from '../components/integrations/ActionReviewBadge';
import ActionBulkToolbar from '../components/integrations/ActionBulkToolbar';
import {
  applyRecommended,
  effectiveSideEffect,
  filterActions,
  filterCounts,
  sideEffectsPayload,
  storedSideEffects,
  withActionModes,
  withSideEffects
} from '../components/integrations/actionBulkEdit';
import IntegrationActionDrawer from '../components/integrations/IntegrationActionDrawer';
import IntegrationInstructionsCard from '../components/integrations/IntegrationInstructionsCard';
import { instructionsPayload, instructionsStartText } from '../utils/integrationInstructions';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import { fetchAdminApps, fetchAdminGroups, getAdminApiErrorMessage } from '../../../api/adminApi';
import { groupsGranting } from '../utils/groupIntegrationAccess';
import { GrantedGroups } from '../components/integrations/editors/InstallationEditorParts';
import { deepEqual, useUnsavedChanges } from '../hooks/useUnsavedChanges';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { DirtyReportContext } from '../hooks/useDirtyReport';
import { SaveSectionsBar, SaveSectionsProvider, useSaveSection } from '../components/SaveSections';
import { EditorSaveContext } from '../components/integrations/editors/useInstallationEditor';

// The chat test panel brings the whole chat UI; it loads when opened.
const IntegrationTestPanel = lazy(() => import('../components/integrations/IntegrationTestPanel'));

/** The tabs of the page; Releases only when the definition has a release history. */
const TABS = new Set(['overview', 'settings', 'skills', 'releases']);

/** On the page the facts list everything known, not only the tile's top four. */
const PAGE_FACT_LIMIT = 12;

const CARD_CLASS =
  'bg-white dark:bg-gray-800 rounded-lg shadow-xs border border-gray-200 dark:border-gray-700 p-5';
const CARD_TITLE_CLASS = 'text-base font-semibold text-gray-900 dark:text-gray-100 mb-3';

/**
 * The tab to show: the one `?tab=` names when the page has it (Releases only
 * with a release history, Skills only for an MCP server), else Overview.
 *
 * @param {string|null} tabParam - the `tab` search parameter
 * @param {boolean} hasReleases - the definition has a release history
 * @param {boolean} [hasSkills] - the installation is an MCP server
 * @returns {'overview'|'settings'|'skills'|'releases'}
 */
export function activeTab(tabParam, hasReleases, hasSkills = false) {
  if (!TABS.has(tabParam)) return 'overview';
  if (tabParam === 'releases' && !hasReleases) return 'overview';
  if (tabParam === 'skills' && !hasSkills) return 'overview';
  return tabParam;
}

/**
 * How a bound app reaches the installation, for the "Apps that use it" list:
 * by its id, by its definition id, by its type, or (web search engines) as
 * its named engine or through web search on Auto.
 *
 * @param {{ via: string }} app - an entry of `appsBindingInstallation`
 * @param {Object} instance - the installation
 * @param {Function} t - the translation function
 * @returns {string}
 */
function bindingViaLabel(app, instance, t) {
  switch (app.via) {
    case 'installation':
      return t('admin.integrations.page.via.installation', 'by this installation');
    case 'definition':
      return t('admin.integrations.page.via.definition', 'every {{name}} installation', {
        name: instance.definitionName || instance.definition
      });
    case 'all':
      return t('admin.integrations.page.via.all', 'all integrations');
    case 'webSearch':
      return t('admin.integrations.page.via.webSearch', 'its web search engine');
    case 'webSearchAuto':
      return t(
        'admin.integrations.page.via.webSearchAuto',
        'web search on Auto (the first engine a user may use)'
      );
    default:
      return t('admin.integrations.page.via.type', 'every installation of its type');
  }
}

/**
 * Admin → Integrations → one installation (`/admin/integrations/:instanceId`).
 *
 * Header: label, definition, id, every status pill of the tile (version,
 * update, incompatible, live status, …) and the actions Test in chat, Test
 * connection, Enable / Disable (asks first when apps bind it), Connected
 * users (per-user sign-in) and Remove. **Test in chat** (`?test=chat`) opens
 * the test panel beside the page (`IntegrationTestPanel`): the real chat of
 * an app that uses the installation, or the example app created with one
 * click (#3128). Tabs:
 *
 * - **Overview**: the key facts of its values (never a secret), description,
 *   docs link, groups, the actions with their side effects, the apps that
 *   bind it (by installation id, by definition id or by `type:<type>`), the
 *   migration log (the last 10 runs) and the backups the migration runner
 *   kept, each with **Revert to this version** (`InstallationBackups`).
 * - **Settings**: the dedicated editor of its definition (`editors/index.js`),
 *   or the generic form built from the install fields; read-only while a
 *   migration state makes `PUT` refuse the save.
 * - **Releases**: the definition's release history, when it has one.
 *
 * Above the tabs, while the installation has a migration state
 * (`migrationPending`, `migrationFailed`, `needsReview`), the migration panel
 * (`InstallationMigrationPanel`) explains it and offers the actions the state
 * allows; the outcome of an action (its log entry, or the error and its
 * reason) stays above the tabs until dismissed.
 *
 * Reads `GET /api/admin/integrations/installed/:id`, the installation list
 * (to name the installation an `instance` field points at) and the apps.
 */
function AdminInstallationPage() {
  const { instanceId } = useParams();
  // A new id starts from a clean state (no stale detail, test result or dialog).
  return (
    <SaveSectionsProvider key={instanceId}>
      <InstallationPageContent instanceId={instanceId} />
    </SaveSectionsProvider>
  );
}

/**
 * Why the Actions card is empty: the installation is blocked by its migration
 * state, its system lists actions only once connected, or it offers none.
 *
 * @param {Function} t
 * @param {boolean} blocked
 * @param {boolean|undefined} dynamicActions
 * @returns {string}
 */
function noActionsText(t, blocked, dynamicActions) {
  if (blocked) {
    return t(
      'admin.integrations.migration.noActionsWhileBlocked',
      'No actions while the migration state is unresolved: the stored values do not belong to the loaded definition version.'
    );
  }
  if (dynamicActions) {
    return t(
      'admin.integrations.page.noLiveActions',
      'The system lists its actions when $t(product.nameShort) connects. Test the connection to see them.'
    );
  }
  return t(
    'admin.integrations.page.noActions',
    'This integration offers no actions to the model; apps use it through their own settings.'
  );
}

/**
 * The page of one installation; see `AdminInstallationPage`.
 *
 * @param {Object} props
 * @param {string} props.instanceId
 */
function InstallationPageContent({ instanceId }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language || 'en';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [detail, setDetail] = useState(null);
  const [installations, setInstallations] = useState([]);
  const [apps, setApps] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [confirm, setConfirm] = useState(null); // 'disable' | 'remove'
  const [showConnections, setShowConnections] = useState(false);
  // Bumped after a save or a cancel: remounts the editor with the stored values.
  const [editorKey, setEditorKey] = useState(0);
  // The groups (id → group), for who grants the installation; null when unknown.
  const [groups, setGroups] = useState(null);
  // The outcome of the last migration action (log entry or error), until dismissed.
  const [migrationOutcome, setMigrationOutcome] = useState(null);
  // The chat test panel beside the page; `?test=chat` opens the page with it.
  const [testOpen, setTestOpen] = useState(() => searchParams.get('test') === 'chat');

  const load = useCallback(async () => {
    setError(null);
    try {
      const [detailResult, listResult, appList, groupsResult] = await Promise.all([
        fetchInstalledIntegration(instanceId),
        fetchInstalledIntegrations().catch(() => ({ items: [] })),
        fetchAdminApps().catch(() => []),
        fetchAdminGroups().catch(() => null)
      ]);
      setDetail(detailResult);
      setGroups(
        groupsResult?.groups && typeof groupsResult.groups === 'object' ? groupsResult.groups : null
      );
      setInstallations(listResult?.items || []);
      setApps(Array.isArray(appList) ? appList : []);
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [instanceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const instance = detail?.instance || null;
  const definition = detail?.definition || null;
  // The tool approval being edited on the Overview (#2945); reset when the
  // stored installation changes.
  const [approvalDraft, setApprovalDraft] = useState(() => normalizeApproval(null));
  const [approvalError, setApprovalError] = useState(null);
  // Not on every reload: saving the Settings reloads the installation, and that must not
  // throw away an approval edit that is waiting for the same Save.
  const storedApprovalKey = JSON.stringify(normalizeApproval(instance?.approval));
  useEffect(() => {
    setApprovalDraft(JSON.parse(storedApprovalKey));
    setApprovalError(null);
  }, [storedApprovalKey]);
  // The admin's side effect per action (bulk edit of the actions list), saved with the
  // approval by the save bar. Reset when the stored values change.
  const storedEffects = useMemo(() => storedSideEffects(detail?.actions), [detail]);
  const storedEffectsKey = JSON.stringify(storedEffects);
  const [sideEffectDraft, setSideEffectDraft] = useState({});
  const [sideEffectError, setSideEffectError] = useState(null);
  useEffect(() => {
    setSideEffectDraft(JSON.parse(storedEffectsKey));
    setSideEffectError(null);
  }, [storedEffectsKey]);
  const sideEffectsDirty = sideEffectsPayload(storedEffects, sideEffectDraft) !== null;
  // The list's filter and the selected actions (by name).
  const [actionFilter, setActionFilter] = useState('all');
  const [selectedActions, setSelectedActions] = useState(() => new Set());
  // Unsaved edits: the approval draft on the Overview, and whatever the Settings
  // editor reports through DirtyReportContext. Both are lost when the admin
  // leaves the page, so one guard covers them.
  const [settingsDirty, setSettingsDirty] = useState(false);
  const approvalDirty = useMemo(
    () => Boolean(instance) && !deepEqual(approvalDraft, normalizeApproval(instance.approval)),
    [approvalDraft, instance]
  );
  // The text of 'Instructions for the model' being edited, null while it is only shown. It
  // lives here, not in the card: the Overview unmounts when another tab is shown. `Boolean`
  // of the error keeps the section dirty after a refused save, so the bar stays for a retry
  // even when the text is typed back to what it started from (the write may have gone
  // through and only its answer been lost).
  const [instructionsDraft, setInstructionsDraft] = useState(null);
  const [instructionsError, setInstructionsError] = useState(null);
  const instructionsStart = instructionsStartText(detail?.instructions, lang);
  const instructionsDirty =
    Boolean(instance) &&
    instructionsDraft !== null &&
    (instructionsDraft !== instructionsStart || Boolean(instructionsError));
  const { blocker, markSaved } = useUnsavedChanges(
    false,
    settingsDirty || approvalDirty || sideEffectsDirty || instructionsDirty
  );

  // The Settings editor hands its save over through this ref and its failure through the
  // state; both reach the page's one save bar as the 'settings' section.
  const settingsSaveRef = useRef(null);
  const [settingsError, setSettingsError] = useState(null);
  const editorHost = useMemo(() => ({ saveRef: settingsSaveRef, setError: setSettingsError }), []);
  const hasReleases = (definition?.releases?.length || 0) > 0;
  // An MCP server may offer skills (MCP Skills extension), approved on their own tab.
  const hasSkills = instance?.protocol === 'mcp';
  const tabParam = searchParams.get('tab');
  const tab = activeTab(tabParam, hasReleases, hasSkills);
  // Once opened, the Settings tab stays mounted (hidden on the other tabs), so
  // switching tabs keeps its unsaved edits; leaving the page still asks.
  const [settingsOpened, setSettingsOpened] = useState(tab === 'settings');
  if (tab === 'settings' && !settingsOpened) setSettingsOpened(true);

  const setTab = next => {
    const params = new URLSearchParams(searchParams);
    if (next === 'overview') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  const setTestPanel = open => {
    setTestOpen(open);
    const params = new URLSearchParams(searchParams);
    if (open) params.set('test', 'chat');
    else params.delete('test');
    setSearchParams(params, { replace: true });
  };

  // The action detail (#2974); `?action=<name>` opens the page with it.
  const user = useOptionalAuth()?.user || null;
  const openAction = searchParams.get('action');
  const setOpenAction = name => {
    const params = new URLSearchParams(searchParams);
    if (name) params.set('action', name);
    else params.delete('action');
    setSearchParams(params, { replace: true });
  };
  /** Try the integration in chat from the action detail: close it, open the chat test. */
  const tryInChat = () => {
    const params = new URLSearchParams(searchParams);
    params.delete('action');
    params.set('test', 'chat');
    setTestOpen(true);
    setSearchParams(params, { replace: true });
  };

  // A new example app: list it under "Apps that use it" and in the panel.
  const reloadApps = async () => {
    const appList = await fetchAdminApps().catch(() => null);
    if (Array.isArray(appList)) setApps(appList);
  };

  // The installation with its effective values: what the facts and the editors read.
  const effective = useMemo(() => (detail ? editorInstance(detail) : null), [detail]);
  const facts = useMemo(
    () =>
      effective
        ? installationFacts(effective, { installations, definition, limit: PAGE_FACT_LIMIT })
        : [],
    [effective, installations, definition]
  );
  const boundApps = useMemo(
    () => (instance ? appsBindingInstallation(apps, instance, lang) : []),
    [apps, instance, lang]
  );
  const preloaded = useMemo(
    () => (detail && definition ? { definition, existing: detail } : null),
    [detail, definition]
  );
  /** An app's display name for the migration warnings, its id when unknown. */
  const appName = useCallback(
    appId => pickText(apps.find(app => app.id === appId)?.name, lang) || appId,
    [apps, lang]
  );

  // Migrate now, Re-run, Restore, Adopt: show what the server answered, then
  // reload (the state, the log and the editor change); Uninstall is Remove.
  const migration = useMigrationActions({
    onDone: async outcome => {
      setMigrationOutcome(outcome);
      await load();
      setEditorKey(key => key + 1);
    },
    onUninstall: () => setConfirm('remove')
  });

  const flash = (type, text) => {
    setMessage({ type, text });
    window.setTimeout(() => setMessage(null), 6000);
  };

  // Actions new or changed since the last review (#2916).
  const pendingReview = useMemo(() => actionsPendingReview(detail?.actions), [detail]);

  /** Accept the current fingerprints of these actions (null: all). */
  const markReviewed = async names => {
    setBusy(true);
    try {
      const { reviewed } = await markInstalledIntegrationActionsReviewed(instance.id, names);
      await load();
      flash(
        'success',
        t('admin.integrations.actionReview.marked', 'Marked as reviewed: {{actions}}', {
          actions: reviewed.join(', ')
        })
      );
    } catch (err) {
      flash('error', getAdminApiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveApproval = async () => {
    setBusy(true);
    setApprovalError(null);
    try {
      await setInstalledIntegrationApproval(instance.id, approvalPayload(approvalDraft));
      await load();
      flash('success', t('admin.toolApproval.installationSaved', 'Approval settings saved.'));
      return true;
    } catch (err) {
      setApprovalError(getAdminApiErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  // One save bar for the page: the Settings editor first, then the approval. Each section
  // saves on its own, so a failed one leaves the other as it was and the bar names the error.
  useSaveSection('settings', {
    dirty: settingsDirty,
    save: () => settingsSaveRef.current?.() ?? Promise.resolve(true),
    discard: () => setEditorKey(key => key + 1),
    error: settingsError
  });
  useSaveSection('approval', {
    dirty: approvalDirty,
    saving: busy && approvalDirty,
    save: saveApproval,
    discard: () => {
      setApprovalDraft(normalizeApproval(instance?.approval));
      setApprovalError(null);
    },
    error: approvalError
  });

  const saveSideEffects = async () => {
    const payload = sideEffectsPayload(storedEffects, sideEffectDraft);
    if (!payload) return true;
    setBusy(true);
    setSideEffectError(null);
    try {
      await setIntegrationActionSideEffects(instance.id, payload);
      await load();
      flash('success', t('admin.integrations.bulk.saved', 'Action side effects saved.'));
      return true;
    } catch (err) {
      setSideEffectError(getAdminApiErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  useSaveSection('sideEffects', {
    dirty: sideEffectsDirty,
    saving: busy && sideEffectsDirty,
    save: saveSideEffects,
    discard: () => {
      setSideEffectDraft(storedEffects);
      setSideEffectError(null);
    },
    error: sideEffectError
  });

  // The actions list: what the filter shows, and the bulk changes to the selection.
  const allActions = detail?.actions || [];
  const shownActions = filterActions(allActions, actionFilter, sideEffectDraft);
  const selectedNames = allActions.map(a => a.name).filter(name => selectedActions.has(name));
  const toggleSelected = (name, on) =>
    setSelectedActions(prev => {
      const next = new Set(prev);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  const selectShown = on =>
    setSelectedActions(prev => {
      const next = new Set(prev);
      for (const action of shownActions) {
        if (on) next.add(action.name);
        else next.delete(action.name);
      }
      return next;
    });
  const recommend = () => {
    const targets = selectedNames.length
      ? allActions.filter(action => selectedActions.has(action.name))
      : allActions;
    const next = applyRecommended({
      actions: targets,
      sideEffects: sideEffectDraft,
      approval: approvalDraft
    });
    setSideEffectDraft(next.sideEffects);
    setApprovalDraft(next.approval);
  };

  const saveInstructions = async () => {
    setBusy(true);
    setInstructionsError(null);
    try {
      await saveIntegrationInstructions(
        instance.id,
        instructionsPayload(detail?.instructions, lang, instructionsDraft)
      );
      setInstructionsDraft(null);
      await load();
      return true;
    } catch (err) {
      setInstructionsError(getAdminApiErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  useSaveSection('instructions', {
    dirty: instructionsDirty,
    saving: busy && instructionsDirty,
    save: saveInstructions,
    discard: () => {
      setInstructionsDraft(null);
      setInstructionsError(null);
    },
    error: instructionsError
  });

  const runTest = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      setTestResult(await testInstalledIntegration(instance.id));
    } catch (err) {
      flash('error', getAdminApiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async () => {
    setBusy(true);
    try {
      await setInstalledIntegrationEnabled(instance.id, instance.enabled === false);
      await load();
    } catch (err) {
      flash('error', getAdminApiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // Disabling takes the installation from every app that uses it, and hides an app
  // that requires it: ask first when there is one.
  const requestToggle = () => {
    if (instance.enabled !== false && boundApps.length > 0) setConfirm('disable');
    else void toggle();
  };

  const remove = async () => {
    setBusy(true);
    try {
      await deleteInstalledIntegration(instance.id);
      // The installation is gone: nothing left to lose by leaving.
      markSaved();
      navigate('/admin/integrations', {
        state: {
          flash: {
            type: 'success',
            text: t('admin.integrationCatalog.removed', 'Integration "{{id}}" removed.', {
              id: instance.id
            })
          }
        }
      });
    } catch (err) {
      flash('error', getAdminApiErrorMessage(err));
      setBusy(false);
    }
  };

  const onSaved = async saved => {
    flash(
      'success',
      t('admin.integrationCatalog.saved', 'Integration "{{id}}" saved.', {
        id: saved?.id || instance.id
      })
    );
    // Reload first, then remount the editor: it starts from what the server stored.
    await load();
    setEditorKey(key => key + 1);
  };

  const crumbs = [
    { label: t('admin.nav.integrations', 'Integrations'), href: '/admin/integrations' },
    { label: instance?.label || instanceId }
  ];

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (error || !instance) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <AdminBreadcrumb crumbs={crumbs} />
        <AdminLoadError
          framed={false}
          title={t('admin.integrations.page.loadError', 'Could not load the installation')}
          message={error || ''}
          action={{
            label: t('admin.integrations.backToIntegrations', 'Back to Integrations'),
            onClick: () => navigate('/admin/integrations')
          }}
        />
      </div>
    );
  }

  const group = integrationGroup(integrationGroupOf(instance));
  const enabled = instance.enabled !== false;
  const unusable = instance.definitionMissing || instance.incompatible;
  const description = pickText(instance.description, lang) || definition?.description || '';
  const tabs = [
    { id: 'overview', label: t('admin.integrations.page.tabs.overview', 'Overview') },
    { id: 'settings', label: t('admin.integrations.page.tabs.settings', 'Settings') },
    ...(hasSkills
      ? [{ id: 'skills', label: t('admin.integrations.page.tabs.skills', 'Skills') }]
      : []),
    ...(hasReleases
      ? [
          {
            id: 'releases',
            label: t('admin.integrations.page.tabs.releases', 'Releases'),
            count: definition.releases.length
          }
        ]
      : [])
  ];

  return (
    // With the test panel open the page splits like the app editor: the
    // installation scrolls on the left, the chat runs on the right (full
    // screen below the lg breakpoint).
    <div className={testOpen ? 'lg:flex lg:h-full' : undefined}>
      <div className={testOpen ? 'lg:flex-1 lg:min-w-0 lg:overflow-y-auto' : undefined}>
        <div
          className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8"
          data-testid="installation-page"
        >
          <AdminBreadcrumb crumbs={crumbs} />

          <div className="flex flex-wrap justify-between items-start gap-4 mb-6">
            <div className="flex items-start gap-3 min-w-0">
              <div className={`shrink-0 p-2.5 rounded-lg ${group.accent}`} aria-hidden="true">
                <Icon name={group.icon} className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 break-words">
                  {instance.label}
                </h1>
                <p className="text-gray-600 dark:text-gray-400 mt-0.5">
                  {instance.definitionName || instance.definition}
                  <span className="mx-1.5 text-gray-400" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-sm">{instance.id}</span>
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <InstallationStatusPills item={instance} />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {/* A custom integration (built here or migrated from a tool file)
                  is edited in the integration builder. */}
              {String(instance.definition || '').startsWith('custom/') && (
                <Link
                  to={`/admin/integrations/builder/${encodeURIComponent(instance.id)}`}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  <Icon name="pencil" size="sm" />
                  {t('admin.integrationBuilder.editInBuilder', 'Edit in builder')}
                </Link>
              )}
              {instance.perUser && (
                <button
                  type="button"
                  className={SECONDARY_BUTTON_CLASS}
                  onClick={() => setShowConnections(true)}
                >
                  <Icon name="users" size="sm" />
                  {t('admin.integrationCatalog.connections.title', 'Connected users')}
                </button>
              )}
              <button
                type="button"
                className={`${SECONDARY_BUTTON_CLASS} ${testOpen ? 'ring-2 ring-indigo-500' : ''}`}
                onClick={() => setTestPanel(!testOpen)}
                disabled={unusable}
                aria-expanded={testOpen}
                title={t(
                  'admin.integrations.testChat.hint',
                  'Chat with an app that uses this installation, beside the page'
                )}
                data-testid="test-in-chat"
              >
                <Icon name="beaker" size="sm" />
                {testOpen
                  ? t('admin.integrations.testChat.hide', 'Hide chat test')
                  : t('admin.integrations.testChat.open', 'Test in chat')}
              </button>
              <button
                type="button"
                className={SECONDARY_BUTTON_CLASS}
                onClick={runTest}
                disabled={busy || unusable}
              >
                <Icon name="play" size="sm" />
                {t('admin.integrationCatalog.actions.testTitle', 'Test connection')}
              </button>
              {!instance.locked && (
                <button
                  type="button"
                  className={SECONDARY_BUTTON_CLASS}
                  onClick={requestToggle}
                  disabled={busy}
                >
                  <Icon name={enabled ? 'pause' : 'check'} size="sm" />
                  {enabled
                    ? t('admin.integrationCatalog.status.disable', 'Disable')
                    : t('admin.integrationCatalog.status.enable', 'Enable')}
                </button>
              )}
              {!instance.locked && (
                <button
                  type="button"
                  className={DANGER_BUTTON_CLASS}
                  onClick={() => setConfirm('remove')}
                  disabled={busy}
                >
                  <Icon name="trash" size="sm" />
                  {t('admin.integrations.page.remove', 'Remove')}
                </button>
              )}
            </div>
          </div>

          {message && (
            <output
              className={`mb-4 block ${message.type === 'error' ? CALLOUT_CLASS.danger : CALLOUT_CLASS.success}`}
            >
              {message.text}
            </output>
          )}
          {instance.incompatible && instance.incompatibleReason && (
            <div className={`mb-4 ${CALLOUT_CLASS.danger}`} data-testid="incompatible-reason">
              {t(
                'admin.integrationCatalog.incompatibleReason',
                'This installation offers no actions: its definition {{reason}}.',
                { reason: instance.incompatibleReason }
              )}
            </div>
          )}
          {instance.definitionMissing && (
            <div className={`mb-4 ${CALLOUT_CLASS.danger}`}>
              {t(
                'admin.integrations.page.definitionMissing',
                'The definition "{{definition}}" of this installation is not loaded: it offers no actions and cannot be edited. Install the definition again from the marketplace, or remove the installation.',
                { definition: instance.definition }
              )}
            </div>
          )}
          {migrationOutcome && (
            <div className="mb-4">
              <MigrationOutcome
                outcome={migrationOutcome}
                onDismiss={() => setMigrationOutcome(null)}
                appName={appName}
              />
            </div>
          )}
          <InstallationMigrationPanel
            instance={instance}
            onRequest={migration.request}
            busy={busy || migration.running === instance.id}
            appName={appName}
          />
          {testResult && (
            <div className="mb-6" data-testid="installation-test-results">
              <IntegrationTestResults
                title={t('admin.integrationCatalog.testResultsFor', 'Test results: {{label}}', {
                  label: instance.label
                })}
                result={testResult}
              />
            </div>
          )}

          <AdminTabs
            tabs={tabs}
            activeId={tab}
            onChange={setTab}
            ariaLabel={t('admin.integrations.page.tabsLabel', 'Installation')}
          />

          {tab === 'overview' && (
            <div
              role="tabpanel"
              id="tabpanel-overview"
              aria-labelledby="tab-overview"
              className="grid grid-cols-1 lg:grid-cols-3 gap-5"
            >
              <div className="lg:col-span-2 space-y-5">
                <section className={CARD_CLASS} aria-labelledby="installation-facts-title">
                  <h2 id="installation-facts-title" className={CARD_TITLE_CLASS}>
                    {t('admin.integrations.page.facts', 'Configuration')}
                  </h2>
                  {facts.length > 0 ? (
                    <IntegrationFactList facts={facts} variant="page" />
                  ) : (
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      {t(
                        'admin.integrations.page.noFacts',
                        'Nothing configured beyond the defaults.'
                      )}
                    </p>
                  )}
                  {!unusable && (
                    <button
                      type="button"
                      className={`${SECONDARY_BUTTON_CLASS} mt-4`}
                      onClick={() => setTab('settings')}
                    >
                      <Icon name="pencil" size="sm" />
                      {t('admin.integrations.page.editSettings', 'Edit settings')}
                    </button>
                  )}
                </section>

                <section className={CARD_CLASS} aria-labelledby="installation-actions-title">
                  <h2 id="installation-actions-title" className={CARD_TITLE_CLASS}>
                    {t('admin.integrations.page.actions', 'Actions')}
                    <span className="ml-2 text-sm font-normal text-gray-500 dark:text-gray-400">
                      ({(detail.actions || []).length})
                    </span>
                  </h2>
                  {/* Tool approval (#2945): the installation's default and a mode per action. */}
                  <div
                    className="mb-3 flex flex-wrap items-end gap-3"
                    data-testid="installation-approval"
                  >
                    <div className="min-w-[240px]">
                      <ApprovalModeSelect
                        label={t(
                          'admin.toolApproval.installationMode',
                          'Ask before an action runs'
                        )}
                        value={approvalDraft.default}
                        inheritLabel={t('admin.toolApproval.inheritPlatform', 'Platform default')}
                        disabled={busy}
                        onChange={mode => setApprovalDraft(draft => withDefaultMode(draft, mode))}
                        help={t(
                          'admin.toolApproval.installationModeHelp',
                          'The strictest of the platform default, this setting, the action and the app wins.'
                        )}
                      />
                    </div>
                    <div className="min-w-[240px]">
                      <ApprovalModeSelect
                        label={t('admin.toolApproval.newOrChangedMode', 'New or changed actions')}
                        value={approvalDraft.newOrChanged}
                        inheritLabel={t('admin.toolApproval.newOrChangedDefault', 'Ask (default)')}
                        disabled={busy}
                        onChange={mode =>
                          setApprovalDraft(draft => withNewOrChangedMode(draft, mode))
                        }
                        help={t(
                          'admin.toolApproval.newOrChangedHelp',
                          'An action added since the last review, or whose side effect or input changed, asks at least this way until you mark it reviewed. Applies once approval is set on this integration.'
                        )}
                      />
                    </div>
                  </div>
                  {pendingReview.length > 0 && (
                    <div
                      className={`${CALLOUT_CLASS.warning} mb-3 flex flex-wrap items-center justify-between gap-2`}
                      data-testid="installation-actions-review"
                    >
                      <span>
                        {t(
                          'admin.integrations.actionReview.pending',
                          '{{count}} actions are new or changed since the last review.',
                          { count: pendingReview.length }
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => markReviewed(null)}
                        disabled={busy}
                        className={SECONDARY_BUTTON_CLASS}
                      >
                        {t('admin.integrations.actionReview.markAll', 'Mark all reviewed')}
                      </button>
                    </div>
                  )}
                  {(detail.actions || []).length > 0 && (
                    <ActionBulkToolbar
                      filter={actionFilter}
                      onFilter={setActionFilter}
                      counts={filterCounts(allActions, sideEffectDraft)}
                      shownCount={shownActions.length}
                      selectedShownCount={
                        shownActions.filter(action => selectedActions.has(action.name)).length
                      }
                      selectedCount={selectedNames.length}
                      onSelectShown={selectShown}
                      onTreatAs={value =>
                        setSideEffectDraft(draft => withSideEffects(draft, selectedNames, value))
                      }
                      onMode={mode =>
                        setApprovalDraft(draft => withActionModes(draft, selectedNames, mode))
                      }
                      onRecommended={recommend}
                      onClear={() => setSelectedActions(new Set())}
                      disabled={busy}
                    />
                  )}
                  {(detail.actions || []).length === 0 ? (
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      {noActionsText(t, isMigrationBlocked(instance), definition?.dynamicActions)}
                    </p>
                  ) : (
                    <ul
                      className="divide-y divide-gray-200 dark:divide-gray-700"
                      data-testid="installation-actions"
                    >
                      {shownActions.map(action => (
                        <li key={action.name} className="py-2 flex flex-wrap items-start gap-2">
                          <input
                            type="checkbox"
                            className={`${CHECKBOX_CLASS} mt-1`}
                            checked={selectedActions.has(action.name)}
                            disabled={busy}
                            onChange={e => toggleSelected(action.name, e.target.checked)}
                            aria-label={t(
                              'admin.integrations.bulk.selectOne',
                              'Select {{action}}',
                              {
                                action: action.title || action.name
                              }
                            )}
                            data-testid={`action-select-${action.name}`}
                          />
                          <div className="flex-1 min-w-[200px]">
                            <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                              {action.title || action.name}
                            </span>
                            <span className="ml-2 font-mono text-xs text-gray-500 dark:text-gray-400">
                              {action.toolId || action.name}
                            </span>
                            {action.description && (
                              <p className="text-sm text-gray-600 dark:text-gray-400 line-clamp-2">
                                {action.description}
                              </p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            <ActionReviewBadge review={action.review} />
                            <SideEffectBadge
                              sideEffect={effectiveSideEffect(action, sideEffectDraft)}
                            />
                            {sideEffectDraft[action.name] && (
                              <span
                                className="text-xs text-gray-600 dark:text-gray-400"
                                data-testid={`action-confirmed-${action.name}`}
                              >
                                {(action.sideEffect || 'unknown') === sideEffectDraft[action.name]
                                  ? t('admin.integrations.bulk.confirmed', 'confirmed')
                                  : t(
                                      'admin.integrations.bulk.systemSays',
                                      'set by you; the system says: {{effect}}',
                                      {
                                        effect: t(
                                          `admin.integrationCatalog.sideEffect.${action.sideEffect || 'unknown'}`,
                                          action.sideEffect || 'unknown'
                                        )
                                      }
                                    )}
                              </span>
                            )}
                            <ApprovalModeSelect
                              compact
                              label={t('admin.toolApproval.actionMode', 'Approval for {{action}}', {
                                action: action.title || action.name
                              })}
                              value={approvalDraft.actions[action.name]}
                              inheritLabel={t(
                                'admin.toolApproval.inheritInstallation',
                                'Approval: as the integration'
                              )}
                              modes={['writes', 'always', 'strict']}
                              disabled={busy}
                              onChange={mode =>
                                setApprovalDraft(draft => withActionMode(draft, action.name, mode))
                              }
                            />
                            {action.review && (
                              <button
                                type="button"
                                onClick={() => markReviewed([action.name])}
                                disabled={busy}
                                className="inline-flex min-h-6 items-center rounded-sm px-1.5 py-0.5 text-xs font-medium text-indigo-700 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 dark:text-indigo-300"
                                aria-label={t(
                                  'admin.integrations.actionReview.markOneLabel',
                                  'Mark {{action}} reviewed',
                                  { action: action.title || action.name }
                                )}
                              >
                                {t('admin.integrations.actionReview.markOne', 'Mark reviewed')}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setOpenAction(action.name)}
                              className="rounded-sm px-1.5 py-0.5 text-xs font-medium text-indigo-700 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-indigo-300"
                              aria-label={t(
                                'admin.integrations.actionDetail.openLabel',
                                'Details of {{action}}: what it does, how to use it, test it',
                                { action: action.title || action.name }
                              )}
                              data-testid={`action-details-${action.name}`}
                            >
                              {t('admin.integrations.actionDetail.open', 'Details')}
                            </button>
                            {action.enabled === false ? (
                              <Badge tone="neutral">
                                {t('admin.integrations.page.actionOff', 'Off')}
                              </Badge>
                            ) : (
                              action.available === false && (
                                <Badge tone="warning" title={action.error || undefined}>
                                  {t('admin.integrations.page.actionUnavailable', 'Unavailable')}
                                </Badge>
                              )
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {!unusable && (
                  <IntegrationInstructionsCard
                    instanceId={instance.id}
                    instructions={detail.instructions}
                    disabled={isMigrationBlocked(instance)}
                    draft={instructionsDraft}
                    onDraftChange={setInstructionsDraft}
                    onEdit={() => {
                      setInstructionsError(null);
                      setInstructionsDraft(instructionsStart);
                    }}
                    onCancel={() => {
                      setInstructionsDraft(null);
                      setInstructionsError(null);
                    }}
                    saving={busy && instructionsDirty}
                    onSaved={load}
                  />
                )}

                {(instance.migrationLog || []).length > 0 && (
                  <section
                    className={CARD_CLASS}
                    aria-labelledby="installation-migration-log-title"
                  >
                    <h2 id="installation-migration-log-title" className={CARD_TITLE_CLASS}>
                      {t('admin.integrations.migration.log.title', 'Migration log')}
                      <span className="ml-2 text-sm font-normal text-gray-500 dark:text-gray-400">
                        ({instance.migrationLog.length})
                      </span>
                    </h2>
                    <MigrationLog log={instance.migrationLog} appName={appName} />
                  </section>
                )}

                <InstallationBackups
                  instance={instance}
                  onRequest={migration.request}
                  busy={busy || migration.running === instance.id}
                  cardClassName={CARD_CLASS}
                  titleClassName={CARD_TITLE_CLASS}
                />
              </div>

              <div className="space-y-5">
                <section className={CARD_CLASS} aria-labelledby="installation-about-title">
                  <h2 id="installation-about-title" className={CARD_TITLE_CLASS}>
                    {t('admin.integrations.page.about', 'About')}
                  </h2>
                  {description && (
                    <p className="text-sm text-gray-700 dark:text-gray-300">{description}</p>
                  )}
                  <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                    <dt className="text-gray-500 dark:text-gray-400">
                      {t('admin.integrationCatalog.facts.protocol', 'Protocol')}
                    </dt>
                    <dd className="font-mono text-gray-800 dark:text-gray-200">
                      {instance.protocol || '—'}
                    </dd>
                    <dt className="text-gray-500 dark:text-gray-400">
                      {t('admin.integrationCatalog.facts.signIn', 'Sign-in')}
                    </dt>
                    <dd className="text-gray-800 dark:text-gray-200">
                      {t(
                        `admin.integrationCatalog.authModes.short.${instance.auth?.mode || 'none'}`,
                        instance.auth?.mode || 'none'
                      )}
                    </dd>
                    <dt className="text-gray-500 dark:text-gray-400">
                      {t('admin.integrations.page.groups', 'Groups')}
                    </dt>
                    <dd className="text-gray-800 dark:text-gray-200">
                      <GrantedGroups
                        grantedTo={
                          groups
                            ? groupsGranting(
                                {
                                  id: instance.id,
                                  definition: instance.definition,
                                  type: definition?.type
                                },
                                groups
                              )
                            : null
                        }
                      />
                    </dd>
                    {definition?.publisher?.name && (
                      <>
                        <dt className="text-gray-500 dark:text-gray-400">
                          {t('admin.integrationCatalog.facts.publisher', 'Publisher')}
                        </dt>
                        <dd className="text-gray-800 dark:text-gray-200">
                          {definition.publisher.name}
                        </dd>
                      </>
                    )}
                  </dl>
                  {definition?.docsUrl && (
                    <a
                      href={definition.docsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-3 inline-flex items-center gap-1 text-sm text-indigo-700 dark:text-indigo-300 hover:underline rounded-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                      <Icon name="book-open" size="sm" />
                      {t('admin.integrations.page.docs', 'Documentation')}
                      <span className="sr-only">
                        {t('admin.integrations.page.opensInNewTab', '(opens in a new tab)')}
                      </span>
                    </a>
                  )}
                </section>

                <section className={CARD_CLASS} aria-labelledby="installation-apps-title">
                  <h2 id="installation-apps-title" className={CARD_TITLE_CLASS}>
                    {t('admin.integrations.page.apps', 'Apps that use it')}
                    <span className="ml-2 text-sm font-normal text-gray-500 dark:text-gray-400">
                      ({boundApps.length})
                    </span>
                  </h2>
                  {boundApps.length === 0 ? (
                    <>
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        {t(
                          'admin.integrations.page.noApps',
                          'No app binds this installation yet. Bind it in an app’s Integrations section.'
                        )}
                      </p>
                      {!unusable && (
                        <button
                          type="button"
                          className={`${SECONDARY_BUTTON_CLASS} mt-3`}
                          onClick={() => setTestPanel(true)}
                          data-testid="create-example-app"
                        >
                          <Icon name="plus" size="sm" />
                          {t('admin.integrations.testChat.createExample', 'Create example app')}
                        </button>
                      )}
                    </>
                  ) : (
                    <ul className="space-y-1.5 text-sm" data-testid="installation-bound-apps">
                      {boundApps.map(app => (
                        <li key={app.id} className="flex flex-wrap items-baseline gap-x-2">
                          <Link
                            to={`/admin/apps/${encodeURIComponent(app.id)}`}
                            className="text-indigo-700 dark:text-indigo-300 hover:underline rounded-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500"
                          >
                            {app.name}
                          </Link>
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            {bindingViaLabel(app, instance, t)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          )}

          {(tab === 'settings' || settingsOpened) && (
            <div
              role="tabpanel"
              id="tabpanel-settings"
              aria-labelledby="tab-settings"
              hidden={tab !== 'settings'}
            >
              <InstallationSettings
                instance={instance}
                definition={definition}
                effective={effective}
                preloaded={preloaded}
                unusable={unusable}
                readOnly={isSettingsReadOnly(instance)}
                editorKey={editorKey}
                onSaved={onSaved}
                editorHost={editorHost}
                onDirtyChange={setSettingsDirty}
              />
            </div>
          )}

          {tab === 'skills' && hasSkills && (
            <div
              role="tabpanel"
              id="tabpanel-skills"
              aria-labelledby="tab-skills"
              className={CARD_CLASS}
            >
              <InstallationSkillsPanel instanceId={instance.id} />
            </div>
          )}

          {tab === 'releases' && hasReleases && (
            <div
              role="tabpanel"
              id="tabpanel-releases"
              aria-labelledby="tab-releases"
              className={CARD_CLASS}
            >
              <IntegrationReleaseNotes
                releases={definition.releases}
                loadFile={path => fetchIntegrationDefinitionFile(definition.id, path)}
                installedVersion={instance.definitionVersion || undefined}
              />
            </div>
          )}

          {showConnections && (
            <IntegrationConnectionsDialog
              instance={instance}
              onClose={() => setShowConnections(false)}
            />
          )}

          {openAction && !unusable && (
            <IntegrationActionDrawer
              key={openAction}
              isOpen
              onClose={() => setOpenAction(null)}
              instanceId={instance.id}
              actionName={openAction}
              approval={instance.approval || null}
              userName={user?.username || user?.name || user?.id || ''}
              onChanged={load}
              onTryInChat={tryInChat}
            />
          )}

          <MigrationConfirmDialog
            pending={migration.pending}
            onConfirm={migration.confirm}
            onCancel={migration.cancel}
            onSelectBackup={migration.selectBackup}
          />

          <ConfirmDialog
            isOpen={Boolean(confirm)}
            title={
              confirm === 'disable'
                ? t('admin.integrationCatalog.confirmDisable.title', 'Disable integration?')
                : t('admin.integrationCatalog.confirmRemove.title', 'Remove integration?')
            }
            message={
              <>
                <p>
                  {confirm === 'disable'
                    ? t(
                        'admin.integrationCatalog.confirmDisable.message',
                        'Apps that use "{{id}}" go without it while it is disabled. An app that requires it is hidden from users.',
                        { id: instance.id }
                      )
                    : t(
                        'admin.integrationCatalog.confirmRemove.message',
                        'Apps that use "{{id}}" lose its actions. An app that requires it is hidden from users until its configuration changes. A stored service-account token is deleted with it.',
                        { id: instance.id }
                      )}
                </p>
                {boundApps.length > 0 && (
                  <p className="mt-2" data-testid="bound-apps">
                    {t('admin.integrationCatalog.boundApps', 'Used by: {{apps}}', {
                      apps: boundApps.map(app => app.name).join(', ')
                    })}
                  </p>
                )}
              </>
            }
            confirmLabel={
              confirm === 'disable'
                ? t('admin.integrationCatalog.status.disable', 'Disable')
                : t('common.delete', 'Delete')
            }
            denyLabel={t('common.cancel', 'Cancel')}
            danger
            onConfirm={() => {
              const current = confirm;
              setConfirm(null);
              if (current === 'disable') void toggle();
              else if (current === 'remove') void remove();
            }}
            onDeny={() => setConfirm(null)}
          />
          <UnsavedChangesDialog blocker={blocker} />
          <SaveSectionsBar />
        </div>
      </div>

      {testOpen && !unusable && (
        <Suspense
          fallback={
            <div className="flex justify-center py-16 lg:w-[45%] lg:max-w-3xl">
              <LoadingSpinner size="lg" />
            </div>
          }
        >
          <IntegrationTestPanel
            instance={instance}
            boundApps={boundApps}
            apps={apps}
            reloadKey={editorKey}
            onAppCreated={reloadApps}
            onClose={() => setTestPanel(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

/**
 * The content of the Settings tab: the dedicated editor of the installation's
 * definition (`editors/index.js`), else the generic form built from the
 * install fields; a notice instead while the definition is missing or
 * incompatible. A new `editorKey` remounts the editor with the stored values.
 *
 * While a migration state makes `PUT …/installed/:id` refuse the save
 * (`readOnly`, see `isSettingsReadOnly`), the editor is shown inside a
 * disabled `<fieldset>`: every input and button of every editor, dedicated or
 * generic, is disabled in one place, with the reason above it. No editor
 * needs to know about migrations.
 *
 * @param {Object} props
 * @param {Object} props.instance - the installation as the detail lists it
 * @param {Object|null} props.definition - its definition, null when missing
 * @param {Object|null} props.effective - the installation with its effective values
 * @param {{ definition: Object, existing: Object }|null} props.preloaded - for the generic form
 * @param {boolean} props.unusable - the definition is missing or incompatible
 * @param {boolean} [props.readOnly] - a migration state blocks saving
 * @param {number} props.editorKey
 * @param {(saved: Object) => Promise<void>} props.onSaved
 * @param {{ saveRef: Object, setError: Function }} props.editorHost - what the editor hands its
 *   save and its error to, for the page's save bar (`EditorSaveContext`)
 * @param {(dirty: boolean) => void} [props.onDirtyChange] - the editor holds unsaved edits
 */
function InstallationSettings({
  instance,
  definition,
  effective,
  preloaded,
  unusable,
  readOnly = false,
  editorKey,
  onSaved,
  editorHost,
  onDirtyChange
}) {
  const { t } = useTranslation();
  if (unusable || !definition) {
    return (
      <div className={CALLOUT_CLASS.warning}>
        {t(
          'admin.integrations.page.notEditable',
          'This installation cannot be edited while its definition is missing or incompatible.'
        )}
      </div>
    );
  }
  const editor = hasDedicatedEditor(instance.definition) ? (
    <InstallationEditor
      key={editorKey}
      definitionId={instance.definition}
      instance={effective}
      definition={definition}
      onSaved={onSaved}
    />
  ) : (
    <IntegrationInstallForm
      key={editorKey}
      variant="page"
      definitionId={instance.definition}
      instanceId={instance.id}
      preloaded={preloaded}
      onSaved={onSaved}
    />
  );
  if (!readOnly) {
    return (
      <EditorSaveContext value={editorHost}>
        <DirtyReportContext value={onDirtyChange}>{editor}</DirtyReportContext>
      </EditorSaveContext>
    );
  }
  return (
    <div className="space-y-4">
      <div
        id="installation-settings-read-only"
        className={CALLOUT_CLASS.warning}
        data-testid="settings-read-only"
      >
        {t(
          'admin.integrations.migration.settingsReadOnly',
          'The settings are read-only until the migration state is resolved: $t(product.nameShort) refuses to save values that were written for another definition version. Use the actions of the migration panel above.'
        )}
      </div>
      <fieldset
        disabled
        aria-describedby="installation-settings-read-only"
        className="min-w-0 m-0 p-0 border-0"
        data-testid="settings-fieldset"
      >
        <legend className="sr-only">
          {t('admin.integrations.migration.settingsReadOnlyLegend', 'Settings (read-only)')}
        </legend>
        <EditorSaveContext value={editorHost}>{editor}</EditorSaveContext>
      </fieldset>
    </div>
  );
}

export default AdminInstallationPage;
